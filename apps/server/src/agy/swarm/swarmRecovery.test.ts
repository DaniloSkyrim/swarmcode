import { assert, it } from "@effect/vitest";
import {
  type AgyOperationalBudget,
  type AgySwarmMemberName,
  type AgySwarmSnapshot,
  EventId,
  type OrchestrationV2DomainEvent,
  type OrchestrationV2StoredEvent,
  ProviderInstanceId,
  ThreadId,
  TurnItemId,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as PubSub from "effect/PubSub";
import * as Stream from "effect/Stream";

import * as EventSink from "../../orchestration-v2/EventSink.ts";

import * as AgyDatabase from "../AgyDatabase.ts";
import * as AgyNeedsYouService from "../needsYou/AgyNeedsYouService.ts";
import * as AgySwarm from "./AgySwarm.ts";
import * as Board from "./swarmBoard.ts";
import { memberCurrentModelKey } from "./swarmRecoveryCore.ts";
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

  // After failover #1 to codex/gpt-5.4 (failoverCount=1), antigravity/gemini-3-pro is STILL eligible!
  const afterFirstFailover = {
    ...member,
    instanceId: "codex",
    model: "gpt-5.4",
    failoverCount: 1,
  };
  assert.isTrue(hasEligibleFallbackCandidate(afterFirstFailover, "usage_limit"));

  // After failover #2 to antigravity/gemini-3-pro (failoverCount=2), chain is exhausted.
  const afterSecondFailover = {
    ...member,
    instanceId: "antigravity",
    model: "gemini-3-pro",
    failoverCount: 2,
  };
  assert.isFalse(hasEligibleFallbackCandidate(afterSecondFailover, "usage_limit"));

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

it.effect(
  "iterates through remaining fallback candidates when fallback #1 errors before declaring exhaustion",
  () =>
    Effect.gen(function* () {
      const attemptedSpecs: string[] = [];
      const recoveryEvents: Array<{ readonly title: string; readonly boardAlertText?: string }> =
        [];
      const upsertedAlerts: Array<{
        readonly title: string;
        readonly quickActions: ReadonlyArray<{
          readonly style: string;
          readonly actionType: string;
        }>;
      }> = [];

      const workerThread = ThreadId.make("worker-multi-fb");
      const snap: AgySwarmSnapshot = {
        id: "swarm-multi-fb",
        kind: "swarm",
        title: "Multi Fallback Swarm",
        coordinatorThreadId: ThreadId.make("coord-multi-fb"),
        createdAt: NOW,
        doneAt: null,
        plan: null,
        channels: [{ name: "main", topic: "", createdBy: "coordinator", archived: false }],
        members: [
          {
            name: "builder",
            threadId: workerThread,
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
            fallbackModels: [
              {
                selection: {
                  instanceId: ProviderInstanceId.make("codex"),
                  model: "gpt-5.4",
                },
                triggerOn: ["usage_limit"],
              },
              {
                selection: {
                  instanceId: ProviderInstanceId.make("antigravity"),
                  model: "gemini-3-pro",
                },
                triggerOn: ["usage_limit"],
              },
            ],
          },
        ],
        posts: [],
        head: 0,
      };

      let rejectAll = false;
      const fakeSwarm = {
        snapshot: () => Effect.succeed(snap),
        applyMemberFailover: (
          _tid: ThreadId,
          input: { readonly name: string; readonly model: string },
        ) => {
          attemptedSpecs.push(input.model);
          if (rejectAll || input.model === "codex/gpt-5.4") {
            return Effect.fail(new AgySwarm.AgySwarmError({ reason: "provider offline" }));
          }
          return Effect.succeed("switched");
        },
        recordRecoveryEvent: (
          _tid: ThreadId,
          input: { readonly title: string; readonly boardAlertText?: string },
        ) => {
          recoveryEvents.push(input);
          return Effect.void;
        },
      } as unknown as AgySwarm.AgySwarmShape;

      const fakeNeedsYou = {
        upsertItem: (input: {
          readonly title: string;
          readonly quickActions: ReadonlyArray<{
            readonly style: string;
            readonly actionType: string;
          }>;
        }) => {
          upsertedAlerts.push(input);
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

        // Fallback #1 (codex/gpt-5.4) errors -> immediately falls through to fallback #2 (antigravity/gemini-3-pro)
        const first = yield* recovery.evaluateMemberFailure({
          threadId: workerThread,
          errorClass: "usage_limit",
          errorMessage: "quota reached",
        });
        assert.strictEqual(first.action, "failover");
        assert.strictEqual(first.model, "antigravity/gemini-3-pro");
        assert.deepStrictEqual(attemptedSpecs, ["codex/gpt-5.4", "antigravity/gemini-3-pro"]);
        assert.lengthOf(recoveryEvents, 0);

        // Next failure: all candidates exhausted -> posts single exhaustion event and actionable primary retry card
        rejectAll = true;
        const second = yield* recovery.evaluateMemberFailure({
          threadId: workerThread,
          errorClass: "usage_limit",
          errorMessage: "quota reached again",
        });
        assert.strictEqual(second.action, "alerted");
        assert.lengthOf(recoveryEvents, 1);
        assert.include(recoveryEvents[0]?.boardAlertText ?? "", "[quota]");
        assert.strictEqual(upsertedAlerts[0]?.quickActions[0]?.actionType, "retry");
        assert.strictEqual(upsertedAlerts[0]?.quickActions[0]?.style, "primary");
      }).pipe(Effect.provide(layer));
    }),
);

it.effect(
  "live EventSinkV2 turn-item.updated listener detects dynamic_tool loops and avoids false-positive loops on distinct command_execution failures",
  () =>
    Effect.gen(function* () {
      const pubsub = yield* PubSub.unbounded<OrchestrationV2StoredEvent>();
      const workerThread = ThreadId.make("worker-live-events");
      const nowUtc = DateTime.makeUnsafe(NOW);
      const alerts: Array<{ readonly title: string; readonly summary: string }> = [];

      const fakeSwarm = {
        snapshot: () => Effect.succeed(null),
        memberForThread: (tid: ThreadId) =>
          tid === workerThread
            ? Effect.succeed({
                swarmId: "swarm-live-events",
                memberName: "builder",
                role: "worker" as const,
                readOnly: false,
                coordinatorThreadId: ThreadId.make("coord-live-events"),
              })
            : Effect.succeed(null),
        recordRecoveryEvent: () => Effect.void,
      } as unknown as AgySwarm.AgySwarmShape;

      const fakeNeedsYou = {
        upsertItem: (input: { readonly title: string; readonly summary: string }) => {
          alerts.push({ title: input.title, summary: input.summary });
          return Effect.succeed({} as never);
        },
      } as unknown as AgyNeedsYouService.AgyNeedsYouService["Service"];

      const fakeEventSink = {
        stream: () => Stream.fromPubSub(pubsub),
      } as unknown as EventSink.EventSinkV2["Service"];

      const layer = makeSwarmRecoveryLayer().pipe(
        Layer.provide(
          Layer.mergeAll(
            Layer.succeed(AgySwarm.AgySwarm, fakeSwarm),
            Layer.succeed(AgyNeedsYouService.AgyNeedsYouService, fakeNeedsYou),
            Layer.succeed(EventSink.EventSinkV2, fakeEventSink),
          ),
        ),
      );

      let seq = 0;
      const emitTurnItem = (
        payload: Extract<
          OrchestrationV2DomainEvent,
          { readonly type: "turn-item.updated" }
        >["payload"],
      ) => {
        seq += 1;
        const stored: OrchestrationV2StoredEvent = {
          sequence: seq,
          commandId: null,
          event: {
            id: EventId.make(`evt-${seq}`),
            threadId: workerThread,
            type: "turn-item.updated",
            occurredAt: nowUtc,
            payload,
          },
        };
        return PubSub.publish(pubsub, stored);
      };

      const baseItem = (id: string) => ({
        id: TurnItemId.make(id),
        threadId: workerThread,
        runId: null,
        nodeId: null,
        providerThreadId: null,
        providerTurnId: null,
        nativeItemRef: null,
        parentItemId: null,
        ordinal: seq,
        title: null,
        startedAt: nowUtc,
        completedAt: nowUtc,
        updatedAt: nowUtc,
      });

      yield* Effect.gen(function* () {
        yield* AgySwarmRecoveryService;
        yield* Effect.yieldNow;

        // 1. Three distinct command_execution failures (including status:"completed" + exitCode:1) must NOT trigger a loop
        yield* emitTurnItem({
          ...baseItem("cmd-1"),
          type: "command_execution",
          status: "failed",
          input: "vp test run foo.test.ts",
          output: "AssertionError: expected 1 to equal 2",
          exitCode: 1,
        });
        yield* emitTurnItem({
          ...baseItem("cmd-2"),
          type: "command_execution",
          status: "completed",
          input: "git status --invalid-flag",
          output: "error: unknown option",
          exitCode: 129,
          outputIndicatesFailure: true,
        });
        yield* emitTurnItem({
          ...baseItem("cmd-3"),
          type: "command_execution",
          status: "failed",
          input: "node missing-script.mjs",
          output: "Cannot find module missing-script.mjs",
          exitCode: 1,
        });
        for (let i = 0; i < 6; i++) yield* Effect.yieldNow;
        assert.lengthOf(alerts, 0, "distinct command failures must not false-positive");

        // 2. Three identical command_execution failures with status:"completed" + non-zero exitCode DO trigger a loop (streak NOT reset!)
        for (const id of ["cmd-dup-1", "cmd-dup-2", "cmd-dup-3"]) {
          yield* emitTurnItem({
            ...baseItem(id),
            type: "command_execution",
            status: "completed",
            input: "vp lint src/broken.ts",
            output: "Unexpected token at line 42",
            exitCode: 1,
          });
        }
        for (let i = 0; i < 8; i++) yield* Effect.yieldNow;
        assert.lengthOf(alerts, 1);
        assert.include(alerts[0]!.summary, "command_execution");

        // 3. Successful command resets streak, then 3 identical dynamic_tool failures trigger a dynamic_tool loop
        yield* emitTurnItem({
          ...baseItem("cmd-ok"),
          type: "command_execution",
          status: "completed",
          input: "vp lint src/fixed.ts",
          output: "ok",
          exitCode: 0,
        });
        for (const id of ["dt-1", "dt-2", "dt-3"]) {
          yield* emitTurnItem({
            ...baseItem(id),
            type: "dynamic_tool",
            status: "failed",
            toolName: "mcp_edit_file",
            input: { path: "src/app.ts" },
            output: { error: "Target snippet not found in file" },
          });
        }
        for (let i = 0; i < 8; i++) yield* Effect.yieldNow;
        assert.lengthOf(alerts, 2);
        assert.include(alerts[1]!.summary, "mcp_edit_file");
        assert.include(alerts[1]!.summary, "Target snippet not found");
      }).pipe(Effect.provide(layer), Effect.scoped);
    }),
);

it("normalizes memberCurrentModelKey for real AgySwarm instanceId/model labels without double-prefixing", () => {
  assert.strictEqual(memberCurrentModelKey({ instanceId: "instB", model: "instB/m2" }), "instb/m2");
  assert.strictEqual(memberCurrentModelKey({ instanceId: "instB", model: "m2" }), "instb/m2");
  assert.strictEqual(
    memberCurrentModelKey({ instanceId: "opencode", model: "opencode/anthropic/claude-4" }),
    "opencode/anthropic/claude-4",
  );
  assert.strictEqual(
    memberCurrentModelKey({ instanceId: "opencode", model: "anthropic/claude-4" }),
    "opencode/anthropic/claude-4",
  );
  assert.strictEqual(memberCurrentModelKey({ instanceId: null, model: "instB/m2" }), "instb/m2");

  const realMember = {
    instanceId: "instB",
    model: "instB/m2",
    fallbackModels: [
      {
        selection: { instanceId: ProviderInstanceId.make("instB"), model: "m2" },
        triggerOn: ["usage_limit" as const],
      },
      {
        selection: { instanceId: ProviderInstanceId.make("instC"), model: "m3" },
        triggerOn: ["usage_limit" as const],
      },
    ],
    failoverCount: 0,
  };
  const next = selectNextMemberFallback({ member: realMember, trigger: "usage_limit" });
  assert.strictEqual(next?.selection.instanceId, "instC");
  assert.strictEqual(next?.selection.model, "m3");
  assert.isTrue(hasEligibleFallbackCandidate(realMember, "usage_limit"));

  const onlySameFallback = {
    ...realMember,
    fallbackModels: [realMember.fallbackModels[0]!],
  };
  assert.isNull(selectNextMemberFallback({ member: onlySameFallback, trigger: "usage_limit" }));
  assert.isFalse(hasEligibleFallbackCandidate(onlySameFallback, "usage_limit"));
});

it.effect(
  "recordToolOutcome ignores completed swarms and killed members, and startup stream skips historical events via afterSequence",
  () =>
    Effect.gen(function* () {
      const doneWorkerThread = ThreadId.make("worker-done-swarm");
      const killedWorkerThread = ThreadId.make("worker-killed-member");
      const recoveryEvents: Array<string> = [];
      const needsYouAlerts: Array<string> = [];
      let capturedAfterSequence: number | undefined;

      const makeMember = (
        name: string,
        threadId: ThreadId,
        killedAt: string | null,
      ): AgySwarmSnapshot["members"][number] => ({
        name,
        threadId,
        role: "worker",
        addedBy: "coordinator",
        instanceId: "instA",
        model: "instA/m1",
        workspace: "inherit",
        channels: ["main"],
        brief: null,
        createdAt: NOW,
        killedAt,
        lastReadSeq: 0,
        lastPostSeq: null,
        state: killedAt === null ? "working" : "killed",
        activity: null,
      });

      const doneSnap: AgySwarmSnapshot = {
        id: "swarm-done",
        kind: "teamwork",
        title: "Done swarm",
        coordinatorThreadId: ThreadId.make("coord-done"),
        createdAt: NOW,
        doneAt: NOW,
        plan: null,
        channels: [{ name: "main", topic: "", createdBy: "coordinator", archived: false }],
        members: [makeMember("m3-done", doneWorkerThread, null)],
        posts: [],
        head: 1,
      };

      const activeWithKilledSnap: AgySwarmSnapshot = {
        id: "swarm-active",
        kind: "teamwork",
        title: "Active swarm",
        coordinatorThreadId: ThreadId.make("coord-active"),
        createdAt: NOW,
        doneAt: null,
        plan: null,
        channels: [{ name: "main", topic: "", createdBy: "coordinator", archived: false }],
        members: [makeMember("m3-killed", killedWorkerThread, NOW)],
        posts: [],
        head: 1,
      };

      const fakeSwarm = {
        snapshot: (tid: ThreadId) =>
          Effect.succeed(
            tid === doneWorkerThread
              ? doneSnap
              : tid === killedWorkerThread
                ? activeWithKilledSnap
                : null,
          ),
        memberForThread: (tid: ThreadId) =>
          tid === doneWorkerThread
            ? Effect.succeed({
                swarmId: doneSnap.id,
                memberName: "m3-done",
                role: "worker" as const,
                readOnly: false,
                coordinatorThreadId: doneSnap.coordinatorThreadId,
              })
            : tid === killedWorkerThread
              ? Effect.succeed({
                  swarmId: activeWithKilledSnap.id,
                  memberName: "m3-killed",
                  role: "worker" as const,
                  readOnly: false,
                  coordinatorThreadId: activeWithKilledSnap.coordinatorThreadId,
                })
              : Effect.succeed(null),
        recordRecoveryEvent: (_tid: ThreadId, input: { readonly title: string }) => {
          recoveryEvents.push(input.title);
          return Effect.void;
        },
      } as unknown as AgySwarm.AgySwarmShape;

      const fakeNeedsYou = {
        upsertItem: (input: { readonly title: string }) => {
          needsYouAlerts.push(input.title);
          return Effect.succeed({} as never);
        },
      } as unknown as AgyNeedsYouService.AgyNeedsYouService["Service"];

      const fakeEventSink = {
        latestSequence: () => Effect.succeed(4242),
        stream: (input?: { readonly afterSequence?: number }) => {
          capturedAfterSequence = input?.afterSequence;
          return Stream.empty;
        },
      } as unknown as EventSink.EventSinkV2["Service"];

      const layer = makeSwarmRecoveryLayer().pipe(
        Layer.provide(
          Layer.mergeAll(
            Layer.succeed(AgySwarm.AgySwarm, fakeSwarm),
            Layer.succeed(AgyNeedsYouService.AgyNeedsYouService, fakeNeedsYou),
            Layer.succeed(EventSink.EventSinkV2, fakeEventSink),
          ),
        ),
      );

      yield* Effect.gen(function* () {
        const svc = yield* AgySwarmRecoveryService;
        yield* Effect.yieldNow;
        assert.strictEqual(capturedAfterSequence, 4242);

        for (let i = 0; i < 4; i++) {
          const r1 = yield* svc.recordToolOutcome({
            threadId: doneWorkerThread,
            toolName: "Read",
            failed: true,
            errorSignature: "file does not exist",
          });
          const r2 = yield* svc.recordToolOutcome({
            threadId: killedWorkerThread,
            toolName: "Read",
            failed: true,
            errorSignature: "file does not exist",
          });
          assert.isNull(r1);
          assert.isNull(r2);
        }

        assert.deepStrictEqual(recoveryEvents, []);
        assert.deepStrictEqual(needsYouAlerts, []);
      }).pipe(Effect.provide(layer));
    }),
);
