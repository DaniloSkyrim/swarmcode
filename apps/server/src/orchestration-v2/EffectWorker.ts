import { CommandId, type RunId } from "@t3tools/contracts";
import * as Cause from "effect/Cause";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Metric from "effect/Metric";
import * as Option from "effect/Option";
import * as Schedule from "effect/Schedule";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import * as SqlError from "effect/sql/SqlError";

import {
  increment,
  metricAttributes,
  orchestrationEffectClaimsTotal,
  orchestrationEffectQueueWait,
} from "../observability/Metrics.ts";
import * as RunFinalizationService from "./RunFinalizationService.ts";
import * as ResourceCleanupService from "./ResourceCleanupService.ts";
import * as EffectOutbox from "./EffectOutbox.ts";
import * as ProjectionMaintenance from "./ProjectionMaintenance.ts";
import * as ProjectionStore from "./ProjectionStore.ts";
import * as CheckpointRollbackService from "./CheckpointRollbackService.ts";
import * as ProviderSessionManager from "./ProviderSessionManager.ts";
import * as ProviderTurnControlService from "./ProviderTurnControlService.ts";
import * as ProviderTurnStartService from "./ProviderTurnStartService.ts";
import * as RuntimeRequestService from "./RuntimeRequestService.ts";
import * as ThreadTitleRegenerationService from "./ThreadTitleRegenerationService.ts";
import * as ThreadManagementService from "./ThreadManagementService.ts";
import * as ServerSettings from "../serverSettings.ts";
import { continueRestartedRun } from "./RestartContinuation.ts";

const isProviderTurnControlError = Schema.is(ProviderTurnControlService.ProviderTurnControlError);

export class OrchestrationEffectExecutionError extends Schema.TaggedError<OrchestrationEffectExecutionError>()(
  "OrchestrationEffectExecutionError",
  {
    effectId: Schema.String,
    effectType: Schema.String,
    cause: Schema.optional(Schema.Defect()),
  },
) {}

const isOrchestrationEffectExecutionError = Schema.is(OrchestrationEffectExecutionError);

class EffectExecutionTimeoutError extends Schema.TaggedError<EffectExecutionTimeoutError>()(
  "EffectExecutionTimeoutError",
  {
    effectId: Schema.String,
    effectType: Schema.String,
    duration: Schema.String,
    message: Schema.String,
  },
) {}

const isEffectExecutionTimeoutError = Schema.is(EffectExecutionTimeoutError);

function makeEffectExecutionTimeoutError(
  effect: EffectOutbox.OrchestrationEffectV2,
  duration: Duration.Duration,
): EffectExecutionTimeoutError {
  const formatted = Duration.format(duration);
  return new EffectExecutionTimeoutError({
    effectId: effect.id,
    effectType: effect.request.type,
    duration: formatted,
    message: `Timed out after ${formatted}.`,
  });
}

/**
 * Do not apply this to `provider-turn.restart`: that compound effect also runs
 * detach and start. Swallowing a start failure that happens to mention
 * "is not active" would drop the outbox item without ever starting the
 * replacement turn.
 */
function isNonRetryableProviderTurnControlFailure(effectType: string, errorText: string): boolean {
  if (effectType !== "provider-turn.interrupt") {
    return false;
  }
  return (
    /is not active/i.test(errorText) ||
    /hard teardown is already in progress/i.test(errorText) ||
    /treating as already interrupted/i.test(errorText) ||
    /treating as already stopped/i.test(errorText)
  );
}

// Keep an owner for starting runs when persistence or restart cleanup fails.
const ownsStartingRun = (request: EffectOutbox.OrchestrationEffectV2["request"]) =>
  request.type === "provider-turn.start" ||
  request.type === "provider-turn.restart" ||
  (request.type === "provider-session.detach" && request.handoffRunId !== undefined);

const cannotSettleRun = (cause: Cause.Cause<unknown>) =>
  Cause.findErrorOption(cause).pipe(
    Option.exists(
      (error) =>
        isOrchestrationEffectExecutionError(error) &&
        ProviderTurnStartService.isProviderTurnStartRunStateMissingError(error.cause),
    ),
  );

export interface OrchestrationEffectExecutorV2Shape {
  readonly execute: (
    effect: EffectOutbox.OrchestrationEffectV2,
    options?: { readonly willRetry: boolean },
  ) => Effect.Effect<void, OrchestrationEffectExecutionError>;
  readonly settleFinalStartingRunFailure?: (
    effect: EffectOutbox.OrchestrationEffectV2,
    cause: Cause.Cause<unknown>,
  ) => Effect.Effect<void>;
}

export class OrchestrationEffectExecutorV2 extends Context.Service<
  OrchestrationEffectExecutorV2,
  OrchestrationEffectExecutorV2Shape
>()("t3/orchestration-v2/EffectWorker/OrchestrationEffectExecutorV2") {}

export const layerExecutor: Layer.Layer<
  OrchestrationEffectExecutorV2,
  never,
  | ProviderSessionManager.ProviderSessionManagerV2
  | RunFinalizationService.RunFinalizationService
  | CheckpointRollbackService.CheckpointRollbackServiceV2
  | ProviderTurnControlService.ProviderTurnControlServiceV2
  | ProviderTurnStartService.ProviderTurnStartServiceV2
  | RuntimeRequestService.RuntimeRequestServiceV2
  | ThreadTitleRegenerationService.ThreadTitleRegenerationService
  | ThreadManagementService.ThreadManagementService
  | ProjectionStore.ProjectionStoreV2
  | ProjectionMaintenance.ProjectionMaintenanceV2
  | ServerSettings.ServerSettingsService
