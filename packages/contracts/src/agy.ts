// Fork: Antigravity-style commands and the swarm board. Kept in one file so upstream merges
// touch only the `export *` line in index.ts.
import * as Schema from "effect/Schema";
import * as Rpc from "effect/rpc/Rpc";

import { EnvironmentAuthorizationError } from "./auth.ts";
import {
  BotId,
  IsoDateTime,
  NonNegativeInt,
  PositiveInt,
  ThreadId,
  TrimmedNonEmptyString,
} from "./baseSchemas.ts";
import { ModelSelection } from "./modelSelection.ts";

const NonNegativeFinite = Schema.Finite.check(Schema.isGreaterThanOrEqualTo(0));
const PositiveFinite = Schema.Finite.check(Schema.isGreaterThan(0));
const PercentageInt = Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 100 }));

export const AGY_FALLBACK_MODEL_CHAIN_MAX_LENGTH = 5;
export const AGY_BUDGET_WARNING_MIN_PCT = 50;
export const AGY_BUDGET_WARNING_MAX_PCT = 99;

const AGY_BOT_BUDGET_STATUSES = ["ok", "warning", "exceeded"] as const;
export const AgyBotBudgetStatus = Schema.Literals(AGY_BOT_BUDGET_STATUSES);
export type AgyBotBudgetStatus = typeof AgyBotBudgetStatus.Type;

export const AGY_FAILOVER_TRIGGERS = ["usage_limit", "rate_limit", "transient_error"] as const;
export const AgyFailoverTrigger = Schema.Literals(AGY_FAILOVER_TRIGGERS);
export type AgyFailoverTrigger = typeof AgyFailoverTrigger.Type;

export const AgyFallbackModelEntry = Schema.Struct({
  selection: ModelSelection,
  triggerOn: Schema.Array(AgyFailoverTrigger),
});
export type AgyFallbackModelEntry = typeof AgyFallbackModelEntry.Type;

export const AgyBudgetExceedAction = Schema.Literals(["warn", "pause_and_ask", "stop"]);
export type AgyBudgetExceedAction = typeof AgyBudgetExceedAction.Type;

export const AgyOperationalBudget = Schema.Struct({
  maxTokensPerRun: Schema.NullOr(PositiveInt),
  maxTurnsPerRun: Schema.NullOr(PositiveInt),
  maxDurationSec: Schema.NullOr(PositiveInt),
  maxDailyTokens: Schema.NullOr(PositiveInt),
  maxDailySpendUsd: Schema.NullOr(PositiveFinite),
  warningThresholdPct: Schema.Int.check(
    Schema.isBetween({
      minimum: AGY_BUDGET_WARNING_MIN_PCT,
      maximum: AGY_BUDGET_WARNING_MAX_PCT,
    }),
  ),
  onExceed: AgyBudgetExceedAction,
});
export type AgyOperationalBudget = typeof AgyOperationalBudget.Type;

export const AgySwarmMemberName = TrimmedNonEmptyString.check(
  Schema.isMaxLength(40),
  Schema.makeFilter((value) =>
    /^[a-z0-9][a-z0-9_-]*$/u.test(value)
      ? true
      : "A swarm member name is lowercase letters, digits, '-' and '_', starting with a letter or digit.",
  ),
);
export type AgySwarmMemberName = typeof AgySwarmMemberName.Type;

export const AgySwarmMemberRole = Schema.Literals(["coordinator", "worker"]);
export type AgySwarmMemberRole = typeof AgySwarmMemberRole.Type;

/** Live state, derived from the member's thread when a snapshot is read. */
export const AgySwarmMemberState = Schema.Literals([
  "working",
  "waiting",
  "needs-input",
  "stopped",
  "killed",
]);
export type AgySwarmMemberState = typeof AgySwarmMemberState.Type;

export const AgySwarmMetrics = Schema.Struct({
  turns: NonNegativeInt,
  inputTokens: NonNegativeInt,
  outputTokens: NonNegativeInt,
  cachedInputTokens: NonNegativeInt,
  reasoningTokens: NonNegativeInt,
  totalTokens: NonNegativeInt,
  lastContextTokens: Schema.optional(NonNegativeInt),
  maxContextTokens: Schema.optional(Schema.NullOr(NonNegativeInt)),
});
export type AgySwarmMetrics = typeof AgySwarmMetrics.Type;

export const BOT_BEE_ARCHETYPES = [
  "worker",
  "scout",
  "queen",
  "guard",
  "alchemist",
  "pollinator",
] as const;
export const BotBeeArchetype = Schema.Literals(BOT_BEE_ARCHETYPES);
export type BotBeeArchetype = typeof BotBeeArchetype.Type;

export const BOT_BEE_WING_TINTS = ["ice", "honey", "violet", "mint", "rose"] as const;
export const BotBeeWingTint = Schema.Literals(BOT_BEE_WING_TINTS);
export type BotBeeWingTint = typeof BotBeeWingTint.Type;

export const BotBeePersonality = Schema.Struct({
  archetype: BotBeeArchetype,
  wingTint: Schema.optional(BotBeeWingTint),
});
export type BotBeePersonality = typeof BotBeePersonality.Type;

export const AgySwarmMemberFailureClass = Schema.Literals(["usage_limit", "error"]);
export type AgySwarmMemberFailureClass = typeof AgySwarmMemberFailureClass.Type;

