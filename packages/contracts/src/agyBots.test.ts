import * as Schema from "effect/Schema";
import { describe, expect, it } from "vite-plus/test";

import {
  AGY_BOT_ARCHETYPE_IDS,
  AGY_BOT_MEMORY_CATEGORIES,
  AGY_BOT_PRESENCE_STATES,
  AGY_BOTS_V2_WS_METHODS,
  AGY_NEEDS_YOU_KINDS,
  AGY_NEEDS_YOU_PRIORITIES,
  AGY_SWARM_CONSOLIDATION_STATUSES,
  AgyBotArchetypeHatchInput,
  AgyBotArchetypeSpec,
  AgyBotAuditListInput,
  AgyBotAuditListResult,
  AgyBotBudgetUsageSnapshot,
  AgyBotEscalateToSwarmInput,
  AgyBotEscalateToSwarmResult,
  AgyBotExecutionRecord,
  AgyBotMemoryBulkCleanupInput,
  AgyBotMemoryEntry,
  AgyBotMemoryQueryInput,
  AgyBotMemoryUpsertInput,
  AgyBotPresenceDelta,
  AgyBotPresenceEntry,
  AgyBotProfileExtension,
  AgyBotProfileUpdateInput,
  AgyBotRunControlInput,
  AgyBotRunControlResult,
  AgyBotTrigger,
  AgyBotTriggerDeleteInput,
  AgyBotTriggerRunNowInput,
  AgyBotTriggerRunNowResult,
  AgyBotTriggerUpsertInput,
  AgyBotTriggersListInput,
  AgyNeedsYouDelta,
  AgyNeedsYouItem,
  AgyNeedsYouItemActionInput,
  AgyNeedsYouMutationResult,
  AgyNeedsYouResolveInput,
  AgyNeedsYouResolveResult,
  AgyNeedsYouSnoozeInput,
  AgyNeedsYouSubscribeInput,
  AgyOperationalBudget,
  AgyPlaybookRollbackInput,
  AgyPlaybookRollbackResult,
  AgyPlaybookSaveVersionInput,
  AgyPlaybookVersion,
  AgyPlaybookVersionsListInput,
  AgySpace,
  AgySpaceArtifact,
  AgySpaceDeleteArtifactInput,
  AgySpaceDeleteInput,
  AgySpaceGetInput,
  AgySpaceGetResult,
  AgySpaceReadArtifactInput,
  AgySpaceUpsertInput,
  AgySpaceWriteArtifactInput,
  AgySpacesListInput,
  AgySwarmApplyLearningsInput,
  AgySwarmApplyLearningsResult,
  AgySwarmApplyLearningsTargetSelection,
  AgySwarmConsolidationProposal,
  AgySwarmConsolidationProposedMemory,
  AgySwarmConsolidationProposedPlaybook,
  AgySwarmConsolidationStatus,
  AgySwarmConsolidationTarget,
  AgySwarmDistillLearningsInput,
  AgySwarmDistillLearningsResult,
  AgyWorkflowReplayInput,
  AgyWorkflowReplayResult,
  AgyWorkflowStep,
  AgyWorkflowUpdateStepsInput,
  SpaceId,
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
  it("exposes all 10 M2, 24 M3, and 1 M5 RPC method names verbatim", () => {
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
      "agy.bots.playbooks.versions",
      "agy.bots.playbooks.saveVersion",
      "agy.bots.playbooks.rollback",
      "agy.bots.triggers.list",
      "agy.bots.triggers.upsert",
      "agy.bots.triggers.delete",
      "agy.bots.triggers.runNow",
      "agy.bots.audit.list",
      "agy.bots.runControl",
      "agy.bots.workflow.updateSteps",
      "agy.bots.workflow.replay",
      "agy.needsYou.subscribe",
      "agy.needsYou.resolve",
      "agy.needsYou.snooze",
      "agy.needsYou.unsnooze",
      "agy.needsYou.dismiss",
      "agy.needsYou.reopen",
      "agy.spaces.list",
      "agy.spaces.get",
      "agy.spaces.readArtifact",
      "agy.spaces.upsert",
      "agy.spaces.delete",
      "agy.spaces.writeArtifact",
      "agy.spaces.deleteArtifact",
      "agy.bots.escalateToSwarm",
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

const SAMPLE_SPACE_ID = SpaceId.make("space-core-1");
const SAMPLE_SHA256 = "a".repeat(64);
const decodeSpaceId = Schema.decodeSync(SpaceId);

const decodeNeedsYouItem = Schema.decodeUnknownSync(AgyNeedsYouItem);
const encodeNeedsYouItem = Schema.encodeSync(AgyNeedsYouItem);
const decodeNeedsYouDelta = Schema.decodeUnknownSync(AgyNeedsYouDelta);
const decodeNeedsYouSubscribe = Schema.decodeUnknownSync(AgyNeedsYouSubscribeInput);
const decodeNeedsYouResolve = Schema.decodeUnknownSync(AgyNeedsYouResolveInput);
const decodeNeedsYouResolveResult = Schema.decodeUnknownSync(AgyNeedsYouResolveResult);
const decodeNeedsYouSnooze = Schema.decodeUnknownSync(AgyNeedsYouSnoozeInput);
const decodeNeedsYouItemAction = Schema.decodeUnknownSync(AgyNeedsYouItemActionInput);
const decodeNeedsYouMutationResult = Schema.decodeUnknownSync(AgyNeedsYouMutationResult);
const decodeWorkflowStep = Schema.decodeUnknownSync(AgyWorkflowStep);
const decodeWorkflowUpdateSteps = Schema.decodeUnknownSync(AgyWorkflowUpdateStepsInput);
const decodeWorkflowReplay = Schema.decodeUnknownSync(AgyWorkflowReplayInput);
const decodeWorkflowReplayResult = Schema.decodeUnknownSync(AgyWorkflowReplayResult);
const decodePlaybookVersion = Schema.decodeUnknownSync(AgyPlaybookVersion);
const decodePlaybookVersionsList = Schema.decodeUnknownSync(AgyPlaybookVersionsListInput);
const decodePlaybookSaveVersion = Schema.decodeUnknownSync(AgyPlaybookSaveVersionInput);
const decodePlaybookRollback = Schema.decodeUnknownSync(AgyPlaybookRollbackInput);
const decodePlaybookRollbackResult = Schema.decodeUnknownSync(AgyPlaybookRollbackResult);
const decodeTrigger = Schema.decodeUnknownSync(AgyBotTrigger);
const decodeTriggersList = Schema.decodeUnknownSync(AgyBotTriggersListInput);
const decodeTriggerUpsert = Schema.decodeUnknownSync(AgyBotTriggerUpsertInput);
const decodeTriggerDelete = Schema.decodeUnknownSync(AgyBotTriggerDeleteInput);
const decodeTriggerRunNow = Schema.decodeUnknownSync(AgyBotTriggerRunNowInput);
const decodeTriggerRunNowResult = Schema.decodeUnknownSync(AgyBotTriggerRunNowResult);
const decodeExecutionRecord = Schema.decodeUnknownSync(AgyBotExecutionRecord);
const decodeAuditList = Schema.decodeUnknownSync(AgyBotAuditListInput);
const decodeAuditListResult = Schema.decodeUnknownSync(AgyBotAuditListResult);
const decodeRunControl = Schema.decodeUnknownSync(AgyBotRunControlInput);
const decodeRunControlResult = Schema.decodeUnknownSync(AgyBotRunControlResult);
const decodeSpace = Schema.decodeUnknownSync(AgySpace);
const decodeSpaceArtifact = Schema.decodeUnknownSync(AgySpaceArtifact);
const decodeSpacesList = Schema.decodeUnknownSync(AgySpacesListInput);
const decodeSpaceGet = Schema.decodeUnknownSync(AgySpaceGetInput);
const decodeSpaceGetResult = Schema.decodeUnknownSync(AgySpaceGetResult);
const decodeSpaceUpsert = Schema.decodeUnknownSync(AgySpaceUpsertInput);
const decodeSpaceDelete = Schema.decodeUnknownSync(AgySpaceDeleteInput);
const decodeSpaceReadArtifact = Schema.decodeUnknownSync(AgySpaceReadArtifactInput);
const decodeSpaceWriteArtifact = Schema.decodeUnknownSync(AgySpaceWriteArtifactInput);
const decodeSpaceDeleteArtifact = Schema.decodeUnknownSync(AgySpaceDeleteArtifactInput);

describe("M3 Needs You & Conversational Auth Handoff schemas", () => {
  const baseNeedsYouItem = {
    id: "ny-1",
    kind: "auth_handoff" as const,
    source: "bot" as const,
    priority: "critical" as const,
    status: "open" as const,
    botId: SAMPLE_BOT_ID,
    swarmId: "swarm-1",
    memberName: "worker-1",
    threadId: SAMPLE_THREAD_ID,
    providerSessionId: "sess-1",
    requestId: "req-1",
    title: "Complete 2FA login",
    summary: "Bot paused at GitHub 2FA challenge",
    detail: "Approve the authenticator prompt in the embedded browser tab.",
    authHandoff: {
      handoffId: "handoff-1",
      reason: "2fa" as const,
      url: "https://github.com/sessions/two-factor",
      previewTabId: "tab-1",
      browserProfileId: "default",
      instructions: "Complete 2FA and click Resume.",
    },
    questionOptions: [{ id: "opt-1", label: "Proceed", description: "Continue after login" }],
    deliverableRef: {
      consolidationId: "cons-1",
      artifactPaths: ["docs/summary.md"],
      worktreeBranches: ["swarm/worker-1"],
    },
    quickActions: [
      {
        id: "act-1",
        label: "Open browser takeover",
        style: "primary" as const,
        actionType: "open_browser_takeover" as const,
      },
      {
        id: "act-2",
        label: "Resume after auth",
        style: "secondary" as const,
        actionType: "resume_after_auth" as const,
        payload: { handoffId: "handoff-1" },
      },
    ],
    createdAt: SAMPLE_TIME,
    updatedAt: SAMPLE_TIME,
    snoozedUntil: null,
  };

  it("round-trips Needs You items, deltas, subscribe, resolve, snooze, and reversible actions", () => {
    for (const kind of AGY_NEEDS_YOU_KINDS) {
      for (const priority of AGY_NEEDS_YOU_PRIORITIES) {
        const decoded = decodeNeedsYouItem({ ...baseNeedsYouItem, kind, priority });
        const encoded = encodeNeedsYouItem(decoded);
        expect(decodeNeedsYouItem(encoded)).toEqual(decoded);
      }
    }

    const delta = decodeNeedsYouDelta({
      seq: 7,
      fullSnapshot: false,
      upserts: [baseNeedsYouItem],
      removedIds: ["ny-old"],
      openCount: 3,
      criticalCount: 1,
    });
    expect(delta.seq).toBe(7);
    expect(delta.removedIds).toEqual(["ny-old"]);

    expect(decodeNeedsYouSubscribe({})).toEqual({});
    expect(decodeNeedsYouSubscribe({ includeHistory: true, historyLimit: 50 }).historyLimit).toBe(
      50,
    );

    const resolveInput = decodeNeedsYouResolve({
      itemId: "ny-1",
      actionType: "extend_budget_resume",
      decision: "acceptForSession",
      feedback: "Extend by 50k tokens",
      answers: { confirm: "yes" },
      instruction: "Continue with deploy check",
      modelSelection: SAMPLE_MODEL_SELECTION,
      budgetExtension: { addTokensPerRun: 50_000, addDailySpendUsd: 2.5 },
      handoffNote: "2FA done",
      payload: { source: "inbox" },
    });
    expect(resolveInput.budgetExtension?.addTokensPerRun).toBe(50_000);

    const resolveResult = decodeNeedsYouResolveResult({
      item: { ...baseNeedsYouItem, status: "resolved" },
      resolved: true,
      message: "Resumed after auth",
      previewTabId: "tab-1",
      dispatchedCommandId: "cmd-1",
    });
    expect(resolveResult.resolved).toBe(true);

    expect(decodeNeedsYouSnooze({ itemId: "ny-1", durationMinutes: 30 }).durationMinutes).toBe(30);
    expect(decodeNeedsYouSnooze({ itemId: "ny-1", snoozedUntil: SAMPLE_TIME }).snoozedUntil).toBe(
      SAMPLE_TIME,
    );
    expect(decodeNeedsYouItemAction({ itemId: "ny-1" }).itemId).toBe("ny-1");
    expect(decodeNeedsYouMutationResult({ item: baseNeedsYouItem }).item.id).toBe("ny-1");
  });

  it("rejects invalid Needs You snooze, member name, action type, and control-char profile IDs", () => {
    expect(() => decodeNeedsYouSnooze({ itemId: "ny-1" })).toThrow();
    expect(() => decodeNeedsYouSnooze({ itemId: "ny-1", durationMinutes: 0 })).toThrow();
    expect(() => decodeNeedsYouSnooze({ itemId: "ny-1", durationMinutes: 10_081 })).toThrow();
    expect(() => decodeNeedsYouItem({ ...baseNeedsYouItem, memberName: "BAD NAME!" })).toThrow();
    expect(() => decodeNeedsYouResolve({ itemId: "ny-1", actionType: "unknown_action" })).toThrow();
    expect(() =>
      decodeNeedsYouItem({
        ...baseNeedsYouItem,
        authHandoff: { ...baseNeedsYouItem.authHandoff, browserProfileId: "bad\u0000id" },
      }),
    ).toThrow();
    expect(() => decodeNeedsYouSubscribe({ historyLimit: 0 })).toThrow();
  });
});

describe("M3 Show Me v2 Workflow Steps & Playbook Versioning schemas", () => {
  const sampleStep = {
    action: "input" as const,
    url: "https://app.example.com/login",
    timestamp: SAMPLE_TIME,
    role: "textbox",
    ariaLabel: "Workspace slug",
    placeholder: "Enter workspace",
    dataTestId: "workspace-input",
    selector: 'input[name="workspace"]',
    text: "Workspace",
    event: "input" as const,
    value: "acme",
    checked: false,
    sensitiveRedacted: true,
    stepId: "step-1",
    enabled: true,
    label: "Fill workspace slug",
    parameterName: "workspace_slug",
    waitAfterMs: 250,
  };

  it("preserves all semantic Playwright locators on AgyWorkflowStep and validates versions/replays", () => {
    const step = decodeWorkflowStep(sampleStep);
    expect(step.dataTestId).toBe("workspace-input");
    expect(step.sensitiveRedacted).toBe(true);
    expect(step.parameterName).toBe("workspace_slug");

    const version = decodePlaybookVersion({
      id: "pbv-1",
      botId: SAMPLE_BOT_ID,
      playbookSlug: "deploy-staging",
      version: 2,
      title: "Deploy Staging",
      description: "Automated staging rollout",
      content: "# Deploy Staging\n1. Fill workspace slug",
      steps: [step],
      changeNote: "Parameterized workspace slug",
      createdBy: "user",
      createdAt: SAMPLE_TIME,
    });
    expect(version.steps).toHaveLength(1);
    expect(version.version).toBe(2);

    expect(
      decodePlaybookVersionsList({
        botId: SAMPLE_BOT_ID,
        playbookSlug: "deploy-staging",
        limit: 20,
      }).limit,
    ).toBe(20);
    expect(
      decodePlaybookSaveVersion({
        botId: SAMPLE_BOT_ID,
        playbookSlug: "deploy-staging",
        title: "Deploy Staging",
        content: "# Content",
        steps: [step],
        createdBy: "swarm_distill",
      }).createdBy,
    ).toBe("swarm_distill");
    expect(
      decodePlaybookRollback({
        botId: SAMPLE_BOT_ID,
        playbookSlug: "deploy-staging",
        targetVersion: 1,
      }).targetVersion,
    ).toBe(1);
    expect(
      decodePlaybookRollbackResult({ version, rolledBackFromVersion: 1 }).rolledBackFromVersion,
    ).toBe(1);
    expect(
      decodeWorkflowUpdateSteps({
        botId: SAMPLE_BOT_ID,
        playbookSlug: "deploy-staging",
        steps: [step],
      }).steps,
    ).toHaveLength(1);

    const replayInput = decodeWorkflowReplay({
      botId: SAMPLE_BOT_ID,
      playbookSlug: "deploy-staging",
      version: 2,
      parameters: { workspace_slug: "prod-eu" },
      resumeFromStepId: "step-1",
      previewTabId: "tab-replay-1",
    });
    expect(replayInput.parameters?.workspace_slug).toBe("prod-eu");

    const replayResult = decodeWorkflowReplayResult({
      runId: "replay-1",
      status: "waiting_human_auth",
      completedSteps: 1,
      totalSteps: 3,
      failedStepId: null,
      error: null,
      authHandoffId: "handoff-1",
      stepResults: [{ stepId: "step-1", status: "waiting_human_auth", durationMs: 420 }],
    });
    expect(replayResult.authHandoffId).toBe("handoff-1");
  });

  it("rejects invalid parameterName, waitAfterMs, and non-positive playbook versions", () => {
    expect(() => decodeWorkflowStep({ ...sampleStep, parameterName: "123-bad" })).toThrow();
    expect(() => decodeWorkflowStep({ ...sampleStep, waitAfterMs: 60_001 })).toThrow();
    expect(() =>
      decodePlaybookRollback({
        botId: SAMPLE_BOT_ID,
        playbookSlug: "deploy-staging",
        targetVersion: 0,
      }),
    ).toThrow();
  });
});

describe("M3 Cron/Event Triggers, Execution Audit Trail, and Run Control schemas", () => {
  it("validates all 5 discriminated trigger kinds and rejects kind/config mismatches", () => {
    const configs = [
      {
        kind: "cron" as const,
        expression: "0 9 * * 1-5",
        timezone: "UTC",
        misfire: "skip" as const,
      },
      {
        kind: "repo_change" as const,
        projectId: SAMPLE_PROJECT_ID,
        branchPattern: "main",
        pathGlobs: ["apps/server/**"],
        debounceSec: 30,
      },
      {
        kind: "pr_event" as const,
        projectId: SAMPLE_PROJECT_ID,
        events: ["opened" as const, "checks_failed" as const],
      },
      { kind: "bot_handoff" as const, fromBotIds: [SAMPLE_BOT_ID], tagFilter: "urgent" },
      { kind: "swarm_completed" as const, onlyWhenParticipating: true, originBotOnly: false },
    ];

    for (const config of configs) {
      const trigger = decodeTrigger({
        id: `trig-${config.kind}`,
        botId: SAMPLE_BOT_ID,
        name: `Trigger ${config.kind}`,
        enabled: true,
        kind: config.kind,
        prompt: "Inspect and report",
        playbookSlug: "triage",
        config,
        lastTriggeredAt: null,
        nextRunAt: SAMPLE_TIME,
        runCount: 0,
        lastStatus: null,
        lastError: null,
        createdAt: SAMPLE_TIME,
        updatedAt: SAMPLE_TIME,
      });
      expect(trigger.config.kind).toBe(config.kind);
    }

    expect(decodeTriggersList({ botId: SAMPLE_BOT_ID, enabledOnly: true }).enabledOnly).toBe(true);
    expect(
      decodeTriggerUpsert({
        botId: SAMPLE_BOT_ID,
        name: "Weekday triage",
        kind: "cron",
        prompt: "Summarize PRs",
        config: configs[0],
      }).kind,
    ).toBe("cron");
    expect(decodeTriggerDelete({ botId: SAMPLE_BOT_ID, triggerId: "trig-cron" }).triggerId).toBe(
      "trig-cron",
    );
    expect(decodeTriggerRunNow({ botId: SAMPLE_BOT_ID, triggerId: "trig-cron" }).triggerId).toBe(
      "trig-cron",
    );
    expect(
      decodeTriggerRunNowResult({
        trigger: decodeTrigger({
          id: "trig-cron",
          botId: SAMPLE_BOT_ID,
          name: "Weekday triage",
          enabled: true,
          kind: "cron",
          prompt: "Summarize PRs",
          playbookSlug: null,
          config: configs[0],
          lastTriggeredAt: SAMPLE_TIME,
          nextRunAt: SAMPLE_TIME,
          runCount: 1,
          lastStatus: "running",
          lastError: null,
          updatedAt: SAMPLE_TIME,
        }),
        executionId: "exec-1",
        threadId: SAMPLE_THREAD_ID,
      }).executionId,
    ).toBe("exec-1");

    // Mismatched trigger kind vs config.kind must fail.
    expect(() =>
      decodeTriggerUpsert({
        botId: SAMPLE_BOT_ID,
        name: "Bad mismatch",
        kind: "cron",
        prompt: "Run",
        config: configs[4],
      }),
    ).toThrow();

    // pr_event requires at least one event.
    expect(() =>
      decodeTriggerUpsert({
        botId: SAMPLE_BOT_ID,
        name: "Empty PR events",
        kind: "pr_event",
        prompt: "Run",
        config: { kind: "pr_event", projectId: SAMPLE_PROJECT_ID, events: [] },
      }),
    ).toThrow();
  });

  it("validates audit trail records, pagination, and run control pause/resume/redirect", () => {
    const record = decodeExecutionRecord({
      id: "exec-1",
      botId: SAMPLE_BOT_ID,
      threadId: SAMPLE_THREAD_ID,
      runId: "run-1",
      triggerKind: "cron",
      triggerLabel: "Daily triage",
      triggerId: "trig-cron",
      status: "completed",
      modelUsed: "claude-sonnet-4-5",
      failoverEvents: [
        { from: "claude-opus-4-6", to: "claude-sonnet-4-5", reason: "rate_limit", at: SAMPLE_TIME },
      ],
      toolsInvoked: [{ name: "git_diff", count: 3, errorCount: 0 }],
      tokensIn: 1200,
      tokensOut: 450,
      cachedTokens: 800,
      estimatedCostUsd: 0.042,
      durationMs: 4300,
      summary: "Reviewed 4 open PRs",
      error: null,
      startedAt: SAMPLE_TIME,
      finishedAt: SAMPLE_TIME,
    });
    expect(record.failoverEvents).toHaveLength(1);

    expect(
      decodeAuditList({
        botId: SAMPLE_BOT_ID,
        limit: 25,
        cursor: "2026-12-07T00:00:00.000Z",
        status: "completed",
        triggerKind: "cron",
      }).limit,
    ).toBe(25);
    expect(
      decodeAuditListResult({ records: [record], nextCursor: null, hasMore: false, total: 1 })
        .records,
    ).toHaveLength(1);

    expect(decodeRunControl({ botId: SAMPLE_BOT_ID, action: "pause" }).action).toBe("pause");
    expect(decodeRunControl({ botId: SAMPLE_BOT_ID, action: "resume" }).action).toBe("resume");
    expect(
      decodeRunControl({
        botId: SAMPLE_BOT_ID,
        action: "redirect",
        instruction: "Focus on flaky tests first",
        threadId: SAMPLE_THREAD_ID,
      }).instruction,
    ).toBe("Focus on flaky tests first");
    expect(
      decodeRunControlResult({
        botId: SAMPLE_BOT_ID,
        action: "pause",
        paused: true,
        threadId: SAMPLE_THREAD_ID,
        interruptedRun: true,
      }).paused,
    ).toBe(true);

    // Redirect without instruction must fail.
    expect(() => decodeRunControl({ botId: SAMPLE_BOT_ID, action: "redirect" })).toThrow();
    expect(() => decodeAuditList({ botId: SAMPLE_BOT_ID, limit: 101 })).toThrow();
  });
});

describe("M3 Shared Multi-Bot Spaces schemas", () => {
  const sampleSpace = {
    id: SAMPLE_SPACE_ID,
    name: "Release War Room",
    description: "Shared coordination room for release bots",
    icon: "rocket",
    projectIds: [SAMPLE_PROJECT_ID],
    memberBotIds: [SAMPLE_BOT_ID],
    sharedContext: "Freeze merges at 18:00 UTC.",
    artifactCount: 1,
    createdAt: SAMPLE_TIME,
    updatedAt: SAMPLE_TIME,
    archivedAt: null,
  };

  const sampleArtifact = {
    id: "art-1",
    spaceId: SAMPLE_SPACE_ID,
    relativePath: "reports/release-checklist.md",
    title: "Release Checklist",
    mimeType: "text/markdown",
    sizeBytes: 128,
    sha256: SAMPLE_SHA256,
    createdByBotId: SAMPLE_BOT_ID,
    createdBySwarmId: null,
    updatedAt: SAMPLE_TIME,
  };

  it("decodes spaces, artifacts, and all CRUD RPC inputs/results", () => {
    expect(decodeSpace(sampleSpace).id).toBe(SAMPLE_SPACE_ID);
    expect(decodeSpaceArtifact(sampleArtifact).relativePath).toBe("reports/release-checklist.md");
    expect(decodeSpacesList({ includeArchived: false, botId: SAMPLE_BOT_ID }).botId).toBe(
      SAMPLE_BOT_ID,
    );
    expect(decodeSpaceGet({ spaceId: SAMPLE_SPACE_ID }).spaceId).toBe(SAMPLE_SPACE_ID);
    expect(
      decodeSpaceGetResult({ space: sampleSpace, artifacts: [sampleArtifact] }).artifacts,
    ).toHaveLength(1);
    expect(
      decodeSpaceUpsert({
        id: SAMPLE_SPACE_ID,
        name: "Release War Room",
        memberBotIds: [SAMPLE_BOT_ID],
      }).name,
    ).toBe("Release War Room");
    expect(decodeSpaceDelete({ spaceId: SAMPLE_SPACE_ID, mode: "archive" }).mode).toBe("archive");
    expect(
      decodeSpaceReadArtifact({
        spaceId: SAMPLE_SPACE_ID,
        relativePath: "reports/release-checklist.md",
      }).relativePath,
    ).toBe("reports/release-checklist.md");
    expect(
      decodeSpaceWriteArtifact({
        spaceId: SAMPLE_SPACE_ID,
        relativePath: "reports/release-checklist.md",
        content: "# Release Checklist\n- [x] Verify tests",
        expectedSha256: SAMPLE_SHA256,
      }).expectedSha256,
    ).toBe(SAMPLE_SHA256);
    expect(
      decodeSpaceDeleteArtifact({
        spaceId: SAMPLE_SPACE_ID,
        relativePath: "reports/release-checklist.md",
      }).relativePath,
    ).toBe("reports/release-checklist.md");
  });

  it("rejects path traversal, leading slashes, backslashes, Windows drives/ADS/reserved names, and bad sha256 in space artifacts", () => {
    for (const badPath of [
      "../escape.md",
      "reports/../../secret.txt",
      "/etc/passwd",
      "reports/",
      "reports\\win.md",
      "./dot.md",
      "reports//double.md",
      "C:/Windows/win.ini",
      "C:evil.txt",
      "note.md:hiddenstream",
      "CON",
      "sub/NUL.txt",
      "sub/COM1.md",
      "trailing-dot.",
      "trailing-space /note.md",
      "bad\0null.md",
      "bad\nnewline.md",
    ]) {
      expect(() =>
        decodeSpaceWriteArtifact({
          spaceId: SAMPLE_SPACE_ID,
          relativePath: badPath,
          content: "bad",
        }),
      ).toThrow();
    }

    expect(() => decodeSpaceArtifact({ ...sampleArtifact, sha256: "not-a-sha256" })).toThrow();
    expect(() => decodeSpaceId("   ")).toThrow();
  });
});

describe("M5 Pillar 3 Bots × Swarm Unification contracts", () => {
  const decodeEscalateInput = Schema.decodeUnknownSync(AgyBotEscalateToSwarmInput);
  const decodeEscalateResult = Schema.decodeUnknownSync(AgyBotEscalateToSwarmResult);
  const decodeConsolidationStatus = Schema.decodeUnknownSync(AgySwarmConsolidationStatus);
  const decodeProposedMemory = Schema.decodeUnknownSync(AgySwarmConsolidationProposedMemory);
  const decodeProposedPlaybook = Schema.decodeUnknownSync(AgySwarmConsolidationProposedPlaybook);
  const decodeConsolidationTarget = Schema.decodeUnknownSync(AgySwarmConsolidationTarget);
  const decodeConsolidationProposal = Schema.decodeUnknownSync(AgySwarmConsolidationProposal);
  const decodeDistillInput = Schema.decodeUnknownSync(AgySwarmDistillLearningsInput);
  const decodeDistillResult = Schema.decodeUnknownSync(AgySwarmDistillLearningsResult);
  const decodeApplyTargetSelection = Schema.decodeUnknownSync(
    AgySwarmApplyLearningsTargetSelection,
  );
  const decodeApplyInput = Schema.decodeUnknownSync(AgySwarmApplyLearningsInput);
  const decodeApplyResult = Schema.decodeUnknownSync(AgySwarmApplyLearningsResult);
  const decodeNeedsYouItem = Schema.decodeUnknownSync(AgyNeedsYouItem);

  const sampleMemory = {
    tempId: "mem-prop-1",
    category: "learned_fact" as const,
    title: "Windows Vitest runs sequentially per worktree",
    content: "Always execute vp test run sequentially to avoid SQLite lock contention.",
    pinned: true,
    tags: ["windows", "vitest"],
    selected: true,
  };

  const samplePlaybook = {
    tempId: "pb-prop-1",
    slug: "swarm-verify-checklist",
    title: "Swarm Verification Checklist",
    description: "Run targeted tests, typecheck, and lint before landing.",
    content: "# Checklist\n1. Run targeted Vitest suites\n2. Run typecheck",
    selected: true,
  };

  const sampleTarget = {
    botId: SAMPLE_BOT_ID,
    botName: "Chief of Staff",
    proposedMemories: [sampleMemory],
    proposedPlaybooks: [samplePlaybook],
    artifactPaths: ["shared/m5-summary.md"],
  };

  const sampleProposal = {
    id: "cons-m5-1",
    swarmId: "swarm-m5-1",
    swarmTitle: "Unify Bots and Swarm",
    status: "pending" as const,
    generatedAt: SAMPLE_TIME,
    appliedAt: null,
    targets: [sampleTarget],
  };

  it("validates AgyBotEscalateToSwarmInput and AgyBotEscalateToSwarmResult", () => {
    const minimal = decodeEscalateInput({
      botId: SAMPLE_BOT_ID,
      sourceThreadId: SAMPLE_THREAD_ID,
    });
    expect(minimal.botId).toBe(SAMPLE_BOT_ID);
    expect(minimal.sourceThreadId).toBe(SAMPLE_THREAD_ID);
    expect(minimal.inheritMemory).toBeUndefined();

    const full = decodeEscalateInput({
      botId: SAMPLE_BOT_ID,
      sourceThreadId: SAMPLE_THREAD_ID,
      goal: "Investigate flaky CI pipeline and fix root cause across server and web",
      title: "CI Stabilization Swarm",
      strategy: "coordinator_specialists",
      kind: "teamwork",
      inheritMemory: true,
      inheritRecentMessages: 25,
      recruitBotIds: [SAMPLE_BOT_ID, BotId.make("bot-qa-1")],
      workspace: "worktree",
      projectId: SAMPLE_PROJECT_ID,
    });
    expect(full.strategy).toBe("coordinator_specialists");
    expect(full.kind).toBe("teamwork");
    expect(full.inheritRecentMessages).toBe(25);
    expect(full.workspace).toBe("worktree");

    expect(
      decodeEscalateInput({
        botId: SAMPLE_BOT_ID,
        sourceThreadId: SAMPLE_THREAD_ID,
        inheritRecentMessages: 0,
      }).inheritRecentMessages,
    ).toBe(0);
    expect(
      decodeEscalateInput({
        botId: SAMPLE_BOT_ID,
        sourceThreadId: SAMPLE_THREAD_ID,
        inheritRecentMessages: 50,
      }).inheritRecentMessages,
    ).toBe(50);

    expect(() =>
      decodeEscalateInput({
        botId: SAMPLE_BOT_ID,
        sourceThreadId: SAMPLE_THREAD_ID,
        inheritRecentMessages: -1,
      }),
    ).toThrow();
    expect(() =>
      decodeEscalateInput({
        botId: SAMPLE_BOT_ID,
        sourceThreadId: SAMPLE_THREAD_ID,
        inheritRecentMessages: 51,
      }),
    ).toThrow();
    expect(() =>
      decodeEscalateInput({
        botId: SAMPLE_BOT_ID,
        sourceThreadId: SAMPLE_THREAD_ID,
        title: "x".repeat(121),
      }),
    ).toThrow();
    expect(() =>
      decodeEscalateInput({
        botId: SAMPLE_BOT_ID,
        sourceThreadId: SAMPLE_THREAD_ID,
        goal: "x".repeat(8_193),
      }),
    ).toThrow();
    expect(() =>
      decodeEscalateInput({
        botId: SAMPLE_BOT_ID,
        sourceThreadId: SAMPLE_THREAD_ID,
        recruitBotIds: Array.from({ length: 21 }, (_, idx) => BotId.make(`bot-${idx}`)),
      }),
    ).toThrow();
    expect(() =>
      decodeEscalateInput({
        botId: SAMPLE_BOT_ID,
        sourceThreadId: SAMPLE_THREAD_ID,
        workspace: "branch",
      }),
    ).toThrow();

    const result = decodeEscalateResult({
      swarmId: "swarm-m5-1",
      coordinatorThreadId: ThreadId.make("thread-coord-1"),
      title: "CI Stabilization Swarm",
      strategy: "fanout_fanin",
      kind: "swarm",
      recruitedMembers: ["chief-1", "qa-reviewer"],
      inheritedMemoryCount: 4,
      inheritedMessageCount: 12,
    });
    expect(result.recruitedMembers).toEqual(["chief-1", "qa-reviewer"]);
    expect(result.inheritedMemoryCount).toBe(4);

    expect(() =>
      decodeEscalateResult({
        swarmId: "swarm-m5-1",
        coordinatorThreadId: ThreadId.make("thread-coord-1"),
        title: "Bad Member",
        strategy: "fanout_fanin",
        kind: "swarm",
        recruitedMembers: ["Invalid Uppercase"],
        inheritedMemoryCount: 0,
        inheritedMessageCount: 0,
      }),
    ).toThrow();
    expect(() =>
      decodeEscalateResult({
        swarmId: "swarm-m5-1",
        coordinatorThreadId: ThreadId.make("thread-coord-1"),
        title: "Bad Count",
        strategy: "fanout_fanin",
        kind: "swarm",
        recruitedMembers: [],
        inheritedMemoryCount: -1,
        inheritedMessageCount: 0,
      }),
    ).toThrow();
  });

  it("validates consolidation proposal, target, proposed memory/playbook, distill, and apply schemas", () => {
    expect(AGY_SWARM_CONSOLIDATION_STATUSES).toEqual(["pending", "applied", "dismissed"]);
    for (const status of AGY_SWARM_CONSOLIDATION_STATUSES) {
      expect(decodeConsolidationStatus(status)).toBe(status);
    }
    expect(() => decodeConsolidationStatus("archived")).toThrow();

    expect(decodeProposedMemory(sampleMemory).pinned).toBe(true);
    expect(decodeProposedPlaybook({ ...samplePlaybook, description: null }).description).toBeNull();
    expect(decodeConsolidationTarget(sampleTarget).artifactPaths).toEqual(["shared/m5-summary.md"]);

    const pendingProposal = decodeConsolidationProposal(sampleProposal);
    expect(pendingProposal.status).toBe("pending");
    expect(pendingProposal.appliedAt).toBeNull();

    const appliedProposal = decodeConsolidationProposal({
      ...sampleProposal,
      status: "applied",
      appliedAt: SAMPLE_TIME,
    });
    expect(appliedProposal.appliedAt).toBe(SAMPLE_TIME);

    expect(
      decodeConsolidationProposal({
        id: "cons-m5-2",
        swarmId: "swarm-m5-1",
        swarmTitle: "Optional appliedAt",
        status: "dismissed",
        generatedAt: SAMPLE_TIME,
        targets: [],
      }).appliedAt,
    ).toBeUndefined();

    expect(() =>
      decodeProposedMemory({
        ...sampleMemory,
        tags: Array.from({ length: 17 }, (_, idx) => `tag-${idx}`),
      }),
    ).toThrow();
    expect(() =>
      decodeProposedPlaybook({
        ...samplePlaybook,
        slug: "Invalid Slug!",
      }),
    ).toThrow();
    expect(() =>
      decodeConsolidationTarget({
        ...sampleTarget,
        artifactPaths: Array.from({ length: 101 }, (_, idx) => `file-${idx}.md`),
      }),
    ).toThrow();

    const distillIn = decodeDistillInput({
      threadId: SAMPLE_THREAD_ID,
      proposalId: "cons-m5-1",
      forceRegenerate: true,
      targetBotIds: [SAMPLE_BOT_ID],
      createNeedsYouCard: true,
    });
    expect(distillIn.forceRegenerate).toBe(true);
    expect(distillIn.createNeedsYouCard).toBe(true);

    const distillOut = decodeDistillResult({
      proposal: sampleProposal,
      needsYouItemId: "ny-cons-1",
      reused: false,
    });
    expect(distillOut.needsYouItemId).toBe("ny-cons-1");
    expect(distillOut.reused).toBe(false);
    expect(
      decodeDistillResult({
        proposal: sampleProposal,
        needsYouItemId: null,
        reused: true,
      }).needsYouItemId,
    ).toBeNull();

    const targetSelection = decodeApplyTargetSelection({
      botId: SAMPLE_BOT_ID,
      memories: [sampleMemory],
      playbooks: [samplePlaybook],
    });
    expect(targetSelection.memories).toHaveLength(1);

    const applyIn = decodeApplyInput({
      threadId: SAMPLE_THREAD_ID,
      proposalId: "cons-m5-1",
      targets: [targetSelection],
      dismiss: false,
    });
    expect(applyIn.proposalId).toBe("cons-m5-1");
    expect(decodeApplyInput({ proposalId: "cons-m5-1", dismiss: true }).dismiss).toBe(true);

    const applyOut = decodeApplyResult({
      proposal: { ...sampleProposal, status: "applied", appliedAt: SAMPLE_TIME },
      appliedMemoriesCount: 1,
      appliedPlaybooksCount: 1,
      updatedBotIds: [SAMPLE_BOT_ID],
    });
    expect(applyOut.appliedMemoriesCount).toBe(1);
    expect(applyOut.updatedBotIds).toEqual([SAMPLE_BOT_ID]);

    // Consolidation review deliverable card on AgyNeedsYouItem remains fully compatible.
    const reviewCard = decodeNeedsYouItem({
      id: "ny-cons-1",
      kind: "deliverable_review",
      source: "swarm",
      priority: "normal",
      status: "open",
      botId: SAMPLE_BOT_ID,
      swarmId: "swarm-m5-1",
      memberName: null,
      threadId: SAMPLE_THREAD_ID,
      providerSessionId: null,
      requestId: null,
      title: "Review Swarm learnings for 1 bot",
      summary: "1 memory and 1 playbook proposed from Unify Bots and Swarm.",
      detail: null,
      authHandoff: null,
      questionOptions: [],
      deliverableRef: {
        consolidationId: "cons-m5-1",
        artifactPaths: ["shared/m5-summary.md"],
      },
      quickActions: [
        {
          id: "apply",
          label: "Apply learnings",
          style: "primary",
          actionType: "apply_learnings",
          payload: { consolidationId: "cons-m5-1" },
        },
        {
          id: "dismiss",
          label: "Dismiss",
          style: "secondary",
          actionType: "dismiss",
        },
      ],
      createdAt: SAMPLE_TIME,
      updatedAt: SAMPLE_TIME,
      snoozedUntil: null,
    });
    expect(reviewCard.deliverableRef?.consolidationId).toBe("cons-m5-1");
  });
});
