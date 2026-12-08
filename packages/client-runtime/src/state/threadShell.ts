import { mFallback, msg, select, part } from "gt-i18n";
import type { M } from "gt-i18n";
import type {
  EnvironmentId,
  OrchestrationV2ShellSnapshot,
  ProjectId,
  ScopedProjectRef,
  ScopedThreadRef,
  ThreadId,
} from "@t3tools/contracts";
import {
  isListedThreadLineage,
  isProviderNativeSubagentThread,
  type OrchestrationV2ThreadShell,
} from "@t3tools/contracts";
import { backgroundWorkNeedsUserAction } from "@t3tools/shared/orchestrationV2PendingBackgroundWork";
import { Atom } from "effect/reactivity";
import { sameData, sameDataExceptKeys } from "./sameData.ts";
import { getShellThreadsReplacementIndices } from "./shellReducer.ts";

import type { EnvironmentThreadShell, PendingSubagentRequest } from "./models.ts";
import { delegatedChildIsWorking, presentThreadShell, threadRuntimeIsActive } from "./models.ts";
import { hiddenThreadKeys, NO_HIDDEN_THREADS } from "./threadTagFilter.ts";
import { type EnvironmentCatalogState, enabledEnvironmentIds } from "./connections.ts";
import type { EnvironmentConnectionPhase } from "../connection/presentation.ts";
import {
  arrayElementsEqual,
  parseProjectRefCollectionKey,
  parseThreadKey,
  projectRefCollectionKey,
  threadKey,
  threadRefsEqual,
} from "./entities.ts";

const EMPTY_THREADS: ReadonlyArray<OrchestrationV2ThreadShell> = Object.freeze([]);
const EMPTY_SCOPED_THREAD_REFS: ReadonlyArray<ScopedThreadRef> = Object.freeze([]);
const EMPTY_THREAD_INDEX: ReadonlyMap<ThreadId, OrchestrationV2ThreadShell> = new Map();
const EMPTY_SUBAGENT_REQUESTS: ReadonlyMap<ThreadId, never> = new Map<ThreadId, never>();
const EMPTY_DELEGATED_SUBAGENT_REQUESTS: ReadonlyMap<
  EnvironmentId,
  ReadonlyMap<ThreadId, never>
> = new Map();
const EMPTY_SIDE_CHATS_BY_PARENT: ReadonlyMap<
  ThreadId,
  ReadonlyArray<OrchestrationV2ThreadShell>
> = new Map();
const EMPTY_CHILD_THREAD_INPUTS_BY_PARENT: ReadonlyMap<
  string,
  ReadonlyArray<EnvironmentThreadShell>
> = new Map();
const EMPTY_THREAD_SHELLS: ReadonlyArray<EnvironmentThreadShell> = Object.freeze([]);
const EMPTY_THREAD_REFS_BY_PROJECT: ReadonlyMap<
  ProjectId,
  ReadonlyArray<ScopedThreadRef>
> = new Map();

// An async question outlives the subagent's run, but once that run ends the
// parent is no longer waiting on the answer, so it stops counting as input.
// The activity run stays set when a follow-up is queued behind a blocked run;
// older servers omit it, so fall back to the latest run's status.
const isChildRunLive = (thread: Pick<OrchestrationV2ThreadShell, "activityRunStatus" | "status">) =>
  thread.activityRunStatus !== undefined
    ? thread.activityRunStatus !== null
    : thread.status === "preparing" ||
      thread.status === "starting" ||
      thread.status === "running" ||
      thread.status === "waiting";

/**
 * Whether a thread shows under its parent rather than in thread lists: a
 * subagent, a side chat, or a task a linked environment delegated here whose parent the
 * client lists (`delegatedUnderParent`, by thread key). A task whose parent
 * the client cannot list stays in the lists, so its work is never out of reach.
 */
export function isShownUnderParent(
  ref: ScopedThreadRef,
  lineage: OrchestrationV2ThreadShell["lineage"],
  delegatedUnderParent: ReadonlySet<string>,
): boolean {
  return (
    !isListedThreadLineage(lineage) ||
    (delegatedUnderParent.size > 0 && delegatedUnderParent.has(threadKey(ref)))
  );
}

/**
 * Keys of the copies that moved threads left behind, where this client also lists the thread
 * they continue as. The two are one conversation, so lists show only where it continues. A copy
 * whose continuation the client cannot list stays, and opening it follows the move.
 */
export function movedThreadCopyKeys(
  threads: Iterable<
    Pick<EnvironmentThreadShell, "environmentId" | "id"> & {
      readonly handoff?: EnvironmentThreadShell["handoff"];
    }
  >,
): ReadonlySet<string> {
  const departed: Array<{ readonly key: string; readonly continuesAs: string }> = [];
  const listed = new Set<string>();
  for (const thread of threads) {
    const key = threadKey({ environmentId: thread.environmentId, threadId: thread.id });
    listed.add(key);
    if (thread.handoff?.state === "departed") {
      departed.push({
        key,
        continuesAs: threadKey({
          environmentId: thread.handoff.environmentId,
          threadId: thread.handoff.threadId,
        }),
      });
    }
  }
  return new Set(departed.flatMap((copy) => (listed.has(copy.continuesAs) ? [copy.key] : [])));
}

// Subagents, side chats and tasks delegated from a listed parent have no list row,
// so an open one is represented by its nearest listed ancestor. A broken chain
// (missing or archived parent, cycle) resolves to the thread itself, which then matches no row.
export function resolveListedAncestorThreadRef(
  ref: ScopedThreadRef,
  threads: readonly Pick<
    EnvironmentThreadShell,
    "id" | "environmentId" | "lineage" | "delegatedFrom" | "archivedAt"
  >[],
): ScopedThreadRef {
  const findThread = (target: ScopedThreadRef) =>
    threads.find(
      (thread) => thread.id === target.threadId && thread.environmentId === target.environmentId,
    );
  const visited = new Set<string>();
  let current = ref;
  let thread = findThread(current);
  while (thread !== undefined) {
    let parent: ScopedThreadRef;
    if (!isListedThreadLineage(thread.lineage)) {
      if (thread.lineage.parentThreadId === null) return ref;
      parent = { environmentId: thread.environmentId, threadId: thread.lineage.parentThreadId };
    } else if (thread.delegatedFrom != null) {
      parent = {
        environmentId: thread.delegatedFrom.environmentId,
        threadId: thread.delegatedFrom.threadId,
      };
      // Mirrors delegatedUnderParent: a task whose parent is not listed keeps its own row.
      if (findThread(parent)?.archivedAt !== null) return current;
    } else {
      return current;
    }
    if (visited.has(threadKey(current))) return ref;
    visited.add(threadKey(current));
    current = parent;
    thread = findThread(current);
  }
  return ref;
}

