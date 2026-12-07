import {
  AGY_BOT_PRESENCE_STATES,
  AGY_SWARM_STRATEGY_MODES,
  BotId,
  EnvironmentId,
  ProviderInstanceId,
  RunId,
  ThreadId,
  defaultAgyOperationalBudget,
  type AgyBotPresenceEntry,
  type AgyBotPresenceState,
  type AgyNeedsYouItem,
  type AgySwarmMember,
  type AgySwarmSnapshot,
  type AgySwarmTaskGraph,
  type AgySwarmTaskNode,
} from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import {
  SWARM_STRATEGY_PRESETS,
  botThreadOwners,
  computeBudgetUtilization,
  computeDagLayout,
  computeSwarmBudgetBurn,
  computeSwarmProgress,
  dedupeNeedsYouNotificationKeys,
  filterNeedsYouItems,
  getSwarmStrategyPreset,
  groupNeedsYouItems,
  resolveUnifiedBotPresence,
  sortHiveBots,
  sortNeedsYouItems,
  summarizeNeedsYouCounts,
  summarizePresenceCounts,
  threadNotificationBadgeKey,
  threadsOwnedByBot,
  withUnifiedBotPresence,
  type ScopedNeedsYouItem,
  type UnifiedBotFallbackThread,
  type WrappedNeedsYouItem,
} from "./selectors.ts";

const ENV_LOCAL = EnvironmentId.make("env:local");
const ENV_REMOTE = EnvironmentId.make("env:remote");
const PROVIDER_ID = ProviderInstanceId.make("provider-claude");
const BOT_A = BotId.make("bot:a");
const BOT_B = BotId.make("bot:b");

function makeServerPresence(overrides: Partial<AgyBotPresenceEntry> = {}): AgyBotPresenceEntry {
  return {
    botId: BOT_A,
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
    activeModelLabel: "Claude Sonnet",
    failoverActive: false,
    blockedReason: null,
    lastActivityAt: "2026-12-07T01:00:00.000Z",
    ...overrides,
  };
}

function makeThread(overrides: Partial<UnifiedBotFallbackThread> = {}): UnifiedBotFallbackThread {
  const id = overrides.id ?? ThreadId.make("thread:main");
  return {
    id,
    environmentId: ENV_LOCAL,
    lineage: {
      parentThreadId: null,
      relationshipToParent: null,
      rootThreadId: id,
    },
    delegatedFrom: null,
    hasPendingApprovals: false,
    hasPendingUserInput: false,
    pendingSubagentRequest: null,
    pendingGuestMessageCount: 0,
    runtime: null,
    blockedOnThreadWait: false,
    connectionPhase: "connected",
    remoteWorking: false,
    latestRun: null,
    lastVisitedAt: null,
    archivedAt: null,
    title: "Main thread",
    updatedAt: "2026-12-07T01:00:00.000Z",
    ...overrides,
  };
}

