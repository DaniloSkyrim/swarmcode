import {
  isListedThreadLineage,
  type OrchestrationV2ThreadProjection,
  type ProviderThreadId,
  type RunId,
} from "@t3tools/contracts";
import { COMPACTION_SUGGESTION_MIN_TOKENS } from "@t3tools/shared/claudeCompaction";
import { derivePendingBackgroundWork } from "@t3tools/shared/orchestrationV2PendingBackgroundWork";
import * as DateTime from "effect/DateTime";

// Claude Code's idleCompaction defaults to 200K and won't go below 100K. Below
// that a cold re-read is cheap, so compacting mostly loses context for little
// saving.
const MIN_CONTEXT_TOKENS = COMPACTION_SUGGESTION_MIN_TOKENS;
// Start this long before the cache expires: enough for the session to resume
// and send the compaction while the cache is still warm.
const LEAD_MS = 2 * 60_000;
// Default TTL fallback when a 100%-cache-hit turn has no earlier turn with an observed TTL.
const DEFAULT_CACHE_HIT_TTL_MS = 5 * 60_000;
// Avoid looping if /compact fails to bring an Antigravity session below threshold.
export const ANTIGRAVITY_AUTO_COMPACT_COOLDOWN_MS = 10 * 60_000;

const ACTIVE_OR_QUEUED_RUN_STATUSES = new Set([
  "preparing",
  "queued",
  "starting",
  "running",
  "waiting",
]);

const isCompactUserMessage = (text: string): boolean => /^\/compact(?:\s|$)/i.test(text.trim());

export interface AntigravityAutoCompactRecord {
  readonly usedTokens: number;
  readonly timestampMs: number;
}

export type AntigravityAutoCompactDecision =
  | { readonly status: "skip" }
  | {
      readonly status: "below_threshold";
      readonly providerThreadId: ProviderThreadId;
      readonly usedTokens: number;
      readonly threshold: number;
    }
  | {
      readonly status: "compact";
      readonly runId: RunId;
      readonly providerThreadId: ProviderThreadId;
      readonly usedTokens: number;
      readonly threshold: number;
    };

const SKIP_ANTIGRAVITY_AUTO_COMPACT: AntigravityAutoCompactDecision = { status: "skip" };

export type IdleCompactionRecords = Pick<
  OrchestrationV2ThreadProjection,
  | "thread"
  | "runs"
  | "messages"
  | "providerThreads"
  | "providerTurns"
  | "runtimeRequests"
  | "turnItems"
  | "contextTransfers"
>;

/**
 * When an idle Claude thread should compact, or null when it should not. The
 * window ends when the prompt cache of Claude's last request expires (1h on
 * subscriptions, 5m on API keys); compacting after that pays a full uncached
 * read.
 */
