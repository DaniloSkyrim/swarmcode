import {
  type BotHandoff,
  type BotHandoffId,
  type BotHandoffStatus,
  type BotId,
  type BotInboxItem,
  type BotInboxItemId,
  type BotInboxItemStatus,
  type BotGlobalSettings,
  type BotRecord,
  type ScheduledTaskId,
  BotGlobalSettings as BotGlobalSettingsSchema,
  BotHandoff as BotHandoffSchema,
  BotInboxItem as BotInboxItemSchema,
  BotRecord as BotRecordSchema,
} from "@t3tools/contracts";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as ServerConfig from "../config.ts";
import * as BotDatabase from "./BotDatabase.ts";

export class BotStoreError extends Schema.TaggedError<
  BotStoreError,
  { readonly brand: unique symbol }
>()("BotStoreError", {
  operation: Schema.String,
  cause: Schema.Defect(),
}) {
  override get message(): string {
    return "A bot database operation failed.";
  }
}

export const FACTORY_THREAD_LIMIT = 3;
export const BOT_FLEET_LIMIT = 50;

export class BotCreationLimitError extends Schema.TaggedError<
  BotCreationLimitError,
  { readonly brand: unique symbol }
>()("BotCreationLimitError", { limit: Schema.Literals(["thread", "fleet"]) }) {
  override get message(): string {
    return this.limit === "thread"
      ? `This thread has reached its limit of ${FACTORY_THREAD_LIMIT} bot creations.`
      : `This environment has reached its limit of ${BOT_FLEET_LIMIT} bots, including archived bots.`;
  }
}

interface BotRow {
  readonly id: string;
  readonly handle: string;
  readonly payload_json: string;
  readonly archived_at: string | null;
  readonly created_at: string;
  readonly updated_at: string;
}

interface BotInboxItemRow {
  readonly id: string;
  readonly bot_id: string;
  readonly kind: string;
  readonly status: string;
  readonly thread_id: string;
  readonly runtime_request_id: string | null;
  readonly run_id: string | null;
  readonly handoff_id: string | null;
  readonly payload_json: string;
  readonly created_at: string;
  readonly updated_at: string;
  readonly resolved_at: string | null;
}

interface BotHandoffRow {
  readonly id: string;
  readonly from_bot_id: string;
  readonly to_bot_id: string;
  readonly source_thread_id: string;
  readonly target_thread_id: string | null;
  readonly status: string;
  readonly depth: number | bigint;
  readonly payload_json: string;
  readonly created_at: string;
  readonly updated_at: string;
  readonly completed_at: string | null;
}

export interface BotInboxListFilter {
  readonly botId?: BotId | undefined;
  readonly status?: BotInboxItemStatus | undefined;
}

export interface BotHandoffListFilter {
  readonly botId?: BotId | undefined;
  readonly activeOnly?: boolean | undefined;
}

export interface BotScheduleBotLink {
  readonly scheduledTaskId: ScheduledTaskId;
  readonly botId: BotId;
  readonly updatedAt: string;
}

