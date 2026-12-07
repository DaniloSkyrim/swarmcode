import { assert, it } from "@effect/vitest";
import {
  type AgyOperationalBudget,
  type AgySwarmMemberName,
  type AgySwarmSnapshot,
  ProviderInstanceId,
  ThreadId,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import * as AgyDatabase from "../AgyDatabase.ts";
import * as AgyNeedsYouService from "../needsYou/AgyNeedsYouService.ts";
import * as AgySwarm from "./AgySwarm.ts";
import * as Board from "./swarmBoard.ts";
import {
  AgySwarmRecoveryService,
  buildSwarmCheckpointRecord,
  computeRestartWakePlan,
  deleteSwarmCheckpoint,
  detectMessageRepeatLoop,
  detectToolErrorLoop,
  evaluateOperationalBudget,
  hasEligibleFallbackCandidate,
  loadAllSwarmCheckpoints,
  loadSwarmCheckpoint,
  makeLayer as makeSwarmRecoveryLayer,
  saveSwarmCheckpoint,
  selectNextMemberFallback,
} from "./swarmRecovery.ts";

const NOW = "2026-12-07T12:00:00.000Z";

function makeStoredSwarm(): Board.StoredSwarm {
  const swarm = Board.newSwarm({
    id: "swarm-1",
    kind: "swarm",
    projectId: "proj-1",
    coordinatorThreadId: "coord-thread",
    instanceId: "claudeAgent",
    model: "claude-sonnet-4-6",
    now: NOW,
  });
  swarm.members.push(
    {
      name: "worker-a",
      threadId: "thread-a",
      role: "worker",
      addedBy: "coordinator",
      instanceId: "claudeAgent",
      model: "claude-sonnet-4-6",
      workspace: "worktree",
      channels: ["main"],
      brief: "build api",
      createdAt: NOW,
      killedAt: null,
      lastReadSeq: 1,
      lastWakeSeq: 2,
      lastDeliveredWakeSeq: 1,
      wakeOnAny: false,
    },
    {
      name: "worker-paused",
      threadId: "thread-paused",
      role: "worker",
      addedBy: "coordinator",
      instanceId: "claudeAgent",
      model: "claude-sonnet-4-6",
      workspace: "inherit",
      channels: ["main"],
      brief: "paused job",
      createdAt: NOW,
      killedAt: null,
      paused: true,
      lastReadSeq: 1,
      lastWakeSeq: 2,
      lastDeliveredWakeSeq: 1,
      wakeOnAny: false,
    },
    {
      name: "worker-killed",
      threadId: "thread-killed",
      role: "worker",
      addedBy: "coordinator",
      instanceId: "claudeAgent",
      model: "claude-sonnet-4-6",
      workspace: "inherit",
      channels: ["main"],
      brief: "old job",
      createdAt: NOW,
      killedAt: NOW,
      lastReadSeq: 1,
      lastWakeSeq: 2,
      lastDeliveredWakeSeq: 1,
      wakeOnAny: false,
    },
  );
  return swarm;
}

it("detects tool-error-loop on >= 3 consecutive identical failures", () => {
  const two = detectToolErrorLoop([
    { memberName: "api", toolName: "run_command", errorSignature: "ENOENT foo.ts", atMs: 1 },
    { memberName: "api", toolName: "run_command", errorSignature: "ENOENT foo.ts", atMs: 2 },
  ]);
  assert.isNull(two);

  const three = detectToolErrorLoop([
    { memberName: "api", toolName: "read_file", errorSignature: "other error", atMs: 0 },
    { memberName: "api", toolName: "run_command", errorSignature: "ENOENT line 12", atMs: 1 },
    { memberName: "api", toolName: "run_command", errorSignature: "ENOENT line 15", atMs: 2 },
    { memberName: "api", toolName: "run_command", errorSignature: "ENOENT line 99", atMs: 3 },
  ]);
  assert.isNotNull(three);
  assert.strictEqual(three!.kind, "tool-error-loop");
  assert.strictEqual(three!.count, 3);
});

it("detects message-repeat-loop on >= 3 near-identical posts or zero-diff turns", () => {
  const swarm = makeStoredSwarm();
  Board.appendPost(swarm, {
    from: "worker-a",
    text: "Still investigating the flaky test in auth module #1",
    now: NOW,
  });
  Board.appendPost(swarm, {
    from: "worker-a",
    text: "Still investigating the flaky test in auth module #2",
    now: NOW,
  });
  assert.isNull(detectMessageRepeatLoop(swarm, "worker-a"));

  Board.appendPost(swarm, {
    from: "worker-a",
    text: "Still investigating the flaky test in auth module #3",
    now: NOW,
  });
  const repeat = detectMessageRepeatLoop(swarm, "worker-a");
  assert.isNotNull(repeat);
  assert.strictEqual(repeat!.kind, "message-repeat-loop");
  assert.strictEqual(repeat!.count, 3);

  const zeroDiff = detectMessageRepeatLoop({ posts: [] }, "worker-a", { zeroDiffTurns: 3 });
  assert.isNotNull(zeroDiff);
  assert.include(zeroDiff!.summary, "zero diff");
});

it("computes restart wake plan without duplicating delivered wakes or waking paused/killed/done members", () => {
  const swarm = makeStoredSwarm();
  Board.appendPost(swarm, { from: "coordinator", text: "@worker-a initial", now: NOW });
  Board.appendPost(swarm, {
    from: "coordinator",
    text: "@worker-a @worker-paused @worker-killed please check #1",
    now: NOW,
  });

  // worker-a has lastDeliveredWakeSeq=1, post #2 mentions it -> must re-arm
  const plan = computeRestartWakePlan([swarm]);
  assert.deepStrictEqual(
    plan.map((t) => t.memberName),
    ["worker-a"],
  );

  // Once delivered floor reaches #2, restart must NOT duplicate the wake
  swarm.members.find((m) => m.name === "worker-a")!.lastDeliveredWakeSeq = 2;
  assert.deepStrictEqual(computeRestartWakePlan([swarm]), []);

  // Completed swarm never wakes anyone
  swarm.members.find((m) => m.name === "worker-a")!.lastDeliveredWakeSeq = 0;
  swarm.doneAt = NOW;
  assert.deepStrictEqual(computeRestartWakePlan([swarm]), []);
});

it("selects fallback models respecting triggerOn, cooldowns, and exhaustion", () => {
  const fallbackModels = [
    {
      selection: {
        instanceId: ProviderInstanceId.make("codex"),
        model: "gpt-5.4",
      },
      triggerOn: ["usage_limit" as const, "rate_limit" as const],
    },
    {
      selection: {
        instanceId: ProviderInstanceId.make("antigravity"),
        model: "gemini-3-pro",
      },
      triggerOn: ["usage_limit" as const],
    },
  ];
  const member = {
    instanceId: "claudeAgent",
    model: "claude-sonnet-4-6",
    fallbackModels,
    failoverCount: 0,
  };

  assert.isTrue(hasEligibleFallbackCandidate(member, "usage_limit"));
  assert.isFalse(hasEligibleFallbackCandidate(member, "transient_error"));

  const first = selectNextMemberFallback({ member, trigger: "usage_limit", nowMs: 1_000 });
  assert.strictEqual(first?.selection.model, "gpt-5.4");

  const cooldowns = new Map([["codex/gpt-5.4", 10_000]]);
  const second = selectNextMemberFallback({
    member,
    trigger: "usage_limit",
    cooldownUntilByKey: cooldowns,
    nowMs: 2_000,
  });
  assert.strictEqual(second?.selection.model, "gemini-3-pro");

  const exhausted = selectNextMemberFallback({
    member,
    trigger: "usage_limit",
    attemptedKeys: new Set(["codex/gpt-5.4", "antigravity/gemini-3-pro"]),
    nowMs: 2_000,
  });
  assert.isNull(exhausted);
});

it.effect("persists, loads, and deletes swarm checkpoints in agy_swarm_checkpoints", () =>
  Effect.gen(function* () {
    const db = yield* AgyDatabase.AgyDatabase;
    const swarm = makeStoredSwarm();
    Board.appendPost(swarm, { from: "coordinator", text: "@worker-a hello", now: NOW });
    Board.appendPost(swarm, { from: "coordinator", text: "@worker-a follow up", now: NOW });

    const record = buildSwarmCheckpointRecord(swarm, NOW);
    assert.strictEqual(record.headSeq, 2);
    assert.strictEqual(record.pendingWakes.length, 1);
    assert.strictEqual(record.pendingWakes[0]?.memberName, "worker-a");

    yield* saveSwarmCheckpoint(db, record);
    const loaded = yield* loadSwarmCheckpoint(db, swarm.id);
    assert.isNotNull(loaded);
    assert.strictEqual(loaded!.headSeq, 2);
    assert.strictEqual(loaded!.pendingWakes[0]?.memberName, "worker-a");

    const all = yield* loadAllSwarmCheckpoints(db);
    assert.isTrue(all.has(swarm.id));

    yield* deleteSwarmCheckpoint(db, swarm.id);
    const afterDelete = yield* loadSwarmCheckpoint(db, swarm.id);
    assert.isNull(afterDelete);
  }).pipe(Effect.provide(AgyDatabase.layerMemory)),
);

it.effect(
  "bridges failover, tool loops, and budget pause_and_ask to AgySwarm & AgyNeedsYouService",
  () =>
    Effect.gen(function* () {
      const failovers: Array<{ readonly name: string; readonly model: string }> = [];
      const pausedCalls: Array<{ readonly name?: string; readonly reason?: string }> = [];
      const upsertedAlerts: Array<{ readonly id?: string; readonly title: string }> = [];
      const budgetUpdates: Array<{ readonly name: string; readonly budgetStatus: string }> = [];

      const budget: AgyOperationalBudget = {
        maxTokensPerRun: 1_000,
        maxTurnsPerRun: 5,
        maxDurationSec: null,
        maxDailyTokens: null,
        maxDailySpendUsd: null,
        warningThresholdPct: 80,
        onExceed: "pause_and_ask",
      };

      const snap: AgySwarmSnapshot = {
        id: "swarm-live",
        kind: "swarm",
        title: "Live Swarm",
        coordinatorThreadId: ThreadId.make("coord-1"),
        createdAt: NOW,
        doneAt: null,
        plan: {
          goal: { title: "Ship", line: "M4" },
          tasks: {},
          threads: [],
          budgets: { defaultWorker: budget },
        },
        channels: [{ name: "main", topic: "", createdBy: "coordinator", archived: false }],
        members: [
          {
            name: "builder",
            threadId: ThreadId.make("worker-1"),
            role: "worker",
            addedBy: "coordinator",
            instanceId: "claudeAgent",
            model: "claude-sonnet-4-6",
            workspace: "worktree",
            channels: ["main"],
            brief: "build",
            createdAt: NOW,
            killedAt: null,
            lastReadSeq: 0,
            lastPostSeq: null,
            state: "waiting",
            activity: null,
            metrics: {
              turns: 2,
              inputTokens: 1_200,
              outputTokens: 300,
              cachedInputTokens: 0,
              reasoningTokens: 0,
              totalTokens: 1_500,
            },
            fallbackModels: [
              {
                selection: {
                  instanceId: ProviderInstanceId.make("codex"),
                  model: "gpt-5.4",
                },
                triggerOn: ["usage_limit"],
              },
            ],
          },
        ],
        posts: [],
        head: 0,
      };

      const fakeSwarm = {
        snapshot: () => Effect.succeed(snap),
        memberForThread: () =>
          Effect.succeed({
            swarmId: "swarm-live",
            memberName: "builder",
            role: "worker" as const,
            readOnly: false,
            coordinatorThreadId: ThreadId.make("coord-1"),
          }),
        applyMemberFailover: (
          _tid: ThreadId,
          input: { readonly name: string; readonly model: string },
        ) => {
          failovers.push({ name: input.name, model: input.model });
          return Effect.succeed("switched");
        },
        pause: (_tid: ThreadId, input: { readonly name?: string; readonly reason?: string }) => {
          pausedCalls.push(input);
          return Effect.succeed("paused");
        },
        recordRecoveryEvent: () => Effect.void,
        updateMemberBudgetState: (
          _tid: ThreadId,
          input: { readonly name: string; readonly budgetStatus: string },
        ) => {
          budgetUpdates.push({ name: input.name, budgetStatus: input.budgetStatus });
          return Effect.void;
        },
      } as unknown as AgySwarm.AgySwarmShape;

      const fakeNeedsYou = {
        upsertItem: (input: { readonly id?: string | undefined; readonly title: string }) => {
          upsertedAlerts.push({
            ...(input.id === undefined ? {} : { id: input.id }),
            title: input.title,
          });
          return Effect.succeed({} as never);
        },
      } as unknown as AgyNeedsYouService.AgyNeedsYouService["Service"];

      const layer = makeSwarmRecoveryLayer({ failoverCooldownMs: 60_000 }).pipe(
        Layer.provide(
          Layer.mergeAll(
            Layer.succeed(AgySwarm.AgySwarm, fakeSwarm),
            Layer.succeed(AgyNeedsYouService.AgyNeedsYouService, fakeNeedsYou),
          ),
        ),
      );

      yield* Effect.gen(function* () {
        const recovery = yield* AgySwarmRecoveryService;

        // 1. Failover succeeds to fallback candidate
        const firstFail = yield* recovery.evaluateMemberFailure({
          threadId: ThreadId.make("worker-1"),
          errorClass: "usage_limit",
          errorMessage: "5-hour usage limit reached",
        });
        assert.strictEqual(firstFail.action, "failover");
        assert.strictEqual(firstFail.model, "codex/gpt-5.4");
        assert.lengthOf(failovers, 1);

        // 2. Second failure with all fallbacks attempted -> exhausted Needs You alert
        const secondFail = yield* recovery.evaluateMemberFailure({
          threadId: ThreadId.make("worker-1"),
          errorClass: "usage_limit",
          errorMessage: "usage limit again",
        });
        assert.strictEqual(secondFail.action, "alerted");

        // 3. Tool error loop (3 consecutive failures) -> raises Needs You alert
        yield* recovery.recordToolOutcome({
          threadId: ThreadId.make("worker-1"),
          toolName: "edit_file",
          failed: true,
          errorSignature: "target not found",
        });
        yield* recovery.recordToolOutcome({
          threadId: ThreadId.make("worker-1"),
          toolName: "edit_file",
          failed: true,
          errorSignature: "target not found",
        });
        const loopAlert = yield* recovery.recordToolOutcome({
          threadId: ThreadId.make("worker-1"),
          toolName: "edit_file",
          failed: true,
          errorSignature: "target not found",
        });
        assert.isNotNull(loopAlert);

        // 4. Budget evaluation -> exceeds 1000 token cap -> pauses worker & raises Needs You alert
        assert.strictEqual(
          evaluateOperationalBudget(budget, {
            tokens: 1_500,
            turns: 2,
            durationSec: 10,
            spendUsd: 0,
          }).status,
          "exceeded",
        );
        yield* recovery.evaluateSwarmBudgets(ThreadId.make("worker-1"));
        assert.lengthOf(budgetUpdates, 1);
        assert.strictEqual(budgetUpdates[0]?.budgetStatus, "exceeded");
        assert.lengthOf(pausedCalls, 1);
        assert.strictEqual(pausedCalls[0]?.name, "builder" as AgySwarmMemberName);
        assert.isAtLeast(upsertedAlerts.length, 3);
      }).pipe(Effect.provide(layer));
    }),
);