> = Layer.effect(
  OrchestrationEffectExecutorV2,
  Effect.gen(function* () {
    const runFinalization = yield* RunFinalizationService.RunFinalizationService;
    const resourceCleanup = yield* ResourceCleanupService.ResourceCleanupService;
    const checkpointRollback = yield* CheckpointRollbackService.CheckpointRollbackServiceV2;
    const providerSessions = yield* ProviderSessionManager.ProviderSessionManagerV2;
    const providerTurnControl = yield* ProviderTurnControlService.ProviderTurnControlServiceV2;
    const providerTurnStart = yield* ProviderTurnStartService.ProviderTurnStartServiceV2;
    const runtimeRequests = yield* RuntimeRequestService.RuntimeRequestServiceV2;
    const threadTitleRegeneration =
      yield* ThreadTitleRegenerationService.ThreadTitleRegenerationService;
    const threads = yield* ThreadManagementService.ThreadManagementService;
    const projectionStore = yield* ProjectionStore.ProjectionStoreV2;
    const projectionMaintenance = yield* ProjectionMaintenance.ProjectionMaintenanceV2;
    const settings = yield* ServerSettings.ServerSettingsService;
    const settleStartingRunFailure = (
      effect: EffectOutbox.OrchestrationEffectV2,
      runId: RunId,
      cause: Cause.Cause<unknown>,
    ) =>
      Effect.logWarning(
        "Last run start attempt failed",
        { effectId: effect.id, effectType: effect.request.type, runId },
        cause,
      ).pipe(
        Effect.andThen(
          Effect.suspend(() => {
            const failure = Option.getOrUndefined(Cause.findErrorOption(cause));
            if (
              ProviderTurnStartService.isProviderTurnStartError(failure) &&
              failure.attemptId !== undefined &&
              failure.rootNodeId !== undefined
            ) {
              return providerTurnStart.failStartingRun({
                threadId: effect.threadId,
                runId,
                attemptId: failure.attemptId,
                rootNodeId: failure.rootNodeId,
              });
            }
            return Effect.gen(function* () {
              const run = yield* projectionStore.getRun(effect.threadId, runId);
              if (
                run?.status !== "starting" ||
                run.activeAttemptId == null ||
                run.rootNodeId == null ||
                (effect.request.type === "provider-turn.restart" &&
                  run.activeAttemptId === effect.request.interruptedAttemptId)
              ) {
                return;
              }
              yield* providerTurnStart.failStartingRun({
                threadId: effect.threadId,
                runId,
                attemptId: run.activeAttemptId,
                rootNodeId: run.rootNodeId,
              });
            });
          }),
        ),
      );
    const settleStartingRunOnFinalFailure = (
      effect: EffectOutbox.OrchestrationEffectV2,
      runId: RunId,
      willRetry: boolean,
    ) =>
      Effect.catchCauseIf(
        (cause: Cause.Cause<unknown>) => !willRetry && !Cause.hasInterruptsOnly(cause),
        (cause: Cause.Cause<unknown>) => settleStartingRunFailure(effect, runId, cause),
      );
    const startRun = (
      effect: EffectOutbox.OrchestrationEffectV2,
      runId: RunId,
      willRetry: boolean,
    ) =>
      providerTurnStart
        .start({ threadId: effect.threadId, runId, willRetry })
        .pipe(settleStartingRunOnFinalFailure(effect, runId, willRetry));
    return OrchestrationEffectExecutorV2.of({
      settleFinalStartingRunFailure: Effect.fn(
        "OrchestrationEffectExecutorV2.settleFinalStartingRunFailure",
      )(function (effect, cause) {
        switch (effect.request.type) {
          case "provider-turn.start":
            return settleStartingRunFailure(effect, effect.request.runId, cause).pipe(
              Effect.ignoreCause,
            );
          case "provider-turn.restart":
            return settleStartingRunFailure(effect, effect.request.runId, cause).pipe(
              Effect.ignoreCause,
            );
          case "provider-session.detach":
            return effect.request.handoffRunId === undefined
              ? Effect.void
              : settleStartingRunFailure(effect, effect.request.handoffRunId, cause).pipe(
                  Effect.ignoreCause,
                );
          default:
            return Effect.void;
        }
      }),
      execute: Effect.fn("OrchestrationEffectExecutorV2.execute")(function (effect, options) {
        const willRetry = options?.willRetry ?? false;
        switch (effect.request.type) {
          case "provider-runtime.continue": {
            const sourceRunId = effect.request.sourceRunId;
            return continueRestartedRun({
              threadId: effect.threadId,
              sourceRunId,
              ...(effect.request.processLossCount === undefined
                ? {}
                : { processLossCount: effect.request.processLossCount }),
              ...(effect.request.cause === undefined ? {} : { cause: effect.request.cause }),
            }).pipe(
              Effect.provideService(ThreadManagementService.ThreadManagementService, threads),
              Effect.provideService(ServerSettings.ServerSettingsService, settings),
              withExecutionTimeout(effect),
              Effect.tapError(() =>
                willRetry
                  ? Effect.void
                  : threads.recoverDelegatedTask(effect.threadId, { sourceRunId }),
              ),
              Effect.mapError(
                (cause) =>
                  new OrchestrationEffectExecutionError({
                    effectId: effect.id,
                    effectType: effect.request.type,
                    cause,
                  }),
              ),
            );
          }
          case "provider-session.detach": {
            const { handoffRunId } = effect.request;
            const detach = providerSessions.detach({
              providerSessionId: effect.request.providerSessionId,
              threadId: effect.threadId,
              ...(effect.request.detail === undefined ? {} : { detail: effect.request.detail }),
              ...(effect.request.revokeMcpCredential === undefined
                ? {}
                : { revokeMcpCredential: effect.request.revokeMcpCredential }),
              ...(effect.request.handoffProviderThread === undefined
                ? {}
                : { handoffProviderThread: effect.request.handoffProviderThread }),
            });
            return Effect.gen(function* () {
              if (handoffRunId === undefined)
                return yield* detach.pipe(withExecutionTimeout(effect));
              const run = yield* projectionStore.getRun(effect.threadId, handoffRunId);
              const attemptId = run?.activeAttemptId;
              const rootNodeId = run?.rootNodeId;
              if (run?.status !== "starting" || attemptId == null || rootNodeId == null) return;
              yield* detach.pipe(
                withExecutionTimeout(effect),
                Effect.catch((cause) =>
                  Effect.gen(function* () {
                    if (willRetry) {
                      return yield* cause;
                    }
                    yield* Effect.logWarning(
                      "Provider account handoff could not release the source thread",
                      {
                        runId: handoffRunId,
                        cause,
                      },
                    );
                    yield* providerTurnStart.failStartingRun({
                      threadId: effect.threadId,
                      runId: handoffRunId,
                      attemptId,
                      rootNodeId,
                      message:
                        "The previous provider did not release this conversation. Wait a moment and try again.",
                    });
                  }),
                ),
              );
            }).pipe(
              Effect.mapError(
                (cause) =>
                  new OrchestrationEffectExecutionError({
                    effectId: effect.id,
                    effectType: effect.request.type,
                    cause,
                  }),
              ),
            );
          }
          case "provider-session.apply-model-selection":
            return providerTurnControl
              .applyModelSelection({
                threadId: effect.threadId,
                providerSessionId: effect.request.providerSessionId,
                providerThreadId: effect.request.providerThreadId,
                modelSelection: effect.request.modelSelection,
              })
              .pipe(
                withExecutionTimeout(effect),
                Effect.mapError(
                  (cause) =>
                    new OrchestrationEffectExecutionError({
                      effectId: effect.id,
                      effectType: effect.request.type,
                      cause,
                    }),
                ),
              );
          case "provider-session.apply-thread-title":
            return providerTurnControl
              .applyThreadTitle({ threadId: effect.threadId, title: effect.request.title })
              .pipe(
                withExecutionTimeout(effect),
                Effect.mapError(
                  (cause) =>
                    new OrchestrationEffectExecutionError({
                      effectId: effect.id,
                      effectType: effect.request.type,
                      cause,
                    }),
                ),
              );
          case "provider-turn.start":
            return startRun(effect, effect.request.runId, willRetry).pipe(
              Effect.mapError(
                (cause) =>
                  new OrchestrationEffectExecutionError({
                    effectId: effect.id,
                    effectType: effect.request.type,
                    cause,
                  }),
              ),
            );
          case "provider-turn.interrupt": {
            const request = effect.request;
            return providerTurnControl
              .interrupt({
                threadId: effect.threadId,
                providerSessionId: request.providerSessionId,
                providerThreadId: request.providerThreadId,
                providerTurnId: request.providerTurnId,
                ...(request.subagent === undefined
                  ? {}
                  : {
                      subagent: {
                        ...request.subagent,
                        requestedAt: DateTime.makeUnsafe(effect.createdAt),
                      },
                    }),
              })
              .pipe(
                Effect.tapError((cause) =>
                  request.subagent === undefined
                    ? Effect.void
                    : Effect.logWarning("orchestration-v2.subagent-stop-failed", {
                        effectId: effect.id,
                        cause,
                      }),
                ),
                Effect.map((outcome) => ({ unresponsive: false, outcome }) as const),
                // Settling here would end the run while the agent may still be running; the
                // user decides with Force stop instead.
                Effect.catchIf(
                  (cause) => request.subagent === undefined && cause.unresponsive === true,
                  () => Effect.succeed({ unresponsive: true, outcome: undefined } as const),
                ),
                Effect.catchIf(
                  (cause) =>
                    request.subagent === undefined &&
                    isNonRetryableProviderTurnControlFailure(
                      request.type,
                      Cause.pretty(Cause.fail(cause)),
                    ),
                  () => Effect.succeed({ unresponsive: false, outcome: undefined } as const),
                ),
                Effect.andThen(({ unresponsive, outcome }) =>
                  unresponsive
                    ? threads.dispatch({
                        type: "thread.interrupt.unresponsive",
                        commandId: CommandId.make(`${effect.id}:unresponsive`),
                        threadId: effect.threadId,
                        providerThreadId: request.providerThreadId,
                        providerTurnId: request.providerTurnId,
                      })
                    : request.subagent !== undefined && outcome === undefined
                      ? Effect.void
                      : threads.dispatch({
                          type: "thread.background-work.settle",
                          commandId: CommandId.make(`${effect.id}:background-work-settled`),
                          ...(request.subagent === undefined || outcome === undefined
                            ? {}
                            : {
                                subagent: {
                                  id: request.subagent.id,
                                  stoppedAt: DateTime.makeUnsafe(effect.createdAt),
                                  outcome,
                                },
                              }),
                          threadId: effect.threadId,
                          providerThreadId: request.providerThreadId,
                          providerTurnId: request.providerTurnId,
                        }),
                ),
                withExecutionTimeout(effect),
                Effect.mapError(
                  (cause) =>
                    new OrchestrationEffectExecutionError({
                      effectId: effect.id,
                      effectType: request.type,
                      cause,
                    }),
                ),
              );
          }
          case "provider-turn.steer":
            return providerTurnControl
              .steer({
                threadId: effect.threadId,
                providerSessionId: effect.request.providerSessionId,
                providerThreadId: effect.request.providerThreadId,
                providerTurnId: effect.request.providerTurnId,
                messageId: effect.request.messageId,
                ...(effect.request.modelSelection === undefined
                  ? {}
                  : { modelSelection: effect.request.modelSelection }),
              })
              .pipe(
                withExecutionTimeout(effect),
                Effect.tap(() =>
                  Effect.gen(function* () {
                    if (effect.request.type !== "provider-turn.steer") return;
                    const messageId = effect.request.messageId;
                    const projection = yield* threads.getThreadRecords(
                      effect.threadId,
                      ["messages", "runs"],
                      { messageIds: [effect.request.messageId] },
                    );
                    const message = projection.messages.find((row) => row.id === messageId);
                    if (message?.delegatedCompletion === undefined) return;
                    yield* threads.dispatch({
                      type: "notification.delivery.accept",
                      commandId: CommandId.make(`command:mailbox-accepted:${effect.id}`),
                      threadId: effect.threadId,
                      messageId: message.id,
                    });
                  }).pipe(
                    // Steer already delivered the prompt; never fail/retry the effect on acceptance errors.
                    Effect.retry({
                      times: 3,
                      schedule: Schedule.exponential("100 millis").pipe(
                        Schedule.modifyDelay(({ duration }) =>
                          Effect.succeed(Duration.min(duration, Duration.seconds(1))),
                        ),
                      ),
                    }),
                    Effect.catchCauseIf(
                      (cause) => !Cause.hasInterruptsOnly(cause),
                      (cause) =>
                        Effect.logWarning(
                          "Failed to accept delegated completion delivery after steer succeeded",
                          {
                            effectId: effect.id,
                            threadId: effect.threadId,
                            cause,
                          },
                        ),
                    ),
                  ),
                ),
                Effect.catch((error) =>
                  Effect.gen(function* () {
                    if (
                      !isProviderTurnControlError(error) ||
                      (!error.turnCompleted && !error.steerDeclined) ||
                      effect.request.type !== "provider-turn.steer"
                    ) {
                      return yield* error;
                    }
                    const projection = yield* threads.getThreadRecords(
                      effect.threadId,
                      ["messages", "runs"],
                      { messageIds: [effect.request.messageId] },
                    );
                    const messageId = effect.request.messageId;
                    const message = projection.messages.find((item) => item.id === messageId);
                    const run = projection.runs.find((item) => item.id === message?.runId);
                    if (message === undefined || run === undefined) return yield* error;
                    // Notifications must be queued messages.
                    const queued =
                      message.delegatedCompletion !== undefined ||
                      message.notification !== undefined ||
                      error.steerDeclined === true;
                    // Reuse message ids and receipts so retries cannot duplicate messages or follow-ups.
                    yield* threads
                      .dispatch({
                        type: "message.dispatch",
                        commandId: CommandId.make(`command:steer-follow-up:${effect.id}`),
                        threadId: effect.threadId,
                        messageId: message.id,
                        ...(error.steerDeclined ? { steerFollowUpOfRunId: run.id } : {}),
                        ...(effect.request.steerFollowUpAfterRunOrdinal !== undefined
                          ? {
                              steerFollowUpAfterRunOrdinal:
                                effect.request.steerFollowUpAfterRunOrdinal,
                            }
                          : {}),
                        text: message.text,
                        ...(message.context ? { context: message.context } : {}),
                        attachments: message.attachments,
                        ...(error.steerDeclined && effect.request.modelSelection !== undefined
                          ? { modelSelection: effect.request.modelSelection }
                          : message.delegatedCompletion === undefined
                            ? {}
                            : { modelSelection: run.modelSelection }),
                        dispatchMode: {
                          type: queued ? "queue_after_active" : "start_immediately",
                        },
                        createdBy: message.createdBy,
                        creationSource: message.creationSource,
                        ...(message.delegatedCompletion === undefined
                          ? {}
                          : { delegatedCompletion: message.delegatedCompletion }),
                        ...(message.notification === undefined
                          ? {}
                          : { notification: message.notification }),
                        ...(message.scheduledTaskId === undefined
                          ? {}
                          : { scheduledTaskId: message.scheduledTaskId }),
                        ...(message.senderThreadId === undefined
                          ? {}
                          : { senderThreadId: message.senderThreadId }),
                        ...(message.linkedSender === undefined
                          ? {}
                          : { linkedSender: message.linkedSender }),
                      })
                      .pipe(
                        // A disabled instance cannot retry this completed turn; its result stands.
                        Effect.catchTags({
                          ThreadManagementProviderInstanceDisabledError: (disabledError) =>
                            Effect.logInfo(
                              "orchestration-v2.effect-worker.steer-follow-up-disabled",
                              {
                                threadId: effect.threadId,
                                messageId: message.id,
                                projectId: disabledError.projectId,
                                instanceId: disabledError.instanceId,
                              },
                            ),
                        }),
                      );
                  }),
                ),
                Effect.mapError(
                  (cause) =>
                    new OrchestrationEffectExecutionError({
                      effectId: effect.id,
                      effectType: effect.request.type,
                      cause,
                    }),
                ),
              );
          case "provider-turn.restart":
            return providerTurnControl
              .interruptAndAwaitTerminal({
                threadId: effect.threadId,
                providerSessionId: effect.request.providerSessionId,
                providerThreadId: effect.request.providerThreadId,
                providerTurnId: effect.request.providerTurnId,
                interruptedAttemptId: effect.request.interruptedAttemptId,
                ...(effect.request.sessionTransition?.type === "replace"
                  ? {
                      replacementProviderSessionId:
                        effect.request.sessionTransition.replacementProviderSessionId,
                    }
                  : {}),
              })
              .pipe(
                withExecutionTimeout(effect, PROVIDER_CONTROL_EFFECT_TIMEOUT),
                Effect.andThen(
                  effect.request.sessionTransition?.type === "replace"
                    ? providerSessions
                        .detach({
                          providerSessionId: effect.request.providerSessionId,
                          threadId: effect.threadId,
                          detail: "Selection change requires a provider session restart.",
                        })
                        .pipe(withExecutionTimeout(effect, PROVIDER_CONTROL_EFFECT_TIMEOUT))
                    : effect.request.sessionTransition?.type === "detach"
                      ? providerSessions
                          .detach({
                            providerSessionId: effect.request.providerSessionId,
                            threadId: effect.threadId,
                            detail: "Provider thread handoff replaced this session binding.",
                          })
                          .pipe(withExecutionTimeout(effect, PROVIDER_CONTROL_EFFECT_TIMEOUT))
                      : Effect.void,
                ),
                Effect.andThen(
                  // Failed interruption or detach must not report the old process stopped.
                  providerTurnStart.start({
                    threadId: effect.threadId,
                    runId: effect.request.runId,
                    willRetry,
                  }),
                ),
                settleStartingRunOnFinalFailure(effect, effect.request.runId, willRetry),
                Effect.mapError(
                  (cause) =>
                    new OrchestrationEffectExecutionError({
                      effectId: effect.id,
                      effectType: effect.request.type,
                      cause,
                    }),
                ),
              );
          case "runtime-request.respond": {
            const requestId = effect.request.requestId;
            return runtimeRequests
              .respond({
                threadId: effect.threadId,
                providerSessionId: effect.request.providerSessionId,
                requestId: effect.request.requestId,
                ...(effect.request.decision === undefined
                  ? {}
                  : { decision: effect.request.decision }),
                ...(effect.request.feedback === undefined
                  ? {}
                  : { feedback: effect.request.feedback }),
                ...(effect.request.answers === undefined
                  ? {}
                  : { answers: effect.request.answers }),
              })
              .pipe(
                withExecutionTimeout(effect),
                Effect.tapCause((cause) =>
                  willRetry || Cause.hasInterruptsOnly(cause)
                    ? Effect.void
                    : threads
                        .dispatch({
                          type: "runtime-request.delivery.fail",
                          commandId: CommandId.make(`${effect.commandId}:delivery-failed`),
                          threadId: effect.threadId,
                          requestId,
                        })
                        .pipe(
                          Effect.catchCause((recordCause) =>
                            Effect.logWarning("Failed to record answer delivery failure", {
                              effectId: effect.id,
                              cause: recordCause,
                            }),
                          ),
                        ),
                ),
                Effect.mapError(
                  (cause) =>
                    new OrchestrationEffectExecutionError({
                      effectId: effect.id,
                      effectType: effect.request.type,
                      cause,
                    }),
                ),
              );
          }
          case "provider-thread.rollback":
            return checkpointRollback
              .execute({
                threadId: effect.threadId,
                providerThreadId: effect.request.providerThreadId,
                checkpointId: effect.request.checkpointId,
                scopeId: effect.request.scopeId,
                requestId: effect.commandId,
                ...(effect.request.restoreFiles === undefined
                  ? {}
                  : { restoreFiles: effect.request.restoreFiles }),
              })
              .pipe(
                withExecutionTimeout(effect),
                Effect.tapCause((cause) =>
                  willRetry || Cause.hasInterruptsOnly(cause)
                    ? Effect.void
                    : threads
                        .dispatch({
                          type: "checkpoint.rollback.fail",
                          commandId: CommandId.make(`${effect.commandId}:rollback-failed`),
                          threadId: effect.threadId,
                          requestId: effect.commandId,
                          message: Option.match(Cause.findErrorOption(cause), {
                            onNone: () => CheckpointRollbackService.ROLLBACK_FAILED_MESSAGE,
                            onSome: (rollbackError) =>
                              isEffectExecutionTimeoutError(rollbackError)
                                ? CheckpointRollbackService.ROLLBACK_FAILED_MESSAGE
                                : CheckpointRollbackService.rollbackFailureClientMessage(
                                    rollbackError,
                                  ),
                          }),
                        })
                        .pipe(
                          Effect.catchCause((recordCause) =>
                            Effect.logWarning("Failed to record rollback failure", {
                              effectId: effect.id,
                              cause: recordCause,
                            }),
                          ),
                        ),
                ),
                Effect.mapError(
                  (cause) =>
                    new OrchestrationEffectExecutionError({
                      effectId: effect.id,
                      effectType: effect.request.type,
                      cause,
                    }),
                ),
              );
          case "checkpoint.capture":
            return runFinalization
              .finalize({
                threadId: effect.threadId,
                runId: effect.request.runId,
                scopeId: effect.request.scopeId,
              })
              .pipe(
                // Completion bookkeeping must survive a missed live run update, including capture retries.
                Effect.andThen(
                  threads.recoverDelegatedTask(effect.threadId, {
                    completedRunId: effect.request.runId,
                  }),
                ),
                withExecutionTimeout(effect),
                Effect.mapError(
                  (cause) =>
                    new OrchestrationEffectExecutionError({
                      effectId: effect.id,
                      effectType: effect.request.type,
                      cause,
                    }),
                ),
              );
          case "scheduled-tasks.cleanup":
            return resourceCleanup.cleanupScheduledTasks(effect.threadId).pipe(
              withExecutionTimeout(effect),
              Effect.mapError(
                (cause) =>
                  new OrchestrationEffectExecutionError({
                    effectId: effect.id,
                    effectType: effect.request.type,
                    cause,
                  }),
              ),
            );
          // Archive and delete queue this one per-thread teardown, so it also releases the
          // thread's device claims; the devices stay booted for other threads.
          case "terminal.cleanup":
            return Effect.partition(
              [
                resourceCleanup.cleanupTerminals(effect.threadId),
                resourceCleanup.cleanupDevices(effect.threadId),
              ],
              (cleanup) => cleanup,
            ).pipe(
              Effect.flatMap(([, [failure]]) =>
                failure === undefined ? Effect.void : Effect.fail(failure),
              ),
              withExecutionTimeout(effect),
              Effect.mapError(
                (cause) =>
                  new OrchestrationEffectExecutionError({
                    effectId: effect.id,
                    effectType: effect.request.type,
                    cause,
                  }),
              ),
            );
          case "preview.cleanup":
            return resourceCleanup.cleanupPreviews(effect.threadId).pipe(
              withExecutionTimeout(effect),
              Effect.mapError(
                (cause) =>
                  new OrchestrationEffectExecutionError({
                    effectId: effect.id,
                    effectType: effect.request.type,
                    cause,
                  }),
              ),
            );
          case "attachment.cleanup": {
            const request = effect.request;
            return Effect.gen(function* () {
              // Another message or answer may share the file, or a stale queued edit may restore it.
              const referenced = new Set(
                request.skipReferenced
                  ? yield* projectionStore.getThreadAttachmentIds(effect.threadId, {
                      includeShownByLiveFork: true,
                    })
                  : [],
              );
              yield* resourceCleanup.cleanupAttachments(
                request.attachmentIds.filter((id) => !referenced.has(id)),
              );
            }).pipe(
              withExecutionTimeout(effect),
              Effect.mapError(
                (cause) =>
                  new OrchestrationEffectExecutionError({
                    effectId: effect.id,
                    effectType: effect.request.type,
                    cause,
                  }),
              ),
            );
          }
          case "thread-content.purge":
            return projectionMaintenance.purgeDeletedThread(effect.threadId).pipe(
              Effect.asVoid,
              withExecutionTimeout(effect),
              Effect.mapError(
                (cause) =>
                  new OrchestrationEffectExecutionError({
                    effectId: effect.id,
                    effectType: effect.request.type,
                    cause,
                  }),
              ),
            );
          case "thread-title.generate":
            return threadTitleRegeneration
              .execute({
                threadId: effect.threadId,
                requestId: effect.commandId,
                kind: effect.request.kind,
              })
              .pipe(
                withExecutionTimeout(effect),
                Effect.mapError(
                  (cause) =>
                    new OrchestrationEffectExecutionError({
                      effectId: effect.id,
                      effectType: effect.request.type,
                      cause,
                    }),
                ),
              );
          case "delegated-tasks.stop":
            return threads
              .stopDelegatedTasks({
                threadId: effect.threadId,
                commandId: effect.commandId,
                reason: effect.request.reason,
              })
              .pipe(
                withExecutionTimeout(effect),
                Effect.mapError(
                  (cause) =>
                    new OrchestrationEffectExecutionError({
                      effectId: effect.id,
                      effectType: effect.request.type,
                      cause,
                    }),
                ),
              );
        }
      }),
    });
  }),
);

