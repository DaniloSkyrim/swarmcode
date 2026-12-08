import {
  AgySwarmApplyLearningsTargetSelection,
  BrowserProfileId,
  CommandId,
  MessageId,
  PreviewTabId,
  RuntimeRequestId,
  ThreadId,
  type AgyAuthHandoffReason,
  type AgyNeedsYouAuthHandoff,
  type AgyNeedsYouDeliverableRef,
  type AgyNeedsYouDelta,
  type AgyNeedsYouItem,
  type AgyNeedsYouItemActionInput,
  type AgyNeedsYouKind,
  type AgyNeedsYouMutationResult,
  type AgyNeedsYouPriority,
  type AgyNeedsYouQuestionOption,
  type AgyNeedsYouQuickAction,
  type AgyNeedsYouResolveInput,
  type AgyNeedsYouResolveResult,
  type AgyNeedsYouSnoozeInput,
  type AgyNeedsYouSource,
  type AgyNeedsYouStatus,
  type AgyNeedsYouSubscribeInput,
  type AgyOperationalBudget,
  type AgySwarmMemberName,
  type BotId,
  type ModelSelection,
  type OrchestrationV2DomainEvent,
  type OrchestrationV2RuntimeRequest,
} from "@t3tools/contracts";
import { modelSelectionCommandType } from "@t3tools/shared/model";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Queue from "effect/Queue";
import * as Ref from "effect/Ref";
import * as Schedule from "effect/Schedule";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";

import * as BotService from "../../bots/BotService.ts";
import * as BotStore from "../../bots/BotStore.ts";
import * as EventSink from "../../orchestration-v2/EventSink.ts";
import * as ProjectionStore from "../../orchestration-v2/ProjectionStore.ts";
import * as ThreadManagementService from "../../orchestration-v2/ThreadManagementService.ts";
import * as ServerBrowser from "../../preview/ServerBrowser.ts";
import { forkParked } from "../../serverActivation.ts";
import * as AgyDatabase from "../AgyDatabase.ts";
import * as AgyBotPresenceService from "../bots/AgyBotPresenceService.ts";
import * as AgyBotProfileService from "../bots/AgyBotProfileService.ts";
import * as AgyBotRunControlService from "../bots/AgyBotRunControlService.ts";
import * as AgyBotStructuredMemoryService from "../bots/AgyBotStructuredMemoryService.ts";
import * as AgyBudgetStore from "../bots/AgyBudgetStore.ts";
import * as AgyPlaybookVersionService from "../bots/AgyPlaybookVersionService.ts";
import * as AgySwarm from "../swarm/AgySwarm.ts";
import {
  applyConsolidationProposal,
  loadConsolidationProposalById,
} from "../swarm/swarmConsolidationCore.ts";
import { memberCurrentModelKey, modelSelectionKey } from "../swarm/swarmRecoveryCore.ts";

const decodeApplyLearningsTargets = Schema.decodeUnknownEffect(
  Schema.Array(AgySwarmApplyLearningsTargetSelection),
);

const DEFAULT_HANDOFF_TTL_MINUTES = 15;
const DEFAULT_POLL_INTERVAL_MS = 5_000;
const DEFAULT_DELTA_COALESCE_MS = 40;
const DEFAULT_HISTORY_LIMIT = 50;
const encodeJsonUnknown = Schema.encodeUnknownEffect(Schema.fromJsonString(Schema.Unknown));

export class AgyNeedsYouError extends Schema.TaggedError<AgyNeedsYouError>()("AgyNeedsYouError", {
  operation: Schema.String,
  itemId: Schema.optional(Schema.String),
  message: Schema.String,
  cause: Schema.optional(Schema.Defect()),
}) {}

export class AgyNeedsYouNotFoundError extends Schema.TaggedError<AgyNeedsYouNotFoundError>()(
  "AgyNeedsYouNotFoundError",
  {
    itemId: Schema.String,
  },
) {
  override get message(): string {
    return `Needs You item "${this.itemId}" was not found.`;
  }
}

export interface AgyNeedsYouWorkflowResumeMetadata {
  readonly botId: BotId;
  readonly playbookSlug: string;
  readonly version: number;
  readonly resumeFromStepId: string;
  readonly parameters: Readonly<Record<string, string>>;
  readonly previewTabId: PreviewTabId | null;
}

export interface AgyNeedsYouUpsertItemInput {
  readonly id?: string | undefined;
  readonly kind: AgyNeedsYouKind;
  readonly source: AgyNeedsYouSource;
  readonly priority: AgyNeedsYouPriority;
  readonly status?: AgyNeedsYouStatus | undefined;
  readonly botId?: BotId | null | undefined;
  readonly swarmId?: string | null | undefined;
  readonly memberName?: AgySwarmMemberName | null | undefined;
  readonly threadId?: ThreadId | null | undefined;
  readonly providerSessionId?: string | null | undefined;
  readonly requestId?: string | null | undefined;
  readonly title: string;
  readonly summary: string;
  readonly detail?: string | null | undefined;
  readonly authHandoff?: AgyNeedsYouAuthHandoff | null | undefined;
  readonly questionId?: string | null | undefined;
  readonly questionIds?: ReadonlyArray<string> | undefined;
  readonly questionOptions?: ReadonlyArray<AgyNeedsYouQuestionOption> | undefined;
  readonly deliverableRef?: AgyNeedsYouDeliverableRef | null | undefined;
  readonly quickActions?: ReadonlyArray<AgyNeedsYouQuickAction> | undefined;
  readonly snoozedUntil?: string | null | undefined;
  readonly expiresAt?: string | null | undefined;
  readonly workflowResume?: AgyNeedsYouWorkflowResumeMetadata | null | undefined;
}

export interface AgyRequestHumanHandoffInput {
  readonly botId?: BotId | null | undefined;
  readonly swarmId?: string | null | undefined;
  readonly memberName?: AgySwarmMemberName | null | undefined;
  readonly threadId?: ThreadId | null | undefined;
  readonly previewTabId?: PreviewTabId | null | undefined;
  readonly browserProfileId?: BrowserProfileId | null | undefined;
  readonly reason: AgyAuthHandoffReason;
  readonly url?: string | null | undefined;
  readonly instructions: string;
  readonly title?: string | undefined;
  readonly ttlMinutes?: number | undefined;
  readonly workflowResume?: AgyNeedsYouWorkflowResumeMetadata | null | undefined;
}

export interface AgyRequestHumanHandoffResult {
  readonly status: "paused_waiting_human";
  readonly handoffId: string;
  readonly itemId: string;
  readonly previewTabId: PreviewTabId | null;
  readonly browserProfileId: BrowserProfileId | null;
  readonly expiresAt: string;
}

export interface AgyNeedsYouOptions {
  readonly pollIntervalMs?: number | undefined;
  readonly deltaCoalesceMs?: number | undefined;
}

interface NeedsYouRow {
  readonly id: string;
  readonly kind: string;
  readonly source: string;
  readonly priority: string;
  readonly status: string;
  readonly bot_id: string | null;
  readonly swarm_id: string | null;
  readonly member_name: string | null;
  readonly thread_id: string | null;
  readonly provider_session_id: string | null;
  readonly request_id: string | null;
  readonly payload_json: string;
  readonly snoozed_until: string | null;
  readonly expires_at: string | null;
  readonly created_at: string;
  readonly updated_at: string;
}

interface StoredPayload {
  readonly title: string;
  readonly summary: string;
  readonly detail: string | null;
  readonly authHandoff: AgyNeedsYouAuthHandoff | null;
  readonly questionId?: string | null | undefined;
  readonly questionIds?: ReadonlyArray<string> | undefined;
  readonly questionOptions: ReadonlyArray<AgyNeedsYouQuestionOption>;
  readonly deliverableRef: AgyNeedsYouDeliverableRef | null;
  readonly quickActions: ReadonlyArray<AgyNeedsYouQuickAction>;
  readonly workflowResume?: AgyNeedsYouWorkflowResumeMetadata | null | undefined;
}

interface DecodedNeedsYouRow {
  readonly item: AgyNeedsYouItem;
  readonly workflowResume: AgyNeedsYouWorkflowResumeMetadata | null;
  readonly questionIds: ReadonlyArray<string>;
}

function parseRow(row: NeedsYouRow): DecodedNeedsYouRow {
  let payload: StoredPayload = {
    title: "Action required",
    summary: "",
    detail: null,
    authHandoff: null,
    questionId: null,
    questionIds: [],
    questionOptions: [],
    deliverableRef: null,
    quickActions: [],
    workflowResume: null,
  };
  try {
    const parsed = JSON.parse(row.payload_json) as Partial<StoredPayload>;
    const parsedQuestionIds = Array.isArray(parsed.questionIds)
      ? parsed.questionIds.filter(
          (entry): entry is string => typeof entry === "string" && entry.length > 0,
        )
      : [];
    const parsedQuestionId =
      typeof parsed.questionId === "string" && parsed.questionId.length > 0
        ? parsed.questionId
        : (parsedQuestionIds[0] ?? null);
    payload = {
      title: typeof parsed.title === "string" ? parsed.title.slice(0, 240) : "Action required",
      summary: typeof parsed.summary === "string" ? parsed.summary.slice(0, 2000) : "",
      detail: typeof parsed.detail === "string" ? parsed.detail.slice(0, 32768) : null,
      authHandoff: parsed.authHandoff ?? null,
      questionId: parsedQuestionId,
      questionIds:
        parsedQuestionIds.length > 0
          ? parsedQuestionIds
          : parsedQuestionId !== null
            ? [parsedQuestionId]
            : [],
      questionOptions: Array.isArray(parsed.questionOptions) ? parsed.questionOptions : [],
      deliverableRef: parsed.deliverableRef ?? null,
      quickActions: Array.isArray(parsed.quickActions) ? parsed.quickActions : [],
      workflowResume: parsed.workflowResume ?? null,
    };
  } catch {
    // Keep safe defaults if row payload was malformed.
  }

  return {
    item: {
      id: row.id,
      kind: row.kind as AgyNeedsYouKind,
      source: row.source as AgyNeedsYouSource,
      priority: row.priority as AgyNeedsYouPriority,
      status: row.status as AgyNeedsYouStatus,
      botId: row.bot_id as BotId | null,
      swarmId: row.swarm_id,
      memberName: row.member_name as AgySwarmMemberName | null,
      threadId: row.thread_id as ThreadId | null,
      providerSessionId: row.provider_session_id,
      requestId: row.request_id,
      title: payload.title,
      summary: payload.summary,
      detail: payload.detail,
      authHandoff: payload.authHandoff,
      ...(payload.questionId ? { questionId: payload.questionId } : {}),
      questionOptions: payload.questionOptions,
      deliverableRef: payload.deliverableRef,
      quickActions: payload.quickActions,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
      snoozedUntil: row.snoozed_until,
      expiresAt: row.expires_at,
    },
    workflowResume: payload.workflowResume ?? null,
    questionIds: payload.questionIds ?? [],
  };
}

