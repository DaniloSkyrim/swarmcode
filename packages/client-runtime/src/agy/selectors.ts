// Fork: Pure shared Bots v2 selectors unifying Web, Desktop, Mobile, and Mobile-Nitro.
import {
  AGY_BOT_PRESENCE_STATES,
  AGY_NEEDS_YOU_KINDS,
  type AgyBotBudgetStatus,
  type AgyBotBudgetUsageSnapshot,
  type AgyBotPresenceEntry,
  type AgyBotPresenceState,
  type AgyNeedsYouItem,
  type AgyNeedsYouKind,
  type AgyNeedsYouPriority,
  type AgyNeedsYouSource,
  type AgyNeedsYouStatus,
  type AgyOperationalBudget,
  type BotId,
  type BotSummary,
  type EnvironmentId,
  type IsoDateTime,
  type ThreadId,
} from "@t3tools/contracts";
import type { BotActivityStatus } from "@t3tools/shared/beePersonality";

import { scopeThreadRef, scopedThreadKey } from "../environment/scoped.ts";
import type { EnvironmentThreadShell } from "../state/models.ts";
import {
  resolveThreadListRowStatus,
  type ThreadListRowStatusInput,
} from "../state/threadStatus.ts";

const EPOCH_ISO: IsoDateTime = "1970-01-01T00:00:00.000Z";
const MAX_DELEGATION_DEPTH = 32;
const FLOAT_PERCENT_EPSILON = 1e-7;

export type UnifiedBotOwner = Pick<BotSummary, "id" | "mainThreadId"> & {
  readonly environmentId: EnvironmentId;
};

export type UnifiedBotOwnedThread = Pick<
  EnvironmentThreadShell,
  "id" | "environmentId" | "lineage"
> & {
  readonly delegatedFrom?: EnvironmentThreadShell["delegatedFrom"] | null;
};

export type UnifiedBotFallbackThread = UnifiedBotOwnedThread &
  Omit<ThreadListRowStatusInput, "pendingGuestMessageCount"> & {
    readonly pendingGuestMessageCount?: number | undefined;
    readonly archivedAt: string | null;
    readonly title?: string | null | undefined;
    readonly updatedAt?: string | null | undefined;
  };

export interface UnifiedBotPresence extends AgyBotPresenceEntry {
  readonly source: "server" | "fallback";
  readonly legacyActivity: BotActivityStatus;
  readonly pendingApprovalsCount: number;
  readonly pendingQuestionsCount: number;
  readonly activeThreadsCount: number;
}

export interface UnifiedBotPresenceInput {
  readonly botId: BotId;
  /** Server-authoritative presence entry when connected to an `agyBotsSwarmV2` server. */
  readonly serverPresence?: AgyBotPresenceEntry | null | undefined;
  /** Local thread shells owned by this bot, used for fallback on older remote servers. */
  readonly threads?: readonly UnifiedBotFallbackThread[] | undefined;
  /** Fallback ISO timestamp (e.g. `bot.updatedAt`) when no thread supplies one. */
  readonly fallbackUpdatedAt?: IsoDateTime | undefined;
}

const threadKeyOf = (environmentId: EnvironmentId, threadId: ThreadId): string =>
  scopedThreadKey(scopeThreadRef(environmentId, threadId));

function delegatedParentKey(thread: UnifiedBotOwnedThread): string | null {
  if (
    thread.lineage.relationshipToParent === "subagent" &&
    thread.lineage.parentThreadId !== null
  ) {
    return threadKeyOf(thread.environmentId, thread.lineage.parentThreadId);
  }
  const from = thread.delegatedFrom;
  return from == null ? null : threadKeyOf(from.environmentId, from.threadId);
}

/**
 * Resolves which bot owns each thread across main chats and arbitrarily deep delegation chains
 * (up to 32 hops, including linked environments). Threads owned by no bot are omitted.
 */
export function botThreadOwners<B extends UnifiedBotOwner, T extends UnifiedBotOwnedThread>(
  bots: readonly B[],
  threads: readonly T[],
): ReadonlyMap<string, B> {
  const owners = new Map<string, B | null>();
  for (const bot of bots) {
    if (bot.mainThreadId !== null) {
      owners.set(threadKeyOf(bot.environmentId, bot.mainThreadId), bot);
    }
  }
  const byKey = new Map(
    threads.map((thread) => [threadKeyOf(thread.environmentId, thread.id), thread]),
  );
  const resolve = (key: string, depth: number): B | null => {
    const known = owners.get(key);
    if (known !== undefined) return known;
    const thread = byKey.get(key);
    const parent =
      thread === undefined || depth >= MAX_DELEGATION_DEPTH ? null : delegatedParentKey(thread);
    const owner = parent === null ? null : resolve(parent, depth + 1);
    owners.set(key, owner);
    return owner;
  };
  const result = new Map<string, B>();
  for (const key of byKey.keys()) {
    const owner = resolve(key, 0);
    if (owner !== null) result.set(key, owner);
  }
  return result;
}

