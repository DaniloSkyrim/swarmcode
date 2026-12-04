import type { BotCreateInput, BotWithLiveState, EnvironmentId } from "@t3tools/contracts";
import { resolveBotBeePersonality, type BotBeeArchetype } from "@t3tools/shared/beePersonality";
import { msg, plural, part, type Msg } from "gt-react";

import { m, type MessageResolver } from "~/i18n/messages";
import type { EnvironmentBot } from "~/state/bots";
import type { BotActivity } from "./botActivity";

export type HiveBot = EnvironmentBot & BotActivity;

export const BOT_FLEET_LIMIT = 50;

export const HATCH_BOT_CREATE_INPUT: BotCreateInput = {
  template: "hatch",
  name: "Hatch",
};

const BOT_HIVE_ARCHETYPE_LABELS: Readonly<Record<BotBeeArchetype, string | Msg>> = {
  worker: msg({ context: "bot bee archetype" })`Worker`,
  scout: msg({ context: "bot bee archetype" })`Scout`,
  queen: msg({ context: "bot bee archetype" })`Queen`,
  guard: msg({ context: "bot bee archetype" })`Guard`,
  alchemist: msg({ context: "bot bee archetype" })`Alchemist`,
  pollinator: msg({ context: "bot bee archetype" })`Pollinator`,
};

export function botHiveArchetypeLabel(
  archetype: BotBeeArchetype,
  resolve: MessageResolver = m,
): string {
  return resolve(BOT_HIVE_ARCHETYPE_LABELS[archetype]);
}

export type BotHiveStatusSubject = Pick<BotWithLiveState, "archivedAt"> &
  BotActivity & {
    readonly activeThreadsCount?: number;
    readonly unreadCount?: number;
  };

export function botHiveStatusLine(bot: BotHiveStatusSubject, resolve: MessageResolver = m): string {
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

export function botHiveStatusBadgeVariant(
  bot: Pick<BotWithLiveState, "archivedAt"> & Pick<BotActivity, "activity">,
): "warning" | "info" | "error" | "secondary" {
  if (bot.archivedAt !== null) return "secondary";
  switch (bot.activity) {
    case "needs_approval":
    case "needs_input":
      return "warning";
    case "working":
      return "info";
    case "error":
      return "error";
    case "idle":
      return "secondary";
  }
}

export function botHivePendingCount(
  bot: Pick<BotActivity, "pendingApprovalsCount" | "pendingQuestionsCount">,
): number {
  return bot.pendingApprovalsCount + bot.pendingQuestionsCount;
}

function botHiveSortRank(
  bot: Pick<BotActivity, "activity" | "pendingApprovalsCount" | "pendingQuestionsCount"> & {
    readonly unreadCount?: number;
  },
): number {
  if (bot.activity === "needs_approval" || bot.pendingApprovalsCount > 0) return 0;
  if (bot.activity === "needs_input" || bot.pendingQuestionsCount > 0) return 1;
  if (bot.activity === "error") return 2;
  if (bot.activity === "working") return 3;
  if ((bot.unreadCount ?? 0) > 0) return 4;
  return 5;
}

export function sortHiveBots<
  B extends Pick<BotWithLiveState, "name" | "updatedAt" | "archivedAt"> &
    BotActivity & { readonly unreadCount?: number },
>(bots: readonly B[]): B[] {
  return bots.toSorted((left, right) => {
    const leftArchived = left.archivedAt !== null;
    const rightArchived = right.archivedAt !== null;
    if (leftArchived !== rightArchived) return Number(leftArchived) - Number(rightArchived);
    if (leftArchived && rightArchived) {
      const archivedDiff = Date.parse(right.archivedAt!) - Date.parse(left.archivedAt!);
      if (Number.isFinite(archivedDiff) && archivedDiff !== 0) return archivedDiff;
      return left.name.localeCompare(right.name);
    }
    const rankDiff = botHiveSortRank(left) - botHiveSortRank(right);
    if (rankDiff !== 0) return rankDiff;
    const pendingDiff = botHivePendingCount(right) - botHivePendingCount(left);
    if (pendingDiff !== 0) return pendingDiff;
    const updatedDiff = Date.parse(right.updatedAt) - Date.parse(left.updatedAt);
    if (Number.isFinite(updatedDiff) && updatedDiff !== 0) return updatedDiff;
    return left.name.localeCompare(right.name);
  });
}

export function filterHiveBots<
  B extends Pick<
    BotWithLiveState,
    "name" | "handle" | "title" | "description" | "avatar" | "bee" | "template"
  > & { readonly environmentId?: EnvironmentId },
>(
  bots: readonly B[],
  options: {
    readonly query: string;
    readonly environmentId?: EnvironmentId | null;
  },
): B[] {
  const trimmed = options.query.trim().toLowerCase();
  return bots.filter((bot) => {
    if (
      options.environmentId !== undefined &&
      options.environmentId !== null &&
      bot.environmentId !== undefined &&
      bot.environmentId !== options.environmentId
    ) {
      return false;
    }
    if (trimmed.length === 0) return true;
    const personality = resolveBotBeePersonality(bot);
    const haystack = [
      bot.name,
      bot.handle,
      `@${bot.handle}`,
      bot.title ?? "",
      bot.description ?? "",
      personality.archetype,
    ]
      .join(" ")
      .toLowerCase();
    return haystack.includes(trimmed);
  });
}

export interface HiveFleetSummary {
  readonly active: number;
  readonly working: number;
  readonly waiting: number;
  readonly attentionRequests: number;
  readonly hasHatch: boolean;
}

export function summarizeHiveFleet(
  bots: readonly (Pick<BotWithLiveState, "archivedAt" | "template"> & BotActivity)[],
): HiveFleetSummary {
  let active = 0;
  let working = 0;
  let waiting = 0;
  let attentionRequests = 0;
  let hasHatch = false;
  for (const bot of bots) {
    if (bot.archivedAt !== null) continue;
    active += 1;
    if (bot.template === "hatch") hasHatch = true;
    if (bot.activity === "working") working += 1;
    const pending = botHivePendingCount(bot);
    if (pending > 0 || bot.activity === "needs_approval" || bot.activity === "needs_input") {
      waiting += 1;
      attentionRequests += Math.max(1, pending);
    }
  }
  return { active, working, waiting, attentionRequests, hasHatch };
}
