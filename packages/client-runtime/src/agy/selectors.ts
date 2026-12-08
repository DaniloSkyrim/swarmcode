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
  type AgySwarmKind,
  type AgySwarmMember,
  type AgySwarmSnapshot,
  type AgySwarmStrategyMode,
  type AgySwarmTaskGraph,
  type AgySwarmTaskNode,
  type BotId,
  type BotSummary,
  type EnvironmentId,
  type IsoDateTime,
  type ThreadId,
} from "@t3tools/contracts";
import type { BotActivityStatus } from "@t3tools/shared/beePersonality";
import { msg } from "gt-i18n";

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

export interface AgySwarmStrategyRoleTemplate {
  readonly name: string;
  readonly roleSummary: string;
  readonly workspace: "inherit" | "worktree";
  readonly readOnly?: boolean;
  readonly stage?: string;
}

export interface AgySwarmStrategyPreset {
  readonly mode: AgySwarmStrategyMode;
  readonly label: string;
  readonly shortDescription: string;
  readonly recommendedKind: AgySwarmKind;
  readonly defaultStages: ReadonlyArray<string>;
  readonly roleTemplates: ReadonlyArray<AgySwarmStrategyRoleTemplate>;
  readonly providerDiversityHint: string;
}

export const SWARM_STRATEGY_PRESETS: ReadonlyArray<AgySwarmStrategyPreset> = [
  {
    mode: "coordinator_specialists",
    label: msg("Coordinator + Specialists"),
    shortDescription: msg(
      "Coordinator decomposes work across domain specialists with disjoint file ownership.",
    ),
    recommendedKind: "swarm",
    defaultStages: ["scope", "implement", "verify", "land"],
    roleTemplates: [
      {
        name: "architect",
        roleSummary: msg("Maps interfaces, contracts, and file boundaries"),
        workspace: "inherit",
        readOnly: true,
        stage: "scope",
      },
      {
        name: "backend",
        roleSummary: msg("Implements server services, persistence, and wire contracts"),
        workspace: "worktree",
        stage: "implement",
      },
      {
        name: "frontend",
        roleSummary: msg("Implements multi-surface UI flows and client state"),
        workspace: "worktree",
        stage: "implement",
      },
      {
        name: "verifier",
        roleSummary: msg("Runs targeted verification checks and audits for regressions"),
        workspace: "inherit",
        readOnly: true,
        stage: "verify",
      },
    ],
    providerDiversityHint: msg(
      "Pair a high-reasoning coordinator with specialist workers on fast coding models and an independent verifier.",
    ),
  },
  {
    mode: "fanout_fanin",
    label: msg("Fan-out / Fan-in"),
    shortDescription: msg(
      "Parallel workers execute independent slices concurrently, then a synthesizer consolidates results.",
    ),
    recommendedKind: "swarm",
    defaultStages: ["shard", "parallel_execute", "synthesize"],
    roleTemplates: [
      {
        name: "worker-1",
        roleSummary: msg("Processes shard 1 in an isolated worktree"),
        workspace: "worktree",
        stage: "parallel_execute",
      },
      {
        name: "worker-2",
        roleSummary: msg("Processes shard 2 in an isolated worktree"),
        workspace: "worktree",
        stage: "parallel_execute",
      },
      {
        name: "worker-3",
        roleSummary: msg("Processes shard 3 in an isolated worktree"),
        workspace: "worktree",
        stage: "parallel_execute",
      },
      {
        name: "synthesizer",
        roleSummary: msg("Aggregates shard outputs, resolves overlaps, and lands cleanly"),
        workspace: "inherit",
        stage: "synthesize",
      },
    ],
    providerDiversityHint: msg(
      "Spread parallel shards across available provider accounts to maximize throughput and avoid quota bottlenecks.",
    ),
  },
  {
    mode: "staged_pipeline",
    label: msg("Staged Pipeline"),
    shortDescription: msg(
      "Sequential dependency waves (explore -> design -> build -> verify) with explicit handoff gates.",
    ),
    recommendedKind: "teamwork",
    defaultStages: ["explore", "design", "build", "verify"],
    roleTemplates: [
      {
        name: "explorer",
        roleSummary: msg("Audits existing architecture, invariants, and constraints"),
        workspace: "inherit",
        readOnly: true,
        stage: "explore",
      },
      {
        name: "designer",
        roleSummary: msg("Defines schemas, interfaces, and acceptance criteria"),
        workspace: "inherit",
        readOnly: true,
        stage: "design",
      },
      {
        name: "builder",
        roleSummary: msg("Implements each wave cleanly in an isolated worktree"),
        workspace: "worktree",
        stage: "build",
      },
      {
        name: "qa",
        roleSummary: msg("Validates tests, edge cases, and release readiness"),
        workspace: "inherit",
        readOnly: true,
        stage: "verify",
      },
    ],
    providerDiversityHint: msg(
      "Use high-reasoning models for explore, design, and verify gates with fast coding models for build waves.",
    ),
  },
  {
    mode: "adversarial",
    label: msg("Adversarial"),
    shortDescription: msg(
      "Solver builds and iterates against independent critic, challenger, and auditor review passes.",
    ),
    recommendedKind: "boost",
    defaultStages: ["solve", "challenge", "harden", "audit"],
    roleTemplates: [
      {
        name: "solver",
        roleSummary: msg("Builds the primary solution and fixes verified findings"),
        workspace: "worktree",
        stage: "solve",
      },
      {
        name: "critic",
        roleSummary: msg("Reviews correctness, edge cases, and architectural flaws"),
        workspace: "inherit",
        readOnly: true,
        stage: "challenge",
      },
      {
        name: "challenger",
        roleSummary: msg("Stress-tests adversarial inputs, failure modes, and regressions"),
        workspace: "inherit",
        readOnly: true,
        stage: "challenge",
      },
      {
        name: "auditor",
        roleSummary: msg("Verifies evidence, fixes, and final release sign-off"),
        workspace: "inherit",
        readOnly: true,
        stage: "audit",
      },
    ],
    providerDiversityHint: msg(
      "Use distinct model families or provider accounts for solver versus critic, challenger, and auditor to avoid shared blind spots.",
    ),
  },
];

