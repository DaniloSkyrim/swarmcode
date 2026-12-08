import { assert, it } from "@effect/vitest";
import {
  ANTIGRAVITY_ORCHESTRATOR_MODEL,
  type AgyActiveSwarmsSnapshot,
  type AgySwarmSnapshot,
  EventId,
  type ModelSelection,
  ProjectId,
  ProviderInstanceId,
  RunId,
  ThreadId,
  type OrchestrationV2DomainEvent,
  type OrchestrationV2RunStatus,
  type OrchestrationV2ThreadShell,
  type OrchestrationV2TurnItem,
} from "@t3tools/contracts";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as Cause from "effect/Cause";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as PubSub from "effect/PubSub";
import * as Queue from "effect/Queue";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";

import * as ServerConfig from "../../config.ts";
import * as GitWorkflowService from "../../git/GitWorkflowService.ts";
import * as ThreadLaunchService from "../../orchestration-v2/ThreadLaunchService.ts";
import * as ThreadManagementService from "../../orchestration-v2/ThreadManagementService.ts";
import * as ProjectService from "../../project/ProjectService.ts";
import * as ProviderRegistry from "../../provider/ProviderRegistry.ts";
import * as AgySwarm from "./AgySwarm.ts";

const projectId = ProjectId.make("project:swarm-test");
const instanceId = ProviderInstanceId.make("codex");
const modelSelection = { instanceId, model: "gpt-5" };
const now = DateTime.makeUnsafe("2026-11-24T10:00:00.000Z");

function makeShell(
  id: ThreadId,
  status: OrchestrationV2ThreadShell["status"],
): OrchestrationV2ThreadShell {
  return {
    id,
    projectId,
    title: id,
    providerInstanceId: instanceId,
    modelSelection,
    runtimeMode: "full-access",
    interactionMode: "default",
    linkOrigin: null,
    branch: null,
    worktreePath: null,
    linkedPullRequest: null,
    branchPullRequest: null,
    activeProviderThreadId: null,
    lineage: { parentThreadId: null, relationshipToParent: null, rootThreadId: id },
    forkedFrom: null,
    createdAt: now,
    updatedAt: now,
    archivedAt: null,
    settledOverride: null,
    settledAt: null,
    lastVisitedAt: null,
    deletedAt: null,
    status,
    activeRunId:
      status === "running" ||
      status === "preparing" ||
      status === "starting" ||
      status === "waiting"
        ? RunId.make(`run:${id}`)
        : null,
    latestRunId: null,
    latestRunCompletedAt: null,
    latestVisibleMessage: null,
    visibleItemCount: 0,
    pendingRuntimeRequest: null,
    lastError: null,
    activityRunId: null,
    activityRunStatus: null,
    queuedRunCount: status === "queued" ? 1 : 0,
    unseenSince: null,
  } as unknown as OrchestrationV2ThreadShell;
}

let nextEventSeq = 0;

function makeRunUpdatedEvent(
  threadId: ThreadId,
  status: OrchestrationV2RunStatus,
): OrchestrationV2DomainEvent {
  nextEventSeq += 1;
  return {
    id: EventId.make(`event:${threadId}:${status}:${nextEventSeq}`),
    type: "run.updated",
    threadId,
    providerInstanceId: instanceId,
    occurredAt: now,
    payload: {
      id: RunId.make(`run:${threadId}`),
      threadId,
      status,
    },
  } as unknown as OrchestrationV2DomainEvent;
}

function makeThreadEvent(
  threadId: ThreadId,
  type: "thread.model-selection-updated" | "thread.provider-switched",
): OrchestrationV2DomainEvent {
  nextEventSeq += 1;
  return {
    id: EventId.make(`event:${threadId}:${type}:${nextEventSeq}`),
    type,
    threadId,
    providerInstanceId: instanceId,
    occurredAt: now,
    payload: {},
  } as unknown as OrchestrationV2DomainEvent;
}

const withSwarmHarness = <A, E>(
  body: (ctx: {
    readonly swarm: AgySwarm.AgySwarmShape;
    readonly coordinatorId: ThreadId;
    readonly workerId: ThreadId;
    readonly stateDir: string;
    readonly sent: Array<{
      readonly threadId: ThreadId;
      readonly text: string;
      readonly commandId?: string;
      readonly messageId?: string;
    }>;
    readonly steered: Array<{
      readonly threadId: ThreadId;
      readonly text: string;
      readonly commandId: string;
      readonly messageId: string;
      readonly senderThreadId?: ThreadId;
    }>;
    readonly launchedPrompts: Array<{
      readonly threadId: ThreadId;
      readonly text: string;
      readonly interactionMode?: string;
      readonly runtimeMode?: string;
      readonly linkOrigin?: unknown;
      readonly skipSetup?: boolean;
      readonly workspaceStrategy?: unknown;
    }>;
    readonly cancelledPreparations: Array<ThreadId>;
    readonly removedWorktrees: Array<string>;
    readonly dispatched: Array<{
      readonly type: string;
      readonly commandId?: string;
      readonly threadId?: ThreadId;
      readonly targetThreadId?: ThreadId;
      readonly runtimeMode?: string;
      readonly interactionMode?: string;
    }>;
    readonly setStatus: (threadId: ThreadId, status: OrchestrationV2ThreadShell["status"]) => void;
    readonly setShellFields: (
      threadId: ThreadId,
      patch: Partial<OrchestrationV2ThreadShell>,
    ) => void;
    readonly setModelSelection: (threadId: ThreadId, selection: ModelSelection) => void;
    readonly deleteThread: (threadId: ThreadId) => void;
    readonly emitRunStatus: (
      threadId: ThreadId,
      status: OrchestrationV2RunStatus,
      runId?: string,
      userMessageId?: string,
    ) => Effect.Effect<void>;
    readonly emitTurnUsage: (
      threadId: ThreadId,
      turnId: string,
      usage: {
        readonly usedTokens: number;
        readonly maxTokens?: number | null;
        readonly inputTokens?: number;
        readonly cachedInputTokens?: number;
        readonly outputTokens?: number;
      },
    ) => Effect.Effect<void>;
    readonly emitTurnStarted: (threadId: ThreadId, turnId: string) => Effect.Effect<void>;
    readonly emitProviderThreadContext: (
      threadId: ThreadId,
      contextUsage: { readonly usedTokens: number; readonly maxTokens?: number } | null,
    ) => Effect.Effect<void>;
    readonly emitThreadEvent: (
      threadId: ThreadId,
      type: "thread.model-selection-updated" | "thread.provider-switched",
    ) => Effect.Effect<void>;
    readonly emitTurnItem: (
      threadId: ThreadId,
      item: Record<string, unknown> & { readonly type: OrchestrationV2TurnItem["type"] },
    ) => Effect.Effect<void>;
    readonly emitDomainEvent: (event: OrchestrationV2DomainEvent) => Effect.Effect<void>;
    readonly getThreadShellCalls: () => number;
    readonly domainSubscriptionCount: () => number;
    readonly awaitDomainSubscription: () => Effect.Effect<void>;
    readonly nextWake: () => Effect.Effect<void>;
    readonly awaitSteers: (count?: number) => Effect.Effect<void>;
    readonly nextLaunch: () => Effect.Effect<void>;
  }) => Effect.Effect<A, E, FileSystem.FileSystem | Path.Path>,
  options?: {
    readonly tuning?: AgySwarm.AgySwarmTuning;
    readonly providers?: ReadonlyArray<unknown>;
    readonly onGetThreadShell?: (threadId: ThreadId) => Effect.Effect<void>;
    readonly enableActiveSteering?: boolean;
    readonly onTrySteerActiveTurn?: (
      input: ThreadManagementService.ThreadManagementTrySteerActiveTurnInput,
      shell: OrchestrationV2ThreadShell | undefined,
    ) => Effect.Effect<ThreadManagementService.ThreadManagementTrySteerActiveTurnResult>;
  },
) =>
  Effect.scoped(
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const stateDir = yield* fs.makeTempDirectoryScoped({ prefix: "agy-swarm-test-" });
      const coordinatorId = ThreadId.make("thread:coordinator");
      const shells = new Map<ThreadId, OrchestrationV2ThreadShell>([
        [coordinatorId, makeShell(coordinatorId, "completed")],
      ]);
      const deletedThreads = new Set<ThreadId>();
      const sent: Array<{
        readonly threadId: ThreadId;
        readonly text: string;
        readonly commandId?: string;
        readonly messageId?: string;
      }> = [];
      const steered: Array<{
        readonly threadId: ThreadId;
        readonly text: string;
        readonly commandId: string;
        readonly messageId: string;
        readonly senderThreadId?: ThreadId;
      }> = [];
      const launchedPrompts: Array<{
        readonly threadId: ThreadId;
        readonly text: string;
        readonly interactionMode?: string;
        readonly runtimeMode?: string;
        readonly linkOrigin?: unknown;
        readonly skipSetup?: boolean;
        readonly workspaceStrategy?: unknown;
      }> = [];
      const cancelledPreparations: Array<ThreadId> = [];
      const removedWorktrees: Array<string> = [];
      const dispatched: Array<{
        readonly type: string;
        readonly commandId?: string;
        readonly threadId?: ThreadId;
        readonly targetThreadId?: ThreadId;
        readonly runtimeMode?: string;
        readonly interactionMode?: string;
      }> = [];
      let wakeSignal = yield* Deferred.make<void>();
      const steerQueue = yield* Queue.unbounded<void>();
      let launchSignal = yield* Deferred.make<void>();
      const events = yield* PubSub.unbounded<OrchestrationV2DomainEvent>();
      const eventsSubscribed = yield* Deferred.make<void>();
      let domainSubscriptions = 0;
      let threadShellCalls = 0;

      const threads = {
        getThreadShell: (threadId: ThreadId) => {
          threadShellCalls += 1;
          const load = deletedThreads.has(threadId)
            ? Effect.fail(new AgySwarm.AgySwarmError({ reason: `Thread ${threadId} not found` }))
            : Effect.succeed(shells.get(threadId) ?? makeShell(threadId, "completed"));
          return options?.onGetThreadShell === undefined
            ? load
            : options.onGetThreadShell(threadId).pipe(Effect.andThen(load));
        },
        sendToThread: (input: {
          readonly threadId: ThreadId;
          readonly text: string;
          readonly commandId?: string;
          readonly messageId?: string;
        }) =>
          Effect.gen(function* () {
            sent.push({
              threadId: input.threadId,
              text: input.text,
              ...(input.commandId !== undefined ? { commandId: input.commandId } : {}),
              ...(input.messageId !== undefined ? { messageId: input.messageId } : {}),
            });
            shells.set(input.threadId, makeShell(input.threadId, "queued"));
            yield* Deferred.succeed(wakeSignal, undefined);
            wakeSignal = yield* Deferred.make<void>();
            return {} as never;
          }),
        ...(options?.enableActiveSteering === true || options?.onTrySteerActiveTurn !== undefined
          ? {
              trySteerActiveTurn: (
                input: ThreadManagementService.ThreadManagementTrySteerActiveTurnInput,
              ): Effect.Effect<ThreadManagementService.ThreadManagementTrySteerActiveTurnResult> => {
                const shell = shells.get(input.threadId);
                if (options?.onTrySteerActiveTurn !== undefined) {
                  return options.onTrySteerActiveTurn(input, shell).pipe(
                    Effect.tap((result) =>
                      result.steered
                        ? Effect.sync(() => {
                            steered.push({
                              threadId: input.threadId,
                              text: input.text,
                              commandId: input.commandId,
                              messageId: input.messageId,
                              ...(input.senderThreadId !== undefined
                                ? { senderThreadId: input.senderThreadId }
                                : {}),
                            });
                          }).pipe(Effect.andThen(Queue.offer(steerQueue, undefined)))
                        : Effect.void,
                    ),
                  );
                }
                if (
                  shell === undefined ||
                  shell.status !== "running" ||
                  shell.activeRunId === null
                ) {
                  return Effect.succeed({
                    steered: false,
                    reason: "no_steerable_run",
                  } as const);
                }
                steered.push({
                  threadId: input.threadId,
                  text: input.text,
                  commandId: input.commandId,
                  messageId: input.messageId,
                  ...(input.senderThreadId !== undefined
                    ? { senderThreadId: input.senderThreadId }
                    : {}),
                });
                return Queue.offer(steerQueue, undefined).pipe(
                  Effect.as({
                    steered: true,
                    runId: shell.activeRunId,
                    dispatch: { sequence: steered.length, storedEvents: [] },
                  } as const),
                );
              },
            }
          : {}),
        dispatch: (command: {
          readonly type?: string;
          readonly commandId?: string;
          readonly threadId?: ThreadId;
          readonly targetThreadId?: ThreadId;
          readonly runtimeMode?: string;
          readonly interactionMode?: string;
          readonly modelSelection?: ModelSelection;
        }) => {
          if (command.threadId !== undefined && deletedThreads.has(command.threadId)) {
            return Effect.fail(
              new AgySwarm.AgySwarmError({ reason: `Thread ${command.threadId} not found` }),
            );
          }
          dispatched.push({
            type: command.type ?? "unknown",
            ...(command.commandId !== undefined ? { commandId: command.commandId } : {}),
            ...(command.threadId !== undefined ? { threadId: command.threadId } : {}),
            ...(command.targetThreadId !== undefined
              ? { targetThreadId: command.targetThreadId }
              : {}),
            ...(command.runtimeMode !== undefined ? { runtimeMode: command.runtimeMode } : {}),
            ...(command.interactionMode !== undefined
              ? { interactionMode: command.interactionMode }
              : {}),
          });
          if (command.type === "thread.fork" && command.targetThreadId !== undefined) {
            shells.set(command.targetThreadId, makeShell(command.targetThreadId, "completed"));
          }
          if (
            command.type === "thread.model-selection.set" &&
            command.threadId !== undefined &&
            command.modelSelection !== undefined
          ) {
            const current = shells.get(command.threadId);
            if (current !== undefined) {
              shells.set(command.threadId, {
                ...current,
                modelSelection: command.modelSelection,
              });
            }
          }
          return Effect.succeed({} as never);
        },
        streamDomainEvents: Stream.unwrap(
          Effect.gen(function* () {
            domainSubscriptions += 1;
            const subscription = yield* PubSub.subscribe(events);
            yield* Deferred.succeed(eventsSubscribed, undefined);
            return Stream.fromSubscription(subscription);
          }),
        ),
      } as unknown as ThreadManagementService.ThreadManagementService["Service"];

      const launches = {
        cancelPreparation: (threadId: ThreadId) =>
          Effect.sync(() => {
            cancelledPreparations.push(threadId);
          }),
        launch: (input: {
          readonly threadId: ThreadId;
          readonly interactionMode?: string;
          readonly runtimeMode?: string;
          readonly linkOrigin?: unknown;
          readonly skipSetup?: boolean;
          readonly workspaceStrategy?:
            | { readonly type: "worktree"; readonly branch?: string }
            | { readonly type: "existing_worktree"; readonly worktreePath: string }
            | { readonly type: string };
          readonly initialMessage?: { readonly text: string };
        }) =>
          Effect.gen(function* () {
            launchedPrompts.push({
              threadId: input.threadId,
              text: input.initialMessage?.text ?? "",
              ...(input.interactionMode !== undefined
                ? { interactionMode: input.interactionMode }
                : {}),
              ...(input.runtimeMode !== undefined ? { runtimeMode: input.runtimeMode } : {}),
              ...(input.linkOrigin !== undefined ? { linkOrigin: input.linkOrigin } : {}),
              ...(input.skipSetup !== undefined ? { skipSetup: input.skipSetup } : {}),
              ...(input.workspaceStrategy !== undefined
                ? { workspaceStrategy: input.workspaceStrategy }
                : {}),
            });
            const worktreePath =
              input.workspaceStrategy?.type === "worktree"
                ? `/repo-wt/${input.threadId}`
                : input.workspaceStrategy?.type === "existing_worktree" &&
                    "worktreePath" in input.workspaceStrategy
                  ? input.workspaceStrategy.worktreePath
                  : null;
            shells.set(input.threadId, {
              ...makeShell(input.threadId, "running"),
              worktreePath,
            });
            yield* Deferred.succeed(launchSignal, undefined);
            launchSignal = yield* Deferred.make<void>();
            return {} as never;
          }),
      } as unknown as ThreadLaunchService.ThreadLaunchService["Service"];

      const providers = {
        getProviders: Effect.succeed(options?.providers ?? []),
      } as unknown as ProviderRegistry.ProviderRegistry["Service"];

      const gitWorkflow = {
        localStatus: () =>
          Effect.succeed({
            isRepo: true,
            hasPrimaryRemote: false,
            isDefaultRef: false,
            refName: null,
            hasWorkingTreeChanges: false,
            workingTree: { files: [], insertions: 0, deletions: 0 },
          }),
        repositoryRoot: () => Effect.succeed("/repo"),
        createWorktree: (input: { readonly newRefName?: string | null }) =>
          Effect.succeed({
            worktree: {
              path: `/repo-wt/${input.newRefName ?? "wt"}`,
              refName: input.newRefName ?? "swarm/wt",
            },
          }),
        removeWorktree: (input: { readonly worktreePath: string }) =>
          Effect.sync(() => {
            removedWorktrees.push(input.worktreePath);
          }),
        deleteLocalBranch: () => Effect.void,
      } as unknown as GitWorkflowService.GitWorkflowService["Service"];

      const projects = {
        getById: () => Effect.succeedSome({ id: projectId, workspaceRoot: "/repo" }),
      } as unknown as ProjectService.ProjectService["Service"];

      const layer = AgySwarm.makeLayer(
        options?.tuning ?? { wakeCoalesceMs: 0, batchWarmupStaggerMs: 0 },
      ).pipe(
        Layer.provide(
          Layer.mergeAll(
            Layer.succeed(ServerConfig.ServerConfig, {
              stateDir,
            } as ServerConfig.ServerConfig["Service"]),
            Layer.succeed(ThreadManagementService.ThreadManagementService, threads),
            Layer.succeed(ThreadLaunchService.ThreadLaunchService, launches),
            Layer.succeed(ProviderRegistry.ProviderRegistry, providers),
            Layer.succeed(GitWorkflowService.GitWorkflowService, gitWorkflow),
            Layer.succeed(ProjectService.ProjectService, projects),
          ),
        ),
      );

      const built = yield* Layer.build(layer);
      const swarm = Context.get(built, AgySwarm.AgySwarm);
      yield* Deferred.await(eventsSubscribed);
      yield* swarm.add(coordinatorId, { name: "worker", brief: "do work" });
      const snap = yield* swarm.snapshot(coordinatorId);
      const workerId = snap!.members.find((member) => member.name === "worker")!.threadId;

      return yield* body({
        swarm,
        coordinatorId,
        workerId,
        stateDir,
        sent,
        steered,
        launchedPrompts,
        cancelledPreparations,
        removedWorktrees,
        dispatched,
        setStatus: (threadId, status) => {
          const current = shells.get(threadId) ?? makeShell(threadId, status);
          shells.set(threadId, {
            ...makeShell(threadId, status),
            modelSelection: current.modelSelection,
            interactionMode: current.interactionMode,
            linkOrigin: current.linkOrigin,
          });
        },
        setShellFields: (threadId, patch) => {
          const current = shells.get(threadId) ?? makeShell(threadId, "completed");
          shells.set(threadId, { ...current, ...patch } as OrchestrationV2ThreadShell);
        },
        setModelSelection: (threadId, selection) => {
          const current = shells.get(threadId) ?? makeShell(threadId, "completed");
          shells.set(threadId, {
            ...current,
            providerInstanceId: selection.instanceId,
            modelSelection: selection,
          });
        },
        deleteThread: (threadId) => {
          deletedThreads.add(threadId);
          shells.delete(threadId);
        },
        emitRunStatus: (threadId, status, runId, userMessageId) =>
          PubSub.publish(
            events,
            runId === undefined && userMessageId === undefined
              ? makeRunUpdatedEvent(threadId, status)
              : ({
                  ...makeRunUpdatedEvent(threadId, status),
                  payload: {
                    id: runId ?? RunId.make(`run:${threadId}`),
                    threadId,
                    status,
                    ...(userMessageId === undefined ? {} : { userMessageId }),
                  },
                } as unknown as OrchestrationV2DomainEvent),
          ).pipe(Effect.asVoid),
        emitTurnUsage: (threadId, turnId, usage) =>
          PubSub.publish(events, {
            id: EventId.make(`event:${threadId}:usage:${++nextEventSeq}`),
            type: "provider-turn.updated",
            threadId,
            providerInstanceId: instanceId,
            occurredAt: now,
            payload: {
              id: turnId,
              tokenUsage: {
                usedTokens: usage.usedTokens,
                ...(usage.maxTokens === undefined ? {} : { maxTokens: usage.maxTokens }),
                ...(usage.inputTokens === undefined ? {} : { inputTokens: usage.inputTokens }),
                ...(usage.cachedInputTokens === undefined
                  ? {}
                  : { cachedInputTokens: usage.cachedInputTokens }),
                ...(usage.outputTokens === undefined ? {} : { outputTokens: usage.outputTokens }),
              },
              ...(usage.inputTokens !== undefined
                ? {
                    turnTokenUsage: {
                      inputTokens: usage.inputTokens,
                      outputTokens: usage.outputTokens ?? 0,
                      cachedInputTokens: usage.cachedInputTokens ?? 0,
                      reasoningTokens: 0,
                    },
                  }
                : {}),
            },
          } as unknown as OrchestrationV2DomainEvent).pipe(Effect.asVoid),
        emitTurnStarted: (threadId, turnId) =>
          PubSub.publish(events, {
            id: EventId.make(`event:${threadId}:turn-started:${++nextEventSeq}`),
            type: "provider-turn.updated",
            threadId,
            providerInstanceId: instanceId,
            occurredAt: now,
            payload: {
              id: turnId,
              status: "running",
            },
          } as unknown as OrchestrationV2DomainEvent).pipe(Effect.asVoid),
        emitProviderThreadContext: (threadId, contextUsage) =>
          PubSub.publish(events, {
            id: EventId.make(`event:${threadId}:ctx:${++nextEventSeq}`),
            type: "provider-thread.updated",
            threadId,
            providerInstanceId: instanceId,
            occurredAt: now,
            payload: {
              id: threadId,
              appThreadId: threadId,
              contextUsage,
            },
          } as unknown as OrchestrationV2DomainEvent).pipe(Effect.asVoid),
        emitThreadEvent: (threadId, type) =>
          PubSub.publish(events, makeThreadEvent(threadId, type)).pipe(Effect.asVoid),
        emitTurnItem: (threadId, item) =>
          PubSub.publish(events, {
            id: EventId.make(`event:${threadId}:turn-item:${++nextEventSeq}`),
            type: "turn-item.updated",
            threadId,
            providerInstanceId: instanceId,
            occurredAt: now,
            payload: {
              id: `item:${nextEventSeq}`,
              threadId,
              runId: RunId.make(`run:${threadId}`),
              nodeId: null,
              providerThreadId: null,
              providerTurnId: null,
              nativeItemRef: null,
              parentItemId: null,
              ordinal: nextEventSeq,
              status: "running",
              title: null,
              startedAt: now,
              completedAt: null,
              updatedAt: now,
              ...item,
            },
          } as unknown as OrchestrationV2DomainEvent).pipe(Effect.asVoid),
        emitDomainEvent: (event) => PubSub.publish(events, event).pipe(Effect.asVoid),
        getThreadShellCalls: () => threadShellCalls,
        domainSubscriptionCount: () => domainSubscriptions,
        awaitDomainSubscription: () => Deferred.await(eventsSubscribed),
        nextWake: () => Deferred.await(wakeSignal),
        awaitSteers: (count = 1) =>
          count <= 0
            ? Effect.void
            : Effect.repeat(Queue.take(steerQueue), { times: count - 1 }).pipe(Effect.asVoid),
        nextLaunch: () => Deferred.await(launchSignal),
      });
    }),
  ).pipe(Effect.provide(NodeServices.layer));

it.effect(
  "rings once while idle, defers queued/busy wakes, and does not stick if read_board is skipped",
  () =>
    withSwarmHarness(
      ({ swarm, coordinatorId, workerId, sent, setStatus, emitRunStatus, nextWake }) =>
        Effect.gen(function* () {
          // Idle coordinator gets rung once; a second post while queued does not stack a second wake.
          yield* swarm.post(workerId, { text: "@coordinator first update" });
          assert.lengthOf(sent, 1);
          assert.include(sent[0]!.text, "first update");

          yield* swarm.post(workerId, { text: "@coordinator second update while queued" });
          assert.lengthOf(sent, 1);

          // Coordinator's first turn completes WITHOUT calling read_board; turn-end rings once for the deferred post.
          const wake2 = nextWake();
          setStatus(coordinatorId, "completed");
          yield* emitRunStatus(coordinatorId, "completed");
          yield* wake2;
          assert.lengthOf(sent, 2);
          assert.include(sent[1]!.text, "second update while queued");

          // Coordinator's second turn fails without reading; no wake loop on failed turn-end.
          setStatus(coordinatorId, "failed");
          yield* emitRunStatus(coordinatorId, "failed");
          yield* Effect.yieldNow;
          assert.lengthOf(sent, 2);

          // A new post still wakes the coordinator (no stuck wakePending after failed/unread turn).
          yield* swarm.post(workerId, { text: "@coordinator third update after failure" });
          assert.lengthOf(sent, 3);
          assert.include(sent[2]!.text, "third update after failure");
        }),
    ),
);

it.effect(
  "persists lastWakeSeq before saving and delivers directly to a member parked in swarm_wait",
  () =>
    withSwarmHarness(({ swarm, coordinatorId, workerId, stateDir, sent, setStatus }) =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const snap = yield* swarm.snapshot(coordinatorId);
        setStatus(coordinatorId, "running");

        yield* swarm.post(workerId, { text: "@coordinator while busy" });
        assert.lengthOf(sent, 0);

        const saved = JSON.parse(
          yield* fs.readFileString(path.join(stateDir, "agy", "swarms", `${snap!.id}.json`)),
        ) as { members: Array<{ name: string; lastWakeSeq: number }> };
        const savedCoordinator = saved.members.find((member) => member.name === "coordinator");
        assert.isAbove(savedCoordinator?.lastWakeSeq ?? 0, 0);

        // Parked in swarm_wait: post wakes wait directly without queuing a thread message.
        const waiter = yield* Effect.forkChild(
          swarm.wait(workerId, { mentionsOnly: true, timeoutSeconds: 5 }),
        );
        yield* Effect.yieldNow;
        const parkedSnap = yield* swarm.snapshot(workerId);
        assert.equal(
          parkedSnap?.members.find((member) => member.name === "worker")?.activity,
          "swarm_wait",
        );
        setStatus(workerId, "completed");
        yield* swarm.post(coordinatorId, { text: "@worker parked ping" });
        const waitResult = yield* Fiber.join(waiter);
        assert.isFalse(waitResult.timedOut);
        assert.include(waitResult.posts, "parked ping");
        assert.lengthOf(sent, 0);
      }),
    ),
);

it.effect("refreshes snapshots on member model and provider switches", () =>
  withSwarmHarness(
    ({
      swarm,
      coordinatorId,
      workerId,
      setModelSelection,
      emitThreadEvent,
      awaitDomainSubscription,
    }) =>
      Effect.gen(function* () {
        const snapshots = yield* Queue.unbounded<AgySwarmSnapshot | null>();
        const subscribed = awaitDomainSubscription();
        const watcher = yield* Effect.forkChild(
          Stream.runForEach(swarm.changes(coordinatorId), (snap) =>
            Queue.offer(snapshots, snap).pipe(Effect.asVoid),
          ),
        );
        const initial = yield* Queue.take(snapshots);
        assert.strictEqual(
          initial?.members.find((member) => member.name === "worker")?.model,
          "codex/gpt-5",
        );
        yield* subscribed;

        setModelSelection(workerId, { instanceId, model: "gpt-5.4" });
        yield* emitThreadEvent(workerId, "thread.model-selection-updated");
        yield* TestClock.adjust("300 millis");
        const updated = yield* Queue.take(snapshots);
        assert.strictEqual(
          updated?.members.find((member) => member.name === "worker")?.model,
          "codex/gpt-5.4",
        );

        const claudeInstance = ProviderInstanceId.make("claude");
        setModelSelection(workerId, { instanceId: claudeInstance, model: "claude-opus-4-6" });
        yield* emitThreadEvent(workerId, "thread.provider-switched");
        yield* TestClock.adjust("300 millis");
        const switched = yield* Queue.take(snapshots);
        const switchedWorker = switched?.members.find((member) => member.name === "worker");
        assert.strictEqual(switchedWorker?.model, "claude/claude-opus-4-6");
        assert.strictEqual(switchedWorker?.instanceId, claudeInstance);

        yield* Fiber.interrupt(watcher);
      }),
  ),
);

it.effect("kill saves the member's last live model and tolerates a missing thread", () =>
  withSwarmHarness(
    ({ swarm, coordinatorId, workerId, stateDir, setModelSelection, deleteThread }) =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const claudeInstance = ProviderInstanceId.make("claude");

        // Switch the worker's live thread model directly, as the board UI does, then kill it.
        setModelSelection(workerId, { instanceId: claudeInstance, model: "claude-opus-4-6" });
        yield* swarm.kill(coordinatorId, "worker");

        const afterWorkerKill = yield* swarm.snapshot(coordinatorId);
        const killedWorker = afterWorkerKill?.members.find((member) => member.name === "worker");
        assert.strictEqual(killedWorker?.state, "killed");
        assert.strictEqual(killedWorker?.model, "claude/claude-opus-4-6");
        assert.strictEqual(killedWorker?.instanceId, claudeInstance);

        const saved = JSON.parse(
          yield* fs.readFileString(
            path.join(stateDir, "agy", "swarms", `${afterWorkerKill!.id}.json`),
          ),
        ) as { members: Array<{ name: string; model: string | null; instanceId: string | null }> };
        const savedWorker = saved.members.find((member) => member.name === "worker");
        assert.strictEqual(savedWorker?.model, "claude/claude-opus-4-6");
        assert.strictEqual(savedWorker?.instanceId, claudeInstance);

        // Killing a member whose thread shell is gone keeps its stored model instead of failing.
        yield* swarm.add(coordinatorId, { name: "ghost", brief: "ephemeral task" });
        const withGhost = yield* swarm.snapshot(coordinatorId);
        const ghostId = withGhost!.members.find((member) => member.name === "ghost")!.threadId;
        deleteThread(ghostId);
        yield* swarm.kill(coordinatorId, "ghost");

        const afterGhostKill = yield* swarm.snapshot(coordinatorId);
        const killedGhost = afterGhostKill?.members.find((member) => member.name === "ghost");
        assert.strictEqual(killedGhost?.state, "killed");
        assert.strictEqual(killedGhost?.model, "codex/gpt-5");
        assert.strictEqual(killedGhost?.instanceId, instanceId);
      }),
  ),
);

