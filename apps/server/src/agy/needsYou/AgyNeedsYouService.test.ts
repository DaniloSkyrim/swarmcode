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
  TurnItemId,
  WsRpcGroup,
  type AgySwarmConsolidationProposal,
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
import * as RpcTest from "effect/rpc/RpcTest";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";

import * as RpcAuthorization from "../../auth/RpcAuthorization.ts";
import * as BotMemoryService from "../../bots/BotMemoryService.ts";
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
import * as AgyBotStructuredMemoryService from "../bots/AgyBotStructuredMemoryService.ts";
import * as AgyPlaybookVersionService from "../bots/AgyPlaybookVersionService.ts";
import * as AgySwarm from "../swarm/AgySwarm.ts";
import {
  loadConsolidationProposalById,
  saveConsolidationProposal,
} from "../swarm/swarmConsolidationCore.ts";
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

    expect(
      clientRpcRequiredScopes(AGY_BOTS_V2_WS_METHODS.workflowReplay, {
        botId: BOT_ID,
        playbookSlug: "portal",
      }),
    ).toEqual([AuthOrchestrationOperateScope, AuthPreviewOperateScope]);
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

  it.effect(
    "preserves user_input questionId, handles interrupted semaphore waiters, resolves previewTabId profileId, recovers duplicate open handoffs on restart, re-arms reopen, and enforces preview scope",
    () =>
      Effect.gen(function* () {
        yield* TestClock.setTime(Date.parse(NOW));
        const dispatchedRef = yield* Ref.make<Array<OrchestrationV2ServerCommand>>([]);
        const gateLogRef = yield* Ref.make<Array<string>>([]);
        const eventPubSub = yield* PubSub.unbounded<OrchestrationV2StoredEvent>();

        const singleQuestionReqId = RuntimeRequestId.make("req-user-input-1");
        const multiQuestionReqId = RuntimeRequestId.make("req-user-input-2");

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
          getThreadRecords: () =>
            Effect.succeed({
              turnItems: [
                {
                  id: TurnItemId.make("ti-q1"),
                  type: "user_input_request",
                  requestId: singleQuestionReqId,
                  questions: [
                    {
                      id: "q-deploy-env",
                      header: "Target environment",
                      question: "Which environment should I deploy to?",
                      required: true,
                      options: [
                        { label: "Staging", description: "Staging cluster" },
                        { label: "Production", description: "Live prod cluster" },
                      ],
                    },
                  ],
                },
                {
                  id: TurnItemId.make("ti-q2"),
                  type: "user_input_request",
                  requestId: multiQuestionReqId,
                  questions: [
                    {
                      id: "q-env",
                      header: "Env",
                      question: "Target env?",
                      required: true,
                      options: [],
                    },
                    {
                      id: "q-region",
                      header: "Region",
                      question: "Target region?",
                      required: true,
                      options: [],
                    },
                  ],
                },
              ],
            }),
        } as unknown as ProjectionStore.ProjectionStoreV2["Service"]);
        const threadMgmtLayer = Layer.succeed(ThreadManagementService.ThreadManagementService, {
          dispatch: (cmd: OrchestrationV2ServerCommand) =>
            Ref.update(dispatchedRef, (list) => [...list, cmd]).pipe(Effect.as({ sequence: 1 })),
        } as unknown as ThreadManagementService.ThreadManagementService["Service"]);
        const browserLayer = Layer.succeed(ServerBrowser.ServerBrowser, {
          findTab: (query: { readonly tabId?: string }) =>
            Effect.succeed(
              query.tabId === TAB_ID
                ? {
                    threadId: THREAD_ID,
                    tabId: TAB_ID,
                    profileId: PROFILE_ID,
                    url: "https://app.example/login",
                    activeHandoffGate: null,
                  }
                : null,
            ),
          beginHandoffGate: (input: { readonly tabId: string; readonly handoffId: string }) =>
            Ref.update(gateLogRef, (l) => [...l, `begin:${input.tabId}:${input.handoffId}`]).pipe(
              Effect.as({
                applied: true,
                threadId: THREAD_ID,
                tabId: input.tabId,
                profileId: PROFILE_ID,
                url: "https://app.example/login",
              }),
            ),
          clearHandoffGate: (input: { readonly tabId: string }) =>
            Ref.update(gateLogRef, (l) => [...l, `clear:${input.tabId}`]).pipe(Effect.as(true)),
          forceReleaseControl: (input: { readonly tabId: string }) =>
            Ref.update(gateLogRef, (l) => [...l, `release:${input.tabId}`]).pipe(Effect.as(true)),
        } as unknown as ServerBrowser.ServerBrowser["Service"]);

        yield* Effect.gen(function* () {
          const sharedDb = yield* AgyDatabase.AgyDatabase;
          const dbProvided = Layer.succeed(AgyDatabase.AgyDatabase, sharedDb);
          const sharedBase = Layer.mergeAll(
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
          const rcLayer = AgyBotRunControlService.layer.pipe(Layer.provide(sharedBase));
          const makeServiceLayer = () =>
            AgyNeedsYouService.layerWithOptions({
              pollIntervalMs: 0,
              deltaCoalesceMs: 0,
            }).pipe(Layer.provideMerge(Layer.mergeAll(sharedBase, rcLayer)));

          yield* Effect.gen(function* () {
            const ny = yield* AgyNeedsYouService.AgyNeedsYouService;
            yield* Effect.yieldNow;
            yield* Effect.yieldNow;

            // 1. user_input questionId preservation + fallback answer mapping to real question.id.
            const emitQuestion = (reqId: RuntimeRequestId) =>
              PubSub.publish(eventPubSub, {
                sequence: 1,
                commandId: null,
                event: {
                  id: EventId.make(`ev-${reqId}`),
                  type: "runtime-request.updated",
                  threadId: THREAD_ID,
                  providerInstanceId: modelSelection.instanceId,
                  occurredAt: NOW_UTC,
                  payload: {
                    id: reqId,
                    nodeId: NodeId.make("node-q"),
                    providerTurnId: null,
                    nativeRequestRef: null,
                    kind: "user_input",
                    status: "pending",
                    responseCapability: {
                      type: "live",
                      providerSessionId: ProviderSessionId.make("psess-q"),
                    },
                    createdAt: NOW_UTC,
                    resolvedAt: null,
                  },
                },
              });

            yield* emitQuestion(singleQuestionReqId);
            yield* emitQuestion(multiQuestionReqId);
            yield* Effect.yieldNow;
            yield* Effect.yieldNow;

            const q1Item = yield* ny.getItem(`req:${singleQuestionReqId}`);
            expect(q1Item?.questionId).toBe("q-deploy-env");

            // Legacy client sending { answer: "Production" } gets mapped to { "q-deploy-env": "Production" }.
            yield* ny.resolve({
              itemId: `req:${singleQuestionReqId}`,
              actionType: "answer",
              answers: { answer: "Production" },
            });
            const lastCmd = (yield* Ref.get(dispatchedRef)).at(-1);
            expect(lastCmd?.type).toBe("runtime-request.respond");
            if (lastCmd?.type === "runtime-request.respond") {
              expect(lastCmd.answers).toEqual({ "q-deploy-env": "Production" });
            }

            // Multi-question request rejects incomplete single-key answers cleanly,
            // AND preserves questionIds across snooze + processTimersNow() auto-reopen!
            const multiFail = yield* Effect.result(
              ny.resolve({
                itemId: `req:${multiQuestionReqId}`,
                actionType: "answer",
                answers: { answer: "Staging" },
              }),
            );
            expect(multiFail._tag).toBe("Failure");

            const snoozedMulti = yield* ny.snooze({
              itemId: `req:${multiQuestionReqId}`,
              durationMinutes: 5,
            });
            expect(snoozedMulti.item.status).toBe("snoozed");
            // Re-snoozing an already-snoozed item must fail cleanly.
            const doubleSnooze = yield* Effect.result(
              ny.snooze({ itemId: `req:${multiQuestionReqId}`, durationMinutes: 5 }),
            );
            expect(doubleSnooze._tag).toBe("Failure");

            yield* TestClock.setTime(Date.parse("2026-12-07T12:06:00.000Z"));
            yield* ny.processTimersNow();
            const reopenedMulti = yield* ny.getItem(`req:${multiQuestionReqId}`);
            expect(reopenedMulti?.status).toBe("open");
            // Verify SQLite payload_json still preserves questionIds after processTimersNow()!
            const persistedMultiRows = yield* sharedDb.sql<{ readonly payload_json: string }>`
              SELECT payload_json FROM agy_needs_you_items WHERE id = ${`req:${multiQuestionReqId}`}
            `;
            expect(JSON.parse(persistedMultiRows[0]!.payload_json).questionIds).toEqual([
              "q-env",
              "q-region",
            ]);
            // Partial single-key answer MUST still fail after snooze auto-reopen!
            const partialAfterAutoReopen = yield* Effect.result(
              ny.resolve({
                itemId: `req:${multiQuestionReqId}`,
                actionType: "answer",
                answers: { "q-env": "Staging" },
              }),
            );
            expect(partialAfterAutoReopen._tag).toBe("Failure");
            yield* TestClock.setTime(Date.parse(NOW));

            // 2. previewTabId-only handoff resolves real profileId via findTab BEFORE acquiring permit.
            const tabOnlyHandoff = yield* ny.requestHumanHandoff({
              botId: BOT_ID,
              threadId: THREAD_ID,
              previewTabId: TAB_ID,
              reason: "login",
              instructions: "Sign in",
            });
            expect(tabOnlyHandoff.browserProfileId).toBe(PROFILE_ID);

            const concurrentAcquired = yield* Ref.make(false);
            const interruptedWaiter = yield* ny
              .requestHumanHandoff({
                botId: BOT_ID,
                threadId: THREAD_ID,
                browserProfileId: PROFILE_ID,
                reason: "2fa",
                instructions: "Interrupted waiter",
              })
              .pipe(
                Effect.tap(() => Ref.set(concurrentAcquired, true)),
                Effect.forkChild,
              );
            const interruptedLockWaiter = yield* ny
              .withBrowserProfileLock(PROFILE_ID, Effect.succeed("locked"))
              .pipe(Effect.forkChild);
            yield* Effect.yieldNow;
            yield* Effect.yieldNow;
            expect(yield* Ref.get(concurrentAcquired)).toBe(false);

            // 3. Interrupting BOTH waiting fibers must NEVER wedge the per-profile lock.
            yield* Fiber.interrupt(interruptedWaiter);
            yield* Fiber.interrupt(interruptedLockWaiter);

            // Release tabOnlyHandoff -> next caller and withBrowserProfileLock acquire immediately!
            yield* ny.resolve({ itemId: tabOnlyHandoff.itemId, actionType: "cancel_handoff" });
            const lockResult = yield* ny.withBrowserProfileLock(
              PROFILE_ID,
              Effect.succeed("acquired-after-interrupt"),
            );
            expect(lockResult).toBe("acquired-after-interrupt");

            // 4. reopen() on dismissed auth_handoff re-acquires permit, re-arms gate, refreshes TTL,
            // and rejects a conflicting reopen while another handoff holds the same profile.
            yield* TestClock.setTime(Date.parse("2026-12-07T12:30:00.000Z"));
            const reopened = yield* ny.reopen({ itemId: tabOnlyHandoff.itemId });
            expect(reopened.item.status).toBe("open");
            expect(reopened.item.expiresAt).toBe("2026-12-07T12:45:00.000Z");

            const conflictItem = yield* ny.upsertItem({
              id: "custom-handoff-conflict",
              kind: "auth_handoff",
              source: "bot",
              priority: "critical",
              status: "dismissed",
              botId: BOT_ID,
              threadId: THREAD_ID,
              title: "Conflicting handoff",
              summary: "Another handoff",
              authHandoff: {
                handoffId: "handoff:conflict",
                reason: "login",
                url: "https://app.example/login",
                previewTabId: TAB_ID,
                browserProfileId: PROFILE_ID,
                instructions: "Conflicting",
              },
            });
            const conflictReopen = yield* Effect.result(ny.reopen({ itemId: conflictItem.id }));
            expect(conflictReopen._tag).toBe("Failure");

            // 4b. snooze() rejects non-open items and unsnooze() rejects non-snoozed items (including dismissed auth_handoff).
            const unsnoozeDismissedHandoff = yield* Effect.result(
              ny.unsnooze({ itemId: conflictItem.id }),
            );
            expect(unsnoozeDismissedHandoff._tag).toBe("Failure");
            expect((yield* ny.getItem(conflictItem.id))?.status).toBe("dismissed");

            const snoozeDismissedHandoff = yield* Effect.result(
              ny.snooze({ itemId: conflictItem.id, durationMinutes: 10 }),
            );
            expect(snoozeDismissedHandoff._tag).toBe("Failure");
            const unsnoozeOpenHandoff = yield* Effect.result(
              ny.unsnooze({ itemId: reopened.item.id }),
            );
            expect(unsnoozeOpenHandoff._tag).toBe("Failure");

            // Valid snooze -> unsnooze on an active auth_handoff keeps non-null expiresAt and re-arms gate.
            const snoozedHandoff = yield* ny.snooze({
              itemId: reopened.item.id,
              durationMinutes: 5,
            });
            expect(snoozedHandoff.item.status).toBe("snoozed");
            expect(snoozedHandoff.item.expiresAt).not.toBeNull();
            const unsnoozedHandoff = yield* ny.unsnooze({ itemId: reopened.item.id });
            expect(unsnoozedHandoff.item.status).toBe("open");
            expect(unsnoozedHandoff.item.expiresAt).not.toBeNull();

            // 5. RpcAuthorization rejects dismiss/reopen/snooze/unsnooze/resolve(dismiss) on auth_handoff and
            // workflow.replay when caller lacks AuthPreviewOperateScope, while allowing normal lifecycle actions.
            const normalAlert = yield* ny.upsertItem({
              kind: "failure_alert",
              source: "bot",
              priority: "high",
              botId: BOT_ID,
              threadId: THREAD_ID,
              title: "Normal alert",
              summary: "Dismissible without preview scope",
            });
            const testedTags = [
              AGY_BOTS_V2_WS_METHODS.workflowReplay,
              AGY_BOTS_V2_WS_METHODS.needsYouDismiss,
              AGY_BOTS_V2_WS_METHODS.needsYouResolve,
              AGY_BOTS_V2_WS_METHODS.needsYouReopen,
              AGY_BOTS_V2_WS_METHODS.needsYouSnooze,
              AGY_BOTS_V2_WS_METHODS.needsYouUnsnooze,
            ] as const;
            const rpcGroup = WsRpcGroup.omit(
              ...[...WsRpcGroup.requests.keys()].filter(
                (
                  tag,
                ): tag is Exclude<
                  keyof typeof RpcAuthorization.RPC_REQUIRED_SCOPES,
                  (typeof testedTags)[number]
                > => !(testedTags as ReadonlyArray<string>).includes(tag),
              ),
            );
            const rpcHandlers = Layer.mergeAll(
              rpcGroup.toLayerHandler(AGY_BOTS_V2_WS_METHODS.workflowReplay, () =>
                Effect.succeed({
                  runId: "r1",
                  status: "completed" as const,
                  completedSteps: 0,
                  totalSteps: 0,
                  stepResults: [],
                }),
              ),
              rpcGroup.toLayerHandler(AGY_BOTS_V2_WS_METHODS.needsYouDismiss, (input) =>
                ny.dismiss(input).pipe(Effect.orDie),
              ),
              rpcGroup.toLayerHandler(AGY_BOTS_V2_WS_METHODS.needsYouResolve, (input) =>
                ny.resolve(input).pipe(Effect.orDie),
              ),
              rpcGroup.toLayerHandler(AGY_BOTS_V2_WS_METHODS.needsYouReopen, (input) =>
                ny.reopen(input).pipe(Effect.orDie),
              ),
              rpcGroup.toLayerHandler(AGY_BOTS_V2_WS_METHODS.needsYouSnooze, (input) =>
                ny.snooze(input).pipe(Effect.orDie),
              ),
              rpcGroup.toLayerHandler(AGY_BOTS_V2_WS_METHODS.needsYouUnsnooze, (input) =>
                ny.unsnooze(input).pipe(Effect.orDie),
              ),
            );
            const limitedClient = yield* RpcTest.makeClient(rpcGroup).pipe(
              Effect.provide(
                Layer.merge(rpcHandlers, RpcAuthorization.layer([AuthOrchestrationOperateScope])),
              ),
            );
            expect(
              yield* limitedClient[AGY_BOTS_V2_WS_METHODS.workflowReplay]({
                botId: BOT_ID,
                playbookSlug: "portal",
              }).pipe(Effect.flip),
            ).toMatchObject({
              _tag: "EnvironmentAuthorizationError",
              requiredPermission: AuthPreviewOperateScope,
            });
            expect(
              yield* limitedClient[AGY_BOTS_V2_WS_METHODS.needsYouDismiss]({
                itemId: reopened.item.id,
              }).pipe(Effect.flip),
            ).toMatchObject({
              _tag: "EnvironmentAuthorizationError",
              requiredPermission: AuthPreviewOperateScope,
            });
            expect(
              yield* limitedClient[AGY_BOTS_V2_WS_METHODS.needsYouResolve]({
                itemId: reopened.item.id,
                actionType: "dismiss",
              }).pipe(Effect.flip),
            ).toMatchObject({
              _tag: "EnvironmentAuthorizationError",
              requiredPermission: AuthPreviewOperateScope,
            });
            for (const actionType of ["retry", "redirect"] as const) {
              expect(
                yield* limitedClient[AGY_BOTS_V2_WS_METHODS.needsYouResolve]({
                  itemId: reopened.item.id,
                  actionType,
                  ...(actionType === "redirect" ? { instruction: "skip" } : {}),
                }).pipe(Effect.flip),
              ).toMatchObject({
                _tag: "EnvironmentAuthorizationError",
                requiredPermission: AuthPreviewOperateScope,
              });
              const serviceErr = yield* ny
                .resolve({
                  itemId: reopened.item.id,
                  actionType,
                  ...(actionType === "redirect" ? { instruction: "skip" } : {}),
                })
                .pipe(Effect.flip);
              expect(serviceErr._tag).toBe("AgyNeedsYouError");
            }
            const staleTakeoverErr = yield* ny
              .resolve({
                itemId: conflictItem.id,
                actionType: "open_browser_takeover",
              })
              .pipe(Effect.flip);
            expect(staleTakeoverErr._tag).toBe("AgyNeedsYouError");
            expect(
              yield* limitedClient[AGY_BOTS_V2_WS_METHODS.needsYouReopen]({
                itemId: conflictItem.id,
              }).pipe(Effect.flip),
            ).toMatchObject({
              _tag: "EnvironmentAuthorizationError",
              requiredPermission: AuthPreviewOperateScope,
            });
            expect(
              yield* limitedClient[AGY_BOTS_V2_WS_METHODS.needsYouSnooze]({
                itemId: reopened.item.id,
                durationMinutes: 10,
              }).pipe(Effect.flip),
            ).toMatchObject({
              _tag: "EnvironmentAuthorizationError",
              requiredPermission: AuthPreviewOperateScope,
            });
            expect(
              yield* limitedClient[AGY_BOTS_V2_WS_METHODS.needsYouUnsnooze]({
                itemId: conflictItem.id,
              }).pipe(Effect.flip),
            ).toMatchObject({
              _tag: "EnvironmentAuthorizationError",
              requiredPermission: AuthPreviewOperateScope,
            });
            // Non-auth_handoff snooze/unsnooze/dismiss still succeed with AuthOrchestrationOperateScope alone.
            const snoozedNormal = yield* limitedClient[AGY_BOTS_V2_WS_METHODS.needsYouSnooze]({
              itemId: normalAlert.id,
              durationMinutes: 10,
            });
            expect(snoozedNormal.item.status).toBe("snoozed");
            const unsnoozedNormal = yield* limitedClient[AGY_BOTS_V2_WS_METHODS.needsYouUnsnooze]({
              itemId: normalAlert.id,
            });
            expect(unsnoozedNormal.item.status).toBe("open");
            const dismissedNormal = yield* limitedClient[AGY_BOTS_V2_WS_METHODS.needsYouDismiss]({
              itemId: normalAlert.id,
            });
            expect(dismissedNormal.item.status).toBe("dismissed");

            // 6. Seed a second open auth_handoff row in SQLite for the SAME profile to test restart recovery.
            yield* sharedDb.sql`
              UPDATE agy_needs_you_items
              SET status = 'open', updated_at = '2026-12-07T12:35:00.000Z', expires_at = '2026-12-07T12:55:00.000Z'
              WHERE id = ${conflictItem.id}
            `;
          }).pipe(Effect.provide(makeServiceLayer()), Effect.scoped);

          // Restarting AgyNeedsYouService with 2 open auth_handoff rows sharing PROFILE_ID must NOT deadlock!
          yield* Effect.gen(function* () {
            const nyRestarted = yield* AgyNeedsYouService.AgyNeedsYouService;
            const active = yield* nyRestarted.listItems();
            const openHandoffs = active.filter(
              (item) => item.kind === "auth_handoff" && item.status === "open",
            );
            expect(openHandoffs).toHaveLength(1);
            expect(openHandoffs[0]?.id).toBe("custom-handoff-conflict");
            const superseded = yield* nyRestarted.getItem(
              (yield* nyRestarted.listItems({ includeHistory: true })).find(
                (i) => i.kind === "auth_handoff" && i.id !== "custom-handoff-conflict",
              )!.id,
            );
            expect(superseded?.status).toBe("dismissed");
            // Terminal auth_handoff items must reject resume_after_auth & cancel_handoff without flipping status.
            const resumeClosedErr = yield* nyRestarted
              .resolve({ itemId: superseded!.id, actionType: "resume_after_auth" })
              .pipe(Effect.flip);
            expect(resumeClosedErr._tag).toBe("AgyNeedsYouError");
            const cancelClosedErr = yield* nyRestarted
              .resolve({ itemId: superseded!.id, actionType: "cancel_handoff" })
              .pipe(Effect.flip);
            expect(cancelClosedErr._tag).toBe("AgyNeedsYouError");
            expect((yield* nyRestarted.getItem(superseded!.id))?.status).toBe("dismissed");
          }).pipe(Effect.provide(makeServiceLayer()), Effect.scoped);
        }).pipe(Effect.provide(dbLayer));
      }),
  );

  it.effect(
    "resolves stateless Swarm Needs You actions (extend_budget_resume, redirect, switch_fallback_model) via AgySwarm and skips auth resource release when dismissing terminal items",
    () =>
      Effect.gen(function* () {
        const budgetUpdates: Array<AgySwarm.UpdateBudgetsInput> = [];
        const resumed: Array<AgySwarm.ResumeInput> = [];
        const redirected: Array<AgySwarm.RedirectInput> = [];
        const modelSwitched: Array<AgySwarm.SetModelInput> = [];
        let clearGateCalls = 0;

        const workerThreadId = ThreadId.make("thread:swarm-worker-ny");
        const coordThreadId = ThreadId.make("thread:swarm-coord-ny");
        const memberName = "builder" as import("@t3tools/contracts").AgySwarmMemberName;

        const fakeSwarm = {
          snapshot: () =>
            Effect.succeed({
              id: "swarm-ny-1",
              kind: "swarm",
              title: "Swarm NY",
              coordinatorThreadId: coordThreadId,
              createdAt: NOW,
              doneAt: null,
              plan: {
                goal: { title: "Ship", line: "M4" },
                tasks: {},
                threads: [],
                budgets: {
                  swarm: {
                    maxTokensPerRun: 100_000,
                    maxTurnsPerRun: 20,
                    maxDurationSec: 600,
                    maxDailyTokens: null,
                    maxDailySpendUsd: null,
                    warningThresholdPct: 80,
                    onExceed: "pause_and_ask" as const,
                  },
                  defaultWorker: {
                    maxTokensPerRun: 40_000,
                    maxTurnsPerRun: 10,
                    maxDurationSec: 300,
                    maxDailyTokens: null,
                    maxDailySpendUsd: null,
                    warningThresholdPct: 80,
                    onExceed: "pause_and_ask" as const,
                  },
                },
              },
              channels: [{ name: "main", topic: "", createdBy: "coordinator", archived: false }],
              members: [
                {
                  name: "builder",
                  threadId: workerThreadId,
                  role: "worker" as const,
                  addedBy: "coordinator",
                  instanceId: "claudeAgent",
                  model: "claudeAgent/claude-sonnet-4-6",
                  workspace: "worktree" as const,
                  channels: ["main"],
                  brief: "build",
                  createdAt: NOW,
                  killedAt: null,
                  lastReadSeq: 0,
                  lastPostSeq: null,
                  state: "waiting" as const,
                  activity: null,
                  fallbackModels: [
                    {
                      selection: {
                        instanceId: ProviderInstanceId.make("claudeAgent"),
                        model: "claude-sonnet-4-6",
                      },
                      triggerOn: ["usage_limit" as const],
                    },
                    {
                      selection: {
                        instanceId: ProviderInstanceId.make("codex"),
                        model: "gpt-5.4",
                      },
                      triggerOn: ["usage_limit" as const],
                    },
                  ],
                },
              ],
              posts: [],
              head: 0,
            }),
          userUpdateBudgets: (_tid: ThreadId, input: AgySwarm.UpdateBudgetsInput) => {
            budgetUpdates.push(input);
            return Effect.succeed("updated");
          },
          userResume: (_tid: ThreadId, input: AgySwarm.ResumeInput) => {
            resumed.push(input);
            return Effect.succeed("resumed");
          },
          userRedirect: (_tid: ThreadId, input: AgySwarm.RedirectInput) => {
            redirected.push(input);
            return Effect.succeed("redirected");
          },
          userSetModel: (_tid: ThreadId, input: AgySwarm.SetModelInput) => {
            modelSwitched.push(input);
            return Effect.succeed("switched");
          },
        } as unknown as AgySwarm.AgySwarmShape;

        const dbLayer = AgyDatabase.layerMemory.pipe(Layer.provide(NodeServices.layer));
        const profilesLayer = AgyBotProfileService.layer.pipe(Layer.provide(dbLayer));
        const auditLayer = AgyBotAuditService.layer.pipe(
          Layer.provide(Layer.merge(dbLayer, NodeCrypto.layer)),
        );
        const baseDeps = Layer.mergeAll(
          dbLayer,
          profilesLayer,
          auditLayer,
          NodeCrypto.layer,
          NodeServices.layer,
          Layer.succeed(AgySwarm.AgySwarm, fakeSwarm),
          Layer.succeed(BotService.BotService, {
            threadOwner: () => Effect.succeed(null),
          } as unknown as BotService.BotService["Service"]),
          Layer.succeed(BotStore.BotStore, {
            getBot: () => Effect.succeed(null),
          } as unknown as BotStore.BotStore["Service"]),
          Layer.succeed(ProjectionStore.ProjectionStoreV2, {
            getThreadShell: () => Effect.succeed(null),
            getThreadRecords: () => Effect.succeed({ turnItems: [] }),
          } as unknown as ProjectionStore.ProjectionStoreV2["Service"]),
          Layer.succeed(ThreadManagementService.ThreadManagementService, {
            dispatch: () => Effect.succeed({ sequence: 1 }),
          } as unknown as ThreadManagementService.ThreadManagementService["Service"]),
          Layer.succeed(EventSink.EventSinkV2, {
            stream: () => Stream.empty,
          } as unknown as EventSink.EventSinkV2["Service"]),
          Layer.succeed(ServerBrowser.ServerBrowser, {
            beginHandoffGate: (input: {
              readonly tabId: PreviewTabId;
              readonly threadId?: ThreadId | null;
            }) =>
              Effect.succeed({
                applied: true,
                threadId: input.threadId ?? null,
                tabId: input.tabId,
                profileId: PROFILE_ID,
                url: "https://example.com",
              }),
            clearHandoffGate: () =>
              Effect.sync(() => {
                clearGateCalls += 1;
                return true;
              }),
            forceReleaseControl: () => Effect.succeed(true),
          } as unknown as ServerBrowser.ServerBrowser["Service"]),
        );

        const nyLayer = AgyNeedsYouService.layerWithOptions({
          pollIntervalMs: 60_000,
          deltaCoalesceMs: 10,
        }).pipe(Layer.provideMerge(baseDeps));

        yield* Effect.gen(function* () {
          const ny = yield* AgyNeedsYouService.AgyNeedsYouService;

          // 1. extend_budget_resume on stateless swarm item (botId: null)
          const budgetItem = yield* ny.upsertItem({
            id: "swarm-budget:swarm-ny-1:builder",
            kind: "failure_alert",
            source: "swarm",
            priority: "critical",
            swarmId: "swarm-ny-1",
            memberName,
            threadId: workerThreadId,
            title: "Swarm budget exceeded (builder)",
            summary: "Exceeded 40,000 tokens",
          });
          const extended = yield* ny.resolve({
            itemId: budgetItem.id,
            actionType: "extend_budget_resume",
          });
          expect(extended.resolved).toBe(true);
          expect(budgetUpdates).toHaveLength(1);
          expect(budgetUpdates[0]?.resetExceeded).toBe(true);
          expect(budgetUpdates[0]?.memberBudgets?.builder?.maxTokensPerRun).toBe(90_000);
          expect(resumed).toHaveLength(1);
          expect(resumed[0]?.name).toBe("builder");

          // 2. redirect on stateless swarm item (botId: null)
          const loopItem = yield* ny.upsertItem({
            id: "swarm-loop:swarm-ny-1:builder:tool",
            kind: "failure_alert",
            source: "swarm",
            priority: "high",
            swarmId: "swarm-ny-1",
            memberName,
            threadId: workerThreadId,
            title: "Swarm worker stuck",
            summary: "3 identical failures",
          });
          const redir = yield* ny.resolve({
            itemId: loopItem.id,
            actionType: "redirect",
            instruction: "Switch approach and read the schema first",
          });
          expect(redir.resolved).toBe(true);
          expect(redirected).toEqual([
            { name: "builder", instruction: "Switch approach and read the schema first" },
          ]);

          // 3. switch_fallback_model on stateless swarm item routes through AgySwarm.userSetModel
          const failoverItem = yield* ny.upsertItem({
            id: "swarm-failover:swarm-ny-1:builder:usage_limit",
            kind: "failure_alert",
            source: "swarm",
            priority: "high",
            swarmId: "swarm-ny-1",
            memberName,
            threadId: workerThreadId,
            title: "Swarm @builder hit usage limit",
            summary: "Quota exceeded",
          });
          const switched = yield* ny.resolve({
            itemId: failoverItem.id,
            actionType: "switch_fallback_model",
          });
          expect(switched.resolved).toBe(true);
          expect(modelSwitched).toEqual([
            {
              name: "builder",
              model: "codex/gpt-5.4",
              stopIfWorking: true,
              resume: true,
            },
          ]);

          // 3b. switch_fallback_model extracts reasoningEffort from array-form ProviderOptionSelections
          const arrayEffortItem = yield* ny.upsertItem({
            id: "swarm-failover:swarm-ny-1:builder:array_effort",
            kind: "failure_alert",
            source: "swarm",
            priority: "high",
            swarmId: "swarm-ny-1",
            memberName,
            threadId: workerThreadId,
            title: "Swarm @builder hit usage limit with effort",
            summary: "Quota exceeded",
          });
          const switchedWithEffort = yield* ny.resolve({
            itemId: arrayEffortItem.id,
            actionType: "switch_fallback_model",
            modelSelection: {
              instanceId: ProviderInstanceId.make("codex"),
              model: "gpt-5.4",
              options: [{ id: "reasoningEffort", value: "high" }],
            },
          });
          expect(switchedWithEffort.resolved).toBe(true);
          expect(modelSwitched.at(-1)).toEqual({
            name: "builder",
            model: "codex/gpt-5.4",
            reasoningEffort: "high",
            stopIfWorking: true,
            resume: true,
          });

          // 4. [R5-NB1] Dismissing an already-terminal auth_handoff skips releaseAuthHandoffResources
          const handoff = yield* ny.requestHumanHandoff({
            botId: null,
            swarmId: "swarm-ny-1",
            threadId: workerThreadId,
            previewTabId: TAB_ID,
            browserProfileId: PROFILE_ID,
            reason: "captcha",
            url: "https://example.com",
            instructions: "Solve captcha",
          });
          yield* ny.dismiss({ itemId: handoff.itemId });
          const callsAfterFirstDismiss = clearGateCalls;
          expect(callsAfterFirstDismiss).toBe(1);
          yield* ny.dismiss({ itemId: handoff.itemId });
          expect(clearGateCalls).toBe(callsAfterFirstDismiss);
        }).pipe(Effect.provide(nyLayer), Effect.scoped);
      }),
  );

  it.effect(
    "resolves apply_learnings by writing selected memories and playbooks through real services",
    () =>
      Effect.gen(function* () {
        yield* TestClock.setTime(Date.parse(NOW));
        const savedPlaybooks: Array<{
          readonly botId: BotId;
          readonly slug: string;
          readonly title: string;
        }> = [];
        const consolidationUpdates: Array<{
          readonly swarmId: string;
          readonly pendingConsolidationId: string | null | undefined;
          readonly latestConsolidationId: string | null | undefined;
        }> = [];

        const dbLayer = AgyDatabase.layerMemory;
        const botStoreLayer = Layer.succeed(BotStore.BotStore, {
          getBot: (id: BotId) => Effect.succeed(id === BOT_ID ? botRecord : null),
        } as unknown as BotStore.BotStore["Service"]);
        const dbDeps = Layer.mergeAll(dbLayer, NodeCrypto.layer, botStoreLayer);
        const botMemoryLayer = Layer.succeed(BotMemoryService.BotMemoryService, {
          listPlaybooks: () => Effect.succeed([]),
          savePlaybook: (
            bot: BotRecord,
            input: {
              readonly slug: string;
              readonly title: string;
              readonly description: string | null;
              readonly content: string;
            },
          ) =>
            Effect.sync(() => {
              savedPlaybooks.push({
                botId: bot.id,
                slug: input.slug,
                title: input.title,
              });
              return {
                slug: input.slug,
                title: input.title,
                description: input.description,
                content: input.content,
                path: `playbooks/${input.slug}.md`,
                updatedAt: NOW,
              };
            }),
        } as unknown as BotMemoryService.BotMemoryService["Service"]);

        const structuredMemoryLayer = AgyBotStructuredMemoryService.layer.pipe(
          Layer.provide(dbDeps),
        );
        const playbookVersionLayer = AgyPlaybookVersionService.layer.pipe(
          Layer.provide(Layer.mergeAll(dbDeps, botMemoryLayer)),
        );
        const profileLayer = AgyBotProfileService.layer.pipe(Layer.provide(dbLayer));
        const auditLayer = AgyBotAuditService.layer.pipe(Layer.provide(dbDeps));
        const baseDeps = Layer.mergeAll(
          dbLayer,
          NodeCrypto.layer,
          NodeServices.layer,
          botStoreLayer,
          profileLayer,
          auditLayer,
          structuredMemoryLayer,
          playbookVersionLayer,
          Layer.succeed(BotService.BotService, {
            get: ({ id }: { readonly id: BotId }) =>
              Effect.succeed(id === BOT_ID ? botRecord : null),
            threadOwner: () => Effect.succeed(null),
          } as unknown as BotService.BotService["Service"]),
          Layer.succeed(AgySwarm.AgySwarm, {
            setConsolidationStateBySwarmId: (
              swarmId: string,
              update: {
                readonly pendingConsolidationId?: string | null;
                readonly latestConsolidationId?: string | null;
              },
            ) =>
              Effect.sync(() => {
                consolidationUpdates.push({
                  swarmId,
                  pendingConsolidationId: update.pendingConsolidationId,
                  latestConsolidationId: update.latestConsolidationId,
                });
              }),
          } as unknown as AgySwarm.AgySwarm["Service"]),
          Layer.succeed(ProjectionStore.ProjectionStoreV2, {
            getThreadShell: () => Effect.succeed(null),
            getThreadRecords: () => Effect.succeed({ turnItems: [] }),
          } as unknown as ProjectionStore.ProjectionStoreV2["Service"]),
          Layer.succeed(ThreadManagementService.ThreadManagementService, {
            dispatch: () => Effect.succeed({ sequence: 1 }),
          } as unknown as ThreadManagementService.ThreadManagementService["Service"]),
          Layer.succeed(EventSink.EventSinkV2, {
            stream: () => Stream.empty,
          } as unknown as EventSink.EventSinkV2["Service"]),
          Layer.succeed(ServerBrowser.ServerBrowser, {
            beginHandoffGate: () => Effect.succeed(null),
            clearHandoffGate: () => Effect.succeed(true),
            forceReleaseControl: () => Effect.succeed(true),
          } as unknown as ServerBrowser.ServerBrowser["Service"]),
        );
        const rcLayer = AgyBotRunControlService.layer.pipe(Layer.provide(baseDeps));
        const nyLayer = AgyNeedsYouService.layerWithOptions({
          pollIntervalMs: 60_000,
          deltaCoalesceMs: 10,
        }).pipe(Layer.provideMerge(Layer.mergeAll(baseDeps, rcLayer)));

        yield* Effect.gen(function* () {
          const db = yield* AgyDatabase.AgyDatabase;
          const ny = yield* AgyNeedsYouService.AgyNeedsYouService;
          const structuredMemory =
            yield* AgyBotStructuredMemoryService.AgyBotStructuredMemoryService;
          const playbookVersions = yield* AgyPlaybookVersionService.AgyPlaybookVersionService;

          const proposal: AgySwarmConsolidationProposal = {
            id: "consol-ny-real-1",
            swarmId: "swarm-ny-real-1",
            swarmTitle: "Incident response",
            status: "pending",
            generatedAt: NOW,
            appliedAt: null,
            targets: [
              {
                botId: BOT_ID,
                botName: botRecord.name,
                proposedMemories: [
                  {
                    tempId: "mem-selected",
                    category: "learned_fact",
                    title: "Retry pool saturation fix",
                    content: "Keep connection pool capped at 24 under burst load.",
                    pinned: true,
                    tags: ["swarm", "ops"],
                    selected: true,
                  },
                  {
                    tempId: "mem-skipped",
                    category: "learned_fact",
                    title: "Unselected noisy note",
                    content: "Should not be persisted.",
                    pinned: false,
                    tags: [],
                    selected: false,
                  },
                ],
                proposedPlaybooks: [
                  {
                    tempId: "pb-selected",
                    slug: "pool-drain-check",
                    title: "Pool Drain Check",
                    description: "Verify pool metrics before restart",
                    content: "1. Check active sockets\n2. Drain gracefully",
                    selected: true,
                  },
                ],
                artifactPaths: [],
              },
            ],
          };
          yield* saveConsolidationProposal(db, proposal);

          const reviewCard = yield* ny.upsertItem({
            id: "swarm-consolidation:consol-ny-real-1",
            kind: "deliverable_review",
            source: "swarm",
            priority: "normal",
            botId: BOT_ID,
            swarmId: "swarm-ny-real-1",
            title: "Apply learnings from Incident response",
            summary: "1 memory and 1 playbook proposed",
            deliverableRef: {
              consolidationId: "consol-ny-real-1",
            },
          });

          const resolved = yield* ny.resolve({
            itemId: reviewCard.id,
            actionType: "apply_learnings",
          });
          expect(resolved.resolved).toBe(true);
          expect(resolved.item.status).toBe("resolved");

          const storedMemories = yield* structuredMemory.query({ botId: BOT_ID });
          expect(storedMemories.entries.map((m) => m.title)).toEqual(["Retry pool saturation fix"]);
          expect(storedMemories.entries[0]?.source).toBe("swarm_distill");
          expect(storedMemories.entries[0]?.pinned).toBe(true);

          const storedPlaybooks = yield* playbookVersions.versions({
            botId: BOT_ID,
            playbookSlug: "pool-drain-check",
          });
          expect(storedPlaybooks.versions).toHaveLength(1);
          expect(storedPlaybooks.versions[0]?.createdBy).toBe("swarm_distill");
          expect(savedPlaybooks).toEqual([
            { botId: BOT_ID, slug: "pool-drain-check", title: "Pool Drain Check" },
          ]);

          const persistedProposal = yield* loadConsolidationProposalById(db, "consol-ny-real-1");
          expect(persistedProposal?.proposal.status).toBe("applied");
          expect(consolidationUpdates).toEqual([
            {
              swarmId: "swarm-ny-real-1",
              pendingConsolidationId: null,
              latestConsolidationId: "consol-ny-real-1",
            },
          ]);
        }).pipe(Effect.provide(nyLayer), Effect.scoped);
      }),
  );

  it.effect(
    "backfills threadId from findTab on tab-only auth handoffs and respects edited/deselected targets on apply_learnings",
    () =>
      Effect.gen(function* () {
        yield* TestClock.setTime(Date.parse(NOW));
        const dbLayer = AgyDatabase.layerMemory.pipe(Layer.provide(NodeServices.layer));
        const VICTIM_BOT_ID = BotId.make("bot-ny-unrelated-victim");
        const victimBotRecord: BotRecord = {
          ...botRecord,
          id: VICTIM_BOT_ID,
          name: "Unrelated Victim Bot",
        };
        const botStoreLayer = Layer.succeed(BotStore.BotStore, {
          getBot: (id: BotId) =>
            Effect.succeed(
              id === BOT_ID ? botRecord : id === VICTIM_BOT_ID ? victimBotRecord : null,
            ),
          listBots: () => Effect.succeed([botRecord, victimBotRecord]),
          upsertBot: () => Effect.succeed(botRecord),
        } as unknown as BotStore.BotStore["Service"]);
        const botServiceLayer = Layer.succeed(BotService.BotService, {
          get: ({ id }: { id: BotId }) =>
            Effect.succeed(
              id === BOT_ID ? botRecord : id === VICTIM_BOT_ID ? victimBotRecord : null,
            ),
          threadOwner: () => Effect.succeed(botRecord),
          list: () => Effect.succeed([botRecord, victimBotRecord]),
          listActive: () => Effect.succeed([botRecord, victimBotRecord]),
        } as unknown as BotService.BotService["Service"]);
        const botMemoryLayer = Layer.succeed(BotMemoryService.BotMemoryService, {
          listPlaybooks: () => Effect.succeed([]),
          savePlaybook: () => Effect.void,
        } as unknown as BotMemoryService.BotMemoryService["Service"]);
        const structuredMemoryLayer = AgyBotStructuredMemoryService.layer.pipe(
          Layer.provide(Layer.mergeAll(dbLayer, botStoreLayer, NodeCrypto.layer)),
        );
        const playbookVersionsLayer = AgyPlaybookVersionService.layer.pipe(
          Layer.provide(Layer.mergeAll(dbLayer, botStoreLayer, botMemoryLayer, NodeCrypto.layer)),
        );
        const baseDeps = Layer.mergeAll(
          NodeCrypto.layer,
          dbLayer,
          botStoreLayer,
          botServiceLayer,
          structuredMemoryLayer,
          playbookVersionsLayer,
          Layer.succeed(AgyBotAuditService.AgyBotAuditService, {
            record: () => Effect.void,
          } as unknown as AgyBotAuditService.AgyBotAuditService["Service"]),
          Layer.succeed(AgyBotProfileService.AgyBotProfileService, {
            get: () => Effect.succeed(null),
          } as unknown as AgyBotProfileService.AgyBotProfileService["Service"]),
          Layer.succeed(ProjectionStore.ProjectionStoreV2, {
            getThreadShell: () => Effect.succeed(null),
            getThreadRecords: () => Effect.succeed(null),
            getRuntimeRequests: () => Effect.succeed([]),
          } as unknown as ProjectionStore.ProjectionStoreV2["Service"]),
          Layer.succeed(ThreadManagementService.ThreadManagementService, {
            dispatch: () => Effect.void,
          } as unknown as ThreadManagementService.ThreadManagementService["Service"]),
          Layer.succeed(EventSink.EventSinkV2, {
            stream: () => Stream.empty,
          } as unknown as EventSink.EventSinkV2["Service"]),
          Layer.succeed(ServerBrowser.ServerBrowser, {
            findTab: (input: { readonly tabId?: string | undefined }) =>
              Effect.succeed(
                input.tabId === TAB_ID
                  ? {
                      threadId: THREAD_ID,
                      tabId: TAB_ID,
                      profileId: PROFILE_ID,
                      url: "https://accounts.example.com/2fa",
                      activeHandoffGate: null,
                    }
                  : null,
              ),
            beginHandoffGate: () =>
              Effect.succeed({
                applied: true,
                profileId: PROFILE_ID,
                url: "https://accounts.example.com/2fa",
              }),
            clearHandoffGate: () => Effect.succeed(true),
            forceReleaseControl: () => Effect.succeed(true),
          } as unknown as ServerBrowser.ServerBrowser["Service"]),
        );
        const rcLayer = AgyBotRunControlService.layer.pipe(Layer.provide(baseDeps));
        const nyLayer = AgyNeedsYouService.layerWithOptions({
          pollIntervalMs: 60_000,
          deltaCoalesceMs: 10,
        }).pipe(Layer.provideMerge(Layer.mergeAll(baseDeps, rcLayer)));

        yield* Effect.gen(function* () {
          const db = yield* AgyDatabase.AgyDatabase;
          const ny = yield* AgyNeedsYouService.AgyNeedsYouService;
          const structuredMemory =
            yield* AgyBotStructuredMemoryService.AgyBotStructuredMemoryService;

          // 1. Tab-only auth handoff (threadId: null) backfills resolvedThreadId from findTab.
          const handoff = yield* ny.requestHumanHandoff({
            botId: BOT_ID,
            threadId: null,
            previewTabId: TAB_ID,
            reason: "2fa",
            instructions: "Complete 2FA challenge",
          });
          const listed = yield* ny.listItems();
          const createdHandoff = listed.find((entry) => entry.id === handoff.itemId);
          expect(createdHandoff?.threadId).toBe(THREAD_ID);
          expect(createdHandoff?.authHandoff?.previewTabId).toBe(TAB_ID);

          // 2. apply_learnings honors payload.targets and NEVER writes unchecked "DO NOT WRITE ME".
          const proposal: AgySwarmConsolidationProposal = {
            id: "consol-ny-targets-1",
            swarmId: "swarm-ny-targets-1",
            swarmTitle: "Selective consolidation",
            status: "pending",
            generatedAt: NOW,
            appliedAt: null,
            targets: [
              {
                botId: BOT_ID,
                botName: botRecord.name,
                proposedMemories: [
                  {
                    tempId: "mem-forbidden",
                    category: "learned_fact",
                    title: "DO NOT WRITE ME",
                    content: "Must never be persisted once unchecked.",
                    pinned: false,
                    tags: ["blocked"],
                    selected: true,
                  },
                  {
                    tempId: "mem-keep",
                    category: "learned_fact",
                    title: "Original keep title",
                    content: "Original keep content",
                    pinned: false,
                    tags: ["keep"],
                    selected: true,
                  },
                ],
                proposedPlaybooks: [],
                artifactPaths: [],
              },
            ],
          };
          yield* saveConsolidationProposal(db, proposal);

          const reviewCard = yield* ny.upsertItem({
            id: "swarm-consolidation:consol-ny-targets-1",
            kind: "deliverable_review",
            source: "swarm",
            priority: "normal",
            botId: BOT_ID,
            swarmId: "swarm-ny-targets-1",
            title: "Apply learnings from Selective consolidation",
            summary: "2 memories proposed",
            deliverableRef: {
              consolidationId: "consol-ny-targets-1",
            },
          });

          // Mismatched proposalId in payload is rejected instead of applying a stale proposal.
          const mismatch = yield* Effect.result(
            ny.resolve({
              itemId: reviewCard.id,
              actionType: "apply_learnings",
              payload: { proposalId: "consol-other-stale" },
            }),
          );
          expect(mismatch._tag).toBe("Failure");

          // Mismatched proposalId on dismiss is rejected without dismissing proposal or card.
          const dismissMismatch = yield* Effect.result(
            ny.resolve({
              itemId: reviewCard.id,
              actionType: "dismiss",
              payload: { proposalId: "consol-other-stale", dismiss: true },
            }),
          );
          expect(dismissMismatch._tag).toBe("Failure");

          // Empty targets: [] is rejected instead of wiping proposal targets and marking applied.
          const emptyTargets = yield* Effect.result(
            ny.resolve({
              itemId: reviewCard.id,
              actionType: "apply_learnings",
              payload: {
                proposalId: "consol-ny-targets-1",
                targets: [],
              },
            }),
          );
          expect(emptyTargets._tag).toBe("Failure");

          // Arbitrary cross-bot target injection into an unrelated active bot is rejected.
          const crossBotInjection = yield* Effect.result(
            ny.resolve({
              itemId: reviewCard.id,
              actionType: "apply_learnings",
              payload: {
                proposalId: "consol-ny-targets-1",
                targets: [
                  {
                    botId: VICTIM_BOT_ID,
                    memories: [
                      {
                        tempId: "mem-injected",
                        category: "learned_fact",
                        title: "INJECTED INTO UNRELATED BOT",
                        content: "Should never be written to an unrelated bot.",
                        pinned: true,
                        tags: ["exploit"],
                        selected: true,
                      },
                    ],
                    playbooks: [],
                  },
                ],
              },
            }),
          );
          expect(crossBotInjection._tag).toBe("Failure");
          const victimMemories = yield* structuredMemory.query({ botId: VICTIM_BOT_ID });
          expect(victimMemories.entries).toEqual([]);
          const pendingAfterRejections = yield* loadConsolidationProposalById(
            db,
            "consol-ny-targets-1",
          );
          expect(pendingAfterRejections?.proposal.status).toBe("pending");
          expect(pendingAfterRejections?.proposal.targets).toHaveLength(1);

          // Edited targets uncheck "DO NOT WRITE ME" and customize "mem-keep".
          const resolved = yield* ny.resolve({
            itemId: reviewCard.id,
            actionType: "apply_learnings",
            payload: {
              proposalId: "consol-ny-targets-1",
              targets: [
                {
                  botId: BOT_ID,
                  memories: [
                    {
                      tempId: "mem-forbidden",
                      category: "learned_fact",
                      title: "DO NOT WRITE ME",
                      content: "Must never be persisted once unchecked.",
                      pinned: false,
                      tags: ["blocked"],
                      selected: false,
                    },
                    {
                      tempId: "mem-keep",
                      category: "learned_fact",
                      title: "Edited keep title",
                      content: "Edited keep content",
                      pinned: true,
                      tags: ["keep"],
                      selected: true,
                    },
                  ],
                  playbooks: [],
                },
              ],
            },
          });
          expect(resolved.resolved).toBe(true);
          expect(resolved.item.status).toBe("resolved");

          const storedMemories = yield* structuredMemory.query({ botId: BOT_ID });
          expect(storedMemories.entries.map((entry) => entry.title)).toEqual(["Edited keep title"]);
          expect(storedMemories.entries.some((entry) => entry.title === "DO NOT WRITE ME")).toBe(
            false,
          );
          expect(storedMemories.entries[0]?.pinned).toBe(true);
        }).pipe(Effect.provide(nyLayer), Effect.scoped);
      }),
  );
});
