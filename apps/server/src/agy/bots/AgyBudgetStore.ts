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

function rowToSnapshot(row: BudgetRow, budget: AgyOperationalBudget): AgyBotBudgetUsageSnapshot {
  const evaluated = evaluateBudgetStatus(budget, {
    dailyTokensUsed: Number(row.daily_tokens_used),
    dailySpendUsd: Number(row.daily_spend_usd),
    activeRunTokensUsed: Number(row.active_run_tokens_used),
    activeRunTurnsUsed: Number(row.active_run_turns_used),
    activeRunDurationSec: Number(row.active_run_duration_sec),
  });
  return {
    botId: row.bot_id as BotId,
    dayKey: row.day_key,
    dailyTokensUsed: Math.max(0, Math.round(Number(row.daily_tokens_used))),
    dailySpendUsd: Math.max(0, Number(row.daily_spend_usd)),
    dailyRunsCount: Math.max(0, Math.round(Number(row.daily_runs_count))),
    activeRunId: row.active_run_id,
    activeRunTokensUsed: Math.max(0, Math.round(Number(row.active_run_tokens_used))),
    activeRunTurnsUsed: Math.max(0, Math.round(Number(row.active_run_turns_used))),
    activeRunDurationSec: Math.max(0, Math.round(Number(row.active_run_duration_sec))),
    activeRunSpendUsd: Math.max(0, Number(row.active_run_spend_usd)),
    status: evaluated.status,
    exceededReason: evaluated.exceededReason,
    updatedAt: row.updated_at,
  };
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
    const row = rows[0];
    if (row === undefined) {
      return defaultAgyBotBudgetUsageSnapshot(botId, dayKey, nowIso);
    }
    const snapshot = rowToSnapshot(row, profile.budget);
    if (runId != null && snapshot.activeRunId !== runId) {
      const evaluated = evaluateBudgetStatus(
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
      return {
        ...snapshot,
        activeRunId: null,
        activeRunTokensUsed: 0,
        activeRunTurnsUsed: 0,
        activeRunDurationSec: 0,
        activeRunSpendUsd: 0,
        status: evaluated.status,
        exceededReason: evaluated.exceededReason,
      };
    }
    return snapshot;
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
          const rows = yield* db.sql<BudgetRow>`
            SELECT * FROM agy_bot_budget_usage
            WHERE bot_id = ${input.botId} AND day_key = ${dayKey}
            LIMIT 1
          `;
          const existing = rows[0];
          const sameRun = existing?.active_run_id === input.runId;
          const dailyTokensUsed = existing ? Number(existing.daily_tokens_used) : 0;
          const dailySpendUsd = existing ? Number(existing.daily_spend_usd) : 0;
          const dailyRunsCount = existing
            ? Number(existing.daily_runs_count) + (sameRun ? 0 : 1)
            : 1;
          const activeRunTokensUsed = sameRun ? Number(existing!.active_run_tokens_used) : 0;
          const activeRunTurnsUsed = sameRun ? Number(existing!.active_run_turns_used) : 0;
          const activeRunDurationSec = sameRun ? Number(existing!.active_run_duration_sec) : 0;
          const activeRunSpendUsd = sameRun ? Number(existing!.active_run_spend_usd) : 0;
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
          const rows = yield* db.sql<BudgetRow>`
            SELECT * FROM agy_bot_budget_usage
            WHERE bot_id = ${input.botId} AND day_key = ${dayKey}
            LIMIT 1
          `;
          const existing = rows[0];
          const sameRun = existing?.active_run_id === input.runId;
          const dailyTokensUsed = (existing ? Number(existing.daily_tokens_used) : 0) + tokensDelta;
          const dailySpendUsd = (existing ? Number(existing.daily_spend_usd) : 0) + spendDelta;
          const dailyRunsCount = existing
            ? Number(existing.daily_runs_count) + (sameRun ? 0 : 1)
            : 1;
          const prevRunTokens = sameRun ? Number(existing!.active_run_tokens_used) : 0;
          const prevRunTurns = sameRun ? Number(existing!.active_run_turns_used) : 0;
          const prevRunDuration = sameRun ? Number(existing!.active_run_duration_sec) : 0;
          const prevRunSpend = sameRun ? Number(existing!.active_run_spend_usd) : 0;

          const activeRunTokensUsed = prevRunTokens + tokensDelta;
          const activeRunTurnsUsed = prevRunTurns + turnsDelta;
          const activeRunDurationSec =
            durationSecInput === undefined
              ? prevRunDuration
              : Math.max(prevRunDuration, durationSecInput);
          const activeRunSpendUsd = prevRunSpend + spendDelta;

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
          const rows = yield* db.sql<BudgetRow>`
            SELECT * FROM agy_bot_budget_usage
            WHERE bot_id = ${botId} AND day_key = ${dayKey}
            LIMIT 1
          `;
          const existing = rows[0];
          if (existing === undefined) {
            return defaultAgyBotBudgetUsageSnapshot(botId, dayKey, nowIso);
          }
          if (existing.active_run_id !== runId) {
            return rowToSnapshot(existing, profile.budget);
          }
          const dailyTokensUsed = Number(existing.daily_tokens_used);
          const dailySpendUsd = Number(existing.daily_spend_usd);
          const evaluated = evaluateBudgetStatus(
            profile.budget,
            {
              dailyTokensUsed,
              dailySpendUsd,
              activeRunTokensUsed: 0,
              activeRunTurnsUsed: 0,
              activeRunDurationSec: 0,
            },
            { includeRunLimits: false },
          );
          yield* db.sql`
            UPDATE agy_bot_budget_usage
            SET active_run_id = NULL,
                active_run_tokens_used = 0,
                active_run_turns_used = 0,
                active_run_duration_sec = 0,
                active_run_spend_usd = 0,
                status = ${evaluated.status},
                exceeded_reason = ${evaluated.exceededReason},
                updated_at = ${nowIso}
            WHERE bot_id = ${botId} AND day_key = ${dayKey}
          `;
          return {
            botId,
            dayKey,
            dailyTokensUsed: Math.round(dailyTokensUsed),
            dailySpendUsd,
            dailyRunsCount: Math.round(Number(existing.daily_runs_count)),
            activeRunId: null,
            activeRunTokensUsed: 0,
            activeRunTurnsUsed: 0,
            activeRunDurationSec: 0,
            activeRunSpendUsd: 0,
            status: evaluated.status,
            exceededReason: evaluated.exceededReason,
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
