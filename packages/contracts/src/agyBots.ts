// Fork: Swarmcode Bots v2 & M3 Autonomy wire contracts (presence, profile extensions,
// budgets, 6-archetype Hatch, structured memory, Needs You, auth handoffs, versionable
// playbooks, triggers, audit trail, run control, shared spaces, and Show Me v2 workflows).
import * as Schema from "effect/Schema";

import {
  AGY_BUDGET_WARNING_MAX_PCT,
  AGY_BUDGET_WARNING_MIN_PCT,
  AGY_FAILOVER_TRIGGERS,
  AGY_FALLBACK_MODEL_CHAIN_MAX_LENGTH,
  AGY_SWARM_TITLE_MAX_LENGTH,
  AgyBotBudgetStatus,
  AgyBudgetExceedAction,
  AgyFailoverTrigger,
  AgyFallbackModelEntry,
  AgyOperationalBudget,
  AgySwarmKind,
  AgySwarmMemberName,
  AgySwarmStrategyMode,
  BotBeePersonality,
} from "./agy.ts";
import {
  BotId,
  IsoDateTime,
  NonNegativeInt,
  PositiveInt,
  ProjectId,
  ThreadId,
  TrimmedNonEmptyString,
} from "./baseSchemas.ts";
import { BotAvatar, BotRecord } from "./bots.ts";
import { BrowserProfileId } from "./browserProfile.ts";
import { ModelSelection } from "./modelSelection.ts";
import { PreviewTabId } from "./preview.ts";
import { PreviewAutomationWorkflowStep } from "./previewAutomationExtensions.ts";
import {
  ProviderApprovalDecision,
  ProviderUserInputAnswers,
  RuntimeMode,
} from "./providerPolicy.ts";

export {
  AGY_BUDGET_WARNING_MAX_PCT,
  AGY_BUDGET_WARNING_MIN_PCT,
  AGY_FAILOVER_TRIGGERS,
  AGY_FALLBACK_MODEL_CHAIN_MAX_LENGTH,
  AgyBotBudgetStatus,
  AgyBudgetExceedAction,
  AgyFailoverTrigger,
  AgyFallbackModelEntry,
  AgyOperationalBudget,
};

const AGY_BUDGET_WARNING_DEFAULT_PCT = 80;
export const AGY_FAILOVER_COOLDOWN_MIN_SEC = 30;
export const AGY_FAILOVER_COOLDOWN_MAX_SEC = 3600;
export const AGY_FAILOVER_COOLDOWN_DEFAULT_SEC = 120;
export const AGY_BOT_MEMORY_TITLE_MAX_LENGTH = 160;
export const AGY_BOT_MEMORY_CONTENT_MAX_LENGTH = 8_192;
export const AGY_BOT_MEMORY_TAGS_MAX_COUNT = 12;

export const SpaceId = TrimmedNonEmptyString.pipe(Schema.brand("SpaceId"));
export type SpaceId = typeof SpaceId.Type;

export const AgyPlaybookSlug = TrimmedNonEmptyString.check(
  Schema.isPattern(/^[a-z0-9][a-z0-9-_]{0,63}$/),
);
const AgySha256Hex = TrimmedNonEmptyString.check(Schema.isPattern(/^[0-9a-f]{64}$/));
const WINDOWS_RESERVED_SEGMENT_PATTERN = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\.|$)/i;
const CONTROL_CHAR_PATTERN = /[\u0000-\u001f\u007f]/;

function isSafeSpaceArtifactPath(value: string): boolean {
  if (
    value.startsWith("/") ||
    value.endsWith("/") ||
    value.includes("\\") ||
    value.includes(":") ||
    CONTROL_CHAR_PATTERN.test(value)
  ) {
    return false;
  }
  const segments = value.split("/");
  for (const segment of segments) {
    if (
      segment.length === 0 ||
      segment === "." ||
      segment === ".." ||
      segment.endsWith(".") ||
      segment.endsWith(" ") ||
      WINDOWS_RESERVED_SEGMENT_PATTERN.test(segment)
    ) {
      return false;
    }
  }
  return true;
}

export const AgySpaceArtifactPath = TrimmedNonEmptyString.check(
  Schema.isMaxLength(256),
  Schema.makeFilter(isSafeSpaceArtifactPath, {
    expected:
      "a safe relative POSIX artifact path without drive letters, colons, backslashes, control characters, reserved names, or traversal segments",
  }),
);

const NonNegativeFinite = Schema.Finite.check(Schema.isGreaterThanOrEqualTo(0));
const PositiveFinite = Schema.Finite.check(Schema.isGreaterThan(0));
const PercentageInt = Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 100 }));

export const AGY_BOTS_V2_WS_METHODS = {
  presenceSubscribe: "agy.bots.presenceSubscribe",
  profileGet: "agy.bots.profile.get",
  profileUpdate: "agy.bots.profile.update",
  archetypesList: "agy.bots.archetypes.list",
  archetypesHatch: "agy.bots.archetypes.hatch",
  memoryQuery: "agy.bots.memory.query",
  memoryUpsert: "agy.bots.memory.upsert",
  memoryPin: "agy.bots.memory.pin",
  memoryDelete: "agy.bots.memory.delete",
  memoryBulkCleanup: "agy.bots.memory.bulkCleanup",
  playbooksVersions: "agy.bots.playbooks.versions",
  playbooksSaveVersion: "agy.bots.playbooks.saveVersion",
  playbooksRollback: "agy.bots.playbooks.rollback",
  triggersList: "agy.bots.triggers.list",
  triggersUpsert: "agy.bots.triggers.upsert",
  triggersDelete: "agy.bots.triggers.delete",
  triggersRunNow: "agy.bots.triggers.runNow",
  auditList: "agy.bots.audit.list",
  runControl: "agy.bots.runControl",
  workflowUpdateSteps: "agy.bots.workflow.updateSteps",
  workflowReplay: "agy.bots.workflow.replay",
  needsYouSubscribe: "agy.needsYou.subscribe",
  needsYouResolve: "agy.needsYou.resolve",
  needsYouSnooze: "agy.needsYou.snooze",
  needsYouUnsnooze: "agy.needsYou.unsnooze",
  needsYouDismiss: "agy.needsYou.dismiss",
  needsYouReopen: "agy.needsYou.reopen",
  spacesList: "agy.spaces.list",
  spacesGet: "agy.spaces.get",
  spacesReadArtifact: "agy.spaces.readArtifact",
  spacesUpsert: "agy.spaces.upsert",
  spacesDelete: "agy.spaces.delete",
  spacesWriteArtifact: "agy.spaces.writeArtifact",
  spacesDeleteArtifact: "agy.spaces.deleteArtifact",
  escalateToSwarm: "agy.bots.escalateToSwarm",
} as const;
export type AgyBotsV2WsMethod =
  (typeof AGY_BOTS_V2_WS_METHODS)[keyof typeof AGY_BOTS_V2_WS_METHODS];

export class AgyBotV2RequestError extends Schema.TaggedError<
  AgyBotV2RequestError,
  { readonly brand: unique symbol }
>()("AgyBotV2RequestError", {
  message: Schema.String,
  botId: Schema.optional(BotId),
}) {}

export const AGY_BOT_PRESENCE_STATES = [
  "working",
  "thinking",
  "running_routine",
  "waiting_approval",
  "blocked",
  "idle",
] as const;
export const AgyBotPresenceState = Schema.Literals(AGY_BOT_PRESENCE_STATES);
export type AgyBotPresenceState = typeof AgyBotPresenceState.Type;

export const AgyBotPresenceEntry = Schema.Struct({
  botId: BotId,
  state: AgyBotPresenceState,
  currentTaskTitle: Schema.NullOr(Schema.String),
  currentToolLabel: Schema.NullOr(Schema.String),
  progressPercent: Schema.NullOr(PercentageInt),
  activeRoutineId: Schema.NullOr(Schema.String),
  activeRoutineName: Schema.NullOr(Schema.String),
  activeSwarmIds: Schema.Array(Schema.String),
  activeThreadId: Schema.NullOr(ThreadId),
  paused: Schema.Boolean,
  pendingNeedsYouCount: NonNegativeInt,
  budgetStatus: AgyBotBudgetStatus,
  activeModelLabel: Schema.NullOr(Schema.String),
  failoverActive: Schema.Boolean,
  blockedReason: Schema.NullOr(Schema.String),
  lastActivityAt: IsoDateTime,
});
export type AgyBotPresenceEntry = typeof AgyBotPresenceEntry.Type;

