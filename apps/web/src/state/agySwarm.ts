// Fork: the swarm board of a thread and environment-wide active swarm state, read live.
import { useAtomValue } from "@effect/atom-react";
import {
  activeSwarmEnvironmentIdsKey,
  createAgySwarmEnvironmentAtoms,
  extractActiveSwarmStartedAt,
} from "@t3tools/client-runtime/state/agy-swarm";
import type { AtomCommand, AtomCommandResult } from "@t3tools/client-runtime/state/runtime";
import type {
  AgySwarmApplyLearningsInput,
  AgySwarmApplyLearningsResult,
  AgySwarmDistillLearningsInput,
  AgySwarmDistillLearningsResult,
  AgySwarmSnapshot,
  EnvironmentId,
  ThreadId,
} from "@t3tools/contracts";
import * as Cause from "effect/Cause";
import { AsyncResult, type Atom } from "effect/reactivity";
import { useMessages } from "gt-react";

import { connectionAtomRuntime } from "../connection/runtime";
import type { AgyBotsV2Action } from "./agyBotsV2";
import { useEnvironmentQuery } from "./query";
import { useAtomCommand } from "./use-atom-command";

export const agySwarmEnvironment = createAgySwarmEnvironmentAtoms(connectionAtomRuntime);

export interface AgySwarmView {
  /** Null while loading and when the thread is in no swarm; `loaded` tells them apart. */
  readonly swarm: AgySwarmSnapshot | null;
  readonly loaded: boolean;
  readonly error: string | null;
}

export function useAgySwarm(
  environmentId: EnvironmentId | null,
  threadId: ThreadId | null,
): AgySwarmView {
  const resolve = useMessages();
  const query = useEnvironmentQuery(
    environmentId === null || threadId === null
      ? null
      : agySwarmEnvironment.swarm({ environmentId, input: { threadId } }),
    resolve,
  );
  return { swarm: query.data, loaded: query.isSuccess, error: query.error };
}

export function useActiveSwarmThreads(
  environmentIds: Iterable<EnvironmentId>,
): ReadonlyMap<string, string> {
  return useAtomValue(
    agySwarmEnvironment.activeSwarmsAcross(activeSwarmEnvironmentIdsKey(environmentIds)),
  );
}

export function useActiveSwarmStartedAt(
  environmentId: EnvironmentId,
  threadId: ThreadId,
): string | null {
  return useAtomValue(agySwarmEnvironment.activeSwarms({ environmentId, input: {} }), (result) =>
    extractActiveSwarmStartedAt(result, threadId),
  );
}

function unavailableSwarmResult<A>(message: string): Promise<AtomCommandResult<A, unknown>> {
  return Promise.resolve(AsyncResult.failure<A, unknown>(Cause.fail(new Error(message))));
}

function useGuardedAgySwarmAction<W, A, E>(
  command: AtomCommand<{ environmentId: EnvironmentId; input: W }, A, E> & {
    readonly permissionAtom: (environmentId: EnvironmentId | null) => Atom.Atom<boolean>;
  },
  environmentId: EnvironmentId | null,
): AgyBotsV2Action<W, A, E> {
  const permitted = useAtomValue(command.permissionAtom(environmentId)) === true;
  const runCommand = useAtomCommand(command, { reportFailure: false });
  const allowed = permitted && environmentId !== null;

  return {
    allowed,
    run: (input: W) => {
      if (environmentId === null) {
        return unavailableSwarmResult<A>(
          "Swarm unification is not available without an active environment.",
        ) as Promise<AtomCommandResult<A, E>>;
      }
      if (!permitted) {
        return unavailableSwarmResult<A>(
          "You do not have permission to perform this swarm action on the target environment.",
        ) as Promise<AtomCommandResult<A, E>>;
      }
      return runCommand({ environmentId, input });
    },
  };
}

export function useDistillSwarmLearnings(
  environmentId: EnvironmentId | null,
): AgyBotsV2Action<AgySwarmDistillLearningsInput, AgySwarmDistillLearningsResult, unknown> {
  return useGuardedAgySwarmAction(agySwarmEnvironment.distillLearnings, environmentId);
}

export function useApplySwarmLearnings(
  environmentId: EnvironmentId | null,
): AgyBotsV2Action<AgySwarmApplyLearningsInput, AgySwarmApplyLearningsResult, unknown> {
  return useGuardedAgySwarmAction(agySwarmEnvironment.applyLearnings, environmentId);
}
