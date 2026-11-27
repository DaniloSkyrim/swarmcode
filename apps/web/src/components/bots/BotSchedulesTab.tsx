import type {
  BotPlaybook,
  ProjectId,
  ScheduledTask,
  ScheduledTaskSchedule,
  ScheduledTaskUpsertSchedule,
} from "@t3tools/contracts";
import { msg, T, useGT, useLocale, useMessages } from "gt-react";
import { CircleAlert, Clock3, Play, Plus, Trash2, Webhook } from "lucide-react";
import { useState } from "react";

import { m, type MessageResolver } from "~/i18n/messages";
import { Badge } from "~/components/ui/badge";
import { Button } from "~/components/ui/button";
import { Input } from "~/components/ui/input";
import { Label } from "~/components/ui/label";
import {
  Select,
  SelectItem,
  SelectPopup,
  SelectTrigger,
  SelectValue,
} from "~/components/ui/select";
import { Skeleton } from "~/components/ui/skeleton";
import { Switch } from "~/components/ui/switch";
import { Textarea } from "~/components/ui/textarea";
import { cn } from "~/lib/utils";

import type {
  BotScheduleCreateInput,
  BotWorkspaceActionResult,
  BotWorkspaceProject,
} from "./BotWorkspaceRightPanel";

export interface BotSchedulesTabProps {
  readonly schedules: readonly ScheduledTask[];
  readonly projects: readonly BotWorkspaceProject[];
  readonly assignedProjectIds: readonly ProjectId[];
  readonly prefillPlaybook: BotPlaybook | null;
  readonly loading?: boolean | undefined;
  readonly onCreateSchedule?:
    | ((input: BotScheduleCreateInput) => BotWorkspaceActionResult)
    | undefined;
  readonly onToggleSchedule?:
    | ((id: ScheduledTask["id"], enabled: boolean) => BotWorkspaceActionResult)
    | undefined;
  readonly onRunSchedule?: ((id: ScheduledTask["id"]) => BotWorkspaceActionResult) | undefined;
  readonly onDeleteSchedule?: ((id: ScheduledTask["id"]) => BotWorkspaceActionResult) | undefined;
}

type TriggerMode = "interval" | "fixed_time" | "once" | "webhook";

const TRIGGER_MODE_LABELS: Record<TriggerMode, string> = {
  interval: msg("Interval"),
  fixed_time: msg("Fixed time"),
  once: msg("Once", { $context: "schedule trigger type" }),
  webhook: msg("Webhook"),
};

const RUN_STATUS_LABELS: Record<ScheduledTask["lastRunStatus"], string> = {
  never: msg("Never run"),
  running: msg("Running", { $context: "scheduled task run status" }),
  succeeded: msg("Succeeded"),
  failed: msg("Failed", { $context: "scheduled task run status" }),
};

const WEEKDAY_ORDER = [1, 2, 3, 4, 5, 6, 0] as const;

function runStatusVariant(status: ScheduledTask["lastRunStatus"]) {
  if (status === "failed") return "error" as const;
  if (status === "succeeded") return "success" as const;
  if (status === "running") return "info" as const;
  return "outline" as const;
}

function formatDateTime(value: string, locale: string | undefined): string {
  const time = Date.parse(value);
  if (!Number.isFinite(time)) return value;
  return new Intl.DateTimeFormat(locale, {
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
  }).format(new Date(time));
}

function formatTimeOfDay(value: string, locale: string | undefined): string {
  const [hourText, minuteText] = value.split(":");
  const hour = Number(hourText);
  const minute = Number(minuteText);
  if (!Number.isInteger(hour) || !Number.isInteger(minute)) return value;
  return new Intl.DateTimeFormat(locale, {
    hour: "numeric",
    minute: "2-digit",
  }).format(new Date(Date.UTC(2024, 0, 1, hour, minute)));
}

