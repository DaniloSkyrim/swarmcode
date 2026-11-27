import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import {
  type BotRecord,
  BotId,
  EnvironmentId,
  type ModelSelection,
  ProjectId,
  ProviderInstanceId,
  ThreadId,
  type OrchestrationV2ThreadShell,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import type { PlatformError } from "effect/PlatformError";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";

import * as BotHandoffService from "../../../bots/BotHandoffService.ts";
import * as BotMemoryService from "../../../bots/BotMemoryService.ts";
import * as BotService from "../../../bots/BotService.ts";
import * as BotStore from "../../../bots/BotStore.ts";
import * as ServerConfig from "../../../config.ts";
import * as ThreadLaunch from "../../../orchestration-v2/ThreadLaunchService.ts";
import * as ThreadManagement from "../../../orchestration-v2/ThreadManagementService.ts";
import * as ProjectionStore from "../../../orchestration-v2/ProjectionStore.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";
import * as McpToolAccess from "../../McpToolAccess.ts";
import * as BotsHandlers from "./handlers.ts";
import { BotsToolkit } from "./tools.ts";

const at = "2026-01-01T00:00:00.000Z";
const botId = BotId.make("bot:ada");
const targetBotId = BotId.make("bot:worker");
const projectId = ProjectId.make("project:one");
const sourceThreadId = ThreadId.make("thread:source");
const mainThreadId = ThreadId.make("thread:main");
const modelSelection: ModelSelection = {
  instanceId: ProviderInstanceId.make("claudeAgent"),
  model: "claude-opus",
};

const bot = (id: BotId, handle: string, main: ThreadId | null = null): BotRecord => ({
  id,
  name: handle,
  handle,
  title: "Operator",
  rolePrompt: "Be careful.",
  identityHash: "0".repeat(64),
  avatar: { kind: "monogram", value: handle.slice(0, 2).toUpperCase(), color: "blue" },
  preferredModelSelection: modelSelection,
  defaultRuntimeMode: "approval-required",
  assignedProjectIds: [projectId],
  skillNames: [],
  connectedAppIds: [],
  browserProfileId: null,
  mainThreadId: main,
  memoryRoot: `/tmp/${handle}`,
  createdAt: at,
  updatedAt: at,
  archivedAt: null,
});

const shell = (id: ThreadId) =>
  ({
    id,
    projectId,
    title: "Thread",
    modelSelection,
    runtimeMode: "full-access",
    interactionMode: "default",
    status: "idle",
    deletedAt: null,
    archivedAt: null,
    managedByBotId: botId,
    updatedAt: { epochMillis: 1 },
  }) as unknown as OrchestrationV2ThreadShell;

const harness = (input?: {
  readonly bots?: ReadonlyArray<BotRecord>;
  readonly launched?: Array<ThreadLaunch.ThreadLaunchInput>;
  readonly sent?: Array<ThreadManagement.ThreadManagementSendInput>;
  readonly memoryWrites?: Array<{
    readonly relativePath: string;
    readonly content: string;
    readonly expectedSha256?: string | null | undefined;
  }>;
  readonly shells?: ReadonlyArray<OrchestrationV2ThreadShell>;
  readonly archivedShells?: ReadonlyArray<OrchestrationV2ThreadShell>;
  readonly inbox?: ReadonlyArray<unknown>;
}) => {
  const bots = input?.bots ?? [bot(botId, "ada"), bot(targetBotId, "worker", mainThreadId)];
  const dependencies = Layer.mergeAll(
    Layer.succeed(McpInvocationContext.McpInvocationContext, {
      environmentId: EnvironmentId.make("environment"),
      requestNamespace: "client:session-1",
      thread: undefined,
      client: { sessionId: "session-1", label: "Test client", access: "full-access" as const },
      issuedAt: 0,
      capabilities: new Set(["orchestration" as const]),
    }),
    Layer.mock(BotService.BotService)({
      list: () => Effect.succeed(bots.filter((record) => record.archivedAt === null)),
      get: ({ id }) => Effect.succeed(bots.find((record) => record.id === id) ?? null),
    }),
    Layer.mock(BotStore.BotStore)({
      listInboxItems: () => Effect.succeed((input?.inbox ?? []) as never),
    }),
    Layer.mock(BotMemoryService.BotMemoryService)({
      readFile: () => Effect.succeed(null),
      writeFile: (_bot, write) => {
        input?.memoryWrites?.push(write);
        return Effect.succeed({
          relativePath: write.relativePath,
          kind: "memory",
          content: write.content,
          sha256: "1".repeat(64),
          updatedAt: at,
        } as never);
      },
      listPlaybooks: () => Effect.succeed([]),
      savePlaybook: (_bot, playbook) =>
        Effect.succeed({
          id: "playbook:one",
          slug: playbook.slug,
          title: playbook.title,
          description: playbook.description ?? null,
          relativePath: `playbooks/${playbook.slug}.md`,
          content: playbook.content,
          updatedAt: at,
        } as never),
    }),
    Layer.mock(BotHandoffService.BotHandoffService)({
      create: (create) =>
        Effect.succeed({
          id: "handoff:one",
          fromBotId: create.fromBotId,
          toBotId: targetBotId,
          sourceThreadId: create.sourceThreadId,
          targetThreadId: null,
          prompt: create.prompt,
          summary: create.summary ?? null,
          status: "pending",
          depth: 0,
          createdAt: at,
          updatedAt: at,
          completedAt: null,
        } as never),
      start: (id, targetThreadId) =>
        Effect.succeed({
          id,
          fromBotId: botId,
          toBotId: targetBotId,
          sourceThreadId,
          targetThreadId,
          prompt: "Task",
          summary: null,
          status: "working",
          depth: 0,
          createdAt: at,
          updatedAt: at,
          completedAt: null,
        } as never),
      cancel: () => Effect.die("unexpected cancel"),
    }),
    Layer.mock(ThreadLaunch.ThreadLaunchService)({
      launch: (launch) => {
        input?.launched?.push(launch);
        return Effect.succeed({
          threadId: launch.threadId ?? ThreadId.make("thread:launched"),
          projection: {
            thread: {
              id: launch.threadId ?? ThreadId.make("thread:launched"),
              projectId: launch.projectId,
              title: launch.title,
              modelSelection: launch.modelSelection,
            },
            runs: [],
          },
          resumed: false,
        } as never);
      },
    }),
    Layer.mock(ThreadManagement.ThreadManagementService)({
      getThreadShell: (id) =>
        Effect.succeed(id === sourceThreadId ? shell(id) : id === mainThreadId ? shell(id) : null),
      sendToThread: (send) => {
        input?.sent?.push(send);
        return Effect.succeed({ delivery: "started", message: { attachments: [] } } as never);
      },
    }),
    Layer.mock(ProjectionStore.ProjectionStoreV2)({
      readShellSnapshot: () =>
        Effect.succeed(
          Effect.succeed({
            threads: input?.shells ?? [],
            archivedThreads: input?.archivedShells ?? [],
            sequence: 0,
          } as never),
        ),
    }),
    ServerConfig.ServerConfig.layerTest(process.cwd(), "/tmp/t3-bots-test"),
  ).pipe(Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)));
  return dependencies;
};