it.effect(
  "activeSnapshot and activeChanges track live working workers and clear when idle or done",
  () =>
    withSwarmHarness(
      ({ swarm, coordinatorId, workerId, setStatus, emitRunStatus, awaitDomainSubscription }) =>
        Effect.gen(function* () {
          const updates = yield* Queue.unbounded<AgyActiveSwarmsSnapshot>();
          const subscribed = awaitDomainSubscription();
          const watcher = yield* Effect.forkChild(
            Stream.runForEach(swarm.activeChanges, (snap) =>
              Queue.offer(updates, snap).pipe(Effect.asVoid),
            ),
          );

          // Harness launches worker as running, so coordinator starts active with a stable startedAt.
          const initial = yield* Queue.take(updates);
          assert.lengthOf(initial.active, 1);
          assert.strictEqual(initial.active[0]?.threadId, coordinatorId);
          const initialStartedAt = initial.active[0]!.startedAt;
          yield* subscribed;

          // Adding a second worker keeps the coordinator's active startedAt monotonic.
          yield* TestClock.adjust("5 seconds");
          yield* swarm.add(coordinatorId, { name: "worker-2", brief: "second task" });
          const snap2 = yield* swarm.snapshot(coordinatorId);
          const worker2Id = snap2!.members.find((member) => member.name === "worker-2")!.threadId;
          const whileBothWorking = yield* swarm.activeSnapshot;
          assert.deepStrictEqual(whileBothWorking.active, [
            { threadId: coordinatorId, startedAt: initialStartedAt },
          ]);

          // Stopping only one worker leaves the swarm active with the same startedAt.
          setStatus(workerId, "completed");
          yield* emitRunStatus(workerId, "completed");
          yield* TestClock.adjust("300 millis");
          const withOneWorking = yield* swarm.activeSnapshot;
          assert.deepStrictEqual(withOneWorking.active, [
            { threadId: coordinatorId, startedAt: initialStartedAt },
          ]);

          // Completing the last worker removes the coordinator and emits an update.
          setStatus(worker2Id, "completed");
          yield* emitRunStatus(worker2Id, "completed");
          yield* TestClock.adjust("300 millis");
          const idleUpdate = yield* Queue.take(updates);
          assert.deepStrictEqual(idleUpdate.active, []);

          // Coordinator working alone (no working non-coordinator workers) does not count as swarming.
          setStatus(coordinatorId, "running");
          yield* emitRunStatus(coordinatorId, "running");
          yield* TestClock.adjust("300 millis");
          assert.deepStrictEqual((yield* swarm.activeSnapshot).active, []);

          // Resuming a worker re-activates the swarm and emits an update.
          setStatus(workerId, "running");
          yield* emitRunStatus(workerId, "running");
          yield* TestClock.adjust("300 millis");
          const resumedUpdate = yield* Queue.take(updates);
          assert.lengthOf(resumedUpdate.active, 1);
          assert.strictEqual(resumedUpdate.active[0]?.threadId, coordinatorId);

          // Marking the swarm done removes it even if a worker shell still reports running.
          yield* swarm.post(coordinatorId, { text: "[done] finished" });
          yield* TestClock.adjust("300 millis");
          const doneUpdate = yield* Queue.take(updates);
          assert.deepStrictEqual(doneUpdate.active, []);

          yield* Fiber.interrupt(watcher);
        }),
    ),
);

it.effect("setPlan preserves omitted fields on updates and requires goal on the first call", () =>
  withSwarmHarness(({ swarm, coordinatorId }) =>
    Effect.gen(function* () {
      const missingGoal = yield* Effect.result(
        swarm.setPlan(coordinatorId, { tasks: { worker: "first piece" } }),
      );
      assert.strictEqual(missingGoal._tag, "Failure");

      yield* swarm.setPlan(coordinatorId, {
        goal: { title: "Ship Wave 2", line: "Complete all Wave 2 tracks." },
        tasks: { worker: "build assets" },
        threads: [{ id: "wave-2", title: "Wave 2", goal: "Art & QA", tasks: ["worker"] }],
      });

      // Updating only tasks keeps existing goal and threads intact.
      yield* swarm.setPlan(coordinatorId, {
        tasks: { worker: "build assets", reviewer: "verify assets" },
      });
      const afterTaskUpdate = (yield* swarm.snapshot(coordinatorId))?.plan;
      assert.deepStrictEqual(afterTaskUpdate, {
        goal: { title: "Ship Wave 2", line: "Complete all Wave 2 tracks." },
        tasks: { worker: "build assets", reviewer: "verify assets" },
        threads: [{ id: "wave-2", title: "Wave 2", goal: "Art & QA", tasks: ["worker"] }],
      });

      // Passing threads: [] explicitly clears groups while keeping goal and tasks.
      yield* swarm.setPlan(coordinatorId, { threads: [] });
      const afterClearThreads = (yield* swarm.snapshot(coordinatorId))?.plan;
      assert.deepStrictEqual(afterClearThreads, {
        goal: { title: "Ship Wave 2", line: "Complete all Wave 2 tracks." },
        tasks: { worker: "build assets", reviewer: "verify assets" },
        threads: [],
      });
    }),
  ),
);

it.effect(
  "coordinator wakes carry coordinator guidance and active coordinator tracks live workers",
  () =>
    withSwarmHarness(({ swarm, coordinatorId, workerId, stateDir, sent, setStatus }) =>
      Effect.gen(function* () {
        // Harness starts with one live worker, so coordinator is active and worker is not.
        assert.isTrue(AgySwarm.isActiveSwarmCoordinator(stateDir, coordinatorId));
        assert.isFalse(AgySwarm.isActiveSwarmCoordinator(stateDir, workerId));

        // Waking the coordinator includes coordinator guidance; waking a worker does not.
        yield* swarm.post(workerId, { text: "@coordinator [done] finished task" });
        const coordWake = sent.find((entry) => entry.threadId === coordinatorId);
        assert.isDefined(coordWake);
        assert.include(coordWake!.text, "do not enter plan mode");

        setStatus(workerId, "completed");
        yield* swarm.post(coordinatorId, { text: "@worker please run follow-up" });
        const workerWake = sent.find((entry) => entry.threadId === workerId);
        assert.isDefined(workerWake);
        assert.notInclude(workerWake!.text, "do not enter plan mode");

        // Killing the last live worker deactivates coordinator reminder; adding a new worker re-enables it.
        yield* swarm.kill(coordinatorId, "worker");
        assert.isFalse(AgySwarm.isActiveSwarmCoordinator(stateDir, coordinatorId));

        yield* swarm.add(coordinatorId, { name: "worker-2", brief: "next wave" });
        assert.isTrue(AgySwarm.isActiveSwarmCoordinator(stateDir, coordinatorId));

        // Marking the swarm done deactivates coordinator reminder.
        yield* swarm.post(coordinatorId, { text: "[done] all complete" });
        assert.isFalse(AgySwarm.isActiveSwarmCoordinator(stateDir, coordinatorId));
      }),
    ),
);

it.effect(
  "wakes are self-sufficient when unread posts fit and fall back to read_board when huge",
  () =>
    withSwarmHarness(({ swarm, coordinatorId, workerId, sent, setStatus }) =>
      Effect.gen(function* () {
        // Unread non-mention post followed by a mention: wake delivers both and advances lastReadSeq.
        yield* swarm.post(workerId, { text: "intermediate progress log" });
        yield* swarm.post(workerId, { text: "@coordinator [done] all green" });

        assert.lengthOf(sent, 1);
        assert.include(sent[0]!.text, "intermediate progress log");
        assert.include(sent[0]!.text, "[done] all green");
        assert.include(sent[0]!.text, "no need to call read_board");

        // Coordinator is already caught up, so read_board returns no new posts.
        const readAfterWake = yield* swarm.read(coordinatorId, {});
        assert.strictEqual(readAfterWake.posts, "(no new posts)");

        // Huge unread payload exceeds WAKE_MAX_CHARS: wake packs oldest-first and advances cursor with zero overlap.
        setStatus(coordinatorId, "running");
        const huge = "x".repeat(4_000);
        const firstHuge = yield* swarm.post(workerId, { text: `part 1 ${huge}` });
        yield* swarm.post(workerId, { text: `@coordinator part 2 ${huge}` });
        setStatus(coordinatorId, "completed");
        yield* swarm.post(workerId, { text: "@coordinator ping" });

        assert.lengthOf(sent, 2);
        assert.include(sent[1]!.text, "part 1");
        assert.include(
          sent[1]!.text,
          `More unread posts after #${firstHuge.seq}: read_board{since:${firstHuge.seq}}.`,
        );

        // Following read_board with no since resumes strictly after the already-delivered post (zero overlap).
        const rest = yield* swarm.read(coordinatorId, {});
        assert.notInclude(rest.posts, "part 1");
        assert.include(rest.posts, "part 2");
        assert.include(rest.posts, "ping");
      }),
    ),
);

it.effect("read_board and swarm_wait page a large backlog; long posts get a note", () =>
  withSwarmHarness(({ swarm, coordinatorId, workerId }) =>
    Effect.gen(function* () {
      const short = yield* swarm.post(workerId, { text: "short status" });
      assert.isUndefined(short.note);
      const atLimit = yield* swarm.post(workerId, { text: "y".repeat(1_500) });
      assert.isUndefined(atLimit.note);

      const huge = "x".repeat(4_000);
      for (let index = 1; index <= 8; index++) {
        const result = yield* swarm.post(workerId, { text: `log ${index} ${huge}` });
        assert.include(result.note ?? "", "post a short summary");
      }

      const waited = yield* swarm.wait(coordinatorId, {
        since: 0,
        mentionsOnly: false,
        timeoutSeconds: 1,
      });
      assert.include(waited.posts, "log 1 ");
      assert.notInclude(waited.posts, "log 8 ");
      assert.include(waited.posts, "More posts after #");

      const first = yield* swarm.read(coordinatorId, { since: 0 });
      assert.include(first.posts, "log 1 ");
      assert.notInclude(first.posts, "log 8 ");
      assert.include(first.posts, "More posts after #");

      // Drain remaining 8,500-char pages until log 8 arrives with no truncation notice.
      let page = first;
      const seen = [first.posts];
      for (let step = 0; step < 6 && page.posts.includes("More posts after #"); step++) {
        page = yield* swarm.read(coordinatorId, {});
        seen.push(page.posts);
      }
      const combined = seen.join("\n");
      assert.include(combined, "log 6 ");
      assert.include(combined, "log 8 ");
      assert.notInclude(page.posts, "More posts after #");
    }),
  ),
);

it.effect("a truncated mentions-only swarm_wait points back to swarm_wait, not read_board", () =>
  withSwarmHarness(({ swarm, coordinatorId, workerId }) =>
    Effect.gen(function* () {
      const huge = "x".repeat(4_000);
      for (let index = 1; index <= 8; index++) {
        yield* swarm.post(workerId, { text: `@coordinator m${index} ${huge}` });
      }
      const waited = yield* swarm.wait(coordinatorId, { since: 0, timeoutSeconds: 1 });
      assert.include(waited.posts, "m1 ");
      assert.include(waited.posts, "timeout:1}");
      assert.notInclude(waited.posts, "read_board{since:");
    }),
  ),
);

it.effect("a channel-filtered or forward read leaves skipped posts unread", () =>
  withSwarmHarness(({ swarm, coordinatorId, workerId }) =>
    Effect.gen(function* () {
      yield* swarm.channel(coordinatorId, { op: "create", channel: "backend" });
      const skipped = yield* swarm.post(workerId, { text: "main update" });
      yield* swarm.post(coordinatorId, { text: "backend note", channel: "backend" });

      yield* swarm.read(coordinatorId, { channel: "backend" });
      yield* swarm.read(coordinatorId, { since: skipped.seq });

      const all = yield* swarm.read(coordinatorId, {});
      assert.include(all.posts, "main update");
    }),
  ),
);

it.effect(
  "immediately alerts coordinator on worker failure even while another worker is busy",
  () =>
    withSwarmHarness(
      ({ swarm, coordinatorId, workerId, sent, setStatus, emitRunStatus, nextWake }) =>
        Effect.gen(function* () {
          // Add a second worker that remains running while the first worker fails.
          yield* swarm.add(coordinatorId, { name: "worker-2", brief: "keep going" });
          const snap = yield* swarm.snapshot(coordinatorId);
          const workerBrief = snap!.posts.find((post) => post.kind === "brief");
          assert.strictEqual(workerBrief?.from, "coordinator");
          assert.include(workerBrief?.text ?? "", "@worker do work");

          const wake = nextWake();
          setStatus(workerId, "failed");
          yield* emitRunStatus(workerId, "failed");
          yield* wake;

          assert.lengthOf(sent, 1);
          assert.strictEqual(sent[0]!.threadId, coordinatorId);
          assert.include(sent[0]!.text, "[error] worker failed:");

          // Duplicate run.updated for the same failed runId does not emit a second alert.
          yield* emitRunStatus(workerId, "failed");
          yield* Effect.yieldNow;
          assert.lengthOf(sent, 1);
        }),
    ),
);

it.effect(
  "batch workers add launches in parallel outside the swarm lock and notes hidden channel mentions",
  () =>
    Effect.scoped(
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const stateDir = yield* fs.makeTempDirectoryScoped({ prefix: "agy-swarm-batch-" });
        const coordinatorId = ThreadId.make("thread:coordinator");
        const shells = new Map<ThreadId, OrchestrationV2ThreadShell>([
          [coordinatorId, makeShell(coordinatorId, "completed")],
        ]);
        const events = yield* PubSub.unbounded<OrchestrationV2DomainEvent>();
        const eventsSubscribed = yield* Deferred.make<void>();
        const gate = yield* Deferred.make<void>();
        let inFlight = 0;
        let maxInFlight = 0;
        let startedCount = 0;
        const twoInFlight = yield* Deferred.make<void>();

        const threads = {
          getThreadShell: (threadId: ThreadId) =>
            Effect.succeed(shells.get(threadId) ?? makeShell(threadId, "completed")),
          sendToThread: () => Effect.succeed({} as never),
          dispatch: () => Effect.succeed({} as never),
          streamDomainEvents: Stream.unwrap(
            Effect.gen(function* () {
              const subscription = yield* PubSub.subscribe(events);
              yield* Deferred.succeed(eventsSubscribed, undefined);
              return Stream.fromSubscription(subscription);
            }),
          ),
        } as unknown as ThreadManagementService.ThreadManagementService["Service"];

        const launches = {
          launch: (input: { readonly threadId: ThreadId; readonly title: string }) =>
            Effect.gen(function* () {
              inFlight += 1;
              startedCount += 1;
              maxInFlight = Math.max(maxInFlight, inFlight);
              if (startedCount >= 2) yield* Deferred.succeed(twoInFlight, undefined);
              yield* Deferred.await(gate);
              inFlight -= 1;
              if (input.title.includes("broken")) {
                return yield* Effect.fail({ message: "simulated launch failure" } as never);
              }
              shells.set(input.threadId, makeShell(input.threadId, "running"));
              return {} as never;
            }),
        } as unknown as ThreadLaunchService.ThreadLaunchService["Service"];

        const providers = {
          getProviders: Effect.succeed([]),
        } as unknown as ProviderRegistry.ProviderRegistry["Service"];

        const gitWorkflow = {
          localStatus: () =>
            Effect.succeed({
              isRepo: true,
              hasPrimaryRemote: false,
              isDefaultRef: false,
              refName: null,
              hasWorkingTreeChanges: false,
              workingTree: { files: [], insertions: 0, deletions: 0 },
            }),
          repositoryRoot: () => Effect.succeed("/repo"),
          createWorktree: () =>
            Effect.succeed({ worktree: { path: "/repo-wt/batch", refName: "swarm/batch" } }),
          removeWorktree: () => Effect.void,
          deleteLocalBranch: () => Effect.void,
        } as unknown as GitWorkflowService.GitWorkflowService["Service"];

        const projects = {
          getById: () => Effect.succeedSome({ id: projectId, workspaceRoot: "/repo" }),
        } as unknown as ProjectService.ProjectService["Service"];

        const layer = AgySwarm.makeLayer({ wakeCoalesceMs: 0, batchWarmupStaggerMs: 0 }).pipe(
          Layer.provide(
            Layer.mergeAll(
              Layer.succeed(ServerConfig.ServerConfig, {
                stateDir,
              } as ServerConfig.ServerConfig["Service"]),
              Layer.succeed(ThreadManagementService.ThreadManagementService, threads),
              Layer.succeed(ThreadLaunchService.ThreadLaunchService, launches),
              Layer.succeed(ProviderRegistry.ProviderRegistry, providers),
              Layer.succeed(GitWorkflowService.GitWorkflowService, gitWorkflow),
              Layer.succeed(ProjectService.ProjectService, projects),
            ),
          ),
        );

        const built = yield* Layer.build(layer);
        const swarm = Context.get(built, AgySwarm.AgySwarm);
        yield* Deferred.await(eventsSubscribed);
        yield* swarm.setTitle(coordinatorId, "Batch Test", undefined);
        yield* swarm.channel(coordinatorId, { op: "create", channel: "backend", topic: "API" });

        const addFiber = yield* Effect.forkChild(
          swarm.add(coordinatorId, {
            workers: [
              { name: "api", brief: "build endpoints", channels: ["backend"] },
              { name: "ui", brief: "build views" },
              { name: "broken", brief: "fails to boot" },
            ],
          }),
        );

        // Verify concurrent launches AND that board posts are NOT blocked while launches run.
        yield* Deferred.await(twoInFlight);
        assert.isAtLeast(maxInFlight, 2);
        const concurrentPost = yield* swarm.post(coordinatorId, { text: "board stays responsive" });
        assert.strictEqual(concurrentPost.seq, 1);

        yield* Deferred.succeed(gate, undefined);
        const result = yield* Fiber.join(addFiber);
        assert.include(result, "Added api, ui");
        assert.include(
          result,
          "Failed to launch: broken (Launch failed: simulated launch failure)",
        );

        // Posting in #backend mentioning @ui (not in #backend) returns a note instead of waking ui.
        const snap = yield* swarm.snapshot(coordinatorId);
        const apiId = snap!.members.find((member) => member.name === "api")!.threadId;
        const cross = yield* swarm.post(apiId, { text: "@ui secret", channel: "backend" });
        assert.include(cross.note ?? "", "@ui not in #backend");
      }),
    ).pipe(Effect.provide(NodeServices.layer)),
);

it.live(
  "guards dirty worktrees on kill unless force:true, supports fork+worktree, model/effort switching, and owns warnings",
  () =>
    Effect.scoped(
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const stateDir = yield* fs.makeTempDirectoryScoped({ prefix: "agy-swarm-phase3-" });
        const coordinatorId = ThreadId.make("thread:coordinator");
        const shells = new Map<ThreadId, OrchestrationV2ThreadShell>([
          [coordinatorId, makeShell(coordinatorId, "completed")],
        ]);
        const events = yield* PubSub.unbounded<OrchestrationV2DomainEvent>();
        const eventsSubscribed = yield* Deferred.make<void>();
        const dispatched: Array<Record<string, unknown>> = [];
        const sentMessages: Array<{ readonly threadId: ThreadId; readonly text: string }> = [];
        const createdWorktrees: Array<string> = [];
        const removedWorktrees: Array<string> = [];
        const deletedBranches: Array<string> = [];
        const dirtyWorktrees = new Set<string>();

        const threads = {
          getThreadShell: (threadId: ThreadId) =>
            Effect.succeed(shells.get(threadId) ?? makeShell(threadId, "completed")),
          sendToThread: (input: { readonly threadId: ThreadId; readonly text: string }) =>
            Effect.sync(() => {
              sentMessages.push({ threadId: input.threadId, text: input.text });
              return {} as never;
            }),
          dispatch: (command: Record<string, unknown>) =>
            Effect.sync(() => {
              dispatched.push(command);
              if (command.type === "thread.fork") {
                const targetId = command.targetThreadId as ThreadId;
                shells.set(targetId, makeShell(targetId, "completed"));
              }
              if (command.type === "thread.metadata.update") {
                const targetId = command.threadId as ThreadId;
                const current = shells.get(targetId) ?? makeShell(targetId, "completed");
                shells.set(targetId, {
                  ...current,
                  worktreePath: (command.worktreePath as string | null) ?? current.worktreePath,
                  branch: (command.branch as string | null) ?? current.branch,
                });
              }
              if (
                command.type === "thread.model-selection.set" ||
                command.type === "provider.switch"
              ) {
                const targetId = command.threadId as ThreadId;
                const selection = command.modelSelection as ModelSelection;
                const current = shells.get(targetId) ?? makeShell(targetId, "completed");
                shells.set(targetId, {
                  ...current,
                  providerInstanceId: selection.instanceId,
                  modelSelection: selection,
                });
              }
              return {} as never;
            }),
          streamDomainEvents: Stream.unwrap(
            Effect.gen(function* () {
              const subscription = yield* PubSub.subscribe(events);
              yield* Deferred.succeed(eventsSubscribed, undefined);
              return Stream.fromSubscription(subscription);
            }),
          ),
        } as unknown as ThreadManagementService.ThreadManagementService["Service"];

        const launchedPrompts: string[] = [];
        const launches = {
          launch: (input: {
            readonly threadId: ThreadId;
            readonly title: string;
            readonly workspaceStrategy: { readonly type: string };
            readonly modelSelection: ModelSelection;
            readonly initialMessage?: { readonly text: string };
          }) =>
            Effect.sync(() => {
              if (input.initialMessage?.text) launchedPrompts.push(input.initialMessage.text);
              const isWt = input.workspaceStrategy.type === "worktree";
              const worktreePath = isWt ? `/repo-wt/${input.threadId}` : null;
              const branch = isWt ? `swarm/${input.threadId}` : null;
              const shell: OrchestrationV2ThreadShell = {
                ...makeShell(input.threadId, "completed"),
                modelSelection: input.modelSelection,
                providerInstanceId: input.modelSelection.instanceId,
                worktreePath,
                branch,
              };
              shells.set(input.threadId, shell);
              return {
                threadId: input.threadId,
                projection: { thread: shell },
                resumed: false,
              } as never;
            }),
        } as unknown as ThreadLaunchService.ThreadLaunchService["Service"];

        const providers = {
          getProviders: Effect.succeed([
            {
              instanceId: ProviderInstanceId.make("codex"),
              enabled: true,
              installed: true,
              models: [
                {
                  slug: "gpt-5",
                  name: "GPT-5",
                  isLegacy: false,
                  capabilities: {
                    optionDescriptors: [
                      {
                        id: "reasoningEffort",
                        label: "Effort",
                        type: "select",
                        role: "reasoning",
                        options: [
                          { id: "low", label: "Low" },
                          { id: "high", label: "High" },
                        ],
                      },
                    ],
                  },
                },
                { slug: "gpt-4-legacy", name: "GPT-4", isLegacy: true },
              ],
            },
            {
              instanceId: ProviderInstanceId.make("claude"),
              enabled: true,
              installed: true,
              models: [{ slug: "sonnet", name: "Sonnet", isLegacy: false }],
            },
          ]),
        } as unknown as ProviderRegistry.ProviderRegistry["Service"];

        const gitWorkflow = {
          localStatus: (input: { readonly cwd: string }) =>
            Effect.succeed({
              isRepo: true,
              hasPrimaryRemote: false,
              isDefaultRef: false,
              refName: null,
              hasWorkingTreeChanges: dirtyWorktrees.has(input.cwd),
              workingTree: {
                files: dirtyWorktrees.has(input.cwd)
                  ? [{ path: "src/a.ts", insertions: 3, deletions: 1 }]
                  : [],
                insertions: 3,
                deletions: 1,
              },
            }),
          repositoryRoot: () => Effect.succeed("/repo"),
          createWorktree: (input: { readonly newRefName?: string | null }) =>
            Effect.sync(() => {
              const wtPath = `/repo-wt/${input.newRefName ?? "fork"}`;
              createdWorktrees.push(wtPath);
              return { worktree: { path: wtPath, refName: input.newRefName ?? "swarm/fork" } };
            }),
          removeWorktree: (input: { readonly path: string }) =>
            Effect.sync(() => {
              removedWorktrees.push(input.path);
            }),
          deleteLocalBranch: (input: { readonly refName: string }) =>
            Effect.sync(() => {
              deletedBranches.push(input.refName);
            }),
        } as unknown as GitWorkflowService.GitWorkflowService["Service"];

        const projects = {
          getById: () => Effect.succeedSome({ id: projectId, workspaceRoot: "/repo" }),
        } as unknown as ProjectService.ProjectService["Service"];

        const layer = AgySwarm.layer.pipe(
          Layer.provide(
            Layer.mergeAll(
              Layer.succeed(ServerConfig.ServerConfig, {
                stateDir,
              } as ServerConfig.ServerConfig["Service"]),
              Layer.succeed(ThreadManagementService.ThreadManagementService, threads),
              Layer.succeed(ThreadLaunchService.ThreadLaunchService, launches),
              Layer.succeed(ProviderRegistry.ProviderRegistry, providers),
              Layer.succeed(GitWorkflowService.GitWorkflowService, gitWorkflow),
              Layer.succeed(ProjectService.ProjectService, projects),
            ),
          ),
        );

        const built = yield* Layer.build(layer);
        const swarm = Context.get(built, AgySwarm.AgySwarm);
        yield* Deferred.await(eventsSubscribed);

        // 1. models() hides legacy by default, lists effort levels, and shows legacy with all:true.
        const defaultModels = yield* swarm.models(coordinatorId);
        assert.include(defaultModels, "gpt-5 [effort: low|high]");
        assert.notInclude(defaultModels, "gpt-4-legacy");
        const allModels = yield* swarm.models(coordinatorId, { all: true });
        assert.include(allModels, "gpt-4-legacy");

        // 2. add with owns overlap emits non-blocking warning on shared workspace.
        const first = yield* swarm.add(coordinatorId, {
          name: "editor-a",
          brief: "edit server",
          owns: ["apps/server/src"],
          reasoningEffort: "high",
        });
        assert.include(first, "codex/gpt-5 (high)");
        const overlapRes = yield* swarm.add(coordinatorId, {
          name: "editor-b",
          brief: "edit swarm",
          owns: ["apps/server/src/agy/swarm.ts"],
        });
        assert.include(overlapRes, "WARNING: ownership overlap on shared workspace");

        // 3. fork + workspace:"worktree" provisions and binds a real worktree.
        yield* swarm.add(coordinatorId, {
          name: "forked-wt",
          brief: "continue in isolated worktree",
          fork: "coordinator",
          workspace: "worktree",
        });
        assert.lengthOf(createdWorktrees, 1);
        const snap = yield* swarm.snapshot(coordinatorId);
        const forkedMember = snap!.members.find((member) => member.name === "forked-wt")!;
        assert.strictEqual(forkedMember.worktreePath, createdWorktrees[0]);
        assert.isNotNull(forkedMember.branch);

        // 4. Dirty worktree blocks kill until force:true, then removes worktree + branch.
        dirtyWorktrees.add(createdWorktrees[0]!);
        const dirtyErr = yield* swarm.kill(coordinatorId, "forked-wt").pipe(Effect.flip);
        assert.include(dirtyErr.reason, "1 uncommitted file(s)");
        assert.lengthOf(removedWorktrees, 0);

        const killed = yield* swarm.kill(coordinatorId, "forked-wt", { force: true });
        assert.include(killed, "Removed worktree(s) for: forked-wt");
        assert.deepStrictEqual(removedWorktrees, [createdWorktrees[0]!]);
        assert.deepStrictEqual(deletedBranches, [forkedMember.branch!]);

        // 5. setModel defaults to self when name omitted, uses direct dispatch without spurious turn,
        // auto-resumes stopped workers, and blocks cross-provider switch while working.
        const sentBefore = sentMessages.length;
        const selfSwitched = yield* swarm.setModel(coordinatorId, {
          model: "gpt-5",
          reasoningEffort: "low",
        });
        assert.include(selfSwitched, "coordinator now runs on codex/gpt-5 (low).");
        assert.strictEqual(sentMessages.length, sentBefore);
        assert.isTrue(
          dispatched.some(
            (cmd) => cmd.type === "thread.model-selection.set" && cmd.threadId === coordinatorId,
          ),
        );

        const editorAId = snap!.members.find((member) => member.name === "editor-a")!.threadId;
        shells.set(editorAId, makeShell(editorAId, "running"));
        const workingSwitchErr = yield* swarm
          .setModel(coordinatorId, { name: "editor-a", model: "claude/sonnet" })
          .pipe(Effect.flip);
        assert.include(workingSwitchErr.reason, "while it is working");

        shells.set(editorAId, makeShell(editorAId, "failed"));
        const resumedSwitch = yield* swarm.setModel(coordinatorId, {
          name: "editor-a",
          model: "claude/sonnet",
        });
        assert.include(resumedSwitch, "(resumed)");
        assert.strictEqual(sentMessages.length, sentBefore + 1);

        // 6. Phase 4 user actions: userPost, userRetry, loadPosts, and metrics accumulation.
        const userPosted = yield* swarm.userPost(editorAId, {
          text: "@editor-a Please double check edge cases",
        });
        assert.include(userPosted.mentions, "editor-a");

        shells.set(editorAId, makeShell(editorAId, "failed"));
        const retried = yield* swarm.userRetry(coordinatorId, {
          name: "editor-a",
          message: "Try again after lint fix",
        });
        assert.include(retried, "Retried editor-a");
        assert.include(sentMessages.at(-1)?.text ?? "", "Try again after lint fix");

        const snapAfterActions = yield* swarm.snapshot(coordinatorId);
        assert.isNotNull(snapAfterActions);
        assert.isAtLeast(snapAfterActions!.totalPostCount ?? 0, snapAfterActions!.posts.length);
        assert.strictEqual(snapAfterActions!.oldestIncludedSeq, snapAfterActions!.posts[0]?.seq);

        const olderPage = yield* swarm.loadPosts(coordinatorId, {
          beforeSeq: snapAfterActions!.head,
          limit: 2,
        });
        assert.lengthOf(olderPage.posts, 2);
        assert.isTrue(olderPage.hasMore);

        // Emit provider-turn.updated + run.updated and verify deduped metrics accumulation.
        yield* Deferred.await(eventsSubscribed);
        const initialReady = yield* Deferred.make<void>();
        const metricsReady = yield* Deferred.make<AgySwarmSnapshot>();
        const metricsWatcher = yield* Effect.forkScoped(
          Stream.runForEach(swarm.changes(coordinatorId), (snap) =>
            Effect.gen(function* () {
              yield* Deferred.succeed(initialReady, undefined);
              if (snap !== null && snap.metrics?.turns === 1 && snap.metrics?.totalTokens === 220) {
                yield* Deferred.succeed(metricsReady, snap);
              }
            }),
          ),
        );
        yield* Deferred.await(initialReady);
        const turnEventBase = {
          sequence: 1,
          eventId: "evt-1" as never,
          threadId: editorAId,
          projectId,
          occurredAt: "2026-01-01T00:00:00.000Z" as never,
          commandId: null,
          causationEventId: null,
        };
        yield* PubSub.publish(events, {
          ...turnEventBase,
          type: "provider-turn.updated",
          payload: {
            id: "pt-1" as never,
            providerThreadId: "pth-1" as never,
            nodeId: "node-1" as never,
            runAttemptId: null,
            nativeTurnRef: null,
            ordinal: 1 as never,
            status: "running",
            startedAt: null,
            completedAt: null,
            turnTokenUsage: {
              usageStatus: "complete",
              inputTokens: 100 as never,
              outputTokens: 40 as never,
              cachedInputTokens: 20 as never,
              reasoningTokens: 10 as never,
            },
          },
        } as unknown as OrchestrationV2DomainEvent);
        // Same provider turn updated again with higher totals: only delta should be added.
        yield* PubSub.publish(events, {
          ...turnEventBase,
          sequence: 2,
          type: "provider-turn.updated",
          payload: {
            id: "pt-1" as never,
            providerThreadId: "pth-1" as never,
            nodeId: "node-1" as never,
            runAttemptId: null,
            nativeTurnRef: null,
            ordinal: 1 as never,
            status: "completed",
            startedAt: null,
            completedAt: null,
            turnTokenUsage: {
              usageStatus: "complete",
              inputTokens: 150 as never,
              outputTokens: 70 as never,
              cachedInputTokens: 25 as never,
              reasoningTokens: 15 as never,
            },
          },
        } as unknown as OrchestrationV2DomainEvent);
        yield* PubSub.publish(events, {
          ...turnEventBase,
          sequence: 3,
          type: "run.updated",
          payload: {
            id: "run-metrics-1" as never,
            status: "completed",
          },
        } as unknown as OrchestrationV2DomainEvent);
        const snapWithMetrics = yield* Deferred.await(metricsReady);
        yield* Fiber.interrupt(metricsWatcher);
        const editorMetrics = snapWithMetrics.members.find((m) => m.name === "editor-a")?.metrics;
        assert.strictEqual(editorMetrics?.turns, 1);
        assert.strictEqual(editorMetrics?.inputTokens, 150);
        assert.strictEqual(editorMetrics?.outputTokens, 70);
        assert.strictEqual(editorMetrics?.cachedInputTokens, 25);
        assert.strictEqual(editorMetrics?.reasoningTokens, 15);
        assert.strictEqual(editorMetrics?.totalTokens, 220);
        assert.strictEqual(snapWithMetrics?.metrics?.totalTokens, 220);
        assert.strictEqual(snapWithMetrics?.metrics?.turns, 1);

        // 7. Teamwork & Boost upgrades: kind tracking, readOnly, scratchDir, delegated manager, rich plan.
        assert.strictEqual(AgySwarm.activeSwarmKind(stateDir, coordinatorId), "swarm");
        yield* swarm.setTitle(coordinatorId, "Teamwork Upgrade", "teamwork");
        assert.strictEqual(AgySwarm.activeSwarmKind(stateDir, coordinatorId), "teamwork");

        const readOnlyWtErr = yield* swarm
          .add(coordinatorId, {
            name: "bad-ro",
            brief: "invalid combo",
            readOnly: true,
            workspace: "worktree",
          })
          .pipe(Effect.flip);
        assert.include(readOnlyWtErr.reason, "Read-only worker");

        yield* swarm.add(coordinatorId, {
          name: "auditor",
          brief: "Inspect everything read-only",
          readOnly: true,
        });
        const auditorMsg = launchedPrompts.at(-1) ?? "";
        assert.include(auditorMsg, "<read_only_worker>");
        assert.include(auditorMsg, "Scratch directory:");

        // Ordinary worker cannot manage swarm, create channels, set plan, or grant manager:true.
        const workerMgrErr = yield* swarm
          .add(editorAId, { name: "rogue-mgr", brief: "escalate", manager: true })
          .pipe(Effect.flip);
        assert.include(workerMgrErr.reason, "delegated manager");
        const workerPlanErr = yield* swarm
          .setPlan(editorAId, { goal: { title: "Unauthorized", line: "Should be rejected" } })
          .pipe(Effect.flip);
        assert.include(workerPlanErr.reason, "delegated manager");
        const workerChanErr = yield* swarm
          .channel(editorAId, { op: "create", channel: "rogue" })
          .pipe(Effect.flip);
        assert.include(workerChanErr.reason, "delegated manager");

        // Delegated manager can set rich plan, manage channels, spawn successor manager, and kill workers (not coordinator).
        yield* swarm.add(coordinatorId, {
          name: "orchestrator",
          brief: "Drive milestones",
          manager: true,
        });
        assert.include(launchedPrompts.at(-1) ?? "", "<swarm_manager>");

        const snapBeforeMgr = yield* swarm.snapshot(coordinatorId);
        const auditorMember = snapBeforeMgr!.members.find((m) => m.name === "auditor")!;
        const orchestratorMember = snapBeforeMgr!.members.find((m) => m.name === "orchestrator")!;
        assert.isTrue(auditorMember.readOnly);
        assert.isTrue(orchestratorMember.canManage);
        assert.isDefined(auditorMember.scratchDir);
        assert.isTrue(yield* fs.exists(auditorMember.scratchDir!));

        const orchestratorId = orchestratorMember.threadId;
        yield* swarm.setPlan(orchestratorId, {
          goal: { title: "Ship Teamwork v2", line: "3 review gates + final audit" },
          mode: "general",
          integrityMode: "development",
          projectDir: "/repo",
          artifacts: [{ label: "Plan", path: "/repo/plan.md" }],
          milestones: [
            {
              id: "m1",
              title: "Foundation",
              status: "passed",
              gates: { critic: "passed", challenger: "passed", auditor: "passed" },
            },
            {
              id: "m2",
              title: "Verification",
              status: "verifying",
              gates: { critic: "passed", challenger: "running", auditor: "pending" },
            },
          ],
          rounds: [{ round: 0, status: "fixed", worker: "editor-a", summary: "Initial pass" }],
          finalAudit: { status: "running", summary: "Auditing build" },
        });
        yield* swarm.channel(orchestratorId, { op: "create", channel: "milestone-2" });
        yield* swarm.add(orchestratorId, {
          name: "orchestrator-2",
          brief: "Take over milestone 2",
          manager: true,
        });
        const killCoordErr = yield* swarm.kill(orchestratorId, "coordinator").pipe(Effect.flip);
        assert.include(killCoordErr.reason, "coordinator");
        yield* swarm.kill(orchestratorId, "editor-b");

        const snapAfterMgr = yield* swarm.snapshot(coordinatorId);
        assert.strictEqual(snapAfterMgr?.plan?.integrityMode, "development");
        assert.lengthOf(snapAfterMgr?.plan?.milestones ?? [], 2);
        assert.lengthOf(snapAfterMgr?.plan?.rounds ?? [], 1);
        assert.strictEqual(snapAfterMgr?.plan?.finalAudit?.status, "running");
        assert.isTrue(
          snapAfterMgr?.members.find((m) => m.name === "orchestrator-2")?.canManage === true,
        );

        const statusText = yield* swarm.status(coordinatorId);
        assert.include(statusText, "(teamwork)");
        assert.include(statusText, "worker, manager,");
        assert.include(statusText, "worker, read-only,");
        assert.include(statusText, "milestones=1/2");
      }),
    ).pipe(Effect.provide(NodeServices.layer)),
);

