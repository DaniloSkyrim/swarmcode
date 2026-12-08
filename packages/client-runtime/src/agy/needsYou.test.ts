import {
  AGY_BOTS_V2_WS_METHODS,
  AuthOrchestrationOperateScope,
  AuthOrchestrationReadScope,
  AuthPreviewOperateScope,
  AuthSourceControlWriteScope,
  BotId,
  EnvironmentId,
  ThreadId,
  type AgyNeedsYouDelta,
  type AgyNeedsYouItem,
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
import {
  applyAgyNeedsYouDelta,
  createAgyNeedsYouEnvironmentAtoms,
  EMPTY_NEEDS_YOU_STATE,
  needsYouEnvironmentIdsKey,
} from "./needsYou.ts";

vi.mock("../state/session.ts", () => ({
  createEnvironmentSessionAtoms: () => ({ sessionStateAtom: sessions }),
}));

const sessions = Atom.family((_id: EnvironmentId) =>
  Atom.make<AsyncResult.AsyncResult<AuthSessionState, unknown>>(AsyncResult.initial()),
);

const envOnline = new PrimaryConnectionTarget({
  environmentId: EnvironmentId.make("env:ny-online"),
  label: "Online Env",
  httpBaseUrl: "https://online.example.test",
  wsBaseUrl: "wss://online.example.test",
});

const envLaptop = new PrimaryConnectionTarget({
  environmentId: EnvironmentId.make("env:ny-laptop"),
  label: "Offline Laptop",
  httpBaseUrl: "https://laptop.example.test",
  wsBaseUrl: "wss://laptop.example.test",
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

const makeItem = (id: string, overrides?: Partial<AgyNeedsYouItem>): AgyNeedsYouItem => ({
  id,
  kind: "approval",
  source: "bot",
  priority: "high",
  status: "open",
  botId: BotId.make("bot:1"),
  swarmId: null,
  memberName: null,
  threadId: ThreadId.make("thread:1"),
  providerSessionId: null,
  requestId: "req-1",
  title: "Approve action",
  summary: "Needs confirmation",
  detail: null,
  authHandoff: null,
  questionOptions: [],
  deliverableRef: null,
  quickActions: [],
  createdAt: "2026-12-07T12:00:00.000Z",
  updatedAt: "2026-12-07T12:00:00.000Z",
  snoozedUntil: null,
  ...overrides,
});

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

describe("client-runtime Needs You atoms", () => {
  it("applies full snapshots and incremental delta upserts/removals", () => {
    const itemA = makeItem("ny-a", { priority: "critical" });
    const itemB = makeItem("ny-b", { priority: "normal" });
    const snap = applyAgyNeedsYouDelta(EMPTY_NEEDS_YOU_STATE, {
      seq: 1,
      fullSnapshot: true,
      upserts: [itemA, itemB],
      removedIds: [],
      openCount: 2,
      criticalCount: 1,
    });
    expect(snap.items.size).toBe(2);
    expect(snap.criticalCount).toBe(1);

    const next = applyAgyNeedsYouDelta(snap, {
      seq: 2,
      fullSnapshot: false,
      upserts: [makeItem("ny-a", { status: "resolved", priority: "critical" })],
      removedIds: ["ny-b"],
      openCount: 0,
      criticalCount: 0,
    });
    expect(next.items.size).toBe(1);
    expect(next.items.get("ny-a")?.status).toBe("resolved");
    expect(next.openCount).toBe(0);
  });

  it("prunes terminal resolved/dismissed items to the 25 most recent on non-history deltas while preserving open items", () => {
    const openItem = makeItem("ny-open", {
      status: "open",
      updatedAt: "2026-12-07T10:00:00.000Z",
    });
    const terminalBatch = Array.from({ length: 30 }, (_, index) =>
      makeItem(`ny-term-${String(index).padStart(2, "0")}`, {
        status: index % 2 === 0 ? "resolved" : "dismissed",
        updatedAt: `2026-12-07T12:${String(index).padStart(2, "0")}:00.000Z`,
      }),
    );

    const pruned = applyAgyNeedsYouDelta(EMPTY_NEEDS_YOU_STATE, {
      seq: 1,
      fullSnapshot: false,
      upserts: [openItem, ...terminalBatch],
      removedIds: [],
      openCount: 1,
      criticalCount: 0,
    });
    // 1 open item + 25 most recent terminal items = 26 total.
    expect(pruned.items.size).toBe(26);
    expect(pruned.items.has("ny-open")).toBe(true);
    expect(pruned.items.has("ny-term-00")).toBe(false);
    expect(pruned.items.has("ny-term-04")).toBe(false);
    expect(pruned.items.has("ny-term-05")).toBe(true);
    expect(pruned.items.has("ny-term-29")).toBe(true);

    // History subscriptions retain all terminal items.
    const unpruned = applyAgyNeedsYouDelta(
      EMPTY_NEEDS_YOU_STATE,
      {
        seq: 1,
        fullSnapshot: false,
        upserts: [openItem, ...terminalBatch],
        removedIds: [],
        openCount: 1,
        criticalCount: 0,
      },
      { includeHistory: true },
    );
    expect(unpruned.items.size).toBe(31);
  });

  it.effect(
    "aggregates across environments, skips offline alwaysOn:false machines, and enforces action-scoped permissions",
    () =>
      Effect.gen(function* () {
        const onlineQueue = yield* Queue.unbounded<AgyNeedsYouDelta>();
        const laptopQueue = yield* Queue.unbounded<AgyNeedsYouDelta>();
        const resolveSpy = vi.fn(() =>
          Effect.succeed({ item: makeItem("ny-1", { status: "resolved" }), resolved: true }),
        );

        const makeSupervisor = (
          target: PrimaryConnectionTarget,
          queue: Queue.Queue<AgyNeedsYouDelta>,
        ) =>
          Effect.gen(function* () {
            const rpcSession = {
              client: {
                [AGY_BOTS_V2_WS_METHODS.needsYouSubscribe]: () => Stream.fromQueue(queue),
                [AGY_BOTS_V2_WS_METHODS.needsYouResolve]: resolveSpy,
              },
            } as unknown as RpcSession;
            return EnvironmentSupervisor.of({
              target,
              state: yield* SubscriptionRef.make(connectedState()),
              session: yield* SubscriptionRef.make(Option.some(rpcSession)),
              prepared: yield* SubscriptionRef.make<Option.Option<PreparedConnection>>(
                Option.none(),
              ),
              connect: Effect.void,
              disconnect: Effect.void,
              retryNow: Effect.void,
            } satisfies EnvironmentSupervisor["Service"]);
          });

        const supOnline = yield* makeSupervisor(envOnline, onlineQueue);
        const supLaptop = yield* makeSupervisor(envLaptop, laptopQueue);
        const supervisors = new Map<EnvironmentId, EnvironmentSupervisor["Service"]>([
          [envOnline.environmentId, supOnline],
          [envLaptop.environmentId, supLaptop],
        ]);
        const streamGen = yield* SubscriptionRef.make(0);

        const run: EnvironmentRegistry["Service"]["run"] = (envId, effect) =>
          Effect.provideService(effect, EnvironmentSupervisor, supervisors.get(envId)!);
        const followStream: EnvironmentRegistry["Service"]["followStream"] = (envId, stream) =>
          SubscriptionRef.changes(streamGen).pipe(
            Stream.switchMap(() =>
              Stream.provideService(stream, EnvironmentSupervisor, supervisors.get(envId)!),
            ),
          );
        const registryLayer = Layer.succeed(EnvironmentRegistry, {
          run,
          followStream,
        } as unknown as EnvironmentRegistry["Service"]);

        const runtime = Atom.runtime(registryLayer);
        const configAtoms = Atom.family((envId: EnvironmentId) =>
          Atom.make({
            environment: { alwaysOn: envId === envOnline.environmentId },
          }),
        );
        const connAtoms = Atom.family((envId: EnvironmentId) =>
          Atom.make({
            phase: envId === envOnline.environmentId ? "connected" : "disconnected",
          }),
        );

        const atoms = createAgyNeedsYouEnvironmentAtoms(runtime, {
          serverConfigValueAtom: configAtoms,
          connectionStateAtom: connAtoms,
        });
        const registry = AtomRegistry.make();
        yield* Effect.addFinalizer(() => Effect.sync(() => registry.dispose()));

        // Mount multi-env aggregator.
        const key = needsYouEnvironmentIdsKey([envOnline.environmentId, envLaptop.environmentId]);
        const acrossAtom = atoms.needsYouAcross(key);
        const unmount = registry.mount(acrossAtom);
        yield* Effect.addFinalizer(() => Effect.sync(() => unmount()));

        yield* Queue.offer(onlineQueue, {
          seq: 1,
          fullSnapshot: true,
          upserts: [
            makeItem("ny-normal", { priority: "normal" }),
            makeItem("ny-critical", { priority: "critical" }),
          ],
          removedIds: [],
          openCount: 2,
          criticalCount: 1,
        });
        // Even if laptop emits, it is marked alwaysOn:false + disconnected -> skipped!
        yield* Queue.offer(laptopQueue, {
          seq: 1,
          fullSnapshot: true,
          upserts: [makeItem("ny-laptop-offline", { priority: "critical" })],
          removedIds: [],
          openCount: 1,
          criticalCount: 1,
        });
        yield* Effect.yieldNow;
        yield* Effect.yieldNow;

        const snap = registry.get(acrossAtom);
        expect(snap.openCount).toBe(2);
        expect(snap.criticalCount).toBe(1);
        expect(snap.items.map((item) => item.id)).toEqual(["ny-critical", "ny-normal"]);

        // Action-scoped permissionAtom: operate alone allows approve, denies resume_after_auth & land_worktree.
        registry.set(
          sessions(envOnline.environmentId),
          AsyncResult.success(
            makeGrant([AuthOrchestrationReadScope, AuthOrchestrationOperateScope]),
          ),
        );
        expect(
          registry.get(
            atoms.resolve.permissionAtom(envOnline.environmentId, {
              itemId: "ny-1",
              actionType: "approve",
            }),
          ),
        ).toBe(true);
        expect(
          registry.get(
            atoms.resolve.permissionAtom(envOnline.environmentId, {
              itemId: "ny-1",
              actionType: "resume_after_auth",
            }),
          ),
        ).toBe(false);
        expect(
          registry.get(
            atoms.resolve.permissionAtom(envOnline.environmentId, {
              itemId: "ny-1",
              actionType: "land_worktree",
            }),
          ),
        ).toBe(false);

        // Grant preview + sourceControlWrite -> both actions become permitted!
        registry.set(
          sessions(envOnline.environmentId),
          AsyncResult.success(
            makeGrant([
              AuthOrchestrationOperateScope,
              AuthPreviewOperateScope,
              AuthSourceControlWriteScope,
            ]),
          ),
        );
        expect(
          registry.get(
            atoms.resolve.permissionAtom(envOnline.environmentId, {
              itemId: "ny-1",
              actionType: "resume_after_auth",
            }),
          ),
        ).toBe(true);
        expect(
          registry.get(
            atoms.resolve.permissionAtom(envOnline.environmentId, {
              itemId: "ny-1",
              actionType: "land_worktree",
            }),
          ),
        ).toBe(true);
      }),
  );
});
