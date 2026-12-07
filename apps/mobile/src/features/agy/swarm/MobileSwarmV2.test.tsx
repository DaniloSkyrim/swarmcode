import {
  EnvironmentId,
  ThreadId,
  type AgySwarmMember,
  type AgySwarmSnapshot,
  type AgySwarmTaskGraph,
} from "@t3tools/contracts";
import type { ReactNode } from "react";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { beforeEach, describe, expect, it, vi } from "vite-plus/test";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const mockCommands = {
  mutateDag: vi.fn(),
  updateBudgets: vi.fn(),
  pause: vi.fn(),
  resume: vi.fn(),
  redirect: vi.fn(),
  setModel: vi.fn(),
  worktreeDiff: vi.fn(),
  worktreePreview: vi.fn(),
  land: vi.fn(),
  landBatch: vi.fn(),
  channel: vi.fn(),
};

const mockDialogConfirm = vi.fn();
const mockDialogAlert = vi.fn();
const mockDialogPrompt = vi.fn();
const mockNavigate = vi.fn();

const ENV = EnvironmentId.make("env-mobile-1");
const COORD_THREAD = ThreadId.make("thread-coord");
const WORKER_A_THREAD = ThreadId.make("thread-worker-a");
const WORKER_B_THREAD = ThreadId.make("thread-worker-b");

const MOCK_PROVIDERS = [
  {
    instanceId: "claude",
    driver: "claudeAgent",
    displayName: "Claude",
    enabled: true,
    models: [{ slug: "sonnet-4-6", name: "Sonnet 4.6" }],
  },
  {
    instanceId: "codex",
    driver: "codex",
    displayName: "Codex",
    enabled: true,
    models: [{ slug: "gpt-5.4", name: "GPT-5.4" }],
  },
];

let currentSwarmFixture: AgySwarmSnapshot | null = null;

vi.mock("react-native", () => ({
  Keyboard: { dismiss: vi.fn() },
  Modal: ({ visible, children }: { visible?: boolean; children?: ReactNode }) =>
    visible ? <div data-testid="modal">{children}</div> : null,
  Platform: { OS: "ios" },
  Pressable: ({
    children,
    onPress,
    disabled,
    accessibilityLabel,
    testID,
  }: {
    children?: ReactNode;
    onPress?: () => void;
    disabled?: boolean;
    accessibilityLabel?: string;
    testID?: string;
  }) => (
    <button
      type="button"
      data-testid={testID}
      disabled={disabled}
      aria-label={accessibilityLabel}
      onClick={onPress}
    >
      {children}
    </button>
  ),
  ScrollView: ({ children, testID }: { children?: ReactNode; testID?: string }) => (
    <div data-testid={testID}>{children}</div>
  ),
  View: ({ children, testID }: { children?: ReactNode; testID?: string }) => (
    <div data-testid={testID}>{children}</div>
  ),
}));

vi.mock("react-native-safe-area-context", () => ({
  useSafeAreaInsets: () => ({ top: 0, right: 0, bottom: 0, left: 0 }),
}));

vi.mock("expo-haptics", () => ({
  selectionAsync: vi.fn().mockResolvedValue(undefined),
  notificationAsync: vi.fn().mockResolvedValue(undefined),
  NotificationFeedbackType: { Success: "success" },
}));

vi.mock("@react-navigation/native", () => ({
  useNavigation: () => ({ navigate: mockNavigate }),
}));

vi.mock("@effect/atom-react", () => ({
  useAtomValue: (atom: { readonly __value?: unknown }) => atom?.__value ?? true,
}));

vi.mock("../../../state/use-atom-command", () => ({
  useAtomCommand: (command: { readonly __key?: keyof typeof mockCommands }) => {
    const key = command?.__key;
    return (args: unknown) => {
      if (key && mockCommands[key]) {
        return mockCommands[key](args);
      }
      return Promise.resolve({ _tag: "Success", value: { message: "ok" } });
    };
  },
}));

