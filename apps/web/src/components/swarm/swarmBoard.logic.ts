import type {
  AgySwarmMember,
  AgySwarmMetrics,
  AgySwarmPlan,
  AgySwarmPost,
  AgySwarmSnapshot,
} from "@t3tools/contracts";

export const MAIN_CHANNEL = "main";
const COORDINATOR = "coordinator";

export interface BeeColors {
  readonly queen: boolean;
  readonly tile: string;
  readonly border: string;
  readonly dot: string;
  readonly bgDot: string;
  readonly stroke: string;
  readonly head: string;
  readonly body: string;
  readonly outline: string;
}

const worker = (
  tile: string,
  border: string,
  dot: string,
  bgDot: string,
  stroke: string,
  head: string,
  body: string,
  outline: string,
): BeeColors => ({
  queen: false,
  tile,
  border,
  dot,
  bgDot,
  stroke,
  head,
  body,
  outline,
});

// Literal classes so Tailwind sees them. Amber is the queen's alone, as in the app icon.
export const WORKER_BEES: ReadonlyArray<BeeColors> = [
  worker(
    "bg-sky-500/15",
    "border-sky-500/25",
    "fill-sky-400",
    "bg-sky-400",
    "stroke-sky-400",
    "fill-sky-300",
    "fill-sky-400",
    "fill-sky-900",
  ),
  worker(
    "bg-violet-500/15",
    "border-violet-500/25",
    "fill-violet-400",
    "bg-violet-400",
    "stroke-violet-400",
    "fill-violet-300",
    "fill-violet-400",
    "fill-violet-900",
  ),
  worker(
    "bg-emerald-500/15",
    "border-emerald-500/25",
    "fill-emerald-400",
    "bg-emerald-400",
    "stroke-emerald-400",
    "fill-emerald-300",
    "fill-emerald-400",
    "fill-emerald-900",
  ),
  worker(
    "bg-rose-500/15",
    "border-rose-500/25",
    "fill-rose-400",
    "bg-rose-400",
    "stroke-rose-400",
    "fill-rose-300",
    "fill-rose-400",
    "fill-rose-900",
  ),
  worker(
    "bg-teal-500/15",
    "border-teal-500/25",
    "fill-teal-400",
    "bg-teal-400",
    "stroke-teal-400",
    "fill-teal-300",
    "fill-teal-400",
    "fill-teal-900",
  ),
  worker(
    "bg-fuchsia-500/15",
    "border-fuchsia-500/25",
    "fill-fuchsia-400",
    "bg-fuchsia-400",
    "stroke-fuchsia-400",
    "fill-fuchsia-300",
    "fill-fuchsia-400",
    "fill-fuchsia-900",
  ),
  worker(
    "bg-lime-500/15",
    "border-lime-500/25",
    "fill-lime-400",
    "bg-lime-400",
    "stroke-lime-400",
    "fill-lime-300",
    "fill-lime-400",
    "fill-lime-900",
  ),
  worker(
    "bg-indigo-500/15",
    "border-indigo-500/25",
    "fill-indigo-400",
    "bg-indigo-400",
    "stroke-indigo-400",
    "fill-indigo-300",
    "fill-indigo-400",
    "fill-indigo-900",
  ),
  worker(
    "bg-orange-500/15",
    "border-orange-500/25",
    "fill-orange-400",
    "bg-orange-400",
    "stroke-orange-400",
    "fill-orange-300",
    "fill-orange-400",
    "fill-orange-900",
  ),
];

export const QUEEN_BEE: BeeColors = {
  queen: true,
  tile: "bg-amber-500/20",
  border: "border-amber-500/25",
  dot: "fill-amber-400",
  bgDot: "bg-amber-400",
  stroke: "stroke-amber-400",
  head: "fill-amber-300",
  body: "fill-amber-400",
  outline: "fill-amber-900",
};

const PREVIEW_FALLBACK_BEES: ReadonlyArray<BeeColors> = [
  WORKER_BEES[3]!,
  WORKER_BEES[0]!,
  WORKER_BEES[1]!,
];

function nameHash(name: string): number {
  let hash = 0;
  for (let char = 0; char < name.length; char += 1) {
    hash = (hash * 31 + name.charCodeAt(char)) >>> 0;
  }
  return hash;
}

/**
 * Precomputes every member's bee colour in a single O(M) pass so list/graph renders avoid O(M^2).
 */
