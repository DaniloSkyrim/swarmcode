import * as Schema from "effect/Schema";

import { BotBeePersonality } from "./agy.ts";
import {
  BotHandoffId,
  BotId,
  BotInboxItemId,
  BotPlaybookId,
  EnvironmentId,
  ForwardCompatibleArray,
  IsoDateTime,
  MessageId,
  NonNegativeInt,
  ProjectId,
  RunId,
  ThreadId,
  TrimmedNonEmptyString,
} from "./baseSchemas.ts";
import { ModelSelection } from "./modelSelection.ts";
import { OrchestrationV2LinkOrigin } from "./orchestrationV2.ts";
import {
  ProviderApprovalDecision,
  ProviderUserInputAnswers,
  RuntimeMode,
} from "./providerPolicy.ts";
import { PreviewTabId } from "./preview.ts";
import { PreviewAutomationWorkflowStep } from "./previewAutomation.ts";

export const BOT_MENTION_KIND = "r3-bot";

export const BOT_HANDLE_PATTERN = /^[a-z0-9][a-z0-9-_]{0,31}$/;
export const BotHandle = TrimmedNonEmptyString.check(Schema.isPattern(BOT_HANDLE_PATTERN));
export type BotHandle = typeof BotHandle.Type;

const Sha256Hex = TrimmedNonEmptyString.check(Schema.isPattern(/^[0-9a-f]{64}$/));
const BotName = TrimmedNonEmptyString.check(Schema.isMaxLength(100));
const BotTitle = TrimmedNonEmptyString.check(Schema.isMaxLength(160));
const BotSlug = TrimmedNonEmptyString.check(Schema.isPattern(/^[a-z0-9][a-z0-9-_]{0,63}$/));

export const BotAvatar = Schema.Struct({
  kind: Schema.Literals(["icon", "emoji", "monogram"]),
  value: TrimmedNonEmptyString.check(Schema.isMaxLength(128)),
  color: TrimmedNonEmptyString.check(Schema.isMaxLength(64)),
});
export type BotAvatar = typeof BotAvatar.Type;

export const BotActivityStatus = Schema.Literals([
  "idle",
  "working",
  "needs_approval",
  "needs_input",
  "error",
]);
export type BotActivityStatus = typeof BotActivityStatus.Type;

export const BotProvenance = Schema.Union([
  Schema.Struct({ kind: Schema.Literal("user"), createdAt: IsoDateTime }),
  Schema.Struct({
    kind: Schema.Literal("thread"),
    threadId: ThreadId,
    threadTitle: Schema.String,
    /** Set when a linked environment's thread created it; `threadId` is that environment's. */
    linkOrigin: Schema.optional(OrchestrationV2LinkOrigin),
    createdAt: IsoDateTime,
  }),
  Schema.Struct({
    kind: Schema.Literal("bot"),
    botId: BotId,
    handle: BotHandle,
    threadId: ThreadId,
    threadTitle: Schema.String,
    createdAt: IsoDateTime,
  }),
]);
export type BotProvenance = typeof BotProvenance.Type;

export const BotTemplate = Schema.Literal("hatch");
export type BotTemplate = typeof BotTemplate.Type;

export const BotRecord = Schema.Struct({
  id: BotId,
  name: BotName,
  handle: BotHandle,
  title: Schema.optional(BotTitle),
  description: Schema.optional(Schema.String),
  rolePrompt: Schema.String,
  identityHash: Sha256Hex,
  avatar: BotAvatar,
  bee: Schema.optional(BotBeePersonality),
  preferredModelSelection: Schema.NullOr(ModelSelection),
  defaultRuntimeMode: Schema.NullOr(RuntimeMode),
  assignedProjectIds: Schema.Array(ProjectId),
  skillNames: Schema.Array(TrimmedNonEmptyString),
  connectedAppIds: Schema.Array(TrimmedNonEmptyString),
  browserProfileId: Schema.NullOr(Schema.String),
  mainThreadId: Schema.NullOr(ThreadId),
  memoryRoot: Schema.String,
  createdAt: IsoDateTime,
  updatedAt: IsoDateTime,
  archivedAt: Schema.NullOr(IsoDateTime),
  provenance: Schema.optional(BotProvenance),
  canCreateBots: Schema.optional(Schema.Boolean),
  template: Schema.optional(BotTemplate),
});
export type BotRecord = typeof BotRecord.Type;

