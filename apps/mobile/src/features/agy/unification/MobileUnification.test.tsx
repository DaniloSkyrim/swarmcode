import {
  BotId,
  EnvironmentId,
  ThreadId,
  type AgyBotEscalateToSwarmResult,
  type AgySwarmApplyLearningsResult,
  type AgySwarmConsolidationProposal,
  type AgySwarmDistillLearningsResult,
  type BotSummary,
} from "@t3tools/contracts";
import type { ScopedNeedsYouItem } from "@t3tools/client-runtime/agy/selectors";
import type { ReactNode } from "react";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { beforeEach, describe, expect, it, vi } from "vite-plus/test";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const ENV = EnvironmentId.make("env-unify-1");
const BOT_ALPHA = BotId.make("bot-alpha");
const BOT_BETA = BotId.make("bot-beta");
const SOURCE_THREAD = ThreadId.make("thread-bot-alpha-main");
const COORD_THREAD = ThreadId.make("thread-swarm-coord-1");

const mockEscalateToSwarm = vi.fn();
const mockDistillLearnings = vi.fn();
const mockApplyLearnings = vi.fn();
const mockResolveNeedsYou = vi.fn();

const MOCK_BOTS: BotSummary[] = [
  {
    id: BOT_ALPHA,
    name: "Alpha",
    handle: "alpha",
    title: "Release Lead",
    description: "Ships mobile releases",
    avatar: { kind: "monogram", value: "AL", color: "#f59e0b" },
    mainThreadId: SOURCE_THREAD,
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
    name: "Beta",
    handle: "beta-qa",
    title: "QA Auditor",
    description: "Verifies regressions",
    avatar: { kind: "monogram", value: "BT", color: "#3b82f6" },
    mainThreadId: ThreadId.make("thread-bot-beta-main"),
    defaultRuntimeMode: "approval-required",
    preferredModelSelection: null,
    assignedProjectIds: [],
    connectedAppIds: [],
    createdAt: "2026-12-07T08:00:00.000Z",
    updatedAt: "2026-12-07T08:00:00.000Z",
    archivedAt: null,
  } as unknown as BotSummary,
];

const SAMPLE_PROPOSAL: AgySwarmConsolidationProposal = {
  id: "cons-1",
  swarmId: "swarm-1",
  swarmTitle: "Checkout Fix Swarm",
  status: "pending",
  generatedAt: "2026-12-07T10:00:00.000Z",
  targets: [
    {
      botId: BOT_ALPHA,
      botName: "Alpha",
      proposedMemories: [
        {
          tempId: "mem-1",
          category: "learned_fact",
          title: "Retry idempotency key",
          content: "Always send Idempotency-Key on Stripe retries.",
          pinned: false,
          tags: ["payments"],
          selected: true,
        },
      ],
      proposedPlaybooks: [
        {
          tempId: "pb-1",
          slug: "checkout-triage",
          title: "Checkout Triage",
          description: "Standard checkout triage flow",
          content: "1. Check webhook logs\n2. Verify idempotency key",
          selected: true,
        },
      ],
      artifactPaths: ["docs/postmortem-checkout.md"],
    },
  ],
};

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

vi.mock("expo-haptics", () => ({
  selectionAsync: vi.fn().mockResolvedValue(undefined),
  notificationAsync: vi.fn().mockResolvedValue(undefined),
  NotificationFeedbackType: { Success: "success" },
}));

vi.mock("../../../components/ui/AppActivityIndicator", () => ({
  AppActivityIndicator: () => <span data-testid="spinner" />,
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
    <div data-testid="app-bar">
      <span>{title}</span>
      {subtitle ? <span>{subtitle}</span> : null}
      {onClose ? (
        <button type="button" onClick={onClose}>
          Close
        </button>
      ) : null}
    </div>
  ),
}));

vi.mock("../../../components/ui/AppSymbol", () => ({
  SymbolView: ({ name }: { name: string }) => <span data-symbol={name} />,
}));

