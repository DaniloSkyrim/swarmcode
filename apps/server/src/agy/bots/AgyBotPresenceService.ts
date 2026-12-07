import {
  type AgyBotBudgetStatus,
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
import * as Stream from "effect/Stream";

import * as BotService from "../../bots/BotService.ts";
import * as EventSink from "../../orchestration-v2/EventSink.ts";
import * as ProjectionStore from "../../orchestration-v2/ProjectionStore.ts";
import { forkParked } from "../../serverActivation.ts";
import * as AgyDatabase from "../AgyDatabase.ts";
import * as AgySwarm from "../swarm/AgySwarm.ts";
import * as AgyBotProfileService from "./AgyBotProfileService.ts";
import * as AgyBudgetStore from "./AgyBudgetStore.ts";

const AGY_PRESENCE_COALESCE_MS = 250;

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
}

export interface AgyBotPresenceOptions {
  readonly coalesceMs?: number;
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
    left.budgetStatus !== right.budgetStatus ||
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
    readonly refreshNow: () => Effect.Effect<void>;
  }
>()("t3/agy/bots/AgyBotPresenceService") {}

const make = Effect.fn("AgyBotPresenceService.make")(function* (options?: AgyBotPresenceOptions) {
  const coalesceMs = options?.coalesceMs ?? AGY_PRESENCE_COALESCE_MS;
  const eventSink = yield* EventSink.EventSinkV2;
  const projections = yield* ProjectionStore.ProjectionStoreV2;
  const bots = yield* BotService.BotService;
  const profiles = yield* AgyBotProfileService.AgyBotProfileService;
  const budgets = yield* AgyBudgetStore.AgyBudgetStore;
  const agySwarmOption = yield* Effect.serviceOption(AgySwarm.AgySwarm);
  const agyDbOption = yield* Effect.serviceOption(AgyDatabase.AgyDatabase);

  const threadActivityRef = yield* Ref.make<Map<ThreadId, LiveThreadActivity>>(new Map());
  const overlayRef = yield* Ref.make<Map<BotId, BotRuntimeOverlay>>(new Map());
  const snapshotRef = yield* Ref.make<Map<BotId, AgyBotPresenceEntry>>(new Map());
  const subscribersRef = yield* Ref.make<Set<Queue.Queue<void>>>(new Set());

  const notifySubscribers = Effect.fnUntraced(function* () {
    const queues = yield* Ref.get(subscribersRef);
    for (const queue of queues) {
      Queue.offerUnsafe(queue, undefined);
    }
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
    needsYouCount: { readonly total: number; readonly approval: number } | undefined,
    swarmsByThread: ReadonlyMap<ThreadId, Set<string>>,
    boundSwarms: ReadonlySet<string> | undefined,
  ) {
    const profile = yield* profiles.getProfile(bot.id).pipe(Effect.orElseSucceed(() => null));
    const usage = yield* budgets.getUsageSnapshot(bot.id).pipe(Effect.orElseSucceed(() => null));

    const paused = profile?.paused === true;
    const budgetStatus: AgyBotBudgetStatus = usage?.status ?? "ok";
    const budgetBlocks =
      budgetStatus === "exceeded" && profile !== null && profile.budget.onExceed !== "warn";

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
        pendingRequestCount += 1;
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
    const blockedReason =
      overlay?.blockedReason ??
      (budgetBlocks ? (usage?.exceededReason ?? "Operational budget exceeded.") : null) ??
      failedThread?.lastError ??
      null;

    let state: AgyBotPresenceState = "idle";
    let focusThread: OrchestrationV2ThreadShell | null = null;
    if (waitingApprovalThread !== null || (needsYouCount?.approval ?? 0) > 0) {
      state = "waiting_approval";
      focusThread = waitingApprovalThread ?? liveThreads[0] ?? null;
    } else if (
      overlay?.blockedReason != null ||
      budgetBlocks ||
      (failedThread !== null &&
        routineThread === null &&
        workingThread === null &&
        thinkingThread === null)
    ) {
      state = "blocked";
      focusThread = failedThread ?? liveThreads[0] ?? null;
    } else if (routineThread !== null) {
      state = "running_routine";
      focusThread = routineThread;
    } else if (workingThread !== null) {
      state = "working";
      focusThread = workingThread;
    } else if (thinkingThread !== null) {
      state = "thinking";
      focusThread = thinkingThread;
    } else if (activeSwarmIds.length > 0 && liveThreads.some((t) => t.activeRunId !== null)) {
      state = "working";
      focusThread = liveThreads.find((t) => t.activeRunId !== null) ?? null;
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
      budgetStatus,
      activeModelLabel,
      failoverActive: overlay?.failoverActive === true,
      blockedReason: state === "blocked" ? blockedReason : null,
      lastActivityAt: latestActivityIso,
    } satisfies AgyBotPresenceEntry;
  });

  const recomputeAll = Effect.fn("AgyBotPresenceService.recomputeAll")(function* () {
    const botRecords = yield* bots
      .list({ includeArchived: false })
      .pipe(Effect.orElseSucceed(() => [] as ReadonlyArray<BotRecord>));
    const activeThreadEntries = yield* projections
      .listActiveThreads()
      .pipe(Effect.orElseSucceed(() => [] as ReadonlyArray<ProjectionStore.ActiveThreadListEntry>));

    const ownedByBot = new Map<BotId, Array<OrchestrationV2ThreadShell>>();
    const threadIds = new Set<ThreadId>();
    for (const entry of activeThreadEntries) {
      threadIds.add(entry.id);
    }
    for (const bot of botRecords) {
      ownedByBot.set(bot.id, []);
      if (bot.mainThreadId !== null) {
        threadIds.add(bot.mainThreadId);
      }
    }

    const threadById = new Map<ThreadId, OrchestrationV2ThreadShell>();
    for (const id of threadIds) {
      const shell = yield* projections.getThreadShell(id).pipe(Effect.orElseSucceed(() => null));
      if (shell !== null) threadById.set(shell.id, shell);
    }

    for (const thread of threadById.values()) {
      const owner = yield* bots.threadOwner(thread.id).pipe(Effect.orElseSucceed(() => null));
      if (owner === null || owner.archivedAt !== null) continue;
      const list = ownedByBot.get(owner.id);
      if (list !== undefined) list.push(thread);
    }

    const threadActivities = yield* Ref.get(threadActivityRef);
    const overlays = yield* Ref.get(overlayRef);
    const needsYouCounts = yield* loadOpenNeedsYouCounts();
    const swarmsByThread = yield* resolveActiveSwarmsByThread();
    const boundSwarmsByBot = yield* loadSwarmBindingsByBot();

    const nextMap = new Map<BotId, AgyBotPresenceEntry>();
    for (const bot of botRecords) {
      const entry = yield* computeBotPresence(
        bot,
        ownedByBot.get(bot.id) ?? [],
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

  const handleDomainEvent = Effect.fnUntraced(function* (event: OrchestrationV2DomainEvent) {
    const occurredIso = DateTime.formatIso(event.occurredAt);
    if (event.type === "turn-item.updated") {
      const item = event.payload;
      const isLiveItem = item.status === "pending" || item.status === "running";
      yield* Ref.update(threadActivityRef, (current) => {
        const next = new Map(current);
        const prev = next.get(event.threadId) ?? {
          currentToolLabel: null,
          thinking: false,
          activeRoutineId: null,
          activeRoutineName: null,
          activeModelLabel: null,
          lastEventAt: occurredIso,
        };
        if (item.type === "reasoning") {
          next.set(event.threadId, {
            ...prev,
            thinking: isLiveItem || item.streaming,
            lastEventAt: occurredIso,
          });
        } else if (item.type === "user_message" && item.scheduledTaskId !== undefined) {
          next.set(event.threadId, {
            ...prev,
            activeRoutineId: item.scheduledTaskId,
            activeRoutineName: item.title?.trim() || "Scheduled routine",
            lastEventAt: occurredIso,
          });
        } else {
          const label = labelForTurnItem(item);
          if (label !== null) {
            next.set(event.threadId, {
              ...prev,
              currentToolLabel: isLiveItem ? label : null,
              thinking: isLiveItem ? false : prev.thinking,
              lastEventAt: occurredIso,
            });
          }
        }
        return next;
      });
    } else if (event.type === "run.created" || event.type === "run.updated") {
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
    } else if (event.type === "thread.deleted" || event.type === "thread.archived") {
      yield* Ref.update(threadActivityRef, (current) => {
        if (!current.has(event.threadId)) return current;
        const next = new Map(current);
        next.delete(event.threadId);
        return next;
      });
    }
    yield* recomputeAll();
  });

  // Initial computation before background listeners attach.
  yield* recomputeAll();

  yield* forkParked(
    Stream.runForEach(
      eventSink.stream({ eventTypes: PRESENCE_EVENT_TYPES, bounded: false }),
      (stored) => handleDomainEvent(stored.event).pipe(Effect.ignoreCause),
    ).pipe(Effect.ignoreCause),
  );

  const botChangesSub = yield* bots.subscribeBotChanges;
  yield* forkParked(
    Stream.fromSubscription(botChangesSub).pipe(
      Stream.runForEach(() => recomputeAll().pipe(Effect.ignoreCause)),
      Effect.ignoreCause,
    ),
  );

  const profileChangesSub = yield* profiles.subscribeChanges;
  yield* forkParked(
    Stream.fromSubscription(profileChangesSub).pipe(
      Stream.runForEach(() => recomputeAll().pipe(Effect.ignoreCause)),
      Effect.ignoreCause,
    ),
  );

  const budgetChangesSub = yield* budgets.subscribeChanges;
  yield* forkParked(
    Stream.fromSubscription(budgetChangesSub).pipe(
      Stream.runForEach(() => recomputeAll().pipe(Effect.ignoreCause)),
      Effect.ignoreCause,
    ),
  );

  if (Option.isSome(agySwarmOption)) {
    yield* forkParked(
      agySwarmOption.value.activeChanges.pipe(
        Stream.runForEach(() => recomputeAll().pipe(Effect.ignoreCause)),
        Effect.ignoreCause,
      ),
    );
  }

  const getSnapshot = Effect.fn("AgyBotPresenceService.getSnapshot")(function* () {
    const current = yield* Ref.get(snapshotRef);
    return [...current.values()];
  });

  const getPresence = Effect.fn("AgyBotPresenceService.getPresence")(function* (botId: BotId) {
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
    yield* recomputeAll();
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
      };
      next.set(botId, { ...prev, blockedReason: reason });
      return next;
    });
    yield* recomputeAll();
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
    refreshNow: recomputeAll,
  });
});

export const layer = Layer.effect(AgyBotPresenceService, make());
export const layerWithOptions = (options: AgyBotPresenceOptions) =>
  Layer.effect(AgyBotPresenceService, make(options));