export function buildMemberBeeMap(
  members: ReadonlyArray<AgySwarmMember>,
): ReadonlyMap<string, BeeColors> {
  const map = new Map<string, BeeColors>();
  const taken = new Set<number>();
  for (const member of members) {
    if (member.role === "coordinator" || member.name === COORDINATOR) {
      map.set(member.name, QUEEN_BEE);
      continue;
    }
    let hue = nameHash(member.name) % WORKER_BEES.length;
    while (taken.size < WORKER_BEES.length && taken.has(hue)) {
      hue = (hue + 1) % WORKER_BEES.length;
    }
    map.set(member.name, WORKER_BEES[hue]!);
    taken.add(hue);
  }
  return map;
}

/** Looks up a member's bee from a precomputed map, falling back to its name hash. */
export function beeFromMap(beeByName: ReadonlyMap<string, BeeColors>, name: string): BeeColors {
  if (name === COORDINATOR) return QUEEN_BEE;
  return beeByName.get(name) ?? WORKER_BEES[nameHash(name) % WORKER_BEES.length]!;
}

/** Precomputes a seq -> post index in a single O(P) pass for O(1) member snippet/status lookups. */
export function buildPostBySeqMap(
  posts: ReadonlyArray<AgySwarmPost>,
): ReadonlyMap<number, AgySwarmPost> {
  const map = new Map<number, AgySwarmPost>();
  for (const post of posts) {
    map.set(post.seq, post);
  }
  return map;
}

/** Structural equality for aggregate or per-member token metrics. */
export function areSwarmMetricsEqual(
  left: AgySwarmMetrics | undefined,
  right: AgySwarmMetrics | undefined,
): boolean {
  if (left === right) return true;
  if (left === undefined || right === undefined) return false;
  return (
    left.turns === right.turns &&
    left.inputTokens === right.inputTokens &&
    left.outputTokens === right.outputTokens &&
    left.cachedInputTokens === right.cachedInputTokens &&
    left.reasoningTokens === right.reasoningTokens &&
    left.totalTokens === right.totalTokens &&
    left.lastContextTokens === right.lastContextTokens &&
    left.maxContextTokens === right.maxContextTokens
  );
}

/**
 * A member's bee: the queen for the coordinator, else a hue hashed from the name. A clash moves
 * to the next free hue in join order, and members only ever join, so a bee never changes colour.
 */
export function memberBee(members: ReadonlyArray<AgySwarmMember>, name: string): BeeColors {
  if (name === COORDINATOR) return QUEEN_BEE;
  const taken = new Set<number>();
  for (const member of members) {
    if (member.role === "coordinator") {
      if (member.name === name) return QUEEN_BEE;
      continue;
    }
    let hue = nameHash(member.name) % WORKER_BEES.length;
    while (taken.size < WORKER_BEES.length && taken.has(hue)) {
      hue = (hue + 1) % WORKER_BEES.length;
    }
    if (member.name === name) return WORKER_BEES[hue]!;
    taken.add(hue);
  }
  return WORKER_BEES[nameHash(name) % WORKER_BEES.length]!;
}

/** A one-shot bee animation; a new `key` plays it again. */
export interface BeeCue {
  readonly kind: "flap" | "settle";
  readonly key: string;
}

const isDone = (post: AgySwarmPost) => /^\[done\]/iu.test(postBody(post));

/** A post that arrived after `sinceSeq` flaps its sender, or settles it when it reports `[done]`. */
export function postCue(post: AgySwarmPost, sinceSeq: number): BeeCue | undefined {
  if (post.seq <= sinceSeq) return undefined;
  return { kind: isDone(post) ? "settle" : "flap", key: `post-${post.seq}` };
}

/** A member flaps when it joins or posts after the view opened, and settles on its `[done]`. */
export function memberCue(
  member: AgySwarmMember,
  posts: ReadonlyArray<AgySwarmPost>,
  since: { readonly seq: number; readonly names: ReadonlySet<string> },
  postBySeq?: ReadonlyMap<number, AgySwarmPost>,
): BeeCue | undefined {
  if (member.lastPostSeq !== null && member.lastPostSeq > since.seq) {
    const last =
      postBySeq !== undefined
        ? postBySeq.get(member.lastPostSeq)
        : posts.findLast((post) => post.seq === member.lastPostSeq);
    return last ? postCue(last, since.seq) : { kind: "flap", key: `post-${member.lastPostSeq}` };
  }
  return since.names.has(member.name) ? undefined : { kind: "flap", key: "joined" };
}

