import type {
  OrchestrationV2ConversationMessage,
  OrchestrationV2ThreadProjection,
  ScopedThreadRef,
} from "@t3tools/contracts";
import * as Option from "effect/Option";
import { AsyncResult, Atom } from "effect/reactivity";
import { sameData } from "./sameData.ts";

import {
  deriveThreadQueueWorkflowState,
  getUserQueuedThreadRuns,
  type ThreadQueueWorkflowState,
} from "./threadWorkflows.ts";
import { deriveThreadTurnSubagents, type ThreadTurnSubagents } from "./threadSubagents.ts";
import {
  deriveUsageLimitNoticeRows,
  presentRunStop,
  withoutUsageLimitNoticeRows,
  type RunStopPresentation,
  type UsageLimitNoticeRows,
} from "./threadExecution.ts";
import {
  deriveThreadCheckpointSummaries,
  type ThreadCheckpointSummary,
} from "./threadCheckpoints.ts";
import type {
  EnvironmentThread,
  EnvironmentThreadStructure,
  ThreadStructure,
  ThreadStructureThread,
  ThreadStructureTurnItem,
  ThreadStructureVisibleTurnItem,
} from "./models.ts";
import { EMPTY_ENVIRONMENT_THREAD_STATE, type EnvironmentThreadState } from "./threadState.ts";
import {
  createQuestionHistoryProjector,
  derivePendingThreadRequests,
  type PendingThreadRequests,
} from "./threadRequests.ts";
import { arrayElementsEqual, parseThreadKey, threadKey } from "./entities.ts";
import {
  getProjectionArrayReplacementIndex,
  recordProjectionArrayReplacement,
} from "./orchestrationV2Projection.ts";

const EMPTY_VISIBLE_TURN_ITEMS: OrchestrationV2ThreadProjection["visibleTurnItems"] = Object.freeze(
  [],
);
const EMPTY_THREAD_STRUCTURE_TURN_ITEMS: ReadonlyArray<ThreadStructureVisibleTurnItem> =
  Object.freeze([]);
const EMPTY_CHECKPOINT_SUMMARIES: ReadonlyArray<ThreadCheckpointSummary> = Object.freeze([]);
const EMPTY_PROVIDER_TURNS: OrchestrationV2ThreadProjection["providerTurns"] = Object.freeze([]);
const NON_WHITESPACE_RE = /\S/;
const hasNonWhitespace = (text: string): boolean => text.length > 0 && NON_WHITESPACE_RE.test(text);

/**
 * Changes when the agent may have changed the workspace, so file views and host images refresh.
 * File tools are explicit; commands, MCP or dynamic tools and subagents are included because
 * they can mutate the workspace without reporting the paths they touched. Tools still running
 * before the latest settled one are counted, so a background tool that finishes late changes it.
 */
export function deriveWorkspaceMutationId(
  visibleTurnItems: ReadonlyArray<ThreadStructureVisibleTurnItem>,
  latestCheckpointCompletedAt: string | null,
) {
  let itemId: string | null = null;
  let unsettledBefore = 0;
  for (let index = visibleTurnItems.length - 1; index >= 0; index -= 1) {
    const item = visibleTurnItems[index]?.item;
    if (!item) continue;
    if (
      item.type !== "command_execution" &&
      item.type !== "file_change" &&
      item.type !== "dynamic_tool" &&
      item.type !== "subagent"
    ) {
      continue;
    }
    if (item.status === "pending" || item.status === "running" || item.status === "waiting") {
      if (itemId !== null) unsettledBefore += 1;
      continue;
    }
    itemId ??= item.id;
  }
  if (itemId === null && latestCheckpointCompletedAt === null) return null;
  return JSON.stringify(
    unsettledBefore === 0
      ? [itemId, latestCheckpointCompletedAt]
      : [itemId, latestCheckpointCompletedAt, unsettledBefore],
  );
}

type TurnItem = OrchestrationV2ThreadProjection["turnItems"][number];
type VisibleTurnItem = OrchestrationV2ThreadProjection["visibleTurnItems"][number];
type AppThread = OrchestrationV2ThreadProjection["thread"];

// Items are stripped once each: unchanged items keep their identity across
// structure changes, which the incremental timeline relies on.
const structureTurnItems = new WeakMap<TurnItem, ThreadStructureTurnItem>();
const structureVisibleTurnItems = new WeakMap<VisibleTurnItem, ThreadStructureVisibleTurnItem>();

