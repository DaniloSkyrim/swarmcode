import {
  CommandId,
  MessageId,
  type AgyBotExecutionStatus,
  type AgyBotPrEventType,
  type AgyBotTrigger,
  type AgyBotTriggerConfig,
  type AgyBotTriggerDeleteInput,
  type AgyBotTriggerDeleteResult,
  type AgyBotTriggerKind,
  type AgyBotTriggerRunNowInput,
  type AgyBotTriggerRunNowResult,
  type AgyBotTriggerUpsertInput,
  type AgyBotTriggerUpsertResult,
  type AgyBotTriggersListInput,
  type AgyBotTriggersListResult,
  type BotId,
  type OrchestrationV2DomainEvent,
  type ProjectId,
  type PullRequestListEntry,
  type ThreadId,
} from "@t3tools/contracts";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as DateTime from "effect/DateTime";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import { ChildProcess, ChildProcessSpawner } from "effect/process";
import * as Queue from "effect/Queue";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";

import * as BotService from "../../bots/BotService.ts";
import * as BotStore from "../../bots/BotStore.ts";
import * as EventSink from "../../orchestration-v2/EventSink.ts";
import * as ProjectionStore from "../../orchestration-v2/ProjectionStore.ts";
import * as ThreadManagementService from "../../orchestration-v2/ThreadManagementService.ts";
import * as ProjectService from "../../project/ProjectService.ts";
import * as PullRequestService from "../../pullRequest/PullRequestService.ts";
import { forkParked } from "../../serverActivation.ts";
import * as AgyDatabase from "../AgyDatabase.ts";
import * as AgyNeedsYouService from "../needsYou/AgyNeedsYouService.ts";
import * as AgySwarm from "../swarm/AgySwarm.ts";
import * as AgyBotAuditService from "./AgyBotAuditService.ts";
import * as AgyBotPresenceService from "./AgyBotPresenceService.ts";
import * as AgyBotProfileService from "./AgyBotProfileService.ts";
import * as AgyPlaybookVersionService from "./AgyPlaybookVersionService.ts";
import {
  assertValidTimezone,
  computeNextCronRun,
  CronExpressionError,
  DEFAULT_CRON_ON_TIME_GRACE_MS,
  evaluateCronMisfire,
  parseCronExpression,
} from "./cronExpr.ts";

const DEFAULT_CRON_POLL_MS = 15_000;
const DEFAULT_REPO_POLL_MS = 30_000;
const DEFAULT_PR_POLL_MS = 60_000;
const encodeJsonUnknown = Schema.encodeUnknownEffect(Schema.fromJsonString(Schema.Unknown));
const isCronExpressionError = Schema.is(CronExpressionError);

export class AgyBotTriggerError extends Schema.TaggedError<AgyBotTriggerError>()(
  "AgyBotTriggerError",
  {
    operation: Schema.String,
    botId: Schema.optional(Schema.String),
    triggerId: Schema.optional(Schema.String),
    message: Schema.String,
    cause: Schema.optional(Schema.Defect()),
  },
) {}

export interface RepoSnapshot {
  readonly branch: string;
  readonly headSha: string;
  readonly changedFiles: ReadonlyArray<string>;
  readonly committedFiles?: ReadonlyArray<string> | undefined;
}

export interface AgyBotHandoffEvent {
  readonly fromBotId: BotId;
  readonly toBotId?: BotId | undefined;
  readonly tag?: string | undefined;
  readonly prompt: string;
  readonly threadId?: ThreadId | undefined;
}

export interface AgySwarmCompletedEvent {
  readonly swarmId: string;
  readonly coordinatorThreadId: ThreadId;
  readonly participantBotIds: ReadonlyArray<BotId>;
  readonly originBotId: BotId | null;
  readonly summary?: string | undefined;
}

export interface AgyBotTriggerEngineOptions {
  readonly cronPollIntervalMs?: number | undefined;
  readonly repoPollIntervalMs?: number | undefined;
  readonly prPollIntervalMs?: number | undefined;
  readonly inspectRepo?: ((cwd: string) => Promise<RepoSnapshot | null>) | undefined;
}

interface TriggerRow {
  readonly id: string;
  readonly bot_id: string;
  readonly name: string;
  readonly kind: string;
  readonly enabled: number;
  readonly paused_by_archive: number;
  readonly config_json: string;
  readonly prompt: string;
  readonly playbook_slug: string | null;
  readonly last_triggered_at: string | null;
  readonly next_run_at: string | null;
  readonly run_count: number;
  readonly last_status: string | null;
  readonly last_error: string | null;
  readonly created_at: string | null;
  readonly updated_at: string;
}

const VALID_PR_EVENTS = new Set<AgyBotPrEventType>([
  "opened",
  "review_requested",
  "checks_failed",
  "merged",
]);

function trimOptionalString(value: unknown, maxLength: number): string | undefined {
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  if (trimmed.length === 0) return undefined;
  return trimmed.slice(0, maxLength);
}

function normalizeTriggerConfig(kind: AgyBotTriggerKind, rawConfig: unknown): AgyBotTriggerConfig {
  const raw =
    rawConfig !== null && typeof rawConfig === "object"
      ? (rawConfig as Record<string, unknown>)
      : {};
  switch (kind) {
    case "cron":
      return {
        kind: "cron",
        expression: trimOptionalString(raw.expression, 120) ?? "0 9 * * 1-5",
        timezone: trimOptionalString(raw.timezone, 100) ?? "UTC",
        misfire: raw.misfire === "run_once" ? "run_once" : "skip",
      };
    case "repo_change": {
      const projectId = trimOptionalString(raw.projectId, 200) as ProjectId | undefined;
      const branchPattern = trimOptionalString(raw.branchPattern, 128);
      const pathGlobs = Array.isArray(raw.pathGlobs)
        ? raw.pathGlobs
            .map((entry) => trimOptionalString(entry, 200))
            .filter((entry): entry is string => entry !== undefined)
            .slice(0, 32)
        : [];
      const rawDebounce = Number(raw.debounceSec);
      const debounceSec = Number.isFinite(rawDebounce)
        ? Math.max(1, Math.min(3_600, Math.round(rawDebounce)))
        : 60;
      return {
        kind: "repo_change",
        ...(projectId === undefined ? {} : { projectId }),
        ...(branchPattern === undefined ? {} : { branchPattern }),
        pathGlobs,
        debounceSec,
      };
    }
    case "pr_event": {
      const projectId = trimOptionalString(raw.projectId, 200) as ProjectId | undefined;
      const rawEvents = Array.isArray(raw.events) ? raw.events : [];
      const events = rawEvents
        .filter(
          (entry): entry is AgyBotPrEventType =>
            typeof entry === "string" && VALID_PR_EVENTS.has(entry as AgyBotPrEventType),
        )
        .slice(0, 8);
      return {
        kind: "pr_event",
        ...(projectId === undefined ? {} : { projectId }),
        events: events.length > 0 ? events : ["opened"],
      };
    }
    case "bot_handoff": {
      const fromBotIds = Array.isArray(raw.fromBotIds)
        ? raw.fromBotIds
            .map((entry) => trimOptionalString(entry, 200))
            .filter((entry): entry is string => entry !== undefined)
            .slice(0, 50)
            .map((entry) => entry as BotId)
        : undefined;
      const tagFilter = trimOptionalString(raw.tagFilter, 100);
      return {
        kind: "bot_handoff",
        ...(fromBotIds === undefined ? {} : { fromBotIds }),
        ...(tagFilter === undefined ? {} : { tagFilter }),
      };
    }
    case "swarm_completed":
      return {
        kind: "swarm_completed",
        onlyWhenParticipating: Boolean(raw.onlyWhenParticipating),
        originBotOnly: Boolean(raw.originBotOnly),
      };
  }
}

