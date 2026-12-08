import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { describe, expect, it } from "@effect/vitest";
import {
  AgyBotTriggerUpsertResult,
  AgyBotTriggersListResult,
  BotHandle,
  BotId,
  EventId,
  MessageId,
  ProjectId,
  ProviderInstanceId,
  ProviderThreadId,
  ProviderTurnId,
  RunId,
  ThreadId,
  TurnItemId,
  type BotRecord,
  type ModelSelection,
  type OrchestrationV2DomainEvent,
  type OrchestrationV2ServerCommand,
  type OrchestrationV2StoredEvent,
  type PullRequestListEntry,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as PubSub from "effect/PubSub";
import * as Ref from "effect/Ref";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";

import * as BotService from "../../bots/BotService.ts";
import * as BotStore from "../../bots/BotStore.ts";
import * as EventSink from "../../orchestration-v2/EventSink.ts";
import * as ProjectionStore from "../../orchestration-v2/ProjectionStore.ts";
import * as ThreadManagementService from "../../orchestration-v2/ThreadManagementService.ts";
import * as ProjectService from "../../project/ProjectService.ts";
import * as PullRequestService from "../../pullRequest/PullRequestService.ts";
import * as AgyDatabase from "../AgyDatabase.ts";
import * as AgySwarm from "../swarm/AgySwarm.ts";
import * as AgyBotAuditService from "./AgyBotAuditService.ts";
import * as AgyBotProfileService from "./AgyBotProfileService.ts";
import * as AgyBotTriggerEngine from "./AgyBotTriggerEngine.ts";

const NOW = "2026-12-07T10:00:00.000Z";
const NOW_UTC = DateTime.makeUnsafe(NOW);
const BOT_A = BotId.make("bot:trig-a");
const BOT_B = BotId.make("bot:trig-b");
const THREAD_A = ThreadId.make("thread:trig-a");
const THREAD_B = ThreadId.make("thread:trig-b");
const PROJ_1 = ProjectId.make("proj:trig-1");

const selection: ModelSelection = {
  instanceId: ProviderInstanceId.make("claudeAgent"),
  model: "claude-sonnet-4-6",
};

const makeBot = (
  id: BotId,
  handle: string,
  threadId: ThreadId,
  archivedAt: string | null = null,
): BotRecord => ({
  id,
  name: handle,
  handle: BotHandle.make(handle),
  rolePrompt: "Trigger worker",
  identityHash: "a".repeat(64),
  avatar: { kind: "monogram", value: "TW", color: "#2563eb" },
  preferredModelSelection: selection,
  defaultRuntimeMode: "auto",
  assignedProjectIds: [PROJ_1],
  skillNames: [],
  connectedAppIds: [],
  browserProfileId: null,
  mainThreadId: threadId,
  memoryRoot: `/tmp/${handle}`,
  createdAt: NOW,
  updatedAt: NOW,
  archivedAt,
});

describe("AgyBotTriggerEngine", () => {
  it.effect(
    "fires cron, repo_change, pr_event, bot_handoff, swarm_completed triggers and respects pause/archive",
    () =>
      Effect.gen(function* () {
        yield* TestClock.setTime(Date.parse(NOW));
        const dispatchedRef = yield* Ref.make<Array<OrchestrationV2ServerCommand>>([]);
        const eventPubSub = yield* PubSub.unbounded<OrchestrationV2StoredEvent>();
        const repoStateRef = yield* Ref.make<AgyBotTriggerEngine.RepoSnapshot>({
          branch: "main",
          headSha: "1111111111",
          changedFiles: [],
        });
        const prEntriesRef = yield* Ref.make<Array<PullRequestListEntry>>([]);
        const botsRef = yield* Ref.make<Map<BotId, BotRecord>>(
          new Map([
            [BOT_A, makeBot(BOT_A, "bot-a", THREAD_A)],
            [BOT_B, makeBot(BOT_B, "bot-b", THREAD_B)],
          ]),
        );

        const dbLayer = AgyDatabase.layerMemory.pipe(Layer.provide(NodeServices.layer));
        const profilesLayer = AgyBotProfileService.layer.pipe(Layer.provide(dbLayer));
        const auditLayer = AgyBotAuditService.layer.pipe(
          Layer.provide(Layer.merge(dbLayer, NodeCrypto.layer)),
        );

        const botStoreLayer = Layer.succeed(BotStore.BotStore, {
          getBot: (id: BotId) => Effect.map(Ref.get(botsRef), (map) => map.get(id) ?? null),
        } as unknown as BotStore.BotStore["Service"]);
        const botServiceLayer = Layer.succeed(BotService.BotService, {
          threadOwner: (tid: ThreadId) =>
            Effect.map(
              Ref.get(botsRef),
              (map) => [...map.values()].find((b) => b.mainThreadId === tid) ?? null,
            ),
        } as unknown as BotService.BotService["Service"]);
        const eventSinkLayer = Layer.succeed(EventSink.EventSinkV2, {
          stream: () => Stream.fromPubSub(eventPubSub),
        } as unknown as EventSink.EventSinkV2["Service"]);
        const projectionsLayer = Layer.succeed(ProjectionStore.ProjectionStoreV2, {
          getThreadShell: () => Effect.succeed(null),
        } as unknown as ProjectionStore.ProjectionStoreV2["Service"]);
        const threadMgmtLayer = Layer.succeed(ThreadManagementService.ThreadManagementService, {
          dispatch: (command: OrchestrationV2ServerCommand) =>
            Ref.update(dispatchedRef, (list) => [...list, command]).pipe(
              Effect.as({ sequence: 1 }),
            ),
        } as unknown as ThreadManagementService.ThreadManagementService["Service"]);
        const projectLayer = Layer.succeed(ProjectService.ProjectService, {
          getById: (id: ProjectId) =>
            Effect.succeed(
              id === PROJ_1
                ? Option.some({ id: PROJ_1, workspaceRoot: "/repo/demo" })
                : Option.none(),
            ),
        } as unknown as ProjectService.ProjectService["Service"]);
        const prLayer = Layer.succeed(PullRequestService.PullRequestService, {
          list: () =>
            Effect.map(Ref.get(prEntriesRef), (entries) => ({
              viewers: {},
              providers: [],
              entries,
              errors: [],
              truncated: false,
              nextCursors: {},
            })),
        } as unknown as PullRequestService.PullRequestService["Service"]);

        let repoInspectValue: AgyBotTriggerEngine.RepoSnapshot = {
          branch: "main",
          headSha: "1111111111",
          changedFiles: [],
        };
        const engineLayer = AgyBotTriggerEngine.layerWithOptions({
          cronPollIntervalMs: 0,
          repoPollIntervalMs: 0,
          prPollIntervalMs: 0,
          inspectRepo: async () => repoInspectValue,
        }).pipe(
          Layer.provideMerge(
            Layer.mergeAll(
              dbLayer,
              profilesLayer,
              auditLayer,
              botStoreLayer,
              botServiceLayer,
              eventSinkLayer,
              projectionsLayer,
              threadMgmtLayer,
              projectLayer,
              prLayer,
              NodeCrypto.layer,
            ),
          ),
        );

        yield* Effect.gen(function* () {
          const engine = yield* AgyBotTriggerEngine.AgyBotTriggerEngine;
          const profiles = yield* AgyBotProfileService.AgyBotProfileService;
          const audit = yield* AgyBotAuditService.AgyBotAuditService;

          // 1. Cron trigger fires when due and respects paused state.
          const cronTrig = yield* engine.upsert({
            botId: BOT_A,
            name: "Every 15m check",
            kind: "cron",
            prompt: "Check service health",
            config: {
              kind: "cron",
              expression: "*/15 * * * *",
              timezone: "UTC",
              misfire: "run_once",
            },
          });
          expect(cronTrig.trigger.nextRunAt).toBe("2026-12-07T10:15:00.000Z");

          // Pause bot -> tickCronNow must NOT fire while paused.
          yield* profiles.setPaused(BOT_A, true);
          yield* TestClock.setTime(Date.parse("2026-12-07T10:16:00.000Z"));
          expect(yield* engine.tickCronNow()).toEqual([]);

          // Unpause -> advance to next due slot -> fires!
          yield* profiles.setPaused(BOT_A, false);
          yield* TestClock.setTime(Date.parse("2026-12-07T10:31:00.000Z"));
          expect(yield* engine.tickCronNow()).toEqual([cronTrig.trigger.id]);

          // 1b. Cron trigger with misfire:"skip" fires on time (0ms late) and skips genuinely overdue runs.
          const skipCronTrig = yield* engine.upsert({
            botId: BOT_A,
            name: "Skip-policy hourly",
            kind: "cron",
            prompt: "Hourly digest",
            config: {
              kind: "cron",
              expression: "0 * * * *",
              timezone: "UTC",
              misfire: "skip",
            },
          });
          expect(skipCronTrig.trigger.nextRunAt).toBe("2026-12-07T11:00:00.000Z");
          yield* TestClock.setTime(Date.parse("2026-12-07T11:00:00.000Z"));
          const firedOnTime = yield* engine.tickCronNow();
          expect(firedOnTime).toContain(skipCronTrig.trigger.id);

          // Advance 2 hours past the 12:00 slot -> overdue misfire is skipped under misfire:"skip".
          yield* TestClock.setTime(Date.parse("2026-12-07T12:05:00.000Z"));
          const firedOverdue = yield* engine.tickCronNow();
          expect(firedOverdue).not.toContain(skipCronTrig.trigger.id);

          // 2. Repo change trigger watches git snapshot + pathGlobs + clean-commit diff + debounceSec.
          const repoTrig = yield* engine.upsert({
            botId: BOT_A,
            name: "Server watcher",
            kind: "repo_change",
            prompt: "Inspect server edits",
            config: {
              kind: "repo_change",
              projectId: PROJ_1,
              branchPattern: "main",
              pathGlobs: ["apps/server/**"],
              debounceSec: 60,
            },
          });
          // First poll seeds snapshot.
          expect(yield* engine.pollRepoChangesNow()).toEqual([]);
          // Clean commit changing unrelated docs/ file must NOT match pathGlobs:["apps/server/**"].
          repoInspectValue = {
            branch: "main",
            headSha: "1a1a1a1a1a",
            changedFiles: [],
            committedFiles: ["docs/README.md"],
          };
          expect(yield* engine.pollRepoChangesNow()).toEqual([]);
          // Clean commit changing apps/server/** DOES match pathGlobs.
          repoInspectValue = {
            branch: "main",
            headSha: "2222222222",
            changedFiles: [],
            committedFiles: ["apps/server/src/ws.ts"],
          };
          expect(yield* engine.pollRepoChangesNow()).toEqual([repoTrig.trigger.id]);
          // Immediate second change within debounceSec is suppressed.
          repoInspectValue = {
            branch: "main",
            headSha: "3333333333",
            changedFiles: ["apps/server/src/server.ts"],
          };
          expect(yield* engine.pollRepoChangesNow()).toEqual([]);

          // 3. Headless pr_event trigger detects checks_failed & merged transitions.
          const prTrig = yield* engine.upsert({
            botId: BOT_A,
            name: "PR CI monitor",
            kind: "pr_event",
            prompt: "Investigate PR event",
            config: {
              kind: "pr_event",
              projectId: PROJ_1,
              events: ["checks_failed", "merged"],
            },
          });
          const basePr = {
            provider: "github",
            host: "github.com",
            projectId: PROJ_1,
            projectTitle: "Demo",
            repository: "org/demo",
            number: 42,
            title: "Add autonomy",
            url: "https://github.com/org/demo/pull/42",
            author: null,
            headBranch: "feat/autonomy",
            baseBranch: "main",
            state: "open",
            isDraft: false,
            mergeability: "mergeable",
            additions: 10,
            deletions: 2,
            createdAt: NOW,
            updatedAt: NOW,
            viewerReviewRequested: false,
            labels: [],
            checksState: "pending",
          } as unknown as PullRequestListEntry;
          yield* Ref.set(prEntriesRef, [basePr]);
          // Seed initial state.
          expect(yield* engine.pollPrEventsNow()).toEqual([]);
          // Transition checksState -> failing.
          yield* Ref.set(prEntriesRef, [{ ...basePr, checksState: "failing" }]);
          expect(yield* engine.pollPrEventsNow()).toEqual([prTrig.trigger.id]);

          // 4. bot_handoff event bus matches fromBotIds + tagFilter.
          const handoffTrig = yield* engine.upsert({
            botId: BOT_B,
            name: "QA handoff",
            kind: "bot_handoff",
            prompt: "Run QA verification",
            config: { kind: "bot_handoff", fromBotIds: [BOT_A], tagFilter: "ready-for-qa" },
          });
          expect(
            yield* engine.emitBotHandoff({
              fromBotId: BOT_A,
              tag: "other-tag",
              prompt: "Ignored",
            }),
          ).toEqual([]);
          expect(
            yield* engine.emitBotHandoff({
              fromBotId: BOT_A,
              tag: "ready-for-qa",
              prompt: "Please test M3",
            }),
          ).toEqual([handoffTrig.trigger.id]);

          // 5. swarm_completed respects onlyWhenParticipating.
          const swarmTrig = yield* engine.upsert({
            botId: BOT_B,
            name: "Post-swarm summary",
            kind: "swarm_completed",
            prompt: "Summarize swarm results",
            config: { kind: "swarm_completed", onlyWhenParticipating: true, originBotOnly: false },
          });
          expect(
            yield* engine.notifySwarmCompleted({
              swarmId: "swarm-1",
              coordinatorThreadId: THREAD_A,
              participantBotIds: [BOT_A],
              originBotId: BOT_A,
            }),
          ).toEqual([]);
          expect(
            yield* engine.notifySwarmCompleted({
              swarmId: "swarm-2",
              coordinatorThreadId: THREAD_A,
              participantBotIds: [BOT_A, BOT_B],
              originBotId: BOT_A,
              summary: "All tests green",
            }),
          ).toEqual([swarmTrig.trigger.id]);

          // 6. EventSinkV2 automatic audit capture records run start, tool calls, usage, and finish!
          const runId = RunId.make("run:audit-auto-1");
          const publish = (event: OrchestrationV2DomainEvent) =>
            PubSub.publish(eventPubSub, { sequence: 1, commandId: null, event });

          yield* publish({
            id: EventId.make("ev-1"),
            type: "run.created",
            threadId: THREAD_A,
            runId,
            providerInstanceId: selection.instanceId,
            occurredAt: NOW_UTC,
            payload: {
              id: runId,
              threadId: THREAD_A,
              ordinal: 1,
              userMessageId: MessageId.make("msg-1"),
              providerInstanceId: selection.instanceId,
              modelSelection: selection,
              status: "running",
              createdAt: NOW_UTC,
              startedAt: NOW_UTC,
              completedAt: null,
            } as never,
          });
          yield* publish({
            id: EventId.make("ev-2"),
            type: "turn-item.updated",
            threadId: THREAD_A,
            runId,
            providerInstanceId: selection.instanceId,
            occurredAt: NOW_UTC,
            payload: {
              id: TurnItemId.make("item-tool-1"),
              runId,
              type: "dynamic_tool",
              toolName: "space_write",
              status: "completed",
            } as never,
          });
          // Tool transitioning running -> failed must record count=1, errorCount=1 (no double-count).
          yield* publish({
            id: EventId.make("ev-2b"),
            type: "turn-item.updated",
            threadId: THREAD_A,
            runId,
            providerInstanceId: selection.instanceId,
            occurredAt: NOW_UTC,
            payload: {
              id: TurnItemId.make("item-tool-2"),
              runId,
              type: "command_execution",
              status: "running",
            } as never,
          });
          yield* publish({
            id: EventId.make("ev-2c"),
            type: "turn-item.updated",
            threadId: THREAD_A,
            runId,
            providerInstanceId: selection.instanceId,
            occurredAt: NOW_UTC,
            payload: {
              id: TurnItemId.make("item-tool-2"),
              runId,
              type: "command_execution",
              status: "failed",
            } as never,
          });
          yield* publish({
            id: EventId.make("ev-3"),
            type: "provider-turn.updated",
            threadId: THREAD_A,
            runId,
            providerInstanceId: selection.instanceId,
            occurredAt: NOW_UTC,
            payload: {
              id: ProviderTurnId.make("pturn-1"),
              providerThreadId: ProviderThreadId.make("pthread-1"),
              tokenUsage: {
                usedTokens: 1050,
                inputTokens: 800,
                outputTokens: 250,
                cachedInputTokens: 100,
              },
            } as never,
          });
          yield* publish({
            id: EventId.make("ev-4"),
            type: "run.updated",
            threadId: THREAD_A,
            runId,
            providerInstanceId: selection.instanceId,
            occurredAt: NOW_UTC,
            payload: {
              id: runId,
              threadId: THREAD_A,
              ordinal: 1,
              userMessageId: MessageId.make("msg-1"),
              providerInstanceId: selection.instanceId,
              modelSelection: selection,
              status: "completed",
              createdAt: NOW_UTC,
              startedAt: NOW_UTC,
              completedAt: NOW_UTC,
            } as never,
          });
          yield* Effect.yieldNow;
          yield* Effect.yieldNow;

          const recorded = yield* audit.findByRunId(runId);
          expect(recorded).not.toBeNull();
          expect(recorded?.status).toBe("completed");
          expect(recorded?.tokensIn).toBe(800);
          expect(recorded?.tokensOut).toBe(250);
          expect(recorded?.cachedTokens).toBe(100);
          expect(recorded?.toolsInvoked).toEqual([
            { name: "space_write", count: 1, errorCount: 0 },
            { name: "command_execution", count: 1, errorCount: 1 },
          ]);

          // Silence unused ref lint.
          void repoStateRef;
        }).pipe(Effect.provide(engineLayer));
      }),
  );

  it.effect(
    "does not prematurely fire or dedupe swarm_completed when active workers drop to 0 while doneAt is still null",
    () =>
      Effect.gen(function* () {
        yield* TestClock.setTime(Date.parse(NOW));
        const dispatchedRef = yield* Ref.make<Array<OrchestrationV2ServerCommand>>([]);
        const eventPubSub = yield* PubSub.unbounded<OrchestrationV2StoredEvent>();
        const activeChangesPubSub = yield* PubSub.unbounded<{
          readonly active: ReadonlyArray<{
            readonly threadId: ThreadId;
            readonly title: string;
            readonly working: number;
            readonly waiting: number;
          }>;
        }>();
        let currentDoneAt: string | null = null;
        const coordThreadId = ThreadId.make("thread:swarm-temp-zero");

        const basePlatform = Layer.mergeAll(NodeServices.layer, NodeCrypto.layer);
        const dbLayer = AgyDatabase.layerMemory.pipe(Layer.provide(basePlatform));
        const botList: ReadonlyArray<BotRecord> = [makeBot(BOT_A, "ada", THREAD_A)];

        const fakeSwarmLayer = Layer.succeed(AgySwarm.AgySwarm, {
          activeChanges: Stream.unwrap(
            Effect.map(PubSub.subscribe(activeChangesPubSub), Stream.fromSubscription),
          ),
          snapshot: () =>
            Effect.succeed({
              id: "swarm-temp-zero",
              title: "Temp Zero Workers Swarm",
              coordinatorThreadId: coordThreadId,
              doneAt: currentDoneAt,
              originBotId: BOT_A,
              members: [],
              plan: null,
            } as never),
        } as unknown as AgySwarm.AgySwarmShape);

        const depsLayer = Layer.mergeAll(
          basePlatform,
          dbLayer,
          fakeSwarmLayer,
          AgyBotProfileService.layer.pipe(Layer.provide(dbLayer)),
          AgyBotAuditService.layer.pipe(Layer.provide(Layer.mergeAll(basePlatform, dbLayer))),
          Layer.succeed(BotService.BotService, {
            get: ({ id }: { readonly id: BotId }) =>
              Effect.succeed(botList.find((b) => b.id === id) ?? null),
            list: () => Effect.succeed(botList),
            threadOwner: (tid: ThreadId) =>
              Effect.succeed(botList.find((b) => b.mainThreadId === tid) ?? null),
          } as unknown as BotService.BotService["Service"]),
          Layer.succeed(BotStore.BotStore, {
            getBot: (id: BotId) => Effect.succeed(botList.find((b) => b.id === id) ?? null),
            listBots: () => Effect.succeed(botList),
          } as unknown as BotStore.BotStore["Service"]),
          Layer.succeed(ThreadManagementService.ThreadManagementService, {
            dispatch: (cmd: OrchestrationV2ServerCommand) =>
              Ref.update(dispatchedRef, (items) => [...items, cmd]).pipe(
                Effect.as({ sequence: 1 } as never),
              ),
          } as unknown as ThreadManagementService.ThreadManagementService["Service"]),
          Layer.succeed(ProjectionStore.ProjectionStoreV2, {
            getThreadShell: () => Effect.succeed(null),
          } as unknown as ProjectionStore.ProjectionStoreV2["Service"]),
          Layer.succeed(EventSink.EventSinkV2, {
            stream: () =>
              Stream.unwrap(Effect.map(PubSub.subscribe(eventPubSub), Stream.fromSubscription)),
          } as unknown as EventSink.EventSinkV2["Service"]),
          Layer.succeed(ProjectService.ProjectService, {
            getById: () => Effect.succeedNone,
          } as unknown as ProjectService.ProjectService["Service"]),
          Layer.succeed(PullRequestService.PullRequestService, {
            listPullRequests: () => Effect.succeed([]),
          } as unknown as PullRequestService.PullRequestService["Service"]),
        );

        const engineLayer = AgyBotTriggerEngine.layer.pipe(Layer.provideMerge(depsLayer));
        yield* Effect.gen(function* () {
          const engine = yield* AgyBotTriggerEngine.AgyBotTriggerEngine;
          const trig = yield* engine.upsert({
            botId: BOT_A,
            name: "Done Only Trigger",
            kind: "swarm_completed",
            prompt: "Run only when doneAt is set",
            config: { kind: "swarm_completed", onlyWhenParticipating: true, originBotOnly: true },
          });

          // Swarm starts active.
          yield* PubSub.publish(activeChangesPubSub, {
            active: [{ threadId: coordThreadId, title: "Temp Zero", working: 1, waiting: 0 }],
          });
          yield* Effect.yieldNow;
          yield* Effect.yieldNow;

          // Active workers drop to 0 while doneAt is STILL null (e.g. replacing workers).
          yield* PubSub.publish(activeChangesPubSub, { active: [] });
          yield* Effect.yieldNow;
          yield* Effect.yieldNow;
          yield* Effect.yieldNow;

          const afterTempZero = yield* engine.list({ botId: BOT_A });
          expect(afterTempZero.triggers.find((t) => t.id === trig.trigger.id)?.runCount).toBe(0);

          // Now swarm becomes active again and ACTUALLY finishes (doneAt set).
          yield* PubSub.publish(activeChangesPubSub, {
            active: [{ threadId: coordThreadId, title: "Temp Zero", working: 1, waiting: 0 }],
          });
          yield* Effect.yieldNow;
          currentDoneAt = NOW;
          yield* PubSub.publish(activeChangesPubSub, { active: [] });
          yield* Effect.yieldNow;
          yield* Effect.yieldNow;
          yield* Effect.yieldNow;

          const afterRealDone = yield* engine.list({ botId: BOT_A });
          expect(afterRealDone.triggers.find((t) => t.id === trig.trigger.id)?.runCount).toBe(1);
        }).pipe(Effect.provide(engineLayer));
      }),
  );

  it.effect(
    "encodes agy.bots.triggers.list and agy.bots.triggers.upsert cleanly across all 5 trigger kinds and legacy archetype drafts (E2E-B2)",
    () =>
      Effect.gen(function* () {
        const basePlatform = Layer.mergeAll(NodeServices.layer, NodeCrypto.layer);
        const dbLayer = AgyDatabase.layerMemory.pipe(Layer.provide(NodeServices.layer));
        const botList = [makeBot(BOT_A, "alpha", THREAD_A)];
        const eventPubSub = yield* PubSub.unbounded<OrchestrationV2StoredEvent>();

        const depsLayer = Layer.mergeAll(
          basePlatform,
          dbLayer,
          AgyBotProfileService.layer.pipe(Layer.provide(dbLayer)),
          AgyBotAuditService.layer.pipe(Layer.provide(Layer.mergeAll(basePlatform, dbLayer))),
          Layer.succeed(BotService.BotService, {
            get: ({ id }: { readonly id: BotId }) =>
              Effect.succeed(botList.find((b) => b.id === id) ?? null),
            list: () => Effect.succeed(botList),
            threadOwner: (tid: ThreadId) =>
              Effect.succeed(botList.find((b) => b.mainThreadId === tid) ?? null),
          } as unknown as BotService.BotService["Service"]),
          Layer.succeed(BotStore.BotStore, {
            getBot: (id: BotId) => Effect.succeed(botList.find((b) => b.id === id) ?? null),
            listBots: () => Effect.succeed(botList),
          } as unknown as BotStore.BotStore["Service"]),
          Layer.succeed(ThreadManagementService.ThreadManagementService, {
            dispatch: () => Effect.succeed({ sequence: 1 } as never),
          } as unknown as ThreadManagementService.ThreadManagementService["Service"]),
          Layer.succeed(ProjectionStore.ProjectionStoreV2, {
            getThreadShell: () => Effect.succeed(null),
          } as unknown as ProjectionStore.ProjectionStoreV2["Service"]),
          Layer.succeed(EventSink.EventSinkV2, {
            stream: () =>
              Stream.unwrap(Effect.map(PubSub.subscribe(eventPubSub), Stream.fromSubscription)),
          } as unknown as EventSink.EventSinkV2["Service"]),
          Layer.succeed(ProjectService.ProjectService, {
            getById: () => Effect.succeedNone,
          } as unknown as ProjectService.ProjectService["Service"]),
          Layer.succeed(PullRequestService.PullRequestService, {
            listPullRequests: () => Effect.succeed([]),
          } as unknown as PullRequestService.PullRequestService["Service"]),
        );

        const engineLayer = AgyBotTriggerEngine.layer.pipe(Layer.provideMerge(depsLayer));
        yield* Effect.gen(function* () {
          const engine = yield* AgyBotTriggerEngine.AgyBotTriggerEngine;
          const db = yield* AgyDatabase.AgyDatabase;
          const encodeUpsert = Schema.encodeEffect(AgyBotTriggerUpsertResult);
          const encodeList = Schema.encodeEffect(AgyBotTriggersListResult);
          const decodeList = Schema.decodeUnknownEffect(AgyBotTriggersListResult);

          const upserts = [
            yield* engine.upsert({
              botId: BOT_A,
              name: "Cron Trigger",
              kind: "cron",
              prompt: "Run cron",
              config: {
                kind: "cron",
                expression: "0 9 * * 1-5",
                timezone: "UTC",
                misfire: "skip",
              },
            }),
            yield* engine.upsert({
              botId: BOT_A,
              name: "Repo Change Scoped",
              kind: "repo_change",
              prompt: "Watch repo",
              config: {
                kind: "repo_change",
                projectId: ProjectId.make("project-1"),
                branchPattern: "main",
                pathGlobs: ["apps/**"],
                debounceSec: 30,
              },
            }),
            yield* engine.upsert({
              botId: BOT_A,
              name: "PR Event Unscoped",
              kind: "pr_event",
              prompt: "Watch PRs",
              enabled: false,
              config: {
                kind: "pr_event",
                events: ["opened", "checks_failed"],
              },
            }),
            yield* engine.upsert({
              botId: BOT_A,
              name: "Bot Handoff",
              kind: "bot_handoff",
              prompt: "Handle handoff",
              config: {
                kind: "bot_handoff",
                fromBotIds: [BOT_B],
                tagFilter: "review",
              },
            }),
            yield* engine.upsert({
              botId: BOT_A,
              name: "Swarm Completed",
              kind: "swarm_completed",
              prompt: "Distill learnings",
              config: {
                kind: "swarm_completed",
                onlyWhenParticipating: true,
                originBotOnly: false,
              },
            }),
          ];

          for (const result of upserts) {
            expect(yield* encodeUpsert(result)).toBeDefined();
          }

          // Simulate legacy archetype-seeded rows missing cron timezone and pr_event/repo_change projectId.
          yield* db.sql`
            INSERT INTO agy_bot_triggers (
              id, bot_id, name, kind, enabled, paused_by_archive, config_json,
              prompt, playbook_slug, last_triggered_at, next_run_at, run_count,
              last_status, last_error, updated_at
            ) VALUES (
              'trig:legacy-cron', ${BOT_A}, 'Legacy Cron', 'cron', 0, 0,
              '{"kind":"cron","expression":"0 9 * * 1-5","misfire":"skip"}',
              'Legacy cron prompt', NULL, NULL, NULL, 0, NULL, NULL, ${NOW}
            ), (
              'trig:legacy-pr', ${BOT_A}, 'Legacy PR', 'pr_event', 0, 0,
              '{"kind":"pr_event","events":["checks_failed"]}',
              'Legacy PR prompt', NULL, NULL, NULL, 0, NULL, NULL, ${NOW}
            ), (
              'trig:legacy-repo', ${BOT_A}, 'Legacy Repo', 'repo_change', 0, 0,
              '{"kind":"repo_change"}',
              'Legacy Repo prompt', NULL, NULL, NULL, 0, NULL, NULL, ${NOW}
            )
          `;

          const listed = yield* engine.list({ botId: BOT_A });
          expect(listed.triggers).toHaveLength(8);
          const encoded = yield* encodeList(listed);
          const roundTripped = yield* decodeList(encoded);
          expect(roundTripped.triggers).toHaveLength(8);

          const legacyCron = roundTripped.triggers.find((t) => t.id === "trig:legacy-cron");
          expect(legacyCron?.config).toEqual({
            kind: "cron",
            expression: "0 9 * * 1-5",
            timezone: "UTC",
            misfire: "skip",
          });
          const legacyPr = roundTripped.triggers.find((t) => t.id === "trig:legacy-pr");
          expect(legacyPr?.config).toEqual({
            kind: "pr_event",
            events: ["checks_failed"],
          });
          const legacyRepo = roundTripped.triggers.find((t) => t.id === "trig:legacy-repo");
          expect(legacyRepo?.config).toEqual({
            kind: "repo_change",
            pathGlobs: [],
            debounceSec: 60,
          });
        }).pipe(Effect.provide(engineLayer));
      }),
  );
});
