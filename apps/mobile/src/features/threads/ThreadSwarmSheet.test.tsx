import {
  BotId,
  EnvironmentId,
  ThreadId,
  type AgySwarmSnapshot,
  type BotSummary,
} from "@t3tools/contracts";
import type { ReactNode } from "react";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { beforeEach, describe, expect, it, vi } from "vite-plus/test";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const ENV = EnvironmentId.make("env-sheet-1");
const COORD_THREAD = ThreadId.make("thread-coord-sheet");
const WORKER_THREAD = ThreadId.make("thread-worker-bot");
const BOT_ALPHA = BotId.make("bot-alpha");
const BOT_BETA = BotId.make("bot-beta");

const mockAddWorker = vi.fn();

const MOCK_BOTS: BotSummary[] = [
  {
    id: BOT_ALPHA,
    name: "Alpha",
    handle: "alpha",
    title: "Release Lead",
    description: "Ships mobile releases",
    avatar: { kind: "monogram", value: "AL", color: "#f59e0b" },
    mainThreadId: ThreadId.make("thread-alpha-main"),
    defaultRuntimeMode: "full-access",
    preferredModelSelection: null,
    assignedProjectIds: [],
    connectedAppIds: [],
    createdAt: "2026-12-07T08:00:00.000Z",
    updatedAt: "2026-12-07T08:00:00.000Z",
    archivedAt: null,
  } as unknown as BotSummary,
  {
    id: BOT_BETA,
    name: "Beta Auditor",
    handle: "beta-qa",
    title: "QA Specialist",
    description: "Checks edge cases",
    avatar: { kind: "monogram", value: "BT", color: "#3b82f6" },
    mainThreadId: ThreadId.make("thread-beta-main"),
    defaultRuntimeMode: "approval-required",
    preferredModelSelection: null,
    assignedProjectIds: [],
    connectedAppIds: [],
    createdAt: "2026-12-07T08:00:00.000Z",
    updatedAt: "2026-12-07T08:00:00.000Z",
    archivedAt: null,
  } as unknown as BotSummary,
];

const SAMPLE_SWARM: AgySwarmSnapshot = {
  id: "swarm-sheet-1",
  kind: "swarm",
  title: "Mobile Unification Swarm",
  coordinatorThreadId: COORD_THREAD,
  createdAt: "2026-12-07T09:00:00.000Z",
  doneAt: "2026-12-07T09:30:00.000Z",
  originBotId: BOT_ALPHA,
  plan: null,
  channels: [{ name: "main", topic: "", createdBy: "coordinator", archived: false }],
  members: [
    {
      name: "coordinator",
      threadId: COORD_THREAD,
      role: "coordinator",
      addedBy: "user",
      instanceId: "claude",
      model: "sonnet-4-6",
      workspace: "inherit",
      channels: ["main"],
      brief: null,
      createdAt: "2026-12-07T09:00:00.000Z",
      killedAt: null,
      lastReadSeq: 0,
      lastPostSeq: null,
      state: "waiting",
      activity: null,
    },
    {
      name: "alpha",
      threadId: WORKER_THREAD,
      role: "worker",
      addedBy: "coordinator",
      instanceId: "claude",
      model: "sonnet-4-6",
      workspace: "inherit",
      readOnly: true,
      botId: BOT_ALPHA,
      botName: "Alpha",
      botHandle: "alpha",
      channels: ["main"],
      brief: "Audit mobile routes",
      createdAt: "2026-12-07T09:01:00.000Z",
      killedAt: null,
      lastReadSeq: 0,
      lastPostSeq: null,
      state: "waiting",
      activity: null,
    },
  ],
  posts: [],
  head: 0,
};

let activeSwarmSnapshot: AgySwarmSnapshot = SAMPLE_SWARM;