function rowToTrigger(row: TriggerRow): AgyBotTrigger {
  const kind = row.kind as AgyBotTriggerKind;
  let parsed: unknown = null;
  try {
    parsed = JSON.parse(row.config_json) as unknown;
  } catch {
    parsed = null;
  }
  const config = normalizeTriggerConfig(kind, parsed);
  return {
    id: row.id,
    botId: row.bot_id as BotId,
    name: row.name,
    enabled: row.enabled === 1,
    pausedByArchive: row.paused_by_archive === 1,
    kind,
    prompt: row.prompt,
    playbookSlug: row.playbook_slug,
    config,
    lastTriggeredAt: row.last_triggered_at,
    nextRunAt: row.next_run_at,
    runCount: Math.max(0, Number(row.run_count) || 0),
    lastStatus: row.last_status,
    lastError: row.last_error,
    ...(row.created_at === null ? {} : { createdAt: row.created_at }),
    updatedAt: row.updated_at,
  };
}

function globToRegExp(glob: string): RegExp {
  const escaped = glob
    .replaceAll("\\", "/")
    .replace(/[.+^${}()|[\]]/g, "\\$&")
    .replace(/\*\*/g, "__DOUBLE_STAR__")
    .replace(/\*/g, "[^/]*")
    .replace(/\?/g, "[^/]")
    .replaceAll("__DOUBLE_STAR__", ".*");
  return new RegExp(`^${escaped}$`);
}

function matchesGlobPattern(value: string, pattern: string): boolean {
  return globToRegExp(pattern).test(value.replaceAll("\\", "/"));
}

interface ObservedPrState {
  readonly state: string;
  readonly viewerReviewRequested: boolean;
  readonly checksState: string | undefined;
}

function detectPrEvents(
  previous: ObservedPrState | undefined,
  entry: PullRequestListEntry,
): ReadonlyArray<AgyBotPrEventType> {
  const events: Array<AgyBotPrEventType> = [];
  if (previous === undefined) {
    if (entry.state === "open") events.push("opened");
    if (entry.viewerReviewRequested) events.push("review_requested");
    if (entry.checksState === "failing") events.push("checks_failed");
    return events;
  }
  if (entry.state === "merged" && previous.state !== "merged") {
    events.push("merged");
  }
  if (entry.viewerReviewRequested && !previous.viewerReviewRequested) {
    events.push("review_requested");
  }
  if (entry.checksState === "failing" && previous.checksState !== "failing") {
    events.push("checks_failed");
  }
  return events;
}

export class AgyBotTriggerEngine extends Context.Service<
  AgyBotTriggerEngine,
  {
    readonly list: (
      input?: AgyBotTriggersListInput,
    ) => Effect.Effect<AgyBotTriggersListResult, AgyBotTriggerError>;
    readonly upsert: (
      input: AgyBotTriggerUpsertInput,
    ) => Effect.Effect<AgyBotTriggerUpsertResult, AgyBotTriggerError>;
    readonly delete: (
      input: AgyBotTriggerDeleteInput,
    ) => Effect.Effect<AgyBotTriggerDeleteResult, AgyBotTriggerError>;
    readonly runNow: (
      input: AgyBotTriggerRunNowInput,
    ) => Effect.Effect<AgyBotTriggerRunNowResult, AgyBotTriggerError>;
    readonly emitBotHandoff: (event: AgyBotHandoffEvent) => Effect.Effect<ReadonlyArray<string>>;
    readonly notifySwarmCompleted: (
      event: AgySwarmCompletedEvent,
    ) => Effect.Effect<ReadonlyArray<string>>;
    readonly tickCronNow: () => Effect.Effect<ReadonlyArray<string>>;
    readonly pollRepoChangesNow: () => Effect.Effect<ReadonlyArray<string>>;
    readonly pollPrEventsNow: () => Effect.Effect<ReadonlyArray<string>>;
  }
>()("t3/agy/bots/AgyBotTriggerEngine") {}

