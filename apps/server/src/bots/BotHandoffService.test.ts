import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import { type BotRecord, BotId, MessageId, RunId, ThreadId } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as PubSub from "effect/PubSub";
import type * as Scope from "effect/Scope";

import * as BotHandoffService from "./BotHandoffService.ts";
import * as BotStore from "./BotStore.ts";

const at = "2026-01-01T00:00:00.000Z";
const botId = (value: string) => BotId.make(`bot:${value}`);
const threadId = (value: string) => ThreadId.make(`thread:${value}`);

const bot = (value: string): BotRecord => ({
  id: botId(value),
  name: value,
  handle: value,
  rolePrompt: `You are ${value}.`,
  identityHash: "a".repeat(64),
  avatar: { kind: "monogram", value: value.slice(0, 2).toUpperCase(), color: "blue" },
  preferredModelSelection: null,
  defaultRuntimeMode: null,
  assignedProjectIds: [],
  skillNames: [],
  connectedAppIds: [],
  browserProfileId: null,
  mainThreadId: null,
  memoryRoot: `/tmp/${value}`,
  createdAt: at,
  updatedAt: at,
  archivedAt: null,
});

const withService = <A, E>(
  use: Effect.Effect<A, E, BotHandoffService.BotHandoffService | BotStore.BotStore | Scope.Scope>,
) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const directory = yield* fs.makeTempDirectoryScoped({ prefix: "t3-bot-handoff-" });
    const storeLayer = BotStore.layerTest(path.join(directory, "bots.sqlite"));
    return yield* Effect.provide(use, BotHandoffService.layer.pipe(Layer.provideMerge(storeLayer)));
  }).pipe(Effect.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)), Effect.scoped);

it.effect(
  "extractBotMentions finds lowercase deduplicated handles and ignores email addresses",
  () =>
    Effect.sync(() => {
      assert.deepStrictEqual(
        BotHandoffService.extractBotMentions(
          "Ask @Research-Bot, then @research-bot and @qa. Mail a@b.com; end with @z. Ignore @abcdefghijklmnopqrstuvwxyzabcdefg.",
        ),
        ["research-bot", "qa", "z"],
      );
    }),
);

it.effect("rejects self-handoffs and active handoff cycles", () =>
  withService(
    Effect.gen(function* () {
      const store = yield* BotStore.BotStore;
      const service = yield* BotHandoffService.BotHandoffService;
      yield* store.createBot(bot("a"));
      yield* store.createBot(bot("b"));

      const self = yield* Effect.flip(
        service.create({
          fromBotId: botId("a"),
          toHandle: "a",
          sourceThreadId: threadId("source"),
          prompt: "continue",
        }),
      );
      assert.equal(self._tag, "BotHandoffSelfError");

      yield* service.create({
        fromBotId: botId("a"),
        toHandle: "b",
        sourceThreadId: threadId("source"),
        prompt: "continue",
      });
      const cycle = yield* Effect.flip(
        service.create({
          fromBotId: botId("b"),
          toHandle: "a",
          sourceThreadId: threadId("source"),
          prompt: "return",
        }),
      );
      assert.equal(cycle._tag, "BotHandoffCycleError");
    }),
  ),
);

it.effect("tracks parent depth and rejects handoffs beyond the maximum depth", () =>
  withService(
    Effect.gen(function* () {
      const store = yield* BotStore.BotStore;
      const service = yield* BotHandoffService.BotHandoffService;
      for (const name of ["a", "b", "c", "d", "e", "f", "g"]) yield* store.createBot(bot(name));
      const pairs = [
        ["a", "b"],
        ["b", "c"],
        ["c", "d"],
        ["d", "e"],
        ["e", "f"],
      ] as const;
      let sourceThread = threadId("chain-0");
      for (const [index, [from, to]] of pairs.entries()) {
        const handoff = yield* service.create({
          fromBotId: botId(from),
          toHandle: to,
          sourceThreadId: sourceThread,
          prompt: `step ${index}`,
        });
        assert.equal(handoff.depth, index);
        sourceThread = threadId(`chain-${index + 1}`);
        yield* service.start(handoff.id, sourceThread);
      }
      const tooDeep = yield* Effect.flip(
        service.create({
          fromBotId: botId("f"),
          toHandle: "g",
          sourceThreadId: sourceThread,
          prompt: "one more",
        }),
      );
      assert.equal(tooDeep._tag, "BotHandoffDepthError");
    }),
  ),
);

