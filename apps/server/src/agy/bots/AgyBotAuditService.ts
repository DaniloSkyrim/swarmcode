import type {
  AgyBotAuditListInput,
  AgyBotAuditListResult,
  AgyBotExecutionFailoverEvent,
  AgyBotExecutionRecord,
  AgyBotExecutionStatus,
  AgyBotExecutionToolInvocation,
  AgyBotExecutionTriggerKind,
  BotId,
  ThreadId,
} from "@t3tools/contracts";
import * as Context from "effect/Context";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";

import * as AgyDatabase from "../AgyDatabase.ts";

const DEFAULT_AUDIT_LIMIT = 25;
const MAX_AUDIT_LIMIT = 100;
const encodeJsonUnknown = Schema.encodeUnknownEffect(Schema.fromJsonString(Schema.Unknown));

export class AgyBotAuditError extends Schema.TaggedError<AgyBotAuditError>()("AgyBotAuditError", {
  operation: Schema.String,
  botId: Schema.optional(Schema.String),
  cause: Schema.Defect(),
}) {
  override get message(): string {
    return "Failed to access bot execution audit trail.";
  }
}

interface ExecutionRow {
  readonly id: string;
  readonly bot_id: string;
  readonly thread_id: string;
  readonly run_id: string | null;
  readonly trigger_kind: string;
  readonly trigger_label: string;
  readonly trigger_id: string | null;
  readonly status: string;
  readonly model_used: string | null;
  readonly failover_json: string;
  readonly tools_json: string;
  readonly tokens_in: number;
  readonly tokens_out: number;
  readonly cached_tokens: number;
  readonly estimated_cost_usd: number | null;
  readonly duration_ms: number | null;
  readonly summary: string | null;
  readonly error: string | null;
  readonly started_at: string;
  readonly finished_at: string | null;
}

interface AuditCursor {
  readonly s: string;
  readonly i: string;
}

function encodeCursor(record: Pick<AgyBotExecutionRecord, "startedAt" | "id">): string {
  return Buffer.from(JSON.stringify({ s: record.startedAt, i: record.id }), "utf8").toString(
    "base64url",
  );
}

function decodeCursor(raw: string): AuditCursor | null {
  try {
    const parsed = JSON.parse(Buffer.from(raw, "base64url").toString("utf8")) as unknown;
    if (
      typeof parsed === "object" &&
      parsed !== null &&
      typeof (parsed as { s?: unknown }).s === "string" &&
      typeof (parsed as { i?: unknown }).i === "string"
    ) {
      return { s: (parsed as AuditCursor).s, i: (parsed as AuditCursor).i };
    }
    return null;
  } catch {
    return null;
  }
}

function parseFailovers(json: string): Array<AgyBotExecutionFailoverEvent> {
  try {
    const parsed = JSON.parse(json) as unknown;
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(
      (entry): entry is AgyBotExecutionFailoverEvent =>
        typeof entry === "object" &&
        entry !== null &&
        typeof (entry as AgyBotExecutionFailoverEvent).from === "string" &&
        typeof (entry as AgyBotExecutionFailoverEvent).to === "string" &&
        typeof (entry as AgyBotExecutionFailoverEvent).reason === "string" &&
        typeof (entry as AgyBotExecutionFailoverEvent).at === "string",
    );
  } catch {
    return [];
  }
}

function parseTools(json: string): Array<AgyBotExecutionToolInvocation> {
  try {
    const parsed = JSON.parse(json) as unknown;
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter(
        (entry): entry is AgyBotExecutionToolInvocation =>
          typeof entry === "object" &&
          entry !== null &&
          typeof (entry as AgyBotExecutionToolInvocation).name === "string",
      )
      .map((entry) => ({
        name: entry.name,
        count: Math.max(0, Math.floor(Number(entry.count) || 0)),
        errorCount: Math.max(0, Math.floor(Number(entry.errorCount) || 0)),
      }));
  } catch {
    return [];
  }
}

function normalizeExecutionStatus(raw: string): AgyBotExecutionStatus {
  switch (raw) {
    case "running":
    case "paused":
    case "completed":
    case "failed":
    case "cancelled":
      return raw;
    default:
      return "cancelled";
  }
}

