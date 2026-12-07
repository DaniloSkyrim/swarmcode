import { useAtomValue } from "@effect/atom-react";
import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { sideThreadOpenIntentOf } from "@t3tools/client-runtime/side-thread";
import { resolveProviderInstanceDisplayName } from "@t3tools/client-runtime/state/provider-instance-display";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import { LegendList } from "@legendapp/list/react";
import {
  AGY_SWARM_LAND_STRATEGIES,
  type AgySwarmLandStrategy,
  type AgySwarmMember,
  type AgySwarmSnapshot,
  type AgySwarmWorktreePreviewItem,
  AuthOrchestrationOperateScope,
  type BotId,
  type ScopedThreadRef,
  type ServerProvider,
} from "@t3tools/contracts";
import { useNavigate } from "@tanstack/react-router";
import {
  ChevronDownIcon,
  CompassIcon,
  CopyIcon,
  ExternalLinkIcon,
  FileDiffIcon,
  FileTextIcon,
  FolderIcon,
  GitBranchIcon,
  HashIcon,
  HexagonIcon,
  MessageSquareIcon,
  NetworkIcon,
  OctagonXIcon,
  PauseIcon,
  PlayIcon,
  RotateCwIcon,
  SearchIcon,
  Trash2Icon,
  TriangleAlertIcon,
  XIcon,
} from "lucide-react";
import { msg, T, useGT, useMessages, Var, plural, part, type Msg } from "gt-react";
import { type ReactNode, memo, useEffect, useEffectEvent, useRef, useState } from "react";

import { SwarmConsolidateWorktreesDrawer, SwarmWorktreeDiffDrawer } from "~/agy/swarm";
import { BotBeeAvatar } from "~/components/bots/bee/BotBeeAvatar";
import { useStableCallback } from "~/hooks/useStableCallback";
import { openSideThread } from "~/lib/sideChatPane";
import { cn, isMacPlatform } from "~/lib/utils";
import { agySwarmEnvironment } from "~/state/agySwarm";
import { useEnvironmentProviders } from "~/state/environments";
import { EMPTY_SERVER_PROVIDERS } from "~/state/server";
import { useEnvironmentScope } from "~/state/session";
import { threadEnvironment } from "~/state/threads";
import { useAtomCommand } from "~/state/use-atom-command";
import { useOrchestrationCommand } from "~/state/use-orchestration-command";
import { buildThreadRouteParams } from "~/threadRoutes";
import { getTriggerDisplayModelName } from "../chat/providerIconUtils";
import { ProviderInstanceIcon } from "../chat/ProviderInstanceIcon";
import {
  AlertDialog,
  AlertDialogClose,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogPopup,
  AlertDialogTitle,
} from "../ui/alert-dialog";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Checkbox } from "../ui/checkbox";
import { CollapsibleSectionHeader } from "../ui/collapsible-section-header";
import { Empty, EmptyHeader, EmptyTitle } from "../ui/empty";
import { InputGroup, InputGroupAddon, InputGroupInput } from "../ui/input-group";
import { MiddleTruncate } from "../ui/middle-truncate";
import { Popover, PopoverPopup, PopoverTrigger } from "../ui/popover";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { Spinner } from "../ui/spinner";
import { Textarea } from "../ui/textarea";
import { toastManager } from "../ui/toast";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import { MEMBER_STATE_TEXT, SwarmAvatar, SwarmStateDot, useMemberStateLabel } from "./SwarmAvatar";
import { SwarmMemberModelControls } from "./SwarmMemberModelControls";
import {
  beeFromMap,
  buildMemberBeeMap,
  buildPostBySeqMap,
  formatTokenCount,
  isDirtyWorktreeKillError,
  memberCacheHitPercent,
  memberCue,
  memberSnippet,
  type BeeColors,
  type BeeCue,
} from "./swarmBoard.logic";
import {
  areSwarmMembersEqualForCard,
  groupMembersByPriority,
  memberContextUsage,
  memberUnreadCount,
  type MemberStateFilter,
} from "./swarmTabs.logic";

const STATE_FILTER_LABELS: Record<MemberStateFilter, string | Msg> = {
  all: msg({ context: "swarm members state filter" })`All`,
  "needs-input": msg({ context: "swarm members state filter" })`Needs input`,
  working: msg({ context: "swarm members state filter" })`Working`,
  "standing-by": msg({ context: "swarm members state filter" })`Standing by`,
};

const CONTEXT_TONE_BAR: Record<"normal" | "warning" | "danger", string> = {
  normal: "bg-foreground/55",
  warning: "bg-warning",
  danger: "bg-destructive",
};

const LAND_STRATEGY_LABELS: Record<AgySwarmLandStrategy, string | Msg> = {
  merge: msg("Merge"),
  squash: msg("Squash"),
  "cherry-pick": msg("Cherry-pick"),
};

const VIRTUALIZE_MEMBERS_THRESHOLD = 15;

type VirtualMemberRow =
  | {
      readonly kind: "section";
      readonly key: string;
      readonly label: ReactNode;
      readonly count: number;
      readonly tone?: "warning" | "info" | undefined;
    }
  | {
      readonly kind: "member";
      readonly key: string;
      readonly member: AgySwarmMember;
    };

function MemberRedirectPopover(props: {
  readonly memberName: string;
  readonly swarmThreadRef: ScopedThreadRef;
  readonly disabled?: boolean | undefined;
}) {
  const gt = useGT();
  const resolve = useMessages();
  const [open, setOpen] = useState(false);
  const [instruction, setInstruction] = useState("");
  const [pending, setPending] = useState(false);
  const redirectMember = useOrchestrationCommand(agySwarmEnvironment.redirect, {
    label: "redirect swarm worker",
  });

  const handleSubmit = async () => {
    const trimmed = instruction.trim();
    if (!trimmed || pending) return;
    setPending(true);
    const result = await redirectMember({
      environmentId: props.swarmThreadRef.environmentId,
      input: {
        threadId: props.swarmThreadRef.threadId,
        name: props.memberName,
        instruction: trimmed,
      },
    });
    setPending(false);
    if (result._tag === "Failure") {
      if (isAtomCommandInterrupted(result)) return;
      toastManager.add({
        type: "error",
        title: gt`Could not redirect @${{ member: props.memberName }}`,
        description:
          thrownErrorMessage(squashAtomCommandFailure(result), resolve) ?? gt`Try again.`,
      });
      return;
    }
    toastManager.add({
      type: "success",
      title: gt`Redirected @${{ member: props.memberName }}`,
      description: result.value.message,
    });
    setInstruction("");
    setOpen(false);
  };

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger
        render={
          <Button
            type="button"
            variant="ghost-muted"
            size="micro"
            disabled={props.disabled}
            data-testid={`member-redirect-trigger-${props.memberName}`}
          />
        }
      >
        <CompassIcon />
        <T>Redirect</T>
      </PopoverTrigger>
      <PopoverPopup align="start" sideOffset={6} className="w-[min(20rem,calc(100vw-2rem))]">
        <div
          className="flex flex-col gap-2"
          data-testid={`member-redirect-popover-${props.memberName}`}
        >
          <span className="text-xs font-semibold text-foreground">
            <T>
              Redirect @<Var>{props.memberName}</Var>
            </T>
          </span>
          <Textarea
            rows={3}
            value={instruction}
            disabled={pending}
            placeholder={gt`New direction or priority override…`}
            aria-label={gt`Redirect instruction for ${{ member: props.memberName }}`}
            onChange={(event) => setInstruction(event.currentTarget.value)}
          />
          <div className="flex justify-end gap-1.5">
            <Button
              type="button"
              variant="ghost"
              size="xs"
              disabled={pending}
              onClick={() => setOpen(false)}
            >
              <T>Cancel</T>
            </Button>
            <Button
              type="button"
              variant="default"
              size="xs"
              disabled={pending || instruction.trim().length === 0}
              data-testid={`member-redirect-submit-${props.memberName}`}
              onClick={() => void handleSubmit()}
            >
              {pending ? <T>Sending…</T> : <T>Send redirect</T>}
            </Button>
          </div>
        </div>
      </PopoverPopup>
    </Popover>
  );
}

