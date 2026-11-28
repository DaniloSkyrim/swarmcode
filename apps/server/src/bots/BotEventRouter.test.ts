import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import {
  BOT_MENTION_KIND,
  type BotRecord,
  BotId,
  type OrchestrationV2AppThread,
  type OrchestrationV2ServerCommand,
  type OrchestrationV2DomainEvent,
  type OrchestrationV2Run,
  type OrchestrationV2RuntimeRequest,
  type OrchestrationV2TurnItem,
  EnvironmentId,
  EventId,
  MessageId,
  ProjectId,
  ThreadId,
} from "@t3tools/contracts";
import {
  formatComposerContextReference,
  toKindScopedComposerContextId,
} from "@t3tools/shared/composerContextReferences";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Stream from "effect/Stream";

import * as ServerEnvironment from "../environment/ServerEnvironment.ts";
import * as Orchestrator from "../orchestration-v2/Orchestrator.ts";
import * as ProjectionStore from "../orchestration-v2/ProjectionStore.ts";
import * as ProjectStore from "../orchestration-v2/ProjectStore.ts";
import * as BotEventRouter from "./BotEventRouter.ts";
import * as BotMemoryUpkeepService from "./BotMemoryUpkeepService.ts";
import * as BotHandoffService from "./BotHandoffService.ts";
import * as BotStore from "./BotStore.ts";

const at = "2026-01-01T00:00:00.000Z";
const occurredAt = DateTime.makeUnsafe(at);
const botId = BotId.make("bot:manager");
const otherBotId = BotId.make("bot:worker");
const projectId = ProjectId.make("project:one");
const threadId = ThreadId.make("thread:managed");

const bot = (id: BotId, handle: string): BotRecord => ({
  id,
  name: handle,
  handle,
  rolePrompt: "Be careful.",
  identityHash: "0".repeat(64),
  avatar: { kind: "monogram", value: handle.slice(0, 2).toUpperCase(), color: "blue" },
  preferredModelSelection: null,
  defaultRuntimeMode: null,
  assignedProjectIds: [projectId],
  skillNames: [],
  connectedAppIds: [],
  browserProfileId: null,
  mainThreadId: null,
  memoryRoot: `/tmp/${handle}`,
  createdAt: at,
  updatedAt: at,
  archivedAt: null,
});

const thread = (
  id: ThreadId = threadId,
  managedByBotId: BotId | null | undefined = botId,
): OrchestrationV2AppThread =>
  ({
    id,
    projectId,
    title: "Managed work",
    deletedAt: null,
    managedByBotId,
    pullRequests: [],
    updatedAt: occurredAt,
  }) as unknown as OrchestrationV2AppThread;

const runtimeRequest = (
  status: OrchestrationV2RuntimeRequest["status"],
  kind: OrchestrationV2RuntimeRequest["kind"] = "command",
): OrchestrationV2RuntimeRequest =>
  ({
    id: "request:one",
    threadId,
    nodeId: "node:one",
    kind,
    status,
    responseCapability: { type: "message" },
    createdAt: occurredAt,
    updatedAt: occurredAt,
  }) as unknown as OrchestrationV2RuntimeRequest;

const approvalTurnItem: OrchestrationV2TurnItem = {
  id: "turn-item:approval",
  threadId,
  runId: "run:one",
  nodeId: "node:one",
  type: "approval_request",
  requestId: "request:one",
  status: "waiting",
  title: "Run command",
  prompt: "May I run the test command?",
  reason: "Tests verify the fix.",
  options: [
    { decision: "accept", label: "Approve" },
    { decision: "decline", label: "Decline" },
  ],
  createdAt: occurredAt,
  updatedAt: occurredAt,
} as unknown as OrchestrationV2TurnItem;

const terminalRun = (status: "completed" | "failed"): OrchestrationV2Run =>
  ({
    id: "run:one",
    threadId,
    ordinal: 1,
    status,
    requestedAt: occurredAt,
    completedAt: occurredAt,
  }) as unknown as OrchestrationV2Run;

