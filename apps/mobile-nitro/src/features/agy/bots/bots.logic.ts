import {
  AGY_AUTONOMY_APPROVAL_GATES,
  AGY_BOT_MEMORY_CATEGORIES,
  AGY_BUDGET_WARNING_MAX_PCT,
  AGY_BUDGET_WARNING_MIN_PCT,
  AGY_FAILOVER_COOLDOWN_DEFAULT_SEC,
  AGY_FAILOVER_COOLDOWN_MAX_SEC,
  AGY_FAILOVER_COOLDOWN_MIN_SEC,
  AGY_FAILOVER_TRIGGERS,
  AGY_FALLBACK_MODEL_CHAIN_MAX_LENGTH,
  BOT_HANDLE_PATTERN,
  type AgyAutonomyApprovalGate,
  type AgyBotAutonomyLevel,
  type AgyBotBudgetStatus,
  type AgyBotBudgetUsageSnapshot,
  type AgyBotExecutionStatus,
  type AgyBotMemoryCategory,
  type AgyBotPresenceState,
  type AgyBotProfileExtension,
  type AgyBotProfileUpdateInput,
  type AgyBotPrEventType,
  type AgyBotTriggerConfig,
  type AgyBotTriggerKind,
  type AgyBotTriggerUpsertInput,
  type AgyBudgetExceedAction,
  type AgyFailoverTrigger,
  type AgyFallbackModelEntry,
  type AgyWorkflowStep,
  type BotId,
  type ModelSelection,
  type ProjectId,
} from "@t3tools/contracts";
import { msg, type Msg } from "gt-i18n";

import { m } from "../../../i18n/messages.ts";
import {
  computeBudgetUtilization,
  summarizePresenceCounts,
  type ProjectedHiveBot,
  type UnifiedBotPresence,
} from "../../../state/agyBots.ts";

export type BotTone = "working" | "done" | "warning" | "danger" | "merged" | "muted";

export interface BotPresenceDescriptor {
  readonly state: AgyBotPresenceState;
  readonly label: string | Msg;
  readonly icon: string;
  readonly tone: BotTone;
}

export const BOT_PRESENCE_DESCRIPTORS: Record<AgyBotPresenceState, BotPresenceDescriptor> = {
  working: {
    state: "working",
    label: msg({ context: "bot presence state" })`Working`,
    icon: "bolt.circle",
    tone: "working",
  },
  thinking: {
    state: "thinking",
    label: msg({ context: "bot presence state" })`Thinking`,
    icon: "brain",
    tone: "merged",
  },
  running_routine: {
    state: "running_routine",
    label: msg({ context: "bot presence state" })`Running routine`,
    icon: "calendar.badge.clock",
    tone: "done",
  },
  waiting_approval: {
    state: "waiting_approval",
    label: msg({ context: "bot presence state" })`Needs you`,
    icon: "bell.badge",
    tone: "warning",
  },
  blocked: {
    state: "blocked",
    label: msg({ context: "bot presence state" })`Blocked`,
    icon: "exclamationmark.triangle",
    tone: "danger",
  },
  idle: {
    state: "idle",
    label: msg({ context: "bot presence state" })`Idle`,
    icon: "circle.dashed",
    tone: "muted",
  },
};

export const BOT_MEMORY_CATEGORY_LABELS: Record<AgyBotMemoryCategory, string | Msg> = {
  learned_fact: msg({ context: "bot memory category" })`Learned facts`,
  preference: msg({ context: "bot memory category" })`Preferences`,
  project_context: msg({ context: "bot memory category" })`Project context`,
  operational_history: msg({ context: "bot memory category" })`Operations`,
};

export const BOT_AUTONOMY_LEVEL_LABELS: Record<AgyBotAutonomyLevel, string | Msg> = {
  supervised: msg({ context: "bot autonomy level" })`Supervised`,
  balanced: msg({ context: "bot autonomy level" })`Balanced`,
  autonomous: msg({ context: "bot autonomy level" })`Autonomous`,
};

