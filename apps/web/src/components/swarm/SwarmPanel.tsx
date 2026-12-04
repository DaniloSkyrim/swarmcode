import { useAtomValue } from "@effect/atom-react";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import type {
  AgySwarmKind,
  AgySwarmMember,
  AgySwarmMetrics,
  EnvironmentId,
  ScopedThreadRef,
} from "@t3tools/contracts";
import type { TimestampFormat } from "@t3tools/contracts/settings";
import { useNavigate } from "@tanstack/react-router";
import { CheckIcon, UserPlusIcon } from "lucide-react";
import { msg, T, useGT, useMessages, Var, plural, part, type Msg } from "gt-react";
import { type KeyboardEvent, memo, useId, useState } from "react";

import { useClientSettings } from "~/hooks/useSettings";
import { useStableCallback } from "~/hooks/useStableCallback";
import { shortcutLabelForCommand } from "~/keybindings";
import { openSideThread } from "~/lib/sideChatPane";
import { cn } from "~/lib/utils";
import { agySwarmEnvironment, useAgySwarm } from "~/state/agySwarm";
import { primaryServerKeybindingsAtom } from "~/state/server";
import { buildThreadRouteParams } from "~/threadRoutes";
import { formatShortTimestamp } from "~/timestampFormat";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Empty, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from "../ui/empty";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import { SwarmAddWorkerDialog } from "./SwarmAddWorkerDialog";
import { SwarmStateDot } from "./SwarmAvatar";
import { SwarmBoard } from "./SwarmBoard";
import { SwarmGraph } from "./SwarmGraph";
import { SwarmMembers } from "./SwarmMembers";
import { SwarmOverview } from "./SwarmOverview";
import { SwarmcodeBeeIcon } from "./SwarmcodeMascotBee";
import {
  areSwarmMetricsEqual,
  boostRoundProgress,
  firstUnreadSeq,
  formatElapsedShort,
  formatTokenCount,
  latestSwarmTimestamp,
  milestoneProgress,
  nextNeedsInputMember,
  NO_POST_FILTER,
  type PostFilter,
} from "./swarmBoard.logic";

const VIEW_LABELS = {
  overview: msg({ context: "swarm tab, the coordinator's plan" })`Overview`,
  board: msg({ context: "swarm tab, the message board" })`Board`,
  members: msg({ context: "swarm tab" })`Members`,
  graph: msg({ context: "swarm tab, who mentioned whom" })`Graph`,
} as const;
type SwarmView = keyof typeof VIEW_LABELS;

const KIND_LABELS: Partial<Record<AgySwarmKind, string | Msg>> = {
  boost: msg({ context: "swarm kind badge" })`Boost`,
  teamwork: msg({ context: "swarm kind badge" })`Teamwork`,
};

const MAX_REMEMBERED_VIEWS = 200;

// The panel unmounts while a member's thread tab is open, so closing that tab would reset it.
const lastViewByThread = new Map<string, SwarmView>();

function rememberView(viewKey: string, view: SwarmView) {
  lastViewByThread.delete(viewKey);
  if (view === "overview") return;
  lastViewByThread.set(viewKey, view);
  if (lastViewByThread.size > MAX_REMEMBERED_VIEWS) {
    const oldest = lastViewByThread.keys().next().value;
    if (oldest !== undefined) lastViewByThread.delete(oldest);
  }
}

interface PanelFocusState {
  readonly key: string;
  readonly focusedMember: string | null;
  readonly focusedSeq: number | null;
  readonly focusedChannel: string | null;
}