// Queued text, attachments and attribution all come from the message, so its identity covers them.
function queueWorkflowStatesEqual(
  left: ThreadQueueWorkflowState,
  right: ThreadQueueWorkflowState,
): boolean {
  return (
    left.activeRun === right.activeRun &&
    left.isHeld === right.isHeld &&
    left.canSendNow === right.canSendNow &&
    left.canPromoteToSteer === right.canPromoteToSteer &&
    left.promoteSkipsCompaction === right.promoteSkipsCompaction &&
    left.queuedRuns.length === right.queuedRuns.length &&
    left.queuedRuns.every(
      (queued, index) =>
        queued.run === right.queuedRuns[index]!.run &&
        queued.stopBlocksPromotion === right.queuedRuns[index]!.stopBlocksPromotion &&
        queued.message === right.queuedRuns[index]!.message,
    )
  );
}

function toThreadStructureTurnItem(item: TurnItem): ThreadStructureTurnItem {
  if (item.type !== "assistant_message" && item.type !== "reasoning") return item;
  let structure = structureTurnItems.get(item);
  if (structure === undefined) {
    const { text: _text, updatedAt: _updatedAt, ...rest } = item;
    structure = rest;
    structureTurnItems.set(item, structure);
  }
  return structure;
}

function toThreadStructureVisibleTurnItem(
  visibleItem: VisibleTurnItem,
): ThreadStructureVisibleTurnItem {
  const item = toThreadStructureTurnItem(visibleItem.item);
  if (item === visibleItem.item) return visibleItem;
  let structure = structureVisibleTurnItems.get(visibleItem);
  if (structure === undefined) {
    structure = { ...visibleItem, item };
    structureVisibleTurnItems.set(visibleItem, structure);
  }
  return structure;
}

/** Whether the structure kept every field of this row: true for all but streamed items. */
export function isCompleteTurnItemRow(row: ThreadStructureVisibleTurnItem): row is VisibleTurnItem {
  return row.item.type !== "assistant_message" && row.item.type !== "reasoning";
}

// The open thread is marked visited several times while a reply streams. Visit
// state is read from the shell, or from lastVisitedAtAtom while the thread is
// not in the shell index yet, so a mark is not structure. Showing the thread
// also records an open, which only ranks search and is read from the shell.
function toThreadStructureThread(thread: AppThread): ThreadStructureThread {
  const {
    updatedAt: _updatedAt,
    lastVisitedAt: _lastVisitedAt,
    opens: _opens,
    ...structure
  } = thread;
  return structure;
}

function toThreadStructure(projection: OrchestrationV2ThreadProjection): ThreadStructure {
  const { updatedAt: _updatedAt, ...structure } = projection;
  return {
    ...structure,
    thread: toThreadStructureThread(projection.thread),
    turnItems: projection.turnItems.map(toThreadStructureTurnItem),
    visibleTurnItems: projection.visibleTurnItems.map(toThreadStructureVisibleTurnItem),
  };
}

// Compare plain objects structurally while ignoring up to three stripped fields without allocating clones.
function sameDataExceptTwoKeys<T extends object>(
  previous: T,
  next: T,
  skipA: string,
  skipB: string,
  skipC?: string,
): boolean {
  if (previous === next) return true;
  const left = previous as Record<string, unknown>;
  const right = next as Record<string, unknown>;
  for (const key in left) {
    if (key === skipA || key === skipB || (skipC !== undefined && key === skipC)) continue;
    if (!sameData(left[key], right[key])) return false;
  }
  for (const key in right) {
    if (key === skipA || key === skipB || (skipC !== undefined && key === skipC)) continue;
    if (right[key] !== undefined && !Object.hasOwn(left, key)) return false;
  }
  return true;
}

function sameTurnItemStructure(previous: TurnItem, next: TurnItem): boolean {
  if (previous === next) return true;
  if (
    previous.id !== next.id ||
    previous.type !== next.type ||
    (previous.type !== "assistant_message" && previous.type !== "reasoning")
  ) {
    return false;
  }
  return sameDataExceptTwoKeys(previous, next, "text", "updatedAt");
}

// A streaming reply's text also lands on its message; readers of that text read the live thread.
function sameMessageStructure(
  previous: OrchestrationV2ConversationMessage,
  next: OrchestrationV2ConversationMessage,
): boolean {
  if (previous === next) return true;
  if (!previous.streaming || !next.streaming || previous.id !== next.id) return false;
  return sameDataExceptTwoKeys(previous, next, "text", "updatedAt");
}

// Token usage ticks on an active provider turn do not alter thread structure;
// live usage readers subscribe to providerTurnsAtom instead of quietThreadAtom.
function sameProviderTurnStructure(
  previous: OrchestrationV2ThreadProjection["providerTurns"][number],
  next: OrchestrationV2ThreadProjection["providerTurns"][number],
): boolean {
  if (previous === next) return true;
  if (previous.id !== next.id || previous.status !== next.status) return false;
  if (previous.status !== "running" && previous.status !== "pending") return false;
  return sameDataExceptTwoKeys(previous, next, "tokenUsage", "updatedAt");
}

