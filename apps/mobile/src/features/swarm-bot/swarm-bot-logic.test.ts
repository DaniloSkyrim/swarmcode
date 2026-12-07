import {
  BotId,
  EnvironmentId,
  ProviderInstanceId,
  ThreadId,
  defaultAgyAutonomyPolicy,
  defaultAgyBotBudgetUsageSnapshot,
  defaultAgyOperationalBudget,
  type AgyBotPresenceEntry,
  type BotConnectedAppCatalogEntryContract,
  type ServerConfig,
} from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import {
  botMonogram,
  botPresencePreviewLine,
  botPresenceStatusLine,
  botStatusLine,
  computeBudgetUtilization,
  createProfileV2Draft,
  formatBotRuntimeMode,
  formatBudgetUtilizationHeadline,
  isValidBotHandle,
  moveListItem,
  orderBotConnectedApps,
  parseProfileV2Draft,
  resolveBotModelSummary,
  resolveUnifiedBotPresence,
  slugifyBotHandle,
  sortHiveBots,
  summarizePresenceCounts,
  toggleApprovalGate,
  toggleBotConnectedAppId,
  toggleFailoverTrigger,
  withUnifiedBotPresence,
} from "./swarm-bot-logic";

const idle = {
  activity: "idle",
  activeThreadsCount: 0,
  unreadCount: 0,
  pendingApprovalsCount: 0,
  pendingQuestionsCount: 0,
  archivedAt: null,
} as const;

describe("slugifyBotHandle", () => {
  it("suggests a handle the server accepts", () => {
    const handle = slugifyBotHandle("  Revisão de Código!! ");
    expect(handle).toBe("revisao-de-codigo");
    expect(isValidBotHandle(handle)).toBe(true);
  });

  it("stays within 32 characters without a trailing dash", () => {
    const handle = slugifyBotHandle("a".repeat(31) + " bee");
    expect(handle.length).toBeLessThanOrEqual(32);
    expect(handle.endsWith("-")).toBe(false);
  });
});

describe("botMonogram", () => {
  it("takes the first letters of two words, or two letters of one", () => {
    expect(botMonogram("Release captain")).toBe("RC");
    expect(botMonogram("hatch")).toBe("HA");
    expect(botMonogram("   ")).toBe("B");
  });
});

describe("botStatusLine", () => {
  it("leads with what waits on the user", () => {
    expect(botStatusLine({ ...idle, activity: "needs_approval", pendingApprovalsCount: 1 })).toBe(
      "Needs your approval",
    );
    expect(botStatusLine({ ...idle, activity: "needs_input", pendingQuestionsCount: 3 })).toBe(
      "Has 3 questions for you",
    );
  });

  it("counts threads and updates", () => {
    expect(botStatusLine({ ...idle, activity: "working", activeThreadsCount: 2 })).toBe(
      "Working in 2 threads",
    );
    expect(botStatusLine({ ...idle, unreadCount: 1 })).toBe("1 update");
    expect(botStatusLine(idle)).toBe("Resting");
    expect(botStatusLine({ ...idle, archivedAt: "2026-11-28T00:00:00.000Z" })).toBe("Archived");
  });
});

describe("formatBotRuntimeMode", () => {
  it("formats workspace default and each runtime mode cleanly", () => {
    expect(formatBotRuntimeMode(null)).toBe("Workspace default");
    expect(formatBotRuntimeMode("approval-required")).toBe("Supervised");
    expect(formatBotRuntimeMode("auto-accept-edits")).toBe("Auto-accept edits");
    expect(formatBotRuntimeMode("auto")).toBe("Auto");
    expect(formatBotRuntimeMode("full-access")).toBe("Full access");
  });
});

describe("resolveBotModelSummary", () => {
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
    settings: {
      providerInstances: {},
      defaultModelSelection: { instanceId: codexId, model: "gpt-5.4" },
    },
  } as unknown as ServerConfig;

  it("prefers the bot's own model override over hive and workspace defaults", () => {
    expect(
      resolveBotModelSummary({
        preferredModelSelection: { instanceId: claudeId, model: "claude-sonnet-4-6" },
        globalDefaultModelSelection: { instanceId: codexId, model: "gpt-5.4" },
        serverConfig,
      }),
    ).toEqual({
      label: "Claude Sonnet 4.6",
      detail: "Bot override · Claude",
      source: "bot",
    });
  });

  it("falls back to hive default, then workspace default, then generic fallback", () => {
    expect(
      resolveBotModelSummary({
        preferredModelSelection: null,
        globalDefaultModelSelection: { instanceId: claudeId, model: "claude-sonnet-4-6" },
        serverConfig,
      }),
    ).toEqual({
      label: "Claude Sonnet 4.6",
      detail: "Hive default · Claude",
      source: "hive",
    });

    expect(
      resolveBotModelSummary({
        preferredModelSelection: null,
        globalDefaultModelSelection: null,
        serverConfig,
      }),
    ).toEqual({
      label: "GPT-5.4",
      detail: "Workspace default · Codex",
      source: "workspace",
    });

    expect(
      resolveBotModelSummary({
        preferredModelSelection: null,
        globalDefaultModelSelection: null,
        serverConfig: null,
      }),
    ).toEqual({
      label: "Default model",
      detail: "Workspace default",
      source: "workspace",
    });
  });
});