export const BOT_APPROVAL_GATE_LABELS: Record<AgyAutonomyApprovalGate, string | Msg> = {
  shell: msg({ context: "bot approval gate" })`Shell commands`,
  external_write: msg({ context: "bot approval gate" })`External writes`,
  browser_submit: msg({ context: "bot approval gate" })`Browser submits`,
  git_push: msg({ context: "bot approval gate" })`Git push`,
  bot_factory: msg({ context: "bot approval gate" })`Bot creation`,
};

export const BOT_FAILOVER_TRIGGER_LABELS: Record<AgyFailoverTrigger, string | Msg> = {
  usage_limit: msg({ context: "model failover trigger" })`Usage limit`,
  rate_limit: msg({ context: "model failover trigger" })`Rate limit`,
  transient_error: msg({ context: "model failover trigger" })`Transient error`,
};

export const BOT_BUDGET_EXCEED_LABELS: Record<AgyBudgetExceedAction, string | Msg> = {
  warn: msg({ context: "budget exceed action" })`Warn only`,
  pause_and_ask: msg({ context: "budget exceed action" })`Pause & ask`,
  stop: msg({ context: "budget exceed action" })`Stop run`,
};

export const BOT_TRIGGER_KIND_LABELS: Record<AgyBotTriggerKind, string | Msg> = {
  cron: msg({ context: "bot trigger kind" })`Cron schedule`,
  repo_change: msg({ context: "bot trigger kind" })`Repo change`,
  pr_event: msg({ context: "bot trigger kind" })`PR event`,
  bot_handoff: msg({ context: "bot trigger kind" })`Bot handoff`,
  swarm_completed: msg({ context: "bot trigger kind" })`Swarm completed`,
};

export const BOT_EXECUTION_STATUS_LABELS: Record<AgyBotExecutionStatus, string | Msg> = {
  running: msg({ context: "bot audit status" })`Running`,
  paused: msg({ context: "bot audit status" })`Paused`,
  completed: msg({ context: "bot audit status" })`Completed`,
  failed: msg({ context: "bot audit status" })`Failed`,
  cancelled: msg({ context: "bot audit status" })`Cancelled`,
  budget_stopped: msg({ context: "bot audit status" })`Budget stopped`,
};

export const BOT_MEMORY_CATEGORIES_LIST: ReadonlyArray<AgyBotMemoryCategory> =
  AGY_BOT_MEMORY_CATEGORIES;
export const BOT_APPROVAL_GATES_LIST: ReadonlyArray<AgyAutonomyApprovalGate> =
  AGY_AUTONOMY_APPROVAL_GATES;
export const BOT_FAILOVER_TRIGGERS_LIST: ReadonlyArray<AgyFailoverTrigger> = AGY_FAILOVER_TRIGGERS;

export function botExecutionStatusTone(status: AgyBotExecutionStatus): BotTone {
  switch (status) {
    case "running":
      return "working";
    case "completed":
      return "done";
    case "paused":
    case "budget_stopped":
      return "warning";
    case "failed":
      return "danger";
    case "cancelled":
      return "muted";
  }
}

export function budgetStatusTone(
  status: AgyBotBudgetStatus,
  highestPercent?: number | null,
): BotTone {
  if (status === "exceeded" || (highestPercent != null && highestPercent >= 100)) return "danger";
  if (status === "warning" || (highestPercent != null && highestPercent >= 80)) return "warning";
  return "done";
}

export function formatPresenceTaskPreview(presence: UnifiedBotPresence): string | null {
  if (presence.blockedReason && presence.blockedReason.trim().length > 0) {
    return presence.blockedReason.trim();
  }
  if (presence.currentTaskTitle && presence.currentTaskTitle.trim().length > 0) {
    const task = presence.currentTaskTitle.trim();
    const tool = presence.currentToolLabel?.trim();
    return tool && tool.length > 0 ? `${task} · ${tool}` : task;
  }
  if (presence.currentToolLabel && presence.currentToolLabel.trim().length > 0) {
    return presence.currentToolLabel.trim();
  }
  if (presence.activeRoutineName && presence.activeRoutineName.trim().length > 0) {
    return presence.activeRoutineName.trim();
  }
  return null;
}

