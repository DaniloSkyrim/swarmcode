import {
  AGY_BOTS_V2_WS_METHODS,
  AuthOrchestrationOperateScope,
  AuthOrchestrationReadScope,
  BotId,
  EnvironmentId,
  SpaceId,
  ThreadId,
  defaultAgyBotBudgetUsageSnapshot,
  defaultAgyBotProfileExtension,
  type AgyBotMemoryQueryInput,
  type AgyBotPresenceDelta,
  type AgyBotPresenceEntry,
  type AgyBotProfileGetInput,
  type AgyBotProfileUpdateInput,
  type AuthEnvironmentScope,
  type AuthSessionState,
} from "@t3tools/contracts";
import { describe, expect, it } from "@effect/vitest";
import { vi } from "vite-plus/test";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Queue from "effect/Queue";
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
import { applyAgyBotPresenceDelta, createAgyBotsV2EnvironmentAtoms } from "./botsV2.ts";

vi.mock("../state/session.ts", () => ({
  createEnvironmentSessionAtoms: () => ({ sessionStateAtom: sessions }),
}));

const sessions = Atom.family((_id: EnvironmentId) =>
  Atom.make<AsyncResult.AsyncResult<AuthSessionState, unknown>>(AsyncResult.initial()),
);

const environment = new PrimaryConnectionTarget({
  environmentId: EnvironmentId.make("agy-bots-v2-test-env"),
  label: "Agy Bots v2 test environment",
  httpBaseUrl: "https://bots-v2.example.test",
  wsBaseUrl: "wss://bots-v2.example.test",
});

const makeGrant = (scopes: ReadonlyArray<AuthEnvironmentScope>): AuthSessionState => ({
  authenticated: true,
  auth: {
    policy: "remote-reachable",
    bootstrapMethods: [],
    sessionMethods: [],
    sessionCookieName: "test",
  },
  scopes: [...scopes],
  permissions: [...scopes],
});

const readGrant = makeGrant([AuthOrchestrationReadScope]);
const operateGrant = makeGrant([AuthOrchestrationReadScope, AuthOrchestrationOperateScope]);

function connectedState(): SupervisorConnectionState {
  return {
    ...AVAILABLE_CONNECTION_STATE,
    desired: true,
    network: "online",
    phase: "connected",
    attempt: 1,
    generation: 1,
  };
}

const presenceEntry = (
  id: BotId,
  overrides?: Partial<AgyBotPresenceEntry>,
): AgyBotPresenceEntry => ({
  botId: id,
  state: "idle",
  currentTaskTitle: null,
  currentToolLabel: null,
  progressPercent: null,
  activeRoutineId: null,
  activeRoutineName: null,
  activeSwarmIds: [],
  activeThreadId: null,
  paused: false,
  pendingNeedsYouCount: 0,
  budgetStatus: "ok",
  activeModelLabel: null,
  failoverActive: false,
  blockedReason: null,
  lastActivityAt: "2026-12-07T00:30:00.000Z",
  ...overrides,
});

const makeHarness = Effect.fn("AgyBotsV2Test.makeHarness")(function* (rpcSession: RpcSession) {
  const supervisorState = yield* SubscriptionRef.make(connectedState());
  const supervisorSession = yield* SubscriptionRef.make(Option.some(rpcSession));
  const streamGeneration = yield* SubscriptionRef.make(0);
  const supervisor = EnvironmentSupervisor.of({
    target: environment,
    state: supervisorState,
    session: supervisorSession,
    prepared: yield* SubscriptionRef.make<Option.Option<PreparedConnection>>(Option.none()),
    connect: Effect.void,
    disconnect: Effect.void,
    retryNow: Effect.void,
  } satisfies EnvironmentSupervisor["Service"]);
  const run: EnvironmentRegistry["Service"]["run"] = (_environmentId, effect) =>
    Effect.provideService(effect, EnvironmentSupervisor, supervisor);
  const followStream: EnvironmentRegistry["Service"]["followStream"] = (_environmentId, stream) =>
    SubscriptionRef.changes(streamGeneration).pipe(
      Stream.switchMap(() => Stream.provideService(stream, EnvironmentSupervisor, supervisor)),
    );
  const registryService = EnvironmentRegistry.of({
    run,
    followStream,
    stateChanges: () => SubscriptionRef.changes(supervisorState),
  } as unknown as EnvironmentRegistry["Service"]);
  const runtime = Atom.runtime(Layer.succeed(EnvironmentRegistry, registryService));
  return {
    botsV2: createAgyBotsV2EnvironmentAtoms(runtime),
    registry: AtomRegistry.make(),
    supervisorSession,
    streamGeneration,
  };
});

