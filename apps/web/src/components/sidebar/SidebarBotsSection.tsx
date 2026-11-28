import type { BotActivityStatus, BotId, BotWithLiveState } from "@t3tools/contracts";
import * as Schema from "effect/Schema";
import { msg, T, useGT, useMessages } from "gt-react";
import {
  BotIcon,
  ChevronDownIcon,
  CircleUserRoundIcon,
  ListIcon,
  ListTreeIcon,
  PlusIcon,
} from "lucide-react";

import { useLocalStorage } from "~/hooks/useLocalStorage";
import { cn } from "~/lib/utils";
import { BotAvatarBadge } from "../bots/BotAvatarBadge";
import { BotStatusDot } from "../bots/BotStatusDot";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { ScrollArea } from "../ui/scroll-area";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { Toggle } from "../ui/toggle";

export interface SidebarBotsSummary {
  readonly count: number;
  readonly pendingApprovalsCount: number;
  readonly pendingQuestionsCount: number;
  readonly attentionCount: number;
  readonly hasAttention: boolean;
}

const SidebarBotsDisplayModeSchema = Schema.Literals(["avatars", "expanded", "collapsed"]);
type SidebarBotsDisplayMode = typeof SidebarBotsDisplayModeSchema.Type;

const BOT_STATUS_MESSAGES = {
  working: msg("Working", { $context: "bot status" }),
  needs_approval: msg("Needs approval", { $context: "bot status" }),
  needs_input: msg("Needs input", { $context: "bot status" }),
  error: msg("Error", { $context: "bot status" }),
  idle: msg("Idle", { $context: "bot status" }),
} as const satisfies Record<BotActivityStatus, string>;

export function sidebarBotActivityMessage(status: BotActivityStatus): string {
  return BOT_STATUS_MESSAGES[status];
}

export function nextSidebarBotsDisplayMode(mode: SidebarBotsDisplayMode): SidebarBotsDisplayMode {
  return mode === "avatars" ? "expanded" : mode === "expanded" ? "collapsed" : "avatars";
}

export function visibleSidebarBots(bots: readonly BotWithLiveState[]): readonly BotWithLiveState[] {
  return bots.filter((bot) => bot.archivedAt === null);
}

export function summarizeSidebarBots(bots: readonly BotWithLiveState[]): SidebarBotsSummary {
  const visible = visibleSidebarBots(bots);
  const pendingApprovalsCount = visible.reduce(
    (count, bot) => count + bot.pendingApprovalsCount,
    0,
  );
  const pendingQuestionsCount = visible.reduce(
    (count, bot) => count + bot.pendingQuestionsCount,
    0,
  );
  const attentionCount = pendingApprovalsCount + pendingQuestionsCount;
  return {
    count: visible.length,
    pendingApprovalsCount,
    pendingQuestionsCount,
    attentionCount,
    hasAttention: attentionCount > 0,
  };
}

export function sidebarBotDetailKind(
  bot: Pick<BotWithLiveState, "activity" | "title" | "handle">,
): BotWithLiveState["activity"] | "title" | "handle" {
  return bot.activity === "idle" ? (bot.title === undefined ? "handle" : "title") : bot.activity;
}

function pendingBotCount(bot: BotWithLiveState): number {
  return bot.pendingApprovalsCount + bot.pendingQuestionsCount;
}

function SidebarBotRow({
  bot,
  selected,
  onSelect,
}: {
  readonly bot: BotWithLiveState;
  readonly selected: boolean;
  readonly onSelect: () => void;
}) {
  const m = useMessages();
  const detailKind = sidebarBotDetailKind(bot);
  const detail =
    detailKind === "working" ||
    detailKind === "needs_approval" ||
    detailKind === "needs_input" ||
    detailKind === "error" ||
    detailKind === "idle"
      ? m(sidebarBotActivityMessage(detailKind))
      : detailKind === "title"
        ? bot.title
        : `@${bot.handle}`;
  const pendingCount = pendingBotCount(bot);
  return (
    <button
      type="button"
      aria-current={selected ? "page" : undefined}
      data-testid="sidebar-bot-row"
      onClick={onSelect}
      className={cn(
        "flex min-h-10 w-full cursor-pointer items-center gap-2 rounded-md px-2 py-1.5 text-left outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
        selected
          ? "bg-sidebar-row-active text-sidebar-foreground light:ring-1 light:ring-inset light:ring-sidebar-border/70"
          : "text-sidebar-foreground hover:bg-sidebar-row-hover",
      )}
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
          <span className="min-w-0 flex-1 truncate text-sm font-medium">{bot.name}</span>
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
  );
}

