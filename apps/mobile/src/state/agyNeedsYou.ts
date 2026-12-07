// Fork: Mobile Unified "Needs You" Action Inbox state hooks backed by client-runtime delta streams
// and permission-gated 1-click RPC commands. Gracefully degrades on older servers without V2.
import { useAtomValue } from "@effect/atom-react";
import {
  summarizeNeedsYouCounts,
  type AgyNeedsYouCounts,
  type ScopedNeedsYouItem,
} from "@t3tools/client-runtime/agy/selectors";
import {
  createAgyNeedsYouEnvironmentAtoms,
  EMPTY_NEEDS_YOU_STATE,
  needsYouEnvironmentIdsKey,
  type AgyNeedsYouClientState,
} from "@t3tools/client-runtime/state/agy-needs-you";
import type {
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
import { useGT } from "gt-react-native";

import { environmentCatalog } from "../connection/catalog";
import { connectionAtomRuntime } from "../connection/runtime";
import { settleSwarmBotCommand } from "../features/swarm-bot/swarm-bot-commands";
import type { EnvironmentPresentation } from "./environments";
import { serverEnvironment } from "./server";
import { hasAgyBotsV2Capability, useHasAgyBotsV2Capability } from "./swarmBot";
import { useAtomCommand } from "./use-atom-command";

export const agyNeedsYouEnvironment = createAgyNeedsYouEnvironmentAtoms(connectionAtomRuntime, {
  serverConfigValueAtom: (environmentId) =>
    Atom.map(serverEnvironment.configValueAtom(environmentId), (config) => config ?? undefined),
  connectionStateAtom: (environmentId) =>
    Atom.map(environmentCatalog.stateAtom(environmentId), (result) =>
      Option.getOrUndefined(AsyncResult.value(result)),
    ),
});

const EMPTY_FALSE_ATOM = Atom.make(false).pipe(
  Atom.withLabel("mobile-agy-needs-you:permission:false"),
);
const EMPTY_SINGLE_ENV_ATOM = Atom.make(
  AsyncResult.success<AgyNeedsYouClientState, never>(EMPTY_NEEDS_YOU_STATE),
).pipe(Atom.withLabel("mobile-agy-needs-you:single:empty"));

export interface MobileNeedsYouAcrossResult {
  readonly items: ReadonlyArray<ScopedNeedsYouItem>;
  readonly openCount: number;
  readonly criticalCount: number;
  readonly hasV2Environments: boolean;
}

/** Lazy multi-environment Needs You inbox across connected V2 environments. */
export function useMobileNeedsYouAcross(
  environments: ReadonlyArray<EnvironmentPresentation>,
): MobileNeedsYouAcrossResult {
  const v2Environments = environments.filter(hasAgyBotsV2Capability);
  const key = needsYouEnvironmentIdsKey(
    v2Environments.map((environment) => environment.environmentId),
  );
  const snapshot = useAtomValue(agyNeedsYouEnvironment.needsYouAcross(key));
  return {
    items: snapshot.items,
    openCount: snapshot.openCount,
    criticalCount: snapshot.criticalCount,
    hasV2Environments: v2Environments.length > 0,
  };
}

/** Single-environment lazy Needs You stream (returns empty state on legacy servers). */
export function useMobileNeedsYouForEnvironment(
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

/** Summarized actionable, snoozed, and history counts across connected V2 environments. */
export function useMobileNeedsYouCounts(
  environments: ReadonlyArray<EnvironmentPresentation>,
): AgyNeedsYouCounts {
  const { items } = useMobileNeedsYouAcross(environments);
  return summarizeNeedsYouCounts(items);
}

/** Permission gates for every 1-click Needs You mutation on a target environment. */
export function useMobileNeedsYouPermissions(environmentId: EnvironmentId | null) {
  const hasV2 = useHasAgyBotsV2Capability(environmentId);
  const canResolve = useAtomValue(
    environmentId !== null && hasV2
      ? agyNeedsYouEnvironment.resolve.permissionAtom(environmentId)
      : EMPTY_FALSE_ATOM,
  );
  const canOperatePreview = useAtomValue(
    environmentId !== null && hasV2
      ? agyNeedsYouEnvironment.resolve.permissionAtom(environmentId, {
          actionType: "open_browser_takeover",
        })
      : EMPTY_FALSE_ATOM,
  );
  const canLandWorktree = useAtomValue(
    environmentId !== null && hasV2
      ? agyNeedsYouEnvironment.resolve.permissionAtom(environmentId, {
          actionType: "land_worktree",
        })
      : EMPTY_FALSE_ATOM,
  );
  const canSnooze = useAtomValue(
    environmentId !== null && hasV2
      ? agyNeedsYouEnvironment.snooze.permissionAtom(environmentId)
      : EMPTY_FALSE_ATOM,
  );
  const canUnsnooze = useAtomValue(
    environmentId !== null && hasV2
      ? agyNeedsYouEnvironment.unsnooze.permissionAtom(environmentId)
      : EMPTY_FALSE_ATOM,
  );
  const canDismiss = useAtomValue(
    environmentId !== null && hasV2
      ? agyNeedsYouEnvironment.dismiss.permissionAtom(environmentId)
      : EMPTY_FALSE_ATOM,
  );
  const canReopen = useAtomValue(
    environmentId !== null && hasV2
      ? agyNeedsYouEnvironment.reopen.permissionAtom(environmentId)
      : EMPTY_FALSE_ATOM,
  );
  return {
    canResolve,
    canOperatePreview,
    canLandWorktree,
    canSnooze,
    canUnsnooze,
    canDismiss,
    canReopen,
  } as const;
}

export function useMobileResolveNeedsYou(environmentId: EnvironmentId | null = null) {
  const gt = useGT();
  const hasV2 = useHasAgyBotsV2Capability(environmentId);
  const canResolve = useAtomValue(
    environmentId !== null && hasV2
      ? agyNeedsYouEnvironment.resolve.permissionAtom(environmentId)
      : EMPTY_FALSE_ATOM,
  );
  const run = useAtomCommand(agyNeedsYouEnvironment.resolve, { reportFailure: false });
  const resolve = (
    targetEnvironmentId: EnvironmentId,
    input: AgyNeedsYouResolveInput,
    fallbackMessage?: string,
  ): Promise<AgyNeedsYouResolveResult | null> =>
    settleSwarmBotCommand(
      run({ environmentId: targetEnvironmentId, input }),
      fallbackMessage ?? gt`Could not complete that action`,
    );
  return { resolve, canResolve } as const;
}

export function useMobileSnoozeNeedsYou(environmentId: EnvironmentId | null = null) {
  const gt = useGT();
  const hasV2 = useHasAgyBotsV2Capability(environmentId);
  const canSnooze = useAtomValue(
    environmentId !== null && hasV2
      ? agyNeedsYouEnvironment.snooze.permissionAtom(environmentId)
      : EMPTY_FALSE_ATOM,
  );
  const run = useAtomCommand(agyNeedsYouEnvironment.snooze, { reportFailure: false });
  const snooze = (
    targetEnvironmentId: EnvironmentId,
    input: AgyNeedsYouSnoozeInput,
  ): Promise<AgyNeedsYouMutationResult | null> =>
    settleSwarmBotCommand(
      run({ environmentId: targetEnvironmentId, input }),
      gt`Could not snooze this item`,
    );
  return { snooze, canSnooze } as const;
}

export function useMobileUnsnoozeNeedsYou(environmentId: EnvironmentId | null = null) {
  const gt = useGT();
  const hasV2 = useHasAgyBotsV2Capability(environmentId);
  const canUnsnooze = useAtomValue(
    environmentId !== null && hasV2
      ? agyNeedsYouEnvironment.unsnooze.permissionAtom(environmentId)
      : EMPTY_FALSE_ATOM,
  );
  const run = useAtomCommand(agyNeedsYouEnvironment.unsnooze, { reportFailure: false });
  const unsnooze = (
    targetEnvironmentId: EnvironmentId,
    input: AgyNeedsYouItemActionInput,
  ): Promise<AgyNeedsYouMutationResult | null> =>
    settleSwarmBotCommand(
      run({ environmentId: targetEnvironmentId, input }),
      gt`Could not unsnooze this item`,
    );
  return { unsnooze, canUnsnooze } as const;
}

export function useMobileDismissNeedsYou(environmentId: EnvironmentId | null = null) {
  const gt = useGT();
  const hasV2 = useHasAgyBotsV2Capability(environmentId);
  const canDismiss = useAtomValue(
    environmentId !== null && hasV2
      ? agyNeedsYouEnvironment.dismiss.permissionAtom(environmentId)
      : EMPTY_FALSE_ATOM,
  );
  const run = useAtomCommand(agyNeedsYouEnvironment.dismiss, { reportFailure: false });
  const dismiss = (
    targetEnvironmentId: EnvironmentId,
    input: AgyNeedsYouItemActionInput,
  ): Promise<AgyNeedsYouMutationResult | null> =>
    settleSwarmBotCommand(
      run({ environmentId: targetEnvironmentId, input }),
      gt`Could not dismiss this item`,
    );
  return { dismiss, canDismiss } as const;
}

export function useMobileReopenNeedsYou(environmentId: EnvironmentId | null = null) {
  const gt = useGT();
  const hasV2 = useHasAgyBotsV2Capability(environmentId);
  const canReopen = useAtomValue(
    environmentId !== null && hasV2
      ? agyNeedsYouEnvironment.reopen.permissionAtom(environmentId)
      : EMPTY_FALSE_ATOM,
  );
  const run = useAtomCommand(agyNeedsYouEnvironment.reopen, { reportFailure: false });
  const reopen = (
    targetEnvironmentId: EnvironmentId,
    input: AgyNeedsYouItemActionInput,
  ): Promise<AgyNeedsYouMutationResult | null> =>
    settleSwarmBotCommand(
      run({ environmentId: targetEnvironmentId, input }),
      gt`Could not reopen this item`,
    );
  return { reopen, canReopen } as const;
}
