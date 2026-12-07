// Fork: Swarm Bot's pure rules, delegating presence/sorting/budget selectors to shared client-runtime.
import {
  botThreadOwners,
  computeBudgetUtilization,
  presenceStateToLegacyActivity,
  resolveUnifiedBotPresence,
  sortHiveBots,
  summarizePresenceCounts,
  threadOwnerKey,
  threadsOwnedByBot,
  withUnifiedBotPresence,
  type AgyBotPresenceCounts,
  type AgyBudgetDimension,
  type AgyBudgetUtilizationSummary,
  type UnifiedBotFallbackThread,
  type UnifiedBotOwnedThread,
  type UnifiedBotOwner,
  type UnifiedBotPresence,
} from "@t3tools/client-runtime/agy/selectors";
import {
  AGY_BUDGET_WARNING_MAX_PCT,
  AGY_BUDGET_WARNING_MIN_PCT,
  AGY_FAILOVER_COOLDOWN_MAX_SEC,
  AGY_FAILOVER_COOLDOWN_MIN_SEC,
  BOT_HANDLE_PATTERN,
  type AgyAutonomyApprovalGate,
  type AgyBotAutonomyLevel,
  type AgyBotAutonomyPolicy,
  type AgyBotBudgetStatus,
  type AgyBotBudgetUsageSnapshot,
  type AgyBotMemoryCategory,
  type AgyBotMemorySource,
  type AgyBotPresenceState,
  type AgyBudgetExceedAction,
  type AgyFailoverTrigger,
  type AgyFallbackModelEntry,
  type AgyOperationalBudget,
  type BotBeeArchetype,
  type BotBeeWingTint,
  type BotConnectedAppCatalogEntryContract,
  type BotConnectedAppScopeContract,
  type BotConnectedAppStatusContract,
  type BotSummary,
  type EnvironmentId,
  type ModelSelection,
  type RuntimeMode,
  type ServerConfig,
} from "@t3tools/contracts";
import type { BotActivityStatus } from "@t3tools/shared/beePersonality";
import { msg, part, plural, type Msg } from "gt-react-native";

import { m, type MessageResolver } from "../../i18n/messages";
import { RUNTIME_MODE_CHOICES } from "../threads/thread-settings-options";

export {
  botThreadOwners,
  computeBudgetUtilization,
  presenceStateToLegacyActivity,
  resolveUnifiedBotPresence,
  sortHiveBots,
  summarizePresenceCounts,
  threadOwnerKey,
  threadsOwnedByBot,
  withUnifiedBotPresence,
  type AgyBotPresenceCounts,
  type AgyBudgetDimension,
  type AgyBudgetUtilizationSummary,
  type UnifiedBotFallbackThread,
  type UnifiedBotOwnedThread,
  type UnifiedBotOwner,
  type UnifiedBotPresence,
};

export interface MobileBotActivity {
  readonly activity: BotActivityStatus;
  readonly pendingApprovalsCount: number;
  readonly pendingQuestionsCount: number;
  readonly activeThreadsCount: number;
}

export type MobileBotWithPresence = BotSummary & {
  readonly environmentId: EnvironmentId;
  readonly presence: UnifiedBotPresence;
};

/** The handle a name suggests: lowercase, dashes for gaps, at most 32 characters. */
export function slugifyBotHandle(name: string): string {
  return name
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 32)
    .replace(/-+$/g, "");
}

export function isValidBotHandle(handle: string): boolean {
  return BOT_HANDLE_PATTERN.test(handle);
}

/** Up to two initials from a name, for a monogram cell. */
export function botMonogram(name: string): string {
  const words = name.trim().split(/\s+/).filter(Boolean);
  if (words.length === 0) return "B";
  const letters = words.length === 1 ? words[0]!.slice(0, 2) : `${words[0]![0]}${words[1]![0]}`;
  return letters.toUpperCase();
}

