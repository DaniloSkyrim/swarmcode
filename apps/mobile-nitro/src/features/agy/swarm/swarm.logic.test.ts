import {
  BotId,
  ThreadId,
  type AgySwarmMember,
  type AgySwarmPost,
  type AgySwarmSnapshot,
  type AgySwarmTaskNode,
  type AgySwarmWorktreePreviewItem,
  type AgySwarmWorktreePreviewResult,
} from "@t3tools/contracts";
import * as Layer from "effect/Layer";
import { Atom } from "effect/reactivity";
import { describe, expect, it, vi } from "vite-plus/test";

vi.mock("../../../connection/runtime.ts", () => ({
  connectionAtomRuntime: Atom.runtime(Layer.empty),
  serverConfigOptions: {},
}));

import {
  computeDagLayout,
  computeSwarmBudgetBurn,
  computeSwarmProgress,
} from "../../../state/agySwarm.ts";
import {
  buildSwarmBudgetUpdateInput,
  classifyWorktreePreviewItem,
  evaluateHotSwapModelGuard,
  filterBoardPosts,
  formatCompactTokens,
  formatCostUsd,
  formatDurationCompact,
  groupDagLayers,
  hasOlderBoardPosts,
  isCrossProviderModelSwitch,
  isDirtyWorktreeError,
  isMemberStalled,
  isStopIfWorkingRequiredError,
  isValidSwarmMemberName,
  mergeBoardPosts,
  parseOwnedPaths,
  parseProviderPrefix,
  resolveBoardChannels,
  resolveTaskDependencies,
  shouldShowConsolidateLearnings,
  slugifyTaskId,
  suggestRecruitMemberName,
  summarizeSwarmHeader,
  summarizeWorktreePreview,
} from "./swarm.logic.ts";

function makeMember(
  overrides: Partial<AgySwarmMember> & {
    readonly name: string;
    readonly state: AgySwarmMember["state"];
  },
): AgySwarmMember {
  const { name, state, ...rest } = overrides;
  return {
    name,
    role: "worker",
    addedBy: "coordinator",
    instanceId: "anthropic",
    state,
    threadId: ThreadId.make(`thread-${name}`),
    model: "claude-sonnet-4-6",
    workspace: "worktree",
    channels: ["main"],
    brief: "Implement slice",
    createdAt: "2026-04-02T10:00:00.000Z",
    killedAt: null,
    lastReadSeq: 0,
    lastPostSeq: null,
    activity: null,
    paused: false,
    lastFailureClass: null,
    estimatedCostUsd: 0.4,
    ...rest,
  } as AgySwarmMember;
}

function makeTaskNode(
  overrides: Partial<AgySwarmTaskNode> & { readonly id: string; readonly title: string },
): AgySwarmTaskNode {
  return {
    status: "pending",
    owner: null,
    dependsOn: [],
    owns: [],
    ...overrides,
  };
}

