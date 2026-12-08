// Fork: the swarm runtime. Members are ordinary T3 threads; the board, membership, and
// wakeups live here and persist as JSON next to the state database, so upstream migrations
// never see them.
import {
  AGY_SWARM_TITLE_MAX_LENGTH,
  ANTIGRAVITY_ORCHESTRATOR_MODEL,
  type AgyActiveSwarm,
  type AgyActiveSwarmsSnapshot,
  type AgyFailoverTrigger,
  type AgyFallbackModelEntry,
  type AgySwarmDagMutation,
  type AgySwarmExecutiveSummary,
  type AgySwarmKind,
  type AgySwarmLandBatchResult,
  type AgySwarmLandResult,
  type AgySwarmLandStrategy,
  type AgySwarmMemberFailureClass,
  type AgySwarmMemberName,
  type AgySwarmMemberState,
  type AgySwarmMetrics,
  type AgySwarmMutateDagResult,
  type AgySwarmPlan,
  type AgySwarmPost,
  type AgySwarmSnapshot,
  type AgySwarmStrategyMode,
  type AgySwarmTimelineEvent,
  type AgySwarmTimelineEventKind,
  type AgySwarmWakePolicy,
  type AgySwarmWorktreeDiffResult,
  type AgySwarmWorktreePreviewResult,
  type BotBeePersonality,
  type BotId,
  CommandId,
  isAntigravityLegacyOrchestratorModel,
  linkOriginIsFenced,
  MessageId,
  type ModelSelection,
  type OrchestrationV2DomainEvent,
  type OrchestrationV2ThreadShell,
  type OrchestrationV2TurnItem,
  ProjectId,
  ProviderInstanceId,
  type SelectProviderOptionDescriptor,
  type ServerProviderModel,
  ThreadId,
} from "@t3tools/contracts";
import { randomUuidV4 } from "@t3tools/provider-core/server/randomUuid";
import { modelSelectionCommandType } from "@t3tools/shared/model";
import {
  classifyToolActivity,
  collectToolFilePaths,
  searchToolLabelParts,
} from "@t3tools/shared/toolActivity";
import * as Cause from "effect/Cause";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import { ChildProcess, ChildProcessSpawner } from "effect/process";
import * as PubSub from "effect/PubSub";
import * as Queue from "effect/Queue";
import * as Schedule from "effect/Schedule";
import * as Schema from "effect/Schema";
import type * as Scope from "effect/Scope";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";

import { createdOverLink } from "../../bots/BotLinkAccess.ts";
import * as BotService from "../../bots/BotService.ts";
import * as ServerConfig from "../../config.ts";
import * as GitWorkflowService from "../../git/GitWorkflowService.ts";
import * as Orchestrator from "../../orchestration-v2/Orchestrator.ts";
import * as ThreadLaunchService from "../../orchestration-v2/ThreadLaunchService.ts";
import * as ThreadManagementService from "../../orchestration-v2/ThreadManagementService.ts";
import * as ProjectService from "../../project/ProjectService.ts";
import * as ProviderRegistry from "../../provider/ProviderRegistry.ts";
import { forkParked, withoutParentSpan } from "../../serverActivation.ts";
import * as AgyBotThreadRegistry from "../AgyBotThreadRegistry.ts";
import * as AgyDatabase from "../AgyDatabase.ts";
import { SWARM_WORKER_PREAMBLE } from "../agyPrompts.ts";
import * as AgyBotProfileService from "../bots/AgyBotProfileService.ts";
import { classifyFailoverError } from "../bots/failoverClassifier.ts";
import * as Board from "./swarmBoard.ts";
import type { SwarmConsolidationSourceData } from "./swarmConsolidationCore.ts";
import { applyDagMutation, detectOwnershipDrift } from "./swarmDag.ts";
import { createInitialStrategyDagSkeleton } from "./swarmModes.ts";
import {
  buildSwarmCheckpointRecord,
  computeRestartWakePlan,
  hasEligibleFallbackCandidate,
  loadAllSwarmCheckpoints,
  saveSwarmCheckpoint,
} from "./swarmRecoveryCore.ts";
import {
  landBatch as runLandBatch,
  parseNumstat,
  parsePorcelainDirtyFiles,
  worktreeDiff as runWorktreeDiff,
  worktreePreview as runWorktreePreview,
} from "./swarmWorktreeConsolidator.ts";

export class AgySwarmError extends Schema.TaggedError<AgySwarmError>()("AgySwarmError", {
  reason: Schema.String,
}) {
  override get message(): string {
    return this.reason;
  }
}

const refuse = (reason: string) => Effect.fail(new AgySwarmError({ reason }));

export interface AddWorkerSpec {
  readonly name: string;
  readonly brief: string;
  readonly model?: string | undefined;
  readonly reasoningEffort?: string | undefined;
  readonly fork?: string | undefined;
  readonly workspace?: "inherit" | "worktree" | undefined;
  readonly channels?: ReadonlyArray<string> | undefined;
  readonly owns?: ReadonlyArray<string> | undefined;
  readonly readOnly?: boolean | undefined;
  readonly manager?: boolean | undefined;
  readonly botId?: BotId | undefined;
  readonly fallbackModels?: ReadonlyArray<AgyFallbackModelEntry> | undefined;
  readonly taskNodeIds?: ReadonlyArray<string> | undefined;
}

export interface AddSwarmMetaInput {
  readonly title?: string | undefined;
  readonly kind?: AgySwarmKind | undefined;
  readonly goal?: AgySwarmPlan["goal"] | undefined;
  readonly planTasks?: AgySwarmPlan["tasks"] | undefined;
  readonly threads?: AgySwarmPlan["threads"] | undefined;
  readonly mode?: AgySwarmPlan["mode"] | undefined;
  readonly integrityMode?: AgySwarmPlan["integrityMode"] | undefined;
  readonly projectDir?: AgySwarmPlan["projectDir"] | undefined;
  readonly artifacts?: AgySwarmPlan["artifacts"] | undefined;
  readonly milestones?: AgySwarmPlan["milestones"] | undefined;
  readonly rounds?: AgySwarmPlan["rounds"] | undefined;
  readonly finalAudit?: AgySwarmPlan["finalAudit"] | undefined;
  readonly strategy?: AgySwarmStrategyMode | undefined;
  readonly dag?: AgySwarmPlan["dag"] | undefined;
  readonly wakePolicy?: AgySwarmWakePolicy | undefined;
  readonly batchWakeTimeoutSec?: number | undefined;
  readonly sharedBrief?: string | undefined;
}

export type AddInput = (
  | {
      readonly name: string;
      readonly brief: string;
      readonly model?: string | undefined;
      readonly reasoningEffort?: string | undefined;
      readonly n?: number | undefined;
      readonly tasks?: ReadonlyArray<string> | undefined;
      readonly fork?: string | undefined;
      readonly workspace?: "inherit" | "worktree" | undefined;
      readonly channels?: ReadonlyArray<string> | undefined;
      readonly owns?: ReadonlyArray<string> | undefined;
      readonly readOnly?: boolean | undefined;
      readonly manager?: boolean | undefined;
      readonly botId?: BotId | undefined;
      readonly fallbackModels?: ReadonlyArray<AgyFallbackModelEntry> | undefined;
      readonly taskNodeIds?: ReadonlyArray<string> | undefined;
      readonly workers?: undefined;
    }
  | {
      readonly workers: ReadonlyArray<AddWorkerSpec>;
    }
) &
  AddSwarmMetaInput;

export interface SetModelInput {
  readonly name?: string | undefined;
  readonly model: string;
  readonly reasoningEffort?: string | undefined;
  readonly resume?: boolean | undefined;
  readonly stopIfWorking?: boolean | undefined;
}

export interface LandInput {
  readonly name: string;
  readonly strategy?: AgySwarmLandStrategy | undefined;
  readonly killAfter?: boolean | undefined;
}

export interface PauseInput {
  readonly name?: string | undefined;
  readonly reason?: string | undefined;
}

export interface ResumeInput {
  readonly name?: string | undefined;
  readonly message?: string | undefined;
}

export interface RedirectInput {
  readonly name: string;
  readonly instruction: string;
  readonly channel?: string | undefined;
  /** Force hard stop + queued redirect turn instead of attempting non-destructive active steer first. */
  readonly hard?: boolean | undefined;
}

export interface LandBatchInput {
  readonly names: ReadonlyArray<AgySwarmMemberName>;
  readonly strategy?: AgySwarmLandStrategy | undefined;
  readonly killAfter?: boolean | undefined;
  readonly stopOnConflict?: boolean | undefined;
}

export interface WorktreePreviewInput {
  readonly names?: ReadonlyArray<AgySwarmMemberName> | undefined;
  readonly strategy?: AgySwarmLandStrategy | undefined;
}

export interface WorktreeDiffInput {
  readonly name: AgySwarmMemberName;
  readonly maxBytes?: number | undefined;
}

export interface ChannelInput {
  readonly op: "create" | "join" | "leave" | "archive" | "list";
  readonly channel?: string | undefined;
  readonly topic?: string | undefined;
  readonly name?: string | undefined;
}

export interface PlanUpdateInput {
  readonly goal?: AgySwarmPlan["goal"] | undefined;
  readonly tasks?: AgySwarmPlan["tasks"] | undefined;
  readonly threads?: AgySwarmPlan["threads"] | undefined;
  readonly mode?: AgySwarmPlan["mode"] | undefined;
  readonly integrityMode?: AgySwarmPlan["integrityMode"] | undefined;
  readonly projectDir?: AgySwarmPlan["projectDir"] | undefined;
  readonly artifacts?: AgySwarmPlan["artifacts"] | undefined;
  readonly milestones?: AgySwarmPlan["milestones"] | undefined;
  readonly rounds?: AgySwarmPlan["rounds"] | undefined;
  readonly finalAudit?: AgySwarmPlan["finalAudit"] | undefined;
  readonly strategy?: AgySwarmStrategyMode | undefined;
  readonly dag?: AgySwarmPlan["dag"] | undefined;
  readonly timeline?: AgySwarmPlan["timeline"] | undefined;
  readonly executiveSummary?: AgySwarmPlan["executiveSummary"] | undefined;
}

export interface AgySwarmShape {
  readonly status: (callerThreadId: ThreadId) => Effect.Effect<string, AgySwarmError>;
  readonly models: (
    callerThreadId: ThreadId,
    input?: { readonly all?: boolean | undefined },
  ) => Effect.Effect<string, AgySwarmError>;
  readonly add: (callerThreadId: ThreadId, input: AddInput) => Effect.Effect<string, AgySwarmError>;
  readonly kill: (
    callerThreadId: ThreadId,
    name: string | ReadonlyArray<string>,
    input?: { readonly force?: boolean | undefined },
  ) => Effect.Effect<string, AgySwarmError>;
  readonly land: (
    callerThreadId: ThreadId,
    input: LandInput,
  ) => Effect.Effect<string, AgySwarmError>;
  readonly setModel: (
    callerThreadId: ThreadId,
    input: SetModelInput,
  ) => Effect.Effect<string, AgySwarmError>;
  readonly setTitle: (
    callerThreadId: ThreadId,
    title: string,
    kind: AgySwarmKind | undefined,
  ) => Effect.Effect<string, AgySwarmError>;
  readonly setPlan: (
    callerThreadId: ThreadId,
    plan: PlanUpdateInput,
  ) => Effect.Effect<string, AgySwarmError>;
  readonly channel: (
    callerThreadId: ThreadId,
    input: ChannelInput,
  ) => Effect.Effect<string, AgySwarmError>;
  readonly post: (
    callerThreadId: ThreadId,
    input: { readonly text: string; readonly channel?: string | undefined },
  ) => Effect.Effect<
    {
      readonly seq: number;
      readonly mentions: ReadonlyArray<string>;
      readonly note?: string | undefined;
    },
    AgySwarmError
  >;
  readonly read: (
    callerThreadId: ThreadId,
    input: {
      readonly since?: number | undefined;
      readonly channel?: string | undefined;
      readonly limit?: number | undefined;
      readonly seqs?: ReadonlyArray<number> | undefined;
      readonly includeBriefs?: boolean | undefined;
      readonly includeSystem?: boolean | undefined;
    },
  ) => Effect.Effect<{ readonly posts: string; readonly head: number }, AgySwarmError>;
  readonly wait: (
    callerThreadId: ThreadId,
    input: {
      readonly since?: number | undefined;
      readonly mentionsOnly?: boolean | undefined;
      readonly timeoutSeconds?: number | undefined;
    },
  ) => Effect.Effect<
    { readonly posts: string; readonly head: number; readonly timedOut: boolean },
    AgySwarmError
  >;
  readonly userPost: (
    threadId: ThreadId,
    input: { readonly text: string; readonly channel?: string | undefined },
  ) => Effect.Effect<
    {
      readonly seq: number;
      readonly mentions: ReadonlyArray<string>;
      readonly note?: string | undefined;
    },
    AgySwarmError
  >;
  readonly userKill: (
    threadId: ThreadId,
    input: { readonly name: string; readonly force?: boolean | undefined },
  ) => Effect.Effect<string, AgySwarmError>;
  readonly userRetry: (
    threadId: ThreadId,
    input: { readonly name: string; readonly message?: string | undefined },
  ) => Effect.Effect<string, AgySwarmError>;
  readonly userAdd: (
    threadId: ThreadId,
    input: AddWorkerSpec,
  ) => Effect.Effect<string, AgySwarmError>;
  readonly renameFromUi: (
    threadId: ThreadId,
    input: { readonly title: string },
  ) => Effect.Effect<{ readonly title: string }, AgySwarmError>;
  readonly loadPosts: (
    threadId: ThreadId,
    input: { readonly beforeSeq: number; readonly limit?: number | undefined },
  ) => Effect.Effect<
    { readonly posts: ReadonlyArray<AgySwarmPost>; readonly hasMore: boolean },
    AgySwarmError
  >;
  readonly snapshot: (threadId: ThreadId) => Effect.Effect<AgySwarmSnapshot | null>;
  readonly getFullSnapshot: (threadId: ThreadId) => Effect.Effect<AgySwarmSnapshot | null>;
  readonly changes: (threadId: ThreadId) => Stream.Stream<AgySwarmSnapshot | null>;
  readonly activeSnapshot: Effect.Effect<AgyActiveSwarmsSnapshot>;
  readonly activeChanges: Stream.Stream<AgyActiveSwarmsSnapshot>;
  readonly pause: (
    callerThreadId: ThreadId,
    input: PauseInput,
  ) => Effect.Effect<string, AgySwarmError>;
  readonly resume: (
    callerThreadId: ThreadId,
    input: ResumeInput,
  ) => Effect.Effect<string, AgySwarmError>;
  readonly redirect: (
    callerThreadId: ThreadId,
    input: RedirectInput,
  ) => Effect.Effect<string, AgySwarmError>;
  readonly landStructured: (
    callerThreadId: ThreadId,
    input: LandInput,
  ) => Effect.Effect<AgySwarmLandResult, AgySwarmError>;
  readonly landBatch: (
    callerThreadId: ThreadId,
    input: LandBatchInput,
  ) => Effect.Effect<AgySwarmLandBatchResult, AgySwarmError>;
  readonly worktreePreview: (
    callerThreadId: ThreadId,
    input: WorktreePreviewInput,
  ) => Effect.Effect<AgySwarmWorktreePreviewResult, AgySwarmError>;
  readonly worktreeDiff: (
    callerThreadId: ThreadId,
    input: WorktreeDiffInput,
  ) => Effect.Effect<AgySwarmWorktreeDiffResult, AgySwarmError>;
  readonly mutateDag: (
    callerThreadId: ThreadId,
    mutation: AgySwarmDagMutation,
  ) => Effect.Effect<AgySwarmMutateDagResult, AgySwarmError>;
  readonly userSetModel: (
    threadId: ThreadId,
    input: SetModelInput,
  ) => Effect.Effect<string, AgySwarmError>;
  readonly userPause: (
    threadId: ThreadId,
    input: PauseInput,
  ) => Effect.Effect<string, AgySwarmError>;
  readonly userResume: (
    threadId: ThreadId,
    input: ResumeInput,
  ) => Effect.Effect<string, AgySwarmError>;
  readonly userRedirect: (
    threadId: ThreadId,
    input: RedirectInput,
  ) => Effect.Effect<string, AgySwarmError>;
  readonly userLand: (
    threadId: ThreadId,
    input: LandInput,
  ) => Effect.Effect<AgySwarmLandResult, AgySwarmError>;
  readonly userLandBatch: (
    threadId: ThreadId,
    input: LandBatchInput,
  ) => Effect.Effect<AgySwarmLandBatchResult, AgySwarmError>;
  readonly userWorktreePreview: (
    threadId: ThreadId,
    input: WorktreePreviewInput,
  ) => Effect.Effect<AgySwarmWorktreePreviewResult, AgySwarmError>;
  readonly userWorktreeDiff: (
    threadId: ThreadId,
    input: WorktreeDiffInput,
  ) => Effect.Effect<AgySwarmWorktreeDiffResult, AgySwarmError>;
  readonly userMutateDag: (
    threadId: ThreadId,
    mutation: AgySwarmDagMutation,
  ) => Effect.Effect<AgySwarmMutateDagResult, AgySwarmError>;
  readonly userChannel: (
    threadId: ThreadId,
    input: {
      readonly op: "create" | "archive";
      readonly channel: string;
      readonly topic?: string | undefined;
    },
  ) => Effect.Effect<string, AgySwarmError>;
  readonly applyMemberFailover?: (
    threadId: ThreadId,
    input: {
      readonly name: string;
      readonly model: string;
      readonly trigger: AgyFailoverTrigger;
      readonly fromModel: string;
    },
  ) => Effect.Effect<string, AgySwarmError>;
  readonly recordRecoveryEvent?: (
    threadId: ThreadId,
    input: {
      readonly kind: AgySwarmTimelineEventKind;
      readonly title: string;
      readonly summary?: string | undefined;
      readonly member?: string | undefined;
      readonly boardAlertText?: string | undefined;
    },
  ) => Effect.Effect<void, AgySwarmError>;
  readonly memberForThread?: (threadId: ThreadId) => Effect.Effect<{
    readonly swarmId: string;
    readonly memberName: string;
    readonly role: "coordinator" | "worker";
    readonly readOnly: boolean;
    readonly botId?: BotId | null | undefined;
    readonly coordinatorThreadId: ThreadId | null;
  } | null>;
  readonly initializeEscalatedSwarm?: (input: {
    readonly coordinatorThreadId: ThreadId;
    readonly title: string;
    readonly kind: AgySwarmKind;
    readonly strategy: AgySwarmStrategyMode;
    readonly originBotId: BotId;
    readonly originThreadId: ThreadId;
    readonly goal: string;
  }) => Effect.Effect<{ readonly swarmId: string; readonly title: string }, AgySwarmError>;
  readonly setConsolidationState?: (
    threadId: ThreadId,
    input: {
      readonly pendingConsolidationId?: string | null | undefined;
      readonly latestConsolidationId?: string | null | undefined;
    },
  ) => Effect.Effect<void, AgySwarmError>;
  readonly setConsolidationStateBySwarmId?: (
    swarmId: string,
    input: {
      readonly pendingConsolidationId?: string | null | undefined;
      readonly latestConsolidationId?: string | null | undefined;
    },
  ) => Effect.Effect<void>;
  readonly getStoredSwarmForConsolidation?: (
    threadIdOrSwarmId: string,
  ) => Effect.Effect<SwarmConsolidationSourceData | null>;
  readonly subscribeSwarmCompleted?: Effect.Effect<
    PubSub.Subscription<SwarmCompletedEvent>,
    never,
    Scope.Scope
  >;
}

export interface SwarmCompletedEvent {
  readonly swarmId: string;
  readonly swarmTitle: string;
  readonly coordinatorThreadId: ThreadId;
  readonly originBotId: BotId | null;
  readonly participantBotIds: ReadonlyArray<BotId>;
  readonly summary?: string | undefined;
}

export class AgySwarm extends Context.Service<AgySwarm, AgySwarmShape>()("t3/agy/swarm/AgySwarm") {}

// Keyed by stateDir so ProviderTurnStartService and McpHttpServer can read swarm state without a layer cycle.
const activeCoordinatorsByStateDir = new Map<string, Map<string, AgySwarmKind>>();
const activeSwarmThreadsByStateDir = new Map<string, Set<string>>();
const liveSwarmWorkersByStateDir = new Map<string, Set<string>>();
const workerReleasedListenersByStateDir = new Map<string, Set<(threadId: ThreadId) => void>>();
const pendingSwarmKindByStateDir = new Map<string, Map<string, AgySwarmKind>>();
const pendingSwarmStrategyByStateDir = new Map<string, Map<string, AgySwarmStrategyMode>>();
const pendingSwarmKindListenersByStateDir = new Map<
  string,
  Set<(threadId: ThreadId, kind: AgySwarmKind) => void>
>();
const MAX_PENDING_KIND_ENTRIES = 512;

/** Whether `threadId` currently coordinates an open swarm with at least one live worker. */
export const isActiveSwarmCoordinator = (stateDir: string, threadId: ThreadId): boolean =>
  activeCoordinatorsByStateDir.get(stateDir)?.has(threadId) === true;

/** Kind of the active swarm coordinated by `threadId`, if any. */
export const activeSwarmKind = (stateDir: string, threadId: ThreadId): AgySwarmKind | undefined =>
  activeCoordinatorsByStateDir.get(stateDir)?.get(threadId);

/** Fast zero-I/O check for whether `threadId` belongs to an active swarm or has a pending `/swarm` command. */
export const isSwarmThreadOrPending = (stateDir: string, threadId: ThreadId): boolean =>
  activeSwarmThreadsByStateDir.get(stateDir)?.has(threadId) === true ||
  pendingSwarmKindByStateDir.get(stateDir)?.has(threadId) === true;

/** Current count of live non-coordinator workers across active swarms for `stateDir`. */
export const getActiveSwarmLiveWorkerCount = (stateDir: string): number =>
  liveSwarmWorkersByStateDir.get(stateDir)?.size ?? 0;

/** Subscribes to non-coordinator worker release events (killed or swarm completed) for `stateDir`. */
export const onSwarmWorkerReleased = (
  stateDir: string,
  listener: (threadId: ThreadId) => void,
): (() => void) => {
  let listeners = workerReleasedListenersByStateDir.get(stateDir);
  if (listeners === undefined) {
    listeners = new Set();
    workerReleasedListenersByStateDir.set(stateDir, listeners);
  }
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
    if (listeners.size === 0) workerReleasedListenersByStateDir.delete(stateDir);
  };
};

const emitSwarmWorkerReleased = (stateDir: string, threadId: ThreadId): void => {
  const listeners = workerReleasedListenersByStateDir.get(stateDir);
  if (listeners === undefined) return;
  for (const listener of listeners) {
    listener(threadId);
  }
};

/** Subscribes to pending `/swarm`/`/boost`/`/teamwork` registrations for a `stateDir`. */
export const onPendingSwarmKind = (
  stateDir: string,
  listener: (threadId: ThreadId, kind: AgySwarmKind) => void,
): (() => void) => {
  let listeners = pendingSwarmKindListenersByStateDir.get(stateDir);
  if (listeners === undefined) {
    listeners = new Set();
    pendingSwarmKindListenersByStateDir.set(stateDir, listeners);
  }
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
    if (listeners.size === 0) pendingSwarmKindListenersByStateDir.delete(stateDir);
  };
};

/** Remembers `/boost`, `/teamwork`, or `/swarm` (plus optional `--strategy=`) so `ensureSwarm` applies them. */
export const rememberPendingSwarmKind = (
  stateDir: string,
  threadId: ThreadId,
  kind: AgySwarmKind,
  strategy?: AgySwarmStrategyMode | null,
): void => {
  let byThread = pendingSwarmKindByStateDir.get(stateDir);
  if (byThread === undefined) {
    byThread = new Map<string, AgySwarmKind>();
    pendingSwarmKindByStateDir.set(stateDir, byThread);
  }
  byThread.set(threadId, kind);
  if (byThread.size > MAX_PENDING_KIND_ENTRIES) {
    const oldest = byThread.keys().next().value;
    if (oldest !== undefined) byThread.delete(oldest);
  }
  if (strategy != null) {
    let stratByThread = pendingSwarmStrategyByStateDir.get(stateDir);
    if (stratByThread === undefined) {
      stratByThread = new Map<string, AgySwarmStrategyMode>();
      pendingSwarmStrategyByStateDir.set(stateDir, stratByThread);
    }
    stratByThread.set(threadId, strategy);
    if (stratByThread.size > MAX_PENDING_KIND_ENTRIES) {
      const oldest = stratByThread.keys().next().value;
      if (oldest !== undefined) stratByThread.delete(oldest);
    }
  }
  const listeners = pendingSwarmKindListenersByStateDir.get(stateDir);
  if (listeners !== undefined) {
    for (const listener of listeners) {
      listener(threadId, kind);
    }
  }
};

const consumePendingSwarmKind = (stateDir: string, threadId: ThreadId): AgySwarmKind => {
  const byThread = pendingSwarmKindByStateDir.get(stateDir);
  const kind = byThread?.get(threadId);
  if (kind !== undefined) byThread?.delete(threadId);
  return kind ?? "swarm";
};

const consumePendingSwarmStrategy = (
  stateDir: string,
  threadId: ThreadId,
): AgySwarmStrategyMode | undefined => {
  const byThread = pendingSwarmStrategyByStateDir.get(stateDir);
  const strategy = byThread?.get(threadId);
  if (strategy !== undefined) byThread?.delete(threadId);
  return strategy;
};

const isServerCompactionRun = (run: { readonly userMessageId?: string | undefined }): boolean =>
  typeof run.userMessageId === "string" &&
  (run.userMessageId.startsWith("idle-compact:") ||
    run.userMessageId.startsWith("antigravity-auto-compact:"));

const MAX_WAIT_SECONDS = 45;
const MONITOR_INTERVAL = Duration.seconds(60);
const STALL_QUIET_MS = 3 * 60_000;
const STALL_REPEAT_MS = 10 * 60_000;
const PREPARING_STALL_MS = 3 * 60_000;
const WORKER_SILENT_HANG_MS = 6 * 60_000;
const SHELLS_CACHE_TTL_MS = 2_000;
const MONITOR_MAX_AGE_MS = 24 * 60 * 60_000;
const SNAPSHOT_POST_LIMIT = 400;
const STATE_EVENT_PREFIXES = [
  "run.",
  "run-attempt.",
  "runtime-request.",
  "thread.archive",
  "thread.unarchive",
  "thread.metadata-updated",
  "thread.model-selection-updated",
  "thread.provider-switched",
];
const SWARM_DOMAIN_EVENT_TYPES: ReadonlyArray<OrchestrationV2DomainEvent["type"]> = [
  "run.created",
  "run.updated",
  "run.background-work-cancelled",
  "run.output-submitted",
  "run-attempt.created",
  "run-attempt.updated",
  "runtime-request.updated",
  "thread.archived",
  "thread.unarchived",
  "thread.deleted",
  "thread.metadata-updated",
  "thread.model-selection-updated",
  "thread.provider-switched",
  "provider-thread.updated",
  "provider-turn.updated",
  "turn-item.updated",
];

export interface AgySwarmGitResult {
  readonly stdout: string;
  readonly stderr: string;
  readonly exitCode: number;
}

export interface AgySwarmTuning {
  readonly wakeCoalesceMs?: number;
  readonly wakeCoalesceMaxMs?: number;
  readonly workerSteerDebounceMs?: number;
  readonly workerSteerMaxMs?: number;
  readonly maxAutoSteersPerRun?: number;
  readonly batchWarmupStaggerMs?: number;
  readonly metricsFlushMs?: number;
  readonly batchWakeMaxMs?: number;
  readonly activityThrottleMs?: number;
  readonly renameRetryDelayMs?: number;
  readonly gitRunner?: (
    cwd: string,
    args: ReadonlyArray<string>,
  ) => Effect.Effect<AgySwarmGitResult>;
}

const DEFAULT_WAKE_COALESCE_MS = 4_000;
const DEFAULT_WAKE_COALESCE_MAX_MS = 8_000;
const DEFAULT_WORKER_STEER_DEBOUNCE_MS = 1_500;
const DEFAULT_WORKER_STEER_MAX_MS = 4_000;
const MAX_AUTO_STEERS_PER_RUN = 3;
const MAX_TRACKED_STEER_RUNS = 1_000;
const DEFAULT_BATCH_WARMUP_STAGGER_MS = 12_000;
const DEFAULT_METRICS_FLUSH_MS = 2_000;
const DEFAULT_BATCH_WAKE_MAX_MS = 5 * 60_000;
const DEFAULT_ACTIVITY_THROTTLE_MS = 1_000;
const DEFAULT_RENAME_RETRY_DELAY_MS = 25;
const RENAME_RETRY_ATTEMPTS = 3;
const STARTUP_LOAD_CONCURRENCY = 8;
const WORKTREE_STATUS_CACHE_TTL_MS = 15_000;
const MAX_CACHED_COMPLETED_SWARMS = 32;
const THREAD_INDEX_FILENAME = "_thread-index.json";
const USAGE_LIMIT_PATTERN =
  /(?:usage[\s_-]*limit|rate[\s_-]*limit|quota|too many requests|\b429\b|out of (?:credits|usage)|exhausted|capacity)/iu;

const channelSeqMapsEqual = (
  left: Readonly<Record<string, number>> | undefined,
  right: Readonly<Record<string, number>> | undefined,
): boolean => {
  if (left === right) return true;
  if (left === undefined || right === undefined) return false;
  const leftKeys = Object.keys(left);
  const rightKeys = Object.keys(right);
  if (leftKeys.length !== rightKeys.length) return false;
  for (const key of leftKeys) {
    if (left[key] !== right[key]) return false;
  }
  return true;
};

const isTransientRenameError = (error: unknown): boolean => {
  if (typeof error !== "object" || error === null || !("reason" in error)) return false;
  const reason = (error as { readonly reason?: { readonly _tag?: unknown } }).reason;
  return reason?._tag === "PermissionDenied" || reason?._tag === "Busy";
};

const metricsKey = (metrics: AgySwarmMetrics) =>
  [
    metrics.turns,
    metrics.inputTokens,
    metrics.outputTokens,
    metrics.cachedInputTokens,
    metrics.reasoningTokens,
    metrics.totalTokens,
    metrics.lastContextTokens ?? "",
    metrics.maxContextTokens ?? "",
  ].join(":");

const sha256Text = (text: string): string => {
  // Deterministic 128-bit hex digest (dual 64-bit FNV-1a lanes) avoiding node:crypto inside Effect modules.
  let h1 = 0xcbf29ce484222325n;
  let h2 = 0x100000001b3n;
  const prime = 0x100000001b3n;
  const mask = 0xffffffffffffffffn;
  for (let i = 0; i < text.length; i++) {
    const code = BigInt(text.charCodeAt(i));
    h1 = ((h1 ^ code) * prime) & mask;
    h2 = ((h2 ^ (code + BigInt(i + 1))) * prime) & mask;
  }
  return `${h1.toString(16).padStart(16, "0")}${h2.toString(16).padStart(16, "0")}`;
};

/** Canonical snapshot fingerprint over full state (never omitted arrays/briefs) so deltas never mis-deduplicate. */
const fingerprint = (snapshot: AgySwarmSnapshot | null) =>
  snapshot === null
    ? "null"
    : [
        snapshot.id,
        snapshot.head,
        snapshot.title,
        snapshot.kind,
        snapshot.doneAt,
        snapshot.originBotId ?? "",
        snapshot.originThreadId ?? "",
        snapshot.pendingConsolidationId ?? "",
        snapshot.latestConsolidationId ?? "",
        snapshot.channels
          .map((channel) => `${channel.name}:${channel.archived}:${channel.topic}`)
          .join(","),
        snapshot.plan === null ? "" : JSON.stringify(snapshot.plan),
        snapshot.metrics ? metricsKey(snapshot.metrics) : "",
        snapshot.members
          .map((member) =>
            [
              member.name,
              member.state,
              member.activity,
              member.model,
              member.reasoningEffort ?? "",
              member.paused ? "1" : "0",
              member.botId ?? "",
              member.botName ?? "",
              member.botHandle ?? "",
              member.botBeePersonality ? JSON.stringify(member.botBeePersonality) : "",
              member.failoverCount ?? 0,
              member.activeFailoverFrom ?? "",
              member.fallbackModels ? JSON.stringify(member.fallbackModels) : "",
              member.brief === null ? "" : sha256Text(member.brief),
              member.worktreePath ?? "",
              member.branch ?? "",
              member.worktreeUnmergedCommits ?? "",
              member.worktreeDirty ? "1" : "0",
              member.lastFailureClass ?? "",
              member.lastFailureResetAt ?? "",
              (member.owns ?? []).join(";"),
              member.canManage ? "1" : "0",
              member.readOnly ? "1" : "0",
              member.scratchDir ?? "",
              member.killedAt,
              member.lastReadSeq,
              member.channels.join("+"),
              member.metrics ? metricsKey(member.metrics) : "",
            ].join("|"),
          )
          .join(","),
      ].join("\n");
const BUSY_STATUSES: ReadonlyArray<string> = [
  ...ThreadManagementService.ACTIVE_RUN_STATUSES,
  "queued",
];
const STOPPED_STATUSES: ReadonlyArray<string> = ["failed", "interrupted", "cancelled"];
const MAX_ADD_BATCH = 16;
const SPAWN_CONCURRENCY = 8;
const WORKTREE_CONCURRENCY = 3;
const WAKE_MAX_POSTS = 20;
const WAKE_MAX_CHARS = 4_800;
const READ_MAX_CHARS = 8_500;
const LONG_POST_CHARS = 1_500;
const AUTO_SPILL_POST_CHARS = 4_000;
const INLINE_FORMAT_OPTIONS: Board.FormatPostOptions = { maxChars: Board.MAX_INLINE_POST_CHARS };
const MAX_ALERTED_FAILED_RUNS = 500;
const MAX_RECORDED_METRIC_KEYS = 2_000;
const LOAD_POSTS_DEFAULT_LIMIT = 100;
const LOAD_POSTS_MAX_LIMIT = 400;
const MAX_LIVE_ACTIVITY_CHARS = 96;
const LIVE_ACTIVITY_ITEM_TYPES = new Set<string>([
  "file_change",
  "command_execution",
  "file_search",
  "web_search",
  "dynamic_tool",
  "subagent",
  "todo_list",
]);

function truncateActivity(text: string, maxChars = MAX_LIVE_ACTIVITY_CHARS): string {
  const collapsed = text.replace(/\s+/gu, " ").trim();
  if (collapsed.length <= maxChars) return collapsed;
  return `${collapsed.slice(0, Math.max(1, maxChars - 1)).trimEnd()}…`;
}

function firstNonEmptyLine(text: string): string {
  for (const line of text.split(/\r?\n/u)) {
    const trimmed = line.replace(/\s+/gu, " ").trim();
    if (trimmed.length > 0) return trimmed;
  }
  return "";
}

function baseNameOf(filePath: string): string {
  const cleaned = filePath.replace(/[\\/]+$/u, "").trim();
  const parts = cleaned.split(/[\\/]/u);
  return parts.at(-1)?.trim() || cleaned;
}

function extractRecordString(
  record: Record<string, unknown> | undefined,
  keys: ReadonlyArray<string>,
): string | undefined {
  if (record === undefined) return undefined;
  for (const key of keys) {
    const value = record[key];
    if (typeof value === "string") {
      const trimmed = value.trim();
      if (trimmed.length > 0) return trimmed;
    }
  }
  return undefined;
}

function extractDynamicToolPaths(input: unknown): ReadonlyArray<string> {
  const collected = collectToolFilePaths({ input });
  if (collected.length > 0) return collected;
  if (typeof input !== "object" || input === null || Array.isArray(input)) return [];
  const record = input as Record<string, unknown>;
  const direct = extractRecordString(record, [
    "Path",
    "TargetFile",
    "AbsolutePath",
    "FilePath",
    "file",
  ]);
  if (direct !== undefined) return [direct];
  if (Array.isArray(record.paths)) {
    return record.paths.filter(
      (entry): entry is string => typeof entry === "string" && entry.trim().length > 0,
    );
  }
  if (Array.isArray(record.edits)) {
    const paths: string[] = [];
    for (const edit of record.edits) {
      if (typeof edit === "object" && edit !== null && !Array.isArray(edit)) {
        const editPath = extractRecordString(edit as Record<string, unknown>, [
          "path",
          "Path",
          "filePath",
          "file_path",
        ]);
        if (editPath !== undefined) paths.push(editPath);
      }
    }
    return paths;
  }
  return [];
}

function extractDynamicToolCommand(input: unknown): string | undefined {
  if (typeof input === "string") {
    const line = firstNonEmptyLine(input);
    return line.length > 0 ? line : undefined;
  }
  if (typeof input !== "object" || input === null || Array.isArray(input)) return undefined;
  const raw = extractRecordString(input as Record<string, unknown>, [
    "command",
    "CommandLine",
    "cmd",
    "input",
  ]);
  if (raw === undefined) return undefined;
  const line = firstNonEmptyLine(raw);
  return line.length > 0 ? line : undefined;
}

function formatTurnItemActivity(item: OrchestrationV2TurnItem): string | null {
  switch (item.type) {
    case "file_change": {
      const firstChange = item.changes?.[0];
      const rawPath = firstChange?.path ?? item.fileName;
      const name = baseNameOf(rawPath);
      const op = firstChange?.operation.trim().toLowerCase();
      const verb =
        op === "delete" || op === "remove"
          ? "Delete"
          : op === "create" || op === "add" || op === "write"
            ? "Write"
            : "Edit";
      const extra =
        item.changes !== undefined && item.changes.length > 1
          ? ` (+${item.changes.length - 1})`
          : "";
      return truncateActivity(name.length > 0 ? `${verb} ${name}${extra}` : `${verb} file`);
    }
    case "command_execution": {
      const cmd = firstNonEmptyLine(item.input);
      if (cmd.length > 0) return truncateActivity(`Run ${cmd}`);
      const title = item.title?.trim() ?? "";
      return truncateActivity(title.length > 0 ? title : "Run command");
    }
    case "file_search": {
      const pattern = item.pattern?.trim() ?? "";
      if (pattern.length > 0) return truncateActivity(`Search ${pattern}`);
      const title = item.title?.trim() ?? "";
      return truncateActivity(title.length > 0 ? title : "Search files");
    }
    case "web_search": {
      const queries = (item.patterns ?? [])
        .map((entry) => entry.replace(/\s+/gu, " ").trim())
        .filter((entry) => entry.length > 0);
      if (queries.length > 0) return truncateActivity(`Web search ${queries.join(", ")}`);
      const title = item.title?.trim() ?? "";
      return truncateActivity(title.length > 0 ? title : "Web search");
    }
    case "dynamic_tool": {
      if (item.viewedImagePath !== undefined && item.viewedImagePath.trim().length > 0) {
        return truncateActivity(`Read ${baseNameOf(item.viewedImagePath)}`);
      }
      const rawToolName = item.toolName?.trim() ?? "";
      const normalizedTool = rawToolName.replace(/[_\s-]+/gu, "").toLowerCase();
      const classified = classifyToolActivity({
        itemType: "dynamic_tool_call",
        data: { toolName: rawToolName || undefined, input: item.input },
      });
      const action =
        classified !== "other"
          ? classified
          : normalizedTool === "runcommand" ||
              normalizedTool === "execcommand" ||
              normalizedTool.endsWith("runchecks")
            ? "command"
            : normalizedTool === "editfile" ||
                normalizedTool === "writefile" ||
                normalizedTool === "multiedit" ||
                normalizedTool.endsWith("applyedits")
              ? "file_change"
              : normalizedTool.endsWith("search") ||
                  normalizedTool === "findbyname" ||
                  normalizedTool === "grepsearch"
                ? "search"
                : "other";
      if (action === "read") {
        const paths = extractDynamicToolPaths(item.input);
        const first = paths[0];
        if (first !== undefined) {
          const extra = paths.length > 1 ? ` (+${paths.length - 1})` : "";
          return truncateActivity(`Read ${baseNameOf(first)}${extra}`);
        }
        return "Read file";
      }
      if (action === "file_change") {
        const paths = extractDynamicToolPaths(item.input);
        const first = paths[0];
        const verb = normalizedTool === "writefile" ? "Write" : "Edit";
        if (first !== undefined) {
          const extra = paths.length > 1 ? ` (+${paths.length - 1})` : "";
          return truncateActivity(`${verb} ${baseNameOf(first)}${extra}`);
        }
        return `${verb} file`;
      }
      if (action === "search") {
        const { query, glob, target } = searchToolLabelParts({ input: item.input });
        if (query !== undefined) {
          return truncateActivity(`Search ${query}${target !== undefined ? ` in ${target}` : ""}`);
        }
        if (glob !== undefined) {
          return truncateActivity(`Search ${glob}${target !== undefined ? ` in ${target}` : ""}`);
        }
        if (target !== undefined) return truncateActivity(`Search ${target}`);
        const title = item.title?.trim() ?? "";
        return truncateActivity(title.length > 0 ? title : "Search files");
      }
      if (action === "command") {
        const cmd = extractDynamicToolCommand(item.input);
        if (cmd !== undefined) return truncateActivity(`Run ${cmd}`);
        const title = item.title?.trim() ?? "";
        return truncateActivity(title.length > 0 ? title : "Run command");
      }
      const title = item.title?.trim() ?? "";
      if (title.length > 0) return truncateActivity(title);
      if (rawToolName.length > 0) return truncateActivity(rawToolName);
      return null;
    }
    case "subagent": {
      const summary = item.progress?.trim() || item.title?.trim() || firstNonEmptyLine(item.prompt);
      if (summary.length === 0) return "Subagent";
      if (/^subagent\b/iu.test(summary)) return truncateActivity(summary);
      return truncateActivity(`Subagent: ${summary}`);
    }
    case "todo_list": {
      const active =
        item.steps.find((step) => step.status === "running") ??
        item.steps.find((step) => step.status === "pending");
      if (active !== undefined) return truncateActivity(active.text);
      if (item.steps.length > 0) {
        const done = item.steps.filter((step) => step.status === "completed").length;
        return truncateActivity(`Tasks ${done}/${item.steps.length}`);
      }
      const fallback = item.explanation?.trim() || item.title?.trim() || "";
      return fallback.length > 0 ? truncateActivity(fallback) : null;
    }
    default:
      return null;
  }
}

function packWakePosts(
  allUnread: ReadonlyArray<Board.StoredPost>,
  formatOptions?: Board.FormatPostOptions,
): {
  readonly shown: ReadonlyArray<Board.StoredPost>;
  readonly caughtUp: boolean;
} {
  if (allUnread.length === 0) return { shown: [], caughtUp: true };
  // Pack oldest-first so cursor advances cleanly to `shown.at(-1).seq` with zero overlap on `read_board{since}`.
  const picked: Board.StoredPost[] = [];
  let chars = 0;
  for (let index = 0; index < allUnread.length && picked.length < WAKE_MAX_POSTS; index++) {
    const post = allUnread[index]!;
    const len = Board.formatPost(post, formatOptions).length + 2;
    if (picked.length > 0 && chars + len > WAKE_MAX_CHARS) break;
    picked.push(post);
    chars += len;
  }
  return { shown: picked, caughtUp: picked.length === allUnread.length };
}

const REASONING_OPTION_IDS = new Set([
  "reasoningEffort",
  "effort",
  "thought_level",
  "thinkingLevel",
]);

function findReasoningDescriptor(
  model: ServerProviderModel,
): SelectProviderOptionDescriptor | undefined {
  return model.capabilities?.optionDescriptors?.find(
    (descriptor): descriptor is SelectProviderOptionDescriptor =>
      descriptor.type === "select" &&
      (descriptor.role === "reasoning" || REASONING_OPTION_IDS.has(descriptor.id)),
  );
}

const modelLabel = (selection: ModelSelection) => `${selection.instanceId}/${selection.model}`;

function modelWithEffortLabel(selection: ModelSelection): string {
  const base = modelLabel(selection);
  const effort = selection.options?.find(
    (option) => typeof option.value === "string" && REASONING_OPTION_IDS.has(option.id),
  );
  return effort === undefined ? base : `${base} (${String(effort.value)})`;
}
/**
 * A member's message travels like `t3_thread_send`: the client folds it under the sender's name
 * and the model is told it is not from the user. A post with no member behind it is T3's own.
 */
const agentSent = (fromMember: boolean) =>
  ({ createdBy: "agent", creationSource: fromMember ? "mcp" : "server" }) as const;

/** The thread's own selection wins, since the user can switch a member's model from the board. */
const liveModel = (
  member: { readonly model: string | null },
  shell: { readonly modelSelection: ModelSelection } | null,
) => (shell === null ? member.model : modelLabel(shell.modelSelection));
const decodeJson = Schema.decodeUnknownEffect(Schema.fromJsonString(Schema.Unknown));
const encodeJson = Schema.encodeUnknownEffect(Schema.fromJsonString(Schema.Unknown));
const nowIso = DateTime.now.pipe(Effect.map(DateTime.formatIso));

const formatK = (tokens: number) => `${Math.round(tokens / 1_000)}k`;

const NEAR_COMPACTION_CAP_TOKENS = 140_000;
const COMPACTION_DROP_MIN_PREV_TOKENS = 80_000;
const COMPACTION_DROP_RATIO = 0.65;
const COMPACTION_DEBOUNCE_MS = 15_000;
const COMPACTION_LOOP_WINDOW_MS = 15 * 60_000;
const COMPACTION_LOOP_THRESHOLD = 2;

const contextWindowCap = (metrics: Board.StoredMemberMetrics): number | null =>
  metrics.maxContextTokens !== undefined &&
  metrics.maxContextTokens !== null &&
  metrics.maxContextTokens > 0
    ? metrics.maxContextTokens
    : null;

export const isNearCompaction = (metrics: Board.StoredMemberMetrics | undefined): boolean => {
  if (metrics?.lastContextTokens === undefined || metrics.lastContextTokens <= 0) {
    return false;
  }
  const autoCompact =
    metrics.autoCompactThreshold !== undefined &&
    metrics.autoCompactThreshold !== null &&
    metrics.autoCompactThreshold > 0
      ? metrics.autoCompactThreshold
      : null;
  const ctxCap = contextWindowCap(metrics);
  const nearLimit =
    autoCompact !== null
      ? Math.round(autoCompact * 0.85)
      : ctxCap !== null
        ? Math.round(ctxCap * 0.75)
        : NEAR_COMPACTION_CAP_TOKENS;
  return metrics.lastContextTokens >= nearLimit;
};

const formatContextUsage = (
  metrics: Board.StoredMemberMetrics,
  isLooping = false,
): string | null => {
  if (metrics.lastContextTokens === undefined || metrics.lastContextTokens <= 0) {
    return null;
  }
  const ctxCap = contextWindowCap(metrics);
  const pressureTag = isLooping
    ? " [compaction loop]"
    : isNearCompaction(metrics)
      ? " [near compaction]"
      : "";
  return ctxCap !== null
    ? `ctx ~${formatK(metrics.lastContextTokens)}/${formatK(ctxCap)}${pressureTag}`
    : `ctx ~${formatK(metrics.lastContextTokens)}${pressureTag}`;
};

const formatStatusTelemetry = (member: Board.StoredMember, isLooping = false): string => {
  if (!Board.isLive(member) || member.metrics === undefined) return "";
  const metrics = member.metrics;
  const parts: string[] = [];
  const ctxLabel = formatContextUsage(metrics, isLooping);
  if (ctxLabel !== null) parts.push(ctxLabel);
  if ((metrics.compactionCount ?? 0) > 0) {
    parts.push(`${metrics.compactionCount} compaction${metrics.compactionCount === 1 ? "" : "s"}`);
  }
  if (metrics.inputTokens > 0) {
    const cachePct = Math.min(
      100,
      Math.round((metrics.cachedInputTokens / metrics.inputTokens) * 100),
    );
    parts.push(`cache ${cachePct}%`);
  }
  return parts.length > 0 ? `; ${parts.join(", ")}` : "";
};

const isUrgentCoordinatorPost = (post: Board.StoredPost): boolean =>
  post.from === "user" ||
  post.kind === "stall" ||
  (post.kind === "system" && post.mentions.length > 0) ||
  /\[(?:error|stall|blocked|quota)\]/iu.test(post.text);

const URGENT_WORKER_STEER_TAG_PATTERN = /\[(?:urgent|stop|blocked|steer|redirect)\]/iu;

/**
 * High-signal mid-turn steer gate: workers only (never coordinator), direct `@name`/`@group`
 * mentions (never `@all`/`@#channel`) from coordinator/manager/user, or urgent-tagged peer `@name`.
 */
export const isMidTurnSteerablePost = (
  swarm: Board.StoredSwarm,
  post: Board.StoredPost,
  target: Board.StoredMember,
): boolean => {
  if (target.role === "coordinator") return false;
  if (!Board.isLive(target)) return false;
  if (post.kind !== "post") return false;
  if (post.from === target.name) return false;
  if (!Board.visibleTo(target, post)) return false;

  let directlyMentionedByName = false;
  let directlyMentionedByGroup = false;
  for (const token of post.mentions) {
    if (token === "all" || token.startsWith("#")) continue;
    if (token === target.name) {
      directlyMentionedByName = true;
      break;
    }
    if (Board.membersNamed(swarm, token).some((member) => member.name === target.name)) {
      directlyMentionedByGroup = true;
    }
  }
  if (!directlyMentionedByName && !directlyMentionedByGroup) return false;

  if (post.from === "user" || post.from === Board.COORDINATOR) {
    return true;
  }
  const author = Board.memberByName(swarm, post.from);
  if (author !== undefined && Board.canManageSwarm(author)) {
    return true;
  }

  return (
    directlyMentionedByName && URGENT_WORKER_STEER_TAG_PATTERN.test(Board.stripCodeSpans(post.text))
  );
};

const isAntigravityOrchestratorSelection = (model: string): boolean =>
  model === ANTIGRAVITY_ORCHESTRATOR_MODEL || isAntigravityLegacyOrchestratorModel(model);

const make = Effect.fn("AgySwarm.make")(function* (tuning?: AgySwarmTuning) {
  const wakeCoalesceMs = Math.max(0, tuning?.wakeCoalesceMs ?? DEFAULT_WAKE_COALESCE_MS);
  const wakeCoalesceMaxMs = Math.max(
    wakeCoalesceMs,
    tuning?.wakeCoalesceMaxMs ?? DEFAULT_WAKE_COALESCE_MAX_MS,
  );
  const workerSteerDebounceMs = Math.max(
    0,
    tuning?.workerSteerDebounceMs ?? DEFAULT_WORKER_STEER_DEBOUNCE_MS,
  );
  const workerSteerMaxMs = Math.max(
    workerSteerDebounceMs,
    tuning?.workerSteerMaxMs ?? DEFAULT_WORKER_STEER_MAX_MS,
  );
  const maxAutoSteersPerRun = Math.max(0, tuning?.maxAutoSteersPerRun ?? MAX_AUTO_STEERS_PER_RUN);
  const batchWarmupStaggerMs = Math.max(
    0,
    tuning?.batchWarmupStaggerMs ?? DEFAULT_BATCH_WARMUP_STAGGER_MS,
  );
  const metricsFlushMs = Math.max(0, tuning?.metricsFlushMs ?? DEFAULT_METRICS_FLUSH_MS);
  const batchWakeMaxMs = Math.max(0, tuning?.batchWakeMaxMs ?? DEFAULT_BATCH_WAKE_MAX_MS);
  const activityThrottleMs = Math.max(
    0,
    tuning?.activityThrottleMs ?? DEFAULT_ACTIVITY_THROTTLE_MS,
  );
  const renameRetryDelayMs = Math.max(
    0,
    tuning?.renameRetryDelayMs ?? DEFAULT_RENAME_RETRY_DELAY_MS,
  );
  const config = yield* ServerConfig.ServerConfig;
  const threads = yield* ThreadManagementService.ThreadManagementService;
  const orchestratorOption = yield* Effect.serviceOption(Orchestrator.OrchestratorV2);
  const launches = yield* ThreadLaunchService.ThreadLaunchService;
  const providers = yield* ProviderRegistry.ProviderRegistry;
  const gitWorkflow = yield* GitWorkflowService.GitWorkflowService;
  const projects = yield* ProjectService.ProjectService;
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const agyDbOpt = yield* Effect.serviceOption(AgyDatabase.AgyDatabase);
  const botThreadRegistryOpt = yield* Effect.serviceOption(
    AgyBotThreadRegistry.AgyBotThreadRegistry,
  );
  const botServiceOpt = yield* Effect.serviceOption(BotService.BotService);
  const botProfileOpt = yield* Effect.serviceOption(AgyBotProfileService.AgyBotProfileService);
  const serviceScope = yield* Effect.scope;
  const swarmCompletedPubSub = yield* PubSub.unbounded<SwarmCompletedEvent>();

  const emitSwarmCompleted = Effect.fn("AgySwarm.emitSwarmCompleted")(function* (
    swarm: Board.StoredSwarm,
  ) {
    const coordinator = swarm.members.find((m) => m.role === "coordinator");
    const coordinatorThreadId = ThreadId.make(coordinator?.threadId ?? swarm.coordinatorThreadId);
    const participantBotIds = new Set<BotId>();
    if (swarm.originBotId !== undefined) participantBotIds.add(swarm.originBotId);
    for (const member of swarm.members) {
      if (member.botId != null) participantBotIds.add(member.botId);
    }
    let originBotId: BotId | null = swarm.originBotId ?? null;
    if (originBotId === null && Option.isSome(botServiceOpt)) {
      const owner = yield* botServiceOpt.value
        .threadOwner(coordinatorThreadId)
        .pipe(Effect.orElseSucceed(() => null));
      originBotId = owner?.id ?? null;
      if (originBotId !== null) participantBotIds.add(originBotId);
    }
    yield* PubSub.publish(swarmCompletedPubSub, {
      swarmId: swarm.id,
      swarmTitle: swarm.title,
      coordinatorThreadId,
      originBotId,
      participantBotIds: [...participantBotIds],
      summary: swarm.plan?.executiveSummary?.headline ?? swarm.title,
    }).pipe(Effect.ignore);
  });

  const recordSwarmBotThread = Effect.fn("AgySwarm.recordSwarmBotThread")(function* (input: {
    readonly threadId: ThreadId;
    readonly coordinatorThreadId: ThreadId | null;
    readonly swarmId: string;
    readonly memberName: string;
    readonly readOnly: boolean;
    readonly createdAt: string;
    readonly botId?: BotId | null | undefined;
  }) {
    // SECURITY: Stateless workers (memberName !== "coordinator" && input.botId == null) MUST
    // strictly record `botId: null` and NEVER inherit the coordinator bot's identity.
    const resolvedBotId: BotId | null =
      input.botId !== undefined && input.botId !== null
        ? input.botId
        : input.memberName === Board.COORDINATOR &&
            input.coordinatorThreadId !== null &&
            Option.isSome(botServiceOpt)
          ? ((yield* botServiceOpt.value
              .threadOwner(input.coordinatorThreadId)
              .pipe(Effect.orElseSucceed(() => null)))?.id ?? null)
          : null;
    if (Option.isSome(botThreadRegistryOpt)) {
      yield* botThreadRegistryOpt.value
        .register({
          threadId: input.threadId,
          botId: resolvedBotId,
          swarmId: input.swarmId,
          memberName: input.memberName,
          readOnly: input.readOnly,
          createdAt: input.createdAt,
        })
        .pipe(Effect.ignore);
      return;
    }
    if (Option.isNone(agyDbOpt)) return;
    const db = agyDbOpt.value;
    yield* db.sql`
      INSERT INTO agy_swarm_bot_threads (
        thread_id, bot_id, swarm_id, member_name, read_only, created_at
      ) VALUES (
        ${input.threadId},
        ${resolvedBotId},
        ${input.swarmId},
        ${input.memberName},
        ${input.readOnly ? 1 : 0},
        ${input.createdAt}
      )
      ON CONFLICT(thread_id) DO UPDATE SET
        bot_id = excluded.bot_id,
        swarm_id = excluded.swarm_id,
        member_name = excluded.member_name,
        read_only = excluded.read_only
    `.pipe(Effect.ignore);
  });

  const deleteSwarmBotThread = (threadId: ThreadId) =>
    Option.isSome(botThreadRegistryOpt)
      ? botThreadRegistryOpt.value.unregister(threadId).pipe(Effect.asVoid, Effect.ignore)
      : Option.match(agyDbOpt, {
          onNone: () => Effect.void,
          onSome: (db) =>
            db.sql`DELETE FROM agy_swarm_bot_threads WHERE thread_id = ${threadId}`.pipe(
              Effect.ignore,
            ),
        });

  const dir = path.join(config.stateDir, "agy", "swarms");
  const swarms = new Map<string, Board.StoredSwarm>();
  const activeSwarmIds = new Set<string>();
  const completedSwarmLru = new Set<string>();
  const knownSwarmFiles = new Map<string, string>();
  const threadIndexEntries = new Map<
    string,
    {
      readonly file: string;
      readonly doneAt: string | null;
      readonly threadIds: ReadonlyArray<string>;
    }
  >();
  const byThread = new Map<string, string>();
  const activeCoordinators = new Map<string, AgySwarmKind>();
  const activeSwarmThreads = new Set<string>();
  const liveSwarmWorkers = new Set<string>();
  const pendingCoordinatorWakes = new Map<
    string,
    {
      readonly fiber: Fiber.Fiber<void, never>;
      readonly cancel: Deferred.Deferred<void>;
      readonly firstAtMs: number;
    }
  >();
  const pendingWorkerSteers = new Map<
    string,
    {
      readonly fiber: Fiber.Fiber<void, never>;
      readonly cancel: Deferred.Deferred<void>;
      readonly firstAtMs: number;
    }
  >();
  const steersByRunId = new Map<string, number>();
  const activeWakeBatchesBySwarm = new Map<
    string,
    Array<{
      readonly members: Set<string>;
      readonly doneMembers: Set<string>;
      readonly createdAt: string;
      readonly timeoutMs?: number | undefined;
    }>
  >();
  const spawnerOption = yield* Effect.serviceOption(ChildProcessSpawner.ChildProcessSpawner);
  const execGitWithSpawner = (
    cwd: string,
    args: ReadonlyArray<string>,
  ): Effect.Effect<AgySwarmGitResult> => {
    if (Option.isNone(spawnerOption)) {
      return Effect.succeed({ stdout: "", stderr: "ChildProcessSpawner unavailable", exitCode: 1 });
    }
    const spawner = spawnerOption.value;
    return Effect.scoped(
      Effect.gen(function* () {
        const child = yield* spawner.spawn(
          ChildProcess.make("git", args, {
            cwd,
            stdin: "ignore",
            stdout: "pipe",
            stderr: "pipe",
            forceKillAfter: "2 seconds",
          }),
        );
        const [stdout, stderr, exitCode] = yield* Effect.all(
          [
            Stream.mkString(Stream.decodeText(child.stdout)),
            Stream.mkString(Stream.decodeText(child.stderr)),
            child.exitCode,
          ],
          { concurrency: 3 },
        );
        return { stdout, stderr, exitCode: Number(exitCode) };
      }),
    ).pipe(
      Effect.catch((error) => Effect.succeed({ stdout: "", stderr: String(error), exitCode: 1 })),
      Effect.catchDefect((defect) =>
        Effect.succeed({ stdout: "", stderr: String(defect), exitCode: 1 }),
      ),
    );
  };
  const runGit = tuning?.gitRunner ?? execGitWithSpawner;
  const worktreeStatusByThread = new Map<
    string,
    {
      readonly unmergedCommits: number | null;
      readonly dirty: boolean;
      readonly checkedAtMs: number;
    }
  >();
  const refreshingWorktreeThreads = new Set<string>();
  const needsInputSinceByThread = new Map<string, number>();
  const preparingSinceByThread = new Map<string, number>();
  const lastActivityAtByThread = new Map<string, number>();
  const swarmStateGeneration = new Map<string, number>();
  const cachedShellsBySwarm = new Map<
    string,
    {
      readonly shells: ReadonlyMap<string, OrchestrationV2ThreadShell | null>;
      readonly fetchedAtMs: number;
      readonly generation: number;
    }
  >();
  const inFlightShellsBySwarm = new Map<
    string,
    {
      readonly generation: number;
      readonly deferred: Deferred.Deferred<
        Exit.Exit<ReadonlyMap<string, OrchestrationV2ThreadShell | null>>
      >;
    }
  >();
  let inFlightActiveSnapshot: Deferred.Deferred<Exit.Exit<AgyActiveSwarmsSnapshot>> | null = null;
  const invalidateSwarmShells = (swarmId: string) => {
    swarmStateGeneration.set(swarmId, (swarmStateGeneration.get(swarmId) ?? 0) + 1);
    cachedShellsBySwarm.delete(swarmId);
    inFlightShellsBySwarm.delete(swarmId);
  };
  const repoLandLocks = new Map<string, Semaphore.Semaphore>();
  const normalizeRepoKey = (repoCwd: string) => {
    const resolved = path.resolve(repoCwd);
    return path.sep === "\\" ? resolved.toLowerCase() : resolved;
  };
  const withRepoLandLock = <A, E, R>(repoCwd: string, effect: Effect.Effect<A, E, R>) =>
    Effect.suspend(() => {
      const key = normalizeRepoKey(repoCwd);
      let lock = repoLandLocks.get(key);
      if (lock === undefined) {
        lock = Semaphore.makeUnsafe(1);
        repoLandLocks.set(key, lock);
      }
      return lock.withPermits(1)(effect);
    });
  const coordinatorWakeCountBySwarm = new Map<string, number>();
  const coordinatorLastCtxBySwarm = new Map<string, number>();
  const compactionTimestampsByThread = new Map<string, number[]>();
  const pruneRecentCompactions = (threadId: string, nowMs: number): number[] => {
    const existing = compactionTimestampsByThread.get(threadId);
    if (existing === undefined) return [];
    const cutoff = nowMs - COMPACTION_LOOP_WINDOW_MS;
    const recent = existing.filter((ts) => ts >= cutoff);
    if (recent.length === 0) compactionTimestampsByThread.delete(threadId);
    else if (recent.length !== existing.length) compactionTimestampsByThread.set(threadId, recent);
    return recent;
  };
  const isCompactionLooping = (threadId: string, nowMs: number): boolean =>
    pruneRecentCompactions(threadId, nowMs).length >= COMPACTION_LOOP_THRESHOLD;
  const recordMemberContextUsage = (
    member: Board.StoredMember,
    usedTokens: number,
    maxTokens: number | null | undefined,
    nowMs: number,
    autoCompactThreshold?: number | null | undefined,
  ): boolean => {
    const current = (member.metrics ??= Board.emptyMetrics());
    const prevCtx = current.lastContextTokens ?? 0;
    let dirty = false;
    if (
      prevCtx >= COMPACTION_DROP_MIN_PREV_TOKENS &&
      usedTokens > 0 &&
      usedTokens < prevCtx * COMPACTION_DROP_RATIO
    ) {
      const recent = pruneRecentCompactions(member.threadId, nowMs);
      const lastTs = recent.at(-1);
      if (lastTs === undefined || nowMs - lastTs >= COMPACTION_DEBOUNCE_MS) {
        recent.push(nowMs);
        compactionTimestampsByThread.set(member.threadId, recent);
        current.compactionCount = (current.compactionCount ?? 0) + 1;
        dirty = true;
      }
    }
    if (current.lastContextTokens !== usedTokens) {
      current.lastContextTokens = usedTokens;
      dirty = true;
    }
    if (maxTokens !== undefined && current.maxContextTokens !== maxTokens) {
      current.maxContextTokens = maxTokens;
      dirty = true;
    }
    if (
      autoCompactThreshold !== undefined &&
      current.autoCompactThreshold !== autoCompactThreshold
    ) {
      current.autoCompactThreshold = autoCompactThreshold;
      dirty = true;
    }
    return dirty;
  };
  const dirtyMetricsSwarms = new Set<string>();
  const metricsDirtyGen = new Map<string, number>();
  const pendingMetricsFlushes = new Map<
    string,
    {
      readonly fiber: Fiber.Fiber<void, never>;
      readonly cancel: Deferred.Deferred<void>;
    }
  >();
  const warmupSignalsByThread = new Map<string, Deferred.Deferred<void>>();
  const liveActivityByThread = new Map<string, string>();
  /** Threads parked in `swarm_wait`: a post reaches them there, not as a queued message. */
  const parked = new Map<string, number>();
  /** Consecutive `swarm_wait` timeouts in the current turn, reset on turn end, posts, or board actions. */
  const consecutiveWaitTimeouts = new Map<string, number>();
  /** The highest post each thread was last rung for. */
  const rungSeq = new Map<string, number>();
  // Monotonic start timestamp per active swarm so the elapsed timer stays steady across worker handoffs.
  const activeSinceBySwarm = new Map<string, string>();
  const swarmLocks = new Map<string, Semaphore.Semaphore>();
  const spawningNames = new Map<string, Set<string>>();
  const spawningThreads = new Set<string>();
  const alertedFailedRuns = new Set<string>();
  const recordedRuns = new Set<string>();
  const recordedTurnUsage = new Map<
    string,
    {
      readonly inputTokens: number;
      readonly outputTokens: number;
      readonly cachedInputTokens: number;
      readonly reasoningTokens: number;
      readonly totalTokens: number;
    }
  >();
  activeCoordinatorsByStateDir.set(config.stateDir, activeCoordinators);
  activeSwarmThreadsByStateDir.set(config.stateDir, activeSwarmThreads);
  liveSwarmWorkersByStateDir.set(config.stateDir, liveSwarmWorkers);
  const touchCompletedSwarmLru = (swarmId: string) => {
    completedSwarmLru.delete(swarmId);
    completedSwarmLru.add(swarmId);
  };
  const evictCompletedSwarmsIfNeeded = () => {
    for (const oldestId of completedSwarmLru) {
      if (completedSwarmLru.size <= MAX_CACHED_COMPLETED_SWARMS) break;
      if (activeSwarmIds.has(oldestId) || dirtyMetricsSwarms.has(oldestId)) continue;
      completedSwarmLru.delete(oldestId);
      swarms.delete(oldestId);
      cachedShellsBySwarm.delete(oldestId);
      inFlightShellsBySwarm.delete(oldestId);
      swarmStateGeneration.delete(oldestId);
    }
  };
  const updateThreadIndexEntry = (swarm: Board.StoredSwarm, file?: string): boolean => {
    const nextFile = file ?? knownSwarmFiles.get(swarm.id) ?? `${swarm.id}.json`;
    knownSwarmFiles.set(swarm.id, nextFile);
    const nextThreadIds = swarm.members.map((member) => member.threadId);
    const prev = threadIndexEntries.get(swarm.id);
    const unchanged =
      prev !== undefined &&
      prev.file === nextFile &&
      prev.doneAt === swarm.doneAt &&
      prev.threadIds.length === nextThreadIds.length &&
      prev.threadIds.every((id, index) => id === nextThreadIds[index]);
    if (unchanged) return false;
    threadIndexEntries.set(swarm.id, {
      file: nextFile,
      doneAt: swarm.doneAt,
      threadIds: nextThreadIds,
    });
    return true;
  };
  const persistThreadIndex = Effect.fnUntraced(function* () {
    const indexPath = path.join(dir, THREAD_INDEX_FILENAME);
    const entries: Record<
      string,
      {
        readonly file: string;
        readonly doneAt: string | null;
        readonly threadIds: ReadonlyArray<string>;
      }
    > = {};
    for (const [swarmId, entry] of threadIndexEntries.entries()) {
      entries[swarmId] = entry;
    }
    const nonce = yield* randomUuidV4;
    const tmpPath = `${indexPath}.${nonce}.tmp`;
    yield* encodeJson({ version: 1, entries }).pipe(
      Effect.flatMap((json) => fileSystem.writeFileString(tmpPath, json)),
      Effect.andThen(fileSystem.rename(tmpPath, indexPath)),
      Effect.onInterrupt(() => fileSystem.remove(tmpPath).pipe(Effect.ignore)),
      Effect.catchCause(() => fileSystem.remove(tmpPath).pipe(Effect.ignore)),
    );
  });
  const ensureSwarmLoaded = Effect.fnUntraced(function* (
    swarmId: string,
  ): Effect.fn.Return<Board.StoredSwarm | undefined> {
    const cached = swarms.get(swarmId);
    if (cached !== undefined) {
      if (cached.doneAt !== null) touchCompletedSwarmLru(swarmId);
      return cached;
    }
    const file = knownSwarmFiles.get(swarmId) ?? `${swarmId}.json`;
    const loadedOpt = yield* fileSystem
      .readFileString(path.join(dir, file))
      .pipe(Effect.flatMap(decodeJson), Effect.option);
    if (loadedOpt._tag === "None" || !Board.isStoredSwarm(loadedOpt.value)) {
      return undefined;
    }
    const swarm = loadedOpt.value;
    swarms.set(swarm.id, swarm);
    for (const member of swarm.members) byThread.set(member.threadId, swarm.id);
    updateThreadIndexEntry(swarm, file);
    if (swarm.doneAt === null) {
      activeSwarmIds.add(swarm.id);
      completedSwarmLru.delete(swarm.id);
      syncActiveCoordinator(swarm);
    } else {
      activeSwarmIds.delete(swarm.id);
      touchCompletedSwarmLru(swarm.id);
      evictCompletedSwarmsIfNeeded();
    }
    return swarm;
  });
  const cancelMetricsFlush = Effect.fnUntraced(function* (swarmId: string) {
    const existing = pendingMetricsFlushes.get(swarmId);
    if (existing === undefined) return;
    pendingMetricsFlushes.delete(swarmId);
    yield* Deferred.succeed(existing.cancel, void 0).pipe(Effect.ignore);
  });
  const syncActiveCoordinator = (swarm: Board.StoredSwarm) => {
    if (swarm.doneAt === null) {
      activeSwarmIds.add(swarm.id);
      completedSwarmLru.delete(swarm.id);
    } else {
      activeSwarmIds.delete(swarm.id);
      touchCompletedSwarmLru(swarm.id);
    }
    const active =
      swarm.doneAt === null &&
      swarm.members.some((member) => member.role !== "coordinator" && Board.isLive(member));
    if (active) activeCoordinators.set(swarm.coordinatorThreadId, swarm.kind);
    else activeCoordinators.delete(swarm.coordinatorThreadId);
    for (const member of swarm.members) {
      if (swarm.doneAt === null && Board.isLive(member)) {
        activeSwarmThreads.add(member.threadId);
        if (member.role !== "coordinator") {
          liveSwarmWorkers.add(member.threadId);
        }
      } else {
        activeSwarmThreads.delete(member.threadId);
        liveSwarmWorkers.delete(member.threadId);
      }
    }
  };
  const persistToDisk = Effect.fnUntraced(function* (swarm: Board.StoredSwarm) {
    syncActiveCoordinator(swarm);
    const indexChanged = updateThreadIndexEntry(swarm);
    const genBefore = metricsDirtyGen.get(swarm.id) ?? 0;
    const file = path.join(dir, `${swarm.id}.json`);
    yield* cancelMetricsFlush(swarm.id);
    const nonce = yield* randomUuidV4;
    const tmpFile = `${file}.${nonce}.tmp`;
    const renameWithRetry = fileSystem.rename(tmpFile, file).pipe(
      Effect.retry(
        renameRetryDelayMs > 0
          ? {
              times: RENAME_RETRY_ATTEMPTS,
              schedule: Schedule.spaced(Duration.millis(renameRetryDelayMs)),
              while: isTransientRenameError,
            }
          : {
              times: RENAME_RETRY_ATTEMPTS,
              while: isTransientRenameError,
            },
      ),
    );
    yield* encodeJson(swarm).pipe(
      Effect.flatMap((json) => fileSystem.writeFileString(tmpFile, json)),
      Effect.andThen(renameWithRetry),
      Effect.andThen(
        Effect.sync(() => {
          if ((metricsDirtyGen.get(swarm.id) ?? 0) === genBefore) {
            dirtyMetricsSwarms.delete(swarm.id);
          }
          if (swarm.doneAt !== null) {
            evictCompletedSwarmsIfNeeded();
          }
        }),
      ),
      Effect.andThen(indexChanged ? persistThreadIndex() : Effect.void),
      Effect.onInterrupt(() => fileSystem.remove(tmpFile).pipe(Effect.ignore)),
      Effect.catchCause((cause) =>
        Cause.hasInterruptsOnly(cause)
          ? Effect.interrupt
          : fileSystem
              .remove(tmpFile)
              .pipe(
                Effect.ignore,
                Effect.andThen(Effect.logWarning("agy swarm save failed", { cause })),
              ),
      ),
    );
  });
  yield* Effect.addFinalizer(() =>
    Effect.gen(function* () {
      if (activeCoordinatorsByStateDir.get(config.stateDir) === activeCoordinators) {
        activeCoordinatorsByStateDir.delete(config.stateDir);
      }
      if (activeSwarmThreadsByStateDir.get(config.stateDir) === activeSwarmThreads) {
        activeSwarmThreadsByStateDir.delete(config.stateDir);
      }
      if (liveSwarmWorkersByStateDir.get(config.stateDir) === liveSwarmWorkers) {
        liveSwarmWorkersByStateDir.delete(config.stateDir);
      }
      pendingSwarmKindByStateDir.delete(config.stateDir);
      pendingSwarmStrategyByStateDir.delete(config.stateDir);
      for (const entry of pendingMetricsFlushes.values()) {
        yield* Deferred.succeed(entry.cancel, void 0).pipe(Effect.ignore);
        yield* Fiber.interrupt(entry.fiber);
      }
      pendingMetricsFlushes.clear();
      const dirtyIds = [...dirtyMetricsSwarms];
      dirtyMetricsSwarms.clear();
      metricsDirtyGen.clear();
      for (const swarmId of dirtyIds) {
        const dirtySwarm = swarms.get(swarmId);
        if (dirtySwarm !== undefined) {
          yield* persistToDisk(dirtySwarm).pipe(Effect.ignore);
        }
      }
      for (const entry of pendingCoordinatorWakes.values()) {
        yield* Deferred.succeed(entry.cancel, void 0).pipe(Effect.ignore);
        yield* Fiber.interrupt(entry.fiber);
      }
      pendingCoordinatorWakes.clear();
      for (const entry of pendingWorkerSteers.values()) {
        yield* Deferred.succeed(entry.cancel, void 0).pipe(Effect.ignore);
        yield* Fiber.interrupt(entry.fiber);
      }
      pendingWorkerSteers.clear();
      steersByRunId.clear();
      activeWakeBatchesBySwarm.clear();
      worktreeStatusByThread.clear();
      refreshingWorktreeThreads.clear();
      needsInputSinceByThread.clear();
      coordinatorWakeCountBySwarm.clear();
      coordinatorLastCtxBySwarm.clear();
      compactionTimestampsByThread.clear();
      warmupSignalsByThread.clear();
      liveActivityByThread.clear();
      activeSinceBySwarm.clear();
      parked.clear();
      consecutiveWaitTimeouts.clear();
      rungSeq.clear();
      swarmLocks.clear();
      spawningNames.clear();
      spawningThreads.clear();
      alertedFailedRuns.clear();
      quotaAlertedThreads.clear();
      dirtyBaselineByThread.clear();
      recordedRuns.clear();
      recordedTurnUsage.clear();
    }),
  );
  const postsChanged = yield* PubSub.unbounded<string>();
  interface SwarmSubscriber {
    readonly threadId: ThreadId;
    readonly notify: Queue.Queue<void>;
    readonly boardNotify: Queue.Queue<void>;
    swarmId: string | null;
    dirtyBoardOrState: boolean;
    dirtyActivity: boolean;
  }
  const swarmSubscribers = new Map<string, Set<SwarmSubscriber>>();
  const pendingThreadSubscribers = new Map<string, Set<SwarmSubscriber>>();
  const activeSubscribers = new Set<Queue.Queue<void>>();
  const attachPendingSubscribers = (threadId: string, swarmId: string) => {
    const pending = pendingThreadSubscribers.get(threadId);
    if (pending === undefined) return;
    pendingThreadSubscribers.delete(threadId);
    let bucket = swarmSubscribers.get(swarmId);
    if (bucket === undefined) {
      bucket = new Set();
      swarmSubscribers.set(swarmId, bucket);
    }
    for (const sub of pending) {
      sub.swarmId = swarmId;
      sub.dirtyBoardOrState = true;
      bucket.add(sub);
      Queue.offerUnsafe(sub.boardNotify, undefined);
      Queue.offerUnsafe(sub.notify, undefined);
    }
  };
  const notifySwarmChanged = (swarmId: string, kind: "board" | "state" | "activity") =>
    Effect.sync(() => {
      if (kind === "state") {
        invalidateSwarmShells(swarmId);
      }
      if (kind === "board" || kind === "state") {
        for (const queue of activeSubscribers) {
          Queue.offerUnsafe(queue, undefined);
        }
      }
      const subs = swarmSubscribers.get(swarmId);
      if (subs === undefined) return;
      for (const sub of subs) {
        if (kind === "activity") {
          sub.dirtyActivity = true;
        } else {
          sub.dirtyBoardOrState = true;
          Queue.offerUnsafe(sub.boardNotify, undefined);
        }
        Queue.offerUnsafe(sub.notify, undefined);
      }
    });
  const clearLiveActivity = (threadId: string): Effect.Effect<void> => {
    if (!liveActivityByThread.delete(threadId)) return Effect.void;
    const swarmId = byThread.get(threadId);
    return swarmId === undefined ? Effect.void : notifySwarmChanged(swarmId, "activity");
  };
  const createLock = yield* Semaphore.make(1);
  const worktreeLock = yield* Semaphore.make(WORKTREE_CONCURRENCY);

  const lockForSwarm = (swarmId: string) =>
    Effect.suspend(() => {
      const existing = swarmLocks.get(swarmId);
      if (existing !== undefined) return Effect.succeed(existing);
      return Semaphore.make(1).pipe(
        Effect.map((created) => {
          const raced = swarmLocks.get(swarmId);
          if (raced !== undefined) return raced;
          swarmLocks.set(swarmId, created);
          return created;
        }),
      );
    });

  const withSwarmLock = <A, E, R>(swarmId: string, effect: Effect.Effect<A, E, R>) =>
    lockForSwarm(swarmId).pipe(Effect.flatMap((sem) => sem.withPermits(1)(effect)));

  yield* fileSystem.makeDirectory(dir, { recursive: true }).pipe(Effect.ignore);
  const files = yield* fileSystem.readDirectory(dir).pipe(Effect.orElseSucceed(() => []));
  const jsonFiles = files.filter(
    (file) => file.endsWith(".json") && file !== THREAD_INDEX_FILENAME,
  );
  const jsonFileSet = new Set(jsonFiles);
  const indexedFiles = new Set<string>();
  const filesToLoadAtBoot: Array<string> = [];
  let indexNeedsPersist = false;
  const rawIndexOpt = yield* fileSystem
    .readFileString(path.join(dir, THREAD_INDEX_FILENAME))
    .pipe(Effect.flatMap(decodeJson), Effect.option);
  if (
    rawIndexOpt._tag === "Some" &&
    typeof rawIndexOpt.value === "object" &&
    rawIndexOpt.value !== null &&
    "entries" in rawIndexOpt.value &&
    typeof (rawIndexOpt.value as { readonly entries?: unknown }).entries === "object" &&
    (rawIndexOpt.value as { readonly entries?: unknown }).entries !== null
  ) {
    const entriesObj = (rawIndexOpt.value as { readonly entries: Record<string, unknown> }).entries;
    for (const [swarmId, rawEntry] of Object.entries(entriesObj)) {
      if (typeof rawEntry !== "object" || rawEntry === null) {
        indexNeedsPersist = true;
        continue;
      }
      const entry = rawEntry as {
        readonly file?: unknown;
        readonly doneAt?: unknown;
        readonly threadIds?: unknown;
      };
      if (
        typeof entry.file !== "string" ||
        !jsonFileSet.has(entry.file) ||
        (entry.doneAt !== null && typeof entry.doneAt !== "string") ||
        !Array.isArray(entry.threadIds) ||
        !entry.threadIds.every((id) => typeof id === "string")
      ) {
        indexNeedsPersist = true;
        continue;
      }
      indexedFiles.add(entry.file);
      knownSwarmFiles.set(swarmId, entry.file);
      threadIndexEntries.set(swarmId, {
        file: entry.file,
        doneAt: entry.doneAt,
        threadIds: entry.threadIds,
      });
      for (const tid of entry.threadIds) byThread.set(tid, swarmId);
      if (entry.doneAt === null) {
        filesToLoadAtBoot.push(entry.file);
      }
    }
  }
  for (const file of jsonFiles) {
    if (!indexedFiles.has(file)) {
      filesToLoadAtBoot.push(file);
    }
  }
  const loadedSwarms = yield* Effect.forEach(
    filesToLoadAtBoot,
    (file) =>
      // A file cut short by a crash loses that one swarm, never the others.
      fileSystem.readFileString(path.join(dir, file)).pipe(
        Effect.flatMap(decodeJson),
        Effect.option,
        Effect.map((loaded) => ({ file, loaded })),
      ),
    { concurrency: STARTUP_LOAD_CONCURRENCY },
  );
  for (const { file, loaded } of loadedSwarms) {
    if (loaded._tag === "None") continue;
    if (!Board.isStoredSwarm(loaded.value)) {
      yield* Effect.logWarning("agy swarm ignoring invalid stored file", { file });
      continue;
    }
    const swarm = loaded.value;
    for (const member of swarm.members) byThread.set(member.threadId, swarm.id);
    if (updateThreadIndexEntry(swarm, file)) {
      indexNeedsPersist = true;
    }
    if (swarm.doneAt === null) {
      swarms.set(swarm.id, swarm);
      activeSwarmIds.add(swarm.id);
      if (swarm.activeWakeBatches && swarm.activeWakeBatches.length > 0) {
        activeWakeBatchesBySwarm.set(
          swarm.id,
          swarm.activeWakeBatches.map((batch) => ({
            members: new Set(batch.members),
            doneMembers: new Set(batch.doneMembers),
            createdAt: batch.createdAt,
            ...(batch.timeoutMs === undefined ? {} : { timeoutMs: batch.timeoutMs }),
          })),
        );
      }
      syncActiveCoordinator(swarm);
    } else if (completedSwarmLru.size < MAX_CACHED_COMPLETED_SWARMS) {
      swarms.set(swarm.id, swarm);
      touchCompletedSwarmLru(swarm.id);
    }
  }
  if (indexNeedsPersist && threadIndexEntries.size > 0) {
    yield* persistThreadIndex();
  }

  const persistCheckpoint = (swarm: Board.StoredSwarm) =>
    Option.match(agyDbOpt, {
      onNone: () => Effect.void,
      onSome: (db) =>
        nowIso.pipe(
          Effect.flatMap((now) => saveSwarmCheckpoint(db, buildSwarmCheckpointRecord(swarm, now))),
          Effect.ignore,
        ),
    });

  interface TurnWorkspaceBaseline {
    readonly dirtyFiles: ReadonlySet<string>;
    readonly headSha: string | null;
  }
  const quotaAlertedThreads = new Set<string>();
  const dirtyBaselineByThread = new Map<string, TurnWorkspaceBaseline>();
  const captureDirtyBaseline = Effect.fnUntraced(function* (
    swarm: Board.StoredSwarm,
    member: Board.StoredMember,
  ) {
    if (member.role === "coordinator") return;
    if (member.readOnly !== true && (!member.owns || member.owns.length === 0)) return;
    const [memberShell, coordShell, projectRoot] = yield* Effect.all([
      shellOf(member.threadId),
      shellOf(swarm.coordinatorThreadId),
      projectRootOf(swarm.projectId),
    ]);
    const cwd =
      member.worktreePath ?? memberShell?.worktreePath ?? coordShell?.worktreePath ?? projectRoot;
    if (cwd === null) return;
    const [statusRes, headRes] = yield* Effect.all([
      runGit(cwd, ["status", "--porcelain"]),
      runGit(cwd, ["rev-parse", "HEAD"]),
    ]);
    if (statusRes.exitCode !== 0) return;
    dirtyBaselineByThread.set(member.threadId, {
      dirtyFiles: new Set(parsePorcelainDirtyFiles(statusRes.stdout)),
      headSha:
        headRes.exitCode === 0 && headRes.stdout.trim().length > 0 ? headRes.stdout.trim() : null,
    });
  });

  const auditPostTurnWorkspace = Effect.fn("AgySwarm.auditPostTurnWorkspace")(function* (
    swarm: Board.StoredSwarm,
    member: Board.StoredMember,
  ) {
    if (member.role === "coordinator" || !Board.isLive(member)) return;
    const checkReadOnly = member.readOnly === true;
    const checkOwns = (member.owns?.length ?? 0) > 0;
    if (!checkReadOnly && !checkOwns) return;
    const baseline = dirtyBaselineByThread.get(member.threadId);
    dirtyBaselineByThread.delete(member.threadId);

    const [memberShell, coordShell, projectRoot] = yield* Effect.all([
      shellOf(member.threadId),
      shellOf(swarm.coordinatorThreadId),
      projectRootOf(swarm.projectId),
    ]);
    const cwd =
      member.worktreePath ?? memberShell?.worktreePath ?? coordShell?.worktreePath ?? projectRoot;
    if (cwd === null) return;

    // On a shared inherit working tree with another live writer, git status reflects sibling edits
    // and cannot be attributed to this worker without false-positive ownership drift.
    let hasSharedWorkingTreeSiblingWriter = false;
    if (member.workspace === "inherit") {
      const normalizedCwd = path.resolve(cwd);
      for (const sibling of swarm.members) {
        if (
          sibling.threadId === member.threadId ||
          sibling.role === "coordinator" ||
          !Board.isLive(sibling) ||
          sibling.readOnly === true
        ) {
          continue;
        }
        const siblingShell = sibling.worktreePath == null ? yield* shellOf(sibling.threadId) : null;
        const siblingCwd =
          sibling.worktreePath ??
          siblingShell?.worktreePath ??
          coordShell?.worktreePath ??
          projectRoot;
        if (siblingCwd !== null && path.resolve(siblingCwd) === normalizedCwd) {
          hasSharedWorkingTreeSiblingWriter = true;
          break;
        }
      }
    }
    if (!checkReadOnly && hasSharedWorkingTreeSiblingWriter) return;

    const [statusRes, headRes] = yield* Effect.all([
      runGit(cwd, ["status", "--porcelain"]),
      runGit(cwd, ["rev-parse", "HEAD"]),
    ]);
    if (statusRes.exitCode !== 0) return;
    const currentDirty = parsePorcelainDirtyFiles(statusRes.stdout);
    if (checkReadOnly && baseline === undefined && member.workspace === "inherit") {
      yield* Effect.logWarning("AgySwarm.auditPostTurnWorkspace.missing-baseline", {
        swarmId: swarm.id,
        member: member.name,
      });
    }
    const newlyDirty =
      baseline === undefined
        ? member.workspace === "worktree"
          ? currentDirty
          : []
        : currentDirty.filter((file) => !baseline.dirtyFiles.has(file));

    const currentHead =
      headRes.exitCode === 0 && headRes.stdout.trim().length > 0 ? headRes.stdout.trim() : null;
    const committedFiles: string[] = [];
    let headMoved = false;
    if (
      baseline?.headSha !== null &&
      baseline?.headSha !== undefined &&
      currentHead !== null &&
      baseline.headSha !== currentHead
    ) {
      headMoved = true;
      const committedDiffRes = yield* runGit(cwd, [
        "diff",
        "--name-only",
        "--end-of-options",
        `${baseline.headSha}..${currentHead}`,
        "--",
      ]);
      if (committedDiffRes.exitCode === 0) {
        for (const line of committedDiffRes.stdout.split(/\r?\n/u)) {
          const trimmed = line.trim();
          if (trimmed.length > 0) committedFiles.push(trimmed);
        }
      }
    }

    const readOnlyViolations = [
      ...new Set([
        ...newlyDirty,
        ...committedFiles,
        ...(headMoved && committedFiles.length === 0 && baseline?.headSha && currentHead
          ? [`HEAD moved (${baseline.headSha.slice(0, 7)}..${currentHead.slice(0, 7)})`]
          : []),
      ]),
    ];

    if (checkReadOnly && readOnlyViolations.length > 0) {
      const now = yield* nowIso;
      const sample = readOnlyViolations.slice(0, 8).join(", ");
      appendTimelineEvent(swarm, {
        id: `ro-guard:${member.name}:${now}`,
        kind: "recovery",
        title: `Read-only dirty worktree guard triggered on @${member.name}`,
        summary: `Unauthorized edits detected: ${sample}`,
        member: member.name,
        at: now,
      });
      yield* appendAndDeliver(swarm, {
        from: "system",
        text: `@coordinator [read-only violation] Read-only worker @${member.name} left unauthorized workspace modifications (${readOnlyViolations.length} file(s): ${sample}). Revert or review immediately.`,
        channel: Board.MAIN_CHANNEL,
        kind: "system",
        now,
      });
      return;
    }

    if (checkOwns && !hasSharedWorkingTreeSiblingWriter) {
      let changedFiles = [...newlyDirty, ...committedFiles];
      if (member.workspace === "worktree") {
        const baseRef = coordShell?.branch ?? "HEAD";
        const diffRes = yield* runGit(cwd, ["diff", "--name-only", `${baseRef}...HEAD`]);
        if (diffRes.exitCode === 0) {
          for (const line of diffRes.stdout.split(/\r?\n/u)) {
            const trimmed = line.trim();
            if (trimmed.length > 0) changedFiles.push(trimmed);
          }
        }
      }
      const drifted = detectOwnershipDrift(changedFiles, member.owns ?? []);
      if (drifted.length > 0) {
        const now = yield* nowIso;
        const sample = drifted.slice(0, 8).join(", ");
        appendTimelineEvent(swarm, {
          id: `drift:${member.name}:${now}`,
          kind: "recovery",
          title: `Ownership drift detected on @${member.name}`,
          summary: `Touched files outside owns[]: ${sample}`,
          member: member.name,
          at: now,
        });
        yield* appendOrRefuse(swarm, {
          from: "system",
          text: `[ownership drift] @${member.name} touched ${drifted.length} file(s) outside declared owns[]: ${sample}.`,
          channel: Board.MAIN_CHANNEL,
          kind: "system",
          now,
        });
        yield* save(swarm, { postsChanged: true });
      }
    }
  });

  const pruneCompletedSwarmState = (swarm: Board.StoredSwarm) => {
    activeSwarmIds.delete(swarm.id);
    activeCoordinators.delete(swarm.coordinatorThreadId);
    coordinatorWakeCountBySwarm.delete(swarm.id);
    coordinatorLastCtxBySwarm.delete(swarm.id);
    activeWakeBatchesBySwarm.delete(swarm.id);
    activeSinceBySwarm.delete(swarm.id);
    spawningNames.delete(swarm.id);
    cachedShellsBySwarm.delete(swarm.id);
    inFlightShellsBySwarm.delete(swarm.id);
    swarmStateGeneration.delete(swarm.id);
    const memberThreadIds = new Set<string>();
    for (const member of swarm.members) {
      memberThreadIds.add(member.threadId);
      parked.delete(member.threadId);
      rungSeq.delete(member.threadId);
      consecutiveWaitTimeouts.delete(member.threadId);
      liveActivityByThread.delete(member.threadId);
      needsInputSinceByThread.delete(member.threadId);
      preparingSinceByThread.delete(member.threadId);
      lastActivityAtByThread.delete(member.threadId);
      compactionTimestampsByThread.delete(member.threadId);
      worktreeStatusByThread.delete(member.threadId);
      refreshingWorktreeThreads.delete(member.threadId);
      spawningThreads.delete(member.threadId);
      dirtyBaselineByThread.delete(member.threadId);
      quotaAlertedThreads.delete(member.threadId);
      activeSwarmThreads.delete(member.threadId);
      liveSwarmWorkers.delete(member.threadId);
      if (member.role !== "coordinator") {
        emitSwarmWorkerReleased(config.stateDir, ThreadId.make(member.threadId));
      }
    }
    for (const key of recordedTurnUsage.keys()) {
      const sep = key.indexOf(":");
      if (sep > 0 && memberThreadIds.has(key.slice(0, sep))) {
        recordedTurnUsage.delete(key);
      }
    }
    touchCompletedSwarmLru(swarm.id);
    evictCompletedSwarmsIfNeeded();
  };

  // Reconcile persisted swarms after server restart: sync readOnly thread bindings and
  // re-arm interrupted undelivered wakes without duplicating already-delivered wakes.
  const reconcileAfterRestart = Effect.fn("AgySwarm.reconcileAfterRestart")(function* () {
    const activeList: Array<Board.StoredSwarm> = [];
    for (const swarmId of activeSwarmIds) {
      const swarm = swarms.get(swarmId);
      if (swarm === undefined || swarm.doneAt !== null) {
        activeSwarmIds.delete(swarmId);
        continue;
      }
      activeList.push(swarm);
      const coordinator = swarm.members.find((m) => m.role === "coordinator");
      const coordinatorThreadId =
        coordinator !== undefined ? ThreadId.make(coordinator.threadId) : null;
      for (const member of swarm.members) {
        if (!Board.isLive(member)) continue;
        yield* recordSwarmBotThread({
          threadId: ThreadId.make(member.threadId),
          coordinatorThreadId,
          swarmId: swarm.id,
          memberName: member.name,
          readOnly: member.readOnly === true,
          createdAt: member.createdAt,
          botId: member.botId ?? null,
        });
      }
    }
    const checkpoints = Option.isSome(agyDbOpt)
      ? yield* loadAllSwarmCheckpoints(agyDbOpt.value).pipe(Effect.orElseSucceed(() => new Map()))
      : new Map();
    const wakeTargets = computeRestartWakePlan(activeList, checkpoints);
    for (const target of wakeTargets) {
      yield* withSwarmLock(
        target.swarmId,
        Effect.gen(function* () {
          const swarm = swarms.get(target.swarmId);
          if (swarm === undefined || swarm.doneAt !== null) return;
          const member = Board.memberByThread(swarm, target.threadId);
          if (member === undefined || !Board.isLive(member) || member.paused === true) return;
          yield* ring(swarm, member);
        }),
      ).pipe(Effect.ignore);
    }
  });

  yield* forkParked(reconcileAfterRestart().pipe(Effect.ignoreCause));

  const save = (swarm: Board.StoredSwarm, options?: { readonly postsChanged?: boolean }) =>
    persistToDisk(swarm).pipe(
      Effect.andThen(persistCheckpoint(swarm)),
      // Always wake UI subscribers (and parked swarm_wait callers when posts/membership changed)
      // even if disk persistence failed transiently.
      Effect.andThen(notifySwarmChanged(swarm.id, "board")),
      Effect.andThen(
        options?.postsChanged === true ? PubSub.publish(postsChanged, swarm.id) : Effect.void,
      ),
    );

  const scheduleMetricsFlush = Effect.fnUntraced(function* (swarmId: string) {
    dirtyMetricsSwarms.add(swarmId);
    metricsDirtyGen.set(swarmId, (metricsDirtyGen.get(swarmId) ?? 0) + 1);
    if (metricsFlushMs <= 0) {
      yield* withSwarmLock(
        swarmId,
        Effect.suspend(() => {
          if (!dirtyMetricsSwarms.has(swarmId)) return Effect.void;
          const targetSwarm = swarms.get(swarmId);
          return targetSwarm === undefined ? Effect.void : persistToDisk(targetSwarm);
        }),
      );
      return;
    }
    if (pendingMetricsFlushes.has(swarmId)) return;
    const cancel = yield* Deferred.make<void>();
    const entryRef: { fiber?: Fiber.Fiber<void, never> } = {};
    const entry = {
      get fiber() {
        return entryRef.fiber!;
      },
      cancel,
    };
    const flushFiber = yield* withoutParentSpan(
      Effect.raceFirst(
        Effect.sleep(Duration.millis(metricsFlushMs)).pipe(Effect.as(true)),
        Deferred.await(cancel).pipe(Effect.as(false)),
      ).pipe(
        Effect.flatMap((shouldFlush) =>
          shouldFlush
            ? withSwarmLock(
                swarmId,
                Effect.gen(function* () {
                  if (pendingMetricsFlushes.get(swarmId) !== entry) return;
                  pendingMetricsFlushes.delete(swarmId);
                  if (!dirtyMetricsSwarms.has(swarmId)) return;
                  const targetSwarm = swarms.get(swarmId);
                  if (targetSwarm !== undefined) {
                    yield* persistToDisk(targetSwarm);
                  }
                }),
              )
            : Effect.void,
        ),
        Effect.ignoreCause,
      ),
    ).pipe(Effect.forkIn(serviceScope));
    entryRef.fiber = flushFiber;
    pendingMetricsFlushes.set(swarmId, entry);
  });

  const maybeSpillPost = Effect.fnUntraced(function* (
    swarm: Board.StoredSwarm,
    post: Board.StoredPost,
  ) {
    if (post.text.length <= AUTO_SPILL_POST_CHARS) return undefined;
    const sharedPath = path.join(dir, swarm.id, "shared");
    const spillPath = path.join(sharedPath, `post-${post.seq}.md`);
    const written = yield* fileSystem.makeDirectory(sharedPath, { recursive: true }).pipe(
      Effect.andThen(fileSystem.writeFileString(spillPath, post.text)),
      Effect.as(spillPath),
      Effect.orElseSucceed(() => undefined),
    );
    if (written !== undefined) {
      post.spillPath = written;
    }
    return written;
  });

  const appendOrRefuse = (
    swarm: Board.StoredSwarm,
    input: Parameters<typeof Board.appendPost>[1],
  ) => {
    const result = Board.appendPost(swarm, input);
    return "refused" in result ? refuse(result.refused) : Effect.succeed(result);
  };

  const callerOf = (threadId: ThreadId) => {
    const swarmId = byThread.get(threadId);
    const swarm = swarmId === undefined ? undefined : swarms.get(swarmId);
    const member = swarm === undefined ? undefined : Board.memberByThread(swarm, threadId);
    return swarm === undefined || member === undefined ? undefined : { swarm, member };
  };

  const requireMember = (threadId: ThreadId) => {
    const found = callerOf(threadId);
    if (found === undefined) {
      return refuse(
        'This thread is in no swarm. A coordinator starts one with t3_swarm{action:"title"} or t3_swarm{action:"add"}.',
      );
    }
    if (found.member.killedAt !== null) return refuse("You were removed from this swarm.");
    return Effect.succeed(found);
  };

  const shellOf = (threadId: string) =>
    threads.getThreadShell(ThreadId.make(threadId)).pipe(Effect.orElseSucceed(() => null));

  /** The caller's swarm, started with the caller as coordinator when it has none. */
  const ensureSwarm = Effect.fn("AgySwarm.ensureSwarm")(function* (threadId: ThreadId) {
    const found = callerOf(threadId);
    if (found !== undefined) return found;
    const shell = yield* shellOf(threadId);
    if (shell === null) return yield* refuse("The calling thread was not found.");
    const swarm = Board.newSwarm({
      id: yield* randomUuidV4,
      kind: consumePendingSwarmKind(config.stateDir, threadId),
      projectId: shell.projectId,
      coordinatorThreadId: threadId,
      instanceId: shell.modelSelection.instanceId,
      model: modelLabel(shell.modelSelection),
      now: yield* nowIso,
    });
    const pendingStrategy = consumePendingSwarmStrategy(config.stateDir, threadId);
    if (pendingStrategy !== undefined) {
      swarm.pendingStrategy = pendingStrategy;
    }
    swarms.set(swarm.id, swarm);
    activeSwarmIds.add(swarm.id);
    byThread.set(threadId, swarm.id);
    updateThreadIndexEntry(swarm);
    attachPendingSubscribers(threadId, swarm.id);
    activeSwarmThreads.add(threadId);
    yield* recordSwarmBotThread({
      threadId,
      coordinatorThreadId: threadId,
      swarmId: swarm.id,
      memberName: Board.COORDINATOR,
      readOnly: false,
      createdAt: swarm.createdAt,
      botId: swarm.originBotId ?? null,
    });
    return { swarm, member: swarm.members[0]! };
  });

  const withExistingSwarmLock = <A, E, R>(
    threadId: ThreadId,
    use: (found: {
      readonly swarm: Board.StoredSwarm;
      readonly member: Board.StoredMember;
    }) => Effect.Effect<A, E | AgySwarmError, R>,
  ): Effect.Effect<A, E | AgySwarmError, R> =>
    Effect.suspend(() => {
      const swarmId = byThread.get(threadId);
      if (swarmId === undefined) return requireMember(threadId).pipe(Effect.flatMap(use));
      return withSwarmLock(
        swarmId,
        ensureSwarmLoaded(swarmId).pipe(
          Effect.andThen(requireMember(threadId)),
          Effect.flatMap(use),
        ),
      );
    });

  const withEnsuredSwarmLock = <A, E, R>(
    threadId: ThreadId,
    use: (found: {
      readonly swarm: Board.StoredSwarm;
      readonly member: Board.StoredMember;
    }) => Effect.Effect<A, E | AgySwarmError, R>,
  ): Effect.Effect<A, E | AgySwarmError, R> =>
    Effect.suspend(() => {
      const existingSwarmId = byThread.get(threadId);
      if (existingSwarmId !== undefined) {
        return withSwarmLock(
          existingSwarmId,
          ensureSwarmLoaded(existingSwarmId).pipe(
            Effect.andThen(ensureSwarm(threadId)),
            Effect.flatMap(use),
          ),
        );
      }
      return createLock
        .withPermits(1)(ensureSwarm(threadId))
        .pipe(
          Effect.flatMap(({ swarm }) =>
            withSwarmLock(swarm.id, ensureSwarm(threadId).pipe(Effect.flatMap(use))),
          ),
        );
    });

  const liveState = (
    member: Board.StoredMember,
    shell: OrchestrationV2ThreadShell | null,
  ): { state: AgySwarmMemberState; activity: string | null } => {
    if (member.killedAt !== null) {
      return { state: "killed", activity: null };
    }
    if (spawningThreads.has(member.threadId)) {
      return { state: "working", activity: liveActivityByThread.get(member.threadId) ?? null };
    }
    if (shell === null || shell.archivedAt !== null || shell.deletedAt !== null) {
      return { state: "killed", activity: null };
    }
    if (shell.pendingRuntimeRequest !== null)
      return { state: "needs-input", activity: "Needs input" };
    if (parked.has(member.threadId)) return { state: "waiting", activity: "swarm_wait" };
    if (shell.activeRunId !== null || BUSY_STATUSES.includes(shell.status)) {
      const liveActivity = liveActivityByThread.get(member.threadId);
      const latest = shell.latestVisibleMessage;
      return {
        state: "working",
        activity:
          liveActivity ??
          (latest !== null && latest.role === "assistant" ? latest.text.slice(0, 160) : null),
      };
    }
    if (STOPPED_STATUSES.includes(shell.status)) {
      return { state: "stopped", activity: shell.lastError ?? null };
    }
    return { state: "waiting", activity: null };
  };

  const countUnmergedCommits = Effect.fnUntraced(function* (
    repoCwd: string,
    baseRef: string,
    branch: string,
    landedBranchSha?: string | null,
  ): Effect.fn.Return<number> {
    if (branch === baseRef) return 0;
    if (landedBranchSha != null && landedBranchSha.length > 0) {
      const headRes = yield* runGit(repoCwd, ["rev-parse", branch]).pipe(
        Effect.orElseSucceed(() => ({ stdout: "", stderr: "", exitCode: 1 })),
      );
      if (headRes.exitCode === 0 && headRes.stdout.trim() === landedBranchSha) {
        return 0;
      }
    }
    const result = yield* runGit(repoCwd, ["rev-list", "--count", `${baseRef}..${branch}`]).pipe(
      Effect.orElseSucceed(() => ({ stdout: "", stderr: "", exitCode: 1 })),
    );
    if (result.exitCode !== 0) return 0;
    const parsed = Number.parseInt(result.stdout.trim(), 10);
    return Number.isFinite(parsed) && parsed > 0 ? parsed : 0;
  });

  const scheduleWorktreeStatusRefresh = (
    swarm: Board.StoredSwarm,
    member: Board.StoredMember,
    worktreePath: string,
    branch: string | null,
  ): Effect.Effect<void> =>
    Effect.suspend(() => {
      if (refreshingWorktreeThreads.has(member.threadId)) return Effect.void;
      refreshingWorktreeThreads.add(member.threadId);
      return Effect.gen(function* () {
        const [localStatus, projectRoot, coordinatorShell, nowMs] = yield* Effect.all([
          gitWorkflow.localStatus({ cwd: worktreePath }).pipe(Effect.orElseSucceed(() => null)),
          projectRootOf(swarm.projectId),
          shellOf(swarm.coordinatorThreadId),
          Clock.currentTimeMillis,
        ]);
        const repoCwd = coordinatorShell?.worktreePath ?? projectRoot ?? worktreePath;
        const baseRef = coordinatorShell?.branch ?? "HEAD";
        const unmergedCommits =
          branch === null
            ? 0
            : yield* countUnmergedCommits(repoCwd, baseRef, branch, member.landedBranchSha);
        const dirty =
          localStatus !== null && localStatus.isRepo && localStatus.hasWorkingTreeChanges;
        const prev = worktreeStatusByThread.get(member.threadId);
        worktreeStatusByThread.set(member.threadId, {
          unmergedCommits,
          dirty,
          checkedAtMs: nowMs,
        });
        if (
          prev === undefined ||
          prev.unmergedCommits !== unmergedCommits ||
          prev.dirty !== dirty
        ) {
          yield* notifySwarmChanged(swarm.id, "board");
        }
      }).pipe(
        Effect.ensuring(
          Effect.sync(() => {
            refreshingWorktreeThreads.delete(member.threadId);
          }),
        ),
        Effect.ignoreCause,
        withoutParentSpan,
        Effect.forkIn(serviceScope),
        Effect.asVoid,
      );
    });

  const fetchLiveShells = Effect.fnUntraced(function* (swarm: Board.StoredSwarm) {
    const liveIds: Array<ThreadId> = [];
    for (const member of swarm.members) {
      if (member.killedAt === null) liveIds.push(ThreadId.make(member.threadId));
    }
    const result = new Map<string, OrchestrationV2ThreadShell | null>();
    if (liveIds.length === 0) return result;
    if (typeof threads.getShellSnapshot === "function") {
      const snap = yield* threads
        .getShellSnapshot({ threadIds: liveIds })
        .pipe(Effect.orElseSucceed(() => null));
      if (snap !== null) {
        for (const shell of snap.threads) result.set(shell.id, shell);
        for (const shell of snap.archivedThreads) {
          if (!result.has(shell.id)) result.set(shell.id, shell);
        }
        for (const id of liveIds) {
          if (!result.has(id)) result.set(id, null);
        }
        return result;
      }
    }
    const entries = yield* Effect.forEach(
      liveIds,
      (id) => shellOf(id).pipe(Effect.map((shell) => [id, shell] as const)),
      { concurrency: 8 },
    );
    for (const [id, shell] of entries) result.set(id, shell);
    return result;
  });

  const memberStates = Effect.fn("AgySwarm.memberStates")(function* (
    swarm: Board.StoredSwarm,
    options?: { readonly useCachedShells?: boolean },
  ) {
    const nowMs = yield* Clock.currentTimeMillis;
    const generation = swarmStateGeneration.get(swarm.id) ?? 0;
    let shells: ReadonlyMap<string, OrchestrationV2ThreadShell | null> | undefined;
    if (options?.useCachedShells === true) {
      const cached = cachedShellsBySwarm.get(swarm.id);
      if (
        cached !== undefined &&
        cached.generation === generation &&
        nowMs - cached.fetchedAtMs < SHELLS_CACHE_TTL_MS &&
        swarm.members.every(
          (member) =>
            member.killedAt !== null ||
            (cached.shells.has(member.threadId) &&
              (!liveActivityByThread.has(member.threadId) ||
                liveState(member, cached.shells.get(member.threadId) ?? null).state === "working")),
        )
      ) {
        shells = cached.shells;
      }
    }
    while (shells === undefined) {
      const currentGeneration = swarmStateGeneration.get(swarm.id) ?? 0;
      const inFlight = inFlightShellsBySwarm.get(swarm.id);
      if (inFlight !== undefined && inFlight.generation === currentGeneration) {
        const leaderExit = yield* Deferred.await(inFlight.deferred);
        if (Exit.isSuccess(leaderExit)) {
          shells = leaderExit.value;
          break;
        }
        if (!Cause.hasInterruptsOnly(leaderExit.cause)) {
          return yield* Effect.failCause(leaderExit.cause);
        }
        continue;
      }
      const deferred =
        yield* Deferred.make<Exit.Exit<ReadonlyMap<string, OrchestrationV2ThreadShell | null>>>();
      const entry = { generation: currentGeneration, deferred };
      inFlightShellsBySwarm.set(swarm.id, entry);
      shells = yield* fetchLiveShells(swarm).pipe(
        Effect.tap((loaded) =>
          Effect.gen(function* () {
            const fetchedAtMs = yield* Clock.currentTimeMillis;
            if ((swarmStateGeneration.get(swarm.id) ?? 0) === currentGeneration) {
              cachedShellsBySwarm.set(swarm.id, {
                shells: loaded,
                fetchedAtMs,
                generation: currentGeneration,
              });
            }
          }),
        ),
        Effect.onExit((exit) =>
          Effect.sync(() => {
            if (inFlightShellsBySwarm.get(swarm.id) === entry) {
              inFlightShellsBySwarm.delete(swarm.id);
            }
          }).pipe(Effect.andThen(Deferred.succeed(deferred, exit).pipe(Effect.ignore))),
        ),
      );
    }
    return swarm.members.map((member) => {
      const shell = member.killedAt === null ? (shells.get(member.threadId) ?? null) : null;
      const live = liveState(member, shell);
      let needsInputSinceMs: number | null = null;
      if (live.state === "needs-input") {
        const existing = needsInputSinceByThread.get(member.threadId);
        if (existing === undefined) {
          needsInputSinceByThread.set(member.threadId, nowMs);
          needsInputSinceMs = nowMs;
        } else {
          needsInputSinceMs = existing;
        }
      } else {
        needsInputSinceByThread.delete(member.threadId);
      }
      let preparingSinceMs: number | null = null;
      if (live.state === "working" && shell?.status === "preparing") {
        const existing = preparingSinceByThread.get(member.threadId);
        if (existing === undefined) {
          preparingSinceByThread.set(member.threadId, nowMs);
          preparingSinceMs = nowMs;
        } else {
          preparingSinceMs = existing;
        }
      } else {
        preparingSinceByThread.delete(member.threadId);
      }
      let lastActivityMs: number | null = null;
      if (live.state === "working" && shell?.status !== "preparing") {
        const existing = lastActivityAtByThread.get(member.threadId);
        if (existing === undefined) {
          const runStartedMs =
            shell?.activityRunStartedAt != null
              ? DateTime.toEpochMillis(shell.activityRunStartedAt)
              : shell?.latestRunStartedAt != null
                ? DateTime.toEpochMillis(shell.latestRunStartedAt)
                : nowMs;
          const seed = Math.min(nowMs, runStartedMs);
          lastActivityAtByThread.set(member.threadId, seed);
          lastActivityMs = seed;
        } else {
          lastActivityMs = existing;
        }
      } else if (live.state !== "working") {
        lastActivityAtByThread.delete(member.threadId);
      }
      return { member, shell, ...live, needsInputSinceMs, preparingSinceMs, lastActivityMs };
    });
  });

  const buildSnapshot = Effect.fn("AgySwarm.buildSnapshot")(function* (
    swarm: Board.StoredSwarm,
    options?: {
      readonly omitPostsIfHead?: number | null;
      readonly useCachedShells?: boolean;
    },
  ) {
    const states = yield* memberStates(
      swarm,
      options?.useCachedShells === true ? { useCachedShells: true } : undefined,
    );
    const nowMs = yield* Clock.currentTimeMillis;
    const lastPostSeqByMember = Board.lastPostSeqByMember(swarm);
    const head = Board.head(swarm);
    const omitPosts =
      options?.omitPostsIfHead !== undefined &&
      options.omitPostsIfHead === head &&
      swarm.posts.length > 0;
    const oldestIncludedSeq =
      swarm.posts.length === 0
        ? 0
        : (swarm.posts[Math.max(0, swarm.posts.length - SNAPSHOT_POST_LIMIT)]?.seq ?? 0);
    const includedPosts = omitPosts
      ? []
      : swarm.posts.slice(-SNAPSHOT_POST_LIMIT).map((post) => ({
          seq: post.seq,
          from: post.from,
          text: post.text,
          mentions: [...post.mentions],
          channel: post.channel,
          kind: post.kind,
          createdAt: post.createdAt,
          ...(post.spillPath === undefined ? {} : { spillPath: post.spillPath }),
        }));
    const swarmMetrics = Board.sumMetrics(swarm.members.map((member) => member.metrics));
    const membersToRefresh: Array<{
      readonly member: Board.StoredMember;
      readonly worktreePath: string;
      readonly branch: string | null;
    }> = [];
    const members = states.map(({ member, shell, state, activity }) => {
      const worktreePath = member.worktreePath ?? shell?.worktreePath ?? null;
      const branch = member.branch ?? shell?.branch ?? null;
      let cachedWt = worktreeStatusByThread.get(member.threadId);
      if (
        member.workspace === "worktree" &&
        Board.isLive(member) &&
        worktreePath !== null &&
        (cachedWt === undefined || nowMs - cachedWt.checkedAtMs >= WORKTREE_STATUS_CACHE_TTL_MS)
      ) {
        membersToRefresh.push({ member, worktreePath, branch });
      }
      if (member.workspace !== "worktree" || !Board.isLive(member)) {
        cachedWt = undefined;
      }
      return {
        name: member.name,
        threadId: ThreadId.make(member.threadId),
        role: member.role,
        addedBy: member.addedBy,
        instanceId: shell?.modelSelection.instanceId ?? member.instanceId,
        model: liveModel(member, shell),
        workspace: member.workspace,
        worktreePath,
        branch,
        ...(cachedWt !== undefined
          ? {
              worktreeUnmergedCommits: cachedWt.unmergedCommits,
              worktreeDirty: cachedWt.dirty,
            }
          : {}),
        owns: member.owns ? [...member.owns] : [],
        ...(member.canManage ? { canManage: true } : {}),
        ...(member.readOnly ? { readOnly: true } : {}),
        ...(member.scratchDir !== undefined ? { scratchDir: member.scratchDir } : {}),
        ...(member.lastFailureClass !== undefined
          ? { lastFailureClass: member.lastFailureClass }
          : {}),
        ...(member.lastFailureResetAt !== undefined
          ? { lastFailureResetAt: member.lastFailureResetAt }
          : {}),
        channels: [...member.channels],
        brief: member.brief,
        createdAt: member.createdAt,
        killedAt: member.killedAt,
        lastReadSeq: member.lastReadSeq,
        lastPostSeq: lastPostSeqByMember.get(member.name) ?? null,
        state,
        activity,
        metrics: member.metrics ? { ...member.metrics } : Board.emptyMetrics(),
        ...(member.reasoningEffort !== undefined
          ? { reasoningEffort: member.reasoningEffort }
          : {}),
        ...(member.botId !== undefined ? { botId: member.botId } : {}),
        ...(member.botName !== undefined ? { botName: member.botName } : {}),
        ...(member.botHandle !== undefined ? { botHandle: member.botHandle } : {}),
        ...(member.botBeePersonality !== undefined
          ? { botBeePersonality: member.botBeePersonality }
          : {}),
        ...(member.paused === true ? { paused: true } : {}),
        ...(member.fallbackModels !== undefined
          ? { fallbackModels: [...member.fallbackModels] }
          : {}),
        ...(member.failoverCount !== undefined ? { failoverCount: member.failoverCount } : {}),
        ...(member.activeFailoverFrom !== undefined
          ? { activeFailoverFrom: member.activeFailoverFrom }
          : {}),
      };
    });
    for (const item of membersToRefresh) {
      yield* scheduleWorktreeStatusRefresh(swarm, item.member, item.worktreePath, item.branch);
    }
    return {
      id: swarm.id,
      kind: swarm.kind,
      title: swarm.title,
      coordinatorThreadId: ThreadId.make(swarm.coordinatorThreadId),
      createdAt: swarm.createdAt,
      doneAt: swarm.doneAt,
      plan: swarm.plan,
      channels: swarm.channels.map((channel) => ({ ...channel })),
      members,
      posts: includedPosts,
      ...(omitPosts ? { postsOmitted: true } : {}),
      head,
      totalPostCount: swarm.posts.length,
      oldestIncludedSeq,
      metrics: swarmMetrics,
      ...(swarm.originBotId !== undefined ? { originBotId: swarm.originBotId } : {}),
      ...(swarm.originThreadId !== undefined ? { originThreadId: swarm.originThreadId } : {}),
      ...(swarm.pendingConsolidationId !== undefined
        ? { pendingConsolidationId: swarm.pendingConsolidationId }
        : {}),
      ...(swarm.latestConsolidationId !== undefined
        ? { latestConsolidationId: swarm.latestConsolidationId }
        : {}),
    } satisfies AgySwarmSnapshot;
  });

  const projectRootOf = (projectId: string) =>
    projects.getById(ProjectId.make(projectId)).pipe(
      Effect.map((project) => Option.getOrUndefined(project)?.workspaceRoot ?? null),
      Effect.orElseSucceed(() => null),
    );

  const resolveModel = Effect.fn("AgySwarm.resolveModel")(function* (
    requested: string,
    fallback: ModelSelection,
    reasoningEffort?: string,
    cachedProviders?: Effect.Success<typeof providers.getProviders>,
  ) {
    const all = cachedProviders ?? (yield* providers.getProviders);
    const slash = requested.indexOf("/");
    const instance = slash > 0 ? requested.slice(0, slash) : fallback.instanceId;
    const wanted = (slash > 0 ? requested.slice(slash + 1) : requested).trim().toLowerCase();
    const provider = all.find((candidate) => candidate.instanceId === instance);
    if (provider === undefined || !provider.enabled) {
      return yield* refuse(
        `Provider instance "${instance}" is not available. Call t3_swarm{action:"models"}.`,
      );
    }
    let model = provider.models.find(
      (candidate) =>
        candidate.slug.toLowerCase() === wanted ||
        candidate.name.toLowerCase() === wanted ||
        (candidate.aliases ?? []).some((alias) => alias.toLowerCase() === wanted),
    );
    let impliedEffort: { readonly id: string; readonly value: string } | undefined;
    // Accept Antigravity-style suffixed slugs like `gemini-3.8-flash-high`.
    if (model === undefined) {
      const dash = wanted.lastIndexOf("-");
      if (dash > 0) {
        const family = wanted.slice(0, dash);
        const suffix = wanted.slice(dash + 1);
        const familyModel = provider.models.find(
          (candidate) => candidate.slug.toLowerCase() === family,
        );
        const descriptor =
          familyModel === undefined ? undefined : findReasoningDescriptor(familyModel);
        const choice = descriptor?.options.find((option) => option.id.toLowerCase() === suffix);
        if (familyModel !== undefined && descriptor !== undefined && choice !== undefined) {
          model = familyModel;
          impliedEffort = { id: descriptor.id, value: choice.id };
        }
      }
    }
    if (model === undefined) {
      return yield* refuse(
        `"${requested}" is not a model of ${instance}. Call t3_swarm{action:"models"}.`,
      );
    }

    const inheritsFallbackOptions =
      instance === fallback.instanceId && model.slug.toLowerCase() === fallback.model.toLowerCase();
    let options = inheritsFallbackOptions ? fallback.options : undefined;

    const descriptor = findReasoningDescriptor(model);
    if (reasoningEffort !== undefined) {
      if (descriptor === undefined) {
        return yield* refuse(`Model "${instance}/${model.slug}" does not support reasoningEffort.`);
      }
      const wantedEffort = reasoningEffort.trim().toLowerCase();
      const matched = descriptor.options.find(
        (choice) =>
          choice.id.toLowerCase() === wantedEffort || choice.label.toLowerCase() === wantedEffort,
      );
      if (matched === undefined) {
        return yield* refuse(
          `Invalid reasoningEffort "${reasoningEffort}" for ${instance}/${model.slug}. Allowed: ${descriptor.options.map((choice) => choice.id).join(", ")}.`,
        );
      }
      const next = new Map((options ?? []).map((entry) => [entry.id, entry]));
      next.set(descriptor.id, { id: descriptor.id, value: matched.id });
      options = [...next.values()];
    } else if (impliedEffort !== undefined) {
      const next = new Map((options ?? []).map((entry) => [entry.id, entry]));
      next.set(impliedEffort.id, impliedEffort);
      options = [...next.values()];
    }

    return {
      instanceId: ProviderInstanceId.make(instance),
      model: model.slug,
      ...(options === undefined || options.length === 0 ? {} : { options }),
    } satisfies ModelSelection;
  });

  /**
   * Rings a member for its unread posts, as Antigravity's board does: once, and only while it is
   * idle. A member mid-turn is rung when that turn ends, so its thread never stacks queued wakes.
   * When all unread visible posts fit in the wake message, advances `lastReadSeq` immediately so
   * the member can act without a redundant `read_board` turn.
   */
  const ring = Effect.fn("AgySwarm.ring")(function* (
    swarm: Board.StoredSwarm,
    target: Board.StoredMember,
    options?: { readonly skipSave?: boolean },
  ) {
    if (
      target.paused === true ||
      parked.has(target.threadId) ||
      spawningThreads.has(target.threadId)
    ) {
      return false;
    }
    // A turn that failed (quota, say) is not rung again until the board moves.
    const wakePosts = Board.unreadWakePosts(swarm, target, rungSeq.get(target.threadId) ?? 0);
    if (wakePosts.length === 0) return false;
    const shell = yield* shellOf(target.threadId);
    if (
      shell === null ||
      shell.archivedAt !== null ||
      shell.deletedAt !== null ||
      shell.activeRunId !== null ||
      BUSY_STATUSES.includes(shell.status)
    ) {
      return false;
    }
    const deliveredFloor = Math.max(
      target.lastReadSeq,
      target.lastDeliveredWakeSeq ?? 0,
      rungSeq.get(target.threadId) ?? 0,
    );
    const allUnread = Board.unreadVisiblePosts(swarm, target);
    let toDeliver: ReadonlyArray<Board.StoredPost>;
    let skippedMainCount = 0;
    let skippedPrivateCount = 0;
    if (target.role === "worker" && !target.wakeOnAny) {
      const wakeSeqs = new Set(wakePosts.map((post) => post.seq));
      const ownedPrivate = new Set(
        target.channels.filter((channel) => channel !== Board.MAIN_CHANNEL),
      );
      const relevantUnread = allUnread.filter(
        (post) =>
          wakeSeqs.has(post.seq) || (post.seq > deliveredFloor && ownedPrivate.has(post.channel)),
      );
      toDeliver = relevantUnread.length > 0 ? relevantUnread : wakePosts;
      const deliveredSeqs = new Set(toDeliver.map((post) => post.seq));
      skippedMainCount = allUnread.filter(
        (post) => post.channel === Board.MAIN_CHANNEL && !deliveredSeqs.has(post.seq),
      ).length;
    } else if (target.role === "coordinator" && !target.wakeOnAny) {
      const wakeSeqs = new Set(wakePosts.map((post) => post.seq));
      const relevantUnread = allUnread.filter(
        (post) => post.channel === Board.MAIN_CHANNEL || wakeSeqs.has(post.seq),
      );
      toDeliver = relevantUnread.length > 0 ? relevantUnread : wakePosts;
      const deliveredSeqs = new Set(toDeliver.map((post) => post.seq));
      skippedPrivateCount = allUnread.filter(
        (post) => post.channel !== Board.MAIN_CHANNEL && !deliveredSeqs.has(post.seq),
      ).length;
    } else {
      toDeliver = allUnread.length > 0 ? allUnread : wakePosts;
    }
    const { shown, caughtUp } = packWakePosts(toDeliver, INLINE_FORMAT_OPTIONS);
    const latest = shown.at(-1);
    if (latest === undefined) return false;
    const previousRungSeq = rungSeq.get(target.threadId);
    const previousLastReadSeq = target.lastReadSeq;
    const previousLastDeliveredWakeSeq = target.lastDeliveredWakeSeq;
    const previousLastReadSeqByChannel = target.lastReadSeqByChannel
      ? { ...target.lastReadSeqByChannel }
      : undefined;
    const previousPendingRollback = target.pendingWakeRollback;
    rungSeq.set(target.threadId, target.lastWakeSeq);
    if (latest.seq > (target.lastDeliveredWakeSeq ?? 0)) {
      target.lastDeliveredWakeSeq = latest.seq;
    }
    if (skippedMainCount === 0 && skippedPrivateCount === 0) {
      if (latest.seq > target.lastReadSeq) {
        target.lastReadSeq = latest.seq;
      }
      if (target.lastReadSeqByChannel !== undefined) {
        for (const [channelName, seq] of Object.entries(target.lastReadSeqByChannel)) {
          if (seq <= target.lastReadSeq) delete target.lastReadSeqByChannel[channelName];
        }
        if (Object.keys(target.lastReadSeqByChannel).length === 0) {
          delete target.lastReadSeqByChannel;
        }
      }
    } else {
      const byChannel = (target.lastReadSeqByChannel ??= {});
      for (const post of shown) {
        if (skippedMainCount > 0 && post.channel === Board.MAIN_CHANNEL) continue;
        if (skippedPrivateCount > 0 && post.channel !== Board.MAIN_CHANNEL) continue;
        byChannel[post.channel] = Math.max(byChannel[post.channel] ?? target.lastReadSeq, post.seq);
      }
    }
    target.pendingWakeRollback = {
      lastReadSeq: previousLastReadSeq,
      ...(previousLastDeliveredWakeSeq === undefined
        ? {}
        : { lastDeliveredWakeSeq: previousLastDeliveredWakeSeq }),
      ...(previousLastReadSeqByChannel === undefined
        ? {}
        : { lastReadSeqByChannel: previousLastReadSeqByChannel }),
      ...(previousRungSeq === undefined ? {} : { rungSeq: previousRungSeq }),
      wakeSeqs: shown.map((post) => post.seq),
    };
    const heading =
      toDeliver.length === 1
        ? `[swarm] New on the board for you, ${target.name}:`
        : `[swarm] ${toDeliver.length} new posts on the board for you, ${target.name}` +
          (toDeliver.length > shown.length ? ` (first ${shown.length} below):` : ":");
    let coordinatorHint = "";
    if (target.role === "coordinator") {
      const wakeCount = (coordinatorWakeCountBySwarm.get(swarm.id) ?? 0) + 1;
      coordinatorWakeCountBySwarm.set(swarm.id, wakeCount);
      const currentCtx = target.metrics?.lastContextTokens ?? 0;
      const prevCtx = coordinatorLastCtxBySwarm.get(swarm.id) ?? 0;
      const compactedSinceLastWake = prevCtx > 0 && currentCtx > 0 && currentCtx < prevCtx * 0.7;
      if (currentCtx > 0) coordinatorLastCtxBySwarm.set(swarm.id, currentCtx);
      if (wakeCount === 1 || compactedSinceLastWake) {
        coordinatorHint =
          swarm.kind === "boost"
            ? "\nBoost: update plan.rounds/next challenger, or verify diff & tests before finalAudit and [done]."
            : swarm.kind === "teamwork"
              ? "\nSentinel: keep turn short, track milestones, run readOnly success-auditor before [done]."
              : "\nCoordinator: keep turn short, do not enter plan mode; judge, direct workers, end turn.";
      }
    }
    const catchUpLine = !caughtUp
      ? `More unread posts after #${latest.seq}: read_board{since:${latest.seq}}.`
      : skippedMainCount > 0
        ? `Delivered your mentions through #${latest.seq} (+${skippedMainCount} other #main post${skippedMainCount === 1 ? "" : "s"}; read_board if needed).`
        : skippedPrivateCount > 0
          ? `Caught up on #main through #${latest.seq} (+${skippedPrivateCount} unmentioned private-channel post${skippedPrivateCount === 1 ? "" : "s"}; read_board{channel:"*"} if needed).`
          : `Caught up #${latest.seq} (no need to call read_board).`;
    const wakeNowMs = yield* Clock.currentTimeMillis;
    let contextPressureNote = "";
    if (target.role === "coordinator") {
      const loopingWorkers: string[] = [];
      const loopingNames = new Set<string>();
      for (const member of swarm.members) {
        if (
          member.role !== "coordinator" &&
          Board.isLive(member) &&
          member.metrics !== undefined &&
          isCompactionLooping(member.threadId, wakeNowMs)
        ) {
          const usage = formatContextUsage(member.metrics, true) ?? "ctx [compaction loop]";
          loopingWorkers.push(`@${member.name} (${usage})`);
          loopingNames.add(member.name);
        }
      }
      const saturatedSenders: string[] = [];
      const seenSenders = new Set<string>();
      for (const post of shown) {
        if (seenSenders.has(post.from) || loopingNames.has(post.from)) continue;
        seenSenders.add(post.from);
        const senderMember = Board.memberByName(swarm, post.from);
        if (
          senderMember !== undefined &&
          senderMember.role !== "coordinator" &&
          Board.isLive(senderMember) &&
          senderMember.metrics !== undefined &&
          isNearCompaction(senderMember.metrics)
        ) {
          const usage = formatContextUsage(senderMember.metrics);
          if (usage !== null) {
            saturatedSenders.push(`@${senderMember.name} (${usage})`);
          }
        }
      }
      const notes: string[] = [];
      if (loopingWorkers.length > 0) {
        notes.push(
          `Compaction loop: ${loopingWorkers.join(", ")}: replace with a fresh worker instead of sending more work to it.`,
        );
      }
      if (saturatedSenders.length > 0) {
        notes.push(
          `Context pressure: ${saturatedSenders.join(", ")}: prefer a fresh worker for new large tasks instead of piling onto it.`,
        );
      }
      if (isCompactionLooping(target.threadId, wakeNowMs)) {
        notes.push(
          "Coordinator compaction loop: keep wakes minimal (1-2 lines), avoid broad file reads, judge/direct only.",
        );
      }
      if (notes.length > 0) {
        contextPressureNote = `\n${notes.join("\n")}`;
      }
    } else if (target.metrics !== undefined && isCompactionLooping(target.threadId, wakeNowMs)) {
      const recentCount = pruneRecentCompactions(target.threadId, wakeNowMs).length;
      const usage = formatContextUsage(target.metrics, true) ?? "ctx [compaction loop]";
      contextPressureNote = `\nCompaction loop (${usage}, ${recentCount} compactions in 15m): stop re-reading files, write current state/findings to sharedDir, and ask @coordinator for a fresh successor.`;
    } else if (target.metrics !== undefined && isNearCompaction(target.metrics)) {
      const usage = formatContextUsage(target.metrics);
      if (usage !== null) {
        contextPressureNote = `\nContext pressure (${usage}): keep reply concise or write state to sharedDir and ask @coordinator for a fresh successor.`;
      }
    }
    const formattedPosts = shown
      .map((post) => Board.formatPost(post, INLINE_FORMAT_OPTIONS))
      .join("\n\n");
    const text = `${heading}\n${formattedPosts}\n\n${catchUpLine}${coordinatorHint}${contextPressureNote}`;
    const rollbackWakeState = () => {
      if (previousRungSeq === undefined) rungSeq.delete(target.threadId);
      else rungSeq.set(target.threadId, previousRungSeq);
      target.lastReadSeq = previousLastReadSeq;
      if (previousLastDeliveredWakeSeq === undefined) delete target.lastDeliveredWakeSeq;
      else target.lastDeliveredWakeSeq = previousLastDeliveredWakeSeq;
      if (previousLastReadSeqByChannel === undefined) delete target.lastReadSeqByChannel;
      else target.lastReadSeqByChannel = previousLastReadSeqByChannel;
      if (previousPendingRollback === undefined) delete target.pendingWakeRollback;
      else target.pendingWakeRollback = previousPendingRollback;
    };
    if (
      target.role !== "coordinator" &&
      (target.readOnly === true || (target.owns?.length ?? 0) > 0)
    ) {
      yield* captureDirtyBaseline(swarm, target).pipe(Effect.ignoreCause);
    }
    const wakeAttempt = target.wakeAttempt ?? 0;
    const wakeKey = wakeAttempt > 0 ? `${latest.seq}:r${wakeAttempt}` : `${latest.seq}`;
    const delivered = yield* threads
      .sendToThread({
        projectId: ProjectId.make(swarm.projectId),
        commandId: CommandId.make(`agy-swarm:${swarm.id}:wake:${target.name}:${wakeKey}`),
        messageId: MessageId.make(`agy-swarm:${swarm.id}:wake:${target.name}:${wakeKey}`),
        threadId: ThreadId.make(target.threadId),
        text,
        attachments: [],
        mode: "queue",
        ...agentSent(false),
      })
      .pipe(
        Effect.as(true),
        Effect.onInterrupt(() => Effect.sync(rollbackWakeState)),
        Effect.catch((error) => {
          rollbackWakeState();
          return Effect.logWarning("agy swarm wake failed", { member: target.name, error }).pipe(
            Effect.as(false),
          );
        }),
        Effect.catchDefect((defect) => {
          rollbackWakeState();
          return Effect.logWarning("agy swarm wake failed", { member: target.name, defect }).pipe(
            Effect.as(false),
          );
        }),
      );
    const stateAdvanced =
      delivered &&
      (target.lastReadSeq !== previousLastReadSeq ||
        target.lastDeliveredWakeSeq !== previousLastDeliveredWakeSeq ||
        !channelSeqMapsEqual(target.lastReadSeqByChannel, previousLastReadSeqByChannel));
    if (stateAdvanced && options?.skipSave !== true) {
      yield* save(swarm);
    }
    return stateAdvanced;
  });

  const cancelPendingCoordinatorWake = Effect.fnUntraced(function* (swarmId: string) {
    const existing = pendingCoordinatorWakes.get(swarmId);
    if (existing === undefined) return;
    pendingCoordinatorWakes.delete(swarmId);
    yield* Deferred.succeed(existing.cancel, void 0).pipe(Effect.ignore);
  });

  const cancelPendingWorkerSteer = Effect.fnUntraced(function* (threadId: string) {
    const existing = pendingWorkerSteers.get(threadId);
    if (existing === undefined) return;
    pendingWorkerSteers.delete(threadId);
    yield* Deferred.succeed(existing.cancel, void 0).pipe(Effect.ignore);
  });

  const recordRunSteer = (runId: string) => {
    steersByRunId.set(runId, (steersByRunId.get(runId) ?? 0) + 1);
    if (steersByRunId.size > MAX_TRACKED_STEER_RUNS) {
      const oldest = steersByRunId.keys().next().value;
      if (oldest !== undefined) steersByRunId.delete(oldest);
    }
  };

  /**
   * Non-destructively steers a working worker mid-turn for high-signal unread board mentions.
   * Never calls `captureDirtyBaseline`, never raises an existing `pendingWakeRollback` floor,
   * and rolls back only its own cursor delta if steering is unavailable or rejected pre-acceptance.
   */
  const steerWorkingMember = Effect.fn("AgySwarm.steerWorkingMember")(function* (
    swarm: Board.StoredSwarm,
    target: Board.StoredMember,
    options?: { readonly skipSave?: boolean },
  ) {
    if (
      target.role === "coordinator" ||
      !Board.isLive(target) ||
      target.paused === true ||
      parked.has(target.threadId) ||
      spawningThreads.has(target.threadId) ||
      threads.trySteerActiveTurn === undefined ||
      maxAutoSteersPerRun <= 0
    ) {
      return false;
    }
    const wakePosts = Board.unreadWakePosts(swarm, target, rungSeq.get(target.threadId) ?? 0);
    const steerablePosts = wakePosts.filter((post) => isMidTurnSteerablePost(swarm, post, target));
    if (steerablePosts.length === 0) return false;
    const shell = yield* shellOf(target.threadId);
    if (
      shell === null ||
      shell.archivedAt !== null ||
      shell.deletedAt !== null ||
      shell.activeRunId === null ||
      shell.status !== "running"
    ) {
      return false;
    }
    if (isAntigravityOrchestratorSelection(shell.modelSelection.model)) {
      return false;
    }
    const runId = shell.activeRunId;
    const steersForRun = steersByRunId.get(runId) ?? 0;
    if (steersForRun >= maxAutoSteersPerRun) {
      return false;
    }
    const deliveredFloor = Math.max(
      target.lastReadSeq,
      target.lastDeliveredWakeSeq ?? 0,
      rungSeq.get(target.threadId) ?? 0,
    );
    const allUnread = Board.unreadVisiblePosts(swarm, target);
    const wakeSeqs = new Set(wakePosts.map((post) => post.seq));
    const ownedPrivate = new Set(
      target.channels.filter((channel) => channel !== Board.MAIN_CHANNEL),
    );
    const relevantUnread = allUnread.filter(
      (post) =>
        wakeSeqs.has(post.seq) || (post.seq > deliveredFloor && ownedPrivate.has(post.channel)),
    );
    const toDeliver = relevantUnread.length > 0 ? relevantUnread : wakePosts;
    const deliveredSeqs = new Set(toDeliver.map((post) => post.seq));
    const skippedMainCount = allUnread.filter(
      (post) => post.channel === Board.MAIN_CHANNEL && !deliveredSeqs.has(post.seq),
    ).length;
    const { shown, caughtUp } = packWakePosts(toDeliver, INLINE_FORMAT_OPTIONS);
    const latest = shown.at(-1);
    if (latest === undefined) return false;

    const previousRungSeq = rungSeq.get(target.threadId);
    const previousLastReadSeq = target.lastReadSeq;
    const previousLastDeliveredWakeSeq = target.lastDeliveredWakeSeq;
    const previousLastReadSeqByChannel = target.lastReadSeqByChannel
      ? { ...target.lastReadSeqByChannel }
      : undefined;
    const previousPendingRollback = target.pendingWakeRollback;

    rungSeq.set(
      target.threadId,
      Math.max(previousRungSeq ?? 0, caughtUp ? target.lastWakeSeq : latest.seq),
    );
    if (latest.seq > (target.lastDeliveredWakeSeq ?? 0)) {
      target.lastDeliveredWakeSeq = latest.seq;
    }
    if (skippedMainCount === 0) {
      if (latest.seq > target.lastReadSeq) {
        target.lastReadSeq = latest.seq;
      }
      if (target.lastReadSeqByChannel !== undefined) {
        for (const [channelName, seq] of Object.entries(target.lastReadSeqByChannel)) {
          if (seq <= target.lastReadSeq) delete target.lastReadSeqByChannel[channelName];
        }
        if (Object.keys(target.lastReadSeqByChannel).length === 0) {
          delete target.lastReadSeqByChannel;
        }
      }
    } else {
      const byChannel = (target.lastReadSeqByChannel ??= {});
      for (const post of shown) {
        if (post.channel === Board.MAIN_CHANNEL) continue;
        byChannel[post.channel] = Math.max(byChannel[post.channel] ?? target.lastReadSeq, post.seq);
      }
    }
    const steeredSeqs = shown.map((post) => post.seq);
    if (previousPendingRollback !== undefined && previousPendingRollback !== null) {
      const mergedSeqs = [...previousPendingRollback.wakeSeqs];
      for (const seq of steeredSeqs) {
        if (!mergedSeqs.includes(seq)) mergedSeqs.push(seq);
      }
      target.pendingWakeRollback = {
        ...previousPendingRollback,
        wakeSeqs: mergedSeqs,
      };
    } else {
      target.pendingWakeRollback = {
        lastReadSeq: previousLastReadSeq,
        ...(previousLastDeliveredWakeSeq === undefined
          ? {}
          : { lastDeliveredWakeSeq: previousLastDeliveredWakeSeq }),
        ...(previousLastReadSeqByChannel === undefined
          ? {}
          : { lastReadSeqByChannel: previousLastReadSeqByChannel }),
        ...(previousRungSeq === undefined ? {} : { rungSeq: previousRungSeq }),
        wakeSeqs: steeredSeqs,
      };
    }

    const heading =
      toDeliver.length === 1
        ? `[swarm steer] Mid-turn board update for you, ${target.name}:`
        : `[swarm steer] ${toDeliver.length} mid-turn board updates for you, ${target.name}` +
          (toDeliver.length > shown.length ? ` (first ${shown.length} below):` : ":");
    const catchUpLine = !caughtUp
      ? `More unread posts after #${latest.seq}: read_board{since:${latest.seq}}.`
      : skippedMainCount > 0
        ? `Delivered your mentions through #${latest.seq} (+${skippedMainCount} other #main post${skippedMainCount === 1 ? "" : "s"}; read_board if needed).`
        : `Caught up #${latest.seq} (no need to call read_board).`;
    const formattedPosts = shown
      .map((post) => Board.formatPost(post, INLINE_FORMAT_OPTIONS))
      .join("\n\n");
    const text = `${heading}\n${formattedPosts}\n\n${catchUpLine}`;

    const rollbackSteerState = () => {
      if (previousRungSeq === undefined) rungSeq.delete(target.threadId);
      else rungSeq.set(target.threadId, previousRungSeq);
      target.lastReadSeq = previousLastReadSeq;
      if (previousLastDeliveredWakeSeq === undefined) delete target.lastDeliveredWakeSeq;
      else target.lastDeliveredWakeSeq = previousLastDeliveredWakeSeq;
      if (previousLastReadSeqByChannel === undefined) delete target.lastReadSeqByChannel;
      else target.lastReadSeqByChannel = previousLastReadSeqByChannel;
      if (previousPendingRollback === undefined) delete target.pendingWakeRollback;
      else target.pendingWakeRollback = previousPendingRollback;
    };

    const wakeAttempt = target.wakeAttempt ?? 0;
    const steerKey =
      wakeAttempt > 0
        ? `${runId}:${latest.seq}:s${steersForRun + 1}:r${wakeAttempt}`
        : `${runId}:${latest.seq}:s${steersForRun + 1}`;
    const result = yield* threads
      .trySteerActiveTurn({
        projectId: ProjectId.make(swarm.projectId),
        commandId: CommandId.make(`agy-swarm:${swarm.id}:steer:${target.name}:${steerKey}`),
        messageId: MessageId.make(`agy-swarm:${swarm.id}:steer:${target.name}:${steerKey}`),
        threadId: ThreadId.make(target.threadId),
        text,
        attachments: [],
        ...agentSent(false),
      })
      .pipe(
        Effect.onInterrupt(() => Effect.sync(rollbackSteerState)),
        Effect.catchCause((cause) => {
          rollbackSteerState();
          return Effect.logWarning("agy swarm mid-turn steer failed", {
            member: target.name,
            cause,
          }).pipe(Effect.as({ steered: false, reason: "dispatch_rejected" } as const));
        }),
      );

    if (!result.steered) {
      rollbackSteerState();
      return false;
    }

    recordRunSteer(result.runId);
    if (options?.skipSave !== true) {
      yield* save(swarm);
    }
    return true;
  });

  const scheduleWorkerSteer = Effect.fnUntraced(function* (
    swarm: Board.StoredSwarm,
    target: Board.StoredMember,
  ) {
    if (
      target.role === "coordinator" ||
      !Board.isLive(target) ||
      target.paused === true ||
      parked.has(target.threadId) ||
      spawningThreads.has(target.threadId) ||
      threads.trySteerActiveTurn === undefined ||
      maxAutoSteersPerRun <= 0
    ) {
      return;
    }
    const nowMs = yield* Clock.currentTimeMillis;
    const existing = pendingWorkerSteers.get(target.threadId);
    const firstAtMs = existing?.firstAtMs ?? nowMs;
    if (existing !== undefined) {
      pendingWorkerSteers.delete(target.threadId);
      yield* Deferred.succeed(existing.cancel, void 0).pipe(Effect.ignore);
    }
    const remainingCap = Math.max(0, firstAtMs + workerSteerMaxMs - nowMs);
    const delayMs = Math.min(workerSteerDebounceMs, remainingCap);
    if (delayMs <= 0) {
      yield* steerWorkingMember(swarm, target, { skipSave: true });
      return;
    }
    const cancel = yield* Deferred.make<void>();
    const entryRef: { fiber?: Fiber.Fiber<void, never> } = {};
    const entry = {
      get fiber() {
        return entryRef.fiber!;
      },
      cancel,
      firstAtMs,
    };
    const delayedFiber = yield* withoutParentSpan(
      Effect.raceFirst(
        Effect.sleep(Duration.millis(delayMs)).pipe(Effect.as(true)),
        Deferred.await(cancel).pipe(Effect.as(false)),
      ).pipe(
        Effect.flatMap((shouldSteer) =>
          shouldSteer
            ? withSwarmLock(
                swarm.id,
                Effect.gen(function* () {
                  if (pendingWorkerSteers.get(target.threadId) !== entry) return;
                  pendingWorkerSteers.delete(target.threadId);
                  const liveTarget = Board.memberByThread(swarm, target.threadId);
                  if (liveTarget === undefined || !Board.isLive(liveTarget)) return;
                  yield* steerWorkingMember(swarm, liveTarget);
                }),
              )
            : Effect.void,
        ),
        Effect.ignoreCause,
      ),
    ).pipe(Effect.forkIn(serviceScope));
    entryRef.fiber = delayedFiber;
    pendingWorkerSteers.set(target.threadId, entry);
  });

  const isLiveOrSpawning = (swarm: Board.StoredSwarm, name: string): boolean => {
    const member = Board.memberByName(swarm, name);
    if (member !== undefined) return Board.isLive(member);
    return spawningNames.get(swarm.id)?.has(name) === true;
  };

  const syncWakeBatchesToSwarm = (swarm: Board.StoredSwarm) => {
    const batches = activeWakeBatchesBySwarm.get(swarm.id);
    if (batches === undefined || batches.length === 0) {
      delete swarm.activeWakeBatches;
      return;
    }
    swarm.activeWakeBatches = batches.map((batch) => ({
      members: [...batch.members],
      doneMembers: [...batch.doneMembers],
      createdAt: batch.createdAt,
      ...(batch.timeoutMs === undefined ? {} : { timeoutMs: batch.timeoutMs }),
    }));
  };

  const pruneWakeBatches = (
    swarm: Board.StoredSwarm,
    removeNames?: ReadonlySet<string>,
    nowMs?: number,
  ) => {
    const batches = activeWakeBatchesBySwarm.get(swarm.id);
    if (batches === undefined) return { completedAny: false, changed: false };
    let completedAny = false;
    let changed = false;
    const remaining: typeof batches = [];
    for (const batch of batches) {
      if (
        nowMs !== undefined &&
        Date.parse(batch.createdAt) + (batch.timeoutMs ?? batchWakeMaxMs) <= nowMs
      ) {
        completedAny = true;
        changed = true;
        continue;
      }
      for (const name of batch.members) {
        if (!isLiveOrSpawning(swarm, name) || removeNames?.has(name) === true) {
          batch.members.delete(name);
          batch.doneMembers.delete(name);
          changed = true;
        }
      }
      if (batch.members.size === 0) {
        completedAny = true;
        changed = true;
        continue;
      }
      const allDone = [...batch.members].every((name) => batch.doneMembers.has(name));
      if (allDone) {
        completedAny = true;
        changed = true;
      } else {
        remaining.push(batch);
      }
    }
    if (remaining.length === 0) activeWakeBatchesBySwarm.delete(swarm.id);
    else activeWakeBatchesBySwarm.set(swarm.id, remaining);
    if (changed) syncWakeBatchesToSwarm(swarm);
    return { completedAny, changed };
  };

  const recordBatchPost = (
    swarm: Board.StoredSwarm,
    post: Board.StoredPost,
    nowMs: number,
  ): {
    readonly holdForBatch: boolean;
    readonly completedBatch: boolean;
    readonly timeoutMs: number;
  } => {
    const batches = activeWakeBatchesBySwarm.get(swarm.id);
    if (batches === undefined || batches.length === 0) {
      return { holdForBatch: false, completedBatch: false, timeoutMs: batchWakeMaxMs };
    }
    const isDonePost = /\[done\]/iu.test(Board.stripCodeSpans(post.text));
    let memberInAnyBatch = false;
    let holdForBatch = false;
    let completedBatch = false;
    let holdTimeoutMs = batchWakeMaxMs;
    const remaining: typeof batches = [];
    for (const batch of batches) {
      if (Date.parse(batch.createdAt) + (batch.timeoutMs ?? batchWakeMaxMs) <= nowMs) {
        continue;
      }
      for (const name of batch.members) {
        if (!isLiveOrSpawning(swarm, name)) {
          batch.members.delete(name);
          batch.doneMembers.delete(name);
        }
      }
      if (batch.members.size === 0) continue;
      const belongs = batch.members.has(post.from);
      if (belongs) {
        memberInAnyBatch = true;
        if (isDonePost) batch.doneMembers.add(post.from);
      }
      const allDone = [...batch.members].every((name) => batch.doneMembers.has(name));
      if (allDone) {
        if (belongs) completedBatch = true;
      } else {
        if (belongs) {
          holdForBatch = true;
          if (batch.timeoutMs !== undefined) holdTimeoutMs = batch.timeoutMs;
        }
        remaining.push(batch);
      }
    }
    if (remaining.length === 0) activeWakeBatchesBySwarm.delete(swarm.id);
    else activeWakeBatchesBySwarm.set(swarm.id, remaining);
    syncWakeBatchesToSwarm(swarm);
    return {
      holdForBatch: memberInAnyBatch && holdForBatch && !completedBatch,
      completedBatch,
      timeoutMs: holdTimeoutMs,
    };
  };

  const hasOtherWorkingWorker = (swarm: Board.StoredSwarm, excludeThreadId?: string) =>
    memberStates(swarm).pipe(
      Effect.map((states) =>
        states.some(
          ({ member, state }) =>
            member.role !== "coordinator" &&
            Board.isLive(member) &&
            member.threadId !== excludeThreadId &&
            state === "working",
        ),
      ),
    );

  const scheduleCoordinatorWake = Effect.fnUntraced(function* (
    swarm: Board.StoredSwarm,
    coordinator: Board.StoredMember,
    window?: { readonly coalesceMs: number; readonly maxMs: number },
  ) {
    const effectiveCoalesceMs = window?.coalesceMs ?? wakeCoalesceMs;
    const effectiveMaxMs = window?.maxMs ?? wakeCoalesceMaxMs;
    const nowMs = yield* Clock.currentTimeMillis;
    const existing = pendingCoordinatorWakes.get(swarm.id);
    const firstAtMs = existing?.firstAtMs ?? nowMs;
    if (existing !== undefined) {
      pendingCoordinatorWakes.delete(swarm.id);
      yield* Deferred.succeed(existing.cancel, void 0).pipe(Effect.ignore);
    }
    const remainingCap = Math.max(0, firstAtMs + effectiveMaxMs - nowMs);
    const delayMs = Math.min(effectiveCoalesceMs, remainingCap);
    if (delayMs <= 0) {
      yield* ring(swarm, coordinator, { skipSave: true });
      return;
    }
    const cancel = yield* Deferred.make<void>();
    const entryRef: { fiber?: Fiber.Fiber<void, never> } = {};
    const entry = {
      get fiber() {
        return entryRef.fiber!;
      },
      cancel,
      firstAtMs,
    };
    const delayedFiber = yield* withoutParentSpan(
      Effect.raceFirst(
        Effect.sleep(Duration.millis(delayMs)).pipe(Effect.as(true)),
        Deferred.await(cancel).pipe(Effect.as(false)),
      ).pipe(
        Effect.flatMap((shouldWake) =>
          shouldWake
            ? withSwarmLock(
                swarm.id,
                Effect.gen(function* () {
                  if (pendingCoordinatorWakes.get(swarm.id) !== entry) return;
                  pendingCoordinatorWakes.delete(swarm.id);
                  const firedAtMs = yield* Clock.currentTimeMillis;
                  const { changed } = pruneWakeBatches(swarm, undefined, firedAtMs);
                  if (changed) yield* save(swarm);
                  const liveCoordinator = swarm.members.find(
                    (member) => member.role === "coordinator",
                  );
                  if (liveCoordinator !== undefined) {
                    yield* ring(swarm, liveCoordinator);
                  }
                }),
              )
            : Effect.void,
        ),
        Effect.ignoreCause,
      ),
    ).pipe(Effect.forkIn(serviceScope));
    entryRef.fiber = delayedFiber;
    pendingCoordinatorWakes.set(swarm.id, entry);
  });

  const saveAndDeliver = Effect.fn("AgySwarm.saveAndDeliver")(function* (
    swarm: Board.StoredSwarm,
    post: Board.StoredPost,
  ) {
    const nowMs = yield* Clock.currentTimeMillis;
    const targets = Board.wakeTargets(swarm, post);
    for (const target of targets) target.lastWakeSeq = post.seq;
    const {
      holdForBatch,
      completedBatch,
      timeoutMs: batchTimeoutMs,
    } = recordBatchPost(swarm, post, nowMs);
    const authorThreadId = Board.memberByName(swarm, post.from)?.threadId;
    if (authorThreadId !== undefined) {
      lastActivityAtByThread.set(authorThreadId, nowMs);
    }
    yield* Effect.gen(function* () {
      if (targets.some((target) => parked.has(target.threadId))) {
        yield* PubSub.publish(postsChanged, swarm.id);
      }
      let deliveredToCoordinator = false;
      for (const target of targets) {
        if (target.role === "coordinator") {
          deliveredToCoordinator = true;
          if (parked.has(target.threadId)) continue;
          if (isUrgentCoordinatorPost(post) || completedBatch) {
            yield* cancelPendingCoordinatorWake(swarm.id);
            yield* ring(swarm, target, { skipSave: true });
          } else if (holdForBatch && batchTimeoutMs > 0) {
            yield* scheduleCoordinatorWake(swarm, target, {
              coalesceMs: batchTimeoutMs,
              maxMs: batchTimeoutMs,
            });
          } else if (wakeCoalesceMs > 0 && (yield* hasOtherWorkingWorker(swarm, authorThreadId))) {
            yield* scheduleCoordinatorWake(swarm, target);
          } else {
            yield* cancelPendingCoordinatorWake(swarm.id);
            yield* ring(swarm, target, { skipSave: true });
          }
        } else {
          const rung = yield* ring(swarm, target, { skipSave: true });
          if (!rung && isMidTurnSteerablePost(swarm, post, target)) {
            yield* scheduleWorkerSteer(swarm, target);
          }
        }
      }
      if (completedBatch && !deliveredToCoordinator && pendingCoordinatorWakes.has(swarm.id)) {
        yield* cancelPendingCoordinatorWake(swarm.id);
        const coordinator = swarm.members.find((member) => member.role === "coordinator");
        if (coordinator !== undefined && !parked.has(coordinator.threadId)) {
          yield* ring(swarm, coordinator, { skipSave: true });
        }
      }
    }).pipe(Effect.ensuring(save(swarm, { postsChanged: true })));
  });

  const appendAndDeliver = Effect.fn("AgySwarm.appendAndDeliver")(function* (
    swarm: Board.StoredSwarm,
    input: Parameters<typeof Board.appendPost>[1],
  ) {
    const post = yield* appendOrRefuse(swarm, input);
    yield* saveAndDeliver(swarm, post);
    return post;
  });

  const launchMember = Effect.fn("AgySwarm.launchMember")(function* (
    swarm: Board.StoredSwarm,
    adder: Board.StoredMember,
    adderShell: OrchestrationV2ThreadShell,
    coordinatorShell: OrchestrationV2ThreadShell | null,
    spec: {
      readonly threadId: ThreadId;
      readonly name: string;
      readonly brief: string;
      readonly sharedBrief?: string | undefined;
      readonly workerPart?: string | undefined;
      readonly model: ModelSelection;
      readonly workspace: "inherit" | "worktree";
      readonly channels: ReadonlyArray<string>;
      readonly forkFrom: Board.StoredMember | undefined;
      readonly readOnly: boolean;
      readonly canManage: boolean;
      readonly supervisedBot?: boolean | undefined;
      readonly sharedDir?: string | null | undefined;
      readonly onThreadId?: ((threadId: ThreadId) => void) | undefined;
    },
  ) {
    // Members live under the thread that added them, rooted at the swarm coordinator.
    const swarmLineage = {
      parentThreadId: ThreadId.make(adder.threadId),
      rootThreadId:
        coordinatorShell?.lineage.rootThreadId ?? ThreadId.make(swarm.coordinatorThreadId),
    };
    const threadId = spec.threadId;
    spec.onThreadId?.(threadId);
    const commandId = CommandId.make(`agy-swarm:${swarm.id}:add:${spec.name}`);
    const title = `${swarm.title} · ${spec.name}`;
    const sharedDir =
      spec.sharedDir !== undefined
        ? spec.sharedDir
        : yield* fileSystem
            .makeDirectory(path.join(dir, swarm.id, "shared"), { recursive: true })
            .pipe(
              Effect.as(path.join(dir, swarm.id, "shared")),
              Effect.orElseSucceed(() => null),
            );
    const scratchPath = path.join(dir, swarm.id, "scratch", spec.name);
    const scratchDir = yield* fileSystem.makeDirectory(scratchPath, { recursive: true }).pipe(
      Effect.as(scratchPath),
      Effect.orElseSucceed(() => null),
    );
    const preamble = SWARM_WORKER_PREAMBLE({
      name: spec.name,
      swarmTitle: swarm.title,
      adder: adder.name,
      readOnly: spec.readOnly,
      canManage: spec.canManage,
      scratchDir,
      sharedDir,
      ...(spec.sharedBrief !== undefined ? { sharedBrief: spec.sharedBrief } : {}),
    });
    const text =
      spec.sharedBrief !== undefined
        ? spec.workerPart !== undefined
          ? `${preamble}\n\n## Your part\n${spec.workerPart}`
          : preamble
        : `${preamble}\n\n## Your brief\n${spec.brief}`;

    if (spec.forkFrom !== undefined) {
      yield* threads
        .dispatch({
          type: "thread.fork",
          commandId,
          sourceThreadId: ThreadId.make(spec.forkFrom.threadId),
          targetThreadId: threadId,
          sourcePoint: { type: "latest_stable" },
          title,
          swarmMember: true,
          createdBy: "system",
          creationSource: "server",
        })
        .pipe(
          Effect.mapError(
            (error) => new AgySwarmError({ reason: `Fork failed: ${error.message}` }),
          ),
        );

      const cleanupForkThread = threads
        .dispatch({
          type: "thread.stop",
          commandId: CommandId.make(`${commandId}:cleanup-stop`),
          threadId,
          reason: `Aborted swarm fork for ${spec.name}`,
        })
        .pipe(
          Effect.ignore,
          Effect.andThen(
            threads
              .dispatch({
                type: "thread.delete",
                commandId: CommandId.make(`${commandId}:cleanup-delete`),
                threadId,
              })
              .pipe(Effect.ignore),
          ),
        );
      // Antigravity enforces plan-mode read-only via ACP tool interceptors (`enforcePlanModeViaInterceptors`)
      // without flipping native ACP mode, preserving prompt-cache prefix identity with default-mode workers.
      const readOnlyPlanProviders = new Set(["antigravity", "claudeAgent", "codex"]);
      const supportsPlanReadOnly = spec.readOnly
        ? readOnlyPlanProviders.has(
            (yield* providers.getProviders.pipe(Effect.orElseSucceed(() => []))).find(
              (p) => p.instanceId === spec.model.instanceId,
            )?.driver ?? spec.model.instanceId,
          )
        : false;
      const forkRuntimeMode =
        spec.readOnly && !supportsPlanReadOnly
          ? ("approval-required" as const)
          : spec.supervisedBot === true
            ? ("approval-required" as const)
            : adderShell.runtimeMode;
      const forkInteractionMode =
        spec.readOnly && supportsPlanReadOnly ? ("plan" as const) : ("default" as const);
      yield* threads
        .dispatch({
          type: "thread.runtime-mode.set",
          commandId: CommandId.make(`${commandId}:runtime-mode`),
          threadId,
          runtimeMode: forkRuntimeMode,
        })
        .pipe(
          Effect.andThen(
            threads.dispatch({
              type: "thread.interaction-mode.set",
              commandId: CommandId.make(`${commandId}:interaction-mode`),
              threadId,
              interactionMode: forkInteractionMode,
            }),
          ),
          Effect.tapError(() => cleanupForkThread),
          Effect.mapError(
            (error) =>
              new AgySwarmError({
                reason: `Fork mode setup failed: ${error.message}`,
              }),
          ),
        );

      let forkWorktreePath: string | null = null;
      let forkBranch: string | null = null;
      let cleanupForkWorktree: Effect.Effect<void> = Effect.void;
      if (spec.workspace === "worktree") {
        const projectRoot = yield* projectRootOf(adderShell.projectId);
        if (projectRoot === null) {
          yield* cleanupForkThread;
          return yield* refuse("Project workspace root was not found for fork worktree.");
        }
        const newRefName = `swarm/${spec.name}-${threadId.slice(0, 8)}`;
        const created = yield* worktreeLock
          .withPermits(1)(
            gitWorkflow.createWorktree({
              cwd: projectRoot,
              refName: adderShell.branch ?? "HEAD",
              newRefName,
              path: null,
            }),
          )
          .pipe(
            Effect.tapError(() => cleanupForkThread),
            Effect.mapError(
              (error) =>
                new AgySwarmError({
                  reason: `Fork worktree failed: ${error.message}`,
                }),
            ),
          );
        forkWorktreePath = created.worktree.path;
        forkBranch = created.worktree.refName;
        cleanupForkWorktree = gitWorkflow
          .removeWorktree({ cwd: projectRoot, path: forkWorktreePath, force: true })
          .pipe(
            Effect.andThen(
              gitWorkflow.deleteLocalBranch({
                cwd: projectRoot,
                refName: forkBranch,
                force: true,
              }),
            ),
            Effect.ignore,
          );
        yield* threads
          .dispatch({
            type: "thread.metadata.update",
            commandId: CommandId.make(`${commandId}:worktree`),
            threadId,
            branch: forkBranch,
            worktreePath: forkWorktreePath,
          })
          .pipe(
            Effect.tapError(() => cleanupForkWorktree.pipe(Effect.andThen(cleanupForkThread))),
            Effect.mapError(
              (error) =>
                new AgySwarmError({
                  reason: `Fork worktree bind failed: ${error.message}`,
                }),
            ),
          );
      }

      yield* threads
        .sendToThread({
          projectId: adderShell.projectId,
          commandId: CommandId.make(`${commandId}:brief`),
          messageId: MessageId.make(`${commandId}:brief`),
          threadId,
          senderThreadId: ThreadId.make(adder.threadId),
          text,
          attachments: [],
          modelSelection: spec.model,
          mode: "queue",
          ...agentSent(true),
        })
        .pipe(
          Effect.tapError(() => cleanupForkWorktree.pipe(Effect.andThen(cleanupForkThread))),
          Effect.mapError(
            (error) => new AgySwarmError({ reason: `Brief failed: ${error.message}` }),
          ),
        );
      const forkedShell = forkWorktreePath === null ? yield* shellOf(threadId) : null;
      return {
        threadId,
        worktreePath: forkWorktreePath ?? forkedShell?.worktreePath ?? null,
        branch: forkBranch ?? forkedShell?.branch ?? null,
        scratchDir,
      };
    }

    const workspaceStrategy: ThreadLaunchService.ThreadLaunchWorkspaceStrategy =
      spec.workspace === "worktree"
        ? {
            type: "worktree",
            baseRef: adderShell.branch ?? "HEAD",
            branch: `swarm/${spec.name}-${threadId.slice(0, 8)}`,
            startFromOrigin: false,
          }
        : adderShell.worktreePath !== null
          ? {
              type: "existing_worktree",
              worktreePath: adderShell.worktreePath,
              ...(adderShell.branch === null ? {} : { branch: adderShell.branch }),
            }
          : { type: "root" };
    const readOnlyPlanProviders = new Set(["antigravity", "claudeAgent", "codex"]);
    const supportsPlanReadOnly = spec.readOnly
      ? readOnlyPlanProviders.has(
          (yield* providers.getProviders.pipe(Effect.orElseSucceed(() => []))).find(
            (p) => p.instanceId === spec.model.instanceId,
          )?.driver ?? spec.model.instanceId,
        )
      : false;
    const launchRuntimeMode =
      spec.readOnly && !supportsPlanReadOnly
        ? ("approval-required" as const)
        : spec.supervisedBot === true
          ? ("approval-required" as const)
          : adderShell.runtimeMode;
    const launchInteractionMode =
      spec.readOnly && supportsPlanReadOnly ? ("plan" as const) : ("default" as const);
    const launched = yield* launches
      .launch({
        commandId,
        threadId,
        projectId: adderShell.projectId,
        title,
        titleRenamed: true,
        swarmLineage,
        modelSelection: spec.model,
        runtimeMode: launchRuntimeMode,
        interactionMode: launchInteractionMode,
        ...(spec.workspace === "inherit" ? { skipSetup: true } : {}),
        ...(adderShell.linkOrigin != null ? { linkOrigin: adderShell.linkOrigin } : {}),
        workspaceStrategy,
        initialMessage: {
          messageId: MessageId.make(`${commandId}:brief`),
          senderThreadId: ThreadId.make(adder.threadId),
          text,
          attachments: [],
        },
        ...agentSent(true),
      })
      .pipe(
        Effect.mapError(
          (error) => new AgySwarmError({ reason: `Launch failed: ${error.message}` }),
        ),
      );
    const launchedThread = launched?.projection?.thread ?? (yield* shellOf(threadId));
    return {
      threadId,
      worktreePath: launchedThread?.worktreePath ?? null,
      branch: launchedThread?.branch ?? null,
      scratchDir,
    };
  });

  const status: AgySwarmShape["status"] = Effect.fn("AgySwarm.status")(function* (callerThreadId) {
    const { swarm } = yield* requireMember(callerThreadId);
    const states = yield* memberStates(swarm);
    const nowMs = yield* Clock.currentTimeMillis;
    const lines = states.map(({ member, shell, state, activity }) => {
      const last = Board.lastPostSeq(swarm, member.name);
      const model = liveModel(member, shell);
      const branch = member.branch ?? shell?.branch ?? null;
      const workspaceTag =
        member.workspace === "worktree"
          ? branch === null
            ? ", own worktree"
            : `, worktree:${branch}`
          : "";
      const roleTags = [
        member.role,
        ...(member.canManage ? ["manager"] : []),
        ...(member.readOnly ? ["read-only"] : []),
      ].join(", ");
      const ownsTag =
        member.owns && member.owns.length > 0 ? `; owns: ${member.owns.join(", ")}` : "";
      const telemetryTag = formatStatusTelemetry(
        member,
        isCompactionLooping(member.threadId, nowMs),
      );
      return `- ${member.name} (${roleTags}${model === null ? "" : `, ${model}`}${workspaceTag}): ${state}; last post ${last === null ? "none" : `#${last}`}; read up to #${member.lastReadSeq}${ownsTag}${telemetryTag}${activity === null ? "" : `; ${activity.replace(/\s+/gu, " ").slice(0, 100)}`}`;
    });
    const planNotes: string[] = [];
    if (swarm.plan?.mode) planNotes.push(`mode=${swarm.plan.mode}`);
    if (swarm.plan?.integrityMode) planNotes.push(`integrity=${swarm.plan.integrityMode}`);
    if (swarm.plan?.milestones && swarm.plan.milestones.length > 0) {
      const passed = swarm.plan.milestones.filter((m) => m.status === "passed").length;
      planNotes.push(`milestones=${passed}/${swarm.plan.milestones.length}`);
    }
    if (swarm.plan?.rounds && swarm.plan.rounds.length > 0) {
      planNotes.push(`rounds=${swarm.plan.rounds.length}`);
    }
    const kindLabel = swarm.kind === "swarm" ? "" : ` (${swarm.kind})`;
    const planLine = planNotes.length > 0 ? `\nPlan: ${planNotes.join(", ")}` : "";
    return `Swarm "${swarm.title}"${kindLabel}, board head #${Board.head(swarm)}${swarm.doneAt === null ? "" : ", done"}.${planLine}\n${lines.join("\n")}`;
  });

  const models: AgySwarmShape["models"] = Effect.fn("AgySwarm.models")(
    function* (callerThreadId, input) {
      const shell = yield* shellOf(callerThreadId);
      const all = yield* providers.getProviders;
      const includeAll = input?.all === true;
      const lines = all
        .filter((provider) => provider.enabled && provider.installed)
        .map((provider) => {
          const listed = provider.models
            .filter((model) => includeAll || model.isLegacy !== true)
            .map((model) => {
              const reasoning = findReasoningDescriptor(model);
              return reasoning === undefined
                ? model.slug
                : `${model.slug} [effort: ${reasoning.options.map((choice) => choice.id).join("|")}]`;
            });
          return `${provider.instanceId}: ${listed.join(", ")}`;
        });
      return (
        `Pass model as "<instance>/<model>", or just "<model>" for your own provider${shell === null ? "" : ` (${modelLabel(shell.modelSelection)})`}, with optional reasoningEffort.\n` +
        "Tip: use fast/light models for exploration or simple checks, and stronger models or higher effort for design, complex edits, and final reviews.\n" +
        lines.join("\n")
      );
    },
  );

  const add: AgySwarmShape["add"] = Effect.fn("AgySwarm.add")(function* (callerThreadId, input) {
    const rawSpecs: Array<
      AddWorkerSpec & {
        readonly sharedBrief?: string | undefined;
        readonly workerPart?: string | undefined;
      }
    > = [];
    if ("workers" in input && input.workers !== undefined) {
      if (input.workers.length < 1 || input.workers.length > MAX_ADD_BATCH) {
        return yield* refuse(`workers must contain between 1 and ${MAX_ADD_BATCH} entries.`);
      }
      const sharedBrief =
        typeof input.sharedBrief === "string" && input.sharedBrief.trim().length > 0
          ? input.sharedBrief
          : undefined;
      for (const worker of input.workers) {
        rawSpecs.push({
          ...worker,
          ...(sharedBrief !== undefined ? { sharedBrief, workerPart: worker.brief } : {}),
        });
      }
    } else {
      const count = input.n ?? 1;
      if (count < 1 || count > MAX_ADD_BATCH) {
        return yield* refuse(`n must be between 1 and ${MAX_ADD_BATCH}.`);
      }
      const names =
        count === 1 && input.tasks === undefined
          ? [input.name]
          : Array.from({ length: count }, (_, index) => `${input.name}-${index + 1}`);
      if (input.tasks !== undefined && input.tasks.length !== names.length) {
        return yield* refuse(
          `tasks has ${input.tasks.length} entries for ${names.length} workers.`,
        );
      }
      const isPool = names.length > 1 || input.tasks !== undefined;
      for (const [index, name] of names.entries()) {
        const task = input.tasks?.[index];
        rawSpecs.push({
          name,
          brief: task === undefined ? input.brief : `${input.brief}\n\nYour part: ${task}`,
          ...(isPool ? { sharedBrief: input.brief, workerPart: task } : {}),
          model: input.model,
          reasoningEffort: input.reasoningEffort,
          fork: input.fork,
          workspace: input.workspace,
          channels: input.channels,
          owns: input.owns,
          readOnly: input.readOnly,
          manager: input.manager,
          botId: input.botId,
          fallbackModels: input.fallbackModels,
          taskNodeIds: input.taskNodeIds,
        });
      }
    }

    const hasPlanInput =
      input.goal !== undefined ||
      input.planTasks !== undefined ||
      input.threads !== undefined ||
      input.mode !== undefined ||
      input.integrityMode !== undefined ||
      input.projectDir !== undefined ||
      input.artifacts !== undefined ||
      input.milestones !== undefined ||
      input.rounds !== undefined ||
      input.finalAudit !== undefined ||
      input.strategy !== undefined ||
      input.dag !== undefined;

    // Phase 1: validate and reserve worker names under the swarm lock, then release the lock
    // before performing parallel thread/worktree launches so board I/O stays responsive.
    const prepared = yield* withEnsuredSwarmLock(callerThreadId, ({ swarm, member: adder }) =>
      Effect.gen(function* () {
        consecutiveWaitTimeouts.delete(adder.threadId);
        if (adder.killedAt !== null) return yield* refuse("You were removed from this swarm.");
        if (
          (input.title !== undefined || input.kind !== undefined) &&
          adder.role !== "coordinator"
        ) {
          return yield* refuse("Only the coordinator names the swarm.");
        }
        if (hasPlanInput) {
          if (!Board.canManageSwarm(adder)) {
            return yield* refuse("Only the coordinator or a delegated manager sets the overview.");
          }
          if (input.goal === undefined && swarm.plan?.goal === undefined) {
            return yield* refuse("This action needs `goal` on the first plan call.");
          }
        }
        const adderShell = yield* shellOf(adder.threadId);
        if (adderShell === null) return yield* refuse("Your thread was not found.");
        const coordinatorShell =
          swarm.coordinatorThreadId === adder.threadId
            ? adderShell
            : yield* shellOf(swarm.coordinatorThreadId);

        let cachedProviders: Effect.Success<typeof providers.getProviders> | undefined;
        const getCachedProviders = () =>
          cachedProviders !== undefined
            ? Effect.succeed(cachedProviders)
            : providers.getProviders.pipe(
                Effect.tap((all) =>
                  Effect.sync(() => {
                    cachedProviders = all;
                  }),
                ),
              );

        let reserved = spawningNames.get(swarm.id);
        if (reserved === undefined) {
          reserved = new Set<string>();
          spawningNames.set(swarm.id, reserved);
        }
        const batchSeen = new Set<string>();
        const specs: Array<{
          readonly threadId: ThreadId;
          readonly name: string;
          readonly brief: string;
          readonly sharedBrief?: string | undefined;
          readonly workerPart?: string | undefined;
          readonly model: ModelSelection;
          readonly workspace: "inherit" | "worktree";
          readonly channels: ReadonlyArray<string>;
          readonly owns: ReadonlyArray<string>;
          readonly forkFrom: Board.StoredMember | undefined;
          readonly readOnly: boolean;
          readonly canManage: boolean;
          readonly reasoningEffort?: string | undefined;
          readonly botId?: BotId | undefined;
          readonly botName?: string | null | undefined;
          readonly botHandle?: string | null | undefined;
          readonly botBeePersonality?: BotBeePersonality | null | undefined;
          readonly supervisedBot?: boolean | undefined;
          readonly fallbackModels?: ReadonlyArray<AgyFallbackModelEntry> | undefined;
          readonly taskNodeIds?: ReadonlyArray<string> | undefined;
        }> = [];

        for (const raw of rawSpecs) {
          const problem = Board.validateNewName(swarm, raw.name);
          if (problem !== null) return yield* refuse(problem);
          if (batchSeen.has(raw.name)) {
            return yield* refuse(`Duplicate worker name "${raw.name}" in the same add request.`);
          }
          if (reserved.has(raw.name)) {
            return yield* refuse(`"${raw.name}" is already being added.`);
          }
          if (raw.manager === true && !Board.canManageSwarm(adder)) {
            return yield* refuse(
              "Only the coordinator or a delegated manager can grant manager privileges.",
            );
          }
          const workspace = raw.workspace ?? "inherit";
          const effectiveReadOnly = adder.readOnly === true || raw.readOnly === true;
          if (effectiveReadOnly && workspace === "worktree") {
            return yield* refuse(
              `Read-only worker "${raw.name}" does not need its own worktree; omit workspace or use "inherit".`,
            );
          }
          batchSeen.add(raw.name);

          const channels = [...new Set([Board.MAIN_CHANNEL, ...(raw.channels ?? [])])];
          for (const channel of channels) {
            if (
              !swarm.channels.some((candidate) => candidate.name === channel && !candidate.archived)
            ) {
              return yield* refuse(
                `Channel #${channel} does not exist. Create it with t3_swarm{action:"channel", op:"create"}.`,
              );
            }
          }
          const forkFrom = raw.fork === undefined ? undefined : Board.memberByName(swarm, raw.fork);
          if (raw.fork !== undefined && (forkFrom === undefined || forkFrom.killedAt !== null)) {
            return yield* refuse(`fork names no live member "${raw.fork}".`);
          }
          let recruitedBot:
            | {
                readonly id: BotId;
                readonly name: string;
                readonly handle: string;
                readonly bee: BotBeePersonality | null;
                readonly preferredModelSelection: ModelSelection | null;
                readonly fallbackModels?: ReadonlyArray<AgyFallbackModelEntry> | undefined;
                readonly supervised: boolean;
              }
            | undefined;
          if (raw.botId !== undefined) {
            if (Option.isNone(botServiceOpt)) {
              return yield* refuse("Bot service is unavailable; cannot recruit a persistent bot.");
            }
            const botRecord = yield* botServiceOpt.value.get({ id: raw.botId }).pipe(
              Effect.mapError(
                (error) =>
                  new AgySwarmError({
                    reason: `Failed to load bot "${raw.botId}": ${error.message}`,
                  }),
              ),
            );
            if (botRecord === null) {
              return yield* refuse(`Persistent bot "${raw.botId}" was not found.`);
            }
            if (botRecord.archivedAt !== null) {
              return yield* refuse(
                `Persistent bot "@${botRecord.handle}" is archived and cannot be recruited.`,
              );
            }
            if (
              adderShell.linkOrigin != null &&
              linkOriginIsFenced(adderShell.linkOrigin) &&
              !createdOverLink(botRecord, adderShell.linkOrigin)
            ) {
              return yield* refuse(
                `Linked thread cannot recruit "@${botRecord.handle}", a bot that link did not create.`,
              );
            }
            const botProfile = Option.isSome(botProfileOpt)
              ? yield* botProfileOpt.value
                  .getProfile(botRecord.id)
                  .pipe(Effect.orElseSucceed(() => null))
              : null;
            recruitedBot = {
              id: botRecord.id,
              name: botRecord.name,
              handle: botRecord.handle,
              bee: botRecord.bee ?? null,
              preferredModelSelection: botRecord.preferredModelSelection,
              ...(botProfile !== null && botProfile.fallbackModelChain.length > 0
                ? { fallbackModels: botProfile.fallbackModelChain }
                : {}),
              supervised:
                botProfile !== null &&
                (botProfile.autonomyPolicy.level === "supervised" ||
                  botProfile.autonomyPolicy.requireApprovalFor.includes("shell") ||
                  botProfile.autonomyPolicy.requireApprovalFor.includes("git_push")),
            };
          }

          const baseModelSelection =
            recruitedBot?.preferredModelSelection ?? adderShell.modelSelection;
          const model =
            raw.model === undefined && raw.reasoningEffort === undefined
              ? baseModelSelection
              : yield* resolveModel(
                  raw.model ?? baseModelSelection.model,
                  baseModelSelection,
                  raw.reasoningEffort,
                  yield* getCachedProviders(),
                );
          const effectiveFallbackModels = raw.fallbackModels ?? recruitedBot?.fallbackModels;
          const owns = (raw.owns ?? [])
            .map((entry) => entry.trim())
            .filter((entry) => entry.length > 0);

          specs.push({
            threadId: ThreadId.make(yield* randomUuidV4),
            name: raw.name,
            brief: raw.brief,
            ...(raw.sharedBrief !== undefined ? { sharedBrief: raw.sharedBrief } : {}),
            ...(raw.workerPart !== undefined ? { workerPart: raw.workerPart } : {}),
            model,
            workspace,
            channels,
            owns,
            forkFrom,
            readOnly: effectiveReadOnly,
            canManage: raw.manager === true,
            ...(raw.reasoningEffort !== undefined ? { reasoningEffort: raw.reasoningEffort } : {}),
            ...(recruitedBot !== undefined
              ? {
                  botId: recruitedBot.id,
                  botName: recruitedBot.name,
                  botHandle: recruitedBot.handle,
                  botBeePersonality: recruitedBot.bee,
                  supervisedBot: recruitedBot.supervised,
                }
              : {}),
            ...(effectiveFallbackModels !== undefined
              ? { fallbackModels: effectiveFallbackModels }
              : {}),
            ...(raw.taskNodeIds !== undefined ? { taskNodeIds: raw.taskNodeIds } : {}),
          });
        }

        if (input.title !== undefined) {
          swarm.title = input.title.trim().slice(0, 120) || swarm.title;
        }
        if (input.kind !== undefined) {
          swarm.kind = input.kind;
        }
        for (const spec of specs) reserved.add(spec.name);
        const effectiveWakePolicy: AgySwarmWakePolicy =
          input.wakePolicy ?? (specs.length > 1 ? "batch_done" : "each");
        const batchTimeoutMs =
          input.batchWakeTimeoutSec !== undefined
            ? Math.min(Math.max(input.batchWakeTimeoutSec, 10), 900) * 1_000
            : batchWakeMaxMs;
        if (effectiveWakePolicy === "batch_done" && specs.length > 0) {
          const batches = activeWakeBatchesBySwarm.get(swarm.id) ?? [];
          batches.push({
            members: new Set(specs.map((spec) => spec.name)),
            doneMembers: new Set(),
            createdAt: yield* nowIso,
            timeoutMs: batchTimeoutMs,
          });
          activeWakeBatchesBySwarm.set(swarm.id, batches);
          syncWakeBatchesToSwarm(swarm);
        }
        return { swarm, adder, adderShell, coordinatorShell, specs, cachedProviders };
      }),
    );

    const releaseReserved = Effect.sync(() => {
      const reserved = spawningNames.get(prepared.swarm.id);
      if (reserved === undefined) return;
      for (const spec of prepared.specs) reserved.delete(spec.name);
      if (reserved.size === 0) spawningNames.delete(prepared.swarm.id);
    });

    const sharedPath = path.join(dir, prepared.swarm.id, "shared");
    const batchSharedDir = yield* fileSystem.makeDirectory(sharedPath, { recursive: true }).pipe(
      Effect.as(sharedPath),
      Effect.orElseSucceed(() => null),
    );

    // Phase 2: launch all workers concurrently outside the swarm lock.
    // When adding >1 non-forked workers on the same (instanceId, model), stagger followers behind
    // their group leader's first turn update (or batchWarmupStaggerMs) so provider prompt caches warm first.
    // Skip stagger on Antigravity: unique per-conversation prompt metadata prevents cross-worker turn-0 cache sharing.
    const modelGroupCounts = new Map<string, number>();
    const skipWarmupProviders = new Set<string>();
    if (batchWarmupStaggerMs > 0) {
      const allProviders =
        prepared.cachedProviders ??
        (yield* providers.getProviders.pipe(Effect.orElseSucceed(() => [])));
      const driverByInstance = new Map(
        allProviders.map((provider) => [provider.instanceId, provider.driver] as const),
      );
      for (const spec of prepared.specs) {
        const driver = driverByInstance.get(spec.model.instanceId);
        if (
          driver === "antigravity" ||
          (driver === undefined && spec.model.instanceId === "antigravity")
        ) {
          skipWarmupProviders.add(spec.model.instanceId);
          continue;
        }
        if (spec.forkFrom !== undefined) continue;
        const key = `${spec.model.instanceId}\0${spec.model.model}`;
        modelGroupCounts.set(key, (modelGroupCounts.get(key) ?? 0) + 1);
      }
    }
    const leaderSignals = new Map<string, Deferred.Deferred<void>>();
    const wave1: Array<{
      readonly index: number;
      readonly spec: (typeof prepared.specs)[number];
      readonly signal?: Deferred.Deferred<void>;
    }> = [];
    const wave2: Array<{
      readonly index: number;
      readonly spec: (typeof prepared.specs)[number];
      readonly waitFor: Deferred.Deferred<void>;
    }> = [];
    for (const [index, spec] of prepared.specs.entries()) {
      const key = `${spec.model.instanceId}\0${spec.model.model}`;
      if (
        batchWarmupStaggerMs > 0 &&
        spec.forkFrom === undefined &&
        !skipWarmupProviders.has(spec.model.instanceId) &&
        (modelGroupCounts.get(key) ?? 0) > 1
      ) {
        const existingSignal = leaderSignals.get(key);
        if (existingSignal === undefined) {
          const signal = yield* Deferred.make<void>();
          leaderSignals.set(key, signal);
          wave1.push({ index, spec, signal });
        } else {
          wave2.push({ index, spec, waitFor: existingSignal });
        }
      } else {
        wave1.push({ index, spec });
      }
    }

    const leaderThreadIds = new Set<ThreadId>();
    const launchedMembers = new Map<
      ThreadId,
      {
        readonly member: Board.StoredMember;
        readonly spec: (typeof prepared.specs)[number];
      }
    >();
    const registerProvisional = (spec: (typeof prepared.specs)[number]) =>
      withSwarmLock(
        prepared.swarm.id,
        Effect.gen(function* () {
          const now = yield* nowIso;
          const member: Board.StoredMember = {
            name: spec.name,
            threadId: spec.threadId,
            role: "worker",
            addedBy: prepared.adder.name,
            instanceId: spec.model.instanceId,
            model: modelLabel(spec.model),
            workspace: spec.workspace,
            worktreePath: null,
            branch: null,
            owns: [...spec.owns],
            ...(spec.canManage ? { canManage: true } : {}),
            ...(spec.readOnly ? { readOnly: true } : {}),
            ...(spec.reasoningEffort !== undefined
              ? { reasoningEffort: spec.reasoningEffort }
              : {}),
            ...(spec.botId !== undefined ? { botId: spec.botId } : {}),
            ...(spec.botName !== undefined ? { botName: spec.botName } : {}),
            ...(spec.botHandle !== undefined ? { botHandle: spec.botHandle } : {}),
            ...(spec.botBeePersonality !== undefined
              ? { botBeePersonality: spec.botBeePersonality }
              : {}),
            ...(spec.fallbackModels !== undefined
              ? { fallbackModels: [...spec.fallbackModels] }
              : {}),
            scratchDir: null,
            channels: [...spec.channels],
            brief: spec.brief,
            createdAt: now,
            killedAt: null,
            lastReadSeq: Board.head(prepared.swarm),
            lastWakeSeq: Board.head(prepared.swarm),
            wakeOnAny: false,
          };
          prepared.swarm.members.push(member);
          byThread.set(spec.threadId, prepared.swarm.id);
          attachPendingSubscribers(spec.threadId, prepared.swarm.id);
          activeSwarmThreads.add(spec.threadId);
          spawningThreads.add(spec.threadId);
          const coordinator = prepared.swarm.members.find(
            (candidate) => candidate.role === "coordinator",
          );
          yield* recordSwarmBotThread({
            threadId: spec.threadId,
            coordinatorThreadId:
              coordinator !== undefined ? ThreadId.make(coordinator.threadId) : null,
            swarmId: prepared.swarm.id,
            memberName: spec.name,
            readOnly: spec.readOnly,
            createdAt: now,
            botId: spec.botId ?? null,
          });
          return member;
        }),
      );
    const rollbackProvisional = (threadId: ThreadId) =>
      withSwarmLock(
        prepared.swarm.id,
        Effect.gen(function* () {
          spawningThreads.delete(threadId);
          byThread.delete(threadId);
          activeSwarmThreads.delete(threadId);
          liveActivityByThread.delete(threadId);
          const index = prepared.swarm.members.findIndex((member) => member.threadId === threadId);
          if (index !== -1) prepared.swarm.members.splice(index, 1);
          yield* deleteSwarmBotThread(threadId);
        }),
      );
    const launchEntry = Effect.fn("AgySwarm.launchEntry")(function* (item: {
      readonly index: number;
      readonly spec: (typeof prepared.specs)[number];
      readonly signal?: Deferred.Deferred<void>;
      readonly waitFor?: Deferred.Deferred<void>;
    }) {
      if (item.waitFor !== undefined) {
        yield* Deferred.await(item.waitFor).pipe(
          Effect.timeoutOption(Duration.millis(batchWarmupStaggerMs)),
        );
      }
      // Register membership before launch so fast wave-1 workers and turn-0 domain events
      // immediately resolve to this swarm instead of creating an orphan swarm or dropping metrics.
      const provisionalMember = yield* registerProvisional(item.spec);
      let assignedThreadId: ThreadId | undefined;
      let launchedOk = false;
      const result = yield* launchMember(
        prepared.swarm,
        prepared.adder,
        prepared.adderShell,
        prepared.coordinatorShell,
        {
          ...item.spec,
          sharedDir: batchSharedDir,
          onThreadId: (tid) => {
            assignedThreadId = tid;
            if (item.signal !== undefined) {
              leaderThreadIds.add(tid);
              warmupSignalsByThread.set(tid, item.signal);
            }
          },
        },
      ).pipe(
        Effect.tap((launched) =>
          withSwarmLock(
            prepared.swarm.id,
            Effect.sync(() => {
              launchedOk = true;
              spawningThreads.delete(item.spec.threadId);
              provisionalMember.worktreePath = launched.worktreePath;
              provisionalMember.branch = launched.branch;
              provisionalMember.scratchDir = launched.scratchDir;
              launchedMembers.set(item.spec.threadId, {
                member: provisionalMember,
                spec: item.spec,
              });
            }),
          ),
        ),
        Effect.result,
        Effect.onInterrupt(() =>
          Effect.gen(function* () {
            if (!launchedOk) {
              yield* rollbackProvisional(item.spec.threadId);
            }
            if (item.signal === undefined) return;
            if (assignedThreadId !== undefined) warmupSignalsByThread.delete(assignedThreadId);
            yield* Deferred.succeed(item.signal, void 0).pipe(Effect.ignore);
          }),
        ),
      );
      if (result._tag === "Failure") {
        yield* rollbackProvisional(item.spec.threadId);
        if (item.signal !== undefined) {
          if (assignedThreadId !== undefined) warmupSignalsByThread.delete(assignedThreadId);
          yield* Deferred.succeed(item.signal, void 0);
        }
      }
      return { index: item.index, spec: item.spec, result };
    });

    const cleanupLeaderSignals = Effect.sync(() => {
      for (const tid of leaderThreadIds) {
        warmupSignalsByThread.delete(tid);
      }
    });
    const orderedOutcomes = yield* Effect.forEach([...wave1, ...wave2], launchEntry, {
      concurrency: SPAWN_CONCURRENCY,
    }).pipe(
      Effect.onInterrupt(() =>
        Effect.gen(function* () {
          for (const sig of leaderSignals.values()) {
            yield* Deferred.succeed(sig, void 0).pipe(Effect.ignore);
          }
          yield* withSwarmLock(
            prepared.swarm.id,
            Effect.gen(function* () {
              yield* releaseReserved;
              const { completedAny } = pruneWakeBatches(prepared.swarm);
              if (completedAny && pendingCoordinatorWakes.has(prepared.swarm.id)) {
                yield* cancelPendingCoordinatorWake(prepared.swarm.id);
                const coordinator = prepared.swarm.members.find(
                  (member) => member.role === "coordinator",
                );
                if (coordinator !== undefined && !parked.has(coordinator.threadId)) {
                  yield* ring(prepared.swarm, coordinator, { skipSave: true });
                }
              }
              if (launchedMembers.size === 0) return;
              for (const { member, spec } of launchedMembers.values()) {
                const now = yield* nowIso;
                const briefPost = yield* appendOrRefuse(prepared.swarm, {
                  from: prepared.adder.name,
                  text: `@${spec.name} ${spec.brief}`,
                  channel:
                    spec.channels.find((channel) => channel !== Board.MAIN_CHANNEL) ??
                    Board.MAIN_CHANNEL,
                  kind: "brief",
                  briefTarget: spec.name,
                  now,
                });
                member.lastReadSeq = Math.max(member.lastReadSeq, briefPost.seq);
                member.lastWakeSeq = Math.max(member.lastWakeSeq, briefPost.seq);
              }
              yield* save(prepared.swarm, { postsChanged: true });
            }),
          ).pipe(Effect.ignore);
        }),
      ),
      Effect.ensuring(cleanupLeaderSignals),
    );
    orderedOutcomes.sort((left, right) => left.index - right.index);
    const outcomes = orderedOutcomes.map(({ spec, result }) => ({ spec, result }));

    // Phase 3: commit succeeded workers and release reservations under the swarm lock.
    return yield* withSwarmLock(
      prepared.swarm.id,
      Effect.gen(function* () {
        yield* releaseReserved;
        const { swarm, adder } = prepared;
        const added: Array<{ readonly name: string; readonly model: string }> = [];
        const failed: Array<{ readonly name: string; readonly reason: string }> = [];
        const overlapWarnings: Array<string> = [];
        let firstError: AgySwarmError | undefined;

        for (const { spec, result } of outcomes) {
          if (result._tag === "Failure") {
            firstError ??= result.failure;
            failed.push({ name: spec.name, reason: result.failure.reason });
            continue;
          }
          const { threadId, worktreePath, branch, scratchDir } = result.success;
          const overlaps = Board.findOwnershipOverlaps(
            swarm.members.filter((candidate) => candidate.threadId !== threadId),
            {
              name: spec.name,
              workspace: spec.workspace,
              owns: spec.owns,
            },
          );
          for (const overlap of overlaps) {
            overlapWarnings.push(
              `@${spec.name} (${overlap.ownPath}) overlaps @${overlap.member} (${overlap.otherPath})`,
            );
          }
          const now = yield* nowIso;
          let member = Board.memberByThread(swarm, threadId);
          if (member === undefined) {
            member = {
              name: spec.name,
              threadId,
              role: "worker",
              addedBy: adder.name,
              instanceId: spec.model.instanceId,
              model: modelLabel(spec.model),
              workspace: spec.workspace,
              worktreePath,
              branch,
              owns: [...spec.owns],
              ...(spec.canManage ? { canManage: true } : {}),
              ...(spec.readOnly ? { readOnly: true } : {}),
              ...(spec.reasoningEffort !== undefined
                ? { reasoningEffort: spec.reasoningEffort }
                : {}),
              ...(spec.botId !== undefined ? { botId: spec.botId } : {}),
              ...(spec.botName !== undefined ? { botName: spec.botName } : {}),
              ...(spec.botHandle !== undefined ? { botHandle: spec.botHandle } : {}),
              ...(spec.botBeePersonality !== undefined
                ? { botBeePersonality: spec.botBeePersonality }
                : {}),
              ...(spec.fallbackModels !== undefined
                ? { fallbackModels: [...spec.fallbackModels] }
                : {}),
              scratchDir,
              channels: [...spec.channels],
              brief: spec.brief,
              createdAt: now,
              killedAt: null,
              lastReadSeq: Board.head(swarm),
              lastWakeSeq: Board.head(swarm),
              wakeOnAny: false,
            };
            swarm.members.push(member);
            byThread.set(threadId, swarm.id);
            attachPendingSubscribers(threadId, swarm.id);
          } else {
            member.worktreePath = worktreePath ?? member.worktreePath ?? null;
            member.branch = branch ?? member.branch ?? null;
            member.scratchDir = scratchDir;
          }
          spawningThreads.delete(threadId);
          const coordinatorMember = swarm.members.find(
            (candidate) => candidate.role === "coordinator",
          );
          yield* recordSwarmBotThread({
            threadId,
            coordinatorThreadId:
              coordinatorMember !== undefined ? ThreadId.make(coordinatorMember.threadId) : null,
            swarmId: swarm.id,
            memberName: spec.name,
            readOnly: spec.readOnly,
            createdAt: member.createdAt,
            botId: spec.botId ?? null,
          });
          const briefPost = yield* appendOrRefuse(swarm, {
            from: adder.name,
            text: `@${spec.name} ${spec.brief}`,
            channel:
              spec.channels.find((channel) => channel !== Board.MAIN_CHANNEL) ?? Board.MAIN_CHANNEL,
            kind: "brief",
            briefTarget: spec.name,
            now,
          });
          // The worker receives its brief as its initial thread message, so mark it read/woken.
          member.lastReadSeq = Math.max(member.lastReadSeq, briefPost.seq);
          member.lastWakeSeq = Math.max(member.lastWakeSeq, briefPost.seq);
          added.push({ name: spec.name, model: modelWithEffortLabel(spec.model) });
        }

        if (added.length === 0) {
          const { completedAny } = pruneWakeBatches(swarm);
          if (completedAny && pendingCoordinatorWakes.has(swarm.id)) {
            yield* cancelPendingCoordinatorWake(swarm.id);
            const coordinator = swarm.members.find((member) => member.role === "coordinator");
            if (coordinator !== undefined && !parked.has(coordinator.threadId)) {
              yield* ring(swarm, coordinator);
            }
          }
          return yield* firstError ?? new AgySwarmError({ reason: "Launch failed." });
        }
        if (hasPlanInput || swarm.pendingStrategy !== undefined) {
          const existing = swarm.plan;
          const goal =
            input.goal ??
            existing?.goal ??
            (input.strategy !== undefined || swarm.pendingStrategy !== undefined
              ? { title: swarm.title, line: swarm.title }
              : undefined);
          if (goal !== undefined) {
            const mode = input.mode ?? existing?.mode;
            const integrityMode = input.integrityMode ?? existing?.integrityMode;
            const projectDir = input.projectDir ?? existing?.projectDir;
            const artifacts = input.artifacts ?? existing?.artifacts;
            const milestones = input.milestones ?? existing?.milestones;
            const rounds = input.rounds ?? existing?.rounds;
            const finalAudit = input.finalAudit ?? existing?.finalAudit;
            const strategy = input.strategy ?? existing?.strategy ?? swarm.pendingStrategy;
            const dag =
              input.dag ??
              existing?.dag ??
              (strategy !== undefined
                ? createInitialStrategyDagSkeleton(strategy, goal.title)
                : undefined);
            const timeline = existing?.timeline;
            const executiveSummary = existing?.executiveSummary;
            swarm.plan = {
              goal,
              tasks: input.planTasks ?? existing?.tasks ?? {},
              threads: input.threads ?? existing?.threads ?? [],
              ...(mode === undefined ? {} : { mode }),
              ...(integrityMode === undefined ? {} : { integrityMode }),
              ...(projectDir === undefined ? {} : { projectDir }),
              ...(artifacts === undefined ? {} : { artifacts }),
              ...(milestones === undefined ? {} : { milestones }),
              ...(rounds === undefined ? {} : { rounds }),
              ...(finalAudit === undefined ? {} : { finalAudit }),
              ...(strategy === undefined ? {} : { strategy }),
              ...(dag === undefined ? {} : { dag }),
              ...(timeline === undefined ? {} : { timeline }),
              ...(executiveSummary === undefined ? {} : { executiveSummary }),
            };
            delete swarm.pendingStrategy;
          }
        }
        // Assign any referenced DAG taskNodeIds to newly added workers.
        if (swarm.plan?.dag !== undefined) {
          const wsMap = new Map(swarm.members.map((m) => [m.name, m.workspace] as const));
          const wtPathMap = new Map(
            swarm.members.map((m) => [m.name, m.worktreePath ?? null] as const),
          );
          let currentDag = swarm.plan.dag;
          const nowAssign = yield* nowIso;
          for (const { spec, result } of outcomes) {
            if (result._tag !== "Success" || !spec.taskNodeIds || spec.taskNodeIds.length === 0) {
              continue;
            }
            for (const nodeId of spec.taskNodeIds) {
              const mutated = applyDagMutation(
                currentDag,
                {
                  kind: "reassign",
                  nodeId,
                  owner: spec.name as AgySwarmMemberName,
                  ...(spec.botId !== undefined ? { botId: spec.botId } : {}),
                },
                wsMap,
                nowAssign,
                { memberWorktreePaths: wtPathMap },
              );
              if (mutated.ok) currentDag = mutated.dag;
            }
          }
          swarm.plan = { ...swarm.plan, dag: currentDag };
        }
        const { completedAny } = pruneWakeBatches(swarm);
        if (completedAny && pendingCoordinatorWakes.has(swarm.id)) {
          yield* cancelPendingCoordinatorWake(swarm.id);
          const coordinator = swarm.members.find((member) => member.role === "coordinator");
          if (coordinator !== undefined && !parked.has(coordinator.threadId)) {
            yield* ring(swarm, coordinator, { skipSave: true });
          }
        }
        yield* save(swarm, { postsChanged: true });

        const uniqueModels = [...new Set(added.map((entry) => entry.model))];
        const parts = [
          uniqueModels.length === 1
            ? `Added ${added.map((entry) => entry.name).join(", ")} (${uniqueModels[0]}). They start on their briefs now and report with @${adder.name}.`
            : `Added ${added.map((entry) => `${entry.name} (${entry.model})`).join(", ")}. They start on their briefs now and report with @${adder.name}.`,
        ];
        if (overlapWarnings.length > 0) {
          parts.push(
            `WARNING: ownership overlap on shared workspace: ${overlapWarnings.join("; ")}. Consider workspace:"worktree" or splitting owns.`,
          );
        }
        if (failed.length > 0) {
          parts.push(
            `Failed to launch: ${failed.map((entry) => `${entry.name} (${entry.reason})`).join("; ")}.`,
          );
        }
        return parts.join("\n");
      }),
    );
  });

  const kill: AgySwarmShape["kill"] = Effect.fn("AgySwarm.kill")(
    function* (callerThreadId, nameOrNames, input) {
      const requestedNames = (Array.isArray(nameOrNames) ? nameOrNames : [nameOrNames])
        .map((entry) => entry.trim())
        .filter((entry) => entry.length > 0);
      if (requestedNames.length === 0) {
        return yield* refuse("Pass `name` or a non-empty `names` list.");
      }

      // Phase 1: resolve targets, check permissions, and collect worktree metadata under lock.
      const prepared = yield* withExistingSwarmLock(callerThreadId, ({ swarm, member: caller }) =>
        Effect.gen(function* () {
          consecutiveWaitTimeouts.delete(caller.threadId);
          const targets: Array<Board.StoredMember> = [];
          const seenThreadIds = new Set<string>();
          for (const requested of requestedNames) {
            const matched = Board.membersNamed(swarm, requested).filter(Board.isLive);
            if (matched.length === 0) return yield* refuse(`No live member "${requested}".`);
            for (const target of matched) {
              if (target.role === "coordinator") {
                return yield* refuse("The coordinator cannot be killed.");
              }
              if (!Board.canManageSwarm(caller) && target.addedBy !== caller.name) {
                return yield* refuse(
                  `You may kill only helpers you added; ${target.name} was added by ${target.addedBy}.`,
                );
              }
              if (!seenThreadIds.has(target.threadId)) {
                seenThreadIds.add(target.threadId);
                targets.push(target);
              }
            }
          }

          const projectRoot = yield* projectRootOf(swarm.projectId);
          const coordinatorShell = yield* shellOf(swarm.coordinatorThreadId);
          const otherLiveWorktrees = new Set<string>();
          for (const other of swarm.members) {
            if (!Board.isLive(other) || seenThreadIds.has(other.threadId)) continue;
            const otherPath =
              other.worktreePath ?? (yield* shellOf(other.threadId))?.worktreePath ?? null;
            if (otherPath !== null) otherLiveWorktrees.add(otherPath);
          }

          const targetInfo = yield* Effect.forEach(
            targets,
            (target) =>
              shellOf(target.threadId).pipe(
                Effect.map((shell) => {
                  const candidatePath = target.worktreePath ?? shell?.worktreePath ?? null;
                  const sharedWithLive =
                    target.workspace === "worktree" &&
                    candidatePath !== null &&
                    otherLiveWorktrees.has(candidatePath);
                  const ownWorktreePath =
                    target.workspace === "worktree" &&
                    candidatePath !== null &&
                    candidatePath !== projectRoot &&
                    candidatePath !== coordinatorShell?.worktreePath &&
                    !sharedWithLive
                      ? candidatePath
                      : null;
                  const ownBranch =
                    ownWorktreePath === null ? null : (target.branch ?? shell?.branch ?? null);
                  return { target, shell, ownWorktreePath, ownBranch, sharedWithLive };
                }),
              ),
            { concurrency: 8 },
          );

          return { swarm, caller, projectRoot, coordinatorShell, targetInfo };
        }),
      );

      // Phase 2: check dirty worktrees and unmerged commits in parallel outside the swarm lock before stopping any target.
      if (input?.force !== true) {
        const worktreeTargets = prepared.targetInfo.filter((item) => item.ownWorktreePath !== null);
        const targetRepoCwd = prepared.coordinatorShell?.worktreePath ?? prepared.projectRoot;
        const targetBaseRef = prepared.coordinatorShell?.branch ?? "HEAD";
        const dirtyResults = yield* Effect.forEach(
          worktreeTargets,
          (item) =>
            Effect.all([
              gitWorkflow
                .localStatus({ cwd: item.ownWorktreePath! })
                .pipe(Effect.orElseSucceed(() => null)),
              item.ownBranch === null
                ? Effect.succeed(0)
                : countUnmergedCommits(
                    targetRepoCwd ?? item.ownWorktreePath!,
                    targetBaseRef,
                    item.ownBranch,
                    item.target.landedBranchSha,
                  ),
            ]).pipe(
              Effect.map(([localStatus, unmergedCommits]) => ({
                item,
                localStatus,
                unmergedCommits,
              })),
            ),
          { concurrency: 4 },
        );
        for (const { item, localStatus, unmergedCommits } of dirtyResults) {
          if (localStatus !== null && localStatus.isRepo && localStatus.hasWorkingTreeChanges) {
            const count = localStatus.workingTree.files.length;
            const detail = count > 0 ? `${count} uncommitted file(s)` : "uncommitted changes";
            return yield* refuse(
              `${item.target.name}'s worktree (${item.ownWorktreePath}) has ${detail}. Commit or merge its work first, or pass force:true to discard it.`,
            );
          }
          if (unmergedCommits > 0 && item.ownBranch !== null) {
            return yield* refuse(
              `${item.target.name}'s branch (${item.ownBranch}) has ${unmergedCommits} unmerged commit(s) ahead of ${targetBaseRef}. Land it first with t3_swarm{action:"land", name:"${item.target.name}"} or pass force:true to discard it.`,
            );
          }
        }
      }

      // Phase 3: stop threads, mark targets killed, and persist once under the swarm lock.
      const committed = yield* withSwarmLock(
        prepared.swarm.id,
        Effect.gen(function* () {
          const { swarm, caller } = prepared;
          const livePhase1Targets = prepared.targetInfo.filter(({ target }) =>
            Board.isLive(target),
          );
          if (livePhase1Targets.length === 0) {
            return yield* refuse(`No live member "${requestedNames[0]}".`);
          }
          // Recompute worktree sharing under lock so helpers spawned during Phase 2 are never orphaned.
          const liveTargetThreadIds = new Set(
            livePhase1Targets.map(({ target }) => target.threadId),
          );
          const freshOtherLiveWorktrees = new Set<string>();
          for (const other of swarm.members) {
            if (!Board.isLive(other) || liveTargetThreadIds.has(other.threadId)) continue;
            const otherPath =
              other.worktreePath ?? (yield* shellOf(other.threadId))?.worktreePath ?? null;
            if (otherPath !== null) freshOtherLiveWorktrees.add(otherPath);
          }
          const liveTargets = yield* Effect.forEach(
            livePhase1Targets,
            (phase1) =>
              shellOf(phase1.target.threadId).pipe(
                Effect.map((shell) => {
                  const candidatePath = phase1.target.worktreePath ?? shell?.worktreePath ?? null;
                  const sharedWithLive =
                    phase1.target.workspace === "worktree" &&
                    candidatePath !== null &&
                    freshOtherLiveWorktrees.has(candidatePath);
                  const canRemoveWorktree =
                    !sharedWithLive && (input?.force === true || phase1.ownWorktreePath !== null);
                  const ownWorktreePath =
                    phase1.target.workspace === "worktree" &&
                    candidatePath !== null &&
                    candidatePath !== prepared.projectRoot &&
                    candidatePath !== prepared.coordinatorShell?.worktreePath &&
                    canRemoveWorktree
                      ? candidatePath
                      : null;
                  const ownBranch =
                    ownWorktreePath === null
                      ? null
                      : (phase1.target.branch ?? shell?.branch ?? null);
                  return {
                    target: phase1.target,
                    shell,
                    ownWorktreePath,
                    ownBranch,
                    sharedWithLive,
                  };
                }),
              ),
            { concurrency: 8 },
          );
          yield* Effect.forEach(
            liveTargets,
            ({ target }) =>
              Effect.all([
                threads
                  .dispatch({
                    type: "thread.stop",
                    commandId: CommandId.make(`agy-swarm:${swarm.id}:kill:${target.name}`),
                    threadId: ThreadId.make(target.threadId),
                    reason: `Killed by ${caller.name} in swarm "${swarm.title}"`,
                  })
                  .pipe(
                    Effect.catchCause((cause) =>
                      Effect.logWarning("agy swarm kill stop failed", { cause }),
                    ),
                  ),
                launches.cancelPreparation === undefined
                  ? Effect.void
                  : launches
                      .cancelPreparation(ThreadId.make(target.threadId))
                      .pipe(Effect.ignoreCause),
              ]),
            { concurrency: 8 },
          );

          const killedAt = yield* nowIso;
          const killedAtMs = yield* Clock.currentTimeMillis;
          const retainedSharedWorktrees: Array<string> = [];
          for (const { target, shell, sharedWithLive } of liveTargets) {
            if (sharedWithLive) retainedSharedWorktrees.push(target.name);
            // A retired member keeps showing the model it last ran, not the one it was added with.
            if (shell !== null) {
              target.model = modelLabel(shell.modelSelection);
              target.instanceId = shell.modelSelection.instanceId;
            }
            target.killedAt = killedAt;
            yield* cancelPendingWorkerSteer(target.threadId);
            parked.delete(target.threadId);
            rungSeq.delete(target.threadId);
            consecutiveWaitTimeouts.delete(target.threadId);
            liveActivityByThread.delete(target.threadId);
            needsInputSinceByThread.delete(target.threadId);
            preparingSinceByThread.delete(target.threadId);
            lastActivityAtByThread.delete(target.threadId);
            compactionTimestampsByThread.delete(target.threadId);
            worktreeStatusByThread.delete(target.threadId);
            activeSwarmThreads.delete(target.threadId);
            liveSwarmWorkers.delete(target.threadId);
            spawningThreads.delete(target.threadId);
            if (target.role !== "coordinator") {
              emitSwarmWorkerReleased(config.stateDir, ThreadId.make(target.threadId));
            }
            yield* deleteSwarmBotThread(ThreadId.make(target.threadId));
            yield* releaseWarmupSignal(ThreadId.make(target.threadId));
            yield* appendOrRefuse(swarm, {
              from: caller.name,
              text: `killed ${target.name}`,
              channel: Board.MAIN_CHANNEL,
              kind: "system",
              now: killedAt,
            });
          }
          invalidateSwarmShells(swarm.id);

          const { completedAny } = pruneWakeBatches(swarm, undefined, killedAtMs);
          if (completedAny && pendingCoordinatorWakes.has(swarm.id)) {
            yield* cancelPendingCoordinatorWake(swarm.id);
            const coordinator = swarm.members.find((member) => member.role === "coordinator");
            if (coordinator !== undefined && !parked.has(coordinator.threadId)) {
              yield* ring(swarm, coordinator, { skipSave: true });
            }
          }
          yield* save(swarm, { postsChanged: true });
          return { liveTargets, retainedSharedWorktrees };
        }),
      );

      // Phase 4: remove worktrees and branches in parallel outside the swarm lock so board I/O never stalls.
      const uniqueWorktrees: Array<{
        readonly target: Board.StoredMember;
        readonly ownWorktreePath: string;
        readonly ownBranch: string | null;
      }> = [];
      const seenPaths = new Set<string>();
      for (const item of committed.liveTargets) {
        if (item.sharedWithLive || item.ownWorktreePath === null) continue;
        if (seenPaths.has(item.ownWorktreePath)) continue;
        seenPaths.add(item.ownWorktreePath);
        uniqueWorktrees.push({
          target: item.target,
          ownWorktreePath: item.ownWorktreePath,
          ownBranch: item.ownBranch,
        });
      }

      const removedWorktrees: Array<string> = [];
      const cleanupWarnings: Array<string> = [];
      if (uniqueWorktrees.length > 0) {
        yield* Effect.forEach(
          uniqueWorktrees,
          ({ target, ownWorktreePath, ownBranch }) =>
            Effect.gen(function* () {
              const repoCwd =
                prepared.projectRoot ??
                prepared.coordinatorShell?.worktreePath ??
                (yield* gitWorkflow
                  .repositoryRoot(ownWorktreePath)
                  .pipe(Effect.orElseSucceed(() => null)));
              if (repoCwd === null) return;
              const removed = yield* worktreeLock.withPermits(1)(
                gitWorkflow
                  .removeWorktree({ cwd: repoCwd, path: ownWorktreePath, force: true })
                  .pipe(
                    Effect.tap(() =>
                      ownBranch === null
                        ? Effect.void
                        : gitWorkflow
                            .deleteLocalBranch({ cwd: repoCwd, refName: ownBranch, force: true })
                            .pipe(Effect.ignore),
                    ),
                    Effect.as(true),
                    Effect.catchCause((cause) => {
                      cleanupWarnings.push(
                        `${target.name}: could not remove worktree ${ownWorktreePath}`,
                      );
                      return Effect.logWarning("agy swarm worktree removal failed", {
                        member: target.name,
                        worktreePath: ownWorktreePath,
                        cause,
                      }).pipe(Effect.as(false));
                    }),
                  ),
              );
              if (removed) {
                removedWorktrees.push(target.name);
              }
            }),
          { concurrency: 4 },
        );
      }

      const parts = [
        `Killed ${committed.liveTargets.map(({ target }) => target.name).join(", ")}. Their names cannot be reused.`,
      ];
      if (removedWorktrees.length > 0) {
        parts.push(`Removed worktree(s) for: ${removedWorktrees.join(", ")}.`);
      }
      if (committed.retainedSharedWorktrees.length > 0) {
        parts.push(
          `Kept shared worktree(s) still in use by live members for: ${committed.retainedSharedWorktrees.join(", ")}.`,
        );
      }
      if (cleanupWarnings.length > 0) {
        parts.push(`Cleanup warning: ${cleanupWarnings.join("; ")}.`);
      }
      return parts.join(" ");
    },
  );

  const ensureSwarmPlan = (swarm: Board.StoredSwarm): AgySwarmPlan => {
    if (swarm.plan !== null) return swarm.plan;
    const strategy = swarm.pendingStrategy;
    const plan: AgySwarmPlan = {
      goal: { title: swarm.title, line: swarm.title },
      tasks: {},
      threads: [],
      ...(strategy === undefined ? {} : { strategy }),
    };
    swarm.plan = plan;
    delete swarm.pendingStrategy;
    return plan;
  };

  const appendTimelineEvent = (swarm: Board.StoredSwarm, event: AgySwarmTimelineEvent): void => {
    const plan = ensureSwarmPlan(swarm);
    const existing = plan.timeline ?? [];
    const next = existing.length >= 200 ? [...existing.slice(-199), event] : [...existing, event];
    swarm.plan = { ...plan, timeline: next };
  };

  const refreshExecutiveSummary = (swarm: Board.StoredSwarm, now: string): void => {
    const plan = ensureSwarmPlan(swarm);
    const dag = plan.dag;
    const dagNodes = dag?.nodes ?? [];
    const failedNodes = dagNodes.filter((n) => n.status === "failed");
    const blockedNodes = dagNodes.filter((n) => n.status === "blocked");
    const donePost = [...swarm.posts]
      .reverse()
      .find(
        (p) => p.from === Board.COORDINATOR && p.kind === "post" && /^\s*\[done\]/iu.test(p.text),
      );
    const headlineSource = donePost
      ? donePost.text
          .replace(/^\s*\[done\]\s*/iu, "")
          .split(/\r?\n/u)[0]
          ?.trim()
      : undefined;
    const headline =
      headlineSource && headlineSource.length > 0
        ? headlineSource.slice(0, 240)
        : plan.goal.title || swarm.title;

    const verificationEvidence: string[] = [];
    const addUnique = (arr: string[], value: string | undefined, max = 10) => {
      const trimmed = value?.trim();
      if (!trimmed || arr.includes(trimmed) || arr.length >= max) return;
      arr.push(trimmed.slice(0, 240));
    };
    for (const node of dagNodes) {
      addUnique(verificationEvidence, node.verificationEvidence);
    }
    addUnique(verificationEvidence, plan.finalAudit?.summary);

    const keyDecisions: string[] = [];
    for (const ev of plan.timeline ?? []) {
      if (ev.kind === "decision" || ev.kind === "gate") {
        addUnique(keyDecisions, ev.summary ? `${ev.title}: ${ev.summary}` : ev.title);
      }
    }
    for (const ms of plan.milestones ?? []) {
      addUnique(keyDecisions, ms.summary ? `${ms.title}: ${ms.summary}` : undefined);
    }

    const openIssues: string[] = [];
    for (const node of [...failedNodes, ...blockedNodes]) {
      addUnique(
        openIssues,
        `${node.id} (${node.status})${node.blockedReason ? `: ${node.blockedReason}` : ""}`,
      );
    }
    for (const conflict of dag?.ownershipConflicts ?? []) {
      if (!conflict.resolvedByWorktree) {
        addUnique(
          openIssues,
          `Ownership conflict: ${conflict.pathA} vs ${conflict.pathB} (${conflict.owners.join(", ")})`,
        );
      }
    }
    for (const member of swarm.members) {
      if (Board.isLive(member) && member.lastFailureClass) {
        addUnique(openIssues, `@${member.name}: ${member.lastFailureClass}`);
      }
    }

    let status: AgySwarmExecutiveSummary["status"];
    if (swarm.doneAt !== null) {
      status =
        failedNodes.length > 0 && failedNodes.length === dagNodes.length
          ? "blocked"
          : openIssues.length > 0
            ? "partial"
            : "completed";
    } else {
      status = openIssues.length > 0 ? "blocked" : "in_progress";
    }

    const stats = swarm.landedStats ?? {
      filesChanged: 0,
      insertions: 0,
      deletions: 0,
      commitsLanded: 0,
    };
    const executiveSummary: AgySwarmExecutiveSummary = {
      status,
      headline,
      filesChanged: stats.filesChanged,
      insertions: stats.insertions,
      deletions: stats.deletions,
      commitsLanded: stats.commitsLanded,
      verificationEvidence,
      keyDecisions,
      openIssues,
      artifacts: [...(plan.artifacts ?? [])],
      generatedAt: now,
    };
    swarm.plan = { ...plan, executiveSummary };
  };

  const landCore = Effect.fn("AgySwarm.landCore")(function* (
    callerThreadId: ThreadId,
    input: LandInput,
    options?: { readonly failOnConflict?: boolean },
  ) {
    const requestedName = input.name.trim();
    if (requestedName.length === 0) {
      return yield* refuse("Pass a live worktree worker `name` to land.");
    }
    const strategy: AgySwarmLandStrategy = input.strategy ?? "merge";
    const failOnConflict = options?.failOnConflict ?? true;

    const prepared = yield* withExistingSwarmLock(callerThreadId, ({ swarm, member: caller }) =>
      Effect.gen(function* () {
        consecutiveWaitTimeouts.delete(caller.threadId);
        const target = Board.memberByName(swarm, requestedName);
        if (target === undefined || !Board.isLive(target)) {
          return yield* refuse(`No live member "${requestedName}".`);
        }
        if (target.role === "coordinator") {
          return yield* refuse("The coordinator's branch cannot be landed onto itself.");
        }
        if (caller.readOnly === true) {
          return yield* refuse("Read-only workers cannot land branches.");
        }
        if (!Board.canManageSwarm(caller) && target.addedBy !== caller.name) {
          return yield* refuse(
            `Only the coordinator, a delegated manager, or ${target.addedBy} may land ${target.name}.`,
          );
        }
        const [targetShell, coordinatorShell, projectRoot] = yield* Effect.all([
          shellOf(target.threadId),
          shellOf(swarm.coordinatorThreadId),
          projectRootOf(swarm.projectId),
        ]);
        const worktreePath = target.worktreePath ?? targetShell?.worktreePath ?? null;
        const branch = target.branch ?? targetShell?.branch ?? null;
        if (target.workspace !== "worktree" || worktreePath === null || branch === null) {
          return yield* refuse(`${target.name} does not have an isolated worktree branch to land.`);
        }
        const targetRepoCwd = coordinatorShell?.worktreePath ?? projectRoot;
        if (targetRepoCwd === null) {
          return yield* refuse("Could not resolve coordinator repository path to land into.");
        }
        const targetBaseRef = coordinatorShell?.branch ?? "HEAD";
        return { swarm, caller, target, worktreePath, branch, targetRepoCwd, targetBaseRef };
      }),
    );

    const workerStatus = yield* gitWorkflow
      .localStatus({ cwd: prepared.worktreePath })
      .pipe(Effect.orElseSucceed(() => null));
    if (workerStatus !== null && workerStatus.isRepo && workerStatus.hasWorkingTreeChanges) {
      const count = workerStatus.workingTree.files.length;
      const detail = count > 0 ? `${count} uncommitted file(s)` : "uncommitted changes";
      const msg = `${prepared.target.name}'s worktree (${prepared.worktreePath}) has ${detail}. Commit its changes before landing.`;
      if (failOnConflict) return yield* refuse(msg);
      return { landed: false, strategy, message: msg };
    }

    const landed = yield* withRepoLandLock(
      prepared.targetRepoCwd,
      Effect.gen(function* () {
        const repoStatus = yield* gitWorkflow
          .localStatus({ cwd: prepared.targetRepoCwd })
          .pipe(Effect.orElseSucceed(() => null));
        if (repoStatus !== null && repoStatus.isRepo && repoStatus.hasWorkingTreeChanges) {
          const count = repoStatus.workingTree.files.length;
          const detail = count > 0 ? `${count} uncommitted file(s)` : "uncommitted changes";
          const msg = `Target workspace (${prepared.targetRepoCwd}) has ${detail}. Commit or stash before landing ${prepared.target.name}.`;
          if (failOnConflict) return yield* refuse(msg);
          return { conflictFailure: { conflicts: [] as string[], message: msg } };
        }

        const unmergedCommits = yield* countUnmergedCommits(
          prepared.targetRepoCwd,
          prepared.targetBaseRef,
          prepared.branch,
          prepared.target.landedBranchSha,
        );
        if (unmergedCommits === 0) {
          return null;
        }

        const [beforeHeadRes, branchHeadRes] = yield* Effect.all([
          runGit(prepared.targetRepoCwd, ["rev-parse", "HEAD"]),
          runGit(prepared.targetRepoCwd, ["rev-parse", prepared.branch]),
        ]);
        const beforeHead = beforeHeadRes.exitCode === 0 ? beforeHeadRes.stdout.trim() : "";
        const branchHeadSha = branchHeadRes.exitCode === 0 ? branchHeadRes.stdout.trim() : "";

        const readConflicts = () =>
          runGit(prepared.targetRepoCwd, ["diff", "--name-only", "--diff-filter=U"]).pipe(
            Effect.map((res) =>
              res.stdout
                .split(/\r?\n/u)
                .map((line) => line.trim())
                .filter((line) => line.length > 0),
            ),
          );

        if (strategy === "merge") {
          const mergeRes = yield* runGit(prepared.targetRepoCwd, [
            "merge",
            "--no-edit",
            prepared.branch,
          ]);
          if (mergeRes.exitCode !== 0) {
            const conflicts = yield* readConflicts();
            yield* runGit(prepared.targetRepoCwd, ["merge", "--abort"]);
            const conflictDetail =
              conflicts.length > 0 ? ` Conflicting files: ${conflicts.join(", ")}.` : "";
            const msg =
              `Merge of ${prepared.target.name} (${prepared.branch}) failed and was aborted.${conflictDetail} ${mergeRes.stderr.trim()}`.trim();
            if (failOnConflict) return yield* refuse(msg);
            return { conflictFailure: { conflicts, message: msg } };
          }
        } else if (strategy === "squash") {
          const squashRes = yield* runGit(prepared.targetRepoCwd, [
            "merge",
            "--squash",
            prepared.branch,
          ]);
          if (squashRes.exitCode !== 0) {
            const conflicts = yield* readConflicts();
            yield* runGit(prepared.targetRepoCwd, ["reset", "--merge"]);
            const conflictDetail =
              conflicts.length > 0 ? ` Conflicting files: ${conflicts.join(", ")}.` : "";
            const msg =
              `Squash merge of ${prepared.target.name} (${prepared.branch}) failed and was reset.${conflictDetail} ${squashRes.stderr.trim()}`.trim();
            if (failOnConflict) return yield* refuse(msg);
            return { conflictFailure: { conflicts, message: msg } };
          }
          const commitRes = yield* runGit(prepared.targetRepoCwd, [
            "commit",
            "-m",
            `swarm: land ${prepared.target.name} (${prepared.branch})`,
          ]);
          if (commitRes.exitCode !== 0) {
            yield* runGit(prepared.targetRepoCwd, ["reset", "--merge"]);
            const msg = `Squash commit for ${prepared.target.name} failed and was reset: ${commitRes.stderr.trim() || commitRes.stdout.trim()}`;
            if (failOnConflict) return yield* refuse(msg);
            return { conflictFailure: { conflicts: [] as string[], message: msg } };
          }
        } else {
          const pickRes = yield* runGit(prepared.targetRepoCwd, [
            "cherry-pick",
            `HEAD..${prepared.branch}`,
          ]);
          if (pickRes.exitCode !== 0) {
            const conflicts = yield* readConflicts();
            yield* runGit(prepared.targetRepoCwd, ["cherry-pick", "--abort"]);
            const conflictDetail =
              conflicts.length > 0 ? ` Conflicting files: ${conflicts.join(", ")}.` : "";
            const msg =
              `Cherry-pick of ${prepared.target.name} (${prepared.branch}) failed and was aborted.${conflictDetail} ${pickRes.stderr.trim()}`.trim();
            if (failOnConflict) return yield* refuse(msg);
            return { conflictFailure: { conflicts, message: msg } };
          }
        }

        const [afterHeadRes, statRes, numstatRes] = yield* Effect.all([
          runGit(prepared.targetRepoCwd, ["rev-parse", "HEAD"]),
          beforeHead.length > 0
            ? runGit(prepared.targetRepoCwd, ["diff", "--stat", `${beforeHead}..HEAD`])
            : Effect.succeed({ stdout: "", stderr: "", exitCode: 0 }),
          beforeHead.length > 0
            ? runGit(prepared.targetRepoCwd, ["diff", "--numstat", `${beforeHead}..HEAD`])
            : Effect.succeed({ stdout: "", stderr: "", exitCode: 0 }),
        ]);
        const commitHash =
          afterHeadRes.exitCode === 0 && afterHeadRes.stdout.trim().length > 0
            ? afterHeadRes.stdout.trim()
            : undefined;
        const diffStat = statRes.stdout.trim();
        const parsedNumstat =
          numstatRes.exitCode === 0 ? parseNumstat(numstatRes.stdout).stat : null;
        yield* gitWorkflow.invalidateStatus(prepared.targetRepoCwd).pipe(Effect.ignore);
        worktreeStatusByThread.delete(prepared.target.threadId);
        return { diffStat, branchHeadSha, unmergedCommits, commitHash, parsedNumstat };
      }),
    );

    if (landed !== null && "conflictFailure" in landed) {
      return {
        landed: false,
        strategy,
        conflicts: landed.conflictFailure.conflicts,
        message: landed.conflictFailure.message,
      };
    }

    if (landed === null) {
      let extra = "";
      if (input.killAfter === true) {
        const killSummary = yield* kill(callerThreadId, prepared.target.name, { force: false });
        extra = ` ${killSummary}`;
      }
      return {
        landed: false,
        strategy,
        message: `${prepared.target.name} (${prepared.branch}) has no unmerged commits ahead of ${prepared.targetBaseRef}.${extra}`,
      };
    }

    yield* withSwarmLock(
      prepared.swarm.id,
      Effect.gen(function* () {
        const now = yield* nowIso;
        if (landed.branchHeadSha.length > 0) {
          prepared.target.landedBranchSha = landed.branchHeadSha;
        }
        const prevStats = prepared.swarm.landedStats ?? {
          filesChanged: 0,
          insertions: 0,
          deletions: 0,
          commitsLanded: 0,
        };
        prepared.swarm.landedStats = {
          filesChanged: prevStats.filesChanged + (landed.parsedNumstat?.filesChanged ?? 0),
          insertions: prevStats.insertions + (landed.parsedNumstat?.insertions ?? 0),
          deletions: prevStats.deletions + (landed.parsedNumstat?.deletions ?? 0),
          commitsLanded: prevStats.commitsLanded + landed.unmergedCommits,
        };
        appendTimelineEvent(prepared.swarm, {
          id: `land:${prepared.target.name}:${landed.commitHash?.slice(0, 8) ?? now}`,
          kind: "diff_landed",
          title: `Landed ${prepared.target.name} (${strategy})`,
          summary: `${landed.unmergedCommits} commit(s) from ${prepared.branch}${landed.commitHash ? ` @ ${landed.commitHash.slice(0, 8)}` : ""}`,
          member: prepared.target.name,
          at: now,
        });
        if (prepared.swarm.doneAt !== null || prepared.swarm.plan?.executiveSummary !== undefined) {
          refreshExecutiveSummary(prepared.swarm, now);
        }
        yield* appendOrRefuse(prepared.swarm, {
          from: prepared.caller.name,
          text: `landed ${prepared.target.name} (${prepared.branch}, ${strategy}): ${landed.unmergedCommits} commit(s)`,
          channel: Board.MAIN_CHANNEL,
          kind: "system",
          now,
        });
        yield* save(prepared.swarm, { postsChanged: true });
      }),
    );

    const summaryParts = [
      `Landed ${prepared.target.name} (${prepared.branch}) via ${strategy} (${landed.unmergedCommits} commit(s)).`,
    ];
    if (landed.diffStat.length > 0) {
      summaryParts.push(landed.diffStat);
    }
    if (input.killAfter === true) {
      const killSummary = yield* kill(callerThreadId, prepared.target.name, { force: false });
      summaryParts.push(killSummary);
    }
    return {
      landed: true,
      ...(landed.commitHash === undefined ? {} : { commitHash: landed.commitHash }),
      strategy,
      message: summaryParts.join("\n"),
    };
  });

  const land: AgySwarmShape["land"] = (callerThreadId, input) =>
    landCore(callerThreadId, input, { failOnConflict: true }).pipe(
      Effect.map((result) => result.message),
    );

  const landStructured: AgySwarmShape["landStructured"] = (callerThreadId, input) =>
    landCore(callerThreadId, input, { failOnConflict: false });

  const setModel: AgySwarmShape["setModel"] = (callerThreadId, input) =>
    withExistingSwarmLock(callerThreadId, ({ swarm, member: caller }) =>
      Effect.gen(function* () {
        consecutiveWaitTimeouts.delete(caller.threadId);
        const targetName = input.name ?? caller.name;
        const target = Board.memberByName(swarm, targetName);
        if (target === undefined || !Board.isLive(target))
          return yield* refuse(`No live member "${targetName}".`);
        if (target.role === "coordinator" && caller.role !== "coordinator") {
          return yield* refuse("Only the coordinator may switch its own model.");
        }
        if (
          !Board.canManageSwarm(caller) &&
          target.addedBy !== caller.name &&
          target.name !== caller.name
        ) {
          return yield* refuse(
            `Only the coordinator, a delegated manager, or ${target.addedBy} may switch ${targetName}'s model.`,
          );
        }
        const shell = yield* shellOf(target.threadId);
        if (shell === null) return yield* refuse(`${targetName}'s thread was not found.`);
        const model = yield* resolveModel(input.model, shell.modelSelection, input.reasoningEffort);
        const isWorking = shell.activeRunId !== null || BUSY_STATUSES.includes(shell.status);
        if (
          model.instanceId !== shell.providerInstanceId &&
          isWorking &&
          input.stopIfWorking !== true
        ) {
          return yield* refuse(
            `Cannot switch ${targetName} to provider "${model.instanceId}" while it is working. Wait until it is idle or pass stopIfWorking: true to stop it first.`,
          );
        }
        const nonce = yield* randomUuidV4;
        const commandId = CommandId.make(`agy-swarm:${swarm.id}:model:${targetName}:${nonce}`);
        if (isWorking && input.stopIfWorking === true) {
          yield* threads
            .dispatch({
              type: "thread.stop",
              commandId: CommandId.make(`${commandId}:stop`),
              threadId: shell.id,
              reason: `Stopping ${targetName} to switch model to ${modelWithEffortLabel(model)}`,
            })
            .pipe(Effect.ignore);
        }
        const type = modelSelectionCommandType(shell.providerInstanceId, model);
        yield* threads
          .dispatch({
            type,
            commandId,
            threadId: shell.id,
            modelSelection: model,
          })
          .pipe(
            Effect.mapError(
              (error) => new AgySwarmError({ reason: `Switch failed: ${error.message}` }),
            ),
          );
        const shouldResume =
          input.resume === true ||
          (input.resume !== false &&
            target.paused !== true &&
            STOPPED_STATUSES.includes(shell.status));
        if (shouldResume && target.paused === true) {
          delete target.paused;
        }
        if (shouldResume) {
          yield* threads
            .sendToThread({
              projectId: shell.projectId,
              commandId: CommandId.make(`${commandId}:resume`),
              messageId: MessageId.make(`${commandId}:resume`),
              threadId: shell.id,
              senderThreadId: ThreadId.make(caller.threadId),
              text: `[swarm] ${caller.name} switched you to ${modelWithEffortLabel(model)}. Continue your brief from where the board stands: read_board{since:${target.lastReadSeq}}.`,
              attachments: [],
              modelSelection: model,
              mode: "queue",
              ...agentSent(true),
            })
            .pipe(
              Effect.mapError(
                (error) =>
                  new AgySwarmError({ reason: `Resume after switch failed: ${error.message}` }),
              ),
            );
        }
        const now = yield* nowIso;
        target.model = modelLabel(model);
        target.instanceId = model.instanceId;
        if (input.reasoningEffort !== undefined) {
          target.reasoningEffort = input.reasoningEffort;
        }
        delete target.lastFailureClass;
        delete target.lastFailureResetAt;
        quotaAlertedThreads.delete(target.threadId);
        appendTimelineEvent(swarm, {
          id: `model:${targetName}:${nonce.slice(0, 8)}`,
          kind: "decision",
          title: `Switched model for ${targetName}`,
          summary: `${modelWithEffortLabel(model)}${shouldResume ? " (resumed)" : ""}`,
          member: targetName,
          at: now,
        });
        yield* appendOrRefuse(swarm, {
          from: caller.name,
          text: `switched ${targetName} to ${modelWithEffortLabel(model)}`,
          channel: Board.MAIN_CHANNEL,
          kind: "system",
          now,
        });
        yield* save(swarm, { postsChanged: true });
        return `${targetName} now runs on ${modelWithEffortLabel(model)}${shouldResume ? " (resumed)" : ""}.`;
      }),
    );

  const setTitle: AgySwarmShape["setTitle"] = (callerThreadId, title, kind) =>
    withEnsuredSwarmLock(callerThreadId, ({ swarm, member }) =>
      Effect.gen(function* () {
        if (member.role !== "coordinator")
          return yield* refuse("Only the coordinator names the swarm.");
        swarm.title = title.trim().slice(0, 120) || swarm.title;
        if (kind !== undefined) swarm.kind = kind;
        yield* save(swarm);
        return `Swarm titled "${swarm.title}".`;
      }),
    );

  const setPlan: AgySwarmShape["setPlan"] = (callerThreadId, input) =>
    withEnsuredSwarmLock(callerThreadId, ({ swarm, member }) =>
      Effect.gen(function* () {
        consecutiveWaitTimeouts.delete(member.threadId);
        if (member.killedAt !== null) return yield* refuse("You were removed from this swarm.");
        if (!Board.canManageSwarm(member)) {
          return yield* refuse("Only the coordinator or a delegated manager sets the overview.");
        }
        const existing = swarm.plan;
        const goal = input.goal ?? existing?.goal;
        if (goal === undefined) {
          return yield* refuse("This action needs `goal` on the first plan call.");
        }
        const mode = input.mode ?? existing?.mode;
        const integrityMode = input.integrityMode ?? existing?.integrityMode;
        const projectDir = input.projectDir ?? existing?.projectDir;
        const artifacts = input.artifacts ?? existing?.artifacts;
        const milestones = input.milestones ?? existing?.milestones;
        const rounds = input.rounds ?? existing?.rounds;
        const finalAudit = input.finalAudit ?? existing?.finalAudit;
        const strategy = input.strategy ?? existing?.strategy ?? swarm.pendingStrategy;
        const dag = input.dag ?? existing?.dag;
        const timeline = input.timeline ?? existing?.timeline;
        const executiveSummary = input.executiveSummary ?? existing?.executiveSummary;
        swarm.plan = {
          goal,
          tasks: input.tasks ?? existing?.tasks ?? {},
          threads: input.threads ?? existing?.threads ?? [],
          ...(mode === undefined ? {} : { mode }),
          ...(integrityMode === undefined ? {} : { integrityMode }),
          ...(projectDir === undefined ? {} : { projectDir }),
          ...(artifacts === undefined ? {} : { artifacts }),
          ...(milestones === undefined ? {} : { milestones }),
          ...(rounds === undefined ? {} : { rounds }),
          ...(finalAudit === undefined ? {} : { finalAudit }),
          ...(strategy === undefined ? {} : { strategy }),
          ...(dag === undefined ? {} : { dag }),
          ...(timeline === undefined ? {} : { timeline }),
          ...(executiveSummary === undefined ? {} : { executiveSummary }),
        };
        delete swarm.pendingStrategy;
        yield* save(swarm);
        return "Overview updated.";
      }),
    );

  const channel: AgySwarmShape["channel"] = (callerThreadId, input) =>
    withEnsuredSwarmLock(callerThreadId, ({ swarm, member: caller }) =>
      Effect.gen(function* () {
        consecutiveWaitTimeouts.delete(caller.threadId);
        if (caller.killedAt !== null) return yield* refuse("You were removed from this swarm.");
        if (input.op === "list") {
          return swarm.channels
            .map((item) => {
              const members = swarm.members.filter(
                (member) => member.channels.includes(item.name) && Board.isLive(member),
              );
              return `#${item.name}${item.archived ? " (archived)" : ""}${item.topic === "" ? "" : `: ${item.topic}`} [${members.map((member) => member.name).join(", ")}]`;
            })
            .join("\n");
        }
        const name = input.channel?.replace(/^#/u, "").trim();
        if (name === undefined || !/^[a-z][a-z0-9_-]{0,39}$/u.test(name)) {
          return yield* refuse("channel must be lowercase letters, digits, '-' and '_'.");
        }
        const existing = swarm.channels.find((item) => item.name === name);
        if (input.op === "create") {
          if (!Board.canManageSwarm(caller)) {
            return yield* refuse("Only the coordinator or a delegated manager creates channels.");
          }
          if (existing !== undefined) return yield* refuse(`#${name} already exists.`);
          swarm.channels.push({
            name,
            topic: input.topic ?? "",
            createdBy: caller.name,
            archived: false,
          });
          if (!caller.channels.includes(name)) caller.channels.push(name);
        } else {
          if (existing === undefined) return yield* refuse(`#${name} does not exist.`);
          if (name === Board.MAIN_CHANNEL) return yield* refuse("#main cannot be changed.");
          if (input.op === "archive") {
            if (!Board.canManageSwarm(caller)) {
              return yield* refuse(
                "Only the coordinator or a delegated manager archives channels.",
              );
            }
            existing.archived = true;
          } else {
            const who = input.name === undefined ? caller : Board.memberByName(swarm, input.name);
            if (who === undefined) return yield* refuse(`No member "${input.name}".`);
            if (who !== caller && !Board.canManageSwarm(caller)) {
              return yield* refuse(
                "Only the coordinator or a delegated manager moves other members between channels.",
              );
            }
            if (input.op === "join") {
              if (existing.archived) {
                return yield* refuse(`#${name} is archived and cannot be joined.`);
              }
              if (who.killedAt !== null) {
                return yield* refuse(`${who.name} was removed from this swarm.`);
              }
            }
            who.channels =
              input.op === "join"
                ? [...new Set([...who.channels, name])]
                : who.channels.filter((item) => item !== name);
          }
        }
        yield* save(swarm);
        return `#${name}: ${input.op} done.`;
      }),
    );

  const post: AgySwarmShape["post"] = (callerThreadId, input) =>
    withEnsuredSwarmLock(callerThreadId, ({ swarm, member }) =>
      Effect.gen(function* () {
        consecutiveWaitTimeouts.delete(member.threadId);
        if (member.killedAt !== null) return yield* refuse("You were removed from this swarm.");
        const wasDone = swarm.doneAt !== null;
        const now = yield* nowIso;
        const created = yield* appendOrRefuse(swarm, {
          from: member.name,
          text: input.text,
          channel: input.channel?.replace(/^#/u, ""),
          now,
        });
        if (!wasDone && swarm.doneAt !== null) {
          refreshExecutiveSummary(swarm, now);
        }
        const spillPath = yield* maybeSpillPost(swarm, created);
        yield* saveAndDeliver(swarm, created);
        if (!wasDone && swarm.doneAt !== null) {
          yield* emitSwarmCompleted(swarm);
          pruneCompletedSwarmState(swarm);
        }
        const hidden = Board.hiddenMentionedMembers(swarm, created);
        const notes = [
          ...(hidden.length === 0
            ? []
            : [
                `Note: ${hidden.map((name) => `@${name}`).join(", ")} not in #${created.channel} and was not woken.`,
              ]),
          ...(input.text.length <= LONG_POST_CHARS
            ? []
            : [
                `This post is ${input.text.length} characters and stays in every reader's context.${spillPath === undefined ? "" : ` Saved full text to ${spillPath}.`} Next time post a short summary: put long reports, logs and diffs in a file and post its path, and cite earlier posts by number instead of restating them.`,
              ]),
        ];
        return {
          seq: created.seq,
          mentions: created.mentions,
          ...(notes.length === 0 ? {} : { note: notes.join(" ") }),
        };
      }),
    );

  const read: AgySwarmShape["read"] = (callerThreadId, input) =>
    withExistingSwarmLock(callerThreadId, ({ swarm, member }) =>
      Effect.gen(function* () {
        const hasTargetedSeqs = input.seqs !== undefined && input.seqs.length > 0;
        const channel = input.channel?.replace(/^#/u, "");
        const isSpecificChannel = channel !== undefined && channel !== "*";
        const defaultSince = isSpecificChannel
          ? Board.effectiveReadSeqForChannel(member, channel)
          : member.lastReadSeq;
        const formatOptions = hasTargetedSeqs ? undefined : INLINE_FORMAT_OPTIONS;
        const page = Board.readPosts(swarm, member, {
          since: input.since ?? defaultSince,
          limit: Math.min(Math.max(input.limit ?? 100, 1), 300),
          channel,
          seqs: input.seqs,
          includeBriefs: input.includeBriefs,
          includeSystem: input.includeSystem,
        });
        const posts = Board.takePostsWithinChars(page, READ_MAX_CHARS, formatOptions);
        const last = posts.at(-1)?.seq;
        // Targeted `#seq` lookups, channel filters, and forward `since` scans leave unread posts behind.
        const readsEverything =
          !hasTargetedSeqs &&
          (channel === undefined || channel === "*") &&
          (input.since === undefined || input.since <= member.lastReadSeq);
        if (readsEverything && last !== undefined && last > member.lastReadSeq) {
          member.lastReadSeq = last;
          if (member.lastReadSeqByChannel !== undefined) {
            for (const [channelName, seq] of Object.entries(member.lastReadSeqByChannel)) {
              if (seq <= member.lastReadSeq) delete member.lastReadSeqByChannel[channelName];
            }
            if (Object.keys(member.lastReadSeqByChannel).length === 0) {
              delete member.lastReadSeqByChannel;
            }
          }
          yield* save(swarm);
        } else if (
          !hasTargetedSeqs &&
          isSpecificChannel &&
          (input.since === undefined || input.since <= defaultSince) &&
          last !== undefined &&
          last > defaultSince
        ) {
          const byChannel = (member.lastReadSeqByChannel ??= {});
          byChannel[channel] = last;
          yield* save(swarm);
        }
        const omittedSeqs =
          hasTargetedSeqs && posts.length < page.length
            ? page
                .slice(posts.length)
                .map((post) => `#${post.seq}`)
                .join(", ")
            : "";
        const more =
          omittedSeqs !== ""
            ? `\n\n(Truncated to fit size limit; omitted requested posts: ${omittedSeqs}. Fetch smaller batches or individual seqs with read_board{seqs:[...]}.)`
            : !hasTargetedSeqs && last !== undefined && posts.length < page.length
              ? `\n\n(More posts after #${last}, left out to keep this result small: read_board{since:${last}${channel === undefined ? "" : `, channel:"${channel}"`}})`
              : "";
        return {
          posts:
            posts.length === 0
              ? "(no new posts)"
              : posts.map((post) => Board.formatPost(post, formatOptions)).join("\n") + more,
          head: Board.head(swarm),
        };
      }),
    );

  const waitScoped = Effect.fn("AgySwarm.wait")(function* (
    callerThreadId: ThreadId,
    input: Parameters<AgySwarmShape["wait"]>[1],
  ) {
    const { swarm, member } = yield* requireMember(callerThreadId);
    const mentionsOnly = input.mentionsOnly ?? true;
    const since =
      input.since ??
      (mentionsOnly
        ? Math.max(
            member.lastReadSeq,
            member.lastDeliveredWakeSeq ?? 0,
            rungSeq.get(member.threadId) ?? 0,
          )
        : member.lastReadSeq);
    const timeout = Duration.seconds(
      Math.min(Math.max(input.timeoutSeconds ?? MAX_WAIT_SECONDS, 1), MAX_WAIT_SECONDS),
    );
    const relevant = () =>
      swarm.posts.filter(
        (candidate) =>
          candidate.seq > since &&
          candidate.from !== member.name &&
          (mentionsOnly
            ? Board.wakeTargets({ ...swarm, members: [member] }, candidate).length > 0
            : Board.visibleTo(member, candidate) && Board.isReadableByDefault(member, candidate)),
      );
    if (relevant().length === 0 && (consecutiveWaitTimeouts.get(member.threadId) ?? 0) >= 1) {
      return yield* refuse(
        "Already timed out waiting for board posts in this turn. End your turn now instead of looping swarm_wait; you sleep for free and wake automatically when mentioned.",
      );
    }
    const subscription = yield* PubSub.subscribe(postsChanged);
    yield* withSwarmLock(
      swarm.id,
      Effect.sync(() => {
        parked.set(member.threadId, (parked.get(member.threadId) ?? 0) + 1);
        liveActivityByThread.delete(member.threadId);
        if (!mentionsOnly) member.wakeOnAny = true;
      }).pipe(
        Effect.andThen(cancelPendingWorkerSteer(member.threadId)),
        Effect.andThen(notifySwarmChanged(swarm.id, "board")),
      ),
    );
    // Stay parked until lastReadSeq is recorded under the lock so saveAndDeliver cannot ring in the gap.
    const { posts, truncated, timedOut } = yield* Effect.gen(function* () {
      const found = yield* Effect.gen(function* () {
        while (relevant().length === 0 && Board.isLive(member)) {
          const next = yield* PubSub.take(subscription);
          if (next !== swarm.id) continue;
        }
        return relevant();
      }).pipe(Effect.timeoutOption(timeout));
      const all = found._tag === "Some" ? found.value : [];
      const matched = Board.takePostsWithinChars(all, READ_MAX_CHARS, INLINE_FORMAT_OPTIONS);
      yield* withSwarmLock(
        swarm.id,
        Effect.gen(function* () {
          const last = matched.at(-1)?.seq;
          const readsEverything = !mentionsOnly && since <= member.lastReadSeq;
          if (readsEverything && last !== undefined && last > member.lastReadSeq) {
            member.lastReadSeq = last;
            yield* save(swarm);
          } else if (last !== undefined) {
            const deliveredAdvanced = last > (member.lastDeliveredWakeSeq ?? 0);
            if (last > (rungSeq.get(member.threadId) ?? 0)) {
              rungSeq.set(member.threadId, last);
            }
            if (deliveredAdvanced) {
              member.lastDeliveredWakeSeq = last;
              yield* save(swarm);
            }
          }
        }),
      );
      return {
        posts: matched,
        truncated: matched.length < all.length,
        timedOut: found._tag === "None",
      };
    }).pipe(
      Effect.ensuring(
        withSwarmLock(
          swarm.id,
          Effect.sync(() => {
            const count = (parked.get(member.threadId) ?? 1) - 1;
            if (count <= 0) {
              parked.delete(member.threadId);
              member.wakeOnAny = false;
            } else {
              parked.set(member.threadId, count);
            }
          }).pipe(Effect.andThen(notifySwarmChanged(swarm.id, "board"))),
        ),
      ),
    );
    if (posts.length > 0 || !timedOut) {
      consecutiveWaitTimeouts.delete(member.threadId);
    } else {
      consecutiveWaitTimeouts.set(
        member.threadId,
        (consecutiveWaitTimeouts.get(member.threadId) ?? 0) + 1,
      );
    }
    const last = posts.at(-1)?.seq;
    const more =
      truncated && last !== undefined
        ? `\n\n(More posts after #${last}, left out to keep this result small: ${mentionsOnly ? `swarm_wait{since:${last}, timeout:1}` : `read_board{since:${last}}`})`
        : "";
    return {
      posts:
        posts.length > 0
          ? posts.map((post) => Board.formatPost(post, INLINE_FORMAT_OPTIONS)).join("\n") + more
          : timedOut
            ? "(nothing yet: timed out. Do NOT call swarm_wait again in a loop; end your turn now to sleep for free and wake automatically when mentioned.)"
            : "(nothing yet)",
      head: Board.head(swarm),
      timedOut,
    };
  });

  const wait: AgySwarmShape["wait"] = (callerThreadId, input) =>
    Effect.scoped(waitScoped(callerThreadId, input));

  const requireSwarmForThread = Effect.fn("AgySwarm.requireSwarmForThread")(function* (
    threadId: ThreadId,
  ): Effect.fn.Return<Board.StoredSwarm, AgySwarmError> {
    const swarmId = byThread.get(threadId);
    if (swarmId !== undefined && !swarms.has(swarmId)) {
      yield* ensureSwarmLoaded(swarmId);
    }
    const found = callerOf(threadId);
    if (found === undefined) return yield* refuse("This thread is in no swarm.");
    return found.swarm;
  });

  const userPost: AgySwarmShape["userPost"] = (threadId, input) =>
    Effect.suspend(() => {
      const swarmId = byThread.get(threadId);
      if (swarmId === undefined) return refuse("This thread is in no swarm.");
      return withSwarmLock(
        swarmId,
        Effect.gen(function* () {
          const swarm = yield* requireSwarmForThread(threadId);
          const created = yield* appendOrRefuse(swarm, {
            from: "user",
            text: input.text,
            channel: input.channel?.replace(/^#/u, "") || Board.MAIN_CHANNEL,
            now: yield* nowIso,
          });
          yield* maybeSpillPost(swarm, created);
          yield* saveAndDeliver(swarm, created);
          const hidden = Board.hiddenMentionedMembers(swarm, created);
          return {
            seq: created.seq,
            mentions: created.mentions,
            ...(hidden.length === 0
              ? {}
              : {
                  note: `Note: ${hidden.map((name) => `@${name}`).join(", ")} not in #${created.channel} and was not woken.`,
                }),
          };
        }),
      );
    });

  const userKill: AgySwarmShape["userKill"] = (threadId, input) =>
    requireSwarmForThread(threadId).pipe(
      Effect.flatMap((swarm) =>
        kill(ThreadId.make(swarm.coordinatorThreadId), input.name, { force: input.force }),
      ),
    );

  const userAdd: AgySwarmShape["userAdd"] = (threadId, input) =>
    requireSwarmForThread(threadId).pipe(
      Effect.flatMap((swarm) => add(ThreadId.make(swarm.coordinatorThreadId), input)),
    );

  const renameFromUi: AgySwarmShape["renameFromUi"] = Effect.fn("AgySwarm.renameFromUi")(
    function* (threadId, input) {
      const swarmId = byThread.get(threadId);
      if (swarmId === undefined) return yield* refuse("This thread is in no swarm.");
      return yield* withSwarmLock(
        swarmId,
        Effect.gen(function* () {
          const swarm = yield* requireSwarmForThread(threadId);
          const nextTitle = input.title.trim().slice(0, AGY_SWARM_TITLE_MAX_LENGTH);
          if (nextTitle.length === 0) {
            return yield* refuse("Swarm title cannot be empty.");
          }
          if (swarm.title !== nextTitle) {
            swarm.title = nextTitle;
            yield* save(swarm);
          }
          return { title: swarm.title };
        }),
      );
    },
  );

  const userRetry: AgySwarmShape["userRetry"] = (threadId, input) =>
    Effect.suspend(() => {
      const swarmId = byThread.get(threadId);
      if (swarmId === undefined) return refuse("This thread is in no swarm.");
      return withSwarmLock(
        swarmId,
        Effect.gen(function* () {
          const swarm = yield* requireSwarmForThread(threadId);
          const target = Board.memberByName(swarm, input.name);
          if (target === undefined || !Board.isLive(target)) {
            return yield* refuse(`No live member "${input.name}".`);
          }
          const shell = yield* shellOf(target.threadId);
          if (shell === null) return yield* refuse(`${target.name}'s thread was not found.`);
          if (shell.activeRunId !== null || BUSY_STATUSES.includes(shell.status)) {
            return yield* refuse(`${target.name} is already working.`);
          }
          const customNote = input.message?.trim();
          const prompt =
            customNote && customNote.length > 0
              ? `[swarm] User retried you: ${customNote}\nCheck the board with read_board{since:${target.lastReadSeq}} and continue.`
              : `[swarm] User retried you. Continue your work from where the board stands: read_board{since:${target.lastReadSeq}}.`;
          const commandId = CommandId.make(
            `agy-swarm:${swarm.id}:retry:${target.name}:${yield* randomUuidV4}`,
          );
          yield* threads
            .sendToThread({
              projectId: shell.projectId,
              commandId,
              messageId: MessageId.make(commandId),
              threadId: shell.id,
              text: prompt,
              attachments: [],
              mode: "queue",
              ...agentSent(false),
            })
            .pipe(
              Effect.mapError(
                (error) => new AgySwarmError({ reason: `Retry failed: ${error.message}` }),
              ),
            );
          swarm.doneAt = null;
          delete target.lastFailureClass;
          delete target.lastFailureResetAt;
          yield* appendOrRefuse(swarm, {
            from: "user",
            text: `retried ${target.name}`,
            channel: Board.MAIN_CHANNEL,
            kind: "system",
            now: yield* nowIso,
          });
          yield* save(swarm);
          return `Retried ${target.name}.`;
        }),
      );
    });

  const loadPosts: AgySwarmShape["loadPosts"] = (threadId, input) =>
    requireSwarmForThread(threadId).pipe(
      Effect.map((swarm) => {
        const limit = Math.min(
          Math.max(input.limit ?? LOAD_POSTS_DEFAULT_LIMIT, 1),
          LOAD_POSTS_MAX_LIMIT,
        );
        const { posts: slice, hasMore } = Board.postsBeforeSeq(swarm.posts, input.beforeSeq, limit);
        return {
          posts: slice.map((post) => ({
            seq: post.seq,
            from: post.from,
            text: post.text,
            mentions: [...post.mentions],
            channel: post.channel,
            kind: post.kind,
            createdAt: post.createdAt,
            ...(post.spillPath === undefined ? {} : { spillPath: post.spillPath }),
          })),
          hasMore,
        };
      }),
    );

  const pause: AgySwarmShape["pause"] = Effect.fn("AgySwarm.pause")(
    function* (callerThreadId, input) {
      return yield* withExistingSwarmLock(callerThreadId, ({ swarm, member: caller }) =>
        Effect.gen(function* () {
          if (!Board.canManageSwarm(caller) && caller.name !== input.name) {
            return yield* refuse("Only the coordinator or a delegated manager may pause workers.");
          }
          const targets =
            input.name !== undefined
              ? (() => {
                  const found = Board.memberByName(swarm, input.name);
                  return found !== undefined && Board.isLive(found) ? [found] : [];
                })()
              : swarm.members.filter((m) => m.role !== "coordinator" && Board.isLive(m));
          if (targets.length === 0) {
            return yield* refuse(
              input.name !== undefined
                ? `No live member "${input.name}".`
                : "No live workers to pause.",
            );
          }
          const reason = input.reason?.trim();
          const nonce = yield* randomUuidV4;
          yield* Effect.forEach(
            targets,
            (target) =>
              threads
                .dispatch({
                  type: "thread.stop",
                  commandId: CommandId.make(`agy-swarm:${swarm.id}:pause:${target.name}:${nonce}`),
                  threadId: ThreadId.make(target.threadId),
                  reason: reason ? `Paused in swarm: ${reason}` : `Paused by ${caller.name}`,
                })
                .pipe(Effect.ignore),
            { concurrency: 8 },
          );
          const now = yield* nowIso;
          for (const target of targets) {
            target.paused = true;
            yield* cancelPendingWorkerSteer(target.threadId);
          }
          const names = targets.map((t) => t.name).join(", ");
          const suffix = reason ? `: ${reason}` : "";
          appendTimelineEvent(swarm, {
            id: `pause:${nonce.slice(0, 8)}`,
            kind: "decision",
            title: `Paused ${names}`,
            ...(reason ? { summary: reason } : {}),
            ...(targets.length === 1 ? { member: targets[0]!.name } : {}),
            at: now,
          });
          yield* appendOrRefuse(swarm, {
            from: caller.name,
            text: `paused ${names}${suffix}`,
            channel: Board.MAIN_CHANNEL,
            kind: "system",
            now,
          });
          yield* save(swarm, { postsChanged: true });
          return `Paused ${names}${suffix}.`;
        }),
      );
    },
  );

  const resume: AgySwarmShape["resume"] = Effect.fn("AgySwarm.resume")(
    function* (callerThreadId, input) {
      return yield* withExistingSwarmLock(callerThreadId, ({ swarm, member: caller }) =>
        Effect.gen(function* () {
          if (!Board.canManageSwarm(caller) && caller.name !== input.name) {
            return yield* refuse("Only the coordinator or a delegated manager may resume workers.");
          }
          const targets =
            input.name !== undefined
              ? (() => {
                  const found = Board.memberByName(swarm, input.name);
                  return found !== undefined && Board.isLive(found) ? [found] : [];
                })()
              : swarm.members.filter(
                  (m) => m.role !== "coordinator" && Board.isLive(m) && m.paused === true,
                );
          if (targets.length === 0) {
            return yield* refuse(
              input.name !== undefined
                ? `No live member "${input.name}".`
                : "No paused live workers to resume.",
            );
          }
          const now = yield* nowIso;
          const nonce = yield* randomUuidV4;
          for (const target of targets) {
            delete target.paused;
            delete target.lastFailureClass;
            delete target.lastFailureResetAt;
            quotaAlertedThreads.delete(target.threadId);
          }
          swarm.doneAt = null;
          const names = targets.map((t) => t.name).join(", ");
          appendTimelineEvent(swarm, {
            id: `resume:${nonce.slice(0, 8)}`,
            kind: "recovery",
            title: `Resumed ${names}`,
            ...(input.message?.trim() ? { summary: input.message.trim().slice(0, 180) } : {}),
            ...(targets.length === 1 ? { member: targets[0]!.name } : {}),
            at: now,
          });
          const customMessage = input.message?.trim();
          if (customMessage && customMessage.length > 0) {
            const mentionsText = targets.map((t) => `@${t.name}`).join(" ");
            const post = yield* appendOrRefuse(swarm, {
              from: caller.name,
              text: `${mentionsText} ${customMessage}`,
              channel: Board.MAIN_CHANNEL,
              kind: "post",
              now,
            });
            yield* saveAndDeliver(swarm, post);
          } else {
            yield* appendOrRefuse(swarm, {
              from: caller.name,
              text: `resumed ${names}`,
              channel: Board.MAIN_CHANNEL,
              kind: "system",
              now,
            });
            yield* save(swarm, { postsChanged: true });
            for (const target of targets) {
              yield* wakeResumedMember(swarm, caller, target, nonce);
            }
          }
          return `Resumed ${names}.`;
        }),
      );
    },
  );

  const wakeResumedMember = Effect.fn("AgySwarm.wakeResumedMember")(function* (
    swarm: Board.StoredSwarm,
    caller: Board.StoredMember,
    target: Board.StoredMember,
    nonce: string,
  ) {
    const rung = yield* ring(swarm, target);
    if (rung) return true;
    const shell = yield* shellOf(target.threadId);
    if (
      shell === null ||
      shell.archivedAt !== null ||
      shell.deletedAt !== null ||
      shell.activeRunId !== null ||
      BUSY_STATUSES.includes(shell.status)
    ) {
      return false;
    }
    if (
      target.role !== "coordinator" &&
      (target.readOnly === true || (target.owns?.length ?? 0) > 0)
    ) {
      yield* captureDirtyBaseline(swarm, target).pipe(Effect.ignoreCause);
    }
    yield* threads
      .sendToThread({
        projectId: shell.projectId,
        commandId: CommandId.make(`agy-swarm:${swarm.id}:resume:${target.name}:${nonce}`),
        messageId: MessageId.make(`agy-swarm:${swarm.id}:resume:${target.name}:${nonce}`),
        threadId: shell.id,
        senderThreadId: ThreadId.make(caller.threadId),
        text: `[swarm] ${caller.name} resumed you. Continue your brief from where the board stands (read_board{since:${target.lastReadSeq}} if needed).`,
        attachments: [],
        mode: "queue",
        ...agentSent(caller.role === "coordinator"),
      })
      .pipe(Effect.ignore);
    return true;
  });

  const redirect: AgySwarmShape["redirect"] = Effect.fn("AgySwarm.redirect")(
    function* (callerThreadId, input) {
      const instruction = input.instruction.trim();
      if (instruction.length === 0) {
        return yield* refuse("Redirect requires a non-empty `instruction`.");
      }
      return yield* withExistingSwarmLock(callerThreadId, ({ swarm, member: caller }) =>
        Effect.gen(function* () {
          if (!Board.canManageSwarm(caller)) {
            return yield* refuse(
              "Only the coordinator or a delegated manager may redirect workers.",
            );
          }
          const target = Board.memberByName(swarm, input.name);
          if (target === undefined || !Board.isLive(target)) {
            return yield* refuse(`No live member "${input.name}".`);
          }
          const shell = yield* shellOf(target.threadId);
          if (shell === null) return yield* refuse(`${target.name}'s thread was not found.`);
          yield* cancelPendingWorkerSteer(target.threadId);
          const wasWorking = shell.activeRunId !== null || BUSY_STATUSES.includes(shell.status);
          const nonce = yield* randomUuidV4;
          delete target.paused;
          delete target.lastFailureClass;
          delete target.lastFailureResetAt;
          swarm.doneAt = null;
          const now = yield* nowIso;
          const targetChannel =
            input.channel?.replace(/^#/u, "") ??
            target.channels.find((c) => c !== Board.MAIN_CHANNEL) ??
            Board.MAIN_CHANNEL;
          const created = yield* appendOrRefuse(swarm, {
            from: caller.name,
            text: `@${target.name} [redirect] ${instruction}`,
            channel: targetChannel,
            kind: "post",
            now,
          });
          appendTimelineEvent(swarm, {
            id: `redirect:${target.name}:${nonce.slice(0, 8)}`,
            kind: "decision",
            title: `Redirected @${target.name}`,
            summary: instruction.slice(0, 180),
            member: target.name,
            at: now,
          });
          if (wasWorking) {
            let steeredSoftly = false;
            if (
              input.hard !== true &&
              threads.trySteerActiveTurn !== undefined &&
              shell.status === "running" &&
              shell.activeRunId !== null &&
              !parked.has(target.threadId) &&
              !isAntigravityOrchestratorSelection(shell.modelSelection.model)
            ) {
              const steerResult = yield* threads
                .trySteerActiveTurn({
                  projectId: shell.projectId,
                  commandId: CommandId.make(
                    `agy-swarm:${swarm.id}:redirect-steer:${target.name}:${nonce}`,
                  ),
                  messageId: MessageId.make(
                    `agy-swarm:${swarm.id}:redirect-steer:${target.name}:${nonce}`,
                  ),
                  threadId: shell.id,
                  senderThreadId: ThreadId.make(caller.threadId),
                  text: `[swarm steer] ${caller.name} redirected you (#${created.seq}): ${instruction}`,
                  attachments: [],
                  ...agentSent(caller.role === "coordinator"),
                })
                .pipe(
                  Effect.orElseSucceed(
                    () => ({ steered: false, reason: "dispatch_rejected" }) as const,
                  ),
                );
              if (steerResult.steered) {
                steeredSoftly = true;
                const previousRungSeq = rungSeq.get(target.threadId);
                const previousLastReadSeq = target.lastReadSeq;
                const previousLastDeliveredWakeSeq = target.lastDeliveredWakeSeq;
                const previousLastReadSeqByChannel = target.lastReadSeqByChannel
                  ? { ...target.lastReadSeqByChannel }
                  : undefined;
                const previousPendingRollback = target.pendingWakeRollback;
                target.lastWakeSeq = Math.max(target.lastWakeSeq, created.seq);
                target.lastDeliveredWakeSeq = Math.max(
                  target.lastDeliveredWakeSeq ?? 0,
                  created.seq,
                );
                rungSeq.set(target.threadId, Math.max(previousRungSeq ?? 0, created.seq));
                const hasSkippedMain =
                  created.channel !== Board.MAIN_CHANNEL &&
                  Board.unreadVisiblePosts(swarm, target).some(
                    (post) => post.channel === Board.MAIN_CHANNEL && post.seq < created.seq,
                  );
                if (!hasSkippedMain) {
                  target.lastReadSeq = Math.max(target.lastReadSeq, created.seq);
                } else {
                  const byChannel = (target.lastReadSeqByChannel ??= {});
                  byChannel[created.channel] = Math.max(
                    byChannel[created.channel] ?? target.lastReadSeq,
                    created.seq,
                  );
                }
                if (previousPendingRollback !== undefined && previousPendingRollback !== null) {
                  const mergedSeqs = previousPendingRollback.wakeSeqs.includes(created.seq)
                    ? previousPendingRollback.wakeSeqs
                    : [...previousPendingRollback.wakeSeqs, created.seq];
                  target.pendingWakeRollback = {
                    ...previousPendingRollback,
                    wakeSeqs: mergedSeqs,
                  };
                } else {
                  target.pendingWakeRollback = {
                    lastReadSeq: previousLastReadSeq,
                    ...(previousLastDeliveredWakeSeq === undefined
                      ? {}
                      : { lastDeliveredWakeSeq: previousLastDeliveredWakeSeq }),
                    ...(previousLastReadSeqByChannel === undefined
                      ? {}
                      : { lastReadSeqByChannel: previousLastReadSeqByChannel }),
                    ...(previousRungSeq === undefined ? {} : { rungSeq: previousRungSeq }),
                    wakeSeqs: [created.seq],
                  };
                }
                yield* save(swarm, { postsChanged: true });
              }
            }
            if (!steeredSoftly) {
              yield* threads
                .dispatch({
                  type: "thread.stop",
                  commandId: CommandId.make(
                    `agy-swarm:${swarm.id}:redirect-stop:${target.name}:${nonce}`,
                  ),
                  threadId: shell.id,
                  reason: `Redirected by ${caller.name}`,
                })
                .pipe(Effect.ignore);
              // Immediately queue corrective turn so an interrupted worker never waits silently.
              target.lastWakeSeq = Math.max(target.lastWakeSeq, created.seq);
              target.lastDeliveredWakeSeq = Math.max(target.lastDeliveredWakeSeq ?? 0, created.seq);
              target.lastReadSeq = Math.max(target.lastReadSeq, created.seq);
              yield* threads
                .sendToThread({
                  projectId: shell.projectId,
                  commandId: CommandId.make(
                    `agy-swarm:${swarm.id}:redirect:${target.name}:${nonce}`,
                  ),
                  messageId: MessageId.make(
                    `agy-swarm:${swarm.id}:redirect:${target.name}:${nonce}`,
                  ),
                  threadId: shell.id,
                  senderThreadId: ThreadId.make(caller.threadId),
                  text: `[swarm] ${caller.name} redirected you (#${created.seq}): ${instruction}`,
                  attachments: [],
                  mode: "queue",
                  ...agentSent(caller.role === "coordinator"),
                })
                .pipe(Effect.ignore);
              yield* save(swarm, { postsChanged: true });
            }
          } else {
            yield* saveAndDeliver(swarm, created);
          }
          return `Redirected @${target.name}.`;
        }),
      );
    },
  );

  const landBatch: AgySwarmShape["landBatch"] = Effect.fn("AgySwarm.landBatch")(
    function* (callerThreadId, input) {
      yield* requireMember(callerThreadId);
      return yield* runLandBatch(
        {
          names: input.names,
          strategy: input.strategy,
          killAfter: input.killAfter,
          stopOnConflict: input.stopOnConflict,
        },
        ({ name, strategy, killAfter }) =>
          landStructured(callerThreadId, { name, strategy, killAfter }),
        (error) => error.message,
      );
    },
  );

  const worktreePreview: AgySwarmShape["worktreePreview"] = Effect.fn("AgySwarm.worktreePreview")(
    function* (callerThreadId, input) {
      const { swarm } = yield* requireMember(callerThreadId);
      const [coordinatorShell, projectRoot] = yield* Effect.all([
        shellOf(swarm.coordinatorThreadId),
        projectRootOf(swarm.projectId),
      ]);
      const coordinatorDir = coordinatorShell?.worktreePath ?? projectRoot;
      if (coordinatorDir === null) {
        return yield* refuse("Could not resolve coordinator repository path for worktree preview.");
      }
      const baseBranch = coordinatorShell?.branch ?? "HEAD";
      const orderedMembers: Board.StoredMember[] = [];
      if (input.names !== undefined && input.names.length > 0) {
        const seenNames = new Set<string>();
        for (const requestedName of input.names) {
          if (seenNames.has(requestedName)) continue;
          seenNames.add(requestedName);
          const member = Board.memberByName(swarm, requestedName);
          if (member === undefined || member.role === "coordinator" || !Board.isLive(member)) {
            continue;
          }
          if (member.workspace !== "worktree") continue;
          orderedMembers.push(member);
        }
      } else {
        for (const member of swarm.members) {
          if (member.role === "coordinator" || !Board.isLive(member)) continue;
          if (member.workspace !== "worktree") continue;
          orderedMembers.push(member);
        }
      }
      const targets: Array<{
        readonly name: AgySwarmMemberName;
        readonly branch: string;
        readonly worktreePath: string;
      }> = [];
      for (const member of orderedMembers) {
        const shell = yield* shellOf(member.threadId);
        const worktreePath = member.worktreePath ?? shell?.worktreePath ?? null;
        const branch = member.branch ?? shell?.branch ?? null;
        if (worktreePath === null || branch === null) continue;
        targets.push({
          name: member.name as AgySwarmMemberName,
          branch,
          worktreePath,
        });
      }
      return yield* runWorktreePreview({
        coordinatorDir,
        baseBranch,
        worktrees: targets,
        strategy: input.strategy,
        gitRunner: runGit,
      }).pipe(Effect.mapError((error) => new AgySwarmError({ reason: error.message })));
    },
  );

  const worktreeDiff: AgySwarmShape["worktreeDiff"] = Effect.fn("AgySwarm.worktreeDiff")(
    function* (callerThreadId, input) {
      const { swarm } = yield* requireMember(callerThreadId);
      const target = Board.memberByName(swarm, input.name);
      if (target === undefined || !Board.isLive(target)) {
        return yield* refuse(`No live member "${input.name}".`);
      }
      const [targetShell, coordinatorShell] = yield* Effect.all([
        shellOf(target.threadId),
        shellOf(swarm.coordinatorThreadId),
      ]);
      const worktreePath = target.worktreePath ?? targetShell?.worktreePath ?? null;
      const branch = target.branch ?? targetShell?.branch ?? null;
      if (target.workspace !== "worktree" || worktreePath === null || branch === null) {
        return yield* refuse(`${target.name} does not have an isolated worktree branch.`);
      }
      const baseRef = coordinatorShell?.branch ?? "HEAD";
      return yield* runWorktreeDiff({
        name: target.name as AgySwarmMemberName,
        branch,
        worktreePath,
        baseRef,
        maxBytes: input.maxBytes,
        gitRunner: runGit,
      }).pipe(Effect.mapError((error) => new AgySwarmError({ reason: error.message })));
    },
  );

  const mutateDag: AgySwarmShape["mutateDag"] = Effect.fn("AgySwarm.mutateDag")(
    function* (callerThreadId, mutation) {
      return yield* withEnsuredSwarmLock(callerThreadId, ({ swarm, member: caller }) =>
        Effect.gen(function* () {
          if (caller.readOnly === true) {
            return yield* refuse("Read-only workers cannot mutate the Task DAG.");
          }
          if (!Board.canManageSwarm(caller) && mutation.kind !== "update_status") {
            return yield* refuse(
              "Only the coordinator or a delegated manager may restructure the Task DAG.",
            );
          }
          const now = yield* nowIso;
          const plan = ensureSwarmPlan(swarm);
          const wsMap = new Map(swarm.members.map((m) => [m.name, m.workspace] as const));
          const wtPathMap = new Map(
            swarm.members.map((m) => [m.name, m.worktreePath ?? null] as const),
          );
          const outcome = applyDagMutation(plan.dag, mutation, wsMap, now, {
            isSwarmDone: swarm.doneAt !== null,
            memberWorktreePaths: wtPathMap,
          });
          if (!outcome.ok) {
            return yield* refuse(outcome.error);
          }
          swarm.plan = { ...plan, dag: outcome.dag };
          if (
            mutation.kind === "update_status" &&
            (mutation.status === "done" || mutation.status === "failed")
          ) {
            appendTimelineEvent(swarm, {
              id: `dag:${mutation.nodeId}:${mutation.status}:${now}`,
              kind: "gate",
              title: `Task ${mutation.nodeId} ${mutation.status}`,
              ...(mutation.verificationEvidence ? { summary: mutation.verificationEvidence } : {}),
              member: caller.name,
              at: now,
            });
          }
          if (swarm.doneAt !== null) {
            refreshExecutiveSummary(swarm, now);
          }
          yield* save(swarm);
          return { dag: outcome.dag, message: outcome.message };
        }),
      );
    },
  );

  const applyMemberFailover: NonNullable<AgySwarmShape["applyMemberFailover"]> = Effect.fn(
    "AgySwarm.applyMemberFailover",
  )(function* (threadId, input) {
    const swarm = yield* requireSwarmForThread(threadId);
    const coordinatorThreadId = ThreadId.make(swarm.coordinatorThreadId);
    const switchResult = yield* setModel(coordinatorThreadId, {
      name: input.name,
      model: input.model,
      resume: true,
      stopIfWorking: true,
    });
    yield* withSwarmLock(
      swarm.id,
      Effect.gen(function* () {
        const target = Board.memberByName(swarm, input.name);
        if (target === undefined) return;
        const now = yield* nowIso;
        target.failoverCount = (target.failoverCount ?? 0) + 1;
        target.activeFailoverFrom = input.fromModel;
        delete target.lastFailureClass;
        delete target.lastFailureResetAt;
        appendTimelineEvent(swarm, {
          id: `failover:${target.name}:${target.failoverCount}:${now}`,
          kind: "failover",
          title: `Auto-failover for @${target.name} (${input.trigger})`,
          summary: `${input.fromModel} -> ${input.model}`,
          member: target.name,
          at: now,
        });
        yield* save(swarm);
      }),
    );
    return switchResult;
  });

  const recordRecoveryEvent: NonNullable<AgySwarmShape["recordRecoveryEvent"]> = Effect.fn(
    "AgySwarm.recordRecoveryEvent",
  )(function* (threadId, input) {
    const swarmId = byThread.get(threadId);
    if (swarmId === undefined) return;
    yield* withSwarmLock(
      swarmId,
      Effect.gen(function* () {
        const swarm = swarms.get(swarmId);
        if (swarm === undefined) return;
        const now = yield* nowIso;
        appendTimelineEvent(swarm, {
          id: `recovery:${input.kind}:${now}`,
          kind: input.kind,
          title: input.title,
          ...(input.summary !== undefined ? { summary: input.summary } : {}),
          ...(input.member !== undefined ? { member: input.member } : {}),
          at: now,
        });
        const isQuotaBoardAlert =
          input.boardAlertText !== undefined && input.boardAlertText.includes("[quota]");
        let shouldPostBoardAlert =
          input.boardAlertText !== undefined && input.boardAlertText.trim().length > 0;
        if (shouldPostBoardAlert && isQuotaBoardAlert) {
          if (quotaAlertedThreads.has(threadId)) {
            shouldPostBoardAlert = false;
          } else {
            quotaAlertedThreads.add(threadId);
          }
        }
        if (shouldPostBoardAlert && input.boardAlertText !== undefined) {
          yield* appendAndDeliver(swarm, {
            from: "system",
            text: input.boardAlertText,
            channel: Board.MAIN_CHANNEL,
            kind: "system",
            now,
          });
        } else {
          yield* save(swarm);
        }
      }),
    );
  });

  const withCoordinatorOf = <A>(
    threadId: ThreadId,
    run: (coordinatorThreadId: ThreadId) => Effect.Effect<A, AgySwarmError>,
  ): Effect.Effect<A, AgySwarmError> =>
    requireSwarmForThread(threadId).pipe(
      Effect.flatMap((swarm) => run(ThreadId.make(swarm.coordinatorThreadId))),
    );

  const userSetModel: AgySwarmShape["userSetModel"] = (threadId, input) =>
    withCoordinatorOf(threadId, (coordId) => setModel(coordId, input));
  const userPause: AgySwarmShape["userPause"] = (threadId, input) =>
    withCoordinatorOf(threadId, (coordId) => pause(coordId, input));
  const userResume: AgySwarmShape["userResume"] = (threadId, input) =>
    withCoordinatorOf(threadId, (coordId) => resume(coordId, input));
  const userRedirect: AgySwarmShape["userRedirect"] = (threadId, input) =>
    withCoordinatorOf(threadId, (coordId) => redirect(coordId, input));
  const userLand: AgySwarmShape["userLand"] = (threadId, input) =>
    withCoordinatorOf(threadId, (coordId) => landStructured(coordId, input));
  const userLandBatch: AgySwarmShape["userLandBatch"] = (threadId, input) =>
    withCoordinatorOf(threadId, (coordId) => landBatch(coordId, input));
  const userWorktreePreview: AgySwarmShape["userWorktreePreview"] = (threadId, input) =>
    withCoordinatorOf(threadId, (coordId) => worktreePreview(coordId, input));
  const userWorktreeDiff: AgySwarmShape["userWorktreeDiff"] = (threadId, input) =>
    withCoordinatorOf(threadId, (coordId) => worktreeDiff(coordId, input));
  const userMutateDag: AgySwarmShape["userMutateDag"] = (threadId, mutation) =>
    withCoordinatorOf(threadId, (coordId) => mutateDag(coordId, mutation));
  const userChannel: AgySwarmShape["userChannel"] = (threadId, input) =>
    withCoordinatorOf(threadId, (coordId) =>
      channel(coordId, { op: input.op, channel: input.channel, topic: input.topic }),
    );

  const snapshot: AgySwarmShape["snapshot"] = Effect.fn("AgySwarm.snapshot")(function* (threadId) {
    const swarmId = byThread.get(threadId);
    if (swarmId !== undefined && !swarms.has(swarmId)) {
      yield* ensureSwarmLoaded(swarmId);
    }
    const found = callerOf(threadId);
    return found === undefined ? null : yield* buildSnapshot(found.swarm);
  });

  const getFullSnapshot: AgySwarmShape["getFullSnapshot"] = snapshot;

  const DELTA_MAX_POSTS = 50;

  const changes: AgySwarmShape["changes"] = (threadId) =>
    Stream.unwrap(
      Effect.gen(function* () {
        const notify = yield* Queue.sliding<void>(1);
        const boardNotify = yield* Queue.sliding<void>(1);
        const initialSwarmId = byThread.get(threadId) ?? null;
        const sub: SwarmSubscriber = {
          threadId,
          notify,
          boardNotify,
          swarmId: initialSwarmId,
          dirtyBoardOrState: false,
          dirtyActivity: false,
        };
        if (initialSwarmId !== null) {
          let bucket = swarmSubscribers.get(initialSwarmId);
          if (bucket === undefined) {
            bucket = new Set();
            swarmSubscribers.set(initialSwarmId, bucket);
          }
          bucket.add(sub);
        } else {
          let pending = pendingThreadSubscribers.get(threadId);
          if (pending === undefined) {
            pending = new Set();
            pendingThreadSubscribers.set(threadId, pending);
          }
          pending.add(sub);
        }
        yield* Effect.addFinalizer(() =>
          Effect.sync(() => {
            const pending = pendingThreadSubscribers.get(threadId);
            if (pending !== undefined) {
              pending.delete(sub);
              if (pending.size === 0) pendingThreadSubscribers.delete(threadId);
            }
            if (sub.swarmId !== null) {
              const bucket = swarmSubscribers.get(sub.swarmId);
              if (bucket !== undefined) {
                bucket.delete(sub);
                if (bucket.size === 0) swarmSubscribers.delete(sub.swarmId);
              }
            }
          }),
        );

        interface SubscriberCursor {
          readonly initialized: boolean;
          readonly lastFp: string | null;
          readonly lastId: string | null;
          readonly lastHead: number | null;
          readonly sentBriefHashByMember: ReadonlyMap<string, string>;
          readonly lastActivityEmitMs: number;
        }

        const nextSnapshot = Effect.fnUntraced(function* (cursor: SubscriberCursor) {
          let lastActivityEmitMs = cursor.lastActivityEmitMs;
          while (true) {
            let useCachedShells = false;
            if (cursor.initialized) {
              yield* Queue.take(notify);
              const wasBoardOrState = sub.dirtyBoardOrState;
              sub.dirtyBoardOrState = false;
              sub.dirtyActivity = false;
              if (wasBoardOrState) {
                yield* Queue.clear(boardNotify).pipe(Effect.ignore);
                yield* Effect.sleep(Duration.millis(250));
                sub.dirtyBoardOrState = false;
                sub.dirtyActivity = false;
                yield* Queue.clear(boardNotify).pipe(Effect.ignore);
                yield* Queue.clear(notify).pipe(Effect.ignore);
              } else {
                const nowMs = yield* Clock.currentTimeMillis;
                const waitMs =
                  activityThrottleMs <= 0
                    ? 250
                    : Math.max(250, lastActivityEmitMs + activityThrottleMs - nowMs);
                if (waitMs <= 250) {
                  yield* Effect.sleep(Duration.millis(250));
                } else {
                  yield* Effect.raceFirst(
                    Effect.sleep(Duration.millis(waitMs)),
                    Queue.take(boardNotify).pipe(
                      Effect.andThen(Effect.sleep(Duration.millis(250))),
                    ),
                  );
                }
                const upgraded = sub.dirtyBoardOrState;
                sub.dirtyBoardOrState = false;
                sub.dirtyActivity = false;
                yield* Queue.clear(boardNotify).pipe(Effect.ignore);
                yield* Queue.clear(notify).pipe(Effect.ignore);
                useCachedShells = !upgraded;
                if (!upgraded) {
                  lastActivityEmitMs = yield* Clock.currentTimeMillis;
                }
              }
            }
            const found = callerOf(threadId);
            const canonical =
              found === undefined ? null : yield* buildSnapshot(found.swarm, { useCachedShells });
            // Always fingerprint the canonical full state before omitting posts or briefs.
            const nextFp = fingerprint(canonical);
            if (cursor.initialized && nextFp === cursor.lastFp) {
              continue;
            }
            if (canonical === null || found === undefined) {
              const nextState: SubscriberCursor = {
                initialized: true,
                lastFp: nextFp,
                lastId: null,
                lastHead: null,
                sentBriefHashByMember: new Map(),
                lastActivityEmitMs,
              };
              return [null, nextState] as const;
            }

            const sameSwarm =
              cursor.initialized && cursor.lastId === canonical.id && cursor.lastHead !== null;
            const headDelta = sameSwarm ? canonical.head - cursor.lastHead! : null;
            const needsFullSnapshot =
              !sameSwarm || headDelta === null || headDelta < 0 || headDelta > DELTA_MAX_POSTS;

            const nextBriefHashes = new Map<string, string>();
            let wireSnap: AgySwarmSnapshot;

            if (needsFullSnapshot) {
              for (const member of canonical.members) {
                if (member.brief !== null) {
                  nextBriefHashes.set(member.name, sha256Text(member.brief));
                }
              }
              wireSnap = canonical;
            } else {
              const wireMembers = canonical.members.map((member) => {
                if (member.brief === null) return member;
                const hash = sha256Text(member.brief);
                nextBriefHashes.set(member.name, hash);
                if (cursor.sentBriefHashByMember.get(member.name) === hash) {
                  return { ...member, brief: null, briefOmitted: true as const };
                }
                return member;
              });

              if (headDelta === 0) {
                wireSnap = {
                  ...canonical,
                  members: wireMembers,
                  posts: [],
                  ...(canonical.head > 0 ? { postsOmitted: true as const } : {}),
                  postsBaseHead: cursor.lastHead!,
                };
              } else {
                const newPosts: AgySwarmPost[] = found.swarm.posts
                  .filter((post) => post.seq > cursor.lastHead!)
                  .map((post) => ({
                    seq: post.seq,
                    from: post.from,
                    text: post.text,
                    mentions: [...post.mentions],
                    channel: post.channel,
                    kind: post.kind,
                    createdAt: post.createdAt,
                    ...(post.spillPath === undefined ? {} : { spillPath: post.spillPath }),
                  }));
                wireSnap = {
                  ...canonical,
                  members: wireMembers,
                  posts: [],
                  postsOmitted: true as const,
                  postsDelta: newPosts,
                  postsBaseHead: cursor.lastHead!,
                };
              }
            }

            const nextState: SubscriberCursor = {
              initialized: true,
              lastFp: nextFp,
              lastId: canonical.id,
              lastHead: canonical.head,
              sentBriefHashByMember: nextBriefHashes,
              lastActivityEmitMs,
            };
            return [wireSnap, nextState] as const;
          }
        });

        return Stream.unfold(
          {
            initialized: false,
            lastFp: null,
            lastId: null,
            lastHead: null,
            sentBriefHashByMember: new Map(),
            lastActivityEmitMs: Number.NEGATIVE_INFINITY,
          } satisfies SubscriberCursor,
          nextSnapshot,
        );
      }),
    );

  const activeSnapshot: AgySwarmShape["activeSnapshot"] = Effect.gen(function* () {
    const active: Array<AgyActiveSwarm> = [];
    const seen = new Set<string>();
    const now = yield* nowIso;
    const nowMs = yield* Clock.currentTimeMillis;
    for (const swarmId of activeSwarmIds) {
      const swarm = swarms.get(swarmId);
      if (swarm === undefined || swarm.doneAt !== null) {
        activeSwarmIds.delete(swarmId);
        activeSinceBySwarm.delete(swarmId);
        continue;
      }
      const liveWorkers = swarm.members.filter(
        (member) => member.role !== "coordinator" && Board.isLive(member),
      );
      if (liveWorkers.length === 0) {
        activeSinceBySwarm.delete(swarm.id);
        continue;
      }
      const hasKnownActivity =
        activeSinceBySwarm.has(swarm.id) ||
        liveWorkers.some(
          (member) =>
            spawningThreads.has(member.threadId) || liveActivityByThread.has(member.threadId),
        );
      if (!hasKnownActivity) {
        const lastNonStall = Board.lastNonStallPost(swarm);
        const lastAt = Date.parse(lastNonStall?.createdAt ?? swarm.createdAt);
        if (nowMs - lastAt > MONITOR_MAX_AGE_MS) {
          continue;
        }
      }
      const states = yield* memberStates(swarm);
      const workingWorkers = states.filter(
        ({ member, state }) => member.role !== "coordinator" && state === "working",
      );
      if (workingWorkers.length === 0) {
        activeSinceBySwarm.delete(swarm.id);
        continue;
      }
      seen.add(swarm.id);
      let startedAt = activeSinceBySwarm.get(swarm.id);
      if (startedAt === undefined) {
        const earliest = workingWorkers
          .map(({ shell, member }) => {
            const runAt =
              shell?.activityRunStartedAt ??
              shell?.latestRunStartedAt ??
              shell?.latestRunRequestedAt ??
              null;
            return runAt !== null ? DateTime.formatIso(runAt) : member.createdAt;
          })
          .toSorted()[0];
        startedAt = earliest ?? swarm.posts.at(-1)?.createdAt ?? now;
        activeSinceBySwarm.set(swarm.id, startedAt);
      }
      active.push({
        threadId: ThreadId.make(swarm.coordinatorThreadId),
        startedAt,
      });
    }
    for (const swarmId of activeSinceBySwarm.keys()) {
      if (!seen.has(swarmId)) activeSinceBySwarm.delete(swarmId);
    }
    active.sort((left, right) => left.threadId.localeCompare(right.threadId));
    return { active };
  });

  const activeSnapshotShared: Effect.Effect<AgyActiveSwarmsSnapshot> = Effect.gen(function* () {
    while (true) {
      const existing = inFlightActiveSnapshot;
      if (existing !== null) {
        const leaderExit = yield* Deferred.await(existing);
        if (Exit.isSuccess(leaderExit)) return leaderExit.value;
        if (!Cause.hasInterruptsOnly(leaderExit.cause)) {
          return yield* Effect.failCause(leaderExit.cause);
        }
        continue;
      }
      const deferred = yield* Deferred.make<Exit.Exit<AgyActiveSwarmsSnapshot>>();
      inFlightActiveSnapshot = deferred;
      return yield* activeSnapshot.pipe(
        Effect.onExit((exit) =>
          Effect.sync(() => {
            if (inFlightActiveSnapshot === deferred) inFlightActiveSnapshot = null;
          }).pipe(Effect.andThen(Deferred.succeed(deferred, exit).pipe(Effect.ignore))),
        ),
      );
    }
  });

  const activeFingerprint = (value: AgyActiveSwarmsSnapshot) =>
    value.active.map((entry) => `${entry.threadId}:${entry.startedAt}`).join("\n");

  const activeChanges: AgySwarmShape["activeChanges"] = Stream.unwrap(
    Effect.gen(function* () {
      const notify = yield* Queue.sliding<void>(1);
      activeSubscribers.add(notify);
      yield* Effect.addFinalizer(() =>
        Effect.sync(() => {
          activeSubscribers.delete(notify);
        }),
      );
      return Stream.concat(
        Stream.fromEffect(activeSnapshotShared),
        Stream.fromQueue(notify).pipe(
          Stream.debounce(Duration.millis(250)),
          Stream.mapEffect(() => activeSnapshotShared),
        ),
      ).pipe(
        Stream.mapAccum(
          () => ({ lastFp: null as string | null }),
          (prev, snap) => {
            const nextFp = activeFingerprint(snap);
            if (prev.lastFp === nextFp) return [prev, []] as const;
            return [{ lastFp: nextFp }, [snap]] as const;
          },
        ),
      );
    }),
  );

  const monitorOnce = Effect.gen(function* () {
    const nowMs = yield* Clock.currentTimeMillis;
    for (const swarmId of activeSwarmIds) {
      const swarm = swarms.get(swarmId);
      if (swarm === undefined || swarm.doneAt !== null) {
        activeSwarmIds.delete(swarmId);
        continue;
      }
      if (activeWakeBatchesBySwarm.has(swarm.id)) {
        yield* withSwarmLock(
          swarm.id,
          Effect.gen(function* () {
            const { completedAny, changed } = pruneWakeBatches(swarm, undefined, nowMs);
            if (!changed) return;
            if (completedAny && pendingCoordinatorWakes.has(swarm.id)) {
              yield* cancelPendingCoordinatorWake(swarm.id);
              const coordinator = swarm.members.find((member) => member.role === "coordinator");
              if (coordinator !== undefined && !parked.has(coordinator.threadId)) {
                yield* ring(swarm, coordinator, { skipSave: true });
              }
            }
            yield* save(swarm);
          }),
        );
      }
      const lastNonStall = Board.lastNonStallPost(swarm);
      const lastAt = Date.parse(lastNonStall?.createdAt ?? swarm.createdAt);
      if (nowMs - lastAt > MONITOR_MAX_AGE_MS) continue;
      const headBefore = Board.head(swarm);
      const states = yield* memberStates(swarm);
      const lastPostSeqByMember = Board.lastPostSeqByMember(swarm);
      const preparingCount = states.filter(
        ({ state, shell }) => state === "working" && shell?.status === "preparing",
      ).length;
      const effectivePreparingStallMs =
        PREPARING_STALL_MS * Math.max(1, Math.ceil(preparingCount / WORKTREE_CONCURRENCY));
      const alert = Board.detectStall(
        swarm,
        states.map(({ member, state, needsInputSinceMs, preparingSinceMs, lastActivityMs }) => ({
          name: member.name,
          state,
          role: member.role,
          lastPostSeq: lastPostSeqByMember.get(member.name) ?? null,
          needsInputSinceMs,
          preparingSinceMs,
          lastActivityMs,
        })),
        {
          nowMs,
          quietMs: STALL_QUIET_MS,
          repeatMs: STALL_REPEAT_MS,
          preparingStallMs: effectivePreparingStallMs,
          silentHangMs: WORKER_SILENT_HANG_MS,
        },
      );
      if (alert === null) continue;
      yield* withSwarmLock(
        swarm.id,
        Effect.gen(function* () {
          if (swarm.doneAt !== null || Board.head(swarm) !== headBefore) return;
          const currentStates = yield* memberStates(swarm);
          const isNeedsInputAlert = alert.key.startsWith("needs-input:");
          const isPreparingStallAlert = alert.key.startsWith("preparing-stall:");
          const isSilentHangAlert = alert.key.startsWith("silent-hang:");
          if (isPreparingStallAlert) {
            const currentPreparingCount = currentStates.filter(
              ({ state, shell }) => state === "working" && shell?.status === "preparing",
            ).length;
            const currentPreparingStallMs =
              PREPARING_STALL_MS *
              Math.max(1, Math.ceil(currentPreparingCount / WORKTREE_CONCURRENCY));
            if (
              !currentStates.some(
                ({ state, preparingSinceMs }) =>
                  state === "working" &&
                  preparingSinceMs !== null &&
                  nowMs - preparingSinceMs >= currentPreparingStallMs,
              )
            ) {
              return;
            }
          } else if (isSilentHangAlert) {
            if (
              !currentStates.some(
                ({ member, state, lastActivityMs }) =>
                  member.role !== "coordinator" &&
                  state === "working" &&
                  lastActivityMs !== null &&
                  nowMs - lastActivityMs >= WORKER_SILENT_HANG_MS,
              )
            ) {
              return;
            }
          } else if (
            currentStates.some(
              ({ state }) => state === "working" || (!isNeedsInputAlert && state === "needs-input"),
            )
          ) {
            return;
          }
          const now = yield* nowIso;
          const previous = swarm.stall;
          const post = yield* appendOrRefuse(swarm, {
            from: "monitor",
            text: alert.text,
            channel: Board.MAIN_CHANNEL,
            kind: "stall",
            now,
          });
          swarm.stall = {
            key: alert.key,
            count: previous?.key === alert.key ? previous.count + 1 : 1,
            lastAt: now,
            headAtAlert: post.seq,
          };
          yield* saveAndDeliver(swarm, post);
        }),
      );
    }
  }).pipe(
    Effect.catchCause((cause) => Effect.logWarning("agy swarm monitor pass failed", { cause })),
  );

  yield* forkParked(
    Effect.sleep(MONITOR_INTERVAL).pipe(Effect.andThen(monitorOnce), Effect.forever),
  );

  const releaseWarmupSignal = (threadId: ThreadId) => {
    const warmupSig = warmupSignalsByThread.get(threadId);
    if (warmupSig === undefined) return Effect.void;
    return Effect.sync(() => warmupSignalsByThread.delete(threadId)).pipe(
      Effect.andThen(Deferred.succeed(warmupSig, void 0)),
      Effect.ignore,
    );
  };

  const domainEvents =
    Option.isSome(orchestratorOption) &&
    typeof orchestratorOption.value.streamDomainEventsByTypes === "function"
      ? orchestratorOption.value.streamDomainEventsByTypes(SWARM_DOMAIN_EVENT_TYPES)
      : threads.streamDomainEvents;

  const isStateDomainEvent = (type: string) =>
    STATE_EVENT_PREFIXES.some((prefix) => type.startsWith(prefix));

  // Single service-level domain event router for member state, worktree backfill, metrics, live activity, and wakes.
  yield* forkParked(
    domainEvents.pipe(
      Stream.filter(
        (event) =>
          (byThread.has(event.threadId) || warmupSignalsByThread.has(event.threadId)) &&
          (isStateDomainEvent(event.type) ||
            event.type === "provider-turn.updated" ||
            event.type === "provider-thread.updated" ||
            event.type === "thread.deleted" ||
            event.type === "turn-item.updated"),
      ),
      Stream.catchCause(() => Stream.empty),
      Stream.runForEach((event) =>
        Effect.gen(function* () {
          const eventSwarmId = byThread.get(event.threadId);
          const nowMs = yield* Clock.currentTimeMillis;

          if (eventSwarmId !== undefined && isStateDomainEvent(event.type)) {
            yield* notifySwarmChanged(eventSwarmId, "state");
          }

          if (event.type === "turn-item.updated") {
            const found = callerOf(ThreadId.make(event.threadId));
            if (found === undefined || !Board.isLive(found.member)) {
              liveActivityByThread.delete(event.threadId);
              return;
            }
            lastActivityAtByThread.set(event.threadId, nowMs);
            if (!LIVE_ACTIVITY_ITEM_TYPES.has(event.payload.type)) return;
            const nextActivity = formatTurnItemActivity(event.payload);
            if (
              nextActivity === null ||
              liveActivityByThread.get(event.threadId) === nextActivity
            ) {
              return;
            }
            liveActivityByThread.set(event.threadId, nextActivity);
            yield* notifySwarmChanged(found.swarm.id, "activity");
            return;
          }

          if (event.type === "thread.metadata-updated") {
            const found = callerOf(ThreadId.make(event.threadId));
            if (found === undefined) return;
            const nextWorktreePath = event.payload.worktreePath;
            const nextBranch = event.payload.branch;
            if (Board.isLive(found.member)) {
              if (
                (nextWorktreePath !== null && nextWorktreePath !== found.member.worktreePath) ||
                (nextBranch !== null && nextBranch !== found.member.branch)
              ) {
                yield* withSwarmLock(
                  found.swarm.id,
                  Effect.gen(function* () {
                    const live = callerOf(ThreadId.make(event.threadId));
                    if (live === undefined || !Board.isLive(live.member)) return;
                    if (nextWorktreePath !== null) live.member.worktreePath = nextWorktreePath;
                    if (nextBranch !== null) live.member.branch = nextBranch;
                    yield* save(live.swarm);
                  }),
                ).pipe(Effect.ignoreCause, Effect.forkIn(serviceScope), Effect.asVoid);
              }
            } else if (
              found.member.workspace === "worktree" &&
              nextWorktreePath !== null &&
              nextWorktreePath !== found.member.worktreePath
            ) {
              // Worker was killed while preparing and its worktree bound late: remove the orphan.
              yield* Effect.gen(function* () {
                const projectRoot = yield* projectRootOf(found.swarm.projectId);
                const coordinatorShell = yield* shellOf(found.swarm.coordinatorThreadId);
                const sharedWithLive = found.swarm.members.some(
                  (other) => Board.isLive(other) && other.worktreePath === nextWorktreePath,
                );
                if (
                  !sharedWithLive &&
                  nextWorktreePath !== projectRoot &&
                  nextWorktreePath !== coordinatorShell?.worktreePath
                ) {
                  const repoCwd = projectRoot ?? coordinatorShell?.worktreePath;
                  if (repoCwd != null) {
                    yield* worktreeLock
                      .withPermits(1)(
                        gitWorkflow
                          .removeWorktree({ cwd: repoCwd, path: nextWorktreePath, force: true })
                          .pipe(
                            Effect.tap(() =>
                              nextBranch === null
                                ? Effect.void
                                : gitWorkflow
                                    .deleteLocalBranch({
                                      cwd: repoCwd,
                                      refName: nextBranch,
                                      force: true,
                                    })
                                    .pipe(Effect.ignore),
                            ),
                          ),
                      )
                      .pipe(Effect.ignoreCause);
                  }
                }
              }).pipe(Effect.ignoreCause, Effect.forkIn(serviceScope), Effect.asVoid);
            }
            return;
          }

          if (event.type === "thread.archived" || event.type === "thread.deleted") {
            yield* cancelPendingWorkerSteer(event.threadId);
            consecutiveWaitTimeouts.delete(event.threadId);
            needsInputSinceByThread.delete(event.threadId);
            preparingSinceByThread.delete(event.threadId);
            lastActivityAtByThread.delete(event.threadId);
            if (event.type === "thread.deleted") {
              rungSeq.delete(event.threadId);
              parked.delete(event.threadId);
              activeSwarmThreads.delete(event.threadId);
              activeCoordinators.delete(event.threadId);
              spawningThreads.delete(event.threadId);
              worktreeStatusByThread.delete(event.threadId);
              const swarmId = byThread.get(event.threadId);
              if (swarmId !== undefined) invalidateSwarmShells(swarmId);
              const cleanupSwarm =
                swarmId === undefined
                  ? Effect.void
                  : withSwarmLock(
                      swarmId,
                      Effect.gen(function* () {
                        const found = callerOf(ThreadId.make(event.threadId));
                        if (found === undefined || found.member.killedAt !== null) return;
                        found.member.killedAt = yield* nowIso;
                        yield* deleteSwarmBotThread(ThreadId.make(event.threadId));
                        const { completedAny } = pruneWakeBatches(found.swarm, undefined, nowMs);
                        if (completedAny && pendingCoordinatorWakes.has(found.swarm.id)) {
                          yield* cancelPendingCoordinatorWake(found.swarm.id);
                          const coordinator = found.swarm.members.find(
                            (member) => member.role === "coordinator",
                          );
                          if (coordinator !== undefined && !parked.has(coordinator.threadId)) {
                            yield* ring(found.swarm, coordinator, { skipSave: true });
                          }
                        }
                        yield* save(found.swarm, { postsChanged: true });
                      }),
                    ).pipe(Effect.ignoreCause);
              yield* releaseWarmupSignal(event.threadId);
              yield* clearLiveActivity(event.threadId);
              yield* cleanupSwarm.pipe(Effect.forkIn(serviceScope), Effect.asVoid);
              return;
            }
            yield* clearLiveActivity(event.threadId);
            return;
          }

          if (event.type === "provider-thread.updated") {
            lastActivityAtByThread.set(event.threadId, nowMs);
            const contextUsage = event.payload.contextUsage;
            if (contextUsage != null && contextUsage.usedTokens > 0) {
              yield* releaseWarmupSignal(event.threadId);
            }
            const found = callerOf(ThreadId.make(event.threadId));
            if (found === undefined || contextUsage === undefined) return;
            let dirty = false;
            if (contextUsage === null) {
              if (found.member.metrics?.lastContextTokens !== undefined) {
                delete found.member.metrics.lastContextTokens;
                dirty = true;
              }
            } else {
              dirty = recordMemberContextUsage(
                found.member,
                contextUsage.usedTokens,
                contextUsage.maxTokens,
                nowMs,
                contextUsage.autoCompactThreshold,
              );
            }
            if (!dirty) return;
            yield* notifySwarmChanged(found.swarm.id, "activity");
            yield* scheduleMetricsFlush(found.swarm.id).pipe(
              Effect.catchCause((cause) =>
                Effect.logWarning("agy swarm context metrics update failed", { cause }),
              ),
            );
            return;
          }

          if (event.type === "provider-turn.updated") {
            lastActivityAtByThread.set(event.threadId, nowMs);
            const turnUsage = event.payload.turnTokenUsage;
            const fallbackUsage = event.payload.tokenUsage;
            if (turnUsage === undefined && fallbackUsage === undefined) return;
            yield* releaseWarmupSignal(event.threadId);
            const found = callerOf(ThreadId.make(event.threadId));
            if (found === undefined) return;
            const next = {
              inputTokens: turnUsage?.inputTokens ?? fallbackUsage?.inputTokens ?? 0,
              outputTokens: turnUsage?.outputTokens ?? fallbackUsage?.outputTokens ?? 0,
              cachedInputTokens:
                turnUsage?.cachedInputTokens ?? fallbackUsage?.cachedInputTokens ?? 0,
              reasoningTokens:
                turnUsage?.reasoningTokens ?? fallbackUsage?.reasoningOutputTokens ?? 0,
              totalTokens: 0,
            };
            const sumIO = next.inputTokens + next.outputTokens;
            next.totalTokens = sumIO > 0 ? sumIO : (fallbackUsage?.usedTokens ?? 0);
            const turnKey = `${event.threadId}:${event.payload.id}`;
            const prev = recordedTurnUsage.get(turnKey);
            const delta = {
              inputTokens: Math.max(0, next.inputTokens - (prev?.inputTokens ?? 0)),
              outputTokens: Math.max(0, next.outputTokens - (prev?.outputTokens ?? 0)),
              cachedInputTokens: Math.max(
                0,
                next.cachedInputTokens - (prev?.cachedInputTokens ?? 0),
              ),
              reasoningTokens: Math.max(0, next.reasoningTokens - (prev?.reasoningTokens ?? 0)),
              totalTokens: Math.max(0, next.totalTokens - (prev?.totalTokens ?? 0)),
            };
            const hasTokenDelta =
              delta.inputTokens !== 0 ||
              delta.outputTokens !== 0 ||
              delta.cachedInputTokens !== 0 ||
              delta.reasoningTokens !== 0 ||
              delta.totalTokens !== 0;
            if (!hasTokenDelta && fallbackUsage === undefined) return;
            if (hasTokenDelta) {
              recordedTurnUsage.set(turnKey, {
                inputTokens: Math.max(prev?.inputTokens ?? 0, next.inputTokens),
                outputTokens: Math.max(prev?.outputTokens ?? 0, next.outputTokens),
                cachedInputTokens: Math.max(prev?.cachedInputTokens ?? 0, next.cachedInputTokens),
                reasoningTokens: Math.max(prev?.reasoningTokens ?? 0, next.reasoningTokens),
                totalTokens: Math.max(prev?.totalTokens ?? 0, next.totalTokens),
              });
              if (recordedTurnUsage.size > MAX_RECORDED_METRIC_KEYS) {
                const oldest = recordedTurnUsage.keys().next().value;
                if (oldest !== undefined) recordedTurnUsage.delete(oldest);
              }
            }
            const current = (found.member.metrics ??= Board.emptyMetrics());
            let dirty = hasTokenDelta;
            if (hasTokenDelta) {
              current.inputTokens += delta.inputTokens;
              current.outputTokens += delta.outputTokens;
              current.cachedInputTokens += delta.cachedInputTokens;
              current.reasoningTokens += delta.reasoningTokens;
              current.totalTokens += delta.totalTokens;
            }
            if (fallbackUsage !== undefined) {
              if (
                recordMemberContextUsage(
                  found.member,
                  fallbackUsage.usedTokens,
                  fallbackUsage.maxTokens,
                  nowMs,
                  fallbackUsage.autoCompactThreshold,
                )
              ) {
                dirty = true;
              }
            }
            if (!dirty) return;
            yield* notifySwarmChanged(found.swarm.id, "activity");
            yield* scheduleMetricsFlush(found.swarm.id).pipe(
              Effect.catchCause((cause) =>
                Effect.logWarning("agy swarm token metrics update failed", { cause }),
              ),
            );
            return;
          }

          if (event.type !== "run.updated") return;
          const isCompactionRun = isServerCompactionRun(event.payload);
          if (event.payload.status === "preparing") {
            if (isCompactionRun) {
              preparingSinceByThread.delete(event.threadId);
            } else if (!preparingSinceByThread.has(event.threadId)) {
              preparingSinceByThread.set(event.threadId, nowMs);
            }
            lastActivityAtByThread.set(event.threadId, nowMs);
            yield* clearLiveActivity(event.threadId);
            return;
          }
          if (BUSY_STATUSES.includes(event.payload.status)) {
            preparingSinceByThread.delete(event.threadId);
            quotaAlertedThreads.delete(event.threadId);
            lastActivityAtByThread.set(event.threadId, nowMs);
            if (event.payload.status === "queued") {
              yield* clearLiveActivity(event.threadId);
            }
            if (!dirtyBaselineByThread.has(event.threadId)) {
              const activeFound = callerOf(ThreadId.make(event.threadId));
              if (activeFound !== undefined && Board.isLive(activeFound.member)) {
                yield* captureDirtyBaseline(activeFound.swarm, activeFound.member).pipe(
                  Effect.ignoreCause,
                );
              }
            }
            return;
          }
          preparingSinceByThread.delete(event.threadId);
          lastActivityAtByThread.delete(event.threadId);
          yield* cancelPendingWorkerSteer(event.threadId);
          steersByRunId.delete(event.payload.id);
          const clearActivity = clearLiveActivity(event.threadId);
          const notifyWarmup = releaseWarmupSignal(event.threadId);
          const swarmId = byThread.get(event.threadId);
          if (swarmId === undefined) {
            yield* clearActivity;
            yield* notifyWarmup;
            return;
          }
          consecutiveWaitTimeouts.delete(event.threadId);
          yield* clearActivity;
          yield* notifyWarmup;
          yield* withSwarmLock(
            swarmId,
            Effect.gen(function* () {
              const found = callerOf(ThreadId.make(event.threadId));
              if (found === undefined) return;
              let metricsDirty = false;
              if (!isCompactionRun && !recordedRuns.has(event.payload.id)) {
                recordedRuns.add(event.payload.id);
                if (recordedRuns.size > MAX_RECORDED_METRIC_KEYS) {
                  const oldest = recordedRuns.values().next().value;
                  if (oldest !== undefined) recordedRuns.delete(oldest);
                }
                const current = (found.member.metrics ??= Board.emptyMetrics());
                current.turns += 1;
                metricsDirty = true;
              }
              let stateDirty = false;
              let batchCompleted = false;
              const isStopped = STOPPED_STATUSES.includes(event.payload.status);
              if (!isCompactionRun) {
                if (isStopped) {
                  const rollback = found.member.pendingWakeRollback;
                  if (rollback !== undefined && rollback !== null) {
                    found.member.lastReadSeq = rollback.lastReadSeq;
                    if (rollback.lastDeliveredWakeSeq === undefined) {
                      delete found.member.lastDeliveredWakeSeq;
                    } else {
                      found.member.lastDeliveredWakeSeq = rollback.lastDeliveredWakeSeq;
                    }
                    if (rollback.lastReadSeqByChannel === undefined) {
                      delete found.member.lastReadSeqByChannel;
                    } else {
                      found.member.lastReadSeqByChannel = { ...rollback.lastReadSeqByChannel };
                    }
                    const restoredRungSeq =
                      rollback.rungSeq ?? rollback.lastDeliveredWakeSeq ?? rollback.lastReadSeq;
                    if (restoredRungSeq <= 0) {
                      rungSeq.delete(found.member.threadId);
                    } else {
                      rungSeq.set(found.member.threadId, restoredRungSeq);
                    }
                    found.member.wakeAttempt = (found.member.wakeAttempt ?? 0) + 1;
                    delete found.member.pendingWakeRollback;
                    stateDirty = true;
                  }
                  if (found.member.role !== "coordinator") {
                    const { completedAny } = pruneWakeBatches(
                      found.swarm,
                      new Set([found.member.name]),
                      nowMs,
                    );
                    if (completedAny) {
                      batchCompleted = true;
                      stateDirty = true;
                    }
                  }
                } else {
                  if (found.member.pendingWakeRollback !== undefined) {
                    delete found.member.pendingWakeRollback;
                    stateDirty = true;
                  }
                  if (
                    found.member.lastFailureClass !== undefined ||
                    found.member.lastFailureResetAt !== undefined
                  ) {
                    delete found.member.lastFailureClass;
                    delete found.member.lastFailureResetAt;
                    stateDirty = true;
                  }
                  if (found.member.role !== "coordinator") {
                    const { completedAny, changed } = pruneWakeBatches(
                      found.swarm,
                      undefined,
                      nowMs,
                    );
                    if (completedAny) batchCompleted = true;
                    if (changed) stateDirty = true;
                  }
                }
              }
              if (
                !isCompactionRun &&
                event.payload.status === "failed" &&
                Board.isLive(found.member) &&
                found.swarm.doneAt === null &&
                !alertedFailedRuns.has(event.payload.id)
              ) {
                alertedFailedRuns.add(event.payload.id);
                if (alertedFailedRuns.size > MAX_ALERTED_FAILED_RUNS) {
                  const oldest = alertedFailedRuns.values().next().value;
                  if (oldest !== undefined) alertedFailedRuns.delete(oldest);
                }
                const shell = yield* shellOf(found.member.threadId);
                const reason =
                  shell?.lastError?.replace(/\s+/gu, " ").trim().slice(0, 240) || "turn failed";
                const isUsageLimit =
                  shell?.lastErrorClass === "usage_limit" ||
                  (shell?.lastError != null && USAGE_LIMIT_PATTERN.test(shell.lastError));
                const failureClass: AgySwarmMemberFailureClass = isUsageLimit
                  ? "usage_limit"
                  : "error";
                found.member.lastFailureClass = failureClass;
                found.member.lastFailureResetAt = shell?.usageLimitResetAt ?? null;
                const failoverTrigger = classifyFailoverError({
                  errorClass: shell?.lastErrorClass ?? undefined,
                  message: shell?.lastError ?? undefined,
                });
                const suppressForFallback = hasEligibleFallbackCandidate(
                  found.member,
                  failoverTrigger,
                );
                const alreadyQuotaAlerted =
                  isUsageLimit && quotaAlertedThreads.has(found.member.threadId);
                if (suppressForFallback || alreadyQuotaAlerted) {
                  // Tier-2 AgySwarmRecoveryService will auto-failover (or already posted the exhaustion alert); suppress duplicate [quota] spam.
                  yield* save(found.swarm);
                  metricsDirty = false;
                  stateDirty = false;
                } else if (found.member.role !== "coordinator") {
                  if (isUsageLimit) {
                    quotaAlertedThreads.add(found.member.threadId);
                  }
                  let alertText: string;
                  if (isUsageLimit) {
                    const resetSuffix =
                      shell?.usageLimitResetAt != null
                        ? ` (resets ${shell.usageLimitResetAt})`
                        : "";
                    const allProviders = yield* providers.getProviders.pipe(
                      Effect.orElseSucceed(() => []),
                    );
                    const altModels: string[] = [];
                    for (const provider of allProviders) {
                      if (!provider.enabled || !provider.installed) continue;
                      if (provider.instanceId === found.member.instanceId) continue;
                      const firstModel = provider.models.find((m) => m.isLegacy !== true);
                      if (firstModel !== undefined) {
                        altModels.push(`${provider.instanceId}/${firstModel.slug}`);
                        if (altModels.length >= 2) break;
                      }
                    }
                    const suggestionSuffix =
                      altModels.length > 0 ? ` (available: ${altModels.join(", ")})` : "";
                    alertText = `@coordinator [quota] ${found.member.name} hit a usage limit${resetSuffix}: ${reason}. Switch its model with t3_swarm{action:"model", name:"${found.member.name}", model:"...", resume:true}${suggestionSuffix}.`;
                  } else {
                    alertText = `@coordinator [error] ${found.member.name} failed: ${reason}. Check its thread, switch its model with t3_swarm{action:"model"}, or kill and replace it.`;
                  }
                  yield* appendAndDeliver(found.swarm, {
                    from: "system",
                    text: alertText,
                    channel: Board.MAIN_CHANNEL,
                    kind: "system",
                    now: yield* nowIso,
                  });
                  metricsDirty = false;
                  stateDirty = false;
                } else {
                  if (isUsageLimit) {
                    quotaAlertedThreads.add(found.member.threadId);
                  }
                  const resetSuffix =
                    shell?.usageLimitResetAt != null ? ` (resets ${shell.usageLimitResetAt})` : "";
                  yield* appendOrRefuse(found.swarm, {
                    from: "system",
                    text: isUsageLimit
                      ? `[quota] coordinator hit a usage limit${resetSuffix}: ${reason}. Switch coordinator's model in the Swarm panel to resume.`
                      : `[error] coordinator failed: ${reason}. Retry or switch coordinator's model in the Swarm panel.`,
                    channel: Board.MAIN_CHANNEL,
                    kind: "system",
                    now: yield* nowIso,
                  });
                  yield* save(found.swarm, { postsChanged: true });
                  metricsDirty = false;
                  stateDirty = false;
                }
              } else if (metricsDirty || stateDirty || dirtyMetricsSwarms.has(found.swarm.id)) {
                yield* save(found.swarm);
              }
              if (
                !isStopped &&
                !isCompactionRun &&
                found.member.role !== "coordinator" &&
                Board.isLive(found.member)
              ) {
                yield* auditPostTurnWorkspace(found.swarm, found.member).pipe(Effect.ignore);
              }
              if (
                (!isStopped || isCompactionRun) &&
                !(
                  found.member.role === "coordinator" && pendingCoordinatorWakes.has(found.swarm.id)
                )
              ) {
                yield* ring(found.swarm, found.member);
              }
              // If the last working worker just finished or a wake batch just completed,
              // flush any coalesced coordinator wake immediately.
              if (
                found.member.role !== "coordinator" &&
                pendingCoordinatorWakes.has(found.swarm.id) &&
                (batchCompleted ||
                  !(yield* hasOtherWorkingWorker(found.swarm, found.member.threadId)))
              ) {
                yield* cancelPendingCoordinatorWake(found.swarm.id);
                const coordinator = found.swarm.members.find(
                  (member) => member.role === "coordinator",
                );
                if (coordinator !== undefined) {
                  yield* ring(found.swarm, coordinator);
                }
              }
            }),
          ).pipe(
            Effect.catchCause((cause) =>
              Effect.logWarning("agy swarm turn-end ring failed", { cause }),
            ),
            Effect.forkIn(serviceScope),
            Effect.asVoid,
          );
        }),
      ),
    ),
  );

  const memberForThread = Effect.fn("AgySwarm.memberForThread")(function* (threadId: ThreadId) {
    const swarmId = byThread.get(threadId);
    if (swarmId === undefined) return null;
    const swarm = swarms.get(swarmId) ?? (yield* ensureSwarmLoaded(swarmId));
    if (swarm === undefined) return null;
    const member = Board.memberByThread(swarm, threadId);
    if (member === undefined) return null;
    const coordinator = swarm.members.find((candidate) => candidate.role === "coordinator");
    return {
      swarmId: swarm.id,
      memberName: member.name,
      role: member.role,
      readOnly: member.readOnly === true,
      botId: member.botId ?? null,
      coordinatorThreadId: coordinator !== undefined ? ThreadId.make(coordinator.threadId) : null,
    };
  });

  const initializeEscalatedSwarm: NonNullable<AgySwarmShape["initializeEscalatedSwarm"]> =
    Effect.fn("AgySwarm.initializeEscalatedSwarm")(function* (input) {
      return yield* withEnsuredSwarmLock(input.coordinatorThreadId, ({ swarm, member }) =>
        Effect.gen(function* () {
          const nextTitle = input.title.trim().slice(0, AGY_SWARM_TITLE_MAX_LENGTH) || swarm.title;
          swarm.title = nextTitle;
          swarm.kind = input.kind;
          swarm.originBotId = input.originBotId;
          swarm.originThreadId = input.originThreadId;
          const originBot = Option.isSome(botServiceOpt)
            ? yield* botServiceOpt.value
                .get({ id: input.originBotId })
                .pipe(Effect.orElseSucceed(() => null))
            : null;
          member.botId = input.originBotId;
          if (originBot !== null) {
            member.botName = originBot.name;
            member.botHandle = originBot.handle;
            member.botBeePersonality = originBot.bee ?? null;
          }
          swarm.plan = {
            goal: { title: nextTitle, line: input.goal },
            tasks: {},
            threads: [],
            strategy: input.strategy,
            dag: createInitialStrategyDagSkeleton(input.strategy, input.goal),
          };
          yield* recordSwarmBotThread({
            threadId: input.coordinatorThreadId,
            coordinatorThreadId: input.coordinatorThreadId,
            swarmId: swarm.id,
            memberName: Board.COORDINATOR,
            readOnly: false,
            createdAt: swarm.createdAt,
            botId: input.originBotId,
          });
          yield* save(swarm);
          return { swarmId: swarm.id, title: swarm.title };
        }),
      );
    });

  const applyConsolidationState = (
    swarm: Board.StoredSwarm,
    input: {
      readonly pendingConsolidationId?: string | null | undefined;
      readonly latestConsolidationId?: string | null | undefined;
    },
  ) => {
    if (input.pendingConsolidationId !== undefined) {
      if (input.pendingConsolidationId === null) {
        delete swarm.pendingConsolidationId;
      } else {
        swarm.pendingConsolidationId = input.pendingConsolidationId;
      }
    }
    if (input.latestConsolidationId !== undefined) {
      swarm.latestConsolidationId = input.latestConsolidationId;
    }
  };

  const setConsolidationState: NonNullable<AgySwarmShape["setConsolidationState"]> = Effect.fn(
    "AgySwarm.setConsolidationState",
  )(function* (threadId, input) {
    yield* withExistingSwarmLock(threadId, ({ swarm }) =>
      Effect.gen(function* () {
        applyConsolidationState(swarm, input);
        yield* save(swarm);
      }),
    );
  });

  const setConsolidationStateBySwarmId: NonNullable<
    AgySwarmShape["setConsolidationStateBySwarmId"]
  > = Effect.fn("AgySwarm.setConsolidationStateBySwarmId")(function* (swarmId, input) {
    if (!swarms.has(swarmId) && !knownSwarmFiles.has(swarmId)) return;
    yield* withSwarmLock(
      swarmId,
      Effect.gen(function* () {
        const swarm = yield* ensureSwarmLoaded(swarmId);
        if (swarm === undefined) return;
        applyConsolidationState(swarm, input);
        yield* save(swarm);
      }),
    ).pipe(Effect.ignore);
  });

  const getStoredSwarmForConsolidation: NonNullable<
    AgySwarmShape["getStoredSwarmForConsolidation"]
  > = Effect.fn("AgySwarm.getStoredSwarmForConsolidation")(function* (threadIdOrSwarmId) {
    const swarmId =
      byThread.get(threadIdOrSwarmId) ??
      (swarms.has(threadIdOrSwarmId) || knownSwarmFiles.has(threadIdOrSwarmId)
        ? threadIdOrSwarmId
        : undefined);
    if (swarmId === undefined) return null;
    return yield* withSwarmLock(
      swarmId,
      Effect.gen(function* (): Effect.fn.Return<SwarmConsolidationSourceData | null> {
        const swarm = yield* ensureSwarmLoaded(swarmId);
        if (swarm === undefined) return null;
        return {
          id: swarm.id,
          title: swarm.title,
          coordinatorThreadId: ThreadId.make(swarm.coordinatorThreadId),
          doneAt: swarm.doneAt,
          originBotId: swarm.originBotId ?? null,
          originThreadId: swarm.originThreadId ?? null,
          pendingConsolidationId: swarm.pendingConsolidationId ?? null,
          latestConsolidationId: swarm.latestConsolidationId ?? null,
          members: swarm.members.map((member) => ({
            name: member.name,
            threadId: ThreadId.make(member.threadId),
            role: member.role,
            botId: member.botId ?? null,
            botName: member.botName ?? null,
            botHandle: member.botHandle ?? null,
          })),
          posts: swarm.posts.map((post) => ({ ...post, mentions: [...post.mentions] })),
          plan: swarm.plan,
        };
      }),
    );
  });

  const subscribeSwarmCompleted = PubSub.subscribe(swarmCompletedPubSub);

  return {
    status,
    models,
    add,
    kill,
    land,
    landStructured,
    landBatch,
    setModel,
    setTitle,
    setPlan,
    channel,
    post,
    read,
    wait,
    pause,
    resume,
    redirect,
    worktreePreview,
    worktreeDiff,
    mutateDag,
    userPost,
    userKill,
    userRetry,
    userAdd,
    userSetModel,
    userPause,
    userResume,
    userRedirect,
    userLand,
    userLandBatch,
    userWorktreePreview,
    userWorktreeDiff,
    userMutateDag,
    userChannel,
    renameFromUi,
    loadPosts,
    snapshot,
    getFullSnapshot,
    changes,
    activeSnapshot,
    activeChanges,
    applyMemberFailover,
    recordRecoveryEvent,
    memberForThread,
    initializeEscalatedSwarm,
    setConsolidationState,
    setConsolidationStateBySwarmId,
    getStoredSwarmForConsolidation,
    subscribeSwarmCompleted,
  } satisfies AgySwarmShape;
});

export const makeLayer = (tuning?: AgySwarmTuning) => Layer.effect(AgySwarm, make(tuning));

export const layer = makeLayer();