vi.mock("../../../state/agySwarm", () => ({
  useAgySwarm: () => ({ swarm: currentSwarmFixture, loaded: true, error: null }),
  agySwarmEnvironment: {
    mutateDag: { __key: "mutateDag", permissionAtom: () => ({ __value: true }) },
    updateBudgets: { __key: "updateBudgets", permissionAtom: () => ({ __value: true }) },
    pause: { __key: "pause", permissionAtom: () => ({ __value: true }) },
    resume: { __key: "resume", permissionAtom: () => ({ __value: true }) },
    redirect: { __key: "redirect", permissionAtom: () => ({ __value: true }) },
    setModel: { __key: "setModel", permissionAtom: () => ({ __value: true }) },
    worktreeDiff: { __key: "worktreeDiff", permissionAtom: () => ({ __value: true }) },
    worktreePreview: { __key: "worktreePreview", permissionAtom: () => ({ __value: true }) },
    land: { __key: "land", permissionAtom: () => ({ __value: true }) },
    landBatch: { __key: "landBatch", permissionAtom: () => ({ __value: true }) },
    channel: { __key: "channel", permissionAtom: () => ({ __value: true }) },
  },
}));

vi.mock("../../../state/server", () => ({
  serverEnvironment: {
    providersValueAtom: () => ({ __value: MOCK_PROVIDERS }),
  },
}));

vi.mock("../../../components/ui/AppBar", () => ({
  AppBar: ({
    title,
    subtitle,
    onClose,
  }: {
    title: string;
    subtitle?: string;
    onClose?: () => void;
  }) => (
    <div>
      <span>{title}</span>
      {subtitle ? <span>{subtitle}</span> : null}
      {onClose ? (
        <button type="button" onClick={onClose}>
          CloseModal
        </button>
      ) : null}
    </div>
  ),
}));

vi.mock("../../../components/ui/AppSymbol", () => ({
  SymbolView: ({ name }: { name: string }) => <span data-symbol={name} />,
}));

vi.mock("../../../components/ui/AppText", () => ({
  AppText: ({ children, testID }: { children?: ReactNode; testID?: string }) => (
    <span data-testid={testID}>{children}</span>
  ),
  AppTextInput: ({
    value,
    onChangeText,
    placeholder,
    accessibilityLabel,
  }: {
    value?: string;
    onChangeText?: (text: string) => void;
    placeholder?: string;
    accessibilityLabel?: string;
  }) => (
    <input
      aria-label={accessibilityLabel ?? placeholder}
      placeholder={placeholder}
      value={value ?? ""}
      onChange={(event) => onChangeText?.(event.target.value)}
    />
  ),
}));