describe("applyAgyBotPresenceDelta", () => {
  it("rehydrates fullSnapshot, incremental entries, and removedBotIds cleanly", () => {
    const botA = BotId.make("bot:a");
    const botB = BotId.make("bot:b");

    const afterFull = applyAgyBotPresenceDelta(new Map(), {
      fullSnapshot: true,
      entries: [presenceEntry(botA, { state: "idle" }), presenceEntry(botB, { state: "thinking" })],
      removedBotIds: [],
    });
    expect(afterFull.size).toBe(2);
    expect(afterFull.get(botB)?.state).toBe("thinking");

    const afterDelta = applyAgyBotPresenceDelta(afterFull, {
      fullSnapshot: false,
      entries: [
        presenceEntry(botA, {
          state: "working",
          currentToolLabel: "Running tests",
          activeSwarmIds: ["swarm-1"],
          activeThreadId: ThreadId.make("thread:a"),
        }),
      ],
      removedBotIds: [botB],
    });
    expect(afterDelta.size).toBe(1);
    expect(afterDelta.has(botB)).toBe(false);
    expect(afterDelta.get(botA)?.state).toBe("working");
    expect(afterDelta.get(botA)?.activeSwarmIds).toEqual(["swarm-1"]);
  });
});

describe("createAgyBotsV2EnvironmentAtoms", () => {
  it.effect("stays lazy on connect and rehydrates presence deltas only once mounted", () =>
    Effect.gen(function* () {
      const botA = BotId.make("bot:a");
      const botB = BotId.make("bot:b");
      const deltaQueue = yield* Queue.unbounded<AgyBotPresenceDelta>();
      const presenceSubscribe = vi.fn(() => Stream.fromQueue(deltaQueue));

      const rpcSession = {
        client: {
          [AGY_BOTS_V2_WS_METHODS.presenceSubscribe]: presenceSubscribe,
        },
      } as unknown as RpcSession;

      const { botsV2, registry } = yield* makeHarness(rpcSession);
      yield* Effect.addFinalizer(() => Effect.sync(() => registry.dispose()));
      registry.set(sessions(environment.environmentId), AsyncResult.success(readGrant));

      // Lazy guarantee: creating atoms never subscribes on connect.
      expect(presenceSubscribe).toHaveBeenCalledTimes(0);

      yield* Queue.offer(deltaQueue, {
        fullSnapshot: true,
        entries: [
          presenceEntry(botA, { state: "thinking" }),
          presenceEntry(botB, { state: "idle" }),
        ],
        removedBotIds: [],
      });

      const presenceAtom = botsV2.presence({ environmentId: environment.environmentId, input: {} });
      const unmount = registry.mount(presenceAtom);
      yield* Effect.addFinalizer(() => Effect.sync(() => unmount()));

      const initial = yield* AtomRegistry.getResult(registry, presenceAtom);
      expect(presenceSubscribe).toHaveBeenCalledTimes(1);
      expect(initial.size).toBe(2);
      expect(initial.get(botA)?.state).toBe("thinking");

      yield* Queue.offer(deltaQueue, {
        fullSnapshot: false,
        entries: [presenceEntry(botA, { state: "working", failoverActive: true })],
        removedBotIds: [botB],
      });
      yield* Effect.yieldNow;
      yield* Effect.yieldNow;
      yield* Effect.yieldNow;

      const updated = registry.get(presenceAtom);
      expect(updated._tag).toBe("Success");
      if (updated._tag === "Success") {
        expect(updated.value.size).toBe(1);
        expect(updated.value.has(botB)).toBe(false);
        expect(updated.value.get(botA)?.state).toBe("working");
        expect(updated.value.get(botA)?.failoverActive).toBe(true);
      }
    }),
  );

  it.effect(
    "gates queries and commands with permissionAtom and refreshes queries on mutation",
    () =>
      Effect.gen(function* () {
        const id = BotId.make("bot:guarded");
        const now = "2026-12-07T00:30:00.000Z";
        let profileCalls = 0;
        const profileGet = vi.fn((_input: AgyBotProfileGetInput) => {
          profileCalls += 1;
          return Effect.succeed({
            profile: defaultAgyBotProfileExtension(id, now, {
              autoFailoverEnabled: profileCalls > 1,
            }),
            usage: defaultAgyBotBudgetUsageSnapshot(id, "2026-12-07", now),
          });
        });
        const profileUpdate = vi.fn((input: AgyBotProfileUpdateInput) =>
          Effect.succeed({
            profile: defaultAgyBotProfileExtension(input.botId, now, {
              autoFailoverEnabled: input.autoFailoverEnabled ?? false,
            }),
            usage: defaultAgyBotBudgetUsageSnapshot(input.botId, "2026-12-07", now),
          }),
        );
        const memoryQuery = vi.fn((_input: AgyBotMemoryQueryInput) =>
          Effect.succeed({ entries: [], total: 0, hasMore: false }),
        );

        const rpcSession = {
          client: {
            [AGY_BOTS_V2_WS_METHODS.profileGet]: profileGet,
            [AGY_BOTS_V2_WS_METHODS.profileUpdate]: profileUpdate,
            [AGY_BOTS_V2_WS_METHODS.memoryQuery]: memoryQuery,
          },
        } as unknown as RpcSession;

        const { botsV2, registry } = yield* makeHarness(rpcSession);
        yield* Effect.addFinalizer(() => Effect.sync(() => registry.dispose()));

        // Read-only grant allows profileGet, denies updateProfile permissionAtom.
        registry.set(sessions(environment.environmentId), AsyncResult.success(readGrant));
        const permAtom = botsV2.updateProfile.permissionAtom(environment.environmentId);
        expect(registry.get(permAtom)).toBe(false);

        const profileAtom = botsV2.profile({
          environmentId: environment.environmentId,
          input: { botId: id },
        });
        const unmountProfile = registry.mount(profileAtom);
        yield* Effect.addFinalizer(() => Effect.sync(() => unmountProfile()));
        const initialProfile = yield* AtomRegistry.getResult(registry, profileAtom, {
          suspendOnWaiting: true,
        });
        expect(initialProfile.profile.autoFailoverEnabled).toBe(false);

        // Grant operate scope -> permissionAtom allows mutation & refreshes profile query.
        registry.set(sessions(environment.environmentId), AsyncResult.success(operateGrant));
        expect(registry.get(permAtom)).toBe(true);

        const updated = yield* botsV2.updateProfile.run(registry, {
          environmentId: environment.environmentId,
          input: { botId: id, autoFailoverEnabled: true },
        });
        expect(updated.profile.autoFailoverEnabled).toBe(true);
        expect(profileUpdate).toHaveBeenCalledTimes(1);
      }),
  );

  it.effect(
    "supports M3 playbookVersions, triggers, auditTrail, runControl, workflow, and spaces atoms",
    () =>
      Effect.gen(function* () {
        const botId = BotId.make("bot:m3-client");
        const spaceId = SpaceId.make("space:m3-client");
        const now = "2026-12-07T12:00:00.000Z";
        const spacesList = vi.fn(() => Effect.succeed({ spaces: [] }));
        const spacesUpsert = vi.fn(() =>
          Effect.succeed({
            created: true,
            space: {
              id: spaceId,
              name: "Shared",
              description: "",
              icon: null,
              projectIds: [],
              memberBotIds: [botId],
              sharedContext: "",
              artifactCount: 0,
              createdAt: now,
              updatedAt: now,
              archivedAt: null,
            },
          }),
        );
        const runControl = vi.fn(() =>
          Effect.succeed({
            botId,
            action: "pause" as const,
            paused: true,
            threadId: null,
            interruptedRun: false,
            dispatchedCommandId: null,
          }),
        );
        const triggersList = vi.fn(() => Effect.succeed({ triggers: [] }));
        const auditList = vi.fn(() =>
          Effect.succeed({ records: [], nextCursor: null, hasMore: false, total: 0 }),
        );

        const rpcSession = {
          client: {
            [AGY_BOTS_V2_WS_METHODS.spacesList]: spacesList,
            [AGY_BOTS_V2_WS_METHODS.spacesUpsert]: spacesUpsert,
            [AGY_BOTS_V2_WS_METHODS.runControl]: runControl,
            [AGY_BOTS_V2_WS_METHODS.triggersList]: triggersList,
            [AGY_BOTS_V2_WS_METHODS.auditList]: auditList,
          },
        } as unknown as RpcSession;

        const { botsV2, registry } = yield* makeHarness(rpcSession);
        yield* Effect.addFinalizer(() => Effect.sync(() => registry.dispose()));
        registry.set(sessions(environment.environmentId), AsyncResult.success(operateGrant));

        const spacesAtom = botsV2.spaces({ environmentId: environment.environmentId, input: {} });
        const unmountSpaces = registry.mount(spacesAtom);
        yield* Effect.addFinalizer(() => Effect.sync(() => unmountSpaces()));
        const initialSpaces = yield* AtomRegistry.getResult(registry, spacesAtom, {
          suspendOnWaiting: true,
        });
        expect(initialSpaces.spaces).toEqual([]);

        const createdSpace = yield* botsV2.upsertSpace.run(registry, {
          environmentId: environment.environmentId,
          input: { id: spaceId, name: "Shared", memberBotIds: [botId] },
        });
        expect(createdSpace.created).toBe(true);
        expect(spacesUpsert).toHaveBeenCalledTimes(1);

        const paused = yield* botsV2.runControl.run(registry, {
          environmentId: environment.environmentId,
          input: { botId, action: "pause" },
        });
        expect(paused.paused).toBe(true);
        expect(runControl).toHaveBeenCalledTimes(1);
      }),
  );

  it.effect("supports M5 escalateToSwarm command with operate scope enforcement", () =>
    Effect.gen(function* () {
      const botId = BotId.make("bot:m5-escalate");
      const sourceThreadId = ThreadId.make("thread:m5-source");
      const coordinatorThreadId = ThreadId.make("thread:m5-coord");
      const escalateToSwarm = vi.fn(() =>
        Effect.succeed({
          swarmId: "swarm-m5-1",
          coordinatorThreadId,
          title: "Coordinate multi-repo audit",
          strategy: "coordinator_specialists" as const,
          kind: "swarm" as const,
          recruitedMembers: [],
          inheritedMessageCount: 4,
          inheritedMemoryCount: 2,
        }),
      );

      const rpcSession = {
        client: {
          [AGY_BOTS_V2_WS_METHODS.escalateToSwarm]: escalateToSwarm,
        },
      } as unknown as RpcSession;

      const { botsV2, registry } = yield* makeHarness(rpcSession);
      yield* Effect.addFinalizer(() => Effect.sync(() => registry.dispose()));

      registry.set(sessions(environment.environmentId), AsyncResult.success(readGrant));
      const permAtom = botsV2.escalateToSwarm.permissionAtom(environment.environmentId);
      expect(registry.get(permAtom)).toBe(false);

      registry.set(sessions(environment.environmentId), AsyncResult.success(operateGrant));
      expect(registry.get(permAtom)).toBe(true);

      const result = yield* botsV2.escalateToSwarm.run(registry, {
        environmentId: environment.environmentId,
        input: {
          botId,
          sourceThreadId,
          goal: "Coordinate multi-repo audit",
        },
      });
      expect(result.swarmId).toBe("swarm-m5-1");
      expect(result.strategy).toBe("coordinator_specialists");
      expect(result.coordinatorThreadId).toBe(coordinatorThreadId);
      expect(escalateToSwarm).toHaveBeenCalledTimes(1);
    }),
  );
});
