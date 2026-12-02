import {
  BotOperationError,
  DEFAULT_PROVIDER_INTERACTION_MODE,
  DEFAULT_RUNTIME_MODE,
  type BotId,
  type BotRecord,
  type BotThreadsLaunchInput,
  type CommandId,
  type MessageId,
  type ModelSelection,
  type Project,
  type ProjectId,
  type RuntimeMode,
  type ThreadId,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

import type * as BotService from "./BotService.ts";
import { botMainThreadTitle } from "./BotIdentity.ts";
import { resolveBotDefaultModelSelection } from "./BotModelSelection.ts";
import type * as ManagedProjectFolders from "../project/ManagedProjectFolders.ts";
import type * as ProjectService from "../project/ProjectService.ts";
import type * as ProviderRegistry from "../provider/ProviderRegistry.ts";
import type * as ThreadLaunchService from "../orchestration-v2/ThreadLaunchService.ts";
import type * as ServerSettings from "../serverSettings.ts";

const isBotOperationError = Schema.is(BotOperationError);

const operationError = (message: string, botId?: BotId) => (cause: unknown) =>
  isBotOperationError(cause)
    ? cause
    : new BotOperationError({
        message,
        ...(botId === undefined ? {} : { botId }),
        cause,
      });

const missingModelSelection = (botId: BotId) =>
  new BotOperationError({
    message: "Choose a model for this bot before launching a thread.",
    botId,
  });

export function makeBotThreadLauncher({
  bots,
  managedFolders,
  projectService,
  providerRegistry,
  serverSettings,
  threadLaunch,
  newCommandId,
}: {
  readonly bots: BotService.BotService["Service"];
  readonly managedFolders: ManagedProjectFolders.ManagedProjectFolders["Service"];
  readonly projectService: ProjectService.ProjectService["Service"];
  readonly providerRegistry: ProviderRegistry.ProviderRegistry["Service"];
  readonly serverSettings: ServerSettings.ServerSettingsService["Service"];
  readonly threadLaunch: ThreadLaunchService.ThreadLaunchService["Service"];
  readonly newCommandId: Effect.Effect<CommandId>;
}) {
  const projectForBot = Effect.fn("BotThreadLauncher.projectForBot")(function* (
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

  const modelForBot = Effect.fn("BotThreadLauncher.modelForBot")(function* (
    bot: BotRecord,
    project: Project | null,
    explicit?: BotThreadsLaunchInput["modelSelection"],
    fallback?: ModelSelection,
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
    return resolved ?? fallback ?? (yield* missingModelSelection(bot.id));
  });

  const launchBotThread = Effect.fn("BotThreadLauncher.launchBotThread")(function* (input: {
    readonly bot: BotRecord;
    readonly commandId?: CommandId | undefined;
    readonly threadId?: ThreadId | undefined;
    readonly messageId?: MessageId | undefined;
    readonly senderThreadId?: ThreadId | undefined;
    readonly projectId?: ProjectId | undefined;
    readonly title?: string | undefined;
    readonly message?: string | undefined;
    readonly fallbackModel?: ModelSelection | undefined;
    readonly runtimeMode?: RuntimeMode | undefined;
    readonly createdBy?: "agent" | undefined;
    readonly modelSelection?: BotThreadsLaunchInput["modelSelection"] | undefined;
  }) {
    const bot = input.bot;
    const target = yield* projectForBot(bot, input.projectId);
    const projectId = target.projectId;
    const modelSelection = yield* modelForBot(
      bot,
      target.project,
      input.modelSelection,
      input.fallbackModel,
    );
    const commandId = input.commandId ?? (yield* newCommandId);
    const result = yield* threadLaunch
      .launch({
        commandId,
        ...(input.threadId === undefined ? {} : { threadId: input.threadId }),
        projectId,
        title: input.title ?? `${bot.name}`,
        titleRenamed: input.title !== undefined,
        modelSelection,
        runtimeMode: input.runtimeMode ?? bot.defaultRuntimeMode ?? DEFAULT_RUNTIME_MODE,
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
        createdBy: input.createdBy ?? "user",
        creationSource: input.createdBy === "agent" ? "mcp" : "server",
      })
      .pipe(Effect.mapError(operationError("Failed to launch the bot thread.", bot.id)));
    return result.threadId;
  });

  const createMainThread = Effect.fn("BotThreadLauncher.createMainThread")(function* (
    bot: BotRecord,
    fallbackModel?: ModelSelection,
    runtimeMode?: RuntimeMode,
  ) {
    const threadId = yield* launchBotThread({
      bot,
      title: botMainThreadTitle(bot.name),
      fallbackModel,
      runtimeMode,
    });
    yield* bots
      .setMainThreadId({ id: bot.id, threadId })
      .pipe(Effect.mapError(operationError("Failed to save the bot main thread.", bot.id)));
    return threadId;
  });

  return { modelForBot, launchBotThread, createMainThread };
}