/** `fix` names the group `fix-1`..`fix-k`; a member's own name always matches. Mirrors the server. */
function isNamed(member: AgySwarmMember, token: string): boolean {
  return (
    member.name === token ||
    (member.name.startsWith(`${token}-`) && /^\d+$/u.test(member.name.slice(token.length + 1)))
  );
}

/** Who a mention token reaches: a member or numbered group, `all`, or a channel's members. */
function mentionTargets(
  members: ReadonlyArray<AgySwarmMember>,
  token: string,
): ReadonlyArray<AgySwarmMember> {
  if (token === "all") return members;
  if (token.startsWith("#")) {
    const channel = token.slice(1);
    return members.filter(
      (member) => member.role === "coordinator" || member.channels.includes(channel),
    );
  }
  return members.filter((member) => isNamed(member, token));
}

/** Whether a post is from `name` or reaches it through a mention. */
function postInvolves(
  members: ReadonlyArray<AgySwarmMember>,
  post: AgySwarmPost,
  name: string,
): boolean {
  if (post.from === name) return true;
  return post.mentions.some((token) =>
    mentionTargets(members, token).some((member) => member.name === name),
  );
}

const LEADING_MENTION = /^\s*@(#?[a-z][a-z0-9_-]*)[\s,:]*/u;

/** The text under the header: the leading mentions the header lists, and a stall's tag, removed. */
export function postBody(post: AgySwarmPost): string {
  let text = post.text;
  for (;;) {
    const match = LEADING_MENTION.exec(text);
    if (match === null || !post.mentions.includes(match[1]!)) break;
    text = text.slice(match[0].length);
  }
  if (post.kind === "stall") text = text.replace(/^\[stall\]\s*/u, "");
  return text.trim();
}

export function visibleChannels(snapshot: AgySwarmSnapshot): ReadonlyArray<string> {
  const names = new Set<string>([MAIN_CHANNEL]);
  for (const channel of snapshot.channels) if (!channel.archived) names.add(channel.name);
  for (const post of snapshot.posts) names.add(post.channel);
  return [...names];
}

export interface PostFilter {
  /** Posts from or to this member. */
  readonly member: string | null;
  readonly channel: string | null;
  readonly query: string;
}

export const NO_POST_FILTER: PostFilter = { member: null, channel: null, query: "" };

export function mergePosts(
  older: ReadonlyArray<AgySwarmPost>,
  live: ReadonlyArray<AgySwarmPost>,
): ReadonlyArray<AgySwarmPost> {
  if (older.length === 0) return live;
  const bySeq = new Map<number, AgySwarmPost>();
  for (const post of older) bySeq.set(post.seq, post);
  for (const post of live) bySeq.set(post.seq, post);
  return [...bySeq.values()].sort((left, right) => left.seq - right.seq);
}

export function filterPosts(
  snapshot: AgySwarmSnapshot,
  filter: PostFilter,
  sourcePosts: ReadonlyArray<AgySwarmPost> = snapshot.posts,
): ReadonlyArray<AgySwarmPost> {
  const query = filter.query.trim().toLowerCase();
  if (filter.member === null && filter.channel === null && query === "") return sourcePosts;
  return sourcePosts.filter(
    (post) =>
      (filter.channel === null || post.channel === filter.channel) &&
      (filter.member === null || postInvolves(snapshot.members, post, filter.member)) &&
      (query === "" ||
        post.text.toLowerCase().includes(query) ||
        post.from.toLowerCase().includes(query)),
  );
}

/**
 * The first post the viewed member has not read: the member whose thread is open, or the
 * coordinator when the open thread is not a member's. Its own posts never count as unread.
 */
export function firstUnreadSeq(
  snapshot: AgySwarmSnapshot,
  viewerThreadId: string,
  posts: ReadonlyArray<AgySwarmPost> = snapshot.posts,
): number | null {
  const viewer =
    snapshot.members.find((member) => member.threadId === viewerThreadId) ??
    snapshot.members.find((member) => member.role === "coordinator");
  if (viewer === undefined) return null;
  const unread = posts.find((post) => post.seq > viewer.lastReadSeq && post.from !== viewer.name);
  return unread?.seq ?? null;
}

export interface MemberGroups {
  readonly coordinators: ReadonlyArray<AgySwarmMember>;
  readonly active: ReadonlyArray<AgySwarmMember>;
  readonly standingBy: ReadonlyArray<AgySwarmMember>;
  readonly retired: ReadonlyArray<AgySwarmMember>;
}

export function groupMembers(members: ReadonlyArray<AgySwarmMember>, query: string): MemberGroups {
  const needle = query.trim().toLowerCase();
  const shown = needle
    ? members.filter(
        (member) =>
          member.name.toLowerCase().includes(needle) ||
          (member.model?.toLowerCase().includes(needle) ?? false),
      )
    : members;
  const coordinators: AgySwarmMember[] = [];
  const active: AgySwarmMember[] = [];
  const standingBy: AgySwarmMember[] = [];
  const retired: AgySwarmMember[] = [];
  for (const member of shown) {
    if (member.state === "killed") retired.push(member);
    else if (member.role === "coordinator") coordinators.push(member);
    else if (member.state === "working" || member.state === "needs-input") active.push(member);
    else standingBy.push(member);
  }
  return { coordinators, active, standingBy, retired };
}

/** What a member is on: its live activity while working, awaiting input, or stopped, else its last post. */
export function memberSnippet(
  member: AgySwarmMember,
  posts: ReadonlyArray<AgySwarmPost>,
  postBySeq?: ReadonlyMap<number, AgySwarmPost>,
): string {
  if (
    (member.state === "working" || member.state === "needs-input" || member.state === "stopped") &&
    member.activity
  ) {
    return member.activity.replace(/\s+/gu, " ").trim();
  }
  if (member.lastPostSeq === null) return "";
  const last =
    postBySeq !== undefined
      ? postBySeq.get(member.lastPostSeq)
      : posts.findLast((post) => post.seq === member.lastPostSeq);
  if (last === undefined) return "";
  // One line of plain text: Markdown emphasis, code ticks and list markers would read as noise.
  return postBody(last)
    .replace(
      /`([^`]+)`|(?<![\w/\\*])\*\*(\S(?:.*?\S)?)\*\*(?![\w/\\*])/gu,
      (_match, code: string | undefined, bold: string | undefined) =>
        code ?? (bold ?? "").replace(/`([^`]+)`/gu, "$1"),
    )
    .replace(/^\s*[-*]\s+/gmu, "")
    .replace(/\s+/gu, " ")
    .trim();
}

