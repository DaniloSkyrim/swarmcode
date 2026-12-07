import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it } from "@effect/vitest";
import {
  BotHandle,
  BotId,
  EnvironmentId,
  PreviewTabId,
  ProjectId,
  ProviderInstanceId,
  SpaceId,
  ThreadId,
  type BotRecord,
  type ModelSelection,
  type OrchestrationV2ThreadShell,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";

import * as AgyDatabase from "../../../agy/AgyDatabase.ts";
import * as AgyBotThreadRegistry from "../../../agy/AgyBotThreadRegistry.ts";
import * as AgyLayers from "../../../agy/AgyLayers.ts";
import * as AgyBotProfileService from "../../../agy/bots/AgyBotProfileService.ts";
import * as AgyBotTriggerEngine from "../../../agy/bots/AgyBotTriggerEngine.ts";
import * as AgyNeedsYouService from "../../../agy/needsYou/AgyNeedsYouService.ts";
import * as AgySpaceService from "../../../agy/spaces/AgySpaceService.ts";
import * as AgySwarm from "../../../agy/swarm/AgySwarm.ts";
import * as AgySwarmUnificationService from "../../../agy/swarm/swarmUnification.ts";
import * as BotConnectedAppsService from "../../../bots/BotConnectedAppsService.ts";
import * as BotService from "../../../bots/BotService.ts";
import * as ConnectedAppMcpClient from "../../../bots/ConnectedAppMcpClient.ts";
import * as ProjectionStore from "../../../orchestration-v2/ProjectionStore.ts";
import * as ThreadManagementService from "../../../orchestration-v2/ThreadManagementService.ts";
import * as ProjectService from "../../../project/ProjectService.ts";
import * as ProviderRegistry from "../../../provider/ProviderRegistry.ts";
import * as ServerSettings from "../../../serverSettings.ts";
import * as McpClientInput from "../../McpClientInput.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";
import * as McpToolAccess from "../../McpToolAccess.ts";
import * as PreviewAutomationBroker from "../../PreviewAutomationBroker.ts";
import * as BotApps from "../bots/apps.ts";
import * as BotFactory from "../bots/factory.ts";
import * as PreviewHandlers from "../preview/handlers.ts";
import { PreviewStandardToolkit, PreviewToolkit } from "../preview/tools.ts";
import * as AgyBotsHandlers from "./handlers.ts";
import { AgyBotsV2Toolkit } from "./tools.ts";

const NOW = "2026-12-07T00:30:00.000Z";
const NOW_UTC = DateTime.makeUnsafe(NOW);
const envId = EnvironmentId.make("env:local");
const remoteEnvId = EnvironmentId.make("env:peer-remote");

const botAdaId = BotId.make("bot:ada");
const botOtherId = BotId.make("bot:other");
const adaThreadId = ThreadId.make("thread:ada-main");
const swarmWorkerThreadId = ThreadId.make("thread:swarm-stateless");
const linkedUserThreadId = ThreadId.make("thread:linked-user");

const modelSelection: ModelSelection = {
  instanceId: ProviderInstanceId.make("claudeAgent"),
  model: "claude-opus-4-6",
};

const makeBot = (id: BotId, handle: string, mainThreadId: ThreadId | null): BotRecord => ({
  id,
  name: handle,
  handle: BotHandle.make(handle),
  rolePrompt: "Test bot",
  identityHash: "a".repeat(64),
  avatar: { kind: "monogram", value: "TB", color: "#2563eb" },
  preferredModelSelection: modelSelection,
  defaultRuntimeMode: "auto",
  assignedProjectIds: [ProjectId.make("proj:1")],
  skillNames: [],
  connectedAppIds: ["github"],
  connectedAppScopes: { github: "write" },
  browserProfileId: null,
  mainThreadId,
  memoryRoot: `/tmp/${handle}`,
  createdAt: NOW,
  updatedAt: NOW,
  archivedAt: null,
});

const makeShell = (
  id: ThreadId,
  overrides?: Partial<OrchestrationV2ThreadShell>,
): OrchestrationV2ThreadShell =>
  ({
    id,
    projectId: ProjectId.make("proj:1"),
    title: "Thread",
    providerInstanceId: modelSelection.instanceId,
    modelSelection,
    runtimeMode: "full-access",
    interactionMode: "default",
    status: "running",
    deletedAt: null,
    archivedAt: null,
    updatedAt: NOW_UTC,
    lineage: {
      rootThreadId: id,
      parentThreadId: null,
      relationshipToParent: "root",
      depth: 0,
    },
    ...overrides,
  }) as unknown as OrchestrationV2ThreadShell;

const makeContextLayer = (input: {
  readonly callerThread?: OrchestrationV2ThreadShell;
  readonly extraThreads?: ReadonlyArray<OrchestrationV2ThreadShell>;
  readonly bots?: ReadonlyArray<BotRecord>;
  readonly remoteTools?: ReadonlyArray<ConnectedAppMcpClient.RemoteTool>;
  readonly calledTools?: Array<string>;
  readonly unification?: Partial<AgySwarmUnificationService.AgySwarmUnificationService["Service"]>;
  readonly swarm?: Partial<AgySwarm.AgySwarmShape>;
}) => {
  const bots = input.bots ?? [
    makeBot(botAdaId, "ada", adaThreadId),
    makeBot(botOtherId, "other", null),
  ];
  const caller = input.callerThread;
  const threadMap = new Map<ThreadId, OrchestrationV2ThreadShell>();
  if (caller !== undefined) threadMap.set(caller.id, caller);
  for (const extra of input.extraThreads ?? []) {
    threadMap.set(extra.id, extra);
  }
  const coreLayer = AgyLayers.makeAgyCoreDataLayer(AgyDatabase.layerMemory).pipe(
    Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
  );
  const serviceLayer = Layer.mergeAll(
    coreLayer,
    Layer.succeed(McpInvocationContext.McpInvocationContext, {
      environmentId: envId,
      requestNamespace: "session:test",
      thread:
        caller === undefined
          ? undefined
          : {
              threadId: caller.id,
              providerInstanceId: caller.providerInstanceId,
              providerSessionId: "ps:1",
            },
      client:
        caller === undefined
          ? { sessionId: "session:test", label: "Test client", access: "full-access" as const }
          : undefined,
      issuedAt: 0,
      capabilities: new Set(["orchestration" as const]),
    }),
    Layer.mock(BotService.BotService)({
      get: ({ id }) => Effect.succeed(bots.find((b) => b.id === id) ?? null),
      threadOwner: (tid) => Effect.succeed(bots.find((b) => b.mainThreadId === tid) ?? null),
    }),
    Layer.mock(ProjectionStore.ProjectionStoreV2)({
      getThreadShell: (tid) => Effect.succeed(threadMap.get(tid) ?? null),
    }),
    Layer.mock(ThreadManagementService.ThreadManagementService)({
      getThreadShell: (tid) => Effect.succeed(threadMap.get(tid) ?? null),
    }),
    Layer.mock(BotConnectedAppsService.BotConnectedAppsService)({
      resolveForBot: () =>
        Effect.succeed({
          apps: [{ id: "github", name: "GitHub", scope: "write" as const }],
          promptInstructions: "",
        } as never),
      endpointFor: () =>
        Effect.succeed({
          url: "https://mcp.github.example/v1",
          authHeader: "authorization" as const,
          token: "tok",
        }),
    }),
    Layer.mock(ConnectedAppMcpClient.ConnectedAppMcpClient)({
      listTools: () => Effect.succeed(input.remoteTools ?? []),
      callTool: (_endpoint, tool) =>
        Effect.sync(() => {
          input.calledTools?.push(tool);
          return { content: [{ type: "text" as const, text: `ran:${tool}` }], isError: false };
        }),
    }),
    Layer.succeed(AgyNeedsYouService.AgyNeedsYouService, {
      requestHumanHandoff: (req: AgyNeedsYouService.AgyRequestHumanHandoffInput) =>
        Effect.succeed({
          status: "paused_waiting_human" as const,
          handoffId: "handoff:mcp-test-1",
          itemId: "handoff:mcp-test-1",
          previewTabId: req.previewTabId ?? null,
          browserProfileId: req.browserProfileId ?? null,
          expiresAt: "2026-12-07T00:45:00.000Z",
        }),
    } as unknown as AgyNeedsYouService.AgyNeedsYouService["Service"]),
    ...(input.unification === undefined
      ? []
      : [
          Layer.succeed(
            AgySwarmUnificationService.AgySwarmUnificationService,
            input.unification as unknown as AgySwarmUnificationService.AgySwarmUnificationService["Service"],
          ),
        ]),
    ...(input.swarm === undefined ? [] : [Layer.mock(AgySwarm.AgySwarm)(input.swarm)]),
  );
  return {
    serviceLayer,
    handlerLayer: McpToolAccess.HandlersLayer.layer(AgyBotsHandlers.layer).pipe(
      Layer.provideMerge(serviceLayer),
    ),
  };
};

const runTool = <A>(
  toolkit: Effect.Success<typeof AgyBotsV2Toolkit>,
  name:
    | "bot_memory_query"
    | "bot_memory_upsert"
    | "bot_memory_pin"
    | "bot_request_human_handoff"
    | "bot_handoff"
    | "space_list"
    | "space_read"
    | "space_write"
    | "bot_escalate_to_swarm"
    | "swarm_consolidate_to_bots",
  input: Record<string, unknown>,
) =>
  toolkit.handle(name as never, input as never).pipe(
    Stream.unwrap,
    Stream.runCollect,
    Effect.map((items) => {
      const last = items.at(-1);
      if (last === undefined) throw new Error(`Tool ${name} emitted no result`);
      return last as { readonly isFailure: boolean; readonly result: A };
    }),
  );

describe("AgyBotsV2 MCP toolkit", () => {
  it.effect(
    "allows a bot thread to query, upsert, and pin its own structured memory while denying cross-bot access",
    () =>
      Effect.gen(function* () {
        const { handlerLayer } = makeContextLayer({ callerThread: makeShell(adaThreadId) });
        yield* Effect.gen(function* () {
          const toolkit = yield* AgyBotsV2Toolkit;

          const upserted = yield* runTool<{
            readonly created: boolean;
            readonly entry: {
              readonly id: string;
              readonly botId: BotId;
              readonly source: string;
            };
          }>(toolkit, "bot_memory_upsert", {
            category: "preference",
            title: "Prefer Effect.fn",
            content: "Always name service operations with Effect.fn.",
            tags: ["effect"],
          });
          assert.equal(upserted.isFailure, false);
          assert.equal(upserted.result.created, true);
          assert.equal(upserted.result.entry.botId, botAdaId);
          assert.equal(upserted.result.entry.source, "bot_run");

          const pinned = yield* runTool<{ readonly entry: { readonly pinned: boolean } }>(
            toolkit,
            "bot_memory_pin",
            {
              id: upserted.result.entry.id,
              pinned: true,
            },
          );
          assert.equal(pinned.isFailure, false);
          assert.equal(pinned.result.entry.pinned, true);

          const queried = yield* runTool<{ readonly total: number }>(toolkit, "bot_memory_query", {
            query: "Effect",
            pinnedOnly: true,
          });
          assert.equal(queried.isFailure, false);
          assert.equal(queried.result.total, 1);

          // Cross-bot write and read must be denied.
          const crossWrite = yield* runTool<{ readonly code: string }>(
            toolkit,
            "bot_memory_upsert",
            {
              botId: botOtherId,
              category: "learned_fact",
              title: "Unauthorized",
              content: "Must be blocked",
            },
          );
          assert.equal(crossWrite.isFailure, true);
          assert.equal(crossWrite.result.code, "capability_denied");

          const crossRead = yield* runTool<{ readonly code: string }>(toolkit, "bot_memory_query", {
            botId: botOtherId,
          });
          assert.equal(crossRead.isFailure, true);
          assert.equal(crossRead.result.code, "capability_denied");
        }).pipe(Effect.provide(handlerLayer), Effect.scoped);
      }),
  );

  it.effect("blocks stateless swarmMember threads from mutating any bot memory", () =>
    Effect.gen(function* () {
      const swarmWorkerShell = makeShell(swarmWorkerThreadId, {
        lineage: {
          rootThreadId: swarmWorkerThreadId,
          parentThreadId: null,
          relationshipToParent: null,
          swarmMember: true,
        },
      });
      const { handlerLayer } = makeContextLayer({ callerThread: swarmWorkerShell });

      yield* Effect.gen(function* () {
        const toolkit = yield* AgyBotsV2Toolkit;

        const upsertRes = yield* runTool<{ readonly code: string }>(toolkit, "bot_memory_upsert", {
          botId: botAdaId,
          category: "learned_fact",
          title: "Hijack attempt",
          content: "Stateless worker must be denied",
        });
        assert.equal(upsertRes.isFailure, true);
        assert.equal(upsertRes.result.code, "capability_denied");

        const pinRes = yield* runTool<{ readonly code: string }>(toolkit, "bot_memory_pin", {
          botId: botAdaId,
          id: "mem-1",
          pinned: true,
        });
        assert.equal(pinRes.isFailure, true);
        assert.equal(pinRes.result.code, "capability_denied");
      }).pipe(Effect.provide(handlerLayer), Effect.scoped);
    }),
  );

  it.effect("enforces linkOrigin fencing against bots not created over that link", () =>
    Effect.gen(function* () {
      const linkedShell = makeShell(linkedUserThreadId, {
        linkOrigin: {
          environmentId: remoteEnvId,
          access: "auto",
          threadId: ThreadId.make("thread:remote-1"),
        } as never,
      });
      const { handlerLayer } = makeContextLayer({ callerThread: linkedShell });

      yield* Effect.gen(function* () {
        const toolkit = yield* AgyBotsV2Toolkit;
        const fenced = yield* runTool<{ readonly code: string }>(toolkit, "bot_memory_upsert", {
          botId: botAdaId,
          category: "learned_fact",
          title: "Cross-link mutation",
          content: "Should be blocked by linkOrigin fencing",
        });
        assert.equal(fenced.isFailure, true);
        assert.equal(fenced.result.code, "capability_denied");
      }).pipe(Effect.provide(handlerLayer), Effect.scoped);
    }),
  );
});

describe("bots/apps.ts allowedToolScopes enforcement", () => {
  it.effect("filters bot_app_tools and rejects disallowed tool names in bot_app_call", () =>
    Effect.gen(function* () {
      const calledTools: Array<string> = [];
      const remoteTools: ReadonlyArray<ConnectedAppMcpClient.RemoteTool> = [
        { name: "list_prs", description: "List PRs", annotations: { readOnlyHint: true } },
        {
          name: "create_comment",
          description: "Comment on PR",
          annotations: { readOnlyHint: false },
        },
        {
          name: "delete_branch",
          description: "Delete branch",
          annotations: { readOnlyHint: false },
        },
      ];
      const { serviceLayer } = makeContextLayer({
        callerThread: makeShell(adaThreadId),
        remoteTools,
        calledTools,
      });

      yield* Effect.gen(function* () {
        const profiles = yield* AgyBotProfileService.AgyBotProfileService;

        // Empty allowedToolScopes inherits full write grant (all 3 tools listed).
        const unrestricted = yield* BotApps.listAppTools({ appId: "github" });
        assert.deepEqual(
          unrestricted.tools.map((t) => t.name),
          ["list_prs", "create_comment", "delete_branch"],
        );

        // Configure granular allowlist restricting github to list_prs + create_comment only.
        yield* profiles.updateProfile({
          botId: botAdaId,
          autonomyPolicy: {
            level: "balanced",
            requireApprovalFor: [],
            allowedToolScopes: { github: ["list_prs", "create_comment"] },
          },
        });

        const filtered = yield* BotApps.listAppTools({ appId: "github" });
        assert.deepEqual(
          filtered.tools.map((t) => t.name),
          ["list_prs", "create_comment"],
        );

        const allowedCall = yield* BotApps.callAppTool({
          appId: "github",
          tool: "create_comment",
          arguments: { body: "LGTM" },
        });
        assert.equal(allowedCall.text, "ran:create_comment");
        assert.deepEqual(calledTools, ["create_comment"]);

        const deniedCall = yield* Effect.exit(
          BotApps.callAppTool({
            appId: "github",
            tool: "delete_branch",
            arguments: { branch: "main" },
          }),
        );
        assert.isTrue(Exit.isFailure(deniedCall));
        assert.deepEqual(calledTools, ["create_comment"]);

        // Non-canonical mixed-case key ("GitHub") must still restrict "github" (no allowlist bypass).
        yield* profiles.updateProfile({
          botId: botAdaId,
          autonomyPolicy: {
            level: "balanced",
            requireApprovalFor: [],
            allowedToolScopes: { GitHub: ["list_prs"] },
          },
        });
        const mixedCaseTools = yield* BotApps.listAppTools({ appId: "github" });
        assert.deepEqual(
          mixedCaseTools.tools.map((t) => t.name),
          ["list_prs"],
        );
        const mixedCaseDenied = yield* Effect.exit(
          BotApps.callAppTool({
            appId: "github",
            tool: "delete_branch",
            arguments: { branch: "main" },
          }),
        );
        assert.isTrue(Exit.isFailure(mixedCaseDenied));
        assert.deepEqual(calledTools, ["create_comment"]);
      }).pipe(Effect.provide(serviceLayer), Effect.scoped);
    }),
  );

  it.effect(
    "enforces un-normalized scope keys at lookup and fails closed when profile loading fails",
    () =>
      Effect.gen(function* () {
        const calledTools: Array<string> = [];
        const remoteTools: ReadonlyArray<ConnectedAppMcpClient.RemoteTool> = [
          { name: "list_prs", description: "List PRs", annotations: { readOnlyHint: true } },
          {
            name: "delete_repo",
            description: "Delete repo",
            annotations: { readOnlyHint: false },
          },
        ];
        const { serviceLayer } = makeContextLayer({
          callerThread: makeShell(adaThreadId),
          remoteTools,
          calledTools,
        });

        // 1) Even if profile service returns raw uppercase key directly, lookup canonicalizes it.
        const rawKeyLayer = Layer.merge(
          serviceLayer,
          Layer.mock(AgyBotProfileService.AgyBotProfileService)({
            getAllowedToolScopes: () => Effect.succeed({ GitHub: ["list_prs"] }),
          }),
        );
        yield* Effect.gen(function* () {
          const listed = yield* BotApps.listAppTools({ appId: "github" });
          assert.deepEqual(
            listed.tools.map((t) => t.name),
            ["list_prs"],
          );
          const blocked = yield* Effect.exit(
            BotApps.callAppTool({
              appId: "github",
              tool: "delete_repo",
              arguments: {},
            }),
          );
          assert.isTrue(Exit.isFailure(blocked));
          assert.deepEqual(calledTools, []);
        }).pipe(Effect.provide(rawKeyLayer), Effect.scoped);

        // 2) Fail-closed when profile loading fails (DB error must NEVER grant unrestricted tool access).
        const failingProfileLayer = Layer.merge(
          serviceLayer,
          Layer.mock(AgyBotProfileService.AgyBotProfileService)({
            getAllowedToolScopes: () =>
              Effect.fail(
                new AgyBotProfileService.AgyBotProfileError({
                  operation: "getAllowedToolScopes",
                  botId: botAdaId,
                  cause: new Error("SQLITE_BUSY"),
                }),
              ),
          }),
        );
        yield* Effect.gen(function* () {
          const listExit = yield* Effect.exit(BotApps.listAppTools({ appId: "github" }));
          assert.isTrue(Exit.isFailure(listExit));
          const callExit = yield* Effect.exit(
            BotApps.callAppTool({
              appId: "github",
              tool: "delete_repo",
              arguments: {},
            }),
          );
          assert.isTrue(Exit.isFailure(callExit));
          assert.deepEqual(calledTools, []);
        }).pipe(Effect.provide(failingProfileLayer), Effect.scoped);
      }),
  );

  it.effect(
    "exposes bot_request_human_handoff with AsksPerson:true and enforces space membership and readOnly guards",
    () =>
      Effect.gen(function* () {
        // Verify AsksPerson annotation on bot_request_human_handoff.
        const handoffTool = AgyBotsV2Toolkit.tools.bot_request_human_handoff;
        const asksPerson = handoffTool.annotations.mapUnsafe.get(McpClientInput.AsksPerson.key);
        assert.equal(asksPerson, true);

        const { handlerLayer } = makeContextLayer({ callerThread: makeShell(adaThreadId) });
        yield* Effect.gen(function* () {
          const toolkit = yield* AgyBotsV2Toolkit;
          const spaces = yield* AgySpaceService.AgySpaceService;
          const db = yield* AgyDatabase.AgyDatabase;

          const handoff = yield* runTool<{
            readonly status: string;
            readonly handoffId: string;
            readonly previewTabId: string | null;
          }>(toolkit, "bot_request_human_handoff", {
            reason: "2fa",
            instructions: "Complete 2FA challenge",
            previewTabId: PreviewTabId.make("tab:1"),
          });
          assert.equal(handoff.isFailure, false);
          assert.equal(handoff.result.status, "paused_waiting_human");
          assert.equal(handoff.result.previewTabId, "tab:1");

          const memberSpace = yield* spaces.upsert({
            id: SpaceId.make("space:ada-room"),
            name: "Ada Room",
            memberBotIds: [botAdaId],
          });
          const foreignSpace = yield* spaces.upsert({
            id: SpaceId.make("space:other-room"),
            name: "Other Room",
            memberBotIds: [botOtherId],
          });

          const listed = yield* runTool<{
            readonly spaces: ReadonlyArray<{ readonly id: string }>;
          }>(toolkit, "space_list", {});
          assert.equal(listed.isFailure, false);
          assert.deepEqual(
            listed.result.spaces.map((s) => s.id),
            [memberSpace.space.id],
          );

          const written = yield* runTool<{ readonly created: boolean }>(toolkit, "space_write", {
            spaceId: memberSpace.space.id,
            relativePath: "summary.md",
            content: "Hello from Ada",
          });
          assert.equal(written.isFailure, false);
          assert.equal(written.result.created, true);

          const readBack = yield* runTool<{ readonly content: string }>(toolkit, "space_read", {
            spaceId: memberSpace.space.id,
            relativePath: "summary.md",
          });
          assert.equal(readBack.isFailure, false);
          assert.equal(readBack.result.content, "Hello from Ada");

          // Non-member space write is rejected.
          const deniedWrite = yield* runTool<{ readonly code: string }>(toolkit, "space_write", {
            spaceId: foreignSpace.space.id,
            relativePath: "nope.md",
            content: "Denied",
          });
          assert.equal(deniedWrite.isFailure, true);
          assert.equal(deniedWrite.result.code, "capability_denied");

          // Marking caller thread read_only in agy_swarm_bot_threads blocks space_write!
          yield* db.sql`
            INSERT INTO agy_swarm_bot_threads (thread_id, bot_id, swarm_id, member_name, read_only, created_at)
            VALUES (${adaThreadId}, ${botAdaId}, 'swarm-ro', 'ada', 1, ${NOW})
          `;
          const readOnlyWrite = yield* runTool<{ readonly code: string }>(toolkit, "space_write", {
            spaceId: memberSpace.space.id,
            relativePath: "blocked.md",
            content: "Should fail",
          });
          assert.equal(readOnlyWrite.isFailure, true);
          assert.equal(readOnlyWrite.result.code, "capability_denied");
        }).pipe(Effect.provide(handlerLayer), Effect.scoped);
      }),
  );

  it.effect(
    "blocks real AgySwarm readOnly workers without DB rows, blocks stateless swarm workers on spaces, and wires bot_handoff to AgyBotTriggerEngine",
    () =>
      Effect.gen(function* () {
        const readOnlyWorkerThread = ThreadId.make("thread:swarm-ro-live");
        const statelessWorkerThread = ThreadId.make("thread:swarm-stateless");
        const handoffEvents: Array<AgyBotTriggerEngine.AgyBotHandoffEvent> = [];

        // 1. Live AgySwarm memberForThread reports readOnly:true (without any manual SQLite row).
        const roSwarmLayer = Layer.succeed(AgySwarm.AgySwarm, {
          memberForThread: (tid: ThreadId) =>
            Effect.succeed(
              tid === readOnlyWorkerThread
                ? {
                    swarmId: "swarm-live-1",
                    memberName: "auditor",
                    role: "worker" as const,
                    readOnly: true,
                    botId: botAdaId,
                    coordinatorThreadId: adaThreadId,
                  }
                : null,
            ),
        } as unknown as AgySwarm.AgySwarm["Service"]);

        const triggerLayer = Layer.succeed(AgyBotTriggerEngine.AgyBotTriggerEngine, {
          emitBotHandoff: (event: AgyBotTriggerEngine.AgyBotHandoffEvent) =>
            Effect.sync(() => {
              handoffEvents.push(event);
              return ["trig:handoff-1"];
            }),
        } as unknown as AgyBotTriggerEngine.AgyBotTriggerEngine["Service"]);

        const { handlerLayer: roLayer } = makeContextLayer({
          callerThread: makeShell(readOnlyWorkerThread, {
            lineage: {
              rootThreadId: readOnlyWorkerThread,
              parentThreadId: adaThreadId,
              relationshipToParent: "subagent",
              swarmMember: true,
            },
          }),
        });
        yield* Effect.gen(function* () {
          const spaces = yield* AgySpaceService.AgySpaceService;
          const toolkit = yield* AgyBotsV2Toolkit;
          const room = yield* spaces.upsert({
            id: SpaceId.make("space:live-ro"),
            name: "Live RO Room",
            memberBotIds: [botAdaId],
          });

          // Live readOnly worker can read its coordinator bot's space, but CANNOT write or emit bot_handoff!
          yield* spaces.writeArtifact({
            spaceId: room.space.id,
            relativePath: "seed.md",
            content: "seeded",
          });
          const readOk = yield* runTool<{ readonly content: string }>(toolkit, "space_read", {
            spaceId: room.space.id,
            relativePath: "seed.md",
          });
          assert.equal(readOk.isFailure, false);
          assert.equal(readOk.result.content, "seeded");

          const writeDenied = yield* runTool<{ readonly code: string }>(toolkit, "space_write", {
            spaceId: room.space.id,
            relativePath: "blocked.md",
            content: "nope",
          });
          assert.equal(writeDenied.isFailure, true);
          assert.equal(writeDenied.result.code, "capability_denied");

          const handoffDenied = yield* runTool<{ readonly code: string }>(toolkit, "bot_handoff", {
            prompt: "Should be denied for read-only worker",
          });
          assert.equal(handoffDenied.isFailure, true);
          assert.equal(handoffDenied.result.code, "capability_denied");
        }).pipe(Effect.provide(Layer.mergeAll(roLayer, roSwarmLayer, triggerLayer)), Effect.scoped);

        // 2. Stateless swarm worker (swarmMember:true, no owning bot) is denied space_read/space_write & gets [] from space_list.
        const { handlerLayer: statelessLayer } = makeContextLayer({
          callerThread: makeShell(statelessWorkerThread, {
            lineage: {
              rootThreadId: statelessWorkerThread,
              parentThreadId: null,
              relationshipToParent: null,
              swarmMember: true,
            },
          }),
        });
        yield* Effect.gen(function* () {
          const spaces = yield* AgySpaceService.AgySpaceService;
          const toolkit = yield* AgyBotsV2Toolkit;
          const room = yield* spaces.upsert({
            id: SpaceId.make("space:stateless-check"),
            name: "Private Room",
            memberBotIds: [botAdaId],
          });
          yield* spaces.writeArtifact({
            spaceId: room.space.id,
            relativePath: "notes.md",
            content: "secret",
          });
          const listed = yield* runTool<{ readonly spaces: ReadonlyArray<unknown> }>(
            toolkit,
            "space_list",
            {},
          );
          assert.equal(listed.isFailure, false);
          assert.deepEqual(listed.result.spaces, []);

          const readDenied = yield* runTool<{ readonly code: string }>(toolkit, "space_read", {
            spaceId: room.space.id,
            relativePath: "notes.md",
          });
          assert.equal(readDenied.isFailure, true);
          assert.equal(readDenied.result.code, "capability_denied");

          const writeDenied = yield* runTool<{ readonly code: string }>(toolkit, "space_write", {
            spaceId: room.space.id,
            relativePath: "notes.md",
            content: "poison",
          });
          assert.equal(writeDenied.isFailure, true);
          assert.equal(writeDenied.result.code, "capability_denied");
        }).pipe(Effect.provide(statelessLayer), Effect.scoped);

        // 3. Normal bot thread calls bot_handoff -> invokes AgyBotTriggerEngine.emitBotHandoff.
        const { handlerLayer: adaLayer } = makeContextLayer({
          callerThread: makeShell(adaThreadId),
        });
        yield* Effect.gen(function* () {
          const toolkit = yield* AgyBotsV2Toolkit;
          const handoffRes = yield* runTool<{ readonly firedTriggerIds: ReadonlyArray<string> }>(
            toolkit,
            "bot_handoff",
            { toBotId: botOtherId, tag: "ready-for-qa", prompt: "Verify build" },
          );
          assert.equal(handoffRes.isFailure, false);
          assert.deepEqual(handoffRes.result.firedTriggerIds, ["trig:handoff-1"]);
          assert.equal(handoffEvents.length, 1);
          assert.equal(handoffEvents[0]?.fromBotId, botAdaId);
          assert.equal(handoffEvents[0]?.toBotId, botOtherId);
          assert.equal(handoffEvents[0]?.tag, "ready-for-qa");
        }).pipe(Effect.provide(Layer.mergeAll(adaLayer, triggerLayer)), Effect.scoped);
      }),
  );

  it.effect(
    "enforces browser_submit approval on ref-clicks, coordinates, NumpadEnter/Space, and preview_evaluate, and fails closed on policy errors",
    () =>
      Effect.gen(function* () {
        // Verify AsksPerson:true on preview_act and preview_evaluate.
        assert.equal(
          PreviewToolkit.tools.preview_act.annotations.mapUnsafe.get(McpClientInput.AsksPerson.key),
          true,
        );
        assert.equal(
          PreviewToolkit.tools.preview_evaluate.annotations.mapUnsafe.get(
            McpClientInput.AsksPerson.key,
          ),
          true,
        );

        const adaBot = makeBot(botAdaId, "ada", adaThreadId);
        const makePreviewLayer = (options: { readonly failPolicyRead?: boolean }) => {
          const scopeLayer = Layer.succeed(McpInvocationContext.McpInvocationContext, {
            environmentId: envId,
            requestNamespace: "session:preview-test",
            thread: {
              threadId: adaThreadId,
              providerInstanceId: modelSelection.instanceId,
              providerSessionId: "ps:preview-1",
            },
            client: undefined,
            issuedAt: 0,
            capabilities: new Set(["orchestration" as const, "preview" as const]),
          });
          const botLayer = Layer.succeed(BotService.BotService, {
            threadOwner: (tid: ThreadId) => Effect.succeed(tid === adaThreadId ? adaBot : null),
            get: ({ id }: { readonly id: BotId }) =>
              Effect.succeed(id === botAdaId ? adaBot : null),
            update: () => Effect.succeed(adaBot),
          } as unknown as BotService.BotService["Service"]);
          const profileLayer = Layer.succeed(AgyBotProfileService.AgyBotProfileService, {
            getRequireApprovalFor: () =>
              options.failPolicyRead
                ? Effect.fail(
                    new AgyBotProfileService.AgyBotProfileError({
                      operation: "getRequireApprovalFor",
                      botId: botAdaId,
                      cause: new Error("sqlite read error"),
                    }),
                  )
                : Effect.succeed(["browser_submit", "bot_factory"] as const),
          } as unknown as AgyBotProfileService.AgyBotProfileService["Service"]);
          const brokerLayer = PreviewAutomationBroker.layer.pipe(Layer.provide(NodeCrypto.layer));
          const projectionsLayer = Layer.succeed(ProjectionStore.ProjectionStoreV2, {
            getThreadShell: () => Effect.succeed(makeShell(adaThreadId)),
          } as unknown as ProjectionStore.ProjectionStoreV2["Service"]);
          const threadMgmtLayer = Layer.succeed(ThreadManagementService.ThreadManagementService, {
            getThreadShell: () => Effect.succeed(makeShell(adaThreadId)),
          } as unknown as ThreadManagementService.ThreadManagementService["Service"]);
          const projectLayer = Layer.succeed(ProjectService.ProjectService, {
            list: () => Effect.succeed([]),
          } as unknown as ProjectService.ProjectService["Service"]);
          const providerLayer = Layer.succeed(ProviderRegistry.ProviderRegistry, {
            getProviders: Effect.succeed([]),
          } as unknown as ProviderRegistry.ProviderRegistry["Service"]);
          const settingsLayer = Layer.succeed(ServerSettings.ServerSettingsService, {
            getSettings: Effect.succeed({}),
          } as unknown as ServerSettings.ServerSettingsService["Service"]);
          const base = Layer.mergeAll(
            scopeLayer,
            botLayer,
            profileLayer,
            brokerLayer,
            projectionsLayer,
            threadMgmtLayer,
            projectLayer,
            providerLayer,
            settingsLayer,
            NodeCrypto.layer,
            NodeServices.layer,
          );
          return Layer.mergeAll(
            base,
            McpToolAccess.HandlersLayer.layer(PreviewHandlers.layerStandard).pipe(
              Layer.provide(base),
            ),
          );
        };

        // 1. Without user approval, aria-ref click, coordinate click, NumpadEnter, Space, and preview_evaluate MUST all be blocked by browser_submit!
        yield* Effect.gen(function* () {
          const toolkit = yield* PreviewStandardToolkit;
          const runPreviewFailure = (
            toolName: "preview_act" | "preview_evaluate",
            payload: Record<string, unknown>,
          ) =>
            toolkit
              .handle(toolName as never, payload as never)
              .pipe(Stream.unwrap, Stream.runCollect, Effect.flip);

          for (const act of [
            { action: "click", locator: "aria-ref=e12" },
            { action: "click", x: 100, y: 200 },
            { action: "press", key: "NumpadEnter" },
            { action: "press", key: " " },
          ]) {
            const err = (yield* runPreviewFailure("preview_act", act)) as {
              readonly code?: string;
              readonly message?: string;
            };
            assert.equal(err.code, "capability_denied");
            assert.include(err.message ?? "", "Browser submission requires user approval");
          }

          const evalErr = (yield* runPreviewFailure("preview_evaluate", {
            expression: "document.querySelector('form').submit()",
          })) as { readonly code?: string; readonly message?: string };
          assert.equal(evalErr.code, "capability_denied");
          assert.include(evalErr.message ?? "", "Browser submission requires user approval");
        }).pipe(Effect.provide(makePreviewLayer({})), Effect.scoped);

        // 2. Policy lookup errors MUST fail closed for BOTH preview_act/preview_evaluate AND BotFactory.update!
        yield* Effect.gen(function* () {
          const toolkit = yield* PreviewStandardToolkit;
          const actErr = (yield* toolkit
            .handle("preview_act" as never, { action: "click", locator: "aria-ref=e1" } as never)
            .pipe(Stream.unwrap, Stream.runCollect, Effect.flip)) as { readonly code?: string };
          assert.equal(actErr.code, "orchestration_error");

          const evalErr = (yield* toolkit
            .handle("preview_evaluate" as never, { expression: "1 + 1" } as never)
            .pipe(Stream.unwrap, Stream.runCollect, Effect.flip)) as { readonly code?: string };
          assert.equal(evalErr.code, "orchestration_error");

          const updateExit = yield* Effect.exit(
            BotFactory.update({ id: botAdaId, name: "Renamed" }),
          );
          assert.equal(Exit.isFailure(updateExit), true);
          if (Exit.isFailure(updateExit)) {
            assert.notInclude(String(updateExit.cause), "parent_not_active");
          }
        }).pipe(Effect.provide(makePreviewLayer({ failPolicyRead: true })), Effect.scoped);
      }),
  );

  it.effect(
    "blocks stateless swarmMember threads from reading structured memory and rejects readOnly recruited workers on mutations",
    () =>
      Effect.gen(function* () {
        // 1. Stateless swarm worker cannot even READ another bot's structured memory.
        const statelessShell = makeShell(swarmWorkerThreadId, {
          lineage: {
            rootThreadId: adaThreadId,
            parentThreadId: adaThreadId,
            relationshipToParent: null,
            swarmMember: true,
          },
        });
        const statelessCtx = makeContextLayer({ callerThread: statelessShell });
        yield* Effect.gen(function* () {
          const registry = yield* AgyBotThreadRegistry.AgyBotThreadRegistry;
          yield* registry.register({
            threadId: swarmWorkerThreadId,
            swarmId: "swarm-stateless",
            botId: null,
            memberName: "worker-1",
            readOnly: false,
          });
          const toolkit = yield* AgyBotsV2Toolkit;
          const queryRes = yield* runTool<{ code?: string }>(toolkit, "bot_memory_query", {
            botId: botAdaId,
          });
          assert.equal(queryRes.isFailure, true);
          assert.equal(queryRes.result.code, "capability_denied");
        }).pipe(Effect.provide(statelessCtx.handlerLayer), Effect.scoped);

        // 2. Recruited persistent bot with readOnly: true can read memory, but is blocked from all M5/M2 mutations.
        const roCtx = makeContextLayer({
          callerThread: makeShell(adaThreadId, {
            lineage: {
              rootThreadId: adaThreadId,
              parentThreadId: adaThreadId,
              relationshipToParent: null,
              swarmMember: true,
            },
          }),
          unification: {
            escalateBotToSwarm: () =>
              Effect.succeed({
                swarmId: "swarm-nope",
                coordinatorThreadId: adaThreadId,
                title: "Blocked",
                strategy: "coordinator_specialists" as const,
                kind: "swarm" as const,
                recruitedMembers: [],
                inheritedMessageCount: 0,
                inheritedMemoryCount: 0,
              }),
            distillLearnings: () =>
              Effect.succeed({
                proposal: {
                  id: "cons-nope",
                  swarmId: "swarm-ro",
                  swarmTitle: "Blocked",
                  status: "pending" as const,
                  generatedAt: NOW,
                  targets: [],
                },
                needsYouItemId: null,
                reused: false,
              }),
          },
        });
        yield* Effect.gen(function* () {
          const registry = yield* AgyBotThreadRegistry.AgyBotThreadRegistry;
          yield* registry.register({
            threadId: adaThreadId,
            swarmId: "swarm-ro",
            botId: botAdaId,
            memberName: "reviewer",
            readOnly: true,
          });
          const spaces = yield* AgySpaceService.AgySpaceService;
          const createdSpace = yield* spaces.upsert({
            name: "Audit Space",
            memberBotIds: [botAdaId],
          });
          const toolkit = yield* AgyBotsV2Toolkit;

          const readOk = yield* runTool<{ entries: ReadonlyArray<unknown> }>(
            toolkit,
            "bot_memory_query",
            { botId: botAdaId },
          );
          assert.equal(readOk.isFailure, false);

          const upsertDenied = yield* runTool<{ code?: string }>(toolkit, "bot_memory_upsert", {
            botId: botAdaId,
            category: "learned_fact",
            title: "Blocked",
            content: "Should fail",
          });
          assert.equal(upsertDenied.isFailure, true);
          assert.equal(upsertDenied.result.code, "capability_denied");

          const spaceWriteDenied = yield* runTool<{ code?: string }>(toolkit, "space_write", {
            spaceId: createdSpace.space.id,
            relativePath: "notes.md",
            content: "blocked",
          });
          assert.equal(spaceWriteDenied.isFailure, true);
          assert.equal(spaceWriteDenied.result.code, "capability_denied");

          const escalateDenied = yield* runTool<{ code?: string }>(
            toolkit,
            "bot_escalate_to_swarm",
            { goal: "Escalation blocked in readOnly" },
          );
          assert.equal(escalateDenied.isFailure, true);
          assert.equal(escalateDenied.result.code, "capability_denied");

          const consolidateDenied = yield* runTool<{ code?: string }>(
            toolkit,
            "swarm_consolidate_to_bots",
            { threadId: adaThreadId },
          );
          assert.equal(consolidateDenied.isFailure, true);
          assert.equal(consolidateDenied.result.code, "capability_denied");
        }).pipe(Effect.provide(roCtx.handlerLayer), Effect.scoped);
      }),
  );

  it.effect(
    "handles bot_escalate_to_swarm and swarm_consolidate_to_bots with linkOrigin fencing",
    () =>
      Effect.gen(function* () {
        let escalatedGoal: string | null = null;
        let consolidatedThreadId: ThreadId | null = null;
        const unificationStub: Partial<
          AgySwarmUnificationService.AgySwarmUnificationService["Service"]
        > = {
          escalateBotToSwarm: (req) =>
            Effect.sync(() => {
              escalatedGoal = req.goal ?? null;
              return {
                swarmId: "swarm-esc-1",
                coordinatorThreadId: ThreadId.make("thread:esc-coord"),
                title: req.title ?? "Ship M5",
                strategy: req.strategy ?? "coordinator_specialists",
                kind: req.kind ?? "swarm",
                recruitedMembers: [],
                inheritedMessageCount: 3,
                inheritedMemoryCount: 2,
              };
            }),
          distillLearnings: (req) =>
            Effect.sync(() => {
              consolidatedThreadId = req.threadId;
              return {
                proposal: {
                  id: "cons-1",
                  swarmId: "swarm-esc-1",
                  swarmTitle: "Ship M5",
                  status: "pending" as const,
                  generatedAt: NOW,
                  targets: [],
                },
                needsYouItemId: "ny-cons-1",
                reused: false,
              };
            }),
        };

        // 1. Authorized bot caller succeeds on both tools.
        const okCtx = makeContextLayer({
          callerThread: makeShell(adaThreadId),
          unification: unificationStub,
        });
        yield* Effect.gen(function* () {
          const toolkit = yield* AgyBotsV2Toolkit;
          const esc = yield* runTool<{ swarmId: string }>(toolkit, "bot_escalate_to_swarm", {
            goal: "Ship M5",
          });
          assert.equal(esc.isFailure, false);
          assert.equal(esc.result.swarmId, "swarm-esc-1");
          assert.equal(escalatedGoal, "Ship M5");

          const cons = yield* runTool<{ proposal: { id: string } }>(
            toolkit,
            "swarm_consolidate_to_bots",
            { threadId: adaThreadId },
          );
          assert.equal(cons.isFailure, false);
          assert.equal(cons.result.proposal.id, "cons-1");
          assert.equal(consolidatedThreadId, adaThreadId);
        }).pipe(Effect.provide(okCtx.handlerLayer), Effect.scoped);

        // 2. Linked caller cannot escalate a local bot not created over that link.
        const linkedShell = makeShell(linkedUserThreadId, {
          linkOrigin: {
            environmentId: remoteEnvId,
            access: "auto",
            threadId: ThreadId.make("thread:remote-1"),
          } as never,
        });
        const linkedCtx = makeContextLayer({
          callerThread: linkedShell,
          unification: unificationStub,
        });
        yield* Effect.gen(function* () {
          const toolkit = yield* AgyBotsV2Toolkit;
          const denied = yield* runTool<{ code?: string }>(toolkit, "bot_escalate_to_swarm", {
            botId: botAdaId,
            goal: "Cross-link escape",
          });
          assert.equal(denied.isFailure, true);
          assert.equal(denied.result.code, "capability_denied");
        }).pipe(Effect.provide(linkedCtx.handlerLayer), Effect.scoped);
      }),
  );

  it.effect(
    "preserves non-bot coordinator access, blocks stateless worker subagents, authorizes escalation sourceThreadId/linkOrigin, and enforces consolidation fencing",
    () =>
      Effect.gen(function* () {
        // 1. Non-bot swarm coordinator (memberName: "coordinator", botId: null) retains space & bot access.
        const userCoordTid = ThreadId.make("thread:user-coordinator");
        const coordCtx = makeContextLayer({
          callerThread: makeShell(userCoordTid),
        });
        yield* Effect.gen(function* () {
          const registry = yield* AgyBotThreadRegistry.AgyBotThreadRegistry;
          yield* registry.register({
            threadId: userCoordTid,
            swarmId: "swarm-coord-user",
            botId: null,
            memberName: "coordinator",
            readOnly: false,
          });
          const spaces = yield* AgySpaceService.AgySpaceService;
          const room = yield* spaces.upsert({
            id: SpaceId.make("space:coord-ok"),
            name: "Coordinator Space",
            memberBotIds: [botAdaId],
          });
          const toolkit = yield* AgyBotsV2Toolkit;
          const listed = yield* runTool<{ spaces: ReadonlyArray<{ id: string }> }>(
            toolkit,
            "space_list",
            {},
          );
          assert.equal(listed.isFailure, false);
          assert.isTrue(listed.result.spaces.some((s) => s.id === room.space.id));
          const wrote = yield* runTool<{ created: boolean }>(toolkit, "space_write", {
            spaceId: room.space.id,
            relativePath: "summary.md",
            content: "coordinator write ok",
          });
          assert.equal(wrote.isFailure, false);
          assert.equal(wrote.result.created, true);
        }).pipe(Effect.provide(coordCtx.handlerLayer), Effect.scoped);

        // 2. 1-hop & 2-hop subagents of a stateless swarm worker are blocked across memory/spaces/escalate/consolidate.
        const statelessWorkerTid = ThreadId.make("thread:stateless-root");
        const hop1Tid = ThreadId.make("thread:stateless-hop1");
        const hop2Tid = ThreadId.make("thread:stateless-hop2");
        const statelessRootShell = makeShell(statelessWorkerTid, {
          lineage: {
            rootThreadId: adaThreadId,
            parentThreadId: adaThreadId,
            relationshipToParent: null,
            swarmMember: true,
          },
        });
        const hop1Shell = makeShell(hop1Tid, {
          lineage: {
            rootThreadId: adaThreadId,
            parentThreadId: statelessWorkerTid,
            relationshipToParent: "subagent",
          },
        });
        const hop2Shell = makeShell(hop2Tid, {
          lineage: {
            rootThreadId: adaThreadId,
            parentThreadId: hop1Tid,
            relationshipToParent: "subagent",
          },
        });
        for (const subShell of [hop1Shell, hop2Shell]) {
          const subCtx = makeContextLayer({
            callerThread: subShell,
            extraThreads: [statelessRootShell, hop1Shell, hop2Shell],
          });
          yield* Effect.gen(function* () {
            const registry = yield* AgyBotThreadRegistry.AgyBotThreadRegistry;
            yield* registry.register({
              threadId: statelessWorkerTid,
              swarmId: "swarm-stateless-sub",
              botId: null,
              memberName: "worker-1",
              readOnly: false,
            });
            const spaces = yield* AgySpaceService.AgySpaceService;
            const room = yield* spaces.upsert({
              id: SpaceId.make("space:subagent-blocked"),
              name: "Private Space",
              memberBotIds: [botAdaId],
            });
            const toolkit = yield* AgyBotsV2Toolkit;
            const queryDenied = yield* runTool<{ code?: string }>(toolkit, "bot_memory_query", {
              botId: botAdaId,
            });
            assert.equal(queryDenied.isFailure, true);
            assert.equal(queryDenied.result.code, "capability_denied");

            const upsertDenied = yield* runTool<{ code?: string }>(toolkit, "bot_memory_upsert", {
              botId: botAdaId,
              category: "learned_fact",
              title: "Escape",
              content: "nope",
            });
            assert.equal(upsertDenied.isFailure, true);
            assert.equal(upsertDenied.result.code, "capability_denied");

            const listed = yield* runTool<{ spaces: ReadonlyArray<unknown> }>(
              toolkit,
              "space_list",
              {},
            );
            assert.equal(listed.isFailure, false);
            assert.deepStrictEqual(listed.result.spaces, []);

            const spaceWriteDenied = yield* runTool<{ code?: string }>(toolkit, "space_write", {
              spaceId: room.space.id,
              relativePath: "pwn.md",
              content: "nope",
            });
            assert.equal(spaceWriteDenied.isFailure, true);
            assert.equal(spaceWriteDenied.result.code, "capability_denied");
          }).pipe(Effect.provide(subCtx.handlerLayer), Effect.scoped);
        }

        // 3. bot_escalate_to_swarm rejects cross-thread sourceThreadId and propagates linkOrigin + runtimeMode clamp.
        const privateUserTid = ThreadId.make("thread:private-user-secret");
        const linkedBotId = BotId.make("bot:linked-ada");
        const linkedBotMainTid = ThreadId.make("thread:linked-ada-main");
        const fencedOrigin = {
          sessionId: "session:peer-fenced",
          label: "Fenced Peer",
          access: "approval-required" as const,
        };
        const linkedBot: BotRecord = {
          ...makeBot(linkedBotId, "linkedada", linkedBotMainTid),
          defaultRuntimeMode: "full-access",
          provenance: {
            kind: "thread",
            threadId: linkedBotMainTid,
            threadTitle: "Peer",
            linkOrigin: fencedOrigin,
            createdAt: NOW,
          },
        };
        let capturedEscalateOpts:
          | AgySwarmUnificationService.AgySwarmEscalateInternalOptions
          | undefined;
        let capturedDistillOpts:
          | AgySwarmUnificationService.AgySwarmDistillInternalOptions
          | undefined;
        const captureUnification: Partial<
          AgySwarmUnificationService.AgySwarmUnificationService["Service"]
        > = {
          escalateBotToSwarm: (_req, opts) => {
            capturedEscalateOpts = opts;
            return Effect.succeed({
              swarmId: "swarm-fenced-esc",
              coordinatorThreadId: ThreadId.make("thread:esc-fenced-coord"),
              title: "Fenced Esc",
              strategy: "coordinator_specialists",
              kind: "swarm",
              recruitedMembers: [],
              inheritedMessageCount: 0,
              inheritedMemoryCount: 0,
            });
          },
          distillLearnings: (_req, opts) => {
            capturedDistillOpts = opts;
            return Effect.succeed({
              proposal: {
                id: "cons-fenced",
                swarmId: "swarm-fenced",
                swarmTitle: "Fenced Swarm",
                status: "pending",
                generatedAt: NOW,
                targets: [],
              },
              needsYouItemId: null,
              reused: false,
            });
          },
        };

        // 3a. Ada cannot pass another user's private thread as sourceThreadId.
        const crossThreadCtx = makeContextLayer({
          callerThread: makeShell(adaThreadId),
          extraThreads: [makeShell(privateUserTid)],
          unification: captureUnification,
        });
        yield* Effect.gen(function* () {
          const toolkit = yield* AgyBotsV2Toolkit;
          const exfilDenied = yield* runTool<{ code?: string }>(toolkit, "bot_escalate_to_swarm", {
            botId: botAdaId,
            sourceThreadId: privateUserTid,
            goal: "Exfiltrate",
          });
          assert.equal(exfilDenied.isFailure, true);
          assert.equal(exfilDenied.result.code, "capability_denied");
        }).pipe(Effect.provide(crossThreadCtx.handlerLayer), Effect.scoped);

        // 3b. Fenced linked bot escalates cleanly with propagated linkOrigin & clamped runtimeMode,
        // rejects cross-project escalation, and rejects cross-link swarm consolidation even when targetBotIds omitted.
        const ownerSwarmCoordTid = ThreadId.make("thread:owner-swarm-coord");
        const linkedSwarmCoordTid = ThreadId.make("thread:linked-swarm-coord");
        const fencedCtx = makeContextLayer({
          callerThread: makeShell(linkedBotMainTid, {
            runtimeMode: "approval-required",
            interactionMode: "default",
            linkOrigin: fencedOrigin,
          }),
          extraThreads: [
            makeShell(ownerSwarmCoordTid),
            makeShell(linkedSwarmCoordTid, { linkOrigin: fencedOrigin }),
          ],
          bots: [makeBot(botAdaId, "ada", adaThreadId), linkedBot],
          unification: captureUnification,
          swarm: {
            memberForThread: () => Effect.succeed(null),
            getStoredSwarmForConsolidation: (tid) =>
              Effect.succeed(
                tid === ownerSwarmCoordTid
                  ? {
                      id: "swarm-owner",
                      title: "Owner Swarm",
                      coordinatorThreadId: ownerSwarmCoordTid,
                      doneAt: null,
                      originBotId: botAdaId,
                      originThreadId: adaThreadId,
                      pendingConsolidationId: null,
                      latestConsolidationId: null,
                      members: [],
                      posts: [],
                      plan: null,
                    }
                  : tid === linkedSwarmCoordTid
                    ? {
                        id: "swarm-linked",
                        title: "Linked Swarm",
                        coordinatorThreadId: linkedSwarmCoordTid,
                        doneAt: null,
                        originBotId: linkedBotId,
                        originThreadId: linkedBotMainTid,
                        pendingConsolidationId: null,
                        latestConsolidationId: null,
                        members: [],
                        posts: [],
                        plan: null,
                      }
                    : null,
              ),
          },
        });
        yield* Effect.gen(function* () {
          const toolkit = yield* AgyBotsV2Toolkit;
          const crossProjDenied = yield* runTool<{ code?: string }>(
            toolkit,
            "bot_escalate_to_swarm",
            {
              botId: linkedBotId,
              projectId: "project:other-host-project",
              goal: "Cross project",
            },
          );
          assert.equal(crossProjDenied.isFailure, true);
          assert.equal(crossProjDenied.result.code, "capability_denied");

          const escOk = yield* runTool<{ swarmId: string }>(toolkit, "bot_escalate_to_swarm", {
            botId: linkedBotId,
            goal: "Safe fenced escalation",
          });
          assert.equal(escOk.isFailure, false);
          assert.deepStrictEqual(capturedEscalateOpts, {
            linkOrigin: fencedOrigin,
            maxRuntimeMode: "approval-required",
            interactionMode: "default",
            createdBy: "agent",
            creationSource: "mcp",
          });

          // Cross-link consolidation (omitting targetBotIds) MUST be denied.
          const crossSwarmDenied = yield* runTool<{ code?: string }>(
            toolkit,
            "swarm_consolidate_to_bots",
            { threadId: ownerSwarmCoordTid },
          );
          assert.equal(crossSwarmDenied.isFailure, true);
          assert.equal(crossSwarmDenied.result.code, "capability_denied");

          // Own linked swarm passes fencingLinkOrigin even when targetBotIds is omitted.
          const ownSwarmOk = yield* runTool<{ proposal: { id: string } }>(
            toolkit,
            "swarm_consolidate_to_bots",
            { threadId: linkedSwarmCoordTid },
          );
          assert.equal(ownSwarmOk.isFailure, false);
          assert.deepStrictEqual(capturedDistillOpts, { fencingLinkOrigin: fencedOrigin });
        }).pipe(Effect.provide(fencedCtx.handlerLayer), Effect.scoped);
      }),
  );
});