describe("resolveUnifiedBotPresence", () => {
  it("prefers server presence across all 6 states even when local fallback threads disagree", () => {
    const conflictingIdleThread = makeThread({
      id: ThreadId.make("thread:idle"),
      runtime: null,
    });

    const expectedLegacy: Record<AgyBotPresenceState, string> = {
      working: "working",
      thinking: "working",
      running_routine: "working",
      waiting_approval: "needs_approval",
      blocked: "error",
      idle: "idle",
    };

    for (const state of AGY_BOT_PRESENCE_STATES) {
      const serverPresence = makeServerPresence({
        state,
        currentTaskTitle: `Task in ${state}`,
        activeSwarmIds: state === "working" ? ["swarm-1", "swarm-2"] : [],
        activeRoutineId: state === "running_routine" ? "routine-1" : null,
        activeRoutineName: state === "running_routine" ? "Morning Sweep" : null,
        pendingNeedsYouCount: state === "waiting_approval" ? 3 : 0,
        blockedReason: state === "blocked" ? "Daily token cap exceeded" : null,
        budgetStatus: state === "blocked" ? "exceeded" : "ok",
      });

      const resolved = resolveUnifiedBotPresence({
        botId: BOT_A,
        serverPresence,
        threads: [conflictingIdleThread],
      });

      expect(resolved.source).toBe("server");
      expect(resolved.state).toBe(state);
      expect(resolved.legacyActivity).toBe(expectedLegacy[state]);
      expect(resolved.currentTaskTitle).toBe(`Task in ${state}`);
      if (state === "working") {
        expect(resolved.activeSwarmIds).toEqual(["swarm-1", "swarm-2"]);
        expect(resolved.activeThreadsCount).toBe(2);
      }
      if (state === "waiting_approval") {
        expect(resolved.pendingApprovalsCount).toBe(3);
      }
      if (state === "blocked") {
        expect(resolved.blockedReason).toBe("Daily token cap exceeded");
      }
    }
  });

  it("falls back to local thread shells for older remote servers without agyBotsSwarmV2", () => {
    const approvalThread = makeThread({
      id: ThreadId.make("thread:approval"),
      title: "Deploy production",
      hasPendingApprovals: true,
      updatedAt: "2026-12-07T02:00:00.000Z",
    });
    const questionThread = makeThread({
      id: ThreadId.make("thread:question"),
      title: "Pick target branch",
      hasPendingUserInput: true,
      updatedAt: "2026-12-07T01:30:00.000Z",
    });
    const workingThread = makeThread({
      id: ThreadId.make("thread:working"),
      title: "Fix tests",
      runtime: {
        status: "running",
        activeRunId: RunId.make("run:1"),
        providerInstanceId: PROVIDER_ID,
        providerName: "Claude",
        lastError: null,
        updatedAt: "2026-12-07T02:10:00.000Z",
      },
    });
    const thinkingThread = makeThread({
      id: ThreadId.make("thread:thinking"),
      title: "Booting provider",
      runtime: {
        status: "preparing",
        activeRunId: RunId.make("run:2"),
        providerInstanceId: PROVIDER_ID,
        providerName: "Claude",
        lastError: null,
        updatedAt: "2026-12-07T02:05:00.000Z",
      },
    });
    const failedUnseenThread = makeThread({
      id: ThreadId.make("thread:failed"),
      title: "Broken build",
      runtime: {
        status: "failed",
        activeRunId: null,
        providerInstanceId: PROVIDER_ID,
        providerName: "Claude",
        lastError: "Rate limited by upstream",
        lastErrorClass: "usage_limit",
        updatedAt: "2026-12-07T02:01:00.000Z",
      },
      latestRun: {
        runId: RunId.make("run:3"),
        status: "failed",
        requestedAt: "2026-12-07T02:00:00.000Z",
        startedAt: "2026-12-07T02:00:00.000Z",
        completedAt: "2026-12-07T02:01:00.000Z",
        assistantMessageId: null,
      },
    });
    const archivedApprovalThread = makeThread({
      id: ThreadId.make("thread:archived"),
      hasPendingApprovals: true,
      archivedAt: "2026-12-07T00:10:00.000Z",
    });

    const waitingApproval = resolveUnifiedBotPresence({
      botId: BOT_A,
      threads: [workingThread, approvalThread, questionThread],
    });
    expect(waitingApproval.source).toBe("fallback");
    expect(waitingApproval.state).toBe("waiting_approval");
    expect(waitingApproval.legacyActivity).toBe("needs_approval");
    expect(waitingApproval.pendingApprovalsCount).toBe(1);
    expect(waitingApproval.pendingQuestionsCount).toBe(1);
    expect(waitingApproval.pendingNeedsYouCount).toBe(2);
    expect(waitingApproval.activeThreadId).toBe(approvalThread.id);
    expect(waitingApproval.currentTaskTitle).toBe("Deploy production");
    expect(waitingApproval.lastActivityAt).toBe("2026-12-07T02:10:00.000Z");

    const waitingQuestionOnly = resolveUnifiedBotPresence({
      botId: BOT_A,
      threads: [questionThread],
    });
    expect(waitingQuestionOnly.state).toBe("waiting_approval");
    expect(waitingQuestionOnly.legacyActivity).toBe("needs_input");
    expect(waitingQuestionOnly.pendingNeedsYouCount).toBe(1);

    const working = resolveUnifiedBotPresence({
      botId: BOT_A,
      threads: [thinkingThread, workingThread],
    });
    expect(working.state).toBe("working");
    expect(working.activeThreadId).toBe(workingThread.id);
    expect(working.activeThreadsCount).toBe(2);

    const thinking = resolveUnifiedBotPresence({
      botId: BOT_A,
      threads: [thinkingThread],
    });
    expect(thinking.state).toBe("thinking");
    expect(thinking.legacyActivity).toBe("working");

    const blocked = resolveUnifiedBotPresence({
      botId: BOT_A,
      threads: [failedUnseenThread],
    });
    expect(blocked.state).toBe("blocked");
    expect(blocked.legacyActivity).toBe("error");
    expect(blocked.blockedReason).toBe("Rate limited by upstream");

    const idle = resolveUnifiedBotPresence({
      botId: BOT_A,
      threads: [archivedApprovalThread],
      fallbackUpdatedAt: "2026-12-06T12:00:00.000Z",
    });
    expect(idle.state).toBe("idle");
    expect(idle.pendingNeedsYouCount).toBe(0);
    expect(idle.lastActivityAt).toBe("2026-12-06T12:00:00.000Z");
  });

  it("traces delegated cross-environment threads with withUnifiedBotPresence", () => {
    const mainThread = makeThread({
      id: ThreadId.make("thread:bot-a-main"),
      environmentId: ENV_LOCAL,
    });
    const subagentThread = makeThread({
      id: ThreadId.make("thread:bot-a-sub"),
      environmentId: ENV_LOCAL,
      lineage: {
        parentThreadId: mainThread.id,
        relationshipToParent: "subagent",
        rootThreadId: mainThread.id,
      },
    });
    const remoteDelegated = makeThread({
      id: ThreadId.make("thread:remote-work"),
      environmentId: ENV_REMOTE,
      delegatedFrom: {
        environmentId: ENV_LOCAL,
        threadId: subagentThread.id,
        title: "Delegated task",
      },
      runtime: {
        status: "running",
        activeRunId: RunId.make("run:remote"),
        providerInstanceId: PROVIDER_ID,
        providerName: "Claude",
        lastError: null,
        updatedAt: "2026-12-07T03:00:00.000Z",
      },
    });
    const botA = {
      id: BOT_A,
      environmentId: ENV_LOCAL,
      mainThreadId: mainThread.id,
      updatedAt: "2026-12-07T00:00:00.000Z",
    };
    const botB = {
      id: BOT_B,
      environmentId: ENV_LOCAL,
      mainThreadId: null,
      updatedAt: "2026-12-07T00:00:00.000Z",
    };

    const owners = botThreadOwners([botA, botB], [mainThread, subagentThread, remoteDelegated]);
    expect(owners.size).toBe(3);
    expect(threadsOwnedByBot(botA, [mainThread, subagentThread, remoteDelegated])).toHaveLength(3);

    const serverMap = new Map<BotId, AgyBotPresenceEntry>([
      [BOT_B, makeServerPresence({ botId: BOT_B, state: "running_routine" })],
    ]);
    const resolved = withUnifiedBotPresence([botA, botB], {
      serverPresenceByBotId: serverMap,
      threads: [mainThread, subagentThread, remoteDelegated],
    });

    expect(resolved[0]?.presence.source).toBe("fallback");
    expect(resolved[0]?.presence.state).toBe("working");
    expect(resolved[1]?.presence.source).toBe("server");
    expect(resolved[1]?.presence.state).toBe("running_routine");
  });
});

