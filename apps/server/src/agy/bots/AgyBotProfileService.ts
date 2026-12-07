import {
  AGY_FAILOVER_COOLDOWN_DEFAULT_SEC,
  AgyBotProfileExtension,
  defaultAgyBotProfileExtension,
  type AgyAutonomyApprovalGate,
  type AgyBotProfileUpdateInput,
  type AgyFailoverTrigger,
  type BotId,
  type ModelSelection,
  type RunId,
  type ThreadId,
} from "@t3tools/contracts";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as PubSub from "effect/PubSub";
import * as Ref from "effect/Ref";
import * as Schema from "effect/Schema";
import type * as Scope from "effect/Scope";

import * as AgyDatabase from "../AgyDatabase.ts";

export class AgyBotProfileError extends Schema.TaggedError<AgyBotProfileError>()(
  "AgyBotProfileError",
  {
    operation: Schema.String,
    botId: Schema.optional(Schema.String),
    cause: Schema.Defect(),
  },
) {
  override get message(): string {
    return "Failed to access bot profile settings.";
  }
}

export function modelSelectionKey(selection: Pick<ModelSelection, "instanceId" | "model">): string {
  return `${selection.instanceId}::${selection.model}`;
}

function canonicalizeToolScopeAppKey(value: string): string {
  const canonical = value
    .trim()
    .toLowerCase()
    .replace(/[\s-]+/g, "_")
    .replace(/[^a-z0-9_]/g, "")
    .replace(/_+/g, "_")
    .replace(/^_+|_+$/g, "");
  return canonical.length > 0 ? canonical : value.trim().toLowerCase();
}

function normalizeAllowedToolScopes(
  scopes: Readonly<Record<string, ReadonlyArray<string>>>,
): Record<string, ReadonlyArray<string>> {
  const normalized: Record<string, Array<string>> = {};
  for (const [rawKey, rawTools] of Object.entries(scopes)) {
    const key = canonicalizeToolScopeAppKey(rawKey);
    if (key.length === 0) continue;
    const existing = normalized[key] ?? [];
    const seen = new Set(existing);
    for (const rawTool of rawTools) {
      const tool = rawTool.trim();
      if (tool.length === 0 || seen.has(tool)) continue;
      seen.add(tool);
      existing.push(tool);
    }
    normalized[key] = existing;
  }
  return normalized;
}

type FailoverRunLeaseStatus = "in_flight" | "dispatched" | "held" | "yielded";

interface FailoverRunLeaseEntry {
  readonly threadId: ThreadId;
  readonly status: FailoverRunLeaseStatus;
  readonly expiresAtMs: number;
}

const DEFAULT_FAILOVER_IN_FLIGHT_TTL_MS = 60_000;
const DEFAULT_FAILOVER_SETTLED_TTL_MS = 3_600_000;
const MAX_FAILOVER_RUN_LEASES = 2048;

interface ProfileRow {
  readonly bot_id: string;
  readonly archetype_id: string | null;
  readonly paused: number;
  readonly profile_json: string;
  readonly updated_at: string;
}

const decodeProfileExtension = Schema.decodeUnknownSync(AgyBotProfileExtension);
const decodeProfileExtensionEffect = Schema.decodeUnknownEffect(AgyBotProfileExtension);
const encodeProfileJson = Schema.encodeEffect(Schema.fromJsonString(AgyBotProfileExtension));

function parseProfileRow(row: ProfileRow): AgyBotProfileExtension {
  const botId = row.bot_id as BotId;
  const fallback = defaultAgyBotProfileExtension(botId, row.updated_at, {
    archetypeId: (row.archetype_id ?? null) as AgyBotProfileExtension["archetypeId"],
    paused: row.paused === 1,
  });
  try {
    const parsed = JSON.parse(row.profile_json) as Record<string, unknown>;
    const decoded = decodeProfileExtension({
      ...fallback,
      ...parsed,
      botId,
      archetypeId: row.archetype_id ?? parsed.archetypeId ?? null,
      paused: row.paused === 1,
      updatedAt: row.updated_at,
    });
    return {
      ...decoded,
      autonomyPolicy: {
        ...decoded.autonomyPolicy,
        allowedToolScopes: normalizeAllowedToolScopes(decoded.autonomyPolicy.allowedToolScopes),
      },
    };
  } catch {
    return fallback;
  }
}