export function formatCompactCount(value: number): string {
  if (!Number.isFinite(value) || value < 0) return "0";
  if (value >= 1_000_000) return `${(value / 1_000_000).toFixed(1)}M`;
  if (value >= 1_000) return `${(value / 1_000).toFixed(1)}k`;
  return String(Math.round(value));
}

export function formatDurationMs(durationMs: number | null | undefined): string {
  if (durationMs === null || durationMs === undefined || !Number.isFinite(durationMs)) return "-";
  if (durationMs < 1_000) return `${Math.max(0, Math.round(durationMs))}ms`;
  const totalSec = Math.round(durationMs / 1_000);
  if (totalSec < 60) return `${totalSec}s`;
  const mins = Math.floor(totalSec / 60);
  const secs = totalSec % 60;
  if (mins < 60) return secs > 0 ? `${mins}m ${secs}s` : `${mins}m`;
  const hours = Math.floor(mins / 60);
  const remMins = mins % 60;
  return remMins > 0 ? `${hours}h ${remMins}m` : `${hours}h`;
}

export function formatRelativeTimestamp(
  iso: string | null | undefined,
  nowMs = Date.now(),
): string {
  if (!iso) return "";
  const parsed = Date.parse(iso);
  if (!Number.isFinite(parsed)) return "";
  const deltaSec = Math.max(0, Math.floor((nowMs - parsed) / 1_000));
  if (deltaSec < 45) return "just now";
  const mins = Math.floor(deltaSec / 60);
  if (mins < 60) return `${mins}m ago`;
  const hours = Math.floor(mins / 60);
  if (hours < 24) return `${hours}h ago`;
  const days = Math.floor(hours / 24);
  return `${days}d ago`;
}

export function slugifyBotHandle(raw: string): string {
  const normalized = raw
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9-_]+/g, "-")
    .replace(/^[-_]+|[-_]+$/g, "")
    .slice(0, 32);
  if (normalized.length === 0) return "bot";
  return /^[a-z0-9]/.test(normalized) ? normalized : `b-${normalized}`.slice(0, 32);
}

export function isValidBotHandle(handle: string): boolean {
  return BOT_HANDLE_PATTERN.test(handle.trim());
}

export function moveChainItem<T>(
  items: ReadonlyArray<T>,
  index: number,
  delta: -1 | 1,
): ReadonlyArray<T> {
  const target = index + delta;
  if (index < 0 || index >= items.length || target < 0 || target >= items.length) {
    return items;
  }
  const next = [...items];
  const moved = next[index]!;
  next[index] = next[target]!;
  next[target] = moved;
  return next;
}

export function toggleFailoverTrigger(
  current: ReadonlyArray<AgyFailoverTrigger>,
  trigger: AgyFailoverTrigger,
): ReadonlyArray<AgyFailoverTrigger> {
  if (current.includes(trigger)) {
    const remaining = current.filter((entry) => entry !== trigger);
    return remaining.length > 0 ? remaining : [trigger];
  }
  return [...current, trigger];
}

export function toggleApprovalGate(
  current: ReadonlyArray<AgyAutonomyApprovalGate>,
  gate: AgyAutonomyApprovalGate,
): ReadonlyArray<AgyAutonomyApprovalGate> {
  return current.includes(gate) ? current.filter((entry) => entry !== gate) : [...current, gate];
}

