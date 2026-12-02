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
  ScheduledTaskId,
  ThreadId,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Layer from "effect/Layer";
import * as SqlClient from "effect/sql/SqlClient";

import * as ServerConfig from "../config.ts";
import * as BotDatabase from "./BotDatabase.ts";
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

const withStore = <A, E>(use: Effect.Effect<A, E, BotStore.BotStore | BotDatabase.BotDatabase>) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const directory = yield* fs.makeTempDirectoryScoped({ prefix: "t3-bot-store-" });
    return yield* Effect.provide(use, BotStore.layerTest(path.join(directory, "bots.sqlite")));
  }).pipe(Effect.provide(NodeServices.layer), Effect.scoped);

it.effect("migration creates the bot tables and indexes and bot CRUD round-trips", () =>
  withStore(
    Effect.gen(function* () {
      const sql = yield* BotDatabase.BotDatabase;
      const rows = yield* sql<{ readonly name: string }>`
        SELECT name FROM sqlite_master WHERE name IN (
          'bots', 'bot_inbox_items', 'bot_handoffs', 'bot_router_cursor',
          'bots_handle_active', 'bot_inbox_items_runtime_request_active',
          'bot_inbox_items_bot_status_created', 'bot_inbox_items_thread_runtime_request',
          'bot_inbox_items_pending_summary', 'bot_inbox_items_terminal_runs',
          'bot_handoffs_from_bot', 'bot_handoffs_to_bot', 'bot_handoffs_target_thread',
          'bot_handoffs_status', 'bot_handoffs_working_target'
        )
      `;
      assert.equal(rows.length, 15);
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
      // An identical re-upsert (even with a newer updatedAt) reports no change.
      const unchanged = yield* store.upsertInboxItemIfChanged({
        ...items[0]!,
        updatedAt: "2026-01-03T00:00:00.000Z",
      });
      assert.isNull(unchanged);
      const pendingByIndex = yield* store.findPendingRuntimeRequestInboxItem({
        botId: botId("a"),
        threadId: threadId("one"),
        runtimeRequestId: "runtime-request",
      });
      assert.equal(pendingByIndex?.id, first.id);

      // Archived bots are omitted consistently from listBotSummaryStats({ includeArchived: false }).
      yield* store.createBot({ ...bot("archived"), archivedAt: at });
      yield* store.upsertInboxItem({
        ...inboxItem("archived-fail"),
        botId: botId("archived"),
        kind: "run_failed",
      });
      const activeStats = yield* store.listBotSummaryStats({ includeArchived: false });
      assert.isFalse(activeStats.has(botId("archived")));
      const allStats = yield* store.listBotSummaryStats({ includeArchived: true });
      assert.equal(allStats.get(botId("archived"))?.unreadCount, 1);
      assert.isTrue(allStats.get(botId("archived"))?.hasPendingLatestFailure);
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

it.effect("schedule bot links round-trip through the dedicated bots database", () =>
  withStore(
    Effect.gen(function* () {
      const store = yield* BotStore.BotStore;
      const taskId = ScheduledTaskId.make("task:linked");
      yield* store.setScheduleBotLink(taskId, botId("a"));
      assert.equal((yield* store.listScheduleBotLinks())[0]?.botId, botId("a"));
      yield* store.setScheduleBotLink(taskId, botId("b"));
      assert.deepEqual(
        (yield* store.listScheduleBotLinks()).map((link) => [link.scheduledTaskId, link.botId]),
        [[taskId, botId("b")]],
      );
      yield* store.deleteScheduleBotLink(taskId);
      assert.deepEqual(yield* store.listScheduleBotLinks(), []);

      yield* store.createBot(bot("a"));
      yield* store.createBot(bot("b"));
      const aTask = ScheduledTaskId.make("task:bot-a");
      const bTask = ScheduledTaskId.make("task:bot-b");
      yield* store.setScheduleBotLink(aTask, botId("a"));
      yield* store.setScheduleBotLink(bTask, botId("b"));
      assert.isTrue(yield* store.deleteBot(botId("a")));
      assert.deepEqual(
        (yield* store.listScheduleBotLinks()).map((link) => [link.scheduledTaskId, link.botId]),
        [[bTask, botId("b")]],
      );
    }),
  ),
);

it.effect("copies legacy statev2 bot rows and schedule links once", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const directory = yield* fs.makeTempDirectoryScoped({ prefix: "t3-bot-legacy-copy-" });
    const legacyDbPath = path.join(directory, "statev2.sqlite");
    const legacyBot = bot("legacy", "atlas");
    const linkedTaskId = ScheduledTaskId.make("task:legacy-linked");

    const seedLegacy = Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* sql`CREATE TABLE bots (id TEXT PRIMARY KEY, handle TEXT NOT NULL, payload_json TEXT NOT NULL, archived_at TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL)`;
      yield* sql`CREATE TABLE bot_inbox_items (id TEXT PRIMARY KEY, bot_id TEXT NOT NULL, kind TEXT NOT NULL, status TEXT NOT NULL, thread_id TEXT NOT NULL, runtime_request_id TEXT, run_id TEXT, handoff_id TEXT, payload_json TEXT NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL, resolved_at TEXT)`;
      yield* sql`CREATE TABLE bot_handoffs (id TEXT PRIMARY KEY, from_bot_id TEXT NOT NULL, to_bot_id TEXT NOT NULL, source_thread_id TEXT NOT NULL, target_thread_id TEXT, status TEXT NOT NULL, depth INTEGER NOT NULL, payload_json TEXT NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL, completed_at TEXT)`;
      yield* sql`CREATE TABLE bot_router_cursor (key TEXT PRIMARY KEY, last_sequence INTEGER NOT NULL, updated_at TEXT NOT NULL)`;
      yield* sql`CREATE TABLE scheduled_tasks (task_id TEXT PRIMARY KEY, managed_by_bot_id TEXT)`;
      yield* sql`INSERT INTO bots VALUES (${legacyBot.id}, ${legacyBot.handle}, ${JSON.stringify(legacyBot)}, null, ${legacyBot.createdAt}, ${legacyBot.updatedAt})`;
      yield* sql`INSERT INTO bot_router_cursor VALUES ('router', 42, ${at})`;
      yield* sql`INSERT INTO scheduled_tasks VALUES (${linkedTaskId}, ${legacyBot.id})`;
    });
    yield* seedLegacy.pipe(Effect.provide(NodeSqliteClient.layer({ filename: legacyDbPath })));

    const botsDbPath = path.join(directory, "bots.sqlite");
    yield* Effect.gen(function* () {
      const store = yield* BotStore.BotStore;
      const config = yield* ServerConfig.ServerConfig;
      assert.deepEqual(yield* store.getBot(legacyBot.id), {
        ...legacyBot,
        memoryRoot: path.join(config.stateDir, "bots", legacyBot.id),
      });
      assert.equal(yield* store.getRouterCursor("router"), 42);
      assert.deepEqual(
        (yield* store.listScheduleBotLinks()).map((link) => [link.scheduledTaskId, link.botId]),
        [[linkedTaskId, legacyBot.id]],
      );
    }).pipe(
      Effect.provide(
        BotStore.layer.pipe(
          Layer.provideMerge(
            BotDatabase.layer({ filename: botsDbPath, legacyStateDbPath: legacyDbPath }),
          ),
          Layer.provideMerge(ServerConfig.ServerConfig.layerTest(process.cwd(), directory)),
        ),
      ),
    );
    yield* Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const tables = yield* sql<{ readonly name: string }>`
        SELECT name FROM sqlite_schema WHERE type = 'table' ORDER BY name
      `;
      assert.deepEqual(
        tables.map((row) => row.name),
        ["scheduled_tasks"],
      );
      const columns = yield* sql<{ readonly name: string }>`PRAGMA table_info(scheduled_tasks)`;
      assert.deepEqual(
        columns.map((column) => column.name),
        ["task_id"],
      );
    }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: legacyDbPath })));
  }).pipe(Effect.provide(NodeServices.layer)),
);

