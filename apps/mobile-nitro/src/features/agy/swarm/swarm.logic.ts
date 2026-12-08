// Fork: pure view-model, DAG layer grouping, surgical control guard, board merge,
// worktree preview classification, and formatting helpers for Mobile-Nitro Swarm v2.
import type { AtomCommandResult } from "@t3tools/client-runtime/state/runtime";
import {
  AGY_SWARM_LAND_STRATEGIES,
  AGY_SWARM_TASK_NODE_STATUSES,
  type AgyOperationalBudget,
  type AgySwarmChannel,
  type AgySwarmLandStrategy,
  type AgySwarmMember,
  type AgySwarmPost,
  type AgySwarmSnapshot,
  type AgySwarmTaskNode,
  type AgySwarmTaskNodeStatus,
  type AgySwarmUpdateBudgetsInput,
  type AgySwarmWorktreePreviewItem,
  type AgySwarmWorktreePreviewResult,
  type ThreadId,
} from "@t3tools/contracts";
import * as Cause from "effect/Cause";

import {
  getSwarmStrategyPreset,
  type AgySwarmBudgetBurnSummary,
  type AgySwarmDagLayout,
  type AgySwarmDagLayoutNode,
  type AgySwarmProgressSummary,
  type AgySwarmStrategyPreset,
} from "../../../state/agySwarm.ts";

export type SwarmSheetTab = "overview" | "dag" | "board" | "members" | "worktrees";

export const SWARM_SHEET_TABS: readonly SwarmSheetTab[] = [
  "overview",
  "dag",
  "board",
  "members",
  "worktrees",
] as const;

export const REASONING_EFFORT_OPTIONS = ["low", "medium", "high", "xhigh"] as const;
export type SwarmReasoningEffort = (typeof REASONING_EFFORT_OPTIONS)[number];

export interface SwarmHeaderSummary {
  readonly title: string;
  readonly isDone: boolean;
  readonly liveCount: number;
  readonly workingCount: number;
  readonly waitingCount: number;
  readonly stalledCount: number;
  readonly pausedCount: number;
  readonly progressPercent: number;
  readonly showProgressPercent: boolean;
  readonly budgetStatus: AgySwarmBudgetBurnSummary["overallStatus"];
  readonly budgetPeakPercent: number | null;
  readonly showBudgetWarning: boolean;
  readonly strategyPreset: AgySwarmStrategyPreset | null;
}

/** Whether a live swarm member should be surfaced as stalled/needing attention. */
export function isMemberStalled(member: AgySwarmMember, swarm: AgySwarmSnapshot): boolean {
  if (member.state === "killed") return false;
  if (member.state === "needs-input") return true;
  if (member.lastFailureClass !== null && member.lastFailureClass !== undefined) return true;
  if (member.state === "stopped" && swarm.doneAt === null && member.paused !== true) return true;
  return false;
}

/** Computes highest utilization percentage across swarm-level and per-member budgets. */
export function computePeakBudgetPercent(budgetBurn: AgySwarmBudgetBurnSummary): number | null {
  let peak: number | null = null;
  const consider = (percent: number | null | undefined) => {
    if (typeof percent !== "number" || !Number.isFinite(percent)) return;
    const rounded = Math.round(percent);
    if (peak === null || rounded > peak) peak = rounded;
  };
  consider(budgetBurn.swarm?.maxPercent);
  for (const memberBurn of Object.values(budgetBurn.membersByName)) {
    consider(memberBurn.utilization?.maxPercent);
  }
  return peak;
}

/** Pure summary powering both NitroSwarmBar and NitroSwarmSheet header. */
export function summarizeSwarmHeader(
  swarm: AgySwarmSnapshot,
  progress: AgySwarmProgressSummary,
  budgetBurn: AgySwarmBudgetBurnSummary,
): SwarmHeaderSummary {
  let liveCount = 0;
  let workingCount = 0;
  let waitingCount = 0;
  let stalledCount = 0;
  let pausedCount = 0;

  for (const member of swarm.members) {
    if (member.state === "killed") continue;
    liveCount += 1;
    if (member.paused === true) {
      pausedCount += 1;
    }
    if (isMemberStalled(member, swarm)) {
      stalledCount += 1;
    } else if (member.state === "working") {
      workingCount += 1;
    } else if (member.state === "waiting") {
      waitingCount += 1;
    }
  }

  const isDone = swarm.doneAt !== null;
  const strategyPreset = swarm.plan?.strategy ? getSwarmStrategyPreset(swarm.plan.strategy) : null;
  const budgetPeakPercent = computePeakBudgetPercent(budgetBurn);
  const showBudgetWarning =
    budgetBurn.overallStatus !== "ok" || (budgetPeakPercent !== null && budgetPeakPercent >= 80);
  const showProgressPercent =
    !isDone &&
    (progress.source === "dag" || progress.source === "milestones" || progress.percent > 0);

  return {
    title: swarm.title.trim(),
    isDone,
    liveCount,
    workingCount,
    waitingCount,
    stalledCount,
    pausedCount,
    progressPercent: progress.percent,
    showProgressPercent,
    budgetStatus: budgetBurn.overallStatus,
    budgetPeakPercent,
    showBudgetWarning,
    strategyPreset,
  };
}

