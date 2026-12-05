import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";
import type { BotId, EnvironmentId, ThreadId } from "@t3tools/contracts";
import { T, useGT, Var, plural, part } from "gt-react";
import {
  ChevronDownIcon,
  ChevronRightIcon,
  MessageCircleQuestionIcon,
  ShieldAlertIcon,
} from "lucide-react";
import { useState } from "react";

import { resolveThreadListRowStatus } from "@t3tools/client-runtime/state/thread-status";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { BotBeeAvatar } from "./bee/BotBeeAvatar";
import { botThreadOwners, threadOwnerKey } from "./botActivity";
import { botHivePendingCount, type HiveBot } from "./botHive.logic";

export interface BotWaitingThreadContext {
  readonly title: string;
  readonly projectTitle?: string | undefined;
}

interface WaitingThreadItem {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly title: string;
  readonly kind: "approval" | "input";
  readonly updatedAt: string;
}

export interface BotWaitingDeckProps {
  readonly bots: readonly HiveBot[];
  readonly threads: readonly EnvironmentThreadShell[];
  readonly threadContextByKey?: (
    environmentId: EnvironmentId,
    threadId: ThreadId,
  ) => BotWaitingThreadContext | undefined;
  readonly onOpenThread: (environmentId: EnvironmentId, threadId: ThreadId) => void;
  readonly onOpenBot: (botId: BotId) => void;
}

function WaitingThreadRow({
  bot,
  item,
  context,
  onOpenBot,
  onOpenThread,
}: {
  readonly bot: HiveBot;
  readonly item: WaitingThreadItem;
  readonly context: BotWaitingThreadContext | undefined;
  readonly onOpenBot: (botId: BotId) => void;
  readonly onOpenThread: (environmentId: EnvironmentId, threadId: ThreadId) => void;
}) {
  const gt = useGT();
  const isApproval = item.kind === "approval";
  const activity = isApproval ? "needs_approval" : "needs_input";

  return (
    <div
      className={
        isApproval
          ? "flex items-start gap-3 rounded-lg border border-warning/30 bg-background/85 px-3 py-2.5"
          : "flex items-start gap-3 rounded-lg border border-info/30 bg-background/85 px-3 py-2.5"
      }
      data-testid="bot-waiting-deck-item"
    >
      <div className="shrink-0 pt-0.5">
        <BotBeeAvatar bot={bot} activity={activity} tier="card" size={36} />
      </div>
      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-center gap-1.5">
          <button
            type="button"
            onClick={() => onOpenBot(bot.id)}
            className="cursor-pointer truncate text-xs font-semibold text-foreground outline-none hover:underline focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
          >
            {bot.name}
          </button>
          <span className="truncate font-mono text-2xs text-muted-foreground">@{bot.handle}</span>
          <Badge size="sm" variant={isApproval ? "warning" : "info"}>
            {isApproval ? (
              <>
                <ShieldAlertIcon aria-hidden />
                <T>Approval needed</T>
              </>
            ) : (
              <>
                <MessageCircleQuestionIcon aria-hidden />
                <T>Input needed</T>
              </>
            )}
          </Badge>
        </div>
        <p className="mt-1 truncate text-sm font-medium text-foreground">
          {context?.title ?? item.title}
        </p>
        {context?.projectTitle ? (
          <div className="mt-0.5 flex min-w-0 flex-wrap items-center gap-1.5 text-xs text-muted-foreground">
            <Badge size="sm" variant="outline">
              {context.projectTitle}
            </Badge>
          </div>
        ) : null}
      </div>
      <Button
        size="xs"
        variant="ghost-muted"
        aria-label={gt`Open thread for ${{ name: bot.name }}`}
        onClick={() => onOpenThread(item.environmentId, item.threadId)}
      >
        <T>Open thread</T>
        <ChevronRightIcon aria-hidden />
      </Button>
    </div>
  );
}

/**
 * Surfaces waiting approvals and input requests derived directly from each bot's owned threads.
 */
