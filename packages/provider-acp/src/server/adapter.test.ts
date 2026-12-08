import { describe, expect, it } from "@effect/vitest";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Queue from "effect/Queue";
import * as Stream from "effect/Stream";

import {
  DEFAULT_SERVER_SETTINGS,
  EnvironmentId,
  McpServerName,
  ProviderDriverKind,
  ProviderInstanceId,
  ProviderSessionId,
  ThreadId,
} from "@t3tools/contracts";
import * as IdAllocator from "@t3tools/provider-core/server/IdAllocator";
import * as McpProviderSessions from "@t3tools/provider-core/server/McpProviderSessions";
import * as ProviderAdapter from "@t3tools/provider-core/server/ProviderAdapter";
import * as ProviderHost from "@t3tools/provider-core/server/ProviderHost";
import type * as AcpSessionRuntime from "./AcpSessionRuntime.ts";
import type * as EffectAcpSchema from "effect-acp/schema";

import {
  AcpProviderCapabilitiesV2,
  acpMcpContext,
  acpUnnamedTextEndsInsideCode,
  makeAcpAdapterV2,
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
