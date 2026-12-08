// Fork: Shared Unified "Needs You" Action Inbox client-runtime atoms (lazy delta stream,
// multi-environment aggregator skipping offline alwaysOn:false machines, and 1-click commands).
import {
  AGY_BOTS_V2_WS_METHODS,
  type AgyNeedsYouDelta,
  type AgyNeedsYouItem,
  type AgyNeedsYouSubscribeInput,
  type EnvironmentId,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Stream from "effect/Stream";
import { AsyncResult, Atom } from "effect/reactivity";

import type { EnvironmentRegistry } from "../connection/registry.ts";
import { subscribeDynamicWithSession } from "../rpc/client.ts";
import type { RpcSession } from "../rpc/session.ts";
import {
  createAtomCommandScheduler,
  createEnvironmentRpcCommand,
  createEnvironmentSubscriptionAtomFamily,
} from "../state/runtime.ts";
import { sortNeedsYouItems, type ScopedNeedsYouItem } from "./selectors.ts";

export interface AgyNeedsYouClientState {
  readonly items: ReadonlyMap<string, AgyNeedsYouItem>;
  readonly seq: number;
  readonly openCount: number;
  readonly criticalCount: number;
}

export const EMPTY_NEEDS_YOU_STATE: AgyNeedsYouClientState = {
  items: new Map(),
  seq: 0,
  openCount: 0,
  criticalCount: 0,
};

export interface AgyNeedsYouAcrossSnapshot {
  readonly items: ReadonlyArray<ScopedNeedsYouItem>;
  readonly openCount: number;
  readonly criticalCount: number;
}

export interface AgyNeedsYouCountsSummary {
  readonly open: number;
  readonly critical: number;
}

export interface ApplyAgyNeedsYouDeltaOptions {
  /** When false (default), caps retained terminal (`resolved`/`dismissed`) items to 25 most recent. */
  readonly includeHistory?: boolean | undefined;
  readonly maxTerminalItems?: number | undefined;
}

const MAX_RETAINED_TERMINAL_NEEDS_YOU_ITEMS = 25;

const EMPTY_ACROSS_SNAPSHOT: AgyNeedsYouAcrossSnapshot = {
  items: [],
  openCount: 0,
  criticalCount: 0,
};

const EMPTY_COUNTS_SUMMARY: AgyNeedsYouCountsSummary = {
  open: 0,
  critical: 0,
};

function isTerminalNeedsYouStatus(status: AgyNeedsYouItem["status"]): boolean {
  return status === "resolved" || status === "dismissed";
}

function pruneTerminalNeedsYouItems(
  items: Map<string, AgyNeedsYouItem>,
  maxTerminalItems: number,
): void {
  const limit = Math.max(0, Math.trunc(maxTerminalItems));
  let terminalCount = 0;
  for (const item of items.values()) {
    if (isTerminalNeedsYouStatus(item.status)) {
      terminalCount += 1;
    }
  }
  if (terminalCount <= limit) return;
  const terminalItems: Array<AgyNeedsYouItem> = [];
  for (const item of items.values()) {
    if (isTerminalNeedsYouStatus(item.status)) {
      terminalItems.push(item);
    }
  }
  terminalItems.sort((left, right) => {
    const byUpdated = right.updatedAt.localeCompare(left.updatedAt);
    if (byUpdated !== 0) return byUpdated;
    return right.id.localeCompare(left.id);
  });
  for (let i = limit; i < terminalItems.length; i += 1) {
    items.delete(terminalItems[i]!.id);
  }
}

export function needsYouEnvironmentIdsKey(environmentIds: Iterable<EnvironmentId>): string {
  const unique = [...new Set(environmentIds)].sort();
  return JSON.stringify(unique);
}

/** Applies a server Needs You delta frame onto the accumulated client state. */
export function applyAgyNeedsYouDelta(
  previous: AgyNeedsYouClientState,
  delta: AgyNeedsYouDelta,
  options?: ApplyAgyNeedsYouDeltaOptions,
): AgyNeedsYouClientState {
  const shouldPruneTerminal = options?.includeHistory !== true;
  const maxTerminalItems = options?.maxTerminalItems ?? MAX_RETAINED_TERMINAL_NEEDS_YOU_ITEMS;
  if (delta.fullSnapshot) {
    const next = new Map<string, AgyNeedsYouItem>();
    for (const item of delta.upserts) {
      next.set(item.id, item);
    }
    if (shouldPruneTerminal) {
      pruneTerminalNeedsYouItems(next, maxTerminalItems);
    }
    return {
      items: next,
      seq: delta.seq,
      openCount: delta.openCount,
      criticalCount: delta.criticalCount,
    };
  }
  if (
    delta.upserts.length === 0 &&
    delta.removedIds.length === 0 &&
    delta.openCount === previous.openCount &&
    delta.criticalCount === previous.criticalCount &&
    delta.seq === previous.seq
  ) {
    return previous;
  }
  const next = new Map<string, AgyNeedsYouItem>(previous.items);
  for (const removedId of delta.removedIds) {
    next.delete(removedId);
  }
  for (const item of delta.upserts) {
    next.set(item.id, item);
  }
  if (shouldPruneTerminal) {
    pruneTerminalNeedsYouItems(next, maxTerminalItems);
  }
  return {
    items: next,
    seq: delta.seq,
    openCount: delta.openCount,
    criticalCount: delta.criticalCount,
  };
}

function hydrateSessionNeedsYouDeltaStream<E, R>(
  stream: Stream.Stream<readonly [RpcSession, AgyNeedsYouDelta], E, R>,
  options?: ApplyAgyNeedsYouDeltaOptions,
): Stream.Stream<AgyNeedsYouClientState, E, R> {
  return stream.pipe(
    Stream.mapAccum(
      () => ({
        session: null as RpcSession | null,
        state: EMPTY_NEEDS_YOU_STATE,
      }),
      (acc, [session, delta]) => {
        const base = acc.session === session ? acc.state : EMPTY_NEEDS_YOU_STATE;
        const merged = applyAgyNeedsYouDelta(base, delta, options);
        return [{ session, state: merged }, [merged]] as const;
      },
    ),
  );
}

function acrossSnapshotsEqual(
  left: AgyNeedsYouAcrossSnapshot,
  right: AgyNeedsYouAcrossSnapshot,
): boolean {
  if (
    left.openCount !== right.openCount ||
    left.criticalCount !== right.criticalCount ||
    left.items.length !== right.items.length
  ) {
    return false;
  }
  for (let i = 0; i < left.items.length; i += 1) {
    const l = left.items[i]!;
    const r = right.items[i]!;
    if (
      l.environmentId !== r.environmentId ||
      l.id !== r.id ||
      l.status !== r.status ||
      l.updatedAt !== r.updatedAt ||
      l.snoozedUntil !== r.snoozedUntil
    ) {
      return false;
    }
  }
  return true;
}

export interface CreateAgyNeedsYouAtomsOptions {
  /** Optional atom returning server config (for skipping offline `alwaysOn: false` environments). */
  readonly serverConfigValueAtom?: (
    environmentId: EnvironmentId,
  ) => Atom.Atom<{ readonly environment?: { readonly alwaysOn?: boolean } } | undefined>;
  /** Optional atom returning supervisor connection phase (for skipping offline `alwaysOn: false` environments). */
  readonly connectionStateAtom?: (
    environmentId: EnvironmentId,
  ) => Atom.Atom<{ readonly phase: string } | undefined>;
}

export function createAgyNeedsYouEnvironmentAtoms<R, E>(
  runtime: Atom.AtomRuntime<EnvironmentRegistry | R, E>,
  options?: CreateAgyNeedsYouAtomsOptions,
) {
  const commandScheduler = createAtomCommandScheduler();
  const serialPerEnvironment = {
    mode: "serial" as const,
    key: ({ environmentId }: { readonly environmentId: string }) => environmentId,
  };

  // Lazy per-environment Needs You delta stream: mounts only when a Needs You view/badge observes
  // it (idleTtlMs: 30_000), NEVER subscribed during initial EnvironmentSupervisor connect.
  const needsYou = createEnvironmentSubscriptionAtomFamily(runtime, {
    label: "environment-data:agy:needs-you",
    idleTtlMs: 30_000,
    subscribe: (input: AgyNeedsYouSubscribeInput) =>
      hydrateSessionNeedsYouDeltaStream(
        subscribeDynamicWithSession(AGY_BOTS_V2_WS_METHODS.needsYouSubscribe, () =>
          Effect.succeed(input),
        ),
        { includeHistory: input.includeHistory === true },
      ),
  });

  const needsYouAcross = Atom.family((environmentIdsKey: string) => {
    const environmentIds = JSON.parse(environmentIdsKey) as EnvironmentId[];
    if (environmentIds.length === 0) {
      return Atom.make(EMPTY_ACROSS_SNAPSHOT).pipe(
        Atom.withLabel("environment-data:agy:needs-you:across:empty"),
      );
    }

    const sources = environmentIds.map((environmentId) => ({
      environmentId,
      atom: needsYou({ environmentId, input: { includeHistory: true } }),
      configAtom: options?.serverConfigValueAtom?.(environmentId),
      connectionAtom: options?.connectionStateAtom?.(environmentId),
    }));

    let previous: AgyNeedsYouAcrossSnapshot = EMPTY_ACROSS_SNAPSHOT;
    return Atom.make((get): AgyNeedsYouAcrossSnapshot => {
      const collected: Array<ScopedNeedsYouItem> = [];
      let openCount = 0;
      let criticalCount = 0;

      for (const { environmentId, atom, configAtom, connectionAtom } of sources) {
        if (configAtom !== undefined && connectionAtom !== undefined) {
          const alwaysOn = get(configAtom)?.environment?.alwaysOn;
          const phase = get(connectionAtom)?.phase;
          // Skip offline machines marked `alwaysOn: false` so they never stall or clutter Needs You.
          if (alwaysOn === false && phase !== undefined && phase !== "connected") {
            continue;
          }
        }
        const state = Option.getOrUndefined(AsyncResult.value(get(atom)));
        if (state === undefined) continue;
        openCount += state.openCount;
        criticalCount += state.criticalCount;
        for (const item of state.items.values()) {
          collected.push({ ...item, environmentId });
        }
      }

      if (collected.length === 0 && openCount === 0 && criticalCount === 0) {
        previous = EMPTY_ACROSS_SNAPSHOT;
        return EMPTY_ACROSS_SNAPSHOT;
      }

      const next: AgyNeedsYouAcrossSnapshot = {
        items: sortNeedsYouItems(collected),
        openCount,
        criticalCount,
      };
      if (acrossSnapshotsEqual(previous, next)) return previous;
      previous = next;
      return next;
    }).pipe(
      Atom.setIdleTTL(0),
      Atom.withLabel(`environment-data:agy:needs-you:across:${environmentIdsKey}`),
    );
  });

  const needsYouCountsAcross = Atom.family((environmentIdsKey: string) => {
    const environmentIds = JSON.parse(environmentIdsKey) as EnvironmentId[];
    if (environmentIds.length === 0) {
      return Atom.make(EMPTY_COUNTS_SUMMARY).pipe(
        Atom.withLabel("environment-data:agy:needs-you:counts-across:empty"),
      );
    }

    const sources = environmentIds.map((environmentId) => ({
      atom: needsYou({ environmentId, input: { includeHistory: true } }),
      configAtom: options?.serverConfigValueAtom?.(environmentId),
      connectionAtom: options?.connectionStateAtom?.(environmentId),
    }));

    let previous: AgyNeedsYouCountsSummary = EMPTY_COUNTS_SUMMARY;
    return Atom.make((get): AgyNeedsYouCountsSummary => {
      let open = 0;
      let critical = 0;
      for (const { atom, configAtom, connectionAtom } of sources) {
        if (configAtom !== undefined && connectionAtom !== undefined) {
          const alwaysOn = get(configAtom)?.environment?.alwaysOn;
          const phase = get(connectionAtom)?.phase;
          if (alwaysOn === false && phase !== undefined && phase !== "connected") {
            continue;
          }
        }
        const state = Option.getOrUndefined(AsyncResult.value(get(atom)));
        if (state === undefined) continue;
        open += state.openCount;
        critical += state.criticalCount;
      }
      if (previous.open === open && previous.critical === critical) {
        return previous;
      }
      previous = { open, critical };
      return previous;
    }).pipe(
      Atom.setIdleTTL(0),
      Atom.withLabel(`environment-data:agy:needs-you:counts-across:${environmentIdsKey}`),
    );
  });

  return {
    needsYou,
    needsYouAcross,
    needsYouCountsAcross,

    resolve: createEnvironmentRpcCommand(runtime, {
      label: "environment-command:agy:needs-you:resolve",
      tag: AGY_BOTS_V2_WS_METHODS.needsYouResolve,
      scheduler: commandScheduler,
      concurrency: serialPerEnvironment,
    }),

    snooze: createEnvironmentRpcCommand(runtime, {
      label: "environment-command:agy:needs-you:snooze",
      tag: AGY_BOTS_V2_WS_METHODS.needsYouSnooze,
      scheduler: commandScheduler,
      concurrency: serialPerEnvironment,
    }),

    unsnooze: createEnvironmentRpcCommand(runtime, {
      label: "environment-command:agy:needs-you:unsnooze",
      tag: AGY_BOTS_V2_WS_METHODS.needsYouUnsnooze,
      scheduler: commandScheduler,
      concurrency: serialPerEnvironment,
    }),

    dismiss: createEnvironmentRpcCommand(runtime, {
      label: "environment-command:agy:needs-you:dismiss",
      tag: AGY_BOTS_V2_WS_METHODS.needsYouDismiss,
      scheduler: commandScheduler,
      concurrency: serialPerEnvironment,
    }),

    reopen: createEnvironmentRpcCommand(runtime, {
      label: "environment-command:agy:needs-you:reopen",
      tag: AGY_BOTS_V2_WS_METHODS.needsYouReopen,
      scheduler: commandScheduler,
      concurrency: serialPerEnvironment,
    }),
  };
}
