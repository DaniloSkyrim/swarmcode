import type { BotId } from "@t3tools/contracts";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";

import * as ServerConfig from "../config.ts";

export const AGY_SCHEMA_VERSION = 2;

const MAX_FTS_QUERY_TOKENS = 16;

export interface AgyDatabaseOptions {
  readonly filename: string;
}

export interface AgyBotArchiveCleanupResult {
  readonly pausedTriggerCount: number;
}

export interface AgyBotUnarchiveCleanupResult {
  readonly restoredTriggerCount: number;
}

export interface AgyBotDeleteCleanupResult {
  readonly deletedTriggers: number;
  readonly deletedSpaceMemberships: number;
  readonly deletedNeedsYouItems: number;
  readonly deletedProfiles: number;
  readonly deletedMemories: number;
  readonly deletedPlaybookVersions: number;
  readonly deletedSwarmThreads: number;
  readonly deletedBudgetUsageRows: number;
  readonly deletedRunUsageRows: number;
}

export class AgyDatabaseError extends Schema.TaggedError<
  AgyDatabaseError,
  { readonly brand: unique symbol }
>()("AgyDatabaseError", {
  operation: Schema.String,
  cause: Schema.Defect(),
}) {
  override get message(): string {
    return "An agy database operation failed.";
  }
}

/**
 * Sanitizes arbitrary user search input into a safe SQLite FTS5 prefix MATCH expression.
 * Strips operators/punctuation that would otherwise raise FTS5 syntax or column errors.
 */
export function sanitizeFtsQuery(raw: string): string | null {
  const matches = raw.match(/[\p{L}\p{N}]+/gu);
  if (matches === null || matches.length === 0) return null;
  const tokens: Array<string> = [];
  for (const token of matches) {
    if (tokens.length >= MAX_FTS_QUERY_TOKENS) break;
    const escaped = token.replaceAll('"', '""');
    tokens.push(`"${escaped}"*`);
  }
  return tokens.length === 0 ? null : tokens.join(" ");
}

/**
 * Dedicated Swarmcode fork SQLite database (`<stateDir>/agy/agy.sqlite`).
 * Keeps upstream `statev2.sqlite` and R3 `bots.sqlite` schemas completely untouched.
 */
export class AgyDatabase extends Context.Service<
  AgyDatabase,
  {
    readonly sql: SqlClient.SqlClient;
    readonly filename: string;
    readonly schemaVersion: number;
    readonly withTransaction: SqlClient.SqlClient["withTransaction"];
    readonly archiveBotData: (
      botId: BotId,
    ) => Effect.Effect<AgyBotArchiveCleanupResult, AgyDatabaseError>;
    readonly unarchiveBotData: (
      botId: BotId,
    ) => Effect.Effect<AgyBotUnarchiveCleanupResult, AgyDatabaseError>;
    readonly deleteBotData: (
      botId: BotId,
    ) => Effect.Effect<AgyBotDeleteCleanupResult, AgyDatabaseError>;
  }
>()("t3/agy/AgyDatabase") {}

const countOf = (rows: ReadonlyArray<{ readonly count: number | bigint }>): number =>
  Number(rows[0]?.count ?? 0);

