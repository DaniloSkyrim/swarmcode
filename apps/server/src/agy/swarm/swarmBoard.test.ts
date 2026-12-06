import { assert, it } from "@effect/vitest";

import * as Board from "./swarmBoard.ts";

const at = (minute: number) => `2026-11-24T10:${String(minute).padStart(2, "0")}:00.000Z`;

function swarmWith(names: ReadonlyArray<string>) {
  const swarm = Board.newSwarm({
    id: "s1",
    kind: "swarm",
    projectId: "p1",
    coordinatorThreadId: "t-coordinator",
    instanceId: "claude",
    model: "claude/sonnet",
    now: at(0),
  });
  for (const name of names) {
    swarm.members.push({
      ...swarm.members[0]!,
      name,
      threadId: `t-${name}`,
      role: "worker",
      addedBy: Board.COORDINATOR,
      channels: [Board.MAIN_CHANNEL],
      brief: `do ${name}`,
    });
  }
  return swarm;
}

const post = (swarm: Board.StoredSwarm, from: string, text: string, minute = 1) => {
  const result = Board.appendPost(swarm, { from, text, now: at(minute) });
  if ("refused" in result) throw new Error(result.refused);
  return result;
};

it("a mention wakes the named member, a numbered group, and @all, never the author", () => {
  const swarm = swarmWith(["parser", "fix-1", "fix-2", "fixer"]);
  const names = (text: string) =>
    Board.wakeTargets(swarm, post(swarm, "parser", text)).map((member) => member.name);

  assert.deepStrictEqual(names("@coordinator done"), ["coordinator"]);
  assert.deepStrictEqual(names("@fix please"), ["fix-1", "fix-2"]);
  assert.deepStrictEqual(names("@all heads up"), ["coordinator", "fix-1", "fix-2", "fixer"]);
  assert.deepStrictEqual(names("no one in particular"), []);
  assert.deepStrictEqual(names("mail me at a@parser.dev"), []);
});

it("channels scope wakes and reads, and @#main is refused", () => {
  const swarm = swarmWith(["ui", "api"]);
  swarm.channels.push({ name: "web", topic: "", createdBy: "coordinator", archived: false });
  Board.memberByName(swarm, "ui")!.channels.push("web");

  const inWeb = Board.appendPost(swarm, { from: "ui", text: "@#web styles landed", now: at(1) });
  assert.isFalse("refused" in inWeb);
  if ("refused" in inWeb) return;
  assert.strictEqual(inWeb.channel, "web");
  assert.deepStrictEqual(
    Board.wakeTargets(swarm, inWeb).map((member) => member.name),
    ["coordinator"],
  );
  const api = Board.memberByName(swarm, "api")!;
  assert.deepStrictEqual(Board.readPosts(swarm, api, { since: 0, limit: 10 }), []);

  const refused = Board.appendPost(swarm, { from: "ui", text: "@#main everyone", now: at(2) });
  assert.isTrue("refused" in refused);
});

it("the coordinator's unaddressed [done] ends the swarm, a mentioned one does not", () => {
  const swarm = swarmWith(["parser"]);
  const midBrief = Board.appendPost(swarm, {
    from: "parser",
    text: "initial task",
    kind: "brief",
    now: at(0),
  });
  assert.isFalse("refused" in midBrief);
  assert.isNull(swarm.doneAt);
  post(swarm, Board.COORDINATOR, "[done] @parser thanks");
  assert.isNull(swarm.doneAt);
  post(swarm, Board.COORDINATOR, "[done] parser shipped");
  assert.strictEqual(swarm.doneAt, at(1));

  // Non-brief posts after [done] leave the finished board closed.
  const killNotice = Board.appendPost(swarm, {
    from: Board.COORDINATOR,
    text: "killed parser",
    kind: "system",
    now: at(2),
  });
  assert.isFalse("refused" in killNotice);
  assert.strictEqual(swarm.doneAt, at(1));

  const reopen = Board.appendPost(swarm, {
    from: "parser",
    text: "next task",
    kind: "brief",
    now: at(3),
  });
  assert.isFalse("refused" in reopen);
  assert.isNull(swarm.doneAt);

  post(swarm, Board.COORDINATOR, "[done] next task shipped", 4);
  assert.strictEqual(swarm.doneAt, at(4));
});

it("names are validated, reserved, and never reused after a kill", () => {
  const swarm = swarmWith(["parser"]);
  assert.isNotNull(Board.validateNewName(swarm, "Parser"));
  assert.isNotNull(Board.validateNewName(swarm, "all"));
  assert.isNotNull(Board.validateNewName(swarm, "parser"));
  Board.memberByName(swarm, "parser")!.killedAt = at(2);
  assert.match(Board.validateNewName(swarm, "parser") ?? "", /killed/u);
  assert.isNull(Board.validateNewName(swarm, "lexer"));
});

