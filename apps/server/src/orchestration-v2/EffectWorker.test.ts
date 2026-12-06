import { assert, it } from "@effect/vitest";
import {
  CheckpointId,
  CheckpointScopeId,
  CommandId,
  MessageId,
  NodeId,
  ProjectId,
  ProviderInstanceId,
  ProviderSessionId,
  ProviderThreadId,
  ProviderTurnId,
  RunAttemptId,
  RunId,
  RuntimeRequestId,
  ThreadId,
  VcsProcessExitError,
  type OrchestrationV2Run,
  type OrchestrationV2ThreadProjection,
} from "@t3tools/contracts";
import * as Cause from "effect/Cause";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Ref from "effect/Ref";
import * as SqlError from "effect/sql/SqlError";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";

import * as CheckpointRollbackService from "./CheckpointRollbackService.ts";
import * as CheckpointService from "./CheckpointService.ts";
import * as EffectOutbox from "./EffectOutbox.ts";
import * as EffectWorker from "./EffectWorker.ts";
import * as ProjectionMaintenance from "./ProjectionMaintenance.ts";
import * as ProjectionStore from "./ProjectionStore.ts";
import * as RunFinalizationService from "./RunFinalizationService.ts";
import * as ProviderSessionManager from "./ProviderSessionManager.ts";
import * as ProviderTurnControlService from "./ProviderTurnControlService.ts";
import * as ProviderTurnStartService from "./ProviderTurnStartService.ts";
import * as RuntimeRequestService from "./RuntimeRequestService.ts";
import * as ThreadTitleRegenerationService from "./ThreadTitleRegenerationService.ts";
import * as ThreadManagementService from "./ThreadManagementService.ts";
import * as ServerSettings from "../serverSettings.ts";

const threadId = ThreadId.make("thread:effect-worker-restart");
const oldSessionId = ProviderSessionId.make("provider-session:effect-worker-restart:old");
const providerThreadId = ProviderThreadId.make("provider-thread:effect-worker-restart");
const providerTurnId = ProviderTurnId.make("provider-turn:effect-worker-restart");
const attemptId = RunAttemptId.make("run-attempt:effect-worker-restart");
const runId = RunId.make("run:effect-worker-restart");

function restartEffect(
  now: DateTime.Utc,
  sessionTransition: NonNullable<
    Extract<
      EffectOutbox.OrchestrationEffectV2["request"],
      { readonly type: "provider-turn.restart" }
    >["sessionTransition"]
  >,
): EffectOutbox.OrchestrationEffectV2 {
  const timestamp = DateTime.formatIso(now);
  return {
    id: `effect:restart:${sessionTransition.type}`,
    commandId: CommandId.make(`command:restart:${sessionTransition.type}`),
    threadId,
    request: {
      type: "provider-turn.restart",
      providerSessionId: oldSessionId,
      providerThreadId,
      providerTurnId,
      interruptedAttemptId: attemptId,
      runId,
      sessionTransition,
    },
    status: "running",
    attemptCount: 1,
    availableAt: timestamp,
    leaseOwner: "test-worker",
    createdAt: timestamp,
    updatedAt: timestamp,
    completedAt: null,
    lastError: null,
  };
}

function layerExecutorFor(input: {
  readonly events: Ref.Ref<ReadonlyArray<string>>;
  readonly failFirstStart?: Ref.Ref<boolean>;
  readonly threads?: Partial<ThreadManagementService.ThreadManagementService["Service"]>;
  readonly projectionStore?: Partial<ProjectionStore.ProjectionStoreV2["Service"]>;
  readonly continueAfterRestart?: boolean;
  readonly interrupt?: ProviderTurnControlService.ProviderTurnControlServiceV2Shape["interrupt"];
  readonly steer?: ProviderTurnControlService.ProviderTurnControlServiceV2Shape["steer"];
  readonly interruptAndAwaitTerminal?: ProviderTurnControlService.ProviderTurnControlServiceV2Shape["interruptAndAwaitTerminal"];
  readonly detach?: ProviderSessionManager.ProviderSessionManagerV2["Service"]["detach"];
  readonly start?: ProviderTurnStartService.ProviderTurnStartServiceV2Shape["start"];
  readonly failStartingRun?: ProviderTurnStartService.ProviderTurnStartServiceV2Shape["failStartingRun"];
  readonly rollback?: CheckpointRollbackService.CheckpointRollbackServiceV2Shape["execute"];
  readonly respond?: RuntimeRequestService.RuntimeRequestServiceV2["Service"]["respond"];
}) {
  const record = (event: string) => Ref.update(input.events, (events) => [...events, event]);
  const layerDependencies = Layer.mergeAll(
    Layer.succeed(
      ProviderTurnControlService.ProviderTurnControlServiceV2,
      ProviderTurnControlService.ProviderTurnControlServiceV2.of({
        interrupt: input.interrupt ?? (() => Effect.void),
        steer: input.steer ?? (() => Effect.void),
        applyModelSelection: () => Effect.void,
        applyThreadTitle: () => Effect.void,
        interruptAndAwaitTerminal:
          input.interruptAndAwaitTerminal ??
          ((request) =>
            record(
              request.replacementProviderSessionId === undefined
                ? "interrupt"
                : `interrupt:${request.replacementProviderSessionId}`,
            )),
      }),
    ),
    Layer.succeed(
      ProviderSessionManager.ProviderSessionManagerV2,
      ProviderSessionManager.ProviderSessionManagerV2.of({
        shutdown: Effect.void,
        checkCompatible: () => Effect.void,
        open: () => Effect.die("unused open"),
        get: () => Effect.succeedNone,
        isLive: () => Effect.succeed(false),
        close: () => Effect.void,
        closeInstance: () => Effect.void,
        release: () => record("release"),
        detach: input.detach ?? (() => record("detach")),
        otherWorkingThreads: () => Effect.succeed([]),
        releaseUnlessBusy: () => Effect.succeed(true),
        forgetLoadedProviderThread: () => Effect.void,
        subscribePromptSuggestion: () => Stream.empty,
      }),
    ),
    Layer.succeed(
      ProviderTurnStartService.ProviderTurnStartServiceV2,
      ProviderTurnStartService.ProviderTurnStartServiceV2.of({
        failStartingRun: input.failStartingRun ?? (() => Effect.void),
        start:
          input.start ??
          (() =>
            Effect.gen(function* () {
              yield* record("start");
              if (
                input.failFirstStart !== undefined &&
                (yield* Ref.getAndSet(input.failFirstStart, false))
              ) {
                return yield* new ProviderTurnStartService.ProviderTurnStartError({
                  runId,
                  cause: "simulated first start failure",
                });
              }
            })),
      }),
    ),
    Layer.succeed(
      RunFinalizationService.RunFinalizationService,
      RunFinalizationService.RunFinalizationService.of({ finalize: () => Effect.void }),
    ),
    Layer.succeed(
      CheckpointRollbackService.CheckpointRollbackServiceV2,
      CheckpointRollbackService.CheckpointRollbackServiceV2.of({
        execute: input.rollback ?? (() => Effect.void),
      }),
    ),
    Layer.succeed(
      RuntimeRequestService.RuntimeRequestServiceV2,
      RuntimeRequestService.RuntimeRequestServiceV2.of({
        respond: input.respond ?? (() => Effect.void),
      }),
    ),
    Layer.succeed(
      ThreadTitleRegenerationService.ThreadTitleRegenerationService,
      ThreadTitleRegenerationService.ThreadTitleRegenerationService.of({
        execute: () => Effect.void,
      }),
    ),
  );
  return EffectWorker.layerExecutor.pipe(
    Layer.provide(
      Layer.mergeAll(
        layerDependencies,
        Layer.mock(ThreadManagementService.ThreadManagementService)(input.threads ?? {}),
        Layer.mock(ProjectionStore.ProjectionStoreV2)(input.projectionStore ?? {}),
        Layer.mock(ProjectionMaintenance.ProjectionMaintenanceV2)({}),
        ServerSettings.layerTest(
          input.continueAfterRestart === true ? { continueThreadsAfterServerUpdate: true } : {},
        ),
      ),
    ),
  );
}