export const AgyBotPresenceDelta = Schema.Struct({
  fullSnapshot: Schema.Boolean,
  entries: Schema.Array(AgyBotPresenceEntry),
  removedBotIds: Schema.Array(BotId),
});
export type AgyBotPresenceDelta = typeof AgyBotPresenceDelta.Type;

export const AgyBotPresenceSubscribeInput = Schema.Struct({});
export type AgyBotPresenceSubscribeInput = typeof AgyBotPresenceSubscribeInput.Type;

export const AGY_AUTONOMY_APPROVAL_GATES = [
  "shell",
  "external_write",
  "browser_submit",
  "git_push",
  "bot_factory",
] as const;
export const AgyAutonomyApprovalGate = Schema.Literals(AGY_AUTONOMY_APPROVAL_GATES);
export type AgyAutonomyApprovalGate = typeof AgyAutonomyApprovalGate.Type;

export const AGY_BOT_AUTONOMY_LEVELS = ["supervised", "balanced", "autonomous"] as const;
export const AgyBotAutonomyLevel = Schema.Literals(AGY_BOT_AUTONOMY_LEVELS);
export type AgyBotAutonomyLevel = typeof AgyBotAutonomyLevel.Type;

export const AgyBotAutonomyPolicy = Schema.Struct({
  level: AgyBotAutonomyLevel,
  requireApprovalFor: Schema.Array(AgyAutonomyApprovalGate),
  /** Optional per-app tool allowlist (e.g. { github: ["list_prs"] }). Empty inherits app scope. */
  allowedToolScopes: Schema.Record(Schema.String, Schema.Array(TrimmedNonEmptyString)),
});
export type AgyBotAutonomyPolicy = typeof AgyBotAutonomyPolicy.Type;

export const AGY_BOT_ARCHETYPE_IDS = [
  "chief_of_staff",
  "engineer",
  "reviewer_qa",
  "researcher",
  "pr_issue_monitor",
  "operations",
] as const;
export const AgyBotArchetypeId = Schema.Literals(AGY_BOT_ARCHETYPE_IDS);
export type AgyBotArchetypeId = typeof AgyBotArchetypeId.Type;

export const AgyBotProfileExtension = Schema.Struct({
  botId: BotId,
  archetypeId: Schema.NullOr(AgyBotArchetypeId),
  paused: Schema.Boolean,
  fallbackModelChain: Schema.Array(AgyFallbackModelEntry).check(
    Schema.isMaxLength(AGY_FALLBACK_MODEL_CHAIN_MAX_LENGTH),
  ),
  autoFailoverEnabled: Schema.Boolean,
  failoverCooldownSec: Schema.Int.check(
    Schema.isBetween({
      minimum: AGY_FAILOVER_COOLDOWN_MIN_SEC,
      maximum: AGY_FAILOVER_COOLDOWN_MAX_SEC,
    }),
  ),
  budget: AgyOperationalBudget,
  autonomyPolicy: AgyBotAutonomyPolicy,
  updatedAt: IsoDateTime,
});
export type AgyBotProfileExtension = typeof AgyBotProfileExtension.Type;

export const AgyBotBudgetUsageSnapshot = Schema.Struct({
  botId: BotId,
  dayKey: TrimmedNonEmptyString,
  dailyTokensUsed: NonNegativeInt,
  dailySpendUsd: NonNegativeFinite,
  dailyRunsCount: NonNegativeInt,
  activeRunId: Schema.NullOr(TrimmedNonEmptyString),
  activeRunTokensUsed: NonNegativeInt,
  activeRunTurnsUsed: NonNegativeInt,
  activeRunDurationSec: NonNegativeInt,
  activeRunSpendUsd: NonNegativeFinite,
  status: AgyBotBudgetStatus,
  exceededReason: Schema.NullOr(Schema.String),
  updatedAt: IsoDateTime,
});
export type AgyBotBudgetUsageSnapshot = typeof AgyBotBudgetUsageSnapshot.Type;

const EPOCH_ISO: IsoDateTime = "1970-01-01T00:00:00.000Z";

export function defaultAgyOperationalBudget(
  overrides?: Partial<AgyOperationalBudget>,
): AgyOperationalBudget {
  return {
    maxTokensPerRun: null,
    maxTurnsPerRun: null,
    maxDurationSec: null,
    maxDailyTokens: null,
    maxDailySpendUsd: null,
    warningThresholdPct: AGY_BUDGET_WARNING_DEFAULT_PCT,
    onExceed: "pause_and_ask",
    ...overrides,
  };
}

export function defaultAgyAutonomyPolicy(
  overrides?: Partial<AgyBotAutonomyPolicy>,
): AgyBotAutonomyPolicy {
  return {
    level: "balanced",
    requireApprovalFor: ["external_write", "browser_submit", "git_push", "bot_factory"],
    allowedToolScopes: {},
    ...overrides,
  };
}

export function defaultAgyBotProfileExtension(
  botId: BotId,
  updatedAt: IsoDateTime = EPOCH_ISO,
  overrides?: Partial<Omit<AgyBotProfileExtension, "botId" | "updatedAt">>,
): AgyBotProfileExtension {
  return {
    botId,
    archetypeId: null,
    paused: false,
    fallbackModelChain: [],
    autoFailoverEnabled: false,
    failoverCooldownSec: AGY_FAILOVER_COOLDOWN_DEFAULT_SEC,
    budget: defaultAgyOperationalBudget(),
    autonomyPolicy: defaultAgyAutonomyPolicy(),
    updatedAt,
    ...overrides,
  };
}

export function defaultAgyBotBudgetUsageSnapshot(
  botId: BotId,
  dayKey: string,
  updatedAt: IsoDateTime = EPOCH_ISO,
): AgyBotBudgetUsageSnapshot {
  return {
    botId,
    dayKey,
    dailyTokensUsed: 0,
    dailySpendUsd: 0,
    dailyRunsCount: 0,
    activeRunId: null,
    activeRunTokensUsed: 0,
    activeRunTurnsUsed: 0,
    activeRunDurationSec: 0,
    activeRunSpendUsd: 0,
    status: "ok",
    exceededReason: null,
    updatedAt,
  };
}

export const AgyBotProfileGetInput = Schema.Struct({
  botId: BotId,
});
export type AgyBotProfileGetInput = typeof AgyBotProfileGetInput.Type;

export const AgyBotProfileGetResult = Schema.Struct({
  profile: AgyBotProfileExtension,
  usage: AgyBotBudgetUsageSnapshot,
});
export type AgyBotProfileGetResult = typeof AgyBotProfileGetResult.Type;

export const AgyBotProfileUpdateInput = Schema.Struct({
  botId: BotId,
  archetypeId: Schema.optional(Schema.NullOr(AgyBotArchetypeId)),
  paused: Schema.optional(Schema.Boolean),
  fallbackModelChain: Schema.optional(
    Schema.Array(AgyFallbackModelEntry).check(
      Schema.isMaxLength(AGY_FALLBACK_MODEL_CHAIN_MAX_LENGTH),
    ),
  ),
  autoFailoverEnabled: Schema.optional(Schema.Boolean),
  failoverCooldownSec: Schema.optional(
    Schema.Int.check(
      Schema.isBetween({
        minimum: AGY_FAILOVER_COOLDOWN_MIN_SEC,
        maximum: AGY_FAILOVER_COOLDOWN_MAX_SEC,
      }),
    ),
  ),
  budget: Schema.optional(AgyOperationalBudget),
  autonomyPolicy: Schema.optional(AgyBotAutonomyPolicy),
});
export type AgyBotProfileUpdateInput = typeof AgyBotProfileUpdateInput.Type;

export const AgyBotProfileUpdateResult = Schema.Struct({
  profile: AgyBotProfileExtension,
  usage: AgyBotBudgetUsageSnapshot,
});
export type AgyBotProfileUpdateResult = typeof AgyBotProfileUpdateResult.Type;

export const AGY_BOT_MEMORY_CATEGORIES = [
  "learned_fact",
  "preference",
  "project_context",
  "operational_history",
] as const;
export const AgyBotMemoryCategory = Schema.Literals(AGY_BOT_MEMORY_CATEGORIES);
export type AgyBotMemoryCategory = typeof AgyBotMemoryCategory.Type;

export const AGY_BOT_MEMORY_SOURCES = [
  "user",
  "bot_run",
  "swarm_distill",
  "archetype",
  "migrated_markdown",
] as const;
export const AgyBotMemorySource = Schema.Literals(AGY_BOT_MEMORY_SOURCES);
export type AgyBotMemorySource = typeof AgyBotMemorySource.Type;

