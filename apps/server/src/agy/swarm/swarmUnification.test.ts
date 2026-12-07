import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it } from "@effect/vitest";
import {
  BotHandle,
  BotId,
  EnvironmentId,
  MessageId,
  ProjectId,
  ProviderInstanceId,
  RunId,
  ThreadId,
  type BotRecord,
  type ModelSelection,
  type OrchestrationV2ConversationMessage,
  type OrchestrationV2DomainEvent,
  type OrchestrationV2StoredEvent,
  type OrchestrationV2ThreadShell,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as PubSub from "effect/PubSub";
import * as Stream from "effect/Stream";

import * as ServerConfig from "../../config.ts";
import * as BotConnectedAppsService from "../../bots/BotConnectedAppsService.ts";
import * as BotMemoryService from "../../bots/BotMemoryService.ts";
import * as BotService from "../../bots/BotService.ts";
import * as BotStore from "../../bots/BotStore.ts";
import { makeBotTurnContext } from "../../bots/BotTurnContext.ts";
import * as GitWorkflowService from "../../git/GitWorkflowService.ts";
import * as McpInvocationContext from "../../mcp/McpInvocationContext.ts";
import * as McpToolAccess from "../../mcp/McpToolAccess.ts";
import * as SwarmHandlers from "../../mcp/toolkits/swarm/handlers.ts";
import { SwarmToolkit } from "../../mcp/toolkits/swarm/tools.ts";
import * as EventSink from "../../orchestration-v2/EventSink.ts";
import * as ProjectionStore from "../../orchestration-v2/ProjectionStore.ts";
import * as ThreadLaunchService from "../../orchestration-v2/ThreadLaunchService.ts";
import * as ThreadManagementService from "../../orchestration-v2/ThreadManagementService.ts";
import * as ServerBrowser from "../../preview/ServerBrowser.ts";
import * as ProjectService from "../../project/ProjectService.ts";
import * as ProviderRegistry from "../../provider/ProviderRegistry.ts";
import * as AgyBotThreadRegistry from "../AgyBotThreadRegistry.ts";
import * as AgyDatabase from "../AgyDatabase.ts";
import * as AgyBotAuditService from "../bots/AgyBotAuditService.ts";
import * as AgyBotProfileService from "../bots/AgyBotProfileService.ts";
import * as AgyBotStructuredMemoryService from "../bots/AgyBotStructuredMemoryService.ts";
import * as AgyBotTriggerEngine from "../bots/AgyBotTriggerEngine.ts";
import * as AgyPlaybookVersionService from "../bots/AgyPlaybookVersionService.ts";
import * as AgyNeedsYouService from "../needsYou/AgyNeedsYouService.ts";
import * as AgySwarm from "./AgySwarm.ts";
import { loadConsolidationProposalById } from "./swarmConsolidationCore.ts";
import * as AgySwarmUnificationService from "./swarmUnification.ts";

const NOW = "2026-12-07T14:00:00.000Z";
const NOW_UTC = DateTime.makeUnsafe(NOW);
const PROJECT_ID = ProjectId.make("project:m5-unify");
const INSTANCE_ID = ProviderInstanceId.make("claudeAgent");
const DEFAULT_MODEL: ModelSelection = {
  instanceId: INSTANCE_ID,
  model: "claude-opus-4-6",
};
const SCOUT_MODEL: ModelSelection = {
  instanceId: ProviderInstanceId.make("codex"),
  model: "gpt-5.4",
};

const ADA_ID = BotId.make("bot:ada-m5");
const SCOUT_ID = BotId.make("bot:scout-m5");
const ARCHIVED_ID = BotId.make("bot:archived-m5");
const ADA_THREAD_ID = ThreadId.make("thread:ada-source");

function makeBot(
  overrides: Partial<BotRecord> & { readonly id: BotId; readonly handle: string },
): BotRecord {
  return {
    id: overrides.id,
    name: overrides.name ?? overrides.handle,
    handle: BotHandle.make(overrides.handle),
    rolePrompt: overrides.rolePrompt ?? `You are ${overrides.handle}.`,
    identityHash: "a".repeat(64),
    avatar: overrides.avatar ?? { kind: "monogram", value: "AD", color: "#2563eb" },
    preferredModelSelection: overrides.preferredModelSelection ?? DEFAULT_MODEL,
    defaultRuntimeMode: overrides.defaultRuntimeMode ?? "full-access",
    assignedProjectIds: overrides.assignedProjectIds ?? [PROJECT_ID],
    skillNames: [],
    connectedAppIds: overrides.connectedAppIds ?? ["github"],
    ...(overrides.connectedAppScopes === undefined
      ? {}
      : { connectedAppScopes: overrides.connectedAppScopes }),
    ...(overrides.bee === undefined ? {} : { bee: overrides.bee }),
    browserProfileId: overrides.browserProfileId ?? null,
    mainThreadId: overrides.mainThreadId ?? null,
    memoryRoot: overrides.memoryRoot ?? `/tmp/${overrides.handle}`,
    createdAt: NOW,
    updatedAt: NOW,
    archivedAt: overrides.archivedAt ?? null,
  };
}

function makeShell(
  id: ThreadId,
  overrides: Partial<OrchestrationV2ThreadShell> = {},
): OrchestrationV2ThreadShell {
  return {
    id,
    projectId: PROJECT_ID,
    title: id,
    providerInstanceId: INSTANCE_ID,
    modelSelection: DEFAULT_MODEL,
    runtimeMode: "full-access",
    interactionMode: "default",
    linkOrigin: null,
    branch: null,
    worktreePath: null,
    linkedPullRequest: null,
    branchPullRequest: null,
    activeProviderThreadId: null,
    lineage: { parentThreadId: null, relationshipToParent: null, rootThreadId: id },
    forkedFrom: null,
    createdAt: NOW_UTC,
    updatedAt: NOW_UTC,
    archivedAt: null,
    settledOverride: null,
    settledAt: null,
    lastVisitedAt: null,
    deletedAt: null,
    status: "completed",
    activeRunId: null,
    latestRunId: null,
    latestRunCompletedAt: null,
    latestVisibleMessage: null,
    visibleItemCount: 0,
    pendingRuntimeRequest: null,
    lastError: null,
    activityRunId: null,
    activityRunStatus: null,
    queuedRunCount: 0,
    unseenSince: null,
    ...overrides,
  } as unknown as OrchestrationV2ThreadShell;
}

const makeHarness = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const stateDir = yield* fs.makeTempDirectoryScoped({ prefix: "agy-m5-unify-" });
  const adaMemoryRoot = path.join(stateDir, "bots", "ada");
  const scoutMemoryRoot = path.join(stateDir, "bots", "scout");
  yield* fs.makeDirectory(adaMemoryRoot, { recursive: true });
  yield* fs.makeDirectory(scoutMemoryRoot, { recursive: true });

  const adaBot = makeBot({
    id: ADA_ID,
    name: "Ada Architect",
    handle: "ada",
    mainThreadId: ADA_THREAD_ID,
    memoryRoot: adaMemoryRoot,
    connectedAppIds: ["github"],
    connectedAppScopes: { github: "write" },
    bee: { archetype: "queen", wingTint: "honey" },
  });
  const scoutBot = makeBot({
    id: SCOUT_ID,
    name: "Scout Auditor",
    handle: "scout",
    preferredModelSelection: SCOUT_MODEL,
    memoryRoot: scoutMemoryRoot,
    connectedAppIds: ["github"],
    connectedAppScopes: { github: "write" },
    bee: { archetype: "scout", wingTint: "mint" },
  });
  const archivedBot = makeBot({
    id: ARCHIVED_ID,
    name: "Old Bot",
    handle: "old",
    archivedAt: NOW,
  });

  const botsMap = new Map<BotId, BotRecord>([
    [adaBot.id, adaBot],
    [scoutBot.id, scoutBot],
    [archivedBot.id, archivedBot],
  ]);

  const shells = new Map<ThreadId, OrchestrationV2ThreadShell>([
    [ADA_THREAD_ID, makeShell(ADA_THREAD_ID, { title: "Ada main chat" })],
  ]);
  const messagesByThread = new Map<ThreadId, ReadonlyArray<OrchestrationV2ConversationMessage>>([
    [
      ADA_THREAD_ID,
      [
        {
          id: MessageId.make("msg:1"),
          role: "user",
          text: "Audit the authentication boundary across server and MCP toolkits.",
          createdAt: DateTime.makeUnsafe("2026-12-07T13:55:00.000Z"),
          attachments: [],
        } as unknown as OrchestrationV2ConversationMessage,
        {
          id: MessageId.make("msg:2"),
          role: "assistant",
          text: "I found two handlers that need strict read-only checks; escalating to a specialist swarm.",
          createdAt: DateTime.makeUnsafe("2026-12-07T13:56:00.000Z"),
          attachments: [],
        } as unknown as OrchestrationV2ConversationMessage,
      ],
    ],
  ]);

  const sent: Array<{
    readonly threadId: ThreadId;
    readonly text: string;
    readonly senderThreadId?: ThreadId | undefined;
  }> = [];
  const dispatched: Array<{
    readonly type?: string | undefined;
    readonly threadId?: ThreadId | undefined;
    readonly text?: string | undefined;
  }> = [];
  const triggerDispatched = yield* Deferred.make<void>();
  const launched: Array<{
    readonly threadId: ThreadId;
    readonly title: string;
    readonly runtimeMode: string;
    readonly interactionMode?: string | undefined;
    readonly linkOrigin?: OrchestrationV2ThreadShell["linkOrigin"] | undefined;
    readonly createdBy?: string | undefined;
    readonly creationSource?: string | undefined;
    readonly modelSelection: ModelSelection;
    readonly text: string;
  }> = [];
  let launchCounter = 0;

  const domainEvents = yield* PubSub.unbounded<OrchestrationV2DomainEvent>();
  const storedEvents = yield* PubSub.unbounded<OrchestrationV2StoredEvent>();

  const platformLayer = Layer.mergeAll(NodeServices.layer, NodeCrypto.layer);
  const configLayer = ServerConfig.ServerConfig.layerTest(
    process.cwd(),
    path.join(stateDir, "home"),
  ).pipe(Layer.provideMerge(platformLayer));
  const dbLayer = AgyDatabase.layerMemory.pipe(Layer.provide(platformLayer));
  const registryLayer = AgyBotThreadRegistry.layer.pipe(Layer.provide(dbLayer));
  const profilesLayer = AgyBotProfileService.layer.pipe(Layer.provide(dbLayer));
  const auditLayer = AgyBotAuditService.layer.pipe(
    Layer.provide(Layer.merge(dbLayer, platformLayer)),
  );
  const structuredMemoryLayer = AgyBotStructuredMemoryService.layer.pipe(
    Layer.provide(Layer.merge(dbLayer, platformLayer)),
  );
  const botMemoryLayer = BotMemoryService.layer.pipe(Layer.provide(platformLayer));
  const botStoreLayer = Layer.succeed(BotStore.BotStore, {
    getBot: (id: BotId) => Effect.succeed(botsMap.get(id) ?? null),
    listBots: () => Effect.succeed([...botsMap.values()]),
  } as unknown as BotStore.BotStore["Service"]);
  const playbookVersionsLayer = AgyPlaybookVersionService.layer.pipe(
    Layer.provide(Layer.mergeAll(dbLayer, botMemoryLayer, botStoreLayer, platformLayer)),
  );

  const botServiceLayer = Layer.effect(
    BotService.BotService,
    Effect.gen(function* () {
      const registry = yield* AgyBotThreadRegistry.AgyBotThreadRegistry;
      return {
        get: ({ id }: { readonly id: BotId }) => Effect.succeed(botsMap.get(id) ?? null),
        list: () =>
          Effect.succeed([...botsMap.values()].filter((record) => record.archivedAt === null)),
        threadOwner: (tid: ThreadId) =>
          Effect.gen(function* () {
            for (const bot of botsMap.values()) {
              if (bot.mainThreadId === tid) return bot;
            }
            const binding = yield* registry.getBinding(tid).pipe(Effect.orElseSucceed(() => null));
            if (binding?.botId != null) {
              return botsMap.get(binding.botId) ?? null;
            }
            return null;
          }),
      } as unknown as BotService.BotService["Service"];
    }),
  ).pipe(Layer.provide(registryLayer));

  const threadsLayer = Layer.succeed(ThreadManagementService.ThreadManagementService, {
    getThreadShell: (tid: ThreadId) =>
      Effect.succeed(shells.get(tid) ?? makeShell(tid, { status: "completed" })),
    sendToThread: (input: {
      readonly threadId: ThreadId;
      readonly text: string;
      readonly senderThreadId?: ThreadId;
    }) =>
      Effect.sync(() => {
        sent.push({
          threadId: input.threadId,
          text: input.text,
          senderThreadId: input.senderThreadId,
        });
        const existing = shells.get(input.threadId) ?? makeShell(input.threadId);
        shells.set(input.threadId, { ...existing, status: "running" });
        return { delivery: "started", message: { attachments: [] } } as never;
      }),
    dispatch: (command: {
      readonly type?: string;
      readonly threadId?: ThreadId;
      readonly text?: string;
    }) =>
      Effect.gen(function* () {
        dispatched.push(command);
        if (command.type === "message.dispatch" && command.threadId === ADA_THREAD_ID) {
          yield* Deferred.succeed(triggerDispatched, void 0).pipe(Effect.ignore);
        }
        return { sequence: 1 } as never;
      }),
    streamDomainEvents: Stream.unwrap(
      Effect.map(PubSub.subscribe(domainEvents), Stream.fromSubscription),
    ),
  } as unknown as ThreadManagementService.ThreadManagementService["Service"]);

  const launchesLayer = Layer.succeed(ThreadLaunchService.ThreadLaunchService, {
    cancelPreparation: () => Effect.void,
    launch: (input: {
      readonly threadId?: ThreadId;
      readonly title: string;
      readonly runtimeMode: string;
      readonly interactionMode?: string;
      readonly linkOrigin?: OrchestrationV2ThreadShell["linkOrigin"];
      readonly createdBy?: string;
      readonly creationSource?: string;
      readonly modelSelection: ModelSelection;
      readonly initialMessage?: { readonly text: string };
    }) =>
      Effect.sync(() => {
        launchCounter += 1;
        const tid = input.threadId ?? ThreadId.make(`thread:launched-${launchCounter}`);
        shells.set(
          tid,
          makeShell(tid, {
            title: input.title,
            runtimeMode: input.runtimeMode as OrchestrationV2ThreadShell["runtimeMode"],
            ...(input.interactionMode === undefined
              ? {}
              : {
                  interactionMode:
                    input.interactionMode as OrchestrationV2ThreadShell["interactionMode"],
                }),
            ...(input.linkOrigin === undefined ? {} : { linkOrigin: input.linkOrigin }),
            modelSelection: input.modelSelection,
            status: "running",
          }),
        );
        launched.push({
          threadId: tid,
          title: input.title,
          runtimeMode: input.runtimeMode,
          interactionMode: input.interactionMode,
          linkOrigin: input.linkOrigin,
          createdBy: input.createdBy,
          creationSource: input.creationSource,
          modelSelection: input.modelSelection,
          text: input.initialMessage?.text ?? "",
        });
        return { threadId: tid, projection: { thread: shells.get(tid) } } as never;
      }),
  } as unknown as ThreadLaunchService.ThreadLaunchService["Service"]);

  const projectionsLayer = Layer.succeed(ProjectionStore.ProjectionStoreV2, {
    getThreadShell: (tid: ThreadId) => Effect.succeed(shells.get(tid) ?? null),
    getThreadRecords: (tid: ThreadId) =>
      Effect.succeed({
        messages: messagesByThread.get(tid) ?? [],
        turnItems: [],
        runs: [],
      } as never),
  } as unknown as ProjectionStore.ProjectionStoreV2["Service"]);

  const eventSinkLayer = Layer.succeed(EventSink.EventSinkV2, {
    stream: () =>
      Stream.unwrap(Effect.map(PubSub.subscribe(storedEvents), Stream.fromSubscription)),
  } as unknown as EventSink.EventSinkV2["Service"]);

  const providersLayer = Layer.succeed(ProviderRegistry.ProviderRegistry, {
    getProviders: Effect.succeed([
      {
        instanceId: INSTANCE_ID,
        driver: "claudeAgent",
        models: [{ slug: DEFAULT_MODEL.model, name: "Claude Opus" }],
      },
      {
        instanceId: SCOUT_MODEL.instanceId,
        driver: "codex",
        models: [{ slug: SCOUT_MODEL.model, name: "GPT 5.4" }],
      },
    ]),
  } as unknown as ProviderRegistry.ProviderRegistry["Service"]);

  const gitWorkflowLayer = Layer.succeed(GitWorkflowService.GitWorkflowService, {
    localStatus: () =>
      Effect.succeed({
        isRepo: true,
        hasPrimaryRemote: false,
        isDefaultRef: false,
        refName: "main",
        hasWorkingTreeChanges: false,
        workingTree: { files: [], insertions: 0, deletions: 0 },
      }),
    repositoryRoot: () => Effect.succeed("/repo"),
    createWorktree: () => Effect.succeed({ worktree: { path: "/repo-wt", refName: "swarm/wt" } }),
    removeWorktree: () => Effect.void,
    deleteLocalBranch: () => Effect.void,
  } as unknown as GitWorkflowService.GitWorkflowService["Service"]);

  const projectsLayer = Layer.succeed(ProjectService.ProjectService, {
    getById: (id: ProjectId) =>
      Effect.succeed(
        id === PROJECT_ID ? Option.some({ id, workspaceRoot: "/repo" } as never) : Option.none(),
      ),
    list: () => Effect.succeed([{ id: PROJECT_ID, workspaceRoot: "/repo" } as never]),
  } as unknown as ProjectService.ProjectService["Service"]);

  const serverBrowserLayer = Layer.succeed(ServerBrowser.ServerBrowser, {
    beginHandoffGate: () => Effect.succeed({ applied: true }),
    clearHandoffGate: () => Effect.succeed(true),
    forceReleaseControl: () => Effect.succeed(true),
  } as unknown as ServerBrowser.ServerBrowser["Service"]);

  const connectedAppsLayer = Layer.succeed(BotConnectedAppsService.BotConnectedAppsService, {
    resolveForBot: (
      ids: ReadonlyArray<string>,
      scopes?: Readonly<Record<string, "read" | "write">>,
    ) =>
      Effect.succeed({
        apps: ids.map((id) => ({
          id,
          name: id === "github" ? "GitHub" : id,
          status: "connected" as const,
          scope: scopes?.[id] ?? ("read" as const),
        })),
        unknownAppIds: [],
        inactiveAppIds: [],
        promptInstructions: "GitHub (github, write, connector configured): Full read/write access.",
      } as never),
  } as unknown as BotConnectedAppsService.BotConnectedAppsService["Service"]);

  const baseDeps = Layer.mergeAll(
    platformLayer,
    configLayer,
    dbLayer,
    registryLayer,
    profilesLayer,
    auditLayer,
    structuredMemoryLayer,
    botMemoryLayer,
    playbookVersionsLayer,
    botStoreLayer,
    botServiceLayer,
    threadsLayer,
    launchesLayer,
    projectionsLayer,
    eventSinkLayer,
    providersLayer,
    gitWorkflowLayer,
    projectsLayer,
    serverBrowserLayer,
    connectedAppsLayer,
  );

  const swarmLayer = AgySwarm.makeLayer().pipe(Layer.provideMerge(baseDeps));

  const needsYouLayer = AgyNeedsYouService.layerWithOptions({
    pollIntervalMs: 60_000,
    deltaCoalesceMs: 10,
  }).pipe(Layer.provideMerge(swarmLayer));

  const triggerEngineLayer = AgyBotTriggerEngine.layerWithOptions({
    cronPollIntervalMs: 60_000,
    repoPollIntervalMs: 60_000,
    prPollIntervalMs: 60_000,
  }).pipe(Layer.provideMerge(needsYouLayer));

  const fullLayer = AgySwarmUnificationService.layer.pipe(Layer.provideMerge(triggerEngineLayer));

  return {
    fullLayer,
    botsMap,
    adaBot,
    scoutBot,
    archivedBot,
    shells,
    sent,
    dispatched,
    triggerDispatched,
    launched,
  };
});