it.effect.each([
  {
    name: "settles a stopped run when its adapter has already lost the native turn",
    unresponsive: false,
    dispatched: ["thread.background-work.settle"],
  },
  {
    name: "leaves the run running and flags the Stop when the provider never confirms it",
    unresponsive: true,
    dispatched: ["thread.interrupt.unresponsive"],
  },
])("$name", ({ unresponsive, dispatched }) =>
  Effect.gen(function* () {
    const now = yield* DateTime.now;
    const events = yield* Ref.make<ReadonlyArray<string>>([]);
    const layer = layerExecutorFor({
      events,
      interrupt: () =>
        new ProviderTurnControlService.ProviderTurnControlError({
          threadId,
          operation: "interrupt",
          providerTurnId,
          ...(unresponsive ? { unresponsive } : {}),
          cause: unresponsive ? "Timed out." : "Provider turn is not active.",
        }),
      threads: {
        dispatch: (command) =>
          Ref.update(events, (current) => [...current, command.type]).pipe(
            Effect.as({ sequence: 1, storedEvents: [] }),
          ),
      },
    });
    yield* Effect.gen(function* () {
      const executor = yield* EffectWorker.OrchestrationEffectExecutorV2;
      yield* executor.execute({
        ...restartEffect(now, { type: "detach" }),
        request: {
          type: "provider-turn.interrupt",
          providerSessionId: oldSessionId,
          providerThreadId,
          providerTurnId,
        },
      });
    }).pipe(Effect.provide(layer));
    assert.deepEqual(yield* Ref.get(events), dispatched);
  }),
);

const lockedIndexMessage =
  "Git's index is locked. Wait for other Git operations to finish, then try again.";
const rollbackCheckpointId = CheckpointId.make("checkpoint:effect-worker-rollback");
const rollbackScopeId = CheckpointScopeId.make("checkpoint-scope:effect-worker-rollback");
const restoreFailure = (detail: string) =>
  new CheckpointRollbackService.CheckpointRollbackExecutionError({
    reason: "unexpected-failure",
    threadId,
    providerThreadId,
    checkpointId: rollbackCheckpointId,
    cause: new CheckpointService.CheckpointRestoreError({
      scopeId: rollbackScopeId,
      checkpointId: rollbackCheckpointId,
      cause: new VcsProcessExitError({
        operation: "GitVcsDriverCore.restoreCheckpoint",
        command: "git",
        cwd: "/private/repo",
        exitCode: 128,
        detail,
        failureKind: "command-failed",
      }),
    }),
  });

it.effect.each([
  {
    name: "a held Git index lock",
    failure: restoreFailure(lockedIndexMessage),
    message: lockedIndexMessage,
  },
])("reports a rollback blocked by $name only after the last attempt", ({ failure, message }) =>
  Effect.gen(function* () {
    const now = yield* DateTime.now;
    const failures = yield* Ref.make<ReadonlyArray<string>>([]);
    const layer = layerExecutorFor({
      events: yield* Ref.make<ReadonlyArray<string>>([]),
      rollback: () => Effect.fail(failure),
      threads: {
        dispatch: (command) =>
          Ref.update(failures, (current) =>
            command.type === "checkpoint.rollback.fail" ? [...current, command.message] : current,
          ).pipe(Effect.as({ sequence: 1, storedEvents: [] })),
      },
    });
    yield* Effect.gen(function* () {
      const executor = yield* EffectWorker.OrchestrationEffectExecutorV2;
      const rollback: EffectOutbox.OrchestrationEffectV2 = {
        ...restartEffect(now, { type: "detach" }),
        request: {
          type: "provider-thread.rollback",
          providerThreadId,
          checkpointId: rollbackCheckpointId,
          scopeId: rollbackScopeId,
          restoreFiles: true,
        },
      };
      yield* Effect.flip(executor.execute(rollback, { willRetry: true }));
      assert.deepEqual(yield* Ref.get(failures), []);
      yield* Effect.flip(executor.execute(rollback, { willRetry: false }));
    }).pipe(Effect.provide(layer));
    assert.deepEqual(yield* Ref.get(failures), [message]);
  }),
);

it.effect("keeps requeueing a failed claim while the database is locked", () =>
  Effect.gen(function* () {
    const now = DateTime.formatIso(yield* DateTime.now);
    const effectId = "effect:worker-requeue-lock-timeout";
    const workerId = "worker-requeue-lock-timeout";
    const claimedEffect: EffectOutbox.OrchestrationEffectV2 = {
      id: effectId,
      commandId: CommandId.make("command:worker-requeue-lock-timeout"),
      threadId,
      request: { type: "provider-runtime.continue", sourceRunId: runId },
      status: "running",
      attemptCount: 1,
      availableAt: now,
      leaseOwner: workerId,
      createdAt: now,
      updatedAt: now,
      completedAt: null,
      lastError: null,
    };
    const lockedWrites = yield* Ref.make(3);
    const requeued = yield* Ref.make(false);
    const firstLockTimeout = yield* Deferred.make<void>();
    const layerOutbox = Layer.mock(EffectOutbox.EffectOutboxV2)({
      claimNext: () => Effect.succeedSome(claimedEffect),
      get: () => Effect.succeedSome(claimedEffect),
      awaitCancellation: () => Effect.never,
      clearCancellation: () => Effect.void,
      retry: () =>
        Effect.gen(function* () {
          if ((yield* Ref.getAndUpdate(lockedWrites, (count) => count - 1)) > 0) {
            yield* Deferred.succeed(firstLockTimeout, undefined);
            return yield* new EffectOutbox.EffectOutboxError({
              operation: "retry",
              effectId,
              cause: new SqlError.SqlError({
                reason: new SqlError.LockTimeoutError({ cause: null }),
              }),
            });
          }
          yield* Ref.set(requeued, true);
          return true;
        }),
    });
    const layerExecutor = Layer.succeed(
      EffectWorker.OrchestrationEffectExecutorV2,
      EffectWorker.OrchestrationEffectExecutorV2.of({
        execute: () =>
          Effect.fail(
            new EffectWorker.OrchestrationEffectExecutionError({
              effectId,
              effectType: "provider-runtime.continue",
              cause: "simulated database is locked",
            }),
          ),
      }),
    );
    const layerWorker = EffectWorker.layerWithOptions({ workerId }).pipe(
      Layer.provide(Layer.merge(layerOutbox, layerExecutor)),
    );

    const workerFiber = yield* EffectWorker.OrchestrationEffectWorkerV2.pipe(
      Effect.flatMap((worker) => worker.runOnce()),
      Effect.provide(layerWorker),
      Effect.forkChild,
    );
    yield* Deferred.await(firstLockTimeout);
    yield* TestClock.adjust(Duration.millis(99));
    assert.isFalse(yield* Ref.get(requeued));
    yield* TestClock.adjust(Duration.seconds(1));
    yield* Effect.exit(Fiber.join(workerFiber));

    assert.isTrue(yield* Ref.get(requeued));
  }),
);