export const AgyBotMemorySourceRef = Schema.Struct({
  threadId: Schema.optional(ThreadId),
  swarmId: Schema.optional(Schema.String),
  runId: Schema.optional(Schema.String),
});
export type AgyBotMemorySourceRef = typeof AgyBotMemorySourceRef.Type;

export const AgyBotMemoryEntry = Schema.Struct({
  id: TrimmedNonEmptyString,
  botId: BotId,
  category: AgyBotMemoryCategory,
  title: TrimmedNonEmptyString.check(Schema.isMaxLength(AGY_BOT_MEMORY_TITLE_MAX_LENGTH)),
  content: TrimmedNonEmptyString.check(Schema.isMaxLength(AGY_BOT_MEMORY_CONTENT_MAX_LENGTH)),
  pinned: Schema.Boolean,
  tags: Schema.Array(TrimmedNonEmptyString).check(
    Schema.isMaxLength(AGY_BOT_MEMORY_TAGS_MAX_COUNT),
  ),
  source: AgyBotMemorySource,
  sourceRef: Schema.optional(AgyBotMemorySourceRef),
  createdAt: IsoDateTime,
  updatedAt: IsoDateTime,
  archivedAt: Schema.NullOr(IsoDateTime),
});
export type AgyBotMemoryEntry = typeof AgyBotMemoryEntry.Type;

export const AgyBotMemoryQueryInput = Schema.Struct({
  botId: BotId,
  category: Schema.optional(AgyBotMemoryCategory),
  query: Schema.optional(Schema.String.check(Schema.isMaxLength(500))),
  pinnedOnly: Schema.optional(Schema.Boolean),
  includeArchived: Schema.optional(Schema.Boolean),
  tags: Schema.optional(
    Schema.Array(TrimmedNonEmptyString).check(Schema.isMaxLength(AGY_BOT_MEMORY_TAGS_MAX_COUNT)),
  ),
  limit: Schema.optional(Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 200 }))),
  offset: Schema.optional(NonNegativeInt),
  importMarkdownIfEmpty: Schema.optional(Schema.Boolean),
});
export type AgyBotMemoryQueryInput = typeof AgyBotMemoryQueryInput.Type;

export const AgyBotMemoryQueryResult = Schema.Struct({
  entries: Schema.Array(AgyBotMemoryEntry),
  total: NonNegativeInt,
  hasMore: Schema.Boolean,
  importedMarkdownCount: Schema.optional(NonNegativeInt),
});
export type AgyBotMemoryQueryResult = typeof AgyBotMemoryQueryResult.Type;

export const AgyBotMemoryUpsertInput = Schema.Struct({
  id: Schema.optional(TrimmedNonEmptyString),
  botId: BotId,
  category: AgyBotMemoryCategory,
  title: TrimmedNonEmptyString.check(Schema.isMaxLength(AGY_BOT_MEMORY_TITLE_MAX_LENGTH)),
  content: TrimmedNonEmptyString.check(Schema.isMaxLength(AGY_BOT_MEMORY_CONTENT_MAX_LENGTH)),
  pinned: Schema.optional(Schema.Boolean),
  tags: Schema.optional(
    Schema.Array(TrimmedNonEmptyString).check(Schema.isMaxLength(AGY_BOT_MEMORY_TAGS_MAX_COUNT)),
  ),
  source: Schema.optional(AgyBotMemorySource),
  sourceRef: Schema.optional(AgyBotMemorySourceRef),
});
export type AgyBotMemoryUpsertInput = typeof AgyBotMemoryUpsertInput.Type;

export const AgyBotMemoryUpsertResult = Schema.Struct({
  entry: AgyBotMemoryEntry,
  created: Schema.Boolean,
});
export type AgyBotMemoryUpsertResult = typeof AgyBotMemoryUpsertResult.Type;

export const AgyBotMemoryPinInput = Schema.Struct({
  botId: BotId,
  id: TrimmedNonEmptyString,
  pinned: Schema.Boolean,
});
export type AgyBotMemoryPinInput = typeof AgyBotMemoryPinInput.Type;

export const AgyBotMemoryPinResult = Schema.Struct({
  entry: AgyBotMemoryEntry,
});
export type AgyBotMemoryPinResult = typeof AgyBotMemoryPinResult.Type;

export const AgyBotMemoryDeleteInput = Schema.Struct({
  botId: BotId,
  id: TrimmedNonEmptyString,
  /** When true, permanently removes the row; otherwise soft-archives it. */
  hardDelete: Schema.optional(Schema.Boolean),
});
export type AgyBotMemoryDeleteInput = typeof AgyBotMemoryDeleteInput.Type;

export const AgyBotMemoryDeleteResult = Schema.Struct({
  botId: BotId,
  id: TrimmedNonEmptyString,
  deleted: Schema.Boolean,
});
export type AgyBotMemoryDeleteResult = typeof AgyBotMemoryDeleteResult.Type;

export const AgyBotMemoryBulkCleanupMode = Schema.Literals(["archive", "delete", "restore"]);
export type AgyBotMemoryBulkCleanupMode = typeof AgyBotMemoryBulkCleanupMode.Type;

export const AgyBotMemoryBulkCleanupInput = Schema.Struct({
  botId: BotId,
  mode: AgyBotMemoryBulkCleanupMode,
  ids: Schema.optional(Schema.Array(TrimmedNonEmptyString).check(Schema.isMaxLength(200))),
  category: Schema.optional(AgyBotMemoryCategory),
  source: Schema.optional(AgyBotMemorySource),
  olderThan: Schema.optional(IsoDateTime),
  /** Defaults to true so pinned rules are never bulk-evicted accidentally. */
  unpinnedOnly: Schema.optional(Schema.Boolean),
});
export type AgyBotMemoryBulkCleanupInput = typeof AgyBotMemoryBulkCleanupInput.Type;

export const AgyBotMemoryBulkCleanupResult = Schema.Struct({
  botId: BotId,
  mode: AgyBotMemoryBulkCleanupMode,
  affectedCount: NonNegativeInt,
  affectedIds: Schema.Array(TrimmedNonEmptyString),
});
export type AgyBotMemoryBulkCleanupResult = typeof AgyBotMemoryBulkCleanupResult.Type;

export const AgyBotStarterMemory = Schema.Struct({
  category: AgyBotMemoryCategory,
  title: TrimmedNonEmptyString.check(Schema.isMaxLength(AGY_BOT_MEMORY_TITLE_MAX_LENGTH)),
  content: TrimmedNonEmptyString.check(Schema.isMaxLength(AGY_BOT_MEMORY_CONTENT_MAX_LENGTH)),
  pinned: Schema.Boolean,
  tags: Schema.optional(
    Schema.Array(TrimmedNonEmptyString).check(Schema.isMaxLength(AGY_BOT_MEMORY_TAGS_MAX_COUNT)),
  ),
});
export type AgyBotStarterMemory = typeof AgyBotStarterMemory.Type;

export const AgyBotStarterPlaybook = Schema.Struct({
  slug: AgyPlaybookSlug,
  title: TrimmedNonEmptyString.check(Schema.isMaxLength(160)),
  description: Schema.NullOr(Schema.String),
  content: Schema.String.check(Schema.isMaxLength(65_536)),
});
export type AgyBotStarterPlaybook = typeof AgyBotStarterPlaybook.Type;

export const AgyBotTriggerKind = Schema.Literals([
  "cron",
  "repo_change",
  "pr_event",
  "bot_handoff",
  "swarm_completed",
]);
export type AgyBotTriggerKind = typeof AgyBotTriggerKind.Type;

export const AgyBotTriggerDraftConfig = Schema.Union([
  Schema.Struct({
    kind: Schema.Literal("cron"),
    expression: TrimmedNonEmptyString,
    timezone: Schema.optional(TrimmedNonEmptyString),
    misfire: Schema.optional(Schema.Literals(["skip", "run_once"])),
  }),
  Schema.Struct({
    kind: Schema.Literal("repo_change"),
    projectId: Schema.optional(ProjectId),
    branchPattern: Schema.optional(TrimmedNonEmptyString),
    pathGlobs: Schema.optional(Schema.Array(TrimmedNonEmptyString)),
    debounceSec: Schema.optional(PositiveInt),
  }),
  Schema.Struct({
    kind: Schema.Literal("pr_event"),
    projectId: Schema.optional(ProjectId),
    events: Schema.Array(
      Schema.Literals(["opened", "review_requested", "checks_failed", "merged"]),
    ),
  }),
  Schema.Struct({
    kind: Schema.Literal("bot_handoff"),
    fromBotIds: Schema.optional(Schema.Array(BotId)),
    tagFilter: Schema.optional(TrimmedNonEmptyString),
  }),
  Schema.Struct({
    kind: Schema.Literal("swarm_completed"),
    onlyWhenParticipating: Schema.Boolean,
    originBotOnly: Schema.Boolean,
  }),
]);
export type AgyBotTriggerDraftConfig = typeof AgyBotTriggerDraftConfig.Type;

