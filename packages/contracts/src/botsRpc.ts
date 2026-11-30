import * as Schema from "effect/Schema";
import * as Rpc from "effect/rpc/Rpc";

import { EnvironmentAuthorizationError } from "./auth.ts";
import {
  BotConnectedAppCatalogResult,
  BotConnectedAppConfigureInput,
  BotConnectedAppConfigureResult,
  BotConnectedAppSetupRecipeInput,
  BotConnectedAppSetupRecipeResult,
  BotCreateInput,
  BotDeleteInput,
  BotDeleteResult,
  BotEnsureMainThreadInput,
  BotEnsureMainThreadResult,
  BotGetInput,
  BotGetResult,
  BotHandoffCreateInput,
  BotHandoffListInput,
  BotHandoffListResult,
  BotHandoffMutationResult,
  BotInboxDismissInput,
  BotInboxListInput,
  BotInboxListResult,
  BotInboxRespondInput,
  BotInboxRespondResult,
  BotListInput,
  BotListResult,
  BotMemoryListInput,
  BotMemoryListResult,
  BotMemoryReadInput,
  BotMemoryReadResult,
  BotMemoryWriteInput,
  BotMemoryWriteResult,
  BotMutationResult,
  BotOperationError,
  BotPlaybookListInput,
  BotPlaybookListResult,
  BotPlaybookSaveInput,
  BotPlaybookSaveResult,
  BotThreadsLaunchInput,
  BotThreadsLaunchResult,
  BotThreadsListInput,
  BotThreadsListResult,
  BotThreadsMoveInput,
  BotThreadsMoveResult,
  BotUpdateInput,
  BotWorkflowStartInput,
  BotWorkflowStartResult,
  BotWorkflowStopInput,
  BotWorkflowStopResult,
  BotSettingsGetInput,
  BotSettingsUpdateInput,
  BotSettingsResult,
} from "./bots.ts";
import { R3ThreadMoveError, R3ThreadMoveInput, R3ThreadMoveResult } from "./r3ThreadMove.ts";

export const BOT_WS_METHODS = {
  botsSubscribe: "bots.subscribe",
  botsList: "bots.list",
  botsGet: "bots.get",
  botsCreate: "bots.create",
  botsUpdate: "bots.update",
  botsDelete: "bots.delete",
  botsEnsureMainThread: "bots.ensureMainThread",
  botsInboxList: "bots.inbox.list",
  botsInboxRespond: "bots.inbox.respond",
  botsInboxDismiss: "bots.inbox.dismiss",
  botsThreadsList: "bots.threads.list",
  botsThreadsLaunch: "bots.threads.launch",
  botsThreadsMove: "bots.threads.move",
  botsMemoryList: "bots.memory.list",
  botsMemoryRead: "bots.memory.read",
  botsMemoryWrite: "bots.memory.write",
  botsPlaybooksList: "bots.playbooks.list",
  botsPlaybooksSave: "bots.playbooks.save",
  botsHandoffsList: "bots.handoffs.list",
  botsHandoffsCreate: "bots.handoffs.create",
  botsConnectedAppsCatalog: "bots.connectedApps.catalog",
  botsConnectedAppsSetupRecipe: "bots.connectedApps.setupRecipe",
  botsConnectedAppsConfigure: "bots.connectedApps.configure",
  botsWorkflowStart: "bots.workflowStart",
  botsWorkflowStop: "bots.workflowStop",
  botsSettingsGet: "bots.settings.get",
  botsSettingsUpdate: "bots.settings.update",
  r3ThreadsMove: "r3.threads.move",
} as const;

const BotRpcError = Schema.Union([BotOperationError, EnvironmentAuthorizationError]);

const WsBotsSubscribeRpc = Rpc.make(BOT_WS_METHODS.botsSubscribe, {
  payload: BotListInput,
  success: BotListResult,
  error: BotRpcError,
  stream: true,
});

const WsBotsListRpc = Rpc.make(BOT_WS_METHODS.botsList, {
  payload: BotListInput,
  success: BotListResult,
  error: BotRpcError,
});

const WsBotsGetRpc = Rpc.make(BOT_WS_METHODS.botsGet, {
  payload: BotGetInput,
  success: BotGetResult,
  error: BotRpcError,
});

const WsBotsCreateRpc = Rpc.make(BOT_WS_METHODS.botsCreate, {
  payload: BotCreateInput,
  success: BotMutationResult,
  error: BotRpcError,
});

const WsBotsUpdateRpc = Rpc.make(BOT_WS_METHODS.botsUpdate, {
  payload: BotUpdateInput,
  success: BotMutationResult,
  error: BotRpcError,
});

const WsBotsDeleteRpc = Rpc.make(BOT_WS_METHODS.botsDelete, {
  payload: BotDeleteInput,
  success: BotDeleteResult,
  error: BotRpcError,
});

const WsBotsEnsureMainThreadRpc = Rpc.make(BOT_WS_METHODS.botsEnsureMainThread, {
  payload: BotEnsureMainThreadInput,
  success: BotEnsureMainThreadResult,
  error: BotRpcError,
});

const WsBotsInboxListRpc = Rpc.make(BOT_WS_METHODS.botsInboxList, {
  payload: BotInboxListInput,
  success: BotInboxListResult,
  error: BotRpcError,
});

const WsBotsInboxRespondRpc = Rpc.make(BOT_WS_METHODS.botsInboxRespond, {
  payload: BotInboxRespondInput,
  success: BotInboxRespondResult,
  error: BotRpcError,
});

const WsBotsInboxDismissRpc = Rpc.make(BOT_WS_METHODS.botsInboxDismiss, {
  payload: BotInboxDismissInput,
  success: BotInboxRespondResult,
  error: BotRpcError,
});

