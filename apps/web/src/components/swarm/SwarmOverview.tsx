import { useAtomValue } from "@effect/atom-react";
import {
  computeSwarmProgress,
  getSwarmStrategyPreset,
} from "@t3tools/client-runtime/agy/selectors";
import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { sideThreadOpenIntentOf } from "@t3tools/client-runtime/side-thread";
import { resolveProviderInstanceDisplayName } from "@t3tools/client-runtime/state/provider-instance-display";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import {
  type AgySwarmBoostRoundStatus,
  type AgySwarmGateStatus,
  type AgySwarmIntegrityMode,
  type AgySwarmMember,
  type AgySwarmMilestoneStatus,
  type AgySwarmPlan,
  type AgySwarmSnapshot,
  AuthOrchestrationOperateScope,
  type ScopedThreadRef,
  type ServerProvider,
} from "@t3tools/contracts";
import {
  AlertCircleIcon,
  ArrowUpRightIcon,
  BrainIcon,
  CheckCircle2Icon,
  CheckIcon,
  ChevronRightIcon,
  ChevronUpIcon,
  ClockIcon,
  CopyIcon,
  FileTextIcon,
  FolderIcon,
  GitBranchIcon,
  MessageSquareIcon,
  NetworkIcon,
  OctagonXIcon,
  PauseIcon,
  PlayIcon,
  RotateCwIcon,
  TriangleAlertIcon,
  UsersIcon,
  XCircleIcon,
  XIcon,
} from "lucide-react";
import { msg, T, useGT, useMessages, Var, plural, part, type Msg } from "gt-react";
import { type ReactNode, useEffect, useRef, useState } from "react";

import {
  SwarmBudgetSection,
  SwarmConsolidateWorktreesDrawer,
  SwarmExecutiveSummaryCard,
  SwarmTimelineSection,
} from "~/agy/swarm";
import { AgyConsolidationModal } from "~/agy/unification";
import { cn, isMacPlatform } from "~/lib/utils";
import { observeVisibleAnimation } from "~/lib/visibleAnimation";
import { agySwarmEnvironment } from "~/state/agySwarm";
import { useEnvironmentProviders } from "~/state/environments";
import { useEnvironmentScope } from "~/state/session";
import { threadEnvironment } from "~/state/threads";
import { useOrchestrationCommand } from "~/state/use-orchestration-command";
import { ProviderInstanceIcon } from "../chat/ProviderInstanceIcon";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { MiddleTruncate } from "../ui/middle-truncate";
import { Spinner } from "../ui/spinner";
import { toastManager } from "../ui/toast";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import {
  type BeeColors,
  formatTokenCount,
  memberBee,
  memberBriefPreview,
  memberCacheHitPercent,
  memberContextPercent,
  memberSnippet,
  memberTaskStatus,
  milestoneProgress,
  OVERVIEW_VISIBLE_WORKERS,
  overviewWorkers,
  previewWorkerBees,
  QUEEN_BEE,
  runningMembers,
  swarmTaskSummary,
  threadProgress,
  type ThreadProgressStatus,
} from "./swarmBoard.logic";
import { MEMBER_STATE_TEXT, SwarmAvatar, SwarmStateDot, useMemberStateLabel } from "./SwarmAvatar";
import { SwarmMemberModelControls } from "./SwarmMemberModelControls";

type BadgeVariant = "secondary" | "info" | "warning" | "success" | "error" | "outline";

const INTEGRITY_LABELS: Record<AgySwarmIntegrityMode, string | Msg> = {
  development: msg({ context: "teamwork integrity mode" })`Development`,
  demo: msg({ context: "teamwork integrity mode" })`Demo`,
  benchmark: msg({ context: "teamwork integrity mode" })`Benchmark`,
};

const INTEGRITY_VARIANT: Record<AgySwarmIntegrityMode, BadgeVariant> = {
  development: "info",
  demo: "warning",
  benchmark: "error",
};

const MILESTONE_LABELS: Record<AgySwarmMilestoneStatus, string | Msg> = {
  pending: msg({ context: "teamwork milestone status" })`Pending`,
  in_progress: msg({ context: "teamwork milestone status" })`In progress`,
  verifying: msg({ context: "teamwork milestone status" })`Verifying`,
  passed: msg({ context: "teamwork milestone status" })`Passed`,
  blocked: msg({ context: "teamwork milestone status" })`Blocked`,
};

const MILESTONE_VARIANT: Record<AgySwarmMilestoneStatus, BadgeVariant> = {
  pending: "secondary",
  in_progress: "info",
  verifying: "warning",
  passed: "success",
  blocked: "error",
};

const GATE_LABELS: Record<AgySwarmGateStatus, string | Msg> = {
  pending: msg({ context: "milestone review gate status" })`pending`,
  running: msg({ context: "milestone review gate status" })`running`,
  passed: msg({ context: "milestone review gate status" })`passed`,
  failed: msg({ context: "milestone review gate status" })`failed`,
};

const GATE_VARIANT: Record<AgySwarmGateStatus, BadgeVariant> = {
  pending: "secondary",
  running: "info",
  passed: "success",
  failed: "error",
};

const GATE_NAMES = [
  { key: "critic", label: msg({ context: "milestone review gate name" })`Critic` },
  { key: "challenger", label: msg({ context: "milestone review gate name" })`Challenger` },
  { key: "auditor", label: msg({ context: "milestone review gate name" })`Auditor` },
] as const;

const ROUND_LABELS: Record<AgySwarmBoostRoundStatus, string | Msg> = {
  running: msg({ context: "boost round status" })`Running`,
  fixed: msg({ context: "boost round status" })`Fixed`,
  clean: msg({ context: "boost round status" })`Clean`,
  blocked: msg({ context: "boost round status" })`Blocked`,
};

const ROUND_VARIANT: Record<AgySwarmBoostRoundStatus, BadgeVariant> = {
  running: "warning",
  fixed: "info",
  clean: "success",
  blocked: "error",
};

const THREAD_STATUS_LABELS: Record<ThreadProgressStatus, string | Msg> = {
  "needs-input": msg({ context: "swarm thread progress status" })`Needs input`,
  moving: msg({ context: "swarm thread progress status" })`Moving`,
  done: msg({ context: "swarm thread progress status" })`Done`,
  queued: msg({ context: "swarm thread progress status" })`Queued`,
};

const THREAD_STATUS_TEXT: Record<ThreadProgressStatus, string> = {
  "needs-input": "text-warning-foreground",
  moving: "text-info-foreground",
  done: "text-success-foreground",
  queued: "text-muted-foreground",
};

const THREAD_STATUS_DOT: Record<ThreadProgressStatus, string> = {
  "needs-input": "bg-warning",
  moving: "bg-info",
  done: "bg-success",
  queued: "border border-muted-foreground/50",
};

const FAN_OUT_STEPS = [0.08, 0.22, 0.36, 0.5, 0.64, 0.78, 0.92] as const;
const FAN_OUT_OPACITY = [0.35, 0.55, 0.75, 0.65, 0.75, 0.88, 0.95] as const;
const FAN_OUT_BRANCHES = [
  { id: "top", endY: 16, controlX: 40, controlY: 16 },
  { id: "middle", endY: 56, controlX: 48, controlY: 56 },
  { id: "bottom", endY: 96, controlX: 40, controlY: 96 },
] as const;

function bezierPoint(t: number, p0: number, p1: number, p2: number): number {
  const inv = 1 - t;
  return inv * inv * p0 + 2 * inv * t * p1 + t * t * p2;
}

function isMemberSleeping(member: AgySwarmMember | undefined): boolean {
  return member !== undefined && (member.state === "waiting" || member.state === "stopped");
}

function resolveMemberProvider(
  providers: ReadonlyArray<ServerProvider>,
  member: AgySwarmMember | undefined,
): ServerProvider | null {
  if (!member?.instanceId) return null;
  return providers.find((entry) => entry.instanceId === member.instanceId) ?? null;
}

function SectionTitle(props: {
  children: ReactNode;
  count?: number | string | undefined;
  meta?: ReactNode;
}) {
  return (
    <div className="flex items-center justify-between gap-2">
      <div className="flex min-w-0 items-center gap-1.5">
        <h3 className="text-xs font-medium text-muted-foreground">{props.children}</h3>
        {props.count !== undefined ? (
          <span className="font-mono text-xs tabular-nums text-muted-foreground/75">
            {props.count}
          </span>
        ) : null}
      </div>
      {props.meta !== undefined && props.meta !== null ? (
        <div className="flex shrink-0 items-center gap-2 font-mono text-2xs tabular-nums text-muted-foreground/80">
          {props.meta}
        </div>
      ) : null}
    </div>
  );
}