it.effect("wakes a parked swarm_wait immediately when the waiting member is killed", () =>
  withSwarmHarness(({ swarm, coordinatorId, workerId }) =>
    Effect.gen(function* () {
      const waitFiber = yield* Effect.forkChild(
        swarm.wait(workerId, { timeoutSeconds: 45, mentionsOnly: true }),
      );
      yield* Effect.yieldNow;
      yield* Effect.yieldNow;

      yield* swarm.kill(coordinatorId, "worker");

      // Must resolve immediately on kill without advancing the 45s wait timer.
      const waited = yield* Fiber.join(waitFiber);
      assert.isFalse(waited.timedOut);
      assert.strictEqual(waited.posts, "(nothing yet)");
    }),
  ).pipe(Effect.provide(NodeServices.layer)),
);

it.effect(
  "still notifies parked waiters and removes temp file when snapshot rename fails transiently",
  () =>
    Effect.scoped(
      Effect.gen(function* () {
        const realFs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const stateDir = yield* realFs.makeTempDirectoryScoped({ prefix: "agy-swarm-save-" });
        const coordinatorId = ThreadId.make("thread:coordinator-save");
        const shells = new Map<ThreadId, OrchestrationV2ThreadShell>([
          [coordinatorId, makeShell(coordinatorId, "completed")],
        ]);
        const events = yield* PubSub.unbounded<OrchestrationV2DomainEvent>();
        const eventsSubscribed = yield* Deferred.make<void>();
        let failNextRename = false;

        const flakyFs: FileSystem.FileSystem = {
          ...realFs,
          rename: (oldPath, newPath) => {
            if (failNextRename) {
              failNextRename = false;
              return Effect.fail(new Error("EPERM: transient antivirus lock") as never);
            }
            return realFs.rename(oldPath, newPath);
          },
        };

        const threads = {
          getThreadShell: (threadId: ThreadId) =>
            Effect.succeed(shells.get(threadId) ?? makeShell(threadId, "completed")),
          sendToThread: () => Effect.succeed({} as never),
          dispatch: () => Effect.succeed({} as never),
          streamDomainEvents: Stream.unwrap(
            Effect.gen(function* () {
              const subscription = yield* PubSub.subscribe(events);
              yield* Deferred.succeed(eventsSubscribed, undefined);
              return Stream.fromSubscription(subscription);
            }),
          ),
        } as unknown as ThreadManagementService.ThreadManagementService["Service"];
        const launches = {
          launch: (input: { readonly threadId: ThreadId }) =>
            Effect.sync(() => {
              shells.set(input.threadId, makeShell(input.threadId, "running"));
              return {} as never;
            }),
        } as unknown as ThreadLaunchService.ThreadLaunchService["Service"];
        const providers = {
          getProviders: Effect.succeed([]),
        } as unknown as ProviderRegistry.ProviderRegistry["Service"];
        const gitWorkflow = {
          localStatus: () =>
            Effect.succeed({
              isRepo: true,
              hasPrimaryRemote: false,
              isDefaultRef: false,
              refName: null,
              hasWorkingTreeChanges: false,
              workingTree: { files: [], insertions: 0, deletions: 0 },
            }),
          repositoryRoot: () => Effect.succeed("/repo"),
          createWorktree: () =>
            Effect.succeed({ worktree: { path: "/repo-wt/tmp", refName: "swarm/tmp" } }),
          removeWorktree: () => Effect.void,
          deleteLocalBranch: () => Effect.void,
        } as unknown as GitWorkflowService.GitWorkflowService["Service"];
        const projects = {
          getById: () => Effect.succeedSome({ id: projectId, workspaceRoot: "/repo" }),
        } as unknown as ProjectService.ProjectService["Service"];

        const layer = AgySwarm.layer.pipe(
          Layer.provide(
            Layer.mergeAll(
              Layer.succeed(FileSystem.FileSystem, flakyFs),
              Layer.succeed(ServerConfig.ServerConfig, {
                stateDir,
              } as ServerConfig.ServerConfig["Service"]),
              Layer.succeed(ThreadManagementService.ThreadManagementService, threads),
              Layer.succeed(ThreadLaunchService.ThreadLaunchService, launches),
              Layer.succeed(ProviderRegistry.ProviderRegistry, providers),
              Layer.succeed(GitWorkflowService.GitWorkflowService, gitWorkflow),
              Layer.succeed(ProjectService.ProjectService, projects),
            ),
          ),
        );
        const built = yield* Layer.build(layer);
        const swarm = Context.get(built, AgySwarm.AgySwarm);
        yield* Deferred.await(eventsSubscribed);
        yield* swarm.add(coordinatorId, { name: "worker", brief: "listen" });
        const snap = yield* swarm.snapshot(coordinatorId);
        const workerId = snap!.members.find((m) => m.name === "worker")!.threadId;

        const waitFiber = yield* Effect.forkChild(
          swarm.wait(workerId, { timeoutSeconds: 45, mentionsOnly: true }),
        );
        yield* Effect.yieldNow;
        yield* Effect.yieldNow;

        failNextRename = true;
        yield* swarm.post(coordinatorId, { text: "@worker wake despite disk error" });

        const waited = yield* Fiber.join(waitFiber);
        assert.isFalse(waited.timedOut);
        assert.include(waited.posts, "wake despite disk error");

        const files = yield* realFs.readDirectory(path.join(stateDir, "agy", "swarms"));
        assert.isFalse(
          files.some((file) => file.includes(".tmp")),
          `expected no orphaned .tmp files, found: ${files.join(", ")}`,
        );
      }),
    ).pipe(Effect.provide(NodeServices.layer)),
);

it.effect("cleans up forked worktree and branch when delivering the initial brief fails", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const stateDir = yield* fs.makeTempDirectoryScoped({ prefix: "agy-swarm-fork-cleanup-" });
      const coordinatorId = ThreadId.make("thread:coordinator-fork-cleanup");
      const shells = new Map<ThreadId, OrchestrationV2ThreadShell>([
        [coordinatorId, makeShell(coordinatorId, "completed")],
      ]);
      const events = yield* PubSub.unbounded<OrchestrationV2DomainEvent>();
      const eventsSubscribed = yield* Deferred.make<void>();
      const createdWorktrees: Array<string> = [];
      const removedWorktrees: Array<string> = [];
      const deletedBranches: Array<string> = [];

      const threads = {
        getThreadShell: (threadId: ThreadId) =>
          Effect.succeed(shells.get(threadId) ?? makeShell(threadId, "completed")),
        sendToThread: () =>
          Effect.fail(new AgySwarm.AgySwarmError({ reason: "simulated brief delivery failure" })),
        dispatch: () => Effect.succeed({} as never),
        streamDomainEvents: Stream.unwrap(
          Effect.gen(function* () {
            const subscription = yield* PubSub.subscribe(events);
            yield* Deferred.succeed(eventsSubscribed, undefined);
            return Stream.fromSubscription(subscription);
          }),
        ),
      } as unknown as ThreadManagementService.ThreadManagementService["Service"];
      const launches = {
        launch: () => Effect.succeed({} as never),
        forkThread: (input: { readonly threadId: ThreadId }) =>
          Effect.sync(() => {
            const shell = makeShell(input.threadId, "completed");
            shells.set(input.threadId, shell);
            return {
              threadId: input.threadId,
              projection: { thread: shell },
              resumed: false,
            } as never;
          }),
      } as unknown as ThreadLaunchService.ThreadLaunchService["Service"];
      const providers = {
        getProviders: Effect.succeed([]),
      } as unknown as ProviderRegistry.ProviderRegistry["Service"];
      const gitWorkflow = {
        localStatus: () =>
          Effect.succeed({
            isRepo: true,
            hasPrimaryRemote: false,
            isDefaultRef: false,
            refName: null,
            hasWorkingTreeChanges: false,
            workingTree: { files: [], insertions: 0, deletions: 0 },
          }),
        repositoryRoot: () => Effect.succeed("/repo"),
        createWorktree: (input: { readonly newRefName?: string | null }) =>
          Effect.sync(() => {
            const wtPath = `/repo-wt/${input.newRefName ?? "fork"}`;
            createdWorktrees.push(wtPath);
            return { worktree: { path: wtPath, refName: input.newRefName ?? "swarm/fork" } };
          }),
        removeWorktree: (input: { readonly path: string }) =>
          Effect.sync(() => {
            removedWorktrees.push(input.path);
          }),
        deleteLocalBranch: (input: { readonly refName: string }) =>
          Effect.sync(() => {
            deletedBranches.push(input.refName);
          }),
      } as unknown as GitWorkflowService.GitWorkflowService["Service"];
      const projects = {
        getById: () => Effect.succeedSome({ id: projectId, workspaceRoot: "/repo" }),
      } as unknown as ProjectService.ProjectService["Service"];

      const layer = AgySwarm.layer.pipe(
        Layer.provide(
          Layer.mergeAll(
            Layer.succeed(ServerConfig.ServerConfig, {
              stateDir,
            } as ServerConfig.ServerConfig["Service"]),
            Layer.succeed(ThreadManagementService.ThreadManagementService, threads),
            Layer.succeed(ThreadLaunchService.ThreadLaunchService, launches),
            Layer.succeed(ProviderRegistry.ProviderRegistry, providers),
            Layer.succeed(GitWorkflowService.GitWorkflowService, gitWorkflow),
            Layer.succeed(ProjectService.ProjectService, projects),
          ),
        ),
      );
      const built = yield* Layer.build(layer);
      const swarm = Context.get(built, AgySwarm.AgySwarm);
      yield* Deferred.await(eventsSubscribed);

      const err = yield* swarm
        .add(coordinatorId, {
          name: "forked-fail",
          brief: "should fail on send",
          fork: "coordinator",
          workspace: "worktree",
        })
        .pipe(Effect.flip);
      assert.include(err.reason, "simulated brief delivery failure");
      assert.lengthOf(createdWorktrees, 1);
      assert.deepStrictEqual(removedWorktrees, createdWorktrees);
      assert.lengthOf(deletedBranches, 1);
    }),
  ).pipe(Effect.provide(NodeServices.layer)),
);

it.effect("targeted read_board{seqs} fetches cited posts without advancing lastReadSeq", () =>
  withSwarmHarness(({ swarm, coordinatorId, workerId }) =>
    Effect.gen(function* () {
      const p2 = yield* swarm.post(workerId, { text: "first note" });
      const p3 = yield* swarm.post(workerId, { text: "second note" });
      const p4 = yield* swarm.post(workerId, { text: "third note" });

      const targeted = yield* swarm.read(coordinatorId, { seqs: [p3.seq] });
      assert.include(targeted.posts, "second note");
      assert.notInclude(targeted.posts, "first note");
      assert.notInclude(targeted.posts, "third note");

      // Coordinator's unread cursor must remain before p2.
      const sequential = yield* swarm.read(coordinatorId, {});
      assert.include(sequential.posts, "first note");
      assert.include(sequential.posts, "third note");
      assert.strictEqual(sequential.head, p4.seq);
      assert.isBelow(p2.seq, p4.seq);

      // Targeted read_board{seqs} lists omitted seq numbers if oversized.
      const big1 = yield* swarm.post(workerId, { text: "A".repeat(5_000) });
      const big2 = yield* swarm.post(workerId, { text: "B".repeat(5_000) });
      const truncated = yield* swarm.read(coordinatorId, { seqs: [big1.seq, big2.seq] });
      assert.include(truncated.posts, "A".repeat(5_000));
      assert.notInclude(truncated.posts, "B".repeat(5_000));
      assert.include(truncated.posts, `#${big2.seq}`);
    }),
  ),
);

it.effect(
  "status displays live ctx, cache %, and near-compaction alerts, plus aligned sharedDir preamble",
  () =>
    withSwarmHarness(({ swarm, coordinatorId, workerId, launchedPrompts, emitTurnUsage }) =>
      Effect.gen(function* () {
        yield* swarm.add(coordinatorId, { name: "reviewer", brief: "review code" });
        assert.isAtLeast(launchedPrompts.length, 2);
        const firstPrompt = launchedPrompts[0]!.text;
        const secondPrompt = launchedPrompts[1]!.text;
        // Both workers share an identical preamble prefix up through their shared swarm directory.
        const prefixCut = firstPrompt.indexOf("- Worker identity:");
        assert.isAbove(prefixCut, 100);
        assert.strictEqual(firstPrompt.slice(0, prefixCut), secondPrompt.slice(0, prefixCut));
        assert.include(firstPrompt, "Shared swarm directory");

        yield* emitTurnUsage(workerId, "turn-1", {
          usedTokens: 150_000,
          maxTokens: 200_000,
          inputTokens: 100_000,
          cachedInputTokens: 92_000,
          outputTokens: 1_500,
        });
        yield* Effect.yieldNow;
        yield* Effect.yieldNow;

        const text = yield* swarm.status(coordinatorId);
        assert.include(text, "ctx ~150k/200k [near compaction], cache 92%");
      }),
    ),
);

it.effect(
  "updates ACP live context telemetry from provider-thread.updated and clears near-compaction on null",
  () =>
    withSwarmHarness(({ swarm, coordinatorId, workerId, emitProviderThreadContext }) =>
      Effect.gen(function* () {
        yield* emitProviderThreadContext(workerId, {
          usedTokens: 160_000,
          maxTokens: 200_000,
        });
        yield* Effect.yieldNow;
        yield* Effect.yieldNow;
        // Acquire and release the swarm lock so the async save finishes before emitting null.
        yield* swarm.read(coordinatorId, {});

        const saturated = yield* swarm.status(coordinatorId);
        assert.include(saturated, "ctx ~160k/200k [near compaction]");

        yield* emitProviderThreadContext(workerId, null);
        yield* Effect.yieldNow;
        yield* Effect.yieldNow;
        yield* swarm.read(coordinatorId, {});

        const compacted = yield* swarm.status(coordinatorId);
        assert.notInclude(compacted, "[near compaction]");
        assert.notInclude(compacted, "ctx ~160k");
      }),
    ),
);

it.effect(
  "coalesces routine coordinator wakes while other workers run and flushes on completion or timer",
  () =>
    withSwarmHarness(
      ({ swarm, coordinatorId, workerId, sent, setStatus, emitRunStatus, nextWake }) =>
        Effect.gen(function* () {
          yield* swarm.add(coordinatorId, { name: "worker-2", brief: "parallel work" });
          const snap = yield* swarm.snapshot(coordinatorId);
          const worker2Id = snap!.members.find((member) => member.name === "worker-2")!.threadId;

          // Posting worker remains "running" while posting mid-turn; worker-2 is also "running" -> coalesce.
          yield* swarm.post(workerId, { text: "@coordinator first batch result" });
          yield* Effect.yieldNow;
          assert.lengthOf(sent, 0);

          // Urgent [error] / blocker wakes immediately even while worker-2 runs.
          const wake1 = nextWake();
          yield* swarm.post(workerId, { text: "@coordinator [blocked] missing env" });
          yield* wake1;
          assert.lengthOf(sent, 1);
          assert.include(sent[0]!.text, "first batch result");
          assert.include(sent[0]!.text, "[blocked] missing env");

          // Coordinator ends its turn; another routine post while worker-2 runs coalesces.
          setStatus(coordinatorId, "completed");
          yield* emitRunStatus(coordinatorId, "completed");
          yield* swarm.post(workerId, { text: "@coordinator follow-up" });
          yield* Effect.yieldNow;
          assert.lengthOf(sent, 1);

          // When worker-2 finishes while posting worker is still running, coalesce stays armed until worker also finishes.
          setStatus(worker2Id, "completed");
          yield* emitRunStatus(worker2Id, "completed");
          yield* Effect.yieldNow;
          assert.lengthOf(sent, 1);

          const wake2 = nextWake();
          setStatus(workerId, "completed");
          yield* emitRunStatus(workerId, "completed");
          yield* wake2;
          assert.lengthOf(sent, 2);
          assert.include(sent[1]!.text, "follow-up");

          // When ONLY the posting worker is still "running" (no other working workers), coordinator wakes immediately.
          setStatus(coordinatorId, "completed");
          yield* emitRunStatus(coordinatorId, "completed");
          setStatus(workerId, "running");
          const wakeSolo = nextWake();
          yield* swarm.post(workerId, { text: "@coordinator only me running" });
          yield* wakeSolo;
          assert.lengthOf(sent, 3);
          assert.include(sent[2]!.text, "only me running");

          // Next coalesced wake also fires automatically after wakeCoalesceMs elapses.
          setStatus(coordinatorId, "completed");
          yield* emitRunStatus(coordinatorId, "completed");
          setStatus(worker2Id, "running");
          yield* swarm.post(workerId, { text: "@coordinator timer wake" });
          yield* Effect.yieldNow;
          assert.lengthOf(sent, 3);

          const wake3 = nextWake();
          yield* TestClock.adjust("4100 millis");
          yield* wake3;
          assert.lengthOf(sent, 4);
          assert.include(sent[3]!.text, "timer wake");
        }),
      { tuning: { wakeCoalesceMs: 4_000, wakeCoalesceMaxMs: 8_000, batchWarmupStaggerMs: 0 } },
    ),
);

it.effect(
  "staggers same-model non-forked worker batches until usage/context event or timeout, ignoring empty running turns",
  () =>
    withSwarmHarness(
      ({
        swarm,
        coordinatorId,
        launchedPrompts,
        emitTurnStarted,
        emitProviderThreadContext,
        nextLaunch,
      }) =>
        Effect.gen(function* () {
          const beforeCount = launchedPrompts.length;
          const firstLaunch = nextLaunch();
          const addFiber = yield* Effect.forkChild(
            swarm.add(coordinatorId, {
              workers: [
                { name: "leader", brief: "first" },
                { name: "follower", brief: "second" },
              ],
            }),
          );
          yield* firstLaunch;
          yield* Effect.yieldNow;

          // Only wave-1 leader has started so far; follower waits for leader warmup signal.
          assert.lengthOf(launchedPrompts, beforeCount + 1);
          const leaderThreadId = launchedPrompts[beforeCount]!.threadId;

          // Empty status:"running" provider-turn.updated must NOT prematurely release follower.
          yield* emitTurnStarted(leaderThreadId, "turn-empty");
          yield* Effect.yieldNow;
          yield* Effect.yieldNow;
          assert.lengthOf(launchedPrompts, beforeCount + 1);

          // ACP contextUsage with usedTokens > 0 cleanly releases follower.
          yield* emitProviderThreadContext(leaderThreadId, {
            usedTokens: 1_000,
            maxTokens: 200_000,
          });
          yield* Fiber.join(addFiber);

          assert.lengthOf(launchedPrompts, beforeCount + 2);
        }),
      { tuning: { wakeCoalesceMs: 0, batchWarmupStaggerMs: 2_000 } },
    ),
);

it.effect(
  "scales near-compaction threshold by autoCompactThreshold (85%) or maxContextTokens (75%) instead of capping at 140k",
  () =>
    withSwarmHarness(
      ({ swarm, coordinatorId, workerId, sent, emitProviderThreadContext, nextWake }) =>
        Effect.gen(function* () {
          // 150k / 452k (~33%) must NOT trigger [near compaction].
          yield* emitProviderThreadContext(workerId, {
            usedTokens: 150_000,
            maxTokens: 452_144,
          });
          yield* Effect.yieldNow;
          yield* Effect.yieldNow;
          yield* swarm.read(coordinatorId, {});

          const healthyStatus = yield* swarm.status(coordinatorId);
          assert.include(healthyStatus, "ctx ~150k/452k");
          assert.notInclude(healthyStatus, "[near compaction]");

          // 340k / 452k (>75%) triggers [near compaction] and surfaces context pressure in coordinator wakes.
          yield* emitProviderThreadContext(workerId, {
            usedTokens: 340_000,
            maxTokens: 452_144,
          });
          yield* Effect.yieldNow;
          yield* Effect.yieldNow;

          const pressureStatus = yield* swarm.status(coordinatorId);
          assert.include(pressureStatus, "ctx ~340k/452k [near compaction]");

          const wake = nextWake();
          yield* swarm.post(workerId, { text: "@coordinator finished slice 1" });
          yield* wake;
          assert.lengthOf(sent, 1);
          assert.include(
            sent[0]!.text,
            "Context pressure: @worker (ctx ~340k/452k [near compaction])",
          );
        }),
    ),
);

it("isNearCompaction uses autoCompactThreshold (85%), maxContextTokens (75%), and 140k fallback only when unknown", () => {
  const base = {
    inputTokens: 0,
    outputTokens: 0,
    cachedInputTokens: 0,
    reasoningTokens: 0,
    totalTokens: 0,
    turns: 0,
  };
  assert.isFalse(
    AgySwarm.isNearCompaction({ ...base, lastContextTokens: 140_000, maxContextTokens: 550_000 }),
  );
  assert.isFalse(
    AgySwarm.isNearCompaction({ ...base, lastContextTokens: 380_000, maxContextTokens: 550_000 }),
  );
  assert.isTrue(
    AgySwarm.isNearCompaction({ ...base, lastContextTokens: 413_000, maxContextTokens: 550_000 }),
  );
  assert.isFalse(
    AgySwarm.isNearCompaction({
      ...base,
      lastContextTokens: 330_000,
      maxContextTokens: 550_000,
      autoCompactThreshold: 400_000,
    }),
  );
  assert.isTrue(
    AgySwarm.isNearCompaction({
      ...base,
      lastContextTokens: 340_000,
      maxContextTokens: 550_000,
      autoCompactThreshold: 400_000,
    }),
  );
  assert.isTrue(
    AgySwarm.isNearCompaction({ ...base, lastContextTokens: 140_000, maxContextTokens: null }),
  );
});

it.effect(
  "detects rapid compaction loops on a worker, flags status, and alerts both worker and coordinator wakes",
  () =>
    withSwarmHarness(
      ({ swarm, coordinatorId, workerId, sent, setStatus, emitProviderThreadContext, nextWake }) =>
        Effect.gen(function* () {
          // Single compaction does not trigger a loop alert.
          yield* emitProviderThreadContext(workerId, {
            usedTokens: 150_000,
            maxTokens: 300_000,
          });
          yield* Effect.yieldNow;
          yield* emitProviderThreadContext(workerId, {
            usedTokens: 32_000,
            maxTokens: 300_000,
          });
          yield* Effect.yieldNow;
          yield* Effect.yieldNow;
          const afterOne = yield* swarm.status(coordinatorId);
          assert.include(afterOne, "1 compaction");
          assert.notInclude(afterOne, "[compaction loop]");

          // Second compaction within the loop window (past debounce) triggers loop detection.
          yield* TestClock.adjust("20 seconds");
          yield* emitProviderThreadContext(workerId, {
            usedTokens: 145_000,
            maxTokens: 300_000,
          });
          yield* Effect.yieldNow;
          yield* emitProviderThreadContext(workerId, {
            usedTokens: 34_000,
            maxTokens: 300_000,
          });
          yield* Effect.yieldNow;
          yield* Effect.yieldNow;

          const afterTwo = yield* swarm.status(coordinatorId);
          assert.include(afterTwo, "ctx ~34k/300k [compaction loop], 2 compactions");

          yield* swarm.read(coordinatorId, {});
          const coordWake = nextWake();
          yield* swarm.post(workerId, { text: "@coordinator still digging" });
          yield* coordWake;
          assert.include(
            sent.at(-1)!.text,
            "Compaction loop: @worker (ctx ~34k/300k [compaction loop]): replace with a fresh worker",
          );

          setStatus(workerId, "completed");
          const workerWake = nextWake();
          yield* swarm.post(coordinatorId, { text: "@worker status?" });
          yield* workerWake;
          assert.include(
            sent.at(-1)!.text,
            "Compaction loop (ctx ~34k/300k [compaction loop], 2 compactions in 15m): stop re-reading files",
          );
        }),
    ),
);

