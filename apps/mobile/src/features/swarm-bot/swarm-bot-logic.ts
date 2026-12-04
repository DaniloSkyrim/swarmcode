// Fork: Swarm Bot's pure rules, kept apart from the screens so they can be tested.
import { scopeThreadRef, scopedThreadKey } from "@t3tools/client-runtime/environment";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import {
  BOT_HANDLE_PATTERN,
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
  type ThreadId,
} from "@t3tools/contracts";
import type { BotActivityStatus } from "@t3tools/shared/beePersonality";
import { msg, plural, part, type Msg } from "gt-react-native";

import { m, type MessageResolver } from "../../i18n/messages";
import { RUNTIME_MODE_CHOICES } from "../threads/thread-settings-options";
import { resolveThreadListV2Status } from "../threads/threadListV2";

export interface MobileBotActivity {
  readonly activity: BotActivityStatus;
  readonly pendingApprovalsCount: number;
  readonly pendingQuestionsCount: number;
  readonly activeThreadsCount: number;
}

export type MobileBotOwner = Pick<BotSummary, "id" | "mainThreadId"> & {
  readonly environmentId: EnvironmentId;
};

export type MobileBotWithActivity = BotSummary & MobileBotActivity;

export type MobileBotOwnedThread = Pick<
  EnvironmentThreadShell,
  "id" | "environmentId" | "lineage"
> & {
  readonly delegatedFrom?: EnvironmentThreadShell["delegatedFrom"] | null;
};

type MobileBotActivityThread = MobileBotOwnedThread &
  Parameters<typeof resolveThreadListV2Status>[0] &
  Pick<EnvironmentThreadShell, "archivedAt">;

const MAX_DELEGATION_DEPTH = 32;

const threadKeyOf = (environmentId: EnvironmentId, threadId: ThreadId) =>
  scopedThreadKey(scopeThreadRef(environmentId, threadId));

function ownedParentKey(thread: MobileBotOwnedThread): string | null {
  if (
    thread.lineage.relationshipToParent === "subagent" &&
    thread.lineage.parentThreadId !== null
  ) {
    return threadKeyOf(thread.environmentId, thread.lineage.parentThreadId);
  }
  const from = thread.delegatedFrom;
  return from == null ? null : threadKeyOf(from.environmentId, from.threadId);
}

/** Which bot owns each thread: its main chat and everything delegated from it across linked servers. */
export function mobileBotThreadOwners<B extends MobileBotOwner, T extends MobileBotOwnedThread>(
  bots: readonly B[],
  threads: readonly T[],
): ReadonlyMap<string, B> {
  const owners = new Map<string, B | null>();
  for (const bot of bots) {
    if (bot.mainThreadId !== null)
      owners.set(threadKeyOf(bot.environmentId, bot.mainThreadId), bot);
  }
  const byKey = new Map(
    threads.map((thread) => [threadKeyOf(thread.environmentId, thread.id), thread]),
  );
  const resolve = (key: string, depth: number): B | null => {
    const known = owners.get(key);
    if (known !== undefined) return known;
    const thread = byKey.get(key);
    const parent =
      thread === undefined || depth >= MAX_DELEGATION_DEPTH ? null : ownedParentKey(thread);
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

export function mobileThreadOwnerKey(
  thread: Pick<MobileBotOwnedThread, "environmentId" | "id">,
): string {
  return threadKeyOf(thread.environmentId, thread.id);
}

export function threadsOwnedByMobileBot<T extends MobileBotOwnedThread>(
  bot: MobileBotOwner,
  threads: readonly T[],
): T[] {
  const owners = mobileBotThreadOwners([bot], threads);
  return threads.filter((thread) => owners.has(mobileThreadOwnerKey(thread)));
}

export function resolveMobileBotActivity(
  threads: readonly MobileBotActivityThread[],
): MobileBotActivity {
  let approvals = 0;
  let questions = 0;
  let activeThreadsCount = 0;
  let failed = false;
  for (const thread of threads) {
    if (thread.archivedAt !== null) continue;
    const status = resolveThreadListV2Status({ ...thread, pendingGuestMessageCount: 0 });
    if (status === "approval") {
      approvals += 1;
      activeThreadsCount += 1;
    } else if (status === "input") {
      questions += 1;
      activeThreadsCount += 1;
    } else if (
      status === "working" ||
      (status === "waiting" && thread.runtime?.status === "running")
    ) {
      activeThreadsCount += 1;
    } else if (status === "failed") {
      failed = true;
    }
  }
  const activity: BotActivityStatus =
    approvals > 0
      ? "needs_approval"
      : questions > 0
        ? "needs_input"
        : activeThreadsCount > 0
          ? "working"
          : failed
            ? "error"
            : "idle";
  return {
    activity,
    pendingApprovalsCount: approvals,
    pendingQuestionsCount: questions,
    activeThreadsCount,
  };
}

export function withEffectiveMobileBotActivity<
  B extends MobileBotOwner,
  T extends MobileBotActivityThread,
>(bots: readonly B[], threads: readonly T[]): (B & MobileBotActivity)[] {
  const owners = mobileBotThreadOwners(bots, threads);
  const byBot = new Map<B, T[]>();
  for (const thread of threads) {
    const owner = owners.get(mobileThreadOwnerKey(thread));
    if (owner === undefined) continue;
    const owned = byBot.get(owner);
    if (owned === undefined) byBot.set(owner, [thread]);
    else owned.push(thread);
  }
  return bots.map((bot) => ({ ...bot, ...resolveMobileBotActivity(byBot.get(bot) ?? []) }));
}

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
