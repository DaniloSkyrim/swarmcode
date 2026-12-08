import {
  EnvironmentId,
  ThreadId,
  type AgySwarmMember,
  type AgySwarmSnapshot,
  type AgySwarmTaskNode,
} from "@t3tools/contracts";
import * as Layer from "effect/Layer";
import { AsyncResult, Atom, AtomRegistry } from "effect/reactivity";
import { describe, expect, it, vi } from "vite-plus/test";

vi.mock("../connection/runtime.ts", () => ({
  connectionAtomRuntime: Atom.runtime(Layer.empty),
  serverConfigOptions: {},
}));

import {
  activeSwarmEnvironmentIdsKey,
  activeSwarmKey,
  agySwarmEnvironment,
  applySwarmBudgetPresetToComposerText,
  applySwarmRoleModelsToComposerText,
  applySwarmStrategyToComposerText,
  computeDagLayout,
  computeSwarmBudgetBurn,
  computeSwarmProgress,
  deriveSwarmState,
  extractActiveSwarmStartedAt,
  extractSwarmBudgetPresetFromComposerText,
  extractSwarmRoleModelsFromComposerText,
  extractSwarmStrategyFromComposerText,
  getSwarmStrategyPreset,
  hasActiveSwarm,
  isSwarmBoardComposerText,
  isThreadInActiveSwarm,
  SWARM_STRATEGY_PRESETS,
  useActiveSwarmStartedAt,
  useActiveSwarmThreads,
  useAgySwarm,
  useAgySwarmSnapshot,
} from "./agySwarm.ts";

const envA = EnvironmentId.make("env-alpha");
const envB = EnvironmentId.make("env-beta");
const thread1 = ThreadId.make("thread-coordinator-1");
const thread2 = ThreadId.make("thread-coordinator-2");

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
    instanceId: null,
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
    estimatedCostUsd: 0,
    ...rest,
  } as AgySwarmMember;
}

function makeTaskNode(
  overrides: Partial<AgySwarmTaskNode> & { readonly id: string; readonly title: string },
): AgySwarmTaskNode {
  const { id, title, ...rest } = overrides;
  return {
    id,
    title,
    status: "pending",
    dependsOn: [],
    owner: null,
    owns: [],
    ...rest,
  } as AgySwarmTaskNode;
}

function makeSnapshot(overrides: Partial<AgySwarmSnapshot> = {}): AgySwarmSnapshot {
  return {
    id: "swarm-1",
    kind: "swarm",
    title: "M6 Nitro State",
    coordinatorThreadId: thread1,
    head: 4,
    createdAt: "2026-04-02T10:00:00.000Z",
    doneAt: null,
    members: [
      makeMember({
        name: "worker-a",
        state: "killed",
        metrics: { totalTokens: 12_000, turns: 3 } as AgySwarmMember["metrics"],
        estimatedCostUsd: 0.42,
      }),
      makeMember({
        name: "worker-b",
        state: "working",
        metrics: { totalTokens: 8_000, turns: 2 } as AgySwarmMember["metrics"],
        estimatedCostUsd: 0.28,
      }),
    ],
    posts: [],
    plan: {
      dag: {
        nodes: [
          makeTaskNode({ id: "n1", title: "Scaffold", status: "done", owner: "worker-a" }),
          makeTaskNode({
            id: "n2",
            title: "Build UI",
            status: "in_progress",
            dependsOn: ["n1"],
            owner: "worker-b",
          }),
          makeTaskNode({
            id: "n3",
            title: "Verify",
            status: "pending",
            dependsOn: ["n2"],
          }),
        ],
        ownershipConflicts: [],
        progressPercent: 47,
      },
    },
    ...overrides,
  } as AgySwarmSnapshot;
}

describe("agySwarm preserved active swarm helpers", () => {
  it("preserves legacy active swarm exports and helper semantics", () => {
    expect(typeof useActiveSwarmThreads).toBe("function");
    expect(typeof useActiveSwarmStartedAt).toBe("function");
    expect(useAgySwarmSnapshot).toBe(useAgySwarm);

    const key = activeSwarmKey(envA, thread1);
    expect(key).toBe("env-alpha:thread-coordinator-1");
    expect(activeSwarmEnvironmentIdsKey([envB, envA, envB])).toBe(
      activeSwarmEnvironmentIdsKey([envA, envB]),
    );

    const activeMap = new Map<string, string>([[key, "2026-04-02T10:00:00.000Z"]]);
    expect(isThreadInActiveSwarm(activeMap, envA, thread1)).toBe(true);
    expect(isThreadInActiveSwarm(activeMap, envA, thread2)).toBe(false);
    expect(hasActiveSwarm(activeMap, { environmentId: envA, id: thread1 })).toBe(true);

    expect(extractActiveSwarmStartedAt(AsyncResult.initial(false), thread1)).toBeNull();
    expect(
      extractActiveSwarmStartedAt(
        AsyncResult.success({
          active: [{ threadId: thread1, startedAt: "2026-04-02T10:00:00.000Z" }],
        }),
        thread1,
      ),
    ).toBe("2026-04-02T10:00:00.000Z");
    expect(
      extractActiveSwarmStartedAt(
        AsyncResult.success({
          active: [{ threadId: thread1, startedAt: "2026-04-02T10:00:00.000Z" }],
        }),
        thread2,
      ),
    ).toBeNull();
  });
});