function CopyPathButton(props: { path: string; tooltipPath?: boolean | undefined }) {
  const gt = useGT();
  const [copied, setCopied] = useState(false);
  const resetTimerRef = useRef<number | null>(null);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- clears pending clipboard feedback timer on unmount
  useEffect(
    () => () => {
      if (resetTimerRef.current !== null) window.clearTimeout(resetTimerRef.current);
    },
    [],
  );

  const handleCopy = () => {
    void navigator.clipboard
      ?.writeText(props.path)
      .then(() => {
        setCopied(true);
        if (resetTimerRef.current !== null) window.clearTimeout(resetTimerRef.current);
        resetTimerRef.current = window.setTimeout(() => {
          resetTimerRef.current = null;
          setCopied(false);
        }, 1500);
      })
      .catch(() => {});
  };
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <Button
            type="button"
            variant="ghost"
            size="icon-xs"
            aria-label={gt`Copy path`}
            onClick={handleCopy}
          />
        }
      >
        {copied ? <CheckIcon /> : props.tooltipPath ? <FolderIcon /> : <CopyIcon />}
      </TooltipTrigger>
      <TooltipPopup>
        {copied ? (
          gt`Copied`
        ) : props.tooltipPath ? (
          <div className="flex max-w-72 flex-col gap-0.5 text-xs">
            <span className="font-medium text-foreground">{gt`Copy project path`}</span>
            <span className="truncate font-mono text-2xs text-muted-foreground">{props.path}</span>
          </div>
        ) : (
          gt`Copy path`
        )}
      </TooltipPopup>
    </Tooltip>
  );
}

function SwarmStartingHero(props: {
  coordinator: AgySwarmMember | undefined;
  workers: ReadonlyArray<AgySwarmMember>;
  previewBees: ReadonlyArray<BeeColors>;
  done: boolean;
}) {
  return (
    <section
      className="flex flex-col items-center px-2 pt-3 pb-1"
      data-testid="swarm-overview-starting-hero"
    >
      <div className="flex items-center" aria-hidden>
        <SwarmAvatar
          bee={QUEEN_BEE}
          size="tile"
          honeycomb
          bordered
          working={props.coordinator?.state === "working"}
          sleeping={isMemberSleeping(props.coordinator)}
        />
        <svg width="96" height="112" viewBox="0 0 96 112" className="shrink-0">
          {FAN_OUT_BRANCHES.map((branch, branchIndex) => {
            const workerBee = props.previewBees[branchIndex]!;
            return FAN_OUT_STEPS.map((step, stepIndex) => (
              <circle
                key={`${branch.id}-${step}`}
                cx={bezierPoint(step, 6, branch.controlX, 90)}
                cy={bezierPoint(step, 56, branch.controlY, branch.endY)}
                r="1.75"
                opacity={FAN_OUT_OPACITY[stepIndex]}
                className={stepIndex < 3 ? QUEEN_BEE.dot : workerBee.dot}
              />
            ));
          })}
        </svg>
        <div className="flex flex-col gap-1.5">
          {FAN_OUT_BRANCHES.map((branch, index) => {
            const bee = props.previewBees[index]!;
            const worker = props.workers[index];
            return (
              <SwarmAvatar
                key={branch.id}
                bee={bee}
                size="lg"
                bordered
                working={worker?.state === "working"}
                sleeping={isMemberSleeping(worker)}
              />
            );
          })}
        </div>
      </div>

      <h2 className="mt-4 text-center text-base font-semibold tracking-tight text-foreground">
        {props.done ? <T>Swarm finished</T> : <T>Your swarm is starting</T>}
      </h2>

      <div className="mt-4 flex w-full max-w-[280px] flex-col gap-3">
        <div className="flex items-center gap-3">
          <SwarmAvatar bee={QUEEN_BEE} size="md" honeycomb bordered />
          <div className="min-w-0 flex-1">
            <div className="text-xs font-semibold text-foreground">
              <T>One goal</T>
            </div>
            <p className="text-xs leading-4.5 text-muted-foreground">
              <T>The coordinator splits it into tasks.</T>
            </p>
          </div>
        </div>

        <div className="flex items-center gap-3">
          <SwarmAvatar bee={props.previewBees[0]!} size="md" bordered />
          <div className="min-w-0 flex-1">
            <div className="text-xs font-semibold text-foreground">
              <T>Many workers</T>
            </div>
            <p className="text-xs leading-4.5 text-muted-foreground">
              <T>Each takes a task, and they run in parallel.</T>
            </p>
          </div>
        </div>

        <div className="flex items-center gap-3">
          <SwarmAvatar bee={props.previewBees[1]!} size="md" bordered />
          <div className="min-w-0 flex-1">
            <div className="text-xs font-semibold text-foreground">
              <T>One board</T>
            </div>
            <p className="text-xs leading-4.5 text-muted-foreground">
              <T>Updates land here. You step in only when asked.</T>
            </p>
          </div>
        </div>
      </div>

      {props.done ? null : (
        <p className="mt-5 text-center text-xs font-medium text-muted-foreground">
          <span ref={observeVisibleAnimation} className="live-tool-shine inline-block">
            <T>Waiting for the first update</T>
          </span>
        </p>
      )}
    </section>
  );
}

function GoalCard(props: {
  title: string;
  subtitle: string;
  plan: AgySwarmPlan | null;
  done: boolean;
  canPauseOrResume: boolean;
  anyPaused: boolean;
  hasLiveWorkers: boolean;
  pausePending: boolean;
  onTogglePause: () => void;
  unmergedWorktreeCount: number;
  onOpenConsolidate: () => void;
}) {
  const resolve = useMessages();
  const { plan } = props;
  const strategyPreset = plan?.strategy ? getSwarmStrategyPreset(plan.strategy) : null;
  return (
    <section
      className={cn(
        "relative flex flex-col gap-1.5 overflow-hidden rounded-xl border bg-card/65 px-3.5 py-3",
        props.done ? "border-success/30" : "border-border/70",
      )}
      data-testid="swarm-overview-goal"
    >
      <div className="flex items-center justify-between gap-2">
        <div className="flex min-w-0 flex-wrap items-center gap-1.5">
          <span className="text-3xs font-semibold tracking-wider uppercase text-muted-foreground/80">
            <T>Goal</T>
          </span>
          {strategyPreset ? (
            <Badge variant="info" size="sm" data-testid="swarm-overview-strategy-badge">
              {resolve(strategyPreset.label)}
            </Badge>
          ) : null}
          {plan?.mode ? (
            <Badge variant="outline" size="sm">
              {plan.mode}
            </Badge>
          ) : null}
          {plan?.integrityMode ? (
            <Badge variant={INTEGRITY_VARIANT[plan.integrityMode]} size="sm">
              {resolve(INTEGRITY_LABELS[plan.integrityMode])}
            </Badge>
          ) : null}
        </div>
        <div className="flex shrink-0 items-center gap-1">
          {!props.done && props.hasLiveWorkers && props.canPauseOrResume ? (
            <Button
              type="button"
              variant={props.anyPaused ? "default" : "outline"}
              size="micro"
              disabled={props.pausePending}
              data-testid="swarm-overview-pause-resume"
              onClick={props.onTogglePause}
            >
              {props.anyPaused ? <PlayIcon /> : <PauseIcon />}
              {props.anyPaused ? <T>Resume Swarm</T> : <T>Pause Swarm</T>}
            </Button>
          ) : null}
          {props.unmergedWorktreeCount > 0 ? (
            <Button
              type="button"
              variant="outline"
              size="micro"
              data-testid="swarm-overview-consolidate-button"
              onClick={props.onOpenConsolidate}
            >
              <GitBranchIcon />
              <T>
                Consolidate (<Var>{props.unmergedWorktreeCount}</Var>)
              </T>
            </Button>
          ) : null}
          {plan?.projectDir ? <CopyPathButton path={plan.projectDir} tooltipPath /> : null}
        </div>
      </div>

      <h2 className="text-sm font-semibold leading-snug tracking-tight text-foreground">
        {props.title}
      </h2>

      {props.subtitle ? (
        <p className="line-clamp-2 whitespace-pre-wrap wrap-anywhere text-xs leading-5 text-muted-foreground">
          {props.subtitle}
        </p>
      ) : null}
    </section>
  );
}

