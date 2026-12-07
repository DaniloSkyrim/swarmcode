// Pure swarm board model: membership, posts, mentions, who wakes, and stall detection.
// Persistence, threads and wakes live in AgySwarm.ts.
import type {
  AgyBotBudgetStatus,
  AgyFallbackModelEntry,
  AgyOperationalBudget,
  AgySwarmKind,
  AgySwarmMemberFailureClass,
  AgySwarmPlan,
  AgySwarmPostKind,
  AgySwarmStrategyMode,
  BotBeePersonality,
  BotId,
  ThreadId,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";

import { globPatternsOverlap } from "./swarmDag.ts";

export const COORDINATOR = "coordinator";
export const MAIN_CHANNEL = "main";
const RESERVED_NAMES = new Set([COORDINATOR, "all", "user"]);

export interface StoredMemberMetrics {
  turns: number;
  inputTokens: number;
  outputTokens: number;
  cachedInputTokens: number;
  reasoningTokens: number;
  totalTokens: number;
  lastContextTokens?: number;
  maxContextTokens?: number | null;
  compactionCount?: number;
}

export const emptyMetrics = (): StoredMemberMetrics => ({
  turns: 0,
  inputTokens: 0,
  outputTokens: 0,
  cachedInputTokens: 0,
  reasoningTokens: 0,
  totalTokens: 0,
});

export function sumMetrics(
  entries: ReadonlyArray<StoredMemberMetrics | undefined>,
): StoredMemberMetrics {
  const total = emptyMetrics();
  let compactions = 0;
  for (const item of entries) {
    if (item === undefined) continue;
    total.turns += item.turns;
    total.inputTokens += item.inputTokens;
    total.outputTokens += item.outputTokens;
    total.cachedInputTokens += item.cachedInputTokens;
    total.reasoningTokens += item.reasoningTokens;
    total.totalTokens += item.totalTokens;
    compactions += item.compactionCount ?? 0;
  }
  if (compactions > 0) total.compactionCount = compactions;
  return total;
}

export interface StoredWakeRollback {
  readonly lastReadSeq: number;
  readonly lastDeliveredWakeSeq?: number | undefined;
  readonly lastReadSeqByChannel?: Record<string, number> | undefined;
  readonly rungSeq?: number | undefined;
  readonly wakeSeqs: number[];
}

export interface StoredWakeBatch {
  readonly members: string[];
  readonly doneMembers: string[];
  readonly createdAt: string;
  readonly timeoutMs?: number | undefined;
}

export interface StoredMember {
  readonly name: string;
  readonly threadId: string;
  readonly role: "coordinator" | "worker";
  readonly addedBy: string;
  instanceId: string | null;
  model: string | null;
  readonly workspace: "inherit" | "worktree";
  worktreePath?: string | null;
  branch?: string | null;
  /** Worker branch HEAD SHA last landed via `t3_swarm{action:"land"}` (covers squash/cherry-pick). */
  landedBranchSha?: string | null;
  owns?: string[];
  canManage?: boolean;
  readOnly?: boolean;
  scratchDir?: string | null;
  channels: string[];
  readonly brief: string | null;
  readonly createdAt: string;
  killedAt: string | null;
  lastReadSeq: number;
  /** Per-channel read cursor so private-channel members advance without skipping `#main`. */
  lastReadSeqByChannel?: Record<string, number>;
  /** Highest seq already handed to the member's thread as a wake message. */
  lastWakeSeq: number;
  /** Highest seq already delivered to the member in a wake message (persisted across restarts). */
  lastDeliveredWakeSeq?: number;
  /** Saved read cursors for the most recent queued wake, restored if that turn fails/interrupts. */
  pendingWakeRollback?: StoredWakeRollback | null;
  /** Monotonic wake retry counter bumped on rollback so redelivered wakes get fresh IDs. */
  wakeAttempt?: number;
  /** Last structured terminal failure class for this member (cleared on next completed turn). */
  lastFailureClass?: AgySwarmMemberFailureClass | null;
  /** Provider reset timestamp when `lastFailureClass === "usage_limit"`. */
  lastFailureResetAt?: string | null;
  /** `swarm_wait{mentions_only:false}` parks the member on any post in its channels. */
  wakeOnAny: boolean;
  metrics?: StoredMemberMetrics;
  reasoningEffort?: string | null;
  botId?: BotId | null;
  botName?: string | null;
  botHandle?: string | null;
  botBeePersonality?: BotBeePersonality | null;
  paused?: boolean;
  fallbackModels?: ReadonlyArray<AgyFallbackModelEntry>;
  failoverCount?: number;
  activeFailoverFrom?: string | null;
  budget?: AgyOperationalBudget | null;
  budgetStatus?: AgyBotBudgetStatus;
  estimatedCostUsd?: number;
}

export interface StoredPost {
  readonly seq: number;
  readonly from: string;
  readonly text: string;
  readonly mentions: string[];
  readonly channel: string;
  readonly kind: AgySwarmPostKind;
  readonly createdAt: string;
  spillPath?: string | undefined;
}

export interface StoredChannel {
  readonly name: string;
  topic: string;
  readonly createdBy: string;
  archived: boolean;
}

export interface StallAlert {
  readonly key: string;
  readonly count: number;
  readonly lastAt: string;
  readonly headAtAlert: number;
}

export interface StoredSwarm {
  readonly version: 1;
  readonly id: string;
  kind: AgySwarmKind;
  title: string;
  readonly projectId: string;
  readonly coordinatorThreadId: string;
  readonly createdAt: string;
  doneAt: string | null;
  plan: AgySwarmPlan | null;
  channels: StoredChannel[];
  members: StoredMember[];
  posts: StoredPost[];
  stall: StallAlert | null;
  /** Active `batch_done` wake barriers persisted across server restarts. */
  activeWakeBatches?: StoredWakeBatch[];
  originBotId?: BotId;
  originThreadId?: ThreadId;
  pendingConsolidationId?: string;
  latestConsolidationId?: string | null;
  pendingStrategy?: AgySwarmStrategyMode;
  landedStats?: {
    filesChanged: number;
    insertions: number;
    deletions: number;
    commitsLanded: number;
  };
}

export function newSwarm(input: {
  readonly id: string;
  readonly kind: AgySwarmKind;
  readonly projectId: string;
  readonly coordinatorThreadId: string;
  readonly instanceId: string | null;
  readonly model: string | null;
  readonly now: string;
}): StoredSwarm {
  return {
    version: 1,
    id: input.id,
    kind: input.kind,
    title: "Swarm",
    projectId: input.projectId,
    coordinatorThreadId: input.coordinatorThreadId,
    createdAt: input.now,
    doneAt: null,
    plan: null,
    channels: [{ name: MAIN_CHANNEL, topic: "", createdBy: COORDINATOR, archived: false }],
    members: [
      {
        name: COORDINATOR,
        threadId: input.coordinatorThreadId,
        role: "coordinator",
        addedBy: "user",
        instanceId: input.instanceId,
        model: input.model,
        workspace: "inherit",
        channels: [MAIN_CHANNEL],
        brief: null,
        createdAt: input.now,
        killedAt: null,
        lastReadSeq: 0,
        lastWakeSeq: 0,
        wakeOnAny: false,
      },
    ],
    posts: [],
    stall: null,
  };
}

export const head = (swarm: StoredSwarm): number => swarm.posts.at(-1)?.seq ?? 0;

export function memberByThread(swarm: StoredSwarm, threadId: string): StoredMember | undefined {
  return swarm.members.find((member) => member.threadId === threadId);
}

export function memberByName(swarm: StoredSwarm, name: string): StoredMember | undefined {
  return swarm.members.find((member) => member.name === name);
}

export const isLive = (member: StoredMember): boolean => member.killedAt === null;

export const canManageSwarm = (member: StoredMember): boolean =>
  member.role === "coordinator" || member.canManage === true;

/** `fix` names the group `fix-1`..`fix-k`; a member's own name always matches. */
export function membersNamed(swarm: StoredSwarm, name: string): StoredMember[] {
  return swarm.members.filter(
    (member) =>
      member.name === name ||
      (member.name.startsWith(`${name}-`) && /^\d+$/u.test(member.name.slice(name.length + 1))),
  );
}

export function validateNewName(swarm: StoredSwarm, name: string): string | null {
  if (!/^[a-z0-9][a-z0-9_-]{0,39}$/u.test(name)) {
    return `"${name}" is not a valid member name: use lowercase letters, digits, '-' and '_', starting with a letter or digit.`;
  }
  if (RESERVED_NAMES.has(name) || name.startsWith(`${COORDINATOR}-`)) {
    return `"${name}" is reserved.`;
  }
  if (memberByName(swarm, name) !== undefined) {
    return `"${name}" is taken${memberByName(swarm, name)?.killedAt === null ? "" : " by a killed member; killed names cannot be reused"}.`;
  }
  return null;
}

export interface OwnershipOverlap {
  readonly member: string;
  readonly ownPath: string;
  readonly otherPath: string;
}

function ownershipPathsOverlap(leftRaw: string, rightRaw: string): boolean {
  return globPatternsOverlap(leftRaw, rightRaw);
}

/**
 * Finds path overlaps between a candidate shared-workspace worker and other live shared-workspace
 * workers. Workers with `workspace:"worktree"` are isolated and never collide.
 */
export function findOwnershipOverlaps(
  members: ReadonlyArray<
    Pick<StoredMember, "name" | "workspace" | "killedAt"> & {
      readonly owns?: ReadonlyArray<string> | undefined;
    }
  >,
  candidate: {
    readonly name: string;
    readonly workspace: "inherit" | "worktree";
    readonly owns: ReadonlyArray<string>;
  },
): OwnershipOverlap[] {
  if (candidate.workspace !== "inherit" || candidate.owns.length === 0) return [];
  const overlaps: OwnershipOverlap[] = [];
  for (const other of members) {
    if (other.killedAt !== null || other.name === candidate.name) continue;
    if (other.workspace !== "inherit" || !other.owns || other.owns.length === 0) continue;
    for (const ownPath of candidate.owns) {
      for (const otherPath of other.owns) {
        if (ownershipPathsOverlap(ownPath, otherPath)) {
          overlaps.push({ member: other.name, ownPath, otherPath });
        }
      }
    }
  }
  return overlaps;
}

const MENTION_PATTERN = /(^|[^\w@])@(#?[a-z0-9][a-z0-9_-]*)/gu;

function matchFencePrefix(
  line: string,
): { readonly char: "`" | "~"; readonly len: number; readonly rest: string } | null {
  let i = 0;
  while (i < line.length && i < 3 && line[i] === " ") i++;
  const ch = line[i];
  if (ch !== "`" && ch !== "~") return null;
  let j = i;
  while (j < line.length && line[j] === ch) j++;
  const len = j - i;
  if (len < 3) return null;
  return { char: ch, len, rest: line.slice(j) };
}

function stripFencedCodeBlocks(text: string): string {
  const lines = text.split("\n");
  const out: string[] = [];
  let fence: { readonly char: "`" | "~"; readonly len: number } | null = null;
  for (const rawLine of lines) {
    const line = rawLine.endsWith("\r") ? rawLine.slice(0, -1) : rawLine;
    const matched = matchFencePrefix(line);
    if (fence === null) {
      if (matched !== null && (matched.char === "~" || !matched.rest.includes("`"))) {
        fence = { char: matched.char, len: matched.len };
        out.push(" ");
        continue;
      }
      out.push(rawLine);
    } else if (
      matched !== null &&
      matched.char === fence.char &&
      matched.len >= fence.len &&
      /^[ \t]*$/u.test(matched.rest)
    ) {
      fence = null;
      out.push(" ");
    } else {
      out.push(" ");
    }
  }
  return out.join("\n");
}

function stripInlineCodeSpans(text: string): string {
  let out = "";
  let i = 0;
  while (i < text.length) {
    if (text[i] !== "`") {
      const nextTick = text.indexOf("`", i);
      if (nextTick === -1) {
        out += text.slice(i);
        break;
      }
      out += text.slice(i, nextTick);
      i = nextTick;
      continue;
    }
    let openEnd = i;
    while (openEnd < text.length && text[openEnd] === "`") openEnd++;
    const openLen = openEnd - i;
    let closeEnd = -1;
    let scan = openEnd;
    while (scan < text.length) {
      const tick = text.indexOf("`", scan);
      if (tick === -1) break;
      let runEnd = tick;
      while (runEnd < text.length && text[runEnd] === "`") runEnd++;
      if (runEnd - tick === openLen) {
        closeEnd = runEnd;
        break;
      }
      scan = runEnd;
    }
    if (closeEnd !== -1) {
      out += " ";
      i = closeEnd;
    } else {
      out += text.slice(i, openEnd);
      i = openEnd;
    }
  }
  return out;
}

/** Strips fenced code blocks and inline backtick spans so code snippets never trigger mentions or markers. */
export function stripCodeSpans(text: string): string {
  return stripInlineCodeSpans(stripFencedCodeBlocks(text));
}

/** Resolved mention targets as written: member names, group prefixes, `all`, `#channel`. */
function parseMentions(swarm: StoredSwarm, text: string): string[] {
  const found: string[] = [];
  const searchable = stripCodeSpans(text);
  for (const match of searchable.matchAll(MENTION_PATTERN)) {
    const token = match[2];
    if (token === undefined) continue;
    const known =
      token === "all" ||
      (token.startsWith("#") &&
        swarm.channels.some((channel) => channel.name === token.slice(1))) ||
      membersNamed(swarm, token).length > 0;
    if (known && !found.includes(token)) found.push(token);
  }
  return found;
}

export function visibleTo(member: StoredMember, post: StoredPost): boolean {
  if (member.role === "coordinator") return true;
  return post.channel === MAIN_CHANNEL || member.channels.includes(post.channel);
}

function mentionsMember(swarm: StoredSwarm, post: StoredPost, member: StoredMember): boolean {
  return post.mentions.some((token) => {
    if (token === "all") return true;
    if (token.startsWith("#")) {
      const channel = token.slice(1);
      return (
        channel !== MAIN_CHANNEL &&
        (member.role === "coordinator" || member.channels.includes(channel))
      );
    }
    return membersNamed(swarm, token).some((named) => named.name === member.name);
  });
}

/** Members that should be woken by a post: visible to them, and named or parked on anything. */
export function wakeTargets(swarm: StoredSwarm, post: StoredPost): StoredMember[] {
  return swarm.members.filter(
    (member) =>
      isLive(member) &&
      member.name !== post.from &&
      visibleTo(member, post) &&
      (mentionsMember(swarm, post, member) || member.wakeOnAny),
  );
}

/** Live members explicitly named by @name/@group who cannot read the post's private channel. */
export function hiddenMentionedMembers(swarm: StoredSwarm, post: StoredPost): string[] {
  if (post.channel === MAIN_CHANNEL) return [];
  const hidden: string[] = [];
  for (const token of post.mentions) {
    if (token === "all" || token.startsWith("#")) continue;
    for (const member of membersNamed(swarm, token)) {
      if (
        isLive(member) &&
        member.name !== post.from &&
        !visibleTo(member, post) &&
        !hidden.includes(member.name)
      ) {
        hidden.push(member.name);
      }
    }
  }
  return hidden;
}

/**
 * The posts a member should be rung for: those that named it after its last read, up to its last
 * wake, unless it was already rung for them (`rungSeq`). Empty when there is nothing new.
 */
export function unreadWakePosts(
  swarm: StoredSwarm,
  member: StoredMember,
  rungSeq: number,
): StoredPost[] {
  const deliveredFloor = Math.max(member.lastReadSeq, member.lastDeliveredWakeSeq ?? 0, rungSeq);
  if (!isLive(member) || member.lastWakeSeq <= deliveredFloor) return [];
  return swarm.posts.filter(
    (post) =>
      post.seq > deliveredFloor &&
      post.seq <= member.lastWakeSeq &&
      wakeTargets({ ...swarm, members: [member] }, post).length > 0,
  );
}

/**
 * Filters routine board noise from default reads and auto-wakes: other members' briefs and
 * zero-mention lifecycle notices (`killed`, `switched`, `retried`). Direct `@<reader>`/`@all`
 * system alerts, stalls, and regular posts remain visible by default.
 */
export function isReadableByDefault(reader: StoredMember, post: StoredPost): boolean {
  if (post.kind === "brief") return post.mentions.includes(reader.name);
  if (post.kind === "system") return post.mentions.length > 0;
  return true;
}

/** Effective read cursor for a member in a specific channel. */
export function effectiveReadSeqForChannel(member: StoredMember, channel: string): number {
  return Math.max(member.lastReadSeq, member.lastReadSeqByChannel?.[channel] ?? 0);
}

/** All visible posts after `member`'s read cursor written by others (excluding default noise), in board order. */
export function unreadVisiblePosts(swarm: StoredSwarm, member: StoredMember): StoredPost[] {
  return swarm.posts.filter(
    (post) =>
      post.seq > effectiveReadSeqForChannel(member, post.channel) &&
      post.from !== member.name &&
      visibleTo(member, post) &&
      isReadableByDefault(member, post),
  );
}

export function appendPost(
  swarm: StoredSwarm,
  input: {
    readonly from: string;
    readonly text: string;
    readonly channel?: string | undefined;
    readonly kind?: AgySwarmPostKind;
    readonly briefTarget?: string | undefined;
    readonly now: string;
  },
): StoredPost | { readonly refused: string } {
  const author = memberByName(swarm, input.from);
  const channel =
    input.channel ??
    (author?.role === "coordinator"
      ? MAIN_CHANNEL
      : (author?.channels.find((name) => name !== MAIN_CHANNEL) ?? MAIN_CHANNEL));
  const target = swarm.channels.find((candidate) => candidate.name === channel);
  if (target === undefined) return { refused: `Channel #${channel} does not exist.` };
  if (target.archived) return { refused: `Channel #${channel} is archived.` };
  if (/(^|[^\w@])@#main\b/u.test(stripCodeSpans(input.text))) {
    return { refused: "@#main is refused: use @all to address everyone." };
  }
  const kind = input.kind ?? "post";
  const post: StoredPost = {
    seq: head(swarm) + 1,
    from: input.from,
    text: input.text,
    mentions:
      kind === "brief" && input.briefTarget !== undefined
        ? [input.briefTarget]
        : parseMentions(swarm, input.text),
    channel,
    kind,
    createdAt: input.now,
  };
  swarm.posts.push(post);
  // Advance only when contiguous so posting mid-turn never skips unread posts from peers.
  if (author !== undefined && author.lastReadSeq === post.seq - 1) {
    author.lastReadSeq = post.seq;
  }
  if (
    post.from === COORDINATOR &&
    post.kind === "post" &&
    /^\s*\[done\]/iu.test(post.text) &&
    post.mentions.length === 0
  ) {
    swarm.doneAt = input.now;
  }
  // A new member's brief or a user message addressing someone reopens a finished board.
  if (post.kind === "brief" || (post.from === "user" && post.mentions.length > 0)) {
    swarm.doneAt = null;
  }
  return post;
}

export function readPosts(
  swarm: StoredSwarm,
  reader: StoredMember,
  input: {
    readonly since: number;
    readonly limit: number;
    readonly channel?: string | undefined;
    readonly seqs?: ReadonlyArray<number> | undefined;
    readonly includeBriefs?: boolean | undefined;
    readonly includeSystem?: boolean | undefined;
  },
): StoredPost[] {
  if (input.seqs !== undefined && input.seqs.length > 0) {
    const wanted = new Set(input.seqs);
    return swarm.posts
      .filter((post) => wanted.has(post.seq) && visibleTo(reader, post))
      .slice(0, input.limit);
  }
  return swarm.posts
    .filter((post) => post.seq > input.since)
    .filter((post) => {
      if (!visibleTo(reader, post)) return false;
      if (input.channel !== undefined && input.channel !== "*" && post.channel !== input.channel) {
        return false;
      }
      if (post.kind === "brief" && input.includeBriefs !== true) {
        return post.mentions.includes(reader.name);
      }
      if (post.kind === "system" && input.includeSystem !== true) {
        return post.mentions.length > 0;
      }
      return true;
    })
    .slice(0, input.limit);
}

export const MAX_INLINE_POST_CHARS = 2_400;

export interface FormatPostOptions {
  readonly maxChars?: number | undefined;
}

function formatCompactTimestamp(iso: string): string {
  return iso.length >= 19 && iso[10] === "T" ? iso.slice(11, 19) : iso;
}

export function formatPost(post: StoredPost, options?: FormatPostOptions): string {
  const channel = post.channel === MAIN_CHANNEL ? "" : ` #${post.channel}`;
  const prefix = `#${post.seq} ${post.from}${channel} (${formatCompactTimestamp(post.createdAt)}): `;
  const maxChars = options?.maxChars;
  if (maxChars !== undefined && post.text.length > maxChars) {
    const truncated = post.text.slice(0, Math.max(1, maxChars)).trimEnd();
    const omitted = post.text.length - truncated.length;
    const hint =
      post.spillPath !== undefined
        ? `full text at ${post.spillPath} or read_board{seqs:[${post.seq}]}`
        : `read_board{seqs:[${post.seq}]} for full text`;
    return `${prefix}${truncated}… [truncated ${omitted} chars; ${hint}]`;
  }
  return `${prefix}${post.text}`;
}

/**
 * The oldest posts that fit in `maxChars` once formatted, always at least one, so a reader pages
 * forward in board order. A tool result stays in the caller's context for every later model call.
 */
export function takePostsWithinChars(
  posts: ReadonlyArray<StoredPost>,
  maxChars: number,
  formatOptions?: FormatPostOptions,
): StoredPost[] {
  const taken: StoredPost[] = [];
  let chars = 0;
  for (const post of posts) {
    const len = formatPost(post, formatOptions).length + 1;
    if (taken.length > 0 && chars + len > maxChars) break;
    taken.push(post);
    chars += len;
  }
  return taken;
}

export interface MemberLiveState {
  readonly name: string;
  readonly state: "working" | "waiting" | "needs-input" | "stopped" | "killed";
  readonly lastPostSeq: number | null;
  readonly needsInputSinceMs?: number | null | undefined;
  readonly preparingSinceMs?: number | null | undefined;
  readonly lastActivityMs?: number | null | undefined;
  readonly role?: "coordinator" | "worker" | undefined;
}

export function isStoredSwarm(value: unknown): value is StoredSwarm {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return false;
  const record = value as Record<string, unknown>;
  if (
    record.version !== 1 ||
    typeof record.id !== "string" ||
    record.id.length === 0 ||
    typeof record.title !== "string" ||
    typeof record.projectId !== "string" ||
    typeof record.coordinatorThreadId !== "string" ||
    typeof record.createdAt !== "string" ||
    (record.doneAt !== null && typeof record.doneAt !== "string") ||
    !Array.isArray(record.members) ||
    !Array.isArray(record.posts) ||
    !Array.isArray(record.channels)
  ) {
    return false;
  }
  return record.members.every(
    (member) =>
      member !== null &&
      typeof member === "object" &&
      !Array.isArray(member) &&
      typeof (member as Record<string, unknown>).name === "string" &&
      typeof (member as Record<string, unknown>).threadId === "string" &&
      Array.isArray((member as Record<string, unknown>).channels),
  );
}

export function lastPostSeq(swarm: StoredSwarm, name: string): number | null {
  for (let index = swarm.posts.length - 1; index >= 0; index--) {
    const post = swarm.posts[index];
    if (post !== undefined && post.from === name && post.kind !== "brief") return post.seq;
  }
  return null;
}

export function lastPostSeqByMember(swarm: StoredSwarm): Map<string, number> {
  const result = new Map<string, number>();
  const remaining = new Set(swarm.members.map((member) => member.name));
  for (let index = swarm.posts.length - 1; index >= 0 && remaining.size > 0; index--) {
    const post = swarm.posts[index];
    if (post === undefined || post.kind === "brief" || !remaining.has(post.from)) continue;
    result.set(post.from, post.seq);
    remaining.delete(post.from);
  }
  return result;
}

export function postsBeforeSeq(
  posts: ReadonlyArray<StoredPost>,
  beforeSeq: number,
  limit: number,
): { readonly posts: ReadonlyArray<StoredPost>; readonly hasMore: boolean } {
  let low = 0;
  let high = posts.length;
  while (low < high) {
    const mid = (low + high) >>> 1;
    if (posts[mid]!.seq < beforeSeq) low = mid + 1;
    else high = mid;
  }
  const end = low;
  const boundedLimit = Number.isNaN(limit) ? 0 : Math.max(0, Math.floor(limit));
  const start = Math.max(0, end - boundedLimit);
  return {
    posts: posts.slice(start, end),
    hasMore: start > 0,
  };
}

export function lastNonStallPost(swarm: StoredSwarm): StoredPost | undefined {
  for (let index = swarm.posts.length - 1; index >= 0; index--) {
    const post = swarm.posts[index];
    if (post !== undefined && post.kind !== "stall") return post;
  }
  return undefined;
}

function nonStallHead(swarm: StoredSwarm): number {
  return lastNonStallPost(swarm)?.seq ?? 0;
}

const DEFAULT_PREPARING_STALL_MS = 3 * 60_000;
const DEFAULT_SILENT_HANG_MS = 6 * 60_000;

/**
 * The server-side stall monitor. A swarm is stalled when no live member is working, the
 * coordinator has not posted `[done]`, and the board has been quiet for `quietMs` — or when
 * a live worker is stuck in "Preparing workspace" or silently hung with no tool/turn activity.
 * Returns the one post to make, or null.
 */
export function detectStall(
  swarm: StoredSwarm,
  states: ReadonlyArray<MemberLiveState>,
  input: {
    readonly nowMs: number;
    readonly quietMs: number;
    readonly repeatMs: number;
    readonly preparingStallMs?: number;
    readonly silentHangMs?: number;
  },
): { readonly to: string; readonly text: string; readonly key: string } | null {
  if (swarm.doneAt !== null) return null;
  const live = states.filter((state) => state.state !== "killed");
  if (live.length <= 1) return null;

  const preparingStallMs = input.preparingStallMs ?? DEFAULT_PREPARING_STALL_MS;
  const silentHangMs = input.silentHangMs ?? DEFAULT_SILENT_HANG_MS;
  let alert: { to: string; text: string; key: string } | null = null;

  const stuckPreparing = live.filter(
    (state) =>
      state.state === "working" &&
      state.preparingSinceMs != null &&
      input.nowMs - state.preparingSinceMs >= preparingStallMs,
  );
  if (stuckPreparing.length > 0) {
    const earliestMs = Math.min(...stuckPreparing.map((state) => state.preparingSinceMs!));
    const since = DateTime.formatIso(DateTime.makeUnsafe(earliestMs)).slice(11, 16);
    const names = stuckPreparing.map((state) => state.name).toSorted();
    const joined = names.join(", ");
    alert = {
      to: COORDINATOR,
      key: `preparing-stall:${names.join(",")}:${nonStallHead(swarm)}`,
      text: `@coordinator [stall] ${joined} ${names.length === 1 ? "has" : "have"} been stuck in "Preparing workspace" since ${since} UTC. Retry, check worktree setup, or kill and respawn.`,
    };
  }

  if (alert === null) {
    const silentHung = live.filter(
      (state) =>
        state.state === "working" &&
        state.role !== "coordinator" &&
        state.name !== COORDINATOR &&
        state.lastActivityMs != null &&
        input.nowMs - state.lastActivityMs >= silentHangMs,
    );
    if (silentHung.length > 0) {
      const earliestMs = Math.min(...silentHung.map((state) => state.lastActivityMs!));
      const since = DateTime.formatIso(DateTime.makeUnsafe(earliestMs)).slice(11, 16);
      const names = silentHung.map((state) => state.name).toSorted();
      const joined = names.join(", ");
      alert = {
        to: COORDINATOR,
        key: `silent-hang:${names.join(",")}:${nonStallHead(swarm)}`,
        text: `@coordinator [stall] ${joined} ${names.length === 1 ? "has" : "have"} been working with no turn/tool activity since ${since} UTC. Check ${names.length === 1 ? "its thread" : "their threads"}, retry, or kill and replace.`,
      };
    }
  }

  if (alert === null) {
    if (live.some((state) => state.state === "working")) return null;
    const last = swarm.posts.at(-1);
    if (last === undefined) return null;
    const lastPostMs = Date.parse(last.createdAt);

    const needsInputMembers = live.filter((state) => state.state === "needs-input");
    if (needsInputMembers.length > 0) {
      const overdue = needsInputMembers.filter(
        (state) => input.nowMs - (state.needsInputSinceMs ?? lastPostMs) >= input.quietMs,
      );
      if (overdue.length === 0) return null;
      const earliestMs = Math.min(...overdue.map((state) => state.needsInputSinceMs ?? lastPostMs));
      const since = DateTime.formatIso(DateTime.makeUnsafe(earliestMs)).slice(11, 16);
      const names = overdue.map((state) => state.name).toSorted();
      const joined = names.join(", ");
      alert = {
        to: COORDINATOR,
        key: `needs-input:${names.join(",")}:${nonStallHead(swarm)}`,
        text: `@coordinator [stall] ${joined} ${names.length === 1 ? "has" : "have"} been waiting for user input/approval since ${since} UTC while everyone else is idle. Resolve the pending prompt or switch approach.`,
      };
    } else {
      if (input.nowMs - lastPostMs < input.quietMs) return null;
    }

    const coordinator = memberByName(swarm, COORDINATOR);
    const lastNonStall = lastNonStallPost(swarm);
    const since = (lastNonStall ?? last).createdAt.slice(11, 16);

    const unaddressed =
      alert !== null
        ? []
        : swarm.posts.filter(
            (post) =>
              post.kind === "post" &&
              post.from !== COORDINATOR &&
              post.mentions.length === 0 &&
              (coordinator === undefined ||
                post.seq > effectiveReadSeqForChannel(coordinator, post.channel)),
          );
    if (unaddressed.length > 0) {
      const refs = unaddressed.map((post) => `#${post.seq} (${post.from})`).join(", ");
      alert = {
        to: COORDINATOR,
        key: `unaddressed:${unaddressed.at(-1)?.seq}`,
        text: `@coordinator [stall] ${refs} addressed nobody; everyone has been waiting since ${since} UTC.`,
      };
    }

    // Workers who finished but only talked to each other leave the coordinator asleep; it decides
    // what happens next, so it hears first, before anyone is nudged to answer a peer.
    const unread = swarm.posts.filter(
      (post) =>
        post.kind === "post" &&
        post.from !== COORDINATOR &&
        (coordinator === undefined ||
          post.seq > effectiveReadSeqForChannel(coordinator, post.channel)),
    );
    if (alert === null && unread.length > 0) {
      const refs = unread.map((post) => `#${post.seq} (${post.from})`).join(", ");
      alert = {
        to: COORDINATOR,
        key: `unread:${unread.at(-1)?.seq}`,
        text: `@coordinator [stall] everyone has been waiting since ${since} UTC and you have not read ${refs}. Read them, then hand out the next step by name or post [done].`,
      };
    }

    if (alert === null) {
      for (const member of swarm.members) {
        if (!isLive(member) || member.role === "coordinator") continue;
        const own = lastPostSeq(swarm, member.name) ?? 0;
        const mention = swarm.posts.find(
          (post) =>
            post.seq > own &&
            post.from !== member.name &&
            post.kind !== "stall" &&
            visibleTo(member, post) &&
            mentionsMember(swarm, post, member),
        );
        if (mention === undefined) continue;
        const key = `unanswered:${member.name}:${mention.seq}`;
        const pinged = swarm.stall?.key === key;
        alert = pinged
          ? {
              to: COORDINATOR,
              key: `${key}:escalated`,
              text: `@coordinator [stall] ${member.name} has not answered #${mention.seq} since ${since} UTC, even after a reminder. Its turn may have failed or run out of quota: check its thread or switch its model.`,
            }
          : { to: member.name, key, text: `@${member.name} [stall] #${mention.seq} is for you.` };
        break;
      }
    }

    if (alert === null) {
      const roster = live
        .filter((state) => state.name !== COORDINATOR)
        .map(
          (state) =>
            `${state.name} (last post ${state.lastPostSeq === null ? "none" : `#${state.lastPostSeq}`})`,
        )
        .join(", ");
      alert = {
        to: COORDINATOR,
        key: `idle:${nonStallHead(swarm)}`,
        text: `@coordinator [stall] every member is waiting and the job is not done: ${roster}. Hand out the next step by name, or post [done] if it is finished.`,
      };
    }
  }

  const previous = swarm.stall;
  if (previous !== null && previous.key === alert.key) {
    if (previous.count >= 3) return null;
    if (
      input.nowMs - Date.parse(previous.lastAt) < input.repeatMs &&
      previous.headAtAlert === head(swarm)
    ) {
      return null;
    }
  }
  return alert;
}

export function graphEdges(swarm: StoredSwarm): Array<{ from: string; to: string; count: number }> {
  const counts = new Map<string, number>();
  for (const post of swarm.posts) {
    for (const token of post.mentions) {
      const targets =
        token === "all"
          ? swarm.members.filter((member) => member.name !== post.from)
          : token.startsWith("#")
            ? swarm.members.filter((member) => member.channels.includes(token.slice(1)))
            : membersNamed(swarm, token);
      for (const target of targets) {
        if (target.name === post.from) continue;
        const key = `${post.from}\u0000${target.name}`;
        counts.set(key, (counts.get(key) ?? 0) + 1);
      }
    }
  }
  return [...counts].map(([key, count]) => {
    const [from = "", to = ""] = key.split("\u0000");
    return { from, to, count };
  });
}