export function threadOwnerKey(
  thread: Pick<UnifiedBotOwnedThread, "environmentId" | "id">,
): string {
  return threadKeyOf(thread.environmentId, thread.id);
}

export function threadsOwnedByBot<T extends UnifiedBotOwnedThread>(
  bot: UnifiedBotOwner,
  threads: readonly T[],
): T[] {
  const owners = botThreadOwners([bot], threads);
  return threads.filter((thread) => owners.has(threadOwnerKey(thread)));
}

export function presenceStateToLegacyActivity(state: AgyBotPresenceState): BotActivityStatus {
  switch (state) {
    case "waiting_approval":
      return "needs_approval";
    case "blocked":
      return "error";
    case "working":
    case "thinking":
    case "running_routine":
      return "working";
    case "idle":
      return "idle";
  }
}

function isActivePresenceState(state: AgyBotPresenceState): boolean {
  return state === "working" || state === "thinking" || state === "running_routine";
}

function countActiveFallbackThreads(threads: readonly UnifiedBotFallbackThread[]): number {
  let active = 0;
  for (const thread of threads) {
    if (thread.archivedAt !== null) continue;
    const status = resolveThreadListRowStatus({ ...thread, pendingGuestMessageCount: 0 });
    if (
      status === "approval" ||
      status === "input" ||
      status === "preparing" ||
      status === "working" ||
      status === "swarming" ||
      (status === "waiting" && thread.runtime?.status === "running")
    ) {
      active += 1;
    }
  }
  return active;
}

function latestTimestampOf(
  candidates: ReadonlyArray<string | null | undefined>,
  fallback: IsoDateTime,
): IsoDateTime {
  let bestIso: IsoDateTime | null = null;
  let bestMs = Number.NEGATIVE_INFINITY;
  for (const candidate of candidates) {
    if (!candidate) continue;
    const parsed = Date.parse(candidate);
    if (Number.isFinite(parsed) && parsed > bestMs) {
      bestMs = parsed;
      bestIso = candidate;
    }
  }
  return bestIso ?? fallback;
}

/**
 * Resolves unified 6-state bot presence. Prefers server-authoritative `AgyBotPresenceEntry`
 * when available, and gracefully falls back to local thread shells for older remote servers
 * without `agyBotsSwarmV2`.
 */
