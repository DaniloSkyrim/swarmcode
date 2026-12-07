import { assert, it } from "@effect/vitest";
import {
  type AgySwarmMember,
  type AgySwarmPost,
  type AgySwarmSnapshot,
  ThreadId,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Stream from "effect/Stream";

import type { RpcSession } from "../rpc/session.ts";
import {
  hydrateSessionSwarmSnapshotStream,
  mergeDeltaSwarmSnapshotWithStatus,
} from "./agySwarm.ts";

const NOW = "2026-12-07T12:00:00.000Z";

function makeMember(
  name: string,
  brief: string | null,
  overrides: Partial<AgySwarmMember> = {},
): AgySwarmMember {
  return {
    name,
    threadId: ThreadId.make(`thread-${name}`),
    role: name === "coordinator" ? "coordinator" : "worker",
    addedBy: name === "coordinator" ? "user" : "coordinator",
    instanceId: "claudeAgent",
    model: "claude-sonnet-4-6",
    workspace: "inherit",
    channels: ["main"],
    brief,
    createdAt: NOW,
    killedAt: null,
    lastReadSeq: 0,
    lastPostSeq: null,
    state: "waiting",
    activity: null,
    ...overrides,
  };
}

function makePost(seq: number, from: string, text: string): AgySwarmPost {
  return {
    seq,
    from,
    text,
    mentions: [],
    channel: "main",
    kind: "post",
    createdAt: NOW,
  };
}

function makeSnapshot(overrides: Partial<AgySwarmSnapshot> = {}): AgySwarmSnapshot {
  return {
    id: "swarm-1",
    kind: "swarm",
    title: "Swarm v2",
    coordinatorThreadId: ThreadId.make("thread-coordinator"),
    createdAt: NOW,
    doneAt: null,
    plan: null,
    channels: [{ name: "main", topic: "", createdBy: "coordinator", archived: false }],
    members: [
      makeMember("coordinator", null),
      makeMember("alpha", "Alpha brief"),
      makeMember("beta", "Beta brief"),
    ],
    posts: [makePost(1, "coordinator", "Start"), makePost(2, "alpha", "Working")],
    head: 2,
    ...overrides,
  };
}

it("appends postsDelta losslessly across consecutive incremental frames", () => {
  const initial = makeSnapshot();

  const delta1 = makeSnapshot({
    posts: [],
    postsOmitted: true,
    postsDelta: [makePost(3, "alpha", "Done part 1")],
    postsBaseHead: 2,
    head: 3,
  });
  const step1 = mergeDeltaSwarmSnapshotWithStatus(initial, delta1);
  assert.isFalse(step1.needsResync);
  assert.deepStrictEqual(
    step1.snapshot?.posts.map((p) => p.seq),
    [1, 2, 3],
  );
  assert.isUndefined(step1.snapshot?.postsOmitted);
  assert.isUndefined(step1.snapshot?.postsDelta);

  const delta2 = makeSnapshot({
    posts: [],
    postsOmitted: true,
    postsDelta: [makePost(4, "beta", "Verified"), makePost(5, "coordinator", "Nice")],
    postsBaseHead: 3,
    head: 5,
  });
  const step2 = mergeDeltaSwarmSnapshotWithStatus(step1.snapshot, delta2);
  assert.isFalse(step2.needsResync);
  assert.deepStrictEqual(
    step2.snapshot?.posts.map((p) => p.seq),
    [1, 2, 3, 4, 5],
  );
});

it("retains previous.posts (never wipes to []) and signals needsResync on postsBaseHead mismatch", () => {
  const initial = makeSnapshot();
  const mismatched = makeSnapshot({
    posts: [],
    postsOmitted: true,
    postsDelta: [makePost(7, "beta", "Skipped seqs 3..6")],
    postsBaseHead: 6,
    head: 7,
  });

  const merged = mergeDeltaSwarmSnapshotWithStatus(initial, mismatched);
  assert.isTrue(merged.needsResync);
  assert.strictEqual(merged.snapshot?.head, 2);
  assert.deepStrictEqual(
    merged.snapshot?.posts.map((p) => p.seq),
    [1, 2],
  );
});

it.effect(
  "triggers agy.swarm.snapshot full resync on base-head mismatch without wiping posts",
  () =>
    Effect.gen(function* () {
      const fakeSession = {} as RpcSession;
      const initial = makeSnapshot();
      const mismatched = makeSnapshot({
        posts: [],
        postsOmitted: true,
        postsDelta: [makePost(5, "beta", "Gap frame")],
        postsBaseHead: 4,
        head: 5,
      });
      const fullResynced = makeSnapshot({
        posts: [
          makePost(1, "coordinator", "Start"),
          makePost(2, "alpha", "Working"),
          makePost(3, "alpha", "Mid"),
          makePost(4, "beta", "Review"),
          makePost(5, "beta", "Gap frame"),
        ],
        head: 5,
      });

      let fetchCount = 0;
      const hydrated = hydrateSessionSwarmSnapshotStream(
        Stream.fromIterable([[fakeSession, initial] as const, [fakeSession, mismatched] as const]),
        () =>
          Effect.sync(() => {
            fetchCount += 1;
            return fullResynced;
          }),
      );

      const emitted = yield* Stream.runCollect(hydrated);
      const list = [...emitted];
      assert.strictEqual(fetchCount, 1);
      assert.lengthOf(list, 2);
      assert.deepStrictEqual(
        list[0]?.posts.map((p) => p.seq),
        [1, 2],
      );
      assert.deepStrictEqual(
        list[1]?.posts.map((p) => p.seq),
        [1, 2, 3, 4, 5],
      );
    }),
);

it("rehydrates briefOmitted strictly by member.name even when members are added, removed, or reordered", () => {
  const initial = makeSnapshot({
    members: [
      makeMember("coordinator", null),
      makeMember("alpha", "Alpha owns backend"),
      makeMember("beta", "Beta owns frontend"),
      makeMember("gamma", "Gamma owns docs"),
    ],
  });

  // Remove alpha, reorder gamma before beta, add delta with a fresh brief
  const next = makeSnapshot({
    posts: [],
    postsOmitted: true,
    postsBaseHead: 2,
    head: 2,
    members: [
      makeMember("coordinator", null),
      makeMember("gamma", null, { briefOmitted: true }),
      makeMember("delta", "Delta owns mobile"),
      makeMember("beta", null, { briefOmitted: true }),
    ],
  });

  const merged = mergeDeltaSwarmSnapshotWithStatus(initial, next);
  assert.isFalse(merged.needsResync);
  const byName = new Map(merged.snapshot?.members.map((m) => [m.name, m.brief]));
  assert.strictEqual(byName.get("gamma"), "Gamma owns docs");
  assert.strictEqual(byName.get("beta"), "Beta owns frontend");
  assert.strictEqual(byName.get("delta"), "Delta owns mobile");
  assert.isFalse(byName.has("alpha"));
  for (const member of merged.snapshot?.members ?? []) {
    assert.isUndefined(member.briefOmitted);
  }
});

it.effect(
  "retries resync on subsequent delta after transient fetchFullSnapshot failure with zero post holes",
  () =>
    Effect.gen(function* () {
      const fakeSession = {} as RpcSession;
      const initial = makeSnapshot();
      const gapFrame = makeSnapshot({
        posts: [],
        postsOmitted: true,
        postsDelta: [makePost(5, "beta", "Skipped seqs 3..4")],
        postsBaseHead: 4,
        head: 5,
      });
      const nextDelta = makeSnapshot({
        posts: [],
        postsOmitted: true,
        postsDelta: [makePost(6, "alpha", "After gap")],
        postsBaseHead: 5,
        head: 6,
      });
      const fullResynced = makeSnapshot({
        posts: [
          makePost(1, "coordinator", "Start"),
          makePost(2, "alpha", "Working"),
          makePost(3, "alpha", "Mid 1"),
          makePost(4, "beta", "Mid 2"),
          makePost(5, "beta", "Skipped seqs 3..4"),
          makePost(6, "alpha", "After gap"),
        ],
        head: 6,
      });

      let fetchCount = 0;
      const hydrated = hydrateSessionSwarmSnapshotStream(
        Stream.fromIterable([
          [fakeSession, initial] as const,
          [fakeSession, gapFrame] as const,
          [fakeSession, nextDelta] as const,
        ]),
        () =>
          Effect.suspend(() => {
            fetchCount += 1;
            if (fetchCount === 1) {
              return Effect.fail("transient network blip");
            }
            return Effect.succeed(fullResynced);
          }),
      );

      const emitted = [...(yield* Stream.runCollect(hydrated))];
      assert.strictEqual(fetchCount, 2);
      assert.lengthOf(emitted, 3);
      // Frame 2 failed resync transiently -> keeps true head 2 and posts [1, 2].
      assert.strictEqual(emitted[1]?.head, 2);
      assert.deepStrictEqual(
        emitted[1]?.posts.map((p) => p.seq),
        [1, 2],
      );
      // Frame 3 does NOT falsely match head 5 -> retries resync and recovers [1..6].
      assert.strictEqual(emitted[2]?.head, 6);
      assert.deepStrictEqual(
        emitted[2]?.posts.map((p) => p.seq),
        [1, 2, 3, 4, 5, 6],
      );
    }),
);

it.effect(
  "keeps missingBrief flagged after transient resync failure and recovers full brief on retry",
  () =>
    Effect.gen(function* () {
      const fakeSession = {} as RpcSession;
      const initial = makeSnapshot({
        members: [makeMember("coordinator", null), makeMember("alpha", "Alpha brief")],
      });
      const omittedGammaFrame1 = makeSnapshot({
        posts: [],
        postsOmitted: true,
        postsBaseHead: 2,
        head: 2,
        members: [
          makeMember("coordinator", null),
          makeMember("alpha", null, { briefOmitted: true }),
          makeMember("gamma", null, { briefOmitted: true }),
        ],
      });
      const omittedGammaFrame2 = makeSnapshot({
        posts: [],
        postsOmitted: true,
        postsBaseHead: 2,
        head: 2,
        members: [
          makeMember("coordinator", null),
          makeMember("alpha", null, { briefOmitted: true }),
          makeMember("gamma", null, { briefOmitted: true }),
        ],
      });
      const fullResynced = makeSnapshot({
        members: [
          makeMember("coordinator", null),
          makeMember("alpha", "Alpha brief"),
          makeMember("gamma", "Gamma recovered brief"),
        ],
      });

      let fetchCount = 0;
      const hydrated = hydrateSessionSwarmSnapshotStream(
        Stream.fromIterable([
          [fakeSession, initial] as const,
          [fakeSession, omittedGammaFrame1] as const,
          [fakeSession, omittedGammaFrame2] as const,
        ]),
        () =>
          Effect.suspend(() => {
            fetchCount += 1;
            if (fetchCount === 1) {
              return Effect.fail("transient snapshot error");
            }
            return Effect.succeed(fullResynced);
          }),
      );

      const emitted = [...(yield* Stream.runCollect(hydrated))];
      assert.strictEqual(fetchCount, 2);
      assert.lengthOf(emitted, 3);
      const gammaAfterFailure = emitted[1]?.members.find((m) => m.name === "gamma");
      assert.strictEqual(gammaAfterFailure?.brief, null);
      assert.strictEqual(gammaAfterFailure?.briefOmitted, true);

      const gammaRecovered = emitted[2]?.members.find((m) => m.name === "gamma");
      assert.strictEqual(gammaRecovered?.brief, "Gamma recovered brief");
      assert.isUndefined(gammaRecovered?.briefOmitted);
    }),
);
