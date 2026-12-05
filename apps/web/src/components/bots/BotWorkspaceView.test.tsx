import {
  BotId,
  BotPlaybookId,
  EnvironmentId,
  MessageId,
  ProjectId,
  ProviderInstanceId,
  ScheduledTaskId,
  ThreadId,
  type BotPlaybook,
  type BotSummary,
  type ScheduledTask,
} from "@t3tools/contracts";
import { AsyncResult } from "effect/reactivity";
import type { ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vite-plus/test";

import { BotWorkspaceView } from "./BotWorkspaceView";
import {
  botDelegatedThreads,
  botSchedulesForBot,
  botScheduleUpsertInput,
  botWorkflowRecordingStarted,
  botWorkflowRecordingStopped,
  isBotMainThreadEmpty,
  runBotPlaybookNow,
  sendBotPromptNow,
} from "./BotWorkspaceView.logic";

vi.mock("gt-react", async (importOriginal) => {
  const gt = await importOriginal<typeof import("gt-react")>();
  const sourceGT = await (await import("gt-react/testing")).getGT();
  return {
    ...gt,
    T: (({ children }: { readonly children: ReactNode }) => children) as never,
    Var: (({ children }: { readonly children: ReactNode }) => children) as never,
    useGT: () => sourceGT,
    useLocale: () => "en-US",
    useMessages: () => gt.mFallback,
  };
});

const workspaceViewFixture = vi.hoisted(() => {
  const bot = {
    id: "bot:a",
    environmentId: "environment:a",
    name: "Ada",
    handle: "ada",
    title: "Repository operator",
    rolePrompt: "You are Ada.",
    identityHash: "a".repeat(64),
    avatar: { kind: "monogram", value: "AD", color: "blue" },
    preferredModelSelection: { instanceId: "claude", model: "sonnet" },
    defaultRuntimeMode: "full-access",
    assignedProjectIds: ["project:a"],
    skillNames: [],
    connectedAppIds: [],
    browserProfileId: null,
    mainThreadId: "thread:a",
    memoryRoot: "/tmp/ada",
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
    archivedAt: null,
    identityDrift: false,
  };
  const threadShell = {
    id: "thread:a",
    environmentId: "environment:a",
    archivedAt: null,
    lineage: { parentThreadId: null, relationshipToParent: null, rootThreadId: "thread:a" },
    title: "Ada main thread",
    projectId: "project:a",
    runtime: { status: "idle" },
    runtimeMode: "full-access",
    interactionMode: "default",
    modelSelection: { instanceId: "claude", model: "sonnet" },
    hasPendingApprovals: false,
    hasPendingUserInput: false,
    updatedAt: "2026-01-01T00:00:00.000Z",
  };
  return {
    bot,
    navigate: vi.fn(),
    threadShell,
    queriedKinds: [] as string[],
  };
});

vi.mock("@effect/atom-react", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@effect/atom-react")>()),
  useAtomValue: (atom: unknown) =>
    atom === "bots-list-status"
      ? "ready"
      : atom === "bots-list"
        ? [workspaceViewFixture.bot]
        : null,
}));

vi.mock("@tanstack/react-router", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@tanstack/react-router")>()),
  useNavigate: () => workspaceViewFixture.navigate,
}));

