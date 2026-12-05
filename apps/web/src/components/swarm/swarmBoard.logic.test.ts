import { mergeDeltaSwarmSnapshot } from "@t3tools/client-runtime/state/agy-swarm";
import type { AgySwarmMember, AgySwarmPost, AgySwarmSnapshot } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import {
  areSwarmMetricsEqual,
  beeFromMap,
  boostRoundProgress,
  buildMemberBeeMap,
  buildPostBySeqMap,
  draftWakeTargets,
  filterPosts,
  firstUnreadSeq,
  formatElapsedShort,
  formatTokenCount,
  graphFrame,
  groupMembers,
  isDirtyWorktreeKillError,
  latestSwarmTimestamp,
  layoutGraph,
  memberBee,
  memberBriefPreview,
  memberCacheHitPercent,
  memberContextPercent,
  memberCue,
  memberSnippet,
  memberTaskStatus,
  memberUnreadCount,
  mergePosts,
  milestoneProgress,
  needsInputMembers,
  nextNeedsInputMember,
  NO_POST_FILTER,
  overviewWorkers,
  parseDelimitedList,
  parsePostTag,
  postBody,
  postCue,
  previewWorkerBees,
  QUEEN_BEE,
  runningMembers,
  swarmTaskSummary,
  threadProgress,
  visibleChannels,
  WORKER_BEES,
} from "./swarmBoard.logic";