export const AgySwarmMember = Schema.Struct({
  name: Schema.String,
  threadId: ThreadId,
  role: AgySwarmMemberRole,
  addedBy: Schema.String,
  instanceId: Schema.NullOr(Schema.String),
  model: Schema.NullOr(Schema.String),
  workspace: Schema.Literals(["inherit", "worktree"]),
  worktreePath: Schema.optional(Schema.NullOr(Schema.String)),
  branch: Schema.optional(Schema.NullOr(Schema.String)),
  worktreeUnmergedCommits: Schema.optional(Schema.NullOr(NonNegativeInt)),
  worktreeDirty: Schema.optional(Schema.Boolean),
  owns: Schema.optional(Schema.Array(Schema.String)),
  canManage: Schema.optional(Schema.Boolean),
  readOnly: Schema.optional(Schema.Boolean),
  scratchDir: Schema.optional(Schema.NullOr(Schema.String)),
  channels: Schema.Array(Schema.String),
  brief: Schema.NullOr(Schema.String),
  createdAt: Schema.String,
  killedAt: Schema.NullOr(Schema.String),
  lastReadSeq: NonNegativeInt,
  lastPostSeq: Schema.NullOr(NonNegativeInt),
  state: AgySwarmMemberState,
  activity: Schema.NullOr(Schema.String),
  lastFailureClass: Schema.optional(Schema.NullOr(AgySwarmMemberFailureClass)),
  lastFailureResetAt: Schema.optional(Schema.NullOr(Schema.String)),
  metrics: Schema.optional(AgySwarmMetrics),
  reasoningEffort: Schema.optional(Schema.NullOr(Schema.String)),
  botId: Schema.optional(Schema.NullOr(BotId)),
  botName: Schema.optional(Schema.NullOr(Schema.String)),
  botHandle: Schema.optional(Schema.NullOr(Schema.String)),
  botBeePersonality: Schema.optional(Schema.NullOr(BotBeePersonality)),
  paused: Schema.optional(Schema.Boolean),
  fallbackModels: Schema.optional(
    Schema.Array(AgyFallbackModelEntry).check(
      Schema.isMaxLength(AGY_FALLBACK_MODEL_CHAIN_MAX_LENGTH),
    ),
  ),
  failoverCount: Schema.optional(NonNegativeInt),
  activeFailoverFrom: Schema.optional(Schema.NullOr(Schema.String)),
  budget: Schema.optional(Schema.NullOr(AgyOperationalBudget)),
  budgetStatus: Schema.optional(AgyBotBudgetStatus),
  estimatedCostUsd: Schema.optional(NonNegativeFinite),
  briefOmitted: Schema.optional(Schema.Boolean),
});
export type AgySwarmMember = typeof AgySwarmMember.Type;

export const AgySwarmPostKind = Schema.Literals(["post", "brief", "system", "stall"]);
export type AgySwarmPostKind = typeof AgySwarmPostKind.Type;

export const AgySwarmPost = Schema.Struct({
  seq: NonNegativeInt,
  from: Schema.String,
  text: Schema.String,
  mentions: Schema.Array(Schema.String),
  channel: Schema.String,
  kind: AgySwarmPostKind,
  createdAt: Schema.String,
  spillPath: Schema.optional(Schema.String),
});
export type AgySwarmPost = typeof AgySwarmPost.Type;

export const AgySwarmChannel = Schema.Struct({
  name: Schema.String,
  topic: Schema.String,
  createdBy: Schema.String,
  archived: Schema.Boolean,
});
export type AgySwarmChannel = typeof AgySwarmChannel.Type;

export const AgySwarmGateStatus = Schema.Literals(["pending", "running", "passed", "failed"]);
export type AgySwarmGateStatus = typeof AgySwarmGateStatus.Type;

export const AgySwarmIntegrityMode = Schema.Literals(["development", "demo", "benchmark"]);
export type AgySwarmIntegrityMode = typeof AgySwarmIntegrityMode.Type;

export const AgySwarmMilestoneStatus = Schema.Literals([
  "pending",
  "in_progress",
  "verifying",
  "passed",
  "blocked",
]);
export type AgySwarmMilestoneStatus = typeof AgySwarmMilestoneStatus.Type;

export const AgySwarmMilestoneGates = Schema.Struct({
  critic: Schema.optional(AgySwarmGateStatus),
  challenger: Schema.optional(AgySwarmGateStatus),
  auditor: Schema.optional(AgySwarmGateStatus),
});
export type AgySwarmMilestoneGates = typeof AgySwarmMilestoneGates.Type;

export const AgySwarmMilestone = Schema.Struct({
  id: Schema.String,
  title: Schema.String,
  status: AgySwarmMilestoneStatus,
  summary: Schema.optional(Schema.String),
  gates: Schema.optional(AgySwarmMilestoneGates),
});
export type AgySwarmMilestone = typeof AgySwarmMilestone.Type;

export const AgySwarmBoostRoundStatus = Schema.Literals(["running", "fixed", "clean", "blocked"]);
export type AgySwarmBoostRoundStatus = typeof AgySwarmBoostRoundStatus.Type;

export const AgySwarmBoostRound = Schema.Struct({
  round: NonNegativeInt,
  worker: Schema.String,
  status: AgySwarmBoostRoundStatus,
  summary: Schema.optional(Schema.String),
});
export type AgySwarmBoostRound = typeof AgySwarmBoostRound.Type;

export const AgySwarmArtifactRef = Schema.Struct({
  label: Schema.String,
  path: Schema.String,
});
export type AgySwarmArtifactRef = typeof AgySwarmArtifactRef.Type;

export const AgySwarmFinalAudit = Schema.Struct({
  status: AgySwarmGateStatus,
  summary: Schema.optional(Schema.String),
});
export type AgySwarmFinalAudit = typeof AgySwarmFinalAudit.Type;

export const AGY_SWARM_STRATEGY_MODES = [
  "coordinator_specialists",
  "fanout_fanin",
  "staged_pipeline",
  "adversarial",
] as const;
export const AgySwarmStrategyMode = Schema.Literals(AGY_SWARM_STRATEGY_MODES);
export type AgySwarmStrategyMode = typeof AgySwarmStrategyMode.Type;

export const AGY_SWARM_TASK_NODE_STATUSES = [
  "pending",
  "ready",
  "in_progress",
  "blocked",
  "review",
  "done",
  "failed",
  "cancelled",
] as const;
export const AgySwarmTaskNodeStatus = Schema.Literals(AGY_SWARM_TASK_NODE_STATUSES);
export type AgySwarmTaskNodeStatus = typeof AgySwarmTaskNodeStatus.Type;

