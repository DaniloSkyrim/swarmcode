import { MessageId, ThreadId, TurnItemId } from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import { describe, expect, it } from "vite-plus/test";

import { deriveMessagesTimelineRows } from "../components/chat/MessagesTimeline.logic";
import { deriveTimelineEntriesFromVisibleTurnItems } from "../session-logic";

// A thread R3's move-in wrote: run-less history, then its "Moved in" notice.
describe("a moved-in thread", () => {
  const threadId = ThreadId.make("bot-main");
  const at = (minute: number) =>
    DateTime.makeUnsafe(new Date(Date.UTC(2026, 11, 1, 13, minute)).toISOString());
  const base = (id: string, ordinal: number, minute: number) => ({
    id: TurnItemId.make(id),
    threadId,
    runId: null,
    nodeId: null,
    providerThreadId: null,
    providerTurnId: null,
    nativeItemRef: null,
    parentItemId: null,
    ordinal,
    status: "completed" as const,
    title: null,
    startedAt: at(minute),
    completedAt: at(minute),
    updatedAt: at(minute),
  });
  const history = [
    {
      ...base("prompt", 1, 0),
      type: "user_message" as const,
      messageId: MessageId.make("prompt"),
      text: "Check the build",
      attachments: [],
      inputIntent: "turn_start" as const,
      createdBy: "user" as const,
      creationSource: "web" as const,
    },
    { ...base("ls", 2, 1), type: "command_execution" as const, input: "ls" },
    {
      ...base("answer", 3, 24),
      type: "assistant_message" as const,
      messageId: MessageId.make("answer"),
      text: "The build is green.",
      streaming: false,
    },
  ];
  const shape = (notice: (typeof history)[number] | ReturnType<typeof systemNotice>) =>
    deriveMessagesTimelineRows({
      timelineEntries: deriveTimelineEntriesFromVisibleTurnItems({
        visibleTurnItems: [...history, notice].map((item, position) => ({
          position,
          visibility: "local" as const,
          sourceThreadId: threadId,
          sourceItemId: item.id,
          item,
        })),
        optimisticMessages: [],
      }),
      latestRun: null,
      isWorking: false,
      activeTurnStartedAt: null,
      turnDiffSummaries: [],
      supportsConversationRollback: false,
    }).map((row) => (row.kind === "message" ? `${row.message.role}:${row.message.id}` : row.kind));
  const systemNotice = () => ({
    ...base("bot-main:r3-move-in", 4, 60 * 42),
    type: "system_notice" as const,
    level: "info" as const,
    message: "Moved in from R3 Code.",
  });

  it("keeps its last answer in view after the notice", () => {
    expect(shape(systemNotice())).toEqual(["user:prompt", "turn-fold", "assistant:answer", "work"]);
  });

  it("hid that answer when the notice was a reply", () => {
    const reply = {
      ...base("bot-main:r3-move-in", 4, 60 * 42),
      type: "assistant_message" as const,
      messageId: MessageId.make("bot-main:r3-move-in"),
      text: "Moved in from R3 Code.",
      streaming: false,
    };
    expect(shape(reply)).not.toContain("assistant:answer");
  });
});
