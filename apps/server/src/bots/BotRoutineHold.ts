import type { BotId, BotRecord } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";

import * as BotStore from "./BotStore.ts";

/**
 * The archived bot that owns a routine, if any. Archiving holds a bot's routines rather than
 * pausing them, so unarchiving brings back exactly the ones that were on. A failed read lets
 * the routine run, as it did before bots could be archived.
 */
export const archivedRoutineOwner = Effect.fn("BotRoutineHold.archivedRoutineOwner")(function* (
  store: Option.Option<BotStore.BotStore["Service"]>,
  botId: BotId | undefined,
) {
  if (botId === undefined || Option.isNone(store)) return null;
  const bot: BotRecord | null = yield* store.value
    .getBot(botId)
    .pipe(Effect.orElseSucceed(() => null));
  return bot === null || bot.archivedAt === null ? null : bot;
});

export const archivedRoutineMessage = (bot: BotRecord) =>
  `@${bot.handle} is archived, so its routines are on hold. Unarchive the bot to run them again.`;
