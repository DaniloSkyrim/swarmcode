import {
  BotId,
  defaultAgyBotBudgetUsageSnapshot,
  defaultAgyBotProfileExtension,
  ProviderInstanceId,
  type AgyWorkflowStep,
  type ModelSelection,
} from "@t3tools/contracts";
import * as Layer from "effect/Layer";
import { Atom } from "effect/reactivity";
import { describe, expect, it, vi } from "vite-plus/test";

vi.mock("../../../connection/runtime.ts", () => ({
  connectionAtomRuntime: Atom.runtime(Layer.empty),
  serverConfigOptions: {},
}));

import {
  appendFallbackModel,
  BOT_PRESENCE_DESCRIPTORS,
  budgetStatusTone,
  buildTriggerUpsertPayload,
  computeSimpleLineDiff,
  createDefaultTriggerDraft,
  createProfileV2Draft,
  formatBudgetSummaryLine,
  formatCompactCount,
  formatDurationMs,
  formatPresenceTaskPreview,
  formatToolScopesToText,
  isValidBotHandle,
  moveChainItem,
  parseProfileV2Draft,
  parseToolScopesFromText,
  reorderWorkflowSteps,
  slugifyBotHandle,
  toggleApprovalGate,
  toggleFailoverTrigger,
  toggleWorkflowStepEnabled,
  updateWorkflowStepLabel,
} from "./bots.logic.ts";

const botId = BotId.make("bot-alpha");
const modelA: ModelSelection = {
  instanceId: ProviderInstanceId.make("inst-1"),
  model: "gpt-5.4",
};
const modelB: ModelSelection = {
  instanceId: ProviderInstanceId.make("inst-2"),
  model: "claude-opus-4-6",
};

