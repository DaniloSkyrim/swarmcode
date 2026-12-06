import type {
  BotId,
  OrchestrationV2AppThread,
  OrchestrationV2ConversationMessage,
  OrchestrationV2DomainEvent,
  OrchestrationV2Run,
  OrchestrationV2StoredEvent,
  ThreadPullRequestLink,
} from "@t3tools/contracts";
import * as Cause from "effect/Cause";
import * as Context from "effect/Context";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import type * as Scope from "effect/Scope";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";

import { forkParked } from "../serverActivation.ts";
import * as EventSink from "../orchestration-v2/EventSink.ts";
import * as ProjectionStore from "../orchestration-v2/ProjectionStore.ts";
import * as ProjectStore from "../orchestration-v2/ProjectStore.ts";
import * as BotMemoryUpkeepService from "./BotMemoryUpkeepService.ts";
import { threadOwningBotByLookup } from "./BotOwnership.ts";
import * as BotStore from "./BotStore.ts";

const BOT_ROUTER_CURSOR_KEY = "orchestration-events";
// Matches EventSink.catchUp's page size so crash recovery replays at most one page of ignored events.
const CURSOR_FLUSH_EVENT_THRESHOLD = 256;
const UPKEEP_TIMEOUT_MS = 15_000;
const EVENT_RETRY_MAX_ATTEMPTS = 6;
const EVENT_RETRY_BASE_DELAY_MS = 100;
const EVENT_RETRY_MAX_DELAY_MS = 1_000;
const STREAM_RESTART_BASE_DELAY_MS = 250;
const STREAM_RESTART_MAX_DELAY_MS = 30_000;
const MAX_NON_BOT_THREAD_CACHE = 2_048;

const boundedBackoffMs = (attempt: number, baseMs: number, maxMs: number) =>
  Math.min(maxMs, baseMs * 2 ** Math.max(0, attempt - 1));

const interruptCause = (cause: Cause.Cause<unknown>): Cause.Cause<never> =>
  Cause.fromReasons(cause.reasons.filter(Cause.isInterruptReason));

const TERMINAL_RUN_STATUSES = new Set<OrchestrationV2Run["status"]>(["completed", "failed"]);
const isTerminalRunStatus = (
  status: OrchestrationV2Run["status"],
): status is "completed" | "failed" => TERMINAL_RUN_STATUSES.has(status);

export class BotEventRouterError extends Schema.TaggedError<
  BotEventRouterError,
  { readonly brand: unique symbol }
>()("BotEventRouterError", { operation: Schema.String, cause: Schema.Defect() }) {
  override get message(): string {
    return "A bot event router operation failed.";
  }
}

/**
 * Keeps each bot's memory up to date: a run that finishes in a thread the bot owns (its main chat
 * or a thread that chat delegated) is recorded in the bot's memory.
 */
export class BotEventRouter extends Context.Service<
  BotEventRouter,
  {
    readonly start: () => Effect.Effect<void, never, Scope.Scope>;
    readonly handle: (event: OrchestrationV2DomainEvent) => Effect.Effect<void>;
  }
>()("t3/bots/BotEventRouter") {}

const routerError = (operation: string) => (cause: unknown) =>
  new BotEventRouterError({ operation, cause });

const cleanText = (value: string) => value.replace(/\s+/g, " ").trim();
const boundedText = (value: string, length: number) => Array.from(value).slice(0, length).join("");
const summaryText = (value: string | null | undefined) => {
  if (value === undefined || value === null) return null;
  const cleaned = cleanText(value);
  return cleaned.length === 0 ? null : boundedText(cleaned, 600);
};
const jsonText = (value: unknown) => JSON.stringify(value ?? null);

const pullRequestKey = (link: ThreadPullRequestLink) =>
  `${link.host}:${link.repository}:${link.number}`;

const visiblePullRequests = (thread: OrchestrationV2AppThread) => {
  const links = new Map<string, ThreadPullRequestLink>();
  for (const link of thread.pullRequests ?? []) {
    if (link.source !== "stack-dismissed") links.set(pullRequestKey(link), link);
  }
  return Array.from(links.values());
};

