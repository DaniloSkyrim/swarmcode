import { type BotId, type BotRecord, OrchestratorMcpFailure } from "@t3tools/contracts";
import * as Effect from "effect/Effect";

import * as AgyBotStructuredMemoryService from "../../../agy/bots/AgyBotStructuredMemoryService.ts";
import { createdOverLink } from "../../../bots/BotLinkAccess.ts";
import * as BotService from "../../../bots/BotService.ts";
import { assertNotLinked, fencingLinkOrigin } from "../../linkOrigin.ts";
import * as McpToolAccess from "../../McpToolAccess.ts";
import { loadCaller, unavailable } from "../../threadAccess.ts";
import { AgyBotsV2Toolkit } from "./tools.ts";

const invalid = (message: string) =>
  new OrchestratorMcpFailure({ code: "invalid_request", message });
const denied = (message: string) =>
  new OrchestratorMcpFailure({ code: "capability_denied", message });

const requireBot = Effect.fn("mcp.agyBots.requireBot")(function* (botId: BotId) {
  const bots = yield* BotService.BotService;
  const bot = yield* bots.get({ id: botId }).pipe(Effect.mapError(() => unavailable()));
  if (bot === null) return yield* invalid("The bot was not found.");
  return bot;
});

const resolveCallerAndTarget = Effect.fn("mcp.agyBots.resolveCallerAndTarget")(function* (input: {
  readonly requestedBotId?: BotId | undefined;
  readonly action: string;
  readonly mutate: boolean;
}) {
  const context = yield* loadCaller();
  const bots = yield* BotService.BotService;
  const callerThread = context.caller;
  const callerBot =
    callerThread === undefined
      ? null
      : yield* bots.threadOwner(callerThread.id).pipe(Effect.mapError(() => unavailable()));

  // Stateless swarm workers (swarmMember === true without persistent bot ownership) cannot mutate bot memory.
  if (input.mutate && callerThread?.lineage?.swarmMember === true && callerBot === null) {
    return yield* denied(
      "Stateless swarm worker threads cannot mutate bot memory. Ask the owning bot or coordinator instead.",
    );
  }

  const targetBotId = input.requestedBotId ?? callerBot?.id;
  if (targetBotId === undefined) {
    return yield* invalid("botId is required when not calling from a bot thread.");
  }

  if (callerBot !== null && callerBot.id !== targetBotId) {
    return yield* denied(
      `A bot's thread can only ${input.action} for itself (@${callerBot.handle}); it cannot access another bot's structured memory.`,
    );
  }

  const bot: BotRecord = yield* requireBot(targetBotId);
  if (input.mutate && bot.archivedAt !== null) {
    return yield* invalid("An archived bot's structured memory cannot be modified.");
  }

  const origin = fencingLinkOrigin(context);
  if (origin !== undefined && !createdOverLink(bot, origin)) {
    yield* assertNotLinked(
      context,
      `${input.action} for @${bot.handle}, a bot that link did not create`,
    );
  }

  return { bot, callerThread, callerBot };
});

export const layer = McpToolAccess.toLayer(AgyBotsV2Toolkit, {
  bot_memory_query: McpToolAccess.reads((input) =>
    Effect.gen(function* () {
      const { bot } = yield* resolveCallerAndTarget({
        requestedBotId: input.botId,
        action: "query memory",
        mutate: false,
      });
      const memory = yield* AgyBotStructuredMemoryService.AgyBotStructuredMemoryService;
      const result = yield* memory
        .query({
          botId: bot.id,
          ...(input.category === undefined ? {} : { category: input.category }),
          ...(input.query === undefined ? {} : { query: input.query }),
          ...(input.pinnedOnly === undefined ? {} : { pinnedOnly: input.pinnedOnly }),
          ...(input.includeArchived === undefined
            ? {}
            : { includeArchived: input.includeArchived }),
          ...(input.tags === undefined ? {} : { tags: input.tags }),
          ...(input.limit === undefined ? {} : { limit: input.limit }),
          ...(input.offset === undefined ? {} : { offset: input.offset }),
        })
        .pipe(Effect.mapError(() => unavailable()));
      return {
        entries: result.entries,
        total: result.total,
        hasMore: result.hasMore,
      };
    }),
  ),

  bot_memory_upsert: McpToolAccess.writes(
    (input) =>
      Effect.gen(function* () {
        const { bot, callerThread, callerBot } = yield* resolveCallerAndTarget({
          requestedBotId: input.botId,
          action: "write memory",
          mutate: true,
        });
        const memory = yield* AgyBotStructuredMemoryService.AgyBotStructuredMemoryService;
        const defaultSource = callerBot !== null ? ("bot_run" as const) : ("user" as const);
        const defaultSourceRef =
          input.sourceRef !== undefined
            ? input.sourceRef
            : callerThread !== undefined
              ? { threadId: callerThread.id }
              : undefined;
        return yield* memory
          .upsert({
            ...(input.id === undefined ? {} : { id: input.id }),
            botId: bot.id,
            category: input.category,
            title: input.title,
            content: input.content,
            ...(input.pinned === undefined ? {} : { pinned: input.pinned }),
            ...(input.tags === undefined ? {} : { tags: input.tags }),
            source: input.source ?? defaultSource,
            ...(defaultSourceRef === undefined ? {} : { sourceRef: defaultSourceRef }),
          })
          .pipe(Effect.mapError(() => unavailable()));
      }),
    { linkedCallers: "allowed" },
  ),

  bot_memory_pin: McpToolAccess.writes(
    (input) =>
      Effect.gen(function* () {
        const { bot } = yield* resolveCallerAndTarget({
          requestedBotId: input.botId,
          action: "pin memory",
          mutate: true,
        });
        const memory = yield* AgyBotStructuredMemoryService.AgyBotStructuredMemoryService;
        return yield* memory
          .pin({
            botId: bot.id,
            id: input.id,
            pinned: input.pinned,
          })
          .pipe(
            Effect.catchTags({
              AgyBotMemoryNotFoundError: (error) => Effect.fail(invalid(error.message)),
              AgyBotStructuredMemoryError: () => Effect.fail(unavailable()),
            }),
          );
      }),
    { linkedCallers: "allowed" },
  ),
});