describe("bots.logic", () => {
  it("describes all 6 presence states with valid tones and icons", () => {
    expect(Object.keys(BOT_PRESENCE_DESCRIPTORS).sort()).toEqual([
      "blocked",
      "idle",
      "running_routine",
      "thinking",
      "waiting_approval",
      "working",
    ]);
    expect(BOT_PRESENCE_DESCRIPTORS.waiting_approval.tone).toBe("warning");
    expect(BOT_PRESENCE_DESCRIPTORS.blocked.tone).toBe("danger");
    expect(BOT_PRESENCE_DESCRIPTORS.working.tone).toBe("working");
  });

  it("formats presence task preview with blocked reason priority", () => {
    expect(
      formatPresenceTaskPreview({
        botId,
        state: "blocked",
        currentTaskTitle: "Deploy staging",
        currentToolLabel: "shell",
        progressPercent: null,
        activeRoutineId: null,
        activeRoutineName: null,
        activeSwarmIds: [],
        activeThreadId: null,
        paused: false,
        pendingNeedsYouCount: 1,
        budgetStatus: "ok",
        activeModelLabel: null,
        failoverActive: false,
        blockedReason: "Waiting for 2FA",
        lastActivityAt: "2026-12-07T00:00:00.000Z",
        source: "server",
        legacyActivity: "error",
        pendingApprovalsCount: 1,
        pendingQuestionsCount: 0,
        activeThreadsCount: 1,
      }),
    ).toBe("Waiting for 2FA");

    expect(
      formatPresenceTaskPreview({
        botId,
        state: "working",
        currentTaskTitle: "Audit PR #42",
        currentToolLabel: "git_diff",
        progressPercent: 50,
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
        lastActivityAt: "2026-12-07T00:00:00.000Z",
        source: "server",
        legacyActivity: "working",
        pendingApprovalsCount: 0,
        pendingQuestionsCount: 0,
        activeThreadsCount: 1,
      }),
    ).toBe("Audit PR #42 · git_diff");
  });

  it("slugifies and validates bot handles", () => {
    expect(slugifyBotHandle("Release Captain!")).toBe("release-captain");
    expect(slugifyBotHandle("   ")).toBe("bot");
    expect(isValidBotHandle("release-captain")).toBe(true);
    expect(isValidBotHandle("-bad")).toBe(false);
  });

  it("reorders and deduplicates fallback model chains and toggles triggers", () => {
    const chain1 = appendFallbackModel([], modelA);
    const chain2 = appendFallbackModel(chain1, modelB);
    const deduped = appendFallbackModel(chain2, modelA);
    expect(deduped).toHaveLength(2);

    const moved = moveChainItem(deduped, 1, -1);
    expect(moved[0]?.selection.model).toBe("claude-opus-4-6");
    expect(moved[1]?.selection.model).toBe("gpt-5.4");
    expect(moveChainItem(moved, 0, -1)).toBe(moved);

    // Never empties triggers completely
    expect(toggleFailoverTrigger(["usage_limit"], "usage_limit")).toEqual(["usage_limit"]);
    expect(toggleFailoverTrigger(["usage_limit"], "rate_limit")).toEqual([
      "usage_limit",
      "rate_limit",
    ]);
    expect(toggleApprovalGate(["shell", "git_push"], "shell")).toEqual(["git_push"]);
    expect(toggleApprovalGate(["git_push"], "browser_submit")).toEqual([
      "git_push",
      "browser_submit",
    ]);
  });

  it("parses and validates Bot Profile v2 drafts including budgets and tool scopes", () => {
    const base = defaultAgyBotProfileExtension(botId);
    const draft = {
      ...createProfileV2Draft(base),
      autoFailoverEnabled: true,
      failoverCooldownSec: "90",
      maxTokensPerRun: "100000",
      maxDailySpendUsd: "12.5",
      warningThresholdPct: "85",
      allowedToolScopesText: "github: list_prs, get_pr\nlinear: list_issues",
    };
    const parsed = parseProfileV2Draft(draft);
    expect(parsed.ok).toBe(true);
    if (parsed.ok) {
      expect(parsed.payload.failoverCooldownSec).toBe(90);
      expect(parsed.payload.budget?.maxTokensPerRun).toBe(100_000);
      expect(parsed.payload.budget?.maxDailySpendUsd).toBe(12.5);
      expect(parsed.payload.autonomyPolicy?.allowedToolScopes).toEqual({
        github: ["list_prs", "get_pr"],
        linear: ["list_issues"],
      });
    }

    expect(formatToolScopesToText(parseToolScopesFromText("GitHub: list_prs, list_prs"))).toBe(
      "github: list_prs",
    );

    const badCooldown = parseProfileV2Draft({ ...draft, failoverCooldownSec: "5" });
    expect(badCooldown.ok).toBe(false);
    const badBudget = parseProfileV2Draft({ ...draft, maxTokensPerRun: "-10" });
    expect(badBudget.ok).toBe(false);
    const badWarn = parseProfileV2Draft({ ...draft, warningThresholdPct: "100" });
    expect(badWarn.ok).toBe(false);
  });

  it("computes budget tones, utilization headlines, compact counts, and durations", () => {
    expect(budgetStatusTone("ok", 40)).toBe("done");
    expect(budgetStatusTone("warning", 82)).toBe("warning");
    expect(budgetStatusTone("exceeded", 105)).toBe("danger");
    expect(formatCompactCount(1_250_000)).toBe("1.3M");
    expect(formatCompactCount(4_200)).toBe("4.2k");
    expect(formatDurationMs(65_000)).toBe("1m 5s");

    const profile = defaultAgyBotProfileExtension(botId, "2026-12-07T00:00:00.000Z", {
      budget: {
        maxTokensPerRun: null,
        maxTurnsPerRun: null,
        maxDurationSec: null,
        maxDailyTokens: 100_000,
        maxDailySpendUsd: null,
        warningThresholdPct: 80,
        onExceed: "pause_and_ask",
      },
    });
    const usage = {
      ...defaultAgyBotBudgetUsageSnapshot(botId, "2026-12-07"),
      dailyTokensUsed: 85_000,
      status: "warning" as const,
    };
    const summary = formatBudgetSummaryLine(profile, usage);
    expect(summary.highestPct).toBe(85);
    expect(summary.tone).toBe("warning");
  });

  it("computes playbook line diffs, workflow step mutations, and trigger payloads", () => {
    const diff = computeSimpleLineDiff("line 1\nline 2", "line 1\nline 3");
    expect(diff.some((l) => l.kind === "removed" && l.text === "line 2")).toBe(true);
    expect(diff.some((l) => l.kind === "added" && l.text === "line 3")).toBe(true);

    const steps: ReadonlyArray<AgyWorkflowStep> = [
      {
        stepId: "s1",
        action: "navigate",
        url: "https://example.com",
        timestamp: "2026-12-07T00:00:00.000Z",
        enabled: true,
        label: "Open site",
      },
      {
        stepId: "s2",
        action: "click",
        url: "https://example.com",
        timestamp: "2026-12-07T00:00:01.000Z",
        enabled: true,
        label: "Click Go",
      },
    ];
    expect(reorderWorkflowSteps(steps, 1, -1).map((s) => s.stepId)).toEqual(["s2", "s1"]);
    expect(toggleWorkflowStepEnabled(steps, "s1")[0]?.enabled).toBe(false);
    expect(updateWorkflowStepLabel(steps, "s2", "Submit form")[1]?.label).toBe("Submit form");

    const cronDraft = {
      ...createDefaultTriggerDraft(),
      name: "Daily Digest",
      prompt: "Summarize PRs",
      cronExpression: "0 9 * * *",
    };
    const cronPayload = buildTriggerUpsertPayload(botId, cronDraft);
    expect(cronPayload.ok).toBe(true);
    if (cronPayload.ok) {
      expect(cronPayload.payload.config.kind).toBe("cron");
    }

    // Archetype-hatched PR/repo triggers may omit projectId and still save cleanly.
    const unscopedPr = buildTriggerUpsertPayload(botId, {
      ...cronDraft,
      kind: "pr_event",
      projectId: "",
    });
    expect(unscopedPr.ok).toBe(true);
    if (unscopedPr.ok && unscopedPr.payload.config.kind === "pr_event") {
      expect(unscopedPr.payload.config.projectId).toBeUndefined();
      expect(unscopedPr.payload.config.events).toEqual(["opened", "checks_failed"]);
    }

    const unscopedRepo = buildTriggerUpsertPayload(botId, {
      ...cronDraft,
      kind: "repo_change",
      projectId: "   ",
      pathGlobsText: "apps/**, packages/**",
    });
    expect(unscopedRepo.ok).toBe(true);
    if (unscopedRepo.ok && unscopedRepo.payload.config.kind === "repo_change") {
      expect(unscopedRepo.payload.config.projectId).toBeUndefined();
      expect(unscopedRepo.payload.config.pathGlobs).toEqual(["apps/**", "packages/**"]);
    }

    const scopedPr = buildTriggerUpsertPayload(botId, {
      ...cronDraft,
      kind: "pr_event",
      projectId: "proj-42",
    });
    expect(scopedPr.ok).toBe(true);
    if (scopedPr.ok && scopedPr.payload.config.kind === "pr_event") {
      expect(scopedPr.payload.config.projectId).toBe("proj-42");
    }
  });
});
