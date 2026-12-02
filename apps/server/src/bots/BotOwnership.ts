import type { BotRecord, OrchestrationV2ThreadShell, ThreadId } from "@t3tools/contracts";
import * as Effect from "effect/Effect";

type OwnedThread = Pick<OrchestrationV2ThreadShell, "id" | "lineage">;

// Delegation chains are short; this only stops a corrupt parent cycle.
const MAX_DEPTH = 32;

/**
 * The bot that owns `thread`: the bot whose main chat it is or descends from. A bot's work is
 * whatever its main chat delegated, so ownership is read from lineage and never stored.
 */
export const threadOwningBot = Effect.fn("BotOwnership.threadOwningBot")(function* <E, R>(
  thread: OwnedThread,
  bots: ReadonlyArray<BotRecord>,
  getThread: (id: ThreadId) => Effect.Effect<OwnedThread | null, E, R>,
) {
  const byMainThread = new Map(
    bots.flatMap((bot) => (bot.mainThreadId === null ? [] : [[bot.mainThreadId, bot] as const])),
  );
  if (byMainThread.size === 0) return null;
  let current: OwnedThread | null = thread;
  for (let depth = 0; current !== null && depth < MAX_DEPTH; depth += 1) {
    const owner = byMainThread.get(current.id);
    if (owner !== undefined) return owner;
    const parentId: ThreadId | null = current.lineage.parentThreadId;
    if (parentId === null) return null;
    current = yield* getThread(parentId).pipe(Effect.orElseSucceed(() => null));
  }
  return null;
});
