import {
  type OrchestrationV2DomainEvent,
  type OrchestrationV2ExecutionNode,
  type OrchestrationV2ProviderSession,
  type OrchestrationV2RunStatus,
  type OrchestrationV2RuntimeRequest,
  type OrchestrationV2TurnItem,
  type ProviderApprovalDecision,
  type ProviderApprovalOption,
  type ProviderApprovalPushHooks,
  type RuntimeRequestId,
} from "@t3tools/contracts";
import * as IdAllocator from "@t3tools/provider-core/server/IdAllocator";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Stream from "effect/Stream";

import type * as McpInvocationContext from "../mcp/McpInvocationContext.ts";
import * as EventSink from "../orchestration-v2/EventSink.ts";
import * as ProjectionStore from "../orchestration-v2/ProjectionStore.ts";

const DEFAULT_APPROVAL_TIMEOUT = Duration.minutes(15);

const THREAD_APPROVAL_OPTIONS: ReadonlyArray<ProviderApprovalOption> = [
  { decision: "decline", label: "Decline" },
  { decision: "accept", label: "Approve" },
];

const TERMINAL_RUN_STATUSES = new Set<OrchestrationV2RunStatus>([
  "completed",
  "interrupted",
  "failed",
  "cancelled",
  "rolled_back",
]);

const isLiveSession = (session: OrchestrationV2ProviderSession) =>
  session.status !== "stopped" && session.status !== "error";

const pickBoundLiveSession = (
  sessions: ReadonlyArray<OrchestrationV2ProviderSession>,
  preferredSessionId: OrchestrationV2ProviderSession["id"] | null,
  preferredInstanceId: McpInvocationContext.McpThreadCaller["providerInstanceId"],
): OrchestrationV2ProviderSession | undefined => {
  if (preferredSessionId !== null) {
    const exact = sessions.find(
      (session) => session.id === preferredSessionId && isLiveSession(session),
    );
    if (exact !== undefined) return exact;
  }
  for (let index = sessions.length - 1; index >= 0; index -= 1) {
    const session = sessions[index];
    if (
      session !== undefined &&
      session.providerInstanceId === preferredInstanceId &&
      isLiveSession(session)
    ) {
      return session;
    }
  }
  for (let index = sessions.length - 1; index >= 0; index -= 1) {
    const session = sessions[index];
    if (session !== undefined && isLiveSession(session)) {
      return session;
    }
  }
  return undefined;
};

/**
 * Server-managed approval cards for T3 MCP tools called by providers whose adapters do not
 * surface MCP `elicitation/create` consent forms natively (e.g. Antigravity and other ACP
 * providers). Emits the same `mcp-elicitation` approval card into the thread timeline and Bot
 * Inbox and resolves it when `RuntimeRequestService.respond` delivers the user's decision.
 */
export class McpThreadApprovals extends Context.Service<
  McpThreadApprovals,
  {
    readonly canAsk: (thread: McpInvocationContext.McpThreadCaller) => Effect.Effect<boolean>;
    readonly askApproval: (input: {
      readonly thread: McpInvocationContext.McpThreadCaller;
      readonly message: string;
      readonly pushHooks?: ProviderApprovalPushHooks | undefined;
    }) => Effect.Effect<"accepted" | "declined" | "unavailable">;
    readonly respond: (input: {
      readonly requestId: RuntimeRequestId;
      readonly decision?: ProviderApprovalDecision | undefined;
    }) => Effect.Effect<boolean>;
  }
>()("t3/agy/McpThreadApprovals") {}

interface McpThreadApprovalsOptions {
  readonly approvalTimeout?: Duration.Input;
}

interface PendingApprovalEntry {
  readonly deferred: Deferred.Deferred<ProviderApprovalDecision>;
  readonly cancel: Effect.Effect<void>;
}

