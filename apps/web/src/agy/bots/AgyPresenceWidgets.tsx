import {
  summarizePresenceCounts,
  type PresenceCountSubject,
} from "@t3tools/client-runtime/agy/selectors";
import {
  AGY_BOT_PRESENCE_STATES,
  type AgyBotBudgetStatus,
  type AgyBotPresenceEntry,
  type AgyBotPresenceState,
  type BotId,
  type EnvironmentId,
} from "@t3tools/contracts";
import { msg, part, plural, T, useGT, useMessages, Var, type Msg } from "gt-react";
import {
  AlertOctagonIcon,
  ArrowLeftRightIcon,
  BrainIcon,
  CircleDotIcon,
  Clock3Icon,
  GaugeIcon,
  HexagonIcon,
  PauseIcon,
  PlayIcon,
  RepeatIcon,
  ShieldAlertIcon,
  WrenchIcon,
} from "lucide-react";
import { useState } from "react";

import { Badge } from "~/components/ui/badge";
import { Button } from "~/components/ui/button";
import {
  Select,
  SelectItem,
  SelectPopup,
  SelectTrigger,
  SelectValue,
} from "~/components/ui/select";
import { cn } from "~/lib/utils";
import {
  useAgyBotPresence,
  useAgyBotPresenceAcross,
  useAgyBotsV2EnvironmentIds,
  useUpdateAgyBotProfile,
} from "~/state/agyBotsV2";
import { useEnvironments } from "~/state/environments";

export type AgyBadgeVariant = "info" | "secondary" | "success" | "warning" | "error" | "outline";

const AGY_BOT_PRESENCE_LABELS: Readonly<Record<AgyBotPresenceState, string | Msg>> = {
  working: msg({ context: "bot presence state" })`Working`,
  thinking: msg({ context: "bot presence state" })`Thinking`,
  running_routine: msg({ context: "bot presence state" })`Running routine`,
  waiting_approval: msg({ context: "bot presence state" })`Waiting approval`,
  blocked: msg({ context: "bot presence state" })`Blocked`,
  idle: msg({ context: "bot presence state" })`Idle`,
};

function agyBotPresenceBadgeVariant(state: AgyBotPresenceState): AgyBadgeVariant {
  switch (state) {
    case "working":
      return "info";
    case "thinking":
      return "secondary";
    case "running_routine":
      return "success";
    case "waiting_approval":
      return "warning";
    case "blocked":
      return "error";
    case "idle":
      return "outline";
  }
}

export function agyBudgetStatusBadgeVariant(status: AgyBotBudgetStatus): AgyBadgeVariant {
  switch (status) {
    case "ok":
      return "success";
    case "warning":
      return "warning";
    case "exceeded":
      return "error";
  }
}

const BUDGET_STATUS_LABELS: Readonly<Record<AgyBotBudgetStatus, string | Msg>> = {
  ok: msg({ context: "bot budget status pill" })`Budget OK`,
  warning: msg({ context: "bot budget status pill" })`Budget warning`,
  exceeded: msg({ context: "bot budget status pill" })`Budget exceeded`,
};

function PresenceStateIcon({ state }: { readonly state: AgyBotPresenceState }) {
  switch (state) {
    case "working":
      return <WrenchIcon aria-hidden />;
    case "thinking":
      return <BrainIcon aria-hidden />;
    case "running_routine":
      return <Clock3Icon aria-hidden />;
    case "waiting_approval":
      return <ShieldAlertIcon aria-hidden />;
    case "blocked":
      return <AlertOctagonIcon aria-hidden />;
    case "idle":
      return <CircleDotIcon aria-hidden />;
  }
}

export interface AgyBotPresenceBadgeProps {
  readonly state: AgyBotPresenceState;
  readonly paused?: boolean | undefined;
  readonly pendingNeedsYouCount?: number | undefined;
  readonly size?: "sm" | "default" | undefined;
  readonly className?: string | undefined;
}