export interface DagLayerGroup {
  readonly rank: number;
  readonly stages: ReadonlyArray<string>;
  readonly nodes: ReadonlyArray<AgySwarmDagLayoutNode>;
  readonly doneCount: number;
  readonly blockedCount: number;
  readonly conflictCount: number;
}

/** Groups topological DAG layout nodes by rank layer for mobile vertical inspection. */
export function groupDagLayers(layout: AgySwarmDagLayout): ReadonlyArray<DagLayerGroup> {
  return layout.layers.map((layerNodes, rank) => {
    const stages: string[] = [];
    const seenStages = new Set<string>();
    let doneCount = 0;
    let blockedCount = 0;
    let conflictCount = 0;

    for (const item of layerNodes) {
      const stage = item.node.stage?.trim();
      if (stage && !seenStages.has(stage)) {
        seenStages.add(stage);
        stages.push(stage);
      }
      if (item.node.status === "done") doneCount += 1;
      if (item.node.status === "blocked" || item.node.status === "failed") blockedCount += 1;
      if (item.hasConflict) conflictCount += 1;
    }

    return {
      rank,
      stages,
      nodes: layerNodes,
      doneCount,
      blockedCount,
      conflictCount,
    };
  });
}

/** Parses comma- or newline-separated owned path globs into a deduplicated list. */
export function parseOwnedPaths(raw: string): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const part of raw.split(/[,\n]/u)) {
    const trimmed = part.trim();
    if (!trimmed || seen.has(trimmed)) continue;
    seen.add(trimmed);
    out.push(trimmed);
  }
  return out;
}

/** Generates a clean, unique DAG task id from user text. */
export function slugifyTaskId(raw: string, existingIds: ReadonlySet<string> = new Set()): string {
  const base =
    raw
      .trim()
      .toLowerCase()
      .replace(/[^a-z0-9_-]+/gu, "-")
      .replace(/^-+|-+$/gu, "")
      .slice(0, 32) || "task";
  if (!existingIds.has(base)) return base;
  for (let suffix = 2; suffix < 1000; suffix += 1) {
    const candidate = `${base.slice(0, 28)}-${suffix}`;
    if (!existingIds.has(candidate)) return candidate;
  }
  return `${base.slice(0, 24)}-${Date.now()}`;
}

/** Validates whether a status value is a recognized Swarm task node status. */
export function isValidTaskNodeStatus(value: string): value is AgySwarmTaskNodeStatus {
  return (AGY_SWARM_TASK_NODE_STATUSES as ReadonlyArray<string>).includes(value);
}

/** Resolves upstream dependency status for a task node. */
export function resolveTaskDependencies(
  node: AgySwarmTaskNode,
  nodeById: ReadonlyMap<string, AgySwarmTaskNode>,
): ReadonlyArray<{
  readonly id: string;
  readonly title: string;
  readonly satisfied: boolean;
  readonly missing: boolean;
}> {
  return node.dependsOn.map((depId) => {
    const dep = nodeById.get(depId);
    if (!dep) {
      return { id: depId, title: depId, satisfied: false, missing: true };
    }
    return {
      id: dep.id,
      title: dep.title,
      satisfied: dep.status === "done",
      missing: false,
    };
  });
}

/** Extracts an explicit provider/instance prefix from `<instance>/<model>`. */
export function parseProviderPrefix(modelSpec: string | null | undefined): string | null {
  if (!modelSpec) return null;
  const trimmed = modelSpec.trim();
  const slashIndex = trimmed.indexOf("/");
  if (slashIndex <= 0) return null;
  return trimmed.slice(0, slashIndex).trim() || null;
}

/**
 * Returns true when `targetModel` explicitly addresses a different provider/instance than
 * the member's current `instanceId` (or current model prefix).
 */
