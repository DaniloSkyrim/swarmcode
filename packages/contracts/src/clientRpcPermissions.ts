import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { GitPreparePullRequestThreadInput, GitRunStackedActionInput } from "./git.ts";
import {
  AuthAccessWriteScope,
  AuthEnvironmentMaintainScope,
  AuthOrchestrationOperateScope,
  AuthOrchestrationReadScope,
  AuthPreviewOperateScope,
  AuthProvidersManageScope,
  AuthSettingsWriteScope,
  AuthSourceControlWriteScope,
  AuthTerminalOperateScope,
  type AuthEnvironmentScope,
  mcpClientScopes,
} from "./auth.ts";
import { AGY_WS_METHODS } from "./agy.ts";
import { AGY_BOTS_V2_WS_METHODS, AgyNeedsYouResolveInput } from "./agyBots.ts";
import { PeerLinkLinkPairingInput } from "./peerLink.ts";
import { ORCHESTRATION_V2_WS_METHODS } from "./orchestrationV2.ts";
import { WS_METHODS } from "./rpc.ts";

/** Incremental client enforcement; the server still authorizes every request. */
export const CLIENT_GUARDED_RPC_SCOPES = {
  [WS_METHODS.providerAuthRemoveMethod]: AuthProvidersManageScope,
  // An MCP sign-in stores a credential for the agent, as an account sign-in does.
  [WS_METHODS.providerMcpSignInStart]: AuthProvidersManageScope,
  [WS_METHODS.mcpGatewaySignInStart]: AuthProvidersManageScope,
  [WS_METHODS.mcpGatewaySignInComplete]: AuthProvidersManageScope,
  [WS_METHODS.mcpGatewaySignOut]: AuthProvidersManageScope,
  [WS_METHODS.providerMcpSignInComplete]: AuthProvidersManageScope,
  [WS_METHODS.previewClose]: AuthPreviewOperateScope,
  // Stopping a server signals its processes, as closing a terminal does.
  [WS_METHODS.previewStopLocalServer]: AuthTerminalOperateScope,
  [WS_METHODS.serverRunStorageCleanup]: AuthSettingsWriteScope,
  // Restarts the server, as an update does.
  [WS_METHODS.serverReclaimDatabaseSpace]: AuthEnvironmentMaintainScope,
  [WS_METHODS.serverCheckOtlpEndpoint]: AuthSettingsWriteScope,
  [WS_METHODS.serverCheckSecretSource]: AuthSettingsWriteScope,
  // Listing models spends the stored API key, so only those who can choose a model may.
  [WS_METHODS.serverListTextGeneratorModels]: AuthSettingsWriteScope,
  [WS_METHODS.serverRefreshProviders]: AuthOrchestrationReadScope,
  [WS_METHODS.pullRequestsRunAction]: AuthSourceControlWriteScope,
  [WS_METHODS.pullRequestsUpdate]: AuthSourceControlWriteScope,
  [WS_METHODS.pullRequestsComment]: AuthSourceControlWriteScope,
  [WS_METHODS.pullRequestsUpdateComment]: AuthSourceControlWriteScope,
  [WS_METHODS.pullRequestsSubmitReview]: AuthSourceControlWriteScope,
  [WS_METHODS.pullRequestsReplyToThread]: AuthSourceControlWriteScope,
  [WS_METHODS.pullRequestsSetThreadResolution]: AuthSourceControlWriteScope,
  [WS_METHODS.pullRequestsSetReaction]: AuthSourceControlWriteScope,
  [WS_METHODS.pullRequestsSetFilesViewed]: AuthSourceControlWriteScope,
  [WS_METHODS.pullRequestsRequestReviewers]: AuthSourceControlWriteScope,
  [WS_METHODS.pullRequestsSetLabels]: AuthSourceControlWriteScope,
  [WS_METHODS.issuesCreate]: AuthSourceControlWriteScope,
  [WS_METHODS.issuesComment]: AuthSourceControlWriteScope,
  [WS_METHODS.issuesUpdate]: AuthSourceControlWriteScope,
  [WS_METHODS.issuesSetState]: AuthSourceControlWriteScope,
  [WS_METHODS.issuesReact]: AuthSourceControlWriteScope,
  // A tracker credential and a project's binding are settings, saved under the same grant.
  [WS_METHODS.issueTrackersConnect]: AuthSettingsWriteScope,
  [WS_METHODS.issueTrackersBindProject]: AuthSettingsWriteScope,
  // Writing a guide runs a model on this environment's providers, which reading one does not.
  [WS_METHODS.pullRequestsGenerateReviewGuide]: AuthOrchestrationOperateScope,
  [WS_METHODS.projectsCreateFromThread]: AuthOrchestrationOperateScope,
  [WS_METHODS.threadsMoveWorkspace]: AuthOrchestrationOperateScope,
  [WS_METHODS.sourceControlCloneRepository]: AuthSourceControlWriteScope,
  [WS_METHODS.sourceControlPublishRepository]: AuthSourceControlWriteScope,
  [WS_METHODS.sourceControlStar]: AuthSourceControlWriteScope,
  // Signing in replaces the server's GitHub credential, as saving a token in Settings does.
  [WS_METHODS.sourceControlSignInStart]: AuthSettingsWriteScope,
  [WS_METHODS.sourceControlSignInWait]: AuthSettingsWriteScope,
  [WS_METHODS.sourceControlSignInCancel]: AuthSettingsWriteScope,
  [WS_METHODS.projectCloneStart]: AuthSourceControlWriteScope,
  [WS_METHODS.projectCloneCancel]: AuthSourceControlWriteScope,
  [WS_METHODS.projectCloneRetry]: AuthSourceControlWriteScope,
  [WS_METHODS.vcsPull]: AuthSourceControlWriteScope,
  [WS_METHODS.gitRunStackedAction]: AuthSourceControlWriteScope,
  [WS_METHODS.gitPreparePullRequestThread]: AuthSourceControlWriteScope,
  [WS_METHODS.vcsCreateWorktree]: AuthSourceControlWriteScope,
  [WS_METHODS.vcsRemoveWorktree]: AuthSourceControlWriteScope,
  [WS_METHODS.workspaceAddTaskFolderRepository]: AuthSourceControlWriteScope,
  // The server runs an approved layout command: approving one is running code there, as a terminal does.
  [WS_METHODS.workspaceApproveLayoutCommands]: AuthTerminalOperateScope,
  [WS_METHODS.vcsCreateRef]: AuthSourceControlWriteScope,
  [WS_METHODS.vcsSwitchRef]: AuthSourceControlWriteScope,
  [WS_METHODS.vcsInit]: AuthSourceControlWriteScope,

  // Starts an agent session on this environment that can read its logs and database.
  [WS_METHODS.serverPrepareTriage]: AuthOrchestrationOperateScope,
  [WS_METHODS.scheduledTasksUpsert]: AuthOrchestrationOperateScope,
  [WS_METHODS.scheduledTasksSetEnabled]: AuthOrchestrationOperateScope,
  [WS_METHODS.scheduledTasksDelete]: AuthOrchestrationOperateScope,
  [WS_METHODS.scheduledTasksRunNow]: AuthOrchestrationOperateScope,
  [WS_METHODS.scheduledTasksRotateWebhookToken]: AuthOrchestrationOperateScope,
  [ORCHESTRATION_V2_WS_METHODS.stopWorkflow]: AuthOrchestrationOperateScope,
  // An answer, a resume and a cancel each decide what a run's agents do next.
  [WS_METHODS.workflowsAnswer]: AuthOrchestrationOperateScope,
  [WS_METHODS.workflowsResume]: AuthOrchestrationOperateScope,
  [WS_METHODS.workflowsCancel]: AuthOrchestrationOperateScope,
  // The server runs this file: saving it is running code there, as a terminal does.
  [WS_METHODS.workflowsSaveDefinition]: AuthTerminalOperateScope,
  [WS_METHODS.workflowsDeleteDefinition]: AuthTerminalOperateScope,
  // Force stop kills agent processes, as Stop on a terminal does.
  [ORCHESTRATION_V2_WS_METHODS.forceStopThread]: AuthOrchestrationOperateScope,
  // A guest link hands thread access to someone outside, like a pairing link.
  [WS_METHODS.guestShareCreate]: AuthAccessWriteScope,
  [WS_METHODS.peerLinksLink]: AuthAccessWriteScope,
  [WS_METHODS.peerLinksUnlink]: AuthAccessWriteScope,
  // A link lets every agent here reach the other environment: Settings' bar.
  [WS_METHODS.peerLinksAnswerRequest]: AuthAccessWriteScope,
  [WS_METHODS.peerLinksPairClient]: AuthAccessWriteScope,
  [WS_METHODS.peerLinksPairLink]: AuthAccessWriteScope,
  // Moving a thread ends its work here and starts it on the linked environment.
  [WS_METHODS.threadHandoffStart]: AuthOrchestrationOperateScope,
  [WS_METHODS.threadHandoffCancel]: AuthOrchestrationOperateScope,
  [WS_METHODS.threadHandoffAdopt]: AuthOrchestrationOperateScope,
  // Send stores and sends a report from a thread's turn: the bar of running that thread.
  [WS_METHODS.agentFeedbackAnswerRequest]: AuthOrchestrationOperateScope,
  [AGY_WS_METHODS.swarmPost]: AuthOrchestrationOperateScope,
  [AGY_WS_METHODS.swarmKill]: AuthOrchestrationOperateScope,
  [AGY_WS_METHODS.swarmRetry]: AuthOrchestrationOperateScope,
  [AGY_WS_METHODS.swarmAdd]: AuthOrchestrationOperateScope,
  [AGY_WS_METHODS.swarmRename]: AuthOrchestrationOperateScope,
  [AGY_WS_METHODS.swarmSnapshot]: AuthOrchestrationReadScope,
  [AGY_WS_METHODS.swarmSetModel]: AuthOrchestrationOperateScope,
  [AGY_WS_METHODS.swarmPause]: AuthOrchestrationOperateScope,
  [AGY_WS_METHODS.swarmResume]: AuthOrchestrationOperateScope,
  [AGY_WS_METHODS.swarmRedirect]: AuthOrchestrationOperateScope,
  [AGY_WS_METHODS.swarmLand]: AuthOrchestrationOperateScope,
  [AGY_WS_METHODS.swarmLandBatch]: AuthOrchestrationOperateScope,
  [AGY_WS_METHODS.swarmWorktreePreview]: AuthOrchestrationReadScope,
  [AGY_WS_METHODS.swarmWorktreeDiff]: AuthOrchestrationReadScope,
  [AGY_WS_METHODS.swarmMutateDag]: AuthOrchestrationOperateScope,
  [AGY_WS_METHODS.swarmUpdateBudgets]: AuthOrchestrationOperateScope,
  [AGY_WS_METHODS.swarmChannel]: AuthOrchestrationOperateScope,
  [AGY_WS_METHODS.swarmDistillLearnings]: AuthOrchestrationOperateScope,
  [AGY_WS_METHODS.swarmApplyLearnings]: AuthOrchestrationOperateScope,
  [AGY_BOTS_V2_WS_METHODS.presenceSubscribe]: AuthOrchestrationReadScope,
  [AGY_BOTS_V2_WS_METHODS.profileGet]: AuthOrchestrationReadScope,
  [AGY_BOTS_V2_WS_METHODS.profileUpdate]: AuthOrchestrationOperateScope,
  [AGY_BOTS_V2_WS_METHODS.archetypesList]: AuthOrchestrationReadScope,
  [AGY_BOTS_V2_WS_METHODS.archetypesHatch]: AuthOrchestrationOperateScope,
  [AGY_BOTS_V2_WS_METHODS.memoryQuery]: AuthOrchestrationReadScope,
  [AGY_BOTS_V2_WS_METHODS.memoryUpsert]: AuthOrchestrationOperateScope,
  [AGY_BOTS_V2_WS_METHODS.memoryPin]: AuthOrchestrationOperateScope,
  [AGY_BOTS_V2_WS_METHODS.memoryDelete]: AuthOrchestrationOperateScope,
  [AGY_BOTS_V2_WS_METHODS.memoryBulkCleanup]: AuthOrchestrationOperateScope,
  [AGY_BOTS_V2_WS_METHODS.playbooksVersions]: AuthOrchestrationReadScope,
  [AGY_BOTS_V2_WS_METHODS.playbooksSaveVersion]: AuthOrchestrationOperateScope,
  [AGY_BOTS_V2_WS_METHODS.playbooksRollback]: AuthOrchestrationOperateScope,
  [AGY_BOTS_V2_WS_METHODS.triggersList]: AuthOrchestrationReadScope,
  [AGY_BOTS_V2_WS_METHODS.triggersUpsert]: AuthOrchestrationOperateScope,
  [AGY_BOTS_V2_WS_METHODS.triggersDelete]: AuthOrchestrationOperateScope,
  [AGY_BOTS_V2_WS_METHODS.triggersRunNow]: AuthOrchestrationOperateScope,
  [AGY_BOTS_V2_WS_METHODS.auditList]: AuthOrchestrationReadScope,
  [AGY_BOTS_V2_WS_METHODS.runControl]: AuthOrchestrationOperateScope,
  [AGY_BOTS_V2_WS_METHODS.workflowUpdateSteps]: AuthOrchestrationOperateScope,
  [AGY_BOTS_V2_WS_METHODS.workflowReplay]: AuthPreviewOperateScope,
  [AGY_BOTS_V2_WS_METHODS.needsYouSubscribe]: AuthOrchestrationReadScope,
  [AGY_BOTS_V2_WS_METHODS.needsYouResolve]: AuthOrchestrationOperateScope,
  [AGY_BOTS_V2_WS_METHODS.needsYouSnooze]: AuthOrchestrationOperateScope,
  [AGY_BOTS_V2_WS_METHODS.needsYouUnsnooze]: AuthOrchestrationOperateScope,
  [AGY_BOTS_V2_WS_METHODS.needsYouDismiss]: AuthOrchestrationOperateScope,
  [AGY_BOTS_V2_WS_METHODS.needsYouReopen]: AuthOrchestrationOperateScope,
  [AGY_BOTS_V2_WS_METHODS.spacesList]: AuthOrchestrationReadScope,
  [AGY_BOTS_V2_WS_METHODS.spacesGet]: AuthOrchestrationReadScope,
  [AGY_BOTS_V2_WS_METHODS.spacesReadArtifact]: AuthOrchestrationReadScope,
  [AGY_BOTS_V2_WS_METHODS.spacesUpsert]: AuthOrchestrationOperateScope,
  [AGY_BOTS_V2_WS_METHODS.spacesDelete]: AuthOrchestrationOperateScope,
  [AGY_BOTS_V2_WS_METHODS.spacesWriteArtifact]: AuthOrchestrationOperateScope,
  [AGY_BOTS_V2_WS_METHODS.spacesDeleteArtifact]: AuthOrchestrationOperateScope,
  [AGY_BOTS_V2_WS_METHODS.escalateToSwarm]: AuthOrchestrationOperateScope,
  [WS_METHODS.botsSubscribe]: AuthOrchestrationReadScope,
  [WS_METHODS.botsList]: AuthOrchestrationReadScope,
  [WS_METHODS.botsGet]: AuthOrchestrationReadScope,
  [WS_METHODS.botsMemoryList]: AuthOrchestrationReadScope,
  [WS_METHODS.botsMemoryRead]: AuthOrchestrationReadScope,
  [WS_METHODS.botsPlaybooksList]: AuthOrchestrationReadScope,
  [WS_METHODS.botsConnectedAppsCatalog]: AuthOrchestrationReadScope,
  [WS_METHODS.botsConnectedAppsSetupRecipe]: AuthOrchestrationReadScope,
  [WS_METHODS.botsConnectedAppsConfigure]: AuthOrchestrationOperateScope,
  [WS_METHODS.botsConnectedAppsTest]: AuthOrchestrationOperateScope,
  [WS_METHODS.botsCreate]: AuthOrchestrationOperateScope,
  [WS_METHODS.botsUpdate]: AuthOrchestrationOperateScope,
  [WS_METHODS.botsDelete]: AuthOrchestrationOperateScope,
  [WS_METHODS.botsEnsureMainThread]: AuthOrchestrationOperateScope,
  [WS_METHODS.botsMemoryWrite]: AuthOrchestrationOperateScope,
  [WS_METHODS.botsMemoryDelete]: AuthOrchestrationOperateScope,
  [WS_METHODS.botsPlaybooksSave]: AuthOrchestrationOperateScope,
  [WS_METHODS.botsPlaybooksDelete]: AuthOrchestrationOperateScope,
  [WS_METHODS.botsWorkflowStart]: AuthOrchestrationOperateScope,
  [WS_METHODS.botsWorkflowStop]: AuthOrchestrationOperateScope,
  [WS_METHODS.botsSettingsGet]: AuthOrchestrationReadScope,
  [WS_METHODS.botsSettingsUpdate]: AuthOrchestrationOperateScope,
  [WS_METHODS.r3ThreadsMove]: AuthOrchestrationOperateScope,
  [WS_METHODS.r3MoveInGet]: AuthOrchestrationReadScope,
  [WS_METHODS.r3MoveInAcknowledge]: AuthEnvironmentMaintainScope,
  [WS_METHODS.r3T3AutostartSet]: AuthEnvironmentMaintainScope,
} as const;
export type ClientGuardedRpcTag = keyof typeof CLIENT_GUARDED_RPC_SCOPES;