function rowToRecord(row: ExecutionRow): AgyBotExecutionRecord {
  return {
    id: row.id,
    botId: row.bot_id as BotId,
    threadId: row.thread_id as ThreadId,
    runId: row.run_id,
    triggerKind: row.trigger_kind as AgyBotExecutionTriggerKind,
    triggerLabel: row.trigger_label,
    triggerId: row.trigger_id,
    status: normalizeExecutionStatus(row.status),
    modelUsed: row.model_used,
    failoverEvents: parseFailovers(row.failover_json),
    toolsInvoked: parseTools(row.tools_json),
    tokensIn: Math.max(0, Math.floor(Number(row.tokens_in) || 0)),
    tokensOut: Math.max(0, Math.floor(Number(row.tokens_out) || 0)),
    cachedTokens: Math.max(0, Math.floor(Number(row.cached_tokens) || 0)),
    estimatedCostUsd: row.estimated_cost_usd === null ? null : Number(row.estimated_cost_usd),
    durationMs: row.duration_ms === null ? null : Math.max(0, Math.floor(Number(row.duration_ms))),
    summary: row.summary,
    error: row.error,
    startedAt: row.started_at,
    finishedAt: row.finished_at,
  };
}

export interface AgyBotAuditStartInput {
  readonly id?: string | undefined;
  readonly botId: BotId;
  readonly threadId: ThreadId;
  readonly runId?: string | null | undefined;
  readonly triggerKind: AgyBotExecutionTriggerKind;
  readonly triggerLabel: string;
  readonly triggerId?: string | null | undefined;
  readonly status?: AgyBotExecutionStatus | undefined;
  readonly modelUsed?: string | null | undefined;
  readonly summary?: string | null | undefined;
  readonly startedAt?: string | undefined;
}

export interface AgyBotAuditUpdatePatch {
  readonly runId?: string | null | undefined;
  readonly status?: AgyBotExecutionStatus | undefined;
  readonly modelUsed?: string | null | undefined;
  readonly tokensIn?: number | undefined;
  readonly tokensOut?: number | undefined;
  readonly cachedTokens?: number | undefined;
  readonly estimatedCostUsd?: number | null | undefined;
  readonly durationMs?: number | null | undefined;
  readonly summary?: string | null | undefined;
  readonly error?: string | null | undefined;
  readonly finishedAt?: string | null | undefined;
}

export interface AgyBotAuditFinishInput {
  readonly status: AgyBotExecutionStatus;
  readonly modelUsed?: string | null | undefined;
  readonly tokensIn?: number | undefined;
  readonly tokensOut?: number | undefined;
  readonly cachedTokens?: number | undefined;
  readonly estimatedCostUsd?: number | null | undefined;
  readonly durationMs?: number | null | undefined;
  readonly summary?: string | null | undefined;
  readonly error?: string | null | undefined;
  readonly finishedAt?: string | undefined;
}

export class AgyBotAuditService extends Context.Service<
  AgyBotAuditService,
  {
    readonly recordStart: (
      input: AgyBotAuditStartInput,
    ) => Effect.Effect<AgyBotExecutionRecord, AgyBotAuditError>;
    readonly recordUpdate: (
      id: string,
      patch: AgyBotAuditUpdatePatch,
    ) => Effect.Effect<AgyBotExecutionRecord | null, AgyBotAuditError>;
    readonly recordFailover: (
      id: string,
      event: AgyBotExecutionFailoverEvent,
    ) => Effect.Effect<AgyBotExecutionRecord | null, AgyBotAuditError>;
    readonly recordToolInvocation: (
      id: string,
      toolName: string,
      isError?: boolean,
      options?: { readonly errorOnly?: boolean },
    ) => Effect.Effect<AgyBotExecutionRecord | null, AgyBotAuditError>;
    readonly recordFinish: (
      id: string,
      input: AgyBotAuditFinishInput,
    ) => Effect.Effect<AgyBotExecutionRecord | null, AgyBotAuditError>;
    readonly getById: (id: string) => Effect.Effect<AgyBotExecutionRecord | null, AgyBotAuditError>;
    readonly findByRunId: (
      runId: string,
    ) => Effect.Effect<AgyBotExecutionRecord | null, AgyBotAuditError>;
    readonly findLatestRunningByThread: (
      botId: BotId,
      threadId: ThreadId,
    ) => Effect.Effect<AgyBotExecutionRecord | null, AgyBotAuditError>;
    readonly list: (
      input: AgyBotAuditListInput,
    ) => Effect.Effect<AgyBotAuditListResult, AgyBotAuditError>;
  }
>()("t3/agy/bots/AgyBotAuditService") {}