it.effect(
  "starts, completes, fails and cancels durable handoffs without reviving terminal work",
  () =>
    withService(
      Effect.gen(function* () {
        const store = yield* BotStore.BotStore;
        const service = yield* BotHandoffService.BotHandoffService;
        yield* store.createBot(bot("a"));
        yield* store.createBot(bot("b"));
        const created = yield* service.create({
          fromBotId: botId("a"),
          toHandle: "b",
          sourceThreadId: threadId("source"),
          prompt: "continue",
        });
        assert.equal(created.status, "pending");
        assert.isNull(created.targetThreadId);
        const working = yield* service.start(created.id, threadId("target"));
        assert.equal(working.status, "working");
        assert.equal(working.targetThreadId, threadId("target"));
        const completed = yield* service.complete(created.id, { summary: "done" });
        assert.equal(completed.status, "completed");
        assert.equal(completed.summary, "done");
        assert.isNotNull(completed.completedAt);
        assert.deepStrictEqual(yield* service.complete(created.id), completed);
        const failedAfterCompletion = yield* Effect.flip(service.fail(created.id));
        assert.equal(failedAfterCompletion._tag, "BotHandoffStatusError");

        const cancelled = yield* service
          .create({
            fromBotId: botId("a"),
            toBotId: botId("b"),
            sourceThreadId: threadId("source"),
            prompt: "stop",
          })
          .pipe(Effect.flatMap((handoff) => service.cancel(handoff.id)));
        assert.equal(cancelled.status, "cancelled");
      }),
    ),
);

it.effect(
  "counts depth only across active handoffs in the source chain, not completed history or null targets",
  () =>
    withService(
      Effect.gen(function* () {
        const store = yield* BotStore.BotStore;
        const service = yield* BotHandoffService.BotHandoffService;
        for (const name of ["a", "b", "c"]) yield* store.createBot(bot(name));
        const sharedMain = threadId("b-main");

        // Six sequential completed handoffs through b's reused main thread must stay depth 0.
        for (let i = 0; i < 6; i += 1) {
          const incoming = yield* service.create({
            fromBotId: botId("a"),
            toHandle: "b",
            sourceThreadId: threadId(`a-turn-${i}`),
            prompt: `task ${i}`,
          });
          assert.equal(incoming.depth, 0);
          yield* service.start(incoming.id, sharedMain);
          yield* service.complete(incoming.id, { summary: "done" });

          const followUp = yield* service.create({
            fromBotId: botId("b"),
            toHandle: "c",
            sourceThreadId: sharedMain,
            prompt: `followup ${i}`,
          });
          assert.equal(followUp.depth, 0);
          yield* service.complete(followUp.id, { summary: "done" });
        }

        // An unstarted (targetThreadId: null) active handoff to b must not inflate depth on another thread.
        yield* service.create({
          fromBotId: botId("a"),
          toHandle: "b",
          sourceThreadId: threadId("unrelated-a"),
          prompt: "queued",
        });
        const independent = yield* service.create({
          fromBotId: botId("b"),
          toHandle: "c",
          sourceThreadId: threadId("other-b-thread"),
          prompt: "independent",
        });
        assert.equal(independent.depth, 0);
      }),
    ),
);

it.effect("publishes coalesced signals on handoff state changes and stores correlation ids", () =>
  withService(
    Effect.gen(function* () {
      const store = yield* BotStore.BotStore;
      const service = yield* BotHandoffService.BotHandoffService;
      yield* store.createBot(bot("a"));
      yield* store.createBot(bot("b"));

      const subscription = yield* service.subscribeHandoffSignals;
      assert.deepStrictEqual(yield* PubSub.takeUpTo(subscription, 10), []);

      const created = yield* service.create({
        fromBotId: botId("a"),
        toHandle: "b",
        sourceThreadId: threadId("source"),
        prompt: "inspect",
      });
      assert.equal((yield* PubSub.takeUpTo(subscription, 10)).length, 1);
      assert.equal((yield* store.getHandoff(created.id))?.status, "pending");

      const started = yield* service.start(created.id, threadId("target"), {
        targetMessageId: MessageId.make("msg:1"),
        targetRunId: RunId.make("run:1"),
      });
      assert.equal(started.targetMessageId, MessageId.make("msg:1"));
      assert.equal(started.targetRunId, RunId.make("run:1"));
      assert.equal((yield* PubSub.takeUpTo(subscription, 10)).length, 1);
      assert.equal((yield* store.getHandoff(created.id))?.status, "working");

      yield* service.complete(created.id, { summary: "ok" });
      assert.equal((yield* PubSub.takeUpTo(subscription, 10)).length, 1);
      assert.equal((yield* store.getHandoff(created.id))?.status, "completed");

      // Idempotent complete must not publish another signal.
      yield* service.complete(created.id, { summary: "ok" });
      assert.deepStrictEqual(yield* PubSub.takeUpTo(subscription, 10), []);
    }),
  ),
);
