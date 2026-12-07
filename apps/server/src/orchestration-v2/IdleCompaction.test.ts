import { describe, expect, it } from "@effect/vitest";
import {
  ANTIGRAVITY_AUTO_COMPACT_MESSAGE_ID_PREFIX,
  DEFAULT_SERVER_SETTINGS,
  EventId,
  idleCompactionOf,
  MessageId,
  type OrchestrationV2StoredEvent,
  type OrchestrationV2ThreadProjection,
  NodeId,
  ProjectId,
  ProviderDriverKind,
  ProviderInstanceId,
  ProviderThreadId,
  ProviderTurnId,
  RunId,
  ThreadId,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";
import * as Tracer from "effect/Tracer";
import * as TestClock from "effect/testing/TestClock";

import * as ServerSettings from "../serverSettings.ts";
import * as IdleCompactionService from "./IdleCompactionService.ts";
import * as Orchestrator from "./Orchestrator.ts";
import * as ProjectionStore from "./ProjectionStore.ts";

import {
  ANTIGRAVITY_AUTO_COMPACT_COOLDOWN_MS,
  evaluateAntigravityAutoCompact,
  idleCompactionWindow,
  shouldSkipAntigravityAutoCompactForCooldown,
  type IdleCompactionRecords,
} from "./IdleCompaction.ts";

const NOW_MS = Date.parse("2026-10-19T12:00:00.000Z");
const MINUTE_MS = 60_000;
const at = (offset = 0) => DateTime.makeUnsafe(NOW_MS + offset);
const threadId = ThreadId.make("idle-thread");
const runId = RunId.make("run-1");
const instanceId = ProviderInstanceId.make("claudeAgent");
const providerThreadId = ProviderThreadId.make("provider-thread");
const modelSelection = { instanceId, model: "claude-opus-5-5" };

function records(
  usage: { readonly usedTokens?: number; readonly cacheExpiresInMs?: number } = {},
): { -readonly [Key in keyof IdleCompactionRecords]: IdleCompactionRecords[Key] } {
  const messageId = MessageId.make("message-1");
  const nodeId = NodeId.make("root-node");
  return {
    thread: {
      id: threadId,
      projectId: ProjectId.make("project"),
      title: "Idle thread",
      createdBy: "user",
      creationSource: "web",
      providerInstanceId: instanceId,
      modelSelection,
      runtimeMode: "full-access",
      interactionMode: "default",
      branch: null,
      worktreePath: null,
      activeProviderThreadId: providerThreadId,
      lineage: { rootThreadId: threadId, parentThreadId: null, relationshipToParent: null },
      forkedFrom: null,
      createdAt: at(-MINUTE_MS),
      updatedAt: at(),
      archivedAt: null,
      settledOverride: null,
      settledAt: null,
      lastVisitedAt: at(),
      deletedAt: null,
    },
    runs: [
      {
        id: runId,
        threadId,
        ordinal: 1,
        providerInstanceId: instanceId,
        modelSelection,
        providerThreadId,
        userMessageId: messageId,
        rootNodeId: nodeId,
        activeAttemptId: null,
        status: "completed",
        requestedAt: at(-MINUTE_MS),
        startedAt: at(-MINUTE_MS),
        completedAt: at(),
        checkpointId: null,
        contextHandoffId: null,
      },
    ],
    messages: [
      {
        id: messageId,
        threadId,
        runId,
        nodeId,
        role: "user",
        text: "Explain this code",
        attachments: [],
        streaming: false,
        createdBy: "user",
        creationSource: "web",
        createdAt: at(-MINUTE_MS),
        updatedAt: at(-MINUTE_MS),
      },
    ],
    providerThreads: [
      {
        id: providerThreadId,
        driver: ProviderDriverKind.make("claudeAgent"),
        providerInstanceId: instanceId,
        providerSessionId: null,
        appThreadId: threadId,
        ownerNodeId: nodeId,
        nativeThreadRef: null,
        nativeConversationHeadRef: null,
        status: "idle",
        firstRunOrdinal: 1,
        lastRunOrdinal: 1,
        handoffIds: [],
        forkedFrom: null,
        pendingBackgroundTasks: [],
        createdAt: at(-MINUTE_MS),
        updatedAt: at(),
      },
    ],
    providerTurns: [
      {
        id: ProviderTurnId.make("provider-turn-1"),
        providerThreadId,
        nodeId,
        runAttemptId: null,
        nativeTurnRef: null,
        ordinal: 1,
        status: "completed",
        startedAt: at(-MINUTE_MS),
        completedAt: at(),
        tokenUsage: {
          usedTokens: usage.usedTokens ?? 250_000,
          ...(usage.cacheExpiresInMs === undefined
            ? {}
            : { promptCacheExpiresAt: DateTime.formatIso(at(usage.cacheExpiresInMs)) }),
          updatedAt: DateTime.formatIso(at()),
        },
      },
    ],
    runtimeRequests: [],
    turnItems: [],
    contextTransfers: [],
  };
}

describe("idleCompactionWindow", () => {
  it("skips small contexts, unknown expiry, other providers, switched threads, compactions, and side chats", () => {
    const cache = { cacheExpiresInMs: 60 * MINUTE_MS };
    expect(idleCompactionWindow(records({ ...cache, usedTokens: 199_999 }), NOW_MS)).toBeNull();
    expect(idleCompactionWindow(records(), NOW_MS)).toBeNull();
    const codex = records(cache);
    codex.providerThreads = [
      { ...codex.providerThreads[0]!, driver: ProviderDriverKind.make("codex") },
    ];
    expect(idleCompactionWindow(codex, NOW_MS)).toBeNull();
    const switched = records(cache);
    switched.thread = { ...switched.thread, providerInstanceId: ProviderInstanceId.make("codex") };
    expect(idleCompactionWindow(switched, NOW_MS)).toBeNull();
    const compacted = records(cache);
    compacted.messages = [{ ...compacted.messages[0]!, text: "/compact" }];
    expect(idleCompactionWindow(compacted, NOW_MS)).toBeNull();
    const steered = records(cache);
    steered.runs = [
      ...steered.runs,
      {
        ...steered.runs[0]!,
        id: RunId.make("run-2"),
        ordinal: 2,
        userMessageId: MessageId.make("message-2"),
        status: "cancelled",
        startedAt: null,
      },
    ];
    expect(idleCompactionWindow(steered, NOW_MS)?.runId).toBe(runId);
    // A turn Claude itself reported as cancelled did run, so it stays the latest.
    steered.runs = steered.runs.map((run) => ({ ...run, startedAt: at(-MINUTE_MS) }));
    expect(idleCompactionWindow(steered, NOW_MS)).toBeNull();
    const archived = records(cache);
    archived.thread = { ...archived.thread, archivedAt: at() };
    expect(idleCompactionWindow(archived, NOW_MS)).toBeNull();
    const sideChat = records(cache);
    expect(idleCompactionWindow(sideChat, NOW_MS)).not.toBeNull();
    sideChat.thread = {
      ...sideChat.thread,
      lineage: { ...sideChat.thread.lineage, relationshipToParent: "fork", sideChat: true },
    };
    expect(idleCompactionWindow(sideChat, NOW_MS)).toBeNull();
  });

  it("infers cache expiry on 100%-cache-hit turns from earlier turn TTL or 5m fallback", () => {
    const withEarlier1h = records();
    withEarlier1h.providerTurns = [
      {
        ...withEarlier1h.providerTurns[0]!,
        id: ProviderTurnId.make("provider-turn-1"),
        ordinal: 1,
        tokenUsage: {
          usedTokens: 210_000,
          cachedInputTokens: 0,
          promptCacheTtlMs: 60 * MINUTE_MS,
          promptCacheExpiresAt: DateTime.formatIso(at(50 * MINUTE_MS)),
          updatedAt: DateTime.formatIso(at(-10 * MINUTE_MS)),
        },
      },
      {
        ...withEarlier1h.providerTurns[0]!,
        id: ProviderTurnId.make("provider-turn-2"),
        ordinal: 2,
        tokenUsage: {
          usedTokens: 250_000,
          cachedInputTokens: 245_000,
          updatedAt: DateTime.formatIso(at()),
        },
      },
    ];
    expect(idleCompactionWindow(withEarlier1h, NOW_MS)).toEqual({
      runId,
      startMs: NOW_MS + 58 * MINUTE_MS,
      endMs: NOW_MS + 60 * MINUTE_MS,
    });

    const fallback5m = records();
    fallback5m.providerTurns = [
      {
        ...fallback5m.providerTurns[0]!,
        tokenUsage: {
          usedTokens: 250_000,
          cachedInputTokens: 240_000,
          updatedAt: DateTime.formatIso(at()),
        },
      },
    ];
    expect(idleCompactionWindow(fallback5m, NOW_MS)).toEqual({
      runId,
      startMs: NOW_MS + 3 * MINUTE_MS,
      endMs: NOW_MS + 5 * MINUTE_MS,
    });
  });
});

describe("IdleCompactionService", () => {
  it.effect.each([
    { mode: "onReturn", reads: 0 },
    { mode: "beforeCacheExpires", reads: 1 },
    { mode: "beforeCacheExpires", override: "off", reads: 0 },
    { mode: "beforeCacheExpires", projectDisabled: true, reads: 0 },
    { mode: "beforeCacheExpires", driver: "codex", instance: "codex", reads: 0 },
    { mode: "beforeCacheExpires", unconfigured: true, reads: 1 },
  ] as const)(
    "loads history only for eligible idle compaction: $mode/$override/$enabled/$projectDisabled/$instance/$unconfigured",
    (scenario) => {
      const test = {
        override: "default",
        enabled: true,
        projectDisabled: false,
        ...scenario,
      } as const;
      return Effect.gen(function* () {
        yield* TestClock.setTime(NOW_MS);
        const selectedInstance = ProviderInstanceId.make(
          "instance" in test ? test.instance : "claudeAgent",
        );
        const driver = ProviderDriverKind.make("driver" in test ? test.driver : "claudeAgent");
        const base = records({ cacheExpiresInMs: 2 * MINUTE_MS });
        const data: OrchestrationV2ThreadProjection = {
          ...base,
          thread: {
            ...base.thread,
            providerInstanceId: selectedInstance,
            modelSelection: { ...base.thread.modelSelection, instanceId: selectedInstance },
          },
          runs: base.runs.map((run) => ({
            ...run,
            providerInstanceId: selectedInstance,
            modelSelection: { ...run.modelSelection, instanceId: selectedInstance },
          })),
          providerThreads: base.providerThreads.map((thread) => ({
            ...thread,
            driver,
            providerInstanceId: selectedInstance,
          })),
          attempts: [],
          nodes: [],
          subagents: [],
          providerSessions: [],
          plans: [],
          checkpointScopes: [],
          checkpoints: [],
          contextHandoffs: [],
          visibleTurnItems: [],
          updatedAt: at(),
        };
        let historyReads = 0;
        let dispatches = 0;
        const done = yield* Deferred.make<void>();
        const tracer = Tracer.make({
          span(options) {
            const span = new Tracer.NativeSpan(options);
            const end = span.end.bind(span);
            span.end = (...args) => {
              end(...args);
              if (span.name === "IdleCompactionService.compactWhenDue")
                Deferred.doneUnsafe(done, Effect.void);
            };
            return span;
          },
        });
        const dependencies = Layer.mergeAll(
          Layer.mock(Orchestrator.OrchestratorV2)({
            streamDomainEvents: Stream.make({
              id: EventId.make("idle-completed"),
              type: "run.updated",
              threadId,
              runId,
              occurredAt: at(),
              payload: data.runs[0]!,
            }),
            dispatch: () =>
              Effect.sync(() => {
                dispatches++;
                return { sequence: 1, storedEvents: [] };
              }),
          }),
          Layer.mock(ProjectionStore.ProjectionStoreV2)({
            getThread: () => Effect.succeed(data.thread),
            getThreadRecords: () =>
              Effect.sync(() => {
                historyReads++;
                return data;
              }),
          }),
          Layer.mock(ServerSettings.ServerSettingsService)({
            getSettings: Effect.succeed({
              ...DEFAULT_SERVER_SETTINGS,
              idleCompaction: test.mode,
              providerInstances:
                "unconfigured" in test
                  ? {}
                  : {
                      [selectedInstance]: {
                        driver,
                        enabled: test.enabled,
                        config: { idleCompaction: test.override },
                      },
                    },
              projectSettingsOverrides: test.projectDisabled
                ? {
                    [data.thread.projectId]: {
                      providerInstances: { [selectedInstance]: { enabled: false } },
                    },
                  }
                : {},
            }),
          }),
        );
        yield* Effect.gen(function* () {
          const service = yield* IdleCompactionService.make;
          yield* service.start();
          yield* Deferred.await(done);
        }).pipe(Effect.provide(dependencies), Effect.withTracer(tracer));
        expect(historyReads).toBe(test.reads);
        expect(dispatches).toBe(test.reads);
      });
    },
  );

  it.effect("keeps the latest run's compaction when an earlier run reports completed again", () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(NOW_MS);
      const base = records({ cacheExpiresInMs: 10 * MINUTE_MS });
      const laterRunId = RunId.make("run-2");
      const laterMessageId = MessageId.make("message-2");
      const earlierRun = base.runs[0]!;
      const laterRun = {
        ...earlierRun,
        id: laterRunId,
        ordinal: 2,
        userMessageId: laterMessageId,
      };
      const cancelledRun = {
        ...earlierRun,
        id: RunId.make("run-3"),
        ordinal: 3,
        userMessageId: MessageId.make("message-3"),
        status: "cancelled" as const,
        startedAt: null,
      };
      const data: OrchestrationV2ThreadProjection = {
        ...base,
        runs: [earlierRun, laterRun, cancelledRun],
        messages: [
          ...base.messages,
          { ...base.messages[0]!, id: laterMessageId, runId: laterRunId, text: "Keep going" },
        ],
        providerThreads: [{ ...base.providerThreads[0]!, lastRunOrdinal: 2 }],
        attempts: [],
        nodes: [],
        subagents: [],
        providerSessions: [],
        plans: [],
        checkpointScopes: [],
        checkpoints: [],
        contextHandoffs: [],
        visibleTurnItems: [],
        updatedAt: at(),
      };
      const completed = (run: typeof earlierRun) => ({
        id: EventId.make(`completed-${run.id}`),
        type: "run.updated" as const,
        threadId,
        runId: run.id,
        occurredAt: at(),
        payload: run,
      });
      const dispatched: Array<string> = [];
      const streamDone = yield* Deferred.make<void>();
      const dependencies = Layer.mergeAll(
        Layer.mock(Orchestrator.OrchestratorV2)({
          // A delegated completion on the earlier run lands after the later run completed.
          streamDomainEvents: Stream.make(completed(laterRun), completed(earlierRun)).pipe(
            Stream.ensuring(Deferred.succeed(streamDone, undefined)),
          ),
          dispatch: (command) =>
            Effect.sync(() => {
              dispatched.push(command.commandId);
              return { sequence: 1, storedEvents: [] };
            }),
        }),
        Layer.mock(ProjectionStore.ProjectionStoreV2)({
          getThread: () => Effect.succeed(data.thread),
          getThreadRecords: (_threadId, _keys, options) =>
            Effect.succeed({
              ...data,
              messages: data.messages.filter(
                (message) =>
                  options?.messageRunIds === undefined ||
                  (message.runId !== null && options.messageRunIds.includes(message.runId)),
              ),
            }),
        }),
        Layer.mock(ServerSettings.ServerSettingsService)({
          getSettings: Effect.succeed({
            ...DEFAULT_SERVER_SETTINGS,
            idleCompaction: "beforeCacheExpires",
          }),
        }),
      );
      yield* Effect.gen(function* () {
        const service = yield* IdleCompactionService.make;
        yield* service.start();
        yield* Deferred.await(streamDone);
        yield* TestClock.adjust(9 * MINUTE_MS);
      }).pipe(Effect.provide(dependencies));
      expect(dispatched).toEqual(["server:idle-compact:idle-thread:run-2"]);
    }),
  );

  it.effect("recovers warm idle compaction timers on startup after a restart", () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(NOW_MS);
      const base = records({ cacheExpiresInMs: 10 * MINUTE_MS });
      const data: OrchestrationV2ThreadProjection = {
        ...base,
        attempts: [],
        nodes: [],
        subagents: [],
        providerSessions: [],
        plans: [],
        checkpointScopes: [],
        checkpoints: [],
        contextHandoffs: [],
        visibleTurnItems: [],
        updatedAt: at(),
      };
      const dispatched: Array<string> = [];
      const dependencies = Layer.mergeAll(
        Layer.mock(Orchestrator.OrchestratorV2)({
          streamDomainEvents: Stream.never,
          dispatch: (command) =>
            Effect.sync(() => {
              dispatched.push(command.commandId);
              return { sequence: 1, storedEvents: [] };
            }),
        }),
        Layer.mock(ProjectionStore.ProjectionStoreV2)({
          listActiveThreads: () =>
            Effect.succeed([
              {
                id: data.thread.id,
                projectId: data.thread.projectId,
                title: data.thread.title,
                lineage: data.thread.lineage,
                delegatedFrom: undefined,
                settledOverride: null,
                settledAt: null,
                snoozedUntil: null,
                updatedAt: at(),
              },
            ]),
          getThread: () => Effect.succeed(data.thread),
          getThreadRecords: () => Effect.succeed(data),
        }),
        Layer.mock(ServerSettings.ServerSettingsService)({
          getSettings: Effect.succeed({
            ...DEFAULT_SERVER_SETTINGS,
            idleCompaction: "beforeCacheExpires",
          }),
        }),
      );
      yield* Effect.gen(function* () {
        const service = yield* IdleCompactionService.make;
        yield* service.start();
        yield* TestClock.adjust(9 * MINUTE_MS);
      }).pipe(Effect.provide(dependencies));
      expect(dispatched).toEqual(["server:idle-compact:idle-thread:run-1"]);
    }),
  );
});