it.effect("keeps legacy statev2 bot tables whose rows bots.sqlite does not hold", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const directory = yield* fs.makeTempDirectoryScoped({ prefix: "t3-bot-legacy-keep-" });
    const legacyDbPath = path.join(directory, "statev2.sqlite");
    const botsDbPath = path.join(directory, "bots.sqlite");
    const legacyBot = bot("legacy", "atlas");
    const withStore = <A, E>(
      effect: Effect.Effect<A, E, BotStore.BotStore>,
      legacyStateDbPath?: string,
    ) =>
      effect.pipe(
        Effect.provide(
          BotStore.layer.pipe(
            Layer.provideMerge(BotDatabase.layer({ filename: botsDbPath, legacyStateDbPath })),
            Layer.provideMerge(ServerConfig.ServerConfig.layerTest(process.cwd(), directory)),
          ),
        ),
      );
    // bots.sqlite already holds a bot of its own, so the legacy rows are never copied in.
    yield* withStore(
      Effect.flatMap(BotStore.BotStore, (store) => store.createBot(bot("current", "scout"))),
    );
    yield* SqlClient.SqlClient.pipe(
      Effect.flatMap((sql) => sql`PRAGMA user_version = 0`),
      Effect.provide(NodeSqliteClient.layer({ filename: botsDbPath })),
    );
    yield* Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* sql`CREATE TABLE bots (id TEXT PRIMARY KEY, handle TEXT NOT NULL, payload_json TEXT NOT NULL, archived_at TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL)`;
      yield* sql`INSERT INTO bots VALUES (${legacyBot.id}, ${legacyBot.handle}, ${JSON.stringify(legacyBot)}, null, ${legacyBot.createdAt}, ${legacyBot.updatedAt})`;
    }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: legacyDbPath })));
    yield* withStore(Effect.void, legacyDbPath);
    const legacyIds = yield* SqlClient.SqlClient.pipe(
      Effect.flatMap((sql) => sql<{ readonly id: string }>`SELECT id FROM bots`),
      Effect.provide(NodeSqliteClient.layer({ filename: legacyDbPath })),
    );
    assert.deepEqual(
      legacyIds.map((row) => row.id),
      [legacyBot.id],
    );
    const version = yield* SqlClient.SqlClient.pipe(
      Effect.flatMap((sql) => sql<{ readonly user_version: number }>`PRAGMA user_version`),
      Effect.provide(NodeSqliteClient.layer({ filename: botsDbPath })),
    );
    assert.equal(Number(version[0]?.user_version), 1);
  }).pipe(Effect.provide(NodeServices.layer)),
);