const bootstrapSchema = Effect.fn("AgyDatabase.bootstrapSchema")(function* (
  sql: SqlClient.SqlClient,
) {
  yield* sql`PRAGMA busy_timeout = 5000`;
  yield* sql`PRAGMA foreign_keys = ON`;
  yield* sql`PRAGMA journal_mode = WAL`;
  yield* sql`PRAGMA synchronous = NORMAL`;
  yield* sql`PRAGMA temp_store = MEMORY`;
  // Ensures INSERT OR REPLACE also fires AFTER DELETE triggers so external-content FTS5 never drifts.
  yield* sql`PRAGMA recursive_triggers = ON`;

  yield* sql`
    CREATE TABLE IF NOT EXISTS agy_schema_meta (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL,
      updated_at TEXT NOT NULL
    )
  `;

  yield* sql`
    CREATE TABLE IF NOT EXISTS agy_bot_profiles (
      bot_id TEXT PRIMARY KEY,
      archetype_id TEXT,
      paused INTEGER NOT NULL DEFAULT 0,
      profile_json TEXT NOT NULL,
      updated_at TEXT NOT NULL
    )
  `;

  yield* sql`
    CREATE TABLE IF NOT EXISTS agy_bot_memory_entries (
      id TEXT PRIMARY KEY,
      bot_id TEXT NOT NULL,
      category TEXT NOT NULL,
      title TEXT NOT NULL,
      content TEXT NOT NULL,
      pinned INTEGER NOT NULL DEFAULT 0,
      tags_json TEXT NOT NULL DEFAULT '[]',
      source TEXT NOT NULL,
      source_ref_json TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      archived_at TEXT
    )
  `;
  yield* sql`
    CREATE INDEX IF NOT EXISTS idx_agy_bot_memory_entries_lookup
      ON agy_bot_memory_entries (bot_id, archived_at, pinned DESC, updated_at DESC)
  `;
  yield* sql`
    CREATE VIRTUAL TABLE IF NOT EXISTS agy_bot_memory_fts USING fts5(
      title,
      content,
      tags_json,
      content='agy_bot_memory_entries',
      content_rowid='rowid',
      tokenize='unicode61 remove_diacritics 2'
    )
  `;
  yield* sql`
    CREATE TRIGGER IF NOT EXISTS agy_bot_memory_fts_ai
    AFTER INSERT ON agy_bot_memory_entries
    BEGIN
      INSERT INTO agy_bot_memory_fts(rowid, title, content, tags_json)
      VALUES (new.rowid, new.title, new.content, new.tags_json);
    END
  `;
  yield* sql`
    CREATE TRIGGER IF NOT EXISTS agy_bot_memory_fts_ad
    AFTER DELETE ON agy_bot_memory_entries
    BEGIN
      INSERT INTO agy_bot_memory_fts(agy_bot_memory_fts, rowid, title, content, tags_json)
      VALUES ('delete', old.rowid, old.title, old.content, old.tags_json);
    END
  `;
  yield* sql`
    CREATE TRIGGER IF NOT EXISTS agy_bot_memory_fts_au
    AFTER UPDATE OF title, content, tags_json ON agy_bot_memory_entries
    BEGIN
      INSERT INTO agy_bot_memory_fts(agy_bot_memory_fts, rowid, title, content, tags_json)
      VALUES ('delete', old.rowid, old.title, old.content, old.tags_json);
      INSERT INTO agy_bot_memory_fts(rowid, title, content, tags_json)
      VALUES (new.rowid, new.title, new.content, new.tags_json);
    END
  `;

  yield* sql`
    CREATE TABLE IF NOT EXISTS agy_playbook_versions (
      id TEXT PRIMARY KEY,
      bot_id TEXT NOT NULL,
      playbook_slug TEXT NOT NULL,
      version INTEGER NOT NULL,
      title TEXT NOT NULL,
      description TEXT,
      content TEXT NOT NULL,
      steps_json TEXT,
      change_note TEXT,
      created_by TEXT NOT NULL,
      created_at TEXT NOT NULL,
      UNIQUE(bot_id, playbook_slug, version)
    )
  `;
  yield* sql`
    CREATE INDEX IF NOT EXISTS idx_agy_playbook_versions_bot
      ON agy_playbook_versions (bot_id, playbook_slug, version DESC)
  `;

  yield* sql`
    CREATE TABLE IF NOT EXISTS agy_bot_triggers (
      id TEXT PRIMARY KEY,
      bot_id TEXT NOT NULL,
      name TEXT NOT NULL,
      kind TEXT NOT NULL,
      enabled INTEGER NOT NULL DEFAULT 1,
      paused_by_archive INTEGER NOT NULL DEFAULT 0,
      config_json TEXT NOT NULL,
      prompt TEXT NOT NULL,
      playbook_slug TEXT,
      last_triggered_at TEXT,
      next_run_at TEXT,
      run_count INTEGER NOT NULL DEFAULT 0,
      last_status TEXT,
      last_error TEXT,
      created_at TEXT,
      updated_at TEXT NOT NULL
    )
  `;
  const triggerColumns = yield* sql<{ readonly name: string }>`PRAGMA table_info(agy_bot_triggers)`;
  if (!triggerColumns.some(({ name }) => name === "paused_by_archive")) {
    yield* sql`ALTER TABLE agy_bot_triggers ADD COLUMN paused_by_archive INTEGER NOT NULL DEFAULT 0`;
  }
  if (!triggerColumns.some(({ name }) => name === "created_at")) {
    yield* sql`ALTER TABLE agy_bot_triggers ADD COLUMN created_at TEXT`;
  }
  yield* sql`
    CREATE INDEX IF NOT EXISTS idx_agy_bot_triggers_bot
      ON agy_bot_triggers (bot_id, enabled)
  `;
  yield* sql`
    CREATE INDEX IF NOT EXISTS idx_agy_bot_triggers_schedule
      ON agy_bot_triggers (enabled, kind, next_run_at)
  `;

  yield* sql`
    CREATE TABLE IF NOT EXISTS agy_bot_executions (
      id TEXT PRIMARY KEY,
      bot_id TEXT NOT NULL,
      thread_id TEXT NOT NULL,
      run_id TEXT,
      trigger_kind TEXT NOT NULL,
      trigger_label TEXT NOT NULL,
      trigger_id TEXT,
      status TEXT NOT NULL,
      model_used TEXT,
      failover_json TEXT NOT NULL DEFAULT '[]',
      tools_json TEXT NOT NULL DEFAULT '[]',
      tokens_in INTEGER NOT NULL DEFAULT 0,
      tokens_out INTEGER NOT NULL DEFAULT 0,
      cached_tokens INTEGER NOT NULL DEFAULT 0,
      estimated_cost_usd REAL,
      duration_ms INTEGER,
      summary TEXT,
      error TEXT,
      started_at TEXT NOT NULL,
      finished_at TEXT
    )
  `;
  yield* sql`
    CREATE INDEX IF NOT EXISTS idx_agy_bot_executions_bot_started
      ON agy_bot_executions (bot_id, started_at DESC)
  `;
  yield* sql`
    CREATE INDEX IF NOT EXISTS idx_agy_bot_executions_run
      ON agy_bot_executions (run_id)
  `;

  yield* sql`
    CREATE TABLE IF NOT EXISTS agy_spaces (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      description TEXT NOT NULL DEFAULT '',
      icon TEXT,
      project_ids_json TEXT NOT NULL DEFAULT '[]',
      shared_context TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      archived_at TEXT
    )
  `;
  yield* sql`
    CREATE TABLE IF NOT EXISTS agy_space_members (
      space_id TEXT NOT NULL,
      bot_id TEXT NOT NULL,
      PRIMARY KEY (space_id, bot_id),
      FOREIGN KEY (space_id) REFERENCES agy_spaces(id) ON DELETE CASCADE
    )
  `;
  yield* sql`
    CREATE INDEX IF NOT EXISTS idx_agy_space_members_bot
      ON agy_space_members (bot_id)
  `;
  yield* sql`
    CREATE TABLE IF NOT EXISTS agy_space_artifacts (
      id TEXT PRIMARY KEY,
      space_id TEXT NOT NULL,
      relative_path TEXT NOT NULL,
      title TEXT NOT NULL,
      mime_type TEXT NOT NULL,
      size_bytes INTEGER NOT NULL DEFAULT 0,
      sha256 TEXT NOT NULL,
      created_by_bot_id TEXT,
      created_by_swarm_id TEXT,
      updated_at TEXT NOT NULL,
      UNIQUE(space_id, relative_path),
      FOREIGN KEY (space_id) REFERENCES agy_spaces(id) ON DELETE CASCADE
    )
  `;
  yield* sql`
    CREATE INDEX IF NOT EXISTS idx_agy_space_artifacts_space
      ON agy_space_artifacts (space_id, updated_at DESC)
  `;

  yield* sql`
    CREATE TABLE IF NOT EXISTS agy_needs_you_items (
      id TEXT PRIMARY KEY,
      kind TEXT NOT NULL,
      source TEXT NOT NULL,
      priority TEXT NOT NULL,
      status TEXT NOT NULL,
      bot_id TEXT,
      swarm_id TEXT,
      member_name TEXT,
      thread_id TEXT,
      provider_session_id TEXT,
      request_id TEXT,
      payload_json TEXT NOT NULL,
      snoozed_until TEXT,
      expires_at TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    )
  `;
  const needsYouColumns = yield* sql<{ readonly name: string }>`
    PRAGMA table_info(agy_needs_you_items)
  `;
  if (!needsYouColumns.some(({ name }) => name === "expires_at")) {
    yield* sql`ALTER TABLE agy_needs_you_items ADD COLUMN expires_at TEXT`;
  }
  yield* sql`
    CREATE INDEX IF NOT EXISTS idx_agy_needs_you_items_status
      ON agy_needs_you_items (status, priority, created_at DESC)
  `;
  yield* sql`
    CREATE INDEX IF NOT EXISTS idx_agy_needs_you_items_bot
      ON agy_needs_you_items (bot_id, status)
  `;
  yield* sql`
    CREATE INDEX IF NOT EXISTS idx_agy_needs_you_items_request
      ON agy_needs_you_items (request_id, status)
  `;
  yield* sql`
    CREATE INDEX IF NOT EXISTS idx_agy_needs_you_items_thread
      ON agy_needs_you_items (thread_id, status)
  `;
  yield* sql`
    CREATE INDEX IF NOT EXISTS idx_agy_needs_you_items_snoozed
      ON agy_needs_you_items (status, snoozed_until)
  `;

  yield* sql`
    CREATE TABLE IF NOT EXISTS agy_swarm_bot_threads (
      thread_id TEXT PRIMARY KEY,
      bot_id TEXT,
      swarm_id TEXT NOT NULL,
      member_name TEXT NOT NULL,
      read_only INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL
    )
  `;
  yield* sql`
    CREATE INDEX IF NOT EXISTS idx_agy_swarm_bot_threads_bot
      ON agy_swarm_bot_threads (bot_id)
  `;
  yield* sql`
    CREATE INDEX IF NOT EXISTS idx_agy_swarm_bot_threads_swarm
      ON agy_swarm_bot_threads (swarm_id)
  `;

  yield* sql`
    CREATE TABLE IF NOT EXISTS agy_swarm_checkpoints (
      swarm_id TEXT PRIMARY KEY,
      head_seq INTEGER NOT NULL DEFAULT 0,
      dag_json TEXT,
      pending_wakes_json TEXT NOT NULL DEFAULT '[]',
      budget_usage_json TEXT,
      updated_at TEXT NOT NULL
    )
  `;

  yield* sql`
    CREATE TABLE IF NOT EXISTS agy_swarm_consolidations (
      id TEXT PRIMARY KEY,
      swarm_id TEXT NOT NULL,
      status TEXT NOT NULL,
      proposal_json TEXT NOT NULL,
      created_at TEXT NOT NULL,
      applied_at TEXT
    )
  `;
  yield* sql`
    CREATE INDEX IF NOT EXISTS idx_agy_swarm_consolidations_swarm
      ON agy_swarm_consolidations (swarm_id, status)
  `;

  yield* sql`
    CREATE TABLE IF NOT EXISTS agy_bot_budget_usage (
      bot_id TEXT NOT NULL,
      day_key TEXT NOT NULL,
      daily_tokens_used INTEGER NOT NULL DEFAULT 0,
      daily_spend_usd REAL NOT NULL DEFAULT 0,
      daily_runs_count INTEGER NOT NULL DEFAULT 0,
      active_run_id TEXT,
      active_run_tokens_used INTEGER NOT NULL DEFAULT 0,
      active_run_turns_used INTEGER NOT NULL DEFAULT 0,
      active_run_duration_sec INTEGER NOT NULL DEFAULT 0,
      active_run_spend_usd REAL NOT NULL DEFAULT 0,
      status TEXT NOT NULL DEFAULT 'ok',
      exceeded_reason TEXT,
      updated_at TEXT NOT NULL,
      PRIMARY KEY (bot_id, day_key)
    )
  `;

  yield* sql`
    CREATE TABLE IF NOT EXISTS agy_bot_run_usage (
      run_id TEXT PRIMARY KEY,
      bot_id TEXT NOT NULL,
      day_key TEXT NOT NULL,
      tokens_used INTEGER NOT NULL DEFAULT 0,
      turns_used INTEGER NOT NULL DEFAULT 0,
      duration_sec INTEGER NOT NULL DEFAULT 0,
      spend_usd REAL NOT NULL DEFAULT 0,
      active INTEGER NOT NULL DEFAULT 1,
      updated_at TEXT NOT NULL
    )
  `;
  yield* sql`
    CREATE INDEX IF NOT EXISTS idx_agy_bot_run_usage_bot_active
      ON agy_bot_run_usage (bot_id, active, updated_at DESC)
  `;

  const now = DateTime.formatIso(yield* DateTime.now);
  yield* sql`
    INSERT INTO agy_schema_meta (key, value, updated_at)
    VALUES ('schema_version', ${String(AGY_SCHEMA_VERSION)}, ${now})
    ON CONFLICT(key) DO UPDATE SET
      value = excluded.value,
      updated_at = excluded.updated_at
  `;
});

