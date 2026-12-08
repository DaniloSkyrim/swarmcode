import { useAtomValue } from "@effect/atom-react";
import { LegendList } from "@legendapp/list/react";
import { squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import {
  type AgyBotCronMisfirePolicy,
  type AgyBotExecutionRecord,
  type AgyBotExecutionStatus,
  type AgyBotExecutionTriggerKind,
  type AgyBotPrEventType,
  type AgyBotTrigger,
  type AgyBotTriggerConfig,
  type AgyBotTriggerKind,
  type BotId,
  type EnvironmentId,
  type ProjectId,
} from "@t3tools/contracts";
import { msg, T, useGT, useMessages, Var, type Msg } from "gt-react";
import type { MessageResolver } from "~/i18n/messages";
import {
  ActivityIcon,
  AlertTriangleIcon,
  ChevronDownIcon,
  ChevronUpIcon,
  ClockIcon,
  PencilIcon,
  PlayIcon,
  PlusIcon,
  RefreshCwIcon,
  SaveIcon,
  Trash2Icon,
  WrenchIcon,
  XIcon,
  ZapIcon,
} from "lucide-react";
import { useState } from "react";

import { Alert, AlertDescription } from "~/components/ui/alert";
import { Badge } from "~/components/ui/badge";
import { Button } from "~/components/ui/button";
import { Checkbox } from "~/components/ui/checkbox";
import { Input } from "~/components/ui/input";
import { Label } from "~/components/ui/label";
import {
  Select,
  SelectItem,
  SelectPopup,
  SelectTrigger,
  SelectValue,
} from "~/components/ui/select";
import { Switch } from "~/components/ui/switch";
import { Textarea } from "~/components/ui/textarea";
import {
  useAgyBotAuditTrail,
  useAgyBotTriggers,
  useAgyBotsV2Available,
  useDeleteAgyBotTrigger,
  useRunAgyBotTriggerNow,
  useUpsertAgyBotTrigger,
} from "~/state/agyBotsV2";
import { botsListAtom } from "~/state/bots";
import { useProjects } from "~/state/entities";

const TRIGGER_KIND_ORDER: readonly AgyBotTriggerKind[] = [
  "cron",
  "repo_change",
  "pr_event",
  "bot_handoff",
  "swarm_completed",
];

const TRIGGER_KIND_LABELS: Readonly<Record<AgyBotTriggerKind, string | Msg>> = {
  cron: msg({ context: "bot trigger kind" })`Cron Schedule`,
  repo_change: msg({ context: "bot trigger kind" })`Repo Change`,
  pr_event: msg({ context: "bot trigger kind" })`PR Event`,
  bot_handoff: msg({ context: "bot trigger kind" })`Bot Handoff`,
  swarm_completed: msg({ context: "bot trigger kind" })`Swarm Completed`,
};

const PR_EVENT_TYPES: readonly AgyBotPrEventType[] = [
  "opened",
  "review_requested",
  "checks_failed",
  "merged",
];

const AUDIT_STATUS_OPTIONS: readonly (AgyBotExecutionStatus | "all")[] = [
  "all",
  "running",
  "paused",
  "completed",
  "failed",
  "cancelled",
];

const AUDIT_TRIGGER_KIND_OPTIONS: readonly (AgyBotExecutionTriggerKind | "all")[] = [
  "all",
  "manual",
  "cron",
  "repo_change",
  "pr_event",
  "bot_handoff",
  "swarm_completed",
  "swarm",
  "workflow_replay",
  "redirect",
];

interface TriggerDraft {
  readonly id?: string;
  readonly name: string;
  readonly enabled: boolean;
  readonly kind: AgyBotTriggerKind;
  readonly prompt: string;
  readonly playbookSlug: string;
  readonly cronExpression: string;
  readonly cronTimezone: string;
  readonly cronMisfire: AgyBotCronMisfirePolicy;
  readonly projectId: string;
  readonly branchPattern: string;
  readonly pathGlobsText: string;
  readonly debounceSec: number;
  readonly prEvents: readonly AgyBotPrEventType[];
  readonly fromBotIds: readonly BotId[];
  readonly tagFilter: string;
  readonly onlyWhenParticipating: boolean;
  readonly originBotOnly: boolean;
}

function defaultTimezone(): string {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
  } catch {
    return "UTC";
  }
}

function emptyTriggerDraft(defaultProjectId: string): TriggerDraft {
  return {
    name: "",
    enabled: true,
    kind: "cron",
    prompt: "",
    playbookSlug: "",
    cronExpression: "0 9 * * 1-5",
    cronTimezone: defaultTimezone(),
    cronMisfire: "skip",
    projectId: defaultProjectId,
    branchPattern: "main",
    pathGlobsText: "src/**",
    debounceSec: 30,
    prEvents: ["opened", "review_requested"],
    fromBotIds: [],
    tagFilter: "",
    onlyWhenParticipating: true,
    originBotOnly: false,
  };
}