export const BotLiveState = Schema.Struct({
  activity: BotActivityStatus,
  pendingApprovalsCount: NonNegativeInt,
  pendingQuestionsCount: NonNegativeInt,
  activeThreadsCount: NonNegativeInt,
  unreadCount: NonNegativeInt,
  identityDrift: Schema.Boolean,
});
export type BotLiveState = typeof BotLiveState.Type;

export const BotSummary = Schema.Struct({
  ...BotRecord.fields,
  ...BotLiveState.fields,
});
export type BotSummary = typeof BotSummary.Type;

export const BotWithLiveState = BotSummary;
export type BotWithLiveState = BotSummary;

export const BotInboxItemKind = Schema.Literals([
  "permission_approval",
  "user_question",
  "pr_update",
  "run_completed",
  "run_failed",
  "handoff",
  "mention",
]);
export type BotInboxItemKind = typeof BotInboxItemKind.Type;

export const BotInboxItemStatus = Schema.Literals(["pending", "resolved", "dismissed", "expired"]);
export type BotInboxItemStatus = typeof BotInboxItemStatus.Type;

export const BotInboxItem = Schema.Struct({
  id: BotInboxItemId,
  botId: BotId,
  kind: BotInboxItemKind,
  status: BotInboxItemStatus,
  threadId: ThreadId,
  projectId: Schema.NullOr(ProjectId),
  runtimeRequestId: Schema.NullOr(Schema.String),
  runId: Schema.NullOr(Schema.String),
  turnItemId: Schema.NullOr(Schema.String),
  handoffId: Schema.NullOr(BotHandoffId),
  title: TrimmedNonEmptyString.check(Schema.isMaxLength(300)),
  summary: Schema.NullOr(Schema.String),
  payloadJson: Schema.NullOr(Schema.String),
  createdAt: IsoDateTime,
  updatedAt: IsoDateTime,
  resolvedAt: Schema.NullOr(IsoDateTime),
});
export type BotInboxItem = typeof BotInboxItem.Type;

export const BotHandoffStatus = Schema.Literals([
  "pending",
  "working",
  "completed",
  "failed",
  "cancelled",
]);
export type BotHandoffStatus = typeof BotHandoffStatus.Type;

export const BotHandoff = Schema.Struct({
  id: BotHandoffId,
  fromBotId: BotId,
  toBotId: BotId,
  sourceThreadId: ThreadId,
  targetThreadId: Schema.NullOr(ThreadId),
  targetMessageId: Schema.optional(Schema.NullOr(MessageId)),
  targetRunId: Schema.optional(Schema.NullOr(RunId)),
  prompt: TrimmedNonEmptyString,
  summary: Schema.NullOr(Schema.String),
  status: BotHandoffStatus,
  depth: NonNegativeInt,
  createdAt: IsoDateTime,
  updatedAt: IsoDateTime,
  completedAt: Schema.NullOr(IsoDateTime),
});
export type BotHandoff = typeof BotHandoff.Type;

export const BotMemoryFileKind = Schema.Literals(["identity", "memory", "topic", "playbook"]);
export type BotMemoryFileKind = typeof BotMemoryFileKind.Type;

export const BotMemoryFile = Schema.Struct({
  relativePath: TrimmedNonEmptyString,
  kind: BotMemoryFileKind,
  content: Schema.String,
  sha256: Sha256Hex,
  updatedAt: IsoDateTime,
});
export type BotMemoryFile = typeof BotMemoryFile.Type;

export const BotPlaybook = Schema.Struct({
  id: BotPlaybookId,
  slug: BotSlug,
  title: TrimmedNonEmptyString.check(Schema.isMaxLength(160)),
  description: Schema.NullOr(Schema.String),
  relativePath: TrimmedNonEmptyString,
  content: Schema.String,
  updatedAt: IsoDateTime,
});
export type BotPlaybook = typeof BotPlaybook.Type;