const decodePrepareThread = Schema.decodeUnknownOption(GitPreparePullRequestThreadInput);
const decodeStackedAction = Schema.decodeUnknownOption(GitRunStackedActionInput);
const decodeLinkPairing = Schema.decodeUnknownOption(PeerLinkLinkPairingInput);
const decodeNeedsYouResolve = Schema.decodeUnknownOption(AgyNeedsYouResolveInput);

export function clientRpcRequiredScopes(
  method: string,
  input: unknown,
): readonly AuthEnvironmentScope[] {
  if (method === WS_METHODS.gitPreparePullRequestThread && input !== undefined) {
    const payload = decodePrepareThread(input);
    if (Option.isNone(payload)) {
      return [AuthSourceControlWriteScope, AuthOrchestrationOperateScope];
    }
    if (payload.value.mode === "worktree" && payload.value.threadId !== undefined)
      return [AuthSourceControlWriteScope, AuthOrchestrationOperateScope];
  }
  if (method === WS_METHODS.gitRunStackedAction && input !== undefined) {
    const payload = decodeStackedAction(input);
    if (Option.isNone(payload)) {
      return [AuthSourceControlWriteScope, AuthOrchestrationReadScope];
    }
    if (
      payload.value.threadId !== undefined &&
      (payload.value.action === "create_pr" || payload.value.action === "commit_push_pr")
    )
      return [AuthSourceControlWriteScope, AuthOrchestrationReadScope];
  }
  // Handing out access takes holding it: the caller gets back a credential it can spend itself.
  if (method === WS_METHODS.peerLinksPairLink && input !== undefined) {
    const payload = decodeLinkPairing(input);
    const held = mcpClientScopes(Option.isSome(payload) ? payload.value.access : "full-access");
    return [AuthAccessWriteScope, ...held];
  }
  if (method === WS_METHODS.guestShareCreate) {
    return [AuthAccessWriteScope, AuthOrchestrationReadScope];
  }
  // Checking a secret source resolves a caller-named reference and applies it to providers.
  if (method === WS_METHODS.serverCheckSecretSource) {
    return [AuthSettingsWriteScope, AuthProvidersManageScope];
  }
  if (method === AGY_WS_METHODS.swarmLand || method === AGY_WS_METHODS.swarmLandBatch) {
    return [AuthOrchestrationOperateScope, AuthSourceControlWriteScope];
  }
  if (method === AGY_BOTS_V2_WS_METHODS.workflowReplay) {
    return [AuthOrchestrationOperateScope, AuthPreviewOperateScope];
  }
  if (method === AGY_BOTS_V2_WS_METHODS.needsYouResolve && input !== undefined) {
    const payload = decodeNeedsYouResolve(input);
    const actionType = Option.isSome(payload)
      ? payload.value.actionType
      : typeof input === "object" && input !== null && "actionType" in input
        ? (input as { readonly actionType?: unknown }).actionType
        : undefined;
    if (
      actionType === "open_browser_takeover" ||
      actionType === "resume_after_auth" ||
      actionType === "cancel_handoff"
    ) {
      return [AuthOrchestrationOperateScope, AuthPreviewOperateScope];
    }
    if (actionType === "land_worktree") {
      return [AuthOrchestrationOperateScope, AuthSourceControlWriteScope];
    }
    return [AuthOrchestrationOperateScope];
  }
  return Object.hasOwn(CLIENT_GUARDED_RPC_SCOPES, method)
    ? [CLIENT_GUARDED_RPC_SCOPES[method as ClientGuardedRpcTag]]
    : [];
}
