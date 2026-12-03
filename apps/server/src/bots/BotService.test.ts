import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import {
  type BotHandoff,
  BotHandoffId,
  type BotId,
  ProjectId,
  type BotInboxItem,
  BotInboxItemId,
  ProviderInstanceId,
  ScheduledTaskId,
  ThreadId,
} from "@t3tools/contracts";
import * as McpProviderSessions from "@t3tools/provider-core/server/McpProviderSessions";
import * as SecretResolver from "@t3tools/secret-provider-core/server/SecretResolver";
import * as Deferred from "effect/Deferred";
import * as Digest from "effect/crypto/Digest";
import * as Hex from "effect/encoding/Hex";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";

import * as ServerSecretStore from "../auth/ServerSecretStore.ts";
import * as CheckpointStore from "../checkpointing/CheckpointStore.ts";
import * as CloudManagedEndpointRuntime from "../cloud/ManagedEndpointRuntime.ts";
import * as ServerConfig from "../config.ts";
import * as DeviceService from "../device/DeviceService.ts";
import * as ServerEnvironment from "../environment/ServerEnvironment.ts";
import * as GitWorkflowService from "../git/GitWorkflowService.ts";
import * as McpSessionRegistryTestkit from "../mcp/McpSessionRegistry.testkit.ts";
import * as ProjectStore from "../orchestration-v2/ProjectStore.ts";
import * as RuntimeLayer from "../orchestration-v2/runtimeLayer.ts";
import * as ThreadManagement from "../orchestration-v2/ThreadManagementService.ts";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as ManagedPolicy from "../policy/ManagedPolicy.ts";
import * as PreviewManager from "../preview/Manager.ts";
import * as ProjectCloneTracker from "../project/ProjectCloneTracker.ts";
import * as ProjectEnrichmentService from "../project/ProjectEnrichmentService.ts";
import * as ProjectSetupScriptRunner from "../project/ProjectSetupScriptRunner.ts";
import * as WorktreeSetupTracker from "../project/WorktreeSetupTracker.ts";
import * as DocumentText from "../provider/DocumentText.ts";
import * as ModelManifest from "../provider/ModelManifest.ts";
import * as ProviderInstanceRegistry from "../provider/ProviderInstanceRegistry.ts";
import * as ProviderRegistry from "../provider/ProviderRegistry.ts";
import * as ScheduledTaskService from "../scheduledTasks/ScheduledTaskService.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as SourceControlProviderRegistry from "../sourceControl/SourceControlProviderRegistry.ts";
import * as AnalyticsService from "../telemetry/AnalyticsService.ts";
import * as TerminalManager from "../terminal/Manager.ts";
import * as TextGeneration from "../textGeneration/TextGeneration.ts";
import * as GitVcsDriver from "../vcs/GitVcsDriver.ts";
import * as VcsStatusBroadcaster from "../vcs/VcsStatusBroadcaster.ts";
import * as WorkflowForge from "../workflows/WorkflowForge.ts";
import * as TaskFolders from "../workspace/TaskFolders.ts";
import * as WorkspacePaths from "../workspace/WorkspacePaths.ts";
import * as BotDatabase from "./BotDatabase.ts";
import type { BotFactoryCaller } from "./BotFactoryPolicy.ts";
import * as BotMemoryService from "./BotMemoryService.ts";
import * as BotService from "./BotService.ts";
import * as BotStore from "./BotStore.ts";
import { hatchRetiredPromptHashes, hatchTemplate } from "./BotHatch.ts";
import type * as SqlClient from "effect/sql/SqlClient";

const at = "2026-01-01T00:00:00.000Z";
const threadId = (value: string) => ThreadId.make(`thread:${value}`);
const projectId = ProjectId.make("project:one");
const factoryCaller: BotFactoryCaller = {
  threadId: threadId("designer"),
  threadTitle: "Design a bot",
  existingProjectIds: new Set([projectId]),
  runtimeMode: "approval-required",
};

const withService = <A, E, R>(
  use: Effect.Effect<
    A,
    E,
    | BotService.BotService
    | BotStore.BotStore
    | BotMemoryService.BotMemoryService
    | ServerConfig.ServerConfig
    | R
  >,
  threads: Layer.Layer<never> = Layer.empty,
) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const directory = yield* fs.makeTempDirectoryScoped({ prefix: "t3-bot-service-" });
    const platformLayer = Layer.mergeAll(NodeServices.layer, NodeCrypto.layer);
    const memoryLayer = BotMemoryService.layer.pipe(Layer.provideMerge(platformLayer));
    const configLayer = ServerConfig.ServerConfig.layerTest(
      process.cwd(),
      path.join(directory, "home"),
    ).pipe(Layer.provideMerge(platformLayer));
    const storeLayer = BotStore.layer.pipe(
      Layer.provide(BotDatabase.layerConfig),
      Layer.provide(configLayer),
    );
    const serviceLayer = BotService.layer.pipe(
      Layer.provideMerge(Layer.mergeAll(storeLayer, memoryLayer, configLayer)),
      Layer.provide(threads),
    );
    return yield* Effect.provide(use, serviceLayer);
  }).pipe(Effect.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)), Effect.scoped);

it.effect("creates bots with normalized unique handles and synced identity memory", () =>
  withService(
    Effect.gen(function* () {
      const service = yield* BotService.BotService;
      const memory = yield* BotMemoryService.BotMemoryService;
      const config = yield* ServerConfig.ServerConfig;
      const created = yield* service.create({
        name: "Research Bot",
        title: "Lead researcher",
        description: "Finds things out",
        rolePrompt: "Be careful.",
      });
      assert.equal(created.handle, "research-bot");
      assert.equal(created.avatar.kind, "monogram");
      assert.isTrue(created.memoryRoot.startsWith(config.stateDir));
      assert.equal((yield* memory.readFile(created, "IDENTITY.md"))?.content, "Be careful.");
      assert.equal((yield* memory.readFile(created, "MEMORY.md"))?.content, "");
      assert.isFalse(yield* memory.identityDrift(created));

      const second = yield* service.create({ name: "Research Bot" });
      assert.equal(second.handle, "research-bot-2");

      const updated = yield* service.update({
        id: created.id,
        title: null,
        description: null,
        rolePrompt: "Be very careful.",
      });
      assert.isUndefined(updated.title);
      assert.isUndefined(updated.description);
      assert.notEqual(updated.identityHash, created.identityHash);
      assert.equal((yield* memory.readFile(created, "IDENTITY.md"))?.content, "Be very careful.");
      assert.isFalse(yield* memory.identityDrift(updated));

      const withThread = yield* service.setMainThreadId({
        id: created.id,
        threadId: threadId("main"),
      });
      assert.equal(withThread.mainThreadId, threadId("main"));
    }),
  ),
);

