import {
  BotId,
  BotPlaybookId,
  EnvironmentId,
  ProjectId,
  ThreadId,
  type AgyBotExecutionRecord,
  type AgyBotTrigger,
  type AgyPlaybookVersion,
  type BotPlaybook,
} from "@t3tools/contracts";
import type { ReactNode } from "react";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { beforeEach, describe, expect, it, vi } from "vite-plus/test";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const mockRunControl = vi.fn();
const mockSaveVersion = vi.fn();
const mockRollbackPlaybook = vi.fn();
const mockUpdateSteps = vi.fn();
const mockReplayWorkflow = vi.fn();
const mockUpsertTrigger = vi.fn();
const mockDeleteTrigger = vi.fn();
const mockRunTriggerNow = vi.fn();
const mockResolveNeedsYou = vi.fn();

const ENV = EnvironmentId.make("env-1");
const BOT = BotId.make("bot-1");
const THREAD = ThreadId.make("thread-1");
const PROJECT = ProjectId.make("proj-1");

const SAMPLE_PLAYBOOK: BotPlaybook = {
  id: BotPlaybookId.make("pb-1"),
  slug: "deploy-check",
  title: "Deploy Check",
  description: "Checks production health",
  relativePath: "playbooks/deploy-check.md",
  content: "Open dashboard and verify status.",
  updatedAt: "2026-12-07T08:00:00.000Z",
};

const SAMPLE_VERSIONS: AgyPlaybookVersion[] = [
  {
    id: "ver-2",
    botId: BOT,
    playbookSlug: "deploy-check",
    version: 2,
    title: "Deploy Check",
    description: "Checks production health",
    content: "Open dashboard and verify v2.",
    steps: [
      {
        stepId: "step-1",
        action: "navigate",
        url: "https://status.example.com",
        timestamp: "2026-12-07T08:00:00.000Z",
        enabled: true,
        label: "Open status page",
        parameterName: "env_name",
        value: "prod",
      },
    ],
    changeNote: "Added status step",
    createdBy: "user",
    createdAt: "2026-12-07T08:00:00.000Z",
  },
  {
    id: "ver-1",
    botId: BOT,
    playbookSlug: "deploy-check",
    version: 1,
    title: "Deploy Check",
    description: null,
    content: "Initial playbook",
    steps: null,
    changeNote: "Initial",
    createdBy: "bot",
    createdAt: "2026-12-06T08:00:00.000Z",
  },
];

const SAMPLE_TRIGGERS: AgyBotTrigger[] = [
  {
    id: "trg-1",
    botId: BOT,
    name: "Morning Triage",
    enabled: true,
    kind: "cron",
    prompt: "Triage overnight PRs",
    playbookSlug: null,
    config: { kind: "cron", expression: "0 9 * * 1-5", timezone: "UTC", misfire: "skip" },
    lastTriggeredAt: "2026-12-07T09:00:00.000Z",
    nextRunAt: "2026-12-08T09:00:00.000Z",
    runCount: 4,
    lastStatus: "completed",
    lastError: null,
    updatedAt: "2026-12-07T09:00:00.000Z",
  },
];

const SAMPLE_AUDIT: AgyBotExecutionRecord[] = [
  {
    id: "exec-1",
    botId: BOT,
    threadId: THREAD,
    runId: "run-1",
    triggerKind: "cron",
    triggerLabel: "Morning Triage",
    triggerId: "trg-1",
    status: "completed",
    modelUsed: "claude-sonnet-4-6",
    failoverEvents: [
      {
        from: "gpt-5.4",
        to: "claude-sonnet-4-6",
        reason: "rate_limit",
        at: "2026-12-07T09:00:10.000Z",
      },
    ],
    toolsInvoked: [{ name: "git_status", count: 2, errorCount: 0 }],
    tokensIn: 1200,
    tokensOut: 400,
    cachedTokens: 300,
    estimatedCostUsd: 0.0125,
    durationMs: 4200,
    summary: "Triaged 3 PRs cleanly.",
    error: null,
    startedAt: "2026-12-07T09:00:00.000Z",
    finishedAt: "2026-12-07T09:00:04.200Z",
  },
];

