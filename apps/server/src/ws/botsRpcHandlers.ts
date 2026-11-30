import {
  BotOperationError,
  CommandId,
  WS_METHODS,
  type BotId,
  type BotRecord,
  MessageId,
  DEFAULT_PROVIDER_INTERACTION_MODE,
  DEFAULT_RUNTIME_MODE,
  type BotConnectedAppConfigureInput,
  type BotInboxRespondInput,
  type BotThreadsLaunchInput,
  type BotThreadsMoveInput,
  type BotSettingsUpdateInput,
  type BotUpdateInput,
  type BotWorkflowStartInput,
  type BotWorkflowStopInput,
  type ModelSelection,
  type PreviewAutomationWorkflowStartResult,
  type PreviewAutomationWorkflowResult,
  type Project,
  type ProjectId,
  ThreadId,
} from "@t3tools/contracts";

import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";

import type * as BotService from "../bots/BotService.ts";
import type * as BotMemoryService from "../bots/BotMemoryService.ts";
import type * as BotHandoffService from "../bots/BotHandoffService.ts";
import type * as BotConnectedAppsService from "../bots/BotConnectedAppsService.ts";
import type * as BotEventRouter from "../bots/BotEventRouter.ts";
import * as BotStore from "../bots/BotStore.ts";
import type * as ManagedProjectFolders from "../project/ManagedProjectFolders.ts";
import type * as ProjectService from "../project/ProjectService.ts";
import type * as ProviderRegistry from "../provider/ProviderRegistry.ts";
import { resolveBotDefaultModelSelection } from "../bots/BotModelSelection.ts";
import { moveThreadToBot } from "../bots/BotThreadMove.ts";
import * as Option from "effect/Option";
import type * as ProjectionStore from "../orchestration-v2/ProjectionStore.ts";
import type * as ThreadLaunchService from "../orchestration-v2/ThreadLaunchService.ts";
import * as ThreadManagementService from "../orchestration-v2/ThreadManagementService.ts";
import type * as ServerSettings from "../serverSettings.ts";
import type * as McpProviderSessions from "@t3tools/provider-core/server/McpProviderSessions";
import type * as PreviewAutomationBroker from "../mcp/PreviewAutomationBroker.ts";
import type * as McpInvocationContext from "../mcp/McpInvocationContext.ts";
import type * as ServerEnvironment from "../environment/ServerEnvironment.ts";

const isBotOperationError = Schema.is(BotOperationError);

const operationError = (message: string, botId?: BotId) => (cause: unknown) =>
  isBotOperationError(cause)
    ? cause
    : new BotOperationError({
        message,
        ...(botId === undefined ? {} : { botId }),
        cause,
      });

const notFound = (botId: BotId) => new BotOperationError({ message: "Bot not found.", botId });

const optionsKey = (selection: ModelSelection) =>
  JSON.stringify(
    [...(selection.options ?? [])]
      .map((option) => [option.id, option.value] as const)
      .toSorted(([left], [right]) => left.localeCompare(right)),
  );

const sameModelSelection = (left: ModelSelection, right: ModelSelection) =>
  left.instanceId === right.instanceId &&
  left.model === right.model &&
  optionsKey(left) === optionsKey(right);

const missingModelSelection = (botId: BotId) =>
  new BotOperationError({
    message: "Choose a model for this bot before launching a thread.",
    botId,
  });

