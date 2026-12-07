import { BotId, EnvironmentId, type AgyBotPresenceEntry } from "@t3tools/contracts";
import type { ReactNode } from "react";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { describe, expect, it, vi } from "vite-plus/test";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

vi.mock("react-native", () => ({
  Platform: { OS: "ios" },
  Pressable: ({
    children,
    onPress,
    disabled,
    accessibilityLabel,
  }: {
    children?: ReactNode;
    onPress?: (event: { stopPropagation: () => void }) => void;
    disabled?: boolean;
    accessibilityLabel?: string;
  }) => (
    <button
      type="button"
      disabled={disabled}
      aria-label={accessibilityLabel}
      onClick={(event) => onPress?.(event)}
    >
      {children}
    </button>
  ),
  View: ({
    children,
    accessibilityRole,
    accessibilityValue,
  }: {
    children?: ReactNode;
    accessibilityRole?: string;
    accessibilityValue?: { now?: number };
  }) => (
    <div role={accessibilityRole} aria-valuenow={accessibilityValue?.now}>
      {children}
    </div>
  ),
}));
vi.mock("react-native-safe-area-context", () => ({
  useSafeAreaInsets: () => ({ top: 0, right: 0, bottom: 0, left: 0 }),
}));
vi.mock("@react-navigation/native", () => ({
  useNavigation: () => ({ navigate: vi.fn() }),
}));
vi.mock("../../components/ui/AppBar", () => ({ AppBar: () => null }));
vi.mock("../../components/ui/AppText", () => ({
  AppText: ({ children }: { children?: ReactNode }) => <span>{children}</span>,
}));
vi.mock("../../components/ui/EmptyState", () => ({ EmptyState: () => null }));
vi.mock("../../components/ui/ScreenContent", () => ({
  ScreenContent: ({ children }: { children?: ReactNode }) => <div>{children}</div>,
}));
vi.mock("../../native/NativeScrollViewMarker", () => ({
  NativeScrollView: ({ children }: { children?: ReactNode }) => <div>{children}</div>,
}));
vi.mock("../../native/v5-workspace-context", () => ({
  NativeWorkspaceTabActivityContext: {
    Provider: ({ children }: { children?: ReactNode }) => children,
  },
}));
vi.mock("../../state/entities", () => ({ useThreadShells: () => [] }));
vi.mock("../../state/query", () => ({ formatEnvironmentQueryError: () => "Error" }));
vi.mock("../../state/swarmBot", () => ({
  agyBotsV2Environment: { updateProfile: {} },
  hasAgyBotsV2Capability: () => true,
  swarmBotEnvironment: { create: { permissionAtom: () => null } },
  useArchivedBots: () => [],
  useBotsAcross: () => [],
  useCanHatchBotArchetype: () => true,
  useCanUpdateBotProfileV2: () => true,
  useMobileBotPresenceMap: () => new Map(),
  useSwarmBotEnvironments: () => ({ isReady: true, connected: [], withBots: [], withBotsV2: [] }),
  useWaitingAcross: () => [],
}));
vi.mock("../../state/use-atom-command", () => ({ useAtomCommand: () => vi.fn() }));
vi.mock("./swarm-bot-commands", () => ({ settleSwarmBotCommand: vi.fn() }));
vi.mock("../layout/workspace/navigation-tab-order", () => ({
  NAVIGATION_TAB_LABELS: { bots: "Bots" },
}));
vi.mock("../threads/useOpenLinkedThread", () => ({ useOpenLinkedThread: () => vi.fn() }));
vi.mock("./BotCell", () => ({
  BotCell: ({ presenceState }: { presenceState?: string }) => (
    <span data-testid="bot-cell" data-presence={presenceState ?? ""} />
  ),
}));
vi.mock("./SwarmBotButton", () => ({
  SwarmBotButton: ({ label, onPress }: { label: string; onPress: () => void }) => (
    <button type="button" onClick={onPress}>
      {label}
    </button>
  ),
}));
vi.mock("./WaitingForYou", () => ({ WaitingForYou: () => null }));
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
  swarmBotPresenceColor: () => "#96C4EB",
  swarmBotBudgetColor: () => "#FF8096",
}));

import { BotRow } from "./SwarmBotScreen";
import {
  botPresenceStatusLine,
  resolveUnifiedBotPresence,
  type MobileBotWithPresence,
} from "./swarm-bot-logic";

