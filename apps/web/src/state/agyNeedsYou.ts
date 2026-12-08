import { useAtomValue } from "@effect/atom-react";
import type { ScopedNeedsYouItem } from "@t3tools/client-runtime/agy/selectors";
import {
  createAgyNeedsYouEnvironmentAtoms,
  needsYouEnvironmentIdsKey,
  type AgyNeedsYouAcrossSnapshot,
  type AgyNeedsYouClientState,
} from "@t3tools/client-runtime/state/agy-needs-you";
import type { AtomCommand, AtomCommandResult } from "@t3tools/client-runtime/state/runtime";
import type {
  AgyNeedsYouItemActionInput,
  AgyNeedsYouMutationResult,
  AgyNeedsYouResolveInput,
  AgyNeedsYouResolveResult,
  AgyNeedsYouSnoozeInput,
  EnvironmentId,
} from "@t3tools/contracts";
import * as Cause from "effect/Cause";
import { AsyncResult, Atom } from "effect/reactivity";

import { environmentCatalog } from "../connection/catalog";
import { connectionAtomRuntime } from "../connection/runtime";
import { appAtomRegistry } from "../rpc/atomRegistry";
import {
  type AgyBotsV2Action,
  useAgyBotsV2Available,
  useAgyBotsV2EnvironmentIds,
} from "./agyBotsV2";
import { serverEnvironment } from "./server";
import { useAtomCommand } from "./use-atom-command";

const needsYouServerConfigAtom = Atom.family((environmentId: EnvironmentId) =>
  Atom.make((get) => get(serverEnvironment.configValueAtom(environmentId)) ?? undefined).pipe(
    Atom.withLabel(`web-agy-needs-you:server-config:${environmentId}`),
  ),
);

const needsYouConnectionStateAtom = Atom.family((environmentId: EnvironmentId) =>
  Atom.make((get) => {
    const result = get(environmentCatalog.stateAtom(environmentId));
    return AsyncResult.isSuccess(result) ? result.value : undefined;
  }).pipe(Atom.withLabel(`web-agy-needs-you:connection-state:${environmentId}`)),
);

const agyNeedsYouEnvironment = createAgyNeedsYouEnvironmentAtoms(connectionAtomRuntime, {
  serverConfigValueAtom: needsYouServerConfigAtom,
  connectionStateAtom: needsYouConnectionStateAtom,
});

const agyNeedsYouDrawerOpenAtom = Atom.make(false).pipe(
  Atom.keepAlive,
  Atom.withLabel("web-agy-needs-you:drawer-open"),
);

export function setAgyNeedsYouDrawerOpen(open: boolean): void {
  appAtomRegistry.set(agyNeedsYouDrawerOpenAtom, open);
}

export function toggleAgyNeedsYouDrawer(): void {
  appAtomRegistry.set(agyNeedsYouDrawerOpenAtom, !appAtomRegistry.get(agyNeedsYouDrawerOpenAtom));
}

export function useAgyNeedsYouDrawerOpen(): boolean {
  return useAtomValue(agyNeedsYouDrawerOpenAtom) === true;
}

function unavailableResult<A>(message: string): Promise<AtomCommandResult<A, unknown>> {
  return Promise.resolve(AsyncResult.failure<A, unknown>(Cause.fail(new Error(message))));
}

function useGuardedAgyNeedsYouAction<W, A, E>(
  command: AtomCommand<{ environmentId: EnvironmentId; input: W }, A, E> & {
    readonly permissionAtom: (environmentId: EnvironmentId | null) => Atom.Atom<boolean>;
  },
  environmentId: EnvironmentId | null,
): AgyBotsV2Action<W, A, E> {
  const available = useAgyBotsV2Available(environmentId);
  const permitted = useAtomValue(command.permissionAtom(environmentId)) === true;
  const runCommand = useAtomCommand(command, { reportFailure: false });
  const allowed = available && permitted && environmentId !== null;

  return {
    allowed,
    run: (input: W) => {
      if (environmentId === null || !available) {
        return unavailableResult<A>(
          "Needs You inbox is not available on the target environment.",
        ) as Promise<AtomCommandResult<A, E>>;
      }
      if (!permitted) {
        return unavailableResult<A>(
          "You do not have permission to perform this action on the target environment.",
        ) as Promise<AtomCommandResult<A, E>>;
      }
      return runCommand({ environmentId, input });
    },
  };
}

export interface AgyNeedsYouBadgeCounts {
  readonly open: number;
  readonly critical: number;
}

const ZERO_NEEDS_YOU_BADGE_COUNTS: AgyNeedsYouBadgeCounts = { open: 0, critical: 0 };

export function nextNeedsYouBadgeCounts(
  previous: AgyNeedsYouBadgeCounts,
  open: number,
  critical: number,
): AgyNeedsYouBadgeCounts {
  if (previous.open === open && previous.critical === critical) {
    return previous;
  }
  return open === 0 && critical === 0 ? ZERO_NEEDS_YOU_BADGE_COUNTS : { open, critical };
}