/** Thread management over a map of shells, recording the commands bots dispatch. */
const fakeThreads = (titles: Record<string, string>) => {
  const shells = new Map(
    Object.entries(titles).map(([id, title]) => [
      threadId(id),
      {
        id: threadId(id),
        title,
        pinnedAt: null as string | null,
        deletedAt: null,
        archivedAt: null,
      },
    ]),
  );
  const commands: Array<{ readonly type: string; readonly threadId: ThreadId; title?: string }> =
    [];
  const layer = Layer.mock(ThreadManagement.ThreadManagementService)({
    getThreadShell: (id) => Effect.succeed((shells.get(id) ?? null) as never),
    dispatch: ((command: { type: string; threadId: ThreadId; title?: string }) => {
      commands.push(command);
      const shell = shells.get(command.threadId);
      if (shell !== undefined && command.type === "thread.pin") shell.pinnedAt = at;
      if (shell !== undefined && command.title !== undefined) shell.title = command.title;
      return Effect.succeed({ sequence: commands.length } as never);
    }) as never,
  });
  return { shells, commands, layer };
};

it.effect("pins a bot's main chat when it is set, and never re-pins one the user unpinned", () => {
  const threads = fakeThreads({ main: "Pinner" });
  return withService(
    Effect.gen(function* () {
      const service = yield* BotService.BotService;
      const bot = yield* service.create({ name: "Pinner" });
      yield* service.setMainThreadId({ id: bot.id, threadId: threadId("main") });
      assert.deepEqual(
        threads.commands.map(({ type }) => type),
        ["thread.pin"],
      );
      threads.shells.get(threadId("main"))!.pinnedAt = null;
      yield* service.update({ id: bot.id, title: "Still a bot" });
      yield* service.setMainThreadId({ id: bot.id, threadId: threadId("main") });
      assert.equal(threads.commands.length, 1);
    }),
    threads.layer,
  );
});

it.effect("pins and retitles existing bots' main chats once", () => {
  const threads = fakeThreads({});
  return withService(
    Effect.gen(function* () {
      const service = yield* BotService.BotService;
      const bot = yield* service.create({ name: "Scout" });
      yield* service.setMainThreadId({ id: bot.id, threadId: threadId("legacy") });
      assert.deepEqual(threads.commands, []);
      threads.shells.set(threadId("legacy"), {
        id: threadId("legacy"),
        title: "Scout main",
        pinnedAt: null,
        deletedAt: null,
        archivedAt: null,
      });

      yield* service.pinMainThreadsOnce;
      assert.deepEqual(
        threads.commands.map(({ type }) => type),
        ["thread.pin", "thread.metadata.update"],
      );
      assert.equal(threads.shells.get(threadId("legacy"))?.title, "Scout");

      threads.shells.get(threadId("legacy"))!.pinnedAt = null;
      yield* service.pinMainThreadsOnce;
      assert.equal(threads.commands.length, 2);
    }),
    threads.layer,
  );
});

it.effect(
  "pins and retitles an archived bot's main chat too, and a rename follows either title",
  () => {
    const threads = fakeThreads({});
    return withService(
      Effect.gen(function* () {
        const service = yield* BotService.BotService;
        const shelved = yield* service.create({ name: "Shelved" });
        yield* service.setMainThreadId({ id: shelved.id, threadId: threadId("shelved") });
        yield* service.archive(shelved.id);
        const renamed = yield* service.create({ name: "Old Name" });
        yield* service.setMainThreadId({ id: renamed.id, threadId: threadId("renamed") });
        for (const [id, title] of [
          ["shelved", "Shelved main"],
          ["renamed", "Old Name main"],
        ] as const) {
          threads.shells.set(threadId(id), {
            id: threadId(id),
            title,
            pinnedAt: null,
            deletedAt: null,
            archivedAt: null,
          });
        }

        // A rename before the one-time step still finds the main chat by its old " main" title.
        yield* service.update({ id: renamed.id, name: "New Name" });
        assert.equal(threads.shells.get(threadId("renamed"))?.title, "New Name");

        yield* service.pinMainThreadsOnce;
        assert.equal(threads.shells.get(threadId("shelved"))?.title, "Shelved");
        assert.isNotNull(threads.shells.get(threadId("shelved"))?.pinnedAt);

        // Unarchiving leaves the pin to the user: an unpinned main chat stays unpinned.
        threads.shells.get(threadId("shelved"))!.pinnedAt = null;
        const pins = threads.commands.filter(({ type }) => type === "thread.pin").length;
        yield* service.archive(shelved.id, false);
        assert.equal(threads.commands.filter(({ type }) => type === "thread.pin").length, pins);
      }),
      threads.layer,
    );
  },
);

it.effect(
  "preserves externally edited or deleted IDENTITY.md on unrelated updates while still syncing when rolePrompt is provided",
  () =>
    withService(
      Effect.gen(function* () {
        const service = yield* BotService.BotService;
        const memory = yield* BotMemoryService.BotMemoryService;
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;

        const created = yield* service.create({
          name: "Drift Bot",
          rolePrompt: "Original role.",
        });
        const identityPath = path.join(created.memoryRoot, "IDENTITY.md");

        // External edit with an aged mtime so BotMemoryService's identityHashCache caches the drift.
        yield* fs.writeFileString(identityPath, "Externally edited role.");
        yield* fs.utimes(identityPath, 1, 1);
        yield* TestClock.setTime(10_000);
        assert.isTrue((yield* service.getSummary({ id: created.id }))?.identityDrift);

        // Unrelated updates must leave IDENTITY.md untouched and identityDrift true.
        const withSkills = yield* service.update({
          id: created.id,
          skillNames: ["triage"],
          browserProfileId: "profile:1",
        });
        assert.equal(withSkills.rolePrompt, "Original role.");
        assert.equal(withSkills.identityHash, created.identityHash);
        assert.equal(
          (yield* memory.readFile(withSkills, "IDENTITY.md"))?.content,
          "Externally edited role.",
        );
        assert.isTrue((yield* service.getSummary({ id: created.id }))?.identityDrift);

        // Explicit Restore sends existing rolePrompt; it must overwrite IDENTITY.md and clear drift.
        const restored = yield* service.update({
          id: created.id,
          rolePrompt: withSkills.rolePrompt,
        });
        assert.equal((yield* memory.readFile(restored, "IDENTITY.md"))?.content, "Original role.");
        assert.isFalse((yield* service.getSummary({ id: created.id }))?.identityDrift);

        // External delete: unrelated updates must not recreate IDENTITY.md or clear drift.
        yield* fs.remove(identityPath);
        assert.isTrue((yield* service.getSummary({ id: created.id }))?.identityDrift);
        const renamed = yield* service.update({ id: created.id, name: "Drift Bot Renamed" });
        assert.isNull(yield* memory.readFile(renamed, "IDENTITY.md"));
        assert.isTrue((yield* service.getSummary({ id: created.id }))?.identityDrift);

        // Explicit Use file / rolePrompt change writes IDENTITY.md, updates hash, and clears cached drift.
        yield* fs.writeFileString(identityPath, "Adopted from disk.");
        yield* fs.utimes(identityPath, 1, 1);
        assert.isTrue((yield* service.getSummary({ id: created.id }))?.identityDrift);
        const adopted = yield* service.update({
          id: created.id,
          rolePrompt: "Adopted from disk.",
        });
        assert.equal(adopted.rolePrompt, "Adopted from disk.");
        assert.notEqual(adopted.identityHash, created.identityHash);
        assert.equal(
          (yield* memory.readFile(adopted, "IDENTITY.md"))?.content,
          "Adopted from disk.",
        );
        assert.isFalse((yield* service.getSummary({ id: created.id }))?.identityDrift);
      }),
    ),
);

