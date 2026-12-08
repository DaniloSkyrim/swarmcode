// Fork: Thin Mobile-Nitro Unified "Needs You" Action Inbox state wrapper over
// @t3tools/client-runtime/state/agy-needs-you and @t3tools/client-runtime/agy/selectors.
import { useAtomValue } from "@effect/atom-react";
import {
  dedupeNeedsYouNotificationKeys,
  filterNeedsYouItems,
  groupNeedsYouItems,
  sortNeedsYouItems,
  summarizeNeedsYouCounts,
  threadNotificationBadgeKey,
  type AgyNeedsYouCounts,
  type AgyNeedsYouGroupedResult,
  type AgyNeedsYouNotificationDedupeResult,
  type AgyNeedsYouStatusBucket,
  type AgyNeedsYouStatusFilter,
  type NeedsYouFilterOptions,
  type NeedsYouSelectorSubject,
  type PendingThreadNotificationKey,
  type ScopedNeedsYouItem,
  type WrappedNeedsYouItem,
} from "@t3tools/client-runtime/agy/selectors";
import {
  applyAgyNeedsYouDelta,
  createAgyNeedsYouEnvironmentAtoms,
  EMPTY_NEEDS_YOU_STATE,
  needsYouEnvironmentIdsKey,
  type AgyNeedsYouAcrossSnapshot,
  type AgyNeedsYouClientState,
} from "@t3tools/client-runtime/state/agy-needs-you";
import {
  runAtomCommand,
  type AtomCommand,
  type AtomCommandResult,
} from "@t3tools/client-runtime/state/runtime";
import type {
  AgyNeedsYouItem,
  AgyNeedsYouItemActionInput,
  AgyNeedsYouMutationResult,
  AgyNeedsYouResolveInput,
  AgyNeedsYouResolveResult,
  AgyNeedsYouSnoozeInput,
  AgyNeedsYouSubscribeInput,
  EnvironmentId,
} from "@t3tools/contracts";
import * as Option from "effect/Option";
import { AsyncResult, Atom } from "effect/reactivity";
import { msg } from "gt-i18n";

import { connectionAtomRuntime } from "../connection/runtime.ts";
import { m } from "../i18n/messages.ts";
import {
  filterV2EnvironmentIds,
  unavailableAgyCommandResult,
  useAgyBotsV2EnvironmentIds,
  useHasAgyBotsV2Capability,
  type AgyGuardedCommand,
} from "./agyBots.ts";
import { environmentCatalog } from "./environments.ts";
import { appAtomRegistry } from "./registry.ts";
import { serverEnvironment } from "./server.ts";

const needsYouServerConfigAtom = Atom.family((environmentId: EnvironmentId) =>
  Atom.make((get) => get(serverEnvironment.configValueAtom(environmentId)) ?? undefined).pipe(
    Atom.withLabel(`nitro:agy-needs-you:server-config:${environmentId}`),
  ),
);

const needsYouConnectionStateAtom = Atom.family((environmentId: EnvironmentId) =>
  Atom.make((get) =>
    Option.getOrUndefined(AsyncResult.value(get(environmentCatalog.stateAtom(environmentId)))),
  ).pipe(Atom.withLabel(`nitro:agy-needs-you:connection-state:${environmentId}`)),
);

export const agyNeedsYouEnvironment = createAgyNeedsYouEnvironmentAtoms(connectionAtomRuntime, {
  serverConfigValueAtom: needsYouServerConfigAtom,
  connectionStateAtom: needsYouConnectionStateAtom,
});

const FALSE_ATOM = Atom.make(false).pipe(Atom.withLabel("nitro:agy-needs-you:false"));
const EMPTY_SINGLE_ENV_ATOM = Atom.make(
  AsyncResult.success<AgyNeedsYouClientState, never>(EMPTY_NEEDS_YOU_STATE),
).pipe(Atom.withLabel("nitro:agy-needs-you:single:empty"));

export type AgyNeedsYouFilterTab =
  | "all"
  | "approval"
  | "question"
  | "auth_handoff"
  | "failure_alert"
  | "deliverable_review"
  | "bot"
  | "swarm"
  | "snoozed"
  | "history";

export const AGY_NEEDS_YOU_FILTER_TABS: readonly AgyNeedsYouFilterTab[] = [
  "all",
  "approval",
  "question",
  "auth_handoff",
  "failure_alert",
  "deliverable_review",
  "bot",
  "swarm",
  "snoozed",
  "history",
] as const;

export interface AgyNeedsYouTabCounts extends AgyNeedsYouCounts {
  readonly bots: number;
  readonly swarms: number;
}

export interface AgyNeedsYouAcrossResult extends AgyNeedsYouAcrossSnapshot {
  readonly hasV2Environments: boolean;
}