export function idleCompactionWindow(
  {
    thread,
    runs,
    messages,
    providerThreads,
    providerTurns,
    runtimeRequests,
    turnItems,
    contextTransfers,
  }: IdleCompactionRecords,
  nowMs: number,
): {
  readonly runId: (typeof runs)[number]["id"];
  readonly startMs: number;
  readonly endMs: number;
} | null {
  if (thread.deletedAt !== null || thread.archivedAt !== null) return null;
  if (thread.settledAt !== null || thread.settledOverride === "settled") return null;
  if (thread.snoozedUntil != null && DateTime.toEpochMillis(thread.snoozedUntil) > nowMs)
    return null;
  if (!isListedThreadLineage(thread.lineage)) return null;
  // A removed or steered queued message leaves a cancelled run that never started.
  const latestRun = runs
    .filter((run) => run.status !== "cancelled" || run.startedAt !== null)
    .reduce<(typeof runs)[number] | null>(
      (latest, run) => (latest === null || run.ordinal > latest.ordinal ? run : latest),
      null,
    );
  if (latestRun?.status !== "completed" || latestRun.completedAt === null) return null;
  const message = messages.find((candidate) => candidate.id === latestRun.userMessageId);
  // Never compact a compaction, so one idle spell compacts at most once.
  if (message === undefined || message.text.trim().toLowerCase() === "/compact") return null;
  if (
    runtimeRequests.some((request) => request.status === "pending") ||
    // A pending merge-back belongs to the user's next message.
    contextTransfers.some(
      (transfer) =>
        transfer.type === "merge_back" &&
        transfer.targetThreadId === thread.id &&
        transfer.status === "pending",
    ) ||
    // Background work reports into the next turn; compaction would swallow it. A delegated
    // child's result arrives later as its own message, so it does not count.
    derivePendingBackgroundWork({
      latestRun,
      runs,
      providerThreads,
      turnItems: turnItems.filter(
        (item) => item.type !== "subagent" || item.origin !== "app_owned",
      ),
      activeProviderThreadId: thread.activeProviderThreadId,
    }).length > 0
  )
    return null;
  const providerThread = providerThreads.find(
    (candidate) => candidate.id === thread.activeProviderThreadId,
  );
  // The thread's current selection receives the /compact, so it must still be this Claude session.
  if (
    providerThread?.driver !== "claudeAgent" ||
    providerThread.id !== latestRun.providerThreadId ||
    providerThread.providerInstanceId !== thread.providerInstanceId ||
    latestRun.providerInstanceId !== thread.providerInstanceId
  )
    return null;
  const usages = providerTurns
    .filter((turn) => turn.providerThreadId === providerThread.id && turn.tokenUsage !== undefined)
    .map((turn) => turn.tokenUsage!)
    .toSorted((left, right) => Date.parse(right.updatedAt) - Date.parse(left.updatedAt));
  const latestUsage = usages[0];
  if ((latestUsage?.usedTokens ?? 0) < MIN_CONTEXT_TOKENS) return null;
  let endMs =
    latestUsage?.promptCacheExpiresAt === undefined
      ? Number.NaN
      : Date.parse(latestUsage.promptCacheExpiresAt);
  // A 100%-cache-read turn creates no new cache entry and omits promptCacheExpiresAt,
  // yet still refreshes the cache TTL. Reuse the latest earlier turn's TTL (or default 5m).
  if (
    !Number.isFinite(endMs) &&
    latestUsage !== undefined &&
    (latestUsage.cachedInputTokens ?? 0) > 0
  ) {
    const inferredTtlMs =
      usages.find(
        (usage) =>
          usage.promptCacheTtlMs !== undefined &&
          Number.isFinite(usage.promptCacheTtlMs) &&
          usage.promptCacheTtlMs > 0,
      )?.promptCacheTtlMs ?? DEFAULT_CACHE_HIT_TTL_MS;
    const updatedAtMs = Date.parse(latestUsage.updatedAt);
    if (Number.isFinite(updatedAtMs)) {
      endMs = updatedAtMs + inferredTtlMs;
    }
  }
  if (!Number.isFinite(endMs) || nowMs >= endMs) return null;
  return { runId: latestRun.id, startMs: endMs - LEAD_MS, endMs };
}

export function shouldSkipAntigravityAutoCompactForCooldown(
  previous: AntigravityAutoCompactRecord | undefined,
  current: { readonly usedTokens: number; readonly nowMs: number },
): boolean {
  if (previous === undefined) return false;
  const elapsedMs = current.nowMs - previous.timestampMs;
  return elapsedMs >= 0 && elapsedMs < ANTIGRAVITY_AUTO_COMPACT_COOLDOWN_MS;
}

/**
 * Decides whether a just-completed Antigravity run should trigger server-side
 * `/compact`. Works for both regular threads and swarm member threads while
 * never interrupting active/queued runs or pending background work.
 */