const latestAssistantText = (
  messages: ReadonlyArray<OrchestrationV2ConversationMessage>,
  runId: OrchestrationV2Run["id"],
) => messages.findLast((message) => message.role === "assistant" && message.runId === runId)?.text;

const runOutputText = (run: OrchestrationV2Run) => {
  const output = run.output?.value;
  return typeof output === "string" ? output : output === undefined ? undefined : jsonText(output);
};

const runSummary = (
  thread: OrchestrationV2AppThread,
  run: OrchestrationV2Run,
  messages: ReadonlyArray<OrchestrationV2ConversationMessage>,
) => {
  return (
    summaryText(runOutputText(run)) ??
    summaryText(latestAssistantText(messages, run.id)) ??
    (run.status === "completed"
      ? `Run completed in "${thread.title}".`
      : `Run failed in "${thread.title}".`)
  );
};

const runMemorySummary = (
  run: OrchestrationV2Run,
  messages: ReadonlyArray<OrchestrationV2ConversationMessage>,
  fallback: string,
) => runOutputText(run) ?? latestAssistantText(messages, run.id) ?? fallback;

const make = Effect.gen(function* () {
  const eventSink = yield* EventSink.EventSinkV2;
  const projections = yield* ProjectionStore.ProjectionStoreV2;
  const store = yield* BotStore.BotStore;
  const memoryUpkeep = yield* Effect.serviceOption(BotMemoryUpkeepService.BotMemoryUpkeepService);
  const projectStore = yield* Effect.serviceOption(ProjectStore.ProjectStoreV2);
  const botLocks = new Map<BotId, Semaphore.Semaphore>();
  const nonBotThreadIds = new Set<string>();
  let lastBotsSignature = "";

  const syncBotCacheState = (
    activeBots: ReadonlyArray<{ readonly id: BotId; readonly mainThreadId: string | null }>,
  ) => {
    const signature = activeBots.map((bot) => `${bot.id}:${bot.mainThreadId ?? ""}`).join("\0");
    if (signature === lastBotsSignature) return;
    lastBotsSignature = signature;
    nonBotThreadIds.clear();
    if (botLocks.size > 0) {
      const liveBotIds = new Set(activeBots.map((bot) => bot.id));
      for (const botId of botLocks.keys()) {
        if (!liveBotIds.has(botId)) botLocks.delete(botId);
      }
    }
  };

  const rememberNonBotThread = (threadId: string) => {
    if (nonBotThreadIds.has(threadId)) return;
    if (nonBotThreadIds.size >= MAX_NON_BOT_THREAD_CACHE) {
      const oldest = nonBotThreadIds.values().next().value;
      if (oldest !== undefined) nonBotThreadIds.delete(oldest);
    }
    nonBotThreadIds.add(threadId);
  };

  const botLockFor = (botId: BotId) => {
    let lock = botLocks.get(botId);
    if (lock === undefined) {
      lock = Semaphore.makeUnsafe(1);
      botLocks.set(botId, lock);
    }
    return lock;
  };

  const findThread = (threadId: OrchestrationV2AppThread["id"]) =>
    projections.findThread(threadId).pipe(Effect.mapError(routerError("thread.find")));

  const projectTitleFor = Effect.fnUntraced(function* (thread: OrchestrationV2AppThread) {
    if (Option.isNone(projectStore)) return thread.projectId;
    return yield* projectStore.value.getShell(thread.projectId).pipe(
      Effect.map((project) => (Option.isSome(project) ? project.value.title : thread.projectId)),
      Effect.catch((error) =>
        Effect.logWarning("Could not read a bot thread's project title", {
          threadId: thread.id,
          projectId: thread.projectId,
          error,
        }).pipe(Effect.as(thread.projectId)),
      ),
    );
  });

  const recordFinishedRun = Effect.fnUntraced(function* (
    threadId: OrchestrationV2AppThread["id"],
    run: OrchestrationV2Run,
  ) {
    if (Option.isNone(memoryUpkeep) || !isTerminalRunStatus(run.status)) return false;
    // Fast in-memory check via BotStore cache so non-bot threads skip ProjectionStore SQLite lookups.
    const activeBots = yield* store.listBots().pipe(Effect.mapError(routerError("bots.list")));
    syncBotCacheState(activeBots);
    if (activeBots.length === 0 || !activeBots.some((bot) => bot.mainThreadId !== null)) {
      return false;
    }
    if (nonBotThreadIds.has(threadId)) return false;
    const thread = yield* findThread(threadId);
    if (thread === null) return false;
    const bot = yield* threadOwningBotByLookup(
      thread,
      (candidateThreadId) =>
        store
          .getBotByMainThreadId(candidateThreadId)
          .pipe(Effect.mapError(routerError("bots.getByMainThreadId"))),
      findThread,
    );
    if (bot === null) {
      rememberNonBotThread(threadId);
      return false;
    }
    const { messages } = yield* projections
      .getThreadRecords(thread.id, ["messages"])
      .pipe(Effect.mapError(routerError("thread.records")));
    const summary = runMemorySummary(run, messages, runSummary(thread, run, messages));
    const projectTitle = yield* projectTitleFor(thread);
    // Serialize per-bot upkeep and await completion (bounded) before the router advances its cursor.
    const completed = yield* botLockFor(bot.id)
      .withPermits(1)(
        memoryUpkeep.value
          .recordRunOutcome({
            bot,
            threadId: thread.id,
            runId: run.id,
            threadTitle: thread.title,
            projectTitle,
            status: run.status,
            summary,
            linkedPrUrls: visiblePullRequests(thread).map((link) => link.url),
          })
          .pipe(Effect.andThen(memoryUpkeep.value.tidyMemory(bot))),
      )
      .pipe(
        Effect.timeoutOption(Duration.millis(UPKEEP_TIMEOUT_MS)),
        Effect.catchCause((cause) =>
          Effect.logWarning("bot memory upkeep failed", {
            botId: bot.id,
            threadId: thread.id,
            runId: run.id,
            cause,
          }).pipe(Effect.as(Option.some(undefined))),
        ),
      );
    if (Option.isNone(completed)) {
      yield* Effect.logWarning("bot memory upkeep timed out", {
        botId: bot.id,
        threadId: thread.id,
        runId: run.id,
        timeoutMs: UPKEEP_TIMEOUT_MS,
      });
    }
    return true;
  });

  const routeEvent = Effect.fnUntraced(function* (event: OrchestrationV2DomainEvent) {
    return event.type === "run.updated"
      ? yield* recordFinishedRun(event.threadId, event.payload)
      : false;
  });

  // Per-event stream loop: retries transient failures with bounded backoff before advancing past a poison event.
  const handleStreamedEvent = Effect.fnUntraced(function* (stored: OrchestrationV2StoredEvent) {
    for (let attempt = 1; ; attempt += 1) {
      const exit = yield* Effect.exit(routeEvent(stored.event));
      if (Exit.isSuccess(exit)) {
        return { acted: exit.value, skipped: false } as const;
      }
      if (Cause.hasInterrupts(exit.cause)) {
        return yield* Effect.failCause(interruptCause(exit.cause));
      }
      if (attempt >= EVENT_RETRY_MAX_ATTEMPTS) {
        yield* Effect.logWarning(
          "skipping orchestration event after bot router retries exhausted",
          {
            sequence: stored.sequence,
            threadId: stored.event.threadId,
            eventType: stored.event.type,
            attempts: EVENT_RETRY_MAX_ATTEMPTS,
            cause: exit.cause,
          },
        );
        return { acted: false, skipped: true } as const;
      }
      const retryDelayMs = boundedBackoffMs(
        attempt,
        EVENT_RETRY_BASE_DELAY_MS,
        EVENT_RETRY_MAX_DELAY_MS,
      );
      yield* Effect.logWarning("routing an orchestration event to bots failed; retrying", {
        sequence: stored.sequence,
        threadId: stored.event.threadId,
        eventType: stored.event.type,
        attempt,
        maxAttempts: EVENT_RETRY_MAX_ATTEMPTS,
        retryDelayMs,
        cause: exit.cause,
      });
      yield* Effect.sleep(Duration.millis(retryDelayMs));
    }
  });

  // One bad row or deleted projection must not kill the process-wide router.
  const handle: BotEventRouter["Service"]["handle"] = (event) =>
    routeEvent(event).pipe(
      Effect.asVoid,
      Effect.catchCause((cause) =>
        Cause.hasInterrupts(cause)
          ? Effect.failCause(interruptCause(cause))
          : Effect.logWarning("routing an orchestration event to bots failed", {
              threadId: event.threadId,
              eventType: event.type,
              cause,
            }),
      ),
    );

  return BotEventRouter.of({
    start: Effect.fn("BotEventRouter.start")(function* () {
      yield* forkParked(
        Effect.gen(function* () {
          let persistedCursor = 0;

          const persistCursor = Effect.fnUntraced(function* (sequence: number) {
            if (sequence <= persistedCursor) return;
            const hasBots = yield* store.listBots({ includeArchived: true }).pipe(
              Effect.map((bots) => bots.length > 0),
              Effect.orElseSucceed(() => true),
            );
            if (!hasBots) return;
            const advanced = yield* store.advanceRouterCursor(BOT_ROUTER_CURSOR_KEY, sequence).pipe(
              Effect.catchCause((cause) =>
                Effect.logWarning("advancing the bot router event cursor failed", {
                  sequence,
                  cause,
                }).pipe(Effect.as(null)),
              ),
            );
            if (advanced !== null) {
              persistedCursor = Math.max(persistedCursor, advanced, sequence);
            }
          });

          const savedCursor = yield* store
            .getRouterCursor(BOT_ROUTER_CURSOR_KEY)
            .pipe(
              Effect.catchCause((cause) =>
                Effect.logWarning("reading the bot router event cursor failed", { cause }).pipe(
                  Effect.as(null),
                ),
              ),
            );
          persistedCursor = savedCursor ?? 0;

          let startAfter = savedCursor ?? 0;
          // Only seed from the log head when the cursor read succeeded with 0 (fresh install).
          // Any storage read error falls back to sequence 0 so unprocessed events are never skipped.
          if (savedCursor === 0) {
            startAfter = yield* eventSink.latestSequence().pipe(
              Effect.catchCause((cause) =>
                Effect.logWarning("reading latest orchestration sequence for bot router failed", {
                  cause,
                }).pipe(Effect.as(0)),
              ),
            );
            if (startAfter > 0) {
              yield* persistCursor(startAfter);
            }
          }

          let seenCursor = startAfter;
          let unflushedCount = 0;

          yield* Effect.gen(function* () {
            let streamFailures = 0;
            while (true) {
              let progressed = false;
              const exit = yield* Effect.exit(
                Effect.suspend(() =>
                  Stream.runForEach(
                    eventSink.stream({ afterSequence: seenCursor, eventType: "run.updated" }),
                    (stored) =>
                      Effect.gen(function* () {
                        if (stored.sequence <= seenCursor) return;
                        const outcome = yield* handleStreamedEvent(stored);
                        progressed = true;
                        seenCursor = Math.max(seenCursor, stored.sequence);
                        if (outcome.acted || outcome.skipped) {
                          unflushedCount = 0;
                          yield* persistCursor(seenCursor);
                          return;
                        }
                        unflushedCount += 1;
                        if (unflushedCount >= CURSOR_FLUSH_EVENT_THRESHOLD) {
                          unflushedCount = 0;
                          yield* persistCursor(seenCursor);
                        }
                      }),
                  ),
                ),
              );
              if (Exit.isSuccess(exit)) return;
              if (Cause.hasInterrupts(exit.cause)) {
                return yield* Effect.failCause(interruptCause(exit.cause));
              }
              unflushedCount = 0;
              yield* persistCursor(seenCursor);
              streamFailures = progressed ? 1 : streamFailures + 1;
              const retryDelayMs = boundedBackoffMs(
                streamFailures,
                STREAM_RESTART_BASE_DELAY_MS,
                STREAM_RESTART_MAX_DELAY_MS,
              );
              yield* Effect.logWarning("bot event router event stream failed; restarting", {
                afterSequence: seenCursor,
                attempt: streamFailures,
                retryDelayMs,
                cause: exit.cause,
              });
              yield* Effect.sleep(Duration.millis(retryDelayMs));
            }
          }).pipe(Effect.ensuring(Effect.suspend(() => persistCursor(seenCursor))));
        }),
      );
    }),
    handle,
  });
});

export const layer = Layer.effect(BotEventRouter, make);
