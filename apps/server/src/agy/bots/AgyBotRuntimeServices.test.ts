import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it } from "@effect/vitest";
import {
  BotHandle,
  BotId,
  EventId,
  MessageId,
  NodeId,
  ProjectId,
  ProviderInstanceId,
  ProviderThreadId,
  ProviderTurnId,
  RunAttemptId,
  RunId,
  ScheduledTaskId,
  ThreadId,
  TurnItemId,
  defaultAgyOperationalBudget,
  type AgyActiveSwarmsSnapshot,
  type AgyBotPresenceDelta,
  type AgySwarmSnapshot,
  type BotRecord,
  type ModelSelection,
  type OrchestrationV2ConversationMessage,
  type OrchestrationV2Run,
  type OrchestrationV2ServerCommand,
  type OrchestrationV2StoredEvent,
  type OrchestrationV2ThreadShell,
  type OrchestrationV2TurnItem,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as PubSub from "effect/PubSub";
import * as Queue from "effect/Queue";
import * as Ref from "effect/Ref";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";

import * as BotService from "../../bots/BotService.ts";
import * as EventSink from "../../orchestration-v2/EventSink.ts";
import * as ProjectionStore from "../../orchestration-v2/ProjectionStore.ts";
import * as ThreadManagementService from "../../orchestration-v2/ThreadManagementService.ts";
import * as AgyDatabase from "../AgyDatabase.ts";
import * as AgyLayers from "../AgyLayers.ts";
import * as AgySwarm from "../swarm/AgySwarm.ts";
import * as AgyBotPresenceService from "./AgyBotPresenceService.ts";
import * as AgyBotProfileService from "./AgyBotProfileService.ts";
import * as AgyBudgetStore from "./AgyBudgetStore.ts";
import * as AgyBudgetWatchdog from "./AgyBudgetWatchdog.ts";
import * as AgyModelFailoverService from "./AgyModelFailoverService.ts";
import { makeUsageLimitFailoverGuard } from "./providerTurnStartHooks.ts";

const NOW = "2026-12-07T00:30:00.000Z";
const NOW_UTC = DateTime.makeUnsafe(NOW);

const primaryClaude: ModelSelection = {
  instanceId: ProviderInstanceId.make("claudeAgent"),
  model: "claude-opus-4-6",
};
const sameProviderClaude: ModelSelection = {
  instanceId: ProviderInstanceId.make("claudeAgent"),
  model: "claude-sonnet-4-6",
};
const crossProviderCodex: ModelSelection = {
  instanceId: ProviderInstanceId.make("codex"),
  model: "gpt-5.4",
};

const makeBotRecord = (id: BotId, handle: string, mainThreadId: ThreadId | null): BotRecord => ({
  id,
  name: handle,
  handle: BotHandle.make(handle),
  rolePrompt: "Helper bot",
  identityHash: "a".repeat(64),
  avatar: { kind: "monogram", value: "HB", color: "#2563eb" },
  preferredModelSelection: primaryClaude,
  defaultRuntimeMode: "auto",
  assignedProjectIds: [ProjectId.make("proj:1")],
  skillNames: [],
  connectedAppIds: [],
  browserProfileId: null,
  mainThreadId,
  memoryRoot: `/tmp/${handle}`,
  createdAt: NOW,
  updatedAt: NOW,
  archivedAt: null,
});

const makeShell = (
  id: ThreadId,
  overrides?: Partial<OrchestrationV2ThreadShell>,
): OrchestrationV2ThreadShell =>
  ({
    id,
    projectId: ProjectId.make("proj:1"),
    title: "Main task",
    providerInstanceId: primaryClaude.instanceId,
    modelSelection: primaryClaude,
    runtimeMode: "auto",
    interactionMode: "default",
    branch: null,
    worktreePath: null,
    lineage: {
      rootThreadId: id,
      parentThreadId: null,
      relationshipToParent: "root",
      depth: 0,
    },
    forkedFrom: null,
    activeProviderThreadId: null,
    latestRunId: null,
    activeRunId: null,
    status: "idle",
    pendingRuntimeRequest: null,
    latestVisibleMessage: null,
    latestUserMessageAt: null,
    hasActionableProposedPlan: false,
    pendingBackgroundTasks: [],
    providerInstanceHistory: [],
    goal: null,
    itemCount: 0,
    visibleItemCount: 0,
    createdAt: NOW_UTC,
    updatedAt: NOW_UTC,
    archivedAt: null,
    settledOverride: null,
    settledAt: null,
    deletedAt: null,
    createdBy: "user",
    creationSource: "web",
    ...overrides,
  }) as OrchestrationV2ThreadShell;

const makeRun = (
  id: RunId,
  threadId: ThreadId,
  overrides?: Partial<OrchestrationV2Run>,
): OrchestrationV2Run => ({
  id,
  threadId,
  ordinal: 1,
  providerInstanceId: primaryClaude.instanceId,
  modelSelection: primaryClaude,
  providerThreadId: ProviderThreadId.make("pt:1"),
  userMessageId: MessageId.make("msg:origin"),
  rootNodeId: NodeId.make("node:1"),
  activeAttemptId: RunAttemptId.make("att:1"),
  status: "failed",
  requestedAt: NOW_UTC,
  startedAt: NOW_UTC,
  completedAt: NOW_UTC,
  checkpointId: null,
  contextHandoffId: null,
  ...overrides,
});

describe("AgyBudgetWatchdog", () => {
  it.effect(
    "enforces stop only when activeRunId matches, pauses on pause_and_ask, skips stop on warn, and enforces maxDurationSec",
    () =>
      Effect.gen(function* () {
        const botA = BotId.make("bot:watch-a");
        const threadA = ThreadId.make("thread:watch-a");
        const runA1 = RunId.make("run:watch-a1");
        const runA2 = RunId.make("run:watch-a2");
        const runA3 = RunId.make("run:watch-a3");

        const dispatched: Array<OrchestrationV2ServerCommand> = [];
        const shellsRef = yield* Ref.make<Map<ThreadId, OrchestrationV2ThreadShell>>(
          new Map([[threadA, makeShell(threadA, { activeRunId: runA1, status: "running" })]]),
        );
        const botRecord = makeBotRecord(botA, "watcha", threadA);
        const eventPubSub = yield* PubSub.unbounded<OrchestrationV2StoredEvent>();

        const baseLayer = Layer.mergeAll(
          AgyLayers.makeAgyCoreDataLayer(AgyDatabase.layerMemory).pipe(
            Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
          ),
          Layer.mock(EventSink.EventSinkV2)({
            stream: () => Stream.fromPubSub(eventPubSub),
          }),
          Layer.mock(ProjectionStore.ProjectionStoreV2)({
            getThreadShell: (id: ThreadId) =>
              Ref.get(shellsRef).pipe(Effect.map((m) => m.get(id) ?? null)),
          }),
          Layer.mock(ThreadManagementService.ThreadManagementService)({
            dispatch: (cmd: OrchestrationV2ServerCommand) =>
              Effect.sync(() => {
                dispatched.push(cmd);
                return {} as never;
              }),
          }),
          Layer.mock(BotService.BotService)({
            threadOwner: (tid: ThreadId) => Effect.succeed(tid === threadA ? botRecord : null),
          }),
        );

        const testLayer = AgyBudgetWatchdog.layer.pipe(Layer.provideMerge(baseLayer));

        yield* Effect.gen(function* () {
          const profiles = yield* AgyBotProfileService.AgyBotProfileService;
          const budgets = yield* AgyBudgetStore.AgyBudgetStore;
          const watchdog = yield* AgyBudgetWatchdog.AgyBudgetWatchdog;

          // 1) onExceed: "pause_and_ask" stops active run and pauses bot.
          yield* profiles.updateProfile({
            botId: botA,
            budget: defaultAgyOperationalBudget({
              maxTokensPerRun: 1_000,
              warningThresholdPct: 80,
              onExceed: "pause_and_ask",
            }),
          });

          yield* watchdog.handleDomainEvent({
            id: EventId.make("ev:1"),
            threadId: threadA,
            runId: runA1,
            nodeId: NodeId.make("node:1"),
            providerInstanceId: primaryClaude.instanceId,
            occurredAt: NOW_UTC,
            type: "run.updated",
            payload: makeRun(runA1, threadA, { status: "running", completedAt: null }),
          });

          // 800 tokens -> warning (no stop).
          yield* watchdog.handleDomainEvent({
            id: EventId.make("ev:2"),
            threadId: threadA,
            runId: runA1,
            nodeId: NodeId.make("node:1"),
            providerInstanceId: primaryClaude.instanceId,
            occurredAt: NOW_UTC,
            type: "provider-turn.updated",
            payload: {
              id: ProviderTurnId.make("turn:1"),
              providerThreadId: ProviderThreadId.make("pt:1"),
              nodeId: NodeId.make("node:1"),
              runAttemptId: RunAttemptId.make("att:1"),
              nativeTurnRef: null,
              ordinal: 1,
              status: "running",
              startedAt: NOW_UTC,
              completedAt: null,
              tokenUsage: { usedTokens: 800, updatedAt: NOW },
            },
          });
          assert.equal((yield* budgets.getUsageSnapshot(botA, runA1)).status, "warning");
          assert.equal(dispatched.length, 0);

          // Cumulative 1200 tokens on same turn -> delta 400 -> exceeded -> stops active run & pauses bot.
          yield* watchdog.handleDomainEvent({
            id: EventId.make("ev:3"),
            threadId: threadA,
            runId: runA1,
            nodeId: NodeId.make("node:1"),
            providerInstanceId: primaryClaude.instanceId,
            occurredAt: NOW_UTC,
            type: "provider-turn.updated",
            payload: {
              id: ProviderTurnId.make("turn:1"),
              providerThreadId: ProviderThreadId.make("pt:1"),
              nodeId: NodeId.make("node:1"),
              runAttemptId: RunAttemptId.make("att:1"),
              nativeTurnRef: null,
              ordinal: 1,
              status: "completed",
              startedAt: NOW_UTC,
              completedAt: NOW_UTC,
              tokenUsage: { usedTokens: 1_200, updatedAt: NOW },
            },
          });
          assert.equal(dispatched.length, 1);
          assert.equal(dispatched[0]?.type, "run.interrupt");
          if (dispatched[0]?.type === "run.interrupt") {
            assert.equal(dispatched[0].runId, runA1);
          }
          assert.equal(yield* profiles.isPaused(botA), true);

          // Complete runA1 so tracking clears.
          yield* watchdog.handleDomainEvent({
            id: EventId.make("ev:4"),
            threadId: threadA,
            runId: runA1,
            nodeId: NodeId.make("node:1"),
            providerInstanceId: primaryClaude.instanceId,
            occurredAt: NOW_UTC,
            type: "run.updated",
            payload: makeRun(runA1, threadA, { status: "completed" }),
          });

          // 2) Race-free guard: if thread.activeRunId is NO LONGER runA2, thread.stop MUST NOT fire!
          yield* profiles.setPaused(botA, false);
          yield* profiles.updateProfile({
            botId: botA,
            budget: defaultAgyOperationalBudget({
              maxTokensPerRun: 500,
              onExceed: "stop",
            }),
          });
          yield* Ref.set(
            shellsRef,
            new Map([[threadA, makeShell(threadA, { activeRunId: null, status: "idle" })]]),
          );
          yield* watchdog.handleDomainEvent({
            id: EventId.make("ev:5"),
            threadId: threadA,
            runId: runA2,
            nodeId: NodeId.make("node:1"),
            providerInstanceId: primaryClaude.instanceId,
            occurredAt: NOW_UTC,
            type: "run.updated",
            payload: makeRun(runA2, threadA, { status: "running", completedAt: null }),
          });
          yield* watchdog.handleDomainEvent({
            id: EventId.make("ev:6"),
            threadId: threadA,
            runId: runA2,
            nodeId: NodeId.make("node:1"),
            providerInstanceId: primaryClaude.instanceId,
            occurredAt: NOW_UTC,
            type: "provider-turn.updated",
            payload: {
              id: ProviderTurnId.make("turn:2"),
              providerThreadId: ProviderThreadId.make("pt:1"),
              nodeId: NodeId.make("node:1"),
              runAttemptId: RunAttemptId.make("att:1"),
              nativeTurnRef: null,
              ordinal: 1,
              status: "completed",
              startedAt: NOW_UTC,
              completedAt: NOW_UTC,
              tokenUsage: { usedTokens: 600, updatedAt: NOW },
            },
          });
          assert.equal(dispatched.length, 1);
          yield* watchdog.handleDomainEvent({
            id: EventId.make("ev:6b"),
            threadId: threadA,
            runId: runA2,
            nodeId: NodeId.make("node:1"),
            providerInstanceId: primaryClaude.instanceId,
            occurredAt: NOW_UTC,
            type: "run.updated",
            payload: makeRun(runA2, threadA, { status: "completed" }),
          });

          // 3) maxDurationSec bounded timer stops active run via TestClock.
          yield* profiles.updateProfile({
            botId: botA,
            budget: defaultAgyOperationalBudget({
              maxDurationSec: 30,
              onExceed: "stop",
            }),
          });
          yield* Ref.set(
            shellsRef,
            new Map([[threadA, makeShell(threadA, { activeRunId: runA3, status: "running" })]]),
          );
          yield* watchdog.handleDomainEvent({
            id: EventId.make("ev:7"),
            threadId: threadA,
            runId: runA3,
            nodeId: NodeId.make("node:1"),
            providerInstanceId: primaryClaude.instanceId,
            occurredAt: NOW_UTC,
            type: "run.updated",
            payload: makeRun(runA3, threadA, { status: "running", completedAt: null }),
          });
          yield* TestClock.adjust(Duration.seconds(31));
          assert.equal(dispatched.length, 2);
          assert.equal(dispatched[1]?.type, "run.interrupt");
          if (dispatched[1]?.type === "run.interrupt") {
            assert.equal(dispatched[1].runId, runA3);
          }

          // 4) Late trailing provider-turn.updated after terminal run.updated MUST NOT resuscitate tracking.
          yield* watchdog.handleDomainEvent({
            id: EventId.make("ev:8"),
            threadId: threadA,
            runId: runA3,
            nodeId: NodeId.make("node:1"),
            providerInstanceId: primaryClaude.instanceId,
            occurredAt: NOW_UTC,
            type: "run.updated",
            payload: makeRun(runA3, threadA, { status: "completed" }),
          });
          assert.equal(yield* watchdog.getTrackedRunCount(), 0);

          yield* watchdog.handleDomainEvent({
            id: EventId.make("ev:9"),
            threadId: threadA,
            runId: runA3,
            nodeId: NodeId.make("node:1"),
            providerInstanceId: primaryClaude.instanceId,
            occurredAt: NOW_UTC,
            type: "provider-turn.updated",
            payload: {
              id: ProviderTurnId.make("turn:late"),
              providerThreadId: ProviderThreadId.make("pt:1"),
              nodeId: NodeId.make("node:1"),
              runAttemptId: RunAttemptId.make("att:1"),
              nativeTurnRef: null,
              ordinal: 2,
              status: "completed",
              startedAt: NOW_UTC,
              completedAt: NOW_UTC,
              tokenUsage: { usedTokens: 999, updatedAt: NOW },
            },
          });
          assert.equal(yield* watchdog.getTrackedRunCount(), 0);
          assert.equal(dispatched.length, 2);

          // 5) Duration timer firing after run completed must NOT pause bot or dispatch stop.
          const runA4 = RunId.make("run:watch-a4");
          yield* profiles.updateProfile({
            botId: botA,
            paused: false,
            budget: defaultAgyOperationalBudget({
              maxDurationSec: 10,
              onExceed: "pause_and_ask",
            }),
          });
          yield* Ref.set(
            shellsRef,
            new Map([[threadA, makeShell(threadA, { activeRunId: runA4, status: "running" })]]),
          );
          yield* watchdog.handleDomainEvent({
            id: EventId.make("ev:10"),
            threadId: threadA,
            runId: runA4,
            nodeId: NodeId.make("node:1"),
            providerInstanceId: primaryClaude.instanceId,
            occurredAt: NOW_UTC,
            type: "run.updated",
            payload: makeRun(runA4, threadA, { status: "running", completedAt: null }),
          });
          yield* watchdog.handleDomainEvent({
            id: EventId.make("ev:11"),
            threadId: threadA,
            runId: runA4,
            nodeId: NodeId.make("node:1"),
            providerInstanceId: primaryClaude.instanceId,
            occurredAt: NOW_UTC,
            type: "run.updated",
            payload: makeRun(runA4, threadA, { status: "completed" }),
          });
          yield* TestClock.adjust(Duration.seconds(15));
          assert.equal(yield* profiles.isPaused(botA), false);
          assert.equal(dispatched.length, 2);
        }).pipe(Effect.provide(testLayer), Effect.scoped);
      }),
  );
});

describe("AgyModelFailoverService & UsageLimitRecoveryWorker precedence", () => {
  it("classifies provider errors across adapters cleanly", () => {
    assert.equal(
      AgyModelFailoverService.classifyFailoverError({
        errorClass: "usage_limit",
        message: "Weekly quota exceeded",
      }),
      "usage_limit",
    );
    assert.equal(
      AgyModelFailoverService.classifyFailoverError({
        errorClass: "provider_error",
        message: "HTTP 429 Too Many Requests",
      }),
      "rate_limit",
    );
    assert.equal(
      AgyModelFailoverService.classifyFailoverError({
        errorClass: "provider_error",
        message: "HTTP 529 Anthropic overloaded",
      }),
      "transient_error",
    );
    assert.equal(
      AgyModelFailoverService.classifyFailoverError({
        errorClass: "transport_error",
        message: "socket hang up",
      }),
      "transient_error",
    );
    assert.equal(
      AgyModelFailoverService.classifyFailoverError({
        errorClass: "permission_error",
        message: "denied",
      }),
      null,
    );
    assert.equal(
      AgyModelFailoverService.classifyFailoverError({
        errorClass: "validation_error",
        message: "bad schema",
      }),
      null,
    );
  });

  it.effect(
    "retries original prompt on zero-side-effect failure, uses continuation after tool side effects, caps attempts, and claims precedence over UsageLimitRecoveryWorker",
    () =>
      Effect.gen(function* () {
        const botId = BotId.make("bot:failover");
        const threadId = ThreadId.make("thread:failover");
        const originMsgId = MessageId.make("msg:origin");
        const botRecord = makeBotRecord(botId, "failover", threadId);

        const dispatched: Array<OrchestrationV2ServerCommand> = [];
        const currentShellRef = yield* Ref.make(
          makeShell(threadId, {
            status: "failed",
            lastErrorClass: "usage_limit",
            lastError: "Weekly quota exceeded",
          }),
        );
        const turnItemsRef = yield* Ref.make<ReadonlyArray<OrchestrationV2TurnItem>>([
          {
            id: TurnItemId.make("item:err1"),
            threadId,
            runId: RunId.make("run:f1"),
            nodeId: NodeId.make("node:1"),
            providerThreadId: ProviderThreadId.make("pt:1"),
            providerTurnId: null,
            nativeItemRef: null,
            parentItemId: null,
            ordinal: 1,
            title: "Provider error",
            status: "failed",
            startedAt: NOW_UTC,
            completedAt: NOW_UTC,
            updatedAt: NOW_UTC,
            type: "error",
            failure: {
              class: "usage_limit",
              message: "Weekly quota exceeded",
              code: "quota_exceeded",
              retryable: true,
            },
          } as unknown as OrchestrationV2TurnItem,
        ]);
        const messages: ReadonlyArray<OrchestrationV2ConversationMessage> = [
          {
            id: originMsgId,
            threadId,
            role: "user",
            text: "Ship the release notes cleanly.",
            attachments: [],
            createdAt: NOW_UTC,
            updatedAt: NOW_UTC,
            createdBy: "user",
            creationSource: "web",
          } as unknown as OrchestrationV2ConversationMessage,
        ];

        const eventPubSub = yield* PubSub.unbounded<OrchestrationV2StoredEvent>();

        const projectionService = ProjectionStore.ProjectionStoreV2.of({
          getThreadShell: (id: ThreadId) =>
            Ref.get(currentShellRef).pipe(Effect.map((s) => (s.id === id ? s : null))),
          getThreadRecords: () =>
            Ref.get(turnItemsRef).pipe(
              Effect.map((turnItems) => ({ messages, turnItems }) as never),
            ),
        } as unknown as ProjectionStore.ProjectionStoreV2["Service"]);

        const baseLayer = Layer.mergeAll(
          AgyLayers.makeAgyCoreDataLayer(AgyDatabase.layerMemory).pipe(
            Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
          ),
          Layer.mock(EventSink.EventSinkV2)({
            stream: () => Stream.fromPubSub(eventPubSub),
          }),
          Layer.succeed(ProjectionStore.ProjectionStoreV2, projectionService),
          Layer.mock(ThreadManagementService.ThreadManagementService)({
            dispatch: (cmd: OrchestrationV2ServerCommand) =>
              Effect.sync(() => {
                dispatched.push(cmd);
                return {} as never;
              }),
          }),
          Layer.mock(BotService.BotService)({
            threadOwner: (tid: ThreadId) => Effect.succeed(tid === threadId ? botRecord : null),
          }),
        );

        const testLayer = AgyModelFailoverService.layer.pipe(Layer.provideMerge(baseLayer));

        yield* Effect.gen(function* () {
          const profiles = yield* AgyBotProfileService.AgyBotProfileService;
          const failover = yield* AgyModelFailoverService.AgyModelFailoverService;

          yield* profiles.updateProfile({
            botId,
            autoFailoverEnabled: true,
            failoverCooldownSec: 120,
            fallbackModelChain: [
              { selection: sameProviderClaude, triggerOn: ["usage_limit"] },
              { selection: crossProviderCodex, triggerOn: ["usage_limit", "rate_limit"] },
            ],
            autonomyPolicy: {
              level: "balanced",
              requireApprovalFor: [],
              allowedToolScopes: {},
            },
          });

          // Tier-1 UsageLimitRecoveryWorker guard skips arming limitRecovery when fallback candidate exists!
          const skipLimitRecovery = yield* makeUsageLimitFailoverGuard(projectionService);
          assert.equal(yield* skipLimitRecovery(threadId), true);

          // Attempt 1 (zero side effects): same-provider switch + retries original prompt verbatim.
          const out1 = yield* failover.handleFailedRun(
            makeRun(RunId.make("run:f1"), threadId, {
              modelSelection: primaryClaude,
              userMessageId: originMsgId,
            }),
          );
          assert.equal(out1.status, "dispatched");
          if (out1.status === "dispatched") {
            assert.equal(out1.mode, "retry_original");
            assert.equal(out1.switchCommandType, "thread.model-selection.set");
            assert.deepEqual(out1.targetSelection, sameProviderClaude);
          }
          const msgCmd1 = dispatched.find((c) => c.type === "message.dispatch");
          assert.isDefined(msgCmd1);
          if (msgCmd1?.type === "message.dispatch") {
            assert.equal(msgCmd1.text, "Ship the release notes cleanly.");
          }

          // Attempt 2 (mid-turn failure after file_change): cross-provider `provider.switch` + continuation prompt (never duplicates original prompt!).
          const msg1Id = msgCmd1?.type === "message.dispatch" ? msgCmd1.messageId : originMsgId;
          yield* Ref.set(turnItemsRef, [
            {
              id: TurnItemId.make("item:fc"),
              threadId,
              runId: RunId.make("run:f2"),
              nodeId: NodeId.make("node:1"),
              providerThreadId: ProviderThreadId.make("pt:1"),
              providerTurnId: null,
              nativeItemRef: null,
              parentItemId: null,
              ordinal: 1,
              title: "Edited CHANGELOG.md",
              status: "completed",
              startedAt: NOW_UTC,
              completedAt: NOW_UTC,
              updatedAt: NOW_UTC,
              type: "file_change",
              fileName: "CHANGELOG.md",
            } as unknown as OrchestrationV2TurnItem,
            {
              id: TurnItemId.make("item:err2"),
              threadId,
              runId: RunId.make("run:f2"),
              nodeId: NodeId.make("node:1"),
              providerThreadId: ProviderThreadId.make("pt:1"),
              providerTurnId: null,
              nativeItemRef: null,
              parentItemId: null,
              ordinal: 2,
              title: "Provider error",
              status: "failed",
              startedAt: NOW_UTC,
              completedAt: NOW_UTC,
              updatedAt: NOW_UTC,
              type: "error",
              failure: {
                class: "usage_limit",
                message: "Quota exhausted",
                code: null,
                retryable: true,
              },
            } as unknown as OrchestrationV2TurnItem,
          ]);

          const out2 = yield* failover.handleFailedRun(
            makeRun(RunId.make("run:f2"), threadId, {
              modelSelection: sameProviderClaude,
              userMessageId: msg1Id,
            }),
          );
          assert.equal(out2.status, "dispatched");
          if (out2.status === "dispatched") {
            assert.equal(out2.mode, "continuation");
            assert.equal(out2.switchCommandType, "provider.switch");
            assert.deepEqual(out2.targetSelection, crossProviderCodex);
          }
          const msgCmds = dispatched.filter((c) => c.type === "message.dispatch");
          const msgCmd2 = msgCmds[1];
          assert.isDefined(msgCmd2);
          if (msgCmd2?.type === "message.dispatch") {
            assert.include(msgCmd2.text, "file_change(CHANGELOG.md)");
            assert.notEqual(msgCmd2.text, "Ship the release notes cleanly.");
          }

          // Attempt 3: all fallback models attempted -> exhausted (anti-loop cap strictly enforced).
          const msg2Id = msgCmd2?.type === "message.dispatch" ? msgCmd2.messageId : originMsgId;
          const out3 = yield* failover.handleFailedRun(
            makeRun(RunId.make("run:f3"), threadId, {
              modelSelection: crossProviderCodex,
              userMessageId: msg2Id,
            }),
          );
          assert.equal(out3.status, "exhausted");
          if (out3.status === "exhausted") {
            assert.equal(out3.attemptedCount, 3);
          }

          // Now all candidates are in cooldown -> UsageLimitRecoveryWorker guard returns false!
          assert.equal(yield* skipLimitRecovery(threadId), false);
        }).pipe(Effect.provide(testLayer), Effect.scoped);
      }),
  );

  it.effect(
    "preserves cumulative side effects on 2nd-hop failover, holds mid-switch lease against UsageLimitRecoveryWorker, yields cleanly on exhaustion, and skips failed switches",
    () =>
      Effect.gen(function* () {
        const botId = BotId.make("bot:failover-b4b5");
        const threadId = ThreadId.make("thread:failover-b4b5");
        const originMsgId = MessageId.make("msg:origin-b4");
        const botRecord = makeBotRecord(botId, "failoverb4", threadId);
        const thirdModel: ModelSelection = {
          instanceId: ProviderInstanceId.make("codex"),
          model: "gpt-5.4-mini",
        };

        const run1Id = RunId.make("run:hop1");
        const run2Id = RunId.make("run:hop2");
        const run3Id = RunId.make("run:hop3");

        const dispatched: Array<OrchestrationV2ServerCommand> = [];
        const guardDuringSwitch: Array<boolean> = [];
        const currentShellRef = yield* Ref.make(
          makeShell(threadId, {
            status: "failed",
            latestRunId: run1Id,
            modelSelection: primaryClaude,
            lastErrorClass: "usage_limit",
            lastError: "429 Too many requests",
          }),
        );
        const turnItemsRef = yield* Ref.make<ReadonlyArray<OrchestrationV2TurnItem>>([
          {
            id: TurnItemId.make("item:fc-hop1"),
            threadId,
            runId: run1Id,
            nodeId: NodeId.make("node:1"),
            providerThreadId: ProviderThreadId.make("pt:1"),
            providerTurnId: null,
            nativeItemRef: null,
            parentItemId: null,
            ordinal: 1,
            title: "Edited migrations/001.sql",
            status: "completed",
            startedAt: NOW_UTC,
            completedAt: NOW_UTC,
            updatedAt: NOW_UTC,
            type: "file_change",
            fileName: "migrations/001.sql",
          } as unknown as OrchestrationV2TurnItem,
        ]);
        const messages: ReadonlyArray<OrchestrationV2ConversationMessage> = [
          {
            id: originMsgId,
            threadId,
            role: "user",
            text: "DROP staging schema and migrate",
            attachments: [],
            createdAt: NOW_UTC,
            updatedAt: NOW_UTC,
            createdBy: "user",
            creationSource: "web",
          } as unknown as OrchestrationV2ConversationMessage,
        ];

        const eventPubSub = yield* PubSub.unbounded<OrchestrationV2StoredEvent>();
        const failSwitchForRef = yield* Ref.make<string | null>(null);
        let checkGuardRef: ((tid: ThreadId) => Effect.Effect<boolean>) | null = null;

        const projectionService = ProjectionStore.ProjectionStoreV2.of({
          getThreadShell: (id: ThreadId) =>
            Ref.get(currentShellRef).pipe(Effect.map((s) => (s.id === id ? s : null))),
          getThreadRecords: () =>
            Ref.get(turnItemsRef).pipe(
              Effect.map((turnItems) => ({ messages, turnItems }) as never),
            ),
        } as unknown as ProjectionStore.ProjectionStoreV2["Service"]);

        const baseLayer = Layer.mergeAll(
          AgyLayers.makeAgyCoreDataLayer(AgyDatabase.layerMemory).pipe(
            Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
          ),
          Layer.mock(EventSink.EventSinkV2)({
            stream: () => Stream.fromPubSub(eventPubSub),
          }),
          Layer.succeed(ProjectionStore.ProjectionStoreV2, projectionService),
          Layer.mock(ThreadManagementService.ThreadManagementService)({
            dispatch: (cmd: OrchestrationV2ServerCommand) =>
              Effect.gen(function* () {
                if (
                  (cmd.type === "thread.model-selection.set" || cmd.type === "provider.switch") &&
                  cmd.modelSelection.model === (yield* Ref.get(failSwitchForRef))
                ) {
                  return yield* Effect.fail(new Error("provider_disabled") as never);
                }
                dispatched.push(cmd);
                // Simulate mid-switch projection update BEFORE message.dispatch runs!
                if (cmd.type === "thread.model-selection.set" || cmd.type === "provider.switch") {
                  yield* Ref.update(currentShellRef, (s) => ({
                    ...s,
                    providerInstanceId: cmd.modelSelection.instanceId,
                    modelSelection: cmd.modelSelection,
                  }));
                  if (checkGuardRef !== null) {
                    guardDuringSwitch.push(yield* checkGuardRef(threadId));
                  }
                }
                return {} as never;
              }),
          }),
          Layer.mock(BotService.BotService)({
            threadOwner: (tid: ThreadId) => Effect.succeed(tid === threadId ? botRecord : null),
          }),
        );

        const testLayer = AgyModelFailoverService.layer.pipe(Layer.provideMerge(baseLayer));

        yield* Effect.gen(function* () {
          const profiles = yield* AgyBotProfileService.AgyBotProfileService;
          const failover = yield* AgyModelFailoverService.AgyModelFailoverService;
          const yieldedWakeCount = yield* Ref.make(0);

          yield* profiles.updateProfile({
            botId,
            autoFailoverEnabled: true,
            failoverCooldownSec: 60,
            fallbackModelChain: [
              { selection: sameProviderClaude, triggerOn: ["rate_limit"] },
              { selection: crossProviderCodex, triggerOn: ["rate_limit"] },
              { selection: thirdModel, triggerOn: ["rate_limit"] },
            ],
            autonomyPolicy: {
              level: "balanced",
              requireApprovalFor: [],
              allowedToolScopes: {},
            },
          });

          const skipLimitRecovery = yield* makeUsageLimitFailoverGuard(
            projectionService,
            Ref.update(yieldedWakeCount, (n) => n + 1),
          );
          checkGuardRef = skipLimitRecovery;

          // Classifier alignment (B5.1): errorClass="usage_limit" + "429 Too many requests" -> "rate_limit" -> guard returns true!
          assert.equal(yield* skipLimitRecovery(threadId), true);

          // Hop 1: run1 had file_change("migrations/001.sql") -> continuation + mid-switch guard stays true!
          const hop1 = yield* failover.handleFailedRun(
            makeRun(run1Id, threadId, {
              modelSelection: primaryClaude,
              userMessageId: originMsgId,
            }),
          );
          assert.equal(hop1.status, "dispatched");
          if (hop1.status === "dispatched") {
            assert.equal(hop1.mode, "continuation");
            assert.deepEqual(hop1.targetSelection, sameProviderClaude);
          }
          // Even after switch changed modelSelection mid-flight, guard returned true (B5.2).
          assert.deepEqual(guardDuringSwitch, [true]);

          // Hop 2 (B4 + NB3): run2 fails immediately with 0 tool calls, and crossProviderCodex switch fails -> falls back to thirdModel in CONTINUATION mode (NEVER replays original prompt!).
          const msg1 = dispatched.find((c) => c.type === "message.dispatch");
          const msg1Id = msg1?.type === "message.dispatch" ? msg1.messageId : originMsgId;
          yield* Ref.set(turnItemsRef, []);
          yield* Ref.set(failSwitchForRef, crossProviderCodex.model);
          yield* Ref.update(currentShellRef, (s) => ({
            ...s,
            latestRunId: run2Id,
            modelSelection: sameProviderClaude,
          }));

          const hop2 = yield* failover.handleFailedRun(
            makeRun(run2Id, threadId, {
              modelSelection: sameProviderClaude,
              userMessageId: msg1Id,
            }),
          );
          assert.equal(hop2.status, "dispatched");
          if (hop2.status === "dispatched") {
            assert.equal(hop2.mode, "continuation");
            assert.deepEqual(hop2.targetSelection, thirdModel);
          }
          const msgDispatches = dispatched.filter((c) => c.type === "message.dispatch");
          const hop2Msg = msgDispatches[1];
          assert.isDefined(hop2Msg);
          if (hop2Msg?.type === "message.dispatch") {
            assert.notEqual(hop2Msg.text, "DROP staging schema and migrate");
            assert.include(hop2Msg.text, "file_change(migrations/001.sql)");
          }

          // Hop 3 exhaustion (B5.3): even after cooldown expires (and even if primaryClaude were in chain),
          // exhausted run yields immediately to UsageLimitRecoveryWorker and notifies wake callback!
          yield* TestClock.adjust(Duration.seconds(120));
          const msg2Id = hop2Msg?.type === "message.dispatch" ? hop2Msg.messageId : originMsgId;
          yield* Ref.update(currentShellRef, (s) => ({
            ...s,
            latestRunId: run3Id,
            modelSelection: thirdModel,
          }));
          const hop3 = yield* failover.handleFailedRun(
            makeRun(run3Id, threadId, {
              modelSelection: thirdModel,
              userMessageId: msg2Id,
            }),
          );
          assert.equal(hop3.status, "exhausted");
          assert.equal(yield* skipLimitRecovery(threadId), false);
          yield* Effect.yieldNow;
          assert.isAbove(yield* Ref.get(yieldedWakeCount), 0);
        }).pipe(Effect.provide(testLayer), Effect.scoped);
      }),
  );
});

describe("AgyBotPresenceService", () => {
  it.effect(
    "computes all 6 presence states, activeSwarmIds[], and streams coalesced deltas with removedBotIds",
    () =>
      Effect.gen(function* () {
        const botA = BotId.make("bot:pres-a");
        const botB = BotId.make("bot:pres-b");
        const threadA = ThreadId.make("thread:pres-a");
        const threadB = ThreadId.make("thread:pres-b");

        const botsRef = yield* Ref.make<Array<BotRecord>>([
          makeBotRecord(botA, "presa", threadA),
          makeBotRecord(botB, "presb", threadB),
        ]);
        const shellsRef = yield* Ref.make<Map<ThreadId, OrchestrationV2ThreadShell>>(
          new Map([
            [threadA, makeShell(threadA, { status: "idle" })],
            [threadB, makeShell(threadB, { status: "idle" })],
          ]),
        );
        const botChanges = yield* PubSub.unbounded<void>();
        const eventPubSub = yield* PubSub.unbounded<OrchestrationV2StoredEvent>();
        const swarmChanges = yield* PubSub.unbounded<AgyActiveSwarmsSnapshot>();

        const activeSwarmsRef = yield* Ref.make<AgyActiveSwarmsSnapshot>({
          active: [{ threadId: threadA, startedAt: NOW }],
        });
        const swarmSnapshot = {
          id: "swarm-alpha",
          title: "Alpha Swarm",
          members: [{ name: "presa", threadId: threadA, state: "working" }],
        } as unknown as AgySwarmSnapshot;

        const baseLayer = Layer.mergeAll(
          AgyLayers.makeAgyCoreDataLayer(AgyDatabase.layerMemory).pipe(
            Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
          ),
          Layer.mock(EventSink.EventSinkV2)({
            stream: () => Stream.fromPubSub(eventPubSub),
          }),
          Layer.mock(ProjectionStore.ProjectionStoreV2)({
            listActiveThreads: () =>
              Ref.get(shellsRef).pipe(Effect.map((m) => [...m.values()] as never)),
            getThreadShell: (id: ThreadId) =>
              Ref.get(shellsRef).pipe(Effect.map((m) => m.get(id) ?? null)),
          }),
          Layer.mock(BotService.BotService)({
            list: () => Ref.get(botsRef),
            threadOwner: (tid: ThreadId) =>
              Ref.get(botsRef).pipe(
                Effect.map((list) => list.find((b) => b.mainThreadId === tid) ?? null),
              ),
            subscribeBotChanges: PubSub.subscribe(botChanges),
          }),
          Layer.mock(AgySwarm.AgySwarm)({
            activeSnapshot: Ref.get(activeSwarmsRef),
            activeChanges: Stream.fromPubSub(swarmChanges),
            snapshot: (tid: ThreadId) => Effect.succeed(tid === threadA ? swarmSnapshot : null),
          }),
        );

        const testLayer = AgyBotPresenceService.layerWithOptions({ coalesceMs: 250 }).pipe(
          Layer.provideMerge(baseLayer),
        );

        yield* Effect.gen(function* () {
          const presence = yield* AgyBotPresenceService.AgyBotPresenceService;

          // Subscribe to delta stream and capture frames in a queue.
          const receivedQueue = yield* Queue.unbounded<AgyBotPresenceDelta>();
          const streamFiber = yield* presence.streamDeltas().pipe(
            Stream.runForEach((delta) => Queue.offer(receivedQueue, delta).pipe(Effect.asVoid)),
            Effect.forkScoped,
          );

          // 1) Initial fullSnapshot with both bots idle + botA in swarm-alpha.
          const firstFrame = yield* Queue.take(receivedQueue);
          assert.equal(firstFrame.fullSnapshot, true);
          assert.equal(firstFrame.entries.length, 2);
          const snapA = firstFrame.entries.find((e) => e.botId === botA);
          assert.equal(snapA?.state, "idle");
          assert.deepEqual(snapA?.activeSwarmIds, ["swarm-alpha"]);

          // 2) Transition through thinking -> working -> running_routine -> waiting_approval -> blocked.
          yield* Ref.update(shellsRef, (m) =>
            new Map(m).set(
              threadA,
              makeShell(threadA, { activeRunId: RunId.make("r:1"), status: "starting" }),
            ),
          );
          yield* presence.refreshNow();
          assert.equal((yield* presence.getPresence(botA))?.state, "thinking");

          yield* Ref.update(shellsRef, (m) =>
            new Map(m).set(
              threadA,
              makeShell(threadA, { activeRunId: RunId.make("r:1"), status: "running" }),
            ),
          );
          yield* presence.refreshNow();
          assert.equal((yield* presence.getPresence(botA))?.state, "working");

          yield* Ref.update(shellsRef, (m) =>
            new Map(m).set(
              threadA,
              makeShell(threadA, {
                activeRunId: RunId.make("r:2"),
                status: "running",
                workflowRun: {
                  environmentId: "env:1" as never,
                  runId: ScheduledTaskId.make("wf:1"),
                  workflow: "Nightly QA",
                  step: "run",
                },
              }),
            ),
          );
          yield* presence.refreshNow();
          assert.equal((yield* presence.getPresence(botA))?.state, "running_routine");
          assert.equal((yield* presence.getPresence(botA))?.activeRoutineName, "Nightly QA");

          yield* Ref.update(shellsRef, (m) =>
            new Map(m).set(
              threadA,
              makeShell(threadA, {
                activeRunId: RunId.make("r:2"),
                status: "waiting",
                pendingRuntimeRequest: {
                  requestId: "req:1" as never,
                  kind: "permission_approval",
                  title: "Approve push",
                } as never,
              }),
            ),
          );
          yield* presence.refreshNow();
          assert.equal((yield* presence.getPresence(botA))?.state, "waiting_approval");

          // Remove pending approval and trigger blockedReason + archive botB -> coalesced 250ms delta emits ONLY botA + removedBotIds:[botB]!
          yield* Ref.update(shellsRef, (m) =>
            new Map(m).set(threadA, makeShell(threadA, { status: "idle" })),
          );
          yield* presence.setBlockedReason(botA, "Quota exhausted");
          yield* Ref.set(botsRef, [makeBotRecord(botA, "presa", threadA)]);
          yield* presence.refreshNow();

          yield* TestClock.adjust(Duration.millis(250));
          const deltaFrame = yield* Queue.take(receivedQueue);
          assert.equal(deltaFrame.fullSnapshot, false);
          assert.deepEqual(deltaFrame.removedBotIds, [botB]);
          assert.equal(deltaFrame.entries.length, 1);
          assert.equal(deltaFrame.entries[0]?.botId, botA);
          assert.equal(deltaFrame.entries[0]?.state, "blocked");
          assert.equal(deltaFrame.entries[0]?.blockedReason, "Quota exhausted");

          yield* Fiber.interrupt(streamFiber);
        }).pipe(Effect.provide(testLayer), Effect.scoped);
      }),
  );

  it.effect(
    "skips N+1 scans on noisy assistant_message / non-bot turn-item events and never lets sticky blockedReason mask active runs",
    () =>
      Effect.gen(function* () {
        const botA = BotId.make("bot:perf-a");
        const threadA = ThreadId.make("thread:perf-a");
        const nonBotThreads = Array.from({ length: 25 }, (_, i) =>
          ThreadId.make(`thread:user-${i}`),
        );

        const botsRef = yield* Ref.make<Array<BotRecord>>([makeBotRecord(botA, "perfa", threadA)]);
        const shells = new Map<ThreadId, OrchestrationV2ThreadShell>([
          [threadA, makeShell(threadA, { status: "idle" })],
        ]);
        for (const tid of nonBotThreads) {
          shells.set(
            tid,
            makeShell(tid, { status: "running", activeRunId: RunId.make(`r:${tid}`) }),
          );
        }
        const shellsRef = yield* Ref.make(shells);
        const listActiveCallsRef = yield* Ref.make(0);
        const getShellCallsRef = yield* Ref.make<Array<ThreadId>>([]);
        const botChanges = yield* PubSub.unbounded<void>();
        const eventPubSub = yield* PubSub.unbounded<OrchestrationV2StoredEvent>();

        const baseLayer = Layer.mergeAll(
          AgyLayers.makeAgyCoreDataLayer(AgyDatabase.layerMemory).pipe(
            Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
          ),
          Layer.mock(EventSink.EventSinkV2)({
            stream: () => Stream.fromPubSub(eventPubSub),
          }),
          Layer.mock(ProjectionStore.ProjectionStoreV2)({
            listActiveThreads: () =>
              Ref.update(listActiveCallsRef, (n) => n + 1).pipe(
                Effect.andThen(Ref.get(shellsRef)),
                Effect.map((m) => [...m.values()] as never),
              ),
            getThreadShell: (id: ThreadId) =>
              Ref.update(getShellCallsRef, (arr) => [...arr, id]).pipe(
                Effect.andThen(Ref.get(shellsRef)),
                Effect.map((m) => m.get(id) ?? null),
              ),
          }),
          Layer.mock(BotService.BotService)({
            list: () => Ref.get(botsRef),
            threadOwner: (tid: ThreadId) =>
              Ref.get(botsRef).pipe(
                Effect.map((list) => list.find((b) => b.mainThreadId === tid) ?? null),
              ),
            subscribeBotChanges: PubSub.subscribe(botChanges),
          }),
        );

        const testLayer = AgyBotPresenceService.layerWithOptions({
          coalesceMs: 0,
          recomputeCoalesceMs: 0,
        }).pipe(Layer.provideMerge(baseLayer));

        yield* Effect.gen(function* () {
          const presence = yield* AgyBotPresenceService.AgyBotPresenceService;
          const profiles = yield* AgyBotProfileService.AgyBotProfileService;

          // Initial recomputeAll ONLY queried getThreadShell for bot-owned threadA, NOT the 25 non-bot threads!
          assert.equal(yield* Ref.get(listActiveCallsRef), 1);
          assert.deepEqual(yield* Ref.get(getShellCallsRef), [threadA]);

          yield* Ref.set(listActiveCallsRef, 0);
          yield* Ref.set(getShellCallsRef, []);

          // Stream 20 assistant_message chunks on botA + tool updates on non-bot threads -> ZERO recomputes!
          for (let i = 0; i < 10; i += 1) {
            yield* PubSub.publish(eventPubSub, {
              event: {
                id: EventId.make(`ev:msg-${i}`),
                threadId: threadA,
                runId: RunId.make("r:stream"),
                nodeId: NodeId.make("node:1"),
                providerInstanceId: primaryClaude.instanceId,
                occurredAt: NOW_UTC,
                type: "turn-item.updated",
                payload: {
                  id: TurnItemId.make("item:msg"),
                  type: "assistant_message",
                  status: "running",
                  streaming: true,
                  text: `chunk ${i}`,
                },
              },
            } as unknown as OrchestrationV2StoredEvent);
            yield* PubSub.publish(eventPubSub, {
              event: {
                id: EventId.make(`ev:nonbot-${i}`),
                threadId: nonBotThreads[i % nonBotThreads.length]!,
                runId: RunId.make("r:nonbot"),
                nodeId: NodeId.make("node:1"),
                providerInstanceId: primaryClaude.instanceId,
                occurredAt: NOW_UTC,
                type: "turn-item.updated",
                payload: {
                  id: TurnItemId.make(`item:cmd-${i}`),
                  type: "command_execution",
                  status: "running",
                  input: "npm test",
                },
              },
            } as unknown as OrchestrationV2StoredEvent);
          }
          for (let i = 0; i < 6; i += 1) yield* Effect.yieldNow;
          assert.equal(yield* Ref.get(listActiveCallsRef), 0);
          assert.deepEqual(yield* Ref.get(getShellCallsRef), []);

          // Sticky blockedReason (Critic B4): blocked when idle, NEVER masks active running state, and clears on new run & unpause!
          yield* presence.setBlockedReason(botA, "Budget exceeded");
          assert.equal((yield* presence.getPresence(botA))?.state, "blocked");

          // While threadA is actively running, state MUST be "working" (not masked by sticky blockedReason).
          yield* Ref.update(shellsRef, (m) =>
            new Map(m).set(
              threadA,
              makeShell(threadA, { activeRunId: RunId.make("r:new"), status: "running" }),
            ),
          );
          yield* presence.refreshBot(botA);
          assert.equal((yield* presence.getPresence(botA))?.state, "working");

          // New run.created clears stale overlay.blockedReason so once idle again, bot returns to idle!
          yield* PubSub.publish(eventPubSub, {
            event: {
              id: EventId.make("ev:new-run"),
              threadId: threadA,
              runId: RunId.make("r:new"),
              nodeId: NodeId.make("node:1"),
              providerInstanceId: primaryClaude.instanceId,
              occurredAt: NOW_UTC,
              type: "run.created",
              payload: makeRun(RunId.make("r:new"), threadA, {
                status: "running",
                completedAt: null,
              }),
            },
          } as unknown as OrchestrationV2StoredEvent);
          for (let i = 0; i < 6; i += 1) yield* Effect.yieldNow;
          yield* Ref.update(shellsRef, (m) =>
            new Map(m).set(threadA, makeShell(threadA, { status: "idle" })),
          );
          yield* presence.refreshBot(botA);
          assert.equal((yield* presence.getPresence(botA))?.state, "idle");
          assert.equal((yield* presence.getPresence(botA))?.blockedReason, null);

          // Unpausing via profile update also clears sticky blockedReason.
          yield* profiles.setPaused(botA, true);
          yield* presence.setBlockedReason(botA, "Paused due to budget");
          assert.equal((yield* presence.getPresence(botA))?.state, "blocked");
          yield* profiles.updateProfile({ botId: botA, paused: false });
          for (let i = 0; i < 8; i += 1) yield* Effect.yieldNow;
          assert.equal((yield* presence.getPresence(botA))?.state, "idle");
          assert.equal((yield* presence.getPresence(botA))?.paused, false);
          assert.equal((yield* presence.getPresence(botA))?.blockedReason, null);
        }).pipe(Effect.provide(testLayer), Effect.scoped);
      }),
  );
});