export function resolveUnifiedBotPresence(input: UnifiedBotPresenceInput): UnifiedBotPresence {
  const { botId, serverPresence, threads = [], fallbackUpdatedAt = EPOCH_ISO } = input;

  if (serverPresence != null) {
    const activeFromThreads = countActiveFallbackThreads(threads);
    const inferredActive = Math.max(
      activeFromThreads,
      serverPresence.activeThreadId !== null ? 1 : 0,
      serverPresence.activeSwarmIds.length,
    );
    const activeThreadsCount = isActivePresenceState(serverPresence.state)
      ? Math.max(1, inferredActive)
      : inferredActive;
    return {
      ...serverPresence,
      source: "server",
      legacyActivity: presenceStateToLegacyActivity(serverPresence.state),
      pendingApprovalsCount:
        serverPresence.state === "waiting_approval"
          ? Math.max(1, serverPresence.pendingNeedsYouCount)
          : 0,
      pendingQuestionsCount: 0,
      activeThreadsCount,
    };
  }

  let approvals = 0;
  let questions = 0;
  let working = false;
  let thinking = false;
  let blocked = false;
  let activeThreadsCount = 0;
  let blockedReason: string | null = null;
  let activeThread: UnifiedBotFallbackThread | null = null;
  let activeThreadPriority = Number.POSITIVE_INFINITY;
  const timestamps: Array<string | null | undefined> = [];

  const considerThread = (thread: UnifiedBotFallbackThread, priority: number) => {
    if (priority < activeThreadPriority) {
      activeThreadPriority = priority;
      activeThread = thread;
    }
  };

  for (const thread of threads) {
    if (thread.archivedAt !== null) continue;
    timestamps.push(thread.runtime?.updatedAt, thread.updatedAt);
    const status = resolveThreadListRowStatus({ ...thread, pendingGuestMessageCount: 0 });
    if (status === "approval") {
      approvals += 1;
      activeThreadsCount += 1;
      considerThread(thread, 1);
    } else if (status === "input") {
      questions += 1;
      activeThreadsCount += 1;
      considerThread(thread, 2);
    } else if (
      status === "preparing" ||
      (status === "working" &&
        (thread.runtime?.status === "queued" || thread.runtime?.status === "starting"))
    ) {
      thinking = true;
      activeThreadsCount += 1;
      considerThread(thread, 4);
    } else if (
      status === "working" ||
      status === "swarming" ||
      (status === "waiting" && thread.runtime?.status === "running")
    ) {
      working = true;
      activeThreadsCount += 1;
      considerThread(thread, 3);
    } else if (status === "failed" || status === "limited") {
      blocked = true;
      if (blockedReason === null) {
        blockedReason =
          thread.runtime?.lastError ?? (status === "limited" ? "Usage limit reached" : null);
      }
      considerThread(thread, 5);
    }
  }

  const state: AgyBotPresenceState =
    approvals > 0 || questions > 0
      ? "waiting_approval"
      : working
        ? "working"
        : thinking
          ? "thinking"
          : blocked
            ? "blocked"
            : "idle";

  const legacyActivity: BotActivityStatus =
    approvals > 0
      ? "needs_approval"
      : questions > 0
        ? "needs_input"
        : working || thinking
          ? "working"
          : blocked
            ? "error"
            : "idle";

  const selectedThread = activeThread as UnifiedBotFallbackThread | null;

  return {
    botId,
    state,
    currentTaskTitle: selectedThread?.title ?? null,
    currentToolLabel: null,
    progressPercent: null,
    activeRoutineId: null,
    activeRoutineName: null,
    activeSwarmIds: [],
    activeThreadId: selectedThread?.id ?? null,
    paused: false,
    pendingNeedsYouCount: approvals + questions,
    budgetStatus: "ok",
    activeModelLabel: null,
    failoverActive: false,
    blockedReason: state === "blocked" ? blockedReason : null,
    lastActivityAt: latestTimestampOf(timestamps, fallbackUpdatedAt),
    source: "fallback",
    legacyActivity,
    pendingApprovalsCount: approvals,
    pendingQuestionsCount: questions,
    activeThreadsCount,
  };
}

/**
 * Resolves unified presence across a whole bot list in a single ownership pass.
 * When `serverPresenceByBotId` has an entry for a bot, it takes precedence over thread fallback.
 */
export function withUnifiedBotPresence<
  B extends UnifiedBotOwner & { readonly updatedAt?: IsoDateTime | undefined },
  T extends UnifiedBotFallbackThread,
>(
  bots: readonly B[],
  options: {
    readonly serverPresenceByBotId?: ReadonlyMap<BotId, AgyBotPresenceEntry> | undefined;
    readonly threads?: readonly T[] | undefined;
    readonly precomputedOwners?: ReadonlyMap<string, B> | undefined;
  },
): Array<B & { readonly presence: UnifiedBotPresence }> {
  const threads = options.threads ?? [];
  const owners = options.precomputedOwners ?? botThreadOwners(bots, threads);
  const threadsByBot = new Map<B, T[]>();
  for (const thread of threads) {
    const owner = owners.get(threadOwnerKey(thread));
    if (owner === undefined) continue;
    const list = threadsByBot.get(owner);
    if (list === undefined) threadsByBot.set(owner, [thread]);
    else list.push(thread);
  }
  return bots.map((bot) => ({
    ...bot,
    presence: resolveUnifiedBotPresence({
      botId: bot.id,
      serverPresence: options.serverPresenceByBotId?.get(bot.id),
      threads: threadsByBot.get(bot),
      fallbackUpdatedAt: bot.updatedAt,
    }),
  }));
}

export type SortableHiveBotPresence = Pick<
  AgyBotPresenceEntry,
  "state" | "pendingNeedsYouCount" | "lastActivityAt"
>;

export type SortableHiveBot = {
  readonly id?: string | undefined;
  readonly botId?: string | undefined;
  readonly name: string;
  readonly updatedAt?: string | null | undefined;
  readonly archivedAt?: string | null | undefined;
  readonly unreadCount?: number | undefined;
} & ({ readonly presence: SortableHiveBotPresence } | SortableHiveBotPresence);

function presenceOf(bot: SortableHiveBot): SortableHiveBotPresence {
  return "presence" in bot ? bot.presence : bot;
}

