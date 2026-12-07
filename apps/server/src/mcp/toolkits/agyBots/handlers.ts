import {
  type BotId,
  type BotRecord,
  OrchestratorMcpFailure,
  type SpaceId,
  type ThreadId,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";

import * as AgyBotThreadRegistry from "../../../agy/AgyBotThreadRegistry.ts";
import * as AgyDatabase from "../../../agy/AgyDatabase.ts";
import * as AgyBotStructuredMemoryService from "../../../agy/bots/AgyBotStructuredMemoryService.ts";
import * as AgyBotTriggerEngine from "../../../agy/bots/AgyBotTriggerEngine.ts";
import * as AgyNeedsYouService from "../../../agy/needsYou/AgyNeedsYouService.ts";
import * as AgySpaceService from "../../../agy/spaces/AgySpaceService.ts";
import * as AgySwarm from "../../../agy/swarm/AgySwarm.ts";
import * as AgySwarmUnificationService from "../../../agy/swarm/swarmUnification.ts";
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

const getSwarmThreadBinding = Effect.fn("mcp.agyBots.getSwarmThreadBinding")(function* (
  threadId: ThreadId,
) {
  const registryOpt = yield* Effect.serviceOption(AgyBotThreadRegistry.AgyBotThreadRegistry);
  const dbOpt = yield* Effect.serviceOption(AgyDatabase.AgyDatabase);
  const swarmOpt = yield* Effect.serviceOption(AgySwarm.AgySwarm);
  const bots = yield* BotService.BotService;

  let dbBinding: {
    readonly botId: BotId | null;
    readonly swarmId: string;
    readonly memberName: string;
    readonly readOnly: boolean;
  } | null = null;

  if (Option.isSome(registryOpt)) {
    const bound = yield* registryOpt.value
      .getBinding(threadId)
      .pipe(Effect.orElseSucceed(() => null));
    if (bound !== null) {
      dbBinding = {
        botId: bound.botId,
        swarmId: bound.swarmId,
        memberName: bound.memberName,
        readOnly: bound.readOnly,
      };
    }
  } else if (Option.isSome(dbOpt)) {
    const rows = yield* dbOpt.value.sql<{
      readonly bot_id: string | null;
      readonly swarm_id: string;
      readonly member_name: string;
      readonly read_only: number;
    }>`
      SELECT bot_id, swarm_id, member_name, read_only
      FROM agy_swarm_bot_threads
      WHERE thread_id = ${threadId}
      LIMIT 1
    `.pipe(Effect.orElseSucceed(() => []));
    const row = rows[0];
    if (row !== undefined) {
      dbBinding = {
        botId: row.bot_id as BotId | null,
        swarmId: row.swarm_id,
        memberName: row.member_name,
        readOnly: row.read_only === 1,
      };
    }
  }

  const liveMember =
    Option.isSome(swarmOpt) && swarmOpt.value.memberForThread !== undefined
      ? yield* swarmOpt.value.memberForThread(threadId).pipe(Effect.orElseSucceed(() => null))
      : null;

  if (dbBinding === null && liveMember === null) return null;

  const memberName = liveMember?.memberName ?? dbBinding!.memberName;
  // SECURITY: Only the coordinator may inherit bot ownership from coordinatorThreadId.
  // Stateless swarm workers (memberName !== "coordinator" with dbBinding.botId === null)
  // MUST strictly stay botId === null.
  let botId: BotId | null = dbBinding?.botId ?? liveMember?.botId ?? null;
  if (
    botId === null &&
    memberName === "coordinator" &&
    liveMember !== null &&
    liveMember.coordinatorThreadId !== null
  ) {
    const coordinatorBot = yield* bots
      .threadOwner(liveMember.coordinatorThreadId)
      .pipe(Effect.orElseSucceed(() => null));
    botId = coordinatorBot?.id ?? null;
  }

  return {
    botId,
    swarmId: liveMember?.swarmId ?? dbBinding!.swarmId,
    memberName,
    readOnly: dbBinding?.readOnly === true || liveMember?.readOnly === true,
  };
});

const isStatelessSwarmWorker = (
  callerThread:
    | { readonly lineage?: { readonly swarmMember?: boolean | undefined } | undefined }
    | undefined,
  callerBot: BotRecord | null,
  binding: { readonly botId: BotId | null; readonly memberName: string } | null,
): boolean => {
  if (callerBot !== null) return false;
  if (callerThread?.lineage?.swarmMember === true) return true;
  if (binding !== null && binding.botId === null && binding.memberName !== "coordinator") {
    return true;
  }
  return false;
};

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
  const binding = callerThread === undefined ? null : yield* getSwarmThreadBinding(callerThread.id);

  if (input.mutate && binding?.readOnly === true) {
    return yield* denied("Read-only swarm workers cannot mutate bot memory.");
  }

  // Stateless swarm workers (without persistent bot binding) cannot read or mutate bot memory.
  if (isStatelessSwarmWorker(callerThread, callerBot, binding)) {
    return yield* denied(
      input.mutate
        ? "Stateless swarm worker threads cannot mutate bot memory. Ask the owning bot or coordinator instead."
        : "Stateless swarm worker threads cannot read persistent bot structured memory.",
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

const resolveSpaceAccess = Effect.fn("mcp.agyBots.resolveSpaceAccess")(function* (input: {
  readonly spaceId: SpaceId;
  readonly mutate: boolean;
}) {
  const context = yield* loadCaller();
  const bots = yield* BotService.BotService;
  const spaces = yield* AgySpaceService.AgySpaceService;
  const callerThread = context.caller;
  const callerBot =
    callerThread === undefined
      ? null
      : yield* bots.threadOwner(callerThread.id).pipe(Effect.mapError(() => unavailable()));
  const binding = callerThread === undefined ? null : yield* getSwarmThreadBinding(callerThread.id);

  if (input.mutate && binding?.readOnly === true) {
    return yield* denied("Read-only swarm workers cannot write shared space artifacts.");
  }

  const effectiveBot: BotRecord | null =
    callerBot !== null
      ? callerBot
      : binding?.botId !== null && binding?.botId !== undefined
        ? yield* bots.get({ id: binding.botId }).pipe(Effect.mapError(() => unavailable()))
        : null;

  const isSwarmWorker = callerThread?.lineage?.swarmMember === true || binding !== null;
  if (isSwarmWorker && effectiveBot === null) {
    return yield* denied(
      "Stateless swarm workers without an owning bot cannot access shared spaces.",
    );
  }

  const origin = fencingLinkOrigin(context);
  if (origin !== undefined) {
    if (effectiveBot === null || !createdOverLink(effectiveBot, origin)) {
      yield* assertNotLinked(
        context,
        input.mutate ? "write shared space artifacts" : "read shared space artifacts",
      );
    }
  }

  if (effectiveBot !== null) {
    if (effectiveBot.archivedAt !== null) {
      return yield* denied("Archived bots cannot access shared spaces.");
    }
    const isMember = yield* spaces
      .isBotMember(input.spaceId, effectiveBot.id)
      .pipe(Effect.mapError(() => unavailable()));
    if (!isMember) {
      return yield* denied(
        `Bot @${effectiveBot.handle} is not a member of shared space "${input.spaceId}".`,
      );
    }
  }

  return { callerThread, callerBot: effectiveBot, binding };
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

  bot_request_human_handoff: McpToolAccess.actsAsCaller((input) =>
    Effect.gen(function* () {
      const context = yield* loadCaller();
      const bots = yield* BotService.BotService;
      const needsYou = yield* AgyNeedsYouService.AgyNeedsYouService;
      const callerThread = context.caller;
      const callerBot =
        callerThread === undefined
          ? null
          : yield* bots.threadOwner(callerThread.id).pipe(Effect.mapError(() => unavailable()));
      const targetThreadId = callerThread?.id ?? callerBot?.mainThreadId ?? null;
      if (targetThreadId === null) {
        return yield* invalid(
          "bot_request_human_handoff requires an active thread or a bot with a main thread.",
        );
      }
      const binding =
        callerThread === undefined ? null : yield* getSwarmThreadBinding(callerThread.id);
      const browserProfileId =
        input.browserProfileId !== undefined
          ? input.browserProfileId
          : (callerBot?.browserProfileId ?? null);

      return yield* needsYou
        .requestHumanHandoff({
          botId: callerBot?.id ?? binding?.botId ?? null,
          swarmId: binding?.swarmId ?? null,
          threadId: targetThreadId,
          previewTabId: input.previewTabId ?? null,
          browserProfileId,
          reason: input.reason,
          url: input.url ?? null,
          instructions: input.instructions,
          ...(input.title === undefined ? {} : { title: input.title }),
          ...(input.ttlMinutes === undefined ? {} : { ttlMinutes: input.ttlMinutes }),
        })
        .pipe(Effect.mapError((error) => invalid(error.message)));
    }),
  ),

  bot_handoff: McpToolAccess.writes(
    (input) =>
      Effect.gen(function* () {
        const context = yield* loadCaller();
        const bots = yield* BotService.BotService;
        const callerThread = context.caller;
        const callerBot =
          callerThread === undefined
            ? null
            : yield* bots.threadOwner(callerThread.id).pipe(Effect.mapError(() => unavailable()));
        const binding =
          callerThread === undefined ? null : yield* getSwarmThreadBinding(callerThread.id);
        if (binding?.readOnly === true) {
          return yield* denied("Read-only swarm workers cannot emit bot handoffs.");
        }
        const effectiveBot =
          callerBot !== null
            ? callerBot
            : binding?.botId !== null && binding?.botId !== undefined
              ? yield* bots.get({ id: binding.botId }).pipe(Effect.mapError(() => unavailable()))
              : null;
        if (effectiveBot === null) {
          return yield* denied("bot_handoff must be called from an active bot thread.");
        }
        if (effectiveBot.archivedAt !== null) {
          return yield* denied("Archived bots cannot emit bot handoffs.");
        }
        const origin = fencingLinkOrigin(context);
        if (origin !== undefined && !createdOverLink(effectiveBot, origin)) {
          yield* assertNotLinked(context, `emit a bot handoff from @${effectiveBot.handle}`);
        }
        const triggerEngineOpt = yield* Effect.serviceOption(
          AgyBotTriggerEngine.AgyBotTriggerEngine,
        );
        if (Option.isNone(triggerEngineOpt)) {
          return yield* unavailable();
        }
        const firedTriggerIds = yield* triggerEngineOpt.value.emitBotHandoff({
          fromBotId: effectiveBot.id,
          ...(input.toBotId === undefined ? {} : { toBotId: input.toBotId }),
          ...(input.tag === undefined ? {} : { tag: input.tag }),
          prompt: input.prompt,
          ...(callerThread === undefined ? {} : { threadId: callerThread.id }),
        });
        return { firedTriggerIds: [...firedTriggerIds] };
      }),
    { linkedCallers: "allowed" },
  ),

  space_list: McpToolAccess.reads((input) =>
    Effect.gen(function* () {
      const context = yield* loadCaller();
      const bots = yield* BotService.BotService;
      const spaces = yield* AgySpaceService.AgySpaceService;
      const callerThread = context.caller;
      const callerBot =
        callerThread === undefined
          ? null
          : yield* bots.threadOwner(callerThread.id).pipe(Effect.mapError(() => unavailable()));
      const binding =
        callerThread === undefined ? null : yield* getSwarmThreadBinding(callerThread.id);
      const effectiveBot =
        callerBot !== null
          ? callerBot
          : binding?.botId !== null && binding?.botId !== undefined
            ? yield* bots.get({ id: binding.botId }).pipe(Effect.mapError(() => unavailable()))
            : null;
      const isSwarmWorker = callerThread?.lineage?.swarmMember === true || binding !== null;
      if (isSwarmWorker && effectiveBot === null) {
        return { spaces: [] };
      }
      const origin = fencingLinkOrigin(context);
      if (
        origin !== undefined &&
        (effectiveBot === null || !createdOverLink(effectiveBot, origin))
      ) {
        yield* assertNotLinked(context, "list shared spaces");
      }
      return yield* spaces
        .list({
          ...(input.includeArchived === undefined
            ? {}
            : { includeArchived: input.includeArchived }),
          ...(effectiveBot === null ? {} : { botId: effectiveBot.id }),
        })
        .pipe(Effect.mapError(() => unavailable()));
    }),
  ),

  space_read: McpToolAccess.reads((input) =>
    Effect.gen(function* () {
      yield* resolveSpaceAccess({ spaceId: input.spaceId, mutate: false });
      const spaces = yield* AgySpaceService.AgySpaceService;
      return yield* spaces
        .readArtifact({
          spaceId: input.spaceId,
          relativePath: input.relativePath,
        })
        .pipe(
          Effect.catchTags({
            AgySpaceNotFoundError: (error) => Effect.fail(invalid(error.message)),
            AgySpacePathError: (error) => Effect.fail(invalid(error.message)),
            AgySpaceError: () => Effect.fail(unavailable()),
          }),
        );
    }),
  ),

  space_write: McpToolAccess.writes(
    (input) =>
      Effect.gen(function* () {
        const { callerBot, binding } = yield* resolveSpaceAccess({
          spaceId: input.spaceId,
          mutate: true,
        });
        const spaces = yield* AgySpaceService.AgySpaceService;
        return yield* spaces
          .writeArtifact({
            spaceId: input.spaceId,
            relativePath: input.relativePath,
            content: input.content,
            ...(input.title === undefined ? {} : { title: input.title }),
            ...(input.mimeType === undefined ? {} : { mimeType: input.mimeType }),
            ...(input.expectedSha256 === undefined ? {} : { expectedSha256: input.expectedSha256 }),
            createdByBotId: callerBot?.id ?? binding?.botId ?? null,
            createdBySwarmId: binding?.swarmId ?? null,
          })
          .pipe(
            Effect.catchTags({
              AgySpaceNotFoundError: (error) => Effect.fail(invalid(error.message)),
              AgySpacePathError: (error) => Effect.fail(invalid(error.message)),
              AgySpaceConflictError: (error) => Effect.fail(invalid(error.message)),
              AgySpaceSizeLimitError: (error) => Effect.fail(invalid(error.message)),
              AgySpaceError: () => Effect.fail(unavailable()),
            }),
          );
      }),
    { linkedCallers: "allowed" },
  ),

  bot_escalate_to_swarm: McpToolAccess.writes(
    (input) =>
      Effect.gen(function* () {
        const context = yield* loadCaller();
        const bots = yield* BotService.BotService;
        const callerThread = context.caller;
        const callerBot =
          callerThread === undefined
            ? null
            : yield* bots.threadOwner(callerThread.id).pipe(Effect.mapError(() => unavailable()));
        const binding =
          callerThread === undefined ? null : yield* getSwarmThreadBinding(callerThread.id);
        if (binding?.readOnly === true) {
          return yield* denied("Read-only swarm workers cannot escalate a bot to a swarm.");
        }
        if (isStatelessSwarmWorker(callerThread, callerBot, binding)) {
          return yield* denied(
            "Stateless swarm workers cannot escalate a persistent bot to a swarm.",
          );
        }
        const targetBotId = input.botId ?? callerBot?.id;
        if (targetBotId === undefined) {
          return yield* invalid("botId is required when not calling from a bot thread.");
        }
        if (callerBot !== null && callerBot.id !== targetBotId) {
          return yield* denied(
            `A bot's thread can only escalate itself (@${callerBot.handle}) to a swarm.`,
          );
        }
        const bot = yield* requireBot(targetBotId);
        if (bot.archivedAt !== null) {
          return yield* invalid("An archived bot cannot be escalated to a swarm.");
        }
        const origin = fencingLinkOrigin(context);
        if (origin !== undefined && !createdOverLink(bot, origin)) {
          yield* assertNotLinked(
            context,
            `escalate @${bot.handle} to a swarm, a bot that link did not create`,
          );
        }
        if (origin !== undefined && input.recruitBotIds !== undefined) {
          for (const recruitId of input.recruitBotIds) {
            const recruit = yield* requireBot(recruitId);
            if (!createdOverLink(recruit, origin)) {
              yield* assertNotLinked(
                context,
                `recruit @${recruit.handle}, a bot that link did not create`,
              );
            }
          }
        }
        const sourceThreadId = input.sourceThreadId ?? callerThread?.id ?? bot.mainThreadId;
        if (sourceThreadId === null || sourceThreadId === undefined) {
          return yield* invalid(
            "sourceThreadId is required when calling outside an active thread and the bot has no main thread.",
          );
        }
        const unificationOpt = yield* Effect.serviceOption(
          AgySwarmUnificationService.AgySwarmUnificationService,
        );
        if (Option.isNone(unificationOpt)) {
          return yield* unavailable();
        }
        return yield* unificationOpt.value
          .escalateBotToSwarm({
            botId: bot.id,
            sourceThreadId,
            ...(input.goal === undefined ? {} : { goal: input.goal }),
            ...(input.title === undefined ? {} : { title: input.title }),
            ...(input.strategy === undefined ? {} : { strategy: input.strategy }),
            ...(input.kind === undefined ? {} : { kind: input.kind }),
            ...(input.inheritMemory === undefined ? {} : { inheritMemory: input.inheritMemory }),
            ...(input.inheritRecentMessages === undefined
              ? {}
              : { inheritRecentMessages: input.inheritRecentMessages }),
            ...(input.recruitBotIds === undefined ? {} : { recruitBotIds: input.recruitBotIds }),
            ...(input.workspace === undefined ? {} : { workspace: input.workspace }),
            ...(input.projectId === undefined ? {} : { projectId: input.projectId }),
          })
          .pipe(Effect.mapError((error) => invalid(error.message)));
      }),
    { linkedCallers: "allowed" },
  ),

  swarm_consolidate_to_bots: McpToolAccess.writes(
    (input) =>
      Effect.gen(function* () {
        const context = yield* loadCaller();
        const bots = yield* BotService.BotService;
        const callerThread = context.caller;
        const callerBot =
          callerThread === undefined
            ? null
            : yield* bots.threadOwner(callerThread.id).pipe(Effect.mapError(() => unavailable()));
        const binding =
          callerThread === undefined ? null : yield* getSwarmThreadBinding(callerThread.id);
        if (binding?.readOnly === true) {
          return yield* denied("Read-only swarm workers cannot consolidate swarm learnings.");
        }
        if (isStatelessSwarmWorker(callerThread, callerBot, binding)) {
          return yield* denied(
            "Stateless swarm workers cannot consolidate learnings into persistent bots.",
          );
        }
        const targetThreadId = input.threadId ?? callerThread?.id;
        if (targetThreadId === undefined) {
          return yield* invalid("threadId is required when not calling from a swarm thread.");
        }
        const origin = fencingLinkOrigin(context);
        if (origin !== undefined && input.targetBotIds !== undefined) {
          for (const targetBotId of input.targetBotIds) {
            const bot = yield* requireBot(targetBotId);
            if (!createdOverLink(bot, origin)) {
              yield* assertNotLinked(
                context,
                `consolidate learnings to @${bot.handle}, a bot that link did not create`,
              );
            }
          }
        }
        const unificationOpt = yield* Effect.serviceOption(
          AgySwarmUnificationService.AgySwarmUnificationService,
        );
        if (Option.isNone(unificationOpt)) {
          return yield* unavailable();
        }
        return yield* unificationOpt.value
          .distillLearnings({
            threadId: targetThreadId,
            ...(input.proposalId === undefined ? {} : { proposalId: input.proposalId }),
            ...(input.forceRegenerate === undefined
              ? {}
              : { forceRegenerate: input.forceRegenerate }),
            ...(input.targetBotIds === undefined ? {} : { targetBotIds: input.targetBotIds }),
            ...(input.createNeedsYouCard === undefined
              ? {}
              : { createNeedsYouCard: input.createNeedsYouCard }),
          })
          .pipe(Effect.mapError((error) => invalid(error.message)));
      }),
    { linkedCallers: "allowed" },
  ),
});