it.effect("arms cancellation before the durable pre-execution check", () =>
  Effect.gen(function* () {
    const now = DateTime.formatIso(yield* DateTime.now);
    const effectId = "effect:worker-cancellation-registration-race";
    const workerId = "worker-cancellation-registration-race";
    const claimedEffect: EffectOutbox.OrchestrationEffectV2 = {
      id: effectId,
      commandId: CommandId.make("command:worker-cancellation-registration-race"),
      threadId: ThreadId.make("thread:worker-cancellation-registration-race"),
      request: { type: "terminal.cleanup" },
      status: "running",
      attemptCount: 1,
      availableAt: now,
      leaseOwner: workerId,
      createdAt: now,
      updatedAt: now,
      completedAt: null,
      lastError: null,
    };
    const signal = yield* Deferred.make<void>();
    let cancellationArmed = false;
    const executionCount = yield* Ref.make(0);
    const settlementCount = yield* Ref.make(0);
    const layerOutbox = Layer.mock(EffectOutbox.EffectOutboxV2)({
      claimNext: () => Effect.succeedSome(claimedEffect),
      awaitCancellation: () => {
        cancellationArmed = true;
        return Deferred.await(signal);
      },
      get: () =>
        Effect.gen(function* () {
          if (cancellationArmed) {
            yield* Deferred.succeed(signal, undefined);
          }
          return Option.some(claimedEffect);
        }),
      clearCancellation: () => Effect.void,
      succeed: () => Ref.update(settlementCount, (count) => count + 1).pipe(Effect.as(true)),
    });
    const layerExecutor = Layer.succeed(
      EffectWorker.OrchestrationEffectExecutorV2,
      EffectWorker.OrchestrationEffectExecutorV2.of({
        execute: () =>
          Effect.yieldNow.pipe(Effect.andThen(Ref.update(executionCount, (count) => count + 1))),
      }),
    );
    const layerWorker = EffectWorker.layerWithOptions({ workerId }).pipe(
      Layer.provide(Layer.merge(layerOutbox, layerExecutor)),
    );

    const exit = yield* EffectWorker.OrchestrationEffectWorkerV2.pipe(
      Effect.flatMap((worker) => worker.runOnce()),
      Effect.provide(layerWorker),
      Effect.exit,
    );

    if (Exit.isFailure(exit)) {
      assert.fail(Cause.pretty(exit.cause));
    }
    assert.equal(yield* Ref.get(executionCount), 0);
    assert.equal(yield* Ref.get(settlementCount), 0);
  }),
);

it.effect("terminalizes a process-bound claim when success settlement fails", () =>
  Effect.gen(function* () {
    const now = DateTime.formatIso(yield* DateTime.now);
    const effectId = "effect:worker-process-bound-settlement-failure";
    const workerId = "worker-process-bound-settlement-failure";
    const claimedEffect: EffectOutbox.OrchestrationEffectV2 = {
      id: effectId,
      commandId: CommandId.make("command:worker-process-bound-settlement-failure"),
      threadId: ThreadId.make("thread:worker-process-bound-settlement-failure"),
      request: {
        type: "provider-turn.start",
        runId: RunId.make("run:worker-process-bound-settlement-failure"),
      },
      status: "running",
      attemptCount: 1,
      availableAt: now,
      leaseOwner: workerId,
      createdAt: now,
      updatedAt: now,
      completedAt: null,
      lastError: null,
    };
    const retries = yield* Ref.make(0);
    const terminalErrors = yield* Ref.make<ReadonlyArray<string>>([]);
    const executionCount = yield* Ref.make(0);
    const layerOutbox = Layer.mock(EffectOutbox.EffectOutboxV2)({
      claimNext: () => Effect.succeedSome(claimedEffect),
      get: () => Effect.succeedSome(claimedEffect),
      awaitCancellation: () => Effect.never,
      clearCancellation: () => Effect.void,
      succeed: () =>
        Effect.fail(
          new EffectOutbox.EffectOutboxError({
            operation: "succeed",
            effectId,
            cause: "simulated success settlement failure",
          }),
        ),
      retry: () => Ref.update(retries, (count) => count + 1).pipe(Effect.as(true)),
      fail: ({ error }) =>
        Ref.update(terminalErrors, (existing) => [...existing, error]).pipe(Effect.as(true)),
    });
    const layerExecutor = Layer.succeed(
      EffectWorker.OrchestrationEffectExecutorV2,
      EffectWorker.OrchestrationEffectExecutorV2.of({
        execute: () => Ref.update(executionCount, (count) => count + 1),
      }),
    );
    const layerWorker = EffectWorker.layerWithOptions({ workerId }).pipe(
      Layer.provide(Layer.merge(layerOutbox, layerExecutor)),
    );

    const exit = yield* EffectWorker.OrchestrationEffectWorkerV2.pipe(
      Effect.flatMap((worker) => worker.runOnce()),
      Effect.provide(layerWorker),
      Effect.exit,
    );

    assert.isTrue(Exit.isFailure(exit));
    assert.equal(yield* Ref.get(executionCount), 1);
    assert.equal(yield* Ref.get(retries), 0);
    const terminalError = (yield* Ref.get(terminalErrors))[0];
    assert.isDefined(terminalError);
    assert.include(terminalError, "after execution started");
    assert.include(terminalError, "simulated success settlement failure");
  }),
);

it.effect("settles a delegated child once its restart continuation fails for good", () =>
  Effect.gen(function* () {
    const timestamp = DateTime.formatIso(yield* DateTime.now);
    const events = yield* Ref.make<ReadonlyArray<string>>([]);
    const recovered = yield* Ref.make<ReadonlyArray<ThreadId>>([]);
    const layer = layerExecutorFor({
      events,
      continueAfterRestart: true,
      threads: {
        getThreadRecords: () => Effect.fail(new Error("provider instance removed") as never),
        recoverDelegatedTask: (childThreadId) =>
          Ref.update(recovered, (ids) => [...ids, childThreadId]),
      },
    });
    const effect: EffectOutbox.OrchestrationEffectV2 = {
      id: `effect:restart-continuation:${runId}`,
      commandId: CommandId.make("command:restart-continuation-failure"),
      threadId,
      request: { type: "provider-runtime.continue", sourceRunId: runId },
      status: "running",
      attemptCount: 1,
      availableAt: timestamp,
      leaseOwner: "test-worker",
      createdAt: timestamp,
      updatedAt: timestamp,
      completedAt: null,
      lastError: null,
    };
    yield* Effect.gen(function* () {
      const executor = yield* EffectWorker.OrchestrationEffectExecutorV2;
      assert.isTrue(
        Exit.isFailure(yield* Effect.exit(executor.execute(effect, { willRetry: true }))),
      );
      assert.deepEqual(yield* Ref.get(recovered), []);
      assert.isTrue(
        Exit.isFailure(yield* Effect.exit(executor.execute(effect, { willRetry: false }))),
      );
      assert.deepEqual(yield* Ref.get(recovered), [threadId]);
    }).pipe(Effect.provide(layer));
  }),
);