it.effect(
  "keeps provenance immutable and requires an explicit grant for a bot to use the factory",
  () =>
    withService(
      Effect.gen(function* () {
        const bots = yield* BotService.BotService;
        const parent = yield* bots.create({ name: "Designer" }, { caller: factoryCaller });
        assert.deepStrictEqual(parent.provenance, {
          kind: "thread",
          threadId: factoryCaller.threadId,
          threadTitle: factoryCaller.threadTitle,
          createdAt: parent.createdAt,
        });
        const botCaller = {
          ...factoryCaller,
          botId: parent.id,
          threadId: threadId("bot-designer"),
        };
        const createChild = bots.create({ name: "Scout" }, { caller: botCaller });
        assert.include((yield* Effect.flip(createChild)).message, "Can create bots grant");
        yield* bots.update({ id: parent.id, canCreateBots: true });
        const child = yield* createChild;
        assert.deepStrictEqual(child.provenance, {
          kind: "bot",
          botId: parent.id,
          handle: parent.handle,
          threadId: botCaller.threadId,
          threadTitle: botCaller.threadTitle,
          createdAt: child.createdAt,
        });
        assert.isFalse(child.canCreateBots);
        assert.include(
          (yield* Effect.flip(
            bots.create({ name: "Grandchild" }, { caller: { ...botCaller, botId: child.id } }),
          )).message,
          "Can create bots grant",
        );
        assert.include(
          (yield* Effect.flip(bots.update({ id: child.id, canCreateBots: true }, botCaller)))
            .message,
          "Only the Bots UI",
        );
        const childCaller = { ...botCaller, botId: child.id };
        const edited = yield* bots.update(
          {
            id: child.id,
            name: "Research Scout",
            handle: "research-scout",
            title: "Researcher",
            description: "Finds references",
            rolePrompt: "Check primary sources.",
            avatar: { kind: "monogram", value: "RS", color: "blue" },
            preferredModelSelection: {
              instanceId: ProviderInstanceId.make("codex"),
              model: "gpt-5",
            },
          },
          childCaller,
        );
        assert.equal(edited.handle, "research-scout");
        assert.equal(edited.name, "Research Scout");
        assert.equal(edited.title, "Researcher");
        assert.equal(edited.description, "Finds references");
        assert.equal(edited.avatar.value, "RS");
        assert.equal(edited.preferredModelSelection?.model, "gpt-5");
        const memory = yield* BotMemoryService.BotMemoryService;
        assert.equal(
          (yield* memory.readFile(edited, "IDENTITY.md"))?.content,
          "Check primary sources.",
        );
        for (const patch of [
          { canCreateBots: true },
          { connectedAppIds: ["new-app"] },
          { assignedProjectIds: [projectId] },
          { browserProfileId: "new-profile" },
          { defaultRuntimeMode: "full-access" },
          { skillNames: ["new-skill"] },
          { mainThreadId: threadId("new-main") },
          { archived: true },
        ] as const) {
          const failure = yield* bots
            .update({ id: child.id, ...patch }, childCaller)
            .pipe(Effect.flip);
          assert.include(failure.message, "own");
        }
        assert.include(
          (yield* Effect.flip(
            bots.update({ id: parent.id, rolePrompt: "Take over the parent" }, childCaller),
          )).message,
          "Can create bots grant",
        );
        yield* bots.update({ id: parent.id, handle: "new-designer" });
        const archived = yield* bots.update({ id: child.id, archived: true }, botCaller);
        assert.isNotNull(archived.archivedAt);
        assert.deepStrictEqual((yield* bots.get({ id: child.id }))?.provenance, child.provenance);
        assert.include(
          (yield* bots
            .update({ id: child.id, name: "Archived edit" }, childCaller)
            .pipe(Effect.flip)).message,
          "archived",
        );
      }),
    ),
);

it.effect("renaming a bot updates its identity heading while preserving the body", () =>
  withService(
    Effect.gen(function* () {
      const bots = yield* BotService.BotService;
      const memory = yield* BotMemoryService.BotMemoryService;
      const body = "\r\n\r\nKeep the Old Name in this paragraph.\r\n# Old Name (@old-name)\r\n";
      const bot = yield* bots.create({
        name: "Old Name",
        rolePrompt: `# Old Name (@old-name)${body}`,
      });
      const renamed = yield* bots.update({ id: bot.id, name: "New Name", handle: "new-name" });
      assert.equal(renamed.rolePrompt, `# New Name (@new-name)${body}`);
      assert.equal((yield* memory.readFile(renamed, "IDENTITY.md"))?.content, renamed.rolePrompt);
      assert.isFalse((yield* bots.getSummary({ id: bot.id }))?.identityDrift);

      const custom = "# My own heading\n\nKeep all of this.";
      const updated = yield* bots.update({ id: bot.id, name: "Other Name", rolePrompt: custom });
      assert.equal(updated.rolePrompt, custom);
      assert.equal((yield* memory.readFile(updated, "IDENTITY.md"))?.content, custom);
    }),
  ),
);

it.effect(
  "records the link a bot was created through, and a limited link updates only its own",
  () =>
    withService(
      Effect.gen(function* () {
        const bots = yield* BotService.BotService;
        const laptop = {
          sessionId: "session:laptop",
          label: "T3 Code · Laptop",
          access: "auto" as const,
        };
        const linkCaller: BotFactoryCaller = {
          ...factoryCaller,
          threadId: threadId("laptop-designer"),
          threadTitle: "Design a bot on the laptop",
          linkOrigin: laptop,
        };
        const linked = yield* bots.create({ name: "Remote scout" }, { caller: linkCaller });
        assert.deepStrictEqual(linked.provenance, {
          kind: "thread",
          threadId: linkCaller.threadId,
          threadTitle: linkCaller.threadTitle,
          linkOrigin: laptop,
          createdAt: linked.createdAt,
        });
        const local = yield* bots.create({ name: "Local scout" }, { caller: factoryCaller });

        const renamed = yield* bots.update({ id: linked.id, title: "Renamed" }, linkCaller);
        assert.equal(renamed.title, "Renamed");
        assert.include(
          (yield* Effect.flip(bots.update({ id: local.id, title: "Taken" }, linkCaller))).message,
          "only bots it created",
        );
        const otherLink = { ...linkCaller, linkOrigin: { ...laptop, sessionId: "session:desk" } };
        assert.include(
          (yield* Effect.flip(bots.update({ id: linked.id, title: "Taken" }, otherLink))).message,
          "only bots it created",
        );
        // A full-access link acts for the user, as a thread here does.
        const trusted = {
          ...linkCaller,
          linkOrigin: { ...laptop, access: "full-access" as const },
        };
        assert.equal((yield* bots.update({ id: local.id, title: "Mine" }, trusted)).title, "Mine");
      }),
    ),
);

