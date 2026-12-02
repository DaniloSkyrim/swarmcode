import {
  scheduledTaskThreadMode,
  type BotId,
  type BotRecord,
  type ModelSelection,
  type ScheduledTask,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";

import * as BotStore from "./BotStore.ts";
import type * as ThreadManagement from "../orchestration-v2/ThreadManagementService.ts";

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
export const isRoutineOnHold = (
  owner: BotRecord | null,
): owner is BotRecord & { readonly archivedAt: string } =>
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

export const routineMainThread = Effect.fn("BotRoutine.mainThread")(function* (
  owner: BotRecord | null,
  task: ScheduledTask,
  getThreadShell: ThreadManagement.ThreadManagementService["Service"]["getThreadShell"],
) {
  if (
    owner?.mainThreadId == null ||
    task.threadId !== null ||
    scheduledTaskThreadMode(task) === "new_thread" ||
    task.workspaceStrategy.type !== "root"
  ) {
    return null;
  }
  const thread = yield* getThreadShell(owner.mainThreadId).pipe(Effect.orElseSucceed(() => null));
  // A routine must keep its project checkout and execution modes.
  return thread !== null &&
    thread.deletedAt === null &&
    thread.archivedAt === null &&
    thread.managedByBotId === owner.id &&
    thread.projectId === task.projectId &&
    thread.worktreePath === null &&
    thread.runtimeMode === task.runtimeMode &&
    thread.interactionMode === task.interactionMode
    ? thread.id
    : null;
});