const event = (
  type: "runtime-request.updated" | "run.updated",
  payload: OrchestrationV2RuntimeRequest | OrchestrationV2Run,
): OrchestrationV2DomainEvent =>
  ({
    id: `event:${type}:${typeof payload === "object" && payload !== null && "status" in payload ? payload.status : "event"}`,
    type,
    threadId: type === "run.updated" ? (payload as OrchestrationV2Run).threadId : threadId,
    runId: type === "run.updated" ? (payload as OrchestrationV2Run).id : "run:one",
    payload,
    occurredAt,
  }) as unknown as OrchestrationV2DomainEvent;

const withRouter = <A, E, R>(
  input: {
    readonly threads?: ReadonlyArray<OrchestrationV2AppThread>;
    readonly runtimeRequests?: ReadonlyArray<OrchestrationV2RuntimeRequest>;
    readonly turnItems?: ReadonlyArray<OrchestrationV2TurnItem>;
    readonly runs?: ReadonlyArray<OrchestrationV2Run>;
    readonly dispatched?: Array<OrchestrationV2ServerCommand>;
    readonly memoryUpkeep?: BotMemoryUpkeepService.BotMemoryUpkeepService["Service"];
    readonly projectTitle?: string;
  },
  use: Effect.Effect<
    A,
    E,
    BotEventRouter.BotEventRouter | BotStore.BotStore | BotHandoffService.BotHandoffService | R
  >,
) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const directory = yield* fs.makeTempDirectoryScoped({ prefix: "t3-bot-router-" });
    const platform = Layer.mergeAll(NodeServices.layer, NodeCrypto.layer);
    const storeLayer = BotStore.layerTest(path.join(directory, "bots.sqlite")).pipe(
      Layer.provide(platform),
    );
    const threads = new Map((input.threads ?? []).map((record) => [record.id, record]));
    const projectionLayer = Layer.mock(ProjectionStore.ProjectionStoreV2)({
      findThread: (id) => Effect.succeed(threads.get(id) ?? null),
      getThread: (id) =>
        threads.get(id) === undefined
          ? Effect.die("missing test thread")
          : Effect.succeed(threads.get(id)!),
      listActiveThreads: () =>
        Effect.succeed(
          Array.from(threads.values()).map(
            (record) =>
              ({
                id: record.id,
                projectId: record.projectId,
                title: record.title,
                updatedAt: record.updatedAt,
              }) as never,
          ),
        ),
      getThreadRecords: (id) =>
        Effect.succeed({
          thread: threads.get(id),
          runtimeRequests: input.runtimeRequests ?? [],
          turnItems: input.turnItems ?? [],
          runs: input.runs ?? [],
          messages: [],
        } as never),
    });
    const orchestratorLayer = Layer.mock(Orchestrator.OrchestratorV2)({
      streamStoredEvents: Stream.never,
      dispatch: (command) => {
        input.dispatched?.push(command);
        return Effect.succeed({ commandId: command.commandId, storedEvents: [] } as never);
      },
    });
    const handoffLayer = BotHandoffService.layer.pipe(
      Layer.provideMerge(storeLayer),
      Layer.provideMerge(platform),
    );
    const memoryUpkeepLayer =
      input.memoryUpkeep === undefined
        ? Layer.empty
        : Layer.succeed(BotMemoryUpkeepService.BotMemoryUpkeepService, input.memoryUpkeep);
    const projectTitle = input.projectTitle;
    const projectLayer =
      projectTitle === undefined
        ? Layer.empty
        : Layer.mock(ProjectStore.ProjectStoreV2)({
            getShell: () => Effect.succeedSome({ title: projectTitle } as never),
          });
    const routerLayer = BotEventRouter.layer.pipe(
      Layer.provideMerge(storeLayer),
      Layer.provideMerge(handoffLayer),
      Layer.provideMerge(projectionLayer),
      Layer.provideMerge(orchestratorLayer),
      Layer.provideMerge(memoryUpkeepLayer),
      Layer.provideMerge(projectLayer),
      Layer.provide(
        Layer.succeed(ServerEnvironment.ServerEnvironmentIdentity, {
          getEnvironmentId: Effect.succeed(EnvironmentId.make("local")),
        }),
      ),
    );
    return yield* Effect.provide(use, Layer.mergeAll(routerLayer, storeLayer, handoffLayer));
  }).pipe(Effect.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)), Effect.scoped);