function BotWaitingDeckBotSection({
  bot,
  items,
  threadContextByKey,
  onOpenBot,
  onOpenThread,
}: {
  readonly bot: HiveBot;
  readonly items: readonly WaitingThreadItem[];
  readonly threadContextByKey?: BotWaitingDeckProps["threadContextByKey"];
  readonly onOpenBot: (botId: BotId) => void;
  readonly onOpenThread: (environmentId: EnvironmentId, threadId: ThreadId) => void;
}) {
  if (items.length === 0) {
    const count = Math.max(1, botHivePendingCount(bot));
    const approval = bot.pendingApprovalsCount > 0 || bot.activity === "needs_approval";
    return (
      <div
        className="flex items-center gap-3 rounded-lg border border-warning/25 bg-background/80 px-3 py-2"
        data-testid="bot-waiting-deck-fallback"
      >
        <BotBeeAvatar
          bot={bot}
          activity={approval ? "needs_approval" : "needs_input"}
          tier="micro"
          size={32}
        />
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-1.5">
            <span className="truncate text-sm font-medium text-foreground">{bot.name}</span>
            <span className="truncate font-mono text-2xs text-muted-foreground">@{bot.handle}</span>
          </div>
          <p className="text-xs text-muted-foreground">
            {approval ? (
              <T>
                <Var>{count}</Var> pending approval request
              </T>
            ) : (
              <T>
                <Var>{count}</Var> pending question
              </T>
            )}
          </p>
        </div>
        <Button size="xs" variant="outline" onClick={() => onOpenBot(bot.id)}>
          <T>Open bot</T>
          <ChevronRightIcon aria-hidden />
        </Button>
      </div>
    );
  }

  const ordered = [
    ...items.filter((item) => item.kind === "approval"),
    ...items.filter((item) => item.kind === "input"),
  ];

  return (
    <>
      {ordered.map((item) => (
        <WaitingThreadRow
          key={`${item.environmentId}:${item.threadId}`}
          bot={bot}
          item={item}
          context={threadContextByKey?.(item.environmentId, item.threadId)}
          onOpenBot={onOpenBot}
          onOpenThread={onOpenThread}
        />
      ))}
    </>
  );
}

/** Fleet-wide triage deck surfacing bots waiting on approvals or user input. */
export function BotWaitingDeck({
  bots,
  threads,
  threadContextByKey,
  onOpenThread,
  onOpenBot,
}: BotWaitingDeckProps) {
  const gt = useGT();
  const [expanded, setExpanded] = useState(true);
  const waitingBots = bots.filter(
    (bot) =>
      bot.archivedAt === null &&
      (botHivePendingCount(bot) > 0 ||
        bot.activity === "needs_approval" ||
        bot.activity === "needs_input"),
  );

  if (waitingBots.length === 0) return null;

  const owners = botThreadOwners(waitingBots, threads);
  const waitingItemsByBot = new Map<HiveBot, WaitingThreadItem[]>();
  for (const thread of threads) {
    if (thread.archivedAt !== null) continue;
    const owner = owners.get(threadOwnerKey(thread));
    if (owner === undefined) continue;
    const status = resolveThreadListRowStatus({ ...thread, pendingGuestMessageCount: 0 });
    if (status !== "approval" && status !== "input") continue;
    const item: WaitingThreadItem = {
      environmentId: thread.environmentId,
      threadId: thread.id,
      title: thread.title,
      kind: status,
      updatedAt: thread.updatedAt,
    };
    const list = waitingItemsByBot.get(owner);
    if (list === undefined) waitingItemsByBot.set(owner, [item]);
    else list.push(item);
  }

  const totalPending = waitingBots.reduce(
    (sum, bot) => sum + Math.max(1, botHivePendingCount(bot)),
    0,
  );
  const previewBots = waitingBots.slice(0, 4);

  return (
    <section
      aria-label={gt`Waiting for you`}
      data-testid="bot-waiting-deck"
      className="rounded-xl border border-warning/35 bg-warning-surface/65 p-3"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <button
          type="button"
          aria-expanded={expanded}
          onClick={() => setExpanded((current) => !current)}
          className="flex min-w-0 flex-1 cursor-pointer items-center gap-2.5 rounded-md py-0.5 text-left outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
        >
          <span className="flex shrink-0 -space-x-1.5" aria-hidden>
            {previewBots.map((bot) => (
              <BotBeeAvatar key={bot.id} bot={bot} activity={bot.activity} tier="micro" size={24} />
            ))}
          </span>
          <span className="text-sm font-semibold text-foreground">
            <T>Waiting for you</T>
          </span>
          <Badge size="sm" variant="warning">
            {totalPending}
          </Badge>
          <span className="hidden text-xs text-muted-foreground sm:inline">
            {gt`${plural({ count: waitingBots.length }, { one: part`${{ count: waitingBots.length }} bot needs input`, other: part`${{ count: waitingBots.length }} bots need input` })}`}
          </span>
        </button>
        <Button
          size="xs"
          variant="ghost-muted"
          aria-label={expanded ? gt`Collapse waiting queue` : gt`Expand waiting queue`}
          onClick={() => setExpanded((current) => !current)}
        >
          {expanded ? <ChevronDownIcon aria-hidden /> : <ChevronRightIcon aria-hidden />}
          <span>{expanded ? <T>Hide</T> : <T>Show</T>}</span>
        </Button>
      </div>
      {expanded ? (
        <div className="mt-2.5 space-y-2">
          {waitingBots.map((bot) => (
            <BotWaitingDeckBotSection
              key={bot.id}
              bot={bot}
              items={waitingItemsByBot.get(bot) ?? []}
              threadContextByKey={threadContextByKey}
              onOpenBot={onOpenBot}
              onOpenThread={onOpenThread}
            />
          ))}
        </div>
      ) : null}
    </section>
  );
}