function MemberDirectLandPopover(props: {
  readonly member: AgySwarmMember;
  readonly swarmThreadRef: ScopedThreadRef;
  readonly canPreview: boolean;
}) {
  const gt = useGT();
  const resolve = useMessages();
  const [open, setOpen] = useState(false);
  const [strategy, setStrategy] = useState<AgySwarmLandStrategy>("merge");
  const [killAfter, setKillAfter] = useState(true);
  const [previewState, setPreviewState] = useState<{
    readonly requestKey: string | null;
    readonly item: AgySwarmWorktreePreviewItem | null;
    readonly error: string | null;
  }>({
    requestKey: null,
    item: null,
    error: null,
  });
  const [landing, setLanding] = useState(false);

  const previewWorktree = useAtomCommand(agySwarmEnvironment.worktreePreview, {
    label: "preview worker branch landing",
    reportFailure: false,
  });
  const landWorktree = useOrchestrationCommand(agySwarmEnvironment.land, {
    label: "land worker branch",
  });

  const previewRequestKey =
    open && props.canPreview
      ? `${props.swarmThreadRef.environmentId}:${props.swarmThreadRef.threadId}:${props.member.name}:${strategy}`
      : null;

  const loadMemberPreview = useEffectEvent((activeKey: string, isCancelled: () => boolean) => {
    void previewWorktree({
      environmentId: props.swarmThreadRef.environmentId,
      input: {
        threadId: props.swarmThreadRef.threadId,
        names: [props.member.name],
        strategy,
      },
    }).then((result) => {
      if (isCancelled()) return;
      if (result._tag === "Failure") {
        if (isAtomCommandInterrupted(result)) return;
        setPreviewState((current) => ({
          requestKey: activeKey,
          item: current.item,
          error:
            thrownErrorMessage(squashAtomCommandFailure(result), resolve) ??
            gt`Preview unavailable`,
        }));
        return;
      }
      setPreviewState({
        requestKey: activeKey,
        item: result.value.items[0] ?? null,
        error: null,
      });
    });
  });

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- loads live git merge preview when land popover opens or strategy changes
  useEffect(() => {
    if (previewRequestKey === null) return;
    let cancelled = false;
    loadMemberPreview(previewRequestKey, () => cancelled);
    return () => {
      cancelled = true;
    };
  }, [previewRequestKey]);

  const previewLoading =
    previewRequestKey !== null && previewState.requestKey !== previewRequestKey;
  const previewItem = previewState.item;
  const previewError = previewState.error;

  const handleLand = async () => {
    if (landing) return;
    setLanding(true);
    const result = await landWorktree({
      environmentId: props.swarmThreadRef.environmentId,
      input: {
        threadId: props.swarmThreadRef.threadId,
        name: props.member.name,
        strategy,
        killAfter,
      },
    });
    setLanding(false);
    if (result._tag === "Failure") {
      if (isAtomCommandInterrupted(result)) return;
      toastManager.add({
        type: "error",
        title: gt`Could not land @${{ member: props.member.name }}`,
        description:
          thrownErrorMessage(squashAtomCommandFailure(result), resolve) ?? gt`Try again.`,
      });
      return;
    }
    toastManager.add({
      type: result.value.landed ? "success" : "warning",
      title: result.value.landed
        ? gt`Landed @${{ member: props.member.name }}`
        : gt`Landing conflict on @${{ member: props.member.name }}`,
      description: result.value.message,
    });
    if (result.value.landed) {
      setOpen(false);
    }
  };

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger
        render={
          <Button
            type="button"
            variant="ghost-muted"
            size="micro"
            data-testid={`member-land-trigger-${props.member.name}`}
          />
        }
      >
        <GitBranchIcon />
        <T>Land worktree</T>
      </PopoverTrigger>
      <PopoverPopup align="start" sideOffset={6} className="w-[min(21rem,calc(100vw-2rem))]">
        <div
          className="flex flex-col gap-2.5"
          data-testid={`member-land-popover-${props.member.name}`}
        >
          <div className="flex items-center justify-between gap-2">
            <span className="text-xs font-semibold text-foreground">
              <T>
                Land @<Var>{props.member.name}</Var>
              </T>
            </span>
            {previewLoading ? (
              <Spinner size="xs" />
            ) : previewItem ? (
              <Badge variant={previewItem.clean ? "success" : "error"} size="sm">
                {previewItem.clean ? <T>Clean</T> : <T>Conflict</T>}
              </Badge>
            ) : null}
          </div>

          {previewItem ? (
            <div className="flex flex-col gap-1 rounded-md border border-border/60 bg-muted/25 px-2.5 py-1.5 font-mono text-2xs text-muted-foreground">
              <div>
                {gt`${{ count: previewItem.aheadCommits }} commits`} ·{" "}
                {gt`${{ files: previewItem.diffStat.filesChanged }} files`} (+
                {previewItem.diffStat.insertions}/-{previewItem.diffStat.deletions})
              </div>
              {previewItem.conflicts.length > 0 ? (
                <div className="text-destructive-foreground">
                  <T>Conflicts:</T> {previewItem.conflicts.join(", ")}
                </div>
              ) : null}
            </div>
          ) : null}

          {previewError ? <p className="text-2xs text-warning-foreground">{previewError}</p> : null}

          <div className="flex items-center justify-between gap-2">
            <span className="text-xs text-muted-foreground">
              <T>Strategy</T>
            </span>
            <Select
              value={strategy}
              disabled={landing}
              onValueChange={(value) => {
                if (value === "merge" || value === "squash" || value === "cherry-pick") {
                  setStrategy(value);
                }
              }}
            >
              <SelectTrigger size="sm" aria-label={gt`Land strategy`}>
                <SelectValue>{resolve(LAND_STRATEGY_LABELS[strategy])}</SelectValue>
              </SelectTrigger>
              <SelectPopup>
                {AGY_SWARM_LAND_STRATEGIES.map((option) => (
                  <SelectItem key={option} value={option}>
                    {resolve(LAND_STRATEGY_LABELS[option])}
                  </SelectItem>
                ))}
              </SelectPopup>
            </Select>
          </div>

          <label className="flex items-center gap-2 text-xs text-foreground">
            <Checkbox
              checked={killAfter}
              disabled={landing}
              onCheckedChange={(checked) => setKillAfter(checked === true)}
            />
            <span>
              <T>Retire worker after landing</T>
            </span>
          </label>

          <div className="flex justify-end gap-1.5">
            <Button
              type="button"
              variant="ghost"
              size="xs"
              disabled={landing}
              onClick={() => setOpen(false)}
            >
              <T>Cancel</T>
            </Button>
            <Button
              type="button"
              variant="default"
              size="xs"
              disabled={landing}
              data-testid={`member-land-submit-${props.member.name}`}
              onClick={() => void handleLand()}
            >
              <GitBranchIcon />
              {landing ? <T>Landing…</T> : <T>Land now</T>}
            </Button>
          </div>
        </div>
      </PopoverPopup>
    </Popover>
  );
}

function copyText(value: string, successTitle: string, errorTitle: string) {
  if (typeof navigator === "undefined" || !navigator.clipboard) return;
  void navigator.clipboard.writeText(value).then(
    () => {
      toastManager.add({ type: "success", title: successTitle });
    },
    () => {
      toastManager.add({ type: "error", title: errorTitle });
    },
  );
}

function resolveMemberProvider(
  providers: ReadonlyArray<ServerProvider>,
  member: AgySwarmMember,
): { readonly provider: ServerProvider | null; readonly modelLabel: string | null } {
  const provider = member.instanceId
    ? (providers.find((entry) => entry.instanceId === member.instanceId) ?? null)
    : null;
  const matchedModel =
    provider && member.model
      ? provider.models.find((entry) => entry.slug === member.model)
      : undefined;
  const modelLabel = matchedModel
    ? getTriggerDisplayModelName(matchedModel, provider?.driver)
    : member.model?.trim() || null;
  return { provider, modelLabel };
}

function ContextHairlineGauge(props: { member: AgySwarmMember }) {
  const gt = useGT();
  const { metrics } = props.member;
  const usage = memberContextUsage(metrics);
  const hasTurns = metrics !== undefined && (metrics.turns > 0 || metrics.totalTokens > 0);
  if (usage === null && !hasTurns) return null;

  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <span className="inline-flex shrink-0 items-center gap-1.5 font-mono text-2xs tabular-nums text-muted-foreground" />
        }
      >
        {usage ? (
          <>
            <span
              aria-hidden
              className="h-1.5 w-8 overflow-hidden rounded-full bg-muted/90"
              data-testid={`member-context-bar-${props.member.name}`}
            >
              <span
                className={cn("block h-full rounded-full", CONTEXT_TONE_BAR[usage.tone])}
                style={{ width: `${usage.percent}%` }}
              />
            </span>
            <span>{usage.percent}%</span>
          </>
        ) : metrics ? (
          <span>
            {metrics.totalTokens > 0
              ? `${metrics.turns}t · ${formatTokenCount(metrics.totalTokens)}`
              : `${metrics.turns}t`}
          </span>
        ) : null}
      </TooltipTrigger>
      <TooltipPopup>
        <div className="flex flex-col gap-0.5 text-xs tabular-nums">
          {usage ? (
            <span>
              {gt`Context: ${{ used: formatTokenCount(usage.used) }} / ${{ max: formatTokenCount(usage.max) }} (${{ percent: usage.percent }}%)`}
            </span>
          ) : null}
          {metrics && metrics.turns > 0 ? (
            <span>
              {gt`${plural({ count: metrics.turns }, { one: part`${{ count: metrics.turns }} turn`, other: part`${{ count: metrics.turns }} turns` })}`}
            </span>
          ) : null}
          {metrics && metrics.totalTokens > 0 ? (
            <span>
              {gt`Input: ${{ input: formatTokenCount(metrics.inputTokens) }} · Output: ${{ output: formatTokenCount(metrics.outputTokens) }}`}
            </span>
          ) : null}
        </div>
      </TooltipPopup>
    </Tooltip>
  );
}

