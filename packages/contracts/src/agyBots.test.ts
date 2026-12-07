import * as Schema from "effect/Schema";
import { describe, expect, it } from "vite-plus/test";

import {
  AGY_BOT_ARCHETYPE_IDS,
  AGY_BOT_MEMORY_CATEGORIES,
  AGY_BOT_PRESENCE_STATES,
  AGY_BOTS_V2_WS_METHODS,
  AgyBotArchetypeHatchInput,
  AgyBotArchetypeSpec,
  AgyBotBudgetUsageSnapshot,
  AgyBotMemoryBulkCleanupInput,
  AgyBotMemoryEntry,
  AgyBotMemoryQueryInput,
  AgyBotMemoryUpsertInput,
  AgyBotPresenceDelta,
  AgyBotPresenceEntry,
  AgyBotProfileExtension,
  AgyBotProfileUpdateInput,
  AgyOperationalBudget,
  defaultAgyAutonomyPolicy,
  defaultAgyBotBudgetUsageSnapshot,
  defaultAgyBotProfileExtension,
  defaultAgyOperationalBudget,
} from "./agyBots.ts";
import { BotId, ProjectId, ThreadId } from "./baseSchemas.ts";
import { ExecutionEnvironmentCapabilities } from "./environment.ts";

const decodePresence = Schema.decodeUnknownSync(AgyBotPresenceEntry);
const decodeDelta = Schema.decodeUnknownSync(AgyBotPresenceDelta);
const decodeBudget = Schema.decodeUnknownSync(AgyOperationalBudget);
const decodeProfile = Schema.decodeUnknownSync(AgyBotProfileExtension);
const decodeUsage = Schema.decodeUnknownSync(AgyBotBudgetUsageSnapshot);
const decodeArchetype = Schema.decodeUnknownSync(AgyBotArchetypeSpec);
const decodeHatchInput = Schema.decodeUnknownSync(AgyBotArchetypeHatchInput);
const decodeMemory = Schema.decodeUnknownSync(AgyBotMemoryEntry);
const decodeMemoryQuery = Schema.decodeUnknownSync(AgyBotMemoryQueryInput);
const decodeMemoryUpsert = Schema.decodeUnknownSync(AgyBotMemoryUpsertInput);
const decodeMemoryCleanup = Schema.decodeUnknownSync(AgyBotMemoryBulkCleanupInput);
const decodeProfileUpdate = Schema.decodeUnknownSync(AgyBotProfileUpdateInput);
const decodeCapabilities = Schema.decodeUnknownSync(ExecutionEnvironmentCapabilities);

const SAMPLE_BOT_ID = BotId.make("bot-chief-1");
const SAMPLE_THREAD_ID = ThreadId.make("thread-1");
const SAMPLE_PROJECT_ID = ProjectId.make("project-1");
const SAMPLE_TIME = "2026-12-07T00:30:00.000Z";

const SAMPLE_MODEL_SELECTION = {
  provider: "claudeAgent" as const,
  model: "claude-sonnet-4-5",
};

describe("ExecutionEnvironmentCapabilities.agyBotsSwarmV2", () => {
  it("accepts omitted, true, and false capability values", () => {
    expect(decodeCapabilities({}).agyBotsSwarmV2).toBeUndefined();
    expect(decodeCapabilities({ agyBotsSwarmV2: true }).agyBotsSwarmV2).toBe(true);
    expect(decodeCapabilities({ agyBotsSwarmV2: false }).agyBotsSwarmV2).toBe(false);
    expect(() => decodeCapabilities({ agyBotsSwarmV2: "yes" })).toThrow();
  });
});

describe("AGY_BOTS_V2_WS_METHODS", () => {
  it("exposes all 10 M2 RPC method names", () => {
    expect(Object.values(AGY_BOTS_V2_WS_METHODS)).toEqual([
      "agy.bots.presenceSubscribe",
      "agy.bots.profile.get",
      "agy.bots.profile.update",
      "agy.bots.archetypes.list",
      "agy.bots.archetypes.hatch",
      "agy.bots.memory.query",
      "agy.bots.memory.upsert",
      "agy.bots.memory.pin",
      "agy.bots.memory.delete",
      "agy.bots.memory.bulkCleanup",
    ]);
  });
});