export const BotCreateInput = Schema.Struct({
  template: Schema.optional(BotTemplate),
  name: BotName,
  handle: Schema.optional(TrimmedNonEmptyString),
  title: Schema.optional(Schema.NullOr(BotTitle)),
  description: Schema.optional(Schema.NullOr(Schema.String)),
  rolePrompt: Schema.optional(Schema.String),
  avatar: Schema.optional(BotAvatar),
  bee: Schema.optional(BotBeePersonality),
  preferredModelSelection: Schema.optional(Schema.NullOr(ModelSelection)),
  defaultRuntimeMode: Schema.optional(Schema.NullOr(RuntimeMode)),
  assignedProjectIds: Schema.optional(Schema.Array(ProjectId)),
  skillNames: Schema.optional(Schema.Array(TrimmedNonEmptyString)),
  connectedAppIds: Schema.optional(Schema.Array(TrimmedNonEmptyString)),
  browserProfileId: Schema.optional(Schema.NullOr(Schema.String)),
  mainThreadId: Schema.optional(Schema.NullOr(ThreadId)),
});
export type BotCreateInput = typeof BotCreateInput.Type;

export const BotUpdateInput = Schema.Struct({
  id: BotId,
  name: Schema.optional(BotName),
  handle: Schema.optional(TrimmedNonEmptyString),
  title: Schema.optional(Schema.NullOr(BotTitle)),
  description: Schema.optional(Schema.NullOr(Schema.String)),
  rolePrompt: Schema.optional(Schema.String),
  avatar: Schema.optional(BotAvatar),
  bee: Schema.optional(Schema.NullOr(BotBeePersonality)),
  preferredModelSelection: Schema.optional(Schema.NullOr(ModelSelection)),
  defaultRuntimeMode: Schema.optional(Schema.NullOr(RuntimeMode)),
  assignedProjectIds: Schema.optional(Schema.Array(ProjectId)),
  skillNames: Schema.optional(Schema.Array(TrimmedNonEmptyString)),
  connectedAppIds: Schema.optional(Schema.Array(TrimmedNonEmptyString)),
  browserProfileId: Schema.optional(Schema.NullOr(Schema.String)),
  mainThreadId: Schema.optional(Schema.NullOr(ThreadId)),
  archived: Schema.optional(Schema.Boolean),
  canCreateBots: Schema.optional(Schema.Boolean),
});
export type BotUpdateInput = typeof BotUpdateInput.Type;

export const BotListInput = Schema.Struct({
  includeArchived: Schema.optional(Schema.Boolean),
});
export type BotListInput = typeof BotListInput.Type;

export const BotListResult = Schema.Struct({
  bots: ForwardCompatibleArray(BotSummary),
});
export type BotListResult = typeof BotListResult.Type;

export const BotGetInput = Schema.Struct({
  id: BotId,
});
export type BotGetInput = typeof BotGetInput.Type;

export const BotGetResult = Schema.Struct({
  bot: BotSummary,
});
export type BotGetResult = typeof BotGetResult.Type;

export const BotMutationResult = Schema.Struct({
  bot: BotRecord,
});
export type BotMutationResult = typeof BotMutationResult.Type;

export const BotDeleteInput = Schema.Struct({
  id: BotId,
});
export type BotDeleteInput = typeof BotDeleteInput.Type;

export const BotDeleteResult = Schema.Struct({
  id: BotId,
});
export type BotDeleteResult = typeof BotDeleteResult.Type;

export const BotSetMainThreadInput = Schema.Struct({
  id: BotId,
  threadId: Schema.NullOr(ThreadId),
});
export type BotSetMainThreadInput = typeof BotSetMainThreadInput.Type;

export const BotMemoryReadInput = Schema.Struct({
  botId: BotId,
  relativePath: TrimmedNonEmptyString,
});
export type BotMemoryReadInput = typeof BotMemoryReadInput.Type;

export const BotMemoryReadResult = Schema.Struct({
  file: Schema.NullOr(BotMemoryFile),
});
export type BotMemoryReadResult = typeof BotMemoryReadResult.Type;

