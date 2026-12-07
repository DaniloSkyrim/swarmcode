import { OrchestratorMcpFailure, type BotId } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Hash from "effect/Hash";
import * as Option from "effect/Option";

import * as AgyBotThreadRegistry from "../../../agy/AgyBotThreadRegistry.ts";
import * as AgyDatabase from "../../../agy/AgyDatabase.ts";
import * as AgyBotProfileService from "../../../agy/bots/AgyBotProfileService.ts";
import {
  BotConnectedAppsService,
  canonicalConnectedAppId,
} from "../../../bots/BotConnectedAppsService.ts";
import * as ConnectedAppMcpClient from "../../../bots/ConnectedAppMcpClient.ts";
import * as McpClientInput from "../../McpClientInput.ts";
import { loadCaller } from "../../threadAccess.ts";
import * as BotFactory from "./factory.ts";

const denied = (message: string) =>
  new OrchestratorMcpFailure({ code: "capability_denied", message });
const appFailure = (error: { readonly message: string }) =>
  new OrchestratorMcpFailure({ code: "orchestration_error", message: error.message });
const connectedAppsFailure = () =>
  new OrchestratorMcpFailure({
    code: "orchestration_error",
    message: "R3 could not read its connected app configuration.",
  });
const profilePolicyFailure = () =>
  new OrchestratorMcpFailure({
    code: "orchestration_error",
    message: "R3 could not verify the bot's allowed tool scopes.",
  });

/** A remote tool is read-only only when its server says so; anything else needs write scope. */
const isReadOnly = (tool: ConnectedAppMcpClient.RemoteTool) =>
  tool.annotations?.readOnlyHint === true;
const hashJson = (value: unknown) => Hash.string(JSON.stringify(value));

/** The calling bot's grant for `appId`, its scope, and the endpoint R3 holds for it. */
const appAccess = Effect.fn("mcp.bots.appAccess")(function* (appId: string) {
  const caller = yield* BotFactory.callingBot();
  const bot = caller?.bot;
  if (bot === undefined || bot === null || bot.archivedAt !== null)
    return yield* denied("Connected apps are reachable only from an active bot's own threads.");
  const id = canonicalConnectedAppId(appId);
  const connectedApps = yield* BotConnectedAppsService;
  const { apps } = yield* connectedApps
    .resolveForBot(bot.connectedAppIds, bot.connectedAppScopes)
    .pipe(Effect.mapError(connectedAppsFailure));
  const grant = apps.find((app) => canonicalConnectedAppId(app.id) === id);
  if (grant === undefined)
    return yield* denied(
      `@${bot.handle} has no grant for ${appId}. The user grants apps on the bot's Apps tab.`,
    );
  const endpoint = yield* connectedApps.endpointFor(id).pipe(Effect.mapError(connectedAppsFailure));
  if (endpoint === null)
    return yield* denied(
      `${grant.name} is not connected through R3. Use the provider's own ${grant.name} tools if this session has them, or ask the user to connect it in Bots → Connected apps.`,
    );
  return { bot, grant, endpoint };
});

/** Optional per-app tool allowlist configured in the bot's autonomy policy. */
const allowedToolsForApp = Effect.fn("mcp.bots.allowedToolsForApp")(function* (
  botId: BotId,
  canonicalId: string,
  rawAppId: string,
) {
  const profileService = Option.getOrUndefined(
    yield* Effect.serviceOption(AgyBotProfileService.AgyBotProfileService),
  );
  if (profileService === undefined) return null;
  // Fail closed when profile policy cannot be loaded so DB/read failures never grant unrestricted tools.
  const scopes = yield* profileService
    .getAllowedToolScopes(botId)
    .pipe(Effect.mapError(profilePolicyFailure));
  const normalizedCanonical = canonicalConnectedAppId(canonicalId);
  const normalizedRaw = rawAppId.trim().toLowerCase();
  const matchedTools = new Set<string>();
  let matched = false;
  for (const [scopeKey, tools] of Object.entries(scopes)) {
    const trimmedLower = scopeKey.trim().toLowerCase();
    if (
      trimmedLower === normalizedRaw ||
      trimmedLower === normalizedCanonical ||
      canonicalConnectedAppId(scopeKey) === normalizedCanonical
    ) {
      if (tools.length > 0) {
        matched = true;
        for (const tool of tools) {
          const trimmedTool = tool.trim();
          if (trimmedTool.length > 0) matchedTools.add(trimmedTool);
        }
      }
    }
  }
  return matched ? matchedTools : null;
});