describe("sortHiveBots", () => {
  it("orders deterministically: waiting_approval > blocked > active > idle > archived", () => {
    const input = [
      {
        id: "archived-old",
        name: "Zed Archived",
        archivedAt: "2026-12-01T00:00:00.000Z",
        presence: makeServerPresence({ state: "waiting_approval", pendingNeedsYouCount: 5 }),
      },
      {
        id: "idle-b",
        name: "Beta Idle",
        archivedAt: null,
        presence: makeServerPresence({
          state: "idle",
          lastActivityAt: "2026-12-07T01:00:00.000Z",
        }),
      },
      {
        id: "idle-a",
        name: "Alpha Idle",
        archivedAt: null,
        presence: makeServerPresence({
          state: "idle",
          lastActivityAt: "2026-12-07T01:00:00.000Z",
        }),
      },
      {
        id: "thinking-older",
        name: "Thinking Bot",
        archivedAt: null,
        presence: makeServerPresence({
          state: "thinking",
          lastActivityAt: "2026-12-07T02:00:00.000Z",
        }),
      },
      {
        id: "routine-mid",
        name: "Routine Bot",
        archivedAt: null,
        presence: makeServerPresence({
          state: "running_routine",
          lastActivityAt: "2026-12-07T03:00:00.000Z",
        }),
      },
      {
        id: "working-newest",
        name: "Working Bot",
        archivedAt: null,
        presence: makeServerPresence({
          state: "working",
          lastActivityAt: "2026-12-07T04:00:00.000Z",
        }),
      },
      {
        id: "blocked-1",
        name: "Blocked Bot",
        archivedAt: null,
        presence: makeServerPresence({
          state: "blocked",
          lastActivityAt: "2026-12-07T01:00:00.000Z",
        }),
      },
      {
        id: "approval-1",
        name: "Approval Single",
        archivedAt: null,
        presence: makeServerPresence({
          state: "waiting_approval",
          pendingNeedsYouCount: 1,
          lastActivityAt: "2026-12-07T05:00:00.000Z",
        }),
      },
      {
        id: "approval-3",
        name: "Approval Multi",
        archivedAt: null,
        presence: makeServerPresence({
          state: "waiting_approval",
          pendingNeedsYouCount: 3,
          lastActivityAt: "2026-12-07T01:00:00.000Z",
        }),
      },
      {
        id: "archived-new",
        name: "Ada Archived",
        archivedAt: "2026-12-05T00:00:00.000Z",
        presence: makeServerPresence({ state: "idle" }),
      },
    ] as const;

    const snapshot = [...input];
    const sorted = sortHiveBots(input);

    // Input array is never mutated.
    expect(input).toEqual(snapshot);

    expect(sorted.map((item) => item.id)).toEqual([
      "approval-3",
      "approval-1",
      "blocked-1",
      "working-newest",
      "routine-mid",
      "thinking-older",
      "idle-a",
      "idle-b",
      "archived-new",
      "archived-old",
    ]);
  });

  it("supports flat presence entries directly", () => {
    const sorted = sortHiveBots([
      { ...makeServerPresence({ state: "idle" }), name: "Quiet" },
      { ...makeServerPresence({ state: "blocked" }), name: "Stuck" },
      { ...makeServerPresence({ state: "working" }), name: "Busy" },
    ]);
    expect(sorted.map((item) => item.name)).toEqual(["Stuck", "Busy", "Quiet"]);
  });
});

describe("summarizePresenceCounts", () => {
  it("counts all 6 states, active, attention, paused, and skips archived bots", () => {
    const summary = summarizePresenceCounts([
      makeServerPresence({ state: "working" }),
      makeServerPresence({ state: "thinking" }),
      makeServerPresence({ state: "running_routine" }),
      makeServerPresence({ state: "waiting_approval", pendingNeedsYouCount: 2 }),
      makeServerPresence({ state: "blocked", paused: true, pendingNeedsYouCount: 1 }),
      makeServerPresence({ state: "idle", paused: true }),
      {
        archivedAt: "2026-12-01T00:00:00.000Z",
        presence: makeServerPresence({ state: "working", pendingNeedsYouCount: 9 }),
      },
    ]);

    expect(summary).toEqual({
      total: 6,
      active: 3,
      attention: 2,
      paused: 2,
      pendingNeedsYouTotal: 3,
      byState: {
        working: 1,
        thinking: 1,
        running_routine: 1,
        waiting_approval: 1,
        blocked: 1,
        idle: 1,
      },
    });
  });
});

describe("computeBudgetUtilization", () => {
  const zeroUsage = {
    dailyTokensUsed: 0,
    dailySpendUsd: 0,
    activeRunTokensUsed: 0,
    activeRunTurnsUsed: 0,
    activeRunDurationSec: 0,
  };

  it("returns ok with null percent when no budget caps are configured", () => {
    const result = computeBudgetUtilization(defaultAgyOperationalBudget(), {
      ...zeroUsage,
      dailyTokensUsed: 250_000,
      dailySpendUsd: 4.5,
    });
    expect(result.status).toBe("ok");
    expect(result.hasConfiguredLimit).toBe(false);
    expect(result.maxPercent).toBeNull();
    expect(result.clampedMaxPercent).toBeNull();
    expect(result.limitingDimension).toBeNull();
  });

  it("handles floating-point warning threshold ratios (0.24 / 0.30 = 80%) and below-threshold ok", () => {
    const budget = defaultAgyOperationalBudget({
      maxDailySpendUsd: 0.3,
      warningThresholdPct: 80,
    });

    const atWarning = computeBudgetUtilization(budget, {
      ...zeroUsage,
      dailySpendUsd: 0.24,
    });
    expect(atWarning.status).toBe("warning");
    expect(atWarning.maxPercent).toBe(80);
    expect(atWarning.limitingDimension).toBe("dailySpendUsd");

    const belowWarning = computeBudgetUtilization(budget, {
      ...zeroUsage,
      dailySpendUsd: 0.23,
    });
    expect(belowWarning.status).toBe("ok");
    expect(belowWarning.maxPercent).toBe(76.67);
  });

  it("detects exceeded overshoot, clamps progress bar to 100, and sanitizes negative/NaN usage", () => {
    const budget = defaultAgyOperationalBudget({
      maxTokensPerRun: 10_000,
      maxTurnsPerRun: 10,
      maxDurationSec: 300,
      maxDailyTokens: 100_000,
      maxDailySpendUsd: 20,
      warningThresholdPct: 80,
    });

    const exceeded = computeBudgetUtilization(budget, {
      dailyTokensUsed: 85_000,
      dailySpendUsd: Number.NaN,
      activeRunTokensUsed: 15_000,
      activeRunTurnsUsed: -5,
      activeRunDurationSec: 150,
    });

    expect(exceeded.status).toBe("exceeded");
    expect(exceeded.hasConfiguredLimit).toBe(true);
    expect(exceeded.limitingDimension).toBe("runTokens");
    expect(exceeded.maxPercent).toBe(150);
    expect(exceeded.clampedMaxPercent).toBe(100);
    expect(exceeded.dimensions.runTokens.status).toBe("exceeded");
    expect(exceeded.dimensions.dailyTokens.status).toBe("warning");
    expect(exceeded.dimensions.dailySpendUsd.used).toBe(0);
    expect(exceeded.dimensions.runTurns.used).toBe(0);
    expect(exceeded.dimensions.runDurationSec.percent).toBe(50);
  });
});

