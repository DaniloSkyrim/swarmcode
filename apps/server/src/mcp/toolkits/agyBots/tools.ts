import {
  AGY_BOT_MEMORY_CONTENT_MAX_LENGTH,
  AGY_BOT_MEMORY_TAGS_MAX_COUNT,
  AGY_BOT_MEMORY_TITLE_MAX_LENGTH,
  AGY_SPACE_ARTIFACT_MAX_BYTES,
  AGY_SWARM_TITLE_MAX_LENGTH,
  AgyAuthHandoffReason,
  AgyBotEscalateToSwarmResult,
  AgyBotMemoryCategory,
  AgyBotMemoryEntry,
  AgyBotMemorySource,
  AgyBotMemorySourceRef,
  AgySpace,
  AgySpaceArtifact,
  AgySpaceArtifactPath,
  AgySwarmDistillLearningsResult,
  AgySwarmKind,
  AgySwarmStrategyMode,
  BotId,
  BrowserProfileId,
  IsoDateTime,
  NonNegativeInt,
  OrchestratorMcpEnvironmentTarget,
  OrchestratorMcpFailure,
  PreviewTabId,
  ProjectId,
  SpaceId,
  ThreadId,
  TrimmedNonEmptyString,
} from "@t3tools/contracts";
import * as Schema from "effect/Schema";
import { McpSchema, Tool, Toolkit } from "effect/ai";

import * as AgyDatabase from "../../../agy/AgyDatabase.ts";
import * as AgyBotStructuredMemoryService from "../../../agy/bots/AgyBotStructuredMemoryService.ts";
import * as AgyNeedsYouService from "../../../agy/needsYou/AgyNeedsYouService.ts";
import * as AgySpaceService from "../../../agy/spaces/AgySpaceService.ts";
import * as BotService from "../../../bots/BotService.ts";
import * as ProjectionStore from "../../../orchestration-v2/ProjectionStore.ts";
import * as ThreadManagementService from "../../../orchestration-v2/ThreadManagementService.ts";
import * as McpClientInput from "../../McpClientInput.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";

const shared = {
  failure: OrchestratorMcpFailure,
  failureMode: "return" as const,
  dependencies: [
    McpInvocationContext.McpInvocationContext,
    BotService.BotService,
    ProjectionStore.ProjectionStoreV2,
    ThreadManagementService.ThreadManagementService,
    AgyBotStructuredMemoryService.AgyBotStructuredMemoryService,
  ],
};

const BotMemoryQueryTool = Tool.make("bot_memory_query", {
  ...shared,
  description:
    "Search and filter structured memory entries for a bot (supports full-text search, category, tags, and pinned filters). Omit botId when calling from a bot's own thread.",
  parameters: Schema.Struct({
    environmentId: OrchestratorMcpEnvironmentTarget,
    botId: Schema.optional(BotId),
    category: Schema.optional(AgyBotMemoryCategory),
    query: Schema.optional(Schema.String.check(Schema.isMaxLength(500))),
    pinnedOnly: Schema.optional(Schema.Boolean),
    includeArchived: Schema.optional(Schema.Boolean),
    tags: Schema.optional(
      Schema.Array(TrimmedNonEmptyString).check(Schema.isMaxLength(AGY_BOT_MEMORY_TAGS_MAX_COUNT)),
    ),
    limit: Schema.optional(Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 200 }))),
    offset: Schema.optional(NonNegativeInt),
  }),
  success: Schema.Struct({
    entries: Schema.Array(AgyBotMemoryEntry),
    total: NonNegativeInt,
    hasMore: Schema.Boolean,
  }),
})
  .annotate(Tool.Title, "Query structured bot memory")
  .annotate(Tool.Strict, true)
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false);

const BotMemoryUpsertTool = Tool.make("bot_memory_upsert", {
  ...shared,
  description:
    "Create or update a structured memory entry for a bot. Bot threads may only mutate their own memory; stateless swarm workers cannot mutate bot memory.",
  parameters: Schema.Struct({
    environmentId: OrchestratorMcpEnvironmentTarget,
    id: Schema.optional(TrimmedNonEmptyString),
    botId: Schema.optional(BotId),
    category: AgyBotMemoryCategory,
    title: TrimmedNonEmptyString.check(Schema.isMaxLength(AGY_BOT_MEMORY_TITLE_MAX_LENGTH)),
    content: TrimmedNonEmptyString.check(Schema.isMaxLength(AGY_BOT_MEMORY_CONTENT_MAX_LENGTH)),
    pinned: Schema.optional(Schema.Boolean),
    tags: Schema.optional(
      Schema.Array(TrimmedNonEmptyString).check(Schema.isMaxLength(AGY_BOT_MEMORY_TAGS_MAX_COUNT)),
    ),
    source: Schema.optional(AgyBotMemorySource),
    sourceRef: Schema.optional(AgyBotMemorySourceRef),
  }),
  success: Schema.Struct({
    entry: AgyBotMemoryEntry,
    created: Schema.Boolean,
  }),
})
  .annotate(Tool.Title, "Upsert structured bot memory")
  .annotate(Tool.Strict, true)
  .annotate(Tool.Readonly, false)
  .annotate(Tool.Destructive, false);

