import type { AgySwarmMember, AgySwarmPost, AgySwarmSnapshot } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import {
  areSwarmBoardSnapshotsEqual,
  areSwarmGraphTopologyEqual,
  areSwarmMembersEqualForCard,
  buildGraphDetails,
  channelSummaries,
  composerAutocompleteSuggestions,
  composerWakeTargets,
  computeAdaptiveGraphLayout,
  extractSeqRefs,
  GRAPH_NODE_HEIGHT,
  groupMembersByPriority,
  matchesBoardQuickFilter,
  memberContextUsage,
  memberUnreadCount,
  parsePostSignal,
  sortedQuickMentionMembers,
} from "./swarmTabs.logic";

const member = (name: string, overrides: Partial<AgySwarmMember> = {}): AgySwarmMember =>
  ({
    name,
    threadId: `thread-${name}`,
    role: name === "coordinator" ? "coordinator" : "worker",
    addedBy: name === "coordinator" ? "user" : "coordinator",
    instanceId: null,
    model: "gemini-3.1-pro",
    workspace: "inherit",
    channels: ["main"],
    brief: null,
    createdAt: "2026-01-01T00:00:00.000Z",
    killedAt: null,
    lastReadSeq: 0,
    lastPostSeq: null,
    state: "working",
    activity: null,
    ...overrides,
  }) as AgySwarmMember;

const post = (seq: number, overrides: Partial<AgySwarmPost> = {}): AgySwarmPost => ({
  seq,
  from: "coordinator",
  text: "",
  mentions: [],
  channel: "main",
  kind: "post",
  createdAt: "2026-01-01T00:00:00.000Z",
  ...overrides,
});