const requestOf = (thread: OrchestrationV2ThreadShell): PendingSubagentRequest | null => {
  const kind = thread.pendingRuntimeRequest?.kind;
  if (kind === undefined || kind === "auth_refresh") return null;
  return kind === "user_input" ? "user_input" : "approval";
};

// A wait only the user can end has no card and outlives the child's run; its end wakes the child.
const waitsOnUser = (thread: OrchestrationV2ThreadShell) =>
  backgroundWorkNeedsUserAction(thread.pendingBackgroundTasks ?? []);

/** Provider-native
    subagents ask on their parent, so they are skipped. */
function subagentRequest(thread: OrchestrationV2ThreadShell): PendingSubagentRequest | null {
  if (
    (thread.lineage.relationshipToParent !== "subagent" && thread.delegatedFrom === undefined) ||
    isProviderNativeSubagentThread(thread)
  ) {
    return null;
  }
  return (
    (isChildRunLive(thread) ? requestOf(thread) : null) ??
    (waitsOnUser(thread) ? "user_input" : null)
  );
}

/** A user-only card or wait keeps its mark through roll-ups; clients see it as user_input. */
type RolledUpRequest = PendingSubagentRequest | "user_only_input";

const rolledUpRequest = (
  thread: OrchestrationV2ThreadShell,
  request: PendingSubagentRequest | null,
): RolledUpRequest | null =>
  request === "user_input" &&
  (thread.pendingRuntimeRequest?.userOnly === true || waitsOnUser(thread))
    ? "user_only_input"
    : request;

/** A side chat asks its user directly, so questions roll up to the parent as well as approvals. */
function sideChatRequest(thread: OrchestrationV2ThreadShell): PendingSubagentRequest | null {
  if (thread.lineage.sideChat !== true) return null;
  return requestOf(thread) ?? (waitsOnUser(thread) ? "user_input" : null);
}

const asksParent = (thread: OrchestrationV2ThreadShell) =>
  subagentRequest(thread) !== null || sideChatRequest(thread) !== null;

/**
 * The threads to flag for a subagent's live approval, up its
 * subagent chain and through a side chat to its parent. `delegated` are tasks this
 * environment's threads delegated to linked environments, with what each one, or its
 * own subagents, asks.
 */
export function pendingSubagentRequestsByThread(
  threads: ReadonlyArray<OrchestrationV2ThreadShell>,
  delegated: ReadonlyArray<{
    readonly parentThreadId: ThreadId;
    readonly request: RolledUpRequest;
  }> = [],
): ReadonlyMap<ThreadId, RolledUpRequest> {
  const requests = new Map<ThreadId, RolledUpRequest>();
  let byId: ReadonlyMap<ThreadId, OrchestrationV2ThreadShell> | undefined;
  const flag = (firstParentId: ThreadId | null, request: RolledUpRequest, seen: Set<ThreadId>) => {
    // The coordinator answers child questions; approvals and user-only cards need the user.
    if (request === "user_input") return;
    byId ??= new Map(threads.map((thread) => [thread.id, thread] as const));
    let parentId = firstParentId;
    while (parentId !== null && !seen.has(parentId)) {
      seen.add(parentId);
      if (requests.get(parentId) !== "approval") requests.set(parentId, request);
      const parent = byId.get(parentId);
      parentId =
        parent?.lineage.relationshipToParent === "subagent" || parent?.lineage.sideChat === true
          ? parent.lineage.parentThreadId
          : null;
    }
  };
  for (const child of threads) {
    const parentId = child.lineage.parentThreadId;
    if (child.lineage.sideChat === true) {
      const request = sideChatRequest(child);
      if (parentId !== null && request !== null && requests.get(parentId) !== "approval") {
        requests.set(parentId, request);
      }
      continue;
    }
    if (child.lineage.relationshipToParent !== "subagent") continue;
    const request = rolledUpRequest(child, subagentRequest(child));
    if (request !== null) flag(parentId, request, new Set([child.id]));
  }
  for (const task of delegated) flag(task.parentThreadId, task.request, new Set());
  return requests.size === 0 ? EMPTY_SUBAGENT_REQUESTS : requests;
}

const sameRequests = (
  left: ReadonlyMap<ThreadId, RolledUpRequest>,
  right: ReadonlyMap<ThreadId, RolledUpRequest>,
) =>
  left.size === right.size &&
  [...right].every(([threadId, request]) => left.get(threadId) === request);

export function childThreadInputsTitle(
  children: ReadonlyArray<Pick<EnvironmentThreadShell, "hasPendingApprovals" | "lineage">>,
  resolve: M = mFallback,
): string {
  const approvals = children.filter((child) => child.hasPendingApprovals).length;
  const need = approvals === 0 ? "input" : approvals === children.length ? "approval" : "you";
  const sideChats = children.filter((child) => child.lineage.sideChat === true).length;
  const kind = sideChats === children.length ? "sideChat" : sideChats === 0 ? "subagent" : "thread";
  const count = children.length;
  if (count === 1) {
    return resolve(
      msg`${select(
        { kind },
        {
          sideChat: part`${select(
            { need },
            {
              input: "Side chat needs input",
              approval: "Side chat needs approval",
              other: "Side chat needs you",
            },
          )}`,
          other: part`${select(
            { need },
            {
              input: "Subagent needs input",
              approval: "Subagent needs approval",
              other: "Subagent needs you",
            },
          )}`,
        },
      )}`,
    );
  }
  return resolve(
    msg`${select(
      { kind },
      {
        sideChat: part`${select(
          { need },
          {
            input: part`${{ count: String(count) }} side chats need input`,
            approval: part`${{ count: String(count) }} side chats need approval`,
            other: part`${{ count: String(count) }} side chats need you`,
          },
        )}`,
        subagent: part`${select(
          { need },
          {
            input: part`${{ count: String(count) }} subagents need input`,
            approval: part`${{ count: String(count) }} subagents need approval`,
            other: part`${{ count: String(count) }} subagents need you`,
          },
        )}`,
        other: part`${select(
          { need },
          {
            input: part`${{ count: String(count) }} threads need input`,
            approval: part`${{ count: String(count) }} threads need approval`,
            other: part`${{ count: String(count) }} threads need you`,
          },
        )}`,
      },
    )}`,
  );
}

// Quiet shells hold through recorded opens (which only rank search, read from live
// shells) and, while a run streams, through timestamps, item counts and latest message.
// Only the zero crossing of the counts says whether a running thread has started. Once
// the run stops every other field counts again, so snooze wakes and failure times update.
const IDLE_IGNORED_QUIET_SHELL_KEYS: ReadonlySet<string> = new Set(["opens"]);
const STREAMING_IGNORED_QUIET_SHELL_KEYS: ReadonlySet<string> = new Set([
  "opens",
  "updatedAt",
  "itemCount",
  "visibleItemCount",
  "latestVisibleMessage",
]);