function defaultQuickActionsForKind(kind: AgyNeedsYouKind): ReadonlyArray<AgyNeedsYouQuickAction> {
  switch (kind) {
    case "approval":
      return [
        { id: "approve", label: "Approve", style: "primary", actionType: "approve" },
        {
          id: "approve_session",
          label: "Approve for session",
          style: "secondary",
          actionType: "approve_session",
        },
        { id: "deny", label: "Deny", style: "destructive", actionType: "deny" },
      ];
    case "question":
      return [
        { id: "answer", label: "Answer", style: "primary", actionType: "answer" },
        { id: "dismiss", label: "Dismiss", style: "secondary", actionType: "dismiss" },
      ];
    case "auth_handoff":
      return [
        {
          id: "open_browser_takeover",
          label: "Take Over Browser",
          style: "primary",
          actionType: "open_browser_takeover",
        },
        {
          id: "resume_after_auth",
          label: "Done, Resume",
          style: "secondary",
          actionType: "resume_after_auth",
        },
        {
          id: "cancel_handoff",
          label: "Cancel",
          style: "destructive",
          actionType: "cancel_handoff",
        },
      ];
    case "failure_alert":
      return [
        { id: "retry", label: "Retry", style: "primary", actionType: "retry" },
        {
          id: "switch_fallback_model",
          label: "Switch Model",
          style: "secondary",
          actionType: "switch_fallback_model",
        },
        { id: "dismiss", label: "Dismiss", style: "destructive", actionType: "dismiss" },
      ];
    case "deliverable_review":
      return [{ id: "dismiss", label: "Mark Reviewed", style: "primary", actionType: "dismiss" }];
  }
}

const REASONING_EFFORT_OPTION_KEYS = [
  "reasoningEffort",
  "effort",
  "thought_level",
  "thinkingLevel",
] as const;
const REASONING_EFFORT_OPTION_KEY_SET = new Set<string>(REASONING_EFFORT_OPTION_KEYS);

function extractReasoningEffortFromOptions(options: unknown): string | undefined {
  if (options === undefined || options === null) return undefined;
  if (Array.isArray(options)) {
    for (const entry of options) {
      if (entry === null || typeof entry !== "object") continue;
      const record = entry as { readonly id?: unknown; readonly value?: unknown };
      if (
        typeof record.id === "string" &&
        REASONING_EFFORT_OPTION_KEY_SET.has(record.id) &&
        typeof record.value === "string" &&
        record.value.trim().length > 0
      ) {
        return record.value.trim();
      }
    }
    return undefined;
  }
  if (typeof options === "object") {
    const record = options as Record<string, unknown>;
    for (const key of REASONING_EFFORT_OPTION_KEYS) {
      const value = record[key];
      if (typeof value === "string" && value.trim().length > 0) {
        return value.trim();
      }
    }
  }
  return undefined;
}

interface ProfilePermitWaiter {
  readonly holderId: string;
  readonly deferred: Deferred.Deferred<void>;
  claimed: boolean;
  cancelled: boolean;
}

interface ProfilePermitQueue {
  holderHandoffId: string | null;
  readonly waiters: Array<ProfilePermitWaiter>;
}

interface SubscriberState {
  readonly includeHistory: boolean;
  readonly dirtyIds: Set<string>;
  readonly removedIds: Set<string>;
  readonly wakeQueue: Queue.Queue<void>;
}

export type WorkflowResumeHandler = (
  metadata: AgyNeedsYouWorkflowResumeMetadata,
) => Effect.Effect<void>;

export class AgyNeedsYouService extends Context.Service<
  AgyNeedsYouService,
  {
    readonly listItems: (options?: {
      readonly includeHistory?: boolean | undefined;
      readonly historyLimit?: number | undefined;
    }) => Effect.Effect<ReadonlyArray<AgyNeedsYouItem>, AgyNeedsYouError>;
    readonly getItem: (itemId: string) => Effect.Effect<AgyNeedsYouItem | null, AgyNeedsYouError>;
    readonly streamDeltas: (input?: AgyNeedsYouSubscribeInput) => Stream.Stream<AgyNeedsYouDelta>;
    readonly upsertItem: (
      input: AgyNeedsYouUpsertItemInput,
    ) => Effect.Effect<AgyNeedsYouItem, AgyNeedsYouError>;
    readonly requestHumanHandoff: (
      input: AgyRequestHumanHandoffInput,
    ) => Effect.Effect<AgyRequestHumanHandoffResult, AgyNeedsYouError>;
    readonly resolve: (
      input: AgyNeedsYouResolveInput,
    ) => Effect.Effect<AgyNeedsYouResolveResult, AgyNeedsYouError | AgyNeedsYouNotFoundError>;
    readonly snooze: (
      input: AgyNeedsYouSnoozeInput,
    ) => Effect.Effect<AgyNeedsYouMutationResult, AgyNeedsYouError | AgyNeedsYouNotFoundError>;
    readonly unsnooze: (
      input: AgyNeedsYouItemActionInput,
    ) => Effect.Effect<AgyNeedsYouMutationResult, AgyNeedsYouError | AgyNeedsYouNotFoundError>;
    readonly dismiss: (
      input: AgyNeedsYouItemActionInput,
    ) => Effect.Effect<AgyNeedsYouMutationResult, AgyNeedsYouError | AgyNeedsYouNotFoundError>;
    readonly reopen: (
      input: AgyNeedsYouItemActionInput,
    ) => Effect.Effect<AgyNeedsYouMutationResult, AgyNeedsYouError | AgyNeedsYouNotFoundError>;
    readonly processTimersNow: () => Effect.Effect<void>;
    readonly withBrowserProfileLock: <A, E, R>(
      profileId: string | null | undefined,
      effect: Effect.Effect<A, E, R>,
    ) => Effect.Effect<A, E, R>;
    readonly registerWorkflowResumeHandler: (handler: WorkflowResumeHandler) => Effect.Effect<void>;
    readonly markItemResolved?: (itemId: string) => Effect.Effect<boolean, AgyNeedsYouError>;
  }
>()("t3/agy/needsYou/AgyNeedsYouService") {}