export const AgySwarmTaskNode = Schema.Struct({
  id: TrimmedNonEmptyString,
  title: TrimmedNonEmptyString.check(Schema.isMaxLength(200)),
  description: Schema.optional(Schema.String),
  status: AgySwarmTaskNodeStatus,
  owner: Schema.NullOr(AgySwarmMemberName),
  botId: Schema.optional(BotId),
  dependsOn: Schema.Array(TrimmedNonEmptyString),
  owns: Schema.Array(TrimmedNonEmptyString),
  deliverable: Schema.optional(Schema.String),
  worktreeBranch: Schema.optional(Schema.String),
  blockedReason: Schema.optional(Schema.String),
  verificationEvidence: Schema.optional(Schema.String),
  stage: Schema.optional(Schema.String),
  startedAt: Schema.optional(IsoDateTime),
  completedAt: Schema.optional(IsoDateTime),
});
export type AgySwarmTaskNode = typeof AgySwarmTaskNode.Type;

export const AgySwarmOwnershipConflict = Schema.Struct({
  pathA: Schema.String,
  pathB: Schema.String,
  taskIds: Schema.Array(Schema.String),
  owners: Schema.Array(AgySwarmMemberName),
  resolvedByWorktree: Schema.Boolean,
});
export type AgySwarmOwnershipConflict = typeof AgySwarmOwnershipConflict.Type;

export const AgySwarmTaskGraph = Schema.Struct({
  nodes: Schema.Array(AgySwarmTaskNode),
  ownershipConflicts: Schema.Array(AgySwarmOwnershipConflict),
  progressPercent: PercentageInt,
});
export type AgySwarmTaskGraph = typeof AgySwarmTaskGraph.Type;

export const AGY_SWARM_TIMELINE_EVENT_KINDS = [
  "diff_landed",
  "artifact",
  "screenshot",
  "decision",
  "gate",
  "failover",
  "recovery",
] as const;
export const AgySwarmTimelineEventKind = Schema.Literals(AGY_SWARM_TIMELINE_EVENT_KINDS);
export type AgySwarmTimelineEventKind = typeof AgySwarmTimelineEventKind.Type;

export const AgySwarmTimelineEvent = Schema.Struct({
  id: Schema.optional(TrimmedNonEmptyString),
  kind: AgySwarmTimelineEventKind,
  title: Schema.String,
  summary: Schema.optional(Schema.String),
  member: Schema.optional(Schema.String),
  path: Schema.optional(Schema.String),
  at: IsoDateTime,
});
export type AgySwarmTimelineEvent = typeof AgySwarmTimelineEvent.Type;

export const AGY_SWARM_EXECUTIVE_SUMMARY_STATUSES = [
  "in_progress",
  "completed",
  "partial",
  "blocked",
] as const;
export const AgySwarmExecutiveSummaryStatus = Schema.Literals(AGY_SWARM_EXECUTIVE_SUMMARY_STATUSES);
export type AgySwarmExecutiveSummaryStatus = typeof AgySwarmExecutiveSummaryStatus.Type;

export const AgySwarmExecutiveSummary = Schema.Struct({
  status: AgySwarmExecutiveSummaryStatus,
  headline: Schema.String,
  filesChanged: NonNegativeInt,
  insertions: NonNegativeInt,
  deletions: NonNegativeInt,
  commitsLanded: NonNegativeInt,
  verificationEvidence: Schema.Array(Schema.String),
  keyDecisions: Schema.Array(Schema.String),
  openIssues: Schema.Array(Schema.String),
  artifacts: Schema.Array(AgySwarmArtifactRef),
  generatedAt: IsoDateTime,
});
export type AgySwarmExecutiveSummary = typeof AgySwarmExecutiveSummary.Type;

export const AgySwarmPlanBudgets = Schema.Struct({
  swarm: Schema.optional(AgyOperationalBudget),
  defaultWorker: Schema.optional(AgyOperationalBudget),
});
export type AgySwarmPlanBudgets = typeof AgySwarmPlanBudgets.Type;

export const AgySwarmPlan = Schema.Struct({
  goal: Schema.Struct({ title: Schema.String, line: Schema.String }),
  tasks: Schema.Record(Schema.String, Schema.String),
  threads: Schema.Array(
    Schema.Struct({
      id: Schema.String,
      title: Schema.String,
      goal: Schema.String,
      tasks: Schema.Array(Schema.String),
    }),
  ),
  mode: Schema.optional(Schema.String),
  integrityMode: Schema.optional(AgySwarmIntegrityMode),
  projectDir: Schema.optional(Schema.String),
  artifacts: Schema.optional(Schema.Array(AgySwarmArtifactRef)),
  milestones: Schema.optional(Schema.Array(AgySwarmMilestone)),
  rounds: Schema.optional(Schema.Array(AgySwarmBoostRound)),
  finalAudit: Schema.optional(AgySwarmFinalAudit),
  strategy: Schema.optional(AgySwarmStrategyMode),
  dag: Schema.optional(AgySwarmTaskGraph),
  budgets: Schema.optional(AgySwarmPlanBudgets),
  timeline: Schema.optional(Schema.Array(AgySwarmTimelineEvent)),
  executiveSummary: Schema.optional(AgySwarmExecutiveSummary),
});
export type AgySwarmPlan = typeof AgySwarmPlan.Type;

export const AgySwarmKind = Schema.Literals(["swarm", "boost", "teamwork"]);
export type AgySwarmKind = typeof AgySwarmKind.Type;

export const AgySwarmWakePolicy = Schema.Literals(["each", "batch_done"]);
export type AgySwarmWakePolicy = typeof AgySwarmWakePolicy.Type;

export const AgySwarmSnapshot = Schema.Struct({
  id: Schema.String,
  kind: AgySwarmKind,
  title: Schema.String,
  coordinatorThreadId: ThreadId,
  createdAt: Schema.String,
  doneAt: Schema.NullOr(Schema.String),
  plan: Schema.NullOr(AgySwarmPlan),
  channels: Schema.Array(AgySwarmChannel),
  members: Schema.Array(AgySwarmMember),
  posts: Schema.Array(AgySwarmPost),
  /** True on unchanged-head or incremental-delta updates when full `posts` was omitted. */
  postsOmitted: Schema.optional(Schema.Boolean),
  head: NonNegativeInt,
  totalPostCount: Schema.optional(NonNegativeInt),
  oldestIncludedSeq: Schema.optional(NonNegativeInt),
  metrics: Schema.optional(AgySwarmMetrics),
  originBotId: Schema.optional(Schema.NullOr(BotId)),
  originThreadId: Schema.optional(Schema.NullOr(ThreadId)),
  postsDelta: Schema.optional(Schema.Array(AgySwarmPost)),
  postsBaseHead: Schema.optional(NonNegativeInt),
  pendingConsolidationId: Schema.optional(Schema.String),
  latestConsolidationId: Schema.optional(Schema.NullOr(TrimmedNonEmptyString)),
});
export type AgySwarmSnapshot = typeof AgySwarmSnapshot.Type;