function sameProjectionArray<T>(
  previous: ReadonlyArray<T>,
  next: ReadonlyArray<T>,
  same: (previous: T, next: T) => boolean,
): boolean {
  if (previous === next) return true;
  if (previous.length !== next.length) return false;
  const replacedIndex = getProjectionArrayReplacementIndex(previous, next);
  if (replacedIndex !== undefined) return same(previous[replacedIndex]!, next[replacedIndex]!);
  return previous.every((item, index) => same(item, next[index]!));
}

function sameVisibleTurnItemStructure(before: VisibleTurnItem, after: VisibleTurnItem): boolean {
  return (
    before === after ||
    (before.position === after.position &&
      before.visibility === after.visibility &&
      before.sourceThreadId === after.sourceThreadId &&
      before.sourceItemId === after.sourceItemId &&
      sameTurnItemStructure(before.item, after.item))
  );
}

/** Whether `next` only streams more text into assistant messages that were already streaming. */
function sameApartFromStreamedAssistantText(
  previous: OrchestrationV2ThreadProjection["visibleTurnItems"],
  next: OrchestrationV2ThreadProjection["visibleTurnItems"],
): boolean {
  return sameProjectionArray(
    previous,
    next,
    (before, after) =>
      before === after ||
      (before.item.type === "assistant_message" &&
        before.item.streaming &&
        after.item.type === "assistant_message" &&
        after.item.streaming &&
        // An empty message can be absent from the feed until its first visible text.
        hasNonWhitespace(before.item.text) === hasNonWhitespace(after.item.text) &&
        sameVisibleTurnItemStructure(before, after)),
  );
}

/** Whether `next` only streams more text into already-streaming assistant or reasoning items. */
function sameApartFromStreamedItemText(
  previous: OrchestrationV2ThreadProjection["visibleTurnItems"],
  next: OrchestrationV2ThreadProjection["visibleTurnItems"],
): boolean {
  return sameProjectionArray(
    previous,
    next,
    (before, after) =>
      before === after ||
      (((before.item.type === "assistant_message" && after.item.type === "assistant_message") ||
        (before.item.type === "reasoning" && after.item.type === "reasoning")) &&
        before.item.streaming &&
        after.item.streaming &&
        hasNonWhitespace(before.item.text) === hasNonWhitespace(after.item.text) &&
        sameVisibleTurnItemStructure(before, after)),
  );
}

/**
 * Whether `previous` and `next` have the same ThreadStructure: they differ
 * only by text streamed into existing assistant and reasoning items, live token
 * usage updates on active provider turns, a visit mark, or a recorded open. The
 * same items exist, with the same status, and every other field is unchanged.
 */
export function sameThreadStructure(
  previous: OrchestrationV2ThreadProjection,
  next: OrchestrationV2ThreadProjection,
): boolean {
  if (previous === next) return true;
  for (const key in next) {
    if (
      key === "thread" ||
      key === "messages" ||
      key === "turnItems" ||
      key === "visibleTurnItems" ||
      key === "providerTurns" ||
      key === "updatedAt"
    ) {
      continue;
    }
    const typedKey = key as keyof OrchestrationV2ThreadProjection;
    if (previous[typedKey] !== next[typedKey]) return false;
  }
  if (
    previous.thread !== next.thread &&
    !sameDataExceptTwoKeys(previous.thread, next.thread, "updatedAt", "lastVisitedAt", "opens")
  ) {
    return false;
  }
  return (
    sameProjectionArray(previous.providerTurns, next.providerTurns, sameProviderTurnStructure) &&
    sameProjectionArray(previous.messages, next.messages, sameMessageStructure) &&
    sameProjectionArray(previous.turnItems, next.turnItems, sameTurnItemStructure) &&
    sameProjectionArray(
      previous.visibleTurnItems,
      next.visibleTurnItems,
      sameVisibleTurnItemStructure,
    )
  );
}