describe("evaluateAntigravityAutoCompact", () => {
  const agyInstanceId = ProviderInstanceId.make("antigravity");
  const agyModelSelection = { instanceId: agyInstanceId, model: "gemini-4-neon" };

  function agyRecords(
    options: {
      readonly usedTokens?: number;
      readonly maxTokens?: number;
      readonly turnUsedTokens?: number;
      readonly swarmMember?: boolean;
      readonly userText?: string;
    } = {},
  ) {
    const base = records({ usedTokens: options.turnUsedTokens ?? 0 });
    return {
      ...base,
      thread: {
        ...base.thread,
        providerInstanceId: agyInstanceId,
        modelSelection: agyModelSelection,
        lineage: {
          ...base.thread.lineage,
          ...(options.swarmMember === true ? { swarmMember: true } : {}),
        },
      },
      runs: base.runs.map((run) => ({
        ...run,
        providerInstanceId: agyInstanceId,
        modelSelection: agyModelSelection,
      })),
      messages: base.messages.map((message) => ({
        ...message,
        ...(options.userText === undefined ? {} : { text: options.userText }),
      })),
      providerThreads: base.providerThreads.map((providerThread) => ({
        ...providerThread,
        driver: ProviderDriverKind.make("antigravity"),
        providerInstanceId: agyInstanceId,
        contextUsage:
          options.usedTokens === undefined
            ? null
            : {
                usedTokens: options.usedTokens,
                ...(options.maxTokens === undefined ? {} : { maxTokens: options.maxTokens }),
              },
      })),
      providerTurns:
        options.turnUsedTokens === undefined
          ? []
          : base.providerTurns.map((turn) => ({
              ...turn,
              tokenUsage: {
                usedTokens: options.turnUsedTokens!,
                updatedAt: DateTime.formatIso(at()),
              },
            })),
    };
  }

  it("compacts regular and swarm Antigravity threads once usedTokens meets threshold", () => {
    expect(
      evaluateAntigravityAutoCompact(agyRecords({ usedTokens: 400_000, maxTokens: 550_000 }), {
        nowMs: NOW_MS,
        completedRunId: runId,
        autoCompactWindow: 400_000,
        maxContextWindow: 550_000,
      }),
    ).toEqual({
      status: "compact",
      runId,
      providerThreadId,
      usedTokens: 400_000,
      threshold: 400_000,
    });

    expect(
      evaluateAntigravityAutoCompact(
        agyRecords({ usedTokens: 420_000, maxTokens: 550_000, swarmMember: true }),
        {
          nowMs: NOW_MS,
          completedRunId: runId,
          autoCompactWindow: 400_000,
          maxContextWindow: 550_000,
        },
      ),
    ).toEqual({
      status: "compact",
      runId,
      providerThreadId,
      usedTokens: 420_000,
      threshold: 400_000,
    });
  });

  it("uses the higher of latestTurnUsage and contextUsage and clamps threshold to smaller native maxTokens", () => {
    expect(
      evaluateAntigravityAutoCompact(
        agyRecords({ usedTokens: 100_000, turnUsedTokens: 405_000, maxTokens: 550_000 }),
        {
          nowMs: NOW_MS,
          completedRunId: runId,
          autoCompactWindow: 400_000,
          maxContextWindow: 550_000,
        },
      ),
    ).toEqual({
      status: "compact",
      runId,
      providerThreadId,
      usedTokens: 405_000,
      threshold: 400_000,
    });

    // Smaller 200k model clamps threshold from 400k down to 200k.
    expect(
      evaluateAntigravityAutoCompact(agyRecords({ usedTokens: 200_000, maxTokens: 200_000 }), {
        nowMs: NOW_MS,
        completedRunId: runId,
        autoCompactWindow: 400_000,
        maxContextWindow: 550_000,
      }),
    ).toEqual({
      status: "compact",
      runId,
      providerThreadId,
      usedTokens: 200_000,
      threshold: 200_000,
    });

    expect(
      evaluateAntigravityAutoCompact(agyRecords({ usedTokens: 399_999, maxTokens: 550_000 }), {
        nowMs: NOW_MS,
        completedRunId: runId,
        autoCompactWindow: 400_000,
        maxContextWindow: 550_000,
      }),
    ).toEqual({
      status: "below_threshold",
      providerThreadId,
      usedTokens: 399_999,
      threshold: 400_000,
    });
  });

  it("enforces safety guards (compact command, queued/active runs, pending requests/transfers, snoozed, settled, archived)", () => {
    const evalDefault = (input: IdleCompactionRecords) =>
      evaluateAntigravityAutoCompact(input, {
        nowMs: NOW_MS,
        completedRunId: runId,
        autoCompactWindow: 400_000,
        maxContextWindow: 550_000,
      });

    expect(evalDefault(agyRecords({ usedTokens: 450_000, userText: " /COMPACT " }))).toEqual({
      status: "skip",
    });
    expect(evalDefault(agyRecords({ usedTokens: 450_000, userText: "/compact focus" }))).toEqual({
      status: "skip",
    });

    const withQueuedRun = agyRecords({ usedTokens: 450_000 });
    withQueuedRun.runs.push({
      ...withQueuedRun.runs[0]!,
      id: RunId.make("run-queued"),
      ordinal: 2,
      status: "queued",
      startedAt: null,
      completedAt: null,
    });
    expect(evalDefault(withQueuedRun)).toEqual({ status: "skip" });

    const withPendingRequest = agyRecords({ usedTokens: 450_000 });
    withPendingRequest.runtimeRequests = [
      {
        id: "req-1" as never,
        threadId,
        runId,
        providerThreadId,
        providerTurnId: ProviderTurnId.make("turn-1"),
        kind: "approval",
        status: "pending",
        title: "Approve",
        payload: {},
        createdAt: at(),
        updatedAt: at(),
        resolvedAt: null,
      } as never,
    ];
    expect(evalDefault(withPendingRequest)).toEqual({ status: "skip" });

    const snoozed = agyRecords({ usedTokens: 450_000 });
    snoozed.thread = { ...snoozed.thread, snoozedUntil: at(5 * MINUTE_MS) };
    expect(evalDefault(snoozed)).toEqual({ status: "skip" });

    const settled = agyRecords({ usedTokens: 450_000 });
    settled.thread = { ...settled.thread, settledOverride: "settled" };
    expect(evalDefault(settled)).toEqual({ status: "skip" });

    const archived = agyRecords({ usedTokens: 450_000 });
    archived.thread = { ...archived.thread, archivedAt: at() };
    expect(evalDefault(archived)).toEqual({ status: "skip" });

    expect(
      shouldSkipAntigravityAutoCompactForCooldown(
        { usedTokens: 420_000, timestampMs: NOW_MS },
        { usedTokens: 430_000, nowMs: NOW_MS + ANTIGRAVITY_AUTO_COMPACT_COOLDOWN_MS - 1 },
      ),
    ).toBe(true);
    expect(
      shouldSkipAntigravityAutoCompactForCooldown(
        { usedTokens: 420_000, timestampMs: NOW_MS },
        { usedTokens: 430_000, nowMs: NOW_MS + ANTIGRAVITY_AUTO_COMPACT_COOLDOWN_MS },
      ),
    ).toBe(false);
  });
});