export class AgySwarmRequestError extends Schema.TaggedError<AgySwarmRequestError>()(
  "AgySwarmRequestError",
  {
    message: Schema.String,
  },
) {}

export const AgySwarmGetInput = Schema.Struct({ threadId: ThreadId });
export type AgySwarmGetInput = typeof AgySwarmGetInput.Type;

/** Null when the thread belongs to no swarm. */
export const AgySwarmGetResult = Schema.NullOr(AgySwarmSnapshot);
export type AgySwarmGetResult = typeof AgySwarmGetResult.Type;

export const AgySwarmPostInput = Schema.Struct({
  threadId: ThreadId,
  text: TrimmedNonEmptyString,
  channel: Schema.optional(Schema.String),
});
export type AgySwarmPostInput = typeof AgySwarmPostInput.Type;

export const AgySwarmPostResult = Schema.Struct({
  seq: NonNegativeInt,
  mentions: Schema.Array(Schema.String),
  note: Schema.optional(Schema.String),
});
export type AgySwarmPostResult = typeof AgySwarmPostResult.Type;

export const AgySwarmKillInput = Schema.Struct({
  threadId: ThreadId,
  name: TrimmedNonEmptyString,
  force: Schema.optional(Schema.Boolean),
});
export type AgySwarmKillInput = typeof AgySwarmKillInput.Type;

export const AgySwarmRetryInput = Schema.Struct({
  threadId: ThreadId,
  name: TrimmedNonEmptyString,
  message: Schema.optional(Schema.String),
});
export type AgySwarmRetryInput = typeof AgySwarmRetryInput.Type;

export const AgySwarmAddInput = Schema.Struct({
  threadId: ThreadId,
  name: AgySwarmMemberName,
  brief: TrimmedNonEmptyString,
  model: Schema.optional(Schema.String),
  reasoningEffort: Schema.optional(Schema.String),
  workspace: Schema.optional(Schema.Literals(["inherit", "worktree"])),
  channels: Schema.optional(Schema.Array(Schema.String)),
  owns: Schema.optional(Schema.Array(Schema.String)),
  readOnly: Schema.optional(Schema.Boolean),
  manager: Schema.optional(Schema.Boolean),
  botId: Schema.optional(BotId),
  fork: Schema.optional(TrimmedNonEmptyString),
  fallbackModels: Schema.optional(
    Schema.Array(AgyFallbackModelEntry).check(
      Schema.isMaxLength(AGY_FALLBACK_MODEL_CHAIN_MAX_LENGTH),
    ),
  ),
  budget: Schema.optional(AgyOperationalBudget),
  taskNodeIds: Schema.optional(Schema.Array(TrimmedNonEmptyString)),
});
export type AgySwarmAddInput = typeof AgySwarmAddInput.Type;

export const AGY_SWARM_TITLE_MAX_LENGTH = 120;

export const AgySwarmRenameInput = Schema.Struct({
  threadId: ThreadId,
  title: TrimmedNonEmptyString.check(Schema.isMaxLength(AGY_SWARM_TITLE_MAX_LENGTH)),
});
export type AgySwarmRenameInput = typeof AgySwarmRenameInput.Type;

export const AgySwarmRenameResult = Schema.Struct({
  title: Schema.String,
});
export type AgySwarmRenameResult = typeof AgySwarmRenameResult.Type;

export const AgySwarmActionResult = Schema.Struct({
  message: Schema.String,
});
export type AgySwarmActionResult = typeof AgySwarmActionResult.Type;

export const AgySwarmLoadPostsInput = Schema.Struct({
  threadId: ThreadId,
  beforeSeq: NonNegativeInt,
  limit: Schema.optional(NonNegativeInt),
});
export type AgySwarmLoadPostsInput = typeof AgySwarmLoadPostsInput.Type;

export const AgySwarmLoadPostsResult = Schema.Struct({
  posts: Schema.Array(AgySwarmPost),
  hasMore: Schema.Boolean,
});
export type AgySwarmLoadPostsResult = typeof AgySwarmLoadPostsResult.Type;

/** Coordinator thread currently running an active swarm with at least one working worker. */
export const AgyActiveSwarm = Schema.Struct({
  threadId: ThreadId,
  startedAt: Schema.String,
});
export type AgyActiveSwarm = typeof AgyActiveSwarm.Type;

export const AgyActiveSwarmsSnapshot = Schema.Struct({
  active: Schema.Array(AgyActiveSwarm),
});
export type AgyActiveSwarmsSnapshot = typeof AgyActiveSwarmsSnapshot.Type;

export const AgySwarmSnapshotInput = Schema.Struct({
  threadId: ThreadId,
});
export type AgySwarmSnapshotInput = typeof AgySwarmSnapshotInput.Type;

export const AgySwarmSetModelInput = Schema.Struct({
  threadId: ThreadId,
  name: AgySwarmMemberName,
  model: TrimmedNonEmptyString,
  reasoningEffort: Schema.optional(Schema.String),
  resume: Schema.optional(Schema.Boolean),
  stopIfWorking: Schema.optional(Schema.Boolean),
});
export type AgySwarmSetModelInput = typeof AgySwarmSetModelInput.Type;

export const AgySwarmPauseInput = Schema.Struct({
  threadId: ThreadId,
  name: Schema.optional(AgySwarmMemberName),
  reason: Schema.optional(Schema.String),
});
export type AgySwarmPauseInput = typeof AgySwarmPauseInput.Type;

export const AgySwarmResumeInput = Schema.Struct({
  threadId: ThreadId,
  name: Schema.optional(AgySwarmMemberName),
  message: Schema.optional(Schema.String),
});
export type AgySwarmResumeInput = typeof AgySwarmResumeInput.Type;