function makeBot(presenceOverrides: Partial<AgyBotPresenceEntry>): MobileBotWithPresence {
  const botId = BotId.make("bot-1");
  const presence = resolveUnifiedBotPresence({
    botId,
    serverPresence: {
      botId,
      state: "idle",
      currentTaskTitle: null,
      currentToolLabel: null,
      progressPercent: null,
      activeRoutineId: null,
      activeRoutineName: null,
      activeSwarmIds: [],
      activeThreadId: null,
      paused: false,
      pendingNeedsYouCount: 0,
      budgetStatus: "ok",
      activeModelLabel: null,
      failoverActive: false,
      blockedReason: null,
      lastActivityAt: "2026-12-01T10:00:00.000Z",
      ...presenceOverrides,
    },
  });
  return {
    id: botId,
    environmentId: EnvironmentId.make("env-1"),
    name: "Release Captain",
    handle: "release-captain",
    title: null,
    description: null,
    avatar: { kind: "monogram", value: "RC", color: "warning" },
    mainThreadId: null,
    assignedProjectIds: [],
    connectedAppIds: [],
    connectedAppScopes: {},
    preferredModelSelection: null,
    defaultRuntimeMode: null,
    unreadCount: 0,
    createdAt: "2026-12-01T00:00:00.000Z",
    updatedAt: "2026-12-01T10:00:00.000Z",
    archivedAt: null,
    presence,
  } as unknown as MobileBotWithPresence;
}

describe("BotRow 6-state presence", () => {
  it("renders working task preview, progress bar, routine/swarm chips, budget pill and failover badge", () => {
    const bot = makeBot({
      state: "working",
      currentTaskTitle: "Implementing mobile Bots v2",
      currentToolLabel: "Editing SwarmBotScreen.tsx",
      progressPercent: 72,
      activeRoutineName: "CI Sweep",
      activeSwarmIds: ["swarm-1", "swarm-2"],
      budgetStatus: "warning",
      activeModelLabel: "Claude Sonnet 4.6",
      failoverActive: true,
    });
    const container = document.createElement("div");
    const root = createRoot(container);
    using _root = { [Symbol.dispose]: () => act(() => root.unmount()) };

    act(() =>
      root.render(<BotRow bot={bot} statusLine={botPresenceStatusLine(bot)} onPress={vi.fn()} />),
    );

    expect(container.textContent).toContain("Working");
    expect(container.textContent).toContain("Implementing mobile Bots v2");
    expect(container.textContent).toContain("Editing SwarmBotScreen.tsx · 72%");
    expect(container.textContent).toContain("Routine: CI Sweep");
    expect(container.textContent).toContain("2 swarms");
    expect(container.textContent).toContain("Budget warning");
    expect(container.textContent).toContain("Failover · Claude Sonnet 4.6");
    expect(container.querySelector('[role="progressbar"]')?.getAttribute("aria-valuenow")).toBe(
      "72",
    );
  });

  it("renders all remaining presence states (thinking, running_routine, waiting_approval, blocked, idle)", () => {
    const states = [
      { overrides: { state: "thinking" as const }, expected: "Thinking" },
      {
        overrides: { state: "running_routine" as const, activeRoutineName: "Daily Digest" },
        expected: "Running routine · Daily Digest",
      },
      {
        overrides: { state: "waiting_approval" as const, pendingNeedsYouCount: 3 },
        expected: "Needs your attention on 3 items",
      },
      {
        overrides: {
          state: "blocked" as const,
          blockedReason: "Daily budget exceeded",
          budgetStatus: "exceeded" as const,
        },
        expected: "Daily budget exceeded",
      },
      { overrides: { state: "idle" as const, paused: true }, expected: "Paused" },
    ];

    for (const item of states) {
      const bot = makeBot(item.overrides);
      const container = document.createElement("div");
      const root = createRoot(container);
      using _root = { [Symbol.dispose]: () => act(() => root.unmount()) };
      act(() =>
        root.render(<BotRow bot={bot} statusLine={botPresenceStatusLine(bot)} onPress={vi.fn()} />),
      );
      expect(container.textContent).toContain(item.expected);
    }
  });

  it("exposes a 1-click Resume bot action on paused rows without opening the row", () => {
    const onPress = vi.fn();
    const onResume = vi.fn();
    const bot = makeBot({ state: "blocked", paused: true, blockedReason: "Budget exceeded" });

    const container = document.createElement("div");
    const root = createRoot(container);
    using _root = { [Symbol.dispose]: () => act(() => root.unmount()) };

    act(() =>
      root.render(
        <BotRow
          bot={bot}
          statusLine={botPresenceStatusLine(bot)}
          onPress={onPress}
          onResume={onResume}
        />,
      ),
    );

    const resumeBtn = container.querySelector<HTMLButtonElement>('button[aria-label="Resume bot"]');
    expect(resumeBtn).not.toBeNull();
    act(() => resumeBtn!.click());
    expect(onResume).toHaveBeenCalledTimes(1);
    expect(onPress).not.toHaveBeenCalled();
  });
});