function draftFromTrigger(trigger: AgyBotTrigger, defaultProjectId: string): TriggerDraft {
  const base = emptyTriggerDraft(defaultProjectId);
  const common = {
    ...base,
    id: trigger.id,
    name: trigger.name,
    enabled: trigger.enabled,
    kind: trigger.kind,
    prompt: trigger.prompt,
    playbookSlug: trigger.playbookSlug ?? "",
  };
  switch (trigger.config.kind) {
    case "cron":
      return {
        ...common,
        cronExpression: trigger.config.expression,
        cronTimezone: trigger.config.timezone,
        cronMisfire: trigger.config.misfire,
      };
    case "repo_change":
      return {
        ...common,
        projectId: trigger.config.projectId ?? defaultProjectId,
        branchPattern: trigger.config.branchPattern ?? "",
        pathGlobsText: trigger.config.pathGlobs.join(", "),
        debounceSec: trigger.config.debounceSec,
      };
    case "pr_event":
      return {
        ...common,
        projectId: trigger.config.projectId ?? defaultProjectId,
        prEvents: trigger.config.events,
      };
    case "bot_handoff":
      return {
        ...common,
        fromBotIds: trigger.config.fromBotIds ?? [],
        tagFilter: trigger.config.tagFilter ?? "",
      };
    case "swarm_completed":
      return {
        ...common,
        onlyWhenParticipating: trigger.config.onlyWhenParticipating,
        originBotOnly: trigger.config.originBotOnly,
      };
  }
}

function buildTriggerConfig(draft: TriggerDraft): AgyBotTriggerConfig | null {
  switch (draft.kind) {
    case "cron":
      return {
        kind: "cron",
        expression: draft.cronExpression.trim(),
        timezone: draft.cronTimezone.trim() || "UTC",
        misfire: draft.cronMisfire,
      };
    case "repo_change": {
      if (!draft.projectId.trim()) return null;
      const globs = draft.pathGlobsText
        .split(",")
        .map((part) => part.trim())
        .filter((part) => part.length > 0);
      const branch = draft.branchPattern.trim();
      return {
        kind: "repo_change",
        projectId: draft.projectId.trim() as ProjectId,
        ...(branch.length > 0 ? { branchPattern: branch } : {}),
        pathGlobs: globs,
        debounceSec: Math.max(1, Math.min(3600, Math.round(draft.debounceSec || 30))),
      };
    }
    case "pr_event": {
      if (!draft.projectId.trim() || draft.prEvents.length === 0) return null;
      return {
        kind: "pr_event",
        projectId: draft.projectId.trim() as ProjectId,
        events: [...draft.prEvents],
      };
    }
    case "bot_handoff": {
      const tag = draft.tagFilter.trim();
      return {
        kind: "bot_handoff",
        ...(draft.fromBotIds.length > 0 ? { fromBotIds: [...draft.fromBotIds] } : {}),
        ...(tag.length > 0 ? { tagFilter: tag } : {}),
      };
    }
    case "swarm_completed":
      return {
        kind: "swarm_completed",
        onlyWhenParticipating: draft.onlyWhenParticipating,
        originBotOnly: draft.originBotOnly,
      };
  }
}

/** Lightweight human-readable cron preview for common 5-field expressions. */
function describeCronExpression(expression: string, resolve: MessageResolver): string {
  const parts = expression.trim().split(/\s+/);
  if (parts.length !== 5) return resolve(msg("Custom 5-field cron (min hour dom mon dow)"));
  const [minute, hour, dom, mon, dow] = parts;
  if (minute === "*" && hour === "*" && dom === "*" && mon === "*" && dow === "*") {
    return resolve(msg("Every minute"));
  }
  if (minute?.startsWith("*/") && hour === "*" && dom === "*" && mon === "*" && dow === "*") {
    const interval = minute.slice(2);
    return resolve(msg`Every ${{ interval }} minutes`);
  }
  if (minute === "0" && hour?.startsWith("*/") && dom === "*" && mon === "*" && dow === "*") {
    const interval = hour.slice(2);
    return resolve(msg`Every ${{ interval }} hours`);
  }
  if (dom === "*" && mon === "*" && dow === "1-5" && minute && hour && /^\d+$/.test(hour)) {
    const time = `${hour.padStart(2, "0")}:${minute.padStart(2, "0")}`;
    return resolve(msg`Weekdays at ${{ time }}`);
  }
  if (dom === "*" && mon === "*" && dow === "*" && minute && hour && /^\d+$/.test(hour)) {
    const time = `${hour.padStart(2, "0")}:${minute.padStart(2, "0")}`;
    return resolve(msg`Daily at ${{ time }}`);
  }
  return resolve(msg`Cron: ${{ expression: expression.trim() }}`);
}