describe("AgyBotPresenceEntry & AgyBotPresenceDelta", () => {
  const baseEntry = {
    botId: SAMPLE_BOT_ID,
    state: "working" as const,
    currentTaskTitle: "Triaging PR #42",
    currentToolLabel: "git_diff",
    progressPercent: 45,
    activeRoutineId: null,
    activeRoutineName: null,
    activeSwarmIds: ["swarm-alpha", "swarm-beta"],
    activeThreadId: SAMPLE_THREAD_ID,
    paused: false,
    pendingNeedsYouCount: 2,
    budgetStatus: "ok" as const,
    activeModelLabel: "Claude Sonnet",
    failoverActive: false,
    blockedReason: null,
    lastActivityAt: SAMPLE_TIME,
  };

  it("decodes all 6 presence states and delta payloads", () => {
    expect(AGY_BOT_PRESENCE_STATES).toHaveLength(6);
    for (const state of AGY_BOT_PRESENCE_STATES) {
      const parsed = decodePresence({ ...baseEntry, state });
      expect(parsed.state).toBe(state);
      expect(parsed.activeSwarmIds).toEqual(["swarm-alpha", "swarm-beta"]);
    }

    const delta = decodeDelta({
      fullSnapshot: false,
      entries: [baseEntry],
      removedBotIds: ["bot-removed"],
    });
    expect(delta.fullSnapshot).toBe(false);
    expect(delta.entries).toHaveLength(1);
    expect(delta.removedBotIds).toEqual(["bot-removed"]);
  });

  it("rejects out-of-range progressPercent, negative counts, and unknown states", () => {
    expect(() => decodePresence({ ...baseEntry, state: "sleeping" })).toThrow();
    expect(() => decodePresence({ ...baseEntry, progressPercent: -1 })).toThrow();
    expect(() => decodePresence({ ...baseEntry, progressPercent: 101 })).toThrow();
    expect(() => decodePresence({ ...baseEntry, progressPercent: 42.5 })).toThrow();
    expect(() => decodePresence({ ...baseEntry, pendingNeedsYouCount: -1 })).toThrow();
    expect(() => decodePresence({ ...baseEntry, budgetStatus: "critical" })).toThrow();
  });
});

