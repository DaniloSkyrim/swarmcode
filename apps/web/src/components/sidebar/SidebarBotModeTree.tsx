import type { BotId, BotWithLiveState, EnvironmentId, ThreadId } from "@t3tools/contracts";
import type {
  EnvironmentProject,
  EnvironmentThreadShell,
} from "@t3tools/client-runtime/state/shell";
import { scopeThreadRef, scopedThreadKey } from "@t3tools/client-runtime/environment";
import { resolveThreadActivityTimestamp } from "@t3tools/client-runtime/state/thread-sort";
import {
  hasUnseenCompletion,
  resolveSidebarRowStatus,
  resolveThreadLastVisitedAt,
} from "../Sidebar.logic";
import { useLocation, useRouter } from "@tanstack/react-router";
import * as Schema from "effect/Schema";
import { msg, T, useGT, useMessages } from "gt-react";
import {
  ArrowLeftIcon,
  ChevronDownIcon,
  CircleAlertIcon,
  CircleCheckIcon,
  CircleDotDashedIcon,
  MessageCircleQuestionIcon,
  ShieldQuestionIcon,
} from "lucide-react";
import { useState } from "react";

import { useLocalStorage } from "~/hooks/useLocalStorage";
import { useStableCallback } from "~/hooks/useStableCallback";
import { useNowMinute } from "~/hooks/useNowMinute";
import { cn } from "~/lib/utils";
import { formatRelativeTime } from "~/timestampFormat";
import { usePrimaryEnvironmentId } from "~/state/environments";
import { useUiStateStore } from "../../uiStateStore";
import { BotAvatarBadge } from "../bots/BotAvatarBadge";
import { BotThreadMoveMenu } from "../bots/BotThreadMoveMenu";
import { BotStatusDot, botActivityLabel } from "../bots/BotStatusDot";
import { ProjectFavicon } from "../ProjectFavicon";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { useSidebar } from "../ui/sidebar";
import type { SidebarBotsState } from "./SidebarBotsSection";

const CollapsedBotIdsSchema = Schema.Array(Schema.String);
// Paged like the settled shelf in the regular list, so hundreds of chats never render at once.
const OTHER_THREADS_INITIAL_COUNT = 10;
const OTHER_THREADS_PAGE_COUNT = 25;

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

