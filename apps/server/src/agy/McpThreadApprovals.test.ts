import { NodeHttpServer } from "@effect/platform-node";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it, vi } from "@effect/vitest";
import {
  type BotRecord,
  BotId,
  DEFAULT_SERVER_SETTINGS,
  EnvironmentId,
  MessageId,
  NodeId,
  NonNegativeInt,
  type OrchestrationV2DomainEvent,
  type OrchestrationV2ExecutionNode,
  type OrchestrationV2ProviderSession,
  type OrchestrationV2ProviderThread,
  type OrchestrationV2ProviderTurn,
  type OrchestrationV2Run,
  type OrchestrationV2RuntimeRequest,
  type OrchestrationV2StoredEvent,
  type OrchestrationV2TurnItem,
  ProjectId,
  ProviderDriverKind,
  ProviderInstanceId,
  ProviderSessionId,
  ProviderThreadId,
  ProviderTurnId,
  RunAttemptId,
  RunId,
  RuntimeRequestId,
  ThreadId,
} from "@t3tools/contracts";
import { AcpProviderCapabilitiesV2 } from "@t3tools/provider-acp/server/adapter";
import * as IdAllocator from "@t3tools/provider-core/server/IdAllocator";
import * as McpProviderSessions from "@t3tools/provider-core/server/McpProviderSessions";
import { McpSchema, McpServer } from "effect/ai";
import * as Cause from "effect/Cause";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as PubSub from "effect/PubSub";
import * as Ref from "effect/Ref";
import * as Stream from "effect/Stream";
import { HttpBody, HttpClient, HttpClientRequest, HttpRouter } from "effect/http";

import * as BotConnectedAppsService from "../bots/BotConnectedAppsService.ts";
import * as BotMemoryService from "../bots/BotMemoryService.ts";
import * as BotService from "../bots/BotService.ts";
import * as BotStore from "../bots/BotStore.ts";
import * as ConnectedAppMcpClient from "../bots/ConnectedAppMcpClient.ts";
import * as ServerConfig from "../config.ts";
import * as McpClientInput from "../mcp/McpClientInput.ts";
import * as McpHttpServer from "../mcp/McpHttpServer.ts";
import * as McpInvocationContext from "../mcp/McpInvocationContext.ts";
import * as McpSessionRegistry from "../mcp/McpSessionRegistry.ts";
import { liveThreadShell } from "../mcp/McpToolAccess.testkit.ts";
import * as BotsHandlers from "../mcp/toolkits/bots/handlers.ts";
import { BotsToolkit } from "../mcp/toolkits/bots/tools.ts";
import * as EventSink from "../orchestration-v2/EventSink.ts";
import * as ProjectionStore from "../orchestration-v2/ProjectionStore.ts";
import * as ProviderSessionManager from "../orchestration-v2/ProviderSessionManager.ts";
import * as RuntimeRequestService from "../orchestration-v2/RuntimeRequestService.ts";
import * as ThreadLaunchService from "../orchestration-v2/ThreadLaunchService.ts";
import * as ThreadManagementService from "../orchestration-v2/ThreadManagementService.ts";
import * as ManagedProjectFolders from "../project/ManagedProjectFolders.ts";
import * as ProjectService from "../project/ProjectService.ts";
import * as DocumentText from "../provider/DocumentText.ts";
import * as ProviderRegistry from "../provider/ProviderRegistry.ts";
import * as ScheduledTaskService from "../scheduledTasks/ScheduledTaskService.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as McpThreadApprovals from "./McpThreadApprovals.ts";

const EPOCH = DateTime.makeUnsafe("2026-12-01T00:00:00.000Z");
const AT = "2026-12-01T00:00:00.000Z";
const ENVIRONMENT_ID = EnvironmentId.make("environment:test");
const PROJECT_ID = ProjectId.make("project:test");
const THREAD_ID = ThreadId.make("thread:antigravity-launched");
const RUN_ID = RunId.make("run:test-1");
const ATTEMPT_ID = RunAttemptId.make("attempt:test-1");
const ROOT_NODE_ID = NodeId.make("node:root-1");
const MESSAGE_ID = MessageId.make("message:user-1");
const PROVIDER_THREAD_ID = ProviderThreadId.make("provider-thread:agy-1");
const PROVIDER_TURN_ID = ProviderTurnId.make("provider-turn:agy-1");
const BOUND_PROVIDER_SESSION_ID = ProviderSessionId.make("provider-session:bound-agy-1");
const MCP_CREDENTIAL_SESSION_ID = "mcp-credential-random-uuid";
const ANTIGRAVITY_DRIVER = ProviderDriverKind.make("antigravity");
const ANTIGRAVITY_INSTANCE_ID = ProviderInstanceId.make("antigravity");
const CLAUDE_INSTANCE_ID = ProviderInstanceId.make("claudeAgent");