export const BotMemoryListInput = Schema.Struct({
  botId: BotId,
});
export type BotMemoryListInput = typeof BotMemoryListInput.Type;

export const BotMemoryListResult = Schema.Struct({
  files: Schema.Array(BotMemoryFile),
  identityDrift: Schema.Boolean,
});
export type BotMemoryListResult = typeof BotMemoryListResult.Type;

export const BotMemoryWriteInput = Schema.Struct({
  botId: BotId,
  relativePath: TrimmedNonEmptyString,
  content: Schema.String,
  expectedSha256: Schema.optional(Schema.NullOr(Sha256Hex)),
});
export type BotMemoryWriteInput = typeof BotMemoryWriteInput.Type;

export const BotMemoryWriteResult = Schema.Struct({
  file: BotMemoryFile,
});
export type BotMemoryWriteResult = typeof BotMemoryWriteResult.Type;

export const BotPlaybookSaveInput = Schema.Struct({
  botId: BotId,
  slug: BotSlug,
  title: TrimmedNonEmptyString.check(Schema.isMaxLength(160)),
  description: Schema.optional(Schema.NullOr(Schema.String)),
  content: Schema.String,
  expectedSha256: Schema.optional(Schema.NullOr(Sha256Hex)),
});
export type BotPlaybookSaveInput = typeof BotPlaybookSaveInput.Type;

export const BotFactoryPlaybook = Schema.Struct({
  slug: BotPlaybookSaveInput.fields.slug,
  title: BotPlaybookSaveInput.fields.title,
  description: BotPlaybookSaveInput.fields.description,
  content: BotPlaybookSaveInput.fields.content.check(Schema.isMaxLength(24_000)),
});
export type BotFactoryPlaybook = typeof BotFactoryPlaybook.Type;

const {
  template: _template,
  mainThreadId: _createMainThreadId,
  ...agentCreateFields
} = BotCreateInput.fields;
const {
  canCreateBots: _grant,
  mainThreadId: _updateMainThreadId,
  ...agentUpdateFields
} = BotUpdateInput.fields;

/** Runs one of the new bot's playbooks on a schedule. Factory routines run at most hourly. */
export const BotFactoryRoutine = Schema.Struct({
  playbook: BotSlug.annotate({ description: "A slug from `playbooks`." }),
  schedule: Schema.Union([
    Schema.Struct({
      type: Schema.Literal("fixed_time"),
      timeOfDay: TrimmedNonEmptyString.check(
        Schema.isPattern(/^([01]?\d|2[0-3]):([0-5]\d)$/),
      ).annotate({ description: "Local HH:MM." }),
      weekdays: Schema.optional(
        Schema.Array(Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 6 }))).annotate({
          description: "0 is Sunday. Default: daily.",
        }),
      ),
    }),
    Schema.Struct({
      type: Schema.Literal("interval"),
      everyMs: Schema.Int.check(Schema.isGreaterThanOrEqualTo(3_600_000)).annotate({
        description: "Min 3600000.",
      }),
    }),
  ]),
});
export type BotFactoryRoutine = typeof BotFactoryRoutine.Type;

export const BotFactoryCreateInput = Schema.Struct({
  ...agentCreateFields,
  preferredModelSelection: Schema.optional(Schema.NullOr(ModelSelection)).annotate({
    description:
      "Omit unless the user explicitly asked for a specific model; unset follows the Bots default.",
  }),
  rolePrompt: TrimmedNonEmptyString.check(Schema.isMaxLength(24_000)),
  playbooks: Schema.optional(Schema.Array(BotFactoryPlaybook).check(Schema.isMaxLength(8))),
  firstTask: Schema.optional(
    Schema.Struct({
      // Short enough that the approval card shows all of it.
      message: TrimmedNonEmptyString.check(Schema.isMaxLength(4_000)),
      title: Schema.optional(TrimmedNonEmptyString),
      projectId: Schema.optional(ProjectId),
    }),
  ),
  routines: Schema.optional(Schema.Array(BotFactoryRoutine).check(Schema.isMaxLength(4))),
});
export type BotFactoryCreateInput = typeof BotFactoryCreateInput.Type;