const SwarmStatusPill = memo(function SwarmStatusPill(props: {
  done: boolean;
  createdAt: string;
  elapsed: string;
  workingCount: number;
  timestampFormat: TimestampFormat;
}) {
  const gt = useGT();
  const startedLabel = formatShortTimestamp(props.createdAt, props.timestampFormat);
  const pill = props.done ? (
    <span className="inline-flex h-5.5 shrink-0 items-center gap-1 rounded-full border border-success/25 bg-success/10 px-2 text-2xs font-medium text-success-foreground">
      <CheckIcon aria-hidden className="size-3" />
      <T>Done</T>
    </span>
  ) : (
    <span className="inline-flex h-5.5 shrink-0 items-center gap-1.5 rounded-full border border-border/70 bg-card/80 px-2 text-2xs font-medium text-foreground">
      <span aria-hidden className="size-1.5 rounded-full bg-success" />
      <T>Live</T>
    </span>
  );

  return (
    <Tooltip>
      <TooltipTrigger render={pill} />
      <TooltipPopup>
        <div className="flex flex-col gap-0.5 text-xs tabular-nums">
          <span>
            {props.done
              ? gt`Finished`
              : props.workingCount > 0
                ? gt`${plural({ count: props.workingCount }, { one: part`${{ count: props.workingCount }} worker active`, other: part`${{ count: props.workingCount }} workers active` })}`
                : gt`Swarm live`}
          </span>
          {startedLabel ? (
            <span className="text-muted-foreground">{gt`Started ${{ time: startedLabel }}`}</span>
          ) : null}
          {props.elapsed ? (
            <span className="text-muted-foreground">
              {gt`Elapsed: ${{ elapsed: props.elapsed }}`}
            </span>
          ) : null}
        </div>
      </TooltipPopup>
    </Tooltip>
  );
});

const SwarmMetricsSummary = memo(
  function SwarmMetricsSummary(props: { metrics: AgySwarmMetrics | undefined; elapsed: string }) {
    const gt = useGT();
    const { metrics, elapsed } = props;
    const hasMetrics = metrics !== undefined && (metrics.turns > 0 || metrics.totalTokens > 0);
    if (!hasMetrics && !elapsed) return null;
    const tokensText = metrics ? formatTokenCount(metrics.totalTokens) : "";
    return (
      <Tooltip>
        <TooltipTrigger
          render={
            <span className="shrink-0 font-mono text-2xs tabular-nums text-muted-foreground/85" />
          }
        >
          {hasMetrics ? (
            metrics.totalTokens > 0 ? (
              <T>
                <Var>{metrics.turns}</Var>t · <Var>{tokensText}</Var>
              </T>
            ) : (
              <T>
                <Var>{metrics.turns}</Var>t
              </T>
            )
          ) : (
            elapsed
          )}
        </TooltipTrigger>
        <TooltipPopup>
          <div className="flex flex-col gap-0.5 text-xs tabular-nums">
            {hasMetrics ? (
              <>
                <span>
                  {gt`${plural({ count: metrics.turns }, { one: part`${{ count: metrics.turns }} turn`, other: part`${{ count: metrics.turns }} turns` })}`}
                </span>
                {metrics.totalTokens > 0 ? (
                  <>
                    <span>
                      {gt`Total: ${{ tokens: metrics.totalTokens.toLocaleString() }} tokens`}
                    </span>
                    <span>
                      {gt`Input: ${{ input: formatTokenCount(metrics.inputTokens) }} · Output: ${{ output: formatTokenCount(metrics.outputTokens) }}`}
                    </span>
                    {metrics.cachedInputTokens > 0 && metrics.inputTokens > 0 ? (
                      <span>
                        {gt`Uncached input: ${{
                          uncached: formatTokenCount(
                            Math.max(0, metrics.inputTokens - metrics.cachedInputTokens),
                          ),
                        }} · Cached: ${{ cached: formatTokenCount(metrics.cachedInputTokens) }} (${{
                          percent: Math.min(
                            100,
                            Math.round((metrics.cachedInputTokens / metrics.inputTokens) * 100),
                          ),
                        }}%)`}
                      </span>
                    ) : null}
                    {metrics.reasoningTokens > 0 ? (
                      <span>
                        {gt`Reasoning: ${{ reasoning: formatTokenCount(metrics.reasoningTokens) }} (included in output)`}
                      </span>
                    ) : null}
                  </>
                ) : null}
              </>
            ) : null}
            {elapsed ? (
              <span className="text-muted-foreground">{gt`Elapsed: ${{ elapsed }}`}</span>
            ) : null}
          </div>
        </TooltipPopup>
      </Tooltip>
    );
  },
  (previous, next) =>
    previous.elapsed === next.elapsed && areSwarmMetricsEqual(previous.metrics, next.metrics),
);

