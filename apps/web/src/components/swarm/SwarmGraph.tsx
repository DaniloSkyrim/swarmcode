import type {
  AgySwarmMember,
  AgySwarmPost,
  AgySwarmSnapshot,
  ScopedThreadRef,
} from "@t3tools/contracts";
import { formatDuration } from "@t3tools/shared/orchestrationTimingCopy";
import {
  ArrowRightIcon,
  ChevronFirstIcon,
  ChevronLeftIcon,
  ChevronRightIcon,
  GitForkIcon,
  MessageSquareIcon,
  NetworkIcon,
  PauseIcon,
  PlayIcon,
  UserIcon,
  XIcon,
} from "lucide-react";
import { msg, T, useGT, useMessages, Var, plural, part, type Msg } from "gt-react";
import { type KeyboardEvent, type ReactNode, memo, useEffect, useId, useState } from "react";

import { SwarmDagView } from "~/agy/swarm";
import { useStableCallback } from "~/hooks/useStableCallback";
import { cn } from "~/lib/utils";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Switch } from "../ui/switch";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import {
  BeeSprite,
  MEMBER_STATE_TEXT,
  SwarmAvatar,
  SwarmStateDot,
  useMemberStateLabel,
} from "./SwarmAvatar";
import {
  beeFromMap,
  buildMemberBeeMap,
  memberSnippet,
  postCue,
  postsSpanMs,
  QUEEN_BEE,
  type BeeColors,
  type BeeCue,
  type GraphNode,
  type SwarmEdge,
} from "./swarmBoard.logic";
import {
  areSwarmGraphTopologyEqual,
  buildGraphDetails,
  computeAdaptiveGraphLayout,
  GRAPH_NODE_HEIGHT,
  graphNodeLabel,
  parsePostSignal,
  type AdaptiveGraphLayout,
  type DelegationEdge,
  type GraphDetails,
  type GraphEdgeDetail,
  type MemberGraphStats,
  type PostSignalTag,
} from "./swarmTabs.logic";

const BASE_STEP_MS = 700;

const SIGNAL_BADGE: Record<
  PostSignalTag,
  {
    readonly variant: "success" | "error" | "info" | "warning" | "secondary";
    readonly label: string | Msg;
  }
> = {
  done: { variant: "success", label: msg({ context: "swarm post status badge" })`Done` },
  blocked: { variant: "error", label: msg({ context: "swarm post status badge" })`Blocked` },
  error: { variant: "error", label: msg({ context: "swarm post status badge" })`Error` },
  wip: { variant: "info", label: msg({ context: "swarm post status badge" })`WIP` },
  review: { variant: "warning", label: msg({ context: "swarm post status badge" })`Review` },
  decision: {
    variant: "secondary",
    label: msg({ context: "swarm post status badge" })`Decision`,
  },
  stall: { variant: "warning", label: msg({ context: "swarm post status badge" })`Stall` },
  quota: { variant: "warning", label: msg({ context: "swarm post status badge" })`Quota` },
};

type GraphSelection =
  | { readonly kind: "node"; readonly name: string }
  | { readonly kind: "edge"; readonly key: string };

/** Where a ray from the node's center toward (dx, dy) leaves its pill, plus a small gap. */
function exitPoint(node: GraphNode, halfWidth: number, dx: number, dy: number, gap: number) {
  const length = Math.hypot(dx, dy) || 1;
  const ux = dx / length;
  const uy = dy / length;
  const halfHeight = GRAPH_NODE_HEIGHT / 2;
  const t =
    Math.min(
      Math.abs(ux) < 1e-6 ? Infinity : halfWidth / Math.abs(ux),
      Math.abs(uy) < 1e-6 ? Infinity : halfHeight / Math.abs(uy),
    ) + gap;
  return { x: node.x + ux * t, y: node.y + uy * t };
}

function LegendItem(props: { glyph: ReactNode; children: ReactNode }) {
  return (
    <span className="flex items-center gap-1.5">
      <svg aria-hidden viewBox="0 0 24 12" className="h-3 w-6 shrink-0 overflow-visible">
        {props.glyph}
      </svg>
      {props.children}
    </span>
  );
}

function GraphSwitch(props: {
  checked: boolean;
  onCheckedChange: (checked: boolean) => void;
  children: ReactNode;
}) {
  return (
    <label className="flex cursor-pointer items-center gap-1.5 text-xs text-muted-foreground">
      <Switch size="sm" checked={props.checked} onCheckedChange={props.onCheckedChange} />
      {props.children}
    </label>
  );
}

