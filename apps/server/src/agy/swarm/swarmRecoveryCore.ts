// Pure Swarm v2 recovery, loop detection, budget evaluation, fallback candidate selection,
// durable checkpoint persistence (`agy_swarm_checkpoints`), and restart wake reconciliation.
// Kept separate from Tier-2 `AgySwarmRecoveryService` (`swarmRecovery.ts`) so `AgySwarm.ts`
// imports these helpers with zero circular module or DI dependencies.
import {
  type AgyBotBudgetStatus,
  type AgyFailoverTrigger,
  type AgyFallbackModelEntry,
  type AgyOperationalBudget,
  type AgySwarmTaskGraph,
  type ModelSelection,
  ThreadId,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";

import type * as AgyDatabase from "../AgyDatabase.ts";
import * as Board from "./swarmBoard.ts";

export interface ToolFailureSample {
  readonly memberName: string;
  readonly toolName: string;
  readonly errorSignature: string;
  readonly atMs: number;
}

export interface BehavioralLoopAlert {
  readonly kind: "tool-error-loop" | "message-repeat-loop";
  readonly key: string;
  readonly memberName: string;
  readonly count: number;
  readonly summary: string;
}

export interface PendingWakeCheckpoint {
  readonly memberName: string;
  readonly threadId: string;
  readonly sinceSeq: number;
}

export interface MemberBudgetUsageCheckpoint {
  readonly turns: number;
  readonly totalTokens: number;
  readonly estimatedCostUsd: number;
  readonly budgetStatus: AgyBotBudgetStatus;
}

export interface SwarmCheckpointRecord {
  readonly swarmId: string;
  readonly headSeq: number;
  readonly dag: AgySwarmTaskGraph | null;
  readonly pendingWakes: ReadonlyArray<PendingWakeCheckpoint>;
  readonly budgetUsage: Readonly<Record<string, MemberBudgetUsageCheckpoint>>;
  readonly updatedAt: string;
}

export interface RestartWakeTarget {
  readonly swarmId: string;
  readonly memberName: string;
  readonly threadId: ThreadId;
  readonly unreadWakeCount: number;
}

const DEFAULT_LOOP_THRESHOLD = 3;
const MESSAGE_REPEAT_SIMILARITY_THRESHOLD = 0.85;

function normalizeSignatureText(text: string): string {
  return text
    .toLowerCase()
    .replace(/#\d+/gu, "#n")
    .replace(/\b[0-9a-f]{7,40}\b/gu, "<hash>")
    .replace(/\b\d+\b/gu, "<num>")
    .replace(/[^a-z0-9\s/_.:-]+/gu, " ")
    .replace(/\s+/gu, " ")
    .trim()
    .slice(0, 200);
}

/** Token-level Jaccard similarity in [0, 1] used for near-duplicate board post detection. */
function textSimilarity(leftRaw: string, rightRaw: string): number {
  const left = normalizeSignatureText(leftRaw);
  const right = normalizeSignatureText(rightRaw);
  if (left.length === 0 && right.length === 0) return 1;
  if (left === right) return 1;
  const leftTokens = new Set(left.split(" ").filter((token) => token.length > 0));
  const rightTokens = new Set(right.split(" ").filter((token) => token.length > 0));
  if (leftTokens.size === 0 || rightTokens.size === 0) return 0;
  let intersection = 0;
  for (const token of leftTokens) {
    if (rightTokens.has(token)) intersection += 1;
  }
  const union = leftTokens.size + rightTokens.size - intersection;
  return union === 0 ? 0 : intersection / union;
}

/**
 * Pure behavioral detector: triggers `tool-error-loop` when a worker records `>= threshold`
 * (default 3) consecutive identical `(toolName, normalizedErrorSignature)` failures.
 */
export function detectToolErrorLoop(
  samples: ReadonlyArray<ToolFailureSample>,
  threshold = DEFAULT_LOOP_THRESHOLD,
): BehavioralLoopAlert | null {
  if (samples.length < threshold) return null;
  const tail = samples.slice(-threshold);
  const first = tail[0]!;
  const sig = normalizeSignatureText(first.errorSignature);
  const tool = first.toolName.trim().toLowerCase();
  const matchesAll = tail.every(
    (sample) =>
      sample.memberName === first.memberName &&
      sample.toolName.trim().toLowerCase() === tool &&
      normalizeSignatureText(sample.errorSignature) === sig,
  );
  if (!matchesAll) return null;
  let streak = 0;
  for (let i = samples.length - 1; i >= 0; i--) {
    const sample = samples[i]!;
    if (
      sample.memberName === first.memberName &&
      sample.toolName.trim().toLowerCase() === tool &&
      normalizeSignatureText(sample.errorSignature) === sig
    ) {
      streak += 1;
    } else {
      break;
    }
  }
  return {
    kind: "tool-error-loop",
    key: `tool-error-loop:${first.memberName}:${tool}:${sig.slice(0, 64)}`,
    memberName: first.memberName,
    count: streak,
    summary: `@${first.memberName} hit ${streak} consecutive identical "${first.toolName}" tool failures: ${first.errorSignature.slice(0, 140)}`,
  };
}

/**
 * Pure behavioral detector: triggers `message-repeat-loop` when a worker emits `>= threshold`
 * (default 3) consecutive near-identical board posts or hits `>= threshold` consecutive
 * zero-diff churn turns.
 */
export function detectMessageRepeatLoop(
  swarm: Pick<Board.StoredSwarm, "posts">,
  memberName: string,
  options?: {
    readonly threshold?: number | undefined;
    readonly similarityThreshold?: number | undefined;
    readonly zeroDiffTurns?: number | undefined;
  },
): BehavioralLoopAlert | null {
  const threshold = options?.threshold ?? DEFAULT_LOOP_THRESHOLD;
  const similarityThreshold = options?.similarityThreshold ?? MESSAGE_REPEAT_SIMILARITY_THRESHOLD;

  if ((options?.zeroDiffTurns ?? 0) >= threshold) {
    const count = options!.zeroDiffTurns!;
    return {
      kind: "message-repeat-loop",
      key: `message-repeat-loop:${memberName}:zero-diff:${count}`,
      memberName,
      count,
      summary: `@${memberName} completed ${count} consecutive turns with zero diff progress (churn loop).`,
    };
  }

  const memberPosts = swarm.posts.filter(
    (post) => post.from === memberName && post.kind === "post",
  );
  if (memberPosts.length < threshold) return null;

  const recent = memberPosts.slice(-threshold);
  const anchor = recent[recent.length - 1]!;
  const allSimilar = recent.every(
    (post) => textSimilarity(post.text, anchor.text) >= similarityThreshold,
  );
  if (!allSimilar) return null;

  let streak = 1;
  for (let i = memberPosts.length - 2; i >= 0; i--) {
    if (textSimilarity(memberPosts[i]!.text, anchor.text) >= similarityThreshold) {
      streak += 1;
    } else {
      break;
    }
  }

  return {
    kind: "message-repeat-loop",
    key: `message-repeat-loop:${memberName}:${anchor.seq}`,
    memberName,
    count: streak,
    summary: `@${memberName} posted ${streak} consecutive near-identical board messages (latest #${anchor.seq}).`,
  };
}

/** Lightweight deterministic USD cost estimate for Swarm member token usage. */
export function estimateSwarmMemberCostUsd(
  metrics:
    | Pick<
        Board.StoredMemberMetrics,
        "inputTokens" | "cachedInputTokens" | "outputTokens" | "reasoningTokens"
      >
    | undefined,
): number {
  if (metrics === undefined) return 0;
  const uncachedInput = Math.max(0, metrics.inputTokens - metrics.cachedInputTokens);
  const cost =
    (uncachedInput * 3 +
      metrics.cachedInputTokens * 0.3 +
      (metrics.outputTokens + metrics.reasoningTokens) * 15) /
    1_000_000;
  return Number(Math.max(0, cost).toFixed(4));
}

export function evaluateOperationalBudget(
  budget: AgyOperationalBudget | null | undefined,
  usage: {
    readonly tokens: number;
    readonly turns: number;
    readonly durationSec: number;
    readonly spendUsd: number;
  },
): { readonly status: AgyBotBudgetStatus; readonly reason: string | null } {
  if (budget == null) return { status: "ok", reason: null };
  const warnRatio = budget.warningThresholdPct / 100;
  let status: AgyBotBudgetStatus = "ok";
  let reason: string | null = null;

  const checkCap = (current: number, cap: number | null, label: string) => {
    if (cap === null || cap <= 0) return;
    if (current >= cap) {
      status = "exceeded";
      reason ??= `${label} cap reached (${current}/${cap}).`;
    } else if (status === "ok" && current / cap >= warnRatio) {
      status = "warning";
      reason ??= `${label} reached ${Math.round((current / cap) * 100)}% of cap (${current}/${cap}).`;
    }
  };

  checkCap(usage.tokens, budget.maxTokensPerRun, "Token");
  checkCap(usage.turns, budget.maxTurnsPerRun, "Turn");
  checkCap(usage.durationSec, budget.maxDurationSec, "Duration (sec)");
  checkCap(usage.tokens, budget.maxDailyTokens, "Daily token");
  checkCap(usage.spendUsd, budget.maxDailySpendUsd, "Daily spend ($)");

  return { status, reason };
}

export function modelSelectionKey(selection: Pick<ModelSelection, "instanceId" | "model">): string {
  return `${selection.instanceId}/${selection.model}`.toLowerCase();
}

export function memberCurrentModelKey(
  member: Pick<Board.StoredMember, "instanceId" | "model">,
): string {
  const inst = (member.instanceId ?? "").trim();
  const model = (member.model ?? "").trim();
  if (inst.length > 0 && model.toLowerCase().startsWith(`${inst.toLowerCase()}/`)) {
    return model.toLowerCase();
  }
  if (inst.length === 0 && model.includes("/")) {
    return model.toLowerCase();
  }
  return `${inst}/${model}`.toLowerCase();
}

export function selectNextMemberFallback(input: {
  readonly member: {
    readonly instanceId: string | null;
    readonly model: string | null;
    readonly fallbackModels?: ReadonlyArray<AgyFallbackModelEntry> | undefined;
    readonly failoverCount?: number | undefined;
  };
  readonly trigger: AgyFailoverTrigger;
  readonly attemptedKeys?: ReadonlySet<string> | undefined;
  readonly cooldownUntilByKey?: ReadonlyMap<string, number> | undefined;
  readonly nowMs?: number | undefined;
}): AgyFallbackModelEntry | null {
  const chain = input.member.fallbackModels;
  if (chain === undefined || chain.length === 0) return null;
  const currentKey = memberCurrentModelKey(input.member);
  const nowMs = input.nowMs ?? 0;

  for (const entry of chain) {
    if (!entry.triggerOn.includes(input.trigger)) continue;
    const key = modelSelectionKey(entry.selection);
    if (key === currentKey) continue;
    if (input.attemptedKeys?.has(key)) continue;
    const cooldownUntil = input.cooldownUntilByKey?.get(key);
    if (cooldownUntil !== undefined && cooldownUntil > nowMs) continue;
    return entry;
  }
  return null;
}

export function hasEligibleFallbackCandidate(
  member: Pick<Board.StoredMember, "instanceId" | "model" | "fallbackModels" | "failoverCount">,
  trigger: AgyFailoverTrigger | null,
  attemptedKeys?: ReadonlySet<string>,
): boolean {
  if (trigger === null) return false;
  const matchingKeys = new Set<string>();
  for (const entry of member.fallbackModels ?? []) {
    if (!entry.triggerOn.includes(trigger)) continue;
    matchingKeys.add(modelSelectionKey(entry.selection));
  }
  if (matchingKeys.size === 0) return false;

  const currentKey = memberCurrentModelKey(member);
  let remainingCount = 0;
  for (const key of matchingKeys) {
    if (key === currentKey) continue;
    if (attemptedKeys?.has(key)) continue;
    remainingCount += 1;
  }
  if (remainingCount === 0) return false;
  if (attemptedKeys === undefined && (member.failoverCount ?? 0) >= matchingKeys.size) {
    return false;
  }
  return true;
}

export function buildSwarmCheckpointRecord(
  swarm: Board.StoredSwarm,
  nowIso: string,
): SwarmCheckpointRecord {
  const pendingWakes: PendingWakeCheckpoint[] = [];
  const budgetUsage: Record<string, MemberBudgetUsageCheckpoint> = {};

  for (const member of swarm.members) {
    if (Board.isLive(member) && member.paused !== true && swarm.doneAt === null) {
      const deliveredFloor = Math.max(member.lastReadSeq, member.lastDeliveredWakeSeq ?? 0);
      const unread = Board.unreadWakePosts(swarm, member, deliveredFloor);
      if (unread.length > 0) {
        pendingWakes.push({
          memberName: member.name,
          threadId: member.threadId,
          sinceSeq: deliveredFloor,
        });
      }
    }
    budgetUsage[member.name] = {
      turns: member.metrics?.turns ?? 0,
      totalTokens: member.metrics?.totalTokens ?? 0,
      estimatedCostUsd: member.estimatedCostUsd ?? estimateSwarmMemberCostUsd(member.metrics),
      budgetStatus: member.budgetStatus ?? "ok",
    };
  }

  return {
    swarmId: swarm.id,
    headSeq: Board.head(swarm),
    dag: swarm.plan?.dag ?? null,
    pendingWakes,
    budgetUsage,
    updatedAt: nowIso,
  };
}

export function computeRestartWakePlan(
  swarms: ReadonlyArray<Board.StoredSwarm>,
  checkpointsBySwarmId?: ReadonlyMap<string, SwarmCheckpointRecord>,
): ReadonlyArray<RestartWakeTarget> {
  const targets: RestartWakeTarget[] = [];
  const seenThreads = new Set<string>();

  for (const swarm of swarms) {
    if (swarm.doneAt !== null) continue;
    const checkpoint = checkpointsBySwarmId?.get(swarm.id);
    const checkpointWakeByThread = new Map<string, PendingWakeCheckpoint>();
    for (const pw of checkpoint?.pendingWakes ?? []) {
      checkpointWakeByThread.set(pw.threadId, pw);
    }

    for (const member of swarm.members) {
      if (!Board.isLive(member) || member.paused === true) continue;
      if (seenThreads.has(member.threadId)) continue;

      const deliveredFloor = Math.max(member.lastReadSeq, member.lastDeliveredWakeSeq ?? 0);
      const unreadWakePosts = Board.unreadWakePosts(swarm, member, deliveredFloor);
      const cpWake = checkpointWakeByThread.get(member.threadId);

      if (unreadWakePosts.length > 0) {
        seenThreads.add(member.threadId);
        targets.push({
          swarmId: swarm.id,
          memberName: member.name,
          threadId: ThreadId.make(member.threadId),
          unreadWakeCount: unreadWakePosts.length,
        });
      } else if (
        cpWake !== undefined &&
        cpWake.sinceSeq >= deliveredFloor &&
        Board.head(swarm) > deliveredFloor &&
        Board.unreadWakePosts(swarm, member, cpWake.sinceSeq).length > 0
      ) {
        const count = Board.unreadWakePosts(swarm, member, cpWake.sinceSeq).length;
        seenThreads.add(member.threadId);
        targets.push({
          swarmId: swarm.id,
          memberName: member.name,
          threadId: ThreadId.make(member.threadId),
          unreadWakeCount: count,
        });
      }
    }
  }

  return targets;
}

interface SwarmCheckpointRow {
  readonly swarm_id: string;
  readonly head_seq: number;
  readonly dag_json: string | null;
  readonly pending_wakes_json: string;
  readonly budget_usage_json: string | null;
  readonly updated_at: string;
}

function decodeCheckpointRow(row: SwarmCheckpointRow): SwarmCheckpointRecord {
  let dag: AgySwarmTaskGraph | null = null;
  let pendingWakes: PendingWakeCheckpoint[] = [];
  let budgetUsage: Record<string, MemberBudgetUsageCheckpoint> = {};
  try {
    if (row.dag_json) dag = JSON.parse(row.dag_json) as AgySwarmTaskGraph;
  } catch {
    dag = null;
  }
  try {
    const parsed = JSON.parse(row.pending_wakes_json);
    if (Array.isArray(parsed)) pendingWakes = parsed as PendingWakeCheckpoint[];
  } catch {
    pendingWakes = [];
  }
  try {
    if (row.budget_usage_json) {
      budgetUsage = JSON.parse(row.budget_usage_json) as Record<
        string,
        MemberBudgetUsageCheckpoint
      >;
    }
  } catch {
    budgetUsage = {};
  }
  return {
    swarmId: row.swarm_id,
    headSeq: row.head_seq,
    dag,
    pendingWakes,
    budgetUsage,
    updatedAt: row.updated_at,
  };
}

function encodeCheckpointJson(record: SwarmCheckpointRecord): {
  readonly dagJson: string | null;
  readonly pendingWakesJson: string;
  readonly budgetUsageJson: string;
} {
  return {
    dagJson: record.dag === null ? null : JSON.stringify(record.dag),
    pendingWakesJson: JSON.stringify(record.pendingWakes),
    budgetUsageJson: JSON.stringify(record.budgetUsage),
  };
}

export const saveSwarmCheckpoint = Effect.fn("SwarmRecovery.saveCheckpoint")(function* (
  db: AgyDatabase.AgyDatabase["Service"],
  record: SwarmCheckpointRecord,
) {
  const { dagJson, pendingWakesJson, budgetUsageJson } = encodeCheckpointJson(record);
  yield* db.sql`
    INSERT INTO agy_swarm_checkpoints (
      swarm_id, head_seq, dag_json, pending_wakes_json, budget_usage_json, updated_at
    ) VALUES (
      ${record.swarmId},
      ${record.headSeq},
      ${dagJson},
      ${pendingWakesJson},
      ${budgetUsageJson},
      ${record.updatedAt}
    )
    ON CONFLICT(swarm_id) DO UPDATE SET
      head_seq = excluded.head_seq,
      dag_json = excluded.dag_json,
      pending_wakes_json = excluded.pending_wakes_json,
      budget_usage_json = excluded.budget_usage_json,
      updated_at = excluded.updated_at
  `;
});

export const loadSwarmCheckpoint = Effect.fn("SwarmRecovery.loadCheckpoint")(function* (
  db: AgyDatabase.AgyDatabase["Service"],
  swarmId: string,
) {
  const rows = yield* db.sql<SwarmCheckpointRow>`
    SELECT swarm_id, head_seq, dag_json, pending_wakes_json, budget_usage_json, updated_at
    FROM agy_swarm_checkpoints
    WHERE swarm_id = ${swarmId}
    LIMIT 1
  `;
  const row = rows[0];
  return row === undefined ? null : decodeCheckpointRow(row);
});

export const loadAllSwarmCheckpoints = Effect.fn("SwarmRecovery.loadAllCheckpoints")(function* (
  db: AgyDatabase.AgyDatabase["Service"],
) {
  const rows = yield* db.sql<SwarmCheckpointRow>`
    SELECT swarm_id, head_seq, dag_json, pending_wakes_json, budget_usage_json, updated_at
    FROM agy_swarm_checkpoints
  `;
  const map = new Map<string, SwarmCheckpointRecord>();
  for (const row of rows) {
    map.set(row.swarm_id, decodeCheckpointRow(row));
  }
  return map;
});

export const deleteSwarmCheckpoint = Effect.fn("SwarmRecovery.deleteCheckpoint")(function* (
  db: AgyDatabase.AgyDatabase["Service"],
  swarmId: string,
) {
  yield* db.sql`DELETE FROM agy_swarm_checkpoints WHERE swarm_id = ${swarmId}`;
});