it.live(
  "guards against consecutive swarm_wait timeouts in one turn and resets on turn completion or board action",
  () =>
    withSwarmHarness(({ swarm, coordinatorId, workerId, emitRunStatus, awaitDomainSubscription }) =>
      Effect.gen(function* () {
        const firstResult = yield* swarm.wait(coordinatorId, { timeoutSeconds: 1 });
        assert.isTrue(firstResult.timedOut);
        assert.include(firstResult.posts, "Do NOT call swarm_wait again in a loop");

        // Second wait in the same turn with no new posts/actions refuses immediately without blocking.
        const refused = yield* swarm.wait(coordinatorId, { timeoutSeconds: 1 }).pipe(Effect.flip);
        assert.include(refused.message, "Already timed out waiting for board posts in this turn");

        // Ending the turn via run.updated resets the guard.
        yield* emitRunStatus(coordinatorId, "completed");
        yield* Effect.yieldNow;
        yield* Effect.yieldNow;

        const secondResult = yield* swarm.wait(coordinatorId, { timeoutSeconds: 1 });
        assert.isTrue(secondResult.timedOut);

        // An active board action also resets the guard before another wait.
        yield* swarm.post(coordinatorId, { text: "@worker checking in" });
        const subscribed = awaitDomainSubscription();
        const watcherReady = yield* Deferred.make<void>();
        const parked = yield* Deferred.make<void>();
        const watcher = yield* Effect.forkChild(
          Stream.runForEach(swarm.changes(coordinatorId), (snap) =>
            Effect.gen(function* () {
              yield* Deferred.succeed(watcherReady, undefined);
              if (
                snap?.members.find((member) => member.name === "coordinator")?.activity ===
                "swarm_wait"
              ) {
                yield* Deferred.succeed(parked, undefined);
              }
            }),
          ),
        );
        yield* Deferred.await(watcherReady);
        yield* subscribed;
        const waiter = yield* Effect.forkChild(swarm.wait(coordinatorId, { timeoutSeconds: 10 }));
        yield* Deferred.await(parked);
        yield* swarm.post(workerId, { text: "@coordinator arrived" });
        const arrived = yield* Fiber.join(waiter);
        assert.isFalse(arrived.timedOut);
        assert.include(arrived.posts, "arrived");
        yield* Fiber.interrupt(watcher);
      }),
    ),
);

it.effect("skips batchWarmupStaggerMs for Antigravity worker batches", () =>
  withSwarmHarness(
    ({ swarm, coordinatorId, launchedPrompts, setModelSelection }) =>
      Effect.gen(function* () {
        setModelSelection(coordinatorId, {
          instanceId: ProviderInstanceId.make("antigravity"),
          model: "gemini-4-neon",
        });
        const beforeCount = launchedPrompts.length;
        const addFiber = yield* Effect.forkChild(
          swarm.add(coordinatorId, {
            workers: [
              { name: "agy-1", brief: "first" },
              { name: "agy-2", brief: "second" },
            ],
          }),
        );
        // Must launch all Antigravity workers immediately without waiting for warmup signal or TestClock.
        yield* Fiber.join(addFiber);
        assert.lengthOf(launchedPrompts, beforeCount + 2);
      }),
    { tuning: { wakeCoalesceMs: 0, batchWarmupStaggerMs: 2_000 } },
  ),
);

it.effect(
  "registers wave-1 workers before launch finishes so fast posts resolve to the same swarm",
  () =>
    withSwarmHarness(
      ({ swarm, coordinatorId, launchedPrompts, nextLaunch, emitProviderThreadContext }) =>
        Effect.gen(function* () {
          const before = launchedPrompts.length;
          const firstLaunch = nextLaunch();
          const addFiber = yield* Effect.forkChild(
            swarm.add(coordinatorId, {
              workers: [
                { name: "fast-1", brief: "first" },
                { name: "slow-2", brief: "second" },
              ],
            }),
          );
          yield* firstLaunch;
          const fastThreadId = launchedPrompts[before]!.threadId;

          // fast-1 posts while slow-2 is still waiting to launch.
          const posted = yield* swarm.post(fastThreadId, { text: "@coordinator already started" });
          assert.isAbove(posted.seq, 0);
          const snapDuringLaunch = yield* swarm.snapshot(fastThreadId);
          const coordSnap = yield* swarm.snapshot(coordinatorId);
          assert.strictEqual(snapDuringLaunch?.id, coordSnap?.id);

          // Unblock slow-2 and verify both settle cleanly in the same swarm.
          yield* emitProviderThreadContext(fastThreadId, { usedTokens: 500, maxTokens: 200_000 });
          yield* Fiber.join(addFiber);
          const finalSnap = yield* swarm.snapshot(coordinatorId);
          assert.include(
            finalSnap!.posts.map((post) => post.text),
            "@coordinator already started",
          );
        }),
      { tuning: { wakeCoalesceMs: 0, batchWarmupStaggerMs: 2_000 } },
    ),
);

it.effect(
  "workers inherit linkOrigin and runtimeMode while preventing plan-mode leakage on readOnly workers",
  () =>
    withSwarmHarness(({ swarm, coordinatorId, launchedPrompts, setShellFields }) =>
      Effect.gen(function* () {
        const origin = { environmentId: "env:remote", threadId: "thread:remote" };
        setShellFields(coordinatorId, {
          interactionMode: "plan",
          runtimeMode: "full-access",
          linkOrigin: origin as unknown as OrchestrationV2ThreadShell["linkOrigin"],
        });
        const before = launchedPrompts.length;
        yield* swarm.add(coordinatorId, { name: "writer", brief: "edit files" });
        yield* swarm.add(coordinatorId, { name: "auditor", brief: "read only", readOnly: true });
        assert.strictEqual(launchedPrompts[before]!.interactionMode, "default");
        assert.strictEqual(launchedPrompts[before]!.runtimeMode, "full-access");
        assert.deepStrictEqual(launchedPrompts[before]!.linkOrigin, origin);
        assert.strictEqual(launchedPrompts[before + 1]!.interactionMode, "plan");
        assert.strictEqual(launchedPrompts[before + 1]!.runtimeMode, "full-access");
        assert.deepStrictEqual(launchedPrompts[before + 1]!.linkOrigin, origin);
      }),
    ),
);

it.effect("killing a worker preserves a worktree still shared by another live member", () =>
  withSwarmHarness(({ swarm, coordinatorId, removedWorktrees, setShellFields }) =>
    Effect.gen(function* () {
      yield* swarm.add(coordinatorId, {
        name: "wt-lead",
        brief: "own worktree",
        workspace: "worktree",
      });
      const snapAfterLead = yield* swarm.snapshot(coordinatorId);
      const lead = snapAfterLead!.members.find((member) => member.name === "wt-lead")!;
      assert.isNotNull(lead.worktreePath);

      // Lead spawns a helper in its inherited worktree; killing lead must not delete helper's worktree.
      setShellFields(lead.threadId, { worktreePath: lead.worktreePath ?? null });
      yield* swarm.add(lead.threadId, { name: "wt-helper", brief: "assist in same worktree" });

      const killOutput = yield* swarm.kill(coordinatorId, "wt-lead");
      assert.include(killOutput, "Kept shared worktree");
      assert.deepStrictEqual(removedWorktrees, []);
    }),
  ),
);

it.effect(
  "mentions-only swarm_wait leaves unread non-mention posts intact and does not replay mentions",
  () =>
    withSwarmHarness(({ swarm, coordinatorId, workerId, setStatus }) =>
      Effect.gen(function* () {
        setStatus(coordinatorId, "running");
        yield* swarm.post(workerId, { text: "background status without mention" });
        yield* swarm.post(workerId, { text: "@coordinator attention please" });

        const waited = yield* swarm.wait(coordinatorId, { timeoutSeconds: 1, mentionsOnly: true });
        assert.isFalse(waited.timedOut);
        assert.include(waited.posts, "attention please");

        // Unread non-mention post must still appear on the next read_board call.
        const read = yield* swarm.read(coordinatorId, {});
        assert.include(read.posts, "background status without mention");
      }),
    ),
);

it.effect(
  "enforces manager model permissions and blocks killed members or archived channel joins",
  () =>
    withSwarmHarness(({ swarm, coordinatorId, workerId }) =>
      Effect.gen(function* () {
        yield* swarm.add(coordinatorId, {
          name: "lead",
          brief: "manage workers",
          manager: true,
        });
        const snap = yield* swarm.snapshot(coordinatorId);
        const leadId = snap!.members.find((member) => member.name === "lead")!.threadId;

        // Delegated manager cannot switch the coordinator's model.
        const coordSwitch = yield* swarm
          .setModel(leadId, { name: "coordinator", model: "gpt-5" })
          .pipe(Effect.flip);
        assert.include(coordSwitch.message, "Only the coordinator");

        // Archived channel cannot be joined.
        yield* swarm.channel(coordinatorId, { op: "create", channel: "old" });
        yield* swarm.channel(coordinatorId, { op: "archive", channel: "old" });
        const joinArchived = yield* swarm
          .channel(coordinatorId, { op: "join", channel: "old", name: "worker" })
          .pipe(Effect.flip);
        assert.include(joinArchived.message, "archived");

        // Killed member cannot join channels or update plan, and cannot be joined by coordinator.
        yield* swarm.kill(coordinatorId, "worker");
        const killedPlan = yield* swarm
          .setPlan(workerId, { goal: { title: "nope", line: "retired" } })
          .pipe(Effect.flip);
        assert.include(killedPlan.message, "removed");

        yield* swarm.channel(coordinatorId, { op: "create", channel: "fresh" });
        const joinKilled = yield* swarm
          .channel(coordinatorId, { op: "join", channel: "fresh", name: "worker" })
          .pipe(Effect.flip);
        assert.include(joinKilled.message, "removed");
      }),
    ),
);

it.effect(
  "populates concise live member.activity from discrete tool turn-item events and dedupes identical labels",
  () =>
    withSwarmHarness(({ swarm, coordinatorId, workerId, emitTurnItem, awaitDomainSubscription }) =>
      Effect.gen(function* () {
        const snapshots = yield* Queue.unbounded<AgySwarmSnapshot | null>();
        const subscribed = awaitDomainSubscription();
        const watcher = yield* Effect.forkChild(
          Stream.runForEach(swarm.changes(coordinatorId), (snap) =>
            Queue.offer(snapshots, snap).pipe(Effect.asVoid),
          ),
        );
        const initial = yield* Queue.take(snapshots);
        assert.isNull(initial?.members.find((member) => member.name === "worker")?.activity);
        yield* subscribed;

        const cases: ReadonlyArray<{
          readonly item: Record<string, unknown> & {
            readonly type: OrchestrationV2TurnItem["type"];
          };
          readonly expected: string;
        }> = [
          {
            item: {
              type: "file_change",
              fileName: "apps/web/src/components/swarm/SwarmPanel.tsx",
            },
            expected: "Edit SwarmPanel.tsx",
          },
          {
            item: {
              type: "file_change",
              fileName: "apps/server/src/agy/swarm/NewFile.ts",
              changes: [
                { operation: "create", path: "apps/server/src/agy/swarm/NewFile.ts" },
                { operation: "update", path: "apps/server/src/agy/swarm/AgySwarm.ts" },
              ],
            },
            expected: "Write NewFile.ts (+1)",
          },
          {
            item: {
              type: "command_execution",
              input: "vp test run apps/server/src/agy/swarm/AgySwarm.test.ts\necho done",
            },
            expected: "Run vp test run apps/server/src/agy/swarm/AgySwarm.test.ts",
          },
          {
            item: {
              type: "file_search",
              pattern: "swarm",
            },
            expected: "Search swarm",
          },
          {
            item: {
              type: "web_search",
              patterns: ["effect stream debounce"],
            },
            expected: "Web search effect stream debounce",
          },
          {
            item: {
              type: "dynamic_tool",
              toolName: "read_file",
              input: { Path: "C:\\repo\\apps\\server\\src\\agy\\swarm\\AgySwarm.ts" },
            },
            expected: "Read AgySwarm.ts",
          },
          {
            item: {
              type: "dynamic_tool",
              toolName: "Grep",
              input: { pattern: "liveState", path: "apps/server/src/agy/swarm" },
            },
            expected: "Search liveState in swarm",
          },
          {
            item: {
              type: "dynamic_tool",
              toolName: "t3_swarm",
              input: { action: "status" },
            },
            expected: "t3_swarm",
          },
          {
            item: {
              type: "subagent",
              title: "Audit swarm panel",
              prompt: "Inspect swarm UI",
            },
            expected: "Subagent: Audit swarm panel",
          },
          {
            item: {
              type: "todo_list",
              planId: "plan:1",
              steps: [
                { id: "1", text: "Read blueprint", status: "completed" },
                { id: "2", text: "Track live tool activity", status: "running" },
              ],
            },
            expected: "Track live tool activity",
          },
          {
            item: {
              type: "todo_list",
              planId: "plan:1",
              steps: [
                { id: "1", text: "Read blueprint", status: "completed" },
                { id: "2", text: "Track live tool activity", status: "completed" },
              ],
            },
            expected: "Tasks 2/2",
          },
        ];

        for (const testCase of cases) {
          yield* emitTurnItem(workerId, testCase.item);
          yield* TestClock.adjust("1100 millis");
          const next = yield* Queue.take(snapshots);
          const worker = next?.members.find((member) => member.name === "worker");
          assert.strictEqual(worker?.state, "working");
          assert.strictEqual(worker?.activity, testCase.expected);
        }

        // Repeated updates producing the same label must not broadcast a duplicate snapshot.
        yield* emitTurnItem(workerId, {
          type: "todo_list",
          status: "completed",
          planId: "plan:1",
          steps: [
            { id: "1", text: "Read blueprint", status: "completed" },
            { id: "2", text: "Track live tool activity", status: "completed" },
          ],
        });
        yield* TestClock.adjust("1200 millis");
        assert.strictEqual(yield* Queue.size(snapshots), 0);

        // Very long command inputs are truncated cleanly so snapshots stay bounded.
        const longCommand = `vp test run ${"very-long-segment/".repeat(12)}AgySwarm.test.ts`;
        yield* emitTurnItem(workerId, { type: "command_execution", input: longCommand });
        yield* TestClock.adjust("1100 millis");
        const truncatedSnap = yield* Queue.take(snapshots);
        const truncatedActivity = truncatedSnap?.members.find(
          (member) => member.name === "worker",
        )?.activity;
        assert.isNotNull(truncatedActivity);
        assert.isAtMost(truncatedActivity!.length, 96);
        assert.isTrue(truncatedActivity!.endsWith("…"));

        // Status text also surfaces the live activity label.
        const statusText = yield* swarm.status(coordinatorId);
        assert.include(statusText, truncatedActivity!);

        yield* Fiber.interrupt(watcher);
      }),
    ),
);

it.effect(
  "ignores streaming assistant and reasoning deltas without triggering spurious snapshot broadcasts",
  () =>
    withSwarmHarness(
      ({
        swarm,
        coordinatorId,
        workerId,
        emitTurnItem,
        emitDomainEvent,
        getThreadShellCalls,
        awaitDomainSubscription,
      }) =>
        Effect.gen(function* () {
          const snapshots = yield* Queue.unbounded<AgySwarmSnapshot | null>();
          const subscribed = awaitDomainSubscription();
          const watcher = yield* Effect.forkChild(
            Stream.runForEach(swarm.changes(coordinatorId), (snap) =>
              Queue.offer(snapshots, snap).pipe(Effect.asVoid),
            ),
          );
          yield* Queue.take(snapshots);
          yield* subscribed;

          yield* emitTurnItem(workerId, {
            type: "file_change",
            fileName: "apps/web/src/components/swarm/SwarmPanel.tsx",
          });
          yield* TestClock.adjust("1100 millis");
          const afterTool = yield* Queue.take(snapshots);
          assert.strictEqual(
            afterTool?.members.find((member) => member.name === "worker")?.activity,
            "Edit SwarmPanel.tsx",
          );

          const shellCallsBefore = getThreadShellCalls();
          for (let i = 0; i < 25; i += 1) {
            yield* emitTurnItem(workerId, {
              type: "assistant_message",
              streaming: true,
              text: `token chunk ${i}`,
            });
            yield* emitTurnItem(workerId, {
              type: "reasoning",
              streaming: true,
              text: `thinking chunk ${i}`,
            });
            yield* emitDomainEvent({
              id: EventId.make(`event:msg:${i}`),
              type: "message.updated",
              threadId: workerId,
              providerInstanceId: instanceId,
              occurredAt: now,
              payload: { id: `msg:${i}`, role: "assistant", text: `delta ${i}` },
            } as unknown as OrchestrationV2DomainEvent);
          }

          yield* TestClock.adjust("1 second");
          assert.strictEqual(yield* Queue.size(snapshots), 0);
          assert.strictEqual(getThreadShellCalls(), shellCallsBefore);

          const currentSnap = yield* swarm.snapshot(coordinatorId);
          assert.strictEqual(
            currentSnap?.members.find((member) => member.name === "worker")?.activity,
            "Edit SwarmPanel.tsx",
          );

          yield* Fiber.interrupt(watcher);
        }),
    ),
);

it.live("clears member.activity when a turn ends, fails, or the member is killed", () =>
  withSwarmHarness(
    ({
      swarm,
      coordinatorId,
      workerId,
      setStatus,
      emitRunStatus,
      emitTurnItem,
      nextWake,
      awaitDomainSubscription,
    }) =>
      Effect.gen(function* () {
        const snapshots = yield* Queue.unbounded<AgySwarmSnapshot | null>();
        const subscribed = awaitDomainSubscription();
        const watcher = yield* Effect.forkChild(
          Stream.runForEach(swarm.changes(coordinatorId), (snap) =>
            Queue.offer(snapshots, snap).pipe(Effect.asVoid),
          ),
        );
        const takeMatching = (
          predicate: (snap: AgySwarmSnapshot) => boolean,
        ): Effect.Effect<AgySwarmSnapshot> =>
          Effect.gen(function* () {
            while (true) {
              const next = yield* Queue.take(snapshots);
              if (next !== null && predicate(next)) return next;
            }
          });

        yield* Queue.take(snapshots);
        yield* subscribed;

        // 1. Live activity populates while working, then clears on run completion.
        yield* emitTurnItem(workerId, { type: "command_execution", input: "vp test" });
        const workingSnap = yield* takeMatching(
          (snap) =>
            snap.members.find((member) => member.name === "worker")?.activity === "Run vp test",
        );
        assert.strictEqual(
          workingSnap.members.find((member) => member.name === "worker")?.state,
          "working",
        );

        setStatus(workerId, "completed");
        yield* emitRunStatus(workerId, "completed");
        const completedSnap = yield* takeMatching((snap) => {
          const worker = snap.members.find((member) => member.name === "worker");
          return (
            worker?.state === "waiting" && worker.activity === null && worker.metrics?.turns === 1
          );
        });
        assert.isNull(completedSnap.members.find((member) => member.name === "worker")?.activity);

        // Starting a fresh working turn must not resurrect the completed turn's tool label.
        setStatus(workerId, "running");
        const freshTurnSnap = yield* swarm.snapshot(coordinatorId);
        const freshWorker = freshTurnSnap?.members.find((member) => member.name === "worker");
        assert.strictEqual(freshWorker?.state, "working");
        assert.isNull(freshWorker?.activity);

        // 2. Failing a run also clears stored live activity.
        yield* emitTurnItem(workerId, {
          type: "file_change",
          fileName: "apps/server/src/agy/swarm/AgySwarm.ts",
        });
        yield* takeMatching(
          (snap) =>
            snap.members.find((member) => member.name === "worker")?.activity ===
            "Edit AgySwarm.ts",
        );

        const failWake = nextWake();
        setStatus(workerId, "failed");
        yield* emitRunStatus(workerId, "failed");
        yield* failWake;
        const failedSnap = yield* takeMatching((snap) => {
          const worker = snap.members.find((member) => member.name === "worker");
          return worker?.state === "stopped" && worker.activity === null;
        });
        assert.isNull(failedSnap.members.find((member) => member.name === "worker")?.activity);

        // 3. Killing a member clears live activity and ignores any late turn-item events.
        setStatus(workerId, "running");
        yield* emitTurnItem(workerId, { type: "file_search", pattern: "AgySwarm" });
        yield* takeMatching(
          (snap) =>
            snap.members.find((member) => member.name === "worker")?.activity === "Search AgySwarm",
        );

        yield* swarm.kill(coordinatorId, "worker");
        const killedSnap = yield* takeMatching((snap) => {
          const worker = snap.members.find((member) => member.name === "worker");
          return worker?.state === "killed" && worker.activity === null;
        });
        assert.isNull(killedSnap.members.find((member) => member.name === "worker")?.activity);

        yield* emitTurnItem(workerId, { type: "command_execution", input: "late command" });
        const afterLateSnap = yield* swarm.snapshot(coordinatorId);
        const afterLateWorker = afterLateSnap?.members.find((member) => member.name === "worker");
        assert.strictEqual(afterLateWorker?.state, "killed");
        assert.isNull(afterLateWorker?.activity);

        yield* Fiber.interrupt(watcher);
      }),
  ),
);

it.effect(
  "debounces metric-only disk writes without waking swarm_wait and batches @all saves into one write",
  () =>
    Effect.scoped(
      Effect.gen(function* () {
        const realFs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const stateDir = yield* realFs.makeTempDirectoryScoped({ prefix: "agy-swarm-io-" });
        let renameCount = 0;
        let onRename: Deferred.Deferred<void> | undefined;
        const countingFs = {
          ...realFs,
          rename: (from: string, to: string) =>
            realFs.rename(from, to).pipe(
              Effect.tap(() =>
                Effect.gen(function* () {
                  if (to.endsWith(".json")) {
                    renameCount += 1;
                    if (onRename !== undefined) {
                      yield* Deferred.succeed(onRename, undefined);
                    }
                  }
                }),
              ),
            ),
        } as unknown as FileSystem.FileSystem;

        const coordinatorId = ThreadId.make("thread:coordinator");
        const shells = new Map<ThreadId, OrchestrationV2ThreadShell>([
          [coordinatorId, makeShell(coordinatorId, "completed")],
        ]);
        const sent: Array<{ readonly threadId: ThreadId; readonly text: string }> = [];
        const events = yield* PubSub.unbounded<OrchestrationV2DomainEvent>();
        const eventsSubscribed = yield* Deferred.make<void>();

        const threads = {
          getThreadShell: (threadId: ThreadId) =>
            Effect.succeed(shells.get(threadId) ?? makeShell(threadId, "completed")),
          sendToThread: (input: { readonly threadId: ThreadId; readonly text: string }) =>
            Effect.sync(() => {
              sent.push({ threadId: input.threadId, text: input.text });
            }),
          dispatch: () => Effect.void,
          streamDomainEvents: Stream.unwrap(
            Effect.gen(function* () {
              const sub = yield* PubSub.subscribe(events);
              yield* Deferred.succeed(eventsSubscribed, undefined);
              return Stream.fromSubscription(sub);
            }),
          ),
        } as unknown as ThreadManagementService.ThreadManagementService["Service"];

        const launches = {
          launch: (input: { readonly threadId: ThreadId }) =>
            Effect.sync(() => {
              shells.set(input.threadId, makeShell(input.threadId, "completed"));
              return { projection: { thread: shells.get(input.threadId) } };
            }),
        } as unknown as ThreadLaunchService.ThreadLaunchService["Service"];

        const layer = AgySwarm.makeLayer({
          wakeCoalesceMs: 0,
          batchWarmupStaggerMs: 0,
          metricsFlushMs: 2_000,
        }).pipe(
          Layer.provide(
            Layer.mergeAll(
              Layer.succeed(ServerConfig.ServerConfig, {
                stateDir,
              } as ServerConfig.ServerConfig["Service"]),
              Layer.succeed(FileSystem.FileSystem, countingFs),
              Layer.succeed(ThreadManagementService.ThreadManagementService, threads),
              Layer.succeed(ThreadLaunchService.ThreadLaunchService, launches),
              Layer.succeed(ProviderRegistry.ProviderRegistry, {
                getProviders: Effect.succeed([]),
              } as unknown as ProviderRegistry.ProviderRegistry["Service"]),
              Layer.succeed(
                GitWorkflowService.GitWorkflowService,
                {} as unknown as GitWorkflowService.GitWorkflowService["Service"],
              ),
              Layer.succeed(
                ProjectService.ProjectService,
                {} as unknown as ProjectService.ProjectService["Service"],
              ),
            ),
          ),
        );

        const built = yield* Layer.build(layer);
        const swarm = Context.get(built, AgySwarm.AgySwarm);
        yield* Deferred.await(eventsSubscribed);

        yield* swarm.add(coordinatorId, {
          workers: [
            { name: "w1", brief: "task 1" },
            { name: "w2", brief: "task 2" },
            { name: "w3", brief: "task 3" },
          ],
        });
        const snap = yield* swarm.snapshot(coordinatorId);
        const w1Id = snap!.members.find((m) => m.name === "w1")!.threadId;

        // @all waking 3 idle workers performs 1 batched disk save instead of 1 + 3.
        const renamesBeforeAll = renameCount;
        yield* swarm.post(coordinatorId, { text: "@all sync checkpoint" });
        assert.strictEqual(renameCount - renamesBeforeAll, 1);
        assert.lengthOf(sent, 3);

        // Park w1 in swarm_wait and emit high-frequency metric ticks: zero immediate disk writes and no wake.
        const waiter = yield* Effect.forkChild(
          swarm.wait(w1Id, { mentionsOnly: true, timeoutSeconds: 10 }),
        );
        yield* Effect.yieldNow;
        yield* Effect.yieldNow;

        const renamesBeforeMetrics = renameCount;
        for (let i = 1; i <= 5; i++) {
          yield* PubSub.publish(events, {
            id: EventId.make(`evt:metric:${i}`),
            type: "provider-thread.updated",
            threadId: w1Id,
            providerInstanceId: instanceId,
            occurredAt: now,
            payload: {
              id: w1Id,
              appThreadId: w1Id,
              contextUsage: { usedTokens: i * 10_000, maxTokens: 200_000 },
            },
          } as unknown as OrchestrationV2DomainEvent);
        }
        yield* Effect.yieldNow;
        yield* Effect.yieldNow;

        // In-memory metrics reflect the latest tick immediately without rewriting disk.
        assert.strictEqual(renameCount, renamesBeforeMetrics);
        const statusNow = yield* swarm.status(coordinatorId);
        assert.include(statusNow, "ctx ~50k/200k");

        // Debounced flush writes once after 2s without waking parked swarm_wait.
        const flushed = yield* Deferred.make<void>();
        onRename = flushed;
        yield* TestClock.adjust("2100 millis");
        yield* Deferred.await(flushed);
        onRename = undefined;
        assert.strictEqual(renameCount, renamesBeforeMetrics + 1);

        // Stored JSON on disk has the flushed context metrics.
        const swarmFile = path.join(stateDir, "agy", "swarms", `${snap!.id}.json`);
        const raw = yield* realFs.readFileString(swarmFile);
        assert.include(raw, '"lastContextTokens":50000');

        // Confirm waiter is still parked until a real mention arrives.
        yield* swarm.post(coordinatorId, { text: "@w1 wake now" });
        const waited = yield* Fiber.join(waiter);
        assert.isFalse(waited.timedOut);
        assert.include(waited.posts, "wake now");
      }),
    ).pipe(Effect.provide(NodeServices.layer)),
);

it.effect(
  "scopes non-coordinator worker wakes to mentions/owned channels, auto-spills oversized posts, and warns saturated workers",
  () =>
    withSwarmHarness(
      ({ swarm, coordinatorId, workerId, sent, setStatus, emitProviderThreadContext, nextWake }) =>
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem;
          yield* swarm.channel(coordinatorId, { op: "create", channel: "backend" });
          yield* swarm.add(coordinatorId, {
            workers: [
              { name: "api", brief: "own backend", channels: ["backend"] },
              { name: "ui", brief: "own frontend" },
            ],
          });
          const snap = yield* swarm.snapshot(coordinatorId);
          const apiId = snap!.members.find((m) => m.name === "api")!.threadId;
          const uiId = snap!.members.find((m) => m.name === "ui")!.threadId;
          setStatus(apiId, "completed");

          // Unrelated #main chatter + owned #backend post + direct @api mention.
          yield* swarm.post(uiId, { text: "unrelated frontend CSS chatter in main" });
          yield* swarm.post(workerId, { text: "another unrelated main note" });
          yield* swarm.post(coordinatorId, { text: "backend schema updated", channel: "backend" });

          const apiWake = nextWake();
          yield* swarm.post(coordinatorId, { text: "@api please verify handler" });
          yield* apiWake;

          const wakeMsg = sent.find((item) => item.threadId === apiId);
          assert.isDefined(wakeMsg);
          assert.include(wakeMsg!.text, "please verify handler");
          assert.include(wakeMsg!.text, "backend schema updated");
          assert.notInclude(wakeMsg!.text, "unrelated frontend CSS chatter in main");
          assert.notInclude(wakeMsg!.text, "another unrelated main note");
          assert.include(wakeMsg!.text, "+2 other #main posts; read_board if needed");

          // Skipped #main posts remain readable via explicit read_board.
          const afterRead = yield* swarm.read(apiId, {});
          assert.include(afterRead.posts, "unrelated frontend CSS chatter in main");

          // Oversized >4KB post auto-spills to sharedDir, truncates in cursor read/wake, and stays full via seqs.
          const oversizedText = `@api ${"Z".repeat(5_000)}`;
          setStatus(apiId, "completed");
          // Put api near compaction to verify worker self-compaction nudge too.
          yield* emitProviderThreadContext(apiId, { usedTokens: 150_000, maxTokens: 200_000 });
          yield* Effect.yieldNow;
          yield* Effect.yieldNow;

          const spillWake = nextWake();
          const posted = yield* swarm.post(coordinatorId, { text: oversizedText });
          yield* spillWake;

          assert.include(posted.note ?? "", "Saved full text to ");
          assert.include(posted.note ?? "", `post-${posted.seq}.md`);

          const lastApiWake = sent.filter((item) => item.threadId === apiId).at(-1)!;
          assert.include(lastApiWake.text, "[truncated ");
          assert.include(lastApiWake.text, `post-${posted.seq}.md`);
          assert.include(
            lastApiWake.text,
            "Context pressure (ctx ~150k/200k [near compaction]): keep reply concise",
          );
          assert.notInclude(lastApiWake.text, "Z".repeat(5_000));

          const cursorRead = yield* swarm.read(uiId, {});
          assert.include(cursorRead.posts, "[truncated ");
          assert.notInclude(cursorRead.posts, "Z".repeat(5_000));

          const targetedRead = yield* swarm.read(uiId, { seqs: [posted.seq] });
          assert.include(targetedRead.posts, "Z".repeat(5_000));

          // Verify the spilled markdown file actually exists with full text.
          const match = /full text at ([^\s]+post-\d+\.md)/u.exec(lastApiWake.text);
          assert.isNotNull(match);
          const spilledContent = yield* fs.readFileString(match![1]!);
          assert.strictEqual(spilledContent, oversizedText);
        }),
    ),
);