function presenceSortRank(bot: SortableHiveBot): number {
  const presence = presenceOf(bot);
  if (presence.state === "waiting_approval" || presence.pendingNeedsYouCount > 0) return 0;
  if (presence.state === "blocked") return 1;
  if (isActivePresenceState(presence.state)) return 2;
  if ((bot.unreadCount ?? 0) > 0) return 3;
  return 4;
}

function recencyMsOf(bot: SortableHiveBot): number {
  const presence = presenceOf(bot);
  const primary = Date.parse(presence.lastActivityAt);
  if (Number.isFinite(primary)) return primary;
  if (bot.updatedAt) {
    const fallback = Date.parse(bot.updatedAt);
    if (Number.isFinite(fallback)) return fallback;
  }
  return Number.NEGATIVE_INFINITY;
}

function compareNamesAndIds(left: SortableHiveBot, right: SortableHiveBot): number {
  const insensitive = left.name.localeCompare(right.name, "en", { sensitivity: "base" });
  if (insensitive !== 0) return insensitive;
  const exact = left.name.localeCompare(right.name, "en");
  if (exact !== 0) return exact;
  const leftId = left.id ?? left.botId ?? "";
  const rightId = right.id ?? right.botId ?? "";
  return leftId.localeCompare(rightId, "en");
}

/**
 * Sorts hive bots deterministically with attention-first priority:
 * `waiting_approval` > `blocked` > active (`working` / `thinking` / `running_routine`) > `idle`,
 * then pending count, recency, and name. Archived bots always sort last.
 */
export function sortHiveBots<B extends SortableHiveBot>(bots: readonly B[]): B[] {
  return [...bots].sort((left, right) => {
    const leftArchived = left.archivedAt != null;
    const rightArchived = right.archivedAt != null;
    if (leftArchived !== rightArchived) return Number(leftArchived) - Number(rightArchived);
    if (leftArchived && rightArchived) {
      const archivedDiff = Date.parse(right.archivedAt!) - Date.parse(left.archivedAt!);
      if (Number.isFinite(archivedDiff) && archivedDiff !== 0) return archivedDiff;
      return compareNamesAndIds(left, right);
    }

    const rankDiff = presenceSortRank(left) - presenceSortRank(right);
    if (rankDiff !== 0) return rankDiff;

    const pendingDiff =
      presenceOf(right).pendingNeedsYouCount - presenceOf(left).pendingNeedsYouCount;
    if (pendingDiff !== 0) return pendingDiff;

    const recencyDiff = recencyMsOf(right) - recencyMsOf(left);
    if (Number.isFinite(recencyDiff) && recencyDiff !== 0) return recencyDiff;

    return compareNamesAndIds(left, right);
  });
}

export type PresenceCountSubject =
  | Pick<AgyBotPresenceEntry, "state" | "paused" | "pendingNeedsYouCount">
  | {
      readonly archivedAt?: string | null | undefined;
      readonly presence: Pick<AgyBotPresenceEntry, "state" | "paused" | "pendingNeedsYouCount">;
    };

export interface AgyBotPresenceCounts {
  readonly total: number;
  readonly active: number;
  readonly attention: number;
  readonly paused: number;
  readonly pendingNeedsYouTotal: number;
  readonly byState: Readonly<Record<AgyBotPresenceState, number>>;
}

export function summarizePresenceCounts(
  entries: readonly PresenceCountSubject[],
): AgyBotPresenceCounts {
  const byState: Record<AgyBotPresenceState, number> = {
    working: 0,
    thinking: 0,
    running_routine: 0,
    waiting_approval: 0,
    blocked: 0,
    idle: 0,
  };
  let total = 0;
  let active = 0;
  let attention = 0;
  let paused = 0;
  let pendingNeedsYouTotal = 0;

  for (const item of entries) {
    if ("archivedAt" in item && item.archivedAt != null) continue;
    const entry = "presence" in item ? item.presence : item;
    if (!AGY_BOT_PRESENCE_STATES.includes(entry.state)) continue;
    total += 1;
    byState[entry.state] += 1;
    if (isActivePresenceState(entry.state)) active += 1;
    if (entry.paused) paused += 1;
    const pending = Math.max(0, entry.pendingNeedsYouCount);
    pendingNeedsYouTotal += pending;
    if (entry.state === "waiting_approval" || entry.state === "blocked" || pending > 0) {
      attention += 1;
    }
  }

  return {
    total,
    active,
    attention,
    paused,
    pendingNeedsYouTotal,
    byState,
  };
}

