import {
  type BotRecord,
  MessageId,
  OrchestratorMcpFailure,
  type ProjectId,
  type RuntimeMode,
  ThreadId,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";

import * as AgyBotThreadRegistry from "../../../agy/AgyBotThreadRegistry.ts";
import * as AgyDatabase from "../../../agy/AgyDatabase.ts";
import { botDesignGuide } from "../../../bots/BotDesignGuide.ts";
import { botMainThreadTitle } from "../../../bots/BotIdentity.ts";
import { createdOverLink } from "../../../bots/BotLinkAccess.ts";
import * as BotMemoryService from "../../../bots/BotMemoryService.ts";
import * as BotService from "../../../bots/BotService.ts";
import * as ThreadMessageIntake from "../../../orchestration-v2/ThreadMessageIntake.ts";
import * as ManagedProjectFolders from "../../../project/ManagedProjectFolders.ts";
import * as ProjectService from "../../../project/ProjectService.ts";
import { runtimeModeRank } from "../../delegatedTaskModes.ts";
import { assertNotLinked, assertSameLink, fencingLinkOrigin } from "../../linkOrigin.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";
import * as McpToolAccess from "../../McpToolAccess.ts";
import {
  assertTargetWithinLimits,
  loadCaller,
  newCommandId,
  unavailable,
} from "../../threadAccess.ts";
import { BotsToolkit } from "./tools.ts";
import * as BotApps from "./apps.ts";
import * as BotFactory from "./factory.ts";

const botMemoryReadPath = (relativePath: string) =>
  relativePath === "IDENTITY.md" ||
  relativePath === "MEMORY.md" ||
  /^(?:topics|playbooks)\/[a-z0-9][a-z0-9-_]{0,63}\.md$/.test(relativePath);

const botMemoryWritePath = (relativePath: string) =>
  relativePath === "MEMORY.md" || /^topics\/[a-z0-9][a-z0-9-_]{0,63}\.md$/.test(relativePath);

const botMemoryDeletePath = (relativePath: string) =>
  /^topics\/[a-z0-9][a-z0-9-_]{0,63}\.md$/.test(relativePath);

const invalid = (message: string) =>
  new OrchestratorMcpFailure({ code: "invalid_request", message });

const botServiceFailure = (_error: BotService.BotServiceError) => unavailable();

const memoryFailure = (
  error:
    | BotMemoryService.BotMemoryPathError
    | BotMemoryService.BotMemoryConflictError
    | BotMemoryService.BotMemorySizeLimitError
    | BotMemoryService.BotMemoryIoError,
) =>
  error._tag === "BotMemoryIoError"
    ? unavailable()
    : new OrchestratorMcpFailure({ code: "invalid_request", message: error.message });

const requireBot = Effect.fn("mcp.bots.requireBot")(function* (botId: BotRecord["id"]) {
  const bots = yield* BotService.BotService;
  const bot = yield* bots.get({ id: botId }).pipe(Effect.mapError(botServiceFailure));
  if (bot === null) return yield* invalid("The bot was not found.");
  return bot;
});

const requireActiveBot = Effect.fn("mcp.bots.requireActiveBot")(function* (botId: BotRecord["id"]) {
  const bot = yield* requireBot(botId);
  if (bot.archivedAt !== null) return yield* invalid("An archived bot cannot start new work.");
  return bot;
});

const resolveBotByTarget = Effect.fn("mcp.bots.resolveBotByTarget")(function* (input: {
  readonly botId?: BotRecord["id"] | undefined;
  readonly handle?: string | undefined;
}) {
  if ((input.botId !== undefined) === (input.handle !== undefined)) {
    return yield* invalid("Exactly one of botId or handle is required.");
  }
  if (input.botId !== undefined) return yield* requireBot(input.botId);
  const bots = yield* BotService.BotService;
  const normalized = input.handle!.replace(/^@/, "").toLowerCase();
  const records = yield* bots
    .list({ includeArchived: true })
    .pipe(Effect.mapError(botServiceFailure));
  const match =
    records.find((bot) => bot.archivedAt === null && bot.handle === normalized) ??
    records.find((bot) => bot.handle === normalized);
  if (match === undefined) return yield* invalid(`No bot with handle @${normalized} was found.`);
  return match;
});

const resolveActiveBotByTarget = Effect.fn("mcp.bots.resolveActiveBotByTarget")(function* (input: {
  readonly botId?: BotRecord["id"] | undefined;
  readonly handle?: string | undefined;
}) {
  const bot = yield* resolveBotByTarget(input);
  if (bot.archivedAt !== null) return yield* invalid("An archived bot cannot start new work.");
  return bot;
});

const clampRuntimeMode = (callerMode: RuntimeMode, preferred: RuntimeMode | null): RuntimeMode =>
  preferred !== null && runtimeModeRank(preferred) <= runtimeModeRank(callerMode)
    ? preferred
    : callerMode;

const resolveBotProject = Effect.fn("mcp.bots.resolveBotProject")(function* (
  bot: BotRecord,
  requestedProjectId: ProjectId | undefined,
  callerProjectId: ProjectId | undefined,
) {
  if (requestedProjectId !== undefined) {
    if (bot.assignedProjectIds.length > 0 && !bot.assignedProjectIds.includes(requestedProjectId)) {
      return yield* invalid(`Project ${requestedProjectId} is not assigned to bot @${bot.handle}.`);
    }
    return requestedProjectId;
  }
  if (bot.assignedProjectIds.length > 0) {
    const projectService = yield* ProjectService.ProjectService;
    for (const candidateId of bot.assignedProjectIds) {
      const existing = yield* projectService
        .getById(candidateId)
        .pipe(Effect.orElseSucceed(() => Option.none()));
      if (Option.isSome(existing)) return candidateId;
    }
  }
  if (callerProjectId !== undefined) return callerProjectId;
  const folders = yield* ManagedProjectFolders.ManagedProjectFolders;
  const scratch = yield* folders.ensureScratchProject.pipe(
    Effect.mapError((error) => invalid(error.message)),
  );
  return scratch.projectId;
});

/**
 * Work a link paired below full access started may act only for bots that link created: the
 * rest are this environment's, with grants such as connected apps the link must not borrow.
 */
const requireLinkMayActFor = Effect.fn("mcp.bots.requireLinkMayActFor")(function* (
  bot: BotRecord,
  what: string,
) {
  const context = yield* loadCaller();
  const origin = fencingLinkOrigin(context);
  if (origin !== undefined && !createdOverLink(bot, origin)) {
    yield* assertNotLinked(context, `${what}, a bot that link did not create`);
  }
  return bot;
});

const lookupSwarmThreadBinding = Effect.fn("mcp.bots.lookupSwarmThreadBinding")(function* (
  threadId: ThreadId,
) {
  const registryOpt = yield* Effect.serviceOption(AgyBotThreadRegistry.AgyBotThreadRegistry);
  if (Option.isSome(registryOpt)) {
    return yield* registryOpt.value.getBinding(threadId).pipe(Effect.mapError(() => unavailable()));
  }
  const dbOpt = yield* Effect.serviceOption(AgyDatabase.AgyDatabase);
  if (Option.isNone(dbOpt)) return null;
  const rows = yield* dbOpt.value.sql<{
    readonly bot_id: string | null;
    readonly swarm_id: string;
    readonly member_name: string;
    readonly read_only: number;
    readonly created_at: string;
  }>`
    SELECT bot_id, swarm_id, member_name, read_only, created_at
    FROM agy_swarm_bot_threads
    WHERE thread_id = ${threadId}
    LIMIT 1
  `.pipe(Effect.mapError(() => unavailable()));
  const row = rows[0];
  if (row === undefined) return null;
  return {
    threadId,
    botId: row.bot_id as BotRecord["id"] | null,
    swarmId: row.swarm_id,
    memberName: row.member_name,
    readOnly: Number(row.read_only) !== 0,
    createdAt: row.created_at,
  } satisfies AgyBotThreadRegistry.AgyBotThreadBinding;
});

/**
 * A bot's thread acts only as that bot: it can't write another bot's memory or playbooks, start
 * its threads, or hand off in its name. A user's thread or outside client acts for the user.
 * Stateless swarm workers and read-only swarm members are explicitly rejected.
 */
const requireActingAs = Effect.fn("mcp.bots.requireActingAs")(function* (
  botId: BotRecord["id"],
  action: string,
) {
  const context = yield* loadCaller();
  const caller = yield* BotFactory.callingBot();
  const chain =
    context.caller === undefined
      ? []
      : yield* AgyBotThreadRegistry.collectSubagentLineage(context.caller, (id) =>
          context.threads.getThreadShell(id).pipe(Effect.mapError(unavailable)),
        );
  for (const node of chain) {
    const binding = yield* lookupSwarmThreadBinding(node.id);
    if (
      (node.lineage?.swarmMember === true && (binding?.botId == null || caller === undefined)) ||
      (binding !== null && binding.botId === null && binding.memberName !== "coordinator")
    ) {
      return yield* new OrchestratorMcpFailure({
        code: "capability_denied",
        message: `Stateless swarm workers cannot ${action} for a persistent bot.`,
      });
    }
    if (binding?.readOnly === true) {
      return yield* new OrchestratorMcpFailure({
        code: "capability_denied",
        message: `Read-only swarm workers cannot ${action}.`,
      });
    }
  }
  if (caller !== undefined && caller.botId !== botId) {
    const handle = caller.bot === null ? "this bot" : `@${caller.bot.handle}`;
    return yield* new OrchestratorMcpFailure({
      code: "capability_denied",
      message: `A bot's thread can only ${action} for itself; ${handle} can send the work to the other bot's main chat with t3_thread_send instead.`,
    });
  }
  const bot = yield* requireActiveBot(botId);
  return yield* requireLinkMayActFor(bot, `${action} for @${bot.handle}`);
});

const launchFailure = (error: { readonly _tag: string; readonly message?: string }) =>
  error._tag === "ThreadManagementProviderInstanceDisabledError" && error.message !== undefined
    ? invalid(error.message)
    : unavailable();

export const layer = McpToolAccess.toLayer(BotsToolkit, {
  bot_design_guide: McpToolAccess.reads(() => Effect.succeed({ guide: botDesignGuide })),
  bot_create: McpToolAccess.actsAsCallerAcrossLinks(
    BotFactory.create,
    BotFactory.checkFactoryCallerHere,
  ),
  bot_update: McpToolAccess.actsAsCallerAcrossLinks(
    BotFactory.update,
    BotFactory.checkFactoryCallerHere,
  ),
  bot_hatch_setup: McpToolAccess.writesWithCapability(BotFactory.setupHatch),
  bot_app_tools: McpToolAccess.reads(BotApps.listAppTools),
  bot_app_call: McpToolAccess.writesWithCapability(BotApps.callAppTool, {
    allowReadOnlySwarmMember: true,
  }),

  bot_list: McpToolAccess.reads((_input) =>
    Effect.gen(function* () {
      const bots = yield* BotService.BotService;
      const records = yield* bots.list().pipe(Effect.mapError(botServiceFailure));
      return {
        bots: records.map((bot) => ({
          id: bot.id,
          name: bot.name,
          handle: bot.handle,
          ...(bot.title === undefined ? {} : { title: bot.title }),
          ...(bot.description === undefined ? {} : { description: bot.description }),
          mainThreadId: bot.mainThreadId,
          defaultRuntimeMode: bot.defaultRuntimeMode,
          assignedProjectIds: bot.assignedProjectIds,
          browserProfileId: bot.browserProfileId,
          preferredModelSelection: bot.preferredModelSelection,
          connectedAppIds: bot.connectedAppIds,
          skillNames: bot.skillNames,
          canCreateBots: bot.canCreateBots === true,
        })),
      };
    }),
  ),

  bot_open: McpToolAccess.startsThreads(
    (_input) => ({}),
    (input, { runtimeMode, interactionMode, linkOrigin }) =>
      Effect.gen(function* () {
        const caller = yield* loadCaller();
        const target = yield* resolveActiveBotByTarget(input);
        const bots = yield* BotService.BotService;
        return yield* bots.withMainThreadLock(
          target.id,
          Effect.gen(function* () {
            const bot = yield* requireActingAs(target.id, "open a thread");
            const liveMain =
              bot.mainThreadId === null
                ? null
                : yield* caller.threads
                    .getThreadShell(bot.mainThreadId)
                    .pipe(Effect.mapError(unavailable));
            const mainShell =
              liveMain !== null && liveMain.deletedAt === null && liveMain.archivedAt === null
                ? liveMain
                : null;
            if (mainShell !== null) {
              const link = McpInvocationContext.threadLinkFor(
                caller.scope,
                mainShell.id,
                mainShell.title,
              );
              if (input.message === undefined) {
                return {
                  botId: bot.id,
                  handle: bot.handle,
                  threadId: mainShell.id,
                  link,
                  created: false,
                };
              }
              if (mainShell.id !== caller.scope.thread?.threadId) {
                yield* assertTargetWithinLimits(caller.limits, mainShell);
                yield* assertSameLink(caller, mainShell);
              }
              const commandId = yield* newCommandId();
              const messageId = MessageId.make(commandId);
              yield* ThreadMessageIntake.sendToThread({
                projectId: mainShell.projectId,
                commandId,
                threadId: mainShell.id,
                messageId,
                ...(caller.scope.thread === undefined
                  ? {}
                  : { senderThreadId: caller.scope.thread.threadId }),
                text: input.message,
                attachments: [],
                mode: "queue",
                createdBy: "agent",
                creationSource: "mcp",
              }).pipe(Effect.mapError(launchFailure));
              return {
                botId: bot.id,
                handle: bot.handle,
                threadId: mainShell.id,
                link,
                created: false,
                messageId,
              };
            }
            const projectId = yield* resolveBotProject(
              bot,
              input.projectId,
              caller.caller?.projectId,
            );
            const modelSelection =
              input.modelSelection ??
              (yield* BotFactory.botModel(bot, projectId, caller.caller?.modelSelection));
            if (modelSelection === null) {
              return yield* invalid(
                `No model is configured for @${bot.handle} and no provider is ready. Pass modelSelection.`,
              );
            }
            const commandId = yield* newCommandId();
            const threadId = ThreadId.make(commandId);
            const messageId = input.message === undefined ? undefined : MessageId.make(commandId);
            const result = yield* ThreadMessageIntake.launchThread({
              commandId,
              threadId,
              projectId,
              title: botMainThreadTitle(bot.name),
              titleRenamed: true,
              modelSelection,
              runtimeMode: clampRuntimeMode(runtimeMode, bot.defaultRuntimeMode),
              interactionMode,
              workspaceStrategy: { type: "root" },
              ...(input.message === undefined || messageId === undefined
                ? {}
                : {
                    initialMessage: {
                      messageId,
                      ...(caller.scope.thread === undefined
                        ? {}
                        : { senderThreadId: caller.scope.thread.threadId }),
                      text: input.message,
                      attachments: [],
                    },
                  }),
              createdBy: "agent",
              creationSource: "mcp",
              ...(linkOrigin === undefined ? {} : { linkOrigin }),
            }).pipe(Effect.mapError(launchFailure));
            if (fencingLinkOrigin(caller) === undefined) {
              yield* bots
                .setMainThreadId({ id: bot.id, threadId: result.threadId })
                .pipe(Effect.mapError(unavailable));
            }
            return {
              botId: bot.id,
              handle: bot.handle,
              threadId: result.threadId,
              link: McpInvocationContext.threadLinkFor(
                caller.scope,
                result.threadId,
                result.projection.thread.title,
              ),
              created: true,
              ...(messageId === undefined ? {} : { messageId }),
            };
          }),
        );
      }),
    "stamped",
  ),

  bot_memory_read: McpToolAccess.reads((input) =>
    Effect.gen(function* () {
      if (!botMemoryReadPath(input.relativePath)) {
        return yield* invalid(
          "Read IDENTITY.md, MEMORY.md, topics/<slug>.md, or playbooks/<slug>.md.",
        );
      }
      const bot = yield* requireBot(input.botId);
      yield* requireLinkMayActFor(bot, `read memory for @${bot.handle}`);
      const memory = yield* BotMemoryService.BotMemoryService;
      const file = yield* memory
        .readFile(bot, input.relativePath)
        .pipe(Effect.mapError(memoryFailure));
      return { file };
    }),
  ),

  bot_memory_write: McpToolAccess.writes(
    (input) =>
      Effect.gen(function* () {
        if (!botMemoryWritePath(input.relativePath)) {
          return yield* invalid("Write MEMORY.md or topics/<slug>.md.");
        }
        const bot = yield* requireActingAs(input.botId, "write memory");
        const memory = yield* BotMemoryService.BotMemoryService;
        const file = yield* memory
          .writeFile(bot, {
            relativePath: input.relativePath,
            content: input.content,
            ...(input.expectedSha256 === undefined ? {} : { expectedSha256: input.expectedSha256 }),
          })
          .pipe(Effect.mapError(memoryFailure));
        return { file };
      }),
    // A link's own bots only, which requireActingAs holds it to.
    { linkedCallers: "allowed" },
  ),

  bot_memory_delete: McpToolAccess.writes(
    (input) =>
      Effect.gen(function* () {
        if (!botMemoryDeletePath(input.relativePath)) {
          return yield* invalid(
            "Only topic notes under topics/<slug>.md can be deleted. IDENTITY.md and MEMORY.md cannot be deleted.",
          );
        }
        const bot = yield* requireActingAs(input.botId, "delete memory");
        const memory = yield* BotMemoryService.BotMemoryService;
        const deleted = yield* memory
          .deleteFile(
            bot,
            input.relativePath,
            input.expectedSha256 === undefined
              ? undefined
              : { expectedSha256: input.expectedSha256 },
          )
          .pipe(Effect.mapError(memoryFailure));
        return { botId: bot.id, relativePath: input.relativePath, deleted };
      }),
    { linkedCallers: "allowed" },
  ),

  bot_playbook_list: McpToolAccess.reads((input) =>
    Effect.gen(function* () {
      const bot = yield* requireBot(input.botId);
      yield* requireLinkMayActFor(bot, `list playbooks for @${bot.handle}`);
      const memory = yield* BotMemoryService.BotMemoryService;
      const playbooks = yield* memory.listPlaybooks(bot).pipe(Effect.mapError(memoryFailure));
      return { playbooks };
    }),
  ),

  bot_playbook_save: McpToolAccess.writes(
    (input) =>
      Effect.gen(function* () {
        const bot = yield* requireActingAs(input.botId, "save playbooks");
        const memory = yield* BotMemoryService.BotMemoryService;
        const playbook = yield* memory
          .savePlaybook(bot, {
            slug: input.slug,
            title: input.title,
            ...(input.description === undefined ? {} : { description: input.description }),
            content: input.content,
            ...(input.expectedSha256 === undefined ? {} : { expectedSha256: input.expectedSha256 }),
          })
          .pipe(Effect.mapError(memoryFailure));
        return { playbook };
      }),
    { linkedCallers: "allowed" },
  ),

  bot_playbook_delete: McpToolAccess.writes(
    (input) =>
      Effect.gen(function* () {
        const bot = yield* requireActingAs(input.botId, "delete playbooks");
        const memory = yield* BotMemoryService.BotMemoryService;
        const relativePath = `playbooks/${input.slug}.md`;
        const deleted = yield* memory
          .deleteFile(
            bot,
            relativePath,
            input.expectedSha256 === undefined
              ? undefined
              : { expectedSha256: input.expectedSha256 },
          )
          .pipe(Effect.mapError(memoryFailure));
        return { botId: bot.id, slug: input.slug, relativePath, deleted };
      }),
    { linkedCallers: "allowed" },
  ),
});