describe("Bot profile extensions, budgets, and default factories", () => {
  it("produces schema-valid defaults", () => {
    const budget = defaultAgyOperationalBudget();
    const policy = defaultAgyAutonomyPolicy();
    const profile = defaultAgyBotProfileExtension(SAMPLE_BOT_ID, SAMPLE_TIME);
    const usage = defaultAgyBotBudgetUsageSnapshot(SAMPLE_BOT_ID, "2026-12-07", SAMPLE_TIME);

    expect(decodeBudget(budget)).toEqual(budget);
    expect(budget.warningThresholdPct).toBe(80);
    expect(budget.onExceed).toBe("pause_and_ask");
    expect(policy.level).toBe("balanced");
    expect(policy.allowedToolScopes).toEqual({});
    expect(decodeProfile(profile)).toEqual(profile);
    expect(profile.paused).toBe(false);
    expect(decodeUsage(usage)).toEqual(usage);
  });

  it("validates budget, cooldown, and fallback chain bounds", () => {
    expect(
      decodeBudget({
        ...defaultAgyOperationalBudget(),
        maxTokensPerRun: 50_000,
        maxTurnsPerRun: 12,
        maxDurationSec: 600,
        maxDailyTokens: 500_000,
        maxDailySpendUsd: 12.5,
        warningThresholdPct: 85,
        onExceed: "stop",
      }).maxDailySpendUsd,
    ).toBe(12.5);

    expect(() =>
      decodeBudget({ ...defaultAgyOperationalBudget(), warningThresholdPct: 49 }),
    ).toThrow();
    expect(() =>
      decodeBudget({ ...defaultAgyOperationalBudget(), warningThresholdPct: 100 }),
    ).toThrow();
    expect(() => decodeBudget({ ...defaultAgyOperationalBudget(), maxDailySpendUsd: 0 })).toThrow();
    expect(() =>
      decodeBudget({
        ...defaultAgyOperationalBudget(),
        maxDailySpendUsd: Number.POSITIVE_INFINITY,
      }),
    ).toThrow();
    expect(() => decodeBudget({ ...defaultAgyOperationalBudget(), maxTokensPerRun: 0 })).toThrow();

    const fallbackEntry = {
      selection: SAMPLE_MODEL_SELECTION,
      triggerOn: ["usage_limit", "rate_limit"] as const,
    };

    const validProfile = decodeProfile({
      ...defaultAgyBotProfileExtension(SAMPLE_BOT_ID, SAMPLE_TIME),
      archetypeId: "engineer",
      fallbackModelChain: Array.from({ length: 5 }, () => fallbackEntry),
      autoFailoverEnabled: true,
      failoverCooldownSec: 30,
      autonomyPolicy: {
        level: "autonomous",
        requireApprovalFor: ["git_push"],
        allowedToolScopes: { github: ["list_prs", "create_comment"] },
      },
    });
    expect(validProfile.fallbackModelChain).toHaveLength(5);
    expect(validProfile.autonomyPolicy.allowedToolScopes.github).toEqual([
      "list_prs",
      "create_comment",
    ]);

    expect(() =>
      decodeProfile({
        ...defaultAgyBotProfileExtension(SAMPLE_BOT_ID, SAMPLE_TIME),
        fallbackModelChain: Array.from({ length: 6 }, () => fallbackEntry),
      }),
    ).toThrow();
    expect(() =>
      decodeProfile({
        ...defaultAgyBotProfileExtension(SAMPLE_BOT_ID, SAMPLE_TIME),
        failoverCooldownSec: 29,
      }),
    ).toThrow();
    expect(() =>
      decodeProfile({
        ...defaultAgyBotProfileExtension(SAMPLE_BOT_ID, SAMPLE_TIME),
        failoverCooldownSec: 3601,
      }),
    ).toThrow();

    const patch = decodeProfileUpdate({
      botId: SAMPLE_BOT_ID,
      paused: false,
      autoFailoverEnabled: true,
      failoverCooldownSec: 300,
    });
    expect(patch.paused).toBe(false);
    expect(patch.autoFailoverEnabled).toBe(true);
  });
});

describe("Hatch 6-archetype catalog schemas", () => {
  it("supports all 6 curated archetype IDs and full hatch input", () => {
    expect(AGY_BOT_ARCHETYPE_IDS).toEqual([
      "chief_of_staff",
      "engineer",
      "reviewer_qa",
      "researcher",
      "pr_issue_monitor",
      "operations",
    ]);

    const spec = decodeArchetype({
      id: "pr_issue_monitor",
      name: "PR & Issue Monitor",
      tagline: "Watches open PRs, CI failures, and triage queues",
      bee: { archetype: "scout", wingTint: "ice" },
      defaultRuntimeMode: "auto-accept-edits",
      rolePrompt: "You monitor pull requests and issues continuously.",
      autonomyPolicy: defaultAgyAutonomyPolicy(),
      defaultBudget: defaultAgyOperationalBudget({ maxDailySpendUsd: 5 }),
      recommendedAppIds: ["github"],
      starterMemories: [
        {
          category: "preference",
          title: "Concise triage summaries",
          content: "Lead every PR check summary with blockers before nits.",
          pinned: true,
          tags: ["triage"],
        },
      ],
      starterPlaybooks: [
        {
          slug: "daily-pr-sweep",
          title: "Daily PR Sweep",
          description: "Review failing checks and stale reviews.",
          content: "# Daily PR Sweep\n1. Check failing CI runs.",
        },
      ],
      starterTriggerDrafts: [
        {
          name: "PR checks failed",
          kind: "pr_event",
          prompt: "Inspect failed CI checks and summarize root cause.",
          playbookSlug: "daily-pr-sweep",
          config: { kind: "pr_event", events: ["checks_failed", "review_requested"] },
          enabledByDefault: false,
        },
      ],
    });
    expect(spec.id).toBe("pr_issue_monitor");
    expect(spec.starterTriggerDrafts[0]?.enabledByDefault).toBe(false);

    const hatchInput = decodeHatchInput({
      archetypeId: "reviewer_qa",
      name: "QA Sentinel",
      tagline: "Catches regressions before merge",
      bee: { archetype: "guard", wingTint: "violet" },
      modelSelection: SAMPLE_MODEL_SELECTION,
      fallbackModelChain: [
        { selection: SAMPLE_MODEL_SELECTION, triggerOn: ["usage_limit", "transient_error"] },
      ],
      autoFailoverEnabled: true,
      budget: defaultAgyOperationalBudget({ maxTurnsPerRun: 20 }),
      autonomyPolicy: defaultAgyAutonomyPolicy({ level: "supervised" }),
      projectIds: [SAMPLE_PROJECT_ID],
      connectedAppIds: ["github"],
      enableStarterTriggers: false,
      extraRoleInstructions: "Always verify typecheck and browser tests.",
      cwd: "/workspace/app",
      runtimeMode: "approval-required",
    });
    expect(hatchInput.archetypeId).toBe("reviewer_qa");
    expect(hatchInput.projectIds).toEqual([SAMPLE_PROJECT_ID]);

    expect(() => decodeHatchInput({ archetypeId: "unknown_role" })).toThrow();
  });
});