export type AgyBudgetDimension =
  | "dailySpendUsd"
  | "dailyTokens"
  | "runTokens"
  | "runTurns"
  | "runDurationSec";

export interface AgyBudgetDimensionUtilization {
  readonly used: number;
  readonly limit: number | null;
  readonly percent: number | null;
  readonly clampedPercent: number | null;
  readonly status: AgyBotBudgetStatus;
}

export interface AgyBudgetUtilizationSummary {
  readonly status: AgyBotBudgetStatus;
  readonly hasConfiguredLimit: boolean;
  readonly maxPercent: number | null;
  readonly clampedMaxPercent: number | null;
  readonly limitingDimension: AgyBudgetDimension | null;
  readonly dimensions: Readonly<Record<AgyBudgetDimension, AgyBudgetDimensionUtilization>>;
}

export type AgyBudgetUsageMetrics = Pick<
  AgyBotBudgetUsageSnapshot,
  | "dailyTokensUsed"
  | "dailySpendUsd"
  | "activeRunTokensUsed"
  | "activeRunTurnsUsed"
  | "activeRunDurationSec"
>;

function sanitizeNonNegative(value: number): number {
  return Number.isFinite(value) && value > 0 ? value : 0;
}

function evaluateBudgetDimension(
  rawUsed: number,
  limit: number | null,
  warningThresholdPct: number,
): AgyBudgetDimensionUtilization {
  const used = sanitizeNonNegative(rawUsed);
  if (limit === null || !Number.isFinite(limit) || limit <= 0) {
    return {
      used,
      limit: null,
      percent: null,
      clampedPercent: null,
      status: "ok",
    };
  }
  const rawPercent = (used / limit) * 100;
  const percent = Math.round(rawPercent * 100) / 100;
  const clampedPercent = Math.min(100, Math.max(0, percent));
  const status: AgyBotBudgetStatus =
    rawPercent + FLOAT_PERCENT_EPSILON >= 100
      ? "exceeded"
      : rawPercent + FLOAT_PERCENT_EPSILON >= warningThresholdPct
        ? "warning"
        : "ok";
  return {
    used,
    limit,
    percent,
    clampedPercent,
    status,
  };
}

const BUDGET_DIMENSION_ORDER: ReadonlyArray<AgyBudgetDimension> = [
  "dailySpendUsd",
  "dailyTokens",
  "runTokens",
  "runTurns",
  "runDurationSec",
];

/**
 * Evaluates all operational budget dimensions against current daily & active-run usage.
 * Pure, NaN-safe, and tolerant of floating-point boundary ratios (e.g. `$0.24 / $0.30` = 80%).
 */
export function computeBudgetUtilization(
  budget: AgyOperationalBudget,
  usage: AgyBudgetUsageMetrics,
): AgyBudgetUtilizationSummary {
  const threshold = Number.isFinite(budget.warningThresholdPct) ? budget.warningThresholdPct : 80;
  const dimensions: Record<AgyBudgetDimension, AgyBudgetDimensionUtilization> = {
    dailySpendUsd: evaluateBudgetDimension(usage.dailySpendUsd, budget.maxDailySpendUsd, threshold),
    dailyTokens: evaluateBudgetDimension(usage.dailyTokensUsed, budget.maxDailyTokens, threshold),
    runTokens: evaluateBudgetDimension(
      usage.activeRunTokensUsed,
      budget.maxTokensPerRun,
      threshold,
    ),
    runTurns: evaluateBudgetDimension(usage.activeRunTurnsUsed, budget.maxTurnsPerRun, threshold),
    runDurationSec: evaluateBudgetDimension(
      usage.activeRunDurationSec,
      budget.maxDurationSec,
      threshold,
    ),
  };

  let hasConfiguredLimit = false;
  let maxPercent: number | null = null;
  let limitingDimension: AgyBudgetDimension | null = null;
  let status: AgyBotBudgetStatus = "ok";

  for (const key of BUDGET_DIMENSION_ORDER) {
    const dim = dimensions[key];
    if (dim.percent === null) continue;
    hasConfiguredLimit = true;
    if (maxPercent === null || dim.percent > maxPercent) {
      maxPercent = dim.percent;
      limitingDimension = key;
    }
    if (dim.status === "exceeded") {
      status = "exceeded";
    } else if (dim.status === "warning" && status !== "exceeded") {
      status = "warning";
    }
  }

  return {
    status,
    hasConfiguredLimit,
    maxPercent,
    clampedMaxPercent: maxPercent === null ? null : Math.min(100, Math.max(0, maxPercent)),
    limitingDimension,
    dimensions,
  };
}

