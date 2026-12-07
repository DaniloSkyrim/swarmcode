import { applyThreadPullRequestLinkUpdate } from "../threadPullRequests.ts";
import {
  applyOrchestrationV2ThreadVisit,
  isQueuedProviderThreadPlaceholder,
} from "@t3tools/contracts";
import type {
  MessageId,
  OrchestrationV2DomainEvent,
  OrchestrationV2Run,
  OrchestrationV2ThreadProjection,
  OrchestrationV2ThreadTextDelta,
  OrchestrationV2TurnItem,
  PlanId,
  TurnItemId,
} from "@t3tools/contracts";
import type * as DateTime from "effect/DateTime";
import {
  restoreSubagentBodies,
  restoreTurnItemBodies,
  type DedupedBodySource,
} from "@t3tools/shared/orchestrationV2DedupedBodies";
import {
  createOrchestrationV2TurnItemVisibility,
  isOrchestrationV2TurnItemVisible,
} from "@t3tools/shared/orchestrationV2Timeline";

export type ApplyOrchestrationV2ProjectionEventOptions = {
  readonly partialTimeline?: boolean;
  readonly latestLocalTurnOrdinal?: number | null;
  readonly onWatermarkAdvance?: (ordinal: number) => void;
};

// Keyed by `next` with a WeakRef to `previous`: each newly cloned array has at most
// one predecessor, avoiding per-chunk nested WeakMap allocations and retention chains.
const arrayReplacementByNext = new WeakMap<
  ReadonlyArray<unknown>,
  { readonly previous: WeakRef<ReadonlyArray<unknown>>; readonly index: number }
>();

export function getProjectionArrayReplacementIndex(
  previous: ReadonlyArray<unknown>,
  next: ReadonlyArray<unknown>,
): number | undefined {
  const entry = arrayReplacementByNext.get(next);
  return entry !== undefined && entry.previous.deref() === previous ? entry.index : undefined;
}

export function recordProjectionArrayReplacement(
  previous: ReadonlyArray<unknown>,
  next: ReadonlyArray<unknown>,
  index: number,
): void {
  arrayReplacementByNext.set(next, { previous: new WeakRef(previous), index });
}

export function replaceProjectionArrayItem<T>(
  items: ReadonlyArray<T>,
  index: number,
  item: T,
): ReadonlyArray<T> {
  const next = items.slice();
  next[index] = item;
  recordProjectionArrayReplacement(items, next, index);
  return next;
}

type BatchArrayState<T> = {
  readonly initial: ReadonlyArray<T>;
  draft: Array<T> | undefined;
  // -2 = untouched, >= 0 = single index replaced on initial, -1 = multiple indices or structural change
  replacedIndex: number;
};

interface ProjectionBatchContext {
  readonly messages: BatchArrayState<OrchestrationV2ThreadProjection["messages"][number]>;
  readonly turnItems: BatchArrayState<OrchestrationV2ThreadProjection["turnItems"][number]>;
  readonly visibleTurnItems: BatchArrayState<
    OrchestrationV2ThreadProjection["visibleTurnItems"][number]
  >;
  readonly providerTurns: BatchArrayState<OrchestrationV2ThreadProjection["providerTurns"][number]>;
}

function replaceBatchArrayItem<T>(
  slot: BatchArrayState<T> | undefined,
  items: ReadonlyArray<T>,
  index: number,
  item: T,
): ReadonlyArray<T> {
  if (slot === undefined) {
    return replaceProjectionArrayItem(items, index, item);
  }
  if (items === slot.draft) {
    slot.draft[index] = item;
    if (slot.replacedIndex !== index) slot.replacedIndex = -1;
    return slot.draft;
  }
  const draft = items.slice();
  draft[index] = item;
  slot.draft = draft;
  slot.replacedIndex = items === slot.initial ? index : -1;
  return draft;
}

function upsertEntity<T extends { readonly id: unknown }>(
  items: ReadonlyArray<T>,
  item: T,
): ReadonlyArray<T> {
  for (let index = items.length - 1; index >= 0; index -= 1) {
    const candidate = items[index]!;
    if (candidate.id === item.id) {
      return candidate === item ? items : replaceProjectionArrayItem(items, index, item);
    }
  }
  return [...items, item];
}