it.effect.each(["confirmed", "unconfirmed", "failed"] as const)(
  "a native subagent stop only repairs %s provider evidence",
  (outcome) =>
    Effect.gen(function* () {
      const now = yield* DateTime.now;
      const events = yield* Ref.make<ReadonlyArray<string>>([]);
      const layer = layerExecutorFor({
        events,
        interrupt: (input) => {
          assert.equal(input.subagent?.nativeTaskId, "native-task");
          return Ref.update(events, (current) => [...current, "stop-child"]).pipe(
            Effect.andThen(
              outcome === "failed"
                ? new ProviderTurnControlService.ProviderTurnControlError({
                    threadId,
                    providerTurnId,
                    operation: "interrupt",
                    cause: "SDK stop failed",
                  })
                : Effect.succeed(
                    outcome === "confirmed"
                      ? {
                          status: "cancelled" as const,
                          completedAt: now,
                          result: "Stopped by Claude",
                        }
                      : undefined,
                  ),
            ),
          );
        },
        threads: {
          dispatch: (command) => {
            assert.equal(command.type, "thread.background-work.settle");
            if (command.type === "thread.background-work.settle") {
              assert.equal(command.subagent?.id, "subagent");
              assert.deepEqual(command.subagent?.outcome, {
                status: "cancelled",
                completedAt: now,
                result: "Stopped by Claude",
              });
            }
            return Ref.update(events, (current) => [...current, "settle-child"]).pipe(
              Effect.as({ sequence: 1, storedEvents: [] }),
            );
          },
        },
      });
      const execution = yield* Effect.gen(function* () {
        const executor = yield* EffectWorker.OrchestrationEffectExecutorV2;
        yield* executor.execute({
          ...restartEffect(now, { type: "detach" }),
          request: {
            type: "provider-turn.interrupt",
            providerSessionId: oldSessionId,
            providerThreadId,
            providerTurnId,
            subagent: { id: NodeId.make("subagent"), nativeTaskId: "native-task" },
          },
        });
      }).pipe(Effect.provide(layer), Effect.exit);
      assert.equal(Exit.isFailure(execution), outcome === "failed");
      assert.deepEqual(
        yield* Ref.get(events),
        outcome === "confirmed" ? ["stop-child", "settle-child"] : ["stop-child"],
      );
    }),
);

it.effect.each([3, 4])(
  "enforces process-loss count %s after 22 minutes through the executor",
  (processLossCount) =>
    Effect.gen(function* () {
      const now = yield* DateTime.now;
      const instanceId = ProviderInstanceId.make("codex");
      const events = yield* Ref.make<ReadonlyArray<string>>([]);
      const layer = layerExecutorFor({
        events,
        continueAfterRestart: true,
        threads: {
          getThreadRecords: () =>
            Effect.succeed({
              thread: {
                id: threadId,
                projectId: ProjectId.make("project:executor-recovery"),
                providerInstanceId: instanceId,
                archivedAt: null,
                deletedAt: null,
                lineage: { parentThreadId: null, relationshipToParent: null },
              },
              runs: [
                {
                  id: runId,
                  providerInstanceId: instanceId,
                  status: "cancelled",
                  requestedAt: DateTime.subtract(now, { minutes: 22 }),
                  completedAt: now,
                  ordinal: 1,
                },
              ],
              messages: [],
              providerTurns: [],
              runtimeRequests: [],
              turnItems: [],
              attempts: [],
            } as unknown as OrchestrationV2ThreadProjection),
          dispatch: () =>
            Ref.update(events, (entries) => [...entries, "dispatch"]).pipe(Effect.as({} as never)),
          recoverDelegatedTask: () =>
            Ref.update(events, (entries) => [...entries, "recover-child"]),
        },
      });
      yield* Effect.gen(function* () {
        const executor = yield* EffectWorker.OrchestrationEffectExecutorV2;
        yield* executor.execute({
          ...restartEffect(now, { type: "detach" }),
          request: { type: "provider-runtime.continue", sourceRunId: runId, processLossCount },
        });
      }).pipe(Effect.provide(layer));
      assert.deepEqual(
        yield* Ref.get(events),
        processLossCount > 3 ? ["recover-child"] : ["dispatch", "recover-child"],
      );
    }),
);

it.effect(
  "terminalizes a timed-out provider-turn.steer without retrying so duplicate prompts are not injected",
  () =>
    Effect.gen(function* () {
      const now = DateTime.formatIso(yield* DateTime.now);
      const effectId = "effect:worker-hung-steer-timeout";
      const workerId = "worker-hung-steer-timeout";
      const claimedEffect: EffectOutbox.OrchestrationEffectV2 = {
        id: effectId,
        commandId: CommandId.make("command:worker-hung-steer-timeout"),
        threadId,
        request: {
          type: "provider-turn.steer",
          providerSessionId: oldSessionId,
          providerThreadId,
          providerTurnId,
          messageId: MessageId.make("message:steer-timeout"),
        },
        status: "running",
        attemptCount: 1,
        availableAt: now,
        leaseOwner: workerId,
        createdAt: now,
        updatedAt: now,
        completedAt: null,
        lastError: null,
      };
      const retries = yield* Ref.make(0);
      const failedError = yield* Ref.make<string | null>(null);
      const layerOutbox = Layer.mock(EffectOutbox.EffectOutboxV2)({
        claimNext: () => Effect.succeedSome(claimedEffect),
        get: () => Effect.succeedSome(claimedEffect),
        awaitCancellation: () => Effect.never,
        clearCancellation: () => Effect.void,
        retry: () => Ref.update(retries, (count) => count + 1).pipe(Effect.as(true)),
        fail: (input) => Ref.set(failedError, input.error).pipe(Effect.as(true)),
      });
      const layerExecutor = Layer.succeed(
        EffectWorker.OrchestrationEffectExecutorV2,
        EffectWorker.OrchestrationEffectExecutorV2.of({
          execute: () => Effect.never,
        }),
      );
      const layerWorker = EffectWorker.layerWithOptions({ workerId, maxAttempts: 5 }).pipe(
        Layer.provide(Layer.merge(layerOutbox, layerExecutor)),
      );

      const workerFiber = yield* EffectWorker.OrchestrationEffectWorkerV2.pipe(
        Effect.flatMap((worker) => worker.runOnce()),
        Effect.provide(layerWorker),
        Effect.forkChild,
      );
      yield* TestClock.adjust(Duration.seconds(119));
      assert.isNull(yield* Ref.get(failedError));
      yield* TestClock.adjust(Duration.seconds(1));
      assert.isTrue(yield* Fiber.join(workerFiber));
      assert.equal(yield* Ref.get(retries), 0);
      const error = yield* Ref.get(failedError);
      assert.isNotNull(error);
      assert.include(error!, "Timed out after 2m");
    }),
);