export interface SwarmEdge {
  readonly from: string;
  readonly to: string;
  readonly count: number;
  /** Drawn only because of `@all`, which Expand @all turns into one edge per member. */
  readonly viaAll: boolean;
}

export interface GraphFrame {
  readonly edges: ReadonlyArray<SwarmEdge>;
  /** How many `@all` posts each member made, for the nodes' badges. */
  readonly allPosts: ReadonlyMap<string, number>;
  /** Members that posted at least once with no mention. */
  readonly unaddressed: ReadonlySet<string>;
  /** Members that posted or were mentioned. */
  readonly active: ReadonlySet<string>;
}

/** Who mentioned whom in `posts`. Notices and stall alerts are the server's, not a member's. */
export function graphFrame(
  members: ReadonlyArray<AgySwarmMember>,
  posts: ReadonlyArray<AgySwarmPost>,
  expandAll: boolean,
): GraphFrame {
  const names = new Set(members.map((member) => member.name));
  const edges = new Map<string, { from: string; to: string; count: number; viaAll: boolean }>();
  const allPosts = new Map<string, number>();
  const unaddressed = new Set<string>();
  const active = new Set<string>();
  const addEdge = (from: string, to: string, viaAll: boolean) => {
    const key = `${from}>${to}`;
    const existing = edges.get(key);
    if (existing === undefined) edges.set(key, { from, to, count: 1, viaAll });
    else {
      existing.count += 1;
      existing.viaAll &&= viaAll;
    }
  };
  for (const post of posts) {
    if (post.kind === "system" || post.kind === "stall" || !names.has(post.from)) continue;
    // A retired member is drawn only for what reached it before it left.
    const reachable = members.filter(
      (member) => member.killedAt === null || member.killedAt > post.createdAt,
    );
    active.add(post.from);
    if (post.kind === "brief") continue;
    if (post.mentions.length === 0) unaddressed.add(post.from);
    const direct = new Set<string>();
    for (const token of post.mentions) {
      if (token === "all") {
        allPosts.set(post.from, (allPosts.get(post.from) ?? 0) + 1);
        continue;
      }
      for (const target of mentionTargets(reachable, token)) direct.add(target.name);
    }
    direct.delete(post.from);
    for (const name of direct) {
      addEdge(post.from, name, false);
      active.add(name);
    }
    if (expandAll && post.mentions.includes("all")) {
      for (const member of reachable) {
        if (member.name === post.from || direct.has(member.name)) continue;
        addEdge(post.from, member.name, true);
        active.add(member.name);
      }
    }
  }
  return { edges: [...edges.values()], allPosts, unaddressed, active };
}

