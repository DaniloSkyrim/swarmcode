import {
  AGY_BOTS_V2_WS_METHODS,
  AgyBotV2RequestError,
  type AgyBotArchetypeHatchInput,
  type AgyBotArchetypesListInput,
  type AgyBotMemoryBulkCleanupInput,
  type AgyBotMemoryDeleteInput,
  type AgyBotMemoryPinInput,
  type AgyBotMemoryQueryInput,
  type AgyBotMemoryUpsertInput,
  type AgyBotPresenceDelta,
  type AgyBotPresenceSubscribeInput,
  type AgyBotProfileGetInput,
  type AgyBotProfileUpdateInput,
  type BotId,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Stream from "effect/Stream";

import type * as BotMemoryService from "../../bots/BotMemoryService.ts";
import type * as BotStore from "../../bots/BotStore.ts";
import type * as AgyBotArchetypeService from "../bots/AgyBotArchetypeService.ts";
import type * as AgyBotPresenceService from "../bots/AgyBotPresenceService.ts";
import type * as AgyBotProfileService from "../bots/AgyBotProfileService.ts";
import type * as AgyBotStructuredMemoryService from "../bots/AgyBotStructuredMemoryService.ts";
import type * as AgyBudgetStore from "../bots/AgyBudgetStore.ts";

const requestError = (message: string, botId?: BotId) =>
  new AgyBotV2RequestError({
    message,
    ...(botId === undefined ? {} : { botId }),
  });

const EMPTY_PRESENCE_DELTA: AgyBotPresenceDelta = {
  fullSnapshot: true,
  entries: [],
  removedBotIds: [],
};

export function makeAgyBotsV2Handlers(deps: {
  readonly botStore: BotStore.BotStore["Service"];
  readonly botMemory: BotMemoryService.BotMemoryService["Service"];
  readonly presence: Option.Option<AgyBotPresenceService.AgyBotPresenceService["Service"]>;
  readonly profiles: Option.Option<AgyBotProfileService.AgyBotProfileService["Service"]>;
  readonly budgets: Option.Option<AgyBudgetStore.AgyBudgetStore["Service"]>;
  readonly archetypes: Option.Option<AgyBotArchetypeService.AgyBotArchetypeService["Service"]>;
  readonly structuredMemory: Option.Option<
    AgyBotStructuredMemoryService.AgyBotStructuredMemoryService["Service"]
  >;
}) {
  const { botStore, botMemory, presence, profiles, budgets, archetypes, structuredMemory } = deps;

  const requireService = <S>(opt: Option.Option<S>, label: string, botId?: BotId) =>
    Effect.fromOption(opt).pipe(
      Effect.mapError(() => requestError(`${label} is unavailable.`, botId)),
    );

  const requireBot = Effect.fn("AgyBotsV2Handlers.requireBot")(function* (botId: BotId) {
    const bot = yield* botStore
      .getBot(botId)
      .pipe(Effect.mapError(() => requestError("Failed to load bot.", botId)));
    if (bot === null) {
      return yield* requestError("Bot not found.", botId);
    }
    return bot;
  });

  return {
    [AGY_BOTS_V2_WS_METHODS.presenceSubscribe]: (_input: AgyBotPresenceSubscribeInput) =>
      Option.match(presence, {
        onNone: () => Stream.succeed(EMPTY_PRESENCE_DELTA),
        onSome: (service) => service.streamDeltas(),
      }),

    [AGY_BOTS_V2_WS_METHODS.profileGet]: Effect.fn("AgyBotsV2Handlers.profileGet")(function* (
      input: AgyBotProfileGetInput,
    ) {
      yield* requireBot(input.botId);
      const profileService = yield* requireService(profiles, "Bot profile service", input.botId);
      const budgetService = yield* requireService(budgets, "Bot budget store", input.botId);
      const profile = yield* profileService
        .getProfile(input.botId)
        .pipe(Effect.mapError(() => requestError("Failed to load bot profile.", input.botId)));
      const usage = yield* budgetService
        .getUsageSnapshot(input.botId)
        .pipe(Effect.mapError(() => requestError("Failed to load bot budget usage.", input.botId)));
      return { profile, usage };
    }),

    [AGY_BOTS_V2_WS_METHODS.profileUpdate]: Effect.fn("AgyBotsV2Handlers.profileUpdate")(function* (
      input: AgyBotProfileUpdateInput,
    ) {
      yield* requireBot(input.botId);
      const profileService = yield* requireService(profiles, "Bot profile service", input.botId);
      const budgetService = yield* requireService(budgets, "Bot budget store", input.botId);
      const profile = yield* profileService
        .updateProfile(input)
        .pipe(Effect.mapError(() => requestError("Failed to update bot profile.", input.botId)));
      const usage = yield* budgetService
        .getUsageSnapshot(input.botId)
        .pipe(Effect.mapError(() => requestError("Failed to load bot budget usage.", input.botId)));
      if (Option.isSome(presence)) {
        const shouldClearBlocked =
          input.paused === false ||
          (!profile.paused &&
            (input.budget !== undefined || input.fallbackModelChain !== undefined));
        if (shouldClearBlocked) {
          yield* presence.value.setBlockedReason(input.botId, null).pipe(Effect.ignore);
        } else {
          yield* presence.value.refreshBot(input.botId).pipe(Effect.ignore);
        }
      }
      return { profile, usage };
    }),

    [AGY_BOTS_V2_WS_METHODS.archetypesList]: Effect.fn("AgyBotsV2Handlers.archetypesList")(
      function* (_input: AgyBotArchetypesListInput) {
        const archetypeService = yield* requireService(archetypes, "Bot archetype service");
        const list = yield* archetypeService.list();
        return { archetypes: list };
      },
    ),

    [AGY_BOTS_V2_WS_METHODS.archetypesHatch]: Effect.fn("AgyBotsV2Handlers.archetypesHatch")(
      function* (input: AgyBotArchetypeHatchInput) {
        const archetypeService = yield* requireService(archetypes, "Bot archetype service");
        return yield* archetypeService.hatch(input).pipe(
          Effect.catchTags({
            AgyBotArchetypeNotFoundError: (error) => Effect.fail(requestError(error.message)),
            AgyBotArchetypeError: () =>
              Effect.fail(requestError("Failed to hatch bot from archetype.")),
          }),
        );
      },
    ),

    [AGY_BOTS_V2_WS_METHODS.memoryQuery]: Effect.fn("AgyBotsV2Handlers.memoryQuery")(function* (
      input: AgyBotMemoryQueryInput,
    ) {
      const bot = yield* requireBot(input.botId);
      const memoryService = yield* requireService(
        structuredMemory,
        "Structured bot memory service",
        input.botId,
      );
      return yield* memoryService
        .query(input, {
          readMarkdown: () =>
            botMemory.readFile(bot, "MEMORY.md").pipe(
              Effect.map((file) => file?.content ?? null),
              Effect.orElseSucceed(() => null),
            ),
        })
        .pipe(
          Effect.mapError(() => requestError("Failed to query structured memory.", input.botId)),
        );
    }),

    [AGY_BOTS_V2_WS_METHODS.memoryUpsert]: Effect.fn("AgyBotsV2Handlers.memoryUpsert")(function* (
      input: AgyBotMemoryUpsertInput,
    ) {
      yield* requireBot(input.botId);
      const memoryService = yield* requireService(
        structuredMemory,
        "Structured bot memory service",
        input.botId,
      );
      return yield* memoryService
        .upsert(input)
        .pipe(
          Effect.mapError(() => requestError("Failed to save structured memory.", input.botId)),
        );
    }),

    [AGY_BOTS_V2_WS_METHODS.memoryPin]: Effect.fn("AgyBotsV2Handlers.memoryPin")(function* (
      input: AgyBotMemoryPinInput,
    ) {
      yield* requireBot(input.botId);
      const memoryService = yield* requireService(
        structuredMemory,
        "Structured bot memory service",
        input.botId,
      );
      return yield* memoryService.pin(input).pipe(
        Effect.catchTags({
          AgyBotMemoryNotFoundError: (error) =>
            Effect.fail(requestError(error.message, input.botId)),
          AgyBotStructuredMemoryError: () =>
            Effect.fail(requestError("Failed to update memory pin state.", input.botId)),
        }),
      );
    }),

    [AGY_BOTS_V2_WS_METHODS.memoryDelete]: Effect.fn("AgyBotsV2Handlers.memoryDelete")(function* (
      input: AgyBotMemoryDeleteInput,
    ) {
      yield* requireBot(input.botId);
      const memoryService = yield* requireService(
        structuredMemory,
        "Structured bot memory service",
        input.botId,
      );
      return yield* memoryService
        .delete(input)
        .pipe(
          Effect.mapError(() => requestError("Failed to delete structured memory.", input.botId)),
        );
    }),

    [AGY_BOTS_V2_WS_METHODS.memoryBulkCleanup]: Effect.fn("AgyBotsV2Handlers.memoryBulkCleanup")(
      function* (input: AgyBotMemoryBulkCleanupInput) {
        yield* requireBot(input.botId);
        const memoryService = yield* requireService(
          structuredMemory,
          "Structured bot memory service",
          input.botId,
        );
        return yield* memoryService
          .bulkCleanup(input)
          .pipe(
            Effect.mapError(() =>
              requestError("Failed to run structured memory cleanup.", input.botId),
            ),
          );
      },
    ),
  };
}