describe("swarmTabs.logic", () => {
  it("parses leading semantic signal tags and strips them from body", () => {
    expect(
      parsePostSignal(
        post(1, {
          from: "alpha",
          mentions: ["coordinator"],
          text: "@coordinator [done] Shipped the board redesign",
        }),
      ),
    ).toEqual({ tag: "done", body: "Shipped the board redesign" });

    expect(
      parsePostSignal(
        post(2, {
          from: "beta",
          text: "[BLOCKED] Missing API credentials",
        }),
      ),
    ).toEqual({ tag: "blocked", body: "Missing API credentials" });

    expect(
      parsePostSignal(
        post(3, {
          kind: "stall",
          text: "@coordinator [stall] worker-1 is quiet",
          mentions: ["coordinator"],
        }),
      ),
    ).toEqual({ tag: "stall", body: "worker-1 is quiet" });

    expect(parsePostSignal(post(4, { text: "Normal status note" }))).toEqual({
      tag: null,
      body: "Normal status note",
    });
  });

  it("extracts valid post #seq citations while skipping channels and hex strings", () => {
    expect(
      extractSeqRefs("See #4, #12, and #4 again. Ignore #main, #fff, and #999.", {
        excludeSeq: 12,
        maxSeq: 20,
      }),
    ).toEqual([4]);
  });

  it("filters posts by board quick filter pills", () => {
    const donePost = post(1, { text: "[done] finished" });
    const mentionPost = post(2, { mentions: ["alpha"], text: "take a look" });
    const plainPost = post(3, { text: "just a note" });

    expect(matchesBoardQuickFilter(donePost, "signals")).toBe(true);
    expect(matchesBoardQuickFilter(plainPost, "signals")).toBe(false);
    expect(matchesBoardQuickFilter(mentionPost, "mentions")).toBe(true);
    expect(matchesBoardQuickFilter(plainPost, "mentions")).toBe(false);
    expect(matchesBoardQuickFilter(plainPost, "all")).toBe(true);
  });

  it("summarizes channel topics, post counts, and unread counts", () => {
    const members = [
      member("coordinator", { lastReadSeq: 1 }),
      member("alpha", { channels: ["main", "frontend"], lastReadSeq: 2 }),
    ];
    const posts = [
      post(1, { from: "coordinator", channel: "main" }),
      post(2, { from: "alpha", channel: "frontend" }),
      post(3, { from: "alpha", channel: "frontend" }),
    ];
    const snap = {
      members,
      posts,
      channels: [
        { name: "main", topic: "Primary coordination", createdBy: "coordinator", archived: false },
        { name: "frontend", topic: "UI craft & tests", createdBy: "coordinator", archived: false },
      ],
    } as unknown as AgySwarmSnapshot;

    expect(channelSummaries(snap, "thread-coordinator")).toEqual([
      { name: "main", topic: "Primary coordination", postCount: 1, unreadCount: 0 },
      { name: "frontend", topic: "UI craft & tests", postCount: 2, unreadCount: 2 },
    ]);
  });

  it("resolves live composer wake targets for direct mentions, groups, channels, and @all", () => {
    const roster = [
      member("coordinator", { state: "waiting" }),
      member("fix-1", { channels: ["main", "ui"], state: "working" }),
      member("fix-2", { channels: ["main", "ui"], state: "waiting" }),
      member("old", { state: "killed" }),
    ];

    expect(composerWakeTargets(roster, "silent note")).toEqual({
      tokens: [],
      wakesAll: false,
      targets: [],
    });

    expect(composerWakeTargets(roster, "@fix check this").targets.map((m) => m.name)).toEqual([
      "fix-1",
      "fix-2",
    ]);

    expect(composerWakeTargets(roster, "@#ui ping").targets.map((m) => m.name)).toEqual([
      "coordinator",
      "fix-1",
      "fix-2",
    ]);

    const allPreview = composerWakeTargets(roster, "@all wrap up");
    expect(allPreview.wakesAll).toBe(true);
    expect(allPreview.targets.map((m) => m.name)).toEqual(["coordinator", "fix-1", "fix-2"]);
  });

  it("sorts quick mention workers by urgency and groups members by priority", () => {
    const roster = [
      member("coordinator", { state: "waiting" }),
      member("zeta", { state: "waiting", brief: "writes docs" }),
      member("alpha", { state: "needs-input", activity: "waiting for approval" }),
      member("beta", { state: "working", owns: ["apps/web/src/swarm"] }),
      member("retired-1", { state: "killed" }),
    ];

    expect(sortedQuickMentionMembers(roster).map((m) => m.name)).toEqual(["alpha", "beta", "zeta"]);

    const grouped = groupMembersByPriority(roster, "", "all");
    expect(grouped.coordinators.map((m) => m.name)).toEqual(["coordinator"]);
    expect(grouped.needsInput.map((m) => m.name)).toEqual(["alpha"]);
    expect(grouped.working.map((m) => m.name)).toEqual(["beta"]);
    expect(grouped.standingBy.map((m) => m.name)).toEqual(["zeta"]);
    expect(grouped.retired.map((m) => m.name)).toEqual(["retired-1"]);

    expect(groupMembersByPriority(roster, "apps/web", "all").working.map((m) => m.name)).toEqual([
      "beta",
    ]);
    expect(groupMembersByPriority(roster, "", "needs-input").needsInput.map((m) => m.name)).toEqual(
      ["alpha"],
    );
  });

  it("computes context usage percentage and tone thresholds", () => {
    expect(memberContextUsage(undefined)).toBeNull();
    expect(
      memberContextUsage({
        turns: 2,
        inputTokens: 1000,
        outputTokens: 500,
        cachedInputTokens: 0,
        reasoningTokens: 0,
        totalTokens: 1500,
        lastContextTokens: 100_000,
        maxContextTokens: 200_000,
      }),
    ).toEqual({ used: 100_000, max: 200_000, percent: 50, tone: "normal" });

    expect(
      memberContextUsage({
        turns: 2,
        inputTokens: 1000,
        outputTokens: 500,
        cachedInputTokens: 0,
        reasoningTokens: 0,
        totalTokens: 1500,
        lastContextTokens: 160_000,
        maxContextTokens: 200_000,
      })?.tone,
    ).toBe("warning");

    expect(
      memberContextUsage({
        turns: 2,
        inputTokens: 1000,
        outputTokens: 500,
        cachedInputTokens: 0,
        reasoningTokens: 0,
        totalTokens: 1500,
        lastContextTokens: 185_000,
        maxContextTokens: 200_000,
      })?.tone,
    ).toBe("danger");

    expect(memberUnreadCount(member("alpha", { lastReadSeq: 4 }), 9)).toBe(5);
    expect(memberUnreadCount(member("old", { state: "killed", lastReadSeq: 1 }), 9)).toBe(0);
  });

  it("computes collision-free deterministic graph layouts for large rosters", () => {
    const roster = [
      member("coordinator"),
      ...Array.from({ length: 12 }, (_, index) => member(`worker-specialist-${index + 1}`)),
    ];
    const layout = computeAdaptiveGraphLayout(roster);
    expect(layout.nodes).toHaveLength(13);

    // Verify zero pairwise bounding-box overlaps.
    for (let i = 0; i < layout.nodes.length; i += 1) {
      for (let j = i + 1; j < layout.nodes.length; j += 1) {
        const left = layout.nodes[i]!;
        const right = layout.nodes[j]!;
        const minDx =
          layout.halfWidths.get(left.member.name)! + layout.halfWidths.get(right.member.name)!;
        const overlapsX = Math.abs(left.x - right.x) < minDx;
        const overlapsY = Math.abs(left.y - right.y) < GRAPH_NODE_HEIGHT;
        expect(overlapsX && overlapsY).toBe(false);
      }
    }
  });

  it("tracks graph edge exchanges, latest edges, delegations, and member stats", () => {
    const roster = [
      member("coordinator", { addedBy: "user" }),
      member("alpha", { addedBy: "coordinator" }),
      member("helper", { addedBy: "alpha" }),
    ];
    const posts = [
      post(1, { from: "coordinator", mentions: ["alpha"], text: "@alpha start" }),
      post(2, { from: "alpha", mentions: ["helper"], text: "@helper check tests" }),
    ];
    const details = buildGraphDetails(roster, posts, false);

    expect(details.delegations).toEqual([
      { from: "coordinator", to: "alpha" },
      { from: "alpha", to: "helper" },
    ]);
    expect([...details.latestEdgeKeys]).toEqual(["alpha>helper"]);
    expect(details.edgeDetails.get("alpha>helper")?.isLatest).toBe(true);
    expect(details.edgeDetails.get("coordinator>alpha")?.isLatest).toBe(false);
    expect(details.memberStats.get("alpha")).toMatchObject({ sent: 1, received: 1 });
  });

  it("handles retired cutoffs and @all expansion in single-pass buildGraphDetails", () => {
    const roster = [
      member("coordinator", { addedBy: "user" }),
      member("alpha", { addedBy: "coordinator" }),
      member("old", {
        addedBy: "coordinator",
        state: "killed",
        killedAt: "2026-01-01T00:01:00.000Z",
      }),
    ];
    const posts = [
      post(1, {
        from: "coordinator",
        mentions: ["all"],
        text: "@all kickoff",
        createdAt: "2026-01-01T00:00:30.000Z",
      }),
      post(2, {
        from: "coordinator",
        mentions: ["all"],
        text: "@all update after old left",
        createdAt: "2026-01-01T00:02:00.000Z",
      }),
    ];
    const collapsed = buildGraphDetails(roster, posts, false);
    expect(collapsed.frame.edges).toEqual([]);
    expect(collapsed.frame.allPosts.get("coordinator")).toBe(2);

    const expanded = buildGraphDetails(roster, posts, true);
    expect(expanded.edgeDetails.get("coordinator>alpha")?.edge).toMatchObject({
      count: 2,
      viaAll: true,
    });
    expect(expanded.edgeDetails.get("coordinator>old")?.edge).toMatchObject({
      count: 1,
      viaAll: true,
    });
    expect([...expanded.latestEdgeKeys]).toEqual(["coordinator>alpha"]);
  });

  it("isolates activity and token ticks from board and graph structural comparators", () => {
    const baseMetrics = {
      turns: 1,
      inputTokens: 500,
      outputTokens: 100,
      cachedInputTokens: 0,
      reasoningTokens: 0,
      totalTokens: 600,
      lastContextTokens: 5_000,
      maxContextTokens: 200_000,
    };
    const makeSnap = (
      memberOverrides: Partial<AgySwarmMember> = {},
      snapOverrides: Partial<AgySwarmSnapshot> = {},
    ): AgySwarmSnapshot =>
      ({
        id: "swarm-1",
        title: "Opt",
        kind: "swarm",
        createdAt: "2026-01-01T00:00:00.000Z",
        doneAt: null,
        head: 1,
        oldestIncludedSeq: 1,
        totalPostCount: 1,
        channels: [{ name: "main", topic: "", createdBy: "coordinator", archived: false }],
        members: [
          member("coordinator", { metrics: baseMetrics }),
          member("alpha", { activity: "Reading file", metrics: baseMetrics, ...memberOverrides }),
        ],
        posts: [post(1, { from: "coordinator", mentions: ["alpha"], text: "@alpha go" })],
        plan: null,
        metrics: baseMetrics,
        ...snapOverrides,
      }) as unknown as AgySwarmSnapshot;

    const a = makeSnap();
    const activityAndMetricTick = makeSnap(
      {
        activity: "Running tests",
        metrics: { ...baseMetrics, turns: 2, totalTokens: 1_500, lastContextTokens: 20_000 },
      },
      {
        metrics: { ...baseMetrics, turns: 2, totalTokens: 1_500 },
      },
    );
    expect(areSwarmBoardSnapshotsEqual(a, activityAndMetricTick)).toBe(true);
    expect(
      areSwarmGraphTopologyEqual(
        a.members,
        a.posts,
        activityAndMetricTick.members,
        activityAndMetricTick.posts,
      ),
    ).toBe(true);
    expect(areSwarmMembersEqualForCard(a.members[0]!, activityAndMetricTick.members[0]!)).toBe(
      true,
    );
    expect(areSwarmMembersEqualForCard(a.members[1]!, activityAndMetricTick.members[1]!)).toBe(
      false,
    );

    const newPost = makeSnap(
      {},
      {
        head: 2,
        totalPostCount: 2,
        posts: [
          post(1, { from: "coordinator", mentions: ["alpha"], text: "@alpha go" }),
          post(2, { from: "alpha", mentions: ["coordinator"], text: "@coordinator [done]" }),
        ],
      },
    );
    expect(areSwarmBoardSnapshotsEqual(a, newPost)).toBe(false);
    expect(areSwarmGraphTopologyEqual(a.members, a.posts, newPost.members, newPost.posts)).toBe(
      false,
    );

    const stateChange = makeSnap({ state: "waiting" });
    expect(areSwarmBoardSnapshotsEqual(a, stateChange)).toBe(false);
    expect(
      areSwarmGraphTopologyEqual(a.members, a.posts, stateChange.members, stateChange.posts),
    ).toBe(false);

    const worktreePopulated = makeSnap({ worktreePath: "/repo-wt/alpha" });
    expect(areSwarmMembersEqualForCard(a.members[1]!, worktreePopulated.members[1]!)).toBe(false);

    const scratchPopulated = makeSnap({ scratchDir: "/tmp/swarm/scratch/alpha" });
    expect(areSwarmMembersEqualForCard(a.members[1]!, scratchPopulated.members[1]!)).toBe(false);

    const quotaFailed = makeSnap({
      lastFailureClass: "usage_limit",
      lastFailureResetAt: "2026-12-06T00:00:00Z",
    });
    expect(areSwarmMembersEqualForCard(a.members[1]!, quotaFailed.members[1]!)).toBe(false);

    const unmergedUpdated = makeSnap({ worktreeUnmergedCommits: 3, worktreeDirty: true });
    expect(areSwarmMembersEqualForCard(a.members[1]!, unmergedUpdated.members[1]!)).toBe(false);
  });

  it("parses [quota] signals and suggests @member, @all, @#channel, and #seq completions", () => {
    expect(
      parsePostSignal(
        post(5, { text: "@coordinator [quota] worker hit usage limit", mentions: ["coordinator"] }),
      ),
    ).toEqual({
      tag: "quota",
      body: "worker hit usage limit",
    });

    const members = [
      member("coordinator"),
      member("api", { state: "working" }),
      member("retired", { state: "killed" }),
    ];
    const channels = ["main", "backend"];
    const posts = [post(12, { from: "api", text: "finished endpoint" })];

    const atMatch = composerAutocompleteSuggestions("ping @a", 7, members, channels, posts);
    expect(atMatch?.start).toBe(5);
    expect(atMatch?.items.map((item) => item.label)).toEqual([
      "@coordinator",
      "@api",
      "@all",
      "@#backend",
    ]);

    const seqMatch = composerAutocompleteSuggestions("see #1", 6, members, channels, posts);
    expect(seqMatch?.items[0]?.label).toBe("#12");
  });
});