export interface AgyNeedsYouPermissions {
  readonly canResolve: boolean;
  readonly canOperatePreview: boolean;
  readonly canLandWorktree: boolean;
  readonly canSnooze: boolean;
  readonly canUnsnooze: boolean;
  readonly canDismiss: boolean;
  readonly canReopen: boolean;
}

/** Builds `NeedsYouFilterOptions` for a Nitro Needs You filter tab and optional search query. */
export function buildNeedsYouTabFilter(
  tab: AgyNeedsYouFilterTab,
  query = "",
): NeedsYouFilterOptions {
  const trimmed = query.trim();
  const base: NeedsYouFilterOptions = trimmed.length > 0 ? { query: trimmed } : {};
  switch (tab) {
    case "all":
      return { ...base, bucket: "open" };
    case "snoozed":
      return { ...base, bucket: "snoozed" };
    case "history":
      return { ...base, bucket: "history" };
    case "bot":
      return { ...base, bucket: "open", source: "bot" };
    case "swarm":
      return { ...base, bucket: "open", source: "swarm" };
    case "approval":
    case "question":
    case "auth_handoff":
    case "failure_alert":
    case "deliverable_review":
      return { ...base, bucket: "open", kind: tab };
  }
}

/** Filters and groups Needs You items for a given tab and optional search query. */
export function groupNeedsYouByTab<T extends NeedsYouSelectorSubject>(
  items: readonly T[],
  tab: AgyNeedsYouFilterTab,
  query = "",
): AgyNeedsYouGroupedResult<T> {
  return groupNeedsYouItems(items, buildNeedsYouTabFilter(tab, query));
}

/** Filters and canonically sorts Needs You items for a given tab and optional search query. */
export function filterNeedsYouByTab<T extends NeedsYouSelectorSubject>(
  items: readonly T[],
  tab: AgyNeedsYouFilterTab,
  query = "",
): T[] {
  return sortNeedsYouItems(filterNeedsYouItems(items, buildNeedsYouTabFilter(tab, query)));
}

function unwrapItem(subject: NeedsYouSelectorSubject): AgyNeedsYouItem {
  return "item" in subject ? subject.item : subject;
}

/** Summarizes counts for every Needs You filter tab, including open Bot and Swarm source counts. */
export function summarizeNeedsYouTabCounts(
  items: readonly NeedsYouSelectorSubject[],
): AgyNeedsYouTabCounts {
  const counts = summarizeNeedsYouCounts(items);
  let bots = 0;
  let swarms = 0;
  for (const subject of items) {
    const item = unwrapItem(subject);
    if (item.status !== "open") continue;
    if (item.source === "bot") bots += 1;
    else if (item.source === "swarm") swarms += 1;
  }
  return { ...counts, bots, swarms };
}

/** Returns the badge count for a specific Needs You filter tab. */
export function countForNeedsYouTab(
  counts: AgyNeedsYouTabCounts,
  tab: AgyNeedsYouFilterTab,
): number {
  switch (tab) {
    case "all":
      return counts.open;
    case "approval":
      return counts.approvals;
    case "question":
      return counts.questions;
    case "auth_handoff":
      return counts.authHandoffs;
    case "failure_alert":
      return counts.failures;
    case "deliverable_review":
      return counts.deliverables;
    case "bot":
      return counts.bots;
    case "swarm":
      return counts.swarms;
    case "snoozed":
      return counts.snoozed;
    case "history":
      return counts.history;
  }
}

/** Computes the live open Needs You badge count (clamped to non-negative integer). */
export function computeOpenNeedsYouCount(
  source: Pick<AgyNeedsYouAcrossSnapshot, "openCount"> | readonly NeedsYouSelectorSubject[],
): number {
  if (Array.isArray(source)) {
    return summarizeNeedsYouCounts(source).open;
  }
  return Math.max(
    0,
    Math.floor((source as Pick<AgyNeedsYouAcrossSnapshot, "openCount">).openCount),
  );
}

/** Formats an open Needs You count for the Nitro `"bots"` tab badge (`undefined` when 0). */
export function formatNeedsYouBadge(count: number): string | undefined {
  if (!Number.isFinite(count) || count <= 0) return undefined;
  const rounded = Math.floor(count);
  return rounded > 99 ? "99+" : String(rounded);
}

/** Single-environment lazy Needs You stream (returns empty state on null/legacy servers). */
export function useAgyNeedsYou(
  environmentId: EnvironmentId | null,
  input: AgyNeedsYouSubscribeInput = { includeHistory: true },
): AgyNeedsYouClientState {
  const hasV2 = useHasAgyBotsV2Capability(environmentId);
  const result = useAtomValue(
    environmentId !== null && hasV2
      ? agyNeedsYouEnvironment.needsYou({ environmentId, input })
      : EMPTY_SINGLE_ENV_ATOM,
  );
  return result._tag === "Success" ? result.value : EMPTY_NEEDS_YOU_STATE;
}