export const AgyBotStarterTriggerDraft = Schema.Struct({
  name: TrimmedNonEmptyString.check(Schema.isMaxLength(120)),
  description: Schema.optional(Schema.String),
  kind: AgyBotTriggerKind,
  prompt: TrimmedNonEmptyString.check(Schema.isMaxLength(4_096)),
  playbookSlug: Schema.optional(Schema.NullOr(AgyPlaybookSlug)),
  config: AgyBotTriggerDraftConfig,
  enabledByDefault: Schema.Boolean,
});
export type AgyBotStarterTriggerDraft = typeof AgyBotStarterTriggerDraft.Type;

export const AgyBotArchetypeSpec = Schema.Struct({
  id: AgyBotArchetypeId,
  name: TrimmedNonEmptyString.check(Schema.isMaxLength(100)),
  tagline: TrimmedNonEmptyString.check(Schema.isMaxLength(200)),
  bee: BotBeePersonality,
  avatar: Schema.optional(BotAvatar),
  defaultRuntimeMode: Schema.NullOr(RuntimeMode),
  rolePrompt: TrimmedNonEmptyString.check(Schema.isMaxLength(32_768)),
  autonomyPolicy: AgyBotAutonomyPolicy,
  defaultBudget: AgyOperationalBudget,
  recommendedAppIds: Schema.Array(TrimmedNonEmptyString),
  starterMemories: Schema.Array(AgyBotStarterMemory),
  starterPlaybooks: Schema.Array(AgyBotStarterPlaybook),
  starterTriggerDrafts: Schema.Array(AgyBotStarterTriggerDraft),
});
export type AgyBotArchetypeSpec = typeof AgyBotArchetypeSpec.Type;

export const AgyBotArchetypesListInput = Schema.Struct({});
export type AgyBotArchetypesListInput = typeof AgyBotArchetypesListInput.Type;

export const AgyBotArchetypesListResult = Schema.Struct({
  archetypes: Schema.Array(AgyBotArchetypeSpec),
});
export type AgyBotArchetypesListResult = typeof AgyBotArchetypesListResult.Type;

export const AgyBotArchetypeHatchInput = Schema.Struct({
  archetypeId: AgyBotArchetypeId,
  name: Schema.optional(TrimmedNonEmptyString.check(Schema.isMaxLength(100))),
  handle: Schema.optional(TrimmedNonEmptyString.check(Schema.isMaxLength(32))),
  tagline: Schema.optional(TrimmedNonEmptyString.check(Schema.isMaxLength(200))),
  avatar: Schema.optional(BotAvatar),
  bee: Schema.optional(BotBeePersonality),
  modelSelection: Schema.optional(Schema.NullOr(ModelSelection)),
  fallbackModelChain: Schema.optional(
    Schema.Array(AgyFallbackModelEntry).check(
      Schema.isMaxLength(AGY_FALLBACK_MODEL_CHAIN_MAX_LENGTH),
    ),
  ),
  autoFailoverEnabled: Schema.optional(Schema.Boolean),
  budget: Schema.optional(AgyOperationalBudget),
  autonomyPolicy: Schema.optional(AgyBotAutonomyPolicy),
  projectIds: Schema.optional(Schema.Array(ProjectId)),
  connectedAppIds: Schema.optional(Schema.Array(TrimmedNonEmptyString)),
  enableStarterTriggers: Schema.optional(Schema.Boolean),
  extraRoleInstructions: Schema.optional(Schema.String.check(Schema.isMaxLength(8_192))),
  cwd: Schema.optional(TrimmedNonEmptyString),
  runtimeMode: Schema.optional(Schema.NullOr(RuntimeMode)),
});
export type AgyBotArchetypeHatchInput = typeof AgyBotArchetypeHatchInput.Type;

export const AgyBotArchetypeHatchResult = Schema.Struct({
  bot: BotRecord,
  profile: AgyBotProfileExtension,
  seededMemoryCount: NonNegativeInt,
  seededPlaybookSlugs: Schema.Array(TrimmedNonEmptyString),
  seededTriggerCount: NonNegativeInt,
});
export type AgyBotArchetypeHatchResult = typeof AgyBotArchetypeHatchResult.Type;

export const AGY_NEEDS_YOU_KINDS = [
  "approval",
  "question",
  "auth_handoff",
  "failure_alert",
  "deliverable_review",
] as const;
export const AgyNeedsYouKind = Schema.Literals(AGY_NEEDS_YOU_KINDS);
export type AgyNeedsYouKind = typeof AgyNeedsYouKind.Type;

export const AgyNeedsYouSource = Schema.Literals(["bot", "swarm", "space"]);
export type AgyNeedsYouSource = typeof AgyNeedsYouSource.Type;

export const AGY_NEEDS_YOU_PRIORITIES = ["critical", "high", "normal"] as const;
export const AgyNeedsYouPriority = Schema.Literals(AGY_NEEDS_YOU_PRIORITIES);
export type AgyNeedsYouPriority = typeof AgyNeedsYouPriority.Type;

export const AgyNeedsYouStatus = Schema.Literals(["open", "snoozed", "resolved", "dismissed"]);
export type AgyNeedsYouStatus = typeof AgyNeedsYouStatus.Type;

export const AgyNeedsYouQuickActionType = Schema.Literals([
  "approve",
  "approve_session",
  "deny",
  "answer",
  "open_browser_takeover",
  "resume_after_auth",
  "cancel_handoff",
  "retry",
  "switch_fallback_model",
  "extend_budget_resume",
  "redirect",
  "land_worktree",
  "apply_learnings",
  "dismiss",
]);
export type AgyNeedsYouQuickActionType = typeof AgyNeedsYouQuickActionType.Type;

export const AgyNeedsYouQuickAction = Schema.Struct({
  id: TrimmedNonEmptyString,
  label: TrimmedNonEmptyString,
  style: Schema.Literals(["primary", "secondary", "destructive"]),
  actionType: AgyNeedsYouQuickActionType,
  payload: Schema.optional(Schema.Record(Schema.String, Schema.Unknown)),
});
export type AgyNeedsYouQuickAction = typeof AgyNeedsYouQuickAction.Type;

export const AgyAuthHandoffReason = Schema.Literals([
  "login",
  "2fa",
  "captcha",
  "oauth",
  "manual_step",
]);
export type AgyAuthHandoffReason = typeof AgyAuthHandoffReason.Type;

export const AgyNeedsYouAuthHandoff = Schema.Struct({
  handoffId: TrimmedNonEmptyString,
  reason: AgyAuthHandoffReason,
  url: Schema.NullOr(Schema.String),
  previewTabId: Schema.NullOr(PreviewTabId),
  browserProfileId: Schema.NullOr(BrowserProfileId),
  instructions: Schema.String,
});
export type AgyNeedsYouAuthHandoff = typeof AgyNeedsYouAuthHandoff.Type;

export const AgyNeedsYouQuestionOption = Schema.Struct({
  id: Schema.String,
  label: Schema.String,
  description: Schema.optional(Schema.String),
});
export type AgyNeedsYouQuestionOption = typeof AgyNeedsYouQuestionOption.Type;

export const AgyNeedsYouDeliverableRef = Schema.Struct({
  consolidationId: Schema.optional(Schema.String),
  artifactPaths: Schema.optional(Schema.Array(Schema.String)),
  worktreeBranches: Schema.optional(Schema.Array(Schema.String)),
});
export type AgyNeedsYouDeliverableRef = typeof AgyNeedsYouDeliverableRef.Type;

