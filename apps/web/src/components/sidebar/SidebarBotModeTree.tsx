import type { BotId, BotWithLiveState, ThreadId } from "@t3tools/contracts";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";
import { scopeThreadRef, scopedThreadKey } from "@t3tools/client-runtime/environment";
import { resolveThreadActivityTimestamp } from "@t3tools/client-runtime/state/thread-sort";
import { useLocation, useRouter } from "@tanstack/react-router";
import * as Schema from "effect/Schema";
import { T, useGT, useMessages } from "gt-react";
import {
  ArrowLeftIcon,
  ChevronDownIcon,
  ChevronsDownUpIcon,
  ChevronsUpDownIcon,
} from "lucide-react";
import { type ReactNode, useState } from "react";

import { useLocalStorage } from "~/hooks/useLocalStorage";
import { useStableCallback } from "~/hooks/useStableCallback";
import { cn } from "~/lib/utils";
import { resolveSidebarRowStatus } from "../Sidebar.logic";
import { BotAvatarBadge } from "../bots/BotAvatarBadge";
import { BotStatusDot, botActivityLabel } from "../bots/BotStatusDot";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { useSidebar } from "../ui/sidebar";
import type { SidebarBotsState } from "./SidebarBotsSection";

const CollapsedGroupIdsSchema = Schema.Array(Schema.String);
// The boring sidebar's project folders preview this many threads too.
const GROUP_PREVIEW_COUNT = 6;
const OTHER_GROUP_ID = "other";

type SidebarBotOwnershipBot = Pick<BotWithLiveState, "id" | "mainThreadId">;
type SidebarBotTreeBot = Pick<BotWithLiveState, "id" | "mainThreadId" | "archivedAt">;

type SidebarBotThreadIdentity = {
  readonly id: ThreadId;
  readonly managedByBotId?: BotId | null | undefined;
  readonly source?: { readonly managedByBotId?: BotId | undefined } | undefined;
};

type SidebarBotTreeThread = SidebarBotThreadIdentity &
  Pick<EnvironmentThreadShell, "archivedAt" | "latestUserMessageAt" | "latestRun" | "updatedAt">;

export function sidebarThreadManagingBotId(thread: SidebarBotThreadIdentity): BotId | null {
  return thread.managedByBotId ?? thread.source?.managedByBotId ?? null;
}

function botMainThreadIds(bots: readonly SidebarBotOwnershipBot[]): ReadonlySet<ThreadId> {
  return new Set(bots.flatMap((bot) => (bot.mainThreadId === null ? [] : [bot.mainThreadId])));
}

export function filterOutBotOwnedSidebarThreads<T extends SidebarBotThreadIdentity>(
  threads: readonly T[],
  bots: readonly SidebarBotOwnershipBot[],
): T[] {
  const mainThreadIds = botMainThreadIds(bots);
  return threads.filter(
    (thread) => sidebarThreadManagingBotId(thread) === null && !mainThreadIds.has(thread.id),
  );
}

/** Bot mode lists every thread but the bots' main chats, which the bot rows stand for. */
export function filterOutBotMainThreads<T extends SidebarBotThreadIdentity>(
  threads: readonly T[],
  bots: readonly SidebarBotOwnershipBot[],
): T[] {
  const mainThreadIds = botMainThreadIds(bots);
  return threads.filter((thread) => !mainThreadIds.has(thread.id));
}

export function useOpenBotWorkspace() {
  const router = useRouter();
  const { setOpenMobile } = useSidebar();
  return useStableCallback((botId: BotId) => {
    setOpenMobile(false);
    void router.navigate({ to: "/bots/$botId", params: { botId } });
  });
}

export function useSelectedSidebarBotId(): BotId | null {
  const pathname = useLocation({ select: (location) => location.pathname });
  return (/^\/bots\/([^/]+)\/?$/.exec(pathname)?.[1] as BotId | undefined) ?? null;
}

function botTreeThreadActivityMs(
  thread: Pick<EnvironmentThreadShell, "latestUserMessageAt" | "latestRun" | "updatedAt">,
): number {
  const timestamp = resolveThreadActivityTimestamp(thread);
  return timestamp === null ? 0 : Date.parse(timestamp);
}