const BotMemoryPinTool = Tool.make("bot_memory_pin", {
  ...shared,
  description:
    "Pin or unpin a structured memory entry for a bot. Pinned entries are always prioritized in turn prompts and protected from bulk cleanup.",
  parameters: Schema.Struct({
    environmentId: OrchestratorMcpEnvironmentTarget,
    botId: Schema.optional(BotId),
    id: TrimmedNonEmptyString,
    pinned: Schema.Boolean,
  }),
  success: Schema.Struct({
    entry: AgyBotMemoryEntry,
  }),
})
  .annotate(Tool.Title, "Pin structured bot memory")
  .annotate(Tool.Strict, true)
  .annotate(Tool.Readonly, false)
  .annotate(Tool.Destructive, false);

const BotRequestHumanHandoffTool = Tool.make("bot_request_human_handoff", {
  ...shared,
  dependencies: [...shared.dependencies, AgyNeedsYouService.AgyNeedsYouService],
  description:
    "Pause browser automation and ask the human to complete login, 2FA, CAPTCHA, OAuth, or another manual step in the live browser takeover panel. Returns paused_waiting_human immediately so the turn can end cleanly; the user's Done, Resume action automatically continues the thread.",
  parameters: Schema.Struct({
    reason: AgyAuthHandoffReason,
    instructions: TrimmedNonEmptyString.check(Schema.isMaxLength(2_000)),
    title: Schema.optional(TrimmedNonEmptyString.check(Schema.isMaxLength(240))),
    url: Schema.optional(Schema.NullOr(Schema.String.check(Schema.isMaxLength(2_048)))),
    previewTabId: Schema.optional(Schema.NullOr(PreviewTabId)),
    browserProfileId: Schema.optional(Schema.NullOr(BrowserProfileId)),
    ttlMinutes: Schema.optional(Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 240 }))),
  }),
  success: Schema.Struct({
    status: Schema.Literal("paused_waiting_human"),
    handoffId: TrimmedNonEmptyString,
    itemId: TrimmedNonEmptyString,
    previewTabId: Schema.NullOr(PreviewTabId),
    browserProfileId: Schema.NullOr(BrowserProfileId),
    expiresAt: IsoDateTime,
  }),
})
  .annotate(Tool.Title, "Request human browser handoff")
  .annotate(Tool.Strict, true)
  .annotate(Tool.Readonly, false)
  .annotate(Tool.Destructive, false)
  .annotate(McpClientInput.AsksPerson, true)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients);

const spaceDependencies = [
  ...shared.dependencies,
  AgySpaceService.AgySpaceService,
  AgyDatabase.AgyDatabase,
];

const SpaceListTool = Tool.make("space_list", {
  ...shared,
  dependencies: spaceDependencies,
  description:
    "List shared multi-bot spaces available to the calling bot or user (including shared context and artifact counts).",
  parameters: Schema.Struct({
    environmentId: OrchestratorMcpEnvironmentTarget,
    includeArchived: Schema.optional(Schema.Boolean),
  }),
  success: Schema.Struct({
    spaces: Schema.Array(AgySpace),
  }),
})
  .annotate(Tool.Title, "List shared spaces")
  .annotate(Tool.Strict, true)
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false);

const SpaceReadTool = Tool.make("space_read", {
  ...shared,
  dependencies: spaceDependencies,
  description:
    "Read a text artifact from a shared multi-bot space by relative POSIX path. Bots may only read from spaces they are members of.",
  parameters: Schema.Struct({
    environmentId: OrchestratorMcpEnvironmentTarget,
    spaceId: SpaceId,
    relativePath: AgySpaceArtifactPath,
  }),
  success: Schema.Struct({
    artifact: AgySpaceArtifact,
    content: Schema.String,
  }),
})
  .annotate(Tool.Title, "Read shared space artifact")
  .annotate(Tool.Strict, true)
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false);