// The server's reasoning preview is the settled text with whitespace collapsed, cut with `…`.
// A mismatch means the provider corrected the text, so prior streamed text is stale.
function reasoningPreviewMatches(preview: string, text: string): boolean {
  const collapse = (value: string) => value.replace(/\s+/gu, " ").trim();
  return collapse(text).startsWith(
    collapse(preview.endsWith("…") ? preview.slice(0, -1) : preview),
  );
}

// A deduped item repeats a record the stream just sent, so search newest first.
function latestBodies(projection: OrchestrationV2ThreadProjection): DedupedBodySource {
  return {
    messageText: (id) => projection.messages.findLast((message) => message.id === id)?.text,
    checkpointFiles: (id) =>
      projection.checkpoints.findLast((checkpoint) => checkpoint.id === id)?.files,
    subagent: (id) => projection.subagents.findLast((subagent) => subagent.id === id),
  };
}

function removeVisibleItem(
  rows: OrchestrationV2ThreadProjection["visibleTurnItems"],
  sourceItemId: OrchestrationV2TurnItem["id"],
): OrchestrationV2ThreadProjection["visibleTurnItems"] {
  const index = rows.findIndex((row) => row.sourceItemId === sourceItemId);
  if (index === -1) return rows;
  return renumberVisibleItems([...rows.slice(0, index), ...rows.slice(index + 1)]);
}

function renumberVisibleItems(
  rows: OrchestrationV2ThreadProjection["visibleTurnItems"],
): OrchestrationV2ThreadProjection["visibleTurnItems"] {
  return rows.map((row, position) => (row.position === position ? row : { ...row, position }));
}

function shouldShowLocalTurnItem(
  projection: OrchestrationV2ThreadProjection,
  item: OrchestrationV2TurnItem,
): boolean {
  return isOrchestrationV2TurnItemVisible({
    item,
    runs: projection.runs,
    attempts: projection.attempts,
    items: projection.turnItems,
  });
}

function activeVisibleTurnItems(
  projection: OrchestrationV2ThreadProjection,
): OrchestrationV2ThreadProjection["visibleTurnItems"] {
  const rows = projection.visibleTurnItems;
  const isVisible = createOrchestrationV2TurnItemVisibility({
    runs: projection.runs,
    attempts: projection.attempts,
    items: projection.turnItems,
  });
  let next: Array<(typeof rows)[number]> | null = null;
  for (let index = 0; index < rows.length; index += 1) {
    const row = rows[index]!;
    const keep = row.visibility !== "local" || isVisible(row.item);
    if (!keep) {
      next ??= rows.slice(0, index);
      continue;
    }
    next?.push(row);
  }
  return next === null ? rows : renumberVisibleItems(next);
}

function oldestLocalTurnOrdinal(
  rows: OrchestrationV2ThreadProjection["visibleTurnItems"],
): number | null {
  let oldest: number | null = null;
  for (const row of rows) {
    if (row.visibility !== "local") continue;
    if (oldest === null || row.item.ordinal < oldest) {
      oldest = row.item.ordinal;
    }
  }
  return oldest;
}

const UNFINISHED_RUN_STATUSES: ReadonlySet<OrchestrationV2Run["status"]> = new Set([
  "preparing",
  "queued",
  "starting",
  "running",
  "waiting",
]);