export function AgyBotPresenceBadge({
  state,
  paused = false,
  pendingNeedsYouCount = 0,
  size = "sm",
  className,
}: AgyBotPresenceBadgeProps) {
  const m = useMessages();
  const gt = useGT();

  return (
    <span className={cn("inline-flex flex-wrap items-center gap-1", className)}>
      <Badge
        size={size}
        variant={agyBotPresenceBadgeVariant(state)}
        data-testid="agy-bot-presence-badge"
        data-presence-state={state}
      >
        <PresenceStateIcon state={state} />
        {m(AGY_BOT_PRESENCE_LABELS[state])}
      </Badge>
      {paused ? (
        <Badge size={size} variant="outline" data-testid="agy-bot-paused-badge">
          <PauseIcon aria-hidden />
          <T>Paused</T>
        </Badge>
      ) : null}
      {pendingNeedsYouCount > 0 ? (
        <Badge size={size} variant="warning" data-testid="agy-bot-needs-you-badge">
          {gt`${plural({ count: pendingNeedsYouCount }, { one: part`${{ count: pendingNeedsYouCount }} needs you`, other: part`${{ count: pendingNeedsYouCount }} need you` })}`}
        </Badge>
      ) : null}
    </span>
  );
}

export interface AgyBotLiveStatusStripProps {
  readonly presence: AgyBotPresenceEntry | null;
  readonly compact?: boolean | undefined;
  readonly showBudgetOk?: boolean | undefined;
  readonly hideIdleBadge?: boolean | undefined;
  readonly onResumeBot?: (() => void) | undefined;
  readonly onPauseBot?: (() => void) | undefined;
  readonly pauseActionDisabled?: boolean | undefined;
  readonly pauseActionBusy?: boolean | undefined;
  readonly className?: string | undefined;
}