export function groupSidebarBotThreads<T extends SidebarBotTreeThread>(
  bots: readonly SidebarBotTreeBot[],
  threads: readonly T[],
): ReadonlyArray<{ readonly bot: SidebarBotTreeBot; readonly threads: readonly T[] }> {
  const mainThreadIdByBotId = new Map<BotId, ThreadId | null>(
    bots.map((bot) => [bot.id, bot.mainThreadId] as const),
  );
  const threadsByBotId = new Map<BotId, T[]>();
  for (const thread of threads) {
    if (thread.archivedAt !== null) continue;
    const managingBotId = sidebarThreadManagingBotId(thread);
    if (managingBotId === null || thread.id === mainThreadIdByBotId.get(managingBotId)) continue;
    const botThreads = threadsByBotId.get(managingBotId);
    if (botThreads === undefined) threadsByBotId.set(managingBotId, [thread]);
    else botThreads.push(thread);
  }
  return bots
    .filter((bot) => bot.archivedAt === null)
    .map((bot) => ({
      bot,
      threads: (threadsByBotId.get(bot.id) ?? []).toSorted(
        (left, right) => botTreeThreadActivityMs(right) - botTreeThreadActivityMs(left),
      ),
    }));
}

/** Bot mode's last group: non-archived threads that no bot owns, newest first. */
export function sidebarBotModeOtherThreads<T extends SidebarBotTreeThread>(
  bots: readonly SidebarBotOwnershipBot[],
  threads: readonly T[],
): T[] {
  return filterOutBotOwnedSidebarThreads(threads, bots)
    .filter((thread) => thread.archivedAt === null)
    .toSorted((left, right) => botTreeThreadActivityMs(right) - botTreeThreadActivityMs(left));
}

/**
 * The project folders' rule: an open group previews its newest threads, a closed one
 * nothing, and the open thread stays listed either way. An open group also keeps the
 * threads that are live (running or needing the user), so "show more" never hides them.
 */
export function previewSidebarBotGroup<T>(input: {
  readonly threads: readonly T[];
  readonly collapsed: boolean;
  readonly showAll: boolean;
  readonly isOpen: (thread: T) => boolean;
  readonly isLive: (thread: T) => boolean;
}): {
  readonly threads: readonly T[];
  readonly hiddenThreads: readonly T[];
  readonly canShowLess: boolean;
} {
  const { threads, collapsed, isOpen, isLive } = input;
  const hidden = collapsed
    ? threads.filter((thread) => !isOpen(thread))
    : threads.slice(GROUP_PREVIEW_COUNT).filter((thread) => !isOpen(thread) && !isLive(thread));
  const showAll = !collapsed && input.showAll;
  if (showAll || hidden.length === 0) {
    return { threads, hiddenThreads: [], canShowLess: showAll && hidden.length > 0 };
  }
  const hiddenSet = new Set(hidden);
  return {
    threads: threads.filter((thread) => !hiddenSet.has(thread)),
    hiddenThreads: hidden,
    canShowLess: false,
  };
}

function threadKeyOf(thread: Pick<EnvironmentThreadShell, "environmentId" | "id">): string {
  return scopedThreadKey(scopeThreadRef(thread.environmentId, thread.id));
}

/** The group's sidebar tree row; its thread rows name it as their parent. */
function botGroupRowId(groupId: string) {
  return `bot-group:${groupId}`;
}

interface SidebarBotTreeGroup {
  readonly id: string;
  readonly bot: BotWithLiveState | null;
  readonly collapsed: boolean;
  readonly threads: readonly EnvironmentThreadShell[];
  readonly hiddenThreads: readonly EnvironmentThreadShell[];
  readonly canShowLess: boolean;
}

/**
 * Bot mode groups the sidebar's active threads by bot, as boring mode groups them by
 * project. Pinned, snoozed and settled threads stay in the list's own sections.
 */
