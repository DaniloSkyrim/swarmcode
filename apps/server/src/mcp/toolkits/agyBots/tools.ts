import {
  AGY_BOT_MEMORY_CONTENT_MAX_LENGTH,
  AGY_BOT_MEMORY_TAGS_MAX_COUNT,
  AGY_BOT_MEMORY_TITLE_MAX_LENGTH,
  AgyBotMemoryCategory,
  AgyBotMemoryEntry,
  AgyBotMemorySource,
  AgyBotMemorySourceRef,
  BotId,
  NonNegativeInt,
  OrchestratorMcpEnvironmentTarget,
  OrchestratorMcpFailure,
  TrimmedNonEmptyString,
} from "@t3tools/contracts";
import * as Schema from "effect/Schema";
import { Tool, Toolkit } from "effect/ai";

import * as AgyBotStructuredMemoryService from "../../../agy/bots/AgyBotStructuredMemoryService.ts";
import * as BotService from "../../../bots/BotService.ts";
import * as ProjectionStore from "../../../orchestration-v2/ProjectionStore.ts";
import * as ThreadManagementService from "../../../orchestration-v2/ThreadManagementService.ts";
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

export const AgyBotsV2Toolkit = Toolkit.make(
  BotMemoryQueryTool,
  BotMemoryUpsertTool,
  BotMemoryPinTool,
);