export type ScopedNeedsYouItem<T extends AgyNeedsYouItem = AgyNeedsYouItem> = T & {
  readonly environmentId: EnvironmentId;
};

export type WrappedNeedsYouItem<T extends AgyNeedsYouItem = AgyNeedsYouItem> = {
  readonly environmentId: EnvironmentId;
  readonly item: T;
};

export type NeedsYouSelectorSubject = AgyNeedsYouItem | ScopedNeedsYouItem | WrappedNeedsYouItem;

export type AgyNeedsYouStatusBucket = "open" | "snoozed" | "history";
export type AgyNeedsYouStatusFilter = AgyNeedsYouStatusBucket | "all";

export interface NeedsYouFilterOptions {
  readonly bucket?: AgyNeedsYouStatusFilter | undefined;
  readonly statuses?: readonly AgyNeedsYouStatus[] | undefined;
  readonly kind?: AgyNeedsYouKind | undefined;
  readonly kinds?: readonly AgyNeedsYouKind[] | undefined;
  readonly source?: AgyNeedsYouSource | undefined;
  readonly sources?: readonly AgyNeedsYouSource[] | undefined;
  readonly priority?: AgyNeedsYouPriority | undefined;
  readonly priorities?: readonly AgyNeedsYouPriority[] | undefined;
  readonly botId?: BotId | null | undefined;
  readonly swarmId?: string | null | undefined;
  readonly environmentId?: EnvironmentId | null | undefined;
  readonly query?: string | undefined;
}

export interface AgyNeedsYouCounts {
  readonly open: number;
  readonly critical: number;
  readonly high: number;
  readonly snoozed: number;
  readonly history: number;
  readonly approvals: number;
  readonly questions: number;
  readonly authHandoffs: number;
  readonly failures: number;
  readonly deliverables: number;
  readonly byBot: Readonly<Record<string, number>>;
  readonly bySwarm: Readonly<Record<string, number>>;
}

export interface AgyNeedsYouGroupedResult<T extends NeedsYouSelectorSubject> {
  readonly sorted: readonly T[];
  readonly byStatus: Readonly<Record<AgyNeedsYouStatusBucket, readonly T[]>>;
  readonly byKind: Readonly<Record<AgyNeedsYouKind, readonly T[]>>;
  readonly openByKind: Readonly<Record<AgyNeedsYouKind, readonly T[]>>;
  readonly counts: AgyNeedsYouCounts;
}

export type PendingThreadNotificationKey =
  | string
  | {
      readonly environmentId?: EnvironmentId | null | undefined;
      readonly threadId: ThreadId;
    };

export interface AgyNeedsYouNotificationDedupeResult<
  T extends NeedsYouSelectorSubject = NeedsYouSelectorSubject,
> {
  readonly itemKeys: readonly string[];
  readonly combinedKeys: readonly string[];
  readonly distinctItems: readonly T[];
  readonly badgeCount: number;
}

function unwrapNeedsYouItem(subject: NeedsYouSelectorSubject): AgyNeedsYouItem {
  return "item" in subject ? subject.item : subject;
}

function needsYouEnvironmentIdOf(subject: NeedsYouSelectorSubject): EnvironmentId | null {
  return "environmentId" in subject ? (subject.environmentId ?? null) : null;
}

function needsYouPriorityRank(priority: AgyNeedsYouPriority): number {
  switch (priority) {
    case "critical":
      return 0;
    case "high":
      return 1;
    case "normal":
      return 2;
    default:
      return 3;
  }
}

function needsYouStatusBucket(status: AgyNeedsYouStatus): AgyNeedsYouStatusBucket {
  if (status === "open") return "open";
  if (status === "snoozed") return "snoozed";
  return "history";
}

function createdAtMsOf(item: AgyNeedsYouItem): number {
  const parsed = Date.parse(item.createdAt);
  return Number.isFinite(parsed) ? parsed : Number.NEGATIVE_INFINITY;
}

/**
 * Sorts Needs You items deterministically: `critical > high > normal`, then newest
 * `createdAt` descending, tie-breaking by `id` (and `environmentId` for multi-env items).
 */