// Running effects block later work on their thread and hold global inFlight daemon permits
// without in-process lease reclamation, so every effect type needs an upper execution bound.
const DELEGATED_TASKS_STOP_TIMEOUT = Duration.seconds(30);
const PROVIDER_CONTROL_EFFECT_TIMEOUT = Duration.seconds(90);
const PROVIDER_STEER_EFFECT_TIMEOUT = Duration.minutes(2);
const PROVIDER_TURN_START_EFFECT_TIMEOUT = Duration.minutes(5);
const PROVIDER_TURN_START_FALLBACK_TIMEOUT = Duration.minutes(45);
const MAINTENANCE_EFFECT_TIMEOUT = Duration.minutes(3);
const CLEANUP_EFFECT_TIMEOUT = Duration.minutes(2);
const SETTLEMENT_GRACE_TIMEOUT = Duration.seconds(30);

function effectExecutionTimeout(
  effectType: EffectOutbox.OrchestrationEffectV2["request"]["type"],
): Duration.Duration {
  switch (effectType) {
    case "delegated-tasks.stop":
      return DELEGATED_TASKS_STOP_TIMEOUT;
    case "provider-turn.interrupt":
    case "provider-session.detach":
    case "provider-session.apply-model-selection":
    case "provider-session.apply-thread-title":
    case "runtime-request.respond":
      return PROVIDER_CONTROL_EFFECT_TIMEOUT;
    case "provider-turn.steer":
      return PROVIDER_STEER_EFFECT_TIMEOUT;
    case "provider-turn.start":
    case "provider-turn.restart":
    case "provider-runtime.continue":
      return PROVIDER_TURN_START_EFFECT_TIMEOUT;
    case "checkpoint.capture":
    case "provider-thread.rollback":
    case "thread-title.generate":
      return MAINTENANCE_EFFECT_TIMEOUT;
    case "scheduled-tasks.cleanup":
    case "terminal.cleanup":
    case "preview.cleanup":
    case "attachment.cleanup":
    case "thread-content.purge":
      return CLEANUP_EFFECT_TIMEOUT;
  }
}

