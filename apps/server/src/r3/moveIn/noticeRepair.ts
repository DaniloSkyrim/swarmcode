import { ThreadId } from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

import * as EventSink from "../../orchestration-v2/EventSink.ts";
import { movedInNoticeEvent } from "./threadEvents.ts";

/**
 * Earlier move-ins wrote their notice as an assistant reply, which hid each moved thread's last
 * answer. This rewrites those rows as notices through the event sink, at their old position and
 * time, so the projections that outlive the event log carry the fix. Fixed rows no longer match.
 */
export const repairMovedInNotices = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const sink = yield* EventSink.EventSinkV2;
  const rows = yield* sql<{
    readonly thread_id: string;
    readonly ordinal: number;
    readonly updated_at: string;
  }>`
    SELECT thread_id, ordinal, updated_at
    FROM orchestration_v2_projection_turn_items
    WHERE type = 'assistant_message'
      AND run_id IS NULL
      AND turn_item_id = thread_id || ':r3-move-in'
  `;
  for (const row of rows) {
    yield* sink.write({
      events: [
        movedInNoticeEvent({
          threadId: ThreadId.make(row.thread_id),
          at: DateTime.makeUnsafe(row.updated_at),
          ordinal: row.ordinal,
        }),
      ],
    });
  }
  if (rows.length > 0) {
    yield* Effect.logInfo("R3 move-in: moved-in notices no longer hide answers", {
      threads: rows.length,
    });
  }
}).pipe(
  Effect.catchCause((cause) =>
    Effect.logWarning("R3 move-in: could not repair moved-in notices", { cause }),
  ),
  Effect.withSpan("R3MoveIn.repairMovedInNotices"),
);