describe("M5 Swarm-Bot Unification Engine", () => {
  it.effect(
    "escalates a bot to a swarm with inherited memory/history/constraints, recruits persistent bots with registry security, and tailors BotTurnContext",
    () =>
      Effect.gen(function* () {
        const ctx = yield* makeHarness;
        yield* Effect.gen(function* () {
          const profiles = yield* AgyBotProfileService.AgyBotProfileService;
          const structuredMemory =
            yield* AgyBotStructuredMemoryService.AgyBotStructuredMemoryService;
          const unification = yield* AgySwarmUnificationService.AgySwarmUnificationService;
          const swarm = yield* AgySwarm.AgySwarm;
          const registry = yield* AgyBotThreadRegistry.AgyBotThreadRegistry;
          const bots = yield* BotService.BotService;

          // Configure origin bot profile (budget + fallback chain) and structured memories.
          yield* profiles.updateProfile({
            botId: ADA_ID,
            budget: {
              maxTokensPerRun: 75_000,
              maxTurnsPerRun: null,
              maxDurationSec: null,
              maxDailyTokens: null,
              maxDailySpendUsd: 12,
              warningThresholdPct: 80,
              onExceed: "pause_and_ask",
            },
            fallbackModelChain: [{ selection: SCOUT_MODEL, triggerOn: ["usage_limit"] }],
          });
          yield* profiles.updateProfile({
            botId: SCOUT_ID,
            autonomyPolicy: {
              level: "supervised",
              requireApprovalFor: ["bot_factory"],
              allowedToolScopes: {},
            },
          });
          yield* structuredMemory.upsert({
            botId: ADA_ID,
            category: "learned_fact",
            title: "Auth invariant",
            content: "Stateless swarm workers must never resolve to coordinator botId.",
            pinned: true,
          });
          yield* structuredMemory.upsert({
            botId: ADA_ID,
            category: "preference",
            title: "Verification style",
            content: "Always run targeted vitest suites before declaring done.",
            pinned: false,
          });

          // 1. Escalate Ada to a specialist swarm recruiting Scout.
          const escalated = yield* unification.escalateBotToSwarm({
            botId: ADA_ID,
            sourceThreadId: ADA_THREAD_ID,
            goal: "Harden MCP security boundaries",
            title: "MCP Security Swarm",
            strategy: "coordinator_specialists",
            recruitBotIds: [SCOUT_ID],
          });

          assert.strictEqual(escalated.title, "MCP Security Swarm");
          assert.strictEqual(escalated.strategy, "coordinator_specialists");
          assert.strictEqual(escalated.inheritedMemoryCount, 2);
          assert.strictEqual(escalated.inheritedMessageCount, 2);
          assert.deepStrictEqual(escalated.recruitedMembers, ["scout"]);

          // Verify seeded coordinator prompt inherited memory, transcript, and constraints.
          const coordMessage = ctx.sent.find((m) => m.threadId === escalated.coordinatorThreadId);
          assert.isDefined(coordMessage);
          assert.include(coordMessage!.text, "<escalated_from_bot");
          assert.include(coordMessage!.text, "Auth invariant");
          assert.include(coordMessage!.text, "Audit the authentication boundary");
          assert.include(coordMessage!.text, "codex/gpt-5.4");
          assert.include(coordMessage!.text, "maxTokensPerRun=75000");

          // Verify snapshot provenance + recruited bot identity & bee personality + supervised runtimeMode.
          const snap = yield* swarm.snapshot(escalated.coordinatorThreadId);
          assert.isNotNull(snap);
          assert.strictEqual(snap!.originBotId, ADA_ID);
          assert.strictEqual(snap!.originThreadId, ADA_THREAD_ID);
          const coordMember = snap!.members.find((m) => m.name === "coordinator");
          assert.strictEqual(coordMember?.botId, ADA_ID);
          assert.deepStrictEqual(coordMember?.botBeePersonality, {
            archetype: "queen",
            wingTint: "honey",
          });

          const scoutMember = snap!.members.find((m) => m.name === "scout");
          assert.isDefined(scoutMember);
          assert.strictEqual(scoutMember?.botId, SCOUT_ID);
          assert.strictEqual(scoutMember?.botName, "Scout Auditor");
          assert.strictEqual(scoutMember?.botHandle, "scout");
          assert.deepStrictEqual(scoutMember?.botBeePersonality, {
            archetype: "scout",
            wingTint: "mint",
          });
          assert.strictEqual(scoutMember?.model, "codex/gpt-5.4");
          const scoutLaunch = ctx.launched.find((l) => l.threadId === scoutMember!.threadId);
          assert.strictEqual(scoutLaunch?.runtimeMode, "approval-required");

          // Verify registry binding & BotService.threadOwner for recruited worker.
          const scoutBinding = yield* registry.getBinding(scoutMember!.threadId);
          assert.strictEqual(scoutBinding?.botId, SCOUT_ID);
          assert.strictEqual(scoutBinding?.readOnly, false);
          assert.strictEqual((yield* bots.threadOwner(scoutMember!.threadId))?.id, SCOUT_ID);

          // 2. CRITICAL SECURITY: Adding a stateless worker to a bot-coordinated swarm MUST record botId: null!
          yield* swarm.add(escalated.coordinatorThreadId, {
            name: "stateless-helper",
            brief: "Run read-only grep checks",
            readOnly: true,
          });
          const snapAfterStateless = yield* swarm.snapshot(escalated.coordinatorThreadId);
          const statelessMember = snapAfterStateless?.members.find(
            (m) => m.name === "stateless-helper",
          );
          assert.isDefined(statelessMember);
          assert.isUndefined(statelessMember?.botId);
          const statelessBinding = yield* registry.getBinding(statelessMember!.threadId);
          assert.isNotNull(statelessBinding);
          assert.isNull(statelessBinding!.botId);
          assert.strictEqual(statelessBinding!.readOnly, true);
          assert.isNull(yield* bots.threadOwner(statelessMember!.threadId));

          // 3. Reject recruiting archived bots & enforce linkOrigin fencing.
          const archivedFail = yield* Effect.exit(
            swarm.add(escalated.coordinatorThreadId, {
              name: "old-bot",
              brief: "Should fail",
              botId: ARCHIVED_ID,
            }),
          );
          assert.isTrue(Exit.isFailure(archivedFail));

          const coordShell = ctx.shells.get(escalated.coordinatorThreadId)!;
          ctx.shells.set(escalated.coordinatorThreadId, {
            ...coordShell,
            linkOrigin: {
              environmentId: EnvironmentId.make("env:remote-peer"),
              access: "auto",
              threadId: ThreadId.make("thread:remote-caller"),
            } as never,
          });
          const fencedFail = yield* Effect.exit(
            swarm.add(escalated.coordinatorThreadId, {
              name: "fenced-scout",
              brief: "Should fail linkOrigin fence",
              botId: SCOUT_ID,
            }),
          );
          assert.isTrue(Exit.isFailure(fencedFail));
          ctx.shells.set(escalated.coordinatorThreadId, coordShell);

          // 4. BotTurnContext tailors prompts for recruited writable and readOnly swarm workers.
          const makeSession = yield* makeBotTurnContext;
          const captureAppContext = (threadId: ThreadId) =>
            Effect.gen(function* () {
              let captured: ReadonlyArray<{ readonly key: string; readonly text: string }> = [];
              const session = makeSession(
                {
                  startTurn: (input: {
                    readonly appContext?: ReadonlyArray<{
                      readonly key: string;
                      readonly text: string;
                    }>;
                  }) =>
                    Effect.sync(() => {
                      captured = input.appContext ?? [];
                    }),
                } as never,
                makeShell(threadId) as never,
              );
              yield* session.startTurn({ prompt: "go" } as never);
              return captured;
            });

          const writableCtx = yield* captureAppContext(scoutMember!.threadId);
          const writablePersona =
            writableCtx.find((c) => c.key.startsWith("bot_identity_"))?.text ?? "";
          assert.include(writablePersona, "Coordinate with peers via post_message and read_board");
          assert.include(
            writablePersona,
            "do not spawn standalone top-level threads via t3_thread_launch",
          );
          assert.notInclude(writablePersona, "Read-only swarm mode is enforced");

          // Flip scout thread to readOnly in registry and verify prompt clamps connected apps + notes read-only constraints.
          yield* registry.setReadOnly(scoutMember!.threadId, true);
          const readOnlyCtx = yield* captureAppContext(scoutMember!.threadId);
          const roPersona = readOnlyCtx.find((c) => c.key.startsWith("bot_identity_"))?.text ?? "";
          const roApps = readOnlyCtx.find((c) => c.key.startsWith("bot_apps_"))?.text ?? "";
          assert.include(roPersona, "Read-only swarm mode is enforced");
          assert.include(roApps, "restricted to read-only mode");
          assert.include(roApps, "Read-only access enforced by swarm policy");
          assert.notInclude(roApps, "Full read/write access");
        }).pipe(Effect.provide(ctx.fullLayer));
      }).pipe(Effect.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)), Effect.scoped),
  );

  it.effect(
    "distills and applies learnings end-to-end via t3_swarm consolidate, applyLearnings, dismiss, and real Needs You apply_learnings",
    () =>
      Effect.gen(function* () {
        const ctx = yield* makeHarness;
        yield* Effect.gen(function* () {
          const unification = yield* AgySwarmUnificationService.AgySwarmUnificationService;
          const swarm = yield* AgySwarm.AgySwarm;
          const structuredMemory =
            yield* AgyBotStructuredMemoryService.AgyBotStructuredMemoryService;
          const playbookVersions = yield* AgyPlaybookVersionService.AgyPlaybookVersionService;
          const botMemory = yield* BotMemoryService.BotMemoryService;
          const needsYou = yield* AgyNeedsYouService.AgyNeedsYouService;
          const db = yield* AgyDatabase.AgyDatabase;

          const escalated = yield* unification.escalateBotToSwarm({
            botId: ADA_ID,
            sourceThreadId: ADA_THREAD_ID,
            goal: "Consolidate security runbooks",
            title: "Security Consolidation Swarm",
            recruitBotIds: [SCOUT_ID],
          });

          // Post substantive findings and a reusable playbook onto the swarm board.
          yield* swarm.post(escalated.coordinatorThreadId, {
            text: "Decision: Always verify AgyBotThreadRegistry readOnly before mutating bot memory or playbooks.",
          });
          yield* swarm.post(escalated.coordinatorThreadId, {
            text: [
              "Playbook: Security Audit Checklist",
              "1. Inspect AgyBotThreadRegistry bindings for botId=null workers.",
              "2. Confirm McpToolAccess fails closed when readOnly=true.",
              "3. Verify connected app tools omit write actions in readOnly mode.",
            ].join("\n"),
          });

          // 1. Invoke t3_swarm{action:"consolidate", op:"learnings"} through SwarmToolkit!
          const coordShell = ctx.shells.get(escalated.coordinatorThreadId)!;
          ctx.shells.set(escalated.coordinatorThreadId, {
            ...coordShell,
            status: "running",
            activeRunId: RunId.make("run:coord-active"),
          });
          const mcpScopeLayer = Layer.succeed(McpInvocationContext.McpInvocationContext, {
            environmentId: EnvironmentId.make("env:local"),
            requestNamespace: "session:swarm-test",
            thread: {
              threadId: escalated.coordinatorThreadId,
              providerInstanceId: INSTANCE_ID,
              providerSessionId: "ps:coord-1",
            },
            client: undefined,
            issuedAt: 0,
            capabilities: new Set(["orchestration" as const]),
          });
          const toolkit = yield* SwarmToolkit.pipe(
            Effect.provide(
              McpToolAccess.HandlersLayer.layer(SwarmHandlers.layer).pipe(
                Layer.provide(Layer.merge(ctx.fullLayer, mcpScopeLayer)),
              ),
            ),
          );
          const mcpRes = yield* toolkit
            .handle("t3_swarm", { action: "consolidate", op: "learnings" })
            .pipe(
              Stream.unwrap,
              Stream.runCollect,
              Effect.provide(Layer.merge(ctx.fullLayer, mcpScopeLayer)),
            );
          const mcpText = (mcpRes.at(-1)?.result as { readonly result?: string })?.result ?? "";
          assert.include(mcpText, "Consolidation proposal cons-");
          assert.include(mcpText, "generated");

          // Verify snapshot recorded pendingConsolidationId and latestConsolidationId.
          const snapPending = yield* swarm.snapshot(escalated.coordinatorThreadId);
          assert.isDefined(snapPending?.pendingConsolidationId);
          const firstProposalId = snapPending!.pendingConsolidationId!;
          assert.strictEqual(snapPending?.latestConsolidationId, firstProposalId);

          // 2. Idempotent repeat call reuses pending proposal.
          const reused = yield* unification.distillLearnings({
            threadId: escalated.coordinatorThreadId,
          });
          assert.isTrue(reused.reused);
          assert.strictEqual(reused.proposal.id, firstProposalId);
          assert.isNotNull(reused.needsYouItemId);
          assert.isAtLeast(reused.proposal.targets.length, 1);

          const adaTarget = reused.proposal.targets.find((t) => t.botId === ADA_ID);
          assert.isDefined(adaTarget);
          assert.isAtLeast(adaTarget!.proposedMemories.length, 1);
          assert.isAtLeast(adaTarget!.proposedPlaybooks.length, 1);

          // 3. Apply learnings selectively with an edited title & verify persistence + Needs You resolution!
          const firstMem = adaTarget!.proposedMemories[0]!;
          const firstPb = adaTarget!.proposedPlaybooks[0]!;
          const applied = yield* unification.applyLearnings({
            threadId: escalated.coordinatorThreadId,
            proposalId: firstProposalId,
            targets: [
              {
                botId: ADA_ID,
                memories: [
                  { ...firstMem, title: "Edited Security Invariant", selected: true },
                  ...adaTarget!.proposedMemories.slice(1).map((m) => ({ ...m, selected: false })),
                ],
                playbooks: [{ ...firstPb, selected: true }],
              },
            ],
          });
          assert.strictEqual(applied.proposal.status, "applied");
          assert.strictEqual(applied.appliedMemoriesCount, 1);
          assert.strictEqual(applied.appliedPlaybooksCount, 1);
          assert.deepStrictEqual(applied.updatedBotIds, [ADA_ID]);

          // Verify structured memory has source: "swarm_distill" and sourceRef.swarmId.
          const adaMemories = yield* structuredMemory.query({ botId: ADA_ID });
          const distilledMem = adaMemories.entries.find(
            (e) => e.title === "Edited Security Invariant",
          );
          assert.isDefined(distilledMem);
          assert.strictEqual(distilledMem!.source, "swarm_distill");
          assert.strictEqual(distilledMem!.sourceRef?.swarmId, escalated.swarmId);

          // Verify playbook version saved with createdBy: "swarm_distill" and written through to BotMemoryService!
          const pbVersions = yield* playbookVersions.versions({
            botId: ADA_ID,
            playbookSlug: firstPb.slug,
          });
          assert.isAtLeast(pbVersions.versions.length, 1);
          assert.strictEqual(pbVersions.versions[0]?.createdBy, "swarm_distill");
          const diskPlaybooks = yield* botMemory.listPlaybooks(ctx.adaBot);
          assert.isTrue(diskPlaybooks.some((pb) => pb.slug === firstPb.slug));

          // Verify pendingConsolidationId cleared and double-apply rejected!
          const snapAfterApply = yield* swarm.snapshot(escalated.coordinatorThreadId);
          assert.isUndefined(snapAfterApply?.pendingConsolidationId);
          assert.strictEqual(snapAfterApply?.latestConsolidationId, firstProposalId);

          const doubleApplyExit = yield* Effect.exit(
            unification.applyLearnings({ proposalId: firstProposalId }),
          );
          assert.isTrue(Exit.isFailure(doubleApplyExit));

          // 4. Real AgyNeedsYouService.resolve({ actionType: "apply_learnings" }) (zero stub!).
          const second = yield* unification.distillLearnings({
            threadId: escalated.coordinatorThreadId,
            forceRegenerate: true,
            targetBotIds: [SCOUT_ID],
          });
          assert.isFalse(second.reused);
          assert.isNotNull(second.needsYouItemId);

          const resolvedNy = yield* needsYou.resolve({
            itemId: second.needsYouItemId!,
            actionType: "apply_learnings",
          });
          assert.isTrue(resolvedNy.resolved);
          const secondPersisted = yield* loadConsolidationProposalById(db, second.proposal.id);
          assert.strictEqual(secondPersisted?.proposal.status, "applied");
          const scoutMemories = yield* structuredMemory.query({ botId: SCOUT_ID });
          assert.isTrue(scoutMemories.entries.some((e) => e.source === "swarm_distill"));
          const snapAfterNy = yield* swarm.snapshot(escalated.coordinatorThreadId);
          assert.isUndefined(snapAfterNy?.pendingConsolidationId);

          // 5. Dismiss flow leaves memories unchanged and marks proposal dismissed.
          const beforeCount = (yield* structuredMemory.query({ botId: SCOUT_ID })).entries.length;
          const third = yield* unification.distillLearnings({
            threadId: escalated.coordinatorThreadId,
            forceRegenerate: true,
            targetBotIds: [SCOUT_ID],
          });
          const dismissed = yield* unification.applyLearnings({
            threadId: escalated.coordinatorThreadId,
            proposalId: third.proposal.id,
            dismiss: true,
          });
          assert.strictEqual(dismissed.proposal.status, "dismissed");
          assert.strictEqual(dismissed.appliedMemoriesCount, 0);
          assert.strictEqual(dismissed.appliedPlaybooksCount, 0);
          assert.strictEqual(
            (yield* structuredMemory.query({ botId: SCOUT_ID })).entries.length,
            beforeCount,
          );
        }).pipe(Effect.provide(ctx.fullLayer));
      }).pipe(Effect.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)), Effect.scoped),
  );

  it.effect(
    "fires live swarm_completed triggers via AgySwarm.subscribeSwarmCompleted in AgyBotTriggerEngine",
    () =>
      Effect.gen(function* () {
        const ctx = yield* makeHarness;
        yield* Effect.gen(function* () {
          const unification = yield* AgySwarmUnificationService.AgySwarmUnificationService;
          const swarm = yield* AgySwarm.AgySwarm;
          const triggers = yield* AgyBotTriggerEngine.AgyBotTriggerEngine;

          const createdTrigger = yield* triggers.upsert({
            botId: ADA_ID,
            name: "Post-swarm digest",
            kind: "swarm_completed",
            prompt: "Summarize completed swarm outcomes.",
            config: {
              kind: "swarm_completed",
              onlyWhenParticipating: true,
              originBotOnly: false,
            },
          });
          assert.strictEqual(createdTrigger.trigger.runCount, 0);

          const escalated = yield* unification.escalateBotToSwarm({
            botId: ADA_ID,
            sourceThreadId: ADA_THREAD_ID,
            goal: "Run quick check",
            title: "Trigger Verification Swarm",
            recruitBotIds: [SCOUT_ID],
          });

          // Posting [done] with no mentions as coordinator sets swarm.doneAt and emits swarmCompleted!
          yield* swarm.post(escalated.coordinatorThreadId, {
            text: "[done] Trigger verification swarm completed cleanly.",
          });

          // Await the deterministic dispatch Deferred triggered by AgyBotTriggerEngine.
          yield* Deferred.await(ctx.triggerDispatched);
          const listed = yield* triggers.list({ botId: ADA_ID });
          const runCount =
            listed.triggers.find((t) => t.id === createdTrigger.trigger.id)?.runCount ?? 0;
          assert.isAtLeast(runCount, 1);
          assert.isTrue(
            ctx.dispatched.some(
              (cmd) =>
                cmd.type === "message.dispatch" &&
                cmd.threadId === ADA_THREAD_ID &&
                cmd.text?.includes("Summarize completed swarm outcomes.") === true,
            ),
          );
        }).pipe(Effect.provide(ctx.fullLayer));
      }).pipe(Effect.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)), Effect.scoped),
  );

  it.effect(
    "propagates fenced linkOrigin + clamps runtimeMode on escalation, enforces link fencing in distillLearnings, prevents concurrent double-apply, and allows unselected archived bot targets",
    () =>
      Effect.gen(function* () {
        const ctx = yield* makeHarness;
        yield* Effect.gen(function* () {
          const unification = yield* AgySwarmUnificationService.AgySwarmUnificationService;
          const swarm = yield* AgySwarm.AgySwarm;
          const profiles = yield* AgyBotProfileService.AgyBotProfileService;
          const structuredMemory =
            yield* AgyBotStructuredMemoryService.AgyBotStructuredMemoryService;
          const playbookVersions = yield* AgyPlaybookVersionService.AgyPlaybookVersionService;
          const db = yield* AgyDatabase.AgyDatabase;

          // 1. Fenced linkOrigin propagation + runtimeMode clamping + inability to recruit owner bots.
          const fencedOrigin = {
            sessionId: "session:peer-fenced",
            label: "Fenced Peer",
            access: "approval-required" as const,
          };
          const linkedBotId = BotId.make("bot:linked-only");
          const linkedThreadId = ThreadId.make("thread:linked-only-main");
          ctx.botsMap.set(linkedBotId, {
            ...makeBot({
              id: linkedBotId,
              name: "Linked Worker",
              handle: "linkedworker",
              mainThreadId: linkedThreadId,
            }),
            defaultRuntimeMode: "full-access",
            provenance: {
              kind: "thread",
              threadId: linkedThreadId,
              threadTitle: "Peer chat",
              linkOrigin: fencedOrigin,
              createdAt: NOW,
            },
          });
          ctx.shells.set(
            linkedThreadId,
            makeShell(linkedThreadId, {
              title: "Linked chat",
              runtimeMode: "approval-required",
              linkOrigin: fencedOrigin,
            }),
          );

          const fencedEsc = yield* unification.escalateBotToSwarm(
            {
              botId: linkedBotId,
              sourceThreadId: linkedThreadId,
              goal: "Fenced work",
            },
            {
              linkOrigin: fencedOrigin,
              maxRuntimeMode: "approval-required",
              createdBy: "agent",
              creationSource: "mcp",
            },
          );
          const coordShell = ctx.shells.get(fencedEsc.coordinatorThreadId);
          assert.deepStrictEqual(coordShell?.linkOrigin, fencedOrigin);
          assert.strictEqual(coordShell?.runtimeMode, "approval-required");

          // Escalated fenced coordinator CANNOT recruit owner-created Ada!
          const stealExit = yield* Effect.exit(
            swarm.add(fencedEsc.coordinatorThreadId, {
              name: "steal-ada",
              brief: "Should be refused by link fence",
              botId: ADA_ID,
            }),
          );
          assert.isTrue(stealExit._tag === "Failure");

          // 2. CRIT-NB1: requireApprovalFor including "shell" clamps escalated runtimeMode to approval-required.
          yield* profiles.updateProfile({
            botId: ADA_ID,
            autonomyPolicy: {
              level: "balanced",
              requireApprovalFor: ["shell"],
              allowedToolScopes: {},
            },
          });
          const shellGatedEsc = yield* unification.escalateBotToSwarm({
            botId: ADA_ID,
            sourceThreadId: ADA_THREAD_ID,
            goal: "Shell gated escalation",
            recruitBotIds: [SCOUT_ID],
          });
          assert.strictEqual(
            ctx.shells.get(shellGatedEsc.coordinatorThreadId)?.runtimeMode,
            "approval-required",
          );

          // 3. distillLearnings with fencingLinkOrigin rejects owner swarm even when targetBotIds is omitted.
          const fencedDistillExit = yield* Effect.exit(
            unification.distillLearnings(
              { threadId: shellGatedEsc.coordinatorThreadId },
              { fencingLinkOrigin: fencedOrigin },
            ),
          );
          assert.isTrue(fencedDistillExit._tag === "Failure");

          // 4. CHAL-B6: Concurrent double-apply succeeds ONCE and fails ONCE with zero duplicates.
          yield* swarm.post(shellGatedEsc.coordinatorThreadId, {
            text: "[done] Concurrent apply test:\n1. Always claim consolidation atomically.\n2. Verify zero duplicate memories or playbooks.",
          });
          const distilled = yield* unification.distillLearnings({
            threadId: shellGatedEsc.coordinatorThreadId,
            targetBotIds: [ADA_ID],
            forceRegenerate: true,
          });
          const [exitA, exitB] = yield* Effect.all(
            [
              Effect.exit(
                unification.applyLearnings({
                  threadId: shellGatedEsc.coordinatorThreadId,
                  proposalId: distilled.proposal.id,
                }),
              ),
              Effect.exit(
                unification.applyLearnings({
                  threadId: shellGatedEsc.coordinatorThreadId,
                  proposalId: distilled.proposal.id,
                }),
              ),
            ],
            { concurrency: "unbounded" },
          );
          const successes = [exitA, exitB].filter((e) => e._tag === "Success");
          const failures = [exitA, exitB].filter((e) => e._tag === "Failure");
          assert.strictEqual(successes.length, 1);
          assert.strictEqual(failures.length, 1);

          const appliedMemories = (yield* structuredMemory.query({ botId: ADA_ID })).entries.filter(
            (e) => e.sourceRef?.runId === distilled.proposal.id,
          );
          const expectedMemCount = distilled.proposal.targets
            .filter((t) => t.botId === ADA_ID)
            .flatMap((t) => t.proposedMemories)
            .filter((m) => m.selected).length;
          assert.strictEqual(appliedMemories.length, expectedMemCount);

          const adaProposedPlaybooks = distilled.proposal.targets
            .filter((t) => t.botId === ADA_ID)
            .flatMap((t) => t.proposedPlaybooks)
            .filter((p) => p.selected);
          assert.isAtLeast(adaProposedPlaybooks.length, 1);
          for (const pb of adaProposedPlaybooks) {
            const pbRes = yield* playbookVersions.versions({
              botId: ADA_ID,
              playbookSlug: pb.slug,
            });
            assert.strictEqual(pbRes.versions.length, 1);
          }

          // 5. CRIT-NB6: Explicit input.targets with an archived bot whose items are all selected:false succeeds,
          // while selected:true on an archived bot fails and rolls status back to pending.
          const secondDistill = yield* unification.distillLearnings({
            threadId: shellGatedEsc.coordinatorThreadId,
            targetBotIds: [SCOUT_ID],
            forceRegenerate: true,
          });
          const scoutTarget = secondDistill.proposal.targets[0]!;
          const archivedSelectedExit = yield* Effect.exit(
            unification.applyLearnings({
              threadId: shellGatedEsc.coordinatorThreadId,
              proposalId: secondDistill.proposal.id,
              targets: [
                {
                  botId: ARCHIVED_ID,
                  memories: [
                    {
                      tempId: "m-arch-1",
                      category: "learned_fact",
                      title: "Archived selected",
                      content: "Should fail",
                      pinned: false,
                      tags: [],
                      selected: true,
                    },
                  ],
                  playbooks: [],
                },
              ],
            }),
          );
          assert.isTrue(archivedSelectedExit._tag === "Failure");
          // Verify pre-write failure rolled status back from 'applying' to 'pending'!
          const statusRows = yield* db.sql<{ readonly status: string }>`
            SELECT status FROM agy_swarm_consolidations WHERE id = ${secondDistill.proposal.id}
          `;
          assert.strictEqual(statusRows[0]?.status, "pending");

          const archivedUnselectedOk = yield* unification.applyLearnings({
            threadId: shellGatedEsc.coordinatorThreadId,
            proposalId: secondDistill.proposal.id,
            targets: [
              {
                botId: ARCHIVED_ID,
                memories: [
                  {
                    tempId: "m-arch-2",
                    category: "learned_fact",
                    title: "Archived unselected",
                    content: "Skipped cleanly",
                    pinned: false,
                    tags: [],
                    selected: false,
                  },
                ],
                playbooks: [],
              },
              {
                botId: SCOUT_ID,
                memories: scoutTarget.proposedMemories.map((m) => ({ ...m })),
                playbooks: scoutTarget.proposedPlaybooks.map((p) => ({ ...p })),
              },
            ],
          });
          assert.strictEqual(archivedUnselectedOk.proposal.status, "applied");
        }).pipe(Effect.provide(ctx.fullLayer));
      }).pipe(Effect.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)), Effect.scoped),
  );
});
