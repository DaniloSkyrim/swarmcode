import {
  AGY_BOT_PRESENCE_STATES,
  BotId,
  EnvironmentId,
  ProviderInstanceId,
  RunId,
  ThreadId,
  defaultAgyOperationalBudget,
  type AgyBotPresenceEntry,
  type AgyBotPresenceState,
} from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import {
  botThreadOwners,
  computeBudgetUtilization,
  resolveUnifiedBotPresence,
  sortHiveBots,
  summarizePresenceCounts,
  threadsOwnedByBot,
  withUnifiedBotPresence,
  type UnifiedBotFallbackThread,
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