const makeRun = (): OrchestrationV2Run => ({
  id: RUN_ID,
  threadId: THREAD_ID,
  ordinal: 1,
  providerInstanceId: ANTIGRAVITY_INSTANCE_ID,
  modelSelection: {
    instanceId: ANTIGRAVITY_INSTANCE_ID,
    model: "gemini-4-neon",
  },
  providerThreadId: PROVIDER_THREAD_ID,
  userMessageId: MESSAGE_ID,
  activeAttemptId: ATTEMPT_ID,
  rootNodeId: ROOT_NODE_ID,
  status: "running",
  requestedAt: EPOCH,
  startedAt: EPOCH,
  completedAt: null,
  checkpointId: null,
  contextHandoffId: null,
});

const makeProviderThread = (): OrchestrationV2ProviderThread => ({
  id: PROVIDER_THREAD_ID,
  driver: ANTIGRAVITY_DRIVER,
  providerInstanceId: ANTIGRAVITY_INSTANCE_ID,
  providerSessionId: BOUND_PROVIDER_SESSION_ID,
  appThreadId: THREAD_ID,
  ownerNodeId: null,
  nativeThreadRef: null,
  nativeConversationHeadRef: null,
  status: "active",
  firstRunOrdinal: 1,
  lastRunOrdinal: 1,
  handoffIds: [],
  forkedFrom: null,
  pendingBackgroundTasks: [],
  contextUsage: null,
  nativeMetadata: null,
  goal: null,
  createdAt: EPOCH,
  updatedAt: EPOCH,
});

const makeProviderTurn = (): OrchestrationV2ProviderTurn => ({
  id: PROVIDER_TURN_ID,
  providerThreadId: PROVIDER_THREAD_ID,
  runAttemptId: ATTEMPT_ID,
  nodeId: ROOT_NODE_ID,
  nativeTurnRef: null,
  ordinal: 1,
  status: "running",
  startedAt: EPOCH,
  completedAt: null,
});

const makeProviderSession = (
  status: OrchestrationV2ProviderSession["status"] = "running",
): OrchestrationV2ProviderSession => ({
  id: BOUND_PROVIDER_SESSION_ID,
  driver: ANTIGRAVITY_DRIVER,
  providerInstanceId: ANTIGRAVITY_INSTANCE_ID,
  status,
  cwd: process.cwd(),
  model: "gemini-4-neon",
  capabilities: AcpProviderCapabilitiesV2,
  extensionStatuses: [],
  createdAt: EPOCH,
  updatedAt: EPOCH,
  lastError: null,
});

const makeCreatedBot = (name: string): BotRecord => ({
  id: BotId.make(`bot:${name.toLowerCase()}`),
  name,
  handle: name.toLowerCase(),
  rolePrompt: "Publish episodes cleanly.",
  identityHash: "0".repeat(64),
  avatar: { kind: "monogram", value: "PB", color: "blue" },
  preferredModelSelection: null,
  defaultRuntimeMode: null,
  assignedProjectIds: [PROJECT_ID],
  skillNames: [],
  connectedAppIds: [],
  browserProfileId: null,
  mainThreadId: null,
  memoryRoot: `/tmp/${name.toLowerCase()}`,
  createdAt: AT,
  updatedAt: AT,
  archivedAt: null,
});

