import type { EnvironmentId, ThreadId } from "@t3tools/contracts";
import { useGT, useLocale, useMessages } from "gt-react";

import { cn } from "~/lib/utils";

import type { BotManagedThread } from "./BotWorkspaceRightPanel";

export interface BotThreadsTabProps {
  readonly managedThreads: readonly BotManagedThread[];
  readonly onOpenThread: (threadId: ThreadId, environmentId?: EnvironmentId) => void;
}

export function formatBotThreadTime(value: string, locale: string | undefined): string {
  const time = Date.parse(value);
  if (!Number.isFinite(time)) return value;
  return new Intl.DateTimeFormat(locale, {
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
  }).format(new Date(time));
}

function EmptyNote({ children }: { readonly children: string }) {
  return <p className="text-xs text-muted-foreground">{children}</p>;
}

function ManagedThreadRow(props: {
  readonly thread: BotManagedThread;
  readonly locale: string | undefined;
  readonly onOpenThread: (threadId: ThreadId, environmentId?: EnvironmentId) => void;
}) {
  const m = useMessages();
  const thread = props.thread;
  return (
    <button
      className="flex w-full min-w-0 cursor-pointer flex-col gap-1 rounded-lg border border-border bg-card px-3 py-2.5 text-left outline-none transition-colors hover:bg-accent/50 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
      onClick={() => props.onOpenThread(thread.threadId, thread.linked?.environmentId)}
      type="button"
    >
      <span className="min-w-0 truncate text-sm font-medium text-foreground">{thread.title}</span>
      <span className="flex min-w-0 items-center gap-2 text-xs text-muted-foreground">
        {thread.status ? (
          <span className={cn("inline-flex shrink-0 items-center gap-1", thread.status.colorClass)}>
            <span
              aria-hidden
              className={cn(
                "size-1.5 rounded-full",
                thread.status.dotClass,
                thread.status.pulse && "animate-pulse",
              )}
            />
            {m(thread.status.label)}
          </span>
        ) : null}
        {thread.projectTitle ? <span className="truncate">{thread.projectTitle}</span> : null}
        {thread.linked?.machine ? <span className="shrink-0">{thread.linked.machine}</span> : null}
        <span className="shrink-0">{formatBotThreadTime(thread.updatedAt, props.locale)}</span>
      </span>
    </button>
  );
}

/** The threads the bot's main chat delegated, wherever they run. */
export function BotThreadsTab(props: BotThreadsTabProps) {
  const gt = useGT();
  const locale = useLocale();
  return (
    <section className="space-y-2">
      {props.managedThreads.length === 0 ? (
        <EmptyNote>
          {gt(
            "Threads this bot's chat delegates show up here. Ask the bot in its chat to start one.",
          )}
        </EmptyNote>
      ) : (
        <div className="space-y-2">
          {props.managedThreads.map((thread) => (
            <ManagedThreadRow
              key={`${thread.linked?.environmentId ?? ""}:${thread.threadId}`}
              locale={locale}
              onOpenThread={props.onOpenThread}
              thread={thread}
            />
          ))}
        </div>
      )}
    </section>
  );
}