export function makeBotsRpcHandlers(deps: {
  readonly bots: BotService.BotService["Service"];
  readonly botMemory: BotMemoryService.BotMemoryService["Service"];
  readonly botHandoffs: BotHandoffService.BotHandoffService["Service"];
  readonly botConnectedApps: BotConnectedAppsService.BotConnectedAppsService["Service"];
  readonly botEventRouter: BotEventRouter.BotEventRouter["Service"];
  readonly botStore: BotStore.BotStore["Service"];
  readonly projections: ProjectionStore.ProjectionStoreV2["Service"];
  readonly threadLaunch: ThreadLaunchService.ThreadLaunchService["Service"];
  readonly threadManagement: ThreadManagementService.ThreadManagementService["Service"];
  readonly managedFolders: ManagedProjectFolders.ManagedProjectFolders["Service"];
  readonly projectService: ProjectService.ProjectService["Service"];
  readonly providerRegistry: ProviderRegistry.ProviderRegistry["Service"];
  readonly serverSettings: ServerSettings.ServerSettingsService["Service"];
  readonly serverEnvironment: ServerEnvironment.ServerEnvironment["Service"];
  readonly previewAutomation: PreviewAutomationBroker.PreviewAutomationBroker["Service"];
  readonly mcpProviderSessions: McpProviderSessions.McpProviderSessions["Service"];
  readonly newCommandId: Effect.Effect<CommandId>;
}) {
  const {
    bots,
    botMemory,
    botHandoffs,
    botConnectedApps,
    botEventRouter,
    botStore,
    projections,
    threadLaunch,
    threadManagement,
    managedFolders,
    projectService,
    providerRegistry,
    serverSettings,
    serverEnvironment,
    previewAutomation,
    mcpProviderSessions,
    newCommandId,
  } = deps;

  const requireBot = Effect.fn("BotsRpcHandlers.requireBot")(function* (botId: BotId) {
    const bot = yield* botStore
      .getBot(botId)
      .pipe(Effect.mapError(operationError("Failed to load bot.", botId)));
    if (bot === null) return yield* notFound(botId);
    return bot;
  });

  const requireActiveBot = Effect.fn("BotsRpcHandlers.requireActiveBot")(function* (botId: BotId) {
    const bot = yield* requireBot(botId);
    if (bot.archivedAt !== null) {
      return yield* new BotOperationError({ message: "Archived bots cannot start work.", botId });
    }
    return bot;
  });

  const projectForBot = Effect.fn("BotsRpcHandlers.projectForBot")(function* (
    bot: BotRecord,
    projectId?: ProjectId,
  ): Effect.fn.Return<
    { readonly projectId: ProjectId; readonly project: Project | null },
    BotOperationError
  > {
    const resolvedProjectId = yield* Effect.gen(function* () {
      if (projectId !== undefined) {
        if (bot.assignedProjectIds.length > 0 && !bot.assignedProjectIds.includes(projectId)) {
          return yield* new BotOperationError({
            message: "That project is not assigned to this bot.",
            botId: bot.id,
          });
        }
        return projectId;
      }
      const assigned = bot.assignedProjectIds[0];
      if (assigned !== undefined) return assigned;
      return (yield* managedFolders.ensureScratchProject.pipe(
        Effect.mapError(operationError("Failed to prepare a project for this bot.", bot.id)),
      )).projectId;
    });
    const project = yield* projectService
      .getById(resolvedProjectId)
      .pipe(
        Effect.mapError(operationError("Failed to load the bot project.", bot.id)),
        Effect.map(Option.getOrNull),
      );
    return { projectId: resolvedProjectId, project };
  });

  const modelForBot = Effect.fn("BotsRpcHandlers.modelForBot")(function* (
    bot: BotRecord,
    project: Project | null,
    explicit?: BotThreadsLaunchInput["modelSelection"],
  ) {
    if (explicit !== undefined) return explicit;
    const [settings, providers, botSettings] = yield* Effect.all(
      [serverSettings.getSettings, providerRegistry.getProviders, bots.getSettings],
      { concurrency: 1 },
    ).pipe(Effect.mapError(operationError("Failed to resolve a model for this bot.", bot.id)));
    const resolved = resolveBotDefaultModelSelection({
      bot,
      botSettings,
      project,
      settings,
      providers,
    });
    return resolved ?? (yield* missingModelSelection(bot.id));
  });

  const liveThread = Effect.fn("BotsRpcHandlers.liveThread")(function* (threadId: ThreadId | null) {
    if (threadId === null) return null;
    const shell = yield* projections.getThreadShell(threadId).pipe(
      Effect.mapError(operationError("Failed to inspect the bot thread.")),
      Effect.orElseSucceed(() => null),
    );
    return shell === null || shell.deletedAt !== null || shell.archivedAt !== null ? null : shell;
  });

  /**
   * Points an idle main thread at the bot's current model, so the next turn after a
   * model change runs on it. A running turn keeps its model; failures never block the edit.
   */
  const syncMainThreadModel = Effect.fn("BotsRpcHandlers.syncMainThreadModel")(function* (
    bot: BotRecord,
  ) {
    const shell = yield* liveThread(bot.mainThreadId);
    if (shell === null || shell.activeRunId !== null) return;
    const project = yield* projectService.getById(shell.projectId).pipe(
      Effect.map(Option.getOrNull),
      Effect.orElseSucceed(() => null),
    );
    const modelSelection = yield* modelForBot(bot, project);
    if (sameModelSelection(shell.modelSelection, modelSelection)) return;
    yield* threadManagement.dispatch({
      type: "thread.model-selection.set",
      commandId: yield* newCommandId,
      threadId: shell.id,
      modelSelection,
    });
  });

  const syncMainThreadModelQuietly = (bot: BotRecord) =>
    syncMainThreadModel(bot).pipe(
      Effect.catchCause((cause) =>
        Effect.logWarning("Could not apply the bot model to its main thread", {
          botId: bot.id,
          cause,
        }),
      ),
    );

  const launchBotThread = Effect.fn("BotsRpcHandlers.launchBotThread")(function* (input: {
    readonly bot: BotRecord;
    readonly commandId?: CommandId | undefined;
    readonly threadId?: ThreadId | undefined;
    readonly messageId?: MessageId | undefined;
    readonly senderThreadId?: ThreadId | undefined;
    readonly projectId?: ProjectId | undefined;
    readonly title?: string | undefined;
    readonly message?: string | undefined;
    readonly modelSelection?: BotThreadsLaunchInput["modelSelection"] | undefined;
  }) {
    const bot = input.bot;
    const target = yield* projectForBot(bot, input.projectId);
    const projectId = target.projectId;
    const modelSelection = yield* modelForBot(bot, target.project, input.modelSelection);
    const commandId = input.commandId ?? (yield* newCommandId);
    const result = yield* threadLaunch
      .launch({
        commandId,
        ...(input.threadId === undefined ? {} : { threadId: input.threadId }),
        projectId,
        title: input.title ?? `${bot.name}`,
        titleRenamed: input.title !== undefined,
        modelSelection,
        runtimeMode: bot.defaultRuntimeMode ?? DEFAULT_RUNTIME_MODE,
        interactionMode: DEFAULT_PROVIDER_INTERACTION_MODE,
        managedByBotId: bot.id,
        workspaceStrategy: { type: "root" },
        ...(input.message === undefined || input.message.length === 0
          ? {}
          : {
              initialMessage: {
                ...(input.messageId === undefined ? {} : { messageId: input.messageId }),
                ...(input.senderThreadId === undefined
                  ? {}
                  : { senderThreadId: input.senderThreadId }),
                text: input.message,
                attachments: [],
              },
            }),
        createdBy: "user",
        creationSource: "server",
      })
      .pipe(Effect.mapError(operationError("Failed to launch the bot thread.", bot.id)));
    return result.threadId;
  });

  const botListResult = (input: { readonly includeArchived?: boolean | undefined }) =>
    bots.listSummaries(input).pipe(
      Effect.map((botSummaries) => ({ bots: botSummaries })),
      Effect.mapError(operationError("Failed to list bots.")),
    );

  const ensureMainThread = Effect.fn("BotsRpcHandlers.requireBot")(function* (botId: BotId) {
    const bot = yield* requireActiveBot(botId);
    const existing = yield* liveThread(bot.mainThreadId);
    if (existing !== null) {
      const summary = yield* bots
        .getSummary({ id: botId })
        .pipe(Effect.mapError(operationError("Failed to load bot.", botId)));
      if (summary === null) return yield* notFound(botId);
      return { bot: summary, threadId: existing.id };
    }
    const threadId = yield* launchBotThread({
      bot,
      title: `${bot.name} main`,
    });
    yield* bots
      .setMainThreadId({ id: botId, threadId })
      .pipe(Effect.mapError(operationError("Failed to save the bot main thread.", botId)));
    const summary = yield* bots
      .getSummary({ id: botId })
      .pipe(Effect.mapError(operationError("Failed to load bot.", botId)));
    if (summary === null) return yield* notFound(botId);
    return { bot: summary, threadId };
  });

  const workflowScope = Effect.fn("BotsRpcHandlers.workflowScope")(function* (
    input: BotWorkflowStartInput | BotWorkflowStopInput,
  ): Effect.fn.Return<McpInvocationContext.McpThreadInvocationScope, BotOperationError> {
    yield* requireBot(input.botId);
    const shell = yield* projections
      .getThreadShell(input.threadId)
      .pipe(Effect.mapError(operationError("Failed to inspect the bot thread.", input.botId)));
    if (shell === null || shell.deletedAt !== null) {
      return yield* new BotOperationError({
        message: "The bot thread no longer exists.",
        botId: input.botId,
      });
    }
    if (shell.managedByBotId !== input.botId) {
      return yield* new BotOperationError({
        message: "That thread is not managed by this bot.",
        botId: input.botId,
      });
    }
    const environmentId = yield* serverEnvironment.getEnvironmentId.pipe(
      Effect.mapError(operationError("Failed to resolve this environment.", input.botId)),
    );
    const session = yield* mcpProviderSessions.read(input.threadId);
    const providerSessionId = session?.providerSessionId ?? `bot-workflow:${input.botId}`;
    return {
      environmentId,
      capabilities: new Set(["preview" as const]),
      issuedAt: yield* Clock.currentTimeMillis,
      requestNamespace: providerSessionId,
      thread: {
        threadId: input.threadId,
        providerSessionId,
        providerInstanceId: session?.providerInstanceId ?? shell.providerInstanceId,
      },
      client: undefined,
    };
  });

  const invokeWorkflow = Effect.fn("BotsRpcHandlers.invokeWorkflow")(function* <A>(input: {
    readonly request: BotWorkflowStartInput | BotWorkflowStopInput;
    readonly operation: "workflowStart" | "workflowStop";
  }): Effect.fn.Return<A, BotOperationError> {
    const scope = yield* workflowScope(input.request);
    return yield* previewAutomation
      .invoke<A>({
        scope,
        operation: input.operation,
        input: {},
        ...(input.request.tabId === undefined ? {} : { tabId: input.request.tabId }),
      })
      .pipe(
        Effect.mapError(
          operationError("Failed to record the browser workflow.", input.request.botId),
        ),
      );
  });

  return {
    [WS_METHODS.botsSubscribe]: (input: { readonly includeArchived?: boolean | undefined }) =>
      Stream.unwrap(
        Effect.gen(function* () {
          const botSub = yield* bots.subscribeBotChanges;
          const inboxSub = yield* botEventRouter.subscribeInboxSignals;
          const handoffSub = yield* botHandoffs.subscribeHandoffSignals;
          const signals = Stream.merge(
            Stream.merge(Stream.fromSubscription(botSub), Stream.fromSubscription(inboxSub)),
            Stream.fromSubscription(handoffSub),
          );
          return Stream.concat(
            Stream.fromEffect(botListResult(input)),
            signals.pipe(
              Stream.buffer({ capacity: 1, strategy: "sliding" }),
              Stream.mapEffect(() => botListResult(input)),
            ),
          );
        }),
      ).pipe(Stream.mapError(operationError("Failed to subscribe to bots."))),
    [WS_METHODS.botsList]: botListResult,
    [WS_METHODS.botsGet]: (input: { readonly id: BotId }) =>
      bots.getSummary({ id: input.id }).pipe(
        Effect.mapError(operationError("Failed to load bot.", input.id)),
        Effect.flatMap((bot) =>
          bot === null ? Effect.fail(notFound(input.id)) : Effect.succeed({ bot }),
        ),
      ),
    [WS_METHODS.botsCreate]: (input: Parameters<typeof bots.create>[0]) =>
      bots.create(input).pipe(
        Effect.map((bot) => ({ bot })),
        Effect.mapError(operationError("Failed to create bot.")),
      ),
    [WS_METHODS.botsUpdate]: (input: BotUpdateInput) => {
      const { id, ...patch } = input;
      return bots.update({ id, ...patch }).pipe(
        Effect.tap((bot) =>
          input.preferredModelSelection === undefined || bot.archivedAt !== null
            ? Effect.void
            : syncMainThreadModelQuietly(bot),
        ),
        Effect.map((bot) => ({ bot })),
        Effect.mapError(operationError("Failed to update bot.", id)),
      );
    },
    [WS_METHODS.botsDelete]: (input: { readonly id: BotId }) =>
      bots.delete({ id: input.id }).pipe(
        Effect.mapError(operationError("Failed to delete bot.", input.id)),
        Effect.flatMap((deleted) =>
          deleted ? Effect.succeed({ id: input.id }) : Effect.fail(notFound(input.id)),
        ),
      ),
    [WS_METHODS.botsEnsureMainThread]: (input: { readonly botId: BotId }) =>
      ensureMainThread(input.botId),
    [WS_METHODS.botsInboxList]: (input: {
      readonly botId: BotId;
      readonly status?: "pending" | "resolved" | "dismissed" | "expired" | undefined;
    }) =>
      botStore.listInboxItems(input).pipe(
        Effect.map((items) => ({ items })),
        Effect.mapError(operationError("Failed to list the bot inbox.", input.botId)),
      ),
    [WS_METHODS.botsInboxRespond]: (input: BotInboxRespondInput) =>
      botEventRouter.respondToInboxItem(input).pipe(
        Effect.map((item) => ({ item })),
        Effect.mapError(operationError("Failed to respond to the bot inbox item.")),
      ),
    [WS_METHODS.botsInboxDismiss]: (input: {
      readonly botId: BotId;
      readonly itemId: Parameters<typeof botEventRouter.dismissInboxItem>[1];
    }) =>
      botEventRouter.dismissInboxItem(input.botId, input.itemId).pipe(
        Effect.map((item) => ({ item })),
        Effect.mapError(operationError("Failed to dismiss the bot inbox item.", input.botId)),
      ),
    [WS_METHODS.botsThreadsList]: Effect.fn("BotsRpcHandlers.threadsList")(function* (input: {
      readonly botId: BotId;
      readonly includeArchived?: boolean | undefined;
    }) {
      yield* requireBot(input.botId);
      const active = yield* projections
        .getShellSnapshot({ location: "active" })
        .pipe(Effect.mapError(operationError("Failed to list bot threads.", input.botId)));
      const archived =
        input.includeArchived === true
          ? yield* projections
              .getShellSnapshot({ location: "archive" })
              .pipe(Effect.mapError(operationError("Failed to list bot threads.", input.botId)))
          : { threads: [], archivedThreads: [] };
      const threads = [
        ...active.threads,
        ...active.archivedThreads,
        ...archived.threads,
        ...archived.archivedThreads,
      ];
      return {
        threadIds: threads
          .filter((thread) => thread.managedByBotId === input.botId)
          .map((thread) => thread.id),
      };
    }),
    [WS_METHODS.botsThreadsLaunch]: Effect.fn("BotsRpcHandlers.threadsLaunch")(function* (
      input: BotThreadsLaunchInput,
    ) {
      const bot = yield* requireActiveBot(input.botId);
      const threadId = yield* launchBotThread({
        bot,
        projectId: input.projectId,
        ...(input.title === undefined ? {} : { title: input.title }),
        message: input.message,
        ...(input.modelSelection === undefined ? {} : { modelSelection: input.modelSelection }),
      });
      return { threadId };
    }),
    [WS_METHODS.botsThreadsMove]: Effect.fn("BotsRpcHandlers.threadsMove")(function* (
      input: BotThreadsMoveInput,
    ) {
      return yield* moveThreadToBot({ ...input, commandId: yield* newCommandId }).pipe(
        Effect.provideService(BotStore.BotStore, botStore),
        Effect.provideService(ThreadManagementService.ThreadManagementService, threadManagement),
        Effect.mapError((error) =>
          error._tag === "BotThreadMoveRefusedError"
            ? new BotOperationError({ message: error.message, botId: input.toBotId })
            : new BotOperationError({
                message: "Failed to move the thread.",
                botId: input.toBotId,
                cause: error,
              }),
        ),
      );
    }),
    [WS_METHODS.botsMemoryList]: Effect.fn("BotsRpcHandlers.memoryList")(
      function* (input: { readonly botId: BotId }) {
        const bot = yield* requireBot(input.botId);
        const files = yield* botMemory.listFiles(bot);
        const identityDrift = yield* botMemory.identityDrift(bot);
        return { files, identityDrift };
      },
      Effect.mapError(operationError("Failed to list bot memory.")),
    ),
    [WS_METHODS.botsMemoryRead]: Effect.fn("BotsRpcHandlers.memoryRead")(
      function* (input: { readonly botId: BotId; readonly relativePath: string }) {
        const bot = yield* requireBot(input.botId);
        const file = yield* botMemory.readFile(bot, input.relativePath);
        return { file };
      },
      Effect.mapError(operationError("Failed to read bot memory.")),
    ),
    [WS_METHODS.botsMemoryWrite]: Effect.fn("BotsRpcHandlers.memoryWrite")(
      function* (input: {
        readonly botId: BotId;
        readonly relativePath: string;
        readonly content: string;
        readonly expectedSha256?: string | null | undefined;
      }) {
        const bot = yield* requireActiveBot(input.botId);
        const file = yield* botMemory.writeFile(bot, input);
        return { file };
      },
      Effect.mapError(operationError("Failed to write bot memory.")),
    ),
    [WS_METHODS.botsPlaybooksList]: Effect.fn("BotsRpcHandlers.playbooksList")(
      function* (input: { readonly botId: BotId }) {
        const bot = yield* requireBot(input.botId);
        const playbooks = yield* botMemory.listPlaybooks(bot);
        return { playbooks };
      },
      Effect.mapError(operationError("Failed to list bot playbooks.")),
    ),
    [WS_METHODS.botsPlaybooksSave]: Effect.fn("BotsRpcHandlers.playbooksSave")(
      function* (input: {
        readonly botId: BotId;
        readonly slug: string;
        readonly title: string;
        readonly description?: string | null | undefined;
        readonly content: string;
        readonly expectedSha256?: string | null | undefined;
      }) {
        const bot = yield* requireActiveBot(input.botId);
        const playbook = yield* botMemory.savePlaybook(bot, input);
        return { playbook };
      },
      Effect.mapError(operationError("Failed to save bot playbook.")),
    ),
    [WS_METHODS.botsHandoffsList]: Effect.fn("BotsRpcHandlers.handoffsList")(function* (input: {
      readonly botId: BotId;
      readonly activeOnly?: boolean | undefined;
    }) {
      yield* requireBot(input.botId);
      const handoffs = yield* botStore
        .listHandoffs({ botId: input.botId, activeOnly: input.activeOnly })
        .pipe(Effect.mapError(operationError("Failed to list bot handoffs.", input.botId)));
      return { handoffs };
    }),
    [WS_METHODS.botsHandoffsCreate]: Effect.fn("BotsRpcHandlers.handoffsCreate")(function* (
      input: Parameters<typeof botHandoffs.create>[0],
    ) {
      const fromBot = yield* requireActiveBot(input.fromBotId);
      const normalizedHandle = input.toHandle?.trim().toLowerCase();
      const targetBotId =
        input.toBotId ??
        (yield* botStore.getBotByHandle(normalizedHandle ?? "").pipe(
          Effect.mapError(operationError("Failed to resolve the handoff target.", input.fromBotId)),
          Effect.map((bot) => bot?.id),
        ));
      if (targetBotId === undefined) {
        return yield* new BotOperationError({
          message: "The handoff target bot could not be found.",
          botId: input.fromBotId,
        });
      }
      const targetBot = yield* requireActiveBot(targetBotId);
      const sourceShell = yield* projections
        .getThreadShell(input.sourceThreadId)
        .pipe(
          Effect.mapError(operationError("Failed to load the source thread.", input.fromBotId)),
        );
      if (sourceShell === null) {
        return yield* new BotOperationError({
          message: "The handoff source thread no longer exists.",
          botId: input.fromBotId,
        });
      }
      const handoff = yield* botHandoffs
        .create(input)
        .pipe(
          Effect.mapError(operationError("Failed to create the bot handoff.", input.fromBotId)),
        );
      const prompt = `${input.prompt}${input.summary == null ? "" : `\n\nContext:\n${input.summary}`}`;
      const targetShell = yield* liveThread(input.targetThreadId ?? targetBot.mainThreadId);
      const commandId = yield* newCommandId;
      const targetMessageId = MessageId.make(commandId);
      const targetThreadId = targetShell !== null ? targetShell.id : ThreadId.make(commandId);
      const started = yield* botHandoffs
        .start(handoff.id, targetThreadId, { targetMessageId })
        .pipe(
          Effect.onError(() => botHandoffs.cancel(handoff.id).pipe(Effect.ignore)),
          Effect.mapError(operationError("Failed to start the bot handoff.", input.fromBotId)),
        );
      const delivery = Effect.gen(function* () {
        if (targetShell !== null) {
          const sent = yield* threadManagement.sendToThread({
            projectId: targetShell.projectId,
            commandId,
            threadId: targetShell.id,
            messageId: targetMessageId,
            senderThreadId: input.sourceThreadId,
            text: prompt,
            attachments: [],
            mode: "queue",
            createdBy: "user",
            creationSource: "server",
          });
          return sent?.run?.id;
        }
        yield* launchBotThread({
          bot: targetBot,
          commandId,
          threadId: targetThreadId,
          messageId: targetMessageId,
          senderThreadId: input.sourceThreadId,
          projectId: targetBot.assignedProjectIds[0] ?? sourceShell.projectId,
          title: `Handoff from @${fromBot.handle}`,
          message: prompt,
        });
        return undefined;
      }).pipe(
        Effect.mapError(operationError("Failed to deliver the bot handoff.", input.fromBotId)),
      );
      const deliveredRunId = yield* delivery.pipe(
        Effect.onError(() => botHandoffs.cancel(handoff.id).pipe(Effect.ignore)),
      );
      const correlated =
        deliveredRunId === undefined
          ? started
          : yield* botHandoffs
              .start(handoff.id, targetThreadId, { targetMessageId, targetRunId: deliveredRunId })
              .pipe(Effect.orElseSucceed(() => started));
      return { handoff: correlated };
    }),
    [WS_METHODS.botsWorkflowStart]: (input: BotWorkflowStartInput) =>
      invokeWorkflow<PreviewAutomationWorkflowStartResult>({
        request: input,
        operation: "workflowStart",
      }).pipe(Effect.map((result) => ({ tabId: result.tabId, startedAt: result.startedAt }))),
    [WS_METHODS.botsWorkflowStop]: (input: BotWorkflowStopInput) =>
      invokeWorkflow<PreviewAutomationWorkflowResult & { readonly tabId?: string }>({
        request: input,
        operation: "workflowStop",
      }).pipe(
        Effect.map((result) => ({
          tabId: result.tabId ?? input.tabId ?? "",
          startedAt: result.startedAt,
          stoppedAt: result.stoppedAt,
          startUrl: result.startUrl,
          steps: result.steps,
          markdown: result.markdown,
        })),
      ),
    [WS_METHODS.botsSettingsGet]: (_input: Record<string, never>) =>
      bots.getSettings.pipe(
        Effect.map((settings) => ({ settings })),
        Effect.mapError(operationError("Failed to load bot settings.")),
      ),
    [WS_METHODS.botsSettingsUpdate]: (input: BotSettingsUpdateInput) =>
      bots.updateSettings(input).pipe(
        // Bots without their own model follow the new default from their next turn.
        Effect.tap(() =>
          bots.list().pipe(
            Effect.flatMap((records) =>
              Effect.forEach(
                records.filter((bot) => bot.preferredModelSelection === null),
                syncMainThreadModelQuietly,
                { discard: true },
              ),
            ),
            Effect.ignore,
          ),
        ),
        Effect.map((settings) => ({ settings })),
        Effect.mapError(operationError("Failed to save bot settings.")),
      ),
    [WS_METHODS.botsConnectedAppsConfigure]: (input: BotConnectedAppConfigureInput) =>
      botConnectedApps.configureApp(input).pipe(
        Effect.map((entry) => ({ entry })),
        Effect.mapError(operationError("Failed to configure the connected app.")),
      ),
    [WS_METHODS.botsConnectedAppsCatalog]: (_input: Record<string, never>) =>
      botConnectedApps.listCatalog().pipe(
        Effect.map((apps) => ({ apps })),
        Effect.mapError(operationError("Failed to list connected apps.")),
      ),
    [WS_METHODS.botsConnectedAppsSetupRecipe]: (input: { readonly appId: string }) =>
      botConnectedApps.getSetupRecipe(input.appId).pipe(
        Effect.map((recipe) => ({ recipe })),
        Effect.mapError(operationError("Failed to load the connected app setup recipe.")),
      ),
  };
}
