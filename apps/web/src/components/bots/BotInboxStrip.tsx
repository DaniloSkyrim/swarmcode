import type { BotInboxItem, ThreadId } from "@t3tools/contracts";
import { T, useGT } from "gt-react";
import { ChevronRightIcon, MessageCircleQuestionIcon, ShieldAlertIcon } from "lucide-react";

import { cn } from "~/lib/utils";
import { Badge } from "../ui/badge";

export interface BotInboxThreadContext {
  readonly title: string;
  readonly projectTitle?: string | undefined;
}

export interface BotInboxStripProps {
  readonly items: readonly BotInboxItem[];
  readonly threadContextByThreadId?: (threadId: ThreadId) => BotInboxThreadContext | undefined;
  readonly onOpenThread: (item: BotInboxItem) => void;
}

function ActionRow({
  item,
  context,
  onOpenThread,
}: {
  readonly item: BotInboxItem;
  readonly context: BotInboxThreadContext | undefined;
  readonly onOpenThread: (item: BotInboxItem) => void;
}) {
  const gt = useGT();
  const approval = item.kind === "permission_approval";
  const Icon = approval ? ShieldAlertIcon : MessageCircleQuestionIcon;
  return (
    <button
      className={cn(
        "flex w-full cursor-pointer items-center gap-3 rounded-lg border px-3 py-2 text-left outline-none transition-colors focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
        approval
          ? "border-warning/30 bg-warning-surface hover:bg-warning/15"
          : "border-info/30 bg-info/10 hover:bg-info/15",
      )}
      onClick={() => onOpenThread(item)}
      type="button"
    >
      <Icon
        aria-hidden
        className={cn(
          "size-4 shrink-0",
          approval ? "text-warning-foreground" : "text-info-foreground",
        )}
      />
      <span className="min-w-0 flex-1">
        <span className="flex min-w-0 items-baseline gap-2">
          <span className="shrink-0 text-2xs font-medium uppercase tracking-wide text-muted-foreground">
            {approval ? gt("Approval needed") : gt("Input needed")}
          </span>
          <span className="min-w-0 truncate text-sm font-medium text-foreground">{item.title}</span>
        </span>
        <span className="mt-0.5 flex min-w-0 items-center gap-1.5 text-xs text-muted-foreground">
          <span className="truncate">{context?.title ?? item.threadId}</span>
          {context?.projectTitle ? (
            <Badge size="sm" variant="outline">
              {context.projectTitle}
            </Badge>
          ) : null}
        </span>
      </span>
      <span className="flex shrink-0 items-center gap-0.5 text-xs text-muted-foreground">
        <T>Open thread</T>
        <ChevronRightIcon aria-hidden className="size-3.5" />
      </span>
    </button>
  );
}

/**
 * The bot's pending approvals and questions, each a way into its thread. The thread's own
 * composer is where they are answered, so this lists them without a second set of controls.
 */
export function BotInboxStrip({
  items,
  threadContextByThreadId,
  onOpenThread,
}: BotInboxStripProps) {
  const gt = useGT();
  const pendingActionItems = items.filter(
    (item) =>
      item.status === "pending" &&
      (item.kind === "permission_approval" || item.kind === "user_question"),
  );
  if (pendingActionItems.length === 0) return null;
  // Approvals hold the agent up, so they lead.
  const ordered = [
    ...pendingActionItems.filter((item) => item.kind === "permission_approval"),
    ...pendingActionItems.filter((item) => item.kind === "user_question"),
  ];
  return (
    <section aria-label={gt("Bot action required")} className="space-y-2">
      <div className="flex items-center gap-2">
        <h2 className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
          <T>Action required</T>
        </h2>
        <Badge size="sm" variant="warning">
          {pendingActionItems.length}
        </Badge>
      </div>
      <div className="max-h-48 space-y-1.5 overflow-y-auto">
        {ordered.map((item) => (
          <ActionRow
            key={item.id}
            item={item}
            context={threadContextByThreadId?.(item.threadId)}
            onOpenThread={onOpenThread}
          />
        ))}
      </div>
    </section>
  );
}