vi.mock("~/components/ChatView", () => ({
  default: (props: {
    embedded?: unknown;
    customHeader?: { leading?: ReactNode; actions?: ReactNode; below?: ReactNode };
  }) => (
    <div data-chat-embedded={props.embedded === undefined ? "false" : "true"}>
      <header>
        {props.customHeader?.leading}
        {props.customHeader?.actions}
      </header>
      {props.customHeader?.below}
      chat-view
    </div>
  ),
}));
vi.mock("~/components/ThreadRouteView", () => ({ useOpenThreadFamily: () => undefined }));
vi.mock("~/components/preview/agentOpenedPreviews", () => ({
  dockFloatingPreviewInPanel: vi.fn(),
}));
vi.mock("~/components/preview/openPreviewSession", () => ({
  openPreviewSession: vi.fn(async () => ({ _tag: "Success", value: { tabId: "tab:a" } })),
}));
vi.mock("~/components/preview/usePreviewSession", () => ({ usePreviewSession: () => undefined }));
vi.mock("~/components/ui/sidebar", async (importOriginal) => ({
  ...(await importOriginal<typeof import("~/components/ui/sidebar")>()),
  SidebarInset: ({ children, className }: { children?: ReactNode; className?: string }) => (
    <div className={className}>{children}</div>
  ),
}));
vi.mock("~/components/ui/toast", async (importOriginal) => ({
  ...(await importOriginal<typeof import("~/components/ui/toast")>()),
  toastManager: { add: vi.fn() },
}));
vi.mock("~/hooks/useSettings", async (importOriginal) => ({
  ...(await importOriginal<typeof import("~/hooks/useSettings")>()),
  useClientSettings: (selector: (settings: { browserProfiles: [] }) => unknown) =>
    selector({ browserProfiles: [] }),
}));
vi.mock("~/previewStateStore", () => ({ useThreadPreviewState: () => ({ activeTabId: null }) }));
vi.mock("~/rightPanelStore", () => ({
  useRightPanelStore: { getState: () => ({ openBrowser: vi.fn() }) },
}));
vi.mock("~/state/entities", async (importOriginal) => ({
  ...(await importOriginal<typeof import("~/state/entities")>()),
  useProjects: () => [{ id: "project:a", title: "t3code", environmentId: "environment:a" }],
  useQuietThreadShell: () => workspaceViewFixture.threadShell,
  useQuietThreadShells: () => [workspaceViewFixture.threadShell],
}));
vi.mock("~/state/environments", async (importOriginal) => ({
  ...(await importOriginal<typeof import("~/state/environments")>()),
  usePrimaryEnvironmentId: () => "environment:a",
  useEnvironmentHttpBaseUrl: () => "http://localhost:3773",
}));
vi.mock("~/state/preview", () => ({ previewEnvironment: { open: {} } }));
vi.mock("~/state/server", () => ({
  serverEnvironment: { scheduledTasksLive: () => ({ kind: "scheduled-tasks" }) },
}));
vi.mock("~/state/threads", async () => {
  const { Atom } = await import("effect/reactivity");
  const noRequests = Atom.make(null);
  return {
    threadEnvironment: { startTurn: {}, respondToApproval: {} },
    environmentThreadDetails: { pendingRequestsAtom: () => noRequests },
    useEnvironmentThread: () => ({ data: { _tag: "None" } }),
  };
});
vi.mock("~/state/use-atom-command", () => ({
  useAtomCommand: () => vi.fn(async () => ({ _tag: "Success", value: {} })),
}));
vi.mock("~/state/use-orchestration-command", () => ({
  useOrchestrationCommand: () => vi.fn(async () => ({ _tag: "Success", value: {} })),
}));
vi.mock("~/state/query", async (importOriginal) => ({
  ...(await importOriginal<typeof import("~/state/query")>()),
  useEnvironmentQuery: (query: null | { kind?: string }) => {
    if (query?.kind !== undefined) {
      workspaceViewFixture.queriedKinds.push(query.kind);
    }
    const data =
      query?.kind === "memory"
        ? { files: [], identityDrift: false }
        : query?.kind === "playbooks"
          ? { playbooks: [] }
          : query?.kind === "connected-apps"
            ? { apps: [] }
            : query?.kind === "scheduled-tasks"
              ? { tasks: [] }
              : undefined;
    return { data, error: null, isPending: false, refresh: vi.fn() };
  },
}));
vi.mock("~/state/bots", () => {
  const command = () => vi.fn(async () => ({ _tag: "Success", value: {} }));
  return {
    botConnectedAppsCatalogAtom: () => ({ kind: "connected-apps" }),
    botMemoryAtom: () => ({ kind: "memory" }),
    botPlaybooksAtom: () => ({ kind: "playbooks" }),
    botsDefaultModelSelectionAtom: () => "bots-default-model",
    botsSettingsLoadedAtom: () => "bots-settings-loaded",
    refreshBotSettings: () => undefined,
    refreshBotManageLists: () => undefined,
    botsListAtom: "bots-list",
    botsListStatusAtom: "bots-list-status",
    botsWithArchivedListAtom: "bots-list",
    useBotsSupported: () => true,
    useCreateBrowserProfileForBot: () => vi.fn(async () => null),
    useDeleteBot: command,
    useDeleteBotMemoryFile: command,
    useDeleteBotPlaybook: command,
    useDeleteBotScheduledTask: command,
    useEnsureBotMainThread: command,
    useRunBotScheduledTaskNow: command,
    useSaveBotPlaybook: command,
    useStartBotWorkflow: command,
    useStopBotWorkflow: command,
    useToggleBotScheduledTask: command,
    useUpdateBot: command,
    useUpsertBotScheduledTask: command,
    useWriteBotMemoryFile: command,
  };
});
vi.mock("./BotWorkspaceRightPanel", () => ({
  BotWorkspaceRightPanel: () => "manage-panel",
}));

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
  identityDrift: false,
};