export function appendFallbackModel(
  chain: ReadonlyArray<AgyFallbackModelEntry>,
  selection: ModelSelection,
  triggerOn: ReadonlyArray<AgyFailoverTrigger> = ["usage_limit", "rate_limit", "transient_error"],
): ReadonlyArray<AgyFallbackModelEntry> {
  if (chain.length >= AGY_FALLBACK_MODEL_CHAIN_MAX_LENGTH) return chain;
  const duplicate = chain.some(
    (entry) =>
      entry.selection.instanceId === selection.instanceId &&
      entry.selection.model === selection.model,
  );
  if (duplicate) return chain;
  return [...chain, { selection, triggerOn: [...triggerOn] }];
}

export function formatModelSelectionLabel(selection: ModelSelection | null | undefined): string {
  if (!selection) return m(msg("Default"));
  return selection.model;
}

export function formatToolScopesToText(
  scopes: Readonly<Record<string, ReadonlyArray<string>>>,
): string {
  return Object.entries(scopes)
    .filter(([app, tools]) => app.trim().length > 0 && tools.length > 0)
    .map(([app, tools]) => `${app.trim()}: ${tools.join(", ")}`)
    .join("\n");
}

export function parseToolScopesFromText(
  raw: string,
): Readonly<Record<string, ReadonlyArray<string>>> {
  const result: Record<string, ReadonlyArray<string>> = {};
  for (const line of raw.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (trimmed.length === 0) continue;
    const colon = trimmed.indexOf(":");
    if (colon <= 0) continue;
    const appKey = trimmed.slice(0, colon).trim().toLowerCase();
    const tools = trimmed
      .slice(colon + 1)
      .split(",")
      .map((part) => part.trim())
      .filter((part) => part.length > 0);
    if (appKey.length > 0 && tools.length > 0) {
      result[appKey] = [...new Set(tools)];
    }
  }
  return result;
}

export interface BotProfileV2Draft {
  readonly autoFailoverEnabled: boolean;
  readonly failoverCooldownSec: string;
  readonly fallbackModelChain: ReadonlyArray<AgyFallbackModelEntry>;
  readonly maxTokensPerRun: string;
  readonly maxTurnsPerRun: string;
  readonly maxDurationSec: string;
  readonly maxDailyTokens: string;
  readonly maxDailySpendUsd: string;
  readonly warningThresholdPct: string;
  readonly onExceed: AgyBudgetExceedAction;
  readonly autonomyLevel: AgyBotAutonomyLevel;
  readonly requireApprovalFor: ReadonlyArray<AgyAutonomyApprovalGate>;
  readonly allowedToolScopesText: string;
}

export const DEFAULT_BUDGET_WARNING_PCT = 80;

export function createProfileV2Draft(profile: AgyBotProfileExtension | null): BotProfileV2Draft {
  return {
    autoFailoverEnabled: profile?.autoFailoverEnabled ?? false,
    failoverCooldownSec: String(profile?.failoverCooldownSec ?? AGY_FAILOVER_COOLDOWN_DEFAULT_SEC),
    fallbackModelChain: profile?.fallbackModelChain ?? [],
    maxTokensPerRun:
      profile?.budget.maxTokensPerRun != null ? String(profile.budget.maxTokensPerRun) : "",
    maxTurnsPerRun:
      profile?.budget.maxTurnsPerRun != null ? String(profile.budget.maxTurnsPerRun) : "",
    maxDurationSec:
      profile?.budget.maxDurationSec != null ? String(profile.budget.maxDurationSec) : "",
    maxDailyTokens:
      profile?.budget.maxDailyTokens != null ? String(profile.budget.maxDailyTokens) : "",
    maxDailySpendUsd:
      profile?.budget.maxDailySpendUsd != null ? String(profile.budget.maxDailySpendUsd) : "",
    warningThresholdPct: String(profile?.budget.warningThresholdPct ?? DEFAULT_BUDGET_WARNING_PCT),
    onExceed: profile?.budget.onExceed ?? "pause_and_ask",
    autonomyLevel: profile?.autonomyPolicy.level ?? "balanced",
    requireApprovalFor: profile?.autonomyPolicy.requireApprovalFor ?? [
      "external_write",
      "browser_submit",
      "git_push",
      "bot_factory",
    ],
    allowedToolScopesText: formatToolScopesToText(profile?.autonomyPolicy.allowedToolScopes ?? {}),
  };
}