function sameQuietThreadShell(
  previous: EnvironmentThreadShell,
  next: EnvironmentThreadShell,
): boolean {
  return (
    previous.environmentId === next.environmentId &&
    previous.connectionPhase === next.connectionPhase &&
    previous.pendingSubagentRequest === next.pendingSubagentRequest &&
    previous.remoteWorking === next.remoteWorking &&
    sameQuietThread(previous.source, next.source, threadRuntimeIsActive(next.runtime))
  );
}

/** The server's side of `sameQuietThreadShell`. `running`: the run of `after` is active. */
export function sameQuietThread(
  before: OrchestrationV2ThreadShell,
  after: OrchestrationV2ThreadShell,
  running: boolean,
): boolean {
  if (!running) {
    return sameDataExceptKeys(before, after, IDLE_IGNORED_QUIET_SHELL_KEYS);
  }
  return (
    before.itemCount > 0 === after.itemCount > 0 &&
    before.visibleItemCount > 0 === after.visibleItemCount > 0 &&
    sameDataExceptKeys(before, after, STREAMING_IGNORED_QUIET_SHELL_KEYS)
  );
}

// Whether two shells for the same thread differ only in non-structural streaming fields,
// allowing global list/graph atoms to skip O(T) rebuilds on steady-state streaming ticks.
function sameThreadShellStructure(
  before: OrchestrationV2ThreadShell,
  after: OrchestrationV2ThreadShell,
): boolean {
  if (before === after) return true;
  if (
    before.id !== after.id ||
    before.projectId !== after.projectId ||
    before.archivedAt !== after.archivedAt ||
    before.lineage.parentThreadId !== after.lineage.parentThreadId ||
    before.lineage.sideChat !== after.lineage.sideChat ||
    before.lineage.relationshipToParent !== after.lineage.relationshipToParent ||
    subagentRequest(before) !== subagentRequest(after) ||
    sideChatRequest(before) !== sideChatRequest(after) ||
    rolledUpRequest(before, subagentRequest(before)) !==
      rolledUpRequest(after, subagentRequest(after)) ||
    asksParent(before) !== asksParent(after) ||
    delegatedChildIsWorking(before) !== delegatedChildIsWorking(after) ||
    isChildRunLive(before) !== isChildRunLive(after) ||
    !sameData(before.pendingRuntimeRequest, after.pendingRuntimeRequest) ||
    !sameData(before.delegatedFrom, after.delegatedFrom) ||
    !sameData(before.tags, after.tags)
  ) {
    return false;
  }
  if ((after.lineage.sideChat === true || asksParent(after)) && before.title !== after.title) {
    return false;
  }
  return true;
}

