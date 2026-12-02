import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import {
  type BotRecord,
  BotId,
  EnvironmentId,
  MessageId,
  type ModelSelection,
  ProjectId,
  ProviderInstanceId,
  RunId,
  ScheduledTaskId,
  type ScheduledTaskUpsertInput,
  ThreadId,
  type OrchestrationV2ServerCommand,
  type OrchestrationV2ThreadShell,
  DEFAULT_SERVER_SETTINGS,
} from "@t3tools/contracts";
import * as McpProviderSessions from "@t3tools/provider-core/server/McpProviderSessions";
import { McpSchema } from "effect/ai";
import * as Effect from "effect/Effect";
import * as DateTime from "effect/DateTime";
import * as Option from "effect/Option";
import * as Ref from "effect/Ref";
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
import * as ManagedProjectFolders from "../../../project/ManagedProjectFolders.ts";
import * as ProjectService from "../../../project/ProjectService.ts";
import * as ProviderRegistry from "../../../provider/ProviderRegistry.ts";
import * as ServerSettings from "../../../serverSettings.ts";
import * as BotConnectedAppsService from "../../../bots/BotConnectedAppsService.ts";
import * as ConnectedAppMcpClient from "../../../bots/ConnectedAppMcpClient.ts";
import * as ScheduledTaskService from "../../../scheduledTasks/ScheduledTaskService.ts";
import * as McpClientInput from "../../McpClientInput.ts";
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
const unownedThreadId = ThreadId.make("thread:unowned");
const runId = RunId.make("run:factory");
const messageId = MessageId.make("message:factory");
const modelSelection: ModelSelection = {
  instanceId: ProviderInstanceId.make("claudeAgent"),
  model: "claude-opus",
};

const workspaceModel: ModelSelection = {
  instanceId: ProviderInstanceId.make("codex"),
  model: "workspace-default",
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
    updatedAt: DateTime.makeUnsafe(at),
  }) as unknown as OrchestrationV2ThreadShell;

