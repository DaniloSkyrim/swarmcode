import {
  AGY_BOT_PRESENCE_STATES,
  BotId,
  EnvironmentId,
  ProviderInstanceId,
  defaultAgyBotBudgetUsageSnapshot,
  defaultAgyBotProfileExtension,
  defaultAgyOperationalBudget,
  type AgyBotArchetypeHatchInput,
  type AgyBotArchetypeHatchResult,
  type AgyBotArchetypeId,
  type AgyBotArchetypeSpec,
  type AgyBotMemoryBulkCleanupInput,
  type AgyBotMemoryDeleteInput,
  type AgyBotMemoryEntry,
  type AgyBotMemoryPinInput,
  type AgyBotMemoryQueryInput,
  type AgyBotMemoryUpsertInput,
  type AgyBotPresenceEntry,
  type AgyBotProfileGetResult,
  type AgyBotProfileUpdateInput,
} from "@t3tools/contracts";
import { AsyncResult } from "effect/reactivity";
import { useState } from "react";
import { describe, expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";
import "~/index.css";

import { render } from "../../../test/render";
import {
  AgyBotLiveStatusStrip,
  AgyBotPresenceBadge,
  AgyBotProfileV2Section,
  AgyHatchDialog,
  AgyHiveHatchStudioButton,
  AgyHivePresenceOverviewBar,
  AgyStructuredMemoryPanel,
} from "./index";

const ENV_PRIMARY = EnvironmentId.make("env:primary");
const ENV_REMOTE = EnvironmentId.make("env:remote");
const BOT_ID = BotId.make("bot:engineer");
const NOW = "2026-04-01T12:00:00.000Z";

function makeArchetype(id: AgyBotArchetypeId, name: string, tagline: string): AgyBotArchetypeSpec {
  return {
    id,
    name,
    tagline,
    bee: { archetype: "worker" },
    defaultRuntimeMode: null,
    rolePrompt: `Act as ${name}.`,
    autonomyPolicy: {
      level: "balanced",
      requireApprovalFor: ["git_push"],
      allowedToolScopes: {},
    },
    defaultBudget: {
      ...defaultAgyOperationalBudget(),
      maxTokensPerRun: 250_000,
      maxTurnsPerRun: 25,
      maxDailySpendUsd: 8,
    },
    recommendedAppIds: ["github"],
    starterMemories: [
      {
        category: "preference",
        title: `${name} rule`,
        content: "Keep updates concise.",
        pinned: true,
      },
    ],
    starterPlaybooks: [
      {
        slug: `${id}-daily`,
        title: `${name} Playbook`,
        description: "Core workflow",
        content: "1. Review context",
      },
    ],
    starterTriggerDrafts: [
      {
        name: `${name} check-in`,
        kind: "cron",
        prompt: "Run status check.",
        config: { kind: "cron", expression: "0 9 * * 1-5" },
        enabledByDefault: false,
      },
    ],
  };
}

const SIX_ARCHETYPES: readonly AgyBotArchetypeSpec[] = [
  makeArchetype("chief_of_staff", "Chief of Staff", "Coordinates priorities and daily briefs"),
  makeArchetype("engineer", "Engenheiro", "Ships tested code and fixes regressions"),
  makeArchetype("reviewer_qa", "Revisor/QA", "Audits diffs and catches subtle bugs"),
  makeArchetype("researcher", "Pesquisador", "Synthesizes docs, issues, and architecture"),
  makeArchetype("pr_issue_monitor", "Monitor de PRs/Issues", "Watches CI, reviews, and triage"),
  makeArchetype("operations", "Operações", "Keeps schedules, deploys, and runbooks healthy"),
];

const SAMPLE_MEMORIES: readonly AgyBotMemoryEntry[] = [
  {
    id: "mem-1",
    botId: BOT_ID,
    category: "preference",
    title: "Always run targeted tests",
    content: "Run vp test run on touched files before finishing.",
    pinned: true,
    tags: ["testing", "quality"],
    source: "user",
    createdAt: NOW,
    updatedAt: NOW,
    archivedAt: null,
  },
  {
    id: "mem-2",
    botId: BOT_ID,
    category: "learned_fact",
    title: "AgyDatabase uses WAL mode",
    content: "Dedicated fork SQLite database stays isolated from statev2.",
    pinned: false,
    tags: ["sqlite"],
    source: "swarm_distill",
    createdAt: NOW,
    updatedAt: NOW,
    archivedAt: null,
  },
];

const SAMPLE_PROFILE_RESULT: AgyBotProfileGetResult = {
  profile: {
    ...defaultAgyBotProfileExtension(BOT_ID, NOW),
    autoFailoverEnabled: true,
    failoverCooldownSec: 120,
    fallbackModelChain: [
      {
        selection: {
          instanceId: ProviderInstanceId.make("anthropic"),
          model: "claude-sonnet-4-6",
        },
        triggerOn: ["usage_limit", "rate_limit"],
      },
      {
        selection: {
          instanceId: ProviderInstanceId.make("openai"),
          model: "gpt-5.4",
        },
        triggerOn: ["transient_error"],
      },
    ],
    budget: {
      maxTokensPerRun: 200_000,
      maxTurnsPerRun: 20,
      maxDurationSec: 600,
      maxDailyTokens: 1_000_000,
      maxDailySpendUsd: 10,
      warningThresholdPct: 80,
      onExceed: "pause_and_ask",
    },
    autonomyPolicy: {
      level: "balanced",
      requireApprovalFor: ["git_push"],
      allowedToolScopes: {
        github: ["list_prs"],
      },
    },
  },
  usage: {
    ...defaultAgyBotBudgetUsageSnapshot(BOT_ID, NOW),
    dailySpendUsd: 8.5,
    dailyTokensUsed: 500_000,
    activeRunTokensUsed: 50_000,
    activeRunTurnsUsed: 5,
    activeRunDurationSec: 120,
    status: "warning",
  },
};

const mockState = {
  v2Available: true,
  allowed: true,
  archetypes: SIX_ARCHETYPES,
  memories: SAMPLE_MEMORIES,
  profileResult: SAMPLE_PROFILE_RESULT,
  lastMemoryQuery: null as AgyBotMemoryQueryInput | null,
  hatchRun: vi.fn<(input: AgyBotArchetypeHatchInput) => Promise<unknown>>(),
  updateProfileRun: vi.fn<(input: AgyBotProfileUpdateInput) => Promise<unknown>>(),
  upsertMemoryRun: vi.fn<(input: AgyBotMemoryUpsertInput) => Promise<unknown>>(),
  pinMemoryRun: vi.fn<(input: AgyBotMemoryPinInput) => Promise<unknown>>(),
  deleteMemoryRun: vi.fn<(input: AgyBotMemoryDeleteInput) => Promise<unknown>>(),
  bulkCleanupRun: vi.fn<(input: AgyBotMemoryBulkCleanupInput) => Promise<unknown>>(),
};

function setupMockState() {
  mockState.v2Available = true;
  mockState.allowed = true;
  mockState.archetypes = SIX_ARCHETYPES;
  mockState.memories = SAMPLE_MEMORIES;
  mockState.profileResult = SAMPLE_PROFILE_RESULT;
  mockState.lastMemoryQuery = null;
  mockState.hatchRun = vi.fn(async (input: AgyBotArchetypeHatchInput) => {
    const result: AgyBotArchetypeHatchResult = {
      bot: {
        id: BOT_ID,
        handle: input.handle ?? "engenheiro",
        name: input.name ?? "Engenheiro",
        rolePrompt: "Ships tested code.",
        identityHash: "a".repeat(64),
        avatar: { kind: "monogram", value: "EN", color: "accent" },
        preferredModelSelection: input.modelSelection ?? null,
        defaultRuntimeMode: null,
        assignedProjectIds: [],
        connectedAppIds: [],
        skillNames: [],
        browserProfileId: null,
        mainThreadId: null,
        memoryRoot: "/tmp/bot",
        createdAt: NOW,
        updatedAt: NOW,
        archivedAt: null,
      },
      profile: SAMPLE_PROFILE_RESULT.profile,
      seededMemoryCount: 1,
      seededPlaybookSlugs: ["engineer-daily"],
      seededTriggerCount: input.enableStarterTriggers ? 1 : 0,
    };
    return AsyncResult.success(result);
  });
  mockState.updateProfileRun = vi.fn(async () => AsyncResult.success(SAMPLE_PROFILE_RESULT));
  mockState.upsertMemoryRun = vi.fn(async (input: AgyBotMemoryUpsertInput) =>
    AsyncResult.success({
      entry: {
        id: input.id ?? "mem-new",
        botId: input.botId,
        category: input.category,
        title: input.title,
        content: input.content,
        pinned: input.pinned ?? false,
        tags: input.tags ?? [],
        source: input.source ?? "user",
        createdAt: NOW,
        updatedAt: NOW,
        archivedAt: null,
      },
      created: input.id === undefined,
    }),
  );
  mockState.pinMemoryRun = vi.fn(async (input: AgyBotMemoryPinInput) =>
    AsyncResult.success({
      entry: { ...SAMPLE_MEMORIES[0]!, id: input.id, pinned: input.pinned },
    }),
  );
  mockState.deleteMemoryRun = vi.fn(async (input: AgyBotMemoryDeleteInput) =>
    AsyncResult.success({ botId: input.botId, id: input.id, deleted: true }),
  );
  mockState.bulkCleanupRun = vi.fn(async (input: AgyBotMemoryBulkCleanupInput) =>
    AsyncResult.success({
      botId: input.botId,
      mode: input.mode,
      affectedCount: 1,
      affectedIds: ["mem-2"],
    }),
  );
}

vi.mock("~/state/agyBotsV2", () => ({
  useAgyBotsV2Available: () => mockState.v2Available,
  useAgyBotsV2EnvironmentIds: () => (mockState.v2Available ? [ENV_PRIMARY, ENV_REMOTE] : []),
  useAgyBotPresence: () => null,
  useAgyBotPresenceAcross: () => [],
  useAgyBotArchetypes: () => ({
    data: { archetypes: mockState.archetypes },
    dataUpdatedAt: 1,
    error: null,
    failure: null,
    isPending: false,
    isSuccess: true,
    refresh: vi.fn(),
  }),
  useAgyBotProfile: () => ({
    data: mockState.profileResult,
    dataUpdatedAt: 1,
    error: null,
    failure: null,
    isPending: false,
    isSuccess: true,
    refresh: vi.fn(),
  }),
  useAgyBotStructuredMemory: (_envId: unknown, queryInput: AgyBotMemoryQueryInput | null) => {
    mockState.lastMemoryQuery = queryInput;
    const filtered = mockState.memories.filter((entry) => {
      if (!queryInput?.includeArchived && entry.archivedAt !== null) return false;
      if (queryInput?.category && entry.category !== queryInput.category) return false;
      if (queryInput?.pinnedOnly && !entry.pinned) return false;
      if (
        queryInput?.query &&
        !`${entry.title} ${entry.content}`.toLowerCase().includes(queryInput.query.toLowerCase())
      ) {
        return false;
      }
      return true;
    });
    return {
      data: {
        entries: filtered,
        total: filtered.length,
        hasMore: false,
        importedMarkdownCount: queryInput?.importMarkdownIfEmpty ? 2 : 0,
      },
      dataUpdatedAt: 1,
      error: null,
      failure: null,
      isPending: false,
      isSuccess: true,
      refresh: vi.fn(),
    };
  },
  useHatchAgyBotArchetype: () => ({
    allowed: mockState.v2Available && mockState.allowed,
    run: (input: AgyBotArchetypeHatchInput) => mockState.hatchRun(input),
  }),
  useUpdateAgyBotProfile: () => ({
    allowed: mockState.v2Available && mockState.allowed,
    run: (input: AgyBotProfileUpdateInput) => mockState.updateProfileRun(input),
  }),
  useUpsertAgyBotMemory: () => ({
    allowed: mockState.v2Available && mockState.allowed,
    run: (input: AgyBotMemoryUpsertInput) => mockState.upsertMemoryRun(input),
  }),
  usePinAgyBotMemory: () => ({
    allowed: mockState.v2Available && mockState.allowed,
    run: (input: AgyBotMemoryPinInput) => mockState.pinMemoryRun(input),
  }),
  useDeleteAgyBotMemory: () => ({
    allowed: mockState.v2Available && mockState.allowed,
    run: (input: AgyBotMemoryDeleteInput) => mockState.deleteMemoryRun(input),
  }),
  useBulkCleanupAgyBotMemory: () => ({
    allowed: mockState.v2Available && mockState.allowed,
    run: (input: AgyBotMemoryBulkCleanupInput) => mockState.bulkCleanupRun(input),
  }),
  useCreateBotOnEnvironment: () => vi.fn(async () => AsyncResult.success({})),
  useEnsureBotMainThreadOnEnvironment: () => vi.fn(async () => AsyncResult.success({})),
}));

vi.mock("~/state/environments", () => ({
  useEnvironments: () => ({
    isReady: true,
    networkStatus: "online",
    environments: [
      { environmentId: ENV_PRIMARY, label: "Local Machine" },
      { environmentId: ENV_REMOTE, label: "Remote Devbox" },
    ],
    presentationById: new Map(),
  }),
  usePrimaryEnvironmentId: () => ENV_PRIMARY,
  useEnvironmentProviders: () => new Map(),
}));

vi.mock("~/hooks/useSettings", () => ({
  usePrimarySettings: () => ({
    customModels: [],
    defaultModelSelection: null,
    providers: {},
  }),
}));

function makePresenceEntry(overrides: Partial<AgyBotPresenceEntry>): AgyBotPresenceEntry {
  return {
    botId: BOT_ID,
    state: "working",
    currentTaskTitle: "Implementing presence widgets",
    currentToolLabel: "apply_edits",
    progressPercent: 64,
    activeRoutineId: "routine-1",
    activeRoutineName: "Nightly QA",
    activeSwarmIds: ["swarm-1", "swarm-2"],
    activeThreadId: null,
    paused: false,
    pendingNeedsYouCount: 0,
    budgetStatus: "ok",
    activeModelLabel: "claude-sonnet-4-6",
    failoverActive: false,
    blockedReason: null,
    lastActivityAt: NOW,
    ...overrides,
  };
}

describe("AgyPresenceWidgets", () => {
  it("renders all 6 presence states, live progress, failover, blocked reason, and budget pills", async () => {
    setupMockState();
    const onSelectState = vi.fn();
    const onSelectEnv = vi.fn();

    await using _screen = await render(
      <div className="space-y-4 p-4">
        <div className="flex flex-wrap gap-2">
          {AGY_BOT_PRESENCE_STATES.map((state) => (
            <AgyBotPresenceBadge key={state} state={state} />
          ))}
        </div>

        <AgyBotLiveStatusStrip
          presence={makePresenceEntry({
            state: "working",
            failoverActive: true,
            budgetStatus: "warning",
          })}
        />

        <AgyBotLiveStatusStrip
          presence={makePresenceEntry({
            botId: BotId.make("bot:blocked"),
            state: "blocked",
            currentTaskTitle: "Running nightly sync",
            currentToolLabel: null,
            activeRoutineName: null,
            activeSwarmIds: [],
            budgetStatus: "exceeded",
            blockedReason: "Daily spend limit reached",
            progressPercent: null,
          })}
        />

        <AgyBotLiveStatusStrip
          presence={makePresenceEntry({
            botId: BotId.make("bot:ok"),
            state: "idle",
            budgetStatus: "ok",
            activeRoutineName: null,
            activeSwarmIds: [],
            currentTaskTitle: null,
            currentToolLabel: null,
            progressPercent: null,
          })}
        />

        <AgyHivePresenceOverviewBar
          entries={[
            makePresenceEntry({ state: "working" }),
            makePresenceEntry({ state: "blocked", pendingNeedsYouCount: 1 }),
            makePresenceEntry({ state: "idle", paused: true }),
          ]}
          environments={[
            { environmentId: ENV_PRIMARY, label: "Local Machine" },
            { environmentId: ENV_REMOTE, label: "Remote Devbox" },
          ]}
          selectedEnvironmentId={null}
          onSelectEnvironment={onSelectEnv}
          onSelectStateFilter={onSelectState}
        />
      </div>,
    );

    for (const state of AGY_BOT_PRESENCE_STATES) {
      await expect
        .element(page.getByTestId("agy-bot-presence-badge").filter({ hasText: /.+/ }).first())
        .toBeVisible();
      expect(
        document.querySelector(
          `[data-testid="agy-bot-presence-badge"][data-presence-state="${state}"]`,
        ),
      ).not.toBeNull();
    }

    await expect.element(page.getByText("Implementing presence widgets")).toBeVisible();
    await expect.element(page.getByText("apply_edits")).toBeVisible();
    await expect.element(page.getByTestId("agy-bot-progress-value")).toHaveTextContent("64%");
    await expect.element(page.getByTestId("agy-bot-routine-chip")).toHaveTextContent("Nightly QA");
    await expect.element(page.getByTestId("agy-bot-swarm-chip")).toHaveTextContent("2 swarms");
    await expect
      .element(page.getByTestId("agy-bot-failover-badge"))
      .toHaveTextContent("Failover: claude-sonnet-4-6");
    await expect
      .element(page.getByTestId("agy-bot-blocked-reason"))
      .toHaveTextContent("Blocked: Daily spend limit reached");

    expect(
      document.querySelector('[data-testid="agy-bot-budget-pill"][data-budget-status="ok"]'),
    ).not.toBeNull();
    expect(
      document.querySelector('[data-testid="agy-bot-budget-pill"][data-budget-status="warning"]'),
    ).not.toBeNull();
    expect(
      document.querySelector('[data-testid="agy-bot-budget-pill"][data-budget-status="exceeded"]'),
    ).not.toBeNull();

    await expect.element(page.getByTestId("agy-overview-total")).toHaveTextContent("3 bots");
    await userEvent.click(page.getByTestId("agy-overview-state-working"));
    expect(onSelectState).toHaveBeenCalledWith("working");
  });
});

describe("AgyHatchDialog", () => {
  it("renders all 6 archetypes, submits customized hatch payload, and supports Sculpt tab", async () => {
    setupMockState();
    const onClose = vi.fn();
    const onHatched = vi.fn();
    const onStartSculpt = vi.fn();

    await using _screen = await render(
      <AgyHatchDialog
        open
        onClose={onClose}
        defaultEnvironmentId={ENV_PRIMARY}
        onHatched={onHatched}
        onStartConversationalHatch={onStartSculpt}
      />,
    );

    for (const spec of SIX_ARCHETYPES) {
      await expect.element(page.getByTestId(`agy-archetype-card-${spec.id}`)).toBeVisible();
    }

    await userEvent.click(page.getByTestId("agy-archetype-card-engineer"));
    const nameInput = page.getByLabelText("Bot name");
    await userEvent.clear(nameInput);
    await userEvent.type(nameInput, "Core Engineer");
    await userEvent.click(page.getByRole("switch", { name: "Enable starter triggers" }));
    await userEvent.type(
      page.getByLabelText("Extra role instructions (optional)"),
      "Always verify lint.",
    );

    await userEvent.click(page.getByTestId("agy-hatch-submit-button"));

    expect(mockState.hatchRun).toHaveBeenCalledWith(
      expect.objectContaining({
        archetypeId: "engineer",
        name: "Core Engineer",
        handle: "core-engineer",
        enableStarterTriggers: true,
        extraRoleInstructions: "Always verify lint.",
      }),
    );
    expect(onHatched).toHaveBeenCalledTimes(1);
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("switches to Sculpt with Hatch tab and hands off selected blueprint", async () => {
    setupMockState();
    const onClose = vi.fn();
    const onStartSculpt = vi.fn();

    await using _screen = await render(
      <AgyHatchDialog
        open
        onClose={onClose}
        defaultEnvironmentId={ENV_REMOTE}
        onStartConversationalHatch={onStartSculpt}
      />,
    );

    await userEvent.click(page.getByTestId("agy-archetype-card-researcher"));
    await userEvent.click(page.getByTestId("agy-hatch-tab-sculpt"));
    await expect.element(page.getByTestId("agy-hatch-sculpt-panel")).toBeVisible();
    await userEvent.click(page.getByTestId("agy-hatch-start-sculpt-button"));

    expect(onStartSculpt).toHaveBeenCalledWith(
      expect.objectContaining({
        environmentId: ENV_REMOTE,
        archetype: expect.objectContaining({ id: "researcher" }),
      }),
    );
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("exposes Hatch Studio trigger button and resets dialog draft state across close and reopen", async () => {
    setupMockState();

    function Harness() {
      const [open, setOpen] = useState(false);
      return (
        <div>
          <AgyHiveHatchStudioButton onClick={() => setOpen(true)} />
          <AgyHatchDialog
            open={open}
            onClose={() => setOpen(false)}
            defaultEnvironmentId={ENV_PRIMARY}
          />
        </div>
      );
    }

    await using _screen = await render(<Harness />);

    await userEvent.click(page.getByTestId("agy-hive-hatch-studio-btn"));
    await expect.element(page.getByLabelText("Bot name")).toBeVisible();

    const nameInput = page.getByLabelText("Bot name");
    await userEvent.clear(nameInput);
    await userEvent.type(nameInput, "Custom Stale Name");
    await userEvent.type(
      page.getByLabelText("Extra role instructions (optional)"),
      "Temporary note",
    );
    await expect.element(nameInput).toHaveValue("Custom Stale Name");

    // Close and reopen via Hatch Studio button
    await userEvent.click(page.getByRole("button", { name: "Cancel" }));
    await userEvent.click(page.getByTestId("agy-hive-hatch-studio-btn"));

    // Draft fields must reset cleanly to archetype defaults
    await expect.element(page.getByLabelText("Bot name")).toHaveValue("Chief of Staff");
    await expect.element(page.getByLabelText("Extra role instructions (optional)")).toHaveValue("");
  });
});

describe("AgyStructuredMemoryPanel", () => {
  it("filters by category & search, pins, creates memory, runs bulk cleanup, and toggles raw files", async () => {
    setupMockState();

    await using _screen = await render(
      <AgyStructuredMemoryPanel
        environmentId={ENV_PRIMARY}
        botId={BOT_ID}
        rawFilesSlot={<div data-testid="raw-memory-placeholder">Raw MEMORY.md Editor</div>}
      />,
    );

    await expect.element(page.getByTestId("agy-memory-row-mem-1")).toBeVisible();
    await expect.element(page.getByTestId("agy-memory-row-mem-2")).toBeVisible();

    // Category filter
    await userEvent.click(page.getByTestId("agy-memory-cat-learned_fact"));
    expect(mockState.lastMemoryQuery?.category).toBe("learned_fact");
    await expect.element(page.getByTestId("agy-memory-row-mem-2")).toBeVisible();

    // Back to All + Search
    await userEvent.click(page.getByTestId("agy-memory-cat-all"));
    await userEvent.type(page.getByTestId("agy-memory-search-input"), "WAL");
    expect(mockState.lastMemoryQuery?.query).toBe("WAL");
    await expect.element(page.getByTestId("agy-memory-row-mem-2")).toBeVisible();

    // Clear search and pin mem-2
    await userEvent.clear(page.getByTestId("agy-memory-search-input"));
    await userEvent.click(page.getByTestId("agy-memory-pin-btn-mem-2"));
    expect(mockState.pinMemoryRun).toHaveBeenCalledWith({
      botId: BOT_ID,
      id: "mem-2",
      pinned: true,
    });

    // Create new memory
    await userEvent.click(page.getByTestId("agy-memory-add-btn"));
    await userEvent.type(page.getByLabelText("Title"), "Prefer pure helpers");
    await userEvent.type(page.getByLabelText("Content"), "Avoid try/finally inside React hooks.");
    await userEvent.type(page.getByLabelText("Tags (comma separated)"), "react, compiler");
    await userEvent.click(page.getByTestId("agy-memory-save-btn"));

    expect(mockState.upsertMemoryRun).toHaveBeenCalledWith(
      expect.objectContaining({
        botId: BOT_ID,
        title: "Prefer pure helpers",
        content: "Avoid try/finally inside React hooks.",
        tags: ["react", "compiler"],
      }),
    );

    // Bulk cleanup dialog
    await userEvent.click(page.getByTestId("agy-memory-bulk-cleanup-btn"));
    await expect.element(page.getByTestId("agy-cleanup-pinned-notice")).toBeVisible();
    await userEvent.click(page.getByTestId("agy-cleanup-confirm-btn"));
    expect(mockState.bulkCleanupRun).toHaveBeenCalledWith(
      expect.objectContaining({
        botId: BOT_ID,
        mode: "archive",
        unpinnedOnly: true,
      }),
    );

    // Toggle to raw files slot
    await userEvent.click(page.getByTestId("agy-memory-mode-raw"));
    await expect.element(page.getByTestId("raw-memory-placeholder")).toBeVisible();
  });

  it("shows archived memories with 1-click restore and passes server-side source filter to bulk cleanup", async () => {
    setupMockState();
    mockState.memories = [
      ...SAMPLE_MEMORIES,
      {
        id: "mem-archived",
        botId: BOT_ID,
        category: "operational_history",
        title: "Old run summary",
        content: "Completed deploy verification.",
        pinned: false,
        tags: ["deploy"],
        source: "bot_run",
        createdAt: NOW,
        updatedAt: NOW,
        archivedAt: NOW,
      },
    ];

    await using _screen = await render(
      <AgyStructuredMemoryPanel environmentId={ENV_PRIMARY} botId={BOT_ID} />,
    );

    // Archived entry is hidden by default
    await expect.element(page.getByTestId("agy-memory-row-mem-archived")).not.toBeInTheDocument();

    // Toggle "Show archived" on and restore entry
    await userEvent.click(page.getByTestId("agy-memory-show-archived-switch"));
    expect(mockState.lastMemoryQuery?.includeArchived).toBe(true);
    await expect.element(page.getByTestId("agy-memory-row-mem-archived")).toBeVisible();
    await expect.element(page.getByTestId("agy-memory-archived-badge-mem-archived")).toBeVisible();
    await userEvent.click(page.getByTestId("agy-memory-restore-btn-mem-archived"));
    expect(mockState.bulkCleanupRun).toHaveBeenCalledWith({
      botId: BOT_ID,
      mode: "restore",
      ids: ["mem-archived"],
      unpinnedOnly: false,
    });

    // Switch visible filter to Preferences (no bot_run entries visible) and run server-side source cleanup
    mockState.bulkCleanupRun.mockClear();
    await userEvent.click(page.getByTestId("agy-memory-cat-preference"));
    await userEvent.click(page.getByTestId("agy-memory-bulk-cleanup-btn"));
    await userEvent.click(page.getByLabelText("Source filter"));
    await userEvent.click(page.getByRole("option", { name: "Bot run" }));
    await userEvent.click(page.getByTestId("agy-cleanup-confirm-btn"));

    expect(mockState.bulkCleanupRun).toHaveBeenCalledWith(
      expect.objectContaining({
        botId: BOT_ID,
        mode: "archive",
        source: "bot_run",
        unpinnedOnly: true,
      }),
    );
    expect(mockState.bulkCleanupRun.mock.calls[0]?.[0]?.ids).toBeUndefined();
  });
});

describe("AgyBotProfileV2Section", () => {
  it("edits fallback chain, operational budgets, autonomy gates, and allowedToolScopes then saves", async () => {
    setupMockState();

    await using _screen = await render(
      <AgyBotProfileV2Section
        environmentId={ENV_PRIMARY}
        botId={BOT_ID}
        connectedApps={[{ id: "github", name: "GitHub" }]}
      />,
    );

    await expect
      .element(page.getByTestId("agy-profile-budget-status"))
      .toHaveTextContent("Warning");
    await expect.element(page.getByTestId("agy-fallback-entry-0")).toBeVisible();
    await expect.element(page.getByTestId("agy-fallback-entry-1")).toBeVisible();

    // Reorder fallback chain: move #2 up to #1, and add a 3rd entry
    await userEvent.click(page.getByTestId("agy-fallback-up-1"));
    await userEvent.click(page.getByTestId("agy-profile-add-fallback-btn"));
    await expect.element(page.getByTestId("agy-fallback-entry-2")).toBeVisible();

    // Update budget cap
    const maxTurnsInput = page.getByLabelText("Max turns per run");
    await userEvent.clear(maxTurnsInput);
    await userEvent.type(maxTurnsInput, "35");

    // Toggle shell approval gate
    await userEvent.click(page.getByTestId("agy-approval-gate-shell"));

    // Add allowed MCP tool scope for GitHub
    await userEvent.type(page.getByTestId("agy-tool-input-github"), "create_comment");
    await userEvent.click(page.getByTestId("agy-tool-add-btn-github"));
    await expect.element(page.getByTestId("agy-tool-chip-github-create_comment")).toBeVisible();

    // Save Profile v2
    await userEvent.click(page.getByTestId("agy-profile-save-btn"));

    expect(mockState.updateProfileRun).toHaveBeenCalledWith(
      expect.objectContaining({
        botId: BOT_ID,
        autoFailoverEnabled: true,
        fallbackModelChain: expect.arrayContaining([
          expect.objectContaining({
            selection: expect.objectContaining({ model: "gpt-5.4" }),
          }),
          expect.objectContaining({
            selection: expect.objectContaining({ model: "claude-sonnet-4-6" }),
          }),
        ]),
        budget: expect.objectContaining({
          maxTurnsPerRun: 35,
        }),
        autonomyPolicy: expect.objectContaining({
          requireApprovalFor: expect.arrayContaining(["git_push", "shell"]),
          allowedToolScopes: {
            github: ["list_prs", "create_comment"],
          },
        }),
      }),
    );

    const submitted = mockState.updateProfileRun.mock.calls[0]?.[0];
    expect(submitted?.fallbackModelChain?.[0]?.selection.model).toBe("gpt-5.4");
    expect(submitted?.fallbackModelChain?.[1]?.selection.model).toBe("claude-sonnet-4-6");
    expect(submitted?.fallbackModelChain).toHaveLength(3);
  });

  it("supports reversible Pause and Resume controls and canonicalizes allowedToolScopes app keys", async () => {
    setupMockState();
    const onResumeStrip = vi.fn();
    const onPauseStrip = vi.fn();

    await using stripScreen = await render(
      <div>
        <AgyBotLiveStatusStrip
          presence={makePresenceEntry({ state: "blocked", paused: true })}
          onResumeBot={onResumeStrip}
        />
        <AgyBotLiveStatusStrip
          presence={makePresenceEntry({ state: "idle", paused: false })}
          onPauseBot={onPauseStrip}
        />
      </div>,
    );

    await expect.element(page.getByTestId("agy-bot-paused-banner")).toBeVisible();
    await userEvent.click(page.getByTestId("agy-bot-resume-btn"));
    expect(onResumeStrip).toHaveBeenCalledTimes(1);
    await userEvent.click(page.getByTestId("agy-bot-pause-btn"));
    expect(onPauseStrip).toHaveBeenCalledTimes(1);
    await stripScreen.unmount();

    // Paused profile renders Resume bot banner
    mockState.profileResult = {
      ...SAMPLE_PROFILE_RESULT,
      profile: {
        ...SAMPLE_PROFILE_RESULT.profile,
        paused: true,
      },
    };

    await using pausedScreen = await render(
      <AgyBotProfileV2Section environmentId={ENV_PRIMARY} botId={BOT_ID} />,
    );
    await expect.element(page.getByTestId("agy-profile-paused-banner")).toBeVisible();
    await userEvent.click(page.getByTestId("agy-profile-resume-btn"));
    expect(mockState.updateProfileRun).toHaveBeenCalledWith({
      botId: BOT_ID,
      paused: false,
    });
    await pausedScreen.unmount();

    // Active profile supports 1-click Pause and lowercases custom app keys in allowedToolScopes
    mockState.updateProfileRun.mockClear();
    mockState.profileResult = SAMPLE_PROFILE_RESULT;
    await using _activeScreen = await render(
      <AgyBotProfileV2Section
        environmentId={ENV_PRIMARY}
        botId={BOT_ID}
        connectedApps={[{ id: "github", name: "GitHub" }]}
      />,
    );

    await userEvent.click(page.getByTestId("agy-profile-pause-btn"));
    expect(mockState.updateProfileRun).toHaveBeenCalledWith({
      botId: BOT_ID,
      paused: true,
    });

    mockState.updateProfileRun.mockClear();
    await userEvent.type(page.getByTestId("agy-scope-new-app-input"), "  Linear  ");
    await userEvent.click(page.getByTestId("agy-scope-add-app-btn"));
    await userEvent.type(page.getByTestId("agy-tool-input-linear"), "list_issues");
    await userEvent.click(page.getByTestId("agy-tool-add-btn-linear"));
    await userEvent.click(page.getByTestId("agy-profile-save-btn"));

    expect(mockState.updateProfileRun).toHaveBeenCalledWith(
      expect.objectContaining({
        botId: BOT_ID,
        autonomyPolicy: expect.objectContaining({
          allowedToolScopes: {
            github: ["list_prs"],
            linear: ["list_issues"],
          },
        }),
      }),
    );
  });
});