export const BotFactoryUpdateInput = Schema.Struct({
  ...agentUpdateFields,
  preferredModelSelection: Schema.optional(Schema.NullOr(ModelSelection)).annotate({
    description:
      "Omit to keep current model, or pass null to follow the Bots default. Set only when requested.",
  }),
  rolePrompt: Schema.optional(Schema.String.check(Schema.isMaxLength(24_000))),
});
export type BotFactoryUpdateInput = typeof BotFactoryUpdateInput.Type;

export const BotPlaybookSaveResult = Schema.Struct({
  playbook: BotPlaybook,
});
export type BotPlaybookSaveResult = typeof BotPlaybookSaveResult.Type;

export const BotInboxListInput = Schema.Struct({
  botId: BotId,
  status: Schema.optional(BotInboxItemStatus),
});
export type BotInboxListInput = typeof BotInboxListInput.Type;

export const BotInboxListResult = Schema.Struct({
  items: ForwardCompatibleArray(BotInboxItem),
});
export type BotInboxListResult = typeof BotInboxListResult.Type;

export const BotInboxRespondInput = Schema.Struct({
  id: BotInboxItemId,
  botId: Schema.optional(BotId),
  status: Schema.Literals(["resolved", "dismissed"]),
  decision: Schema.optional(ProviderApprovalDecision),
  answers: Schema.optional(ProviderUserInputAnswers),
  feedback: Schema.optional(Schema.String),
  response: Schema.optional(Schema.String),
});
export type BotInboxRespondInput = typeof BotInboxRespondInput.Type;

export const BotInboxRespondResult = Schema.Struct({
  item: BotInboxItem,
});
export type BotInboxRespondResult = typeof BotInboxRespondResult.Type;

export const BotHandoffCreateInput = Schema.Struct({
  fromBotId: BotId,
  toBotId: Schema.optional(BotId),
  toHandle: Schema.optional(TrimmedNonEmptyString),
  sourceThreadId: ThreadId,
  targetThreadId: Schema.optional(Schema.NullOr(ThreadId)),
  prompt: TrimmedNonEmptyString,
  summary: Schema.optional(Schema.NullOr(Schema.String)),
}).check(
  Schema.makeFilter(
    (input) =>
      (input.toBotId !== undefined) !== (input.toHandle !== undefined) ||
      "Exactly one of toBotId or toHandle is required.",
  ),
);
export type BotHandoffCreateInput = typeof BotHandoffCreateInput.Type;

export const BotHandoffMutationResult = Schema.Struct({
  handoff: BotHandoff,
});
export type BotHandoffMutationResult = typeof BotHandoffMutationResult.Type;

export const BotHandoffListInput = Schema.Struct({
  botId: BotId,
  activeOnly: Schema.optional(Schema.Boolean),
});
export type BotHandoffListInput = typeof BotHandoffListInput.Type;

export const BotHandoffListResult = Schema.Struct({
  handoffs: ForwardCompatibleArray(BotHandoff),
});
export type BotHandoffListResult = typeof BotHandoffListResult.Type;

export const BotEnsureMainThreadInput = Schema.Struct({
  botId: BotId,
});
export type BotEnsureMainThreadInput = typeof BotEnsureMainThreadInput.Type;

export const BotEnsureMainThreadResult = Schema.Struct({
  bot: BotWithLiveState,
  threadId: ThreadId,
});
export type BotEnsureMainThreadResult = typeof BotEnsureMainThreadResult.Type;

export const BotInboxDismissInput = Schema.Struct({
  botId: BotId,
  itemId: BotInboxItemId,
});
export type BotInboxDismissInput = typeof BotInboxDismissInput.Type;

export const BotThreadsListInput = Schema.Struct({
  botId: BotId,
  includeArchived: Schema.optional(Schema.Boolean),
});
export type BotThreadsListInput = typeof BotThreadsListInput.Type;

export const BotThreadsListResult = Schema.Struct({
  threadIds: Schema.Array(ThreadId),
});
export type BotThreadsListResult = typeof BotThreadsListResult.Type;

