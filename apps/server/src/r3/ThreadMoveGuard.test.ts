import { CommandId, ThreadId } from "@t3tools/contracts";
import { afterEach, expect, it } from "vite-plus/test";

import { movedThreadRefusal, threadMoves } from "./ThreadMoveGuard.ts";

const threadId = ThreadId.make("thread-1");
const commandId = CommandId.make("command-1");
const resume = { type: "queue.resume" as const, commandId, threadId };
const archive = { type: "thread.archive" as const, commandId, threadId };

afterEach(() => threadMoves.reset());

it("a thread takes no new work while it moves, and stays read-only once it moved", () => {
  expect(movedThreadRefusal(resume)).toBeUndefined();

  expect(threadMoves.begin(threadId)).toBe(true);
  expect(threadMoves.begin(threadId)).toBe(false);
  expect(movedThreadRefusal(resume)).toBe(
    "This thread is moving to another machine. Wait for the move to finish.",
  );

  threadMoves.moved(threadId, { label: "Box", link: "t3-thread://v2/environment-box/moved" });
  expect(movedThreadRefusal(resume)).toContain("moved to Box and is read-only here");
  expect(movedThreadRefusal(resume)).toContain("t3-thread://v2/environment-box/moved");
  // Archiving and the like still work: only new or answered work is refused.
  expect(movedThreadRefusal(archive)).toBeUndefined();
  // A moved thread never reopens for a second move.
  threadMoves.abandon(threadId);
  expect(threadMoves.begin(threadId)).toBe(false);
});

it("a move that fails frees the thread again", () => {
  expect(threadMoves.begin(threadId)).toBe(true);
  threadMoves.abandon(threadId);
  expect(movedThreadRefusal(resume)).toBeUndefined();
  expect(threadMoves.begin(threadId)).toBe(true);
});