function parseOptionalPositiveInt(raw: string): number | null | "invalid" {
  const trimmed = raw.trim();
  if (trimmed.length === 0) return null;
  if (!/^\d+$/.test(trimmed)) return "invalid";
  const parsed = Number.parseInt(trimmed, 10);
  return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : "invalid";
}

function parseOptionalPositiveFloat(raw: string): number | null | "invalid" {
  const trimmed = raw.trim();
  if (trimmed.length === 0) return null;
  const parsed = Number(trimmed);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : "invalid";
}

function parseBoundedInt(
  raw: string,
  min: number,
  max: number,
  fallback: number,
): number | "invalid" {
  const trimmed = raw.trim();
  if (trimmed.length === 0) return fallback;
  if (!/^\d+$/.test(trimmed)) return "invalid";
  const parsed = Number.parseInt(trimmed, 10);
  return Number.isSafeInteger(parsed) && parsed >= min && parsed <= max ? parsed : "invalid";
}

export type ParsedProfileV2Result =
  | { readonly ok: true; readonly payload: Omit<AgyBotProfileUpdateInput, "botId"> }
  | { readonly ok: false; readonly error: string };

export function parseProfileV2Draft(draft: BotProfileV2Draft): ParsedProfileV2Result {
  const cooldown = parseBoundedInt(
    draft.failoverCooldownSec,
    AGY_FAILOVER_COOLDOWN_MIN_SEC,
    AGY_FAILOVER_COOLDOWN_MAX_SEC,
    AGY_FAILOVER_COOLDOWN_DEFAULT_SEC,
  );
  if (cooldown === "invalid") {
    return {
      ok: false,
      error: m(
        msg`Failover cooldown must be between ${{ min: AGY_FAILOVER_COOLDOWN_MIN_SEC }} and ${{ max: AGY_FAILOVER_COOLDOWN_MAX_SEC }} seconds.`,
      ),
    };
  }
  const maxTokensPerRun = parseOptionalPositiveInt(draft.maxTokensPerRun);
  const maxTurnsPerRun = parseOptionalPositiveInt(draft.maxTurnsPerRun);
  const maxDurationSec = parseOptionalPositiveInt(draft.maxDurationSec);
  const maxDailyTokens = parseOptionalPositiveInt(draft.maxDailyTokens);
  const maxDailySpendUsd = parseOptionalPositiveFloat(draft.maxDailySpendUsd);
  if (
    maxTokensPerRun === "invalid" ||
    maxTurnsPerRun === "invalid" ||
    maxDurationSec === "invalid" ||
    maxDailyTokens === "invalid" ||
    maxDailySpendUsd === "invalid"
  ) {
    return {
      ok: false,
      error: m(msg("Budget caps must be positive numbers (or blank for unlimited).")),
    };
  }
  const warningThresholdPct = parseBoundedInt(
    draft.warningThresholdPct,
    AGY_BUDGET_WARNING_MIN_PCT,
    AGY_BUDGET_WARNING_MAX_PCT,
    DEFAULT_BUDGET_WARNING_PCT,
  );
  if (warningThresholdPct === "invalid") {
    return {
      ok: false,
      error: m(
        msg`Warning threshold must be between ${{ min: AGY_BUDGET_WARNING_MIN_PCT }}% and ${{ max: AGY_BUDGET_WARNING_MAX_PCT }}%.`,
      ),
    };
  }
  return {
    ok: true,
    payload: {
      autoFailoverEnabled: draft.autoFailoverEnabled,
      failoverCooldownSec: cooldown,
      fallbackModelChain: draft.fallbackModelChain.slice(0, AGY_FALLBACK_MODEL_CHAIN_MAX_LENGTH),
      budget: {
        maxTokensPerRun,
        maxTurnsPerRun,
        maxDurationSec,
        maxDailyTokens,
        maxDailySpendUsd,
        warningThresholdPct,
        onExceed: draft.onExceed,
      },
      autonomyPolicy: {
        level: draft.autonomyLevel,
        requireApprovalFor: [...draft.requireApprovalFor],
        allowedToolScopes: parseToolScopesFromText(draft.allowedToolScopesText),
      },
    },
  };
}

