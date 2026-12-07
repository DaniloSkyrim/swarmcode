// Fork: environment-wide active swarm state on mobile, shared with web via client-runtime.
import { useAtomValue } from "@effect/atom-react";
import {
  activeSwarmEnvironmentIdsKey,
  createAgySwarmEnvironmentAtoms,
  extractActiveSwarmStartedAt,
} from "@t3tools/client-runtime/state/agy-swarm";
import type {
  AgySwarmApplyLearningsInput,
  AgySwarmApplyLearningsResult,
  AgySwarmDistillLearningsInput,
  AgySwarmDistillLearningsResult,
  AgySwarmSnapshot,
  EnvironmentId,
  ThreadId,
} from "@t3tools/contracts";
import { Atom } from "effect/reactivity";
import { useGT } from "gt-react-native";

import { connectionAtomRuntime } from "../connection/runtime";
import { settleSwarmBotCommand } from "../features/swarm-bot/swarm-bot-commands";
import { useEnvironmentQuery } from "./query";
import { useAtomCommand } from "./use-atom-command";

export const agySwarmEnvironment = createAgySwarmEnvironmentAtoms(connectionAtomRuntime);

const EMPTY_FALSE_ATOM = Atom.make(false).pipe(Atom.withLabel("mobile-agy-swarm:permission:false"));

export interface AgySwarmView {
  readonly swarm: AgySwarmSnapshot | null;
  readonly loaded: boolean;
  readonly error: string | null;
}

export function useAgySwarm(
  environmentId: EnvironmentId | null,
  threadId: ThreadId | null,
): AgySwarmView {
  const query = useEnvironmentQuery(
    environmentId === null || threadId === null
      ? null
      : agySwarmEnvironment.swarm({ environmentId, input: { threadId } }),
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

/** Distill swarm learnings into an editable memory & playbook consolidation proposal. */
export function useMobileSwarmDistillLearnings(environmentId: EnvironmentId | null) {
  const gt = useGT();
  const canDistill = useAtomValue(
    environmentId !== null
      ? agySwarmEnvironment.distillLearnings.permissionAtom(environmentId)
      : EMPTY_FALSE_ATOM,
  );
  const run = useAtomCommand(agySwarmEnvironment.distillLearnings, { reportFailure: false });
  const distillLearnings = (
    input: AgySwarmDistillLearningsInput,
    fallbackMessage?: string,
  ): Promise<AgySwarmDistillLearningsResult | null> => {
    if (environmentId === null) return Promise.resolve(null);
    return settleSwarmBotCommand(
      run({ environmentId, input }),
      fallbackMessage ?? gt`Could not distill learnings from this swarm`,
    );
  };
  return { distillLearnings, canDistill } as const;
}

/** Apply or dismiss a distilled learning consolidation proposal back into persistent bots. */
export function useMobileSwarmApplyLearnings(environmentId: EnvironmentId | null) {
  const gt = useGT();
  const canApply = useAtomValue(
    environmentId !== null
      ? agySwarmEnvironment.applyLearnings.permissionAtom(environmentId)
      : EMPTY_FALSE_ATOM,
  );
  const run = useAtomCommand(agySwarmEnvironment.applyLearnings, { reportFailure: false });
  const applyLearnings = (
    input: AgySwarmApplyLearningsInput,
    fallbackMessage?: string,
  ): Promise<AgySwarmApplyLearningsResult | null> => {
    if (environmentId === null) return Promise.resolve(null);
    return settleSwarmBotCommand(
      run({ environmentId, input }),
      fallbackMessage ?? gt`Could not apply learnings`,
    );
  };
  return { applyLearnings, canApply } as const;
}