const WsBotsThreadsListRpc = Rpc.make(BOT_WS_METHODS.botsThreadsList, {
  payload: BotThreadsListInput,
  success: BotThreadsListResult,
  error: BotRpcError,
});

const WsBotsThreadsLaunchRpc = Rpc.make(BOT_WS_METHODS.botsThreadsLaunch, {
  payload: BotThreadsLaunchInput,
  success: BotThreadsLaunchResult,
  error: BotRpcError,
});

const WsBotsThreadsMoveRpc = Rpc.make(BOT_WS_METHODS.botsThreadsMove, {
  payload: BotThreadsMoveInput,
  success: BotThreadsMoveResult,
  error: BotRpcError,
});

const WsBotsMemoryListRpc = Rpc.make(BOT_WS_METHODS.botsMemoryList, {
  payload: BotMemoryListInput,
  success: BotMemoryListResult,
  error: BotRpcError,
});

const WsBotsMemoryReadRpc = Rpc.make(BOT_WS_METHODS.botsMemoryRead, {
  payload: BotMemoryReadInput,
  success: BotMemoryReadResult,
  error: BotRpcError,
});

const WsBotsMemoryWriteRpc = Rpc.make(BOT_WS_METHODS.botsMemoryWrite, {
  payload: BotMemoryWriteInput,
  success: BotMemoryWriteResult,
  error: BotRpcError,
});

const WsBotsPlaybooksListRpc = Rpc.make(BOT_WS_METHODS.botsPlaybooksList, {
  payload: BotPlaybookListInput,
  success: BotPlaybookListResult,
  error: BotRpcError,
});

const WsBotsPlaybooksSaveRpc = Rpc.make(BOT_WS_METHODS.botsPlaybooksSave, {
  payload: BotPlaybookSaveInput,
  success: BotPlaybookSaveResult,
  error: BotRpcError,
});

const WsBotsHandoffsListRpc = Rpc.make(BOT_WS_METHODS.botsHandoffsList, {
  payload: BotHandoffListInput,
  success: BotHandoffListResult,
  error: BotRpcError,
});

const WsBotsHandoffsCreateRpc = Rpc.make(BOT_WS_METHODS.botsHandoffsCreate, {
  payload: BotHandoffCreateInput,
  success: BotHandoffMutationResult,
  error: BotRpcError,
});

const WsBotsConnectedAppsCatalogRpc = Rpc.make(BOT_WS_METHODS.botsConnectedAppsCatalog, {
  payload: Schema.Struct({}),
  success: BotConnectedAppCatalogResult,
  error: BotRpcError,
});

const WsBotsConnectedAppsSetupRecipeRpc = Rpc.make(BOT_WS_METHODS.botsConnectedAppsSetupRecipe, {
  payload: BotConnectedAppSetupRecipeInput,
  success: BotConnectedAppSetupRecipeResult,
  error: BotRpcError,
});

const WsBotsConnectedAppsConfigureRpc = Rpc.make(BOT_WS_METHODS.botsConnectedAppsConfigure, {
  payload: BotConnectedAppConfigureInput,
  success: BotConnectedAppConfigureResult,
  error: BotRpcError,
});

const WsBotsWorkflowStartRpc = Rpc.make(BOT_WS_METHODS.botsWorkflowStart, {
  payload: BotWorkflowStartInput,
  success: BotWorkflowStartResult,
  error: BotRpcError,
});

const WsBotsWorkflowStopRpc = Rpc.make(BOT_WS_METHODS.botsWorkflowStop, {
  payload: BotWorkflowStopInput,
  success: BotWorkflowStopResult,
  error: BotRpcError,
});

const WsBotsSettingsGetRpc = Rpc.make(BOT_WS_METHODS.botsSettingsGet, {
  payload: BotSettingsGetInput,
  success: BotSettingsResult,
  error: BotRpcError,
});

const WsBotsSettingsUpdateRpc = Rpc.make(BOT_WS_METHODS.botsSettingsUpdate, {
  payload: BotSettingsUpdateInput,
  success: BotSettingsResult,
  error: BotRpcError,
});

const WsR3ThreadsMoveRpc = Rpc.make(BOT_WS_METHODS.r3ThreadsMove, {
  payload: R3ThreadMoveInput,
  success: R3ThreadMoveResult,
  error: Schema.Union([R3ThreadMoveError, EnvironmentAuthorizationError]),
});

export const BOT_RPCS = [
  WsBotsSubscribeRpc,
  WsBotsListRpc,
  WsBotsGetRpc,
  WsBotsCreateRpc,
  WsBotsUpdateRpc,
  WsBotsDeleteRpc,
  WsBotsEnsureMainThreadRpc,
  WsBotsInboxListRpc,
  WsBotsInboxRespondRpc,
  WsBotsInboxDismissRpc,
  WsBotsThreadsListRpc,
  WsBotsThreadsLaunchRpc,
  WsBotsThreadsMoveRpc,
  WsBotsMemoryListRpc,
  WsBotsMemoryReadRpc,
  WsBotsMemoryWriteRpc,
  WsBotsPlaybooksListRpc,
  WsBotsPlaybooksSaveRpc,
  WsBotsHandoffsListRpc,
  WsBotsHandoffsCreateRpc,
  WsBotsConnectedAppsCatalogRpc,
  WsBotsConnectedAppsSetupRecipeRpc,
  WsBotsConnectedAppsConfigureRpc,
  WsBotsWorkflowStartRpc,
  WsBotsWorkflowStopRpc,
  WsBotsSettingsGetRpc,
  WsBotsSettingsUpdateRpc,
  WsR3ThreadsMoveRpc,
] as const;