function shouldDropMissingPartialTurnItem(
  projection: OrchestrationV2ThreadProjection,
  item: OrchestrationV2TurnItem,
  latestLocalTurnOrdinal: number | null | undefined,
): boolean {
  if (projection.visibleTurnItems.some((row) => row.sourceItemId === item.id)) {
    return false;
  }
  if (item.runId === null) {
    return isBelowPartialWindow(projection, item, latestLocalTurnOrdinal);
  }
  // A queued run keeps the ordinal it got when queued, so a steer sent later
  // can raise the watermark past it. Items of a run that has not finished are
  // new, not unloaded history: the first lands while the run is still queued,
  // and a bounded window can start after the ones before it.
  if (
    projection.runs.some((run) => run.id === item.runId && UNFINISHED_RUN_STATUSES.has(run.status))
  ) {
    return false;
  }
  // A final assistant or error item can land right after the latest run's terminal run.updated.
  let latestRun: OrchestrationV2Run | null = null;
  for (const run of projection.runs) {
    if (latestRun === null || run.ordinal > latestRun.ordinal) latestRun = run;
  }
  if (latestRun !== null && latestRun.id === item.runId) {
    return false;
  }
  if (
    projection.visibleTurnItems.some(
      (row) =>
        row.visibility === "local" &&
        row.item.runId === item.runId &&
        row.item.ordinal <= item.ordinal,
    )
  ) {
    return false;
  }
  return isBelowPartialWindow(projection, item, latestLocalTurnOrdinal);
}

function isBelowPartialWindow(
  projection: OrchestrationV2ThreadProjection,
  item: OrchestrationV2TurnItem,
  latestLocalTurnOrdinal: number | null | undefined,
): boolean {
  if (
    latestLocalTurnOrdinal !== null &&
    latestLocalTurnOrdinal !== undefined &&
    item.ordinal <= latestLocalTurnOrdinal
  ) {
    return true;
  }
  const oldest = oldestLocalTurnOrdinal(projection.visibleTurnItems);
  return oldest !== null && item.ordinal < oldest;
}

function upsertVisibleTurnItem(
  projection: OrchestrationV2ThreadProjection,
  item: OrchestrationV2TurnItem,
  partialTimeline: boolean,
  latestLocalTurnOrdinal: number | null | undefined,
  batch?: ProjectionBatchContext,
): OrchestrationV2ThreadProjection["visibleTurnItems"] {
  const rows = projection.visibleTurnItems;
  // Streamed updates land on the newest rows. Item ids are unique, so the
  // search can start there.
  let index = rows.length - 1;
  while (index >= 0 && rows[index]!.sourceItemId !== item.id) index -= 1;
  const next = {
    position: 0,
    visibility: "local" as const,
    sourceThreadId: item.threadId,
    sourceItemId: item.id,
    item,
  };
  const previous = index === -1 ? undefined : rows[index]!;
  if (
    previous !== undefined &&
    previous.visibility === next.visibility &&
    previous.sourceThreadId === next.sourceThreadId
  ) {
    if (previous.item === item) return rows;
    if (previous.item.ordinal === item.ordinal) {
      return replaceBatchArrayItem(batch?.visibleTurnItems, rows, index, {
        ...next,
        position: previous.position,
      });
    }
  }
  if (
    index === -1 &&
    partialTimeline &&
    shouldDropMissingPartialTurnItem(projection, item, latestLocalTurnOrdinal)
  ) {
    return rows;
  }
  // The item goes before the first later local row, as if its old row were
  // removed first. Inserts, reorders, and inherited-to-local changes need
  // this ordering pass; replacements above preserve every other row.
  let insertion = rows.length;
  for (let candidate = 0; candidate < rows.length; candidate += 1) {
    const row = rows[candidate]!;
    if (
      candidate !== index &&
      row.visibility === "local" &&
      (row.item.ordinal > item.ordinal ||
        (row.item.ordinal === item.ordinal &&
          String(row.item.id).localeCompare(String(item.id)) > 0))
    ) {
      insertion = candidate;
      break;
    }
  }
  const updated: Array<(typeof rows)[number]> = [];
  for (let source = 0; source < rows.length; source += 1) {
    if (source === insertion) updated.push(next);
    if (source !== index) updated.push(rows[source]!);
  }
  if (insertion === rows.length) updated.push(next);
  for (let position = 0; position < updated.length; position += 1) {
    const row = updated[position]!;
    if (row.position !== position) updated[position] = { ...row, position };
  }
  return updated;
}