export function filterOutBotOwnedSidebarThreads<T extends SidebarBotThreadIdentity>(
  threads: readonly T[],
  bots: readonly SidebarBotOwnershipBot[],
): T[] {
  const botMainThreadIds = new Set<ThreadId>(
    bots.flatMap((bot) => (bot.mainThreadId === null ? [] : [bot.mainThreadId])),
  );
  return threads.filter(
    (thread) => sidebarThreadManagingBotId(thread) === null && !botMainThreadIds.has(thread.id),
  );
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

function BotTreeThreadStatusIndicator({ thread }: { readonly thread: EnvironmentThreadShell }) {
  const gt = useGT();
  const threadKey = scopedThreadKey(scopeThreadRef(thread.environmentId, thread.id));
  const localLastVisitedAt = useUiStateStore((state) => state.threadLastVisitedAtById[threadKey]);
  const statusThread = {
    ...thread,
    lastVisitedAt: resolveThreadLastVisitedAt(thread.lastVisitedAt, localLastVisitedAt),
  };
  const status = resolveSidebarRowStatus(statusThread);
  if (status === "ready" && !hasUnseenCompletion(statusThread)) return null;
  const presentation =
    status === "preparing" || status === "working"
      ? {
          label: gt("Working", { $context: "thread status" }),
          className: "text-info-foreground",
          Icon: CircleDotDashedIcon,
        }
      : status === "waiting"
        ? {
            label: gt("Waiting", { $context: "thread status" }),
            className: "text-sidebar-muted-foreground",
            Icon: CircleDotDashedIcon,
          }
        : status === "approval"
          ? {
              label: gt("Approval", { $context: "thread status: needs approval" }),
              className: "text-warning-foreground",
              Icon: ShieldQuestionIcon,
            }
          : status === "input"
            ? {
                label: gt("Input", { $context: "thread status: needs user input" }),
                className: "text-warning-foreground",
                Icon: MessageCircleQuestionIcon,
              }
            : status === "request"
              ? {
                  label: gt("Request", { $context: "thread status: guest request" }),
                  className: "text-guest-foreground",
                  Icon: MessageCircleQuestionIcon,
                }
              : status === "limited"
                ? {
                    label: gt("Limited", { $context: "thread status: usage limited" }),
                    className: "text-warning-foreground",
                    Icon: CircleAlertIcon,
                  }
                : status === "failed"
                  ? {
                      label: gt("Failed", { $context: "thread status" }),
                      className: "text-error-foreground",
                      Icon: CircleAlertIcon,
                    }
                  : {
                      label: gt("Done", { $context: "thread status" }),
                      className: "text-success-foreground",
                      Icon: CircleCheckIcon,
                    };
  return (
    <span
      className={cn(
        "inline-flex shrink-0 items-center gap-1 text-3xs font-medium",
        presentation.className,
      )}
    >
      <presentation.Icon aria-hidden className="size-3" />
      {presentation.label}
    </span>
  );
}

function BotTreeRelativeTime({ timestamp }: { readonly timestamp: string | null }) {
  const nowMinute = useNowMinute();
  const m = useMessages();
  if (timestamp === null) return null;
  const parts = formatRelativeTime(timestamp, Date.parse(`${nowMinute}:00.000Z`), m);
  if (parts === null) return null;
  return (
    <span className="shrink-0 text-3xs text-sidebar-muted-foreground/80 tabular-nums">
      {parts.suffix === null ? m(msg("now", { $context: "relative time" })) : parts.value}
    </span>
  );
}

function SidebarBotTreeThreadRow({
  thread,
  ownerBotId,
  movable,
  active,
  project,
  projectDisplayName,
  onOpenThread,
}: {
  readonly thread: EnvironmentThreadShell;
  readonly ownerBotId: BotId | null;
  readonly movable: boolean;
  readonly active: boolean;
  readonly project: EnvironmentProject | null;
  readonly projectDisplayName: string | null;
  readonly onOpenThread: (thread: EnvironmentThreadShell) => void;
}) {
  const projectName = projectDisplayName ?? project?.title ?? null;
  return (
    <div className="group/bot-thread relative">
      <button
        type="button"
        aria-current={active ? "page" : undefined}
        data-testid="sidebar-bot-thread-row"
        onClick={() => onOpenThread(thread)}
        className={cn(
          "flex min-h-10 w-full cursor-pointer items-center rounded-md px-2 py-1 text-left outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
          active
            ? "bg-sidebar-row-active text-sidebar-foreground"
            : "text-sidebar-foreground hover:bg-sidebar-row-hover",
        )}
      >
        <span className="min-w-0 flex-1">
          <span className="flex min-w-0 items-center gap-2">
            <span className="min-w-0 flex-1 truncate text-xs font-medium">{thread.title}</span>
            <BotTreeRelativeTime timestamp={resolveThreadActivityTimestamp(thread)} />
          </span>
          <span className="mt-0.5 flex min-w-0 items-center gap-1.5">
            {projectName !== null ? (
              <span className="inline-flex max-w-24 shrink-0 items-center gap-1 rounded-sm bg-sidebar-control-surface px-1 py-0.5 text-3xs text-sidebar-muted-foreground ring-1 ring-sidebar-border/60">
                {project ? <ProjectFavicon project={project} className="size-3 shrink-0" /> : null}
                <span className="min-w-0 truncate">{projectName}</span>
              </span>
            ) : null}
            <BotTreeThreadStatusIndicator thread={thread} />
          </span>
        </span>
      </button>
      {movable ? (
        <BotThreadMoveMenu
          className="absolute top-1 right-1 rounded-md bg-sidebar-row-hover opacity-0 group-hover/bot-thread:opacity-100 has-focus-visible:opacity-100 has-data-popup-open:opacity-100"
          ownerBotId={ownerBotId}
          threadId={thread.id}
        />
      ) : null}
    </div>
  );
}

function SidebarBotTreeThreadList({
  threads,
  activeThreadKey,
  projectByKey,
  projectDisplayNameByKey,
  onOpenThread,
  ownerBotId,
  primaryEnvironmentId,
}: {
  readonly ownerBotId: BotId | null;
  readonly primaryEnvironmentId: EnvironmentId | null;
  readonly threads: readonly EnvironmentThreadShell[];
  readonly activeThreadKey: string | null;
  readonly projectByKey: ReadonlyMap<string, EnvironmentProject>;
  readonly projectDisplayNameByKey: ReadonlyMap<string, string>;
  readonly onOpenThread: (thread: EnvironmentThreadShell) => void;
}) {
  return (
    <ul className="flex flex-col gap-px py-0.5">
      {threads.map((thread) => {
        const threadKey = scopedThreadKey(scopeThreadRef(thread.environmentId, thread.id));
        const projectKey = `${thread.environmentId}:${thread.projectId}`;
        return (
          <li key={threadKey}>
            <SidebarBotTreeThreadRow
              thread={thread}
              ownerBotId={ownerBotId}
              movable={thread.environmentId === primaryEnvironmentId}
              active={activeThreadKey === threadKey}
              project={projectByKey.get(projectKey) ?? null}
              projectDisplayName={projectDisplayNameByKey.get(projectKey) ?? null}
              onOpenThread={onOpenThread}
            />
          </li>
        );
      })}
    </ul>
  );
}

function SidebarBotTreeOtherGroup({
  threads,
  activeThreadKey,
  projectByKey,
  projectDisplayNameByKey,
  onOpenThread,
}: {
  readonly threads: readonly EnvironmentThreadShell[];
  readonly activeThreadKey: string | null;
  readonly projectByKey: ReadonlyMap<string, EnvironmentProject>;
  readonly projectDisplayNameByKey: ReadonlyMap<string, string>;
  readonly onOpenThread: (thread: EnvironmentThreadShell) => void;
}) {
  const primaryEnvironmentId = usePrimaryEnvironmentId();
  const gt = useGT();
  const [collapsed, setCollapsed] = useLocalStorage(
    "r3code:sidebar-bot-mode-other-collapsed",
    false,
    Schema.Boolean,
  );
  const [visibleCount, setVisibleCount] = useState(OTHER_THREADS_INITIAL_COUNT);
  const visibleThreads = (() => {
    const visible = threads.slice(0, visibleCount);
    // The open thread stays reachable even when it sits past the shown page.
    const activeThread = threads.find(
      (thread) =>
        activeThreadKey === scopedThreadKey(scopeThreadRef(thread.environmentId, thread.id)),
    );
    return activeThread === undefined || visible.includes(activeThread)
      ? visible
      : [...visible, activeThread];
  })();
  const hiddenCount = threads.length - visibleThreads.length;
  return (
    <li className="list-none" data-testid="sidebar-bot-mode-other-group">
      <button
        type="button"
        aria-expanded={!collapsed}
        onClick={() => setCollapsed((current) => !current)}
        className="flex h-8 w-full cursor-pointer items-center gap-0.5 rounded-md pr-2 text-left text-sidebar-muted-foreground outline-none hover:bg-sidebar-row-hover hover:text-sidebar-foreground focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
      >
        <span className="flex size-6 shrink-0 items-center justify-center">
          <ChevronDownIcon
            aria-hidden
            className={cn("size-3.5 transition-transform", collapsed && "-rotate-90")}
          />
        </span>
        <span className="min-w-0 flex-1 truncate text-xs font-medium">
          <T>Other threads</T>
        </span>
        <span className="shrink-0 text-3xs tabular-nums">{threads.length}</span>
      </button>
      {collapsed ? null : (
        <div className="ml-6 border-l border-sidebar-border/70 pl-2">
          <SidebarBotTreeThreadList
            threads={visibleThreads}
            activeThreadKey={activeThreadKey}
            projectByKey={projectByKey}
            projectDisplayNameByKey={projectDisplayNameByKey}
            onOpenThread={onOpenThread}
            ownerBotId={null}
            primaryEnvironmentId={primaryEnvironmentId}
          />
          {hiddenCount > 0 ? (
            <button
              type="button"
              data-testid="sidebar-bot-mode-other-more"
              onClick={() => setVisibleCount((current) => current + OTHER_THREADS_PAGE_COUNT)}
              className="flex h-7 w-full cursor-pointer items-center gap-1.5 rounded-md px-2 text-xs text-sidebar-muted-foreground outline-none hover:bg-sidebar-row-hover hover:text-sidebar-foreground focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
            >
              <ChevronDownIcon aria-hidden className="size-3.5 shrink-0" />
              {gt("{count, plural, one {Show {count} more} other {Show {count} more}}", {
                count: Math.min(hiddenCount, OTHER_THREADS_PAGE_COUNT),
              })}
            </button>
          ) : null}
        </div>
      )}
    </li>
  );
}

function SidebarBotTreeGroup({
  bot,
  threads,
  expanded,
  selected,
  activeThreadKey,
  projectByKey,
  projectDisplayNameByKey,
  onToggleExpanded,
  onOpenBot,
  onOpenThread,
}: {
  readonly bot: BotWithLiveState;
  readonly threads: readonly EnvironmentThreadShell[];
  readonly expanded: boolean;
  readonly selected: boolean;
  readonly activeThreadKey: string | null;
  readonly projectByKey: ReadonlyMap<string, EnvironmentProject>;
  readonly projectDisplayNameByKey: ReadonlyMap<string, string>;
  readonly onToggleExpanded: (botId: BotId) => void;
  readonly onOpenBot: (botId: BotId) => void;
  readonly onOpenThread: (thread: EnvironmentThreadShell) => void;
}) {
  const gt = useGT();
  const primaryEnvironmentId = usePrimaryEnvironmentId();
  const m = useMessages();
  const pendingCount = bot.pendingApprovalsCount + bot.pendingQuestionsCount;
  const detail = bot.activity === "idle" ? `@${bot.handle}` : m(botActivityLabel(bot.activity));
  return (
    <li className="list-none">
      <div
        className={cn(
          "flex items-center gap-0.5 rounded-md pr-1",
          selected ? "bg-sidebar-row-active" : "hover:bg-sidebar-row-hover",
        )}
      >
        <button
          type="button"
          aria-expanded={expanded}
          aria-label={
            expanded
              ? gt("Collapse {bot}", { bot: bot.name })
              : gt("Expand {bot}", { bot: bot.name })
          }
          onClick={() => onToggleExpanded(bot.id)}
          className="flex size-6 shrink-0 cursor-pointer items-center justify-center rounded-sm text-sidebar-muted-foreground outline-none hover:text-sidebar-foreground focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
        >
          <ChevronDownIcon
            aria-hidden
            className={cn("size-3.5 transition-transform", !expanded && "-rotate-90")}
          />
        </button>
        <button
          type="button"
          aria-current={selected ? "page" : undefined}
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
      </div>
      {expanded ? (
        <div className="ml-6 border-l border-sidebar-border/70 pl-2">
          {threads.length === 0 ? (
            <p className="px-2 py-1.5 text-xs text-sidebar-muted-foreground/75">
              <T>No threads yet</T>
            </p>
          ) : (
            <SidebarBotTreeThreadList
              threads={threads}
              activeThreadKey={activeThreadKey}
              projectByKey={projectByKey}
              projectDisplayNameByKey={projectDisplayNameByKey}
              onOpenThread={onOpenThread}
              ownerBotId={bot.id}
              primaryEnvironmentId={primaryEnvironmentId}
            />
          )}
        </div>
      ) : null}
    </li>
  );
}

export function SidebarBotModeTree({
  state,
  threads,
  activeThreadKey,
  projectByKey,
  projectDisplayNameByKey,
  onOpenThread,
}: {
  readonly state: Pick<SidebarBotsState, "bots" | "treeShown" | "exitBotMode">;
  readonly threads: readonly EnvironmentThreadShell[];
  readonly activeThreadKey: string | null;
  readonly projectByKey: ReadonlyMap<string, EnvironmentProject>;
  readonly projectDisplayNameByKey: ReadonlyMap<string, string>;
  readonly onOpenThread: (thread: EnvironmentThreadShell) => void;
}) {
  const { bots, exitBotMode: onExitBotMode } = state;
  const onOpenBot = useOpenBotWorkspace();
  const selectedBotId = useSelectedSidebarBotId();
  const gt = useGT();
  const [collapsedBotIds, setCollapsedBotIds] = useLocalStorage(
    "r3code:sidebar-bot-mode-collapsed-bots",
    [] as string[],
    CollapsedBotIdsSchema,
  );
  if (!state.treeShown) return null;
  const groups = groupSidebarBotThreads(bots, threads);
  const otherThreads = sidebarBotModeOtherThreads(bots, threads);
  const toggleBotExpanded = (botId: BotId) => {
    setCollapsedBotIds((current) =>
      current.includes(botId) ? current.filter((id) => id !== botId) : [...current, botId],
    );
  };

  return (
    <section
      aria-label={gt("Bot mode")}
      className="flex flex-col"
      data-testid="sidebar-bot-mode-tree"
    >
      <div className="mb-1 flex h-8 items-center px-1">
        <Button size="xs" variant="ghost-muted" onClick={onExitBotMode}>
          <ArrowLeftIcon aria-hidden />
          <T>All threads</T>
        </Button>
      </div>
      {groups.length === 0 ? (
        <p className="px-3 py-2 text-xs text-sidebar-muted-foreground">
          <T>No bots yet</T>
        </p>
      ) : null}
      {groups.length === 0 && otherThreads.length === 0 ? null : (
        <ul className="flex flex-col gap-1">
          {groups.map(({ bot, threads: botThreads }) => {
            const fullBot = bots.find((candidate) => candidate.id === bot.id);
            return fullBot === undefined ? null : (
              <SidebarBotTreeGroup
                key={bot.id}
                bot={fullBot}
                threads={botThreads}
                expanded={!collapsedBotIds.includes(bot.id)}
                selected={selectedBotId === bot.id}
                activeThreadKey={activeThreadKey}
                projectByKey={projectByKey}
                projectDisplayNameByKey={projectDisplayNameByKey}
                onToggleExpanded={toggleBotExpanded}
                onOpenBot={onOpenBot}
                onOpenThread={onOpenThread}
              />
            );
          })}
          {otherThreads.length > 0 ? (
            <SidebarBotTreeOtherGroup
              threads={otherThreads}
              activeThreadKey={activeThreadKey}
              projectByKey={projectByKey}
              projectDisplayNameByKey={projectDisplayNameByKey}
              onOpenThread={onOpenThread}
            />
          ) : null}
        </ul>
      )}
    </section>
  );
}