export const AgySwarmRedirectInput = Schema.Struct({
  threadId: ThreadId,
  name: AgySwarmMemberName,
  instruction: TrimmedNonEmptyString,
  channel: Schema.optional(Schema.String),
});
export type AgySwarmRedirectInput = typeof AgySwarmRedirectInput.Type;

export const AGY_SWARM_LAND_STRATEGIES = ["merge", "squash", "cherry-pick"] as const;
export const AgySwarmLandStrategy = Schema.Literals(AGY_SWARM_LAND_STRATEGIES);
export type AgySwarmLandStrategy = typeof AgySwarmLandStrategy.Type;

export const AgySwarmLandInput = Schema.Struct({
  threadId: ThreadId,
  name: AgySwarmMemberName,
  strategy: Schema.optional(AgySwarmLandStrategy),
  killAfter: Schema.optional(Schema.Boolean),
});
export type AgySwarmLandInput = typeof AgySwarmLandInput.Type;

export const AgySwarmLandResult = Schema.Struct({
  landed: Schema.Boolean,
  commitHash: Schema.optional(Schema.String),
  strategy: AgySwarmLandStrategy,
  conflicts: Schema.optional(Schema.Array(Schema.String)),
  message: Schema.String,
});
export type AgySwarmLandResult = typeof AgySwarmLandResult.Type;

export const AgySwarmLandBatchInput = Schema.Struct({
  threadId: ThreadId,
  names: Schema.Array(AgySwarmMemberName).check(Schema.isMinLength(1)),
  strategy: Schema.optional(AgySwarmLandStrategy),
  killAfter: Schema.optional(Schema.Boolean),
  stopOnConflict: Schema.optional(Schema.Boolean),
});
export type AgySwarmLandBatchInput = typeof AgySwarmLandBatchInput.Type;

export const AgySwarmLandBatchItemResult = Schema.Struct({
  name: AgySwarmMemberName,
  landed: Schema.Boolean,
  skipped: Schema.optional(Schema.Boolean),
  commitHash: Schema.optional(Schema.String),
  strategy: AgySwarmLandStrategy,
  conflicts: Schema.optional(Schema.Array(Schema.String)),
  message: Schema.String,
});
export type AgySwarmLandBatchItemResult = typeof AgySwarmLandBatchItemResult.Type;

export const AgySwarmLandBatchResult = Schema.Struct({
  landedNames: Schema.Array(AgySwarmMemberName),
  failedName: Schema.optional(Schema.NullOr(AgySwarmMemberName)),
  skippedNames: Schema.Array(AgySwarmMemberName),
  results: Schema.Array(AgySwarmLandBatchItemResult),
  message: Schema.String,
});
export type AgySwarmLandBatchResult = typeof AgySwarmLandBatchResult.Type;

export const AgySwarmWorktreePreviewInput = Schema.Struct({
  threadId: ThreadId,
  names: Schema.optional(Schema.Array(AgySwarmMemberName)),
  strategy: Schema.optional(AgySwarmLandStrategy),
});
export type AgySwarmWorktreePreviewInput = typeof AgySwarmWorktreePreviewInput.Type;

export const AgySwarmWorktreeDiffStat = Schema.Struct({
  filesChanged: NonNegativeInt,
  insertions: NonNegativeInt,
  deletions: NonNegativeInt,
});
export type AgySwarmWorktreeDiffStat = typeof AgySwarmWorktreeDiffStat.Type;

export const AGY_SWARM_WORKTREE_PREVIEW_METHODS = [
  "merge-tree",
  "temp-worktree",
  "skipped",
] as const;
export const AgySwarmWorktreePreviewMethod = Schema.Literals(AGY_SWARM_WORKTREE_PREVIEW_METHODS);
export type AgySwarmWorktreePreviewMethod = typeof AgySwarmWorktreePreviewMethod.Type;

export const AgySwarmWorktreePreviewItem = Schema.Struct({
  name: AgySwarmMemberName,
  branch: Schema.String,
  worktreePath: Schema.String,
  baseBranch: Schema.String,
  aheadCommits: NonNegativeInt,
  dirty: Schema.Boolean,
  dirtyFiles: Schema.Array(Schema.String),
  coordinatorDirty: Schema.Boolean,
  coordinatorDirtyFiles: Schema.Array(Schema.String),
  clean: Schema.Boolean,
  conflicts: Schema.Array(Schema.String),
  diffStat: AgySwarmWorktreeDiffStat,
  previewMethod: AgySwarmWorktreePreviewMethod,
  error: Schema.optional(Schema.String),
});
export type AgySwarmWorktreePreviewItem = typeof AgySwarmWorktreePreviewItem.Type;

export const AgySwarmWorktreePreviewResult = Schema.Struct({
  coordinatorDirty: Schema.Boolean,
  coordinatorDirtyFiles: Schema.Array(Schema.String),
  items: Schema.Array(AgySwarmWorktreePreviewItem),
});
export type AgySwarmWorktreePreviewResult = typeof AgySwarmWorktreePreviewResult.Type;

export const AgySwarmWorktreeDiffInput = Schema.Struct({
  threadId: ThreadId,
  name: AgySwarmMemberName,
  maxBytes: Schema.optional(PositiveInt),
});
export type AgySwarmWorktreeDiffInput = typeof AgySwarmWorktreeDiffInput.Type;

export const AgySwarmWorktreeDiffFile = Schema.Struct({
  path: Schema.String,
  status: Schema.String,
  additions: NonNegativeInt,
  deletions: NonNegativeInt,
});
export type AgySwarmWorktreeDiffFile = typeof AgySwarmWorktreeDiffFile.Type;

export const AgySwarmWorktreeDiffResult = Schema.Struct({
  name: AgySwarmMemberName,
  branch: Schema.String,
  baseRef: Schema.String,
  files: Schema.Array(AgySwarmWorktreeDiffFile),
  diff: Schema.String,
  truncated: Schema.Boolean,
  dirty: Schema.Boolean,
  dirtyFiles: Schema.Array(Schema.String),
});
export type AgySwarmWorktreeDiffResult = typeof AgySwarmWorktreeDiffResult.Type;