it.effect(
  "one-shot add sets title/plan/wakePolicy, batch_done holds until all workers finish, and batch kill runs worktree cleanup outside lock",
  () =>
    Effect.scoped(
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const stateDir = yield* fs.makeTempDirectoryScoped({ prefix: "agy-swarm-batch-opt-" });
        const coordinatorId = ThreadId.make("thread:coordinator");
        const shells = new Map<ThreadId, OrchestrationV2ThreadShell>([
          [coordinatorId, makeShell(coordinatorId, "completed")],
        ]);
        const sent: Array<{ readonly threadId: ThreadId; readonly text: string }> = [];
        const launchedTitles: Array<string> = [];
        const events = yield* PubSub.unbounded<OrchestrationV2DomainEvent>();
        const eventsSubscribed = yield* Deferred.make<void>();
        const removeStarted = yield* Deferred.make<void>();
        const releaseRemove = yield* Deferred.make<void>();
        let getProvidersCalls = 0;

        const threads = {
          getThreadShell: (threadId: ThreadId) =>
            Effect.succeed(shells.get(threadId) ?? makeShell(threadId, "completed")),
          sendToThread: (input: { readonly threadId: ThreadId; readonly text: string }) =>
            Effect.sync(() => {
              sent.push({ threadId: input.threadId, text: input.text });
            }),
          dispatch: () => Effect.void,
          streamDomainEvents: Stream.unwrap(
            Effect.gen(function* () {
              const sub = yield* PubSub.subscribe(events);
              yield* Deferred.succeed(eventsSubscribed, undefined);
              return Stream.fromSubscription(sub);
            }),
          ),
        } as unknown as ThreadManagementService.ThreadManagementService["Service"];

        let wtCounter = 0;
        const launches = {
          launch: (input: {
            readonly threadId: ThreadId;
            readonly title: string;
            readonly workspaceStrategy: { readonly type: string };
          }) =>
            Effect.sync(() => {
              launchedTitles.push(input.title);
              const wtPath =
                input.workspaceStrategy.type === "worktree" ? `/tmp/wt-${++wtCounter}` : null;
              const shell = {
                ...makeShell(input.threadId, "running"),
                worktreePath: wtPath,
                branch: wtPath === null ? null : `swarm/branch-${wtCounter}`,
              } as OrchestrationV2ThreadShell;
              shells.set(input.threadId, shell);
              return { projection: { thread: shell } };
            }),
        } as unknown as ThreadLaunchService.ThreadLaunchService["Service"];

        const providers = {
          getProviders: Effect.sync(() => {
            getProvidersCalls += 1;
            return [
              {
                instanceId: ProviderInstanceId.make("codex"),
                driver: "codex",
                enabled: true,
                installed: true,
                models: [{ slug: "gpt-5", name: "GPT-5" }],
              },
            ];
          }),
        } as unknown as ProviderRegistry.ProviderRegistry["Service"];

        const removedPaths: Array<string> = [];
        const gitWorkflow = {
          localStatus: () => Effect.succeed({ isRepo: true, hasWorkingTreeChanges: false }),
          removeWorktree: (input: { readonly path: string }) =>
            Effect.gen(function* () {
              yield* Deferred.succeed(removeStarted, undefined);
              yield* Deferred.await(releaseRemove);
              removedPaths.push(input.path);
            }),
          deleteLocalBranch: () => Effect.void,
        } as unknown as GitWorkflowService.GitWorkflowService["Service"];

        const projects = {
          getById: () => Effect.succeed({ _tag: "Some", value: { workspaceRoot: "/tmp/repo" } }),
        } as unknown as ProjectService.ProjectService["Service"];

        const layer = AgySwarm.makeLayer({
          wakeCoalesceMs: 1_000,
          wakeCoalesceMaxMs: 2_000,
          batchWarmupStaggerMs: 0,
          batchWakeMaxMs: 30_000,
        }).pipe(
          Layer.provide(
            Layer.mergeAll(
              Layer.succeed(ServerConfig.ServerConfig, {
                stateDir,
              } as ServerConfig.ServerConfig["Service"]),
              Layer.succeed(ThreadManagementService.ThreadManagementService, threads),
              Layer.succeed(ThreadLaunchService.ThreadLaunchService, launches),
              Layer.succeed(ProviderRegistry.ProviderRegistry, providers),
              Layer.succeed(GitWorkflowService.GitWorkflowService, gitWorkflow),
              Layer.succeed(ProjectService.ProjectService, projects),
            ),
          ),
        );

        const built = yield* Layer.build(layer);
        const swarm = Context.get(built, AgySwarm.AgySwarm);
        yield* Deferred.await(eventsSubscribed);

        // One-shot add sets title, kind, plan, wakePolicy, and fetches providers at most once.
        yield* swarm.add(coordinatorId, {
          title: "Turbo Sync",
          kind: "swarm",
          goal: { title: "Ship 10x swarm", line: "Single-call launch and batch fan-in" },
          planTasks: { b1: "part 1", b2: "part 2" },
          wakePolicy: "batch_done",
          workers: [
            { name: "b1", brief: "do part 1", model: "codex/gpt-5", workspace: "worktree" },
            { name: "b2", brief: "do part 2", model: "codex/gpt-5", workspace: "worktree" },
          ],
        });
        assert.strictEqual(getProvidersCalls, 1);
        assert.deepStrictEqual(launchedTitles.toSorted(), ["Turbo Sync · b1", "Turbo Sync · b2"]);

        const snap = yield* swarm.snapshot(coordinatorId);
        assert.strictEqual(snap?.title, "Turbo Sync");
        assert.strictEqual(snap?.plan?.goal.title, "Ship 10x swarm");
        assert.deepStrictEqual(snap?.plan?.tasks, { b1: "part 1", b2: "part 2" });
        const b1Id = snap!.members.find((m) => m.name === "b1")!.threadId;
        const b2Id = snap!.members.find((m) => m.name === "b2")!.threadId;

        // b1 posts [done]: held past normal wakeCoalesceMs (1s) because b2 is not done yet.
        yield* swarm.post(b1Id, { text: "@coordinator [done] b1 finished" });
        yield* TestClock.adjust("5 seconds");
        yield* Effect.yieldNow;
        assert.lengthOf(sent, 0);

        // b2 posts [done]: batch completes and coordinator wakes IMMEDIATELY with both reports.
        yield* swarm.post(b2Id, { text: "@coordinator [done] b2 finished" });
        assert.lengthOf(sent, 1);
        assert.include(sent[0]!.text, "b1 finished");
        assert.include(sent[0]!.text, "b2 finished");

        // Batch kill removes both worktrees outside the swarm lock so concurrent post() succeeds immediately.
        const killFiber = yield* Effect.forkChild(
          swarm.kill(coordinatorId, ["b1", "b2"], { force: true }),
        );
        yield* Deferred.await(removeStarted);

        // While removeWorktree is blocked, post() must acquire the lock immediately without deadlocking.
        const concurrentPost = yield* swarm.post(coordinatorId, { text: "[done] shipped" });
        assert.isAbove(concurrentPost.seq, 0);

        yield* Deferred.succeed(releaseRemove, undefined);
        const killResult = yield* Fiber.join(killFiber);
        assert.include(killResult, "Killed b1, b2.");
        assert.lengthOf(removedPaths, 2);
      }),
    ).pipe(Effect.provide(NodeServices.layer)),
);

it.effect(
  "wave-2 follower launches immediately on leader warmup even while another wave-1 worker is still launching",
  () =>
    Effect.scoped(
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const stateDir = yield* fs.makeTempDirectoryScoped({ prefix: "agy-swarm-wave-" });
        const coordinatorId = ThreadId.make("thread:coordinator");
        const shells = new Map<ThreadId, OrchestrationV2ThreadShell>([
          [coordinatorId, makeShell(coordinatorId, "completed")],
        ]);
        const events = yield* PubSub.unbounded<OrchestrationV2DomainEvent>();
        const eventsSubscribed = yield* Deferred.make<void>();
        const slowStarted = yield* Deferred.make<void>();
        const releaseSlow = yield* Deferred.make<void>();
        const leaderLaunched = yield* Deferred.make<ThreadId>();
        const followerLaunched = yield* Deferred.make<void>();

        const threads = {
          getThreadShell: (threadId: ThreadId) =>
            Effect.succeed(shells.get(threadId) ?? makeShell(threadId, "completed")),
          sendToThread: () => Effect.void,
          dispatch: () => Effect.void,
          streamDomainEvents: Stream.unwrap(
            Effect.gen(function* () {
              const sub = yield* PubSub.subscribe(events);
              yield* Deferred.succeed(eventsSubscribed, undefined);
              return Stream.fromSubscription(sub);
            }),
          ),
        } as unknown as ThreadManagementService.ThreadManagementService["Service"];

        const launches = {
          launch: (input: { readonly threadId: ThreadId; readonly title: string }) =>
            Effect.gen(function* () {
              if (input.title.endsWith("slow-wave1")) {
                yield* Deferred.succeed(slowStarted, undefined);
                yield* Deferred.await(releaseSlow);
              }
              if (input.title.endsWith("fast-leader")) {
                yield* Deferred.succeed(leaderLaunched, input.threadId);
              }
              if (input.title.endsWith("fast-follower")) {
                yield* Deferred.succeed(followerLaunched, undefined);
              }
              const shell = makeShell(input.threadId, "running");
              shells.set(input.threadId, shell);
              return { projection: { thread: shell } };
            }),
        } as unknown as ThreadLaunchService.ThreadLaunchService["Service"];

        const providers = {
          getProviders: Effect.succeed([
            {
              instanceId: ProviderInstanceId.make("codex"),
              driver: "codex",
              enabled: true,
              installed: true,
              models: [
                { slug: "gpt-5", name: "GPT-5" },
                { slug: "gpt-5-mini", name: "GPT-5 Mini" },
              ],
            },
          ]),
        } as unknown as ProviderRegistry.ProviderRegistry["Service"];

        const layer = AgySwarm.makeLayer({
          wakeCoalesceMs: 0,
          batchWarmupStaggerMs: 5_000,
        }).pipe(
          Layer.provide(
            Layer.mergeAll(
              Layer.succeed(ServerConfig.ServerConfig, {
                stateDir,
              } as ServerConfig.ServerConfig["Service"]),
              Layer.succeed(ThreadManagementService.ThreadManagementService, threads),
              Layer.succeed(ThreadLaunchService.ThreadLaunchService, launches),
              Layer.succeed(ProviderRegistry.ProviderRegistry, providers),
              Layer.succeed(
                GitWorkflowService.GitWorkflowService,
                {} as unknown as GitWorkflowService.GitWorkflowService["Service"],
              ),
              Layer.succeed(
                ProjectService.ProjectService,
                {} as unknown as ProjectService.ProjectService["Service"],
              ),
            ),
          ),
        );

        const built = yield* Layer.build(layer);
        const swarm = Context.get(built, AgySwarm.AgySwarm);
        yield* Deferred.await(eventsSubscribed);

        const addFiber = yield* Effect.forkChild(
          swarm.add(coordinatorId, {
            workers: [
              { name: "slow-wave1", brief: "slow", model: "codex/gpt-5-mini" },
              { name: "fast-leader", brief: "leader", model: "codex/gpt-5" },
              { name: "fast-follower", brief: "follower", model: "codex/gpt-5" },
            ],
          }),
        );
        yield* Deferred.await(slowStarted);
        const leaderId = yield* Deferred.await(leaderLaunched);

        // Release leader's warmup while slow-wave1 is STILL blocked: fast-follower MUST start right away!
        yield* PubSub.publish(events, {
          id: EventId.make("evt:warmup-leader"),
          type: "provider-thread.updated",
          threadId: leaderId,
          providerInstanceId: instanceId,
          occurredAt: now,
          payload: {
            id: leaderId,
            appThreadId: leaderId,
            contextUsage: { usedTokens: 500, maxTokens: 200_000 },
          },
        } as unknown as OrchestrationV2DomainEvent);

        yield* Deferred.await(followerLaunched);
        yield* Deferred.succeed(releaseSlow, undefined);
        yield* Fiber.join(addFiber);
      }),
    ).pipe(Effect.provide(NodeServices.layer)),
);

it.effect(
  "throttles rapid activity-only snapshots to ~1s while keeping board updates fast and skips stale swarms in activeSnapshot",
  () =>
    withSwarmHarness(
      ({
        swarm,
        coordinatorId,
        workerId,
        emitTurnItem,
        emitProviderThreadContext,
        getThreadShellCalls,
        awaitDomainSubscription,
      }) =>
        Effect.gen(function* () {
          const snapshots = yield* Queue.unbounded<AgySwarmSnapshot | null>();
          const subscribed = awaitDomainSubscription();
          const watcher = yield* Effect.forkChild(
            Stream.runForEach(swarm.changes(coordinatorId), (snap) =>
              Queue.offer(snapshots, snap).pipe(Effect.asVoid),
            ),
          );
          yield* Queue.take(snapshots);
          yield* subscribed;

          // First activity update emits after leading micro-debounce (250ms).
          yield* emitTurnItem(workerId, { type: "command_execution", input: "step 1" });
          yield* TestClock.adjust("300 millis");
          const firstSnap = yield* Queue.take(snapshots);
          assert.strictEqual(
            firstSnap?.members.find((m) => m.name === "worker")?.activity,
            "Run step 1",
          );

          // Burst of rapid activity ticks within 1s is coalesced into ONE throttled update.
          yield* emitTurnItem(workerId, { type: "command_execution", input: "step 2" });
          yield* TestClock.adjust("300 millis");
          assert.strictEqual(yield* Queue.size(snapshots), 0);
          yield* emitTurnItem(workerId, { type: "command_execution", input: "step 3" });
          yield* TestClock.adjust("300 millis");
          assert.strictEqual(yield* Queue.size(snapshots), 0);

          // Meanwhile a board post still delivers immediately (~250ms) without waiting for the 1s activity throttle.
          yield* swarm.post(workerId, { text: "important board update" });
          yield* TestClock.adjust("260 millis");
          const boardSnap = yield* Queue.take(snapshots);
          assert.isTrue(
            boardSnap?.postsOmitted === true &&
              boardSnap?.postsDelta?.some((p) => p.text === "important board update") === true,
          );

          // Stop board watcher before isolating activeChanges and stale activeSnapshot scanning.
          yield* Fiber.interrupt(watcher);

          // Pure metric ticks do NOT trigger activeChanges scans.
          const activeQueue = yield* Queue.unbounded<AgyActiveSwarmsSnapshot>();
          const activeSub = awaitDomainSubscription();
          const activeWatcher = yield* Effect.forkChild(
            Stream.runForEach(swarm.activeChanges, (snap) =>
              Queue.offer(activeQueue, snap).pipe(Effect.asVoid),
            ),
          );
          yield* Queue.take(activeQueue);
          yield* activeSub;

          const shellCallsBefore = getThreadShellCalls();
          yield* emitProviderThreadContext(workerId, { usedTokens: 25_000, maxTokens: 200_000 });
          yield* TestClock.adjust("500 millis");
          assert.strictEqual(getThreadShellCalls(), shellCallsBefore);
          assert.strictEqual(yield* Queue.size(activeQueue), 0);

          yield* Fiber.interrupt(activeWatcher);
        }),
    ),
);

it.effect(
  "does not re-deliver past mentions or replay them after restart when skipped #main posts freeze lastReadSeq",
  () =>
    Effect.scoped(
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const stateDir = yield* fs.makeTempDirectoryScoped({ prefix: "agy-swarm-wake-replay-" });
        const coordinatorId = ThreadId.make("thread:coordinator");
        const shells = new Map<ThreadId, OrchestrationV2ThreadShell>([
          [coordinatorId, makeShell(coordinatorId, "completed")],
        ]);
        const sent: Array<{ readonly threadId: ThreadId; readonly text: string }> = [];
        const events = yield* PubSub.unbounded<OrchestrationV2DomainEvent>();
        const eventsSubscribed = yield* Deferred.make<void>();

        const makeEnvLayer = () => {
          const threads = {
            getThreadShell: (threadId: ThreadId) =>
              Effect.succeed(shells.get(threadId) ?? makeShell(threadId, "completed")),
            sendToThread: (input: { readonly threadId: ThreadId; readonly text: string }) =>
              Effect.sync(() => {
                sent.push({ threadId: input.threadId, text: input.text });
              }),
            dispatch: () => Effect.void,
            streamDomainEvents: Stream.unwrap(
              Effect.gen(function* () {
                const sub = yield* PubSub.subscribe(events);
                yield* Deferred.succeed(eventsSubscribed, undefined).pipe(Effect.ignore);
                return Stream.fromSubscription(sub);
              }),
            ),
          } as unknown as ThreadManagementService.ThreadManagementService["Service"];

          const launches = {
            launch: (input: { readonly threadId: ThreadId }) =>
              Effect.sync(() => {
                shells.set(input.threadId, makeShell(input.threadId, "completed"));
                return { projection: { thread: shells.get(input.threadId) } };
              }),
          } as unknown as ThreadLaunchService.ThreadLaunchService["Service"];

          return AgySwarm.makeLayer({
            wakeCoalesceMs: 0,
            batchWarmupStaggerMs: 0,
          }).pipe(
            Layer.provide(
              Layer.mergeAll(
                Layer.succeed(ServerConfig.ServerConfig, {
                  stateDir,
                } as ServerConfig.ServerConfig["Service"]),
                Layer.succeed(ThreadManagementService.ThreadManagementService, threads),
                Layer.succeed(ThreadLaunchService.ThreadLaunchService, launches),
                Layer.succeed(ProviderRegistry.ProviderRegistry, {
                  getProviders: Effect.succeed([]),
                } as unknown as ProviderRegistry.ProviderRegistry["Service"]),
                Layer.succeed(
                  GitWorkflowService.GitWorkflowService,
                  {} as unknown as GitWorkflowService.GitWorkflowService["Service"],
                ),
                Layer.succeed(
                  ProjectService.ProjectService,
                  {} as unknown as ProjectService.ProjectService["Service"],
                ),
              ),
            ),
          );
        };

        // First server instance: deliver Wake 1 and Wake 2 while skipped #main posts keep lastReadSeq frozen.
        const instance1 = yield* Layer.build(makeEnvLayer());
        const swarm1 = Context.get(instance1, AgySwarm.AgySwarm);
        yield* Deferred.await(eventsSubscribed);

        yield* swarm1.channel(coordinatorId, { op: "create", channel: "backend" });
        yield* swarm1.add(coordinatorId, {
          workers: [
            { name: "api", brief: "backend owner", channels: ["backend"] },
            { name: "ui", brief: "frontend owner" },
          ],
        });
        const snap = yield* swarm1.snapshot(coordinatorId);
        const apiId = snap!.members.find((m) => m.name === "api")!.threadId;
        const uiId = snap!.members.find((m) => m.name === "ui")!.threadId;

        yield* swarm1.post(uiId, { text: "unrelated main chatter #1" });
        yield* swarm1.post(coordinatorId, { text: "backend update one", channel: "backend" });
        yield* swarm1.post(coordinatorId, { text: "@api first mention task" });

        const apiWakesAfter1 = sent.filter((item) => item.threadId === apiId);
        assert.lengthOf(apiWakesAfter1, 1);
        assert.include(apiWakesAfter1[0]!.text, "first mention task");
        assert.include(apiWakesAfter1[0]!.text, "backend update one");
        assert.notInclude(apiWakesAfter1[0]!.text, "unrelated main chatter #1");

        // Worker replies (non-contiguous so lastReadSeq stays frozen) and receives a second mention.
        yield* swarm1.post(apiId, { text: "working on first task", channel: "backend" });
        yield* swarm1.post(coordinatorId, { text: "@api second mention task" });

        const apiWakesAfter2 = sent.filter((item) => item.threadId === apiId);
        assert.lengthOf(apiWakesAfter2, 2);
        assert.include(apiWakesAfter2[1]!.text, "second mention task");
        assert.notInclude(apiWakesAfter2[1]!.text, "first mention task");
        assert.notInclude(apiWakesAfter2[1]!.text, "backend update one");

        // Second server instance (simulates restart with fresh empty in-memory rungSeq): must NOT replay old wakes.
        const instance2 = yield* Layer.build(makeEnvLayer());
        const swarm2 = Context.get(instance2, AgySwarm.AgySwarm);
        const sentBeforeRestartEvent = sent.length;
        yield* PubSub.publish(events, {
          id: EventId.make("evt:restart-complete"),
          type: "run.updated",
          threadId: apiId,
          providerInstanceId: instanceId,
          occurredAt: now,
          payload: { id: "run:after-restart", status: "completed" },
        } as unknown as OrchestrationV2DomainEvent);
        yield* Effect.yieldNow;
        yield* Effect.yieldNow;
        assert.strictEqual(sent.length, sentBeforeRestartEvent);

        // Explicit read_board without since still lets api catch up on the skipped #main post.
        const caughtUp = yield* swarm2.read(apiId, {});
        assert.include(caughtUp.posts, "unrelated main chatter #1");
      }),
    ).pipe(Effect.provide(NodeServices.layer)),
);

it.effect(
  "saveAndDeliver wakes parked swarm_wait immediately and persists post on mid-delivery interruption",
  () =>
    Effect.scoped(
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const stateDir = yield* fs.makeTempDirectoryScoped({ prefix: "agy-swarm-atomic-" });
        const coordinatorId = ThreadId.make("thread:coordinator");
        const shells = new Map<ThreadId, OrchestrationV2ThreadShell>([
          [coordinatorId, makeShell(coordinatorId, "completed")],
        ]);
        const sendBlocked = yield* Deferred.make<void>();
        const releaseSend = yield* Deferred.make<void>();
        const events = yield* PubSub.unbounded<OrchestrationV2DomainEvent>();
        const eventsSubscribed = yield* Deferred.make<void>();

        const threads = {
          getThreadShell: (threadId: ThreadId) =>
            Effect.succeed(shells.get(threadId) ?? makeShell(threadId, "completed")),
          sendToThread: (input: { readonly threadId: ThreadId; readonly text: string }) =>
            Effect.gen(function* () {
              if (input.text.includes("atomic broadcast")) {
                yield* Deferred.succeed(sendBlocked, undefined);
                yield* Deferred.await(releaseSend);
              }
            }),
          dispatch: () => Effect.void,
          streamDomainEvents: Stream.unwrap(
            Effect.gen(function* () {
              const sub = yield* PubSub.subscribe(events);
              yield* Deferred.succeed(eventsSubscribed, undefined);
              return Stream.fromSubscription(sub);
            }),
          ),
        } as unknown as ThreadManagementService.ThreadManagementService["Service"];

        const launches = {
          launch: (input: { readonly threadId: ThreadId }) =>
            Effect.sync(() => {
              shells.set(input.threadId, makeShell(input.threadId, "completed"));
              return { projection: { thread: shells.get(input.threadId) } };
            }),
        } as unknown as ThreadLaunchService.ThreadLaunchService["Service"];

        const layer = AgySwarm.makeLayer({
          wakeCoalesceMs: 0,
          batchWarmupStaggerMs: 0,
        }).pipe(
          Layer.provide(
            Layer.mergeAll(
              Layer.succeed(ServerConfig.ServerConfig, {
                stateDir,
              } as ServerConfig.ServerConfig["Service"]),
              Layer.succeed(ThreadManagementService.ThreadManagementService, threads),
              Layer.succeed(ThreadLaunchService.ThreadLaunchService, launches),
              Layer.succeed(ProviderRegistry.ProviderRegistry, {
                getProviders: Effect.succeed([]),
              } as unknown as ProviderRegistry.ProviderRegistry["Service"]),
              Layer.succeed(
                GitWorkflowService.GitWorkflowService,
                {} as unknown as GitWorkflowService.GitWorkflowService["Service"],
              ),
              Layer.succeed(
                ProjectService.ProjectService,
                {} as unknown as ProjectService.ProjectService["Service"],
              ),
            ),
          ),
        );

        const built = yield* Layer.build(layer);
        const swarm = Context.get(built, AgySwarm.AgySwarm);
        yield* Deferred.await(eventsSubscribed);

        yield* swarm.add(coordinatorId, {
          workers: [
            { name: "parked-w", brief: "wait on board" },
            { name: "slow-w", brief: "slow send target" },
          ],
        });
        const snap = yield* swarm.snapshot(coordinatorId);
        const parkedId = snap!.members.find((m) => m.name === "parked-w")!.threadId;

        const waiter = yield* Effect.forkChild(
          swarm.wait(parkedId, { mentionsOnly: true, timeoutSeconds: 10 }),
        );
        yield* Effect.yieldNow;
        yield* Effect.yieldNow;

        // Post targeting both parked-w and slow-w; slow-w blocks inside sendToThread.
        const postFiber = yield* Effect.forkChild(
          swarm.post(coordinatorId, { text: "@parked-w @slow-w atomic broadcast" }),
        );
        yield* Deferred.await(sendBlocked);

        // Interrupt mid-delivery while slow-w is blocked: ensuring(save) must persist and release lock.
        yield* Fiber.interrupt(postFiber);

        // Disk JSON contains the post despite interruption.
        const raw = yield* fs.readFileString(
          path.join(stateDir, "agy", "swarms", `${snap!.id}.json`),
        );
        assert.include(raw, "atomic broadcast");

        // Parked waiter receives the post without timing out.
        const waited = yield* Fiber.join(waiter);
        assert.isFalse(waited.timedOut);
        assert.include(waited.posts, "atomic broadcast");
      }),
    ).pipe(Effect.provide(NodeServices.layer)),
);

it.effect(
  "batch_done handles Phase 2 fast-worker race, cross-peer [done], killing last batch member, and backticked [done]",
  () =>
    Effect.scoped(
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const stateDir = yield* fs.makeTempDirectoryScoped({ prefix: "agy-swarm-batch-edges-" });
        const coordinatorId = ThreadId.make("thread:coordinator");
        const shells = new Map<ThreadId, OrchestrationV2ThreadShell>([
          [coordinatorId, makeShell(coordinatorId, "completed")],
        ]);
        const sent: Array<{ readonly threadId: ThreadId; readonly text: string }> = [];
        const events = yield* PubSub.unbounded<OrchestrationV2DomainEvent>();
        const eventsSubscribed = yield* Deferred.make<void>();
        const slowLaunchStarted = yield* Deferred.make<void>();
        const releaseSlowLaunch = yield* Deferred.make<void>();
        const fastLaunched = yield* Deferred.make<ThreadId>();

        const threads = {
          getThreadShell: (threadId: ThreadId) =>
            Effect.succeed(shells.get(threadId) ?? makeShell(threadId, "completed")),
          sendToThread: (input: { readonly threadId: ThreadId; readonly text: string }) =>
            Effect.sync(() => {
              sent.push({ threadId: input.threadId, text: input.text });
            }),
          dispatch: () => Effect.void,
          streamDomainEvents: Stream.unwrap(
            Effect.gen(function* () {
              const sub = yield* PubSub.subscribe(events);
              yield* Deferred.succeed(eventsSubscribed, undefined);
              return Stream.fromSubscription(sub);
            }),
          ),
        } as unknown as ThreadManagementService.ThreadManagementService["Service"];

        const launches = {
          launch: (input: { readonly threadId: ThreadId; readonly title: string }) =>
            Effect.gen(function* () {
              if (input.title.endsWith("slow-p2")) {
                yield* Deferred.succeed(slowLaunchStarted, undefined);
                yield* Deferred.await(releaseSlowLaunch);
              }
              const shell = makeShell(input.threadId, "running");
              shells.set(input.threadId, shell);
              if (input.title.endsWith("fast-p2")) {
                yield* Deferred.succeed(fastLaunched, input.threadId);
              }
              return { projection: { thread: shell } };
            }),
        } as unknown as ThreadLaunchService.ThreadLaunchService["Service"];

        const layer = AgySwarm.makeLayer({
          wakeCoalesceMs: 1_000,
          wakeCoalesceMaxMs: 2_000,
          batchWarmupStaggerMs: 0,
          batchWakeMaxMs: 30_000,
        }).pipe(
          Layer.provide(
            Layer.mergeAll(
              Layer.succeed(ServerConfig.ServerConfig, {
                stateDir,
              } as ServerConfig.ServerConfig["Service"]),
              Layer.succeed(ThreadManagementService.ThreadManagementService, threads),
              Layer.succeed(ThreadLaunchService.ThreadLaunchService, launches),
              Layer.succeed(ProviderRegistry.ProviderRegistry, {
                getProviders: Effect.succeed([]),
              } as unknown as ProviderRegistry.ProviderRegistry["Service"]),
              Layer.succeed(
                GitWorkflowService.GitWorkflowService,
                {} as unknown as GitWorkflowService.GitWorkflowService["Service"],
              ),
              Layer.succeed(ProjectService.ProjectService, {
                getById: () => Effect.succeed({ _tag: "None" }),
              } as unknown as ProjectService.ProjectService["Service"]),
            ),
          ),
        );

        const built = yield* Layer.build(layer);
        const swarm = Context.get(built, AgySwarm.AgySwarm);
        yield* Deferred.await(eventsSubscribed);

        // (a) Fast worker posts [done] during Phase 2 while slow-p2 is still launching.
        const addFiber = yield* Effect.forkChild(
          swarm.add(coordinatorId, {
            wakePolicy: "batch_done",
            workers: [
              { name: "fast-p2", brief: "fast task" },
              { name: "slow-p2", brief: "slow task" },
            ],
          }),
        );
        yield* Deferred.await(slowLaunchStarted);
        const fastId = yield* Deferred.await(fastLaunched);

        yield* swarm.post(fastId, { text: "@coordinator [done] fast-p2 done in phase 2" });
        // Coordinator wake is held because slow-p2 is still spawning.
        assert.lengthOf(sent, 0);

        yield* Deferred.succeed(releaseSlowLaunch, undefined);
        yield* Fiber.join(addFiber);

        const snap1 = yield* swarm.snapshot(coordinatorId);
        const slowId = snap1!.members.find((m) => m.name === "slow-p2")!.threadId;
        // Now slow-p2 finishes: batch completes immediately with BOTH reports (fast-p2 was not missed).
        yield* swarm.post(slowId, { text: "@coordinator [done] slow-p2 done" });
        const coordWakes1 = sent.filter((item) => item.threadId === coordinatorId);
        assert.lengthOf(coordWakes1, 1);
        assert.include(coordWakes1[0]!.text, "fast-p2 done in phase 2");
        assert.include(coordWakes1[0]!.text, "slow-p2 done");

        // (b) Cross-peer [done] completes batch and flushes pending coordinator wake even without @coordinator.
        yield* swarm.add(coordinatorId, { name: "reviewer", brief: "review outputs" });
        yield* swarm.add(coordinatorId, {
          wakePolicy: "batch_done",
          workers: [
            { name: "peer-a", brief: "part a" },
            { name: "peer-b", brief: "part b" },
          ],
        });
        const snap2 = yield* swarm.snapshot(coordinatorId);
        const reviewerId = snap2!.members.find((m) => m.name === "reviewer")!.threadId;
        const peerAId = snap2!.members.find((m) => m.name === "peer-a")!.threadId;
        const peerBId = snap2!.members.find((m) => m.name === "peer-b")!.threadId;
        shells.set(reviewerId, makeShell(reviewerId, "completed"));

        yield* swarm.post(peerAId, { text: "@coordinator [done] peer-a done" });
        assert.lengthOf(
          sent.filter((item) => item.threadId === coordinatorId),
          1,
        );
        // peer-b finishes by mentioning @reviewer (not @coordinator): coordinator wake must flush immediately.
        yield* swarm.post(peerBId, { text: "@reviewer [done] peer-b ready for review" });
        const coordWakes2 = sent.filter((item) => item.threadId === coordinatorId);
        assert.lengthOf(coordWakes2, 2);
        assert.include(coordWakes2[1]!.text, "peer-a done");
        assert.isTrue(sent.some((item) => item.threadId === reviewerId));

        // (d) Backticked `[done]` must NOT mark a batch member done prematurely.
        yield* swarm.add(coordinatorId, {
          wakePolicy: "batch_done",
          workers: [
            { name: "quote-a", brief: "part a" },
            { name: "quote-b", brief: "part b" },
          ],
        });
        const snap3 = yield* swarm.snapshot(coordinatorId);
        const quoteAId = snap3!.members.find((m) => m.name === "quote-a")!.threadId;
        const quoteBId = snap3!.members.find((m) => m.name === "quote-b")!.threadId;

        yield* swarm.post(quoteAId, { text: "@coordinator will post `[done]` once tests pass" });
        yield* swarm.post(quoteBId, { text: "@coordinator [done] quote-b finished" });
        // Still held because quote-a only quoted `[done]` inside inline backticks.
        assert.lengthOf(
          sent.filter((item) => item.threadId === coordinatorId),
          2,
        );
        yield* swarm.post(quoteAId, { text: "@coordinator [done] quote-a really finished" });
        assert.lengthOf(
          sent.filter((item) => item.threadId === coordinatorId),
          3,
        );

        // (c) Killing the last member of a batch flushes a held coordinator wake even when another worker is busy.
        yield* swarm.add(coordinatorId, {
          wakePolicy: "batch_done",
          workers: [
            { name: "kill-a", brief: "a" },
            { name: "kill-b", brief: "b" },
          ],
        });
        const snap4 = yield* swarm.snapshot(coordinatorId);
        const killAId = snap4!.members.find((m) => m.name === "kill-a")!.threadId;
        yield* swarm.post(killAId, { text: "@coordinator [done] kill-a done" });
        assert.lengthOf(
          sent.filter((item) => item.threadId === coordinatorId),
          3,
        );
        // Kill both batch members (dropping batch size to 0) while reviewer/other workers remain live.
        yield* swarm.kill(coordinatorId, ["kill-a", "kill-b"]);
        const coordWakes4 = sent.filter((item) => item.threadId === coordinatorId);
        assert.lengthOf(coordWakes4, 4);
        assert.include(coordWakes4[3]!.text, "kill-a done");
      }),
    ).pipe(Effect.provide(NodeServices.layer)),
);