it.effect("runs final-attempt settlement handlers when effects time out through the worker", () =>
  Effect.gen(function* () {
    const now = yield* DateTime.now;
    const timestamp = DateTime.formatIso(now);
    const workerId = "worker-final-timeout-settlement";
    const rootNodeId = NodeId.make("node:final-timeout-settlement");
    const startingRun = {
      id: runId,
      threadId,
      status: "starting",
      activeAttemptId: attemptId,
      rootNodeId,
    } as unknown as OrchestrationV2Run;

    const runFinalAttempt = <E>(
      claimedEffect: EffectOutbox.OrchestrationEffectV2,
      executorLayer: Layer.Layer<EffectWorker.OrchestrationEffectExecutorV2, E>,
      advanceBy: Duration.Duration,
    ) =>
      Effect.gen(function* () {
        const outcome = yield* Ref.make<"pending" | "succeeded" | "failed" | "retried">("pending");
        const layerOutbox = Layer.mock(EffectOutbox.EffectOutboxV2)({
          claimNext: () => Effect.succeedSome(claimedEffect),
          get: () => Effect.succeedSome(claimedEffect),
          awaitCancellation: () => Effect.never,
          clearCancellation: () => Effect.void,
          succeed: () => Ref.set(outcome, "succeeded").pipe(Effect.as(true)),
          fail: () => Ref.set(outcome, "failed").pipe(Effect.as(true)),
          retry: () => Ref.set(outcome, "retried").pipe(Effect.as(true)),
        });
        const layerWorker = EffectWorker.layerWithOptions({ workerId, maxAttempts: 5 }).pipe(
          Layer.provide(Layer.merge(layerOutbox, executorLayer)),
        );
        const fiber = yield* EffectWorker.OrchestrationEffectWorkerV2.pipe(
          Effect.flatMap((worker) => worker.runOnce()),
          Effect.provide(layerWorker),
          Effect.forkChild,
        );
        yield* TestClock.adjust(advanceBy);
        assert.isTrue(yield* Fiber.join(fiber));
        return yield* Ref.get(outcome);
      });

    // 1. provider-turn.start final-attempt timeout (even without captured attemptId/rootNodeId) settles starting run.
    const startSettled = yield* Ref.make<ReadonlyArray<string>>([]);
    const startOutcome = yield* runFinalAttempt(
      {
        id: "effect:final-timeout:start",
        commandId: CommandId.make("command:final-timeout:start"),
        threadId,
        request: { type: "provider-turn.start", runId },
        status: "running",
        attemptCount: 5,
        availableAt: timestamp,
        leaseOwner: workerId,
        createdAt: timestamp,
        updatedAt: timestamp,
        completedAt: null,
        lastError: null,
      },
      layerExecutorFor({
        events: yield* Ref.make<ReadonlyArray<string>>([]),
        projectionStore: { getRun: () => Effect.succeed(startingRun) },
        start: () =>
          Effect.fail(
            new ProviderTurnStartService.ProviderTurnStartError({
              runId,
              cause: new ProviderTurnStartService.ProviderTurnStartTimeoutError({
                runId,
                duration: "5m",
              }),
            }),
          ),
        failStartingRun: (input) =>
          Ref.update(startSettled, (ids) => [...ids, `${input.runId}:${input.attemptId}`]),
      }),
      Duration.zero,
    );
    assert.equal(startOutcome, "succeeded");
    assert.deepEqual(yield* Ref.get(startSettled), [`${runId}:${attemptId}`]);

    // 2. provider-turn.restart hung interruptAndAwaitTerminal times out on final attempt and settles starting run.
    const replacementRestartAttemptId = RunAttemptId.make("run-attempt:effect-worker-restart:next");
    const restartSettled = yield* Ref.make<ReadonlyArray<string>>([]);
    const restartOutcome = yield* runFinalAttempt(
      {
        ...restartEffect(now, { type: "detach" }),
        id: "effect:final-timeout:restart",
        attemptCount: 5,
        leaseOwner: workerId,
      },
      layerExecutorFor({
        events: yield* Ref.make<ReadonlyArray<string>>([]),
        projectionStore: {
          getRun: () =>
            Effect.succeed({
              ...startingRun,
              activeAttemptId: replacementRestartAttemptId,
            }),
        },
        interruptAndAwaitTerminal: () => Effect.never,
        failStartingRun: (input) =>
          Ref.update(restartSettled, (ids) => [...ids, `${input.runId}:${input.attemptId}`]),
      }),
      Duration.seconds(90),
    );
    assert.equal(restartOutcome, "succeeded");
    assert.deepEqual(yield* Ref.get(restartSettled), [`${runId}:${replacementRestartAttemptId}`]);

    // 3. provider-session.detach handoff timeout retries on attempt 1 and settles handoff starting run on final attempt.
    const handoffSettled = yield* Ref.make<ReadonlyArray<string>>([]);
    const handoffAttempt1Outcome = yield* runFinalAttempt(
      {
        id: "effect:final-timeout:detach:attempt1",
        commandId: CommandId.make("command:final-timeout:detach:attempt1"),
        threadId,
        request: {
          type: "provider-session.detach",
          providerSessionId: oldSessionId,
          handoffRunId: runId,
        },
        status: "running",
        attemptCount: 1,
        availableAt: timestamp,
        leaseOwner: workerId,
        createdAt: timestamp,
        updatedAt: timestamp,
        completedAt: null,
        lastError: null,
      },
      layerExecutorFor({
        events: yield* Ref.make<ReadonlyArray<string>>([]),
        projectionStore: { getRun: () => Effect.succeed(startingRun) },
        detach: () => Effect.never,
        failStartingRun: (input) =>
          Ref.update(handoffSettled, (ids) => [...ids, `${input.runId}:${input.attemptId}`]),
      }),
      Duration.seconds(90),
    );
    assert.equal(handoffAttempt1Outcome, "retried");
    assert.deepEqual(yield* Ref.get(handoffSettled), []);

    const handoffOutcome = yield* runFinalAttempt(
      {
        id: "effect:final-timeout:detach",
        commandId: CommandId.make("command:final-timeout:detach"),
        threadId,
        request: {
          type: "provider-session.detach",
          providerSessionId: oldSessionId,
          handoffRunId: runId,
        },
        status: "running",
        attemptCount: 5,
        availableAt: timestamp,
        leaseOwner: workerId,
        createdAt: timestamp,
        updatedAt: timestamp,
        completedAt: null,
        lastError: null,
      },
      layerExecutorFor({
        events: yield* Ref.make<ReadonlyArray<string>>([]),
        projectionStore: { getRun: () => Effect.succeed(startingRun) },
        detach: () => Effect.never,
        failStartingRun: (input) =>
          Ref.update(handoffSettled, (ids) => [...ids, `${input.runId}:${input.attemptId}`]),
      }),
      Duration.seconds(90),
    );
    assert.equal(handoffOutcome, "succeeded");
    assert.deepEqual(yield* Ref.get(handoffSettled), [`${runId}:${attemptId}`]);

    // 4. runtime-request.respond final-attempt timeout dispatches runtime-request.delivery.fail.
    const respondDispatched = yield* Ref.make<ReadonlyArray<string>>([]);
    const respondOutcome = yield* runFinalAttempt(
      {
        id: "effect:final-timeout:respond",
        commandId: CommandId.make("command:final-timeout:respond"),
        threadId,
        request: {
          type: "runtime-request.respond",
          providerSessionId: oldSessionId,
          requestId: RuntimeRequestId.make("request:final-timeout"),
        },
        status: "running",
        attemptCount: 5,
        availableAt: timestamp,
        leaseOwner: workerId,
        createdAt: timestamp,
        updatedAt: timestamp,
        completedAt: null,
        lastError: null,
      },
      layerExecutorFor({
        events: yield* Ref.make<ReadonlyArray<string>>([]),
        respond: () => Effect.never,
        threads: {
          dispatch: (command) =>
            Ref.update(respondDispatched, (types) => [...types, command.type]).pipe(
              Effect.as({ sequence: 1, storedEvents: [] }),
            ),
        },
      }),
      Duration.seconds(90),
    );
    assert.equal(respondOutcome, "failed");
    assert.deepEqual(yield* Ref.get(respondDispatched), ["runtime-request.delivery.fail"]);

    // 5. provider-thread.rollback final-attempt timeout dispatches checkpoint.rollback.fail.
    const rollbackDispatched = yield* Ref.make<ReadonlyArray<string>>([]);
    const rollbackOutcome = yield* runFinalAttempt(
      {
        id: "effect:final-timeout:rollback",
        commandId: CommandId.make("command:final-timeout:rollback"),
        threadId,
        request: {
          type: "provider-thread.rollback",
          providerThreadId,
          checkpointId: CheckpointId.make("checkpoint:final-timeout"),
          scopeId: CheckpointScopeId.make("scope:final-timeout"),
        },
        status: "running",
        attemptCount: 5,
        availableAt: timestamp,
        leaseOwner: workerId,
        createdAt: timestamp,
        updatedAt: timestamp,
        completedAt: null,
        lastError: null,
      },
      layerExecutorFor({
        events: yield* Ref.make<ReadonlyArray<string>>([]),
        rollback: () => Effect.never,
        threads: {
          dispatch: (command) =>
            Ref.update(rollbackDispatched, (types) => [...types, command.type]).pipe(
              Effect.as({ sequence: 1, storedEvents: [] }),
            ),
        },
      }),
      Duration.minutes(3),
    );
    assert.equal(rollbackOutcome, "failed");
    assert.deepEqual(yield* Ref.get(rollbackDispatched), ["checkpoint.rollback.fail"]);

    // 6. provider-runtime.continue final-attempt timeout calls threads.recoverDelegatedTask.
    const recoveredChildren = yield* Ref.make<ReadonlyArray<ThreadId>>([]);
    const continueOutcome = yield* runFinalAttempt(
      {
        id: "effect:final-timeout:continue",
        commandId: CommandId.make("command:final-timeout:continue"),
        threadId,
        request: { type: "provider-runtime.continue", sourceRunId: runId },
        status: "running",
        attemptCount: 5,
        availableAt: timestamp,
        leaseOwner: workerId,
        createdAt: timestamp,
        updatedAt: timestamp,
        completedAt: null,
        lastError: null,
      },
      layerExecutorFor({
        events: yield* Ref.make<ReadonlyArray<string>>([]),
        continueAfterRestart: true,
        threads: {
          getThreadRecords: () => Effect.never,
          recoverDelegatedTask: (childThreadId) =>
            Ref.update(recoveredChildren, (ids) => [...ids, childThreadId]),
        },
      }),
      Duration.minutes(5),
    );
    assert.equal(continueOutcome, "failed");
    assert.deepEqual(yield* Ref.get(recoveredChildren), [threadId]);
  }),
);

