import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { describe, expect, it } from "@effect/vitest";
import {
  AGY_BOTS_V2_WS_METHODS,
  AuthOrchestrationOperateScope,
  AuthPreviewOperateScope,
  AuthSourceControlWriteScope,
  BotHandle,
  BotId,
  BrowserProfileId,
  clientRpcRequiredScopes,
  EventId,
  NodeId,
  PreviewTabId,
  ProjectId,
  ProviderInstanceId,
  ProviderSessionId,
  RuntimeRequestId,
  ThreadId,
  type BotRecord,
  type ModelSelection,
  type OrchestrationV2DomainEvent,
  type OrchestrationV2ServerCommand,
  type OrchestrationV2StoredEvent,
  type OrchestrationV2ThreadShell,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as PubSub from "effect/PubSub";
import * as Ref from "effect/Ref";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";

import * as BotService from "../../bots/BotService.ts";
import * as BotStore from "../../bots/BotStore.ts";
import * as EventSink from "../../orchestration-v2/EventSink.ts";
import * as ProjectionStore from "../../orchestration-v2/ProjectionStore.ts";
import * as ThreadManagementService from "../../orchestration-v2/ThreadManagementService.ts";
import * as ServerBrowser from "../../preview/ServerBrowser.ts";
import * as AgyDatabase from "../AgyDatabase.ts";
import * as AgyBotAuditService from "../bots/AgyBotAuditService.ts";
import * as AgyBotProfileService from "../bots/AgyBotProfileService.ts";
import * as AgyBotRunControlService from "../bots/AgyBotRunControlService.ts";
import * as AgyNeedsYouService from "./AgyNeedsYouService.ts";

const NOW = "2026-12-07T12:00:00.000Z";
const NOW_UTC = DateTime.makeUnsafe(NOW);
const BOT_ID = BotId.make("bot:ny-1");
const THREAD_ID = ThreadId.make("thread:ny-1");
const PROFILE_ID = BrowserProfileId.make("profile:shared");
const TAB_ID = PreviewTabId.make("tab:auth-1");

const modelSelection: ModelSelection = {
  instanceId: ProviderInstanceId.make("claudeAgent"),
  model: "claude-opus-4-6",
};

const botRecord: BotRecord = {
  id: BOT_ID,
  name: "Ops",
  handle: BotHandle.make("ops"),
  rolePrompt: "Ops",
  identityHash: "a".repeat(64),
  avatar: { kind: "monogram", value: "OP", color: "#2563eb" },
  preferredModelSelection: modelSelection,
  defaultRuntimeMode: "auto",
  assignedProjectIds: [ProjectId.make("proj:1")],
  skillNames: [],
  connectedAppIds: [],
  browserProfileId: PROFILE_ID,
  mainThreadId: THREAD_ID,
  memoryRoot: "/tmp/ops",
  createdAt: NOW,
  updatedAt: NOW,
  archivedAt: null,
};

const makeShell = (): OrchestrationV2ThreadShell =>
  ({
    id: THREAD_ID,
    projectId: ProjectId.make("proj:1"),
    title: "Ops thread",
    providerInstanceId: modelSelection.instanceId,
    modelSelection,
    runtimeMode: "auto",
    interactionMode: "default",
    activeRunId: null,
    status: "waiting",
    archivedAt: null,
    deletedAt: null,
    createdAt: NOW_UTC,
    updatedAt: NOW_UTC,
    lineage: {
      rootThreadId: THREAD_ID,
      parentThreadId: null,
      relationshipToParent: "root",
      depth: 0,
    },
  }) as unknown as OrchestrationV2ThreadShell;

describe("AgyNeedsYouService", () => {
  it("enforces action-scoped clientRpcRequiredScopes for agy.needsYou.resolve", () => {
    expect(
      clientRpcRequiredScopes(AGY_BOTS_V2_WS_METHODS.needsYouResolve, {
        itemId: "item-1",
        actionType: "approve",
      }),
    ).toEqual([AuthOrchestrationOperateScope]);

    for (const actionType of [
      "open_browser_takeover",
      "resume_after_auth",
      "cancel_handoff",
    ] as const) {
      expect(
        clientRpcRequiredScopes(AGY_BOTS_V2_WS_METHODS.needsYouResolve, {
          itemId: "item-1",
          actionType,
        }),
      ).toEqual([AuthOrchestrationOperateScope, AuthPreviewOperateScope]);
    }

    expect(
      clientRpcRequiredScopes(AGY_BOTS_V2_WS_METHODS.needsYouResolve, {
        itemId: "item-1",
        actionType: "land_worktree",
      }),
    ).toEqual([AuthOrchestrationOperateScope, AuthSourceControlWriteScope]);
  });

  it.effect(
    "ingests pending requests, resolves via ThreadManagementService.dispatch, enforces profile semaphore, survives restart, and handles snooze/TTL/reopen",
    () =>
      Effect.gen(function* () {
        yield* TestClock.setTime(Date.parse(NOW));
        const dispatchedRef = yield* Ref.make<Array<OrchestrationV2ServerCommand>>([]);
        const gateLogRef = yield* Ref.make<Array<string>>([]);
        const eventPubSub = yield* PubSub.unbounded<OrchestrationV2StoredEvent>();

        const dbLayer = AgyDatabase.layerMemory.pipe(Layer.provide(NodeServices.layer));
        const botStoreLayer = Layer.succeed(BotStore.BotStore, {
          getBot: (id: BotId) => Effect.succeed(id === BOT_ID ? botRecord : null),
        } as unknown as BotStore.BotStore["Service"]);
        const botServiceLayer = Layer.succeed(BotService.BotService, {
          threadOwner: (tid: ThreadId) => Effect.succeed(tid === THREAD_ID ? botRecord : null),
        } as unknown as BotService.BotService["Service"]);
        const eventSinkLayer = Layer.succeed(EventSink.EventSinkV2, {
          stream: () => Stream.fromPubSub(eventPubSub),
        } as unknown as EventSink.EventSinkV2["Service"]);
        const projectionsLayer = Layer.succeed(ProjectionStore.ProjectionStoreV2, {
          getThreadShell: (tid: ThreadId) => Effect.succeed(tid === THREAD_ID ? makeShell() : null),
          getThreadRecords: () => Effect.succeed({ turnItems: [] }),
        } as unknown as ProjectionStore.ProjectionStoreV2["Service"]);
        const threadMgmtLayer = Layer.succeed(ThreadManagementService.ThreadManagementService, {
          dispatch: (cmd: OrchestrationV2ServerCommand) =>
            Ref.update(dispatchedRef, (list) => [...list, cmd]).pipe(Effect.as({ sequence: 1 })),
        } as unknown as ThreadManagementService.ThreadManagementService["Service"]);
        const beginHandoffGate: NonNullable<
          ServerBrowser.ServerBrowser["Service"]["beginHandoffGate"]
        > = (input) =>
          Ref.update(gateLogRef, (l) => [...l, `begin:${input.tabId}:${input.handoffId}`]).pipe(
            Effect.as({
              applied: true,
              threadId: input.threadId ?? null,
              tabId: input.tabId,
              profileId: PROFILE_ID,
              url: "https://app.example/login",
            }),
          );
        const clearHandoffGate: NonNullable<
          ServerBrowser.ServerBrowser["Service"]["clearHandoffGate"]
        > = (input) =>
          Ref.update(gateLogRef, (l) => [...l, `clear:${input.tabId}`]).pipe(Effect.as(true));
        const forceReleaseControl: NonNullable<
          ServerBrowser.ServerBrowser["Service"]["forceReleaseControl"]
        > = (input) =>
          Ref.update(gateLogRef, (l) => [...l, `release:${input.tabId}`]).pipe(Effect.as(true));
        const browserLayer = Layer.succeed(ServerBrowser.ServerBrowser, {
          beginHandoffGate,
          clearHandoffGate,
          forceReleaseControl,
        } as unknown as ServerBrowser.ServerBrowser["Service"]);

        // Keep ONE shared in-memory DB across simulated "restart" by providing db outside.
        yield* Effect.gen(function* () {
          const sharedDb = yield* AgyDatabase.AgyDatabase;
          const dbProvided = Layer.succeed(AgyDatabase.AgyDatabase, sharedDb);
          const sharedBaseWithDb = Layer.mergeAll(
            dbProvided,
            AgyBotProfileService.layer.pipe(Layer.provide(dbProvided)),
            AgyBotAuditService.layer.pipe(Layer.provide(Layer.merge(dbProvided, NodeCrypto.layer))),
            botStoreLayer,
            botServiceLayer,
            eventSinkLayer,
            projectionsLayer,
            threadMgmtLayer,
            browserLayer,
            NodeCrypto.layer,
          );
          const rcWithDb = AgyBotRunControlService.layer.pipe(Layer.provide(sharedBaseWithDb));
          const makeServiceLayer = () =>
            AgyNeedsYouService.layerWithOptions({
              pollIntervalMs: 0,
              deltaCoalesceMs: 0,
            }).pipe(Layer.provideMerge(Layer.mergeAll(sharedBaseWithDb, rcWithDb)));

          // Instance 1: ingest runtime request, resolve via ThreadManagementService, start auth handoff and test semaphore.
          let persistedHandoffItemId = "";
          yield* Effect.gen(function* () {
            const ny = yield* AgyNeedsYouService.AgyNeedsYouService;
            yield* Effect.yieldNow;
            yield* Effect.yieldNow;
            const reqId = RuntimeRequestId.make("req-cmd-1");
            const event: OrchestrationV2DomainEvent = {
              id: EventId.make("ev-req-1"),
              type: "runtime-request.updated",
              threadId: THREAD_ID,
              providerInstanceId: modelSelection.instanceId,
              occurredAt: NOW_UTC,
              payload: {
                id: reqId,
                nodeId: NodeId.make("node-1"),
                providerTurnId: null,
                nativeRequestRef: null,
                kind: "command",
                status: "pending",
                responseCapability: {
                  type: "live",
                  providerSessionId: ProviderSessionId.make("psess-1"),
                },
                createdAt: NOW_UTC,
                resolvedAt: null,
              },
            };
            yield* PubSub.publish(eventPubSub, { sequence: 1, commandId: null, event });
            yield* Effect.yieldNow;
            yield* Effect.yieldNow;

            const items = yield* ny.listItems();
            expect(items.some((item) => item.requestId === reqId && item.kind === "approval")).toBe(
              true,
            );

            // 1-click approve dispatches runtime-request.respond!
            const resolved = yield* ny.resolve({
              itemId: `req:${reqId}`,
              actionType: "approve",
            });
            expect(resolved.resolved).toBe(true);
            expect(resolved.item.status).toBe("resolved");
            const cmds = yield* Ref.get(dispatchedRef);
            expect(cmds.at(-1)?.type).toBe("runtime-request.respond");

            // Snooze, auto-reopen timer, dismiss, reopen (zero one-way doors!).
            const alert = yield* ny.upsertItem({
              kind: "failure_alert",
              source: "bot",
              priority: "high",
              botId: BOT_ID,
              threadId: THREAD_ID,
              title: "Quota hit",
              summary: "Needs attention",
            });
            const snoozed = yield* ny.snooze({ itemId: alert.id, durationMinutes: 10 });
            expect(snoozed.item.status).toBe("snoozed");
            yield* TestClock.setTime(Date.parse("2026-12-07T12:11:00.000Z"));
            yield* ny.processTimersNow();
            expect((yield* ny.getItem(alert.id))?.status).toBe("open");

            const dismissed = yield* ny.dismiss({ itemId: alert.id });
            expect(dismissed.item.status).toBe("dismissed");
            const reopened = yield* ny.reopen({ itemId: alert.id });
            expect(reopened.item.status).toBe("open");

            // Auth handoff acquires per-profile semaphore; second concurrent handoff on same profile waits until first releases!
            const handoff1 = yield* ny.requestHumanHandoff({
              botId: BOT_ID,
              threadId: THREAD_ID,
              previewTabId: TAB_ID,
              browserProfileId: PROFILE_ID,
              reason: "2fa",
              instructions: "Enter 2FA code",
              ttlMinutes: 15,
            });
            expect(handoff1.status).toBe("paused_waiting_human");

            const secondAcquiredRef = yield* Ref.make(false);
            const waiterFiber = yield* ny
              .requestHumanHandoff({
                botId: BOT_ID,
                threadId: THREAD_ID,
                previewTabId: PreviewTabId.make("tab:auth-2"),
                browserProfileId: PROFILE_ID,
                reason: "login",
                instructions: "Second login",
                ttlMinutes: 15,
              })
              .pipe(
                Effect.tap(() => Ref.set(secondAcquiredRef, true)),
                Effect.forkChild,
              );
            yield* Effect.yieldNow;
            yield* Effect.yieldNow;
            expect(yield* Ref.get(secondAcquiredRef)).toBe(false);

            // Cancelling handoff1 releases semaphore so waiterFiber acquires immediately!
            yield* ny.resolve({ itemId: handoff1.itemId, actionType: "cancel_handoff" });
            const handoff2 = yield* Fiber.join(waiterFiber);
            expect(yield* Ref.get(secondAcquiredRef)).toBe(true);
            persistedHandoffItemId = handoff2.itemId;
          }).pipe(Effect.provide(makeServiceLayer()), Effect.scoped);

          // Instance 2 (simulated server restart): handoff2 remains persisted in SQLite and restores gate.
          yield* Effect.gen(function* () {
            const nyRestarted = yield* AgyNeedsYouService.AgyNeedsYouService;
            const restored = yield* nyRestarted.getItem(persistedHandoffItemId);
            expect(restored?.status).toBe("open");
            expect(restored?.kind).toBe("auth_handoff");

            const resumed = yield* nyRestarted.resolve({
              itemId: persistedHandoffItemId,
              actionType: "resume_after_auth",
              handoffNote: "Signed in with SSO",
            });
            expect(resumed.resolved).toBe(true);
            expect(resumed.item.status).toBe("resolved");
            expect(resumed.dispatchedCommandId).not.toBeNull();

            // Verify TTL expiry on a new handoff.
            const expHandoff = yield* nyRestarted.requestHumanHandoff({
              botId: BOT_ID,
              threadId: THREAD_ID,
              previewTabId: TAB_ID,
              browserProfileId: PROFILE_ID,
              reason: "captcha",
              instructions: "Solve captcha",
              ttlMinutes: 5,
            });
            yield* TestClock.setTime(Date.parse("2026-12-07T12:20:00.000Z"));
            yield* nyRestarted.processTimersNow();
            expect((yield* nyRestarted.getItem(expHandoff.itemId))?.status).toBe("dismissed");

            const gateLog = yield* Ref.get(gateLogRef);
            expect(gateLog.some((entry) => entry.startsWith("clear:tab:auth-2"))).toBe(true);
            expect(gateLog.some((entry) => entry.startsWith("release:tab:auth-2"))).toBe(true);
          }).pipe(Effect.provide(makeServiceLayer()), Effect.scoped);
        }).pipe(Effect.provide(dbLayer));
      }),
  );
});