export class AgyBotProfileService extends Context.Service<
  AgyBotProfileService,
  {
    readonly getProfile: (
      botId: BotId,
    ) => Effect.Effect<AgyBotProfileExtension, AgyBotProfileError>;
    readonly updateProfile: (
      input: AgyBotProfileUpdateInput,
    ) => Effect.Effect<AgyBotProfileExtension, AgyBotProfileError>;
    readonly isPaused: (botId: BotId) => Effect.Effect<boolean, AgyBotProfileError>;
    readonly setPaused: (
      botId: BotId,
      paused: boolean,
    ) => Effect.Effect<AgyBotProfileExtension, AgyBotProfileError>;
    readonly getAllowedToolScopes: (
      botId: BotId,
    ) => Effect.Effect<Readonly<Record<string, ReadonlyArray<string>>>, AgyBotProfileError>;
    readonly getRequireApprovalFor: (
      botId: BotId,
    ) => Effect.Effect<ReadonlyArray<AgyAutonomyApprovalGate>, AgyBotProfileError>;
    readonly recordModelCooldown: (
      botId: BotId,
      selection: Pick<ModelSelection, "instanceId" | "model">,
      cooldownSec?: number,
    ) => Effect.Effect<void, AgyBotProfileError>;
    readonly isModelInCooldown: (
      botId: BotId,
      selection: Pick<ModelSelection, "instanceId" | "model">,
    ) => Effect.Effect<boolean>;
    readonly clearModelCooldowns: (botId: BotId) => Effect.Effect<void>;
    readonly hasEligibleFallbackCandidate: (
      botId: BotId,
      trigger: AgyFailoverTrigger,
      currentModelKey: string,
      attemptedModelKeys?: ReadonlySet<string>,
    ) => Effect.Effect<boolean, AgyBotProfileError>;
    readonly reserveFailoverRun: (
      threadId: ThreadId,
      runId: RunId,
      ttlMs?: number,
    ) => Effect.Effect<void>;
    readonly completeFailoverRun: (
      threadId: ThreadId,
      runId: RunId,
      status: "dispatched" | "held" | "yielded",
      ttlMs?: number,
    ) => Effect.Effect<void>;
    readonly getFailoverRunState: (
      threadId: ThreadId,
      runId: RunId,
    ) => Effect.Effect<FailoverRunLeaseStatus | null>;
    readonly hasInFlightFailoverOnThread: (threadId: ThreadId) => Effect.Effect<boolean>;
    readonly subscribeFailoverYielded: Effect.Effect<
      PubSub.Subscription<ThreadId>,
      never,
      Scope.Scope
    >;
    readonly subscribeChanges: Effect.Effect<PubSub.Subscription<BotId>, never, Scope.Scope>;
  }
>()("t3/agy/bots/AgyBotProfileService") {}