// A user item retained for a queued run stays hidden until the run leaves the
// queue, and its update can arrive before or after that run update. Items in
// `turnItems` were loaded or streamed, so they skip the partial-window check;
// items never received stay absent.
function restoreQueuedUserItems(
  projection: OrchestrationV2ThreadProjection,
  runId?: OrchestrationV2Run["id"],
): OrchestrationV2ThreadProjection["visibleTurnItems"] {
  let visibleTurnItems = projection.visibleTurnItems;
  for (const item of projection.turnItems) {
    if (
      (runId !== undefined && item.runId !== runId) ||
      item.type !== "user_message" ||
      item.inputIntent !== "queued_turn"
    )
      continue;
    if (!shouldShowLocalTurnItem(projection, item)) continue;
    visibleTurnItems = upsertVisibleTurnItem(
      { ...projection, visibleTurnItems },
      item,
      false,
      null,
    );
  }
  return visibleTurnItems;
}

// Older caches can retain delivered queued input hidden by the former visibility rule.
// Request cards retained outside the window must not be pulled into the timeline.
export function restoreCachedProjectionVisibility(
  projection: OrchestrationV2ThreadProjection,
): OrchestrationV2ThreadProjection {
  const visibleTurnItems = restoreQueuedUserItems({
    ...projection,
    visibleTurnItems: activeVisibleTurnItems(projection),
  });
  return visibleTurnItems === projection.visibleTurnItems
    ? projection
    : { ...projection, visibleTurnItems };
}

export function applyOrchestrationV2ProjectionEvent(
  projection: OrchestrationV2ThreadProjection | null,
  event: OrchestrationV2DomainEvent,
  options?: ApplyOrchestrationV2ProjectionEventOptions,
): OrchestrationV2ThreadProjection | null {
  return applyOrchestrationV2ProjectionEventWithBatch(projection, event, options, undefined);
}

export function applyOrchestrationV2ProjectionEvents(
  projection: OrchestrationV2ThreadProjection | null,
  events: ReadonlyArray<OrchestrationV2DomainEvent>,
  options?: ApplyOrchestrationV2ProjectionEventOptions,
): OrchestrationV2ThreadProjection | null {
  if (projection === null || events.length === 0) return projection;
  if (events.length === 1) {
    return applyOrchestrationV2ProjectionEventWithBatch(projection, events[0]!, options, undefined);
  }
  const batch: ProjectionBatchContext = {
    messages: { initial: projection.messages, draft: undefined, replacedIndex: -2 },
    turnItems: { initial: projection.turnItems, draft: undefined, replacedIndex: -2 },
    visibleTurnItems: {
      initial: projection.visibleTurnItems,
      draft: undefined,
      replacedIndex: -2,
    },
    providerTurns: { initial: projection.providerTurns, draft: undefined, replacedIndex: -2 },
  };
  let current: OrchestrationV2ThreadProjection | null = projection;
  let watermark = options?.latestLocalTurnOrdinal ?? null;
  const partialTimeline = options?.partialTimeline === true;
  let stepOptions = options;
  for (const event of events) {
    const previous: OrchestrationV2ThreadProjection | null = current;
    current = applyOrchestrationV2ProjectionEventWithBatch(current, event, stepOptions, batch);
    if (current === null) return null;
    if (
      partialTimeline &&
      current !== previous &&
      event.type === "turn-item.updated" &&
      (watermark === null || event.payload.ordinal > watermark)
    ) {
      watermark = event.payload.ordinal;
      options?.onWatermarkAdvance?.(watermark);
      stepOptions = { ...options, latestLocalTurnOrdinal: watermark };
    }
  }
  if (
    batch.messages.draft !== undefined &&
    batch.messages.replacedIndex >= 0 &&
    current.messages === batch.messages.draft
  ) {
    recordProjectionArrayReplacement(
      batch.messages.initial,
      batch.messages.draft,
      batch.messages.replacedIndex,
    );
  }
  if (
    batch.turnItems.draft !== undefined &&
    batch.turnItems.replacedIndex >= 0 &&
    current.turnItems === batch.turnItems.draft
  ) {
    recordProjectionArrayReplacement(
      batch.turnItems.initial,
      batch.turnItems.draft,
      batch.turnItems.replacedIndex,
    );
  }
  if (
    batch.visibleTurnItems.draft !== undefined &&
    batch.visibleTurnItems.replacedIndex >= 0 &&
    current.visibleTurnItems === batch.visibleTurnItems.draft
  ) {
    recordProjectionArrayReplacement(
      batch.visibleTurnItems.initial,
      batch.visibleTurnItems.draft,
      batch.visibleTurnItems.replacedIndex,
    );
  }
  if (
    batch.providerTurns.draft !== undefined &&
    batch.providerTurns.replacedIndex >= 0 &&
    current.providerTurns === batch.providerTurns.draft
  ) {
    recordProjectionArrayReplacement(
      batch.providerTurns.initial,
      batch.providerTurns.draft,
      batch.providerTurns.replacedIndex,
    );
  }
  return current;
}