export interface GraphNode {
  readonly member: AgySwarmMember;
  readonly x: number;
  readonly y: number;
}

/** The coordinator on top, everyone else clockwise around an ellipse in a width by height box. */
export function layoutGraph(
  members: ReadonlyArray<AgySwarmMember>,
  width: number,
  height: number,
): ReadonlyArray<GraphNode> {
  const ordered = [
    ...members.filter((member) => member.name === COORDINATOR),
    ...members.filter((member) => member.name !== COORDINATOR),
  ];
  const radiusX = width * 0.36;
  const radiusY = height * 0.38;
  return ordered.map((member, index) => {
    const angle = (index / ordered.length) * Math.PI * 2 - Math.PI / 2;
    return {
      member,
      x: width / 2 + Math.cos(angle) * radiusX,
      y: height / 2 + Math.sin(angle) * radiusY,
    };
  });
}

/** Milliseconds from the first to the last of `posts`. */
export function postsSpanMs(posts: ReadonlyArray<AgySwarmPost>): number {
  const first = posts.at(0);
  const last = posts.at(-1);
  if (first === undefined || last === undefined) return 0;
  return Math.max(0, Date.parse(last.createdAt) - Date.parse(first.createdAt));
}

/** Compact human-readable token counter (e.g. `420`, `1.2k`, `48k`, `1.4M`). */
export function formatTokenCount(tokens: number): string {
  if (tokens < 1_000) return String(Math.max(0, Math.round(tokens)));
  if (tokens < 10_000) {
    const tenths = Math.round(tokens / 100) / 10;
    return `${tenths.toFixed(1).replace(/\.0$/u, "")}k`;
  }
  if (tokens < 1_000_000) return `${Math.round(tokens / 1_000)}k`;
  const tenths = Math.round(tokens / 100_000) / 10;
  return `${tenths.toFixed(1).replace(/\.0$/u, "")}M`;
}

/** Whether a kill error message indicates a dirty or unmerged worktree that requires `force: true`. */
export function isDirtyWorktreeKillError(message: string | null | undefined): boolean {
  if (!message) return false;
  return /uncommitted changes|unmerged commit|force\s*:\s*true/iu.test(message);
}

/** Prompt cache hit percentage (0..100), or null when there are no cached input tokens yet. */
export function memberCacheHitPercent(metrics: AgySwarmMetrics | undefined): number | null {
  if (!metrics || metrics.inputTokens <= 0 || metrics.cachedInputTokens <= 0) return null;
  return Math.min(100, Math.round((metrics.cachedInputTokens / metrics.inputTokens) * 100));
}

/** Parse comma- or newline-separated paths/items, trimming blanks and removing duplicates. */
export function parseDelimitedList(raw: string): string[] {
  const seen = new Set<string>();
  const items: string[] = [];
  for (const part of raw.split(/[,\n]/u)) {
    const trimmed = part.trim();
    if (!trimmed || seen.has(trimmed)) continue;
    seen.add(trimmed);
    items.push(trimmed);
  }
  return items;
}

export const needsInputMembers = (
  members: ReadonlyArray<AgySwarmMember>,
): ReadonlyArray<AgySwarmMember> => members.filter((member) => member.state === "needs-input");

/** Next member awaiting user input after `currentThreadId`, wrapping cyclically. */
export function nextNeedsInputMember(
  members: ReadonlyArray<AgySwarmMember>,
  currentThreadId: string,
): AgySwarmMember | null {
  const waiting = needsInputMembers(members);
  if (waiting.length === 0) return null;
  const currentIndex = waiting.findIndex((member) => member.threadId === currentThreadId);
  if (currentIndex === -1) return waiting[0]!;
  if (waiting.length === 1) return null;
  return waiting[(currentIndex + 1) % waiting.length]!;
}

export interface MilestoneProgress {
  readonly passed: number;
  readonly blocked: number;
  readonly total: number;
}