export function formatBudgetSummaryLine(
  profile: AgyBotProfileExtension | null,
  usage: AgyBotBudgetUsageSnapshot | null,
): { readonly headline: string; readonly tone: BotTone; readonly highestPct: number | null } {
  if (!profile || !usage) {
    return { headline: m(msg("No budget limits configured")), tone: "muted", highestPct: null };
  }
  const summary = computeBudgetUtilization(profile.budget, usage);
  const highestPct = summary.maxPercent;
  const tone = budgetStatusTone(summary.status, highestPct);
  if (highestPct === null) {
    return {
      headline: m(
        msg`${{ tokens: formatCompactCount(usage.dailyTokensUsed) }} tokens today · $${{ spend: usage.dailySpendUsd.toFixed(2) }}`,
      ),
      tone: "muted",
      highestPct: null,
    };
  }
  return {
    headline: m(
      msg`${{ pct: highestPct }}% of limit · ${{ tokens: formatCompactCount(usage.dailyTokensUsed) }} tokens today`,
    ),
    tone,
    highestPct,
  };
}

export interface SimpleDiffLine {
  readonly key: string;
  readonly kind: "context" | "added" | "removed";
  readonly text: string;
}

/** Compact line-based diff preview between two playbook versions. */
export function computeSimpleLineDiff(
  previousText: string,
  nextText: string,
  maxLines = 40,
): ReadonlyArray<SimpleDiffLine> {
  const prevLines = previousText.split(/\r?\n/);
  const nextLines = nextText.split(/\r?\n/);
  const prevSet = new Set(prevLines);
  const nextSet = new Set(nextLines);
  const out: SimpleDiffLine[] = [];
  const seen = new Map<string, number>();
  const pushLine = (kind: SimpleDiffLine["kind"], text: string) => {
    const base = `${kind}:${text}`;
    const count = (seen.get(base) ?? 0) + 1;
    seen.set(base, count);
    out.push({ key: `${base}#${count}`, kind, text });
  };

  for (const line of prevLines) {
    if (!nextSet.has(line)) {
      pushLine("removed", line);
    }
  }
  for (const line of nextLines) {
    if (!prevSet.has(line)) {
      pushLine("added", line);
    } else if (out.length < maxLines) {
      pushLine("context", line);
    }
  }
  return out.slice(0, maxLines);
}

export function reorderWorkflowSteps(
  steps: ReadonlyArray<AgyWorkflowStep>,
  index: number,
  delta: -1 | 1,
): ReadonlyArray<AgyWorkflowStep> {
  return moveChainItem(steps, index, delta);
}

export function toggleWorkflowStepEnabled(
  steps: ReadonlyArray<AgyWorkflowStep>,
  stepId: string,
): ReadonlyArray<AgyWorkflowStep> {
  return steps.map((step) => (step.stepId === stepId ? { ...step, enabled: !step.enabled } : step));
}

export function updateWorkflowStepLabel(
  steps: ReadonlyArray<AgyWorkflowStep>,
  stepId: string,
  label: string,
): ReadonlyArray<AgyWorkflowStep> {
  const trimmed = label.trim();
  if (trimmed.length === 0) return steps;
  return steps.map((step) => (step.stepId === stepId ? { ...step, label: trimmed } : step));
}

export interface BotTriggerDraft {
  readonly id?: string;
  readonly name: string;
  readonly enabled: boolean;
  readonly kind: AgyBotTriggerKind;
  readonly prompt: string;
  readonly playbookSlug: string;
  readonly cronExpression: string;
  readonly cronTimezone: string;
  readonly projectId: string;
  readonly branchPattern: string;
  readonly pathGlobsText: string;
  readonly prEvents: ReadonlyArray<AgyBotPrEventType>;
  readonly tagFilter: string;
  readonly onlyWhenParticipating: boolean;
  readonly originBotOnly: boolean;
}

