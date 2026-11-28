import type { BotHandoff, BotInboxItem, ProjectId, ThreadId } from "@t3tools/contracts";
import { T, useGT, useLocale } from "gt-react";
import {
  ArrowRightLeft,
  AtSign,
  CircleCheck,
  CircleX,
  GitBranch,
  MessagesSquare,
  Send,
} from "lucide-react";
import { useState, type FormEvent } from "react";

import { Badge } from "~/components/ui/badge";
import { Button } from "~/components/ui/button";
import { Label } from "~/components/ui/label";
import {
  Select,
  SelectItem,
  SelectPopup,
  SelectTrigger,
  SelectValue,
} from "~/components/ui/select";
import { Skeleton } from "~/components/ui/skeleton";
import { Textarea } from "~/components/ui/textarea";
import { cn } from "~/lib/utils";

import type {
  BotManagedThread,
  BotWorkspaceActionResult,
  BotWorkspaceProject,
} from "./BotWorkspaceRightPanel";

export interface BotActivityThreadContext {
  readonly title: string;
  readonly projectTitle?: string | undefined;
}

export interface BotThreadsTabProps {
  readonly projects: readonly BotWorkspaceProject[];
  readonly managedThreads: readonly BotManagedThread[];
  readonly handoffs: readonly BotHandoff[];
  readonly activityItems?: readonly BotInboxItem[] | undefined;
  readonly activityThreadContextByThreadId?:
    | ((threadId: ThreadId) => BotActivityThreadContext | undefined)
    | undefined;
  readonly activityDisabled?: boolean | undefined;
  readonly activityRespondingItemIds?: ReadonlySet<string> | undefined;
  readonly loading?: boolean | undefined;
  readonly onOpenThread: (threadId: ThreadId) => void;
  readonly onLaunchThread: (projectId: ProjectId, message: string) => BotWorkspaceActionResult;
  readonly onOpenHandoff?: ((handoff: BotHandoff) => void) | undefined;
  readonly onDismissActivityItem?: ((item: BotInboxItem) => void) | undefined;
}

export function botThreadStatusVariant(status: string) {
  const normalized = status.toLowerCase();
  if (normalized.includes("error") || normalized.includes("fail")) return "error" as const;
  if (
    normalized.includes("approval") ||
    normalized.includes("input") ||
    normalized.includes("wait")
  ) {
    return "warning" as const;
  }
  if (normalized.includes("complete") || normalized.includes("done")) return "success" as const;
  if (normalized.includes("active") || normalized.includes("work") || normalized.includes("run")) {
    return "info" as const;
  }
  return "outline" as const;
}