const makeHarness = (options?: {
  readonly sessionStatus?: OrchestrationV2ProviderSession["status"];
  readonly hasRunningTurn?: boolean;
}) =>
  Effect.gen(function* () {
    const pubsub = yield* PubSub.unbounded<OrchestrationV2StoredEvent>();
    const storedEvents = yield* Ref.make<ReadonlyArray<OrchestrationV2StoredEvent>>([]);
    const writeBatches = yield* Ref.make<Array<ReadonlyArray<OrchestrationV2DomainEvent>>>([]);
    const runtimeRequests = yield* Ref.make<Map<RuntimeRequestId, OrchestrationV2RuntimeRequest>>(
      new Map(),
    );
    const nodes = yield* Ref.make<Map<NodeId, OrchestrationV2ExecutionNode>>(new Map());
    const turnItems = yield* Ref.make<Array<OrchestrationV2TurnItem>>([]);
    const firstPendingRequest = yield* Deferred.make<OrchestrationV2RuntimeRequest>();
    const createdBots = yield* Ref.make<Array<string>>([]);
    const getLiveSession = vi.fn(() => Effect.succeedNone);

    const publish = Effect.fnUntraced(function* (
      events: ReadonlyArray<OrchestrationV2DomainEvent>,
    ) {
      yield* Ref.update(writeBatches, (batches) => [...batches, events]);
      const stored: Array<OrchestrationV2StoredEvent> = [];
      for (const event of events) {
        const entry = yield* Ref.modify(storedEvents, (all) => {
          const next: OrchestrationV2StoredEvent = {
            sequence: NonNegativeInt.make(all.length + 1),
            commandId: null,
            event,
          };
          return [next, [...all, next]] as const;
        });
        if (event.type === "node.updated") {
          yield* Ref.update(nodes, (current) =>
            new Map(current).set(event.payload.id, event.payload),
          );
        } else if (event.type === "turn-item.updated") {
          yield* Ref.update(turnItems, (current) => [
            ...current.filter((item) => item.id !== event.payload.id),
            event.payload,
          ]);
        } else if (event.type === "runtime-request.updated") {
          yield* Ref.update(runtimeRequests, (current) =>
            new Map(current).set(event.payload.id, event.payload),
          );
          if (event.payload.status === "pending") {
            yield* Deferred.succeed(firstPendingRequest, event.payload);
          }
        }
        stored.push(entry);
        yield* PubSub.publish(pubsub, entry);
      }
      return stored;
    });

    const eventSinkLayer = Layer.mock(EventSink.EventSinkV2)({
      write: ({ events }) => publish(events),
      latestSequence: () => Ref.get(storedEvents).pipe(Effect.map((events) => events.length)),
      stream: (filter) =>
        Stream.unwrap(
          Effect.gen(function* () {
            const after = filter?.afterSequence ?? 0;
            const live = Stream.fromPubSub(pubsub);
            const backlog = (yield* Ref.get(storedEvents)).filter((e) => e.sequence > after);
            return Stream.concat(Stream.fromIterable(backlog), live).pipe(
              Stream.filter(
                (stored) =>
                  (filter?.threadId === undefined || stored.event.threadId === filter.threadId) &&
                  (filter?.eventType === undefined || stored.event.type === filter.eventType),
              ),
            );
          }),
        ),
    });

    const projectionStoreLayer = Layer.mock(ProjectionStore.ProjectionStoreV2)({
      getRunningTurnContext: () =>
        Effect.succeed(
          options?.hasRunningTurn === false
            ? { run: undefined, providerThread: undefined, providerTurn: undefined }
            : {
                run: makeRun(),
                providerThread: makeProviderThread(),
                providerTurn: makeProviderTurn(),
              },
        ),
      getThreadProviderContext: () =>
        Effect.succeed({
          thread: liveThreadShell(THREAD_ID, { activeRunId: RUN_ID }),
          providerSessions: [makeProviderSession(options?.sessionStatus ?? "running")],
          providerThreads: [makeProviderThread()],
        } as never),
      getNextTurnItemOrdinal: () =>
        Ref.get(turnItems).pipe(Effect.map((items) => items.length + 1)),
      getRuntimeRequest: (_threadId, requestId) =>
        Ref.get(runtimeRequests).pipe(Effect.map((map) => map.get(requestId))),
      getThreadRecords: () =>
        Effect.succeed({ runs: [{ id: RUN_ID, userMessageId: MESSAGE_ID }] } as never),
      getMessagesById: () => Effect.succeed(new Map([[MESSAGE_ID, {}]]) as never),
    });

    const sessionsLayer = McpProviderSessions.layer;
    const threadApprovalsLayer = McpThreadApprovals.layer.pipe(
      Layer.provide(Layer.mergeAll(eventSinkLayer, IdAllocator.layer, projectionStoreLayer)),
    );
    const runtimeRequestLayer = RuntimeRequestService.layer.pipe(
      Layer.provide(
        Layer.mergeAll(
          projectionStoreLayer,
          Layer.mock(ProviderSessionManager.ProviderSessionManagerV2)({ get: getLiveSession }),
          threadApprovalsLayer,
        ),
      ),
    );

    const mcpContext = yield* Layer.build(
      Layer.mergeAll(
        McpHttpServer.toolkitRegistration(BotsToolkit, BotsHandlers.layer),
        McpHttpServer.layerToolSearch,
        runtimeRequestLayer,
      ).pipe(
        Layer.provideMerge(Layer.mergeAll(threadApprovalsLayer, sessionsLayer)),
        Layer.provideMerge(McpHttpServer.layerInProcessMcpServer),
        Layer.provide(
          Layer.mock(ThreadManagementService.ThreadManagementService)({
            getThreadShell: (id) =>
              Effect.succeed(
                id === THREAD_ID
                  ? {
                      ...liveThreadShell(id, { activeRunId: RUN_ID }),
                      createdBy: "agent",
                      providerInstanceId: ANTIGRAVITY_INSTANCE_ID,
                      modelSelection: {
                        instanceId: ANTIGRAVITY_INSTANCE_ID,
                        model: "gemini-4-neon",
                      },
                    }
                  : null,
              ),
          }),
        ),
        Layer.provide(projectionStoreLayer),
        Layer.provide(
          Layer.mock(BotService.BotService)({
            getSettings: Effect.succeed({
              defaultModelSelection: {
                instanceId: ANTIGRAVITY_INSTANCE_ID,
                model: "gemini-4-neon",
              },
            }),
            list: () => Effect.succeed([]),
            get: () => Effect.succeed(null),
            threadOwner: () => Effect.succeed(null),
            setMainThreadId: () => Effect.succeed(makeCreatedBot("Publicador")),
            create: (input) =>
              Ref.update(createdBots, (names) => [...names, input.name]).pipe(
                Effect.as(makeCreatedBot(input.name)),
              ),
          }),
        ),
        Layer.provide(
          Layer.mock(BotStore.BotStore)({
            countFactoryCreations: () => Effect.succeed({ fleet: 0, daily: 0, burst: 0 }),
          }),
        ),
        Layer.provide(Layer.mock(BotMemoryService.BotMemoryService)({})),
        Layer.provide(
          Layer.mock(ThreadLaunchService.ThreadLaunchService)({
            launch: () => Effect.succeed({ threadId: ThreadId.make("thread:bot-main") } as never),
          }),
        ),
        Layer.provide(
          Layer.mock(ManagedProjectFolders.ManagedProjectFolders)({ namedProjectsRoot: "/p" }),
        ),
        Layer.provide(Layer.mock(ScheduledTaskService.ScheduledTaskService)({})),
        Layer.provide(Layer.mock(BotConnectedAppsService.BotConnectedAppsService)({})),
        Layer.provide(Layer.mock(ConnectedAppMcpClient.ConnectedAppMcpClient)({})),
        Layer.provide(
          Layer.mock(ProviderRegistry.ProviderRegistry)({ getProviders: Effect.succeed([]) }),
        ),
        Layer.provide(
          Layer.mock(ServerSettings.ServerSettingsService)({
            getSettings: Effect.succeed(DEFAULT_SERVER_SETTINGS),
          }),
        ),
        Layer.provide(
          Layer.mock(ProjectService.ProjectService)({
            getById: (id) =>
              Effect.succeed(id === PROJECT_ID ? Option.some({ id } as never) : Option.none()),
          }),
        ),
        Layer.provide(DocumentText.layer),
        Layer.provide(
          ServerConfig.layerTest(process.cwd(), { prefix: "t3-mcp-thread-approvals-" }),
        ),
        Layer.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
      ),
    );

    const server = Context.get(mcpContext, McpServer.McpServer);
    const threadApprovals = Context.get(mcpContext, McpThreadApprovals.McpThreadApprovals);
    const runtimeRequestService = Context.get(
      mcpContext,
      RuntimeRequestService.RuntimeRequestServiceV2,
    );
    const mcpSessions = Context.get(mcpContext, McpProviderSessions.McpProviderSessions);

    const resolveViaOrchestrator = Effect.fnUntraced(function* (
      request: OrchestrationV2RuntimeRequest,
      decision: "accept" | "decline",
    ) {
      assert.equal(request.responseCapability.type, "live");
      if (request.responseCapability.type !== "live") return;
      const resolved: OrchestrationV2RuntimeRequest = {
        ...request,
        status: "resolved",
        decision,
        resolvedAt: EPOCH,
      };
      yield* Ref.update(runtimeRequests, (current) => new Map(current).set(request.id, resolved));
      yield* runtimeRequestService.respond({
        threadId: THREAD_ID,
        providerSessionId: request.responseCapability.providerSessionId,
        requestId: request.id,
        decision,
      });
    });

    const antigravityInvocation: McpInvocationContext.McpThreadInvocationScope = {
      environmentId: ENVIRONMENT_ID,
      requestNamespace: MCP_CREDENTIAL_SESSION_ID,
      thread: {
        threadId: THREAD_ID,
        providerSessionId: MCP_CREDENTIAL_SESSION_ID,
        providerInstanceId: ANTIGRAVITY_INSTANCE_ID,
      },
      client: undefined,
      capabilities: new Set<McpInvocationContext.McpCapability>(["orchestration"]),
      issuedAt: 1,
    };

    const callToolProxy = (
      name: string,
      args: Record<string, unknown>,
      clientCapabilities: McpSchema.ClientCapabilities = new McpSchema.ClientCapabilities({
        elicitation: {},
      }),
    ) =>
      server.callTool({ name: "tool_call", arguments: { name, arguments: args } }).pipe(
        Effect.provideService(McpInvocationContext.McpInvocationContext, antigravityInvocation),
        Effect.provideService(
          McpSchema.McpRequestContext,
          McpSchema.McpRequestContext.of({
            clientId: 1,
            protocolVersion: "2025-06-18",
            clientCapabilities,
          }),
        ),
        Effect.provideService(
          McpSchema.McpServerClient,
          McpSchema.McpServerClient.of({
            clientId: 1,
            protocolVersion: "2025-06-18",
            clientCapabilities,
            clientInfo: { name: "antigravity", version: "1" },
            initializePayload: {
              protocolVersion: "2025-06-18",
              capabilities: clientCapabilities,
              clientInfo: { name: "antigravity", version: "1" },
            },
            getClient: Effect.die(
              "Antigravity ACP elicitation must not be called for server-managed thread approvals.",
            ),
          }),
        ),
      );

    return {
      antigravityInvocation,
      callToolProxy,
      createdBots,
      firstPendingRequest,
      getLiveSession,
      mcpSessions,
      nodes,
      projectionStoreLayer,
      publish,
      resolveViaOrchestrator,
      runtimeRequests,
      sessionsLayer,
      threadApprovals,
      threadApprovalsLayer,
      turnItems,
      writeBatches,
    };
  });

