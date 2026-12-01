import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import { assert, it } from "@effect/vitest";
import {
  BotId,
  type BotRecord,
  CommandId,
  EnvironmentId,
  MessageId,
  ProjectId,
  ProviderDriverKind,
  ProviderInstanceId,
  ThreadId,
} from "@t3tools/contracts";
import type * as ProviderAdapter from "@t3tools/provider-core/server/ProviderAdapter";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import * as SqlitePersistence from "../persistence/Sqlite.ts";
import { CodexProviderCapabilitiesV2 } from "../orchestration-v2/Adapters/CodexAdapterV2.ts";
import * as EffectOutbox from "../orchestration-v2/EffectOutbox.ts";
import * as Orchestrator from "../orchestration-v2/Orchestrator.ts";
import * as ProjectionStore from "../orchestration-v2/ProjectionStore.ts";
import * as ProviderAdapterRegistry from "../orchestration-v2/ProviderAdapterRegistry.ts";
import * as ThreadManagement from "../orchestration-v2/ThreadManagementService.ts";
import * as ProviderReplayHarness from "../orchestration-v2/testkit/ProviderReplayHarness.ts";
import * as BotStore from "./BotStore.ts";
import { moveThreadToBot } from "./BotThreadMove.ts";

const instanceId = ProviderInstanceId.make("codex");
const modelSelection = { instanceId, model: "gpt-5.1-codex" };
const adapter = {
  instanceId,
  driver: ProviderDriverKind.make("codex"),
  getCapabilities: () => Effect.succeed(CodexProviderCapabilitiesV2),
  planSelectionTransition: () => Effect.succeed({ type: "apply_on_next_turn" as const }),
  openSession: () => Effect.die("No provider process needed to move a thread"),
} as ProviderAdapter.ProviderAdapterV2["Service"];

const fromBotId = BotId.make("bot:from");
const toBotId = BotId.make("bot:to");
const mainThreadId = ThreadId.make("thread:from-main");
const workThreadId = ThreadId.make("thread:work");
const userThreadId = ThreadId.make("thread:user");

const bot = (id: BotId, overrides?: Partial<BotRecord>) =>
  ({ id, mainThreadId: null, archivedAt: null, ...overrides }) as BotRecord;
const bots = new Map([
  [fromBotId, bot(fromBotId, { mainThreadId })],
  [toBotId, bot(toBotId)],
]);

const layerDatabase = SqlitePersistence.layerMemory;
const layerOrchestrator = Layer.mergeAll(
  layerDatabase,
  ProjectionStore.layer.pipe(Layer.provide(NodeCrypto.layerDigest), Layer.provide(layerDatabase)),
  EffectOutbox.layer.pipe(Layer.provide(layerDatabase)),
  ProviderReplayHarness.layerWithRegistry(
    { name: "bot-thread-move" },
    ProviderAdapterRegistry.layerFromAdapters([adapter]),
    { databaseLayer: layerDatabase, runEffectWorker: false },
  ),
);
const layerThreads = Layer.effect(
  ThreadManagement.ThreadManagementService,
  Effect.gen(function* () {
    const orchestrator = yield* Orchestrator.OrchestratorV2;
    return {
      getThreadShell: orchestrator.getThreadShell,
      dispatch: orchestrator.dispatch,
    } as unknown as ThreadManagement.ThreadManagementService["Service"];
  }),
);
const layerTest = Layer.mergeAll(
  layerThreads,
  Layer.mock(BotStore.BotStore)({
    getBot: (id) => Effect.succeed(bots.get(id) ?? null),
    listBots: () => Effect.succeed([...bots.values()]),
  }),
).pipe(Layer.provideMerge(layerOrchestrator));

const createThread = (threadId: ThreadId, managedByBotId?: BotId) =>
  Effect.gen(function* () {
    const orchestrator = yield* Orchestrator.OrchestratorV2;
    yield* orchestrator.dispatch({
      type: "thread.create",
      commandId: CommandId.make(`create:${threadId}`),
      threadId,
      projectId: ProjectId.make("project:bot-thread-move"),
      title: "Bot work",
      modelSelection,
      runtimeMode: "full-access",
      interactionMode: "default",
      ...(managedByBotId === undefined ? {} : { managedByBotId }),
      branch: null,
      worktreePath: null,
      createdBy: "user",
      creationSource: "web",
    });
  });

const refusal = (threadId: ThreadId, botId: BotId) =>
  moveThreadToBot({ threadId, toBotId: botId, commandId: CommandId.make(`move:${threadId}`) }).pipe(
    Effect.flip,
    Effect.map((error) => error.message),
  );