export function sortNeedsYouItems<T extends NeedsYouSelectorSubject>(items: readonly T[]): T[] {
  return [...items].sort((left, right) => {
    const leftItem = unwrapNeedsYouItem(left);
    const rightItem = unwrapNeedsYouItem(right);

    const priorityDiff =
      needsYouPriorityRank(leftItem.priority) - needsYouPriorityRank(rightItem.priority);
    if (priorityDiff !== 0) return priorityDiff;

    const leftMs = createdAtMsOf(leftItem);
    const rightMs = createdAtMsOf(rightItem);
    if (leftMs !== rightMs) return rightMs - leftMs;

    const idDiff = leftItem.id.localeCompare(rightItem.id, "en");
    if (idDiff !== 0) return idDiff;

    const leftEnv = needsYouEnvironmentIdOf(left) ?? "";
    const rightEnv = needsYouEnvironmentIdOf(right) ?? "";
    return leftEnv.localeCompare(rightEnv, "en");
  });
}

export function filterNeedsYouItems<T extends NeedsYouSelectorSubject>(
  items: readonly T[],
  filter?: NeedsYouFilterOptions,
): T[] {
  if (!filter) return [...items];

  const normalizedQuery = filter.query?.trim().toLowerCase() ?? "";
  const statusSet = filter.statuses ? new Set(filter.statuses) : null;
  const kindSet = filter.kinds
    ? new Set(filter.kinds)
    : filter.kind
      ? new Set([filter.kind])
      : null;
  const sourceSet = filter.sources
    ? new Set(filter.sources)
    : filter.source
      ? new Set([filter.source])
      : null;
  const prioritySet = filter.priorities
    ? new Set(filter.priorities)
    : filter.priority
      ? new Set([filter.priority])
      : null;

  return items.filter((subject) => {
    const item = unwrapNeedsYouItem(subject);

    if (
      filter.bucket &&
      filter.bucket !== "all" &&
      needsYouStatusBucket(item.status) !== filter.bucket
    ) {
      return false;
    }
    if (statusSet && !statusSet.has(item.status)) return false;
    if (kindSet && !kindSet.has(item.kind)) return false;
    if (sourceSet && !sourceSet.has(item.source)) return false;
    if (prioritySet && !prioritySet.has(item.priority)) return false;
    if (filter.botId !== undefined && filter.botId !== null && item.botId !== filter.botId) {
      return false;
    }
    if (
      filter.swarmId !== undefined &&
      filter.swarmId !== null &&
      item.swarmId !== filter.swarmId
    ) {
      return false;
    }
    if (filter.environmentId !== undefined && filter.environmentId !== null) {
      if (needsYouEnvironmentIdOf(subject) !== filter.environmentId) return false;
    }

    if (normalizedQuery.length > 0) {
      const haystack = [
        item.title,
        item.summary,
        item.detail ?? "",
        item.memberName ?? "",
        item.kind,
        item.source,
      ]
        .join(" ")
        .toLowerCase();
      if (!haystack.includes(normalizedQuery)) return false;
    }

    return true;
  });
}

/**
 * Counts open actionable items (total, priority, kind, per-bot, per-swarm) alongside
 * reversible snoozed and history counts so badges never inflate with resolved/snoozed items.
 */
export function summarizeNeedsYouCounts(
  items: readonly NeedsYouSelectorSubject[],
): AgyNeedsYouCounts {
  let open = 0;
  let critical = 0;
  let high = 0;
  let snoozed = 0;
  let history = 0;
  let approvals = 0;
  let questions = 0;
  let authHandoffs = 0;
  let failures = 0;
  let deliverables = 0;
  const byBot: Record<string, number> = {};
  const bySwarm: Record<string, number> = {};

  for (const subject of items) {
    const item = unwrapNeedsYouItem(subject);
    if (item.status === "snoozed") {
      snoozed += 1;
      continue;
    }
    if (item.status !== "open") {
      history += 1;
      continue;
    }

    open += 1;
    if (item.priority === "critical") critical += 1;
    else if (item.priority === "high") high += 1;

    switch (item.kind) {
      case "approval":
        approvals += 1;
        break;
      case "question":
        questions += 1;
        break;
      case "auth_handoff":
        authHandoffs += 1;
        break;
      case "failure_alert":
        failures += 1;
        break;
      case "deliverable_review":
        deliverables += 1;
        break;
    }

    if (item.botId !== null) {
      byBot[item.botId] = (byBot[item.botId] ?? 0) + 1;
    }
    if (item.swarmId !== null && item.swarmId.length > 0) {
      bySwarm[item.swarmId] = (bySwarm[item.swarmId] ?? 0) + 1;
    }
  }

  return {
    open,
    critical,
    high,
    snoozed,
    history,
    approvals,
    questions,
    authHandoffs,
    failures,
    deliverables,
    byBot,
    bySwarm,
  };
}

