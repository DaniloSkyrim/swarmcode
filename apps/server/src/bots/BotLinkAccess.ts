import type {
  BotRecord,
  OrchestrationV2LinkOrigin,
  OrchestrationV2ThreadShell,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";

import * as BotStore from "./BotStore.ts";

/** Whether the link `origin` names created `bot`, as a link below full access must have. */
export const createdOverLink = (
  bot: Pick<BotRecord, "provenance">,
  origin: Pick<OrchestrationV2LinkOrigin, "sessionId">,
) => bot.provenance?.kind === "thread" && bot.provenance.linkOrigin?.sessionId === origin.sessionId;

/**
 * Whether `thread` is the work of a bot that the link `origin` names created: a thread that bot
 * manages, or its main thread. Such a link may message and steer it like the threads it started.
 */
export const isLinkBotThread = Effect.fn("BotLinkAccess.isLinkBotThread")(function* (
  origin: Pick<OrchestrationV2LinkOrigin, "sessionId">,
  thread: Pick<OrchestrationV2ThreadShell, "id" | "managedByBotId">,
) {
  // Without bots here, no thread is a bot's.
  const store = yield* Effect.serviceOption(BotStore.BotStore);
  if (Option.isNone(store)) return false;
  if (thread.managedByBotId !== undefined) {
    const bot = yield* store.value
      .getBot(thread.managedByBotId)
      .pipe(Effect.orElseSucceed(() => null));
    return bot !== null && createdOverLink(bot, origin);
  }
  const bots = yield* store.value
    .listBots({ includeArchived: true })
    .pipe(Effect.orElseSucceed((): ReadonlyArray<BotRecord> => []));
  return bots.some((bot) => bot.mainThreadId === thread.id && createdOverLink(bot, origin));
});