function makeSnapshot(overrides: Partial<AgySwarmSnapshot> = {}): AgySwarmSnapshot {
  return {
    id: "swarm-1",
    kind: "swarm",
    title: "Mobile Nitro Upgrade",
    coordinatorThreadId: ThreadId.make("thread-coord"),
    createdAt: "2026-04-02T10:00:00.000Z",
    doneAt: null,
    plan: {
      goal: { title: "Ship M6", line: "Complete Nitro swarm & unification UI" },
      tasks: {},
      threads: [],
      strategy: "staged_pipeline",
      budgets: {
        swarm: {
          maxTokensPerRun: 100_000,
          maxTurnsPerRun: null,
          maxDurationSec: null,
          maxDailyTokens: null,
          maxDailySpendUsd: null,
          warningThresholdPct: 80,
          onExceed: "pause_and_ask",
        },
      },
      dag: {
        nodes: [
          makeTaskNode({
            id: "spec",
            title: "Design contracts",
            status: "done",
            owner: "architect",
            stage: "scope",
            owns: ["packages/contracts/**"],
          }),
          makeTaskNode({
            id: "impl-ui",
            title: "Build Nitro UI",
            status: "in_progress",
            owner: "frontend",
            stage: "implement",
            dependsOn: ["spec"],
            owns: ["apps/mobile-nitro/**"],
          }),
          makeTaskNode({
            id: "verify",
            title: "Run verification",
            status: "blocked",
            owner: "verifier",
            stage: "verify",
            dependsOn: ["impl-ui"],
            blockedReason: "Waiting on UI slice",
          }),
        ],
        ownershipConflicts: [],
        progressPercent: 50,
      },
    },
    channels: [{ name: "main", topic: "Main board", createdBy: "coordinator", archived: false }],
    members: [
      makeMember({
        name: "coordinator",
        role: "coordinator",
        state: "waiting",
        workspace: "inherit",
        metrics: {
          turns: 4,
          inputTokens: 20_000,
          outputTokens: 5_000,
          cachedInputTokens: 0,
          reasoningTokens: 0,
          totalTokens: 25_000,
        },
      }),
      makeMember({
        name: "frontend",
        state: "working",
        metrics: {
          turns: 6,
          inputTokens: 50_000,
          outputTokens: 10_000,
          cachedInputTokens: 0,
          reasoningTokens: 0,
          totalTokens: 60_000,
        },
      }),
      makeMember({
        name: "verifier",
        state: "needs-input",
        paused: true,
      }),
      makeMember({
        name: "retired-worker",
        state: "killed",
        killedAt: "2026-04-02T10:15:00.000Z",
      }),
    ],
    posts: [
      {
        seq: 10,
        from: "coordinator",
        text: "@frontend start",
        mentions: ["frontend"],
        channel: "main",
        kind: "post",
        createdAt: "2026-04-02T10:01:00.000Z",
      },
    ],
    head: 10,
    totalPostCount: 10,
    oldestIncludedSeq: 10,
    ...overrides,
  };
}

