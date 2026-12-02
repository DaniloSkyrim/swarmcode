// Fork: Swarm Bot's pure rules, kept apart from the screens so they can be tested.
import {
  BOT_HANDLE_PATTERN,
  type BotBeeArchetype,
  type BotBeeWingTint,
  type BotConnectedAppCatalogEntryContract,
  type BotConnectedAppScopeContract,
  type BotConnectedAppStatusContract,
  type BotSummary,
  type ModelSelection,
  type RuntimeMode,
  type ServerConfig,
} from "@t3tools/contracts";
import { msg, plural, part, type Msg } from "gt-react-native";

import { m, type MessageResolver } from "../../i18n/messages";
import { RUNTIME_MODE_CHOICES } from "../threads/thread-settings-options";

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

/** What the bot is up to, in a few words for its row. */
export function botStatusLine(
  bot: Pick<
    BotSummary,
    | "activity"
    | "activeThreadsCount"
    | "unreadCount"
    | "pendingApprovalsCount"
    | "pendingQuestionsCount"
    | "archivedAt"
  >,
  resolve: MessageResolver = m,
): string {
  if (bot.archivedAt !== null) return resolve(msg({ context: "bot state" })`Archived`);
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
      return bot.activeThreadsCount > 1
        ? resolve(msg`Working in ${{ count: bot.activeThreadsCount }} threads`)
        : resolve(msg({ context: "bot state" })`Working`);
    case "error":
      return resolve(msg({ context: "bot state" })`Stopped on an error`);
    case "idle":
      return bot.unreadCount > 0
        ? resolve(
            msg`${plural({ count: bot.unreadCount }, { one: part`${{ count: bot.unreadCount }} update`, other: part`${{ count: bot.unreadCount }} updates` })}`,
          )
        : resolve(msg({ context: "bot state, nothing to do" })`Resting`);
  }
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

function formatModelSelectionName(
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