function botHandoffStatusVariant(status: BotHandoff["status"]) {
  if (status === "failed") return "error" as const;
  if (status === "completed") return "success" as const;
  if (status === "working") return "info" as const;
  if (status === "pending") return "warning" as const;
  return "outline" as const;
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

function statusText(status: string): string {
  return status.replaceAll("_", " ");
}

function ListSkeleton() {
  return (
    <div className="space-y-2">
      {[0, 1, 2].map((row) => (
        <div className="rounded-lg border border-border p-3" key={row}>
          <Skeleton className="h-4 w-2/3" />
          <Skeleton className="mt-2 h-3 w-1/2" />
        </div>
      ))}
    </div>
  );
}

function EmptyThreads() {
  return (
    <div className="rounded-lg border border-dashed border-border px-3 py-5 text-center">
      <MessagesSquare className="mx-auto size-5 text-muted-foreground" />
      <p className="mt-2 text-sm font-medium text-foreground">
        <T>No managed threads yet</T>
      </p>
      <p className="mt-1 text-xs text-muted-foreground">
        <T>Launch a thread in one of this bot's assigned repositories to start work.</T>
      </p>
    </div>
  );
}

function EmptyHandoffs() {
  return (
    <div className="rounded-lg border border-dashed border-border px-3 py-4 text-center">
      <ArrowRightLeft className="mx-auto size-4 text-muted-foreground" />
      <p className="mt-2 text-xs text-muted-foreground">
        <T>No active or recent handoffs.</T>
      </p>
    </div>
  );
}

function EmptyActivity() {
  return (
    <div className="rounded-lg border border-dashed border-border px-3 py-4 text-center">
      <CircleCheck className="mx-auto size-4 text-muted-foreground" />
      <p className="mt-2 text-xs text-muted-foreground">
        <T>No recent updates.</T>
      </p>
    </div>
  );
}

function activityPresentation(kind: BotInboxItem["kind"]) {
  if (kind === "run_completed") return { icon: CircleCheck, tone: "text-success-foreground" };
  if (kind === "run_failed") return { icon: CircleX, tone: "text-error-foreground" };
  if (kind === "mention") return { icon: AtSign, tone: "text-info-foreground" };
  if (kind === "pr_update") return { icon: GitBranch, tone: "text-info-foreground" };
  return { icon: ArrowRightLeft, tone: "text-muted-foreground" };
}

function ActivityRow(props: {
  readonly item: BotInboxItem;
  readonly context: BotActivityThreadContext | undefined;
  readonly disabled: boolean;
  readonly locale: string | undefined;
  readonly onOpenThread: (threadId: ThreadId) => void;
  readonly onDismiss?: ((item: BotInboxItem) => void) | undefined;
}) {
  const item = props.item;
  const presentation = activityPresentation(item.kind);
  const Icon = presentation.icon;
  return (
    <article className="rounded-lg border border-border bg-card px-3 py-2.5">
      <div className="flex min-w-0 items-start gap-3">
        <Icon aria-hidden className={cn("mt-0.5 size-4 shrink-0", presentation.tone)} />
        <div className="min-w-0 flex-1">
          <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
            <h4 className="min-w-0 truncate text-sm font-medium text-foreground">{item.title}</h4>
            <span className="text-xs text-muted-foreground">
              {formatBotThreadTime(item.updatedAt, props.locale)}
            </span>
          </div>
          {item.summary ? (
            <p className="mt-1 line-clamp-2 text-xs text-muted-foreground">{item.summary}</p>
          ) : null}
          {props.context?.title ? (
            <p className="mt-1 truncate text-xs text-muted-foreground">{props.context.title}</p>
          ) : null}
        </div>
      </div>
      <div className="mt-3 flex justify-end gap-2">
        <Button onClick={() => props.onOpenThread(item.threadId)} size="xs" variant="outline">
          <T>Open thread</T>
        </Button>
        {props.onDismiss ? (
          <Button
            disabled={props.disabled}
            onClick={() => props.onDismiss?.(item)}
            size="xs"
            variant="ghost-muted"
          >
            <T>Dismiss</T>
          </Button>
        ) : null}
      </div>
    </article>
  );
}

function ManagedThreadRow(props: {
  readonly thread: BotManagedThread;
  readonly locale: string | undefined;
  readonly onOpenThread: (threadId: ThreadId) => void;
}) {
  const gt = useGT();
  const thread = props.thread;
  return (
    <button
      className="group flex w-full cursor-pointer items-start gap-3 rounded-lg border border-border bg-card px-3 py-2.5 text-left transition-colors hover:bg-accent/50"
      onClick={() => props.onOpenThread(thread.threadId)}
      type="button"
    >
      <div className="min-w-0 flex-1">
        <div className="flex min-w-0 items-center gap-2">
          <span className="min-w-0 truncate text-sm font-medium text-foreground">
            {thread.title}
          </span>
          <Badge size="sm" variant={botThreadStatusVariant(thread.status)}>
            {statusText(thread.status)}
          </Badge>
        </div>
        <div className="mt-1 flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted-foreground">
          {thread.projectTitle ? <span className="truncate">{thread.projectTitle}</span> : null}
          <span>{formatBotThreadTime(thread.updatedAt, props.locale)}</span>
        </div>
        {thread.pendingApprovals > 0 || thread.pendingQuestions > 0 ? (
          <div className="mt-2 flex flex-wrap gap-1.5">
            {thread.pendingApprovals > 0 ? (
              <Badge size="sm" variant="warning">
                {gt("{count, plural, one {{count} approval} other {{count} approvals}}", {
                  count: thread.pendingApprovals,
                })}
              </Badge>
            ) : null}
            {thread.pendingQuestions > 0 ? (
              <Badge size="sm" variant="info">
                {gt("{count, plural, one {{count} question} other {{count} questions}}", {
                  count: thread.pendingQuestions,
                })}
              </Badge>
            ) : null}
          </div>
        ) : null}
      </div>
    </button>
  );
}

function HandoffRow(props: {
  readonly handoff: BotHandoff;
  readonly locale: string | undefined;
  readonly onOpenThread: (threadId: ThreadId) => void;
  readonly onOpenHandoff?: ((handoff: BotHandoff) => void) | undefined;
}) {
  const gt = useGT();
  const handoff = props.handoff;
  const open = () => {
    if (props.onOpenHandoff) {
      props.onOpenHandoff(handoff);
      return;
    }
    if (handoff.targetThreadId) props.onOpenThread(handoff.targetThreadId);
  };
  const actionable = props.onOpenHandoff !== undefined || handoff.targetThreadId !== null;
  return (
    <button
      className={cn(
        "flex w-full items-start gap-3 rounded-lg border border-border bg-card px-3 py-2.5 text-left",
        actionable && "cursor-pointer transition-colors hover:bg-accent/50",
      )}
      disabled={!actionable}
      onClick={open}
      type="button"
    >
      <div className="min-w-0 flex-1">
        <div className="flex min-w-0 items-center gap-2">
          <span className="min-w-0 truncate text-sm font-medium text-foreground">
            {handoff.prompt}
          </span>
          <Badge size="sm" variant={botHandoffStatusVariant(handoff.status)}>
            {statusText(handoff.status)}
          </Badge>
        </div>
        {handoff.summary ? (
          <p className="mt-1 line-clamp-2 text-xs text-muted-foreground">{handoff.summary}</p>
        ) : null}
        <div className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted-foreground">
          <span>{formatBotThreadTime(handoff.updatedAt, props.locale)}</span>
          <span>{gt("depth {depth}", { depth: handoff.depth })}</span>
        </div>
      </div>
    </button>
  );
}

export function BotThreadsTab(props: BotThreadsTabProps) {
  const gt = useGT();
  const locale = useLocale();
  const [selectedProjectId, setSelectedProjectId] = useState<string | null>(null);
  const [message, setMessage] = useState("");
  const firstProject = props.projects[0];
  const selectedProject =
    props.projects.find((project) => project.id === selectedProjectId) ?? firstProject;
  const activityItems = props.activityItems ?? [];

  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const prompt = message.trim();
    if (!selectedProject || prompt.length === 0) return;
    void props.onLaunchThread(selectedProject.id, prompt);
    setMessage("");
  };

  return (
    <div className="space-y-4">
      <section className="rounded-lg border border-border bg-card p-3">
        <div className="mb-3">
          <h3 className="text-sm font-semibold text-foreground">
            <T>Launch thread in repo</T>
          </h3>
          <p className="mt-1 text-xs text-muted-foreground">
            <T>Start supervised work in one of this bot's assigned repositories.</T>
          </p>
        </div>
        <form className="space-y-3" onSubmit={submit}>
          <div className="space-y-1.5">
            <Label htmlFor="bot-thread-project">
              <T>Repository</T>
            </Label>
            <Select
              disabled={props.projects.length === 0}
              onValueChange={(value) => setSelectedProjectId(value)}
              value={selectedProject?.id ?? null}
            >
              <SelectTrigger aria-label={gt("Repository")} id="bot-thread-project">
                <SelectValue placeholder={gt("Select a repository")}>
                  {selectedProject?.title}
                </SelectValue>
              </SelectTrigger>
              <SelectPopup>
                {props.projects.map((project) => (
                  <SelectItem key={project.id} value={project.id}>
                    <span className="min-w-0">
                      <span className="block truncate">{project.title}</span>
                      {project.environmentLabel ? (
                        <span className="block truncate text-xs text-muted-foreground">
                          {project.environmentLabel}
                        </span>
                      ) : null}
                    </span>
                  </SelectItem>
                ))}
              </SelectPopup>
            </Select>
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="bot-thread-prompt">
              <T>Prompt</T>
            </Label>
            <Textarea
              aria-label={gt("Thread prompt")}
              id="bot-thread-prompt"
              onChange={(event) => setMessage(event.target.value)}
              placeholder={gt("Describe the work this bot should start")}
              rows={3}
              value={message}
            />
          </div>
          <Button
            className="w-full"
            disabled={!selectedProject || message.trim().length === 0}
            size="sm"
            type="submit"
          >
            <Send />
            <T>Launch thread</T>
          </Button>
        </form>
      </section>

      <section className="space-y-2">
        <div className="flex items-center justify-between gap-2">
          <h3 className="text-sm font-semibold text-foreground">
            <T>Recent activity</T>
          </h3>
          <Badge size="sm" variant="outline">
            {activityItems.length}
          </Badge>
        </div>
        {props.loading ? (
          <ListSkeleton />
        ) : activityItems.length === 0 ? (
          <EmptyActivity />
        ) : (
          <div className="space-y-2">
            {activityItems.map((item) => (
              <ActivityRow
                context={props.activityThreadContextByThreadId?.(item.threadId)}
                disabled={
                  props.activityDisabled === true ||
                  props.activityRespondingItemIds?.has(item.id) === true
                }
                item={item}
                key={item.id}
                locale={locale}
                onDismiss={props.onDismissActivityItem}
                onOpenThread={props.onOpenThread}
              />
            ))}
          </div>
        )}
      </section>

      <section className="space-y-2">
        <div className="flex items-center justify-between gap-2">
          <h3 className="text-sm font-semibold text-foreground">
            <T>Managed threads</T>
          </h3>
          <Badge size="sm" variant="outline">
            {props.managedThreads.length}
          </Badge>
        </div>
        {props.loading ? (
          <ListSkeleton />
        ) : props.managedThreads.length === 0 ? (
          <EmptyThreads />
        ) : (
          <div className="space-y-2">
            {props.managedThreads.map((thread) => (
              <ManagedThreadRow
                key={thread.threadId}
                locale={locale}
                onOpenThread={props.onOpenThread}
                thread={thread}
              />
            ))}
          </div>
        )}
      </section>

      <section className="space-y-2">
        <div className="flex items-center justify-between gap-2">
          <h3 className="text-sm font-semibold text-foreground">
            <T>Handoffs</T>
          </h3>
          <Badge size="sm" variant="outline">
            {props.handoffs.length}
          </Badge>
        </div>
        {props.loading ? (
          <ListSkeleton />
        ) : props.handoffs.length === 0 ? (
          <EmptyHandoffs />
        ) : (
          <div className="space-y-2">
            {props.handoffs.map((handoff) => (
              <HandoffRow
                handoff={handoff}
                key={handoff.id}
                locale={locale}
                onOpenHandoff={props.onOpenHandoff}
                onOpenThread={props.onOpenThread}
              />
            ))}
          </div>
        )}
      </section>
    </div>
  );
}