function SidebarBotAvatarButton({
  bot,
  selected,
  onSelect,
}: {
  readonly bot: BotWithLiveState;
  readonly selected: boolean;
  readonly onSelect: () => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const status = m(sidebarBotActivityMessage(bot.activity));
  const label = gt("{name} · {status}", { name: bot.name, status });
  return (
    <SharedTooltipTrigger
      render={
        <button
          type="button"
          aria-current={selected ? "page" : undefined}
          aria-label={label}
          data-testid="sidebar-bot-avatar"
          onClick={onSelect}
          className={cn(
            "relative inline-flex size-7 shrink-0 cursor-pointer rounded-full outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
            selected ? "ring-2 ring-primary" : "hover:ring-2 hover:ring-sidebar-foreground/25",
          )}
        />
      }
      label={label}
      side="bottom"
    >
      <BotAvatarBadge avatar={bot.avatar} size="md" />
      <BotStatusDot
        status={bot.activity}
        decorative
        className="absolute -right-0.5 -bottom-0.5 size-2.5 ring-2 ring-sidebar"
      />
    </SharedTooltipTrigger>
  );
}

function SidebarBotAvatarStrip({
  bots,
  selectedBotId,
  onSelectBot,
  onCreateBot,
}: {
  readonly bots: readonly BotWithLiveState[];
  readonly selectedBotId: BotId | null;
  readonly onSelectBot: (botId: BotId) => void;
  readonly onCreateBot: () => void;
}) {
  const gt = useGT();
  return (
    <div className="mt-1 h-9" data-testid="sidebar-bot-avatar-strip">
      <ScrollArea hideScrollbars>
        <div className="flex h-full w-max items-center gap-1.5 px-1">
          {bots.map((bot) => (
            <SidebarBotAvatarButton
              key={bot.id}
              bot={bot}
              selected={selectedBotId === bot.id}
              onSelect={() => onSelectBot(bot.id)}
            />
          ))}
          <SharedTooltipTrigger
            render={
              // Built like the avatar buttons beside it, so it is the same circle at every size.
              <button
                type="button"
                aria-label={gt("Create bot")}
                data-testid="sidebar-bot-avatar-create"
                onClick={onCreateBot}
                className="inline-flex size-7 shrink-0 cursor-pointer items-center justify-center rounded-full border border-sidebar-border bg-sidebar text-sidebar-muted-foreground outline-none hover:bg-sidebar-row-hover hover:text-sidebar-foreground focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring [&_svg]:size-3.5"
              />
            }
            label={gt("Create bot")}
            side="bottom"
          >
            <PlusIcon aria-hidden />
          </SharedTooltipTrigger>
        </div>
      </ScrollArea>
    </div>
  );
}

export function SidebarBotsSection({
  bots,
  selectedBotId = null,
  botModeEnabled,
  onToggleBotMode,
  onSelectBot,
  onCreateBot,
}: {
  readonly bots: readonly BotWithLiveState[];
  readonly selectedBotId?: BotId | null;
  readonly botModeEnabled: boolean;
  readonly onToggleBotMode: () => void;
  readonly onSelectBot: (botId: BotId) => void;
  readonly onCreateBot: () => void;
}) {
  const gt = useGT();
  const [displayMode, setDisplayMode] = useLocalStorage(
    "r3code:sidebar-bots-mode",
    "avatars" as SidebarBotsDisplayMode,
    SidebarBotsDisplayModeSchema,
  );
  const visibleBots = visibleSidebarBots(bots);
  const summary = summarizeSidebarBots(bots);
  const nextMode = nextSidebarBotsDisplayMode(displayMode);
  const displayModeLabel =
    displayMode === "avatars"
      ? gt("Avatar strip", { $context: "bots sidebar display mode" })
      : displayMode === "expanded"
        ? gt("Expanded list", { $context: "bots sidebar display mode" })
        : gt("Collapsed", { $context: "bots sidebar display mode" });
  const nextDisplayModeLabel =
    nextMode === "avatars"
      ? gt("Avatar strip", { $context: "bots sidebar display mode" })
      : nextMode === "expanded"
        ? gt("Expanded list", { $context: "bots sidebar display mode" })
        : gt("Collapsed", { $context: "bots sidebar display mode" });
  const displayModeTooltip = gt("Bot display: {mode}. Click for {next}", {
    mode: displayModeLabel,
    next: nextDisplayModeLabel,
  });
  const DisplayModeIcon =
    displayMode === "avatars"
      ? CircleUserRoundIcon
      : displayMode === "expanded"
        ? ListIcon
        : ChevronDownIcon;

  return (
    <section aria-label={gt("Bots")} className="group/bots-section">
      <div className="flex h-8 items-center gap-1 px-1">
        <div className="flex min-w-0 flex-1 items-center gap-2 px-1 text-xs font-medium text-sidebar-muted-foreground">
          <BotIcon aria-hidden className="size-3.5 shrink-0" />
          <span className="truncate">
            <T>Bots</T>
          </span>
          {summary.hasAttention ? (
            <span className="size-1.5 shrink-0 rounded-full bg-warning">
              <span className="sr-only">
                <T>One or more bots need you</T>
              </span>
            </span>
          ) : null}
          {summary.count > 0 ? (
            <span className="shrink-0 text-3xs leading-none text-sidebar-muted-foreground/80 tabular-nums">
              {summary.count}
            </span>
          ) : null}
        </div>
        <div className="flex shrink-0 items-center gap-0.5">
          <SharedTooltipTrigger
            render={
              <Toggle
                aria-label={gt("Bot Mode")}
                pressed={botModeEnabled}
                size="xs"
                variant="ghost"
                onPressedChange={onToggleBotMode}
              />
            }
            label={gt("Bot Mode: organize sidebar by bots and their threads")}
            side="bottom"
          >
            <ListTreeIcon aria-hidden className="size-3.5" />
          </SharedTooltipTrigger>
          <SharedTooltipTrigger
            render={
              <Button
                size="icon-xs"
                variant="ghost-muted"
                aria-label={displayModeTooltip}
                data-testid="sidebar-bots-display-mode"
                onClick={() => setDisplayMode(nextMode)}
              />
            }
            label={displayModeTooltip}
            side="bottom"
          >
            <DisplayModeIcon aria-hidden className="size-3.5" />
          </SharedTooltipTrigger>
          <SharedTooltipTrigger
            render={
              <Button
                size="icon-xs"
                variant="ghost-muted"
                aria-label={gt("Create bot")}
                onClick={onCreateBot}
              />
            }
            label={gt("Create bot")}
            side="bottom"
          >
            <PlusIcon aria-hidden />
          </SharedTooltipTrigger>
        </div>
      </div>
      {displayMode === "collapsed" ? null : visibleBots.length === 0 ? (
        displayMode === "expanded" ? (
          <div className="mt-1 rounded-lg border border-dashed border-sidebar-border px-3 py-3 text-center">
            <BotIcon aria-hidden className="mx-auto size-4 text-sidebar-muted-foreground" />
            <p className="mt-2 text-xs text-sidebar-muted-foreground">
              <T>Automate recurring work with a dedicated bot.</T>
            </p>
            <div className="mt-3 flex justify-center">
              <Button size="xs" variant="outline" onClick={onCreateBot}>
                <PlusIcon aria-hidden />
                <T>Create your first Bot</T>
              </Button>
            </div>
          </div>
        ) : (
          <SidebarBotAvatarStrip
            bots={visibleBots}
            selectedBotId={selectedBotId}
            onSelectBot={onSelectBot}
            onCreateBot={onCreateBot}
          />
        )
      ) : displayMode === "avatars" ? (
        <SidebarBotAvatarStrip
          bots={visibleBots}
          selectedBotId={selectedBotId}
          onSelectBot={onSelectBot}
          onCreateBot={onCreateBot}
        />
      ) : (
        <ul className="mt-1 flex flex-col gap-px" data-testid="sidebar-bot-expanded-list">
          {visibleBots.map((bot) => (
            <li key={bot.id}>
              <SidebarBotRow
                bot={bot}
                selected={selectedBotId === bot.id}
                onSelect={() => onSelectBot(bot.id)}
              />
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
