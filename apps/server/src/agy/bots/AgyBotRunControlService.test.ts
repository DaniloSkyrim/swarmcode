import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { describe, expect, it } from "@effect/vitest";
import {
  BotHandle,
  BotId,
  ProjectId,
  ProviderInstanceId,
  RunId,
  ThreadId,
  type BotRecord,
  type ModelSelection,
  type OrchestrationV2ServerCommand,
  type OrchestrationV2ThreadShell,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Ref from "effect/Ref";

import { pausedRoutineBot } from "../../bots/BotRoutineHold.ts";
import * as BotStore from "../../bots/BotStore.ts";
import * as ProjectionStore from "../../orchestration-v2/ProjectionStore.ts";
import * as ThreadManagementService from "../../orchestration-v2/ThreadManagementService.ts";
import * as AgyDatabase from "../AgyDatabase.ts";
import * as AgyBotAuditService from "./AgyBotAuditService.ts";
import * as AgyBotProfileService from "./AgyBotProfileService.ts";
import * as AgyBotRunControlService from "./AgyBotRunControlService.ts";

const NOW = "2026-12-07T06:00:00.000Z";
const NOW_UTC = DateTime.makeUnsafe(NOW);
const BOT_ID = BotId.make("bot:ctrl-1");
const THREAD_ID = ThreadId.make("thread:ctrl-1");
const RUN_ID = RunId.make("run:active-1");

const modelSelection: ModelSelection = {
  instanceId: ProviderInstanceId.make("claudeAgent"),
  model: "claude-sonnet-4-6",
};

const botRecord: BotRecord = {
  id: BOT_ID,
  name: "Runner",
  handle: BotHandle.make("runner"),
  rolePrompt: "Run tasks",
  identityHash: "a".repeat(64),
  avatar: { kind: "monogram", value: "RN", color: "#2563eb" },
  preferredModelSelection: modelSelection,
  defaultRuntimeMode: "auto",
  assignedProjectIds: [ProjectId.make("proj:1")],
  skillNames: [],
  connectedAppIds: [],
  browserProfileId: null,
  mainThreadId: THREAD_ID,
  memoryRoot: "/tmp/runner",
  createdAt: NOW,
  updatedAt: NOW,
  archivedAt: null,
};

const makeShell = (activeRunId: RunId | null): OrchestrationV2ThreadShell =>
  ({
    id: THREAD_ID,
    projectId: ProjectId.make("proj:1"),
    title: "Main thread",
    providerInstanceId: modelSelection.instanceId,
    modelSelection,
    runtimeMode: "auto",
    interactionMode: "default",
    branch: null,
    worktreePath: null,
    lineage: {
      rootThreadId: THREAD_ID,
      parentThreadId: null,
      relationshipToParent: "root",
      depth: 0,
    },
    forkedFrom: null,
    activeProviderThreadId: null,
    latestRunId: activeRunId,
    activeRunId,
    status: activeRunId === null ? "idle" : "running",
    pendingRuntimeRequest: null,
    latestVisibleMessage: null,
    latestUserMessageAt: null,
    lastError: null,
    lastErrorClass: null,
    lastErrorCode: null,
    createdAt: NOW_UTC,
    updatedAt: NOW_UTC,
    archivedAt: null,
    deletedAt: null,
    unread: false,
    delegatedFrom: null,
    workflowRun: null,
  }) as unknown as OrchestrationV2ThreadShell;

describe("AgyBotRunControlService", () => {
  it.effect(
    "pauses active run + holds R3 routines, resumes cleanly, and redirects with audit record",
    () =>
      Effect.gen(function* () {
        const dispatchedRef = yield* Ref.make<Array<OrchestrationV2ServerCommand>>([]);
        const activeRunRef = yield* Ref.make<RunId | null>(RUN_ID);

        const dbLayer = AgyDatabase.layerMemory.pipe(Layer.provide(NodeServices.layer));
        const profilesLayer = AgyBotProfileService.layer.pipe(Layer.provide(dbLayer));
        const auditLayer = AgyBotAuditService.layer.pipe(
          Layer.provide(Layer.merge(dbLayer, NodeCrypto.layer)),
        );

        const botStoreService = {
          getBot: (id: BotId) => Effect.succeed(id === BOT_ID ? botRecord : null),
          getBotByMainThreadId: (tid: ThreadId) =>
            Effect.succeed(tid === THREAD_ID ? botRecord : null),
        } as unknown as BotStore.BotStore["Service"];

        const projectionsLayer = Layer.succeed(ProjectionStore.ProjectionStoreV2, {
          getThreadShell: (tid: ThreadId) =>
            Effect.map(Ref.get(activeRunRef), (runId) =>
              tid === THREAD_ID ? makeShell(runId) : null,
            ),
        } as unknown as ProjectionStore.ProjectionStoreV2["Service"]);

        const threadMgmtLayer = Layer.succeed(ThreadManagementService.ThreadManagementService, {
          dispatch: (command: OrchestrationV2ServerCommand) =>
            Effect.gen(function* () {
              yield* Ref.update(dispatchedRef, (list) => [...list, command]);
              if (command.type === "run.interrupt") {
                yield* Ref.set(activeRunRef, null);
              }
              return { sequence: 1 };
            }),
        } as unknown as ThreadManagementService.ThreadManagementService["Service"]);

        const fullLayer = AgyBotRunControlService.layer.pipe(
          Layer.provideMerge(
            Layer.mergeAll(
              dbLayer,
              profilesLayer,
              auditLayer,
              Layer.succeed(BotStore.BotStore, botStoreService),
              projectionsLayer,
              threadMgmtLayer,
              NodeCrypto.layer,
            ),
          ),
        );

        yield* Effect.gen(function* () {
          const control = yield* AgyBotRunControlService.AgyBotRunControlService;
          const profiles = yield* AgyBotProfileService.AgyBotProfileService;
          const audit = yield* AgyBotAuditService.AgyBotAuditService;

          // 1. Pause interrupts active run, persists paused=true, and activates BotRoutineHold!
          const pausedRes = yield* control.control({ botId: BOT_ID, action: "pause" });
          expect(pausedRes.paused).toBe(true);
          expect(pausedRes.interruptedRun).toBe(true);
          expect(yield* profiles.isPaused(BOT_ID)).toBe(true);

          const heldBot = yield* pausedRoutineBot(Option.some(botStoreService), THREAD_ID);
          expect(heldBot?.id).toBe(BOT_ID);

          // 2. Resume clears paused=false, releases BotRoutineHold, and dispatches queue.resume.
          const resumedRes = yield* control.control({ botId: BOT_ID, action: "resume" });
          expect(resumedRes.paused).toBe(false);
          expect(yield* profiles.isPaused(BOT_ID)).toBe(false);
          expect(yield* pausedRoutineBot(Option.some(botStoreService), THREAD_ID)).toBeNull();

          // 3. Redirect stops active run, clears paused, dispatches instruction, and logs triggerKind="redirect".
          yield* Ref.set(activeRunRef, RunId.make("run:active-2"));
          const redirectRes = yield* control.control({
            botId: BOT_ID,
            action: "redirect",
            instruction: "Focus on fixing the failing migration first.",
          });
          expect(redirectRes.interruptedRun).toBe(true);
          expect(redirectRes.paused).toBe(false);
          expect(redirectRes.dispatchedCommandId).not.toBeNull();

          const commands = yield* Ref.get(dispatchedRef);
          expect(commands.map((c) => c.type)).toEqual([
            "run.interrupt",
            "queue.resume",
            "run.interrupt",
            "message.dispatch",
          ]);
          const msgCmd = commands[3]!;
          expect(msgCmd.type === "message.dispatch" && msgCmd.text).toContain(
            "fixing the failing migration",
          );

          const auditPage = yield* audit.list({ botId: BOT_ID, triggerKind: "redirect" });
          expect(auditPage.records).toHaveLength(1);
          expect(auditPage.records[0]?.triggerKind).toBe("redirect");
        }).pipe(Effect.provide(fullLayer));
      }),
  );
});
