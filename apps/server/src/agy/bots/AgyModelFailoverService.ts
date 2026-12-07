import {
  CommandId,
  MessageId,
  type AgyFailoverTrigger,
  type ModelSelection,
  type OrchestrationV2Run,
  type OrchestrationV2TurnItem,
  type ThreadId,
} from "@t3tools/contracts";
import { modelSelectionCommandType } from "@t3tools/shared/model";
import * as Context from "effect/Context";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Ref from "effect/Ref";
import * as Stream from "effect/Stream";

import * as BotService from "../../bots/BotService.ts";
import * as EventSink from "../../orchestration-v2/EventSink.ts";
import * as ProjectionStore from "../../orchestration-v2/ProjectionStore.ts";
import * as ThreadManagementService from "../../orchestration-v2/ThreadManagementService.ts";
import { forkParked } from "../../serverActivation.ts";
import * as AgyBotPresenceService from "./AgyBotPresenceService.ts";
import * as AgyBotProfileService from "./AgyBotProfileService.ts";
import { classifyFailoverError } from "./failoverClassifier.ts";

export { classifyFailoverError };

const SIDE_EFFECT_ITEM_TYPES: ReadonlySet<OrchestrationV2TurnItem["type"]> = new Set([
  "file_change",
  "command_execution",
  "dynamic_tool",
  "thread_created",
  "subagent",
]);

export type AgyFailoverOutcome =
  | { readonly status: "ignored"; readonly reason: string }
  | {
      readonly status: "dispatched";
      readonly trigger: AgyFailoverTrigger;
      readonly targetSelection: ModelSelection;
      readonly mode: "retry_original" | "continuation";
      readonly switchCommandType: "thread.model-selection.set" | "provider.switch";
    }
  | {
      readonly status: "blocked";
      readonly trigger: AgyFailoverTrigger;
      readonly reason: string;
    }
  | {
      readonly status: "exhausted";
      readonly trigger: AgyFailoverTrigger;
      readonly attemptedCount: number;
    };

function describeCompletedSideEffects(
  turnItems: ReadonlyArray<OrchestrationV2TurnItem>,
  runId: OrchestrationV2Run["id"],
): ReadonlyArray<string> {
  const executed: Array<string> = [];
  for (const item of turnItems) {
    if (item.runId !== runId) continue;
    if (!SIDE_EFFECT_ITEM_TYPES.has(item.type)) continue;
    if (item.status === "pending") continue;
    if (item.type === "file_change") {
      executed.push(`file_change(${item.fileName})`);
    } else if (item.type === "command_execution") {
      executed.push(`command(${item.input.trim().slice(0, 60)})`);
    } else if (item.type === "dynamic_tool") {
      executed.push(`tool(${item.toolName ?? item.title ?? "unknown"})`);
    } else if (item.type === "thread_created") {
      executed.push(`thread_created(${item.targetThreadId})`);
    } else if (item.type === "subagent") {
      executed.push(`subagent(${item.subagentId})`);
    }
  }
  return executed;
}

function modelLabel(selection: Pick<ModelSelection, "instanceId" | "model">): string {
  return `${selection.instanceId}/${selection.model}`;
}

interface FailoverTrackingState {
  /** Maps `${threadId}::${originUserMessageId}` -> Set of attempted model keys. */
  readonly attemptedByOrigin: Map<string, Set<string>>;
  /** Maps a failover continuation messageId -> root originUserMessageId. */
  readonly continuationToOrigin: Map<string, MessageId>;
  /** Deduplicates processing per failed runId. */
  readonly processedRunIds: Set<string>;
}

export class AgyModelFailoverService extends Context.Service<
  AgyModelFailoverService,
  {
    readonly handleFailedRun: (run: OrchestrationV2Run) => Effect.Effect<AgyFailoverOutcome>;
    readonly handleCompletedRun: (run: OrchestrationV2Run) => Effect.Effect<void>;
    readonly getAttemptedModels: (
      threadId: ThreadId,
      originUserMessageId: MessageId,
    ) => Effect.Effect<ReadonlyArray<string>>;
  }
>()("t3/agy/bots/AgyModelFailoverService") {}