function makeNeedsYouItem(overrides: Partial<AgyNeedsYouItem> = {}): AgyNeedsYouItem {
  return {
    id: "ny-1",
    kind: "approval",
    source: "bot",
    priority: "normal",
    status: "open",
    botId: BOT_A,
    swarmId: null,
    memberName: null,
    threadId: ThreadId.make("thread-1"),
    providerSessionId: null,
    requestId: null,
    title: "Approve shell command",
    summary: "Run database migration",
    detail: null,
    authHandoff: null,
    questionOptions: [],
    deliverableRef: null,
    quickActions: [],
    createdAt: "2026-12-07T01:00:00.000Z",
    updatedAt: "2026-12-07T01:00:00.000Z",
    snoozedUntil: null,
    ...overrides,
  };
}

describe("sortNeedsYouItems", () => {
  it("orders by critical > high > normal, newest createdAt desc, then id and environmentId asc", () => {
    const items: ScopedNeedsYouItem[] = [
      {
        ...makeNeedsYouItem({
          id: "ny-normal-old",
          priority: "normal",
          createdAt: "2026-12-07T01:00:00.000Z",
        }),
        environmentId: ENV_LOCAL,
      },
      {
        ...makeNeedsYouItem({
          id: "ny-high-b",
          priority: "high",
          createdAt: "2026-12-07T02:00:00.000Z",
        }),
        environmentId: ENV_LOCAL,
      },
      {
        ...makeNeedsYouItem({
          id: "ny-high-a",
          priority: "high",
          createdAt: "2026-12-07T02:00:00.000Z",
        }),
        environmentId: ENV_LOCAL,
      },
      {
        ...makeNeedsYouItem({
          id: "ny-critical-old",
          priority: "critical",
          createdAt: "2026-12-07T00:30:00.000Z",
        }),
        environmentId: ENV_REMOTE,
      },
      {
        ...makeNeedsYouItem({
          id: "ny-critical-new",
          priority: "critical",
          createdAt: "2026-12-07T03:00:00.000Z",
        }),
        environmentId: ENV_REMOTE,
      },
      {
        ...makeNeedsYouItem({
          id: "ny-critical-new",
          priority: "critical",
          createdAt: "2026-12-07T03:00:00.000Z",
        }),
        environmentId: ENV_LOCAL,
      },
    ];

    const originalOrder = items.map((entry) => `${entry.environmentId}:${entry.id}`);
    const sorted = sortNeedsYouItems(items);

    expect(items.map((entry) => `${entry.environmentId}:${entry.id}`)).toEqual(originalOrder);
    expect(sorted.map((entry) => `${entry.environmentId}:${entry.id}`)).toEqual([
      `${ENV_LOCAL}:ny-critical-new`,
      `${ENV_REMOTE}:ny-critical-new`,
      `${ENV_REMOTE}:ny-critical-old`,
      `${ENV_LOCAL}:ny-high-a`,
      `${ENV_LOCAL}:ny-high-b`,
      `${ENV_LOCAL}:ny-normal-old`,
    ]);
  });

  it("handles invalid createdAt timestamps cleanly without destabilizing sort order", () => {
    const valid = makeNeedsYouItem({ id: "ny-valid", createdAt: "2026-12-07T01:00:00.000Z" });
    const invalid = makeNeedsYouItem({ id: "ny-invalid", createdAt: "not-a-date" });
    expect(sortNeedsYouItems([invalid, valid]).map((item) => item.id)).toEqual([
      "ny-valid",
      "ny-invalid",
    ]);
  });
});

