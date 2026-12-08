import {
  ANTIGRAVITY_AUTO_COMPACT_MESSAGE_ID_PREFIX,
  CommandId,
  IDLE_COMPACTION_TEXT,
  isListedThreadLineage,
  MessageId,
  ProviderInstanceId,
  resolveAntigravityContextSettings,
  resolveIdleCompaction,
  resolveProjectProviderInstanceEnabled,
  type ProviderThreadId,
  type RunId,
  type ThreadId,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as FiberMap from "effect/FiberMap";
import * as Stream from "effect/Stream";

import { forkParked } from "../serverActivation.ts";
import * as ServerSettings from "../serverSettings.ts";
import {
  ANTIGRAVITY_AUTO_COMPACT_COOLDOWN_MS,
  evaluateAntigravityAutoCompact,
  idleCompactionWindow,
  shouldSkipAntigravityAutoCompactForCooldown,
  type AntigravityAutoCompactRecord,
} from "./IdleCompaction.ts";
import * as Orchestrator from "./Orchestrator.ts";
import * as ProjectionStore from "./ProjectionStore.ts";

// Max cache window is 1h on subscriptions; scan slightly wider on startup to catch warm threads.
const STARTUP_RECOVERY_WINDOW_MS = 65 * 60_000;
const MAX_STARTUP_RECOVERY_THREADS = 64;

/**
 * Beta: when a run completes on a Claude instance set to compact before the
 * cache expires, waits until shortly before its prompt cache expires and sends
 * `/compact` as a visible T3 Code turn. Startup recovery re-arms warm threads
 * whose cache has not expired yet.
 */
export const make = Effect.gen(function* () {
  const orchestrator = yield* Orchestrator.OrchestratorV2;
  const projections = yield* ProjectionStore.ProjectionStoreV2;
  const settings = yield* ServerSettings.ServerSettingsService;
  const lastAntigravityAutoCompact = new Map<ProviderThreadId, AntigravityAutoCompactRecord>();

  const recordAntigravityAutoCompact = (
    providerThreadId: ProviderThreadId,
    record: AntigravityAutoCompactRecord,
  ) => {
    lastAntigravityAutoCompact.delete(providerThreadId);
    lastAntigravityAutoCompact.set(providerThreadId, record);
    if (lastAntigravityAutoCompact.size > 256) {
      for (const [id, entry] of lastAntigravityAutoCompact) {
        if (record.timestampMs - entry.timestampMs >= ANTIGRAVITY_AUTO_COMPACT_COOLDOWN_MS) {
          lastAntigravityAutoCompact.delete(id);
        }
      }
      while (lastAntigravityAutoCompact.size > 256) {
        const oldest = lastAntigravityAutoCompact.keys().next().value;
        if (oldest === undefined) break;
        lastAntigravityAutoCompact.delete(oldest);
      }
    }
  };

  const compactWhenDue = Effect.fn("IdleCompactionService.compactWhenDue")(
    function* (threadId: ThreadId, completedRunId: RunId) {
      let runId = completedRunId;
      // Loops after the wait or a retarget: the thread may have moved on.
      while (true) {
        const current = yield* settings.getSettings;
        const thread = yield* projections.getThread(threadId);
        const antigravityInstance = Object.hasOwn(
          current.providerInstances,
          thread.providerInstanceId,
        )
          ? current.providerInstances[thread.providerInstanceId]?.driver === "antigravity"
          : thread.providerInstanceId === "antigravity";
        if (antigravityInstance) {
          const initialContextSettings = resolveAntigravityContextSettings(
            current,
            thread.providerInstanceId,
          );
          if (
            initialContextSettings.autoCompactWindow === undefined ||
            !resolveProjectProviderInstanceEnabled(
              current,
              thread.projectId,
              thread.providerInstanceId,
            ) ||
            thread.activeProviderThreadId === null
          ) {
            return;
          }
          const activeProviderThreadIds = [thread.activeProviderThreadId];
          const records = yield* projections.getThreadRecords(
            threadId,
            [
              "runs",
              "messages",
              "providerThreads",
              "providerTurns",
              "runtimeRequests",
              "turnItems",
              "contextTransfers",
            ],
            {
              messageRunIds: [runId],
              turnItemStatuses: ["pending", "running", "waiting"],
              runStatuses: ["preparing", "queued", "starting", "running", "waiting", "rolled_back"],
              includeLatestRun: true,
              providerThreadIds: activeProviderThreadIds,
              providerTurnThreadIds: activeProviderThreadIds,
              latestProviderTurnUsageOnly: true,
              runtimeRequestStatuses: ["pending"],
              contextTransferStatuses: ["pending"],
            },
          );
          const latestInstanceId = records.thread.providerInstanceId;
          const stillAntigravity = Object.hasOwn(current.providerInstances, latestInstanceId)
            ? current.providerInstances[latestInstanceId]?.driver === "antigravity"
            : latestInstanceId === "antigravity";
          if (!stillAntigravity) return;
          const resolvedContextSettings = resolveAntigravityContextSettings(
            current,
            latestInstanceId,
          );
          if (
            resolvedContextSettings.autoCompactWindow === undefined ||
            !resolveProjectProviderInstanceEnabled(
              current,
              records.thread.projectId,
              latestInstanceId,
            )
          ) {
            return;
          }
          const nowMs = DateTime.toEpochMillis(yield* DateTime.now);
          const decision = evaluateAntigravityAutoCompact(records, {
            nowMs,
            completedRunId: runId,
            autoCompactWindow: resolvedContextSettings.autoCompactWindow,
            maxContextWindow: resolvedContextSettings.maxContextWindow,
          });
          if (decision.status === "below_threshold") {
            lastAntigravityAutoCompact.delete(decision.providerThreadId);
            return;
          }
          if (decision.status !== "compact") {
            return;
          }
          if (
            shouldSkipAntigravityAutoCompactForCooldown(
              lastAntigravityAutoCompact.get(decision.providerThreadId),
              { usedTokens: decision.usedTokens, nowMs },
            )
          ) {
            return;
          }
          const dispatchResult = yield* orchestrator.dispatch({
            type: "message.dispatch",
            commandId: CommandId.make(
              `server:antigravity-auto-compact:${threadId}:${decision.runId}`,
            ),
            messageId: MessageId.make(
              `${ANTIGRAVITY_AUTO_COMPACT_MESSAGE_ID_PREFIX}${threadId}:${decision.runId}`,
            ),
            threadId,
            text: IDLE_COMPACTION_TEXT,
            attachments: [],
            createdBy: "agent",
            creationSource: "server",
            dispatchMode: { type: "start_immediately" },
          });
          // Orchestrator drops server auto-compaction atomically if the thread became busy; only
          // arm the anti-loop cooldown when a compaction run was actually created.
          if (dispatchResult.storedEvents.some((stored) => stored.event.type === "run.created")) {
            recordAntigravityAutoCompact(decision.providerThreadId, {
              usedTokens: decision.usedTokens,
              timestampMs: nowMs,
            });
          }
          return;
        }
        const claudeInstance = Object.hasOwn(current.providerInstances, thread.providerInstanceId)
          ? current.providerInstances[thread.providerInstanceId]?.driver === "claudeAgent"
          : thread.providerInstanceId === "claudeAgent";
        if (
          !claudeInstance ||
          resolveIdleCompaction(current, thread.providerInstanceId) !== "beforeCacheExpires" ||
          !resolveProjectProviderInstanceEnabled(
            current,
            thread.projectId,
            thread.providerInstanceId,
          )
        )
          return;
        const activeProviderThreadIds =
          thread.activeProviderThreadId === null ? [] : [thread.activeProviderThreadId];
        const records = yield* projections.getThreadRecords(
          threadId,
          [
            "runs",
            "messages",
            "providerThreads",
            "providerTurns",
            "runtimeRequests",
            "turnItems",
            "contextTransfers",
          ],
          {
            messageRunIds: [runId],
            turnItemStatuses: ["pending", "running", "waiting"],
            // The latest run, active runs that hold background work, and rolled-back runs whose
            // items it ignores.
            runStatuses: ["preparing", "starting", "running", "rolled_back"],
            includeLatestRun: true,
            // Without an active provider thread there is no session to compact.
            providerThreadIds: activeProviderThreadIds,
            providerTurnThreadIds: activeProviderThreadIds,
            latestProviderTurnUsageOnly: true,
            runtimeRequestStatuses: ["pending"],
            contextTransferStatuses: ["pending"],
          },
        );
        if (
          resolveIdleCompaction(current, records.thread.providerInstanceId) !==
            "beforeCacheExpires" ||
          !resolveProjectProviderInstanceEnabled(
            current,
            records.thread.projectId,
            records.thread.providerInstanceId,
          )
        )
          return;
        const latestRun = records.runs
          .filter((run) => run.status !== "cancelled" || run.startedAt !== null)
          .reduce<(typeof records.runs)[number] | undefined>(
            (latest, run) => (latest === undefined || run.ordinal > latest.ordinal ? run : latest),
            undefined,
          );
        // A late update for an earlier run replaced the latest run's timer, so take it over.
        if (latestRun?.status === "completed" && latestRun.id !== runId) {
          runId = latestRun.id;
          continue;
        }
        const nowMs = DateTime.toEpochMillis(yield* DateTime.now);
        const latestTurnUsage = records.providerTurns
          .filter((turn) => turn.tokenUsage !== undefined)
          .map((turn) => turn.tokenUsage!)
          .toSorted((left, right) => Date.parse(right.updatedAt) - Date.parse(left.updatedAt))[0];
        // A 100%-cache-read turn omits promptCacheExpiresAt; fetch earlier turns' TTLs to infer expiry.
        const recordsForWindow =
          activeProviderThreadIds.length > 0 &&
          latestTurnUsage !== undefined &&
          latestTurnUsage.promptCacheExpiresAt === undefined &&
          (latestTurnUsage.cachedInputTokens ?? 0) > 0
            ? {
                ...records,
                providerTurns: (yield* projections.getThreadRecords(threadId, ["providerTurns"], {
                  providerTurnThreadIds: activeProviderThreadIds,
                })).providerTurns,
              }
            : records;
        const window = idleCompactionWindow(recordsForWindow, nowMs);
        if (window?.runId !== runId) return;
        if (nowMs < window.startMs) {
          yield* Effect.sleep(Duration.millis(window.startMs - nowMs));
          continue;
        }
        yield* orchestrator.dispatch({
          type: "message.dispatch",
          // One compaction per completed run, even across duplicate events.
          commandId: CommandId.make(`server:idle-compact:${threadId}:${runId}`),
          messageId: MessageId.make(`idle-compact:${threadId}:${runId}`),
          threadId,
          text: IDLE_COMPACTION_TEXT,
          attachments: [],
          createdBy: "agent",
          creationSource: "server",
          idleCompaction: "beforeCacheExpires",
          dispatchMode: { type: "start_immediately" },
        });
        return;
      }
    },
    (effect, threadId) =>
      effect.pipe(
        Effect.catch((cause) => Effect.logWarning("idle compaction skipped", { threadId, cause })),
      ),
  );

  const recoverTimersOnStartup = Effect.fn("IdleCompactionService.recoverTimersOnStartup")(
    function* (timers: FiberMap.FiberMap<ThreadId>) {
      const current = yield* settings.getSettings;
      const anyClaudeBeforeCacheExpires =
        current.idleCompaction === "beforeCacheExpires" ||
        Object.entries(current.providerInstances).some(
          ([instanceId, instance]) =>
            instance.driver === "claudeAgent" &&
            resolveIdleCompaction(current, ProviderInstanceId.make(instanceId)) ===
              "beforeCacheExpires",
        );
      if (!anyClaudeBeforeCacheExpires) return;
      const nowMs = DateTime.toEpochMillis(yield* DateTime.now);
      const cutoffMs = nowMs - STARTUP_RECOVERY_WINDOW_MS;
      const activeThreads = yield* projections
        .listActiveThreads()
        .pipe(Effect.catchCause(() => Effect.succeed([])));
      const candidates = activeThreads
        .filter(
          (entry) =>
            entry.settledAt === null &&
            entry.settledOverride !== "settled" &&
            (entry.snoozedUntil == null || DateTime.toEpochMillis(entry.snoozedUntil) <= nowMs) &&
            isListedThreadLineage(entry.lineage) &&
            DateTime.toEpochMillis(entry.updatedAt) >= cutoffMs,
        )
        .toSorted(
          (left, right) =>
            DateTime.toEpochMillis(right.updatedAt) - DateTime.toEpochMillis(left.updatedAt),
        )
        .slice(0, MAX_STARTUP_RECOVERY_THREADS);
      for (const candidate of candidates) {
        if (yield* FiberMap.has(timers, candidate.id)) continue;
        const thread = yield* projections
          .getThread(candidate.id)
          .pipe(Effect.catchCause(() => Effect.succeed(null)));
        if (thread === null || thread.activeProviderThreadId === null) continue;
        const claudeInstance = Object.hasOwn(current.providerInstances, thread.providerInstanceId)
          ? current.providerInstances[thread.providerInstanceId]?.driver === "claudeAgent"
          : thread.providerInstanceId === "claudeAgent";
        if (
          !claudeInstance ||
          resolveIdleCompaction(current, thread.providerInstanceId) !== "beforeCacheExpires" ||
          !resolveProjectProviderInstanceEnabled(
            current,
            thread.projectId,
            thread.providerInstanceId,
          )
        ) {
          continue;
        }
        const latestRuns = yield* projections
          .getThreadRecords(candidate.id, ["runs"], {
            runStatuses: [],
            includeLatestRun: true,
          })
          .pipe(
            Effect.map((result) => result.runs),
            Effect.catchCause(() => Effect.succeed([])),
          );
        const latestRun = latestRuns
          .filter((run) => run.status !== "cancelled" || run.startedAt !== null)
          .reduce<(typeof latestRuns)[number] | undefined>(
            (latest, run) => (latest === undefined || run.ordinal > latest.ordinal ? run : latest),
            undefined,
          );
        if (latestRun?.status !== "completed" || latestRun.completedAt === null) continue;
        if (yield* FiberMap.has(timers, candidate.id)) continue;
        yield* FiberMap.run(timers, candidate.id, compactWhenDue(candidate.id, latestRun.id));
      }
    },
    (effect) =>
      effect.pipe(
        Effect.catchCause((cause) =>
          Effect.logWarning("idle compaction startup recovery skipped", { cause }),
        ),
      ),
  );

  const start = Effect.fn("IdleCompactionService.start")(function* () {
    // Keyed by thread: a newer completed run replaces the waiting timer.
    const timers = yield* FiberMap.make<ThreadId>();
    const domainEvents =
      Object.hasOwn(orchestrator, "streamDomainEventsByTypes") &&
      typeof orchestrator.streamDomainEventsByTypes === "function"
        ? orchestrator.streamDomainEventsByTypes(["run.updated"])
        : orchestrator.streamDomainEvents;
    yield* forkParked(
      Stream.runForEach(domainEvents, (event) =>
        event.type === "run.updated" && event.payload.status === "completed"
          ? FiberMap.run(timers, event.threadId, compactWhenDue(event.threadId, event.payload.id))
          : Effect.void,
      ),
    );
    yield* forkParked(recoverTimersOnStartup(timers));
  });
  return { start };
});