export const BOT_PRESENCE_STATE_LABELS: Readonly<Record<AgyBotPresenceState, string | Msg>> = {
  working: msg({ context: "bot presence state" })`Working`,
  thinking: msg({ context: "bot presence state" })`Thinking`,
  running_routine: msg({ context: "bot presence state" })`Routine`,
  waiting_approval: msg({ context: "bot presence state" })`Needs you`,
  blocked: msg({ context: "bot presence state" })`Blocked`,
  idle: msg({ context: "bot presence state, resting" })`Idle`,
};

export const BOT_BUDGET_STATUS_LABELS: Readonly<Record<AgyBotBudgetStatus, string | Msg>> = {
  ok: msg({ context: "bot budget health" })`Budget OK`,
  warning: msg({ context: "bot budget health" })`Budget warning`,
  exceeded: msg({ context: "bot budget health" })`Budget exceeded`,
};

export const BOT_FAILOVER_TRIGGER_LABELS: Readonly<Record<AgyFailoverTrigger, string | Msg>> = {
  usage_limit: msg({ context: "model failover trigger" })`Usage limit`,
  rate_limit: msg({ context: "model failover trigger" })`Rate limit`,
  transient_error: msg({ context: "model failover trigger" })`Transient error`,
};

export const BOT_BUDGET_EXCEED_LABELS: Readonly<Record<AgyBudgetExceedAction, string | Msg>> = {
  warn: msg({ context: "budget exceed policy" })`Warn only`,
  pause_and_ask: msg({ context: "budget exceed policy" })`Pause & ask`,
  stop: msg({ context: "budget exceed policy" })`Stop run`,
};

export const BOT_AUTONOMY_LEVEL_LABELS: Readonly<Record<AgyBotAutonomyLevel, string | Msg>> = {
  supervised: msg({ context: "bot autonomy level" })`Supervised`,
  balanced: msg({ context: "bot autonomy level" })`Balanced`,
  autonomous: msg({ context: "bot autonomy level" })`Autonomous`,
};

export const BOT_AUTONOMY_LEVEL_DESCRIPTIONS: Readonly<Record<AgyBotAutonomyLevel, string | Msg>> =
  {
    supervised: msg`Asks before risky actions, writes, and external changes.`,
    balanced: msg`Runs routine work freely while gating external or destructive steps.`,
    autonomous: msg`Executes end-to-end within configured budgets and approval gates.`,
  };

export const BOT_APPROVAL_GATE_LABELS: Readonly<Record<AgyAutonomyApprovalGate, string | Msg>> = {
  shell: msg({ context: "approval gate" })`Shell commands`,
  external_write: msg({ context: "approval gate" })`External writes`,
  browser_submit: msg({ context: "approval gate" })`Browser submits`,
  git_push: msg({ context: "approval gate" })`Git push`,
  bot_factory: msg({ context: "approval gate" })`Bot creation`,
};

export const BOT_MEMORY_CATEGORY_LABELS: Readonly<Record<AgyBotMemoryCategory, string | Msg>> = {
  learned_fact: msg({ context: "structured bot memory category" })`Learned facts`,
  preference: msg({ context: "structured bot memory category" })`Preferences`,
  project_context: msg({ context: "structured bot memory category" })`Project context`,
  operational_history: msg({ context: "structured bot memory category" })`History`,
};

export const BOT_MEMORY_SOURCE_LABELS: Readonly<Record<AgyBotMemorySource, string | Msg>> = {
  user: msg({ context: "structured bot memory origin" })`User`,
  bot_run: msg({ context: "structured bot memory origin" })`Bot run`,
  swarm_distill: msg({ context: "structured bot memory origin" })`Swarm`,
  archetype: msg({ context: "structured bot memory origin" })`Archetype`,
  migrated_markdown: msg({ context: "structured bot memory origin" })`MEMORY.md`,
};

