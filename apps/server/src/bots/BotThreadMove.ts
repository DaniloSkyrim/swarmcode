import type { BotThreadsMoveInput, BotThreadsMoveResult, CommandId } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

import * as ThreadManagement from "../orchestration-v2/ThreadManagementService.ts";
import * as BotStore from "./BotStore.ts";

export class BotThreadMoveRefusedError extends Schema.TaggedError<
  BotThreadMoveRefusedError,
  { readonly brand: unique symbol }
>()("BotThreadMoveRefusedError", { reason: Schema.String }) {
  override get message(): string {
    return this.reason;
  }
}

export class BotThreadMoveError extends Schema.TaggedError<
  BotThreadMoveError,
  { readonly brand: unique symbol }
>()("BotThreadMoveError", { operation: Schema.String, cause: Schema.Defect() }) {
  override get message(): string {
    return "Moving the thread to another bot failed.";
  }
}

const refused = (reason: string) => new BotThreadMoveRefusedError({ reason });
const failed = (operation: string) => (cause: unknown) =>
  new BotThreadMoveError({ operation, cause });

/**
 * Hands a thread to a bot: from the bot that manages it, or from no bot at all. Only the manager
 * changes: a running turn and its provider session keep going, and the bot inbox follows the
 * thread when it sees the change. It assumes nothing about who calls it; callers check that.
 */
export const moveThreadToBot = Effect.fn("BotThreadMove.moveThreadToBot")(function* (
  input: BotThreadsMoveInput & { readonly commandId: CommandId },
): Effect.fn.Return<
  BotThreadsMoveResult,
  BotThreadMoveRefusedError | BotThreadMoveError,
  BotStore.BotStore | ThreadManagement.ThreadManagementService
> {
  const store = yield* BotStore.BotStore;
  const threads = yield* ThreadManagement.ThreadManagementService;
  const shell = yield* threads
    .getThreadShell(input.threadId)
    .pipe(Effect.mapError(failed("thread.get")));
  if (shell === null || shell.deletedAt !== null) {
    return yield* refused("That thread no longer exists.");
  }
  const fromBotId = shell.managedByBotId ?? shell.managedByLinkedBot?.botId ?? null;
  if (input.toBotEnvironmentId !== undefined) {
    // The bot lives on a linked environment, which the client that offered it can reach.
    const bots = yield* store
      .listBots({ includeArchived: true })
      .pipe(Effect.mapError(failed("bots.list")));
    if (bots.some((bot) => bot.mainThreadId === shell.id)) {
      return yield* refused("A bot's main thread stays with its bot.");
    }
    const result = { threadId: shell.id, fromBotId, toBotId: input.toBotId };
    const current = shell.managedByLinkedBot;
    if (current?.botId === input.toBotId && current.environmentId === input.toBotEnvironmentId) {
      return result;
    }
    yield* threads
      .dispatch({
        type: "thread.bot-manager.set",
        commandId: input.commandId,
        threadId: shell.id,
        managedByBotId: input.toBotId,
        botEnvironmentId: input.toBotEnvironmentId,
      })
      .pipe(Effect.mapError(failed("thread.dispatch")));
    return result;
  }
  const toBot = yield* store.getBot(input.toBotId).pipe(Effect.mapError(failed("bot.get")));
  if (toBot === null || toBot.archivedAt !== null) {
    return yield* refused("The bot to move the thread to was not found.");
  }
  const bots = yield* store
    .listBots({ includeArchived: true })
    .pipe(Effect.mapError(failed("bots.list")));
  // A bot's main thread can predate managedByBotId, so its bot owns it either way.
  const mainOwner = bots.find((bot) => bot.mainThreadId === shell.id);
  if (mainOwner !== undefined && mainOwner.id !== toBot.id) {
    return yield* refused("A bot's main thread stays with its bot.");
  }
  const result = { threadId: shell.id, fromBotId, toBotId: toBot.id };
  if (shell.managedByBotId === toBot.id) return result;
  yield* threads
    .dispatch({
      type: "thread.bot-manager.set",
      commandId: input.commandId,
      threadId: shell.id,
      managedByBotId: toBot.id,
    })
    .pipe(Effect.mapError(failed("thread.dispatch")));
  return result;
});