describe("IdleCompactionService Antigravity auto-compact", () => {
  const agyInstanceId = ProviderInstanceId.make("antigravity_work");
  const agyModelSelection = { instanceId: agyInstanceId, model: "gemini-4-neon" };

  function makeAgyProjection(options: {
    readonly runId: RunId;
    readonly ordinal: number;
    readonly usedTokens: number;
    readonly userText?: string;
    readonly swarmMember?: boolean;
  }): OrchestrationV2ThreadProjection {
    const base = records({ usedTokens: 0 });
    const messageId = MessageId.make(`msg-${options.runId}`);
    return {
      ...base,
      thread: {
        ...base.thread,
        providerInstanceId: agyInstanceId,
        modelSelection: agyModelSelection,
        lineage: {
          ...base.thread.lineage,
          ...(options.swarmMember === true ? { swarmMember: true } : {}),
        },
      },
      runs: [
        {
          ...base.runs[0]!,
          id: options.runId,
          ordinal: options.ordinal,
          providerInstanceId: agyInstanceId,
          modelSelection: agyModelSelection,
          userMessageId: messageId,
        },
      ],
      messages: [
        {
          ...base.messages[0]!,
          id: messageId,
          runId: options.runId,
          text: options.userText ?? "Continue task",
        },
      ],
      providerThreads: base.providerThreads.map((providerThread) => ({
        ...providerThread,
        driver: ProviderDriverKind.make("antigravity"),
        providerInstanceId: agyInstanceId,
        contextUsage: {
          usedTokens: options.usedTokens,
          maxTokens: 550_000,
          autoCompactThreshold: 400_000,
        },
      })),
      providerTurns: [],
      attempts: [],
      nodes: [],
      subagents: [],
      providerSessions: [],
      plans: [],
      checkpointScopes: [],
      checkpoints: [],
      contextHandoffs: [],
      visibleTurnItems: [],
      updatedAt: at(),
    };
  }

  it.effect(
    "dispatches server auto-compact for swarm Antigravity threads and prevents loops within 10 minutes",
    () =>
      Effect.gen(function* () {
        yield* TestClock.setTime(NOW_MS);
        const run1 = RunId.make("agy-run-1");
        const run2Compact = RunId.make("agy-run-2-compact");
        const run3StillHigh = RunId.make("agy-run-3-still-high");
        const run4Low = RunId.make("agy-run-4-low");
        const run5HighAgain = RunId.make("agy-run-5-high-again");

        const snapshots = new Map<RunId, OrchestrationV2ThreadProjection>([
          [
            run1,
            makeAgyProjection({ runId: run1, ordinal: 1, usedTokens: 410_000, swarmMember: true }),
          ],
          [
            run2Compact,
            makeAgyProjection({
              runId: run2Compact,
              ordinal: 2,
              usedTokens: 410_000,
              userText: "/compact",
              swarmMember: true,
            }),
          ],
          [
            run3StillHigh,
            makeAgyProjection({
              runId: run3StillHigh,
              ordinal: 3,
              usedTokens: 415_000,
              swarmMember: true,
            }),
          ],
          [
            run4Low,
            makeAgyProjection({
              runId: run4Low,
              ordinal: 4,
              usedTokens: 90_000,
              swarmMember: true,
            }),
          ],
          [
            run5HighAgain,
            makeAgyProjection({
              runId: run5HighAgain,
              ordinal: 5,
              usedTokens: 425_000,
              swarmMember: true,
            }),
          ],
        ]);
        let currentRun = run1;
        const dispatched: Array<unknown> = [];
        const eventsQueue = yield* Effect.map(
          Effect.void,
          () => [] as Array<Deferred.Deferred<void>>,
        );
        let spanCounter = 0;
        const spanGates = new Map<number, Deferred.Deferred<void>>();
        for (let i = 1; i <= 5; i++) {
          spanGates.set(i, yield* Deferred.make<void>());
        }
        const tracer = Tracer.make({
          span(options) {
            const span = new Tracer.NativeSpan(options);
            const end = span.end.bind(span);
            span.end = (...args) => {
              end(...args);
              if (span.name === "IdleCompactionService.compactWhenDue") {
                spanCounter += 1;
                const gate = spanGates.get(spanCounter);
                if (gate !== undefined) Deferred.doneUnsafe(gate, Effect.void);
              }
            };
            return span;
          },
        });
        void eventsQueue;

        const runEvent = (id: RunId) => ({
          id: EventId.make(`evt-${id}`),
          type: "run.updated" as const,
          threadId,
          runId: id,
          occurredAt: at(),
          payload: snapshots.get(id)!.runs[0]!,
        });

        const release2 = yield* Deferred.make<void>();
        const release3 = yield* Deferred.make<void>();
        const release4 = yield* Deferred.make<void>();
        const release5 = yield* Deferred.make<void>();

        const eventStream = Stream.concat(
          Stream.make(runEvent(run1)),
          Stream.concat(
            Stream.fromEffect(Deferred.await(release2).pipe(Effect.as(runEvent(run2Compact)))),
            Stream.concat(
              Stream.fromEffect(Deferred.await(release3).pipe(Effect.as(runEvent(run3StillHigh)))),
              Stream.concat(
                Stream.fromEffect(Deferred.await(release4).pipe(Effect.as(runEvent(run4Low)))),
                Stream.fromEffect(
                  Deferred.await(release5).pipe(Effect.as(runEvent(run5HighAgain))),
                ),
              ),
            ),
          ),
        );

        const dependencies = Layer.mergeAll(
          Layer.mock(Orchestrator.OrchestratorV2)({
            streamDomainEvents: eventStream,
            dispatch: (command) =>
              Effect.sync(() => {
                dispatched.push(command);
                const createdRunEvent = {
                  sequence: dispatched.length,
                  event: {
                    id: EventId.make(`evt-created-${dispatched.length}`),
                    type: "run.created",
                    threadId,
                    runId: RunId.make(`compact-run-${dispatched.length}`),
                    providerInstanceId: agyInstanceId,
                    occurredAt: at(),
                    payload: snapshots.get(currentRun)!.runs[0]!,
                  },
                } as unknown as OrchestrationV2StoredEvent;
                return { sequence: dispatched.length, storedEvents: [createdRunEvent] };
              }),
          }),
          Layer.mock(ProjectionStore.ProjectionStoreV2)({
            getThread: () => Effect.succeed(snapshots.get(currentRun)!.thread),
            getThreadRecords: () => Effect.succeed(snapshots.get(currentRun)!),
          }),
          Layer.mock(ServerSettings.ServerSettingsService)({
            getSettings: Effect.succeed({
              ...DEFAULT_SERVER_SETTINGS,
              providerInstances: {
                [agyInstanceId]: {
                  driver: ProviderDriverKind.make("antigravity"),
                  enabled: true,
                  config: {},
                },
              },
            }),
          }),
        );

        yield* Effect.gen(function* () {
          const service = yield* IdleCompactionService.make;
          yield* service.start();
          // 1) Run 1 crosses default 400k -> dispatches /compact
          yield* Deferred.await(spanGates.get(1)!);
          expect(dispatched).toHaveLength(1);
          expect(dispatched[0]).toEqual({
            type: "message.dispatch",
            commandId: `server:antigravity-auto-compact:${threadId}:${run1}`,
            messageId: `antigravity-auto-compact:${threadId}:${run1}`,
            threadId,
            text: "/compact",
            attachments: [],
            createdBy: "agent",
            creationSource: "server",
            dispatchMode: { type: "start_immediately" },
          });

          // 2) Run 2 is the /compact run -> skipped (does NOT clear cooldown)
          currentRun = run2Compact;
          yield* Deferred.succeed(release2, undefined);
          yield* Deferred.await(spanGates.get(2)!);
          expect(dispatched).toHaveLength(1);

          // 3) Run 3 (2 min later) still above threshold -> anti-loop guard blocks re-dispatch
          yield* TestClock.adjust(2 * MINUTE_MS);
          currentRun = run3StillHigh;
          yield* Deferred.succeed(release3, undefined);
          yield* Deferred.await(spanGates.get(3)!);
          expect(dispatched).toHaveLength(1);

          // 4) Run 4 drops below threshold -> clears anti-loop guard
          yield* TestClock.adjust(1 * MINUTE_MS);
          currentRun = run4Low;
          yield* Deferred.succeed(release4, undefined);
          yield* Deferred.await(spanGates.get(4)!);
          expect(dispatched).toHaveLength(1);

          // 5) Run 5 crosses threshold again -> dispatches /compact cleanly
          yield* TestClock.adjust(1 * MINUTE_MS);
          currentRun = run5HighAgain;
          yield* Deferred.succeed(release5, undefined);
          yield* Deferred.await(spanGates.get(5)!);
          expect(dispatched).toHaveLength(2);
          expect((dispatched[1] as { readonly commandId: string }).commandId).toBe(
            `server:antigravity-auto-compact:${threadId}:${run5HighAgain}`,
          );
        }).pipe(Effect.provide(dependencies), Effect.withTracer(tracer));
      }),
  );

  it.effect(
    "skips Antigravity auto-compact without reading history when autoCompactWindow is cleared",
    () =>
      Effect.gen(function* () {
        yield* TestClock.setTime(NOW_MS);
        const data = makeAgyProjection({ runId, ordinal: 1, usedTokens: 450_000 });
        let historyReads = 0;
        let dispatches = 0;
        const done = yield* Deferred.make<void>();
        const tracer = Tracer.make({
          span(options) {
            const span = new Tracer.NativeSpan(options);
            const end = span.end.bind(span);
            span.end = (...args) => {
              end(...args);
              if (span.name === "IdleCompactionService.compactWhenDue") {
                Deferred.doneUnsafe(done, Effect.void);
              }
            };
            return span;
          },
        });
        const dependencies = Layer.mergeAll(
          Layer.mock(Orchestrator.OrchestratorV2)({
            streamDomainEvents: Stream.make({
              id: EventId.make("agy-disabled-completed"),
              type: "run.updated",
              threadId,
              runId,
              occurredAt: at(),
              payload: data.runs[0]!,
            }),
            dispatch: () =>
              Effect.sync(() => {
                dispatches += 1;
                return { sequence: 1, storedEvents: [] };
              }),
          }),
          Layer.mock(ProjectionStore.ProjectionStoreV2)({
            getThread: () => Effect.succeed(data.thread),
            getThreadRecords: () =>
              Effect.sync(() => {
                historyReads += 1;
                return data;
              }),
          }),
          Layer.mock(ServerSettings.ServerSettingsService)({
            getSettings: Effect.succeed({
              ...DEFAULT_SERVER_SETTINGS,
              providerInstances: {
                [agyInstanceId]: {
                  driver: ProviderDriverKind.make("antigravity"),
                  enabled: true,
                  config: { autoCompactWindow: "" },
                },
              },
            }),
          }),
        );
        yield* Effect.gen(function* () {
          const service = yield* IdleCompactionService.make;
          yield* service.start();
          yield* Deferred.await(done);
        }).pipe(Effect.provide(dependencies), Effect.withTracer(tracer));
        expect(historyReads).toBe(0);
        expect(dispatches).toBe(0);
      }),
  );

  it.effect(
    "does not arm the 10-minute anti-loop cooldown when Orchestrator drops a busy Antigravity auto-compact",
    () =>
      Effect.gen(function* () {
        yield* TestClock.setTime(NOW_MS);
        const run1Busy = RunId.make("agy-busy-run-1");
        const run2Idle = RunId.make("agy-busy-run-2");
        const run3Cooldown = RunId.make("agy-busy-run-3");

        const snapshots = new Map<RunId, OrchestrationV2ThreadProjection>([
          [run1Busy, makeAgyProjection({ runId: run1Busy, ordinal: 1, usedTokens: 410_000 })],
          [run2Idle, makeAgyProjection({ runId: run2Idle, ordinal: 2, usedTokens: 412_000 })],
          [
            run3Cooldown,
            makeAgyProjection({ runId: run3Cooldown, ordinal: 3, usedTokens: 415_000 }),
          ],
        ]);
        let currentRun = run1Busy;
        const dispatched: Array<unknown> = [];
        let spanCounter = 0;
        const spanGates = new Map<number, Deferred.Deferred<void>>([
          [1, yield* Deferred.make<void>()],
          [2, yield* Deferred.make<void>()],
          [3, yield* Deferred.make<void>()],
        ]);
        const tracer = Tracer.make({
          span(options) {
            const span = new Tracer.NativeSpan(options);
            const end = span.end.bind(span);
            span.end = (...args) => {
              end(...args);
              if (span.name === "IdleCompactionService.compactWhenDue") {
                spanCounter += 1;
                const gate = spanGates.get(spanCounter);
                if (gate !== undefined) Deferred.doneUnsafe(gate, Effect.void);
              }
            };
            return span;
          },
        });
        const runEvent = (id: RunId) => ({
          id: EventId.make(`evt-${id}`),
          type: "run.updated" as const,
          threadId,
          runId: id,
          occurredAt: at(),
          payload: snapshots.get(id)!.runs[0]!,
        });
        const release2 = yield* Deferred.make<void>();
        const release3 = yield* Deferred.make<void>();
        const eventStream = Stream.concat(
          Stream.make(runEvent(run1Busy)),
          Stream.concat(
            Stream.fromEffect(Deferred.await(release2).pipe(Effect.as(runEvent(run2Idle)))),
            Stream.fromEffect(Deferred.await(release3).pipe(Effect.as(runEvent(run3Cooldown)))),
          ),
        );

        const dependencies = Layer.mergeAll(
          Layer.mock(Orchestrator.OrchestratorV2)({
            streamDomainEvents: eventStream,
            dispatch: (command) =>
              Effect.sync(() => {
                dispatched.push(command);
                // First dispatch simulates Orchestrator's atomic busy drop (metadata-updated only).
                if (dispatched.length === 1) {
                  return {
                    sequence: 1,
                    storedEvents: [
                      {
                        sequence: 1,
                        event: {
                          id: EventId.make("evt-busy-drop"),
                          type: "thread.metadata-updated",
                          threadId,
                          occurredAt: at(),
                          payload: snapshots.get(currentRun)!.thread,
                        },
                      } as unknown as OrchestrationV2StoredEvent,
                    ],
                  };
                }
                return {
                  sequence: dispatched.length,
                  storedEvents: [
                    {
                      sequence: dispatched.length,
                      event: {
                        id: EventId.make(`evt-run-created-${dispatched.length}`),
                        type: "run.created",
                        threadId,
                        runId: RunId.make(`compact-accepted-${dispatched.length}`),
                        providerInstanceId: agyInstanceId,
                        occurredAt: at(),
                        payload: snapshots.get(currentRun)!.runs[0]!,
                      },
                    } as unknown as OrchestrationV2StoredEvent,
                  ],
                };
              }),
          }),
          Layer.mock(ProjectionStore.ProjectionStoreV2)({
            getThread: () => Effect.succeed(snapshots.get(currentRun)!.thread),
            getThreadRecords: () => Effect.succeed(snapshots.get(currentRun)!),
          }),
          Layer.mock(ServerSettings.ServerSettingsService)({
            getSettings: Effect.succeed({
              ...DEFAULT_SERVER_SETTINGS,
              providerInstances: {
                [agyInstanceId]: {
                  driver: ProviderDriverKind.make("antigravity"),
                  enabled: true,
                  config: {},
                },
              },
            }),
          }),
        );

        yield* Effect.gen(function* () {
          const service = yield* IdleCompactionService.make;
          yield* service.start();
          // 1) Busy drop -> dispatch ran, but no run.created so cooldown is NOT armed.
          yield* Deferred.await(spanGates.get(1)!);
          expect(dispatched).toHaveLength(1);

          // 2) 1 min later, still above threshold -> retries and creates a compaction run.
          yield* TestClock.adjust(1 * MINUTE_MS);
          currentRun = run2Idle;
          yield* Deferred.succeed(release2, undefined);
          yield* Deferred.await(spanGates.get(2)!);
          expect(dispatched).toHaveLength(2);

          // 3) 2 min later, still above threshold -> now cooldown blocks re-dispatch.
          yield* TestClock.adjust(2 * MINUTE_MS);
          currentRun = run3Cooldown;
          yield* Deferred.succeed(release3, undefined);
          yield* Deferred.await(spanGates.get(3)!);
          expect(dispatched).toHaveLength(2);
        }).pipe(Effect.provide(dependencies), Effect.withTracer(tracer));
      }),
  );

  it("classifies Antigravity server auto-compact messages as autoCompactWindow without breaking legacy fallback", () => {
    expect(
      idleCompactionOf({
        id: `${ANTIGRAVITY_AUTO_COMPACT_MESSAGE_ID_PREFIX}${threadId}:${runId}`,
        role: "user",
        text: "/compact",
        attachments: [],
        createdBy: "agent",
        creationSource: "server",
      }),
    ).toBe("autoCompactWindow");
    expect(
      idleCompactionOf({
        id: `idle-compact:${threadId}:${runId}`,
        role: "user",
        text: "/compact",
        attachments: [],
        createdBy: "agent",
        creationSource: "server",
      }),
    ).toBe("beforeCacheExpires");
    expect(
      idleCompactionOf({
        id: `user-compact:${threadId}:${runId}`,
        role: "user",
        text: "/compact",
        attachments: [],
        createdBy: "user",
        creationSource: "web",
      }),
    ).toBeUndefined();
  });
});
