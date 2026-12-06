import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import { RunId, ThreadId, TurnItemId } from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

import * as EventSink from "../../orchestration-v2/EventSink.ts";
import { moveNoticeEvent } from "../ThreadTransfer.ts";

const REPAIR_MOVE_NOTICES_METADATA_NAME = "r3-move-notices-repaired-v1";

/** Notice rows show plain text: `**Mac**` and `[title](t3-thread://…)` become `Mac` and `title`. */
const plainMoveNotice = (text: string) =>
  text.replace(/\[([^\]]*)\]\(t3-thread:\/\/[^)]*\)/g, "$1").replaceAll("**", "");

/**
 * Earlier moves wrote their notices as replies, hiding each thread's last answer. This rewrites
 * them through the event sink in place, so projections carry the fix. A notice moved again has a
 * new item id but the same server-written message, so rows match by message.
 */
export const repairMoveNotices = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const alreadyRepaired = yield* sql<{ readonly done: number }>`
    SELECT 1 AS done
    FROM orchestration_v2_projection_metadata
    WHERE projection_name = ${REPAIR_MOVE_NOTICES_METADATA_NAME}
    LIMIT 1
  `.pipe(NodeSqliteClient.readOnly);
  if (alreadyRepaired.length > 0) return;

  const sink = yield* EventSink.EventSinkV2;
  const rows = yield* sql<{
    readonly thread_id: string;
    readonly turn_item_id: string;
    readonly run_id: string | null;
    readonly ordinal: number;
    readonly updated_at: string;
    readonly text: string;
  }>`
    SELECT item.thread_id, item.turn_item_id, item.run_id, item.ordinal, item.updated_at,
      json_extract(message.payload_json, '$.text') AS text
    FROM orchestration_v2_projection_messages AS message
    INNER JOIN orchestration_v2_projection_turn_items AS item
      ON item.thread_id = message.thread_id
      AND item.type = 'assistant_message'
      AND json_extract(item.payload_json, '$.messageId') = message.message_id
    WHERE message.role = 'assistant'
      AND json_extract(message.payload_json, '$.createdBy') = 'system'
      AND json_extract(message.payload_json, '$.creationSource') = 'server'
      AND (
        json_extract(message.payload_json, '$.text') LIKE 'Moved in from %'
        OR json_extract(message.payload_json, '$.text') LIKE 'Moved here from %'
        OR json_extract(message.payload_json, '$.text') LIKE 'Moved to %'
      )
  `.pipe(NodeSqliteClient.readOnly);
  for (const row of rows) {
    yield* sink.write({
      events: [
        moveNoticeEvent({
          threadId: ThreadId.make(row.thread_id),
          itemId: TurnItemId.make(row.turn_item_id),
          runId: row.run_id === null ? null : RunId.make(row.run_id),
          message: plainMoveNotice(row.text),
          at: DateTime.makeUnsafe(row.updated_at),
          ordinal: row.ordinal,
        }),
      ],
    });
  }
  const repairedAt = DateTime.formatIso(yield* DateTime.now);
  yield* sql`
    INSERT INTO orchestration_v2_projection_metadata (
      projection_name, schema_version, last_sequence, updated_at
    )
    VALUES (${REPAIR_MOVE_NOTICES_METADATA_NAME}, 1, ${rows.length}, ${repairedAt})
    ON CONFLICT(projection_name) DO UPDATE SET
      last_sequence = excluded.last_sequence,
      updated_at = excluded.updated_at
  `;
  if (rows.length > 0) {
    yield* Effect.logInfo("R3 moves: move notices no longer hide answers", {
      notices: rows.length,
    });
  }
}).pipe(
  Effect.catchCause((cause) =>
    Effect.logWarning("R3 moves: could not repair move notices", { cause }),
  ),
  Effect.withSpan("R3Moves.repairMoveNotices"),
);
