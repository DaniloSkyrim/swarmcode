// Fork: Mobile-Nitro Swarm v2 & unification state wrapper over @t3tools/client-runtime/state/agy-swarm,
// @t3tools/client-runtime/agy/selectors, and @t3tools/client-runtime/agyComposerCommands.
import { useAtomValue } from "@effect/atom-react";
import {
  computeDagLayout,
  computeSwarmBudgetBurn,
  computeSwarmProgress,
  getSwarmStrategyPreset,
  SWARM_STRATEGY_PRESETS,
  type AgySwarmBudgetBurnSummary,
  type AgySwarmDagLayout,
  type AgySwarmDagLayoutEdge,
  type AgySwarmDagLayoutNode,
  type AgySwarmDagLayoutOptions,
  type AgySwarmMemberBudgetBurn,
  type AgySwarmProgressSource,
  type AgySwarmProgressSummary,
  type AgySwarmStrategyPreset,
  type AgySwarmStrategyRoleTemplate,
} from "@t3tools/client-runtime/agy/selectors";
import {
  applySwarmBudgetPresetToComposerText,
  applySwarmRoleModelsToComposerText,
  applySwarmStrategyToComposerText,
  extractSwarmBudgetPresetFromComposerText,
  extractSwarmRoleModelsFromComposerText,
  extractSwarmStrategyFromComposerText,
  isSwarmBoardComposerText,
  isSwarmBoardUiComposerText,
  type AgySwarmBudgetPreset,
} from "@t3tools/client-runtime/agyComposerCommands";
import {
  activeSwarmEnvironmentIdsKey,
  createAgySwarmEnvironmentAtoms,
  extractActiveSwarmStartedAt,
  hasActiveSwarm,
  mergeDeltaSwarmSnapshot,
} from "@t3tools/client-runtime/state/agy-swarm";
import {
  runAtomCommand,
  type AtomCommand,
  type AtomCommandResult,
} from "@t3tools/client-runtime/state/runtime";
import type {
  AgySwarmSnapshot,
  AgySwarmTaskGraph,
  EnvironmentId,
  ThreadId,
} from "@t3tools/contracts";
import * as Cause from "effect/Cause";
import { AsyncResult, Atom } from "effect/reactivity";
import { msg } from "gt-i18n";

import { connectionAtomRuntime } from "../connection/runtime.ts";
import { m } from "../i18n/messages.ts";
import { appAtomRegistry } from "./registry.ts";

export const agySwarmEnvironment = createAgySwarmEnvironmentAtoms(connectionAtomRuntime);

const NO_SWARM_RESULT_ATOM = Atom.make(
  AsyncResult.initial<AgySwarmSnapshot | null, never>(false),
).pipe(Atom.withLabel("nitro:agy-swarm:none"));
const FALSE_ATOM = Atom.make(false).pipe(Atom.withLabel("nitro:agy-swarm:false"));

export interface AgySwarmView {
  /** Null while loading and when the thread is in no swarm; `loaded` tells them apart. */
  readonly swarm: AgySwarmSnapshot | null;
  readonly loaded: boolean;
  readonly isPending: boolean;
  readonly error: string | null;
}

export interface AgySwarmCommand<W, A, E = unknown> {
  readonly allowed: boolean;
  readonly run: (input: W) => Promise<AtomCommandResult<A, E>>;
}

export interface AgySwarmDerivedState {
  readonly progress: AgySwarmProgressSummary;
  readonly budgetBurn: AgySwarmBudgetBurnSummary;
  readonly dagLayout: AgySwarmDagLayout;
}

export interface AgySwarmPermissions {
  readonly canPost: boolean;
  readonly canAdd: boolean;
  readonly canKill: boolean;
  readonly canRetry: boolean;
  readonly canRename: boolean;
  readonly canSetModel: boolean;
  readonly canPause: boolean;
  readonly canResume: boolean;
  readonly canRedirect: boolean;
  readonly canLand: boolean;
  readonly canLandBatch: boolean;
  readonly canInspectWorktree: boolean;
  readonly canMutateDag: boolean;
  readonly canUpdateBudgets: boolean;
  readonly canManageChannels: boolean;
  readonly canDistillLearnings: boolean;
  readonly canApplyLearnings: boolean;
}

function formatSwarmError(cause: Cause.Cause<unknown>): string {
  if (Cause.hasInterruptsOnly(cause)) return m(msg("The connection dropped before this finished."));
  const error = Cause.squash(cause);
  return error instanceof Error && error.message.trim().length > 0
    ? error.message
    : m(msg("The swarm request failed."));
}