type RecordRunOutcomeInput = Parameters<
  BotMemoryUpkeepService.BotMemoryUpkeepService["Service"]["recordRunOutcome"]
>[0];
type TidyMemoryBot = Parameters<
  BotMemoryUpkeepService.BotMemoryUpkeepService["Service"]["tidyMemory"]
>[0];

const memoryUpkeepHarness = (expectedInvocations: number) => {
  const recorded: Array<RecordRunOutcomeInput> = [];
  const tidied: Array<TidyMemoryBot> = [];
  const recordDone = Deferred.makeUnsafe<void>();
  const tidyDone = Deferred.makeUnsafe<void>();
  const service: BotMemoryUpkeepService.BotMemoryUpkeepService["Service"] = {
    recordRunOutcome: (input) =>
      Effect.gen(function* () {
        recorded.push(input);
        if (recorded.length >= expectedInvocations) {
          yield* Deferred.succeed(recordDone, undefined);
        }
      }),
    tidyMemory: (bot) =>
      Effect.gen(function* () {
        tidied.push(bot);
        if (tidied.length >= expectedInvocations) {
          yield* Deferred.succeed(tidyDone, undefined);
        }
      }),
  };
  return { recorded, tidied, recordDone, tidyDone, service };
};

it.effect("schedules non-blocking memory upkeep for a managed terminal bot run", () => {
  const upkeep = memoryUpkeepHarness(1);
  const releaseMemory = Deferred.makeUnsafe<void>();
  const gatedUpkeep: BotMemoryUpkeepService.BotMemoryUpkeepService["Service"] = {
    ...upkeep.service,
    recordRunOutcome: (input) =>
      Effect.gen(function* () {
        yield* Deferred.await(releaseMemory);
        yield* upkeep.service.recordRunOutcome(input);
      }),
  };
  const prUrl = "https://github.com/owner/repo/pull/42";
  const linkedThread = {
    ...thread(),
    pullRequests: [
      {
        host: "github.com",
        repository: "owner/repo",
        number: 42,
        url: prUrl,
        source: "agent",
        linkedAt: at,
        snapshot: { state: "open", title: "Add bots" },
      },
    ],
  } as unknown as OrchestrationV2AppThread;
  const run = {
    ...terminalRun("completed"),
    output: {
      value: "Done.\nRemember: prefer regression tests",
      submittedAt: at,
    },
  } as unknown as OrchestrationV2Run;
  return withRouter(
    {
      threads: [linkedThread],
      memoryUpkeep: gatedUpkeep,
      projectTitle: "Project One",
    },
    Effect.gen(function* () {
      const router = yield* BotEventRouter.BotEventRouter;
      const store = yield* BotStore.BotStore;
      yield* store.createBot(bot(botId, "manager"));
      yield* router.handle(event("run.updated", run));
      assert.equal(upkeep.recorded.length, 0);
      yield* Deferred.succeed(releaseMemory, undefined);
      yield* Deferred.await(upkeep.recordDone);
      yield* Deferred.await(upkeep.tidyDone);

      assert.equal(upkeep.recorded.length, 1);
      assert.equal(upkeep.tidied.length, 1);
      const outcome = upkeep.recorded[0];
      assert.equal(outcome?.bot.id, botId);
      assert.equal(outcome?.threadId, threadId);
      assert.equal(outcome?.runId, run.id);
      assert.equal(outcome?.threadTitle, "Managed work");
      assert.equal(outcome?.projectTitle, "Project One");
      assert.equal(outcome?.status, "completed");
      assert.equal(outcome?.summary, "Done.\nRemember: prefer regression tests");
      assert.deepStrictEqual(outcome?.linkedPrUrls, [prUrl]);
      assert.equal(upkeep.tidied[0]?.id, botId);
    }),
  );
});