const isExecutionTimeout = (cause: Cause.Cause<unknown>) =>
  Cause.findErrorOption(cause).pipe(
    Option.exists(
      (error) =>
        isEffectExecutionTimeoutError(error) ||
        (isOrchestrationEffectExecutionError(error) && isEffectExecutionTimeoutError(error.cause)),
    ),
  );

const withExecutionTimeout =
  (
    effect: EffectOutbox.OrchestrationEffectV2,
    duration: Duration.Duration = effectExecutionTimeout(effect.request.type),
  ) =>
  <A, E, R>(execution: Effect.Effect<A, E, R>) =>
    execution.pipe(
      Effect.timeoutOrElse({
        duration,
        orElse: () => Effect.fail(makeEffectExecutionTimeoutError(effect, duration)),
      }),
    );

function workerFallbackTimeout(
  effectType: EffectOutbox.OrchestrationEffectV2["request"]["type"],
): Duration.Duration {
  switch (effectType) {
    // Exceeds synchronous worktreeSetup (30m) + provider startup (5m) + settlement grace so
    // legitimate >5m installs finish while still bounding unexpected hangs outside inner blocks.
    case "provider-turn.start":
    case "provider-turn.restart":
      return PROVIDER_TURN_START_FALLBACK_TIMEOUT;
    // Leave room for layerExecutor's inner timeout to run final-attempt settlement handlers.
    case "provider-runtime.continue":
    case "provider-session.detach":
    case "runtime-request.respond":
    case "provider-thread.rollback":
      return Duration.sum(effectExecutionTimeout(effectType), SETTLEMENT_GRACE_TIMEOUT);
    default:
      return effectExecutionTimeout(effectType);
  }
}