it.effect("checks projects, apps, profiles, and runtime modes on create and update", () =>
  withService(
    Effect.gen(function* () {
      const bots = yield* BotService.BotService;
      const creator = yield* bots.create({
        name: "Designer",
        connectedAppIds: ["read-app"],
        browserProfileId: "profile:one",
      });
      yield* bots.update({ id: creator.id, canCreateBots: true });
      const caller = { ...factoryCaller, botId: creator.id };
      const child = yield* bots.create(
        {
          name: "Scout",
          assignedProjectIds: [projectId],
          connectedAppIds: ["read-app"],
          browserProfileId: "profile:one",
        },
        { caller },
      );
      assert.deepStrictEqual(child.connectedAppIds, ["read-app"]);
      assert.equal(child.browserProfileId, "profile:one");
      const forbidden = [
        [{ assignedProjectIds: [ProjectId.make("missing")] }, "does not exist"],
        [{ connectedAppIds: ["other-app"] }, "outside the caller's bot grants"],
        [{ browserProfileId: "profile:two" }, "outside the caller's bot grants"],
        [{ defaultRuntimeMode: "full-access" }, "cannot exceed"],
      ] as const;
      for (const [grants, message] of forbidden) {
        assert.include(
          (yield* Effect.flip(bots.create({ name: "Rejected", ...grants }, { caller }))).message,
          message,
        );
        assert.include(
          (yield* Effect.flip(bots.update({ id: child.id, ...grants }, caller))).message,
          message,
        );
      }
      assert.include(
        (yield* Effect.flip(
          bots.create(
            { name: "Escalated", connectedAppIds: ["read-app"] },
            { caller: factoryCaller },
          ),
        )).message,
        "outside the caller's bot grants",
      );
      assert.deepStrictEqual(yield* bots.get({ id: child.id }), child);
    }),
  ),
);

const HOUR_MS = 60 * 60 * 1000;

it.effect(
  "holds a thread to its burst limit across concurrent requests, archive, and deletion",
  () =>
    withService(
      Effect.gen(function* () {
        const bots = yield* BotService.BotService;
        const attempts = yield* Effect.all(
          Array.from({ length: BotStore.FACTORY_BURST_LIMIT + 1 }, (_, index) =>
            bots.create({ name: `Scout ${index}` }, { caller: factoryCaller }).pipe(Effect.result),
          ),
          { concurrency: "unbounded" },
        );
        const failures = attempts.flatMap((outcome) =>
          outcome._tag === "Failure" ? [outcome.failure] : [],
        );
        assert.lengthOf(failures, 1);
        assert.include(failures[0]?.message, "created 3 bots in the last hour");
        const [first] = yield* bots.list();
        assert.isDefined(first);
        yield* bots.archive(first.id);
        yield* bots.delete({ id: first.id });
        assert.include(
          (yield* Effect.flip(bots.create({ name: "Retry" }, { caller: factoryCaller }))).message,
          "created 3 bots in the last hour",
        );
        yield* TestClock.adjust(HOUR_MS);
        yield* bots.create({ name: "Next hour" }, { caller: factoryCaller });
      }),
    ),
);

it.effect("an approved creation passes the burst limit of a thread with archived bots", () =>
  withService(
    Effect.gen(function* () {
      const bots = yield* BotService.BotService;
      for (let index = 0; index < BotStore.FACTORY_BURST_LIMIT; index += 1) {
        yield* bots.create({ name: `Earlier ${index}` }, { caller: factoryCaller });
      }
      const [earlier] = yield* bots.list();
      assert.isDefined(earlier);
      yield* bots.archive(earlier.id);
      assert.include(
        (yield* Effect.flip(bots.create({ name: "Bounty Hunter" }, { caller: factoryCaller })))
          .message,
        "created 3 bots in the last hour",
      );
      const approved = yield* bots.create(
        { name: "Bounty Hunter" },
        { caller: factoryCaller, pastBurst: true },
      );
      assert.equal(approved.handle, "bounty-hunter");
      const linked = {
        ...factoryCaller,
        threadId: threadId("linked"),
        linkOrigin: { sessionId: "session:mac", label: "Mac", access: "full-access" as const },
      };
      assert.include(
        (yield* Effect.flip(
          bots.create({ name: "Over the link" }, { caller: linked, pastBurst: true }),
        )).message,
        "created 3 bots in the last hour",
      );
    }),
  ),
);

it.effect("holds a thread to its daily limit even with approval", () =>
  withService(
    Effect.gen(function* () {
      const bots = yield* BotService.BotService;
      for (let index = 0; index < BotStore.FACTORY_DAILY_LIMIT; index += 1) {
        yield* bots.create({ name: `Daily ${index}` }, { caller: factoryCaller, pastBurst: true });
        yield* TestClock.adjust(HOUR_MS);
      }
      const refused = yield* Effect.flip(
        bots.create({ name: "Eleventh" }, { caller: factoryCaller, pastBurst: true }),
      );
      assert.include(refused.message, "created 10 bots in the last 24 hours");
      yield* TestClock.adjust(15 * HOUR_MS);
      yield* bots.create({ name: "Next day" }, { caller: factoryCaller, pastBurst: true });
    }),
  ),
);

it.effect("holds the environment to its fleet limit even with approval", () =>
  withService(
    Effect.gen(function* () {
      const bots = yield* BotService.BotService;
      yield* Effect.forEach(
        Array.from({ length: BotStore.BOT_FLEET_LIMIT }, (_, index) => index),
        (index) => bots.create({ name: `Bot ${index}` }),
        { discard: true },
      );
      const [archiving] = yield* bots.list();
      assert.isDefined(archiving);
      yield* bots.archive(archiving.id);
      assert.include(
        (yield* Effect.flip(bots.create({ name: "One too many" }))).message,
        "limit of 50 bots, including archived bots",
      );
      assert.include(
        (yield* Effect.flip(
          bots.create({ name: "Approved" }, { caller: factoryCaller, pastBurst: true }),
        )).message,
        "limit of 50 bots, including archived bots",
      );
    }),
  ),
);

