import { useAtomValue } from "@effect/atom-react";
import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { sideThreadOpenIntentOf } from "@t3tools/client-runtime/side-thread";
import { resolveProviderInstanceDisplayName } from "@t3tools/client-runtime/state/provider-instance-display";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import type {
  AgySwarmMember,
  AgySwarmSnapshot,
  ScopedThreadRef,
  ServerProvider,
} from "@t3tools/contracts";
import { useNavigate } from "@tanstack/react-router";
import {
  ChevronDownIcon,
  CopyIcon,
  ExternalLinkIcon,
  FileTextIcon,
  FolderIcon,
  GitBranchIcon,
  HashIcon,
  MessageSquareIcon,
  NetworkIcon,
  PlayIcon,
  RotateCwIcon,
  SearchIcon,
  SlidersHorizontalIcon,
  Trash2Icon,
  XIcon,
} from "lucide-react";
import { msg, T, useGT, useMessages, Var } from "gt-react";
import { type ReactNode, useEffect, useRef, useState } from "react";

import { openSideThread } from "~/lib/sideChatPane";
import { cn, isMacPlatform } from "~/lib/utils";
import { agySwarmEnvironment } from "~/state/agySwarm";
import { useEnvironmentProviders } from "~/state/environments";
import { EMPTY_SERVER_PROVIDERS } from "~/state/server";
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
import { CollapsibleSectionHeader } from "../ui/collapsible-section-header";
import { Empty, EmptyHeader, EmptyTitle } from "../ui/empty";
import { InputGroup, InputGroupAddon, InputGroupInput } from "../ui/input-group";
import { MiddleTruncate } from "../ui/middle-truncate";
import { Spinner } from "../ui/spinner";
import { toastManager } from "../ui/toast";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import { MEMBER_STATE_TEXT, SwarmAvatar, SwarmStateDot, useMemberStateLabel } from "./SwarmAvatar";
import { SwarmMemberModelControls } from "./SwarmMemberModelControls";
import {
  formatTokenCount,
  isDirtyWorktreeKillError,
  memberBee,
  memberCue,
  memberSnippet,
  type BeeColors,
  type BeeCue,
} from "./swarmBoard.logic";
import {
  groupMembersByPriority,
  memberContextUsage,
  memberUnreadCount,
  type MemberStateFilter,
} from "./swarmTabs.logic";

const STATE_FILTER_LABELS: Record<MemberStateFilter, string> = {
  all: msg("All", { $context: "swarm members state filter" }),
  "needs-input": msg("Needs input", { $context: "swarm members state filter" }),
  working: msg("Working", { $context: "swarm members state filter" }),
  "standing-by": msg("Standing by", { $context: "swarm members state filter" }),
};