function applyOrchestrationV2ProjectionEventWithBatch(
  projection: OrchestrationV2ThreadProjection | null,
  event: OrchestrationV2DomainEvent,
  options: ApplyOrchestrationV2ProjectionEventOptions | undefined,
  batch: ProjectionBatchContext | undefined,
): OrchestrationV2ThreadProjection | null {
  if (projection === null || event.threadId !== projection.thread.id) return projection;

  const partialTimeline = options?.partialTimeline === true;
  const latestLocalTurnOrdinal = options?.latestLocalTurnOrdinal;
  const base = { ...projection, updatedAt: event.occurredAt };
  switch (event.type) {
    case "thread.pull-request-link-updated":
      return {
        ...projection,
        thread: applyThreadPullRequestLinkUpdate(projection.thread, event.payload),
      };
    case "thread.created":
    case "thread.archived":
    case "thread.unarchived":
    case "thread.deleted":
    case "thread.settled":
    case "thread.unsettled":
    case "thread.snoozed":
    case "thread.unsnoozed":
    case "thread.auto-settle-set":
    case "thread.pinned":
    case "thread.unpinned":
    case "thread.pin-reordered":
    case "thread.metadata-updated":
    case "thread.runtime-mode-updated":
    case "thread.interaction-mode-updated":
    case "thread.model-selection-updated":
    case "thread.provider-switched":
    case "thread.guest-share-updated":
      return { ...base, thread: event.payload };
    // Reordering and PR refreshes keep the orchestrator's activity time, as the server does.
    case "thread.active-reordered":
    case "thread.pull-request-synced":
    case "thread.issue-synced":
      return { ...base, thread: event.payload, updatedAt: event.payload.updatedAt };
    // Visited tracking, tags and tool overrides are not activity: skip the updatedAt bump.
    case "thread.visited":
    case "thread.tags-updated":
    case "thread.tool-overrides-updated":
    case "thread.marked-unread":
      return { ...projection, thread: event.payload };
    case "thread.visit-recorded":
      return {
        ...projection,
        thread: applyOrchestrationV2ThreadVisit(projection.thread, event.payload),
      };
    case "run.created":
    case "run.updated": {
      // Lifecycle updates carry the run as it was when the turn started. What the run returned
      // is written by its own event, and an update without it must not take it away.
      let runIndex = base.runs.length - 1;
      while (runIndex >= 0 && base.runs[runIndex]!.id !== event.payload.id) runIndex -= 1;
      const known = runIndex === -1 ? undefined : base.runs[runIndex];
      const run =
        event.payload.output === undefined && known?.output !== undefined
          ? { ...event.payload, output: known.output }
          : event.payload;
      const runs =
        runIndex === -1
          ? [...base.runs, run]
          : replaceProjectionArrayItem(base.runs, runIndex, run);
      const next = { ...base, runs };
      const visible = { ...next, visibleTurnItems: activeVisibleTurnItems(next) };
      const wasQueued = known?.status === "queued";
      return wasQueued && event.payload.status !== "queued"
        ? { ...visible, visibleTurnItems: restoreQueuedUserItems(visible, event.payload.id) }
        : visible;
    }
    case "run.background-work-cancelled":
      return {
        ...base,
        runs: base.runs.map((run) =>
          run.id === event.payload.runId
            ? {
                ...run,
                restartCancelledBackgroundWork: event.payload.restartCancelledBackgroundWork,
              }
            : run,
        ),
      };
    case "run.output-submitted":
      return {
        ...base,
        runs: base.runs.map((run) =>
          run.id === event.payload.runId ? { ...run, output: event.payload.output } : run,
        ),
      };
    case "run-attempt.created":
    case "run-attempt.updated": {
      const next = { ...base, attempts: upsertEntity(base.attempts, event.payload) };
      return { ...next, visibleTurnItems: activeVisibleTurnItems(next) };
    }
    case "node.updated":
      return { ...base, nodes: upsertEntity(base.nodes, event.payload) };
    case "subagent.updated": {
      let subagentIndex = base.subagents.length - 1;
      while (subagentIndex >= 0 && base.subagents[subagentIndex]!.id !== event.payload.id) {
        subagentIndex -= 1;
      }
      const existing = subagentIndex === -1 ? undefined : base.subagents[subagentIndex];
      const updatedSubagent = restoreSubagentBodies(event.payload, existing);
      return {
        ...base,
        subagents:
          subagentIndex === -1
            ? [...base.subagents, updatedSubagent]
            : replaceProjectionArrayItem(base.subagents, subagentIndex, updatedSubagent),
      };
    }
    case "provider-session.attached":
    case "provider-session.updated":
      return {
        ...base,
        providerSessions: upsertEntity(base.providerSessions, event.payload),
      };
    case "provider-session.detached":
      return {
        ...base,
        providerSessions: base.providerSessions.filter(
          (session) => session.id !== event.payload.providerSessionId,
        ),
      };
    case "provider-thread.updated":
      return {
        ...base,
        thread:
          event.payload.appThreadId === base.thread.id &&
          !isQueuedProviderThreadPlaceholder(event.payload)
            ? { ...base.thread, activeProviderThreadId: event.payload.id }
            : base.thread,
        providerThreads: upsertEntity(base.providerThreads, event.payload),
      };
    case "provider-turn.updated": {
      let turnIndex = base.providerTurns.length - 1;
      while (turnIndex >= 0 && base.providerTurns[turnIndex]!.id !== event.payload.id) {
        turnIndex -= 1;
      }
      const existing = turnIndex === -1 ? undefined : base.providerTurns[turnIndex];
      const tokenUsage = event.payload.tokenUsage ?? existing?.tokenUsage;
      const turn =
        tokenUsage === undefined || event.payload.tokenUsage !== undefined
          ? event.payload
          : { ...event.payload, tokenUsage };
      return {
        ...base,
        providerTurns:
          turnIndex === -1
            ? [...base.providerTurns, turn]
            : replaceBatchArrayItem(batch?.providerTurns, base.providerTurns, turnIndex, turn),
      };
    }
    case "runtime-request.updated":
      return { ...base, runtimeRequests: upsertEntity(base.runtimeRequests, event.payload) };
    case "message.updated": {
      let messageIndex = base.messages.length - 1;
      while (messageIndex >= 0 && base.messages[messageIndex]!.id !== event.payload.id) {
        messageIndex -= 1;
      }
      return {
        ...base,
        messages:
          messageIndex === -1
            ? [...base.messages, event.payload]
            : replaceBatchArrayItem(batch?.messages, base.messages, messageIndex, event.payload),
      };
    }
    case "plan.updated":
      return { ...base, plans: upsertEntity(base.plans, event.payload) };
    case "turn-item.updated": {
      let payload = restoreTurnItemBodies(event.payload, latestBodies(projection));
      // Streamed updates land on the newest items, so search from the end.
      let itemIndex = projection.turnItems.length - 1;
      while (itemIndex >= 0 && projection.turnItems[itemIndex]!.id !== payload.id) {
        itemIndex -= 1;
      }
      const previous = itemIndex === -1 ? undefined : projection.turnItems[itemIndex];
      const deferredWork = previous?.deferredWork;
      if (deferredWork !== undefined) payload = { ...payload, deferredWork };
      if (
        payload.type === "reasoning" &&
        payload.textOmitted === true &&
        previous?.type === "reasoning" &&
        previous.textOmitted !== true &&
        previous.text.length > payload.text.length &&
        reasoningPreviewMatches(payload.text, previous.text)
      ) {
        // Keep already-streamed text on screen while `textOmitted` triggers the final detail fetch.
        payload = { ...payload, text: previous.text };
      }
      if (
        partialTimeline &&
        itemIndex === -1 &&
        shouldDropMissingPartialTurnItem(projection, payload, latestLocalTurnOrdinal)
      ) {
        return projection;
      }
      const turnItems =
        itemIndex === -1
          ? [...projection.turnItems, payload]
          : replaceBatchArrayItem(batch?.turnItems, projection.turnItems, itemIndex, payload);
      const next = { ...base, turnItems };
      // Only interrupt requests can change another item's visibility. Streaming
      // text/tool updates must not recheck every row against every run.
      const visible =
        payload.type === "run_interrupt_request" || previous?.type === "run_interrupt_request"
          ? { ...next, visibleTurnItems: activeVisibleTurnItems(next) }
          : next;
      return {
        ...next,
        visibleTurnItems: shouldShowLocalTurnItem(next, payload)
          ? upsertVisibleTurnItem(visible, payload, partialTimeline, latestLocalTurnOrdinal, batch)
          : removeVisibleItem(visible.visibleTurnItems, payload.id),
      };
    }
    case "checkpoint-scope.created":
      return { ...base, checkpointScopes: upsertEntity(base.checkpointScopes, event.payload) };
    case "checkpoint.captured":
      return { ...base, checkpoints: upsertEntity(base.checkpoints, event.payload) };
    case "checkpoint.rollback-requested":
      return base;
    case "context-handoff.updated":
      return { ...base, contextHandoffs: upsertEntity(base.contextHandoffs, event.payload) };
    case "context-transfer.created":
    case "context-transfer.updated":
      return { ...base, contextTransfers: upsertEntity(base.contextTransfers, event.payload) };
  }
}

