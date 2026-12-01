import type { BotId, BotRecord, ModelSelection } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";

import * as BotStore from "./BotStore.ts";

/** The bot that owns a routine, if any. A failed read lets the routine run as stored. */
export const routineOwner = Effect.fn("BotRoutineHold.routineOwner")(function* (
  store: Option.Option<BotStore.BotStore["Service"]>,
  botId: BotId | undefined,
) {
  if (botId === undefined || Option.isNone(store)) return null;
  const bot: BotRecord | null = yield* store.value
    .getBot(botId)
    .pipe(Effect.orElseSucceed(() => null));
  return bot;
});

/**
 * Archiving holds a bot's routines rather than pausing them, so unarchiving brings back exactly
 * the ones that were on.
 */
export const isRoutineOnHold = (owner: BotRecord | null): owner is BotRecord =>
  owner !== null && owner.archivedAt !== null;

export const archivedRoutineMessage = (bot: BotRecord) =>
  `@${bot.handle} is archived, so its routines are on hold. Unarchive the bot to run them again.`;

/**
 * A routine stores the model its bot had when it was scheduled. No R3 surface picks a model per
 * routine, so a bot's routine follows the bot's current model; the stored one is the fallback.
 */
export const routineModelSelection = (
  owner: BotRecord | null,
  stored: ModelSelection,
): ModelSelection => owner?.preferredModelSelection ?? stored;