/** Legacy status formatter kept for compatibility with activity-only callers. */
export function botStatusLine(
  bot: Pick<BotSummary, "archivedAt"> &
    Pick<MobileBotActivity, "activity" | "pendingApprovalsCount" | "pendingQuestionsCount"> & {
      readonly activeThreadsCount?: number;
      readonly unreadCount?: number;
    },
  resolve: MessageResolver = m,
): string {
  if (bot.archivedAt !== null) return resolve(msg({ context: "bot state" })`Archived`);
  const activeThreadsCount = bot.activeThreadsCount ?? 0;
  const unreadCount = bot.unreadCount ?? 0;
  switch (bot.activity) {
    case "needs_approval":
      return resolve(
        msg`${plural({ count: Math.max(1, bot.pendingApprovalsCount) }, { "=1": "Needs your approval", other: part`Needs your approval on ${{ count: Math.max(1, bot.pendingApprovalsCount) }} requests` })}`,
      );
    case "needs_input":
      return resolve(
        msg`${plural({ count: Math.max(1, bot.pendingQuestionsCount) }, { "=1": "Has a question for you", other: part`Has ${{ count: Math.max(1, bot.pendingQuestionsCount) }} questions for you` })}`,
      );
    case "working":
      return activeThreadsCount > 1
        ? resolve(msg`Working in ${{ count: activeThreadsCount }} threads`)
        : resolve(msg({ context: "bot state" })`Working`);
    case "error":
      return resolve(msg({ context: "bot state" })`Stopped on an error`);
    case "idle":
      return unreadCount > 0
        ? resolve(
            msg`${plural({ count: unreadCount }, { one: part`${{ count: unreadCount }} update`, other: part`${{ count: unreadCount }} updates` })}`,
          )
        : resolve(msg({ context: "bot state, nothing to do" })`Resting`);
  }
}

/** Unified 6-state presence status headline for hive rows and bot headers. */
export function botPresenceStatusLine(
  bot: Pick<BotSummary, "archivedAt"> & {
    readonly presence: UnifiedBotPresence;
    readonly unreadCount?: number;
  },
  resolve: MessageResolver = m,
): string {
  if (bot.archivedAt !== null) return resolve(msg({ context: "bot state" })`Archived`);
  const { presence } = bot;
  const unreadCount = bot.unreadCount ?? 0;
  switch (presence.state) {
    case "waiting_approval": {
      const pending = Math.max(
        1,
        presence.pendingNeedsYouCount,
        presence.pendingApprovalsCount + presence.pendingQuestionsCount,
      );
      if (presence.pendingApprovalsCount === 0 && presence.pendingQuestionsCount > 0) {
        return resolve(
          msg`${plural({ count: presence.pendingQuestionsCount }, { "=1": "Has a question for you", other: part`Has ${{ count: presence.pendingQuestionsCount }} questions for you` })}`,
        );
      }
      return resolve(
        msg`${plural({ count: pending }, { "=1": "Needs your approval", other: part`Needs your attention on ${{ count: pending }} items` })}`,
      );
    }
    case "blocked":
      return presence.blockedReason && presence.blockedReason.trim().length > 0
        ? presence.blockedReason.trim()
        : resolve(msg({ context: "bot state" })`Blocked and needs attention`);
    case "running_routine":
      return presence.activeRoutineName && presence.activeRoutineName.trim().length > 0
        ? resolve(msg`Running routine · ${{ name: presence.activeRoutineName.trim() }}`)
        : resolve(msg({ context: "bot state" })`Running a routine`);
    case "thinking":
      return presence.currentTaskTitle && presence.currentTaskTitle.trim().length > 0
        ? presence.currentTaskTitle.trim()
        : resolve(msg({ context: "bot state" })`Thinking through next steps`);
    case "working":
      if (presence.currentTaskTitle && presence.currentTaskTitle.trim().length > 0) {
        return presence.currentTaskTitle.trim();
      }
      return presence.activeThreadsCount > 1
        ? resolve(msg`Working in ${{ count: presence.activeThreadsCount }} threads`)
        : resolve(msg({ context: "bot state" })`Working`);
    case "idle":
      if (presence.paused) {
        return resolve(msg({ context: "bot state" })`Paused`);
      }
      return unreadCount > 0
        ? resolve(
            msg`${plural({ count: unreadCount }, { one: part`${{ count: unreadCount }} update`, other: part`${{ count: unreadCount }} updates` })}`,
          )
        : resolve(msg({ context: "bot state, nothing to do" })`Resting`);
  }
}

