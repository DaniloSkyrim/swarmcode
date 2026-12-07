import { BotId, EnvironmentId, PreviewTabId, ThreadId } from "@t3tools/contracts";
import type { ScopedNeedsYouItem } from "@t3tools/client-runtime/agy/selectors";
import type { ReactNode } from "react";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { beforeEach, describe, expect, it, vi } from "vite-plus/test";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const mockResolve = vi.fn();
const mockSnooze = vi.fn();
const mockUnsnooze = vi.fn();
const mockDismiss = vi.fn();
const mockReopen = vi.fn();

const ENV = EnvironmentId.make("env-1");
const BOT = BotId.make("bot-1");
const THREAD = ThreadId.make("thread-1");

const SAMPLE_ITEMS: ScopedNeedsYouItem[] = [
  {
    environmentId: ENV,
    id: "ny-question",
    kind: "question",
    source: "bot",
    priority: "high",
    status: "open",
    botId: BOT,
    swarmId: null,
    memberName: "builder",
    threadId: THREAD,
    providerSessionId: null,
    requestId: "req-q1",
    questionId: "q-deploy-target",
    title: "Choose deployment target",
    summary: "Should we deploy to staging or prod?",
    detail: null,
    authHandoff: null,
    questionOptions: [
      { id: "staging", label: "Staging" },
      { id: "prod", label: "Production" },
    ],
    deliverableRef: null,
    quickActions: [],
    createdAt: "2026-12-07T08:01:00.000Z",
    updatedAt: "2026-12-07T08:01:00.000Z",
    snoozedUntil: null,
  },
  {
    environmentId: ENV,
    id: "ny-auth",
    kind: "auth_handoff",
    source: "bot",
    priority: "critical",
    status: "open",
    botId: BOT,
    swarmId: null,
    memberName: null,
    threadId: THREAD,
    providerSessionId: null,
    requestId: null,
    title: "Solve Cloudflare CAPTCHA",
    summary: "Browser blocked by CAPTCHA challenge.",
    detail: null,
    authHandoff: {
      handoffId: "handoff-captcha",
      reason: "captcha",
      url: "https://example.com/login",
      previewTabId: PreviewTabId.make("tab-captcha"),
      browserProfileId: null,
      instructions: "Complete the CAPTCHA and tap Resume.",
    },
    questionOptions: [],
    deliverableRef: null,
    quickActions: [],
    createdAt: "2026-12-07T08:00:00.000Z",
    updatedAt: "2026-12-07T08:00:00.000Z",
    snoozedUntil: null,
  },
  {
    environmentId: ENV,
    id: "ny-failure",
    kind: "failure_alert",
    source: "swarm",
    priority: "normal",
    status: "open",
    botId: BOT,
    swarmId: "swarm-1",
    memberName: "qa-worker",
    threadId: THREAD,
    providerSessionId: null,
    requestId: null,
    title: "Token budget exceeded",
    summary: "Run hit 100k token limit.",
    detail: "Exceeded configured per-run token budget.",
    authHandoff: null,
    questionOptions: [],
    deliverableRef: null,
    quickActions: [],
    createdAt: "2026-12-07T07:59:00.000Z",
    updatedAt: "2026-12-07T07:59:00.000Z",
    snoozedUntil: null,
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
vi.mock("@react-navigation/native", () => ({
  useNavigation: () => ({ goBack: vi.fn() }),
}));
vi.mock("../../../components/RelativeTime", () => ({ RelativeTime: () => <span>now</span> }));
vi.mock("../../../components/ui/AppBar", () => ({
  AppBar: ({ title, subtitle }: { title: string; subtitle?: string }) => (
    <div>
      <span>{title}</span>
      <span>{subtitle}</span>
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
    onChangeText?: (value: string) => void;
    accessibilityLabel?: string;
  }) => (
    <input
      aria-label={accessibilityLabel}
      value={value ?? ""}
      onChange={(event) => onChangeText?.(event.target.value)}
    />
  ),
}));
vi.mock("../../../components/ui/EmptyState", () => ({ EmptyState: () => null }));
vi.mock("../../../components/ui/ScreenContent", () => ({
  ScreenContent: ({ children }: { children?: ReactNode }) => <div>{children}</div>,
}));
vi.mock("../../../native/NativeScrollViewMarker", () => ({
  NativeScrollView: ({ children }: { children?: ReactNode }) => <div>{children}</div>,
}));
vi.mock("../../browser/PreviewStreamWebView", () => ({
  PreviewStreamWebView: ({ tabId, interactive }: { tabId: string; interactive?: boolean }) => (
    <div
      data-testid="preview-stream-webview"
      data-tab={tabId}
      data-interactive={String(interactive)}
    />
  ),
}));
vi.mock("../../threads/useOpenLinkedThread", () => ({ useOpenLinkedThread: () => vi.fn() }));
vi.mock("../unification/MobileConsolidationModal", () => ({
  MobileConsolidationModal: ({
    visible,
    proposalId,
  }: {
    visible: boolean;
    proposalId?: string | null;
  }) => (visible ? <div data-testid="mobile-consolidation-modal">{proposalId ?? ""}</div> : null),
}));
vi.mock("../../../state/swarmBot", () => ({
  useSwarmBotEnvironments: () => ({
    isReady: true,
    connected: [],
    withBots: [{ environmentId: ENV, label: "Mac Studio" }],
    withBotsV2: [{ environmentId: ENV, label: "Mac Studio" }],
  }),
}));
vi.mock("../../../state/agyNeedsYou", () => ({
  useMobileNeedsYouAcross: () => ({
    items: SAMPLE_ITEMS,
    openCount: 3,
    criticalCount: 1,
    hasV2Environments: true,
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
  useMobileResolveNeedsYou: () => ({ resolve: mockResolve, canResolve: true }),
  useMobileSnoozeNeedsYou: () => ({ snooze: mockSnooze, canSnooze: true }),
  useMobileUnsnoozeNeedsYou: () => ({ unsnooze: mockUnsnooze, canUnsnooze: true }),
  useMobileDismissNeedsYou: () => ({ dismiss: mockDismiss, canDismiss: true }),
  useMobileReopenNeedsYou: () => ({ reopen: mockReopen, canReopen: true }),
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

import { Linking } from "react-native";

import { AgyAuthHandoffModal } from "./AgyAuthHandoffModal";
import { AgyNeedsYouInboxScreen } from "./AgyNeedsYouInboxScreen";

describe("AgyNeedsYouInboxScreen", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockResolve.mockResolvedValue({ resolved: true });
    mockSnooze.mockResolvedValue({ item: {} });
  });

  it("renders filter tabs, answers structured questions, extends budget, and handles Auth Handoff cancel", async () => {
    const container = document.createElement("div");
    const root = createRoot(container);

    await act(async () => {
      root.render(<AgyNeedsYouInboxScreen onClose={vi.fn()} />);
    });

    // Critical auth item should be rendered first
    const cards = Array.from(container.querySelectorAll('[data-testid^="needs-you-card-"]'));
    expect(cards.map((node) => node.getAttribute("data-testid"))).toEqual([
      "needs-you-card-ny-auth",
      "needs-you-card-ny-question",
      "needs-you-card-ny-failure",
    ]);

    // Filter to Questions tab and click structured option "Staging"
    const questionsTab = Array.from(container.querySelectorAll("button")).find((btn) =>
      btn.textContent?.startsWith("Questions"),
    );
    await act(async () => {
      questionsTab!.click();
    });
    const stagingButton = Array.from(container.querySelectorAll("button")).find(
      (btn) => btn.textContent === "Staging",
    );
    await act(async () => {
      stagingButton!.click();
    });
    expect(mockResolve).toHaveBeenCalledWith(ENV, {
      itemId: "ny-question",
      actionType: "answer",
      answers: { "q-deploy-target": "staging" },
      feedback: "Staging",
    });

    // Filter to Failures tab and click Extend budget
    const failuresTab = Array.from(container.querySelectorAll("button")).find((btn) =>
      btn.textContent?.startsWith("Failures"),
    );
    await act(async () => {
      failuresTab!.click();
    });
    const extendButton = Array.from(container.querySelectorAll("button")).find(
      (btn) => btn.textContent === "Extend budget",
    );
    await act(async () => {
      extendButton!.click();
    });
    expect(mockResolve).toHaveBeenCalledWith(ENV, {
      itemId: "ny-failure",
      actionType: "extend_budget_resume",
      budgetExtension: {
        addTokensPerRun: 50_000,
        addTurnsPerRun: 10,
        addDurationSec: 300,
      },
    });

    // Filter to Auth tab, launch modal, verify interactive PreviewStreamWebView, and Cancel handoff
    const authTab = Array.from(container.querySelectorAll("button")).find((btn) =>
      btn.textContent?.startsWith("Auth"),
    );
    await act(async () => {
      authTab!.click();
    });
    const browserButton = Array.from(container.querySelectorAll("button")).find(
      (btn) => btn.textContent === "Open browser takeover",
    );
    await act(async () => {
      browserButton!.click();
    });
    const stream = container.querySelector('[data-testid="preview-stream-webview"]');
    expect(stream?.getAttribute("data-tab")).toBe("tab-captcha");
    expect(stream?.getAttribute("data-interactive")).toBe("true");

    const cancelButton = Array.from(container.querySelectorAll("button")).find(
      (btn) => btn.textContent === "Cancel",
    );
    await act(async () => {
      cancelButton!.click();
    });
    expect(mockResolve).toHaveBeenCalledWith(
      ENV,
      { itemId: "ny-auth", actionType: "cancel_handoff" },
      expect.any(String),
    );

    await act(async () => {
      root.unmount();
    });
  });

  it("AgyAuthHandoffModal suppresses unsafe javascript: URLs and opens safe https: URLs", async () => {
    const container = document.createElement("div");
    const root = createRoot(container);

    const unsafeAuthItem: ScopedNeedsYouItem = {
      ...SAMPLE_ITEMS[1]!,
      id: "ny-auth-unsafe",
      authHandoff: {
        ...SAMPLE_ITEMS[1]!.authHandoff!,
        previewTabId: null,
        url: "javascript:alert(1)",
      },
    };

    await act(async () => {
      root.render(<AgyAuthHandoffModal visible item={unsafeAuthItem} onClose={vi.fn()} />);
    });
    const unsafeOpenLink = Array.from(container.querySelectorAll("button")).find(
      (btn) => btn.textContent === "Open link",
    );
    expect(unsafeOpenLink).toBeUndefined();
    expect(Linking.openURL).not.toHaveBeenCalled();

    const safeAuthItem: ScopedNeedsYouItem = {
      ...unsafeAuthItem,
      id: "ny-auth-safe",
      authHandoff: {
        ...unsafeAuthItem.authHandoff!,
        url: "https://example.com/auth",
      },
    };
    await act(async () => {
      root.render(<AgyAuthHandoffModal visible item={safeAuthItem} onClose={vi.fn()} />);
    });
    const safeOpenLink = Array.from(container.querySelectorAll("button")).find(
      (btn) => btn.textContent === "Open link",
    );
    expect(safeOpenLink).toBeDefined();
    await act(async () => {
      safeOpenLink!.click();
    });
    expect(Linking.openURL).toHaveBeenCalledWith("https://example.com/auth");

    await act(async () => {
      root.unmount();
    });
  });
});