export function AgyBotLiveStatusStrip({
  presence,
  compact = false,
  showBudgetOk = true,
  hideIdleBadge = false,
  onResumeBot,
  onPauseBot,
  pauseActionDisabled = false,
  pauseActionBusy = false,
  className,
}: AgyBotLiveStatusStripProps) {
  const gt = useGT();
  const m = useMessages();

  if (presence === null) return null;

  const clampedProgress =
    presence.progressPercent === null
      ? null
      : Math.min(100, Math.max(0, Math.round(presence.progressPercent)));
  const showBudgetPill = showBudgetOk || presence.budgetStatus !== "ok";
  const hasProgressRow =
    presence.currentTaskTitle !== null ||
    presence.currentToolLabel !== null ||
    clampedProgress !== null;

  const showPresenceBadge = !(
    hideIdleBadge &&
    presence.state === "idle" &&
    !presence.paused &&
    presence.pendingNeedsYouCount === 0
  );

  return (
    <div
      data-testid="agy-bot-live-status-strip"
      data-presence-state={presence.state}
      className={cn(
        "flex flex-col gap-2 rounded-lg border border-border/70 bg-muted/25 p-2.5",
        compact && "gap-1.5 p-2",
        className,
      )}
    >
      <div className="flex flex-wrap items-center justify-between gap-1.5">
        {showPresenceBadge ? (
          <AgyBotPresenceBadge
            state={presence.state}
            paused={presence.paused}
            pendingNeedsYouCount={presence.pendingNeedsYouCount}
            size="sm"
          />
        ) : null}

        <div className="flex flex-wrap items-center gap-1">
          {presence.activeRoutineName !== null ? (
            <Badge size="sm" variant="outline" data-testid="agy-bot-routine-chip">
              <RepeatIcon aria-hidden />
              <span className="max-w-36 truncate">{presence.activeRoutineName}</span>
            </Badge>
          ) : null}

          {presence.activeSwarmIds.length > 0 ? (
            <Badge size="sm" variant="info" data-testid="agy-bot-swarm-chip">
              <HexagonIcon aria-hidden />
              {gt`${plural({ count: presence.activeSwarmIds.length }, { one: part`${{ count: presence.activeSwarmIds.length }} swarm`, other: part`${{ count: presence.activeSwarmIds.length }} swarms` })}`}
            </Badge>
          ) : null}

          {presence.failoverActive ? (
            <Badge size="sm" variant="warning" data-testid="agy-bot-failover-badge">
              <ArrowLeftRightIcon aria-hidden />
              {presence.activeModelLabel !== null
                ? gt`Failover: ${{ model: presence.activeModelLabel }}`
                : gt`Failover active`}
            </Badge>
          ) : presence.activeModelLabel !== null && !compact ? (
            <Badge size="sm" variant="secondary" data-testid="agy-bot-active-model-badge">
              {presence.activeModelLabel}
            </Badge>
          ) : null}

          {showBudgetPill ? (
            <Badge
              size="sm"
              variant={agyBudgetStatusBadgeVariant(presence.budgetStatus)}
              data-testid="agy-bot-budget-pill"
              data-budget-status={presence.budgetStatus}
            >
              <GaugeIcon aria-hidden />
              {m(BUDGET_STATUS_LABELS[presence.budgetStatus])}
            </Badge>
          ) : null}

          {!presence.paused && !compact && onPauseBot ? (
            <Button
              type="button"
              size="micro"
              variant="ghost"
              data-testid="agy-bot-pause-btn"
              disabled={pauseActionDisabled || pauseActionBusy}
              onClick={(event) => {
                event.stopPropagation();
                onPauseBot();
              }}
            >
              <PauseIcon aria-hidden />
              <T>Pause</T>
            </Button>
          ) : null}
        </div>
      </div>

      {hasProgressRow ? (
        <div className="flex flex-col gap-1">
          <div className="flex items-center justify-between gap-2 text-xs">
            <div className="min-w-0 flex-1 truncate text-foreground/90">
              {presence.currentTaskTitle !== null ? (
                <span className="font-medium">{presence.currentTaskTitle}</span>
              ) : null}
              {presence.currentTaskTitle !== null && presence.currentToolLabel !== null ? (
                <span className="mx-1 text-muted-foreground">·</span>
              ) : null}
              {presence.currentToolLabel !== null ? (
                <span className="font-mono text-muted-foreground">{presence.currentToolLabel}</span>
              ) : null}
            </div>
            {clampedProgress !== null ? (
              <span
                data-testid="agy-bot-progress-value"
                className="shrink-0 font-mono text-2xs tabular-nums text-muted-foreground"
              >
                {clampedProgress}%
              </span>
            ) : null}
          </div>
          {clampedProgress !== null ? (
            <div
              role="progressbar"
              aria-label={gt`Task progress`}
              aria-valuemin={0}
              aria-valuemax={100}
              aria-valuenow={clampedProgress}
              className="h-1.5 w-full overflow-hidden rounded-full bg-muted"
            >
              <div
                className={cn(
                  "h-full rounded-full transition-[width] duration-200",
                  presence.state === "blocked"
                    ? "bg-destructive"
                    : presence.state === "waiting_approval"
                      ? "bg-warning"
                      : "bg-primary",
                )}
                style={{ width: `${clampedProgress}%` }}
              />
            </div>
          ) : null}
        </div>
      ) : null}

      {presence.paused ? (
        <div
          data-testid="agy-bot-paused-banner"
          className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-warning/35 bg-warning-surface px-2 py-1.5 text-xs text-warning-foreground"
        >
          <div className="flex min-w-0 flex-1 items-center gap-1.5">
            <PauseIcon aria-hidden className="size-3.5 shrink-0" />
            <span className="min-w-0 flex-1 wrap-anywhere">
              <T>Bot is paused. New turns are blocked until resumed.</T>
            </span>
          </div>
          {onResumeBot ? (
            <Button
              type="button"
              size="micro"
              variant="outline"
              data-testid="agy-bot-resume-btn"
              disabled={pauseActionDisabled || pauseActionBusy}
              onClick={(event) => {
                event.stopPropagation();
                onResumeBot();
              }}
            >
              <PlayIcon aria-hidden />
              <T>Resume bot</T>
            </Button>
          ) : null}
        </div>
      ) : null}

      {presence.blockedReason !== null ? (
        <div
          data-testid="agy-bot-blocked-reason"
          className="flex items-start gap-1.5 rounded-md border border-destructive/30 bg-destructive/8 px-2 py-1 text-xs text-destructive-foreground"
        >
          <AlertOctagonIcon aria-hidden className="mt-0.5 size-3.5 shrink-0" />
          <span className="min-w-0 flex-1 wrap-anywhere">
            <T>
              Blocked: <Var>{presence.blockedReason}</Var>
            </T>
          </span>
        </div>
      ) : null}
    </div>
  );
}

