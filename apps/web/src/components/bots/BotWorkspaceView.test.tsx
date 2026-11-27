import {
  BotId,
  BotInboxItemId,
  BotPlaybookId,
  EnvironmentId,
  MessageId,
  ProjectId,
  ProviderInstanceId,
  ScheduledTaskId,
  ThreadId,
  type BotInboxItem,
  type BotPlaybook,
  type BotSummary,
  type ScheduledTask,
} from "@t3tools/contracts";
import { AsyncResult } from "effect/reactivity";
import { describe, expect, it, vi } from "vite-plus/test";

import {
  botPreferredModelOptions,
  botSchedulesForBot,
  botScheduleUpsertInput,
  botWorkflowRecordingStarted,
  botWorkflowRecordingStopped,
  respondToBotInboxItem,
  runBotPlaybookNow,
} from "./BotWorkspaceView.logic";

const at = "2026-01-01T00:00:00.000Z";
const projectId = ProjectId.make("project:a");
const threadId = ThreadId.make("thread:a");
const sha = "a".repeat(64);

const bot: BotSummary = {
  id: BotId.make("bot:a"),
  name: "Ada",
  handle: "ada",
  title: "Repository operator",
  rolePrompt: "You are Ada.",
  identityHash: sha,
  avatar: { kind: "monogram", value: "AD", color: "blue" },
  preferredModelSelection: { instanceId: ProviderInstanceId.make("claude"), model: "sonnet" },
  defaultRuntimeMode: "full-access",
  assignedProjectIds: [projectId],
  skillNames: [],
  connectedAppIds: [],
  browserProfileId: null,
  mainThreadId: threadId,
  memoryRoot: "/tmp/ada",
  createdAt: at,
  updatedAt: at,
  archivedAt: null,
  activity: "idle",
  pendingApprovalsCount: 0,
  pendingQuestionsCount: 0,
  activeThreadsCount: 0,
  unreadCount: 0,
  identityDrift: false,
};

function schedule(id: string, managedByBotId: BotId | undefined): ScheduledTask {
  return {
    id: ScheduledTaskId.make(id),
    title: id,
    prompt: "Run the routine.",
    enabled: true,
    schedule: { type: "interval", everyMs: 3_600_000 },
    projectId,
    threadId: null,
    ...(managedByBotId === undefined ? {} : { managedByBotId }),
    workspaceStrategy: { type: "root" },
    modelSelection: { instanceId: ProviderInstanceId.make("claude"), model: "sonnet" },
    runtimeMode: "full-access",
    interactionMode: "default",
    createdBy: "user",
    creationSource: "web",
    createdAt: at,
    updatedAt: at,
    nextRunAt: null,
    lastRunAt: null,
    lastRunStatus: "never",
    lastRunError: null,
    runCount: 0,
  };
}

const inboxItem: BotInboxItem = {
  id: BotInboxItemId.make("inbox:a"),
  botId: bot.id,
  kind: "user_question",
  status: "pending",
  threadId,
  projectId,
  runtimeRequestId: null,
  runId: null,
  turnItemId: null,
  handoffId: null,
  title: "Need input",
  summary: null,
  payloadJson: null,
  createdAt: at,
  updatedAt: at,
  resolvedAt: null,
};

const playbook: BotPlaybook = {
  id: BotPlaybookId.make("playbook:a"),
  slug: "weekly-review",
  title: "Weekly review",
  description: null,
  relativePath: "playbooks/weekly-review.md",
  content: "Review the repository and report what changed.",
  updatedAt: at,
};

describe("botPreferredModelOptions", () => {
  it("builds enabled provider model choices with stable ids and labels", () => {
    expect(
      botPreferredModelOptions([
        {
          instanceId: ProviderInstanceId.make("replay"),
          displayName: "Replay (dev)",
          enabled: true,
          models: [{ slug: "showcase", name: "Showcase" }],
        },
        {
          instanceId: ProviderInstanceId.make("disabled"),
          displayName: "Disabled",
          enabled: false,
          models: [{ slug: "hidden", name: "Hidden" }],
        },
      ]),
    ).toEqual([
      {
        id: JSON.stringify([ProviderInstanceId.make("replay"), "showcase"]),
        label: "Replay (dev) · Showcase",
        selection: { instanceId: ProviderInstanceId.make("replay"), model: "showcase" },
      },
    ]);
  });
});