it.effect.each([
  { name: "moves a running bot thread to another bot", owner: fromBotId },
  { name: "assigns a running thread no bot manages", owner: undefined },
])("$name without touching its run", ({ owner }) =>
  Effect.gen(function* () {
    const orchestrator = yield* Orchestrator.OrchestratorV2;
    const projections = yield* ProjectionStore.ProjectionStoreV2;
    const outbox = yield* EffectOutbox.EffectOutboxV2;
    yield* createThread(workThreadId, owner);
    yield* orchestrator.dispatch({
      type: "message.dispatch",
      commandId: CommandId.make("start-work"),
      threadId: workThreadId,
      messageId: MessageId.make("message:work"),
      text: "Keep going",
      attachments: [],
      dispatchMode: { type: "start_immediately" },
      createdBy: "user",
      creationSource: "web",
    });
    const before = yield* projections.getThreadProjection(workThreadId);
    const run = before.runs[0]!;
    assert.isNotNull((yield* orchestrator.getThreadShell(workThreadId))?.activeRunId);

    const commandId = CommandId.make("move-work");
    const moved = yield* moveThreadToBot({ threadId: workThreadId, toBotId, commandId });

    assert.deepEqual(moved, { threadId: workThreadId, fromBotId: owner ?? null, toBotId });
    const after = yield* projections.getThreadProjection(workThreadId);
    assert.equal(after.thread.managedByBotId, toBotId);
    assert.deepEqual(after.runs, before.runs);
    const shell = yield* orchestrator.getThreadShell(workThreadId);
    assert.equal(shell?.managedByBotId, toBotId);
    assert.equal(shell?.activeRunId, run.id);
    assert.deepEqual(yield* outbox.listByCommandId(commandId), []);
  }).pipe(Effect.provide(layerTest)),
);

it.effect("refuses moves that would strand a bot or a thread", () =>
  Effect.gen(function* () {
    yield* createThread(mainThreadId, fromBotId);
    // A main thread from before managedByBotId still belongs to its bot.
    yield* createThread(userThreadId);
    bots.set(fromBotId, bot(fromBotId, { mainThreadId: userThreadId }));
    yield* createThread(workThreadId, fromBotId);

    assert.equal(yield* refusal(userThreadId, toBotId), "A bot's main thread stays with its bot.");
    bots.set(fromBotId, bot(fromBotId, { mainThreadId }));
    assert.equal(yield* refusal(mainThreadId, toBotId), "A bot's main thread stays with its bot.");
    assert.equal(
      yield* refusal(workThreadId, BotId.make("bot:missing")),
      "The bot to move the thread to was not found.",
    );
    assert.equal(
      yield* refusal(ThreadId.make("thread:missing"), toBotId),
      "That thread no longer exists.",
    );
  }).pipe(Effect.provide(layerTest)),
);

it.effect("hands a running thread to a linked environment's bot and back, run untouched", () =>
  Effect.gen(function* () {
    const orchestrator = yield* Orchestrator.OrchestratorV2;
    const projections = yield* ProjectionStore.ProjectionStoreV2;
    const linkedBot = {
      botId: BotId.make("bot:on-rog"),
      environmentId: EnvironmentId.make("environment-rog"),
    };
    yield* createThread(workThreadId, fromBotId);
    yield* orchestrator.dispatch({
      type: "message.dispatch",
      commandId: CommandId.make("start-linked-work"),
      threadId: workThreadId,
      messageId: MessageId.make("message:linked-work"),
      text: "Keep going",
      attachments: [],
      dispatchMode: { type: "start_immediately" },
      createdBy: "user",
      creationSource: "web",
    });
    const run = (yield* orchestrator.getThreadShell(workThreadId))?.activeRunId;
    assert.isNotNull(run);

    const moved = yield* moveThreadToBot({
      threadId: workThreadId,
      toBotId: linkedBot.botId,
      toBotEnvironmentId: linkedBot.environmentId,
      commandId: CommandId.make("move-to-linked"),
    });
    assert.deepEqual(moved, { threadId: workThreadId, fromBotId, toBotId: linkedBot.botId });
    const shell = yield* orchestrator.getThreadShell(workThreadId);
    // No bot here owns it any more, so nothing here acts as that bot for it.
    assert.isUndefined(shell?.managedByBotId);
    assert.deepEqual(shell?.managedByLinkedBot, linkedBot);
    assert.equal(shell?.activeRunId, run);
    assert.deepEqual(
      (yield* projections.getThreadProjection(workThreadId)).thread.managedByLinkedBot,
      linkedBot,
    );

    yield* moveThreadToBot({
      threadId: workThreadId,
      toBotId,
      commandId: CommandId.make("move-back"),
    });
    const back = yield* orchestrator.getThreadShell(workThreadId);
    assert.equal(back?.managedByBotId, toBotId);
    assert.isUndefined(back?.managedByLinkedBot);

    // A bot's main thread stays with its bot, wherever the other bot lives.
    yield* createThread(mainThreadId, fromBotId);
    const refused = yield* moveThreadToBot({
      threadId: mainThreadId,
      toBotId: linkedBot.botId,
      toBotEnvironmentId: linkedBot.environmentId,
      commandId: CommandId.make("move-main"),
    }).pipe(Effect.flip);
    assert.equal(refused.message, "A bot's main thread stays with its bot.");
  }).pipe(Effect.provide(layerTest)),
);
