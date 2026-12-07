import { useAtomValue } from "@effect/atom-react";
import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import type { AgySwarmPost, AgySwarmSnapshot, ScopedThreadRef } from "@t3tools/contracts";
import type { TimestampFormat } from "@t3tools/contracts/settings";
import { LegendList, type LegendListRef } from "@legendapp/list/react";
import {
  ArchiveIcon,
  ArrowDownIcon,
  ArrowDownToLineIcon,
  ArrowRightIcon,
  ChevronUpIcon,
  CopyIcon,
  CornerUpRightIcon,
  FileTextIcon,
  HashIcon,
  InfoIcon,
  ListFilterIcon,
  PlusIcon,
  QuoteIcon,
  ReplyIcon,
  SearchIcon,
  SendHorizontalIcon,
  TriangleAlertIcon,
  UserIcon,
  XIcon,
} from "lucide-react";
import { msg, T, useGT, useMessages, Var, plural, part, type Msg } from "gt-react";
import {
  type KeyboardEvent,
  type RefObject,
  memo,
  useEffect,
  useEffectEvent,
  useId,
  useImperativeHandle,
  useRef,
  useState,
} from "react";

import { useClientSettings } from "~/hooks/useSettings";
import { useStableCallback } from "~/hooks/useStableCallback";
import { cn } from "~/lib/utils";
import { agySwarmEnvironment } from "~/state/agySwarm";
import { useAtomCommand } from "~/state/use-atom-command";
import { useOrchestrationCommand } from "~/state/use-orchestration-command";
import { formatShortTimestamp } from "~/timestampFormat";
import ChatMarkdown from "../ChatMarkdown";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Empty, EmptyDescription, EmptyHeader, EmptyTitle } from "../ui/empty";
import { Input } from "../ui/input";
import { InputGroup, InputGroupAddon, InputGroupInput } from "../ui/input-group";
import { Label } from "../ui/label";
import {
  Menu,
  MenuGroupLabel,
  MenuPopup,
  MenuRadioGroup,
  MenuRadioItem,
  MenuRadioItemIndicator,
  MenuSeparator,
  MenuTrigger,
} from "../ui/menu";
import { MiddleTruncate } from "../ui/middle-truncate";
import { Popover, PopoverPopup, PopoverTrigger } from "../ui/popover";
import { Textarea } from "../ui/textarea";
import { toastManager } from "../ui/toast";
import { Toggle } from "../ui/toggle";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import { SwarmAvatar } from "./SwarmAvatar";
import {
  beeFromMap,
  buildMemberBeeMap,
  filterPosts,
  firstUnreadSeq,
  MAIN_CHANNEL,
  mergePosts,
  NO_POST_FILTER,
  postCue,
  QUEEN_BEE,
  visibleChannels,
  type BeeColors,
  type BeeCue,
  type PostFilter,
} from "./swarmBoard.logic";
import {
  areSwarmBoardSnapshotsEqual,
  channelSummaries,
  composerAutocompleteSuggestions,
  composerWakeTargets,
  extractSeqRefs,
  matchesBoardQuickFilter,
  parsePostSignal,
  sortedQuickMentionMembers,
  type BoardQuickFilter,
  type ComposerAutocompleteItem,
  type PostSignalTag,
} from "./swarmTabs.logic";

const CLAMP_CHARS = 360;
const CLAMP_LINES = 6;
const MAINTAIN_SCROLL_AT_END = { animated: false, on: { dataChange: true } } as const;
// Menu radio values cannot be null.
const ANY = "";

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
  quota: { variant: "warning", label: msg({ context: "swarm post status badge" })`Quota` },
  wip: { variant: "info", label: msg({ context: "swarm post status badge" })`WIP` },
  review: { variant: "warning", label: msg({ context: "swarm post status badge" })`Review` },
  decision: {
    variant: "secondary",
    label: msg({ context: "swarm post status badge" })`Decision`,
  },
  stall: { variant: "warning", label: msg({ context: "swarm post status badge" })`Stall` },
};

const QUICK_FILTER_LABELS: Record<BoardQuickFilter, string | Msg> = {
  all: msg({ context: "swarm board quick filter" })`All`,
  signals: msg({ context: "swarm board quick filter for tagged status updates" })`Signals`,
  mentions: msg({ context: "swarm board quick filter for posts with mentions" })`Mentions`,
};

function PostMeta(props: { post: AgySwarmPost; timestampFormat: TimestampFormat }) {
  return (
    <span className="shrink-0 font-mono text-2xs tabular-nums text-muted-foreground/80">
      #{props.post.seq} · {formatShortTimestamp(props.post.createdAt, props.timestampFormat)}
    </span>
  );
}

function MentionPills(props: {
  mentions: ReadonlyArray<string>;
  onMentionMember: (name: string) => void;
  onMentionChannel: (channel: string) => void;
  canNavigateMember: boolean;
}) {
  const gt = useGT();
  if (props.mentions.length === 0) return null;
  return (
    <span className="inline-flex min-w-0 flex-wrap items-center gap-1">
      {props.mentions.map((token) => {
        if (token === "all") {
          return (
            <span
              key={token}
              className="rounded-sm bg-muted/70 px-1 py-0.5 font-mono text-2xs text-muted-foreground"
            >
              @all
            </span>
          );
        }
        if (token.startsWith("#")) {
          const channelName = token.slice(1);
          return (
            <Tooltip key={token}>
              <TooltipTrigger
                render={
                  <button
                    type="button"
                    onClick={() => props.onMentionChannel(channelName)}
                    className="cursor-pointer rounded-sm bg-muted/70 px-1 py-0.5 font-mono text-2xs text-muted-foreground transition-colors hover:bg-accent hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
                  />
                }
              >
                @{token}
              </TooltipTrigger>
              <TooltipPopup>{gt`Filter to #${{ channel: channelName }}`}</TooltipPopup>
            </Tooltip>
          );
        }
        return (
          <Tooltip key={token}>
            <TooltipTrigger
              render={
                <button
                  type="button"
                  onClick={() => props.onMentionMember(token)}
                  className="cursor-pointer rounded-sm bg-muted/70 px-1 py-0.5 font-mono text-2xs text-foreground/85 transition-colors hover:bg-accent hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
                />
              }
            >
              @{token}
            </TooltipTrigger>
            <TooltipPopup>
              {props.canNavigateMember
                ? gt`Inspect @${{ member: token }}`
                : gt`Filter by @${{ member: token }}`}
            </TooltipPopup>
          </Tooltip>
        );
      })}
    </span>
  );
}

function SeqCitationStrip(props: {
  refs: ReadonlyArray<number>;
  onJumpToSeq: (seq: number) => void;
}) {
  const gt = useGT();
  if (props.refs.length === 0) return null;
  return (
    <div className="mt-1 flex flex-wrap items-center gap-1">
      {props.refs.map((seq) => (
        <Tooltip key={seq}>
          <TooltipTrigger
            render={
              <button
                type="button"
                onClick={() => props.onJumpToSeq(seq)}
                className="inline-flex cursor-pointer items-center gap-0.5 rounded-sm border border-border/70 bg-muted/40 px-1.5 py-0.5 font-mono text-2xs tabular-nums text-muted-foreground transition-colors hover:border-border hover:bg-accent hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
              />
            }
          >
            <CornerUpRightIcon aria-hidden className="size-2.5" />
            <span>#{seq}</span>
          </TooltipTrigger>
          <TooltipPopup>{gt`Jump to post #${{ seq }}`}</TooltipPopup>
        </Tooltip>
      ))}
    </div>
  );
}

