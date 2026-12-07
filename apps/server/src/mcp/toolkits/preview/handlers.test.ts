import { describe, expect, it } from "@effect/vitest";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import {
  BotId,
  EnvironmentId,
  PREVIEW_AUTOMATION_SERVER_OPERATIONS,
  PreviewTabId,
  ProviderInstanceId,
  ThreadId,
  type PreviewAutomationRequest,
} from "@t3tools/contracts";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import { flow } from "effect/Function";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Stream from "effect/Stream";

import {
  createPendingAttachmentId,
  parseThreadSegmentFromAttachmentId,
} from "../../../attachmentStore.ts";
import * as AgyDatabase from "../../../agy/AgyDatabase.ts";
import * as AgyBotProfileService from "../../../agy/bots/AgyBotProfileService.ts";
import * as AgySwarm from "../../../agy/swarm/AgySwarm.ts";
import * as BotService from "../../../bots/BotService.ts";
import * as ServerConfig from "../../../config.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";
import * as McpToolAccess from "../../McpToolAccess.ts";
import { liveThreadsLayer } from "../../McpToolAccess.testkit.ts";
import * as PreviewAutomationBroker from "../../PreviewAutomationBroker.ts";
import { claimPreviewRecording, layerStandard } from "./handlers.ts";
import { PreviewStandardToolkit } from "./tools.ts";

const withPreviewScope = flow(
  Effect.provideService(McpInvocationContext.McpInvocationContext, {
    environmentId: EnvironmentId.make("environment-1"),
    requestNamespace: "provider-session-1",
    thread: {
      threadId: ThreadId.make("thread-1"),
      providerSessionId: "provider-session-1",
      providerInstanceId: ProviderInstanceId.make("codex"),
    },
    client: undefined,
    capabilities: new Set(["preview"] as const),
    issuedAt: 1,
  }),
  Effect.provide(
    Layer.mergeAll(
      PreviewAutomationBroker.layer,
      liveThreadsLayer,
      ServerConfig.layerTest(process.cwd(), { prefix: "t3-preview-handler-" }),
    ).pipe(Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer))),
  ),
);

it.effect("preview_open navigates the opened tab to a dev server in one tool call", () =>
  Effect.gen(function* () {
    const scope = yield* McpInvocationContext.McpInvocationContext;
    const broker = yield* PreviewAutomationBroker.PreviewAutomationBroker;
    const connected = yield* Deferred.make<void>();
    const tabId = PreviewTabId.make("opened-tab");
    const target = {
      kind: "environment-port" as const,
      port: 3000,
      path: "/settings?tab=account",
    };
    const requests: PreviewAutomationRequest[] = [];
    const status = {
      available: true,
      visible: false,
      tabId,
      url: "http://localhost:3000/settings?tab=account",
      title: "Settings",
      loading: false,
    };
    const events = yield* broker.connect({
      clientId: "client-1",
      environmentId: scope.environmentId,
    });
    yield* Stream.runForEach(events, (event) => {
      if (event.type === "connected") return Deferred.succeed(connected, undefined);
      requests.push(event.request);
      return broker.respond({
        clientId: "client-1",
        connectionId: event.connectionId,
        requestId: event.request.requestId,
        ok: true,
        result: event.request.operation === "open" ? { ...status, url: "about:blank" } : status,
      });
    }).pipe(Effect.forkScoped);
    yield* Deferred.await(connected);
    const toolkit = yield* PreviewStandardToolkit.pipe(
      Effect.provide(McpToolAccess.HandlersLayer.layer(layerStandard)),
    );
    const results = yield* toolkit
      .handle("preview_open", {
        url: "http://localhost:3000",
        target,
        open: false,
        reuseExistingTab: false,
      })
      .pipe(Stream.unwrap, Stream.runCollect);
    expect(results.at(-1)?.result).toEqual(status);
    expect(requests.map(({ operation, input }) => ({ operation, input }))).toEqual([
      { operation: "open", input: { open: false, show: false, reuseExistingTab: false } },
      { operation: "navigate", input: { target } },
    ]);
    expect(requests[1]?.tabId).toBe(tabId);
    expect(requests[1]?.tabIdExplicit).toBe(true);
  }).pipe(withPreviewScope),
);

