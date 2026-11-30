import type { OrchestrationV2ThreadProjection } from "@t3tools/contracts";
import type * as ProviderAdapter from "@t3tools/provider-core/server/ProviderAdapter";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";

import * as BotService from "./BotService.ts";
import * as BotMemoryService from "./BotMemoryService.ts";
import * as BotConnectedAppsService from "./BotConnectedAppsService.ts";

const quoteJsonString = (value: string): string => JSON.stringify(value);

export const makeBotTurnContext = Effect.gen(function* () {
  const botServices = yield* Effect.all({
    bots: Effect.serviceOption(BotService.BotService),
    memory: Effect.serviceOption(BotMemoryService.BotMemoryService),
    connectedApps: Effect.serviceOption(BotConnectedAppsService.BotConnectedAppsService),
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
    const bot =
      thread.managedByBotId !== undefined
        ? yield* bots.get({ id: thread.managedByBotId }).pipe(Effect.orElseSucceed(() => null))
        : ((yield* bots.list().pipe(Effect.orElseSucceed(() => [] as const))).find(
            (candidate) => candidate.mainThreadId === thread.id && candidate.archivedAt === null,
          ) ?? null);
    if (bot === null || bot.archivedAt !== null) return [];
    const memoryContext = yield* memory.buildBotPromptContext(bot).pipe(
      Effect.catch((error) =>
        Effect.logWarning("Could not build bot memory prompt context", {
          botId: bot.id,
          threadId: thread.id,
          error,
        }).pipe(Effect.as(null)),
      ),
    );
    const connected = yield* connectedApps.resolveForBot(bot.connectedAppIds).pipe(
      Effect.catch((error) =>
        Effect.logWarning("Could not resolve bot connected apps", {
          botId: bot.id,
          threadId: thread.id,
          error,
        }).pipe(Effect.as(null)),
      ),
    );
    const fallbackIdentity = bot.rolePrompt.trim();
    const body = memoryContext ?? (fallbackIdentity.length === 0 ? null : fallbackIdentity);
    const text = [
      `<bot_persona id=${quoteJsonString(bot.id)} name=${quoteJsonString(bot.name)} handle=${quoteJsonString(bot.handle)} threadId=${quoteJsonString(thread.id)}>`,
      `You are running as the bot ${bot.name} (@${bot.handle}, botId=${quoteJsonString(bot.id)}) in thread ${quoteJsonString(thread.id)}. Stay in this persona unless the user explicitly changes it.`,
      "You can read other threads with t3_thread_read, reply or message threads with t3_thread_send / t3_thread_launch (within your runtime mode), and collaborate with other bots via bot_list and bot_handoff.",
      ...(body === null ? [] : [body]),
      ...(connected === null ? [] : [connected.promptInstructions]),
      "</bot_persona>",
    ].join("\n\n");
    return [{ key: `bot_persona_${bot.id}`, text, updatedAt: bot.updatedAt }];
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