it.effect(
  "kill recomputes shared worktrees under lock in Phase 3 so helpers spawned during Phase 2 keep their worktree",
  () =>
    Effect.scoped(
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const stateDir = yield* fs.makeTempDirectoryScoped({ prefix: "agy-swarm-kill-toctou-" });
        const coordinatorId = ThreadId.make("thread:coordinator");
        const shells = new Map<ThreadId, OrchestrationV2ThreadShell>([
          [coordinatorId, makeShell(coordinatorId, "completed")],
        ]);
        const events = yield* PubSub.unbounded<OrchestrationV2DomainEvent>();
        const eventsSubscribed = yield* Deferred.make<void>();
        const statusStarted = yield* Deferred.make<void>();
        const releaseStatus = yield* Deferred.make<void>();
        const removedPaths: Array<string> = [];

        const threads = {
          getThreadShell: (threadId: ThreadId) =>
            Effect.succeed(shells.get(threadId) ?? makeShell(threadId, "completed")),
          sendToThread: () => Effect.void,
          dispatch: () => Effect.void,
          streamDomainEvents: Stream.unwrap(
            Effect.gen(function* () {
              const sub = yield* PubSub.subscribe(events);
              yield* Deferred.succeed(eventsSubscribed, undefined);
              return Stream.fromSubscription(sub);
            }),
          ),
        } as unknown as ThreadManagementService.ThreadManagementService["Service"];

        const launches = {
          launch: (input: {
            readonly threadId: ThreadId;
            readonly workspaceStrategy:
              | { readonly type: "worktree" }
              | { readonly type: "existing_worktree"; readonly worktreePath: string }
              | { readonly type: "project" };
          }) =>
            Effect.sync(() => {
              const wtPath =
                input.workspaceStrategy.type === "worktree"
                  ? "/tmp/wt-lead"
                  : input.workspaceStrategy.type === "existing_worktree"
                    ? input.workspaceStrategy.worktreePath
                    : null;
              const shell = {
                ...makeShell(input.threadId, "running"),
                worktreePath: wtPath,
                branch: wtPath === null ? null : "swarm/lead",
              } as OrchestrationV2ThreadShell;
              shells.set(input.threadId, shell);
              return { projection: { thread: shell } };
            }),
        } as unknown as ThreadLaunchService.ThreadLaunchService["Service"];

        const gitWorkflow = {
          localStatus: () =>
            Effect.gen(function* () {
              yield* Deferred.succeed(statusStarted, undefined);
              yield* Deferred.await(releaseStatus);
              return { isRepo: true, hasWorkingTreeChanges: false, workingTree: { files: [] } };
            }),
          removeWorktree: (input: { readonly path: string }) =>
            Effect.sync(() => {
              removedPaths.push(input.path);
            }),
          deleteLocalBranch: () => Effect.void,
        } as unknown as GitWorkflowService.GitWorkflowService["Service"];

        const projects = {
          getById: () => Effect.succeed({ _tag: "Some", value: { workspaceRoot: "/tmp/repo" } }),
        } as unknown as ProjectService.ProjectService["Service"];

        const layer = AgySwarm.makeLayer({
          wakeCoalesceMs: 0,
          batchWarmupStaggerMs: 0,
        }).pipe(
          Layer.provide(
            Layer.mergeAll(
              Layer.succeed(ServerConfig.ServerConfig, {
                stateDir,
              } as ServerConfig.ServerConfig["Service"]),
              Layer.succeed(ThreadManagementService.ThreadManagementService, threads),
              Layer.succeed(ThreadLaunchService.ThreadLaunchService, launches),
              Layer.succeed(ProviderRegistry.ProviderRegistry, {
                getProviders: Effect.succeed([]),
              } as unknown as ProviderRegistry.ProviderRegistry["Service"]),
              Layer.succeed(GitWorkflowService.GitWorkflowService, gitWorkflow),
              Layer.succeed(ProjectService.ProjectService, projects),
            ),
          ),
        );

        const built = yield* Layer.build(layer);
        const swarm = Context.get(built, AgySwarm.AgySwarm);
        yield* Deferred.await(eventsSubscribed);

        yield* swarm.add(coordinatorId, {
          name: "lead",
          brief: "own worktree",
          workspace: "worktree",
        });
        const snap = yield* swarm.snapshot(coordinatorId);
        const leadId = snap!.members.find((m) => m.name === "lead")!.threadId;

        // Start killing lead; Phase 2 pauses in gitWorkflow.localStatus while swarmLock is released.
        const killFiber = yield* Effect.forkChild(swarm.kill(coordinatorId, "lead"));
        yield* Deferred.await(statusStarted);

        // During Phase 2, lead spawns a workspace:"inherit" helper sharing /tmp/wt-lead.
        yield* swarm.add(leadId, { name: "wt-helper", brief: "share lead worktree" });

        // Release Phase 2: Phase 3 must see wt-helper under lock and keep /tmp/wt-lead intact.
        yield* Deferred.succeed(releaseStatus, undefined);
        const killOutput = yield* Fiber.join(killFiber);
        assert.include(killOutput, "Kept shared worktree");
        assert.deepStrictEqual(removedPaths, []);
      }),
    ).pipe(Effect.provide(NodeServices.layer)),
);

it.effect(
  "preserves dirtyMetricsSwarms when persistToDisk fails under metricsFlushMs=0 so finalizer flushes on shutdown",
  () =>
    Effect.scoped(
      Effect.gen(function* () {
        const realFs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const stateDir = yield* realFs.makeTempDirectoryScoped({
          prefix: "agy-swarm-dirty-retry-",
        });
        let failNextMetricRename = false;
        const failedRenameSeen = yield* Deferred.make<void>();
        const flakyFs = {
          ...realFs,
          rename: (from: string, to: string) =>
            Effect.suspend(() => {
              if (failNextMetricRename && to.endsWith(".json")) {
                failNextMetricRename = false;
                return Deferred.succeed(failedRenameSeen, undefined).pipe(
                  Effect.andThen(realFs.rename(path.join(stateDir, "nonexistent-ebusy.tmp"), to)),
                );
              }
              return realFs.rename(from, to);
            }),
        } as unknown as FileSystem.FileSystem;

        const coordinatorId = ThreadId.make("thread:coordinator");
        const shells = new Map<ThreadId, OrchestrationV2ThreadShell>([
          [coordinatorId, makeShell(coordinatorId, "completed")],
        ]);
        const events = yield* PubSub.unbounded<OrchestrationV2DomainEvent>();
        const eventsSubscribed = yield* Deferred.make<void>();

        const threads = {
          getThreadShell: (threadId: ThreadId) =>
            Effect.succeed(shells.get(threadId) ?? makeShell(threadId, "completed")),
          sendToThread: () => Effect.void,
          dispatch: () => Effect.void,
          streamDomainEvents: Stream.unwrap(
            Effect.gen(function* () {
              const sub = yield* PubSub.subscribe(events);
              yield* Deferred.succeed(eventsSubscribed, undefined);
              return Stream.fromSubscription(sub);
            }),
          ),
        } as unknown as ThreadManagementService.ThreadManagementService["Service"];

        const launches = {
          launch: (input: { readonly threadId: ThreadId }) =>
            Effect.sync(() => {
              shells.set(input.threadId, makeShell(input.threadId, "completed"));
              return { projection: { thread: shells.get(input.threadId) } };
            }),
        } as unknown as ThreadLaunchService.ThreadLaunchService["Service"];

        const layer = AgySwarm.makeLayer({
          wakeCoalesceMs: 0,
          batchWarmupStaggerMs: 0,
          metricsFlushMs: 0,
        }).pipe(
          Layer.provide(
            Layer.mergeAll(
              Layer.succeed(ServerConfig.ServerConfig, {
                stateDir,
              } as ServerConfig.ServerConfig["Service"]),
              Layer.succeed(FileSystem.FileSystem, flakyFs),
              Layer.succeed(ThreadManagementService.ThreadManagementService, threads),
              Layer.succeed(ThreadLaunchService.ThreadLaunchService, launches),
              Layer.succeed(ProviderRegistry.ProviderRegistry, {
                getProviders: Effect.succeed([]),
              } as unknown as ProviderRegistry.ProviderRegistry["Service"]),
              Layer.succeed(
                GitWorkflowService.GitWorkflowService,
                {} as unknown as GitWorkflowService.GitWorkflowService["Service"],
              ),
              Layer.succeed(
                ProjectService.ProjectService,
                {} as unknown as ProjectService.ProjectService["Service"],
              ),
            ),
          ),
        );

        let swarmId = "";
        yield* Effect.scoped(
          Effect.gen(function* () {
            const built = yield* Layer.build(layer);
            const swarm = Context.get(built, AgySwarm.AgySwarm);
            yield* Deferred.await(eventsSubscribed);

            yield* swarm.add(coordinatorId, { name: "w1", brief: "work" });
            const snap = yield* swarm.snapshot(coordinatorId);
            swarmId = snap!.id;
            const w1Id = snap!.members.find((m) => m.name === "w1")!.threadId;

            // Fail the immediate metricsFlushMs=0 rename; dirty flag must stay set for shutdown flush.
            failNextMetricRename = true;
            yield* PubSub.publish(events, {
              id: EventId.make("evt:metric-retry"),
              type: "provider-thread.updated",
              threadId: w1Id,
              providerInstanceId: instanceId,
              occurredAt: now,
              payload: {
                id: w1Id,
                appThreadId: w1Id,
                contextUsage: { usedTokens: 77_777, maxTokens: 200_000 },
              },
            } as unknown as OrchestrationV2DomainEvent);
            yield* Deferred.await(failedRenameSeen);
            yield* Effect.yieldNow;
          }),
        );

        // After scope finalizer runs, the dirty swarm was retried and persisted to disk.
        const raw = yield* realFs.readFileString(
          path.join(stateDir, "agy", "swarms", `${swarmId}.json`),
        );
        assert.include(raw, '"lastContextTokens":77777');
      }),
    ).pipe(Effect.provide(NodeServices.layer)),
);

it.effect("retries transient PermissionDenied/Busy rename failures when persisting to disk", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const realFs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const stateDir = yield* realFs.makeTempDirectoryScoped({
        prefix: "agy-swarm-rename-retry-",
      });
      let remainingFailures = 2;
      let renameAttempts = 0;
      const transientFs = {
        ...realFs,
        rename: (from: string, to: string) =>
          Effect.suspend(() => {
            if (to.endsWith(".json")) {
              renameAttempts += 1;
              if (remainingFailures > 0) {
                const tag = remainingFailures === 2 ? "PermissionDenied" : "Busy";
                remainingFailures -= 1;
                return Effect.fail({ reason: { _tag: tag } } as never);
              }
            }
            return realFs.rename(from, to);
          }),
      } as unknown as FileSystem.FileSystem;

      const coordinatorId = ThreadId.make("thread:coordinator-retry");
      const shells = new Map<ThreadId, OrchestrationV2ThreadShell>([
        [coordinatorId, makeShell(coordinatorId, "completed")],
      ]);
      const events = yield* PubSub.unbounded<OrchestrationV2DomainEvent>();
      const eventsSubscribed = yield* Deferred.make<void>();
      const threads = {
        getThreadShell: (threadId: ThreadId) =>
          Effect.succeed(shells.get(threadId) ?? makeShell(threadId, "completed")),
        sendToThread: () => Effect.void,
        dispatch: () => Effect.void,
        streamDomainEvents: Stream.unwrap(
          Effect.gen(function* () {
            const sub = yield* PubSub.subscribe(events);
            yield* Deferred.succeed(eventsSubscribed, undefined);
            return Stream.fromSubscription(sub);
          }),
        ),
      } as unknown as ThreadManagementService.ThreadManagementService["Service"];
      const launches = {
        launch: (input: { readonly threadId: ThreadId }) =>
          Effect.sync(() => {
            shells.set(input.threadId, makeShell(input.threadId, "completed"));
            return { projection: { thread: shells.get(input.threadId) } };
          }),
      } as unknown as ThreadLaunchService.ThreadLaunchService["Service"];

      const layer = AgySwarm.makeLayer({
        wakeCoalesceMs: 0,
        batchWarmupStaggerMs: 0,
        renameRetryDelayMs: 0,
      }).pipe(
        Layer.provide(
          Layer.mergeAll(
            Layer.succeed(ServerConfig.ServerConfig, {
              stateDir,
            } as ServerConfig.ServerConfig["Service"]),
            Layer.succeed(FileSystem.FileSystem, transientFs),
            Layer.succeed(ThreadManagementService.ThreadManagementService, threads),
            Layer.succeed(ThreadLaunchService.ThreadLaunchService, launches),
            Layer.succeed(ProviderRegistry.ProviderRegistry, {
              getProviders: Effect.succeed([]),
            } as unknown as ProviderRegistry.ProviderRegistry["Service"]),
            Layer.succeed(
              GitWorkflowService.GitWorkflowService,
              {} as unknown as GitWorkflowService.GitWorkflowService["Service"],
            ),
            Layer.succeed(
              ProjectService.ProjectService,
              {} as unknown as ProjectService.ProjectService["Service"],
            ),
          ),
        ),
      );

      const built = yield* Layer.build(layer);
      const swarm = Context.get(built, AgySwarm.AgySwarm);
      yield* Deferred.await(eventsSubscribed);

      yield* swarm.add(coordinatorId, { name: "w1", brief: "persist through transient lock" });
      const snap = yield* swarm.snapshot(coordinatorId);
      assert.isNotNull(snap);
      assert.isAtLeast(renameAttempts, 3);
      const raw = yield* realFs.readFileString(
        path.join(stateDir, "agy", "swarms", `${snap!.id}.json`),
      );
      assert.include(raw, "persist through transient lock");
      const files = yield* realFs.readDirectory(path.join(stateDir, "agy", "swarms"));
      assert.isFalse(files.some((file) => file.includes(".tmp")));
    }),
  ).pipe(Effect.provide(NodeServices.layer)),
);

it.effect(
  "clears active thread flags on thread.deleted and propagates interruption during rename retry",
  () =>
    Effect.scoped(
      Effect.gen(function* () {
        const realFs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const stateDir = yield* realFs.makeTempDirectoryScoped({
          prefix: "agy-swarm-delete-interrupt-",
        });
        let blockRenameOnTitle = false;
        const renameBlocked = yield* Deferred.make<void>();
        const flakyFs = {
          ...realFs,
          rename: (from: string, to: string) =>
            Effect.suspend(() => {
              if (blockRenameOnTitle && to.endsWith(".json")) {
                return Deferred.succeed(renameBlocked, undefined).pipe(
                  Effect.andThen(Effect.fail({ reason: { _tag: "Busy" } } as never)),
                );
              }
              return realFs.rename(from, to);
            }),
        } as unknown as FileSystem.FileSystem;

        const coordinatorId = ThreadId.make("thread:coordinator-del-int");
        const shells = new Map<ThreadId, OrchestrationV2ThreadShell>([
          [coordinatorId, makeShell(coordinatorId, "completed")],
        ]);
        const events = yield* PubSub.unbounded<OrchestrationV2DomainEvent>();
        const eventsSubscribed = yield* Deferred.make<void>();
        const threads = {
          getThreadShell: (threadId: ThreadId) =>
            Effect.succeed(shells.get(threadId) ?? makeShell(threadId, "completed")),
          sendToThread: () => Effect.void,
          dispatch: () => Effect.void,
          streamDomainEvents: Stream.unwrap(
            Effect.gen(function* () {
              const sub = yield* PubSub.subscribe(events);
              yield* Deferred.succeed(eventsSubscribed, undefined);
              return Stream.fromSubscription(sub);
            }),
          ),
        } as unknown as ThreadManagementService.ThreadManagementService["Service"];
        const launches = {
          launch: (input: { readonly threadId: ThreadId }) =>
            Effect.sync(() => {
              shells.set(input.threadId, makeShell(input.threadId, "completed"));
              return { projection: { thread: shells.get(input.threadId) } };
            }),
        } as unknown as ThreadLaunchService.ThreadLaunchService["Service"];

        const layer = AgySwarm.makeLayer({
          wakeCoalesceMs: 0,
          batchWarmupStaggerMs: 0,
          renameRetryDelayMs: 60_000,
        }).pipe(
          Layer.provide(
            Layer.mergeAll(
              Layer.succeed(ServerConfig.ServerConfig, {
                stateDir,
              } as ServerConfig.ServerConfig["Service"]),
              Layer.succeed(FileSystem.FileSystem, flakyFs),
              Layer.succeed(ThreadManagementService.ThreadManagementService, threads),
              Layer.succeed(ThreadLaunchService.ThreadLaunchService, launches),
              Layer.succeed(ProviderRegistry.ProviderRegistry, {
                getProviders: Effect.succeed([]),
              } as unknown as ProviderRegistry.ProviderRegistry["Service"]),
              Layer.succeed(
                GitWorkflowService.GitWorkflowService,
                {} as unknown as GitWorkflowService.GitWorkflowService["Service"],
              ),
              Layer.succeed(
                ProjectService.ProjectService,
                {} as unknown as ProjectService.ProjectService["Service"],
              ),
            ),
          ),
        );

        const built = yield* Layer.build(layer);
        const swarm = Context.get(built, AgySwarm.AgySwarm);
        yield* Deferred.await(eventsSubscribed);

        yield* swarm.add(coordinatorId, { name: "w1", brief: "work" });
        const snap = yield* swarm.snapshot(coordinatorId);
        const workerId = ThreadId.make(snap!.members.find((m) => m.name === "w1")!.threadId);
        assert.isTrue(AgySwarm.isActiveSwarmCoordinator(stateDir, coordinatorId));
        assert.isTrue(AgySwarm.isSwarmThreadOrPending(stateDir, workerId));

        // Interrupting during rename retry delay must propagate interruption and remove the temp file.
        blockRenameOnTitle = true;
        const titleFiber = yield* swarm
          .setTitle(coordinatorId, "Interrupted Title", undefined)
          .pipe(Effect.forkChild);
        yield* Deferred.await(renameBlocked);
        yield* Effect.yieldNow;
        yield* Fiber.interrupt(titleFiber);
        const exit = yield* Fiber.await(titleFiber);
        assert.isTrue(Exit.isFailure(exit));
        if (Exit.isFailure(exit)) {
          assert.isTrue(Cause.hasInterruptsOnly(exit.cause));
        }
        const files = yield* realFs.readDirectory(path.join(stateDir, "agy", "swarms"));
        assert.isFalse(files.some((file) => file.includes(".tmp")));
        blockRenameOnTitle = false;

        // thread.deleted must clear active coordinator/thread tracking immediately.
        yield* PubSub.publish(events, {
          id: EventId.make("evt-del-worker"),
          threadId: workerId,
          occurredAt: now,
          type: "thread.deleted",
          payload: { threadId: workerId },
        } as unknown as OrchestrationV2DomainEvent);
        yield* PubSub.publish(events, {
          id: EventId.make("evt-del-coord"),
          threadId: coordinatorId,
          occurredAt: now,
          type: "thread.deleted",
          payload: { threadId: coordinatorId },
        } as unknown as OrchestrationV2DomainEvent);
        yield* Effect.yieldNow;
        yield* Effect.yieldNow;
        assert.isFalse(AgySwarm.isSwarmThreadOrPending(stateDir, workerId));
        assert.isFalse(AgySwarm.isActiveSwarmCoordinator(stateDir, coordinatorId));
      }),
    ).pipe(Effect.provide(NodeServices.layer)),
);

it.effect(
  "rolls back lastReadSeq on failed wakes, supports A->B->A setModel switches, and emits structured [quota] alerts",
  () =>
    withSwarmHarness(
      ({
        swarm,
        coordinatorId,
        workerId,
        sent,
        dispatched,
        setStatus,
        setShellFields,
        emitRunStatus,
      }) =>
        Effect.gen(function* () {
          // 1. Coordinator wakes worker -> lastReadSeq advances -> worker turn fails with usage_limit -> lastReadSeq rolls back.
          setStatus(workerId, "completed");
          const beforeSnap = yield* swarm.snapshot(coordinatorId);
          const beforeReadSeq = beforeSnap!.members.find((m) => m.name === "worker")!.lastReadSeq;
          yield* swarm.post(coordinatorId, { text: "@worker implement feature X" });
          const afterWakeSnap = yield* swarm.snapshot(coordinatorId);
          const afterWakeReadSeq = afterWakeSnap!.members.find(
            (m) => m.name === "worker",
          )!.lastReadSeq;
          assert.isAbove(afterWakeReadSeq, beforeReadSeq);

          setStatus(workerId, "failed");
          setShellFields(workerId, {
            lastError: "Quota exceeded for model",
            lastErrorClass: "usage_limit",
            usageLimitResetAt: "2026-12-06T00:00:00Z",
          });
          yield* emitRunStatus(workerId, "failed", "run:quota-1");
          yield* Effect.yieldNow;
          yield* Effect.yieldNow;

          const afterFailSnap = yield* swarm.snapshot(coordinatorId);
          const failedWorker = afterFailSnap!.members.find((m) => m.name === "worker")!;
          assert.strictEqual(failedWorker.lastReadSeq, beforeReadSeq);
          assert.strictEqual(failedWorker.lastFailureClass, "usage_limit");
          assert.strictEqual(failedWorker.lastFailureResetAt, "2026-12-06T00:00:00Z");

          // Structured [quota] alert sent to coordinator with reset time and resume instructions.
          const quotaPost = afterFailSnap!.posts.find((post) => post.text.includes("[quota]"));
          assert.isDefined(quotaPost);
          assert.include(quotaPost!.text, "resets 2026-12-06T00:00:00Z");
          assert.include(quotaPost!.text, "resume:true");

          // 2. setModel uses nonce commandId so switching A -> B -> A at the same board head succeeds and clears failure class.
          setStatus(workerId, "completed");
          yield* swarm.setModel(coordinatorId, { name: "worker", model: "gpt-5-mini" });
          yield* swarm.setModel(coordinatorId, { name: "worker", model: "gpt-5" });
          const modelCmdIds = dispatched
            .filter((cmd) => cmd.type === "thread.model-selection.set" && cmd.threadId === workerId)
            .map((cmd) => cmd.commandId);
          assert.lengthOf(modelCmdIds, 2);
          assert.notStrictEqual(modelCmdIds[0], modelCmdIds[1]);
          const switchedSnap = yield* swarm.snapshot(coordinatorId);
          const recoveredWorker = switchedSnap!.members.find((m) => m.name === "worker")!;
          assert.isUndefined(recoveredWorker.lastFailureClass);
          assert.strictEqual(recoveredWorker.model, "codex/gpt-5");

          // 3. Coordinator failure records lastFailureClass and posts non-mentioning [quota] system notice.
          const sentBeforeCoordFail = sent.length;
          setStatus(coordinatorId, "failed");
          setShellFields(coordinatorId, {
            lastError: "429 too many requests",
            lastErrorClass: "usage_limit",
          });
          yield* emitRunStatus(coordinatorId, "failed", "run:coord-quota");
          yield* Effect.yieldNow;
          yield* Effect.yieldNow;
          const coordFailSnap = yield* swarm.snapshot(coordinatorId);
          const failedCoord = coordFailSnap!.members.find((m) => m.role === "coordinator")!;
          assert.strictEqual(failedCoord.lastFailureClass, "usage_limit");
          assert.isTrue(
            coordFailSnap!.posts.some(
              (post) => post.text.includes("[quota] coordinator") && post.mentions.length === 0,
            ),
          );
          assert.strictEqual(sent.length, sentBeforeCoordFail);
        }),
      {
        providers: [
          {
            instanceId: "codex",
            driver: "codex",
            enabled: true,
            installed: true,
            models: [
              { slug: "gpt-5", name: "GPT-5", isLegacy: false },
              { slug: "gpt-5-mini", name: "GPT-5 Mini", isLegacy: false },
            ],
          },
        ],
      },
    ),
);

it.effect("orders Turn-0 pool prompts shared-first before per-worker identity and task tail", () =>
  withSwarmHarness(
    ({ swarm, coordinatorId, launchedPrompts }) =>
      Effect.gen(function* () {
        const before = launchedPrompts.length;
        yield* swarm.add(coordinatorId, {
          name: "shard",
          brief: "SHARED_BRIEF_MARKER: Audit all modules consistently.",
          n: 2,
          tasks: ["module A", "module B"],
        });
        const poolPrompts = launchedPrompts.slice(before);
        const p1 = poolPrompts.find((entry) => entry.text.includes("`shard-1`"))!.text;
        const p2 = poolPrompts.find((entry) => entry.text.includes("`shard-2`"))!.text;
        const idxShared1 = p1.indexOf("SHARED_BRIEF_MARKER");
        const idxIdentity1 = p1.indexOf("<worker_identity>");
        const idxPart1 = p1.indexOf("## Your part");
        assert.isAbove(idxShared1, 0);
        assert.isBelow(idxShared1, idxIdentity1);
        assert.isBelow(idxIdentity1, idxPart1);
        // Everything before `<worker_identity>` is byte-identical across pooled workers.
        assert.strictEqual(p1.slice(0, idxIdentity1), p2.slice(0, p2.indexOf("<worker_identity>")));
        assert.include(p1, "module A");
        assert.include(p2, "module B");
      }),
    { tuning: { batchWarmupStaggerMs: 0 } },
  ),
);

it.effect(
  "defaults multi-worker add to batch_done, honors batchWakeTimeoutSec, and prunes failed batch members",
  () =>
    withSwarmHarness(
      ({ swarm, coordinatorId, sent, setStatus, emitRunStatus }) =>
        Effect.gen(function* () {
          yield* swarm.add(coordinatorId, {
            workers: [
              { name: "b1", brief: "part 1" },
              { name: "b2", brief: "part 2" },
            ],
            batchWakeTimeoutSec: 30,
          });
          const snap = yield* swarm.snapshot(coordinatorId);
          const b1Id = snap!.members.find((m) => m.name === "b1")!.threadId;
          const b2Id = snap!.members.find((m) => m.name === "b2")!.threadId;
          setStatus(b1Id, "running");
          setStatus(b2Id, "running");

          // b1 finishes: coordinator wake is held because b2 is still running in the default batch_done batch.
          const sentBefore = sent.length;
          setStatus(b1Id, "completed");
          yield* swarm.post(b1Id, { text: "@coordinator [done] part 1 finished" });
          assert.strictEqual(sent.length, sentBefore);

          // b2 fails: batch prunes b2 and wakes coordinator immediately without waiting 30s.
          setStatus(b2Id, "failed");
          yield* emitRunStatus(b2Id, "failed", "run:b2-fail");
          yield* Effect.yieldNow;
          yield* Effect.yieldNow;
          assert.isAbove(sent.length, sentBefore);
        }),
      { tuning: { batchWarmupStaggerMs: 0 } },
    ),
);

