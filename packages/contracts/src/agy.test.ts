import * as Schema from "effect/Schema";
import { describe, expect, it } from "vite-plus/test";
import {
  AgyWsBotsEscalateToSwarmRpc,
  AgyWsSwarmApplyLearningsRpc,
  AgyWsSwarmDistillLearningsRpc,
} from "./rpc.ts";
import { AGY_BOTS_V2_WS_METHODS } from "./agyBots.ts";

import {
  AGY_SWARM_CHANNEL_OPS,
  AGY_SWARM_EXECUTIVE_SUMMARY_STATUSES,
  AGY_SWARM_LAND_STRATEGIES,
  AGY_SWARM_STRATEGY_MODES,
  AGY_SWARM_TASK_NODE_STATUSES,
  AGY_SWARM_TIMELINE_EVENT_KINDS,
  AGY_SWARM_WORKTREE_PREVIEW_METHODS,
  AGY_WS_METHODS,
  AgySwarmAddInput,
  AgySwarmChannelInput,
  AgySwarmDagMutation,
  AgySwarmExecutiveSummary,
  AgySwarmLandBatchInput,
  AgySwarmLandBatchResult,
  AgySwarmLandInput,
  AgySwarmLandResult,
  AgySwarmMember,
  AgySwarmMutateDagInput,
  AgySwarmMutateDagResult,
  AgySwarmPauseInput,
  AgySwarmPlan,
  AgySwarmPost,
  AgySwarmRedirectInput,
  AgySwarmResumeInput,
  AgySwarmSetModelInput,
  AgySwarmSnapshot,
  AgySwarmSnapshotInput,
  AgySwarmStrategyMode,
  AgySwarmTaskGraph,
  AgySwarmTaskNode,
  AgySwarmTimelineEvent,
  AgySwarmUpdateBudgetsInput,
  AgySwarmWorktreeDiffInput,
  AgySwarmWorktreeDiffResult,
  AgySwarmWorktreePreviewInput,
  AgySwarmWorktreePreviewResult,
  AgyWsSwarmChannelRpc,
  AgyWsSwarmLandBatchRpc,
  AgyWsSwarmLandRpc,
  AgyWsSwarmMutateDagRpc,
  AgyWsSwarmPauseRpc,
  AgyWsSwarmRedirectRpc,
  AgyWsSwarmResumeRpc,
  AgyWsSwarmSetModelRpc,
  AgyWsSwarmSnapshotRpc,
  AgyWsSwarmUpdateBudgetsRpc,
  AgyWsSwarmWorktreeDiffRpc,
  AgyWsSwarmWorktreePreviewRpc,
  formatAgySwarmStrategyDirective,
  parseAgyPromptCommands,
  parseAgySwarmStrategyDirective,
} from "./agy.ts";
import { defaultAgyOperationalBudget } from "./agyBots.ts";
import { BotId, ThreadId } from "./baseSchemas.ts";

const decodeMember = Schema.decodeSync(AgySwarmMember);
const decodePost = Schema.decodeSync(AgySwarmPost);
const decodePlan = Schema.decodeSync(AgySwarmPlan);
const decodeSnapshot = Schema.decodeSync(AgySwarmSnapshot);
const decodeAddInput = Schema.decodeSync(AgySwarmAddInput);
const decodeStrategyUnknown = Schema.decodeUnknownSync(AgySwarmStrategyMode);
const decodeTaskNodeUnknown = Schema.decodeUnknownSync(AgySwarmTaskNode);
const decodeTaskGraphUnknown = Schema.decodeUnknownSync(AgySwarmTaskGraph);
const decodeTimelineEventUnknown = Schema.decodeUnknownSync(AgySwarmTimelineEvent);
const decodeExecutiveSummaryUnknown = Schema.decodeUnknownSync(AgySwarmExecutiveSummary);
const decodeSnapshotInput = Schema.decodeSync(AgySwarmSnapshotInput);
const decodeSetModelInput = Schema.decodeSync(AgySwarmSetModelInput);
const decodePauseInput = Schema.decodeSync(AgySwarmPauseInput);
const decodeResumeInput = Schema.decodeSync(AgySwarmResumeInput);
const decodeRedirectInput = Schema.decodeSync(AgySwarmRedirectInput);
const decodeLandInput = Schema.decodeSync(AgySwarmLandInput);
const decodeLandResult = Schema.decodeSync(AgySwarmLandResult);
const decodeLandBatchInput = Schema.decodeSync(AgySwarmLandBatchInput);
const decodeLandBatchResult = Schema.decodeSync(AgySwarmLandBatchResult);
const decodeWorktreePreviewInput = Schema.decodeSync(AgySwarmWorktreePreviewInput);
const decodeWorktreePreviewResult = Schema.decodeSync(AgySwarmWorktreePreviewResult);
const decodeWorktreeDiffInput = Schema.decodeSync(AgySwarmWorktreeDiffInput);
const decodeWorktreeDiffResult = Schema.decodeSync(AgySwarmWorktreeDiffResult);
const decodeUpdateBudgetsInput = Schema.decodeSync(AgySwarmUpdateBudgetsInput);
const decodeChannelInput = Schema.decodeSync(AgySwarmChannelInput);
const decodeDagMutationUnknown = Schema.decodeUnknownSync(AgySwarmDagMutation);
const decodeMutateDagInputUnknown = Schema.decodeUnknownSync(AgySwarmMutateDagInput);
const decodeMutateDagResult = Schema.decodeSync(AgySwarmMutateDagResult);

