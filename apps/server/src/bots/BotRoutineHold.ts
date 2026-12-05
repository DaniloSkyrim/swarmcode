import type { BotRecord, ThreadId } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";

import * as BotStore from "./BotStore.ts";

/**
 * The archived bot whose main chat a task posts into, if any. Archiving pauses a bot's routines;
 * this holds one turned back on while the bot stays archived. A failed read lets the routine run.
 */
export const archivedRoutineBot = Effect.fn("BotRoutineHold.archivedRoutineBot")(function* (
  store: Option.Option<BotStore.BotStore["Service"]>,
  threadId: string | null,
) {
  if (threadId === null || Option.isNone(store)) return null;
  const bot = yield* store.value
    .getBotByMainThreadId(threadId as ThreadId, { includeArchived: true })
    .pipe(Effect.orElseSucceed((): BotRecord | null => null));
  return bot !== null && bot.archivedAt !== null ? bot : null;
});

export const archivedRoutineMessage = (bot: BotRecord) =>
  `@${bot.handle} is archived, so its routines are on hold. Unarchive the bot to run them again.`;