it.effect("rolls back failed playbook seeding and reserves no quota", () =>
  withService(
    Effect.gen(function* () {
      const bots = yield* BotService.BotService;
      const memory = yield* BotMemoryService.BotMemoryService;
      const configuration = yield* ServerConfig.ServerConfig;
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const input = { name: "Scout", handle: "scout", rolePrompt: "Read only." };
      yield* Effect.flip(
        bots.create(input, {
          caller: factoryCaller,
          playbooks: [{ slug: "../bad", title: "Invalid", content: "No directory traversal." }],
        }),
      );
      assert.deepStrictEqual(yield* bots.list(), []);
      assert.deepStrictEqual(
        yield* fs.readDirectory(path.join(configuration.stateDir, "bots")),
        [],
      );
      const created = yield* bots.create(input, {
        caller: factoryCaller,
        playbooks: [{ slug: "triage", title: "Triage", content: "Read mentions." }],
      });
      assert.equal((yield* memory.listPlaybooks(created))[0]?.content, "Read mentions.");
      for (let index = 1; index < BotStore.FACTORY_BURST_LIMIT; index += 1) {
        yield* bots.create({ name: `Next ${index}` }, { caller: factoryCaller });
      }
    }),
  ),
);

it.effect("installs Hatch only by template and seeds its first-run persona and healthchecks", () =>
  withService(
    Effect.gen(function* () {
      const bots = yield* BotService.BotService;
      const memory = yield* BotMemoryService.BotMemoryService;
      const store = yield* BotStore.BotStore;
      assert.deepStrictEqual(yield* bots.list(), []);
      const model = {
        instanceId: ProviderInstanceId.make("configured-provider"),
        model: "configured-model",
      };
      const hatch = yield* bots.create({
        name: "Hatch",
        template: "hatch",
        preferredModelSelection: model,
      });
      assert.equal(hatch.handle, "hatch");
      assert.equal(hatch.template, "hatch");
      assert.isTrue(hatch.canCreateBots);
      assert.deepStrictEqual(hatch.preferredModelSelection, model);
      assert.deepStrictEqual(hatch.connectedAppIds, []);
      assert.equal(hatch.browserProfileId, null);
      assert.include((yield* memory.readFile(hatch, "IDENTITY.md"))?.content, "bot_hatch_setup");
      assert.include(hatch.rolePrompt, "at most three");
      assert.deepStrictEqual(
        (yield* memory.listPlaybooks(hatch)).map(({ slug }) => slug),
        ["friction-scan", "waste-audit"],
      );
      assert.isTrue(yield* store.claimHatchCheckupOffer(hatch.id));
      assert.isFalse(yield* store.claimHatchCheckupOffer(hatch.id));
      assert.include(
        (yield* Effect.flip(
          bots.create({ name: "Impostor", template: "hatch" }, { caller: factoryCaller }),
        )).message,
        "Only the Bots UI",
      );
      yield* bots.archive(hatch.id);
      const ordinary = yield* bots.create({ name: "Hatch" });
      assert.isFalse(ordinary.canCreateBots);
      assert.isUndefined(ordinary.template);
    }),
  ),
);

it.effect("pins the Hatch prompt so an edit records the retired version", () =>
  Effect.gen(function* () {
    const digest = yield* Digest.Digest;
    const hash = Hex.encode(
      yield* digest.digest(Digest.sha256, new TextEncoder().encode(hatchTemplate.rolePrompt)),
    );
    // Changed the prompt? Add the old pin to hatchRetiredPromptHashes, then update this one.
    assert.equal(hash, "9c63b089e1cbe5452195c84d0bd7166da106f7aa899dfd27bebfa3c39fd930cf");
    assert.isFalse(hatchRetiredPromptHashes.has(hash));
  }).pipe(Effect.provide(NodeCrypto.layer)),
);

it.effect("moves an unedited Hatch to the current template and leaves an edited one", () =>
  withService(
    Effect.gen(function* () {
      const bots = yield* BotService.BotService;
      const store = yield* BotStore.BotStore;
      const memory = yield* BotMemoryService.BotMemoryService;
      const hatch = yield* bots.create({ name: "Hatch", template: "hatch" });
      const [retired] = hatchRetiredPromptHashes;
      yield* store.updateBot({ ...hatch, rolePrompt: "old hatch", identityHash: retired! });
      yield* BotService.BotService.pipe(Effect.provide(Layer.fresh(BotService.layer)));
      const upgraded = yield* bots.get({ id: hatch.id });
      assert.equal(upgraded?.rolePrompt, hatchTemplate.rolePrompt);
      assert.include((yield* memory.readFile(upgraded!, "IDENTITY.md"))?.content, "bot_create");

      yield* store.updateBot({
        ...upgraded!,
        rolePrompt: "my hatch",
        identityHash: "e".repeat(64),
      });
      yield* BotService.BotService.pipe(Effect.provide(Layer.fresh(BotService.layer)));
      assert.equal((yield* bots.get({ id: hatch.id }))?.rolePrompt, "my hatch");
    }),
  ),
);

it.effect("uses the active memory directory for bots copied from legacy state", () =>
  withService(
    Effect.gen(function* () {
      const service = yield* BotService.BotService;
      const store = yield* BotStore.BotStore;
      const memory = yield* BotMemoryService.BotMemoryService;
      const config = yield* ServerConfig.ServerConfig;
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const home = yield* fs.makeTempDirectoryScoped({ prefix: "t3-bot-legacy-home-" });
      const created = yield* service.create({ name: "Atlas", rolePrompt: "Triage daily." });
      const activeRoot = path.join(config.stateDir, "bots", created.id);
      const legacyRoot = path.join(home, ".t3-bots", "userdata", "bots", created.id);
      yield* memory.writeFile(created, { relativePath: "MEMORY.md", content: "active memory" });
      const legacy = { ...created, memoryRoot: legacyRoot };
      yield* memory.writeFile(legacy, { relativePath: "MEMORY.md", content: "legacy memory" });
      yield* store.updateBot(legacy);

      const bot = yield* service.get({ id: created.id });
      assert.isNotNull(bot);
      assert.equal(bot.memoryRoot, activeRoot);
      assert.equal((yield* service.list())[0]?.memoryRoot, activeRoot);
      const summary = yield* service.getSummary({ id: created.id });
      assert.equal(summary?.memoryRoot, activeRoot);
      assert.isFalse(summary?.identityDrift);
      assert.equal((yield* memory.readFile(bot, "MEMORY.md"))?.content, "active memory");

      yield* service.update({ id: created.id, rolePrompt: "Updated triage instructions." });
      assert.equal(
        (yield* memory.readFile(bot, "IDENTITY.md"))?.content,
        "Updated triage instructions.",
      );
      assert.isNull(yield* memory.readFile(legacy, "IDENTITY.md"));
    }),
  ),
);

