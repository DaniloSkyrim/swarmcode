import { OrchestrationV2TurnItem, RunId, ThreadId, TurnItemId } from "@t3tools/contracts";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";

export class TurnItemPositionStoreError extends Schema.TaggedError<TurnItemPositionStoreError>()(
  "TurnItemPositionStoreError",
  {
    threadId: ThreadId,
    turnItemId: TurnItemId,
    cause: Schema.optional(Schema.Defect()),
  },
) {}

const isTurnItemPositionStoreError = Schema.is(TurnItemPositionStoreError);

export interface TurnItemPositionStoreV2Shape {
  readonly allocate: (input: {
    readonly threadId: ThreadId;
    readonly turnItemId: TurnItemId;
    readonly runId: RunId | null;
    readonly runOrdinal?: number;
    // `run_start` takes the run's unused first slot, ahead of its items, and appends once it is taken.
    readonly placement?: "append" | "run_start";
    // Keep an existing position even when it lies outside the run's range.
    readonly keepExisting?: boolean;
    readonly moveToEnd?: boolean;
  }) => Effect.Effect<number, TurnItemPositionStoreError>;
  readonly normalize: (
    item: OrchestrationV2TurnItem,
    runOrdinal?: number,
    moveToEnd?: boolean,
  ) => Effect.Effect<OrchestrationV2TurnItem, TurnItemPositionStoreError>;
  readonly invalidateCache?: () => void;
}

export class TurnItemPositionStoreV2 extends Context.Service<
  TurnItemPositionStoreV2,
  TurnItemPositionStoreV2Shape
>()("t3/orchestration-v2/TurnItemPositionStore/TurnItemPositionStoreV2") {}

const POSITION_CACHE_MAX = 4_096;
const RUN_ORDINAL_CACHE_MAX = 2_048;

const setBounded = <K, V>(map: Map<K, V>, key: K, value: V, max: number): void => {
  map.delete(key);
  map.set(key, value);
  if (map.size > max) {
    const oldest = map.keys().next().value;
    if (oldest !== undefined) map.delete(oldest);
  }
};

