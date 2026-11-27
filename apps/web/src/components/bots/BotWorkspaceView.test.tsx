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
import type { ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vite-plus/test";

import { Dialog } from "../ui/dialog";
import {
  BotHandoffDialogContent,
  botHandoffInitialTargetId,
  botHandoffTargetBots,
  filterBotHandoffTargets,
} from "./BotHandoffDialog";
import { BotMentionBar } from "./BotMentionBar";
import {
  botPreferredModelOptions,
  botSchedulesForBot,
  botScheduleUpsertInput,
  botWorkflowRecordingStarted,
  botWorkflowRecordingStopped,
  respondToBotInboxItem,
  runBotPlaybookNow,
} from "./BotWorkspaceView.logic";

vi.mock(import("gt-react"), async (importOriginal) => {
  const actual = await importOriginal();
  const resolve = (source: string, variables?: Record<string, unknown>) => {
    const decoded = actual.decodeOptions(source);
    const base = typeof decoded?.$_source === "string" ? decoded.$_source : source;
    const values = typeof decoded?.$_source === "string" ? decoded : (variables ?? {});
    return base.replace(/\{(\w+)\}/g, (match, key: string) =>
      key in values ? String(values[key]) : match,
    );
  };
  return {
    ...actual,
    T: (({ children }: { readonly children: ReactNode }) => children) as never,
    useGT: (() => resolve) as never,
    useLocale: (() => "en-US") as never,
    useMessages: (() => resolve) as never,
  };
});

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

const targetBot: BotSummary = {
  ...bot,
  id: BotId.make("bot:b"),
  name: "Grace",
  handle: "grace",
  title: "QA lead",
  avatar: { kind: "monogram", value: "GR", color: "green" },
  activity: "working",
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

describe("BotMentionBar", () => {
  it("renders up to six active target chips and overflow for the rest", () => {
    const targets = Array.from({ length: 7 }, (_, index) => ({
      ...targetBot,
      id: BotId.make(`bot:target-${index}`),
      name: `Target ${index}`,
      handle: `target-${index}`,
      ...(index === 0 ? { title: "QA lead" } : {}),
    }));
    const archivedTarget = {
      ...targetBot,
      id: BotId.make("bot:archived-target"),
      handle: "archived-target",
      archivedAt: at,
    };

    const html = renderToStaticMarkup(
      <BotMentionBar
        bots={[bot, archivedTarget, ...targets]}
        onSelectBot={vi.fn()}
        sourceBotId={bot.id}
      />,
    );

    expect(html).toContain("Handoff to");
    expect(html).toContain("@target-0");
    expect(html).toContain("@target-5");
    expect(html).not.toContain("@target-6");
    expect(html).not.toContain("@archived-target");
    expect(html).toContain("+1");
  });

  it("renders nothing when there is no other active bot", () => {
    expect(
      renderToStaticMarkup(
        <BotMentionBar bots={[bot]} onSelectBot={vi.fn()} sourceBotId={bot.id} />,
      ),
    ).toBe("");
  });
});

describe("BotHandoffDialog", () => {
  it("offers only other active bots and searches their identity fields", () => {
    const archivedTarget: BotSummary = {
      ...targetBot,
      id: BotId.make("bot:archived"),
      archivedAt: at,
    };

    const targets = botHandoffTargetBots([bot, targetBot, archivedTarget], bot.id);

    expect(targets).toEqual([targetBot]);
    expect(filterBotHandoffTargets(targets, "qa")).toEqual([targetBot]);
    expect(filterBotHandoffTargets(targets, "grace")).toEqual([targetBot]);
    expect(filterBotHandoffTargets(targets, "missing")).toEqual([]);
  });

  it("renders the target picker, status, prompt, and inbox handoff helper", () => {
    const html = renderToStaticMarkup(
      <Dialog open>
        <BotHandoffDialogContent
          onClose={vi.fn()}
          onSubmit={vi.fn(async () => {})}
          sourceBot={bot}
          sourceThreadId={threadId}
          targetBots={[targetBot]}
        />
      </Dialog>,
    );

    expect(html).toContain("Hand off to another bot");
    expect(html).toContain("main conversation of Ada");
    expect(html).toContain("Search bots");
    expect(html).toContain("Grace");
    expect(html).toContain("@grace");
    expect(html).toContain("QA lead");
    expect(html).toContain("Working");
    expect(html).toContain("@grace will receive this task and report back to this bot");
    expect(html).toContain("Task for the target bot");
    expect(html).toContain("Send handoff");
  });

  it("uses a valid pre-selected target and falls back when it is unavailable", () => {
    expect(botHandoffInitialTargetId([targetBot], targetBot.id)).toBe(targetBot.id);
    expect(botHandoffInitialTargetId([targetBot], BotId.make("bot:missing"))).toBe(targetBot.id);
    expect(botHandoffInitialTargetId([], targetBot.id)).toBeNull();
  });

  it("marks the pre-selected target bot as selected", () => {
    const sentinelBot: BotSummary = {
      ...targetBot,
      id: BotId.make("bot:sentinel"),
      name: "Sentinel",
      handle: "sentinel",
    };
    const html = renderToStaticMarkup(
      <Dialog open>
        <BotHandoffDialogContent
          initialTargetBotId={sentinelBot.id}
          onClose={vi.fn()}
          onSubmit={vi.fn(async () => {})}
          sourceBot={bot}
          sourceThreadId={threadId}
          targetBots={[targetBot, sentinelBot]}
        />
      </Dialog>,
    );

    expect(html.match(/aria-selected="true"/g)).toHaveLength(1);
    expect(html.indexOf('aria-selected="true"')).toBeLessThan(html.indexOf("@sentinel"));
    expect(html.indexOf('aria-selected="true"')).toBeGreaterThan(html.indexOf("@grace"));
  });

  it("explains when the main thread is not ready for a handoff", () => {
    const html = renderToStaticMarkup(
      <Dialog open>
        <BotHandoffDialogContent
          onClose={vi.fn()}
          onSubmit={vi.fn(async () => {})}
          sourceBot={bot}
          sourceThreadId={null}
          targetBots={[targetBot]}
        />
      </Dialog>,
    );

    expect(html).toContain("The bot main thread is still preparing");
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