function PostHoverActions(props: {
  post: AgySwarmPost;
  canPost: boolean;
  onReply: (post: AgySwarmPost) => void;
  onCite: (seq: number) => void;
  onCopy: (post: AgySwarmPost) => void;
}) {
  const gt = useGT();
  const canReply =
    props.canPost &&
    props.post.from !== "user" &&
    props.post.kind !== "system" &&
    props.post.kind !== "stall";
  return (
    <div className="flex shrink-0 items-center gap-0.5 opacity-0 transition-opacity group-hover:opacity-100 group-focus-within:opacity-100">
      {canReply ? (
        <Tooltip>
          <TooltipTrigger
            render={
              <Button
                variant="ghost-muted"
                size="icon-micro"
                aria-label={gt`Reply to @${{ member: props.post.from }}`}
                onClick={() => props.onReply(props.post)}
              />
            }
          >
            <ReplyIcon />
          </TooltipTrigger>
          <TooltipPopup>{gt`Reply to @${{ member: props.post.from }}`}</TooltipPopup>
        </Tooltip>
      ) : null}
      {props.canPost ? (
        <Tooltip>
          <TooltipTrigger
            render={
              <Button
                variant="ghost-muted"
                size="icon-micro"
                aria-label={gt`Cite #${{ seq: props.post.seq }}`}
                onClick={() => props.onCite(props.post.seq)}
              />
            }
          >
            <QuoteIcon />
          </TooltipTrigger>
          <TooltipPopup>{gt`Cite #${{ seq: props.post.seq }}`}</TooltipPopup>
        </Tooltip>
      ) : null}
      <Tooltip>
        <TooltipTrigger
          render={
            <Button
              variant="ghost-muted"
              size="icon-micro"
              aria-label={gt`Copy post #${{ seq: props.post.seq }}`}
              onClick={() => props.onCopy(props.post)}
            />
          }
        >
          <CopyIcon />
        </TooltipTrigger>
        <TooltipPopup>{gt`Copy message`}</TooltipPopup>
      </Tooltip>
    </div>
  );
}

function PostNotice(props: {
  post: AgySwarmPost;
  highlighted: boolean;
  canPost: boolean;
  maxSeq: number;
  timestampFormat: TimestampFormat;
  canNavigateMember: boolean;
  onMentionMember: (name: string) => void;
  onMentionChannel: (channel: string) => void;
  onJumpToSeq: (seq: number) => void;
  onCite: (seq: number) => void;
  onCopy: (post: AgySwarmPost) => void;
}) {
  const gt = useGT();
  const resolve = useMessages();
  const stall = props.post.kind === "stall";
  const Icon = stall ? TriangleAlertIcon : InfoIcon;
  const parsed = parsePostSignal(props.post);
  const refs = extractSeqRefs(props.post.text, {
    excludeSeq: props.post.seq,
    maxSeq: props.maxSeq,
  });

  return (
    <div
      className={cn(
        "group flex items-start gap-2.5 px-4 py-2 text-xs text-muted-foreground transition-colors",
        stall && "border-y border-warning/20 bg-warning/8",
        props.highlighted && "bg-info/10 ring-1 ring-inset ring-info/35",
      )}
    >
      <span className="mt-0.5 flex size-5 shrink-0 items-center justify-center">
        <Icon
          role="img"
          aria-label={stall ? gt`Stall alert` : gt`Notice`}
          className={cn("size-3.5", stall && "text-warning-foreground")}
        />
      </span>
      <div className="flex min-w-0 flex-1 flex-col gap-1">
        <div className="flex min-w-0 flex-wrap items-center gap-1.5 leading-5">
          {stall ? (
            <Badge variant="warning" size="sm">
              {resolve(SIGNAL_BADGE.stall.label)}
            </Badge>
          ) : null}
          <MentionPills
            mentions={props.post.mentions}
            onMentionMember={props.onMentionMember}
            onMentionChannel={props.onMentionChannel}
            canNavigateMember={props.canNavigateMember}
          />
          <span className="min-w-0 whitespace-pre-wrap wrap-anywhere text-foreground/85">
            {parsed.body}
          </span>
        </div>
        <SeqCitationStrip refs={refs} onJumpToSeq={props.onJumpToSeq} />
      </div>
      <div className="flex shrink-0 items-center gap-1 self-start pt-0.5">
        <PostHoverActions
          post={props.post}
          canPost={props.canPost}
          onReply={() => {}}
          onCite={props.onCite}
          onCopy={props.onCopy}
        />
        <PostMeta post={props.post} timestampFormat={props.timestampFormat} />
      </div>
    </div>
  );
}

function PostRowView(props: {
  post: AgySwarmPost;
  bee: BeeColors;
  cue: BeeCue | undefined;
  unreadDivider: boolean;
  expanded: boolean;
  highlighted: boolean;
  canPost: boolean;
  maxSeq: number;
  canNavigateMember: boolean;
  onToggleExpanded: (seq: number) => void;
  onFilterMember: (name: string) => void;
  onMentionMember: (name: string) => void;
  onMentionChannel: (channel: string) => void;
  onJumpToSeq: (seq: number) => void;
  onReply: (post: AgySwarmPost) => void;
  onCite: (seq: number) => void;
  onCopy: (post: AgySwarmPost) => void;
  timestampFormat: TimestampFormat;
  threadRef: ScopedThreadRef;
}) {
  const gt = useGT();
  const resolve = useMessages();
  const { post } = props;
  const parsed = parsePostSignal(post);
  const body = parsed.body;
  const signalMeta = parsed.tag ? SIGNAL_BADGE[parsed.tag] : null;
  const refs = extractSeqRefs(post.text, { excludeSeq: post.seq, maxSeq: props.maxSeq });
  const long = body.length > CLAMP_CHARS || body.split("\n").length > CLAMP_LINES;
  const clamped = long && !props.expanded;
  const isUser = post.from === "user";

  return (
    <div data-seq={post.seq} data-highlighted={props.highlighted ? "true" : undefined}>
      {props.unreadDivider ? (
        <div className="flex items-center gap-2 px-4 pt-2 text-xs font-medium text-info-foreground">
          <T>New</T>
          <span aria-hidden className="h-px flex-1 bg-info/40" />
        </div>
      ) : null}
      {post.kind === "system" || post.kind === "stall" ? (
        <PostNotice
          post={post}
          highlighted={props.highlighted}
          canPost={props.canPost}
          maxSeq={props.maxSeq}
          timestampFormat={props.timestampFormat}
          canNavigateMember={props.canNavigateMember}
          onMentionMember={props.onMentionMember}
          onMentionChannel={props.onMentionChannel}
          onJumpToSeq={props.onJumpToSeq}
          onCite={props.onCite}
          onCopy={props.onCopy}
        />
      ) : (
        <div
          className={cn(
            "group flex gap-2.5 border-b border-border/35 px-4 py-2.5 transition-colors hover:bg-muted/25",
            isUser && "border-s-2 border-s-primary/50 bg-primary/[0.03]",
            props.highlighted && "bg-info/10 ring-1 ring-inset ring-info/35",
          )}
        >
          {isUser ? (
            <span
              aria-hidden
              className="mt-0.5 grid size-7 shrink-0 place-items-center rounded-md bg-secondary text-secondary-foreground"
            >
              <UserIcon className="size-3.5" />
            </span>
          ) : (
            <SwarmAvatar bee={props.bee} cue={props.cue} className="mt-0.5" />
          )}
          <div className="flex min-w-0 flex-1 flex-col gap-1">
            <div className="flex min-h-5 min-w-0 items-center gap-1.5 text-sm">
              <div className="flex min-w-0 flex-1 flex-wrap items-center gap-1.5">
                {isUser ? (
                  <span className="shrink-0 font-semibold text-foreground">
                    <T>You</T>
                  </span>
                ) : (
                  <Tooltip>
                    <TooltipTrigger
                      render={
                        <button
                          type="button"
                          onClick={() => props.onFilterMember(post.from)}
                          className="shrink-0 cursor-pointer rounded-xs font-semibold text-foreground hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
                        />
                      }
                    >
                      @{post.from}
                    </TooltipTrigger>
                    <TooltipPopup>{gt`Filter board by @${{ member: post.from }}`}</TooltipPopup>
                  </Tooltip>
                )}
                {post.kind === "brief" ? (
                  <Badge variant="outline" size="sm">
                    <T>Brief</T>
                  </Badge>
                ) : null}
                {signalMeta ? (
                  <Badge variant={signalMeta.variant} size="sm">
                    {resolve(signalMeta.label)}
                  </Badge>
                ) : null}
                {post.mentions.length > 0 ? (
                  <>
                    <ArrowRightIcon
                      aria-hidden
                      className="size-3 shrink-0 text-muted-foreground/65"
                    />
                    <MentionPills
                      mentions={post.mentions}
                      onMentionMember={props.onMentionMember}
                      onMentionChannel={props.onMentionChannel}
                      canNavigateMember={props.canNavigateMember}
                    />
                  </>
                ) : null}
                {post.channel === MAIN_CHANNEL ||
                post.mentions.includes(`#${post.channel}`) ? null : (
                  <button
                    type="button"
                    onClick={() => props.onMentionChannel(post.channel)}
                    className="shrink-0 cursor-pointer rounded-xs font-mono text-2xs text-muted-foreground hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
                  >
                    #{post.channel}
                  </button>
                )}
              </div>
              <div className="flex shrink-0 items-center gap-1">
                <PostHoverActions
                  post={post}
                  canPost={props.canPost}
                  onReply={props.onReply}
                  onCite={props.onCite}
                  onCopy={props.onCopy}
                />
                <PostMeta post={post} timestampFormat={props.timestampFormat} />
              </div>
            </div>
            {body ? (
              <div className={cn(clamped && "max-h-32 overflow-hidden mask-b-from-70%")}>
                <ChatMarkdown
                  text={body}
                  cwd={undefined}
                  threadRef={props.threadRef}
                  environmentId={props.threadRef.environmentId}
                  isStreaming={false}
                  headingLevelOffset={3}
                />
              </div>
            ) : null}
            <SeqCitationStrip refs={refs} onJumpToSeq={props.onJumpToSeq} />
            {post.spillPath ? <PostSpillPreview seq={post.seq} spillPath={post.spillPath} /> : null}
            {long ? (
              <Button
                variant="ghost-muted"
                size="xs"
                className="-ms-2 self-start"
                aria-expanded={props.expanded}
                onClick={() => props.onToggleExpanded(post.seq)}
              >
                {props.expanded ? <T>Show less</T> : <T>Show more</T>}
              </Button>
            ) : null}
          </div>
        </div>
      )}
    </div>
  );
}

