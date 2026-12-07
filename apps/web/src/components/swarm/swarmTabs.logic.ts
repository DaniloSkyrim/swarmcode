import type {
  AgySwarmMember,
  AgySwarmMetrics,
  AgySwarmPost,
  AgySwarmSnapshot,
} from "@t3tools/contracts";

import {
  areSwarmMetricsEqual,
  postBody,
  visibleChannels,
  type GraphFrame,
  type GraphNode,
  type SwarmEdge,
} from "./swarmBoard.logic";

export type PostSignalTag =
  | "done"
  | "blocked"
  | "wip"
  | "stall"
  | "error"
  | "quota"
  | "review"
  | "decision";

const SIGNAL_TAG_PATTERN = /^\[(done|blocked|wip|stall|error|quota|review|decision)\]\s*/iu;

export function parsePostSignal(post: AgySwarmPost): {
  readonly tag: PostSignalTag | null;
  readonly body: string;
} {
  const body = postBody(post);
  if (post.kind === "stall") {
    return { tag: "stall", body };
  }
  const match = SIGNAL_TAG_PATTERN.exec(body);
  if (match === null) {
    return { tag: null, body };
  }
  const tag = match[1]!.toLowerCase() as PostSignalTag;
  return { tag, body: body.slice(match[0].length).trim() };
}

const SEQ_REF_PATTERN = /(?<![a-z0-9_&/.-])#([1-9]\d{0,4})(?![a-z0-9_-])/giu;

export function extractSeqRefs(
  text: string,
  options?: { readonly excludeSeq?: number; readonly maxSeq?: number },
): ReadonlyArray<number> {
  const seen = new Set<number>();
  const refs: number[] = [];
  for (const match of text.matchAll(SEQ_REF_PATTERN)) {
    const seq = Number(match[1]);
    if (!Number.isFinite(seq) || seq <= 0) continue;
    if (options?.excludeSeq !== undefined && seq === options.excludeSeq) continue;
    if (options?.maxSeq !== undefined && seq > options.maxSeq) continue;
    if (seen.has(seq)) continue;
    seen.add(seq);
    refs.push(seq);
  }
  return refs;
}

export type BoardQuickFilter = "all" | "signals" | "mentions";

export function matchesBoardQuickFilter(
  post: AgySwarmPost,
  quickFilter: BoardQuickFilter,
): boolean {
  if (quickFilter === "all") return true;
  if (quickFilter === "mentions") return post.mentions.length > 0;
  return parsePostSignal(post).tag !== null || post.kind === "stall" || post.kind === "brief";
}

export interface ChannelSummary {
  readonly name: string;
  readonly topic: string;
  readonly postCount: number;
  readonly unreadCount: number;
}

export function channelSummaries(
  snapshot: AgySwarmSnapshot,
  viewerThreadId: string,
  posts: ReadonlyArray<AgySwarmPost> = snapshot.posts,
): ReadonlyArray<ChannelSummary> {
  const viewer =
    snapshot.members.find((member) => member.threadId === viewerThreadId) ??
    snapshot.members.find((member) => member.role === "coordinator");
  const topicByChannel = new Map(
    snapshot.channels.map((channel) => [channel.name, channel.topic.trim()]),
  );
  const counts = new Map<string, { postCount: number; unreadCount: number }>();
  for (const post of posts) {
    const entry = counts.get(post.channel) ?? { postCount: 0, unreadCount: 0 };
    entry.postCount += 1;
    if (viewer !== undefined && post.seq > viewer.lastReadSeq && post.from !== viewer.name) {
      entry.unreadCount += 1;
    }
    counts.set(post.channel, entry);
  }
  return visibleChannels(snapshot).map((name) => {
    const entry = counts.get(name);
    return {
      name,
      topic: topicByChannel.get(name) ?? "",
      postCount: entry?.postCount ?? 0,
      unreadCount: entry?.unreadCount ?? 0,
    };
  });
}