function executionStatusBadgeVariant(status: AgyBotExecutionStatus) {
  if (status === "completed") return "success" as const;
  if (status === "failed") return "destructive" as const;
  if (status === "running") return "info" as const;
  if (status === "paused") return "warning" as const;
  return "secondary" as const;
}

function formatDurationMs(durationMs: number | null): string {
  if (durationMs === null) return "-";
  if (durationMs < 1_000) return `${durationMs}ms`;
  const seconds = Math.round(durationMs / 1_000);
  if (seconds < 60) return `${seconds}s`;
  const minutes = Math.floor(seconds / 60);
  const rem = seconds % 60;
  return rem > 0 ? `${minutes}m ${rem}s` : `${minutes}m`;
}

function errorMessageOf(error: unknown, fallback: string): string {
  if (error instanceof Error && error.message.trim().length > 0) return error.message;
  if (typeof error === "string" && error.trim().length > 0) return error;
  return fallback;
}

export interface AgyTriggersAndAuditPanelProps {
  readonly environmentId: EnvironmentId | null;
  readonly botId: BotId | null;
  readonly initialTab?: "triggers" | "audit" | undefined;
}

export function AgyTriggersAndAuditPanel({
  environmentId,
  botId,
  initialTab = "triggers",
}: AgyTriggersAndAuditPanelProps) {
  const gt = useGT();
  const m = useMessages();
  const available = useAgyBotsV2Available(environmentId);
  const allBots = useAtomValue(botsListAtom);
  const allProjects = useProjects();

  const [activeTab, setActiveTab] = useState<"triggers" | "audit">(initialTab);
  const [draft, setDraft] = useState<TriggerDraft | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [feedback, setFeedback] = useState<{
    readonly tone: "error" | "info";
    readonly message: string;
  } | null>(null);

  const [auditStatusFilter, setAuditStatusFilter] = useState<AgyBotExecutionStatus | "all">("all");
  const [auditTriggerFilter, setAuditTriggerFilter] = useState<AgyBotExecutionTriggerKind | "all">(
    "all",
  );
  const [auditCursor, setAuditCursor] = useState<string | undefined>(undefined);
  const [priorAuditRecords, setPriorAuditRecords] = useState<readonly AgyBotExecutionRecord[]>([]);
  const [expandedAuditId, setExpandedAuditId] = useState<string | null>(null);

  const triggersQuery = useAgyBotTriggers(environmentId, botId !== null ? { botId } : null);
  const auditQuery = useAgyBotAuditTrail(
    environmentId,
    botId !== null
      ? {
          botId,
          limit: 25,
          ...(auditCursor ? { cursor: auditCursor } : {}),
          ...(auditStatusFilter !== "all" ? { status: auditStatusFilter } : {}),
          ...(auditTriggerFilter !== "all" ? { triggerKind: auditTriggerFilter } : {}),
        }
      : null,
  );

  const upsertTrigger = useUpsertAgyBotTrigger(environmentId);
  const deleteTrigger = useDeleteAgyBotTrigger(environmentId);
  const runTriggerNow = useRunAgyBotTriggerNow(environmentId);

  if (!available || environmentId === null || botId === null) return null;

  const envProjects = allProjects.filter((project) => project.environmentId === environmentId);
  const peerBots = allBots.filter((bot) => bot.environmentId === environmentId && bot.id !== botId);
  const defaultProjectId = envProjects[0]?.id ?? "";

  const triggers = triggersQuery.data?.triggers ?? [];
  const latestPageRecords = auditQuery.data?.records ?? [];
  const seenAuditIds = new Set<string>();
  const combinedAuditRecords: AgyBotExecutionRecord[] = [];
  for (const record of [...priorAuditRecords, ...latestPageRecords]) {
    if (seenAuditIds.has(record.id)) continue;
    seenAuditIds.add(record.id);
    combinedAuditRecords.push(record);
  }

  const handleSaveTrigger = async () => {
    if (!draft || draft.name.trim().length === 0 || draft.prompt.trim().length === 0) return;
    const config = buildTriggerConfig(draft);
    if (config === null) {
      setFeedback({
        tone: "error",
        message: gt`Select a project and required event options for this trigger kind.`,
      });
      return;
    }
    setSaving(true);
    setFeedback(null);
    const slug = draft.playbookSlug.trim();
    const result = await upsertTrigger.run({
      ...(draft.id ? { id: draft.id } : {}),
      botId,
      name: draft.name.trim(),
      enabled: draft.enabled,
      kind: draft.kind,
      prompt: draft.prompt.trim(),
      playbookSlug: slug.length > 0 ? slug : null,
      config,
    });
    setSaving(false);
    if (result._tag === "Failure") {
      setFeedback({
        tone: "error",
        message: errorMessageOf(squashAtomCommandFailure(result), gt`Failed to save trigger.`),
      });
      return;
    }
    setDraft(null);
    setFeedback({ tone: "info", message: gt`Trigger saved.` });
  };

  const handleToggleTrigger = async (trigger: AgyBotTrigger, nextEnabled: boolean) => {
    setBusyId(trigger.id);
    setFeedback(null);
    const result = await upsertTrigger.run({
      id: trigger.id,
      botId,
      name: trigger.name,
      enabled: nextEnabled,
      kind: trigger.kind,
      prompt: trigger.prompt,
      playbookSlug: trigger.playbookSlug,
      config: trigger.config,
    });
    setBusyId(null);
    if (result._tag === "Failure") {
      setFeedback({
        tone: "error",
        message: errorMessageOf(
          squashAtomCommandFailure(result),
          gt`Failed to update trigger state.`,
        ),
      });
    }
  };

  const handleDeleteTrigger = async (triggerId: string) => {
    setBusyId(triggerId);
    setFeedback(null);
    const result = await deleteTrigger.run({ botId, triggerId });
    setBusyId(null);
    if (result._tag === "Failure") {
      setFeedback({
        tone: "error",
        message: errorMessageOf(squashAtomCommandFailure(result), gt`Failed to delete trigger.`),
      });
      return;
    }
    setFeedback({ tone: "info", message: gt`Trigger deleted.` });
  };

  const handleRunNow = async (triggerId: string) => {
    setBusyId(triggerId);
    setFeedback(null);
    const result = await runTriggerNow.run({ botId, triggerId });
    setBusyId(null);
    if (result._tag === "Failure") {
      setFeedback({
        tone: "error",
        message: errorMessageOf(squashAtomCommandFailure(result), gt`Failed to trigger run.`),
      });
      return;
    }
    setFeedback({ tone: "info", message: gt`Triggered immediate bot run.` });
  };

  const renderAuditRow = (record: AgyBotExecutionRecord) => {
    const expanded = expandedAuditId === record.id;
    const totalTokens = record.tokensIn + record.tokensOut;
    return (
      <div
        key={record.id}
        data-audit-id={record.id}
        className="min-w-0 space-y-2 overflow-hidden rounded-lg border border-border bg-card p-3"
      >
        <div className="flex min-w-0 flex-wrap items-center justify-between gap-2">
          <div className="flex min-w-0 max-w-full flex-wrap items-center gap-1.5">
            <Badge variant={executionStatusBadgeVariant(record.status)} size="sm">
              {record.status}
            </Badge>
            <Badge variant="outline" size="sm">
              {record.triggerKind}
            </Badge>
            <span className="min-w-0 max-w-full wrap-anywhere text-xs font-medium text-foreground">
              {record.triggerLabel}
            </span>
          </div>
          <div className="flex min-w-0 max-w-full flex-wrap items-center gap-2 text-2xs text-muted-foreground">
            <span className="shrink-0">{formatDurationMs(record.durationMs)}</span>
            <span className="min-w-0 wrap-anywhere">
              {new Date(record.startedAt).toLocaleString()}
            </span>
            <Button
              size="icon-xs"
              variant="ghost"
              className="shrink-0"
              aria-label={expanded ? gt`Collapse audit entry` : gt`Expand audit entry`}
              onClick={() => setExpandedAuditId(expanded ? null : record.id)}
            >
              {expanded ? <ChevronUpIcon aria-hidden /> : <ChevronDownIcon aria-hidden />}
            </Button>
          </div>
        </div>

        <div className="flex min-w-0 flex-wrap items-center gap-2 text-2xs text-muted-foreground">
          {record.modelUsed ? (
            <Badge
              variant="secondary"
              size="sm"
              title={record.modelUsed}
              className="min-w-0 max-w-full shrink overflow-hidden sm:min-w-0"
            >
              <span className="min-w-0 truncate">{record.modelUsed}</span>
            </Badge>
          ) : null}
          {record.failoverEvents.length > 0 ? (
            <Badge variant="warning" size="sm" className="max-w-full">
              <RefreshCwIcon aria-hidden />
              <T>
                <Var>{record.failoverEvents.length}</Var> failover
              </T>
            </Badge>
          ) : null}
          <span className="shrink-0">
            <T>
              <Var>{totalTokens.toLocaleString()}</Var> tokens
            </T>
          </span>
          {record.estimatedCostUsd !== null ? (
            <span className="shrink-0">${record.estimatedCostUsd.toFixed(4)}</span>
          ) : null}
        </div>

        {record.toolsInvoked.length > 0 ? (
          <div
            data-slot="audit-tools-row"
            className="flex min-w-0 max-w-full flex-wrap items-center gap-1 text-2xs text-muted-foreground"
          >
            <WrenchIcon aria-hidden className="size-3 shrink-0" />
            {record.toolsInvoked.map((tool) => {
              const countLabel = `×${tool.count}${tool.errorCount > 0 ? ` (${tool.errorCount}!)` : ""}`;
              return (
                <Badge
                  key={tool.name}
                  variant={tool.errorCount > 0 ? "error" : "outline"}
                  size="sm"
                  title={`${tool.name} ${countLabel}`}
                  className="min-w-0 max-w-full shrink overflow-hidden sm:min-w-0"
                >
                  <span className="min-w-0 truncate">{tool.name}</span>
                  <span className="shrink-0">{countLabel}</span>
                </Badge>
              );
            })}
          </div>
        ) : null}

        {expanded ? (
          <div className="min-w-0 space-y-2 border-t border-border/60 pt-2 text-xs">
            {record.failoverEvents.length > 0 ? (
              <div className="min-w-0 space-y-1">
                <p className="font-medium text-foreground">{gt`Failover Chain`}</p>
                {record.failoverEvents.map((ev) => (
                  <p
                    key={`${ev.at}:${ev.from}:${ev.to}`}
                    className="min-w-0 wrap-anywhere font-mono text-2xs text-muted-foreground"
                  >
                    {ev.from} → {ev.to} ({ev.reason})
                  </p>
                ))}
              </div>
            ) : null}
            {record.summary ? (
              <p className="min-w-0 wrap-anywhere whitespace-pre-wrap text-foreground">
                {record.summary}
              </p>
            ) : null}
            {record.error ? (
              <p className="flex min-w-0 items-start gap-1.5 text-destructive-foreground">
                <AlertTriangleIcon aria-hidden className="mt-0.5 size-3.5 shrink-0" />
                <span className="min-w-0 flex-1 wrap-anywhere">{record.error}</span>
              </p>
            ) : null}
          </div>
        ) : null}
      </div>
    );
  };

  return (
    <section className="min-w-0 space-y-3" data-slot="triggers-audit-panel">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-1.5" role="tablist">
          <Button
            role="tab"
            aria-selected={activeTab === "triggers"}
            size="xs-pill"
            variant={activeTab === "triggers" ? "default" : "outline"}
            onClick={() => setActiveTab("triggers")}
          >
            <ZapIcon aria-hidden />
            {gt`Triggers`}
            <Badge size="sm" variant={activeTab === "triggers" ? "secondary" : "outline"}>
              {triggers.length}
            </Badge>
          </Button>
          <Button
            role="tab"
            aria-selected={activeTab === "audit"}
            size="xs-pill"
            variant={activeTab === "audit" ? "default" : "outline"}
            onClick={() => setActiveTab("audit")}
          >
            <ActivityIcon aria-hidden />
            {gt`Audit Trail`}
            <Badge size="sm" variant={activeTab === "audit" ? "secondary" : "outline"}>
              {combinedAuditRecords.length}
            </Badge>
          </Button>
        </div>

        {activeTab === "triggers" ? (
          <Button
            size="xs"
            variant="default"
            disabled={!upsertTrigger.allowed}
            onClick={() => {
              setDraft(emptyTriggerDraft(defaultProjectId));
              setFeedback(null);
            }}
          >
            <PlusIcon aria-hidden />
            {gt`New Trigger`}
          </Button>
        ) : null}
      </div>

      {feedback !== null ? (
        <Alert variant={feedback.tone === "error" ? "error" : "info"}>
          <AlertDescription>{feedback.message}</AlertDescription>
        </Alert>
      ) : null}

      {activeTab === "triggers" ? (
        <div className="space-y-3">
          {draft !== null ? (
            <div className="space-y-3 rounded-xl border border-border bg-card p-4">
              <div className="flex items-center justify-between gap-2">
                <h4 className="text-sm font-semibold text-foreground">
                  {draft.id ? gt`Edit Trigger` : gt`Create Trigger`}
                </h4>
                <Button
                  size="icon-xs"
                  variant="ghost"
                  aria-label={gt`Close trigger editor`}
                  onClick={() => setDraft(null)}
                >
                  <XIcon aria-hidden />
                </Button>
              </div>

              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <div className="space-y-1">
                  <Label htmlFor="trigger-name">{gt`Trigger Name`}</Label>
                  <Input
                    id="trigger-name"
                    size="sm"
                    value={draft.name}
                    onChange={(event) => setDraft({ ...draft, name: event.target.value })}
                    placeholder={gt`Daily PR triage`}
                  />
                </div>
                <div className="space-y-1">
                  <Label htmlFor="trigger-kind">{gt`Trigger Kind`}</Label>
                  <Select
                    value={draft.kind}
                    onValueChange={(value) => {
                      if (value) setDraft({ ...draft, kind: value as AgyBotTriggerKind });
                    }}
                  >
                    <SelectTrigger id="trigger-kind" size="sm">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectPopup>
                      {TRIGGER_KIND_ORDER.map((kind) => (
                        <SelectItem key={kind} value={kind}>
                          {m(TRIGGER_KIND_LABELS[kind])}
                        </SelectItem>
                      ))}
                    </SelectPopup>
                  </Select>
                </div>
              </div>

              <div className="space-y-1">
                <Label htmlFor="trigger-prompt">{gt`Prompt / Instructions`}</Label>
                <Textarea
                  id="trigger-prompt"
                  rows={3}
                  value={draft.prompt}
                  onChange={(event) => setDraft({ ...draft, prompt: event.target.value })}
                  placeholder={gt`What should the bot do when this trigger fires?`}
                />
              </div>

              {draft.kind === "cron" ? (
                <div className="space-y-2 rounded-lg border border-border/70 bg-muted/20 p-3">
                  <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
                    <div className="space-y-1">
                      <Label htmlFor="trigger-cron-expr">{gt`Cron Expression`}</Label>
                      <Input
                        id="trigger-cron-expr"
                        size="sm"
                        value={draft.cronExpression}
                        onChange={(event) =>
                          setDraft({ ...draft, cronExpression: event.target.value })
                        }
                        placeholder="0 9 * * 1-5"
                      />
                    </div>
                    <div className="space-y-1">
                      <Label htmlFor="trigger-cron-tz">{gt`Timezone`}</Label>
                      <Input
                        id="trigger-cron-tz"
                        size="sm"
                        value={draft.cronTimezone}
                        onChange={(event) =>
                          setDraft({ ...draft, cronTimezone: event.target.value })
                        }
                        placeholder="UTC"
                      />
                    </div>
                    <div className="space-y-1">
                      <Label htmlFor="trigger-cron-misfire">{gt`Misfire Policy`}</Label>
                      <Select
                        value={draft.cronMisfire}
                        onValueChange={(value) => {
                          if (value) {
                            setDraft({ ...draft, cronMisfire: value as AgyBotCronMisfirePolicy });
                          }
                        }}
                      >
                        <SelectTrigger id="trigger-cron-misfire" size="sm">
                          <SelectValue />
                        </SelectTrigger>
                        <SelectPopup>
                          <SelectItem value="skip">{gt`Skip missed runs`}</SelectItem>
                          <SelectItem value="run_once">{gt`Run once on catch-up`}</SelectItem>
                        </SelectPopup>
                      </Select>
                    </div>
                  </div>
                  <p className="flex items-center gap-1.5 text-xs text-muted-foreground">
                    <ClockIcon aria-hidden className="size-3.5" />
                    <span>{describeCronExpression(draft.cronExpression, m)}</span>
                  </p>
                </div>
              ) : null}

              {draft.kind === "repo_change" ? (
                <div className="grid grid-cols-1 gap-2 rounded-lg border border-border/70 bg-muted/20 p-3 sm:grid-cols-2">
                  <div className="space-y-1">
                    <Label htmlFor="trigger-repo-project">{gt`Project`}</Label>
                    <Select
                      value={draft.projectId}
                      onValueChange={(value) => {
                        if (value) setDraft({ ...draft, projectId: value });
                      }}
                    >
                      <SelectTrigger id="trigger-repo-project" size="sm">
                        <SelectValue />
                      </SelectTrigger>
                      <SelectPopup>
                        {envProjects.map((project) => (
                          <SelectItem key={project.id} value={project.id}>
                            {project.title}
                          </SelectItem>
                        ))}
                      </SelectPopup>
                    </Select>
                  </div>
                  <div className="space-y-1">
                    <Label htmlFor="trigger-repo-branch">{gt`Branch Pattern`}</Label>
                    <Input
                      id="trigger-repo-branch"
                      size="sm"
                      value={draft.branchPattern}
                      onChange={(event) =>
                        setDraft({ ...draft, branchPattern: event.target.value })
                      }
                      placeholder="main"
                    />
                  </div>
                  <div className="space-y-1">
                    <Label htmlFor="trigger-repo-globs">{gt`Path Globs (comma-separated)`}</Label>
                    <Input
                      id="trigger-repo-globs"
                      size="sm"
                      value={draft.pathGlobsText}
                      onChange={(event) =>
                        setDraft({ ...draft, pathGlobsText: event.target.value })
                      }
                      placeholder="apps/**, packages/**"
                    />
                  </div>
                  <div className="space-y-1">
                    <Label htmlFor="trigger-repo-debounce">{gt`Debounce (seconds)`}</Label>
                    <Input
                      id="trigger-repo-debounce"
                      size="sm"
                      type="number"
                      min={1}
                      max={3600}
                      value={draft.debounceSec}
                      onChange={(event) =>
                        setDraft({ ...draft, debounceSec: Number(event.target.value) || 30 })
                      }
                    />
                  </div>
                </div>
              ) : null}

              {draft.kind === "pr_event" ? (
                <div className="space-y-2 rounded-lg border border-border/70 bg-muted/20 p-3">
                  <div className="space-y-1">
                    <Label htmlFor="trigger-pr-project">{gt`Project`}</Label>
                    <Select
                      value={draft.projectId}
                      onValueChange={(value) => {
                        if (value) setDraft({ ...draft, projectId: value });
                      }}
                    >
                      <SelectTrigger id="trigger-pr-project" size="sm">
                        <SelectValue />
                      </SelectTrigger>
                      <SelectPopup>
                        {envProjects.map((project) => (
                          <SelectItem key={project.id} value={project.id}>
                            {project.title}
                          </SelectItem>
                        ))}
                      </SelectPopup>
                    </Select>
                  </div>
                  <div className="flex flex-wrap items-center gap-3">
                    {PR_EVENT_TYPES.map((eventType) => {
                      const checked = draft.prEvents.includes(eventType);
                      return (
                        <label
                          key={eventType}
                          className="flex items-center gap-1.5 text-xs text-foreground"
                        >
                          <Checkbox
                            checked={checked}
                            onCheckedChange={(nextChecked) => {
                              const next = nextChecked
                                ? [...new Set([...draft.prEvents, eventType])]
                                : draft.prEvents.filter((entry) => entry !== eventType);
                              setDraft({ ...draft, prEvents: next });
                            }}
                          />
                          <span>{eventType}</span>
                        </label>
                      );
                    })}
                  </div>
                </div>
              ) : null}

              {draft.kind === "bot_handoff" ? (
                <div className="space-y-2 rounded-lg border border-border/70 bg-muted/20 p-3">
                  <div className="space-y-1">
                    <span className="text-xs font-medium text-foreground">
                      {gt`Source Bots (leave empty for any bot)`}
                    </span>
                    <div className="flex flex-wrap gap-1.5">
                      {peerBots.map((peer) => {
                        const active = draft.fromBotIds.includes(peer.id);
                        return (
                          <Button
                            key={peer.id}
                            size="xs"
                            variant={active ? "default" : "outline"}
                            onClick={() => {
                              const next = active
                                ? draft.fromBotIds.filter((id) => id !== peer.id)
                                : [...draft.fromBotIds, peer.id];
                              setDraft({ ...draft, fromBotIds: next });
                            }}
                          >
                            {peer.name}
                          </Button>
                        );
                      })}
                    </div>
                  </div>
                  <div className="space-y-1">
                    <Label htmlFor="trigger-handoff-tag">{gt`Tag Filter (optional)`}</Label>
                    <Input
                      id="trigger-handoff-tag"
                      size="sm"
                      value={draft.tagFilter}
                      onChange={(event) => setDraft({ ...draft, tagFilter: event.target.value })}
                      placeholder="qa-ready"
                    />
                  </div>
                </div>
              ) : null}

              {draft.kind === "swarm_completed" ? (
                <div className="flex flex-wrap items-center gap-4 rounded-lg border border-border/70 bg-muted/20 p-3">
                  <label className="flex items-center gap-2 text-xs text-foreground">
                    <Switch
                      checked={draft.onlyWhenParticipating}
                      onCheckedChange={(checked) =>
                        setDraft({ ...draft, onlyWhenParticipating: checked })
                      }
                    />
                    <span>{gt`Only when bot participated`}</span>
                  </label>
                  <label className="flex items-center gap-2 text-xs text-foreground">
                    <Switch
                      checked={draft.originBotOnly}
                      onCheckedChange={(checked) => setDraft({ ...draft, originBotOnly: checked })}
                    />
                    <span>{gt`Origin bot only`}</span>
                  </label>
                </div>
              ) : null}

              <div className="flex items-center justify-end gap-2">
                <Button size="xs" variant="ghost" onClick={() => setDraft(null)}>
                  {gt`Cancel`}
                </Button>
                <Button
                  size="xs"
                  variant="default"
                  disabled={
                    saving ||
                    !upsertTrigger.allowed ||
                    draft.name.trim().length === 0 ||
                    draft.prompt.trim().length === 0
                  }
                  onClick={() => {
                    void handleSaveTrigger();
                  }}
                >
                  <SaveIcon aria-hidden />
                  {gt`Save Trigger`}
                </Button>
              </div>
            </div>
          ) : null}

          {triggers.length === 0 && draft === null ? (
            <p className="rounded-lg border border-dashed border-border p-4 text-xs text-muted-foreground">
              {gt`No triggers configured yet. Create a cron schedule or event trigger to automate this bot.`}
            </p>
          ) : (
            <div className="space-y-2">
              {triggers.map((trigger) => {
                const busy = busyId === trigger.id;
                return (
                  <div
                    key={trigger.id}
                    data-trigger-id={trigger.id}
                    className="space-y-2 rounded-lg border border-border bg-card p-3"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span className="text-sm font-medium text-foreground">{trigger.name}</span>
                        <Badge variant="outline" size="sm">
                          {m(TRIGGER_KIND_LABELS[trigger.kind])}
                        </Badge>
                        {trigger.lastStatus ? (
                          <Badge variant={trigger.lastError ? "error" : "secondary"} size="sm">
                            {trigger.lastStatus}
                          </Badge>
                        ) : null}
                      </div>

                      <div className="flex items-center gap-1.5">
                        <Switch
                          checked={trigger.enabled}
                          disabled={busy || !upsertTrigger.allowed}
                          aria-label={gt`Toggle trigger`}
                          onCheckedChange={(checked) => {
                            void handleToggleTrigger(trigger, checked);
                          }}
                        />
                        <Button
                          size="xs"
                          variant="secondary"
                          disabled={busy || !runTriggerNow.allowed}
                          onClick={() => {
                            void handleRunNow(trigger.id);
                          }}
                        >
                          <PlayIcon aria-hidden />
                          {gt`Run Now`}
                        </Button>
                        <Button
                          size="icon-xs"
                          variant="ghost"
                          disabled={busy}
                          aria-label={gt`Edit trigger`}
                          onClick={() => setDraft(draftFromTrigger(trigger, defaultProjectId))}
                        >
                          <PencilIcon aria-hidden />
                        </Button>
                        <Button
                          size="icon-xs"
                          variant="ghost-destructive"
                          disabled={busy || !deleteTrigger.allowed}
                          aria-label={gt`Delete trigger`}
                          onClick={() => {
                            void handleDeleteTrigger(trigger.id);
                          }}
                        >
                          <Trash2Icon aria-hidden />
                        </Button>
                      </div>
                    </div>

                    <p className="text-xs text-muted-foreground">{trigger.prompt}</p>

                    <div className="flex flex-wrap items-center gap-3 text-2xs text-muted-foreground">
                      <span>
                        <T>
                          Runs: <Var>{trigger.runCount}</Var>
                        </T>
                      </span>
                      {trigger.nextRunAt ? (
                        <span>
                          <T>
                            Next run: <Var>{new Date(trigger.nextRunAt).toLocaleString()}</Var>
                          </T>
                        </span>
                      ) : null}
                      {trigger.config.kind === "cron" ? (
                        <span className="font-mono">
                          {trigger.config.expression} ({trigger.config.timezone})
                        </span>
                      ) : null}
                    </div>

                    {trigger.lastError ? (
                      <p className="text-xs text-destructive-foreground">{trigger.lastError}</p>
                    ) : null}
                  </div>
                );
              })}
            </div>
          )}
        </div>
      ) : (
        <div className="min-w-0 space-y-3">
          <div className="flex flex-wrap items-center gap-2">
            <Select
              value={auditStatusFilter}
              onValueChange={(value) => {
                if (value) {
                  setAuditStatusFilter(value as AgyBotExecutionStatus | "all");
                  setAuditCursor(undefined);
                  setPriorAuditRecords([]);
                }
              }}
            >
              <SelectTrigger size="sm" aria-label={gt`Filter audit status`}>
                <SelectValue />
              </SelectTrigger>
              <SelectPopup>
                {AUDIT_STATUS_OPTIONS.map((option) => (
                  <SelectItem key={option} value={option}>
                    {option === "all" ? gt`All statuses` : option}
                  </SelectItem>
                ))}
              </SelectPopup>
            </Select>

            <Select
              value={auditTriggerFilter}
              onValueChange={(value) => {
                if (value) {
                  setAuditTriggerFilter(value as AgyBotExecutionTriggerKind | "all");
                  setAuditCursor(undefined);
                  setPriorAuditRecords([]);
                }
              }}
            >
              <SelectTrigger size="sm" aria-label={gt`Filter audit trigger kind`}>
                <SelectValue />
              </SelectTrigger>
              <SelectPopup>
                {AUDIT_TRIGGER_KIND_OPTIONS.map((option) => (
                  <SelectItem key={option} value={option}>
                    {option === "all" ? gt`All trigger kinds` : option}
                  </SelectItem>
                ))}
              </SelectPopup>
            </Select>
          </div>

          {combinedAuditRecords.length === 0 ? (
            <p className="rounded-lg border border-dashed border-border p-4 text-xs text-muted-foreground">
              {gt`No execution audit entries match the selected filters.`}
            </p>
          ) : combinedAuditRecords.length > 20 ? (
            <div className="h-96 min-w-0">
              <LegendList
                data={combinedAuditRecords}
                keyExtractor={(record) => record.id}
                estimatedItemSize={104}
                recycleItems
                style={{ height: 384, width: "100%" }}
                renderItem={({ item }) => (
                  <div className="min-w-0 pb-2">{renderAuditRow(item)}</div>
                )}
              />
            </div>
          ) : (
            <div className="min-w-0 space-y-2">
              {combinedAuditRecords.map((record) => renderAuditRow(record))}
            </div>
          )}

          {auditQuery.data?.hasMore && auditQuery.data.nextCursor ? (
            <div className="flex justify-center">
              <Button
                size="xs"
                variant="outline"
                onClick={() => {
                  setPriorAuditRecords(combinedAuditRecords);
                  setAuditCursor(auditQuery.data?.nextCursor ?? undefined);
                }}
              >
                {gt`Load more`}
              </Button>
            </div>
          ) : null}
        </div>
      )}
    </section>
  );
}
