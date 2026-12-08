import {
  CommandId,
  type BotId,
  type OrchestrationV2DomainEvent,
  type OrchestrationV2ProviderTurn,
  type RunId,
  type ThreadId,
} from "@t3tools/contracts";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Ref from "effect/Ref";
import * as Stream from "effect/Stream";

import * as BotService from "../../bots/BotService.ts";
import * as EventSink from "../../orchestration-v2/EventSink.ts";
import * as ProjectionStore from "../../orchestration-v2/ProjectionStore.ts";
import * as ThreadManagementService from "../../orchestration-v2/ThreadManagementService.ts";
import { forkParked } from "../../serverActivation.ts";
import * as AgyNeedsYouService from "../needsYou/AgyNeedsYouService.ts";
import * as AgyBotPresenceService from "./AgyBotPresenceService.ts";
import * as AgyBotProfileService from "./AgyBotProfileService.ts";
import * as AgyBudgetStore from "./AgyBudgetStore.ts";

const WATCHDOG_EVENT_TYPES: ReadonlyArray<OrchestrationV2DomainEvent["type"]> = [
  "run.created",
  "run.updated",
  "provider-turn.updated",
];

interface TrackedBotRun {
  readonly botId: BotId;
  readonly threadId: ThreadId;
  readonly runId: RunId;
  readonly startedAtMs: number;
  readonly turnTokensByTurnId: Map<string, number>;
  readonly countedTurnIds: Set<string>;
  readonly durationFiber: Fiber.Fiber<void, never> | null;
  readonly exceededEnforced: boolean;
}

function extractTurnTotalTokens(turn: OrchestrationV2ProviderTurn): number {
  if (turn.turnTokenUsage !== undefined) {
    const input = turn.turnTokenUsage.inputTokens ?? 0;
    const output = turn.turnTokenUsage.outputTokens ?? 0;
    const otherInput = turn.turnTokenUsage.otherUsage?.inputTokens ?? 0;
    const otherOutput = turn.turnTokenUsage.otherUsage?.outputTokens ?? 0;
    const sum = input + output + otherInput + otherOutput;
    if (sum > 0) return sum;
  }
  if (turn.tokenUsage !== undefined) {
    if (turn.tokenUsage.usedTokens > 0) return turn.tokenUsage.usedTokens;
    const input = turn.tokenUsage.inputTokens ?? 0;
    const output = turn.tokenUsage.outputTokens ?? 0;
    return input + output;
  }
  return 0;
}

export class AgyBudgetWatchdog extends Context.Service<
  AgyBudgetWatchdog,
  {
    readonly handleDomainEvent: (event: OrchestrationV2DomainEvent) => Effect.Effect<void>;
    readonly getTrackedRunCount: () => Effect.Effect<number>;
  }
>()("t3/agy/bots/AgyBudgetWatchdog") {}