const SAMPLE_THREAD_ID = ThreadId.make("thread-swarm-1");
const SAMPLE_ORIGIN_THREAD_ID = ThreadId.make("thread-origin-1");
const SAMPLE_BOT_ID = BotId.make("bot-eng-1");
const SAMPLE_TIME = "2026-12-07T12:00:00.000Z";

const SAMPLE_FALLBACK_ENTRY = {
  selection: {
    provider: "claudeAgent" as const,
    model: "claude-sonnet-4-5",
  },
  triggerOn: ["usage_limit" as const, "rate_limit" as const],
};

const SAMPLE_BUDGET = defaultAgyOperationalBudget({
  maxTokensPerRun: 50_000,
  maxTurnsPerRun: 20,
  maxDailySpendUsd: 5.5,
  warningThresholdPct: 80,
  onExceed: "pause_and_ask",
});

const LEGACY_MEMBER = {
  name: "worker-1",
  threadId: SAMPLE_THREAD_ID,
  role: "worker" as const,
  addedBy: "coordinator",
  instanceId: "inst-1",
  model: "gpt-5",
  workspace: "worktree" as const,
  channels: ["main"],
  brief: "Implement wave A1",
  createdAt: SAMPLE_TIME,
  killedAt: null,
  lastReadSeq: 2,
  lastPostSeq: 2,
  state: "working" as const,
  activity: "editing contracts",
};

const LEGACY_POST = {
  seq: 1,
  from: "coordinator",
  text: "@worker-1 start now",
  mentions: ["worker-1"],
  channel: "main",
  kind: "post" as const,
  createdAt: SAMPLE_TIME,
};

const LEGACY_PLAN = {
  goal: { title: "Ship M4", line: "World-class Swarm v2" },
  tasks: { "worker-1": "Contracts and DAG selectors" },
  threads: [{ id: "t-1", title: "Wave A1", goal: "Schemas", tasks: ["worker-1"] }],
};

const LEGACY_SNAPSHOT = {
  id: "swarm-1",
  kind: "teamwork" as const,
  title: "Swarm v2",
  coordinatorThreadId: SAMPLE_THREAD_ID,
  createdAt: SAMPLE_TIME,
  doneAt: null,
  plan: LEGACY_PLAN,
  channels: [{ name: "main", topic: "General", createdBy: "coordinator", archived: false }],
  members: [LEGACY_MEMBER],
  posts: [LEGACY_POST],
  head: 1,
};

describe("Swarm v2 backward compatibility", () => {
  it("decodes legacy v1 member, post, plan, snapshot, and add input without v2 fields", () => {
    expect(decodeMember(LEGACY_MEMBER).botId).toBeUndefined();
    expect(decodePost(LEGACY_POST).spillPath).toBeUndefined();
    const decodedPlan = decodePlan(LEGACY_PLAN);
    expect(decodedPlan.strategy).toBeUndefined();
    expect(decodedPlan.dag).toBeUndefined();
    expect(decodedPlan.budgets).toBeUndefined();
    expect(decodedPlan.timeline).toBeUndefined();
    expect(decodedPlan.executiveSummary).toBeUndefined();

    const decodedSnap = decodeSnapshot(LEGACY_SNAPSHOT);
    expect(decodedSnap.originBotId).toBeUndefined();
    expect(decodedSnap.postsDelta).toBeUndefined();
    expect(decodedSnap.postsBaseHead).toBeUndefined();
    expect(decodedSnap.pendingConsolidationId).toBeUndefined();

    const decodedAdd = decodeAddInput({
      threadId: SAMPLE_THREAD_ID,
      name: "worker-2",
      brief: "Run verification",
    });
    expect(decodedAdd.botId).toBeUndefined();
    expect(decodedAdd.taskNodeIds).toBeUndefined();
  });
});