const botCreateArgs = {
  name: "Publicador",
  rolePrompt: "Publish episodes cleanly.",
  assignedProjectIds: [PROJECT_ID],
};

const awaitPendingRequest = <A, E>(
  fiber: Fiber.Fiber<A, E>,
  firstPendingRequest: Deferred.Deferred<OrchestrationV2RuntimeRequest>,
) =>
  Effect.race(
    Deferred.await(firstPendingRequest).pipe(
      Effect.map((request) => ({ kind: "pending" as const, request })),
    ),
    Fiber.await(fiber).pipe(Effect.map((exit) => ({ kind: "exited" as const, exit }))),
  ).pipe(
    Effect.flatMap((outcome) => {
      if (outcome.kind === "pending") return Effect.succeed(outcome.request);
      return Effect.die(
        new Error(
          `Tool call exited before opening an approval card: ${
            outcome.exit._tag === "Failure"
              ? Cause.pretty(outcome.exit.cause)
              : JSON.stringify(outcome.exit.value)
          }`,
        ),
      );
    }),
  );

it.effect(
  "shows a thread approval card for Antigravity tool_call bot_create and creates on Approve",
  () =>
    Effect.scoped(
      Effect.gen(function* () {
        const h = yield* makeHarness();
        const fiber = yield* h.callToolProxy("bot_create", botCreateArgs).pipe(Effect.forkChild);

        const pending = yield* awaitPendingRequest(fiber, h.firstPendingRequest);
        assert.equal(pending.kind, "mcp-elicitation");
        assert.equal(pending.status, "pending");
        assert.deepStrictEqual(pending.responseCapability, {
          type: "live",
          providerSessionId: BOUND_PROVIDER_SESSION_ID,
        });

        const batches = yield* Ref.get(h.writeBatches);
        assert.lengthOf(batches, 1);
        assert.deepStrictEqual(
          batches[0]!.map((event) => event.type),
          ["node.updated", "turn-item.updated", "runtime-request.updated"],
        );

        const items = yield* Ref.get(h.turnItems);
        assert.lengthOf(items, 1);
        const card = items[0]!;
        assert.equal(card.type, "approval_request");
        if (card.type === "approval_request") {
          assert.equal(card.requestKind, "mcp-elicitation");
          assert.include(card.prompt ?? "", 'Create the bot "Publicador"');
          assert.deepStrictEqual(
            card.options?.map((option) => option.decision),
            ["decline", "accept"],
          );
        }

        yield* h.resolveViaOrchestrator(pending, "accept");
        const result = yield* Fiber.join(fiber);
        assert.equal(result.isError, false, JSON.stringify(result.content));
        assert.deepStrictEqual(yield* Ref.get(h.createdBots), ["Publicador"]);
        assert.equal(h.getLiveSession.mock.calls.length, 0);
      }),
    ),
);