it.effect(
  "preview_open defaults profileId to the calling bot's browserProfileId unless ephemeral is true",
  () =>
    Effect.gen(function* () {
      const scope = yield* McpInvocationContext.McpInvocationContext;
      const broker = yield* PreviewAutomationBroker.PreviewAutomationBroker;
      const connected = yield* Deferred.make<void>();
      const tabId = PreviewTabId.make("bot-tab");
      const requests: PreviewAutomationRequest[] = [];
      const status = {
        available: true,
        visible: false,
        tabId,
        url: "about:blank",
        title: "Blank",
        loading: false,
      };
      const events = yield* broker.connect({
        clientId: "client-bot-profile",
        environmentId: scope.environmentId,
      });
      yield* Stream.runForEach(events, (event) => {
        if (event.type === "connected") return Deferred.succeed(connected, undefined);
        requests.push(event.request);
        return broker.respond({
          clientId: "client-bot-profile",
          connectionId: event.connectionId,
          requestId: event.request.requestId,
          ok: true,
          result: status,
        });
      }).pipe(Effect.forkScoped);
      yield* Deferred.await(connected);
      const botLayer = Layer.mock(BotService.BotService)({
        threadOwner: () =>
          Effect.succeed({
            id: BotId.make("bot:browser"),
            name: "Scout",
            handle: "scout",
            rolePrompt: "You are Scout.",
            identityHash: "a".repeat(64),
            avatar: { kind: "monogram", value: "SC", color: "blue" },
            preferredModelSelection: null,
            defaultRuntimeMode: null,
            assignedProjectIds: [],
            skillNames: [],
            connectedAppIds: [],
            browserProfileId: "profile:scout",
            mainThreadId: ThreadId.make("thread-1"),
            memoryRoot: "/tmp/scout",
            createdAt: "2026-01-01T00:00:00.000Z",
            updatedAt: "2026-01-01T00:00:00.000Z",
            archivedAt: null,
          }),
      });
      const toolkit = yield* PreviewStandardToolkit.pipe(
        Effect.provide(
          McpToolAccess.HandlersLayer.layer(layerStandard).pipe(Layer.provide(botLayer)),
        ),
      );
      yield* toolkit.handle("preview_open", { open: false }).pipe(Stream.unwrap, Stream.runCollect);
      yield* toolkit
        .handle("preview_open", { open: false, ephemeral: true })
        .pipe(Stream.unwrap, Stream.runCollect);
      expect(requests.map(({ operation, input }) => ({ operation, input }))).toEqual([
        {
          operation: "open",
          input: { open: false, show: false, reuseExistingTab: true, profileId: "profile:scout" },
        },
        {
          operation: "open",
          input: { open: false, show: false, reuseExistingTab: true, ephemeral: true },
        },
      ]);
    }).pipe(withPreviewScope),
);

