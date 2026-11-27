import * as NodeServices from "@effect/platform-node/NodeServices";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import { assert, it } from "@effect/vitest";
import {
  type BotHandoff,
  type BotInboxItem,
  type BotRecord,
  BotHandoffId,
  BotId,
  BotInboxItemId,
  ThreadId,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as SqlClient from "effect/sql/SqlClient";

import BotsMigration from "../persistence/Migrations/120_Bots.ts";
import * as BotStore from "./BotStore.ts";

const at = "2026-01-01T00:00:00.000Z";
const botId = (value: string) => BotId.make(`bot:${value}`);
const threadId = (value: string) => ThreadId.make(`thread:${value}`);

const bot = (value: string, handle = value): BotRecord => ({
  id: botId(value),
  name: value,
  handle,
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

const inboxItem = (id: string, runtimeRequestId: string | null = null): BotInboxItem => ({
  id: BotInboxItemId.make(`bot-inbox:${id}`),
  botId: botId("a"),
  kind: "user_question",
  status: "pending",
  threadId: threadId("one"),
  projectId: null,
  runtimeRequestId,
  runId: null,
  turnItemId: null,
  handoffId: null,
  title: `Question ${id}`,
  summary: null,
  payloadJson: JSON.stringify({ id }),
  createdAt: at,
  updatedAt: at,
  resolvedAt: null,
});

const handoff = (id: string): BotHandoff => ({
  id: BotHandoffId.make(`bot-handoff:${id}`),
  fromBotId: botId("a"),
  toBotId: botId("b"),
  sourceThreadId: threadId("one"),
  targetThreadId: null,
  prompt: "please continue",
  summary: null,
  status: "pending",
  depth: 0,
  createdAt: at,
  updatedAt: at,
  completedAt: null,
});

const withStore = <A, E>(use: Effect.Effect<A, E, BotStore.BotStore | SqlClient.SqlClient>) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const directory = yield* fs.makeTempDirectoryScoped({ prefix: "t3-bot-store-" });
    const database = NodeSqliteClient.layer({ filename: path.join(directory, "state.sqlite") });
    const migrated = Layer.effectDiscard(BotsMigration);
    return yield* Effect.provide(
      use,
      BotStore.layer.pipe(Layer.provideMerge(migrated), Layer.provideMerge(database)),
    );
  }).pipe(Effect.provide(NodeServices.layer), Effect.scoped);

it.effect("migration creates the bot tables and indexes and bot CRUD round-trips", () =>
  withStore(
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const rows = yield* sql<{ readonly name: string }>`
        SELECT name FROM sqlite_master WHERE name IN (
          'bots', 'bot_inbox_items', 'bot_handoffs', 'bot_router_cursor',
          'bots_handle_active', 'bot_inbox_items_runtime_request_active',
          'bot_inbox_items_bot_status_created', 'bot_inbox_items_thread_runtime_request',
          'bot_handoffs_from_bot', 'bot_handoffs_to_bot', 'bot_handoffs_target_thread'
        )
      `;
      assert.equal(rows.length, 11);
      const inboxForeignKeys = yield* sql<{ readonly table: string; readonly on_delete: string }>`
        PRAGMA foreign_key_list('bot_inbox_items')
      `;
      assert.deepStrictEqual(
        inboxForeignKeys.map((row) => [row.table, row.on_delete]),
        [["bots", "CASCADE"]],
      );
      const handoffForeignKeys = yield* sql<{ readonly table: string; readonly on_delete: string }>`
        PRAGMA foreign_key_list('bot_handoffs')
      `;
      assert.equal(handoffForeignKeys.length, 2);
      assert.isTrue(
        handoffForeignKeys.every((row) => row.table === "bots" && row.on_delete === "CASCADE"),
      );

      const store = yield* BotStore.BotStore;
      const original = bot("a");
      yield* store.createBot(original);
      assert.deepStrictEqual(yield* store.getBot(original.id), original);
      assert.deepStrictEqual(yield* store.getBotByHandle("a"), original);
      const renamed = { ...original, name: "renamed", updatedAt: "2026-01-02T00:00:00.000Z" };
      assert.isTrue(yield* store.updateBot(renamed));
      assert.equal((yield* store.getBot(original.id))?.name, "renamed");
      assert.deepStrictEqual(yield* store.listBots(), [renamed]);
      assert.isTrue(yield* store.deleteBot(original.id));
      assert.isNull(yield* store.getBot(original.id));
    }),
  ),
);

it.effect("active bot handles are unique while archived bots release theirs", () =>
  withStore(
    Effect.gen(function* () {
      const store = yield* BotStore.BotStore;
      const first = bot("first", "shared");
      yield* store.createBot(first);
      const duplicate = yield* Effect.exit(store.createBot(bot("second", "shared")));
      assert.isTrue(Exit.isFailure(duplicate));
      yield* store.updateBot({ ...first, archivedAt: at });
      yield* store.createBot(bot("second", "shared"));
      assert.equal((yield* store.getBotByHandle("shared"))?.id, botId("second"));
    }),
  ),
);

it.effect("inbox upsert is idempotent by id and runtime request identity", () =>
  withStore(
    Effect.gen(function* () {
      const store = yield* BotStore.BotStore;
      yield* store.createBot(bot("a"));
      const first = inboxItem("one", "runtime-request");
      yield* store.upsertInboxItem(first);
      yield* store.upsertInboxItem({
        ...first,
        title: "same database id",
        updatedAt: "2026-01-02T00:00:00.000Z",
      });
      yield* store.upsertInboxItem({
        ...inboxItem("different-id", "runtime-request"),
        title: "same runtime request",
      });
      const items = yield* store.listInboxItems({ botId: botId("a") });
      assert.equal(items.length, 1);
      assert.equal(items[0]?.title, "same runtime request");
      assert.equal(items[0]?.id, first.id);
      assert.equal(
        (yield* store.listInboxItems({ botId: botId("a"), status: "pending" })).length,
        1,
      );
    }),
  ),
);

it.effect("handoffs and router cursor round-trip", () =>
  withStore(
    Effect.gen(function* () {
      const store = yield* BotStore.BotStore;
      yield* store.createBot(bot("a"));
      yield* store.createBot(bot("b"));
      const first = handoff("one");
      yield* store.createHandoff(first);
      assert.deepStrictEqual(yield* store.getHandoff(first.id), first);
      assert.deepStrictEqual(yield* store.listActiveHandoffs, [first]);
      const completed = {
        ...first,
        status: "completed" as const,
        updatedAt: "2026-01-02T00:00:00.000Z",
        completedAt: "2026-01-02T00:00:00.000Z",
      };
      assert.isTrue(yield* store.updateHandoff(completed));
      assert.deepStrictEqual(yield* store.listActiveHandoffs, []);

      assert.equal(yield* store.getRouterCursor("router"), 0);
      assert.equal(yield* store.advanceRouterCursor("router", 41), 41);
      assert.equal(yield* store.advanceRouterCursor("router", 39), 41);
      assert.equal(yield* store.getRouterCursor("router"), 41);
    }),
  ),
);