vi.mock("react-native", () => ({
  Linking: { openURL: vi.fn() },
  Modal: ({ visible, children }: { visible?: boolean; children?: ReactNode }) =>
    visible ? <div data-testid="modal">{children}</div> : null,
  Platform: { OS: "ios" },
  Pressable: ({
    children,
    onPress,
    disabled,
    accessibilityLabel,
  }: {
    children?: ReactNode;
    onPress?: () => void;
    disabled?: boolean;
    accessibilityLabel?: string;
  }) => (
    <button type="button" disabled={disabled} aria-label={accessibilityLabel} onClick={onPress}>
      {children}
    </button>
  ),
  View: ({ children, testID }: { children?: ReactNode; testID?: string }) => (
    <div data-testid={testID}>{children}</div>
  ),
}));
vi.mock("react-native-safe-area-context", () => ({
  useSafeAreaInsets: () => ({ top: 0, right: 0, bottom: 0, left: 0 }),
}));
vi.mock("../../../components/RelativeTime", () => ({ RelativeTime: () => <span>now</span> }));
vi.mock("../../../components/ui/AppBar", () => ({
  AppBar: ({ title, onClose }: { title: string; onClose?: () => void }) => (
    <div>
      <span>{title}</span>
      {onClose ? (
        <button type="button" onClick={onClose}>
          Close
        </button>
      ) : null}
    </div>
  ),
}));
vi.mock("../../../components/ui/AppText", () => ({
  AppText: ({ children }: { children?: ReactNode }) => <span>{children}</span>,
  AppTextInput: ({
    value,
    onChangeText,
    accessibilityLabel,
  }: {
    value?: string;
    onChangeText?: (next: string) => void;
    accessibilityLabel?: string;
  }) => (
    <input
      aria-label={accessibilityLabel}
      value={value ?? ""}
      onChange={(event) => onChangeText?.(event.target.value)}
    />
  ),
}));
vi.mock("../../../components/ui/Dialog", () => ({
  alert: vi.fn(),
  confirm: (req: { onConfirm?: () => void }) => req.onConfirm?.(),
}));
vi.mock("../../../components/ui/NativeSwitch", () => ({
  NativeSwitch: ({
    value,
    onValueChange,
    accessibilityLabel,
  }: {
    value?: boolean;
    onValueChange?: (next: boolean) => void;
    accessibilityLabel?: string;
  }) => (
    <input
      type="checkbox"
      aria-label={accessibilityLabel}
      checked={Boolean(value)}
      onChange={(event) => onValueChange?.(event.target.checked)}
    />
  ),
}));
vi.mock("../../../components/ui/ScreenContent", () => ({
  ScreenContent: ({ children }: { children?: ReactNode }) => <div>{children}</div>,
}));
vi.mock("../../../components/ui/SegmentedControl", () => ({
  SegmentedControl: ({
    options,
    onSelect,
  }: {
    options: ReadonlyArray<{ value: string; label: string }>;
    onSelect: (value: string) => void;
  }) => (
    <div>
      {options.map((option) => (
        <button key={option.value} type="button" onClick={() => onSelect(option.value)}>
          {option.label}
        </button>
      ))}
    </div>
  ),
}));
vi.mock("../../../native/NativeScrollViewMarker", () => ({
  NativeScrollView: ({ children }: { children?: ReactNode }) => <div>{children}</div>,
}));
vi.mock("../../browser/PreviewStreamWebView", () => ({
  PreviewStreamWebView: () => <div data-testid="preview-stream-webview" />,
}));
vi.mock("../../../state/entities", () => ({
  useProjects: () => [{ id: PROJECT, environmentId: ENV, title: "T3 Code" }],
}));
vi.mock("../../../state/agyNeedsYou", () => ({
  useMobileNeedsYouForEnvironment: () => ({
    items: new Map(),
    seq: 1,
    openCount: 0,
    criticalCount: 0,
  }),
  useMobileNeedsYouPermissions: () => ({
    canResolve: true,
    canOperatePreview: true,
    canLandWorktree: true,
    canSnooze: true,
    canUnsnooze: true,
    canDismiss: true,
    canReopen: true,
  }),
  useMobileResolveNeedsYou: () => ({ resolve: mockResolveNeedsYou, canResolve: true }),
}));
vi.mock("../../../state/swarmBot", () => ({
  useMobileBotRunControl: () => ({ runControl: mockRunControl, canRunControl: true }),
  useMobilePlaybookVersions: () => ({
    data: {
      botId: BOT,
      playbookSlug: "deploy-check",
      versions: SAMPLE_VERSIONS,
      latestVersion: 2,
    },
    error: null,
    isPending: false,
    isSuccess: true,
  }),
  useMobilePlaybookVersionPermissions: () => ({
    canSaveVersion: true,
    canRollback: true,
    canUpdateSteps: true,
    canReplay: true,
  }),
  useMobileSavePlaybookVersion: () => mockSaveVersion,
  useMobileRollbackPlaybook: () => mockRollbackPlaybook,
  useMobileUpdateWorkflowSteps: () => mockUpdateSteps,
  useMobileReplayWorkflow: () => mockReplayWorkflow,
  useMobileBotTriggers: () => ({
    data: { triggers: SAMPLE_TRIGGERS },
    error: null,
    isPending: false,
    isSuccess: true,
  }),
  useMobileBotTriggerPermissions: () => ({
    canUpsert: true,
    canDelete: true,
    canRunNow: true,
  }),
  useMobileUpsertBotTrigger: () => mockUpsertTrigger,
  useMobileDeleteBotTrigger: () => mockDeleteTrigger,
  useMobileRunBotTriggerNow: () => mockRunTriggerNow,
  useMobileBotAuditTrail: () => ({
    data: { records: SAMPLE_AUDIT, nextCursor: "cursor-2", hasMore: true },
    error: null,
    isPending: false,
    isSuccess: true,
  }),
}));
vi.mock("../../swarm-bot/SwarmBotButton", () => ({
  SwarmBotButton: ({
    label,
    onPress,
    disabled,
  }: {
    label: string;
    onPress: () => void;
    disabled?: boolean;
  }) => (
    <button type="button" disabled={disabled} onClick={onPress}>
      {label}
    </button>
  ),
  SwarmBotChip: ({ label, onPress }: { label: string; onPress: () => void }) => (
    <button type="button" onClick={onPress}>
      {label}
    </button>
  ),
}));
vi.mock("../../swarm-bot/swarm-bot-palette", () => ({
  useSwarmBotPalette: () => ({
    ground: "#17130D",
    cell: "#221C13",
    cellPressed: "#2D251A",
    wax: "#3D3324",
    ink: "#F6EFDD",
    inkMuted: "#A99D86",
    honey: "#FFCE2E",
    onHoney: "#22161E",
    honeyInk: "#FFCE2E",
    wing: "#96C4EB",
    nectar: "#FF8096",
  }),
}));