const make = Effect.gen(function* () {
  const eventSink = yield* EventSink.EventSinkV2;
  const random = yield* SecureRandom.SecureRandom;
  const projections = yield* ProjectionStore.ProjectionStoreV2;
  const threadManagement = yield* ThreadManagementService.ThreadManagementService;
  const bots = yield* BotService.BotService;
  const profiles = yield* AgyBotProfileService.AgyBotProfileService;
  const presenceOption = yield* Effect.serviceOption(AgyBotPresenceService.AgyBotPresenceService);

  const trackingRef = yield* Ref.make<FailoverTrackingState>({
    attemptedByOrigin: new Map(),
    continuationToOrigin: new Map(),
    processedRunIds: new Set(),
  });

  const originKey = (threadId: ThreadId, originUserMessageId: MessageId): string =>
    `${threadId}::${originUserMessageId}`;

  const resolveOriginMessageId = (
    state: FailoverTrackingState,
    threadId: ThreadId,
    messageId: MessageId,
  ): MessageId => {
    let cursor = messageId;
    const seen = new Set<string>();
    while (!seen.has(cursor)) {
      seen.add(cursor);
      const parent = state.continuationToOrigin.get(`${threadId}::${cursor}`);
      if (parent === undefined) break;
      cursor = parent;
    }
    return cursor;
  };

  const setPresenceFailover = (
    botId: Parameters<typeof profiles.getProfile>[0],
    active: boolean,
    label?: string | null,
  ) =>
    Option.match(presenceOption, {
      onNone: () => Effect.void,
      onSome: (presence) => presence.setFailoverActive(botId, active, label),
    });

  const setPresenceBlocked = (
    botId: Parameters<typeof profiles.getProfile>[0],
    reason: string | null,
  ) =>
    Option.match(presenceOption, {
      onNone: () => Effect.void,
      onSome: (presence) => presence.setBlockedReason(botId, reason),
    });

  const handleFailedRun = Effect.fn("AgyModelFailoverService.handleFailedRun")(function* (
    run: OrchestrationV2Run,
  ): Effect.fn.Return<AgyFailoverOutcome> {
    if (run.status !== "failed") {
      return { status: "ignored", reason: "run_not_failed" };
    }

    const alreadyProcessed = yield* Ref.modify(trackingRef, (state) => {
      if (state.processedRunIds.has(run.id)) return [true, state] as const;
      const processedRunIds = new Set(state.processedRunIds);
      processedRunIds.add(run.id);
      if (processedRunIds.size > 2048) {
        const oldest = processedRunIds.values().next().value;
        if (oldest !== undefined) processedRunIds.delete(oldest);
      }
      return [false, { ...state, processedRunIds }] as const;
    });
    if (alreadyProcessed) {
      return { status: "ignored", reason: "already_processed" };
    }

    const bot = yield* bots.threadOwner(run.threadId).pipe(Effect.orElseSucceed(() => null));
    if (bot === null || bot.archivedAt !== null) {
      return { status: "ignored", reason: "not_bot_thread" };
    }

    const profile = yield* profiles.getProfile(bot.id).pipe(Effect.orElseSucceed(() => null));
    if (
      profile === null ||
      !profile.autoFailoverEnabled ||
      profile.fallbackModelChain.length === 0
    ) {
      return { status: "ignored", reason: "failover_disabled" };
    }

    const shell = yield* projections
      .getThreadShell(run.threadId)
      .pipe(Effect.orElseSucceed(() => null));
    if (shell === null || shell.archivedAt !== null || shell.deletedAt !== null) {
      return { status: "ignored", reason: "thread_unavailable" };
    }
    if (shell.activeRunId !== null && shell.activeRunId !== run.id) {
      return { status: "ignored", reason: "newer_run_active" };
    }

    const records = yield* projections
      .getThreadRecords(run.threadId, ["messages", "turnItems"])
      .pipe(Effect.orElseSucceed(() => null));
    if (records === null) {
      return { status: "ignored", reason: "records_unavailable" };
    }

    const runErrorItems = records.turnItems.filter(
      (item): item is Extract<OrchestrationV2TurnItem, { type: "error" }> =>
        item.runId === run.id && item.type === "error",
    );
    const latestError = runErrorItems[runErrorItems.length - 1]?.failure;

    const trigger = classifyFailoverError({
      errorClass: latestError?.class ?? shell.lastErrorClass,
      message: latestError?.message ?? shell.lastError,
      code: latestError?.code ?? shell.lastErrorCode,
    });
    if (trigger === null) {
      return { status: "ignored", reason: "unclassified_error" };
    }

    const failedModelKey = AgyBotProfileService.modelSelectionKey(run.modelSelection);
    yield* profiles
      .recordModelCooldown(bot.id, run.modelSelection, profile.failoverCooldownSec)
      .pipe(Effect.ignore);

    const { originMessageId, attemptedSnapshot } = yield* Ref.modify(trackingRef, (state) => {
      const resolvedOrigin = resolveOriginMessageId(state, run.threadId, run.userMessageId);
      const key = originKey(run.threadId, resolvedOrigin);
      const attemptedByOrigin = new Map(state.attemptedByOrigin);
      const existing = new Set(attemptedByOrigin.get(key) ?? []);
      existing.add(failedModelKey);
      attemptedByOrigin.set(key, existing);
      return [
        { originMessageId: resolvedOrigin, attemptedSnapshot: new Set(existing) },
        { ...state, attemptedByOrigin },
      ] as const;
    });

    // At most fallbackModelChain.length failover dispatches per (threadId, originUserMessageId).
    const maxTotalAttempts = profile.fallbackModelChain.length + 1;
    if (attemptedSnapshot.size >= maxTotalAttempts) {
      yield* setPresenceFailover(bot.id, false, null);
      yield* setPresenceBlocked(
        bot.id,
        `All fallback models exhausted after ${trigger} (${attemptedSnapshot.size} attempts).`,
      );
      return {
        status: "exhausted",
        trigger,
        attemptedCount: attemptedSnapshot.size,
      };
    }

    let selected: ModelSelection | null = null;
    for (const candidate of profile.fallbackModelChain) {
      if (!candidate.triggerOn.includes(trigger)) continue;
      const candidateKey = AgyBotProfileService.modelSelectionKey(candidate.selection);
      if (attemptedSnapshot.has(candidateKey)) continue;
      if (yield* profiles.isModelInCooldown(bot.id, candidate.selection)) continue;
      selected = candidate.selection;
      break;
    }

    if (selected === null) {
      yield* setPresenceFailover(bot.id, false, null);
      yield* setPresenceBlocked(
        bot.id,
        `No eligible fallback model available for ${trigger} (candidates exhausted or in cooldown).`,
      );
      return {
        status: "exhausted",
        trigger,
        attemptedCount: attemptedSnapshot.size,
      };
    }

    const sideEffects = describeCompletedSideEffects(records.turnItems, run.id);
    if (sideEffects.length > 0 && profile.autonomyPolicy.level === "supervised") {
      const reason = `Turn failed mid-execution (${trigger}) after ${sideEffects.length} tool call(s); paused for human review to avoid duplicating side effects.`;
      yield* setPresenceFailover(bot.id, false, null);
      yield* setPresenceBlocked(bot.id, reason);
      return { status: "blocked", trigger, reason };
    }

    const originalMessage = records.messages.find((msg) => msg.id === originMessageId);
    const dispatchMode: "retry_original" | "continuation" =
      sideEffects.length === 0 && originalMessage !== undefined ? "retry_original" : "continuation";

    const nextText =
      dispatchMode === "retry_original"
        ? originalMessage!.text
        : `The previous model failed partway through (${trigger}) after executing: ${sideEffects.join(", ")}. Continue from where it stopped without repeating already-completed side effects.`;
    const nextAttachments =
      dispatchMode === "retry_original" ? [...originalMessage!.attachments] : [];

    const switchCommandType = modelSelectionCommandType(shell.providerInstanceId, selected);
    const nonce = yield* random.uuidV4().pipe(Effect.orDie);
    const switchCommandId = CommandId.make(`agy-failover-switch:${run.id}:${nonce}`);
    const dispatchCommandId = CommandId.make(`agy-failover-dispatch:${run.id}:${nonce}`);
    const nextMessageId = MessageId.make(`agy-failover-msg:${run.id}:${nonce}`);

    yield* threadManagement
      .dispatch({
        type: switchCommandType,
        commandId: switchCommandId,
        threadId: run.threadId,
        modelSelection: selected,
      })
      .pipe(
        Effect.catchCause((cause) =>
          Effect.logWarning("AgyModelFailoverService.switch-failed", {
            threadId: run.threadId,
            runId: run.id,
            cause,
          }),
        ),
      );

    const dispatched = yield* threadManagement
      .dispatch({
        type: "message.dispatch",
        commandId: dispatchCommandId,
        messageId: nextMessageId,
        threadId: run.threadId,
        text: nextText,
        attachments: nextAttachments,
        modelSelection: selected,
        manualContinuationOfRunId: run.id,
        dispatchMode: { type: "start_immediately" },
        createdBy: "agent",
        creationSource: "server",
      })
      .pipe(
        Effect.as(true),
        Effect.catchCause((cause) =>
          Effect.logWarning("AgyModelFailoverService.dispatch-failed", {
            threadId: run.threadId,
            runId: run.id,
            cause,
          }).pipe(Effect.as(false)),
        ),
      );

    if (!dispatched) {
      yield* setPresenceFailover(bot.id, false, null);
      yield* setPresenceBlocked(bot.id, `Failover dispatch failed after ${trigger}.`);
      return { status: "blocked", trigger, reason: "Failover dispatch failed." };
    }

    const selectedKey = AgyBotProfileService.modelSelectionKey(selected);
    yield* Ref.update(trackingRef, (state) => {
      const attemptedByOrigin = new Map(state.attemptedByOrigin);
      const key = originKey(run.threadId, originMessageId);
      const set = new Set(attemptedByOrigin.get(key) ?? []);
      set.add(selectedKey);
      attemptedByOrigin.set(key, set);

      const continuationToOrigin = new Map(state.continuationToOrigin);
      continuationToOrigin.set(`${run.threadId}::${nextMessageId}`, originMessageId);
      return { ...state, attemptedByOrigin, continuationToOrigin };
    });

    yield* setPresenceBlocked(bot.id, null);
    yield* setPresenceFailover(bot.id, true, modelLabel(selected));

    return {
      status: "dispatched",
      trigger,
      targetSelection: selected,
      mode: dispatchMode,
      switchCommandType,
    };
  });

  const handleCompletedRun = Effect.fn("AgyModelFailoverService.handleCompletedRun")(function* (
    run: OrchestrationV2Run,
  ) {
    if (run.status !== "completed") return;
    const bot = yield* bots.threadOwner(run.threadId).pipe(Effect.orElseSucceed(() => null));
    if (bot === null) return;
    yield* setPresenceFailover(bot.id, false, null);
    yield* setPresenceBlocked(bot.id, null);
  });

  const getAttemptedModels = Effect.fn("AgyModelFailoverService.getAttemptedModels")(function* (
    threadId: ThreadId,
    originUserMessageId: MessageId,
  ) {
    const state = yield* Ref.get(trackingRef);
    const set = state.attemptedByOrigin.get(originKey(threadId, originUserMessageId));
    return set === undefined ? [] : [...set];
  });

  yield* forkParked(
    Stream.runForEach(
      eventSink.stream({ eventTypes: ["run.updated"], bounded: false }),
      (stored) => {
        if (stored.event.type !== "run.updated") return Effect.void;
        const run = stored.event.payload;
        if (run.status === "failed") {
          return handleFailedRun(run).pipe(Effect.asVoid, Effect.ignoreCause);
        }
        if (run.status === "completed") {
          return handleCompletedRun(run).pipe(Effect.ignoreCause);
        }
        return Effect.void;
      },
    ).pipe(Effect.ignoreCause),
  );

  return AgyModelFailoverService.of({
    handleFailedRun,
    handleCompletedRun,
    getAttemptedModels,
  });
});

export const layer = Layer.effect(AgyModelFailoverService, make);