function RunningTaskRow(props: {
  swarm: AgySwarmSnapshot;
  member: AgySwarmMember;
  provider: ServerProvider | null;
  threadRef: ScopedThreadRef;
  onOpenMember: (member: AgySwarmMember, intent: "primary" | "alternate") => void;
  onSelectOrInspectWorker: (memberName: string) => void;
  onFilterBoardByMember: (memberName: string) => void;
  inspectTarget: "members" | "overview";
}) {
  const gt = useGT();
  const { member, provider } = props;
  const isNeedsInput = member.state === "needs-input";
  const isCurrent = member.threadId === props.threadRef.threadId;
  const taskTitle =
    props.swarm.plan?.tasks[member.name] || memberBriefPreview(member.brief) || member.name;
  const liveActivity = member.activity?.replace(/\s+/gu, " ").trim() || "";
  const fallbackSnippet = liveActivity ? "" : memberSnippet(member, props.swarm.posts);
  const actionLine = liveActivity || fallbackSnippet;
  const bee = memberBee(props.swarm.members, member.name);

  const primaryContent = (
    <>
      <span className="mt-0.5 flex size-4 shrink-0 items-center justify-center">
        {isNeedsInput ? (
          <AlertCircleIcon aria-hidden className="size-3.5 text-warning-foreground" />
        ) : (
          <Spinner size="xs" tone="muted" />
        )}
      </span>
      <span className="flex min-w-0 flex-1 flex-col gap-0.5">
        <span className="truncate text-xs font-medium leading-4.5 text-foreground">
          {taskTitle}
        </span>
        <span
          className={cn(
            "truncate text-2xs leading-4 text-muted-foreground",
            liveActivity && "font-mono",
          )}
        >
          {actionLine ? actionLine : isNeedsInput ? <T>Awaiting your input</T> : <T>Working…</T>}
        </span>
      </span>
    </>
  );

  return (
    <li
      className={cn(
        "group flex items-center gap-2 rounded-lg border px-2.5 py-2 transition-colors",
        isNeedsInput
          ? "border-warning/35 bg-warning/5 hover:border-warning/50 hover:bg-warning/8"
          : "border-border/65 bg-card/55 hover:border-border hover:bg-accent/35",
      )}
      data-running-member={member.name}
    >
      {isCurrent ? (
        <div className="flex min-w-0 flex-1 items-start gap-2">{primaryContent}</div>
      ) : (
        <button
          type="button"
          onClick={(event) =>
            props.onOpenMember(
              member,
              sideThreadOpenIntentOf(event, isMacPlatform(navigator.platform)),
            )
          }
          onAuxClick={(event) => {
            if (event.button === 1) props.onOpenMember(member, "alternate");
          }}
          className="flex min-w-0 flex-1 cursor-pointer items-start gap-2 rounded-sm text-left outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
        >
          {primaryContent}
        </button>
      )}

      <div className="flex shrink-0 items-center gap-1">
        {isNeedsInput ? (
          <Badge variant="warning" size="sm">
            <T>Needs input</T>
          </Badge>
        ) : null}

        <Tooltip>
          <TooltipTrigger
            render={
              <button
                type="button"
                onClick={() => props.onSelectOrInspectWorker(member.name)}
                className="inline-flex h-6 max-w-[9rem] shrink-0 cursor-pointer items-center gap-1.5 rounded-full border border-border/70 bg-background/75 px-1.5 pr-2 text-2xs font-medium text-foreground outline-none transition-colors hover:border-border hover:bg-accent/60 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
              />
            }
          >
            <SwarmAvatar bee={bee} size="xs" working={member.state === "working"} />
            {provider ? (
              <ProviderInstanceIcon
                driverKind={provider.driver}
                displayName={resolveProviderInstanceDisplayName(provider)}
                acpRegistryIconUrl={provider.iconUrl}
                iconClassName="size-3 shrink-0 opacity-75"
              />
            ) : null}
            <span className="truncate">{member.name}</span>
          </TooltipTrigger>
          <TooltipPopup>
            {props.inspectTarget === "members"
              ? gt`Inspect ${{ member: member.name }} in Members`
              : gt`Inspect ${{ member: member.name }}`}
          </TooltipPopup>
        </Tooltip>

        <span className="opacity-0 transition-opacity group-hover:opacity-100 group-focus-within:opacity-100">
          <Tooltip>
            <TooltipTrigger
              render={
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-micro"
                  aria-label={gt`View ${{ member: member.name }} on board`}
                  onClick={() => props.onFilterBoardByMember(member.name)}
                />
              }
            >
              <MessageSquareIcon />
            </TooltipTrigger>
            <TooltipPopup>{gt`View on board`}</TooltipPopup>
          </Tooltip>
        </span>
      </div>
    </li>
  );
}

function SelectedWorkerDetailCard(props: {
  swarm: AgySwarmSnapshot;
  member: AgySwarmMember;
  provider: ServerProvider | null;
  task: string | undefined;
  threadRef: ScopedThreadRef;
  onClear: () => void;
  onOpenMember: (member: AgySwarmMember, intent: "primary" | "alternate") => void;
  onFilterBoardByMember: (memberName: string) => void;
  onNavigateToMember?: ((memberName: string) => void) | undefined;
}) {
  const gt = useGT();
  const stateLabel = useMemberStateLabel();
  const { member, provider } = props;
  const live = member.state !== "killed";
  const canOperate = useEnvironmentScope(
    props.threadRef.environmentId,
    AuthOrchestrationOperateScope,
  );
  const canRetry = useAtomValue(
    agySwarmEnvironment.retry.permissionAtom(props.threadRef.environmentId),
  );
  const interruptTurn = useOrchestrationCommand(threadEnvironment.interruptTurn, {
    label: "stop swarm worker turn",
  });
  const retryMember = useOrchestrationCommand(agySwarmEnvironment.retry, {
    label: "retry swarm worker",
  });
  const [busyAction, setBusyAction] = useState(false);
  const snippet = memberSnippet(member, props.swarm.posts);
  const briefFallback = props.task ? "" : memberBriefPreview(member.brief);
  const primaryText = props.task || briefFallback;
  const showSnippet = snippet.length > 0 && snippet !== primaryText;
  const isCurrent = member.threadId === props.threadRef.threadId;
  const branchLabel = member.branch ?? (member.workspace === "worktree" ? gt`worktree` : null);
  const owns = member.owns ?? [];
  const metrics = member.metrics;
  const hasMetrics = metrics !== undefined && (metrics.turns > 0 || metrics.totalTokens > 0);
  const contextPct = memberContextPercent(member);
  const cachePct = memberCacheHitPercent(metrics);
  const hasMeta = Boolean(
    member.model ||
    branchLabel ||
    owns.length > 0 ||
    hasMetrics ||
    contextPct !== null ||
    cachePct !== null,
  );
  const memberThreadRef = scopeThreadRef(props.threadRef.environmentId, member.threadId);

  const handleStopTurn = async () => {
    if (busyAction || !canOperate) return;
    setBusyAction(true);
    await interruptTurn({
      environmentId: props.threadRef.environmentId,
      input: { threadId: member.threadId },
    });
    setBusyAction(false);
  };

  const handleRetry = async () => {
    if (busyAction || !canRetry) return;
    setBusyAction(true);
    await retryMember({
      environmentId: props.threadRef.environmentId,
      input: { threadId: props.threadRef.threadId, name: member.name },
    });
    setBusyAction(false);
  };

  return (
    <div
      className="flex flex-col gap-2.5 rounded-xl border border-border/70 bg-card/70 p-3"
      data-testid="swarm-overview-worker-detail"
    >
      <div className="flex items-start gap-2.5">
        <SwarmAvatar
          bee={memberBee(props.swarm.members, member.name)}
          size="md"
          bordered
          working={member.state === "working"}
          sleeping={isMemberSleeping(member)}
          className={member.state === "killed" ? "opacity-55" : undefined}
        />
        <div className="flex min-w-0 flex-1 flex-col gap-0.5">
          <div className="flex min-w-0 flex-wrap items-center gap-1.5">
            <span className="truncate text-sm font-semibold text-foreground">{member.name}</span>
            {member.canManage && member.role !== "coordinator" ? (
              <Badge variant="info" size="sm">
                <T>Manager</T>
              </Badge>
            ) : null}
            {member.readOnly ? (
              <Badge variant="secondary" size="sm">
                <T>Read-only</T>
              </Badge>
            ) : null}
            {live && member.lastFailureClass === "usage_limit" ? (
              <Badge variant="warning" size="sm">
                <TriangleAlertIcon />
                <T>Quota</T>
              </Badge>
            ) : null}
            <span
              className={cn(
                "inline-flex shrink-0 items-center gap-1 text-xs",
                MEMBER_STATE_TEXT[member.state],
              )}
            >
              <SwarmStateDot state={member.state} />
              {stateLabel(member.state)}
            </span>
          </div>
          {hasMeta ? (
            <div className="flex flex-wrap items-center gap-x-2.5 gap-y-0.5 text-xs text-muted-foreground">
              {member.model ? (
                <span className="inline-flex max-w-[14rem] items-center gap-1 truncate font-mono">
                  {provider ? (
                    <ProviderInstanceIcon
                      driverKind={provider.driver}
                      displayName={resolveProviderInstanceDisplayName(provider)}
                      acpRegistryIconUrl={provider.iconUrl}
                      iconClassName="size-3 shrink-0 opacity-75"
                    />
                  ) : null}
                  <span className="truncate">{member.model}</span>
                </span>
              ) : null}
              {branchLabel ? (
                <span className="inline-flex max-w-[11rem] items-center gap-1 truncate font-mono">
                  <GitBranchIcon aria-hidden className="size-3 shrink-0" />
                  <span className="truncate">{branchLabel}</span>
                </span>
              ) : null}
              {owns.length > 0 ? (
                <span className="inline-flex max-w-[11rem] items-center gap-1 truncate font-mono">
                  <FolderIcon aria-hidden className="size-3 shrink-0" />
                  <span className="truncate">
                    {owns.length === 1
                      ? owns[0]
                      : gt`${{ first: owns[0]! }} +${{ rest: owns.length - 1 }}`}
                  </span>
                </span>
              ) : null}
              {hasMetrics ? (
                <span className="shrink-0 font-mono tabular-nums">
                  {metrics.totalTokens > 0
                    ? `${metrics.turns}t · ${formatTokenCount(metrics.totalTokens)}`
                    : `${metrics.turns}t`}
                </span>
              ) : null}
              {contextPct !== null ? (
                <span
                  className={cn(
                    "shrink-0 font-mono tabular-nums",
                    contextPct >= 90
                      ? "text-destructive-foreground"
                      : contextPct >= 75
                        ? "text-warning-foreground"
                        : "text-muted-foreground",
                  )}
                >
                  {gt`${{ percent: contextPct }}% ctx`}
                </span>
              ) : null}
              {cachePct !== null ? (
                <span className="shrink-0 font-mono tabular-nums text-muted-foreground">
                  {gt`${{ percent: cachePct }}% cache`}
                </span>
              ) : null}
            </div>
          ) : null}
          {live ? (
            <div className="pt-1">
              <SwarmMemberModelControls
                threadRef={memberThreadRef}
                memberName={member.name}
                fallbackModel={member.model}
                memberState={member.state}
                lastFailureClass={member.lastFailureClass}
                swarmThreadRef={props.threadRef}
              />
            </div>
          ) : null}
        </div>
        <Button
          type="button"
          variant="ghost"
          size="icon-xs"
          aria-label={gt`Show all workers`}
          onClick={props.onClear}
        >
          <XIcon />
        </Button>
      </div>

      {primaryText ? (
        <p className="whitespace-pre-wrap wrap-anywhere text-xs leading-5 text-foreground/90">
          {primaryText}
        </p>
      ) : null}

      {showSnippet ? (
        <p className="line-clamp-3 whitespace-pre-wrap wrap-anywhere text-xs leading-5 text-muted-foreground">
          {snippet}
        </p>
      ) : !primaryText ? (
        <p className="text-xs text-muted-foreground">
          <T>No updates posted yet.</T>
        </p>
      ) : null}

      <div className="flex flex-wrap items-center gap-1.5 pt-0.5">
        {isCurrent ? (
          <span className="text-xs text-muted-foreground">
            <T>This thread</T>
          </span>
        ) : (
          <Button
            type="button"
            variant="outline"
            size="xs"
            onClick={(event) =>
              props.onOpenMember(
                member,
                sideThreadOpenIntentOf(event, isMacPlatform(navigator.platform)),
              )
            }
            onAuxClick={(event) => {
              if (event.button === 1) props.onOpenMember(member, "alternate");
            }}
          >
            <ArrowUpRightIcon />
            <T>Open thread</T>
          </Button>
        )}
        <Button
          type="button"
          variant="ghost"
          size="xs"
          onClick={() => props.onFilterBoardByMember(member.name)}
        >
          <MessageSquareIcon />
          <T>View on board</T>
        </Button>
        {live && member.state === "working" && canOperate ? (
          <Button
            type="button"
            variant="ghost"
            size="xs"
            disabled={busyAction}
            onClick={() => void handleStopTurn()}
          >
            <OctagonXIcon />
            <T>Stop turn</T>
          </Button>
        ) : null}
        {live && (member.state === "stopped" || member.state === "waiting") && canRetry ? (
          <Button
            type="button"
            variant="ghost"
            size="xs"
            disabled={busyAction}
            onClick={() => void handleRetry()}
          >
            {member.state === "stopped" ? <RotateCwIcon /> : <PlayIcon />}
            {member.state === "stopped" ? <T>Retry</T> : <T>Wake</T>}
          </Button>
        ) : null}
        {props.onNavigateToMember ? (
          <Button
            type="button"
            variant="ghost"
            size="xs"
            onClick={() => props.onNavigateToMember?.(member.name)}
          >
            <UsersIcon />
            <T>Inspect</T>
          </Button>
        ) : null}
      </div>
    </div>
  );
}