const boundExecution =
  (effect: EffectOutbox.OrchestrationEffectV2) =>
  (execution: Effect.Effect<void, OrchestrationEffectExecutionError>) => {
    const duration = workerFallbackTimeout(effect.request.type);
    return execution.pipe(
      Effect.timeoutOrElse({
        duration,
        orElse: () =>
          Effect.fail(
            new OrchestrationEffectExecutionError({
              effectId: effect.id,
              effectType: effect.request.type,
              cause: makeEffectExecutionTimeoutError(effect, duration),
            }),
          ),
      }),
    );
  };

export class OrchestrationEffectWorkerError extends Schema.TaggedError<OrchestrationEffectWorkerError>()(
  "OrchestrationEffectWorkerError",
  {
    operation: Schema.String,
    effectId: Schema.optional(Schema.String),
    cause: Schema.optional(Schema.Defect()),
  },
) {}

const isOrchestrationEffectWorkerError = Schema.is(OrchestrationEffectWorkerError);

// Only the claiming worker settles its row, and a running row blocks every later effect on its
// thread until the server restarts. onError masks interruption, so retries must restore it.
const isLockTimeout = (error: EffectOutbox.EffectOutboxError) =>
  SqlError.isSqlError(error.cause) && error.cause.reason._tag === "LockTimeoutError";