export function SwarmPanel(props: { threadRef: ScopedThreadRef; environmentId: EnvironmentId }) {
  const gt = useGT();
  const resolve = useMessages();
  const navigate = useNavigate();
  const idBase = useId();
  const timestampFormat = useClientSettings((settings) => settings.timestampFormat);
  const viewKey = `${props.environmentId}:${props.threadRef.threadId}`;
  const [viewState, setViewState] = useState<{ key: string; view: SwarmView } | null>(null);
  const selectedView =
    viewState?.key === viewKey ? viewState.view : (lastViewByThread.get(viewKey) ?? "overview");
  // Kept here so a search or filter survives a visit to another tab.
  const [filter, setFilter] = useState<PostFilter>(NO_POST_FILTER);
  const [follow, setFollow] = useState(true);
  const [addWorkerOpen, setAddWorkerOpen] = useState(false);
  const [boardSeenState, setBoardSeenState] = useState<{ key: string; head: number } | null>(null);
  const [focusState, setFocusState] = useState<PanelFocusState | null>(null);
  const keybindings = useAtomValue(primaryServerKeybindingsAtom);
  const canAddWorker = useAtomValue(agySwarmEnvironment.add.permissionAtom(props.environmentId));
  const { swarm, loaded, error } = useAgySwarm(props.environmentId, props.threadRef.threadId);

  const setView = (next: SwarmView) => {
    if (swarm !== null && (next === "board" || selectedView === "board")) {
      setBoardSeenState({ key: viewKey, head: swarm.head });
    }
    rememberView(viewKey, next);
    setViewState({ key: viewKey, view: next });
  };

  const clearFocus = useStableCallback(() => {
    setFocusState({
      key: viewKey,
      focusedMember: null,
      focusedSeq: null,
      focusedChannel: null,
    });
  });

  const navigateToMember = useStableCallback((memberName: string) => {
    setFocusState({
      key: viewKey,
      focusedMember: memberName,
      focusedSeq: null,
      focusedChannel: null,
    });
    setView("members");
  });

  const navigateToBoardMember = useStableCallback((memberName: string) => {
    setFilter({ ...NO_POST_FILTER, member: memberName });
    setFocusState({
      key: viewKey,
      focusedMember: null,
      focusedSeq: null,
      focusedChannel: null,
    });
    setView("board");
  });

  const navigateToBoardSeq = useStableCallback((seq: number, channel?: string) => {
    setFilter(channel ? { ...NO_POST_FILTER, channel } : NO_POST_FILTER);
    setFollow(false);
    setFocusState({
      key: viewKey,
      focusedMember: null,
      focusedSeq: seq,
      focusedChannel: channel ?? null,
    });
    setView("board");
  });

  const navigateToBoardChannel = useStableCallback((channel: string) => {
    setFilter({ ...NO_POST_FILTER, channel });
    setFocusState({
      key: viewKey,
      focusedMember: null,
      focusedSeq: null,
      focusedChannel: channel,
    });
    setView("board");
  });

  const navigateToGraph = useStableCallback((memberName?: string) => {
    setFocusState({
      key: viewKey,
      focusedMember: memberName ?? null,
      focusedSeq: null,
      focusedChannel: null,
    });
    setView("graph");
  });

  const navigateToGraphMember = useStableCallback((memberName: string) => {
    navigateToGraph(memberName);
  });

  const openMember = useStableCallback(
    (member: AgySwarmMember, intent: "primary" | "alternate" = "primary") => {
      openSideThread({
        threadRef: scopeThreadRef(props.environmentId, member.threadId),
        panelRef: props.threadRef,
        intent,
        navigate: (next) =>
          void navigate({ to: "/$environmentId/$threadId", params: buildThreadRouteParams(next) }),
      });
    },
  );

  if (swarm === null) {
    if (!loaded && error === null) return null;
    return (
      <Empty size="compact">
        <EmptyHeader>
          <EmptyMedia variant="icon">
            <SwarmcodeBeeIcon />
          </EmptyMedia>
          <EmptyTitle>
            {error === null ? gt`No swarm in this conversation` : gt`Couldn't load the swarm`}
          </EmptyTitle>
          <EmptyDescription>
            {error ?? (
              <T>
                Start one with /swarm, /boost or /teamwork. The board appears here once the
                coordinator creates it.
              </T>
            )}
          </EmptyDescription>
        </EmptyHeader>
      </Empty>
    );
  }

  const activeFocus = focusState?.key === viewKey ? focusState : null;
  const focusedMember = activeFocus?.focusedMember ?? null;
  const focusedSeq = activeFocus?.focusedSeq ?? null;
  const focusedChannel = activeFocus?.focusedChannel ?? null;

  const milestones = milestoneProgress(swarm.plan);
  const rounds = boostRoundProgress(swarm.plan);
  const overviewCount =
    milestones !== null
      ? `${milestones.passed}/${milestones.total}`
      : rounds !== null
        ? String(rounds.total)
        : null;
  const waitingInput: AgySwarmMember[] = [];
  let workingCount = 0;
  let liveCount = 0;
  for (const member of swarm.members) {
    if (member.state !== "killed") liveCount += 1;
    if (member.state === "working") workingCount += 1;
    else if (member.state === "needs-input") waitingInput.push(member);
  }
  const elapsed = formatElapsedShort(swarm.createdAt, latestSwarmTimestamp(swarm));
  const jumpShortcut = shortcutLabelForCommand(keybindings, "swarm.jumpNeedsInput");
  const kindLabel = KIND_LABELS[swarm.kind];
  const handleJumpNeedsInput = () => {
    const target =
      nextNeedsInputMember(swarm.members, props.threadRef.threadId) ?? waitingInput[0] ?? null;
    if (target === null) return;
    openMember(target, "primary");
  };

  const views: ReadonlyArray<{ key: SwarmView; count: string | number | null }> = [
    { key: "overview", count: overviewCount },
    { key: "board", count: swarm.head },
    { key: "members", count: liveCount },
    { key: "graph", count: null },
  ];
  const view = views.some((entry) => entry.key === selectedView) ? selectedView : "overview";
  const hasUnreadBoard =
    view !== "board" &&
    (boardSeenState?.key === viewKey
      ? swarm.head > boardSeenState.head
      : firstUnreadSeq(swarm, props.threadRef.threadId) !== null);

  const onTabKeyDown = (event: KeyboardEvent<HTMLButtonElement>) => {
    const step = event.key === "ArrowRight" ? 1 : event.key === "ArrowLeft" ? -1 : 0;
    if (step === 0) return;
    event.preventDefault();
    const index = views.findIndex((entry) => entry.key === view);
    const next = views[(index + step + views.length) % views.length]!.key;
    setView(next);
    event.currentTarget.parentElement
      ?.querySelector<HTMLButtonElement>(`[data-view="${next}"]`)
      ?.focus();
  };

  return (
    <div className="@container/swarm-panel flex min-h-0 flex-1 flex-col" data-testid="swarm-panel">
      <header className="shrink-0 border-b border-border/60 px-4 pt-3">
        <div className="flex min-h-6 items-center gap-2">
          <div className="flex min-w-0 flex-1 items-center gap-2">
            <SwarmcodeBeeIcon aria-hidden className="size-4 shrink-0" />
            <h2 className="min-w-0 truncate text-sm font-semibold tracking-tight text-foreground">
              {swarm.title}
            </h2>
            {kindLabel ? (
              <Badge variant="secondary" size="sm">
                {resolve(kindLabel)}
              </Badge>
            ) : null}
          </div>
          <div className="flex shrink-0 items-center gap-1.5">
            {waitingInput.length > 0 ? (
              <Tooltip>
                <TooltipTrigger
                  render={
                    <Badge
                      variant="warning"
                      size="sm"
                      render={<button type="button" onClick={handleJumpNeedsInput} />}
                    />
                  }
                >
                  <SwarmStateDot state="needs-input" />
                  {gt`${plural({ count: waitingInput.length }, { one: part`${{ count: waitingInput.length }} needs input`, other: part`${{ count: waitingInput.length }} need input` })}`}
                </TooltipTrigger>
                <TooltipPopup>
                  {jumpShortcut
                    ? gt`Jump to member awaiting input (${{ shortcut: jumpShortcut }})`
                    : gt`Jump to member awaiting input`}
                </TooltipPopup>
              </Tooltip>
            ) : null}
            <SwarmStatusPill
              done={swarm.doneAt !== null}
              createdAt={swarm.createdAt}
              elapsed={elapsed}
              workingCount={workingCount}
              timestampFormat={timestampFormat}
            />
            {canAddWorker ? (
              <Tooltip>
                <TooltipTrigger
                  render={
                    <Button
                      variant="ghost"
                      size="icon-xs"
                      aria-label={gt`Add worker`}
                      onClick={() => setAddWorkerOpen(true)}
                    />
                  }
                >
                  <UserPlusIcon />
                </TooltipTrigger>
                <TooltipPopup>{gt`Add worker`}</TooltipPopup>
              </Tooltip>
            ) : null}
          </div>
        </div>

        <div className="-mb-px mt-1.5 flex items-center justify-between gap-3">
          <div
            role="tablist"
            aria-label={gt`Swarm views`}
            className="flex min-w-0 items-center gap-4 overflow-x-auto"
          >
            {views.map((entry) => {
              const selected = entry.key === view;
              const showUnreadDot = entry.key === "board" && hasUnreadBoard;
              return (
                <button
                  key={entry.key}
                  type="button"
                  role="tab"
                  id={`${idBase}-tab-${entry.key}`}
                  aria-selected={selected}
                  aria-controls={`${idBase}-view`}
                  tabIndex={selected ? 0 : -1}
                  data-view={entry.key}
                  onClick={() => setView(entry.key)}
                  onKeyDown={onTabKeyDown}
                  className={cn(
                    "flex h-8 shrink-0 cursor-pointer items-center gap-1.5 rounded-t-sm border-b-2 px-0.5 text-sm outline-none transition-colors focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
                    selected
                      ? "border-foreground font-medium text-foreground"
                      : "border-transparent text-muted-foreground hover:text-foreground",
                  )}
                >
                  {resolve(VIEW_LABELS[entry.key])}
                  {entry.count === null ? null : (
                    <span className="text-xs font-normal tabular-nums text-muted-foreground">
                      {entry.count}
                    </span>
                  )}
                  {showUnreadDot ? (
                    <span
                      aria-label={gt`Unread posts`}
                      data-testid="swarm-board-unread-dot"
                      className="size-1.5 rounded-full bg-info"
                    />
                  ) : null}
                </button>
              );
            })}
          </div>
          <div className="hidden shrink-0 items-center pb-1 @[480px]/swarm-panel:flex">
            <SwarmMetricsSummary metrics={swarm.metrics} elapsed={elapsed} />
          </div>
        </div>
      </header>

      <div
        id={`${idBase}-view`}
        role="tabpanel"
        aria-labelledby={`${idBase}-tab-${view}`}
        className="flex min-h-0 flex-1 flex-col"
      >
        {view === "overview" ? (
          <SwarmOverview
            key={swarm.id}
            swarm={swarm}
            threadRef={props.threadRef}
            onOpenMember={openMember}
            onFilterBoardByMember={navigateToBoardMember}
            onNavigateToMember={navigateToMember}
            onNavigateToBoardSeq={navigateToBoardSeq}
            onNavigateToBoardChannel={navigateToBoardChannel}
            onNavigateToGraph={navigateToGraph}
          />
        ) : null}
        {view === "board" ? (
          <SwarmBoard
            key={swarm.id}
            swarm={swarm}
            threadRef={props.threadRef}
            filter={filter}
            onFilterChange={setFilter}
            follow={follow}
            onFollowChange={setFollow}
            focusedSeq={focusedSeq}
            focusedChannel={focusedChannel}
            onNavigateToMember={navigateToMember}
            onClearFocus={clearFocus}
          />
        ) : null}
        {view === "members" ? (
          <SwarmMembers
            key={swarm.id}
            swarm={swarm}
            threadRef={props.threadRef}
            focusedMember={focusedMember}
            onNavigateToBoardMember={navigateToBoardMember}
            onNavigateToGraphMember={navigateToGraphMember}
            onClearFocus={clearFocus}
          />
        ) : null}
        {view === "graph" ? (
          <SwarmGraph
            key={swarm.id}
            swarm={swarm}
            focusedMember={focusedMember}
            onNavigateToMember={navigateToMember}
            onNavigateToBoardMember={navigateToBoardMember}
            onNavigateToBoardSeq={navigateToBoardSeq}
            onClearFocus={clearFocus}
          />
        ) : null}
      </div>

      {canAddWorker && addWorkerOpen ? (
        <SwarmAddWorkerDialog
          key={swarm.id}
          open={addWorkerOpen}
          onOpenChange={setAddWorkerOpen}
          swarm={swarm}
          threadRef={props.threadRef}
        />
      ) : null}
    </div>
  );
}
