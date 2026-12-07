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
const mockOpenThread = vi.fn();

const ENV = EnvironmentId.make("env-1");
const BOT = BotId.make("bot-1");
const THREAD = ThreadId.make("thread-1");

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
vi.mock("react-native-reanimated", () => ({
  default: {
    View: ({ children }: { children?: ReactNode }) => <div>{children}</div>,
  },
  Easing: { bezier: () => ({}) },
  FadeIn: { duration: () => ({ easing: () => ({}) }) },
  FadeInDown: { duration: () => ({ easing: () => ({ delay: () => ({}) }) }) },
  FadeOutUp: { duration: () => ({ easing: () => ({}) }) },
  LinearTransition: { duration: () => ({ easing: () => ({}) }) },
}));
vi.mock("expo-haptics", () => ({ selectionAsync: vi.fn() }));
vi.mock("react-native-safe-area-context", () => ({
  useSafeAreaInsets: () => ({ top: 0, right: 0, bottom: 0, left: 0 }),
}));
vi.mock("@react-navigation/native", () => ({
  useNavigation: () => ({ navigate: vi.fn(), goBack: vi.fn() }),
}));
vi.mock("../../components/RelativeTime", () => ({
  RelativeTime: () => <span>just now</span>,
}));
vi.mock("../../components/ui/AppBar", () => ({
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
vi.mock("../../components/ui/AppSymbol", () => ({
  SymbolView: () => <span />,
}));
vi.mock("../../components/ui/AppText", () => ({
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
vi.mock("../../components/ui/ScreenContent", () => ({
  ScreenContent: ({ children }: { children?: ReactNode }) => <div>{children}</div>,
}));
vi.mock("../browser/PreviewStreamWebView", () => ({
  PreviewStreamWebView: ({ tabId }: { tabId: string }) => (
    <div data-testid="preview-stream-webview" data-tab-id={tabId} />
  ),
}));
vi.mock("../../state/agyNeedsYou", () => ({
  useMobileNeedsYouAcross: () => ({
    items: [],
    openCount: 0,
    criticalCount: 0,
    hasV2Environments: false,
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
vi.mock("../agy/needs-you/AgyNeedsYouInboxScreen", () => ({
  AgyNeedsYouInboxScreen: () => <div data-testid="inbox-screen" />,
}));
vi.mock("../agy/spaces/AgySpacesScreen", () => ({
  AgySpacesScreen: () => <div data-testid="spaces-screen" />,
}));
vi.mock("./BotCell", () => ({ BotCell: () => <span /> }));
vi.mock("./SwarmBotButton", () => ({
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
vi.mock("./swarm-bot-palette", () => ({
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

import { WaitingForYou } from "./WaitingForYou";

function makeItem(overrides: Partial<ScopedNeedsYouItem> & { id: string }): ScopedNeedsYouItem {
  return {
    environmentId: ENV,
    kind: "approval",
    source: "bot",
    priority: "high",
    status: "open",
    botId: BOT,
    swarmId: null,
    memberName: null,
    threadId: THREAD,
    providerSessionId: null,
    requestId: "req-1",
    title: "Approve release tag",
    summary: "Push v2.3.0 tag to origin.",
    detail: null,
    authHandoff: null,
    questionOptions: [],
    deliverableRef: null,
    quickActions: [],
    createdAt: "2026-12-07T08:00:00.000Z",
    updatedAt: "2026-12-07T08:00:00.000Z",
    snoozedUntil: null,
    ...overrides,
  };
}

describe("WaitingForYou (M3 1-click Needs You Deck & Legacy Fallback)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockResolve.mockResolvedValue({ resolved: true });
    mockSnooze.mockResolvedValue({ item: {} });
    mockUnsnooze.mockResolvedValue({ item: {} });
    mockDismiss.mockResolvedValue({ item: {} });
    mockReopen.mockResolvedValue({ item: {} });
  });

  it("supports 1-click approve, snooze, unsnooze, reopen, and auth handoff modal inline", async () => {
    const items: ScopedNeedsYouItem[] = [
      makeItem({
        id: "auth-1",
        kind: "auth_handoff",
        priority: "critical",
        title: "Sign in to GitHub",
        summary: "2FA prompt requires your touch.",
        authHandoff: {
          handoffId: "hf-1",
          reason: "2fa",
          url: "https://github.com/sessions/two-factor",
          previewTabId: PreviewTabId.make("tab-99"),
          browserProfileId: null,
          instructions: "Enter your authenticator code, then tap resume.",
        },
      }),
      makeItem({ id: "approval-1", kind: "approval", title: "Approve deploy" }),
      makeItem({ id: "snoozed-1", status: "snoozed", title: "Snoozed review" }),
      makeItem({ id: "history-1", status: "dismissed", title: "Dismissed alert" }),
    ];

    const onOpenInbox = vi.fn();
    const container = document.createElement("div");
    const root = createRoot(container);

    await act(async () => {
      root.render(
        <WaitingForYou
          requests={[]}
          onOpen={mockOpenThread}
          needsYouItems={items}
          hasV2Environments
          onOpenInbox={onOpenInbox}
        />,
      );
    });

    // 1-click Approve on approval card
    const approveButton = Array.from(container.querySelectorAll("button")).find(
      (btn) => btn.textContent === "Approve",
    );
    expect(approveButton).toBeTruthy();
    await act(async () => {
      approveButton!.click();
    });
    expect(mockResolve).toHaveBeenCalledWith(ENV, {
      itemId: "approval-1",
      actionType: "approve",
      decision: "accept",
    });

    // Open Auth Handoff Modal -> verifies PreviewStreamWebView & 1-click I'm Done — Resume
    const openBrowserButton = Array.from(container.querySelectorAll("button")).find(
      (btn) => btn.textContent === "Open browser takeover",
    );
    expect(openBrowserButton).toBeTruthy();
    await act(async () => {
      openBrowserButton!.click();
    });
    const modal = container.querySelector('[data-testid="modal"]');
    expect(modal?.querySelector('[data-testid="preview-stream-webview"]')).toBeTruthy();
    const resumeButton = Array.from(modal!.querySelectorAll("button")).find(
      (btn) => btn.textContent === "I'm Done, Resume",
    );
    await act(async () => {
      resumeButton!.click();
    });
    expect(mockResolve).toHaveBeenCalledWith(
      ENV,
      { itemId: "auth-1", actionType: "resume_after_auth" },
      expect.any(String),
    );

    // Switch to Snoozed tab -> 1-click Unsnooze
    const snoozedTab = Array.from(container.querySelectorAll("button")).find((btn) =>
      btn.textContent?.includes("Snoozed (1)"),
    );
    await act(async () => {
      snoozedTab!.click();
    });
    const unsnoozeButton = Array.from(container.querySelectorAll("button")).find(
      (btn) => btn.textContent === "Unsnooze",
    );
    await act(async () => {
      unsnoozeButton!.click();
    });
    expect(mockUnsnooze).toHaveBeenCalledWith(ENV, { itemId: "snoozed-1" });

    // Switch to History tab -> 1-click Reopen
    const historyTab = Array.from(container.querySelectorAll("button")).find((btn) =>
      btn.textContent?.includes("History (1)"),
    );
    await act(async () => {
      historyTab!.click();
    });
    const reopenButton = Array.from(container.querySelectorAll("button")).find(
      (btn) => btn.textContent === "Reopen",
    );
    await act(async () => {
      reopenButton!.click();
    });
    expect(mockReopen).toHaveBeenCalledWith(ENV, { itemId: "history-1" });

    await act(async () => {
      root.unmount();
    });
  });

  it("falls back to legacy WaitingRow navigation on older servers without agyBotsSwarmV2", async () => {
    const onOpen = vi.fn();
    const container = document.createElement("div");
    const root = createRoot(container);

    await act(async () => {
      root.render(
        <WaitingForYou
          hasV2Environments={false}
          onOpen={onOpen}
          requests={[
            {
              environmentId: ENV,
              bot: {
                id: BOT,
                name: "Legacy Bot",
                handle: "legacy",
                avatar: { kind: "monogram", value: "LB", color: "warning" },
                mainThreadId: THREAD,
                assignedProjectIds: [],
                connectedAppIds: [],
                connectedAppScopes: {},
                defaultRuntimeMode: null,
                preferredModelSelection: null,
                archivedAt: null,
                createdAt: "2026-12-01T00:00:00.000Z",
                updatedAt: "2026-12-01T00:00:00.000Z",
              } as unknown as import("@t3tools/contracts").BotSummary,
              threadEnvironmentId: ENV,
              threadId: THREAD,
              kind: "permission_approval",
              title: "Legacy approval thread",
              timestamp: "2026-12-07T08:00:00.000Z",
            },
          ]}
        />,
      );
    });

    const toggle = container.querySelector("button");
    await act(async () => {
      toggle!.click();
    });
    const row = Array.from(container.querySelectorAll("button")).find((btn) =>
      btn.textContent?.includes("Legacy approval thread"),
    );
    expect(row).toBeTruthy();
    await act(async () => {
      row!.click();
    });
    expect(onOpen).toHaveBeenCalledTimes(1);

    await act(async () => {
      root.unmount();
    });
  });
});
