import { resolveBotBeePersonality } from "@t3tools/shared/beePersonality";
import { T, useGT, useMessages, plural, part } from "gt-react";
import {
  AlertTriangleIcon,
  ArchiveIcon,
  MessageSquareIcon,
  PlugIcon,
  RotateCcwIcon,
  SlidersHorizontalIcon,
  Trash2Icon,
} from "lucide-react";

import { ConnectedAgyBotLiveStatusStrip } from "~/agy/bots";
import { cn } from "~/lib/utils";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { BotBeeAvatar } from "./bee/BotBeeAvatar";
import { botActivityLabel } from "./BotStatusDot";
import { BOT_RUNTIME_MODE_LABELS } from "./botRuntimeModes";
import {
  botHiveArchetypeLabel,
  botHivePendingCount,
  botHiveStatusBadgeVariant,
  botHiveStatusLine,
  type HiveBot,
} from "./botHive.logic";

export interface BotHiveCardProps {
  readonly bot: HiveBot;
  readonly modelLabel: string | null;
  readonly machineLabel?: string | null | undefined;
  readonly archived?: boolean | undefined;
  readonly busy?: boolean | undefined;
  readonly onOpenChat: (bot: HiveBot) => void;
  readonly onManage?: ((bot: HiveBot) => void) | undefined;
  readonly onArchive?: ((bot: HiveBot) => void) | undefined;
  readonly onRestore?: ((bot: HiveBot) => void) | undefined;
  readonly onRequestDelete?: ((bot: HiveBot) => void) | undefined;
}

export function BotHiveCard({
  bot,
  modelLabel,
  machineLabel = null,
  archived: archivedProp,
  busy = false,
  onOpenChat,
  onManage,
  onArchive,
  onRestore,
  onRequestDelete,
}: BotHiveCardProps) {
  const archived = archivedProp ?? bot.archivedAt !== null;
  const gt = useGT();
  const m = useMessages();
  const personality = resolveBotBeePersonality(bot);
  const pendingCount = botHivePendingCount(bot);
  const statusLine = botHiveStatusLine(bot, m);
  const statusVariant = botHiveStatusBadgeVariant(bot);
  const archetypeLabel = botHiveArchetypeLabel(personality.archetype, m);
  const runtimeModeLabel =
    bot.defaultRuntimeMode !== null ? m(BOT_RUNTIME_MODE_LABELS[bot.defaultRuntimeMode]) : null;
  const needsAttention =
    !archived &&
    (pendingCount > 0 ||
      bot.activity === "needs_approval" ||
      bot.activity === "needs_input" ||
      bot.activity === "error");

  return (
    <article
      data-testid="bot-hive-card"
      data-bot-id={bot.id}
      data-bot-archived={archived ? "true" : "false"}
      className={cn(
        "group flex flex-col rounded-xl border bg-card text-card-foreground transition-colors",
        archived
          ? "border-border/70 bg-muted/35 opacity-85 hover:opacity-100"
          : needsAttention
            ? "border-warning/40 hover:border-warning/60"
            : "border-border hover:border-foreground/20",
      )}
    >
      <div className="flex flex-1 flex-col gap-3 p-4">
        <div className="flex items-start gap-3">
          <div className="shrink-0">
            <BotBeeAvatar
              bot={bot}
              activity={archived ? undefined : bot.activity}
              archivedAt={bot.archivedAt}
              tier="card"
              size={52}
            />
          </div>
          <div className="min-w-0 flex-1">
            <div className="flex items-start justify-between gap-2">
              <div className="min-w-0">
                {archived ? (
                  <h3 className="truncate text-sm font-semibold text-foreground">{bot.name}</h3>
                ) : (
                  <button
                    type="button"
                    onClick={() => onOpenChat(bot)}
                    className="block max-w-full cursor-pointer truncate text-left text-sm font-semibold text-foreground outline-none hover:underline focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
                  >
                    {bot.name}
                  </button>
                )}
                <p className="truncate font-mono text-xs text-muted-foreground">@{bot.handle}</p>
              </div>
              <Badge size="sm" variant={statusVariant}>
                {archived ? <T>Archived</T> : m(botActivityLabel(bot.activity))}
              </Badge>
            </div>
            {bot.title ? (
              <p className="mt-1 truncate text-xs text-muted-foreground">{bot.title}</p>
            ) : null}
          </div>
        </div>

        <p className="text-xs text-foreground/85">{statusLine}</p>

        {!archived ? (
          <ConnectedAgyBotLiveStatusStrip
            environmentId={bot.environmentId}
            botId={bot.id}
            compact
          />
        ) : null}

        <div className="mt-auto flex flex-wrap items-center gap-1.5">
          <Badge size="sm" variant="outline">
            {archetypeLabel}
          </Badge>
          <Badge size="sm" variant="secondary">
            {modelLabel ?? gt`Default model`}
          </Badge>
          {runtimeModeLabel !== null ? (
            <Badge size="sm" variant="outline">
              {runtimeModeLabel}
            </Badge>
          ) : null}
          {bot.connectedAppIds.length > 0 ? (
            <Badge size="sm" variant="outline">
              <PlugIcon aria-hidden />
              {gt`${plural({ count: bot.connectedAppIds.length }, { one: part`${{ count: bot.connectedAppIds.length }} app`, other: part`${{ count: bot.connectedAppIds.length }} apps` })}`}
            </Badge>
          ) : null}
          {machineLabel !== null ? (
            <Badge size="sm" variant="outline">
              {machineLabel}
            </Badge>
          ) : null}
          {!archived && bot.identityDrift ? (
            <Badge size="sm" variant="warning">
              <AlertTriangleIcon aria-hidden />
              <T>Identity drift</T>
            </Badge>
          ) : null}
        </div>
      </div>

      <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border/70 px-3 py-2">
        {archived ? (
          <>
            <Button
              size="xs"
              variant="outline"
              disabled={busy}
              data-testid="bot-hive-restore-button"
              onClick={() => onRestore?.(bot)}
            >
              <RotateCcwIcon aria-hidden />
              <T>Restore</T>
            </Button>
            <Button
              size="xs"
              variant="destructive-outline"
              disabled={busy}
              data-testid="bot-hive-delete-button"
              onClick={() => onRequestDelete?.(bot)}
            >
              <Trash2Icon aria-hidden />
              <T>Delete</T>
            </Button>
          </>
        ) : (
          <>
            <div className="flex items-center gap-1.5">
              <Button
                size="xs"
                variant="outline"
                disabled={busy}
                data-testid="bot-hive-open-chat-button"
                onClick={() => onOpenChat(bot)}
              >
                <MessageSquareIcon aria-hidden />
                <T>Open chat</T>
              </Button>
              <Button
                size="xs"
                variant="ghost-muted"
                disabled={busy}
                data-testid="bot-hive-manage-button"
                onClick={() => (onManage ? onManage(bot) : onOpenChat(bot))}
              >
                <SlidersHorizontalIcon aria-hidden />
                <T>Manage</T>
              </Button>
            </div>
            {onArchive ? (
              <Button
                size="icon-xs"
                variant="ghost-muted"
                disabled={busy}
                aria-label={gt`Archive ${{ name: bot.name }}`}
                data-testid="bot-hive-archive-button"
                onClick={() => onArchive(bot)}
              >
                <ArchiveIcon aria-hidden />
              </Button>
            ) : null}
          </>
        )}
      </div>
    </article>
  );
}