export function isCrossProviderModelSwitch(
  member: Pick<AgySwarmMember, "instanceId" | "model">,
  targetModel: string,
): boolean {
  const targetPrefix = parseProviderPrefix(targetModel);
  if (targetPrefix === null) return false;
  const currentProvider = member.instanceId?.trim() || parseProviderPrefix(member.model) || null;
  if (currentProvider === null) return false;
  return targetPrefix.toLowerCase() !== currentProvider.toLowerCase();
}

export interface HotSwapModelGuardResult {
  readonly isWorking: boolean;
  readonly isCrossProvider: boolean;
  readonly requiresStopConfirmation: boolean;
}

/**
 * Determines whether hot-swapping `member` to `targetModel` requires explicit `stopIfWorking`
 * confirmation. Working members switching models — especially across providers — require
 * interrupting the active turn before applying the model swap.
 */
export function evaluateHotSwapModelGuard(
  member: Pick<AgySwarmMember, "state" | "instanceId" | "model">,
  targetModel: string,
): HotSwapModelGuardResult {
  const isWorking = member.state === "working";
  const isCrossProvider = isCrossProviderModelSwitch(member, targetModel);
  return {
    isWorking,
    isCrossProvider,
    requiresStopConfirmation: isWorking && isCrossProvider,
  };
}

/** Detects server errors asking for explicit `stopIfWorking: true` confirmation. */
export function isStopIfWorkingRequiredError(message: string | null | undefined): boolean {
  if (!message) return false;
  return /stopIfWorking|while it is working/iu.test(message);
}

/** Detects dirty worktree errors when retiring a worker without `force: true`. */
export function isDirtyWorktreeError(message: string | null | undefined): boolean {
  if (!message) return false;
  return /dirty|uncommitted|unmerged|force/iu.test(message);
}

/** Deduplicates and merges live snapshot posts with older paginated posts sorted by `seq` ascending. */
export function mergeBoardPosts(
  livePosts: ReadonlyArray<AgySwarmPost>,
  olderPosts: ReadonlyArray<AgySwarmPost>,
): AgySwarmPost[] {
  const bySeq = new Map<number, AgySwarmPost>();
  for (const post of olderPosts) {
    bySeq.set(post.seq, post);
  }
  for (const post of livePosts) {
    bySeq.set(post.seq, post);
  }
  return [...bySeq.values()].sort((a, b) => a.seq - b.seq);
}

/** Filters board posts by optional channel (`"*"` for all) and system/brief visibility. */
export function filterBoardPosts(
  posts: ReadonlyArray<AgySwarmPost>,
  channel: string,
  includeSystem: boolean,
): AgySwarmPost[] {
  return posts.filter((post) => {
    if (channel !== "*" && post.channel !== channel) return false;
    if (!includeSystem && (post.kind === "system" || post.kind === "brief")) return false;
    return true;
  });
}

/** Computes ordered channel list guaranteeing `"main"` is first and unknown post channels are kept. */
export function resolveBoardChannels(
  channels: ReadonlyArray<AgySwarmChannel>,
  posts: ReadonlyArray<AgySwarmPost>,
): ReadonlyArray<AgySwarmChannel> {
  const byName = new Map<string, AgySwarmChannel>();
  for (const ch of channels) {
    byName.set(ch.name, ch);
  }
  if (!byName.has("main")) {
    byName.set("main", { name: "main", topic: "", createdBy: "coordinator", archived: false });
  }
  for (const post of posts) {
    if (!byName.has(post.channel)) {
      byName.set(post.channel, {
        name: post.channel,
        topic: "",
        createdBy: post.from,
        archived: false,
      });
    }
  }
  const list = [...byName.values()];
  list.sort((a, b) => {
    if (a.name === "main") return -1;
    if (b.name === "main") return 1;
    if (a.archived !== b.archived) return a.archived ? 1 : -1;
    return a.name.localeCompare(b.name);
  });
  return list;
}

/** Returns the oldest seq currently held across live + older posts, or null if empty. */
export function oldestLoadedPostSeq(
  swarm: AgySwarmSnapshot,
  olderPosts: ReadonlyArray<AgySwarmPost>,
): number | null {
  let minSeq: number | null =
    swarm.oldestIncludedSeq !== undefined ? swarm.oldestIncludedSeq : null;
  for (const post of swarm.posts) {
    if (minSeq === null || post.seq < minSeq) minSeq = post.seq;
  }
  for (const post of olderPosts) {
    if (minSeq === null || post.seq < minSeq) minSeq = post.seq;
  }
  return minSeq;
}

