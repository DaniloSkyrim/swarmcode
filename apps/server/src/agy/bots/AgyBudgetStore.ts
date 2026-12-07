import {
  defaultAgyBotBudgetUsageSnapshot,
  type AgyBotBudgetStatus,
  type AgyBotBudgetUsageSnapshot,
  type AgyOperationalBudget,
  type BotId,
  type RunId,
  type ThreadId,
} from "@t3tools/contracts";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as PubSub from "effect/PubSub";
import * as Schema from "effect/Schema";
import type * as Scope from "effect/Scope";

import * as AgyDatabase from "../AgyDatabase.ts";
import * as AgyBotProfileService from "./AgyBotProfileService.ts";

const FLOAT_PERCENT_EPSILON = 1e-7;

export class AgyBudgetStoreError extends Schema.TaggedError<AgyBudgetStoreError>()(
  "AgyBudgetStoreError",
  {
    operation: Schema.String,
    botId: Schema.optional(Schema.String),
    cause: Schema.Defect(),
  },
) {
  override get message(): string {
    return "Failed to read or update bot budget accounting.";
  }
}

export interface AgyPreTurnBudgetDecision {
  readonly allowed: boolean;
  readonly action: "allow" | "warn" | "pause_and_ask" | "stop";
  readonly snapshot: AgyBotBudgetUsageSnapshot;
  readonly reason: string | null;
}

interface BudgetRow {
  readonly bot_id: string;
  readonly day_key: string;
  readonly daily_tokens_used: number;
  readonly daily_spend_usd: number;
  readonly daily_runs_count: number;
  readonly active_run_id: string | null;
  readonly active_run_tokens_used: number;
  readonly active_run_turns_used: number;
  readonly active_run_duration_sec: number;
  readonly active_run_spend_usd: number;
  readonly status: string;
  readonly exceeded_reason: string | null;
  readonly updated_at: string;
}

interface RunUsageRow {
  readonly run_id: string;
  readonly bot_id: string;
  readonly day_key: string;
  readonly tokens_used: number;
  readonly turns_used: number;
  readonly duration_sec: number;
  readonly spend_usd: number;
  readonly active: number;
  readonly updated_at: string;
}

function utcDayKey(now: DateTime.Utc): string {
  return DateTime.formatIso(now).slice(0, 10);
}

interface BudgetEvalMetrics {
  readonly dailyTokensUsed: number;
  readonly dailySpendUsd: number;
  readonly activeRunTokensUsed: number;
  readonly activeRunTurnsUsed: number;
  readonly activeRunDurationSec: number;
}

function evaluateBudgetStatus(
  budget: AgyOperationalBudget,
  metrics: BudgetEvalMetrics,
  options?: { readonly includeRunLimits?: boolean },
): { readonly status: AgyBotBudgetStatus; readonly exceededReason: string | null } {
  const includeRunLimits = options?.includeRunLimits ?? true;
  const threshold = Number.isFinite(budget.warningThresholdPct) ? budget.warningThresholdPct : 80;
  const checks: ReadonlyArray<{
    readonly label: string;
    readonly used: number;
    readonly limit: number | null;
    readonly format: (value: number) => string;
  }> = [
    {
      label: "Daily spend",
      used: metrics.dailySpendUsd,
      limit: budget.maxDailySpendUsd,
      format: (value) => `$${value.toFixed(2)}`,
    },
    {
      label: "Daily tokens",
      used: metrics.dailyTokensUsed,
      limit: budget.maxDailyTokens,
      format: (value) => `${Math.round(value)} tokens`,
    },
    ...(includeRunLimits
      ? [
          {
            label: "Run tokens",
            used: metrics.activeRunTokensUsed,
            limit: budget.maxTokensPerRun,
            format: (value: number) => `${Math.round(value)} tokens`,
          },
          {
            label: "Run turns",
            used: metrics.activeRunTurnsUsed,
            limit: budget.maxTurnsPerRun,
            format: (value: number) => `${Math.round(value)} turns`,
          },
          {
            label: "Run duration",
            used: metrics.activeRunDurationSec,
            limit: budget.maxDurationSec,
            format: (value: number) => `${Math.round(value)}s`,
          },
        ]
      : []),
  ];

  let status: AgyBotBudgetStatus = "ok";
  let exceededReason: string | null = null;

  for (const check of checks) {
    if (check.limit === null || !Number.isFinite(check.limit) || check.limit <= 0) continue;
    const used = Number.isFinite(check.used) && check.used > 0 ? check.used : 0;
    const pct = (used / check.limit) * 100;
    if (pct + FLOAT_PERCENT_EPSILON >= 100) {
      status = "exceeded";
      if (exceededReason === null) {
        exceededReason = `${check.label} limit exceeded (${check.format(used)} / ${check.format(check.limit)}).`;
      }
    } else if (pct + FLOAT_PERCENT_EPSILON >= threshold && status !== "exceeded") {
      status = "warning";
    }
  }

  return { status, exceededReason };
}