it.effect(
  "returns capability_denied without creating when the user declines the approval card",
  () =>
    Effect.scoped(
      Effect.gen(function* () {
        const h = yield* makeHarness();
        const fiber = yield* h
          .callToolProxy("bot_create", botCreateArgs, new McpSchema.ClientCapabilities({}))
          .pipe(Effect.forkChild);

        const pending = yield* awaitPendingRequest(fiber, h.firstPendingRequest);
        yield* h.resolveViaOrchestrator(pending, "decline");
        const result = yield* Fiber.join(fiber);

        assert.equal(result.isError, true);
        const text = result.content[0];
        assert.equal(text?.type, "text");
        if (text?.type === "text") {
          const parsed = JSON.parse(text.text) as { code: string; message: string };
          assert.equal(parsed.code, "capability_denied");
          assert.include(parsed.message, "declined");
        }
        assert.deepStrictEqual(yield* Ref.get(h.createdBots), []);
      }),
    ),
);

it.effect(
  "unblocks with declined when the runtime request is cancelled externally (Stop/release)",
  () =>
    Effect.scoped(
      Effect.gen(function* () {
        const h = yield* makeHarness();
        const fiber = yield* h.callToolProxy("bot_create", botCreateArgs).pipe(Effect.forkChild);

        const pending = yield* awaitPendingRequest(fiber, h.firstPendingRequest);
        const idAllocator = yield* IdAllocator.IdAllocatorV2.pipe(
          Effect.provide(IdAllocator.layer),
        );
        const cancelEventId = yield* idAllocator.allocate.event({ threadId: THREAD_ID });
        yield* h.publish([
          {
            id: cancelEventId,
            threadId: THREAD_ID,
            runId: RUN_ID,
            nodeId: pending.nodeId,
            driver: ANTIGRAVITY_DRIVER,
            providerInstanceId: ANTIGRAVITY_INSTANCE_ID,
            occurredAt: EPOCH,
            type: "runtime-request.updated",
            payload: {
              ...pending,
              status: "cancelled",
              resolvedAt: EPOCH,
              responseCapability: { type: "not_resumable", reason: "The run was interrupted." },
            },
          },
        ]);

        const result = yield* Fiber.join(fiber);
        assert.equal(result.isError, true);
        assert.deepStrictEqual(yield* Ref.get(h.createdBots), []);
      }),
    ),
);