it.effect("rejects explicit handle conflicts and releases handles while archived", () =>
  withService(
    Effect.gen(function* () {
      const service = yield* BotService.BotService;
      const first = yield* service.create({ name: "First", handle: "Shared Handle" });
      assert.equal(first.handle, "shared-handle");
      const conflict = yield* Effect.flip(
        service.create({ name: "Second", handle: "shared-handle" }),
      );
      assert.equal(conflict._tag, "BotHandleTakenError");
      yield* service.archive(first.id);
      const second = yield* service.create({ name: "Second", handle: "shared-handle" });
      assert.equal(second.handle, "shared-handle");
      assert.deepStrictEqual(
        (yield* service.list()).map((bot) => bot.id),
        [second.id],
      );
      assert.equal((yield* service.list({ includeArchived: true })).length, 2);
    }),
  ),
);

it.effect("summarizes pending inbox work into live bot state", () =>
  withService(
    Effect.gen(function* () {
      const service = yield* BotService.BotService;
      const store = yield* BotStore.BotStore;
      const created = yield* service.create({ name: "Operator" });
      const item = (
        id: string,
        kind: BotInboxItem["kind"],
        thread = threadId("work"),
      ): BotInboxItem => ({
        id: BotInboxItemId.make(`bot-inbox:${id}`),
        botId: created.id,
        kind,
        status: "pending",
        threadId: thread,
        projectId: null,
        runtimeRequestId: null,
        runId: null,
        turnItemId: null,
        handoffId: null,
        title: id,
        summary: null,
        payloadJson: null,
        createdAt: at,
        updatedAt: at,
        resolvedAt: null,
      });
      yield* store.upsertInboxItem(item("approval", "permission_approval"));
      yield* store.upsertInboxItem(item("question", "user_question"));
      yield* store.upsertInboxItem(item("other", "pr_update", threadId("other")));
      const summary = yield* service.getSummary({ id: created.id });
      assert.equal(summary?.activity, "needs_approval");
      assert.equal(summary?.pendingApprovalsCount, 1);
      assert.equal(summary?.pendingQuestionsCount, 1);
      // Only blocked work is active: the unread PR update thread is history, not work.
      assert.equal(summary?.activeThreadsCount, 1);
      assert.equal(summary?.unreadCount, 3);
      assert.isFalse(summary?.identityDrift);
    }),
  ),
);

it.effect("streams the current summaries before live bot writes", () =>
  withService(
    Effect.gen(function* () {
      const service = yield* BotService.BotService;
      const initial = yield* Deferred.make<void>();
      const updated = yield* Deferred.make<void>();
      let sawInitial = false;
      const fiber = yield* Effect.forkChild(
        service.streamBotUpdates().pipe(
          Stream.tap((summaries) => {
            if (!sawInitial && summaries.length === 0) {
              sawInitial = true;
              return Deferred.succeed(initial, undefined);
            }
            return summaries.some((bot) => bot.name === "Renamed")
              ? Deferred.succeed(updated, undefined)
              : Effect.void;
          }),
          Stream.runDrain,
        ),
      );
      yield* Deferred.await(initial);
      const created = yield* service.create({ name: "Original" });
      yield* service.update({ id: created.id, name: "Renamed" });
      yield* Deferred.await(updated);
      yield* Fiber.interrupt(fiber);
    }),
  ),
);

const inboxItem = (
  botId: BotId,
  id: string,
  kind: BotInboxItem["kind"],
  options: { readonly createdAt?: string; readonly thread?: ThreadId } = {},
): BotInboxItem => ({
  id: BotInboxItemId.make(`bot-inbox:${id}`),
  botId,
  kind,
  status: "pending",
  threadId: options.thread ?? threadId("work"),
  projectId: null,
  runtimeRequestId: null,
  runId: null,
  turnItemId: null,
  handoffId: null,
  title: id,
  summary: null,
  payloadJson: null,
  createdAt: options.createdAt ?? at,
  updatedAt: options.createdAt ?? at,
  resolvedAt: null,
});

it.effect("treats unread completed runs as idle, not working", () =>
  withService(
    Effect.gen(function* () {
      const service = yield* BotService.BotService;
      const store = yield* BotStore.BotStore;
      const created = yield* service.create({ name: "Sentinel" });
      yield* store.upsertInboxItem(inboxItem(created.id, "done-1", "run_completed"));
      yield* store.upsertInboxItem(
        inboxItem(created.id, "done-2", "run_completed", {
          createdAt: "2026-01-02T00:00:00.000Z",
          thread: threadId("other"),
        }),
      );
      const summary = yield* service.getSummary({ id: created.id });
      assert.equal(summary?.activity, "idle");
      assert.equal(summary?.activeThreadsCount, 0);
      assert.equal(summary?.unreadCount, 2);
    }),
  ),
);

it.effect("recovers from an old failed run once a later run completes", () =>
  withService(
    Effect.gen(function* () {
      const service = yield* BotService.BotService;
      const store = yield* BotStore.BotStore;
      const created = yield* service.create({ name: "Atlas" });
      yield* store.upsertInboxItem(
        inboxItem(created.id, "failed", "run_failed", { createdAt: "2026-01-01T00:00:00.000Z" }),
      );
      assert.equal((yield* service.getSummary({ id: created.id }))?.activity, "error");

      yield* store.upsertInboxItem(
        inboxItem(created.id, "done", "run_completed", { createdAt: "2026-01-02T00:00:00.000Z" }),
      );
      assert.equal((yield* service.getSummary({ id: created.id }))?.activity, "idle");

      yield* store.upsertInboxItem(
        inboxItem(created.id, "failed-again", "run_failed", {
          createdAt: "2026-01-03T00:00:00.000Z",
        }),
      );
      assert.equal((yield* service.getSummary({ id: created.id }))?.activity, "error");

      // Reading the latest failure clears the error even though it stays the latest run.
      yield* store.updateInboxItemStatus(BotInboxItemId.make("bot-inbox:failed-again"), "resolved");
      assert.equal((yield* service.getSummary({ id: created.id }))?.activity, "idle");
    }),
  ),
);

it.effect("shows working only while a handoff runs for the bot", () =>
  withService(
    Effect.gen(function* () {
      const service = yield* BotService.BotService;
      const store = yield* BotStore.BotStore;
      const from = yield* service.create({ name: "Lead" });
      const to = yield* service.create({ name: "Helper" });
      const handoff: BotHandoff = {
        id: BotHandoffId.make("bot-handoff:1"),
        fromBotId: from.id,
        toBotId: to.id,
        sourceThreadId: threadId("source"),
        targetThreadId: threadId("target"),
        prompt: "Please help",
        summary: null,
        status: "working",
        depth: 1,
        createdAt: at,
        updatedAt: at,
        completedAt: null,
      };
      yield* store.createHandoff(handoff);
      const helper = yield* service.getSummary({ id: to.id });
      assert.equal(helper?.activity, "working");
      assert.equal(helper?.activeThreadsCount, 1);
      assert.equal((yield* service.getSummary({ id: from.id }))?.activity, "idle");

      yield* store.updateHandoff({ ...handoff, status: "completed", completedAt: at });
      assert.equal((yield* service.getSummary({ id: to.id }))?.activity, "idle");

      // A blocked request still outranks running work.
      yield* store.createHandoff({ ...handoff, id: BotHandoffId.make("bot-handoff:2") });
      yield* store.upsertInboxItem(inboxItem(to.id, "approval", "permission_approval"));
      assert.equal((yield* service.getSummary({ id: to.id }))?.activity, "needs_approval");
    }),
  ),
);