describe("agySwarm DAG, progress, budget burn, and composer directives", () => {
  it("derives DAG layout, weighted progress, and budget burn for null and live snapshots", () => {
    const empty = deriveSwarmState(null);
    expect(empty.progress.percent).toBe(0);
    expect(empty.dagLayout.nodes).toHaveLength(0);
    expect(empty.budgetBurn.totalTokens).toBe(0);

    const snapshot = makeSnapshot();
    const derived = deriveSwarmState(snapshot);

    expect(derived.progress).toEqual(computeSwarmProgress(snapshot));
    expect(derived.progress.source).toBe("dag");
    expect(derived.progress.totalNodes).toBe(3);
    expect(derived.progress.doneNodes).toBe(1);
    expect(derived.progress.inProgressNodes).toBe(1);
    expect(derived.progress.percent).toBeGreaterThan(0);
    expect(derived.progress.percent).toBeLessThan(100);

    expect(derived.dagLayout).toEqual(computeDagLayout(snapshot.plan!.dag!));
    expect(derived.dagLayout.layers).toHaveLength(3);
    expect(derived.dagLayout.edges).toHaveLength(2);
    expect(derived.dagLayout.hasCycle).toBe(false);

    expect(derived.budgetBurn).toEqual(computeSwarmBudgetBurn(snapshot));
    expect(derived.budgetBurn.totalTokens).toBe(20_000);
    expect(derived.budgetBurn.totalEstimatedCostUsd).toBeCloseTo(0.7, 5);
  });

  it("exposes Swarm strategy presets and round-trips composer directive helpers", () => {
    expect(SWARM_STRATEGY_PRESETS.length).toBeGreaterThanOrEqual(4);
    const preset = getSwarmStrategyPreset("staged_pipeline");
    expect(preset.mode).toBe("staged_pipeline");

    let text = "/swarm Build Nitro Hive";
    expect(isSwarmBoardComposerText(text)).toBe(true);

    text = applySwarmStrategyToComposerText(text, "staged_pipeline");
    expect(extractSwarmStrategyFromComposerText(text)).toBe("staged_pipeline");

    text = applySwarmBudgetPresetToComposerText(text, "deep");
    expect(extractSwarmBudgetPresetFromComposerText(text)).toBe("deep");

    text = applySwarmRoleModelsToComposerText(text, { reviewer: "claude-opus-4-6" });
    expect(extractSwarmRoleModelsFromComposerText(text)).toEqual({
      reviewer: "claude-opus-4-6",
    });
  });
});

describe("agySwarm environment atoms and full guarded RPC command surface", () => {
  it("exposes live atoms and all 20 guarded RPC commands with permissionAtom", () => {
    expect(typeof agySwarmEnvironment.swarm).toBe("function");
    expect(typeof agySwarmEnvironment.activeSwarms).toBe("function");
    expect(typeof agySwarmEnvironment.activeSwarmsAcross).toBe("function");

    const registry = AtomRegistry.make();
    const emptyActive = registry.get(
      agySwarmEnvironment.activeSwarmsAcross(activeSwarmEnvironmentIdsKey([])),
    );
    expect(emptyActive.size).toBe(0);

    const commands = [
      agySwarmEnvironment.snapshot,
      agySwarmEnvironment.post,
      agySwarmEnvironment.add,
      agySwarmEnvironment.kill,
      agySwarmEnvironment.retry,
      agySwarmEnvironment.renameSwarm,
      agySwarmEnvironment.loadPosts,
      agySwarmEnvironment.setModel,
      agySwarmEnvironment.pause,
      agySwarmEnvironment.resume,
      agySwarmEnvironment.redirect,
      agySwarmEnvironment.land,
      agySwarmEnvironment.landBatch,
      agySwarmEnvironment.worktreePreview,
      agySwarmEnvironment.worktreeDiff,
      agySwarmEnvironment.mutateDag,
      agySwarmEnvironment.updateBudgets,
      agySwarmEnvironment.channel,
      agySwarmEnvironment.distillLearnings,
      agySwarmEnvironment.applyLearnings,
    ];
    expect(commands).toHaveLength(20);
    for (const command of commands) {
      expect(typeof command.run).toBe("function");
      expect(typeof command.permissionAtom).toBe("function");
    }
  });
});