export const BotThreadsLaunchInput = Schema.Struct({
  botId: BotId,
  projectId: ProjectId,
  title: Schema.optional(TrimmedNonEmptyString),
  message: Schema.String,
  modelSelection: Schema.optional(ModelSelection),
});
export type BotThreadsLaunchInput = typeof BotThreadsLaunchInput.Type;

export const BotThreadsLaunchResult = Schema.Struct({
  threadId: ThreadId,
});
export type BotThreadsLaunchResult = typeof BotThreadsLaunchResult.Type;

/** Hands a thread to a bot, from its current bot or from none, without touching its run or session. */
export const BotThreadsMoveInput = Schema.Struct({
  threadId: ThreadId,
  toBotId: BotId,
  /** The bot's server, when it is a linked one rather than the thread's own. */
  toBotEnvironmentId: Schema.optional(EnvironmentId),
});
export type BotThreadsMoveInput = typeof BotThreadsMoveInput.Type;

export const BotThreadsMoveResult = Schema.Struct({
  threadId: ThreadId,
  /** Null when no bot managed the thread before. */
  fromBotId: Schema.NullOr(BotId),
  toBotId: BotId,
});
export type BotThreadsMoveResult = typeof BotThreadsMoveResult.Type;

export const BotPlaybookListInput = Schema.Struct({
  botId: BotId,
});
export type BotPlaybookListInput = typeof BotPlaybookListInput.Type;

export const BotPlaybookListResult = Schema.Struct({
  playbooks: ForwardCompatibleArray(BotPlaybook),
});
export type BotPlaybookListResult = typeof BotPlaybookListResult.Type;

export const BotWorkflowStartInput = Schema.Struct({
  botId: BotId,
  threadId: ThreadId,
  tabId: Schema.optional(PreviewTabId),
});
export type BotWorkflowStartInput = typeof BotWorkflowStartInput.Type;

export const BotWorkflowStartResult = Schema.Struct({
  tabId: PreviewTabId,
  startedAt: IsoDateTime,
});
export type BotWorkflowStartResult = typeof BotWorkflowStartResult.Type;

export const BotWorkflowStopInput = Schema.Struct({
  botId: BotId,
  threadId: ThreadId,
  tabId: Schema.optional(PreviewTabId),
});
export type BotWorkflowStopInput = typeof BotWorkflowStopInput.Type;

export const BotWorkflowStopResult = Schema.Struct({
  tabId: PreviewTabId,
  startedAt: IsoDateTime,
  stoppedAt: IsoDateTime,
  startUrl: Schema.String,
  steps: Schema.Array(PreviewAutomationWorkflowStep),
  markdown: Schema.String,
});
export type BotWorkflowStopResult = typeof BotWorkflowStopResult.Type;

export const BotConnectedAppCategoryContract = Schema.Literals([
  "email",
  "messaging",
  "developer",
  "documents",
  "project_management",
  "calendar",
  "integration",
  "custom",
]);
export type BotConnectedAppCategoryContract = typeof BotConnectedAppCategoryContract.Type;

export const BotConnectedAppAuthKindContract = Schema.Literals(["composio", "mcp", "builtin"]);
export type BotConnectedAppAuthKindContract = typeof BotConnectedAppAuthKindContract.Type;

export const BotConnectedAppStatusContract = Schema.Literals([
  "connected",
  "available",
  "needs_config",
]);
export type BotConnectedAppStatusContract = typeof BotConnectedAppStatusContract.Type;

export const BotConnectedAppScopeContract = Schema.Literals(["read", "write"]);
export type BotConnectedAppScopeContract = typeof BotConnectedAppScopeContract.Type;

export const BotConnectedAppSetupRecipeInput = Schema.Struct({
  appId: TrimmedNonEmptyString,
});
export type BotConnectedAppSetupRecipeInput = typeof BotConnectedAppSetupRecipeInput.Type;

export const BotConnectedAppSetupEnvVarContract = Schema.Struct({
  name: TrimmedNonEmptyString,
  description: Schema.String,
  required: Schema.Boolean,
  secret: Schema.Boolean,
});
export type BotConnectedAppSetupEnvVarContract = typeof BotConnectedAppSetupEnvVarContract.Type;