vi.mock("../../../components/ui/Button", () => ({
  Button: ({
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
}));

vi.mock("../../../components/ui/Chip", () => ({
  Chip: ({
    label,
    onPress,
    disabled,
    selected,
  }: {
    label: string;
    onPress?: () => void;
    disabled?: boolean;
    selected?: boolean;
  }) => (
    <button
      type="button"
      data-selected={String(Boolean(selected))}
      disabled={disabled}
      onClick={onPress}
    >
      {label}
    </button>
  ),
}));

vi.mock("../../../components/ui/IconButton", () => ({
  IconButton: ({
    accessibilityLabel,
    onPress,
    disabled,
  }: {
    accessibilityLabel: string;
    onPress: () => void;
    disabled?: boolean;
  }) => (
    <button type="button" aria-label={accessibilityLabel} disabled={disabled} onClick={onPress}>
      {accessibilityLabel}
    </button>
  ),
}));

vi.mock("../../../components/ui/KeyboardSheetBody", () => ({
  KeyboardSheetBody: ({ children }: { children?: ReactNode }) => <div>{children}</div>,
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
      {options.map((opt) => (
        <button key={opt.value} type="button" onClick={() => onSelect(opt.value)}>
          {opt.label}
        </button>
      ))}
    </div>
  ),
}));

vi.mock("../../../components/ui/Dialog", () => ({
  confirm: (opts: unknown) => mockDialogConfirm(opts),
  alert: (...args: unknown[]) => mockDialogAlert(...args),
  prompt: (opts: unknown) => mockDialogPrompt(opts),
}));

vi.mock("../../threads/SwarmcodeBeeIcon", () => ({
  SwarmcodeBeeIcon: () => <span data-testid="bee-icon" />,
}));

import { ThreadSwarmBar } from "../../threads/ThreadSwarmBar";
import { MobileSwarmDagTab } from "./MobileSwarmDagTab";
import { MobileSwarmStrategyPicker } from "./MobileSwarmStrategyPicker";
import {
  MobileSwarmBudgetCard,
  MobileSwarmExecutiveSummaryCard,
  MobileSwarmProgressCard,
  MobileSwarmTimelineSection,
} from "./MobileSwarmSummaryWidgets";
import {
  MobileSwarmConsolidationSheet,
  MobileSwarmWorkerSurgicalBar,
} from "./MobileSwarmSurgicalControls";

function makeMember(overrides: Partial<AgySwarmMember> = {}): AgySwarmMember {
  return {
    name: "worker-a",
    threadId: WORKER_A_THREAD,
    role: "worker",
    addedBy: "coordinator",
    instanceId: "claude",
    model: "sonnet-4-6",
    workspace: "worktree",
    branch: "swarm/worker-a",
    worktreeUnmergedCommits: 2,
    worktreeDirty: false,
    owns: ["apps/mobile/"],
    channels: ["main"],
    brief: "Build mobile UI",
    createdAt: "2026-12-07T10:00:00.000Z",
    killedAt: null,
    lastReadSeq: 2,
    lastPostSeq: 2,
    state: "working",
    activity: "Editing components",
    paused: false,
    failoverCount: 1,
    activeFailoverFrom: "codex/gpt-5.4",
    budgetStatus: "warning",
    estimatedCostUsd: 0.42,
    metrics: {
      turns: 4,
      inputTokens: 8000,
      outputTokens: 2000,
      cachedInputTokens: 1000,
      reasoningTokens: 500,
      totalTokens: 10000,
    },
    ...overrides,
  };
}

function makeSwarmSnapshot(): AgySwarmSnapshot {
  const dag: AgySwarmTaskGraph = {
    nodes: [
      {
        id: "t1",
        title: "Design contracts",
        status: "done",
        owner: "worker-a",
        dependsOn: [],
        owns: ["packages/contracts/"],
        stage: "design",
      },
      {
        id: "t2",
        title: "Implement mobile DAG",
        status: "blocked",
        owner: "worker-a",
        dependsOn: ["t1"],
        owns: ["apps/mobile/src/"],
        blockedReason: "Waiting on API check",
        stage: "build",
      },
      {
        id: "t3",
        title: "Parallel style polish",
        status: "in_progress",
        owner: "worker-b",
        dependsOn: ["t1"],
        owns: ["apps/mobile/src/"],
        stage: "build",
      },
    ],
    ownershipConflicts: [
      {
        pathA: "apps/mobile/src/",
        pathB: "apps/mobile/src/",
        taskIds: ["t2", "t3"],
        owners: ["worker-a", "worker-b"],
        resolvedByWorktree: false,
      },
    ],
    progressPercent: 47,
  };

  return {
    id: "swarm-1",
    kind: "teamwork",
    title: "Mobile Swarm v2",
    coordinatorThreadId: COORD_THREAD,
    createdAt: "2026-12-07T10:00:00.000Z",
    doneAt: null,
    channels: [{ name: "main", topic: "General", createdBy: "coordinator", archived: false }],
    members: [
      makeMember({
        name: "coordinator",
        threadId: COORD_THREAD,
        role: "coordinator",
        workspace: "inherit",
        branch: null,
        state: "waiting",
        paused: false,
        budgetStatus: "ok",
        failoverCount: 0,
        activeFailoverFrom: null,
      }),
      makeMember({ name: "worker-a", threadId: WORKER_A_THREAD, paused: false }),
      makeMember({
        name: "worker-b",
        threadId: WORKER_B_THREAD,
        branch: "swarm/worker-b",
        state: "waiting",
        paused: true,
      }),
    ],
    posts: [],
    head: 5,
    metrics: {
      turns: 10,
      inputTokens: 30000,
      outputTokens: 10000,
      cachedInputTokens: 4000,
      reasoningTokens: 1000,
      totalTokens: 40000,
    },
    pendingConsolidationId: "cons-1",
    plan: {
      goal: { title: "Ship Mobile Swarm v2", line: "Full parity on Expo React Native" },
      tasks: {},
      threads: [],
      strategy: "staged_pipeline",
      dag,
      budgets: {
        swarm: {
          maxTokensPerRun: 100000,
          maxTurnsPerRun: 20,
          maxDurationSec: 3600,
          maxDailyTokens: null,
          maxDailySpendUsd: 5,
          warningThresholdPct: 80,
          onExceed: "pause_and_ask",
        },
      },
      timeline: [
        {
          id: "ev-1",
          kind: "diff_landed",
          title: "Landed contracts wave",
          summary: "Merged commit abc123",
          member: "worker-a",
          at: "2026-12-07T10:15:00.000Z",
        },
      ],
      executiveSummary: {
        status: "in_progress",
        headline: "DAG & surgical controls live on mobile",
        filesChanged: 6,
        insertions: 420,
        deletions: 35,
        commitsLanded: 2,
        verificationEvidence: ["MobileSwarmV2.test.tsx passed"],
        keyDecisions: ["Use rank-grouped task list for mobile ergonomics"],
        openIssues: ["Waiting on Wave C i18n sweep"],
        artifacts: [{ label: "Spec", path: "docs/swarm-v2.md" }],
        generatedAt: "2026-12-07T10:20:00.000Z",
      },
    },
  };
}

function renderIntoDiv(element: ReactNode) {
  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container);
  act(() => {
    root.render(element);
  });
  return {
    container,
    unmount: () => {
      act(() => {
        root.unmount();
      });
      container.remove();
    },
  };
}

