import type { BotRecord, ThreadId } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";

import * as AgyBotProfileService from "../agy/bots/AgyBotProfileService.ts";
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

/**
 * The paused bot whose main chat a task posts into, if any. Pausing via `AgyBotRunControlService`
 * holds R3 routines until the bot is resumed. A failed read lets the routine run.
 */
export const pausedRoutineBot = Effect.fn("BotRoutineHold.pausedRoutineBot")(function* (
  store: Option.Option<BotStore.BotStore["Service"]>,
  threadId: string | null,
) {
  if (threadId === null || Option.isNone(store)) return null;
  const profiles = Option.getOrUndefined(
    yield* Effect.serviceOption(AgyBotProfileService.AgyBotProfileService),
  );
  if (profiles === undefined) return null;
  const bot = yield* store.value
    .getBotByMainThreadId(threadId as ThreadId, { includeArchived: false })
    .pipe(Effect.orElseSucceed((): BotRecord | null => null));
  if (bot === null) return null;
  const paused = yield* profiles.isPaused(bot.id).pipe(Effect.orElseSucceed(() => false));
  return paused ? bot : null;
});

export const archivedRoutineMessage = (bot: BotRecord) =>
  `@${bot.handle} is archived, so its routines are on hold. Unarchive the bot to run them again.`;

export const pausedRoutineMessage = (bot: BotRecord) =>
  `@${bot.handle} is paused, so its routines are on hold. Resume the bot to run them again.`;
