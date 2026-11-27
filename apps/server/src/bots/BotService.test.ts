import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import { assert, it } from "@effect/vitest";
import { type BotInboxItem, BotInboxItemId, ThreadId } from "@t3tools/contracts";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Stream from "effect/Stream";

import * as ServerConfig from "../config.ts";
import BotsMigration from "../persistence/Migrations/120_Bots.ts";
import * as BotMemoryService from "./BotMemoryService.ts";
import * as BotService from "./BotService.ts";
import * as BotStore from "./BotStore.ts";

const at = "2026-01-01T00:00:00.000Z";
const threadId = (value: string) => ThreadId.make(`thread:${value}`);

const withService = <A, E, R>(
  use: Effect.Effect<
    A,
    E,
    | BotService.BotService
    | BotStore.BotStore
    | BotMemoryService.BotMemoryService
    | ServerConfig.ServerConfig
    | R
  >,
) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const directory = yield* fs.makeTempDirectoryScoped({ prefix: "t3-bot-service-" });
    const platformLayer = Layer.mergeAll(NodeServices.layer, NodeCrypto.layer);
    const database = NodeSqliteClient.layer({ filename: path.join(directory, "state.sqlite") });
    const migrated = Layer.effectDiscard(BotsMigration);
    const storeLayer = BotStore.layer.pipe(
      Layer.provideMerge(migrated),
      Layer.provideMerge(database),
    );
    const memoryLayer = BotMemoryService.layer.pipe(Layer.provideMerge(platformLayer));
    const configLayer = ServerConfig.ServerConfig.layerTest(
      process.cwd(),
      path.join(directory, "home"),
    ).pipe(Layer.provideMerge(platformLayer));
    const serviceLayer = BotService.layer.pipe(
      Layer.provideMerge(Layer.mergeAll(storeLayer, memoryLayer, configLayer)),
    );
    return yield* Effect.provide(use, serviceLayer);
  }).pipe(Effect.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)), Effect.scoped);

it.effect("creates bots with normalized unique handles and synced identity memory", () =>
  withService(
    Effect.gen(function* () {
      const service = yield* BotService.BotService;
      const memory = yield* BotMemoryService.BotMemoryService;
      const config = yield* ServerConfig.ServerConfig;
      const created = yield* service.create({
        name: "Research Bot",
        title: "Lead researcher",
        description: "Finds things out",
        rolePrompt: "Be careful.",
      });
      assert.equal(created.handle, "research-bot");
      assert.equal(created.avatar.kind, "monogram");
      assert.isTrue(created.memoryRoot.startsWith(config.stateDir));
      assert.equal((yield* memory.readFile(created, "IDENTITY.md"))?.content, "Be careful.");
      assert.equal((yield* memory.readFile(created, "MEMORY.md"))?.content, "");
      assert.isFalse(yield* memory.identityDrift(created));

      const second = yield* service.create({ name: "Research Bot" });
      assert.equal(second.handle, "research-bot-2");

      const updated = yield* service.update({
        id: created.id,
        title: null,
        description: null,
        rolePrompt: "Be very careful.",
      });
      assert.isUndefined(updated.title);
      assert.isUndefined(updated.description);
      assert.notEqual(updated.identityHash, created.identityHash);
      assert.equal((yield* memory.readFile(created, "IDENTITY.md"))?.content, "Be very careful.");
      assert.isFalse(yield* memory.identityDrift(updated));

      const withThread = yield* service.setMainThreadId({
        id: created.id,
        threadId: threadId("main"),
      });
      assert.equal(withThread.mainThreadId, threadId("main"));
    }),
  ),
);

it.effect("rejects explicit handle conflicts and releases handles while archived", () =>
  withService(
    Effect.gen(function* () {
      const service = yield* BotService.BotService;
      const first = yield* service.create({ name: "First", handle: "Shared Handle" });
      assert.equal(first.handle, "shared-handle");
      const conflict = yield* Effect.flip(
        service.create({ name: "Second", handle: "shared-handle" }),
      );
      assert.equal(conflict._tag, "BotHandleTakenError");
      yield* service.archive(first.id);
      const second = yield* service.create({ name: "Second", handle: "shared-handle" });
      assert.equal(second.handle, "shared-handle");
      assert.deepStrictEqual(
        (yield* service.list()).map((bot) => bot.id),
        [second.id],
      );
      assert.equal((yield* service.list({ includeArchived: true })).length, 2);
    }),
  ),
);

it.effect("summarizes pending inbox work into live bot state", () =>
  withService(
    Effect.gen(function* () {
      const service = yield* BotService.BotService;
      const store = yield* BotStore.BotStore;
      const created = yield* service.create({ name: "Operator" });
      const item = (
        id: string,
        kind: BotInboxItem["kind"],
        thread = threadId("work"),
      ): BotInboxItem => ({
        id: BotInboxItemId.make(`bot-inbox:${id}`),
        botId: created.id,
        kind,
        status: "pending",
        threadId: thread,
        projectId: null,
        runtimeRequestId: null,
        runId: null,
        turnItemId: null,
        handoffId: null,
        title: id,
        summary: null,
        payloadJson: null,
        createdAt: at,
        updatedAt: at,
        resolvedAt: null,
      });
      yield* store.upsertInboxItem(item("approval", "permission_approval"));
      yield* store.upsertInboxItem(item("question", "user_question"));
      yield* store.upsertInboxItem(item("other", "pr_update", threadId("other")));
      const summary = yield* service.getSummary({ id: created.id });
      assert.equal(summary?.activity, "needs_approval");
      assert.equal(summary?.pendingApprovalsCount, 1);
      assert.equal(summary?.pendingQuestionsCount, 1);
      assert.equal(summary?.activeThreadsCount, 2);
      assert.equal(summary?.unreadCount, 3);
      assert.isFalse(summary?.identityDrift);
    }),
  ),
);

it.effect("streams the current summaries before live bot writes", () =>
  withService(
    Effect.gen(function* () {
      const service = yield* BotService.BotService;
      const initial = yield* Deferred.make<void>();
      const updated = yield* Deferred.make<void>();
      let sawInitial = false;
      const fiber = yield* Effect.forkChild(
        service.streamBotUpdates().pipe(
          Stream.tap((summaries) => {
            if (!sawInitial && summaries.length === 0) {
              sawInitial = true;
              return Deferred.succeed(initial, undefined);
            }
            return summaries.some((bot) => bot.name === "Renamed")
              ? Deferred.succeed(updated, undefined)
              : Effect.void;
          }),
          Stream.runDrain,
        ),
      );
      yield* Deferred.await(initial);
      const created = yield* service.create({ name: "Original" });
      yield* service.update({ id: created.id, name: "Renamed" });
      yield* Deferred.await(updated);
      yield* Fiber.interrupt(fiber);
    }),
  ),
);
