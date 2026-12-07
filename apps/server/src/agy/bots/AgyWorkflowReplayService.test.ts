import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { describe, expect, it } from "@effect/vitest";
import {
  BotHandle,
  BotId,
  BrowserProfileId,
  PreviewTabId,
  ThreadId,
  type AgyWorkflowStep,
  type BotRecord,
  type OrchestrationV2StoredEvent,
} from "@t3tools/contracts";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as PubSub from "effect/PubSub";
import * as Ref from "effect/Ref";
import * as Stream from "effect/Stream";

import * as BotMemoryService from "../../bots/BotMemoryService.ts";
import * as BotService from "../../bots/BotService.ts";
import * as BotStore from "../../bots/BotStore.ts";
import * as EventSink from "../../orchestration-v2/EventSink.ts";
import * as ProjectionStore from "../../orchestration-v2/ProjectionStore.ts";
import * as ThreadManagementService from "../../orchestration-v2/ThreadManagementService.ts";
import * as ServerBrowser from "../../preview/ServerBrowser.ts";
import * as AgyDatabase from "../AgyDatabase.ts";
import * as AgyNeedsYouService from "../needsYou/AgyNeedsYouService.ts";
import * as AgyBotAuditService from "./AgyBotAuditService.ts";
import * as AgyBotProfileService from "./AgyBotProfileService.ts";
import * as AgyPlaybookVersionService from "./AgyPlaybookVersionService.ts";
import * as AgyWorkflowReplayService from "./AgyWorkflowReplayService.ts";

const NOW = "2026-12-07T06:00:00.000Z";
const BOT_ID = BotId.make("bot:wf-1");
const THREAD_ID = ThreadId.make("thread:wf-1");
const PROFILE_ID = BrowserProfileId.make("profile:corp");