const callTool = <A>(
  dependencies: Layer.Layer<never, PlatformError>,
  name: string,
  input: Record<string, unknown>,
) =>
  Effect.gen(function* () {
    const toolkit = yield* BotsToolkit.pipe(
      Effect.provide(
        McpToolAccess.HandlersLayer.layer(BotsHandlers.layer).pipe(Layer.provide(dependencies)),
      ),
    );
    const result = yield* toolkit
      .handle(name as never, input as never)
      .pipe(Stream.unwrap, Stream.runCollect, Effect.provide(dependencies));
    return result.at(-1)?.result as A;
  }).pipe(Effect.provide(dependencies));

it.effect("bot_list returns non-archived bot routing and model metadata", () =>
  Effect.gen(function* () {
    const result = yield* callTool<{ bots: ReadonlyArray<Record<string, unknown>> }>(
      harness(),
      "bot_list",
      {},
    );
    assert.equal(result.bots.length, 2);
    assert.equal(result.bots[0]?.id, botId);
    assert.equal(result.bots[0]?.handle, "ada");
    assert.deepStrictEqual(result.bots[0]?.assignedProjectIds, [projectId]);
    assert.deepStrictEqual(result.bots[0]?.preferredModelSelection, modelSelection);
  }),
);

it.effect("bot_spawn_thread validates assigned projects and stamps the managing bot", () =>
  Effect.gen(function* () {
    const launched: Array<ThreadLaunch.ThreadLaunchInput> = [];
    const dependencies = harness({ launched });
    const denied = yield* callTool<{ readonly code?: string }>(dependencies, "bot_spawn_thread", {
      botId,
      projectId: "project:other",
      title: "Wrong project",
      message: "Work",
    });
    assert.equal((denied as { code?: string }).code, "invalid_request");

    const result = yield* callTool<{ threadId: ThreadId; projectId: ProjectId }>(
      dependencies,
      "bot_spawn_thread",
      { botId, projectId, title: "Managed", message: "Implement the feature" },
    );
    assert.equal(result.projectId, projectId);
    assert.equal(launched.length, 1);
    assert.equal(launched[0]?.managedByBotId, botId);
    assert.deepStrictEqual(launched[0]?.modelSelection, modelSelection);
    assert.equal(launched[0]?.runtimeMode, "approval-required");
  }),
);