function schedule(id: string, boundTo: ThreadId | null): ScheduledTask {
  return {
    id: ScheduledTaskId.make(id),
    title: id,
    prompt: "Run the routine.",
    enabled: true,
    schedule: { type: "interval", everyMs: 3_600_000 },
    projectId,
    threadId: boundTo,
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

const playbook: BotPlaybook = {
  id: BotPlaybookId.make("playbook:a"),
  slug: "weekly-review",
  title: "Weekly review",
  description: null,
  relativePath: "playbooks/weekly-review.md",
  content: "Review the repository and report what changed.",
  updatedAt: at,
};

describe("BotWorkspaceView chrome", () => {
  it("renders a rich presence header with the manage drawer closed by default", () => {
    workspaceViewFixture.queriedKinds.length = 0;
    const html = renderToStaticMarkup(<BotWorkspaceView botId={BotId.make("bot:a")} />);

    expect(html).toContain("Ada");
    expect(html).toContain("@ada");
    expect(html).toContain('data-bee-art="true"');
    expect(html).toContain("Scout");
    expect(html).toContain("sonnet");
    expect(html).toContain("Full access");
    expect(html).toContain("Playbooks");
    expect(html).toContain("Manage");
    expect(html).toContain("Bot actions");
    expect(html).toContain('data-chat-embedded="false"');
    expect(html).toContain("chat-view");
    expect(html).not.toContain("manage-panel");
    expect(html).not.toContain("Hand off to another bot");
    expect(html).not.toContain("Edit bot details");
    expect(html).not.toContain("Recent updates");
    // The closed Manage sheet reads nothing.
    expect(workspaceViewFixture.queriedKinds).toEqual([]);
  });

  it("shows a role drifted action in the header when IDENTITY.md has drifted", () => {
    const previousDrift = workspaceViewFixture.bot.identityDrift;
    workspaceViewFixture.bot.identityDrift = true;
    try {
      const html = renderToStaticMarkup(<BotWorkspaceView botId={BotId.make("bot:a")} />);
      expect(html).toContain("Role drifted");
    } finally {
      workspaceViewFixture.bot.identityDrift = previousDrift;
    }
  });

  it("renders the welcome hero with bee presence, capability pills, and starter prompts on an empty main thread", () => {
    const previousShell = workspaceViewFixture.threadShell;
    workspaceViewFixture.threadShell = {
      ...previousShell,
      itemCount: 0,
      visibleItemCount: 0,
      latestRun: null,
      latestUserMessageAt: null,
    } as typeof previousShell;
    try {
      const html = renderToStaticMarkup(<BotWorkspaceView botId={BotId.make("bot:a")} />);
      expect(html).toContain("Welcome to Ada");
      expect(html).toContain("Try asking");
      expect(html).toContain("t3code");
      expect(html).toContain("Explore a codebase area");
    } finally {
      workspaceViewFixture.threadShell = previousShell;
    }
  });

  it("shows the bot idle after its runs finish and working while its main thread runs", () => {
    const idle = renderToStaticMarkup(<BotWorkspaceView botId={BotId.make("bot:a")} />);
    expect(idle).toContain("Idle");
    expect(idle).not.toContain("Working");

    const runtime = workspaceViewFixture.threadShell.runtime;
    workspaceViewFixture.threadShell.runtime = { status: "running" };
    try {
      const working = renderToStaticMarkup(<BotWorkspaceView botId={BotId.make("bot:a")} />);
      expect(working).toContain("Working");
    } finally {
      workspaceViewFixture.threadShell.runtime = runtime;
    }
  });
});

describe("BotWorkspaceView live schedule logic", () => {
  it("lists the scheduled tasks that post into the bot's main chat as its routines", () => {
    const own = schedule("schedule:own", threadId);
    const other = schedule("schedule:other", ThreadId.make("thread:other"));
    const unbound = schedule("schedule:unbound", null);

    expect(botSchedulesForBot([own, other, unbound], threadId)).toEqual([own]);
    expect(botSchedulesForBot([own, other, unbound], null)).toEqual([]);
  });

  it("binds a new routine to the main chat, in a fresh session and the chat's own mode", () => {
    expect(
      botScheduleUpsertInput({
        mainThread: {
          id: threadId,
          projectId,
          runtimeMode: "auto-accept-edits",
          interactionMode: "default",
        },
        title: "Morning triage",
        prompt: "Triage the repository.",
        schedule: { type: "webhook", signature: null },
        modelSelection: bot.preferredModelSelection!,
      }),
    ).toEqual({
      title: "Morning triage",
      prompt: "Triage the repository.",
      enabled: true,
      schedule: { type: "webhook", signature: null },
      projectId,
      threadId,
      threadMode: "fresh_session",
      workspaceStrategy: { type: "root" },
      modelSelection: bot.preferredModelSelection,
      runtimeMode: "auto-accept-edits",
      interactionMode: "default",
      createdBy: "user",
      creationSource: "web",
    });
  });
});

describe("BotWorkspaceView Threads tab", () => {
  it("lists the open work the main chat delegated, here and on linked machines, newest first", () => {
    const rog = EnvironmentId.make("environment:rog");
    const mac = EnvironmentId.make("environment:mac");
    const main = ThreadId.make("thread:main");
    const manager = { id: bot.id, environmentId: rog, mainThreadId: main };
    const shell = (id: string, extra: object = {}) => ({
      id: ThreadId.make(id),
      environmentId: rog,
      lineage: {
        parentThreadId: main,
        relationshipToParent: "subagent" as const,
        rootThreadId: main,
      },
      archivedAt: null,
      settledOverride: null,
      updatedAt: "2026-12-01T10:00:00.000Z",
      ...extra,
    });
    const root = { parentThreadId: null, relationshipToParent: null, rootThreadId: main };

    expect(
      botDelegatedThreads(manager, [
        shell("thread:main", { lineage: root }),
        shell("thread:task", { updatedAt: "2026-12-01T09:00:00.000Z" }),
        shell("thread:sync", {
          environmentId: mac,
          lineage: { ...root, rootThreadId: ThreadId.make("thread:sync") },
          delegatedFrom: { environmentId: rog, threadId: main, title: "Manager" },
          updatedAt: "2026-12-01T11:00:00.000Z",
        }),
        // thread.auto-settle dispatches thread.settle, so the shell carries the same flag.
        shell("thread:settled", { settledOverride: "settled" }),
        shell("thread:archived", { archivedAt: "2026-12-01T12:00:00.000Z" }),
        shell("thread:user", { lineage: { ...root, rootThreadId: ThreadId.make("thread:user") } }),
      ]).map((thread) => thread.id),
    ).toEqual(["thread:sync", "thread:task"]);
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
      modelSelection: bot.preferredModelSelection,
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
        dispatchMode: "queue",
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
        modelSelection: null,
      }),
    ).rejects.toThrow("main thread");

    expect(startTurn).not.toHaveBeenCalled();
  });

  it("dispatches starter prompts into the bot main thread", async () => {
    const startTurn = vi.fn(async () => AsyncResult.success({ sequence: 2 }));
    const messageId = MessageId.make("message:c");

    await sendBotPromptNow({
      environmentId: EnvironmentId.make("environment:a"),
      bot,
      text: "Inspect recent changes",
      messageId,
      startTurn,
      modelSelection: bot.preferredModelSelection,
    });

    expect(startTurn).toHaveBeenCalledWith({
      environmentId: EnvironmentId.make("environment:a"),
      input: {
        threadId,
        message: {
          messageId,
          role: "user",
          text: "Inspect recent changes",
          attachments: [],
        },
        modelSelection: bot.preferredModelSelection,
        runtimeMode: "full-access",
        interactionMode: "default",
        dispatchMode: "queue",
      },
    });
  });

  it("detects empty main threads cleanly from shell counts or loaded detail", () => {
    expect(
      isBotMainThreadEmpty({
        itemCount: 0,
        visibleItemCount: 0,
        latestRun: null,
        latestUserMessageAt: null,
        runtime: { status: "idle" } as never,
      }),
    ).toBe(true);
    expect(
      isBotMainThreadEmpty({
        itemCount: 1,
        visibleItemCount: 1,
        latestRun: null,
        latestUserMessageAt: at,
        runtime: { status: "idle" } as never,
      }),
    ).toBe(false);
    expect(
      isBotMainThreadEmpty({
        itemCount: 0,
        visibleItemCount: 0,
        latestRun: null,
        latestUserMessageAt: null,
        runtime: { status: "running" } as never,
      }),
    ).toBe(false);
    expect(isBotMainThreadEmpty(null, { messages: [], runs: [] })).toBe(true);
    expect(isBotMainThreadEmpty(null, { messages: [{}], runs: [] })).toBe(false);
  });
});