/** Secondary live preview line showing active tool and progress without opening the thread. */
export function botPresencePreviewLine(
  presence: UnifiedBotPresence,
  resolve: MessageResolver = m,
): string | null {
  const parts: string[] = [];
  if (presence.currentToolLabel && presence.currentToolLabel.trim().length > 0) {
    parts.push(presence.currentToolLabel.trim());
  }
  if (presence.progressPercent !== null) {
    parts.push(`${presence.progressPercent}%`);
  }
  if (
    presence.state === "running_routine" &&
    presence.currentTaskTitle &&
    presence.currentTaskTitle.trim().length > 0
  ) {
    parts.unshift(presence.currentTaskTitle.trim());
  }
  if (parts.length === 0) {
    if (presence.activeModelLabel && presence.failoverActive) {
      return resolve(msg`Failover active · ${{ model: presence.activeModelLabel }}`);
    }
    return null;
  }
  return parts.join(" · ");
}

export const BOT_BEE_ARCHETYPE_LABELS: Readonly<Record<BotBeeArchetype, string | Msg>> = {
  worker: msg({ context: "bot bee archetype" })`Worker`,
  scout: msg({ context: "bot bee archetype" })`Scout`,
  queen: msg({ context: "bot bee archetype" })`Queen`,
  guard: msg({ context: "bot bee archetype" })`Guard`,
  alchemist: msg({ context: "bot bee archetype" })`Alchemist`,
  pollinator: msg({ context: "bot bee archetype" })`Pollinator`,
};

export const BOT_BEE_ARCHETYPE_ROLES: Readonly<Record<BotBeeArchetype, string | Msg>> = {
  worker: msg({ context: "bot bee archetype role" })`Builder and repo engineer`,
  scout: msg({ context: "bot bee archetype role" })`QA explorer and researcher`,
  queen: msg({ context: "bot bee archetype role" })`Planner and coordinator`,
  guard: msg({ context: "bot bee archetype role" })`Reviewer and gatekeeper`,
  alchemist: msg({ context: "bot bee archetype role" })`Designer and experimenter`,
  pollinator: msg({ context: "bot bee archetype role" })`Inbox and release courier`,
};

export const BOT_BEE_WING_TINT_LABELS: Readonly<Record<BotBeeWingTint, string | Msg>> = {
  ice: msg({ context: "bot bee wing tint" })`Ice`,
  honey: msg({ context: "bot bee wing tint" })`Honey`,
  violet: msg({ context: "bot bee wing tint" })`Violet`,
  mint: msg({ context: "bot bee wing tint" })`Mint`,
  rose: msg({ context: "bot bee wing tint" })`Rose`,
};

export const BOT_CONNECTED_APP_STATUS_LABELS: Readonly<
  Record<BotConnectedAppStatusContract, string | Msg>
> = {
  connected: msg({ context: "connected app status" })`Connected`,
  available: msg({ context: "connected app status" })`Available`,
  needs_config: msg({ context: "connected app status" })`Needs setup`,
};

export const BOT_CONNECTED_APP_SCOPE_LABELS: Readonly<
  Record<BotConnectedAppScopeContract, string | Msg>
> = {
  read: msg({ context: "connected app scope" })`Read-only`,
  write: msg({ context: "connected app scope" })`Read and write`,
};

export function formatBotRuntimeMode(
  mode: RuntimeMode | null | undefined,
  resolve: MessageResolver = m,
): string {
  if (mode == null) return resolve(msg({ context: "bot runtime mode" })`Workspace default`);
  const choice = RUNTIME_MODE_CHOICES.find((entry) => entry.mode === mode);
  return choice ? resolve(choice.label) : mode;
}