const needsYouBadgeCountsAcrossAtom = Atom.family((environmentIdsKey: string) => {
  let previous: AgyNeedsYouBadgeCounts = ZERO_NEEDS_YOU_BADGE_COUNTS;
  return Atom.make((get): AgyNeedsYouBadgeCounts => {
    const snapshot = get(agyNeedsYouEnvironment.needsYouAcross(environmentIdsKey));
    const next = nextNeedsYouBadgeCounts(
      previous,
      snapshot?.openCount ?? 0,
      snapshot?.criticalCount ?? 0,
    );
    previous = next;
    return next;
  }).pipe(
    Atom.setIdleTTL(0),
    Atom.withLabel(`web-agy-needs-you:badge-counts:${environmentIdsKey}`),
  );
});

export function useAgyNeedsYouAcross(
  environmentIds?: readonly EnvironmentId[],
): AgyNeedsYouAcrossSnapshot {
  const supportedEnvironmentIds = useAgyBotsV2EnvironmentIds();
  const effectiveIds =
    environmentIds === undefined
      ? supportedEnvironmentIds
      : environmentIds.filter((id) => supportedEnvironmentIds.includes(id));
  const key = needsYouEnvironmentIdsKey(effectiveIds);
  return useAtomValue(agyNeedsYouEnvironment.needsYouAcross(key));
}

export function useAgyNeedsYouCounts(
  environmentIds?: readonly EnvironmentId[],
): AgyNeedsYouBadgeCounts {
  const supportedEnvironmentIds = useAgyBotsV2EnvironmentIds();
  const effectiveIds =
    environmentIds === undefined
      ? supportedEnvironmentIds
      : environmentIds.filter((id) => supportedEnvironmentIds.includes(id));
  const key = needsYouEnvironmentIdsKey(effectiveIds);
  return useAtomValue(needsYouBadgeCountsAcrossAtom(key));
}

export interface AgyNeedsYouActionPermissions {
  readonly canResolve: boolean;
  readonly canOperatePreview: boolean;
  readonly canLandWorktree: boolean;
}

export function useAgyNeedsYouActionPermissions(
  environmentId: EnvironmentId | null,
): AgyNeedsYouActionPermissions {
  const available = useAgyBotsV2Available(environmentId);
  const resolvePermitted =
    useAtomValue(agyNeedsYouEnvironment.resolve.permissionAtom(environmentId)) === true;
  const previewPermitted =
    useAtomValue(
      agyNeedsYouEnvironment.resolve.permissionAtom(environmentId, {
        actionType: "open_browser_takeover",
      }),
    ) === true;
  const landWorktreePermitted =
    useAtomValue(
      agyNeedsYouEnvironment.resolve.permissionAtom(environmentId, {
        actionType: "land_worktree",
      }),
    ) === true;
  return {
    canResolve: available && resolvePermitted,
    canOperatePreview: available && previewPermitted,
    canLandWorktree: available && landWorktreePermitted,
  };
}

export function useResolveAgyNeedsYou(
  environmentId: EnvironmentId | null,
): AgyBotsV2Action<AgyNeedsYouResolveInput, AgyNeedsYouResolveResult, unknown> {
  return useGuardedAgyNeedsYouAction(agyNeedsYouEnvironment.resolve, environmentId);
}

export function useSnoozeAgyNeedsYou(
  environmentId: EnvironmentId | null,
): AgyBotsV2Action<AgyNeedsYouSnoozeInput, AgyNeedsYouMutationResult, unknown> {
  return useGuardedAgyNeedsYouAction(agyNeedsYouEnvironment.snooze, environmentId);
}

export function useUnsnoozeAgyNeedsYou(
  environmentId: EnvironmentId | null,
): AgyBotsV2Action<AgyNeedsYouItemActionInput, AgyNeedsYouMutationResult, unknown> {
  return useGuardedAgyNeedsYouAction(agyNeedsYouEnvironment.unsnooze, environmentId);
}

export function useDismissAgyNeedsYou(
  environmentId: EnvironmentId | null,
): AgyBotsV2Action<AgyNeedsYouItemActionInput, AgyNeedsYouMutationResult, unknown> {
  return useGuardedAgyNeedsYouAction(agyNeedsYouEnvironment.dismiss, environmentId);
}

export function useReopenAgyNeedsYou(
  environmentId: EnvironmentId | null,
): AgyBotsV2Action<AgyNeedsYouItemActionInput, AgyNeedsYouMutationResult, unknown> {
  return useGuardedAgyNeedsYouAction(agyNeedsYouEnvironment.reopen, environmentId);
}

export type { AgyNeedsYouAcrossSnapshot, AgyNeedsYouClientState, ScopedNeedsYouItem };