it.effect("cancels the pending card when the waiting MCP request is interrupted", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const h = yield* makeHarness();
      const fiber = yield* h.threadApprovals
        .askApproval({
          thread: h.antigravityInvocation.thread,
          message: "Create bot?",
        })
        .pipe(Effect.forkChild);

      const pending = yield* Deferred.await(h.firstPendingRequest);
      yield* Fiber.interrupt(fiber);

      const updatedRequest = (yield* Ref.get(h.runtimeRequests)).get(pending.id);
      assert.equal(updatedRequest?.status, "cancelled");
      assert.equal(updatedRequest?.responseCapability.type, "not_resumable");
      const updatedNode = (yield* Ref.get(h.nodes)).get(pending.nodeId);
      assert.equal(updatedNode?.status, "cancelled");
      const updatedItems = yield* Ref.get(h.turnItems);
      assert.equal(updatedItems[0]?.status, "cancelled");
    }),
  ),
);

it.effect(
  "cancels an orphaned approval card and unblocks tool_call when the run reaches a terminal status",
  () =>
    Effect.scoped(
      Effect.gen(function* () {
        const h = yield* makeHarness();
        const fiber = yield* h.callToolProxy("bot_create", botCreateArgs).pipe(Effect.forkChild);

        const pending = yield* awaitPendingRequest(fiber, h.firstPendingRequest);
        const idAllocator = yield* IdAllocator.IdAllocatorV2.pipe(
          Effect.provide(IdAllocator.layer),
        );
        const runEventId = yield* idAllocator.allocate.event({ threadId: THREAD_ID });
        yield* h.publish([
          {
            id: runEventId,
            threadId: THREAD_ID,
            runId: RUN_ID,
            nodeId: ROOT_NODE_ID,
            driver: ANTIGRAVITY_DRIVER,
            providerInstanceId: ANTIGRAVITY_INSTANCE_ID,
            occurredAt: EPOCH,
            type: "run.updated",
            payload: {
              ...makeRun(),
              status: "failed",
              completedAt: EPOCH,
            },
          },
        ]);

        const result = yield* Fiber.join(fiber);
        assert.equal(result.isError, true);
        assert.deepStrictEqual(yield* Ref.get(h.createdBots), []);

        const updatedRequest = (yield* Ref.get(h.runtimeRequests)).get(pending.id);
        assert.equal(updatedRequest?.status, "cancelled");
        assert.equal(updatedRequest?.responseCapability.type, "not_resumable");
        const updatedNode = (yield* Ref.get(h.nodes)).get(pending.nodeId);
        assert.equal(updatedNode?.status, "cancelled");
        const updatedItems = yield* Ref.get(h.turnItems);
        assert.equal(updatedItems[0]?.status, "cancelled");
      }),
    ),
);

it.effect(
  "does not clobber a resolved approval when a terminal run event arrives before respond runs",
  () =>
    Effect.scoped(
      Effect.gen(function* () {
        const h = yield* makeHarness();
        const fiber = yield* h.callToolProxy("bot_create", botCreateArgs).pipe(Effect.forkChild);

        const pending = yield* awaitPendingRequest(fiber, h.firstPendingRequest);
        yield* Ref.update(h.runtimeRequests, (current) =>
          new Map(current).set(pending.id, {
            ...pending,
            status: "resolved",
            decision: "accept",
            resolvedAt: EPOCH,
          }),
        );
        const idAllocator = yield* IdAllocator.IdAllocatorV2.pipe(
          Effect.provide(IdAllocator.layer),
        );
        const runEventId = yield* idAllocator.allocate.event({ threadId: THREAD_ID });
        yield* h.publish([
          {
            id: runEventId,
            threadId: THREAD_ID,
            runId: RUN_ID,
            nodeId: ROOT_NODE_ID,
            driver: ANTIGRAVITY_DRIVER,
            providerInstanceId: ANTIGRAVITY_INSTANCE_ID,
            occurredAt: EPOCH,
            type: "run.updated",
            payload: {
              ...makeRun(),
              status: "completed",
              completedAt: EPOCH,
            },
          },
        ]);

        yield* h.resolveViaOrchestrator(pending, "accept");
        const result = yield* Fiber.join(fiber);
        assert.equal(result.isError, false, JSON.stringify(result.content));
        assert.deepStrictEqual(yield* Ref.get(h.createdBots), ["Publicador"]);
      }),
    ),
);