describe("Swarm v2 strategy modes, Task DAG, timeline, and executive summary schemas", () => {
  it("accepts all 4 strategy modes and rejects unknown modes", () => {
    expect(AGY_SWARM_STRATEGY_MODES).toEqual([
      "coordinator_specialists",
      "fanout_fanin",
      "staged_pipeline",
      "adversarial",
    ]);
    for (const mode of AGY_SWARM_STRATEGY_MODES) {
      expect(decodeStrategyUnknown(mode)).toBe(mode);
    }
    expect(() => decodeStrategyUnknown("waterfall")).toThrow();
  });

  it("validates AgySwarmTaskNode and AgySwarmTaskGraph constraints", () => {
    expect(AGY_SWARM_TASK_NODE_STATUSES).toHaveLength(8);
    const node = decodeTaskNodeUnknown({
      id: "task-a1",
      title: "Contracts & DAG",
      description: "Define Swarm v2 wire contracts",
      status: "in_progress",
      owner: "m4-contracts-dag",
      botId: SAMPLE_BOT_ID,
      dependsOn: [],
      owns: ["packages/contracts/src/agy.ts"],
      deliverable: "Compile-clean schemas",
      worktreeBranch: "swarm/m4-contracts-dag",
      stage: "build",
      startedAt: SAMPLE_TIME,
    });
    expect(node.owner).toBe("m4-contracts-dag");

    expect(
      decodeTaskNodeUnknown({
        id: "task-unassigned",
        title: "Pending verification",
        status: "pending",
        owner: null,
        dependsOn: ["task-a1"],
        owns: [],
      }).owner,
    ).toBeNull();

    expect(() =>
      decodeTaskNodeUnknown({
        id: "task-too-long",
        title: "x".repeat(201),
        status: "pending",
        owner: null,
        dependsOn: [],
        owns: [],
      }),
    ).toThrow();

    expect(() =>
      decodeTaskNodeUnknown({
        id: "task-bad-owner",
        title: "Invalid member name",
        status: "pending",
        owner: "Invalid Uppercase",
        dependsOn: [],
        owns: [],
      }),
    ).toThrow();

    const graph = decodeTaskGraphUnknown({
      nodes: [node],
      ownershipConflicts: [
        {
          pathA: "packages/contracts/src/agy.ts",
          pathB: "packages/contracts/src/*.ts",
          taskIds: ["task-a1", "task-a2"],
          owners: ["m4-contracts-dag", "m4-server-swarm-rpc"],
          resolvedByWorktree: true,
        },
      ],
      progressPercent: 40,
    });
    expect(graph.progressPercent).toBe(40);
    expect(graph.ownershipConflicts).toHaveLength(1);

    expect(() =>
      decodeTaskGraphUnknown({ nodes: [], ownershipConflicts: [], progressPercent: 101 }),
    ).toThrow();
    expect(() =>
      decodeTaskGraphUnknown({ nodes: [], ownershipConflicts: [], progressPercent: -1 }),
    ).toThrow();
    expect(() =>
      decodeTaskGraphUnknown({ nodes: [], ownershipConflicts: [], progressPercent: 50.5 }),
    ).toThrow();
  });

  it("decodes full Swarm v2 plan, timeline, executive summary, member, post, and delta snapshot", () => {
    for (const kind of AGY_SWARM_TIMELINE_EVENT_KINDS) {
      expect(
        decodeTimelineEventUnknown({ kind, title: `Event ${kind}`, at: SAMPLE_TIME }).kind,
      ).toBe(kind);
    }

    expect(AGY_SWARM_EXECUTIVE_SUMMARY_STATUSES).toEqual([
      "in_progress",
      "completed",
      "partial",
      "blocked",
    ]);
    const summary = decodeExecutiveSummaryUnknown({
      status: "completed",
      headline: "Swarm v2 Wave A1 landed cleanly",
      filesChanged: 6,
      insertions: 820,
      deletions: 24,
      commitsLanded: 1,
      verificationEvidence: ["vp test run passed"],
      keyDecisions: ["Hoisted shared budget schemas to agy.ts for strict acyclic imports"],
      openIssues: [],
      artifacts: [{ label: "Report", path: "shared/m4-a1.md" }],
      generatedAt: SAMPLE_TIME,
    });
    expect(summary.commitsLanded).toBe(1);

    const v2Snapshot = decodeSnapshot({
      ...LEGACY_SNAPSHOT,
      originBotId: SAMPLE_BOT_ID,
      originThreadId: SAMPLE_ORIGIN_THREAD_ID,
      postsOmitted: true,
      posts: [],
      postsDelta: [{ ...LEGACY_POST, seq: 2, spillPath: "shared/post-2.md" }],
      postsBaseHead: 1,
      head: 2,
      pendingConsolidationId: "cons-1",
      plan: {
        ...LEGACY_PLAN,
        strategy: "staged_pipeline",
        dag: {
          nodes: [
            {
              id: "n1",
              title: "Contracts",
              status: "done",
              owner: "worker-1",
              dependsOn: [],
              owns: ["packages/contracts/src/agy.ts"],
            },
          ],
          ownershipConflicts: [],
          progressPercent: 100,
        },
        budgets: {
          swarm: SAMPLE_BUDGET,
          defaultWorker: SAMPLE_BUDGET,
        },
        timeline: [
          {
            id: "ev-1",
            kind: "diff_landed",
            title: "Merged worker-1",
            member: "worker-1",
            path: "packages/contracts/src/agy.ts",
            at: SAMPLE_TIME,
          },
        ],
        executiveSummary: summary,
      },
      members: [
        {
          ...LEGACY_MEMBER,
          reasoningEffort: "xhigh",
          botId: SAMPLE_BOT_ID,
          botName: "Eng Bot",
          botHandle: "@eng",
          paused: false,
          fallbackModels: [SAMPLE_FALLBACK_ENTRY],
          failoverCount: 1,
          activeFailoverFrom: "gpt-5",
          budget: SAMPLE_BUDGET,
          budgetStatus: "warning",
          estimatedCostUsd: 1.42,
          briefOmitted: true,
        },
      ],
    });

    expect(v2Snapshot.postsDelta?.[0]?.spillPath).toBe("shared/post-2.md");
    expect(v2Snapshot.members[0]?.briefOmitted).toBe(true);
    expect(v2Snapshot.plan?.strategy).toBe("staged_pipeline");

    expect(() =>
      decodeMember({
        ...LEGACY_MEMBER,
        fallbackModels: Array.from({ length: 6 }, () => SAMPLE_FALLBACK_ENTRY),
      }),
    ).toThrow();

    expect(() =>
      decodeMember({
        ...LEGACY_MEMBER,
        estimatedCostUsd: -0.01,
      }),
    ).toThrow();

    const addV2 = decodeAddInput({
      threadId: SAMPLE_THREAD_ID,
      name: "worker-2",
      brief: "Assist wave A1",
      botId: SAMPLE_BOT_ID,
      fork: "coordinator",
      fallbackModels: [SAMPLE_FALLBACK_ENTRY],
      budget: SAMPLE_BUDGET,
      taskNodeIds: ["n1", "n2"],
    });
    expect(addV2.taskNodeIds).toEqual(["n1", "n2"]);
  });
});