it.effect("new preview tools forward to their server operations", () =>
  Effect.gen(function* () {
    const scope = yield* McpInvocationContext.McpInvocationContext;
    const broker = yield* PreviewAutomationBroker.PreviewAutomationBroker;
    const connected = yield* Deferred.make<void>();
    const tabId = PreviewTabId.make("target-tab");
    const requests: PreviewAutomationRequest[] = [];
    const events = yield* broker.connect({
      clientId: "client-new-tools",
      environmentId: scope.environmentId,
      supportedOperations: [...PREVIEW_AUTOMATION_SERVER_OPERATIONS],
    });
    yield* Stream.runForEach(events, (event) => {
      if (event.type === "connected") return Deferred.succeed(connected, undefined);
      requests.push(event.request);
      const result =
        event.request.operation === "profileCreate"
          ? { profile: { id: "profile-agent", name: "Agent" }, profiles: [] }
          : event.request.operation === "downloads"
            ? { downloads: [] }
            : event.request.operation === "consoleLogs"
              ? { consoleEntries: [] }
              : event.request.operation === "networkLogs"
                ? { networkEntries: [] }
                : event.request.operation === "workflowStop"
                  ? {
                      steps: [],
                      startedAt: "2026-01-01T00:00:00.000Z",
                      stoppedAt: "2026-01-01T00:00:01.000Z",
                      startUrl: "https://example.com",
                      markdown: "# Browser workflow\n",
                    }
                  : {
                      available: true,
                      visible: false,
                      tabId,
                      url: "https://example.com",
                      title: "Example",
                      loading: false,
                    };
      return broker.respond({
        clientId: "client-new-tools",
        connectionId: event.connectionId,
        requestId: event.request.requestId,
        ok: true,
        result,
      });
    }).pipe(Effect.forkScoped);
    yield* Deferred.await(connected);
    const toolkit = yield* PreviewStandardToolkit.pipe(
      Effect.provide(McpToolAccess.HandlersLayer.layer(layerStandard)),
    );
    const invokeTool = <Name extends keyof typeof PreviewStandardToolkit.tools>(
      name: Name,
      input: Parameters<typeof toolkit.handle<Name>>[1],
    ) => toolkit.handle(name, input).pipe(Stream.unwrap, Stream.runCollect);

    yield* invokeTool("preview_profile_create", { name: "Agent" });
    yield* invokeTool("preview_history", {
      tabId,
      action: "reload",
      hardReload: true,
      readiness: "none",
    });
    yield* invokeTool("preview_downloads", { tabId, limit: 5 });
    yield* invokeTool("preview_console_logs", { tabId, level: "error" });
    yield* invokeTool("preview_network_logs", { tabId, failedOnly: true });
    yield* invokeTool("preview_workflow_stop", { tabId });

    expect(
      requests.map(({ operation, input, tabId: target }) => ({ operation, input, target })),
    ).toEqual([
      { operation: "profileCreate", input: { name: "Agent" }, target: undefined },
      {
        operation: "reload",
        input: { hardReload: true, readiness: "none" },
        target: tabId,
      },
      { operation: "downloads", input: { limit: 5 }, target: tabId },
      { operation: "consoleLogs", input: { level: "error" }, target: tabId },
      { operation: "networkLogs", input: { failedOnly: true }, target: tabId },
      { operation: "workflowStop", input: {}, target: tabId },
    ]);
    expect(requests.slice(1).every((request) => request.tabIdExplicit === true)).toBe(true);
  }).pipe(withPreviewScope),
);
describe("claimPreviewRecording", () => {
  it.effect("overlapping and repeated claims return the same retained recording", () =>
    Effect.gen(function* () {
      const config = yield* ServerConfig.ServerConfig;
      const fileSystem = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const uploadedAttachmentId = createPendingAttachmentId(".webm");
      const pendingPath = path.join(config.attachmentsDir, `${uploadedAttachmentId}.webm`);
      yield* fileSystem.makeDirectory(config.attachmentsDir, { recursive: true });
      yield* fileSystem.writeFileString(pendingPath, "video!");
      const response = {
        id: "desktop-recording",
        tabId: "tab-1",
        path: "/desktop/recording.webm",
        mimeType: "video/webm",
        sizeBytes: 6,
        createdAt: "2026-09-07T00:00:00.000Z",
        uploadedAttachmentId,
      };
      const claim = claimPreviewRecording(ThreadId.make("thread-1"), response);
      const [first, second] = yield* Effect.all([claim, claim], { concurrency: "unbounded" });
      expect(first).toEqual(second);
      expect(yield* claim).toEqual(first);
      expect(yield* fileSystem.readFileString(first.path)).toBe("video!");
      expect(yield* fileSystem.exists(pendingPath)).toBe(false);
      const wrongThread = yield* claimPreviewRecording(ThreadId.make("thread-2"), response).pipe(
        Effect.result,
      );
      expect(wrongThread._tag).toBe("Failure");
      const wrongPath = yield* claimPreviewRecording(ThreadId.make("thread-1"), {
        ...response,
        uploadedAttachmentId: `../${uploadedAttachmentId}`,
      }).pipe(Effect.result);
      expect(wrongPath._tag).toBe("Failure");
    }).pipe(
      Effect.provide(
        ServerConfig.layerTest(process.cwd(), { prefix: "t3-preview-recording-" }).pipe(
          Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
        ),
      ),
    ),
  );

  it.effect.each([5])(
    "claims only a complete uploaded recording (reported bytes: %s)",
    (sizeBytes) =>
      Effect.gen(function* () {
        const config = yield* ServerConfig.ServerConfig;
        const fileSystem = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const uploadedAttachmentId = createPendingAttachmentId(".webm");
        const pendingPath = path.join(config.attachmentsDir, `${uploadedAttachmentId}.webm`);
        yield* fileSystem.makeDirectory(config.attachmentsDir, { recursive: true });
        yield* fileSystem.writeFileString(pendingPath, "video!");
        const response = {
          id: "desktop-recording",
          tabId: "tab-1",
          path: "/desktop/recording.webm",
          mimeType: "video/webm",
          sizeBytes,
          createdAt: "2026-09-07T00:00:00.000Z",
          uploadedAttachmentId,
        };
        const result = yield* claimPreviewRecording(ThreadId.make("thread-1"), response).pipe(
          Effect.result,
        );
        if (sizeBytes === 6) {
          expect(result._tag).toBe("Success");
          if (result._tag !== "Success") return;
          expect(result.success.path).not.toBe(response.path);
          expect(parseThreadSegmentFromAttachmentId(result.success.id)).toBe("thread-1");
          expect(yield* fileSystem.readFileString(result.success.path)).toBe("video!");
          expect(yield* fileSystem.exists(pendingPath)).toBe(false);
        } else {
          expect(result._tag).toBe("Failure");
          if (result._tag !== "Failure") return;
          expect(result.failure._tag).toBe("PreviewAutomationRecordingTransferError");
          expect(yield* fileSystem.exists(pendingPath)).toBe(true);
        }
      }).pipe(
        Effect.provide(
          ServerConfig.layerTest(process.cwd(), { prefix: "t3-preview-recording-" }).pipe(
            Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
          ),
        ),
      ),
  );

  it.effect(
    "enforces browser_submit approval for chained Playwright locators and bot swarm worker threads",
    () =>
      Effect.gen(function* () {
        const scope = yield* McpInvocationContext.McpInvocationContext;
        const broker = yield* PreviewAutomationBroker.PreviewAutomationBroker;
        const connected = yield* Deferred.make<void>();
        const tabId = PreviewTabId.make("tab-submit-guard");
        const requests: PreviewAutomationRequest[] = [];
        const events = yield* broker.connect({
          clientId: "client-submit-guard",
          environmentId: scope.environmentId,
          supportedOperations: [...PREVIEW_AUTOMATION_SERVER_OPERATIONS],
        });
        yield* Stream.runForEach(events, (event) => {
          if (event.type === "connected") return Deferred.succeed(connected, undefined);
          requests.push(event.request);
          return broker.respond({
            clientId: "client-submit-guard",
            connectionId: event.connectionId,
            requestId: event.request.requestId,
            ok: true,
            result: {
              available: true,
              visible: false,
              tabId,
              url: "https://example.com",
              title: "Example",
              loading: false,
            },
          });
        }).pipe(Effect.forkScoped);
        yield* Deferred.await(connected);

        const botId = BotId.make("bot:guarded");
        const coordThreadId = ThreadId.make("thread-coord");
        const dbWorkerThreadId = ThreadId.make("thread-worker-db");
        const liveWorkerThreadId = ThreadId.make("thread-worker-live");
        const guardedBot = {
          id: botId,
          name: "Guarded",
          handle: "guarded",
          rolePrompt: "Guarded bot.",
          identityHash: "b".repeat(64),
          avatar: { kind: "monogram" as const, value: "GD", color: "blue" },
          preferredModelSelection: null,
          defaultRuntimeMode: null,
          assignedProjectIds: [],
          skillNames: [],
          connectedAppIds: [],
          browserProfileId: null,
          mainThreadId: coordThreadId,
          memoryRoot: "/tmp/guarded",
          createdAt: "2026-01-01T00:00:00.000Z",
          updatedAt: "2026-01-01T00:00:00.000Z",
          archivedAt: null,
        };

        const profileLayer = Layer.mock(AgyBotProfileService.AgyBotProfileService)({
          getRequireApprovalFor: (id) =>
            Effect.succeed(id === botId ? (["browser_submit"] as const) : ([] as const)),
        });
        const botLayer = Layer.mock(BotService.BotService)({
          threadOwner: (tid) =>
            Effect.succeed(
              tid === scope.thread?.threadId || tid === coordThreadId ? guardedBot : null,
            ),
          get: ({ id }) => Effect.succeed(id === botId ? guardedBot : null),
        });

        // 1. Direct bot thread: chained/internal/unknown locators MUST require approval; plain benign role locator succeeds.
        const directToolkit = yield* PreviewStandardToolkit.pipe(
          Effect.provide(
            McpToolAccess.HandlersLayer.layer(layerStandard).pipe(
              Layer.provide(Layer.mergeAll(botLayer, profileLayer)),
            ),
          ),
        );
        for (const locator of [
          'role=main >> role=button[name="OK"]',
          "role=document >> css=button#wire-funds",
          "role=region >> internal:role=button",
          "css=button#wire-funds",
          "aria-ref=e12",
        ]) {
          const err = yield* directToolkit
            .handle("preview_act", { action: "click", locator })
            .pipe(Stream.unwrap, Stream.runCollect, Effect.flip);
          expect(err).toMatchObject({
            code: "capability_denied",
          });
        }
        for (const key of [
          "Control+Enter",
          "Meta+Enter",
          "Shift+Enter",
          "Alt+Enter",
          "ControlOrMeta+Enter",
          "Control+NumpadEnter",
          "Shift+Space",
          "Pause+\r+Pause",
          "Pause+\n+Pause",
          "Control+\r+Control",
          "Shift+\n+Shift",
          "CapsLock+\r+CapsLock",
        ]) {
          const err = yield* directToolkit
            .handle("preview_act", { action: "press", key })
            .pipe(Stream.unwrap, Stream.runCollect, Effect.flip);
          expect(err).toMatchObject({ code: "capability_denied" });
        }
        const newlineTypeErr = yield* directToolkit
          .handle("preview_act", { action: "type", text: "hello\r" })
          .pipe(Stream.unwrap, Stream.runCollect, Effect.flip);
        expect(newlineTypeErr).toMatchObject({ code: "capability_denied" });
        const dragErr = yield* directToolkit
          .handle("preview_act", {
            action: "drag",
            source: 'role=button[name="Submit Payment"]',
            target: 'role=button[name="Submit Payment"]',
          })
          .pipe(Stream.unwrap, Stream.runCollect, Effect.flip);
        expect(dragErr).toMatchObject({ code: "capability_denied" });
        expect(requests).toHaveLength(0);

        yield* directToolkit
          .handle("preview_act", { action: "click", locator: 'role=textbox[name="Email"]' })
          .pipe(Stream.unwrap, Stream.runCollect);
        expect(requests.filter((request) => request.operation !== "status")).toHaveLength(1);

        // 2. Recruited bot swarm worker (via agy_swarm_bot_threads.bot_id) MUST NOT bypass browser_submit!
        const dbLayer = AgyDatabase.layerMemory.pipe(Layer.provide(NodeServices.layer));
        yield* Effect.gen(function* () {
          const db = yield* AgyDatabase.AgyDatabase;
          yield* db.sql`
            INSERT INTO agy_swarm_bot_threads (
              thread_id, swarm_id, member_name, bot_id, read_only, created_at
            ) VALUES (
              ${dbWorkerThreadId}, 'swarm:1', 'worker-db', ${botId}, 0, '2026-01-01T00:00:00.000Z'
            )
          `;
          const dbWorkerBotLayer = Layer.mock(BotService.BotService)({
            threadOwner: () => Effect.succeed(null),
            get: ({ id }) => Effect.succeed(id === botId ? guardedBot : null),
          });
          const workerScope = {
            ...scope,
            thread: { ...scope.thread!, threadId: dbWorkerThreadId },
          };
          const dbWorkerToolkit = yield* PreviewStandardToolkit.pipe(
            Effect.provide(
              McpToolAccess.HandlersLayer.layer(layerStandard).pipe(
                Layer.provide(
                  Layer.mergeAll(
                    dbWorkerBotLayer,
                    profileLayer,
                    Layer.succeed(AgyDatabase.AgyDatabase, db),
                    Layer.succeed(McpInvocationContext.McpInvocationContext, workerScope),
                  ),
                ),
              ),
            ),
          );
          const evalErr = yield* dbWorkerToolkit
            .handle("preview_evaluate", { expression: "document.forms[0].submit()" })
            .pipe(
              Stream.unwrap,
              Stream.runCollect,
              Effect.flip,
              Effect.provideService(McpInvocationContext.McpInvocationContext, workerScope),
            );
          expect(evalErr).toMatchObject({ code: "capability_denied" });
          const chainedErr = yield* dbWorkerToolkit
            .handle("preview_act", {
              action: "click",
              locator: 'role=main >> role=button[name="OK"]',
            })
            .pipe(
              Stream.unwrap,
              Stream.runCollect,
              Effect.flip,
              Effect.provideService(McpInvocationContext.McpInvocationContext, workerScope),
            );
          expect(chainedErr).toMatchObject({ code: "capability_denied" });
          const workerChordErr = yield* dbWorkerToolkit
            .handle("preview_act", { action: "press", key: "Control+Enter" })
            .pipe(
              Stream.unwrap,
              Stream.runCollect,
              Effect.flip,
              Effect.provideService(McpInvocationContext.McpInvocationContext, workerScope),
            );
          expect(workerChordErr).toMatchObject({ code: "capability_denied" });
          const workerDragErr = yield* dbWorkerToolkit
            .handle("preview_act", {
              action: "drag",
              source: 'css=button[type="submit"]',
              target: 'css=button[type="submit"]',
            })
            .pipe(
              Stream.unwrap,
              Stream.runCollect,
              Effect.flip,
              Effect.provideService(McpInvocationContext.McpInvocationContext, workerScope),
            );
          expect(workerDragErr).toMatchObject({ code: "capability_denied" });
        }).pipe(Effect.provide(dbLayer));

        // 3. Ephemeral swarm worker (via AgySwarm.memberForThread -> coordinatorThreadId) MUST NOT bypass browser_submit!
        const liveWorkerScope = {
          ...scope,
          thread: { ...scope.thread!, threadId: liveWorkerThreadId },
        };
        const liveWorkerBotLayer = Layer.mock(BotService.BotService)({
          threadOwner: (tid) => Effect.succeed(tid === coordThreadId ? guardedBot : null),
          get: () => Effect.succeed(null),
        });
        const swarmLayer = Layer.mock(AgySwarm.AgySwarm)({
          memberForThread: (tid) =>
            Effect.succeed(
              tid === liveWorkerThreadId
                ? {
                    swarmId: "swarm:live",
                    memberName: "worker-live",
                    role: "worker" as const,
                    coordinatorThreadId: coordThreadId,
                    readOnly: false,
                  }
                : null,
            ),
        });
        const liveWorkerToolkit = yield* PreviewStandardToolkit.pipe(
          Effect.provide(
            McpToolAccess.HandlersLayer.layer(layerStandard).pipe(
              Layer.provide(
                Layer.mergeAll(
                  liveWorkerBotLayer,
                  profileLayer,
                  swarmLayer,
                  Layer.succeed(McpInvocationContext.McpInvocationContext, liveWorkerScope),
                ),
              ),
            ),
          ),
        );
        const liveEvalErr = yield* liveWorkerToolkit
          .handle("preview_evaluate", { expression: "1 + 1" })
          .pipe(
            Stream.unwrap,
            Stream.runCollect,
            Effect.flip,
            Effect.provideService(McpInvocationContext.McpInvocationContext, liveWorkerScope),
          );
        expect(liveEvalErr).toMatchObject({ code: "capability_denied" });
        expect(requests.filter((request) => request.operation !== "status")).toHaveLength(1);
      }).pipe(withPreviewScope),
  );
});