function ReplayCaptionBar(props: {
  beeByName: ReadonlyMap<string, BeeColors>;
  post: AgySwarmPost | undefined;
  shown: number;
  total: number;
  onNavigateToBoardSeq?: ((seq: number, channel?: string) => void) | undefined;
}) {
  const gt = useGT();
  const resolve = useMessages();

  if (props.post === undefined) {
    return (
      <div
        className="mx-4 mt-2 flex items-center justify-between gap-2 rounded-lg border border-border/60 bg-card/50 px-3 py-2 text-xs text-muted-foreground"
        data-testid="swarm-graph-replay-caption"
      >
        <span>
          <T>Start of swarm. Step forward or press Play to replay posts.</T>
        </span>
        <span className="shrink-0 font-mono text-2xs tabular-nums">0/{props.total}</span>
      </div>
    );
  }

  const parsed = parsePostSignal(props.post);
  const signalMeta = parsed.tag ? SIGNAL_BADGE[parsed.tag] : null;
  const excerpt = parsed.body.replace(/\s+/gu, " ").trim();
  const bee = beeFromMap(props.beeByName, props.post.from);

  return (
    <div
      className="mx-4 mt-2 flex items-start gap-2 rounded-lg border border-border/65 bg-card/65 px-3 py-2 text-xs"
      data-testid="swarm-graph-replay-caption"
    >
      {props.post.from === "user" ? (
        <span
          aria-hidden
          className="mt-0.5 grid size-5 shrink-0 place-items-center rounded-md bg-secondary text-secondary-foreground"
        >
          <UserIcon className="size-3" />
        </span>
      ) : (
        <SwarmAvatar bee={bee} size="sm" className="mt-0.5" />
      )}
      <div className="flex min-w-0 flex-1 flex-col gap-0.5">
        <div className="flex min-w-0 flex-wrap items-center gap-1.5">
          {props.onNavigateToBoardSeq ? (
            <Tooltip>
              <TooltipTrigger
                render={
                  <button
                    type="button"
                    onClick={() =>
                      props.onNavigateToBoardSeq?.(props.post!.seq, props.post!.channel)
                    }
                    className="cursor-pointer rounded-sm bg-info/12 px-1.5 py-0.5 font-mono text-2xs font-medium tabular-nums text-info-foreground transition-colors hover:bg-info/20 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
                  />
                }
              >
                #{props.post.seq}
              </TooltipTrigger>
              <TooltipPopup>{gt`Open post #${{ seq: props.post.seq }} on board`}</TooltipPopup>
            </Tooltip>
          ) : (
            <span className="font-mono text-2xs font-medium tabular-nums text-muted-foreground">
              #{props.post.seq}
            </span>
          )}
          <span className="font-semibold text-foreground">
            {props.post.from === "user" ? <T>You</T> : `@${props.post.from}`}
          </span>
          {props.post.mentions.length > 0 ? (
            <>
              <ArrowRightIcon aria-hidden className="size-3 shrink-0 text-muted-foreground/70" />
              <span className="truncate font-mono text-2xs text-muted-foreground">
                {props.post.mentions.map((token) => `@${token}`).join(" ")}
              </span>
            </>
          ) : null}
          {signalMeta ? (
            <Badge variant={signalMeta.variant} size="sm">
              {resolve(signalMeta.label)}
            </Badge>
          ) : null}
          <span className="ms-auto shrink-0 font-mono text-2xs tabular-nums text-muted-foreground">
            {props.shown}/{props.total}
          </span>
        </div>
        {excerpt ? <p className="truncate text-muted-foreground">{excerpt}</p> : null}
      </div>
    </div>
  );
}

