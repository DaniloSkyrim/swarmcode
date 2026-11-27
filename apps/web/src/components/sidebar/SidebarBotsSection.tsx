import type { BotId, BotWithLiveState } from "@t3tools/contracts";
import { T, useGT } from "gt-react";
import { BotIcon, PlusIcon } from "lucide-react";

import { cn } from "~/lib/utils";
import { BotAvatarBadge } from "../bots/BotAvatarBadge";
import { BotStatusDot } from "../bots/BotStatusDot";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { CollapsibleSectionHeader } from "../ui/collapsible-section-header";

export interface SidebarBotsSummary {
  readonly count: number;
  readonly pendingApprovalsCount: number;
  readonly pendingQuestionsCount: number;
  readonly attentionCount: number;
  readonly hasAttention: boolean;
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
  const gt = useGT();
  const detailKind = sidebarBotDetailKind(bot);
  const detail =
    detailKind === "working"
      ? gt("Working", { $context: "bot status" })
      : detailKind === "needs_approval"
        ? gt("Needs approval", { $context: "bot status" })
        : detailKind === "needs_input"
          ? gt("Needs input", { $context: "bot status" })
          : detailKind === "error"
            ? gt("Error", { $context: "bot status" })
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
        "flex min-h-11 w-full cursor-pointer items-center gap-2 rounded-md px-2 py-1.5 text-left outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
        selected
          ? "bg-sidebar-row-active text-sidebar-foreground light:ring-1 light:ring-inset light:ring-sidebar-border/70"
          : "text-sidebar-foreground hover:bg-sidebar-row-hover",
      )}
    >
      <BotAvatarBadge avatar={bot.avatar} size="sm" />
      <span className="min-w-0 flex-1">
        <span className="flex min-w-0 items-center gap-1.5">
          <span className="min-w-0 flex-1 truncate text-sm font-medium">{bot.name}</span>
          {pendingCount > 0 ? (
            <Badge size="sm" variant={bot.pendingApprovalsCount > 0 ? "warning" : "info"}>
              {pendingCount}
            </Badge>
          ) : null}
        </span>
        <span className="mt-0.5 flex min-w-0 items-center gap-1.5 text-xs text-sidebar-muted-foreground">
          <BotStatusDot status={bot.activity} decorative />
          <span className="min-w-0 truncate">{detail}</span>
        </span>
      </span>
    </button>
  );
}

export function SidebarBotsSection({
  bots,
  selectedBotId = null,
  expanded,
  onToggleExpanded,
  onSelectBot,
  onCreateBot,
}: {
  readonly bots: readonly BotWithLiveState[];
  readonly selectedBotId?: BotId | null;
  readonly expanded: boolean;
  readonly onToggleExpanded: () => void;
  readonly onSelectBot: (botId: BotId) => void;
  readonly onCreateBot: () => void;
}) {
  const gt = useGT();
  const visibleBots = visibleSidebarBots(bots);
  const summary = summarizeSidebarBots(bots);
  return (
    <section aria-label={gt("Bots")} className="group/bots-section">
      <div className="flex items-center gap-0.5">
        <div className="min-w-0 flex-1">
          <CollapsibleSectionHeader
            expanded={expanded}
            onClick={onToggleExpanded}
            accessory={
              <span className="flex shrink-0 items-center gap-1.5">
                {summary.hasAttention ? (
                  <span className="size-1.5 rounded-full bg-warning">
                    <span className="sr-only">
                      <T>One or more bots need you</T>
                    </span>
                  </span>
                ) : null}
                {summary.count > 0 ? (
                  <span className="text-3xs leading-none text-sidebar-muted-foreground tabular-nums">
                    {summary.count}
                  </span>
                ) : null}
              </span>
            }
          >
            <span className="flex min-w-0 items-center gap-2">
              <BotIcon aria-hidden className="size-3.5 shrink-0" />
              <span className="truncate">
                <T>Bots</T>
              </span>
            </span>
          </CollapsibleSectionHeader>
        </div>
        <Button
          size="icon-xs"
          variant="ghost-muted"
          aria-label={gt("Create bot")}
          onClick={onCreateBot}
        >
          <PlusIcon aria-hidden />
        </Button>
      </div>
      {expanded ? (
        visibleBots.length === 0 ? (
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
          <ul className="mt-1 flex flex-col gap-px">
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
        )
      ) : null}
    </section>
  );
}