import { AgyBotRunControlBar } from "./AgyBotRunControlBar";
import { AgyPlaybookVersionsSheet } from "./AgyPlaybookVersionsSheet";
import { AgyTriggersAuditSection } from "./AgyTriggersAuditSection";
import { AgyWorkflowReplaySheet } from "./AgyWorkflowReplaySheet";

function setInputValue(input: HTMLInputElement, value: string) {
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
  setter?.call(input, value);
  input.dispatchEvent(new Event("input", { bubbles: true }));
}

describe("M3 Bot Autonomy Mobile Components", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockRunControl.mockResolvedValue({
      botId: BOT,
      action: "pause",
      paused: true,
      threadId: THREAD,
      interruptedRun: true,
    });
    mockSaveVersion.mockResolvedValue({ version: SAMPLE_VERSIONS[0] });
    mockRollbackPlaybook.mockResolvedValue({
      version: SAMPLE_VERSIONS[0],
      rolledBackFromVersion: 2,
    });
    mockUpdateSteps.mockResolvedValue({ version: SAMPLE_VERSIONS[0] });
    mockReplayWorkflow.mockResolvedValue({
      runId: "wf-1",
      status: "waiting_human_auth",
      completedSteps: 0,
      totalSteps: 1,
      authHandoffId: "hf-replay-1",
      stepResults: [{ stepId: "step-1", status: "waiting_human_auth", durationMs: 250 }],
    });
    mockUpsertTrigger.mockResolvedValue({ trigger: SAMPLE_TRIGGERS[0], created: false });
    mockDeleteTrigger.mockResolvedValue({ deleted: true });
    mockRunTriggerNow.mockResolvedValue({ executionId: "exec-2", threadId: THREAD });
    mockResolveNeedsYou.mockResolvedValue({ resolved: true });
  });

  it("AgyBotRunControlBar pauses and sends inline redirect instructions", async () => {
    const container = document.createElement("div");
    const root = createRoot(container);

    await act(async () => {
      root.render(
        <AgyBotRunControlBar
          environmentId={ENV}
          botId={BOT}
          botName="Release Bot"
          isPaused={false}
          activeThreadId={THREAD}
        />,
      );
    });

    const pauseBtn = Array.from(container.querySelectorAll("button")).find(
      (btn) => btn.textContent === "Pause bot",
    );
    await act(async () => {
      pauseBtn!.click();
    });
    expect(mockRunControl).toHaveBeenCalledWith(
      { botId: BOT, action: "pause", threadId: THREAD },
      expect.any(String),
    );

    const redirectBtn = Array.from(container.querySelectorAll("button")).find(
      (btn) => btn.textContent === "Redirect",
    );
    await act(async () => {
      redirectBtn!.click();
    });
    const input = container.querySelector(
      'input[aria-label="Redirect instruction"]',
    ) as HTMLInputElement;
    await act(async () => {
      setInputValue(input, "Switch to fixing CI first");
    });
    const sendRedirect = Array.from(container.querySelectorAll("button")).find(
      (btn) => btn.textContent === "Send redirect",
    );
    await act(async () => {
      sendRedirect!.click();
    });
    expect(mockRunControl).toHaveBeenCalledWith(
      {
        botId: BOT,
        action: "redirect",
        instruction: "Switch to fixing CI first",
        threadId: THREAD,
      },
      expect.any(String),
    );

    await act(async () => {
      root.unmount();
    });
  });

  it("AgyPlaybookVersionsSheet lists versions, saves snapshot, and rolls back 1-click", async () => {
    const container = document.createElement("div");
    const root = createRoot(container);

    await act(async () => {
      root.render(
        <AgyPlaybookVersionsSheet
          visible
          environmentId={ENV}
          botId={BOT}
          playbook={SAMPLE_PLAYBOOK}
          onClose={vi.fn()}
        />,
      );
    });

    expect(container.querySelector('[data-testid="playbook-version-2"]')).toBeTruthy();
    expect(container.querySelector('[data-testid="playbook-version-1"]')).toBeTruthy();

    const saveBtn = Array.from(container.querySelectorAll("button")).find(
      (btn) => btn.textContent === "Save version",
    );
    await act(async () => {
      saveBtn!.click();
    });
    expect(mockSaveVersion).toHaveBeenCalledWith(
      ENV,
      expect.objectContaining({ botId: BOT, playbookSlug: "deploy-check" }),
    );

    const rollbackBtn = Array.from(container.querySelectorAll("button")).find(
      (btn) => btn.getAttribute("aria-label") === "Rollback to v1",
    );
    await act(async () => {
      rollbackBtn!.click();
    });
    expect(mockRollbackPlaybook).toHaveBeenCalledWith(ENV, {
      botId: BOT,
      playbookSlug: "deploy-check",
      targetVersion: 1,
    });

    await act(async () => {
      root.unmount();
    });
  });

  it("AgyWorkflowReplaySheet saves steps, replays, and exposes Auth Handoff jump on waiting_human_auth", async () => {
    const container = document.createElement("div");
    const root = createRoot(container);

    await act(async () => {
      root.render(
        <AgyWorkflowReplaySheet
          visible
          environmentId={ENV}
          botId={BOT}
          botMainThreadId={THREAD}
          playbook={SAMPLE_PLAYBOOK}
          onClose={vi.fn()}
        />,
      );
    });

    const saveStepsBtn = Array.from(container.querySelectorAll("button")).find(
      (btn) => btn.textContent === "Save steps",
    );
    await act(async () => {
      saveStepsBtn!.click();
    });
    expect(mockUpdateSteps).toHaveBeenCalledWith(
      ENV,
      expect.objectContaining({ botId: BOT, playbookSlug: "deploy-check" }),
    );

    const replayBtn = Array.from(container.querySelectorAll("button")).find(
      (btn) => btn.textContent === "Replay workflow",
    );
    await act(async () => {
      replayBtn!.click();
    });
    expect(mockReplayWorkflow).toHaveBeenCalledWith(
      ENV,
      expect.objectContaining({
        botId: BOT,
        playbookSlug: "deploy-check",
        parameters: { env_name: "prod" },
      }),
    );

    // waiting_human_auth banner & Open Auth Handoff CTA appear
    expect(container.querySelector('[data-testid="workflow-auth-handoff-banner"]')).toBeTruthy();
    const handoffBtn = Array.from(container.querySelectorAll("button")).find(
      (btn) => btn.textContent === "Open Auth Handoff",
    );
    expect(handoffBtn).toBeTruthy();

    await act(async () => {
      root.unmount();
    });
  });

  it("AgyTriggersAuditSection toggles/runs/deletes triggers and renders audit trail details", async () => {
    const container = document.createElement("div");
    const root = createRoot(container);

    await act(async () => {
      root.render(<AgyTriggersAuditSection environmentId={ENV} botId={BOT} />);
    });

    expect(container.querySelector('[data-testid="trigger-row-trg-1"]')).toBeTruthy();

    const runNowBtn = Array.from(container.querySelectorAll("button")).find(
      (btn) => btn.getAttribute("aria-label") === "Run trigger Morning Triage now",
    );
    await act(async () => {
      runNowBtn!.click();
    });
    expect(mockRunTriggerNow).toHaveBeenCalledWith(ENV, { botId: BOT, triggerId: "trg-1" });

    const deleteBtn = Array.from(container.querySelectorAll("button")).find(
      (btn) => btn.getAttribute("aria-label") === "Delete trigger Morning Triage",
    );
    await act(async () => {
      deleteBtn!.click();
    });
    expect(mockDeleteTrigger).toHaveBeenCalledWith(ENV, { botId: BOT, triggerId: "trg-1" });

    // Switch to Audit trail
    const auditTab = Array.from(container.querySelectorAll("button")).find(
      (btn) => btn.textContent === "Audit trail",
    );
    await act(async () => {
      auditTab!.click();
    });
    const recordNode = container.querySelector('[data-testid="audit-record-exec-1"]');
    expect(recordNode).toBeTruthy();
    expect(recordNode?.textContent).toContain("claude-sonnet-4-6");
    expect(recordNode?.textContent).toContain("Failover: gpt-5.4");
    expect(recordNode?.textContent).toContain("git_status ×2");
    expect(recordNode?.textContent).toContain("Triaged 3 PRs cleanly.");

    await act(async () => {
      root.unmount();
    });
  });
});