const SEQ_REF_SCAN_RE = /#(\d+)/g;

function maxSeqAffectsPost(text: string, previousMaxSeq: number, nextMaxSeq: number): boolean {
  if (previousMaxSeq === nextMaxSeq || !text.includes("#")) return false;
  const low = Math.min(previousMaxSeq, nextMaxSeq);
  const high = Math.max(previousMaxSeq, nextMaxSeq);
  SEQ_REF_SCAN_RE.lastIndex = 0;
  for (let match = SEQ_REF_SCAN_RE.exec(text); match !== null; match = SEQ_REF_SCAN_RE.exec(text)) {
    const seq = Number(match[1]);
    if (seq > low && seq <= high) return true;
  }
  return false;
}

// Posts never change once written, so a new snapshot re-renders only new or re-marked rows.
const PostRow = memo(
  PostRowView,
  (previous, next) =>
    previous.post.seq === next.post.seq &&
    previous.post.text === next.post.text &&
    previous.post.spillPath === next.post.spillPath &&
    previous.bee === next.bee &&
    previous.cue?.key === next.cue?.key &&
    previous.unreadDivider === next.unreadDivider &&
    previous.expanded === next.expanded &&
    previous.highlighted === next.highlighted &&
    previous.canPost === next.canPost &&
    !maxSeqAffectsPost(next.post.text, previous.maxSeq, next.maxSeq) &&
    previous.canNavigateMember === next.canNavigateMember &&
    previous.timestampFormat === next.timestampFormat &&
    previous.threadRef.environmentId === next.threadRef.environmentId &&
    previous.threadRef.threadId === next.threadRef.threadId,
);

function PostSpillPreview(props: { readonly seq: number; readonly spillPath: string }) {
  const gt = useGT();
  const [open, setOpen] = useState(false);

  const handleCopyPath = () => {
    if (typeof navigator === "undefined" || !navigator.clipboard) return;
    void navigator.clipboard.writeText(props.spillPath).then(
      () => {
        toastManager.add({ type: "success", title: gt`Copied spilled post path` });
      },
      () => {
        toastManager.add({ type: "error", title: gt`Could not copy path` });
      },
    );
  };

  return (
    <div className="flex items-center gap-1.5 pt-0.5">
      <Popover open={open} onOpenChange={setOpen}>
        <PopoverTrigger
          render={
            <Button
              type="button"
              variant="outline"
              size="micro"
              data-testid={`post-spill-trigger-${props.seq}`}
            />
          }
        >
          <FileTextIcon />
          <T>Spilled output</T>
        </PopoverTrigger>
        <PopoverPopup align="start" sideOffset={6} className="w-[min(24rem,calc(100vw-2rem))]">
          <div className="flex flex-col gap-2" data-testid={`post-spill-popover-${props.seq}`}>
            <div className="flex items-center justify-between gap-2">
              <span className="text-xs font-semibold text-foreground">
                <T>Full spilled post path</T>
              </span>
              <Button
                type="button"
                variant="outline"
                size="micro"
                data-testid={`post-spill-copy-${props.seq}`}
                onClick={handleCopyPath}
              >
                <CopyIcon />
                <T>Copy path</T>
              </Button>
            </div>
            <div className="rounded-md border border-border/60 bg-muted/35 px-2.5 py-2 font-mono text-2xs break-all text-foreground">
              {props.spillPath}
            </div>
            <p className="text-2xs text-muted-foreground">
              <T>
                Long board posts auto-spill to the shared swarm directory to keep live board frames
                fast.
              </T>
            </p>
          </div>
        </PopoverPopup>
      </Popover>
      <span className="min-w-0 flex-1 font-mono text-2xs text-muted-foreground">
        <MiddleTruncate value={props.spillPath} showTitle={false} />
      </span>
    </div>
  );
}

const VALID_CHANNEL_NAME = /^[a-z0-9][a-z0-9_-]{0,39}$/u;

