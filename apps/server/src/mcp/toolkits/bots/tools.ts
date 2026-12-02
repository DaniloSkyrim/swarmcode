import {
  BotFactoryCreateInput,
  BotFactoryUpdateInput,
  BotHandoffCreateInput,
  BotHandoffId,
  BotHandoffStatus,
  BotHandle,
  BotId,
  BotMemoryFile,
  BotMemoryReadInput,
  BotMemoryWriteInput,
  BotPlaybook,
  EnvironmentId,
  BotPlaybookSaveInput,
  BotThreadsMoveInput,
  BotThreadsMoveResult,
  ModelSelection,
  NonNegativeInt,
  OrchestrationV2ShellThreadStatus,
  OrchestrationV2ThreadLaunchWorkspaceStrategy,
  OrchestratorMcpEnvironmentTarget,
  OrchestratorMcpFailure,
  ProjectId,
  RuntimeMode,
  ScheduledTaskId,
  IsoDateTime,
  ThreadId,
  TrimmedNonEmptyString,
  MessageId,
} from "@t3tools/contracts";
import * as Context from "effect/Context";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Schema from "effect/Schema";
import { McpSchema, Tool, Toolkit } from "effect/ai";

import * as BotConnectedAppsService from "../../../bots/BotConnectedAppsService.ts";
import * as BotHandoffService from "../../../bots/BotHandoffService.ts";
import * as ConnectedAppMcpClient from "../../../bots/ConnectedAppMcpClient.ts";
import * as BotMemoryService from "../../../bots/BotMemoryService.ts";
import * as BotService from "../../../bots/BotService.ts";
import * as BotStore from "../../../bots/BotStore.ts";
import * as ThreadLaunchService from "../../../orchestration-v2/ThreadLaunchService.ts";
import * as ThreadManagementService from "../../../orchestration-v2/ThreadManagementService.ts";
import * as ProjectionStore from "../../../orchestration-v2/ProjectionStore.ts";
import * as ManagedProjectFolders from "../../../project/ManagedProjectFolders.ts";
import * as ProjectService from "../../../project/ProjectService.ts";
import * as ProviderRegistry from "../../../provider/ProviderRegistry.ts";
import * as ScheduledTasks from "../../../scheduledTasks/ScheduledTaskService.ts";
import * as ServerSettings from "../../../serverSettings.ts";
import * as ServerConfig from "../../../config.ts";
import * as DocumentText from "../../../provider/DocumentText.ts";
import * as McpClientInput from "../../McpClientInput.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";

/**
 * `McpSchema.EnabledWhen` for factory tools: threads act as themselves, and a linked
 * environment acts for the thread that called there. Other outside clients have no thread.
 */
const hiddenFromOutsideClientsButLinks = (): boolean => {
  const fiber = Fiber.getCurrent();
  const scope =
    fiber && Context.getOrUndefined(fiber.context, McpInvocationContext.McpInvocationContext);
  return scope === undefined || scope.thread !== undefined || scope.client?.linked === true;
};

const shared = {
  failure: OrchestratorMcpFailure,
  failureMode: "return" as const,
  dependencies: [
    McpInvocationContext.McpInvocationContext,
    BotService.BotService,
    BotStore.BotStore,
    BotMemoryService.BotMemoryService,
    SecureRandom.SecureRandom,
  ],
};

const botSummary = Schema.Struct({
  id: BotId,
  name: TrimmedNonEmptyString,
  handle: TrimmedNonEmptyString,
  title: Schema.optional(TrimmedNonEmptyString),
  description: Schema.optional(TrimmedNonEmptyString),
  mainThreadId: Schema.NullOr(ThreadId),
  defaultRuntimeMode: Schema.NullOr(RuntimeMode),
  assignedProjectIds: Schema.Array(ProjectId),
  browserProfileId: Schema.NullOr(Schema.String),
  preferredModelSelection: Schema.NullOr(ModelSelection),
  connectedAppIds: Schema.Array(TrimmedNonEmptyString),
  skillNames: Schema.Array(TrimmedNonEmptyString),
  canCreateBots: Schema.Boolean,
});