const make = Effect.gen(function* () {
  const db = yield* AgyDatabase.AgyDatabase;
  const random = yield* SecureRandom.SecureRandom;
  const nextUuid = () => random.uuidV4().pipe(Effect.orDie);

  const getById = Effect.fn("AgyBotAuditService.getById")(function* (id: string) {
    const rows = yield* db.sql<ExecutionRow>`
      SELECT * FROM agy_bot_executions WHERE id = ${id} LIMIT 1
    `.pipe(Effect.mapError((cause) => new AgyBotAuditError({ operation: "getById", cause })));
    const row = rows[0];
    return row === undefined ? null : rowToRecord(row);
  });

  const findByRunId = Effect.fn("AgyBotAuditService.findByRunId")(function* (runId: string) {
    const rows = yield* db.sql<ExecutionRow>`
      SELECT * FROM agy_bot_executions WHERE run_id = ${runId} ORDER BY started_at DESC LIMIT 1
    `.pipe(Effect.mapError((cause) => new AgyBotAuditError({ operation: "findByRunId", cause })));
    const row = rows[0];
    return row === undefined ? null : rowToRecord(row);
  });

  const findLatestRunningByThread = Effect.fn("AgyBotAuditService.findLatestRunningByThread")(
    function* (botId: BotId, threadId: ThreadId) {
      const rows = yield* db.sql<ExecutionRow>`
        SELECT * FROM agy_bot_executions
        WHERE bot_id = ${botId} AND thread_id = ${threadId} AND status = 'running' AND finished_at IS NULL
        ORDER BY started_at DESC, id DESC
        LIMIT 1
      `.pipe(
        Effect.mapError(
          (cause) => new AgyBotAuditError({ operation: "findLatestRunningByThread", botId, cause }),
        ),
      );
      const row = rows[0];
      return row === undefined ? null : rowToRecord(row);
    },
  );

  const recordStart = Effect.fn("AgyBotAuditService.recordStart")(function* (
    input: AgyBotAuditStartInput,
  ) {
    const now = input.startedAt ?? DateTime.formatIso(yield* DateTime.now);
    const id = input.id ?? `exec:${yield* nextUuid()}`;
    const status: AgyBotExecutionStatus = input.status ?? "running";
    const runId = input.runId ?? null;
    const triggerId = input.triggerId ?? null;
    const modelUsed = input.modelUsed ?? null;
    const summary = input.summary ?? null;
    yield* db.sql`
      INSERT INTO agy_bot_executions (
        id, bot_id, thread_id, run_id, trigger_kind, trigger_label, trigger_id, status,
        model_used, failover_json, tools_json, tokens_in, tokens_out, cached_tokens,
        estimated_cost_usd, duration_ms, summary, error, started_at, finished_at
      ) VALUES (
        ${id}, ${input.botId}, ${input.threadId}, ${runId}, ${input.triggerKind},
        ${input.triggerLabel}, ${triggerId}, ${status}, ${modelUsed}, '[]', '[]',
        0, 0, 0, NULL, NULL, ${summary}, NULL, ${now}, NULL
      )
    `.pipe(
      Effect.mapError(
        (cause) => new AgyBotAuditError({ operation: "recordStart", botId: input.botId, cause }),
      ),
    );
    return {
      id,
      botId: input.botId,
      threadId: input.threadId,
      runId,
      triggerKind: input.triggerKind,
      triggerLabel: input.triggerLabel,
      triggerId,
      status,
      modelUsed,
      failoverEvents: [],
      toolsInvoked: [],
      tokensIn: 0,
      tokensOut: 0,
      cachedTokens: 0,
      estimatedCostUsd: null,
      durationMs: null,
      summary,
      error: null,
      startedAt: now,
      finishedAt: null,
    } satisfies AgyBotExecutionRecord;
  });

  const recordUpdate = Effect.fn("AgyBotAuditService.recordUpdate")(function* (
    id: string,
    patch: AgyBotAuditUpdatePatch,
  ) {
    const existing = yield* getById(id);
    if (existing === null) return null;
    const runId = patch.runId !== undefined ? patch.runId : existing.runId;
    const status = patch.status ?? existing.status;
    const modelUsed = patch.modelUsed !== undefined ? patch.modelUsed : existing.modelUsed;
    const tokensIn =
      patch.tokensIn !== undefined ? Math.max(0, Math.floor(patch.tokensIn)) : existing.tokensIn;
    const tokensOut =
      patch.tokensOut !== undefined ? Math.max(0, Math.floor(patch.tokensOut)) : existing.tokensOut;
    const cachedTokens =
      patch.cachedTokens !== undefined
        ? Math.max(0, Math.floor(patch.cachedTokens))
        : existing.cachedTokens;
    const estimatedCostUsd =
      patch.estimatedCostUsd !== undefined ? patch.estimatedCostUsd : existing.estimatedCostUsd;
    const durationMs =
      patch.durationMs !== undefined
        ? patch.durationMs === null
          ? null
          : Math.max(0, Math.floor(patch.durationMs))
        : existing.durationMs;
    const summary = patch.summary !== undefined ? patch.summary : existing.summary;
    const error = patch.error !== undefined ? patch.error : existing.error;
    const finishedAt = patch.finishedAt !== undefined ? patch.finishedAt : existing.finishedAt;

    yield* db.sql`
      UPDATE agy_bot_executions
      SET run_id = ${runId},
          status = ${status},
          model_used = ${modelUsed},
          tokens_in = ${tokensIn},
          tokens_out = ${tokensOut},
          cached_tokens = ${cachedTokens},
          estimated_cost_usd = ${estimatedCostUsd},
          duration_ms = ${durationMs},
          summary = ${summary},
          error = ${error},
          finished_at = ${finishedAt}
      WHERE id = ${id}
    `.pipe(
      Effect.mapError(
        (cause) =>
          new AgyBotAuditError({ operation: "recordUpdate", botId: existing.botId, cause }),
      ),
    );
    return {
      ...existing,
      runId,
      status,
      modelUsed,
      tokensIn,
      tokensOut,
      cachedTokens,
      estimatedCostUsd,
      durationMs,
      summary,
      error,
      finishedAt,
    } satisfies AgyBotExecutionRecord;
  });

  const recordFailover = Effect.fn("AgyBotAuditService.recordFailover")(function* (
    id: string,
    event: AgyBotExecutionFailoverEvent,
  ) {
    const existing = yield* getById(id);
    if (existing === null) return null;
    const nextEvents = [...existing.failoverEvents, event];
    const json = yield* encodeJsonUnknown(nextEvents).pipe(
      Effect.mapError(
        (cause) =>
          new AgyBotAuditError({ operation: "recordFailover", botId: existing.botId, cause }),
      ),
    );
    yield* db.sql`
      UPDATE agy_bot_executions
      SET failover_json = ${json},
          model_used = ${event.to}
      WHERE id = ${id}
    `.pipe(
      Effect.mapError(
        (cause) =>
          new AgyBotAuditError({ operation: "recordFailover", botId: existing.botId, cause }),
      ),
    );
    return {
      ...existing,
      failoverEvents: nextEvents,
      modelUsed: event.to,
    } satisfies AgyBotExecutionRecord;
  });

  const recordToolInvocation = Effect.fn("AgyBotAuditService.recordToolInvocation")(function* (
    id: string,
    toolName: string,
    isError = false,
    options?: { readonly errorOnly?: boolean },
  ) {
    const trimmed = toolName.trim();
    if (trimmed.length === 0) return yield* getById(id);
    const existing = yield* getById(id);
    if (existing === null) return null;
    const nextTools = existing.toolsInvoked.map((entry) => ({ ...entry }));
    const found = nextTools.find((entry) => entry.name === trimmed);
    if (found !== undefined) {
      if (options?.errorOnly !== true) {
        found.count += 1;
      }
      if (isError || options?.errorOnly === true) found.errorCount += 1;
    } else {
      nextTools.push({
        name: trimmed,
        count: 1,
        errorCount: isError || options?.errorOnly === true ? 1 : 0,
      });
    }
    const json = yield* encodeJsonUnknown(nextTools).pipe(
      Effect.mapError(
        (cause) =>
          new AgyBotAuditError({
            operation: "recordToolInvocation",
            botId: existing.botId,
            cause,
          }),
      ),
    );
    yield* db.sql`
      UPDATE agy_bot_executions
      SET tools_json = ${json}
      WHERE id = ${id}
    `.pipe(
      Effect.mapError(
        (cause) =>
          new AgyBotAuditError({
            operation: "recordToolInvocation",
            botId: existing.botId,
            cause,
          }),
      ),
    );
    return {
      ...existing,
      toolsInvoked: nextTools,
    } satisfies AgyBotExecutionRecord;
  });

  const recordFinish = Effect.fn("AgyBotAuditService.recordFinish")(function* (
    id: string,
    input: AgyBotAuditFinishInput,
  ) {
    const existing = yield* getById(id);
    if (existing === null) return null;
    const finishedAt = input.finishedAt ?? DateTime.formatIso(yield* DateTime.now);
    const computedDurationMs = (() => {
      if (input.durationMs !== undefined) return input.durationMs;
      const startMs = Date.parse(existing.startedAt);
      const endMs = Date.parse(finishedAt);
      if (Number.isFinite(startMs) && Number.isFinite(endMs) && endMs >= startMs) {
        return Math.floor(endMs - startMs);
      }
      return existing.durationMs;
    })();
    return yield* recordUpdate(id, {
      status: input.status,
      ...(input.modelUsed === undefined ? {} : { modelUsed: input.modelUsed }),
      ...(input.tokensIn === undefined ? {} : { tokensIn: input.tokensIn }),
      ...(input.tokensOut === undefined ? {} : { tokensOut: input.tokensOut }),
      ...(input.cachedTokens === undefined ? {} : { cachedTokens: input.cachedTokens }),
      ...(input.estimatedCostUsd === undefined ? {} : { estimatedCostUsd: input.estimatedCostUsd }),
      durationMs: computedDurationMs,
      ...(input.summary === undefined ? {} : { summary: input.summary }),
      ...(input.error === undefined ? {} : { error: input.error }),
      finishedAt,
    });
  });

  const list = Effect.fn("AgyBotAuditService.list")(function* (input: AgyBotAuditListInput) {
    const limit = Math.max(1, Math.min(MAX_AUDIT_LIMIT, input.limit ?? DEFAULT_AUDIT_LIMIT));
    const cursor = input.cursor !== undefined ? decodeCursor(input.cursor) : null;
    if (input.cursor !== undefined && cursor === null) {
      return yield* new AgyBotAuditError({
        operation: "list",
        botId: input.botId,
        cause: new Error("Invalid audit pagination cursor."),
      });
    }

    const statusFilter = input.status ?? null;
    const triggerKindFilter = input.triggerKind ?? null;

    const totalRows = yield* db.sql<{ readonly count: number | bigint }>`
      SELECT COUNT(*) AS count
      FROM agy_bot_executions
      WHERE bot_id = ${input.botId}
        AND (${statusFilter} IS NULL OR status = ${statusFilter})
        AND (${triggerKindFilter} IS NULL OR trigger_kind = ${triggerKindFilter})
    `.pipe(
      Effect.mapError(
        (cause) => new AgyBotAuditError({ operation: "listCount", botId: input.botId, cause }),
      ),
    );
    const total = Number(totalRows[0]?.count ?? 0);

    const fetchLimit = limit + 1;
    const rows =
      cursor === null
        ? yield* db.sql<ExecutionRow>`
            SELECT *
            FROM agy_bot_executions
            WHERE bot_id = ${input.botId}
              AND (${statusFilter} IS NULL OR status = ${statusFilter})
              AND (${triggerKindFilter} IS NULL OR trigger_kind = ${triggerKindFilter})
            ORDER BY started_at DESC, id DESC
            LIMIT ${fetchLimit}
          `.pipe(
            Effect.mapError(
              (cause) => new AgyBotAuditError({ operation: "list", botId: input.botId, cause }),
            ),
          )
        : yield* db.sql<ExecutionRow>`
            SELECT *
            FROM agy_bot_executions
            WHERE bot_id = ${input.botId}
              AND (${statusFilter} IS NULL OR status = ${statusFilter})
              AND (${triggerKindFilter} IS NULL OR trigger_kind = ${triggerKindFilter})
              AND (started_at < ${cursor.s} OR (started_at = ${cursor.s} AND id < ${cursor.i}))
            ORDER BY started_at DESC, id DESC
            LIMIT ${fetchLimit}
          `.pipe(
            Effect.mapError(
              (cause) =>
                new AgyBotAuditError({ operation: "listCursor", botId: input.botId, cause }),
            ),
          );

    const hasMore = rows.length > limit;
    const pageRows = hasMore ? rows.slice(0, limit) : rows;
    const records = pageRows.map(rowToRecord);
    const last = records[records.length - 1];
    const nextCursor = hasMore && last !== undefined ? encodeCursor(last) : null;

    return {
      records,
      nextCursor,
      hasMore,
      total,
    } satisfies AgyBotAuditListResult;
  });

  return AgyBotAuditService.of({
    recordStart,
    recordUpdate,
    recordFailover,
    recordToolInvocation,
    recordFinish,
    getById,
    findByRunId,
    findLatestRunningByThread,
    list,
  });
});

export const layer = Layer.effect(AgyBotAuditService, make);
