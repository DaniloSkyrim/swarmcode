import "~/index.css";

import {
  EnvironmentId,
  ProjectId,
  ProviderDriverKind,
  ProviderInstanceId,
  ThreadId,
  type AgySwarmMember,
  type AgySwarmPlan,
  type AgySwarmPost,
  type AgySwarmSnapshot,
  type AgySwarmWorktreeDiffResult,
  type AgySwarmWorktreePreviewResult,
  type ScopedThreadRef,
  type ServerProvider,
} from "@t3tools/contracts";
import { AsyncResult, Atom } from "effect/reactivity";
import { useState } from "react";
import { describe, expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import { SwarmBoard } from "~/components/swarm/SwarmBoard";
import { SwarmGraph } from "~/components/swarm/SwarmGraph";
import { SwarmMemberModelControls } from "~/components/swarm/SwarmMemberModelControls";
import { SwarmMembers } from "~/components/swarm/SwarmMembers";
import { SwarmOverview } from "~/components/swarm/SwarmOverview";
import { NO_POST_FILTER, type PostFilter } from "~/components/swarm/swarmBoard.logic";
import { render } from "../../../test/render";
import {
  SwarmConsolidateWorktreesDrawer,
  SwarmStrategyPicker,
  SwarmWorktreeDiffDrawer,
} from "./index";

const ENV_ID = EnvironmentId.make("env-v2");
const COORD_THREAD_ID = ThreadId.make("thread-coordinator");
const THREAD_REF: ScopedThreadRef = {
  environmentId: ENV_ID,
  threadId: COORD_THREAD_ID,
};

type CommandCall = {
  readonly command: string;
  readonly input: unknown;
};

const { commandHarness, mockSwarmEnv } = vi.hoisted(() => {
  const allowAtom = { _isMockAllowAtom: true };
  const makeTaggedCommand = (name: string) => ({
    label: name,
    permissionAtom: () => allowAtom,
  });
  return {
    mockSwarmEnv: {
      post: makeTaggedCommand("post"),
      kill: makeTaggedCommand("kill"),
      retry: makeTaggedCommand("retry"),
      add: makeTaggedCommand("add"),
      renameSwarm: makeTaggedCommand("renameSwarm"),
      loadPosts: makeTaggedCommand("loadPosts"),
      snapshot: makeTaggedCommand("snapshot"),
      setModel: makeTaggedCommand("setModel"),
      pause: makeTaggedCommand("pause"),
      resume: makeTaggedCommand("resume"),
      redirect: makeTaggedCommand("redirect"),
      land: makeTaggedCommand("land"),
      landBatch: makeTaggedCommand("landBatch"),
      worktreePreview: makeTaggedCommand("worktreePreview"),
      worktreeDiff: makeTaggedCommand("worktreeDiff"),
      mutateDag: makeTaggedCommand("mutateDag"),
      updateBudgets: makeTaggedCommand("updateBudgets"),
      channel: makeTaggedCommand("channel"),
    },
    commandHarness: {
      calls: [] as CommandCall[],
      worktreePreviewResult: {
        coordinatorDirty: false,
        coordinatorDirtyFiles: [],
        items: [],
      } as AgySwarmWorktreePreviewResult,
      worktreeDiffResult: {
        name: "alpha",
        branch: "swarm/alpha",
        baseRef: "main",
        files: [],
        diff: "",
        truncated: false,
        dirty: false,
        dirtyFiles: [],
      } as AgySwarmWorktreeDiffResult,
      shellByThreadId: {} as Record<string, unknown>,
      providersByEnv: new Map<string, ReadonlyArray<ServerProvider>>(),
      execute: null as
        | ((
            command: { readonly label?: string },
            value: { readonly input?: unknown },
          ) => Promise<unknown>)
        | null,
    },
  };
});

const ALLOW_ATOM = Atom.make(true);
for (const entry of Object.values(mockSwarmEnv)) {
  entry.permissionAtom = () => ALLOW_ATOM as unknown as { _isMockAllowAtom: boolean };
}

function resetHarness() {
  commandHarness.calls = [];
  commandHarness.shellByThreadId = {};
  commandHarness.providersByEnv = new Map([[ENV_ID, TEST_PROVIDERS]]);
  commandHarness.execute = executeMockCommand;
  commandHarness.worktreePreviewResult = {
    coordinatorDirty: false,
    coordinatorDirtyFiles: [],
    items: [
      {
        name: "alpha",
        branch: "swarm/alpha",
        worktreePath: "/repo/.worktrees/alpha",
        baseBranch: "main",
        aheadCommits: 2,
        dirty: false,
        dirtyFiles: [],
        coordinatorDirty: false,
        coordinatorDirtyFiles: [],
        clean: true,
        conflicts: [],
        diffStat: { filesChanged: 3, insertions: 84, deletions: 12 },
        previewMethod: "merge-tree",
      },
      {
        name: "beta",
        branch: "swarm/beta",
        worktreePath: "/repo/.worktrees/beta",
        baseBranch: "main",
        aheadCommits: 1,
        dirty: true,
        dirtyFiles: ["src/conflict.ts"],
        coordinatorDirty: false,
        coordinatorDirtyFiles: [],
        clean: false,
        conflicts: ["src/conflict.ts"],
        diffStat: { filesChanged: 1, insertions: 14, deletions: 5 },
        previewMethod: "temp-worktree",
      },
    ],
  };
  commandHarness.worktreeDiffResult = {
    name: "alpha",
    branch: "swarm/alpha",
    baseRef: "main",
    files: [{ path: "apps/web/src/demo.ts", status: "M", additions: 12, deletions: 3 }],
    diff: "@@ -1,3 +1,5 @@\n-oldLine()\n+newLine()\n+addedLine()",
    truncated: true,
    dirty: true,
    dirtyFiles: ["apps/web/src/untracked.ts"],
  };
}

const TEST_PROVIDERS: ReadonlyArray<ServerProvider> = [
  {
    instanceId: ProviderInstanceId.make("claudeAgent"),
    driver: ProviderDriverKind.make("claudeAgent"),
    displayName: "Claude",
    enabled: true,
    installed: true,
    version: "1.0.0",
    status: "ready",
    auth: { status: "authenticated" },
    checkedAt: "2026-04-01T00:00:00.000Z",
    models: [
      {
        slug: "claude-sonnet-4-6",
        name: "Claude Sonnet 4.6",
        isCustom: false,
        isDefault: true,
        capabilities: null,
      },
    ],
    slashCommands: [],
    skills: [],
  },
  {
    instanceId: ProviderInstanceId.make("codex"),
    driver: ProviderDriverKind.make("codex"),
    displayName: "Codex",
    enabled: true,
    installed: true,
    version: "1.0.0",
    status: "ready",
    auth: { status: "authenticated" },
    checkedAt: "2026-04-01T00:00:00.000Z",
    models: [
      {
        slug: "gpt-5.4",
        name: "GPT-5.4",
        isCustom: false,
        isDefault: true,
        capabilities: null,
      },
    ],
    slashCommands: [],
    skills: [],
  },
];

async function executeMockCommand(
  command: { readonly label?: string },
  value: { input?: unknown },
) {
  const name = command.label ?? "unknown";
  commandHarness.calls.push({ command: name, input: value.input });
  if (name === "worktreePreview") {
    const input = value.input as { readonly names?: ReadonlyArray<string> } | undefined;
    if (input?.names && input.names.length > 0) {
      const byName = new Map(
        commandHarness.worktreePreviewResult.items.map((item) => [item.name, item]),
      );
      const reordered = input.names
        .map((itemName) => byName.get(itemName))
        .filter((item): item is NonNullable<typeof item> => item !== undefined);
      return AsyncResult.success({
        ...commandHarness.worktreePreviewResult,
        items: reordered,
      });
    }
    return AsyncResult.success(commandHarness.worktreePreviewResult);
  }
  if (name === "worktreeDiff") {
    return AsyncResult.success(commandHarness.worktreeDiffResult);
  }
  if (name === "land") {
    return AsyncResult.success({
      landed: true,
      commitHash: "abc1234",
      strategy: "merge",
      message: "Landed cleanly",
    });
  }
  if (name === "landBatch") {
    return AsyncResult.success({
      landedNames: ["alpha"],
      failedName: null,
      skippedNames: [],
      results: [
        {
          name: "alpha",
          landed: true,
          commitHash: "abc1234",
          strategy: "merge",
          message: "Landed alpha cleanly",
        },
      ],
      message: "Landed 1 worktree cleanly",
    });
  }
  if (name === "mutateDag") {
    return AsyncResult.success({
      dag: { nodes: [], ownershipConflicts: [], progressPercent: 50 },
      message: "Updated DAG",
    });
  }
  return AsyncResult.success({ message: `Executed ${name}` });
}

vi.mock("~/state/agySwarm", () => ({
  agySwarmEnvironment: mockSwarmEnv,
}));

vi.mock("~/state/use-orchestration-command", () => ({
  useOrchestrationCommand:
    (command: { readonly label?: string }) => (value: { readonly input?: unknown }) =>
      commandHarness.execute ? commandHarness.execute(command, value) : Promise.resolve(null),
}));

vi.mock("~/state/use-atom-command", () => ({
  useAtomCommand: (command: { readonly label?: string }) => (value: { readonly input?: unknown }) =>
    commandHarness.execute ? commandHarness.execute(command, value) : Promise.resolve(null),
}));

vi.mock("~/state/entities", async (importOriginal) => {
  const actual = await importOriginal<typeof import("~/state/entities")>();
  return {
    ...actual,
    useQuietThreadShell: (ref: ScopedThreadRef) =>
      commandHarness.shellByThreadId[ref.threadId] ?? null,
  };
});

vi.mock("~/state/environments", async (importOriginal) => {
  const actual = await importOriginal<typeof import("~/state/environments")>();
  return {
    ...actual,
    useEnvironmentProviders: () => commandHarness.providersByEnv,
  };
});

vi.mock("~/state/session", async (importOriginal) => {
  const actual = await importOriginal<typeof import("~/state/session")>();
  return {
    ...actual,
    useEnvironmentScope: () => true,
  };
});

vi.mock("~/hooks/useSettings", async (importOriginal) => {
  const actual = await importOriginal<typeof import("~/hooks/useSettings")>();
  return {
    ...actual,
    useEnvironmentSettings: () => ({
      providers: {},
      providerInstances: {},
      projectSettingsOverrides: {},
      projects: {},
      customModels: [],
      hiddenModels: {},
    }),
    useClientSettings: (selector: (settings: { timestampFormat: "locale" }) => unknown) =>
      selector({ timestampFormat: "locale" }),
  };
});

function makeMember(name: string, overrides: Partial<AgySwarmMember> = {}): AgySwarmMember {
  return {
    name,
    threadId: ThreadId.make(`thread-${name}`),
    role: name === "coordinator" ? "coordinator" : "worker",
    addedBy: "coordinator",
    instanceId: "anthropic",
    model: "claude-sonnet-4-6",
    workspace: "inherit",
    channels: ["main"],
    brief: `Own ${name} deliverables`,
    createdAt: "2026-04-01T10:00:00.000Z",
    killedAt: null,
    lastReadSeq: 1,
    lastPostSeq: 1,
    state: "working",
    activity: "Implementing module",
    ...overrides,
  } as AgySwarmMember;
}

function makePost(seq: number, overrides: Partial<AgySwarmPost> = {}): AgySwarmPost {
  return {
    seq,
    from: "alpha",
    text: `Post #${seq} summary`,
    mentions: [],
    channel: "main",
    kind: "post",
    createdAt: "2026-04-01T10:05:00.000Z",
    ...overrides,
  };
}

function makePlanWithV2(): AgySwarmPlan {
  return {
    goal: {
      title: "Ship Swarm v2 UI",
      line: "Live DAG, budgets, surgical controls, and guided worktree consolidation.",
    },
    strategy: "staged_pipeline",
    mode: "teamwork",
    integrityMode: "development",
    tasks: { alpha: "Build DAG view", beta: "Build consolidation drawer" },
    threads: [],
    dag: {
      progressPercent: 60,
      ownershipConflicts: [
        {
          pathA: "apps/web/src/shared.ts",
          pathB: "apps/web/src/shared.ts",
          taskIds: ["task-ui", "task-tests"],
          owners: ["alpha", "beta"],
          resolvedByWorktree: false,
        },
      ],
      nodes: [
        {
          id: "task-schema",
          title: "Verify wire schemas",
          status: "done",
          owner: "alpha",
          dependsOn: [],
          owns: ["packages/contracts/src/agy.ts"],
          stage: "design",
          verificationEvidence: "vp test run agy.test.ts passed",
        },
        {
          id: "task-ui",
          title: "Build Swarm v2 widgets",
          status: "blocked",
          owner: "alpha",
          dependsOn: ["task-schema"],
          owns: ["apps/web/src/shared.ts"],
          stage: "build",
          blockedReason: "Waiting on API confirmation",
        },
        {
          id: "task-tests",
          title: "Run Chromium verification",
          status: "ready",
          owner: "beta",
          dependsOn: ["task-ui"],
          owns: ["apps/web/src/shared.ts"],
          stage: "verify",
        },
      ],
    },
    budgets: {
      swarm: {
        maxTokensPerRun: 100_000,
        maxTurnsPerRun: 20,
        maxDurationSec: 3600,
        maxDailyTokens: null,
        maxDailySpendUsd: 5,
        warningThresholdPct: 80,
        onExceed: "pause_and_ask",
      },
    },
    timeline: [
      {
        id: "ev-1",
        kind: "diff_landed",
        title: "Landed alpha worktree",
        summary: "Merged 3 files cleanly into main.",
        member: "alpha",
        path: "apps/web/src/agy/swarm/SwarmDagView.tsx",
        at: "2026-04-01T10:15:00.000Z",
      },
      {
        id: "ev-2",
        kind: "screenshot",
        title: "Captured overview screenshot",
        member: "beta",
        path: "/tmp/swarm-overview.png",
        at: "2026-04-01T10:20:00.000Z",
      },
    ],
    executiveSummary: {
      status: "completed",
      headline: "Swarm v2 web upgrade landed cleanly",
      filesChanged: 11,
      insertions: 920,
      deletions: 48,
      commitsLanded: 4,
      verificationEvidence: ["SwarmV2.browser.test.tsx: 7/7 passed"],
      keyDecisions: ["Reused LegendList virtualization over >15 members"],
      openIssues: ["Follow-up Wave C mounts SwarmStrategyPicker in ChatComposer"],
      artifacts: [{ label: "Spec", path: "docs/swarm-v2.md" }],
      generatedAt: "2026-04-01T10:30:00.000Z",
    },
  };
}

function makeSnapshot(overrides: Partial<AgySwarmSnapshot> = {}): AgySwarmSnapshot {
  const members: ReadonlyArray<AgySwarmMember> = [
    makeMember("coordinator", { state: "waiting" }),
    makeMember("alpha", {
      state: "working",
      workspace: "worktree",
      branch: "swarm/alpha",
      worktreePath: "/repo/.worktrees/alpha",
      worktreeUnmergedCommits: 2,
      failoverCount: 1,
      activeFailoverFrom: "anthropic/claude-opus-4-6",
      budgetStatus: "warning",
      estimatedCostUsd: 4.2,
      metrics: {
        turns: 8,
        inputTokens: 60_000,
        outputTokens: 25_000,
        cachedInputTokens: 10_000,
        reasoningTokens: 2_000,
        totalTokens: 85_000,
      },
    }),
    makeMember("beta", {
      state: "waiting",
      paused: true,
      workspace: "worktree",
      branch: "swarm/beta",
      worktreePath: "/repo/.worktrees/beta",
      worktreeUnmergedCommits: 1,
      worktreeDirty: true,
    }),
  ];
  const posts: ReadonlyArray<AgySwarmPost> = [
    makePost(1, {
      from: "alpha",
      text: "Long report auto-spilled to shared directory.",
      spillPath: "/shared/spills/post-1.md",
    }),
  ];
  return {
    id: "swarm-v2",
    kind: "teamwork",
    title: "Swarm v2 Upgrade",
    coordinatorThreadId: COORD_THREAD_ID,
    createdAt: "2026-04-01T10:00:00.000Z",
    doneAt: null,
    channels: [
      { name: "main", topic: "Primary coordination", createdBy: "coordinator", archived: false },
      { name: "ui-review", topic: "Web UI checks", createdBy: "coordinator", archived: false },
    ],
    members,
    posts,
    head: posts.length,
    metrics: {
      turns: 8,
      inputTokens: 60_000,
      outputTokens: 25_000,
      cachedInputTokens: 10_000,
      reasoningTokens: 2_000,
      totalTokens: 85_000,
    },
    plan: makePlanWithV2(),
    ...overrides,
  } as unknown as AgySwarmSnapshot;
}

describe("Swarm v2 Web UI", () => {
  it("SwarmStrategyPicker updates composer text for strategies, budget presets, and role model hints, supports clear, and hides on /swarm board (including stacked)", async () => {
    resetHarness();
    const onBudgetChange = vi.fn();

    function PickerHarness() {
      const [text, setText] = useState("Build the billing dashboard");
      return (
        <div>
          <SwarmStrategyPicker
            composerText={text}
            onComposerTextChange={setText}
            onBudgetPresetChange={onBudgetChange}
          />
          <output data-testid="composer-text-preview">{text}</output>
        </div>
      );
    }

    {
      await using screen = await render(<PickerHarness />);
      await userEvent.click(screen.getByTestId("swarm-strategy-picker-trigger"));
      await expect.element(page.getByTestId("swarm-strategy-picker-popover")).toBeVisible();
      await expect
        .element(page.getByTestId("swarm-strategy-option-coordinator_specialists"))
        .toBeVisible();
      await expect.element(page.getByTestId("swarm-strategy-option-fanout_fanin")).toBeVisible();
      await expect.element(page.getByTestId("swarm-strategy-option-staged_pipeline")).toBeVisible();
      await expect.element(page.getByTestId("swarm-strategy-option-adversarial")).toBeVisible();

      await userEvent.click(page.getByTestId("swarm-strategy-option-staged_pipeline"));
      await expect
        .element(page.getByTestId("composer-text-preview"))
        .toHaveTextContent("/teamwork --strategy=staged_pipeline Build the billing dashboard");

      await userEvent.click(page.getByTestId("swarm-strategy-budget-compact"));
      expect(onBudgetChange).toHaveBeenCalledWith(
        "compact",
        expect.objectContaining({ maxTokensPerRun: 200_000 }),
      );
      await expect
        .element(page.getByTestId("composer-text-preview"))
        .toHaveTextContent(
          "/teamwork --strategy=staged_pipeline --budget=light Build the billing dashboard",
        );

      await userEvent.click(page.getByTestId("swarm-strategy-role-hints-toggle"));
      const explorerInput = page.getByTestId("swarm-strategy-role-hint-explorer");
      await expect.element(explorerInput).toBeVisible();
      await userEvent.type(explorerInput, "claude-opus-4-6");
      await expect
        .element(page.getByTestId("composer-text-preview"))
        .toHaveTextContent(
          "/teamwork --strategy=staged_pipeline --budget=light --role-model=explorer=claude-opus-4-6 Build the billing dashboard",
        );

      // Clearing budget and role model hint strips the directives cleanly.
      await userEvent.click(page.getByTestId("swarm-strategy-budget-none"));
      await expect
        .element(page.getByTestId("composer-text-preview"))
        .toHaveTextContent(
          "/teamwork --strategy=staged_pipeline --role-model=explorer=claude-opus-4-6 Build the billing dashboard",
        );

      await userEvent.clear(explorerInput);
      await expect
        .element(page.getByTestId("composer-text-preview"))
        .toHaveTextContent("/teamwork --strategy=staged_pipeline Build the billing dashboard");

      await userEvent.click(page.getByTestId("swarm-strategy-clear"));
      await expect
        .element(page.getByTestId("composer-text-preview"))
        .toHaveTextContent("/teamwork Build the billing dashboard");
    }

    // Works with ZERO optional callbacks (ChatComposer mount shape).
    function UnwiredPickerHarness() {
      const [text, setText] = useState("/swarm --strategy=staged_pipeline Ship release");
      return (
        <div>
          <SwarmStrategyPicker composerText={text} onComposerTextChange={setText} />
          <output data-testid="unwired-composer-preview">{text}</output>
        </div>
      );
    }

    {
      await using unwiredScreen = await render(<UnwiredPickerHarness />);
      await userEvent.click(unwiredScreen.getByTestId("swarm-strategy-picker-trigger"));
      await expect.element(page.getByTestId("swarm-strategy-budget-extended")).toBeVisible();
      await userEvent.click(page.getByTestId("swarm-strategy-budget-extended"));
      await expect
        .element(page.getByTestId("unwired-composer-preview"))
        .toHaveTextContent("/swarm --strategy=staged_pipeline --budget=deep Ship release");
    }

    {
      await using boardScreen = await render(
        <SwarmStrategyPicker composerText="/swarm board" onComposerTextChange={vi.fn()} />,
      );
      await expect
        .element(boardScreen.getByTestId("swarm-strategy-picker-trigger"))
        .not.toBeInTheDocument();
    }

    {
      await using stackedBoardScreen = await render(
        <SwarmStrategyPicker composerText="/plan /swarm board" onComposerTextChange={vi.fn()} />,
      );
      await expect
        .element(stackedBoardScreen.getByTestId("swarm-strategy-picker-trigger"))
        .not.toBeInTheDocument();
    }
  });

  it("SwarmOverview renders strategy badge, DAG progress, budget burn modal, timeline preview, executive summary, and pause/resume", async () => {
    resetHarness();
    const swarm = makeSnapshot();

    await using screen = await render(
      <div className="flex h-[780px] w-[520px] flex-col bg-background text-foreground">
        <SwarmOverview
          swarm={swarm}
          threadRef={THREAD_REF}
          onOpenMember={vi.fn()}
          onFilterBoardByMember={vi.fn()}
          onNavigateToMember={vi.fn()}
        />
      </div>,
    );

    await expect
      .element(screen.getByTestId("swarm-overview-strategy-badge"))
      .toHaveTextContent("Staged Pipeline");
    await expect.element(screen.getByTestId("swarm-executive-summary")).toBeVisible();
    await expect.element(screen.getByText("Swarm v2 web upgrade landed cleanly")).toBeVisible();
    await expect
      .element(screen.getByTestId("swarm-overview-progress").getByText("1 of 3 DAG tasks done"))
      .toBeVisible();

    const budgetSection = screen.getByTestId("swarm-overview-budget");
    await expect.element(budgetSection).toBeVisible();
    expect(budgetSection.element().getAttribute("data-budget-status")).toBe("warning");

    // Edit budgets modal -> updateBudgets RPC
    await userEvent.click(screen.getByTestId("swarm-budget-edit-button"));
    await userEvent.click(page.getByTestId("swarm-budget-save-button"));
    expect(commandHarness.calls.some((call) => call.command === "updateBudgets")).toBe(true);

    // Pause/Resume Swarm button -> resume (since beta is paused)
    await userEvent.click(screen.getByTestId("swarm-overview-pause-resume"));
    expect(commandHarness.calls.some((call) => call.command === "resume")).toBe(true);

    // Clickable timeline item opens preview dialog
    await expect.element(screen.getByTestId("swarm-overview-timeline")).toBeVisible();
    await userEvent.click(screen.getByTestId("timeline-preview-ev-2"));
    await expect.element(page.getByTestId("timeline-preview-dialog-body")).toBeVisible();
  });

  it("SwarmGraph defaults to Task DAG with nodes, conflicts, mutations, and toggles to Communication Graph", async () => {
    resetHarness();
    const swarm = makeSnapshot();

    await using screen = await render(
      <div className="flex h-[720px] w-[620px] flex-col bg-background text-foreground">
        <SwarmGraph swarm={swarm} threadRef={THREAD_REF} />
      </div>,
    );

    await expect.element(screen.getByTestId("swarm-dag-view")).toBeVisible();
    await expect.element(screen.getByTestId("swarm-dag-conflicts-banner")).toBeVisible();
    await expect.element(screen.getByTestId("swarm-dag-node-task-ui")).toBeVisible();

    // Select blocked node and trigger Unblock + Remove mutations
    await userEvent.click(screen.getByTestId("swarm-dag-node-task-ui"));
    await expect.element(screen.getByTestId("swarm-dag-node-inspector")).toBeVisible();
    await userEvent.click(screen.getByTestId("swarm-dag-unblock-button"));
    expect(
      commandHarness.calls.some(
        (call) =>
          call.command === "mutateDag" &&
          (call.input as { mutation?: { kind?: string; nodeId?: string } }).mutation?.kind ===
            "unblock" &&
          (call.input as { mutation?: { nodeId?: string } }).mutation?.nodeId === "task-ui",
      ),
    ).toBe(true);

    await userEvent.click(screen.getByTestId("swarm-dag-remove-button"));
    expect(
      commandHarness.calls.some(
        (call) =>
          call.command === "mutateDag" &&
          (call.input as { mutation?: { kind?: string; nodeId?: string } }).mutation?.kind ===
            "remove_node",
      ),
    ).toBe(true);

    // Add task dialog -> upsert_node
    await userEvent.click(screen.getByTestId("swarm-dag-add-task-button"));
    await userEvent.fill(page.getByLabelText("Task ID"), "task-docs");
    await userEvent.fill(page.getByLabelText("Title"), "Update release notes");
    await userEvent.click(page.getByTestId("swarm-dag-create-submit"));
    expect(
      commandHarness.calls.some(
        (call) =>
          call.command === "mutateDag" &&
          (call.input as { mutation?: { kind?: string; node?: { id?: string } } }).mutation
            ?.kind === "upsert_node" &&
          (call.input as { mutation?: { node?: { id?: string } } }).mutation?.node?.id ===
            "task-docs",
      ),
    ).toBe(true);

    // Switch to Communication Graph
    await userEvent.click(screen.getByTestId("swarm-graph-mode-comm"));
    await expect.element(screen.getByTestId("swarm-dag-view")).not.toBeInTheDocument();
  });

  it("SwarmMembers exposes Pause/Resume, Redirect, Direct Land, Inspect Diff, and virtualizes >15 members", async () => {
    resetHarness();
    const swarm = makeSnapshot();

    await using screen = await render(
      <div className="flex h-[760px] w-[520px] flex-col bg-background text-foreground">
        <SwarmMembers swarm={swarm} threadRef={THREAD_REF} focusedMember="alpha" />
      </div>,
    );

    await expect.element(screen.getByTestId("member-paused-badge-beta")).toBeVisible();
    await expect.element(screen.getByTestId("member-failover-badge-alpha")).toBeVisible();
    await expect.element(screen.getByTestId("member-budget-badge-alpha")).toBeVisible();

    // Pause alpha
    await userEvent.click(screen.getByTestId("member-pause-resume-alpha"));
    expect(
      commandHarness.calls.some(
        (call) => call.command === "pause" && (call.input as { name?: string }).name === "alpha",
      ),
    ).toBe(true);

    // Redirect alpha
    await userEvent.click(screen.getByTestId("member-redirect-trigger-alpha"));
    await userEvent.fill(
      page.getByLabelText("Redirect instruction for alpha"),
      "Prioritize DAG conflict badges first",
    );
    await userEvent.click(page.getByTestId("member-redirect-submit-alpha"));
    expect(
      commandHarness.calls.some(
        (call) =>
          call.command === "redirect" &&
          (call.input as { name?: string; instruction?: string }).instruction ===
            "Prioritize DAG conflict badges first",
      ),
    ).toBe(true);

    // Direct Land popover runs worktreePreview and executes land
    await userEvent.click(screen.getByTestId("member-land-trigger-alpha"));
    await expect.element(page.getByTestId("member-land-popover-alpha")).toBeVisible();
    await userEvent.click(page.getByTestId("member-land-submit-alpha"));
    expect(
      commandHarness.calls.some(
        (call) => call.command === "land" && (call.input as { name?: string }).name === "alpha",
      ),
    ).toBe(true);
  });

  it("SwarmMembers virtualizes large member lists (>15 members)", async () => {
    resetHarness();
    const manyMembers: AgySwarmMember[] = [
      makeMember("coordinator", { state: "waiting" }),
      ...Array.from({ length: 18 }, (_, index) => makeMember(`worker-${index + 1}`)),
    ];
    await using bigScreen = await render(
      <div className="flex h-[640px] w-[520px] flex-col bg-background text-foreground">
        <SwarmMembers swarm={makeSnapshot({ members: manyMembers })} threadRef={THREAD_REF} />
      </div>,
    );
    await expect.element(bigScreen.getByTestId("swarm-members-virtualized")).toBeVisible();
  });

  it("SwarmMemberModelControls prompts cross-provider confirmation for working worker and calls setModel with stopIfWorking", async () => {
    resetHarness();
    const alphaThreadId = ThreadId.make("thread-alpha");
    commandHarness.shellByThreadId[alphaThreadId] = {
      id: alphaThreadId,
      projectId: ProjectId.make("proj-1"),
      modelSelection: {
        instanceId: ProviderInstanceId.make("claudeAgent"),
        model: "claude-sonnet-4-6",
      },
      runtime: { activeRunId: "run-1", status: "running" },
    };

    await using screen = await render(
      <div className="p-4">
        <SwarmMemberModelControls
          threadRef={{ environmentId: ENV_ID, threadId: alphaThreadId }}
          swarmThreadRef={THREAD_REF}
          memberName="alpha"
          fallbackModel="claude-sonnet-4-6"
          memberState="working"
          failoverCount={2}
          activeFailoverFrom="anthropic/claude-opus-4-6"
          budgetStatus="exceeded"
        />
      </div>,
    );

    await expect.element(screen.getByTestId("member-failover-badge-alpha")).toBeVisible();
    await expect.element(screen.getByTestId("member-budget-badge-alpha")).toBeVisible();

    await userEvent.click(screen.getByRole("button", { name: "Model for alpha" }));
    const search = page.getByPlaceholder("Search models...");
    await search.fill("GPT-5.4");
    await userEvent.click(page.getByRole("option", { name: /GPT-5\.4/ }));

    await expect.element(page.getByTestId("set-model-confirm-alpha")).toBeVisible();
    await userEvent.click(page.getByTestId("set-model-confirm-submit-alpha"));

    expect(
      commandHarness.calls.some(
        (call) =>
          call.command === "setModel" &&
          (call.input as { stopIfWorking?: boolean; resume?: boolean; model?: string })
            .stopIfWorking === true &&
          (call.input as { resume?: boolean }).resume === true &&
          (call.input as { model?: string }).model === "codex/gpt-5.4",
      ),
    ).toBe(true);
  });

  it("SwarmWorktreeDiffDrawer and SwarmConsolidateWorktreesDrawer inspect diffs, land clean batch, and spawn conflict resolver", async () => {
    resetHarness();
    const swarm = makeSnapshot();

    await using diffScreen = await render(
      <SwarmWorktreeDiffDrawer
        open
        onOpenChange={vi.fn()}
        threadRef={THREAD_REF}
        memberName="alpha"
      />,
    );
    await expect.element(page.getByTestId("swarm-worktree-diff-drawer")).toBeVisible();
    await expect.element(page.getByTestId("swarm-worktree-diff-dirty")).toBeVisible();
    await expect.element(page.getByTestId("swarm-worktree-diff-truncated")).toBeVisible();
    await expect
      .element(page.getByTestId("swarm-worktree-diff-files").getByText("apps/web/src/demo.ts"))
      .toBeVisible();
    await expect
      .element(page.getByTestId("swarm-worktree-diff-patch").getByText("+newLine()"))
      .toBeVisible();
    expect(diffScreen.container).toBeTruthy();

    await using consolidateScreen = await render(
      <SwarmConsolidateWorktreesDrawer
        open
        onOpenChange={vi.fn()}
        swarm={swarm}
        threadRef={THREAD_REF}
      />,
    );
    await expect.element(page.getByTestId("swarm-consolidate-drawer")).toBeVisible();
    await expect
      .element(page.getByTestId("swarm-consolidate-item-alpha").getByText("merge-tree"))
      .toBeVisible();
    await expect
      .element(
        page
          .getByTestId("swarm-consolidate-item-beta")
          .getByText(/src\/conflict\.ts/)
          .first(),
      )
      .toBeVisible();

    // Reordering branches passes `names: orderedNames` to worktreePreview and refreshes with the new order.
    await userEvent.click(page.getByTestId("swarm-consolidate-move-down-alpha"));
    expect(
      commandHarness.calls.some(
        (call) =>
          call.command === "worktreePreview" &&
          JSON.stringify((call.input as { names?: string[] }).names) ===
            JSON.stringify(["beta", "alpha"]),
      ),
    ).toBe(true);

    const previewCallsBeforeRefresh = commandHarness.calls.filter(
      (call) => call.command === "worktreePreview",
    ).length;
    await userEvent.click(page.getByTestId("swarm-consolidate-refresh"));
    const previewCallsAfterRefresh = commandHarness.calls.filter(
      (call) => call.command === "worktreePreview",
    );
    expect(previewCallsAfterRefresh.length).toBeGreaterThan(previewCallsBeforeRefresh);
    expect(
      (previewCallsAfterRefresh.at(-1)?.input as { names?: string[] } | undefined)?.names,
    ).toEqual(["beta", "alpha"]);

    await userEvent.click(page.getByTestId("swarm-consolidate-land-clean"));
    expect(
      commandHarness.calls.some(
        (call) =>
          call.command === "landBatch" &&
          (call.input as { stopOnConflict?: boolean; names?: string[] }).stopOnConflict === true &&
          (call.input as { names?: string[] }).names?.includes("alpha"),
      ),
    ).toBe(true);

    await userEvent.click(page.getByTestId("swarm-consolidate-resolve-beta"));
    expect(
      commandHarness.calls.some(
        (call) =>
          call.command === "add" &&
          String((call.input as { name?: string }).name ?? "").startsWith("resolve-beta"),
      ),
    ).toBe(true);
    expect(consolidateScreen.container).toBeTruthy();
  });

  it("SwarmBoard creates and archives channels via channel RPC and previews spillPath", async () => {
    resetHarness();
    const swarm = makeSnapshot();

    function BoardHarness() {
      const [filter, setFilter] = useState<PostFilter>(NO_POST_FILTER);
      const [follow, setFollow] = useState(true);
      return (
        <div className="flex h-[700px] w-[520px] flex-col bg-background text-foreground">
          <SwarmBoard
            swarm={swarm}
            threadRef={THREAD_REF}
            filter={filter}
            onFilterChange={setFilter}
            follow={follow}
            onFollowChange={setFollow}
          />
        </div>
      );
    }

    await using screen = await render(<BoardHarness />);

    // Spill preview popover
    await userEvent.click(screen.getByTestId("post-spill-trigger-1"));
    await expect
      .element(page.getByTestId("post-spill-popover-1").getByText("/shared/spills/post-1.md"))
      .toBeVisible();

    // Channel create & archive popover
    await userEvent.click(screen.getByTestId("swarm-board-manage-channels-trigger"));
    await expect.element(page.getByTestId("swarm-board-manage-channels-popover")).toBeVisible();
    await userEvent.fill(page.getByLabelText("New channel"), "perf-audit");
    await userEvent.fill(page.getByLabelText("Topic (optional)"), "Latency checks");
    await userEvent.click(page.getByTestId("swarm-board-create-channel-submit"));
    expect(
      commandHarness.calls.some(
        (call) =>
          call.command === "channel" &&
          (call.input as { op?: string; channel?: string }).op === "create" &&
          (call.input as { channel?: string }).channel === "perf-audit",
      ),
    ).toBe(true);

    await userEvent.click(screen.getByTestId("swarm-board-manage-channels-trigger"));
    await userEvent.click(page.getByTestId("swarm-board-archive-channel-ui-review"));
    expect(
      commandHarness.calls.some(
        (call) =>
          call.command === "channel" &&
          (call.input as { op?: string; channel?: string }).op === "archive" &&
          (call.input as { channel?: string }).channel === "ui-review",
      ),
    ).toBe(true);
  });
});