it.effect("schedules memory upkeep when a bot's main thread reaches a terminal run", () => {
  const upkeep = memoryUpkeepHarness(1);
  return withRouter(
    {
      threads: [thread(threadId, null)],
      memoryUpkeep: upkeep.service,
    },
    Effect.gen(function* () {
      const router = yield* BotEventRouter.BotEventRouter;
      const store = yield* BotStore.BotStore;
      yield* store.createBot({ ...bot(botId, "manager"), mainThreadId: threadId });
      yield* router.handle(event("run.updated", terminalRun("failed")));
      yield* Deferred.await(upkeep.recordDone);
      yield* Deferred.await(upkeep.tidyDone);

      assert.equal(upkeep.recorded.length, 1);
      assert.equal(upkeep.recorded[0]?.bot.id, botId);
      assert.equal(upkeep.recorded[0]?.status, "failed");
      assert.equal(upkeep.tidied[0]?.id, botId);
    }),
  );
});

it.effect(
  "routes pending runtime requests and settles them when the child thread resolves them",
  () =>
    withRouter(
      { threads: [thread()], turnItems: [approvalTurnItem] },
      Effect.gen(function* () {
        const router = yield* BotEventRouter.BotEventRouter;
        const store = yield* BotStore.BotStore;
        yield* store.createBot(bot(botId, "manager"));
        yield* router.handle(event("runtime-request.updated", runtimeRequest("pending")));
        const pending = yield* store.listInboxItems({ botId });
        assert.equal(pending.length, 1);
        assert.equal(pending[0]?.kind, "permission_approval");
        assert.equal(pending[0]?.status, "pending");
        assert.equal(pending[0]?.title, "May I run the test command?");
        assert.deepStrictEqual(JSON.parse(pending[0]?.payloadJson ?? "null")?.options, [
          { decision: "accept", label: "Approve" },
          { decision: "decline", label: "Decline" },
        ]);

        yield* router.handle(event("runtime-request.updated", runtimeRequest("resolved")));
        const resolved = yield* store.listInboxItems({ botId });
        assert.equal(resolved[0]?.status, "resolved");
        assert.isNotNull(resolved[0]?.resolvedAt);
      }),
    ),
);

it.effect("answers actionable inbox items through the canonical orchestrator command", () => {
  const dispatched: Array<OrchestrationV2ServerCommand> = [];
  return withRouter(
    { threads: [thread()], turnItems: [approvalTurnItem], dispatched },
    Effect.gen(function* () {
      const router = yield* BotEventRouter.BotEventRouter;
      const store = yield* BotStore.BotStore;
      yield* store.createBot(bot(botId, "manager"));
      yield* router.handle(event("runtime-request.updated", runtimeRequest("pending")));
      const item = (yield* store.listInboxItems({ botId }))[0];
      assert.isDefined(item);
      const answered = yield* router.respondToInboxItem({
        id: item.id,
        botId,
        status: "resolved",
        decision: "accept",
      });
      assert.equal(answered.status, "resolved");
      assert.equal(dispatched.length, 1);
      assert.equal(dispatched[0]?.type, "runtime-request.respond");
      if (dispatched[0]?.type === "runtime-request.respond") {
        assert.equal(dispatched[0].requestId, "request:one");
        assert.equal(dispatched[0].decision, "accept");
      }
    }),
  );
});