describe("Swarm v2 RPC method keys, schemas, and Rpc.make definitions", () => {
  it("exposes all 12 new M4 RPC method names and matching Rpc tags", () => {
    const expectedPairs = [
      [AGY_WS_METHODS.swarmSnapshot, "agy.swarm.snapshot", AgyWsSwarmSnapshotRpc],
      [AGY_WS_METHODS.swarmSetModel, "agy.swarm.setModel", AgyWsSwarmSetModelRpc],
      [AGY_WS_METHODS.swarmPause, "agy.swarm.pause", AgyWsSwarmPauseRpc],
      [AGY_WS_METHODS.swarmResume, "agy.swarm.resume", AgyWsSwarmResumeRpc],
      [AGY_WS_METHODS.swarmRedirect, "agy.swarm.redirect", AgyWsSwarmRedirectRpc],
      [AGY_WS_METHODS.swarmLand, "agy.swarm.land", AgyWsSwarmLandRpc],
      [AGY_WS_METHODS.swarmLandBatch, "agy.swarm.landBatch", AgyWsSwarmLandBatchRpc],
      [
        AGY_WS_METHODS.swarmWorktreePreview,
        "agy.swarm.worktreePreview",
        AgyWsSwarmWorktreePreviewRpc,
      ],
      [AGY_WS_METHODS.swarmWorktreeDiff, "agy.swarm.worktreeDiff", AgyWsSwarmWorktreeDiffRpc],
      [AGY_WS_METHODS.swarmMutateDag, "agy.swarm.mutateDag", AgyWsSwarmMutateDagRpc],
      [AGY_WS_METHODS.swarmUpdateBudgets, "agy.swarm.updateBudgets", AgyWsSwarmUpdateBudgetsRpc],
      [AGY_WS_METHODS.swarmChannel, "agy.swarm.channel", AgyWsSwarmChannelRpc],
      [
        AGY_WS_METHODS.swarmDistillLearnings,
        "agy.swarm.distillLearnings",
        AgyWsSwarmDistillLearningsRpc,
      ],
      [AGY_WS_METHODS.swarmApplyLearnings, "agy.swarm.applyLearnings", AgyWsSwarmApplyLearningsRpc],
      [
        AGY_BOTS_V2_WS_METHODS.escalateToSwarm,
        "agy.bots.escalateToSwarm",
        AgyWsBotsEscalateToSwarmRpc,
      ],
    ] as const;

    for (const [methodKey, expectedName, rpcDef] of expectedPairs) {
      expect(methodKey).toBe(expectedName);
      expect(rpcDef._tag).toBe(expectedName);
    }
  });

  it("validates surgical control, land, worktree preview/diff, budget, and channel RPC payloads", () => {
    expect(decodeSnapshotInput({ threadId: SAMPLE_THREAD_ID }).threadId).toBe(SAMPLE_THREAD_ID);

    expect(
      decodeSetModelInput({
        threadId: SAMPLE_THREAD_ID,
        name: "worker-1",
        model: "claude-opus-4-6",
        reasoningEffort: "xhigh",
        resume: true,
        stopIfWorking: true,
      }).stopIfWorking,
    ).toBe(true);

    expect(
      decodePauseInput({
        threadId: SAMPLE_THREAD_ID,
        reason: "Reviewing diff",
      }).name,
    ).toBeUndefined();

    expect(
      decodeResumeInput({
        threadId: SAMPLE_THREAD_ID,
        name: "worker-1",
        message: "Continue with tests",
      }).name,
    ).toBe("worker-1");

    expect(
      decodeRedirectInput({
        threadId: SAMPLE_THREAD_ID,
        name: "worker-1",
        instruction: "Focus on selectors first",
        channel: "main",
      }).instruction,
    ).toBe("Focus on selectors first");

    expect(AGY_SWARM_LAND_STRATEGIES).toEqual(["merge", "squash", "cherry-pick"]);
    expect(
      decodeLandInput({
        threadId: SAMPLE_THREAD_ID,
        name: "worker-1",
        strategy: "squash",
        killAfter: true,
      }).strategy,
    ).toBe("squash");

    expect(
      decodeLandResult({
        landed: true,
        commitHash: "abc1234",
        strategy: "merge",
        message: "Landed cleanly",
      }).landed,
    ).toBe(true);

    expect(() =>
      decodeLandBatchInput({
        threadId: SAMPLE_THREAD_ID,
        names: [],
      }),
    ).toThrow();

    expect(
      decodeLandBatchResult({
        landedNames: ["worker-1"],
        failedName: "worker-2",
        skippedNames: ["worker-3"],
        results: [
          {
            name: "worker-1",
            landed: true,
            commitHash: "abc1234",
            strategy: "merge",
            message: "Merged",
          },
          {
            name: "worker-2",
            landed: false,
            strategy: "merge",
            conflicts: ["packages/contracts/src/agy.ts"],
            message: "Conflict",
          },
        ],
        message: "Stopped on conflict at worker-2",
      }).skippedNames,
    ).toEqual(["worker-3"]);

    expect(AGY_SWARM_WORKTREE_PREVIEW_METHODS).toEqual(["merge-tree", "temp-worktree", "skipped"]);
    expect(
      decodeWorktreePreviewInput({
        threadId: SAMPLE_THREAD_ID,
        names: ["worker-1"],
        strategy: "merge",
      }).names,
    ).toEqual(["worker-1"]);

    expect(
      decodeWorktreePreviewResult({
        coordinatorDirty: false,
        coordinatorDirtyFiles: [],
        items: [
          {
            name: "worker-1",
            branch: "swarm/worker-1",
            worktreePath: "/tmp/wt-1",
            baseBranch: "main",
            aheadCommits: 2,
            dirty: false,
            dirtyFiles: [],
            coordinatorDirty: false,
            coordinatorDirtyFiles: [],
            clean: true,
            conflicts: [],
            diffStat: { filesChanged: 3, insertions: 120, deletions: 10 },
            previewMethod: "merge-tree",
          },
        ],
      }).items[0]?.clean,
    ).toBe(true);

    expect(() =>
      decodeWorktreeDiffInput({
        threadId: SAMPLE_THREAD_ID,
        name: "worker-1",
        maxBytes: 0,
      }),
    ).toThrow();

    expect(
      decodeWorktreeDiffResult({
        name: "worker-1",
        branch: "swarm/worker-1",
        baseRef: "main",
        files: [{ path: "src/index.ts", status: "M", additions: 12, deletions: 4 }],
        diff: "diff --git a/src/index.ts b/src/index.ts",
        truncated: false,
        dirty: false,
        dirtyFiles: [],
      }).files,
    ).toHaveLength(1);

    expect(
      decodeUpdateBudgetsInput({
        threadId: SAMPLE_THREAD_ID,
        swarm: SAMPLE_BUDGET,
        defaultWorker: null,
        memberBudgets: { "worker-1": SAMPLE_BUDGET, "worker-2": null },
        resetExceeded: true,
      }).resetExceeded,
    ).toBe(true);

    expect(AGY_SWARM_CHANNEL_OPS).toEqual(["create", "archive"]);
    expect(
      decodeChannelInput({
        threadId: SAMPLE_THREAD_ID,
        op: "create",
        channel: "design",
        topic: "API review",
      }).op,
    ).toBe("create");
  });

  it("validates all 6 AgySwarmDagMutation union variants", () => {
    const variants = [
      {
        kind: "upsert_node",
        node: { id: "n1", title: "Contracts", status: "ready", owner: "worker-1", dependsOn: [] },
      },
      {
        kind: "update_status",
        nodeId: "n1",
        status: "done",
        verificationEvidence: "vp test run ok",
      },
      {
        kind: "reassign",
        nodeId: "n1",
        owner: "worker-2",
        botId: SAMPLE_BOT_ID,
      },
      {
        kind: "unblock",
        nodeId: "n1",
        note: "Dependency merged",
      },
      {
        kind: "remove_node",
        nodeId: "n1",
      },
      {
        kind: "replace_dag",
        nodes: [{ id: "n2", title: "Selectors", owner: null }],
      },
    ];

    for (const variant of variants) {
      const parsed = decodeDagMutationUnknown(variant);
      expect(parsed.kind).toBe(variant.kind);
      const rpcInput = decodeMutateDagInputUnknown({
        threadId: SAMPLE_THREAD_ID,
        mutation: variant,
      });
      expect(rpcInput.mutation.kind).toBe(variant.kind);
    }

    expect(
      decodeMutateDagResult({
        dag: { nodes: [], ownershipConflicts: [], progressPercent: 0 },
        message: "Updated DAG",
      }).message,
    ).toBe("Updated DAG");
  });
});