function applyTurnItemTextDelta(
  projection: OrchestrationV2ThreadProjection,
  input: {
    readonly id: TurnItemId;
    readonly expectedType: "any" | "assistant_message" | "proposed_plan";
    readonly expectedRecordId?: MessageId | PlanId;
    readonly offset: number;
    readonly chunk: string;
    readonly occurredAt: DateTime.Utc;
    readonly updatedAt: DateTime.Utc;
    readonly done?: true;
  },
  options?: ApplyOrchestrationV2ProjectionEventOptions,
): OrchestrationV2ThreadProjection | null {
  let itemIndex = projection.turnItems.length - 1;
  while (itemIndex >= 0 && projection.turnItems[itemIndex]!.id !== input.id) {
    itemIndex -= 1;
  }
  if (itemIndex === -1) return null;
  const existing = projection.turnItems[itemIndex]!;
  if (
    existing.type !== "assistant_message" &&
    existing.type !== "reasoning" &&
    existing.type !== "proposed_plan"
  ) {
    return null;
  }
  if (input.expectedType !== "any" && existing.type !== input.expectedType) {
    return null;
  }
  if (
    input.expectedType === "assistant_message" &&
    existing.type === "assistant_message" &&
    existing.messageId !== input.expectedRecordId
  ) {
    return null;
  }
  if (
    input.expectedType === "proposed_plan" &&
    existing.type === "proposed_plan" &&
    existing.planId !== input.expectedRecordId
  ) {
    return null;
  }
  if (!existing.streaming || existing.status !== "running") return null;

  const previousText = existing.type === "proposed_plan" ? existing.markdown : existing.text;
  if (previousText.length !== input.offset) return null;

  const nextText = `${previousText}${input.chunk}`;
  const nextStatus = input.done === true ? ("completed" as const) : existing.status;
  const nextStreaming = input.done === true ? false : existing.streaming;
  const nextCompletedAt = input.done === true ? input.updatedAt : existing.completedAt;
  const nextItem: OrchestrationV2TurnItem =
    existing.type === "proposed_plan"
      ? {
          ...existing,
          status: nextStatus,
          streaming: nextStreaming,
          completedAt: nextCompletedAt,
          markdown: nextText,
          updatedAt: input.updatedAt,
        }
      : {
          ...existing,
          status: nextStatus,
          streaming: nextStreaming,
          completedAt: nextCompletedAt,
          text: nextText,
          updatedAt: input.updatedAt,
        };

  const partialTimeline = options?.partialTimeline === true;
  const latestLocalTurnOrdinal = options?.latestLocalTurnOrdinal;
  const turnItems = replaceProjectionArrayItem(projection.turnItems, itemIndex, nextItem);
  const next = { ...projection, updatedAt: input.occurredAt, turnItems };
  return {
    ...next,
    visibleTurnItems: shouldShowLocalTurnItem(next, nextItem)
      ? upsertVisibleTurnItem(next, nextItem, partialTimeline, latestLocalTurnOrdinal)
      : removeVisibleItem(next.visibleTurnItems, nextItem.id),
  };
}

