import {
  type BotRecord,
  MessageId,
  OrchestratorMcpFailure,
  type PeerLinkName,
  type ProjectId,
  type RuntimeMode,
  ThreadId,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";

import * as BotHandoffService from "../../../bots/BotHandoffService.ts";
import { botDesignGuide } from "../../../bots/BotDesignGuide.ts";
import { createdOverLink } from "../../../bots/BotLinkAccess.ts";
import * as BotMemoryService from "../../../bots/BotMemoryService.ts";
import * as BotService from "../../../bots/BotService.ts";
import * as BotStore from "../../../bots/BotStore.ts";
import { moveThreadToBot } from "../../../bots/BotThreadMove.ts";
import * as ThreadMessageIntake from "../../../orchestration-v2/ThreadMessageIntake.ts";
import * as ThreadManagement from "../../../orchestration-v2/ThreadManagementService.ts";
import * as ProjectionStore from "../../../orchestration-v2/ProjectionStore.ts";
import * as ManagedProjectFolders from "../../../project/ManagedProjectFolders.ts";
import * as PeerForwarding from "../../../peer/PeerForwarding.ts";
import * as PeerLinks from "../../../peer/PeerLinks.ts";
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

const invalid = (message: string) =>
  new OrchestratorMcpFailure({ code: "invalid_request", message });

const botServiceFailure = (_error: BotService.BotServiceError) => unavailable();

const memoryFailure = (
  error:
    | BotMemoryService.BotMemoryPathError
    | BotMemoryService.BotMemoryConflictError
    | BotMemoryService.BotMemoryIoError,
) =>
  error._tag === "BotMemoryIoError"
    ? unavailable()
    : new OrchestratorMcpFailure({ code: "invalid_request", message: error.message });

const handoffFailure = (
  error:
    | BotHandoffService.BotHandoffServiceError
    | BotHandoffService.BotHandoffNotFoundError
    | BotHandoffService.BotHandoffTargetError
    | BotHandoffService.BotHandoffSelfError
    | BotHandoffService.BotHandoffCycleError
    | BotHandoffService.BotHandoffDepthError
    | BotHandoffService.BotHandoffStatusError,
) =>
  error._tag === "BotHandoffServiceError"
    ? unavailable()
    : new OrchestratorMcpFailure({ code: "invalid_request", message: error.message });

const launchFailure = (error: { readonly _tag: string; readonly message?: string }) =>
  error._tag === "ThreadManagementProviderInstanceDisabledError" && error.message !== undefined
    ? invalid(error.message)
    : unavailable();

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
  if (bot.assignedProjectIds[0] !== undefined) return bot.assignedProjectIds[0];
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

/**
 * A bot's thread acts only as that bot: it can't write another bot's memory or playbooks, start
 * its threads, or hand off in its name. A user's thread or outside client acts for the user.
 */
const requireActingAs = Effect.fn("mcp.bots.requireActingAs")(function* (
  botId: BotRecord["id"],
  action: string,
) {
  const caller = yield* BotFactory.callingBot();
  if (caller !== undefined && caller.botId !== botId) {
    const handle = caller.bot === null ? "this bot" : `@${caller.bot.handle}`;
    return yield* new OrchestratorMcpFailure({
      code: "capability_denied",
      message: `A bot's thread can only ${action} for itself; ${handle} can hand the work off with bot_handoff instead.`,
    });
  }
  const bot = yield* requireActiveBot(botId);
  return yield* requireLinkMayActFor(bot, `${action} for @${bot.handle}`);
});

/** The model every bot without its own preferred model runs on, when one is set. */
const botTitle = (title: string | undefined, message: string) => {
  if (title !== undefined) return title;
  const firstLine = message.replace(/\s+/g, " ").trim();
  return Array.from(firstLine.length === 0 ? "Bot task" : firstLine)
    .slice(0, 80)
    .join("");
};

const handoffPrompt = (fromBot: BotRecord, prompt: string, summary: string | null | undefined) =>
  [
    `[Bot handoff from @${fromBot.handle}]`,
    summary == null || summary.trim() === "" ? null : `Context: ${summary}`,
    prompt,
  ]
    .filter((part) => part !== null)
    .join("\n\n");

/** Threads here that a linked environment's bot owns, for that environment's `bot_list_threads`. */
const linkedBotThreadsHere = Effect.fn("mcp.bots.linkedBotThreadsHere")(function* (
  scope: McpInvocationContext.McpInvocationContext["Service"],
  input: { readonly botId: BotRecord["id"]; readonly includeArchived?: boolean | undefined },
) {
  const projections = yield* ProjectionStore.ProjectionStoreV2;
  const decodeShells = yield* projections.readShellSnapshot().pipe(Effect.mapError(unavailable));
  const shells = yield* decodeShells.pipe(Effect.mapError(unavailable));
  return [...shells.threads, ...shells.archivedThreads]
    .filter(
      (shell) =>
        shell.managedByLinkedBot?.botId === input.botId &&
        (input.includeArchived === true || shell.archivedAt === null),
    )
    .map((shell) => {
      // No inbox here holds a linked bot's requests, so the thread's own waiting one counts.
      const kind = shell.pendingRuntimeRequest?.kind;
      return {
        threadId: shell.id,
        projectId: shell.projectId,
        title: shell.title,
        status: shell.status,
        settled: shell.settledOverride === "settled",
        updatedAt: DateTime.formatIso(shell.updatedAt),
        isMainThread: false,
        pendingApprovalsCount: kind === undefined || kind === "user_input" ? 0 : 1,
        pendingQuestionsCount: kind === "user_input" ? 1 : 0,
        link: McpInvocationContext.threadLinkFor(scope, shell.id, shell.title),
      };
    });
});

/** The bot's threads on every linked environment, asked only when links exist. */
const botThreadsOnLinkedEnvironments = Effect.fn("mcp.bots.botThreadsOnLinkedEnvironments")(
  function* (
    scope: McpInvocationContext.McpInvocationContext["Service"],
    input: { readonly botId: BotRecord["id"]; readonly includeArchived?: boolean | undefined },
  ) {
    const links = yield* Effect.serviceOption(PeerLinks.PeerLinks);
    const forwarding = yield* Effect.serviceOption(PeerForwarding.PeerForwarding);
    if (Option.isNone(links) || Option.isNone(forwarding) || scope.linkedEnvironments === false) {
      return { threads: [], unreachable: [] };
    }
    const names = yield* links.value.names.pipe(
      Effect.orElseSucceed((): ReadonlyArray<PeerLinkName> => []),
    );
    const results = yield* Effect.forEach(
      names,
      (link) =>
        forwarding.value
          .call(scope, BotsToolkit.tools.bot_list_threads, link.environmentId, {
            environmentId: link.environmentId,
            botId: input.botId,
            ...(input.includeArchived === undefined
              ? {}
              : { includeArchived: input.includeArchived }),
          })
          .pipe(
            Effect.map((result) => ({
              threads: result.threads.map((thread) => ({
                ...thread,
                environmentId: link.environmentId,
              })),
              unreachable: [],
            })),
            Effect.orElseSucceed(() => ({ threads: [], unreachable: [link.label] })),
          ),
      { concurrency: "unbounded" },
    );
    return {
      threads: results.flatMap((result) => result.threads),
      unreachable: results.flatMap((result) => result.unreachable),
    };
  },
);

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
  bot_app_call: McpToolAccess.writesWithCapability(BotApps.callAppTool),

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
        const projectId = yield* resolveBotProject(bot, input.projectId, caller.caller?.projectId);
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
          title: `${bot.name} main`,
          titleRenamed: true,
          modelSelection,
          runtimeMode: clampRuntimeMode(runtimeMode, bot.defaultRuntimeMode),
          interactionMode,
          managedByBotId: bot.id,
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
          const bots = yield* BotService.BotService;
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
    "stamped",
  ),

  bot_spawn_thread: McpToolAccess.startsThreads(
    (_input) => ({}),
    (input, { runtimeMode, interactionMode, linkOrigin }) =>
      Effect.gen(function* () {
        const caller = yield* loadCaller();
        const target = yield* resolveActiveBotByTarget(input);
        const bot = yield* requireActingAs(target.id, "start threads");
        const projectId = yield* resolveBotProject(bot, input.projectId, caller.caller?.projectId);
        const modelSelection =
          input.modelSelection ??
          (yield* BotFactory.botModel(bot, projectId, caller.caller?.modelSelection));
        if (modelSelection === null) {
          return yield* invalid(
            `No model is configured for @${bot.handle} and no provider is ready. Pass modelSelection.`,
          );
        }
        const startedRuntimeMode = clampRuntimeMode(runtimeMode, bot.defaultRuntimeMode);
        const commandId = yield* newCommandId();
        const threadId = ThreadId.make(commandId);
        const messageId = MessageId.make(commandId);
        const result = yield* ThreadMessageIntake.launchThread({
          commandId,
          threadId,
          projectId,
          title: botTitle(input.title, input.message),
          ...(input.title === undefined ? {} : { titleRenamed: true }),
          modelSelection,
          runtimeMode: startedRuntimeMode,
          interactionMode,
          managedByBotId: bot.id,
          workspaceStrategy: input.workspaceStrategy ?? { type: "root" },
          initialMessage: {
            messageId,
            ...(caller.scope.thread === undefined
              ? {}
              : { senderThreadId: caller.scope.thread.threadId }),
            text: input.message,
            attachments: [],
          },
          createdBy: "agent",
          creationSource: "mcp",
          ...(linkOrigin === undefined ? {} : { linkOrigin }),
        }).pipe(Effect.mapError(launchFailure));
        return {
          threadId: result.threadId,
          link: McpInvocationContext.threadLinkFor(
            caller.scope,
            result.threadId,
            result.projection.thread.title,
          ),
          projectId: result.projection.thread.projectId,
          modelSelection: result.projection.thread.modelSelection,
        };
      }),
    "stamped",
  ),

  bot_list_threads: McpToolAccess.reads((input) =>
    Effect.gen(function* () {
      const scope = yield* McpInvocationContext.McpInvocationContext;
      const linkedCaller = scope.client?.linked === true;
      if (linkedCaller && input.botId !== undefined && input.handle === undefined) {
        const found = yield* BotService.BotService.pipe(
          Effect.flatMap((bots) => bots.get({ id: input.botId! })),
          Effect.mapError(botServiceFailure),
        );
        // A linked environment asks for its own bot's threads here.
        if (found === null) {
          return {
            threads: yield* linkedBotThreadsHere(scope, {
              botId: input.botId,
              includeArchived: input.includeArchived,
            }),
          };
        }
      }
      const bot = yield* resolveBotByTarget(input);
      const projections = yield* ProjectionStore.ProjectionStoreV2;
      const store = yield* BotStore.BotStore;
      const decodeShells = yield* projections
        .readShellSnapshot()
        .pipe(Effect.mapError(unavailable));
      const shells = yield* decodeShells.pipe(Effect.mapError(unavailable));
      const inbox = yield* store
        .listInboxItems({ botId: bot.id, status: "pending" })
        .pipe(Effect.mapError(unavailable));
      const counts = new Map<string, { approvals: number; questions: number }>();
      for (const item of inbox) {
        const count = counts.get(item.threadId) ?? { approvals: 0, questions: 0 };
        if (item.kind === "permission_approval") count.approvals += 1;
        if (item.kind === "user_question") count.questions += 1;
        counts.set(item.threadId, count);
      }
      const threads = [...shells.threads, ...shells.archivedThreads]
        .filter(
          (shell) =>
            (shell.managedByBotId === bot.id ||
              (shell.managedByBotId === undefined && shell.id === bot.mainThreadId)) &&
            (input.includeArchived === true || shell.archivedAt === null),
        )
        .toSorted(
          (left, right) =>
            DateTime.toEpochMillis(right.updatedAt) - DateTime.toEpochMillis(left.updatedAt),
        )
        .map((shell) => {
          const count = counts.get(shell.id) ?? { approvals: 0, questions: 0 };
          return {
            threadId: shell.id,
            projectId: shell.projectId,
            title: shell.title,
            status: shell.status,
            settled: shell.settledOverride === "settled",
            updatedAt: DateTime.formatIso(shell.updatedAt),
            isMainThread: shell.id === bot.mainThreadId,
            pendingApprovalsCount: count.approvals,
            pendingQuestionsCount: count.questions,
            link: McpInvocationContext.threadLinkFor(scope, shell.id, shell.title),
          };
        });
      if (linkedCaller) return { threads };
      const elsewhere = yield* botThreadsOnLinkedEnvironments(scope, {
        botId: bot.id,
        includeArchived: input.includeArchived,
      });
      return {
        threads: [...threads, ...elsewhere.threads].toSorted((left, right) =>
          right.updatedAt.localeCompare(left.updatedAt),
        ),
        ...(elsewhere.unreachable.length === 0
          ? {}
          : { unreachableEnvironments: elsewhere.unreachable }),
      };
    }),
  ),

  bot_handoff: McpToolAccess.startsThreads(
    (_input) => ({}),
    (input, { runtimeMode, interactionMode, linkOrigin }) =>
      Effect.gen(function* () {
        if ((input.toBotId !== undefined) === (input.toHandle !== undefined)) {
          return yield* invalid("Exactly one of toBotId or toHandle is required.");
        }
        const caller = yield* loadCaller();
        const scope = caller.scope;
        const fromBot = yield* requireActingAs(input.fromBotId, "hand off work");
        const handoffs = yield* BotHandoffService.BotHandoffService;
        const bots = yield* BotService.BotService;
        const targetBot =
          input.toBotId !== undefined
            ? yield* requireActiveBot(input.toBotId)
            : yield* bots.list().pipe(
                Effect.mapError(botServiceFailure),
                Effect.flatMap((records) => {
                  const handle = input.toHandle?.replace(/^@/, "").toLowerCase();
                  const target = records.find(
                    (bot) => bot.archivedAt === null && bot.handle === handle,
                  );
                  return target === undefined
                    ? invalid("The handoff target bot could not be found.")
                    : Effect.succeed(target);
                }),
              );
        yield* requireLinkMayActFor(targetBot, `hand work off to @${targetBot.handle}`);
        const threads = yield* ThreadManagement.ThreadManagementService;
        const sourceShell = yield* threads
          .getThreadShell(input.sourceThreadId)
          .pipe(Effect.mapError(unavailable));
        if (sourceShell === null || sourceShell.deletedAt !== null) {
          return yield* invalid("The handoff source thread was not found.");
        }
        const handoff = yield* handoffs
          .create({
            fromBotId: input.fromBotId,
            ...(input.toBotId === undefined ? {} : { toBotId: input.toBotId }),
            ...(input.toHandle === undefined ? {} : { toHandle: input.toHandle }),
            sourceThreadId: input.sourceThreadId,
            prompt: input.prompt,
            ...(input.summary === undefined ? {} : { summary: input.summary }),
          })
          .pipe(Effect.mapError(handoffFailure));
        const text = handoffPrompt(fromBot, input.prompt, input.summary);
        const commandId = yield* newCommandId();
        const targetMessageId = MessageId.make(commandId);
        const liveMain =
          targetBot.mainThreadId === null
            ? null
            : yield* threads
                .getThreadShell(targetBot.mainThreadId)
                .pipe(Effect.mapError(unavailable));
        const mainShell =
          liveMain !== null && liveMain.deletedAt === null && liveMain.archivedAt === null
            ? liveMain
            : null;
        if (mainShell !== null && mainShell.id !== caller.scope.thread?.threadId) {
          yield* assertTargetWithinLimits(caller.limits, mainShell);
          yield* assertSameLink(caller, mainShell);
        }
        const targetThreadId = mainShell?.id ?? ThreadId.make(commandId);
        // Recorded before delivery, with the message it sends, so a fast reply is never missed.
        const started = yield* handoffs
          .start(handoff.id, targetThreadId, { targetMessageId })
          .pipe(Effect.mapError(handoffFailure));
        const deliver = Effect.gen(function* () {
          if (mainShell !== null) {
            yield* ThreadMessageIntake.sendToThread({
              projectId: mainShell.projectId,
              commandId,
              threadId: mainShell.id,
              messageId: targetMessageId,
              ...(scope.thread === undefined ? {} : { senderThreadId: scope.thread.threadId }),
              text,
              attachments: [],
              // A handoff waits for the target's current turn instead of steering it.
              mode: "queue",
              createdBy: "agent",
              creationSource: "mcp",
            }).pipe(Effect.mapError(launchFailure));
            return;
          }
          const projectId = targetBot.assignedProjectIds[0] ?? sourceShell.projectId;
          const modelSelection = (yield* BotFactory.botModel(
            targetBot,
            projectId,
            sourceShell.modelSelection,
          ))!;
          const startedRuntimeMode = clampRuntimeMode(runtimeMode, targetBot.defaultRuntimeMode);
          yield* ThreadMessageIntake.launchThread({
            commandId,
            threadId: targetThreadId,
            projectId,
            title: botTitle(undefined, input.prompt),
            modelSelection,
            runtimeMode: startedRuntimeMode,
            interactionMode,
            managedByBotId: targetBot.id,
            workspaceStrategy: { type: "root" },
            initialMessage: {
              messageId: targetMessageId,
              ...(scope.thread === undefined ? {} : { senderThreadId: scope.thread.threadId }),
              text,
              attachments: [],
            },
            createdBy: "agent",
            creationSource: "mcp",
            ...(linkOrigin === undefined ? {} : { linkOrigin }),
          }).pipe(Effect.mapError(launchFailure));
        });
        yield* deliver.pipe(Effect.tapError(() => handoffs.cancel(handoff.id).pipe(Effect.ignore)));
        return {
          handoffId: handoff.id,
          targetBotId: targetBot.id,
          targetThreadId,
          status: started.status,
        };
      }),
    "stamped",
  ),

  bot_transfer_thread: McpToolAccess.writes((input) =>
    Effect.gen(function* () {
      const threads = yield* ThreadManagement.ThreadManagementService;
      const shell = yield* threads
        .getThreadShell(input.threadId)
        .pipe(Effect.mapError(unavailable));
      // A bot moves only threads it manages, and adopts an unowned thread only for itself.
      const caller = yield* BotFactory.callingBot();
      const owner = shell?.managedByBotId;
      // A linked environment's bot owns its thread here too, so no bot here adopts it.
      const unowned = owner === undefined && shell?.managedByLinkedBot === undefined;
      if (
        caller !== undefined &&
        caller.botId !== owner &&
        !(unowned && caller.botId === input.toBotId)
      ) {
        return yield* new OrchestratorMcpFailure({
          code: "capability_denied",
          message:
            "A bot's thread can only move threads its own bot manages, or adopt a thread no bot manages for itself.",
        });
      }
      return yield* moveThreadToBot({ ...input, commandId: yield* newCommandId() }).pipe(
        Effect.mapError((error) =>
          error._tag === "BotThreadMoveRefusedError" ? invalid(error.message) : unavailable(),
        ),
      );
    }),
  ),

  bot_memory_read: McpToolAccess.reads((input) =>
    Effect.gen(function* () {
      if (!botMemoryReadPath(input.relativePath)) {
        return yield* invalid(
          "Read IDENTITY.md, MEMORY.md, topics/<slug>.md, or playbooks/<slug>.md.",
        );
      }
      const bot = yield* requireBot(input.botId);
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

  bot_playbook_list: McpToolAccess.reads((input) =>
    Effect.gen(function* () {
      const bot = yield* requireBot(input.botId);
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
});