it.effect("derives the bot from the inbox item, rejects mismatches, and dismisses updates", () => {
  const dispatched: Array<OrchestrationV2ServerCommand> = [];
  return withRouter(
    { threads: [thread()], turnItems: [approvalTurnItem], dispatched },
    Effect.gen(function* () {
      const router = yield* BotEventRouter.BotEventRouter;
      const store = yield* BotStore.BotStore;
      yield* store.createBot(bot(botId, "manager"));
      yield* store.createBot(bot(otherBotId, "worker"));
      yield* router.handle(event("runtime-request.updated", runtimeRequest("pending")));
      const approval = (yield* store.listInboxItems({ botId }))[0];
      assert.isDefined(approval);

      const mismatch = yield* router
        .respondToInboxItem({
          id: approval.id,
          botId: otherBotId,
          status: "resolved",
          decision: "accept",
        })
        .pipe(Effect.flip);
      assert.equal(mismatch._tag, "BotInboxItemBotMismatchError");

      const answered = yield* router.respondToInboxItem({
        id: approval.id,
        status: "resolved",
        decision: "accept",
      });
      assert.equal(answered.botId, botId);
      assert.equal(answered.status, "resolved");

      yield* router.handle(event("run.updated", terminalRun("completed")));
      const update = (yield* store.listInboxItems({ botId })).find(
        (item) => item.kind === "run_completed",
      );
      assert.isDefined(update);
      const dismissed = yield* router.respondToInboxItem({
        id: update.id,
        status: "dismissed",
      });
      assert.equal(dismissed.status, "dismissed");
      assert.equal(dispatched.length, 1);
    }),
  );
});

it.effect("publishes live inbox updates for a bot subscription", () =>
  withRouter(
    { threads: [thread()], turnItems: [approvalTurnItem] },
    Effect.gen(function* () {
      const router = yield* BotEventRouter.BotEventRouter;
      const store = yield* BotStore.BotStore;
      yield* store.createBot(bot(botId, "manager"));
      const next = yield* Stream.runHead(router.streamInboxUpdates(botId)).pipe(Effect.forkChild);
      yield* Effect.yieldNow;
      yield* router.handle(event("runtime-request.updated", runtimeRequest("pending")));
      const published = Option.getOrThrow(yield* Fiber.join(next));
      assert.equal(published.botId, botId);
      assert.equal(published.kind, "permission_approval");
    }),
  ),
);

it.effect("writes one inbox notification per mentioned bot without dispatching a run", () => {
  const dispatched: OrchestrationV2ServerCommand[] = [];
  return withRouter(
    { threads: [thread(threadId, null)], dispatched },
    Effect.gen(function* () {
      const router = yield* BotEventRouter.BotEventRouter;
      const store = yield* BotStore.BotStore;
      yield* store.createBot(bot(botId, "manager"));
      yield* store.createBot(bot(otherBotId, "worker"));
      const ref = formatComposerContextReference({
        kind: BOT_MENTION_KIND,
        contextId: toKindScopedComposerContextId(BOT_MENTION_KIND, botId),
        label: "Manager",
      });
      const mentionEvent = {
        id: EventId.make("event:mention"),
        threadId,
        type: "message.updated",
        occurredAt,
        payload: {
          id: MessageId.make("message:mention"),
          threadId,
          runId: null,
          nodeId: null,
          role: "user",
          createdBy: "user",
          creationSource: "web",
          text: `${ref}, could you assess this? Thanks ${ref}.`,
          attachments: [],
          streaming: false,
          createdAt: occurredAt,
          updatedAt: occurredAt,
        },
      } satisfies OrchestrationV2DomainEvent;
      yield* router.handle(mentionEvent);
      const items = yield* store.listInboxItems({ botId });
      assert.equal(items.length, 1);
      const item = items[0]!;
      assert.equal(item.kind, "mention");
      assert.equal(item.threadId, threadId);
      assert.deepEqual(JSON.parse(item.payloadJson!), {
        sourceThreadLink: "[Managed work](t3-thread://v2/local/thread:managed)",
        messageId: "message:mention",
        text: "@manager, could you assess this? Thanks @manager.",
      });
      yield* router.dismissInboxItem(botId, item.id);
      yield* router.handle(mentionEvent);
      yield* router.handle({
        ...mentionEvent,
        payload: {
          ...mentionEvent.payload,
          createdBy: "agent",
          id: MessageId.make("agent:mention"),
        },
      });
      assert.deepEqual(
        (yield* store.listInboxItems({ botId })).map(({ status }) => status),
        ["dismissed"],
      );
      assert.isEmpty(yield* store.listInboxItems({ botId: otherBotId }));
      assert.isEmpty(dispatched);
    }),
  );
});