describe("filterNeedsYouItems, groupNeedsYouItems, and summarizeNeedsYouCounts", () => {
  const wrappedItems: WrappedNeedsYouItem[] = [
    {
      environmentId: ENV_LOCAL,
      item: makeNeedsYouItem({
        id: "ny-approval",
        kind: "approval",
        source: "bot",
        priority: "high",
        status: "open",
        botId: BOT_A,
        title: "Approve git push",
        createdAt: "2026-12-07T03:00:00.000Z",
      }),
    },
    {
      environmentId: ENV_LOCAL,
      item: makeNeedsYouItem({
        id: "ny-auth",
        kind: "auth_handoff",
        source: "bot",
        priority: "critical",
        status: "open",
        botId: BOT_A,
        title: "Complete GitHub 2FA",
        summary: "Browser takeover needed",
        createdAt: "2026-12-07T02:00:00.000Z",
      }),
    },
    {
      environmentId: ENV_REMOTE,
      item: makeNeedsYouItem({
        id: "ny-question",
        kind: "question",
        source: "swarm",
        priority: "high",
        status: "open",
        botId: null,
        swarmId: "swarm-1",
        memberName: "worker-1",
        title: "Pick migration strategy",
        createdAt: "2026-12-07T04:00:00.000Z",
      }),
    },
    {
      environmentId: ENV_REMOTE,
      item: makeNeedsYouItem({
        id: "ny-failure",
        kind: "failure_alert",
        source: "bot",
        priority: "critical",
        status: "open",
        botId: BOT_B,
        swarmId: "swarm-1",
        title: "Daily budget exceeded",
        createdAt: "2026-12-07T01:00:00.000Z",
      }),
    },
    {
      environmentId: ENV_LOCAL,
      item: makeNeedsYouItem({
        id: "ny-deliverable",
        kind: "deliverable_review",
        source: "space",
        priority: "normal",
        status: "open",
        botId: BOT_B,
        title: "Review release summary",
        createdAt: "2026-12-07T05:00:00.000Z",
      }),
    },
    {
      environmentId: ENV_LOCAL,
      item: makeNeedsYouItem({
        id: "ny-snoozed",
        kind: "approval",
        source: "bot",
        priority: "critical",
        status: "snoozed",
        botId: BOT_A,
        snoozedUntil: "2026-12-07T08:00:00.000Z",
        title: "Snoozed approval",
        createdAt: "2026-12-07T06:00:00.000Z",
      }),
    },
    {
      environmentId: ENV_LOCAL,
      item: makeNeedsYouItem({
        id: "ny-resolved",
        kind: "question",
        source: "bot",
        priority: "high",
        status: "resolved",
        botId: BOT_A,
        title: "Already answered",
        createdAt: "2026-12-07T00:10:00.000Z",
      }),
    },
    {
      environmentId: ENV_REMOTE,
      item: makeNeedsYouItem({
        id: "ny-dismissed",
        kind: "failure_alert",
        source: "swarm",
        priority: "normal",
        status: "dismissed",
        botId: null,
        swarmId: "swarm-2",
        title: "Dismissed alert",
        createdAt: "2026-12-07T00:05:00.000Z",
      }),
    },
  ];

  it("groups multi-env wrapped items by status bucket and kind and summarizes actionable counts", () => {
    const grouped = groupNeedsYouItems(wrappedItems);

    expect(grouped.byStatus.open.map((entry) => entry.item.id)).toEqual([
      "ny-auth",
      "ny-failure",
      "ny-question",
      "ny-approval",
      "ny-deliverable",
    ]);
    expect(grouped.byStatus.snoozed.map((entry) => entry.item.id)).toEqual(["ny-snoozed"]);
    expect(grouped.byStatus.history.map((entry) => entry.item.id)).toEqual([
      "ny-resolved",
      "ny-dismissed",
    ]);

    expect(grouped.byKind.approval.map((entry) => entry.item.id)).toEqual([
      "ny-snoozed",
      "ny-approval",
    ]);
    expect(grouped.openByKind.approval.map((entry) => entry.item.id)).toEqual(["ny-approval"]);
    expect(grouped.openByKind.question.map((entry) => entry.item.id)).toEqual(["ny-question"]);
    expect(grouped.openByKind.auth_handoff.map((entry) => entry.item.id)).toEqual(["ny-auth"]);
    expect(grouped.openByKind.failure_alert.map((entry) => entry.item.id)).toEqual(["ny-failure"]);
    expect(grouped.openByKind.deliverable_review.map((entry) => entry.item.id)).toEqual([
      "ny-deliverable",
    ]);

    expect(grouped.counts).toEqual({
      open: 5,
      critical: 2,
      high: 2,
      snoozed: 1,
      history: 2,
      approvals: 1,
      questions: 1,
      authHandoffs: 1,
      failures: 1,
      deliverables: 1,
      byBot: {
        [BOT_A]: 2,
        [BOT_B]: 2,
      },
      bySwarm: {
        "swarm-1": 2,
      },
    });
    expect(summarizeNeedsYouCounts(wrappedItems)).toEqual(grouped.counts);
  });

  it("filters by status bucket, environment, bot, swarm, kind, and case-insensitive search query", () => {
    expect(
      filterNeedsYouItems(wrappedItems, { bucket: "history" }).map((entry) => entry.item.id),
    ).toEqual(["ny-resolved", "ny-dismissed"]);
    expect(
      filterNeedsYouItems(wrappedItems, { environmentId: ENV_REMOTE, bucket: "open" }).map(
        (entry) => entry.item.id,
      ),
    ).toEqual(["ny-question", "ny-failure"]);
    expect(
      filterNeedsYouItems(wrappedItems, { swarmId: "swarm-1", bucket: "open" }).map(
        (entry) => entry.item.id,
      ),
    ).toEqual(["ny-question", "ny-failure"]);
    expect(
      filterNeedsYouItems(wrappedItems, { query: "takeover" }).map((entry) => entry.item.id),
    ).toEqual(["ny-auth"]);
    expect(
      filterNeedsYouItems(wrappedItems, { botId: BOT_B, kind: "deliverable_review" }).map(
        (entry) => entry.item.id,
      ),
    ).toEqual(["ny-deliverable"]);
  });
});

describe("dedupeNeedsYouNotificationKeys", () => {
  it("deduplicates thread-backed approvals/questions against pending thread keys while keeping distinct alerts and cross-env items", () => {
    const thread1 = ThreadId.make("thread-1");
    const thread2 = ThreadId.make("thread-2");

    const items: ScopedNeedsYouItem[] = [
      // Overlaps with pending thread notification on (ENV_LOCAL, thread1).
      {
        ...makeNeedsYouItem({
          id: "ny-overlap-approval",
          kind: "approval",
          priority: "high",
          threadId: thread1,
          requestId: "req-1",
        }),
        environmentId: ENV_LOCAL,
      },
      // Duplicate emission of the same request on ENV_REMOTE — must collapse to 1, separate from ENV_LOCAL.
      {
        ...makeNeedsYouItem({
          id: "ny-remote-1",
          kind: "approval",
          priority: "high",
          threadId: thread1,
          requestId: "req-1",
          createdAt: "2026-12-07T02:00:00.000Z",
        }),
        environmentId: ENV_REMOTE,
      },
      {
        ...makeNeedsYouItem({
          id: "ny-remote-1-dup",
          kind: "approval",
          priority: "normal",
          threadId: thread1,
          requestId: "req-1",
          createdAt: "2026-12-07T01:00:00.000Z",
        }),
        environmentId: ENV_REMOTE,
      },
      // Auth handoff on the SAME thread as a pending thread notification stays distinct.
      {
        ...makeNeedsYouItem({
          id: "ny-handoff",
          kind: "auth_handoff",
          priority: "critical",
          threadId: thread1,
          authHandoff: {
            handoffId: "ho-1",
            reason: "2fa",
            url: "https://example.com/2fa",
            previewTabId: "tab-1",
            browserProfileId: "default",
            instructions: "Complete 2FA",
          },
        }),
        environmentId: ENV_LOCAL,
      },
      // Snoozed and resolved items must never contribute to the badge.
      {
        ...makeNeedsYouItem({
          id: "ny-snoozed",
          kind: "failure_alert",
          status: "snoozed",
          threadId: thread2,
        }),
        environmentId: ENV_LOCAL,
      },
      {
        ...makeNeedsYouItem({
          id: "ny-resolved",
          kind: "deliverable_review",
          status: "resolved",
          threadId: thread2,
        }),
        environmentId: ENV_LOCAL,
      },
    ];

    const result = dedupeNeedsYouNotificationKeys(items, [
      { environmentId: ENV_LOCAL, threadId: thread1 },
      `${ENV_LOCAL}:${thread2}`,
    ]);

    expect(result.combinedKeys).toEqual([
      `thread:${ENV_LOCAL}:${thread1}`,
      `thread:${ENV_LOCAL}:${thread2}`,
      `handoff:${ENV_LOCAL}:ho-1`,
      `thread:${ENV_REMOTE}:${thread1}`,
    ]);
    expect(result.badgeCount).toBe(4);
    expect(result.distinctItems.map((entry) => entry.id)).toEqual(["ny-handoff", "ny-remote-1"]);

    // Even without passing pendingThreadKeys, approval/question items emit canonical
    // `thread:<env>:<threadId>` keys matching threadNotificationBadgeKey so independent
    // badge sources deduplicate overlapping approvals to 1.
    const standalone = dedupeNeedsYouNotificationKeys([items[0]!]);
    expect(standalone.itemKeys).toEqual([threadNotificationBadgeKey(ENV_LOCAL, thread1)]);
    const union = new Set([threadNotificationBadgeKey(ENV_LOCAL, thread1), ...standalone.itemKeys]);
    expect(union.size).toBe(1);
  });
});