function unavailableSwarmResult<A>(message: string): Promise<AtomCommandResult<A, unknown>> {
  return Promise.resolve(AsyncResult.failure<A, unknown>(Cause.fail(new Error(message))));
}

const EMPTY_TASK_GRAPH: AgySwarmTaskGraph = {
  nodes: [],
  ownershipConflicts: [],
  progressPercent: 0,
};

/** Canonical map key matching `activeSwarmsAcross` entries (`${environmentId}:${threadId}`). */
export function activeSwarmKey(environmentId: EnvironmentId, threadId: ThreadId): string {
  return `${environmentId}:${threadId}`;
}

/** Whether `(environmentId, threadId)` is currently present in an `activeSwarmsAcross` map. */
export function isThreadInActiveSwarm(
  activeSwarms: ReadonlyMap<string, string>,
  environmentId: EnvironmentId,
  threadId: ThreadId,
): boolean {
  return hasActiveSwarm(activeSwarms, { environmentId, id: threadId });
}

/** Derives DAG layout, weighted progress, and budget burn in one pure call for Swarm screens. */
export function deriveSwarmState(
  snapshot: AgySwarmSnapshot | null | undefined,
  dagOptions?: AgySwarmDagLayoutOptions,
): AgySwarmDerivedState {
  return {
    progress: computeSwarmProgress(snapshot),
    budgetBurn: computeSwarmBudgetBurn(snapshot),
    dagLayout: computeDagLayout(snapshot?.plan?.dag ?? EMPTY_TASK_GRAPH, dagOptions),
  };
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

/** Live Swarm v2 snapshot & delta stream for a thread. */
export function useAgySwarm(
  environmentId: EnvironmentId | null,
  threadId: ThreadId | null,
): AgySwarmView {
  const active = environmentId !== null && threadId !== null;
  const result = useAtomValue(
    active
      ? agySwarmEnvironment.swarm({ environmentId, input: { threadId } })
      : NO_SWARM_RESULT_ATOM,
  );
  if (!active) {
    return { swarm: null, loaded: false, isPending: false, error: null };
  }
  return {
    swarm: AsyncResult.getOrElse(result, () => null),
    loaded: result._tag === "Success",
    isPending: result.waiting,
    error: result._tag === "Failure" ? formatSwarmError(result.cause) : null,
  };
}

/** Alias for `useAgySwarm` returning the live hydrated Swarm v2 snapshot view. */
export const useAgySwarmSnapshot = useAgySwarm;

/** Derived DAG layout for a live swarm snapshot. */
export function useAgySwarmDagLayout(
  snapshot: AgySwarmSnapshot | null | undefined,
  options?: AgySwarmDagLayoutOptions,
): AgySwarmDagLayout {
  return computeDagLayout(snapshot?.plan?.dag ?? EMPTY_TASK_GRAPH, options);
}

/** Derived weighted progress summary for a live swarm snapshot. */
export function useAgySwarmProgress(
  snapshot: AgySwarmSnapshot | null | undefined,
): AgySwarmProgressSummary {
  return computeSwarmProgress(snapshot);
}

/** Derived per-member and total budget burn summary for a live swarm snapshot. */
export function useAgySwarmBudgetBurn(
  snapshot: AgySwarmSnapshot | null | undefined,
): AgySwarmBudgetBurnSummary {
  return computeSwarmBudgetBurn(snapshot);
}

type SwarmScopedCommand<W, A, E> = AtomCommand<
  { readonly environmentId: EnvironmentId; readonly input: W },
  A,
  E
> & {
  readonly permissionAtom: (environmentId: EnvironmentId | null) => Atom.Atom<boolean>;
};

function useGuardedSwarmCommand<W, A, E>(
  command: SwarmScopedCommand<W, A, E>,
  environmentId: EnvironmentId | null,
): AgySwarmCommand<W, A, E> {
  const permitted =
    useAtomValue(environmentId !== null ? command.permissionAtom(environmentId) : FALSE_ATOM) ===
    true;
  const allowed = environmentId !== null && permitted;

  return {
    allowed,
    run: (input: W) => {
      if (environmentId === null) {
        return unavailableSwarmResult<A>(
          m(msg("Swarm actions require an active environment.")),
        ) as Promise<AtomCommandResult<A, E>>;
      }
      if (!permitted) {
        return unavailableSwarmResult<A>(
          m(
            msg(
              "You do not have permission to perform this swarm action on the target environment.",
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

/** Aggregated permission flags for Swarm controls on an environment. */
export function useAgySwarmPermissions(environmentId: EnvironmentId | null): AgySwarmPermissions {
  const canPost =
    useAtomValue(
      environmentId !== null ? agySwarmEnvironment.post.permissionAtom(environmentId) : FALSE_ATOM,
    ) === true;
  const canAdd =
    useAtomValue(
      environmentId !== null ? agySwarmEnvironment.add.permissionAtom(environmentId) : FALSE_ATOM,
    ) === true;
  const canKill =
    useAtomValue(
      environmentId !== null ? agySwarmEnvironment.kill.permissionAtom(environmentId) : FALSE_ATOM,
    ) === true;
  const canRetry =
    useAtomValue(
      environmentId !== null ? agySwarmEnvironment.retry.permissionAtom(environmentId) : FALSE_ATOM,
    ) === true;
  const canRename =
    useAtomValue(
      environmentId !== null
        ? agySwarmEnvironment.renameSwarm.permissionAtom(environmentId)
        : FALSE_ATOM,
    ) === true;
  const canSetModel =
    useAtomValue(
      environmentId !== null
        ? agySwarmEnvironment.setModel.permissionAtom(environmentId)
        : FALSE_ATOM,
    ) === true;
  const canPause =
    useAtomValue(
      environmentId !== null ? agySwarmEnvironment.pause.permissionAtom(environmentId) : FALSE_ATOM,
    ) === true;
  const canResume =
    useAtomValue(
      environmentId !== null
        ? agySwarmEnvironment.resume.permissionAtom(environmentId)
        : FALSE_ATOM,
    ) === true;
  const canRedirect =
    useAtomValue(
      environmentId !== null
        ? agySwarmEnvironment.redirect.permissionAtom(environmentId)
        : FALSE_ATOM,
    ) === true;
  const canLand =
    useAtomValue(
      environmentId !== null ? agySwarmEnvironment.land.permissionAtom(environmentId) : FALSE_ATOM,
    ) === true;
  const canLandBatch =
    useAtomValue(
      environmentId !== null
        ? agySwarmEnvironment.landBatch.permissionAtom(environmentId)
        : FALSE_ATOM,
    ) === true;
  const canInspectWorktree =
    useAtomValue(
      environmentId !== null
        ? agySwarmEnvironment.worktreePreview.permissionAtom(environmentId)
        : FALSE_ATOM,
    ) === true;
  const canMutateDag =
    useAtomValue(
      environmentId !== null
        ? agySwarmEnvironment.mutateDag.permissionAtom(environmentId)
        : FALSE_ATOM,
    ) === true;
  const canUpdateBudgets =
    useAtomValue(
      environmentId !== null
        ? agySwarmEnvironment.updateBudgets.permissionAtom(environmentId)
        : FALSE_ATOM,
    ) === true;
  const canManageChannels =
    useAtomValue(
      environmentId !== null
        ? agySwarmEnvironment.channel.permissionAtom(environmentId)
        : FALSE_ATOM,
    ) === true;
  const canDistillLearnings =
    useAtomValue(
      environmentId !== null
        ? agySwarmEnvironment.distillLearnings.permissionAtom(environmentId)
        : FALSE_ATOM,
    ) === true;
  const canApplyLearnings =
    useAtomValue(
      environmentId !== null
        ? agySwarmEnvironment.applyLearnings.permissionAtom(environmentId)
        : FALSE_ATOM,
    ) === true;

  return {
    canPost,
    canAdd,
    canKill,
    canRetry,
    canRename,
    canSetModel,
    canPause,
    canResume,
    canRedirect,
    canLand,
    canLandBatch,
    canInspectWorktree,
    canMutateDag,
    canUpdateBudgets,
    canManageChannels,
    canDistillLearnings,
    canApplyLearnings,
  };
}

export function useSwarmSnapshotCommand(environmentId: EnvironmentId | null) {
  return useGuardedSwarmCommand(agySwarmEnvironment.snapshot, environmentId);
}

export function useSwarmPostMessage(environmentId: EnvironmentId | null) {
  return useGuardedSwarmCommand(agySwarmEnvironment.post, environmentId);
}

/** Add a worker to a swarm (supports recruiting a persistent bot via `input.botId`). */
export function useSwarmAddWorker(environmentId: EnvironmentId | null) {
  return useGuardedSwarmCommand(agySwarmEnvironment.add, environmentId);
}

export function useSwarmKillWorker(environmentId: EnvironmentId | null) {
  return useGuardedSwarmCommand(agySwarmEnvironment.kill, environmentId);
}

export function useSwarmRetryWorker(environmentId: EnvironmentId | null) {
  return useGuardedSwarmCommand(agySwarmEnvironment.retry, environmentId);
}

export function useSwarmRename(environmentId: EnvironmentId | null) {
  return useGuardedSwarmCommand(agySwarmEnvironment.renameSwarm, environmentId);
}

export function useSwarmLoadPosts(environmentId: EnvironmentId | null) {
  return useGuardedSwarmCommand(agySwarmEnvironment.loadPosts, environmentId);
}

export function useSwarmSetModel(environmentId: EnvironmentId | null) {
  return useGuardedSwarmCommand(agySwarmEnvironment.setModel, environmentId);
}

export function useSwarmPause(environmentId: EnvironmentId | null) {
  return useGuardedSwarmCommand(agySwarmEnvironment.pause, environmentId);
}

export function useSwarmResume(environmentId: EnvironmentId | null) {
  return useGuardedSwarmCommand(agySwarmEnvironment.resume, environmentId);
}

export function useSwarmRedirect(environmentId: EnvironmentId | null) {
  return useGuardedSwarmCommand(agySwarmEnvironment.redirect, environmentId);
}

export function useSwarmLand(environmentId: EnvironmentId | null) {
  return useGuardedSwarmCommand(agySwarmEnvironment.land, environmentId);
}

export function useSwarmLandBatch(environmentId: EnvironmentId | null) {
  return useGuardedSwarmCommand(agySwarmEnvironment.landBatch, environmentId);
}

export function useSwarmWorktreePreview(environmentId: EnvironmentId | null) {
  return useGuardedSwarmCommand(agySwarmEnvironment.worktreePreview, environmentId);
}

export function useSwarmWorktreeDiff(environmentId: EnvironmentId | null) {
  return useGuardedSwarmCommand(agySwarmEnvironment.worktreeDiff, environmentId);
}

export function useSwarmMutateDag(environmentId: EnvironmentId | null) {
  return useGuardedSwarmCommand(agySwarmEnvironment.mutateDag, environmentId);
}

export function useSwarmUpdateBudgets(environmentId: EnvironmentId | null) {
  return useGuardedSwarmCommand(agySwarmEnvironment.updateBudgets, environmentId);
}

export function useSwarmChannel(environmentId: EnvironmentId | null) {
  return useGuardedSwarmCommand(agySwarmEnvironment.channel, environmentId);
}

export function useSwarmDistillLearnings(environmentId: EnvironmentId | null) {
  return useGuardedSwarmCommand(agySwarmEnvironment.distillLearnings, environmentId);
}

export function useSwarmApplyLearnings(environmentId: EnvironmentId | null) {
  return useGuardedSwarmCommand(agySwarmEnvironment.applyLearnings, environmentId);
}

// Re-export pure client-runtime selectors, strategies, and composer directives for Wave B & C1.
export {
  activeSwarmEnvironmentIdsKey,
  applySwarmBudgetPresetToComposerText,
  applySwarmRoleModelsToComposerText,
  applySwarmStrategyToComposerText,
  computeDagLayout,
  computeSwarmBudgetBurn,
  computeSwarmProgress,
  extractActiveSwarmStartedAt,
  extractSwarmBudgetPresetFromComposerText,
  extractSwarmRoleModelsFromComposerText,
  extractSwarmStrategyFromComposerText,
  getSwarmStrategyPreset,
  hasActiveSwarm,
  isSwarmBoardComposerText,
  isSwarmBoardUiComposerText,
  mergeDeltaSwarmSnapshot,
  SWARM_STRATEGY_PRESETS,
};

export type {
  AgySwarmBudgetBurnSummary,
  AgySwarmBudgetPreset,
  AgySwarmDagLayout,
  AgySwarmDagLayoutEdge,
  AgySwarmDagLayoutNode,
  AgySwarmDagLayoutOptions,
  AgySwarmMemberBudgetBurn,
  AgySwarmProgressSource,
  AgySwarmProgressSummary,
  AgySwarmStrategyPreset,
  AgySwarmStrategyRoleTemplate,
};
