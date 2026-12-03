import type { BotRecord } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";

import * as BotStore from "./BotStore.ts";

/**
 * The archived bot whose main chat a task posts into, if any. Archiving holds a bot's routines
 * rather than pausing them, so unarchiving brings back exactly the ones that were on. A failed
 * read lets the routine run.
 */
export const archivedRoutineBot = Effect.fn("BotRoutineHold.archivedRoutineBot")(function* (
  store: Option.Option<BotStore.BotStore["Service"]>,
  threadId: string | null,
) {
  if (threadId === null || Option.isNone(store)) return null;
  const bots = yield* store.value
    .listBots({ includeArchived: true })
    .pipe(Effect.orElseSucceed((): ReadonlyArray<BotRecord> => []));
  return bots.find((bot) => bot.mainThreadId === threadId && bot.archivedAt !== null) ?? null;
});

export const archivedRoutineMessage = (bot: BotRecord) =>
  `@${bot.handle} is archived, so its routines are on hold. Unarchive the bot to run them again.`;