it.effect(
  "kill refuses unmerged branch commits unless forced, and land supports merge/conflict-abort/killAfter",
  () =>
    Effect.scoped(
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const stateDir = yield* fs.makeTempDirectoryScoped({ prefix: "agy-swarm-land-" });
        const coordinatorId = ThreadId.make("thread:coord");
        const shells = new Map<ThreadId, OrchestrationV2ThreadShell>([
          [
            coordinatorId,
            {
              ...makeShell(coordinatorId, "completed"),
              branch: "main",
              worktreePath: "/repo/main",
            },
          ],
        ]);
        const gitCalls: Array<ReadonlyArray<string>> = [];
        let unmergedCount = 2;
        let mergeConflict = false;
        const events = yield* PubSub.unbounded<OrchestrationV2DomainEvent>();
        const eventsSubscribed = yield* Deferred.make<void>();
        const removedWorktrees: string[] = [];

        const threads = {
          getThreadShell: (threadId: ThreadId) =>
            Effect.succeed(shells.get(threadId) ?? makeShell(threadId, "completed")),
          sendToThread: () => Effect.void,
          dispatch: () => Effect.void,
          streamDomainEvents: Stream.unwrap(
            Effect.gen(function* () {
              const sub = yield* PubSub.subscribe(events);
              yield* Deferred.succeed(eventsSubscribed, undefined);
              return Stream.fromSubscription(sub);
            }),
          ),
        } as unknown as ThreadManagementService.ThreadManagementService["Service"];

        const launches = {
          launch: (input: { readonly threadId: ThreadId; readonly title: string }) =>
            Effect.sync(() => {
              const name = input.title.split(" · ").at(-1) ?? "w";
              const shell: OrchestrationV2ThreadShell = {
                ...makeShell(input.threadId, "completed"),
                worktreePath: `/repo/wt-${name}`,
                branch: `swarm/${name}`,
              };
              shells.set(input.threadId, shell);
              return { projection: { thread: shell } };
            }),
        } as unknown as ThreadLaunchService.ThreadLaunchService["Service"];

        const gitWorkflow = {
          localStatus: () =>
            Effect.succeed({
              isRepo: true,
              hasWorkingTreeChanges: false,
              workingTree: { files: [] },
            }),
          invalidateStatus: () => Effect.void,
          repositoryRoot: () => Effect.succeed("/repo/main"),
          removeWorktree: (input: { readonly path: string }) =>
            Effect.sync(() => {
              removedWorktrees.push(input.path);
            }),
          deleteLocalBranch: () => Effect.void,
        } as unknown as GitWorkflowService.GitWorkflowService["Service"];

        const layer = AgySwarm.makeLayer({
          wakeCoalesceMs: 0,
          batchWarmupStaggerMs: 0,
          gitRunner: (_cwd, args) =>
            Effect.sync(() => {
              gitCalls.push(args);
              if (args[0] === "rev-list") {
                return { stdout: `${unmergedCount}\n`, stderr: "", exitCode: 0 };
              }
              if (args[0] === "rev-parse") {
                return { stdout: "abc123\n", stderr: "", exitCode: 0 };
              }
              if (args[0] === "merge" && args[1] === "--no-edit") {
                if (mergeConflict) {
                  return { stdout: "", stderr: "CONFLICT (content)", exitCode: 1 };
                }
                unmergedCount = 0;
                return { stdout: "Merge made", stderr: "", exitCode: 0 };
              }
              if (args[0] === "diff" && args.includes("--diff-filter=U")) {
                return { stdout: "src/conflict.ts\n", stderr: "", exitCode: 0 };
              }
              if (args[0] === "diff" && args.includes("--stat")) {
                return { stdout: " src/feature.ts | 10 ++++++++++\n", stderr: "", exitCode: 0 };
              }
              return { stdout: "", stderr: "", exitCode: 0 };
            }),
        }).pipe(
          Layer.provide(
            Layer.mergeAll(
              Layer.succeed(ServerConfig.ServerConfig, {
                stateDir,
              } as ServerConfig.ServerConfig["Service"]),
              Layer.succeed(ThreadManagementService.ThreadManagementService, threads),
              Layer.succeed(ThreadLaunchService.ThreadLaunchService, launches),
              Layer.succeed(ProviderRegistry.ProviderRegistry, {
                getProviders: Effect.succeed([]),
              } as unknown as ProviderRegistry.ProviderRegistry["Service"]),
              Layer.succeed(GitWorkflowService.GitWorkflowService, gitWorkflow),
              Layer.succeed(ProjectService.ProjectService, {
                getById: () =>
                  Effect.succeed({ _tag: "Some", value: { workspaceRoot: "/repo/main" } }),
              } as unknown as ProjectService.ProjectService["Service"]),
            ),
          ),
        );

        const built = yield* Layer.build(layer);
        const swarm = Context.get(built, AgySwarm.AgySwarm);
        yield* Deferred.await(eventsSubscribed);

        yield* swarm.add(coordinatorId, {
          name: "wt-worker",
          brief: "commit on branch",
          workspace: "worktree",
        });

        // 1. kill without force MUST refuse when branch has unmerged commits.
        const refusedKill = yield* Effect.result(swarm.kill(coordinatorId, "wt-worker"));
        assert.isTrue(refusedKill._tag === "Failure");
        if (refusedKill._tag === "Failure") {
          assert.include(refusedKill.failure.reason, "2 unmerged commit(s)");
          assert.include(refusedKill.failure.reason, 'action:"land"');
        }

        // 2. land with conflict auto-aborts and lists conflicted files.
        mergeConflict = true;
        const conflictLand = yield* Effect.result(
          swarm.land(coordinatorId, { name: "wt-worker", strategy: "merge" }),
        );
        assert.isTrue(conflictLand._tag === "Failure");
        if (conflictLand._tag === "Failure") {
          assert.include(conflictLand.failure.reason, "src/conflict.ts");
        }
        assert.isTrue(gitCalls.some((c) => c[0] === "merge" && c[1] === "--abort"));

        // 3. land succeeds cleanly with diff stat and killAfter removes worktree.
        mergeConflict = false;
        const landed = yield* swarm.land(coordinatorId, {
          name: "wt-worker",
          strategy: "merge",
          killAfter: true,
        });
        assert.include(landed, "Landed wt-worker (swarm/wt-worker) via merge (2 commit(s))");
        assert.include(landed, "src/feature.ts");
        assert.include(landed, "Killed wt-worker");
        assert.deepStrictEqual(removedWorktrees, ["/repo/wt-wt-worker"]);
      }),
    ).pipe(Effect.provide(NodeServices.layer)),
);

it.effect(
  "omits posts with postsOmitted:true on unchanged-head activity updates in changes()",
  () =>
    withSwarmHarness(({ swarm, coordinatorId, workerId, emitTurnItem, awaitDomainSubscription }) =>
      Effect.gen(function* () {
        const snapshots = yield* Queue.unbounded<AgySwarmSnapshot | null>();
        const subscribed = awaitDomainSubscription();
        const watcher = yield* Effect.forkChild(
          Stream.runForEach(swarm.changes(coordinatorId), (snap) =>
            Queue.offer(snapshots, snap).pipe(Effect.asVoid),
          ),
        );
        const initial = yield* Queue.take(snapshots);
        yield* subscribed;
        assert.isNotNull(initial);
        assert.isAbove(initial!.posts.length, 0);
        assert.isUndefined(initial!.postsOmitted);

        yield* emitTurnItem(workerId, { type: "command_execution", input: "vp test" });
        yield* TestClock.adjust("300 millis");
        const delta = yield* Queue.take(snapshots);
        assert.isNotNull(delta);
        assert.strictEqual(delta!.head, initial!.head);
        assert.isTrue(delta!.postsOmitted);
        assert.lengthOf(delta!.posts, 0);
        yield* Fiber.interrupt(watcher);
      }),
    ),
);

it.effect(
  "land(squash) with killAfter:true and land(cherry-pick) + kill succeed while guarding post-land commits",
  () =>
    Effect.scoped(
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const stateDir = yield* fs.makeTempDirectoryScoped({ prefix: "agy-swarm-land-squash-" });
        const coordinatorId = ThreadId.make("thread:coord");
        const shells = new Map<ThreadId, OrchestrationV2ThreadShell>([
          [
            coordinatorId,
            {
              ...makeShell(coordinatorId, "completed"),
              branch: "main",
              worktreePath: "/repo/main",
            },
          ],
        ]);
        const branchShas = new Map<string, string>([
          ["swarm/sq-worker", "sha-sq-1"],
          ["swarm/cp-worker", "sha-cp-1"],
        ]);
        const events = yield* PubSub.unbounded<OrchestrationV2DomainEvent>();
        const eventsSubscribed = yield* Deferred.make<void>();
        const removedWorktrees: string[] = [];

        const threads = {
          getThreadShell: (threadId: ThreadId) =>
            Effect.succeed(shells.get(threadId) ?? makeShell(threadId, "completed")),
          sendToThread: () => Effect.void,
          dispatch: () => Effect.void,
          streamDomainEvents: Stream.unwrap(
            Effect.gen(function* () {
              const sub = yield* PubSub.subscribe(events);
              yield* Deferred.succeed(eventsSubscribed, undefined);
              return Stream.fromSubscription(sub);
            }),
          ),
        } as unknown as ThreadManagementService.ThreadManagementService["Service"];

        const launches = {
          launch: (input: { readonly threadId: ThreadId; readonly title: string }) =>
            Effect.sync(() => {
              const name = input.title.split(" · ").at(-1) ?? "w";
              const shell: OrchestrationV2ThreadShell = {
                ...makeShell(input.threadId, "completed"),
                worktreePath: `/repo/wt-${name}`,
                branch: `swarm/${name}`,
              };
              shells.set(input.threadId, shell);
              return { projection: { thread: shell } };
            }),
        } as unknown as ThreadLaunchService.ThreadLaunchService["Service"];

        const gitWorkflow = {
          localStatus: () =>
            Effect.succeed({
              isRepo: true,
              hasWorkingTreeChanges: false,
              workingTree: { files: [] },
            }),
          invalidateStatus: () => Effect.void,
          repositoryRoot: () => Effect.succeed("/repo/main"),
          removeWorktree: (input: { readonly path: string }) =>
            Effect.sync(() => {
              removedWorktrees.push(input.path);
            }),
          deleteLocalBranch: () => Effect.void,
        } as unknown as GitWorkflowService.GitWorkflowService["Service"];

        const layer = AgySwarm.makeLayer({
          wakeCoalesceMs: 0,
          batchWarmupStaggerMs: 0,
          gitRunner: (_cwd, args) =>
            Effect.sync(() => {
              // Neither squash nor cherry-pick adds the branch as a merge parent, so rev-list stays > 0.
              if (args[0] === "rev-list") {
                return { stdout: "2\n", stderr: "", exitCode: 0 };
              }
              if (args[0] === "rev-parse") {
                const ref = args[1] ?? "HEAD";
                return {
                  stdout: `${branchShas.get(ref) ?? "head-sha"}\n`,
                  stderr: "",
                  exitCode: 0,
                };
              }
              if (args[0] === "diff" && args.includes("--stat")) {
                return { stdout: " src/landed.ts | 4 ++++\n", stderr: "", exitCode: 0 };
              }
              return { stdout: "", stderr: "", exitCode: 0 };
            }),
        }).pipe(
          Layer.provide(
            Layer.mergeAll(
              Layer.succeed(ServerConfig.ServerConfig, {
                stateDir,
              } as ServerConfig.ServerConfig["Service"]),
              Layer.succeed(ThreadManagementService.ThreadManagementService, threads),
              Layer.succeed(ThreadLaunchService.ThreadLaunchService, launches),
              Layer.succeed(ProviderRegistry.ProviderRegistry, {
                getProviders: Effect.succeed([]),
              } as unknown as ProviderRegistry.ProviderRegistry["Service"]),
              Layer.succeed(GitWorkflowService.GitWorkflowService, gitWorkflow),
              Layer.succeed(ProjectService.ProjectService, {
                getById: () =>
                  Effect.succeed({ _tag: "Some", value: { workspaceRoot: "/repo/main" } }),
              } as unknown as ProjectService.ProjectService["Service"]),
            ),
          ),
        );

        const built = yield* Layer.build(layer);
        const swarm = Context.get(built, AgySwarm.AgySwarm);
        yield* Deferred.await(eventsSubscribed);

        yield* swarm.add(coordinatorId, {
          name: "sq-worker",
          brief: "squash work",
          workspace: "worktree",
        });
        yield* swarm.add(coordinatorId, {
          name: "cp-worker",
          brief: "cherry-pick work",
          workspace: "worktree",
        });

        // 1. land(squash) + killAfter:true succeeds even though rev-list --count stays 2.
        const squashLanded = yield* swarm.land(coordinatorId, {
          name: "sq-worker",
          strategy: "squash",
          killAfter: true,
        });
        assert.include(squashLanded, "Landed sq-worker (swarm/sq-worker) via squash (2 commit(s))");
        assert.include(squashLanded, "Killed sq-worker");
        assert.deepStrictEqual(removedWorktrees, ["/repo/wt-sq-worker"]);

        // 2. land(cherry-pick) persists landedBranchSha; if the worker adds a new commit afterwards,
        // non-force kill refuses again; when branch matches landedBranchSha, non-force kill succeeds.
        yield* swarm.land(coordinatorId, { name: "cp-worker", strategy: "cherry-pick" });
        branchShas.set("swarm/cp-worker", "sha-cp-2");
        const refusedAfterNewCommit = yield* Effect.result(swarm.kill(coordinatorId, "cp-worker"));
        assert.isTrue(refusedAfterNewCommit._tag === "Failure");

        branchShas.set("swarm/cp-worker", "sha-cp-1");
        const killedClean = yield* swarm.kill(coordinatorId, "cp-worker");
        assert.include(killedClean, "Killed cp-worker");
        assert.deepStrictEqual(removedWorktrees, ["/repo/wt-sq-worker", "/repo/wt-cp-worker"]);
      }),
    ).pipe(Effect.provide(NodeServices.layer)),
);

it.effect(
  "restores rungSeq and bumps wakeAttempt nonce on failed wake rollback so redelivery never drops or collides",
  () =>
    withSwarmHarness(({ swarm, coordinatorId, workerId, sent, setStatus, emitRunStatus }) =>
      Effect.gen(function* () {
        setStatus(workerId, "completed");
        const sentBefore = sent.length;
        yield* swarm.post(coordinatorId, { text: "@worker first critical task" });
        assert.strictEqual(sent.length, sentBefore + 1);
        const firstWake = sent.at(-1)!;
        assert.include(firstWake.text, "first critical task");
        assert.isDefined(firstWake.commandId);
        assert.notInclude(firstWake.commandId!, ":r");

        // Failed wake rolls back lastReadSeq + rungSeq and must NOT immediately re-ring in a loop.
        setStatus(workerId, "failed");
        yield* emitRunStatus(workerId, "failed", "run:wake-rollback-1");
        yield* Effect.yieldNow;
        yield* Effect.yieldNow;
        const workerWakesAfterFail = sent.filter((entry) => entry.threadId === workerId);
        assert.lengthOf(workerWakesAfterFail, 1);

        // Next mention redelivers BOTH the rolled-back first mention and the new mention with :r1 nonce.
        setStatus(workerId, "completed");
        yield* swarm.post(coordinatorId, { text: "@worker follow-up check" });
        const workerWakesAfterRetry = sent.filter((entry) => entry.threadId === workerId);
        assert.lengthOf(workerWakesAfterRetry, 2);
        const retryWake = workerWakesAfterRetry.at(-1)!;
        assert.include(retryWake.text, "first critical task");
        assert.include(retryWake.text, "follow-up check");
        assert.include(retryWake.commandId!, ":r1");
        assert.include(retryWake.messageId!, ":r1");
        assert.notStrictEqual(retryWake.commandId, firstWake.commandId);
      }),
    ),
);

it.effect(
  "enforces runtimeMode and interactionMode on forked readOnly and writable workers before brief delivery",
  () =>
    withSwarmHarness(({ swarm, coordinatorId, dispatched, sent }) =>
      Effect.gen(function* () {
        const dispatchedBefore = dispatched.length;
        const sentBefore = sent.length;
        yield* swarm.add(coordinatorId, {
          name: "forked-auditor",
          brief: "audit changes",
          fork: "coordinator",
          readOnly: true,
        });
        const snap = yield* swarm.snapshot(coordinatorId);
        const auditorId = ThreadId.make(
          snap!.members.find((m) => m.name === "forked-auditor")!.threadId,
        );
        const auditorCmds = dispatched.slice(dispatchedBefore);
        const forkIdx = auditorCmds.findIndex(
          (cmd) => cmd.type === "thread.fork" && cmd.targetThreadId === auditorId,
        );
        const rtIdx = auditorCmds.findIndex(
          (cmd) => cmd.type === "thread.runtime-mode.set" && cmd.threadId === auditorId,
        );
        const imIdx = auditorCmds.findIndex(
          (cmd) => cmd.type === "thread.interaction-mode.set" && cmd.threadId === auditorId,
        );
        assert.isAtLeast(forkIdx, 0);
        assert.isAbove(rtIdx, forkIdx);
        assert.isAbove(imIdx, rtIdx);
        assert.strictEqual(auditorCmds[rtIdx]!.runtimeMode, "full-access");
        assert.strictEqual(auditorCmds[imIdx]!.interactionMode, "plan");
        assert.isAbove(sent.length, sentBefore);
        assert.strictEqual(sent.at(-1)!.threadId, auditorId);

        // Forking from a readOnly worker with readOnly:false resets modes to writable defaults.
        const beforeWritable = dispatched.length;
        yield* swarm.add(coordinatorId, {
          name: "forked-writer",
          brief: "apply fix",
          fork: "forked-auditor",
          readOnly: false,
        });
        const snap2 = yield* swarm.snapshot(coordinatorId);
        const writerId = ThreadId.make(
          snap2!.members.find((m) => m.name === "forked-writer")!.threadId,
        );
        const writerCmds = dispatched.slice(beforeWritable);
        const writerRt = writerCmds.find(
          (cmd) => cmd.type === "thread.runtime-mode.set" && cmd.threadId === writerId,
        );
        const writerIm = writerCmds.find(
          (cmd) => cmd.type === "thread.interaction-mode.set" && cmd.threadId === writerId,
        );
        assert.strictEqual(writerRt?.runtimeMode, "full-access");
        assert.strictEqual(writerIm?.interactionMode, "default");
      }),
    ),
);

it.effect(
  "flushes completed batch_done wake barrier on worker interrupt even when another worker is busy",
  () =>
    withSwarmHarness(
      ({ swarm, coordinatorId, workerId, sent, setStatus, emitRunStatus, nextWake }) =>
        Effect.gen(function* () {
          // Existing unrelated worker stays running throughout.
          setStatus(workerId, "running");

          yield* swarm.add(coordinatorId, {
            workers: [
              { name: "ib1", brief: "batch part 1" },
              { name: "ib2", brief: "batch part 2" },
            ],
            batchWakeTimeoutSec: 300,
          });
          const snap = yield* swarm.snapshot(coordinatorId);
          const ib1Id = ThreadId.make(snap!.members.find((m) => m.name === "ib1")!.threadId);
          const ib2Id = ThreadId.make(snap!.members.find((m) => m.name === "ib2")!.threadId);
          setStatus(ib1Id, "running");
          setStatus(ib2Id, "running");

          // ib1 finishes -> held by batch_done because ib2 is still active.
          const sentBefore = sent.length;
          setStatus(ib1Id, "completed");
          yield* swarm.post(ib1Id, { text: "@coordinator [done] ib1 finished" });
          assert.strictEqual(sent.length, sentBefore);

          // ib2 is interrupted while unrelated `worker` is STILL running -> batch completes and flushes immediately.
          const wake = nextWake();
          setStatus(ib2Id, "interrupted");
          yield* emitRunStatus(ib2Id, "interrupted", "run:ib2-int");
          yield* wake;
          assert.isAbove(sent.length, sentBefore);
          assert.strictEqual(sent.at(-1)!.threadId, coordinatorId);
          assert.include(sent.at(-1)!.text, "ib1 finished");
        }),
      { tuning: { batchWarmupStaggerMs: 0 } },
    ),
);

it.effect("enforces readOnly inheritance on helpers and blocks land from readOnly workers", () =>
  withSwarmHarness(({ swarm, coordinatorId }) =>
    Effect.gen(function* () {
      yield* swarm.add(coordinatorId, { name: "auditor", brief: "audit only", readOnly: true });
      yield* swarm.add(coordinatorId, {
        name: "builder",
        brief: "build in wt",
        workspace: "worktree",
      });
      const snap = yield* swarm.snapshot(coordinatorId);
      const auditorId = ThreadId.make(snap!.members.find((m) => m.name === "auditor")!.threadId);

      const wtErr = yield* swarm
        .add(auditorId, {
          name: "bad-helper",
          brief: "try worktree",
          workspace: "worktree",
          readOnly: false,
        })
        .pipe(Effect.flip);
      assert.include(wtErr.reason, "Read-only");

      yield* swarm.add(auditorId, {
        name: "sub-auditor",
        brief: "sub audit",
        readOnly: false,
      });
      const snap2 = yield* swarm.snapshot(coordinatorId);
      const subAuditor = snap2!.members.find((m) => m.name === "sub-auditor")!;
      assert.isTrue(subAuditor.readOnly);

      const landErr = yield* swarm.land(auditorId, { name: "builder" }).pipe(Effect.flip);
      assert.include(landErr.reason, "Read-only");
    }),
  ),
);

it.effect(
  "shares one service-level domain subscription across concurrent changes() and activeChanges watchers",
  () =>
    withSwarmHarness(({ swarm, coordinatorId, domainSubscriptionCount }) =>
      Effect.gen(function* () {
        const boardQueues = yield* Effect.all([
          Queue.unbounded<AgySwarmSnapshot | null>(),
          Queue.unbounded<AgySwarmSnapshot | null>(),
          Queue.unbounded<AgySwarmSnapshot | null>(),
        ]);
        const activeQueues = yield* Effect.all([
          Queue.unbounded<AgyActiveSwarmsSnapshot>(),
          Queue.unbounded<AgyActiveSwarmsSnapshot>(),
        ]);
        const fibers = [
          ...(yield* Effect.forEach(boardQueues, (queue) =>
            Effect.forkChild(
              Stream.runForEach(swarm.changes(coordinatorId), (snap) =>
                Queue.offer(queue, snap).pipe(Effect.asVoid),
              ),
            ),
          )),
          ...(yield* Effect.forEach(activeQueues, (queue) =>
            Effect.forkChild(
              Stream.runForEach(swarm.activeChanges, (snap) =>
                Queue.offer(queue, snap).pipe(Effect.asVoid),
              ),
            ),
          )),
        ];
        yield* Effect.forEach(boardQueues, (queue) => Queue.take(queue));
        yield* Effect.forEach(activeQueues, (queue) => Queue.take(queue));
        assert.strictEqual(domainSubscriptionCount(), 1);
        yield* Fiber.interruptAll(fibers);
      }),
    ),
);

it.effect(
  "passes deterministic worktree branch, skips setup on inherit, and cancels preparation on kill",
  () =>
    withSwarmHarness(({ swarm, coordinatorId, launchedPrompts, cancelledPreparations }) =>
      Effect.gen(function* () {
        const before = launchedPrompts.length;
        yield* swarm.add(coordinatorId, {
          name: "wt-worker",
          brief: "isolated change",
          workspace: "worktree",
        });
        yield* swarm.add(coordinatorId, {
          name: "inh-worker",
          brief: "shared change",
          workspace: "inherit",
        });
        const wtLaunch = launchedPrompts[before]!;
        const inhLaunch = launchedPrompts[before + 1]!;
        const wtStrategy = wtLaunch.workspaceStrategy as {
          readonly type: string;
          readonly branch?: string;
        };
        assert.strictEqual(wtStrategy.type, "worktree");
        assert.isTrue(wtStrategy.branch?.startsWith("swarm/wt-worker-"));
        assert.isTrue(inhLaunch.skipSetup);

        yield* swarm.kill(coordinatorId, "wt-worker");
        assert.include(cancelledPreparations, wtLaunch.threadId);
      }),
    ),
);

it.effect(
  "leader interruption in memberStates and activeSnapshot does not resolve followers with empty state",
  () =>
    Effect.gen(function* () {
      const firstEntered = yield* Deferred.make<void>();
      const releaseFirst = yield* Deferred.make<void>();
      let blockNextShellFetch = false;
      yield* withSwarmHarness(
        ({ swarm, coordinatorId, workerId, setStatus }) =>
          Effect.gen(function* () {
            setStatus(workerId, "running");
            blockNextShellFetch = true;
            const leader = yield* swarm.snapshot(coordinatorId).pipe(Effect.forkChild);
            yield* Deferred.await(firstEntered);
            const follower = yield* swarm.snapshot(coordinatorId).pipe(Effect.forkChild);
            yield* Effect.yieldNow;
            yield* Fiber.interrupt(leader);
            yield* Deferred.succeed(releaseFirst, undefined);
            const snap = yield* Fiber.join(follower);
            assert.isNotNull(snap);
            const worker = snap!.members.find((m) => m.threadId === workerId);
            assert.strictEqual(worker?.state, "working");
          }),
        {
          onGetThreadShell: () =>
            Effect.suspend(() => {
              if (!blockNextShellFetch) return Effect.void;
              blockNextShellFetch = false;
              return Deferred.succeed(firstEntered, undefined).pipe(
                Effect.andThen(Deferred.await(releaseFirst)),
              );
            }),
        },
      );
    }),
);

it.effect(
  "renameFromUi trims, bounds length, persists to disk, broadcasts snapshots, and rejects empty titles",
  () =>
    withSwarmHarness(({ swarm, coordinatorId, workerId, stateDir }) =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const snapshots = yield* Queue.unbounded<AgySwarmSnapshot | null>();
        const watcher = yield* Effect.forkChild(
          Stream.runForEach(swarm.changes(coordinatorId), (snap) =>
            Queue.offer(snapshots, snap).pipe(Effect.asVoid),
          ),
        );
        const initial = yield* Queue.take(snapshots);
        assert.isNotNull(initial);

        // Rename from worker thread with padded whitespace.
        const renamed = yield* swarm.renameFromUi(workerId, { title: "   Release Readiness   " });
        assert.deepStrictEqual(renamed, { title: "Release Readiness" });
        yield* TestClock.adjust("300 millis");
        const afterRename = yield* Queue.take(snapshots);
        assert.strictEqual(afterRename?.title, "Release Readiness");

        // Verify persistence on disk.
        const persisted = yield* fs.readFileString(`${stateDir}/agy/swarms/${initial!.id}.json`);
        assert.strictEqual(
          (JSON.parse(persisted) as { readonly title: string }).title,
          "Release Readiness",
        );

        // Verify 120-character cap.
        const longTitle = "A".repeat(150);
        const capped = yield* swarm.renameFromUi(coordinatorId, { title: longTitle });
        assert.strictEqual(capped.title.length, 120);
        yield* TestClock.adjust("300 millis");
        const afterCap = yield* Queue.take(snapshots);
        assert.strictEqual(afterCap?.title.length, 120);

        // Reject whitespace-only title without mutating.
        const emptyResult = yield* Effect.result(
          swarm.renameFromUi(coordinatorId, { title: "   " }),
        );
        assert.isTrue(emptyResult._tag === "Failure");
        assert.strictEqual((yield* swarm.snapshot(coordinatorId))?.title.length, 120);

        // Reject thread outside any swarm.
        const outsiderResult = yield* Effect.result(
          swarm.renameFromUi(ThreadId.make("thread:outsider"), { title: "Nope" }),
        );
        assert.isTrue(outsiderResult._tag === "Failure");

        yield* Fiber.interrupt(watcher);
      }),
    ),
);

it.effect(
  "ignores server-dispatched /compact failures on run.updated without error wakes or failure markers",
  () =>
    withSwarmHarness(({ swarm, coordinatorId, workerId, emitRunStatus, awaitDomainSubscription }) =>
      Effect.gen(function* () {
        yield* awaitDomainSubscription();
        const before = yield* swarm.snapshot(coordinatorId);
        assert.isNotNull(before);
        const headBefore = before!.head;
        const turnsBefore =
          before!.members.find((m) => m.threadId === workerId)?.metrics?.turns ?? 0;

        yield* emitRunStatus(
          workerId,
          "preparing",
          "run:auto-compact-1",
          `antigravity-auto-compact:${workerId}:run-prev`,
        );
        yield* emitRunStatus(
          workerId,
          "failed",
          "run:auto-compact-1",
          `antigravity-auto-compact:${workerId}:run-prev`,
        );
        yield* emitRunStatus(
          workerId,
          "failed",
          "run:idle-compact-1",
          `idle-compact:${workerId}:run-prev`,
        );
        yield* Effect.yieldNow;
        yield* Effect.yieldNow;

        const after = yield* swarm.snapshot(coordinatorId);
        assert.isNotNull(after);
        assert.strictEqual(after!.head, headBefore);
        const worker = after!.members.find((m) => m.threadId === workerId);
        assert.isUndefined(worker?.lastFailureClass);
        assert.strictEqual(worker?.metrics?.turns ?? 0, turnsBefore);
      }),
    ),
);