export function milestoneProgress(plan: AgySwarmPlan | null): MilestoneProgress | null {
  const milestones = plan?.milestones;
  if (!milestones || milestones.length === 0) return null;
  let passed = 0;
  let blocked = 0;
  for (const milestone of milestones) {
    if (milestone.status === "passed") passed += 1;
    else if (milestone.status === "blocked") blocked += 1;
  }
  return { passed, blocked, total: milestones.length };
}

export interface BoostRoundProgress {
  readonly total: number;
  readonly fixed: number;
  readonly clean: number;
  readonly running: number;
}

export function boostRoundProgress(plan: AgySwarmPlan | null): BoostRoundProgress | null {
  const rounds = plan?.rounds;
  if (!rounds || rounds.length === 0) return null;
  let fixed = 0;
  let clean = 0;
  let running = 0;
  for (const round of rounds) {
    if (round.status === "fixed") fixed += 1;
    else if (round.status === "clean") clean += 1;
    else if (round.status === "running") running += 1;
  }
  return { total: rounds.length, fixed, clean, running };
}

export const OVERVIEW_VISIBLE_WORKERS = 5;

/** Non-coordinator members for Overview's team strip: live workers alphabetically, then retired. */
export function overviewWorkers(
  members: ReadonlyArray<AgySwarmMember>,
): ReadonlyArray<AgySwarmMember> {
  const live: AgySwarmMember[] = [];
  const retired: AgySwarmMember[] = [];
  for (const member of members) {
    if (member.role === "coordinator") continue;
    if (member.state === "killed") retired.push(member);
    else live.push(member);
  }
  live.sort((left, right) => left.name.localeCompare(right.name));
  retired.sort((left, right) => left.name.localeCompare(right.name));
  return [...live, ...retired];
}

/** First `count` workers' bees for the hero diagram and All cluster tile, padded with defaults. */
export function previewWorkerBees(
  members: ReadonlyArray<AgySwarmMember>,
  count = 3,
): ReadonlyArray<BeeColors> {
  const workers = overviewWorkers(members);
  const bees: BeeColors[] = [];
  for (let index = 0; index < count; index += 1) {
    const workerMember = workers[index];
    bees.push(
      workerMember
        ? memberBee(members, workerMember.name)
        : PREVIEW_FALLBACK_BEES[index % PREVIEW_FALLBACK_BEES.length]!,
    );
  }
  return bees;
}

export type MemberTaskStatus = "running" | "needs-input" | "done" | "stopped" | "queued";

/** Derived execution state for a worker's task using live state plus its latest `[done]` report. */
export function memberTaskStatus(
  member: AgySwarmMember | undefined,
  posts: ReadonlyArray<AgySwarmPost>,
  postBySeq?: ReadonlyMap<number, AgySwarmPost>,
): MemberTaskStatus {
  if (member === undefined) return "queued";
  if (member.state === "needs-input") return "needs-input";
  if (member.state === "working") return "running";
  if (member.state === "killed") return "done";
  if (member.state === "stopped") return "stopped";
  const lastPost =
    member.lastPostSeq !== null
      ? postBySeq !== undefined
        ? postBySeq.get(member.lastPostSeq)
        : posts.findLast((post) => post.seq === member.lastPostSeq)
      : posts.findLast((post) => post.from === member.name && post.kind === "post");
  if (lastPost !== undefined && isDone(lastPost)) return "done";
  return "queued";
}

export type ThreadProgressStatus = "needs-input" | "moving" | "done" | "queued";

export interface ThreadProgress {
  readonly total: number;
  readonly done: number;
  readonly running: number;
  readonly needsInput: number;
  readonly stopped: number;
  readonly queued: number;
  readonly status: ThreadProgressStatus;
  readonly activeMember: AgySwarmMember | null;
  readonly activeCue: string;
}