export const AgyNeedsYouItem = Schema.Struct({
  id: TrimmedNonEmptyString,
  kind: AgyNeedsYouKind,
  source: AgyNeedsYouSource,
  priority: AgyNeedsYouPriority,
  status: AgyNeedsYouStatus,
  botId: Schema.NullOr(BotId),
  swarmId: Schema.NullOr(Schema.String),
  memberName: Schema.NullOr(AgySwarmMemberName),
  threadId: Schema.NullOr(ThreadId),
  providerSessionId: Schema.NullOr(Schema.String),
  requestId: Schema.NullOr(Schema.String),
  title: Schema.String.check(Schema.isMaxLength(240)),
  summary: Schema.String.check(Schema.isMaxLength(2_000)),
  detail: Schema.NullOr(Schema.String.check(Schema.isMaxLength(32_768))),
  authHandoff: Schema.NullOr(AgyNeedsYouAuthHandoff),
  questionId: Schema.optional(Schema.NullOr(Schema.String)),
  questionOptions: Schema.Array(AgyNeedsYouQuestionOption),
  deliverableRef: Schema.NullOr(AgyNeedsYouDeliverableRef),
  quickActions: Schema.Array(AgyNeedsYouQuickAction),
  createdAt: IsoDateTime,
  updatedAt: IsoDateTime,
  snoozedUntil: Schema.NullOr(IsoDateTime),
  expiresAt: Schema.optional(Schema.NullOr(IsoDateTime)),
});
export type AgyNeedsYouItem = typeof AgyNeedsYouItem.Type;

export const AgyNeedsYouDelta = Schema.Struct({
  seq: NonNegativeInt,
  fullSnapshot: Schema.Boolean,
  upserts: Schema.Array(AgyNeedsYouItem),
  removedIds: Schema.Array(TrimmedNonEmptyString),
  openCount: NonNegativeInt,
  criticalCount: NonNegativeInt,
});
export type AgyNeedsYouDelta = typeof AgyNeedsYouDelta.Type;

export const AgyNeedsYouSubscribeInput = Schema.Struct({
  includeHistory: Schema.optional(Schema.Boolean),
  historyLimit: Schema.optional(Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 200 }))),
});
export type AgyNeedsYouSubscribeInput = typeof AgyNeedsYouSubscribeInput.Type;

const AgyNeedsYouBudgetExtension = Schema.Struct({
  addTokensPerRun: Schema.optional(PositiveInt),
  addTurnsPerRun: Schema.optional(PositiveInt),
  addDurationSec: Schema.optional(PositiveInt),
  addDailyTokens: Schema.optional(PositiveInt),
  addDailySpendUsd: Schema.optional(PositiveFinite),
});

export const AgyNeedsYouResolveInput = Schema.Struct({
  itemId: TrimmedNonEmptyString,
  actionType: AgyNeedsYouQuickActionType,
  decision: Schema.optional(ProviderApprovalDecision),
  feedback: Schema.optional(Schema.String.check(Schema.isMaxLength(4_096))),
  answers: Schema.optional(ProviderUserInputAnswers),
  instruction: Schema.optional(TrimmedNonEmptyString.check(Schema.isMaxLength(8_192))),
  modelSelection: Schema.optional(ModelSelection),
  budgetExtension: Schema.optional(AgyNeedsYouBudgetExtension),
  handoffNote: Schema.optional(Schema.String.check(Schema.isMaxLength(2_000))),
  payload: Schema.optional(Schema.Record(Schema.String, Schema.Unknown)),
});
export type AgyNeedsYouResolveInput = typeof AgyNeedsYouResolveInput.Type;

export const AgyNeedsYouResolveResult = Schema.Struct({
  item: AgyNeedsYouItem,
  resolved: Schema.Boolean,
  message: Schema.optional(Schema.String),
  previewTabId: Schema.optional(Schema.NullOr(PreviewTabId)),
  dispatchedCommandId: Schema.optional(Schema.NullOr(TrimmedNonEmptyString)),
});
export type AgyNeedsYouResolveResult = typeof AgyNeedsYouResolveResult.Type;

export const AgyNeedsYouSnoozeInput = Schema.Struct({
  itemId: TrimmedNonEmptyString,
  snoozedUntil: Schema.optional(IsoDateTime),
  durationMinutes: Schema.optional(
    Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 10_080 })),
  ),
}).check(
  Schema.makeFilter(
    (input) => input.snoozedUntil !== undefined || input.durationMinutes !== undefined,
    { expected: "either snoozedUntil or durationMinutes" },
  ),
);
export type AgyNeedsYouSnoozeInput = typeof AgyNeedsYouSnoozeInput.Type;

export const AgyNeedsYouItemActionInput = Schema.Struct({
  itemId: TrimmedNonEmptyString,
});
export type AgyNeedsYouItemActionInput = typeof AgyNeedsYouItemActionInput.Type;

export const AgyNeedsYouMutationResult = Schema.Struct({
  item: AgyNeedsYouItem,
});
export type AgyNeedsYouMutationResult = typeof AgyNeedsYouMutationResult.Type;

const AgyWorkflowParameterName = TrimmedNonEmptyString.check(
  Schema.isPattern(/^[a-zA-Z_][a-zA-Z0-9_-]{0,63}$/),
);

export const AgyWorkflowStep = Schema.Struct({
  ...PreviewAutomationWorkflowStep.fields,
  text: Schema.optional(Schema.String),
  sensitiveRedacted: Schema.optional(Schema.Boolean),
  stepId: TrimmedNonEmptyString.check(Schema.isMaxLength(128)),
  enabled: Schema.Boolean,
  label: TrimmedNonEmptyString.check(Schema.isMaxLength(200)),
  parameterName: Schema.optional(AgyWorkflowParameterName),
  waitAfterMs: Schema.optional(Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 60_000 }))),
});
export type AgyWorkflowStep = typeof AgyWorkflowStep.Type;

export const AgyPlaybookVersionCreatedBy = Schema.Literals(["user", "bot", "swarm_distill"]);
export type AgyPlaybookVersionCreatedBy = typeof AgyPlaybookVersionCreatedBy.Type;

export const AgyPlaybookVersion = Schema.Struct({
  id: TrimmedNonEmptyString,
  botId: BotId,
  playbookSlug: AgyPlaybookSlug,
  version: PositiveInt,
  title: TrimmedNonEmptyString.check(Schema.isMaxLength(160)),
  description: Schema.NullOr(Schema.String.check(Schema.isMaxLength(1_000))),
  content: Schema.String.check(Schema.isMaxLength(65_536)),
  steps: Schema.NullOr(Schema.Array(AgyWorkflowStep)),
  changeNote: Schema.optional(Schema.NullOr(Schema.String.check(Schema.isMaxLength(500)))),
  createdBy: AgyPlaybookVersionCreatedBy,
  createdAt: IsoDateTime,
});
export type AgyPlaybookVersion = typeof AgyPlaybookVersion.Type;

export const AgyPlaybookVersionsListInput = Schema.Struct({
  botId: BotId,
  playbookSlug: AgyPlaybookSlug,
  limit: Schema.optional(Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 100 }))),
});
export type AgyPlaybookVersionsListInput = typeof AgyPlaybookVersionsListInput.Type;

export const AgyPlaybookVersionsListResult = Schema.Struct({
  botId: BotId,
  playbookSlug: AgyPlaybookSlug,
  versions: Schema.Array(AgyPlaybookVersion),
  latestVersion: Schema.NullOr(PositiveInt),
});
export type AgyPlaybookVersionsListResult = typeof AgyPlaybookVersionsListResult.Type;

export const AgyPlaybookSaveVersionInput = Schema.Struct({
  botId: BotId,
  playbookSlug: AgyPlaybookSlug,
  title: TrimmedNonEmptyString.check(Schema.isMaxLength(160)),
  description: Schema.optional(Schema.NullOr(Schema.String.check(Schema.isMaxLength(1_000)))),
  content: Schema.String.check(Schema.isMaxLength(65_536)),
  steps: Schema.optional(
    Schema.NullOr(Schema.Array(AgyWorkflowStep).check(Schema.isMaxLength(500))),
  ),
  changeNote: Schema.optional(Schema.NullOr(Schema.String.check(Schema.isMaxLength(500)))),
  createdBy: Schema.optional(AgyPlaybookVersionCreatedBy),
});
export type AgyPlaybookSaveVersionInput = typeof AgyPlaybookSaveVersionInput.Type;

export const AgyPlaybookSaveVersionResult = Schema.Struct({
  version: AgyPlaybookVersion,
});
export type AgyPlaybookSaveVersionResult = typeof AgyPlaybookSaveVersionResult.Type;

export const AgyPlaybookRollbackInput = Schema.Struct({
  botId: BotId,
  playbookSlug: AgyPlaybookSlug,
  targetVersion: PositiveInt,
  changeNote: Schema.optional(Schema.NullOr(Schema.String.check(Schema.isMaxLength(500)))),
});
export type AgyPlaybookRollbackInput = typeof AgyPlaybookRollbackInput.Type;

export const AgyPlaybookRollbackResult = Schema.Struct({
  version: AgyPlaybookVersion,
  rolledBackFromVersion: PositiveInt,
});
export type AgyPlaybookRollbackResult = typeof AgyPlaybookRollbackResult.Type;

