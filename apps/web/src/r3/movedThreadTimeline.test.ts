import { MessageId, RunId, ThreadId, TurnItemId } from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import { describe, expect, it } from "vite-plus/test";

import { deriveMessagesTimelineRows } from "../components/chat/MessagesTimeline.logic";
import { deriveTimelineEntriesFromVisibleTurnItems } from "../session-logic";

// The notes R3's moves write: "Moved in" and "Moved here from" after the run-less history they
// brought, and "Moved to" in the source thread's last run.
describe.each([
  { note: "r3-move-in", runId: null },
  { note: "moved-from", runId: null },
  { note: "moved-to:target", runId: RunId.make("run-1") },
])("a thread with its $note note", ({ note, runId }) => {
  const threadId = ThreadId.make("bot-main");
  const at = (minute: number) =>
    DateTime.makeUnsafe(new Date(Date.UTC(2026, 11, 1, 13, minute)).toISOString());
  const base = (id: string, ordinal: number, minute: number) => ({
    id: TurnItemId.make(id),
    threadId,
    runId,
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
  const id = `${threadId}:${note}`;
  const text = "Moved here from **ROG**: ROG (bot-main).";
  const rows = (notice: Record<string, unknown>) =>
    deriveMessagesTimelineRows({
      timelineEntries: deriveTimelineEntriesFromVisibleTurnItems({
        visibleTurnItems: [...history, notice as never].map((item, position) => ({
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

  it("keeps the last answer in view after a notice", () => {
    expect(
      rows({ ...base(id, 4, 60 * 42), type: "system_notice", level: "info", message: text }),
    ).toEqual(["user:prompt", "turn-fold", "assistant:answer", "work"]);
  });

  it("hid that answer when the note was a reply", () => {
    expect(
      rows({
        ...base(id, 4, 60 * 42),
        type: "assistant_message",
        messageId: MessageId.make(id),
        text,
        streaming: false,
      }),
    ).not.toContain("assistant:answer");
  });
});