const CONTEXT_TONE_BAR: Record<"normal" | "warning" | "danger", string> = {
  normal: "bg-foreground/55",
  warning: "bg-warning",
  danger: "bg-destructive",
};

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
              {gt("Context: {used} / {max} ({percent}%)", {
                used: formatTokenCount(usage.used),
                max: formatTokenCount(usage.max),
                percent: usage.percent,
              })}
            </span>
          ) : null}
          {metrics && metrics.turns > 0 ? (
            <span>
              {gt("{count, plural, one {{count} turn} other {{count} turns}}", {
                count: metrics.turns,
              })}
            </span>
          ) : null}
          {metrics && metrics.totalTokens > 0 ? (
            <span>
              {gt("Input: {input} · Output: {output}", {
                input: formatTokenCount(metrics.inputTokens),
                output: formatTokenCount(metrics.outputTokens),
              })}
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
  threadRef: ScopedThreadRef;
  modelControlsOpen: boolean;
  onToggleModelControls: () => void;
  canRetry: boolean;
  canKill: boolean;
  retrying: boolean;
  onRetry: (member: AgySwarmMember) => void;
  onRequestKill: (member: AgySwarmMember) => void;
  onOpen: (member: AgySwarmMember, intent: "primary" | "alternate") => void;
  onNavigateToBoardMember?: ((name: string) => void) | undefined;
  onNavigateToGraphMember?: ((name: string) => void) | undefined;
}) {
  const gt = useGT();
  const [briefExpanded, setBriefExpanded] = useState(false);
  const { member } = props;
  const live = member.state !== "killed";
  const showRetry =
    live && props.canRetry && (member.state === "stopped" || member.state === "waiting");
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
        {live ? (
          <Button
            variant={props.modelControlsOpen ? "secondary" : "ghost-muted"}
            size="micro"
            aria-expanded={props.modelControlsOpen}
            onClick={props.onToggleModelControls}
          >
            <SlidersHorizontalIcon />
            <T>Model</T>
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
                {gt("{count, plural, one {{count} turn} other {{count} turns}}", {
                  count: member.metrics.turns,
                })}
              </span>
              {member.metrics.totalTokens > 0 ? (
                <span>
                  {gt("In {input} · Out {output}", {
                    input: formatTokenCount(member.metrics.inputTokens),
                    output: formatTokenCount(member.metrics.outputTokens),
                  })}
                </span>
              ) : null}
              {member.metrics.cachedInputTokens > 0 && member.metrics.inputTokens > 0 ? (
                <span>
                  {gt("Cached {percent}%", {
                    percent: Math.min(
                      100,
                      Math.round(
                        (member.metrics.cachedInputTokens / member.metrics.inputTokens) * 100,
                      ),
                    ),
                  })}
                </span>
              ) : null}
              {member.metrics.reasoningTokens > 0 ? (
                <span>
                  {gt("Reasoning {tokens}", {
                    tokens: formatTokenCount(member.metrics.reasoningTokens),
                  })}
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
              Added by <Var>{member.addedBy === "user" ? gt("You") : `@${member.addedBy}`}</Var>
            </T>
          </span>
        ) : null}
        <span className="font-mono tabular-nums">
          {gt("Last read #{seq}", { seq: member.lastReadSeq })}
          {unread > 0 ? (
            <span className="ms-1 text-info-foreground">
              {gt("({count} behind)", { count: unread })}
            </span>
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
                        aria-label={gt("Copy worktree path")}
                        onClick={() =>
                          copyText(
                            member.worktreePath!,
                            gt("Copied worktree path"),
                            gt("Couldn't copy path"),
                          )
                        }
                      />
                    }
                  >
                    <CopyIcon />
                  </TooltipTrigger>
                  <TooltipPopup>{gt("Copy worktree path")}</TooltipPopup>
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
                      aria-label={gt("Copy scratch directory")}
                      onClick={() =>
                        copyText(
                          member.scratchDir!,
                          gt("Copied scratch directory"),
                          gt("Couldn't copy path"),
                        )
                      }
                    />
                  }
                >
                  <CopyIcon />
                </TooltipTrigger>
                <TooltipPopup>{gt("Copy scratch directory")}</TooltipPopup>
              </Tooltip>
            </div>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}

function MemberCard(props: {
  member: AgySwarmMember;
  head: number;
  providers: ReadonlyArray<ServerProvider>;
  bee: BeeColors;
  cue: BeeCue | undefined;
  snippet: string;
  current: boolean;
  focused: boolean;
  expanded: boolean;
  modelControlsOpen: boolean;
  threadRef: ScopedThreadRef;
  canRetry: boolean;
  canKill: boolean;
  retrying: boolean;
  onToggleExpanded: () => void;
  onToggleModelControls: () => void;
  onRetry: (member: AgySwarmMember) => void;
  onRequestKill: (member: AgySwarmMember) => void;
  onOpen: (member: AgySwarmMember, intent: "primary" | "alternate") => void;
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
          <SwarmAvatar
            bee={props.bee}
            cue={props.cue}
            working={member.state === "working"}
            sleeping={member.state === "waiting" || member.state === "stopped"}
            className="mt-0.5"
          />
          <div className="flex min-w-0 flex-1 flex-col gap-1">
            <div className="flex min-w-0 items-center gap-1.5">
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
                  <T>Worktree</T>
                </Badge>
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
                        {gt("View @{member} posts on board", { member: member.name })}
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
                            ? gt("Collapse details for {member}", { member: member.name })
                            : gt("Inspect {member}", { member: member.name })
                        }
                        onClick={props.onToggleExpanded}
                      />
                    }
                  >
                    <ChevronDownIcon
                      className={cn("transition-transform", props.expanded && "rotate-180")}
                    />
                  </TooltipTrigger>
                  <TooltipPopup>
                    {props.expanded ? gt("Hide details") : gt("Inspect details")}
                  </TooltipPopup>
                </Tooltip>
              </div>
            </div>

            <div className="flex min-w-0 items-center gap-2 text-xs text-muted-foreground">
              <div className="flex min-w-0 flex-1 items-center gap-1.5">
                {showLiveActivitySpinner ? <Spinner size="xs" tone="muted" /> : null}
                <span className="min-w-0 truncate">
                  {props.snippet ||
                    (unread > 0
                      ? gt("{count} unread on board", { count: unread })
                      : gt("Standing by"))}
                </span>
              </div>
              <div className="flex shrink-0 items-center gap-2">
                {modelLabel ? (
                  live ? (
                    <Tooltip>
                      <TooltipTrigger
                        render={
                          <button
                            type="button"
                            aria-expanded={props.modelControlsOpen}
                            onClick={props.onToggleModelControls}
                            className={cn(
                              "inline-flex max-w-[9.5rem] cursor-pointer items-center gap-1 rounded-sm border px-1.5 py-0.5 font-mono text-2xs transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
                              props.modelControlsOpen
                                ? "border-border bg-accent text-foreground"
                                : "border-border/60 bg-background/60 text-muted-foreground hover:border-border hover:text-foreground",
                            )}
                          />
                        }
                      >
                        {provider ? (
                          <ProviderInstanceIcon
                            driverKind={provider.driver}
                            displayName={resolveProviderInstanceDisplayName(provider)}
                            acpRegistryIconUrl={provider.iconUrl}
                            size="compact"
                            iconClassName="size-3 shrink-0"
                          />
                        ) : null}
                        <span className="truncate">{modelLabel}</span>
                      </TooltipTrigger>
                      <TooltipPopup>{gt("Change model or effort")}</TooltipPopup>
                    </Tooltip>
                  ) : (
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
                  )
                ) : null}
                <ContextHairlineGauge member={member} />
              </div>
            </div>
          </div>
        </div>

        {live && props.modelControlsOpen ? (
          <div className="border-t border-border/45 bg-muted/15 px-3 py-2">
            <SwarmMemberModelControls
              threadRef={props.threadRef}
              memberName={member.name}
              fallbackModel={member.model}
            />
          </div>
        ) : null}

        {props.expanded ? (
          <MemberInspector
            member={member}
            head={props.head}
            current={props.current}
            threadRef={props.threadRef}
            modelControlsOpen={props.modelControlsOpen}
            onToggleModelControls={props.onToggleModelControls}
            canRetry={props.canRetry}
            canKill={props.canKill}
            retrying={props.retrying}
            onRetry={props.onRetry}
            onRequestKill={props.onRequestKill}
            onOpen={props.onOpen}
            onNavigateToBoardMember={props.onNavigateToBoardMember}
            onNavigateToGraphMember={props.onNavigateToGraphMember}
          />
        ) : null}
      </div>
    </li>
  );
}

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
  const m = useMessages();
  const resolve = useMessages();
  const navigate = useNavigate();
  const [query, setQuery] = useState("");
  const [stateFilter, setStateFilter] = useState<MemberStateFilter>("all");
  const [retiredOpen, setRetiredOpen] = useState(false);
  const [expandedNames, setExpandedNames] = useState<ReadonlySet<string>>(() => new Set());
  const [dismissedFocusNames, setDismissedFocusNames] = useState<ReadonlySet<string>>(
    () => new Set(),
  );
  const [modelControlsNames, setModelControlsNames] = useState<ReadonlySet<string>>(
    () => new Set(),
  );
  const [retryingNames, setRetryingNames] = useState<ReadonlySet<string>>(() => new Set());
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
  const retryMember = useOrchestrationCommand(agySwarmEnvironment.retry, {
    label: "retry swarm member",
  });
  const killMember = useOrchestrationCommand(agySwarmEnvironment.kill, {
    label: "retire swarm worker",
  });

  // Only joins and posts that land while this tab is open animate a bee.
  const [opened] = useState(() => ({
    seq: props.swarm.head,
    names: new Set(props.swarm.members.map((member) => member.name)),
  }));

  const counts = {
    all: props.swarm.members.filter((member) => member.state !== "killed").length,
    "needs-input": props.swarm.members.filter((member) => member.state === "needs-input").length,
    working: props.swarm.members.filter((member) => member.state === "working").length,
    "standing-by": props.swarm.members.filter(
      (member) => member.state === "waiting" || member.state === "stopped",
    ).length,
  };

  const groups = groupMembersByPriority(props.swarm.members, query, stateFilter);
  const focusedIsRetired =
    props.focusedMember != null &&
    groups.retired.some((member) => member.name === props.focusedMember);

  const openMember = (member: AgySwarmMember, intent: "primary" | "alternate") =>
    openSideThread({
      threadRef: scopeThreadRef(props.threadRef.environmentId, member.threadId),
      panelRef: props.threadRef,
      intent,
      navigate: (target) =>
        void navigate({ to: "/$environmentId/$threadId", params: buildThreadRouteParams(target) }),
    });

  const isExpanded = (name: string) =>
    expandedNames.has(name) || (props.focusedMember === name && !dismissedFocusNames.has(name));

  const toggleExpanded = (name: string) => {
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
  };

  const toggleModelControls = (name: string) => {
    setModelControlsNames((current) => {
      const next = new Set(current);
      if (!next.delete(name)) next.add(name);
      return next;
    });
  };

  const handleRetry = async (member: AgySwarmMember) => {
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
        title: gt("Couldn't wake @{member}", { member: member.name }),
        description: thrownErrorMessage(squashAtomCommandFailure(result), m) ?? gt("Try again."),
      });
      return;
    }
    toastManager.add({
      type: "success",
      title: gt("Woke @{member}", { member: member.name }),
      description: result.value.message,
    });
  };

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
      const message = thrownErrorMessage(squashAtomCommandFailure(result), m);
      if (!force && isDirtyWorktreeKillError(message)) {
        setKillPrompt({
          member: target,
          dirtyReason: message ?? gt("This worktree has uncommitted changes."),
          pending: false,
        });
        return;
      }
      setKillPrompt(null);
      toastManager.add({
        type: "error",
        title: gt("Couldn't retire @{member}", { member: target.name }),
        description: message ?? gt("Try again."),
      });
      return;
    }
    setKillPrompt(null);
    toastManager.add({
      type: "success",
      title: gt("Retired @{member}", { member: target.name }),
      description: result.value.message,
    });
  };

  const renderCard = (member: AgySwarmMember) => {
    const focused = props.focusedMember === member.name;
    return (
      <MemberCard
        key={member.name}
        member={member}
        head={props.swarm.head}
        providers={providers}
        bee={memberBee(props.swarm.members, member.name)}
        cue={memberCue(member, props.swarm.posts, opened)}
        snippet={memberSnippet(member, props.swarm.posts)}
        current={member.threadId === props.threadRef.threadId}
        focused={focused}
        expanded={isExpanded(member.name)}
        modelControlsOpen={modelControlsNames.has(member.name)}
        threadRef={scopeThreadRef(props.threadRef.environmentId, member.threadId)}
        canRetry={canRetry}
        canKill={canKill}
        retrying={retryingNames.has(member.name)}
        onToggleExpanded={() => toggleExpanded(member.name)}
        onToggleModelControls={() => toggleModelControls(member.name)}
        onRetry={(target) => void handleRetry(target)}
        onRequestKill={(target) =>
          setKillPrompt({ member: target, dirtyReason: null, pending: false })
        }
        onOpen={openMember}
        onNavigateToBoardMember={props.onNavigateToBoardMember}
        onNavigateToGraphMember={props.onNavigateToGraphMember}
      />
    );
  };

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
            placeholder={gt("Search members, models, paths")}
            aria-label={gt("Search members")}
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
          {props.focusedMember ? (
            <span className="ms-auto inline-flex h-6 items-center gap-1 rounded-md border border-info/35 bg-info/10 ps-2 pe-1 font-mono text-2xs text-info-foreground">
              <span>@{props.focusedMember}</span>
              {props.onClearFocus ? (
                <button
                  type="button"
                  aria-label={gt("Clear focused member")}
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
    </div>
  );
}