function BoardChannelManagerPopover(props: {
  readonly swarm: AgySwarmSnapshot;
  readonly threadRef: ScopedThreadRef;
  readonly onSelectChannel: (channel: string | null) => void;
}) {
  const gt = useGT();
  const resolve = useMessages();
  const idBase = useId();
  const [open, setOpen] = useState(false);
  const [name, setName] = useState("");
  const [topic, setTopic] = useState("");
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const canManageChannels = useAtomValue(
    agySwarmEnvironment.channel.permissionAtom(props.threadRef.environmentId),
  );
  const manageChannel = useOrchestrationCommand(agySwarmEnvironment.channel, {
    label: "manage swarm channel",
  });

  if (!canManageChannels) return null;

  const normalizedName = name.trim().toLowerCase().replace(/^#/u, "");
  const nameInvalid = normalizedName.length > 0 && !VALID_CHANNEL_NAME.test(normalizedName);
  const archivableChannels = props.swarm.channels.filter(
    (entry) => !entry.archived && entry.name !== MAIN_CHANNEL,
  );

  const handleCreate = async () => {
    if (pending || normalizedName.length === 0 || nameInvalid) return;
    setPending(true);
    setError(null);
    const trimmedTopic = topic.trim();
    const result = await manageChannel({
      environmentId: props.threadRef.environmentId,
      input: {
        threadId: props.threadRef.threadId,
        op: "create",
        channel: normalizedName,
        ...(trimmedTopic ? { topic: trimmedTopic } : {}),
      },
    });
    setPending(false);
    if (result._tag === "Failure") {
      if (isAtomCommandInterrupted(result)) return;
      setError(
        thrownErrorMessage(squashAtomCommandFailure(result), resolve) ??
          gt`Could not create channel.`,
      );
      return;
    }
    toastManager.add({
      type: "success",
      title: gt`Created #${{ channel: normalizedName }}`,
      description: result.value.message,
    });
    setName("");
    setTopic("");
    props.onSelectChannel(normalizedName);
    setOpen(false);
  };

  const handleArchive = async (channelName: string) => {
    if (pending) return;
    setPending(true);
    setError(null);
    const result = await manageChannel({
      environmentId: props.threadRef.environmentId,
      input: {
        threadId: props.threadRef.threadId,
        op: "archive",
        channel: channelName,
      },
    });
    setPending(false);
    if (result._tag === "Failure") {
      if (isAtomCommandInterrupted(result)) return;
      setError(
        thrownErrorMessage(squashAtomCommandFailure(result), resolve) ??
          gt`Could not archive channel.`,
      );
      return;
    }
    toastManager.add({
      type: "info",
      title: gt`Archived #${{ channel: channelName }}`,
      description: result.value.message,
    });
    props.onSelectChannel(null);
  };

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger
        render={
          <Button
            type="button"
            variant="ghost-muted"
            size="icon-xs"
            aria-label={gt`Manage channels`}
            data-testid="swarm-board-manage-channels-trigger"
          />
        }
      >
        <HashIcon />
      </PopoverTrigger>
      <PopoverPopup align="end" sideOffset={6} className="w-[min(22rem,calc(100vw-2rem))]">
        <div className="flex flex-col gap-3" data-testid="swarm-board-manage-channels-popover">
          <div className="flex flex-col gap-0.5">
            <span className="text-xs font-semibold text-foreground">
              <T>Board channels</T>
            </span>
            <span className="text-2xs text-muted-foreground">
              <T>Create topic channels or archive finished workstream channels.</T>
            </span>
          </div>

          <div className="flex flex-col gap-2 rounded-lg border border-border/60 bg-muted/20 p-2.5">
            <div className="flex flex-col gap-1">
              <Label htmlFor={`${idBase}-channel-name`}>
                <T>New channel</T>
              </Label>
              <Input
                id={`${idBase}-channel-name`}
                size="sm"
                value={name}
                disabled={pending}
                placeholder="api-review"
                aria-invalid={nameInvalid || undefined}
                onChange={(event) => setName(event.currentTarget.value)}
              />
            </div>
            <div className="flex flex-col gap-1">
              <Label htmlFor={`${idBase}-channel-topic`}>
                <T>Topic (optional)</T>
              </Label>
              <Input
                id={`${idBase}-channel-topic`}
                size="sm"
                value={topic}
                disabled={pending}
                placeholder={gt`Contract reviews and wire schema changes`}
                onChange={(event) => setTopic(event.currentTarget.value)}
              />
            </div>
            <Button
              type="button"
              variant="default"
              size="xs"
              disabled={pending || normalizedName.length === 0 || nameInvalid}
              data-testid="swarm-board-create-channel-submit"
              onClick={() => void handleCreate()}
            >
              <PlusIcon />
              {pending ? <T>Creating…</T> : <T>Create channel</T>}
            </Button>
          </div>

          {archivableChannels.length > 0 ? (
            <div className="flex flex-col gap-1.5">
              <span className="text-3xs font-semibold uppercase tracking-wider text-muted-foreground">
                <T>Active channels</T>
              </span>
              <ul className="flex flex-col gap-1">
                {archivableChannels.map((channel) => (
                  <li
                    key={channel.name}
                    className="flex items-center justify-between gap-2 rounded-md border border-border/55 bg-background/60 px-2 py-1 text-xs"
                  >
                    <div className="min-w-0 flex-1">
                      <div className="truncate font-mono text-foreground">#{channel.name}</div>
                      {channel.topic ? (
                        <div className="truncate text-2xs text-muted-foreground">
                          {channel.topic}
                        </div>
                      ) : null}
                    </div>
                    <Button
                      type="button"
                      variant="ghost-muted"
                      size="micro"
                      disabled={pending}
                      data-testid={`swarm-board-archive-channel-${channel.name}`}
                      onClick={() => void handleArchive(channel.name)}
                    >
                      <ArchiveIcon />
                      <T>Archive</T>
                    </Button>
                  </li>
                ))}
              </ul>
            </div>
          ) : null}

          {error ? (
            <p role="alert" className="text-xs text-destructive-foreground">
              {error}
            </p>
          ) : null}
        </div>
      </PopoverPopup>
    </Popover>
  );
}

function BoardFilterMenu(props: {
  swarm: AgySwarmSnapshot;
  beeByName: ReadonlyMap<string, BeeColors>;
  filter: PostFilter;
  onFilterChange: (filter: PostFilter) => void;
}) {
  const gt = useGT();
  const channels = visibleChannels(props.swarm);
  const active = (props.filter.member === null ? 0 : 1) + (props.filter.channel === null ? 0 : 1);
  return (
    <Menu>
      <Tooltip>
        <TooltipTrigger
          render={
            <MenuTrigger
              render={
                <Button
                  variant="ghost"
                  size="icon-sm"
                  aria-label={gt`Filter posts`}
                  className="relative"
                />
              }
            />
          }
        >
          <ListFilterIcon />
          {active > 0 ? (
            <span aria-hidden className="absolute top-1 end-1 size-1.5 rounded-full bg-info" />
          ) : null}
        </TooltipTrigger>
        <TooltipPopup>{gt`Filter posts`}</TooltipPopup>
      </Tooltip>
      <MenuPopup align="end" side="bottom" className="max-h-96">
        <MenuRadioGroup
          value={props.filter.member ?? ANY}
          onValueChange={(next) =>
            props.onFilterChange({ ...props.filter, member: next === ANY ? null : String(next) })
          }
        >
          <MenuGroupLabel>
            <T>From or to</T>
          </MenuGroupLabel>
          <MenuRadioItem value={ANY}>
            <span className="flex min-w-0 items-center gap-2">
              <span className="min-w-0 flex-1 truncate">
                <T>Everyone</T>
              </span>
              <MenuRadioItemIndicator />
            </span>
          </MenuRadioItem>
          {props.swarm.members.map((member) => (
            <MenuRadioItem key={member.name} value={member.name}>
              <span className="flex min-w-0 items-center gap-2">
                <SwarmAvatar bee={beeFromMap(props.beeByName, member.name)} size="sm" />
                <span className="min-w-0 flex-1 truncate">{member.name}</span>
                <MenuRadioItemIndicator />
              </span>
            </MenuRadioItem>
          ))}
        </MenuRadioGroup>
        {channels.length > 1 ? (
          <>
            <MenuSeparator />
            <MenuRadioGroup
              value={props.filter.channel ?? ANY}
              onValueChange={(next) =>
                props.onFilterChange({
                  ...props.filter,
                  channel: next === ANY ? null : String(next),
                })
              }
            >
              <MenuGroupLabel>
                <T>Channel</T>
              </MenuGroupLabel>
              <MenuRadioItem value={ANY}>
                <span className="flex min-w-0 items-center gap-2">
                  <span className="min-w-0 flex-1 truncate">
                    <T>All channels</T>
                  </span>
                  <MenuRadioItemIndicator />
                </span>
              </MenuRadioItem>
              {channels.map((channel) => (
                <MenuRadioItem key={channel} value={channel}>
                  <span className="flex min-w-0 items-center gap-2">
                    <span className="min-w-0 flex-1 truncate">#{channel}</span>
                    <MenuRadioItemIndicator />
                  </span>
                </MenuRadioItem>
              ))}
            </MenuRadioGroup>
          </>
        ) : null}
      </MenuPopup>
    </Menu>
  );
}

interface BoardComposerHandle {
  readonly reply: (post: AgySwarmPost) => void;
  readonly cite: (seq: number) => void;
}

