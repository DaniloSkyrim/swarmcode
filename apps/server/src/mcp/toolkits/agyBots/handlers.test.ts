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
import * as AgyLayers from "../../../agy/AgyLayers.ts";
import * as AgyBotProfileService from "../../../agy/bots/AgyBotProfileService.ts";
import * as AgyNeedsYouService from "../../../agy/needsYou/AgyNeedsYouService.ts";
import * as AgySpaceService from "../../../agy/spaces/AgySpaceService.ts";
import * as BotConnectedAppsService from "../../../bots/BotConnectedAppsService.ts";
import * as BotService from "../../../bots/BotService.ts";
import * as ConnectedAppMcpClient from "../../../bots/ConnectedAppMcpClient.ts";
import * as ProjectionStore from "../../../orchestration-v2/ProjectionStore.ts";
import * as ThreadManagementService from "../../../orchestration-v2/ThreadManagementService.ts";
import * as McpClientInput from "../../McpClientInput.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";
import * as McpToolAccess from "../../McpToolAccess.ts";
import * as BotApps from "../bots/apps.ts";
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
  readonly bots?: ReadonlyArray<BotRecord>;
  readonly remoteTools?: ReadonlyArray<ConnectedAppMcpClient.RemoteTool>;
  readonly calledTools?: Array<string>;
}) => {
  const bots = input.bots ?? [
    makeBot(botAdaId, "ada", adaThreadId),
    makeBot(botOtherId, "other", null),
  ];
  const caller = input.callerThread;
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
      getThreadShell: (tid) => Effect.succeed(caller?.id === tid ? caller : null),
    }),
    Layer.mock(ThreadManagementService.ThreadManagementService)({
      getThreadShell: (tid) => Effect.succeed(caller?.id === tid ? caller : null),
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
    | "space_list"
    | "space_read"
    | "space_write",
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
});