const lockRetrySchedule = Schedule.spaced(Duration.millis(100));
const retryWhileLocked = <A>(settlement: Effect.Effect<A, EffectOutbox.EffectOutboxError>) =>
  Effect.interruptible(
    Effect.retry(settlement, { schedule: lockRetrySchedule, while: isLockTimeout }),
  );

type ClaimFilter = Omit<Parameters<EffectOutbox.EffectOutboxV2Shape["claimNext"]>[0], "workerId">;

export interface OrchestrationEffectWorkerV2Shape {
  readonly awaitWork: Effect.Effect<void>;
  readonly awaitControlWork?: Effect.Effect<void>;
  readonly runOnce: (input?: {
    readonly maxRunningTitleGenerations?: number;
    readonly onlyEffectTypes?: ReadonlyArray<EffectOutbox.OrchestrationEffectRequestV2["type"]>;
  }) => Effect.Effect<boolean, OrchestrationEffectWorkerError>;
  readonly runRecoveryOnce: Effect.Effect<boolean, OrchestrationEffectWorkerError>;
  readonly nextClaimableAt: (input?: {
    readonly maxRunningTitleGenerations?: number;
    readonly onlyEffectTypes?: ReadonlyArray<EffectOutbox.OrchestrationEffectRequestV2["type"]>;
  }) => Effect.Effect<Option.Option<DateTime.Utc>, OrchestrationEffectWorkerError>;
  readonly drain: (maxEffects?: number) => Effect.Effect<number, OrchestrationEffectWorkerError>;
}

export class OrchestrationEffectWorkerV2 extends Context.Service<
  OrchestrationEffectWorkerV2,
  OrchestrationEffectWorkerV2Shape
>()("t3/orchestration-v2/EffectWorker/OrchestrationEffectWorkerV2") {}

export interface OrchestrationEffectWorkerOptions {
  readonly workerId?: string;
  readonly maxAttempts?: number;
}

export const layerWithOptions = (
  options: OrchestrationEffectWorkerOptions = {},
): Layer.Layer<
  OrchestrationEffectWorkerV2,
  never,
  EffectOutbox.EffectOutboxV2 | OrchestrationEffectExecutorV2
