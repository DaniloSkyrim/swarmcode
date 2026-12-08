import {
  type AgyBotPresenceDelta,
  type AgyBotPresenceEntry,
  type AgyBotPresenceState,
  type BotId,
  type BotRecord,
  type ModelSelection,
  type OrchestrationV2DomainEvent,
  type OrchestrationV2ThreadShell,
  type ThreadId,
} from "@t3tools/contracts";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Queue from "effect/Queue";
import * as Ref from "effect/Ref";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";

import * as BotService from "../../bots/BotService.ts";
import * as EventSink from "../../orchestration-v2/EventSink.ts";
import * as ProjectionStore from "../../orchestration-v2/ProjectionStore.ts";
import { forkParked, ServerActivation } from "../../serverActivation.ts";
import * as AgyDatabase from "../AgyDatabase.ts";
import * as AgySwarm from "../swarm/AgySwarm.ts";
import * as AgyBotProfileService from "./AgyBotProfileService.ts";

const AGY_PRESENCE_COALESCE_MS = 250;
const AGY_PRESENCE_RECOMPUTE_COALESCE_MS = 50;
const MAX_THREAD_OWNER_CACHE_SIZE = 4096;
const MAX_LINEAGE_DEPTH = 32;

const PRESENCE_EVENT_TYPES: ReadonlyArray<OrchestrationV2DomainEvent["type"]> = [
  "run.created",
  "run.updated",
  "turn-item.updated",
  "runtime-request.updated",
  "thread.created",
  "thread.archived",
  "thread.unarchived",
  "thread.deleted",
  "thread.metadata-updated",
  "thread.model-selection-updated",
  "thread.provider-switched",
];

interface LiveThreadActivity {
  readonly currentToolLabel: string | null;
  readonly thinking: boolean;
  readonly activeRoutineId: string | null;
  readonly activeRoutineName: string | null;
  readonly activeModelLabel: string | null;
  readonly lastEventAt: string;
}

interface BotRuntimeOverlay {
  readonly failoverActive: boolean;
  readonly failoverModelLabel: string | null;
  readonly blockedReason: string | null;
  readonly activeRoutineId: string | null;
  readonly activeRoutineName: string | null;
}

export interface AgyBotPresenceOptions {
  readonly coalesceMs?: number;
  readonly recomputeCoalesceMs?: number;
}

function formatModelLabel(selection: Pick<ModelSelection, "instanceId" | "model">): string {
  return `${selection.instanceId}/${selection.model}`;
}

function presenceEntriesEqual(left: AgyBotPresenceEntry, right: AgyBotPresenceEntry): boolean {
  if (
    left.botId !== right.botId ||
    left.state !== right.state ||
    left.currentTaskTitle !== right.currentTaskTitle ||
    left.currentToolLabel !== right.currentToolLabel ||
    left.progressPercent !== right.progressPercent ||
    left.activeRoutineId !== right.activeRoutineId ||
    left.activeRoutineName !== right.activeRoutineName ||
    left.activeThreadId !== right.activeThreadId ||
    left.paused !== right.paused ||
    left.pendingNeedsYouCount !== right.pendingNeedsYouCount ||
    left.activeModelLabel !== right.activeModelLabel ||
    left.failoverActive !== right.failoverActive ||
    left.blockedReason !== right.blockedReason ||
    left.lastActivityAt !== right.lastActivityAt ||
    left.activeSwarmIds.length !== right.activeSwarmIds.length
  ) {
    return false;
  }
  for (let i = 0; i < left.activeSwarmIds.length; i += 1) {
    if (left.activeSwarmIds[i] !== right.activeSwarmIds[i]) return false;
  }
  return true;
}

function isActiveThreadStatus(shell: OrchestrationV2ThreadShell): boolean {
  return (
    shell.activeRunId !== null ||
    shell.status === "preparing" ||
    shell.status === "starting" ||
    shell.status === "running" ||
    shell.status === "waiting"
  );
}

function labelForTurnItem(
  item: Extract<OrchestrationV2DomainEvent, { type: "turn-item.updated" }>["payload"],
): string | null {
  switch (item.type) {
    case "command_execution":
      return item.title?.trim() || item.input.trim().slice(0, 64) || "Running command";
    case "file_change":
      return `Editing ${item.fileName}`;
    case "file_search":
      return item.pattern ? `Searching ${item.pattern}` : "Searching files";
    case "web_search":
      return "Searching web";
    case "dynamic_tool":
      return item.toolName ?? item.title?.trim() ?? "Running tool";
    case "subagent":
      return item.title?.trim() || "Running subagent";
    default:
      return null;
  }
}

export class AgyBotPresenceService extends Context.Service<
  AgyBotPresenceService,
  {
    readonly getSnapshot: () => Effect.Effect<ReadonlyArray<AgyBotPresenceEntry>>;
    readonly getPresence: (botId: BotId) => Effect.Effect<AgyBotPresenceEntry | null>;
    readonly streamDeltas: () => Stream.Stream<AgyBotPresenceDelta>;
    readonly setFailoverActive: (
      botId: BotId,
      active: boolean,
      activeModelLabel?: string | null,
    ) => Effect.Effect<void>;
    readonly setBlockedReason: (botId: BotId, reason: string | null) => Effect.Effect<void>;
    readonly setActiveRoutine: (
      botId: BotId,
      routine: { readonly id: string; readonly name: string } | null,
    ) => Effect.Effect<void>;
    readonly refreshBot: (botId: BotId) => Effect.Effect<void>;
    readonly refreshNow: () => Effect.Effect<void>;
  }