function BoardComposer(props: {
  swarm: AgySwarmSnapshot;
  beeByName: ReadonlyMap<string, BeeColors>;
  threadRef: ScopedThreadRef;
  defaultChannel: string;
  composerHandleRef: RefObject<BoardComposerHandle | null>;
  onPosted: () => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const listboxId = useId();
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const [draft, setDraft] = useState("");
  const [channelOverride, setChannelOverride] = useState<{
    readonly swarmId: string;
    readonly channel: string;
  } | null>(null);
  const [sending, setSending] = useState(false);
  const [cursorPos, setCursorPos] = useState(0);
  const [autocompleteDismissed, setAutocompleteDismissed] = useState(false);
  const [autocompleteIndex, setAutocompleteIndex] = useState(0);

  useImperativeHandle(props.composerHandleRef, () => ({
    reply(post) {
      const prefix = `@${post.from} `;
      setDraft((current) => {
        if (current.includes(`@${post.from}`)) return current;
        const trimmed = current.trimStart();
        return trimmed.length === 0 ? prefix : `${prefix}${trimmed}`;
      });
      setChannelOverride({ swarmId: props.swarm.id, channel: post.channel });
      textareaRef.current?.focus();
    },
    cite(seq) {
      const token = `#${seq}`;
      setDraft((current) => {
        if (current.includes(token)) return current;
        const suffix = current.length === 0 || current.endsWith(" ") ? "" : " ";
        return `${current}${suffix}${token} `;
      });
      textareaRef.current?.focus();
    },
  }));

  const postToBoard = useOrchestrationCommand(agySwarmEnvironment.post, {
    label: "post to swarm board",
  });

  const channels = visibleChannels(props.swarm);
  const activeChannel =
    channelOverride?.swarmId === props.swarm.id && channels.includes(channelOverride.channel)
      ? channelOverride.channel
      : channels.includes(props.defaultChannel)
        ? props.defaultChannel
        : MAIN_CHANNEL;

  const insertMention = (token: string) => {
    const prefix = `@${token} `;
    setDraft((current) => {
      if (current.includes(`@${token}`)) return current;
      const trimmed = current.trimStart();
      return trimmed.length === 0 ? prefix : `${prefix}${trimmed}`;
    });
    textareaRef.current?.focus();
  };

  const handleSubmit = async () => {
    const trimmed = draft.trim();
    if (!trimmed || sending) return;
    setSending(true);
    const result = await postToBoard({
      environmentId: props.threadRef.environmentId,
      input: {
        threadId: props.threadRef.threadId,
        text: trimmed,
        channel: activeChannel,
      },
    });
    setSending(false);
    if (result._tag === "Failure") {
      if (isAtomCommandInterrupted(result)) return;
      toastManager.add({
        type: "error",
        title: gt`Couldn't post to board`,
        description: thrownErrorMessage(squashAtomCommandFailure(result), m) ?? gt`Try again.`,
      });
      return;
    }
    setDraft("");
    props.onPosted();
    if (result.value.note) {
      toastManager.add({
        type: "info",
        title: gt`Posted #${{ seq: result.value.seq }}`,
        description: result.value.note,
      });
    }
  };

  const autocomplete =
    !autocompleteDismissed && !sending
      ? composerAutocompleteSuggestions(
          draft,
          cursorPos,
          props.swarm.members,
          channels,
          props.swarm.posts,
        )
      : null;
  const activeAutocompleteIndex =
    autocomplete !== null && autocomplete.items.length > 0
      ? Math.min(autocompleteIndex, autocomplete.items.length - 1)
      : 0;
  const autocompleteOpen = autocomplete !== null && autocomplete.items.length > 0;

  const applyAutocomplete = (item: ComposerAutocompleteItem) => {
    if (autocomplete === null) return;
    const before = draft.slice(0, autocomplete.start);
    const after = draft.slice(autocomplete.end);
    const nextDraft = `${before}${item.insertText}${after}`;
    const nextCursor = before.length + item.insertText.length;
    setDraft(nextDraft);
    setCursorPos(nextCursor);
    setAutocompleteIndex(0);
    setAutocompleteDismissed(false);
    requestAnimationFrame(() => {
      const el = textareaRef.current;
      if (el) {
        el.focus();
        el.setSelectionRange(nextCursor, nextCursor);
      }
    });
  };

  const onKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (autocomplete !== null && autocomplete.items.length > 0) {
      if (event.key === "ArrowDown") {
        event.preventDefault();
        setAutocompleteIndex((idx) => (idx + 1) % autocomplete.items.length);
        return;
      }
      if (event.key === "ArrowUp") {
        event.preventDefault();
        setAutocompleteIndex(
          (idx) => (idx - 1 + autocomplete.items.length) % autocomplete.items.length,
        );
        return;
      }
      if (event.key === "Escape") {
        event.preventDefault();
        setAutocompleteDismissed(true);
        return;
      }
      if (
        (event.key === "Tab" || (event.key === "Enter" && !event.shiftKey)) &&
        !event.nativeEvent.isComposing
      ) {
        event.preventDefault();
        const chosen = autocomplete.items[activeAutocompleteIndex];
        if (chosen !== undefined) applyAutocomplete(chosen);
        return;
      }
    }
    if (event.key !== "Enter" || event.shiftKey || event.nativeEvent.isComposing) return;
    event.preventDefault();
    void handleSubmit();
  };

  const quickWorkers = sortedQuickMentionMembers(props.swarm.members).slice(0, 6);
  const wakePreview =
    draft.trim().length > 0 ? composerWakeTargets(props.swarm.members, draft) : null;
  const previewNames = wakePreview
    ? wakePreview.targets
        .slice(0, 4)
        .map((member) => `@${member.name}`)
        .join(", ")
    : "";
  const extraWakeCount = wakePreview ? Math.max(0, wakePreview.targets.length - 4) : 0;

  return (
    <div className="shrink-0 border-t border-border/60 bg-background px-3 pt-2 pb-3">
      <div className="mb-1.5 flex items-center gap-1 overflow-x-auto pb-0.5">
        {channels.length > 1 ? (
          <Menu>
            <MenuTrigger
              render={<Button variant="outline" size="xs" aria-label={gt`Target channel`} />}
            >
              <HashIcon />
              <span>{activeChannel}</span>
            </MenuTrigger>
            <MenuPopup align="start" side="top">
              <MenuRadioGroup
                value={activeChannel}
                onValueChange={(next) =>
                  setChannelOverride({
                    swarmId: props.swarm.id,
                    channel: String(next),
                  })
                }
              >
                <MenuGroupLabel>
                  <T>Post in channel</T>
                </MenuGroupLabel>
                {channels.map((channel) => (
                  <MenuRadioItem key={channel} value={channel}>
                    <span className="flex min-w-0 items-center gap-2">
                      <span className="min-w-0 flex-1 truncate">#{channel}</span>
                      <MenuRadioItemIndicator />
                    </span>
                  </MenuRadioItem>
                ))}
              </MenuRadioGroup>
            </MenuPopup>
          </Menu>
        ) : null}
        <button
          type="button"
          disabled={sending}
          onClick={() => insertMention("coordinator")}
          className="inline-flex h-6 shrink-0 cursor-pointer items-center gap-1.5 rounded-md border border-border/70 bg-card/60 px-2 text-xs text-foreground/90 transition-colors hover:bg-accent disabled:pointer-events-none disabled:opacity-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
        >
          <span aria-hidden className={cn("size-1.5 rounded-full", QUEEN_BEE.bgDot)} />
          <span>@coordinator</span>
        </button>
        <button
          type="button"
          disabled={sending}
          onClick={() => insertMention("all")}
          className="inline-flex h-6 shrink-0 cursor-pointer items-center rounded-md border border-border/70 bg-card/60 px-2 text-xs text-muted-foreground transition-colors hover:bg-accent hover:text-foreground disabled:pointer-events-none disabled:opacity-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
        >
          @all
        </button>
        {quickWorkers.map((worker) => {
          const bee = beeFromMap(props.beeByName, worker.name);
          return (
            <button
              key={worker.name}
              type="button"
              disabled={sending}
              onClick={() => insertMention(worker.name)}
              className="inline-flex h-6 shrink-0 cursor-pointer items-center gap-1.5 rounded-md border border-border/60 bg-card/40 px-2 text-xs text-muted-foreground transition-colors hover:bg-accent hover:text-foreground disabled:pointer-events-none disabled:opacity-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
            >
              <span aria-hidden className={cn("size-1.5 rounded-full", bee.bgDot)} />
              <span>@{worker.name}</span>
            </button>
          );
        })}
      </div>
      <div className="relative flex items-end gap-1.5">
        {autocompleteOpen ? (
          <div
            id={listboxId}
            role="listbox"
            aria-label={gt`Mention and reference suggestions`}
            data-testid="swarm-board-autocomplete"
            className="absolute right-10 bottom-full left-0 z-20 mb-1.5 max-h-48 overflow-y-auto rounded-lg border border-border bg-popover p-1 shadow-md"
          >
            {autocomplete.items.map((item, idx) => {
              const selected = idx === activeAutocompleteIndex;
              return (
                <button
                  key={`${item.kind}:${item.label}`}
                  id={`${listboxId}-option-${idx}`}
                  type="button"
                  role="option"
                  aria-selected={selected}
                  onMouseDown={(event) => {
                    event.preventDefault();
                    applyAutocomplete(item);
                  }}
                  className={cn(
                    "flex w-full cursor-pointer items-center justify-between gap-2 rounded-md px-2 py-1 text-left text-xs transition-colors",
                    selected
                      ? "bg-accent text-accent-foreground"
                      : "text-foreground hover:bg-accent/60",
                  )}
                >
                  <span className="shrink-0 font-mono font-medium">{item.label}</span>
                  <span className="min-w-0 truncate text-2xs text-muted-foreground">
                    {item.detail ??
                      (item.kind === "all"
                        ? gt`all live members`
                        : item.kind === "channel"
                          ? gt`channel mention`
                          : "")}
                  </span>
                </button>
              );
            })}
          </div>
        ) : null}
        <div className="min-w-0 flex-1">
          <Textarea
            ref={textareaRef}
            size="sm"
            rows={1}
            value={draft}
            disabled={sending}
            role="combobox"
            aria-expanded={autocompleteOpen}
            aria-controls={autocompleteOpen ? listboxId : undefined}
            aria-activedescendant={
              autocompleteOpen ? `${listboxId}-option-${activeAutocompleteIndex}` : undefined
            }
            aria-autocomplete="list"
            placeholder={gt`Message the board… (@coordinator, @all, #seq)`}
            aria-label={gt`Message the board`}
            onChange={(event) => {
              setDraft(event.currentTarget.value);
              setCursorPos(event.currentTarget.selectionStart ?? event.currentTarget.value.length);
              setAutocompleteDismissed(false);
              setAutocompleteIndex(0);
            }}
            onClick={(event) => {
              setCursorPos(event.currentTarget.selectionStart ?? event.currentTarget.value.length);
            }}
            onKeyUp={(event) => {
              setCursorPos(event.currentTarget.selectionStart ?? event.currentTarget.value.length);
            }}
            onKeyDown={onKeyDown}
          />
        </div>
        <Tooltip>
          <TooltipTrigger
            render={
              <Button
                type="button"
                variant="default"
                size="icon-sm"
                aria-label={gt`Send board message`}
                disabled={sending || draft.trim().length === 0}
                onClick={() => void handleSubmit()}
              />
            }
          >
            <SendHorizontalIcon />
          </TooltipTrigger>
          <TooltipPopup>{gt`Send (Enter)`}</TooltipPopup>
        </Tooltip>
      </div>
      {wakePreview !== null ? (
        <div
          className="mt-1.5 flex items-center gap-1.5 px-0.5 text-2xs text-muted-foreground"
          data-testid="swarm-board-wake-preview"
        >
          <span
            aria-hidden
            className={cn(
              "size-1.5 shrink-0 rounded-full",
              wakePreview.targets.length > 0 ? "bg-success" : "bg-muted-foreground/45",
            )}
          />
          <span className="min-w-0 truncate">
            {wakePreview.wakesAll
              ? gt`Wakes: all ${plural({ count: wakePreview.targets.length }, { one: part`${{ count: wakePreview.targets.length }} live member`, other: part`${{ count: wakePreview.targets.length }} live members` })}`
              : wakePreview.targets.length > 0
                ? extraWakeCount > 0
                  ? gt`Wakes: ${{ names: previewNames }} +${{ extra: extraWakeCount }}`
                  : gt`Wakes: ${{ names: previewNames }}`
                : gt`Silent note (add @name to wake a member)`}
          </span>
        </div>
      ) : null}
    </div>
  );
}