describe("connected apps ordering and toggling", () => {
  const makeApp = (
    id: string,
    name: string,
    status: BotConnectedAppCatalogEntryContract["status"],
  ): BotConnectedAppCatalogEntryContract => ({
    id,
    name,
    category: "developer",
    description: `${name} integration`,
    icon: "plug",
    authKind: "mcp",
    setupHint: "Configure on host",
    defaultScope: "read",
    status,
  });

  it("sorts granted apps first, then by connection health and name", () => {
    const catalog = [
      makeApp("notion", "Notion", "needs_config"),
      makeApp("slack", "Slack", "available"),
      makeApp("github", "GitHub", "connected"),
      makeApp("linear", "Linear", "needs_config"),
    ];
    const ordered = orderBotConnectedApps(catalog, ["linear"]);
    expect(ordered.map((row) => `${row.entry.id}:${row.granted}`)).toEqual([
      "linear:true",
      "github:false",
      "slack:false",
      "notion:false",
    ]);
  });

  it("toggles granted app IDs without duplicates", () => {
    expect(toggleBotConnectedAppId(["github", "slack"], "github", true)).toEqual([
      "slack",
      "github",
    ]);
    expect(toggleBotConnectedAppId(["github", "slack"], "linear", true)).toEqual([
      "github",
      "slack",
      "linear",
    ]);
    expect(toggleBotConnectedAppId(["github", "slack"], "github", false)).toEqual(["slack"]);
  });
});

describe("shared Bots v2 selectors and 6-state presence", () => {
  const envId = EnvironmentId.make("env-1");
  const botA = BotId.make("bot-a");
  const botB = BotId.make("bot-b");
  const botC = BotId.make("bot-c");

  const makeEntry = (
    botId: BotId,
    overrides: Partial<AgyBotPresenceEntry> = {},
  ): AgyBotPresenceEntry => ({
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
    ...overrides,
  });

  it("resolves all 6 server presence states and formats status + preview lines", () => {
    const working = resolveUnifiedBotPresence({
      botId: botA,
      serverPresence: makeEntry(botA, {
        state: "working",
        currentTaskTitle: "Patching auth middleware",
        currentToolLabel: "Running vitest",
        progressPercent: 65,
      }),
    });
    expect(working.source).toBe("server");
    expect(botPresenceStatusLine({ archivedAt: null, presence: working })).toBe(
      "Patching auth middleware",
    );
    expect(botPresencePreviewLine(working)).toBe("Running vitest · 65%");

    const thinking = resolveUnifiedBotPresence({
      botId: botA,
      serverPresence: makeEntry(botA, { state: "thinking" }),
    });
    expect(botPresenceStatusLine({ archivedAt: null, presence: thinking })).toBe(
      "Thinking through next steps",
    );

    const routine = resolveUnifiedBotPresence({
      botId: botA,
      serverPresence: makeEntry(botA, {
        state: "running_routine",
        activeRoutineName: "Nightly triage",
        currentTaskTitle: "Reviewing 4 PRs",
        progressPercent: 50,
      }),
    });
    expect(botPresenceStatusLine({ archivedAt: null, presence: routine })).toBe(
      "Running routine · Nightly triage",
    );
    expect(botPresencePreviewLine(routine)).toBe("Reviewing 4 PRs · 50%");

    const waiting = resolveUnifiedBotPresence({
      botId: botA,
      serverPresence: makeEntry(botA, {
        state: "waiting_approval",
        pendingNeedsYouCount: 2,
      }),
    });
    expect(botPresenceStatusLine({ archivedAt: null, presence: waiting })).toBe(
      "Needs your attention on 2 items",
    );

    const blocked = resolveUnifiedBotPresence({
      botId: botA,
      serverPresence: makeEntry(botA, {
        state: "blocked",
        blockedReason: "Daily spend limit reached",
      }),
    });
    expect(botPresenceStatusLine({ archivedAt: null, presence: blocked })).toBe(
      "Daily spend limit reached",
    );

    const pausedIdle = resolveUnifiedBotPresence({
      botId: botA,
      serverPresence: makeEntry(botA, { state: "idle", paused: true }),
    });
    expect(botPresenceStatusLine({ archivedAt: null, presence: pausedIdle })).toBe("Paused");
  });

  it("falls back to thread shells when connected to an older remote server without presence", () => {
    const mainThreadId = ThreadId.make("thread-main");
    const bots = withUnifiedBotPresence(
      [
        {
          id: botA,
          name: "Alpha",
          mainThreadId,
          environmentId: envId,
          archivedAt: null,
          updatedAt: "2026-12-01T09:00:00.000Z",
        },
        {
          id: botB,
          name: "Beta",
          mainThreadId: null,
          environmentId: envId,
          archivedAt: null,
          updatedAt: "2026-12-01T11:00:00.000Z",
        },
        {
          id: botC,
          name: "Gamma",
          mainThreadId: null,
          environmentId: envId,
          archivedAt: null,
          updatedAt: "2026-12-01T12:00:00.000Z",
        },
      ],
      {
        serverPresenceByBotId: new Map([
          [botC, makeEntry(botC, { state: "blocked", blockedReason: "Auth needed" })],
        ]),
        threads: [
          {
            id: mainThreadId,
            environmentId: envId,
            lineage: { relationshipToParent: "root", parentThreadId: null },
            archivedAt: null,
            title: "Approve migration",
            updatedAt: "2026-12-01T10:30:00.000Z",
            hasPendingApprovals: true,
            hasPendingUserInput: false,
            runtime: { status: "waiting" },
            latestRun: null,
            snoozedUntil: null,
            limitRecovery: null,
            pendingUserInputAt: "2026-12-01T10:30:00.000Z",
          } as never,
        ],
      },
    );

    expect(bots[0]!.presence.source).toBe("fallback");
    expect(bots[0]!.presence.state).toBe("waiting_approval");
    expect(bots[2]!.presence.source).toBe("server");
    expect(bots[2]!.presence.state).toBe("blocked");

    const sorted = sortHiveBots(bots);
    expect(sorted.map((item) => item.id)).toEqual([botA, botC, botB]);

    const summary = summarizePresenceCounts(sorted);
    expect(summary.total).toBe(3);
    expect(summary.attention).toBe(2);
    expect(summary.byState.waiting_approval).toBe(1);
    expect(summary.byState.blocked).toBe(1);
    expect(summary.byState.idle).toBe(1);
  });

  it("computes and formats operational budget utilization via shared selector", () => {
    const budget = defaultAgyOperationalBudget({
      maxDailySpendUsd: 2,
      warningThresholdPct: 80,
    });
    const usage = {
      ...defaultAgyBotBudgetUsageSnapshot(botA, "2026-12-01"),
      dailySpendUsd: 1.64,
      dailyTokensUsed: 42_500,
      dailyRunsCount: 3,
    };
    const summary = computeBudgetUtilization(budget, usage);
    expect(summary.status).toBe("warning");
    expect(summary.limitingDimension).toBe("dailySpendUsd");
    expect(formatBudgetUtilizationHeadline(summary, usage)).toBe("82% daily spend ($1.64 / $2.00)");
  });
});