it.effect("persists the global bot settings in the bots database", () =>
  withService(
    Effect.gen(function* () {
      const service = yield* BotService.BotService;
      assert.deepStrictEqual(yield* service.getSettings, { defaultModelSelection: null });
      const selection = {
        instanceId: ProviderInstanceId.make("codex"),
        model: "gpt-5",
        options: [{ id: "reasoningEffort", value: "high" }],
      };
      const saved = yield* service.updateSettings({ defaultModelSelection: selection });
      assert.deepStrictEqual(saved.defaultModelSelection, selection);
      assert.deepStrictEqual((yield* service.getSettings).defaultModelSelection, selection);
      yield* service.updateSettings({ defaultModelSelection: null });
      assert.deepStrictEqual(yield* service.getSettings, { defaultModelSelection: null });
    }),
  ),
);

it.effect("deletes linked scheduled tasks and schedule links when deleting a bot", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const directory = yield* fs.makeTempDirectoryScoped({ prefix: "t3-bot-delete-schedules-" });
    const platformLayer = Layer.mergeAll(NodeServices.layer, NodeCrypto.layer);
    const memoryLayer = BotMemoryService.layer.pipe(Layer.provideMerge(platformLayer));
    const configLayer = ServerConfig.ServerConfig.layerTest(
      process.cwd(),
      path.join(directory, "home"),
    ).pipe(Layer.provideMerge(platformLayer));
    const storeLayer = BotStore.layer.pipe(
      Layer.provide(BotDatabase.layerConfig),
      Layer.provide(configLayer),
    );
    const deletedTaskIds: Array<ScheduledTaskId> = [];
    const scheduledTaskLayer = Layer.mock(ScheduledTaskService.ScheduledTaskService)({
      delete: (input) => {
        deletedTaskIds.push(input.id);
        return Effect.succeed({ id: input.id });
      },
    });
    const serviceLayer = BotService.layer.pipe(
      Layer.provideMerge(Layer.mergeAll(storeLayer, memoryLayer, configLayer, scheduledTaskLayer)),
    );
    yield* Effect.gen(function* () {
      const service = yield* BotService.BotService;
      const store = yield* BotStore.BotStore;
      const alpha = yield* service.create({ name: "Alpha" });
      const beta = yield* service.create({ name: "Beta" });
      const alphaTask = ScheduledTaskId.make("task:alpha");
      const betaTask = ScheduledTaskId.make("task:beta");
      yield* store.setScheduleBotLink(alphaTask, alpha.id);
      yield* store.setScheduleBotLink(betaTask, beta.id);

      assert.isTrue(yield* service.delete({ id: alpha.id }));
      assert.deepStrictEqual(deletedTaskIds, [alphaTask]);
      assert.deepStrictEqual(
        (yield* store.listScheduleBotLinks()).map((link) => [link.scheduledTaskId, link.botId]),
        [[betaTask, beta.id]],
      );
    }).pipe(Effect.provide(serviceLayer));
  }).pipe(Effect.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)), Effect.scoped),
);

it.effect(
  "listSummaries runs a fixed number of SQL queries without decoding resolved inbox history",
  () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const directory = yield* fs.makeTempDirectoryScoped({ prefix: "t3-bot-summary-perf-" });
      const platformLayer = Layer.mergeAll(NodeServices.layer, NodeCrypto.layer);
      const memoryLayer = BotMemoryService.layer.pipe(Layer.provideMerge(platformLayer));
      const configLayer = ServerConfig.ServerConfig.layerTest(
        process.cwd(),
        path.join(directory, "home"),
      ).pipe(Layer.provideMerge(platformLayer));

      let sqlStatements = 0;
      const countingDbLayer = Layer.effect(
        BotDatabase.BotDatabase,
        Effect.map(BotDatabase.BotDatabase, (sql) => {
          const proxy = new Proxy(sql, {
            apply(target, thisArg, argArray) {
              sqlStatements += 1;
              return Reflect.apply(target, thisArg, argArray);
            },
          });
          return proxy as SqlClient.SqlClient;
        }),
      ).pipe(Layer.provide(BotDatabase.layerConfig), Layer.provide(configLayer));

      const storeLayer = BotStore.layer.pipe(
        Layer.provideMerge(countingDbLayer),
        Layer.provide(configLayer),
      );
      const serviceLayer = BotService.layer.pipe(
        Layer.provideMerge(Layer.mergeAll(storeLayer, memoryLayer, configLayer)),
      );

      yield* Effect.gen(function* () {
        const service = yield* BotService.BotService;
        const store = yield* BotStore.BotStore;
        const sql = yield* BotDatabase.BotDatabase;

        const alpha = yield* service.create({ name: "Alpha" });

        sqlStatements = 0;
        const oneBotSummaries = yield* service.listSummaries();
        const queriesForOneBot = sqlStatements;
        assert.equal(oneBotSummaries.length, 1);
        assert.equal(oneBotSummaries[0]?.activity, "idle");

        const extraBots = yield* Effect.forEach(["Beta", "Gamma", "Delta", "Epsilon"], (name) =>
          service.create({ name }),
        );
        const beta = extraBots[0]!;
        const gamma = extraBots[1]!;

        // Seed an older pending failure followed by a newer resolved completion on Alpha;
        // the newer completion must still clear Alpha's error state.
        yield* store.upsertInboxItem(
          inboxItem(alpha.id, "old-fail", "run_failed", {
            createdAt: "2026-01-01T00:00:00.000Z",
          }),
        );
        yield* store.upsertInboxItem(
          inboxItem(alpha.id, "newer-ok", "run_completed", {
            createdAt: "2026-01-02T00:00:00.000Z",
          }),
        );
        yield* store.updateInboxItemStatus(BotInboxItemId.make("bot-inbox:newer-ok"), "resolved");

        // Seed a pending latest failure on Beta.
        yield* store.upsertInboxItem(
          inboxItem(beta.id, "beta-fail", "run_failed", {
            createdAt: "2026-01-03T00:00:00.000Z",
          }),
        );

        // Seed an overlapping pending approval + working handoff on Gamma's same thread to verify deduplication.
        yield* store.upsertInboxItem(
          inboxItem(gamma.id, "gamma-approval", "permission_approval", {
            thread: threadId("shared"),
          }),
        );
        yield* store.createHandoff({
          id: BotHandoffId.make("bot-handoff:gamma-work"),
          fromBotId: alpha.id,
          toBotId: gamma.id,
          sourceThreadId: threadId("src"),
          targetThreadId: threadId("shared"),
          prompt: "Help",
          summary: null,
          status: "working",
          depth: 0,
          createdAt: at,
          updatedAt: at,
          completedAt: null,
        });

        // Insert resolved/dismissed historical rows with intentionally invalid payload_json
        // so any full-history row decoding in listSummaries would immediately fail.
        for (let index = 0; index < 30; index += 1) {
          const targetBot = [alpha, ...extraBots][index % 5]!;
          yield* sql`
            INSERT INTO bot_inbox_items (
              id, bot_id, kind, status, thread_id, runtime_request_id, run_id, handoff_id,
              payload_json, created_at, updated_at, resolved_at
            ) VALUES (
              ${`bot-inbox:history:${index}`}, ${targetBot.id}, ${"pr_update"}, ${"dismissed"},
              ${threadId(`hist-${index}`)}, ${null}, ${null}, ${null},
              ${"{not-valid-json"}, ${"2025-12-01T00:00:00.000Z"}, ${"2025-12-01T00:00:00.000Z"},
              ${"2025-12-01T00:00:00.000Z"}
            )
          `;
        }

        sqlStatements = 0;
        const fiveBotSummaries = yield* service.listSummaries();
        const queriesForFiveBots = sqlStatements;

        assert.equal(
          queriesForFiveBots,
          queriesForOneBot,
          `expected a fixed number of SQL queries regardless of bot count (1 bot=${queriesForOneBot}, 5 bots=${queriesForFiveBots})`,
        );

        const byId = new Map(fiveBotSummaries.map((summary) => [summary.id, summary]));
        assert.equal(byId.get(alpha.id)?.activity, "idle");
        assert.equal(byId.get(alpha.id)?.unreadCount, 1);
        assert.equal(byId.get(beta.id)?.activity, "error");
        assert.equal(byId.get(beta.id)?.unreadCount, 1);
        assert.equal(byId.get(gamma.id)?.activity, "needs_approval");
        assert.equal(byId.get(gamma.id)?.activeThreadsCount, 1);
        assert.equal(byId.get(gamma.id)?.pendingApprovalsCount, 1);
      }).pipe(Effect.provide(serviceLayer));
    }).pipe(Effect.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)), Effect.scoped),
);