const BotListTool = Tool.make("bot_list", {
  ...shared,
  description:
    "List non-archived bots with their main thread, project, model, app, browser, skill and factory settings.",
  parameters: Schema.Struct({
    environmentId: OrchestratorMcpEnvironmentTarget,
  }),
  success: Schema.Struct({ bots: Schema.Array(botSummary) }),
})
  .annotate(Tool.Title, "List bots")
  .annotate(Tool.Strict, true)
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false);

/** What resolving a bot's model reads: settings, providers and the project. */
const modelDependencies = [
  ServerSettings.ServerSettingsService,
  ProviderRegistry.ProviderRegistry,
  ProjectService.ProjectService,
];

const factoryDependencies = [
  ...shared.dependencies,
  ProjectionStore.ProjectionStoreV2,
  ThreadManagementService.ThreadManagementService,
];
const factoryResult = Schema.Struct({ id: BotId, handle: BotHandle, link: Schema.String });

const BotCreateTool = Tool.make("bot_create", {
  ...shared,
  description:
    "Create a persistent R3 bot once the user approves it. Read bot_design_guide first. Pass name and rolePrompt, plus optional playbooks and routines that schedule one. Optional firstTask starts its first job in a thread it manages. Omit preferredModelSelection unless the user explicitly asked for a specific model. The factory cannot grant itself access or install templates.",
  parameters: Schema.Struct({
    environmentId: OrchestratorMcpEnvironmentTarget,
    ...BotFactoryCreateInput.fields,
  }),
  success: Schema.Struct({
    ...factoryResult.fields,
    mainThreadId: ThreadId,
    threadId: Schema.optional(ThreadId),
  }),
  dependencies: [
    ...factoryDependencies,
    ...modelDependencies,
    ScheduledTasks.ScheduledTaskService,
    ThreadLaunchService.ThreadLaunchService,
    ManagedProjectFolders.ManagedProjectFolders,
  ],
})
  .annotate(Tool.Title, "Create an R3 bot")
  .annotate(Tool.Strict, true)
  .annotate(Tool.Destructive, true)
  .annotate(McpClientInput.AsksPerson, true)
  .annotate(McpSchema.EnabledWhen, hiddenFromOutsideClientsButLinks);

const BotUpdateTool = Tool.make("bot_update", {
  ...shared,
  description:
    "Update an R3 bot by id. Omitted fields keep their values. archived=true archives it, archived=false restores it. Read bot_design_guide for permissions and field meanings.",
  parameters: Schema.Struct({
    environmentId: OrchestratorMcpEnvironmentTarget,
    ...BotFactoryUpdateInput.fields,
  }),
  success: factoryResult,
  dependencies: [...factoryDependencies, ...modelDependencies],
})
  .annotate(Tool.Title, "Update an R3 bot")
  .annotate(Tool.Strict, true)
  .annotate(Tool.Destructive, true)
  .annotate(McpSchema.EnabledWhen, hiddenFromOutsideClientsButLinks);

const BotDesignGuideTool = Tool.make("bot_design_guide", {
  ...shared,
  description:
    "Read the R3 bot design guide, including field meanings, permissions and worked examples.",
  parameters: Schema.Struct({ environmentId: OrchestratorMcpEnvironmentTarget }),
  success: Schema.Struct({ guide: Schema.String }),
})
  .annotate(Tool.Title, "Read the R3 bot design guide")
  .annotate(Tool.Strict, true)
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false);

const BotHatchSetupTool = Tool.make("bot_hatch_setup", {
  ...shared,
  description:
    "Set up the built-in Hatch bot's two standing healthchecks from Hatch's interactive thread. Existing routines keep their settings.",
  parameters: Schema.Struct({ botId: Schema.optional(BotId) }),
  success: Schema.Struct({
    routines: Schema.Array(Schema.Struct({ id: ScheduledTaskId, created: Schema.Boolean })),
    offerCheckup: Schema.Boolean,
  }),
  dependencies: [...factoryDependencies, ...modelDependencies, ScheduledTasks.ScheduledTaskService],
})
  .annotate(Tool.Title, "Set up Hatch healthchecks")
  .annotate(Tool.Strict, true)
  .annotate(Tool.Destructive, true)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenWithoutBots);