const SWARM_STRATEGY_PRESET_BY_MODE: Readonly<
  Record<AgySwarmStrategyMode, AgySwarmStrategyPreset>
> = {
  coordinator_specialists: SWARM_STRATEGY_PRESETS[0]!,
  fanout_fanin: SWARM_STRATEGY_PRESETS[1]!,
  staged_pipeline: SWARM_STRATEGY_PRESETS[2]!,
  adversarial: SWARM_STRATEGY_PRESETS[3]!,
};

export const AGY_SWARM_BUDGET_PRESETS: Readonly<
  Record<"light" | "standard" | "deep", AgyOperationalBudget>
> = {
  light: {
    maxTokensPerRun: 200_000,
    maxTurnsPerRun: 20,
    maxDurationSec: 900,
    maxDailyTokens: null,
    maxDailySpendUsd: 3,
    warningThresholdPct: 80,
    onExceed: "pause_and_ask",
  },
  standard: {
    maxTokensPerRun: 1_000_000,
    maxTurnsPerRun: 60,
    maxDurationSec: 3_600,
    maxDailyTokens: null,
    maxDailySpendUsd: 12,
    warningThresholdPct: 80,
    onExceed: "pause_and_ask",
  },
  deep: {
    maxTokensPerRun: 3_000_000,
    maxTurnsPerRun: 150,
    maxDurationSec: 10_800,
    maxDailyTokens: null,
    maxDailySpendUsd: 35,
    warningThresholdPct: 85,
    onExceed: "warn",
  },
};

export function getSwarmStrategyPreset(mode: AgySwarmStrategyMode): AgySwarmStrategyPreset {
  return SWARM_STRATEGY_PRESET_BY_MODE[mode];
}

export interface AgySwarmDagLayoutOptions {
  readonly nodeWidth?: number;
  readonly nodeHeight?: number;
  readonly columnGap?: number;
  readonly rowGap?: number;
  readonly paddingX?: number;
  readonly paddingY?: number;
}

export interface AgySwarmDagLayoutNode {
  readonly node: AgySwarmTaskNode;
  readonly id: string;
  readonly rank: number;
  readonly row: number;
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
  readonly isCriticalPath: boolean;
  readonly inCycle: boolean;
  readonly hasConflict: boolean;
  readonly hasWorktreeOverlap: boolean;
}

export interface AgySwarmDagLayoutEdge {
  readonly id: string;
  readonly from: string;
  readonly to: string;
  readonly isCriticalPath: boolean;
  readonly isBlocking: boolean;
  readonly isCycleEdge: boolean;
}

export interface AgySwarmDagLayout {
  readonly nodes: ReadonlyArray<AgySwarmDagLayoutNode>;
  readonly edges: ReadonlyArray<AgySwarmDagLayoutEdge>;
  readonly layers: ReadonlyArray<ReadonlyArray<AgySwarmDagLayoutNode>>;
  readonly width: number;
  readonly height: number;
  readonly hasCycle: boolean;
  readonly cycleNodeIds: ReadonlyArray<string>;
  readonly criticalPathIds: ReadonlyArray<string>;
  readonly conflictNodeIds: ReadonlySet<string>;
  readonly worktreeOverlapNodeIds: ReadonlySet<string>;
}

const DEFAULT_DAG_NODE_WIDTH = 220;
const DEFAULT_DAG_NODE_HEIGHT = 84;
const DEFAULT_DAG_COLUMN_GAP = 64;
const DEFAULT_DAG_ROW_GAP = 24;
const DEFAULT_DAG_PADDING_X = 24;
const DEFAULT_DAG_PADDING_Y = 24;

