import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import { assert, it } from "@effect/vitest";
import { type BotRecord, BotId, ThreadId } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";

import BotsMigration from "../persistence/Migrations/120_Bots.ts";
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
  use: Effect.Effect<A, E, BotHandoffService.BotHandoffService | BotStore.BotStore>,
) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const directory = yield* fs.makeTempDirectoryScoped({ prefix: "t3-bot-handoff-" });
    const database = NodeSqliteClient.layer({ filename: path.join(directory, "state.sqlite") });
    const migrated = Layer.effectDiscard(BotsMigration);
    const storeLayer = BotStore.layer.pipe(
      Layer.provideMerge(migrated),
      Layer.provideMerge(database),
    );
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
