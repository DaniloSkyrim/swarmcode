import * as NodeServices from "@effect/platform-node/NodeServices";
import { describe, expect, it } from "@effect/vitest";
import { BotId, ThreadId } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";

import * as AgyBotThreadRegistry from "./AgyBotThreadRegistry.ts";
import * as AgyDatabase from "./AgyDatabase.ts";

const BOT_A = BotId.make("bot:chief-1");
const BOT_B = BotId.make("bot:qa-2");
const THREAD_1 = ThreadId.make("thread:swarm-member-1");
const THREAD_2 = ThreadId.make("thread:swarm-member-2");
const THREAD_3 = ThreadId.make("thread:swarm-member-3");
const THREAD_4 = ThreadId.make("thread:swarm-member-4");
const THREAD_MISSING = ThreadId.make("thread:missing");

const makeTestLayer = () =>
  AgyBotThreadRegistry.layer.pipe(
    Layer.provideMerge(AgyDatabase.layerMemory.pipe(Layer.provide(NodeServices.layer))),
  );

describe("AgyBotThreadRegistry", () => {
  it.effect(
    "registers recruited persistent bots and stateless swarm workers with readOnly flags",
    () =>
      Effect.gen(function* () {
        const registry = yield* AgyBotThreadRegistry.AgyBotThreadRegistry;

        expect(yield* registry.getBinding(THREAD_MISSING)).toBeNull();
        expect(yield* registry.isReadOnly(THREAD_MISSING)).toBe(false);

        const recruited = yield* registry.register({
          threadId: THREAD_1,
          botId: BOT_A,
          swarmId: "swarm-1",
          memberName: "chief-1",
          readOnly: false,
          createdAt: "2026-12-07T10:00:00.000Z",
        });
        expect(recruited).toEqual({
          threadId: THREAD_1,
          botId: BOT_A,
          swarmId: "swarm-1",
          memberName: "chief-1",
          readOnly: false,
          createdAt: "2026-12-07T10:00:00.000Z",
        });
        expect(yield* registry.getBinding(THREAD_1)).toEqual(recruited);
        expect(yield* registry.isReadOnly(THREAD_1)).toBe(false);

        const statelessRo = yield* registry.register({
          threadId: THREAD_2,
          botId: null,
          swarmId: "swarm-1",
          memberName: "auditor",
          readOnly: true,
          createdAt: "2026-12-07T10:01:00.000Z",
        });
        expect(statelessRo).toEqual({
          threadId: THREAD_2,
          botId: null,
          swarmId: "swarm-1",
          memberName: "auditor",
          readOnly: true,
          createdAt: "2026-12-07T10:01:00.000Z",
        });
        expect(yield* registry.isReadOnly(THREAD_2)).toBe(true);

        const statelessRw = yield* registry.register({
          threadId: THREAD_3,
          swarmId: "swarm-1",
          memberName: "builder",
          readOnly: false,
          createdAt: "2026-12-07T10:02:00.000Z",
        });
        expect(statelessRw.botId).toBeNull();
        expect(statelessRw.readOnly).toBe(false);
        expect(yield* registry.isReadOnly(THREAD_3)).toBe(false);
      }).pipe(Effect.provide(makeTestLayer())),
  );

  it.effect(
    "performs idempotent upserts: preserves botId when omitted, overwrites on new botId, and clears on explicit null",
    () =>
      Effect.gen(function* () {
        const registry = yield* AgyBotThreadRegistry.AgyBotThreadRegistry;

        const initial = yield* registry.register({
          threadId: THREAD_1,
          botId: BOT_A,
          swarmId: "swarm-1",
          memberName: "worker-1",
          readOnly: false,
          createdAt: "2026-12-07T11:00:00.000Z",
        });
        expect(initial.botId).toBe(BOT_A);

        // Omitting botId preserves existing bot_id and created_at while updating swarm/member/readOnly.
        const updatedPreserve = yield* registry.register({
          threadId: THREAD_1,
          swarmId: "swarm-1",
          memberName: "worker-1-renamed",
          readOnly: true,
          createdAt: "2026-12-07T11:05:00.000Z",
        });
        expect(updatedPreserve).toEqual({
          threadId: THREAD_1,
          botId: BOT_A,
          swarmId: "swarm-1",
          memberName: "worker-1-renamed",
          readOnly: true,
          createdAt: "2026-12-07T11:00:00.000Z",
        });
        expect(yield* registry.isReadOnly(THREAD_1)).toBe(true);

        // Passing a new botId explicitly overwrites bot_id.
        const reassigned = yield* registry.register({
          threadId: THREAD_1,
          botId: BOT_B,
          swarmId: "swarm-2",
          memberName: "qa-worker",
          readOnly: false,
        });
        expect(reassigned.botId).toBe(BOT_B);
        expect(reassigned.swarmId).toBe("swarm-2");
        expect(reassigned.memberName).toBe("qa-worker");
        expect(reassigned.readOnly).toBe(false);
        expect(reassigned.createdAt).toBe("2026-12-07T11:00:00.000Z");

        // Passing explicit null clears bot_id cleanly.
        const cleared = yield* registry.register({
          threadId: THREAD_1,
          botId: null,
          swarmId: "swarm-2",
          memberName: "qa-worker",
          readOnly: true,
        });
        expect(cleared.botId).toBeNull();
        expect(cleared.readOnly).toBe(true);
        expect(yield* registry.getBinding(THREAD_1)).toEqual(cleared);
      }).pipe(Effect.provide(makeTestLayer())),
  );

  it.effect(
    "lists bindings by swarm/bot, deduplicates active swarm IDs, toggles readOnly, and unregisters cleanly",
    () =>
      Effect.gen(function* () {
        const registry = yield* AgyBotThreadRegistry.AgyBotThreadRegistry;

        yield* registry.register({
          threadId: THREAD_1,
          botId: BOT_A,
          swarmId: "swarm-b",
          memberName: "chief-1",
          readOnly: false,
          createdAt: "2026-12-07T12:00:00.000Z",
        });
        yield* registry.register({
          threadId: THREAD_2,
          botId: BOT_A,
          swarmId: "swarm-a",
          memberName: "chief-2",
          readOnly: true,
          createdAt: "2026-12-07T12:01:00.000Z",
        });
        yield* registry.register({
          threadId: THREAD_3,
          botId: BOT_A,
          swarmId: "swarm-a",
          memberName: "chief-3",
          readOnly: false,
          createdAt: "2026-12-07T12:02:00.000Z",
        });
        yield* registry.register({
          threadId: THREAD_4,
          botId: null,
          swarmId: "swarm-a",
          memberName: "stateless-1",
          readOnly: true,
          createdAt: "2026-12-07T12:03:00.000Z",
        });

        const swarmABindings = yield* registry.listBySwarm("swarm-a");
        expect(swarmABindings.map((b) => b.threadId)).toEqual([THREAD_2, THREAD_3, THREAD_4]);

        const botABindings = yield* registry.listByBot(BOT_A);
        expect(botABindings.map((b) => b.threadId)).toEqual([THREAD_1, THREAD_2, THREAD_3]);
        expect(yield* registry.listByBot(BOT_B)).toEqual([]);

        const activeSwarms = yield* registry.listActiveSwarmIdsForBot(BOT_A);
        expect(activeSwarms).toEqual(["swarm-a", "swarm-b"]);
        expect(yield* registry.listActiveSwarmIdsForBot(BOT_B)).toEqual([]);

        // setReadOnly toggles existing rows and returns false for unknown threads.
        expect(yield* registry.setReadOnly(THREAD_MISSING, true)).toBe(false);
        expect(yield* registry.setReadOnly(THREAD_1, true)).toBe(true);
        expect(yield* registry.isReadOnly(THREAD_1)).toBe(true);
        expect(yield* registry.setReadOnly(THREAD_1, false)).toBe(true);
        expect(yield* registry.isReadOnly(THREAD_1)).toBe(false);

        // unregister removes one binding and returns false on repeat.
        expect(yield* registry.unregister(THREAD_MISSING)).toBe(false);
        expect(yield* registry.unregister(THREAD_2)).toBe(true);
        expect(yield* registry.unregister(THREAD_2)).toBe(false);
        expect(yield* registry.getBinding(THREAD_2)).toBeNull();
        expect((yield* registry.listBySwarm("swarm-a")).map((b) => b.threadId)).toEqual([
          THREAD_3,
          THREAD_4,
        ]);

        // unregisterBySwarm removes all remaining rows for swarm-a without touching swarm-b.
        expect(yield* registry.unregisterBySwarm("swarm-nonexistent")).toBe(0);
        expect(yield* registry.unregisterBySwarm("swarm-a")).toBe(2);
        expect(yield* registry.listBySwarm("swarm-a")).toEqual([]);
        expect(yield* registry.listActiveSwarmIdsForBot(BOT_A)).toEqual(["swarm-b"]);
        expect((yield* registry.listBySwarm("swarm-b")).map((b) => b.threadId)).toEqual([THREAD_1]);
      }).pipe(Effect.provide(makeTestLayer())),
  );

  it.effect("rejects blank swarmId or memberName with AgyBotThreadRegistryError", () =>
    Effect.gen(function* () {
      const registry = yield* AgyBotThreadRegistry.AgyBotThreadRegistry;

      const emptySwarm = yield* Effect.result(
        registry.register({
          threadId: THREAD_1,
          botId: BOT_A,
          swarmId: "   ",
          memberName: "worker-1",
          readOnly: false,
        }),
      );
      expect(emptySwarm._tag).toBe("Failure");

      const emptyMember = yield* Effect.result(
        registry.register({
          threadId: THREAD_1,
          botId: BOT_A,
          swarmId: "swarm-1",
          memberName: "",
          readOnly: false,
        }),
      );
      expect(emptyMember._tag).toBe("Failure");
    }).pipe(Effect.provide(makeTestLayer())),
  );

  it.effect("persists bindings across separate AgyDatabase connections on disk", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const tmpDir = yield* fs.makeTempDirectoryScoped({ prefix: "agy-thread-reg-" });
        const dbFile = path.join(tmpDir, "agy.sqlite");

        const makeDiskLayer = () =>
          AgyBotThreadRegistry.layer.pipe(
            Layer.provideMerge(
              AgyDatabase.layer({ filename: dbFile }).pipe(Layer.provide(NodeServices.layer)),
            ),
          );

        yield* Effect.gen(function* () {
          const registry = yield* AgyBotThreadRegistry.AgyBotThreadRegistry;
          yield* registry.register({
            threadId: THREAD_1,
            botId: BOT_A,
            swarmId: "swarm-disk-1",
            memberName: "chief-1",
            readOnly: true,
            createdAt: "2026-12-07T14:00:00.000Z",
          });
        }).pipe(Effect.provide(makeDiskLayer()));

        const persisted = yield* Effect.gen(function* () {
          const registry = yield* AgyBotThreadRegistry.AgyBotThreadRegistry;
          const binding = yield* registry.getBinding(THREAD_1);
          const readOnly = yield* registry.isReadOnly(THREAD_1);
          const swarms = yield* registry.listActiveSwarmIdsForBot(BOT_A);
          return { binding, readOnly, swarms };
        }).pipe(Effect.provide(makeDiskLayer()));

        expect(persisted.binding).toEqual({
          threadId: THREAD_1,
          botId: BOT_A,
          swarmId: "swarm-disk-1",
          memberName: "chief-1",
          readOnly: true,
          createdAt: "2026-12-07T14:00:00.000Z",
        });
        expect(persisted.readOnly).toBe(true);
        expect(persisted.swarms).toEqual(["swarm-disk-1"]);
      }),
    ).pipe(Effect.provide(NodeServices.layer)),
  );
});