export const AgyWorkflowUpdateStepsInput = Schema.Struct({
  botId: BotId,
  playbookSlug: AgyPlaybookSlug,
  steps: Schema.Array(AgyWorkflowStep).check(Schema.isMaxLength(500)),
  title: Schema.optional(TrimmedNonEmptyString.check(Schema.isMaxLength(160))),
  description: Schema.optional(Schema.NullOr(Schema.String.check(Schema.isMaxLength(1_000)))),
  changeNote: Schema.optional(Schema.NullOr(Schema.String.check(Schema.isMaxLength(500)))),
  createdBy: Schema.optional(AgyPlaybookVersionCreatedBy),
});
export type AgyWorkflowUpdateStepsInput = typeof AgyWorkflowUpdateStepsInput.Type;

export const AgyWorkflowUpdateStepsResult = Schema.Struct({
  version: AgyPlaybookVersion,
});
export type AgyWorkflowUpdateStepsResult = typeof AgyWorkflowUpdateStepsResult.Type;

export const AgyWorkflowReplayInput = Schema.Struct({
  botId: BotId,
  playbookSlug: AgyPlaybookSlug,
  version: Schema.optional(PositiveInt),
  parameters: Schema.optional(
    Schema.Record(AgyWorkflowParameterName, Schema.String.check(Schema.isMaxLength(4_096))),
  ),
  resumeFromStepId: Schema.optional(TrimmedNonEmptyString),
  previewTabId: Schema.optional(PreviewTabId),
});
export type AgyWorkflowReplayInput = typeof AgyWorkflowReplayInput.Type;

export const AgyWorkflowStepReplayResult = Schema.Struct({
  stepId: TrimmedNonEmptyString,
  status: Schema.Literals(["passed", "skipped", "failed", "waiting_human_auth"]),
  durationMs: NonNegativeInt,
  error: Schema.optional(Schema.NullOr(Schema.String)),
});
export type AgyWorkflowStepReplayResult = typeof AgyWorkflowStepReplayResult.Type;

export const AgyWorkflowReplayResult = Schema.Struct({
  runId: TrimmedNonEmptyString,
  status: Schema.Literals(["completed", "failed", "waiting_human_auth"]),
  completedSteps: NonNegativeInt,
  totalSteps: NonNegativeInt,
  failedStepId: Schema.optional(Schema.NullOr(TrimmedNonEmptyString)),
  error: Schema.optional(Schema.NullOr(Schema.String)),
  authHandoffId: Schema.optional(Schema.NullOr(TrimmedNonEmptyString)),
  stepResults: Schema.Array(AgyWorkflowStepReplayResult),
});
export type AgyWorkflowReplayResult = typeof AgyWorkflowReplayResult.Type;

export const AgyBotCronMisfirePolicy = Schema.Literals(["skip", "run_once"]);
export type AgyBotCronMisfirePolicy = typeof AgyBotCronMisfirePolicy.Type;
export const AgyBotPrEventType = Schema.Literals([
  "opened",
  "review_requested",
  "checks_failed",
  "merged",
]);
export type AgyBotPrEventType = typeof AgyBotPrEventType.Type;

export const AgyBotTriggerConfig = Schema.Union([
  Schema.Struct({
    kind: Schema.Literal("cron"),
    expression: TrimmedNonEmptyString.check(Schema.isMaxLength(120)),
    timezone: TrimmedNonEmptyString.check(Schema.isMaxLength(100)),
    misfire: AgyBotCronMisfirePolicy,
  }),
  Schema.Struct({
    kind: Schema.Literal("repo_change"),
    projectId: Schema.optional(ProjectId),
    branchPattern: Schema.optional(TrimmedNonEmptyString.check(Schema.isMaxLength(128))),
    pathGlobs: Schema.Array(TrimmedNonEmptyString.check(Schema.isMaxLength(200))).check(
      Schema.isMaxLength(32),
    ),
    debounceSec: Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 3_600 })),
  }),
  Schema.Struct({
    kind: Schema.Literal("pr_event"),
    projectId: Schema.optional(ProjectId),
    events: Schema.Array(AgyBotPrEventType).check(Schema.isMinLength(1), Schema.isMaxLength(8)),
  }),
  Schema.Struct({
    kind: Schema.Literal("bot_handoff"),
    fromBotIds: Schema.optional(Schema.Array(BotId).check(Schema.isMaxLength(50))),
    tagFilter: Schema.optional(TrimmedNonEmptyString.check(Schema.isMaxLength(100))),
  }),
  Schema.Struct({
    kind: Schema.Literal("swarm_completed"),
    onlyWhenParticipating: Schema.Boolean,
    originBotOnly: Schema.Boolean,
  }),
]);
export type AgyBotTriggerConfig = typeof AgyBotTriggerConfig.Type;

export const AgyBotTrigger = Schema.Struct({
  id: TrimmedNonEmptyString,
  botId: BotId,
  name: TrimmedNonEmptyString.check(Schema.isMaxLength(120)),
  enabled: Schema.Boolean,
  pausedByArchive: Schema.optional(Schema.Boolean),
  kind: AgyBotTriggerKind,
  prompt: TrimmedNonEmptyString.check(Schema.isMaxLength(4_096)),
  playbookSlug: Schema.NullOr(AgyPlaybookSlug),
  config: AgyBotTriggerConfig,
  lastTriggeredAt: Schema.NullOr(IsoDateTime),
  nextRunAt: Schema.NullOr(IsoDateTime),
  runCount: NonNegativeInt,
  lastStatus: Schema.NullOr(Schema.String),
  lastError: Schema.NullOr(Schema.String),
  createdAt: Schema.optional(IsoDateTime),
  updatedAt: IsoDateTime,
}).check(
  Schema.makeFilter((trigger) => trigger.config.kind === trigger.kind, {
    expected: "trigger config.kind matching trigger.kind",
  }),
);
export type AgyBotTrigger = typeof AgyBotTrigger.Type;

export const AgyBotTriggersListInput = Schema.Struct({
  botId: Schema.optional(BotId),
  enabledOnly: Schema.optional(Schema.Boolean),
  kind: Schema.optional(AgyBotTriggerKind),
});
export type AgyBotTriggersListInput = typeof AgyBotTriggersListInput.Type;

export const AgyBotTriggersListResult = Schema.Struct({
  triggers: Schema.Array(AgyBotTrigger),
});
export type AgyBotTriggersListResult = typeof AgyBotTriggersListResult.Type;

export const AgyBotTriggerUpsertInput = Schema.Struct({
  id: Schema.optional(TrimmedNonEmptyString),
  botId: BotId,
  name: TrimmedNonEmptyString.check(Schema.isMaxLength(120)),
  enabled: Schema.optional(Schema.Boolean),
  kind: AgyBotTriggerKind,
  prompt: TrimmedNonEmptyString.check(Schema.isMaxLength(4_096)),
  playbookSlug: Schema.optional(Schema.NullOr(AgyPlaybookSlug)),
  config: AgyBotTriggerConfig,
}).check(
  Schema.makeFilter((trigger) => trigger.config.kind === trigger.kind, {
    expected: "trigger config.kind matching trigger.kind",
  }),
);
export type AgyBotTriggerUpsertInput = typeof AgyBotTriggerUpsertInput.Type;

export const AgyBotTriggerUpsertResult = Schema.Struct({
  trigger: AgyBotTrigger,
  created: Schema.Boolean,
});
export type AgyBotTriggerUpsertResult = typeof AgyBotTriggerUpsertResult.Type;

export const AgyBotTriggerDeleteInput = Schema.Struct({
  botId: BotId,
  triggerId: TrimmedNonEmptyString,
});
export type AgyBotTriggerDeleteInput = typeof AgyBotTriggerDeleteInput.Type;

export const AgyBotTriggerDeleteResult = Schema.Struct({
  botId: BotId,
  triggerId: TrimmedNonEmptyString,
  deleted: Schema.Boolean,
});
export type AgyBotTriggerDeleteResult = typeof AgyBotTriggerDeleteResult.Type;

export const AgyBotTriggerRunNowInput = Schema.Struct({
  botId: BotId,
  triggerId: TrimmedNonEmptyString,
});
export type AgyBotTriggerRunNowInput = typeof AgyBotTriggerRunNowInput.Type;

export const AgyBotTriggerRunNowResult = Schema.Struct({
  trigger: AgyBotTrigger,
  executionId: TrimmedNonEmptyString,
  threadId: ThreadId,
});
export type AgyBotTriggerRunNowResult = typeof AgyBotTriggerRunNowResult.Type;