export interface ConnectedAgyBotLiveStatusStripProps {
  readonly environmentId: EnvironmentId | null;
  readonly botId: BotId | null;
  readonly compact?: boolean | undefined;
  readonly showBudgetOk?: boolean | undefined;
  readonly hideIdleBadge?: boolean | undefined;
  readonly className?: string | undefined;
}

export function ConnectedAgyBotLiveStatusStrip({
  environmentId,
  botId,
  compact,
  showBudgetOk,
  hideIdleBadge,
  className,
}: ConnectedAgyBotLiveStatusStripProps) {
  const presence = useAgyBotPresence(environmentId, botId);
  const updateProfile = useUpdateAgyBotProfile(environmentId);
  const [pauseBusy, setPauseBusy] = useState(false);

  const handleSetPaused = async (nextPaused: boolean) => {
    if (botId === null || !updateProfile.allowed || pauseBusy) return;
    setPauseBusy(true);
    await updateProfile.run({ botId, paused: nextPaused });
    setPauseBusy(false);
  };

  return (
    <AgyBotLiveStatusStrip
      presence={presence}
      compact={compact}
      showBudgetOk={showBudgetOk}
      hideIdleBadge={hideIdleBadge}
      onResumeBot={
        botId !== null && updateProfile.allowed ? () => void handleSetPaused(false) : undefined
      }
      onPauseBot={
        botId !== null && updateProfile.allowed ? () => void handleSetPaused(true) : undefined
      }
      pauseActionDisabled={!updateProfile.allowed}
      pauseActionBusy={pauseBusy}
      className={className}
    />
  );
}

export interface AgyEnvironmentOption {
  readonly environmentId: EnvironmentId;
  readonly label: string;
}

export interface AgyHivePresenceOverviewBarProps {
  readonly entries: readonly PresenceCountSubject[];
  readonly environments?: readonly AgyEnvironmentOption[] | undefined;
  readonly selectedEnvironmentId?: EnvironmentId | null | undefined;
  readonly selectedEnvironmentLabel?: string | undefined;
  readonly onSelectEnvironment?: ((environmentId: EnvironmentId | null) => void) | undefined;
  readonly activeStateFilter?: AgyBotPresenceState | null | undefined;
  readonly onSelectStateFilter?: ((state: AgyBotPresenceState | null) => void) | undefined;
  readonly className?: string | undefined;
}

const ALL_ENVIRONMENTS_VALUE = "__all_environments__";