/**
 * Multi-environment lazy Needs You inbox across connected V2 environments.
 * Offline machines with `alwaysOn: false` are automatically skipped by client-runtime.
 */
export function useAgyNeedsYouAcross(
  environmentIds?: Iterable<EnvironmentId>,
): AgyNeedsYouAcrossResult {
  const supportedV2Ids = useAgyBotsV2EnvironmentIds();
  const effectiveIds = filterV2EnvironmentIds(environmentIds, supportedV2Ids);
  const snapshot = useAtomValue(
    agyNeedsYouEnvironment.needsYouAcross(needsYouEnvironmentIdsKey(effectiveIds)),
  );
  return {
    items: snapshot.items,
    openCount: snapshot.openCount,
    criticalCount: snapshot.criticalCount,
    hasV2Environments: effectiveIds.length > 0,
  };
}

/** Live open Needs You badge count across connected V2 environments for the Nitro `"bots"` tab. */
export function useOpenNeedsYouCount(environmentIds?: Iterable<EnvironmentId>): number {
  const snapshot = useAgyNeedsYouAcross(environmentIds);
  return computeOpenNeedsYouCount(snapshot);
}

/** Full tab-aware Needs You counts across connected V2 environments. */
export function useAgyNeedsYouCounts(
  environmentIds?: Iterable<EnvironmentId>,
): AgyNeedsYouTabCounts {
  const snapshot = useAgyNeedsYouAcross(environmentIds);
  return summarizeNeedsYouTabCounts(snapshot.items);
}

export function useAgyNeedsYouPermissions(
  environmentId: EnvironmentId | null,
): AgyNeedsYouPermissions {
  const hasV2 = useHasAgyBotsV2Capability(environmentId);
  const canResolve =
    useAtomValue(
      environmentId !== null && hasV2
        ? agyNeedsYouEnvironment.resolve.permissionAtom(environmentId)
        : FALSE_ATOM,
    ) === true;
  const canOperatePreview =
    useAtomValue(
      environmentId !== null && hasV2
        ? agyNeedsYouEnvironment.resolve.permissionAtom(environmentId, {
            actionType: "open_browser_takeover",
          })
        : FALSE_ATOM,
    ) === true;
  const canLandWorktree =
    useAtomValue(
      environmentId !== null && hasV2
        ? agyNeedsYouEnvironment.resolve.permissionAtom(environmentId, {
            actionType: "land_worktree",
          })
        : FALSE_ATOM,
    ) === true;
  const canSnooze =
    useAtomValue(
      environmentId !== null && hasV2
        ? agyNeedsYouEnvironment.snooze.permissionAtom(environmentId)
        : FALSE_ATOM,
    ) === true;
  const canUnsnooze =
    useAtomValue(
      environmentId !== null && hasV2
        ? agyNeedsYouEnvironment.unsnooze.permissionAtom(environmentId)
        : FALSE_ATOM,
    ) === true;
  const canDismiss =
    useAtomValue(
      environmentId !== null && hasV2
        ? agyNeedsYouEnvironment.dismiss.permissionAtom(environmentId)
        : FALSE_ATOM,
    ) === true;
  const canReopen =
    useAtomValue(
      environmentId !== null && hasV2
        ? agyNeedsYouEnvironment.reopen.permissionAtom(environmentId)
        : FALSE_ATOM,
    ) === true;

  return {
    canResolve,
    canOperatePreview,
    canLandWorktree,
    canSnooze,
    canUnsnooze,
    canDismiss,
    canReopen,
  };
}

type NeedsYouScopedCommand<W, A, E> = AtomCommand<
  { readonly environmentId: EnvironmentId; readonly input: W },
  A,
  E
> & {
  readonly permissionAtom: (environmentId: EnvironmentId | null) => Atom.Atom<boolean>;
};

function useGuardedNeedsYouCommand<W, A, E>(
  command: NeedsYouScopedCommand<W, A, E>,
  environmentId: EnvironmentId | null,
): AgyGuardedCommand<W, A, E> {
  const hasV2 = useHasAgyBotsV2Capability(environmentId);
  const permitted =
    useAtomValue(
      environmentId !== null && hasV2 ? command.permissionAtom(environmentId) : FALSE_ATOM,
    ) === true;
  const allowed = environmentId !== null && hasV2 && permitted;

  return {
    allowed,
    run: (input: W) => {
      if (environmentId === null || !hasV2) {
        return unavailableAgyCommandResult<A>(
          m(msg("Needs You inbox is not available on the target environment.")),
        ) as Promise<AtomCommandResult<A, E>>;
      }
      if (!permitted) {
        return unavailableAgyCommandResult<A>(
          m(
            msg(
              "You do not have permission to perform this Needs You action on the target environment.",
            ),
          ),
        ) as Promise<AtomCommandResult<A, E>>;
      }
      return runAtomCommand(
        appAtomRegistry,
        command,
        { environmentId, input },
        { reportFailure: false },
      );
    },
  };
}