export function createEnvironmentThreadDetailAtoms<E>(
  threadStateAtom: (
    environmentId: ScopedThreadRef["environmentId"],
    threadId: ScopedThreadRef["threadId"],
  ) => Atom.Atom<AsyncResult.AsyncResult<EnvironmentThreadState, E>>,
) {
  const threadStateValueAtomFamily = Atom.family((key: string) => {
    const ref = parseThreadKey(key);
    return Atom.make((get) =>
      AsyncResult.getOrElse(
        get(threadStateAtom(ref.environmentId, ref.threadId)),
        () => EMPTY_ENVIRONMENT_THREAD_STATE,
      ),
    ).pipe(Atom.setIdleTTL(0), Atom.withLabel(`environment-thread-state-value:${key}`));
  });

  const threadAtomFamily = Atom.family((key: string) => {
    const ref = parseThreadKey(key);
    let previousProjection: OrchestrationV2ThreadProjection | null = null;
    let previousValue: EnvironmentThread | null = null;
    return Atom.make((get) => {
      const projection = Option.getOrNull(get(threadStateValueAtomFamily(key)).data);
      if (projection === previousProjection) return previousValue;
      previousProjection = projection;
      previousValue = projection === null ? null : { environmentId: ref.environmentId, projection };
      return previousValue;
    }).pipe(Atom.setIdleTTL(0), Atom.withLabel(`environment-thread:${key}`));
  });

  // Streamed assistant and reasoning text replaces an item several times a
  // second. Readers of the thread's structure (runs, requests, which items
  // exist and their status) keep the previous value through those updates.
  const quietThreadAtomFamily = Atom.family((key: string) => {
    let previousProjection: OrchestrationV2ThreadProjection | null = null;
    let previous: EnvironmentThreadStructure | null = null;
    return Atom.make((get) => {
      const next = get(threadAtomFamily(key));
      if (next === null) {
        previousProjection = null;
        previous = null;
      } else if (
        previousProjection === null ||
        !sameThreadStructure(previousProjection, next.projection)
      ) {
        previous = {
          environmentId: next.environmentId,
          projection: toThreadStructure(next.projection),
        };
      }
      // Comparing the latest projection lets consecutive replacements bypass history scans.
      previousProjection = next?.projection ?? null;
      return previous;
    }).pipe(Atom.setIdleTTL(0), Atom.withLabel(`environment-quiet-thread:${key}`));
  });

  // Read from the structure so streamed text does not rescan runs and turn items.
  const usageLimitNoticeRowsAtomFamily = Atom.family((key: string) => {
    let previous: EnvironmentThreadStructure | null = null;
    let value: UsageLimitNoticeRows | null = null;
    return Atom.make((get) => {
      const thread = get(quietThreadAtomFamily(key));
      if (thread !== previous) {
        previous = thread;
        value = thread === null ? null : deriveUsageLimitNoticeRows(thread.projection);
      }
      return value;
    }).pipe(Atom.setIdleTTL(0), Atom.withLabel(`environment-thread-usage-limit-notice:${key}`));
  });

  // Presentation only: the projection keeps every row for other readers.
  const visibleTurnItemsAtomFamily = Atom.family((key: string) => {
    const projectQuestionHistory = createQuestionHistoryProjector();
    let previousRows: OrchestrationV2ThreadProjection["visibleTurnItems"] | null = null;
    let previousNotice: UsageLimitNoticeRows | null = null;
    let previous = EMPTY_VISIBLE_TURN_ITEMS;
    let cachedRawIndex = -1;
    let cachedFilteredIndex = -1;
    return Atom.make((get): OrchestrationV2ThreadProjection["visibleTurnItems"] => {
      const projection = Option.getOrNull(get(threadStateValueAtomFamily(key)).data);
      if (projection === null) return EMPTY_VISIBLE_TURN_ITEMS;
      const rows = projectQuestionHistory(projection);
      const notice = get(usageLimitNoticeRowsAtomFamily(key));
      if (rows !== previousRows || notice !== previousNotice) {
        const priorRows = previousRows;
        const priorFiltered = previous;
        const sameNotice = notice === previousNotice;
        previousRows = rows;
        previousNotice = notice;
        if (sameNotice && notice !== null && priorRows !== null) {
          const replacedIndex = getProjectionArrayReplacementIndex(priorRows, rows);
          if (replacedIndex !== undefined) {
            const replaced = rows[replacedIndex]!;
            const isHidden =
              notice.itemIds.has(replaced.item.id) ||
              replaced.item.id === notice.providerNoticeItemId;
            if (isHidden) {
              return priorFiltered;
            }
            const priorAtIndex = priorRows[replacedIndex];
            if (priorAtIndex?.item.id === replaced.item.id) {
              let filteredIndex =
                cachedRawIndex === replacedIndex &&
                priorFiltered[cachedFilteredIndex]?.item.id === replaced.item.id
                  ? cachedFilteredIndex
                  : -1;
              if (filteredIndex < 0) {
                filteredIndex = priorFiltered.findIndex((row) => row.item.id === replaced.item.id);
              }
              if (filteredIndex >= 0) {
                cachedRawIndex = replacedIndex;
                cachedFilteredIndex = filteredIndex;
                const filtered = priorFiltered.slice();
                filtered[filteredIndex] = replaced;
                recordProjectionArrayReplacement(priorFiltered, filtered, filteredIndex);
                previous = filtered;
                return previous;
              }
            }
          }
        }
        cachedRawIndex = -1;
        cachedFilteredIndex = -1;
        previous = withoutUsageLimitNoticeRows(rows, notice);
      }
      return previous;
    }).pipe(Atom.setIdleTTL(0), Atom.withLabel(`environment-thread-visible-turn-items:${key}`));
  });

  const quietVisibleTurnItemsAtomFamily = Atom.family((key: string) => {
    const projectQuestionHistory = createQuestionHistoryProjector<ThreadStructureVisibleTurnItem>();
    return Atom.make((get) => {
      const thread = get(quietThreadAtomFamily(key));
      return thread === null
        ? EMPTY_THREAD_STRUCTURE_TURN_ITEMS
        : projectQuestionHistory(thread.projection);
    }).pipe(
      Atom.setIdleTTL(0),
      Atom.withLabel(`environment-quiet-thread-visible-turn-items:${key}`),
    );
  });

  // Holds while only streamed assistant text moves, so the timeline re-renders on structure;
  // each streaming message reads its text through assistantMessageTextAtom.
  const timelineVisibleTurnItemsAtomFamily = Atom.family((key: string) => {
    let held = EMPTY_VISIBLE_TURN_ITEMS;
    let latest = EMPTY_VISIBLE_TURN_ITEMS;
    return Atom.make((get) => {
      const next = get(visibleTurnItemsAtomFamily(key));
      if (!sameApartFromStreamedAssistantText(latest, next)) held = next;
      latest = next;
      return held;
    }).pipe(
      Atom.setIdleTTL(0),
      Atom.withLabel(`environment-thread-timeline-visible-turn-items:${key}`),
    );
  });

  // Holds while either streamed assistant or reasoning text moves; consumers pairing this with
  // assistantMessageTextAtom and reasoningTextAtom skip full timeline re-renders on thinking tokens.
  const streamedTimelineVisibleTurnItemsAtomFamily = Atom.family((key: string) => {
    let held = EMPTY_VISIBLE_TURN_ITEMS;
    let latest = EMPTY_VISIBLE_TURN_ITEMS;
    return Atom.make((get) => {
      const next = get(visibleTurnItemsAtomFamily(key));
      if (!sameApartFromStreamedItemText(latest, next)) held = next;
      latest = next;
      return held;
    }).pipe(
      Atom.setIdleTTL(0),
      Atom.withLabel(`environment-thread-streamed-timeline-visible-turn-items:${key}`),
    );
  });

  // Per-thread incremental text store tied 1:1 to syncAtom mount lifetime so remounting while
  // syncAtom stays live can never split listener registration from the active store.
  type StreamedItemListener = (item: TurnItem | null) => void;
  interface ThreadStreamedItemStore {
    lastSeen: OrchestrationV2ThreadProjection["visibleTurnItems"];
    byId: Map<string, TurnItem>;
    readonly listeners: Map<string, Set<StreamedItemListener>>;
  }
  const streamedItemStoreAtomFamily = Atom.family((thread: string) =>
    Atom.make((get): ThreadStreamedItemStore => {
      const store: ThreadStreamedItemStore = {
        lastSeen: EMPTY_VISIBLE_TURN_ITEMS,
        byId: new Map(),
        listeners: new Map(),
      };
      get.addFinalizer(() => {
        store.listeners.clear();
        store.byId.clear();
      });
      return store;
    }).pipe(
      Atom.setIdleTTL(0),
      Atom.withLabel(`environment-thread-streamed-items-store:${thread}`),
    ),
  );
  const notifyStreamedItemListeners = (
    store: ThreadStreamedItemStore,
    itemId: string,
    item: TurnItem | null,
  ) => {
    const set = store.listeners.get(itemId);
    if (set === undefined) return;
    for (const listener of set) listener(item);
  };
  const streamedItemStoreSyncAtomFamily = Atom.family((thread: string) =>
    Atom.make((get): ThreadStreamedItemStore => {
      const store = get(streamedItemStoreAtomFamily(thread));
      const next = get(visibleTurnItemsAtomFamily(thread));
      if (next === store.lastSeen) return store;
      const replacedIndex = getProjectionArrayReplacementIndex(store.lastSeen, next);
      if (replacedIndex !== undefined) {
        const replaced = next[replacedIndex]!.item;
        const prior = store.byId.get(replaced.id);
        store.lastSeen = next;
        if (prior !== replaced) {
          if (replaced.type === "assistant_message" || replaced.type === "reasoning") {
            store.byId.set(replaced.id, replaced);
            notifyStreamedItemListeners(store, replaced.id, replaced);
          } else if (prior !== undefined) {
            store.byId.delete(replaced.id);
            notifyStreamedItemListeners(store, replaced.id, null);
          }
        }
        return store;
      }
      const nextById = new Map<string, TurnItem>();
      for (const row of next) {
        const item = row.item;
        if (item.type === "assistant_message" || item.type === "reasoning") {
          nextById.set(item.id, item);
        }
      }
      const previousById = store.byId;
      store.lastSeen = next;
      store.byId = nextById;
      for (const [id, item] of nextById) {
        if (previousById.get(id) !== item) {
          notifyStreamedItemListeners(store, id, item);
        }
      }
      for (const id of previousById.keys()) {
        if (!nextById.has(id)) {
          notifyStreamedItemListeners(store, id, null);
        }
      }
      return store;
    }).pipe(Atom.setIdleTTL(0), Atom.withLabel(`environment-thread-streamed-items-sync:${thread}`)),
  );

  const createStreamedTextAtomFamily = (
    labelPrefix: string,
    extract: (item: TurnItem | null) => string | null,
  ) =>
    Atom.family((key: string) => {
      const separator = key.lastIndexOf("\u0000");
      const thread = key.slice(0, separator);
      const itemId = key.slice(separator + 1);
      return Atom.make((get): string | null => {
        const syncAtom = streamedItemStoreSyncAtomFamily(thread);
        get.mount(syncAtom);
        const store = get.once(syncAtom);
        const listener: StreamedItemListener = (item) => get.setSelf(extract(item));
        let set = store.listeners.get(itemId);
        if (set === undefined) {
          set = new Set();
          store.listeners.set(itemId, set);
        }
        set.add(listener);
        get.addFinalizer(() => {
          const current = store.listeners.get(itemId);
          if (current !== undefined) {
            current.delete(listener);
            if (current.size === 0) store.listeners.delete(itemId);
          }
        });
        return extract(store.byId.get(itemId) ?? null);
      }).pipe(Atom.setIdleTTL(0), Atom.withLabel(`${labelPrefix}:${key}`));
    });

  const assistantMessageTextAtomFamily = createStreamedTextAtomFamily(
    "environment-thread-assistant-message-text",
    (item) => (item?.type === "assistant_message" ? item.text : null),
  );
  const reasoningTextAtomFamily = createStreamedTextAtomFamily(
    "environment-thread-reasoning-text",
    (item) => (item?.type === "reasoning" ? item.text : null),
  );
  const streamedItemTextAtomFamily = createStreamedTextAtomFamily(
    "environment-thread-streamed-item-text",
    (item) => (item?.type === "assistant_message" || item?.type === "reasoning" ? item.text : null),
  );

  const providerTurnsAtomFamily = Atom.family((key: string) =>
    Atom.make(
      (get) =>
        Option.getOrNull(get(threadStateValueAtomFamily(key)).data)?.providerTurns ??
        EMPTY_PROVIDER_TURNS,
    ).pipe(Atom.setIdleTTL(0), Atom.withLabel(`environment-thread-provider-turns:${key}`)),
  );

  const queueWorkflowAtomFamily = Atom.family((key: string) => {
    let previous: EnvironmentThreadStructure | null = null;
    let value: ThreadQueueWorkflowState | null = null;
    return Atom.make((get) => {
      const thread = get(quietThreadAtomFamily(key));
      if (thread === null) {
        previous = null;
        value = null;
      } else if (thread !== previous) {
        previous = thread;
        const next = deriveThreadQueueWorkflowState(thread.projection);
        if (value === null || !queueWorkflowStatesEqual(value, next)) value = next;
      }
      return value;
    }).pipe(Atom.setIdleTTL(0), Atom.withLabel(`environment-thread-queue:${key}`));
  });
  const runStopAtomFamily = Atom.family((key: string) => {
    let previous: EnvironmentThreadStructure | null = null;
    let stop: RunStopPresentation | null = null;
    return Atom.make((get) => {
      const thread = get(quietThreadAtomFamily(key));
      if (thread === null) {
        previous = null;
        stop = null;
      } else if (thread !== previous) {
        previous = thread;
        const next = presentRunStop(thread.projection);
        if (
          next?.state !== stop?.state ||
          next?.runId !== stop?.runId ||
          next?.requestedAt !== stop?.requestedAt ||
          next?.background !== stop?.background
        )
          stop = next;
      }
      return stop;
    }).pipe(Atom.setIdleTTL(0), Atom.withLabel(`environment-thread-run-stop:${key}`));
  });
  const queuedCountAtomFamily = Atom.family((key: string) => {
    let previous: EnvironmentThreadStructure | null = null;
    let count = 0;
    return Atom.make((get) => {
      const thread = get(quietThreadAtomFamily(key));
      if (thread === null) {
        previous = null;
        count = 0;
      } else if (thread !== previous) {
        previous = thread;
        count = getUserQueuedThreadRuns(thread.projection).length;
      }
      return count;
    }).pipe(Atom.setIdleTTL(0), Atom.withLabel(`environment-thread-queue-count:${key}`));
  });

  const turnSubagentsAtomFamily = Atom.family((key: string) => {
    let previous: Pick<ThreadStructure, "runs" | "subagents"> | null = null;
    let value: ThreadTurnSubagents | null = null;
    return Atom.make((get) => {
      const projection = get(quietThreadAtomFamily(key))?.projection ?? null;
      if (projection === null) {
        previous = null;
        value = null;
      } else if (
        projection.runs !== previous?.runs ||
        projection.subagents !== previous?.subagents
      ) {
        const { runs, subagents } = projection;
        previous = { runs, subagents };
        value = deriveThreadTurnSubagents(previous);
      }
      return value;
    }).pipe(Atom.setIdleTTL(0), Atom.withLabel(`environment-thread-turn-subagents:${key}`));
  });

  const checkpointSummariesAtomFamily = Atom.family((key: string) => {
    let previous: Pick<ThreadStructure, "checkpoints" | "checkpointScopes" | "messages"> | null =
      null;
    let value = EMPTY_CHECKPOINT_SUMMARIES;
    return Atom.make((get) => {
      const projection = get(quietThreadAtomFamily(key))?.projection ?? null;
      if (projection === null) {
        previous = null;
        value = EMPTY_CHECKPOINT_SUMMARIES;
      } else if (
        projection.checkpoints !== previous?.checkpoints ||
        projection.checkpointScopes !== previous?.checkpointScopes ||
        projection.messages !== previous?.messages
      ) {
        const { checkpoints, checkpointScopes, messages } = projection;
        const next = deriveThreadCheckpointSummaries({ checkpoints, checkpointScopes, messages });
        // The same checkpoints give the same summaries; messages only pick each assistant message.
        if (
          checkpoints !== previous?.checkpoints ||
          checkpointScopes !== previous?.checkpointScopes ||
          next.some(
            (summary, index) => summary.assistantMessageId !== value[index]?.assistantMessageId,
          )
        )
          value = next;
        previous = { checkpoints, checkpointScopes, messages };
      }
      return value;
    }).pipe(Atom.setIdleTTL(0), Atom.withLabel(`environment-thread-checkpoint-summaries:${key}`));
  });

  const lastVisitedAtAtomFamily = Atom.family((key: string) =>
    Atom.make(
      (get) =>
        Option.getOrNull(get(threadStateValueAtomFamily(key)).data)?.thread.lastVisitedAt ?? null,
    ).pipe(Atom.setIdleTTL(0), Atom.withLabel(`environment-thread-last-visited:${key}`)),
  );
  const updatedAtAtomFamily = Atom.family((key: string) =>
    Atom.make(
      (get) => Option.getOrNull(get(threadStateValueAtomFamily(key)).data)?.updatedAt ?? null,
    ).pipe(Atom.setIdleTTL(0), Atom.withLabel(`environment-thread-updated-at:${key}`)),
  );
  const worktreePathAtomFamily = Atom.family((key: string) =>
    Atom.make(
      (get) => get(quietThreadAtomFamily(key))?.projection.thread.worktreePath ?? null,
    ).pipe(Atom.setIdleTTL(0), Atom.withLabel(`environment-thread-worktree:${key}`)),
  );
  const pendingRequestsAtomFamily = Atom.family((key: string) => {
    let previousThread: EnvironmentThreadStructure | null = null;
    let previous: Pick<ThreadStructure, "runtimeRequests" | "turnItems"> | null = null;
    let value: PendingThreadRequests | null = null;
    return Atom.make((get) => {
      const thread = get(quietThreadAtomFamily(key));
      if (thread === null) {
        previousThread = null;
        previous = null;
        value = null;
        return value;
      }
      if (thread === previousThread) return value;
      previousThread = thread;
      const projection = thread.projection;
      const runtimeRequests = projection.runtimeRequests.filter(
        (request) => request.status === "pending",
      );
      const ids = new Set(runtimeRequests.map((request) => request.id));
      const turnItems =
        ids.size === 0
          ? []
          : projection.turnItems.filter(
              (item) =>
                (item.type === "approval_request" || item.type === "user_input_request") &&
                ids.has(item.requestId),
            );
      if (
        previous === null ||
        !arrayElementsEqual(previous.runtimeRequests, runtimeRequests) ||
        !arrayElementsEqual(previous.turnItems, turnItems)
      ) {
        previous = { runtimeRequests, turnItems };
        value = derivePendingThreadRequests(previous);
      }
      return value;
    }).pipe(Atom.setIdleTTL(0), Atom.withLabel(`environment-thread-pending-requests:${key}`));
  });

  const statusAtomFamily = Atom.family((key: string) =>
    Atom.make((get) => get(threadStateValueAtomFamily(key)).status).pipe(
      Atom.setIdleTTL(0),
      Atom.withLabel(`environment-thread-status:${key}`),
    ),
  );
  const sequenceAtomFamily = Atom.family((key: string) =>
    Atom.make((get) => get(threadStateValueAtomFamily(key)).sequence).pipe(
      Atom.setIdleTTL(0),
      Atom.withLabel(`environment-thread-sequence:${key}`),
    ),
  );
  const errorAtomFamily = Atom.family((key: string) =>
    Atom.make((get) => Option.getOrNull(get(threadStateValueAtomFamily(key)).error)).pipe(
      Atom.setIdleTTL(0),
      Atom.withLabel(`environment-thread-error:${key}`),
    ),
  );
  const historyAtomFamily = Atom.family((key: string) =>
    Atom.make((get) => get(threadStateValueAtomFamily(key)).history).pipe(
      Atom.setIdleTTL(0),
      Atom.withLabel(`environment-thread-history:${key}`),
    ),
  );

  const workspaceMutationIdAtomFamily = Atom.family((key: string) =>
    Atom.make((get) =>
      deriveWorkspaceMutationId(
        get(quietVisibleTurnItemsAtomFamily(key)),
        get(checkpointSummariesAtomFamily(key)).at(-1)?.completedAt ?? null,
      ),
    ).pipe(Atom.setIdleTTL(0), Atom.withLabel(`environment-thread-workspace-mutation-id:${key}`)),
  );

  return {
    worktreePathAtom: (ref: ScopedThreadRef) => worktreePathAtomFamily(threadKey(ref)),
    workspaceMutationIdAtom: (ref: ScopedThreadRef) =>
      workspaceMutationIdAtomFamily(threadKey(ref)),
    updatedAtAtom: (ref: ScopedThreadRef) => updatedAtAtomFamily(threadKey(ref)),
    lastVisitedAtAtom: (ref: ScopedThreadRef) => lastVisitedAtAtomFamily(threadKey(ref)),
    pendingRequestsAtom: (ref: ScopedThreadRef) => pendingRequestsAtomFamily(threadKey(ref)),
    queueWorkflowAtom: (ref: ScopedThreadRef) => queueWorkflowAtomFamily(threadKey(ref)),
    queuedCountAtom: (ref: ScopedThreadRef) => queuedCountAtomFamily(threadKey(ref)),
    runStopAtom: (ref: ScopedThreadRef) => runStopAtomFamily(threadKey(ref)),
    turnSubagentsAtom: (ref: ScopedThreadRef) => turnSubagentsAtomFamily(threadKey(ref)),
    checkpointSummariesAtom: (ref: ScopedThreadRef) =>
      checkpointSummariesAtomFamily(threadKey(ref)),
    stateAtom: (ref: ScopedThreadRef) => threadStateValueAtomFamily(threadKey(ref)),
    threadAtom: (ref: ScopedThreadRef) => threadAtomFamily(threadKey(ref)),
    quietThreadAtom: (ref: ScopedThreadRef) => quietThreadAtomFamily(threadKey(ref)),
    visibleTurnItemsAtom: (ref: ScopedThreadRef) => visibleTurnItemsAtomFamily(threadKey(ref)),
    quietVisibleTurnItemsAtom: (ref: ScopedThreadRef) =>
      quietVisibleTurnItemsAtomFamily(threadKey(ref)),
    timelineVisibleTurnItemsAtom: (ref: ScopedThreadRef) =>
      timelineVisibleTurnItemsAtomFamily(threadKey(ref)),
    streamedTimelineVisibleTurnItemsAtom: (ref: ScopedThreadRef) =>
      streamedTimelineVisibleTurnItemsAtomFamily(threadKey(ref)),
    assistantMessageTextAtom: (ref: ScopedThreadRef, itemId: string) =>
      assistantMessageTextAtomFamily(`${threadKey(ref)}\u0000${itemId}`),
    reasoningTextAtom: (ref: ScopedThreadRef, itemId: string) =>
      reasoningTextAtomFamily(`${threadKey(ref)}\u0000${itemId}`),
    streamedItemTextAtom: (ref: ScopedThreadRef, itemId: string) =>
      streamedItemTextAtomFamily(`${threadKey(ref)}\u0000${itemId}`),
    providerTurnsAtom: (ref: ScopedThreadRef) => providerTurnsAtomFamily(threadKey(ref)),
    statusAtom: (ref: ScopedThreadRef) => statusAtomFamily(threadKey(ref)),
    sequenceAtom: (ref: ScopedThreadRef) => sequenceAtomFamily(threadKey(ref)),
    errorAtom: (ref: ScopedThreadRef) => errorAtomFamily(threadKey(ref)),
    historyAtom: (ref: ScopedThreadRef) => historyAtomFamily(threadKey(ref)),
  };
}