function NodeInspectorCard(props: {
  bee: BeeColors;
  member: AgySwarmMember;
  stats: MemberGraphStats | undefined;
  snippet: string;
  onClose: () => void;
  onNavigateToMember?: ((name: string) => void) | undefined;
  onNavigateToBoardMember?: ((name: string) => void) | undefined;
  onNavigateToBoardSeq?: ((seq: number, channel?: string) => void) | undefined;
}) {
  const gt = useGT();
  const stateLabel = useMemberStateLabel();
  const { member, stats } = props;
  const latestPost = stats?.latestPost ?? null;

  return (
    <div
      className="mx-4 mt-2 flex flex-col gap-2 rounded-xl border border-border/70 bg-card/75 p-3 text-xs"
      data-testid="swarm-graph-node-inspector"
    >
      <div className="flex items-center gap-2">
        <SwarmAvatar
          bee={props.bee}
          size="md"
          working={member.state === "working"}
          sleeping={member.state === "waiting" || member.state === "stopped"}
        />
        <div className="flex min-w-0 flex-1 flex-col gap-0.5">
          <div className="flex min-w-0 items-center gap-1.5">
            <span className="truncate text-sm font-semibold text-foreground">@{member.name}</span>
            <span
              className={cn(
                "inline-flex shrink-0 items-center gap-1 rounded-full bg-muted/70 px-1.5 py-0.5 text-2xs font-medium",
                MEMBER_STATE_TEXT[member.state],
              )}
            >
              <SwarmStateDot state={member.state} />
              {stateLabel(member.state)}
            </span>
          </div>
          <span className="truncate text-2xs text-muted-foreground">
            {props.snippet || gt`No activity recorded yet.`}
          </span>
        </div>
        <Button
          variant="ghost-muted"
          size="icon-micro"
          aria-label={gt`Close inspector`}
          onClick={props.onClose}
        >
          <XIcon />
        </Button>
      </div>

      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-2xs text-muted-foreground">
        <span className="font-mono tabular-nums">{gt`Sent: ${{ count: stats?.sent ?? 0 }}`}</span>
        <span className="font-mono tabular-nums">
          {gt`Received: ${{ count: stats?.received ?? 0 }}`}
        </span>
        {(stats?.allCount ?? 0) > 0 ? (
          <span className="font-mono tabular-nums">
            {gt`@all broadcasts: ${{ count: stats?.allCount ?? 0 }}`}
          </span>
        ) : null}
        {member.addedBy && member.role !== "coordinator" ? (
          <span>
            <T>
              Added by <Var>{member.addedBy === "user" ? gt`You` : `@${member.addedBy}`}</Var>
            </T>
          </span>
        ) : null}
      </div>

      {props.onNavigateToMember ||
      props.onNavigateToBoardMember ||
      (props.onNavigateToBoardSeq && latestPost !== null) ? (
        <div className="flex flex-wrap items-center gap-1.5 border-t border-border/50 pt-2">
          {props.onNavigateToMember ? (
            <Button
              variant="outline"
              size="micro"
              onClick={() => props.onNavigateToMember?.(member.name)}
            >
              <UserIcon />
              <T>Inspect member</T>
            </Button>
          ) : null}
          {props.onNavigateToBoardMember ? (
            <Button
              variant="ghost-muted"
              size="micro"
              onClick={() => props.onNavigateToBoardMember?.(member.name)}
            >
              <MessageSquareIcon />
              <T>Filter board</T>
            </Button>
          ) : null}
          {props.onNavigateToBoardSeq && latestPost !== null ? (
            <Button
              variant="ghost-muted"
              size="micro"
              onClick={() => props.onNavigateToBoardSeq?.(latestPost.seq, latestPost.channel)}
            >
              <MessageSquareIcon />
              <T>
                Latest post #<Var>{latestPost.seq}</Var>
              </T>
            </Button>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}

function EdgeInspectorCard(props: {
  detail: GraphEdgeDetail;
  onClose: () => void;
  onNavigateToBoardSeq?: ((seq: number, channel?: string) => void) | undefined;
}) {
  const gt = useGT();
  const resolve = useMessages();
  const { edge, posts } = props.detail;
  const recent = posts.slice(-3).toReversed();

  return (
    <div
      className="mx-4 mt-2 flex flex-col gap-2 rounded-xl border border-border/70 bg-card/75 p-3 text-xs"
      data-testid="swarm-graph-edge-inspector"
    >
      <div className="flex items-center gap-1.5">
        <span className="font-mono font-semibold text-foreground">@{edge.from}</span>
        <ArrowRightIcon aria-hidden className="size-3 shrink-0 text-muted-foreground" />
        <span className="font-mono font-semibold text-foreground">@{edge.to}</span>
        <Badge variant="secondary" size="sm">
          {gt`${plural({ count: edge.count }, { one: part`${{ count: edge.count }} exchange`, other: part`${{ count: edge.count }} exchanges` })}`}
        </Badge>
        {edge.viaAll ? (
          <Badge variant="outline" size="sm">
            <T>via @all</T>
          </Badge>
        ) : null}
        <Button
          variant="ghost-muted"
          size="icon-micro"
          className="ms-auto"
          aria-label={gt`Close inspector`}
          onClick={props.onClose}
        >
          <XIcon />
        </Button>
      </div>
      {recent.length > 0 ? (
        <ul className="flex flex-col gap-1">
          {recent.map((post) => {
            const parsed = parsePostSignal(post);
            const signalMeta = parsed.tag ? SIGNAL_BADGE[parsed.tag] : null;
            const excerpt = parsed.body.replace(/\s+/gu, " ").trim();
            const content = (
              <>
                <span className="shrink-0 font-mono text-2xs tabular-nums text-info-foreground">
                  #{post.seq}
                </span>
                {signalMeta ? (
                  <Badge variant={signalMeta.variant} size="sm">
                    {resolve(signalMeta.label)}
                  </Badge>
                ) : null}
                <span className="min-w-0 flex-1 truncate text-muted-foreground">
                  {excerpt || post.text}
                </span>
              </>
            );
            return (
              <li key={post.seq}>
                {props.onNavigateToBoardSeq ? (
                  <button
                    type="button"
                    onClick={() => props.onNavigateToBoardSeq?.(post.seq, post.channel)}
                    className="flex w-full cursor-pointer items-center gap-1.5 rounded-md border border-border/50 bg-background/60 px-2 py-1 text-left transition-colors hover:border-border hover:bg-accent/50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
                  >
                    {content}
                  </button>
                ) : (
                  <div className="flex items-center gap-1.5 rounded-md border border-border/50 bg-background/60 px-2 py-1">
                    {content}
                  </div>
                )}
              </li>
            );
          })}
        </ul>
      ) : null}
    </div>
  );
}

const SwarmGraphSvg = memo(function SwarmGraphSvg(props: {
  markerId: string;
  activeMarkerId: string;
  layout: AdaptiveGraphLayout;
  positions: ReadonlyMap<string, GraphNode>;
  details: GraphDetails;
  edges: ReadonlyArray<SwarmEdge>;
  visibleDelegations: ReadonlyArray<DelegationEdge>;
  beeByName: ReadonlyMap<string, BeeColors>;
  expandAll: boolean;
  live: boolean;
  latestFrom: string | undefined;
  latestCue: BeeCue | undefined;
  selection: GraphSelection | null;
  onClearSelection: () => void;
  onToggleNodeSelection: (name: string) => void;
  onToggleEdgeSelection: (key: string) => void;
}) {
  const gt = useGT();
  const [hoveredEdgeKey, setHoveredEdgeKey] = useState<string | null>(null);
  const { layout, positions, details, edges, visibleDelegations, selection } = props;
  const { frame } = details;

  const activeFocus: GraphSelection | null =
    selection ?? (hoveredEdgeKey ? { kind: "edge", key: hoveredEdgeKey } : null);

  const connectedNodesForSelection = new Set<string>();
  if (activeFocus?.kind === "node") {
    connectedNodesForSelection.add(activeFocus.name);
    for (const edge of edges) {
      if (edge.from === activeFocus.name) connectedNodesForSelection.add(edge.to);
      if (edge.to === activeFocus.name) connectedNodesForSelection.add(edge.from);
    }
  } else if (activeFocus?.kind === "edge") {
    const edgeDetail = details.edgeDetails.get(activeFocus.key);
    if (edgeDetail) {
      connectedNodesForSelection.add(edgeDetail.edge.from);
      connectedNodesForSelection.add(edgeDetail.edge.to);
    }
  }

  const onNodeKeyDown = (event: KeyboardEvent<SVGGElement>, name: string) => {
    if (event.key !== "Enter" && event.key !== " ") return;
    event.preventDefault();
    props.onToggleNodeSelection(name);
  };

  return (
    <svg
      viewBox={`0 0 ${layout.width} ${layout.height}`}
      role="img"
      aria-label={gt`Who mentioned whom in this swarm`}
      onClick={(event) => {
        if (event.target === event.currentTarget) props.onClearSelection();
      }}
      className="mx-auto mt-2 w-full max-w-2xl shrink-0 overflow-visible px-4"
    >
      <defs>
        <marker
          id={props.markerId}
          viewBox="0 0 8 8"
          refX="7"
          refY="4"
          markerWidth="6.5"
          markerHeight="6.5"
          markerUnits="userSpaceOnUse"
          orient="auto-start-reverse"
        >
          <path d="M0 0.75 L8 4 L0 7.25 Z" className="fill-muted-foreground/80" />
        </marker>
        <marker
          id={props.activeMarkerId}
          viewBox="0 0 8 8"
          refX="7"
          refY="4"
          markerWidth="7.5"
          markerHeight="7.5"
          markerUnits="userSpaceOnUse"
          orient="auto-start-reverse"
        >
          <path d="M0 0.5 L8 4 L0 7.5 Z" className="fill-foreground" />
        </marker>
      </defs>

      {visibleDelegations.map((delegation) => {
        const from = positions.get(delegation.from)!;
        const to = positions.get(delegation.to)!;
        const fromHalf = layout.halfWidths.get(delegation.from)!;
        const toHalf = layout.halfWidths.get(delegation.to)!;
        const dx = to.x - from.x;
        const dy = to.y - from.y;
        const start = exitPoint(from, fromHalf, dx, dy, 4);
        const end = exitPoint(to, toHalf, -dx, -dy, 4);
        const dimmed =
          activeFocus !== null &&
          !(
            activeFocus.kind === "node" &&
            (delegation.from === activeFocus.name || delegation.to === activeFocus.name)
          );
        return (
          <line
            key={`del:${delegation.from}>${delegation.to}`}
            x1={start.x}
            y1={start.y}
            x2={end.x}
            y2={end.y}
            strokeWidth={1}
            strokeDasharray="2 3"
            className={cn("stroke-border/75 transition-opacity", dimmed && "opacity-15")}
          />
        );
      })}

      {edges.map((edge) => {
        const key = `${edge.from}>${edge.to}`;
        const from = positions.get(edge.from)!;
        const to = positions.get(edge.to)!;
        const fromHalf = layout.halfWidths.get(edge.from)!;
        const toHalf = layout.halfWidths.get(edge.to)!;
        const dx = to.x - from.x;
        const dy = to.y - from.y;
        // Bend each direction to its own side so a reply does not hide the mention.
        const cx = (from.x + to.x) / 2 - dy * 0.16;
        const cy = (from.y + to.y) / 2 + dx * 0.16;
        const start = exitPoint(from, fromHalf, cx - from.x, cy - from.y, 3);
        const end = exitPoint(to, toHalf, cx - to.x, cy - to.y, 5);
        const labelX = 0.25 * start.x + 0.5 * cx + 0.25 * end.x;
        const labelY = 0.25 * start.y + 0.5 * cy + 0.25 * end.y;
        const edgeDetail = details.edgeDetails.get(key);
        const isLatest = edgeDetail?.isLatest === true;
        const isFocused =
          (activeFocus?.kind === "edge" && activeFocus.key === key) ||
          (activeFocus?.kind === "node" &&
            (edge.from === activeFocus.name || edge.to === activeFocus.name));
        const dimmed = activeFocus !== null && !isFocused;
        const senderBee = beeFromMap(props.beeByName, edge.from);
        const pathData = `M ${start.x} ${start.y} Q ${cx} ${cy} ${end.x} ${end.y}`;

        return (
          <g
            key={key}
            className={cn("cursor-pointer transition-opacity", dimmed && "opacity-20")}
            onClick={(event) => {
              event.stopPropagation();
              props.onToggleEdgeSelection(key);
            }}
            onMouseEnter={() => setHoveredEdgeKey(key)}
            onMouseLeave={() => setHoveredEdgeKey((current) => (current === key ? null : current))}
          >
            <path d={pathData} fill="none" stroke="transparent" strokeWidth={14} />
            <path
              d={pathData}
              fill="none"
              strokeWidth={(isFocused || isLatest ? 1.75 : 1.15) + Math.min(edge.count, 6) * 0.45}
              strokeLinecap="round"
              strokeDasharray={edge.viaAll ? "4 3" : undefined}
              markerEnd={`url(#${CSS.escape(isFocused || isLatest ? props.activeMarkerId : props.markerId)})`}
              className={cn(
                isFocused ? "stroke-foreground" : senderBee.stroke,
                !isFocused && !isLatest && "opacity-65",
              )}
            />
            {edge.count > 1 || isFocused ? (
              <g transform={`translate(${labelX}, ${labelY})`}>
                <rect
                  x={-9}
                  y={-7}
                  width={18}
                  height={14}
                  rx={7}
                  className={cn(
                    "fill-background stroke-border",
                    isFocused && "stroke-foreground/60",
                  )}
                  strokeWidth={0.8}
                />
                <text
                  x={0}
                  y={0.5}
                  textAnchor="middle"
                  dominantBaseline="central"
                  className={cn(
                    "font-mono text-3xs tabular-nums",
                    isFocused ? "fill-foreground font-semibold" : "fill-muted-foreground",
                  )}
                >
                  {edge.count}
                </text>
              </g>
            ) : null}
          </g>
        );
      })}

      {layout.nodes.map((node) => {
        const { member, x, y } = node;
        const halfWidth = layout.halfWidths.get(member.name)!;
        const allCount = props.expandAll ? 0 : (frame.allPosts.get(member.name) ?? 0);
        const inactive = !frame.active.has(member.name);
        const isSelected = selection?.kind === "node" && selection.name === member.name;
        const isDimmed = activeFocus !== null && !connectedNodesForSelection.has(member.name);
        const isCoordinator = member.role === "coordinator";
        const pillStroke = isSelected
          ? "stroke-foreground"
          : member.state === "needs-input"
            ? "stroke-warning"
            : member.state === "working"
              ? "stroke-info"
              : member.state === "killed"
                ? "stroke-muted-foreground/50"
                : isCoordinator
                  ? QUEEN_BEE.stroke
                  : "stroke-border";

        return (
          <g
            key={member.name}
            role="button"
            tabIndex={0}
            aria-label={gt`Inspect @${{ member: member.name }} in graph`}
            aria-pressed={isSelected}
            onClick={(event) => {
              event.stopPropagation();
              props.onToggleNodeSelection(member.name);
            }}
            onKeyDown={(event) => onNodeKeyDown(event, member.name)}
            className={cn(
              "cursor-pointer outline-none transition-opacity",
              isDimmed ? "opacity-20" : inactive && !isSelected && "opacity-60",
            )}
          >
            {frame.unaddressed.has(member.name) ? (
              <rect
                x={x - halfWidth - 3.5}
                y={y - GRAPH_NODE_HEIGHT / 2 - 3.5}
                width={halfWidth * 2 + 7}
                height={GRAPH_NODE_HEIGHT + 7}
                rx={(GRAPH_NODE_HEIGHT + 7) / 2}
                fill="none"
                strokeDasharray="2 2"
                className="stroke-muted-foreground/65"
              />
            ) : null}
            <rect
              x={x - halfWidth}
              y={y - GRAPH_NODE_HEIGHT / 2}
              width={halfWidth * 2}
              height={GRAPH_NODE_HEIGHT}
              rx={GRAPH_NODE_HEIGHT / 2}
              strokeWidth={isSelected ? 1.8 : 1.15}
              strokeDasharray={member.state === "killed" ? "3 2" : undefined}
              className={cn(
                isSelected ? "fill-accent" : isCoordinator ? "fill-card" : "fill-background",
                pillStroke,
              )}
            />
            <BeeSprite
              bee={beeFromMap(props.beeByName, member.name)}
              cue={props.latestFrom === member.name ? props.latestCue : undefined}
              working={props.live && member.state === "working"}
              sleeping={member.state === "waiting" || member.state === "stopped"}
              x={x - halfWidth + 8}
              y={y - 5}
              width={12}
            />
            <text
              x={x - halfWidth + 25}
              y={y + 0.5}
              dominantBaseline="central"
              className={cn(
                "fill-foreground text-xs",
                isCoordinator || isSelected ? "font-semibold" : "font-medium",
              )}
            >
              {graphNodeLabel(member.name)}
            </text>
            {allCount > 0 ? (
              <text
                x={x + halfWidth + 6}
                y={y + 0.5}
                dominantBaseline="central"
                className="fill-muted-foreground font-mono text-3xs"
              >
                @all {allCount}
              </text>
            ) : null}
          </g>
        );
      })}
    </svg>
  );
});

function selectionsEqual(left: GraphSelection | null, right: GraphSelection | null): boolean {
  if (left === right) return true;
  if (left === null || right === null || left.kind !== right.kind) return false;
  return left.kind === "node"
    ? left.name === (right as { readonly kind: "node"; readonly name: string }).name
    : left.key === (right as { readonly kind: "edge"; readonly key: string }).key;
}

function SwarmGraphStageView(props: {
  members: ReadonlyArray<AgySwarmMember>;
  posts: ReadonlyArray<AgySwarmPost>;
  shown: number;
  total: number;
  live: boolean;
  playing: boolean;
  speed: 1 | 2;
  hideInactive: boolean;
  expandAll: boolean;
  showDelegation: boolean;
  openedSeq: number;
  focusedMember: string | null | undefined;
  localSelection: GraphSelection | null;
  dismissedFocusMember: string | null;
  selectedMemberActivity: string | null;
  onSeek: (next: number) => void;
  onPlay: () => void;
  onToggleSpeed: () => void;
  onGoLive: () => void;
  onSetHideInactive: (checked: boolean) => void;
  onSetExpandAll: (checked: boolean) => void;
  onSetShowDelegation: (checked: boolean) => void;
  onClearSelection: () => void;
  onToggleNodeSelection: (name: string) => void;
  onToggleEdgeSelection: (key: string) => void;
  onNavigateToMember?: ((name: string) => void) | undefined;
  onNavigateToBoardMember?: ((name: string) => void) | undefined;
  onNavigateToBoardSeq?: ((seq: number, channel?: string) => void) | undefined;
}) {
  const gt = useGT();
  const resolve = useMessages();
  const markerId = useId();
  const activeMarkerId = `${markerId}-active`;

  const posts =
    props.shown === props.posts.length ? props.posts : props.posts.slice(0, props.shown);
  const details = buildGraphDetails(props.members, posts, props.expandAll);
  const { frame } = details;
  const visibleMembers = props.members.filter((member) =>
    props.hideInactive
      ? frame.active.has(member.name) || member.name === props.focusedMember
      : member.state !== "killed" ||
        frame.active.has(member.name) ||
        member.name === props.focusedMember,
  );
  const layout = computeAdaptiveGraphLayout(visibleMembers);
  const positions = new Map(layout.nodes.map((node) => [node.member.name, node]));
  const edges = frame.edges.filter((edge) => positions.has(edge.from) && positions.has(edge.to));
  const visibleDelegations = props.showDelegation
    ? details.delegations.filter((edge) => positions.has(edge.from) && positions.has(edge.to))
    : [];
  const beeByName = buildMemberBeeMap(props.members);
  const allPostCount = [...frame.allPosts.values()].reduce((sum, count) => sum + count, 0);
  const spanMs = postsSpanMs(posts);
  // The latest post's sender flaps: each replay step, or a live post that landed while open.
  const latest = posts.at(-1);
  const latestCue = latest && postCue(latest, props.live ? props.openedSeq : -1);

  const selection: GraphSelection | null =
    props.localSelection ??
    (props.focusedMember &&
    props.focusedMember !== props.dismissedFocusMember &&
    positions.has(props.focusedMember)
      ? { kind: "node", name: props.focusedMember }
      : null);

  const selectedMember =
    selection?.kind === "node"
      ? (props.members.find((member) => member.name === selection.name) ?? null)
      : null;
  const selectedEdgeDetail =
    selection?.kind === "edge" ? (details.edgeDetails.get(selection.key) ?? null) : null;

  return (
    <div className="scrollbar-gutter-both flex min-h-0 flex-1 flex-col overflow-y-auto overscroll-contain">
      <div className="flex shrink-0 flex-col gap-2 border-b border-border/50 px-4 pt-3 pb-2.5">
        <div className="flex items-center gap-0.5">
          <Button
            variant="ghost"
            size="icon-sm"
            aria-label={gt`Jump to the first post`}
            disabled={props.shown === 0}
            onClick={() => props.onSeek(0)}
          >
            <ChevronFirstIcon />
          </Button>
          <Button
            variant="ghost"
            size="icon-sm"
            aria-label={gt`Step back`}
            disabled={props.shown === 0}
            onClick={() => props.onSeek(props.shown - 1)}
          >
            <ChevronLeftIcon />
          </Button>
          <Button
            variant="ghost"
            size="icon-sm"
            aria-label={props.playing ? gt`Pause replay` : gt`Replay posts`}
            disabled={props.total === 0}
            onClick={props.onPlay}
          >
            {props.playing ? <PauseIcon /> : <PlayIcon />}
          </Button>
          <Button
            variant="ghost"
            size="icon-sm"
            aria-label={gt`Step forward`}
            disabled={props.live || props.shown >= props.total}
            onClick={() => props.onSeek(props.shown + 1)}
          >
            <ChevronRightIcon />
          </Button>
          <input
            type="range"
            min={0}
            max={props.total}
            step={1}
            value={props.shown}
            disabled={props.total === 0}
            aria-label={gt`Replay position`}
            aria-valuetext={gt`Post ${{ shown: props.shown }} of ${{ total: props.total }}`}
            onChange={(event) => props.onSeek(Number(event.currentTarget.value))}
            className="mx-2 h-1.5 min-w-0 flex-1 cursor-pointer accent-foreground disabled:cursor-default"
          />
          <Tooltip>
            <TooltipTrigger
              render={
                <Button
                  variant="ghost-muted"
                  size="micro"
                  aria-label={gt`Replay speed ${{ speed: props.speed }}x`}
                  onClick={props.onToggleSpeed}
                />
              }
            >
              <span className="font-mono tabular-nums">{props.speed}x</span>
            </TooltipTrigger>
            <TooltipPopup>{gt`Toggle replay speed`}</TooltipPopup>
          </Tooltip>
          <Button
            variant={props.live ? "ghost" : "ghost-muted"}
            size="xs"
            aria-pressed={props.live}
            onClick={props.onGoLive}
          >
            <span
              aria-hidden
              className={cn(
                "size-1.5 rounded-full",
                props.live ? "bg-success" : "border border-muted-foreground/60",
              )}
            />
            <T>Live</T>
          </Button>
        </div>
        <div className="flex flex-wrap items-center gap-x-4 gap-y-1.5">
          <span className="me-auto text-xs text-muted-foreground">
            {spanMs > 0
              ? gt`${plural({ count: props.shown }, { one: part`${{ count: props.shown }} post`, other: part`${{ count: props.shown }} posts` })} over ${{ duration: formatDuration(spanMs, resolve) }}`
              : gt`${plural({ count: props.shown }, { one: part`${{ count: props.shown }} post`, other: part`${{ count: props.shown }} posts` })}`}
          </span>
          <GraphSwitch checked={props.hideInactive} onCheckedChange={props.onSetHideInactive}>
            <T>Hide inactive</T>
          </GraphSwitch>
          <GraphSwitch checked={props.expandAll} onCheckedChange={props.onSetExpandAll}>
            <T>Expand @all</T>
          </GraphSwitch>
          {details.delegations.length > 0 ? (
            <GraphSwitch checked={props.showDelegation} onCheckedChange={props.onSetShowDelegation}>
              <T>Delegation</T>
            </GraphSwitch>
          ) : null}
        </div>
      </div>

      {!props.live ? (
        <ReplayCaptionBar
          beeByName={beeByName}
          post={latest}
          shown={props.shown}
          total={props.total}
          onNavigateToBoardSeq={props.onNavigateToBoardSeq}
        />
      ) : null}

      <SwarmGraphSvg
        markerId={markerId}
        activeMarkerId={activeMarkerId}
        layout={layout}
        positions={positions}
        details={details}
        edges={edges}
        visibleDelegations={visibleDelegations}
        beeByName={beeByName}
        expandAll={props.expandAll}
        live={props.live}
        latestFrom={latest?.from}
        latestCue={latestCue}
        selection={selection}
        onClearSelection={props.onClearSelection}
        onToggleNodeSelection={props.onToggleNodeSelection}
        onToggleEdgeSelection={props.onToggleEdgeSelection}
      />

      {selectedMember ? (
        <NodeInspectorCard
          bee={beeFromMap(beeByName, selectedMember.name)}
          member={selectedMember}
          stats={details.memberStats.get(selectedMember.name)}
          snippet={memberSnippet(selectedMember, posts)}
          onClose={props.onClearSelection}
          onNavigateToMember={props.onNavigateToMember}
          onNavigateToBoardMember={props.onNavigateToBoardMember}
          onNavigateToBoardSeq={props.onNavigateToBoardSeq}
        />
      ) : selectedEdgeDetail ? (
        <EdgeInspectorCard
          detail={selectedEdgeDetail}
          onClose={props.onClearSelection}
          onNavigateToBoardSeq={props.onNavigateToBoardSeq}
        />
      ) : null}

      <div className="flex shrink-0 flex-wrap gap-x-4 gap-y-1.5 px-4 pt-3 pb-4 text-xs text-muted-foreground">
        <LegendItem
          glyph={
            <path
              d="M1 6 H22"
              strokeWidth={1.5}
              markerEnd={`url(#${CSS.escape(markerId)})`}
              className="stroke-muted-foreground/75"
            />
          }
        >
          <T>@mention, width = count</T>
        </LegendItem>
        <LegendItem
          glyph={
            <path
              d="M1 6 H22"
              strokeWidth={1.5}
              strokeDasharray="4 3"
              markerEnd={`url(#${CSS.escape(markerId)})`}
              className="stroke-muted-foreground/75"
            />
          }
        >
          <T>via @all</T>
        </LegendItem>
        {details.delegations.length > 0 ? (
          <LegendItem
            glyph={
              <line
                x1={1}
                y1={6}
                x2={23}
                y2={6}
                strokeWidth={1}
                strokeDasharray="2 3"
                className="stroke-border"
              />
            }
          >
            <T>delegation</T>
          </LegendItem>
        ) : null}
        <LegendItem
          glyph={
            <rect
              x={3}
              y={1}
              width={18}
              height={10}
              rx={5}
              fill="none"
              strokeDasharray="2 2"
              className="stroke-muted-foreground/70"
            />
          }
        >
          <T>posted with no mention</T>
        </LegendItem>
        {allPostCount > 0 && !props.expandAll ? (
          <span className="flex items-center gap-1.5">
            <span className="rounded-sm bg-muted px-1 font-mono text-3xs tabular-nums">
              @all {allPostCount}
            </span>
            <T>@all posts, drawn by Expand @all</T>
          </span>
        ) : null}
      </div>
    </div>
  );
}

const SwarmGraphStage = memo(
  SwarmGraphStageView,
  (previous, next) =>
    areSwarmGraphTopologyEqual(previous.members, previous.posts, next.members, next.posts) &&
    previous.shown === next.shown &&
    previous.total === next.total &&
    previous.live === next.live &&
    previous.playing === next.playing &&
    previous.speed === next.speed &&
    previous.hideInactive === next.hideInactive &&
    previous.expandAll === next.expandAll &&
    previous.showDelegation === next.showDelegation &&
    previous.openedSeq === next.openedSeq &&
    previous.focusedMember === next.focusedMember &&
    selectionsEqual(previous.localSelection, next.localSelection) &&
    previous.dismissedFocusMember === next.dismissedFocusMember &&
    previous.selectedMemberActivity === next.selectedMemberActivity &&
    previous.onNavigateToMember === next.onNavigateToMember &&
    previous.onNavigateToBoardMember === next.onNavigateToBoardMember &&
    previous.onNavigateToBoardSeq === next.onNavigateToBoardSeq,
);

function SwarmGraphView(props: {
  swarm: AgySwarmSnapshot;
  threadRef?: ScopedThreadRef | undefined;
  focusedMember?: string | null;
  onNavigateToMember?: (name: string) => void;
  onNavigateToBoardMember?: (name: string) => void;
  onNavigateToBoardSeq?: (seq: number, channel?: string) => void;
  onClearFocus?: () => void;
}) {
  const gt = useGT();
  const dagNodesCount = props.swarm.plan?.dag?.nodes.length ?? 0;
  const [graphModeOverride, setGraphModeOverride] = useState<"dag" | "comm" | null>(null);
  const graphMode: "dag" | "comm" = graphModeOverride ?? (dagNodesCount > 0 ? "dag" : "comm");

  // Null follows the board live; a number replays the first `position` posts.
  const [position, setPosition] = useState<number | null>(null);
  const [playing, setPlaying] = useState(false);
  const [speed, setSpeed] = useState<1 | 2>(1);
  const [hideInactive, setHideInactive] = useState(false);
  const [expandAll, setExpandAll] = useState(false);
  const [showDelegation, setShowDelegation] = useState(true);
  const [localSelection, setLocalSelection] = useState<GraphSelection | null>(null);
  const [dismissedFocusMember, setDismissedFocusMember] = useState<string | null>(null);
  const [openedSeq] = useState(props.swarm.head);

  const total = props.swarm.posts.length;
  const shown = position === null ? total : Math.min(position, total);
  const live = position === null;

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- replay steps on a timer only while playing, and stops at the latest post
  useEffect(() => {
    if (!playing) return;
    const stepMs = speed === 2 ? BASE_STEP_MS / 2 : BASE_STEP_MS;
    const timer = setTimeout(() => {
      if (shown >= total) {
        setPlaying(false);
        setPosition(null);
      } else {
        setPosition(shown + 1);
      }
    }, stepMs);
    return () => clearTimeout(timer);
  }, [playing, shown, total, speed]);

  const activeNodeName =
    localSelection?.kind === "node"
      ? localSelection.name
      : localSelection === null &&
          props.focusedMember &&
          props.focusedMember !== dismissedFocusMember
        ? props.focusedMember
        : null;
  const selectedMemberActivity =
    activeNodeName !== null
      ? (props.swarm.members.find((member) => member.name === activeNodeName)?.activity ?? null)
      : null;

  const clearSelection = useStableCallback(() => {
    setLocalSelection(null);
    if (props.focusedMember) {
      setDismissedFocusMember(props.focusedMember);
      props.onClearFocus?.();
    }
  });

  const toggleNodeSelection = useStableCallback((name: string) => {
    if (activeNodeName === name) {
      clearSelection();
      return;
    }
    setLocalSelection({ kind: "node", name });
  });

  const toggleEdgeSelection = useStableCallback((key: string) => {
    if (localSelection?.kind === "edge" && localSelection.key === key) {
      clearSelection();
      return;
    }
    setLocalSelection({ kind: "edge", key });
  });

  const play = useStableCallback(() => {
    if (playing) {
      setPlaying(false);
      return;
    }
    if (live || shown >= total) setPosition(0);
    setPlaying(true);
  });

  const seek = useStableCallback((next: number) => {
    setPlaying(false);
    setPosition(Math.max(0, Math.min(next, total)));
  });

  const toggleSpeed = useStableCallback(() => {
    setSpeed((current) => (current === 1 ? 2 : 1));
  });

  const goLive = useStableCallback(() => {
    setPlaying(false);
    setPosition(null);
  });

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div
        className="flex shrink-0 items-center justify-between gap-2 border-b border-border/50 px-3 py-1.5"
        data-testid="swarm-graph-mode-switcher"
      >
        <div
          role="tablist"
          aria-label={gt`Graph view mode`}
          className="inline-flex items-center rounded-lg border border-border/65 bg-muted/40 p-0.5"
        >
          <button
            type="button"
            role="tab"
            aria-selected={graphMode === "dag"}
            data-testid="swarm-graph-mode-dag"
            onClick={() => setGraphModeOverride("dag")}
            className={cn(
              "inline-flex h-6 cursor-pointer items-center gap-1.5 rounded-md px-2 text-xs font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
              graphMode === "dag"
                ? "bg-background text-foreground shadow-xs"
                : "text-muted-foreground hover:text-foreground",
            )}
          >
            <GitForkIcon aria-hidden className="size-3" />
            <T>Task DAG</T>
            {dagNodesCount > 0 ? (
              <span className="font-mono text-2xs tabular-nums text-muted-foreground">
                {dagNodesCount}
              </span>
            ) : null}
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={graphMode === "comm"}
            data-testid="swarm-graph-mode-comm"
            onClick={() => setGraphModeOverride("comm")}
            className={cn(
              "inline-flex h-6 cursor-pointer items-center gap-1.5 rounded-md px-2 text-xs font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
              graphMode === "comm"
                ? "bg-background text-foreground shadow-xs"
                : "text-muted-foreground hover:text-foreground",
            )}
          >
            <NetworkIcon aria-hidden className="size-3" />
            <T>Communication Graph</T>
          </button>
        </div>
      </div>

      {graphMode === "dag" ? (
        <SwarmDagView
          swarm={props.swarm}
          threadRef={props.threadRef}
          onNavigateToMember={props.onNavigateToMember}
        />
      ) : (
        <SwarmGraphStage
          members={props.swarm.members}
          posts={props.swarm.posts}
          shown={shown}
          total={total}
          live={live}
          playing={playing}
          speed={speed}
          hideInactive={hideInactive}
          expandAll={expandAll}
          showDelegation={showDelegation}
          openedSeq={openedSeq}
          focusedMember={props.focusedMember}
          localSelection={localSelection}
          dismissedFocusMember={dismissedFocusMember}
          selectedMemberActivity={selectedMemberActivity}
          onSeek={seek}
          onPlay={play}
          onToggleSpeed={toggleSpeed}
          onGoLive={goLive}
          onSetHideInactive={setHideInactive}
          onSetExpandAll={setExpandAll}
          onSetShowDelegation={setShowDelegation}
          onClearSelection={clearSelection}
          onToggleNodeSelection={toggleNodeSelection}
          onToggleEdgeSelection={toggleEdgeSelection}
          onNavigateToMember={props.onNavigateToMember}
          onNavigateToBoardMember={props.onNavigateToBoardMember}
          onNavigateToBoardSeq={props.onNavigateToBoardSeq}
        />
      )}
    </div>
  );
}

function membersActivitiesEqual(
  left: ReadonlyArray<AgySwarmMember>,
  right: ReadonlyArray<AgySwarmMember>,
): boolean {
  if (left === right) return true;
  if (left.length !== right.length) return false;
  for (let i = 0; i < left.length; i += 1) {
    if (left[i]!.activity !== right[i]!.activity) return false;
  }
  return true;
}

export const SwarmGraph = memo(
  SwarmGraphView,
  (previous, next) =>
    areSwarmGraphTopologyEqual(
      previous.swarm.members,
      previous.swarm.posts,
      next.swarm.members,
      next.swarm.posts,
    ) &&
    membersActivitiesEqual(previous.swarm.members, next.swarm.members) &&
    previous.swarm.plan?.dag === next.swarm.plan?.dag &&
    previous.threadRef?.environmentId === next.threadRef?.environmentId &&
    previous.threadRef?.threadId === next.threadRef?.threadId &&
    previous.focusedMember === next.focusedMember &&
    previous.onNavigateToMember === next.onNavigateToMember &&
    previous.onNavigateToBoardMember === next.onNavigateToBoardMember &&
    previous.onNavigateToBoardSeq === next.onNavigateToBoardSeq &&
    previous.onClearFocus === next.onClearFocus,
);