export const AgySwarmDagNodeInput = Schema.Struct({
  id: TrimmedNonEmptyString,
  title: TrimmedNonEmptyString.check(Schema.isMaxLength(200)),
  description: Schema.optional(Schema.String),
  status: Schema.optional(AgySwarmTaskNodeStatus),
  owner: Schema.optional(Schema.NullOr(AgySwarmMemberName)),
  botId: Schema.optional(Schema.NullOr(BotId)),
  dependsOn: Schema.optional(Schema.Array(TrimmedNonEmptyString)),
  owns: Schema.optional(Schema.Array(TrimmedNonEmptyString)),
  deliverable: Schema.optional(Schema.String),
  worktreeBranch: Schema.optional(Schema.String),
  blockedReason: Schema.optional(Schema.String),
  verificationEvidence: Schema.optional(Schema.String),
  stage: Schema.optional(Schema.String),
});
export type AgySwarmDagNodeInput = typeof AgySwarmDagNodeInput.Type;

export const AgySwarmDagMutation = Schema.Union([
  Schema.Struct({
    kind: Schema.Literal("upsert_node"),
    node: AgySwarmDagNodeInput,
  }),
  Schema.Struct({
    kind: Schema.Literal("update_status"),
    nodeId: TrimmedNonEmptyString,
    status: AgySwarmTaskNodeStatus,
    blockedReason: Schema.optional(Schema.NullOr(Schema.String)),
    verificationEvidence: Schema.optional(Schema.NullOr(Schema.String)),
  }),
  Schema.Struct({
    kind: Schema.Literal("reassign"),
    nodeId: TrimmedNonEmptyString,
    owner: Schema.NullOr(AgySwarmMemberName),
    botId: Schema.optional(Schema.NullOr(BotId)),
  }),
  Schema.Struct({
    kind: Schema.Literal("unblock"),
    nodeId: TrimmedNonEmptyString,
    note: Schema.optional(Schema.String),
  }),
  Schema.Struct({
    kind: Schema.Literal("remove_node"),
    nodeId: TrimmedNonEmptyString,
  }),
  Schema.Struct({
    kind: Schema.Literal("replace_dag"),
    nodes: Schema.Array(AgySwarmDagNodeInput),
  }),
]);
export type AgySwarmDagMutation = typeof AgySwarmDagMutation.Type;

export const AgySwarmMutateDagInput = Schema.Struct({
  threadId: ThreadId,
  mutation: AgySwarmDagMutation,
});
export type AgySwarmMutateDagInput = typeof AgySwarmMutateDagInput.Type;

export const AgySwarmMutateDagResult = Schema.Struct({
  dag: AgySwarmTaskGraph,
  message: Schema.String,
});
export type AgySwarmMutateDagResult = typeof AgySwarmMutateDagResult.Type;

export const AgySwarmUpdateBudgetsInput = Schema.Struct({
  threadId: ThreadId,
  swarm: Schema.optional(Schema.NullOr(AgyOperationalBudget)),
  defaultWorker: Schema.optional(Schema.NullOr(AgyOperationalBudget)),
  memberBudgets: Schema.optional(Schema.Record(Schema.String, Schema.NullOr(AgyOperationalBudget))),
  resetExceeded: Schema.optional(Schema.Boolean),
});
export type AgySwarmUpdateBudgetsInput = typeof AgySwarmUpdateBudgetsInput.Type;

export const AGY_SWARM_CHANNEL_OPS = ["create", "archive"] as const;
export const AgySwarmChannelOp = Schema.Literals(AGY_SWARM_CHANNEL_OPS);
export type AgySwarmChannelOp = typeof AgySwarmChannelOp.Type;

export const AgySwarmChannelInput = Schema.Struct({
  threadId: ThreadId,
  op: AgySwarmChannelOp,
  channel: TrimmedNonEmptyString,
  topic: Schema.optional(Schema.String),
});
export type AgySwarmChannelInput = typeof AgySwarmChannelInput.Type;

export const AGY_WS_METHODS = {
  swarmSubscribe: "agy.swarm.subscribe",
  swarmActiveSubscribe: "agy.swarm.activeSubscribe",
  swarmPost: "agy.swarm.post",
  swarmKill: "agy.swarm.kill",
  swarmRetry: "agy.swarm.retry",
  swarmAdd: "agy.swarm.add",
  swarmRename: "agy.swarm.rename",
  swarmLoadPosts: "agy.swarm.loadPosts",
  swarmSnapshot: "agy.swarm.snapshot",
  swarmSetModel: "agy.swarm.setModel",
  swarmPause: "agy.swarm.pause",
  swarmResume: "agy.swarm.resume",
  swarmRedirect: "agy.swarm.redirect",
  swarmLand: "agy.swarm.land",
  swarmLandBatch: "agy.swarm.landBatch",
  swarmWorktreePreview: "agy.swarm.worktreePreview",
  swarmWorktreeDiff: "agy.swarm.worktreeDiff",
  swarmMutateDag: "agy.swarm.mutateDag",
  swarmUpdateBudgets: "agy.swarm.updateBudgets",
  swarmChannel: "agy.swarm.channel",
  swarmDistillLearnings: "agy.swarm.distillLearnings",
  swarmApplyLearnings: "agy.swarm.applyLearnings",
} as const;

const AgySwarmRpcError = Schema.Union([AgySwarmRequestError, EnvironmentAuthorizationError]);

/** Emits the swarm of a thread (as coordinator or member) now and on every change. */
export const AgyWsSwarmSubscribeRpc = Rpc.make(AGY_WS_METHODS.swarmSubscribe, {
  payload: AgySwarmGetInput,
  success: AgySwarmGetResult,
  error: EnvironmentAuthorizationError,
  stream: true,
});

/** Emits active coordinator threads (with live working workers) across the environment. */
export const AgyWsSwarmActiveSubscribeRpc = Rpc.make(AGY_WS_METHODS.swarmActiveSubscribe, {
  payload: Schema.Struct({}),
  success: AgyActiveSwarmsSnapshot,
  error: EnvironmentAuthorizationError,
  stream: true,
});

export const AgyWsSwarmPostRpc = Rpc.make(AGY_WS_METHODS.swarmPost, {
  payload: AgySwarmPostInput,
  success: AgySwarmPostResult,
  error: AgySwarmRpcError,
});