it.effect(
  "keeps native MCP elicitation for adapters that show approval requests (Claude/Codex)",
  () =>
    Effect.scoped(
      Effect.gen(function* () {
        const h = yield* makeHarness();
        yield* h.mcpSessions.showsApprovalRequests(CLAUDE_INSTANCE_ID);
        const nativeAsked: Array<string> = [];
        const requestRef = yield* Ref.make<McpSchema.InputRequired | undefined>(undefined);

        const answer = yield* McpClientInput.askApproval({
          key: "create",
          state: "state-1",
          message: "Create bot via Claude?",
        }).pipe(
          Effect.provideService(McpClientInput.McpClientInput, {
            request: requestRef,
            sessions: h.mcpSessions,
            threadApprovals: h.threadApprovals,
          }),
          Effect.provideService(McpInvocationContext.McpInvocationContext, {
            ...h.antigravityInvocation,
            thread: {
              ...h.antigravityInvocation.thread,
              providerInstanceId: CLAUDE_INSTANCE_ID,
            },
          }),
          Effect.provideService(
            McpSchema.McpRequestContext,
            McpSchema.McpRequestContext.of({
              clientId: 1,
              protocolVersion: "2025-06-18",
              clientCapabilities: new McpSchema.ClientCapabilities({ elicitation: {} }),
            }),
          ),
          Effect.provideService(
            McpSchema.McpServerClient,
            McpSchema.McpServerClient.of({
              clientId: 1,
              protocolVersion: "2025-06-18",
              clientCapabilities: { elicitation: {} },
              clientInfo: { name: "claude", version: "1" },
              initializePayload: {
                protocolVersion: "2025-06-18",
                capabilities: { elicitation: {} },
                clientInfo: { name: "claude", version: "1" },
              },
              getClient: Effect.succeed({
                elicit: (request: { readonly message: string }) =>
                  Effect.gen(function* () {
                    nativeAsked.push(request.message);
                    const pending = yield* h.mcpSessions.findApprovalRequest(
                      THREAD_ID,
                      request.message,
                    );
                    if (pending !== undefined) {
                      yield* h.mcpSessions.answerApprovalRequests(THREAD_ID, request.message, true);
                    }
                    return { action: "accept", content: {} };
                  }),
              } as never),
            }),
          ),
        );

        assert.equal(answer, "accepted");
        assert.deepStrictEqual(nativeAsked, ["Create bot via Claude?"]);
        assert.lengthOf(yield* Ref.get(h.writeBatches), 0);
      }),
    ),
);

it.effect("reports canAsk cleanly for active vs stopped/idle Antigravity threads", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const active = yield* makeHarness({ sessionStatus: "running", hasRunningTurn: true });
      const activeRequestRef = yield* Ref.make<McpSchema.InputRequired | undefined>(undefined);
      const canAskActive = yield* McpClientInput.canAsk.pipe(
        Effect.provideService(McpClientInput.McpClientInput, {
          request: activeRequestRef,
          sessions: active.mcpSessions,
          threadApprovals: active.threadApprovals,
        }),
        Effect.provideService(
          McpInvocationContext.McpInvocationContext,
          active.antigravityInvocation,
        ),
      );
      assert.isTrue(canAskActive);

      const stopped = yield* makeHarness({ sessionStatus: "stopped", hasRunningTurn: true });
      assert.isFalse(yield* stopped.threadApprovals.canAsk(stopped.antigravityInvocation.thread));
      assert.equal(
        yield* stopped.threadApprovals.askApproval({
          thread: stopped.antigravityInvocation.thread,
          message: "Create bot?",
        }),
        "unavailable",
      );

      const idle = yield* makeHarness({ sessionStatus: "running", hasRunningTurn: false });
      assert.isFalse(yield* idle.threadApprovals.canAsk(idle.antigravityInvocation.thread));
    }),
  ),
);