it.effect("dates earlier bot creations from their bots, so only recent ones count", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const directory = yield* fs.makeTempDirectoryScoped({ prefix: "t3-bot-creations-" });
    const filename = path.join(directory, "bots.sqlite");
    yield* Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* sql`
        CREATE TABLE bots (
          id TEXT PRIMARY KEY, handle TEXT NOT NULL, payload_json TEXT NOT NULL,
          archived_at TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL
        )
      `;
      yield* sql`CREATE TABLE bot_factory_creations (bot_id TEXT PRIMARY KEY, thread_id TEXT NOT NULL)`;
      yield* sql`
        INSERT INTO bots VALUES
          ('bot:recent', 'recent', '{}', NULL, '2026-01-01T11:30:00.000Z', '2026-01-01T11:30:00.000Z'),
          ('bot:archived', 'archived', '{}', '2026-01-01T11:45:00.000Z', '2026-01-01T11:40:00.000Z', '2026-01-01T11:45:00.000Z'),
          ('bot:old', 'old', '{}', NULL, '2025-12-30T00:00:00.000Z', '2025-12-30T00:00:00.000Z')
      `;
      yield* sql`
        INSERT INTO bot_factory_creations VALUES
          ('bot:recent', 'thread:hatch'), ('bot:archived', 'thread:hatch'),
          ('bot:old', 'thread:hatch'), ('bot:deleted', 'thread:hatch')
      `;
    }).pipe(Effect.provide(NodeSqliteClient.layer({ filename })));

    const counts = yield* Effect.gen(function* () {
      const store = yield* BotStore.BotStore;
      return yield* store.countFactoryCreations(threadId("hatch"), "2026-01-01T12:00:00.000Z");
    }).pipe(
      Effect.provide(
        BotStore.layer.pipe(
          Layer.provideMerge(BotDatabase.layer({ filename })),
          Layer.provideMerge(ServerConfig.ServerConfig.layerTest(process.cwd(), directory)),
        ),
      ),
    );
    assert.deepEqual(counts, { fleet: 3, burst: 2, daily: 2 });
  }).pipe(Effect.provide(NodeServices.layer)),
);