it.effect("reconciles pending requests, terminal runs, and pull requests from projections", () =>
  withRouter(
    {
      threads: [
        {
          ...thread(),
          pullRequests: [
            {
              host: "github.com",
              repository: "owner/repo",
              number: 42,
              url: "https://github.com/owner/repo/pull/42",
              source: "agent",
              linkedAt: at,
              snapshot: { state: "open", title: "Add bots" },
            },
          ],
        } as unknown as OrchestrationV2AppThread,
      ],
      runtimeRequests: [runtimeRequest("pending")],
      turnItems: [approvalTurnItem],
      runs: [terminalRun("completed")],
    },
    Effect.gen(function* () {
      const router = yield* BotEventRouter.BotEventRouter;
      const store = yield* BotStore.BotStore;
      yield* store.createBot(bot(botId, "manager"));
      yield* router.reconcileNow();
      const kinds = (yield* store.listInboxItems({ botId })).map((item) => item.kind).toSorted();
      assert.deepStrictEqual(kinds, ["permission_approval", "pr_update", "run_completed"]);
    }),
  ),
);

it.effect("records handoff memory when reconciliation completes an active handoff", () => {
  const upkeep = memoryUpkeepHarness(2);
  return withRouter(
    {
      threads: [thread(threadId, null), thread(ThreadId.make("thread:source"), botId)],
      runs: [terminalRun("completed")],
      memoryUpkeep: upkeep.service,
    },
    Effect.gen(function* () {
      const store = yield* BotStore.BotStore;
      const handoffs = yield* BotHandoffService.BotHandoffService;
      const router = yield* BotEventRouter.BotEventRouter;
      yield* store.createBot(bot(botId, "manager"));
      yield* store.createBot(bot(otherBotId, "worker"));
      const handoff = yield* handoffs.create({
        fromBotId: botId,
        toBotId: otherBotId,
        sourceThreadId: ThreadId.make("thread:source"),
        prompt: "Finish the migration",
      });
      yield* handoffs.start(handoff.id, threadId);

      yield* router.reconcileNow();
      yield* Deferred.await(upkeep.recordDone);
      yield* Deferred.await(upkeep.tidyDone);

      assert.equal((yield* store.getHandoff(handoff.id))?.status, "completed");
      assert.deepStrictEqual(
        upkeep.recorded.map((outcome) => outcome.bot.id).toSorted(),
        [botId, otherBotId].toSorted(),
      );
      assert.equal(upkeep.recorded.length, 2);
    }),
  );
});

it.effect(
  "completes an active handoff and notifies its source bot for a terminal target run",
  () => {
    const upkeep = memoryUpkeepHarness(2);
    return withRouter(
      {
        threads: [thread(threadId, null), thread(ThreadId.make("thread:source"), botId)],
        memoryUpkeep: upkeep.service,
      },
      Effect.gen(function* () {
        const store = yield* BotStore.BotStore;
        const handoffs = yield* BotHandoffService.BotHandoffService;
        const router = yield* BotEventRouter.BotEventRouter;
        yield* store.createBot(bot(botId, "manager"));
        yield* store.createBot(bot(otherBotId, "worker"));
        const handoff = yield* handoffs.create({
          fromBotId: botId,
          toBotId: otherBotId,
          sourceThreadId: ThreadId.make("thread:source"),
          prompt: "Finish the migration",
        });
        yield* handoffs.start(handoff.id, threadId);
        yield* router.handle(event("run.updated", terminalRun("completed")));
        const updated = yield* store.getHandoff(handoff.id);
        assert.equal(updated?.status, "completed");
        const notifications = yield* store.listInboxItems({ botId });
        assert.equal(notifications[0]?.kind, "handoff");
        assert.equal(notifications[0]?.handoffId, handoff.id);

        yield* Deferred.await(upkeep.recordDone);
        yield* Deferred.await(upkeep.tidyDone);
        assert.deepStrictEqual(
          upkeep.recorded.map((outcome) => outcome.bot.id).toSorted(),
          [botId, otherBotId].toSorted(),
        );
        assert.equal(upkeep.tidied.length, 2);
      }),
    );
  },
);