describe("Profile v2 draft helpers", () => {
  const claudeId = ProviderInstanceId.make("claudeAgent");
  const codexId = ProviderInstanceId.make("codex");

  it("reorders fallback items and toggles triggers & approval gates cleanly", () => {
    expect(moveListItem(["a", "b", "c"], 1, -1)).toEqual(["b", "a", "c"]);
    expect(moveListItem(["a", "b", "c"], 0, -1)).toEqual(["a", "b", "c"]);
    expect(toggleFailoverTrigger(["usage_limit"], "rate_limit")).toEqual([
      "usage_limit",
      "rate_limit",
    ]);
    expect(toggleFailoverTrigger(["usage_limit", "rate_limit"], "usage_limit")).toEqual([
      "rate_limit",
    ]);
    expect(toggleApprovalGate(["shell"], "git_push")).toEqual(["shell", "git_push"]);
    expect(toggleApprovalGate(["shell", "git_push"], "shell")).toEqual(["git_push"]);
  });

  it("parses valid Profile v2 drafts including per-app allowedToolScopes and rejects out-of-bounds values", () => {
    const draft = createProfileV2Draft({
      fallbackModelChain: [
        {
          selection: { instanceId: claudeId, model: "claude-sonnet-4-6" },
          triggerOn: ["usage_limit", "rate_limit"],
        },
        {
          selection: { instanceId: codexId, model: "gpt-5.4" },
          triggerOn: ["transient_error"],
        },
      ],
      autoFailoverEnabled: true,
      failoverCooldownSec: 180,
      budget: defaultAgyOperationalBudget({
        maxTokensPerRun: 50_000,
        maxDailySpendUsd: 5,
        warningThresholdPct: 85,
        onExceed: "stop",
      }),
      autonomyPolicy: defaultAgyAutonomyPolicy({
        level: "autonomous",
        requireApprovalFor: ["git_push"],
        allowedToolScopes: { github: ["list_prs", "create_comment"] },
      }),
    });

    const parsed = parseProfileV2Draft(draft);
    expect(parsed.ok).toBe(true);
    if (parsed.ok) {
      expect(parsed.failoverCooldownSec).toBe(180);
      expect(parsed.budget.maxTokensPerRun).toBe(50_000);
      expect(parsed.budget.maxDailySpendUsd).toBe(5);
      expect(parsed.autonomyPolicy.allowedToolScopes).toEqual({
        github: ["list_prs", "create_comment"],
      });
    }

    const badCooldown = parseProfileV2Draft({ ...draft, failoverCooldownSec: "5" });
    expect(badCooldown.ok).toBe(false);

    const badWarning = parseProfileV2Draft({ ...draft, warningThresholdPct: "40" });
    expect(badWarning.ok).toBe(false);

    const badBudget = parseProfileV2Draft({ ...draft, maxDailySpendUsd: "-2" });
    expect(badBudget.ok).toBe(false);
  });
});