describe("Structured memory schemas", () => {
  it("validates entries, queries, upserts, and bulk cleanup", () => {
    expect(AGY_BOT_MEMORY_CATEGORIES).toHaveLength(4);

    const entry = decodeMemory({
      id: "mem-1",
      botId: SAMPLE_BOT_ID,
      category: "project_context",
      title: "  Database isolation rule  ",
      content: "Store all v2 state in agy.sqlite.",
      pinned: true,
      tags: ["sqlite", "architecture"],
      source: "user",
      sourceRef: { threadId: SAMPLE_THREAD_ID, swarmId: "swarm-1", runId: "run-1" },
      createdAt: SAMPLE_TIME,
      updatedAt: SAMPLE_TIME,
      archivedAt: null,
    });
    expect(entry.title).toBe("Database isolation rule");
    expect(entry.pinned).toBe(true);

    const query = decodeMemoryQuery({
      botId: SAMPLE_BOT_ID,
      category: "learned_fact",
      query: "sqlite wal",
      pinnedOnly: false,
      includeArchived: false,
      tags: ["sqlite"],
      limit: 50,
      offset: 0,
      importMarkdownIfEmpty: true,
    });
    expect(query.importMarkdownIfEmpty).toBe(true);

    const upsert = decodeMemoryUpsert({
      botId: SAMPLE_BOT_ID,
      category: "preference",
      title: "Prefer short diffs",
      content: "Keep pull requests focused and minimal.",
      pinned: true,
    });
    expect(upsert.category).toBe("preference");

    const cleanup = decodeMemoryCleanup({
      botId: SAMPLE_BOT_ID,
      mode: "archive",
      category: "operational_history",
      source: "bot_run",
      olderThan: SAMPLE_TIME,
      unpinnedOnly: true,
    });
    expect(cleanup.mode).toBe("archive");
    expect(cleanup.source).toBe("bot_run");
  });

  it("rejects oversized titles/content, too many tags, and invalid limits", () => {
    expect(() =>
      decodeMemoryUpsert({
        botId: SAMPLE_BOT_ID,
        category: "learned_fact",
        title: "   ",
        content: "Valid content",
      }),
    ).toThrow();
    expect(() =>
      decodeMemoryUpsert({
        botId: SAMPLE_BOT_ID,
        category: "learned_fact",
        title: "a".repeat(161),
        content: "Valid content",
      }),
    ).toThrow();
    expect(() =>
      decodeMemoryUpsert({
        botId: SAMPLE_BOT_ID,
        category: "learned_fact",
        title: "Valid title",
        content: "x".repeat(8_193),
      }),
    ).toThrow();
    expect(() =>
      decodeMemoryUpsert({
        botId: SAMPLE_BOT_ID,
        category: "learned_fact",
        title: "Valid title",
        content: "Valid content",
        tags: Array.from({ length: 13 }, (_, index) => `tag-${index}`),
      }),
    ).toThrow();
    expect(() => decodeMemoryQuery({ botId: SAMPLE_BOT_ID, limit: 0 })).toThrow();
    expect(() => decodeMemoryQuery({ botId: SAMPLE_BOT_ID, limit: 201 })).toThrow();
  });
});