const make = Effect.fn("AgyNeedsYouService.make")(function* (options?: AgyNeedsYouOptions) {
  const pollIntervalMs = options?.pollIntervalMs ?? DEFAULT_POLL_INTERVAL_MS;
  const deltaCoalesceMs = options?.deltaCoalesceMs ?? DEFAULT_DELTA_COALESCE_MS;

  const db = yield* AgyDatabase.AgyDatabase;
  const eventSink = yield* EventSink.EventSinkV2;
  const projections = yield* ProjectionStore.ProjectionStoreV2;
  const threadManagement = yield* ThreadManagementService.ThreadManagementService;
  const botStore = yield* BotStore.BotStore;
  const bots = yield* BotService.BotService;
  const profiles = yield* AgyBotProfileService.AgyBotProfileService;
  const budgetsOpt = yield* Effect.serviceOption(AgyBudgetStore.AgyBudgetStore);
  const browserOpt = yield* Effect.serviceOption(ServerBrowser.ServerBrowser);
  const presenceOpt = yield* Effect.serviceOption(AgyBotPresenceService.AgyBotPresenceService);
  const runControlOpt = yield* Effect.serviceOption(
    AgyBotRunControlService.AgyBotRunControlService,
  );
  const swarmOpt = yield* Effect.serviceOption(AgySwarm.AgySwarm);
  const structuredMemoryOpt = yield* Effect.serviceOption(
    AgyBotStructuredMemoryService.AgyBotStructuredMemoryService,
  );
  const playbookVersionsOpt = yield* Effect.serviceOption(
    AgyPlaybookVersionService.AgyPlaybookVersionService,
  );
  const random = yield* SecureRandom.SecureRandom;
  const serviceScope = yield* Effect.scope;
  const nextUuid = () => random.uuidV4().pipe(Effect.orDie);

  const seqRef = yield* Ref.make(0);
  const subscribersRef = yield* Ref.make<Set<SubscriberState>>(new Set());
  const workflowResumeHandlerRef = yield* Ref.make<WorkflowResumeHandler | null>(null);

  // Per-browserProfileId async mutex supporting long-lived handoff ownership across returns.
  const profileQueues = new Map<string, ProfilePermitQueue>();
  const handoffProfileKey = new Map<string, string>();

  const profileKeyOf = (profileId: string | null | undefined): string =>
    profileId && profileId.trim().length > 0 ? profileId.trim() : "__default__";

  const releaseProfilePermitSync = (holderId: string): Deferred.Deferred<void> | null => {
    const key = handoffProfileKey.get(holderId);
    handoffProfileKey.delete(holderId);
    if (key === undefined) return null;
    const state = profileQueues.get(key);
    if (state === undefined || state.holderHandoffId !== holderId) return null;
    while (state.waiters.length > 0) {
      const next = state.waiters.shift()!;
      if (next.cancelled) continue;
      // Transfer ownership directly to the next live waiter so no sentinel state can wedge the lock.
      next.claimed = true;
      state.holderHandoffId = next.holderId;
      handoffProfileKey.set(next.holderId, key);
      return next.deferred;
    }
    state.holderHandoffId = null;
    profileQueues.delete(key);
    return null;
  };

  const tryAcquireProfilePermitSync = (
    profileId: string | null | undefined,
    holderId: string,
  ):
    | { readonly acquired: true }
    | { readonly acquired: false; readonly currentHolderId: string } => {
    const key = profileKeyOf(profileId);
    let state = profileQueues.get(key);
    if (state === undefined) {
      state = { holderHandoffId: null, waiters: [] };
      profileQueues.set(key, state);
    }
    if (state.holderHandoffId === null || state.holderHandoffId === holderId) {
      state.holderHandoffId = holderId;
      handoffProfileKey.set(holderId, key);
      return { acquired: true };
    }
    return { acquired: false, currentHolderId: state.holderHandoffId };
  };

  const acquireProfilePermit = Effect.fn("AgyNeedsYouService.acquireProfilePermit")(function* (
    profileId: string | null | undefined,
    holderId: string,
  ) {
    const key = profileKeyOf(profileId);
    yield* Effect.uninterruptibleMask((restore) =>
      Effect.gen(function* () {
        const waiter = yield* Effect.sync((): ProfilePermitWaiter | null => {
          let state = profileQueues.get(key);
          if (state === undefined) {
            state = { holderHandoffId: null, waiters: [] };
            profileQueues.set(key, state);
          }
          if (state.holderHandoffId === null || state.holderHandoffId === holderId) {
            state.holderHandoffId = holderId;
            handoffProfileKey.set(holderId, key);
            return null;
          }
          const entry: ProfilePermitWaiter = {
            holderId,
            deferred: Deferred.makeUnsafe<void>(),
            claimed: false,
            cancelled: false,
          };
          state.waiters.push(entry);
          return entry;
        });
        if (waiter === null) return;
        yield* restore(Deferred.await(waiter.deferred)).pipe(
          Effect.onInterrupt(() =>
            Effect.gen(function* () {
              const nextToWake = yield* Effect.sync(() => {
                waiter.cancelled = true;
                const state = profileQueues.get(key);
                if (!waiter.claimed) {
                  if (state !== undefined) {
                    const idx = state.waiters.indexOf(waiter);
                    if (idx !== -1) state.waiters.splice(idx, 1);
                    if (state.holderHandoffId === null && state.waiters.length === 0) {
                      profileQueues.delete(key);
                    }
                  }
                  return null;
                }
                return releaseProfilePermitSync(holderId);
              });
              if (nextToWake !== null) {
                yield* Deferred.succeed(nextToWake, undefined).pipe(Effect.ignore);
              }
            }),
          ),
        );
      }),
    );
  });

  const releaseProfilePermit = Effect.fn("AgyNeedsYouService.releaseProfilePermit")(function* (
    holderId: string,
  ) {
    const nextDeferred = yield* Effect.sync(() => releaseProfilePermitSync(holderId));
    if (nextDeferred !== null) {
      yield* Deferred.succeed(nextDeferred, undefined).pipe(Effect.ignore);
    }
  });

  const withBrowserProfileLock = <A, E, R>(
    profileId: string | null | undefined,
    effect: Effect.Effect<A, E, R>,
  ): Effect.Effect<A, E, R> =>
    Effect.flatMap(nextUuid(), (uuid) => {
      const holderId = `lock:${uuid}`;
      return Effect.uninterruptibleMask((restore) =>
        Effect.gen(function* () {
          yield* restore(acquireProfilePermit(profileId, holderId));
          return yield* restore(effect).pipe(Effect.ensuring(releaseProfilePermit(holderId)));
        }),
      );
    });

  const refreshPresenceForBot = (botId: BotId | null) =>
    botId === null
      ? Effect.void
      : Option.match(presenceOpt, {
          onNone: () => Effect.void,
          onSome: (presence) => presence.refreshBot(botId).pipe(Effect.ignore),
        });

  const notifyChanged = Effect.fnUntraced(function* (itemId: string, removed = false) {
    const subs = yield* Ref.get(subscribersRef);
    for (const sub of subs) {
      if (removed) {
        sub.dirtyIds.delete(itemId);
        sub.removedIds.add(itemId);
      } else {
        sub.removedIds.delete(itemId);
        sub.dirtyIds.add(itemId);
      }
      Queue.offerUnsafe(sub.wakeQueue, undefined);
    }
  });

  const loadDecodedRow = Effect.fn("AgyNeedsYouService.loadDecodedRow")(function* (itemId: string) {
    const rows = yield* db.sql<NeedsYouRow>`
      SELECT * FROM agy_needs_you_items WHERE id = ${itemId} LIMIT 1
    `.pipe(
      Effect.mapError(
        (cause) =>
          new AgyNeedsYouError({
            operation: "loadRow",
            itemId,
            message: "Failed to load Needs You item.",
            cause,
          }),
      ),
    );
    const row = rows[0];
    return row === undefined ? null : parseRow(row);
  });

  const countOpenSummary = Effect.fn("AgyNeedsYouService.countOpenSummary")(function* () {
    const rows = yield* db.sql<{
      readonly priority: string;
      readonly count: number | bigint;
    }>`
      SELECT priority, COUNT(*) AS count
      FROM agy_needs_you_items
      WHERE status = 'open'
      GROUP BY priority
    `.pipe(Effect.orElseSucceed(() => []));
    let openCount = 0;
    let criticalCount = 0;
    for (const row of rows) {
      const n = Number(row.count);
      openCount += n;
      if (row.priority === "critical") criticalCount += n;
    }
    return { openCount, criticalCount };
  });

  const listItems = Effect.fn("AgyNeedsYouService.listItems")(function* (input?: {
    readonly includeHistory?: boolean | undefined;
    readonly historyLimit?: number | undefined;
  }) {
    const activeRows = yield* db.sql<NeedsYouRow>`
      SELECT *
      FROM agy_needs_you_items
      WHERE status IN ('open', 'snoozed')
      ORDER BY created_at DESC, id ASC
    `.pipe(
      Effect.mapError(
        (cause) =>
          new AgyNeedsYouError({
            operation: "listItems",
            message: "Failed to list Needs You items.",
            cause,
          }),
      ),
    );
    if (input?.includeHistory !== true) {
      return activeRows.map((row) => parseRow(row).item);
    }
    const historyLimit = Math.max(1, Math.min(200, input.historyLimit ?? DEFAULT_HISTORY_LIMIT));
    const historyRows = yield* db.sql<NeedsYouRow>`
      SELECT *
      FROM agy_needs_you_items
      WHERE status IN ('resolved', 'dismissed')
      ORDER BY updated_at DESC, id ASC
      LIMIT ${historyLimit}
    `.pipe(
      Effect.mapError(
        (cause) =>
          new AgyNeedsYouError({
            operation: "listHistoryItems",
            message: "Failed to list Needs You history items.",
            cause,
          }),
      ),
    );
    return [...activeRows, ...historyRows].map((row) => parseRow(row).item);
  });

  const getItem = Effect.fn("AgyNeedsYouService.getItem")(function* (itemId: string) {
    const decoded = yield* loadDecodedRow(itemId);
    return decoded?.item ?? null;
  });

  const persistRow = Effect.fn("AgyNeedsYouService.persistRow")(function* (
    item: AgyNeedsYouItem,
    workflowResume: AgyNeedsYouWorkflowResumeMetadata | null,
    questionIds?: ReadonlyArray<string>,
  ) {
    const effectiveQuestionIds =
      questionIds && questionIds.length > 0
        ? questionIds
        : item.questionId
          ? [item.questionId]
          : undefined;
    const payload: StoredPayload = {
      title: item.title,
      summary: item.summary,
      detail: item.detail,
      authHandoff: item.authHandoff,
      ...(item.questionId ? { questionId: item.questionId } : {}),
      ...(effectiveQuestionIds ? { questionIds: effectiveQuestionIds } : {}),
      questionOptions: item.questionOptions,
      deliverableRef: item.deliverableRef,
      quickActions: item.quickActions,
      ...(workflowResume === null ? {} : { workflowResume }),
    };
    const payloadJson = yield* encodeJsonUnknown(payload).pipe(
      Effect.mapError(
        (cause) =>
          new AgyNeedsYouError({
            operation: "persistRowEncode",
            itemId: item.id,
            message: "Failed to encode Needs You item payload.",
            cause,
          }),
      ),
    );
    const expiresAt = item.expiresAt ?? null;
    yield* db.sql`
      INSERT INTO agy_needs_you_items (
        id, kind, source, priority, status, bot_id, swarm_id, member_name,
        thread_id, provider_session_id, request_id, payload_json,
        snoozed_until, expires_at, created_at, updated_at
      ) VALUES (
        ${item.id}, ${item.kind}, ${item.source}, ${item.priority}, ${item.status},
        ${item.botId}, ${item.swarmId}, ${item.memberName},
        ${item.threadId}, ${item.providerSessionId}, ${item.requestId}, ${payloadJson},
        ${item.snoozedUntil}, ${expiresAt}, ${item.createdAt}, ${item.updatedAt}
      )
      ON CONFLICT(id) DO UPDATE SET
        kind = excluded.kind,
        source = excluded.source,
        priority = excluded.priority,
        status = excluded.status,
        bot_id = excluded.bot_id,
        swarm_id = excluded.swarm_id,
        member_name = excluded.member_name,
        thread_id = excluded.thread_id,
        provider_session_id = excluded.provider_session_id,
        request_id = excluded.request_id,
        payload_json = excluded.payload_json,
        snoozed_until = excluded.snoozed_until,
        expires_at = excluded.expires_at,
        updated_at = excluded.updated_at
    `.pipe(
      Effect.mapError(
        (cause) =>
          new AgyNeedsYouError({
            operation: "persistRow",
            itemId: item.id,
            message: "Failed to persist Needs You item.",
            cause,
          }),
      ),
    );
    yield* notifyChanged(item.id, false);
    yield* refreshPresenceForBot(item.botId);
    return item;
  });

  const upsertItem = Effect.fn("AgyNeedsYouService.upsertItem")(function* (
    input: AgyNeedsYouUpsertItemInput,
  ) {
    const now = DateTime.formatIso(yield* DateTime.now);
    const id = input.id ?? `ny:${yield* nextUuid()}`;
    const existing = yield* loadDecodedRow(id);
    const item: AgyNeedsYouItem = {
      id,
      kind: input.kind,
      source: input.source,
      priority: input.priority,
      status: input.status ?? existing?.item.status ?? "open",
      botId: input.botId !== undefined ? input.botId : (existing?.item.botId ?? null),
      swarmId: input.swarmId !== undefined ? input.swarmId : (existing?.item.swarmId ?? null),
      memberName:
        input.memberName !== undefined ? input.memberName : (existing?.item.memberName ?? null),
      threadId: input.threadId !== undefined ? input.threadId : (existing?.item.threadId ?? null),
      providerSessionId:
        input.providerSessionId !== undefined
          ? input.providerSessionId
          : (existing?.item.providerSessionId ?? null),
      requestId:
        input.requestId !== undefined ? input.requestId : (existing?.item.requestId ?? null),
      title: input.title.slice(0, 240),
      summary: input.summary.slice(0, 2000),
      detail:
        input.detail !== undefined
          ? input.detail === null
            ? null
            : input.detail.slice(0, 32768)
          : (existing?.item.detail ?? null),
      authHandoff:
        input.authHandoff !== undefined ? input.authHandoff : (existing?.item.authHandoff ?? null),
      ...((input.questionId !== undefined ? input.questionId : (existing?.item.questionId ?? null))
        ? {
            questionId:
              input.questionId !== undefined ? input.questionId : existing?.item.questionId,
          }
        : {}),
      questionOptions: input.questionOptions ?? existing?.item.questionOptions ?? [],
      deliverableRef:
        input.deliverableRef !== undefined
          ? input.deliverableRef
          : (existing?.item.deliverableRef ?? null),
      quickActions:
        input.quickActions ?? existing?.item.quickActions ?? defaultQuickActionsForKind(input.kind),
      createdAt: existing?.item.createdAt ?? now,
      updatedAt: now,
      snoozedUntil:
        input.snoozedUntil !== undefined
          ? input.snoozedUntil
          : (existing?.item.snoozedUntil ?? null),
      expiresAt:
        input.expiresAt !== undefined ? input.expiresAt : (existing?.item.expiresAt ?? null),
    };
    const workflowResume =
      input.workflowResume !== undefined
        ? input.workflowResume
        : (existing?.workflowResume ?? null);
    const questionIds =
      input.questionIds !== undefined ? input.questionIds : (existing?.questionIds ?? []);
    return yield* persistRow(item, workflowResume, questionIds);
  });

  const releaseAuthHandoffResources = Effect.fn("AgyNeedsYouService.releaseAuthHandoffResources")(
    function* (item: AgyNeedsYouItem) {
      const handoff = item.authHandoff;
      if (handoff === null) return;
      const browser = Option.getOrUndefined(browserOpt);
      if (browser !== undefined && handoff.previewTabId !== null) {
        if (browser.clearHandoffGate !== undefined) {
          yield* browser
            .clearHandoffGate({
              tabId: handoff.previewTabId,
              handoffId: handoff.handoffId,
              threadId: item.threadId ?? undefined,
            })
            .pipe(Effect.ignore);
        }
        if (browser.forceReleaseControl !== undefined) {
          yield* browser
            .forceReleaseControl({
              tabId: handoff.previewTabId,
              threadId: item.threadId ?? undefined,
            })
            .pipe(Effect.ignore);
        }
      }
      yield* releaseProfilePermit(handoff.handoffId);
    },
  );

  const requestHumanHandoff = Effect.fn("AgyNeedsYouService.requestHumanHandoff")(function* (
    input: AgyRequestHumanHandoffInput,
  ) {
    const handoffId = `handoff:${yield* nextUuid()}`;
    const itemId = handoffId;
    const browser = Option.getOrUndefined(browserOpt);

    let resolvedTabId: PreviewTabId | null = input.previewTabId ?? null;
    let resolvedProfileId: BrowserProfileId | null = input.browserProfileId ?? null;
    let resolvedUrl: string | null = input.url ?? null;
    let resolvedThreadId: ThreadId | null =
      typeof input.threadId === "string" && input.threadId.trim().length > 0
        ? input.threadId
        : null;

    if (
      browser?.findTab !== undefined &&
      (resolvedTabId === null || resolvedProfileId === null || resolvedThreadId === null)
    ) {
      const found = yield* browser
        .findTab({
          tabId: resolvedTabId ?? undefined,
          threadId: resolvedThreadId ?? undefined,
          profileId: resolvedProfileId ?? undefined,
        })
        .pipe(Effect.orElseSucceed(() => null));
      if (found !== null) {
        if (resolvedTabId === null) {
          resolvedTabId = PreviewTabId.make(found.tabId);
        }
        if (resolvedThreadId === null && found.threadId.trim().length > 0) {
          resolvedThreadId = ThreadId.make(found.threadId);
        }
        if (resolvedProfileId === null && found.profileId !== null) {
          resolvedProfileId = BrowserProfileId.make(found.profileId);
        }
        if (resolvedUrl === null && found.url !== null) {
          resolvedUrl = found.url;
        }
      }
    }

    let gateAppliedTabId: PreviewTabId | null = null;
    const rollbackHandoff = Effect.gen(function* () {
      if (gateAppliedTabId !== null && browser?.clearHandoffGate !== undefined) {
        yield* browser
          .clearHandoffGate({
            tabId: gateAppliedTabId,
            handoffId,
            threadId: resolvedThreadId ?? undefined,
          })
          .pipe(Effect.ignore);
      }
      yield* releaseProfilePermit(handoffId);
    });

    return yield* Effect.uninterruptibleMask((restore) =>
      Effect.gen(function* () {
        // Acquire per-browserProfileId semaphore BEFORE activating the tab handoff gate.
        yield* restore(acquireProfilePermit(resolvedProfileId, handoffId));

        return yield* restore(
          Effect.gen(function* () {
            if (browser?.beginHandoffGate !== undefined && resolvedTabId !== null) {
              const gateResult = yield* browser
                .beginHandoffGate({
                  tabId: resolvedTabId,
                  handoffId,
                  threadId: resolvedThreadId ?? undefined,
                })
                .pipe(
                  Effect.mapError(
                    (cause) =>
                      new AgyNeedsYouError({
                        operation: "beginHandoffGate",
                        itemId,
                        message: "Failed to arm browser handoff gate.",
                        cause,
                      }),
                  ),
                );
              if (gateResult.applied) {
                gateAppliedTabId = resolvedTabId;
              }
              if (resolvedProfileId === null && gateResult.profileId !== null) {
                const nextProfileId = BrowserProfileId.make(gateResult.profileId);
                // Re-key from "__default__" to the tab's real profile when findTab was unavailable.
                yield* releaseProfilePermit(handoffId);
                yield* acquireProfilePermit(nextProfileId, handoffId);
                resolvedProfileId = nextProfileId;
              }
              if (resolvedUrl === null && gateResult.url !== null) {
                resolvedUrl = gateResult.url;
              }
            }

            const nowMs = yield* Clock.currentTimeMillis;
            const ttlMinutes = Math.max(
              1,
              Math.min(240, input.ttlMinutes ?? DEFAULT_HANDOFF_TTL_MINUTES),
            );
            const expiresAt = DateTime.formatIso(DateTime.makeUnsafe(nowMs + ttlMinutes * 60_000));

            const authHandoff: AgyNeedsYouAuthHandoff = {
              handoffId,
              reason: input.reason,
              url: resolvedUrl,
              previewTabId: resolvedTabId,
              browserProfileId: resolvedProfileId,
              instructions: input.instructions,
            };

            const title =
              input.title ??
              (input.reason === "2fa"
                ? "Two-factor authentication required"
                : input.reason === "captcha"
                  ? "CAPTCHA verification required"
                  : input.reason === "oauth"
                    ? "OAuth sign-in required"
                    : input.reason === "login"
                      ? "Browser login required"
                      : "Manual browser step required");

            yield* upsertItem({
              id: itemId,
              kind: "auth_handoff",
              source: input.swarmId ? "swarm" : "bot",
              priority: "critical",
              status: "open",
              botId: input.botId ?? null,
              swarmId: input.swarmId ?? null,
              memberName: input.memberName ?? null,
              threadId: resolvedThreadId,
              title,
              summary: input.instructions,
              detail: resolvedUrl
                ? `URL: ${resolvedUrl}\n\n${input.instructions}`
                : input.instructions,
              authHandoff,
              expiresAt,
              quickActions: defaultQuickActionsForKind("auth_handoff"),
              workflowResume: input.workflowResume ?? null,
            });

            return {
              status: "paused_waiting_human",
              handoffId,
              itemId,
              previewTabId: resolvedTabId,
              browserProfileId: resolvedProfileId,
              expiresAt,
            } satisfies AgyRequestHumanHandoffResult;
          }),
        ).pipe(Effect.onExit((exit) => (Exit.isFailure(exit) ? rollbackHandoff : Effect.void)));
      }),
    );
  });

  const requireDecodedItem = Effect.fn("AgyNeedsYouService.requireDecodedItem")(function* (
    itemId: string,
  ) {
    const decoded = yield* loadDecodedRow(itemId);
    if (decoded === null) {
      return yield* new AgyNeedsYouNotFoundError({ itemId });
    }
    return decoded;
  });

  const reactivateAuthHandoff = Effect.fn("AgyNeedsYouService.reactivateAuthHandoff")(function* (
    decoded: DecodedNeedsYouRow,
    operation: "reopen" | "unsnooze",
    options: { readonly refreshTtl: boolean },
  ) {
    const handoff = decoded.item.authHandoff;
    if (handoff === null) {
      return yield* new AgyNeedsYouError({
        operation,
        itemId: decoded.item.id,
        message: `Cannot ${operation} an auth handoff item without handoff metadata.`,
      });
    }
    const nowMs = yield* Clock.currentTimeMillis;
    const nowIso = DateTime.formatIso(DateTime.makeUnsafe(nowMs));
    const wasActive = decoded.item.status === "open" || decoded.item.status === "snoozed";
    const attempt = yield* Effect.sync(() =>
      tryAcquireProfilePermitSync(handoff.browserProfileId, handoff.handoffId),
    );
    if (!attempt.acquired) {
      return yield* new AgyNeedsYouError({
        operation,
        itemId: decoded.item.id,
        message: `Cannot ${operation} auth handoff because another active handoff already holds this browser profile.`,
      });
    }
    const browser = Option.getOrUndefined(browserOpt);
    let gateAppliedTabId: PreviewTabId | null = null;
    const rollbackReactivation = Effect.gen(function* () {
      if (!wasActive) {
        if (gateAppliedTabId !== null && browser?.clearHandoffGate !== undefined) {
          yield* browser
            .clearHandoffGate({
              tabId: gateAppliedTabId,
              handoffId: handoff.handoffId,
              threadId: decoded.item.threadId ?? undefined,
            })
            .pipe(Effect.ignore);
        }
        yield* releaseProfilePermit(handoff.handoffId);
      }
    });
    return yield* Effect.gen(function* () {
      if (browser?.beginHandoffGate !== undefined && handoff.previewTabId !== null) {
        const gateResult = yield* browser
          .beginHandoffGate({
            tabId: handoff.previewTabId,
            handoffId: handoff.handoffId,
            threadId: decoded.item.threadId ?? undefined,
          })
          .pipe(
            Effect.mapError(
              (cause) =>
                new AgyNeedsYouError({
                  operation: `${operation}.beginHandoffGate`,
                  itemId: decoded.item.id,
                  message: "Failed to re-arm browser handoff gate.",
                  cause,
                }),
            ),
          );
        if (gateResult.applied) {
          gateAppliedTabId = handoff.previewTabId;
        }
      }
      const existingExpiresAt = decoded.item.expiresAt;
      const existingExpiryMs =
        typeof existingExpiresAt === "string" ? Date.parse(existingExpiresAt) : Number.NaN;
      const expiresAt =
        !options.refreshTtl &&
        typeof existingExpiresAt === "string" &&
        Number.isFinite(existingExpiryMs) &&
        existingExpiryMs > nowMs
          ? existingExpiresAt
          : DateTime.formatIso(DateTime.makeUnsafe(nowMs + DEFAULT_HANDOFF_TTL_MINUTES * 60_000));
      const updated: AgyNeedsYouItem = {
        ...decoded.item,
        status: "open",
        snoozedUntil: null,
        expiresAt,
        updatedAt: nowIso,
      };
      yield* persistRow(updated, decoded.workflowResume, decoded.questionIds);
      return { item: updated } satisfies AgyNeedsYouMutationResult;
    }).pipe(Effect.onExit((exit) => (Exit.isFailure(exit) ? rollbackReactivation : Effect.void)));
  });

  const snooze = Effect.fn("AgyNeedsYouService.snooze")(function* (input: AgyNeedsYouSnoozeInput) {
    const decoded = yield* requireDecodedItem(input.itemId);
    if (decoded.item.status !== "open") {
      return yield* new AgyNeedsYouError({
        operation: "snooze",
        itemId: decoded.item.id,
        message: `Cannot snooze Needs You item in "${decoded.item.status}" status.`,
      });
    }
    const nowMs = yield* Clock.currentTimeMillis;
    const nowIso = DateTime.formatIso(DateTime.makeUnsafe(nowMs));
    let expiresAt = decoded.item.expiresAt;
    if (decoded.item.kind === "auth_handoff") {
      if (decoded.item.authHandoff === null) {
        return yield* new AgyNeedsYouError({
          operation: "snooze",
          itemId: decoded.item.id,
          message: "Cannot snooze an auth handoff item without handoff metadata.",
        });
      }
      const existingExpiryMs = typeof expiresAt === "string" ? Date.parse(expiresAt) : Number.NaN;
      if (!Number.isFinite(existingExpiryMs) || existingExpiryMs <= nowMs) {
        expiresAt = DateTime.formatIso(
          DateTime.makeUnsafe(nowMs + DEFAULT_HANDOFF_TTL_MINUTES * 60_000),
        );
      }
    }
    const snoozedUntil =
      input.snoozedUntil ??
      DateTime.formatIso(
        DateTime.makeUnsafe(nowMs + Math.max(1, input.durationMinutes ?? 15) * 60_000),
      );
    const updated: AgyNeedsYouItem = {
      ...decoded.item,
      status: "snoozed",
      snoozedUntil,
      expiresAt,
      updatedAt: nowIso,
    };
    yield* persistRow(updated, decoded.workflowResume, decoded.questionIds);
    return { item: updated } satisfies AgyNeedsYouMutationResult;
  });

  const unsnooze = Effect.fn("AgyNeedsYouService.unsnooze")(function* (
    input: AgyNeedsYouItemActionInput,
  ) {
    const decoded = yield* requireDecodedItem(input.itemId);
    if (decoded.item.status !== "snoozed") {
      return yield* new AgyNeedsYouError({
        operation: "unsnooze",
        itemId: decoded.item.id,
        message: `Cannot unsnooze Needs You item in "${decoded.item.status}" status.`,
      });
    }
    if (decoded.item.kind === "auth_handoff") {
      return yield* reactivateAuthHandoff(decoded, "unsnooze", { refreshTtl: false });
    }
    const nowIso = DateTime.formatIso(yield* DateTime.now);
    const updated: AgyNeedsYouItem = {
      ...decoded.item,
      status: "open",
      snoozedUntil: null,
      updatedAt: nowIso,
    };
    yield* persistRow(updated, decoded.workflowResume, decoded.questionIds);
    return { item: updated } satisfies AgyNeedsYouMutationResult;
  });

  const dismiss = Effect.fn("AgyNeedsYouService.dismiss")(function* (
    input: AgyNeedsYouItemActionInput,
  ) {
    const decoded = yield* requireDecodedItem(input.itemId);
    const alreadyTerminal =
      decoded.item.status === "resolved" || decoded.item.status === "dismissed";
    if (decoded.item.kind === "auth_handoff" && !alreadyTerminal) {
      yield* releaseAuthHandoffResources(decoded.item);
    }
    const nowIso = DateTime.formatIso(yield* DateTime.now);
    const updated: AgyNeedsYouItem = {
      ...decoded.item,
      status: "dismissed",
      snoozedUntil: null,
      updatedAt: nowIso,
    };
    yield* persistRow(updated, decoded.workflowResume, decoded.questionIds);
    return { item: updated } satisfies AgyNeedsYouMutationResult;
  });

  const reopen = Effect.fn("AgyNeedsYouService.reopen")(function* (
    input: AgyNeedsYouItemActionInput,
  ) {
    const decoded = yield* requireDecodedItem(input.itemId);
    if (decoded.item.kind === "auth_handoff") {
      return yield* reactivateAuthHandoff(decoded, "reopen", { refreshTtl: true });
    }
    const nowIso = DateTime.formatIso(yield* DateTime.now);
    const updated: AgyNeedsYouItem = {
      ...decoded.item,
      status: "open",
      snoozedUntil: null,
      updatedAt: nowIso,
    };
    yield* persistRow(updated, decoded.workflowResume, decoded.questionIds);
    return { item: updated } satisfies AgyNeedsYouMutationResult;
  });

  const dispatchMessageToThread = Effect.fn("AgyNeedsYouService.dispatchMessageToThread")(
    function* (threadId: ThreadId, text: string, prefix: string) {
      const shell = yield* projections
        .getThreadShell(threadId)
        .pipe(Effect.orElseSucceed(() => null));
      const commandId = CommandId.make(`${prefix}:${yield* nextUuid()}`);
      const messageId = MessageId.make(`msg:${yield* nextUuid()}`);
      const dispatchMode =
        shell !== null && shell.activeRunId !== null
          ? ({ type: "queue_after_active" } as const)
          : ({ type: "start_immediately" } as const);
      yield* threadManagement
        .dispatch({
          type: "message.dispatch",
          commandId,
          threadId,
          messageId,
          text,
          attachments: [],
          dispatchMode,
          createdBy: "user",
          creationSource: "server",
        })
        .pipe(
          Effect.mapError(
            (cause) =>
              new AgyNeedsYouError({
                operation: prefix,
                message: "Failed to dispatch continuation message to thread.",
                cause,
              }),
          ),
        );
      return commandId;
    },
  );

  const resolve = Effect.fn("AgyNeedsYouService.resolve")(function* (
    input: AgyNeedsYouResolveInput,
  ) {
    const decoded = yield* requireDecodedItem(input.itemId);
    const item = decoded.item;
    const nowIso = DateTime.formatIso(yield* DateTime.now);

    if (
      item.kind === "auth_handoff" &&
      input.actionType !== "open_browser_takeover" &&
      input.actionType !== "resume_after_auth" &&
      input.actionType !== "cancel_handoff" &&
      input.actionType !== "dismiss"
    ) {
      return yield* new AgyNeedsYouError({
        operation: input.actionType,
        itemId: item.id,
        message: `Action "${input.actionType}" is not allowed for auth_handoff items.`,
      });
    }

    switch (input.actionType) {
      case "approve":
      case "approve_session":
      case "deny":
      case "answer": {
        if (item.threadId === null || item.requestId === null) {
          return yield* new AgyNeedsYouError({
            operation: input.actionType,
            itemId: item.id,
            message: "This item has no pending runtime request to respond to.",
          });
        }
        const decision =
          input.actionType === "answer"
            ? input.decision
            : (input.decision ??
              (input.actionType === "approve"
                ? "accept"
                : input.actionType === "approve_session"
                  ? "acceptForSession"
                  : "decline"));

        let resolvedAnswers = input.answers;
        if (input.actionType === "answer") {
          const rawAnswers = input.answers ?? {};
          const records = yield* projections
            .getThreadRecords(item.threadId, ["turnItems"], {
              turnItemTypes: ["user_input_request"],
            })
            .pipe(Effect.orElseSucceed(() => null));
          const liveTurnItem = records?.turnItems.find(
            (turnItem) =>
              turnItem.type === "user_input_request" && turnItem.requestId === item.requestId,
          );
          const expectedQuestions: ReadonlyArray<{
            readonly id: string;
            readonly required: boolean;
          }> =
            liveTurnItem !== undefined && liveTurnItem.type === "user_input_request"
              ? liveTurnItem.questions.map((question) => ({
                  id: question.id,
                  required: question.required !== false,
                }))
              : decoded.questionIds.length > 0
                ? decoded.questionIds.map((id) => ({ id, required: true }))
                : item.questionId
                  ? [{ id: item.questionId, required: true }]
                  : [];

          if (expectedQuestions.length > 0) {
            const mapped: Record<string, unknown> = {};
            for (const question of expectedQuestions) {
              if (Object.hasOwn(rawAnswers, question.id)) {
                mapped[question.id] = rawAnswers[question.id];
              }
            }
            const missingRequired = expectedQuestions.filter(
              (question) => question.required && !Object.hasOwn(mapped, question.id),
            );
            if (missingRequired.length > 0) {
              const rawKeys = Object.keys(rawAnswers);
              const fallbackValue = Object.hasOwn(rawAnswers, "answer")
                ? rawAnswers.answer
                : item.requestId !== null && Object.hasOwn(rawAnswers, item.requestId)
                  ? rawAnswers[item.requestId]
                  : rawKeys.length === 1
                    ? rawAnswers[rawKeys[0]!]
                    : undefined;
              if (
                expectedQuestions.length === 1 &&
                missingRequired.length === 1 &&
                fallbackValue !== undefined
              ) {
                mapped[missingRequired[0]!.id] = fallbackValue;
              } else {
                return yield* new AgyNeedsYouError({
                  operation: "answer",
                  itemId: item.id,
                  message:
                    missingRequired.length > 1
                      ? `Answer all required questions (${missingRequired.map((q) => q.id).join(", ")}) before sending.`
                      : `Missing answer for required question "${missingRequired[0]!.id}".`,
                });
              }
            }
            resolvedAnswers = mapped;
          }
        }

        const commandId = CommandId.make(`agy-ny-respond:${yield* nextUuid()}`);
        yield* threadManagement
          .dispatch({
            type: "runtime-request.respond",
            commandId,
            threadId: item.threadId,
            requestId: RuntimeRequestId.make(item.requestId),
            ...(decision === undefined ? {} : { decision }),
            ...(input.feedback === undefined ? {} : { feedback: input.feedback }),
            ...(resolvedAnswers === undefined ? {} : { answers: resolvedAnswers }),
          })
          .pipe(
            Effect.mapError(
              (cause) =>
                new AgyNeedsYouError({
                  operation: input.actionType,
                  itemId: item.id,
                  message: "Failed to dispatch runtime request response.",
                  cause,
                }),
            ),
          );
        const updated: AgyNeedsYouItem = {
          ...item,
          status: "resolved",
          snoozedUntil: null,
          updatedAt: nowIso,
        };
        yield* persistRow(updated, decoded.workflowResume, decoded.questionIds);
        return {
          item: updated,
          resolved: true,
          dispatchedCommandId: commandId,
        } satisfies AgyNeedsYouResolveResult;
      }

      case "open_browser_takeover": {
        if (item.status !== "open" && item.status !== "snoozed") {
          return yield* new AgyNeedsYouError({
            operation: "open_browser_takeover",
            itemId: item.id,
            message: `Cannot open browser takeover for an auth_handoff item with status "${item.status}".`,
          });
        }
        const handoff = item.authHandoff;
        if (handoff === null) {
          return yield* new AgyNeedsYouError({
            operation: "open_browser_takeover",
            itemId: item.id,
            message: "This item does not have an associated browser auth handoff.",
          });
        }
        const browser = Option.getOrUndefined(browserOpt);
        if (browser?.beginHandoffGate !== undefined && handoff.previewTabId !== null) {
          yield* browser
            .beginHandoffGate({
              tabId: handoff.previewTabId,
              handoffId: handoff.handoffId,
              threadId: item.threadId ?? undefined,
            })
            .pipe(Effect.ignore);
        }
        return {
          item,
          resolved: false,
          previewTabId: handoff.previewTabId,
          message: "Browser takeover gate active. Complete sign-in and click Done, Resume.",
        } satisfies AgyNeedsYouResolveResult;
      }

      case "resume_after_auth": {
        if (item.status !== "open" && item.status !== "snoozed") {
          return yield* new AgyNeedsYouError({
            operation: "resume_after_auth",
            itemId: item.id,
            message: `Cannot resume_after_auth an auth_handoff item with status "${item.status}".`,
          });
        }
        yield* releaseAuthHandoffResources(item);
        const updated: AgyNeedsYouItem = {
          ...item,
          status: "resolved",
          snoozedUntil: null,
          expiresAt: null,
          updatedAt: nowIso,
        };
        yield* persistRow(updated, decoded.workflowResume);

        let dispatchedCommandId: CommandId | null = null;
        const workflowHandler = yield* Ref.get(workflowResumeHandlerRef);
        if (decoded.workflowResume !== null && workflowHandler !== null) {
          // Fork resumed workflow replay in serviceScope so resolve returns promptly without blocking WS RPC.
          yield* workflowHandler(decoded.workflowResume).pipe(
            Effect.catchCause((cause) =>
              Effect.logWarning("AgyNeedsYouService.workflowResume.failed", {
                itemId: item.id,
                cause,
              }),
            ),
            Effect.forkIn(serviceScope),
          );
        } else if (item.threadId !== null) {
          const note = input.handoffNote?.trim();
          const continuationText = note
            ? `Human browser handoff completed (${note}). Resume your task from where you paused.`
            : "Human browser handoff completed. Resume your task from where you paused.";
          dispatchedCommandId = yield* dispatchMessageToThread(
            item.threadId,
            continuationText,
            "agy-handoff-resume",
          );
        }
        return {
          item: updated,
          resolved: true,
          previewTabId: item.authHandoff?.previewTabId ?? null,
          dispatchedCommandId,
          message: "Auth handoff completed and execution resumed.",
        } satisfies AgyNeedsYouResolveResult;
      }

      case "cancel_handoff": {
        if (item.status !== "open" && item.status !== "snoozed") {
          return yield* new AgyNeedsYouError({
            operation: "cancel_handoff",
            itemId: item.id,
            message: `Cannot cancel_handoff an auth_handoff item with status "${item.status}".`,
          });
        }
        yield* releaseAuthHandoffResources(item);
        const updated: AgyNeedsYouItem = {
          ...item,
          status: "dismissed",
          snoozedUntil: null,
          expiresAt: null,
          updatedAt: nowIso,
        };
        yield* persistRow(updated, decoded.workflowResume);
        return {
          item: updated,
          resolved: true,
          previewTabId: item.authHandoff?.previewTabId ?? null,
          message: "Auth handoff cancelled.",
        } satisfies AgyNeedsYouResolveResult;
      }

      case "retry": {
        let dispatchedCommandId: CommandId | null = null;
        if (item.threadId !== null) {
          dispatchedCommandId = yield* dispatchMessageToThread(
            item.threadId,
            input.instruction ?? "Retry the previous operation that failed.",
            "agy-ny-retry",
          );
        }
        const updated: AgyNeedsYouItem = {
          ...item,
          status: "resolved",
          snoozedUntil: null,
          updatedAt: nowIso,
        };
        yield* persistRow(updated, decoded.workflowResume);
        if (item.botId !== null && Option.isSome(presenceOpt)) {
          yield* presenceOpt.value.setBlockedReason(item.botId, null).pipe(Effect.ignore);
        }
        return {
          item: updated,
          resolved: true,
          dispatchedCommandId,
        } satisfies AgyNeedsYouResolveResult;
      }

      case "switch_fallback_model": {
        if (item.threadId === null) {
          return yield* new AgyNeedsYouError({
            operation: "switch_fallback_model",
            itemId: item.id,
            message: "Cannot switch model without an associated thread.",
          });
        }
        const swarm = Option.getOrUndefined(swarmOpt);
        const isSwarmMemberItem =
          item.swarmId !== null && item.memberName !== null && swarm !== undefined;
        const shell = yield* projections
          .getThreadShell(item.threadId)
          .pipe(Effect.orElseSucceed(() => null));
        let nextSelection: ModelSelection | undefined = input.modelSelection;
        if (nextSelection === undefined && item.botId !== null) {
          const profile = yield* profiles
            .getProfile(item.botId)
            .pipe(Effect.orElseSucceed(() => null));
          const currentKey =
            shell !== null ? AgyBotProfileService.modelSelectionKey(shell.modelSelection) : null;
          nextSelection = profile?.fallbackModelChain.find(
            (entry) => AgyBotProfileService.modelSelectionKey(entry.selection) !== currentKey,
          )?.selection;
        }
        if (nextSelection === undefined && isSwarmMemberItem) {
          const snap = yield* swarm.snapshot(item.threadId).pipe(Effect.orElseSucceed(() => null));
          const member = snap?.members.find((m) => m.name === item.memberName);
          const currentKey = member !== undefined ? memberCurrentModelKey(member) : null;
          nextSelection = member?.fallbackModels?.find(
            (entry) => modelSelectionKey(entry.selection) !== currentKey,
          )?.selection;
        }
        if (nextSelection === undefined) {
          return yield* new AgyNeedsYouError({
            operation: "switch_fallback_model",
            itemId: item.id,
            message: "No fallback model is configured or provided.",
          });
        }

        let dispatchedCommandId: CommandId | null = null;
        if (isSwarmMemberItem) {
          const reasoningEffort = extractReasoningEffortFromOptions(nextSelection.options);
          yield* swarm
            .userSetModel(item.threadId, {
              name: item.memberName,
              model: `${nextSelection.instanceId}/${nextSelection.model}`,
              ...(reasoningEffort === undefined ? {} : { reasoningEffort }),
              stopIfWorking: true,
              resume: true,
            })
            .pipe(
              Effect.mapError(
                (cause) =>
                  new AgyNeedsYouError({
                    operation: "switch_fallback_model",
                    itemId: item.id,
                    message: cause.message,
                    cause,
                  }),
              ),
            );
        } else {
          const switchCmdId = CommandId.make(`agy-ny-switch:${yield* nextUuid()}`);
          const switchType =
            shell !== null
              ? modelSelectionCommandType(shell.providerInstanceId, nextSelection)
              : "thread.model-selection.set";
          yield* threadManagement
            .dispatch(
              switchType === "provider.switch"
                ? {
                    type: "provider.switch",
                    commandId: switchCmdId,
                    threadId: item.threadId,
                    modelSelection: nextSelection,
                  }
                : {
                    type: "thread.model-selection.set",
                    commandId: switchCmdId,
                    threadId: item.threadId,
                    modelSelection: nextSelection,
                  },
            )
            .pipe(
              Effect.mapError(
                (cause) =>
                  new AgyNeedsYouError({
                    operation: "switch_fallback_model",
                    itemId: item.id,
                    message: "Failed to switch thread model.",
                    cause,
                  }),
              ),
            );
          dispatchedCommandId = yield* dispatchMessageToThread(
            item.threadId,
            input.instruction ?? "Model switched to fallback. Continue from the previous failure.",
            "agy-ny-switch-retry",
          );
        }
        const updated: AgyNeedsYouItem = {
          ...item,
          status: "resolved",
          snoozedUntil: null,
          updatedAt: nowIso,
        };
        yield* persistRow(updated, decoded.workflowResume);
        if (item.botId !== null && Option.isSome(presenceOpt)) {
          yield* presenceOpt.value.setBlockedReason(item.botId, null).pipe(Effect.ignore);
        }
        return {
          item: updated,
          resolved: true,
          dispatchedCommandId,
          message: `Switched to ${nextSelection.instanceId}/${nextSelection.model} and retried.`,
        } satisfies AgyNeedsYouResolveResult;
      }

      case "extend_budget_resume": {
        const ext = input.budgetExtension;
        const bump = (current: number | null, delta: number | undefined, fallbackDelta: number) =>
          current === null
            ? (delta ?? null)
            : current + (delta ?? Math.max(fallbackDelta, Math.ceil(current * 0.5)));
        const buildExtendedBudget = (b: AgyOperationalBudget): AgyOperationalBudget => ({
          ...b,
          maxTokensPerRun:
            ext?.addTokensPerRun !== undefined || (ext === undefined && b.maxTokensPerRun !== null)
              ? bump(b.maxTokensPerRun, ext?.addTokensPerRun, 50_000)
              : b.maxTokensPerRun,
          maxTurnsPerRun:
            ext?.addTurnsPerRun !== undefined || (ext === undefined && b.maxTurnsPerRun !== null)
              ? bump(b.maxTurnsPerRun, ext?.addTurnsPerRun, 10)
              : b.maxTurnsPerRun,
          maxDurationSec:
            ext?.addDurationSec !== undefined || (ext === undefined && b.maxDurationSec !== null)
              ? bump(b.maxDurationSec, ext?.addDurationSec, 300)
              : b.maxDurationSec,
          maxDailyTokens:
            ext?.addDailyTokens !== undefined || (ext === undefined && b.maxDailyTokens !== null)
              ? bump(b.maxDailyTokens, ext?.addDailyTokens, 100_000)
              : b.maxDailyTokens,
          maxDailySpendUsd:
            ext?.addDailySpendUsd !== undefined ||
            (ext === undefined && b.maxDailySpendUsd !== null)
              ? b.maxDailySpendUsd === null
                ? (ext?.addDailySpendUsd ?? null)
                : Number(
                    (
                      b.maxDailySpendUsd +
                      (ext?.addDailySpendUsd ?? Math.max(5, b.maxDailySpendUsd * 0.5))
                    ).toFixed(2),
                  )
              : b.maxDailySpendUsd,
        });

        if (item.botId === null && item.swarmId !== null && item.threadId !== null) {
          const swarm = Option.getOrUndefined(swarmOpt);
          if (swarm === undefined) {
            return yield* new AgyNeedsYouError({
              operation: "extend_budget_resume",
              itemId: item.id,
              message: "Swarm service unavailable for budget extension.",
            });
          }
          const snap = yield* swarm.snapshot(item.threadId).pipe(Effect.orElseSucceed(() => null));
          if (snap === null) {
            return yield* new AgyNeedsYouError({
              operation: "extend_budget_resume",
              itemId: item.id,
              message: "Swarm snapshot not found for budget extension.",
            });
          }
          const member =
            item.memberName !== null
              ? snap.members.find((m) => m.name === item.memberName)
              : snap.members.find((m) => m.threadId === item.threadId);
          const isSwarmWide = item.id.endsWith(":swarm") || member === undefined;
          const nextSwarmBudget =
            snap.plan?.budgets?.swarm !== undefined
              ? buildExtendedBudget(snap.plan.budgets.swarm)
              : undefined;
          const memberBaseBudget = member?.budget ?? snap.plan?.budgets?.defaultWorker;
          const nextMemberBudgets =
            member !== undefined && memberBaseBudget !== undefined
              ? { [member.name]: buildExtendedBudget(memberBaseBudget) }
              : undefined;
          const fallbackSwarmBudget: AgyOperationalBudget | undefined =
            nextSwarmBudget === undefined && nextMemberBudgets === undefined
              ? {
                  maxTokensPerRun: ext?.addTokensPerRun ?? 500_000,
                  maxTurnsPerRun: ext?.addTurnsPerRun ?? 60,
                  maxDurationSec: ext?.addDurationSec ?? 2_700,
                  maxDailyTokens: ext?.addDailyTokens ?? null,
                  maxDailySpendUsd: ext?.addDailySpendUsd ?? null,
                  warningThresholdPct: 80,
                  onExceed: "pause_and_ask",
                }
              : nextSwarmBudget;

          yield* swarm
            .userUpdateBudgets(item.threadId, {
              ...(fallbackSwarmBudget === undefined ? {} : { swarm: fallbackSwarmBudget }),
              ...(nextMemberBudgets === undefined ? {} : { memberBudgets: nextMemberBudgets }),
              resetExceeded: true,
            })
            .pipe(
              Effect.mapError(
                (cause) =>
                  new AgyNeedsYouError({
                    operation: "extend_budget_resume",
                    itemId: item.id,
                    message: cause.message,
                    cause,
                  }),
              ),
            );
          yield* swarm
            .userResume(item.threadId, {
              ...(!isSwarmWide && member !== undefined ? { name: member.name } : {}),
              ...(input.instruction === undefined ? {} : { message: input.instruction }),
            })
            .pipe(
              Effect.catch((cause) =>
                isSwarmWide && cause.message.includes("No paused live workers")
                  ? Effect.succeed("Already resumed by budget reset.")
                  : Effect.fail(
                      new AgyNeedsYouError({
                        operation: "extend_budget_resume",
                        itemId: item.id,
                        message: cause.message,
                        cause,
                      }),
                    ),
              ),
            );
          const updated: AgyNeedsYouItem = {
            ...item,
            status: "resolved",
            snoozedUntil: null,
            updatedAt: nowIso,
          };
          yield* persistRow(updated, decoded.workflowResume);
          return {
            item: updated,
            resolved: true,
            dispatchedCommandId: null,
            message: "Swarm budget extended and resumed.",
          } satisfies AgyNeedsYouResolveResult;
        }

        if (item.botId === null) {
          return yield* new AgyNeedsYouError({
            operation: "extend_budget_resume",
            itemId: item.id,
            message: "Cannot extend budget without an owning bot.",
          });
        }
        const profile = yield* profiles.getProfile(item.botId).pipe(
          Effect.mapError(
            (cause) =>
              new AgyNeedsYouError({
                operation: "extend_budget_resume",
                itemId: item.id,
                message: "Failed to load bot profile for budget extension.",
                cause,
              }),
          ),
        );
        const nextBudget = buildExtendedBudget(profile.budget);
        yield* profiles
          .updateProfile({
            botId: item.botId,
            paused: false,
            budget: nextBudget,
          })
          .pipe(
            Effect.mapError(
              (cause) =>
                new AgyNeedsYouError({
                  operation: "extend_budget_resume",
                  itemId: item.id,
                  message: "Failed to persist extended budget.",
                  cause,
                }),
            ),
          );
        if (Option.isSome(budgetsOpt)) {
          yield* budgetsOpt.value.getUsageSnapshot(item.botId).pipe(Effect.ignore);
        }
        let dispatchedCommandId: CommandId | null = null;
        if (item.threadId !== null) {
          dispatchedCommandId = yield* dispatchMessageToThread(
            item.threadId,
            input.instruction ?? "Budget extended by user. Resume your previous task.",
            "agy-ny-budget-resume",
          );
        }
        const updated: AgyNeedsYouItem = {
          ...item,
          status: "resolved",
          snoozedUntil: null,
          updatedAt: nowIso,
        };
        yield* persistRow(updated, decoded.workflowResume);
        if (Option.isSome(presenceOpt)) {
          yield* presenceOpt.value.setBlockedReason(item.botId, null).pipe(Effect.ignore);
        }
        return {
          item: updated,
          resolved: true,
          dispatchedCommandId,
          message: "Bot budget extended and resumed.",
        } satisfies AgyNeedsYouResolveResult;
      }

      case "redirect": {
        if (
          item.botId === null &&
          item.swarmId !== null &&
          item.threadId !== null &&
          item.memberName !== null
        ) {
          const instruction = input.instruction?.trim() ?? "";
          if (instruction.length === 0) {
            return yield* new AgyNeedsYouError({
              operation: "redirect",
              itemId: item.id,
              message: "Redirect requires a non-empty instruction.",
            });
          }
          const swarm = Option.getOrUndefined(swarmOpt);
          if (swarm === undefined) {
            return yield* new AgyNeedsYouError({
              operation: "redirect",
              itemId: item.id,
              message: "Swarm service unavailable for redirect.",
            });
          }
          const message = yield* swarm
            .userRedirect(item.threadId, {
              name: item.memberName,
              instruction,
            })
            .pipe(
              Effect.mapError(
                (cause) =>
                  new AgyNeedsYouError({
                    operation: "redirect",
                    itemId: item.id,
                    message: cause.message,
                    cause,
                  }),
              ),
            );
          const updated: AgyNeedsYouItem = {
            ...item,
            status: "resolved",
            snoozedUntil: null,
            updatedAt: nowIso,
          };
          yield* persistRow(updated, decoded.workflowResume);
          return {
            item: updated,
            resolved: true,
            dispatchedCommandId: null,
            message,
          } satisfies AgyNeedsYouResolveResult;
        }
        if (item.botId === null || input.instruction === undefined) {
          return yield* new AgyNeedsYouError({
            operation: "redirect",
            itemId: item.id,
            message: "Redirect requires both a botId on the item and an instruction.",
          });
        }
        let dispatchedCommandId: CommandId | null = null;
        if (Option.isSome(runControlOpt)) {
          const ctrl = yield* runControlOpt.value
            .control({
              botId: item.botId,
              action: "redirect",
              instruction: input.instruction,
              ...(item.threadId === null ? {} : { threadId: item.threadId }),
            })
            .pipe(
              Effect.mapError(
                (cause) =>
                  new AgyNeedsYouError({
                    operation: "redirect",
                    itemId: item.id,
                    message: cause.message,
                    cause,
                  }),
              ),
            );
          dispatchedCommandId = ctrl.dispatchedCommandId
            ? CommandId.make(ctrl.dispatchedCommandId)
            : null;
        } else if (item.threadId !== null) {
          dispatchedCommandId = yield* dispatchMessageToThread(
            item.threadId,
            input.instruction,
            "agy-ny-redirect",
          );
        }
        const updated: AgyNeedsYouItem = {
          ...item,
          status: "resolved",
          snoozedUntil: null,
          updatedAt: nowIso,
        };
        yield* persistRow(updated, decoded.workflowResume);
        return {
          item: updated,
          resolved: true,
          dispatchedCommandId,
        } satisfies AgyNeedsYouResolveResult;
      }

      case "land_worktree": {
        const swarm = Option.getOrUndefined(swarmOpt);
        const memberName = item.memberName;
        if (swarm !== undefined && item.threadId !== null && memberName !== null) {
          const message = yield* swarm.land(item.threadId, { name: memberName }).pipe(
            Effect.mapError(
              (cause) =>
                new AgyNeedsYouError({
                  operation: "land_worktree",
                  itemId: item.id,
                  message: cause.message,
                  cause,
                }),
            ),
          );
          const updated: AgyNeedsYouItem = {
            ...item,
            status: "resolved",
            snoozedUntil: null,
            updatedAt: nowIso,
          };
          yield* persistRow(updated, decoded.workflowResume);
          return { item: updated, resolved: true, message } satisfies AgyNeedsYouResolveResult;
        }
        return yield* new AgyNeedsYouError({
          operation: "land_worktree",
          itemId: item.id,
          message: "Swarm worktree context (threadId and memberName) is required to land worktree.",
        });
      }

      case "apply_learnings": {
        const consolidationId = item.deliverableRef?.consolidationId;
        if (consolidationId === undefined) {
          return yield* new AgyNeedsYouError({
            operation: "apply_learnings",
            itemId: item.id,
            message: "No swarm consolidation proposal is linked to this item.",
          });
        }
        if (Option.isNone(structuredMemoryOpt) || Option.isNone(playbookVersionsOpt)) {
          return yield* new AgyNeedsYouError({
            operation: "apply_learnings",
            itemId: item.id,
            message:
              "Bot structured memory or playbook version service is unavailable to apply swarm learnings.",
          });
        }
        const payload = input.payload;
        if (
          payload !== undefined &&
          typeof payload.proposalId === "string" &&
          payload.proposalId.trim().length > 0 &&
          payload.proposalId.trim() !== consolidationId
        ) {
          return yield* new AgyNeedsYouError({
            operation: "apply_learnings",
            itemId: item.id,
            message: `Consolidation proposal mismatch: expected "${consolidationId}" but received "${payload.proposalId.trim()}".`,
          });
        }
        const payloadTargets =
          payload !== undefined && payload.targets !== undefined
            ? yield* decodeApplyLearningsTargets(payload.targets).pipe(
                Effect.mapError(
                  (cause) =>
                    new AgyNeedsYouError({
                      operation: "apply_learnings",
                      itemId: item.id,
                      message: "Invalid consolidation target selection payload.",
                      cause,
                    }),
                ),
              )
            : undefined;
        const payloadDismiss = payload?.dismiss === true;
        if (payloadTargets !== undefined && !payloadDismiss) {
          if (payloadTargets.length === 0) {
            return yield* new AgyNeedsYouError({
              operation: "apply_learnings",
              itemId: item.id,
              message: "At least one consolidation target is required.",
            });
          }
          const loaded = yield* loadConsolidationProposalById(db, consolidationId).pipe(
            Effect.mapError(
              (cause) =>
                new AgyNeedsYouError({
                  operation: "apply_learnings",
                  itemId: item.id,
                  message: `Failed to load consolidation proposal "${consolidationId}".`,
                  cause,
                }),
            ),
          );
          if (loaded === null) {
            return yield* new AgyNeedsYouError({
              operation: "apply_learnings",
              itemId: item.id,
              message: `Consolidation proposal "${consolidationId}" was not found.`,
            });
          }
          const allowedBotIds = new Set(loaded.proposal.targets.map((target) => target.botId));
          for (const target of payloadTargets) {
            if (!allowedBotIds.has(target.botId)) {
              return yield* new AgyNeedsYouError({
                operation: "apply_learnings",
                itemId: item.id,
                message: `Unauthorized consolidation target bot "${target.botId}" is not part of proposal "${consolidationId}".`,
              });
            }
          }
        }
        const applied = yield* applyConsolidationProposal(
          {
            db,
            bots,
            structuredMemory: structuredMemoryOpt.value,
            playbookVersions: playbookVersionsOpt.value,
          },
          {
            proposalId: consolidationId,
            ...(payloadTargets !== undefined ? { targets: payloadTargets } : {}),
            ...(payloadDismiss ? { dismiss: true } : {}),
          },
        ).pipe(
          Effect.mapError(
            (cause) =>
              new AgyNeedsYouError({
                operation: "apply_learnings",
                itemId: item.id,
                message: cause.message,
                cause,
              }),
          ),
        );
        if (
          Option.isSome(swarmOpt) &&
          swarmOpt.value.setConsolidationStateBySwarmId !== undefined
        ) {
          yield* swarmOpt.value
            .setConsolidationStateBySwarmId(applied.proposal.swarmId, {
              pendingConsolidationId: null,
              ...(payloadDismiss ? {} : { latestConsolidationId: applied.proposal.id }),
            })
            .pipe(Effect.ignore);
        }
        const updated: AgyNeedsYouItem = {
          ...item,
          status: payloadDismiss ? "dismissed" : "resolved",
          snoozedUntil: null,
          updatedAt: nowIso,
        };
        yield* persistRow(updated, decoded.workflowResume);
        return {
          item: updated,
          resolved: true,
          message: payloadDismiss
            ? "Dismissed swarm learning proposal."
            : `Applied ${applied.appliedMemoriesCount} memory entr${applied.appliedMemoriesCount === 1 ? "y" : "ies"} and ${applied.appliedPlaybooksCount} playbook${applied.appliedPlaybooksCount === 1 ? "" : "s"} to ${applied.updatedBotIds.length} bot${applied.updatedBotIds.length === 1 ? "" : "s"}.`,
        } satisfies AgyNeedsYouResolveResult;
      }

      case "dismiss": {
        const consolidationId = item.deliverableRef?.consolidationId;
        const dismissProposalId =
          typeof input.payload?.proposalId === "string" ? input.payload.proposalId.trim() : "";
        if (
          consolidationId !== undefined &&
          dismissProposalId.length > 0 &&
          dismissProposalId !== consolidationId
        ) {
          return yield* new AgyNeedsYouError({
            operation: "dismiss",
            itemId: item.id,
            message: `Consolidation proposal mismatch: expected "${consolidationId}" but received "${dismissProposalId}".`,
          });
        }
        if (
          consolidationId !== undefined &&
          input.payload?.dismiss === true &&
          Option.isSome(structuredMemoryOpt) &&
          Option.isSome(playbookVersionsOpt)
        ) {
          const dismissedProposal = yield* applyConsolidationProposal(
            {
              db,
              bots,
              structuredMemory: structuredMemoryOpt.value,
              playbookVersions: playbookVersionsOpt.value,
            },
            { proposalId: consolidationId, dismiss: true },
          ).pipe(
            Effect.catchIf(
              (err) => err.code === "invalid_state" || err.code === "not_found",
              () => Effect.succeed(null),
            ),
            Effect.mapError(
              (cause) =>
                new AgyNeedsYouError({
                  operation: "dismiss",
                  itemId: item.id,
                  message: cause.message,
                  cause,
                }),
            ),
          );
          if (
            dismissedProposal !== null &&
            Option.isSome(swarmOpt) &&
            swarmOpt.value.setConsolidationStateBySwarmId !== undefined
          ) {
            yield* swarmOpt.value
              .setConsolidationStateBySwarmId(dismissedProposal.proposal.swarmId, {
                pendingConsolidationId: null,
              })
              .pipe(Effect.ignore);
          }
        }
        const result = yield* dismiss({ itemId: item.id });
        return { item: result.item, resolved: true } satisfies AgyNeedsYouResolveResult;
      }
    }
  });

  const handleRuntimeRequestEvent = Effect.fn("AgyNeedsYouService.handleRuntimeRequestEvent")(
    function* (threadId: ThreadId, request: OrchestrationV2RuntimeRequest) {
      const itemId = `req:${request.id}`;
      if (request.status === "pending") {
        const [bot, shell, records] = yield* Effect.all([
          bots.threadOwner(threadId).pipe(Effect.orElseSucceed(() => null)),
          projections.getThreadShell(threadId).pipe(Effect.orElseSucceed(() => null)),
          projections
            .getThreadRecords(threadId, ["turnItems"], {
              turnItemTypes: ["approval_request", "user_input_request"],
            })
            .pipe(Effect.orElseSucceed(() => null)),
        ]);

        const isQuestion = request.kind === "user_input";
        const kind: AgyNeedsYouKind = isQuestion ? "question" : "approval";
        const source: AgyNeedsYouSource =
          bot !== null ? "bot" : shell?.lineage?.swarmMember === true ? "swarm" : "bot";
        const priority: AgyNeedsYouPriority = request.kind === "command" ? "critical" : "high";

        let title = isQuestion
          ? `Question from ${bot?.name ?? shell?.title ?? "agent"}`
          : `Approval requested by ${bot?.name ?? shell?.title ?? "agent"}`;
        let summary = isQuestion
          ? "The agent is waiting for your input to continue."
          : `Permission required for ${request.kind}.`;
        let detail: string | null = null;
        let questionId: string | null = null;
        let questionIds: Array<string> = [];
        const questionOptions: Array<AgyNeedsYouQuestionOption> = [];

        if (records !== null) {
          for (const turnItem of records.turnItems) {
            if (turnItem.type === "approval_request" && turnItem.requestId === request.id) {
              if (turnItem.title?.trim()) title = turnItem.title.trim();
              const body = turnItem.prompt?.trim() || turnItem.reason?.trim() || "";
              if (body.length > 0) {
                summary = body.slice(0, 500);
                detail = body;
              }
            } else if (
              turnItem.type === "user_input_request" &&
              turnItem.requestId === request.id
            ) {
              questionIds = turnItem.questions.map((question) => question.id);
              const firstQ = turnItem.questions[0];
              if (firstQ !== undefined) {
                questionId = firstQ.id;
                title = firstQ.header.trim() || title;
                summary = firstQ.question.trim() || summary;
                for (const opt of firstQ.options) {
                  questionOptions.push({
                    id: opt.label,
                    label: opt.label,
                    description: opt.description,
                  });
                }
              }
            }
          }
        }

        const providerSessionId =
          request.responseCapability.type === "live"
            ? request.responseCapability.providerSessionId
            : null;

        yield* upsertItem({
          id: itemId,
          kind,
          source,
          priority,
          status: "open",
          botId: bot?.id ?? null,
          threadId,
          providerSessionId,
          requestId: request.id,
          title,
          summary,
          detail,
          ...(questionId !== null ? { questionId } : {}),
          ...(questionIds.length > 0 ? { questionIds } : {}),
          questionOptions,
          quickActions: defaultQuickActionsForKind(kind),
        }).pipe(Effect.ignore);
        return;
      }

      // Terminal runtime request: automatically resolve or dismiss matching Needs You item.
      const existing = yield* loadDecodedRow(itemId).pipe(Effect.orElseSucceed(() => null));
      if (existing === null) return;
      if (existing.item.status === "open" || existing.item.status === "snoozed") {
        const nowIso = DateTime.formatIso(yield* DateTime.now);
        const nextStatus: AgyNeedsYouStatus =
          request.status === "resolved" ? "resolved" : "dismissed";
        yield* persistRow(
          {
            ...existing.item,
            status: nextStatus,
            snoozedUntil: null,
            updatedAt: nowIso,
          },
          existing.workflowResume,
          existing.questionIds,
        ).pipe(Effect.ignore);
      }
    },
  );

  const processTimersNow = Effect.fn("AgyNeedsYouService.processTimersNow")(function* () {
    const nowIso = DateTime.formatIso(yield* DateTime.now);

    // 1. Auto-reopen expired snoozes.
    const dueSnoozes = yield* db.sql<NeedsYouRow>`
      SELECT *
      FROM agy_needs_you_items
      WHERE status = 'snoozed' AND snoozed_until IS NOT NULL AND snoozed_until <= ${nowIso}
    `.pipe(Effect.orElseSucceed(() => []));
    for (const row of dueSnoozes) {
      const decoded = parseRow(row);
      yield* persistRow(
        {
          ...decoded.item,
          status: "open",
          snoozedUntil: null,
          updatedAt: nowIso,
        },
        decoded.workflowResume,
        decoded.questionIds,
      ).pipe(Effect.ignore);
    }

    // 2. Expire stale auth handoffs past TTL.
    const expiredHandoffs = yield* db.sql<NeedsYouRow>`
      SELECT *
      FROM agy_needs_you_items
      WHERE kind = 'auth_handoff'
        AND status IN ('open', 'snoozed')
        AND expires_at IS NOT NULL
        AND expires_at <= ${nowIso}
    `.pipe(Effect.orElseSucceed(() => []));
    for (const row of expiredHandoffs) {
      const decoded = parseRow(row);
      yield* releaseAuthHandoffResources(decoded.item).pipe(Effect.ignore);
      yield* persistRow(
        {
          ...decoded.item,
          status: "dismissed",
          snoozedUntil: null,
          summary: `${decoded.item.summary} (Handoff expired after TTL.)`.slice(0, 2000),
          updatedAt: nowIso,
        },
        decoded.workflowResume,
        decoded.questionIds,
      ).pipe(Effect.ignore);
    }
  });

  // Restore durable open auth_handoff items on server startup so resume/cancel survives restarts.
  // Never block startup on duplicate active handoffs sharing a browserProfileId: keep the newest
  // row active and gracefully supersede older duplicates.
  const restoreDurableHandoffsOnStartup = Effect.fn(
    "AgyNeedsYouService.restoreDurableHandoffsOnStartup",
  )(function* () {
    yield* processTimersNow();
    const activeHandoffs = yield* db.sql<NeedsYouRow>`
      SELECT *
      FROM agy_needs_you_items
      WHERE kind = 'auth_handoff' AND status IN ('open', 'snoozed')
      ORDER BY updated_at DESC, created_at DESC, id DESC
    `.pipe(Effect.orElseSucceed(() => []));
    const browser = Option.getOrUndefined(browserOpt);
    const nowIso = DateTime.formatIso(yield* DateTime.now);
    for (const row of activeHandoffs) {
      const decoded = parseRow(row);
      const handoff = decoded.item.authHandoff;
      if (handoff === null) continue;
      const attempt = yield* Effect.sync(() =>
        tryAcquireProfilePermitSync(handoff.browserProfileId, handoff.handoffId),
      );
      if (!attempt.acquired) {
        if (browser?.clearHandoffGate !== undefined && handoff.previewTabId !== null) {
          yield* browser
            .clearHandoffGate({
              tabId: handoff.previewTabId,
              handoffId: handoff.handoffId,
              threadId: decoded.item.threadId ?? undefined,
            })
            .pipe(Effect.ignore);
        }
        yield* persistRow(
          {
            ...decoded.item,
            status: "dismissed",
            snoozedUntil: null,
            expiresAt: null,
            summary:
              `${decoded.item.summary} (Superseded by a newer active handoff on this browser profile.)`.slice(
                0,
                2000,
              ),
            updatedAt: nowIso,
          },
          decoded.workflowResume,
          decoded.questionIds,
        ).pipe(Effect.ignore);
        continue;
      }
      if (browser?.beginHandoffGate !== undefined && handoff.previewTabId !== null) {
        yield* browser
          .beginHandoffGate({
            tabId: handoff.previewTabId,
            handoffId: handoff.handoffId,
            threadId: decoded.item.threadId ?? undefined,
          })
          .pipe(Effect.ignore);
      }
    }
  });

  const streamDeltas = (input?: AgyNeedsYouSubscribeInput): Stream.Stream<AgyNeedsYouDelta> =>
    Stream.unwrap(
      Effect.gen(function* () {
        const includeHistory = input?.includeHistory === true;
        const wakeQueue = yield* Queue.sliding<void>(1);
        const sub: SubscriberState = {
          includeHistory,
          dirtyIds: new Set(),
          removedIds: new Set(),
          wakeQueue,
        };
        yield* Ref.update(subscribersRef, (current) => {
          const next = new Set(current);
          next.add(sub);
          return next;
        });
        yield* Effect.addFinalizer(() =>
          Ref.update(subscribersRef, (current) => {
            const next = new Set(current);
            next.delete(sub);
            return next;
          }).pipe(Effect.andThen(Queue.shutdown(wakeQueue))),
        );

        const initialItems = yield* listItems(input).pipe(Effect.orElseSucceed(() => []));
        const counts = yield* countOpenSummary();
        const initialSeq = yield* Ref.updateAndGet(seqRef, (n) => n + 1);
        const initialFrame: AgyNeedsYouDelta = {
          seq: initialSeq,
          fullSnapshot: true,
          upserts: initialItems,
          removedIds: [],
          openCount: counts.openCount,
          criticalCount: counts.criticalCount,
        };

        const updates = Stream.unfold(undefined as void, () =>
          Effect.gen(function* () {
            for (;;) {
              yield* Queue.take(wakeQueue);
              if (deltaCoalesceMs > 0) {
                yield* Effect.sleep(Duration.millis(deltaCoalesceMs));
              }
              yield* Queue.clear(wakeQueue);

              const dirty = [...sub.dirtyIds];
              const removed = [...sub.removedIds];
              sub.dirtyIds.clear();
              sub.removedIds.clear();
              if (dirty.length === 0 && removed.length === 0) continue;

              const upserts: Array<AgyNeedsYouItem> = [];
              const finalRemoved = new Set<string>(removed);
              for (const id of dirty) {
                const decoded = yield* loadDecodedRow(id).pipe(Effect.orElseSucceed(() => null));
                if (decoded === null) {
                  finalRemoved.add(id);
                  continue;
                }
                if (
                  !includeHistory &&
                  (decoded.item.status === "resolved" || decoded.item.status === "dismissed")
                ) {
                  // Still emit the status transition so subscribed clients can move/remove cleanly.
                  upserts.push(decoded.item);
                } else {
                  upserts.push(decoded.item);
                }
              }

              const nextCounts = yield* countOpenSummary();
              const seq = yield* Ref.updateAndGet(seqRef, (n) => n + 1);
              const delta: AgyNeedsYouDelta = {
                seq,
                fullSnapshot: false,
                upserts,
                removedIds: [...finalRemoved],
                openCount: nextCounts.openCount,
                criticalCount: nextCounts.criticalCount,
              };
              return [delta, undefined] as const;
            }
          }),
        );

        return Stream.concat(Stream.succeed(initialFrame), updates);
      }),
    );

  // Restore durable handoffs on startup, then subscribe to live runtime-request events.
  yield* restoreDurableHandoffsOnStartup();

  const startAfterSequence = yield* Effect.suspend(() =>
    typeof eventSink.latestSequence === "function" ? eventSink.latestSequence() : Effect.undefined,
  ).pipe(Effect.catchCause(() => Effect.undefined));

  yield* forkParked(
    eventSink
      .stream({
        eventTypes: ["runtime-request.updated"],
        bounded: false,
        ...(startAfterSequence === undefined ? {} : { afterSequence: startAfterSequence }),
      })
      .pipe(
        Stream.runForEach((stored) => {
          const event = stored.event as OrchestrationV2DomainEvent;
          if (event.type !== "runtime-request.updated") return Effect.void;
          return handleRuntimeRequestEvent(event.threadId, event.payload).pipe(Effect.ignoreCause);
        }),
        Effect.ignoreCause,
      ),
  );

  if (pollIntervalMs > 0) {
    yield* processTimersNow().pipe(
      Effect.ignoreCause,
      Effect.repeat(Schedule.spaced(Duration.millis(pollIntervalMs))),
      Effect.forkIn(serviceScope),
    );
  }

  // Ensure botStore is referenced cleanly for future lookups if needed.
  void botStore;

  const registerWorkflowResumeHandler = Effect.fn(
    "AgyNeedsYouService.registerWorkflowResumeHandler",
  )((handler: WorkflowResumeHandler) => Ref.set(workflowResumeHandlerRef, handler));

  const markItemResolved = Effect.fn("AgyNeedsYouService.markItemResolved")(function* (
    itemId: string,
  ) {
    const decoded = yield* loadDecodedRow(itemId);
    if (decoded === null) return false;
    if (decoded.item.status === "resolved") return true;
    const nowIso = DateTime.formatIso(yield* DateTime.now);
    const updated: AgyNeedsYouItem = {
      ...decoded.item,
      status: "resolved",
      snoozedUntil: null,
      updatedAt: nowIso,
    };
    yield* persistRow(updated, decoded.workflowResume);
    return true;
  });

  return AgyNeedsYouService.of({
    listItems,
    getItem,
    streamDeltas,
    upsertItem,
    requestHumanHandoff,
    resolve,
    snooze,
    unsnooze,
    dismiss,
    reopen,
    processTimersNow,
    withBrowserProfileLock,
    registerWorkflowResumeHandler,
    markItemResolved,
  });
});

export const layer = Layer.effect(AgyNeedsYouService, make());
export const layerWithOptions = (options: AgyNeedsYouOptions) =>
  Layer.effect(AgyNeedsYouService, make(options));