function weekdayShortLabel(day: number, locale: string | undefined): string {
  return new Intl.DateTimeFormat(locale, { weekday: "short", timeZone: "UTC" }).format(
    new Date(Date.UTC(2024, 0, 7 + day)),
  );
}

export function botScheduleLabel(
  schedule: ScheduledTaskSchedule,
  locale: string | undefined,
  resolve: MessageResolver = m,
): string {
  if (schedule.type === "webhook") return resolve(msg("On webhook"));
  if (schedule.type === "once") {
    return resolve(msg("Once, {time}", { time: formatDateTime(schedule.runAt, locale) }));
  }
  if (schedule.type === "interval") {
    const minutes = schedule.everyMs / 60_000;
    return Number.isInteger(minutes)
      ? resolve(msg("Every {minutes} min", { minutes }))
      : resolve(msg("Every {seconds} sec", { seconds: Math.round(schedule.everyMs / 1000) }));
  }
  const time = formatTimeOfDay(schedule.timeOfDay, locale);
  const weekdays = schedule.weekdays ?? [];
  if (weekdays.length === 0) return resolve(msg("Daily at {time}", { time }));
  if (weekdays.length === 5 && weekdays.every((day) => day >= 1 && day <= 5)) {
    return resolve(msg("Weekdays at {time}", { time }));
  }
  const days = weekdays.map((day) => weekdayShortLabel(day, locale)).join(", ");
  return resolve(msg("{days} at {time}", { days, time }));
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function SchedulesSkeleton() {
  return (
    <div className="space-y-3">
      <Skeleton className="h-28 w-full" shape="card" />
      <Skeleton className="h-28 w-full" shape="card" />
    </div>
  );
}

function validRunAt(value: string): boolean {
  return value.length > 0 && Number.isFinite(Date.parse(value));
}

export function BotSchedulesTab(props: BotSchedulesTabProps) {
  const gt = useGT();
  const locale = useLocale();
  const messages = useMessages();
  const assignedProjects = props.projects.filter((project) =>
    props.assignedProjectIds.includes(project.id),
  );
  const [selectedProjectId, setSelectedProjectId] = useState<string | null>(null);
  const [title, setTitle] = useState(props.prefillPlaybook?.title ?? "");
  const [prompt, setPrompt] = useState(props.prefillPlaybook?.content ?? "");
  const [triggerMode, setTriggerMode] = useState<TriggerMode>("interval");
  const [intervalMinutes, setIntervalMinutes] = useState("60");
  const [timeOfDay, setTimeOfDay] = useState("09:00");
  const [runAt, setRunAt] = useState("");
  const [weekdays, setWeekdays] = useState<readonly number[]>([1, 2, 3, 4, 5]);
  const [creating, setCreating] = useState(false);
  const [createError, setCreateError] = useState<string | null>(null);

  const selectedProject =
    assignedProjects.find((project) => project.id === selectedProjectId) ?? assignedProjects[0];
  const intervalValue = Number(intervalMinutes);
  const validTrigger =
    triggerMode === "webhook" ||
    (triggerMode === "interval" && Number.isFinite(intervalValue) && intervalValue >= 1) ||
    (triggerMode === "fixed_time" && timeOfDay.length > 0) ||
    (triggerMode === "once" && validRunAt(runAt));
  const canCreate =
    selectedProject !== undefined &&
    title.trim().length > 0 &&
    prompt.trim().length > 0 &&
    validTrigger &&
    props.onCreateSchedule !== undefined;

  const toggleWeekday = (day: number) => {
    setWeekdays((current) =>
      current.includes(day)
        ? current.filter((entry) => entry !== day)
        : [...current, day].toSorted(),
    );
  };

  const scheduleInput = (): ScheduledTaskUpsertSchedule | null => {
    if (triggerMode === "webhook") return { type: "webhook", signature: null };
    if (triggerMode === "interval") {
      if (!Number.isFinite(intervalValue) || intervalValue < 1) return null;
      return { type: "interval", everyMs: Math.round(intervalValue * 60_000) };
    }
    if (triggerMode === "once") {
      if (!validRunAt(runAt)) return null;
      return { type: "once", runAt: new Date(runAt).toISOString() };
    }
    if (!timeOfDay) return null;
    const uniqueWeekdays = [...new Set(weekdays)].toSorted();
    return {
      type: "fixed_time",
      timeOfDay,
      ...(uniqueWeekdays.length > 0 && uniqueWeekdays.length < 7
        ? { weekdays: uniqueWeekdays }
        : {}),
    };
  };

  const createSchedule = () => {
    const create = props.onCreateSchedule;
    const project = selectedProject;
    const schedule = scheduleInput();
    if (!create || !project || schedule === null) return;
    setCreateError(null);
    setCreating(true);
    void Promise.resolve()
      .then(() =>
        create({
          title: title.trim(),
          prompt: prompt.trim(),
          projectId: project.id,
          schedule,
          ...(props.prefillPlaybook
            ? {
                playbook: {
                  id: props.prefillPlaybook.id,
                  slug: props.prefillPlaybook.slug,
                  title: props.prefillPlaybook.title,
                },
              }
            : {}),
        }),
      )
      .then(
        () => {
          setCreating(false);
          setTitle("");
          setPrompt("");
          setRunAt("");
        },
        (error: unknown) => {
          setCreating(false);
          setCreateError(errorMessage(error));
        },
      );
  };

  if (props.loading) return <SchedulesSkeleton />;

  return (
    <div className="space-y-4">
      <section className="space-y-2">
        <div className="flex items-center justify-between gap-2">
          <h3 className="text-sm font-semibold text-foreground">
            <T>Scheduled tasks & webhooks</T>
          </h3>
          <Badge size="sm" variant="outline">
            {props.schedules.length}
          </Badge>
        </div>
        {props.schedules.length === 0 ? (
          <div className="rounded-lg border border-dashed border-border px-3 py-5 text-center">
            <Clock3 className="mx-auto size-5 text-muted-foreground" />
            <p className="mt-2 text-sm font-medium text-foreground">
              <T>No schedules yet</T>
            </p>
            <p className="mt-1 text-xs text-muted-foreground">
              <T>Create a recurring routine or webhook for this bot below.</T>
            </p>
          </div>
        ) : (
          <div className="space-y-2">
            {props.schedules.map((task) => (
              <article className="rounded-lg border border-border bg-card p-3" key={task.id}>
                <div className="flex items-start gap-3">
                  <div className="min-w-0 flex-1">
                    <div className="flex min-w-0 flex-wrap items-center gap-2">
                      <h4 className="min-w-0 truncate text-sm font-medium text-foreground">
                        {task.title}
                      </h4>
                      <Badge size="sm" variant={runStatusVariant(task.lastRunStatus)}>
                        {messages(RUN_STATUS_LABELS[task.lastRunStatus])}
                      </Badge>
                      {task.schedule.type === "webhook" ? (
                        <Badge size="sm" variant="outline">
                          <Webhook />
                          <T>Webhook</T>
                        </Badge>
                      ) : null}
                    </div>
                    <p className="mt-1 line-clamp-2 text-xs text-muted-foreground">{task.prompt}</p>
                    <div className="mt-2 flex flex-wrap gap-x-3 gap-y-1 text-xs text-muted-foreground">
                      <span>{botScheduleLabel(task.schedule, locale, messages)}</span>
                      {task.nextRunAt ? (
                        <span>
                          {gt("Next: {time}", { time: formatDateTime(task.nextRunAt, locale) })}
                        </span>
                      ) : null}
                      {task.lastRunAt ? (
                        <span>
                          {gt("Last: {time}", { time: formatDateTime(task.lastRunAt, locale) })}
                        </span>
                      ) : null}
                      <span>
                        {gt("{count, plural, one {{count} run} other {{count} runs}}", {
                          count: task.runCount,
                        })}
                      </span>
                    </div>
                    {task.lastRunError ? (
                      <p className="mt-2 text-xs text-destructive">{task.lastRunError}</p>
                    ) : null}
                  </div>
                  <Switch
                    aria-label={gt("Enable {title}", { title: task.title })}
                    checked={task.enabled}
                    onCheckedChange={(checked) =>
                      void props.onToggleSchedule?.(task.id, Boolean(checked))
                    }
                  />
                </div>
                <div className="mt-3 flex flex-wrap justify-end gap-2">
                  <Button
                    disabled={!props.onRunSchedule}
                    onClick={() => void props.onRunSchedule?.(task.id)}
                    size="xs"
                    variant="outline"
                  >
                    <Play />
                    <T>Run Now</T>
                  </Button>
                  <Button
                    aria-label={gt("Delete {title}", { title: task.title })}
                    disabled={!props.onDeleteSchedule}
                    onClick={() => void props.onDeleteSchedule?.(task.id)}
                    size="icon-xs"
                    variant="ghost-destructive"
                  >
                    <Trash2 />
                  </Button>
                </div>
              </article>
            ))}
          </div>
        )}
      </section>

      <section className="rounded-lg border border-border bg-card p-3">
        <div className="flex items-start justify-between gap-2">
          <div>
            <h3 className="text-sm font-semibold text-foreground">
              <T>New Schedule / Webhook</T>
            </h3>
            <p className="mt-1 text-xs text-muted-foreground">
              <T>Dispatch this bot on an interval, at a fixed time, once, or from a webhook.</T>
            </p>
          </div>
          {props.prefillPlaybook ? (
            <Badge size="sm" variant="info">
              <T>Playbook</T>
            </Badge>
          ) : null}
        </div>

        {props.prefillPlaybook ? (
          <div className="mt-3 rounded-lg border border-info/32 bg-info/8 px-3 py-2 text-sm text-info-foreground">
            {gt("Pre-filled from playbook: {title}", { title: props.prefillPlaybook.title })}
          </div>
        ) : null}

        <div className="mt-3 space-y-3">
          <div className="space-y-1.5">
            <Label htmlFor="bot-schedule-title">
              <T>Title</T>
            </Label>
            <Input
              aria-label={gt("Schedule title")}
              id="bot-schedule-title"
              onChange={(event) => setTitle(event.target.value)}
              placeholder={gt("Morning triage")}
              value={title}
            />
          </div>

          <div className="space-y-1.5">
            <Label htmlFor="bot-schedule-project">
              <T>Repository</T>
            </Label>
            <Select
              disabled={assignedProjects.length === 0}
              onValueChange={(value) => setSelectedProjectId(value)}
              value={selectedProject?.id ?? null}
            >
              <SelectTrigger aria-label={gt("Schedule repository")} id="bot-schedule-project">
                <SelectValue placeholder={gt("Select a repository")} />
              </SelectTrigger>
              <SelectPopup>
                {assignedProjects.map((project) => (
                  <SelectItem key={project.id} value={project.id}>
                    {project.title}
                  </SelectItem>
                ))}
              </SelectPopup>
            </Select>
            {assignedProjects.length === 0 ? (
              <p className="text-xs text-muted-foreground">
                <T>Assign a repository before creating a schedule.</T>
              </p>
            ) : null}
          </div>

          <div className="space-y-1.5">
            <Label htmlFor="bot-schedule-trigger">
              <T>Trigger</T>
            </Label>
            <Select
              onValueChange={(value) => {
                if (
                  value === "interval" ||
                  value === "fixed_time" ||
                  value === "once" ||
                  value === "webhook"
                ) {
                  setTriggerMode(value);
                }
              }}
              value={triggerMode}
            >
              <SelectTrigger aria-label={gt("Schedule trigger")} id="bot-schedule-trigger">
                <SelectValue />
              </SelectTrigger>
              <SelectPopup>
                {(Object.keys(TRIGGER_MODE_LABELS) as TriggerMode[]).map((mode) => (
                  <SelectItem key={mode} value={mode}>
                    {messages(TRIGGER_MODE_LABELS[mode])}
                  </SelectItem>
                ))}
              </SelectPopup>
            </Select>
          </div>

          {triggerMode === "interval" ? (
            <div className="space-y-1.5">
              <Label htmlFor="bot-schedule-interval">
                <T>Every how many minutes?</T>
              </Label>
              <Input
                aria-label={gt("Interval in minutes")}
                id="bot-schedule-interval"
                min={1}
                onChange={(event) => setIntervalMinutes(event.target.value)}
                type="number"
                value={intervalMinutes}
              />
            </div>
          ) : null}

          {triggerMode === "fixed_time" ? (
            <div className="space-y-3">
              <div className="space-y-1.5">
                <Label htmlFor="bot-schedule-time">
                  <T>Time of day</T>
                </Label>
                <Input
                  aria-label={gt("Time of day")}
                  id="bot-schedule-time"
                  onChange={(event) => setTimeOfDay(event.target.value)}
                  type="time"
                  value={timeOfDay}
                />
              </div>
              <div className="space-y-1.5">
                <Label>
                  <T>Weekdays</T>
                </Label>
                <div className="flex flex-wrap gap-1.5">
                  {WEEKDAY_ORDER.map((day) => {
                    const selected = weekdays.includes(day);
                    return (
                      <button
                        aria-pressed={selected}
                        className={cn(
                          "flex h-7 min-w-8 cursor-pointer items-center justify-center rounded-md border px-2 text-xs transition-colors",
                          selected
                            ? "border-border bg-accent text-foreground"
                            : "border-border bg-background text-muted-foreground hover:bg-accent/60 hover:text-foreground",
                        )}
                        key={day}
                        onClick={() => toggleWeekday(day)}
                        type="button"
                      >
                        {weekdayShortLabel(day, locale)}
                      </button>
                    );
                  })}
                </div>
              </div>
            </div>
          ) : null}

          {triggerMode === "once" ? (
            <div className="space-y-1.5">
              <Label htmlFor="bot-schedule-run-at">
                <T>Run at</T>
              </Label>
              <Input
                aria-label={gt("Run at")}
                id="bot-schedule-run-at"
                onChange={(event) => setRunAt(event.target.value)}
                type="datetime-local"
                value={runAt}
              />
            </div>
          ) : null}

          {triggerMode === "webhook" ? (
            <div className="rounded-lg border border-border bg-background px-3 py-2 text-xs text-muted-foreground">
              <T>
                A signed webhook endpoint is created by the host integration. The prompt can use
                request placeholders.
              </T>
            </div>
          ) : null}

          <div className="space-y-1.5">
            <Label htmlFor="bot-schedule-prompt">
              <T>Prompt</T>
            </Label>
            <Textarea
              aria-label={gt("Schedule prompt")}
              id="bot-schedule-prompt"
              onChange={(event) => setPrompt(event.target.value)}
              placeholder={gt("What should this bot do when the schedule runs?")}
              rows={5}
              value={prompt}
            />
          </div>

          {createError ? (
            <div className="rounded-lg border border-destructive/32 bg-destructive/8 px-3 py-2 text-sm text-destructive">
              <div className="flex items-start gap-2">
                <CircleAlert className="mt-0.5 size-4 shrink-0" />
                <p>{createError}</p>
              </div>
            </div>
          ) : null}

          <Button
            className="w-full"
            disabled={!canCreate || creating}
            onClick={createSchedule}
            size="sm"
          >
            <Plus />
            {creating ? <T>Creating…</T> : <T>Create schedule</T>}
          </Button>
        </div>
      </section>
    </div>
  );
}