export function useSidebarBotTree(input: {
  readonly sidebarBots: SidebarBotsState;
  readonly activeThreads: readonly EnvironmentThreadShell[];
  readonly routeRowThreadKey: string | null;
}) {
  const { sidebarBots, activeThreads, routeRowThreadKey } = input;
  const [collapsedGroupIds, setCollapsedGroupIds] = useLocalStorage(
    "r3code:sidebar-bot-mode-collapsed-groups",
    [] as readonly string[],
    CollapsedGroupIdsSchema,
  );
  const [showAllGroupIds, setShowAllGroupIds] = useState<ReadonlySet<string>>(() => new Set());
  if (!sidebarBots.treeShown) return null;

  const isOpen = (thread: EnvironmentThreadShell) => threadKeyOf(thread) === routeRowThreadKey;
  const isLive = (thread: EnvironmentThreadShell) => resolveSidebarRowStatus(thread) !== "ready";
  const group = (
    id: string,
    bot: BotWithLiveState | null,
    threads: readonly EnvironmentThreadShell[],
  ): SidebarBotTreeGroup => {
    const collapsed = collapsedGroupIds.includes(id);
    return {
      id,
      bot,
      collapsed,
      ...previewSidebarBotGroup({
        threads,
        collapsed,
        showAll: showAllGroupIds.has(id),
        isOpen,
        isLive,
      }),
    };
  };
  const botById = new Map(sidebarBots.bots.map((bot) => [bot.id, bot] as const));
  const botGroups = groupSidebarBotThreads(sidebarBots.bots, activeThreads).flatMap(
    ({ bot, threads }) => {
      const fullBot = botById.get(bot.id);
      return fullBot === undefined ? [] : [group(bot.id, fullBot, threads)];
    },
  );
  const otherThreads = sidebarBotModeOtherThreads(sidebarBots.bots, activeThreads);
  const groups =
    otherThreads.length === 0
      ? botGroups
      : [...botGroups, group(OTHER_GROUP_ID, null, otherThreads)];
  const groupIds = groups.map((entry) => entry.id);
  return {
    groups,
    hasBots: botGroups.length > 0,
    allCollapsed: groups.length > 0 && groups.every((entry) => entry.collapsed),
    /** Keyboard order: the tree's rows take the active section's place. */
    rowKeys: (orderedThreadKeys: readonly string[], pinnedCount: number) => {
      const activeKeys = new Set(activeThreads.map(threadKeyOf));
      const rest = orderedThreadKeys.slice(pinnedCount).filter((key) => !activeKeys.has(key));
      return [
        ...orderedThreadKeys.slice(0, pinnedCount),
        ...groups.flatMap((entry) => entry.threads.map(threadKeyOf)),
        ...rest,
      ];
    },
    toggleGroup: (id: string) =>
      setCollapsedGroupIds((current) =>
        current.includes(id) ? current.filter((entry) => entry !== id) : [...current, id],
      ),
    toggleShowAll: (id: string) =>
      setShowAllGroupIds((current) => {
        const next = new Set(current);
        if (!next.delete(id)) next.add(id);
        return next;
      }),
    setAllCollapsed: (collapsed: boolean) => setCollapsedGroupIds(collapsed ? groupIds : []),
  };
}

export type SidebarBotTree = NonNullable<ReturnType<typeof useSidebarBotTree>>;

/** Bot mode's bar above the list: back to all threads, and collapse or expand every group. */
export function SidebarBotModeHeader({
  tree,
  onExitBotMode,
}: {
  readonly tree: SidebarBotTree | null;
  readonly onExitBotMode: () => void;
}) {
  const gt = useGT();
  if (tree === null) return null;
  const collapseLabel = tree.allCollapsed ? gt("Expand all bots") : gt("Collapse all bots");
  return (
    <section aria-label={gt("Bot mode")} data-testid="sidebar-bot-mode-tree">
      <div className="mb-1 flex h-8 items-center justify-between px-1">
        <Button size="xs" variant="ghost-muted" onClick={onExitBotMode}>
          <ArrowLeftIcon aria-hidden />
          <T>All threads</T>
        </Button>
        {tree.groups.length > 0 ? (
          <SharedTooltipTrigger
            render={
              <Button
                size="icon-xs"
                variant="ghost-muted"
                aria-label={collapseLabel}
                data-testid="sidebar-bot-mode-collapse-all"
                onClick={() => tree.setAllCollapsed(!tree.allCollapsed)}
              />
            }
            label={collapseLabel}
          >
            {tree.allCollapsed ? (
              <ChevronsUpDownIcon aria-hidden className="size-3.5" />
            ) : (
              <ChevronsDownUpIcon aria-hidden className="size-3.5" />
            )}
          </SharedTooltipTrigger>
        ) : null}
      </div>
      {tree.hasBots ? null : (
        <p className="px-3 py-2 text-xs text-sidebar-muted-foreground">
          <T>No bots yet</T>
        </p>
      )}
    </section>
  );
}