function emptyKindBuckets<T>(): Record<AgyNeedsYouKind, T[]> {
  return {
    approval: [],
    question: [],
    auth_handoff: [],
    failure_alert: [],
    deliverable_review: [],
  };
}

/**
 * Pure cross-surface Needs You inbox selector supporting single-env and multi-env items.
 * Produces deterministically sorted slices grouped by status bucket (`open`, `snoozed`, `history`)
 * and kind (`approval`, `question`, `auth_handoff`, `failure_alert`, `deliverable_review`).
 */
export function groupNeedsYouItems<T extends NeedsYouSelectorSubject>(
  items: readonly T[],
  filter?: NeedsYouFilterOptions,
): AgyNeedsYouGroupedResult<T> {
  const sorted = sortNeedsYouItems(filter ? filterNeedsYouItems(items, filter) : items);
  const byStatus: Record<AgyNeedsYouStatusBucket, T[]> = {
    open: [],
    snoozed: [],
    history: [],
  };
  const byKind = emptyKindBuckets<T>();
  const openByKind = emptyKindBuckets<T>();

  for (const subject of sorted) {
    const item = unwrapNeedsYouItem(subject);
    const bucket = needsYouStatusBucket(item.status);
    byStatus[bucket].push(subject);
    if (AGY_NEEDS_YOU_KINDS.includes(item.kind)) {
      byKind[item.kind].push(subject);
      if (bucket === "open") {
        openByKind[item.kind].push(subject);
      }
    }
  }

  return {
    sorted,
    byStatus,
    byKind,
    openByKind,
    counts: summarizeNeedsYouCounts(sorted),
  };
}

/** Canonical badge deduplication key shared by thread notifications and Needs You items. */
export function threadNotificationBadgeKey(
  environmentId: string | null | undefined,
  threadId: string,
): string {
  const trimmedEnv = environmentId?.trim() ?? "";
  const envPrefix = trimmedEnv.length > 0 ? `${trimmedEnv}:` : "";
  return `thread:${envPrefix}${threadId}`;
}

function normalizePendingThreadKey(entry: PendingThreadNotificationKey): string | null {
  if (typeof entry === "string") {
    const trimmed = entry.trim();
    if (trimmed.length === 0) return null;
    return trimmed.startsWith("thread:") ? trimmed : `thread:${trimmed}`;
  }
  return threadNotificationBadgeKey(entry.environmentId, entry.threadId);
}

/**
 * Deduplicates notification keys across open Needs You items and existing pending thread
 * notifications so the Desktop badge aggregator never double-counts approvals/questions.
 */
export function dedupeNeedsYouNotificationKeys<T extends NeedsYouSelectorSubject>(
  items: readonly T[],
  pendingThreadKeys: readonly PendingThreadNotificationKey[] = [],
): AgyNeedsYouNotificationDedupeResult<T> {
  const combinedKeySet = new Set<string>();
  for (const entry of pendingThreadKeys) {
    const normalized = normalizePendingThreadKey(entry);
    if (normalized === null) continue;
    combinedKeySet.add(normalized);
  }

  const itemKeySet = new Set<string>();
  const distinctItems: T[] = [];

  for (const subject of sortNeedsYouItems(items)) {
    const item = unwrapNeedsYouItem(subject);
    if (item.status !== "open") continue;

    const envId = needsYouEnvironmentIdOf(subject);
    const envPrefix = envId ? `${envId}:` : "";
    const threadKey =
      item.threadId !== null ? threadNotificationBadgeKey(envId, item.threadId) : null;

    let canonicalKey: string;
    if ((item.kind === "approval" || item.kind === "question") && threadKey !== null) {
      canonicalKey = threadKey;
    } else if (item.kind === "auth_handoff" && item.authHandoff !== null) {
      canonicalKey = `handoff:${envPrefix}${item.authHandoff.handoffId}`;
    } else if (item.requestId !== null && item.requestId.trim().length > 0) {
      canonicalKey = `request:${envPrefix}${item.requestId.trim()}`;
    } else {
      canonicalKey = `item:${envPrefix}${item.id}`;
    }

    itemKeySet.add(canonicalKey);
    if (!combinedKeySet.has(canonicalKey)) {
      combinedKeySet.add(canonicalKey);
      distinctItems.push(subject);
    }
  }

  return {
    itemKeys: [...itemKeySet],
    combinedKeys: [...combinedKeySet],
    distinctItems,
    badgeCount: combinedKeySet.size,
  };
}