/** Rollup progress, semantic status, and live cue for one planned thread of work. */
export function threadProgress(
  thread: AgySwarmPlan["threads"][number],
  members: ReadonlyArray<AgySwarmMember>,
  posts: ReadonlyArray<AgySwarmPost>,
  postBySeq?: ReadonlyMap<number, AgySwarmPost>,
): ThreadProgress {
  const byName = new Map(members.map((entry) => [entry.name, entry]));
  let done = 0;
  let running = 0;
  let needsInput = 0;
  let stopped = 0;
  let queued = 0;
  let firstNeedsInput: AgySwarmMember | null = null;
  let firstRunning: AgySwarmMember | null = null;

  for (const workerName of thread.tasks) {
    const entry = byName.get(workerName);
    const status = memberTaskStatus(entry, posts, postBySeq);
    if (status === "done") done += 1;
    else if (status === "running") {
      running += 1;
      if (firstRunning === null && entry !== undefined) firstRunning = entry;
    } else if (status === "needs-input") {
      needsInput += 1;
      if (firstNeedsInput === null && entry !== undefined) firstNeedsInput = entry;
    } else if (status === "stopped") stopped += 1;
    else queued += 1;
  }

  const total = thread.tasks.length;
  const status: ThreadProgressStatus =
    needsInput > 0
      ? "needs-input"
      : running > 0
        ? "moving"
        : total > 0 && done === total
          ? "done"
          : "queued";
  const activeMember = firstNeedsInput ?? firstRunning;
  const activeCue = activeMember ? memberSnippet(activeMember, posts, postBySeq) : "";

  return {
    total,
    done,
    running,
    needsInput,
    stopped,
    queued,
    status,
    activeMember,
    activeCue,
  };
}

export interface SwarmTaskSummary {
  readonly total: number;
  readonly done: number;
  readonly running: number;
  readonly needsInput: number;
  readonly stopped: number;
  readonly queued: number;
  readonly openThreads: number;
  readonly doneThreads: number;
  readonly totalThreads: number;
}

/** Unified task and thread counts across the swarm for Overview's progress summary strip. */
export function swarmTaskSummary(swarm: AgySwarmSnapshot): SwarmTaskSummary {
  const byName = new Map(swarm.members.map((entry) => [entry.name, entry]));
  const postBySeq = buildPostBySeqMap(swarm.posts);
  const taskNames = new Set<string>();
  if (swarm.plan) {
    for (const workerName of Object.keys(swarm.plan.tasks)) taskNames.add(workerName);
    for (const thread of swarm.plan.threads) {
      for (const workerName of thread.tasks) taskNames.add(workerName);
    }
  }
  for (const workerMember of overviewWorkers(swarm.members)) {
    taskNames.add(workerMember.name);
  }

  let done = 0;
  let running = 0;
  let needsInput = 0;
  let stopped = 0;
  let queued = 0;
  for (const name of taskNames) {
    const status = memberTaskStatus(byName.get(name), swarm.posts, postBySeq);
    if (status === "done") done += 1;
    else if (status === "running") running += 1;
    else if (status === "needs-input") needsInput += 1;
    else if (status === "stopped") stopped += 1;
    else queued += 1;
  }

  const threads = swarm.plan?.threads ?? [];
  let doneThreads = 0;
  for (const thread of threads) {
    if (threadProgress(thread, swarm.members, swarm.posts, postBySeq).status === "done") {
      doneThreads += 1;
    }
  }

  return {
    total: taskNames.size,
    done,
    running,
    needsInput,
    stopped,
    queued,
    openThreads: threads.length - doneThreads,
    doneThreads,
    totalThreads: threads.length,
  };
}

export type PostStatusTag = "done" | "blocked" | "wip" | "review" | "decision";

export interface ParsedPostTag {
  readonly tag: PostStatusTag | null;
  readonly body: string;
}

const LEADING_STATUS_TAG = /^\[(done|blocked|wip|review|decision)\]\s*/iu;

/** Extracts a leading `[done]` / `[blocked]` / `[wip]` / `[review]` / `[decision]` tag from a post body. */
export function parsePostTag(post: AgySwarmPost): ParsedPostTag {
  const body = postBody(post);
  const match = LEADING_STATUS_TAG.exec(body);
  if (match === null) return { tag: null, body };
  return {
    tag: match[1]!.toLowerCase() as PostStatusTag,
    body: body.slice(match[0].length).trimStart(),
  };
}

/** Context-window usage percentage (0..100), or null when not reported by the provider. */
export function memberContextPercent(member: AgySwarmMember): number | null {
  const used = member.metrics?.lastContextTokens;
  const max = member.metrics?.maxContextTokens;
  if (used === undefined || max === undefined || max === null || max <= 0) return null;
  return Math.min(100, Math.max(0, Math.round((used / max) * 100)));
}

/** Number of board posts a live member has not read yet. */
export function memberUnreadCount(member: AgySwarmMember, head: number): number {
  if (member.state === "killed") return 0;
  return Math.max(0, head - member.lastReadSeq);
}

