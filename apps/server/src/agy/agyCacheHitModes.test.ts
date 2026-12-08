import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { describe, expect, it } from "@effect/vitest";
import {
  DEFAULT_SERVER_SETTINGS,
  MessageId,
  NodeId,
  ProjectId,
  ProviderDriverKind,
  ProviderInstanceId,
  ProviderSessionId,
  RunAttemptId,
  RunId,
  ThreadId,
  type OrchestrationV2ProviderThread,
  type OrchestrationV2ProviderTurn,
} from "@t3tools/contracts";
import type * as AcpSessionRuntime from "@t3tools/provider-acp/server/AcpSessionRuntime";
import { AcpProviderCapabilitiesV2, makeAcpAdapterV2 } from "@t3tools/provider-acp/server/adapter";
import * as IdAllocator from "@t3tools/provider-core/server/IdAllocator";
import * as McpProviderSessions from "@t3tools/provider-core/server/McpProviderSessions";
import * as ProviderAdapter from "@t3tools/provider-core/server/ProviderAdapter";
import * as ProviderHost from "@t3tools/provider-core/server/ProviderHost";
import { t3AcpStaticSystemPrompt } from "@t3tools/provider-core/server/orchestrationInstructions";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";
import type * as EffectAcpSchema from "effect-acp/schema";

import * as McpToolExposure from "../mcp/McpToolExposure.ts";
import { expandAgyCommandText } from "./agyPromptExpansion.ts";
import { SWARM_WORKER_PREAMBLE } from "./agyPrompts.ts";

const tokenize = (text: string): number => Math.max(1, Math.ceil(text.length / 4));

const longestCommonPrefixLen = (a: string, b: string): number => {
  const limit = Math.min(a.length, b.length);
  let i = 0;
  while (i < limit && a.charCodeAt(i) === b.charCodeAt(i)) i += 1;
  return i;
};

const ALL_TOOL_NAMES = [
  "tool_search",
  "tool_call",
  "orchestrator_capabilities",
  "delegate_task",
  "task_status",
  "t3_swarm",
  "post_message",
  "read_board",
  "swarm_wait",
  "preview_open",
] as const;

const SYSTEM_FILLER = "A".repeat(30_000 * 4); // Realistic ~30k-token static Antigravity system/tool prefix