function SwarmTeamSection(props: {
  swarm: AgySwarmSnapshot;
  providers: ReadonlyArray<ServerProvider>;
  coordinator: AgySwarmMember | undefined;
  workers: ReadonlyArray<AgySwarmMember>;
  selectedWorker: AgySwarmMember | null;
  expanded: boolean;
  onSelectWorker: (name: string | null) => void;
  onToggleExpanded: (next: boolean) => void;
  threadRef: ScopedThreadRef;
  onOpenMember: (member: AgySwarmMember, intent: "primary" | "alternate") => void;
  onFilterBoardByMember: (memberName: string) => void;
  onNavigateToMember?: ((memberName: string) => void) | undefined;
}) {
  const gt = useGT();
  const stateLabel = useMemberStateLabel();
  const { coordinator, workers, selectedWorker } = props;

  const hasOverflow = workers.length > OVERVIEW_VISIBLE_WORKERS;
  const visibleWorkers =
    props.expanded || !hasOverflow ? workers : workers.slice(0, OVERVIEW_VISIBLE_WORKERS);
  const hiddenCount = workers.length - visibleWorkers.length;

  const coordinatorWorking = coordinator?.state === "working";
  const coordinatorSleeping = isMemberSleeping(coordinator);
  const coordinatorSnippet = coordinator
    ? memberSnippet(coordinator, props.swarm.posts) ||
      (coordinatorWorking ? gt`Planning and delegating tasks` : gt`Waiting for worker updates`)
    : "";
  const isCurrentCoordinator = coordinator?.threadId === props.threadRef.threadId;

  const coordinatorContent = coordinator ? (
    <>
      <SwarmAvatar
        bee={QUEEN_BEE}
        size="md"
        honeycomb
        bordered
        working={coordinatorWorking}
        sleeping={coordinatorSleeping}
      />
      <div className="flex min-w-0 flex-1 flex-col gap-0.5">
        <div className="flex min-w-0 items-center gap-1.5">
          <span className="truncate text-xs font-semibold text-foreground">
            <T>Coordinator</T>
          </span>
          {coordinator.state === "working" || coordinator.state === "needs-input" ? (
            <span
              className={cn(
                "inline-flex shrink-0 items-center gap-1 text-2xs",
                MEMBER_STATE_TEXT[coordinator.state],
              )}
            >
              <SwarmStateDot state={coordinator.state} />
              {stateLabel(coordinator.state)}
            </span>
          ) : null}
          {isCurrentCoordinator ? (
            <span className="ms-auto shrink-0 text-2xs text-muted-foreground">
              <T>This thread</T>
            </span>
          ) : null}
        </div>
        <p className="truncate text-xs leading-4 text-muted-foreground">{coordinatorSnippet}</p>
      </div>
    </>
  ) : null;

  return (
    <section className="flex flex-col gap-2" data-testid="swarm-overview-team">
      {coordinator ? (
        isCurrentCoordinator ? (
          <div
            aria-current="true"
            data-testid="swarm-overview-coordinator"
            className="flex items-center gap-2.5 rounded-lg border border-border/60 bg-card/50 px-2.5 py-2"
          >
            {coordinatorContent}
          </div>
        ) : (
          <button
            type="button"
            data-testid="swarm-overview-coordinator"
            className="flex w-full cursor-pointer items-center gap-2.5 rounded-lg border border-border/60 bg-card/50 px-2.5 py-2 text-left outline-none transition-colors hover:bg-accent/40 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
            onClick={(event) =>
              props.onOpenMember(
                coordinator,
                sideThreadOpenIntentOf(event, isMacPlatform(navigator.platform)),
              )
            }
            onAuxClick={(event) => {
              if (event.button === 1) props.onOpenMember(coordinator, "alternate");
            }}
          >
            {coordinatorContent}
          </button>
        )
      ) : null}

      {workers.length > 0 ? (
        <div
          role="group"
          aria-label={gt`Team filter`}
          data-testid="swarm-overview-team-strip"
          className="flex flex-wrap items-center gap-1.5"
        >
          <button
            type="button"
            data-team-tile="all"
            aria-pressed={selectedWorker === null}
            onClick={() => props.onSelectWorker(null)}
            className={cn(
              "inline-flex h-7 shrink-0 cursor-pointer items-center gap-1.5 rounded-full border px-2.5 text-xs outline-none transition-colors focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
              selectedWorker === null
                ? "border-foreground/75 bg-accent/65 font-medium text-foreground"
                : "border-border/65 bg-card/45 text-muted-foreground hover:border-border hover:text-foreground",
            )}
          >
            <T>All</T>
            <span className="font-mono text-2xs tabular-nums text-muted-foreground">
              {workers.length}
            </span>
          </button>

          {visibleWorkers.map((worker) => {
            const selected = selectedWorker?.name === worker.name;
            const snippet = memberSnippet(worker, props.swarm.posts);
            return (
              <Tooltip key={worker.name}>
                <TooltipTrigger
                  render={
                    <button
                      type="button"
                      data-team-tile={worker.name}
                      aria-pressed={selected}
                      onClick={() => props.onSelectWorker(selected ? null : worker.name)}
                      className={cn(
                        "inline-flex h-7 max-w-[10.5rem] shrink-0 cursor-pointer items-center gap-1.5 rounded-full border px-1.5 pr-2.5 text-xs outline-none transition-colors focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
                        selected
                          ? "border-foreground/75 bg-accent/65 font-medium text-foreground"
                          : "border-border/65 bg-card/45 text-muted-foreground hover:border-border hover:text-foreground",
                        worker.state === "killed" && !selected && "opacity-65",
                      )}
                    />
                  }
                >
                  <SwarmAvatar
                    bee={memberBee(props.swarm.members, worker.name)}
                    size="xs"
                    working={worker.state === "working"}
                    sleeping={isMemberSleeping(worker)}
                  />
                  <span className="truncate">{worker.name}</span>
                  <SwarmStateDot state={worker.state} />
                </TooltipTrigger>
                <TooltipPopup>
                  <div className="flex max-w-60 flex-col gap-0.5 text-xs">
                    <div className="flex items-center gap-1.5 font-medium">
                      <span>{worker.name}</span>
                      <span className="text-muted-foreground">· {stateLabel(worker.state)}</span>
                    </div>
                    {worker.model ? (
                      <span className="truncate font-mono text-2xs text-muted-foreground">
                        {worker.model}
                      </span>
                    ) : null}
                    {snippet ? (
                      <span className="line-clamp-2 text-muted-foreground">{snippet}</span>
                    ) : null}
                  </div>
                </TooltipPopup>
              </Tooltip>
            );
          })}

          {!props.expanded && hiddenCount > 0 ? (
            <button
              type="button"
              data-team-tile="more"
              aria-label={gt`${plural({ count: hiddenCount }, { one: part`Show ${{ count: hiddenCount }} more worker`, other: part`Show ${{ count: hiddenCount }} more workers` })}`}
              onClick={() => props.onToggleExpanded(true)}
              className="inline-flex h-7 shrink-0 cursor-pointer items-center gap-1 rounded-full border border-border/65 bg-card/45 px-2.5 font-mono text-xs tabular-nums text-muted-foreground outline-none transition-colors hover:border-border hover:text-foreground focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
            >
              +{hiddenCount}
            </button>
          ) : null}

          {props.expanded && hasOverflow ? (
            <button
              type="button"
              data-team-tile="less"
              aria-label={gt`Show fewer workers`}
              onClick={() => props.onToggleExpanded(false)}
              className="inline-flex h-7 shrink-0 cursor-pointer items-center gap-1 rounded-full border border-border/65 bg-card/45 px-2.5 text-xs text-muted-foreground outline-none transition-colors hover:border-border hover:text-foreground focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
            >
              <ChevronUpIcon aria-hidden className="size-3.5" />
              <T>Less</T>
            </button>
          ) : null}
        </div>
      ) : null}

      {selectedWorker ? (
        <SelectedWorkerDetailCard
          swarm={props.swarm}
          member={selectedWorker}
          provider={resolveMemberProvider(props.providers, selectedWorker)}
          task={props.swarm.plan?.tasks[selectedWorker.name]}
          threadRef={props.threadRef}
          onClear={() => props.onSelectWorker(null)}
          onOpenMember={props.onOpenMember}
          onFilterBoardByMember={props.onFilterBoardByMember}
          onNavigateToMember={props.onNavigateToMember}
        />
      ) : null}
    </section>
  );
}