vi.mock("react-native", () => ({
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

vi.mock("@legendapp/list/react-native", () => ({
  LegendList: () => <div data-testid="legend-list" />,
}));

vi.mock("@react-navigation/native", () => ({
  StackActions: { push: vi.fn() },
  useNavigation: () => ({ goBack: vi.fn(), dispatch: vi.fn() }),
}));

vi.mock("expo-haptics", () => ({
  selectionAsync: vi.fn().mockResolvedValue(undefined),
  notificationAsync: vi.fn().mockResolvedValue(undefined),
  NotificationFeedbackType: { Success: "success" },
}));

vi.mock("@effect/atom-react", () => ({
  useAtomValue: () => true,
}));

vi.mock("../../state/use-atom-command", () => ({
  useAtomCommand: () => mockAddWorker,
}));

vi.mock("../../state/agySwarm", () => ({
  agySwarmEnvironment: {
    post: { permissionAtom: () => ({}) },
    retry: { permissionAtom: () => ({}) },
    kill: { permissionAtom: () => ({}) },
    add: { permissionAtom: () => ({}) },
    renameSwarm: { permissionAtom: () => ({}) },
    distillLearnings: { permissionAtom: () => ({}) },
  },
  useAgySwarm: () => ({ swarm: activeSwarmSnapshot, loaded: true, error: null }),
}));

vi.mock("../../state/swarmBot", () => ({
  useHasAgyBotsV2Capability: () => true,
  useMobileEnvironmentBots: () => MOCK_BOTS,
}));

vi.mock("./thread-inspector-navigation", () => ({
  useOpenThreadInspector: () => () => false,
}));

vi.mock("./SwarmBeeAvatar", () => ({
  beeFromMap: () => ({}),
  buildMemberBeeMap: () => new Map(),
  SwarmBeeAvatar: () => <span data-testid="bee-avatar" />,
}));

vi.mock("./SwarmcodeBeeIcon", () => ({
  SwarmcodeBeeIcon: () => <span data-testid="bee-icon" />,
}));

vi.mock("../agy/swarm/MobileSwarmDagTab", () => ({
  MobileSwarmDagTab: () => <div data-testid="dag-tab" />,
}));

vi.mock("../agy/swarm/MobileSwarmSummaryWidgets", () => ({
  MobileSwarmBudgetCard: () => null,
  MobileSwarmExecutiveSummaryCard: () => null,
  MobileSwarmProgressCard: () => null,
  MobileSwarmStrategyBadge: () => null,
  MobileSwarmTimelineSection: () => null,
}));

vi.mock("../agy/swarm/MobileSwarmSurgicalControls", () => ({
  MobileSwarmConsolidationSheet: () => null,
  MobileSwarmHeaderControls: () => null,
  MobileSwarmWorkerSurgicalBar: () => null,
}));

vi.mock("../agy/unification/MobileConsolidationModal", () => ({
  MobileConsolidationModal: ({
    visible,
    proposalId,
  }: {
    visible: boolean;
    proposalId?: string | null;
  }) =>
    visible ? <div data-testid="opened-consolidation-modal">{proposalId ?? "auto"}</div> : null,
}));

vi.mock("../../components/ui/AppBar", () => ({
  AppBar: ({
    title,
    actions,
  }: {
    title: string;
    actions?: ReadonlyArray<{ accessibilityLabel: string; onPress: () => void }>;
  }) => (
    <div>
      <span>{title}</span>
      {actions?.map((action) => (
        <button key={action.accessibilityLabel} type="button" onClick={action.onPress}>
          {action.accessibilityLabel}
        </button>
      ))}
    </div>
  ),
}));

vi.mock("../../components/ui/AppSymbol", () => ({
  SymbolView: ({ name }: { name: string }) => <span data-symbol={name} />,
}));

vi.mock("../../components/ui/AppText", () => ({
  AppText: ({ children }: { children?: ReactNode }) => <span>{children}</span>,
  AppTextInput: ({
    value,
    onChangeText,
    placeholder,
  }: {
    value?: string;
    onChangeText?: (value: string) => void;
    placeholder?: string;
  }) => (
    <input
      placeholder={placeholder}
      value={value ?? ""}
      onChange={(event) => onChangeText?.(event.target.value)}
    />
  ),
}));

vi.mock("../../components/ui/Button", () => ({
  Button: ({
    label,
    onPress,
    disabled,
    accessibilityLabel,
  }: {
    label: string;
    onPress: () => void;
    disabled?: boolean;
    accessibilityLabel?: string;
  }) => (
    <button
      type="button"
      disabled={disabled}
      aria-label={accessibilityLabel ?? label}
      onClick={onPress}
    >
      {label}
    </button>
  ),
}));

vi.mock("../../components/ui/Chip", () => ({
  Chip: ({
    label,
    onPress,
    disabled,
  }: {
    label: string;
    onPress?: () => void;
    disabled?: boolean;
  }) => (
    <button type="button" disabled={disabled} onClick={onPress}>
      {label}
    </button>
  ),
}));

vi.mock("../../components/ui/Dialog", () => ({
  alert: vi.fn(),
  confirm: vi.fn(),
  prompt: vi.fn(),
}));

vi.mock("../../components/ui/IconButton", () => ({
  IconButton: ({
    accessibilityLabel,
    onPress,
  }: {
    accessibilityLabel: string;
    onPress: () => void;
  }) => (
    <button type="button" aria-label={accessibilityLabel} onClick={onPress}>
      {accessibilityLabel}
    </button>
  ),
}));

vi.mock("../../components/ui/KeyboardSheetBody", () => ({
  KeyboardSheetBody: ({ children }: { children?: ReactNode }) => <div>{children}</div>,
}));

vi.mock("../../components/ui/ScreenContent", () => ({
  ScreenContent: ({ children }: { children?: ReactNode }) => <div>{children}</div>,
}));

vi.mock("../../components/ui/SegmentedControl", () => ({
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

import {
  AddWorkerForm,
  hasUnmergedSwarmWorktrees,
  shouldShowConsolidateLearnings,
  suggestRecruitMemberName,
  ThreadSwarmSheet,
} from "./ThreadSwarmSheet";

function setInputValue(input: HTMLInputElement, nextValue: string) {
  const descriptor = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value");
  descriptor?.set?.call(input, nextValue);
  input.dispatchEvent(new Event("input", { bubbles: true }));
}

describe("ThreadSwarmSheet unification integration", () => {
  beforeEach(() => {
    activeSwarmSnapshot = SAMPLE_SWARM;
    mockAddWorker.mockReset();
    mockAddWorker.mockResolvedValue({ _tag: "Success", value: { message: "added" } });
  });

  it("recruits a persistent bot with real botId and optional readOnly flag in AddWorkerForm", async () => {
    const onDone = vi.fn();
    const container = document.createElement("div");
    const root = createRoot(container);

    await act(async () => {
      root.render(
        <AddWorkerForm
          target={{ environmentId: ENV, threadId: COORD_THREAD }}
          swarm={SAMPLE_SWARM}
          onDone={onDone}
          onCancel={vi.fn()}
        />,
      );
    });

    const recruitTab = Array.from(container.querySelectorAll("button")).find(
      (btn) => btn.textContent === "Recruit Persistent Bot",
    )!;
    await act(async () => {
      recruitTab.click();
    });

    const betaOption = container.querySelector<HTMLButtonElement>(
      `[data-testid="recruit-bot-option-${BOT_BETA}"]`,
    )!;
    await act(async () => {
      betaOption.click();
    });

    const readOnlyChip = Array.from(container.querySelectorAll("button")).find(
      (btn) => btn.textContent === "Read-only",
    )!;
    await act(async () => {
      readOnlyChip.click();
    });

    const briefInput = container.querySelector<HTMLInputElement>(
      'input[placeholder="What this worker owns and what done looks like"]',
    )!;
    await act(async () => {
      setInputValue(briefInput, "Verify mobile deep links without editing files");
    });

    const submitBtn = Array.from(container.querySelectorAll("button")).find(
      (btn) => btn.textContent === "Recruit bot",
    )!;
    await act(async () => {
      submitBtn.click();
    });

    expect(mockAddWorker).toHaveBeenCalledWith({
      environmentId: ENV,
      input: expect.objectContaining({
        threadId: COORD_THREAD,
        name: "beta-qa",
        botId: BOT_BETA,
        readOnly: true,
        workspace: "inherit",
        brief: "Verify mobile deep links without editing files",
      }),
    });
    expect(onDone).toHaveBeenCalledOnce();

    await act(async () => {
      root.unmount();
    });
  });

  it("shows Consolidate Learnings in Overview and Bot identity + Read-only badges in Members", async () => {
    expect(suggestRecruitMemberName("alpha", new Set(["alpha"]))).toBe("alpha-2");
    expect(shouldShowConsolidateLearnings(SAMPLE_SWARM)).toBe(true);

    const container = document.createElement("div");
    const root = createRoot(container);
    await act(async () => {
      root.render(
        <ThreadSwarmSheet
          route={{
            params: { environmentId: ENV, threadId: COORD_THREAD },
          }}
        />,
      );
    });

    // Overview shows Consolidate Learnings banner and opens modal on tap
    expect(
      container.querySelector('[data-testid="mobile-swarm-consolidate-learnings-banner"]'),
    ).toBeTruthy();
    const consolidateBtn = container.querySelector<HTMLButtonElement>(
      'button[aria-label="Consolidate Learnings"]',
    )!;
    await act(async () => {
      consolidateBtn.click();
    });
    expect(container.querySelector('[data-testid="opened-consolidation-modal"]')).toBeTruthy();

    // Switch to Members tab -> verify Bot identity and Read-only badges
    const membersTab = Array.from(container.querySelectorAll("button")).find((btn) =>
      btn.textContent?.startsWith("Members"),
    )!;
    await act(async () => {
      membersTab.click();
    });

    const botBadge = container.querySelector('[data-testid="member-bot-badge-alpha"]');
    expect(botBadge?.textContent).toContain("Alpha (@alpha)");
    expect(container.textContent).toContain("Read-only");

    await act(async () => {
      root.unmount();
    });
  });

  it("enforces reserved member-name parity and collision-safe suffix fallback", () => {
    expect(suggestRecruitMemberName("coordinator", new Set())).toBe("bot-coordinator");
    expect(suggestRecruitMemberName("all", new Set())).toBe("bot-all");
    expect(suggestRecruitMemberName("user", new Set())).toBe("bot-user");
    expect(suggestRecruitMemberName("coordinator-qa", new Set())).toBe("bot-coordinator-qa");

    const taken = new Set<string>(["alpha"]);
    for (let suffix = 2; suffix <= 105; suffix += 1) {
      taken.add(`alpha-${suffix}`);
    }
    const candidate = suggestRecruitMemberName("alpha", taken);
    expect(taken.has(candidate)).toBe(false);
    expect(candidate.length).toBeLessThanOrEqual(24);
  });

  it("gates worktree consolidation banner on unmerged/dirty worktrees and prefers pendingConsolidationId", async () => {
    activeSwarmSnapshot = {
      ...SAMPLE_SWARM,
      pendingConsolidationId: "prop-pending-1",
      latestConsolidationId: "prop-latest-0",
    };
    expect(hasUnmergedSwarmWorktrees(activeSwarmSnapshot)).toBe(false);

    const container = document.createElement("div");
    const root = createRoot(container);
    await act(async () => {
      root.render(
        <ThreadSwarmSheet
          route={{
            params: { environmentId: ENV, threadId: COORD_THREAD },
          }}
        />,
      );
    });

    // Learning pendingConsolidationId must NOT trigger the git worktree consolidation banner.
    expect(container.textContent).not.toContain("Worktrees ready to consolidate");

    // Opening Consolidate Learnings prefers pendingConsolidationId over latestConsolidationId.
    const consolidateBtn = container.querySelector<HTMLButtonElement>(
      'button[aria-label="Consolidate Learnings"]',
    )!;
    await act(async () => {
      consolidateBtn.click();
    });
    expect(container.querySelector('[data-testid="opened-consolidation-modal"]')?.textContent).toBe(
      "prop-pending-1",
    );

    // With an actual unmerged worktree worker, the worktree banner is shown.
    activeSwarmSnapshot = {
      ...SAMPLE_SWARM,
      members: [
        ...SAMPLE_SWARM.members,
        {
          name: "builder",
          threadId: ThreadId.make("thread-worker-wt"),
          role: "worker",
          addedBy: "coordinator",
          instanceId: "claude",
          model: "sonnet-4-6",
          workspace: "worktree",
          branch: "swarm/builder",
          worktreeUnmergedCommits: 2,
          channels: ["main"],
          brief: "Build feature",
          createdAt: "2026-12-07T09:02:00.000Z",
          killedAt: null,
          lastReadSeq: 0,
          lastPostSeq: null,
          state: "waiting",
          activity: null,
        },
      ],
    };
    expect(hasUnmergedSwarmWorktrees(activeSwarmSnapshot)).toBe(true);

    await act(async () => {
      root.render(
        <ThreadSwarmSheet
          route={{
            params: { environmentId: ENV, threadId: COORD_THREAD },
          }}
        />,
      );
    });
    expect(container.textContent).toContain("Worktrees ready to consolidate");

    await act(async () => {
      root.unmount();
    });
  });
});