/** Whether the calling thread (or any subagent ancestor) is marked read-only in `AgyBotThreadRegistry`. Fails closed on DB error. */
const isCallerReadOnlySwarmMember = Effect.fn("mcp.bots.isCallerReadOnlySwarmMember")(function* () {
  const context = yield* loadCaller();
  const threadId = context.caller?.id ?? context.scope.thread?.threadId;
  if (threadId === undefined) return false;
  const registryOpt = yield* Effect.serviceOption(AgyBotThreadRegistry.AgyBotThreadRegistry);
  const dbOpt = Option.isSome(registryOpt)
    ? Option.none()
    : yield* Effect.serviceOption(AgyDatabase.AgyDatabase);
  if (Option.isNone(registryOpt) && Option.isNone(dbOpt)) return false;
  const chain =
    context.caller !== undefined
      ? yield* AgyBotThreadRegistry.collectSubagentLineage(context.caller, (id) =>
          context.threads.getThreadShell(id).pipe(Effect.mapError(profilePolicyFailure)),
        )
      : [{ id: threadId, lineage: undefined }];
  for (const node of chain) {
    if (Option.isSome(registryOpt)) {
      const readOnly = yield* registryOpt.value
        .isReadOnly(node.id)
        .pipe(Effect.mapError(profilePolicyFailure));
      if (readOnly) return true;
    } else if (Option.isSome(dbOpt)) {
      const rows = yield* dbOpt.value.sql<{ readonly read_only: number }>`
          SELECT read_only
          FROM agy_swarm_bot_threads
          WHERE thread_id = ${node.id}
          LIMIT 1
        `.pipe(Effect.mapError(profilePolicyFailure));
      if (Number(rows[0]?.read_only ?? 0) !== 0) return true;
    }
  }
  return false;
});

export const listAppTools = Effect.fn("mcp.bots.listAppTools")(function* (input: {
  readonly appId: string;
}) {
  const { bot, grant, endpoint } = yield* appAccess(input.appId);
  const readOnlySwarm = yield* isCallerReadOnlySwarmMember();
  const effectiveScope = readOnlySwarm ? ("read" as const) : grant.scope;
  const allowedTools = yield* allowedToolsForApp(
    bot.id,
    canonicalConnectedAppId(grant.id),
    input.appId,
  );
  const client = yield* ConnectedAppMcpClient.ConnectedAppMcpClient;
  const tools = yield* client.listTools(endpoint).pipe(Effect.mapError(appFailure));
  return {
    scope: effectiveScope,
    tools: tools
      .filter(
        (tool) =>
          (effectiveScope === "write" || isReadOnly(tool)) &&
          (allowedTools === null || allowedTools.has(tool.name)),
      )
      .map((tool) => ({
        name: tool.name,
        ...(tool.description === undefined ? {} : { description: tool.description }),
        readOnly: isReadOnly(tool),
        ...(tool.inputSchema === undefined ? {} : { inputSchema: tool.inputSchema }),
      })),
  };
});

export const callAppTool = Effect.fn("mcp.bots.callAppTool")(function* (input: {
  readonly appId: string;
  readonly tool: string;
  readonly arguments: Readonly<Record<string, unknown>>;
}) {
  const { bot, grant, endpoint } = yield* appAccess(input.appId);
  const readOnlySwarm = yield* isCallerReadOnlySwarmMember();
  const allowedTools = yield* allowedToolsForApp(
    bot.id,
    canonicalConnectedAppId(grant.id),
    input.appId,
  );
  if (allowedTools !== null && !allowedTools.has(input.tool)) {
    return yield* denied(
      `Tool ${input.tool} on ${grant.name} is not in @${bot.handle}'s allowed tool scopes.`,
    );
  }
  const client = yield* ConnectedAppMcpClient.ConnectedAppMcpClient;
  const remoteTool = (yield* client.listTools(endpoint).pipe(Effect.mapError(appFailure))).find(
    (candidate) => candidate.name === input.tool,
  );
  const toolIsReadOnly = remoteTool !== undefined && isReadOnly(remoteTool);
  if (readOnlySwarm && !toolIsReadOnly) {
    return yield* denied(
      `Read-only swarm worker cannot call write tool "${input.tool}" on ${grant.name}.`,
    );
  }
  if (grant.scope !== "write" && !toolIsReadOnly) {
    return yield* denied(
      `${grant.name} is granted read-only, and ${input.tool} is not a read-only tool there.`,
    );
  }
  if (!toolIsReadOnly) {
    const profileService = Option.getOrUndefined(
      yield* Effect.serviceOption(AgyBotProfileService.AgyBotProfileService),
    );
    if (profileService !== undefined) {
      const gates = yield* profileService
        .getRequireApprovalFor(bot.id)
        .pipe(Effect.mapError(profilePolicyFailure));
      if (gates.includes("external_write")) {
        const state = `${bot.id}:${grant.id}:${input.tool}:${hashJson(input.arguments)}`;
        const reply = yield* McpClientInput.answered("bot-external-write");
        const answer =
          reply !== undefined && reply.state === state
            ? reply.answer
            : yield* McpClientInput.askApproval({
                key: "bot-external-write",
                state,
                message: `@${bot.handle} requires approval before running external write tool "${input.tool}" on ${grant.name}. Approve this call?`,
              });
        if (answer !== "accepted") {
          return yield* denied(
            answer === "declined"
              ? `The user declined external write "${input.tool}" on ${grant.name}.`
              : `External write "${input.tool}" on ${grant.name} requires user approval (${answer}).`,
          );
        }
      }
    }
  }
  const result = yield* client
    .callTool(endpoint, input.tool, { ...input.arguments })
    .pipe(Effect.mapError(appFailure));
  return {
    text: (result.content ?? [])
      .flatMap((part) => (part.text === undefined ? [] : [part.text]))
      .join("\n"),
    isError: result.isError === true,
    ...(result.structuredContent === undefined
      ? {}
      : { structuredContent: result.structuredContent }),
  };
});