function makeTaskNode(
  overrides: Partial<AgySwarmTaskNode> & Pick<AgySwarmTaskNode, "id">,
): AgySwarmTaskNode {
  return {
    title: `Task ${overrides.id}`,
    status: "pending",
    owner: null,
    dependsOn: [],
    owns: [],
    ...overrides,
  };
}

function makeSwarmMember(
  overrides: Partial<AgySwarmMember> & Pick<AgySwarmMember, "name">,
): AgySwarmMember {
  return {
    threadId: ThreadId.make(`thread-${overrides.name}`),
    role: overrides.name === "coordinator" ? "coordinator" : "worker",
    addedBy: "coordinator",
    instanceId: null,
    model: null,
    workspace: "inherit",
    channels: ["main"],
    brief: null,
    createdAt: "2026-12-07T12:00:00.000Z",
    killedAt: null,
    lastReadSeq: 0,
    lastPostSeq: null,
    state: "waiting",
    activity: null,
    ...overrides,
  };
}

function makeSwarmSnapshot(overrides: Partial<AgySwarmSnapshot> = {}): AgySwarmSnapshot {
  return {
    id: "swarm-test",
    kind: "swarm",
    title: "Test Swarm",
    coordinatorThreadId: ThreadId.make("thread-coord"),
    createdAt: "2026-12-07T12:00:00.000Z",
    doneAt: null,
    plan: null,
    channels: [{ name: "main", topic: "", createdBy: "coordinator", archived: false }],
    members: [makeSwarmMember({ name: "coordinator", role: "coordinator" })],
    posts: [],
    head: 0,
    ...overrides,
  };
}

describe("SWARM_STRATEGY_PRESETS and getSwarmStrategyPreset", () => {
  it("covers all 4 Swarm v2 strategy modes with rich metadata", () => {
    expect(SWARM_STRATEGY_PRESETS.map((preset) => preset.mode)).toEqual([
      ...AGY_SWARM_STRATEGY_MODES,
    ]);
    for (const mode of AGY_SWARM_STRATEGY_MODES) {
      const preset = getSwarmStrategyPreset(mode);
      expect(preset.mode).toBe(mode);
      expect(preset.label.length).toBeGreaterThan(0);
      expect(preset.shortDescription.length).toBeGreaterThan(0);
      expect(preset.defaultStages.length).toBeGreaterThanOrEqual(3);
      expect(preset.roleTemplates.length).toBeGreaterThanOrEqual(3);
      expect(preset.providerDiversityHint.length).toBeGreaterThan(0);
    }
    expect(getSwarmStrategyPreset("staged_pipeline").recommendedKind).toBe("teamwork");
    expect(getSwarmStrategyPreset("adversarial").recommendedKind).toBe("boost");
  });
});