function statusSeverity(status: AgyBotBudgetStatus): number {
  if (status === "exceeded") return 2;
  if (status === "warning") return 1;
  return 0;
}

function buildBudgetSnapshot(params: {
  readonly botId: BotId;
  readonly dayKey: string;
  readonly fallbackUpdatedAt: string;
  readonly dailyRow: BudgetRow | undefined;
  readonly runRow: RunUsageRow | undefined;
  readonly budget: AgyOperationalBudget;
}): AgyBotBudgetUsageSnapshot {
  const { botId, dayKey, fallbackUpdatedAt, dailyRow, runRow, budget } = params;
  const dailyTokensUsed = dailyRow
    ? Math.max(0, Math.round(Number(dailyRow.daily_tokens_used)))
    : 0;
  const dailySpendUsd = dailyRow ? Math.max(0, Number(dailyRow.daily_spend_usd)) : 0;
  const dailyRunsCount = dailyRow ? Math.max(0, Math.round(Number(dailyRow.daily_runs_count))) : 0;
  const activeRunId = runRow ? runRow.run_id : null;
  const activeRunTokensUsed = runRow ? Math.max(0, Math.round(Number(runRow.tokens_used))) : 0;
  const activeRunTurnsUsed = runRow ? Math.max(0, Math.round(Number(runRow.turns_used))) : 0;
  const activeRunDurationSec = runRow ? Math.max(0, Math.round(Number(runRow.duration_sec))) : 0;
  const activeRunSpendUsd = runRow ? Math.max(0, Number(runRow.spend_usd)) : 0;

  const evaluated = evaluateBudgetStatus(
    budget,
    {
      dailyTokensUsed,
      dailySpendUsd,
      activeRunTokensUsed,
      activeRunTurnsUsed,
      activeRunDurationSec,
    },
    { includeRunLimits: runRow !== undefined },
  );

  const updatedAt =
    runRow !== undefined && dailyRow !== undefined
      ? runRow.updated_at >= dailyRow.updated_at
        ? runRow.updated_at
        : dailyRow.updated_at
      : (runRow?.updated_at ?? dailyRow?.updated_at ?? fallbackUpdatedAt);

  return {
    botId,
    dayKey,
    dailyTokensUsed,
    dailySpendUsd,
    dailyRunsCount,
    activeRunId,
    activeRunTokensUsed,
    activeRunTurnsUsed,
    activeRunDurationSec,
    activeRunSpendUsd,
    status: evaluated.status,
    exceededReason: evaluated.exceededReason,
    updatedAt,
  };
}

function pickRepresentativeActiveRun(
  activeRuns: ReadonlyArray<RunUsageRow>,
  dailyTokensUsed: number,
  dailySpendUsd: number,
  budget: AgyOperationalBudget,
): RunUsageRow | undefined {
  let chosen: RunUsageRow | undefined;
  let chosenSeverity = -1;
  for (const run of activeRuns) {
    const evaluated = evaluateBudgetStatus(budget, {
      dailyTokensUsed,
      dailySpendUsd,
      activeRunTokensUsed: Number(run.tokens_used),
      activeRunTurnsUsed: Number(run.turns_used),
      activeRunDurationSec: Number(run.duration_sec),
    });
    const severity = statusSeverity(evaluated.status);
    if (severity > chosenSeverity) {
      chosen = run;
      chosenSeverity = severity;
      if (severity === 2) break;
    }
  }
  return chosen;
}