/** Whether there are older posts on the server that can be fetched via `loadPosts`. */
export function hasOlderBoardPosts(
  swarm: AgySwarmSnapshot,
  olderPosts: ReadonlyArray<AgySwarmPost>,
  serverHasMoreHint: boolean | null,
): boolean {
  if (serverHasMoreHint === false) return false;
  const oldest = oldestLoadedPostSeq(swarm, olderPosts);
  if (oldest !== null && oldest > 1) return true;
  if (swarm.totalPostCount !== undefined) {
    const mergedCount = mergeBoardPosts(swarm.posts, olderPosts).length;
    return mergedCount < swarm.totalPostCount;
  }
  return serverHasMoreHint === true;
}

export type WorktreePreviewStatus = "clean" | "conflict" | "dirty" | "error" | "no_commits";

export function classifyWorktreePreviewItem(
  item: AgySwarmWorktreePreviewItem,
): WorktreePreviewStatus {
  if (item.error && item.error.trim().length > 0) return "error";
  if (item.conflicts.length > 0) return "conflict";
  if (item.dirty || item.dirtyFiles.length > 0 || item.coordinatorDirty) return "dirty";
  if (item.aheadCommits === 0 && item.diffStat.filesChanged === 0) return "no_commits";
  return item.clean ? "clean" : "conflict";
}

export interface WorktreePreviewSummary {
  readonly total: number;
  readonly cleanCount: number;
  readonly conflictCount: number;
  readonly dirtyCount: number;
  readonly errorCount: number;
  readonly noCommitsCount: number;
  readonly cleanLandableNames: ReadonlyArray<string>;
}

export function summarizeWorktreePreview(
  preview: AgySwarmWorktreePreviewResult | null,
): WorktreePreviewSummary {
  if (!preview) {
    return {
      total: 0,
      cleanCount: 0,
      conflictCount: 0,
      dirtyCount: 0,
      errorCount: 0,
      noCommitsCount: 0,
      cleanLandableNames: [],
    };
  }
  let cleanCount = 0;
  let conflictCount = 0;
  let dirtyCount = 0;
  let errorCount = 0;
  let noCommitsCount = 0;
  const cleanLandableNames: string[] = [];

  for (const item of preview.items) {
    const status = classifyWorktreePreviewItem(item);
    switch (status) {
      case "clean":
        cleanCount += 1;
        if (!preview.coordinatorDirty) {
          cleanLandableNames.push(item.name);
        }
        break;
      case "conflict":
        conflictCount += 1;
        break;
      case "dirty":
        dirtyCount += 1;
        break;
      case "error":
        errorCount += 1;
        break;
      case "no_commits":
        noCommitsCount += 1;
        break;
    }
  }

  return {
    total: preview.items.length,
    cleanCount,
    conflictCount,
    dirtyCount,
    errorCount,
    noCommitsCount,
    cleanLandableNames,
  };
}

export function isValidLandStrategy(value: string): value is AgySwarmLandStrategy {
  return (AGY_SWARM_LAND_STRATEGIES as ReadonlyArray<string>).includes(value);
}

const MEMBER_NAME_PATTERN = /^[a-z0-9][a-z0-9_-]*$/u;

export function isReservedSwarmMemberName(name: string): boolean {
  const normalized = name.trim().toLowerCase();
  return (
    normalized === "all" || normalized === "coordinator" || normalized.startsWith("coordinator-")
  );
}

export function isValidSwarmMemberName(name: string): boolean {
  const trimmed = name.trim();
  return (
    trimmed.length >= 1 &&
    trimmed.length <= 24 &&
    MEMBER_NAME_PATTERN.test(trimmed) &&
    !isReservedSwarmMemberName(trimmed)
  );
}

/** Suggests a valid, collision-free swarm member name from a bot name/handle. */
export function suggestRecruitMemberName(
  baseName: string,
  existingNames: ReadonlySet<string>,
): string {
  let slug = baseName
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/gu, "-")
    .replace(/^[^a-z0-9]+/u, "")
    .replace(/-+$/gu, "")
    .slice(0, 20);
  if (!slug || isReservedSwarmMemberName(slug)) {
    slug = "bot";
  }
  if (!existingNames.has(slug)) return slug;
  for (let index = 2; index < 1000; index += 1) {
    const suffix = `-${index}`;
    const candidate = `${slug.slice(0, Math.max(1, 24 - suffix.length))}${suffix}`;
    if (!existingNames.has(candidate) && !isReservedSwarmMemberName(candidate)) {
      return candidate;
    }
  }
  return `bot-${Date.now().toString().slice(-4)}`;
}