const BotOpenTool = Tool.make("bot_open", {
  ...shared,
  description:
    "Open a bot's main thread by `botId` or `handle`, creating it if needed, and optionally send a message.",
  parameters: Schema.Struct({
    environmentId: OrchestratorMcpEnvironmentTarget,
    botId: Schema.optional(BotId),
    handle: Schema.optional(TrimmedNonEmptyString),
    message: Schema.optional(TrimmedNonEmptyString),
    projectId: Schema.optional(ProjectId),
    modelSelection: Schema.optional(ModelSelection).annotate({
      description: "Omit unless the user asked for a specific model; follows the bot's model.",
    }),
  }),
  success: Schema.Struct({
    botId: BotId,
    handle: TrimmedNonEmptyString,
    threadId: ThreadId,
    link: Schema.String,
    created: Schema.Boolean,
    messageId: Schema.optional(MessageId),
  }),
  dependencies: [
    ...shared.dependencies,
    ...modelDependencies,
    ManagedProjectFolders.ManagedProjectFolders,
    ThreadLaunchService.ThreadLaunchService,
    ThreadManagementService.ThreadManagementService,
    ServerConfig.ServerConfig,
    DocumentText.DocumentText,
    FileSystem.FileSystem,
  ],
})
  .annotate(Tool.Title, "Open a bot thread")
  .annotate(Tool.Strict, true)
  .annotate(Tool.Destructive, true)
  .annotate(Tool.OpenWorld, true);

const BotSpawnThreadTool = Tool.make("bot_spawn_thread", {
  ...shared,
  description:
    "Start a thread managed by a bot (`botId` or `handle`) in one of its assigned projects. `modelSelection` defaults to the bot's preferred model; omit `workspaceStrategy` for the project root. Settle the thread with t3_thread_organize when its work is finished.",
  parameters: Schema.Struct({
    environmentId: OrchestratorMcpEnvironmentTarget,
    botId: Schema.optional(BotId),
    handle: Schema.optional(TrimmedNonEmptyString),
    projectId: Schema.optional(ProjectId),
    title: Schema.optional(TrimmedNonEmptyString),
    message: Schema.String,
    modelSelection: Schema.optional(ModelSelection).annotate({
      description: "Omit unless the user asked for a specific model; follows the bot's model.",
    }),
    workspaceStrategy: Schema.optional(OrchestrationV2ThreadLaunchWorkspaceStrategy),
  }),
  success: Schema.Struct({
    threadId: ThreadId,
    link: Schema.optional(Schema.String),
    projectId: ProjectId,
    modelSelection: ModelSelection,
  }),
  dependencies: [
    ...shared.dependencies,
    ...modelDependencies,
    ManagedProjectFolders.ManagedProjectFolders,
    ThreadLaunchService.ThreadLaunchService,
    ThreadManagementService.ThreadManagementService,
    ServerConfig.ServerConfig,
    DocumentText.DocumentText,
    FileSystem.FileSystem,
  ],
})
  .annotate(Tool.Title, "Spawn a bot thread")
  .annotate(Tool.Strict, true)
  .annotate(Tool.Destructive, true)
  .annotate(Tool.OpenWorld, true);