> =>
  Layer.effect(
    OrchestrationEffectWorkerV2,
    Effect.gen(function* () {
      const outbox = yield* EffectOutbox.EffectOutboxV2;
      const executor = yield* OrchestrationEffectExecutorV2;
      const workerId = options.workerId ?? `orchestration-v2:${process.pid}`;
      const maxAttempts = Math.max(1, options.maxAttempts ?? 5);
      // Cap persistent non-ProviderTurnStartError retries for starting runs so a stuck DB/defect
      // cannot wedge a thread's outbox lane indefinitely.
      const maxStartingRunAttempts = maxAttempts * 3;
      const wasCancelled = (effectId: string) =>
        outbox.get(effectId).pipe(
          Effect.map(
            Option.match({
              onNone: () => false,
              onSome: (effect) => effect.status === "cancelled",
            }),
          ),
        );
      const requeueClaim = (
        effect: EffectOutbox.OrchestrationEffectV2,
        cause: Cause.Cause<unknown>,
      ) =>
        Cause.hasInterruptsOnly(cause)
          ? Effect.void
          : outbox
              .retry({
                effectId: effect.id,
                workerId,
                error: `Worker failed before settling the claimed effect: ${Cause.pretty(cause)}`,
                delayMs: 0,
              })
              .pipe(
                retryWhileLocked,
                Effect.flatMap((requeued) =>
                  requeued
                    ? Effect.logWarning("Requeued effect after unexpected worker failure", {
                        effectId: effect.id,
                        effectType: effect.request.type,
                      })
                    : Effect.logWarning("Could not requeue effect after worker lost its lease", {
                        effectId: effect.id,
                        effectType: effect.request.type,
                      }),
                ),
                Effect.catchCause((requeueCause) =>
                  Effect.logError("Failed to requeue effect after unexpected worker failure", {
                    effectId: effect.id,
                    effectType: effect.request.type,
                    error: Cause.pretty(requeueCause),
                  }),
                ),
              );
      const terminalizeClaim = (
        effect: EffectOutbox.OrchestrationEffectV2,
        cause: Cause.Cause<unknown>,
      ) => {
        if (Cause.hasInterruptsOnly(cause)) return Effect.void;
        return outbox
          .fail({
            effectId: effect.id,
            workerId,
            error: `Worker failed to settle a process-bound effect after execution started: ${Cause.pretty(cause)}`,
          })
          .pipe(
            retryWhileLocked,
            Effect.flatMap((failed) =>
              failed
                ? Effect.logError("Terminalized process-bound effect after settlement failure", {
                    effectId: effect.id,
                    effectType: effect.request.type,
                  })
                : Effect.logWarning(
                    "Could not terminalize process-bound effect after worker lost its lease",
                    {
                      effectId: effect.id,
                      effectType: effect.request.type,
                    },
                  ),
            ),
            Effect.catchCause((failCause) =>
              Effect.logError(
                "Failed to terminalize process-bound effect after settlement failure",
                {
                  effectId: effect.id,
                  effectType: effect.request.type,
                  error: Cause.pretty(failCause),
                },
              ),
            ),
          );
      };
      const recoverPostSuccessSettlement = (
        effect: EffectOutbox.OrchestrationEffectV2,
        cause: Cause.Cause<unknown>,
      ) =>
        EffectOutbox.REPLAY_SAFE_EFFECT_TYPES_AFTER_PROCESS_LOSS.some(
          (effectType) => effectType === effect.request.type,
        )
          ? requeueClaim(effect, cause)
          : terminalizeClaim(effect, cause);

      // The worker probes for work repeatedly, including when the outbox is empty.
      const runOnce = Effect.fnUntraced(
        function* (filter: ClaimFilter = {}) {
          const claimExit = yield* Effect.exit(outbox.claimNext({ workerId, ...filter }));
          yield* increment(orchestrationEffectClaimsTotal, {
            result: Exit.isFailure(claimExit)
              ? "error"
              : Option.isNone(claimExit.value)
                ? "empty"
                : "claimed",
          });
          if (Exit.isFailure(claimExit)) return yield* Effect.failCause(claimExit.cause);
          const claimed = claimExit.value;
          if (Option.isNone(claimed)) {
            return false;
          }
          const effect = claimed.value;
          // Arm cancellation before rereading durable state to close the read-to-registration race.
          const cancellation = outbox
            .awaitCancellation(effect.id)
            .pipe(Effect.as("cancelled" as const));
          const cancelledBeforeExecution = yield* Effect.gen(function* () {
            const claimedAt = DateTime.toEpochMillis(yield* DateTime.now);
            const eligibleAt = Math.max(
              DateTime.toEpochMillis(DateTime.makeUnsafe(effect.createdAt)),
              DateTime.toEpochMillis(DateTime.makeUnsafe(effect.availableAt)),
            );
            yield* Metric.update(
              Metric.withAttributes(
                orchestrationEffectQueueWait,
                metricAttributes({ effect_type: effect.request.type }),
              ),
              Duration.millis(Math.max(0, claimedAt - eligibleAt)),
            );
            // Recheck durable cancellation after registering the Deferred; cancellation may have committed after claim.
            if (yield* wasCancelled(effect.id)) {
              yield* outbox.clearCancellation(effect.id);
              return true;
            }
            return false;
          }).pipe(
            Effect.onError((cause) =>
              requeueClaim(effect, cause).pipe(
                Effect.ensuring(outbox.clearCancellation(effect.id)),
              ),
            ),
          );
          if (cancelledBeforeExecution) return true;

          const execution = executor
            .execute(effect, { willRetry: effect.attemptCount < maxAttempts })
            .pipe(boundExecution(effect), Effect.as("executed" as const));
          const exit = yield* Effect.exit(Effect.raceFirst(execution, cancellation)).pipe(
            Effect.ensuring(outbox.clearCancellation(effect.id)),
          );
          if (Exit.isSuccess(exit) && exit.value === "cancelled") {
            return true;
          }
          if (Exit.isSuccess(exit)) {
            return yield* Effect.gen(function* () {
              const completed = yield* outbox.succeed({ effectId: effect.id, workerId });
              if (!completed) {
                if (yield* wasCancelled(effect.id)) return true;
                return yield* new OrchestrationEffectWorkerError({
                  operation: "complete",
                  effectId: effect.id,
                  cause: "The worker no longer owns the effect lease.",
                });
              }
              return true;
            }).pipe(Effect.onError((cause) => recoverPostSuccessSettlement(effect, cause)));
          }

          const error = Cause.pretty(exit.cause);
          const nonRetryable = isNonRetryableProviderTurnControlFailure(effect.request.type, error);
          // Steer adapters do not deduplicate by messageId, so retrying a timed-out steer risks
          // injecting duplicate prompts into the active turn.
          const failWithoutRetry =
            effect.request.type === "provider-turn.steer" && isExecutionTimeout(exit.cause);
          yield* Effect.logWarning("Orchestration effect execution failed", {
            effectId: effect.id,
            effectType: effect.request.type,
            attemptCount: effect.attemptCount,
            nonRetryable,
            failWithoutRetry,
            error,
          });
          const willFail =
            !nonRetryable &&
            (failWithoutRetry ||
              (effect.attemptCount >= maxAttempts &&
                (!ownsStartingRun(effect.request) ||
                  cannotSettleRun(exit.cause) ||
                  effect.attemptCount >= maxStartingRunAttempts)));
          if (
            willFail &&
            ownsStartingRun(effect.request) &&
            Cause.hasInterruptsOnly(exit.cause) &&
            !(yield* wasCancelled(effect.id))
          ) {
            yield* (
              executor.settleFinalStartingRunFailure?.(effect, exit.cause) ?? Effect.void
            ).pipe(Effect.ignoreCause);
          }
          const updated = nonRetryable
            ? yield* outbox
                .succeed({ effectId: effect.id, workerId })
                .pipe(Effect.onError((cause) => terminalizeClaim(effect, cause)))
            : willFail
              ? yield* outbox
                  .fail({ effectId: effect.id, workerId, error })
                  .pipe(Effect.onError((cause) => terminalizeClaim(effect, cause)))
              : yield* outbox
                  .retry({
                    effectId: effect.id,
                    workerId,
                    error,
                    delayMs: Math.min(30_000, 100 * 2 ** Math.max(0, effect.attemptCount - 1)),
                  })
                  .pipe(Effect.onError((cause) => requeueClaim(effect, cause)));
          if (!updated) {
            if (yield* wasCancelled(effect.id)) return true;
            return yield* new OrchestrationEffectWorkerError({
              operation: "reschedule",
              effectId: effect.id,
              cause: "The worker no longer owns the effect lease.",
            });
          }
          return true;
        },
        (effect, _filter?: ClaimFilter) =>
          effect.pipe(
            Effect.mapError((cause) =>
              isOrchestrationEffectWorkerError(cause)
                ? cause
                : new OrchestrationEffectWorkerError({ operation: "run", cause }),
            ),
          ),
      );

      return OrchestrationEffectWorkerV2.of({
        awaitWork: outbox.awaitAvailable,
        awaitControlWork: outbox.awaitControlAvailable ?? outbox.awaitAvailable,
        runOnce,
        runRecoveryOnce: runOnce({ excludeRestartContinuations: true }),
        // Idle workers poll this; a span per poll would bury useful traces.
        nextClaimableAt: Effect.fnUntraced(
          function* (input) {
            return yield* outbox.nextClaimableAt(input);
          },
          Effect.mapError(
            (cause) =>
              new OrchestrationEffectWorkerError({
                operation: "next-claimable",
                cause,
              }),
          ),
        ),
        drain: Effect.fn("EffectWorker.drain")(function* (maxEffects = Number.MAX_SAFE_INTEGER) {
          let completed = 0;
          while (completed < maxEffects && (yield* runOnce())) {
            completed += 1;
          }
          return completed;
        }),
      });
    }),
  );