function MemberInspector(props: {
  member: AgySwarmMember;
  head: number;
  current: boolean;
  swarmThreadRef: ScopedThreadRef;
  canRetry: boolean;
  canStop: boolean;
  canPause: boolean;
  canResume: boolean;
  canRedirect: boolean;
  canDiff: boolean;
  canPreview: boolean;
  canLand: boolean;
  canKill: boolean;
  retrying: boolean;
  stopping: boolean;
  pausing: boolean;
  onRetry: (member: AgySwarmMember) => void;
  onStopTurn: (member: AgySwarmMember) => void;
  onTogglePause: (member: AgySwarmMember) => void;
  onInspectDiff: (memberName: string) => void;
  onRequestKill: (member: AgySwarmMember) => void;
  onOpen: (member: AgySwarmMember, intent: "primary" | "alternate") => void;
  onOpenBotWorkspace: (botId: BotId) => void;
  onNavigateToBoardMember?: ((name: string) => void) | undefined;
  onNavigateToGraphMember?: ((name: string) => void) | undefined;
}) {
  const gt = useGT();
  const [briefExpanded, setBriefExpanded] = useState(false);
  const { member } = props;
  const live = member.state !== "killed";
  const isPaused = member.paused === true;
  const showStop = live && props.canStop && member.state === "working";
  const showPauseResume = live && (isPaused ? props.canResume : props.canPause);
  const showRetry =
    live &&
    !isPaused &&
    props.canRetry &&
    (member.state === "stopped" || member.state === "waiting");
  const hasWorktreeBranch = member.workspace === "worktree" && Boolean(member.branch);
  const showDiff = live && props.canDiff && hasWorktreeBranch;
  const showLand = live && props.canLand && member.role !== "coordinator" && hasWorktreeBranch;
  const showRedirect = live && props.canRedirect;
  const showKill = live && props.canKill && member.role !== "coordinator";
  const unread = memberUnreadCount(member, props.head);
  const usage = memberContextUsage(member.metrics);
  const owns = member.owns ?? [];
  const brief = member.brief?.trim() ?? "";
  const longBrief = brief.length > 220 || brief.split("\n").length > 4;

  return (
    <div
      className="flex flex-col gap-2.5 border-t border-border/50 bg-muted/20 px-3 py-2.5 text-xs"
      data-testid={`member-inspector-${member.name}`}
    >
      <div className="flex flex-wrap items-center gap-1">
        {!props.current ? (
          <Button
            variant="outline"
            size="micro"
            onClick={(event) =>
              props.onOpen(member, sideThreadOpenIntentOf(event, isMacPlatform(navigator.platform)))
            }
          >
            <ExternalLinkIcon />
            <T>Open thread</T>
          </Button>
        ) : null}
        {member.botId ? (
          <Button
            type="button"
            variant="outline"
            size="micro"
            data-testid={`member-inspector-open-bot-${member.name}`}
            onClick={() => {
              if (member.botId) props.onOpenBotWorkspace(member.botId);
            }}
          >
            <HexagonIcon />
            <T>Open bot workspace</T>
          </Button>
        ) : null}
        {showDiff ? (
          <Button
            type="button"
            variant="outline"
            size="micro"
            data-testid={`member-inspect-diff-${member.name}`}
            onClick={() => props.onInspectDiff(member.name)}
          >
            <FileDiffIcon />
            <T>Inspect Diff</T>
          </Button>
        ) : null}
        {props.onNavigateToBoardMember ? (
          <Button
            variant="ghost-muted"
            size="micro"
            onClick={() => props.onNavigateToBoardMember?.(member.name)}
          >
            <MessageSquareIcon />
            <T>Board</T>
          </Button>
        ) : null}
        {props.onNavigateToGraphMember ? (
          <Button
            variant="ghost-muted"
            size="micro"
            onClick={() => props.onNavigateToGraphMember?.(member.name)}
          >
            <NetworkIcon />
            <T>Graph</T>
          </Button>
        ) : null}
        {showPauseResume ? (
          <Button
            type="button"
            variant={isPaused ? "default" : "ghost-muted"}
            size="micro"
            disabled={props.pausing}
            data-testid={`member-pause-resume-${member.name}`}
            onClick={() => props.onTogglePause(member)}
          >
            {isPaused ? <PlayIcon /> : <PauseIcon />}
            {isPaused ? <T>Resume</T> : <T>Pause</T>}
          </Button>
        ) : null}
        {showRedirect ? (
          <MemberRedirectPopover memberName={member.name} swarmThreadRef={props.swarmThreadRef} />
        ) : null}
        {showStop ? (
          <Button
            variant="ghost-muted"
            size="micro"
            disabled={props.stopping}
            onClick={() => props.onStopTurn(member)}
          >
            <OctagonXIcon />
            <T>Stop turn</T>
          </Button>
        ) : null}
        {showRetry ? (
          <Button
            variant="ghost-muted"
            size="micro"
            disabled={props.retrying}
            onClick={() => props.onRetry(member)}
          >
            {member.state === "stopped" ? <RotateCwIcon /> : <PlayIcon />}
            {member.state === "stopped" ? <T>Retry</T> : <T>Wake</T>}
          </Button>
        ) : null}
        {showLand ? (
          <MemberDirectLandPopover
            member={member}
            swarmThreadRef={props.swarmThreadRef}
            canPreview={props.canPreview}
          />
        ) : null}
        {showKill ? (
          <Button
            variant="ghost-destructive"
            size="micro"
            className="ms-auto"
            onClick={() => props.onRequestKill(member)}
          >
            <Trash2Icon />
            <T>Retire</T>
          </Button>
        ) : null}
      </div>

      {brief ? (
        <div className="flex flex-col gap-1">
          <span className="text-2xs font-semibold uppercase tracking-wider text-muted-foreground/80">
            <T>Brief</T>
          </span>
          <p
            className={cn(
              "whitespace-pre-wrap wrap-anywhere rounded-md border border-border/50 bg-background/60 px-2.5 py-1.5 leading-5 text-foreground/90",
              longBrief && !briefExpanded && "line-clamp-4",
            )}
          >
            {brief}
          </p>
          {longBrief ? (
            <Button
              variant="ghost-muted"
              size="micro"
              className="-ms-1.5 self-start"
              aria-expanded={briefExpanded}
              onClick={() => setBriefExpanded((open) => !open)}
            >
              {briefExpanded ? <T>Show less</T> : <T>Show full brief</T>}
            </Button>
          ) : null}
        </div>
      ) : null}

      {usage || (member.metrics && member.metrics.turns > 0) ? (
        <div className="flex flex-col gap-1 rounded-md border border-border/50 bg-background/50 px-2.5 py-2">
          {usage ? (
            <div className="flex flex-col gap-1">
              <div className="flex items-center justify-between gap-2 text-2xs">
                <span className="font-medium text-muted-foreground">
                  <T>Context window</T>
                </span>
                <span className="font-mono tabular-nums text-foreground/85">
                  {formatTokenCount(usage.used)} / {formatTokenCount(usage.max)} ({usage.percent}%)
                </span>
              </div>
              <div className="h-1.5 w-full overflow-hidden rounded-full bg-muted">
                <div
                  className={cn("h-full rounded-full", CONTEXT_TONE_BAR[usage.tone])}
                  style={{ width: `${usage.percent}%` }}
                />
              </div>
            </div>
          ) : null}
          {member.metrics && (member.metrics.turns > 0 || member.metrics.totalTokens > 0) ? (
            <div className="flex flex-wrap items-center gap-x-3 gap-y-0.5 font-mono text-2xs tabular-nums text-muted-foreground">
              <span>
                {gt`${plural({ count: member.metrics.turns }, { one: part`${{ count: member.metrics.turns }} turn`, other: part`${{ count: member.metrics.turns }} turns` })}`}
              </span>
              {member.metrics.totalTokens > 0 ? (
                <span>
                  {gt`In ${{ input: formatTokenCount(member.metrics.inputTokens) }} · Out ${{ output: formatTokenCount(member.metrics.outputTokens) }}`}
                </span>
              ) : null}
              {member.metrics.cachedInputTokens > 0 && member.metrics.inputTokens > 0 ? (
                <span>
                  {gt`Cached ${{
                    percent: Math.min(
                      100,
                      Math.round(
                        (member.metrics.cachedInputTokens / member.metrics.inputTokens) * 100,
                      ),
                    ),
                  }}%`}
                </span>
              ) : null}
              {member.metrics.reasoningTokens > 0 ? (
                <span>
                  {gt`Reasoning ${{ tokens: formatTokenCount(member.metrics.reasoningTokens) }}`}
                </span>
              ) : null}
            </div>
          ) : null}
        </div>
      ) : null}

      {owns.length > 0 ? (
        <div className="flex flex-col gap-1">
          <span className="flex items-center gap-1 text-2xs font-semibold uppercase tracking-wider text-muted-foreground/80">
            <FolderIcon aria-hidden className="size-3" />
            <T>Owned paths</T>
          </span>
          <div className="flex flex-wrap gap-1">
            {owns.map((ownedPath) => (
              <Tooltip key={ownedPath}>
                <TooltipTrigger
                  render={
                    <span className="inline-flex max-w-full items-center rounded-sm border border-border/60 bg-background/70 px-1.5 py-0.5 font-mono text-2xs text-foreground/85" />
                  }
                >
                  <MiddleTruncate value={ownedPath} showTitle={false} />
                </TooltipTrigger>
                <TooltipPopup>
                  <span className="font-mono text-xs">{ownedPath}</span>
                </TooltipPopup>
              </Tooltip>
            ))}
          </div>
        </div>
      ) : null}

      <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5 text-2xs text-muted-foreground">
        {member.channels.length > 0 ? (
          <span className="inline-flex flex-wrap items-center gap-1">
            <HashIcon aria-hidden className="size-3 shrink-0" />
            {member.channels.map((channel) => (
              <span
                key={channel}
                className="rounded-sm bg-muted px-1 py-0.5 font-mono text-foreground/80"
              >
                #{channel}
              </span>
            ))}
          </span>
        ) : null}
        {member.addedBy ? (
          <span>
            <T>
              Added by <Var>{member.addedBy === "user" ? gt`You` : `@${member.addedBy}`}</Var>
            </T>
          </span>
        ) : null}
        <span className="font-mono tabular-nums">
          {gt`Last read #${{ seq: member.lastReadSeq }}`}
          {unread > 0 ? (
            <>
              {" "}
              <span className="text-info-foreground">{gt`(${{ count: unread }} behind)`}</span>
            </>
          ) : null}
        </span>
      </div>

      {member.branch || member.worktreePath || member.scratchDir ? (
        <div className="flex flex-col gap-1 border-t border-border/40 pt-2 text-2xs text-muted-foreground">
          {member.branch || member.worktreePath ? (
            <div className="flex min-w-0 items-center gap-1.5">
              <GitBranchIcon aria-hidden className="size-3 shrink-0" />
              <span className="min-w-0 flex-1 font-mono text-foreground/80">
                <MiddleTruncate value={member.worktreePath ?? member.branch ?? ""} />
              </span>
              {member.worktreePath ? (
                <Tooltip>
                  <TooltipTrigger
                    render={
                      <Button
                        variant="ghost-muted"
                        size="icon-micro"
                        aria-label={gt`Copy worktree path`}
                        onClick={() =>
                          copyText(
                            member.worktreePath!,
                            gt`Copied worktree path`,
                            gt`Couldn't copy path`,
                          )
                        }
                      />
                    }
                  >
                    <CopyIcon />
                  </TooltipTrigger>
                  <TooltipPopup>{gt`Copy worktree path`}</TooltipPopup>
                </Tooltip>
              ) : null}
            </div>
          ) : null}
          {member.scratchDir ? (
            <div className="flex min-w-0 items-center gap-1.5">
              <FileTextIcon aria-hidden className="size-3 shrink-0" />
              <span className="min-w-0 flex-1 font-mono text-foreground/80">
                <MiddleTruncate value={member.scratchDir} />
              </span>
              <Tooltip>
                <TooltipTrigger
                  render={
                    <Button
                      variant="ghost-muted"
                      size="icon-micro"
                      aria-label={gt`Copy scratch directory`}
                      onClick={() =>
                        copyText(
                          member.scratchDir!,
                          gt`Copied scratch directory`,
                          gt`Couldn't copy path`,
                        )
                      }
                    />
                  }
                >
                  <CopyIcon />
                </TooltipTrigger>
                <TooltipPopup>{gt`Copy scratch directory`}</TooltipPopup>
              </Tooltip>
            </div>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}

function MemberCardView(props: {
  member: AgySwarmMember;
  head: number;
  providers: ReadonlyArray<ServerProvider>;
  bee: BeeColors;
  cue: BeeCue | undefined;
  snippet: string;
  current: boolean;
  focused: boolean;
  expanded: boolean;
  threadRef: ScopedThreadRef;
  swarmThreadRef: ScopedThreadRef;
  canRetry: boolean;
  canStop: boolean;
  canPause: boolean;
  canResume: boolean;
  canRedirect: boolean;
  canDiff: boolean;
  canPreview: boolean;
  canLand: boolean;
  canKill: boolean;
  retrying: boolean;
  stopping: boolean;
  pausing: boolean;
  onToggleExpanded: (name: string) => void;
  onRetry: (member: AgySwarmMember) => void;
  onStopTurn: (member: AgySwarmMember) => void;
  onTogglePause: (member: AgySwarmMember) => void;
  onInspectDiff: (memberName: string) => void;
  onRequestKill: (member: AgySwarmMember) => void;
  onOpen: (member: AgySwarmMember, intent: "primary" | "alternate") => void;
  onOpenBotWorkspace: (botId: BotId) => void;
  onNavigateToBoardMember?: ((name: string) => void) | undefined;
  onNavigateToGraphMember?: ((name: string) => void) | undefined;
}) {
  const gt = useGT();
  const stateLabel = useMemberStateLabel();
  const itemRef = useRef<HTMLLIElement | null>(null);
  const { member } = props;
  const live = member.state !== "killed";
  const { provider, modelLabel } = resolveMemberProvider(props.providers, member);
  const showLiveActivitySpinner = member.state === "working" && Boolean(member.activity);
  const unread = memberUnreadCount(member, props.head);
  const cachePct = memberCacheHitPercent(member.metrics);
  const unmergedCount = member.worktreeUnmergedCommits ?? 0;

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- scrolls the DOM list item into view when externally focused
  useEffect(() => {
    if (!props.focused) return;
    itemRef.current?.scrollIntoView({ block: "nearest", behavior: "smooth" });
  }, [props.focused]);

  return (
    <li
      ref={itemRef}
      className="px-3 py-1"
      aria-current={props.current ? "true" : undefined}
      data-member={member.name}
      data-focused={props.focused ? "true" : undefined}
    >
      <div
        className={cn(
          "overflow-hidden rounded-lg border border-border/55 bg-card/40 transition-colors hover:border-border/85 hover:bg-card/65",
          member.state === "killed" && "opacity-70",
          member.state === "needs-input" && "border-warning/40 bg-warning/[0.04]",
          props.focused && "border-info/55 bg-info/[0.04] ring-1 ring-inset ring-info/35",
        )}
      >
        <div className="flex items-start gap-2.5 px-2.5 py-2">
          {member.botId ? (
            <span
              className="mt-0.5 inline-flex shrink-0"
              data-testid={`member-bot-bee-${member.name}`}
            >
              <BotBeeAvatar
                bot={{
                  name: member.botName ?? member.name,
                  handle: member.botHandle ?? member.name,
                  bee: member.botBeePersonality ?? undefined,
                }}
                tier="micro"
                size={28}
              />
            </span>
          ) : (
            <SwarmAvatar
              bee={props.bee}
              cue={props.cue}
              working={member.state === "working"}
              sleeping={member.state === "waiting" || member.state === "stopped"}
              className="mt-0.5"
            />
          )}
          <div className="flex min-w-0 flex-1 flex-col gap-1">
            <div className="flex min-w-0 flex-wrap items-center gap-1.5">
              {props.current ? (
                <span className="min-w-0 truncate text-sm font-semibold text-foreground">
                  {member.name}
                </span>
              ) : (
                <button
                  type="button"
                  onClick={(event) =>
                    props.onOpen(
                      member,
                      sideThreadOpenIntentOf(event, isMacPlatform(navigator.platform)),
                    )
                  }
                  onAuxClick={(event) => {
                    if (event.button === 1) props.onOpen(member, "alternate");
                  }}
                  className="min-w-0 cursor-pointer truncate rounded-xs text-left text-sm font-semibold text-foreground hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
                >
                  {member.name}
                </button>
              )}
              {member.botId ? (
                <Badge variant="info" size="sm" data-testid={`member-bot-badge-${member.name}`}>
                  <HexagonIcon aria-hidden />
                  <span>
                    {member.botHandle ? `@${member.botHandle}` : (member.botName ?? gt`Bot`)}
                  </span>
                </Badge>
              ) : null}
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
              {member.workspace === "worktree" ? (
                <Badge variant="outline" size="sm">
                  <GitBranchIcon />
                  {unmergedCount > 0 ? (
                    <span>{gt`+${{ count: unmergedCount }}`}</span>
                  ) : (
                    <T>Worktree</T>
                  )}
                  {member.worktreeDirty ? (
                    <span
                      aria-label={gt`Uncommitted changes`}
                      className="size-1.5 rounded-full bg-warning"
                    />
                  ) : null}
                </Badge>
              ) : null}
              {live && member.paused === true ? (
                <Badge
                  variant="warning"
                  size="sm"
                  data-testid={`member-paused-badge-${member.name}`}
                >
                  <PauseIcon />
                  <T>Paused</T>
                </Badge>
              ) : null}
              {live && member.lastFailureClass === "usage_limit" ? (
                <Tooltip>
                  <TooltipTrigger render={<Badge variant="warning" size="sm" />}>
                    <TriangleAlertIcon />
                    <T>Quota</T>
                  </TooltipTrigger>
                  <TooltipPopup>
                    {member.lastFailureResetAt
                      ? gt`Usage limit hit (resets ${{ reset: member.lastFailureResetAt }}). Switch model to auto-resume.`
                      : gt`Usage limit hit. Switch model to auto-resume.`}
                  </TooltipPopup>
                </Tooltip>
              ) : null}
              <span
                className={cn(
                  "inline-flex shrink-0 items-center gap-1 rounded-full bg-muted/65 px-1.5 py-0.5 text-2xs font-medium",
                  MEMBER_STATE_TEXT[member.state],
                )}
              >
                <SwarmStateDot state={member.state} />
                {stateLabel(member.state)}
              </span>
              {props.current ? (
                <span className="shrink-0 text-2xs text-muted-foreground">
                  <T>This thread</T>
                </span>
              ) : null}
              <div className="ms-auto flex shrink-0 items-center gap-1">
                {member.botId ? (
                  <Tooltip>
                    <TooltipTrigger
                      render={
                        <Button
                          variant="ghost-muted"
                          size="icon-micro"
                          aria-label={gt`Open bot workspace for ${{ member: member.botName ?? member.name }}`}
                          data-testid={`member-open-bot-${member.name}`}
                          onClick={() => {
                            if (member.botId) props.onOpenBotWorkspace(member.botId);
                          }}
                        />
                      }
                    >
                      <HexagonIcon />
                    </TooltipTrigger>
                    <TooltipPopup>{gt`Open bot workspace`}</TooltipPopup>
                  </Tooltip>
                ) : null}
                {live && (member.paused ? props.canResume : props.canPause) ? (
                  <Tooltip>
                    <TooltipTrigger
                      render={
                        <Button
                          variant="ghost-muted"
                          size="icon-micro"
                          aria-label={
                            member.paused
                              ? gt`Resume ${{ member: member.name }}`
                              : gt`Pause ${{ member: member.name }}`
                          }
                          disabled={props.pausing}
                          onClick={() => props.onTogglePause(member)}
                        />
                      }
                    >
                      {member.paused ? <PlayIcon /> : <PauseIcon />}
                    </TooltipTrigger>
                    <TooltipPopup>{member.paused ? gt`Resume` : gt`Pause`}</TooltipPopup>
                  </Tooltip>
                ) : null}
                {live && member.state === "working" && props.canStop ? (
                  <Tooltip>
                    <TooltipTrigger
                      render={
                        <Button
                          variant="ghost-muted"
                          size="icon-micro"
                          aria-label={gt`Stop turn for ${{ member: member.name }}`}
                          disabled={props.stopping}
                          onClick={() => props.onStopTurn(member)}
                        />
                      }
                    >
                      <OctagonXIcon />
                    </TooltipTrigger>
                    <TooltipPopup>{gt`Stop turn (keep worker alive)`}</TooltipPopup>
                  </Tooltip>
                ) : null}
                {live && member.state === "stopped" && props.canRetry ? (
                  <Tooltip>
                    <TooltipTrigger
                      render={
                        <Button
                          variant="ghost-muted"
                          size="icon-micro"
                          aria-label={gt`Retry ${{ member: member.name }}`}
                          disabled={props.retrying}
                          onClick={() => props.onRetry(member)}
                        />
                      }
                    >
                      <RotateCwIcon />
                    </TooltipTrigger>
                    <TooltipPopup>{gt`Retry`}</TooltipPopup>
                  </Tooltip>
                ) : null}
                {member.lastPostSeq !== null ? (
                  props.onNavigateToBoardMember ? (
                    <Tooltip>
                      <TooltipTrigger
                        render={
                          <button
                            type="button"
                            onClick={() => props.onNavigateToBoardMember?.(member.name)}
                            className="cursor-pointer rounded-xs px-1 font-mono text-2xs tabular-nums text-muted-foreground transition-colors hover:bg-accent hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
                          />
                        }
                      >
                        #{member.lastPostSeq}
                      </TooltipTrigger>
                      <TooltipPopup>
                        {gt`View @${{ member: member.name }} posts on board`}
                      </TooltipPopup>
                    </Tooltip>
                  ) : (
                    <span className="font-mono text-2xs tabular-nums text-muted-foreground/80">
                      #{member.lastPostSeq}
                    </span>
                  )
                ) : null}
                <Tooltip>
                  <TooltipTrigger
                    render={
                      <Button
                        variant="ghost-muted"
                        size="icon-micro"
                        aria-expanded={props.expanded}
                        aria-label={
                          props.expanded
                            ? gt`Collapse details for ${{ member: member.name }}`
                            : gt`Inspect ${{ member: member.name }}`
                        }
                        onClick={() => props.onToggleExpanded(member.name)}
                      />
                    }
                  >
                    <ChevronDownIcon
                      className={cn("transition-transform", props.expanded && "rotate-180")}
                    />
                  </TooltipTrigger>
                  <TooltipPopup>
                    {props.expanded ? gt`Hide details` : gt`Inspect details`}
                  </TooltipPopup>
                </Tooltip>
              </div>
            </div>

            <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted-foreground">
              <div className="flex min-w-[7rem] flex-1 items-center gap-1.5">
                {showLiveActivitySpinner ? <Spinner size="xs" tone="muted" /> : null}
                <span className="min-w-0 truncate">
                  {props.snippet ||
                    (unread > 0 ? gt`${{ count: unread }} unread on board` : gt`Standing by`)}
                </span>
              </div>
              <div className="ms-auto flex max-w-full shrink-0 flex-wrap items-center justify-end gap-1.5">
                {live ? (
                  <SwarmMemberModelControls
                    threadRef={props.threadRef}
                    memberName={member.name}
                    fallbackModel={modelLabel}
                    memberState={member.state}
                    lastFailureClass={member.lastFailureClass}
                    swarmThreadRef={props.swarmThreadRef}
                    failoverCount={member.failoverCount}
                    activeFailoverFrom={member.activeFailoverFrom}
                    budgetStatus={member.budgetStatus}
                  />
                ) : modelLabel ? (
                  <span className="inline-flex max-w-[9.5rem] items-center gap-1 font-mono text-2xs text-muted-foreground/80">
                    {provider ? (
                      <ProviderInstanceIcon
                        driverKind={provider.driver}
                        displayName={resolveProviderInstanceDisplayName(provider)}
                        acpRegistryIconUrl={provider.iconUrl}
                        size="compact"
                        iconClassName="size-3 shrink-0 opacity-70"
                      />
                    ) : null}
                    <span className="truncate">{modelLabel}</span>
                  </span>
                ) : null}
                {cachePct !== null ? (
                  <span className="shrink-0 font-mono text-2xs tabular-nums text-muted-foreground/80">
                    {gt`${{ percent: cachePct }}%c`}
                  </span>
                ) : null}
                <ContextHairlineGauge member={member} />
              </div>
            </div>
          </div>
        </div>

        {props.expanded ? (
          <MemberInspector
            member={member}
            head={props.head}
            current={props.current}
            swarmThreadRef={props.swarmThreadRef}
            canRetry={props.canRetry}
            canStop={props.canStop}
            canPause={props.canPause}
            canResume={props.canResume}
            canRedirect={props.canRedirect}
            canDiff={props.canDiff}
            canPreview={props.canPreview}
            canLand={props.canLand}
            canKill={props.canKill}
            retrying={props.retrying}
            stopping={props.stopping}
            pausing={props.pausing}
            onRetry={props.onRetry}
            onStopTurn={props.onStopTurn}
            onTogglePause={props.onTogglePause}
            onInspectDiff={props.onInspectDiff}
            onRequestKill={props.onRequestKill}
            onOpen={props.onOpen}
            onOpenBotWorkspace={props.onOpenBotWorkspace}
            onNavigateToBoardMember={props.onNavigateToBoardMember}
            onNavigateToGraphMember={props.onNavigateToGraphMember}
          />
        ) : null}
      </div>
    </li>
  );
}

const MemberCard = memo(
  MemberCardView,
  (previous, next) =>
    areSwarmMembersEqualForCard(previous.member, next.member) &&
    previous.member.botId === next.member.botId &&
    previous.member.botName === next.member.botName &&
    previous.member.botHandle === next.member.botHandle &&
    previous.member.botBeePersonality?.archetype === next.member.botBeePersonality?.archetype &&
    previous.member.botBeePersonality?.wingTint === next.member.botBeePersonality?.wingTint &&
    memberUnreadCount(previous.member, previous.head) ===
      memberUnreadCount(next.member, next.head) &&
    previous.providers === next.providers &&
    previous.bee === next.bee &&
    previous.cue?.key === next.cue?.key &&
    previous.cue?.kind === next.cue?.kind &&
    previous.snippet === next.snippet &&
    previous.current === next.current &&
    previous.focused === next.focused &&
    previous.expanded === next.expanded &&
    previous.threadRef.environmentId === next.threadRef.environmentId &&
    previous.threadRef.threadId === next.threadRef.threadId &&
    previous.swarmThreadRef.environmentId === next.swarmThreadRef.environmentId &&
    previous.swarmThreadRef.threadId === next.swarmThreadRef.threadId &&
    previous.canRetry === next.canRetry &&
    previous.canStop === next.canStop &&
    previous.canPause === next.canPause &&
    previous.canResume === next.canResume &&
    previous.canRedirect === next.canRedirect &&
    previous.canDiff === next.canDiff &&
    previous.canPreview === next.canPreview &&
    previous.canLand === next.canLand &&
    previous.canKill === next.canKill &&
    previous.retrying === next.retrying &&
    previous.stopping === next.stopping &&
    previous.pausing === next.pausing &&
    previous.onToggleExpanded === next.onToggleExpanded &&
    previous.onRetry === next.onRetry &&
    previous.onStopTurn === next.onStopTurn &&
    previous.onTogglePause === next.onTogglePause &&
    previous.onInspectDiff === next.onInspectDiff &&
    previous.onRequestKill === next.onRequestKill &&
    previous.onOpen === next.onOpen &&
    previous.onOpenBotWorkspace === next.onOpenBotWorkspace &&
    previous.onNavigateToBoardMember === next.onNavigateToBoardMember &&
    previous.onNavigateToGraphMember === next.onNavigateToGraphMember,
);

function MemberSection(props: {
  label: ReactNode;
  count: number;
  tone?: "default" | "warning" | "info";
  children: ReactNode;
}) {
  return (
    <section className="flex flex-col">
      <h3
        className={cn(
          "flex items-center gap-1.5 px-4 pt-3 pb-1 text-2xs font-semibold uppercase tracking-wider",
          props.tone === "warning"
            ? "text-warning-foreground"
            : props.tone === "info"
              ? "text-info-foreground"
              : "text-muted-foreground",
        )}
      >
        {props.tone === "warning" ? <SwarmStateDot state="needs-input" /> : null}
        {props.tone === "info" ? <SwarmStateDot state="working" /> : null}
        {props.label}
        <span className="font-mono tabular-nums opacity-75">{props.count}</span>
      </h3>
      <ul className="flex flex-col">{props.children}</ul>
    </section>
  );
}

export function SwarmMembers(props: {
  swarm: AgySwarmSnapshot;
  threadRef: ScopedThreadRef;
  focusedMember?: string | null;
  onNavigateToBoardMember?: (name: string) => void;
  onNavigateToGraphMember?: (name: string) => void;
  onClearFocus?: () => void;
}) {
  const gt = useGT();
  const resolve = useMessages();
  const navigate = useNavigate();
  const [query, setQuery] = useState("");
  const [stateFilter, setStateFilter] = useState<MemberStateFilter>("all");
  const [retiredOpen, setRetiredOpen] = useState(false);
  const [expandedNames, setExpandedNames] = useState<ReadonlySet<string>>(() => new Set());
  const [dismissedFocusNames, setDismissedFocusNames] = useState<ReadonlySet<string>>(
    () => new Set(),
  );
  const [retryingNames, setRetryingNames] = useState<ReadonlySet<string>>(() => new Set());
  const [stoppingNames, setStoppingNames] = useState<ReadonlySet<string>>(() => new Set());
  const [pausingNames, setPausingNames] = useState<ReadonlySet<string>>(() => new Set());
  const [diffMemberName, setDiffMemberName] = useState<string | null>(null);
  const [consolidateOpen, setConsolidateOpen] = useState(false);
  const [killPrompt, setKillPrompt] = useState<{
    member: AgySwarmMember;
    dirtyReason: string | null;
    pending: boolean;
  } | null>(null);

  const providers =
    useEnvironmentProviders().get(props.threadRef.environmentId) ?? EMPTY_SERVER_PROVIDERS;
  const canRetry = useAtomValue(
    agySwarmEnvironment.retry.permissionAtom(props.threadRef.environmentId),
  );
  const canKill = useAtomValue(
    agySwarmEnvironment.kill.permissionAtom(props.threadRef.environmentId),
  );
  const canPause = useAtomValue(
    agySwarmEnvironment.pause.permissionAtom(props.threadRef.environmentId),
  );
  const canResume = useAtomValue(
    agySwarmEnvironment.resume.permissionAtom(props.threadRef.environmentId),
  );
  const canRedirect = useAtomValue(
    agySwarmEnvironment.redirect.permissionAtom(props.threadRef.environmentId),
  );
  const canDiff = useAtomValue(
    agySwarmEnvironment.worktreeDiff.permissionAtom(props.threadRef.environmentId),
  );
  const canPreview = useAtomValue(
    agySwarmEnvironment.worktreePreview.permissionAtom(props.threadRef.environmentId),
  );
  const canLand = useAtomValue(
    agySwarmEnvironment.land.permissionAtom(props.threadRef.environmentId),
  );
  const canStop = useEnvironmentScope(props.threadRef.environmentId, AuthOrchestrationOperateScope);
  const retryMember = useOrchestrationCommand(agySwarmEnvironment.retry, {
    label: "retry swarm member",
  });
  const stopTurn = useOrchestrationCommand(threadEnvironment.interruptTurn, {
    label: "stop swarm member turn",
  });
  const pauseMember = useOrchestrationCommand(agySwarmEnvironment.pause, {
    label: "pause swarm member",
  });
  const resumeMember = useOrchestrationCommand(agySwarmEnvironment.resume, {
    label: "resume swarm member",
  });
  const killMember = useOrchestrationCommand(agySwarmEnvironment.kill, {
    label: "retire swarm worker",
  });

  // Only joins and posts that land while this tab is open animate a bee.
  const [opened] = useState(() => ({
    seq: props.swarm.head,
    names: new Set(props.swarm.members.map((member) => member.name)),
  }));

  let allLiveCount = 0;
  let needsInputCount = 0;
  let workingCount = 0;
  let standingByCount = 0;
  for (const member of props.swarm.members) {
    if (member.state === "killed") continue;
    allLiveCount += 1;
    if (member.state === "needs-input") needsInputCount += 1;
    else if (member.state === "working") workingCount += 1;
    else standingByCount += 1;
  }
  const counts = {
    all: allLiveCount,
    "needs-input": needsInputCount,
    working: workingCount,
    "standing-by": standingByCount,
  };

  const groups = groupMembersByPriority(props.swarm.members, query, stateFilter);
  const beeByName = buildMemberBeeMap(props.swarm.members);
  const postBySeq = buildPostBySeqMap(props.swarm.posts);
  const focusedIsRetired =
    props.focusedMember != null &&
    groups.retired.some((member) => member.name === props.focusedMember);

  const openMember = useStableCallback((member: AgySwarmMember, intent: "primary" | "alternate") =>
    openSideThread({
      threadRef: scopeThreadRef(props.threadRef.environmentId, member.threadId),
      panelRef: props.threadRef,
      intent,
      navigate: (target) =>
        void navigate({ to: "/$environmentId/$threadId", params: buildThreadRouteParams(target) }),
    }),
  );

  const isExpanded = (name: string) =>
    expandedNames.has(name) || (props.focusedMember === name && !dismissedFocusNames.has(name));

  const toggleExpanded = useStableCallback((name: string) => {
    const currentlyOpen = isExpanded(name);
    if (currentlyOpen) {
      setExpandedNames((current) => {
        const next = new Set(current);
        next.delete(name);
        return next;
      });
      if (props.focusedMember === name) {
        setDismissedFocusNames((current) => new Set(current).add(name));
      }
      return;
    }
    setExpandedNames((current) => new Set(current).add(name));
    setDismissedFocusNames((current) => {
      if (!current.has(name)) return current;
      const next = new Set(current);
      next.delete(name);
      return next;
    });
  });

  const handleRetry = useStableCallback(async (member: AgySwarmMember) => {
    if (retryingNames.has(member.name)) return;
    setRetryingNames((current) => new Set(current).add(member.name));
    const result = await retryMember({
      environmentId: props.threadRef.environmentId,
      input: { threadId: props.threadRef.threadId, name: member.name },
    });
    setRetryingNames((current) => {
      if (!current.has(member.name)) return current;
      const next = new Set(current);
      next.delete(member.name);
      return next;
    });
    if (result._tag === "Failure") {
      if (isAtomCommandInterrupted(result)) return;
      toastManager.add({
        type: "error",
        title: gt`Couldn't wake @${{ member: member.name }}`,
        description:
          thrownErrorMessage(squashAtomCommandFailure(result), resolve) ?? gt`Try again.`,
      });
      return;
    }
    toastManager.add({
      type: "success",
      title: gt`Woke @${{ member: member.name }}`,
      description: result.value.message,
    });
  });

  const onRetryMember = useStableCallback((target: AgySwarmMember) => {
    void handleRetry(target);
  });

  const handleStopTurn = useStableCallback(async (member: AgySwarmMember) => {
    if (stoppingNames.has(member.name)) return;
    setStoppingNames((current) => new Set(current).add(member.name));
    const result = await stopTurn({
      environmentId: props.threadRef.environmentId,
      input: { threadId: member.threadId },
    });
    setStoppingNames((current) => {
      if (!current.has(member.name)) return current;
      const next = new Set(current);
      next.delete(member.name);
      return next;
    });
    if (result._tag === "Failure") {
      if (isAtomCommandInterrupted(result)) return;
      toastManager.add({
        type: "error",
        title: gt`Couldn't stop @${{ member: member.name }}`,
        description:
          thrownErrorMessage(squashAtomCommandFailure(result), resolve) ?? gt`Try again.`,
      });
      return;
    }
    toastManager.add({
      type: "info",
      title: gt`Stopped turn for @${{ member: member.name }}`,
      description: gt`Worker remains alive and ready to resume.`,
    });
  });

  const onStopTurnMember = useStableCallback((target: AgySwarmMember) => {
    void handleStopTurn(target);
  });

  const handleTogglePause = useStableCallback(async (member: AgySwarmMember) => {
    if (pausingNames.has(member.name)) return;
    setPausingNames((current) => new Set(current).add(member.name));
    const resuming = member.paused === true;
    const result = resuming
      ? await resumeMember({
          environmentId: props.threadRef.environmentId,
          input: { threadId: props.threadRef.threadId, name: member.name },
        })
      : await pauseMember({
          environmentId: props.threadRef.environmentId,
          input: { threadId: props.threadRef.threadId, name: member.name },
        });
    setPausingNames((current) => {
      if (!current.has(member.name)) return current;
      const next = new Set(current);
      next.delete(member.name);
      return next;
    });
    if (result._tag === "Failure") {
      if (isAtomCommandInterrupted(result)) return;
      toastManager.add({
        type: "error",
        title: resuming
          ? gt`Couldn't resume @${{ member: member.name }}`
          : gt`Couldn't pause @${{ member: member.name }}`,
        description:
          thrownErrorMessage(squashAtomCommandFailure(result), resolve) ?? gt`Try again.`,
      });
      return;
    }
    toastManager.add({
      type: "success",
      title: resuming
        ? gt`Resumed @${{ member: member.name }}`
        : gt`Paused @${{ member: member.name }}`,
      description: result.value.message,
    });
  });

  const onTogglePauseMember = useStableCallback((target: AgySwarmMember) => {
    void handleTogglePause(target);
  });

  const onInspectDiffMember = useStableCallback((memberName: string) => {
    setDiffMemberName(memberName);
  });

  const onRequestKillMember = useStableCallback((target: AgySwarmMember) => {
    setKillPrompt({ member: target, dirtyReason: null, pending: false });
  });

  const handleConfirmKill = async (force: boolean) => {
    if (killPrompt === null || killPrompt.pending) return;
    const target = killPrompt.member;
    setKillPrompt({ member: target, dirtyReason: killPrompt.dirtyReason, pending: true });
    const result = await killMember({
      environmentId: props.threadRef.environmentId,
      input: {
        threadId: props.threadRef.threadId,
        name: target.name,
        ...(force ? { force: true } : {}),
      },
    });
    if (result._tag === "Failure") {
      if (isAtomCommandInterrupted(result)) {
        setKillPrompt(null);
        return;
      }
      const message = thrownErrorMessage(squashAtomCommandFailure(result), resolve);
      if (!force && isDirtyWorktreeKillError(message)) {
        setKillPrompt({
          member: target,
          dirtyReason: message ?? gt`This worktree has uncommitted changes.`,
          pending: false,
        });
        return;
      }
      setKillPrompt(null);
      toastManager.add({
        type: "error",
        title: gt`Couldn't retire @${{ member: target.name }}`,
        description: message ?? gt`Try again.`,
      });
      return;
    }
    setKillPrompt(null);
    toastManager.add({
      type: "success",
      title: gt`Retired @${{ member: target.name }}`,
      description: result.value.message,
    });
  };

  const openBotWorkspace = useStableCallback((botId: BotId) => {
    void navigate({ to: "/bots/$botId", params: { botId } });
  });

  const renderCard = (member: AgySwarmMember) => {
    const focused = props.focusedMember === member.name;
    return (
      <MemberCard
        key={member.name}
        member={member}
        head={props.swarm.head}
        providers={providers}
        bee={beeFromMap(beeByName, member.name)}
        cue={memberCue(member, props.swarm.posts, opened, postBySeq)}
        snippet={memberSnippet(member, props.swarm.posts, postBySeq)}
        current={member.threadId === props.threadRef.threadId}
        focused={focused}
        expanded={isExpanded(member.name)}
        threadRef={scopeThreadRef(props.threadRef.environmentId, member.threadId)}
        swarmThreadRef={props.threadRef}
        canRetry={canRetry}
        canStop={canStop}
        canPause={canPause}
        canResume={canResume}
        canRedirect={canRedirect}
        canDiff={canDiff}
        canPreview={canPreview}
        canLand={canLand}
        canKill={canKill}
        retrying={retryingNames.has(member.name)}
        stopping={stoppingNames.has(member.name)}
        pausing={pausingNames.has(member.name)}
        onToggleExpanded={toggleExpanded}
        onRetry={onRetryMember}
        onStopTurn={onStopTurnMember}
        onTogglePause={onTogglePauseMember}
        onInspectDiff={onInspectDiffMember}
        onRequestKill={onRequestKillMember}
        onOpen={openMember}
        onOpenBotWorkspace={openBotWorkspace}
        onNavigateToBoardMember={props.onNavigateToBoardMember}
        onNavigateToGraphMember={props.onNavigateToGraphMember}
      />
    );
  };

  const unmergedWorktreeCount = props.swarm.members.filter(
    (member) =>
      member.state !== "killed" &&
      member.role !== "coordinator" &&
      member.workspace === "worktree" &&
      Boolean(member.branch) &&
      ((member.worktreeUnmergedCommits ?? 0) > 0 || member.worktreeDirty === true),
  ).length;

  const visibleLiveCount =
    groups.coordinators.length +
    groups.needsInput.length +
    groups.working.length +
    groups.standingBy.length;
  const shouldVirtualize = visibleLiveCount > VIRTUALIZE_MEMBERS_THRESHOLD;
  const virtualRows: VirtualMemberRow[] = [];
  if (shouldVirtualize) {
    const appendGroup = (
      key: string,
      label: ReactNode,
      items: ReadonlyArray<AgySwarmMember>,
      tone?: "warning" | "info",
    ) => {
      if (items.length === 0) return;
      virtualRows.push({ kind: "section", key: `sec:${key}`, label, count: items.length, tone });
      for (const item of items) {
        virtualRows.push({ kind: "member", key: `mem:${item.name}`, member: item });
      }
    };
    appendGroup("coordinators", <T>Coordinator</T>, groups.coordinators);
    appendGroup("needs-input", <T>Needs input</T>, groups.needsInput, "warning");
    appendGroup("working", <T>Working</T>, groups.working, "info");
    appendGroup("standing-by", <T>Standing by</T>, groups.standingBy);
    if (groups.retired.length > 0 && (retiredOpen || query.trim() !== "" || focusedIsRetired)) {
      appendGroup("retired", <T>Retired</T>, groups.retired);
    }
  }

  const empty =
    groups.coordinators.length +
      groups.needsInput.length +
      groups.working.length +
      groups.standingBy.length +
      groups.retired.length ===
    0;

  const filterChips: ReadonlyArray<MemberStateFilter> = [
    "all",
    ...(counts["needs-input"] > 0 ? (["needs-input"] as const) : []),
    ...(counts.working > 0 ? (["working"] as const) : []),
    ...(counts["standing-by"] > 0 ? (["standing-by"] as const) : []),
  ];

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex shrink-0 flex-col gap-2 border-b border-border/50 px-4 pt-3 pb-2">
        <InputGroup>
          <InputGroupAddon>
            <SearchIcon aria-hidden />
          </InputGroupAddon>
          <InputGroupInput
            type="search"
            value={query}
            placeholder={gt`Search members, models, paths`}
            aria-label={gt`Search members`}
            onChange={(event) => setQuery(event.currentTarget.value)}
            onKeyDown={(event) => {
              if (event.key !== "Escape" || !event.currentTarget.value) return;
              event.stopPropagation();
              setQuery("");
            }}
          />
        </InputGroup>
        <div className="flex flex-wrap items-center gap-1">
          {filterChips.map((chip) => {
            const active = stateFilter === chip;
            const chipCount = counts[chip];
            return (
              <button
                key={chip}
                type="button"
                aria-pressed={active}
                onClick={() => setStateFilter(chip)}
                className={cn(
                  "inline-flex h-6 shrink-0 cursor-pointer items-center gap-1.5 rounded-md border px-2 text-xs transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
                  active
                    ? "border-border bg-accent font-medium text-foreground"
                    : "border-transparent text-muted-foreground hover:bg-muted/60 hover:text-foreground",
                  chip === "needs-input" && !active && "text-warning-foreground",
                )}
              >
                {chip === "needs-input" ? <SwarmStateDot state="needs-input" /> : null}
                {chip === "working" ? <SwarmStateDot state="working" /> : null}
                <span>{resolve(STATE_FILTER_LABELS[chip])}</span>
                <span className="font-mono text-2xs tabular-nums opacity-75">{chipCount}</span>
              </button>
            );
          })}
          {unmergedWorktreeCount > 0 ? (
            <Button
              type="button"
              variant="outline"
              size="micro"
              className="ms-auto"
              data-testid="swarm-members-consolidate-button"
              onClick={() => setConsolidateOpen(true)}
            >
              <GitBranchIcon />
              <T>
                Consolidate (<Var>{unmergedWorktreeCount}</Var>)
              </T>
            </Button>
          ) : null}
          {props.focusedMember ? (
            <span
              className={cn(
                "inline-flex h-6 items-center gap-1 rounded-md border border-info/35 bg-info/10 ps-2 pe-1 font-mono text-2xs text-info-foreground",
                unmergedWorktreeCount === 0 && "ms-auto",
              )}
            >
              <span>@{props.focusedMember}</span>
              {props.onClearFocus ? (
                <button
                  type="button"
                  aria-label={gt`Clear focused member`}
                  onClick={props.onClearFocus}
                  className="grid size-4 cursor-pointer place-items-center rounded-xs hover:bg-info/20 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
                >
                  <XIcon className="size-3" />
                </button>
              ) : null}
            </span>
          ) : null}
        </div>
      </div>

      {empty ? (
        <Empty size="compact">
          <EmptyHeader>
            <EmptyTitle>
              <T>No matching members</T>
            </EmptyTitle>
          </EmptyHeader>
        </Empty>
      ) : shouldVirtualize ? (
        <div className="flex min-h-0 flex-1 flex-col" data-testid="swarm-members-virtualized">
          <LegendList<VirtualMemberRow>
            data={virtualRows}
            extraData={{ expandedNames, retryingNames, stoppingNames, pausingNames }}
            keyExtractor={(row) => row.key}
            estimatedItemSize={82}
            drawDistance={480}
            recycleItems={false}
            className="min-h-0 flex-1 overscroll-contain pb-3"
            renderItem={({ item }) =>
              item.kind === "section" ? (
                <div className="flex items-center gap-1.5 px-4 pt-3 pb-1 text-2xs font-semibold uppercase tracking-wider text-muted-foreground/80">
                  <span
                    className={cn(
                      item.tone === "warning" && "text-warning-foreground",
                      item.tone === "info" && "text-info-foreground",
                    )}
                  >
                    {item.label}
                  </span>
                  <span className="font-mono text-2xs font-normal tabular-nums text-muted-foreground/70">
                    {item.count}
                  </span>
                </div>
              ) : (
                <ul className="list-none">{renderCard(item.member)}</ul>
              )
            }
          />
        </div>
      ) : (
        <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain pb-3">
          {groups.coordinators.length > 0 ? (
            <MemberSection label={<T>Coordinator</T>} count={groups.coordinators.length}>
              {groups.coordinators.map(renderCard)}
            </MemberSection>
          ) : null}
          {groups.needsInput.length > 0 ? (
            <MemberSection
              label={<T>Needs input</T>}
              count={groups.needsInput.length}
              tone="warning"
            >
              {groups.needsInput.map(renderCard)}
            </MemberSection>
          ) : null}
          {groups.working.length > 0 ? (
            <MemberSection label={<T>Working</T>} count={groups.working.length} tone="info">
              {groups.working.map(renderCard)}
            </MemberSection>
          ) : null}
          {groups.standingBy.length > 0 ? (
            <MemberSection label={<T>Standing by</T>} count={groups.standingBy.length}>
              {groups.standingBy.map(renderCard)}
            </MemberSection>
          ) : null}
          {groups.retired.length > 0 ? (
            <section className="flex flex-col px-3 pt-2">
              <CollapsibleSectionHeader
                variant="panel"
                expanded={retiredOpen || query.trim() !== "" || focusedIsRetired}
                onClick={() => setRetiredOpen((open) => !open)}
                accessory={
                  <span className="font-mono text-xs tabular-nums text-muted-foreground/70">
                    {groups.retired.length}
                  </span>
                }
              >
                <T>Retired</T>
              </CollapsibleSectionHeader>
              {retiredOpen || query.trim() !== "" || focusedIsRetired ? (
                <ul className="-mx-3 flex flex-col">{groups.retired.map(renderCard)}</ul>
              ) : null}
            </section>
          ) : null}
        </div>
      )}

      <AlertDialog
        open={killPrompt !== null}
        onOpenChange={(nextOpen) => {
          if (!nextOpen && !killPrompt?.pending) setKillPrompt(null);
        }}
      >
        <AlertDialogPopup>
          <AlertDialogHeader>
            <AlertDialogTitle>
              {killPrompt?.dirtyReason ? (
                <T>
                  Discard uncommitted changes for @<Var>{killPrompt.member.name}</Var>?
                </T>
              ) : (
                <T>
                  Retire @<Var>{killPrompt?.member.name ?? ""}</Var>?
                </T>
              )}
            </AlertDialogTitle>
            <AlertDialogDescription>
              {killPrompt?.dirtyReason ? (
                killPrompt.dirtyReason
              ) : killPrompt?.member.workspace === "worktree" ? (
                <T>This stops the worker permanently and removes its isolated worktree if clean.</T>
              ) : (
                <T>This stops the worker permanently. Its conversation history stays readable.</T>
              )}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogClose render={<Button variant="ghost" disabled={killPrompt?.pending} />}>
              <T>Cancel</T>
            </AlertDialogClose>
            {killPrompt?.dirtyReason ? (
              <Button
                variant="destructive"
                disabled={killPrompt.pending}
                onClick={() => void handleConfirmKill(true)}
              >
                {killPrompt.pending ? <T>Retiring…</T> : <T>Force retire & discard</T>}
              </Button>
            ) : (
              <Button
                variant="destructive"
                disabled={killPrompt?.pending}
                onClick={() => void handleConfirmKill(false)}
              >
                {killPrompt?.pending ? <T>Retiring…</T> : <T>Retire worker</T>}
              </Button>
            )}
          </AlertDialogFooter>
        </AlertDialogPopup>
      </AlertDialog>

      <SwarmWorktreeDiffDrawer
        open={diffMemberName !== null}
        onOpenChange={(nextOpen) => {
          if (!nextOpen) setDiffMemberName(null);
        }}
        threadRef={props.threadRef}
        memberName={diffMemberName}
      />

      <SwarmConsolidateWorktreesDrawer
        open={consolidateOpen}
        onOpenChange={setConsolidateOpen}
        swarm={props.swarm}
        threadRef={props.threadRef}
      />
    </div>
  );
}