const make = Effect.fnUntraced(function* (options: McpThreadApprovalsOptions = {}) {
  const eventSink = yield* EventSink.EventSinkV2;
  const idAllocator = yield* IdAllocator.IdAllocatorV2;
  const projections = yield* ProjectionStore.ProjectionStoreV2;
  const approvalTimeout = options.approvalTimeout ?? DEFAULT_APPROVAL_TIMEOUT;
  const pending = new Map<RuntimeRequestId, PendingApprovalEntry>();

  yield* Effect.addFinalizer(() =>
    Effect.forEach(
      Array.from(pending.values()),
      (entry) => entry.cancel.pipe(Effect.andThen(Deferred.succeed(entry.deferred, "cancel"))),
      { concurrency: "unbounded", discard: true },
    ).pipe(
      Effect.ensuring(
        Effect.sync(() => {
          pending.clear();
        }),
      ),
    ),
  );

  const resolveActiveContext = Effect.fnUntraced(function* (
    thread: McpInvocationContext.McpThreadCaller,
  ) {
    const turnContext = yield* projections
      .getRunningTurnContext(thread.threadId)
      .pipe(Effect.orElseSucceed(() => undefined));
    if (turnContext?.run === undefined || turnContext.providerThread === undefined) {
      return undefined;
    }
    const providerContext = yield* projections
      .getThreadProviderContext(thread.threadId, thread.providerInstanceId)
      .pipe(Effect.orElseSucceed(() => undefined));
    if (providerContext === undefined) {
      return undefined;
    }
    // `McpThreadCaller.providerSessionId` is an MCP credential id; Orchestrator requires a bound
    // projection provider session id when dispatching `runtime-request.respond`.
    const providerSession = pickBoundLiveSession(
      providerContext.providerSessions,
      turnContext.providerThread.providerSessionId,
      thread.providerInstanceId,
    );
    if (providerSession === undefined) {
      return undefined;
    }
    return {
      run: turnContext.run,
      providerThread: turnContext.providerThread,
      providerTurn: turnContext.providerTurn,
      providerSession,
    };
  });

  const canAsk = Effect.fn("McpThreadApprovals.canAsk")(function* (
    thread: McpInvocationContext.McpThreadCaller,
  ) {
    return (yield* resolveActiveContext(thread)) !== undefined;
  });

  const askApproval = Effect.fn("McpThreadApprovals.askApproval")(function* (input: {
    readonly thread: McpInvocationContext.McpThreadCaller;
    readonly message: string;
    readonly pushHooks?: ProviderApprovalPushHooks | undefined;
  }) {
    // Capture the sequence watermark before reading active turn state so terminal
    // run transitions during setup are never missed by the stream watcher.
    const afterSequence = yield* eventSink
      .latestSequence({ threadId: input.thread.threadId })
      .pipe(Effect.orElseSucceed(() => 0));
    const active = yield* resolveActiveContext(input.thread);
    if (active === undefined) return "unavailable" as const;

    const { run, providerThread, providerTurn, providerSession } = active;
    const allocated = yield* Effect.all({
      requestId: idAllocator.allocate.runtimeRequest({
        driver: providerSession.driver,
        ...(providerTurn === undefined ? {} : { providerTurnId: providerTurn.id }),
      }),
      nodeEventId: idAllocator.allocate.event({ threadId: input.thread.threadId }),
      itemEventId: idAllocator.allocate.event({ threadId: input.thread.threadId }),
      requestEventId: idAllocator.allocate.event({ threadId: input.thread.threadId }),
      ordinal: projections.getNextTurnItemOrdinal(input.thread.threadId),
      createdAt: DateTime.now,
    }).pipe(Effect.orElseSucceed(() => undefined));
    if (allocated === undefined) return "unavailable" as const;

    const { requestId, nodeEventId, itemEventId, requestEventId, ordinal, createdAt } = allocated;
    const nodeId = idAllocator.derive.approvalNode({ requestId });
    const turnItemId = idAllocator.derive.approvalTurnItem({ requestId });
    const nativeRef = {
      driver: providerSession.driver,
      nativeId: String(requestId),
      strength: "strong" as const,
    };
    const providerTurnId = providerTurn?.id ?? null;

    const parentNodeId = run.rootNodeId ?? providerTurn?.nodeId ?? null;
    const rootNodeId = run.rootNodeId ?? providerTurn?.nodeId ?? nodeId;

    const node: OrchestrationV2ExecutionNode = {
      id: nodeId,
      threadId: input.thread.threadId,
      runId: run.id,
      parentNodeId,
      rootNodeId,
      kind: "approval_request",
      status: "waiting",
      countsForRun: false,
      providerThreadId: providerThread.id,
      providerTurnId,
      nativeItemRef: nativeRef,
      runtimeRequestId: requestId,
      checkpointScopeId: null,
      startedAt: createdAt,
      completedAt: null,
    };
    const turnItem: OrchestrationV2TurnItem = {
      id: turnItemId,
      threadId: input.thread.threadId,
      runId: run.id,
      nodeId,
      providerThreadId: providerThread.id,
      providerTurnId,
      nativeItemRef: nativeRef,
      parentItemId: null,
      ordinal,
      status: "waiting",
      title: null,
      startedAt: createdAt,
      completedAt: null,
      updatedAt: createdAt,
      type: "approval_request",
      requestId,
      requestKind: "mcp-elicitation",
      prompt: input.message,
      ...(input.pushHooks === undefined ? {} : { pushHooks: input.pushHooks }),
      options: [...THREAD_APPROVAL_OPTIONS],
    };
    const request: OrchestrationV2RuntimeRequest = {
      id: requestId,
      nodeId,
      providerTurnId,
      nativeRequestRef: nativeRef,
      kind: "mcp-elicitation",
      status: "pending",
      responseCapability: {
        type: "live",
        providerSessionId: providerSession.id,
      },
      createdAt,
      resolvedAt: null,
    };

    const eventBase = {
      threadId: input.thread.threadId,
      runId: run.id,
      nodeId,
      driver: providerSession.driver,
      providerInstanceId: providerSession.providerInstanceId,
      occurredAt: createdAt,
    };
    // Emit node and turnItem before runtimeRequest so subscribers like BotEventRouter always see
    // the card prompt/options in ProjectionStore when handling `runtime-request.updated`.
    const openEvents: ReadonlyArray<OrchestrationV2DomainEvent> = [
      { ...eventBase, id: nodeEventId, type: "node.updated", payload: node },
      { ...eventBase, id: itemEventId, type: "turn-item.updated", payload: turnItem },
      { ...eventBase, id: requestEventId, type: "runtime-request.updated", payload: request },
    ];

    const deferred = yield* Deferred.make<ProviderApprovalDecision>();

    const cancelOrphanedRequest = Effect.gen(function* () {
      if (!pending.delete(requestId)) return;
      const current = yield* projections.getRuntimeRequest(input.thread.threadId, requestId);
      if (current === undefined || current.status !== "pending") return;
      const cancelledAt = yield* DateTime.now;
      const [cancelNodeEventId, cancelItemEventId, cancelRequestEventId] = yield* Effect.all([
        idAllocator.allocate.event({ threadId: input.thread.threadId }),
        idAllocator.allocate.event({ threadId: input.thread.threadId }),
        idAllocator.allocate.event({ threadId: input.thread.threadId }),
      ]);
      const cancelBase = {
        threadId: input.thread.threadId,
        runId: run.id,
        nodeId,
        driver: providerSession.driver,
        providerInstanceId: providerSession.providerInstanceId,
        occurredAt: cancelledAt,
      };
      yield* eventSink.write({
        events: [
          {
            ...cancelBase,
            id: cancelNodeEventId,
            type: "node.updated",
            payload: { ...node, status: "cancelled", completedAt: cancelledAt },
          },
          {
            ...cancelBase,
            id: cancelItemEventId,
            type: "turn-item.updated",
            payload: {
              ...turnItem,
              status: "cancelled",
              completedAt: cancelledAt,
              updatedAt: cancelledAt,
            },
          },
          {
            ...cancelBase,
            id: cancelRequestEventId,
            type: "runtime-request.updated",
            payload: {
              ...current,
              status: "cancelled",
              resolvedAt: cancelledAt,
              responseCapability: {
                type: "not_resumable",
                reason: "The MCP approval request was cancelled before it was answered.",
              },
            },
          },
        ],
      });
    }).pipe(Effect.ignore);

    pending.set(requestId, { deferred, cancel: cancelOrphanedRequest });

    const decision = yield* Effect.uninterruptibleMask((restore) =>
      Effect.gen(function* () {
        const written = yield* eventSink.write({ events: openEvents }).pipe(
          Effect.as(true),
          Effect.orElseSucceed(() => false),
        );
        if (!written) {
          pending.delete(requestId);
          return undefined;
        }

        const stillRunning = yield* projections
          .getRunningTurnContext(input.thread.threadId)
          .pipe(Effect.orElseSucceed(() => undefined));
        if (stillRunning?.run?.id !== run.id) {
          yield* cancelOrphanedRequest;
          return "cancel" as const;
        }

        const watcher = yield* eventSink
          .stream({
            threadId: input.thread.threadId,
            afterSequence,
          })
          .pipe(
            Stream.filter(
              (stored) =>
                (stored.event.type === "runtime-request.updated" &&
                  stored.event.payload.id === requestId &&
                  (stored.event.payload.status === "cancelled" ||
                    stored.event.payload.status === "expired")) ||
                (stored.event.type === "run.updated" &&
                  stored.event.payload.id === run.id &&
                  TERMINAL_RUN_STATUSES.has(stored.event.payload.status)),
            ),
            Stream.mapEffect((stored) =>
              Effect.gen(function* () {
                if (stored.event.type === "runtime-request.updated") {
                  yield* Deferred.succeed(deferred, "cancel");
                  return true;
                }
                const current = yield* projections
                  .getRuntimeRequest(input.thread.threadId, requestId)
                  .pipe(Effect.orElseSucceed(() => undefined));
                // Do not clobber a user answer already committed by Orchestrator while
                // RuntimeRequestService.respond is in flight.
                if (current?.status === "resolved") return false;
                if (current?.status === "pending") {
                  yield* cancelOrphanedRequest;
                }
                yield* Deferred.succeed(deferred, "cancel");
                return true;
              }),
            ),
            Stream.filter(Boolean),
            Stream.take(1),
            Stream.runDrain,
            Effect.ignore,
            Effect.forkChild,
          );

        return yield* restore(
          Deferred.await(deferred).pipe(Effect.timeoutOption(approvalTimeout)),
        ).pipe(
          Effect.flatMap(
            Option.match({
              onNone: () => cancelOrphanedRequest.pipe(Effect.as("cancel" as const)),
              onSome: Effect.succeed,
            }),
          ),
          Effect.onInterrupt(() => cancelOrphanedRequest),
          Effect.ensuring(
            Effect.sync(() => {
              pending.delete(requestId);
            }).pipe(Effect.andThen(Fiber.interrupt(watcher))),
          ),
        );
      }),
    );

    if (decision === undefined) return "unavailable" as const;

    return decision === "accept" || decision === "acceptForSession"
      ? ("accepted" as const)
      : ("declined" as const);
  });

  const respond = Effect.fn("McpThreadApprovals.respond")(function* (input: {
    readonly requestId: RuntimeRequestId;
    readonly decision?: ProviderApprovalDecision | undefined;
  }) {
    const entry = pending.get(input.requestId);
    if (entry === undefined) return false;
    pending.delete(input.requestId);
    yield* Deferred.succeed(entry.deferred, input.decision ?? "decline");
    return true;
  });

  return McpThreadApprovals.of({
    canAsk,
    askApproval,
    respond,
  });
});

const layerWithOptions = (options: McpThreadApprovalsOptions = {}) =>
  Layer.effect(McpThreadApprovals, make(options));

export const layer = layerWithOptions();