/** Whether the Overview should highlight the Consolidate Learnings CTA. */
export function shouldShowConsolidateLearnings(swarm: AgySwarmSnapshot): boolean {
  if (swarm.pendingConsolidationId !== undefined) return true;
  if (swarm.latestConsolidationId !== null && swarm.latestConsolidationId !== undefined)
    return true;
  if (swarm.originBotId !== null && swarm.originBotId !== undefined) return true;
  return swarm.members.some((member) => member.botId !== null && member.botId !== undefined);
}

export function parseBudgetPositiveInt(raw: string): number | undefined {
  const trimmed = raw.trim();
  if (trimmed.length === 0) return undefined;
  const parsed = Number(trimmed);
  if (!Number.isFinite(parsed) || parsed <= 0) return undefined;
  return Math.floor(parsed);
}

export function parseBudgetPositiveUsd(raw: string): number | undefined {
  const trimmed = raw.trim().replace(/^\$/u, "");
  if (trimmed.length === 0) return undefined;
  const parsed = Number(trimmed);
  if (!Number.isFinite(parsed) || parsed <= 0) return undefined;
  return Math.round(parsed * 100) / 100;
}

export interface SwarmBudgetFormDraft {
  readonly maxTokensPerRun: string;
  readonly maxTurnsPerRun: string;
  readonly maxDurationSec: string;
  readonly maxDailySpendUsd: string;
  readonly onExceed: NonNullable<AgyOperationalBudget["onExceed"]>;
  readonly resetExceeded: boolean;
}

export function buildSwarmBudgetUpdateInput(
  threadId: ThreadId,
  draft: SwarmBudgetFormDraft,
): AgySwarmUpdateBudgetsInput {
  const maxTokensPerRun = parseBudgetPositiveInt(draft.maxTokensPerRun);
  const maxTurnsPerRun = parseBudgetPositiveInt(draft.maxTurnsPerRun);
  const maxDurationSec = parseBudgetPositiveInt(draft.maxDurationSec);
  const maxDailySpendUsd = parseBudgetPositiveUsd(draft.maxDailySpendUsd);

  const hasAnyLimit =
    maxTokensPerRun !== undefined ||
    maxTurnsPerRun !== undefined ||
    maxDurationSec !== undefined ||
    maxDailySpendUsd !== undefined;

  const swarmBudget: AgyOperationalBudget | null = hasAnyLimit
    ? {
        maxTokensPerRun: maxTokensPerRun ?? null,
        maxTurnsPerRun: maxTurnsPerRun ?? null,
        maxDurationSec: maxDurationSec ?? null,
        maxDailyTokens: null,
        maxDailySpendUsd: maxDailySpendUsd ?? null,
        warningThresholdPct: 80,
        onExceed: draft.onExceed,
      }
    : null;

  return {
    threadId,
    swarm: swarmBudget,
    ...(draft.resetExceeded ? { resetExceeded: true } : {}),
  };
}

export function formatCompactTokens(tokens: number): string {
  if (!Number.isFinite(tokens) || tokens <= 0) return "0";
  if (tokens >= 1_000_000) return `${(tokens / 1_000_000).toFixed(1)}M`;
  if (tokens >= 1_000) return `${(tokens / 1_000).toFixed(1)}k`;
  return String(Math.round(tokens));
}

export function formatCostUsd(usd: number): string {
  if (!Number.isFinite(usd) || usd <= 0) return "$0.00";
  if (usd < 0.01) return `$${usd.toFixed(4)}`;
  return `$${usd.toFixed(2)}`;
}

export function formatDurationCompact(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds <= 0) return "0s";
  const s = Math.floor(seconds);
  if (s < 60) return `${s}s`;
  const mins = Math.floor(s / 60);
  const remS = s % 60;
  if (mins < 60) return remS > 0 ? `${mins}m ${remS}s` : `${mins}m`;
  const hours = Math.floor(mins / 60);
  const remM = mins % 60;
  return remM > 0 ? `${hours}h ${remM}m` : `${hours}h`;
}

export function extractSwarmCommandError<A, E>(
  result: AtomCommandResult<A, E>,
  fallback: string,
): string | null {
  if (result._tag !== "Failure") return null;
  const squashed = Cause.squash(result.cause);
  if (squashed instanceof Error && squashed.message.trim().length > 0) {
    return squashed.message;
  }
  return fallback;
}