export function useResolveNeedsYou(
  environmentId: EnvironmentId | null,
): AgyGuardedCommand<AgyNeedsYouResolveInput, AgyNeedsYouResolveResult> {
  return useGuardedNeedsYouCommand(agyNeedsYouEnvironment.resolve, environmentId);
}

export function useSnoozeNeedsYou(
  environmentId: EnvironmentId | null,
): AgyGuardedCommand<AgyNeedsYouSnoozeInput, AgyNeedsYouMutationResult> {
  return useGuardedNeedsYouCommand(agyNeedsYouEnvironment.snooze, environmentId);
}

export function useUnsnoozeNeedsYou(
  environmentId: EnvironmentId | null,
): AgyGuardedCommand<AgyNeedsYouItemActionInput, AgyNeedsYouMutationResult> {
  return useGuardedNeedsYouCommand(agyNeedsYouEnvironment.unsnooze, environmentId);
}

export function useDismissNeedsYou(
  environmentId: EnvironmentId | null,
): AgyGuardedCommand<AgyNeedsYouItemActionInput, AgyNeedsYouMutationResult> {
  return useGuardedNeedsYouCommand(agyNeedsYouEnvironment.dismiss, environmentId);
}

export function useReopenNeedsYou(
  environmentId: EnvironmentId | null,
): AgyGuardedCommand<AgyNeedsYouItemActionInput, AgyNeedsYouMutationResult> {
  return useGuardedNeedsYouCommand(agyNeedsYouEnvironment.reopen, environmentId);
}

// Imperative multi-env 1-click runners (authorized by client-runtime's built-in RPC guard).

export function resolveNeedsYou(
  environmentId: EnvironmentId,
  input: AgyNeedsYouResolveInput,
): Promise<AtomCommandResult<AgyNeedsYouResolveResult, unknown>> {
  return runAtomCommand(
    appAtomRegistry,
    agyNeedsYouEnvironment.resolve,
    { environmentId, input },
    { reportFailure: false },
  );
}

export function snoozeNeedsYou(
  environmentId: EnvironmentId,
  input: AgyNeedsYouSnoozeInput,
): Promise<AtomCommandResult<AgyNeedsYouMutationResult, unknown>> {
  return runAtomCommand(
    appAtomRegistry,
    agyNeedsYouEnvironment.snooze,
    { environmentId, input },
    { reportFailure: false },
  );
}

export function unsnoozeNeedsYou(
  environmentId: EnvironmentId,
  input: AgyNeedsYouItemActionInput,
): Promise<AtomCommandResult<AgyNeedsYouMutationResult, unknown>> {
  return runAtomCommand(
    appAtomRegistry,
    agyNeedsYouEnvironment.unsnooze,
    { environmentId, input },
    { reportFailure: false },
  );
}

export function dismissNeedsYou(
  environmentId: EnvironmentId,
  input: AgyNeedsYouItemActionInput,
): Promise<AtomCommandResult<AgyNeedsYouMutationResult, unknown>> {
  return runAtomCommand(
    appAtomRegistry,
    agyNeedsYouEnvironment.dismiss,
    { environmentId, input },
    { reportFailure: false },
  );
}

export function reopenNeedsYou(
  environmentId: EnvironmentId,
  input: AgyNeedsYouItemActionInput,
): Promise<AtomCommandResult<AgyNeedsYouMutationResult, unknown>> {
  return runAtomCommand(
    appAtomRegistry,
    agyNeedsYouEnvironment.reopen,
    { environmentId, input },
    { reportFailure: false },
  );
}

// Re-export pure client-runtime selectors & helpers directly for Wave B.
export {
  applyAgyNeedsYouDelta,
  dedupeNeedsYouNotificationKeys,
  EMPTY_NEEDS_YOU_STATE,
  filterNeedsYouItems,
  groupNeedsYouItems,
  needsYouEnvironmentIdsKey,
  sortNeedsYouItems,
  summarizeNeedsYouCounts,
  threadNotificationBadgeKey,
};

export type {
  AgyNeedsYouAcrossSnapshot,
  AgyNeedsYouClientState,
  AgyNeedsYouCounts,
  AgyNeedsYouGroupedResult,
  AgyNeedsYouNotificationDedupeResult,
  AgyNeedsYouStatusBucket,
  AgyNeedsYouStatusFilter,
  NeedsYouFilterOptions,
  NeedsYouSelectorSubject,
  PendingThreadNotificationKey,
  ScopedNeedsYouItem,
  WrappedNeedsYouItem,
};