it.effect(
  "bounds provider-turn.start and provider-turn.restart with a 45m outer fallback without killing a 10m setup",
  () =>
    Effect.gen(function* () {
      const now = yield* DateTime.now;
      const timestamp = DateTime.formatIso(now);
      const workerId = "worker-turn-start-outer-fallback";
      const effects: ReadonlyArray<EffectOutbox.OrchestrationEffectV2> = [
        {
          id: "effect:outer-fallback:start",
          commandId: CommandId.make("command:outer-fallback:start"),
          threadId,
          request: { type: "provider-turn.start", runId },
          status: "running",
          attemptCount: 1,
          availableAt: timestamp,
          leaseOwner: workerId,
          createdAt: timestamp,
          updatedAt: timestamp,
          completedAt: null,
          lastError: null,
        },
        {
          ...restartEffect(now, { type: "detach" }),
          id: "effect:outer-fallback:restart",
          attemptCount: 1,
          leaseOwner: workerId,
        },
      ];

      for (const claimedEffect of effects) {
        const runWith = (
          execute: Effect.Effect<void, EffectWorker.OrchestrationEffectExecutionError>,
        ) =>
          Effect.gen(function* () {
            const outcome = yield* Ref.make<"pending" | "succeeded" | "retried" | "failed">(
              "pending",
            );
            const errorMessage = yield* Ref.make<string | null>(null);
            const layerOutbox = Layer.mock(EffectOutbox.EffectOutboxV2)({
              claimNext: () => Effect.succeedSome(claimedEffect),
              get: () => Effect.succeedSome(claimedEffect),
              awaitCancellation: () => Effect.never,
              clearCancellation: () => Effect.void,
              succeed: () => Ref.set(outcome, "succeeded").pipe(Effect.as(true)),
              retry: (input) =>
                Ref.set(errorMessage, input.error).pipe(
                  Effect.andThen(Ref.set(outcome, "retried")),
                  Effect.as(true),
                ),
              fail: (input) =>
                Ref.set(errorMessage, input.error).pipe(
                  Effect.andThen(Ref.set(outcome, "failed")),
                  Effect.as(true),
                ),
            });
            const layerExecutor = Layer.succeed(
              EffectWorker.OrchestrationEffectExecutorV2,
              EffectWorker.OrchestrationEffectExecutorV2.of({ execute: () => execute }),
            );
            const layerWorker = EffectWorker.layerWithOptions({ workerId, maxAttempts: 5 }).pipe(
              Layer.provide(Layer.merge(layerOutbox, layerExecutor)),
            );
            const fiber = yield* EffectWorker.OrchestrationEffectWorkerV2.pipe(
              Effect.flatMap((worker) => worker.runOnce()),
              Effect.provide(layerWorker),
              Effect.forkChild,
            );
            return { fiber, outcome, errorMessage };
          });

        // A 10m setup/start completes cleanly under the 45m outer ceiling.
        const longSetup = yield* runWith(Effect.sleep(Duration.minutes(10)));
        yield* TestClock.adjust(Duration.minutes(10));
        assert.isTrue(yield* Fiber.join(longSetup.fiber));
        assert.equal(yield* Ref.get(longSetup.outcome), "succeeded");

        // A hung execution is still running at 44m, then bounded by the 45m outer fallback ceiling.
        const hungStart = yield* runWith(Effect.never);
        yield* TestClock.adjust(Duration.minutes(44));
        assert.equal(yield* Ref.get(hungStart.outcome), "pending");
        yield* TestClock.adjust(Duration.minutes(2));
        assert.isTrue(yield* Fiber.join(hungStart.fiber));
        assert.equal(yield* Ref.get(hungStart.outcome), "retried");
        const error = yield* Ref.get(hungStart.errorMessage);
        assert.isNotNull(error);
        assert.include(error!, "Timed out after 45m");
      }
    }),
);