const SpaceWriteTool = Tool.make("space_write", {
  ...shared,
  dependencies: spaceDependencies,
  description:
    "Write or update a text artifact in a shared multi-bot space. Bots must be members of the space; read-only swarm workers are rejected.",
  parameters: Schema.Struct({
    environmentId: OrchestratorMcpEnvironmentTarget,
    spaceId: SpaceId,
    relativePath: AgySpaceArtifactPath,
    content: Schema.String.check(Schema.isMaxLength(AGY_SPACE_ARTIFACT_MAX_BYTES)),
    title: Schema.optional(TrimmedNonEmptyString.check(Schema.isMaxLength(200))),
    mimeType: Schema.optional(TrimmedNonEmptyString.check(Schema.isMaxLength(120))),
    expectedSha256: Schema.optional(
      Schema.NullOr(TrimmedNonEmptyString.check(Schema.isPattern(/^[0-9a-f]{64}$/))),
    ),
  }),
  success: Schema.Struct({
    artifact: AgySpaceArtifact,
    created: Schema.Boolean,
  }),
})
  .annotate(Tool.Title, "Write shared space artifact")
  .annotate(Tool.Strict, true)
  .annotate(Tool.Readonly, false)
  .annotate(Tool.Destructive, false);

const BotHandoffTool = Tool.make("bot_handoff", {
  ...shared,
  description:
    "Emit a structured bot-to-bot handoff event that fires matching bot_handoff triggers on target bots (filtered by fromBotId and optional tag).",
  parameters: Schema.Struct({
    environmentId: OrchestratorMcpEnvironmentTarget,
    toBotId: Schema.optional(BotId),
    tag: Schema.optional(TrimmedNonEmptyString.check(Schema.isMaxLength(120))),
    prompt: TrimmedNonEmptyString.check(Schema.isMaxLength(8_192)),
  }),
  success: Schema.Struct({
    firedTriggerIds: Schema.Array(TrimmedNonEmptyString),
  }),
})
  .annotate(Tool.Title, "Emit bot handoff trigger")
  .annotate(Tool.Strict, true)
  .annotate(Tool.Readonly, false)
  .annotate(Tool.Destructive, false);

const BotEscalateToSwarmTool = Tool.make("bot_escalate_to_swarm", {
  ...shared,
  description:
    "Escalate a persistent bot's conversation into a live multi-agent Swarm, inheriting recent conversation context, structured memory, budget/autonomy constraints, and optional recruited persistent bots.",
  parameters: Schema.Struct({
    environmentId: OrchestratorMcpEnvironmentTarget,
    botId: Schema.optional(BotId),
    sourceThreadId: Schema.optional(ThreadId),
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
  }),
  success: AgyBotEscalateToSwarmResult,
})
  .annotate(Tool.Title, "Escalate bot to swarm")
  .annotate(Tool.Strict, true)
  .annotate(Tool.Readonly, false)
  .annotate(Tool.Destructive, false);

const SwarmConsolidateToBotsTool = Tool.make("swarm_consolidate_to_bots", {
  ...shared,
  description:
    "Distill a swarm's decisions, deliverables, and procedures into a reviewable consolidation proposal (and optional Needs You review card) targeting participating persistent bots.",
  parameters: Schema.Struct({
    environmentId: OrchestratorMcpEnvironmentTarget,
    threadId: Schema.optional(ThreadId),
    proposalId: Schema.optional(TrimmedNonEmptyString),
    forceRegenerate: Schema.optional(Schema.Boolean),
    targetBotIds: Schema.optional(Schema.Array(BotId).check(Schema.isMaxLength(20))),
    createNeedsYouCard: Schema.optional(Schema.Boolean),
  }),
  success: AgySwarmDistillLearningsResult,
})
  .annotate(Tool.Title, "Consolidate swarm learnings to bots")
  .annotate(Tool.Strict, true)
  .annotate(Tool.Readonly, false)
  .annotate(Tool.Destructive, false);

export const AgyBotsV2Toolkit = Toolkit.make(
  BotMemoryQueryTool,
  BotMemoryUpsertTool,
  BotMemoryPinTool,
  BotRequestHumanHandoffTool,
  BotHandoffTool,
  SpaceListTool,
  SpaceReadTool,
  SpaceWriteTool,
  BotEscalateToSwarmTool,
  SwarmConsolidateToBotsTool,
);