describe("Antigravity >=98% steady-state cache-hit verification across all 5 modes", () => {
  it.effect(
    "maintains >=98% cachedInputTokens/inputTokens across normal thread, subagent delegate_task, swarm workers/fork, /boost, and /teamwork",
    () =>
      Effect.gen(function* () {
        const listChangedTargets: Array<McpToolExposure.ListChangedTarget | undefined> = [];
        const exposure = McpToolExposure.make(
          () => [],
          (target) =>
            Effect.sync(() => {
              listChangedTargets.push(target);
            }),
        );

        const listedToolsSignature = (
          providerSessionId: string,
          threadId: ThreadId,
          options: {
            readonly includeSwarmTools: boolean;
            readonly pinnedIncludeSwarmTools?: boolean;
          },
        ): string =>
          ALL_TOOL_NAMES.filter((name) =>
            exposure.isListed(providerSessionId, name, "deferred-proxy", {
              threadId,
              includeSwarmTools: options.includeSwarmTools,
              ...(options.pinnedIncludeSwarmTools === undefined
                ? {}
                : { pinnedIncludeSwarmTools: options.pinnedIncludeSwarmTools }),
            }),
          ).join(",");

        // Strict synthetic KV-cache prefix-matching ACP server:
        // Models Gemini/Antigravity implicit prefix caching across sessions sharing an exact
        // (systemPrompt + serializedTools + mode + model + promptPrefix) byte prefix.
        interface SyntheticSession {
          readonly systemPrompt: string;
          readonly toolsSignature: string;
          mode: string;
          model: string;
          history: string;
        }
        const sessions = new Map<string, SyntheticSession>();
        const globalCachedKeys: Array<string> = [];
        const setModeCalls: Array<string> = [];
        const sentPromptsBySession = new Map<string, Array<string>>();
        let sessionCounter = 0;
        let activeSessionId = "";
        let nextSessionSpec: { readonly systemPrompt: string; readonly toolsSignature: string } = {
          systemPrompt: "",
          toolsSignature: "",
        };
        let onUpdate:
          | ((notification: EffectAcpSchema.SessionNotification) => Effect.Effect<void>)
          | undefined;

        const buildKey = (s: SyntheticSession): string =>
          `SYS:${s.systemPrompt}|TOOLS:${s.toolsSignature}|MODE:${s.mode}|MODEL:${s.model}|HIST:${s.history}`;

        const initResult = {
          protocolVersion: 2,
          agentCapabilities: {
            loadSession: true,
            sessionCapabilities: { resume: {}, fork: {} },
            mcpCapabilities: { http: true },
            _meta: { antigravity: { systemPrompt: { append: true } } },
          },
        };

        const makeStartResult = (sessionId: string) =>
          ({
            sessionId,
            initializeResult: initResult,
            sessionSetupResult: {
              sessionId,
              configOptions: [],
              models: null,
              modes: {
                currentModeId: sessions.get(sessionId)?.mode ?? "default",
                availableModes: [
                  { id: "default", name: "Default" },
                  { id: "plan", name: "Plan" },
                ],
              },
            },
            modelConfigId: undefined,
          }) as unknown as AcpSessionRuntime.AcpSessionRuntimeStartResult;

        const makeMockRuntime = (): AcpSessionRuntime.AcpSessionRuntime["Service"] =>
          ({
            start: () =>
              Effect.sync(() => {
                if (!activeSessionId || !sessions.has(activeSessionId)) {
                  sessionCounter += 1;
                  activeSessionId = `agy-mode-session-${sessionCounter}`;
                  sessions.set(activeSessionId, {
                    systemPrompt: nextSessionSpec.systemPrompt,
                    toolsSignature: nextSessionSpec.toolsSignature,
                    mode: "default",
                    model: "gemini-4-neon",
                    history: "",
                  });
                }
                return makeStartResult(activeSessionId);
              }),
            resumeSession: (sessionId: string) =>
              Effect.sync(() => {
                activeSessionId = sessionId;
                return makeStartResult(sessionId);
              }),
            forkSession: (sourceSessionId: string) =>
              Effect.sync(() => {
                sessionCounter += 1;
                const forkedId = `agy-mode-fork-${sessionCounter}`;
                const source = sessions.get(sourceSessionId)!;
                sessions.set(forkedId, { ...source });
                activeSessionId = forkedId;
                return makeStartResult(forkedId);
              }),
            getEvents: () => Stream.empty,
            drainEvents: Effect.void,
            getModeState: Effect.sync(() => ({
              currentModeId: sessions.get(activeSessionId)?.mode ?? "default",
              availableModes: [
                { id: "default", name: "Default" },
                { id: "plan", name: "Plan" },
              ],
            })),
            getConfigOptions: Effect.succeed([]),
            configOptionChanges: Stream.empty,
            setConfigOption: () => Effect.succeed([]),
            setModel: (model: string) =>
              Effect.sync(() => {
                const s = sessions.get(activeSessionId);
                if (s) s.model = model;
              }),
            setMode: (modeId: string) =>
              Effect.sync(() => {
                setModeCalls.push(modeId);
                const s = sessions.get(activeSessionId);
                if (s) s.mode = modeId;
              }),
            cancel: Effect.void,
            prompt: (payload: { readonly prompt: ReadonlyArray<{ readonly text?: string }> }) =>
              Effect.gen(function* () {
                const s = sessions.get(activeSessionId)!;
                const promptText = payload.prompt.map((b) => b.text ?? "").join("\n");
                const list = sentPromptsBySession.get(activeSessionId) ?? [];
                list.push(promptText);
                sentPromptsBySession.set(activeSessionId, list);

                s.history += `\nUSER:${promptText}\n`;
                const nextKey = buildKey(s);

                // Best matching cached KV prefix across all prior prompts in the implicit prefix cache
                let bestCommonChars = 0;
                for (const cached of globalCachedKeys) {
                  const common = longestCommonPrefixLen(cached, nextKey);
                  if (common > bestCommonChars) bestCommonChars = common;
                }
                const cachedReadTokens =
                  bestCommonChars === 0 ? 0 : tokenize(nextKey.slice(0, bestCommonChars));
                const uncachedInputTokens = tokenize(nextKey.slice(bestCommonChars));
                const outputTokens = 24;

                s.history += "ASSISTANT:Done.\n";
                globalCachedKeys.push(nextKey);
                globalCachedKeys.push(buildKey(s));

                if (onUpdate) {
                  yield* onUpdate({
                    sessionId: activeSessionId,
                    update: {
                      sessionUpdate: "agent_message_chunk",
                      content: { type: "text", text: "Done." },
                    },
                  });
                  yield* onUpdate({
                    sessionId: activeSessionId,
                    update: {
                      sessionUpdate: "usage_update",
                      used: cachedReadTokens + uncachedInputTokens + outputTokens,
                      size: 550_000,
                    },
                  });
                }
                return {
                  stopReason: "end_turn" as const,
                  usage: {
                    inputTokens: uncachedInputTokens,
                    cachedReadTokens,
                    cachedWriteTokens: 0,
                    outputTokens,
                    totalTokens: cachedReadTokens + uncachedInputTokens + outputTokens,
                  },
                };
              }),
            handleSessionUpdate: (
              handler: (notification: EffectAcpSchema.SessionNotification) => Effect.Effect<void>,
            ) =>
              Effect.sync(() => {
                onUpdate = handler;
              }),
            handleRequestPermission: () => Effect.void,
            handleWriteTextFile: () => Effect.void,
            handleElicitation: () => Effect.void,
            handleElicitationComplete: () => Effect.void,
            handleMcpConnect: () => Effect.void,
            handleMcpMessage: () => Effect.void,
            handleMcpDisconnect: () => Effect.void,
            handleMcpNotification: () => Effect.void,
            handleReadTextFile: () => Effect.void,
            handleCreateTerminal: () => Effect.void,
            handleTerminalOutput: () => Effect.void,
            handleTerminalWaitForExit: () => Effect.void,
            handleTerminalKill: () => Effect.void,
            handleTerminalRelease: () => Effect.void,
            handleUnknownExtRequest: () => Effect.void,
            handleUnknownExtNotification: () => Effect.void,
            handleExtRequest: () => Effect.void,
            handleExtNotification: () => Effect.void,
          }) as unknown as AcpSessionRuntime.AcpSessionRuntime["Service"];

        const adapter = yield* makeAcpAdapterV2({
          instanceId: ProviderInstanceId.make("agy-5mode-cache-test"),
          selfInvocation: { command: process.execPath, entrypoint: undefined },
          flavor: {
            driver: ProviderDriverKind.make("antigravity"),
            capabilities: {
              ...AcpProviderCapabilitiesV2,
              threads: { ...AcpProviderCapabilitiesV2.threads, canForkThread: true },
            },
            mcpOverHttp: true,
            acceptsUnadvertisedHttpMcp: true,
            preferResumeSession: true,
            reportsPerTurnPromptUsage: true,
            geminiPromptUsage: true,
            enforcePlanModeViaInterceptors: true,
            sessionModeForPolicy: () => "default",
            clientFileSystem: {
              readTextFile: () => Effect.succeed({ content: "ok" }),
              writeTextFile: () => Effect.succeed({}),
            },
            makeRuntime: () => Effect.succeed(makeMockRuntime()),
          },
        });

        const modelSelection = {
          instanceId: ProviderInstanceId.make("agy-5mode-cache-test"),
          model: "gemini-4-neon",
        };
        const planPolicy = ProviderAdapter.ProviderAdapterV2RuntimePolicy.make({
          runtimeMode: "full-access",
          interactionMode: "plan",
          cwd: process.cwd(),
        });
        const defaultPolicy = ProviderAdapter.ProviderAdapterV2RuntimePolicy.make({
          runtimeMode: "full-access",
          interactionMode: "default",
          cwd: process.cwd(),
        });
        const now = yield* DateTime.now;

        type OpenSession = Effect.Success<ReturnType<typeof adapter.openSession>>;
        const runTurn = (
          session: OpenSession,
          providerThread: OrchestrationV2ProviderThread,
          threadId: ThreadId,
          policy: ProviderAdapter.ProviderAdapterV2RuntimePolicy,
          ordinal: number,
          text: string,
          swarmMember = false,
        ) =>
          Effect.gen(function* () {
            const turnDone = yield* Deferred.make<{
              readonly turn: OrchestrationV2ProviderTurn;
              readonly thread: OrchestrationV2ProviderThread;
            }>();
            let latestTurn: OrchestrationV2ProviderTurn | undefined;
            let latestThread: OrchestrationV2ProviderThread = providerThread;
            const fiber = yield* session.events.pipe(
              Stream.runForEach((event) => {
                if (event.type === "provider_turn.updated") {
                  latestTurn = event.providerTurn;
                } else if (event.type === "provider_thread.updated") {
                  latestThread = event.providerThread;
                } else if (event.type === "turn.terminal") {
                  return Deferred.succeed(turnDone, {
                    turn: latestTurn!,
                    thread: latestThread,
                  }).pipe(Effect.asVoid);
                }
                return Effect.void;
              }),
              Effect.forkScoped,
            );
            yield* session.startTurn({
              appThread: {
                createdBy: "user",
                creationSource: "web",
                id: threadId,
                projectId: ProjectId.make("project-5mode"),
                title: "5-mode cache test",
                providerInstanceId: modelSelection.instanceId,
                modelSelection,
                runtimeMode: policy.runtimeMode,
                interactionMode: policy.interactionMode,
                branch: null,
                worktreePath: null,
                activeProviderThreadId: providerThread.id,
                lineage: {
                  rootThreadId: threadId,
                  parentThreadId: null,
                  relationshipToParent: null,
                  depth: 0,
                  swarmMember,
                },
                createdAt: now,
                updatedAt: now,
              } as unknown as ProviderAdapter.ProviderAdapterV2TurnInput["appThread"],
              threadId,
              runId: RunId.make(`run-${threadId}-${ordinal}`),
              runOrdinal: ordinal,
              providerTurnOrdinal: ordinal,
              attemptId: RunAttemptId.make(`attempt-${threadId}-${ordinal}`),
              rootNodeId: NodeId.make(`node-${threadId}-${ordinal}`),
              providerThread,
              message: {
                createdBy: "user",
                creationSource: "web",
                messageId: MessageId.make(`msg-${threadId}-${ordinal}`),
                text,
                attachments: [],
              },
              modelSelection,
              runtimePolicy: policy,
            });
            const result = yield* Deferred.await(turnDone);
            yield* Fiber.interrupt(fiber);
            return result;
          });

        const ratioOf = (turn: OrchestrationV2ProviderTurn): number =>
          (turn.turnTokenUsage?.cachedInputTokens ?? 0) / (turn.turnTokenUsage?.inputTokens ?? 1);

        const modeRatios = new Map<string, Array<number>>();
        const recordRatio = (mode: string, turn: OrchestrationV2ProviderTurn) => {
          const list = modeRatios.get(mode) ?? [];
          list.push(ratioOf(turn));
          modeRatios.set(mode, list);
        };

        const staticNormalSys =
          SYSTEM_FILLER +
          (t3AcpStaticSystemPrompt({
            hasT3Mcp: true,
            hasDeviceTools: false,
            toolExposure: "deferred-proxy",
            isSwarmMember: false,
            mcpOverHttp: true,
          }) ?? "");
        const staticSwarmWorkerSys =
          SYSTEM_FILLER +
          (t3AcpStaticSystemPrompt({
            hasT3Mcp: true,
            hasDeviceTools: false,
            toolExposure: "deferred-proxy",
            isSwarmMember: true,
            mcpOverHttp: true,
          }) ?? "");

        // Mode 1: Normal Thread (multi-turn, Plan <-> Default toggle, idle resume)
        // + Mode 2: Subagent delegate_task (forkFromParent + continueTaskId reuse)
        const normalThreadId = ThreadId.make("thread-mode-normal");
        exposure.trackDeferredThread(normalThreadId, "deferred-proxy");
        nextSessionSpec = {
          systemPrompt: staticNormalSys,
          toolsSignature: listedToolsSignature("ps-normal-1", normalThreadId, {
            includeSwarmTools: false,
          }),
        };
        activeSessionId = "";

        let normalSavedPt!: OrchestrationV2ProviderThread;
        yield* Effect.scoped(
          Effect.gen(function* () {
            const session = yield* adapter.openSession({
              threadId: normalThreadId,
              providerSessionId: ProviderSessionId.make("ps-normal-1"),
              modelSelection,
              runtimePolicy: planPolicy,
            });
            const pt0 = yield* session.ensureThread({
              threadId: normalThreadId,
              modelSelection,
              runtimePolicy: planPolicy,
            });
            const t1 = yield* runTurn(session, pt0, normalThreadId, planPolicy, 1, "Explore repo");
            const t2 = yield* runTurn(
              session,
              t1.thread,
              normalThreadId,
              planPolicy,
              2,
              "Draft plan",
            );
            recordRatio("normal", t2.turn);
            const t3 = yield* runTurn(
              session,
              t2.thread,
              normalThreadId,
              defaultPolicy,
              3,
              "Apply fix",
            );
            recordRatio("normal", t3.turn);
            normalSavedPt = t3.thread;
          }),
        );

        // Idle resume (Normal Turn 4) + Subagent delegate_task (forkFromParent Turn 1 + continueTaskId Turn 2)
        yield* Effect.scoped(
          Effect.gen(function* () {
            const initialNativeThreadId = normalSavedPt.nativeThreadRef?.nativeId;
            const resumed = yield* adapter.openSession({
              threadId: normalThreadId,
              providerSessionId: ProviderSessionId.make("ps-normal-2"),
              modelSelection,
              runtimePolicy: defaultPolicy,
              ...(initialNativeThreadId ? { initialNativeThreadId } : {}),
            });
            const resumedPt = yield* resumed.resumeThread({
              providerThread: normalSavedPt,
              modelSelection,
              runtimePolicy: defaultPolicy,
            });
            const t4 = yield* runTurn(
              resumed,
              resumedPt,
              normalThreadId,
              defaultPolicy,
              4,
              "Resume normal thread",
            );
            recordRatio("normal", t4.turn);

            // MODE 2: Subagent delegate_task with forkFromParent: true -> Turn 1 hits parent KV cache,
            // followed by continueTaskId -> Turn 2 hits subagent's warm KV cache!
            const subagentThreadId = ThreadId.make("thread-mode-subagent");
            const subagentPt = yield* resumed.forkThread({
              sourceProviderThread: t4.thread,
              targetThreadId: subagentThreadId,
            });
            const subT1 = yield* runTurn(
              resumed,
              subagentPt,
              subagentThreadId,
              defaultPolicy,
              1,
              "Investigate cache telemetry edge cases",
            );
            recordRatio("subagent_delegate_task", subT1.turn);
            const subT2 = yield* runTurn(
              resumed,
              subT1.thread,
              subagentThreadId,
              defaultPolicy,
              2,
              "Continue via continueTaskId: also check fork inheritance",
            );
            recordRatio("subagent_delegate_task", subT2.turn);
          }),
        );

        // Mode 3: Swarm (coordinator + fork:"coordinator" + heterogeneous workers:[...] with sharedBrief)
        const swarmCoordThreadId = ThreadId.make("thread-mode-swarm-coord");
        const swarmCoordTools = listedToolsSignature("ps-swarm-coord", swarmCoordThreadId, {
          includeSwarmTools: true,
        });
        nextSessionSpec = {
          systemPrompt: staticNormalSys,
          toolsSignature: swarmCoordTools,
        };
        activeSessionId = "";

        yield* Effect.scoped(
          Effect.gen(function* () {
            const coordSession = yield* adapter.openSession({
              threadId: swarmCoordThreadId,
              providerSessionId: ProviderSessionId.make("ps-swarm-coord"),
              modelSelection,
              runtimePolicy: defaultPolicy,
            });
            const coordPt0 = yield* coordSession.ensureThread({
              threadId: swarmCoordThreadId,
              modelSelection,
              runtimePolicy: defaultPolicy,
            });
            const swarmPrompt =
              expandAgyCommandText("/swarm verify cache hit", {
                driver: "antigravity",
                nativeGoals: true,
              }) ?? "/swarm verify cache hit";
            const coordT1 = yield* runTurn(
              coordSession,
              coordPt0,
              swarmCoordThreadId,
              defaultPolicy,
              1,
              swarmPrompt,
            );
            const coordT2 = yield* runTurn(
              coordSession,
              coordT1.thread,
              swarmCoordThreadId,
              defaultPolicy,
              2,
              "[swarm] New on the board for you, coordinator:\n#2 worker-a: ready",
            );
            recordRatio("swarm_fork_coordinator", coordT2.turn);

            // Worker forked from coordinator (fork: "coordinator"): inherits system prompt, tools & acpDeliveredState
            const forkWorkerThreadId = ThreadId.make("thread-mode-swarm-fork-worker");
            const forkWorkerPt = yield* coordSession.forkThread({
              sourceProviderThread: coordT2.thread,
              targetThreadId: forkWorkerThreadId,
            });
            const forkWorkerT1 = yield* runTurn(
              coordSession,
              forkWorkerPt,
              forkWorkerThreadId,
              defaultPolicy,
              1,
              "Execute forked coordinator task",
              true,
            );
            recordRatio("swarm_fork_coordinator", forkWorkerT1.turn);
            const forkWorkerT2 = yield* runTurn(
              coordSession,
              forkWorkerT1.thread,
              forkWorkerThreadId,
              defaultPolicy,
              2,
              "[swarm] Follow-up board post for forked worker",
              true,
            );
            recordRatio("swarm_fork_coordinator", forkWorkerT2.turn);
          }),
        );

        // Heterogeneous workers:[...] sharing top-level sharedBrief BEFORE <worker_identity>
        const sharedBrief =
          "Architecture invariants, shared test commands, and constraints.\n".repeat(40);
        const makeWorkerPrompt = (name: string, part: string) =>
          `${SWARM_WORKER_PREAMBLE({
            name,
            swarmTitle: "Cache Test Swarm",
            adder: "coordinator",
            readOnly: false,
            canManage: false,
            scratchDir: `/tmp/scratch/${name}`,
            sharedDir: "/tmp/shared",
            sharedBrief,
          })}\n\n## Your part\n${part}`;

        const workerAlphaPrompt = makeWorkerPrompt("worker-alpha", "Audit module A");
        const workerBetaPrompt = makeWorkerPrompt("worker-beta", "Audit module B");
        const identityTag = "<worker_identity>";
        expect(workerAlphaPrompt.slice(0, workerAlphaPrompt.indexOf(identityTag))).toBe(
          workerBetaPrompt.slice(0, workerBetaPrompt.indexOf(identityTag)),
        );

        const workerAlphaThreadId = ThreadId.make("thread-mode-worker-alpha");
        const workerBetaThreadId = ThreadId.make("thread-mode-worker-beta");
        const workerTools = listedToolsSignature("ps-worker-alpha", workerAlphaThreadId, {
          includeSwarmTools: true,
        });
        expect(
          listedToolsSignature("ps-worker-beta", workerBetaThreadId, { includeSwarmTools: true }),
        ).toBe(workerTools);

        // Worker Alpha primes the shared worker KV prefix (staticSwarmWorkerSys + workerTools + sharedBrief)
        nextSessionSpec = { systemPrompt: staticSwarmWorkerSys, toolsSignature: workerTools };
        activeSessionId = "";
        yield* Effect.scoped(
          Effect.gen(function* () {
            const sA = yield* adapter.openSession({
              threadId: workerAlphaThreadId,
              providerSessionId: ProviderSessionId.make("ps-worker-alpha"),
              modelSelection,
              runtimePolicy: defaultPolicy,
            });
            const ptA0 = yield* sA.ensureThread({
              threadId: workerAlphaThreadId,
              modelSelection,
              runtimePolicy: defaultPolicy,
            });
            const a1 = yield* runTurn(
              sA,
              ptA0,
              workerAlphaThreadId,
              defaultPolicy,
              1,
              workerAlphaPrompt,
              true,
            );
            const a2 = yield* runTurn(
              sA,
              a1.thread,
              workerAlphaThreadId,
              defaultPolicy,
              2,
              "[swarm] Board wake for worker-alpha",
              true,
            );
            recordRatio("swarm_workers_shared_brief", a2.turn);
          }),
        );

        // Worker Beta starts fresh session but reuses Worker Alpha's shared KV prefix on Turn 1!
        nextSessionSpec = { systemPrompt: staticSwarmWorkerSys, toolsSignature: workerTools };
        activeSessionId = "";
        yield* Effect.scoped(
          Effect.gen(function* () {
            const sB = yield* adapter.openSession({
              threadId: workerBetaThreadId,
              providerSessionId: ProviderSessionId.make("ps-worker-beta"),
              modelSelection,
              runtimePolicy: defaultPolicy,
            });
            const ptB0 = yield* sB.ensureThread({
              threadId: workerBetaThreadId,
              modelSelection,
              runtimePolicy: defaultPolicy,
            });
            const b1 = yield* runTurn(
              sB,
              ptB0,
              workerBetaThreadId,
              defaultPolicy,
              1,
              workerBetaPrompt,
              true,
            );
            // Cross-worker sharedBrief prefix hit even on Worker Beta's Turn 1!
            recordRatio("swarm_workers_shared_brief", b1.turn);
            const b2 = yield* runTurn(
              sB,
              b1.thread,
              workerBetaThreadId,
              defaultPolicy,
              2,
              "[swarm] Board wake for worker-beta",
              true,
            );
            recordRatio("swarm_workers_shared_brief", b2.turn);
          }),
        );

        // Mode 4: /boost (multi-round warm reuse, frozen deferred-proxy MCP list)
        const boostThreadId = ThreadId.make("thread-mode-boost");
        exposure.trackDeferredThread(boostThreadId, "deferred-proxy");
        yield* exposure.notifySwarmAvailable(boostThreadId);
        const boostToolsBefore = listedToolsSignature("ps-boost", boostThreadId, {
          includeSwarmTools: true,
        });
        const boostToolsAfterDone = listedToolsSignature("ps-boost-rotated", boostThreadId, {
          includeSwarmTools: false,
        });
        expect(boostToolsAfterDone).toBe(boostToolsBefore);

        nextSessionSpec = { systemPrompt: staticNormalSys, toolsSignature: boostToolsBefore };
        activeSessionId = "";
        yield* Effect.scoped(
          Effect.gen(function* () {
            const sBoost = yield* adapter.openSession({
              threadId: boostThreadId,
              providerSessionId: ProviderSessionId.make("ps-boost"),
              modelSelection,
              runtimePolicy: defaultPolicy,
            });
            const pt0 = yield* sBoost.ensureThread({
              threadId: boostThreadId,
              modelSelection,
              runtimePolicy: defaultPolicy,
            });
            const boostPrompt =
              expandAgyCommandText("/boost harden cache pipeline", {
                driver: "antigravity",
                nativeGoals: true,
              }) ?? "/boost harden cache pipeline";
            expect(boostPrompt).toContain("<boost>");
            const r1 = yield* runTurn(sBoost, pt0, boostThreadId, defaultPolicy, 1, boostPrompt);
            const r2 = yield* runTurn(
              sBoost,
              r1.thread,
              boostThreadId,
              defaultPolicy,
              2,
              "[swarm] Round 1 challenger critique posted; reuse warm challenger for Round 2.",
            );
            recordRatio("boost", r2.turn);
            const r3 = yield* runTurn(
              sBoost,
              r2.thread,
              boostThreadId,
              defaultPolicy,
              3,
              "[swarm] Round 2 verified; synthesize final recommendation.",
            );
            recordRatio("boost", r3.turn);
          }),
        );

        // Mode 5: /teamwork (multi-milestone warm reuse, frozen deferred-proxy MCP list)
        const teamworkThreadId = ThreadId.make("thread-mode-teamwork");
        exposure.trackDeferredThread(teamworkThreadId, "deferred-proxy");
        yield* exposure.notifySwarmAvailable(teamworkThreadId);
        const teamworkToolsBefore = listedToolsSignature("ps-teamwork", teamworkThreadId, {
          includeSwarmTools: true,
        });
        const teamworkToolsAfterDone = listedToolsSignature(
          "ps-teamwork-rotated",
          teamworkThreadId,
          {
            includeSwarmTools: false,
          },
        );
        expect(teamworkToolsAfterDone).toBe(teamworkToolsBefore);

        nextSessionSpec = { systemPrompt: staticNormalSys, toolsSignature: teamworkToolsBefore };
        activeSessionId = "";
        yield* Effect.scoped(
          Effect.gen(function* () {
            const sTeam = yield* adapter.openSession({
              threadId: teamworkThreadId,
              providerSessionId: ProviderSessionId.make("ps-teamwork"),
              modelSelection,
              runtimePolicy: defaultPolicy,
            });
            const pt0 = yield* sTeam.ensureThread({
              threadId: teamworkThreadId,
              modelSelection,
              runtimePolicy: defaultPolicy,
            });
            const teamworkPrompt =
              expandAgyCommandText("/teamwork ship release v2", {
                driver: "antigravity",
                nativeGoals: true,
              }) ?? "/teamwork ship release v2";
            expect(teamworkPrompt).toContain("<teamwork>");
            const m1 = yield* runTurn(
              sTeam,
              pt0,
              teamworkThreadId,
              defaultPolicy,
              1,
              teamworkPrompt,
            );
            const m2 = yield* runTurn(
              sTeam,
              m1.thread,
              teamworkThreadId,
              defaultPolicy,
              2,
              "[swarm] Milestone 1 complete; reuse warm orchestrator and sentinel for Milestone 2.",
            );
            recordRatio("teamwork", m2.turn);
            const m3 = yield* runTurn(
              sTeam,
              m2.thread,
              teamworkThreadId,
              defaultPolicy,
              3,
              "[swarm] Milestone 2 review gate passed; finalize handoff.",
            );
            recordRatio("teamwork", m3.turn);
          }),
        );

        // Global invariants across all 5 modes:
        expect(setModeCalls).toEqual([]);
        expect(listChangedTargets).toEqual([]);

        // Assert every single steady-state turn across ALL 5 modes hits >= 98% KV-cache reuse!
        const expectedModes = [
          "normal",
          "subagent_delegate_task",
          "swarm_fork_coordinator",
          "swarm_workers_shared_brief",
          "boost",
          "teamwork",
        ] as const;
        for (const mode of expectedModes) {
          const ratios = modeRatios.get(mode) ?? [];
          expect(ratios.length, `${mode} should have steady-state measurements`).toBeGreaterThan(0);
          for (const ratio of ratios) {
            expect(ratio, `${mode} steady-state cache hit ratio`).toBeGreaterThanOrEqual(0.98);
          }
        }
      }).pipe(
        Effect.scoped,
        Effect.provide(
          Layer.mergeAll(
            NodeServices.layer,
            NodeCrypto.layer,
            IdAllocator.layer,
            McpProviderSessions.layer,
            Layer.unwrap(
              Effect.gen(function* () {
                const fileSystem = yield* FileSystem.FileSystem;
                const stateDir = yield* fileSystem.makeTempDirectoryScoped({
                  prefix: "agy-5mode-cache-test-",
                });
                return Layer.mock(ProviderHost.ProviderHost)({
                  paths: {
                    cwd: process.cwd(),
                    baseDir: stateDir,
                    stateDir,
                    providerStatusCacheDir: stateDir,
                    attachmentsDir: stateDir,
                  },
                  settings: {
                    get: Effect.succeed(DEFAULT_SERVER_SETTINGS),
                    withSnapshot: (use) => use(DEFAULT_SERVER_SETTINGS),
                    changes: Stream.empty,
                    subscribe: Effect.succeed(Stream.empty),
                  },
                  resolveAttachmentPath: () => null,
                });
              }),
            ).pipe(Layer.provide(NodeServices.layer)),
          ),
        ),
      ),
  );
});