export function evaluateAntigravityAutoCompact(
  {
    thread,
    runs,
    messages,
    providerThreads,
    providerTurns,
    runtimeRequests,
    turnItems,
    contextTransfers,
  }: IdleCompactionRecords,
  options: {
    readonly nowMs: number;
    readonly completedRunId?: RunId;
    readonly autoCompactWindow: number | undefined;
    readonly maxContextWindow?: number | undefined;
  },
): AntigravityAutoCompactDecision {
  const { nowMs, completedRunId, autoCompactWindow, maxContextWindow } = options;
  if (
    autoCompactWindow === undefined ||
    !Number.isFinite(autoCompactWindow) ||
    autoCompactWindow <= 0
  ) {
    return SKIP_ANTIGRAVITY_AUTO_COMPACT;
  }
  if (thread.deletedAt !== null || thread.archivedAt !== null) {
    return SKIP_ANTIGRAVITY_AUTO_COMPACT;
  }
  if (thread.settledAt !== null || thread.settledOverride === "settled") {
    return SKIP_ANTIGRAVITY_AUTO_COMPACT;
  }
  if (thread.snoozedUntil != null && DateTime.toEpochMillis(thread.snoozedUntil) > nowMs) {
    return SKIP_ANTIGRAVITY_AUTO_COMPACT;
  }
  if (!isListedThreadLineage(thread.lineage) && thread.lineage.swarmMember !== true) {
    return SKIP_ANTIGRAVITY_AUTO_COMPACT;
  }
  if (runs.some((run) => ACTIVE_OR_QUEUED_RUN_STATUSES.has(run.status))) {
    return SKIP_ANTIGRAVITY_AUTO_COMPACT;
  }
  // A removed or steered queued message leaves a cancelled run that never started.
  const latestRun = runs
    .filter((run) => run.status !== "cancelled" || run.startedAt !== null)
    .reduce<(typeof runs)[number] | null>(
      (latest, run) => (latest === null || run.ordinal > latest.ordinal ? run : latest),
      null,
    );
  if (latestRun?.status !== "completed" || latestRun.completedAt === null) {
    return SKIP_ANTIGRAVITY_AUTO_COMPACT;
  }
  if (completedRunId !== undefined && latestRun.id !== completedRunId) {
    return SKIP_ANTIGRAVITY_AUTO_COMPACT;
  }
  const message = messages.find((candidate) => candidate.id === latestRun.userMessageId);
  if (message === undefined || isCompactUserMessage(message.text)) {
    return SKIP_ANTIGRAVITY_AUTO_COMPACT;
  }
  if (
    runtimeRequests.some((request) => request.status === "pending") ||
    contextTransfers.some(
      (transfer) =>
        transfer.type === "merge_back" &&
        transfer.targetThreadId === thread.id &&
        transfer.status === "pending",
    ) ||
    derivePendingBackgroundWork({
      latestRun,
      runs,
      providerThreads,
      turnItems: turnItems.filter(
        (item) => item.type !== "subagent" || item.origin !== "app_owned",
      ),
      activeProviderThreadId: thread.activeProviderThreadId,
    }).length > 0
  ) {
    return SKIP_ANTIGRAVITY_AUTO_COMPACT;
  }
  const providerThread = providerThreads.find(
    (candidate) => candidate.id === thread.activeProviderThreadId,
  );
  if (
    providerThread?.driver !== "antigravity" ||
    providerThread.id !== latestRun.providerThreadId ||
    providerThread.providerInstanceId !== thread.providerInstanceId ||
    latestRun.providerInstanceId !== thread.providerInstanceId
  ) {
    return SKIP_ANTIGRAVITY_AUTO_COMPACT;
  }
  const latestTurnUsage = providerTurns
    .filter((turn) => turn.providerThreadId === providerThread.id && turn.tokenUsage !== undefined)
    .map((turn) => turn.tokenUsage!)
    .toSorted((left, right) => Date.parse(right.updatedAt) - Date.parse(left.updatedAt))[0];
  const usedTokens = Math.max(
    latestTurnUsage?.usedTokens ?? 0,
    providerThread.contextUsage?.usedTokens ?? 0,
  );
  if (usedTokens <= 0) {
    return SKIP_ANTIGRAVITY_AUTO_COMPACT;
  }
  const reportedMaxTokens =
    providerThread.contextUsage?.maxTokens != null && providerThread.contextUsage.maxTokens > 0
      ? providerThread.contextUsage.maxTokens
      : latestTurnUsage?.maxTokens != null && latestTurnUsage.maxTokens > 0
        ? latestTurnUsage.maxTokens
        : undefined;
  const maxTokens =
    maxContextWindow !== undefined && maxContextWindow > 0
      ? reportedMaxTokens !== undefined
        ? Math.min(reportedMaxTokens, maxContextWindow)
        : maxContextWindow
      : reportedMaxTokens;
  const threshold =
    maxTokens !== undefined ? Math.min(autoCompactWindow, maxTokens) : autoCompactWindow;
  if (usedTokens < threshold) {
    return {
      status: "below_threshold",
      providerThreadId: providerThread.id,
      usedTokens,
      threshold,
    };
  }
  return {
    status: "compact",
    runId: latestRun.id,
    providerThreadId: providerThread.id,
    usedTokens,
    threshold,
  };
}