const make = Effect.fn("AgyDatabase.make")(function* (options: AgyDatabaseOptions) {
  const sql = yield* SqlClient.SqlClient;
  yield* bootstrapSchema(sql).pipe(
    Effect.mapError((cause) => new AgyDatabaseError({ operation: "bootstrapSchema", cause })),
  );

  const archiveBotData = Effect.fn("AgyDatabase.archiveBotData")(function* (botId: BotId) {
    const now = DateTime.formatIso(yield* DateTime.now);
    return yield* sql
      .withTransaction(
        Effect.gen(function* () {
          const toPause = countOf(
            yield* sql<{ readonly count: number | bigint }>`
              SELECT COUNT(*) AS count
              FROM agy_bot_triggers
              WHERE bot_id = ${botId} AND enabled = 1
            `,
          );
          if (toPause > 0) {
            yield* sql`
              UPDATE agy_bot_triggers
              SET enabled = 0,
                  paused_by_archive = 1,
                  updated_at = ${now}
              WHERE bot_id = ${botId} AND enabled = 1
            `;
          }
          return { pausedTriggerCount: toPause };
        }),
      )
      .pipe(
        Effect.mapError((cause) => new AgyDatabaseError({ operation: "archiveBotData", cause })),
      );
  });

  const unarchiveBotData = Effect.fn("AgyDatabase.unarchiveBotData")(function* (botId: BotId) {
    const now = DateTime.formatIso(yield* DateTime.now);
    return yield* sql
      .withTransaction(
        Effect.gen(function* () {
          const toRestore = countOf(
            yield* sql<{ readonly count: number | bigint }>`
              SELECT COUNT(*) AS count
              FROM agy_bot_triggers
              WHERE bot_id = ${botId} AND paused_by_archive = 1
            `,
          );
          if (toRestore > 0) {
            yield* sql`
              UPDATE agy_bot_triggers
              SET enabled = 1,
                  paused_by_archive = 0,
                  updated_at = ${now}
              WHERE bot_id = ${botId} AND paused_by_archive = 1
            `;
          }
          return { restoredTriggerCount: toRestore };
        }),
      )
      .pipe(
        Effect.mapError((cause) => new AgyDatabaseError({ operation: "unarchiveBotData", cause })),
      );
  });

  const deleteBotData = Effect.fn("AgyDatabase.deleteBotData")(function* (botId: BotId) {
    return yield* sql
      .withTransaction(
        Effect.gen(function* () {
          const deletedTriggers = countOf(
            yield* sql<{ readonly count: number | bigint }>`
              SELECT COUNT(*) AS count FROM agy_bot_triggers WHERE bot_id = ${botId}
            `,
          );
          const deletedSpaceMemberships = countOf(
            yield* sql<{ readonly count: number | bigint }>`
              SELECT COUNT(*) AS count FROM agy_space_members WHERE bot_id = ${botId}
            `,
          );
          const deletedNeedsYouItems = countOf(
            yield* sql<{ readonly count: number | bigint }>`
              SELECT COUNT(*) AS count
              FROM agy_needs_you_items
              WHERE bot_id = ${botId} AND status IN ('open', 'snoozed')
            `,
          );
          const deletedProfiles = countOf(
            yield* sql<{ readonly count: number | bigint }>`
              SELECT COUNT(*) AS count FROM agy_bot_profiles WHERE bot_id = ${botId}
            `,
          );
          const deletedMemories = countOf(
            yield* sql<{ readonly count: number | bigint }>`
              SELECT COUNT(*) AS count FROM agy_bot_memory_entries WHERE bot_id = ${botId}
            `,
          );
          const deletedPlaybookVersions = countOf(
            yield* sql<{ readonly count: number | bigint }>`
              SELECT COUNT(*) AS count FROM agy_playbook_versions WHERE bot_id = ${botId}
            `,
          );
          const deletedSwarmThreads = countOf(
            yield* sql<{ readonly count: number | bigint }>`
              SELECT COUNT(*) AS count FROM agy_swarm_bot_threads WHERE bot_id = ${botId}
            `,
          );
          const deletedBudgetUsageRows = countOf(
            yield* sql<{ readonly count: number | bigint }>`
              SELECT COUNT(*) AS count FROM agy_bot_budget_usage WHERE bot_id = ${botId}
            `,
          );
          const deletedRunUsageRows = countOf(
            yield* sql<{ readonly count: number | bigint }>`
              SELECT COUNT(*) AS count FROM agy_bot_run_usage WHERE bot_id = ${botId}
            `,
          );

          yield* sql`DELETE FROM agy_bot_triggers WHERE bot_id = ${botId}`;
          yield* sql`DELETE FROM agy_space_members WHERE bot_id = ${botId}`;
          yield* sql`
            DELETE FROM agy_needs_you_items
            WHERE bot_id = ${botId} AND status IN ('open', 'snoozed')
          `;
          yield* sql`DELETE FROM agy_bot_profiles WHERE bot_id = ${botId}`;
          yield* sql`DELETE FROM agy_bot_memory_entries WHERE bot_id = ${botId}`;
          yield* sql`DELETE FROM agy_playbook_versions WHERE bot_id = ${botId}`;
          yield* sql`DELETE FROM agy_swarm_bot_threads WHERE bot_id = ${botId}`;
          yield* sql`DELETE FROM agy_bot_budget_usage WHERE bot_id = ${botId}`;
          yield* sql`DELETE FROM agy_bot_run_usage WHERE bot_id = ${botId}`;

          return {
            deletedTriggers,
            deletedSpaceMemberships,
            deletedNeedsYouItems,
            deletedProfiles,
            deletedMemories,
            deletedPlaybookVersions,
            deletedSwarmThreads,
            deletedBudgetUsageRows,
            deletedRunUsageRows,
          };
        }),
      )
      .pipe(
        Effect.mapError((cause) => new AgyDatabaseError({ operation: "deleteBotData", cause })),
      );
  });

  return AgyDatabase.of({
    sql,
    filename: options.filename,
    schemaVersion: AGY_SCHEMA_VERSION,
    withTransaction: sql.withTransaction,
    archiveBotData,
    unarchiveBotData,
    deleteBotData,
  });
});