export class AgyBudgetStore extends Context.Service<
  AgyBudgetStore,
  {
    readonly getUsageSnapshot: (
      botId: BotId,
      runId?: RunId | null,
    ) => Effect.Effect<AgyBotBudgetUsageSnapshot, AgyBudgetStoreError>;
    readonly checkPreTurnBudget: (
      botId: BotId,
      threadId: ThreadId,
    ) => Effect.Effect<AgyPreTurnBudgetDecision, AgyBudgetStoreError>;
    readonly recordRunStarted: (input: {
      readonly botId: BotId;
      readonly runId: RunId;
    }) => Effect.Effect<AgyBotBudgetUsageSnapshot, AgyBudgetStoreError>;
    readonly recordTurnUsage: (input: {
      readonly botId: BotId;
      readonly runId: RunId;
      readonly tokensDelta: number;
      readonly turnsDelta?: number | undefined;
      readonly durationSec?: number | undefined;
      readonly spendUsdDelta?: number | undefined;
    }) => Effect.Effect<AgyBotBudgetUsageSnapshot, AgyBudgetStoreError>;
    readonly clearActiveRun: (
      botId: BotId,
      runId: RunId,
    ) => Effect.Effect<AgyBotBudgetUsageSnapshot, AgyBudgetStoreError>;
    readonly subscribeChanges: Effect.Effect<PubSub.Subscription<BotId>, never, Scope.Scope>;
  }
>()("t3/agy/bots/AgyBudgetStore") {}