it.effect(
  "opens a thread approval card over stateless HTTP /mcp tool_call (no McpServerClient)",
  () =>
    Effect.scoped(
      Effect.gen(function* () {
        const h = yield* makeHarness();
        const token = "antigravityStatelessToken";
        const layerServer = McpHttpServer.layerMcpTransport(
          Layer.mergeAll(
            McpHttpServer.toolkitRegistration(BotsToolkit, BotsHandlers.layer),
            McpHttpServer.layerToolSearch,
          ),
        ).pipe(
          Layer.provide(
            Layer.mergeAll(
              Layer.succeed(McpThreadApprovals.McpThreadApprovals, h.threadApprovals),
              h.sessionsLayer,
            ),
          ),
          Layer.provide(
            Layer.mock(McpSessionRegistry.McpSessionRegistry)({
              resolve: (presented) =>
                Effect.succeed(presented === token ? h.antigravityInvocation : undefined),
            }),
          ),
          Layer.provide(
            Layer.mock(ThreadManagementService.ThreadManagementService)({
              getThreadShell: (id) =>
                Effect.succeed(
                  id === THREAD_ID
                    ? {
                        ...liveThreadShell(id, { activeRunId: RUN_ID }),
                        createdBy: "agent",
                        providerInstanceId: ANTIGRAVITY_INSTANCE_ID,
                        modelSelection: {
                          instanceId: ANTIGRAVITY_INSTANCE_ID,
                          model: "gemini-4-neon",
                        },
                      }
                    : null,
                ),
            }),
          ),
          Layer.provide(h.projectionStoreLayer),
          Layer.provide(
            Layer.mock(BotService.BotService)({
              getSettings: Effect.succeed({
                defaultModelSelection: {
                  instanceId: ANTIGRAVITY_INSTANCE_ID,
                  model: "gemini-4-neon",
                },
              }),
              list: () => Effect.succeed([]),
              get: () => Effect.succeed(null),
              threadOwner: () => Effect.succeed(null),
              setMainThreadId: () => Effect.succeed(makeCreatedBot("Publicador")),
              create: (input) =>
                Ref.update(h.createdBots, (names) => [...names, input.name]).pipe(
                  Effect.as(makeCreatedBot(input.name)),
                ),
            }),
          ),
          Layer.provide(
            Layer.mock(BotStore.BotStore)({
              countFactoryCreations: () => Effect.succeed({ fleet: 0, daily: 0, burst: 0 }),
            }),
          ),
          Layer.provide(Layer.mock(BotMemoryService.BotMemoryService)({})),
          Layer.provide(
            Layer.mock(ThreadLaunchService.ThreadLaunchService)({
              launch: () => Effect.succeed({ threadId: ThreadId.make("thread:bot-main") } as never),
            }),
          ),
          Layer.provide(
            Layer.mock(ManagedProjectFolders.ManagedProjectFolders)({ namedProjectsRoot: "/p" }),
          ),
          Layer.provide(Layer.mock(ScheduledTaskService.ScheduledTaskService)({})),
          Layer.provide(Layer.mock(BotConnectedAppsService.BotConnectedAppsService)({})),
          Layer.provide(Layer.mock(ConnectedAppMcpClient.ConnectedAppMcpClient)({})),
          Layer.provide(
            Layer.mock(ProviderRegistry.ProviderRegistry)({ getProviders: Effect.succeed([]) }),
          ),
          Layer.provide(
            Layer.mock(ServerSettings.ServerSettingsService)({
              getSettings: Effect.succeed(DEFAULT_SERVER_SETTINGS),
            }),
          ),
          Layer.provide(
            Layer.mock(ProjectService.ProjectService)({
              getById: (id) =>
                Effect.succeed(id === PROJECT_ID ? Option.some({ id } as never) : Option.none()),
            }),
          ),
          Layer.provide(DocumentText.layer),
          Layer.provide(
            ServerConfig.layerTest(process.cwd(), { prefix: "t3-mcp-thread-approvals-http-" }),
          ),
          Layer.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
        );

        yield* HttpRouter.serve(layerServer, {
          disableListenLog: true,
          disableLogger: true,
        }).pipe(Layer.build);

        const httpClient = (yield* HttpClient.HttpClient).pipe(
          HttpClient.mapRequest(HttpClientRequest.bearerToken(token)),
        );
        const fiber = yield* httpClient
          .post("/mcp", {
            headers: {
              accept: "application/json, text/event-stream",
              "mcp-method": "tools/call",
              "mcp-name": "tool_call",
              "mcp-protocol-version": "2026-07-28",
            },
            body: HttpBody.text(
              JSON.stringify({
                jsonrpc: "2.0",
                id: 1,
                method: "tools/call",
                params: {
                  name: "tool_call",
                  arguments: { name: "bot_create", arguments: botCreateArgs },
                  _meta: {
                    "io.modelcontextprotocol/protocolVersion": "2026-07-28",
                    "io.modelcontextprotocol/clientCapabilities": { elicitation: {} },
                    "io.modelcontextprotocol/clientInfo": { name: "antigravity", version: "1.0.0" },
                  },
                },
              }),
              "application/json",
            ),
          })
          .pipe(
            Effect.flatMap((response) => response.json),
            Effect.forkChild,
          );

        const pending = yield* awaitPendingRequest(fiber, h.firstPendingRequest);
        yield* h.resolveViaOrchestrator(pending, "accept");

        const body = (yield* Fiber.join(fiber)) as {
          readonly result?: { readonly isError?: boolean; readonly structuredContent?: unknown };
        };
        assert.equal(body.result?.isError, false, JSON.stringify(body));
        assert.deepStrictEqual(yield* Ref.get(h.createdBots), ["Publicador"]);
      }),
    ).pipe(Effect.provide(NodeHttpServer.layerTest)),
);