export function formatModelSelectionName(
  selection: ModelSelection,
  serverConfig: ServerConfig | null | undefined,
): { readonly label: string; readonly providerLabel: string | null } {
  const provider = serverConfig?.providers.find(
    (candidate) => candidate.instanceId === selection.instanceId,
  );
  const instanceConfig = serverConfig?.settings?.providerInstances[selection.instanceId];
  const model = provider?.models.find((candidate) => candidate.slug === selection.model);
  const driver = provider?.driver ?? instanceConfig?.driver;
  const providerLabel =
    provider?.displayName ??
    instanceConfig?.displayName ??
    (driver === "codex"
      ? "Codex"
      : driver === "claudeAgent"
        ? "Claude"
        : driver === "antigravity"
          ? "Antigravity"
          : driver === "pi"
            ? "Pi"
            : null);
  return {
    label: model?.name ?? selection.model,
    providerLabel,
  };
}

export interface BotModelSummary {
  readonly label: string;
  readonly detail: string;
  readonly source: "bot" | "hive" | "workspace";
}

export function resolveBotModelSummary(
  args: {
    readonly preferredModelSelection: ModelSelection | null;
    readonly globalDefaultModelSelection: ModelSelection | null;
    readonly serverConfig: ServerConfig | null;
  },
  resolve: MessageResolver = m,
): BotModelSummary {
  if (args.preferredModelSelection !== null) {
    const formatted = formatModelSelectionName(args.preferredModelSelection, args.serverConfig);
    return {
      label: formatted.label,
      detail: formatted.providerLabel
        ? resolve(msg`Bot override · ${{ provider: formatted.providerLabel }}`)
        : resolve(msg({ context: "bot preferred model source" })`Bot override`),
      source: "bot",
    };
  }
  if (args.globalDefaultModelSelection !== null) {
    const formatted = formatModelSelectionName(args.globalDefaultModelSelection, args.serverConfig);
    return {
      label: formatted.label,
      detail: formatted.providerLabel
        ? resolve(msg`Hive default · ${{ provider: formatted.providerLabel }}`)
        : resolve(msg({ context: "bot default model source" })`Hive default`),
      source: "hive",
    };
  }
  const workspaceDefault = args.serverConfig?.settings?.defaultModelSelection ?? null;
  if (workspaceDefault !== null) {
    const formatted = formatModelSelectionName(workspaceDefault, args.serverConfig);
    return {
      label: formatted.label,
      detail: formatted.providerLabel
        ? resolve(msg`Workspace default · ${{ provider: formatted.providerLabel }}`)
        : resolve(msg({ context: "bot default model source" })`Workspace default`),
      source: "workspace",
    };
  }
  return {
    label: resolve(msg({ context: "bot model fallback" })`Default model`),
    detail: resolve(msg({ context: "bot default model source" })`Workspace default`),
    source: "workspace",
  };
}

const APP_STATUS_RANK: Readonly<Record<BotConnectedAppStatusContract, number>> = {
  connected: 0,
  available: 1,
  needs_config: 2,
};

export interface OrderedBotConnectedApp {
  readonly entry: BotConnectedAppCatalogEntryContract;
  readonly granted: boolean;
}

export function orderBotConnectedApps(
  catalog: ReadonlyArray<BotConnectedAppCatalogEntryContract>,
  grantedIds: ReadonlyArray<string>,
): ReadonlyArray<OrderedBotConnectedApp> {
  const grantedSet = new Set(grantedIds);
  return catalog
    .map((entry) => ({ entry, granted: grantedSet.has(entry.id) }))
    .sort((left, right) => {
      if (left.granted !== right.granted) return left.granted ? -1 : 1;
      const statusDelta = APP_STATUS_RANK[left.entry.status] - APP_STATUS_RANK[right.entry.status];
      if (statusDelta !== 0) return statusDelta;
      return left.entry.name.localeCompare(right.entry.name);
    });
}