it.effect("bot_list_threads reports managed threads with pending inbox counts", () =>
  Effect.gen(function* () {
    const managedThreadId = ThreadId.make("thread:managed");
    const archived = {
      ...shell(ThreadId.make("thread:archived")),
      archivedAt: {},
    } as OrchestrationV2ThreadShell;
    const result = yield* callTool<{
      threads: ReadonlyArray<{
        threadId: ThreadId;
        pendingApprovalsCount: number;
        pendingQuestionsCount: number;
      }>;
    }>(
      harness({
        shells: [
          shell(managedThreadId),
          { ...shell(ThreadId.make("thread:other")), managedByBotId: undefined },
        ],
        archivedShells: [archived],
        inbox: [
          { threadId: managedThreadId, kind: "permission_approval" },
          { threadId: managedThreadId, kind: "user_question" },
        ],
      }),
      "bot_list_threads",
      { botId },
    );
    assert.equal(result.threads.length, 1);
    assert.equal(result.threads[0]?.threadId, managedThreadId);
    assert.equal(result.threads[0]?.pendingApprovalsCount, 1);
    assert.equal(result.threads[0]?.pendingQuestionsCount, 1);
  }),
);

it.effect("bot_memory_write forwards content and optimistic hashes inside memory service", () =>
  Effect.gen(function* () {
    const memoryWrites: Array<{
      readonly relativePath: string;
      readonly content: string;
      readonly expectedSha256?: string | null | undefined;
    }> = [];
    const result = yield* callTool<{ file: { sha256: string } }>(
      harness({ memoryWrites }),
      "bot_memory_write",
      {
        botId,
        relativePath: "MEMORY.md",
        content: "Remember this.",
        expectedSha256: "2".repeat(64),
      },
    );
    assert.equal(result.file.sha256, "1".repeat(64));
    assert.deepStrictEqual(memoryWrites, [
      {
        relativePath: "MEMORY.md",
        content: "Remember this.",
        expectedSha256: "2".repeat(64),
      },
    ]);
  }),
);

it.effect("bot_handoff sends to the target bot main thread and starts the handoff", () =>
  Effect.gen(function* () {
    const sent: Array<ThreadManagement.ThreadManagementSendInput> = [];
    const result = yield* callTool<{
      handoffId: string;
      targetBotId: string;
      targetThreadId: string;
      status: string;
    }>(harness({ sent }), "bot_handoff", {
      fromBotId: botId,
      toBotId: targetBotId,
      sourceThreadId,
      prompt: "Finish the migration",
    });
    assert.equal(result.targetBotId, targetBotId);
    assert.equal(result.targetThreadId, mainThreadId);
    assert.equal(result.status, "working");
    assert.equal(sent.length, 1);
    assert.equal(sent[0]?.threadId, mainThreadId);
    assert.include(sent[0]?.text, "Finish the migration");
  }),
);