export const AgyBotExecutionStatus = Schema.Literals([
  "running",
  "paused",
  "completed",
  "failed",
  "cancelled",
  "budget_stopped",
]);
export type AgyBotExecutionStatus = typeof AgyBotExecutionStatus.Type;

export const AgyBotExecutionTriggerKind = Schema.Literals([
  "manual",
  "cron",
  "repo_change",
  "pr_event",
  "bot_handoff",
  "swarm_completed",
  "swarm",
  "workflow_replay",
  "redirect",
]);
export type AgyBotExecutionTriggerKind = typeof AgyBotExecutionTriggerKind.Type;

export const AgyBotExecutionFailoverEvent = Schema.Struct({
  from: TrimmedNonEmptyString,
  to: TrimmedNonEmptyString,
  reason: Schema.String,
  at: IsoDateTime,
});
export type AgyBotExecutionFailoverEvent = typeof AgyBotExecutionFailoverEvent.Type;

export const AgyBotExecutionToolInvocation = Schema.Struct({
  name: TrimmedNonEmptyString,
  count: NonNegativeInt,
  errorCount: NonNegativeInt,
});
export type AgyBotExecutionToolInvocation = typeof AgyBotExecutionToolInvocation.Type;

export const AgyBotExecutionRecord = Schema.Struct({
  id: TrimmedNonEmptyString,
  botId: BotId,
  threadId: ThreadId,
  runId: Schema.NullOr(TrimmedNonEmptyString),
  triggerKind: AgyBotExecutionTriggerKind,
  triggerLabel: Schema.String,
  triggerId: Schema.NullOr(TrimmedNonEmptyString),
  status: AgyBotExecutionStatus,
  modelUsed: Schema.NullOr(Schema.String),
  failoverEvents: Schema.Array(AgyBotExecutionFailoverEvent),
  toolsInvoked: Schema.Array(AgyBotExecutionToolInvocation),
  tokensIn: NonNegativeInt,
  tokensOut: NonNegativeInt,
  cachedTokens: NonNegativeInt,
  estimatedCostUsd: Schema.NullOr(NonNegativeFinite),
  durationMs: Schema.NullOr(NonNegativeInt),
  summary: Schema.NullOr(Schema.String),
  error: Schema.NullOr(Schema.String),
  startedAt: IsoDateTime,
  finishedAt: Schema.NullOr(IsoDateTime),
});
export type AgyBotExecutionRecord = typeof AgyBotExecutionRecord.Type;

export const AgyBotAuditListInput = Schema.Struct({
  botId: BotId,
  limit: Schema.optional(Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 100 }))),
  cursor: Schema.optional(TrimmedNonEmptyString),
  status: Schema.optional(AgyBotExecutionStatus),
  triggerKind: Schema.optional(AgyBotExecutionTriggerKind),
});
export type AgyBotAuditListInput = typeof AgyBotAuditListInput.Type;

export const AgyBotAuditListResult = Schema.Struct({
  records: Schema.Array(AgyBotExecutionRecord),
  nextCursor: Schema.NullOr(TrimmedNonEmptyString),
  hasMore: Schema.Boolean,
  total: Schema.optional(NonNegativeInt),
});
export type AgyBotAuditListResult = typeof AgyBotAuditListResult.Type;

export const AgyBotRunControlAction = Schema.Literals(["pause", "resume", "redirect"]);
export type AgyBotRunControlAction = typeof AgyBotRunControlAction.Type;

export const AgyBotRunControlInput = Schema.Struct({
  botId: BotId,
  action: AgyBotRunControlAction,
  instruction: Schema.optional(TrimmedNonEmptyString.check(Schema.isMaxLength(8_192))),
  threadId: Schema.optional(ThreadId),
}).check(
  Schema.makeFilter((input) => input.action !== "redirect" || input.instruction !== undefined, {
    expected: "instruction when action is redirect",
  }),
);
export type AgyBotRunControlInput = typeof AgyBotRunControlInput.Type;

export const AgyBotRunControlResult = Schema.Struct({
  botId: BotId,
  action: AgyBotRunControlAction,
  paused: Schema.Boolean,
  threadId: Schema.NullOr(ThreadId),
  interruptedRun: Schema.Boolean,
  dispatchedCommandId: Schema.optional(Schema.NullOr(TrimmedNonEmptyString)),
});
export type AgyBotRunControlResult = typeof AgyBotRunControlResult.Type;

export const AGY_SPACE_ARTIFACT_MAX_BYTES = 524_288;
export const AgySpaceDeleteMode = Schema.Literals(["archive", "unarchive", "delete"]);
export type AgySpaceDeleteMode = typeof AgySpaceDeleteMode.Type;

export const AgySpace = Schema.Struct({
  id: SpaceId,
  name: TrimmedNonEmptyString.check(Schema.isMaxLength(120)),
  description: Schema.String.check(Schema.isMaxLength(2_000)),
  icon: Schema.NullOr(TrimmedNonEmptyString.check(Schema.isMaxLength(64))),
  projectIds: Schema.Array(ProjectId).check(Schema.isMaxLength(50)),
  memberBotIds: Schema.Array(BotId).check(Schema.isMaxLength(100)),
  sharedContext: Schema.String.check(Schema.isMaxLength(65_536)),
  artifactCount: NonNegativeInt,
  createdAt: IsoDateTime,
  updatedAt: IsoDateTime,
  archivedAt: Schema.NullOr(IsoDateTime),
});
export type AgySpace = typeof AgySpace.Type;

export const AgySpaceArtifact = Schema.Struct({
  id: TrimmedNonEmptyString,
  spaceId: SpaceId,
  relativePath: AgySpaceArtifactPath,
  title: TrimmedNonEmptyString.check(Schema.isMaxLength(200)),
  mimeType: TrimmedNonEmptyString.check(Schema.isMaxLength(120)),
  sizeBytes: NonNegativeInt,
  sha256: AgySha256Hex,
  createdByBotId: Schema.NullOr(BotId),
  createdBySwarmId: Schema.NullOr(Schema.String),
  updatedAt: IsoDateTime,
});
export type AgySpaceArtifact = typeof AgySpaceArtifact.Type;

export const AgySpacesListInput = Schema.Struct({
  includeArchived: Schema.optional(Schema.Boolean),
  botId: Schema.optional(BotId),
  projectId: Schema.optional(ProjectId),
});
export type AgySpacesListInput = typeof AgySpacesListInput.Type;

export const AgySpacesListResult = Schema.Struct({
  spaces: Schema.Array(AgySpace),
});
export type AgySpacesListResult = typeof AgySpacesListResult.Type;

export const AgySpaceGetInput = Schema.Struct({
  spaceId: SpaceId,
});
export type AgySpaceGetInput = typeof AgySpaceGetInput.Type;

export const AgySpaceGetResult = Schema.Struct({
  space: AgySpace,
  artifacts: Schema.Array(AgySpaceArtifact),
});
export type AgySpaceGetResult = typeof AgySpaceGetResult.Type;

export const AgySpaceUpsertInput = Schema.Struct({
  id: Schema.optional(SpaceId),
  name: TrimmedNonEmptyString.check(Schema.isMaxLength(120)),
  description: Schema.optional(Schema.String.check(Schema.isMaxLength(2_000))),
  icon: Schema.optional(Schema.NullOr(TrimmedNonEmptyString.check(Schema.isMaxLength(64)))),
  projectIds: Schema.optional(Schema.Array(ProjectId).check(Schema.isMaxLength(50))),
  memberBotIds: Schema.optional(Schema.Array(BotId).check(Schema.isMaxLength(100))),
  sharedContext: Schema.optional(Schema.String.check(Schema.isMaxLength(65_536))),
});
export type AgySpaceUpsertInput = typeof AgySpaceUpsertInput.Type;

export const AgySpaceUpsertResult = Schema.Struct({
  space: AgySpace,
  created: Schema.Boolean,
});
export type AgySpaceUpsertResult = typeof AgySpaceUpsertResult.Type;

export const AgySpaceDeleteInput = Schema.Struct({
  spaceId: SpaceId,
  mode: Schema.optional(AgySpaceDeleteMode),
});
export type AgySpaceDeleteInput = typeof AgySpaceDeleteInput.Type;

export const AgySpaceDeleteResult = Schema.Struct({
  spaceId: SpaceId,
  mode: AgySpaceDeleteMode,
  deleted: Schema.Boolean,
  space: Schema.optional(Schema.NullOr(AgySpace)),
});
export type AgySpaceDeleteResult = typeof AgySpaceDeleteResult.Type;