export function toggleBotConnectedAppId(
  currentIds: ReadonlyArray<string>,
  appId: string,
  granted: boolean,
): ReadonlyArray<string> {
  const filtered = currentIds.filter((id) => id !== appId);
  return granted ? [...filtered, appId] : filtered;
}

export function moveListItem<T>(items: ReadonlyArray<T>, index: number, delta: -1 | 1): Array<T> {
  const target = index + delta;
  if (index < 0 || index >= items.length || target < 0 || target >= items.length) {
    return [...items];
  }
  const next = [...items];
  const current = next[index]!;
  next[index] = next[target]!;
  next[target] = current;
  return next;
}

export function toggleFailoverTrigger(
  triggers: ReadonlyArray<AgyFailoverTrigger>,
  trigger: AgyFailoverTrigger,
): Array<AgyFailoverTrigger> {
  if (triggers.includes(trigger)) {
    return triggers.filter((item) => item !== trigger);
  }
  return [...triggers, trigger];
}

export function toggleApprovalGate(
  gates: ReadonlyArray<AgyAutonomyApprovalGate>,
  gate: AgyAutonomyApprovalGate,
): Array<AgyAutonomyApprovalGate> {
  if (gates.includes(gate)) {
    return gates.filter((item) => item !== gate);
  }
  return [...gates, gate];
}

export function parseOptionalPositiveInt(raw: string): number | null | "invalid" {
  const trimmed = raw.trim();
  if (trimmed.length === 0) return null;
  if (!/^\d+$/.test(trimmed)) return "invalid";
  const parsed = Number.parseInt(trimmed, 10);
  if (!Number.isSafeInteger(parsed) || parsed <= 0) return "invalid";
  return parsed;
}

export function parseOptionalPositiveNumber(raw: string): number | null | "invalid" {
  const trimmed = raw.trim();
  if (trimmed.length === 0) return null;
  const parsed = Number(trimmed);
  if (!Number.isFinite(parsed) || parsed <= 0) return "invalid";
  return parsed;
}

export function parseBoundedInt(raw: string, min: number, max: number): number | "invalid" {
  const trimmed = raw.trim();
  if (!/^\d+$/.test(trimmed)) return "invalid";
  const parsed = Number.parseInt(trimmed, 10);
  if (!Number.isSafeInteger(parsed) || parsed < min || parsed > max) return "invalid";
  return parsed;
}

export function parseCommaList(raw: string, maxItems?: number): Array<string> {
  const unique: string[] = [];
  const seen = new Set<string>();
  for (const partItem of raw.split(",")) {
    const trimmed = partItem.trim();
    if (trimmed.length === 0 || seen.has(trimmed)) continue;
    seen.add(trimmed);
    unique.push(trimmed);
    if (maxItems !== undefined && unique.length >= maxItems) break;
  }
  return unique;
}

export function formatCompactTokenCount(tokens: number): string {
  if (!Number.isFinite(tokens) || tokens <= 0) return "0";
  if (tokens >= 1_000_000) return `${(tokens / 1_000_000).toFixed(1)}M`;
  if (tokens >= 1_000) return `${Math.round(tokens / 100) / 10}k`;
  return String(Math.round(tokens));
}

