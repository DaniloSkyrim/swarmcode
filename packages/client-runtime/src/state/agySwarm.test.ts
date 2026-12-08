import { assert, it } from "@effect/vitest";
import { vi } from "vite-plus/test";
import {
  AGY_WS_METHODS,
  AuthOrchestrationOperateScope,
  AuthOrchestrationReadScope,
  type AgySwarmMember,
  type AgySwarmPost,
  type AgySwarmSnapshot,
  type AuthSessionState,
  BotId,
  EnvironmentId,
  ThreadId,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Stream from "effect/Stream";
import * as SubscriptionRef from "effect/SubscriptionRef";
import { AsyncResult, Atom, AtomRegistry } from "effect/reactivity";

import {
  AVAILABLE_CONNECTION_STATE,
  PrimaryConnectionTarget,
  type PreparedConnection,
  type SupervisorConnectionState,
} from "../connection/model.ts";
import { EnvironmentRegistry } from "../connection/registry.ts";
import { EnvironmentSupervisor } from "../connection/supervisor.ts";
import type { RpcSession } from "../rpc/session.ts";
import {
  createAgySwarmEnvironmentAtoms,
  hydrateSessionSwarmSnapshotStream,
  mergeDeltaSwarmSnapshotWithStatus,
} from "./agySwarm.ts";

vi.mock("./session.ts", () => ({
  createEnvironmentSessionAtoms: () => ({ sessionStateAtom: testSessions }),
}));

const testSessions = Atom.family((_id: EnvironmentId) =>
  Atom.make<AsyncResult.AsyncResult<AuthSessionState, unknown>>(AsyncResult.initial()),
);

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

it("preserves M5 bot identity, bee personality, origin provenance, and consolidation ids across deltas", () => {
  const originBotId = BotId.make("bot:origin");
  const recruitedBotId = BotId.make("bot:specialist");
  const originThreadId = ThreadId.make("thread:origin-chat");

  const initial = makeSnapshot({
    originBotId,
    originThreadId,
    members: [
      makeMember("coordinator", null, {
        botId: originBotId,
        botName: "Origin Bot",
        botHandle: "origin",
        botBeePersonality: { archetype: "queen" },
      }),
      makeMember("specialist", "Audit auth layers", {
        botId: recruitedBotId,
        botName: "Security Specialist",
        botHandle: "security-specialist",
        botBeePersonality: { archetype: "scout" },
      }),
    ],
  });

  const delta = makeSnapshot({
    originBotId,
    originThreadId,
    pendingConsolidationId: "cons-42",
    latestConsolidationId: "cons-42",
    posts: [],
    postsOmitted: true,
    postsDelta: [makePost(3, "specialist", "Audit complete")],
    postsBaseHead: 2,
    head: 3,
    members: [
      makeMember("coordinator", null, {
        botId: originBotId,
        botName: "Origin Bot",
        botHandle: "origin",
        botBeePersonality: { archetype: "queen" },
      }),
      makeMember("specialist", null, {
        briefOmitted: true,
        botId: recruitedBotId,
        botName: "Security Specialist",
        botHandle: "security-specialist",
        botBeePersonality: { archetype: "scout" },
      }),
    ],
  });

  const merged = mergeDeltaSwarmSnapshotWithStatus(initial, delta);
  assert.isFalse(merged.needsResync);
  assert.strictEqual(merged.snapshot?.originBotId, originBotId);
  assert.strictEqual(merged.snapshot?.originThreadId, originThreadId);
  assert.strictEqual(merged.snapshot?.pendingConsolidationId, "cons-42");
  assert.strictEqual(merged.snapshot?.latestConsolidationId, "cons-42");
  const specialist = merged.snapshot?.members.find((m) => m.name === "specialist");
  assert.strictEqual(specialist?.brief, "Audit auth layers");
  assert.strictEqual(specialist?.botId, recruitedBotId);
  assert.strictEqual(specialist?.botName, "Security Specialist");
  assert.strictEqual(specialist?.botHandle, "security-specialist");
  assert.deepStrictEqual(specialist?.botBeePersonality, { archetype: "scout" });
});

it.effect("exposes M5 distillLearnings and applyLearnings RPC commands", () =>
  Effect.gen(function* () {
    const envId = EnvironmentId.make("env:swarm-m5");
    const threadId = ThreadId.make("thread:swarm-m5-coord");
    const target = new PrimaryConnectionTarget({
      environmentId: envId,
      label: "Swarm M5 Test",
      httpBaseUrl: "https://swarm.example.test",
      wsBaseUrl: "wss://swarm.example.test",
    });
    let distillCalls = 0;
    let applyCalls = 0;
    const baseProposal = {
      id: "cons-1",
      swarmId: "swarm-1",
      swarmTitle: "Swarm v2",
      status: "pending" as const,
      generatedAt: NOW,
      targets: [],
    };
    const rpcSession = {
      client: {
        [AGY_WS_METHODS.swarmDistillLearnings]: () =>
          Effect.sync(() => {
            distillCalls += 1;
            return {
              proposal: baseProposal,
              needsYouItemId: null,
              reused: false,
            };
          }),
        [AGY_WS_METHODS.swarmApplyLearnings]: () =>
          Effect.sync(() => {
            applyCalls += 1;
            return {
              proposal: { ...baseProposal, status: "applied" as const, appliedAt: NOW },
              appliedMemoriesCount: 1,
              appliedPlaybooksCount: 0,
              updatedBotIds: [BotId.make("bot:ada")],
            };
          }),
      },
    } as unknown as RpcSession;

    const supervisorState = yield* SubscriptionRef.make<SupervisorConnectionState>({
      ...AVAILABLE_CONNECTION_STATE,
      desired: true,
      network: "online",
      phase: "connected",
      attempt: 1,
      generation: 1,
    });
    const supervisorSession = yield* SubscriptionRef.make(Option.some(rpcSession));
    const supervisor = EnvironmentSupervisor.of({
      target,
      state: supervisorState,
      session: supervisorSession,
      prepared: yield* SubscriptionRef.make<Option.Option<PreparedConnection>>(Option.none()),
      connect: Effect.void,
      disconnect: Effect.void,
      retryNow: Effect.void,
    } satisfies EnvironmentSupervisor["Service"]);
    const run: EnvironmentRegistry["Service"]["run"] = (_id, effect) =>
      Effect.provideService(effect, EnvironmentSupervisor, supervisor);
    const followStream: EnvironmentRegistry["Service"]["followStream"] = (_id, stream) =>
      Stream.provideService(stream, EnvironmentSupervisor, supervisor);
    const registryService = EnvironmentRegistry.of({
      run,
      followStream,
      stateChanges: () => SubscriptionRef.changes(supervisorState),
    } as unknown as EnvironmentRegistry["Service"]);
    const runtime = Atom.runtime(Layer.succeed(EnvironmentRegistry, registryService));
    const atoms = createAgySwarmEnvironmentAtoms(runtime);
    const registry = AtomRegistry.make();
    yield* Effect.addFinalizer(() => Effect.sync(() => registry.dispose()));
    registry.set(
      testSessions(envId),
      AsyncResult.success({
        authenticated: true,
        auth: {
          policy: "remote-reachable",
          bootstrapMethods: [],
          sessionMethods: [],
          sessionCookieName: "test",
        },
        scopes: [AuthOrchestrationReadScope, AuthOrchestrationOperateScope],
        permissions: [AuthOrchestrationReadScope, AuthOrchestrationOperateScope],
      }),
    );

    const distilled = yield* atoms.distillLearnings.run(registry, {
      environmentId: envId,
      input: { threadId },
    });
    assert.strictEqual(distilled.proposal.id, "cons-1");
    assert.strictEqual(distillCalls, 1);

    const applied = yield* atoms.applyLearnings.run(registry, {
      environmentId: envId,
      input: { proposalId: "cons-1" },
    });
    assert.strictEqual(applied.proposal.status, "applied");
    assert.strictEqual(applied.appliedMemoriesCount, 1);
    assert.strictEqual(applyCalls, 1);
  }),
);

it("fast-paths empty/monotonic postsDelta and still deduplicates overlapping or out-of-order seqs", () => {
  const emptyBase = makeSnapshot({ posts: [], head: 0 });
  const fromEmpty = mergeDeltaSwarmSnapshotWithStatus(
    emptyBase,
    makeSnapshot({
      posts: [],
      postsOmitted: true,
      postsDelta: [makePost(1, "coordinator", "First"), makePost(2, "alpha", "Second")],
      postsBaseHead: 0,
      head: 2,
    }),
  );
  assert.isFalse(fromEmpty.needsResync);
  assert.deepStrictEqual(
    fromEmpty.snapshot?.posts.map((p) => p.seq),
    [1, 2],
  );

  // Overlapping and out-of-order delta falls back to Map + sort deduplication.
  const overlapping = mergeDeltaSwarmSnapshotWithStatus(
    fromEmpty.snapshot,
    makeSnapshot({
      posts: [],
      postsOmitted: true,
      postsDelta: [
        makePost(4, "beta", "Fourth"),
        makePost(2, "alpha", "Second updated"),
        makePost(3, "alpha", "Third"),
      ],
      postsBaseHead: 2,
      head: 4,
    }),
  );
  assert.isFalse(overlapping.needsResync);
  assert.deepStrictEqual(
    overlapping.snapshot?.posts.map((p) => p.seq),
    [1, 2, 3, 4],
  );
  assert.strictEqual(overlapping.snapshot?.posts[1]?.text, "Second updated");
});