const member = (name: string, overrides: Partial<AgySwarmMember> = {}): AgySwarmMember =>
  ({
    name,
    threadId: `thread-${name}`,
    role: name === "coordinator" ? "coordinator" : "worker",
    channels: ["main"],
    state: "working",
    lastReadSeq: 0,
    lastPostSeq: null,
    killedAt: null,
    activity: null,
    model: null,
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

const snapshot = (
  members: ReadonlyArray<AgySwarmMember>,
  posts: ReadonlyArray<AgySwarmPost>,
): AgySwarmSnapshot =>
  ({ members, posts, channels: [{ name: "fix", archived: false }] }) as unknown as AgySwarmSnapshot;

const team = [
  member("coordinator", { lastReadSeq: 2 }),
  member("fix-1", { channels: ["main", "fix"], lastReadSeq: 4 }),
  member("fix-2", { channels: ["main", "fix"] }),
  member("docs"),
];

describe("swarm board logic", () => {
  it("gives the coordinator the queen and every worker its own lasting hue", () => {
    expect(memberBee(team, "coordinator")).toBe(QUEEN_BEE);
    const workers = Array.from({ length: 9 }, (_, index) => member(`w${index}`));
    const bees = workers.map((worker) => memberBee(workers, worker.name));
    expect(new Set(bees).size).toBe(9);
    expect(bees).not.toContain(QUEEN_BEE);
    const grown = [...workers, member("late")];
    expect(workers.map((worker) => memberBee(grown, worker.name))).toEqual(bees);
    expect(memberBee(team, "monitor")).toBe(memberBee([], "monitor"));
  });

  it("cues a bee only for what lands after the view opened", () => {
    const done = post(6, {
      from: "docs",
      text: "@coordinator [done] shipped",
      mentions: ["coordinator"],
    });
    expect(postCue(post(3), 5)).toBeUndefined();
    expect(postCue(post(7), 5)).toEqual({ kind: "flap", key: "post-7" });
    expect(postCue(done, 5)).toEqual({ kind: "settle", key: "post-6" });
    const since = { seq: 5, names: new Set(["coordinator", "docs"]) };
    expect(memberCue(member("docs", { lastPostSeq: 6 }), [done], since)?.kind).toBe("settle");
    expect(memberCue(member("docs", { lastPostSeq: 4 }), [], since)).toBeUndefined();
    expect(memberCue(member("fix-3"), [], since)).toEqual({ kind: "flap", key: "joined" });
  });

  it("strips the mentions the header already lists, and a stall's tag", () => {
    expect(
      postBody(post(1, { text: "@fix-1, @docs: ship `a.ts`", mentions: ["fix-1", "docs"] })),
    ).toBe("ship `a.ts`");
    expect(postBody(post(2, { text: "@nobody hi", mentions: [] }))).toBe("@nobody hi");
    expect(
      postBody(
        post(3, {
          kind: "stall",
          text: "@coordinator [stall] #2 is waiting",
          mentions: ["coordinator"],
        }),
      ),
    ).toBe("#2 is waiting");
  });

  it("filters posts from or to a member through groups, channels and @all", () => {
    const swarm = snapshot(team, [
      post(1, { mentions: ["fix"] }),
      post(2, { mentions: ["all"] }),
      post(3, { mentions: ["#fix"], channel: "fix" }),
      post(4, { from: "docs", mentions: ["coordinator"], text: "Done with README" }),
    ]);
    const seqs = (filter: Partial<typeof NO_POST_FILTER>) =>
      filterPosts(swarm, { ...NO_POST_FILTER, ...filter }).map((entry) => entry.seq);
    expect(seqs({ member: "fix-2" })).toEqual([1, 2, 3]);
    expect(seqs({ member: "docs" })).toEqual([2, 4]);
    expect(seqs({ channel: "fix" })).toEqual([3]);
    expect(seqs({ query: "readme" })).toEqual([4]);
    expect(visibleChannels(swarm)).toEqual(["main", "fix"]);
  });

  it("marks the first post the viewed member has not read, else the coordinator's", () => {
    const swarm = snapshot(team, [
      post(1),
      post(2),
      post(3, { from: "fix-1" }),
      post(4),
      post(5, { from: "docs" }),
    ]);
    expect(firstUnreadSeq(swarm, "thread-fix-1")).toBe(5);
    expect(firstUnreadSeq(swarm, "some-other-thread")).toBe(3);
    // The coordinator's own post after its read mark is not news to it.
    expect(firstUnreadSeq(swarm, "thread-coordinator", [post(4), post(5, { from: "docs" })])).toBe(
      5,
    );
  });

  it("groups members and finds what each is on", () => {
    const groups = groupMembers(
      [
        member("coordinator", { state: "waiting" }),
        member("a", { state: "needs-input" }),
        member("b", { state: "stopped" }),
        member("c", { state: "killed" }),
      ],
      "",
    );
    expect(
      [groups.coordinators, groups.active, groups.standingBy, groups.retired].map((group) =>
        group.map((entry) => entry.name),
      ),
    ).toEqual([["coordinator"], ["a"], ["b"], ["c"]]);
    expect(
      memberSnippet(member("a", { state: "waiting", activity: "swarm_wait", lastPostSeq: 1 }), [
        post(1, {
          from: "a",
          text: "@coordinator  ready\n- **for** `review`",
          mentions: ["coordinator"],
        }),
      ]),
    ).toBe("ready for review");
    expect(
      memberSnippet(member("a", { state: "waiting", lastPostSeq: 2 }), [
        post(2, { from: "a", text: "[done] pow(a, b) returns `a ** b`, so 2 ** 3 is 8" }),
      ]),
    ).toBe("[done] pow(a, b) returns a ** b, so 2 ** 3 is 8");
    expect(
      memberSnippet(member("a", { state: "waiting", lastPostSeq: 3 }), [
        post(3, {
          from: "a",
          text: "checked `**kwargs` and `**opts` in apps/server/**/*.ts and apps/web/**/*.ts (2**3, 4**5, **`ok`**)",
        }),
      ]),
    ).toBe(
      "checked **kwargs and **opts in apps/server/**/*.ts and apps/web/**/*.ts (2**3, 4**5, ok)",
    );
  });

  it("counts mentions per direction and leaves @all to its toggle", () => {
    const posts = [
      post(1, { mentions: ["fix"] }),
      post(2, { mentions: ["all"] }),
      post(3, { mentions: ["#fix"] }),
      post(4, { from: "docs", mentions: ["coordinator"] }),
      post(5, { from: "fix-1" }),
      post(6, { kind: "stall", from: "monitor", mentions: ["coordinator"] }),
    ];
    const counts = (expandAll: boolean) => {
      const frame = graphFrame(
        [...team, member("old", { state: "killed", killedAt: "2025-12-31T00:00:00.000Z" })],
        posts,
        expandAll,
      );
      return {
        edges: Object.fromEntries(
          frame.edges.map((edge) => [`${edge.from}>${edge.to}`, [edge.count, edge.viaAll]]),
        ),
        all: Object.fromEntries(frame.allPosts),
        unaddressed: [...frame.unaddressed],
      };
    };
    expect(counts(false)).toEqual({
      edges: {
        "coordinator>fix-1": [2, false],
        "coordinator>fix-2": [2, false],
        "docs>coordinator": [1, false],
      },
      all: { coordinator: 1 },
      unaddressed: ["fix-1"],
    });
    expect(counts(true).edges["coordinator>docs"]).toEqual([1, true]);
    expect(counts(true).edges["coordinator>fix-1"]).toEqual([3, false]);
    expect(counts(true).edges["coordinator>old"]).toBeUndefined();
  });

  it("puts the coordinator on top", () => {
    const nodes = layoutGraph([member("a"), member("coordinator"), member("b")], 100, 100);
    expect(nodes[0]).toMatchObject({ member: { name: "coordinator" }, x: 50 });
    expect(nodes[0]!.y).toBeLessThan(nodes[1]!.y);
  });

  it("merges paginated posts without duplicates and formats token metrics", () => {
    const merged = mergePosts([post(1), post(2)], [post(2, { text: "updated" }), post(3)]);
    expect(merged.map((entry) => entry.seq)).toEqual([1, 2, 3]);
    expect(merged[1]?.text).toBe("updated");
    expect(formatTokenCount(420)).toBe("420");
    expect(formatTokenCount(1_240)).toBe("1.2k");
    expect(formatTokenCount(48_400)).toBe("48k");
    expect(formatTokenCount(1_450_000)).toBe("1.5M");
    expect(
      isDirtyWorktreeKillError("Worktree has uncommitted changes. Pass force: true to remove it."),
    ).toBe(true);
    expect(isDirtyWorktreeKillError("Member not found")).toBe(false);
    expect(parseDelimitedList("apps/web/src/, apps/server/src/\napps/web/src/")).toEqual([
      "apps/web/src/",
      "apps/server/src/",
    ]);
  });

  it("cycles through members needing input and summarizes milestones and boost rounds", () => {
    const waiting = [
      member("coordinator", { state: "waiting" }),
      member("worker-a", { state: "needs-input" }),
      member("worker-b", { state: "needs-input" }),
      member("worker-c", { state: "working" }),
    ];
    expect(needsInputMembers(waiting).map((entry) => entry.name)).toEqual(["worker-a", "worker-b"]);
    expect(nextNeedsInputMember(waiting, "thread-coordinator")?.name).toBe("worker-a");
    expect(nextNeedsInputMember(waiting, "thread-worker-a")?.name).toBe("worker-b");
    expect(nextNeedsInputMember(waiting, "thread-worker-b")?.name).toBe("worker-a");
    expect(
      nextNeedsInputMember([member("only", { state: "needs-input" })], "thread-only"),
    ).toBeNull();

    expect(
      milestoneProgress({
        goal: { title: "Ship v2", line: "All milestones" },
        threads: [],
        tasks: {},
        milestones: [
          { id: "m1", title: "Core", status: "passed" },
          { id: "m2", title: "Audit", status: "verifying" },
          { id: "m3", title: "Release", status: "blocked" },
        ],
      }),
    ).toEqual({ passed: 1, blocked: 1, total: 3 });
    expect(milestoneProgress(null)).toBeNull();

    expect(
      boostRoundProgress({
        goal: { title: "Boost", line: "Challenge rounds" },
        threads: [],
        tasks: {},
        rounds: [
          { round: 0, status: "fixed", worker: "deep-coder" },
          { round: 1, status: "clean", worker: "verifier" },
          { round: 2, status: "running", worker: "challenger" },
        ],
      }),
    ).toEqual({ total: 3, fixed: 1, clean: 1, running: 1 });
  });

  it("orders overview workers alphabetically with retired last and pads preview bees", () => {
    const roster = [
      member("coordinator", { state: "waiting" }),
      member("zeta", { state: "working" }),
      member("old-a", { state: "killed" }),
      member("alpha", { state: "waiting" }),
      member("old-b", { state: "killed" }),
    ];
    expect(overviewWorkers(roster).map((entry) => entry.name)).toEqual([
      "alpha",
      "zeta",
      "old-a",
      "old-b",
    ]);

    const few = [member("coordinator"), member("alpha")];
    const bees = previewWorkerBees(few, 3);
    expect(bees).toHaveLength(3);
    expect(bees[0]).toBe(memberBee(few, "alpha"));
    expect(bees.every((bee) => !bee.queen)).toBe(true);
    expect(QUEEN_BEE.stroke).toBe("stroke-amber-400");
    expect(QUEEN_BEE.bgDot).toBe("bg-amber-400");
    expect(
      WORKER_BEES.every((bee) => bee.stroke.startsWith("stroke-") && bee.bgDot.startsWith("bg-")),
    ).toBe(true);
  });

  it("derives member task status, thread progress, and unified swarm task summary", () => {
    const members = [
      member("coordinator", { state: "waiting" }),
      member("alpha", { state: "working", activity: "Edit SwarmPanel.tsx" }),
      member("beta", { state: "waiting", lastPostSeq: 2 }),
      member("gamma", { state: "needs-input", activity: "Approve schema" }),
      member("delta", { state: "waiting" }),
      member("epsilon", { state: "killed" }),
      member("zeta", { state: "stopped" }),
    ];
    const posts = [
      post(1, { from: "coordinator", text: "Go" }),
      post(2, { from: "beta", mentions: ["coordinator"], text: "@coordinator [done] Finished" }),
    ];

    expect(memberTaskStatus(members[1], posts)).toBe("running");
    expect(memberTaskStatus(members[2], posts)).toBe("done");
    expect(memberTaskStatus(members[3], posts)).toBe("needs-input");
    expect(memberTaskStatus(members[4], posts)).toBe("queued");
    expect(memberTaskStatus(members[5], posts)).toBe("done");
    expect(memberTaskStatus(members[6], posts)).toBe("stopped");
    expect(memberTaskStatus(undefined, posts)).toBe("queued");

    const movingThread = threadProgress(
      { id: "t1", title: "Chrome", goal: "Header & tabs", tasks: ["alpha", "beta"] },
      members,
      posts,
    );
    expect(movingThread).toMatchObject({
      total: 2,
      done: 1,
      running: 1,
      needsInput: 0,
      status: "moving",
      activeCue: "Edit SwarmPanel.tsx",
    });
    expect(movingThread.activeMember?.name).toBe("alpha");

    const blockedThread = threadProgress(
      { id: "t2", title: "Schema", goal: "Wire check", tasks: ["gamma", "alpha"] },
      members,
      posts,
    );
    expect(blockedThread.status).toBe("needs-input");
    expect(blockedThread.activeMember?.name).toBe("gamma");

    const doneThread = threadProgress(
      { id: "t3", title: "Cleanup", goal: "Retire old code", tasks: ["beta", "epsilon"] },
      members,
      posts,
    );
    expect(doneThread.status).toBe("done");
    expect(doneThread.activeMember).toBeNull();

    const plannedSwarm = {
      ...snapshot(members, posts),
      plan: {
        goal: { title: "Ship", line: "All work" },
        tasks: { alpha: "Header", beta: "Tests", delta: "Docs" },
        threads: [
          { id: "t1", title: "Chrome", goal: "Header", tasks: ["alpha", "beta"] },
          { id: "t3", title: "Cleanup", goal: "Done", tasks: ["epsilon"] },
        ],
      },
    } as unknown as AgySwarmSnapshot;

    // Includes both planned tasks and live workers spawned outside plan.tasks/plan.threads.
    expect(swarmTaskSummary(plannedSwarm)).toEqual({
      total: 6,
      done: 2,
      running: 1,
      needsInput: 1,
      stopped: 1,
      queued: 1,
      openThreads: 1,
      doneThreads: 1,
      totalThreads: 2,
    });

    const unplannedWaveSwarm = {
      ...snapshot(
        [
          member("coordinator", { state: "waiting" }),
          member("alpha", { state: "killed" }),
          member("wave-2-a", { state: "working" }),
          member("wave-2-b", { state: "working" }),
        ],
        [],
      ),
      plan: {
        goal: { title: "Ship", line: "All work" },
        tasks: { alpha: "Done task", queuedTask: "Not spawned yet" },
        threads: [{ id: "t1", title: "Phase 1", goal: "Initial", tasks: ["alpha", "queuedTask"] }],
      },
    } as unknown as AgySwarmSnapshot;

    expect(swarmTaskSummary(unplannedWaveSwarm)).toEqual({
      total: 4,
      done: 1,
      running: 2,
      needsInput: 0,
      stopped: 0,
      queued: 1,
      openThreads: 1,
      doneThreads: 0,
      totalThreads: 1,
    });
  });

  it("parses semantic post tags, context %, unread counts, brief previews, elapsed time, and wake targets", () => {
    expect(
      parsePostTag(
        post(1, {
          from: "alpha",
          mentions: ["coordinator"],
          text: "@coordinator [done] Shipped panel chrome.",
        }),
      ),
    ).toEqual({ tag: "done", body: "Shipped panel chrome." });
    expect(parsePostTag(post(2, { from: "alpha", text: "[BLOCKED] Needs API key" }))).toEqual({
      tag: "blocked",
      body: "Needs API key",
    });
    expect(parsePostTag(post(3, { from: "alpha", text: "Plain update" }))).toEqual({
      tag: null,
      body: "Plain update",
    });

    expect(
      memberContextPercent(
        member("alpha", {
          metrics: {
            turns: 2,
            inputTokens: 100,
            outputTokens: 50,
            cachedInputTokens: 0,
            reasoningTokens: 0,
            totalTokens: 150,
            lastContextTokens: 80_000,
            maxContextTokens: 200_000,
          },
        }),
      ),
    ).toBe(40);
    expect(memberContextPercent(member("alpha"))).toBeNull();

    expect(memberUnreadCount(member("alpha", { lastReadSeq: 3 }), 7)).toBe(4);
    expect(memberUnreadCount(member("old", { state: "killed", lastReadSeq: 1 }), 7)).toBe(0);

    expect(memberBriefPreview("\n## Goal: Build crisp overview\nMore details")).toBe(
      "Build crisp overview",
    );
    expect(memberBriefPreview(null)).toBe("");

    expect(formatElapsedShort("2026-01-01T00:00:00.000Z", "2026-01-01T00:00:42.000Z")).toBe("42s");
    expect(formatElapsedShort("2026-01-01T00:00:00.000Z", "2026-01-01T00:06:14.000Z")).toBe(
      "6m 14s",
    );
    expect(formatElapsedShort("2026-01-01T00:00:00.000Z", "2026-01-01T01:12:00.000Z")).toBe(
      "1h 12m",
    );
    expect(formatElapsedShort("not-a-date", "2026-01-01T00:00:00.000Z")).toBe("");

    const swarmForTs = {
      ...snapshot(team, [post(1, { createdAt: "2026-01-01T00:05:00.000Z" })]),
      createdAt: "2026-01-01T00:00:00.000Z",
      doneAt: null,
    } as unknown as AgySwarmSnapshot;
    expect(latestSwarmTimestamp(swarmForTs)).toBe("2026-01-01T00:05:00.000Z");

    const rosterWithRetired = [...team, member("old", { state: "killed" })];
    expect(
      draftWakeTargets("ping @fix and email foo@docs.com", rosterWithRetired).map((m) => m.name),
    ).toEqual(["fix-1", "fix-2"]);
    expect(draftWakeTargets("@all heads up", rosterWithRetired).map((m) => m.name)).toEqual([
      "coordinator",
      "fix-1",
      "fix-2",
      "docs",
    ]);

    expect(
      runningMembers([
        member("coordinator", { state: "working", activity: null }),
        member("beta", { state: "working" }),
        member("alpha", { state: "needs-input" }),
      ]).map((m) => m.name),
    ).toEqual(["alpha", "beta"]);
    expect(
      runningMembers([
        member("coordinator", { state: "working", activity: "Synthesizing results" }),
        member("beta", { state: "waiting" }),
      ]).map((m) => m.name),
    ).toEqual(["coordinator"]);
  });

  it("precomputes bee maps, post indices, and metric equality consistently", () => {
    const workers = [
      member("coordinator"),
      ...Array.from({ length: 10 }, (_, index) => member(`worker-${index}`)),
    ];
    const beeMap = buildMemberBeeMap(workers);
    for (const entry of workers) {
      expect(beeFromMap(beeMap, entry.name)).toBe(memberBee(workers, entry.name));
    }
    expect(beeFromMap(beeMap, "coordinator")).toBe(QUEEN_BEE);
    expect(beeFromMap(beeMap, "ghost")).toBe(memberBee(workers, "ghost"));

    const posts = [
      post(1, {
        from: "worker-0",
        text: "@coordinator [done] finished",
        mentions: ["coordinator"],
      }),
      post(2, { from: "worker-1", text: "still running" }),
    ];
    const postBySeq = buildPostBySeqMap(posts);
    const doneWorker = member("worker-0", { state: "waiting", lastPostSeq: 1 });
    expect(memberSnippet(doneWorker, posts, postBySeq)).toBe(memberSnippet(doneWorker, posts));
    expect(
      memberCue(doneWorker, posts, { seq: 0, names: new Set(["worker-0"]) }, postBySeq),
    ).toEqual(memberCue(doneWorker, posts, { seq: 0, names: new Set(["worker-0"]) }));
    expect(memberTaskStatus(doneWorker, posts, postBySeq)).toBe("done");

    const baseMetrics = {
      turns: 2,
      inputTokens: 1_000,
      outputTokens: 200,
      cachedInputTokens: 400,
      reasoningTokens: 50,
      totalTokens: 1_200,
      lastContextTokens: 12_000,
      maxContextTokens: 200_000,
    };
    expect(areSwarmMetricsEqual(baseMetrics, { ...baseMetrics })).toBe(true);
    expect(areSwarmMetricsEqual(baseMetrics, { ...baseMetrics, outputTokens: 201 })).toBe(false);
    expect(areSwarmMetricsEqual(undefined, undefined)).toBe(true);
    expect(areSwarmMetricsEqual(baseMetrics, undefined)).toBe(false);
    expect(memberCacheHitPercent(baseMetrics)).toBe(40);
    expect(memberCacheHitPercent({ ...baseMetrics, cachedInputTokens: 0 })).toBeNull();
    expect(isDirtyWorktreeKillError("wt-worker's branch has 2 unmerged commit(s) ahead")).toBe(
      true,
    );

    // Delta WS hydration preserves prior posts when `postsOmitted: true` at the same head.
    const fullSnap = snapshot(workers, posts);
    const deltaSnap = { ...fullSnap, posts: [], postsOmitted: true } as AgySwarmSnapshot;
    const hydrated = mergeDeltaSwarmSnapshot(fullSnap, deltaSnap);
    expect(hydrated?.posts).toHaveLength(2);
    expect(hydrated?.postsOmitted).toBeUndefined();
  });
});