describe("swarm.logic", () => {
  it("summarizes active, waiting, stalled, paused counts and >=80% budget warnings", () => {
    const snapshot = makeSnapshot();
    const progress = computeSwarmProgress(snapshot);
    const budgetBurn = computeSwarmBudgetBurn(snapshot);
    const summary = summarizeSwarmHeader(snapshot, progress, budgetBurn);

    expect(summary.title).toBe("Mobile Nitro Upgrade");
    expect(summary.liveCount).toBe(3); // excludes killed
    expect(summary.workingCount).toBe(1);
    expect(summary.waitingCount).toBe(1);
    expect(summary.stalledCount).toBe(1);
    expect(summary.pausedCount).toBe(1);
    expect(summary.strategyPreset?.mode).toBe("staged_pipeline");
    expect(summary.budgetPeakPercent).toBe(85);
    expect(summary.showBudgetWarning).toBe(true);
    expect(summary.showProgressPercent).toBe(true);
    expect(summary.progressPercent).toBeGreaterThan(0);
  });

  it("classifies stopped non-paused members on active swarms as stalled", () => {
    const snapshot = makeSnapshot();
    const stoppedUnpaused = makeMember({ name: "stuck", state: "stopped", paused: false });
    const stoppedPaused = makeMember({ name: "paused-one", state: "stopped", paused: true });
    const failedWaiting = makeMember({
      name: "errored",
      state: "waiting",
      lastFailureClass: "error",
    });

    expect(isMemberStalled(stoppedUnpaused, snapshot)).toBe(true);
    expect(isMemberStalled(stoppedPaused, snapshot)).toBe(false);
    expect(isMemberStalled(failedWaiting, snapshot)).toBe(true);
  });

  it("groups DAG layout into ordered topological rank layers with stage and status counts", () => {
    const snapshot = makeSnapshot();
    const layout = computeDagLayout(snapshot.plan!.dag!);
    const layers = groupDagLayers(layout);

    expect(layers).toHaveLength(3);
    expect(layers[0]?.rank).toBe(0);
    expect(layers[0]?.stages).toEqual(["scope"]);
    expect(layers[0]?.doneCount).toBe(1);
    expect(layers[1]?.nodes.map((n) => n.id)).toEqual(["impl-ui"]);
    expect(layers[2]?.blockedCount).toBe(1);

    const nodeById = new Map(snapshot.plan!.dag!.nodes.map((n) => [n.id, n]));
    const deps = resolveTaskDependencies(snapshot.plan!.dag!.nodes[1]!, nodeById);
    expect(deps).toEqual([
      { id: "spec", title: "Design contracts", satisfied: true, missing: false },
    ]);
  });

  it("parses owned paths and slugifies unique DAG task IDs", () => {
    expect(parseOwnedPaths("apps/a/**, apps/b/**\napps/a/**\n")).toEqual([
      "apps/a/**",
      "apps/b/**",
    ]);
    const existing = new Set(["build-ui", "build-ui-2"]);
    expect(slugifyTaskId("Build UI!", existing)).toBe("build-ui-3");
  });

  it("enforces stopIfWorking confirmation rules for working cross-provider hot-swaps", () => {
    const workingAnthropic = makeMember({
      name: "backend",
      state: "working",
      instanceId: "anthropic",
      model: "claude-sonnet-4-6",
    });
    const waitingAnthropic = makeMember({
      name: "idle-worker",
      state: "waiting",
      instanceId: "anthropic",
      model: "claude-sonnet-4-6",
    });

    expect(parseProviderPrefix("openai/gpt-5.4")).toBe("openai");
    expect(parseProviderPrefix("claude-opus-4-6")).toBeNull();
    expect(isCrossProviderModelSwitch(workingAnthropic, "openai/gpt-5.4")).toBe(true);
    expect(isCrossProviderModelSwitch(workingAnthropic, "anthropic/claude-opus-4-6")).toBe(false);

    expect(evaluateHotSwapModelGuard(workingAnthropic, "openai/gpt-5.4")).toEqual({
      isWorking: true,
      isCrossProvider: true,
      requiresStopConfirmation: true,
    });
    expect(evaluateHotSwapModelGuard(workingAnthropic, "anthropic/claude-opus-4-6")).toEqual({
      isWorking: true,
      isCrossProvider: false,
      requiresStopConfirmation: false,
    });
    expect(evaluateHotSwapModelGuard(waitingAnthropic, "openai/gpt-5.4")).toEqual({
      isWorking: false,
      isCrossProvider: true,
      requiresStopConfirmation: false,
    });

    expect(
      isStopIfWorkingRequiredError("Pass stopIfWorking: true to switch while it is working"),
    ).toBe(true);
    expect(isDirtyWorktreeError("Worktree has uncommitted changes; pass force: true")).toBe(true);
  });

  it("merges older and live board posts without duplicates and filters channels", () => {
    const older: AgySwarmPost[] = [
      {
        seq: 1,
        from: "coordinator",
        text: "Brief",
        mentions: [],
        channel: "main",
        kind: "brief",
        createdAt: "2026-04-02T10:00:00.000Z",
      },
      {
        seq: 2,
        from: "frontend",
        text: "Done in design",
        mentions: ["coordinator"],
        channel: "design",
        kind: "post",
        createdAt: "2026-04-02T10:00:30.000Z",
        spillPath: "/tmp/spill.md",
      },
    ];
    const live: AgySwarmPost[] = [
      older[1]!,
      {
        seq: 3,
        from: "coordinator",
        text: "Ack",
        mentions: ["frontend"],
        channel: "main",
        kind: "post",
        createdAt: "2026-04-02T10:01:00.000Z",
      },
    ];

    const merged = mergeBoardPosts(live, older);
    expect(merged.map((p) => p.seq)).toEqual([1, 2, 3]);
    expect(filterBoardPosts(merged, "main", false).map((p) => p.seq)).toEqual([3]);
    expect(filterBoardPosts(merged, "main", true).map((p) => p.seq)).toEqual([1, 3]);
    expect(filterBoardPosts(merged, "*", false).map((p) => p.seq)).toEqual([2, 3]);

    const channels = resolveBoardChannels([], merged);
    expect(channels.map((c) => c.name)).toEqual(["main", "design"]);

    const snap = makeSnapshot({ posts: live, oldestIncludedSeq: 2, totalPostCount: 3 });
    expect(hasOlderBoardPosts(snap, [], null)).toBe(true);
    expect(hasOlderBoardPosts(snap, older, false)).toBe(false);
  });

  it("classifies worktree preview statuses and computes cleanLandableNames", () => {
    const cleanItem: AgySwarmWorktreePreviewItem = {
      name: "frontend",
      branch: "swarm/frontend",
      worktreePath: "/wt/frontend",
      baseBranch: "main",
      aheadCommits: 2,
      dirty: false,
      dirtyFiles: [],
      coordinatorDirty: false,
      coordinatorDirtyFiles: [],
      clean: true,
      conflicts: [],
      diffStat: { filesChanged: 3, insertions: 120, deletions: 15 },
      previewMethod: "merge-tree",
    };
    const conflictItem: AgySwarmWorktreePreviewItem = {
      ...cleanItem,
      name: "backend",
      clean: false,
      conflicts: ["packages/contracts/src/agy.ts"],
    };
    const dirtyItem: AgySwarmWorktreePreviewItem = {
      ...cleanItem,
      name: "qa",
      dirty: true,
      dirtyFiles: ["scratch.log"],
    };
    const errorItem: AgySwarmWorktreePreviewItem = {
      ...cleanItem,
      name: "broken",
      error: "git merge-tree failed",
    };

    expect(classifyWorktreePreviewItem(cleanItem)).toBe("clean");
    expect(classifyWorktreePreviewItem(conflictItem)).toBe("conflict");
    expect(classifyWorktreePreviewItem(dirtyItem)).toBe("dirty");
    expect(classifyWorktreePreviewItem(errorItem)).toBe("error");

    const preview: AgySwarmWorktreePreviewResult = {
      coordinatorDirty: false,
      coordinatorDirtyFiles: [],
      items: [cleanItem, conflictItem, dirtyItem, errorItem],
    };
    const summary = summarizeWorktreePreview(preview);
    expect(summary.total).toBe(4);
    expect(summary.cleanCount).toBe(1);
    expect(summary.conflictCount).toBe(1);
    expect(summary.dirtyCount).toBe(1);
    expect(summary.errorCount).toBe(1);
    expect(summary.cleanLandableNames).toEqual(["frontend"]);

    const dirtyCoordinatorSummary = summarizeWorktreePreview({
      ...preview,
      coordinatorDirty: true,
      coordinatorDirtyFiles: ["README.md"],
    });
    expect(dirtyCoordinatorSummary.cleanLandableNames).toEqual([]);
  });

  it("validates and suggests unique recruit member names and detects consolidation eligibility", () => {
    expect(isValidSwarmMemberName("code-reviewer")).toBe(true);
    expect(isValidSwarmMemberName("coordinator")).toBe(false);
    expect(isValidSwarmMemberName("all")).toBe(false);
    expect(isValidSwarmMemberName("Bad Name")).toBe(false);

    const existing = new Set(["atlas", "atlas-2"]);
    expect(suggestRecruitMemberName("Atlas Bot!", existing)).toBe("atlas-bot");
    expect(suggestRecruitMemberName("Atlas", existing)).toBe("atlas-3");
    expect(suggestRecruitMemberName("coordinator", existing)).toBe("bot");

    const noBotsSnap = makeSnapshot();
    expect(shouldShowConsolidateLearnings(noBotsSnap)).toBe(false);

    const withBotSnap = makeSnapshot({
      members: [
        makeMember({
          name: "atlas",
          state: "waiting",
          botId: BotId.make("bot-atlas"),
        }),
      ],
    });
    expect(shouldShowConsolidateLearnings(withBotSnap)).toBe(true);
  });

  it("builds budget update payloads and formats metrics compactly", () => {
    const payload = buildSwarmBudgetUpdateInput(ThreadId.make("thread-coord"), {
      maxTokensPerRun: "150000",
      maxTurnsPerRun: "25",
      maxDurationSec: "",
      maxDailySpendUsd: "$4.50",
      onExceed: "warn",
      resetExceeded: true,
    });
    expect(payload).toEqual({
      threadId: ThreadId.make("thread-coord"),
      swarm: {
        maxTokensPerRun: 150000,
        maxTurnsPerRun: 25,
        maxDurationSec: null,
        maxDailyTokens: null,
        maxDailySpendUsd: 4.5,
        warningThresholdPct: 80,
        onExceed: "warn",
      },
      resetExceeded: true,
    });

    expect(formatCompactTokens(1_250_000)).toBe("1.3M");
    expect(formatCompactTokens(14_200)).toBe("14.2k");
    expect(formatCompactTokens(420)).toBe("420");
    expect(formatCostUsd(0.0042)).toBe("$0.0042");
    expect(formatCostUsd(1.5)).toBe("$1.50");
    expect(formatDurationCompact(125)).toBe("2m 5s");
  });
});