it.effect(
  "settles starting runs on final-attempt restart control/detach errors and pre-capture start errors",
  () =>
    Effect.gen(function* () {
      const now = yield* DateTime.now;
      const timestamp = DateTime.formatIso(now);
      const replacementAttemptId = RunAttemptId.make("run-attempt:replacement");
      const rootNodeId = NodeId.make("node:starting-settlement");
      const replacementStartingRun = {
        id: runId,
        threadId,
        status: "starting",
        activeAttemptId: replacementAttemptId,
        rootNodeId,
      } as OrchestrationV2Run;

      // 1. provider-turn.restart fails in interruptAndAwaitTerminal with ProviderTurnControlError -> settles replacement attempt.
      const settled = yield* Ref.make<ReadonlyArray<string>>([]);
      const restartControlLayer = layerExecutorFor({
        events: yield* Ref.make<ReadonlyArray<string>>([]),
        projectionStore: { getRun: () => Effect.succeed(replacementStartingRun) },
        interruptAndAwaitTerminal: () =>
          Effect.fail(
            new ProviderTurnControlService.ProviderTurnControlError({
              threadId,
              operation: "interrupt",
              providerTurnId,
              cause: "interrupt rpc error",
            }),
          ),
        failStartingRun: (input) =>
          Ref.update(settled, (ids) => [...ids, `${input.runId}:${input.attemptId}`]),
      });
      yield* EffectWorker.OrchestrationEffectExecutorV2.pipe(
        Effect.flatMap((executor) =>
          executor.execute(restartEffect(now, { type: "detach" }), { willRetry: false }),
        ),
        Effect.provide(restartControlLayer),
      );
      assert.deepEqual(yield* Ref.get(settled), [`${runId}:${replacementAttemptId}`]);

      // 2. Does NOT settle if the run is no longer in "starting" status.
      const unchangedSettled = yield* Ref.make<ReadonlyArray<string>>([]);
      const unchangedRun = {
        ...replacementStartingRun,
        status: "running",
      } as OrchestrationV2Run;
      const unchangedLayer = layerExecutorFor({
        events: yield* Ref.make<ReadonlyArray<string>>([]),
        projectionStore: { getRun: () => Effect.succeed(unchangedRun) },
        detach: () =>
          Effect.fail(
            new ProviderSessionManager.ProviderSessionReleaseError({
              providerSessionId: oldSessionId,
              reason: "manual_shutdown",
              cause: "detach failed",
            }),
          ),
        failStartingRun: (input) =>
          Ref.update(unchangedSettled, (ids) => [...ids, `${input.runId}:${input.attemptId}`]),
      });
      yield* EffectWorker.OrchestrationEffectExecutorV2.pipe(
        Effect.flatMap((executor) =>
          executor.execute(restartEffect(now, { type: "detach" }), { willRetry: false }),
        ),
        Effect.provide(unchangedLayer),
      );
      assert.deepEqual(yield* Ref.get(unchangedSettled), []);

      // 3. Pre-capture ProviderTurnStartError (missing attemptId/rootNodeId) settles via projectionStore.getRun.
      const preCaptureSettled = yield* Ref.make<ReadonlyArray<string>>([]);
      const preCaptureLayer = layerExecutorFor({
        events: yield* Ref.make<ReadonlyArray<string>>([]),
        projectionStore: { getRun: () => Effect.succeed(replacementStartingRun) },
        start: () =>
          Effect.fail(
            new ProviderTurnStartService.ProviderTurnStartError({
              runId,
              cause: "workspace lease unavailable",
            }),
          ),
        failStartingRun: (input) =>
          Ref.update(preCaptureSettled, (ids) => [...ids, `${input.runId}:${input.attemptId}`]),
      });
      yield* EffectWorker.OrchestrationEffectExecutorV2.pipe(
        Effect.flatMap((executor) =>
          executor.execute(
            {
              id: "effect:pre-capture-start",
              commandId: CommandId.make("command:pre-capture-start"),
              threadId,
              request: { type: "provider-turn.start", runId },
              status: "running",
              attemptCount: 5,
              availableAt: timestamp,
              leaseOwner: "worker:test",
              createdAt: timestamp,
              updatedAt: timestamp,
              completedAt: null,
              lastError: null,
            },
            { willRetry: false },
          ),
        ),
        Effect.provide(preCaptureLayer),
      );
      assert.deepEqual(yield* Ref.get(preCaptureSettled), [`${runId}:${replacementAttemptId}`]);

      // 4. provider-turn.restart does NOT settle if run.activeAttemptId is still interruptedAttemptId.
      const staleAttemptSettled = yield* Ref.make<ReadonlyArray<string>>([]);
      const staleAttemptRun = {
        ...replacementStartingRun,
        activeAttemptId: attemptId,
      } as OrchestrationV2Run;
      const staleAttemptLayer = layerExecutorFor({
        events: yield* Ref.make<ReadonlyArray<string>>([]),
        projectionStore: { getRun: () => Effect.succeed(staleAttemptRun) },
        interruptAndAwaitTerminal: () =>
          Effect.fail(
            new ProviderTurnControlService.ProviderTurnControlError({
              threadId,
              operation: "interrupt",
              providerTurnId,
              cause: "interrupt rpc error",
            }),
          ),
        failStartingRun: (input) =>
          Ref.update(staleAttemptSettled, (ids) => [...ids, `${input.runId}:${input.attemptId}`]),
      });
      yield* EffectWorker.OrchestrationEffectExecutorV2.pipe(
        Effect.flatMap((executor) =>
          executor.execute(restartEffect(now, { type: "detach" }), { willRetry: false }),
        ),
        Effect.provide(staleAttemptLayer),
      );
      assert.deepEqual(yield* Ref.get(staleAttemptSettled), []);
    }),
);

it.effect(
  "does not fail or retry provider-turn.steer when post-steer notification delivery acceptance fails",
  () =>
    Effect.gen(function* () {
      const now = yield* DateTime.now;
      const timestamp = DateTime.formatIso(now);
      const messageId = MessageId.make("message:steer-tap-failure");
      const steerCalls = yield* Ref.make(0);
      const acceptCalls = yield* Ref.make(0);
      const layer = layerExecutorFor({
        events: yield* Ref.make<ReadonlyArray<string>>([]),
        steer: () => Ref.update(steerCalls, (n) => n + 1),
        threads: {
          getThreadRecords: () =>
            Effect.succeed({
              messages: [
                {
                  id: messageId,
                  delegatedCompletion: { sourceThreadId: threadId },
                },
              ],
              runs: [],
            } as unknown as OrchestrationV2ThreadProjection),
          dispatch: () =>
            Ref.update(acceptCalls, (n) => n + 1).pipe(
              Effect.andThen(
                Effect.fail(
                  new ThreadManagementService.ThreadManagementProviderInstanceDisabledError({
                    projectId: ProjectId.make("project:steer-tap"),
                    instanceId: ProviderInstanceId.make("codex"),
                  }),
                ),
              ),
            ),
        },
      });
      const steerEffect: EffectOutbox.OrchestrationEffectV2 = {
        id: "effect:steer-tap-failure",
        commandId: CommandId.make("command:steer-tap-failure"),
        threadId,
        request: {
          type: "provider-turn.steer",
          providerSessionId: oldSessionId,
          providerThreadId,
          providerTurnId,
          messageId,
        },
        status: "running",
        attemptCount: 1,
        availableAt: timestamp,
        leaseOwner: "worker:test",
        createdAt: timestamp,
        updatedAt: timestamp,
        completedAt: null,
        lastError: null,
      };
      const fiber = yield* EffectWorker.OrchestrationEffectExecutorV2.pipe(
        Effect.flatMap((executor) => executor.execute(steerEffect, { willRetry: true })),
        Effect.provide(layer),
        Effect.forkChild({ startImmediately: true }),
      );
      for (let i = 0; i < 4; i += 1) {
        yield* TestClock.adjust(Duration.seconds(1));
      }
      yield* Fiber.join(fiber);
      assert.equal(yield* Ref.get(steerCalls), 1);
      assert.equal(yield* Ref.get(acceptCalls), 4);
    }),
);

