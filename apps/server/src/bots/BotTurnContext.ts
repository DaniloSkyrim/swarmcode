import type { OrchestrationV2ThreadProjection } from "@t3tools/contracts";
import type * as ProviderAdapter from "@t3tools/provider-core/server/ProviderAdapter";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";

import * as BotService from "./BotService.ts";
import * as BotMemoryService from "./BotMemoryService.ts";
import * as BotConnectedAppsService from "./BotConnectedAppsService.ts";
import * as AgyBotStructuredMemoryService from "../agy/bots/AgyBotStructuredMemoryService.ts";
import * as AgySpaceService from "../agy/spaces/AgySpaceService.ts";

const quoteJsonString = (value: string): string => JSON.stringify(value);

export const makeBotTurnContext = Effect.gen(function* () {
  const botServices = yield* Effect.all({
    bots: Effect.serviceOption(BotService.BotService),
    memory: Effect.serviceOption(BotMemoryService.BotMemoryService),
    connectedApps: Effect.serviceOption(BotConnectedAppsService.BotConnectedAppsService),
    structuredMemory: Effect.serviceOption(
      AgyBotStructuredMemoryService.AgyBotStructuredMemoryService,
    ),
    spaces: Effect.serviceOption(AgySpaceService.AgySpaceService),
  });

  const mergeAppContext = (
    appContext: ProviderAdapter.ProviderAdapterV2TurnInput["appContext"],
    additions: ProviderAdapter.ProviderAdapterV2TurnInput["appContext"],
  ): ProviderAdapter.ProviderAdapterV2TurnInput["appContext"] => {
    const merged = [...(appContext ?? []), ...(additions ?? [])];
    return merged.length === 0 ? undefined : merged;
  };

  const botPromptContext = Effect.fnUntraced(function* (
    thread: OrchestrationV2ThreadProjection["thread"],
  ) {
    const bots = Option.getOrUndefined(botServices.bots);
    const memory = Option.getOrUndefined(botServices.memory);
    const connectedApps = Option.getOrUndefined(botServices.connectedApps);
    if (bots === undefined || memory === undefined || connectedApps === undefined) return [];
    const bot = yield* bots.threadOwner(thread.id).pipe(Effect.orElseSucceed(() => null));
    if (bot === null || bot.archivedAt !== null) return [];
    const sections = yield* memory.buildBotPromptSections(bot).pipe(
      Effect.catch((error) =>
        Effect.logWarning("Could not build bot memory prompt context", {
          botId: bot.id,
          threadId: thread.id,
          error,
        }).pipe(Effect.as(null)),
      ),
    );
    const connected = yield* connectedApps
      .resolveForBot(bot.connectedAppIds, bot.connectedAppScopes)
      .pipe(
        Effect.catch((error) =>
          Effect.logWarning("Could not resolve bot connected apps", {
            botId: bot.id,
            threadId: thread.id,
            error,
          }).pipe(Effect.as(null)),
        ),
      );
    const fallbackIdentity = bot.rolePrompt.trim();
    const identityBody =
      sections?.identity.content ?? (fallbackIdentity.length === 0 ? null : fallbackIdentity);
    const browserLine =
      bot.browserProfileId === null
        ? null
        : `Browser profile: ${quoteJsonString(bot.browserProfileId)} (used automatically by preview_open unless you pass another profileId or ephemeral: true).`;
    const identityText = [
      `<bot_persona id=${quoteJsonString(bot.id)} name=${quoteJsonString(bot.name)} handle=${quoteJsonString(bot.handle)} threadId=${quoteJsonString(thread.id)}>`,
      `You are running as the bot ${bot.name} (@${bot.handle}, botId=${quoteJsonString(bot.id)}) in thread ${quoteJsonString(thread.id)}. Stay in this persona unless the user explicitly changes it.`,
      "You can read other threads with t3_thread_read, reply or message threads with t3_thread_send / t3_thread_launch (within your runtime mode), and collaborate with other bots via bot_list and t3_thread_send (using the target bot's mainThreadId).",
      ...(browserLine === null ? [] : [browserLine]),
      ...(identityBody === null ? [] : [identityBody]),
      "</bot_persona>",
    ].join("\n\n");
    const identityUpdatedAt =
      sections !== null && sections.identity.updatedAt > bot.updatedAt
        ? sections.identity.updatedAt
        : bot.updatedAt;
    const entries: Array<{
      readonly key: string;
      readonly text: string;
      readonly updatedAt: string;
    }> = [{ key: `bot_identity_${bot.id}`, text: identityText, updatedAt: identityUpdatedAt }];
    if (sections !== null) {
      entries.push({
        key: `bot_memory_${bot.id}`,
        text: `<bot_memory id=${quoteJsonString(bot.id)}>\n\n${sections.memory.content}\n\n</bot_memory>`,
        updatedAt: sections.memory.updatedAt,
      });
    }
    const structuredMemory = Option.getOrUndefined(botServices.structuredMemory);
    if (structuredMemory !== undefined) {
      const structured = yield* structuredMemory
        .buildPromptSection(bot.id)
        .pipe(Effect.catchCause(() => Effect.succeed(null)));
      if (structured !== null) {
        entries.push({
          key: `bot_structured_memory_${bot.id}`,
          text: structured.text,
          updatedAt: structured.updatedAt,
        });
      }
    }
    const spaces = Option.getOrUndefined(botServices.spaces);
    if (spaces !== undefined) {
      const spacePrompt = yield* spaces
        .buildPromptSection(bot.id)
        .pipe(Effect.catchCause(() => Effect.succeed(null)));
      if (spacePrompt !== null) {
        entries.push({
          key: `bot_shared_space_${bot.id}`,
          text: spacePrompt.text,
          updatedAt: spacePrompt.updatedAt,
        });
      }
    }
    if (connected !== null && connected.promptInstructions.trim().length > 0) {
      entries.push({
        key: `bot_apps_${bot.id}`,
        text: `<bot_apps id=${quoteJsonString(bot.id)}>\n\n${connected.promptInstructions}\n\n</bot_apps>`,
        updatedAt: bot.updatedAt,
      });
    }
    return entries;
  });

  const withBotPromptContext = <
    Input extends {
      readonly appContext?: ProviderAdapter.ProviderAdapterV2TurnInput["appContext"];
    },
  >(
    thread: OrchestrationV2ThreadProjection["thread"],
    input: Input,
    start: (input: Input) => Effect.Effect<void, ProviderAdapter.ProviderAdapterV2Error>,
  ) =>
    botPromptContext(thread).pipe(
      Effect.flatMap((additions) =>
        additions.length === 0
          ? start(input)
          : start({ ...input, appContext: mergeAppContext(input.appContext, additions) }),
      ),
    );

  const makeBotContextSession = (
    session: ProviderAdapter.ProviderAdapterV2SessionRuntime,
    thread: OrchestrationV2ThreadProjection["thread"],
  ): ProviderAdapter.ProviderAdapterV2SessionRuntime => ({
    ...session,
    startTurn: (input) => withBotPromptContext(thread, input, session.startTurn),
    ...(session.resumeTurn === undefined
      ? {}
      : {
          resumeTurn: (input: ProviderAdapter.ProviderAdapterV2ResumeTurnInput) =>
            withBotPromptContext(thread, input, session.resumeTurn!),
        }),
    ...(session.compactThread === undefined
      ? {}
      : {
          compactThread: (input: Parameters<typeof session.startTurn>[0]) =>
            withBotPromptContext(thread, input, session.compactThread!),
        }),
  });

  return makeBotContextSession;
});