function WorkerTaskRow(props: {
  swarm: AgySwarmSnapshot;
  worker: string;
  task: string | undefined;
  threadRef: ScopedThreadRef;
  onOpenMember: (member: AgySwarmMember, intent: "primary" | "alternate") => void;
  onFilterBoardByMember: (memberName: string) => void;
}) {
  const gt = useGT();
  const member = props.swarm.members.find((entry) => entry.name === props.worker);
  const status = memberTaskStatus(member, props.swarm.posts);
  const canOpen = member !== undefined && member.threadId !== props.threadRef.threadId;
  const activity =
    member && (member.state === "working" || member.state === "needs-input")
      ? member.activity?.replace(/\s+/gu, " ").trim() || ""
      : "";
  const label = props.task || memberBriefPreview(member?.brief) || props.worker;

  const statusGlyph =
    status === "done" ? (
      <CheckIcon aria-hidden className="size-3.5 text-success-foreground" />
    ) : status === "running" ? (
      <Spinner size="xs" tone="muted" />
    ) : status === "needs-input" ? (
      <AlertCircleIcon aria-hidden className="size-3.5 text-warning-foreground" />
    ) : (
      <span aria-hidden className="size-1.5 rounded-full border border-muted-foreground/60" />
    );

  const mainContent = (
    <>
      <span className="mt-0.5 flex size-4 shrink-0 items-center justify-center">{statusGlyph}</span>
      <span className="flex min-w-0 flex-1 flex-col gap-0.5">
        <span
          className={cn(
            "whitespace-pre-wrap wrap-anywhere text-xs leading-4.5",
            status === "done" ? "text-muted-foreground" : "text-foreground",
          )}
        >
          {label}
        </span>
        {activity ? (
          <span className="truncate font-mono text-2xs text-muted-foreground">{activity}</span>
        ) : null}
      </span>
      <span className="inline-flex shrink-0 items-center gap-1.5 pt-0.5 text-2xs text-muted-foreground">
        <SwarmAvatar
          bee={memberBee(props.swarm.members, props.worker)}
          size="xs"
          working={member?.state === "working"}
          sleeping={isMemberSleeping(member)}
        />
        <span className="max-w-[7rem] truncate font-medium text-foreground/85">{props.worker}</span>
      </span>
    </>
  );

  return (
    <li className="group flex items-start gap-1.5">
      {canOpen ? (
        <button
          type="button"
          onClick={(event) =>
            props.onOpenMember(
              member,
              sideThreadOpenIntentOf(event, isMacPlatform(navigator.platform)),
            )
          }
          onAuxClick={(event) => {
            if (event.button === 1) props.onOpenMember(member, "alternate");
          }}
          className="-mx-1.5 flex min-w-0 flex-1 cursor-pointer items-start gap-2 rounded-md px-1.5 py-1 text-left outline-none transition-colors hover:bg-accent/45 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
        >
          {mainContent}
        </button>
      ) : (
        <div className="flex min-w-0 flex-1 items-start gap-2 py-1">{mainContent}</div>
      )}
      <span className="pt-0.5 opacity-0 transition-opacity group-hover:opacity-100 group-focus-within:opacity-100">
        <Tooltip>
          <TooltipTrigger
            render={
              <Button
                type="button"
                variant="ghost"
                size="icon-micro"
                aria-label={gt`View ${{ member: props.worker }} on board`}
                onClick={() => props.onFilterBoardByMember(props.worker)}
              />
            }
          >
            <MessageSquareIcon />
          </TooltipTrigger>
          <TooltipPopup>{gt`View on board`}</TooltipPopup>
        </Tooltip>
      </span>
    </li>
  );
}

function MilestoneGatePipeline(props: {
  gates: NonNullable<AgySwarmPlan["milestones"]>[number]["gates"];
}) {
  const resolve = useMessages();
  const gt = useGT();
  const gates = props.gates;
  if (!gates) return null;

  return (
    <div className="flex flex-wrap items-center gap-1 pt-0.5">
      {GATE_NAMES.map((gate, index) => {
        const status: AgySwarmGateStatus = gates[gate.key] ?? "pending";
        const gateLabel = resolve(gate.label);
        const statusText = resolve(GATE_LABELS[status]);
        return (
          <div key={gate.key} className="flex items-center gap-1">
            {index > 0 ? <span aria-hidden className="h-px w-2.5 bg-border/80" /> : null}
            <Tooltip>
              <TooltipTrigger
                render={
                  <span
                    tabIndex={0}
                    className={cn(
                      "inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-2xs font-medium outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
                      status === "passed"
                        ? "border-success/30 bg-success/10 text-success-foreground"
                        : status === "running"
                          ? "border-info/35 bg-info/10 text-info-foreground"
                          : status === "failed"
                            ? "border-destructive/35 bg-destructive/10 text-destructive-foreground"
                            : "border-border/60 bg-muted/40 text-muted-foreground",
                    )}
                  />
                }
              >
                {status === "passed" ? (
                  <CheckIcon aria-hidden className="size-3" />
                ) : status === "running" ? (
                  <Spinner size="xs" />
                ) : status === "failed" ? (
                  <XIcon aria-hidden className="size-3" />
                ) : (
                  <span
                    aria-hidden
                    className="size-1.5 rounded-full border border-muted-foreground/60"
                  />
                )}
                <span>{gateLabel}</span>
              </TooltipTrigger>
              <TooltipPopup>{gt`${{ gate: gateLabel }}: ${{ status: statusText }}`}</TooltipPopup>
            </Tooltip>
          </div>
        );
      })}
    </div>
  );
}