export const AgyWsSwarmKillRpc = Rpc.make(AGY_WS_METHODS.swarmKill, {
  payload: AgySwarmKillInput,
  success: AgySwarmActionResult,
  error: AgySwarmRpcError,
});

export const AgyWsSwarmRetryRpc = Rpc.make(AGY_WS_METHODS.swarmRetry, {
  payload: AgySwarmRetryInput,
  success: AgySwarmActionResult,
  error: AgySwarmRpcError,
});

export const AgyWsSwarmAddRpc = Rpc.make(AGY_WS_METHODS.swarmAdd, {
  payload: AgySwarmAddInput,
  success: AgySwarmActionResult,
  error: AgySwarmRpcError,
});

export const AgyWsSwarmRenameRpc = Rpc.make(AGY_WS_METHODS.swarmRename, {
  payload: AgySwarmRenameInput,
  success: AgySwarmRenameResult,
  error: AgySwarmRpcError,
});

export const AgyWsSwarmLoadPostsRpc = Rpc.make(AGY_WS_METHODS.swarmLoadPosts, {
  payload: AgySwarmLoadPostsInput,
  success: AgySwarmLoadPostsResult,
  error: AgySwarmRpcError,
});

export const AgyWsSwarmSnapshotRpc = Rpc.make(AGY_WS_METHODS.swarmSnapshot, {
  payload: AgySwarmSnapshotInput,
  success: AgySwarmGetResult,
  error: AgySwarmRpcError,
});

export const AgyWsSwarmSetModelRpc = Rpc.make(AGY_WS_METHODS.swarmSetModel, {
  payload: AgySwarmSetModelInput,
  success: AgySwarmActionResult,
  error: AgySwarmRpcError,
});

export const AgyWsSwarmPauseRpc = Rpc.make(AGY_WS_METHODS.swarmPause, {
  payload: AgySwarmPauseInput,
  success: AgySwarmActionResult,
  error: AgySwarmRpcError,
});

export const AgyWsSwarmResumeRpc = Rpc.make(AGY_WS_METHODS.swarmResume, {
  payload: AgySwarmResumeInput,
  success: AgySwarmActionResult,
  error: AgySwarmRpcError,
});

export const AgyWsSwarmRedirectRpc = Rpc.make(AGY_WS_METHODS.swarmRedirect, {
  payload: AgySwarmRedirectInput,
  success: AgySwarmActionResult,
  error: AgySwarmRpcError,
});

export const AgyWsSwarmLandRpc = Rpc.make(AGY_WS_METHODS.swarmLand, {
  payload: AgySwarmLandInput,
  success: AgySwarmLandResult,
  error: AgySwarmRpcError,
});

export const AgyWsSwarmLandBatchRpc = Rpc.make(AGY_WS_METHODS.swarmLandBatch, {
  payload: AgySwarmLandBatchInput,
  success: AgySwarmLandBatchResult,
  error: AgySwarmRpcError,
});

export const AgyWsSwarmWorktreePreviewRpc = Rpc.make(AGY_WS_METHODS.swarmWorktreePreview, {
  payload: AgySwarmWorktreePreviewInput,
  success: AgySwarmWorktreePreviewResult,
  error: AgySwarmRpcError,
});

export const AgyWsSwarmWorktreeDiffRpc = Rpc.make(AGY_WS_METHODS.swarmWorktreeDiff, {
  payload: AgySwarmWorktreeDiffInput,
  success: AgySwarmWorktreeDiffResult,
  error: AgySwarmRpcError,
});

export const AgyWsSwarmMutateDagRpc = Rpc.make(AGY_WS_METHODS.swarmMutateDag, {
  payload: AgySwarmMutateDagInput,
  success: AgySwarmMutateDagResult,
  error: AgySwarmRpcError,
});

export const AgyWsSwarmUpdateBudgetsRpc = Rpc.make(AGY_WS_METHODS.swarmUpdateBudgets, {
  payload: AgySwarmUpdateBudgetsInput,
  success: AgySwarmActionResult,
  error: AgySwarmRpcError,
});

export const AgyWsSwarmChannelRpc = Rpc.make(AGY_WS_METHODS.swarmChannel, {
  payload: AgySwarmChannelInput,
  success: AgySwarmActionResult,
  error: AgySwarmRpcError,
});

// Slash commands the fork adds. A command a provider or upstream T3 already offers under the
// same name wins: the menu hides the fork's entry and the server leaves the text alone. The board
// commands are the exception (see AGY_BOARD_COMMANDS).
export const AGY_PROMPT_COMMANDS = [
  "plan",
  "grill-me",
  "boost",
  "swarm",
  "teamwork",
  "goal",
  "learn",
  "browser",
  "schedule",
  "run-workflow",
] as const;
export type AgyPromptCommand = (typeof AGY_PROMPT_COMMANDS)[number];

/**
 * Commands that run on the swarm board. A provider's own swarm runs where T3 cannot show it (in
 * Antigravity's app pane, say), so the fork's version runs on every provider and a provider
 * command with the same name is hidden.
 */
export const AGY_BOARD_COMMANDS: ReadonlyArray<AgyPromptCommand> = ["swarm", "boost", "teamwork"];

export const isAgyBoardCommandName = (name: string): boolean => {
  const first = name.trim().toLowerCase().split(/\s+/u)[0] ?? "";
  return AGY_BOARD_COMMANDS.some((command) => command === first);
};

export const AGY_UI_COMMANDS = [
  "swarm board",
  "diff",
  "rename",
  "fork",
  "rewind",
  "settings",
  "keybindings",
  "mcp",
  "skills",
  "usage",
  "context",
  "effort",
  "new",
  "resume",
  "copy",
  "help",
] as const;
export type AgyUiCommand = (typeof AGY_UI_COMMANDS)[number];

export interface AgyCommandInfo {
  readonly name: string;
  readonly argumentHint: string | null;
  readonly description: string;
  readonly kind: "prompt" | "ui";
}

