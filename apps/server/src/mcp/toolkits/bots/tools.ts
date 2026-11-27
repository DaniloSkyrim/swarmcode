import {
  BotHandoffCreateInput,
  BotHandoffId,
  BotHandoffStatus,
  BotId,
  BotMemoryFile,
  BotMemoryReadInput,
  BotMemoryWriteInput,
  BotPlaybook,
  BotPlaybookSaveInput,
  BotThreadsLaunchInput,
  BotThreadsListInput,
  ModelSelection,
  NonNegativeInt,
  OrchestrationV2ShellThreadStatus,
  OrchestrationV2ThreadLaunchWorkspaceStrategy,
  OrchestratorMcpEnvironmentTarget,
  OrchestratorMcpFailure,
  ProjectId,
  ThreadId,
  TrimmedNonEmptyString,
} from "@t3tools/contracts";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as FileSystem from "effect/FileSystem";
import * as Schema from "effect/Schema";
import { McpSchema, Tool, Toolkit } from "effect/ai";

import * as BotHandoffService from "../../../bots/BotHandoffService.ts";
import * as BotMemoryService from "../../../bots/BotMemoryService.ts";
import * as BotService from "../../../bots/BotService.ts";
import * as BotStore from "../../../bots/BotStore.ts";
import * as ThreadLaunchService from "../../../orchestration-v2/ThreadLaunchService.ts";
import * as ThreadManagementService from "../../../orchestration-v2/ThreadManagementService.ts";
import * as ProjectionStore from "../../../orchestration-v2/ProjectionStore.ts";
import * as ServerConfig from "../../../config.ts";
import * as DocumentText from "../../../provider/DocumentText.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";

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
  assignedProjectIds: Schema.Array(ProjectId),
  browserProfileId: Schema.NullOr(Schema.String),
  preferredModelSelection: Schema.NullOr(ModelSelection),
});

const BotListTool = Tool.make("bot_list", {
  ...shared,
  description:
    "List non-archived bots: ids, handles, titles, assigned projects, browser profiles, and preferred models.",
  parameters: Schema.Struct({
    environmentId: OrchestratorMcpEnvironmentTarget,
  }),
  success: Schema.Struct({ bots: Schema.Array(botSummary) }),
})
  .annotate(Tool.Title, "List bots")
  .annotate(Tool.Strict, true)
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenWithoutBots);

const BotSpawnThreadTool = Tool.make("bot_spawn_thread", {
  ...shared,
  description:
    "Start a thread managed by a bot in one of its assigned projects. `modelSelection` defaults to the bot's preferred model; omit `workspaceStrategy` for the project root.",
  parameters: Schema.Struct({
    environmentId: OrchestratorMcpEnvironmentTarget,
    ...BotThreadsLaunchInput.fields,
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
  .annotate(Tool.OpenWorld, true)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenWithoutBots);

const botThread = Schema.Struct({
  threadId: ThreadId,
  projectId: ProjectId,
  title: TrimmedNonEmptyString,
  status: OrchestrationV2ShellThreadStatus,
  pendingApprovalsCount: NonNegativeInt,
  pendingQuestionsCount: NonNegativeInt,
  link: Schema.optional(Schema.String),
});
const BotListThreadsTool = Tool.make("bot_list_threads", {
  ...shared,
  description:
    "List threads managed by a bot, with thread status and pending approval/question counts from its inbox.",
  parameters: Schema.Struct({
    environmentId: OrchestratorMcpEnvironmentTarget,
    ...BotThreadsListInput.fields,
  }),
  success: Schema.Struct({ threads: Schema.Array(botThread) }),
  dependencies: [...shared.dependencies, ProjectionStore.ProjectionStoreV2],
})
  .annotate(Tool.Title, "List bot threads")
  .annotate(Tool.Strict, true)
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenWithoutBots);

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

export const BotsToolkit = Toolkit.make(
  BotListTool,
  BotSpawnThreadTool,
  BotListThreadsTool,
  BotHandoffTool,
  BotMemoryReadTool,
  BotMemoryWriteTool,
  BotPlaybookListTool,
  BotPlaybookSaveTool,
);