function SidebarBotGroupHeader({
  group,
  selected,
  onToggle,
  onOpenBot,
}: {
  readonly group: SidebarBotTreeGroup;
  readonly selected: boolean;
  readonly onToggle: () => void;
  readonly onOpenBot: (botId: BotId) => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const rowId = botGroupRowId(group.id);
  const hiddenCount = group.collapsed ? group.hiddenThreads.length : 0;
  const count =
    hiddenCount > 0 ? (
      <span className="shrink-0 text-3xs text-sidebar-muted-foreground tabular-nums">
        {hiddenCount}
      </span>
    ) : null;
  const chevron = (
    <ChevronDownIcon
      aria-hidden
      className={cn("size-3.5 transition-transform", group.collapsed && "-rotate-90")}
    />
  );
  const { bot } = group;
  if (bot === null) {
    return (
      <li className="mt-1 list-none" data-testid="sidebar-bot-mode-other-group">
        <button
          type="button"
          data-sidebar-row={rowId}
          aria-expanded={!group.collapsed}
          onClick={onToggle}
          className="flex h-8 w-full cursor-pointer items-center gap-0.5 rounded-md pr-2 text-left text-sidebar-muted-foreground outline-none hover:bg-sidebar-row-hover hover:text-sidebar-foreground focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
        >
          <span className="flex size-6 shrink-0 items-center justify-center">{chevron}</span>
          <span className="min-w-0 flex-1 truncate text-xs font-medium">
            <T>Other threads</T>
          </span>
          {count}
        </button>
      </li>
    );
  }
  const pendingCount = bot.pendingApprovalsCount + bot.pendingQuestionsCount;
  const detail = bot.activity === "idle" ? `@${bot.handle}` : m(botActivityLabel(bot.activity));
  return (
    <li className="mt-1 list-none first:mt-0" data-testid="sidebar-bot-mode-bot-group">
      <div
        className={cn(
          "flex items-center gap-0.5 rounded-md pr-2",
          selected ? "bg-sidebar-row-active" : "hover:bg-sidebar-row-hover",
        )}
      >
        <button
          type="button"
          aria-expanded={!group.collapsed}
          aria-label={
            group.collapsed
              ? gt("Expand {bot}", { bot: bot.name })
              : gt("Collapse {bot}", { bot: bot.name })
          }
          data-sidebar-action-for={rowId}
          onClick={onToggle}
          className="flex size-6 shrink-0 cursor-pointer items-center justify-center rounded-sm text-sidebar-muted-foreground outline-none hover:text-sidebar-foreground focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
        >
          {chevron}
        </button>
        <button
          type="button"
          aria-current={selected ? "page" : undefined}
          data-sidebar-row={rowId}
          data-testid="sidebar-bot-mode-bot-row"
          onClick={() => onOpenBot(bot.id)}
          className="flex h-10 min-w-0 flex-1 cursor-pointer items-center gap-2 rounded-md py-1 pr-1 text-left outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
        >
          <span className="relative inline-flex shrink-0">
            <BotAvatarBadge avatar={bot.avatar} size="sm" />
            <BotStatusDot
              status={bot.activity}
              decorative
              className="absolute -right-0.5 -bottom-0.5 size-2.5 ring-2 ring-sidebar"
            />
          </span>
          <span className="min-w-0 flex-1">
            <span className="flex min-w-0 items-center gap-1.5">
              <span className="min-w-0 flex-1 truncate text-sm font-medium text-sidebar-foreground">
                {bot.name}
              </span>
              {pendingCount > 0 ? (
                <Badge size="sm" variant={bot.pendingApprovalsCount > 0 ? "warning" : "info"}>
                  {pendingCount}
                </Badge>
              ) : null}
            </span>
            <span className="mt-0.5 block truncate text-xs text-sidebar-muted-foreground">
              {detail}
            </span>
          </span>
        </button>
        {count}
      </div>
    </li>
  );
}

/**
 * The tree's rows, drawn in the list's active-section slot. Thread rows come from the
 * list itself, so they carry its settle and un-settle actions and its context menu.
 */
export function SidebarBotModeGroups({
  tree,
  revealRowClassName,
  renderThreadRow,
}: {
  readonly tree: SidebarBotTree;
  readonly revealRowClassName: string;
  readonly renderThreadRow: (thread: EnvironmentThreadShell, parentRowId: string) => ReactNode;
}) {
  const gt = useGT();
  const onOpenBot = useOpenBotWorkspace();
  const selectedBotId = useSelectedSidebarBotId();
  return tree.groups.flatMap((group) => {
    const rowId = botGroupRowId(group.id);
    const showMore = !group.collapsed && group.hiddenThreads.length > 0;
    return [
      <SidebarBotGroupHeader
        key={`bot-group:${group.id}`}
        group={group}
        selected={group.bot !== null && selectedBotId === group.bot.id}
        onToggle={() => tree.toggleGroup(group.id)}
        onOpenBot={onOpenBot}
      />,
      ...group.threads.map((thread) => renderThreadRow(thread, rowId)),
      showMore || group.canShowLess ? (
        <li key={`bot-group-more:${group.id}`} className="list-none">
          <button
            type="button"
            data-sidebar-row={`${rowId}:more`}
            data-sidebar-parent={rowId}
            data-testid="sidebar-bot-mode-group-more"
            onClick={() => tree.toggleShowAll(group.id)}
            className={revealRowClassName}
          >
            <ChevronDownIcon
              aria-hidden
              className={cn("size-4 shrink-0", !showMore && "rotate-180")}
            />
            {showMore
              ? gt("{count, plural, one {Show {count} more} other {Show {count} more}}", {
                  count: group.hiddenThreads.length,
                })
              : gt("Show less")}
          </button>
        </li>
      ) : null,
    ];
  });
}