export const layer = layerWithOptions();

export interface OrchestrationEffectDaemonOptions {
  readonly concurrency?: number;
  readonly livenessPollIntervalMs?: number;
}

const DEFAULT_EFFECT_WORKER_CONCURRENCY = 4;
const DEFAULT_EFFECT_WORKER_LIVENESS_POLL_INTERVAL_MS = 30_000;
// A provider request can go unanswered indefinitely. After this wait the slot claims other work
// while the execution keeps its running row (which blocks its own thread) and settles it later.
const EFFECT_WORKER_SLOT_WAIT = Duration.seconds(30);
const CONTROL_PLANE_EFFECT_TYPES = EffectOutbox.CONTROL_PLANE_EFFECT_TYPES;

export const runDaemonWithOptions = (options: OrchestrationEffectDaemonOptions = {}) =>
  Effect.scoped(
    Effect.gen(function* () {
      const worker = yield* OrchestrationEffectWorkerV2;
      const scope = yield* Effect.scope;
      const requestedConcurrency = options.concurrency ?? DEFAULT_EFFECT_WORKER_CONCURRENCY;
      const concurrency = Number.isFinite(requestedConcurrency)
        ? Math.max(1, Math.floor(requestedConcurrency))
        : DEFAULT_EFFECT_WORKER_CONCURRENCY;
      const requestedLivenessPollIntervalMs =
        options.livenessPollIntervalMs ?? DEFAULT_EFFECT_WORKER_LIVENESS_POLL_INTERVAL_MS;
      const livenessPollIntervalMs = Number.isFinite(requestedLivenessPollIntervalMs)
        ? Math.max(1, Math.floor(requestedLivenessPollIntervalMs))
        : DEFAULT_EFFECT_WORKER_LIVENESS_POLL_INTERVAL_MS;
      // Title generation can run for minutes; leave at least one worker free for turn work.
      const claimLimits = concurrency > 1 ? { maxRunningTitleGenerations: concurrency - 1 } : {};
      const controlClaimLimits = { onlyEffectTypes: CONTROL_PLANE_EFFECT_TYPES };
      // Bound concurrent in-flight attempts when slow effects outlast EFFECT_WORKER_SLOT_WAIT.
      const inFlight = yield* Semaphore.make(concurrency * 4);
      // Reserve a dedicated lane so slow turn starts/setups cannot starve Stop, approvals, or detaches.
      const controlInFlight = yield* Semaphore.make(Math.max(4, concurrency * 2));
      // Notifications wake promptly; availableAt persists retry timing, and liveness polling recovers missed wakeups.
      // Worker loops run indefinitely across many poll iterations; tracing the loop itself would span the process lifetime.
      const makeWorkerLoop = Effect.fnUntraced(function* (
        laneInFlight: Semaphore.Semaphore,
        laneClaimLimits: {
          readonly maxRunningTitleGenerations?: number;
          readonly onlyEffectTypes?: ReadonlyArray<
            EffectOutbox.OrchestrationEffectRequestV2["type"]
          >;
        },
        laneAwaitWork: Effect.Effect<void>,
      ) {
        while (true) {
          const attempt = yield* Effect.uninterruptibleMask((restore) =>
            restore(laneInFlight.take(1)).pipe(
              Effect.andThen(
                worker.runOnce(laneClaimLimits).pipe(
                  Effect.map((worked) => (worked ? ("worked" as const) : ("idle" as const))),
                  Effect.catchCause((cause) =>
                    Effect.logWarning("Orchestration effect worker failed", cause).pipe(
                      Effect.as("failed" as const),
                    ),
                  ),
                  Effect.ensuring(laneInFlight.release(1)),
                  Effect.forkIn(scope),
                ),
              ),
            ),
          );
          const outcome = yield* Fiber.join(attempt).pipe(
            Effect.timeoutOption(EFFECT_WORKER_SLOT_WAIT),
            Effect.map(Option.getOrElse(() => "worked" as const)),
          );
          if (outcome === "worked") {
            yield* Effect.yieldNow;
            continue;
          }
          if (outcome === "failed") {
            // Failed claims can leave overdue rows; cool off instead of rescheduling at the one-millisecond floor.
            yield* Effect.sleep(Duration.millis(Math.min(1_000, livenessPollIntervalMs)));
            continue;
          }

          const nextClaimableAt = yield* worker
            .nextClaimableAt(laneClaimLimits)
            .pipe(
              Effect.catchCause((cause) =>
                Effect.logWarning(
                  "Failed to read the next orchestration effect deadline",
                  cause,
                ).pipe(Effect.as(Option.none<DateTime.Utc>())),
              ),
            );
          const now = DateTime.toEpochMillis(yield* DateTime.now);
          const sleepMs = Option.match(nextClaimableAt, {
            onNone: () => livenessPollIntervalMs,
            onSome: (availableAt) => {
              const untilAvailable = DateTime.toEpochMillis(availableAt) - now;
              return Math.min(livenessPollIntervalMs, untilAvailable > 0 ? untilAvailable : 25);
            },
          });
          yield* Effect.raceFirst(
            laneAwaitWork.pipe(Effect.as("notified" as const)),
            Effect.sleep(Duration.millis(sleepMs)).pipe(Effect.as("scheduled" as const)),
          );
        }
      });

      const generalWorker = makeWorkerLoop(inFlight, claimLimits, worker.awaitWork);
      const controlWorker = makeWorkerLoop(
        controlInFlight,
        controlClaimLimits,
        worker.awaitControlWork ?? worker.awaitWork,
      );

      return yield* Effect.all(
        [...Array.from({ length: concurrency }, () => generalWorker), controlWorker],
        {
          concurrency: "unbounded",
          discard: true,
        },
      );
    }),
  );

export const runDaemon = runDaemonWithOptions();