describe("computeDagLayout", () => {
  it("returns empty layout for an empty task graph", () => {
    const layout = computeDagLayout({ nodes: [], ownershipConflicts: [], progressPercent: 0 });
    expect(layout.nodes).toEqual([]);
    expect(layout.edges).toEqual([]);
    expect(layout.layers).toEqual([]);
    expect(layout.width).toBe(0);
    expect(layout.height).toBe(0);
    expect(layout.hasCycle).toBe(false);
    expect(layout.cycleNodeIds).toEqual([]);
    expect(layout.criticalPathIds).toEqual([]);
  });

  it("computes deterministic topological ranks, coordinates, critical path, blocking edges, and conflicts", () => {
    const dag: AgySwarmTaskGraph = {
      nodes: [
        makeTaskNode({ id: "d", status: "pending", dependsOn: ["b", "c", "missing-dep"] }),
        makeTaskNode({ id: "c", status: "in_progress", dependsOn: ["a", "a"] }),
        makeTaskNode({ id: "b", status: "done", dependsOn: ["a"] }),
        makeTaskNode({ id: "e", status: "done", dependsOn: [] }),
        makeTaskNode({ id: "a", status: "done", dependsOn: [] }),
        makeTaskNode({ id: "f", status: "pending", dependsOn: ["d"] }),
      ],
      ownershipConflicts: [
        {
          pathA: "src/a.ts",
          pathB: "src/*.ts",
          taskIds: ["b", "c"],
          owners: ["worker-1", "worker-2"],
          resolvedByWorktree: false,
        },
        {
          pathA: "src/x.ts",
          pathB: "src/x.ts",
          taskIds: ["d", "e"],
          owners: ["worker-1", "worker-2"],
          resolvedByWorktree: true,
        },
      ],
      progressPercent: 50,
    };

    const layout = computeDagLayout(dag, {
      nodeWidth: 200,
      nodeHeight: 80,
      columnGap: 50,
      rowGap: 20,
      paddingX: 10,
      paddingY: 10,
    });

    expect(layout.hasCycle).toBe(false);
    expect(layout.cycleNodeIds).toEqual([]);
    expect(layout.layers.map((layer) => layer.map((item) => item.id))).toEqual([
      ["a", "e"],
      ["b", "c"],
      ["d"],
      ["f"],
    ]);

    const byId = new Map(layout.nodes.map((item) => [item.id, item]));
    expect(byId.get("a")).toMatchObject({ rank: 0, row: 0, x: 10, y: 10, width: 200, height: 80 });
    expect(byId.get("e")).toMatchObject({ rank: 0, row: 1, x: 10, y: 110 });
    expect(byId.get("b")).toMatchObject({ rank: 1, row: 0, x: 260, y: 10, hasConflict: true });
    expect(byId.get("c")).toMatchObject({ rank: 1, row: 1, x: 260, y: 110, hasConflict: true });
    expect(byId.get("d")).toMatchObject({
      rank: 2,
      row: 0,
      x: 510,
      y: 10,
      hasConflict: false,
      hasWorktreeOverlap: true,
    });
    expect(layout.width).toBe(10 * 2 + 4 * 200 + 3 * 50);
    expect(layout.height).toBe(10 * 2 + 2 * 80 + 1 * 20);

    // Alphabetical tie-break chooses a -> b -> d -> f over a -> c -> d -> f.
    expect(layout.criticalPathIds).toEqual(["a", "b", "d", "f"]);
    expect(byId.get("b")?.isCriticalPath).toBe(true);
    expect(byId.get("c")?.isCriticalPath).toBe(false);

    const edgeById = new Map(layout.edges.map((edge) => [edge.id, edge]));
    expect(edgeById.get("a->b")).toMatchObject({ isCriticalPath: true, isBlocking: false });
    expect(edgeById.get("a->c")).toMatchObject({ isCriticalPath: false, isBlocking: false });
    expect(edgeById.get("c->d")).toMatchObject({ isCriticalPath: false, isBlocking: true });
    expect(edgeById.get("b->d")).toMatchObject({ isCriticalPath: true, isBlocking: false });
    expect(edgeById.get("d->f")).toMatchObject({ isCriticalPath: true, isBlocking: true });
    expect(layout.conflictNodeIds).toEqual(new Set(["b", "c"]));
    expect(layout.worktreeOverlapNodeIds).toEqual(new Set(["d", "e"]));

    // Input order shuffling produces an identical layout.
    const reversedLayout = computeDagLayout({
      ...dag,
      nodes: [...dag.nodes].reverse(),
    });
    expect(reversedLayout.layers.map((layer) => layer.map((item) => item.id))).toEqual(
      layout.layers.map((layer) => layer.map((item) => item.id)),
    );
    expect(reversedLayout.criticalPathIds).toEqual(layout.criticalPathIds);
  });

  it("detects cycles and self-loops without infinite loops and isolates exact cycle nodes", () => {
    const cyclicDag: AgySwarmTaskGraph = {
      nodes: [
        makeTaskNode({ id: "root", status: "done", dependsOn: [] }),
        makeTaskNode({ id: "cyc-a", status: "blocked", dependsOn: ["root", "cyc-b"] }),
        makeTaskNode({ id: "cyc-b", status: "blocked", dependsOn: ["cyc-a"] }),
        makeTaskNode({ id: "downstream", status: "pending", dependsOn: ["cyc-b"] }),
        makeTaskNode({ id: "self", status: "failed", dependsOn: ["self"] }),
      ],
      ownershipConflicts: [],
      progressPercent: 20,
    };

    const layout = computeDagLayout(cyclicDag);
    expect(layout.hasCycle).toBe(true);
    expect(layout.cycleNodeIds).toEqual(["cyc-a", "cyc-b", "self"]);
    expect(layout.criticalPathIds).toEqual(["root"]);
    expect(layout.nodes).toHaveLength(5);

    const byId = new Map(layout.nodes.map((item) => [item.id, item]));
    expect(byId.get("root")?.rank).toBe(0);
    expect(byId.get("cyc-a")?.inCycle).toBe(true);
    expect(byId.get("cyc-b")?.inCycle).toBe(true);
    expect(byId.get("self")?.inCycle).toBe(true);
    expect(byId.get("downstream")?.inCycle).toBe(false);
    expect(byId.get("downstream")!.rank).toBeGreaterThan(byId.get("cyc-b")!.rank);
  });
});

describe("computeSwarmProgress", () => {
  it("computes weighted DAG progress, excludes cancelled nodes, and only hits 100% when all active nodes are done", () => {
    expect(computeSwarmProgress(null)).toMatchObject({
      percent: 0,
      source: "members",
      totalNodes: 0,
    });

    const partialDagSnap = makeSwarmSnapshot({
      plan: {
        goal: { title: "Goal", line: "Line" },
        tasks: {},
        threads: [],
        dag: {
          nodes: [
            makeTaskNode({ id: "n1", status: "done" }),
            makeTaskNode({ id: "n2", status: "review" }),
            makeTaskNode({ id: "n3", status: "in_progress" }),
            makeTaskNode({ id: "n4", status: "blocked" }),
            makeTaskNode({ id: "n5", status: "failed" }),
            makeTaskNode({ id: "n6", status: "ready" }),
            makeTaskNode({ id: "n7", status: "pending" }),
            makeTaskNode({ id: "n8", status: "cancelled" }),
          ],
          ownershipConflicts: [
            {
              pathA: "a.ts",
              pathB: "a.ts",
              taskIds: ["n2", "n3"],
              owners: ["w1", "w2"],
              resolvedByWorktree: false,
            },
            {
              pathA: "b.ts",
              pathB: "b.ts",
              taskIds: ["n4", "n5"],
              owners: ["w1", "w2"],
              resolvedByWorktree: true,
            },
          ],
          progressPercent: 0,
        },
      },
    });

    const summary = computeSwarmProgress(partialDagSnap);
    // Active = 7; weighted = (1.0 + 0.8 + 0.4) / 7 = 2.2 / 7 = 31.428% -> 31
    expect(summary).toEqual({
      percent: 31,
      source: "dag",
      totalNodes: 8,
      activeNodes: 7,
      doneNodes: 1,
      reviewNodes: 1,
      inProgressNodes: 1,
      blockedNodes: 1,
      failedNodes: 1,
      readyNodes: 1,
      pendingNodes: 1,
      cancelledNodes: 1,
      conflictCount: 1,
    });

    // 99 done + 1 review clamps to 99% (never falsely reports 100% until all active are done).
    const almostDoneNodes = [
      ...Array.from({ length: 99 }, (_, index) =>
        makeTaskNode({ id: `done-${index}`, status: "done" }),
      ),
      makeTaskNode({ id: "in-review", status: "review" }),
    ];
    expect(
      computeSwarmProgress(
        makeSwarmSnapshot({
          plan: {
            goal: { title: "G", line: "L" },
            tasks: {},
            threads: [],
            dag: { nodes: almostDoneNodes, ownershipConflicts: [], progressPercent: 99 },
          },
        }),
      ).percent,
    ).toBe(99);

    // All active nodes done + 1 cancelled = 100%.
    expect(
      computeSwarmProgress(
        makeSwarmSnapshot({
          plan: {
            goal: { title: "G", line: "L" },
            tasks: {},
            threads: [],
            dag: {
              nodes: [
                makeTaskNode({ id: "a", status: "done" }),
                makeTaskNode({ id: "b", status: "cancelled" }),
              ],
              ownershipConflicts: [],
              progressPercent: 100,
            },
          },
        }),
      ).percent,
    ).toBe(100);
  });

  it("falls back gracefully across milestones, plan tasks, and members", () => {
    const milestoneProgress = computeSwarmProgress(
      makeSwarmSnapshot({
        plan: {
          goal: { title: "G", line: "L" },
          tasks: {},
          threads: [],
          milestones: [
            { id: "m1", title: "M1", status: "passed" },
            { id: "m2", title: "M2", status: "verifying" },
            { id: "m3", title: "M3", status: "in_progress" },
            { id: "m4", title: "M4", status: "blocked" },
          ],
        },
      }),
    );
    // (1.0 + 0.8 + 0.4 + 0) / 4 = 55%
    expect(milestoneProgress).toMatchObject({
      source: "milestones",
      percent: 55,
      doneNodes: 1,
      reviewNodes: 1,
      inProgressNodes: 1,
      blockedNodes: 1,
    });

    const taskProgress = computeSwarmProgress(
      makeSwarmSnapshot({
        plan: {
          goal: { title: "G", line: "L" },
          tasks: {
            "worker-done": "Task 1",
            "worker-working": "Task 2",
            "worker-pending": "Task 3",
          },
          threads: [],
        },
        members: [
          makeSwarmMember({ name: "coordinator", role: "coordinator" }),
          makeSwarmMember({ name: "worker-done", state: "killed" }),
          makeSwarmMember({ name: "worker-working", state: "working" }),
        ],
      }),
    );
    // (1.0 + 0.4 + 0) / 3 = 46.67% -> 47
    expect(taskProgress).toMatchObject({
      source: "tasks",
      percent: 47,
      doneNodes: 1,
      inProgressNodes: 1,
      pendingNodes: 1,
    });

    const memberProgress = computeSwarmProgress(
      makeSwarmSnapshot({
        members: [
          makeSwarmMember({ name: "coordinator", role: "coordinator", state: "working" }),
          makeSwarmMember({ name: "worker-1", state: "waiting", lastPostSeq: 4 }),
          makeSwarmMember({ name: "worker-2", state: "needs-input" }),
        ],
      }),
    );
    // Only workers counted when present: (0.8 + 0) / 2 = 40%
    expect(memberProgress).toMatchObject({
      source: "members",
      percent: 40,
      totalNodes: 2,
      reviewNodes: 1,
      blockedNodes: 1,
    });
  });
});

