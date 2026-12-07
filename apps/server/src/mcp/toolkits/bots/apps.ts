import { OrchestratorMcpFailure, type BotId } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";

import * as AgyBotProfileService from "../../../agy/bots/AgyBotProfileService.ts";
import {
  BotConnectedAppsService,
  canonicalConnectedAppId,
} from "../../../bots/BotConnectedAppsService.ts";
import * as ConnectedAppMcpClient from "../../../bots/ConnectedAppMcpClient.ts";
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

export const listAppTools = Effect.fn("mcp.bots.listAppTools")(function* (input: {
  readonly appId: string;
}) {
  const { bot, grant, endpoint } = yield* appAccess(input.appId);
  const allowedTools = yield* allowedToolsForApp(
    bot.id,
    canonicalConnectedAppId(grant.id),
    input.appId,
  );
  const client = yield* ConnectedAppMcpClient.ConnectedAppMcpClient;
  const tools = yield* client.listTools(endpoint).pipe(Effect.mapError(appFailure));
  return {
    scope: grant.scope,
    tools: tools
      .filter(
        (tool) =>
          (grant.scope === "write" || isReadOnly(tool)) &&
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
  if (grant.scope !== "write") {
    const tool = (yield* client.listTools(endpoint).pipe(Effect.mapError(appFailure))).find(
      (candidate) => candidate.name === input.tool,
    );
    if (tool === undefined || !isReadOnly(tool))
      return yield* denied(
        `${grant.name} is granted read-only, and ${input.tool} is not a read-only tool there.`,
      );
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
