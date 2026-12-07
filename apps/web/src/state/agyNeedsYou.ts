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
  AgyNeedsYouSubscribeInput,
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

const EMPTY_NEEDS_YOU_RESULT_ATOM = Atom.make(
  AsyncResult.success<AgyNeedsYouClientState, unknown>(EMPTY_NEEDS_YOU_STATE),
).pipe(Atom.withLabel("web-agy-needs-you:empty"));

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

function extractNeedsYouState(
  result: AsyncResult.AsyncResult<AgyNeedsYouClientState, unknown>,
): AgyNeedsYouClientState {
  return AsyncResult.getOrElse(result, () => EMPTY_NEEDS_YOU_STATE);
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

export function useAgyNeedsYouEnvironment(
  environmentId: EnvironmentId | null,
  input: AgyNeedsYouSubscribeInput = { includeHistory: true },
): AgyNeedsYouClientState {
  const available = useAgyBotsV2Available(environmentId);
  const targetAtom =
    available && environmentId !== null
      ? agyNeedsYouEnvironment.needsYou({ environmentId, input })
      : EMPTY_NEEDS_YOU_RESULT_ATOM;
  return useAtomValue(targetAtom, extractNeedsYouState);
}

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

export function useAgyNeedsYouCounts(environmentIds?: readonly EnvironmentId[]): AgyNeedsYouCounts {
  const snapshot = useAgyNeedsYouAcross(environmentIds);
  return summarizeNeedsYouCounts(snapshot.items);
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