export class BotStore extends Context.Service<
  BotStore,
  {
    readonly createBot: (
      bot: BotRecord,
      initialize?: Effect.Effect<void, BotStoreError>,
    ) => Effect.Effect<void, BotStoreError | BotCreationLimitError>;
    readonly getBot: (id: BotId) => Effect.Effect<BotRecord | null, BotStoreError>;
    readonly getBotByHandle: (handle: string) => Effect.Effect<BotRecord | null, BotStoreError>;
    readonly listBots: (input?: {
      readonly includeArchived?: boolean | undefined;
    }) => Effect.Effect<ReadonlyArray<BotRecord>, BotStoreError>;
    /** False when no row with the record's id exists. */
    readonly updateBot: (
      bot: BotRecord,
      syncIdentity?: Effect.Effect<unknown, BotStoreError>,
    ) => Effect.Effect<boolean, BotStoreError>;
    readonly deleteBot: (id: BotId) => Effect.Effect<boolean, BotStoreError>;

    /**
     * Writes one logical inbox item once. A runtime request id dedupes provider-originated
     * items; without one the item id dedupes retries. An item already resolved stays resolved.
     */
    readonly upsertInboxItem: (item: BotInboxItem) => Effect.Effect<BotInboxItem, BotStoreError>;
    readonly getInboxItem: (
      id: BotInboxItemId,
    ) => Effect.Effect<BotInboxItem | null, BotStoreError>;
    readonly listInboxItems: (
      filter?: BotInboxListFilter,
    ) => Effect.Effect<ReadonlyArray<BotInboxItem>, BotStoreError>;
    readonly updateInboxItemStatus: (
      id: BotInboxItemId,
      status: BotInboxItemStatus,
    ) => Effect.Effect<BotInboxItem | null, BotStoreError>;

    readonly createHandoff: (handoff: BotHandoff) => Effect.Effect<void, BotStoreError>;
    readonly getHandoff: (id: BotHandoffId) => Effect.Effect<BotHandoff | null, BotStoreError>;
    readonly listHandoffs: (
      filter?: BotHandoffListFilter,
    ) => Effect.Effect<ReadonlyArray<BotHandoff>, BotStoreError>;
    readonly listActiveHandoffs: Effect.Effect<ReadonlyArray<BotHandoff>, BotStoreError>;
    /** False when no row with the handoff's id exists. */
    readonly updateHandoff: (handoff: BotHandoff) => Effect.Effect<boolean, BotStoreError>;

    readonly setScheduleBotLink: (
      scheduledTaskId: ScheduledTaskId,
      botId: BotId,
    ) => Effect.Effect<void, BotStoreError>;
    readonly deleteScheduleBotLink: (
      scheduledTaskId: ScheduledTaskId,
    ) => Effect.Effect<void, BotStoreError>;
    readonly listScheduleBotLinks: () => Effect.Effect<
      ReadonlyArray<BotScheduleBotLink>,
      BotStoreError
    >;

    /** Settings shared by every bot; defaults when nothing has been saved yet. */
    readonly getGlobalSettings: Effect.Effect<BotGlobalSettings, BotStoreError>;
    readonly setGlobalSettings: (
      settings: BotGlobalSettings,
    ) => Effect.Effect<BotGlobalSettings, BotStoreError>;

    readonly getRouterCursor: (key: string) => Effect.Effect<number, BotStoreError>;
    /** Advances monotonically; a stale sequence never moves the cursor backwards. */
    readonly advanceRouterCursor: (
      key: string,
      lastSequence: number,
    ) => Effect.Effect<number, BotStoreError>;
    readonly claimHatchCheckupOffer: (id: BotId) => Effect.Effect<boolean, BotStoreError>;
  }
>()("t3/bots/BotStore") {}

const BotRecordJson = Schema.fromJsonString(BotRecordSchema);
const BotInboxItemJson = Schema.fromJsonString(BotInboxItemSchema);
const BotHandoffJson = Schema.fromJsonString(BotHandoffSchema);
const encodeBot = Schema.encodeEffect(BotRecordJson);
const encodeInboxItem = Schema.encodeEffect(BotInboxItemJson);
const encodeHandoff = Schema.encodeEffect(BotHandoffJson);
const decodeBot = Schema.decodeUnknownEffect(BotRecordJson);
const decodeInboxItem = Schema.decodeUnknownEffect(BotInboxItemJson);
const decodeHandoff = Schema.decodeUnknownEffect(BotHandoffJson);

const BotGlobalSettingsJson = Schema.fromJsonString(BotGlobalSettingsSchema);
const encodeGlobalSettings = Schema.encodeEffect(BotGlobalSettingsJson);
const decodeGlobalSettings = Schema.decodeUnknownEffect(BotGlobalSettingsJson);
const GLOBAL_SETTINGS_KEY = "global";
const DEFAULT_BOT_GLOBAL_SETTINGS: BotGlobalSettings = { defaultModelSelection: null };