describe("computeSwarmBudgetBurn", () => {
  it("computes swarm and per-member utilization, overrides, totals, and preserves server exceeded status", () => {
    expect(computeSwarmBudgetBurn(null)).toMatchObject({
      overallStatus: "ok",
      totalTokens: 0,
      totalTurns: 0,
      totalEstimatedCostUsd: 0,
    });

    const swarmBudget = defaultAgyOperationalBudget({
      maxTokensPerRun: 100_000,
      maxDailySpendUsd: 10,
      warningThresholdPct: 80,
    });
    const defaultWorkerBudget = defaultAgyOperationalBudget({
      maxTokensPerRun: 20_000,
      maxTurnsPerRun: 10,
      warningThresholdPct: 80,
    });
    const tightWorkerBudget = defaultAgyOperationalBudget({
      maxTokensPerRun: 10_000,
      maxTurnsPerRun: 5,
      warningThresholdPct: 80,
    });

    const snapshot = makeSwarmSnapshot({
      createdAt: "2026-12-07T12:00:00.000Z",
      plan: {
        goal: { title: "G", line: "L" },
        tasks: {},
        threads: [],
        budgets: {
          swarm: swarmBudget,
          defaultWorker: defaultWorkerBudget,
        },
      },
      members: [
        makeSwarmMember({
          name: "coordinator",
          role: "coordinator",
          metrics: {
            turns: 2,
            inputTokens: 3_000,
            outputTokens: 1_000,
            cachedInputTokens: 0,
            reasoningTokens: 0,
            totalTokens: 4_000,
          },
          estimatedCostUsd: 0.1,
        }),
        makeSwarmMember({
          name: "worker-warn",
          metrics: {
            turns: 8,
            inputTokens: 12_000,
            outputTokens: 4_000,
            cachedInputTokens: 0,
            reasoningTokens: 0,
            totalTokens: 16_000,
          },
          estimatedCostUsd: 0.2,
        }),
        makeSwarmMember({
          name: "worker-override",
          budget: tightWorkerBudget,
          metrics: {
            turns: 6,
            inputTokens: 9_000,
            outputTokens: 2_000,
            cachedInputTokens: 0,
            reasoningTokens: 0,
            totalTokens: 11_000,
          },
          estimatedCostUsd: 0.35,
        }),
        makeSwarmMember({
          name: "worker-server-flag",
          budgetStatus: "warning",
          metrics: {
            turns: 1,
            inputTokens: 500,
            outputTokens: 500,
            cachedInputTokens: 0,
            reasoningTokens: 0,
            totalTokens: 1_000,
          },
          estimatedCostUsd: 0.05,
        }),
      ],
    });

    const burn = computeSwarmBudgetBurn(snapshot, Date.parse("2026-12-07T12:05:00.000Z"));
    expect(burn.totalTokens).toBe(32_000);
    expect(burn.totalTurns).toBe(17);
    expect(burn.totalEstimatedCostUsd).toBe(0.7);
    expect(burn.durationSec).toBe(300);
    expect(burn.swarm?.status).toBe("ok");
    expect(burn.swarm?.maxPercent).toBe(32);
    expect(burn.membersByName["worker-warn"]?.status).toBe("warning");
    expect(burn.membersByName["worker-warn"]?.utilization?.maxPercent).toBe(80);
    expect(burn.membersByName["worker-override"]?.status).toBe("exceeded");
    expect(burn.membersByName["worker-override"]?.utilization?.limitingDimension).toBe("runTurns");
    expect(burn.membersByName["worker-server-flag"]?.status).toBe("warning");
    expect(burn.overallStatus).toBe("exceeded");
  });
});