/** Returns null when the delta's base record or offset does not match so callers can resync. */
export function applyOrchestrationV2ThreadTextDelta(
  projection: OrchestrationV2ThreadProjection | null,
  delta: OrchestrationV2ThreadTextDelta,
  options?: ApplyOrchestrationV2ProjectionEventOptions,
): OrchestrationV2ThreadProjection | null {
  if (projection === null) return null;
  switch (delta.target) {
    case "message": {
      let messageIndex = projection.messages.length - 1;
      while (messageIndex >= 0 && projection.messages[messageIndex]!.id !== delta.id) {
        messageIndex -= 1;
      }
      if (messageIndex === -1) return null;
      const existing = projection.messages[messageIndex]!;
      if (!existing.streaming || existing.text.length !== delta.offset) return null;
      const messageUpdatedAt = delta.updatedAt ?? delta.occurredAt;
      const nextMessage = {
        ...existing,
        text: `${existing.text}${delta.chunk}`,
        updatedAt: messageUpdatedAt,
        streaming: delta.done === true ? false : existing.streaming,
      };
      const messages = replaceProjectionArrayItem(projection.messages, messageIndex, nextMessage);
      const nextProjection: OrchestrationV2ThreadProjection = {
        ...projection,
        updatedAt: delta.occurredAt,
        messages,
      };
      if (delta.mirrorItemId === undefined) return nextProjection;
      return applyTurnItemTextDelta(
        nextProjection,
        {
          id: delta.mirrorItemId,
          expectedType: "assistant_message",
          expectedRecordId: delta.id,
          offset: delta.offset,
          chunk: delta.chunk,
          occurredAt: delta.occurredAt,
          updatedAt: delta.mirrorUpdatedAt ?? messageUpdatedAt,
          ...(delta.done === true ? { done: true as const } : {}),
        },
        options,
      );
    }
    case "turn-item":
      return applyTurnItemTextDelta(
        projection,
        {
          id: delta.id,
          expectedType: "any",
          offset: delta.offset,
          chunk: delta.chunk,
          occurredAt: delta.occurredAt,
          updatedAt: delta.updatedAt ?? delta.occurredAt,
          ...(delta.done === true ? { done: true as const } : {}),
        },
        options,
      );
    case "plan": {
      let planIndex = projection.plans.length - 1;
      while (planIndex >= 0 && projection.plans[planIndex]!.id !== delta.id) {
        planIndex -= 1;
      }
      if (planIndex === -1) return null;
      const existing = projection.plans[planIndex]!;
      if (
        existing.kind !== "proposed_plan" ||
        (existing.status !== "draft" && existing.status !== "active") ||
        existing.markdown.length !== delta.offset
      ) {
        return null;
      }
      const nextPlan = {
        ...existing,
        markdown: `${existing.markdown}${delta.chunk}`,
      };
      const plans = replaceProjectionArrayItem(projection.plans, planIndex, nextPlan);
      const nextProjection: OrchestrationV2ThreadProjection = {
        ...projection,
        updatedAt: delta.occurredAt,
        plans,
      };
      if (delta.mirrorItemId === undefined) return nextProjection;
      return applyTurnItemTextDelta(
        nextProjection,
        {
          id: delta.mirrorItemId,
          expectedType: "proposed_plan",
          expectedRecordId: delta.id,
          offset: delta.offset,
          chunk: delta.chunk,
          occurredAt: delta.occurredAt,
          updatedAt: delta.mirrorUpdatedAt ?? delta.occurredAt,
        },
        options,
      );
    }
  }
}