const storeError = (operation: string) => (cause: unknown) =>
  new BotStoreError({ operation, cause });

const activeHandoffStatuses: ReadonlyArray<BotHandoffStatus> = ["pending", "working"];

const make = Effect.fn("BotStore.make")(function* (botsRoot?: string) {
  const sql = yield* BotDatabase.BotDatabase;
  const path = yield* Path.Path;

  const decodeBotRow = Effect.fnUntraced(function* (row: BotRow) {
    const bot = yield* decodeBot(row.payload_json).pipe(Effect.mapError(storeError("bots.decode")));
    if (botsRoot === undefined) return bot;
    const memoryRoot = path.join(botsRoot, bot.id);
    if (path.dirname(memoryRoot) !== botsRoot || path.basename(memoryRoot) !== bot.id) {
      return yield* new BotStoreError({
        operation: "bots.decode",
        cause: new Error("Bot ID must be a single path component."),
      });
    }
    // Copied state can contain absolute paths from the previous install or host.
    return bot.memoryRoot === memoryRoot ? bot : { ...bot, memoryRoot };
  });
  const decodeInboxRow = Effect.fnUntraced(function* (row: BotInboxItemRow) {
    return yield* decodeInboxItem(row.payload_json).pipe(
      Effect.mapError(storeError("bot_inbox_items.decode")),
    );
  });
  const decodeHandoffRow = Effect.fnUntraced(function* (row: BotHandoffRow) {
    return yield* decodeHandoff(row.payload_json).pipe(
      Effect.mapError(storeError("bot_handoffs.decode")),
    );
  });

  const insertInboxRow = Effect.fnUntraced(function* (item: BotInboxItem, payloadJson: string) {
    yield* sql`
      INSERT OR IGNORE INTO bot_inbox_items (
        id, bot_id, kind, status, thread_id, runtime_request_id, run_id, handoff_id,
        payload_json, created_at, updated_at, resolved_at
      ) VALUES (
        ${item.id}, ${item.botId}, ${item.kind}, ${item.status}, ${item.threadId},
        ${item.runtimeRequestId}, ${item.runId}, ${item.handoffId}, ${payloadJson},
        ${item.createdAt}, ${item.updatedAt}, ${item.resolvedAt}
      )
    `;
  });

  const updateInboxRow = Effect.fnUntraced(function* (item: BotInboxItem, payloadJson: string) {
    yield* sql`
      UPDATE bot_inbox_items SET
        bot_id = ${item.botId}, kind = ${item.kind}, status = ${item.status},
        thread_id = ${item.threadId}, runtime_request_id = ${item.runtimeRequestId},
        run_id = ${item.runId}, handoff_id = ${item.handoffId}, payload_json = ${payloadJson},
        created_at = ${item.createdAt}, updated_at = ${item.updatedAt}, resolved_at = ${item.resolvedAt}
      WHERE id = ${item.id}
    `;
  });

  return BotStore.of({
    createBot: Effect.fn("BotStore.createBot")(function* (
      bot: BotRecord,
      initialize?: Effect.Effect<void, BotStoreError>,
    ) {
      const payloadJson = yield* encodeBot(bot).pipe(Effect.mapError(storeError("bots.encode")));
      const threadId =
        bot.provenance?.kind === "thread" || bot.provenance?.kind === "bot"
          ? bot.provenance.threadId
          : null;
      yield* sql
        .withTransaction(
          Effect.gen(function* () {
            const [counts] = yield* sql<{ readonly fleet: number; readonly thread: number }>`
          SELECT (SELECT COUNT(*) FROM bots) AS fleet,
            (SELECT COUNT(*) FROM bot_factory_creations WHERE thread_id = ${threadId}) AS thread
        `.pipe(Effect.mapError(storeError("bots.count")));
            if ((counts?.fleet ?? 0) >= BOT_FLEET_LIMIT) {
              return yield* new BotCreationLimitError({ limit: "fleet" });
            }
            if ((counts?.thread ?? 0) >= FACTORY_THREAD_LIMIT) {
              return yield* new BotCreationLimitError({ limit: "thread" });
            }
            yield* sql`
          INSERT INTO bots (id, handle, payload_json, archived_at, created_at, updated_at)
          VALUES (
            ${bot.id}, ${bot.handle}, ${payloadJson}, ${bot.archivedAt}, ${bot.createdAt}, ${bot.updatedAt}
          )
        `.pipe(Effect.mapError(storeError("bots.insert")));
            if (threadId !== null) {
              yield* sql`
            INSERT INTO bot_factory_creations (bot_id, thread_id) VALUES (${bot.id}, ${threadId})
          `.pipe(Effect.mapError(storeError("bots.recordCreation")));
            }
            if (initialize !== undefined) yield* initialize;
          }),
        )
        .pipe(
          Effect.catchTags({ SqlError: (error) => Effect.fail(storeError("bots.create")(error)) }),
        );
    }),

    getBot: Effect.fn("BotStore.getBot")(function* (id) {
      const rows = yield* sql<BotRow>`SELECT * FROM bots WHERE id = ${id}`.pipe(
        Effect.mapError(storeError("bots.get")),
      );
      const row = rows[0];
      return row === undefined ? null : yield* decodeBotRow(row);
    }),

    getBotByHandle: Effect.fn("BotStore.getBotByHandle")(function* (handle) {
      const rows = yield* sql<BotRow>`
        SELECT * FROM bots WHERE handle = ${handle} AND archived_at IS NULL LIMIT 1
      `.pipe(Effect.mapError(storeError("bots.getByHandle")));
      const row = rows[0];
      return row === undefined ? null : yield* decodeBotRow(row);
    }),

    listBots: Effect.fn("BotStore.listBots")(function* (input) {
      const rows = yield* sql<BotRow>`
        SELECT * FROM bots
        WHERE ${sql.and(input?.includeArchived === true ? [] : [sql`archived_at IS NULL`])}
        ORDER BY handle ASC, id ASC
      `.pipe(Effect.mapError(storeError("bots.list")));
      return yield* Effect.forEach(rows, decodeBotRow);
    }),

    updateBot: Effect.fn("BotStore.updateBot")(function* (
      bot: BotRecord,
      syncIdentity?: Effect.Effect<unknown, BotStoreError>,
    ) {
      const payloadJson = yield* encodeBot(bot).pipe(Effect.mapError(storeError("bots.encode")));
      const update = sql`
        UPDATE bots SET
          handle = ${bot.handle}, payload_json = ${payloadJson}, archived_at = ${bot.archivedAt},
          created_at = ${bot.createdAt}, updated_at = ${bot.updatedAt}
        WHERE id = ${bot.id}
        RETURNING id
      `.pipe(Effect.mapError(storeError("bots.update")));
      if (syncIdentity === undefined) {
        return (yield* update).length > 0;
      }
      return yield* sql
        .withTransaction(
          Effect.gen(function* () {
            if ((yield* update).length === 0) return false;
            yield* syncIdentity;
            return true;
          }),
        )
        .pipe(
          Effect.catchTags({ SqlError: (error) => Effect.fail(storeError("bots.update")(error)) }),
        );
    }),

    claimHatchCheckupOffer: Effect.fn("BotStore.claimHatchCheckupOffer")(function* (id) {
      const at = DateTime.formatIso(yield* DateTime.now);
      const rows = yield* sql`
        INSERT OR IGNORE INTO bot_router_cursor (key, last_sequence, updated_at)
        VALUES (${`hatch:checkup:${id}`}, 1, ${at})
        RETURNING key
      `.pipe(Effect.mapError(storeError("bots.claimHatchCheckupOffer")));
      return rows.length > 0;
    }),

    deleteBot: Effect.fn("BotStore.deleteBot")(function* (id) {
      return yield* sql
        .withTransaction(
          Effect.gen(function* () {
            yield* sql`DELETE FROM bot_schedule_links WHERE bot_id = ${id}`;
            const rows = yield* sql`DELETE FROM bots WHERE id = ${id} RETURNING id`;
            return rows.length > 0;
          }),
        )
        .pipe(Effect.mapError(storeError("bots.delete")));
    }),

    upsertInboxItem: Effect.fn("BotStore.upsertInboxItem")(function* (item) {
      return yield* sql
        .withTransaction(
          Effect.gen(function* () {
            const existingRows = yield* sql<BotInboxItemRow>`
              SELECT * FROM bot_inbox_items
              WHERE id = ${item.id} OR (
                ${item.runtimeRequestId !== null} AND bot_id = ${item.botId}
                AND thread_id = ${item.threadId} AND runtime_request_id = ${item.runtimeRequestId}
              )
              ORDER BY created_at ASC, id ASC
              LIMIT 1
            `;
            const existing = existingRows[0];
            const merged: BotInboxItem =
              existing === undefined
                ? item
                : {
                    ...item,
                    id: existing.id as BotInboxItem["id"],
                    createdAt: existing.created_at,
                    // Once a person or expiry has closed the item, a retried event does not reopen it.
                    ...(existing.status === "pending"
                      ? {}
                      : {
                          status: existing.status as BotInboxItem["status"],
                          resolvedAt: existing.resolved_at,
                        }),
                  };
            const payloadJson = yield* encodeInboxItem(merged);
            yield* insertInboxRow(merged, payloadJson);
            yield* updateInboxRow(merged, payloadJson);
            return merged;
          }),
        )
        .pipe(Effect.mapError(storeError("bot_inbox_items.upsert")));
    }),

    getInboxItem: Effect.fn("BotStore.getInboxItem")(function* (id) {
      const rows = yield* sql<BotInboxItemRow>`
        SELECT * FROM bot_inbox_items WHERE id = ${id}
      `.pipe(Effect.mapError(storeError("bot_inbox_items.get")));
      const row = rows[0];
      return row === undefined ? null : yield* decodeInboxRow(row);
    }),

    listInboxItems: Effect.fn("BotStore.listInboxItems")(function* (filter) {
      const rows = yield* sql<BotInboxItemRow>`
        SELECT * FROM bot_inbox_items
        WHERE ${sql.and([
          ...(filter?.botId === undefined ? [] : [sql`bot_id = ${filter.botId}`]),
          ...(filter?.status === undefined ? [] : [sql`status = ${filter.status}`]),
        ])}
        ORDER BY created_at ASC, id ASC
      `.pipe(Effect.mapError(storeError("bot_inbox_items.list")));
      return yield* Effect.forEach(rows, decodeInboxRow);
    }),

    updateInboxItemStatus: Effect.fn("BotStore.updateInboxItemStatus")(function* (id, status) {
      return yield* sql
        .withTransaction(
          Effect.gen(function* () {
            const rows = yield* sql<BotInboxItemRow>`
              SELECT * FROM bot_inbox_items WHERE id = ${id}
            `;
            const row = rows[0];
            if (row === undefined) return null;
            const current = yield* decodeInboxItem(row.payload_json);
            const at = DateTime.formatIso(yield* DateTime.now);
            const next: BotInboxItem = {
              ...current,
              status,
              updatedAt: at,
              resolvedAt: status === "pending" ? null : at,
            };
            const payloadJson = yield* encodeInboxItem(next);
            yield* sql`
              UPDATE bot_inbox_items
              SET status = ${status}, payload_json = ${payloadJson}, updated_at = ${at},
                  resolved_at = ${next.resolvedAt}
              WHERE id = ${id}
            `;
            return next;
          }),
        )
        .pipe(Effect.mapError(storeError("bot_inbox_items.updateStatus")));
    }),

    createHandoff: Effect.fn("BotStore.createHandoff")(function* (handoff) {
      const payloadJson = yield* encodeHandoff(handoff).pipe(
        Effect.mapError(storeError("bot_handoffs.encode")),
      );
      yield* sql`
        INSERT INTO bot_handoffs (
          id, from_bot_id, to_bot_id, source_thread_id, target_thread_id, status, depth,
          payload_json, created_at, updated_at, completed_at
        ) VALUES (
          ${handoff.id}, ${handoff.fromBotId}, ${handoff.toBotId}, ${handoff.sourceThreadId},
          ${handoff.targetThreadId}, ${handoff.status}, ${handoff.depth}, ${payloadJson},
          ${handoff.createdAt}, ${handoff.updatedAt}, ${handoff.completedAt}
        )
      `.pipe(Effect.mapError(storeError("bot_handoffs.insert")));
    }),

    getHandoff: Effect.fn("BotStore.getHandoff")(function* (id) {
      const rows = yield* sql<BotHandoffRow>`
        SELECT * FROM bot_handoffs WHERE id = ${id}
      `.pipe(Effect.mapError(storeError("bot_handoffs.get")));
      const row = rows[0];
      return row === undefined ? null : yield* decodeHandoffRow(row);
    }),

    listHandoffs: Effect.fn("BotStore.listHandoffs")(function* (filter) {
      const activeOnly = filter?.activeOnly === true;
      const rows = yield* sql<BotHandoffRow>`
        SELECT * FROM bot_handoffs
        WHERE ${sql.and([
          ...(filter?.botId === undefined
            ? []
            : [sql`(from_bot_id = ${filter.botId} OR to_bot_id = ${filter.botId})`]),
          ...(activeOnly ? [sql`status IN ('pending', 'working')`] : []),
        ])}
        ORDER BY created_at ASC, id ASC
      `.pipe(Effect.mapError(storeError("bot_handoffs.list")));
      return yield* Effect.forEach(rows, decodeHandoffRow);
    }),

    listActiveHandoffs: Effect.gen(function* () {
      const rows = yield* sql<BotHandoffRow>`
        SELECT * FROM bot_handoffs
        WHERE ${sql.in("status", activeHandoffStatuses)}
        ORDER BY created_at ASC, id ASC
      `.pipe(Effect.mapError(storeError("bot_handoffs.listActive")));
      return yield* Effect.forEach(rows, decodeHandoffRow);
    }),

    updateHandoff: Effect.fn("BotStore.updateHandoff")(function* (handoff) {
      const payloadJson = yield* encodeHandoff(handoff).pipe(
        Effect.mapError(storeError("bot_handoffs.encode")),
      );
      const rows = yield* sql`
        UPDATE bot_handoffs SET
          from_bot_id = ${handoff.fromBotId}, to_bot_id = ${handoff.toBotId},
          source_thread_id = ${handoff.sourceThreadId}, target_thread_id = ${handoff.targetThreadId},
          status = ${handoff.status}, depth = ${handoff.depth}, payload_json = ${payloadJson},
          created_at = ${handoff.createdAt}, updated_at = ${handoff.updatedAt},
          completed_at = ${handoff.completedAt}
        WHERE id = ${handoff.id}
        RETURNING id
      `.pipe(Effect.mapError(storeError("bot_handoffs.update")));
      return rows.length > 0;
    }),

    setScheduleBotLink: Effect.fn("BotStore.setScheduleBotLink")(
      function* (scheduledTaskId, botId) {
        const updatedAt = DateTime.formatIso(yield* DateTime.now);
        yield* sql`
        INSERT INTO bot_schedule_links (scheduled_task_id, bot_id, updated_at)
        VALUES (${scheduledTaskId}, ${botId}, ${updatedAt})
        ON CONFLICT (scheduled_task_id) DO UPDATE SET
          bot_id = excluded.bot_id,
          updated_at = excluded.updated_at
      `.pipe(Effect.mapError(storeError("bot_schedule_links.set")));
      },
    ),

    deleteScheduleBotLink: Effect.fn("BotStore.deleteScheduleBotLink")(function* (scheduledTaskId) {
      yield* sql`
        DELETE FROM bot_schedule_links WHERE scheduled_task_id = ${scheduledTaskId}
      `.pipe(Effect.mapError(storeError("bot_schedule_links.delete")));
    }),

    listScheduleBotLinks: Effect.fn("BotStore.listScheduleBotLinks")(function* () {
      const rows = yield* sql<{
        readonly scheduled_task_id: string;
        readonly bot_id: string;
        readonly updated_at: string;
      }>`
        SELECT scheduled_task_id, bot_id, updated_at
        FROM bot_schedule_links
        ORDER BY scheduled_task_id ASC
      `.pipe(Effect.mapError(storeError("bot_schedule_links.list")));
      return rows.map((row) => ({
        scheduledTaskId: row.scheduled_task_id as ScheduledTaskId,
        botId: row.bot_id as BotId,
        updatedAt: row.updated_at,
      }));
    }),

    getGlobalSettings: Effect.gen(function* () {
      const rows = yield* sql<{ readonly value_json: string }>`
        SELECT value_json FROM bot_settings WHERE key = ${GLOBAL_SETTINGS_KEY}
      `.pipe(Effect.mapError(storeError("bot_settings.get")));
      const row = rows[0];
      if (row === undefined) return DEFAULT_BOT_GLOBAL_SETTINGS;
      // A row an older or newer build cannot read falls back to defaults rather than failing bots.
      return yield* decodeGlobalSettings(row.value_json).pipe(
        Effect.orElseSucceed(() => DEFAULT_BOT_GLOBAL_SETTINGS),
      );
    }),

    setGlobalSettings: Effect.fn("BotStore.setGlobalSettings")(function* (settings) {
      const valueJson = yield* encodeGlobalSettings(settings).pipe(
        Effect.mapError(storeError("bot_settings.encode")),
      );
      const updatedAt = DateTime.formatIso(yield* DateTime.now);
      yield* sql`
        INSERT INTO bot_settings (key, value_json, updated_at)
        VALUES (${GLOBAL_SETTINGS_KEY}, ${valueJson}, ${updatedAt})
        ON CONFLICT (key) DO UPDATE SET
          value_json = excluded.value_json,
          updated_at = excluded.updated_at
      `.pipe(Effect.mapError(storeError("bot_settings.set")));
      return settings;
    }),

    getRouterCursor: Effect.fn("BotStore.getRouterCursor")(function* (key) {
      const rows = yield* sql<{ readonly last_sequence: number | bigint }>`
        SELECT last_sequence FROM bot_router_cursor WHERE key = ${key}
      `.pipe(Effect.mapError(storeError("bot_router_cursor.get")));
      return Number(rows[0]?.last_sequence ?? 0);
    }),

    advanceRouterCursor: Effect.fn("BotStore.advanceRouterCursor")(function* (key, lastSequence) {
      return yield* sql
        .withTransaction(
          Effect.gen(function* () {
            const at = DateTime.formatIso(yield* DateTime.now);
            yield* sql`
              INSERT INTO bot_router_cursor (key, last_sequence, updated_at)
              VALUES (${key}, ${lastSequence}, ${at})
              ON CONFLICT (key) DO UPDATE SET
                last_sequence = MAX(bot_router_cursor.last_sequence, excluded.last_sequence),
                updated_at = excluded.updated_at
            `;
            const rows = yield* sql<{ readonly last_sequence: number | bigint }>`
              SELECT last_sequence FROM bot_router_cursor WHERE key = ${key}
            `;
            return Number(rows[0]?.last_sequence ?? lastSequence);
          }),
        )
        .pipe(Effect.mapError(storeError("bot_router_cursor.advance")));
    }),
  });
});

export const layer = Layer.effect(
  BotStore,
  Effect.gen(function* () {
    const config = yield* ServerConfig.ServerConfig;
    const path = yield* Path.Path;
    return yield* make(path.join(config.stateDir, "bots"));
  }),
);

export const layerTest = (filename = ":memory:") =>
  Layer.effect(BotStore, make()).pipe(Layer.provideMerge(BotDatabase.layer({ filename })));
