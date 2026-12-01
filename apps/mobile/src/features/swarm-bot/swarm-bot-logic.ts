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
import { msg } from "gt-react-native";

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
  if (bot.archivedAt !== null) return resolve(msg("Archived", { $context: "bot state" }));
  switch (bot.activity) {
    case "needs_approval":
      return resolve(
        msg(
          "{count, plural, =1 {Needs your approval} other {Needs your approval on {count} requests}}",
          { count: Math.max(1, bot.pendingApprovalsCount) },
        ),
      );
    case "needs_input":
      return resolve(
        msg("{count, plural, =1 {Has a question for you} other {Has {count} questions for you}}", {
          count: Math.max(1, bot.pendingQuestionsCount),
        }),
      );
    case "working":
      return bot.activeThreadsCount > 1
        ? resolve(msg("Working in {count} threads", { count: bot.activeThreadsCount }))
        : resolve(msg("Working", { $context: "bot state" }));
    case "error":
      return resolve(msg("Stopped on an error", { $context: "bot state" }));
    case "idle":
      return bot.unreadCount > 0
        ? resolve(
            msg("{count, plural, one {{count} update} other {{count} updates}}", {
              count: bot.unreadCount,
            }),
          )
        : resolve(msg("Resting", { $context: "bot state, nothing to do" }));
  }
}

export const BOT_BEE_ARCHETYPE_LABELS: Readonly<Record<BotBeeArchetype, string>> = {
  worker: msg("Worker", { $context: "bot bee archetype" }),
  scout: msg("Scout", { $context: "bot bee archetype" }),
  queen: msg("Queen", { $context: "bot bee archetype" }),
  guard: msg("Guard", { $context: "bot bee archetype" }),
  alchemist: msg("Alchemist", { $context: "bot bee archetype" }),
  pollinator: msg("Pollinator", { $context: "bot bee archetype" }),
};

export const BOT_BEE_ARCHETYPE_ROLES: Readonly<Record<BotBeeArchetype, string>> = {
  worker: msg("Builder and repo engineer", { $context: "bot bee archetype role" }),
  scout: msg("QA explorer and researcher", { $context: "bot bee archetype role" }),
  queen: msg("Planner and coordinator", { $context: "bot bee archetype role" }),
  guard: msg("Reviewer and gatekeeper", { $context: "bot bee archetype role" }),
  alchemist: msg("Designer and experimenter", { $context: "bot bee archetype role" }),
  pollinator: msg("Inbox and release courier", { $context: "bot bee archetype role" }),
};

export const BOT_BEE_WING_TINT_LABELS: Readonly<Record<BotBeeWingTint, string>> = {
  ice: msg("Ice", { $context: "bot bee wing tint" }),
  honey: msg("Honey", { $context: "bot bee wing tint" }),
  violet: msg("Violet", { $context: "bot bee wing tint" }),
  mint: msg("Mint", { $context: "bot bee wing tint" }),
  rose: msg("Rose", { $context: "bot bee wing tint" }),
};

export const BOT_CONNECTED_APP_STATUS_LABELS: Readonly<
  Record<BotConnectedAppStatusContract, string>
> = {
  connected: msg("Connected", { $context: "connected app status" }),
  available: msg("Available", { $context: "connected app status" }),
  needs_config: msg("Needs setup", { $context: "connected app status" }),
};

export const BOT_CONNECTED_APP_SCOPE_LABELS: Readonly<
  Record<BotConnectedAppScopeContract, string>
> = {
  read: msg("Read-only", { $context: "connected app scope" }),
  write: msg("Read and write", { $context: "connected app scope" }),
};

export function formatBotRuntimeMode(
  mode: RuntimeMode | null | undefined,
  resolve: MessageResolver = m,
): string {
  if (mode == null) return resolve(msg("Workspace default", { $context: "bot runtime mode" }));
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
        ? resolve(msg("Bot override · {provider}", { provider: formatted.providerLabel }))
        : resolve(msg("Bot override", { $context: "bot preferred model source" })),
      source: "bot",
    };
  }
  if (args.globalDefaultModelSelection !== null) {
    const formatted = formatModelSelectionName(args.globalDefaultModelSelection, args.serverConfig);
    return {
      label: formatted.label,
      detail: formatted.providerLabel
        ? resolve(msg("Hive default · {provider}", { provider: formatted.providerLabel }))
        : resolve(msg("Hive default", { $context: "bot default model source" })),
      source: "hive",
    };
  }
  const workspaceDefault = args.serverConfig?.settings?.defaultModelSelection ?? null;
  if (workspaceDefault !== null) {
    const formatted = formatModelSelectionName(workspaceDefault, args.serverConfig);
    return {
      label: formatted.label,
      detail: formatted.providerLabel
        ? resolve(msg("Workspace default · {provider}", { provider: formatted.providerLabel }))
        : resolve(msg("Workspace default", { $context: "bot default model source" })),
      source: "workspace",
    };
  }
  return {
    label: resolve(msg("Default model", { $context: "bot model fallback" })),
    detail: resolve(msg("Workspace default", { $context: "bot default model source" })),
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