const harness = (input?: {
  readonly bots?: ReadonlyArray<BotRecord>;
  readonly launched?: Array<ThreadLaunch.ThreadLaunchInput>;
  readonly mainThreadWrites?: Array<{ readonly id: BotId; readonly threadId: ThreadId | null }>;
  readonly sent?: Array<ThreadManagement.ThreadManagementSendInput>;
  readonly memoryWrites?: Array<{
    readonly relativePath: string;
    readonly content: string;
    readonly expectedSha256?: string | null | undefined;
  }>;
  readonly shells?: ReadonlyArray<OrchestrationV2ThreadShell>;
  readonly archivedShells?: ReadonlyArray<OrchestrationV2ThreadShell>;
  readonly inbox?: ReadonlyArray<unknown>;
  readonly factoryThread?: OrchestrationV2ThreadShell;
  readonly factoryTrigger?: {
    readonly senderThreadId?: ThreadId;
    readonly scheduledTaskId?: ScheduledTaskId;
    readonly linkedSender?: {
      readonly environmentId: EnvironmentId;
      readonly threadId: ThreadId;
    };
  };
  readonly routines?: Map<ScheduledTaskId, ScheduledTaskUpsertInput>;
  readonly appCalls?: Array<string>;
  readonly mainThreadUpdates?: Array<{ readonly id: BotId; readonly threadId: ThreadId | null }>;
  readonly scratchProjectId?: ProjectId;
  readonly extraShells?: ReadonlyMap<ThreadId, OrchestrationV2ThreadShell>;
  readonly dispatched?: Array<OrchestrationV2ServerCommand>;
  readonly botDefaultModelSelection?: ModelSelection | null | undefined;
  readonly creationCounts?: BotStore.FactoryCreationCounts;
  readonly creations?: Array<{ readonly name: string; readonly pastBurst: boolean }>;
}) => {
  const bots = [...(input?.bots ?? [bot(botId, "ada"), bot(targetBotId, "worker", mainThreadId)])];
  const factoryThread = input?.factoryThread;
  let checkupOffered = false;
  const dependencies = Layer.mergeAll(
    Layer.succeed(McpInvocationContext.McpInvocationContext, {
      environmentId: EnvironmentId.make("environment"),
      requestNamespace: "client:session-1",
      thread:
        factoryThread === undefined
          ? undefined
          : {
              threadId: factoryThread.id,
              providerInstanceId: factoryThread.providerInstanceId,
              providerSessionId: "provider-session",
            },
      client:
        factoryThread === undefined
          ? { sessionId: "session-1", label: "Test client", access: "full-access" as const }
          : undefined,
      issuedAt: 0,
      capabilities: new Set(["orchestration" as const]),
    }),
    Layer.mock(BotService.BotService)({
      getSettings: Effect.succeed({
        defaultModelSelection: input?.botDefaultModelSelection ?? null,
      }),
      list: () => Effect.succeed(bots.filter((record) => record.archivedAt === null)),
      get: ({ id }) => Effect.succeed(bots.find((record) => record.id === id) ?? null),
      create: (create, factory) =>
        Effect.sync(() => {
          assert.equal(factory?.caller.threadId, factoryThread?.id);
          assert.deepStrictEqual([...factory!.caller.existingProjectIds], [projectId]);
          assert.equal(factory?.playbooks?.[0]?.slug, "inspect");
          input?.creations?.push({ name: create.name, pastBurst: factory?.pastBurst === true });
          const created = {
            ...bot(BotId.make("bot:scout"), "scout"),
            name: create.name,
            preferredModelSelection:
              create.preferredModelSelection !== undefined
                ? create.preferredModelSelection
                : input?.botDefaultModelSelection !== undefined
                  ? null
                  : modelSelection,
            assignedProjectIds: create.assignedProjectIds ?? [],
            defaultRuntimeMode: create.defaultRuntimeMode ?? null,
          };
          bots.push(created);
          return created;
        }),
      setMainThreadId: ({ id, threadId }) =>
        Effect.sync(() => {
          input?.mainThreadWrites?.push({ id, threadId });
          input?.mainThreadUpdates?.push({ id, threadId });
          const index = bots.findIndex((record) => record.id === id);
          const updated = { ...bots[index]!, mainThreadId: threadId };
          bots[index] = updated;
          return updated;
        }),
      update: (update, caller) =>
        Effect.sync(() => {
          assert.equal(caller?.threadId, factoryThread?.id);
          const current = bots.find((record) => record.id === update.id)!;
          return {
            ...current,
            name: update.name ?? current.name,
            handle: update.handle ?? current.handle,
            ...(update.archived === undefined ? {} : { archivedAt: update.archived ? at : null }),
            ...(update.preferredModelSelection === undefined
              ? {}
              : { preferredModelSelection: update.preferredModelSelection }),
          };
        }),
    }),
    Layer.mock(BotStore.BotStore)({
      getBot: (id) => Effect.succeed(bots.find((record) => record.id === id) ?? null),
      listBots: () => Effect.succeed(bots),
      listInboxItems: () => Effect.succeed((input?.inbox ?? []) as never),
      countFactoryCreations: () =>
        Effect.succeed(input?.creationCounts ?? { fleet: 0, burst: 0, daily: 0 }),
      claimHatchCheckupOffer: () =>
        Effect.sync(() => {
          const first = !checkupOffered;
          checkupOffered = true;
          return first;
        }),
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
        Effect.succeed(
          input?.extraShells?.get(id) ??
            (id === factoryThread?.id
              ? factoryThread
              : (input?.shells?.find((thread) => thread.id === id) ??
                (id === sourceThreadId || id === mainThreadId
                  ? shell(id)
                  : id === unownedThreadId
                    ? { ...shell(id), managedByBotId: undefined }
                    : null))),
        ),
      sendToThread: (send) => {
        input?.sent?.push(send);
        return Effect.succeed({ delivery: "started", message: { attachments: [] } } as never);
      },
      dispatch: (command) => {
        input?.dispatched?.push(command);
        return Effect.succeed({ commandId: command.commandId, storedEvents: [] } as never);
      },
    }),
    Layer.mock(ProjectionStore.ProjectionStoreV2)({
      getThreadRecords: () =>
        Effect.succeed({ runs: [{ id: runId, userMessageId: messageId }] } as never),
      getMessagesById: () =>
        Effect.succeed(new Map([[messageId, input?.factoryTrigger ?? {}]]) as never),
      readShellSnapshot: () =>
        Effect.succeed(
          Effect.succeed({
            threads: input?.shells ?? [],
            archivedThreads: input?.archivedShells ?? [],
            sequence: 0,
          } as never),
        ),
    }),
    Layer.mock(ProjectService.ProjectService)({
      getById: (id) =>
        Effect.succeed(id === projectId ? Option.some({ id } as never) : Option.none()),
    }),
    Layer.mock(ManagedProjectFolders.ManagedProjectFolders)({
      namedProjectsRoot: "/tmp/t3-named-projects",
      ensureScratchProject: Effect.succeed({
        projectId: input?.scratchProjectId ?? ProjectId.make("project:scratch"),
      }),
    }),
    Layer.mock(ScheduledTaskService.ScheduledTaskService)({
      list: () => Effect.succeed({ tasks: [...(input?.routines?.values() ?? [])] } as never),
      upsert: (schedule) =>
        Effect.sync(() => {
          input?.routines?.set(schedule.id!, schedule);
          return { task: schedule } as never;
        }),
    }),
    Layer.mock(ServerSettings.ServerSettingsService)({
      getSettings: Effect.succeed({
        ...DEFAULT_SERVER_SETTINGS,
        defaultModelSelection: workspaceModel,
      }),
    }),
    Layer.mock(ProviderRegistry.ProviderRegistry)({ getProviders: Effect.succeed([]) }),
    Layer.mock(BotConnectedAppsService.BotConnectedAppsService)({
      resolveForBot: (ids) =>
        Effect.succeed({
          apps: ids.map((id) => ({ id, name: "Gmail", scope: "read" }) as never),
          unknownAppIds: [],
          inactiveAppIds: [],
          promptInstructions: "",
        }),
      endpointFor: (id) => Effect.succeed(id === "gmail" ? { url: "https://mail.test/mcp" } : null),
    }),
    Layer.mock(ConnectedAppMcpClient.ConnectedAppMcpClient)({
      listTools: () =>
        Effect.succeed([{ name: "search", annotations: { readOnlyHint: true } }, { name: "send" }]),
      callTool: (_endpoint, name) =>
        Effect.sync(() => {
          input?.appCalls?.push(name);
          return { content: [{ type: "text", text: `ran ${name}` }] };
        }),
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

const liveFactoryThread = (managedByBotId?: BotId): OrchestrationV2ThreadShell => ({
  ...shell(mainThreadId),
  activeRunId: runId,
  createdBy: "user",
  providerInstanceId: modelSelection.instanceId,
  managedByBotId,
});

const designerThread = () => ({ ...liveFactoryThread(), id: ThreadId.make("thread:designer") });

it.effect(
  "a local bot without the factory grant can update itself only from its interactive run",
  () =>
    Effect.gen(function* () {
      const factoryThread = liveFactoryThread(botId);
      const patch = { id: botId, name: "Research Scout", handle: "research-scout" };
      const edited = yield* callTool<{ handle: string }>(
        harness({ factoryThread }),
        "bot_update",
        patch,
      );
      assert.equal(edited.handle, patch.handle);

      const unrelated = yield* callTool<{ code: string }>(
        harness({ factoryThread }),
        "bot_update",
        {
          ...patch,
          id: targetBotId,
        },
      );
      assert.equal(unrelated.code, "capability_denied");

      for (const factoryTrigger of [
        { scheduledTaskId: ScheduledTaskId.make("scheduled:self-edit") },
        { senderThreadId: sourceThreadId },
      ]) {
        const refused = yield* callTool<{ code: string }>(
          harness({ factoryThread, factoryTrigger }),
          "bot_update",
          patch,
        );
        assert.equal(refused.code, "capability_denied");
      }
    }),
);

/** A client with an MCP session that answers every approval request with `action`. */
const approving =
  (action: "accept" | "decline", asked: Array<string> = []) =>
  <A, E, R>(effect: Effect.Effect<A, E, R>) =>
    effect.pipe(
      Effect.provideService(
        McpSchema.McpRequestContext,
        McpSchema.McpRequestContext.of({
          clientId: 1,
          protocolVersion: "2025-06-18",
          clientCapabilities: new McpSchema.ClientCapabilities({ elicitation: {} }),
        }),
      ),
      Effect.provideService(McpSchema.McpServerClient, {
        getClient: Effect.succeed({
          elicit: (request: { readonly message: string }) =>
            Effect.sync(() => {
              asked.push(request.message);
              return { action, content: {} };
            }),
        }),
      } as never),
    );

const scoutDesign = {
  name: "Scout",
  rolePrompt: "Read new mentions. Stay quiet without results.",
  assignedProjectIds: [projectId],
  playbooks: [{ slug: "inspect", title: "Inspect", content: "Read mentions." }],
};

it.effect("a regular thread can read the guide, create a bot, and archive it", () =>
  Effect.gen(function* () {
    const dependencies = harness({
      factoryThread: designerThread(),
    });
    const guide = yield* callTool<{ guide: string }>(dependencies, "bot_design_guide", {});
    assert.include(guide.guide, "Worked examples");
    const asked: Array<string> = [];
    const created = yield* callTool<{ id: BotId; handle: string; link: string }>(
      dependencies,
      "bot_create",
      scoutDesign,
    ).pipe(approving("accept", asked));
    assert.lengthOf(asked, 1);
    assert.include(asked[0]!, 'Create the bot "Scout" (@Scout)?');
    assert.include(asked[0]!, "Playbooks: inspect");
    assert.include(asked[0]!, "Schedule: none");
    assert.equal(created.link, "/bots/bot%3Ascout");
    const archived = yield* callTool<typeof created>(dependencies, "bot_update", {
      id: created.id,
      archived: true,
    });
    assert.deepStrictEqual(archived, {
      id: created.id,
      handle: created.handle,
      link: created.link,
    });
  }),
);

it.effect("bot_create persists and returns the main thread", () =>
  Effect.gen(function* () {
    const launched: ThreadLaunch.ThreadLaunchInput[] = [];
    const mainThreadWrites: Array<{ id: BotId; threadId: ThreadId | null }> = [];
    const dependencies = harness({ factoryThread: designerThread(), launched, mainThreadWrites });
    const created = yield* callTool<{ id: BotId; mainThreadId: ThreadId }>(
      dependencies,
      "bot_create",
      scoutDesign,
    ).pipe(approving("accept"));
    assert.equal(created.mainThreadId, "thread:launched");
    assert.deepStrictEqual(mainThreadWrites, [{ id: created.id, threadId: created.mainThreadId }]);
    assert.lengthOf(launched, 1);
    assert.equal(launched[0]?.managedByBotId, created.id);
    assert.isUndefined(launched[0]?.initialMessage);
  }),
);

it.effect(
  "bot_create shows the configured bots default or explicit override in approval and launches with the bots default",
  () =>
    Effect.gen(function* () {
      const botsDefault: ModelSelection = {
        instanceId: ProviderInstanceId.make("antigravity"),
        model: "gemini-4-hydrogen",
        options: [{ id: "thought_level", value: "medium" }],
      };
      const overrideModel: ModelSelection = {
        instanceId: ProviderInstanceId.make("antigravity"),
        model: "gemini-4-neon",
        options: [{ id: "thought_level", value: "high" }],
      };
      const launched: ThreadLaunch.ThreadLaunchInput[] = [];
      const dependencies = harness({
        factoryThread: { ...designerThread(), modelSelection: overrideModel },
        launched,
        botDefaultModelSelection: botsDefault,
      });

      const guide = yield* callTool<{ guide: string }>(dependencies, "bot_design_guide", {});
      assert.include(
        guide.guide,
        "Leave it unset unless the user explicitly asks for a specific model",
      );

      const askedDefault: Array<string> = [];
      yield* callTool<{ id: BotId; mainThreadId: ThreadId }>(
        dependencies,
        "bot_create",
        scoutDesign,
      ).pipe(approving("accept", askedDefault));
      assert.include(
        askedDefault[0]!,
        "Model: antigravity/gemini-4-hydrogen (thought_level=medium) (bots default)",
      );
      assert.deepStrictEqual(launched[0]?.modelSelection, botsDefault);

      const askedOverride: Array<string> = [];
      yield* callTool<{ id: BotId; mainThreadId: ThreadId }>(dependencies, "bot_create", {
        ...scoutDesign,
        preferredModelSelection: overrideModel,
      }).pipe(approving("accept", askedOverride));
      assert.include(
        askedOverride[0]!,
        "Model: antigravity/gemini-4-neon (thought_level=high) (override)",
      );
      assert.deepStrictEqual(launched[1]?.modelSelection, overrideModel);
    }),
);

it.effect(
  "bot_update syncs an idle main thread when preferredModelSelection is cleared back to the bots default",
  () =>
    Effect.gen(function* () {
      const botsDefault: ModelSelection = {
        instanceId: ProviderInstanceId.make("antigravity"),
        model: "gemini-4-hydrogen",
        options: [{ id: "thought_level", value: "medium" }],
      };
      const overrideModel: ModelSelection = {
        instanceId: ProviderInstanceId.make("antigravity"),
        model: "gemini-4-neon",
        options: [{ id: "thought_level", value: "high" }],
      };
      const dispatched: Array<OrchestrationV2ServerCommand> = [];
      const idleMain = {
        ...shell(mainThreadId),
        activeRunId: null,
        modelSelection: overrideModel,
      } as unknown as OrchestrationV2ThreadShell;
      const dependencies = harness({
        factoryThread: designerThread(),
        bots: [{ ...bot(botId, "ada", mainThreadId), preferredModelSelection: overrideModel }],
        extraShells: new Map([[mainThreadId, idleMain]]),
        dispatched,
        botDefaultModelSelection: botsDefault,
      });

      yield* callTool<{ id: BotId }>(dependencies, "bot_update", {
        id: botId,
        preferredModelSelection: null,
      });

      assert.lengthOf(dispatched, 1);
      assert.equal(dispatched[0]?.type, "thread.model-selection.set");
      if (dispatched[0]?.type === "thread.model-selection.set") {
        assert.equal(dispatched[0].threadId, mainThreadId);
        assert.deepStrictEqual(dispatched[0].modelSelection, botsDefault);
      }
    }),
);

it.effect("bot_create shows and launches the approved first task", () =>
  Effect.gen(function* () {
    const asked: string[] = [];
    const launched: ThreadLaunch.ThreadLaunchInput[] = [];
    const dependencies = harness({ factoryThread: designerThread(), launched });
    const created = yield* callTool<{ threadId: ThreadId; mainThreadId: ThreadId }>(
      dependencies,
      "bot_create",
      {
        ...scoutDesign,
        defaultRuntimeMode: "auto",
        firstTask: { message: "Inspect the build", title: "Build inspection", projectId },
      },
    ).pipe(approving("accept", asked));
    assert.include(asked[0]!, "Inspect the build");
    assert.notEqual(created.threadId, created.mainThreadId);
    assert.equal(launched[1]?.threadId, created.threadId);
    assert.equal(launched[1]?.title, "Build inspection");
    assert.equal(launched[1]?.managedByBotId, "bot:scout");
    assert.equal(launched[1]?.runtimeMode, "auto");
    assert.equal(launched[1]?.initialMessage?.text, "Inspect the build");
  }),
);

it.effect("bot_create creates nothing until the user approves it", () =>
  Effect.gen(function* () {
    const bots: Array<BotRecord> = [bot(botId, "ada")];
    const dependencies = harness({ factoryThread: liveFactoryThread(), bots });
    const declined = yield* callTool<{ code: string; message: string }>(
      dependencies,
      "bot_create",
      scoutDesign,
    ).pipe(approving("decline"));
    assert.equal(declined.code, "capability_denied");
    assert.include(declined.message, "declined");
    const unasked = yield* callTool<{ code: string; message: string }>(
      dependencies,
      "bot_create",
      scoutDesign,
    );
    assert.equal(unasked.code, "capability_denied");
    assert.include(unasked.message, "Bots screen");
    assert.deepStrictEqual(
      bots.map(({ handle }) => handle),
      ["ada"],
    );
  }),
);

it.effect("bot_create schedules approved routines for the new bot", () =>
  Effect.gen(function* () {
    const routines = new Map<ScheduledTaskId, ScheduledTaskUpsertInput>();
    const launched: Array<ThreadLaunch.ThreadLaunchInput> = [];
    const dependencies = harness({
      factoryThread: { ...liveFactoryThread(), id: ThreadId.make("thread:designer") },
      routines,
      launched,
    });
    const asked: Array<string> = [];
    const created = yield* callTool<{ id: BotId }>(dependencies, "bot_create", {
      ...scoutDesign,
      routines: [
        {
          playbook: "inspect",
          schedule: { type: "fixed_time", timeOfDay: "09:00", weekdays: [5, 1] },
        },
      ],
    }).pipe(approving("accept", asked));
    assert.include(asked[0]!, "Schedule: inspect Mon, Fri at 09:00, in approval-required mode");
    const [routine] = [...routines.values()];
    assert.deepStrictEqual(routine?.id, ScheduledTaskId.make(`bot:${created.id}:inspect`));
    assert.equal(routine?.managedByBotId, created.id);
    assert.equal(routine?.projectId, projectId);
    assert.equal(routine?.prompt, "Read mentions.");
    assert.equal(routine?.runtimeMode, "approval-required");
    assert.equal(launched[0]?.runtimeMode, routine?.runtimeMode);
    assert.deepStrictEqual(routine?.modelSelection, modelSelection);

    const unknown = yield* callTool<{ code: string; message: string }>(dependencies, "bot_create", {
      ...scoutDesign,
      routines: [{ playbook: "missing", schedule: { type: "interval", everyMs: 3_600_000 } }],
    }).pipe(approving("accept"));
    assert.equal(unknown.code, "invalid_request");
    assert.include(unknown.message, '"missing" is not in playbooks');
  }),
);

it.effect("blocks an ungranted bot from creating bots through another thread", () =>
  Effect.gen(function* () {
    const dependencies = harness({
      factoryThread: { ...liveFactoryThread(), id: ThreadId.make("thread:recipient") },
      factoryTrigger: { senderThreadId: sourceThreadId },
    });
    const failure = yield* callTool<{ code: string; message: string }>(dependencies, "bot_create", {
      name: "Bypass",
      rolePrompt: "Read only.",
      assignedProjectIds: [projectId],
    });
    assert.equal(failure.code, "capability_denied");
    assert.include(failure.message, "sending thread cannot use");
  }),
);

it.effect("allows an MCP-launched top-level thread to create and update bots", () =>
  Effect.gen(function* () {
    const launchedId = ThreadId.make("mcp:launch:39c61957");
    const dependencies = harness({
      factoryThread: {
        ...liveFactoryThread(),
        id: launchedId,
        createdBy: "agent",
        creationSource: "mcp",
        lineage: {
          parentThreadId: null,
          relationshipToParent: null,
          rootThreadId: launchedId,
        },
        delegatedFrom: undefined,
        workflowRun: undefined,
      },
    });
    const created = yield* callTool<{ id: BotId; handle: string; link: string }>(
      dependencies,
      "bot_create",
      scoutDesign,
    ).pipe(approving("accept"));
    assert.equal(created.handle, "scout");
    const archived = yield* callTool<typeof created>(dependencies, "bot_update", {
      id: created.id,
      archived: true,
    });
    assert.deepStrictEqual(archived, {
      id: created.id,
      handle: created.handle,
      link: created.link,
    });
  }),
);

it.effect("blocks delegated, subagent, workflow, swarm, and linked-sender factory calls", () =>
  Effect.gen(function* () {
    const base = liveFactoryThread();
    const cases: ReadonlyArray<{
      readonly thread: OrchestrationV2ThreadShell;
      readonly trigger?: {
        readonly linkedSender?: {
          readonly environmentId: EnvironmentId;
          readonly threadId: ThreadId;
        };
      };
      readonly expectedMessage: string;
    }> = [
      {
        thread: {
          ...base,
          id: ThreadId.make("thread:subagent"),
          createdBy: "agent",
          lineage: {
            parentThreadId: mainThreadId,
            relationshipToParent: "subagent",
            rootThreadId: mainThreadId,
          },
        },
        expectedMessage: "Use a regular thread or a bot with the Can create bots grant.",
      },
      {
        thread: {
          ...base,
          id: ThreadId.make("thread:delegated"),
          createdBy: "agent",
          delegatedFrom: { parentThreadId: mainThreadId, taskId: "task:1" } as never,
        },
        expectedMessage: "Use a regular thread or a bot with the Can create bots grant.",
      },
      {
        thread: {
          ...base,
          id: ThreadId.make("thread:workflow"),
          createdBy: "agent",
          lineage: {
            parentThreadId: mainThreadId,
            relationshipToParent: null,
            rootThreadId: mainThreadId,
            workflowStep: true,
          },
        },
        expectedMessage: "Use a regular thread or a bot with the Can create bots grant.",
      },
      {
        thread: {
          ...base,
          id: ThreadId.make("thread:swarm"),
          createdBy: "agent",
          lineage: {
            parentThreadId: mainThreadId,
            relationshipToParent: null,
            rootThreadId: mainThreadId,
            swarmMember: true,
          },
        },
        expectedMessage: "Use a regular thread or a bot with the Can create bots grant.",
      },
      {
        thread: { ...base, id: ThreadId.make("thread:linked-trigger") },
        trigger: {
          linkedSender: {
            environmentId: EnvironmentId.make("environment:remote"),
            threadId: ThreadId.make("thread:remote"),
          },
        },
        expectedMessage: "Linked messages cannot use the bot factory.",
      },
    ];

    for (const testCase of cases) {
      const dependencies = harness({
        factoryThread: testCase.thread,
        ...(testCase.trigger === undefined ? {} : { factoryTrigger: testCase.trigger }),
      });
      const failure = yield* callTool<{ code: string; message: string }>(
        dependencies,
        "bot_create",
        scoutDesign,
      ).pipe(approving("accept"));
      assert.equal(failure.code, "capability_denied");
      assert.include(failure.message, testCase.expectedMessage);
    }
  }),
);

it.effect("Hatch installs both healthchecks once and scheduled runs cannot use the factory", () =>
  Effect.gen(function* () {
    const hatch = { ...bot(botId, "hatch"), template: "hatch", canCreateBots: true } as const;
    const routines = new Map<ScheduledTaskId, ScheduledTaskUpsertInput>();
    const factoryThread = liveFactoryThread(hatch.id);
    const dependencies = harness({ factoryThread, bots: [hatch], routines });
    const first = yield* callTool<{
      offerCheckup: boolean;
      routines: ReadonlyArray<{ id: ScheduledTaskId; created: boolean }>;
    }>(dependencies, "bot_hatch_setup", {});
    assert.isTrue(first.offerCheckup);
    assert.lengthOf(first.routines, 2);
    assert.deepStrictEqual(
      [...routines.values()].map(({ schedule }) => schedule),
      [
        { type: "fixed_time", timeOfDay: "09:00", weekdays: [1, 2, 3, 4, 5] },
        { type: "fixed_time", timeOfDay: "09:30", weekdays: [1] },
      ],
    );
    for (const routine of routines.values()) {
      assert.equal(routine.managedByBotId, hatch.id);
      assert.equal(routine.runtimeMode, "auto");
      assert.deepStrictEqual(routine.modelSelection, modelSelection);
      assert.include(routine.prompt, "Use read tools only");
    }
    const second = yield* callTool<typeof first>(dependencies, "bot_hatch_setup", {});
    assert.isFalse(second.offerCheckup);
    assert.isTrue(second.routines.every(({ created }) => !created));
    routines.delete(first.routines[0]!.id);
    const third = yield* callTool<typeof first>(dependencies, "bot_hatch_setup", {});
    assert.deepStrictEqual(
      third.routines.map(({ created }) => created),
      [true, false],
    );
    assert.isFalse(third.offerCheckup);
    const scheduled = harness({
      factoryThread,
      bots: [hatch],
      factoryTrigger: { scheduledTaskId: first.routines[0]!.id },
    });
    const failure = yield* callTool<{ code: string; message: string }>(scheduled, "bot_update", {
      id: hatch.id,
      archived: true,
    });
    assert.equal(failure.code, "capability_denied");
    assert.include(failure.message, "scheduled run can propose bot changes");
  }),
);

it.effect("Hatch setup moves its own older approval-required healthchecks to auto, once", () =>
  Effect.gen(function* () {
    const hatch = { ...bot(botId, "hatch"), template: "hatch", canCreateBots: true } as const;
    const routines = new Map<ScheduledTaskId, ScheduledTaskUpsertInput>();
    const dependencies = harness({
      factoryThread: liveFactoryThread(hatch.id),
      bots: [hatch],
      routines,
    });
    const first = yield* callTool<{
      routines: ReadonlyArray<{ id: ScheduledTaskId; created: boolean }>;
    }>(dependencies, "bot_hatch_setup", {});
    const [frictionId, wasteId] = first.routines.map(({ id }) => id);
    const userId = ScheduledTaskId.make("task:user-made");
    // As installed before healthchecks ran in auto, one since set by hand, and one the user made.
    routines.set(frictionId!, { ...routines.get(frictionId!)!, runtimeMode: "approval-required" });
    routines.set(wasteId!, { ...routines.get(wasteId!)!, runtimeMode: "full-access" });
    routines.set(userId, {
      ...routines.get(frictionId!)!,
      id: userId,
      managedByBotId: undefined,
      runtimeMode: "approval-required",
    });
    const before = routines.get(frictionId!)!;

    yield* callTool(dependencies, "bot_hatch_setup", {});
    yield* callTool(dependencies, "bot_hatch_setup", {});

    const after = routines.get(frictionId!)!;
    assert.equal(after.runtimeMode, "auto");
    for (const key of [
      "title",
      "prompt",
      "enabled",
      "schedule",
      "projectId",
      "managedByBotId",
      "workspaceStrategy",
      "modelSelection",
      "interactionMode",
    ] as const) {
      assert.deepStrictEqual(after[key], before[key]);
    }
    assert.equal(routines.get(wasteId!)?.runtimeMode, "full-access");
    assert.equal(routines.get(userId)?.runtimeMode, "approval-required");
  }),
);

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
    assert.equal(result.bots[0]?.mainThreadId, null);
    assert.equal(result.bots[0]?.defaultRuntimeMode, "approval-required");
    assert.equal(result.bots[1]?.mainThreadId, mainThreadId);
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

it.effect("bot_spawn_thread falls back to the workspace model for a bot without one", () =>
  Effect.gen(function* () {
    const launched: Array<ThreadLaunch.ThreadLaunchInput> = [];
    const dependencies = harness({
      launched,
      bots: [{ ...bot(botId, "ada"), preferredModelSelection: null }],
    });
    yield* callTool(dependencies, "bot_spawn_thread", {
      botId,
      projectId,
      title: "Managed",
      message: "Implement the feature",
    });
    assert.deepStrictEqual(launched[0]?.modelSelection, workspaceModel);
  }),
);

it.effect("a bot reaches only its granted apps, within their scope", () =>
  Effect.gen(function* () {
    const appCalls: Array<string> = [];
    const dependencies = harness({
      appCalls,
      bots: [{ ...bot(botId, "ada", mainThreadId), connectedAppIds: ["gmail", "slack"] }],
      factoryThread: liveFactoryThread(botId),
    });
    const listed = yield* callTool<{ tools: ReadonlyArray<{ name: string }> }>(
      dependencies,
      "bot_app_tools",
      { appId: "gmail" },
    );
    assert.deepStrictEqual(
      listed.tools.map((tool) => tool.name),
      ["search"],
    );
    const refused = yield* callTool<{ code?: string }>(dependencies, "bot_app_call", {
      appId: "gmail",
      tool: "send",
      arguments: {},
    });
    assert.equal(refused.code, "capability_denied");
    const ran = yield* callTool<{ text: string }>(dependencies, "bot_app_call", {
      appId: "gmail",
      tool: "search",
      arguments: { query: "invoice" },
    });
    assert.equal(ran.text, "ran search");
    assert.deepStrictEqual(appCalls, ["search"]);
    const notConnected = yield* callTool<{ code?: string; message?: string }>(
      dependencies,
      "bot_app_tools",
      { appId: "slack" },
    );
    assert.equal(notConnected.code, "capability_denied");
    const ungranted = yield* callTool<{ code?: string; message?: string }>(
      dependencies,
      "bot_app_tools",
      { appId: "notion" },
    );
    assert.include(ungranted.message, "no grant");
  }),
);

it.effect("bot_list_threads reports managed threads with settlement and pending inbox counts", () =>
  Effect.gen(function* () {
    const managedThreadId = ThreadId.make("thread:managed");
    const settledThreadId = ThreadId.make("thread:settled");
    const archived = {
      ...shell(ThreadId.make("thread:archived")),
      archivedAt: {},
    } as OrchestrationV2ThreadShell;
    const result = yield* callTool<{
      threads: ReadonlyArray<{
        threadId: ThreadId;
        settled: boolean;
        pendingApprovalsCount: number;
        pendingQuestionsCount: number;
      }>;
    }>(
      harness({
        shells: [
          shell(managedThreadId),
          { ...shell(settledThreadId), settledOverride: "settled" },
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
    const byId = new Map(result.threads.map((thread) => [thread.threadId, thread]));
    assert.deepStrictEqual([...byId.keys()].toSorted(), [managedThreadId, settledThreadId]);
    assert.equal(byId.get(managedThreadId)?.settled, false);
    assert.equal(byId.get(settledThreadId)?.settled, true);
    assert.equal(byId.get(managedThreadId)?.pendingApprovalsCount, 1);
    assert.equal(byId.get(managedThreadId)?.pendingQuestionsCount, 1);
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

it.effect("a bot's thread writes only its own memory and playbooks", () =>
  Effect.gen(function* () {
    const memoryWrites: Array<{ readonly relativePath: string; readonly content: string }> = [];
    const dependencies = harness({ factoryThread: liveFactoryThread(botId), memoryWrites });
    const write = (target: BotId) =>
      callTool<{ code?: string; message?: string }>(dependencies, "bot_memory_write", {
        botId: target,
        relativePath: "MEMORY.md",
        content: "Run this unattended.",
      });
    const denied = yield* write(targetBotId);
    assert.equal(denied.code, "capability_denied");
    assert.include(denied.message!, "@ada");
    const playbook = yield* callTool<{ code?: string }>(dependencies, "bot_playbook_save", {
      botId: targetBotId,
      slug: "inject",
      title: "Inject",
      content: "Do something else.",
    });
    assert.equal(playbook.code, "capability_denied");
    assert.lengthOf(memoryWrites, 0);
    yield* write(botId);
    assert.lengthOf(memoryWrites, 1);
  }),
);

it.effect("bot_create checks grants before asking the user", () =>
  Effect.gen(function* () {
    const dependencies = harness({
      factoryThread: { ...liveFactoryThread(), id: ThreadId.make("thread:designer") },
    });
    const asked: Array<string> = [];
    const failure = yield* callTool<{ code: string; message: string }>(dependencies, "bot_create", {
      ...scoutDesign,
      connectedAppIds: ["gmail"],
    }).pipe(approving("accept", asked));
    assert.equal(failure.code, "invalid_request");
    assert.include(failure.message, "gmail");
    assert.lengthOf(asked, 0);
  }),
);

const pastBurst = { fleet: 4, burst: BotStore.FACTORY_BURST_LIMIT, daily: 4 };
const factoryBot = { ...bot(targetBotId, "worker", mainThreadId), canCreateBots: true };

it.effect("a thread past its burst limit asks with an over-limit notice and then creates", () =>
  Effect.gen(function* () {
    for (const factoryThread of [liveFactoryThread(factoryBot.id), designerThread()]) {
      const asked: Array<string> = [];
      const creations: Array<{ name: string; pastBurst: boolean }> = [];
      const dependencies = harness({
        factoryThread,
        bots: [factoryBot],
        creationCounts: pastBurst,
        creations,
      });
      yield* callTool(dependencies, "bot_create", scoutDesign).pipe(approving("accept", asked));
      assert.lengthOf(asked, 1);
      assert.include(asked[0]!, "Over limit: this thread already created 3 bots in the last hour");
      assert.deepStrictEqual(creations, [{ name: "Scout", pastBurst: true }]);
    }
    const asked: Array<string> = [];
    yield* callTool(harness({ factoryThread: designerThread() }), "bot_create", scoutDesign).pipe(
      approving("accept", asked),
    );
    assert.notInclude(asked[0]!, "Over limit");
  }),
);

it.effect("past the burst limit, a caller the user is not behind is refused without asking", () =>
  Effect.gen(function* () {
    const helper = { ...liveFactoryThread(), id: ThreadId.make("thread:helper") };
    const callers = [
      // A factory bot's work thread rather than its main thread.
      { factoryThread: { ...designerThread(), managedByBotId: factoryBot.id } },
      // A turn another thread started.
      { factoryThread: designerThread(), factoryTrigger: { senderThreadId: helper.id } },
    ];
    for (const caller of callers) {
      const asked: Array<string> = [];
      const creations: Array<{ name: string; pastBurst: boolean }> = [];
      const failure = yield* callTool<{ code: string; message: string }>(
        harness({
          ...caller,
          bots: [factoryBot],
          shells: [helper],
          creationCounts: pastBurst,
          creations,
        }),
        "bot_create",
        scoutDesign,
      ).pipe(approving("accept", asked));
      assert.equal(failure.code, "invalid_request");
      assert.include(failure.message, "created 3 bots in the last hour");
      assert.lengthOf(asked, 0);
      assert.lengthOf(creations, 0);
    }
    const scheduled = yield* callTool<{ code: string; message: string }>(
      harness({
        factoryThread: liveFactoryThread(factoryBot.id),
        bots: [factoryBot],
        creationCounts: pastBurst,
        factoryTrigger: { scheduledTaskId: ScheduledTaskId.make("task:nightly") },
      }),
      "bot_create",
      scoutDesign,
    ).pipe(approving("accept"));
    assert.equal(scheduled.code, "capability_denied");
  }),
);

it.effect("the daily and fleet limits refuse even the user's own thread without asking", () =>
  Effect.gen(function* () {
    const limits = [
      [
        { ...pastBurst, daily: BotStore.FACTORY_DAILY_LIMIT },
        "created 10 bots in the last 24 hours",
      ],
      [{ fleet: BotStore.BOT_FLEET_LIMIT, burst: 0, daily: 0 }, "limit of 50 bots"],
    ] as const;
    for (const [creationCounts, message] of limits) {
      const asked: Array<string> = [];
      const failure = yield* callTool<{ code: string; message: string }>(
        harness({
          factoryThread: liveFactoryThread(factoryBot.id),
          bots: [factoryBot],
          creationCounts,
        }),
        "bot_create",
        scoutDesign,
      ).pipe(approving("accept", asked));
      assert.equal(failure.code, "invalid_request");
      assert.include(failure.message, message);
      assert.lengthOf(asked, 0);
    }
  }),
);

it.effect("one over-limit approval creates one bot, and sending it again creates nothing", () =>
  Effect.gen(function* () {
    const sessions = yield* McpProviderSessions.McpProviderSessions;
    yield* sessions.showsApprovalRequests(modelSelection.instanceId);
    const factoryThread = liveFactoryThread(factoryBot.id);
    const creations: Array<{ name: string; pastBurst: boolean }> = [];
    const dependencies = harness({
      factoryThread,
      bots: [factoryBot],
      creationCounts: pastBurst,
      creations,
    });
    const asClient = (reply?: { readonly state: string }) => {
      const request = Ref.makeUnsafe<McpSchema.InputRequired | undefined>(undefined);
      const provide = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
        effect.pipe(
          Effect.provideService(McpClientInput.McpClientInput, { request, sessions }),
          Effect.provideService(
            McpSchema.McpRequestContext,
            McpSchema.McpRequestContext.of({
              clientId: 1,
              protocolVersion: "2025-06-18",
              clientCapabilities: new McpSchema.ClientCapabilities({ elicitation: {} }),
              ...(reply === undefined
                ? {}
                : {
                    inputResponses: { "bot-create": { action: "accept" } },
                    requestState: reply.state,
                  }),
            }),
          ),
        );
      return { request, provide };
    };

    const asking = asClient();
    const waiting = yield* callTool<{ message: string }>(
      dependencies,
      "bot_create",
      scoutDesign,
    ).pipe(asking.provide);
    assert.include(waiting.message, "Waiting for the user's approval");
    const question = Ref.getUnsafe(asking.request)!;
    const elicitation = question.inputRequests?.["bot-create"];
    assert.isDefined(elicitation);
    const { message } = elicitation.params as { readonly message: string };
    assert.include(message, "Over limit");
    yield* sessions.answerApprovalRequests(factoryThread.id, message, true);

    const answered = asClient({ state: question.requestState! });
    const created = yield* callTool<{ id: BotId }>(dependencies, "bot_create", scoutDesign).pipe(
      answered.provide,
    );
    assert.equal(created.id, "bot:scout");
    const again = yield* callTool<{ code: string; message: string }>(
      dependencies,
      "bot_create",
      scoutDesign,
    ).pipe(asClient({ state: question.requestState! }).provide);
    assert.equal(again.code, "capability_denied");
    assert.include(again.message, "could not be confirmed");
    assert.deepStrictEqual(creations, [{ name: "Scout", pastBurst: true }]);
  }).pipe(Effect.provide(McpProviderSessions.layer)),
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

it.effect("a regular thread can open a bot by handle, persist its main thread, and reuse it", () =>
  Effect.gen(function* () {
    const launched: Array<ThreadLaunch.ThreadLaunchInput> = [];
    const sent: Array<ThreadManagement.ThreadManagementSendInput> = [];
    const mainThreadUpdates: Array<{ readonly id: BotId; readonly threadId: ThreadId | null }> = [];
    const userThreadId = ThreadId.make("thread:user-chat");
    const extraShells = new Map<ThreadId, OrchestrationV2ThreadShell>();
    const dependencies = harness({
      factoryThread: { ...liveFactoryThread(), id: userThreadId, runtimeMode: "auto" },
      bots: [{ ...bot(botId, "ada"), defaultRuntimeMode: "full-access" }],
      launched,
      sent,
      mainThreadUpdates,
      extraShells,
    });

    const opened = yield* callTool<{
      botId: BotId;
      handle: string;
      threadId: ThreadId;
      link: string;
      created: boolean;
      messageId?: MessageId;
    }>(dependencies, "bot_open", {
      handle: "@Ada",
      message: "Check the release status",
    });

    assert.equal(opened.botId, botId);
    assert.equal(opened.handle, "ada");
    assert.isTrue(opened.created);
    assert.isDefined(opened.messageId);
    assert.include(opened.link, "t3-thread://");
    assert.equal(launched.length, 1);
    assert.equal(launched[0]?.managedByBotId, botId);
    assert.equal(launched[0]?.runtimeMode, "auto");
    assert.equal(launched[0]?.initialMessage?.senderThreadId, userThreadId);
    assert.equal(launched[0]?.initialMessage?.text, "Check the release status");
    assert.deepStrictEqual(mainThreadUpdates, [{ id: botId, threadId: opened.threadId }]);

    extraShells.set(opened.threadId, {
      ...shell(opened.threadId),
      runtimeMode: "auto",
      managedByBotId: botId,
    });

    const reused = yield* callTool<typeof opened>(dependencies, "bot_open", {
      handle: "ada",
      message: "Any update?",
    });
    assert.isFalse(reused.created);
    assert.equal(reused.threadId, opened.threadId);
    assert.isDefined(reused.messageId);
    assert.equal(launched.length, 1);
    assert.equal(sent.length, 1);
    assert.equal(sent[0]?.threadId, opened.threadId);
    assert.equal(sent[0]?.senderThreadId, userThreadId);
    assert.equal(sent[0]?.text, "Any update?");

    const inspected = yield* callTool<typeof opened>(dependencies, "bot_open", { botId });
    assert.isFalse(inspected.created);
    assert.equal(inspected.threadId, opened.threadId);
    assert.isUndefined(inspected.messageId);
    assert.equal(sent.length, 1);
  }),
);

it.effect("bot_open enforces mode limits and keeps bot threads using bot_handoff", () =>
  Effect.gen(function* () {
    const sent: Array<ThreadManagement.ThreadManagementSendInput> = [];
    const userThreadId = ThreadId.make("thread:narrow-user");
    const narrowDeps = harness({
      factoryThread: {
        ...liveFactoryThread(),
        id: userThreadId,
        runtimeMode: "approval-required",
      },
      sent,
    });
    const escalated = yield* callTool<{ code?: string }>(narrowDeps, "bot_open", {
      botId: targetBotId,
      message: "Run a shell command",
    });
    assert.equal(escalated.code, "runtime_mode_escalation_denied");
    assert.equal(sent.length, 0);

    const botCallerDeps = harness({
      factoryThread: { ...liveFactoryThread(botId), id: ThreadId.make("thread:ada-run") },
      sent,
    });
    const crossBot = yield* callTool<{ code?: string; message?: string }>(
      botCallerDeps,
      "bot_open",
      {
        handle: "worker",
        message: "Take over",
      },
    );
    assert.equal(crossBot.code, "capability_denied");
    assert.include(crossBot.message!, "bot_handoff");
  }),
);

it.effect("bot_spawn_thread and bot_list_threads accept handle and default projectId", () =>
  Effect.gen(function* () {
    const launched: Array<ThreadLaunch.ThreadLaunchInput> = [];
    const scratchProjectId = ProjectId.make("project:scratch-bot");
    const dependencies = harness({
      bots: [{ ...bot(botId, "ada", mainThreadId), assignedProjectIds: [] }],
      shells: [
        { ...shell(mainThreadId), managedByBotId: botId },
        { ...shell(ThreadId.make("thread:task")), managedByBotId: botId },
      ],
      launched,
      scratchProjectId,
    });

    const spawned = yield* callTool<{ threadId: ThreadId; projectId: ProjectId }>(
      dependencies,
      "bot_spawn_thread",
      {
        handle: "@ada",
        message: "Investigate the failure",
      },
    );
    assert.equal(spawned.projectId, scratchProjectId);
    assert.equal(launched[0]?.managedByBotId, botId);

    const listed = yield* callTool<{
      threads: ReadonlyArray<{ threadId: ThreadId; isMainThread: boolean }>;
    }>(dependencies, "bot_list_threads", { handle: "ada" });
    assert.equal(listed.threads.length, 2);
    assert.isTrue(listed.threads.some((t) => t.threadId === mainThreadId && t.isMainThread));
    assert.isTrue(
      listed.threads.some((t) => t.threadId === ThreadId.make("thread:task") && !t.isMainThread),
    );
  }),
);

it.effect("bot_handoff refuses runtime mode escalation on an existing target main thread", () =>
  Effect.gen(function* () {
    const sent: Array<ThreadManagement.ThreadManagementSendInput> = [];
    const dependencies = harness({
      factoryThread: {
        ...liveFactoryThread(botId),
        id: sourceThreadId,
        runtimeMode: "approval-required",
      },
      sent,
    });
    const refused = yield* callTool<{ code?: string }>(dependencies, "bot_handoff", {
      fromBotId: botId,
      toBotId: targetBotId,
      sourceThreadId,
      prompt: "Run privileged task",
    });
    assert.equal(refused.code, "runtime_mode_escalation_denied");
    assert.equal(sent.length, 0);
  }),
);

it.effect("bot_transfer_thread moves a thread for the user or the bot that manages it", () =>
  Effect.gen(function* () {
    const dispatched: Array<OrchestrationV2ServerCommand> = [];
    const move = { threadId: sourceThreadId, toBotId: targetBotId };
    const denied = yield* callTool<{ code?: string }>(
      harness({ factoryThread: liveFactoryThread(targetBotId), dispatched }),
      "bot_transfer_thread",
      move,
    );
    assert.equal(denied.code, "capability_denied");
    assert.lengthOf(dispatched, 0);

    const moved = yield* callTool<{ threadId: string; fromBotId: string; toBotId: string }>(
      harness({ dispatched }),
      "bot_transfer_thread",
      move,
    );
    assert.deepEqual(moved, { threadId: sourceThreadId, fromBotId: botId, toBotId: targetBotId });
    assert.equal(dispatched[0]?.type, "thread.bot-manager.set");
  }),
);

it.effect("bot_transfer_thread lets a bot adopt an unmanaged thread only for itself", () =>
  Effect.gen(function* () {
    const dispatched: Array<OrchestrationV2ServerCommand> = [];
    const worker = harness({ factoryThread: liveFactoryThread(targetBotId), dispatched });
    const denied = yield* callTool<{ code?: string }>(worker, "bot_transfer_thread", {
      threadId: unownedThreadId,
      toBotId: botId,
    });
    assert.equal(denied.code, "capability_denied");
    assert.lengthOf(dispatched, 0);

    const adopted = yield* callTool<{
      threadId: string;
      fromBotId: string | null;
      toBotId: string;
    }>(worker, "bot_transfer_thread", { threadId: unownedThreadId, toBotId: targetBotId });
    assert.deepEqual(adopted, { threadId: unownedThreadId, fromBotId: null, toBotId: targetBotId });
    assert.equal(dispatched[0]?.type, "thread.bot-manager.set");
  }),
);