vi.mock("../../../components/ui/AppText", () => ({
  AppText: ({ children }: { children?: ReactNode }) => <span>{children}</span>,
  AppTextInput: ({
    value,
    onChangeText,
    placeholder,
    accessibilityLabel,
    testID,
    editable = true,
  }: {
    value?: string;
    onChangeText?: (value: string) => void;
    placeholder?: string;
    accessibilityLabel?: string;
    testID?: string;
    editable?: boolean;
  }) => (
    <input
      data-testid={testID}
      aria-label={accessibilityLabel}
      placeholder={placeholder}
      disabled={!editable}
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

vi.mock("../../../components/ui/Chip", () => ({
  Chip: ({
    label,
    onPress,
    disabled,
    selected,
    accessibilityLabel,
  }: {
    label: string;
    onPress?: () => void;
    disabled?: boolean;
    selected?: boolean;
    accessibilityLabel?: string;
  }) => (
    <button
      type="button"
      data-selected={selected ? "true" : "false"}
      disabled={disabled}
      aria-label={accessibilityLabel ?? label}
      onClick={onPress}
    >
      {label}
    </button>
  ),
}));

vi.mock("../../../components/ui/Dialog", () => ({
  alert: vi.fn(),
  confirm: vi.fn(),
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
    selected,
    onSelect,
  }: {
    options: ReadonlyArray<{ value: string; label: string }>;
    selected: string;
    onSelect: (value: string) => void;
  }) => (
    <div>
      {options.map((option) => (
        <button
          key={option.value}
          type="button"
          data-selected={option.value === selected ? "true" : "false"}
          onClick={() => onSelect(option.value)}
        >
          {option.label}
        </button>
      ))}
    </div>
  ),
}));

vi.mock("../../../components/RelativeTime", () => ({
  RelativeTime: ({ timestamp }: { timestamp: string }) => <span>{timestamp}</span>,
}));

vi.mock("../../../state/swarmBot", () => ({
  useMobileEnvironmentBots: () => MOCK_BOTS,
  useMobileEscalateToSwarm: () => ({
    escalateToSwarm: mockEscalateToSwarm,
    canEscalate: true,
  }),
}));

vi.mock("../../../state/agySwarm", () => ({
  useMobileSwarmDistillLearnings: () => ({
    distillLearnings: mockDistillLearnings,
    canDistill: true,
  }),
  useMobileSwarmApplyLearnings: () => ({
    applyLearnings: mockApplyLearnings,
    canApply: true,
  }),
}));

vi.mock("../../../state/agyNeedsYou", () => ({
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
  useMobileSnoozeNeedsYou: () => ({ snooze: vi.fn(), canSnooze: true }),
  useMobileUnsnoozeNeedsYou: () => ({ unsnooze: vi.fn(), canUnsnooze: true }),
  useMobileDismissNeedsYou: () => ({ dismiss: vi.fn(), canDismiss: true }),
  useMobileReopenNeedsYou: () => ({ reopen: vi.fn(), canReopen: true }),
}));

vi.mock("../../swarm-bot/swarm-bot-palette", () => ({
  useSwarmBotPalette: () => ({
    ground: "#fff",
    cell: "#f8f8f8",
    wax: "#ddd",
    ink: "#111",
    inkMuted: "#666",
    nectar: "#f00",
    honeyInk: "#b80",
    wing: "#07f",
  }),
}));

import { AgyNeedsYouCard } from "../needs-you/AgyNeedsYouCard";
import { MobileConsolidationModal } from "./MobileConsolidationModal";
import { MobileEscalateToSwarmModal } from "./MobileEscalateToSwarmModal";

function setInputValue(input: HTMLInputElement, nextValue: string) {
  const descriptor = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value");
  descriptor?.set?.call(input, nextValue);
  input.dispatchEvent(new Event("input", { bubbles: true }));
}

describe("Mobile Bots x Swarm Unification", () => {
  beforeEach(() => {
    mockEscalateToSwarm.mockReset();
    mockDistillLearnings.mockReset();
    mockApplyLearnings.mockReset();
    mockResolveNeedsYou.mockReset();
  });

  it("escalates a bot chat to a swarm with strategy, context handoff, and recruited bots", async () => {
    const escalateResult: AgyBotEscalateToSwarmResult = {
      swarmId: "swarm-new-1",
      coordinatorThreadId: COORD_THREAD,
      title: "Fix Mobile Checkout",
      strategy: "staged_pipeline",
      kind: "teamwork",
      recruitedMembers: ["beta-qa"],
      inheritedMemoryCount: 3,
      inheritedMessageCount: 25,
    };
    mockEscalateToSwarm.mockResolvedValue(escalateResult);
    const onEscalated = vi.fn();
    const onClose = vi.fn();

    const container = document.createElement("div");
    const root = createRoot(container);
    await act(async () => {
      root.render(
        <MobileEscalateToSwarmModal
          visible
          environmentId={ENV}
          botId={BOT_ALPHA}
          botName="Alpha"
          sourceThreadId={SOURCE_THREAD}
          onClose={onClose}
          onEscalated={onEscalated}
        />,
      );
    });

    const titleInput = container.querySelector<HTMLInputElement>(
      '[data-testid="escalate-title-input"]',
    )!;
    const goalInput = container.querySelector<HTMLInputElement>(
      '[data-testid="escalate-goal-input"]',
    )!;
    await act(async () => {
      setInputValue(titleInput, "Fix Mobile Checkout");
      setInputValue(goalInput, "Resolve flaky payment retry and add regression coverage");
    });

    const stagedPipelineBtn = container.querySelector<HTMLButtonElement>(
      '[data-testid="escalate-strategy-staged_pipeline"]',
    )!;
    await act(async () => {
      stagedPipelineBtn.click();
    });

    const recent25Btn = Array.from(container.querySelectorAll("button")).find(
      (btn) => btn.textContent === "25",
    )!;
    const recruitBetaBtn = Array.from(container.querySelectorAll("button")).find((btn) =>
      btn.textContent?.includes("Beta (@beta-qa)"),
    )!;
    await act(async () => {
      recent25Btn.click();
      recruitBetaBtn.click();
    });

    const submitBtn = container.querySelector<HTMLButtonElement>(
      'button[aria-label="Confirm escalate to swarm"]',
    )!;
    await act(async () => {
      submitBtn.click();
    });

    expect(mockEscalateToSwarm).toHaveBeenCalledWith(
      expect.objectContaining({
        botId: BOT_ALPHA,
        sourceThreadId: SOURCE_THREAD,
        title: "Fix Mobile Checkout",
        goal: "Resolve flaky payment retry and add regression coverage",
        strategy: "staged_pipeline",
        kind: "teamwork",
        inheritMemory: true,
        inheritRecentMessages: 25,
        recruitBotIds: [BOT_BETA],
      }),
    );
    expect(onEscalated).toHaveBeenCalledWith(escalateResult);

    await act(async () => {
      root.unmount();
    });
  });

  it("distills, edits, re-distills, applies, and dismisses learnings in MobileConsolidationModal", async () => {
    const distillRes: AgySwarmDistillLearningsResult = {
      proposal: SAMPLE_PROPOSAL,
      needsYouItemId: null,
      reused: false,
    };
    const appliedRes: AgySwarmApplyLearningsResult = {
      proposal: { ...SAMPLE_PROPOSAL, status: "applied" },
      appliedMemoriesCount: 1,
      appliedPlaybooksCount: 1,
      updatedBotIds: [BOT_ALPHA],
    };
    mockDistillLearnings.mockResolvedValue(distillRes);
    mockApplyLearnings.mockResolvedValue(appliedRes);

    const onApplied = vi.fn();
    const onDismissed = vi.fn();
    const onClose = vi.fn();

    const container = document.createElement("div");
    const root = createRoot(container);
    await act(async () => {
      root.render(
        <MobileConsolidationModal
          visible
          environmentId={ENV}
          threadId={COORD_THREAD}
          swarmTitle="Checkout Fix Swarm"
          proposalId="cons-1"
          onClose={onClose}
          onApplied={onApplied}
          onDismissed={onDismissed}
        />,
      );
    });

    expect(mockDistillLearnings).toHaveBeenCalledWith({
      threadId: COORD_THREAD,
      proposalId: "cons-1",
    });
    expect(container.textContent).toContain("docs/postmortem-checkout.md");

    // Re-distill with forceRegenerate
    const redistillBtn = container.querySelector<HTMLButtonElement>(
      'button[aria-label="Re-distill learnings"]',
    )!;
    await act(async () => {
      redistillBtn.click();
    });
    expect(mockDistillLearnings).toHaveBeenLastCalledWith({
      threadId: COORD_THREAD,
      forceRegenerate: true,
    });

    // Edit memory title and apply selected
    const memTitle = container.querySelector<HTMLInputElement>(
      '[data-testid="memory-title-mem-1"]',
    )!;
    await act(async () => {
      setInputValue(memTitle, "Updated Stripe idempotency rule");
    });

    const applyBtn = container.querySelector<HTMLButtonElement>(
      'button[aria-label="Apply selected learnings"]',
    )!;
    await act(async () => {
      applyBtn.click();
    });

    expect(mockApplyLearnings).toHaveBeenCalledWith(
      expect.objectContaining({
        threadId: COORD_THREAD,
        proposalId: "cons-1",
        targets: [
          expect.objectContaining({
            botId: BOT_ALPHA,
            memories: [
              expect.objectContaining({
                tempId: "mem-1",
                title: "Updated Stripe idempotency rule",
                selected: true,
              }),
            ],
          }),
        ],
      }),
    );
    expect(onApplied).toHaveBeenCalledWith(appliedRes);

    // Dismiss path
    const dismissedRes: AgySwarmApplyLearningsResult = {
      proposal: { ...SAMPLE_PROPOSAL, status: "dismissed" },
      appliedMemoriesCount: 0,
      appliedPlaybooksCount: 0,
      updatedBotIds: [],
    };
    mockApplyLearnings.mockResolvedValueOnce(dismissedRes);
    const dismissBtn = container.querySelector<HTMLButtonElement>(
      'button[aria-label="Dismiss learnings proposal"]',
    )!;
    await act(async () => {
      dismissBtn.click();
    });
    expect(mockApplyLearnings).toHaveBeenLastCalledWith({
      threadId: COORD_THREAD,
      proposalId: "cons-1",
      dismiss: true,
    });
    expect(onDismissed).toHaveBeenCalledWith(dismissedRes);

    await act(async () => {
      root.unmount();
    });
  });

  it("shows Review & Apply alongside 1-click Apply All on deliverable_review Needs You cards with consolidationId", async () => {
    const onOpenConsolidation = vi.fn();
    mockResolveNeedsYou.mockResolvedValue({ ok: true });
    const deliverableItem: ScopedNeedsYouItem = {
      environmentId: ENV,
      id: "ny-deliv-1",
      kind: "deliverable_review",
      source: "swarm",
      priority: "normal",
      status: "open",
      botId: BOT_ALPHA,
      swarmId: "swarm-1",
      memberName: null,
      threadId: COORD_THREAD,
      providerSessionId: null,
      requestId: null,
      title: "Checkout Fix Swarm learnings ready",
      summary: "2 learnings ready to save to Alpha.",
      detail: null,
      authHandoff: null,
      questionOptions: [],
      deliverableRef: {
        consolidationId: "cons-1",
        artifactPaths: ["docs/postmortem-checkout.md"],
      },
      quickActions: [],
      createdAt: "2026-12-07T10:00:00.000Z",
      updatedAt: "2026-12-07T10:00:00.000Z",
      snoozedUntil: null,
    };

    const container = document.createElement("div");
    const root = createRoot(container);
    await act(async () => {
      root.render(
        <AgyNeedsYouCard
          item={deliverableItem}
          onOpenAuthHandoff={vi.fn()}
          onOpenConsolidation={onOpenConsolidation}
        />,
      );
    });

    const buttons = Array.from(container.querySelectorAll("button"));
    const reviewBtn = buttons.find((btn) => btn.textContent === "Review & Apply");
    const applyAllBtn = buttons.find((btn) => btn.textContent === "Apply All");
    expect(reviewBtn).toBeTruthy();
    expect(applyAllBtn).toBeTruthy();

    await act(async () => {
      reviewBtn!.click();
    });
    expect(onOpenConsolidation).toHaveBeenCalledWith(deliverableItem);

    await act(async () => {
      applyAllBtn!.click();
    });
    expect(mockResolveNeedsYou).toHaveBeenCalledWith(
      ENV,
      expect.objectContaining({ itemId: "ny-deliv-1", actionType: "apply_learnings" }),
    );

    await act(async () => {
      root.unmount();
    });
  });
});