function SwarmBoardView(props: {
  swarm: AgySwarmSnapshot;
  threadRef: ScopedThreadRef;
  filter: PostFilter;
  onFilterChange: (filter: PostFilter) => void;
  follow: boolean;
  onFollowChange: (follow: boolean) => void;
  focusedSeq?: number | null;
  focusedChannel?: string | null;
  onNavigateToMember?: (name: string) => void;
  onClearFocus?: () => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const timestampFormat = useClientSettings((settings) => settings.timestampFormat);
  const listRef = useRef<LegendListRef | null>(null);
  const composerHandleRef = useRef<BoardComposerHandle | null>(null);
  const [expanded, setExpanded] = useState<ReadonlySet<number>>(() => new Set());
  const [quickFilter, setQuickFilter] = useState<BoardQuickFilter>("all");
  const [localHighlightSeq, setLocalHighlightSeq] = useState<number | null>(null);
  const [unfollowHead, setUnfollowHead] = useState<number | null>(null);
  // Only posts that land while the board is open animate their sender's bee.
  const [openedSeq] = useState(props.swarm.head);
  const [history, setHistory] = useState<{
    swarmId: string;
    posts: ReadonlyArray<AgySwarmPost>;
    hasMore: boolean;
    loading: boolean;
  }>({ swarmId: props.swarm.id, posts: [], hasMore: true, loading: false });

  const canPost = useAtomValue(
    agySwarmEnvironment.post.permissionAtom(props.threadRef.environmentId),
  );
  const loadOlderCommand = useAtomCommand(agySwarmEnvironment.loadPosts, {
    label: "load earlier swarm posts",
  });

  const { filter, onFilterChange } = props;
  const effectiveChannel = filter.channel ?? props.focusedChannel ?? null;
  const effectiveFilter: PostFilter =
    effectiveChannel === filter.channel ? filter : { ...filter, channel: effectiveChannel };

  const olderPosts = history.swarmId === props.swarm.id ? history.posts : [];
  const historyHasMore = history.swarmId === props.swarm.id ? history.hasMore : true;
  const loadingOlder = history.swarmId === props.swarm.id && history.loading;
  const allPosts = mergePosts(olderPosts, props.swarm.posts);
  const earliestSeq = allPosts[0]?.seq ?? props.swarm.oldestIncludedSeq ?? 0;
  const totalPostCount = props.swarm.totalPostCount ?? props.swarm.posts.length;
  const remainingCount = Math.max(0, totalPostCount - allPosts.length);
  const canLoadEarlier = historyHasMore && earliestSeq > 1 && remainingCount > 0;

  const beeByName = buildMemberBeeMap(props.swarm.members);
  const baseFilteredPosts = filterPosts(props.swarm, effectiveFilter, allPosts);
  let signalCount = 0;
  let mentionCount = 0;
  for (const post of baseFilteredPosts) {
    if (matchesBoardQuickFilter(post, "signals")) signalCount += 1;
    if (matchesBoardQuickFilter(post, "mentions")) mentionCount += 1;
  }
  const posts =
    quickFilter === "all"
      ? baseFilteredPosts
      : baseFilteredPosts.filter((post) => matchesBoardQuickFilter(post, quickFilter));

  const channels = channelSummaries(props.swarm, props.threadRef.threadId, allPosts);
  const showChannelRibbon = channels.length > 1 || (channels[0]?.topic.length ?? 0) > 0;
  const activeChannelSummary =
    effectiveChannel !== null
      ? (channels.find((entry) => entry.name === effectiveChannel) ?? null)
      : channels.length === 1
        ? (channels[0] ?? null)
        : null;

  const unreadSeq = firstUnreadSeq(props.swarm, props.threadRef.threadId, posts);
  const highlightedSeq = localHighlightSeq ?? props.focusedSeq ?? null;
  const focusedPostIndex =
    highlightedSeq === null ? -1 : posts.findIndex((post) => post.seq === highlightedSeq);
  const focusedHiddenByFilter =
    highlightedSeq !== null &&
    focusedPostIndex === -1 &&
    allPosts.some((post) => post.seq === highlightedSeq);

  const scrollToFocused = useEffectEvent((index: number) => {
    const list = listRef.current;
    if (!list) return;
    void list.scrollToIndex({
      index,
      animated: true,
      viewPosition: 0.35,
    });
  });

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- scrolls the virtualized LegendList to the externally focused post sequence
  useEffect(() => {
    if (highlightedSeq === null || focusedPostIndex < 0) return;
    scrollToFocused(focusedPostIndex);
  }, [highlightedSeq, focusedPostIndex]);

  const toggleExpanded = useStableCallback((seq: number) =>
    setExpanded((current) => {
      const next = new Set(current);
      if (!next.delete(seq)) next.add(seq);
      return next;
    }),
  );

  const setFollow = (follow: boolean) => {
    props.onFollowChange(follow);
    if (follow) {
      setUnfollowHead(null);
      void listRef.current?.scrollToEnd({ animated: false });
    } else {
      setUnfollowHead(props.swarm.head);
    }
  };

  const handleClearHighlight = () => {
    setLocalHighlightSeq(null);
    props.onClearFocus?.();
  };

  const handleJumpToSeq = useStableCallback((seq: number) => {
    props.onFollowChange(false);
    setUnfollowHead(props.swarm.head);
    setLocalHighlightSeq(seq);
    const indexInCurrent = posts.findIndex((post) => post.seq === seq);
    if (indexInCurrent >= 0) {
      listRef.current?.scrollToIndex({
        index: indexInCurrent,
        animated: true,
        viewPosition: 0.35,
      });
      return;
    }
    const targetPost = allPosts.find((post) => post.seq === seq);
    if (targetPost) {
      setQuickFilter("all");
      onFilterChange({ ...NO_POST_FILTER, channel: null, query: "" });
      props.onClearFocus?.();
      return;
    }
    toastManager.add({
      type: "info",
      title: gt`Post #${{ seq }} is earlier in history`,
      description: gt`Load earlier posts to jump to it.`,
    });
  });

  const handleFilterMember = useStableCallback((memberName: string) => {
    const nextMember = filter.member === memberName ? null : memberName;
    onFilterChange({ ...filter, member: nextMember });
  });

  const handleMentionMember = useStableCallback((memberName: string) => {
    if (props.onNavigateToMember) {
      props.onNavigateToMember(memberName);
      return;
    }
    handleFilterMember(memberName);
  });

  const handleSelectChannel = useStableCallback((channelName: string | null) => {
    if (props.focusedChannel) props.onClearFocus?.();
    onFilterChange({ ...filter, channel: channelName });
  });

  const handleReply = useStableCallback((post: AgySwarmPost) => {
    composerHandleRef.current?.reply(post);
  });

  const handleCite = useStableCallback((seq: number) => {
    composerHandleRef.current?.cite(seq);
  });

  const handleCopy = useStableCallback((post: AgySwarmPost) => {
    if (typeof navigator === "undefined" || !navigator.clipboard) return;
    void navigator.clipboard.writeText(post.text).then(
      () => {
        toastManager.add({
          type: "success",
          title: gt`Copied post #${{ seq: post.seq }}`,
        });
      },
      () => {
        toastManager.add({
          type: "error",
          title: gt`Couldn't copy post`,
        });
      },
    );
  });

  const handleLoadEarlier = async () => {
    if (!canLoadEarlier || loadingOlder) return;
    const swarmId = props.swarm.id;
    setHistory((current) => ({
      swarmId,
      posts: current.swarmId === swarmId ? current.posts : [],
      hasMore: current.swarmId === swarmId ? current.hasMore : true,
      loading: true,
    }));
    const result = await loadOlderCommand({
      environmentId: props.threadRef.environmentId,
      input: {
        threadId: props.threadRef.threadId,
        beforeSeq: earliestSeq,
        limit: 100,
      },
    });
    if (result._tag === "Failure") {
      setHistory((current) =>
        current.swarmId === swarmId ? { ...current, loading: false } : current,
      );
      if (isAtomCommandInterrupted(result)) return;
      toastManager.add({
        type: "error",
        title: gt`Couldn't load earlier posts`,
        description: thrownErrorMessage(squashAtomCommandFailure(result), m) ?? gt`Try again.`,
      });
      return;
    }
    setHistory((current) =>
      current.swarmId !== swarmId
        ? current
        : {
            swarmId,
            posts: mergePosts(result.value.posts, current.posts),
            hasMore: result.value.hasMore,
            loading: false,
          },
    );
  };

  const newPostsSinceUnfollow =
    !props.follow && unfollowHead !== null ? Math.max(0, props.swarm.head - unfollowHead) : 0;
  const hasScopeChips =
    filter.member !== null ||
    effectiveChannel !== null ||
    highlightedSeq !== null ||
    quickFilter !== "all";
  const listExtraData = { unreadSeq, expanded, highlightedSeq, timestampFormat, canPost };

  return (
    <div className="relative flex min-h-0 flex-1 flex-col">
      <div className="flex shrink-0 flex-col gap-1.5 border-b border-border/50 px-4 pt-3 pb-2">
        <div className="flex items-center gap-1">
          <InputGroup className="min-w-0 flex-1">
            <InputGroupAddon>
              <SearchIcon aria-hidden />
            </InputGroupAddon>
            <InputGroupInput
              type="search"
              value={filter.query}
              placeholder={gt`Search board`}
              aria-label={gt`Search posts`}
              onChange={(event) => onFilterChange({ ...filter, query: event.currentTarget.value })}
              onKeyDown={(event) => {
                if (event.key !== "Escape" || !event.currentTarget.value) return;
                event.stopPropagation();
                onFilterChange({ ...filter, query: "" });
              }}
            />
          </InputGroup>
          <BoardFilterMenu
            swarm={props.swarm}
            beeByName={beeByName}
            filter={effectiveFilter}
            onFilterChange={onFilterChange}
          />
          <BoardChannelManagerPopover
            swarm={props.swarm}
            threadRef={props.threadRef}
            onSelectChannel={handleSelectChannel}
          />
          <Tooltip>
            <TooltipTrigger
              render={
                <Toggle
                  size="sm"
                  pressed={props.follow}
                  onPressedChange={setFollow}
                  aria-label={gt`Follow new posts`}
                />
              }
            >
              <ArrowDownToLineIcon />
            </TooltipTrigger>
            <TooltipPopup>
              {props.follow ? gt`Following new posts` : gt`Follow new posts`}
            </TooltipPopup>
          </Tooltip>
        </div>

        {showChannelRibbon ? (
          <div className="flex flex-col gap-1">
            {channels.length > 1 ? (
              <div
                className="flex items-center gap-1 overflow-x-auto pb-0.5"
                data-testid="swarm-board-channels"
              >
                <button
                  type="button"
                  aria-pressed={effectiveChannel === null}
                  onClick={() => handleSelectChannel(null)}
                  className={cn(
                    "inline-flex h-6 shrink-0 cursor-pointer items-center rounded-md px-2 text-xs font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
                    effectiveChannel === null
                      ? "bg-accent text-foreground"
                      : "text-muted-foreground hover:bg-muted/60 hover:text-foreground",
                  )}
                >
                  <T>All</T>
                </button>
                {channels.map((channel) => {
                  const active = effectiveChannel === channel.name;
                  const pill = (
                    <button
                      type="button"
                      aria-pressed={active}
                      onClick={() => handleSelectChannel(active ? null : channel.name)}
                      className={cn(
                        "inline-flex h-6 shrink-0 cursor-pointer items-center gap-1 rounded-md px-2 font-mono text-xs transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
                        active
                          ? "bg-accent font-medium text-foreground"
                          : "text-muted-foreground hover:bg-muted/60 hover:text-foreground",
                      )}
                    >
                      <span>#{channel.name}</span>
                      {channel.unreadCount > 0 ? (
                        <span className="rounded-full bg-info/15 px-1 text-2xs tabular-nums text-info-foreground">
                          {channel.unreadCount}
                        </span>
                      ) : null}
                    </button>
                  );
                  if (!channel.topic) {
                    return <span key={channel.name}>{pill}</span>;
                  }
                  return (
                    <Tooltip key={channel.name}>
                      <TooltipTrigger render={pill} />
                      <TooltipPopup>{channel.topic}</TooltipPopup>
                    </Tooltip>
                  );
                })}
              </div>
            ) : null}
            {activeChannelSummary?.topic ? (
              <p className="truncate text-2xs text-muted-foreground/85">
                <span className="font-mono text-foreground/75">#{activeChannelSummary.name}</span>
                {" · "}
                {activeChannelSummary.topic}
              </p>
            ) : null}
          </div>
        ) : null}

        <div className="flex flex-wrap items-center gap-1">
          {(["all", "signals", "mentions"] as const).map((kind) => {
            const active = quickFilter === kind;
            const count = kind === "signals" ? signalCount : kind === "mentions" ? mentionCount : 0;
            return (
              <button
                key={kind}
                type="button"
                aria-pressed={active}
                onClick={() => setQuickFilter(kind)}
                className={cn(
                  "inline-flex h-6 shrink-0 cursor-pointer items-center gap-1 rounded-md border px-2 text-xs transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
                  active
                    ? "border-border bg-accent font-medium text-foreground"
                    : "border-transparent bg-transparent text-muted-foreground hover:bg-muted/60 hover:text-foreground",
                )}
              >
                <span>{m(QUICK_FILTER_LABELS[kind])}</span>
                {count > 0 ? (
                  <span className="font-mono text-2xs tabular-nums text-muted-foreground">
                    {count}
                  </span>
                ) : null}
              </button>
            );
          })}
          {filter.member !== null ? (
            <span className="inline-flex h-6 items-center gap-1 rounded-md border border-border/70 bg-muted/40 ps-2 pe-1 text-xs text-foreground">
              <span className="truncate font-mono">@{filter.member}</span>
              <button
                type="button"
                aria-label={gt`Clear member filter`}
                onClick={() => onFilterChange({ ...filter, member: null })}
                className="grid size-4 cursor-pointer place-items-center rounded-xs text-muted-foreground hover:bg-accent hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
              >
                <XIcon className="size-3" />
              </button>
            </span>
          ) : null}
          {highlightedSeq !== null ? (
            <span className="inline-flex h-6 items-center gap-1 rounded-md border border-info/35 bg-info/10 ps-2 pe-1 font-mono text-xs text-info-foreground">
              <span>#{highlightedSeq}</span>
              <button
                type="button"
                aria-label={gt`Clear focused post`}
                onClick={handleClearHighlight}
                className="grid size-4 cursor-pointer place-items-center rounded-xs hover:bg-info/20 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
              >
                <XIcon className="size-3" />
              </button>
            </span>
          ) : null}
          {hasScopeChips && (filter.member !== null || effectiveChannel !== null) ? (
            <Button
              variant="ghost-muted"
              size="micro"
              className="ms-auto"
              onClick={() => {
                setQuickFilter("all");
                handleClearHighlight();
                onFilterChange({ ...NO_POST_FILTER, query: filter.query });
              }}
            >
              <T>Reset</T>
            </Button>
          ) : null}
        </div>
        {focusedHiddenByFilter && highlightedSeq !== null ? (
          <div className="flex items-center justify-between gap-2 rounded-md border border-info/30 bg-info/8 px-2.5 py-1 text-xs text-info-foreground">
            <span className="min-w-0 truncate">
              {gt`Post #${{ seq: highlightedSeq }} is hidden by current filters.`}
            </span>
            <Button
              variant="ghost"
              size="micro"
              onClick={() => {
                setQuickFilter("all");
                onFilterChange(NO_POST_FILTER);
              }}
            >
              <T>Show</T>
            </Button>
          </div>
        ) : null}
      </div>

      {canLoadEarlier ? (
        <div className="flex shrink-0 justify-center px-4 pt-1.5 pb-1">
          <Button
            type="button"
            variant="ghost-muted"
            size="xs"
            disabled={loadingOlder}
            onClick={() => void handleLoadEarlier()}
          >
            <ChevronUpIcon />
            {loadingOlder ? (
              <T>Loading earlier posts…</T>
            ) : (
              <T>
                Load earlier posts (<Var>{remainingCount}</Var>)
              </T>
            )}
          </Button>
        </div>
      ) : null}

      {posts.length === 0 ? (
        <Empty size="compact">
          <EmptyHeader>
            <EmptyTitle>
              {allPosts.length === 0 ? <T>No posts yet</T> : <T>No matching posts</T>}
            </EmptyTitle>
            <EmptyDescription>
              {allPosts.length === 0 ? (
                <T>Posts show up here as the agents write them.</T>
              ) : (
                <T>Try another search or filter.</T>
              )}
            </EmptyDescription>
          </EmptyHeader>
        </Empty>
      ) : (
        <LegendList<AgySwarmPost>
          key={`${filter.member ?? ""}|${effectiveChannel ?? ""}|${quickFilter}`}
          ref={listRef}
          data={posts}
          extraData={listExtraData}
          keyExtractor={(post) => String(post.seq)}
          renderItem={({ item }) => (
            <PostRow
              post={item}
              bee={beeFromMap(beeByName, item.from)}
              cue={postCue(item, openedSeq)}
              unreadDivider={item.seq === unreadSeq}
              expanded={expanded.has(item.seq)}
              highlighted={item.seq === highlightedSeq}
              canPost={canPost}
              maxSeq={props.swarm.head}
              canNavigateMember={props.onNavigateToMember !== undefined}
              onToggleExpanded={toggleExpanded}
              onFilterMember={handleFilterMember}
              onMentionMember={handleMentionMember}
              onMentionChannel={handleSelectChannel}
              onJumpToSeq={handleJumpToSeq}
              onReply={handleReply}
              onCite={handleCite}
              onCopy={handleCopy}
              timestampFormat={timestampFormat}
              threadRef={props.threadRef}
            />
          )}
          estimatedItemSize={76}
          drawDistance={480}
          initialScrollAtEnd={highlightedSeq === null}
          maintainScrollAtEnd={
            props.follow && highlightedSeq === null ? MAINTAIN_SCROLL_AT_END : false
          }
          maintainScrollAtEndThreshold={0.1}
          className="min-h-0 flex-1 overscroll-contain pb-2"
        />
      )}

      {newPostsSinceUnfollow > 0 ? (
        <div className="pointer-events-none flex shrink-0 justify-center px-4 pb-2">
          <button
            type="button"
            onClick={() => setFollow(true)}
            className="pointer-events-auto inline-flex h-7 cursor-pointer items-center gap-1.5 rounded-full border border-info/35 bg-popover px-3 text-xs font-medium text-info-foreground shadow-sm transition-colors hover:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
          >
            <ArrowDownIcon aria-hidden className="size-3" />
            <span>
              {gt`${plural({ count: newPostsSinceUnfollow }, { one: part`${{ count: newPostsSinceUnfollow }} new post`, other: part`${{ count: newPostsSinceUnfollow }} new posts` })}`}
            </span>
          </button>
        </div>
      ) : null}

      {canPost ? (
        <BoardComposer
          swarm={props.swarm}
          beeByName={beeByName}
          threadRef={props.threadRef}
          defaultChannel={effectiveChannel ?? MAIN_CHANNEL}
          composerHandleRef={composerHandleRef}
          onPosted={() => setFollow(true)}
        />
      ) : null}
    </div>
  );
}

export const SwarmBoard = memo(
  SwarmBoardView,
  (previous, next) =>
    areSwarmBoardSnapshotsEqual(previous.swarm, next.swarm) &&
    previous.threadRef.environmentId === next.threadRef.environmentId &&
    previous.threadRef.threadId === next.threadRef.threadId &&
    previous.filter.member === next.filter.member &&
    previous.filter.channel === next.filter.channel &&
    previous.filter.query === next.filter.query &&
    previous.follow === next.follow &&
    previous.focusedSeq === next.focusedSeq &&
    previous.focusedChannel === next.focusedChannel &&
    previous.onFilterChange === next.onFilterChange &&
    previous.onFollowChange === next.onFollowChange &&
    previous.onNavigateToMember === next.onNavigateToMember &&
    previous.onClearFocus === next.onClearFocus,
);