const make = Effect.gen(function* () {
  const serviceScope = yield* Effect.scope;
  const eventSink = yield* EventSink.EventSinkV2;
  const projections = yield* ProjectionStore.ProjectionStoreV2;
  const threadManagement = yield* ThreadManagementService.ThreadManagementService;
  const bots = yield* BotService.BotService;
  const profiles = yield* AgyBotProfileService.AgyBotProfileService;
  const budgets = yield* AgyBudgetStore.AgyBudgetStore;
  const presenceOption = yield* Effect.serviceOption(AgyBotPresenceService.AgyBotPresenceService);
  const needsYouOption = yield* Effect.serviceOption(AgyNeedsYouService.AgyNeedsYouService);

  const activeRunsRef = yield* Ref.make<Map<RunId, TrackedBotRun>>(new Map());
  const activeRunByThreadRef = yield* Ref.make<Map<ThreadId, RunId>>(new Map());
  const terminalRunIdsRef = yield* Ref.make<Set<RunId>>(new Set());
  const MAX_TERMINAL_RUN_IDS = 2048;

  const markRunTerminal = Effect.fnUntraced(function* (runId: RunId) {
    yield* Ref.update(terminalRunIdsRef, (set) => {
      if (set.has(runId)) return set;
      const next = new Set(set);
      next.add(runId);
      if (next.size > MAX_TERMINAL_RUN_IDS) {
        const oldest = next.values().next().value;
        if (oldest !== undefined) next.delete(oldest);
      }
      return next;
    });
  });

  const isRunTerminal = Effect.fnUntraced(function* (runId: RunId) {
    return (yield* Ref.get(terminalRunIdsRef)).has(runId);
  });

  const setPresenceBlocked = (botId: BotId, reason: string | null) =>
    Option.match(presenceOption, {
      onNone: () => Effect.void,
      onSome: (presence) => presence.setBlockedReason(botId, reason),
    });

  const enforceBudgetExceed = Effect.fn("AgyBudgetWatchdog.enforceBudgetExceed")(function* (
    botId: BotId,
    threadId: ThreadId,
    runId: RunId,
    reason: string | null,
  ) {
    const profile = yield* profiles.getProfile(botId).pipe(Effect.orElseSucceed(() => null));
    if (profile === null) return;
    if (profile.budget.onExceed === "warn") {
      yield* Effect.logWarning("AgyBudgetWatchdog.budget-exceeded-warn", {
        botId,
        threadId,
        runId,
        reason,
      });
      return;
    }

    if (yield* isRunTerminal(runId)) return;

    const alreadyEnforced = yield* Ref.modify(activeRunsRef, (map) => {
      const entry = map.get(runId);
      // Treat already-cleaned-up runs as settled so stale timers cannot pause/block a finished run.
      if (entry === undefined) return [true, map] as const;
      if (entry.exceededEnforced) return [true, map] as const;
      const next = new Map(map);
      next.set(runId, { ...entry, exceededEnforced: true });
      return [false, next] as const;
    });
    if (alreadyEnforced) return;

    // Target the exact runId via `run.interrupt` so a delayed abort can never kill a newer run.
    const shell = yield* projections
      .getThreadShell(threadId)
      .pipe(Effect.orElseSucceed(() => null));
    if (shell !== null && shell.activeRunId === runId) {
      yield* threadManagement
        .dispatch({
          type: "run.interrupt",
          commandId: CommandId.make(`agy-budget-stop:${runId}`),
          threadId,
          runId,
          reason: reason ?? "Operational budget exceeded.",
        })
        .pipe(
          Effect.catchCause((cause) =>
            Effect.logWarning("AgyBudgetWatchdog.stop-failed", {
              botId,
              threadId,
              runId,
              cause,
            }),
          ),
        );
    }

    if (profile.budget.onExceed === "pause_and_ask") {
      yield* profiles.setPaused(botId, true).pipe(Effect.ignore);
    }

    if (Option.isSome(needsYouOption)) {
      yield* needsYouOption.value
        .upsertItem({
          id: `budget:${botId}:${runId}`,
          kind: "failure_alert",
          source: "bot",
          priority: "critical",
          botId,
          threadId,
          title: "Operational budget exceeded",
          summary: reason ?? "Bot paused after reaching its operational budget.",
          quickActions: [
            {
              id: "extend_budget_resume",
              label: "Extend Budget & Resume",
              style: "primary",
              actionType: "extend_budget_resume",
            },
            { id: "dismiss", label: "Dismiss", style: "secondary", actionType: "dismiss" },
          ],
        })
        .pipe(Effect.ignore);
    }

    yield* setPresenceBlocked(botId, reason ?? "Operational budget exceeded.");
  });

  const cleanupTrackedRun = Effect.fnUntraced(function* (runId: RunId) {
    const removed = yield* Ref.modify(activeRunsRef, (map) => {
      const entry = map.get(runId);
      if (entry === undefined) return [null, map] as const;
      const next = new Map(map);
      next.delete(runId);
      return [entry, next] as const;
    });
    if (removed === null) return null;
    yield* Ref.update(activeRunByThreadRef, (map) => {
      if (map.get(removed.threadId) !== runId) return map;
      const next = new Map(map);
      next.delete(removed.threadId);
      return next;
    });
    if (removed.durationFiber !== null) {
      yield* Fiber.interrupt(removed.durationFiber).pipe(Effect.ignore);
    }
    return removed;
  });

  const startTrackingRun = Effect.fnUntraced(function* (
    botId: BotId,
    threadId: ThreadId,
    runId: RunId,
  ) {
    if (yield* isRunTerminal(runId)) return null;
    const existing = (yield* Ref.get(activeRunsRef)).get(runId);
    if (existing !== undefined) return existing;

    const startedAtMs = yield* Clock.currentTimeMillis;
    yield* budgets.recordRunStarted({ botId, runId }).pipe(Effect.ignore);

    const profile = yield* profiles.getProfile(botId).pipe(Effect.orElseSucceed(() => null));
    if (yield* isRunTerminal(runId)) {
      yield* budgets.clearActiveRun(botId, runId).pipe(Effect.ignore);
      return null;
    }

    let durationFiber: Fiber.Fiber<void, never> | null = null;
    const maxDurationSec = profile?.budget.maxDurationSec ?? null;

    if (maxDurationSec !== null && maxDurationSec > 0) {
      durationFiber = yield* Effect.sleep(Duration.seconds(maxDurationSec)).pipe(
        Effect.andThen(
          Effect.gen(function* () {
            if (yield* isRunTerminal(runId)) return;
            const stillTracked = (yield* Ref.get(activeRunsRef)).get(runId);
            if (stillTracked === undefined) return;
            const snapshot = yield* budgets
              .recordTurnUsage({
                botId,
                runId,
                tokensDelta: 0,
                durationSec: maxDurationSec,
              })
              .pipe(Effect.orElseSucceed(() => null));
            if ((yield* isRunTerminal(runId)) || !(yield* Ref.get(activeRunsRef)).has(runId)) {
              yield* budgets.clearActiveRun(botId, runId).pipe(Effect.ignore);
              return;
            }
            if (snapshot !== null && snapshot.status === "exceeded") {
              yield* enforceBudgetExceed(botId, threadId, runId, snapshot.exceededReason);
            }
          }),
        ),
        Effect.ignoreCause,
        Effect.forkIn(serviceScope),
      );
    }

    const entry: TrackedBotRun = {
      botId,
      threadId,
      runId,
      startedAtMs,
      turnTokensByTurnId: new Map(),
      countedTurnIds: new Set(),
      durationFiber,
      exceededEnforced: false,
    };

    if (yield* isRunTerminal(runId)) {
      if (durationFiber !== null) {
        yield* Fiber.interrupt(durationFiber).pipe(Effect.ignore);
      }
      yield* budgets.clearActiveRun(botId, runId).pipe(Effect.ignore);
      return null;
    }

    yield* Ref.update(activeRunsRef, (map) => {
      const next = new Map(map);
      next.set(runId, entry);
      return next;
    });
    yield* Ref.update(activeRunByThreadRef, (map) => {
      const next = new Map(map);
      next.set(threadId, runId);
      return next;
    });
    return entry;
  });

  const handleDomainEvent = Effect.fn("AgyBudgetWatchdog.handleDomainEvent")(function* (
    event: OrchestrationV2DomainEvent,
  ) {
    if (event.type === "run.created" || event.type === "run.updated") {
      const run = event.payload;
      const isTerminal =
        run.status === "completed" ||
        run.status === "failed" ||
        run.status === "interrupted" ||
        run.status === "cancelled" ||
        run.status === "rolled_back";

      if (isTerminal) {
        yield* markRunTerminal(run.id);
        const removed = yield* cleanupTrackedRun(run.id);
        if (removed !== null) {
          const nowMs = yield* Clock.currentTimeMillis;
          const elapsedSec = Math.max(0, Math.floor((nowMs - removed.startedAtMs) / 1000));
          if (elapsedSec > 0) {
            yield* budgets
              .recordTurnUsage({
                botId: removed.botId,
                runId: removed.runId,
                tokensDelta: 0,
                durationSec: elapsedSec,
              })
              .pipe(Effect.ignore);
          }
          yield* budgets.clearActiveRun(removed.botId, removed.runId).pipe(Effect.ignore);
        }
        return;
      }

      if (run.status === "starting" || run.status === "running") {
        if (yield* isRunTerminal(run.id)) return;
        const bot = yield* bots.threadOwner(run.threadId).pipe(Effect.orElseSucceed(() => null));
        if (bot === null || bot.archivedAt !== null) return;
        yield* startTrackingRun(bot.id, run.threadId, run.id);
      }
      return;
    }

    if (event.type === "provider-turn.updated") {
      const turn = event.payload;
      const threadId = event.threadId;
      let runId = event.runId ?? (yield* Ref.get(activeRunByThreadRef)).get(threadId) ?? null;
      if (runId === null) {
        const shell = yield* projections
          .getThreadShell(threadId)
          .pipe(Effect.orElseSucceed(() => null));
        runId = shell?.activeRunId ?? null;
      }
      if (runId === null) return;
      if (yield* isRunTerminal(runId)) return;

      let tracked: TrackedBotRun | null | undefined = (yield* Ref.get(activeRunsRef)).get(runId);
      if (tracked === undefined) {
        const bot = yield* bots.threadOwner(threadId).pipe(Effect.orElseSucceed(() => null));
        if (bot === null || bot.archivedAt !== null) return;
        tracked = yield* startTrackingRun(bot.id, threadId, runId);
      }
      if (tracked === null) return;

      const reportedTokens = extractTurnTotalTokens(turn);
      const isTurnTerminal =
        turn.status === "completed" || turn.status === "failed" || turn.status === "interrupted";

      const { tokensDelta, turnsDelta } = yield* Ref.modify(activeRunsRef, (map) => {
        const current = map.get(runId);
        if (current === undefined) return [{ tokensDelta: 0, turnsDelta: 0 }, map] as const;

        const prevTokens = current.turnTokensByTurnId.get(turn.id) ?? 0;
        const deltaT = Math.max(0, reportedTokens - prevTokens);
        const nextTurnTokens = new Map(current.turnTokensByTurnId);
        if (reportedTokens > prevTokens) {
          nextTurnTokens.set(turn.id, reportedTokens);
        }

        const nextCountedTurns = new Set(current.countedTurnIds);
        let deltaTurns = 0;
        if (isTurnTerminal && !nextCountedTurns.has(turn.id)) {
          nextCountedTurns.add(turn.id);
          deltaTurns = 1;
        }

        const next = new Map(map);
        next.set(runId, {
          ...current,
          turnTokensByTurnId: nextTurnTokens,
          countedTurnIds: nextCountedTurns,
        });
        return [{ tokensDelta: deltaT, turnsDelta: deltaTurns }, next] as const;
      });

      const nowMs = yield* Clock.currentTimeMillis;
      const elapsedSec = Math.max(0, Math.floor((nowMs - tracked.startedAtMs) / 1000));
      if (tokensDelta === 0 && turnsDelta === 0 && elapsedSec === 0) return;

      const snapshot = yield* budgets
        .recordTurnUsage({
          botId: tracked.botId,
          runId: tracked.runId,
          tokensDelta,
          turnsDelta,
          durationSec: elapsedSec,
        })
        .pipe(Effect.orElseSucceed(() => null));
      if (snapshot === null) return;
      if (yield* isRunTerminal(runId)) {
        yield* budgets.clearActiveRun(tracked.botId, tracked.runId).pipe(Effect.ignore);
        return;
      }

      if (snapshot.status === "warning") {
        yield* Effect.logWarning("AgyBudgetWatchdog.budget-warning", {
          botId: tracked.botId,
          threadId,
          runId,
          dailyTokensUsed: snapshot.dailyTokensUsed,
          activeRunTokensUsed: snapshot.activeRunTokensUsed,
        });
      } else if (snapshot.status === "exceeded") {
        yield* enforceBudgetExceed(tracked.botId, threadId, runId, snapshot.exceededReason);
      }
    }
  });

  const startAfterSequence = yield* Effect.suspend(() =>
    typeof eventSink.latestSequence === "function" ? eventSink.latestSequence() : Effect.undefined,
  ).pipe(Effect.catchCause(() => Effect.undefined));

  yield* forkParked(
    Stream.runForEach(
      eventSink.stream({
        eventTypes: WATCHDOG_EVENT_TYPES,
        bounded: false,
        ...(startAfterSequence === undefined ? {} : { afterSequence: startAfterSequence }),
      }),
      (stored) => handleDomainEvent(stored.event).pipe(Effect.ignoreCause),
    ).pipe(Effect.ignoreCause),
  );

  yield* Effect.addFinalizer(() =>
    Effect.gen(function* () {
      const runs = yield* Ref.get(activeRunsRef);
      for (const entry of runs.values()) {
        if (entry.durationFiber !== null) {
          yield* Fiber.interrupt(entry.durationFiber).pipe(Effect.ignore);
        }
      }
    }),
  );

  const getTrackedRunCount = Effect.fn("AgyBudgetWatchdog.getTrackedRunCount")(function* () {
    return (yield* Ref.get(activeRunsRef)).size;
  });

  return AgyBudgetWatchdog.of({
    handleDomainEvent,
    getTrackedRunCount,
  });
});

export const layer = Layer.effect(AgyBudgetWatchdog, make);