describe("AgyWorkflowReplayService", () => {
  it.effect(
    "substitutes parameters, skips disabled steps, pauses on auth barrier, and resumes from exact stepId",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const tmpDir = yield* fs.makeTempDirectoryScoped({ prefix: "agy-wf-" });
        const executedRef = yield* Ref.make<
          Array<{ readonly stepId: string; readonly value?: string; readonly url?: string }>
        >([]);
        const gateEventsRef = yield* Ref.make<Array<string>>([]);
        const authClearedRef = yield* Ref.make(false);
        const resumedStep4Done = yield* Deferred.make<void>();
        const eventPubSub = yield* PubSub.unbounded<OrchestrationV2StoredEvent>();

        const bot: BotRecord = {
          id: BOT_ID,
          name: "Browser Bot",
          handle: BotHandle.make("browserbot"),
          rolePrompt: "Automate portal",
          identityHash: "a".repeat(64),
          avatar: { kind: "monogram", value: "BB", color: "#2563eb" },
          preferredModelSelection: null,
          defaultRuntimeMode: "auto",
          assignedProjectIds: [],
          skillNames: [],
          connectedAppIds: [],
          browserProfileId: PROFILE_ID,
          mainThreadId: THREAD_ID,
          memoryRoot: tmpDir,
          createdAt: NOW,
          updatedAt: NOW,
          archivedAt: null,
        };

        const dbLayer = AgyDatabase.layerMemory.pipe(Layer.provide(NodeServices.layer));
        const profilesLayer = AgyBotProfileService.layer.pipe(Layer.provide(dbLayer));
        const auditLayer = AgyBotAuditService.layer.pipe(
          Layer.provide(Layer.merge(dbLayer, NodeCrypto.layer)),
        );
        const botMemoryLayer = BotMemoryService.layer.pipe(
          Layer.provide(Layer.merge(NodeServices.layer, NodeCrypto.layer)),
        );
        const botStoreLayer = Layer.succeed(BotStore.BotStore, {
          getBot: (id: BotId) => Effect.succeed(id === BOT_ID ? bot : null),
        } as unknown as BotStore.BotStore["Service"]);
        const botServiceLayer = Layer.succeed(BotService.BotService, {
          threadOwner: (tid: ThreadId) => Effect.succeed(tid === THREAD_ID ? bot : null),
        } as unknown as BotService.BotService["Service"]);
        const eventSinkLayer = Layer.succeed(EventSink.EventSinkV2, {
          stream: () => Stream.fromPubSub(eventPubSub),
        } as unknown as EventSink.EventSinkV2["Service"]);
        const projectionsLayer = Layer.succeed(ProjectionStore.ProjectionStoreV2, {
          getThreadShell: () => Effect.succeed(null),
        } as unknown as ProjectionStore.ProjectionStoreV2["Service"]);
        const threadMgmtLayer = Layer.succeed(ThreadManagementService.ThreadManagementService, {
          dispatch: () => Effect.succeed({ sequence: 1 }),
        } as unknown as ThreadManagementService.ThreadManagementService["Service"]);

        const beginHandoffGate: NonNullable<
          ServerBrowser.ServerBrowser["Service"]["beginHandoffGate"]
        > = (input) =>
          Ref.update(gateEventsRef, (list) => [...list, `begin:${input.tabId}`]).pipe(
            Effect.as({
              applied: true,
              threadId: input.threadId ?? null,
              tabId: input.tabId,
              profileId: PROFILE_ID,
              url: "https://portal.example/2fa",
            }),
          );
        const clearHandoffGate: NonNullable<
          ServerBrowser.ServerBrowser["Service"]["clearHandoffGate"]
        > = (input) =>
          Ref.update(gateEventsRef, (list) => [...list, `clear:${input.tabId}`]).pipe(
            Effect.tap(() => Ref.set(authClearedRef, true)),
            Effect.as(true),
          );
        const forceReleaseControl: NonNullable<
          ServerBrowser.ServerBrowser["Service"]["forceReleaseControl"]
        > = (input) =>
          Ref.update(gateEventsRef, (list) => [...list, `release:${input.tabId}`]).pipe(
            Effect.as(true),
          );
        const executeWorkflowStep: NonNullable<
          ServerBrowser.ServerBrowser["Service"]["executeWorkflowStep"]
        > = (input) =>
          Effect.gen(function* () {
            yield* Ref.update(executedRef, (list) => [
              ...list,
              {
                stepId: input.step.stepId,
                ...(input.resolvedValue === undefined ? {} : { value: input.resolvedValue }),
                ...(input.resolvedUrl === undefined ? {} : { url: input.resolvedUrl }),
              },
            ]);
            const cleared = yield* Ref.get(authClearedRef);
            if (input.step.stepId === "step-3" && !cleared) {
              return {
                status: "auth_barrier" as const,
                tabId: PreviewTabId.make("tab-portal-1"),
                url: "https://portal.example/2fa",
                reason: "2fa" as const,
                instructions: "Enter your 6-digit 2FA code in the browser panel.",
              };
            }
            if (input.step.stepId === "step-4") {
              yield* Deferred.succeed(resumedStep4Done, undefined).pipe(Effect.ignore);
            }
            return {
              status: "passed" as const,
              tabId: PreviewTabId.make("tab-portal-1"),
              url: input.resolvedUrl ?? input.step.url,
            };
          });
        const browserLayer = Layer.succeed(ServerBrowser.ServerBrowser, {
          beginHandoffGate,
          clearHandoffGate,
          forceReleaseControl,
          executeWorkflowStep,
        } as unknown as ServerBrowser.ServerBrowser["Service"]);

        const baseDeps = Layer.mergeAll(
          dbLayer,
          profilesLayer,
          auditLayer,
          botMemoryLayer,
          botStoreLayer,
          botServiceLayer,
          eventSinkLayer,
          projectionsLayer,
          threadMgmtLayer,
          browserLayer,
          NodeCrypto.layer,
        );
        const playbooksLayer = AgyPlaybookVersionService.layer.pipe(Layer.provide(baseDeps));
        const needsYouLayer = AgyNeedsYouService.layerWithOptions({
          pollIntervalMs: 0,
          deltaCoalesceMs: 0,
        }).pipe(Layer.provide(baseDeps));
        const replayLayer = AgyWorkflowReplayService.layer.pipe(
          Layer.provideMerge(Layer.mergeAll(baseDeps, playbooksLayer, needsYouLayer)),
        );

        yield* Effect.gen(function* () {
          const playbooks = yield* AgyPlaybookVersionService.AgyPlaybookVersionService;
          const replay = yield* AgyWorkflowReplayService.AgyWorkflowReplayService;
          const needsYou = yield* AgyNeedsYouService.AgyNeedsYouService;

          const steps: ReadonlyArray<AgyWorkflowStep> = [
            {
              stepId: "step-1",
              enabled: true,
              label: "Navigate to portal",
              action: "navigate",
              url: "https://portal.example/{{org}}",
              timestamp: NOW,
            },
            {
              stepId: "step-2",
              enabled: false,
              label: "Optional disabled step",
              action: "click",
              url: "https://portal.example/{{org}}",
              timestamp: NOW,
              dataTestId: "skip-me",
            },
            {
              stepId: "step-3",
              enabled: true,
              label: "Enter ticket id",
              action: "input",
              url: "https://portal.example/{{org}}",
              timestamp: NOW,
              dataTestId: "ticket-field",
              parameterName: "ticketId",
              value: "DEFAULT",
            },
            {
              stepId: "step-4",
              enabled: true,
              label: "Submit form",
              action: "submit",
              url: "https://portal.example/{{org}}",
              timestamp: NOW,
              role: "button",
              ariaLabel: "Submit",
            },
          ];

          yield* playbooks.updateSteps({
            botId: BOT_ID,
            playbookSlug: "portal-sync",
            title: "Portal Sync",
            steps,
          });

          // 1. Initial replay pauses at step-3 with waiting_human_auth & creates a Needs You card.
          const firstRun = yield* replay.replay({
            botId: BOT_ID,
            playbookSlug: "portal-sync",
            parameters: { org: "acme", ticketId: "INC-42" },
          });
          expect(firstRun.status).toBe("waiting_human_auth");
          expect(firstRun.completedSteps).toBe(1);
          expect(firstRun.authHandoffId).toBeTruthy();
          expect(firstRun.stepResults.map((s) => `${s.stepId}:${s.status}`)).toEqual([
            "step-1:passed",
            "step-2:skipped",
            "step-3:waiting_human_auth",
          ]);

          const executedBefore = yield* Ref.get(executedRef);
          expect(executedBefore).toEqual([
            { stepId: "step-1", url: "https://portal.example/acme" },
            { stepId: "step-3", value: "INC-42", url: "https://portal.example/acme" },
          ]);

          const openItems = yield* needsYou.listItems();
          expect(openItems).toHaveLength(1);
          expect(openItems[0]?.kind).toBe("auth_handoff");
          expect(openItems[0]?.authHandoff?.reason).toBe("2fa");

          // 2. Resolving "resume_after_auth" clears gate, force-releases control, returns promptly
          // (forked continuation), and completes step-3 -> step-4 in background!
          const resolveRes = yield* needsYou.resolve({
            itemId: openItems[0]!.id,
            actionType: "resume_after_auth",
          });
          expect(resolveRes.resolved).toBe(true);
          yield* Deferred.await(resumedStep4Done);

          const executedAfter = yield* Ref.get(executedRef);
          expect(executedAfter.map((e) => e.stepId)).toEqual([
            "step-1",
            "step-3",
            "step-3",
            "step-4",
          ]);
          expect(executedAfter[2]?.value).toBe("INC-42");

          const gateEvents = yield* Ref.get(gateEventsRef);
          expect(gateEvents).toEqual([
            "begin:tab-portal-1",
            "clear:tab-portal-1",
            "release:tab-portal-1",
          ]);

          // 3. Reject missing template parameter before executing browser steps.
          const missingParam = yield* Effect.result(
            replay.replay({
              botId: BOT_ID,
              playbookSlug: "portal-sync",
              parameters: {},
            }),
          );
          expect(missingParam._tag).toBe("Failure");
          if (missingParam._tag === "Failure") {
            expect(missingParam.failure.operation).toBe("validateParameters");
          }

          // 4. Reject paused bot before replaying.
          const profiles = yield* AgyBotProfileService.AgyBotProfileService;
          yield* profiles.setPaused(BOT_ID, true);
          const pausedReplay = yield* Effect.result(
            replay.replay({
              botId: BOT_ID,
              playbookSlug: "portal-sync",
              parameters: { org: "acme", ticketId: "INC-42" },
            }),
          );
          expect(pausedReplay._tag).toBe("Failure");
          if (pausedReplay._tag === "Failure") {
            expect(pausedReplay.failure.operation).toBe("checkBotState");
          }
          yield* profiles.setPaused(BOT_ID, false);
        }).pipe(Effect.provide(replayLayer));
      }).pipe(Effect.provide(NodeServices.layer)),
  );
});