function findButtonByText(container: HTMLElement, text: string): HTMLButtonElement {
  const buttons = Array.from(container.querySelectorAll("button"));
  const found = buttons.find((btn) => btn.textContent?.trim() === text);
  if (!found) {
    throw new Error(
      `Button "${text}" not found. Available: ${buttons.map((b) => JSON.stringify(b.textContent?.trim())).join(", ")}`,
    );
  }
  return found;
}

function setInputValue(input: HTMLInputElement, value: string) {
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
  setter?.call(input, value);
  input.dispatchEvent(new Event("input", { bubbles: true }));
}

describe("Mobile Swarm v2 components", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    for (const fn of Object.values(mockCommands)) {
      fn.mockResolvedValue({ _tag: "Success", value: { message: "ok" } });
    }
    currentSwarmFixture = makeSwarmSnapshot();
  });

  it("renders DAG tab waves, conflict badges, progress % and executes mutateDag mutations", async () => {
    const swarm = makeSwarmSnapshot();
    const { container, unmount } = renderIntoDiv(
      <MobileSwarmDagTab target={{ environmentId: ENV, threadId: COORD_THREAD }} swarm={swarm} />,
    );

    expect(container.textContent).toContain("Wave 1");
    expect(container.textContent).toContain("Wave 2");
    expect(container.textContent).toContain("Design contracts");
    expect(container.textContent).toContain("Implement mobile DAG");
    expect(container.textContent).toContain("Ownership conflict");
    expect(container.textContent).toContain("#t1");
    expect(container.querySelector('[data-testid="dag-conflicts-banner"]')).not.toBeNull();

    // 1-click Unblock invokes mutateDag({ kind: "unblock", nodeId: "t2" })
    const unblockBtn = findButtonByText(container, "Unblock");
    await act(async () => {
      unblockBtn.click();
    });
    expect(mockCommands.mutateDag).toHaveBeenCalledWith({
      environmentId: ENV,
      input: {
        threadId: COORD_THREAD,
        mutation: { kind: "unblock", nodeId: "t2" },
      },
    });

    // Add task modal invokes mutateDag({ kind: "upsert_node", ... })
    const addBtn = findButtonByText(container, "Add task");
    act(() => {
      addBtn.click();
    });
    const titleInput = container.querySelector(
      'input[aria-label="Task title"]',
    ) as HTMLInputElement;
    expect(titleInput).not.toBeNull();
    act(() => {
      setInputValue(titleInput, "Verify Android build");
    });
    const modal = container.querySelector('[data-testid="modal"]') as HTMLElement;
    const submitAdd = findButtonByText(modal, "Add task");
    await act(async () => {
      submitAdd.click();
    });
    expect(mockCommands.mutateDag).toHaveBeenCalledWith(
      expect.objectContaining({
        environmentId: ENV,
        input: expect.objectContaining({
          threadId: COORD_THREAD,
          mutation: expect.objectContaining({
            kind: "upsert_node",
            node: expect.objectContaining({
              id: "verify-android-build",
              title: "Verify Android build",
            }),
          }),
        }),
      }),
    );

    unmount();
  });

  it("handles worker surgical controls: pause, redirect, busy cross-provider setModel with stopIfWorking, diff, and direct land", async () => {
    const worker = makeMember({
      name: "worker-a",
      instanceId: "claude",
      model: "sonnet-4-6",
      state: "working",
      paused: false,
      workspace: "worktree",
    });

    mockCommands.worktreeDiff.mockResolvedValue({
      _tag: "Success",
      value: {
        name: "worker-a",
        branch: "swarm/worker-a",
        baseRef: "main",
        files: [{ path: "apps/mobile/src/App.tsx", status: "M", additions: 12, deletions: 3 }],
        diff: "+const swarmV2 = true;",
        truncated: false,
        dirty: false,
        dirtyFiles: [],
      },
    });
    mockCommands.worktreePreview.mockResolvedValue({
      _tag: "Success",
      value: {
        coordinatorDirty: false,
        coordinatorDirtyFiles: [],
        items: [
          {
            name: "worker-a",
            branch: "swarm/worker-a",
            worktreePath: "/tmp/wt-a",
            baseBranch: "main",
            aheadCommits: 2,
            dirty: false,
            dirtyFiles: [],
            coordinatorDirty: false,
            coordinatorDirtyFiles: [],
            clean: true,
            conflicts: [],
            diffStat: { filesChanged: 1, insertions: 12, deletions: 3 },
            previewMethod: "merge-tree",
          },
        ],
      },
    });
    mockCommands.land.mockResolvedValue({
      _tag: "Success",
      value: { landed: true, strategy: "squash", commitHash: "abc123", message: "Landed cleanly" },
    });

    const { container, unmount } = renderIntoDiv(
      <MobileSwarmWorkerSurgicalBar
        target={{ environmentId: ENV, threadId: COORD_THREAD }}
        member={worker}
      />,
    );

    // 1. Pause
    await act(async () => {
      findButtonByText(container, "Pause").click();
    });
    expect(mockCommands.pause).toHaveBeenCalledWith({
      environmentId: ENV,
      input: { threadId: COORD_THREAD, name: "worker-a" },
    });

    // 2. Redirect
    act(() => {
      findButtonByText(container, "Redirect").click();
    });
    const redirectInput = container.querySelector(
      'input[aria-label="Redirect instruction"]',
    ) as HTMLInputElement;
    act(() => {
      setInputValue(redirectInput, "Prioritize mobile tests");
    });
    await act(async () => {
      findButtonByText(container, "Send redirect").click();
    });
    expect(mockCommands.redirect).toHaveBeenCalledWith({
      environmentId: ENV,
      input: {
        threadId: COORD_THREAD,
        name: "worker-a",
        instruction: "Prioritize mobile tests",
      },
    });

    // 3. Busy cross-provider Model Hot-Swap -> confirms stopIfWorking: true
    act(() => {
      findButtonByText(container, "Model").click();
    });
    act(() => {
      findButtonByText(container, "Codex: GPT-5.4").click();
      findButtonByText(container, "high").click();
    });
    act(() => {
      findButtonByText(container, "Apply model").click();
    });
    expect(mockDialogConfirm).toHaveBeenCalledTimes(1);
    const confirmArg = mockDialogConfirm.mock.calls[0]?.[0] as { onConfirm: () => void };
    await act(async () => {
      confirmArg.onConfirm();
    });
    expect(mockCommands.setModel).toHaveBeenCalledWith({
      environmentId: ENV,
      input: {
        threadId: COORD_THREAD,
        name: "worker-a",
        model: "codex/gpt-5.4",
        reasoningEffort: "high",
        stopIfWorking: true,
      },
    });

    // 4. Inspect Diff sheet
    await act(async () => {
      findButtonByText(container, "Diff").click();
    });
    expect(mockCommands.worktreeDiff).toHaveBeenCalledWith({
      environmentId: ENV,
      input: { threadId: COORD_THREAD, name: "worker-a" },
    });
    expect(container.textContent).toContain("+const swarmV2 = true;");
    act(() => {
      findButtonByText(container, "CloseModal").click();
    });

    // 5. Direct Land with dry-run & squash strategy
    await act(async () => {
      findButtonByText(container, "Land").click();
    });
    expect(mockCommands.worktreePreview).toHaveBeenCalledWith({
      environmentId: ENV,
      input: { threadId: COORD_THREAD, names: ["worker-a"], strategy: "merge" },
    });
    expect(container.textContent).toContain("Clean merge");
    await act(async () => {
      findButtonByText(container, "Squash").click();
    });
    await act(async () => {
      findButtonByText(container, "Land worktree").click();
    });
    expect(mockCommands.land).toHaveBeenCalledWith({
      environmentId: ENV,
      input: {
        threadId: COORD_THREAD,
        name: "worker-a",
        strategy: "squash",
        killAfter: true,
      },
    });

    unmount();
  });

  it("runs Guided Multi-Worktree Consolidation batch landing", async () => {
    const swarm = makeSwarmSnapshot();
    mockCommands.landBatch.mockResolvedValue({
      _tag: "Success",
      value: {
        landedNames: ["worker-a", "worker-b"],
        skippedNames: [],
        failedName: null,
        results: [
          { name: "worker-a", landed: true, strategy: "merge", message: "Merged worker-a" },
          { name: "worker-b", landed: true, strategy: "merge", message: "Merged worker-b" },
        ],
        message: "Landed 2 worktrees",
      },
    });

    const { container, unmount } = renderIntoDiv(
      <MobileSwarmConsolidationSheet
        visible
        target={{ environmentId: ENV, threadId: COORD_THREAD }}
        swarm={swarm}
        onClose={vi.fn()}
      />,
    );

    await act(async () => {
      findButtonByText(container, "Land selected (2)").click();
    });
    expect(mockCommands.landBatch).toHaveBeenCalledWith({
      environmentId: ENV,
      input: {
        threadId: COORD_THREAD,
        names: ["worker-a", "worker-b"],
        strategy: "merge",
        killAfter: true,
        stopOnConflict: true,
      },
    });
    expect(container.textContent).toContain("Landed 2 worktrees");
    unmount();
  });

  it("renders Overview progress, budget burn + edit, timeline, executive summary, and upgraded ThreadSwarmBar", async () => {
    const swarm = makeSwarmSnapshot();
    const { container, unmount } = renderIntoDiv(
      <div>
        <ThreadSwarmBar environmentId={ENV} threadId={COORD_THREAD} />
        <MobileSwarmProgressCard swarm={swarm} />
        <MobileSwarmBudgetCard
          target={{ environmentId: ENV, threadId: COORD_THREAD }}
          swarm={swarm}
        />
        <MobileSwarmTimelineSection timeline={swarm.plan?.timeline ?? []} />
        {swarm.plan?.executiveSummary ? (
          <MobileSwarmExecutiveSummaryCard summary={swarm.plan.executiveSummary} />
        ) : null}
      </div>,
    );

    // ThreadSwarmBar shows strategy, paused, budget warning, and real DAG %
    expect(
      container.querySelector('[data-testid="thread-swarm-bar-strategy"]')?.textContent,
    ).toContain("Staged Pipeline");
    expect(container.querySelector('[data-testid="thread-swarm-bar-paused"]')).not.toBeNull();
    expect(container.querySelector('[data-testid="thread-swarm-bar-budget"]')).not.toBeNull();
    expect(
      container.querySelector('[data-testid="thread-swarm-bar-status"]')?.textContent,
    ).toContain("%");

    // Overview widgets render timeline + executive summary + budget burn
    expect(container.textContent).toContain("Landed contracts wave");
    expect(container.textContent).toContain("DAG & surgical controls live on mobile");
    expect(container.textContent).toContain("+420");
    expect(container.textContent).toContain("-35");

    // Edit budgets modal saves via updateBudgets
    act(() => {
      findButtonByText(container, "Edit budgets").click();
    });
    const maxTokensInput = container.querySelector(
      'input[aria-label="Swarm max tokens"]',
    ) as HTMLInputElement;
    act(() => {
      setInputValue(maxTokensInput, "250000");
    });
    await act(async () => {
      findButtonByText(container, "Save budgets").click();
    });
    expect(mockCommands.updateBudgets).toHaveBeenCalledWith(
      expect.objectContaining({
        environmentId: ENV,
        input: expect.objectContaining({
          threadId: COORD_THREAD,
          swarm: expect.objectContaining({ maxTokensPerRun: 250000 }),
        }),
      }),
    );

    unmount();
  });

  it("renders Composer Strategy Picker only on board commands and updates --strategy=<mode>", () => {
    const onChange = vi.fn();

    // Hidden on /swarm board
    const hiddenRender = renderIntoDiv(
      <MobileSwarmStrategyPicker draftText="/swarm board" onChangeDraftText={onChange} />,
    );
    expect(
      hiddenRender.container.querySelector('[data-testid="mobile-swarm-strategy-picker"]'),
    ).toBeNull();
    hiddenRender.unmount();

    // Visible on /swarm prompt
    const { container, unmount } = renderIntoDiv(
      <MobileSwarmStrategyPicker draftText="/swarm ship mobile m4" onChangeDraftText={onChange} />,
    );
    const trigger = container.querySelector(
      '[data-testid="mobile-swarm-strategy-trigger"]',
    ) as HTMLButtonElement;
    expect(trigger).not.toBeNull();
    act(() => {
      trigger.click();
    });
    const option = container.querySelector(
      '[data-testid="mobile-swarm-strategy-option-adversarial"]',
    ) as HTMLButtonElement;
    expect(option).not.toBeNull();
    act(() => {
      option.click();
    });
    expect(onChange).toHaveBeenCalledWith("/swarm --strategy=adversarial ship mobile m4");

    unmount();
  });
});