export const AgySpaceReadArtifactInput = Schema.Struct({
  spaceId: SpaceId,
  relativePath: AgySpaceArtifactPath,
});
export type AgySpaceReadArtifactInput = typeof AgySpaceReadArtifactInput.Type;

export const AgySpaceReadArtifactResult = Schema.Struct({
  artifact: AgySpaceArtifact,
  content: Schema.String,
});
export type AgySpaceReadArtifactResult = typeof AgySpaceReadArtifactResult.Type;

export const AgySpaceWriteArtifactInput = Schema.Struct({
  spaceId: SpaceId,
  relativePath: AgySpaceArtifactPath,
  title: Schema.optional(TrimmedNonEmptyString.check(Schema.isMaxLength(200))),
  mimeType: Schema.optional(TrimmedNonEmptyString.check(Schema.isMaxLength(120))),
  content: Schema.String.check(Schema.isMaxLength(AGY_SPACE_ARTIFACT_MAX_BYTES)),
  expectedSha256: Schema.optional(Schema.NullOr(AgySha256Hex)),
  createdByBotId: Schema.optional(Schema.NullOr(BotId)),
  createdBySwarmId: Schema.optional(Schema.NullOr(Schema.String)),
});
export type AgySpaceWriteArtifactInput = typeof AgySpaceWriteArtifactInput.Type;

export const AgySpaceWriteArtifactResult = Schema.Struct({
  artifact: AgySpaceArtifact,
  created: Schema.Boolean,
});
export type AgySpaceWriteArtifactResult = typeof AgySpaceWriteArtifactResult.Type;

export const AgySpaceDeleteArtifactInput = Schema.Struct({
  spaceId: SpaceId,
  relativePath: AgySpaceArtifactPath,
  expectedSha256: Schema.optional(Schema.NullOr(AgySha256Hex)),
});
export type AgySpaceDeleteArtifactInput = typeof AgySpaceDeleteArtifactInput.Type;

export const AgySpaceDeleteArtifactResult = Schema.Struct({
  spaceId: SpaceId,
  relativePath: AgySpaceArtifactPath,
  deleted: Schema.Boolean,
});
export type AgySpaceDeleteArtifactResult = typeof AgySpaceDeleteArtifactResult.Type;

export const AgyBotEscalateToSwarmInput = Schema.Struct({
  botId: BotId,
  sourceThreadId: ThreadId,
  goal: Schema.optional(TrimmedNonEmptyString.check(Schema.isMaxLength(8_192))),
  title: Schema.optional(
    TrimmedNonEmptyString.check(Schema.isMaxLength(AGY_SWARM_TITLE_MAX_LENGTH)),
  ),
  strategy: Schema.optional(AgySwarmStrategyMode),
  kind: Schema.optional(AgySwarmKind),
  inheritMemory: Schema.optional(Schema.Boolean),
  inheritRecentMessages: Schema.optional(
    Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 50 })),
  ),
  recruitBotIds: Schema.optional(Schema.Array(BotId).check(Schema.isMaxLength(20))),
  workspace: Schema.optional(Schema.Literals(["inherit", "worktree"])),
  projectId: Schema.optional(ProjectId),
});
export type AgyBotEscalateToSwarmInput = typeof AgyBotEscalateToSwarmInput.Type;

export const AgyBotEscalateToSwarmResult = Schema.Struct({
  swarmId: TrimmedNonEmptyString,
  coordinatorThreadId: ThreadId,
  title: Schema.String,
  strategy: AgySwarmStrategyMode,
  kind: AgySwarmKind,
  recruitedMembers: Schema.Array(AgySwarmMemberName),
  inheritedMemoryCount: NonNegativeInt,
  inheritedMessageCount: NonNegativeInt,
});
export type AgyBotEscalateToSwarmResult = typeof AgyBotEscalateToSwarmResult.Type;

export const AGY_SWARM_CONSOLIDATION_STATUSES = ["pending", "applied", "dismissed"] as const;
export const AgySwarmConsolidationStatus = Schema.Literals(AGY_SWARM_CONSOLIDATION_STATUSES);
export type AgySwarmConsolidationStatus = typeof AgySwarmConsolidationStatus.Type;

export const AgySwarmConsolidationProposedMemory = Schema.Struct({
  tempId: TrimmedNonEmptyString,
  category: AgyBotMemoryCategory,
  title: TrimmedNonEmptyString.check(Schema.isMaxLength(200)),
  content: TrimmedNonEmptyString.check(Schema.isMaxLength(16_384)),
  pinned: Schema.Boolean,
  tags: Schema.Array(TrimmedNonEmptyString).check(Schema.isMaxLength(16)),
  selected: Schema.Boolean,
});
export type AgySwarmConsolidationProposedMemory = typeof AgySwarmConsolidationProposedMemory.Type;

export const AgySwarmConsolidationProposedPlaybook = Schema.Struct({
  tempId: TrimmedNonEmptyString,
  slug: AgyPlaybookSlug,
  title: TrimmedNonEmptyString.check(Schema.isMaxLength(160)),
  description: Schema.NullOr(Schema.String.check(Schema.isMaxLength(1_000))),
  content: TrimmedNonEmptyString.check(Schema.isMaxLength(65_536)),
  selected: Schema.Boolean,
});
export type AgySwarmConsolidationProposedPlaybook =
  typeof AgySwarmConsolidationProposedPlaybook.Type;

export const AgySwarmConsolidationTarget = Schema.Struct({
  botId: BotId,
  botName: Schema.String,
  proposedMemories: Schema.Array(AgySwarmConsolidationProposedMemory).check(Schema.isMaxLength(50)),
  proposedPlaybooks: Schema.Array(AgySwarmConsolidationProposedPlaybook).check(
    Schema.isMaxLength(20),
  ),
  artifactPaths: Schema.Array(Schema.String).check(Schema.isMaxLength(100)),
});
export type AgySwarmConsolidationTarget = typeof AgySwarmConsolidationTarget.Type;

export const AgySwarmConsolidationProposal = Schema.Struct({
  id: TrimmedNonEmptyString,
  swarmId: TrimmedNonEmptyString,
  swarmTitle: Schema.String,
  status: AgySwarmConsolidationStatus,
  generatedAt: IsoDateTime,
  appliedAt: Schema.optional(Schema.NullOr(IsoDateTime)),
  targets: Schema.Array(AgySwarmConsolidationTarget),
});
export type AgySwarmConsolidationProposal = typeof AgySwarmConsolidationProposal.Type;

export const AgySwarmDistillLearningsInput = Schema.Struct({
  threadId: ThreadId,
  proposalId: Schema.optional(TrimmedNonEmptyString),
  forceRegenerate: Schema.optional(Schema.Boolean),
  targetBotIds: Schema.optional(Schema.Array(BotId).check(Schema.isMaxLength(20))),
  createNeedsYouCard: Schema.optional(Schema.Boolean),
});
export type AgySwarmDistillLearningsInput = typeof AgySwarmDistillLearningsInput.Type;

export const AgySwarmDistillLearningsResult = Schema.Struct({
  proposal: AgySwarmConsolidationProposal,
  needsYouItemId: Schema.NullOr(TrimmedNonEmptyString),
  reused: Schema.Boolean,
});
export type AgySwarmDistillLearningsResult = typeof AgySwarmDistillLearningsResult.Type;

export const AgySwarmApplyLearningsTargetSelection = Schema.Struct({
  botId: BotId,
  memories: Schema.Array(AgySwarmConsolidationProposedMemory).check(Schema.isMaxLength(50)),
  playbooks: Schema.Array(AgySwarmConsolidationProposedPlaybook).check(Schema.isMaxLength(20)),
});
export type AgySwarmApplyLearningsTargetSelection =
  typeof AgySwarmApplyLearningsTargetSelection.Type;

export const AgySwarmApplyLearningsInput = Schema.Struct({
  threadId: Schema.optional(ThreadId),
  proposalId: TrimmedNonEmptyString,
  targets: Schema.optional(Schema.Array(AgySwarmApplyLearningsTargetSelection)),
  dismiss: Schema.optional(Schema.Boolean),
});
export type AgySwarmApplyLearningsInput = typeof AgySwarmApplyLearningsInput.Type;

export const AgySwarmApplyLearningsResult = Schema.Struct({
  proposal: AgySwarmConsolidationProposal,
  appliedMemoriesCount: NonNegativeInt,
  appliedPlaybooksCount: NonNegativeInt,
  updatedBotIds: Schema.Array(BotId),
});
export type AgySwarmApplyLearningsResult = typeof AgySwarmApplyLearningsResult.Type;