it("the stall monitor nudges an unanswered member once, then escalates to the coordinator", () => {
  const swarm = swarmWith(["parser"]);
  post(swarm, Board.COORDINATOR, "@parser take the parser", 0);
  Board.memberByName(swarm, Board.COORDINATOR)!.lastReadSeq = Board.head(swarm);
  const idle = swarm.members.map((member) => ({
    name: member.name,
    state: "waiting" as const,
    lastPostSeq: Board.lastPostSeq(swarm, member.name),
  }));
  const options = { nowMs: Date.parse(at(5)), quietMs: 3 * 60_000, repeatMs: 10 * 60_000 };

  const first = Board.detectStall(swarm, idle, options);
  assert.strictEqual(first?.to, "parser");
  swarm.stall = { key: first!.key, count: 1, lastAt: at(5), headAtAlert: Board.head(swarm) };

  const second = Board.detectStall(swarm, idle, options);
  assert.strictEqual(second?.to, Board.COORDINATOR);
  assert.match(second?.text ?? "", /even after a reminder/u);

  const working = idle.map((state) => ({ ...state, state: "working" as const }));
  assert.isNull(Board.detectStall(swarm, working, options));
});

it("the stall monitor stays quiet until the board has been quiet long enough", () => {
  const swarm = swarmWith(["parser"]);
  post(swarm, "parser", "thinking out loud", 4);
  const idle = swarm.members.map((member) => ({
    name: member.name,
    state: "waiting" as const,
    lastPostSeq: null,
  }));
  assert.isNull(
    Board.detectStall(swarm, idle, { nowMs: Date.parse(at(5)), quietMs: 3 * 60_000, repeatMs: 0 }),
  );
  const late = Board.detectStall(swarm, idle, {
    nowMs: Date.parse(at(9)),
    quietMs: 3 * 60_000,
    repeatMs: 0,
  });
  assert.match(late?.text ?? "", /#1 \(parser\) addressed nobody/u);
});

it("the stall monitor wakes the coordinator when workers only answered each other", () => {
  const swarm = swarmWith(["alpha", "beta"]);
  post(swarm, Board.COORDINATOR, "@alpha count, @beta check it", 0);
  post(swarm, "alpha", "@beta 377 lines", 1);
  post(swarm, "beta", "@alpha above 300: yes", 2);
  const idle = swarm.members.map((member) => ({
    name: member.name,
    state: "waiting" as const,
    lastPostSeq: Board.lastPostSeq(swarm, member.name),
  }));
  const alert = Board.detectStall(swarm, idle, {
    nowMs: Date.parse(at(9)),
    quietMs: 3 * 60_000,
    repeatMs: 10 * 60_000,
  });
  assert.strictEqual(alert?.to, Board.COORDINATOR);
  assert.match(alert?.text ?? "", /not read #2 \(alpha\), #3 \(beta\)/u);
});

it("graph edges count mentions per pair", () => {
  const swarm = swarmWith(["parser", "lexer"]);
  post(swarm, Board.COORDINATOR, "@parser go");
  post(swarm, Board.COORDINATOR, "@parser again");
  post(swarm, "parser", "@all done");
  const edges = Board.graphEdges(swarm);
  assert.deepStrictEqual(
    edges.find((edge) => edge.from === "coordinator" && edge.to === "parser")?.count,
    2,
  );
  assert.strictEqual(edges.filter((edge) => edge.from === "parser").length, 2);
});

it("a member is rung once for the posts that named it, not again until the board moves", () => {
  const swarm = swarmWith(["parser"]);
  const coordinator = Board.memberByName(swarm, Board.COORDINATOR)!;
  for (const text of ["@coordinator one", "@coordinator two", "for nobody"]) {
    const created = post(swarm, "parser", text);
    for (const target of Board.wakeTargets(swarm, created)) target.lastWakeSeq = created.seq;
  }
  const unread = Board.unreadWakePosts(swarm, coordinator, 0);
  assert.deepEqual(
    unread.map((item) => item.text),
    ["@coordinator one", "@coordinator two"],
  );
  assert.deepEqual(Board.unreadWakePosts(swarm, coordinator, coordinator.lastWakeSeq), []);
  coordinator.lastReadSeq = Board.head(swarm);
  assert.deepEqual(Board.unreadWakePosts(swarm, coordinator, 0), []);
});

it("posting mid-turn does not skip unread peer posts", () => {
  const swarm = swarmWith(["alpha", "beta"]);
  const alpha = Board.memberByName(swarm, "alpha")!;
  const p1 = post(swarm, "beta", "@alpha check this first", 1);
  alpha.lastWakeSeq = p1.seq;

  // Alpha posts before reading #1: lastReadSeq stays 0 so #1 is never lost.
  const p2 = post(swarm, "alpha", "@coordinator mid-turn update", 2);
  assert.strictEqual(alpha.lastReadSeq, 0);
  assert.deepStrictEqual(
    Board.unreadWakePosts(swarm, alpha, 0).map((item) => item.seq),
    [p1.seq],
  );
  assert.deepStrictEqual(
    Board.unreadVisiblePosts(swarm, alpha).map((item) => item.seq),
    [p1.seq],
  );

  // Once caught up, posting contiguously advances lastReadSeq so own post is not unread.
  alpha.lastReadSeq = p2.seq;
  const p3 = post(swarm, "alpha", "@coordinator follow-up", 3);
  assert.strictEqual(alpha.lastReadSeq, p3.seq);
});

it("coordinator defaults to main after creating private channels, and private channels stay private", () => {
  const swarm = swarmWith(["ui", "api"]);
  swarm.channels.push({ name: "web", topic: "", createdBy: "coordinator", archived: false });
  Board.memberByName(swarm, Board.COORDINATOR)!.channels.push("web");
  Board.memberByName(swarm, "ui")!.channels.push("web");

  // Coordinator omitting channel still posts to #main, not #web.
  const coordPost = post(swarm, Board.COORDINATOR, "status update", 1);
  assert.strictEqual(coordPost.channel, Board.MAIN_CHANNEL);

  // Worker in #web mentioning @api (not in #web) neither wakes api nor leaks on explicit read.
  const secret = Board.appendPost(swarm, {
    from: "ui",
    text: "@api check private detail",
    channel: "web",
    now: at(2),
  });
  assert.isFalse("refused" in secret);
  if ("refused" in secret) return;
  assert.deepStrictEqual(Board.wakeTargets(swarm, secret), []);
  assert.deepStrictEqual(Board.hiddenMentionedMembers(swarm, secret), ["api"]);

  const api = Board.memberByName(swarm, "api")!;
  assert.deepStrictEqual(Board.readPosts(swarm, api, { since: 0, limit: 10, channel: "web" }), []);
  assert.lengthOf(
    Board.readPosts(swarm, Board.memberByName(swarm, Board.COORDINATOR)!, {
      since: 0,
      limit: 10,
      channel: "web",
    }),
    1,
  );
});

it("allows digit-prefixed names, blocks coordinator-* prefix, and attributes briefs cleanly", () => {
  const swarm = swarmWith(["2fa", "api"]);
  assert.isNull(Board.validateNewName(swarm, "3d-renderer"));
  assert.isNotNull(Board.validateNewName(swarm, "coordinator-2"));

  // A brief from coordinator targeting 2fa mentions only 2fa (even if text references @api).
  const brief = Board.appendPost(swarm, {
    from: Board.COORDINATOR,
    text: "@2fa implement OTP and coordinate with @api later",
    kind: "brief",
    briefTarget: "2fa",
    now: at(0),
  });
  assert.isFalse("refused" in brief);
  if ("refused" in brief) return;
  assert.deepStrictEqual(brief.mentions, ["2fa"]);
  assert.deepStrictEqual(Board.graphEdges(swarm), [
    { from: Board.COORDINATOR, to: "2fa", count: 1 },
  ]);

  // If 2fa stalls on its first turn, detectStall catches it and does NOT blame api.
  const idle = swarm.members.map((member) => ({
    name: member.name,
    state: "waiting" as const,
    lastPostSeq: Board.lastPostSeq(swarm, member.name),
  }));
  const alert = Board.detectStall(swarm, idle, {
    nowMs: Date.parse(at(5)),
    quietMs: 3 * 60_000,
    repeatMs: 10 * 60_000,
  });
  assert.strictEqual(alert?.to, "2fa");
});

it("detects shared-workspace ownership overlaps and ignores worktree or killed members", () => {
  const members = [
    {
      name: "api",
      workspace: "inherit" as const,
      killedAt: null,
      owns: ["apps/server/src/agy/**"],
    },
    {
      name: "wt-worker",
      workspace: "worktree" as const,
      killedAt: null,
      owns: ["apps/server/src/agy/swarm.ts"],
    },
    {
      name: "retired",
      workspace: "inherit" as const,
      killedAt: at(1),
      owns: ["apps/server/src/agy/swarm.ts"],
    },
  ];
  const overlaps = Board.findOwnershipOverlaps(members, {
    name: "ui",
    workspace: "inherit",
    owns: ["./apps\\server\\src\\agy\\swarm\\AgySwarm.ts", "apps/web/src"],
  });
  assert.deepStrictEqual(overlaps, [
    {
      member: "api",
      ownPath: "./apps\\server\\src\\agy\\swarm\\AgySwarm.ts",
      otherPath: "apps/server/src/agy/**",
    },
  ]);

  assert.deepStrictEqual(
    Board.findOwnershipOverlaps(members, {
      name: "isolated",
      workspace: "worktree",
      owns: ["apps/server/src/agy/swarm.ts"],
    }),
    [],
  );
});

it("grants swarm management rights only to coordinator and delegated managers", () => {
  const swarm = swarmWith(["orchestrator", "worker"]);
  const coordinator = Board.memberByName(swarm, Board.COORDINATOR)!;
  const orchestrator = Board.memberByName(swarm, "orchestrator")!;
  const worker = Board.memberByName(swarm, "worker")!;

  assert.isTrue(Board.canManageSwarm(coordinator));
  assert.isFalse(Board.canManageSwarm(orchestrator));
  assert.isFalse(Board.canManageSwarm(worker));

  orchestrator.canManage = true;
  assert.isTrue(Board.canManageSwarm(orchestrator));
});

it("a capped page keeps the oldest posts that fit, and at least one", () => {
  const swarm = swarmWith(["a"]);
  for (let minute = 1; minute <= 3; minute++) {
    Board.appendPost(swarm, { from: "a", text: "x".repeat(100), now: at(minute) });
  }
  const oneLength = Board.formatPost(swarm.posts[0]!).length + 1;

  const page = Board.takePostsWithinChars(swarm.posts, oneLength * 2);
  assert.deepStrictEqual(
    page.map((post) => post.seq),
    [1, 2],
  );

  const tooSmall = Board.takePostsWithinChars(swarm.posts, 10);
  assert.deepStrictEqual(
    tooSmall.map((post) => post.seq),
    [1],
  );
});

it("a capped page of no posts is empty", () => {
  assert.deepStrictEqual(Board.takePostsWithinChars([], 100), []);
});

it("filters routine noise (other briefs and zero-mention system notices) from default reads and wakes", () => {
  const swarm = swarmWith(["api", "ui"]);
  const coordinator = Board.memberByName(swarm, Board.COORDINATOR)!;
  const api = Board.memberByName(swarm, "api")!;
  const ui = Board.memberByName(swarm, "ui")!;

  const apiBrief = Board.appendPost(swarm, {
    from: "coordinator",
    text: "@api build endpoints",
    kind: "brief",
    briefTarget: "api",
    now: at(1),
  });
  const sysKill = Board.appendPost(swarm, {
    from: "coordinator",
    text: "killed helper",
    kind: "system",
    now: at(2),
  });
  const sysAlert = Board.appendPost(swarm, {
    from: "system",
    text: "@coordinator [error] ui failed: boom",
    kind: "system",
    now: at(3),
  });
  const stall = Board.appendPost(swarm, {
    from: "monitor",
    text: "@coordinator [stall] no movement",
    kind: "stall",
    now: at(4),
  });
  const peerPost = Board.appendPost(swarm, {
    from: "api",
    text: "@ui ready",
    now: at(5),
  });
  if (
    "refused" in apiBrief ||
    "refused" in sysKill ||
    "refused" in sysAlert ||
    "refused" in stall ||
    "refused" in peerPost
  ) {
    assert.fail("unexpected refusal");
  }

  // ui does not get api's brief or zero-mention system notice in unreadVisiblePosts or default readPosts.
  const uiUnread = Board.unreadVisiblePosts(swarm, ui).map((post) => post.seq);
  assert.notInclude(uiUnread, apiBrief.seq);
  assert.notInclude(uiUnread, sysKill.seq);
  assert.include(uiUnread, peerPost.seq);

  // Coordinator still sees its own [error] alert and stall, while skipping routine zero-mention system notice.
  const coordDefault = Board.readPosts(swarm, coordinator, { since: 0, limit: 50 }).map(
    (post) => post.seq,
  );
  assert.notInclude(coordDefault, sysKill.seq);
  assert.include(coordDefault, sysAlert.seq);
  assert.include(coordDefault, stall.seq);

  // Opt-in flags bring back briefs and zero-mention system logs.
  const withAll = Board.readPosts(swarm, coordinator, {
    since: 0,
    limit: 50,
    includeBriefs: true,
    includeSystem: true,
  }).map((post) => post.seq);
  assert.include(withAll, apiBrief.seq);
  assert.include(withAll, sysKill.seq);

  // Targeted seqs bypass noise/since filters while still enforcing channel visibility.
  swarm.channels.push({
    name: "secret",
    topic: "",
    createdBy: "coordinator",
    archived: false,
  });
  api.channels.push("secret");
  const secretPost = Board.appendPost(swarm, {
    from: "api",
    text: "internal secret",
    channel: "secret",
    now: at(6),
  });
  if ("refused" in secretPost) assert.fail("unexpected refusal");

  const targeted = Board.readPosts(swarm, ui, {
    since: 999,
    limit: 50,
    seqs: [apiBrief.seq, sysKill.seq, secretPost.seq],
  }).map((post) => post.seq);
  assert.deepStrictEqual(targeted, [apiBrief.seq, sysKill.seq]);
});

it("sumMetrics accumulates counters without summing live context window snapshots", () => {
  const total = Board.sumMetrics([
    {
      turns: 2,
      inputTokens: 1_000,
      outputTokens: 200,
      cachedInputTokens: 800,
      reasoningTokens: 0,
      totalTokens: 1_200,
      lastContextTokens: 60_000,
      maxContextTokens: 200_000,
    },
    {
      turns: 3,
      inputTokens: 2_000,
      outputTokens: 300,
      cachedInputTokens: 1_500,
      reasoningTokens: 50,
      totalTokens: 2_300,
      lastContextTokens: 80_000,
      maxContextTokens: 200_000,
    },
  ]);
  assert.strictEqual(total.turns, 5);
  assert.strictEqual(total.totalTokens, 3_500);
  assert.isUndefined(total.lastContextTokens);
  assert.isUndefined(total.maxContextTokens);
});

it("detectStall caps idle alerts across stall posts and hides unread mentions in private channels", () => {
  const swarm = swarmWith(["api", "ui"]);
  swarm.channels.push({ name: "secret", topic: "", createdBy: "coordinator", archived: false });
  Board.memberByName(swarm, Board.COORDINATOR)!.channels.push("secret");
  Board.memberByName(swarm, "api")!.channels.push("secret");

  // Mentioning @ui in a private channel @ui cannot read must NOT cause detectStall to blame @ui.
  const secretMention = Board.appendPost(swarm, {
    from: "api",
    text: "@ui check secret detail",
    channel: "secret",
    now: at(1),
  });
  if ("refused" in secretMention) assert.fail("unexpected refusal");

  // Coordinator has already read #1; @ui cannot read #secret, so detectStall must NOT blame @ui.
  Board.memberByName(swarm, Board.COORDINATOR)!.lastReadSeq = secretMention.seq;
  const states = () =>
    swarm.members.map((member) => ({
      name: member.name,
      state: "waiting" as const,
      lastPostSeq: Board.lastPostSeq(swarm, member.name),
    }));

  const first = Board.detectStall(swarm, states(), {
    nowMs: Date.parse(at(6)),
    quietMs: 3 * 60_000,
    repeatMs: 10 * 60_000,
  });
  assert.strictEqual(first?.to, Board.COORDINATOR);
  assert.strictEqual(first?.key, `idle:${secretMention.seq}`);

  // Appending stall alerts must NOT re-key idle stalls or reset the 3-alert cap.
  for (let count = 1; count <= 3; count++) {
    swarm.stall = {
      key: first!.key,
      count,
      lastAt: at(6 + count * 11),
      headAtAlert: Board.head(swarm),
    };
    Board.appendPost(swarm, {
      from: "monitor",
      text: `@coordinator [stall] reminder ${count}`,
      kind: "stall",
      now: at(6 + count * 11),
    });
  }
  const fourth = Board.detectStall(swarm, states(), {
    nowMs: Date.parse(at(60)),
    quietMs: 3 * 60_000,
    repeatMs: 10 * 60_000,
  });
  assert.isNull(fourth);
});

it("isStoredSwarm validates persisted swarm files and rejects malformed JSON shapes", () => {
  assert.isTrue(Board.isStoredSwarm(swarmWith(["worker"])));
  assert.isFalse(Board.isStoredSwarm(null));
  assert.isFalse(Board.isStoredSwarm([]));
  assert.isFalse(Board.isStoredSwarm({ id: "s", members: "not-array", posts: [] }));
  assert.isFalse(
    Board.isStoredSwarm({
      version: 1,
      id: "s",
      title: "t",
      projectId: "p",
      coordinatorThreadId: "t1",
      createdAt: at(0),
      doneAt: null,
      channels: [],
      members: [{ name: "a" }],
      posts: [],
    }),
  );
});

it("ignores mentions and @#main inside inline backticks and fenced code blocks", () => {
  const swarm = swarmWith(["api", "ui"]);
  const inlineOnly = Board.appendPost(swarm, {
    from: "api",
    text: "Never write `@all` or `` `@ui` `` or `@#main` in prose explanations.",
    now: at(1),
  });
  assert.isFalse("refused" in inlineOnly);
  if ("refused" in inlineOnly) return;
  assert.deepStrictEqual(inlineOnly.mentions, []);
  assert.deepStrictEqual(Board.wakeTargets(swarm, inlineOnly), []);

  const fenced = Board.appendPost(swarm, {
    from: "api",
    text: "Example:\n```\n@all\n@coordinator\n@#main\n```\nAlso ~~~\n@ui\n~~~\nPing @ui outside code.",
    now: at(2),
  });
  assert.isFalse("refused" in fenced);
  if ("refused" in fenced) return;
  assert.deepStrictEqual(fenced.mentions, ["ui"]);
  assert.deepStrictEqual(
    Board.wakeTargets(swarm, fenced).map((member) => member.name),
    ["ui"],
  );
});

it("formats posts with compact HH:MM:SS timestamps and optional inline truncation", () => {
  const swarm = swarmWith(["api"]);
  const created = post(swarm, "api", "A".repeat(3_000), 7);
  const full = Board.formatPost(created);
  assert.isTrue(full.startsWith("#1 api (10:07:00): "));
  assert.notInclude(full, "2026-11-24T");
  assert.include(full, "A".repeat(3_000));

  const capped = Board.formatPost(created, { maxChars: 100 });
  assert.isTrue(capped.startsWith(`#1 api (10:07:00): ${"A".repeat(100)}`));
  assert.include(capped, "[truncated 2900 chars; read_board{seqs:[1]} for full text]");

  created.spillPath = "/tmp/shared/post-1.md";
  const spilled = Board.formatPost(created, { maxChars: 100 });
  assert.include(spilled, "full text at /tmp/shared/post-1.md or read_board{seqs:[1]}");
});

it("stripCodeSpans follows CommonMark fences and exact-length inline backtick spans without eating mentions", () => {
  const swarm = swarmWith(["api", "ui"]);

  // Empty fenced code block must not swallow trailing mentions.
  const afterEmptyFence = Board.appendPost(swarm, {
    from: "api",
    text: "```\n```\n@coordinator [done] finished",
    now: at(1),
  });
  assert.isFalse("refused" in afterEmptyFence);
  if ("refused" in afterEmptyFence) return;
  assert.deepStrictEqual(afterEmptyFence.mentions, ["coordinator"]);

  // Closing fence with different indentation and extra fence chars closes properly.
  const afterLongerFence = Board.appendPost(swarm, {
    from: "api",
    text: "  ```ts\n@all\n````   \n@coordinator [done] ok",
    now: at(2),
  });
  assert.isFalse("refused" in afterLongerFence);
  if ("refused" in afterLongerFence) return;
  assert.deepStrictEqual(afterLongerFence.mentions, ["coordinator"]);

  // Unmatched double backtick before a single-backtick span must not pair across prose.
  const afterUnmatchedTicks = Board.appendPost(swarm, {
    from: "api",
    text: "Use `` then @coordinator [done] `bar`",
    now: at(3),
  });
  assert.isFalse("refused" in afterUnmatchedTicks);
  if ("refused" in afterUnmatchedTicks) return;
  assert.deepStrictEqual(afterUnmatchedTicks.mentions, ["coordinator"]);

  // Inline triple-backtick span on line start is not treated as an unclosed fence.
  const inlineTriple = Board.appendPost(swarm, {
    from: "api",
    text: "```@all``` ping @ui",
    now: at(4),
  });
  assert.isFalse("refused" in inlineTriple);
  if ("refused" in inlineTriple) return;
  assert.deepStrictEqual(inlineTriple.mentions, ["ui"]);

  // stripCodeSpans strips [done] inside inline code and fences while preserving real [done].
  assert.notInclude(Board.stripCodeSpans("Wait before posting `[done]`"), "[done]");
  assert.notInclude(Board.stripCodeSpans("~~~\n[done]\n~~~~"), "[done]");
  assert.include(Board.stripCodeSpans("```\n```\n@coordinator [done]"), "[done]");
});

it("unreadWakePosts respects rungSeq and persisted lastDeliveredWakeSeq when lastReadSeq stays behind", () => {
  const swarm = swarmWith(["api", "ui"]);
  const api = Board.memberByName(swarm, "api")!;

  const mainSkip = post(swarm, "ui", "unrelated main chatter", 1);
  const wake1 = post(swarm, "coordinator", "@api first task", 2);
  api.lastWakeSeq = wake1.seq;

  // Before delivery, wake1 is pending.
  assert.deepStrictEqual(
    Board.unreadWakePosts(swarm, api, 0).map((item) => item.seq),
    [wake1.seq],
  );

  // After wake1 is delivered (with lastReadSeq still 0 because mainSkip was skipped):
  api.lastDeliveredWakeSeq = wake1.seq;
  assert.strictEqual(api.lastReadSeq, 0);
  assert.isAbove(mainSkip.seq, 0);

  // After simulated restart (rungSeq = 0), wake1 is NOT replayed.
  assert.deepStrictEqual(Board.unreadWakePosts(swarm, api, 0), []);

  // When wake2 arrives later, ONLY wake2 is returned (never wake1).
  const wake2 = post(swarm, "coordinator", "@api second task", 3);
  api.lastWakeSeq = wake2.seq;
  assert.deepStrictEqual(
    Board.unreadWakePosts(swarm, api, 0).map((item) => item.seq),
    [wake2.seq],
  );
  // Also respects in-memory rungSeq even if lastDeliveredWakeSeq were unset.
  delete api.lastDeliveredWakeSeq;
  assert.deepStrictEqual(
    Board.unreadWakePosts(swarm, api, wake1.seq).map((item) => item.seq),
    [wake2.seq],
  );
});

it("lastPostSeqByMember matches lastPostSeq and skips briefs", () => {
  const swarm = swarmWith(["api", "ui", "silent"]);
  Board.appendPost(swarm, { from: "silent", text: "brief only", kind: "brief", now: at(1) });
  const p1 = post(swarm, "coordinator", "@api start", 2);
  const p2 = post(swarm, "api", "@ui handoff", 3);
  const p3 = post(swarm, "api", "@coordinator done", 4);
  const byMember = Board.lastPostSeqByMember(swarm);

  assert.strictEqual(byMember.get("coordinator"), p1.seq);
  assert.strictEqual(byMember.get("api"), p3.seq);
  assert.isAbove(p3.seq, p2.seq);
  assert.isUndefined(byMember.get("ui"));
  assert.isUndefined(byMember.get("silent"));
  for (const member of swarm.members) {
    assert.strictEqual(byMember.get(member.name) ?? null, Board.lastPostSeq(swarm, member.name));
  }
});

it("postsBeforeSeq slices by binary search with accurate hasMore", () => {
  const swarm = swarmWith(["api"]);
  for (let i = 1; i <= 5; i += 1) {
    post(swarm, "api", `msg ${i}`, i);
  }

  const page1 = Board.postsBeforeSeq(swarm.posts, 6, 2);
  assert.deepStrictEqual(
    page1.posts.map((item) => item.seq),
    [4, 5],
  );
  assert.isTrue(page1.hasMore);

  const page2 = Board.postsBeforeSeq(swarm.posts, 4, 3);
  assert.deepStrictEqual(
    page2.posts.map((item) => item.seq),
    [1, 2, 3],
  );
  assert.isFalse(page2.hasMore);

  const empty = Board.postsBeforeSeq(swarm.posts, 1, 10);
  assert.deepStrictEqual(empty.posts, []);
  assert.isFalse(empty.hasMore);

  const nonPositiveBefore = Board.postsBeforeSeq(swarm.posts, 0, 10);
  assert.deepStrictEqual(nonPositiveBefore.posts, []);
  assert.isFalse(nonPositiveBefore.hasMore);

  const negativeLimitOnEmpty = Board.postsBeforeSeq([], 1, -5);
  assert.deepStrictEqual(negativeLimitOnEmpty.posts, []);
  assert.isFalse(negativeLimitOnEmpty.hasMore);

  const zeroLimit = Board.postsBeforeSeq(swarm.posts, 4, 0);
  assert.deepStrictEqual(zeroLimit.posts, []);
  assert.isTrue(zeroLimit.hasMore);

  const nanLimit = Board.postsBeforeSeq(swarm.posts, 4, Number.NaN);
  assert.deepStrictEqual(nanLimit.posts, []);
  assert.isTrue(nanLimit.hasMore);

  const negInfLimit = Board.postsBeforeSeq(swarm.posts, 4, Number.NEGATIVE_INFINITY);
  assert.deepStrictEqual(negInfLimit.posts, []);
  assert.isTrue(negInfLimit.hasMore);

  const posInfLimit = Board.postsBeforeSeq(swarm.posts, 4, Number.POSITIVE_INFINITY);
  assert.deepStrictEqual(
    posInfLimit.posts.map((item) => item.seq),
    [1, 2, 3],
  );
  assert.isFalse(posInfLimit.hasMore);

  const nanBefore = Board.postsBeforeSeq(swarm.posts, Number.NaN, 10);
  assert.deepStrictEqual(nanBefore.posts, []);
  assert.isFalse(nanBefore.hasMore);

  const infBefore = Board.postsBeforeSeq(swarm.posts, Number.POSITIVE_INFINITY, 2.9);
  assert.deepStrictEqual(
    infBefore.posts.map((item) => item.seq),
    [4, 5],
  );
  assert.isTrue(infBefore.hasMore);

  const fractionalBefore = Board.postsBeforeSeq(swarm.posts, 3.5, 2);
  assert.deepStrictEqual(
    fractionalBefore.posts.map((item) => item.seq),
    [2, 3],
  );
  assert.isTrue(fractionalBefore.hasMore);
});

it("detects prolonged needs-input stall when nobody else is working and supports per-channel read cursors", () => {
  const swarm = swarmWith(["api"]);
  post(swarm, "coordinator", "@api please run migration", 0);
  const member = Board.memberByName(swarm, "api")!;
  member.lastReadSeq = 0;
  member.lastReadSeqByChannel = { backend: 4 };
  assert.strictEqual(Board.effectiveReadSeqForChannel(member, "backend"), 4);
  assert.strictEqual(Board.effectiveReadSeqForChannel(member, "main"), 0);

  // While another member is working, needs-input does not fire a stall alert.
  const suppressed = Board.detectStall(
    swarm,
    [
      { name: "coordinator", state: "working", lastPostSeq: 1 },
      {
        name: "api",
        state: "needs-input",
        lastPostSeq: null,
        needsInputSinceMs: Date.parse(at(0)),
      },
    ],
    { nowMs: Date.parse(at(10)), quietMs: 3 * 60_000, repeatMs: 10 * 60_000 },
  );
  assert.isNull(suppressed);

  // Once everyone else is idle and needs-input exceeds quietMs, alert fires.
  const alert = Board.detectStall(
    swarm,
    [
      { name: "coordinator", state: "waiting", lastPostSeq: 1 },
      {
        name: "api",
        state: "needs-input",
        lastPostSeq: null,
        needsInputSinceMs: Date.parse(at(0)),
      },
    ],
    { nowMs: Date.parse(at(5)), quietMs: 3 * 60_000, repeatMs: 10 * 60_000 },
  );
  assert.isNotNull(alert);
  assert.isTrue(alert!.key.startsWith("needs-input:api:"));
  assert.include(alert!.text, "waiting for user input/approval");
});

it("detectStall honors coordinator.lastReadSeqByChannel so read #main posts do not trigger false stalls", () => {
  const swarm = swarmWith(["api", "ui"]);
  swarm.channels.push({
    name: "private-ui",
    topic: "ui only",
    createdBy: "coordinator",
    archived: false,
  });
  const coordinator = Board.memberByName(swarm, "coordinator")!;
  const ui = Board.memberByName(swarm, "ui")!;
  ui.channels.push("private-ui");

  // Private post #1 keeps coordinator.lastReadSeq frozen at 0 while #2 on #main is already read.
  const mainDone = post(swarm, "api", "@coordinator [done] api finished", 0);
  const mainNote = post(swarm, "api", "status note on main without mention", 1);
  coordinator.lastReadSeq = 0;
  coordinator.lastReadSeqByChannel = { main: mainNote.seq };

  const states: Board.MemberLiveState[] = [
    { name: "coordinator", state: "waiting", lastPostSeq: null },
    { name: "api", state: "waiting", lastPostSeq: mainNote.seq },
    { name: "ui", state: "waiting", lastPostSeq: null },
  ];
  const readMainAlert = Board.detectStall(swarm, states, {
    nowMs: Date.parse(at(10)),
    quietMs: 3 * 60_000,
    repeatMs: 10 * 60_000,
  });
  // Already-read #main posts must NOT be flagged as `unaddressed` or `unread` (falls through to `idle`).
  assert.isNotNull(readMainAlert);
  assert.strictEqual(readMainAlert!.key, `idle:${mainNote.seq}`);
  assert.isAbove(mainDone.seq, 0);

  // An unread post on #main past the channel cursor still triggers a stall alert.
  const unreadMain = post(swarm, "api", "unaddressed follow-up after channel cursor", 2);
  const stall = Board.detectStall(swarm, states, {
    nowMs: Date.parse(at(15)),
    quietMs: 3 * 60_000,
    repeatMs: 10 * 60_000,
  });
  assert.isNotNull(stall);
  assert.strictEqual(stall!.key, `unaddressed:${unreadMain.seq}`);
});

it("detectStall detects stuck preparing and silent hung workers even while members are working", () => {
  const swarm = swarmWith(["api", "ui"]);
  post(swarm, "coordinator", "@api build backend", 0);

  const prepAlert = Board.detectStall(
    swarm,
    [
      { name: "coordinator", state: "waiting", lastPostSeq: 1, role: "coordinator" },
      {
        name: "api",
        state: "working",
        lastPostSeq: null,
        role: "worker",
        preparingSinceMs: Date.parse(at(0)),
      },
      {
        name: "ui",
        state: "working",
        lastPostSeq: null,
        role: "worker",
        lastActivityMs: Date.parse(at(4)),
      },
    ],
    {
      nowMs: Date.parse(at(4)),
      quietMs: 3 * 60_000,
      repeatMs: 10 * 60_000,
      preparingStallMs: 3 * 60_000,
      silentHangMs: 6 * 60_000,
    },
  );
  assert.isNotNull(prepAlert);
  assert.strictEqual(prepAlert!.to, Board.COORDINATOR);
  assert.isTrue(prepAlert!.key.startsWith("preparing-stall:api:"));
  assert.include(prepAlert!.text, "Preparing workspace");

  const hangAlert = Board.detectStall(
    swarm,
    [
      {
        name: "coordinator",
        state: "working",
        lastPostSeq: 1,
        role: "coordinator",
        lastActivityMs: Date.parse(at(0)),
      },
      {
        name: "api",
        state: "working",
        lastPostSeq: null,
        role: "worker",
        lastActivityMs: Date.parse(at(0)),
      },
      {
        name: "ui",
        state: "working",
        lastPostSeq: null,
        role: "worker",
        lastActivityMs: Date.parse(at(5)),
      },
    ],
    {
      nowMs: Date.parse(at(7)),
      quietMs: 3 * 60_000,
      repeatMs: 10 * 60_000,
      preparingStallMs: 3 * 60_000,
      silentHangMs: 6 * 60_000,
    },
  );
  assert.isNotNull(hangAlert);
  assert.strictEqual(hangAlert!.to, Board.COORDINATOR);
  assert.strictEqual(hangAlert!.key, "silent-hang:api:1");
  assert.include(hangAlert!.text, "no turn/tool activity");

  // Repeat suppression respects swarm.stall repeatMs.
  swarm.stall = {
    key: hangAlert!.key,
    lastAt: at(7),
    count: 1,
    headAtAlert: Board.head(swarm),
  };
  const suppressed = Board.detectStall(
    swarm,
    [
      { name: "coordinator", state: "waiting", lastPostSeq: 1, role: "coordinator" },
      {
        name: "api",
        state: "working",
        lastPostSeq: null,
        role: "worker",
        lastActivityMs: Date.parse(at(0)),
      },
    ],
    {
      nowMs: Date.parse(at(10)),
      quietMs: 3 * 60_000,
      repeatMs: 10 * 60_000,
      preparingStallMs: 3 * 60_000,
      silentHangMs: 6 * 60_000,
    },
  );
  assert.isNull(suppressed);
});