export function formatBudgetUtilizationHeadline(
  summary: AgyBudgetUtilizationSummary,
  usage: AgyBotBudgetUsageSnapshot,
  resolve: MessageResolver = m,
): string {
  if (!summary.hasConfiguredLimit || summary.limitingDimension === null) {
    return resolve(
      msg`${{ tokens: formatCompactTokenCount(usage.dailyTokensUsed) }} tokens · ${{ runs: usage.dailyRunsCount }} runs today`,
    );
  }
  const pct = Math.round(summary.maxPercent ?? 0);
  const dim = summary.dimensions[summary.limitingDimension];
  switch (summary.limitingDimension) {
    case "dailySpendUsd":
      return resolve(
        msg`${{ pct }}% daily spend ($${{ used: dim.used.toFixed(2) }} / $${{ limit: (dim.limit ?? 0).toFixed(2) }})`,
      );
    case "dailyTokens":
      return resolve(
        msg`${{ pct }}% daily tokens (${{ used: formatCompactTokenCount(dim.used) }} / ${{ limit: formatCompactTokenCount(dim.limit ?? 0) }})`,
      );
    case "runTokens":
      return resolve(
        msg`${{ pct }}% run tokens (${{ used: formatCompactTokenCount(dim.used) }} / ${{ limit: formatCompactTokenCount(dim.limit ?? 0) }})`,
      );
    case "runTurns":
      return resolve(
        msg`${{ pct }}% run turns (${{ used: dim.used }} / ${{ limit: dim.limit ?? 0 }})`,
      );
    case "runDurationSec":
      return resolve(
        msg`${{ pct }}% run duration (${{ used: dim.used }}s / ${{ limit: dim.limit ?? 0 }}s)`,
      );
  }
}

export interface BotProfileV2Draft {
  readonly fallbackModelChain: ReadonlyArray<AgyFallbackModelEntry>;
  readonly autoFailoverEnabled: boolean;
  readonly failoverCooldownSec: string;
  readonly maxTokensPerRun: string;
  readonly maxTurnsPerRun: string;
  readonly maxDurationSec: string;
  readonly maxDailyTokens: string;
  readonly maxDailySpendUsd: string;
  readonly warningThresholdPct: string;
  readonly onExceed: AgyBudgetExceedAction;
  readonly autonomyLevel: AgyBotAutonomyLevel;
  readonly requireApprovalFor: ReadonlyArray<AgyAutonomyApprovalGate>;
  readonly allowedToolScopesText: Readonly<Record<string, string>>;
}

export function normalizeToolScopeAppKey(raw: string): string {
  return raw.trim().toLowerCase();
}

export function createProfileV2Draft(args: {
  readonly fallbackModelChain: ReadonlyArray<AgyFallbackModelEntry>;
  readonly autoFailoverEnabled: boolean;
  readonly failoverCooldownSec: number;
  readonly budget: AgyOperationalBudget;
  readonly autonomyPolicy: AgyBotAutonomyPolicy;
}): BotProfileV2Draft {
  const mergedToolsByApp: Record<string, Array<string>> = {};
  for (const [rawAppId, tools] of Object.entries(args.autonomyPolicy.allowedToolScopes)) {
    const appId = normalizeToolScopeAppKey(rawAppId);
    if (appId.length === 0) continue;
    const existing = mergedToolsByApp[appId] ?? [];
    for (const rawTool of tools) {
      const tool = rawTool.trim();
      if (tool.length > 0 && !existing.includes(tool)) {
        existing.push(tool);
      }
    }
    mergedToolsByApp[appId] = existing;
  }
  const allowedToolScopesText: Record<string, string> = {};
  for (const [appId, tools] of Object.entries(mergedToolsByApp)) {
    allowedToolScopesText[appId] = tools.join(", ");
  }
  return {
    fallbackModelChain: [...args.fallbackModelChain],
    autoFailoverEnabled: args.autoFailoverEnabled,
    failoverCooldownSec: String(args.failoverCooldownSec),
    maxTokensPerRun:
      args.budget.maxTokensPerRun === null ? "" : String(args.budget.maxTokensPerRun),
    maxTurnsPerRun: args.budget.maxTurnsPerRun === null ? "" : String(args.budget.maxTurnsPerRun),
    maxDurationSec: args.budget.maxDurationSec === null ? "" : String(args.budget.maxDurationSec),
    maxDailyTokens: args.budget.maxDailyTokens === null ? "" : String(args.budget.maxDailyTokens),
    maxDailySpendUsd:
      args.budget.maxDailySpendUsd === null ? "" : String(args.budget.maxDailySpendUsd),
    warningThresholdPct: String(args.budget.warningThresholdPct),
    onExceed: args.budget.onExceed,
    autonomyLevel: args.autonomyPolicy.level,
    requireApprovalFor: [...args.autonomyPolicy.requireApprovalFor],
    allowedToolScopesText,
  };
}

