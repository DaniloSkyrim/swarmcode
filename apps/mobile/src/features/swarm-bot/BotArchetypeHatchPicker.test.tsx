import {
  BotId,
  EnvironmentId,
  defaultAgyAutonomyPolicy,
  defaultAgyOperationalBudget,
  type AgyBotArchetypeSpec,
} from "@t3tools/contracts";
import type { ReactNode } from "react";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { beforeEach, describe, expect, it, vi } from "vite-plus/test";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const mockHatchCommand = vi.fn();
let mockCanHatch = true;
const env1 = EnvironmentId.make("env-1");
const env2 = EnvironmentId.make("env-2");

const ARCHETYPES: ReadonlyArray<AgyBotArchetypeSpec> = [
  {
    id: "chief_of_staff",
    name: "Chief of Staff",
    tagline: "Coordinates priorities and daily briefs.",
    bee: { archetype: "queen", wingTint: "honey" },
    defaultRuntimeMode: null,
    rolePrompt: "Coordinate priorities",
    autonomyPolicy: defaultAgyAutonomyPolicy({ level: "balanced" }),
    defaultBudget: defaultAgyOperationalBudget({ maxDailySpendUsd: 3 }),
    recommendedAppIds: ["github"],
    starterMemories: [
      { category: "preference", title: "Morning brief", content: "Summarize at 9am", pinned: true },
    ],
    starterPlaybooks: [
      { slug: "daily-brief", title: "Daily Brief", description: null, content: "# Brief" },
    ],
    starterTriggerDrafts: [
      {
        name: "Weekday morning brief",
        kind: "cron",
        prompt: "Prepare morning brief",
        config: { kind: "cron", expression: "0 9 * * 1-5" },
        enabledByDefault: false,
      },
    ],
  },
  {
    id: "engineer",
    name: "Engenheiro",
    tagline: "Ships features and fixes with tests.",
    bee: { archetype: "worker", wingTint: "ice" },
    defaultRuntimeMode: "auto-accept-edits",
    rolePrompt: "Build cleanly",
    autonomyPolicy: defaultAgyAutonomyPolicy({ level: "balanced" }),
    defaultBudget: defaultAgyOperationalBudget({ maxDailyTokens: 200_000 }),
    recommendedAppIds: ["github"],
    starterMemories: [],
    starterPlaybooks: [],
    starterTriggerDrafts: [],
  },
];

vi.mock("react-native", () => ({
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
  View: ({ children }: { children?: ReactNode }) => <div>{children}</div>,
}));
vi.mock("../../components/ui/AppText", () => ({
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
vi.mock("../../components/ui/NativeSwitch", () => ({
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
vi.mock("../../components/ui/Dialog", () => ({ alert: vi.fn(), confirm: vi.fn() }));
vi.mock("../../state/entities", () => ({
  useEnvironmentServerConfig: () => null,
  useProjects: () => [],
}));
vi.mock("../../state/swarmBot", () => ({
  agyBotsV2Environment: { hatchArchetype: {} },
  hasAgyBotsV2Capability: () => true,
  useCanHatchBotArchetype: () => mockCanHatch,
  useMobileBotArchetypes: () => ({
    data: { archetypes: ARCHETYPES },
    error: null,
    isPending: false,
    isSuccess: true,
    refresh: vi.fn(),
  }),
  useSwarmBotEnvironments: () => ({
    isReady: true,
    connected: [],
    withBots: [
      {
        environmentId: env1,
        label: "Work Mac",
        serverConfig: { environment: { capabilities: { agyBotsSwarmV2: true } } },
      },
      {
        environmentId: env2,
        label: "Home Linux",
        serverConfig: { environment: { capabilities: { agyBotsSwarmV2: true } } },
      },
    ],
    withBotsV2: [],
  }),
}));
vi.mock("../../state/use-atom-command", () => ({
  useAtomCommand: () => mockHatchCommand,
}));
vi.mock("./BotCell", () => ({ BotCell: () => <span data-testid="bot-cell" /> }));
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
  swarmBotBudgetColor: () => "#FFCE2E",
}));

import { BotArchetypeHatchPicker } from "./BotArchetypeHatchPicker";

describe("BotArchetypeHatchPicker", () => {
  beforeEach(() => {
    mockCanHatch = true;
    mockHatchCommand.mockReset();
    mockHatchCommand.mockResolvedValue({
      _tag: "Success",
      value: { bot: { id: BotId.make("bot-new") } },
    });
  });

  it("lets the user pick an environment & archetype, toggle starter triggers, and hatch", async () => {
    const onHatched = vi.fn();
    const container = document.createElement("div");
    const root = createRoot(container);
    using _root = { [Symbol.dispose]: () => act(() => root.unmount()) };

    act(() =>
      root.render(<BotArchetypeHatchPicker initialEnvironmentId={env1} onHatched={onHatched} />),
    );

    expect(container.textContent).toContain("Chief of Staff");
    expect(container.textContent).toContain("Engenheiro");

    // Switch target environment to Home Linux
    const envButton = [...container.querySelectorAll("button")].find(
      (btn) => btn.textContent === "Home Linux",
    );
    expect(envButton).toBeDefined();
    act(() => envButton!.click());

    // Toggle starter triggers on
    const triggersToggle = container.querySelector<HTMLInputElement>(
      'input[aria-label="Enable starter triggers"]',
    );
    expect(triggersToggle?.checked).toBe(false);
    act(() => triggersToggle!.click());

    // Click Hatch button
    const hatchButton = [...container.querySelectorAll("button")].find((btn) =>
      btn.textContent?.startsWith("Hatch "),
    );
    expect(hatchButton).toBeDefined();
    await act(async () => {
      hatchButton!.click();
    });

    expect(mockHatchCommand).toHaveBeenCalledTimes(1);
    expect(mockHatchCommand).toHaveBeenCalledWith(
      expect.objectContaining({
        environmentId: env2,
        input: expect.objectContaining({
          archetypeId: "chief_of_staff",
          name: "Chief of Staff",
          handle: "chief-of-staff",
          enableStarterTriggers: true,
        }),
      }),
    );
    expect(onHatched).toHaveBeenCalledWith(env2, BotId.make("bot-new"));
  });

  it("disables Hatch when permission is denied", () => {
    mockCanHatch = false;
    const container = document.createElement("div");
    const root = createRoot(container);
    using _root = { [Symbol.dispose]: () => act(() => root.unmount()) };

    act(() =>
      root.render(<BotArchetypeHatchPicker initialEnvironmentId={env1} onHatched={vi.fn()} />),
    );

    const hatchButton = [...container.querySelectorAll("button")].find((btn) =>
      btn.textContent?.startsWith("Hatch "),
    );
    expect(hatchButton?.disabled).toBe(true);
    expect(container.textContent).toContain("You do not have permission to hatch bots");
  });
});