>()("t3/agy/bots/AgyBotPresenceService") {}

const make = Effect.fn("AgyBotPresenceService.make")(function* (options?: AgyBotPresenceOptions) {
  const coalesceMs = options?.coalesceMs ?? AGY_PRESENCE_COALESCE_MS;
  const recomputeCoalesceMs =
    options?.recomputeCoalesceMs ?? Math.min(AGY_PRESENCE_RECOMPUTE_COALESCE_MS, coalesceMs);
  const eventSink = yield* EventSink.EventSinkV2;
  const projections = yield* ProjectionStore.ProjectionStoreV2;
  const bots = yield* BotService.BotService;
  const profiles = yield* AgyBotProfileService.AgyBotProfileService;
  const agySwarmOption = yield* Effect.serviceOption(AgySwarm.AgySwarm);
  const agyDbOption = yield* Effect.serviceOption(AgyDatabase.AgyDatabase);

  const threadActivityRef = yield* Ref.make<Map<ThreadId, LiveThreadActivity>>(new Map());
  const overlayRef = yield* Ref.make<Map<BotId, BotRuntimeOverlay>>(new Map());
  const snapshotRef = yield* Ref.make<Map<BotId, AgyBotPresenceEntry>>(new Map());
  const subscribersRef = yield* Ref.make<Set<Queue.Queue<void>>>(new Set());
  const botsByIdRef = yield* Ref.make<Map<BotId, BotRecord>>(new Map());
  const threadOwnerCacheRef = yield* Ref.make<Map<ThreadId, BotId | null>>(new Map());
  const botThreadsRef = yield* Ref.make<Map<BotId, Set<ThreadId>>>(new Map());
  const swarmsByThreadRef = yield* Ref.make<Map<ThreadId, Set<string>>>(new Map());
  const dirtyStateRef = yield* Ref.make<{
    readonly full: boolean;
    readonly botIds: Set<BotId>;
  }>({ full: false, botIds: new Set() });
  const dirtyWakeQueue = yield* Queue.sliding<void>(1);

  const notifySubscribers = Effect.fnUntraced(function* () {
    const queues = yield* Ref.get(subscribersRef);
    for (const queue of queues) {
      Queue.offerUnsafe(queue, undefined);
    }
  });

  const loadOpenNeedsYouCountForBot = Effect.fnUntraced(function* (botId: BotId) {
    const db = Option.getOrUndefined(agyDbOption);
    if (db === undefined) return undefined;
    const rows = yield* db.sql<{
      readonly kind: string;
      readonly request_id: string | null;
    }>`
        SELECT kind, request_id
        FROM agy_needs_you_items
        WHERE bot_id = ${botId} AND status = 'open'
      `.pipe(Effect.orElseSucceed(() => []));
    if (rows.length === 0) return undefined;
    let total = 0;
    let approval = 0;
    let failureAlert = 0;
    const requestIds = new Set<string>();
    for (const row of rows) {
      total += 1;
      if (row.request_id !== null) requestIds.add(row.request_id);
      if (row.kind === "approval" || row.kind === "question" || row.kind === "auth_handoff") {
        approval += 1;
      } else if (row.kind === "failure_alert") {
        failureAlert += 1;
      }
    }
    return { total, approval, failureAlert, requestIds } as const;
  });

  const loadBoundSwarmsForBot = Effect.fnUntraced(function* (botId: BotId) {
    const db = Option.getOrUndefined(agyDbOption);
    if (db === undefined) return undefined;
    const rows = yield* db.sql<{ readonly swarm_id: string }>`
        SELECT DISTINCT swarm_id
        FROM agy_swarm_bot_threads
        WHERE bot_id = ${botId}
      `.pipe(Effect.orElseSucceed(() => []));
    if (rows.length === 0) return undefined;
    return new Set(rows.map((row) => row.swarm_id));
  });

  const clearOverlayBlockedReason = Effect.fnUntraced(function* (botId: BotId) {
    yield* Ref.update(overlayRef, (current) => {
      const prev = current.get(botId);
      if (prev === undefined || prev.blockedReason === null) return current;
      const next = new Map(current);
      next.set(botId, { ...prev, blockedReason: null });
      return next;
    });
  });

  const cacheThreadOwner = Effect.fnUntraced(function* (threadId: ThreadId, botId: BotId | null) {
    yield* Ref.update(threadOwnerCacheRef, (current) => {
      if (current.get(threadId) === botId && current.has(threadId)) return current;
      const next = new Map(current);
      next.delete(threadId);
      next.set(threadId, botId);
      if (next.size > MAX_THREAD_OWNER_CACHE_SIZE) {
        const oldest = next.keys().next().value;
        if (oldest !== undefined) next.delete(oldest);
      }
      return next;
    });
    if (botId !== null) {
      yield* Ref.update(botThreadsRef, (current) => {
        const existing = current.get(botId);
        if (existing?.has(threadId)) return current;
        const next = new Map(current);
        const set = new Set(existing ?? []);
        set.add(threadId);
        next.set(botId, set);
        return next;
      });
    }
  });

  const resolveThreadOwner = Effect.fnUntraced(function* (threadId: ThreadId) {
    const cached = yield* Ref.get(threadOwnerCacheRef);
    if (cached.has(threadId)) {
      return cached.get(threadId) ?? null;
    }
    const owner = yield* bots.threadOwner(threadId).pipe(Effect.orElseSucceed(() => null));
    const ownerId = owner !== null && owner.archivedAt === null ? owner.id : null;
    if (owner !== null && owner.archivedAt === null) {
      yield* Ref.update(botsByIdRef, (current) => {
        if (current.has(owner.id)) return current;
        const next = new Map(current);
        next.set(owner.id, owner);
        return next;
      });
    }
    yield* cacheThreadOwner(threadId, ownerId);
    return ownerId;
  });

  const loadOpenNeedsYouCounts = Effect.fnUntraced(function* () {
    const db = Option.getOrUndefined(agyDbOption);
    if (db === undefined)
      return new Map<BotId, { readonly total: number; readonly approval: number }>();
    const rows = yield* db.sql<{
      readonly bot_id: string;
      readonly kind: string;
      readonly count: number | bigint;
    }>`
        SELECT bot_id, kind, COUNT(*) AS count
        FROM agy_needs_you_items
        WHERE bot_id IS NOT NULL AND status = 'open'
        GROUP BY bot_id, kind
      `.pipe(Effect.orElseSucceed(() => []));
    const counts = new Map<BotId, { total: number; approval: number }>();
    for (const row of rows) {
      const id = row.bot_id as BotId;
      const entry = counts.get(id) ?? { total: 0, approval: 0 };
      const n = Number(row.count);
      entry.total += n;
      if (row.kind === "approval" || row.kind === "question" || row.kind === "auth_handoff") {
        entry.approval += n;
      }
      counts.set(id, entry);
    }
    return counts;
  });

  const loadSwarmBindingsByBot = Effect.fnUntraced(function* () {
    const db = Option.getOrUndefined(agyDbOption);
    if (db === undefined) return new Map<BotId, Set<string>>();
    const rows = yield* db.sql<{ readonly bot_id: string; readonly swarm_id: string }>`
        SELECT DISTINCT bot_id, swarm_id
        FROM agy_swarm_bot_threads
        WHERE bot_id IS NOT NULL
      `.pipe(Effect.orElseSucceed(() => []));
    const map = new Map<BotId, Set<string>>();
    for (const row of rows) {
      const id = row.bot_id as BotId;
      let set = map.get(id);
      if (set === undefined) {
        set = new Set<string>();
        map.set(id, set);
      }
      set.add(row.swarm_id);
    }
    return map;
  });

  const resolveActiveSwarmsByThread = Effect.fnUntraced(function* () {
    const swarmService = Option.getOrUndefined(agySwarmOption);
    const map = new Map<ThreadId, Set<string>>();
    if (swarmService === undefined) return map;
    const active = yield* swarmService.activeSnapshot.pipe(
      Effect.orElseSucceed(() => ({ active: [] })),
    );
    for (const item of active.active) {
      const snap = yield* swarmService
        .snapshot(item.threadId)
        .pipe(Effect.orElseSucceed(() => null));
      if (snap === null) continue;
      const attach = (tid: ThreadId) => {
        let set = map.get(tid);
        if (set === undefined) {
          set = new Set<string>();
          map.set(tid, set);
        }
        set.add(snap.id);
      };
      attach(item.threadId);
      for (const member of snap.members) {
        if (member.state !== "killed") {
          attach(member.threadId as ThreadId);
        }
      }
    }
    return map;
  });

  const computeBotPresence = Effect.fnUntraced(function* (
    bot: BotRecord,
    ownedThreads: ReadonlyArray<OrchestrationV2ThreadShell>,
    threadActivities: ReadonlyMap<ThreadId, LiveThreadActivity>,
    overlay: BotRuntimeOverlay | undefined,
    needsYouCount:
      | {
          readonly total: number;
          readonly approval: number;
          readonly failureAlert?: number;
          readonly requestIds?: ReadonlySet<string>;
        }
      | undefined,
    swarmsByThread: ReadonlyMap<ThreadId, Set<string>>,
    boundSwarms: ReadonlySet<string> | undefined,
  ) {
    const profile = yield* profiles.getProfile(bot.id).pipe(Effect.orElseSucceed(() => null));

    const paused = profile?.paused === true;

    const liveThreads = ownedThreads.filter(
      (thread) => thread.archivedAt === null && thread.deletedAt === null,
    );

    const swarmIdSet = new Set<string>(boundSwarms ?? []);
    for (const thread of liveThreads) {
      const attached = swarmsByThread.get(thread.id);
      if (attached !== undefined) {
        for (const swarmId of attached) swarmIdSet.add(swarmId);
      }
    }
    const activeSwarmIds = [...swarmIdSet].sort();

    let waitingApprovalThread: OrchestrationV2ThreadShell | null = null;
    let routineThread: OrchestrationV2ThreadShell | null = null;
    let workingThread: OrchestrationV2ThreadShell | null = null;
    let thinkingThread: OrchestrationV2ThreadShell | null = null;
    let failedThread: OrchestrationV2ThreadShell | null = null;
    let latestActivityIso = bot.updatedAt;
    let currentToolLabel: string | null = null;
    let activeRoutineId: string | null = null;
    let activeRoutineName: string | null = null;
    let activeModelLabel: string | null =
      overlay?.failoverModelLabel ??
      (bot.preferredModelSelection !== null ? formatModelLabel(bot.preferredModelSelection) : null);
    let pendingRequestCount = 0;

    for (const thread of liveThreads) {
      const activity = threadActivities.get(thread.id);
      const threadUpdatedIso = DateTime.formatIso(thread.updatedAt);
      if (threadUpdatedIso > latestActivityIso) latestActivityIso = threadUpdatedIso;
      if (activity !== undefined && activity.lastEventAt > latestActivityIso) {
        latestActivityIso = activity.lastEventAt;
      }

      if (thread.pendingRuntimeRequest !== null) {
        if (!needsYouCount?.requestIds?.has(thread.pendingRuntimeRequest.id)) {
          pendingRequestCount += 1;
        }
        if (waitingApprovalThread === null) waitingApprovalThread = thread;
      }

      const isActive = isActiveThreadStatus(thread);
      if (isActive) {
        const isRoutine = thread.workflowRun != null || activity?.activeRoutineId != null;
        if (isRoutine && routineThread === null) {
          routineThread = thread;
          activeRoutineId = activity?.activeRoutineId ?? thread.workflowRun?.runId ?? null;
          activeRoutineName =
            activity?.activeRoutineName ?? thread.workflowRun?.workflow ?? thread.title;
        }
        if (activity?.currentToolLabel !== null && activity?.currentToolLabel !== undefined) {
          if (workingThread === null) {
            workingThread = thread;
            currentToolLabel = activity.currentToolLabel;
          }
        } else if (
          thread.status === "preparing" ||
          thread.status === "starting" ||
          activity?.thinking === true
        ) {
          if (thinkingThread === null) thinkingThread = thread;
        } else if (thread.status === "running" || thread.activeRunId !== null) {
          if (workingThread === null) workingThread = thread;
        }
        activeModelLabel = activity?.activeModelLabel ?? formatModelLabel(thread.modelSelection);
      } else if (thread.status === "failed" && failedThread === null) {
        failedThread = thread;
      }
    }

    const pendingNeedsYouCount = pendingRequestCount + (needsYouCount?.total ?? 0);
    const hasFailureAlert = (needsYouCount?.failureAlert ?? 0) > 0;
    const blockedReason =
      overlay?.blockedReason ??
      failedThread?.lastError ??
      (hasFailureAlert ? "Action required in Needs You." : null);

    let state: AgyBotPresenceState = "idle";
    let focusThread: OrchestrationV2ThreadShell | null = null;
    if (waitingApprovalThread !== null || (needsYouCount?.approval ?? 0) > 0) {
      state = "waiting_approval";
      focusThread = waitingApprovalThread ?? liveThreads[0] ?? null;
    } else if (routineThread !== null || overlay?.activeRoutineId != null) {
      state = "running_routine";
      focusThread = routineThread ?? liveThreads[0] ?? null;
      if (activeRoutineId === null && overlay?.activeRoutineId != null) {
        activeRoutineId = overlay.activeRoutineId;
        activeRoutineName = overlay.activeRoutineName;
      }
    } else if (workingThread !== null) {
      state = "working";
      focusThread = workingThread;
    } else if (thinkingThread !== null) {
      state = "thinking";
      focusThread = thinkingThread;
    } else if (activeSwarmIds.length > 0 && liveThreads.some((t) => t.activeRunId !== null)) {
      state = "working";
      focusThread = liveThreads.find((t) => t.activeRunId !== null) ?? null;
    } else if (overlay?.blockedReason != null || failedThread !== null || hasFailureAlert) {
      state = "blocked";
      focusThread = failedThread ?? liveThreads[0] ?? null;
    }

    if (focusThread !== null && activeModelLabel === null) {
      activeModelLabel = formatModelLabel(focusThread.modelSelection);
    }

    return {
      botId: bot.id,
      state,
      currentTaskTitle: state === "idle" ? null : focusThread?.title.trim() || null,
      currentToolLabel:
        state === "working" || state === "running_routine" ? currentToolLabel : null,
      progressPercent: null,
      activeRoutineId: state === "running_routine" ? activeRoutineId : null,
      activeRoutineName: state === "running_routine" ? activeRoutineName : null,
      activeSwarmIds,
      activeThreadId: focusThread?.id ?? null,
      paused,
      pendingNeedsYouCount,
      activeModelLabel,
      failoverActive: overlay?.failoverActive === true,
      blockedReason: state === "blocked" ? blockedReason : null,
      lastActivityAt: latestActivityIso,
    } satisfies AgyBotPresenceEntry;
  });

  const recomputeBot = Effect.fn("AgyBotPresenceService.recomputeBot")(function* (botId: BotId) {
    const bot = (yield* Ref.get(botsByIdRef)).get(botId);
    if (bot === undefined || bot.archivedAt !== null) return;

    const trackedThreads = (yield* Ref.get(botThreadsRef)).get(botId);
    const ownedThreadIds = new Set<ThreadId>(trackedThreads ?? []);
    if (bot.mainThreadId !== null) {
      ownedThreadIds.add(bot.mainThreadId);
    }

    const ownedThreads: Array<OrchestrationV2ThreadShell> = [];
    for (const id of ownedThreadIds) {
      const shell = yield* projections.getThreadShell(id).pipe(Effect.orElseSucceed(() => null));
      if (shell !== null) ownedThreads.push(shell);
    }

    const threadActivities = yield* Ref.get(threadActivityRef);
    const overlay = (yield* Ref.get(overlayRef)).get(botId);
    const needsYouCount = yield* loadOpenNeedsYouCountForBot(botId);
    const swarmsByThread = yield* Ref.get(swarmsByThreadRef);
    const boundSwarms = yield* loadBoundSwarmsForBot(botId);

    const entry = yield* computeBotPresence(
      bot,
      ownedThreads,
      threadActivities,
      overlay,
      needsYouCount,
      swarmsByThread,
      boundSwarms,
    );

    const changed = yield* Ref.modify(snapshotRef, (current) => {
      const prev = current.get(botId);
      if (prev !== undefined && presenceEntriesEqual(prev, entry)) {
        return [false, current] as const;
      }
      const next = new Map(current);
      next.set(botId, entry);
      return [true, next] as const;
    });
    if (changed) {
      yield* notifySubscribers();
    }
  });

  const recomputeAll = Effect.fn("AgyBotPresenceService.recomputeAll")(function* () {
    const botRecords = yield* bots
      .list({ includeArchived: false })
      .pipe(Effect.orElseSucceed(() => null as ReadonlyArray<BotRecord> | null));
    if (botRecords === null) return;

    const activeThreadEntries = yield* projections
      .listActiveThreads()
      .pipe(Effect.orElseSucceed(() => [] as ReadonlyArray<ProjectionStore.ActiveThreadListEntry>));

    const nextBotsById = new Map<BotId, BotRecord>();
    const botByMainThread = new Map<ThreadId, BotId>();
    const nextBotThreads = new Map<BotId, Set<ThreadId>>();
    const nextThreadOwnerCache = new Map<ThreadId, BotId | null>();

    for (const bot of botRecords) {
      nextBotsById.set(bot.id, bot);
      const threadSet = new Set<ThreadId>();
      if (bot.mainThreadId !== null) {
        botByMainThread.set(bot.mainThreadId, bot.id);
        threadSet.add(bot.mainThreadId);
        nextThreadOwnerCache.set(bot.mainThreadId, bot.id);
      }
      nextBotThreads.set(bot.id, threadSet);
    }

    // Resolve thread ownership in-memory from active-thread lineage to avoid N+1 SQL scans on non-bot threads.
    const entryById = new Map<ThreadId, ProjectionStore.ActiveThreadListEntry>();
    for (const entry of activeThreadEntries) {
      entryById.set(entry.id, entry);
    }

    const resolveEntryOwnerInMemory = (
      entry: ProjectionStore.ActiveThreadListEntry,
    ): { readonly resolved: boolean; readonly botId: BotId | null } => {
      let current: ProjectionStore.ActiveThreadListEntry | undefined = entry;
      for (let depth = 0; current !== undefined && depth < MAX_LINEAGE_DEPTH; depth += 1) {
        const direct = botByMainThread.get(current.id);
        if (direct !== undefined) {
          return { resolved: true, botId: direct };
        }
        const lineage = current.lineage as
          | {
              readonly relationshipToParent?: string | null;
              readonly parentThreadId?: ThreadId | null;
            }
          | undefined;
        const parentId =
          lineage?.relationshipToParent === "subagent" ? (lineage.parentThreadId ?? null) : null;
        if (parentId === null) {
          return { resolved: true, botId: null };
        }
        const parent = entryById.get(parentId);
        if (parent === undefined) {
          return { resolved: false, botId: null };
        }
        current = parent;
      }
      return { resolved: true, botId: null };
    };

    for (const entry of activeThreadEntries) {
      const inMemory = resolveEntryOwnerInMemory(entry);
      let ownerId = inMemory.botId;
      if (!inMemory.resolved) {
        const owner = yield* bots.threadOwner(entry.id).pipe(Effect.orElseSucceed(() => null));
        ownerId = owner !== null && owner.archivedAt === null ? owner.id : null;
      }
      if (nextThreadOwnerCache.size < MAX_THREAD_OWNER_CACHE_SIZE || ownerId !== null) {
        nextThreadOwnerCache.set(entry.id, ownerId);
      }
      if (ownerId !== null) {
        nextBotThreads.get(ownerId)?.add(entry.id);
      }
    }

    const botOwnedThreadIds = new Set<ThreadId>();
    for (const set of nextBotThreads.values()) {
      for (const id of set) botOwnedThreadIds.add(id);
    }

    const threadById = new Map<ThreadId, OrchestrationV2ThreadShell>();
    for (const id of botOwnedThreadIds) {
      const shell = yield* projections.getThreadShell(id).pipe(Effect.orElseSucceed(() => null));
      if (shell !== null) threadById.set(shell.id, shell);
    }

    const threadActivities = yield* Ref.get(threadActivityRef);
    const overlays = yield* Ref.get(overlayRef);
    const needsYouCounts = yield* loadOpenNeedsYouCounts();
    const swarmsByThread = yield* resolveActiveSwarmsByThread();
    const boundSwarmsByBot = yield* loadSwarmBindingsByBot();

    yield* Ref.set(botsByIdRef, nextBotsById);
    yield* Ref.set(threadOwnerCacheRef, nextThreadOwnerCache);
    yield* Ref.set(botThreadsRef, nextBotThreads);
    yield* Ref.set(swarmsByThreadRef, swarmsByThread);

    const nextMap = new Map<BotId, AgyBotPresenceEntry>();
    for (const bot of botRecords) {
      const owned: Array<OrchestrationV2ThreadShell> = [];
      for (const tid of nextBotThreads.get(bot.id) ?? []) {
        const shell = threadById.get(tid);
        if (shell !== undefined) owned.push(shell);
      }
      const entry = yield* computeBotPresence(
        bot,
        owned,
        threadActivities,
        overlays.get(bot.id),
        needsYouCounts.get(bot.id),
        swarmsByThread,
        boundSwarmsByBot.get(bot.id),
      );
      nextMap.set(bot.id, entry);
    }

    const previous = yield* Ref.getAndSet(snapshotRef, nextMap);
    let changed = previous.size !== nextMap.size;
    if (!changed) {
      for (const [id, entry] of nextMap) {
        const prev = previous.get(id);
        if (prev === undefined || !presenceEntriesEqual(prev, entry)) {
          changed = true;
          break;
        }
      }
    }
    if (changed) {
      yield* notifySubscribers();
    }
  });

  const scheduleBotRecompute = Effect.fnUntraced(function* (botId: BotId) {
    yield* Ref.update(dirtyStateRef, (state) => {
      if (state.full || state.botIds.has(botId)) return state;
      const botIds = new Set(state.botIds);
      botIds.add(botId);
      return { ...state, botIds };
    });
    Queue.offerUnsafe(dirtyWakeQueue, undefined);
  });

  const scheduleFullRecompute = Effect.fnUntraced(function* () {
    yield* Ref.update(dirtyStateRef, (state) =>
      state.full ? state : { full: true, botIds: new Set<BotId>() },
    );
    Queue.offerUnsafe(dirtyWakeQueue, undefined);
  });

  const drainDirtyRecomputes = Effect.gen(function* () {
    for (;;) {
      yield* Queue.take(dirtyWakeQueue);
      for (;;) {
        const batch = yield* Ref.getAndSet(dirtyStateRef, {
          full: false,
          botIds: new Set<BotId>(),
        });
        if (batch.full) {
          yield* recomputeAll().pipe(Effect.ignoreCause);
        } else if (batch.botIds.size > 0) {
          for (const botId of batch.botIds) {
            yield* recomputeBot(botId).pipe(Effect.ignoreCause);
          }
        } else {
          break;
        }
        if (recomputeCoalesceMs > 0) {
          yield* Effect.sleep(Duration.millis(recomputeCoalesceMs));
        }
        yield* Queue.clear(dirtyWakeQueue);
        const remaining = yield* Ref.get(dirtyStateRef);
        if (!remaining.full && remaining.botIds.size === 0) break;
      }
    }
  });

  const handleDomainEvent = Effect.fnUntraced(function* (event: OrchestrationV2DomainEvent) {
    const occurredIso = DateTime.formatIso(event.occurredAt);
    if (event.type === "turn-item.updated") {
      const item = event.payload;
      const isReasoning = item.type === "reasoning";
      const isScheduledUserMsg = item.type === "user_message" && item.scheduledTaskId !== undefined;
      const toolLabel = isReasoning || isScheduledUserMsg ? null : labelForTurnItem(item);
      // Ignore noisy assistant_message / error / plan / usage chunks that cannot affect presence.
      if (!isReasoning && !isScheduledUserMsg && toolLabel === null) {
        return;
      }

      const botId = yield* resolveThreadOwner(event.threadId);
      if (botId === null) return;

      const isLiveItem = item.status === "pending" || item.status === "running";
      const activityChanged = yield* Ref.modify(threadActivityRef, (current) => {
        const prev = current.get(event.threadId);
        const base: LiveThreadActivity = prev ?? {
          currentToolLabel: null,
          thinking: false,
          activeRoutineId: null,
          activeRoutineName: null,
          activeModelLabel: null,
          lastEventAt: occurredIso,
        };
        let nextActivity: LiveThreadActivity;
        if (isReasoning) {
          nextActivity = {
            ...base,
            thinking: isLiveItem || item.streaming,
            lastEventAt: occurredIso,
          };
        } else if (isScheduledUserMsg) {
          nextActivity = {
            ...base,
            activeRoutineId: item.scheduledTaskId ?? null,
            activeRoutineName: item.title?.trim() || "Scheduled routine",
            lastEventAt: occurredIso,
          };
        } else {
          nextActivity = {
            ...base,
            currentToolLabel: isLiveItem ? toolLabel : null,
            thinking: isLiveItem ? false : base.thinking,
            lastEventAt: occurredIso,
          };
        }

        if (
          prev !== undefined &&
          prev.currentToolLabel === nextActivity.currentToolLabel &&
          prev.thinking === nextActivity.thinking &&
          prev.activeRoutineId === nextActivity.activeRoutineId &&
          prev.activeRoutineName === nextActivity.activeRoutineName
        ) {
          return [false, current] as const;
        }
        const next = new Map(current);
        next.set(event.threadId, nextActivity);
        return [true, next] as const;
      });
      if (!activityChanged) return;
      yield* scheduleBotRecompute(botId);
      return;
    }

    if (event.type === "run.created" || event.type === "run.updated") {
      const botId = yield* resolveThreadOwner(event.threadId);
      if (botId === null) return;

      const run = event.payload;
      const terminal =
        run.status === "completed" ||
        run.status === "failed" ||
        run.status === "interrupted" ||
        run.status === "cancelled" ||
        run.status === "rolled_back";
      yield* Ref.update(threadActivityRef, (current) => {
        const next = new Map(current);
        if (terminal) {
          next.delete(event.threadId);
        } else {
          const prev = next.get(event.threadId);
          next.set(event.threadId, {
            currentToolLabel: prev?.currentToolLabel ?? null,
            thinking:
              run.status === "preparing" || run.status === "starting" || prev?.thinking === true,
            activeRoutineId: prev?.activeRoutineId ?? null,
            activeRoutineName: prev?.activeRoutineName ?? null,
            activeModelLabel: formatModelLabel(run.modelSelection),
            lastEventAt: occurredIso,
          });
        }
        return next;
      });
      if (!terminal) {
        yield* clearOverlayBlockedReason(botId);
      }
      yield* scheduleBotRecompute(botId);
      return;
    }

    if (event.type === "thread.created" || event.type === "thread.unarchived") {
      yield* Ref.update(threadOwnerCacheRef, (current) => {
        if (!current.has(event.threadId)) return current;
        const next = new Map(current);
        next.delete(event.threadId);
        return next;
      });
      const botId = yield* resolveThreadOwner(event.threadId);
      if (botId === null) return;
      yield* scheduleBotRecompute(botId);
      return;
    }

    if (event.type === "thread.deleted" || event.type === "thread.archived") {
      const botId = yield* resolveThreadOwner(event.threadId);
      yield* Ref.update(threadActivityRef, (current) => {
        if (!current.has(event.threadId)) return current;
        const next = new Map(current);
        next.delete(event.threadId);
        return next;
      });
      yield* Ref.update(threadOwnerCacheRef, (current) => {
        if (!current.has(event.threadId)) return current;
        const next = new Map(current);
        next.delete(event.threadId);
        return next;
      });
      if (botId !== null) {
        yield* Ref.update(botThreadsRef, (current) => {
          const set = current.get(botId);
          if (set === undefined || !set.has(event.threadId)) return current;
          const next = new Map(current);
          const nextSet = new Set(set);
          nextSet.delete(event.threadId);
          next.set(botId, nextSet);
          return next;
        });
        yield* scheduleBotRecompute(botId);
      }
      return;
    }

    const botId = yield* resolveThreadOwner(event.threadId);
    if (botId === null) return;
    yield* scheduleBotRecompute(botId);
  });

  const initSemaphore = yield* Semaphore.make(1);
  let initialized = false;
  const ensureInitialized: Effect.Effect<void> = Effect.suspend(() =>
    initialized
      ? Effect.void
      : initSemaphore.withPermits(1)(
          Effect.suspend(() =>
            initialized
              ? Effect.void
              : recomputeAll().pipe(
                  Effect.tap(() =>
                    Effect.sync(() => {
                      initialized = true;
                    }),
                  ),
                ),
          ),
        ),
  );

  // Defer initial presence scan off the boot critical path when ServerActivation is present;
  // isolated tests without ServerActivation initialize eagerly so immediate assertions see populated state.
  const activation = yield* ServerActivation;
  if (activation === undefined) {
    yield* ensureInitialized;
  } else {
    yield* forkParked(ensureInitialized.pipe(Effect.ignoreCause));
  }

  yield* forkParked(drainDirtyRecomputes.pipe(Effect.ignoreCause));

  const startAfterSequence = yield* Effect.suspend(() =>
    typeof eventSink.latestSequence === "function" ? eventSink.latestSequence() : Effect.undefined,
  ).pipe(Effect.catchCause(() => Effect.undefined));

  yield* forkParked(
    Stream.runForEach(
      eventSink.stream({
        eventTypes: PRESENCE_EVENT_TYPES,
        bounded: false,
        ...(startAfterSequence === undefined ? {} : { afterSequence: startAfterSequence }),
      }),
      (stored) => handleDomainEvent(stored.event).pipe(Effect.ignoreCause),
    ).pipe(Effect.ignoreCause),
  );

  const botChangesSub = yield* bots.subscribeBotChanges;
  yield* forkParked(
    Stream.fromSubscription(botChangesSub).pipe(
      Stream.runForEach(() => scheduleFullRecompute().pipe(Effect.ignoreCause)),
      Effect.ignoreCause,
    ),
  );

  const profileChangesSub = yield* profiles.subscribeChanges;
  yield* forkParked(
    Stream.fromSubscription(profileChangesSub).pipe(
      Stream.runForEach((botId) =>
        Effect.gen(function* () {
          const profile = yield* profiles.getProfile(botId).pipe(Effect.orElseSucceed(() => null));
          if (profile !== null && !profile.paused) {
            yield* clearOverlayBlockedReason(botId);
          }
          yield* scheduleBotRecompute(botId);
        }).pipe(Effect.ignoreCause),
      ),
      Effect.ignoreCause,
    ),
  );

  if (Option.isSome(agySwarmOption)) {
    yield* forkParked(
      agySwarmOption.value.activeChanges.pipe(
        Stream.runForEach(() => scheduleFullRecompute().pipe(Effect.ignoreCause)),
        Effect.ignoreCause,
      ),
    );
  }

  const getSnapshot = Effect.fn("AgyBotPresenceService.getSnapshot")(function* () {
    yield* ensureInitialized;
    const current = yield* Ref.get(snapshotRef);
    return [...current.values()];
  });

  const getPresence = Effect.fn("AgyBotPresenceService.getPresence")(function* (botId: BotId) {
    yield* ensureInitialized;
    const current = yield* Ref.get(snapshotRef);
    return current.get(botId) ?? null;
  });

  const setFailoverActive = Effect.fn("AgyBotPresenceService.setFailoverActive")(function* (
    botId: BotId,
    active: boolean,
    activeModelLabel?: string | null,
  ) {
    yield* Ref.update(overlayRef, (current) => {
      const next = new Map(current);
      const prev = next.get(botId) ?? {
        failoverActive: false,
        failoverModelLabel: null,
        blockedReason: null,
        activeRoutineId: null,
        activeRoutineName: null,
      };
      next.set(botId, {
        ...prev,
        failoverActive: active,
        failoverModelLabel:
          activeModelLabel === undefined
            ? active
              ? prev.failoverModelLabel
              : null
            : activeModelLabel,
      });
      return next;
    });
    yield* recomputeBot(botId);
  });

  const setBlockedReason = Effect.fn("AgyBotPresenceService.setBlockedReason")(function* (
    botId: BotId,
    reason: string | null,
  ) {
    yield* Ref.update(overlayRef, (current) => {
      const next = new Map(current);
      const prev = next.get(botId) ?? {
        failoverActive: false,
        failoverModelLabel: null,
        blockedReason: null,
        activeRoutineId: null,
        activeRoutineName: null,
      };
      next.set(botId, { ...prev, blockedReason: reason });
      return next;
    });
    yield* recomputeBot(botId);
  });

  const setActiveRoutine = Effect.fn("AgyBotPresenceService.setActiveRoutine")(function* (
    botId: BotId,
    routine: { readonly id: string; readonly name: string } | null,
  ) {
    yield* Ref.update(overlayRef, (current) => {
      const next = new Map(current);
      const prev = next.get(botId) ?? {
        failoverActive: false,
        failoverModelLabel: null,
        blockedReason: null,
        activeRoutineId: null,
        activeRoutineName: null,
      };
      next.set(botId, {
        ...prev,
        activeRoutineId: routine?.id ?? null,
        activeRoutineName: routine?.name ?? null,
      });
      return next;
    });
    yield* recomputeBot(botId);
  });

  const streamDeltas = (): Stream.Stream<AgyBotPresenceDelta> =>
    Stream.unwrap(
      Effect.gen(function* () {
        const wakeQueue = yield* Queue.sliding<void>(1);
        yield* Ref.update(subscribersRef, (current) => {
          const next = new Set(current);
          next.add(wakeQueue);
          return next;
        });
        yield* Effect.addFinalizer(() =>
          Ref.update(subscribersRef, (current) => {
            const next = new Set(current);
            next.delete(wakeQueue);
            return next;
          }).pipe(Effect.andThen(Queue.shutdown(wakeQueue))),
        );

        yield* ensureInitialized;
        const initialMap = yield* Ref.get(snapshotRef);
        const initialEntries = [...initialMap.values()];
        const initialFrame: AgyBotPresenceDelta = {
          fullSnapshot: true,
          entries: initialEntries,
          removedBotIds: [],
        };

        const updates = Stream.unfold(new Map<BotId, AgyBotPresenceEntry>(initialMap), (lastSent) =>
          Effect.gen(function* () {
            for (;;) {
              yield* Queue.take(wakeQueue);
              if (coalesceMs > 0) {
                yield* Effect.sleep(Duration.millis(coalesceMs));
              }
              yield* Queue.clear(wakeQueue);

              const currentMap = yield* Ref.get(snapshotRef);
              const changedEntries: Array<AgyBotPresenceEntry> = [];
              for (const [botId, entry] of currentMap) {
                const prev = lastSent.get(botId);
                if (prev === undefined || !presenceEntriesEqual(prev, entry)) {
                  changedEntries.push(entry);
                }
              }
              const removedBotIds: Array<BotId> = [];
              for (const botId of lastSent.keys()) {
                if (!currentMap.has(botId)) {
                  removedBotIds.push(botId);
                }
              }

              if (changedEntries.length === 0 && removedBotIds.length === 0) {
                continue;
              }
              const nextSent = new Map(currentMap);
              const delta: AgyBotPresenceDelta = {
                fullSnapshot: false,
                entries: changedEntries,
                removedBotIds,
              };
              return [delta, nextSent] as const;
            }
          }),
        );

        return Stream.concat(Stream.succeed(initialFrame), updates);
      }),
    );

  return AgyBotPresenceService.of({
    getSnapshot,
    getPresence,
    streamDeltas,
    setFailoverActive,
    setBlockedReason,
    setActiveRoutine,
    refreshBot: recomputeBot,
    refreshNow: recomputeAll,
  });
});

export const layer = Layer.effect(AgyBotPresenceService, make());
export const layerWithOptions = (options: AgyBotPresenceOptions) =>
  Layer.effect(AgyBotPresenceService, make(options));