it.effect(
  "claims control-plane effects on the dedicated lane even when all general inFlight permits are saturated",
  () =>
    Effect.gen(function* () {
      const now = yield* DateTime.now;
      const timestamp = DateTime.formatIso(now);
      const controlExecuted = yield* Deferred.make<void>();
      const generalClaimedCount = yield* Ref.make(0);
      const allGeneralClaimed = yield* Deferred.make<void>();
      const controlQueued = yield* Ref.make(false);
      const generalAvailable = yield* Deferred.make<void>();
      const controlAvailable = yield* Deferred.make<void>();

      const makePendingEffect = (
        id: string,
        request: EffectOutbox.OrchestrationEffectRequestV2,
      ): EffectOutbox.OrchestrationEffectV2 => ({
        id,
        commandId: CommandId.make(`command:${id}`),
        threadId: ThreadId.make(`thread:${id}`),
        request,
        status: "running",
        attemptCount: 1,
        availableAt: timestamp,
        leaseOwner: "worker:control-lane",
        createdAt: timestamp,
        updatedAt: timestamp,
        completedAt: null,
        lastError: null,
      });

      const layerOutbox = Layer.mock(EffectOutbox.EffectOutboxV2)({
        awaitAvailable: Deferred.await(generalAvailable),
        awaitControlAvailable: Deferred.await(controlAvailable),
        nextClaimableAt: () => Effect.succeedNone,
        get: () => Effect.succeedNone,
        awaitCancellation: () => Effect.never,
        clearCancellation: () => Effect.void,
        succeed: () => Effect.succeed(true),
        claimNext: (input) =>
          Effect.gen(function* () {
            if (input.onlyEffectTypes !== undefined) {
              const ready = yield* Ref.getAndSet(controlQueued, false);
              if (!ready) return Option.none();
              return Option.some(
                makePendingEffect("control-stop", {
                  type: "provider-turn.interrupt",
                  providerSessionId: oldSessionId,
                  providerThreadId,
                  providerTurnId,
                }),
              );
            }
            const next = yield* Ref.updateAndGet(generalClaimedCount, (n) => n + 1);
            if (next <= 4) {
              if (next === 4) yield* Deferred.succeed(allGeneralClaimed, undefined);
              return Option.some(
                makePendingEffect(`slow-start-${next}`, {
                  type: "provider-turn.start",
                  runId: RunId.make(`run:slow-${next}`),
                }),
              );
            }
            return Option.none();
          }),
      });
      const layerExecutor = Layer.succeed(
        EffectWorker.OrchestrationEffectExecutorV2,
        EffectWorker.OrchestrationEffectExecutorV2.of({
          execute: (effect) =>
            effect.request.type === "provider-turn.interrupt"
              ? Deferred.succeed(controlExecuted, undefined).pipe(Effect.asVoid)
              : Effect.never,
        }),
      );
      const layerWorker = EffectWorker.layerWithOptions({ workerId: "worker:control-lane" }).pipe(
        Layer.provide(Layer.merge(layerOutbox, layerExecutor)),
      );

      yield* Effect.gen(function* () {
        yield* EffectWorker.runDaemonWithOptions({ concurrency: 1 }).pipe(Effect.forkScoped);
        // Advance past EFFECT_WORKER_SLOT_WAIT (30s) x 3 so all 4 general inFlight permits are held.
        for (let i = 0; i < 4; i += 1) {
          yield* TestClock.adjust(Duration.seconds(31));
        }
        yield* Deferred.await(allGeneralClaimed);

        yield* Ref.set(controlQueued, true);
        yield* Deferred.succeed(controlAvailable, undefined);
        yield* Deferred.await(controlExecuted);
      }).pipe(Effect.provide(layerWorker), Effect.scoped);
    }),
);

it.effect(
  "settles a starting run when a non-cancelled internal Cause.interrupt reaches the final attempt",
  () =>
    Effect.gen(function* () {
      const now = yield* DateTime.now;
      const timestamp = DateTime.formatIso(now);
      const settledFinal = yield* Ref.make<ReadonlyArray<string>>([]);
      const failedOutbox = yield* Ref.make<ReadonlyArray<string>>([]);
      const effect: EffectOutbox.OrchestrationEffectV2 = {
        id: "effect:internal-interrupt-final",
        commandId: CommandId.make("command:internal-interrupt-final"),
        threadId,
        request: { type: "provider-turn.start", runId },
        status: "running",
        attemptCount: 15,
        availableAt: timestamp,
        leaseOwner: "worker:interrupt-final",
        createdAt: timestamp,
        updatedAt: timestamp,
        completedAt: null,
        lastError: null,
      };
      const layerOutbox = Layer.mock(EffectOutbox.EffectOutboxV2)({
        awaitAvailable: Effect.never,
        nextClaimableAt: () => Effect.succeedNone,
        get: () => Effect.succeedSome(effect),
        awaitCancellation: () => Effect.never,
        clearCancellation: () => Effect.void,
        claimNext: () => Effect.succeedSome(effect),
        fail: ({ effectId }) =>
          Ref.update(failedOutbox, (ids) => [...ids, effectId]).pipe(Effect.as(true)),
      });
      const layerExecutor = Layer.succeed(
        EffectWorker.OrchestrationEffectExecutorV2,
        EffectWorker.OrchestrationEffectExecutorV2.of({
          execute: () => Effect.interrupt,
          settleFinalStartingRunFailure: (target) =>
            Ref.update(settledFinal, (ids) => [...ids, target.id]),
        }),
      );
      const layerWorker = EffectWorker.layerWithOptions({
        workerId: "worker:interrupt-final",
        maxAttempts: 5,
      }).pipe(Layer.provide(Layer.merge(layerOutbox, layerExecutor)));

      yield* EffectWorker.OrchestrationEffectWorkerV2.pipe(
        Effect.flatMap((worker) => worker.runOnce()),
        Effect.provide(layerWorker),
      );
      assert.deepEqual(yield* Ref.get(settledFinal), [effect.id]);
      assert.deepEqual(yield* Ref.get(failedOutbox), [effect.id]);
    }),
);