export const AGY_COMMANDS: ReadonlyArray<AgyCommandInfo> = [
  {
    name: "plan",
    argumentHint: "[task]",
    kind: "prompt",
    description: "Explore, clarify, and draft a reviewable implementation plan before editing",
  },
  {
    name: "grill-me",
    argumentHint: "[task]",
    kind: "prompt",
    description: "Get interviewed one question at a time, with a recommended answer each",
  },
  {
    name: "boost",
    argumentHint: "<task>",
    kind: "prompt",
    description: "Multi-agent deep reasoning: solve, challenge, fix, and verify in rounds",
  },
  {
    name: "swarm",
    argumentHint: "<task>",
    kind: "prompt",
    description: "Named workers and a verifier coordinating on a shared message board",
  },
  {
    name: "teamwork",
    argumentHint: "<goal>",
    kind: "prompt",
    description: "Scoping interview, then a team with milestone review gates",
  },
  {
    name: "goal",
    argumentHint: "<objective>",
    kind: "prompt",
    description: "Work autonomously until the goal is verified complete",
  },
  {
    name: "learn",
    argumentHint: "[instruction]",
    kind: "prompt",
    description: "Turn this session's corrections into a rule or skill you approve",
  },
  {
    name: "browser",
    argumentHint: "<task>",
    kind: "prompt",
    description: "Hand browsing, UI checks, and screenshots to a browser subagent",
  },
  {
    name: "schedule",
    argumentHint: "<when> <task>",
    kind: "prompt",
    description: "Wake the agent later in this thread, once or on a schedule",
  },
  {
    name: "run-workflow",
    argumentHint: "<task>",
    kind: "prompt",
    description: "Write and run a workflow that orchestrates many agents",
  },
  {
    name: "swarm board",
    argumentHint: null,
    kind: "ui",
    description: "Open the live swarm board",
  },
  { name: "diff", argumentHint: null, kind: "ui", description: "Open the diff viewer" },
  { name: "rename", argumentHint: "<name>", kind: "ui", description: "Rename this thread" },
  { name: "fork", argumentHint: null, kind: "ui", description: "Fork this thread" },
  {
    name: "rewind",
    argumentHint: null,
    kind: "ui",
    description: "Roll the conversation back to an earlier message",
  },
  { name: "settings", argumentHint: null, kind: "ui", description: "Open settings" },
  { name: "keybindings", argumentHint: null, kind: "ui", description: "Edit keyboard shortcuts" },
  { name: "mcp", argumentHint: null, kind: "ui", description: "Manage MCP servers" },
  { name: "skills", argumentHint: null, kind: "ui", description: "Browse skills" },
  { name: "usage", argumentHint: null, kind: "ui", description: "Show model usage limits" },
  { name: "context", argumentHint: null, kind: "ui", description: "Show context window usage" },
  { name: "effort", argumentHint: null, kind: "ui", description: "Set reasoning effort" },
  { name: "new", argumentHint: null, kind: "ui", description: "Start a new thread" },
  { name: "resume", argumentHint: null, kind: "ui", description: "Find and reopen a thread" },
  { name: "copy", argumentHint: null, kind: "ui", description: "Copy the last response" },
  { name: "help", argumentHint: null, kind: "ui", description: "List the available commands" },
];

/**
 * Leading prompt commands of a message, in order: `/plan /grill-me task` gives
 * `["plan", "grill-me"]` and the task text. Returns null when the message starts with none.
 */
export function parseAgyPromptCommands(
  text: string,
  isAvailable: (command: AgyPromptCommand) => boolean = () => true,
): { readonly commands: ReadonlyArray<AgyPromptCommand>; readonly task: string } | null {
  const commands: AgyPromptCommand[] = [];
  let rest = text.trimStart();
  while (rest.startsWith("/")) {
    const match = /^\/([a-z][a-z-]*)(?=\s|$)/u.exec(rest);
    const name = match?.[1];
    if (name === undefined) break;
    const command = AGY_PROMPT_COMMANDS.find((candidate) => candidate === name);
    if (command === undefined || !isAvailable(command)) break;
    // `/swarm board` is a UI command, not a swarm task.
    if (command === "swarm" && /^\/swarm\s+board\s*$/u.test(rest)) break;
    if (!commands.includes(command)) commands.push(command);
    rest = rest.slice(name.length + 1).trimStart();
  }
  return commands.length === 0 ? null : { commands, task: rest.trim() };
}

export interface ParsedAgySwarmStrategyDirective {
  readonly strategy: AgySwarmStrategyMode | null;
  readonly task: string;
  readonly rawDirective: string | null;
}

const SWARM_STRATEGY_DIRECTIVE_PATTERN = /^--strategy=([a-z_]+)(?=\s|$)/u;

/** Formats a Swarm v2 composer/prompt strategy flag, e.g. `--strategy=staged_pipeline`. */
export function formatAgySwarmStrategyDirective(strategy: AgySwarmStrategyMode): string {
  return `--strategy=${strategy}`;
}

/**
 * Parses a leading `--strategy=<mode>` directive either directly on a task body (e.g.
 * `parseAgyPromptCommands(text).task`) or right after leading board slash commands (`/swarm`,
 * `/teamwork`, `/boost`, optionally stacked with other prompt commands). Leaves `/swarm board`,
 * non-board commands, unknown strategies, and mid-sentence flags untouched.
 */
export function parseAgySwarmStrategyDirective(text: string): ParsedAgySwarmStrategyDirective {
  const trimmedStart = text.trimStart();
  let candidateTask: string;
  if (trimmedStart.startsWith("/")) {
    const parsed = parseAgyPromptCommands(trimmedStart);
    if (
      parsed === null ||
      !parsed.commands.some((command) => AGY_BOARD_COMMANDS.includes(command))
    ) {
      return { strategy: null, task: trimmedStart.trim(), rawDirective: null };
    }
    candidateTask = parsed.task;
  } else {
    candidateTask = trimmedStart.trim();
  }

  const match = SWARM_STRATEGY_DIRECTIVE_PATTERN.exec(candidateTask);
  const rawMode = match?.[1];
  if (match === null || rawMode === undefined) {
    return { strategy: null, task: candidateTask, rawDirective: null };
  }
  const strategy = AGY_SWARM_STRATEGY_MODES.find((candidate) => candidate === rawMode);
  if (strategy === undefined) {
    return { strategy: null, task: candidateTask, rawDirective: null };
  }
  const rawDirective = match[0];
  const remainder = candidateTask.slice(rawDirective.length).trim();
  return { strategy, task: remainder, rawDirective };
}