export const layerMemory = Layer.effect(AgyDatabase, make({ filename: ":memory:" })).pipe(
  Layer.provide(
    NodeSqliteClient.layer({
      filename: ":memory:",
      readerWorker: false,
      writerWorker: false,
      spanAttributes: {
        "db.name": "agy.sqlite",
        "service.name": "t3code-server",
      },
    }),
  ),
);

export const layer = (options: AgyDatabaseOptions) =>
  options.filename === ":memory:"
    ? layerMemory
    : Layer.unwrap(
        Effect.gen(function* () {
          if (options.filename !== "") {
            const fs = yield* FileSystem.FileSystem;
            const path = yield* Path.Path;
            yield* fs.makeDirectory(path.dirname(options.filename), { recursive: true });
          }
          return Layer.effect(AgyDatabase, make(options)).pipe(
            Layer.provide(
              NodeSqliteClient.layer({
                filename: options.filename,
                readerWorker: options.filename !== "",
                writerWorker: options.filename !== "",
                spanAttributes: {
                  "db.name": "agy.sqlite",
                  "service.name": "t3code-server",
                },
              }),
            ),
          );
        }),
      );

export const layerConfig = Layer.unwrap(
  Effect.gen(function* () {
    const config = yield* ServerConfig.ServerConfig;
    const path = yield* Path.Path;
    return layer({
      filename: path.join(config.stateDir, "agy", "agy.sqlite"),
    });
  }),
);
