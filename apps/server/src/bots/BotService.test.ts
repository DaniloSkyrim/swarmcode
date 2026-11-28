import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import {
  type BotHandoff,
  BotHandoffId,
  type BotId,
  type BotInboxItem,
  BotInboxItemId,
  ProviderInstanceId,
  ThreadId,
} from "@t3tools/contracts";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Stream from "effect/Stream";

import * as ServerConfig from "../config.ts";
import * as BotDatabase from "./BotDatabase.ts";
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
    const memoryLayer = BotMemoryService.layer.pipe(Layer.provideMerge(platformLayer));
    const configLayer = ServerConfig.ServerConfig.layerTest(
      process.cwd(),
      path.join(directory, "home"),
    ).pipe(Layer.provideMerge(platformLayer));
    const storeLayer = BotStore.layer.pipe(
      Layer.provide(BotDatabase.layerConfig),
      Layer.provide(configLayer),
    );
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

it.effect("uses the active memory directory for bots copied from legacy state", () =>
  withService(
    Effect.gen(function* () {
      const service = yield* BotService.BotService;
      const store = yield* BotStore.BotStore;
      const memory = yield* BotMemoryService.BotMemoryService;
      const config = yield* ServerConfig.ServerConfig;
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const home = yield* fs.makeTempDirectoryScoped({ prefix: "t3-bot-legacy-home-" });
      const created = yield* service.create({ name: "Atlas", rolePrompt: "Triage daily." });
      const activeRoot = path.join(config.stateDir, "bots", created.id);
      const legacyRoot = path.join(home, ".t3-bots", "userdata", "bots", created.id);
      yield* memory.writeFile(created, { relativePath: "MEMORY.md", content: "active memory" });
      const legacy = { ...created, memoryRoot: legacyRoot };
      yield* memory.writeFile(legacy, { relativePath: "MEMORY.md", content: "legacy memory" });
      yield* store.updateBot(legacy);

      const bot = yield* service.get({ id: created.id });
      assert.isNotNull(bot);
      assert.equal(bot.memoryRoot, activeRoot);
      assert.equal((yield* service.list())[0]?.memoryRoot, activeRoot);
      const summary = yield* service.getSummary({ id: created.id });
      assert.equal(summary?.memoryRoot, activeRoot);
      assert.isFalse(summary?.identityDrift);
      assert.equal((yield* memory.readFile(bot, "MEMORY.md"))?.content, "active memory");

      yield* service.update({ id: created.id, rolePrompt: "Updated triage instructions." });
      assert.equal(
        (yield* memory.readFile(bot, "IDENTITY.md"))?.content,
        "Updated triage instructions.",
      );
      assert.isNull(yield* memory.readFile(legacy, "IDENTITY.md"));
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
      // Only blocked work is active: the unread PR update thread is history, not work.
      assert.equal(summary?.activeThreadsCount, 1);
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

const inboxItem = (
  botId: BotId,
  id: string,
  kind: BotInboxItem["kind"],
  options: { readonly createdAt?: string; readonly thread?: ThreadId } = {},
): BotInboxItem => ({
  id: BotInboxItemId.make(`bot-inbox:${id}`),
  botId,
  kind,
  status: "pending",
  threadId: options.thread ?? threadId("work"),
  projectId: null,
  runtimeRequestId: null,
  runId: null,
  turnItemId: null,
  handoffId: null,
  title: id,
  summary: null,
  payloadJson: null,
  createdAt: options.createdAt ?? at,
  updatedAt: options.createdAt ?? at,
  resolvedAt: null,
});

it.effect("treats unread completed runs as idle, not working", () =>
  withService(
    Effect.gen(function* () {
      const service = yield* BotService.BotService;
      const store = yield* BotStore.BotStore;
      const created = yield* service.create({ name: "Sentinel" });
      yield* store.upsertInboxItem(inboxItem(created.id, "done-1", "run_completed"));
      yield* store.upsertInboxItem(
        inboxItem(created.id, "done-2", "run_completed", {
          createdAt: "2026-01-02T00:00:00.000Z",
          thread: threadId("other"),
        }),
      );
      const summary = yield* service.getSummary({ id: created.id });
      assert.equal(summary?.activity, "idle");
      assert.equal(summary?.activeThreadsCount, 0);
      assert.equal(summary?.unreadCount, 2);
    }),
  ),
);

it.effect("recovers from an old failed run once a later run completes", () =>
  withService(
    Effect.gen(function* () {
      const service = yield* BotService.BotService;
      const store = yield* BotStore.BotStore;
      const created = yield* service.create({ name: "Atlas" });
      yield* store.upsertInboxItem(
        inboxItem(created.id, "failed", "run_failed", { createdAt: "2026-01-01T00:00:00.000Z" }),
      );
      assert.equal((yield* service.getSummary({ id: created.id }))?.activity, "error");

      yield* store.upsertInboxItem(
        inboxItem(created.id, "done", "run_completed", { createdAt: "2026-01-02T00:00:00.000Z" }),
      );
      assert.equal((yield* service.getSummary({ id: created.id }))?.activity, "idle");

      yield* store.upsertInboxItem(
        inboxItem(created.id, "failed-again", "run_failed", {
          createdAt: "2026-01-03T00:00:00.000Z",
        }),
      );
      assert.equal((yield* service.getSummary({ id: created.id }))?.activity, "error");

      // Reading the latest failure clears the error even though it stays the latest run.
      yield* store.updateInboxItemStatus(BotInboxItemId.make("bot-inbox:failed-again"), "resolved");
      assert.equal((yield* service.getSummary({ id: created.id }))?.activity, "idle");
    }),
  ),
);

it.effect("shows working only while a handoff runs for the bot", () =>
  withService(
    Effect.gen(function* () {
      const service = yield* BotService.BotService;
      const store = yield* BotStore.BotStore;
      const from = yield* service.create({ name: "Lead" });
      const to = yield* service.create({ name: "Helper" });
      const handoff: BotHandoff = {
        id: BotHandoffId.make("bot-handoff:1"),
        fromBotId: from.id,
        toBotId: to.id,
        sourceThreadId: threadId("source"),
        targetThreadId: threadId("target"),
        prompt: "Please help",
        summary: null,
        status: "working",
        depth: 1,
        createdAt: at,
        updatedAt: at,
        completedAt: null,
      };
      yield* store.createHandoff(handoff);
      const helper = yield* service.getSummary({ id: to.id });
      assert.equal(helper?.activity, "working");
      assert.equal(helper?.activeThreadsCount, 1);
      assert.equal((yield* service.getSummary({ id: from.id }))?.activity, "idle");

      yield* store.updateHandoff({ ...handoff, status: "completed", completedAt: at });
      assert.equal((yield* service.getSummary({ id: to.id }))?.activity, "idle");

      // A blocked request still outranks running work.
      yield* store.createHandoff({ ...handoff, id: BotHandoffId.make("bot-handoff:2") });
      yield* store.upsertInboxItem(inboxItem(to.id, "approval", "permission_approval"));
      assert.equal((yield* service.getSummary({ id: to.id }))?.activity, "needs_approval");
    }),
  ),
);

it.effect("persists the global bot settings in the bots database", () =>
  withService(
    Effect.gen(function* () {
      const service = yield* BotService.BotService;
      assert.deepStrictEqual(yield* service.getSettings, { defaultModelSelection: null });
      const selection = {
        instanceId: ProviderInstanceId.make("codex"),
        model: "gpt-5",
        options: [{ id: "reasoningEffort", value: "high" }],
      };
      const saved = yield* service.updateSettings({ defaultModelSelection: selection });
      assert.deepStrictEqual(saved.defaultModelSelection, selection);
      assert.deepStrictEqual((yield* service.getSettings).defaultModelSelection, selection);
      yield* service.updateSettings({ defaultModelSelection: null });
      assert.deepStrictEqual(yield* service.getSettings, { defaultModelSelection: null });
    }),
  ),
);
