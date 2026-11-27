import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`
    CREATE TABLE bots (
      id TEXT PRIMARY KEY,
      handle TEXT NOT NULL,
      payload_json TEXT NOT NULL,
      archived_at TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    )
  `;
  yield* sql`
    CREATE UNIQUE INDEX bots_handle_active ON bots (handle)
    WHERE archived_at IS NULL
  `;
  yield* sql`
    CREATE TABLE bot_inbox_items (
      id TEXT PRIMARY KEY,
      bot_id TEXT NOT NULL REFERENCES bots(id) ON DELETE CASCADE,
      kind TEXT NOT NULL,
      status TEXT NOT NULL,
      thread_id TEXT NOT NULL,
      runtime_request_id TEXT,
      run_id TEXT,
      handoff_id TEXT,
      payload_json TEXT NOT NULL,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      resolved_at TEXT
    )
  `;
  yield* sql`
    CREATE INDEX bot_inbox_items_bot_status_created
    ON bot_inbox_items (bot_id, status, created_at)
  `;
  yield* sql`
    CREATE INDEX bot_inbox_items_thread_runtime_request
    ON bot_inbox_items (thread_id, runtime_request_id)
  `;
  yield* sql`
    CREATE UNIQUE INDEX bot_inbox_items_runtime_request_active
    ON bot_inbox_items (bot_id, thread_id, runtime_request_id)
    WHERE runtime_request_id IS NOT NULL
  `;
  yield* sql`
    CREATE TABLE bot_handoffs (
      id TEXT PRIMARY KEY,
      from_bot_id TEXT NOT NULL REFERENCES bots(id) ON DELETE CASCADE,
      to_bot_id TEXT NOT NULL REFERENCES bots(id) ON DELETE CASCADE,
      source_thread_id TEXT NOT NULL,
      target_thread_id TEXT,
      status TEXT NOT NULL,
      depth INTEGER NOT NULL,
      payload_json TEXT NOT NULL,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      completed_at TEXT
    )
  `;
  yield* sql`CREATE INDEX bot_handoffs_from_bot ON bot_handoffs (from_bot_id)`;
  yield* sql`CREATE INDEX bot_handoffs_to_bot ON bot_handoffs (to_bot_id)`;
  yield* sql`CREATE INDEX bot_handoffs_target_thread ON bot_handoffs (target_thread_id)`;
  yield* sql`
    CREATE TABLE bot_router_cursor (
      key TEXT PRIMARY KEY,
      last_sequence INTEGER NOT NULL,
      updated_at TEXT NOT NULL
    )
  `;
  const scheduledTaskColumns = yield* sql<{ readonly name: string }>`
    PRAGMA table_info(scheduled_tasks)
  `.pipe(Effect.orElseSucceed(() => [] as ReadonlyArray<{ readonly name: string }>));
  if (
    scheduledTaskColumns.length > 0 &&
    !scheduledTaskColumns.some((column) => column.name === "managed_by_bot_id")
  ) {
    yield* sql`ALTER TABLE scheduled_tasks ADD COLUMN managed_by_bot_id TEXT`;
  }
  if (scheduledTaskColumns.length > 0) {
    yield* sql`
      CREATE INDEX IF NOT EXISTS idx_scheduled_tasks_managed_by_bot_id
      ON scheduled_tasks (managed_by_bot_id)
    `;
  }
});