export function AgyHivePresenceOverviewBar({
  entries,
  environments,
  selectedEnvironmentId = null,
  selectedEnvironmentLabel,
  onSelectEnvironment,
  activeStateFilter = null,
  onSelectStateFilter,
  className,
}: AgyHivePresenceOverviewBarProps) {
  const gt = useGT();
  const m = useMessages();
  const counts = summarizePresenceCounts(entries);

  const selectedLabel =
    selectedEnvironmentId === null
      ? gt`All environments`
      : (selectedEnvironmentLabel ??
        environments?.find((env) => env.environmentId === selectedEnvironmentId)?.label ??
        selectedEnvironmentId);

  return (
    <div
      data-testid="agy-hive-presence-overview"
      className={cn(
        "flex flex-wrap items-center justify-between gap-2 rounded-xl border border-border/70 bg-card/60 px-3 py-2",
        className,
      )}
    >
      <div className="flex flex-wrap items-center gap-1.5">
        <Badge size="sm" variant="secondary" data-testid="agy-overview-total">
          {gt`${plural({ count: counts.total }, { one: part`${{ count: counts.total }} bot`, other: part`${{ count: counts.total }} bots` })}`}
        </Badge>
        {AGY_BOT_PRESENCE_STATES.map((state) => {
          const count = counts.byState[state];
          const isSelected = activeStateFilter === state;
          if (count === 0 && !isSelected) return null;
          const label = m(AGY_BOT_PRESENCE_LABELS[state]);
          if (onSelectStateFilter) {
            return (
              <Button
                key={state}
                type="button"
                size="micro"
                variant={isSelected ? "default" : "outline"}
                aria-pressed={isSelected}
                data-testid={`agy-overview-state-${state}`}
                onClick={() => onSelectStateFilter(isSelected ? null : state)}
              >
                <PresenceStateIcon state={state} />
                <span>{label}</span>
                <span className="font-mono tabular-nums">{count}</span>
              </Button>
            );
          }
          return (
            <Badge
              key={state}
              size="sm"
              variant={agyBotPresenceBadgeVariant(state)}
              data-testid={`agy-overview-state-${state}`}
            >
              <PresenceStateIcon state={state} />
              <span>{label}</span>
              <span className="font-mono tabular-nums">{count}</span>
            </Badge>
          );
        })}
        {counts.paused > 0 ? (
          <Badge size="sm" variant="outline" data-testid="agy-overview-paused">
            <PauseIcon aria-hidden />
            {gt`${{ count: counts.paused }} paused`}
          </Badge>
        ) : null}
      </div>

      {environments && environments.length > 0 && onSelectEnvironment ? (
        <div className="w-44 shrink-0">
          <Select
            value={selectedEnvironmentId ?? ALL_ENVIRONMENTS_VALUE}
            onValueChange={(nextValue) => {
              if (nextValue === null || nextValue === ALL_ENVIRONMENTS_VALUE) {
                onSelectEnvironment(null);
                return;
              }
              onSelectEnvironment(nextValue as EnvironmentId);
            }}
          >
            <SelectTrigger
              size="xs"
              aria-label={gt`Filter by environment`}
              data-testid="agy-overview-env-select"
            >
              <SelectValue>{selectedLabel}</SelectValue>
            </SelectTrigger>
            <SelectPopup>
              <SelectItem value={ALL_ENVIRONMENTS_VALUE}>{gt`All environments`}</SelectItem>
              {environments.map((environment) => (
                <SelectItem key={environment.environmentId} value={environment.environmentId}>
                  {environment.label}
                </SelectItem>
              ))}
            </SelectPopup>
          </Select>
        </div>
      ) : null}
    </div>
  );
}

export interface ConnectedAgyHivePresenceOverviewBarProps {
  readonly selectedEnvironmentId?: EnvironmentId | null | undefined;
  readonly onSelectEnvironment?: ((environmentId: EnvironmentId | null) => void) | undefined;
  readonly activeStateFilter?: AgyBotPresenceState | null | undefined;
  readonly onSelectStateFilter?: ((state: AgyBotPresenceState | null) => void) | undefined;
  readonly className?: string | undefined;
}

export function ConnectedAgyHivePresenceOverviewBar({
  selectedEnvironmentId = null,
  onSelectEnvironment,
  activeStateFilter = null,
  onSelectStateFilter,
  className,
}: ConnectedAgyHivePresenceOverviewBarProps) {
  const v2EnvironmentIds = useAgyBotsV2EnvironmentIds();
  const { environments } = useEnvironments();
  const targetEnvironmentIds =
    selectedEnvironmentId !== null ? [selectedEnvironmentId] : v2EnvironmentIds;
  const entries = useAgyBotPresenceAcross(targetEnvironmentIds);

  if (v2EnvironmentIds.length === 0) return null;

  const v2Set = new Set(v2EnvironmentIds);
  const environmentOptions: AgyEnvironmentOption[] = environments
    .filter((env) => v2Set.has(env.environmentId))
    .map((env) => ({
      environmentId: env.environmentId,
      label: env.label,
    }));

  const resolvedSelectedLabel =
    selectedEnvironmentId === null
      ? undefined
      : environments.find((env) => env.environmentId === selectedEnvironmentId)?.label;

  return (
    <AgyHivePresenceOverviewBar
      entries={entries}
      environments={environmentOptions}
      selectedEnvironmentId={selectedEnvironmentId}
      selectedEnvironmentLabel={resolvedSelectedLabel}
      onSelectEnvironment={onSelectEnvironment}
      activeStateFilter={activeStateFilter}
      onSelectStateFilter={onSelectStateFilter}
      className={className}
    />
  );
}
