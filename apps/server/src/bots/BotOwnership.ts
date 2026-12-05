import type { BotRecord, OrchestrationV2ThreadShell, ThreadId } from "@t3tools/contracts";
import * as Effect from "effect/Effect";

type OwnedThread = Pick<OrchestrationV2ThreadShell, "id" | "lineage">;

// Delegation chains are short; this only stops a corrupt parent cycle.
const MAX_DEPTH = 32;

/**
 * The bot that owns `thread`: its main chat and whatever that chat delegated, at any depth.
 * Ownership is read from subagent lineage and never stored; forks and side chats of a bot's
 * thread are the user's own.
 */
export const threadOwningBot = Effect.fn("BotOwnership.threadOwningBot")(function* <E, R>(
  thread: OwnedThread,
  bots: ReadonlyArray<BotRecord>,
  getThread: (id: ThreadId) => Effect.Effect<OwnedThread | null, E, R>,
) {
  if (bots.length === 0) return null;
  const byMainThread = new Map(
    bots.flatMap((bot) => (bot.mainThreadId === null ? [] : [[bot.mainThreadId, bot] as const])),
  );
  if (byMainThread.size === 0) return null;
  let current: OwnedThread | null = thread;
  for (let depth = 0; current !== null && depth < MAX_DEPTH; depth += 1) {
    const owner = byMainThread.get(current.id);
    if (owner !== undefined) return owner;
    const parentId: ThreadId | null =
      current.lineage.relationshipToParent === "subagent" ? current.lineage.parentThreadId : null;
    if (parentId === null) return null;
    current = yield* getThread(parentId).pipe(Effect.orElseSucceed(() => null));
  }
  return null;
});

/** O(1)-per-hop ownership lookup using an indexed/cached main-thread lookup callback. */
export const threadOwningBotByLookup = Effect.fn("BotOwnership.threadOwningBotByLookup")(function* <
  E1,
  R1,
  E2,
  R2,
>(
  thread: OwnedThread,
  lookupByMainThreadId: (threadId: ThreadId) => Effect.Effect<BotRecord | null, E1, R1>,
  getThread: (id: ThreadId) => Effect.Effect<OwnedThread | null, E2, R2>,
) {
  let current: OwnedThread | null = thread;
  for (let depth = 0; current !== null && depth < MAX_DEPTH; depth += 1) {
    const owner = yield* lookupByMainThreadId(current.id);
    if (owner !== null) return owner;
    const parentId: ThreadId | null =
      current.lineage.relationshipToParent === "subagent" ? current.lineage.parentThreadId : null;
    if (parentId === null) return null;
    current = yield* getThread(parentId).pipe(Effect.orElseSucceed(() => null));
  }
  return null;
});