const make = Effect.fn("AgyBotTriggerEngine.make")(function* (
  options?: AgyBotTriggerEngineOptions,
) {
  const cronPollMs = options?.cronPollIntervalMs ?? DEFAULT_CRON_POLL_MS;
  const repoPollMs = options?.repoPollIntervalMs ?? DEFAULT_REPO_POLL_MS;
  const prPollMs = options?.prPollIntervalMs ?? DEFAULT_PR_POLL_MS;
  const customInspectRepo = options?.inspectRepo;

  const db = yield* AgyDatabase.AgyDatabase;
  const botStore = yield* BotStore.BotStore;
  const bots = yield* BotService.BotService;
  const profiles = yield* AgyBotProfileService.AgyBotProfileService;
  const audit = yield* AgyBotAuditService.AgyBotAuditService;
  const projections = yield* ProjectionStore.ProjectionStoreV2;
  const threadManagement = yield* ThreadManagementService.ThreadManagementService;
  const eventSink = yield* EventSink.EventSinkV2;
  const random = yield* SecureRandom.SecureRandom;
  const spawnerOpt = yield* Effect.serviceOption(ChildProcessSpawner.ChildProcessSpawner);
  const projectsOpt = yield* Effect.serviceOption(ProjectService.ProjectService);
  const prServiceOpt = yield* Effect.serviceOption(PullRequestService.PullRequestService);
  const swarmOpt = yield* Effect.serviceOption(AgySwarm.AgySwarm);
  const presenceOpt = yield* Effect.serviceOption(AgyBotPresenceService.AgyBotPresenceService);
  const needsYouOpt = yield* Effect.serviceOption(AgyNeedsYouService.AgyNeedsYouService);
  const playbooksOpt = yield* Effect.serviceOption(
    AgyPlaybookVersionService.AgyPlaybookVersionService,
  );
  const nextUuid = () => random.uuidV4().pipe(Effect.orDie);
  const cronWakeQueue = yield* Queue.sliding<void>(1);
  const repoWakeQueue = yield* Queue.sliding<void>(1);
  const prWakeQueue = yield* Queue.sliding<void>(1);
  const signalTriggerKind = (kind: AgyBotTriggerKind): Effect.Effect<void> => {
    if (kind === "cron" && cronPollMs > 0) {
      return Queue.offer(cronWakeQueue, undefined).pipe(Effect.asVoid);
    }
    if (kind === "repo_change" && repoPollMs > 0) {
      return Queue.offer(repoWakeQueue, undefined).pipe(Effect.asVoid);
    }
    if (kind === "pr_event" && prPollMs > 0) {
      return Queue.offer(prWakeQueue, undefined).pipe(Effect.asVoid);
    }
    return Effect.void;
  };
  const signalAllTriggerLoops = (): Effect.Effect<void> =>
    Effect.all(
      [signalTriggerKind("cron"), signalTriggerKind("repo_change"), signalTriggerKind("pr_event")],
      { discard: true },
    );

  const execGitOutput = (
    cwd: string,
    args: ReadonlyArray<string>,
  ): Effect.Effect<string | null> => {
    if (Option.isNone(spawnerOpt)) return Effect.succeed(null);
    const spawner = spawnerOpt.value;
    return Effect.scoped(
      Effect.gen(function* () {
        const child = yield* spawner.spawn(
          ChildProcess.make("git", args, {
            cwd,
            stdin: "ignore",
            stdout: "pipe",
            stderr: "pipe",
            forceKillAfter: "2 seconds",
          }),
        );
        const [stdout, exitCode] = yield* Effect.all(
          [Stream.mkString(Stream.decodeText(child.stdout)), child.exitCode],
          { concurrency: 2 },
        );
        return Number(exitCode) === 0 ? stdout : null;
      }),
    ).pipe(
      Effect.timeoutOption(Duration.seconds(5)),
      Effect.map(Option.getOrNull),
      Effect.catchCause(() => Effect.succeed(null)),
    );
  };

  const inspectRepoEffect = (cwd: string): Effect.Effect<RepoSnapshot | null> => {
    if (customInspectRepo !== undefined) {
      return Effect.promise(() => customInspectRepo(cwd)).pipe(
        Effect.catchCause(() => Effect.succeed(null)),
      );
    }
    return Effect.gen(function* () {
      const [branchRaw, shaRaw, statusRaw] = yield* Effect.all(
        [
          execGitOutput(cwd, ["rev-parse", "--abbrev-ref", "HEAD"]),
          execGitOutput(cwd, ["rev-parse", "HEAD"]),
          execGitOutput(cwd, ["status", "--porcelain"]),
        ],
        { concurrency: 3 },
      );
      if (branchRaw === null || shaRaw === null || statusRaw === null) return null;
      const changedFiles = statusRaw
        .split(/\r?\n/)
        .map((line) => line.slice(3).trim())
        .filter((entry) => entry.length > 0);
      return {
        branch: branchRaw.trim(),
        headSha: shaRaw.trim(),
        changedFiles,
      } satisfies RepoSnapshot;
    });
  };

  // In-memory watcher state for repo_change, pr_event, swarm_completed, and live audit tracking.
  const repoSnapshots = new Map<string, RepoSnapshot>();
  const lastRepoTriggerMs = new Map<string, number>();
  const prSnapshots = new Map<string, Map<string, ObservedPrState>>();
  const prSeededProjects = new Set<string>();
  const activeSwarmCoordinators = new Map<string, ThreadId>();
  const completedSwarmsNotified = new Set<string>();

  // Audit tracking for EventSinkV2 runs & tools.
  const auditIdByRunId = new Map<string, string>();
  const recordedToolItems = new Map<string, { readonly name: string; readonly errored: boolean }>();
  const turnTokensByTurnId = new Map<
    string,
    { readonly in: number; readonly out: number; readonly cached: number }
  >();
  const runTotalsByRunId = new Map<string, { in: number; out: number; cached: number }>();

  const loadTriggerById = Effect.fn("AgyBotTriggerEngine.loadTriggerById")(function* (
    triggerId: string,
    botId?: BotId,
  ) {
    const rows =
      botId === undefined
        ? yield* db.sql<TriggerRow>`
            SELECT * FROM agy_bot_triggers WHERE id = ${triggerId} LIMIT 1
          `.pipe(
            Effect.mapError(
              (cause) =>
                new AgyBotTriggerError({
                  operation: "loadTrigger",
                  triggerId,
                  message: "Failed to load bot trigger.",
                  cause,
                }),
            ),
          )
        : yield* db.sql<TriggerRow>`
            SELECT * FROM agy_bot_triggers WHERE id = ${triggerId} AND bot_id = ${botId} LIMIT 1
          `.pipe(
            Effect.mapError(
              (cause) =>
                new AgyBotTriggerError({
                  operation: "loadTrigger",
                  botId,
                  triggerId,
                  message: "Failed to load bot trigger.",
                  cause,
                }),
            ),
          );
    const row = rows[0];
    return row === undefined ? null : rowToTrigger(row);
  });

  const list = Effect.fn("AgyBotTriggerEngine.list")(function* (input?: AgyBotTriggersListInput) {
    const botIdFilter = input?.botId ?? null;
    const enabledFilter = input?.enabledOnly === true ? 1 : null;
    const kindFilter = input?.kind ?? null;
    const rows = yield* db.sql<TriggerRow>`
      SELECT *
      FROM agy_bot_triggers
      WHERE (${botIdFilter} IS NULL OR bot_id = ${botIdFilter})
        AND (${enabledFilter} IS NULL OR enabled = ${enabledFilter})
        AND (${kindFilter} IS NULL OR kind = ${kindFilter})
      ORDER BY updated_at DESC, id ASC
    `.pipe(
      Effect.mapError(
        (cause) =>
          new AgyBotTriggerError({
            operation: "list",
            ...(input?.botId === undefined ? {} : { botId: input.botId }),
            message: "Failed to list bot triggers.",
            cause,
          }),
      ),
    );
    return { triggers: rows.map(rowToTrigger) } satisfies AgyBotTriggersListResult;
  });

  const upsert = Effect.fn("AgyBotTriggerEngine.upsert")(function* (
    input: AgyBotTriggerUpsertInput,
  ) {
    const bot = yield* botStore.getBot(input.botId).pipe(
      Effect.mapError(
        (cause) =>
          new AgyBotTriggerError({
            operation: "upsert",
            botId: input.botId,
            message: "Failed to load bot.",
            cause,
          }),
      ),
    );
    if (bot === null) {
      return yield* new AgyBotTriggerError({
        operation: "upsert",
        botId: input.botId,
        message: "Bot not found.",
      });
    }

    const nowMs = yield* Clock.currentTimeMillis;
    const nowUtc = DateTime.makeUnsafe(nowMs);
    const nowIso = DateTime.formatIso(nowUtc);
    const existing = input.id === undefined ? null : yield* loadTriggerById(input.id, input.botId);
    const created = existing === null;
    const id = input.id ?? `trig:${yield* nextUuid()}`;
    const enabled = input.enabled ?? existing?.enabled ?? true;
    const pausedByArchive = bot.archivedAt !== null;
    const playbookSlug =
      input.playbookSlug !== undefined ? input.playbookSlug : (existing?.playbookSlug ?? null);

    let nextRunAt: string | null = null;
    if (input.config.kind === "cron") {
      const cronConfig = input.config;
      nextRunAt = yield* Effect.try({
        try: () => {
          parseCronExpression(cronConfig.expression);
          assertValidTimezone(cronConfig.timezone);
          if (!enabled || pausedByArchive) return null;
          return computeNextCronRun(
            cronConfig.expression,
            cronConfig.timezone,
            DateTime.toDateUtc(nowUtc),
          ).toISOString();
        },
        catch: (cause) =>
          new AgyBotTriggerError({
            operation: "upsert.validateCron",
            botId: input.botId,
            triggerId: id,
            message: isCronExpressionError(cause)
              ? cause.message
              : "Invalid cron expression or timezone.",
            cause,
          }),
      });
    }

    const configJson = yield* encodeJsonUnknown(input.config).pipe(
      Effect.mapError(
        (cause) =>
          new AgyBotTriggerError({
            operation: "upsert.encodeConfig",
            botId: input.botId,
            triggerId: id,
            message: "Failed to encode trigger config.",
            cause,
          }),
      ),
    );
    const enabledInt = enabled && !pausedByArchive ? 1 : 0;
    const pausedInt = pausedByArchive ? 1 : 0;
    const createdAt = existing?.createdAt ?? nowIso;

    yield* db.sql`
      INSERT INTO agy_bot_triggers (
        id, bot_id, name, kind, enabled, paused_by_archive, config_json, prompt,
        playbook_slug, last_triggered_at, next_run_at, run_count, last_status,
        last_error, created_at, updated_at
      ) VALUES (
        ${id}, ${input.botId}, ${input.name}, ${input.kind}, ${enabledInt}, ${pausedInt},
        ${configJson}, ${input.prompt}, ${playbookSlug},
        ${existing?.lastTriggeredAt ?? null}, ${nextRunAt},
        ${existing?.runCount ?? 0}, ${existing?.lastStatus ?? null},
        ${existing?.lastError ?? null}, ${createdAt}, ${nowIso}
      )
      ON CONFLICT(id) DO UPDATE SET
        name = excluded.name,
        kind = excluded.kind,
        enabled = excluded.enabled,
        paused_by_archive = excluded.paused_by_archive,
        config_json = excluded.config_json,
        prompt = excluded.prompt,
        playbook_slug = excluded.playbook_slug,
        next_run_at = excluded.next_run_at,
        updated_at = excluded.updated_at
    `.pipe(
      Effect.mapError(
        (cause) =>
          new AgyBotTriggerError({
            operation: "upsert",
            botId: input.botId,
            triggerId: id,
            message: "Failed to save bot trigger.",
            cause,
          }),
      ),
    );

    const saved = yield* loadTriggerById(id, input.botId);
    if (saved === null) {
      return yield* new AgyBotTriggerError({
        operation: "upsert",
        botId: input.botId,
        triggerId: id,
        message: "Trigger disappeared after save.",
      });
    }
    if (existing !== null && existing.kind !== saved.kind) {
      yield* signalTriggerKind(existing.kind);
    }
    yield* signalTriggerKind(saved.kind);
    return { trigger: saved, created } satisfies AgyBotTriggerUpsertResult;
  });

  const deleteTrigger = Effect.fn("AgyBotTriggerEngine.delete")(function* (
    input: AgyBotTriggerDeleteInput,
  ) {
    const existing = yield* loadTriggerById(input.triggerId, input.botId);
    if (existing === null) {
      return {
        botId: input.botId,
        triggerId: input.triggerId,
        deleted: false,
      } satisfies AgyBotTriggerDeleteResult;
    }
    yield* db.sql`
      DELETE FROM agy_bot_triggers WHERE id = ${input.triggerId} AND bot_id = ${input.botId}
    `.pipe(
      Effect.mapError(
        (cause) =>
          new AgyBotTriggerError({
            operation: "delete",
            botId: input.botId,
            triggerId: input.triggerId,
            message: "Failed to delete bot trigger.",
            cause,
          }),
      ),
    );
    yield* signalTriggerKind(existing.kind);
    return {
      botId: input.botId,
      triggerId: input.triggerId,
      deleted: true,
    } satisfies AgyBotTriggerDeleteResult;
  });

  const fireTrigger = Effect.fn("AgyBotTriggerEngine.fireTrigger")(function* (
    trigger: AgyBotTrigger,
    options?: {
      readonly contextSuffix?: string | undefined;
      readonly forceWhenPaused?: boolean | undefined;
      readonly nextRunAtOverride?: string | null | undefined;
    },
  ) {
    const bot = yield* botStore.getBot(trigger.botId).pipe(
      Effect.mapError(
        (cause) =>
          new AgyBotTriggerError({
            operation: "fireTrigger",
            botId: trigger.botId,
            triggerId: trigger.id,
            message: "Failed to load bot for trigger.",
            cause,
          }),
      ),
    );
    if (bot === null || bot.archivedAt !== null) {
      return yield* new AgyBotTriggerError({
        operation: "fireTrigger",
        botId: trigger.botId,
        triggerId: trigger.id,
        message: "Bot is archived or not found.",
      });
    }
    if (options?.forceWhenPaused !== true) {
      const paused = yield* profiles.isPaused(bot.id).pipe(Effect.orElseSucceed(() => false));
      if (paused) {
        return yield* new AgyBotTriggerError({
          operation: "fireTrigger",
          botId: bot.id,
          triggerId: trigger.id,
          message: "Bot is currently paused.",
        });
      }
    }
    if (bot.mainThreadId === null) {
      return yield* new AgyBotTriggerError({
        operation: "fireTrigger",
        botId: bot.id,
        triggerId: trigger.id,
        message: "Bot has no main thread to run triggers in.",
      });
    }

    const threadId = bot.mainThreadId;
    const shell = yield* projections
      .getThreadShell(threadId)
      .pipe(Effect.orElseSucceed(() => null));
    const nowMs = yield* Clock.currentTimeMillis;
    const nowIso = DateTime.formatIso(DateTime.makeUnsafe(nowMs));

    let promptBody = trigger.prompt;
    if (trigger.playbookSlug !== null && Option.isSome(playbooksOpt)) {
      const pb = yield* playbooksOpt.value
        .getVersion(bot.id, trigger.playbookSlug)
        .pipe(Effect.orElseSucceed(() => null));
      if (pb !== null) {
        promptBody = `[Playbook: ${pb.title} v${pb.version}]\n${pb.content}\n\n${promptBody}`;
      }
    }
    if (options?.contextSuffix) {
      promptBody = `${promptBody}\n\n${options.contextSuffix}`;
    }

    const execution = yield* audit
      .recordStart({
        botId: bot.id,
        threadId,
        triggerKind: trigger.kind,
        triggerLabel: trigger.name,
        triggerId: trigger.id,
        modelUsed:
          shell !== null
            ? `${shell.modelSelection.instanceId}/${shell.modelSelection.model}`
            : null,
      })
      .pipe(
        Effect.mapError(
          (cause) =>
            new AgyBotTriggerError({
              operation: "fireTrigger.audit",
              botId: bot.id,
              triggerId: trigger.id,
              message: "Failed to record trigger execution start.",
              cause,
            }),
        ),
      );

    const nextRunAt =
      options?.nextRunAtOverride !== undefined
        ? options.nextRunAtOverride
        : trigger.config.kind === "cron" && trigger.enabled
          ? computeNextCronRun(
              trigger.config.expression,
              trigger.config.timezone,
              DateTime.toDateUtc(DateTime.makeUnsafe(nowMs)),
            ).toISOString()
          : trigger.nextRunAt;

    const commandId = CommandId.make(`agy-trigger:${trigger.id}:${yield* nextUuid()}`);
    const messageId = MessageId.make(`msg:${yield* nextUuid()}`);
    const dispatchMode =
      shell !== null && shell.activeRunId !== null
        ? ({ type: "queue_after_active" } as const)
        : ({ type: "start_immediately" } as const);

    const dispatchResult = yield* threadManagement
      .dispatch({
        type: "message.dispatch",
        commandId,
        threadId,
        messageId,
        text: promptBody,
        attachments: [],
        dispatchMode,
        createdBy: "agent",
        creationSource: "server",
      })
      .pipe(Effect.result);

    if (dispatchResult._tag === "Failure") {
      const errMessage =
        dispatchResult.failure instanceof Error
          ? dispatchResult.failure.message
          : "Failed to dispatch trigger prompt.";
      yield* db.sql`
        UPDATE agy_bot_triggers
        SET last_triggered_at = ${nowIso},
            next_run_at = ${nextRunAt},
            last_status = 'failed',
            last_error = ${errMessage},
            updated_at = ${nowIso}
        WHERE id = ${trigger.id}
      `.pipe(Effect.ignore);
      yield* audit
        .recordFinish(execution.id, { status: "failed", error: errMessage })
        .pipe(Effect.ignore);
      if (Option.isSome(needsYouOpt)) {
        yield* needsYouOpt.value
          .upsertItem({
            kind: "failure_alert",
            source: "bot",
            priority: "high",
            botId: bot.id,
            threadId,
            title: `Trigger "${trigger.name}" failed`,
            summary: errMessage,
          })
          .pipe(Effect.ignore);
      }
      return yield* new AgyBotTriggerError({
        operation: "fireTrigger.dispatch",
        botId: bot.id,
        triggerId: trigger.id,
        message: errMessage,
        cause: dispatchResult.failure,
      });
    }

    yield* db.sql`
      UPDATE agy_bot_triggers
      SET last_triggered_at = ${nowIso},
          next_run_at = ${nextRunAt},
          run_count = run_count + 1,
          last_status = 'triggered',
          last_error = NULL,
          updated_at = ${nowIso}
      WHERE id = ${trigger.id}
    `.pipe(Effect.ignore);

    if (Option.isSome(presenceOpt)) {
      yield* presenceOpt.value
        .setActiveRoutine(bot.id, { id: trigger.id, name: trigger.name })
        .pipe(Effect.ignore);
    }

    const refreshed = (yield* loadTriggerById(trigger.id, bot.id)) ?? trigger;
    return {
      trigger: refreshed,
      executionId: execution.id,
      threadId,
    } satisfies AgyBotTriggerRunNowResult;
  });

  const runNow = Effect.fn("AgyBotTriggerEngine.runNow")(function* (
    input: AgyBotTriggerRunNowInput,
  ) {
    const trigger = yield* loadTriggerById(input.triggerId, input.botId);
    if (trigger === null) {
      return yield* new AgyBotTriggerError({
        operation: "runNow",
        botId: input.botId,
        triggerId: input.triggerId,
        message: "Trigger not found.",
      });
    }
    return yield* fireTrigger(trigger, { forceWhenPaused: true });
  });

  const tickCronNow = Effect.fn("AgyBotTriggerEngine.tickCronNow")(function* () {
    const nowMs = yield* Clock.currentTimeMillis;
    const nowUtc = DateTime.makeUnsafe(nowMs);
    const now = DateTime.toDateUtc(nowUtc);
    const nowIso = DateTime.formatIso(nowUtc);
    const dueRows = yield* db.sql<TriggerRow>`
      SELECT *
      FROM agy_bot_triggers
      WHERE enabled = 1
        AND paused_by_archive = 0
        AND kind = 'cron'
        AND next_run_at IS NOT NULL
        AND next_run_at <= ${nowIso}
    `.pipe(Effect.orElseSucceed(() => []));

    const firedIds: Array<string> = [];
    for (const row of dueRows) {
      const trigger = rowToTrigger(row);
      if (trigger.config.kind !== "cron" || trigger.nextRunAt === null) continue;
      const cronConfig = trigger.config;
      const scheduledUtc = DateTime.make(trigger.nextRunAt);
      if (Option.isNone(scheduledUtc)) continue;
      const onTimeGraceMs = Math.max(DEFAULT_CRON_ON_TIME_GRACE_MS, cronPollMs * 2);
      const evaluationOpt = yield* Effect.try({
        try: () =>
          evaluateCronMisfire({
            expression: cronConfig.expression,
            timezone: cronConfig.timezone,
            misfire: cronConfig.misfire,
            scheduledFor: DateTime.toDateUtc(scheduledUtc.value),
            now,
            onTimeGraceMs,
          }),
        catch: (cause) =>
          new AgyBotTriggerError({
            operation: "tickCron.evaluate",
            botId: trigger.botId,
            triggerId: trigger.id,
            message: "Failed to evaluate cron schedule.",
            cause,
          }),
      }).pipe(Effect.option);
      if (Option.isNone(evaluationOpt)) continue;
      const evaluation = evaluationOpt.value;

      const nextIso = evaluation.nextRunAt.toISOString();
      const paused = yield* profiles
        .isPaused(trigger.botId)
        .pipe(Effect.orElseSucceed(() => false));
      const bot = yield* botStore.getBot(trigger.botId).pipe(Effect.orElseSucceed(() => null));
      if (paused || bot === null || bot.archivedAt !== null) {
        yield* db.sql`
          UPDATE agy_bot_triggers SET next_run_at = ${nextIso}, updated_at = ${nowIso} WHERE id = ${trigger.id}
        `.pipe(Effect.ignore);
        continue;
      }

      if (!evaluation.shouldFireNow) {
        yield* db.sql`
          UPDATE agy_bot_triggers
          SET next_run_at = ${nextIso}, last_status = 'skipped_misfire', updated_at = ${nowIso}
          WHERE id = ${trigger.id}
        `.pipe(Effect.ignore);
        continue;
      }

      const res = yield* fireTrigger(trigger, { nextRunAtOverride: nextIso }).pipe(Effect.result);
      if (res._tag === "Success") firedIds.push(trigger.id);
    }
    return firedIds;
  });

  const pollRepoChangesNow = Effect.fn("AgyBotTriggerEngine.pollRepoChangesNow")(function* () {
    const projectService = Option.getOrUndefined(projectsOpt);
    if (projectService === undefined) return [] as ReadonlyArray<string>;
    const rows = yield* db.sql<TriggerRow>`
      SELECT *
      FROM agy_bot_triggers
      WHERE enabled = 1 AND paused_by_archive = 0 AND kind = 'repo_change'
    `.pipe(Effect.orElseSucceed(() => []));
    if (rows.length === 0) return [] as ReadonlyArray<string>;

    const nowMs = yield* Clock.currentTimeMillis;
    const firedIds: Array<string> = [];
    const byProject = new Map<ProjectId, Array<AgyBotTrigger>>();
    for (const row of rows) {
      const trigger = rowToTrigger(row);
      if (trigger.config.kind !== "repo_change" || trigger.config.projectId === undefined) continue;
      const listForProj = byProject.get(trigger.config.projectId) ?? [];
      listForProj.push(trigger);
      byProject.set(trigger.config.projectId, listForProj);
    }

    for (const [projectId, triggers] of byProject) {
      const projectOpt = yield* projectService
        .getById(projectId)
        .pipe(Effect.orElseSucceed(() => Option.none()));
      if (Option.isNone(projectOpt)) continue;
      const current = yield* inspectRepoEffect(projectOpt.value.workspaceRoot);
      if (current === null) continue;
      const previous = repoSnapshots.get(projectId);
      repoSnapshots.set(projectId, current);
      if (previous === undefined) continue;

      const headChanged =
        previous.headSha !== current.headSha || previous.branch !== current.branch;
      const prevFiles = new Set(previous.changedFiles);
      const newlyChanged = current.changedFiles.filter((file) => !prevFiles.has(file));
      if (!headChanged && newlyChanged.length === 0) continue;

      let commitChangedFiles: ReadonlyArray<string> = [];
      if (previous.headSha !== current.headSha) {
        if (current.committedFiles !== undefined) {
          commitChangedFiles = current.committedFiles;
        } else if (customInspectRepo === undefined) {
          const diffRaw = yield* execGitOutput(projectOpt.value.workspaceRoot, [
            "diff",
            "--name-only",
            previous.headSha,
            current.headSha,
          ]);
          if (diffRaw !== null) {
            commitChangedFiles = diffRaw
              .split(/\r?\n/)
              .map((line) => line.trim())
              .filter((entry) => entry.length > 0);
          }
        }
      }

      for (const trigger of triggers) {
        if (trigger.config.kind !== "repo_change") continue;
        if (
          trigger.config.branchPattern !== undefined &&
          !matchesGlobPattern(current.branch, trigger.config.branchPattern)
        ) {
          continue;
        }
        const relevantFiles =
          newlyChanged.length > 0
            ? newlyChanged
            : commitChangedFiles.length > 0
              ? commitChangedFiles
              : current.changedFiles;
        if (trigger.config.pathGlobs.length > 0) {
          if (relevantFiles.length === 0) continue;
          const anyMatch = relevantFiles.some((file) =>
            trigger.config.kind === "repo_change"
              ? trigger.config.pathGlobs.some((glob) => matchesGlobPattern(file, glob))
              : false,
          );
          if (!anyMatch) continue;
        }
        const lastFired = lastRepoTriggerMs.get(trigger.id) ?? 0;
        if (nowMs - lastFired < trigger.config.debounceSec * 1_000) continue;

        lastRepoTriggerMs.set(trigger.id, nowMs);
        const contextSuffix = `[Repo Change] branch=${current.branch} head=${current.headSha.slice(0, 10)} files=${relevantFiles.slice(0, 20).join(", ") || "(commit updated)"}`;
        const res = yield* fireTrigger(trigger, { contextSuffix }).pipe(Effect.result);
        if (res._tag === "Success") firedIds.push(trigger.id);
      }
    }
    return firedIds;
  });

  const pollPrEventsNow = Effect.fn("AgyBotTriggerEngine.pollPrEventsNow")(function* () {
    const prService = Option.getOrUndefined(prServiceOpt);
    if (prService === undefined) return [] as ReadonlyArray<string>;
    const rows = yield* db.sql<TriggerRow>`
      SELECT *
      FROM agy_bot_triggers
      WHERE enabled = 1 AND paused_by_archive = 0 AND kind = 'pr_event'
    `.pipe(Effect.orElseSucceed(() => []));
    if (rows.length === 0) return [] as ReadonlyArray<string>;

    const byProject = new Map<ProjectId, Array<AgyBotTrigger>>();
    for (const row of rows) {
      const trigger = rowToTrigger(row);
      if (trigger.config.kind !== "pr_event" || trigger.config.projectId === undefined) continue;
      const listForProj = byProject.get(trigger.config.projectId) ?? [];
      listForProj.push(trigger);
      byProject.set(trigger.config.projectId, listForProj);
    }

    const firedIds: Array<string> = [];
    for (const [projectId, triggers] of byProject) {
      const result = yield* prService
        .list({ state: "all", projectId, limit: 100 })
        .pipe(Effect.orElseSucceed(() => null));
      if (result === null) continue;

      const prevMap = prSnapshots.get(projectId) ?? new Map<string, ObservedPrState>();
      const nextMap = new Map<string, ObservedPrState>();
      const seeded = prSeededProjects.has(projectId);

      for (const entry of result.entries) {
        const key = `${entry.repository}#${entry.number}`;
        const nextState: ObservedPrState = {
          state: entry.state,
          viewerReviewRequested: entry.viewerReviewRequested,
          checksState: entry.checksState,
        };
        nextMap.set(key, nextState);
        if (!seeded) continue;

        const detected = detectPrEvents(prevMap.get(key), entry);
        if (detected.length === 0) continue;

        for (const trigger of triggers) {
          if (trigger.config.kind !== "pr_event") continue;
          const matchedEvents = detected.filter(
            (eventType) =>
              trigger.config.kind === "pr_event" && trigger.config.events.includes(eventType),
          );
          if (matchedEvents.length === 0) continue;
          const contextSuffix = `[PR Event: ${matchedEvents.join(", ")}] ${entry.repository}#${entry.number} "${entry.title}" (${entry.url})`;
          const res = yield* fireTrigger(trigger, { contextSuffix }).pipe(Effect.result);
          if (res._tag === "Success") firedIds.push(trigger.id);
        }
      }

      prSnapshots.set(projectId, nextMap);
      prSeededProjects.add(projectId);
    }
    return firedIds;
  });

  const emitBotHandoff = Effect.fn("AgyBotTriggerEngine.emitBotHandoff")(function* (
    event: AgyBotHandoffEvent,
  ) {
    const rows = yield* db.sql<TriggerRow>`
      SELECT *
      FROM agy_bot_triggers
      WHERE enabled = 1 AND paused_by_archive = 0 AND kind = 'bot_handoff'
    `.pipe(Effect.orElseSucceed(() => []));
    const firedIds: Array<string> = [];
    for (const row of rows) {
      const trigger = rowToTrigger(row);
      if (trigger.config.kind !== "bot_handoff") continue;
      if (event.toBotId !== undefined && trigger.botId !== event.toBotId) continue;
      if (
        trigger.config.fromBotIds !== undefined &&
        trigger.config.fromBotIds.length > 0 &&
        !trigger.config.fromBotIds.includes(event.fromBotId)
      ) {
        continue;
      }
      if (trigger.config.tagFilter !== undefined && trigger.config.tagFilter !== event.tag) {
        continue;
      }
      const contextSuffix = `[Bot Handoff from ${event.fromBotId}${event.tag ? ` tag=${event.tag}` : ""}]\n${event.prompt}`;
      const res = yield* fireTrigger(trigger, { contextSuffix }).pipe(Effect.result);
      if (res._tag === "Success") firedIds.push(trigger.id);
    }
    return firedIds;
  });

  const notifySwarmCompleted = Effect.fn("AgyBotTriggerEngine.notifySwarmCompleted")(function* (
    event: AgySwarmCompletedEvent,
  ) {
    const rows = yield* db.sql<TriggerRow>`
      SELECT *
      FROM agy_bot_triggers
      WHERE enabled = 1 AND paused_by_archive = 0 AND kind = 'swarm_completed'
    `.pipe(Effect.orElseSucceed(() => []));
    const firedIds: Array<string> = [];
    const participants = new Set<BotId>(event.participantBotIds);
    for (const row of rows) {
      const trigger = rowToTrigger(row);
      if (trigger.config.kind !== "swarm_completed") continue;
      if (trigger.config.originBotOnly && event.originBotId !== trigger.botId) continue;
      if (
        trigger.config.onlyWhenParticipating &&
        !participants.has(trigger.botId) &&
        event.originBotId !== trigger.botId
      ) {
        continue;
      }
      const contextSuffix = `[Swarm Completed: ${event.swarmId}]${event.summary ? `\n${event.summary}` : ""}`;
      const res = yield* fireTrigger(trigger, { contextSuffix }).pipe(Effect.result);
      if (res._tag === "Success") firedIds.push(trigger.id);
    }
    return firedIds;
  });

  // EventSinkV2 automatic audit trail recorder for bot runs, tool calls, and token usage.
  const handleDomainEvent = Effect.fn("AgyBotTriggerEngine.handleDomainEvent")(function* (
    event: OrchestrationV2DomainEvent,
  ) {
    if (event.type === "run.created" || event.type === "run.updated") {
      const run = event.payload;
      const bot = yield* bots.threadOwner(run.threadId).pipe(Effect.orElseSucceed(() => null));
      if (bot === null) return;

      const isTerminal =
        run.status === "completed" ||
        run.status === "failed" ||
        run.status === "interrupted" ||
        run.status === "cancelled" ||
        run.status === "rolled_back";

      let auditId = auditIdByRunId.get(run.id);
      if (auditId === undefined) {
        const existingByRun = yield* audit
          .findByRunId(run.id)
          .pipe(Effect.orElseSucceed(() => null));
        if (existingByRun !== null) {
          auditId = existingByRun.id;
          auditIdByRunId.set(run.id, auditId);
        } else {
          // Link to an unattached running trigger/redirect audit row on this thread if present.
          const pendingThreadAudit = yield* audit
            .findLatestRunningByThread(bot.id, run.threadId)
            .pipe(Effect.orElseSucceed(() => null));
          if (pendingThreadAudit !== null && pendingThreadAudit.runId === null) {
            yield* audit
              .recordUpdate(pendingThreadAudit.id, {
                runId: run.id,
                modelUsed: `${run.modelSelection.instanceId}/${run.modelSelection.model}`,
              })
              .pipe(Effect.ignore);
            auditId = pendingThreadAudit.id;
            auditIdByRunId.set(run.id, auditId);
          } else {
            const created = yield* audit
              .recordStart({
                botId: bot.id,
                threadId: run.threadId,
                runId: run.id,
                triggerKind: "manual",
                triggerLabel: "Chat turn",
                modelUsed: `${run.modelSelection.instanceId}/${run.modelSelection.model}`,
              })
              .pipe(Effect.orElseSucceed(() => null));
            if (created !== null) {
              auditId = created.id;
              auditIdByRunId.set(run.id, auditId);
            }
          }
        }
      }

      if (isTerminal && auditId !== undefined) {
        const totals = runTotalsByRunId.get(run.id);
        const mappedStatus: AgyBotExecutionStatus =
          run.status === "completed"
            ? "completed"
            : run.status === "failed"
              ? "failed"
              : "cancelled";
        yield* audit
          .recordFinish(auditId, {
            status: mappedStatus,
            ...(totals === undefined
              ? {}
              : {
                  tokensIn: totals.in,
                  tokensOut: totals.out,
                  cachedTokens: totals.cached,
                }),
          })
          .pipe(Effect.ignore);
        auditIdByRunId.delete(run.id);
        runTotalsByRunId.delete(run.id);
        if (Option.isSome(presenceOpt)) {
          yield* presenceOpt.value.setActiveRoutine(bot.id, null).pipe(Effect.ignore);
        }
      }
      return;
    }

    if (event.type === "turn-item.updated") {
      const item = event.payload;
      const runId = item.runId;
      if (runId === null) return;
      const auditId = auditIdByRunId.get(runId);
      if (auditId === undefined) return;

      let toolName: string | null = null;
      if (item.type === "command_execution") toolName = "command_execution";
      else if (item.type === "file_change") toolName = "file_change";
      else if (item.type === "file_search") toolName = "file_search";
      else if (item.type === "web_search") toolName = "web_search";
      else if (item.type === "dynamic_tool") toolName = item.toolName ?? "dynamic_tool";
      else if (item.type === "subagent") toolName = "subagent";
      if (toolName === null) return;

      const isError = item.status === "failed";
      const prev = recordedToolItems.get(item.id);
      if (prev === undefined) {
        recordedToolItems.set(item.id, { name: toolName, errored: isError });
        if (recordedToolItems.size > 4096) {
          const oldest = recordedToolItems.keys().next().value;
          if (oldest !== undefined) recordedToolItems.delete(oldest);
        }
        yield* audit.recordToolInvocation(auditId, toolName, isError).pipe(Effect.ignore);
      } else if (!prev.errored && isError) {
        recordedToolItems.set(item.id, { name: prev.name, errored: true });
        yield* audit
          .recordToolInvocation(auditId, prev.name, true, { errorOnly: true })
          .pipe(Effect.ignore);
      }
      return;
    }

    if (event.type === "provider-turn.updated") {
      const turn = event.payload;
      const runId = event.runId ?? null;
      if (runId === null) return;
      const auditId = auditIdByRunId.get(runId);
      const usage = turn.tokenUsage;
      if (auditId === undefined || usage === undefined) return;

      const nextIn = Math.max(0, usage.inputTokens ?? 0);
      const nextOut = Math.max(0, usage.outputTokens ?? 0);
      const nextCached = Math.max(0, usage.cachedInputTokens ?? 0);
      const prev = turnTokensByTurnId.get(turn.id) ?? { in: 0, out: 0, cached: 0 };
      const deltaIn = Math.max(0, nextIn - prev.in);
      const deltaOut = Math.max(0, nextOut - prev.out);
      const deltaCached = Math.max(0, nextCached - prev.cached);
      if (deltaIn === 0 && deltaOut === 0 && deltaCached === 0) return;

      turnTokensByTurnId.set(turn.id, {
        in: Math.max(prev.in, nextIn),
        out: Math.max(prev.out, nextOut),
        cached: Math.max(prev.cached, nextCached),
      });
      if (turnTokensByTurnId.size > 4096) {
        const oldest = turnTokensByTurnId.keys().next().value;
        if (oldest !== undefined) turnTokensByTurnId.delete(oldest);
      }

      const runTotals = runTotalsByRunId.get(runId) ?? { in: 0, out: 0, cached: 0 };
      runTotals.in += deltaIn;
      runTotals.out += deltaOut;
      runTotals.cached += deltaCached;
      runTotalsByRunId.set(runId, runTotals);

      yield* audit
        .recordUpdate(auditId, {
          tokensIn: runTotals.in,
          tokensOut: runTotals.out,
          cachedTokens: runTotals.cached,
        })
        .pipe(Effect.ignore);
    }
  });

  // Subscribe to EventSinkV2 for live audit tracking (skip historical replay on startup).
  const startAfterSequence = yield* Effect.suspend(() =>
    typeof eventSink.latestSequence === "function" ? eventSink.latestSequence() : Effect.undefined,
  ).pipe(Effect.catchCause(() => Effect.undefined));
  yield* forkParked(
    eventSink
      .stream({
        eventTypes: ["run.created", "run.updated", "turn-item.updated", "provider-turn.updated"],
        bounded: false,
        ...(startAfterSequence === undefined ? {} : { afterSequence: startAfterSequence }),
      })
      .pipe(
        Stream.runForEach((stored) =>
          handleDomainEvent(stored.event as OrchestrationV2DomainEvent).pipe(Effect.ignoreCause),
        ),
        Effect.ignoreCause,
      ),
  );

  // Subscribe to AgySwarm activeChanges to detect swarm completions.
  if (Option.isSome(swarmOpt)) {
    const swarmService = swarmOpt.value;
    yield* forkParked(
      swarmService.activeChanges.pipe(
        Stream.runForEach((active) =>
          Effect.gen(function* () {
            const currentByKey = new Map<string, ThreadId>();
            for (const entry of active.active) {
              currentByKey.set(entry.threadId, entry.threadId);
            }
            for (const [key, coordinatorThreadId] of Array.from(
              activeSwarmCoordinators.entries(),
            )) {
              if (!currentByKey.has(key)) {
                activeSwarmCoordinators.delete(key);
                const snap = yield* swarmService
                  .snapshot(coordinatorThreadId)
                  .pipe(Effect.orElseSucceed(() => null));
                if (snap === null || snap.doneAt === null) continue;
                const swarmId = snap.id;
                if (completedSwarmsNotified.has(swarmId)) continue;
                completedSwarmsNotified.add(swarmId);
                const originBot = yield* bots
                  .threadOwner(coordinatorThreadId)
                  .pipe(Effect.orElseSucceed(() => null));
                const participantRows = yield* db.sql<{ readonly bot_id: string }>`
                  SELECT DISTINCT bot_id FROM agy_swarm_bot_threads
                  WHERE swarm_id = ${swarmId} AND bot_id IS NOT NULL
                `.pipe(Effect.orElseSucceed(() => []));
                const participantSet = new Set<BotId>(
                  participantRows.map((row) => row.bot_id as BotId),
                );
                for (const member of snap?.members ?? []) {
                  if (member.botId != null) participantSet.add(member.botId);
                }
                const resolvedOriginBotId = snap?.originBotId ?? originBot?.id ?? null;
                if (resolvedOriginBotId !== null) participantSet.add(resolvedOriginBotId);
                yield* notifySwarmCompleted({
                  swarmId,
                  coordinatorThreadId,
                  participantBotIds: [...participantSet],
                  originBotId: resolvedOriginBotId,
                  summary: snap?.plan?.executiveSummary?.headline ?? snap?.title,
                }).pipe(Effect.ignore);
              }
            }
            for (const [key, threadId] of currentByKey) {
              activeSwarmCoordinators.set(key, threadId);
            }
          }),
        ),
        Effect.ignoreCause,
      ),
    );
    if (swarmService.subscribeSwarmCompleted !== undefined) {
      const completedSub = yield* swarmService.subscribeSwarmCompleted;
      yield* forkParked(
        Stream.fromSubscription(completedSub).pipe(
          Stream.runForEach((completed) =>
            Effect.gen(function* () {
              if (completedSwarmsNotified.has(completed.swarmId)) return;
              completedSwarmsNotified.add(completed.swarmId);
              yield* notifySwarmCompleted({
                swarmId: completed.swarmId,
                coordinatorThreadId: completed.coordinatorThreadId,
                participantBotIds: completed.participantBotIds,
                originBotId: completed.originBotId,
                summary: completed.summary ?? completed.swarmTitle,
              }).pipe(Effect.ignore);
            }),
          ),
          Effect.ignoreCause,
        ),
      );
    }
  }

  const queryNextCronDeadlineMs = Effect.fn("AgyBotTriggerEngine.queryNextCronDeadlineMs")(
    function* () {
      const rows = yield* db.sql<{ readonly next_run_at: string | null }>`
        SELECT MIN(next_run_at) AS next_run_at
        FROM agy_bot_triggers
        WHERE enabled = 1
          AND paused_by_archive = 0
          AND kind = 'cron'
          AND next_run_at IS NOT NULL
      `.pipe(Effect.orElseSucceed(() => []));
      const nextRunAt = rows[0]?.next_run_at;
      if (typeof nextRunAt !== "string") return null;
      const parsed = Date.parse(nextRunAt);
      return Number.isFinite(parsed) ? parsed : null;
    },
  );

  const hasEnabledTriggersOfKind = (kind: "repo_change" | "pr_event") =>
    db.sql<{ readonly count: number | bigint }>`
      SELECT COUNT(*) AS count
      FROM agy_bot_triggers
      WHERE enabled = 1 AND paused_by_archive = 0 AND kind = ${kind}
    `.pipe(
      Effect.map((rows) => Number(rows[0]?.count ?? 0) > 0),
      Effect.orElseSucceed(() => false),
    );

  // Wake parked trigger loops when bot archive/unarchive/delete updates paused_by_archive.
  if (
    (cronPollMs > 0 || repoPollMs > 0 || prPollMs > 0) &&
    bots.subscribeBotChanges !== undefined
  ) {
    const botChangesSub = yield* bots.subscribeBotChanges;
    yield* forkParked(
      Stream.fromSubscription(botChangesSub).pipe(
        Stream.runForEach(() =>
          Effect.sleep(Duration.millis(250)).pipe(
            Effect.andThen(signalAllTriggerLoops()),
            Effect.ignoreCause,
          ),
        ),
        Effect.ignoreCause,
      ),
    );
  }

  // Deadline/event-driven background loops (disabled when interval <= 0 for deterministic unit tests).
  if (cronPollMs > 0) {
    yield* forkParked(
      Effect.forever(
        Effect.gen(function* () {
          const nextDeadlineMs = yield* queryNextCronDeadlineMs();
          if (nextDeadlineMs === null) {
            yield* Queue.take(cronWakeQueue);
            return;
          }
          const nowMs = yield* Clock.currentTimeMillis;
          const waitMs = Math.max(0, nextDeadlineMs - nowMs);
          if (waitMs > 0) {
            const woken = yield* Effect.raceFirst(
              Effect.as(Queue.take(cronWakeQueue), true),
              Effect.as(Effect.sleep(Duration.millis(waitMs)), false),
            );
            if (woken) return;
          }
          yield* tickCronNow().pipe(Effect.ignoreCause);
          const afterDeadlineMs = yield* queryNextCronDeadlineMs();
          if (afterDeadlineMs !== null) {
            const afterNowMs = yield* Clock.currentTimeMillis;
            if (afterDeadlineMs <= afterNowMs) {
              yield* Effect.raceFirst(
                Queue.take(cronWakeQueue),
                Effect.sleep(Duration.millis(cronPollMs)),
              );
            }
          }
        }).pipe(Effect.ignoreCause),
      ),
    );
  }
  if (repoPollMs > 0 && Option.isSome(projectsOpt)) {
    yield* forkParked(
      Effect.forever(
        Effect.gen(function* () {
          if (!(yield* hasEnabledTriggersOfKind("repo_change"))) {
            yield* Queue.take(repoWakeQueue);
            return;
          }
          yield* pollRepoChangesNow().pipe(Effect.ignoreCause);
          yield* Effect.raceFirst(
            Queue.take(repoWakeQueue),
            Effect.sleep(Duration.millis(repoPollMs)),
          );
        }).pipe(Effect.ignoreCause),
      ),
    );
  }
  if (prPollMs > 0 && Option.isSome(prServiceOpt)) {
    yield* forkParked(
      Effect.forever(
        Effect.gen(function* () {
          if (!(yield* hasEnabledTriggersOfKind("pr_event"))) {
            yield* Queue.take(prWakeQueue);
            return;
          }
          yield* pollPrEventsNow().pipe(Effect.ignoreCause);
          yield* Effect.raceFirst(Queue.take(prWakeQueue), Effect.sleep(Duration.millis(prPollMs)));
        }).pipe(Effect.ignoreCause),
      ),
    );
  }

  return AgyBotTriggerEngine.of({
    list,
    upsert,
    delete: deleteTrigger,
    runNow,
    emitBotHandoff,
    notifySwarmCompleted,
    tickCronNow,
    pollRepoChangesNow,
    pollPrEventsNow,
  });
});

export const layer = Layer.effect(AgyBotTriggerEngine, make());
export const layerWithOptions = (options: AgyBotTriggerEngineOptions) =>
  Layer.effect(AgyBotTriggerEngine, make(options));