export function createEnvironmentThreadShellAtoms(input: {
  readonly catalogValueAtom: Atom.Atom<EnvironmentCatalogState>;
  readonly connectionPhaseAtom: (
    environmentId: EnvironmentId,
  ) => Atom.Atom<EnvironmentConnectionPhase | undefined>;
  readonly snapshotAtom: (
    environmentId: EnvironmentId,
  ) => Atom.Atom<OrchestrationV2ShellSnapshot | null>;
  /** Tags whose threads display lists leave out; null while the filter is off. */
  readonly hiddenThreadTagsAtom: (
    environmentId: EnvironmentId,
  ) => Atom.Atom<ReadonlyArray<string> | null>;
  /** The environment's Thread groups setting. While off, its threads read as having no group. */
  readonly threadGroupsEnabledAtom: (environmentId: EnvironmentId) => Atom.Atom<boolean>;
}) {
  // Point reads and aggregate lists share values without keeping an atom alive
  // for every listed thread. Replaced source objects can be collected.
  const scopedThreads = new WeakMap<
    OrchestrationV2ThreadShell,
    Map<string, EnvironmentThreadShell>
  >();
  const scopedThread = (
    environmentId: EnvironmentId,
    thread: OrchestrationV2ThreadShell,
    subagentRequests: ReadonlyMap<ThreadId, PendingSubagentRequest>,
    connectionPhase: EnvironmentConnectionPhase | undefined,
    remoteWork?: ReadonlySet<string>,
  ) => {
    let byEnvironment = scopedThreads.get(thread);
    if (byEnvironment === undefined) {
      byEnvironment = new Map();
      scopedThreads.set(thread, byEnvironment);
    }
    const request = subagentRequests.get(thread.id) ?? null;
    const remote = remoteWork?.has(threadKey({ environmentId, threadId: thread.id })) === true;
    const key = `${environmentId}:${request ?? ""}:${connectionPhase ?? ""}:${remote}`;
    let value = byEnvironment.get(key);
    if (value === undefined) {
      const shell = presentThreadShell(environmentId, thread, request);
      // Its own run, background wait or failure outranks work it delegated elsewhere.
      const ownState =
        threadRuntimeIsActive(shell.runtime) ||
        shell.runtime?.status === "idle" ||
        shell.runtime?.status === "failed";
      value = { ...shell, connectionPhase, remoteWorking: remote && !ownState };
      byEnvironment.set(key, value);
    }
    return value;
  };

  // One copy for each thread, so rows keep their identity between snapshots.
  const ungrouped = new WeakMap<OrchestrationV2ThreadShell, OrchestrationV2ThreadShell>();
  const environmentThreadsAtom = Atom.family((environmentId: EnvironmentId) =>
    Atom.make((get): ReadonlyArray<OrchestrationV2ThreadShell> => {
      const threads = get(input.snapshotAtom(environmentId))?.threads ?? EMPTY_THREADS;
      if (get(input.threadGroupsEnabledAtom(environmentId))) return threads;
      if (!threads.some((thread) => thread.group)) return threads;
      return threads.map((thread) => {
        if (!thread.group) return thread;
        let copy = ungrouped.get(thread);
        if (!copy) ungrouped.set(thread, (copy = { ...thread, group: null }));
        return copy;
      });
    }).pipe(Atom.withLabel(`environment-threads:${environmentId}`)),
  );

  // Keeps the previous array identity whenever an update only touches non-structural
  // streaming fields on existing threads, preventing O(T) global graph rebuilds.
  const environmentThreadStructureAtom = Atom.family((environmentId: EnvironmentId) => {
    let previous: ReadonlyArray<OrchestrationV2ThreadShell> = EMPTY_THREADS;
    let lastSeen: ReadonlyArray<OrchestrationV2ThreadShell> = EMPTY_THREADS;
    return Atom.make((get): ReadonlyArray<OrchestrationV2ThreadShell> => {
      const next = get(environmentThreadsAtom(environmentId));
      if (next === lastSeen) return previous;
      const replacedIndices = getShellThreadsReplacementIndices(lastSeen, next);
      if (replacedIndices !== undefined) {
        let structureUnchanged = true;
        for (const index of replacedIndices) {
          const before = lastSeen[index];
          const after = next[index];
          if (
            before === undefined ||
            after === undefined ||
            !sameThreadShellStructure(before, after)
          ) {
            structureUnchanged = false;
            break;
          }
        }
        lastSeen = next;
        if (structureUnchanged) return previous;
        previous = next;
        return previous;
      }
      if (
        previous.length === next.length &&
        previous.every((thread, index) => sameThreadShellStructure(thread, next[index]!))
      ) {
        lastSeen = next;
        return previous;
      }
      lastSeen = next;
      previous = next;
      return previous;
    }).pipe(Atom.withLabel(`environment-thread-structure:${environmentId}`));
  });

  const environmentStructureIndexAtom = Atom.family((environmentId: EnvironmentId) =>
    Atom.make((get): ReadonlyMap<ThreadId, OrchestrationV2ThreadShell> => {
      const threads = get(environmentThreadStructureAtom(environmentId));
      if (threads.length === 0) return EMPTY_THREAD_INDEX;
      return new Map(threads.map((thread) => [thread.id, thread] as const));
    }).pipe(Atom.withLabel(`environment-thread-structure-index:${environmentId}`)),
  );

  // Per-environment incremental thread store tied 1:1 to mount lifetime so removed environments
  // clean up automatically and multi-thread swarm batches notify only changed threads in O(K).
  type ThreadListener = (thread: OrchestrationV2ThreadShell | null) => void;
  interface EnvironmentThreadStore {
    lastSeen: ReadonlyArray<OrchestrationV2ThreadShell>;
    byId: Map<ThreadId, OrchestrationV2ThreadShell>;
    readonly listeners: Map<ThreadId, Set<ThreadListener>>;
  }
  const environmentThreadStoreAtom = Atom.family((environmentId: EnvironmentId) =>
    Atom.make((get): EnvironmentThreadStore => {
      const store: EnvironmentThreadStore = {
        lastSeen: EMPTY_THREADS,
        byId: new Map(),
        listeners: new Map(),
      };
      get.addFinalizer(() => {
        store.listeners.clear();
        store.byId.clear();
      });
      return store;
    }).pipe(Atom.setIdleTTL(0), Atom.withLabel(`environment-thread-store:${environmentId}`)),
  );
  const notifyThreadListeners = (
    store: EnvironmentThreadStore,
    threadId: ThreadId,
    thread: OrchestrationV2ThreadShell | null,
  ) => {
    const set = store.listeners.get(threadId);
    if (set === undefined) return;
    for (const listener of set) listener(thread);
  };
  const environmentThreadStoreSyncAtom = Atom.family((environmentId: EnvironmentId) =>
    Atom.make((get): EnvironmentThreadStore => {
      const store = get(environmentThreadStoreAtom(environmentId));
      const next = get(environmentThreadsAtom(environmentId));
      if (next === store.lastSeen) return store;
      const replacedIndices = getShellThreadsReplacementIndices(store.lastSeen, next);
      if (replacedIndices !== undefined) {
        store.lastSeen = next;
        for (const index of replacedIndices) {
          const updated = next[index]!;
          const prior = store.byId.get(updated.id);
          if (prior !== updated) {
            store.byId.set(updated.id, updated);
            notifyThreadListeners(store, updated.id, updated);
          }
        }
        return store;
      }
      const nextById = new Map<ThreadId, OrchestrationV2ThreadShell>();
      for (const thread of next) nextById.set(thread.id, thread);
      const previousById = store.byId;
      store.lastSeen = next;
      store.byId = nextById;
      for (const [threadId, thread] of nextById) {
        if (previousById.get(threadId) !== thread) {
          notifyThreadListeners(store, threadId, thread);
        }
      }
      for (const threadId of previousById.keys()) {
        if (!nextById.has(threadId)) {
          notifyThreadListeners(store, threadId, null);
        }
      }
      return store;
    }).pipe(Atom.setIdleTTL(0), Atom.withLabel(`environment-thread-store-sync:${environmentId}`)),
  );

  const threadSourceAtomFamily = Atom.family((key: string) => {
    const ref = parseThreadKey(key);
    return Atom.make((get): OrchestrationV2ThreadShell | null => {
      const syncAtom = environmentThreadStoreSyncAtom(ref.environmentId);
      get.mount(syncAtom);
      const store = get.once(syncAtom);
      const listener: ThreadListener = (next) => get.setSelf(next);
      let set = store.listeners.get(ref.threadId);
      if (set === undefined) {
        set = new Set();
        store.listeners.set(ref.threadId, set);
      }
      set.add(listener);
      get.addFinalizer(() => {
        const current = store.listeners.get(ref.threadId);
        if (current === undefined) return;
        current.delete(listener);
        if (current.size === 0) store.listeners.delete(ref.threadId);
      });
      return store.byId.get(ref.threadId) ?? null;
    }).pipe(Atom.withLabel(`environment-thread-source:${key}`));
  });

  // Parents with a task at work on another connected environment.
  let previousRemoteWork: ReadonlySet<string> = new Set();
  const remoteWorkAtom = Atom.make((get) => {
    const next = new Set<string>();
    for (const environmentId of enabledEnvironmentIds(get(input.catalogValueAtom))) {
      if (get(input.connectionPhaseAtom(environmentId)) !== "connected") continue;
      for (const thread of get(environmentThreadStructureAtom(environmentId))) {
        const parent = thread.delegatedFrom;
        if (
          parent &&
          parent.environmentId !== environmentId &&
          thread.archivedAt === null &&
          delegatedChildIsWorking(thread)
        ) {
          next.add(threadKey(parent));
        }
      }
    }
    if (
      next.size === previousRemoteWork.size &&
      [...next].every((key) => previousRemoteWork.has(key))
    ) {
      return previousRemoteWork;
    }
    previousRemoteWork = next;
    return next;
  }).pipe(Atom.withLabel("environment-remote-work"));

  const environmentThreadIndexAtom = Atom.family((environmentId: EnvironmentId) =>
    Atom.make((get): ReadonlyMap<ThreadId, OrchestrationV2ThreadShell> => {
      const threads = get(environmentThreadsAtom(environmentId));
      if (threads.length === 0) {
        return EMPTY_THREAD_INDEX;
      }
      return new Map(threads.map((thread) => [thread.id, thread] as const));
    }).pipe(Atom.withLabel(`environment-thread-index:${environmentId}`)),
  );

  // Side chats by parent, built once per change for every parent's row. Without side chats
  // it stays the same empty map, so those rows do no work.
  const environmentSideChatsByParentAtom = Atom.family((environmentId: EnvironmentId) => {
    let previous: ReadonlyMap<
      ThreadId,
      ReadonlyArray<OrchestrationV2ThreadShell>
    > = EMPTY_SIDE_CHATS_BY_PARENT;
    return Atom.make((get) => {
      let byParent: Map<ThreadId, OrchestrationV2ThreadShell[]> | undefined;
      for (const thread of get(environmentThreadStructureAtom(environmentId))) {
        const parentId = thread.lineage.parentThreadId;
        if (thread.lineage.sideChat !== true || parentId === null) continue;
        byParent ??= new Map();
        const siblings = byParent.get(parentId);
        if (siblings) siblings.push(thread);
        else byParent.set(parentId, [thread]);
      }
      if (byParent === undefined) {
        previous = EMPTY_SIDE_CHATS_BY_PARENT;
        return previous;
      }
      let allEqual = byParent.size === previous.size;
      const next = new Map<ThreadId, ReadonlyArray<OrchestrationV2ThreadShell>>();
      for (const [parentId, siblings] of byParent) {
        const prevSiblings = previous.get(parentId);
        if (prevSiblings !== undefined && arrayElementsEqual(prevSiblings, siblings)) {
          next.set(parentId, prevSiblings);
        } else {
          next.set(parentId, siblings);
          allEqual = false;
        }
      }
      if (allEqual) return previous;
      previous = next;
      return previous;
    }).pipe(Atom.withLabel(`environment-side-chats-by-parent:${environmentId}`));
  });

  // What an environment's own subagents ask. Kept apart from the tasks other
  // environments run for it, so two environments delegating to each other
  // never read each other's totals.
  const localSubagentRequestsAtom = Atom.family((environmentId: EnvironmentId) => {
    let previous: ReadonlyMap<ThreadId, RolledUpRequest> = EMPTY_SUBAGENT_REQUESTS;
    return Atom.make((get) => {
      const next = pendingSubagentRequestsByThread(
        get(environmentThreadStructureAtom(environmentId)),
      );
      if (sameRequests(previous, next)) return previous;
      previous = next;
      return next;
    }).pipe(Atom.withLabel(`environment-local-subagent-requests:${environmentId}`));
  });

  // Flags for environments whose threads delegated tasks, counting what each task
  // or anything it delegated on asks. Each pass settles one more hop of a chain;
  // flags only grow, so environments delegating to each other settle too.
  let previousDelegatedSubagentRequests: ReadonlyMap<
    EnvironmentId,
    ReadonlyMap<ThreadId, RolledUpRequest>
  > = EMPTY_DELEGATED_SUBAGENT_REQUESTS;
  const delegatedSubagentRequestsAtom = Atom.make((get) => {
    const tasksByDelegator = new Map<
      EnvironmentId,
      Array<{
        readonly runsIn: EnvironmentId;
        readonly thread: OrchestrationV2ThreadShell;
        readonly parentThreadId: ThreadId;
      }>
    >();
    for (const runsIn of enabledEnvironmentIds(get(input.catalogValueAtom))) {
      for (const thread of get(environmentThreadStructureAtom(runsIn))) {
        const from = thread.delegatedFrom;
        if (from === undefined || from.environmentId === runsIn) continue;
        const task = { runsIn, thread, parentThreadId: from.threadId };
        const tasks = tasksByDelegator.get(from.environmentId);
        if (tasks === undefined) tasksByDelegator.set(from.environmentId, [task]);
        else tasks.push(task);
      }
    }
    if (tasksByDelegator.size === 0) {
      previousDelegatedSubagentRequests = EMPTY_DELEGATED_SUBAGENT_REQUESTS;
      return EMPTY_DELEGATED_SUBAGENT_REQUESTS;
    }
    let flags = new Map<EnvironmentId, ReadonlyMap<ThreadId, RolledUpRequest>>();
    const requestsOf = (environmentId: EnvironmentId) =>
      flags.get(environmentId) ?? get(localSubagentRequestsAtom(environmentId));
    for (let changed = true; changed;) {
      changed = false;
      const next = new Map(flags);
      for (const [environmentId, tasks] of tasksByDelegator) {
        const delegated = tasks.flatMap(({ runsIn, thread, parentThreadId }) => {
          const own = rolledUpRequest(thread, subagentRequest(thread));
          const nested = requestsOf(runsIn).get(thread.id);
          const request = own === "approval" ? own : (nested ?? own);
          return request === null ? [] : [{ parentThreadId, request }];
        });
        if (delegated.length === 0) continue;
        const requests = pendingSubagentRequestsByThread(
          get(environmentThreadStructureAtom(environmentId)),
          delegated,
        );
        if (sameRequests(requestsOf(environmentId), requests)) continue;
        next.set(environmentId, requests);
        changed = true;
      }
      flags = next;
    }
    if (flags.size === 0) {
      previousDelegatedSubagentRequests = EMPTY_DELEGATED_SUBAGENT_REQUESTS;
      return EMPTY_DELEGATED_SUBAGENT_REQUESTS;
    }
    if (
      previousDelegatedSubagentRequests.size === flags.size &&
      [...flags].every(([envId, requests]) => {
        const prev = previousDelegatedSubagentRequests.get(envId);
        return prev !== undefined && sameRequests(prev, requests);
      })
    ) {
      return previousDelegatedSubagentRequests;
    }
    previousDelegatedSubagentRequests = flags;
    return flags;
  }).pipe(Atom.withLabel("environment-delegated-subagent-requests"));

  const pendingSubagentRequestsAtom = Atom.family((environmentId: EnvironmentId) => {
    let previous: ReadonlyMap<ThreadId, PendingSubagentRequest> = EMPTY_SUBAGENT_REQUESTS;
    return Atom.make((get) => {
      const rolledUp =
        get(delegatedSubagentRequestsAtom).get(environmentId) ??
        get(localSubagentRequestsAtom(environmentId));
      const next = new Map<ThreadId, PendingSubagentRequest>();
      for (const [threadId, request] of rolledUp) {
        next.set(threadId, request === "user_only_input" ? "user_input" : request);
      }
      if (sameRequests(previous, next)) return previous;
      previous = next;
      return next;
    }).pipe(Atom.withLabel(`environment-pending-subagent-requests:${environmentId}`));
  });

  const environmentThreadRefsAtom = Atom.family((environmentId: EnvironmentId) => {
    let previous: ReadonlyArray<ScopedThreadRef> = [];
    return Atom.make((get) => {
      const next = get(environmentThreadStructureAtom(environmentId)).map((thread) => ({
        environmentId,
        threadId: thread.id,
      }));
      if (threadRefsEqual(previous, next)) {
        return previous;
      }
      previous = next;
      return next;
    }).pipe(Atom.withLabel(`environment-thread-refs:${environmentId}`));
  });

  const environmentThreadRefsByProjectAtom = Atom.family((environmentId: EnvironmentId) => {
    let previous: ReadonlyMap<
      ProjectId,
      ReadonlyArray<ScopedThreadRef>
    > = EMPTY_THREAD_REFS_BY_PROJECT;
    return Atom.make((get) => {
      const grouped = new Map<ProjectId, ScopedThreadRef[]>();
      for (const thread of get(environmentThreadStructureAtom(environmentId))) {
        const refs = grouped.get(thread.projectId);
        const ref = { environmentId, threadId: thread.id };
        if (refs === undefined) {
          grouped.set(thread.projectId, [ref]);
        } else {
          refs.push(ref);
        }
      }
      if (grouped.size === 0) {
        previous = EMPTY_THREAD_REFS_BY_PROJECT;
        return previous;
      }
      const next = new Map<ProjectId, ReadonlyArray<ScopedThreadRef>>();
      for (const [projectId, refs] of grouped) {
        const previousRefs = previous.get(projectId);
        next.set(
          projectId,
          previousRefs !== undefined && threadRefsEqual(previousRefs, refs) ? previousRefs : refs,
        );
      }
      const previousProjectIds = [...previous.keys()];
      if (
        next.size === previous.size &&
        [...next].every(
          ([projectId, refs], index) =>
            previousProjectIds[index] === projectId && previous.get(projectId) === refs,
        )
      ) {
        return previous;
      }
      previous = next;
      return previous;
    }).pipe(Atom.withLabel(`environment-thread-refs-by-project:${environmentId}`));
  });

  // A removed environment's snapshot outlives it while a screen still reads it.
  const environmentRemovedAtom = Atom.family((environmentId: EnvironmentId) =>
    Atom.make((get) => {
      const catalog = get(input.catalogValueAtom);
      return catalog.isReady && !catalog.entries.has(environmentId);
    }).pipe(Atom.withLabel(`environment-removed:${environmentId}`)),
  );

  const threadShellAtomFamily = Atom.family((key: string) => {
    const ref = parseThreadKey(key);
    return Atom.make((get) => {
      if (get(environmentRemovedAtom(ref.environmentId))) return null;
      const source = get(threadSourceAtomFamily(key));
      return source === null
        ? null
        : scopedThread(
            ref.environmentId,
            source,
            get(pendingSubagentRequestsAtom(ref.environmentId)),
            get(input.connectionPhaseAtom(ref.environmentId)),
            get(remoteWorkAtom),
          );
    }).pipe(Atom.withLabel(`environment-thread-shell:${key}`));
  });

  // Keeps the previous shell while only recorded opens or (during a run) streaming
  // ticks changed; anything that needs live opens or counts reads threadShellAtom.
  const quietThreadShellAtomFamily = Atom.family((key: string) => {
    let previous: EnvironmentThreadShell | null = null;
    return Atom.make((get) => {
      const next = get(threadShellAtomFamily(key));
      if (previous !== null && next !== null && sameQuietThreadShell(previous, next)) {
        return previous;
      }
      previous = next;
      return next;
    }).pipe(Atom.withLabel(`environment-quiet-thread-shell:${key}`));
  });

  const hasChildThreadInputsAtom = Atom.make((get) => {
    for (const environmentId of enabledEnvironmentIds(get(input.catalogValueAtom))) {
      if (get(environmentThreadStructureAtom(environmentId)).some(asksParent)) return true;
    }
    return false;
  }).pipe(Atom.withLabel("environment-has-child-thread-inputs"));

  // Build the parent -> asking-descendants index once across all environments instead of
  // rebuilding the global graph per mounted sidebar row.
  const childThreadInputsByParentAtom = Atom.make(
    (get): ReadonlyMap<string, ReadonlyArray<EnvironmentThreadShell>> => {
      if (!get(hasChildThreadInputsAtom)) {
        return EMPTY_CHILD_THREAD_INPUTS_BY_PARENT;
      }
      const children = new Map<
        string,
        Array<{ environmentId: EnvironmentId; thread: OrchestrationV2ThreadShell }>
      >();
      const parentOf = new Map<string, string>();
      const askingChildKeys: string[] = [];
      const addChild = (
        parent: ScopedThreadRef,
        environmentId: EnvironmentId,
        thread: OrchestrationV2ThreadShell,
      ) => {
        const parentKey = threadKey(parent);
        const childKey = threadKey({ environmentId, threadId: thread.id });
        const siblings = children.get(parentKey);
        if (siblings) siblings.push({ environmentId, thread });
        else children.set(parentKey, [{ environmentId, thread }]);
        parentOf.set(childKey, parentKey);
        if (asksParent(thread)) askingChildKeys.push(childKey);
      };
      for (const environmentId of enabledEnvironmentIds(get(input.catalogValueAtom))) {
        for (const thread of get(environmentThreadStructureAtom(environmentId))) {
          const parent = thread.lineage.parentThreadId;
          if (
            parent !== null &&
            (thread.lineage.relationshipToParent === "subagent" || thread.lineage.sideChat === true)
          ) {
            addChild({ environmentId, threadId: parent }, environmentId, thread);
          } else if (thread.delegatedFrom !== undefined) {
            addChild(thread.delegatedFrom, environmentId, thread);
          }
        }
      }
      if (askingChildKeys.length === 0) {
        return EMPTY_CHILD_THREAD_INPUTS_BY_PARENT;
      }
      const affectedParents = new Set<string>();
      for (const childKey of askingChildKeys) {
        const visited = new Set<string>([childKey]);
        let current = parentOf.get(childKey);
        while (current !== undefined && !visited.has(current)) {
          visited.add(current);
          affectedParents.add(current);
          current = parentOf.get(current);
        }
      }
      const byParent = new Map<string, ReadonlyArray<EnvironmentThreadShell>>();
      for (const rootKey of affectedParents) {
        const seen = new Set<string>([rootKey]);
        const pending = [rootKey];
        const next: EnvironmentThreadShell[] = [];
        for (const parent of pending) {
          for (const { environmentId, thread } of children.get(parent) ?? []) {
            const childKey = threadKey({ environmentId, threadId: thread.id });
            if (seen.has(childKey)) continue;
            seen.add(childKey);
            pending.push(childKey);
            if (asksParent(thread)) {
              next.push(
                scopedThread(
                  environmentId,
                  thread,
                  get(pendingSubagentRequestsAtom(environmentId)),
                  get(input.connectionPhaseAtom(environmentId)),
                ),
              );
            }
          }
        }
        if (next.length > 0) {
          byParent.set(rootKey, next);
        }
      }
      return byParent.size === 0 ? EMPTY_CHILD_THREAD_INPUTS_BY_PARENT : byParent;
    },
  ).pipe(Atom.withLabel("environment-child-thread-inputs-by-parent"));

  // Child approvals and questions are hidden with their sidebar rows. Read their
  // shell summaries, without subscribing to every child transcript. A task
  // delegated to a linked environment is a child too, with its own subagents.
  const childThreadInputsAtomFamily = Atom.family((key: string) => {
    let previous: ReadonlyArray<EnvironmentThreadShell> = EMPTY_THREAD_SHELLS;
    return Atom.make((get) => {
      const next = get(childThreadInputsByParentAtom).get(key) ?? EMPTY_THREAD_SHELLS;
      // Indicators read only ids, titles and the request kind, so other shell
      // updates keep the old array.
      if (
        previous.length === next.length &&
        previous.every(
          (thread, index) =>
            thread.environmentId === next[index]?.environmentId &&
            thread.id === next[index]?.id &&
            thread.title === next[index]?.title &&
            thread.hasPendingApprovals === next[index]?.hasPendingApprovals,
        )
      ) {
        return previous;
      }
      previous = next;
      return next;
    }).pipe(Atom.withLabel(`environment-child-thread-inputs:${key}`));
  });

  // A parent's side chats. Rows read only ids, titles and whether one needs the user, so
  // streaming updates keep the old array.
  const sideChatsAtomFamily = Atom.family((key: string) => {
    const ref = parseThreadKey(key);
    let previous = EMPTY_THREAD_SHELLS;
    return Atom.make((get) => {
      const sideChats = get(environmentSideChatsByParentAtom(ref.environmentId)).get(ref.threadId);
      if (sideChats === undefined) {
        previous = EMPTY_THREAD_SHELLS;
        return previous;
      }
      const subagentRequests = get(pendingSubagentRequestsAtom(ref.environmentId));
      const next = sideChats.map((thread) =>
        scopedThread(
          ref.environmentId,
          thread,
          subagentRequests,
          get(input.connectionPhaseAtom(ref.environmentId)),
        ),
      );
      if (
        previous.length === next.length &&
        previous.every(
          (thread, index) =>
            thread.id === next[index]?.id &&
            thread.title === next[index]?.title &&
            thread.hasPendingApprovals === next[index]?.hasPendingApprovals &&
            thread.hasPendingUserInput === next[index]?.hasPendingUserInput &&
            thread.pendingSubagentRequest === next[index]?.pendingSubagentRequest,
        )
      ) {
        return previous;
      }
      previous = next;
      return next;
    }).pipe(Atom.withLabel(`environment-side-chats:${key}`));
  });

  const threadShellsForProjectRefsAtomFamily = Atom.family((key: string) => {
    const projectRefs = parseProjectRefCollectionKey(key);
    let previous: ReadonlyArray<EnvironmentThreadShell> = [];
    return Atom.make((get) => {
      const next: EnvironmentThreadShell[] = [];
      const remote = get(remoteWorkAtom);
      const seen = new Set<string>();
      for (const projectRef of projectRefs) {
        const refs =
          get(environmentThreadRefsByProjectAtom(projectRef.environmentId)).get(
            projectRef.projectId,
          ) ?? EMPTY_SCOPED_THREAD_REFS;
        if (refs.length === 0) continue;
        const threads = get(environmentThreadIndexAtom(projectRef.environmentId));
        const subagentRequests = get(pendingSubagentRequestsAtom(projectRef.environmentId));
        const connectionPhase = get(input.connectionPhaseAtom(projectRef.environmentId));
        for (const ref of refs) {
          const key = threadKey(ref);
          if (seen.has(key)) {
            continue;
          }
          seen.add(key);
          const thread = threads.get(ref.threadId);
          if (thread !== undefined) {
            next.push(
              scopedThread(ref.environmentId, thread, subagentRequests, connectionPhase, remote),
            );
          }
        }
      }
      if (arrayElementsEqual(previous, next)) {
        return previous;
      }
      previous = next;
      return previous;
    }).pipe(Atom.withLabel(`environment-thread-shells-for-projects:${key}`));
  });

  let previousThreadRefs: ReadonlyArray<ScopedThreadRef> = [];
  const threadRefsAtom = Atom.make((get) => {
    const refs: ScopedThreadRef[] = [];
    for (const environmentId of enabledEnvironmentIds(get(input.catalogValueAtom))) {
      refs.push(...get(environmentThreadRefsAtom(environmentId)));
    }
    if (threadRefsEqual(previousThreadRefs, refs)) {
      return previousThreadRefs;
    }
    previousThreadRefs = refs;
    return refs;
  }).pipe(Atom.withLabel("environment-thread-refs"));

  let previousThreadShells: ReadonlyArray<EnvironmentThreadShell> = [];
  const threadShellsAtom = Atom.make((get) => {
    const next: EnvironmentThreadShell[] = [];
    const remote = get(remoteWorkAtom);
    for (const environmentId of enabledEnvironmentIds(get(input.catalogValueAtom))) {
      const subagentRequests = get(pendingSubagentRequestsAtom(environmentId));
      const connectionPhase = get(input.connectionPhaseAtom(environmentId));
      for (const thread of get(environmentThreadsAtom(environmentId))) {
        next.push(scopedThread(environmentId, thread, subagentRequests, connectionPhase, remote));
      }
    }
    if (arrayElementsEqual(previousThreadShells, next)) {
      return previousThreadShells;
    }
    previousThreadShells = next;
    return previousThreadShells;
  }).pipe(Atom.withLabel("environment-thread-shell-list"));

  // Point reads and threadShellsAtom stay complete, so code that asks whether a thread
  // exists (outboxes, drafts, removals) never mistakes a hidden thread for a missing one.
  let previousHiddenThreadKeys: ReadonlySet<string> = NO_HIDDEN_THREADS;
  const hiddenThreadKeysAtom = Atom.make((get) => {
    const environments = Array.from(
      enabledEnvironmentIds(get(input.catalogValueAtom)),
      (environmentId) => ({
        environmentId,
        hiddenTags: get(input.hiddenThreadTagsAtom(environmentId)),
      }),
    );
    // Read shells only while some environment hides tags, so streaming ticks cost nothing otherwise.
    if (!environments.some((environment) => environment.hiddenTags !== null)) {
      previousHiddenThreadKeys = NO_HIDDEN_THREADS;
      return NO_HIDDEN_THREADS;
    }
    const next = hiddenThreadKeys(
      environments.map((environment) => ({
        ...environment,
        threads: get(environmentThreadStructureAtom(environment.environmentId)),
      })),
    );
    if (
      next.size === previousHiddenThreadKeys.size &&
      [...next].every((key) => previousHiddenThreadKeys.has(key))
    ) {
      return previousHiddenThreadKeys;
    }
    previousHiddenThreadKeys = next;
    return next;
  }).pipe(Atom.withLabel("environment-hidden-thread-keys"));

  const anyEnvironmentHidingAtom = Atom.make((get) =>
    Array.from(enabledEnvironmentIds(get(input.catalogValueAtom))).some(
      (environmentId) => get(input.hiddenThreadTagsAtom(environmentId)) !== null,
    ),
  ).pipe(Atom.withLabel("environment-any-hiding-thread-tags"));

  /** threadShellsAtom without the threads the tag filter hides, for pickers and palettes. */
  let previousVisibleThreadShells: ReadonlyArray<EnvironmentThreadShell> = [];
  const visibleThreadShellsAtom = Atom.make((get) => {
    const threads = get(threadShellsAtom);
    const hidden = get(hiddenThreadKeysAtom);
    if (hidden.size === 0) return threads;
    const next = threads.filter(
      (thread) =>
        !hidden.has(threadKey({ environmentId: thread.environmentId, threadId: thread.id })),
    );
    if (arrayElementsEqual(previousVisibleThreadShells, next)) return previousVisibleThreadShells;
    previousVisibleThreadShells = next;
    return next;
  }).pipe(Atom.withLabel("environment-visible-thread-shell-list"));

  // Lists that arrange threads read this, so a running thread's streaming
  // ticks reach only what reads its live shell.
  let previousQuietThreadShells: ReadonlyArray<EnvironmentThreadShell> = [];
  const quietThreadShellsAtom = Atom.make((get) => {
    const next: EnvironmentThreadShell[] = [];
    const hidden = get(hiddenThreadKeysAtom);
    for (const ref of get(threadRefsAtom)) {
      if (hidden.has(threadKey(ref))) continue;
      const shell = get(quietThreadShellAtomFamily(threadKey(ref)));
      if (shell !== null) next.push(shell);
    }
    if (arrayElementsEqual(previousQuietThreadShells, next)) return previousQuietThreadShells;
    previousQuietThreadShells = next;
    return next;
  }).pipe(Atom.withLabel("environment-quiet-thread-shell-list"));

  let previousDelegatedUnderParent: ReadonlySet<string> = new Set();
  const delegatedUnderParentAtom = Atom.make((get) => {
    const environmentIds = new Set(enabledEnvironmentIds(get(input.catalogValueAtom)));
    const next = new Set<string>();
    for (const environmentId of environmentIds) {
      for (const thread of get(environmentThreadStructureAtom(environmentId))) {
        const parent = thread.delegatedFrom;
        if (
          parent !== undefined &&
          environmentIds.has(parent.environmentId) &&
          // An archived parent leaves navigation; its task there stays listed on its own.
          get(environmentStructureIndexAtom(parent.environmentId)).get(parent.threadId)
            ?.archivedAt === null
        ) {
          next.add(threadKey({ environmentId, threadId: thread.id }));
        }
      }
    }
    if (
      next.size === previousDelegatedUnderParent.size &&
      [...next].every((key) => previousDelegatedUnderParent.has(key))
    ) {
      return previousDelegatedUnderParent;
    }
    previousDelegatedUnderParent = next;
    return next;
  }).pipe(Atom.withLabel("environment-delegated-under-parent"));

  // Lists that arrange threads read navigationThreadShellsAtom; search paths read
  // liveNavigationThreadShellsAtom so open recency stays current while searching.
  let previousLiveNavigationShells: ReadonlyArray<EnvironmentThreadShell> = [];
  const liveNavigationThreadShellsAtom = Atom.make((get) => {
    const next: EnvironmentThreadShell[] = [];
    const underParent = get(delegatedUnderParentAtom);
    const hidden = get(hiddenThreadKeysAtom);
    const remote = get(remoteWorkAtom);
    for (const environmentId of enabledEnvironmentIds(get(input.catalogValueAtom))) {
      const subagentRequests = get(pendingSubagentRequestsAtom(environmentId));
      const connectionPhase = get(input.connectionPhaseAtom(environmentId));
      for (const thread of get(environmentThreadsAtom(environmentId))) {
        if (
          thread.archivedAt !== null ||
          isShownUnderParent({ environmentId, threadId: thread.id }, thread.lineage, underParent) ||
          (hidden.size > 0 && hidden.has(threadKey({ environmentId, threadId: thread.id })))
        ) {
          continue;
        }
        next.push(scopedThread(environmentId, thread, subagentRequests, connectionPhase, remote));
      }
    }
    const movedCopies = movedThreadCopyKeys(next);
    if (movedCopies.size > 0) {
      const listed = next.filter(
        (thread) =>
          !movedCopies.has(threadKey({ environmentId: thread.environmentId, threadId: thread.id })),
      );
      next.length = 0;
      next.push(...listed);
    }
    if (arrayElementsEqual(previousLiveNavigationShells, next)) {
      return previousLiveNavigationShells;
    }
    previousLiveNavigationShells = next;
    return next;
  }).pipe(Atom.withLabel("environment-live-navigation-thread-shells"));

  // Like quietThreadShellAtom, a row keeps its shell through recorded opens and a running
  // thread's streaming ticks, so those leave the array and its lists alone.
  let previousNavigationShells: ReadonlyArray<EnvironmentThreadShell> = [];
  const navigationThreadShellsAtom = Atom.make((get) => {
    const previous = previousNavigationShells;
    const next = [...get(liveNavigationThreadShellsAtom)];
    // A tick or open moves no row, so the row's previous shell sits at the same index.
    for (const [index, shell] of next.entries()) {
      const held = previous[index];
      if (
        held !== undefined &&
        held !== shell &&
        held.id === shell.id &&
        sameQuietThreadShell(held, shell)
      ) {
        next[index] = held;
      }
    }
    if (arrayElementsEqual(previous, next)) return previous;
    previousNavigationShells = next;
    return next;
  }).pipe(Atom.withLabel("environment-navigation-thread-shells"));

  return {
    environmentThreadsAtom,
    environmentThreadIndexAtom,
    environmentThreadRefsAtom,
    environmentThreadRefsByProjectAtom,
    threadRefsAtom,
    threadShellsAtom,
    visibleThreadShellsAtom,
    hiddenThreadKeysAtom,
    anyEnvironmentHidingAtom,
    quietThreadShellsAtom,
    liveNavigationThreadShellsAtom,
    navigationThreadShellsAtom,
    delegatedUnderParentAtom,
    pendingSubagentRequestsAtom,
    threadShellsForProjectRefsAtom: (refs: ReadonlyArray<ScopedProjectRef>) =>
      threadShellsForProjectRefsAtomFamily(projectRefCollectionKey(refs)),
    threadShellAtom: (ref: ScopedThreadRef) => threadShellAtomFamily(threadKey(ref)),
    quietThreadShellAtom: (ref: ScopedThreadRef) => quietThreadShellAtomFamily(threadKey(ref)),
    childThreadInputsAtom: (ref: ScopedThreadRef) => childThreadInputsAtomFamily(threadKey(ref)),
    sideChatsAtom: (ref: ScopedThreadRef) => sideChatsAtomFamily(threadKey(ref)),
  };
}