function compareCodeUnits(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

function insertSortedUnique(list: string[], value: string): void {
  let low = 0;
  let high = list.length;
  while (low < high) {
    const mid = (low + high) >>> 1;
    const cmp = compareCodeUnits(list[mid]!, value);
    if (cmp === 0) return;
    if (cmp < 0) {
      low = mid + 1;
    } else {
      high = mid;
    }
  }
  list.splice(low, 0, value);
}

function findCycleNodeIds(
  nodeIds: readonly string[],
  adjacency: ReadonlyMap<string, readonly string[]>,
): Set<string> {
  const nodeSet = new Set(nodeIds);
  const indexById = new Map<string, number>();
  const lowLinkById = new Map<string, number>();
  const onStack = new Set<string>();
  const tarjanStack: string[] = [];
  const cycleNodes = new Set<string>();
  let nextIndex = 0;

  for (const id of nodeIds) {
    const neighbors = adjacency.get(id) ?? [];
    if (neighbors.includes(id)) {
      cycleNodes.add(id);
    }
  }

  // Iterative Tarjan SCC so arbitrarily deep malformed graphs never overflow the call stack.
  for (const startId of nodeIds) {
    if (indexById.has(startId)) continue;
    const frames: Array<{ id: string; neighbors: readonly string[]; cursor: number }> = [
      {
        id: startId,
        neighbors: (adjacency.get(startId) ?? []).filter((neighbor) => nodeSet.has(neighbor)),
        cursor: 0,
      },
    ];
    indexById.set(startId, nextIndex);
    lowLinkById.set(startId, nextIndex);
    nextIndex += 1;
    tarjanStack.push(startId);
    onStack.add(startId);

    while (frames.length > 0) {
      const top = frames[frames.length - 1]!;
      if (top.cursor < top.neighbors.length) {
        const neighbor = top.neighbors[top.cursor]!;
        top.cursor += 1;
        if (!indexById.has(neighbor)) {
          indexById.set(neighbor, nextIndex);
          lowLinkById.set(neighbor, nextIndex);
          nextIndex += 1;
          tarjanStack.push(neighbor);
          onStack.add(neighbor);
          frames.push({
            id: neighbor,
            neighbors: (adjacency.get(neighbor) ?? []).filter((next) => nodeSet.has(next)),
            cursor: 0,
          });
        } else if (onStack.has(neighbor)) {
          lowLinkById.set(top.id, Math.min(lowLinkById.get(top.id)!, indexById.get(neighbor)!));
        }
      } else {
        frames.pop();
        if (frames.length > 0) {
          const parent = frames[frames.length - 1]!;
          lowLinkById.set(
            parent.id,
            Math.min(lowLinkById.get(parent.id)!, lowLinkById.get(top.id)!),
          );
        }
        if (lowLinkById.get(top.id) === indexById.get(top.id)) {
          const component: string[] = [];
          while (tarjanStack.length > 0) {
            const member = tarjanStack.pop()!;
            onStack.delete(member);
            component.push(member);
            if (member === top.id) break;
          }
          if (component.length > 1) {
            for (const member of component) {
              cycleNodes.add(member);
            }
          }
        }
      }
    }
  }

  return cycleNodes;
}

/**
 * Computes a deterministic left-to-right layered DAG layout (Kahn's topological rank, alphabetical
 * tie-breaking, iterative SCC cycle detection, critical path, blocking-edge flags, and coordinates).
 */
export function computeDagLayout(
  dag: AgySwarmTaskGraph,
  options: AgySwarmDagLayoutOptions = {},
): AgySwarmDagLayout {
  const nodeWidth =
    options.nodeWidth !== undefined && Number.isFinite(options.nodeWidth) && options.nodeWidth > 0
      ? options.nodeWidth
      : DEFAULT_DAG_NODE_WIDTH;
  const nodeHeight =
    options.nodeHeight !== undefined &&
    Number.isFinite(options.nodeHeight) &&
    options.nodeHeight > 0
      ? options.nodeHeight
      : DEFAULT_DAG_NODE_HEIGHT;
  const columnGap =
    options.columnGap !== undefined && Number.isFinite(options.columnGap) && options.columnGap >= 0
      ? options.columnGap
      : DEFAULT_DAG_COLUMN_GAP;
  const rowGap =
    options.rowGap !== undefined && Number.isFinite(options.rowGap) && options.rowGap >= 0
      ? options.rowGap
      : DEFAULT_DAG_ROW_GAP;
  const paddingX =
    options.paddingX !== undefined && Number.isFinite(options.paddingX) && options.paddingX >= 0
      ? options.paddingX
      : DEFAULT_DAG_PADDING_X;
  const paddingY =
    options.paddingY !== undefined && Number.isFinite(options.paddingY) && options.paddingY >= 0
      ? options.paddingY
      : DEFAULT_DAG_PADDING_Y;

  const conflictNodeIds = new Set<string>();
  const worktreeOverlapNodeIds = new Set<string>();
  for (const conflict of dag.ownershipConflicts) {
    const targetSet = conflict.resolvedByWorktree ? worktreeOverlapNodeIds : conflictNodeIds;
    for (const taskId of conflict.taskIds) {
      targetSet.add(taskId);
    }
  }

  const nodeById = new Map<string, AgySwarmTaskNode>();
  for (const node of dag.nodes) {
    nodeById.set(node.id, node);
  }
  const allNodeIds = [...nodeById.keys()].sort(compareCodeUnits);

  if (allNodeIds.length === 0) {
    return {
      nodes: [],
      edges: [],
      layers: [],
      width: 0,
      height: 0,
      hasCycle: false,
      cycleNodeIds: [],
      criticalPathIds: [],
      conflictNodeIds,
      worktreeOverlapNodeIds,
    };
  }

  const validDepsById = new Map<string, string[]>();
  const dependentsById = new Map<string, string[]>();
  const inDegree = new Map<string, number>();

  for (const id of allNodeIds) {
    validDepsById.set(id, []);
    dependentsById.set(id, []);
    inDegree.set(id, 0);
  }

  for (const id of allNodeIds) {
    const node = nodeById.get(id)!;
    const uniqueDeps = [...new Set(node.dependsOn.filter((depId) => nodeById.has(depId)))].sort(
      compareCodeUnits,
    );
    validDepsById.set(id, uniqueDeps);
    inDegree.set(id, uniqueDeps.length);
    for (const depId of uniqueDeps) {
      dependentsById.get(depId)!.push(id);
    }
  }

  for (const id of allNodeIds) {
    dependentsById.get(id)!.sort(compareCodeUnits);
  }

  const readyQueue: string[] = [];
  const rankById = new Map<string, number>();
  for (const id of allNodeIds) {
    if (inDegree.get(id) === 0) {
      readyQueue.push(id);
      rankById.set(id, 0);
    }
  }

  const topoOrder: string[] = [];
  const visited = new Set<string>();
  while (readyQueue.length > 0) {
    const current = readyQueue.shift()!;
    topoOrder.push(current);
    visited.add(current);
    const currentRank = rankById.get(current) ?? 0;
    for (const dependent of dependentsById.get(current) ?? []) {
      const candidateRank = currentRank + 1;
      const existingRank = rankById.get(dependent);
      if (existingRank === undefined || candidateRank > existingRank) {
        rankById.set(dependent, candidateRank);
      }
      const remaining = (inDegree.get(dependent) ?? 0) - 1;
      inDegree.set(dependent, remaining);
      if (remaining === 0) {
        insertSortedUnique(readyQueue, dependent);
      }
    }
  }

  const unvisitedIds = allNodeIds.filter((id) => !visited.has(id));
  const hasCycle = unvisitedIds.length > 0;
  const cycleNodeSet = hasCycle
    ? findCycleNodeIds(unvisitedIds, dependentsById)
    : new Set<string>();
  const cycleNodeIds = [...cycleNodeSet].sort(compareCodeUnits);

  if (hasCycle) {
    let acyclicMaxRank = -1;
    for (const id of topoOrder) {
      acyclicMaxRank = Math.max(acyclicMaxRank, rankById.get(id) ?? 0);
    }
    const baseCycleRank = acyclicMaxRank + 1;

    for (const id of cycleNodeIds) {
      let rank = baseCycleRank;
      for (const depId of validDepsById.get(id) ?? []) {
        const depRank = rankById.get(depId);
        if (depRank !== undefined) {
          rank = Math.max(rank, depRank + 1);
        }
      }
      rankById.set(id, rank);
    }

    const downstreamIds = unvisitedIds.filter((id) => !cycleNodeSet.has(id));
    if (downstreamIds.length > 0) {
      const downstreamSet = new Set(downstreamIds);
      const downstreamInDegree = new Map<string, number>();
      const downstreamQueue: string[] = [];
      for (const id of downstreamIds) {
        const depsInDownstream = (validDepsById.get(id) ?? []).filter((depId) =>
          downstreamSet.has(depId),
        );
        downstreamInDegree.set(id, depsInDownstream.length);
        if (depsInDownstream.length === 0) {
          downstreamQueue.push(id);
        }
      }
      while (downstreamQueue.length > 0) {
        const current = downstreamQueue.shift()!;
        let rank = baseCycleRank;
        for (const depId of validDepsById.get(current) ?? []) {
          const depRank = rankById.get(depId);
          if (depRank !== undefined) {
            rank = Math.max(rank, depRank + 1);
          }
        }
        rankById.set(current, rank);
        for (const dependent of dependentsById.get(current) ?? []) {
          if (!downstreamSet.has(dependent)) continue;
          const remaining = (downstreamInDegree.get(dependent) ?? 0) - 1;
          downstreamInDegree.set(dependent, remaining);
          if (remaining === 0) {
            insertSortedUnique(downstreamQueue, dependent);
          }
        }
      }
      for (const id of downstreamIds) {
        if (!rankById.has(id)) {
          rankById.set(id, baseCycleRank);
        }
      }
    }
  }

  // Critical path across the acyclic subgraph (longest dependency chain by node count).
  const longestLenById = new Map<string, number>();
  const prevOnLongestById = new Map<string, string | null>();
  let bestEndId: string | null = null;
  let bestLen = 0;

  for (const id of topoOrder) {
    let bestDep: string | null = null;
    let bestDepLen = 0;
    for (const depId of validDepsById.get(id) ?? []) {
      const depLen = longestLenById.get(depId) ?? 0;
      if (
        depLen > bestDepLen ||
        (depLen === bestDepLen &&
          depLen > 0 &&
          (bestDep === null || compareCodeUnits(depId, bestDep) < 0))
      ) {
        bestDepLen = depLen;
        bestDep = depId;
      }
    }
    const totalLen = bestDepLen + 1;
    longestLenById.set(id, totalLen);
    prevOnLongestById.set(id, bestDep);
    if (
      totalLen > bestLen ||
      (totalLen === bestLen && bestEndId !== null && compareCodeUnits(id, bestEndId) < 0)
    ) {
      bestLen = totalLen;
      bestEndId = id;
    }
  }

  const criticalPathIds: string[] = [];
  for (let cursor = bestEndId; cursor !== null; cursor = prevOnLongestById.get(cursor) ?? null) {
    criticalPathIds.push(cursor);
  }
  criticalPathIds.reverse();

  const criticalNodeSet = new Set(criticalPathIds);
  const criticalEdgeKeys = new Set<string>();
  for (let i = 0; i < criticalPathIds.length - 1; i += 1) {
    criticalEdgeKeys.add(`${criticalPathIds[i]!}->${criticalPathIds[i + 1]!}`);
  }

  let maxRank = 0;
  for (const id of allNodeIds) {
    maxRank = Math.max(maxRank, rankById.get(id) ?? 0);
  }

  const idsByRank: string[][] = Array.from({ length: maxRank + 1 }, () => []);
  for (const id of allNodeIds) {
    const rank = rankById.get(id) ?? 0;
    idsByRank[rank]!.push(id);
  }

  const layers: AgySwarmDagLayoutNode[][] = [];
  const layoutNodes: AgySwarmDagLayoutNode[] = [];
  let maxRows = 0;

  for (let rank = 0; rank < idsByRank.length; rank += 1) {
    const layerIds = idsByRank[rank]!.sort(compareCodeUnits);
    maxRows = Math.max(maxRows, layerIds.length);
    const layerNodes: AgySwarmDagLayoutNode[] = [];
    for (let row = 0; row < layerIds.length; row += 1) {
      const id = layerIds[row]!;
      const node = nodeById.get(id)!;
      const layoutNode: AgySwarmDagLayoutNode = {
        node,
        id,
        rank,
        row,
        x: paddingX + rank * (nodeWidth + columnGap),
        y: paddingY + row * (nodeHeight + rowGap),
        width: nodeWidth,
        height: nodeHeight,
        isCriticalPath: criticalNodeSet.has(id),
        inCycle: cycleNodeSet.has(id),
        hasConflict: conflictNodeIds.has(id),
        hasWorktreeOverlap: worktreeOverlapNodeIds.has(id),
      };
      layerNodes.push(layoutNode);
      layoutNodes.push(layoutNode);
    }
    layers.push(layerNodes);
  }

  const edges: AgySwarmDagLayoutEdge[] = [];
  for (const toId of allNodeIds) {
    for (const fromId of validDepsById.get(toId) ?? []) {
      const edgeId = `${fromId}->${toId}`;
      const sourceNode = nodeById.get(fromId)!;
      edges.push({
        id: edgeId,
        from: fromId,
        to: toId,
        isCriticalPath: criticalEdgeKeys.has(edgeId),
        isBlocking: sourceNode.status !== "done",
        isCycleEdge: fromId === toId || (cycleNodeSet.has(fromId) && cycleNodeSet.has(toId)),
      });
    }
  }
  edges.sort((left, right) => compareCodeUnits(left.id, right.id));

  const columnCount = layers.length;
  const width = paddingX * 2 + columnCount * nodeWidth + Math.max(0, columnCount - 1) * columnGap;
  const height = paddingY * 2 + maxRows * nodeHeight + Math.max(0, maxRows - 1) * rowGap;

  return {
    nodes: layoutNodes,
    edges,
    layers,
    width,
    height,
    hasCycle,
    cycleNodeIds,
    criticalPathIds,
    conflictNodeIds,
    worktreeOverlapNodeIds,
  };
}

export type AgySwarmProgressSource = "dag" | "milestones" | "tasks" | "members";

export interface AgySwarmProgressSummary {
  readonly percent: number;
  readonly source: AgySwarmProgressSource;
  readonly totalNodes: number;
  readonly activeNodes: number;
  readonly doneNodes: number;
  readonly reviewNodes: number;
  readonly inProgressNodes: number;
  readonly blockedNodes: number;
  readonly failedNodes: number;
  readonly readyNodes: number;
  readonly pendingNodes: number;
  readonly cancelledNodes: number;
  readonly conflictCount: number;
}

const PROGRESS_WEIGHT_DONE = 1;
const PROGRESS_WEIGHT_REVIEW = 0.8;
const PROGRESS_WEIGHT_IN_PROGRESS = 0.4;

function computeWeightedProgressPercent(
  counts: {
    readonly activeNodes: number;
    readonly doneNodes: number;
    readonly reviewNodes: number;
    readonly inProgressNodes: number;
  },
  isSwarmDone: boolean,
): number {
  if (counts.activeNodes <= 0) {
    return isSwarmDone ? 100 : 0;
  }
  if (counts.doneNodes === counts.activeNodes) {
    return 100;
  }
  const weighted =
    counts.doneNodes * PROGRESS_WEIGHT_DONE +
    counts.reviewNodes * PROGRESS_WEIGHT_REVIEW +
    counts.inProgressNodes * PROGRESS_WEIGHT_IN_PROGRESS;
  const rounded = Math.round((weighted / counts.activeNodes) * 100);
  return Math.min(99, Math.max(0, rounded));
}

function classifyMemberProgressBucket(
  member: Pick<AgySwarmMember, "state" | "paused" | "lastFailureClass" | "lastPostSeq">,
): "done" | "review" | "in_progress" | "blocked" | "failed" | "ready" {
  if (member.state === "killed") {
    return member.lastFailureClass != null ? "failed" : "done";
  }
  if (member.state === "working") {
    return "in_progress";
  }
  if (member.state === "needs-input") {
    return "blocked";
  }
  if (member.state === "stopped") {
    return member.lastFailureClass != null ? "failed" : "blocked";
  }
  if (member.lastFailureClass != null) {
    return "failed";
  }
  if (member.paused === true) {
    return "blocked";
  }
  return member.lastPostSeq !== null ? "review" : "ready";
}

/**
 * Computes real Swarm progress percentage (0..100) and status counts with deterministic fallbacks:
 * Task DAG -> Milestones -> Plan tasks + worker states -> Members.
 */
export function computeSwarmProgress(
  snapshot: Pick<AgySwarmSnapshot, "plan" | "members" | "doneAt"> | null | undefined,
): AgySwarmProgressSummary {
  if (snapshot == null) {
    return {
      percent: 0,
      source: "members",
      totalNodes: 0,
      activeNodes: 0,
      doneNodes: 0,
      reviewNodes: 0,
      inProgressNodes: 0,
      blockedNodes: 0,
      failedNodes: 0,
      readyNodes: 0,
      pendingNodes: 0,
      cancelledNodes: 0,
      conflictCount: 0,
    };
  }

  const isSwarmDone = snapshot.doneAt !== null;
  let doneNodes = 0;
  let reviewNodes = 0;
  let inProgressNodes = 0;
  let blockedNodes = 0;
  let failedNodes = 0;
  let readyNodes = 0;
  let pendingNodes = 0;
  let cancelledNodes = 0;

  const dag = snapshot.plan?.dag;
  if (dag !== undefined && dag.nodes.length > 0) {
    for (const node of dag.nodes) {
      switch (node.status) {
        case "done":
          doneNodes += 1;
          break;
        case "review":
          reviewNodes += 1;
          break;
        case "in_progress":
          inProgressNodes += 1;
          break;
        case "blocked":
          blockedNodes += 1;
          break;
        case "failed":
          failedNodes += 1;
          break;
        case "ready":
          readyNodes += 1;
          break;
        case "pending":
          pendingNodes += 1;
          break;
        case "cancelled":
          cancelledNodes += 1;
          break;
      }
    }
    const totalNodes = dag.nodes.length;
    const activeNodes = totalNodes - cancelledNodes;
    const conflictCount = dag.ownershipConflicts.filter(
      (conflict) => !conflict.resolvedByWorktree,
    ).length;
    return {
      percent: computeWeightedProgressPercent(
        { activeNodes, doneNodes, reviewNodes, inProgressNodes },
        isSwarmDone,
      ),
      source: "dag",
      totalNodes,
      activeNodes,
      doneNodes,
      reviewNodes,
      inProgressNodes,
      blockedNodes,
      failedNodes,
      readyNodes,
      pendingNodes,
      cancelledNodes,
      conflictCount,
    };
  }

  const milestones = snapshot.plan?.milestones;
  if (milestones !== undefined && milestones.length > 0) {
    for (const milestone of milestones) {
      switch (milestone.status) {
        case "passed":
          doneNodes += 1;
          break;
        case "verifying":
          reviewNodes += 1;
          break;
        case "in_progress":
          inProgressNodes += 1;
          break;
        case "blocked":
          blockedNodes += 1;
          break;
        case "pending":
          pendingNodes += 1;
          break;
      }
    }
    const totalNodes = milestones.length;
    return {
      percent: computeWeightedProgressPercent(
        { activeNodes: totalNodes, doneNodes, reviewNodes, inProgressNodes },
        isSwarmDone,
      ),
      source: "milestones",
      totalNodes,
      activeNodes: totalNodes,
      doneNodes,
      reviewNodes,
      inProgressNodes,
      blockedNodes,
      failedNodes,
      readyNodes,
      pendingNodes,
      cancelledNodes,
      conflictCount: 0,
    };
  }

  const membersByName = new Map(snapshot.members.map((member) => [member.name, member]));
  const taskKeys = snapshot.plan !== null ? Object.keys(snapshot.plan.tasks) : [];
  if (taskKeys.length > 0) {
    for (const workerName of taskKeys) {
      if (isSwarmDone) {
        doneNodes += 1;
        continue;
      }
      const member = membersByName.get(workerName);
      if (member === undefined) {
        pendingNodes += 1;
        continue;
      }
      switch (classifyMemberProgressBucket(member)) {
        case "done":
          doneNodes += 1;
          break;
        case "review":
          reviewNodes += 1;
          break;
        case "in_progress":
          inProgressNodes += 1;
          break;
        case "blocked":
          blockedNodes += 1;
          break;
        case "failed":
          failedNodes += 1;
          break;
        case "ready":
          readyNodes += 1;
          break;
      }
    }
    const totalNodes = taskKeys.length;
    return {
      percent: computeWeightedProgressPercent(
        { activeNodes: totalNodes, doneNodes, reviewNodes, inProgressNodes },
        isSwarmDone,
      ),
      source: "tasks",
      totalNodes,
      activeNodes: totalNodes,
      doneNodes,
      reviewNodes,
      inProgressNodes,
      blockedNodes,
      failedNodes,
      readyNodes,
      pendingNodes,
      cancelledNodes,
      conflictCount: 0,
    };
  }

  const workerMembers = snapshot.members.filter((member) => member.role === "worker");
  const targetMembers = workerMembers.length > 0 ? workerMembers : snapshot.members;
  for (const member of targetMembers) {
    if (isSwarmDone) {
      doneNodes += 1;
      continue;
    }
    switch (classifyMemberProgressBucket(member)) {
      case "done":
        doneNodes += 1;
        break;
      case "review":
        reviewNodes += 1;
        break;
      case "in_progress":
        inProgressNodes += 1;
        break;
      case "blocked":
        blockedNodes += 1;
        break;
      case "failed":
        failedNodes += 1;
        break;
      case "ready":
        readyNodes += 1;
        break;
    }
  }
  const totalNodes = targetMembers.length;
  return {
    percent: computeWeightedProgressPercent(
      { activeNodes: totalNodes, doneNodes, reviewNodes, inProgressNodes },
      isSwarmDone,
    ),
    source: "members",
    totalNodes,
    activeNodes: totalNodes,
    doneNodes,
    reviewNodes,
    inProgressNodes,
    blockedNodes,
    failedNodes,
    readyNodes,
    pendingNodes,
    cancelledNodes,
    conflictCount: 0,
  };
}

export interface AgySwarmMemberBudgetBurn {
  readonly name: string;
  readonly tokens: number;
  readonly turns: number;
  readonly estimatedCostUsd: number;
  readonly durationSec: number;
  readonly budget: AgyOperationalBudget | null;
  readonly utilization: AgyBudgetUtilizationSummary | null;
  readonly status: AgyBotBudgetStatus;
}

export interface AgySwarmBudgetBurnSummary {
  readonly overallStatus: AgyBotBudgetStatus;
  readonly swarmBudget: AgyOperationalBudget | null;
  readonly swarm: AgyBudgetUtilizationSummary | null;
  readonly membersByName: Readonly<Record<string, AgySwarmMemberBudgetBurn>>;
  readonly totalTokens: number;
  readonly totalTurns: number;
  readonly totalEstimatedCostUsd: number;
  readonly durationSec: number;
}

function budgetStatusSeverity(status: AgyBotBudgetStatus | null | undefined): number {
  if (status === "exceeded") return 2;
  if (status === "warning") return 1;
  return 0;
}

function maxBudgetStatus(
  left: AgyBotBudgetStatus | null | undefined,
  right: AgyBotBudgetStatus | null | undefined,
): AgyBotBudgetStatus {
  return budgetStatusSeverity(left) >= budgetStatusSeverity(right)
    ? (left ?? "ok")
    : (right ?? "ok");
}

function elapsedSecondsBetween(
  startedAtIso: string,
  endedAtIso: string | null | undefined,
  nowMs: number | undefined,
): number {
  const startMs = Date.parse(startedAtIso);
  if (!Number.isFinite(startMs)) return 0;
  const parsedEndMs =
    endedAtIso !== null && endedAtIso !== undefined ? Date.parse(endedAtIso) : Number.NaN;
  const endMs = Number.isFinite(parsedEndMs) ? parsedEndMs : (nowMs ?? Number.NaN);
  if (!Number.isFinite(endMs) || endMs <= startMs) return 0;
  return Math.floor((endMs - startMs) / 1000);
}

/**
 * Evaluates swarm-level and per-member operational budget utilization via `computeBudgetUtilization`.
 * Reconciles computed status with server-reported `member.budgetStatus` so exceeded states never downgrade.
 * Pass `nowMs` when evaluating active duration limits on an in-flight swarm.
 */
export function computeSwarmBudgetBurn(
  snapshot:
    | Pick<AgySwarmSnapshot, "createdAt" | "doneAt" | "metrics" | "members" | "plan">
    | null
    | undefined,
  nowMs?: number,
): AgySwarmBudgetBurnSummary {
  if (snapshot == null) {
    return {
      overallStatus: "ok",
      swarmBudget: null,
      swarm: null,
      membersByName: {},
      totalTokens: 0,
      totalTurns: 0,
      totalEstimatedCostUsd: 0,
      durationSec: 0,
    };
  }

  const defaultWorkerBudget = snapshot.plan?.budgets?.defaultWorker ?? null;
  const swarmBudget = snapshot.plan?.budgets?.swarm ?? null;
  const membersByName: Record<string, AgySwarmMemberBudgetBurn> = {};

  let sumMemberTokens = 0;
  let sumMemberTurns = 0;
  let sumMemberCostUsd = 0;
  let overallStatus: AgyBotBudgetStatus = "ok";

  for (const member of snapshot.members) {
    const tokens = sanitizeNonNegative(member.metrics?.totalTokens ?? 0);
    const turns = sanitizeNonNegative(member.metrics?.turns ?? 0);
    const estimatedCostUsd = sanitizeNonNegative(member.estimatedCostUsd ?? 0);
    const durationSec = elapsedSecondsBetween(
      member.createdAt,
      member.killedAt ?? snapshot.doneAt,
      nowMs,
    );

    sumMemberTokens += tokens;
    sumMemberTurns += turns;
    sumMemberCostUsd += estimatedCostUsd;

    const effectiveBudget = member.budget ?? defaultWorkerBudget;
    const utilization =
      effectiveBudget !== null
        ? computeBudgetUtilization(effectiveBudget, {
            dailyTokensUsed: tokens,
            dailySpendUsd: estimatedCostUsd,
            activeRunTokensUsed: tokens,
            activeRunTurnsUsed: turns,
            activeRunDurationSec: durationSec,
          })
        : null;

    const status = maxBudgetStatus(utilization?.status, member.budgetStatus);
    overallStatus = maxBudgetStatus(overallStatus, status);

    membersByName[member.name] = {
      name: member.name,
      tokens,
      turns,
      estimatedCostUsd: Math.round(estimatedCostUsd * 1_000_000) / 1_000_000,
      durationSec,
      budget: effectiveBudget,
      utilization,
      status,
    };
  }

  const snapshotTokens = sanitizeNonNegative(snapshot.metrics?.totalTokens ?? 0);
  const snapshotTurns = sanitizeNonNegative(snapshot.metrics?.turns ?? 0);
  const totalTokens = snapshotTokens > 0 ? snapshotTokens : sumMemberTokens;
  const totalTurns = snapshotTurns > 0 ? snapshotTurns : sumMemberTurns;
  const totalEstimatedCostUsd = Math.round(sumMemberCostUsd * 1_000_000) / 1_000_000;
  const durationSec = elapsedSecondsBetween(snapshot.createdAt, snapshot.doneAt, nowMs);

  const swarm =
    swarmBudget !== null
      ? computeBudgetUtilization(swarmBudget, {
          dailyTokensUsed: totalTokens,
          dailySpendUsd: totalEstimatedCostUsd,
          activeRunTokensUsed: totalTokens,
          activeRunTurnsUsed: totalTurns,
          activeRunDurationSec: durationSec,
        })
      : null;

  overallStatus = maxBudgetStatus(overallStatus, swarm?.status);

  return {
    overallStatus,
    swarmBudget,
    swarm,
    membersByName,
    totalTokens,
    totalTurns,
    totalEstimatedCostUsd,
    durationSec,
  };
}