export const layer: Layer.Layer<TurnItemPositionStoreV2, never, SqlClient.SqlClient> = Layer.effect(
  TurnItemPositionStoreV2,
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const positionCache = new Map<string, number>();
    const runOrdinalCache = new Map<string, number>();

    const resolveRunOrdinal = Effect.fnUntraced(function* (
      threadId: ThreadId,
      runId: RunId | null,
      suppliedRunOrdinal: number | undefined,
    ) {
      if (suppliedRunOrdinal !== undefined) {
        if (runId !== null) {
          setBounded(
            runOrdinalCache,
            `${threadId}\0${runId}`,
            suppliedRunOrdinal,
            RUN_ORDINAL_CACHE_MAX,
          );
        }
        return suppliedRunOrdinal;
      }
      if (runId === null) return null;
      const runKey = `${threadId}\0${runId}`;
      const cached = runOrdinalCache.get(runKey);
      if (cached !== undefined) return cached;
      const runRows = yield* sql<{ readonly ordinal: number }>`
        SELECT ordinal
        FROM orchestration_v2_projection_runs
        WHERE thread_id = ${threadId} AND run_id = ${runId}
        LIMIT 1
      `;
      const ordinal = runRows[0]?.ordinal ?? null;
      if (ordinal !== null) {
        setBounded(runOrdinalCache, runKey, ordinal, RUN_ORDINAL_CACHE_MAX);
      }
      return ordinal;
    });

    const allocate: TurnItemPositionStoreV2Shape["allocate"] =
      /* This helper runs for individual orchestration events; the enclosing operation owns the span. */
      Effect.fnUntraced(
        function* ({
          threadId,
          turnItemId,
          runId,
          runOrdinal: suppliedRunOrdinal,
          placement = "append",
          keepExisting = false,
          moveToEnd = false,
        }) {
          const positionKey = `${threadId}\0${turnItemId}`;
          let current = positionCache.get(positionKey);
          if (current === undefined) {
            const existing = yield* sql<{ readonly ordinal: number }>`
              SELECT ordinal
              FROM orchestration_v2_turn_item_positions
              WHERE thread_id = ${threadId} AND turn_item_id = ${turnItemId}
              LIMIT 1
            `;
            current = existing[0]?.ordinal;
            if (current !== undefined) {
              setBounded(positionCache, positionKey, current, POSITION_CACHE_MAX);
            }
          }
          if (current !== undefined && !moveToEnd && (keepExisting || runId === null)) {
            return current;
          }
          const runOrdinal = yield* resolveRunOrdinal(threadId, runId, suppliedRunOrdinal);
          const lowerBound = runOrdinal === null ? 0 : runOrdinal * 1_000_000;
          const upperBound = runOrdinal === null ? 999_999 : lowerBound + 999_999;
          if (current !== undefined) {
            // A steer that missed its turn starts the next run; it moves into that run's range.
            if (
              !moveToEnd &&
              (runOrdinal === null || (current >= lowerBound && current <= upperBound))
            ) {
              return current;
            }
            const updated = yield* sql<{ readonly ordinal: number }>`
              UPDATE orchestration_v2_turn_item_positions
              SET ordinal = (
                SELECT CASE
                  WHEN MAX(ordinal) = ${current} THEN ${current}
                  ELSE COALESCE(MAX(ordinal), ${lowerBound}) + 1
                END
                FROM orchestration_v2_turn_item_positions
                WHERE thread_id = ${threadId}
                  AND ordinal >= ${lowerBound}
                  AND ordinal <= ${upperBound}
              )
              WHERE thread_id = ${threadId} AND turn_item_id = ${turnItemId}
              RETURNING ordinal
            `;
            const ordinal = updated[0]?.ordinal;
            if (ordinal !== undefined) {
              setBounded(positionCache, positionKey, ordinal, POSITION_CACHE_MAX);
              return ordinal;
            }
          } else {
            const inserted = yield* sql<{ readonly ordinal: number }>`
              INSERT INTO orchestration_v2_turn_item_positions (thread_id, turn_item_id, ordinal)
              SELECT
                ${threadId},
                ${turnItemId},
                ${
                  placement === "run_start"
                    ? sql`CASE WHEN COALESCE(MIN(ordinal), ${upperBound}) > ${lowerBound} THEN ${lowerBound} ELSE MAX(ordinal) + 1 END`
                    : sql`COALESCE(MAX(ordinal), ${lowerBound}) + 1`
                }
              FROM orchestration_v2_turn_item_positions
              WHERE thread_id = ${threadId}
                AND ordinal >= ${lowerBound}
                AND ordinal <= ${upperBound}
              ON CONFLICT(thread_id, turn_item_id) DO NOTHING
              RETURNING ordinal
            `;
            const ordinal = inserted[0]?.ordinal;
            if (ordinal !== undefined) {
              setBounded(positionCache, positionKey, ordinal, POSITION_CACHE_MAX);
              return ordinal;
            }
          }
          const rows = yield* sql<{ readonly ordinal: number }>`
            SELECT ordinal
            FROM orchestration_v2_turn_item_positions
            WHERE thread_id = ${threadId} AND turn_item_id = ${turnItemId}
            LIMIT 1
          `;
          const ordinal = rows[0]?.ordinal;
          if (ordinal === undefined) {
            return yield* new TurnItemPositionStoreError({
              threadId,
              turnItemId,
              cause: "Position allocation returned no row.",
            });
          }
          setBounded(positionCache, positionKey, ordinal, POSITION_CACHE_MAX);
          return ordinal;
        },
        (effect, { threadId, turnItemId }) =>
          effect.pipe(
            Effect.mapError((cause) =>
              isTurnItemPositionStoreError(cause)
                ? cause
                : new TurnItemPositionStoreError({ threadId, turnItemId, cause }),
            ),
          ),
      );

    return TurnItemPositionStoreV2.of({
      allocate,
      // Per-event normalization shares the enclosing orchestration span.
      normalize: Effect.fnUntraced(function* (item, runOrdinal, moveToEnd = false) {
        return yield* allocate({
          threadId: item.threadId,
          turnItemId: item.id,
          runId: item.runId,
          // Queued steers keep their submission order until their run starts (see Orchestrator).
          keepExisting: item.status === "pending",
          moveToEnd,
          ...(runOrdinal === undefined ? {} : { runOrdinal }),
        }).pipe(Effect.map((ordinal) => (item.ordinal === ordinal ? item : { ...item, ordinal })));
      }),
      invalidateCache: () => {
        positionCache.clear();
        runOrdinalCache.clear();
      },
    });
  }),
);
