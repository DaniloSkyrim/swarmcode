import { assert, it } from "@effect/vitest";
import { BotId, type BotRecord, ThreadId } from "@t3tools/contracts";
import * as Effect from "effect/Effect";

import { threadOwningBot } from "./BotOwnership.ts";

const thread = (
  id: string,
  parent: string | null,
  relationship: "subagent" | "fork" = "subagent",
) => ({
  id: ThreadId.make(id),
  lineage: {
    parentThreadId: parent === null ? null : ThreadId.make(parent),
    relationshipToParent: parent === null ? null : relationship,
    rootThreadId: ThreadId.make(id),
  },
});

const bot = (id: string, mainThreadId: string) =>
  ({ id: BotId.make(id), mainThreadId: ThreadId.make(mainThreadId) }) as BotRecord;

const owner = (threads: ReadonlyArray<ReturnType<typeof thread>>, id: string) => {
  const byId = new Map(threads.map((entry) => [entry.id as string, entry]));
  return threadOwningBot(byId.get(id)!, [bot("scout", "main")], (threadId) =>
    Effect.succeed(byId.get(threadId) ?? null),
  ).pipe(Effect.map((found) => found?.id ?? null));
};

it.effect("a bot owns its main chat and everything that chat delegated, at any depth", () =>
  Effect.gen(function* () {
    const threads = [
      thread("main", null),
      thread("child", "main"),
      thread("grandchild", "child"),
      thread("unrelated", null),
      thread("orphan", "gone"),
    ];
    assert.equal(yield* owner(threads, "main"), "scout");
    assert.equal(yield* owner(threads, "grandchild"), "scout");
    assert.equal(yield* owner(threads, "unrelated"), null);
    assert.equal(yield* owner(threads, "orphan"), null);
  }),
);

it.effect("stops on a parent cycle", () =>
  Effect.gen(function* () {
    assert.equal(yield* owner([thread("a", "b"), thread("b", "a")], "a"), null);
  }),
);

it.effect("a fork or side chat of a bot's thread is not the bot's work", () =>
  Effect.gen(function* () {
    const threads = [
      thread("main", null),
      thread("child", "main"),
      thread("fork", "main", "fork"),
      thread("fork-of-child", "child", "fork"),
      thread("delegated-by-fork", "fork"),
    ];
    assert.equal(yield* owner(threads, "fork"), null);
    assert.equal(yield* owner(threads, "fork-of-child"), null);
    assert.equal(yield* owner(threads, "delegated-by-fork"), null);
  }),
);