const botThread = Schema.Struct({
  threadId: ThreadId,
  projectId: ProjectId,
  title: TrimmedNonEmptyString,
  status: OrchestrationV2ShellThreadStatus,
  settled: Schema.Boolean,
  updatedAt: IsoDateTime,
  isMainThread: Schema.Boolean,
  pendingApprovalsCount: NonNegativeInt,
  pendingQuestionsCount: NonNegativeInt,
  link: Schema.optional(Schema.String),
  /** Set for a thread on a linked environment. */
  environmentId: Schema.optional(EnvironmentId),
});
const BotListThreadsTool = Tool.make("bot_list_threads", {
  ...shared,
  description:
    "List threads managed by a bot (`botId` or `handle`), including its threads on linked environments (those carry `environmentId`), with thread status, whether each is settled, and pending approval/question counts. Settle finished threads with t3_thread_organize.",
  parameters: Schema.Struct({
    environmentId: OrchestratorMcpEnvironmentTarget,
    botId: Schema.optional(BotId),
    handle: Schema.optional(TrimmedNonEmptyString),
    includeArchived: Schema.optional(Schema.Boolean),
  }),
  success: Schema.Struct({
    threads: Schema.Array(botThread),
    /** Linked environments that did not answer, so their threads are missing. */
    unreachableEnvironments: Schema.optional(Schema.Array(Schema.String)),
  }),
  dependencies: [...shared.dependencies, ProjectionStore.ProjectionStoreV2],
})
  .annotate(Tool.Title, "List bot threads")
  .annotate(Tool.Strict, true)
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false);

const BotHandoffTool = Tool.make("bot_handoff", {
  ...shared,
  description:
    "Hand a task from one bot to another. Exactly one of `toBotId` or `toHandle` is required. The target bot receives it in its main thread or a new managed thread.",
  parameters: Schema.Struct({
    environmentId: OrchestratorMcpEnvironmentTarget,
    fromBotId: BotHandoffCreateInput.fields.fromBotId,
    toBotId: BotHandoffCreateInput.fields.toBotId,
    toHandle: BotHandoffCreateInput.fields.toHandle,
    sourceThreadId: BotHandoffCreateInput.fields.sourceThreadId,
    prompt: BotHandoffCreateInput.fields.prompt,
    summary: BotHandoffCreateInput.fields.summary,
  }),
  success: Schema.Struct({
    handoffId: BotHandoffId,
    targetBotId: BotId,
    targetThreadId: ThreadId,
    status: BotHandoffStatus,
  }),
  dependencies: [
    ...shared.dependencies,
    ...modelDependencies,
    BotHandoffService.BotHandoffService,
    ThreadLaunchService.ThreadLaunchService,
    ThreadManagementService.ThreadManagementService,
    ProjectionStore.ProjectionStoreV2,
    ServerConfig.ServerConfig,
    DocumentText.DocumentText,
    FileSystem.FileSystem,
  ],
})
  .annotate(Tool.Title, "Hand off between bots")
  .annotate(Tool.Strict, true)
  .annotate(Tool.Destructive, true)
  .annotate(Tool.OpenWorld, true)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenWithoutBots);

const BotTransferThreadTool = Tool.make("bot_transfer_thread", {
  ...shared,
  description:
    "Hand an existing thread to a bot: move it from the bot that manages it, or assign a thread no bot manages. It then shows under that bot, and that bot's inbox gets its approvals and questions. A running turn keeps running; only the managing bot changes. A bot's thread can move only threads its bot manages, or adopt an unmanaged thread for itself. A bot's main thread stays with it. To give another bot a new task instead, use bot_handoff.",
  parameters: Schema.Struct({
    environmentId: OrchestratorMcpEnvironmentTarget,
    threadId: BotThreadsMoveInput.fields.threadId,
    toBotId: BotThreadsMoveInput.fields.toBotId,
  }),
  success: BotThreadsMoveResult,
  dependencies: [...shared.dependencies, ThreadManagementService.ThreadManagementService],
})
  .annotate(Tool.Title, "Move or assign a thread to a bot")
  .annotate(Tool.Strict, true)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, true)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenWithoutBots);

const BotMemoryReadTool = Tool.make("bot_memory_read", {
  ...shared,
  description:
    "Read a bot memory file: IDENTITY.md, MEMORY.md, topics/<slug>.md, or playbooks/<slug>.md.",
  parameters: Schema.Struct({
    environmentId: OrchestratorMcpEnvironmentTarget,
    ...BotMemoryReadInput.fields,
  }),
  success: Schema.Struct({ file: Schema.NullOr(BotMemoryFile) }),
})
  .annotate(Tool.Title, "Read bot memory")
  .annotate(Tool.Strict, true)
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenWithoutBots);