describe("parseAgyPromptCommands and Swarm strategy directives", () => {
  it("preserves parseAgyPromptCommands behavior for stacked commands and /swarm board", () => {
    expect(parseAgyPromptCommands("/plan /swarm Build auth")).toEqual({
      commands: ["plan", "swarm"],
      task: "Build auth",
    });
    expect(parseAgyPromptCommands("/swarm --strategy=staged_pipeline Build auth")).toEqual({
      commands: ["swarm"],
      task: "--strategy=staged_pipeline Build auth",
    });
    expect(parseAgyPromptCommands("/swarm board")).toBeNull();
    expect(parseAgyPromptCommands("plain message")).toBeNull();
  });

  it("formats and parses --strategy=<mode> directives on tasks and board commands", () => {
    expect(formatAgySwarmStrategyDirective("staged_pipeline")).toBe("--strategy=staged_pipeline");

    expect(parseAgySwarmStrategyDirective("--strategy=staged_pipeline Build auth")).toEqual({
      strategy: "staged_pipeline",
      task: "Build auth",
      rawDirective: "--strategy=staged_pipeline",
    });
    expect(parseAgySwarmStrategyDirective("/swarm --strategy=fanout_fanin Shard tests")).toEqual({
      strategy: "fanout_fanin",
      task: "Shard tests",
      rawDirective: "--strategy=fanout_fanin",
    });
    expect(
      parseAgySwarmStrategyDirective("/plan /teamwork --strategy=adversarial Audit parser"),
    ).toEqual({
      strategy: "adversarial",
      task: "Audit parser",
      rawDirective: "--strategy=adversarial",
    });
    expect(parseAgySwarmStrategyDirective("/boost --strategy=coordinator_specialists")).toEqual({
      strategy: "coordinator_specialists",
      task: "",
      rawDirective: "--strategy=coordinator_specialists",
    });
  });

  it("ignores /swarm board, non-board commands, unknown modes, and mid-sentence flags", () => {
    expect(parseAgySwarmStrategyDirective("/swarm board")).toEqual({
      strategy: null,
      task: "/swarm board",
      rawDirective: null,
    });
    expect(parseAgySwarmStrategyDirective("/plan --strategy=staged_pipeline Build auth")).toEqual({
      strategy: null,
      task: "/plan --strategy=staged_pipeline Build auth",
      rawDirective: null,
    });
    expect(parseAgySwarmStrategyDirective("/swarm --strategy=bogus Build auth")).toEqual({
      strategy: null,
      task: "--strategy=bogus Build auth",
      rawDirective: null,
    });
    expect(
      parseAgySwarmStrategyDirective("Document --strategy=staged_pipeline in the README"),
    ).toEqual({
      strategy: null,
      task: "Document --strategy=staged_pipeline in the README",
      rawDirective: null,
    });
  });
});