describe("BotWorkspaceView live schedule logic", () => {
  it("filters the live scheduled-task list to tasks managed by this bot", () => {
    const own = schedule("schedule:own", bot.id);
    const other = schedule("schedule:other", BotId.make("bot:other"));
    const unmanaged = schedule("schedule:unmanaged", undefined);

    expect(botSchedulesForBot([own, other, unmanaged], bot.id)).toEqual([own]);
  });

  it("builds a scheduled-task upsert owned by the bot", () => {
    expect(
      botScheduleUpsertInput({
        bot,
        title: "Morning triage",
        prompt: "Triage the repository.",
        projectId,
        schedule: { type: "webhook", signature: null },
        modelSelection: bot.preferredModelSelection!,
      }),
    ).toMatchObject({
      title: "Morning triage",
      prompt: "Triage the repository.",
      enabled: true,
      schedule: { type: "webhook", signature: null },
      projectId,
      managedByBotId: bot.id,
      workspaceStrategy: { type: "root" },
      modelSelection: bot.preferredModelSelection,
      runtimeMode: "full-access",
      interactionMode: "default",
      createdBy: "user",
      creationSource: "web",
    });
  });
});

describe("BotWorkspaceView Show Me recording logic", () => {
  it("maps workflow start and stop RPC results into recording state", () => {
    expect(botWorkflowRecordingStarted({ tabId: "tab:1", startedAt: at })).toEqual({
      status: "recording",
      startedAt: at,
    });

    const steps = [
      {
        action: "click" as const,
        url: "https://example.com",
        timestamp: at,
        ariaLabel: "Save",
      },
    ];
    expect(
      botWorkflowRecordingStopped({
        tabId: "tab:1",
        startedAt: at,
        stoppedAt: "2026-01-01T00:01:00.000Z",
        startUrl: "https://example.com",
        steps,
        markdown: "# Recorded workflow",
      }),
    ).toEqual({
      status: "review",
      steps,
      markdown: "# Recorded workflow",
      startedAt: at,
      stoppedAt: "2026-01-01T00:01:00.000Z",
    });
  });
});

describe("BotWorkspaceView inbox response logic", () => {
  it("forwards approval and question resolution fields to inbox.respond", async () => {
    const respond = vi.fn(async () => AsyncResult.success({ item: inboxItem }));
    const dismiss = vi.fn(async () => AsyncResult.success({ item: inboxItem }));
    const answers = { migration: "Use the existing migration." };

    await respondToBotInboxItem({
      item: inboxItem,
      response: {
        status: "resolved",
        decision: "accept",
        answers,
        feedback: "Approved with notes",
        response: "Use the existing migration.",
      },
      respond,
      dismiss,
    });

    expect(respond).toHaveBeenCalledWith({
      id: inboxItem.id,
      botId: bot.id,
      status: "resolved",
      decision: "accept",
      answers,
      feedback: "Approved with notes",
      response: "Use the existing migration.",
    });
    expect(dismiss).not.toHaveBeenCalled();
  });

  it("routes dismiss actions through inbox.dismiss", async () => {
    const respond = vi.fn(async () => AsyncResult.success({ item: inboxItem }));
    const dismiss = vi.fn(async () => AsyncResult.success({ item: inboxItem }));

    await respondToBotInboxItem({
      item: inboxItem,
      response: { status: "dismissed" },
      respond,
      dismiss,
    });

    expect(dismiss).toHaveBeenCalledWith({ botId: bot.id, itemId: inboxItem.id });
    expect(respond).not.toHaveBeenCalled();
  });
});

describe("BotWorkspaceView playbook run logic", () => {
  it("dispatches the playbook content into the bot main thread immediately", async () => {
    const startTurn = vi.fn(async () => AsyncResult.success({ sequence: 1 }));
    const messageId = MessageId.make("message:a");

    await runBotPlaybookNow({
      environmentId: EnvironmentId.make("environment:a"),
      bot,
      playbook,
      messageId,
      startTurn,
    });

    expect(startTurn).toHaveBeenCalledWith({
      environmentId: EnvironmentId.make("environment:a"),
      input: {
        threadId,
        message: {
          messageId,
          role: "user",
          text: playbook.content,
          attachments: [],
        },
        modelSelection: bot.preferredModelSelection,
        runtimeMode: "full-access",
        interactionMode: "default",
        dispatchMode: "start",
      },
    });
  });

  it("refuses to dispatch before the bot main thread is ready", async () => {
    const startTurn = vi.fn(async () => AsyncResult.success({ sequence: 1 }));

    await expect(
      runBotPlaybookNow({
        environmentId: EnvironmentId.make("environment:a"),
        bot: { ...bot, mainThreadId: null },
        playbook,
        messageId: MessageId.make("message:b"),
        startTurn,
      }),
    ).rejects.toThrow("main thread");

    expect(startTurn).not.toHaveBeenCalled();
  });
});