const DRAFT_MENTION_PATTERN = /(?<![a-z0-9_.-])@(#?[a-z0-9][a-z0-9_-]*)/giu;

function matchesMemberOrGroup(member: AgySwarmMember, token: string): boolean {
  return (
    member.name === token ||
    (member.name.startsWith(`${token}-`) && /^\d+$/u.test(member.name.slice(token.length + 1)))
  );
}

export interface ComposerWakePreview {
  readonly tokens: ReadonlyArray<string>;
  readonly wakesAll: boolean;
  readonly targets: ReadonlyArray<AgySwarmMember>;
}

export function composerWakeTargets(
  members: ReadonlyArray<AgySwarmMember>,
  draft: string,
): ComposerWakePreview {
  const live = members.filter((member) => member.state !== "killed");
  const tokens: string[] = [];
  const seenTokens = new Set<string>();
  for (const match of draft.matchAll(DRAFT_MENTION_PATTERN)) {
    const token = match[1]!.toLowerCase();
    if (!seenTokens.has(token)) {
      seenTokens.add(token);
      tokens.push(token);
    }
  }
  if (tokens.length === 0) {
    return { tokens: [], wakesAll: false, targets: [] };
  }
  if (seenTokens.has("all")) {
    return { tokens, wakesAll: true, targets: live };
  }
  const resolved = new Map<string, AgySwarmMember>();
  for (const token of tokens) {
    if (token.startsWith("#")) {
      const channel = token.slice(1);
      for (const member of live) {
        if (member.role === "coordinator" || member.channels.includes(channel)) {
          resolved.set(member.name, member);
        }
      }
      continue;
    }
    for (const member of live) {
      if (matchesMemberOrGroup(member, token)) {
        resolved.set(member.name, member);
      }
    }
  }
  return { tokens, wakesAll: false, targets: [...resolved.values()] };
}

const QUICK_MENTION_STATE_RANK: Record<AgySwarmMember["state"], number> = {
  "needs-input": 0,
  working: 1,
  waiting: 2,
  stopped: 3,
  killed: 4,
};

export function sortedQuickMentionMembers(
  members: ReadonlyArray<AgySwarmMember>,
): ReadonlyArray<AgySwarmMember> {
  return members
    .filter((member) => member.role !== "coordinator" && member.state !== "killed")
    .toSorted((left, right) => {
      const rankDiff = QUICK_MENTION_STATE_RANK[left.state] - QUICK_MENTION_STATE_RANK[right.state];
      return rankDiff !== 0 ? rankDiff : left.name.localeCompare(right.name);
    });
}

export type MemberStateFilter = "all" | "needs-input" | "working" | "standing-by";

export interface MemberContextUsage {
  readonly used: number;
  readonly max: number;
  readonly percent: number;
  readonly tone: "normal" | "warning" | "danger";
}

export function memberContextUsage(
  metrics: AgySwarmMetrics | undefined,
): MemberContextUsage | null {
  const used = metrics?.lastContextTokens;
  const max = metrics?.maxContextTokens;
  if (used === undefined || max === undefined || max === null || max <= 0 || used <= 0) {
    return null;
  }
  const percent = Math.min(100, Math.round((used / max) * 100));
  const tone = percent >= 90 ? "danger" : percent >= 75 ? "warning" : "normal";
  return { used, max, percent, tone };
}

export function memberUnreadCount(member: AgySwarmMember, head: number): number {
  if (member.state === "killed") return 0;
  return Math.max(0, head - member.lastReadSeq);
}

export interface PriorityMemberGroups {
  readonly coordinators: ReadonlyArray<AgySwarmMember>;
  readonly needsInput: ReadonlyArray<AgySwarmMember>;
  readonly working: ReadonlyArray<AgySwarmMember>;
  readonly standingBy: ReadonlyArray<AgySwarmMember>;
  readonly retired: ReadonlyArray<AgySwarmMember>;
}

function matchesMemberQuery(member: AgySwarmMember, needle: string): boolean {
  if (needle === "") return true;
  if (member.name.toLowerCase().includes(needle)) return true;
  if (member.model?.toLowerCase().includes(needle)) return true;
  if (member.branch?.toLowerCase().includes(needle)) return true;
  if (member.activity?.toLowerCase().includes(needle)) return true;
  if (member.brief?.toLowerCase().includes(needle)) return true;
  if (member.owns?.some((owned) => owned.toLowerCase().includes(needle))) return true;
  return false;
}

function matchesMemberStateFilter(member: AgySwarmMember, filter: MemberStateFilter): boolean {
  if (filter === "all") return true;
  if (filter === "needs-input") return member.state === "needs-input";
  if (filter === "working") return member.state === "working";
  return member.state === "waiting" || member.state === "stopped";
}

export function groupMembersByPriority(
  members: ReadonlyArray<AgySwarmMember>,
  query: string,
  stateFilter: MemberStateFilter = "all",
): PriorityMemberGroups {
  const needle = query.trim().toLowerCase();
  const coordinators: AgySwarmMember[] = [];
  const needsInput: AgySwarmMember[] = [];
  const working: AgySwarmMember[] = [];
  const standingBy: AgySwarmMember[] = [];
  const retired: AgySwarmMember[] = [];

  for (const member of members) {
    if (!matchesMemberQuery(member, needle)) continue;
    if (!matchesMemberStateFilter(member, stateFilter)) continue;
    if (member.state === "killed") {
      retired.push(member);
    } else if (member.role === "coordinator") {
      coordinators.push(member);
    } else if (member.state === "needs-input") {
      needsInput.push(member);
    } else if (member.state === "working") {
      working.push(member);
    } else {
      standingBy.push(member);
    }
  }

  return { coordinators, needsInput, working, standingBy, retired };
}

export const GRAPH_NODE_HEIGHT = 26;
const GRAPH_MAX_LABEL = 16;

export function graphNodeLabel(name: string): string {
  return name.length > GRAPH_MAX_LABEL ? `${name.slice(0, GRAPH_MAX_LABEL - 1)}…` : name;
}

function graphNodeHalfWidth(name: string): number {
  return Math.max(42, (graphNodeLabel(name).length * 6.8 + 38) / 2);
}

export interface AdaptiveGraphLayout {
  readonly width: number;
  readonly height: number;
  readonly nodes: ReadonlyArray<GraphNode>;
  readonly halfWidths: ReadonlyMap<string, number>;
}

interface MutableNode {
  readonly member: AgySwarmMember;
  readonly halfWidth: number;
  readonly pinned: boolean;
  x: number;
  y: number;
}

export function computeAdaptiveGraphLayout(
  members: ReadonlyArray<AgySwarmMember>,
): AdaptiveGraphLayout {
  if (members.length === 0) {
    return { width: 460, height: 280, nodes: [], halfWidths: new Map() };
  }

  const coordinator = members.find((member) => member.role === "coordinator") ?? null;
  const workers = members.filter((member) => member !== coordinator);
  const halfWidths = new Map(
    members.map((member) => [member.name, graphNodeHalfWidth(member.name)]),
  );
  const maxHalfWidth = Math.max(...halfWidths.values());

  const placed: MutableNode[] = [];

  if (coordinator !== null && workers.length === 0) {
    placed.push({
      member: coordinator,
      halfWidth: halfWidths.get(coordinator.name)!,
      pinned: true,
      x: 0,
      y: 0,
    });
  } else if (workers.length <= 6) {
    const ordered = coordinator ? [coordinator, ...workers] : workers;
    const count = ordered.length;
    const minCircumference = count * (maxHalfWidth * 2 + 22);
    const radiusX = Math.max(145, Math.min(240, (minCircumference / (Math.PI * 2)) * 1.15));
    const radiusY = Math.max(96, Math.min(148, 84 + count * 9));
    for (let index = 0; index < count; index += 1) {
      const member = ordered[index]!;
      const angle = (index / count) * Math.PI * 2 - Math.PI / 2;
      placed.push({
        member,
        halfWidth: halfWidths.get(member.name)!,
        pinned: member === coordinator,
        x: Math.cos(angle) * radiusX,
        y: Math.sin(angle) * radiusY,
      });
    }
  } else {
    // Anchor coordinator at top hub, then distribute workers across two clean staggered arcs.
    const innerCount = Math.min(4, Math.ceil(workers.length / 3));
    const outerCount = workers.length - innerCount;
    const outerRadiusX = Math.max(195, Math.min(285, outerCount * (maxHalfWidth * 0.52)));
    const outerRadiusY = Math.max(130, Math.min(185, 110 + outerCount * 6));
    const innerRadiusX = outerRadiusX * 0.56;
    const innerRadiusY = outerRadiusY * 0.52;

    if (coordinator !== null) {
      placed.push({
        member: coordinator,
        halfWidth: halfWidths.get(coordinator.name)!,
        pinned: true,
        x: 0,
        y: -outerRadiusY - 12,
      });
    }

    for (let index = 0; index < innerCount; index += 1) {
      const member = workers[index]!;
      const ratio = innerCount === 1 ? 0.5 : index / (innerCount - 1);
      const angle = Math.PI * (0.12 + ratio * 0.76);
      placed.push({
        member,
        halfWidth: halfWidths.get(member.name)!,
        pinned: false,
        x: Math.cos(angle) * innerRadiusX,
        y: Math.sin(angle) * innerRadiusY - 18,
      });
    }

    for (let index = 0; index < outerCount; index += 1) {
      const member = workers[innerCount + index]!;
      const ratio = outerCount === 1 ? 0.5 : index / (outerCount - 1);
      const angle = -Math.PI * 0.12 + ratio * Math.PI * 1.24;
      placed.push({
        member,
        halfWidth: halfWidths.get(member.name)!,
        pinned: false,
        x: Math.cos(angle) * outerRadiusX,
        y: Math.sin(angle) * outerRadiusY + 14,
      });
    }
  }

  // Deterministic bounding-box separation pass so labels never overlap at any roster size.
  const padX = 14;
  const padY = 14;
  for (let iteration = 0; iteration < 32; iteration += 1) {
    let moved = false;
    for (let i = 0; i < placed.length; i += 1) {
      for (let j = i + 1; j < placed.length; j += 1) {
        const left = placed[i]!;
        const right = placed[j]!;
        const minDx = left.halfWidth + right.halfWidth + padX;
        const minDy = GRAPH_NODE_HEIGHT + padY;
        const dx = right.x - left.x;
        const dy = right.y - left.y;
        const overlapX = minDx - Math.abs(dx);
        const overlapY = minDy - Math.abs(dy);
        if (overlapX <= 0 || overlapY <= 0) continue;
        moved = true;
        if (overlapX < overlapY) {
          const direction = dx === 0 ? (i % 2 === 0 ? 1 : -1) : Math.sign(dx);
          const push = overlapX / 2 + 0.5;
          if (!left.pinned && !right.pinned) {
            left.x -= direction * push;
            right.x += direction * push;
          } else if (left.pinned) {
            right.x += direction * (overlapX + 1);
          } else {
            left.x -= direction * (overlapX + 1);
          }
        } else {
          const direction = dy === 0 ? 1 : Math.sign(dy);
          const push = overlapY / 2 + 0.5;
          if (!left.pinned && !right.pinned) {
            left.y -= direction * push;
            right.y += direction * push;
          } else if (left.pinned) {
            right.y += direction * (overlapY + 1);
          } else {
            left.y -= direction * (overlapY + 1);
          }
        }
      }
    }
    if (!moved) break;
  }

  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;
  for (const node of placed) {
    minX = Math.min(minX, node.x - node.halfWidth);
    maxX = Math.max(maxX, node.x + node.halfWidth);
    minY = Math.min(minY, node.y - GRAPH_NODE_HEIGHT / 2);
    maxY = Math.max(maxY, node.y + GRAPH_NODE_HEIGHT / 2);
  }

  const marginX = 34;
  const marginY = 28;
  const contentWidth = maxX - minX + marginX * 2;
  const contentHeight = maxY - minY + marginY * 2;
  const width = Math.max(460, Math.ceil(contentWidth));
  const height = Math.max(280, Math.ceil(contentHeight));
  const offsetX = width / 2 - (minX + maxX) / 2;
  const offsetY = height / 2 - (minY + maxY) / 2;

  const nodes: GraphNode[] = placed.map((node) => ({
    member: node.member,
    x: Math.round((node.x + offsetX) * 10) / 10,
    y: Math.round((node.y + offsetY) * 10) / 10,
  }));

  return { width, height, nodes, halfWidths };
}

export interface GraphEdgeDetail {
  readonly key: string;
  readonly edge: SwarmEdge;
  readonly posts: ReadonlyArray<AgySwarmPost>;
  readonly latestPost: AgySwarmPost | null;
  readonly isLatest: boolean;
}

export interface DelegationEdge {
  readonly from: string;
  readonly to: string;
}

export interface MemberGraphStats {
  readonly sent: number;
  readonly received: number;
  readonly allCount: number;
  readonly latestPost: AgySwarmPost | null;
}

export interface GraphDetails {
  readonly frame: GraphFrame;
  readonly edgeDetails: ReadonlyMap<string, GraphEdgeDetail>;
  readonly latestEdgeKeys: ReadonlySet<string>;
  readonly delegations: ReadonlyArray<DelegationEdge>;
  readonly memberStats: ReadonlyMap<string, MemberGraphStats>;
}

export function buildGraphDetails(
  members: ReadonlyArray<AgySwarmMember>,
  posts: ReadonlyArray<AgySwarmPost>,
  expandAll: boolean,
): GraphDetails {
  const memberSet = new Set(members.map((member) => member.name));
  const hasRetired = members.some((member) => member.killedAt !== null);
  const edges = new Map<string, { from: string; to: string; count: number; viaAll: boolean }>();
  const allPosts = new Map<string, number>();
  const unaddressed = new Set<string>();
  const active = new Set<string>();
  const postsByEdge = new Map<string, AgySwarmPost[]>();
  const latestPostByMember = new Map<string, AgySwarmPost>();
  const latestSeq = posts.at(-1)?.seq ?? null;
  const latestEdgeKeys = new Set<string>();

  const recordEdge = (from: string, to: string, viaAll: boolean, post: AgySwarmPost) => {
    const key = `${from}>${to}`;
    const existing = edges.get(key);
    if (existing === undefined) {
      edges.set(key, { from, to, count: 1, viaAll });
    } else {
      existing.count += 1;
      existing.viaAll &&= viaAll;
    }
    const bucket = postsByEdge.get(key);
    if (bucket === undefined) {
      postsByEdge.set(key, [post]);
    } else {
      bucket.push(post);
    }
    if (latestSeq !== null && post.seq === latestSeq) {
      latestEdgeKeys.add(key);
    }
  };

  for (const post of posts) {
    if (!memberSet.has(post.from)) continue;
    latestPostByMember.set(post.from, post);
    if (post.kind === "system" || post.kind === "stall") continue;
    active.add(post.from);
    if (post.kind === "brief") continue;

    // A retired member is drawn only for what reached it before it left.
    const reachable = hasRetired
      ? members.filter((member) => member.killedAt === null || member.killedAt > post.createdAt)
      : members;

    if (post.mentions.length === 0) {
      unaddressed.add(post.from);
      continue;
    }

    const direct = new Set<string>();
    let mentionsAll = false;
    for (const token of post.mentions) {
      if (token === "all") {
        mentionsAll = true;
        allPosts.set(post.from, (allPosts.get(post.from) ?? 0) + 1);
        continue;
      }
      if (token.startsWith("#")) {
        const channel = token.slice(1);
        for (const member of reachable) {
          if (member.role === "coordinator" || member.channels.includes(channel)) {
            direct.add(member.name);
          }
        }
      } else {
        for (const member of reachable) {
          if (matchesMemberOrGroup(member, token)) direct.add(member.name);
        }
      }
    }
    direct.delete(post.from);
    for (const to of direct) {
      recordEdge(post.from, to, false, post);
      active.add(to);
    }
    if (expandAll && mentionsAll) {
      for (const member of reachable) {
        if (member.name === post.from || direct.has(member.name)) continue;
        recordEdge(post.from, member.name, true, post);
        active.add(member.name);
      }
    }
  }

  const edgeList: SwarmEdge[] = [...edges.values()];
  const frame: GraphFrame = { edges: edgeList, allPosts, unaddressed, active };
  const edgeDetails = new Map<string, GraphEdgeDetail>();
  const sentCounts = new Map<string, number>();
  const receivedCounts = new Map<string, number>();

  for (const edge of edgeList) {
    const key = `${edge.from}>${edge.to}`;
    const matchedPosts = postsByEdge.get(key) ?? [];
    edgeDetails.set(key, {
      key,
      edge,
      posts: matchedPosts,
      latestPost: matchedPosts.at(-1) ?? null,
      isLatest: latestEdgeKeys.has(key),
    });
    sentCounts.set(edge.from, (sentCounts.get(edge.from) ?? 0) + edge.count);
    receivedCounts.set(edge.to, (receivedCounts.get(edge.to) ?? 0) + edge.count);
  }

  const delegations: DelegationEdge[] = [];
  for (const member of members) {
    if (
      member.addedBy &&
      member.addedBy !== member.name &&
      member.addedBy !== "user" &&
      memberSet.has(member.addedBy)
    ) {
      delegations.push({ from: member.addedBy, to: member.name });
    }
  }

  const memberStats = new Map<string, MemberGraphStats>();
  for (const member of members) {
    memberStats.set(member.name, {
      sent: sentCounts.get(member.name) ?? 0,
      received: receivedCounts.get(member.name) ?? 0,
      allCount: frame.allPosts.get(member.name) ?? 0,
      latestPost: latestPostByMember.get(member.name) ?? null,
    });
  }

  return { frame, edgeDetails, latestEdgeKeys, delegations, memberStats };
}

function stringArraysEqual(
  left: ReadonlyArray<string> | undefined,
  right: ReadonlyArray<string> | undefined,
): boolean {
  if (left === right) return true;
  if (left === undefined || right === undefined || left.length !== right.length) return false;
  for (let i = 0; i < left.length; i += 1) {
    if (left[i] !== right[i]) return false;
  }
  return true;
}

function postWindowsEqual(
  left: ReadonlyArray<AgySwarmPost>,
  right: ReadonlyArray<AgySwarmPost>,
): boolean {
  if (left === right) return true;
  if (left.length !== right.length) return false;
  if (left.length === 0) return true;
  const leftFirst = left[0]!;
  const rightFirst = right[0]!;
  const leftLast = left[left.length - 1]!;
  const rightLast = right[right.length - 1]!;
  return (
    leftFirst.seq === rightFirst.seq &&
    leftLast.seq === rightLast.seq &&
    leftLast.text === rightLast.text
  );
}

/**
 * Compares only the snapshot fields SwarmBoard renders, ignoring high-frequency activity,
 * token metrics, plan, title, and doneAt ticks so the board skips O(P) re-filtering.
 */
export function areSwarmBoardSnapshotsEqual(
  left: AgySwarmSnapshot,
  right: AgySwarmSnapshot,
): boolean {
  if (left === right) return true;
  if (
    left.id !== right.id ||
    left.head !== right.head ||
    left.oldestIncludedSeq !== right.oldestIncludedSeq ||
    left.totalPostCount !== right.totalPostCount
  ) {
    return false;
  }
  if (!postWindowsEqual(left.posts, right.posts)) return false;
  if (left.channels.length !== right.channels.length) return false;
  for (let i = 0; i < left.channels.length; i += 1) {
    const a = left.channels[i]!;
    const b = right.channels[i]!;
    if (a.name !== b.name || a.topic !== b.topic || a.archived !== b.archived) return false;
  }
  if (left.members.length !== right.members.length) return false;
  for (let i = 0; i < left.members.length; i += 1) {
    const a = left.members[i]!;
    const b = right.members[i]!;
    if (
      a.name !== b.name ||
      a.role !== b.role ||
      a.threadId !== b.threadId ||
      a.state !== b.state ||
      a.lastReadSeq !== b.lastReadSeq ||
      !stringArraysEqual(a.channels, b.channels)
    ) {
      return false;
    }
  }
  return true;
}

/**
 * Compares only the posts and member topology fields SwarmGraph uses for layout and edges,
 * ignoring high-frequency activity strings, token metrics, and read cursors.
 */
export function areSwarmGraphTopologyEqual(
  leftMembers: ReadonlyArray<AgySwarmMember>,
  leftPosts: ReadonlyArray<AgySwarmPost>,
  rightMembers: ReadonlyArray<AgySwarmMember>,
  rightPosts: ReadonlyArray<AgySwarmPost>,
): boolean {
  if (!postWindowsEqual(leftPosts, rightPosts)) return false;
  if (leftMembers === rightMembers) return true;
  if (leftMembers.length !== rightMembers.length) return false;
  for (let i = 0; i < leftMembers.length; i += 1) {
    const a = leftMembers[i]!;
    const b = rightMembers[i]!;
    if (
      a.name !== b.name ||
      a.role !== b.role ||
      a.state !== b.state ||
      a.killedAt !== b.killedAt ||
      a.addedBy !== b.addedBy ||
      a.lastPostSeq !== b.lastPostSeq ||
      !stringArraysEqual(a.channels, b.channels)
    ) {
      return false;
    }
  }
  return true;
}

/** Compares every member field displayed by SwarmMembers's MemberCard and MemberInspector. */
export function areSwarmMembersEqualForCard(left: AgySwarmMember, right: AgySwarmMember): boolean {
  if (left === right) return true;
  return (
    left.name === right.name &&
    left.threadId === right.threadId &&
    left.role === right.role &&
    left.state === right.state &&
    left.activity === right.activity &&
    left.model === right.model &&
    left.instanceId === right.instanceId &&
    left.workspace === right.workspace &&
    left.worktreePath === right.worktreePath &&
    left.branch === right.branch &&
    left.worktreeUnmergedCommits === right.worktreeUnmergedCommits &&
    left.worktreeDirty === right.worktreeDirty &&
    left.lastFailureClass === right.lastFailureClass &&
    left.lastFailureResetAt === right.lastFailureResetAt &&
    left.scratchDir === right.scratchDir &&
    left.canManage === right.canManage &&
    left.readOnly === right.readOnly &&
    left.lastPostSeq === right.lastPostSeq &&
    left.lastReadSeq === right.lastReadSeq &&
    left.brief === right.brief &&
    left.addedBy === right.addedBy &&
    left.killedAt === right.killedAt &&
    left.paused === right.paused &&
    left.failoverCount === right.failoverCount &&
    left.activeFailoverFrom === right.activeFailoverFrom &&
    left.budgetStatus === right.budgetStatus &&
    left.estimatedCostUsd === right.estimatedCostUsd &&
    left.reasoningEffort === right.reasoningEffort &&
    left.budget === right.budget &&
    stringArraysEqual(left.owns, right.owns) &&
    stringArraysEqual(left.channels, right.channels) &&
    areSwarmMetricsEqual(left.metrics, right.metrics)
  );
}

export interface ComposerAutocompleteItem {
  readonly kind: "member" | "all" | "channel" | "seq";
  readonly label: string;
  readonly detail?: string | undefined;
  readonly insertText: string;
}

export interface ComposerAutocompleteMatch {
  readonly start: number;
  readonly end: number;
  readonly items: ReadonlyArray<ComposerAutocompleteItem>;
}

const AUTOCOMPLETE_TRIGGER = /(?:^|[\s([{"'])([@#][#a-z0-9_-]*)$/iu;

export function composerAutocompleteSuggestions(
  draft: string,
  cursor: number,
  members: ReadonlyArray<AgySwarmMember>,
  channels: ReadonlyArray<string>,
  posts: ReadonlyArray<AgySwarmPost>,
): ComposerAutocompleteMatch | null {
  const safeCursor = Math.max(0, Math.min(cursor, draft.length));
  const before = draft.slice(0, safeCursor);
  const match = AUTOCOMPLETE_TRIGGER.exec(before);
  if (match === null) return null;
  const token = match[1]!;
  const start = safeCursor - token.length;
  const items: ComposerAutocompleteItem[] = [];

  if (token.startsWith("@#")) {
    const q = token.slice(2).toLowerCase();
    for (const ch of channels) {
      if (q === "" || ch.toLowerCase().includes(q)) {
        items.push({
          kind: "channel",
          label: `@#${ch}`,
          insertText: `@#${ch} `,
        });
      }
    }
  } else if (token.startsWith("@")) {
    const q = token.slice(1).toLowerCase();
    const live = members
      .filter((m) => m.state !== "killed")
      .toSorted((a, b) => {
        if (a.role === "coordinator" && b.role !== "coordinator") return -1;
        if (b.role === "coordinator" && a.role !== "coordinator") return 1;
        return a.name.localeCompare(b.name);
      });
    for (const member of live) {
      if (q === "" || member.name.toLowerCase().includes(q)) {
        items.push({
          kind: "member",
          label: `@${member.name}`,
          detail: member.state,
          insertText: `@${member.name} `,
        });
      }
    }
    if (q === "" || "all".startsWith(q)) {
      items.push({
        kind: "all",
        label: "@all",
        insertText: "@all ",
      });
    }
    for (const ch of channels) {
      if (ch !== "main" && (q === "" || ch.toLowerCase().includes(q))) {
        items.push({
          kind: "channel",
          label: `@#${ch}`,
          insertText: `@#${ch} `,
        });
      }
    }
  } else if (token.startsWith("#")) {
    const q = token.slice(1).toLowerCase();
    if (/^\d*$/u.test(q)) {
      for (let i = posts.length - 1; i >= 0 && items.length < 8; i -= 1) {
        const post = posts[i]!;
        const seqStr = String(post.seq);
        if (q === "" || seqStr.startsWith(q)) {
          const preview = postBody(post).replace(/\s+/gu, " ").slice(0, 48);
          items.push({
            kind: "seq",
            label: `#${post.seq}`,
            detail: `@${post.from}: ${preview}`,
            insertText: `#${post.seq} `,
          });
        }
      }
    }
    for (const ch of channels) {
      if (q === "" || ch.toLowerCase().includes(q)) {
        items.push({
          kind: "channel",
          label: `#${ch}`,
          detail: "channel",
          insertText: `#${ch} `,
        });
      }
    }
  }

  if (items.length === 0) return null;
  return { start, end: safeCursor, items: items.slice(0, 8) };
}