export const BotConnectedAppMcpServerRecipeContract = Schema.Struct({
  name: TrimmedNonEmptyString,
  transport: Schema.Literal("streamable-http"),
  url: TrimmedNonEmptyString,
  headers: Schema.Array(
    Schema.Struct({
      name: TrimmedNonEmptyString,
      valueFromEnvVar: TrimmedNonEmptyString,
    }),
  ),
});
export type BotConnectedAppMcpServerRecipeContract =
  typeof BotConnectedAppMcpServerRecipeContract.Type;

export const BotConnectedAppSetupRecipeContract = Schema.Struct({
  appId: TrimmedNonEmptyString,
  name: TrimmedNonEmptyString,
  authKind: BotConnectedAppAuthKindContract,
  summary: Schema.String,
  steps: Schema.Array(Schema.String),
  envVars: Schema.Array(BotConnectedAppSetupEnvVarContract),
  settingsPath: Schema.optionalKey(TrimmedNonEmptyString),
  mcpServer: Schema.optionalKey(BotConnectedAppMcpServerRecipeContract),
  docsUrl: Schema.optionalKey(TrimmedNonEmptyString),
});
export type BotConnectedAppSetupRecipeContract = typeof BotConnectedAppSetupRecipeContract.Type;

export const BotConnectedAppCatalogEntryContract = Schema.Struct({
  id: TrimmedNonEmptyString,
  name: TrimmedNonEmptyString,
  category: BotConnectedAppCategoryContract,
  description: Schema.String,
  icon: TrimmedNonEmptyString,
  authKind: BotConnectedAppAuthKindContract,
  setupHint: Schema.String,
  defaultScope: BotConnectedAppScopeContract,
  status: BotConnectedAppStatusContract,
  setup: Schema.optionalKey(BotConnectedAppSetupRecipeContract),
});
export type BotConnectedAppCatalogEntryContract = typeof BotConnectedAppCatalogEntryContract.Type;

export const BotConnectedAppCatalogResult = Schema.Struct({
  apps: ForwardCompatibleArray(BotConnectedAppCatalogEntryContract),
});
export type BotConnectedAppCatalogResult = typeof BotConnectedAppCatalogResult.Type;

export const BotConnectedAppSetupRecipeResult = Schema.Struct({
  recipe: Schema.NullOr(BotConnectedAppSetupRecipeContract),
});
export type BotConnectedAppSetupRecipeResult = typeof BotConnectedAppSetupRecipeResult.Type;

export const BotConnectedAppConfigureInput = Schema.Struct({
  appId: TrimmedNonEmptyString,
  mcpUrl: Schema.optional(Schema.String),
  apiKey: Schema.optional(Schema.String),
  clear: Schema.optional(Schema.Boolean),
});
export type BotConnectedAppConfigureInput = typeof BotConnectedAppConfigureInput.Type;

export const BotConnectedAppConfigureResult = Schema.Struct({
  entry: BotConnectedAppCatalogEntryContract,
});
export type BotConnectedAppConfigureResult = typeof BotConnectedAppConfigureResult.Type;

/** Settings shared by every bot, kept in bots.sqlite (never the state database). */
export const BotGlobalSettings = Schema.Struct({
  /** The model a bot without its own preferred model runs on; null falls back to the workspace. */
  defaultModelSelection: Schema.NullOr(ModelSelection),
});
export type BotGlobalSettings = typeof BotGlobalSettings.Type;

export const BotSettingsGetInput = Schema.Struct({});
export type BotSettingsGetInput = typeof BotSettingsGetInput.Type;

export const BotSettingsUpdateInput = Schema.Struct({
  defaultModelSelection: Schema.NullOr(ModelSelection),
});
export type BotSettingsUpdateInput = typeof BotSettingsUpdateInput.Type;

export const BotSettingsResult = Schema.Struct({
  settings: BotGlobalSettings,
});
export type BotSettingsResult = typeof BotSettingsResult.Type;

export class BotOperationError extends Schema.TaggedError<BotOperationError>()(
  "BotOperationError",
  {
    message: Schema.String,
    botId: Schema.optional(BotId),
    cause: Schema.optional(Schema.Defect()),
  },
) {}
