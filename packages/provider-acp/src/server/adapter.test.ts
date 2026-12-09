import { describe, expect, it } from "@effect/vitest";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Queue from "effect/Queue";
import * as Stream from "effect/Stream";
import { TestClock } from "effect/testing";

import {
  DEFAULT_SERVER_SETTINGS,
  EnvironmentId,
  McpServerName,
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
import * as IdAllocator from "@t3tools/provider-core/server/IdAllocator";
import * as McpProviderSessions from "@t3tools/provider-core/server/McpProviderSessions";
import * as ProviderAdapter from "@t3tools/provider-core/server/ProviderAdapter";
import * as ProviderHost from "@t3tools/provider-core/server/ProviderHost";
import { makeProviderFailure } from "@t3tools/provider-core/server/failure";
import type * as AcpSessionRuntime from "./AcpSessionRuntime.ts";
import type * as EffectAcpErrors from "effect-acp/errors";
import type * as EffectAcpSchema from "effect-acp/schema";
import type * as EffectAcpCompat from "effect-acp/compat";

import {
  AcpProviderCapabilitiesV2,
  acpMcpContext,
  acpPerTurnPromptUsage,
  acpUnnamedTextEndsInsideCode,
  isAcpPlanModeBlockedToolCall,
  makeAcpAdapterV2,
  mergeTurnTokenUsageIntoContextUsage,
} from "./adapter.ts";

describe("acpMcpContext", () => {
  it("reaches gateway-routed servers over the stdio bridge when the agent takes no HTTP", () => {
    const endpoint = "http://127.0.0.1:3773/mcp";
    const context = acpMcpContext(
      {
        environmentId: EnvironmentId.make("environment"),
        threadId: ThreadId.make("thread"),
        providerSessionId: "session",
        providerInstanceId: ProviderInstanceId.make("fx"),
        endpoint,
        authorizationHeader: "Bearer session",
        browserToolsAvailable: false,
        tools: {
          servers: [
            {
              name: McpServerName.make("notes"),
              transport: {
                type: "http",
                url: `${endpoint}/up/notes`,
                headers: [{ name: "Authorization", value: "Bearer session", sensitive: true }],
              },
            },
          ],
          disabledSkills: [],
          fingerprint: "",
        },
      },
      { command: "/usr/bin/t3", entrypoint: undefined },
      true,
      undefined,
      undefined,
    );
    const bridged = context.servers.find((server) => server.name === "notes");
    expect(bridged).toMatchObject({
      command: "/usr/bin/t3",
      env: expect.arrayContaining([
        { name: "T3_ACP_MCP_ENDPOINT", value: `${endpoint}/up/notes` },
        { name: "T3_ACP_MCP_AUTHORIZATION", value: "Bearer session" },
      ]),
    });
    // An agent that takes HTTP gets the gateway address directly.
    expect(context.httpServers.find((server) => server.name === "notes")).toMatchObject({
      type: "http",
      url: `${endpoint}/up/notes`,
    });
    expect(context.processEnvironment?.T3_ACP_MCP_AUTHORIZATION).toBe("Bearer session");
  });

  it("omits per-thread processEnvironment when mcpOverHttp and acceptsUnadvertisedHttpMcp are active (RC-4)", () => {
    const endpoint = "http://127.0.0.1:3773/mcp";
    const context = acpMcpContext(
      {
        environmentId: EnvironmentId.make("environment"),
        threadId: ThreadId.make("thread-http"),
        providerSessionId: "session-http",
        providerInstanceId: ProviderInstanceId.make("antigravity"),
        endpoint,
        authorizationHeader: "Bearer http-only-token",
        browserToolsAvailable: false,
      },
      { command: "/usr/bin/t3", entrypoint: undefined },
      true,
      "proxy",
      undefined,
      undefined,
      true,
    );
    expect(context.processEnvironment).toBeUndefined();
    expect(context.terminalEnvironment?.T3CODE_THREAD_ID).toBe("thread-http");
    expect(context.terminalEnvironment?.T3_ACP_MCP_AUTHORIZATION).toBe("Bearer http-only-token");
    expect(context.httpServers).toEqual([
      expect.objectContaining({
        type: "http",
        name: "t3-code",
        url: endpoint,
        headers: expect.arrayContaining([
          { name: "Authorization", value: "Bearer http-only-token" },
        ]),
      }),
    ]);
  });
});

describe("RC-7 usage math & ThreadTokenUsageSnapshot cache telemetry", () => {
  it("includes cachedWriteTokens in geminiPromptUsage inputTokens without undercounting", () => {
    expect(
      acpPerTurnPromptUsage(
        {
          inputTokens: 100,
          cachedReadTokens: 9_800,
          cachedWriteTokens: 100,
          outputTokens: 50,
          totalTokens: 10_050,
        },
        false,
        "completed",
        true,
      ),
    ).toEqual({
      usageScope: "main_agent",
      usageStatus: "complete",
      hasSubagents: false,
      inputTokens: 10_000,
      outputTokens: 50,
      cachedInputTokens: 9_800,
      cacheCreationTokens: 100,
    });

    // When cachedWriteTokens exceeds uncached inputTokens, cacheCreationTokens must not be clamped to uncached input.
    expect(
      acpPerTurnPromptUsage(
        {
          inputTokens: 50,
          cachedReadTokens: 9_800,
          cachedWriteTokens: 150,
          outputTokens: 40,
          totalTokens: 10_040,
        },
        false,
        "completed",
        true,
      ),
    ).toMatchObject({
      inputTokens: 10_000,
      cachedInputTokens: 9_800,
      cacheCreationTokens: 150,
    });
  });

  it("merges per-turn cache metrics into ThreadTokenUsageSnapshot cumulatively and per-turn", () => {
    const turn1 = mergeTurnTokenUsageIntoContextUsage(
      { usedTokens: 10_000, maxTokens: 550_000 },
      {
        usageScope: "main_agent",
        usageStatus: "complete",
        hasSubagents: false,
        inputTokens: 10_000,
        outputTokens: 200,
        cachedInputTokens: 9_800,
        cacheCreationTokens: 100,
        reasoningTokens: 50,
      },
    );
    expect(turn1).toMatchObject({
      usedTokens: 10_000,
      maxTokens: 550_000,
      inputTokens: 10_000,
      cachedInputTokens: 9_800,
      outputTokens: 200,
      reasoningOutputTokens: 50,
      lastInputTokens: 10_000,
      lastCachedInputTokens: 9_800,
      lastOutputTokens: 200,
      lastReasoningOutputTokens: 50,
    });
    const turn2 = mergeTurnTokenUsageIntoContextUsage(turn1, {
      usageScope: "main_agent",
      usageStatus: "complete",
      hasSubagents: false,
      inputTokens: 10_500,
      outputTokens: 150,
      cachedInputTokens: 10_350,
    });
    expect(turn2).toMatchObject({
      inputTokens: 20_500,
      cachedInputTokens: 20_150,
      outputTokens: 350,
      lastInputTokens: 10_500,
      lastCachedInputTokens: 10_350,
      lastOutputTokens: 150,
    });
  });

  it("classifies mutating vs read-only tool calls for interceptor-enforced plan mode (P0-3)", () => {
    expect(isAcpPlanModeBlockedToolCall({ toolCallId: "1", kind: "edit", title: "Edit" })).toBe(
      true,
    );
    expect(isAcpPlanModeBlockedToolCall({ toolCallId: "2", kind: "delete", title: "Delete" })).toBe(
      true,
    );
    expect(
      isAcpPlanModeBlockedToolCall({ toolCallId: "3", kind: "execute", title: "Run shell" }),
    ).toBe(true);
    expect(
      isAcpPlanModeBlockedToolCall({
        toolCallId: "4",
        kind: "other",
        title: "Run mcp_agy-fast_fast_apply_edits",
      }),
    ).toBe(true);
    expect(isAcpPlanModeBlockedToolCall({ toolCallId: "5", kind: "read", title: "Read" })).toBe(
      false,
    );
    expect(
      isAcpPlanModeBlockedToolCall({
        toolCallId: "6",
        kind: "other",
        title: "Run mcp_agy-fast_fast_batch_search",
      }),
    ).toBe(false);
  });
});

describe("acpUnnamedTextEndsInsideCode", () => {
  it("treats closed code and plain text as safe to split", () => {
    expect(acpUnnamedTextEndsInsideCode("Let me check `config.json`.")).toBe(false);
    expect(acpUnnamedTextEndsInsideCode("Use \\`escaped\\` ticks.")).toBe(false);
    expect(acpUnnamedTextEndsInsideCode("Here is the script:\n```bash\necho ok\n```\n")).toBe(
      false,
    );
    expect(acpUnnamedTextEndsInsideCode("I'll search **/*.ts for usages.")).toBe(false);
    expect(acpUnnamedTextEndsInsideCode("Checking")).toBe(false);
    expect(acpUnnamedTextEndsInsideCode("")).toBe(false);
  });
});

describe("makeAcpAdapterV2 context usage normalization", () => {
  it.effect(
    "routes usage_update, extractContextUsage, and getModelContextWindow through flavor hooks",
    () =>
      Effect.gen(function* () {
        let onUpdate:
          | ((notification: EffectAcpSchema.SessionNotification) => Effect.Effect<void>)
          | undefined;
        const stubRuntime: AcpSessionRuntime.AcpSessionRuntime["Service"] = {
          start: () =>
            Effect.succeed({
              sessionId: "acp-norm-session",
              initializeResult: { protocolVersion: 1, agentCapabilities: {} },
              sessionSetupResult: {
                sessionId: "acp-norm-session",
                configOptions: [],
                models: null,
                modes: null,
              },
              modelConfigId: undefined,
            } as unknown as AcpSessionRuntime.AcpSessionRuntimeStartResult),
          getEvents: () => Stream.empty,
          drainEvents: Effect.void,
          getModeState: Effect.undefined,
          getConfigOptions: Effect.succeed([]),
          configOptionChanges: Stream.empty,
          prompt: () => Effect.succeed({ stopReason: "end_turn" }),
          cancel: Effect.void,
          setConfigOption: () => Effect.succeed([]),
          setModel: () => Effect.void,
          setMode: () => Effect.void,
          handleSessionUpdate: (
            handler: (notification: EffectAcpSchema.SessionNotification) => Effect.Effect<void>,
          ) =>
            Effect.sync(() => {
              onUpdate = handler;
            }),
          handleRequestPermission: () => Effect.void,
          handleElicitation: () => Effect.void,
          handleElicitationComplete: () => Effect.void,
          handleMcpConnect: () => Effect.void,
          handleMcpMessage: () => Effect.void,
          handleMcpDisconnect: () => Effect.void,
          handleMcpNotification: () => Effect.void,
          handleReadTextFile: () => Effect.void,
          handleWriteTextFile: () => Effect.void,
          handleCreateTerminal: () => Effect.void,
          handleTerminalOutput: () => Effect.void,
          handleTerminalWaitForExit: () => Effect.void,
          handleTerminalKill: () => Effect.void,
          handleTerminalRelease: () => Effect.void,
          handleUnknownExtRequest: () => Effect.void,
          handleUnknownExtNotification: () => Effect.void,
          handleExtRequest: () => Effect.void,
          handleExtNotification: () => Effect.void,
        } as unknown as AcpSessionRuntime.AcpSessionRuntime["Service"];

        const adapter = yield* makeAcpAdapterV2({
          instanceId: ProviderInstanceId.make("acp-norm-test"),
          selfInvocation: { command: process.execPath, entrypoint: undefined },
          flavor: {
            driver: ProviderDriverKind.make("antigravity"),
            capabilities: AcpProviderCapabilitiesV2,
            makeRuntime: () => Effect.succeed(stubRuntime),
            getModelContextWindow: () => 550_000,
            extractContextUsage: (notification) => {
              const meta = (
                notification.update as {
                  readonly _meta?: { readonly used?: number; readonly max?: number };
                }
              )._meta;
              return meta?.used !== undefined
                ? {
                    usedTokens: meta.used,
                    ...(meta.max !== undefined ? { maxTokens: meta.max } : {}),
                  }
                : undefined;
            },
            normalizeContextUsage: (usage) => {
              const maxTokens =
                usage.maxTokens !== undefined && usage.maxTokens > 0
                  ? Math.min(usage.maxTokens, 550_000)
                  : 550_000;
              return {
                ...usage,
                maxTokens,
                ...(400_000 < maxTokens ? { autoCompactThreshold: 400_000 } : {}),
              };
            },
          },
        });

        const runtimePolicy = ProviderAdapter.ProviderAdapterV2RuntimePolicy.make({
          runtimeMode: "full-access",
          interactionMode: "default",
          cwd: process.cwd(),
        });
        const modelSelection = {
          instanceId: ProviderInstanceId.make("acp-norm-test"),
          model: "gemini-4-neon",
        };
        const threadId = ThreadId.make("thread-acp-norm");
        const session = yield* adapter.openSession({
          threadId,
          providerSessionId: ProviderSessionId.make("provider-session-acp-norm"),
          modelSelection,
          runtimePolicy,
        });
        expect(session.getModelContextWindow?.(modelSelection)).toBe(550_000);

        const events = yield* Queue.unbounded<ProviderAdapter.ProviderAdapterV2Event>();
        yield* session.events.pipe(
          Stream.runForEach((event) => Queue.offer(events, event)),
          Effect.forkScoped,
        );
        yield* session.ensureThread({ threadId, modelSelection, runtimePolicy });

        // 1) usage_update (1049k model -> capped to 550k, 400k autoCompactThreshold)
        yield* onUpdate!({
          sessionId: "acp-norm-session",
          update: {
            sessionUpdate: "usage_update",
            used: 120_000,
            size: 1_048_576,
          },
        });
        const usageEvent1 = yield* Queue.take(events);
        expect(usageEvent1.type).toBe("provider_thread.updated");
        if (usageEvent1.type === "provider_thread.updated") {
          expect(usageEvent1.providerThread.contextUsage).toEqual({
            usedTokens: 120_000,
            maxTokens: 550_000,
            autoCompactThreshold: 400_000,
          });
        }

        // 2) usage_update for smaller 200k model -> stays honest at 200k and omits 400k threshold
        yield* onUpdate!({
          sessionId: "acp-norm-session",
          update: {
            sessionUpdate: "usage_update",
            used: 80_000,
            size: 200_000,
          },
        });
        const usageEvent2 = yield* Queue.take(events);
        expect(usageEvent2.type).toBe("provider_thread.updated");
        if (usageEvent2.type === "provider_thread.updated") {
          expect(usageEvent2.providerThread.contextUsage).toEqual({
            usedTokens: 80_000,
            maxTokens: 200_000,
          });
        }

        // 3) extractContextUsage path -> also passes through normalizeContextUsage
        yield* onUpdate!({
          sessionId: "acp-norm-session",
          update: {
            sessionUpdate: "agent_message_chunk",
            content: { type: "text", text: "ok" },
            _meta: { used: 310_000, max: 562_000 },
          } as unknown as EffectAcpSchema.SessionUpdate,
        });
        const usageEvent3 = yield* Queue.take(events);
        expect(usageEvent3.type).toBe("provider_thread.updated");
        if (usageEvent3.type === "provider_thread.updated") {
          expect(usageEvent3.providerThread.contextUsage).toEqual({
            usedTokens: 310_000,
            maxTokens: 550_000,
            autoCompactThreshold: 400_000,
          });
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
                  prefix: "acp-adapter-test-",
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

describe("synthetic prefix-caching ACP server (>=98% steady-state cache hit)", () => {
  it.effect(
    "maintains >=98% cachedInputTokens/inputTokens across multi-turn, plan/default toggle, idle resume, and fork",
    () =>
      Effect.gen(function* () {
        // Synthetic prefix-caching ACP server: models KV-cache prefix matching over
        // (systemPrompt + mcpTools + sessionMode + model + conversationHistory).
        // Any mutation to system prompt, sessionMode, or model invalidates 100% of cached prefix!
        const SYSTEM_PREFIX_TOKENS = 20_000;
        const tokenize = (text: string) => Math.max(1, Math.ceil(text.length / 4));
        const longestCommonPrefixLen = (a: string, b: string) => {
          const limit = Math.min(a.length, b.length);
          let i = 0;
          while (i < limit && a.charCodeAt(i) === b.charCodeAt(i)) i += 1;
          return i;
        };

        interface SessionState {
          readonly systemPrompt: string;
          readonly toolsSerialized: string;
          mode: string;
          model: string;
          history: string;
          lastPromptCacheKey: string;
        }
        const sessions = new Map<string, SessionState>();
        const setModeCalls: Array<string> = [];
        const sentPromptsBySession = new Map<string, Array<string>>();
        let activeSession = "prefix-session-1";
        let nextForkIndex = 1;
        let onUpdate:
          | ((notification: EffectAcpSchema.SessionNotification) => Effect.Effect<void>)
          | undefined;
        let onPermission:
          | ((
              request: EffectAcpCompat.RequestPermissionRequest,
              context: { readonly requestId: string },
            ) => Effect.Effect<EffectAcpCompat.RequestPermissionResponse>)
          | undefined;
        let onWriteTextFile:
          | ((
              request: EffectAcpCompat.WriteTextFileRequest,
            ) => Effect.Effect<EffectAcpCompat.WriteTextFileResponse, EffectAcpErrors.AcpError>)
          | undefined;

        const STATIC_SYSTEM_PROMPT = "X".repeat(SYSTEM_PREFIX_TOKENS * 4);
        const STATIC_TOOLS = "TOOLS_CANONICAL_V1";

        const makeSessionState = (): SessionState => ({
          systemPrompt: STATIC_SYSTEM_PROMPT,
          toolsSerialized: STATIC_TOOLS,
          mode: "default",
          model: "gemini-4-neon",
          history: "",
          lastPromptCacheKey: "",
        });

        const buildCacheKey = (state: SessionState) =>
          `SYS:${state.systemPrompt}|TOOLS:${state.toolsSerialized}|MODE:${state.mode}|MODEL:${state.model}|HIST:${state.history}`;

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

        let planEditDecision: EffectAcpCompat.RequestPermissionResponse | undefined;
        let planReadDecision: EffectAcpCompat.RequestPermissionResponse | undefined;
        let planWriteDenied = false;
        let ranPlanChecks = false;

        const makeMockRuntime = (): AcpSessionRuntime.AcpSessionRuntime["Service"] =>
          ({
            start: () =>
              Effect.sync(() => {
                if (!sessions.has(activeSession)) {
                  sessions.set(activeSession, makeSessionState());
                }
                return makeStartResult(activeSession);
              }),
            resumeSession: (sessionId: string) =>
              Effect.sync(() => {
                activeSession = sessionId;
                return makeStartResult(sessionId);
              }),
            forkSession: (sourceSessionId: string) =>
              Effect.sync(() => {
                const forkedId = `prefix-session-fork-${nextForkIndex++}`;
                const source = sessions.get(sourceSessionId)!;
                sessions.set(forkedId, { ...source });
                activeSession = forkedId;
                return makeStartResult(forkedId);
              }),
            getEvents: () => Stream.empty,
            drainEvents: Effect.void,
            getModeState: Effect.sync(() => ({
              currentModeId: sessions.get(activeSession)?.mode ?? "default",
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
                const state = sessions.get(activeSession);
                if (state) state.model = model;
              }),
            setMode: (modeId: string) =>
              Effect.sync(() => {
                setModeCalls.push(modeId);
                const state = sessions.get(activeSession);
                if (state) state.mode = modeId;
              }),
            cancel: Effect.void,
            prompt: (payload: { readonly prompt: ReadonlyArray<{ readonly text?: string }> }) =>
              Effect.gen(function* () {
                const state = sessions.get(activeSession)!;
                const promptText = payload.prompt.map((block) => block.text ?? "").join("\n");
                if (!ranPlanChecks) {
                  ranPlanChecks = true;
                  planEditDecision = yield* onPermission!(
                    {
                      sessionId: activeSession,
                      toolCall: { toolCallId: "tc-edit", kind: "edit", title: "Edit file" },
                      options: [
                        { optionId: "allow", name: "Allow", kind: "allow_once" },
                        { optionId: "deny", name: "Deny", kind: "reject_once" },
                      ],
                    },
                    { requestId: "req-plan-edit" },
                  );
                  planReadDecision = yield* onPermission!(
                    {
                      sessionId: activeSession,
                      toolCall: { toolCallId: "tc-read", kind: "read", title: "Read file" },
                      options: [
                        { optionId: "allow", name: "Allow", kind: "allow_once" },
                        { optionId: "deny", name: "Deny", kind: "reject_once" },
                      ],
                    },
                    { requestId: "req-plan-read" },
                  );
                  const writeExit = yield* onWriteTextFile!({
                    sessionId: activeSession,
                    path: "foo.ts",
                    content: "x",
                  }).pipe(Effect.exit);
                  planWriteDenied = writeExit._tag === "Failure";
                }
                const list = sentPromptsBySession.get(activeSession) ?? [];
                list.push(promptText);
                sentPromptsBySession.set(activeSession, list);

                const previousKey = state.lastPromptCacheKey;
                state.history += `\nUSER:${promptText}\n`;
                const nextKey = buildCacheKey(state);
                const commonChars = longestCommonPrefixLen(previousKey, nextKey);
                const cachedReadTokens =
                  previousKey.length === 0 ? 0 : tokenize(nextKey.slice(0, commonChars));
                const uncachedInputTokens = tokenize(nextKey.slice(commonChars));
                const outputTokens = 25;
                state.history += "ASSISTANT:Acknowledged.\n";
                state.lastPromptCacheKey = buildCacheKey(state);

                if (onUpdate) {
                  yield* onUpdate({
                    sessionId: activeSession,
                    update: {
                      sessionUpdate: "agent_message_chunk",
                      content: { type: "text", text: "Acknowledged." },
                    },
                  });
                  yield* onUpdate({
                    sessionId: activeSession,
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
            handleRequestPermission: (handler: typeof onPermission) =>
              Effect.sync(() => {
                onPermission = handler;
              }),
            handleWriteTextFile: (handler: typeof onWriteTextFile) =>
              Effect.sync(() => {
                onWriteTextFile = handler;
              }),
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
          instanceId: ProviderInstanceId.make("agy-prefix-cache-test"),
          selfInvocation: { command: process.execPath, entrypoint: undefined },
          flavor: {
            driver: ProviderDriverKind.make("antigravity"),
            capabilities: {
              ...AcpProviderCapabilitiesV2,
              threads: {
                ...AcpProviderCapabilitiesV2.threads,
                canForkThread: true,
              },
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
          instanceId: ProviderInstanceId.make("agy-prefix-cache-test"),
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
        const threadId = ThreadId.make("thread-prefix-cache");
        const now = yield* DateTime.now;

        type OpenSession = Effect.Success<ReturnType<typeof adapter.openSession>>;
        const runTurn = (
          session: OpenSession,
          providerThread: OrchestrationV2ProviderThread,
          turnThreadId: ThreadId,
          policy: ProviderAdapter.ProviderAdapterV2RuntimePolicy,
          ordinal: number,
          text: string,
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
                id: turnThreadId,
                projectId: ProjectId.make("project-prefix"),
                title: "Prefix cache test",
                providerInstanceId: modelSelection.instanceId,
                modelSelection,
                runtimeMode: policy.runtimeMode,
                interactionMode: policy.interactionMode,
                branch: null,
                worktreePath: null,
                activeProviderThreadId: providerThread.id,
                lineage: {
                  rootThreadId: turnThreadId,
                  parentThreadId: null,
                  relationshipToParent: null,
                  depth: 0,
                  swarmMember: false,
                },
                createdAt: now,
                updatedAt: now,
              } as unknown as ProviderAdapter.ProviderAdapterV2TurnInput["appThread"],
              threadId: turnThreadId,
              runId: RunId.make(`run-prefix-${ordinal}`),
              runOrdinal: ordinal,
              providerTurnOrdinal: ordinal,
              attemptId: RunAttemptId.make(`attempt-prefix-${ordinal}`),
              rootNodeId: NodeId.make(`node-prefix-${ordinal}`),
              providerThread,
              message: {
                createdBy: "user",
                creationSource: "web",
                messageId: MessageId.make(`msg-prefix-${ordinal}`),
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

        // Session 1: Turn 1 (Plan), Turn 2 (Plan), Turn 3 (toggle -> Default), Turn 4 (Default)
        let savedProviderThread!: OrchestrationV2ProviderThread;
        const steadyStateTurnRatios: Array<number> = [];

        yield* Effect.scoped(
          Effect.gen(function* () {
            const session = yield* adapter.openSession({
              threadId,
              providerSessionId: ProviderSessionId.make("ps-prefix-1"),
              modelSelection,
              runtimePolicy: planPolicy,
            });
            let pt = yield* session.ensureThread({
              threadId,
              modelSelection,
              runtimePolicy: planPolicy,
            });

            // Turn 1 (Plan mode - cold prefill; also exercises live P0-3 plan interceptors)
            const t1 = yield* runTurn(session, pt, threadId, planPolicy, 1, "Inspect the module");
            pt = t1.thread;

            // Verify P0-3 interceptor blocked mutating edit & writeTextFile in Plan mode while allowing reads!
            expect(planEditDecision).toEqual({
              outcome: { outcome: "selected", optionId: "deny" },
            });
            expect(planReadDecision).toEqual({
              outcome: { outcome: "selected", optionId: "allow" },
            });
            expect(planWriteDenied).toBe(true);

            // Turn 2 (Plan mode)
            const t2 = yield* runTurn(session, pt, threadId, planPolicy, 2, "Check edge cases");
            pt = t2.thread;
            steadyStateTurnRatios.push(
              (t2.turn.turnTokenUsage?.cachedInputTokens ?? 0) /
                (t2.turn.turnTokenUsage?.inputTokens ?? 1),
            );

            // Turn 3 (Toggle Plan -> Default: ZERO native setMode calls!)
            const t3 = yield* runTurn(session, pt, threadId, defaultPolicy, 3, "Implement the fix");
            pt = t3.thread;
            steadyStateTurnRatios.push(
              (t3.turn.turnTokenUsage?.cachedInputTokens ?? 0) /
                (t3.turn.turnTokenUsage?.inputTokens ?? 1),
            );

            // Turn 4 (Default mode)
            const t4 = yield* runTurn(session, pt, threadId, defaultPolicy, 4, "Run verification");
            pt = t4.thread;
            steadyStateTurnRatios.push(
              (t4.turn.turnTokenUsage?.cachedInputTokens ?? 0) /
                (t4.turn.turnTokenUsage?.inputTokens ?? 1),
            );

            // RC-7: live ThreadTokenUsageSnapshot carries cachedInputTokens and lastCachedInputTokens!
            expect(pt.contextUsage?.cachedInputTokens).toBeGreaterThan(50_000);
            expect(pt.contextUsage?.lastCachedInputTokens).toBeGreaterThan(19_000);
            // P1-2: acpDeliveredState is persisted in nativeMetadata!
            expect(pt.nativeMetadata?.acpDeliveredState?.instructionHash).toBeDefined();

            savedProviderThread = pt;
          }),
        );

        // Session 2: Simulated idle eviction + fresh adapter session resumeThread (P1-2) + forkThread (P0-2/P1-2)
        yield* Effect.scoped(
          Effect.gen(function* () {
            const initialNativeThreadId = savedProviderThread.nativeThreadRef?.nativeId;
            const resumedSession = yield* adapter.openSession({
              threadId,
              providerSessionId: ProviderSessionId.make("ps-prefix-2"),
              modelSelection,
              runtimePolicy: defaultPolicy,
              ...(initialNativeThreadId === undefined || initialNativeThreadId === null
                ? {}
                : { initialNativeThreadId }),
            });
            const resumedPt = yield* resumedSession.resumeThread({
              providerThread: savedProviderThread,
              modelSelection,
              runtimePolicy: defaultPolicy,
            });
            const t5 = yield* runTurn(
              resumedSession,
              resumedPt,
              threadId,
              defaultPolicy,
              5,
              "Follow up after idle",
            );
            steadyStateTurnRatios.push(
              (t5.turn.turnTokenUsage?.cachedInputTokens ?? 0) /
                (t5.turn.turnTokenUsage?.inputTokens ?? 1),
            );
            // P1-2: resumed turn MUST NOT re-inject <t3_code_instructions>!
            const sessionPrompts = sentPromptsBySession.get("prefix-session-1") ?? [];
            expect(sessionPrompts[4]).not.toContain("<t3_code_instructions>");

            // Native Fork: inherits acpDeliveredState so Turn 1 of fork does NOT re-inject <t3_code_instructions>!
            const forkThreadId = ThreadId.make("thread-prefix-cache-fork");
            const forkedPt = yield* resumedSession.forkThread({
              sourceProviderThread: t5.thread,
              targetThreadId: forkThreadId,
            });
            expect(forkedPt.nativeMetadata?.acpDeliveredState?.instructionHash).toBe(
              t5.thread.nativeMetadata?.acpDeliveredState?.instructionHash,
            );
            const tFork1 = yield* runTurn(
              resumedSession,
              forkedPt,
              forkThreadId,
              defaultPolicy,
              1,
              "Continue on forked branch",
            );
            steadyStateTurnRatios.push(
              (tFork1.turn.turnTokenUsage?.cachedInputTokens ?? 0) /
                (tFork1.turn.turnTokenUsage?.inputTokens ?? 1),
            );
            const forkNativeId = forkedPt.nativeThreadRef?.nativeId;
            expect(forkNativeId).toBeTruthy();
            const forkPrompts = sentPromptsBySession.get(forkNativeId ?? "") ?? [];
            expect(forkPrompts[0]).not.toContain("<t3_code_instructions>");
          }),
        );

        // P0-3 & P2-3: ZERO setMode calls across entire lifecycle (default already matched policyMode,
        // and plan <-> default toggles never called setMode("plan") or setMode("default")).
        expect(setModeCalls).toEqual([]);
        // Every single steady-state turn (Turn 2, Plan->Default Turn 3, Turn 4, Idle Resume Turn 5, Fork Turn 1) >= 98%!
        for (const ratio of steadyStateTurnRatios) {
          expect(ratio).toBeGreaterThanOrEqual(0.98);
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
                  prefix: "acp-prefix-cache-test-",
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

describe("makeAcpAdapterV2 outcome resume backoff and idleTimeoutMs", () => {
  const makeRetryTestLayer = () =>
    Layer.mergeAll(
      NodeServices.layer,
      NodeCrypto.layer,
      IdAllocator.layer,
      McpProviderSessions.layer,
      Layer.unwrap(
        Effect.gen(function* () {
          const fileSystem = yield* FileSystem.FileSystem;
          const stateDir = yield* fileSystem.makeTempDirectoryScoped({
            prefix: "acp-outcome-resume-test-",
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
    );

  const makeNotFoundOutcome = () =>
    ({
      failure: makeProviderFailure({
        class: "provider_error",
        message: "Requested entity was not found.",
        code: "NOT_FOUND",
        retryable: true,
      }),
      threadDisposition: "reusable" as const,
      resumeWith: "continue",
    }) as const;

  const makeSimpleRuntime = (input: {
    readonly sessionId: string;
    readonly sentPrompts: Array<string>;
    readonly onPrompt?: (attempt: number) => Effect.Effect<void>;
  }): AcpSessionRuntime.AcpSessionRuntime["Service"] => {
    let onUpdate:
      | ((notification: EffectAcpSchema.SessionNotification) => Effect.Effect<void>)
      | undefined;
    const initResult = {
      protocolVersion: 2,
      agentCapabilities: {
        loadSession: true,
        sessionCapabilities: { resume: {} },
        mcpCapabilities: { http: true },
      },
    };
    const startResult = {
      sessionId: input.sessionId,
      initializeResult: initResult,
      sessionSetupResult: {
        sessionId: input.sessionId,
        configOptions: [],
        models: null,
        modes: {
          currentModeId: "default",
          availableModes: [{ id: "default", name: "Default" }],
        },
      },
      modelConfigId: undefined,
    } as unknown as AcpSessionRuntime.AcpSessionRuntimeStartResult;
    return {
      start: () => Effect.succeed(startResult),
      resumeSession: () => Effect.succeed(startResult),
      getEvents: () => Stream.empty,
      drainEvents: Effect.void,
      getModeState: Effect.succeed({
        currentModeId: "default",
        availableModes: [{ id: "default", name: "Default" }],
      }),
      getConfigOptions: Effect.succeed([]),
      configOptionChanges: Stream.empty,
      setConfigOption: () => Effect.succeed([]),
      setModel: () => Effect.void,
      setMode: () => Effect.void,
      cancel: Effect.void,
      prompt: (payload: { readonly prompt: ReadonlyArray<{ readonly text?: string }> }) =>
        Effect.gen(function* () {
          const text = payload.prompt.map((block) => block.text ?? "").join("\n");
          input.sentPrompts.push(text);
          const attempt = input.sentPrompts.length;
          if (input.onPrompt !== undefined) {
            yield* input.onPrompt(attempt);
          }
          if (onUpdate) {
            yield* onUpdate({
              sessionId: input.sessionId,
              update: {
                sessionUpdate: "agent_message_chunk",
                content: { type: "text", text: `reply-${attempt}` },
              },
            });
          }
          return { stopReason: "end_turn" as const };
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
    } as unknown as AcpSessionRuntime.AcpSessionRuntime["Service"];
  };

  it.effect(
    "retries resumable 404 outcome failures with backoff until recovery and forwards flavor idleTimeoutMs",
    () =>
      Effect.gen(function* () {
        const sentPrompts: Array<string> = [];
        let outcomeChecks = 0;
        const adapter = yield* makeAcpAdapterV2({
          instanceId: ProviderInstanceId.make("agy-resume-backoff-test"),
          selfInvocation: { command: process.execPath, entrypoint: undefined },
          flavor: {
            driver: ProviderDriverKind.make("antigravity"),
            capabilities: AcpProviderCapabilitiesV2,
            idleTimeoutMs: 30 * 60 * 1000,
            outcomeResumeBackoffMs: [2_000, 5_000, 10_000],
            steersWithPrompt: () => true,
            watchPromptOutcome: () =>
              Effect.succeed(() =>
                Effect.sync(() => {
                  outcomeChecks += 1;
                  return outcomeChecks <= 2 ? makeNotFoundOutcome() : undefined;
                }),
              ),
            makeRuntime: () =>
              Effect.succeed(
                makeSimpleRuntime({ sessionId: "resume-backoff-session", sentPrompts }),
              ),
          },
        });

        const modelSelection = {
          instanceId: ProviderInstanceId.make("agy-resume-backoff-test"),
          model: "gemini-4-neon",
        };
        const policy = ProviderAdapter.ProviderAdapterV2RuntimePolicy.make({
          runtimeMode: "full-access",
          interactionMode: "default",
          cwd: process.cwd(),
        });
        const threadId = ThreadId.make("thread-resume-backoff");
        const now = yield* DateTime.now;
        const session = yield* adapter.openSession({
          threadId,
          providerSessionId: ProviderSessionId.make("ps-resume-backoff"),
          modelSelection,
          runtimePolicy: policy,
        });
        expect(session.idleTimeoutMs).toBe(30 * 60 * 1000);

        const providerThread = yield* session.ensureThread({
          threadId,
          modelSelection,
          runtimePolicy: policy,
        });
        const retryNotices: Array<{
          readonly attempt: number;
          readonly maxAttempts: number | null;
          readonly retryDelayMs: number | null;
          readonly status: string;
        }> = [];
        const retry1Seen = yield* Deferred.make<void>();
        const retry2Seen = yield* Deferred.make<void>();
        const turnDone = yield* Deferred.make<{
          readonly status: string;
          readonly failure: unknown;
        }>();
        const eventFiber = yield* session.events.pipe(
          Stream.runForEach((event) => {
            if (event.type === "turn_item.updated" && event.turnItem.type === "error") {
              const retry = event.turnItem.retry;
              if (retry !== undefined) {
                retryNotices.push({
                  attempt: retry.attempt,
                  maxAttempts: retry.maxAttempts,
                  retryDelayMs: retry.retryDelayMs,
                  status: event.turnItem.status,
                });
                if (retry.attempt === 1 && event.turnItem.status === "running") {
                  return Deferred.succeed(retry1Seen, undefined).pipe(Effect.asVoid);
                }
                if (retry.attempt === 2 && event.turnItem.status === "running") {
                  return Deferred.succeed(retry2Seen, undefined).pipe(Effect.asVoid);
                }
              }
            } else if (event.type === "turn.terminal") {
              return Deferred.succeed(turnDone, {
                status: event.status,
                failure: event.failure,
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
            projectId: ProjectId.make("project-resume-backoff"),
            title: "Resume backoff test",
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
              swarmMember: false,
            },
            createdAt: now,
            updatedAt: now,
          } as unknown as ProviderAdapter.ProviderAdapterV2TurnInput["appThread"],
          threadId,
          runId: RunId.make("run-resume-backoff-1"),
          runOrdinal: 1,
          providerTurnOrdinal: 1,
          attemptId: RunAttemptId.make("attempt-resume-backoff-1"),
          rootNodeId: NodeId.make("node-resume-backoff-1"),
          providerThread,
          message: {
            createdBy: "user",
            creationSource: "web",
            messageId: MessageId.make("msg-resume-backoff-1"),
            text: "Finish the task",
            attachments: [],
          },
          modelSelection,
          runtimePolicy: policy,
        });

        yield* Deferred.await(retry1Seen);
        expect(sentPrompts).toHaveLength(1);
        yield* TestClock.adjust("1 second");
        expect(sentPrompts).toHaveLength(1);

        yield* TestClock.adjust("1 second");
        yield* Deferred.await(retry2Seen);
        expect(sentPrompts).toHaveLength(2);
        expect(sentPrompts[1]).toBe("continue");

        yield* TestClock.adjust("4 seconds");
        expect(sentPrompts).toHaveLength(2);

        yield* TestClock.adjust("1 second");
        const terminal = yield* Deferred.await(turnDone);
        yield* Fiber.interrupt(eventFiber);

        expect(terminal.status).toBe("completed");
        expect(terminal.failure).toBeNull();
        expect(sentPrompts).toHaveLength(3);
        expect(sentPrompts[2]).toBe("continue");
        expect(retryNotices.filter((entry) => entry.status === "running")).toEqual([
          { attempt: 1, maxAttempts: 3, retryDelayMs: 2_000, status: "running" },
          { attempt: 2, maxAttempts: 3, retryDelayMs: 5_000, status: "running" },
        ]);
      }).pipe(Effect.scoped, Effect.provide(makeRetryTestLayer())),
  );

  it.effect(
    "fails cleanly after exhausting outcomeResumeBackoffMs and cancels pending backoff on interrupt",
    () =>
      Effect.gen(function* () {
        const exhaustedPrompts: Array<string> = [];
        const exhaustedAdapter = yield* makeAcpAdapterV2({
          instanceId: ProviderInstanceId.make("agy-resume-exhausted-test"),
          selfInvocation: { command: process.execPath, entrypoint: undefined },
          flavor: {
            driver: ProviderDriverKind.make("antigravity"),
            capabilities: AcpProviderCapabilitiesV2,
            outcomeResumeBackoffMs: [1_000, 2_000],
            steersWithPrompt: () => true,
            watchPromptOutcome: () => Effect.succeed(() => Effect.succeed(makeNotFoundOutcome())),
            makeRuntime: () =>
              Effect.succeed(
                makeSimpleRuntime({
                  sessionId: "resume-exhausted-session",
                  sentPrompts: exhaustedPrompts,
                }),
              ),
          },
        });
        const modelSelection = {
          instanceId: ProviderInstanceId.make("agy-resume-exhausted-test"),
          model: "gemini-4-neon",
        };
        const policy = ProviderAdapter.ProviderAdapterV2RuntimePolicy.make({
          runtimeMode: "full-access",
          interactionMode: "default",
          cwd: process.cwd(),
        });
        const now = yield* DateTime.now;

        const runWithSession = (
          adapter: typeof exhaustedAdapter,
          suffix: string,
          onRetry1: (ctx: {
            readonly session: Effect.Success<ReturnType<typeof exhaustedAdapter.openSession>>;
            readonly providerThread: OrchestrationV2ProviderThread;
            readonly providerTurnId: OrchestrationV2ProviderTurn["id"];
            readonly retry2Seen: Deferred.Deferred<void>;
          }) => Effect.Effect<void, ProviderAdapter.ProviderAdapterV2Error>,
        ) =>
          Effect.gen(function* () {
            const threadId = ThreadId.make(`thread-resume-${suffix}`);
            const session = yield* adapter.openSession({
              threadId,
              providerSessionId: ProviderSessionId.make(`ps-resume-${suffix}`),
              modelSelection,
              runtimePolicy: policy,
            });
            const providerThread = yield* session.ensureThread({
              threadId,
              modelSelection,
              runtimePolicy: policy,
            });
            const retry1Seen = yield* Deferred.make<void>();
            const retry2Seen = yield* Deferred.make<void>();
            const turnDone = yield* Deferred.make<{
              readonly status: string;
              readonly failureCode: string | null;
              readonly threadDisposition: string | undefined;
            }>();
            let activeTurnId: OrchestrationV2ProviderTurn["id"] | undefined;
            const eventFiber = yield* session.events.pipe(
              Stream.runForEach((event) => {
                if (event.type === "provider_turn.updated") {
                  activeTurnId = event.providerTurn.id;
                } else if (
                  event.type === "turn_item.updated" &&
                  event.turnItem.type === "error" &&
                  event.turnItem.status === "running"
                ) {
                  if (event.turnItem.retry?.attempt === 1) {
                    return Deferred.succeed(retry1Seen, undefined).pipe(Effect.asVoid);
                  }
                  if (event.turnItem.retry?.attempt === 2) {
                    return Deferred.succeed(retry2Seen, undefined).pipe(Effect.asVoid);
                  }
                } else if (event.type === "turn.terminal") {
                  return Deferred.succeed(turnDone, {
                    status: event.status,
                    failureCode: event.failure?.code ?? null,
                    threadDisposition: event.threadDisposition,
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
                projectId: ProjectId.make(`project-resume-${suffix}`),
                title: `Resume ${suffix}`,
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
                  swarmMember: false,
                },
                createdAt: now,
                updatedAt: now,
              } as unknown as ProviderAdapter.ProviderAdapterV2TurnInput["appThread"],
              threadId,
              runId: RunId.make(`run-resume-${suffix}`),
              runOrdinal: 1,
              providerTurnOrdinal: 1,
              attemptId: RunAttemptId.make(`attempt-resume-${suffix}`),
              rootNodeId: NodeId.make(`node-resume-${suffix}`),
              providerThread,
              message: {
                createdBy: "user",
                creationSource: "web",
                messageId: MessageId.make(`msg-resume-${suffix}`),
                text: "Run step",
                attachments: [],
              },
              modelSelection,
              runtimePolicy: policy,
            });
            yield* Deferred.await(retry1Seen);
            yield* onRetry1({
              session,
              providerThread,
              providerTurnId: activeTurnId!,
              retry2Seen,
            });
            const terminal = yield* Deferred.await(turnDone);
            yield* Fiber.interrupt(eventFiber);
            return terminal;
          });

        const exhausted = yield* runWithSession(exhaustedAdapter, "exhausted", ({ retry2Seen }) =>
          Effect.gen(function* () {
            yield* TestClock.adjust("1 second");
            yield* Deferred.await(retry2Seen);
            yield* TestClock.adjust("2 seconds");
          }),
        );
        expect(exhaustedPrompts).toHaveLength(3);
        expect(exhausted).toEqual({
          status: "failed",
          failureCode: "NOT_FOUND",
          threadDisposition: "reusable",
        });

        const interruptedPrompts: Array<string> = [];
        const interruptAdapter = yield* makeAcpAdapterV2({
          instanceId: ProviderInstanceId.make("agy-resume-exhausted-test"),
          selfInvocation: { command: process.execPath, entrypoint: undefined },
          flavor: {
            driver: ProviderDriverKind.make("antigravity"),
            capabilities: AcpProviderCapabilitiesV2,
            outcomeResumeBackoffMs: [5_000],
            steersWithPrompt: () => true,
            watchPromptOutcome: () => Effect.succeed(() => Effect.succeed(makeNotFoundOutcome())),
            makeRuntime: () =>
              Effect.succeed(
                makeSimpleRuntime({
                  sessionId: "resume-interrupted-session",
                  sentPrompts: interruptedPrompts,
                }),
              ),
          },
        });
        const interrupted = yield* runWithSession(
          interruptAdapter,
          "interrupted",
          ({ session, providerThread, providerTurnId }) =>
            session.interruptTurn({
              providerThread,
              providerTurnId,
            }),
        );
        yield* TestClock.adjust("10 seconds");
        expect(interrupted.status).toBe("interrupted");
        expect(interruptedPrompts).toHaveLength(1);
      }).pipe(Effect.scoped, Effect.provide(makeRetryTestLayer())),
  );
});