export function createDefaultTriggerDraft(): BotTriggerDraft {
  return {
    name: "",
    enabled: true,
    kind: "cron",
    prompt: "",
    playbookSlug: "",
    cronExpression: "0 9 * * 1-5",
    cronTimezone: "UTC",
    projectId: "",
    branchPattern: "main",
    pathGlobsText: "",
    prEvents: ["opened", "checks_failed"],
    tagFilter: "",
    onlyWhenParticipating: true,
    originBotOnly: false,
  };
}

export type TriggerDraftResult =
  | { readonly ok: true; readonly payload: AgyBotTriggerUpsertInput }
  | { readonly ok: false; readonly error: string };

export function buildTriggerUpsertPayload(
  botId: BotId,
  draft: BotTriggerDraft,
): TriggerDraftResult {
  const name = draft.name.trim();
  const prompt = draft.prompt.trim();
  if (name.length === 0) return { ok: false, error: m(msg("Trigger name is required.")) };
  if (prompt.length === 0) return { ok: false, error: m(msg("Trigger prompt is required.")) };

  let config: AgyBotTriggerConfig;
  switch (draft.kind) {
    case "cron": {
      const expression = draft.cronExpression.trim();
      const timezone = draft.cronTimezone.trim() || "UTC";
      if (expression.length === 0) {
        return { ok: false, error: m(msg("Cron expression is required.")) };
      }
      config = { kind: "cron", expression, timezone, misfire: "skip" };
      break;
    }
    case "repo_change": {
      const projectId = draft.projectId.trim();
      if (projectId.length === 0) {
        return { ok: false, error: m(msg("Project ID is required for repo change triggers.")) };
      }
      const globs = draft.pathGlobsText
        .split(",")
        .map((part) => part.trim())
        .filter((part) => part.length > 0);
      config = {
        kind: "repo_change",
        projectId: projectId as ProjectId,
        ...(draft.branchPattern.trim().length > 0
          ? { branchPattern: draft.branchPattern.trim() }
          : {}),
        pathGlobs: globs,
        debounceSec: 30,
      };
      break;
    }
    case "pr_event": {
      const projectId = draft.projectId.trim();
      if (projectId.length === 0) {
        return { ok: false, error: m(msg("Project ID is required for PR event triggers.")) };
      }
      const events =
        draft.prEvents.length > 0 ? [...draft.prEvents] : (["opened"] as AgyBotPrEventType[]);
      config = {
        kind: "pr_event",
        projectId: projectId as ProjectId,
        events,
      };
      break;
    }
    case "bot_handoff": {
      const tagFilter = draft.tagFilter.trim();
      config = {
        kind: "bot_handoff",
        ...(tagFilter.length > 0 ? { tagFilter } : {}),
      };
      break;
    }
    case "swarm_completed":
      config = {
        kind: "swarm_completed",
        onlyWhenParticipating: draft.onlyWhenParticipating,
        originBotOnly: draft.originBotOnly,
      };
      break;
  }

  const slug = draft.playbookSlug.trim();
  return {
    ok: true,
    payload: {
      ...(draft.id ? { id: draft.id } : {}),
      botId,
      name,
      enabled: draft.enabled,
      kind: draft.kind,
      prompt,
      ...(slug.length > 0 ? { playbookSlug: slug } : { playbookSlug: null }),
      config,
    },
  };
}

export function summarizeBotHiveStats(bots: ReadonlyArray<ProjectedHiveBot>) {
  const counts = summarizePresenceCounts(bots);
  return {
    total: bots.length,
    active: counts.active,
    needsAttention: counts.attention,
    idle: counts.byState.idle,
    counts,
  };
}