export function SwarmOverview(props: {
  swarm: AgySwarmSnapshot;
  threadRef: ScopedThreadRef;
  onOpenMember: (member: AgySwarmMember, intent: "primary" | "alternate") => void;
  onFilterBoardByMember: (memberName: string) => void;
  onNavigateToMember?: ((memberName: string) => void) | undefined;
  onNavigateToBoardSeq?: ((seq: number) => void) | undefined;
  onNavigateToBoardChannel?: ((channel: string) => void) | undefined;
  onNavigateToGraph?: ((memberName?: string) => void) | undefined;
}) {
  const gt = useGT();
  const resolve = useMessages();
  const providersByEnv = useEnvironmentProviders();
  const providers = providersByEnv.get(props.threadRef.environmentId) ?? [];
  const { swarm } = props;
  const plan = swarm.plan;

  const [selection, setSelection] = useState<{ swarmId: string; name: string | null }>({
    swarmId: swarm.id,
    name: null,
  });
  const [expandedState, setExpandedState] = useState<{ swarmId: string; expanded: boolean }>({
    swarmId: swarm.id,
    expanded: false,
  });
  const [threadToggleState, setThreadToggleState] = useState<{
    swarmId: string;
    overrides: Readonly<Record<string, boolean>>;
  }>({
    swarmId: swarm.id,
    overrides: {},
  });
  const [pausePending, setPausePending] = useState(false);
  const [consolidateOpen, setConsolidateOpen] = useState(false);
  const [learningsConsolidationOpen, setLearningsConsolidationOpen] = useState(false);

  const canPauseSwarm = useAtomValue(
    agySwarmEnvironment.pause.permissionAtom(props.threadRef.environmentId),
  );
  const canResumeSwarm = useAtomValue(
    agySwarmEnvironment.resume.permissionAtom(props.threadRef.environmentId),
  );
  const pauseSwarm = useOrchestrationCommand(agySwarmEnvironment.pause, {
    label: "pause swarm",
  });
  const resumeSwarm = useOrchestrationCommand(agySwarmEnvironment.resume, {
    label: "resume swarm",
  });

  const coordinator = swarm.members.find((member) => member.role === "coordinator");
  const workers = overviewWorkers(swarm.members);
  const previewBees = previewWorkerBees(swarm.members, 3);
  const selectedName = selection.swarmId === swarm.id ? selection.name : null;
  const selectedWorker =
    selectedName === null ? null : (workers.find((worker) => worker.name === selectedName) ?? null);
  const expanded = expandedState.swarmId === swarm.id ? expandedState.expanded : false;
  const threadOverrides = threadToggleState.swarmId === swarm.id ? threadToggleState.overrides : {};

  const setSelectedWorker = (name: string | null) => setSelection({ swarmId: swarm.id, name });
  const setExpanded = (next: boolean) => setExpandedState({ swarmId: swarm.id, expanded: next });
  const toggleThread = (threadId: string, currentlyOpen: boolean) => {
    setThreadToggleState({
      swarmId: swarm.id,
      overrides: { ...threadOverrides, [threadId]: !currentlyOpen },
    });
  };

  const activeRunning = runningMembers(swarm.members);
  const visibleRunning = selectedWorker
    ? activeRunning.filter((entry) => entry.name === selectedWorker.name)
    : activeRunning;
  const summary = swarmTaskSummary(swarm);

  const planned = new Set(plan?.threads.flatMap((thread) => thread.tasks) ?? []);
  const allUnthreaded = plan
    ? Object.entries(plan.tasks).filter(([worker]) => !planned.has(worker))
    : [];
  const milestones = plan?.milestones ?? [];
  const allRounds = plan?.rounds ?? [];
  const artifacts = plan?.artifacts ?? [];
  const progress = milestoneProgress(plan);

  const visibleRounds = selectedWorker
    ? allRounds.filter((entry) => entry.worker === selectedWorker.name)
    : allRounds;
  const visibleThreads = plan
    ? selectedWorker
      ? plan.threads.filter((thread) => thread.tasks.includes(selectedWorker.name))
      : plan.threads
    : [];
  const visibleUnthreaded = selectedWorker
    ? allUnthreaded.filter(([worker]) => worker === selectedWorker.name)
    : allUnthreaded;
  const hasFilterablePlanItems =
    allRounds.length > 0 || (plan?.threads.length ?? 0) > 0 || allUnthreaded.length > 0;

  const showStartingHero = plan === null && workers.length === 0;
  const coordinatorFallbackSubtitle = coordinator ? memberSnippet(coordinator, swarm.posts) : "";
  const dagProgress = computeSwarmProgress(swarm);
  const isDagBacked = dagProgress.source === "dag" && dagProgress.totalNodes > 0;
  const donePct = isDagBacked
    ? dagProgress.percent
    : summary.total > 0
      ? Math.round((summary.done / summary.total) * 100)
      : dagProgress.percent;
  const runningNeedsInputCount = visibleRunning.filter(
    (entry) => entry.state === "needs-input",
  ).length;
  const liveWorkers = workers.filter((worker) => worker.state !== "killed");
  const anyPaused = liveWorkers.some((worker) => worker.paused === true);
  const unmergedWorktrees = liveWorkers.filter(
    (worker) =>
      worker.workspace === "worktree" &&
      Boolean(worker.branch) &&
      ((worker.worktreeUnmergedCommits ?? 0) > 0 || worker.worktreeDirty === true),
  );
  const timelineEvents = plan?.timeline ?? [];
  const hasParticipatingBots =
    Boolean(swarm.originBotId) || swarm.members.some((member) => Boolean(member.botId));
  const consolidationProposalId =
    swarm.pendingConsolidationId ?? swarm.latestConsolidationId ?? undefined;
  const showConsolidateLearningsBanner =
    swarm.doneAt !== null || Boolean(consolidationProposalId) || hasParticipatingBots;

  const handleToggleSwarmPause = async () => {
    if (pausePending) return;
    setPausePending(true);
    const result = anyPaused
      ? await resumeSwarm({
          environmentId: props.threadRef.environmentId,
          input: { threadId: props.threadRef.threadId },
        })
      : await pauseSwarm({
          environmentId: props.threadRef.environmentId,
          input: { threadId: props.threadRef.threadId },
        });
    setPausePending(false);
    if (result._tag === "Failure") {
      if (isAtomCommandInterrupted(result)) return;
      toastManager.add({
        type: "error",
        title: anyPaused ? gt`Could not resume swarm` : gt`Could not pause swarm`,
        description:
          thrownErrorMessage(squashAtomCommandFailure(result), resolve) ?? gt`Try again.`,
      });
      return;
    }
    toastManager.add({
      type: "success",
      title: anyPaused ? gt`Resumed swarm` : gt`Paused swarm`,
      description: result.value.message,
    });
  };

  return (
    <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain">
      <div className="flex flex-col gap-4 px-4 py-3">
        {showStartingHero ? (
          <SwarmStartingHero
            coordinator={coordinator}
            workers={workers}
            previewBees={previewBees}
            done={swarm.doneAt !== null}
          />
        ) : (
          <GoalCard
            title={plan?.goal.title || swarm.title}
            subtitle={plan?.goal.line || coordinatorFallbackSubtitle}
            plan={plan}
            done={swarm.doneAt !== null}
            canPauseOrResume={anyPaused ? canResumeSwarm : canPauseSwarm}
            anyPaused={anyPaused}
            hasLiveWorkers={liveWorkers.length > 0}
            pausePending={pausePending}
            onTogglePause={() => void handleToggleSwarmPause()}
            unmergedWorktreeCount={unmergedWorktrees.length}
            onOpenConsolidate={() => setConsolidateOpen(true)}
          />
        )}

        {plan?.executiveSummary ? (
          <SwarmExecutiveSummaryCard summary={plan.executiveSummary} />
        ) : null}

        {showConsolidateLearningsBanner ? (
          <section
            data-testid="swarm-consolidate-learnings-banner"
            className="flex flex-wrap items-center justify-between gap-2.5 rounded-xl border border-border/75 bg-card/60 px-3.5 py-2.5"
          >
            <div className="flex min-w-0 items-center gap-2.5">
              <BrainIcon aria-hidden className="size-4 shrink-0 text-primary" />
              <div className="flex min-w-0 flex-col">
                <span className="text-xs font-semibold text-foreground">
                  <T>Consolidate swarm learnings</T>
                </span>
                <span className="text-2xs text-muted-foreground">
                  {swarm.pendingConsolidationId ? (
                    <T>A distilled learning proposal is ready for your review.</T>
                  ) : hasParticipatingBots ? (
                    <T>
                      Distill memories and playbooks from this swarm back into participating bots.
                    </T>
                  ) : (
                    <T>Review and distill reusable outcomes from this completed swarm.</T>
                  )}
                </span>
              </div>
            </div>
            <Button
              type="button"
              size="xs"
              variant={swarm.pendingConsolidationId ? "default" : "outline"}
              data-testid="swarm-consolidate-learnings-button"
              onClick={() => setLearningsConsolidationOpen(true)}
            >
              <BrainIcon aria-hidden />
              <T>Consolidate Learnings</T>
            </Button>
          </section>
        ) : null}

        {visibleRunning.length > 0 ? (
          <section className="flex flex-col gap-2" data-testid="swarm-overview-running">
            <SectionTitle
              count={visibleRunning.length}
              meta={
                runningNeedsInputCount > 0 ? (
                  <span className="text-warning-foreground">
                    {gt`${plural({ count: runningNeedsInputCount }, { one: part`${{ count: runningNeedsInputCount }} needs input`, other: part`${{ count: runningNeedsInputCount }} need input` })}`}
                  </span>
                ) : undefined
              }
            >
              <T>Running</T>
            </SectionTitle>
            <ul className="flex flex-col gap-1.5">
              {visibleRunning.map((member) => (
                <RunningTaskRow
                  key={member.name}
                  swarm={swarm}
                  member={member}
                  provider={resolveMemberProvider(providers, member)}
                  threadRef={props.threadRef}
                  onOpenMember={props.onOpenMember}
                  onSelectOrInspectWorker={(name) => {
                    if (props.onNavigateToMember) props.onNavigateToMember(name);
                    else setSelectedWorker(selectedWorker?.name === name ? null : name);
                  }}
                  onFilterBoardByMember={props.onFilterBoardByMember}
                  inspectTarget={props.onNavigateToMember ? "members" : "overview"}
                />
              ))}
            </ul>
          </section>
        ) : null}

        {!showStartingHero && (isDagBacked || summary.total > 0) ? (
          <section className="flex flex-col gap-2" data-testid="swarm-overview-progress">
            <div
              role="progressbar"
              aria-label={gt`Task completion`}
              aria-valuemin={0}
              aria-valuemax={isDagBacked ? 100 : summary.total}
              aria-valuenow={isDagBacked ? dagProgress.percent : summary.done}
              className="flex h-1.5 w-full overflow-hidden rounded-full bg-muted"
            >
              {donePct > 0 ? (
                <div
                  className="h-full bg-success transition-[width]"
                  style={{ width: `${donePct}%` }}
                />
              ) : null}
            </div>
            <div className="flex flex-wrap items-center justify-between gap-x-2 gap-y-1 text-xs text-muted-foreground">
              <div className="flex flex-wrap items-center gap-x-1.5 gap-y-0.5 tabular-nums">
                {isDagBacked ? (
                  <>
                    <span className="font-mono font-semibold text-foreground">
                      {dagProgress.percent}%
                    </span>
                    <span aria-hidden>·</span>
                    <span>
                      {gt`${{ done: dagProgress.doneNodes }} of ${{ total: dagProgress.activeNodes }} DAG tasks done`}
                    </span>
                    {dagProgress.inProgressNodes > 0 ? (
                      <>
                        <span aria-hidden>·</span>
                        <span className="text-info-foreground">
                          {gt`${{ count: dagProgress.inProgressNodes }} active`}
                        </span>
                      </>
                    ) : null}
                    {dagProgress.reviewNodes > 0 ? (
                      <>
                        <span aria-hidden>·</span>
                        <span className="text-info-foreground">
                          {gt`${{ count: dagProgress.reviewNodes }} review`}
                        </span>
                      </>
                    ) : null}
                    {dagProgress.blockedNodes > 0 ? (
                      <>
                        <span aria-hidden>·</span>
                        <span className="text-warning-foreground">
                          {gt`${{ count: dagProgress.blockedNodes }} blocked`}
                        </span>
                      </>
                    ) : null}
                    {dagProgress.failedNodes > 0 ? (
                      <>
                        <span aria-hidden>·</span>
                        <span className="text-destructive-foreground">
                          {gt`${{ count: dagProgress.failedNodes }} failed`}
                        </span>
                      </>
                    ) : null}
                  </>
                ) : (
                  <>
                    <span>
                      {gt`${{ done: summary.done }} of ${{ total: summary.total }} tasks done`}
                    </span>
                    {summary.running > 0 ? (
                      <>
                        <span aria-hidden>·</span>
                        <span className="text-info-foreground">
                          {gt`${{ count: summary.running }} running`}
                        </span>
                      </>
                    ) : null}
                    {summary.needsInput > 0 ? (
                      <>
                        <span aria-hidden>·</span>
                        <span className="text-warning-foreground">
                          {gt`${plural({ count: summary.needsInput }, { one: part`${{ count: summary.needsInput }} needs input`, other: part`${{ count: summary.needsInput }} need input` })}`}
                        </span>
                      </>
                    ) : null}
                    {summary.totalThreads > 0 ? (
                      <>
                        <span aria-hidden>·</span>
                        <span>
                          {summary.openThreads > 0
                            ? gt`${plural({ count: summary.openThreads }, { one: part`${{ count: summary.openThreads }} workstream open`, other: part`${{ count: summary.openThreads }} workstreams open` })}`
                            : gt`All workstreams done`}
                        </span>
                      </>
                    ) : null}
                  </>
                )}
              </div>
              {props.onNavigateToGraph && (swarm.members.length > 1 || isDagBacked) ? (
                <Tooltip>
                  <TooltipTrigger
                    render={
                      <Button
                        type="button"
                        variant="ghost"
                        size="micro"
                        onClick={() => props.onNavigateToGraph?.(selectedWorker?.name)}
                      />
                    }
                  >
                    <NetworkIcon />
                    {isDagBacked ? <T>DAG & Graph</T> : <T>Graph</T>}
                  </TooltipTrigger>
                  <TooltipPopup>
                    {isDagBacked ? gt`Open Task DAG and mention graph` : gt`Open mention graph`}
                  </TooltipPopup>
                </Tooltip>
              ) : null}
            </div>
          </section>
        ) : null}

        {!showStartingHero ? (
          <SwarmBudgetSection swarm={swarm} threadRef={props.threadRef} />
        ) : null}

        <SwarmTeamSection
          swarm={swarm}
          providers={providers}
          coordinator={coordinator}
          workers={workers}
          selectedWorker={selectedWorker}
          expanded={expanded}
          onSelectWorker={setSelectedWorker}
          onToggleExpanded={setExpanded}
          threadRef={props.threadRef}
          onOpenMember={props.onOpenMember}
          onFilterBoardByMember={props.onFilterBoardByMember}
          onNavigateToMember={props.onNavigateToMember}
        />

        {plan !== null ? (
          <>
            {selectedWorker && hasFilterablePlanItems ? (
              <div className="flex items-center justify-between gap-2 rounded-lg border border-border/60 bg-muted/30 px-3 py-1.5 text-xs text-muted-foreground">
                <span className="truncate">
                  <T>
                    Showing work for <Var>{selectedWorker.name}</Var>
                  </T>
                </span>
                <Button
                  type="button"
                  variant="ghost"
                  size="xs"
                  onClick={() => setSelectedWorker(null)}
                >
                  <T>Show all</T>
                </Button>
              </div>
            ) : null}

            {visibleThreads.length > 0 ? (
              <section className="flex flex-col gap-2" data-testid="swarm-overview-threads">
                <SectionTitle
                  meta={
                    summary.openThreads > 0 && summary.doneThreads > 0
                      ? gt`${{ open: summary.openThreads }} open · ${{ done: summary.doneThreads }} done`
                      : summary.openThreads > 0
                        ? gt`${{ count: summary.openThreads }} open`
                        : gt`${{ count: summary.doneThreads }} done`
                  }
                >
                  <T>Workstreams</T>
                </SectionTitle>
                <div className="flex flex-col gap-2">
                  {visibleThreads.map((thread) => {
                    const prog = threadProgress(thread, swarm.members, swarm.posts);
                    const tasks = selectedWorker
                      ? thread.tasks.filter((worker) => worker === selectedWorker.name)
                      : thread.tasks;
                    const defaultOpen = selectedWorker !== null || visibleThreads.length <= 2;
                    const isOpen = threadOverrides[thread.id] ?? defaultOpen;
                    const threadDonePct =
                      prog.total > 0 ? Math.round((prog.done / prog.total) * 100) : 0;
                    const activeMember = prog.activeMember;
                    const canOpenActive =
                      activeMember !== null && activeMember.threadId !== props.threadRef.threadId;

                    return (
                      <div
                        key={thread.id}
                        data-thread-card={thread.id}
                        className="overflow-hidden rounded-xl border border-border/65 bg-card/50"
                      >
                        <button
                          type="button"
                          aria-expanded={isOpen}
                          onClick={() => toggleThread(thread.id, isOpen)}
                          className="flex w-full cursor-pointer flex-col gap-1 px-3 py-2.5 text-left outline-none transition-colors hover:bg-accent/30 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
                        >
                          <div className="flex w-full items-center gap-2">
                            <span
                              aria-hidden
                              className={cn(
                                "size-2 shrink-0 rounded-full",
                                THREAD_STATUS_DOT[prog.status],
                              )}
                            />
                            <span className="min-w-0 truncate text-xs font-semibold text-foreground">
                              {thread.title}
                            </span>
                            <span
                              className={cn(
                                "shrink-0 text-2xs font-medium",
                                THREAD_STATUS_TEXT[prog.status],
                              )}
                            >
                              {resolve(THREAD_STATUS_LABELS[prog.status])}
                            </span>
                            <span className="ms-auto flex shrink-0 items-center gap-2">
                              {prog.total > 0 ? (
                                <>
                                  <span
                                    aria-hidden
                                    className="flex h-1 w-9 overflow-hidden rounded-full bg-muted"
                                  >
                                    {threadDonePct > 0 ? (
                                      <span
                                        className="h-full bg-success"
                                        style={{ width: `${threadDonePct}%` }}
                                      />
                                    ) : null}
                                  </span>
                                  <span className="font-mono text-2xs tabular-nums text-muted-foreground">
                                    {prog.done}/{prog.total}
                                  </span>
                                </>
                              ) : null}
                              <ChevronRightIcon
                                aria-hidden
                                className={cn(
                                  "size-3.5 text-muted-foreground transition-transform",
                                  isOpen && "rotate-90",
                                )}
                              />
                            </span>
                          </div>
                          {thread.goal ? (
                            <p className="line-clamp-2 pl-4 whitespace-pre-wrap wrap-anywhere text-xs leading-4.5 text-muted-foreground">
                              {thread.goal}
                            </p>
                          ) : null}
                        </button>

                        {!isOpen && activeMember !== null ? (
                          canOpenActive ? (
                            <button
                              type="button"
                              onClick={(event) =>
                                props.onOpenMember(
                                  activeMember,
                                  sideThreadOpenIntentOf(event, isMacPlatform(navigator.platform)),
                                )
                              }
                              onAuxClick={(event) => {
                                if (event.button === 1)
                                  props.onOpenMember(activeMember, "alternate");
                              }}
                              className="flex w-full cursor-pointer items-center gap-2 border-t border-border/50 bg-muted/20 px-3 py-1.5 text-left text-xs outline-none transition-colors hover:bg-accent/35 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
                            >
                              <span className="shrink-0 text-3xs font-semibold tracking-wider uppercase text-muted-foreground/80">
                                <T>Now</T>
                              </span>
                              <SwarmAvatar
                                bee={memberBee(swarm.members, activeMember.name)}
                                size="xs"
                                working={activeMember.state === "working"}
                              />
                              <span className="shrink-0 font-medium text-foreground">
                                {activeMember.name}
                              </span>
                              {prog.activeCue ? (
                                <span className="min-w-0 flex-1 truncate font-mono text-2xs text-muted-foreground">
                                  {prog.activeCue}
                                </span>
                              ) : null}
                            </button>
                          ) : (
                            <div className="flex items-center gap-2 border-t border-border/50 bg-muted/20 px-3 py-1.5 text-xs">
                              <span className="shrink-0 text-3xs font-semibold tracking-wider uppercase text-muted-foreground/80">
                                <T>Now</T>
                              </span>
                              <SwarmAvatar
                                bee={memberBee(swarm.members, activeMember.name)}
                                size="xs"
                                working={activeMember.state === "working"}
                              />
                              <span className="shrink-0 font-medium text-foreground">
                                {activeMember.name}
                              </span>
                              {prog.activeCue ? (
                                <span className="min-w-0 flex-1 truncate font-mono text-2xs text-muted-foreground">
                                  {prog.activeCue}
                                </span>
                              ) : null}
                            </div>
                          )
                        ) : null}

                        {isOpen && tasks.length > 0 ? (
                          <ul className="flex flex-col gap-1 border-t border-border/50 px-3 py-2">
                            {tasks.map((worker) => (
                              <WorkerTaskRow
                                key={worker}
                                swarm={swarm}
                                worker={worker}
                                task={plan.tasks[worker]}
                                threadRef={props.threadRef}
                                onOpenMember={props.onOpenMember}
                                onFilterBoardByMember={props.onFilterBoardByMember}
                              />
                            ))}
                          </ul>
                        ) : null}
                      </div>
                    );
                  })}
                </div>
              </section>
            ) : null}

            {visibleUnthreaded.length > 0 ? (
              <section className="flex flex-col gap-2">
                <SectionTitle count={visibleUnthreaded.length}>
                  <T>Tasks</T>
                </SectionTitle>
                <ul className="flex flex-col gap-1 rounded-xl border border-border/65 bg-card/50 px-3 py-2">
                  {visibleUnthreaded.map(([worker, task]) => (
                    <WorkerTaskRow
                      key={worker}
                      swarm={swarm}
                      worker={worker}
                      task={task}
                      threadRef={props.threadRef}
                      onOpenMember={props.onOpenMember}
                      onFilterBoardByMember={props.onFilterBoardByMember}
                    />
                  ))}
                </ul>
              </section>
            ) : null}

            {milestones.length > 0 ? (
              <section className="flex flex-col gap-2" data-testid="swarm-overview-milestones">
                <SectionTitle meta={progress ? `${progress.passed}/${progress.total}` : undefined}>
                  <T>Milestones</T>
                </SectionTitle>
                {milestones.map((milestone) => (
                  <div
                    key={milestone.id}
                    className="flex flex-col gap-2 rounded-xl border border-border/65 bg-card/50 px-3 py-2.5"
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0 flex-1 text-xs font-semibold text-foreground">
                        {milestone.title}
                      </div>
                      <Badge variant={MILESTONE_VARIANT[milestone.status]} size="sm">
                        {resolve(MILESTONE_LABELS[milestone.status])}
                      </Badge>
                    </div>
                    {milestone.summary ? (
                      <p className="whitespace-pre-wrap wrap-anywhere text-xs leading-5 text-muted-foreground">
                        {milestone.summary}
                      </p>
                    ) : null}
                    {milestone.gates ? <MilestoneGatePipeline gates={milestone.gates} /> : null}
                  </div>
                ))}
              </section>
            ) : null}

            {visibleRounds.length > 0 ? (
              <section className="flex flex-col gap-2" data-testid="swarm-overview-rounds">
                <SectionTitle count={visibleRounds.length}>
                  <T>Boost rounds</T>
                </SectionTitle>
                <div className="relative flex flex-col gap-2 pl-4">
                  {visibleRounds.length > 1 ? (
                    <span
                      aria-hidden
                      className="pointer-events-none absolute top-3 bottom-3 left-1.5 w-px bg-border/70"
                    />
                  ) : null}
                  {visibleRounds.map((entry) => {
                    const roundMember = entry.worker
                      ? swarm.members.find((m) => m.name === entry.worker)
                      : undefined;
                    return (
                      <div
                        key={entry.round}
                        className="relative flex flex-col gap-1.5 rounded-lg border border-border/65 bg-card/50 px-3 py-2"
                      >
                        <span
                          aria-hidden
                          className={cn(
                            "absolute top-3 -left-3.5 size-2 rounded-full border border-background",
                            entry.status === "clean"
                              ? "bg-success"
                              : entry.status === "fixed"
                                ? "bg-info"
                                : entry.status === "running"
                                  ? "bg-warning"
                                  : "bg-destructive",
                          )}
                        />
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="font-mono text-xs font-semibold tabular-nums text-foreground">
                            R{entry.round}
                          </span>
                          {entry.worker ? (
                            roundMember && roundMember.threadId !== props.threadRef.threadId ? (
                              <button
                                type="button"
                                onClick={(event) =>
                                  props.onOpenMember(
                                    roundMember,
                                    sideThreadOpenIntentOf(
                                      event,
                                      isMacPlatform(navigator.platform),
                                    ),
                                  )
                                }
                                className="inline-flex min-w-0 cursor-pointer items-center gap-1.5 rounded-sm text-xs text-muted-foreground outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
                              >
                                <SwarmAvatar
                                  bee={memberBee(swarm.members, entry.worker)}
                                  size="xs"
                                />
                                <span className="truncate font-medium text-foreground">
                                  {entry.worker}
                                </span>
                              </button>
                            ) : (
                              <span className="inline-flex min-w-0 items-center gap-1.5 text-xs text-muted-foreground">
                                <SwarmAvatar
                                  bee={memberBee(swarm.members, entry.worker)}
                                  size="xs"
                                />
                                <span className="truncate font-medium text-foreground">
                                  {entry.worker}
                                </span>
                              </span>
                            )
                          ) : null}
                          <span className="ms-auto">
                            <Badge variant={ROUND_VARIANT[entry.status]} size="sm">
                              {resolve(ROUND_LABELS[entry.status])}
                            </Badge>
                          </span>
                        </div>
                        {entry.summary ? (
                          <p className="whitespace-pre-wrap wrap-anywhere text-xs leading-5 text-muted-foreground">
                            {entry.summary}
                          </p>
                        ) : null}
                      </div>
                    );
                  })}
                </div>
              </section>
            ) : null}

            {plan.finalAudit ? (
              <section className="flex flex-col gap-2" data-testid="swarm-overview-final-audit">
                <SectionTitle>
                  <T>Final audit</T>
                </SectionTitle>
                <div className="flex flex-col gap-1.5 rounded-xl border border-border/65 bg-card/50 px-3 py-2.5">
                  <div className="flex items-center justify-between gap-2">
                    <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-foreground">
                      {plan.finalAudit.status === "passed" ? (
                        <CheckCircle2Icon
                          aria-hidden
                          className="size-3.5 text-success-foreground"
                        />
                      ) : plan.finalAudit.status === "running" ? (
                        <Spinner size="xs" tone="muted" />
                      ) : plan.finalAudit.status === "failed" ? (
                        <XCircleIcon aria-hidden className="size-3.5 text-destructive-foreground" />
                      ) : (
                        <ClockIcon aria-hidden className="size-3.5 text-muted-foreground" />
                      )}
                      <T>Success Auditor</T>
                    </span>
                    <Badge variant={GATE_VARIANT[plan.finalAudit.status]} size="sm">
                      {resolve(GATE_LABELS[plan.finalAudit.status])}
                    </Badge>
                  </div>
                  {plan.finalAudit.summary ? (
                    <p className="whitespace-pre-wrap wrap-anywhere text-xs leading-5 text-muted-foreground">
                      {plan.finalAudit.summary}
                    </p>
                  ) : null}
                </div>
              </section>
            ) : null}

            {timelineEvents.length > 0 ? (
              <SwarmTimelineSection
                events={timelineEvents}
                onSelectMember={(name) => {
                  if (props.onNavigateToMember) props.onNavigateToMember(name);
                  else setSelectedWorker(name);
                }}
              />
            ) : null}

            {artifacts.length > 0 ? (
              <section className="flex flex-col gap-2" data-testid="swarm-overview-artifacts">
                <SectionTitle count={artifacts.length}>
                  <T>Artifacts</T>
                </SectionTitle>
                <ul className="flex flex-col gap-1.5">
                  {artifacts.map((artifact) => (
                    <li
                      key={`${artifact.label}:${artifact.path}`}
                      className="flex items-center gap-2 rounded-lg border border-border/65 bg-card/50 px-3 py-1.5"
                    >
                      <FileTextIcon
                        aria-hidden
                        className="size-3.5 shrink-0 text-muted-foreground"
                      />
                      <div className="min-w-0 flex-1">
                        <div className="truncate text-xs font-medium text-foreground">
                          {artifact.label}
                        </div>
                        <Tooltip>
                          <TooltipTrigger
                            render={
                              <div className="min-w-0 font-mono text-2xs text-muted-foreground" />
                            }
                          >
                            <MiddleTruncate value={artifact.path} showTitle={false} />
                          </TooltipTrigger>
                          <TooltipPopup>
                            <span className="font-mono text-2xs">{artifact.path}</span>
                          </TooltipPopup>
                        </Tooltip>
                      </div>
                      <CopyPathButton path={artifact.path} />
                    </li>
                  ))}
                </ul>
              </section>
            ) : null}
          </>
        ) : null}
      </div>
      <SwarmConsolidateWorktreesDrawer
        open={consolidateOpen}
        onOpenChange={setConsolidateOpen}
        swarm={swarm}
        threadRef={props.threadRef}
      />
      {learningsConsolidationOpen ? (
        <AgyConsolidationModal
          environmentId={props.threadRef.environmentId}
          threadId={props.threadRef.threadId}
          swarmTitle={swarm.title}
          proposalId={consolidationProposalId}
          open={learningsConsolidationOpen}
          onOpenChange={setLearningsConsolidationOpen}
        />
      ) : null}
    </div>
  );
}