it.effect(
  "bare resume wakes paused/interrupted workers without unread mentions and setModel honors resume:false and paused state",
  () =>
    withSwarmHarness(
      ({ swarm, coordinatorId, workerId, sent, setStatus }) =>
        Effect.gen(function* () {
          // 1. Pause worker (simulating interrupted shell status after thread.stop)
          yield* swarm.pause(coordinatorId, { name: "worker", reason: "hold on" });
          setStatus(workerId, "interrupted");

          const sentBeforeModel = sent.length;
          // setModel with resume: false MUST NOT wake the paused/interrupted worker
          yield* swarm.setModel(coordinatorId, {
            name: "worker",
            model: "gpt-5-mini",
            resume: false,
          });
          assert.strictEqual(sent.length, sentBeforeModel);
          assert.strictEqual(
            (yield* swarm.snapshot(coordinatorId))?.members.find((m) => m.name === "worker")
              ?.paused,
            true,
          );

          // setModel with omitted resume MUST NOT wake a paused worker either
          yield* swarm.setModel(coordinatorId, {
            name: "worker",
            model: "gpt-5",
          });
          assert.strictEqual(sent.length, sentBeforeModel);
          assert.strictEqual(
            (yield* swarm.snapshot(coordinatorId))?.members.find((m) => m.name === "worker")
              ?.paused,
            true,
          );

          // Bare 1-click resume() (no message, no unread mentions) MUST wake the interrupted worker!
          yield* swarm.resume(coordinatorId, { name: "worker" });
          assert.strictEqual(sent.length, sentBeforeModel + 1);
          assert.strictEqual(sent.at(-1)?.threadId, workerId);
          assert.include(sent.at(-1)?.text ?? "", "resumed you");
          assert.isUndefined(
            (yield* swarm.snapshot(coordinatorId))?.members.find((m) => m.name === "worker")
              ?.paused,
          );

          // 2. setModel with explicit resume: true on a paused worker clears paused AND wakes it
          yield* swarm.pause(coordinatorId, { name: "worker", reason: "pause again" });
          setStatus(workerId, "interrupted");
          const sentBeforeExplicitResume = sent.length;
          yield* swarm.setModel(coordinatorId, {
            name: "worker",
            model: "gpt-5-mini",
            resume: true,
          });
          assert.strictEqual(sent.length, sentBeforeExplicitResume + 1);
          assert.strictEqual(sent.at(-1)?.threadId, workerId);
          assert.isUndefined(
            (yield* swarm.snapshot(coordinatorId))?.members.find((m) => m.name === "worker")
              ?.paused,
          );
        }),
      {
        providers: [
          {
            instanceId: ProviderInstanceId.make("codex"),
            driver: "codex",
            name: "Codex",
            enabled: true,
            installed: true,
            models: [
              { slug: "gpt-5", name: "GPT-5" },
              { slug: "gpt-5-mini", name: "GPT-5 Mini" },
            ],
          } as unknown as import("@t3tools/contracts").ServerProvider,
        ],
      },
    ),
);

it.effect(
  "deduplicates exhaustion [quota] alerts between AgySwarm and recordRecoveryEvent and suppresses coordinator [quota] when fallback exists",
  () =>
    withSwarmHarness(
      ({
        swarm,
        coordinatorId,
        workerId,
        setShellFields,
        emitRunStatus,
        awaitDomainSubscription,
      }) =>
        Effect.gen(function* () {
          yield* awaitDomainSubscription();
          setShellFields(workerId, {
            lastErrorClass: "usage_limit",
            lastError: "5-hour usage limit reached",
          });
          // First, recordRecoveryEvent posts the exhaustion [quota] alert
          yield* (
            swarm.recordRecoveryEvent?.(workerId, {
              kind: "failover",
              title: "Failover exhausted for @worker",
              member: "worker",
              boardAlertText: "@coordinator [quota] worker exhausted all fallback models",
            }) ?? Effect.void
          );
          // Then AgySwarm's run.updated failed handler fires for the same failed run -> MUST NOT duplicate [quota]
          yield* emitRunStatus(workerId, "failed", "run:quota-dedupe-1");
          yield* Effect.yieldNow;
          yield* Effect.yieldNow;

          const snap = yield* swarm.snapshot(coordinatorId);
          const quotaPosts = (snap?.posts ?? []).filter((p) => p.text.includes("[quota]"));
          assert.lengthOf(quotaPosts, 1);
        }),
    ),
);

it.effect(
  "renders top-level sharedBrief identically before <worker_identity> across heterogeneous workers:[...]",
  () =>
    withSwarmHarness(({ swarm, coordinatorId, launchedPrompts }) =>
      Effect.gen(function* () {
        const before = launchedPrompts.length;
        yield* swarm.add(coordinatorId, {
          sharedBrief: "Shared architecture constraints and test commands.",
          workers: [
            { name: "alpha", brief: "Own parser module." },
            { name: "beta", brief: "Own formatter module." },
          ],
        });
        assert.lengthOf(launchedPrompts, before + 2);
        const promptA = launchedPrompts[before]!.text;
        const promptB = launchedPrompts[before + 1]!.text;
        const identityTag = "<worker_identity>";
        const prefixA = promptA.slice(0, promptA.indexOf(identityTag));
        const prefixB = promptB.slice(0, promptB.indexOf(identityTag));
        assert.include(
          prefixA,
          "## Shared brief\nShared architecture constraints and test commands.",
        );
        assert.strictEqual(prefixA, prefixB);
        assert.include(promptA, "## Your part\nOwn parser module.");
        assert.include(promptB, "## Your part\nOwn formatter module.");
      }),
    ),
);

it.effect(
  "injects coordinatorHint only on wake 1 or after compaction, not periodically every 5 wakes",
  () =>
    withSwarmHarness(({ swarm, coordinatorId, workerId, sent, setStatus, emitRunStatus }) =>
      Effect.gen(function* () {
        for (let round = 1; round <= 6; round += 1) {
          yield* swarm.post(workerId, { text: `@coordinator update ${round}` });
          setStatus(coordinatorId, "completed");
          yield* emitRunStatus(coordinatorId, "completed");
          yield* Effect.yieldNow;
        }
        assert.lengthOf(sent, 6);
        assert.include(sent[0]!.text, "Coordinator: keep turn short");
        for (let idx = 1; idx < 6; idx += 1) {
          assert.notInclude(
            sent[idx]!.text,
            "Coordinator: keep turn short",
            `wake ${idx + 1} must not re-inject coordinatorHint without compaction`,
          );
        }
      }),
    ),
);

it.effect(
  "prunes completed swarm state, fires onSwarmWorkerReleased for non-coordinator workers, and tracks live worker count",
  () =>
    withSwarmHarness(({ swarm, coordinatorId, workerId, stateDir }) =>
      Effect.gen(function* () {
        assert.strictEqual(AgySwarm.getActiveSwarmLiveWorkerCount(stateDir), 1);
        const released: Array<ThreadId> = [];
        const unsubscribe = AgySwarm.onSwarmWorkerReleased(stateDir, (tid) => {
          released.push(tid);
        });
        try {
          yield* swarm.post(coordinatorId, { text: "[done] shipped cleanly" });
          assert.strictEqual(AgySwarm.getActiveSwarmLiveWorkerCount(stateDir), 0);
          assert.deepStrictEqual(released, [workerId]);
          const snap = yield* swarm.snapshot(coordinatorId);
          assert.isNotNull(snap?.doneAt);
        } finally {
          unsubscribe();
        }
      }),
    ),
);

it.effect(
  "auto-steers working workers on direct coordinator/manager/user mentions after debounce with [swarm steer] and skips captureDirtyBaseline",
  () => {
    const gitCalls: Array<ReadonlyArray<string>> = [];
    return withSwarmHarness(
      ({ swarm, coordinatorId, workerId, sent, steered, setStatus, awaitSteers }) =>
        Effect.gen(function* () {
          // Add a delegated manager and an owns-scoped worker (so captureDirtyBaseline would run on ring()).
          yield* swarm.add(coordinatorId, {
            workers: [
              { name: "lead", brief: "manage group", manager: true },
              { name: "impl-1", brief: "own parser", owns: ["src/parser.ts"] },
              { name: "impl-2", brief: "own lexer", owns: ["src/lexer.ts"] },
            ],
          });
          const snap = yield* swarm.snapshot(coordinatorId);
          const leadId = snap!.members.find((m) => m.name === "lead")!.threadId;
          const impl1Id = snap!.members.find((m) => m.name === "impl-1")!.threadId;
          const impl2Id = snap!.members.find((m) => m.name === "impl-2")!.threadId;
          setStatus(workerId, "running");
          setStatus(impl1Id, "running");
          setStatus(impl2Id, "running");
          gitCalls.length = 0;

          // 1. Direct coordinator mention -> debounced 1500ms steer
          yield* swarm.post(coordinatorId, { text: "@worker switch to strategy B" });
          assert.lengthOf(steered, 0);
          assert.lengthOf(sent, 0);
          yield* TestClock.adjust("1400 millis");
          assert.lengthOf(steered, 0);
          yield* TestClock.adjust("200 millis");
          yield* awaitSteers(1);
          assert.lengthOf(steered, 1);
          assert.strictEqual(steered[0]!.threadId, workerId);
          assert.include(steered[0]!.text, "[swarm steer]");
          assert.include(steered[0]!.text, "switch to strategy B");
          assert.lengthOf(sent, 0);

          // 2. Delegated manager @<group> mention -> steers impl-1 and impl-2 without captureDirtyBaseline
          yield* swarm.post(leadId, { text: "@impl use strict schema validation" });
          yield* TestClock.adjust("1600 millis");
          yield* awaitSteers(2);
          const implSteers = steered.filter(
            (entry) => entry.threadId === impl1Id || entry.threadId === impl2Id,
          );
          assert.lengthOf(implSteers, 2);
          for (const entry of implSteers) {
            assert.include(entry.text, "[swarm steer]");
            assert.include(entry.text, "use strict schema validation");
          }
          // captureDirtyBaseline must NOT be invoked for mid-turn steers.
          assert.strictEqual(
            gitCalls.some((args) => args.includes("--porcelain")),
            false,
            "mid-turn steer must never call captureDirtyBaseline",
          );

          // 3. Direct user mention -> steers working worker
          yield* swarm.userPost(coordinatorId, { text: "@worker prioritize test coverage" });
          yield* TestClock.adjust("1600 millis");
          yield* awaitSteers(1);
          assert.lengthOf(steered, 4);
          assert.strictEqual(steered[3]!.threadId, workerId);
          assert.include(steered[3]!.text, "prioritize test coverage");
        }),
      {
        enableActiveSteering: true,
        tuning: {
          wakeCoalesceMs: 0,
          batchWarmupStaggerMs: 0,
          workerSteerDebounceMs: 1_500,
          workerSteerMaxMs: 4_000,
          gitRunner: (_cwd, args) =>
            Effect.sync(() => {
              gitCalls.push(args);
              return { stdout: "", stderr: "", exitCode: 0 };
            }),
        },
      },
    );
  },
);

it.effect(
  "does NOT auto-steer on @all, @#channel, or routine peer chatter, but DOES steer on urgent peer @<worker> tag",
  () =>
    withSwarmHarness(
      ({ swarm, coordinatorId, workerId, sent, steered, setStatus, emitRunStatus }) =>
        Effect.gen(function* () {
          yield* swarm.add(coordinatorId, { name: "peer", brief: "peer worker" });
          yield* swarm.channel(coordinatorId, { op: "create", channel: "backend", topic: "api" });
          yield* swarm.channel(coordinatorId, { op: "join", channel: "backend", name: "worker" });
          yield* swarm.channel(coordinatorId, { op: "join", channel: "backend", name: "peer" });
          const snap = yield* swarm.snapshot(coordinatorId);
          const peerId = snap!.members.find((m) => m.name === "peer")!.threadId;

          setStatus(workerId, "running");
          setStatus(peerId, "running");

          // Broadcast @all from coordinator -> MUST NOT steer
          yield* swarm.post(coordinatorId, { text: "@all general status FYI" });
          // Broadcast @#backend from coordinator -> MUST NOT steer
          yield* swarm.post(coordinatorId, {
            text: "@#backend channel broadcast",
            channel: "backend",
          });
          // Routine peer mention -> MUST NOT steer
          yield* swarm.post(peerId, { text: "@worker fyi I finished reading the docs" });
          // Peer mention with urgent tag inside inline code span -> MUST NOT steer
          yield* swarm.post(peerId, { text: "@worker check `[stop]` handling in parser" });

          yield* TestClock.adjust("5 seconds");
          assert.lengthOf(steered, 0);
          assert.lengthOf(sent, 0);

          // Urgent peer direct @worker mention -> MUST steer!
          yield* swarm.post(peerId, { text: "@worker [blocked] schema mismatch in shared types" });
          yield* TestClock.adjust("1600 millis");
          assert.lengthOf(steered, 1);
          assert.strictEqual(steered[0]!.threadId, workerId);
          assert.include(steered[0]!.text, "[swarm steer]");
          assert.include(steered[0]!.text, "[blocked] schema mismatch");

          // When worker finishes, already-delivered posts are NOT double-delivered via ring().
          setStatus(workerId, "completed");
          yield* emitRunStatus(workerId, "completed");
          yield* Effect.yieldNow;
          yield* Effect.yieldNow;
          assert.lengthOf(sent, 0);
        }),
      {
        enableActiveSteering: true,
        tuning: {
          wakeCoalesceMs: 0,
          batchWarmupStaggerMs: 0,
          workerSteerDebounceMs: 1_500,
          workerSteerMaxMs: 4_000,
        },
      },
    ),
);

it.effect(
  "NEVER auto-steers the coordinator even while running (preserving batch_done and wake coalescing)",
  () =>
    withSwarmHarness(
      ({ swarm, coordinatorId, workerId, sent, steered, setStatus, emitRunStatus, nextWake }) =>
        Effect.gen(function* () {
          setStatus(coordinatorId, "running");
          yield* swarm.post(workerId, { text: "@coordinator [blocked] need decision now" });
          yield* swarm.userPost(coordinatorId, { text: "@coordinator [urgent] check this" });
          yield* TestClock.adjust("5 seconds");
          assert.lengthOf(steered, 0);
          assert.lengthOf(sent, 0);

          // Once coordinator finishes its turn, turn-end ring() delivers normally.
          const wake = nextWake();
          setStatus(coordinatorId, "completed");
          yield* emitRunStatus(coordinatorId, "completed");
          yield* wake;
          assert.lengthOf(sent, 1);
          assert.strictEqual(sent[0]!.threadId, coordinatorId);
          assert.include(sent[0]!.text, "[swarm]");
          assert.notInclude(sent[0]!.text, "[swarm steer]");
        }),
      {
        enableActiveSteering: true,
        tuning: {
          wakeCoalesceMs: 0,
          batchWarmupStaggerMs: 0,
          workerSteerDebounceMs: 1_500,
          workerSteerMaxMs: 4_000,
        },
      },
    ),
);

it.effect(
  "safely skips mid-turn steering for parked (swarm_wait), paused, antigravity-orchestrator, and unsupported capability sessions, falling back to turn-end ring()",
  () => {
    let capabilityRejectReason: ThreadManagementService.ThreadManagementTrySteerActiveTurnReason | null =
      null;
    return withSwarmHarness(
      ({
        swarm,
        coordinatorId,
        workerId,
        sent,
        steered,
        setStatus,
        setModelSelection,
        emitRunStatus,
        nextWake,
      }) =>
        Effect.gen(function* () {
          yield* swarm.add(coordinatorId, {
            workers: [
              { name: "paused-w", brief: "paused" },
              { name: "orch-w", brief: "orchestrator model" },
              { name: "cap-w", brief: "unsupported capabilities" },
            ],
          });
          const snap = yield* swarm.snapshot(coordinatorId);
          const pausedId = snap!.members.find((m) => m.name === "paused-w")!.threadId;
          const orchId = snap!.members.find((m) => m.name === "orch-w")!.threadId;
          const capId = snap!.members.find((m) => m.name === "cap-w")!.threadId;

          // 1. Parked (swarm_wait) worker: NOT steered.
          setStatus(workerId, "running");
          const waitFiber = yield* swarm
            .wait(workerId, { timeoutSeconds: 30, mentionsOnly: true })
            .pipe(Effect.forkChild);
          yield* Effect.yieldNow;
          yield* swarm.post(coordinatorId, { text: "@worker update while parked" });
          const waited = yield* Fiber.join(waitFiber);
          assert.include(waited.posts, "update while parked");
          yield* TestClock.adjust("2 seconds");
          assert.lengthOf(steered, 0);

          // 2. Paused worker: NOT steered.
          yield* swarm.pause(coordinatorId, { name: "paused-w", reason: "hold" });
          setStatus(pausedId, "running");
          yield* swarm.post(coordinatorId, { text: "@paused-w mention while paused" });
          yield* TestClock.adjust("2 seconds");
          assert.lengthOf(steered, 0);

          // 3. antigravity-orchestrator worker: NOT steered, falls back to turn-end ring().
          setModelSelection(orchId, {
            instanceId: ProviderInstanceId.make("antigravity"),
            model: ANTIGRAVITY_ORCHESTRATOR_MODEL,
          });
          setStatus(orchId, "running");
          yield* swarm.post(coordinatorId, { text: "@orch-w adjust plan" });
          yield* TestClock.adjust("2 seconds");
          assert.lengthOf(steered, 0);
          const orchWake = nextWake();
          setStatus(orchId, "completed");
          yield* emitRunStatus(orchId, "completed");
          yield* orchWake;
          assert.strictEqual(
            sent.some((entry) => entry.threadId === orchId && entry.text.includes("adjust plan")),
            true,
          );

          // 4. Unsupported capabilities (Cursor activeSteeringInterruptsTools: true / agy < 1.5.0):
          // rolls back steer cursor delta and falls back cleanly to turn-end ring().
          capabilityRejectReason = "unsupported_capabilities";
          setStatus(capId, "running");
          yield* swarm.post(coordinatorId, { text: "@cap-w fallback after unsupported steer" });
          yield* TestClock.adjust("2 seconds");
          assert.lengthOf(steered, 0);
          const capWake = nextWake();
          setStatus(capId, "completed");
          yield* emitRunStatus(capId, "completed");
          yield* capWake;
          assert.strictEqual(
            sent.some(
              (entry) =>
                entry.threadId === capId && entry.text.includes("fallback after unsupported steer"),
            ),
            true,
          );
        }),
      {
        onTrySteerActiveTurn: (_input, shell) => {
          if (capabilityRejectReason !== null) {
            return Effect.succeed({ steered: false, reason: capabilityRejectReason } as const);
          }
          if (shell === undefined || shell.status !== "running" || shell.activeRunId === null) {
            return Effect.succeed({ steered: false, reason: "no_steerable_run" } as const);
          }
          return Effect.succeed({
            steered: true,
            runId: shell.activeRunId,
            dispatch: { sequence: 1, storedEvents: [] },
          } as const);
        },
        tuning: {
          wakeCoalesceMs: 0,
          batchWarmupStaggerMs: 0,
          workerSteerDebounceMs: 1_500,
          workerSteerMaxMs: 4_000,
        },
      },
    );
  },
);

it.effect(
  "coalesces a rapid burst of 4 posts into 1 steer and enforces per-run auto-steer cap of 3",
  () =>
    withSwarmHarness(
      ({ swarm, coordinatorId, workerId, sent, steered, setStatus, emitRunStatus, nextWake }) =>
        Effect.gen(function* () {
          setStatus(workerId, "running");

          // Burst of 4 rapid posts -> coalesced into 1 steer after 1500ms debounce
          yield* swarm.post(coordinatorId, { text: "@worker burst 1" });
          yield* TestClock.adjust("200 millis");
          yield* swarm.post(coordinatorId, { text: "@worker burst 2" });
          yield* TestClock.adjust("200 millis");
          yield* swarm.post(coordinatorId, { text: "@worker burst 3" });
          yield* TestClock.adjust("200 millis");
          yield* swarm.post(coordinatorId, { text: "@worker burst 4" });
          yield* TestClock.adjust("1600 millis");

          assert.lengthOf(steered, 1);
          assert.include(steered[0]!.text, "burst 1");
          assert.include(steered[0]!.text, "burst 4");

          // Steers #2 and #3 succeed (reaching cap of 3 for this run)
          yield* swarm.post(coordinatorId, { text: "@worker steer 2" });
          yield* TestClock.adjust("1600 millis");
          assert.lengthOf(steered, 2);

          yield* swarm.post(coordinatorId, { text: "@worker steer 3" });
          yield* TestClock.adjust("1600 millis");
          assert.lengthOf(steered, 3);

          // 4th steer in the SAME run is blocked by MAX_AUTO_STEERS_PER_RUN = 3
          yield* swarm.post(coordinatorId, { text: "@worker steer 4 over cap" });
          yield* TestClock.adjust("2 seconds");
          assert.lengthOf(steered, 3);
          assert.lengthOf(sent, 0);

          // When the run finishes, turn-end ring() delivers the 4th post cleanly (no loss)
          const wake = nextWake();
          setStatus(workerId, "completed");
          yield* emitRunStatus(workerId, "completed");
          yield* wake;
          assert.lengthOf(sent, 1);
          assert.strictEqual(sent[0]!.threadId, workerId);
          assert.include(sent[0]!.text, "steer 4 over cap");
        }),
      {
        enableActiveSteering: true,
        tuning: {
          wakeCoalesceMs: 0,
          batchWarmupStaggerMs: 0,
          workerSteerDebounceMs: 1_500,
          workerSteerMaxMs: 4_000,
        },
      },
    ),
);

it.effect(
  "cancels pending steer debounce when run ends early and delivers via turn-end ring() with zero double-delivery",
  () =>
    withSwarmHarness(
      ({ swarm, coordinatorId, workerId, sent, steered, setStatus, emitRunStatus, nextWake }) =>
        Effect.gen(function* () {
          setStatus(workerId, "running");
          yield* swarm.post(coordinatorId, { text: "@worker race before debounce" });
          yield* TestClock.adjust("500 millis");
          assert.lengthOf(steered, 0);

          // Run completes BEFORE the 1500ms debounce expires
          const wake = nextWake();
          setStatus(workerId, "completed");
          yield* emitRunStatus(workerId, "completed");
          yield* wake;

          // Turn-end ring() delivers once; advancing clock past debounce MUST NOT steer or double-deliver
          assert.lengthOf(sent, 1);
          assert.include(sent[0]!.text, "race before debounce");
          yield* TestClock.adjust("5 seconds");
          assert.lengthOf(steered, 0);
          assert.lengthOf(sent, 1);
        }),
      {
        enableActiveSteering: true,
        tuning: {
          wakeCoalesceMs: 0,
          batchWarmupStaggerMs: 0,
          workerSteerDebounceMs: 1_500,
          workerSteerMaxMs: 4_000,
        },
      },
    ),
);

it.effect(
  "preserves original pendingWakeRollback floor across mid-turn steers when run ends in STOPPED_STATUSES",
  () =>
    withSwarmHarness(
      ({ swarm, coordinatorId, workerId, sent, steered, setStatus, emitRunStatus, nextWake }) =>
        Effect.gen(function* () {
          // Make worker idle first so an initial wake creates pendingWakeRollback with floor before post #2
          setStatus(workerId, "completed");
          const beforeWake = yield* swarm.snapshot(coordinatorId);
          const initialReadSeq = beforeWake!.members.find((m) => m.name === "worker")!.lastReadSeq;

          // Post initial wake -> ring() delivers it and records pendingWakeRollback with lastReadSeq = initialReadSeq
          yield* swarm.post(coordinatorId, { text: "@worker task A" });
          assert.lengthOf(sent, 1);
          const afterWake = yield* swarm.snapshot(coordinatorId);
          const wakeReadSeq = afterWake!.members.find((m) => m.name === "worker")!.lastReadSeq;
          assert.isAbove(wakeReadSeq, initialReadSeq);

          // Worker is now running that turn; mid-turn steer arrives and advances lastReadSeq further
          setStatus(workerId, "running");
          yield* swarm.post(coordinatorId, { text: "@worker mid-turn correction B" });
          yield* TestClock.adjust("1600 millis");
          assert.lengthOf(steered, 1);
          const afterSteer = yield* swarm.snapshot(coordinatorId);
          const steerReadSeq = afterSteer!.members.find((m) => m.name === "worker")!.lastReadSeq;
          assert.isAbove(steerReadSeq, wakeReadSeq);

          // Run fails (STOPPED_STATUSES) -> rolls back to ORIGINAL pre-turn floor (initialReadSeq), NOT wakeReadSeq!
          // Coordinator receives the [error] alert inside the same withSwarmLock after rollback completes.
          const failAlertWake = nextWake();
          setStatus(workerId, "failed");
          yield* emitRunStatus(workerId, "failed");
          yield* failAlertWake;
          const afterFailure = yield* swarm.snapshot(coordinatorId);
          const restoredReadSeq = afterFailure!.members.find(
            (m) => m.name === "worker",
          )!.lastReadSeq;
          assert.strictEqual(
            restoredReadSeq,
            initialReadSeq,
            "STOPPED_STATUSES must restore the original pre-turn pendingWakeRollback floor",
          );
        }),
      {
        enableActiveSteering: true,
        tuning: {
          wakeCoalesceMs: 0,
          batchWarmupStaggerMs: 0,
          workerSteerDebounceMs: 1_500,
          workerSteerMaxMs: 4_000,
        },
      },
    ),
);

it.effect(
  "redirect() tries non-destructive steer first when hard !== true, and falls back to thread.stop + queue when hard: true or unsupported",
  () => {
    let allowSteer = true;
    return withSwarmHarness(
      ({ swarm, coordinatorId, workerId, sent, steered, dispatched, setStatus }) =>
        Effect.gen(function* () {
          setStatus(workerId, "running");

          // 1. Default soft redirect -> non-destructive steer, NO thread.stop, NO queued sendToThread
          const softRes = yield* swarm.redirect(coordinatorId, {
            name: "worker",
            instruction: "switch to module X",
          });
          assert.strictEqual(softRes, "Redirected @worker.");
          assert.lengthOf(steered, 1);
          assert.include(steered[0]!.text, "[swarm steer]");
          assert.include(steered[0]!.text, "switch to module X");
          assert.strictEqual(
            dispatched.some((cmd) => cmd.type === "thread.stop" && cmd.threadId === workerId),
            false,
            "soft redirect must not stop a safely steerable turn",
          );
          assert.lengthOf(sent, 0);

          // 2. Explicit hard: true -> stops thread and queues corrective turn
          const hardRes = yield* swarm.redirect(coordinatorId, {
            name: "worker",
            instruction: "abort and restart on Y",
            hard: true,
          });
          assert.strictEqual(hardRes, "Redirected @worker.");
          assert.lengthOf(steered, 1);
          assert.strictEqual(
            dispatched.filter((cmd) => cmd.type === "thread.stop" && cmd.threadId === workerId)
              .length,
            1,
          );
          assert.lengthOf(sent, 1);
          assert.include(sent[0]!.text, "abort and restart on Y");

          // 3. Soft redirect when provider lacks safe steering -> falls back to thread.stop + queue
          allowSteer = false;
          setStatus(workerId, "running");
          const fallbackRes = yield* swarm.redirect(coordinatorId, {
            name: "worker",
            instruction: "fallback to Z",
          });
          assert.strictEqual(fallbackRes, "Redirected @worker.");
          assert.lengthOf(steered, 1);
          assert.strictEqual(
            dispatched.filter((cmd) => cmd.type === "thread.stop" && cmd.threadId === workerId)
              .length,
            2,
          );
          assert.lengthOf(sent, 2);
          assert.include(sent[1]!.text, "fallback to Z");
        }),
      {
        onTrySteerActiveTurn: (_input, shell) => {
          if (!allowSteer) {
            return Effect.succeed({
              steered: false,
              reason: "unsupported_capabilities",
            } as const);
          }
          if (shell === undefined || shell.status !== "running" || shell.activeRunId === null) {
            return Effect.succeed({ steered: false, reason: "no_steerable_run" } as const);
          }
          return Effect.succeed({
            steered: true,
            runId: shell.activeRunId,
            dispatch: { sequence: 1, storedEvents: [] },
          } as const);
        },
        tuning: {
          wakeCoalesceMs: 0,
          batchWarmupStaggerMs: 0,
          workerSteerDebounceMs: 1_500,
          workerSteerMaxMs: 4_000,
        },
      },
    );
  },
);

it.effect(
  "auditPostTurnWorkspace skips false-positive sibling-dirty [ownership drift] on shared inherit cwd, while enforcing drift when no live sibling writer shares cwd",
  () => {
    let statusOutput = "";
    return withSwarmHarness(
      ({ swarm, coordinatorId, setStatus, emitRunStatus, awaitDomainSubscription, nextWake }) =>
        Effect.gen(function* () {
          yield* awaitDomainSubscription();
          // Default harness already has a live non-readOnly inherit sibling (`worker`).
          // Add an inherit worker with owns[] sharing the exact same `/repo` cwd.
          yield* swarm.add(coordinatorId, {
            name: "scoped",
            brief: "own src/a.ts",
            owns: ["src/a.ts"],
          });
          const snap1 = yield* swarm.snapshot(coordinatorId);
          const scopedId = snap1!.members.find((m) => m.name === "scoped")!.threadId;

          // Capture baseline via an idle wake, then simulate sibling writing outside owns[].
          setStatus(scopedId, "completed");
          statusOutput = "";
          yield* swarm.post(coordinatorId, { text: "@scoped start task" });
          // Queue a follow-up mention while running so turn-end ring() acts as a deterministic fence after auditPostTurnWorkspace.
          setStatus(scopedId, "running");
          yield* swarm.post(coordinatorId, { text: "@scoped fence 1" });
          statusOutput = " M src/sibling-file.ts\n";
          const sharedDone = nextWake();
          setStatus(scopedId, "completed");
          yield* emitRunStatus(scopedId, "completed", "run:scoped-shared");
          yield* sharedDone;

          const snapShared = yield* swarm.snapshot(coordinatorId);
          assert.lengthOf(
            (snapShared?.posts ?? []).filter((p) => p.text.includes("[ownership drift]")),
            0,
            "shared inherit cwd with another live writer must skip false-positive [ownership drift]",
          );

          // Kill the sibling writer and add a readOnly observer on inherit + a separate worktree writer.
          yield* swarm.kill(coordinatorId, "worker");
          yield* swarm.add(coordinatorId, {
            workers: [
              { name: "auditor", brief: "read only", readOnly: true },
              { name: "isolated", brief: "separate worktree", workspace: "worktree" },
            ],
          });

          // Now `scoped` is the ONLY live writer on `/repo` -> drift MUST be reported.
          setStatus(scopedId, "completed");
          statusOutput = "";
          yield* swarm.post(coordinatorId, { text: "@scoped solo check" });
          setStatus(scopedId, "running");
          yield* swarm.post(coordinatorId, { text: "@scoped fence 2" });
          statusOutput = " M src/unauthorized.ts\n";
          const soloDone = nextWake();
          setStatus(scopedId, "completed");
          yield* emitRunStatus(scopedId, "completed", "run:scoped-solo");
          yield* soloDone;

          const snapSolo = yield* swarm.snapshot(coordinatorId);
          const driftPosts = (snapSolo?.posts ?? []).filter((p) =>
            p.text.includes("[ownership drift]"),
          );
          assert.lengthOf(driftPosts, 1);
          assert.include(driftPosts[0]!.text, "@scoped");
          assert.include(driftPosts[0]!.text, "src/unauthorized.ts");
        }),
      {
        tuning: {
          wakeCoalesceMs: 0,
          batchWarmupStaggerMs: 0,
          activityThrottleMs: 0,
          gitRunner: (_cwd, args) =>
            Effect.sync(() => {
              if (args[0] === "status") {
                return { stdout: statusOutput, stderr: "", exitCode: 0 };
              }
              if (args[0] === "rev-parse") {
                return { stdout: "abc1234567890\n", stderr: "", exitCode: 0 };
              }
              return { stdout: "", stderr: "", exitCode: 0 };
            }),
        },
      },
    );
  },
);
