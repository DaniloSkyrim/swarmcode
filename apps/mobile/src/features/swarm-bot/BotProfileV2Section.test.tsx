import {
  BotId,
  ProviderInstanceId,
  defaultAgyAutonomyPolicy,
  defaultAgyBotBudgetUsageSnapshot,
  defaultAgyOperationalBudget,
  type ServerConfig,
} from "@t3tools/contracts";
import type { ReactNode } from "react";
import { act, useState } from "react";
import { createRoot } from "react-dom/client";
import { describe, expect, it, vi } from "vite-plus/test";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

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
vi.mock("../../components/ui/AppText", () => ({
  AppText: ({ children }: { children?: ReactNode }) => <span>{children}</span>,
  AppTextInput: ({
    value,
    onChangeText,
    accessibilityLabel,
    editable,
  }: {
    value?: string;
    onChangeText?: (value: string) => void;
    accessibilityLabel?: string;
    editable?: boolean;
  }) => (
    <input
      aria-label={accessibilityLabel}
      disabled={editable === false}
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
    disabled,
  }: {
    value?: boolean;
    onValueChange?: (next: boolean) => void;
    accessibilityLabel?: string;
    disabled?: boolean;
  }) => (
    <input
      type="checkbox"
      aria-label={accessibilityLabel}
      disabled={disabled}
      checked={Boolean(value)}
      onChange={(event) => onValueChange?.(event.target.checked)}
    />
  ),
}));
vi.mock("../../lib/modelOptions", () => ({
  buildModelOptions: () => [
    {
      key: "claude:sonnet",
      slug: "claude-sonnet-4-6",
      label: "Claude Sonnet 4.6",
      providerLabel: "Claude",
      selection: { instanceId: ProviderInstanceId.make("claudeAgent"), model: "claude-sonnet-4-6" },
    },
    {
      key: "codex:gpt",
      slug: "gpt-5.4",
      label: "GPT-5.4",
      providerLabel: "Codex",
      selection: { instanceId: ProviderInstanceId.make("codex"), model: "gpt-5.4" },
    },
  ],
}));
vi.mock("./SwarmBotButton", () => ({
  SwarmBotButton: ({
    label,
    onPress,
    disabled,
    loading,
  }: {
    label: string;
    onPress: () => void;
    disabled?: boolean;
    loading?: boolean;
  }) => (
    <button type="button" disabled={disabled || loading} onClick={onPress}>
      {label}
    </button>
  ),
  SwarmBotChip: ({
    label,
    selected,
    onPress,
    disabled,
  }: {
    label: string;
    selected: boolean;
    onPress: () => void;
    disabled?: boolean;
  }) => (
    <button type="button" aria-pressed={selected} disabled={disabled} onClick={onPress}>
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

import { BotProfileV2Section } from "./BotProfileV2Section";
import {
  createProfileV2Draft,
  parseProfileV2Draft,
  type BotProfileV2Draft,
} from "./swarm-bot-logic";

describe("BotProfileV2Section", () => {
  const claudeId = ProviderInstanceId.make("claudeAgent");
  const codexId = ProviderInstanceId.make("codex");
  const serverConfig = {
    providers: [
      {
        instanceId: claudeId,
        driver: "claudeAgent",
        displayName: "Claude",
        models: [{ slug: "claude-sonnet-4-6", name: "Claude Sonnet 4.6" }],
      },
      {
        instanceId: codexId,
        driver: "codex",
        displayName: "Codex",
        models: [{ slug: "gpt-5.4", name: "GPT-5.4" }],
      },
    ],
    settings: { providerInstances: {} },
  } as unknown as ServerConfig;

  it("renders live budget utilization and edits fallback chain, autonomy gates, and per-app tool scopes", () => {
    let latestDraft: BotProfileV2Draft = createProfileV2Draft({
      fallbackModelChain: [
        {
          selection: { instanceId: claudeId, model: "claude-sonnet-4-6" },
          triggerOn: ["usage_limit"],
        },
      ],
      autoFailoverEnabled: false,
      failoverCooldownSec: 120,
      budget: defaultAgyOperationalBudget({ maxDailySpendUsd: 4, warningThresholdPct: 80 }),
      autonomyPolicy: defaultAgyAutonomyPolicy({
        level: "balanced",
        requireApprovalFor: ["git_push"],
        allowedToolScopes: { github: ["list_prs"] },
      }),
    });

    const usage = {
      ...defaultAgyBotBudgetUsageSnapshot(BotId.make("bot-1"), "2026-12-01"),
      dailySpendUsd: 3.4,
      dailyTokensUsed: 55_000,
      dailyRunsCount: 4,
    };

    function Harness() {
      const [draft, setDraft] = useState(latestDraft);
      return (
        <BotProfileV2Section
          draft={draft}
          onChange={(next) => {
            latestDraft = next;
            setDraft(next);
          }}
          serverConfig={serverConfig}
          connectedAppIds={["github"]}
          usage={usage}
        />
      );
    }

    const container = document.createElement("div");
    const root = createRoot(container);
    using _root = { [Symbol.dispose]: () => act(() => root.unmount()) };

    act(() => root.render(<Harness />));

    // Shows live utilization card via shared computeBudgetUtilization
    expect(container.textContent).toContain("85% daily spend ($3.40 / $4.00)");
    expect(container.textContent).toContain("Budget warning");

    // Toggle auto-failover on
    const failoverToggle = container.querySelector<HTMLInputElement>(
      'input[aria-label="Enable auto-failover"]',
    );
    expect(failoverToggle?.checked).toBe(false);
    act(() => failoverToggle!.click());
    expect(latestDraft.autoFailoverEnabled).toBe(true);

    // Add second fallback model (GPT-5.4) and reorder it up
    const addFallbackBtn = [...container.querySelectorAll("button")].find(
      (btn) => btn.textContent === "Add fallback model",
    );
    act(() => addFallbackBtn!.click());
    const pickGpt = container.querySelector<HTMLButtonElement>(
      'button[aria-label="Add GPT-5.4 as fallback"]',
    );
    act(() => pickGpt!.click());
    expect(latestDraft.fallbackModelChain.map((entry) => entry.selection.model)).toEqual([
      "claude-sonnet-4-6",
      "gpt-5.4",
    ]);

    const upButtons = [...container.querySelectorAll("button")].filter(
      (btn) => btn.textContent === "Up",
    );
    act(() => upButtons[1]!.click());
    expect(latestDraft.fallbackModelChain.map((entry) => entry.selection.model)).toEqual([
      "gpt-5.4",
      "claude-sonnet-4-6",
    ]);

    // Switch autonomy level to Autonomous and toggle Shell commands gate
    const autonomousBtn = [...container.querySelectorAll("button")].find(
      (btn) => btn.textContent === "Autonomous",
    );
    act(() => autonomousBtn!.click());
    const shellGateBtn = [...container.querySelectorAll("button")].find(
      (btn) => btn.textContent === "Shell commands",
    );
    act(() => shellGateBtn!.click());

    const parsed = parseProfileV2Draft(latestDraft);
    expect(parsed.ok).toBe(true);
    if (parsed.ok) {
      expect(parsed.autonomyPolicy.level).toBe("autonomous");
      expect(parsed.autonomyPolicy.requireApprovalFor).toEqual(["git_push", "shell"]);
      expect(parsed.autonomyPolicy.allowedToolScopes).toEqual({ github: ["list_prs"] });
    }
  });

  it("renders reversible Pause and Resume controls and canonicalizes allowedToolScopes app keys", () => {
    const onTogglePaused = vi.fn();
    let latestDraft = createProfileV2Draft({
      fallbackModelChain: [],
      autoFailoverEnabled: false,
      failoverCooldownSec: 120,
      budget: defaultAgyOperationalBudget(),
      autonomyPolicy: defaultAgyAutonomyPolicy({
        allowedToolScopes: {
          "  GitHub  ": ["list_prs"],
          github: ["create_comment"],
        },
      }),
    });

    function PausedHarness(props: { readonly paused: boolean }) {
      const [draft, setDraft] = useState(latestDraft);
      return (
        <BotProfileV2Section
          draft={draft}
          onChange={(next) => {
            latestDraft = next;
            setDraft(next);
          }}
          serverConfig={serverConfig}
          paused={props.paused}
          onTogglePaused={onTogglePaused}
        />
      );
    }

    const container = document.createElement("div");
    const root = createRoot(container);
    using _root = { [Symbol.dispose]: () => act(() => root.unmount()) };

    act(() => root.render(<PausedHarness paused />));
    expect(container.textContent).toContain("Bot paused");
    const resumeBtn = [...container.querySelectorAll("button")].find(
      (btn) => btn.textContent === "Resume bot",
    );
    expect(resumeBtn).toBeDefined();
    act(() => resumeBtn!.click());
    expect(onTogglePaused).toHaveBeenCalledWith(false);

    act(() => root.render(<PausedHarness paused={false} />));
    expect(container.textContent).toContain("Bot active");
    const pauseBtn = [...container.querySelectorAll("button")].find(
      (btn) => btn.textContent === "Pause bot",
    );
    expect(pauseBtn).toBeDefined();
    act(() => pauseBtn!.click());
    expect(onTogglePaused).toHaveBeenCalledWith(true);

    // Canonicalized allowedToolScopes keys
    const parsed = parseProfileV2Draft({
      ...latestDraft,
      allowedToolScopesText: {
        ...latestDraft.allowedToolScopesText,
        "  Linear  ": "list_issues, create_issue",
      },
    });
    expect(parsed.ok).toBe(true);
    if (parsed.ok) {
      expect(parsed.autonomyPolicy.allowedToolScopes).toEqual({
        github: ["list_prs", "create_comment"],
        linear: ["list_issues", "create_issue"],
      });
    }
  });
});