const BotMemoryWriteTool = Tool.make("bot_memory_write", {
  ...shared,
  dependencies: [...shared.dependencies, ThreadManagementService.ThreadManagementService],
  description:
    "Write MEMORY.md or topics/<slug>.md for a bot. `expectedSha256` enables optimistic concurrency; paths cannot leave the bot memory root.",
  parameters: Schema.Struct({
    environmentId: OrchestratorMcpEnvironmentTarget,
    ...BotMemoryWriteInput.fields,
  }),
  success: Schema.Struct({ file: BotMemoryFile }),
})
  .annotate(Tool.Title, "Write bot memory")
  .annotate(Tool.Strict, true)
  .annotate(Tool.Destructive, true)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenWithoutBots);

const BotPlaybookListTool = Tool.make("bot_playbook_list", {
  ...shared,
  description: "List a bot's Markdown playbooks.",
  parameters: Schema.Struct({
    environmentId: OrchestratorMcpEnvironmentTarget,
    botId: BotId,
  }),
  success: Schema.Struct({ playbooks: Schema.Array(BotPlaybook) }),
})
  .annotate(Tool.Title, "List bot playbooks")
  .annotate(Tool.Strict, true)
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenWithoutBots);

const BotPlaybookSaveTool = Tool.make("bot_playbook_save", {
  ...shared,
  dependencies: [...shared.dependencies, ThreadManagementService.ThreadManagementService],
  description:
    "Save a Markdown playbook for a bot, with optional `expectedSha256` concurrency checking.",
  parameters: Schema.Struct({
    environmentId: OrchestratorMcpEnvironmentTarget,
    ...BotPlaybookSaveInput.fields,
  }),
  success: Schema.Struct({ playbook: BotPlaybook }),
})
  .annotate(Tool.Title, "Save a bot playbook")
  .annotate(Tool.Strict, true)
  .annotate(Tool.Destructive, true)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenWithoutBots);

const appDependencies = [
  ...factoryDependencies,
  BotConnectedAppsService.BotConnectedAppsService,
  ConnectedAppMcpClient.ConnectedAppMcpClient,
];
const appId = Schema.String.check(Schema.isMinLength(1));

const BotAppToolsTool = Tool.make("bot_app_tools", {
  ...shared,
  description:
    "List the tools of an app connected to this bot through R3, filtered to the bot's scope for it.",
  parameters: Schema.Struct({ appId }),
  success: Schema.Struct({
    scope: Schema.Literals(["read", "write"]),
    tools: Schema.Array(
      Schema.Struct({
        name: Schema.String,
        description: Schema.optional(Schema.String),
        readOnly: Schema.Boolean,
        inputSchema: Schema.optional(Schema.Unknown),
      }),
    ),
  }),
  dependencies: appDependencies,
})
  .annotate(Tool.Title, "List a connected app's tools")
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.OpenWorld, true)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenWithoutBots);

const BotAppCallTool = Tool.make("bot_app_call", {
  ...shared,
  description:
    "Call a tool from bot_app_tools on that connected app. Follow the app's scope and confirm outbound actions with the user first.",
  parameters: Schema.Struct({
    appId,
    tool: Schema.String.check(Schema.isMinLength(1)),
    arguments: Schema.Record(Schema.String, Schema.Unknown),
  }),
  success: Schema.Struct({
    text: Schema.String,
    isError: Schema.Boolean,
    structuredContent: Schema.optional(Schema.Unknown),
  }),
  dependencies: appDependencies,
})
  .annotate(Tool.Title, "Call a connected app's tool")
  .annotate(Tool.Destructive, true)
  .annotate(Tool.OpenWorld, true)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenWithoutBots);

export const BotsToolkit = Toolkit.make(
  BotDesignGuideTool,
  BotCreateTool,
  BotUpdateTool,
  BotHatchSetupTool,
  BotListTool,
  BotOpenTool,
  BotSpawnThreadTool,
  BotListThreadsTool,
  BotHandoffTool,
  BotTransferThreadTool,
  BotMemoryReadTool,
  BotMemoryWriteTool,
  BotPlaybookListTool,
  BotPlaybookSaveTool,
  BotAppToolsTool,
  BotAppCallTool,
);