it.effect(
  "deletes linked scheduled tasks in the production runtime layer when deleting a bot",
  () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const directory = yield* fs.makeTempDirectoryScoped({ prefix: "t3-bot-prod-delete-" });
      const platformLayer = Layer.mergeAll(NodeServices.layer, NodeCrypto.layer);
      const configLayer = ServerConfig.ServerConfig.layerTest(
        process.cwd(),
        path.join(directory, "home"),
      ).pipe(Layer.provideMerge(platformLayer));
      const productionLayer = RuntimeLayer.layerProduction.pipe(
        Layer.provide(
          Layer.mergeAll(
            ProjectStore.layer,
            ServerSettings.layerTest(),
            ManagedPolicy.layerTest(),
            ModelManifest.layerTest,
            McpSessionRegistryTestkit.layer,
            McpProviderSessions.layer,
            ServerSecretStore.layer,
            FetchHttpClient.layer,
            // Unused by bot deletion; only satisfy layerProduction's type requirements.
            Layer.mock(AnalyticsService.AnalyticsService)({}),
            Layer.mock(CheckpointStore.CheckpointStore)({}),
            Layer.mock(CloudManagedEndpointRuntime.CloudManagedEndpointRuntime)({}),
            Layer.mock(DeviceService.DeviceService)({}),
            Layer.mock(DocumentText.DocumentText)({}),
            Layer.mock(GitVcsDriver.GitVcsDriver)({}),
            Layer.mock(GitWorkflowService.GitWorkflowService)({}),
            Layer.mock(PreviewManager.PreviewManager)({}),
            Layer.mock(ProjectCloneTracker.ProjectCloneTracker)({}),
            Layer.mock(ProjectEnrichmentService.ProjectEnrichmentService)({}),
            Layer.mock(ProjectSetupScriptRunner.ProjectSetupScriptRunner)({}),
            Layer.mock(ProviderInstanceRegistry.ProviderInstanceRegistry)({}),
            Layer.mock(ProviderRegistry.ProviderRegistry)({}),
            Layer.mock(SecretResolver.SecretResolver)({}),
            Layer.mock(ServerEnvironment.ServerEnvironment)({}),
            Layer.mock(SourceControlProviderRegistry.SourceControlProviderRegistry)({
              resolveLink: () => Effect.die("unused"),
            }),
            Layer.mock(TaskFolders.TaskFolders)({}),
            Layer.mock(TerminalManager.TerminalManager)({}),
            Layer.mock(TextGeneration.TextGeneration)({}),
            Layer.mock(VcsStatusBroadcaster.VcsStatusBroadcaster)({
              streamBranchChanges: Stream.empty,
            }),
            Layer.succeed(WorkflowForge.WorkflowForge, WorkflowForge.unavailable),
            Layer.mock(WorkspacePaths.WorkspacePaths)({}),
            Layer.mock(WorktreeSetupTracker.WorktreeSetupTracker)({}),
          ),
        ),
        Layer.provide(SqlitePersistence.layerMemory),
        Layer.provide(configLayer),
      );
      yield* Effect.gen(function* () {
        const bots = yield* BotService.BotService;
        const scheduledTasks = yield* ScheduledTaskService.ScheduledTaskService;
        const alpha = yield* bots.create({ name: "Alpha" });
        const beta = yield* bots.create({ name: "Beta" });
        const routine = (id: string, title: string, managedByBotId: BotId) => ({
          id: ScheduledTaskId.make(id),
          title,
          prompt: `Run ${title}`,
          enabled: true,
          schedule: { type: "interval" as const, everyMs: 60_000 },
          projectId,
          threadId: null,
          managedByBotId,
          workspaceStrategy: { type: "root" as const },
          modelSelection: { instanceId: ProviderInstanceId.make("codex"), model: "gpt-5.4" },
          runtimeMode: "full-access" as const,
          interactionMode: "default" as const,
        });
        const { task: alphaTask } = yield* scheduledTasks.upsert(
          routine("task:prod-alpha", "Alpha routine", alpha.id),
        );
        const { task: betaTask } = yield* scheduledTasks.upsert(
          routine("task:prod-beta", "Beta routine", beta.id),
        );

        assert.deepStrictEqual(
          (yield* scheduledTasks.list()).tasks.map((task) => task.id),
          [alphaTask.id, betaTask.id],
        );
        assert.isTrue(yield* bots.delete({ id: alpha.id }));
        assert.deepStrictEqual(
          (yield* scheduledTasks.list()).tasks.map((task) => task.id),
          [betaTask.id],
        );
      }).pipe(Effect.provide(productionLayer));
    }).pipe(Effect.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)), Effect.scoped),
);