const make = Effect.gen(function* () {
  const db = yield* AgyDatabase.AgyDatabase;
  const changes = yield* PubSub.unbounded<BotId>();
  const failoverYielded = yield* PubSub.unbounded<ThreadId>();
  const cooldownsRef = yield* Ref.make<Map<string, number>>(new Map());
  const failoverRunLeasesRef = yield* Ref.make<Map<string, FailoverRunLeaseEntry>>(new Map());

  const cooldownKey = (botId: BotId, modelKey: string): string => `${botId}::${modelKey}`;
  const failoverLeaseKey = (threadId: ThreadId, runId: RunId): string => `${threadId}::${runId}`;

  const getProfile = Effect.fn("AgyBotProfileService.getProfile")(function* (botId: BotId) {
    const rows = yield* db.sql<ProfileRow>`
      SELECT bot_id, archetype_id, paused, profile_json, updated_at
      FROM agy_bot_profiles
      WHERE bot_id = ${botId}
      LIMIT 1
    `.pipe(
      Effect.mapError((cause) => new AgyBotProfileError({ operation: "getProfile", botId, cause })),
    );
    const row = rows[0];
    if (row !== undefined) return parseProfileRow(row);
    const now = DateTime.formatIso(yield* DateTime.now);
    return defaultAgyBotProfileExtension(botId, now, { paused: false });
  });

  const persistProfile = Effect.fn("AgyBotProfileService.persistProfile")(function* (
    profile: AgyBotProfileExtension,
    operation: string,
  ) {
    const normalizedInput: AgyBotProfileExtension = {
      ...profile,
      autonomyPolicy: {
        ...profile.autonomyPolicy,
        allowedToolScopes: normalizeAllowedToolScopes(profile.autonomyPolicy.allowedToolScopes),
      },
    };
    const validated = yield* decodeProfileExtensionEffect(normalizedInput).pipe(
      Effect.mapError(
        (cause) => new AgyBotProfileError({ operation, botId: profile.botId, cause }),
      ),
    );
    const pausedFlag = validated.paused ? 1 : 0;
    const json = yield* encodeProfileJson(validated).pipe(
      Effect.mapError(
        (cause) => new AgyBotProfileError({ operation, botId: validated.botId, cause }),
      ),
    );
    yield* db.sql`
      INSERT INTO agy_bot_profiles (bot_id, archetype_id, paused, profile_json, updated_at)
      VALUES (${validated.botId}, ${validated.archetypeId}, ${pausedFlag}, ${json}, ${validated.updatedAt})
      ON CONFLICT(bot_id) DO UPDATE SET
        archetype_id = excluded.archetype_id,
        paused = excluded.paused,
        profile_json = excluded.profile_json,
        updated_at = excluded.updated_at
    `.pipe(
      Effect.mapError(
        (cause) => new AgyBotProfileError({ operation, botId: validated.botId, cause }),
      ),
    );
    yield* PubSub.publish(changes, validated.botId);
    return validated;
  });

  const updateProfile = Effect.fn("AgyBotProfileService.updateProfile")(function* (
    input: AgyBotProfileUpdateInput,
  ) {
    const current = yield* getProfile(input.botId);
    const now = DateTime.formatIso(yield* DateTime.now);
    const next: AgyBotProfileExtension = {
      ...current,
      ...(input.archetypeId === undefined ? {} : { archetypeId: input.archetypeId }),
      ...(input.paused === undefined ? {} : { paused: input.paused }),
      ...(input.fallbackModelChain === undefined
        ? {}
        : { fallbackModelChain: input.fallbackModelChain }),
      ...(input.autoFailoverEnabled === undefined
        ? {}
        : { autoFailoverEnabled: input.autoFailoverEnabled }),
      ...(input.failoverCooldownSec === undefined
        ? {}
        : { failoverCooldownSec: input.failoverCooldownSec }),
      ...(input.budget === undefined ? {} : { budget: input.budget }),
      ...(input.autonomyPolicy === undefined ? {} : { autonomyPolicy: input.autonomyPolicy }),
      updatedAt: now,
    };
    return yield* persistProfile(next, "updateProfile");
  });

  const isPaused = Effect.fn("AgyBotProfileService.isPaused")(function* (botId: BotId) {
    const rows = yield* db.sql<{ readonly paused: number }>`
      SELECT paused FROM agy_bot_profiles WHERE bot_id = ${botId} LIMIT 1
    `.pipe(
      Effect.mapError((cause) => new AgyBotProfileError({ operation: "isPaused", botId, cause })),
    );
    return rows[0]?.paused === 1;
  });

  const setPaused = Effect.fn("AgyBotProfileService.setPaused")(function* (
    botId: BotId,
    paused: boolean,
  ) {
    const current = yield* getProfile(botId);
    const now = DateTime.formatIso(yield* DateTime.now);
    return yield* persistProfile({ ...current, paused, updatedAt: now }, "setPaused");
  });

  const getAllowedToolScopes = Effect.fn("AgyBotProfileService.getAllowedToolScopes")(function* (
    botId: BotId,
  ) {
    const profile = yield* getProfile(botId);
    return profile.autonomyPolicy.allowedToolScopes;
  });

  const getRequireApprovalFor = Effect.fn("AgyBotProfileService.getRequireApprovalFor")(function* (
    botId: BotId,
  ) {
    const profile = yield* getProfile(botId);
    return profile.autonomyPolicy.requireApprovalFor;
  });

  const isModelKeyInCooldown = Effect.fnUntraced(function* (botId: BotId, modelKey: string) {
    const nowMs = yield* Clock.currentTimeMillis;
    const key = cooldownKey(botId, modelKey);
    return yield* Ref.modify(cooldownsRef, (current) => {
      const expiry = current.get(key);
      if (expiry === undefined) return [false, current] as const;
      if (expiry <= nowMs) {
        const next = new Map(current);
        next.delete(key);
        return [false, next] as const;
      }
      return [true, current] as const;
    });
  });

  const recordModelCooldown = Effect.fn("AgyBotProfileService.recordModelCooldown")(function* (
    botId: BotId,
    selection: Pick<ModelSelection, "instanceId" | "model">,
    cooldownSec?: number,
  ) {
    const effectiveCooldownSec =
      cooldownSec ??
      (yield* getProfile(botId)).failoverCooldownSec ??
      AGY_FAILOVER_COOLDOWN_DEFAULT_SEC;
    const nowMs = yield* Clock.currentTimeMillis;
    const key = cooldownKey(botId, modelSelectionKey(selection));
    yield* Ref.update(cooldownsRef, (current) => {
      const next = new Map(current);
      next.set(key, nowMs + Math.max(1, effectiveCooldownSec) * 1000);
      return next;
    });
  });

  const isModelInCooldown = Effect.fn("AgyBotProfileService.isModelInCooldown")(function* (
    botId: BotId,
    selection: Pick<ModelSelection, "instanceId" | "model">,
  ) {
    return yield* isModelKeyInCooldown(botId, modelSelectionKey(selection));
  });

  const clearModelCooldowns = Effect.fn("AgyBotProfileService.clearModelCooldowns")(function* (
    botId: BotId,
  ) {
    const prefix = `${botId}::`;
    yield* Ref.update(cooldownsRef, (current) => {
      const next = new Map<string, number>();
      for (const [key, expiry] of current) {
        if (!key.startsWith(prefix)) next.set(key, expiry);
      }
      return next;
    });
  });

  const hasEligibleFallbackCandidate = Effect.fn(
    "AgyBotProfileService.hasEligibleFallbackCandidate",
  )(function* (
    botId: BotId,
    trigger: AgyFailoverTrigger,
    currentModelKey: string,
    attemptedModelKeys?: ReadonlySet<string>,
  ) {
    const profile = yield* getProfile(botId);
    if (!profile.autoFailoverEnabled || profile.fallbackModelChain.length === 0) {
      return false;
    }
    for (const candidate of profile.fallbackModelChain) {
      if (!candidate.triggerOn.includes(trigger)) continue;
      const candidateKey = modelSelectionKey(candidate.selection);
      if (candidateKey === currentModelKey) continue;
      if (attemptedModelKeys?.has(candidateKey) === true) continue;
      if (yield* isModelKeyInCooldown(botId, candidateKey)) continue;
      return true;
    }
    return false;
  });

  const setFailoverRunLease = Effect.fnUntraced(function* (
    threadId: ThreadId,
    runId: RunId,
    status: FailoverRunLeaseStatus,
    ttlMs: number,
  ) {
    const nowMs = yield* Clock.currentTimeMillis;
    const key = failoverLeaseKey(threadId, runId);
    yield* Ref.update(failoverRunLeasesRef, (current) => {
      const next = new Map(current);
      next.delete(key);
      next.set(key, {
        threadId,
        status,
        expiresAtMs: nowMs + Math.max(1_000, ttlMs),
      });
      if (next.size > MAX_FAILOVER_RUN_LEASES) {
        for (const [k, entry] of next) {
          if (entry.expiresAtMs <= nowMs || next.size > MAX_FAILOVER_RUN_LEASES) {
            next.delete(k);
          }
          if (next.size <= MAX_FAILOVER_RUN_LEASES) break;
        }
      }
      return next;
    });
  });

  const reserveFailoverRun = Effect.fn("AgyBotProfileService.reserveFailoverRun")(function* (
    threadId: ThreadId,
    runId: RunId,
    ttlMs = DEFAULT_FAILOVER_IN_FLIGHT_TTL_MS,
  ) {
    yield* setFailoverRunLease(threadId, runId, "in_flight", ttlMs);
  });

  const completeFailoverRun = Effect.fn("AgyBotProfileService.completeFailoverRun")(function* (
    threadId: ThreadId,
    runId: RunId,
    status: "dispatched" | "held" | "yielded",
    ttlMs = DEFAULT_FAILOVER_SETTLED_TTL_MS,
  ) {
    yield* setFailoverRunLease(threadId, runId, status, ttlMs);
    if (status === "yielded") {
      yield* PubSub.publish(failoverYielded, threadId);
    }
  });

  const getFailoverRunState = Effect.fn("AgyBotProfileService.getFailoverRunState")(function* (
    threadId: ThreadId,
    runId: RunId,
  ) {
    const nowMs = yield* Clock.currentTimeMillis;
    const key = failoverLeaseKey(threadId, runId);
    return yield* Ref.modify(failoverRunLeasesRef, (current) => {
      const entry = current.get(key);
      if (entry === undefined) return [null, current] as const;
      if (entry.expiresAtMs <= nowMs) {
        const next = new Map(current);
        next.delete(key);
        return [null, next] as const;
      }
      return [entry.status, current] as const;
    });
  });

  const hasInFlightFailoverOnThread = Effect.fn("AgyBotProfileService.hasInFlightFailoverOnThread")(
    function* (threadId: ThreadId) {
      const nowMs = yield* Clock.currentTimeMillis;
      const current = yield* Ref.get(failoverRunLeasesRef);
      for (const entry of current.values()) {
        if (
          entry.threadId === threadId &&
          entry.status === "in_flight" &&
          entry.expiresAtMs > nowMs
        ) {
          return true;
        }
      }
      return false;
    },
  );

  return AgyBotProfileService.of({
    getProfile,
    updateProfile,
    isPaused,
    setPaused,
    getAllowedToolScopes,
    getRequireApprovalFor,
    recordModelCooldown,
    isModelInCooldown,
    clearModelCooldowns,
    hasEligibleFallbackCandidate,
    reserveFailoverRun,
    completeFailoverRun,
    getFailoverRunState,
    hasInFlightFailoverOnThread,
    subscribeFailoverYielded: PubSub.subscribe(failoverYielded),
    subscribeChanges: PubSub.subscribe(changes),
  });
});

export const layer = Layer.effect(AgyBotProfileService, make);