const make = Effect.gen(function* () {
  const db = yield* AgyDatabase.AgyDatabase;
  const profiles = yield* AgyBotProfileService.AgyBotProfileService;
  const changes = yield* PubSub.unbounded<BotId>();

  const loadProfileForBudget = (botId: BotId, operation: string) =>
    profiles
      .getProfile(botId)
      .pipe(Effect.mapError((cause) => new AgyBudgetStoreError({ operation, botId, cause })));

  const getUsageSnapshot = Effect.fn("AgyBudgetStore.getUsageSnapshot")(function* (
    botId: BotId,
    runId?: RunId | null,
  ) {
    const now = yield* DateTime.now;
    const nowIso = DateTime.formatIso(now);
    const dayKey = utcDayKey(now);
    const profile = yield* loadProfileForBudget(botId, "getUsageSnapshot");

    const rows = yield* db.sql<BudgetRow>`
      SELECT * FROM agy_bot_budget_usage
      WHERE bot_id = ${botId} AND day_key = ${dayKey}
      LIMIT 1
    `.pipe(
      Effect.mapError(
        (cause) => new AgyBudgetStoreError({ operation: "getUsageSnapshot", botId, cause }),
      ),
    );
    const dailyRow = rows[0];

    let selectedRunRow: RunUsageRow | undefined;
    if (runId != null) {
      const runRows = yield* db.sql<RunUsageRow>`
        SELECT * FROM agy_bot_run_usage
        WHERE run_id = ${runId} AND bot_id = ${botId} AND active = 1
        LIMIT 1
      `.pipe(
        Effect.mapError(
          (cause) => new AgyBudgetStoreError({ operation: "getUsageSnapshot", botId, cause }),
        ),
      );
      selectedRunRow = runRows[0];
    } else {
      const activeRuns = yield* db.sql<RunUsageRow>`
        SELECT * FROM agy_bot_run_usage
        WHERE bot_id = ${botId} AND active = 1
        ORDER BY updated_at DESC
      `.pipe(
        Effect.mapError(
          (cause) => new AgyBudgetStoreError({ operation: "getUsageSnapshot", botId, cause }),
        ),
      );
      selectedRunRow = pickRepresentativeActiveRun(
        activeRuns,
        dailyRow ? Number(dailyRow.daily_tokens_used) : 0,
        dailyRow ? Number(dailyRow.daily_spend_usd) : 0,
        profile.budget,
      );
    }

    if (dailyRow === undefined && selectedRunRow === undefined) {
      return defaultAgyBotBudgetUsageSnapshot(botId, dayKey, nowIso);
    }
    return buildBudgetSnapshot({
      botId,
      dayKey,
      fallbackUpdatedAt: nowIso,
      dailyRow,
      runRow: selectedRunRow,
      budget: profile.budget,
    });
  });

  const checkPreTurnBudget = Effect.fn("AgyBudgetStore.checkPreTurnBudget")(function* (
    botId: BotId,
    _threadId: ThreadId,
  ) {
    const profile = yield* loadProfileForBudget(botId, "checkPreTurnBudget");
    const snapshot = yield* getUsageSnapshot(botId);
    if (profile.paused === true) {
      return {
        allowed: false,
        action: "pause_and_ask",
        snapshot,
        reason: "Bot is paused.",
      } satisfies AgyPreTurnBudgetDecision;
    }

    const dailyCheck = evaluateBudgetStatus(
      profile.budget,
      {
        dailyTokensUsed: snapshot.dailyTokensUsed,
        dailySpendUsd: snapshot.dailySpendUsd,
        activeRunTokensUsed: 0,
        activeRunTurnsUsed: 0,
        activeRunDurationSec: 0,
      },
      { includeRunLimits: false },
    );

    if (dailyCheck.status === "exceeded") {
      if (profile.budget.onExceed === "warn") {
        return {
          allowed: true,
          action: "warn",
          snapshot: {
            ...snapshot,
            status: "exceeded",
            exceededReason: dailyCheck.exceededReason,
          },
          reason: dailyCheck.exceededReason,
        } satisfies AgyPreTurnBudgetDecision;
      }
      return {
        allowed: false,
        action: profile.budget.onExceed,
        snapshot: {
          ...snapshot,
          status: "exceeded",
          exceededReason: dailyCheck.exceededReason,
        },
        reason: dailyCheck.exceededReason,
      } satisfies AgyPreTurnBudgetDecision;
    }

    return {
      allowed: true,
      action: "allow",
      snapshot,
      reason: null,
    } satisfies AgyPreTurnBudgetDecision;
  });

  const recordRunStarted = Effect.fn("AgyBudgetStore.recordRunStarted")(function* (input: {
    readonly botId: BotId;
    readonly runId: RunId;
  }) {
    const now = yield* DateTime.now;
    const nowIso = DateTime.formatIso(now);
    const dayKey = utcDayKey(now);
    const profile = yield* loadProfileForBudget(input.botId, "recordRunStarted");

    const snapshot = yield* db
      .withTransaction(
        Effect.gen(function* () {
          const existingRunRows = yield* db.sql<RunUsageRow>`
            SELECT * FROM agy_bot_run_usage
            WHERE run_id = ${input.runId}
            LIMIT 1
          `;
          const existingRun = existingRunRows[0];
          const isNewRun = existingRun === undefined;

          const activeRunTokensUsed = existingRun ? Number(existingRun.tokens_used) : 0;
          const activeRunTurnsUsed = existingRun ? Number(existingRun.turns_used) : 0;
          const activeRunDurationSec = existingRun ? Number(existingRun.duration_sec) : 0;
          const activeRunSpendUsd = existingRun ? Number(existingRun.spend_usd) : 0;
          const runDayKey = existingRun?.day_key ?? dayKey;

          yield* db.sql`
            INSERT INTO agy_bot_run_usage (
              run_id, bot_id, day_key, tokens_used, turns_used, duration_sec, spend_usd, active, updated_at
            ) VALUES (
              ${input.runId}, ${input.botId}, ${runDayKey}, ${activeRunTokensUsed},
              ${activeRunTurnsUsed}, ${activeRunDurationSec}, ${activeRunSpendUsd}, 1, ${nowIso}
            )
            ON CONFLICT(run_id) DO UPDATE SET
              active = 1,
              updated_at = excluded.updated_at
          `;

          const rows = yield* db.sql<BudgetRow>`
            SELECT * FROM agy_bot_budget_usage
            WHERE bot_id = ${input.botId} AND day_key = ${dayKey}
            LIMIT 1
          `;
          const existing = rows[0];
          const dailyTokensUsed = existing ? Number(existing.daily_tokens_used) : 0;
          const dailySpendUsd = existing ? Number(existing.daily_spend_usd) : 0;
          const dailyRunsCount = existing
            ? Number(existing.daily_runs_count) + (isNewRun ? 1 : 0)
            : isNewRun
              ? 1
              : 0;
          const evaluated = evaluateBudgetStatus(profile.budget, {
            dailyTokensUsed,
            dailySpendUsd,
            activeRunTokensUsed,
            activeRunTurnsUsed,
            activeRunDurationSec,
          });
          yield* db.sql`
            INSERT INTO agy_bot_budget_usage (
              bot_id, day_key, daily_tokens_used, daily_spend_usd, daily_runs_count,
              active_run_id, active_run_tokens_used, active_run_turns_used,
              active_run_duration_sec, active_run_spend_usd, status, exceeded_reason, updated_at
            ) VALUES (
              ${input.botId}, ${dayKey}, ${dailyTokensUsed}, ${dailySpendUsd}, ${dailyRunsCount},
              ${input.runId}, ${activeRunTokensUsed}, ${activeRunTurnsUsed},
              ${activeRunDurationSec}, ${activeRunSpendUsd}, ${evaluated.status},
              ${evaluated.exceededReason}, ${nowIso}
            )
            ON CONFLICT(bot_id, day_key) DO UPDATE SET
              daily_runs_count = excluded.daily_runs_count,
              active_run_id = excluded.active_run_id,
              active_run_tokens_used = excluded.active_run_tokens_used,
              active_run_turns_used = excluded.active_run_turns_used,
              active_run_duration_sec = excluded.active_run_duration_sec,
              active_run_spend_usd = excluded.active_run_spend_usd,
              status = excluded.status,
              exceeded_reason = excluded.exceeded_reason,
              updated_at = excluded.updated_at
          `;
          return {
            botId: input.botId,
            dayKey,
            dailyTokensUsed: Math.round(dailyTokensUsed),
            dailySpendUsd,
            dailyRunsCount: Math.round(dailyRunsCount),
            activeRunId: input.runId,
            activeRunTokensUsed: Math.round(activeRunTokensUsed),
            activeRunTurnsUsed: Math.round(activeRunTurnsUsed),
            activeRunDurationSec: Math.round(activeRunDurationSec),
            activeRunSpendUsd,
            status: evaluated.status,
            exceededReason: evaluated.exceededReason,
            updatedAt: nowIso,
          } satisfies AgyBotBudgetUsageSnapshot;
        }),
      )
      .pipe(
        Effect.mapError(
          (cause) =>
            new AgyBudgetStoreError({ operation: "recordRunStarted", botId: input.botId, cause }),
        ),
      );

    yield* PubSub.publish(changes, input.botId);
    return snapshot;
  });

  const recordTurnUsage = Effect.fn("AgyBudgetStore.recordTurnUsage")(function* (input: {
    readonly botId: BotId;
    readonly runId: RunId;
    readonly tokensDelta: number;
    readonly turnsDelta?: number | undefined;
    readonly durationSec?: number | undefined;
    readonly spendUsdDelta?: number | undefined;
  }) {
    const now = yield* DateTime.now;
    const nowIso = DateTime.formatIso(now);
    const dayKey = utcDayKey(now);
    const profile = yield* loadProfileForBudget(input.botId, "recordTurnUsage");

    const tokensDelta =
      Number.isFinite(input.tokensDelta) && input.tokensDelta > 0
        ? Math.round(input.tokensDelta)
        : 0;
    const turnsDelta =
      input.turnsDelta !== undefined && Number.isFinite(input.turnsDelta) && input.turnsDelta > 0
        ? Math.round(input.turnsDelta)
        : 0;
    const spendDelta =
      input.spendUsdDelta !== undefined &&
      Number.isFinite(input.spendUsdDelta) &&
      input.spendUsdDelta > 0
        ? input.spendUsdDelta
        : 0;
    const durationSecInput =
      input.durationSec !== undefined &&
      Number.isFinite(input.durationSec) &&
      input.durationSec >= 0
        ? Math.round(input.durationSec)
        : undefined;

    const snapshot = yield* db
      .withTransaction(
        Effect.gen(function* () {
          // Key per-run counters strictly by run_id so concurrent runs and UTC midnight rollovers
          // never reset or clobber in-flight per-run token/turn/duration budgets.
          const existingRunRows = yield* db.sql<RunUsageRow>`
            SELECT * FROM agy_bot_run_usage
            WHERE run_id = ${input.runId}
            LIMIT 1
          `;
          const existingRun = existingRunRows[0];
          const isNewRun = existingRun === undefined;

          const prevRunTokens = existingRun ? Number(existingRun.tokens_used) : 0;
          const prevRunTurns = existingRun ? Number(existingRun.turns_used) : 0;
          const prevRunDuration = existingRun ? Number(existingRun.duration_sec) : 0;
          const prevRunSpend = existingRun ? Number(existingRun.spend_usd) : 0;

          const activeRunTokensUsed = prevRunTokens + tokensDelta;
          const activeRunTurnsUsed = prevRunTurns + turnsDelta;
          const activeRunDurationSec =
            durationSecInput === undefined
              ? prevRunDuration
              : Math.max(prevRunDuration, durationSecInput);
          const activeRunSpendUsd = prevRunSpend + spendDelta;
          const runDayKey = existingRun?.day_key ?? dayKey;

          yield* db.sql`
            INSERT INTO agy_bot_run_usage (
              run_id, bot_id, day_key, tokens_used, turns_used, duration_sec, spend_usd, active, updated_at
            ) VALUES (
              ${input.runId}, ${input.botId}, ${runDayKey}, ${activeRunTokensUsed},
              ${activeRunTurnsUsed}, ${activeRunDurationSec}, ${activeRunSpendUsd}, 1, ${nowIso}
            )
            ON CONFLICT(run_id) DO UPDATE SET
              tokens_used = excluded.tokens_used,
              turns_used = excluded.turns_used,
              duration_sec = excluded.duration_sec,
              spend_usd = excluded.spend_usd,
              active = 1,
              updated_at = excluded.updated_at
          `;

          const rows = yield* db.sql<BudgetRow>`
            SELECT * FROM agy_bot_budget_usage
            WHERE bot_id = ${input.botId} AND day_key = ${dayKey}
            LIMIT 1
          `;
          const existing = rows[0];
          const dailyTokensUsed = (existing ? Number(existing.daily_tokens_used) : 0) + tokensDelta;
          const dailySpendUsd = (existing ? Number(existing.daily_spend_usd) : 0) + spendDelta;
          const dailyRunsCount = existing
            ? Number(existing.daily_runs_count) + (isNewRun ? 1 : 0)
            : isNewRun
              ? 1
              : 0;

          const evaluated = evaluateBudgetStatus(profile.budget, {
            dailyTokensUsed,
            dailySpendUsd,
            activeRunTokensUsed,
            activeRunTurnsUsed,
            activeRunDurationSec,
          });

          yield* db.sql`
            INSERT INTO agy_bot_budget_usage (
              bot_id, day_key, daily_tokens_used, daily_spend_usd, daily_runs_count,
              active_run_id, active_run_tokens_used, active_run_turns_used,
              active_run_duration_sec, active_run_spend_usd, status, exceeded_reason, updated_at
            ) VALUES (
              ${input.botId}, ${dayKey}, ${dailyTokensUsed}, ${dailySpendUsd}, ${dailyRunsCount},
              ${input.runId}, ${activeRunTokensUsed}, ${activeRunTurnsUsed},
              ${activeRunDurationSec}, ${activeRunSpendUsd}, ${evaluated.status},
              ${evaluated.exceededReason}, ${nowIso}
            )
            ON CONFLICT(bot_id, day_key) DO UPDATE SET
              daily_tokens_used = excluded.daily_tokens_used,
              daily_spend_usd = excluded.daily_spend_usd,
              daily_runs_count = excluded.daily_runs_count,
              active_run_id = excluded.active_run_id,
              active_run_tokens_used = excluded.active_run_tokens_used,
              active_run_turns_used = excluded.active_run_turns_used,
              active_run_duration_sec = excluded.active_run_duration_sec,
              active_run_spend_usd = excluded.active_run_spend_usd,
              status = excluded.status,
              exceeded_reason = excluded.exceeded_reason,
              updated_at = excluded.updated_at
          `;

          return {
            botId: input.botId,
            dayKey,
            dailyTokensUsed: Math.round(dailyTokensUsed),
            dailySpendUsd,
            dailyRunsCount: Math.round(dailyRunsCount),
            activeRunId: input.runId,
            activeRunTokensUsed: Math.round(activeRunTokensUsed),
            activeRunTurnsUsed: Math.round(activeRunTurnsUsed),
            activeRunDurationSec: Math.round(activeRunDurationSec),
            activeRunSpendUsd,
            status: evaluated.status,
            exceededReason: evaluated.exceededReason,
            updatedAt: nowIso,
          } satisfies AgyBotBudgetUsageSnapshot;
        }),
      )
      .pipe(
        Effect.mapError(
          (cause) =>
            new AgyBudgetStoreError({ operation: "recordTurnUsage", botId: input.botId, cause }),
        ),
      );

    yield* PubSub.publish(changes, input.botId);
    return snapshot;
  });

  const clearActiveRun = Effect.fn("AgyBudgetStore.clearActiveRun")(function* (
    botId: BotId,
    runId: RunId,
  ) {
    const now = yield* DateTime.now;
    const nowIso = DateTime.formatIso(now);
    const dayKey = utcDayKey(now);
    const profile = yield* loadProfileForBudget(botId, "clearActiveRun");

    const snapshot = yield* db
      .withTransaction(
        Effect.gen(function* () {
          yield* db.sql`
            UPDATE agy_bot_run_usage
            SET active = 0, updated_at = ${nowIso}
            WHERE run_id = ${runId} AND bot_id = ${botId}
          `;
          yield* db.sql`
            DELETE FROM agy_bot_run_usage
            WHERE bot_id = ${botId} AND active = 0 AND day_key < ${dayKey}
          `;
          yield* db.sql`
            UPDATE agy_bot_budget_usage
            SET active_run_id = NULL,
                active_run_tokens_used = 0,
                active_run_turns_used = 0,
                active_run_duration_sec = 0,
                active_run_spend_usd = 0,
                updated_at = ${nowIso}
            WHERE bot_id = ${botId} AND day_key <> ${dayKey} AND active_run_id = ${runId}
          `;

          const rows = yield* db.sql<BudgetRow>`
            SELECT * FROM agy_bot_budget_usage
            WHERE bot_id = ${botId} AND day_key = ${dayKey}
            LIMIT 1
          `;
          const existing = rows[0];
          const remainingActiveRuns = yield* db.sql<RunUsageRow>`
            SELECT * FROM agy_bot_run_usage
            WHERE bot_id = ${botId} AND active = 1
            ORDER BY updated_at DESC
          `;
          const dailyTokensUsed = existing ? Number(existing.daily_tokens_used) : 0;
          const dailySpendUsd = existing ? Number(existing.daily_spend_usd) : 0;
          const nextActiveRun = pickRepresentativeActiveRun(
            remainingActiveRuns,
            dailyTokensUsed,
            dailySpendUsd,
            profile.budget,
          );
          const nextSnapshot = buildBudgetSnapshot({
            botId,
            dayKey,
            fallbackUpdatedAt: nowIso,
            dailyRow: existing,
            runRow: nextActiveRun,
            budget: profile.budget,
          });

          if (existing !== undefined) {
            yield* db.sql`
              UPDATE agy_bot_budget_usage
              SET active_run_id = ${nextSnapshot.activeRunId},
                  active_run_tokens_used = ${nextSnapshot.activeRunTokensUsed},
                  active_run_turns_used = ${nextSnapshot.activeRunTurnsUsed},
                  active_run_duration_sec = ${nextSnapshot.activeRunDurationSec},
                  active_run_spend_usd = ${nextSnapshot.activeRunSpendUsd},
                  status = ${nextSnapshot.status},
                  exceeded_reason = ${nextSnapshot.exceededReason},
                  updated_at = ${nowIso}
              WHERE bot_id = ${botId} AND day_key = ${dayKey}
            `;
          }

          return {
            ...nextSnapshot,
            updatedAt: nowIso,
          } satisfies AgyBotBudgetUsageSnapshot;
        }),
      )
      .pipe(
        Effect.mapError(
          (cause) => new AgyBudgetStoreError({ operation: "clearActiveRun", botId, cause }),
        ),
      );

    yield* PubSub.publish(changes, botId);
    return snapshot;
  });

  return AgyBudgetStore.of({
    getUsageSnapshot,
    checkPreTurnBudget,
    recordRunStarted,
    recordTurnUsage,
    clearActiveRun,
    subscribeChanges: PubSub.subscribe(changes),
  });
});

export const layer = Layer.effect(AgyBudgetStore, make);