/** First clean line of a member's brief, stripping markdown heading and `Goal:` prefixes. */
export function memberBriefPreview(brief: string | null | undefined): string {
  if (!brief) return "";
  for (const rawLine of brief.split(/\r?\n/u)) {
    const cleaned = rawLine
      .trim()
      .replace(/^#+\s+/u, "")
      .replace(/^(?:goal|task)\s*:\s*/iu, "")
      .replace(/\s+/gu, " ")
      .trim();
    if (cleaned.length > 0) return cleaned;
  }
  return "";
}

/** Latest ISO timestamp recorded on a snapshot so render stays pure without calling `Date.now()`. */
export function latestSwarmTimestamp(swarm: AgySwarmSnapshot): string {
  if (swarm.doneAt) return swarm.doneAt;
  let latestMs = Date.parse(swarm.createdAt);
  let latestIso = swarm.createdAt;
  const consider = (iso: string | null | undefined) => {
    if (!iso) return;
    const ms = Date.parse(iso);
    if (!Number.isNaN(ms) && (Number.isNaN(latestMs) || ms > latestMs)) {
      latestMs = ms;
      latestIso = iso;
    }
  };
  consider(swarm.posts.at(-1)?.createdAt);
  for (const entry of swarm.members) {
    consider(entry.createdAt);
    consider(entry.killedAt);
  }
  return latestIso;
}

/** Compact elapsed duration (e.g. `42s`, `6m 14s`, `1h 12m`), or empty string when invalid. */
export function formatElapsedShort(
  startIso: string,
  endIso?: string | null,
  nowMs?: number,
): string {
  const startMs = Date.parse(startIso);
  if (Number.isNaN(startMs)) return "";
  const endMs = endIso ? Date.parse(endIso) : (nowMs ?? Date.now());
  if (Number.isNaN(endMs)) return "";
  const totalSeconds = Math.max(0, Math.floor((endMs - startMs) / 1000));
  if (totalSeconds < 60) return `${totalSeconds}s`;
  const totalMinutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  if (totalMinutes < 60) {
    return seconds > 0 ? `${totalMinutes}m ${seconds}s` : `${totalMinutes}m`;
  }
  const hours = Math.floor(totalMinutes / 60);
  const minutes = totalMinutes % 60;
  return minutes > 0 ? `${hours}h ${minutes}m` : `${hours}h`;
}

const DRAFT_MENTION_TOKEN = /(?:^|[\s([{"'])@(#?[a-z][a-z0-9_-]*)/gu;

/** Live members that a draft board message's `@mentions` would wake. */
export function draftWakeTargets(
  text: string,
  members: ReadonlyArray<AgySwarmMember>,
): ReadonlyArray<AgySwarmMember> {
  if (!text.includes("@")) return [];
  const live = members.filter((entry) => entry.state !== "killed");
  const targetNames = new Set<string>();
  for (const match of text.matchAll(DRAFT_MENTION_TOKEN)) {
    const token = match[1];
    if (!token) continue;
    for (const target of mentionTargets(live, token)) targetNames.add(target.name);
  }
  if (targetNames.size === 0) return [];
  return live.filter((entry) => targetNames.has(entry.name));
}

/** Active members for Overview's `Running` list: needs-input first, then working workers, then active coordinator. */
export function runningMembers(
  members: ReadonlyArray<AgySwarmMember>,
): ReadonlyArray<AgySwarmMember> {
  const needsInput: AgySwarmMember[] = [];
  const workingWorkers: AgySwarmMember[] = [];
  let workingCoordinator: AgySwarmMember | null = null;
  for (const entry of members) {
    if (entry.state === "needs-input") {
      needsInput.push(entry);
    } else if (entry.state === "working") {
      if (entry.role === "coordinator") workingCoordinator = entry;
      else workingWorkers.push(entry);
    }
  }
  needsInput.sort((left, right) => {
    if (left.role !== right.role) return left.role === "coordinator" ? 1 : -1;
    return left.name.localeCompare(right.name);
  });
  workingWorkers.sort((left, right) => left.name.localeCompare(right.name));
  if (
    workingCoordinator !== null &&
    (Boolean(workingCoordinator.activity?.trim()) ||
      (needsInput.length === 0 && workingWorkers.length === 0))
  ) {
    return [...needsInput, ...workingWorkers, workingCoordinator];
  }
  return [...needsInput, ...workingWorkers];
}