export type ParsedProfileV2Draft =
  | {
      readonly ok: true;
      readonly fallbackModelChain: Array<AgyFallbackModelEntry>;
      readonly autoFailoverEnabled: boolean;
      readonly failoverCooldownSec: number;
      readonly budget: AgyOperationalBudget;
      readonly autonomyPolicy: AgyBotAutonomyPolicy;
    }
  | { readonly ok: false; readonly error: string };

export function parseProfileV2Draft(
  draft: BotProfileV2Draft,
  resolve: MessageResolver = m,
): ParsedProfileV2Draft {
  const cooldown = parseBoundedInt(
    draft.failoverCooldownSec,
    AGY_FAILOVER_COOLDOWN_MIN_SEC,
    AGY_FAILOVER_COOLDOWN_MAX_SEC,
  );
  if (cooldown === "invalid") {
    return {
      ok: false,
      error: resolve(
        msg`Failover cooldown must be between ${{ min: AGY_FAILOVER_COOLDOWN_MIN_SEC }} and ${{ max: AGY_FAILOVER_COOLDOWN_MAX_SEC }} seconds.`,
      ),
    };
  }
  const warningPct = parseBoundedInt(
    draft.warningThresholdPct,
    AGY_BUDGET_WARNING_MIN_PCT,
    AGY_BUDGET_WARNING_MAX_PCT,
  );
  if (warningPct === "invalid") {
    return {
      ok: false,
      error: resolve(
        msg`Warning threshold must be between ${{ min: AGY_BUDGET_WARNING_MIN_PCT }}% and ${{ max: AGY_BUDGET_WARNING_MAX_PCT }}%.`,
      ),
    };
  }
  const maxTokensPerRun = parseOptionalPositiveInt(draft.maxTokensPerRun);
  const maxTurnsPerRun = parseOptionalPositiveInt(draft.maxTurnsPerRun);
  const maxDurationSec = parseOptionalPositiveInt(draft.maxDurationSec);
  const maxDailyTokens = parseOptionalPositiveInt(draft.maxDailyTokens);
  const maxDailySpendUsd = parseOptionalPositiveNumber(draft.maxDailySpendUsd);
  if (
    maxTokensPerRun === "invalid" ||
    maxTurnsPerRun === "invalid" ||
    maxDurationSec === "invalid" ||
    maxDailyTokens === "invalid" ||
    maxDailySpendUsd === "invalid"
  ) {
    return {
      ok: false,
      error: resolve(msg`Budget limits must be positive numbers or left blank.`),
    };
  }

  const allowedToolScopes: Record<string, Array<string>> = {};
  for (const [rawAppId, rawTools] of Object.entries(draft.allowedToolScopesText)) {
    const appId = normalizeToolScopeAppKey(rawAppId);
    if (appId.length === 0) continue;
    const parsedTools = parseCommaList(rawTools);
    if (parsedTools.length > 0) {
      const existing = allowedToolScopes[appId] ?? [];
      for (const tool of parsedTools) {
        if (!existing.includes(tool)) existing.push(tool);
      }
      allowedToolScopes[appId] = existing;
    }
  }

  return {
    ok: true,
    fallbackModelChain: [...draft.fallbackModelChain],
    autoFailoverEnabled: draft.autoFailoverEnabled,
    failoverCooldownSec: cooldown,
    budget: {
      maxTokensPerRun,
      maxTurnsPerRun,
      maxDurationSec,
      maxDailyTokens,
      maxDailySpendUsd,
      warningThresholdPct: warningPct,
      onExceed: draft.onExceed,
    },
    autonomyPolicy: {
      level: draft.autonomyLevel,
      requireApprovalFor: [...draft.requireApprovalFor],
      allowedToolScopes,
    },
  };
}