describe("Swarm × Bots Pillar 3 backward-compatible fields", () => {
  const decodeMemberUnknown = Schema.decodeUnknownSync(AgySwarmMember);
  const decodeSnapshotUnknown = Schema.decodeUnknownSync(AgySwarmSnapshot);

  it("supports optional nullable botBeePersonality on AgySwarmMember", () => {
    expect(decodeMember(LEGACY_MEMBER).botBeePersonality).toBeUndefined();
    expect(
      decodeMember({
        ...LEGACY_MEMBER,
        botId: SAMPLE_BOT_ID,
        botName: "Scout Bot",
        botHandle: "scout",
        botBeePersonality: null,
      }).botBeePersonality,
    ).toBeNull();

    const withBee = decodeMember({
      ...LEGACY_MEMBER,
      botId: SAMPLE_BOT_ID,
      botName: "Scout Bot",
      botHandle: "scout",
      botBeePersonality: { archetype: "scout", wingTint: "honey" },
    });
    expect(withBee.botBeePersonality).toEqual({ archetype: "scout", wingTint: "honey" });

    expect(() =>
      decodeMemberUnknown({
        ...LEGACY_MEMBER,
        botBeePersonality: { archetype: "wasp" },
      }),
    ).toThrow();
  });

  it("supports nullable originBotId, originThreadId, and latestConsolidationId on AgySwarmSnapshot", () => {
    const legacy = decodeSnapshot(LEGACY_SNAPSHOT);
    expect(legacy.originBotId).toBeUndefined();
    expect(legacy.originThreadId).toBeUndefined();
    expect(legacy.latestConsolidationId).toBeUndefined();

    const cleared = decodeSnapshot({
      ...LEGACY_SNAPSHOT,
      originBotId: null,
      originThreadId: null,
      latestConsolidationId: null,
    });
    expect(cleared.originBotId).toBeNull();
    expect(cleared.originThreadId).toBeNull();
    expect(cleared.latestConsolidationId).toBeNull();

    const populated = decodeSnapshot({
      ...LEGACY_SNAPSHOT,
      originBotId: SAMPLE_BOT_ID,
      originThreadId: SAMPLE_ORIGIN_THREAD_ID,
      latestConsolidationId: "cons-42",
    });
    expect(populated.originBotId).toBe(SAMPLE_BOT_ID);
    expect(populated.originThreadId).toBe(SAMPLE_ORIGIN_THREAD_ID);
    expect(populated.latestConsolidationId).toBe("cons-42");

    expect(() =>
      decodeSnapshotUnknown({
        ...LEGACY_SNAPSHOT,
        latestConsolidationId: "   ",
      }),
    ).toThrow();
  });
});
