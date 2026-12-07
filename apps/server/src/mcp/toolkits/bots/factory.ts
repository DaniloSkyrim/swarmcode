import {
  BotFactoryCreateInput,
  type BotFactoryRoutine,
  type BotFactoryUpdateInput,
  type BotId,
  type BotRecord,
  type ModelSelection,
  OrchestratorMcpFailure,
  type OrchestrationV2ThreadShell,
  type ProjectId,
  ScheduledTaskId,
} from "@t3tools/contracts";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Hash from "effect/Hash";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

import * as AgyBotThreadRegistry from "../../../agy/AgyBotThreadRegistry.ts";
import * as AgyDatabase from "../../../agy/AgyDatabase.ts";
import * as AgyBotProfileService from "../../../agy/bots/AgyBotProfileService.ts";
import { hatchRoutineId, hatchRoutines } from "../../../bots/BotHatch.ts";
import { type BotFactoryCaller, validateFactoryGrants } from "../../../bots/BotFactoryPolicy.ts";
import * as BotService from "../../../bots/BotService.ts";
import { resolveBotDefaultModelSelection } from "../../../bots/BotModelSelection.ts";
import * as BotStore from "../../../bots/BotStore.ts";
import * as ProjectionStore from "../../../orchestration-v2/ProjectionStore.ts";
import { makeBotThreadLauncher } from "../../../bots/BotThreadLauncher.ts";
import * as ManagedProjectFolders from "../../../project/ManagedProjectFolders.ts";
import * as ThreadLaunchService from "../../../orchestration-v2/ThreadLaunchService.ts";
import * as ThreadManagement from "../../../orchestration-v2/ThreadManagementService.ts";
import * as ProjectService from "../../../project/ProjectService.ts";
import * as ProviderRegistry from "../../../provider/ProviderRegistry.ts";
import * as ScheduledTasks from "../../../scheduledTasks/ScheduledTaskService.ts";
import * as ServerSettings from "../../../serverSettings.ts";
import { assertNotLinked, callerLinkOrigin } from "../../linkOrigin.ts";
import * as McpClientInput from "../../McpClientInput.ts";
import { loadCaller, newCommandId, unavailable } from "../../threadAccess.ts";

const BOT_CREATE_APPROVAL = "bot-create";
const hashJson = (value: unknown) => Hash.string(JSON.stringify(value));

const denied = (message: string) =>
  new OrchestratorMcpFailure({ code: "capability_denied", message });

const botForThread = Effect.fn("mcp.bots.factoryBotForThread")(function* (
  thread: Pick<OrchestrationV2ThreadShell, "id">,
) {
  const bot = yield* (yield* BotService.BotService)
    .threadOwner(thread.id)
    .pipe(Effect.mapError(unavailable));
  return { botId: bot?.id, bot };
});

/**
 * The bot a calling thread acts for: its main chat or a thread that chat delegated. Undefined
 * for a user's own thread or an outside client, which act for the user.
 */
export const callingBot = Effect.fn("mcp.bots.callingBot")(function* () {
  const { caller } = yield* loadCaller();
  if (caller === undefined) return undefined;
  const { botId, bot } = yield* botForThread(caller);
  return botId === undefined ? undefined : { botId, bot };
});

const isAllowedRegularThread = (thread: OrchestrationV2ThreadShell) =>
  thread.lineage?.relationshipToParent !== "subagent" &&
  thread.lineage?.workflowStep !== true &&
  thread.lineage?.swarmMember !== true &&
  thread.delegatedFrom == null &&
  thread.workflowRun == null;

const isAllowedCaller = (
  thread: OrchestrationV2ThreadShell,
  botId: BotId | undefined,
  bot: BotRecord | null,
) =>
  botId === undefined
    ? isAllowedRegularThread(thread)
    : bot !== null && bot.archivedAt === null && bot.canCreateBots === true;

const lookupSwarmBinding = Effect.fn("mcp.bots.factorySwarmBinding")(function* (
  thread: Pick<OrchestrationV2ThreadShell, "id">,
) {
  const registryOpt = yield* Effect.serviceOption(AgyBotThreadRegistry.AgyBotThreadRegistry);
  if (Option.isSome(registryOpt)) {
    return yield* registryOpt.value
      .getBinding(thread.id)
      .pipe(Effect.mapError(() => unavailable()));
  }
  const dbOpt = yield* Effect.serviceOption(AgyDatabase.AgyDatabase);
  if (Option.isNone(dbOpt)) return null;
  const rows = yield* dbOpt.value.sql<{
    readonly bot_id: string | null;
    readonly member_name: string;
    readonly read_only: number;
  }>`
    SELECT bot_id, member_name, read_only
    FROM agy_swarm_bot_threads
    WHERE thread_id = ${thread.id}
    LIMIT 1
  `.pipe(Effect.mapError(() => unavailable()));
  const row = rows[0];
  if (row === undefined) return null;
  return {
    botId: row.bot_id as BotId | null,
    memberName: row.member_name,
    readOnly: Number(row.read_only) !== 0,
  };
});

const resolveSwarmLineagePolicy = Effect.fn("mcp.bots.factorySwarmLineagePolicy")(function* (
  threads: Pick<ThreadManagement.ThreadManagementService["Service"], "getThreadShell">,
  thread: OrchestrationV2ThreadShell,
  resolvedBotId: BotId | undefined,
) {
  const chain = yield* AgyBotThreadRegistry.collectSubagentLineage(thread, (id) =>
    threads.getThreadShell(id).pipe(Effect.mapError(unavailable)),
  );
  let readOnly = false;
  let statelessSwarmWorker = false;
  for (const [depth, node] of chain.entries()) {
    const binding = yield* lookupSwarmBinding(node);
    if (binding?.readOnly === true) {
      readOnly = true;
    }
    if (
      (binding !== null && binding.botId === null && binding.memberName !== "coordinator") ||
      (depth > 0 &&
        node.lineage?.swarmMember === true &&
        (binding?.botId == null || resolvedBotId === undefined))
    ) {
      statelessSwarmWorker = true;
    }
  }
  return { readOnly, statelessSwarmWorker };
});

const factoryThread = Effect.fn("mcp.bots.factoryCaller")(function* (selfUpdateId?: BotId) {
  const context = yield* loadCaller();
  yield* assertNotLinked(context, "manage this environment's bots");
  const thread = context.caller;
  if (thread === undefined || thread.activeRunId === null) {
    return yield* denied("Bot factory tools need an active R3 thread run.");
  }
  const { botId, bot } = yield* botForThread(thread);
  const swarmPolicy = yield* resolveSwarmLineagePolicy(context.threads, thread, botId);
  if (swarmPolicy.readOnly) {
    return yield* denied("Read-only swarm workers cannot create or update bots.");
  }
  if (swarmPolicy.statelessSwarmWorker) {
    return yield* denied("Stateless swarm workers cannot create or update bots.");
  }
  const selfUpdate = selfUpdateId !== undefined && selfUpdateId === botId;
  if (selfUpdate && (bot?.archivedAt !== null || callerLinkOrigin(context) !== undefined)) {
    return yield* denied(
      "A bot can edit itself from its main chat or a thread that chat delegated.",
    );
  }
  if (!selfUpdate && !isAllowedCaller(thread, botId, bot)) {
    return yield* denied(
      botId === undefined
        ? "Use a regular thread or a bot with the Can create bots grant."
        : "This bot needs the Can create bots grant in the Bots UI.",
    );
  }
  const projections = yield* ProjectionStore.ProjectionStoreV2;
  const { runs } = yield* projections
    .getThreadRecords(thread.id, ["runs"], { runIds: [thread.activeRunId] })
    .pipe(Effect.mapError(unavailable));
  const run = runs[0];
  if (run === undefined) return yield* unavailable();
  const messages = yield* projections
    .getMessagesById(thread.id, [run.userMessageId])
    .pipe(Effect.mapError(unavailable));
  const trigger = messages.get(run.userMessageId);
  if (trigger === undefined) return yield* unavailable();
  // A schedule is never approval to change the fleet: changes come from an interactive turn.
  if (trigger.scheduledTaskId !== undefined) {
    return yield* denied(
      "This scheduled run can propose bot changes. Apply them from an interactive thread.",
    );
  }
  if (trigger.linkedSender !== undefined) {
    return yield* denied(
      selfUpdate
        ? "A bot cannot edit itself on behalf of a linked environment."
        : "Linked messages cannot use the bot factory.",
    );
  }
  const sentByThread = trigger.senderThreadId !== undefined && trigger.senderThreadId !== thread.id;
  if (sentByThread) {
    const sender = yield* context.threads
      .getThreadShell(trigger.senderThreadId)
      .pipe(Effect.mapError(unavailable));
    if (sender === null || sender.deletedAt !== null)
      return yield* denied("The sending thread is unavailable.");
    yield* assertNotLinked(
      { scope: context.scope, caller: sender },
      "manage this environment's bots",
    );
    const source = yield* botForThread(sender);
    const senderPolicy = yield* resolveSwarmLineagePolicy(context.threads, sender, source.botId);
    if (senderPolicy.readOnly) {
      return yield* denied("A read-only swarm worker cannot trigger the bot factory.");
    }
    if (senderPolicy.statelessSwarmWorker) {
      return yield* denied("A stateless swarm worker cannot trigger the bot factory.");
    }
    if (!isAllowedCaller(sender, source.botId, source.bot)) {
      return yield* denied("The sending thread cannot use the bot factory.");
    }
  }
  // Past the burst limit only the user, in their own thread or a factory bot's main thread,
  // can still approve a creation: not a thread the bot delegated and not a message from another thread.
  const mayPassBurst = !sentByThread && (botId === undefined || bot?.mainThreadId === thread.id);
  return { thread, botId, bot, mayPassBurst };
});

/**
 * Who asks for a factory change: a thread here, or the thread a linked environment calls for
 * (`T3-Sender-Thread`). That environment held its thread to the factory rule before it called
 * (`checkFactoryCallerHere`), since only it knows that thread and its bot.
 */
const factoryCaller = Effect.fn("mcp.bots.factoryCallerOrLink")(function* (selfUpdateId?: BotId) {
  const context = yield* loadCaller();
  const origin = callerLinkOrigin(context);
  if (
    context.caller !== undefined ||
    context.scope.client?.linked !== true ||
    origin === undefined
  ) {
    const { thread, botId, bot, mayPassBurst } = yield* factoryThread(selfUpdateId);
    return {
      caller: {
        threadId: thread.id,
        threadTitle: thread.title,
        botId,
        runtimeMode: thread.runtimeMode,
      },
      creator: bot,
      modelSelection: thread.modelSelection,
      mayPassBurst,
    };
  }
  const sender = context.scope.client.senderThread;
  if (sender === undefined) return yield* denied("Bot factory tools need an active R3 thread run.");
  return {
    caller: {
      threadId: sender.threadId,
      threadTitle: sender.title,
      linkOrigin: origin,
      // The link's access, narrowed to the calling thread's modes there.
      runtimeMode: context.limits.runtimeMode,
    },
    creator: null,
    modelSelection: undefined,
    mayPassBurst: false,
  };
});

/** Before a factory call goes to a linked environment: the rule a call here is held to. */
export const checkFactoryCallerHere = Effect.fn("mcp.bots.checkFactoryCallerHere")(function* () {
  yield* factoryThread();
});

const callerGrants = Effect.fn("mcp.bots.factoryGrants")(function* (
  requestedProjects: ReadonlyArray<ProjectId> | undefined,
  selfUpdateId?: BotId,
) {
  const { caller, creator, modelSelection, mayPassBurst } = yield* factoryCaller(selfUpdateId);
  const existingProjectIds = new Set<ProjectId>();
  if (requestedProjects?.length) {
    const projects = yield* ProjectService.ProjectService;
    for (const id of new Set(requestedProjects)) {
      const project = yield* projects.getById(id).pipe(Effect.mapError(unavailable));
      if (Option.isSome(project)) existingProjectIds.add(id);
    }
  }
  return {
    caller: { ...caller, existingProjectIds } satisfies BotFactoryCaller,
    creator,
    modelSelection,
    mayPassBurst,
  };
});

/**
 * The model a bot runs on, resolved like the Bots screen: the bot's own model, the default for
 * all bots, then the project, workspace and first ready provider defaults. `fallback` is used
 * only when none of those resolve.
 */
export const botModel = Effect.fn("mcp.bots.botModel")(function* (
  bot: BotRecord,
  projectId: ProjectId | null,
  fallback?: ModelSelection,
) {
  if (bot.preferredModelSelection !== null) return bot.preferredModelSelection;
  const bots = yield* BotService.BotService;
  const [botSettings, settings, providers, project] = yield* Effect.all([
    bots.getSettings,
    Effect.flatMap(ServerSettings.ServerSettingsService, (service) => service.getSettings),
    Effect.flatMap(ProviderRegistry.ProviderRegistry, (registry) => registry.getProviders),
    projectId === null
      ? Effect.succeed(null)
      : Effect.flatMap(ProjectService.ProjectService, (service) =>
          service.getById(projectId).pipe(Effect.map(Option.getOrNull)),
        ),
  ]).pipe(Effect.mapError(unavailable));
  return (
    resolveBotDefaultModelSelection({ bot, botSettings, project, settings, providers }) ??
    fallback ??
    null
  );
});

const result = (bot: BotRecord) => ({
  id: bot.id,
  handle: bot.handle,
  link: `/bots/${encodeURIComponent(bot.id)}`,
});

const factoryFailure = (error: { readonly _tag: string; readonly message: string }) =>
  error._tag === "BotServiceError"
    ? unavailable()
    : new OrchestratorMcpFailure({ code: "invalid_request", message: error.message });

const WEEKDAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

const describeSchedule = (schedule: BotFactoryRoutine["schedule"]) => {
  if (schedule.type === "interval") {
    const hours = schedule.everyMs / 3_600_000;
    return `every ${Number.isInteger(hours) ? hours : hours.toFixed(1)} h`;
  }
  const days =
    schedule.weekdays === undefined || schedule.weekdays.length === 0
      ? "daily"
      : [...new Set(schedule.weekdays)]
          .toSorted()
          .map((day) => WEEKDAYS[day])
          .join(", ");
  return `${days} at ${schedule.timeOfDay}`;
};

const excerpt = (text: string, limit: number) => {
  const flat = text.replace(/\s+/g, " ").trim();
  return flat.length <= limit ? flat : `${flat.slice(0, limit - 1).trimEnd()}…`;
};

const formatModelSelection = (selection: ModelSelection) => {
  const options = selection.options?.length
    ? ` (${selection.options.map((option) => `${option.id}=${option.value}`).join(", ")})`
    : "";
  return `${selection.instanceId}/${selection.model}${options}`;
};

const optionsKey = (selection: ModelSelection) =>
  JSON.stringify(
    [...(selection.options ?? [])]
      .map((option) => [option.id, option.value] as const)
      .toSorted(([left], [right]) => left.localeCompare(right)),
  );

const sameModelSelection = (left: ModelSelection, right: ModelSelection) =>
  left.instanceId === right.instanceId &&
  left.model === right.model &&
  optionsKey(left) === optionsKey(right);

/** The question a person answers before a thread or bot creates a bot. */
const createApprovalMessage = (
  input: Omit<BotFactoryCreateInput, "playbooks">,
  playbooks: ReadonlyArray<{ readonly slug: string }>,
  defaultModelSelection: ModelSelection | null,
  recentCreations: number | undefined,
) => {
  const handle = input.handle ?? input.name;
  const modelLine =
    input.preferredModelSelection != null
      ? `Model: ${formatModelSelection(input.preferredModelSelection)} (override)`
      : defaultModelSelection !== null
        ? `Model: ${formatModelSelection(defaultModelSelection)} (bots default)`
        : "Model: bots default";
  const lines = [
    ...(recentCreations === undefined
      ? []
      : [
          `Over limit: this thread already created ${recentCreations} bots in the last hour (limit ${BotStore.FACTORY_BURST_LIMIT}). Approving creates this one bot anyway.`,
        ]),
    `Create the bot "${input.name}" (@${handle})?`,
    `Job: ${excerpt(input.rolePrompt, 280)}`,
    modelLine,
    `Projects: ${input.assignedProjectIds?.length ?? 0} · Apps: ${
      input.connectedAppIds?.length ? input.connectedAppIds.join(", ") : "none"
    } · Runs in: ${input.defaultRuntimeMode ?? "the environment default"}`,
  ];
  if (playbooks.length > 0)
    lines.push(`Playbooks: ${playbooks.map(({ slug }) => slug).join(", ")}`);
  const mode = input.defaultRuntimeMode ?? "the environment default";
  lines.push(
    input.routines?.length
      ? `Schedule: ${input.routines
          .map((routine) => `${routine.playbook} ${describeSchedule(routine.schedule)}`)
          .join("; ")}, in its main chat, in ${mode} mode`
      : "Schedule: none",
  );
  if (input.firstTask !== undefined) {
    lines.push(`First task, sent to its main chat in ${mode} mode:`, input.firstTask.message);
  }
  return lines.join("\n");
};

const approvalDenied = (answer: McpClientInput.Approval) =>
  denied(
    answer === "unavailable"
      ? "Creating a bot needs the user's approval, and this client cannot ask for it. Share the design so the user can create the bot from the Bots screen."
      : answer === "declined"
        ? "The user declined creating this bot. Ask what to change."
        : answer === "unconfirmed"
          ? "The user's approval could not be confirmed. Ask again before creating the bot."
          : "Waiting for the user's approval.",
  );

const encodeCreateInput = Schema.encodeEffect(Schema.fromJsonString(BotFactoryCreateInput));

const factoryRoutineId = (botId: BotId, slug: string) =>
  ScheduledTaskId.make(`bot:${botId}:${slug}`);

export const create = Effect.fn("mcp.bots.create")(function* ({
  playbooks = [],
  routines = [],
  firstTask,
  ...input
}: BotFactoryCreateInput) {
  const {
    caller,
    creator,
    modelSelection: callerModel,
    mayPassBurst,
  } = yield* callerGrants(input.assignedProjectIds);
  // Check what the server would refuse before asking the user to approve it.
  yield* validateFactoryGrants(caller, creator, input).pipe(Effect.mapError(factoryFailure));
  const store = yield* BotStore.BotStore;
  const counts = yield* store
    .countFactoryCreations(caller.threadId, DateTime.formatIso(yield* DateTime.now))
    .pipe(Effect.mapError(unavailable));
  const pastBurst = counts.burst >= BotStore.FACTORY_BURST_LIMIT;
  const limit =
    counts.fleet >= BotStore.BOT_FLEET_LIMIT
      ? "fleet"
      : counts.daily >= BotStore.FACTORY_DAILY_LIMIT
        ? "daily"
        : pastBurst && !mayPassBurst
          ? "burst"
          : undefined;
  if (limit !== undefined) {
    return yield* factoryFailure(new BotStore.BotCreationLimitError({ limit }));
  }
  const slugs = new Set(playbooks.map(({ slug }) => slug));
  const missing = routines.find((routine) => !slugs.has(routine.playbook));
  if (missing !== undefined) {
    return yield* new OrchestratorMcpFailure({
      code: "invalid_request",
      message: `Routine playbook "${missing.playbook}" is not in playbooks.`,
    });
  }
  if (new Set(routines.map((routine) => routine.playbook)).size !== routines.length) {
    return yield* new OrchestratorMcpFailure({
      code: "invalid_request",
      message: "Give each playbook at most one routine.",
    });
  }
  // Creating a bot is the user's decision whatever the thread's runtime mode.
  // The answer covers this exact design: a changed design is asked about again.
  // An approval given under the limit does not cover a creation past it.
  const state = yield* encodeCreateInput({ ...input, playbooks, routines, firstTask }).pipe(
    Effect.map((json) => `${json.length}:${Hash.string(json)}${pastBurst ? ":past-burst" : ""}`),
    Effect.mapError(unavailable),
  );
  const bots = yield* BotService.BotService;
  const defaultModelSelection =
    input.preferredModelSelection != null
      ? null
      : yield* bots.getSettings.pipe(
          Effect.map((settings) => settings.defaultModelSelection),
          Effect.orElseSucceed(() => null),
        );
  const reply = yield* McpClientInput.answered(BOT_CREATE_APPROVAL);
  const answer =
    reply !== undefined && reply.state === state
      ? reply.answer
      : yield* McpClientInput.askApproval({
          key: BOT_CREATE_APPROVAL,
          state,
          message: createApprovalMessage(
            { ...input, routines, firstTask },
            playbooks,
            defaultModelSelection,
            pastBurst ? counts.burst : undefined,
          ),
        });
  if (answer !== "accepted") return yield* approvalDenied(answer);

  const bot = yield* bots
    .create(input, { caller, playbooks, pastBurst })
    .pipe(Effect.mapError(factoryFailure));
  const launcher = makeBotThreadLauncher({
    bots,
    managedFolders: yield* ManagedProjectFolders.ManagedProjectFolders,
    projectService: yield* ProjectService.ProjectService,
    providerRegistry: yield* ProviderRegistry.ProviderRegistry,
    serverSettings: yield* ServerSettings.ServerSettingsService,
    threadLaunch: yield* ThreadLaunchService.ThreadLaunchService,
    newCommandId: newCommandId().pipe(
      Effect.provideService(SecureRandom.SecureRandom, yield* SecureRandom.SecureRandom),
    ),
  });
  const createdBotFailure = (operation: string) => (error: { readonly message: string }) =>
    new OrchestratorMcpFailure({
      code: "orchestration_error",
      message: `Created @${bot.handle} (${result(bot).link}), but could not ${operation}: ${error.message}`,
    });
  const main = yield* launcher
    .createMainThread(
      bot,
      callerModel,
      firstTask === undefined
        ? undefined
        : {
            text: firstTask.message,
            // A linked caller's thread is not one here, so its message names no sender.
            ...(caller.linkOrigin === undefined ? { senderThreadId: caller.threadId } : {}),
          },
    )
    .pipe(Effect.mapError(createdBotFailure("create its main thread")));
  const created = { ...result(bot), mainThreadId: main.threadId };
  if (routines.length === 0) return created;

  const scheduler = yield* ScheduledTasks.ScheduledTaskService;
  // Only a linked caller brings no thread model here to fall back on.
  const modelSelection = yield* botModel(bot, main.projectId, callerModel);
  if (modelSelection === null) {
    return yield* new OrchestratorMcpFailure({
      code: "orchestration_error",
      message: `Created @${bot.handle}, but no model is ready here to run its routines. Choose its model on the Bots screen.`,
    });
  }
  yield* Effect.forEach(
    routines,
    (routine) => {
      const playbook = playbooks.find(({ slug }) => slug === routine.playbook)!;
      return scheduler
        .upsert({
          id: factoryRoutineId(bot.id, playbook.slug),
          title: playbook.title,
          prompt: playbook.content,
          schedule: routine.schedule,
          enabled: true,
          projectId: main.projectId,
          threadId: main.threadId,
          threadMode: "fresh_session",
          workspaceStrategy: { type: "root" },
          modelSelection,
          runtimeMode: bot.defaultRuntimeMode ?? main.runtimeMode,
          interactionMode: "default",
          createdBy: "agent",
          creationSource: "mcp",
        })
        .pipe(
          Effect.mapError(
            (error) =>
              new OrchestratorMcpFailure({
                code: "orchestration_error",
                message: `Created @${bot.handle}, but could not schedule ${playbook.title}: ${error.message}`,
              }),
          ),
        );
    },
    { discard: true },
  );
  return created;
});

export const update = Effect.fn("mcp.bots.update")(function* (input: BotFactoryUpdateInput) {
  const { caller } = yield* callerGrants(input.assignedProjectIds, input.id);
  if (caller.botId !== undefined) {
    const profileService = Option.getOrUndefined(
      yield* Effect.serviceOption(AgyBotProfileService.AgyBotProfileService),
    );
    if (profileService !== undefined) {
      const gates = yield* profileService
        .getRequireApprovalFor(caller.botId)
        .pipe(Effect.mapError(unavailable));
      if (gates.includes("bot_factory")) {
        const state = `${caller.botId}:${input.id}:${hashJson(input)}`;
        const reply = yield* McpClientInput.answered("bot-factory-update");
        const answer =
          reply !== undefined && reply.state === state
            ? reply.answer
            : yield* McpClientInput.askApproval({
                key: "bot-factory-update",
                state,
                message: `Approve bot factory update to bot "${input.id}"?`,
              });
        if (answer !== "accepted") {
          return yield* denied(
            answer === "declined"
              ? "The user declined updating this bot."
              : `Updating this bot requires user approval (${answer}).`,
          );
        }
      }
    }
  }
  const bots = yield* BotService.BotService;
  const updated = yield* bots.update(input, caller).pipe(Effect.mapError(factoryFailure));
  if (
    input.preferredModelSelection !== undefined &&
    updated.archivedAt === null &&
    updated.mainThreadId !== null
  ) {
    yield* Effect.gen(function* () {
      const threads = yield* ThreadManagement.ThreadManagementService;
      const shell = yield* threads.getThreadShell(updated.mainThreadId!);
      if (
        shell === null ||
        shell.deletedAt !== null ||
        shell.archivedAt !== null ||
        shell.activeRunId !== null
      ) {
        return;
      }
      const nextModel = yield* botModel(updated, shell.projectId);
      if (nextModel === null || sameModelSelection(shell.modelSelection, nextModel)) return;
      yield* threads.dispatch({
        type: "thread.model-selection.set",
        commandId: yield* newCommandId(),
        threadId: shell.id,
        modelSelection: nextModel,
      });
    }).pipe(
      Effect.catchCause((cause) =>
        Effect.logWarning("Could not apply the updated bot model to its main thread", {
          botId: updated.id,
          cause,
        }),
      ),
    );
  }
  return result(updated);
});

export const setupHatch = Effect.fn("mcp.bots.setupHatch")(function* (input: {
  readonly botId?: BotId | undefined;
}) {
  const { thread, bot } = yield* factoryThread();
  if (bot?.template !== "hatch")
    return yield* denied("Install and open the Hatch template to set up its healthchecks.");
  if (input.botId !== undefined && input.botId !== bot.id) {
    return yield* denied("Hatch can only set up its own healthchecks.");
  }
  if (bot.mainThreadId === null)
    return yield* denied("Open Hatch's main chat to set up its healthchecks.");
  const main = yield* (yield* ThreadManagement.ThreadManagementService)
    .getThreadShell(bot.mainThreadId)
    .pipe(Effect.mapError(unavailable));
  if (main === null || main.deletedAt !== null) {
    return yield* denied("Open Hatch's main chat to set up its healthchecks.");
  }
  const scheduler = yield* ScheduledTasks.ScheduledTaskService;
  const store = yield* BotStore.BotStore;
  const { tasks } = yield* scheduler.list().pipe(Effect.mapError(unavailable));
  const modelSelection = (yield* botModel(bot, main.projectId, thread.modelSelection))!;
  const routines = yield* Effect.forEach(
    hatchRoutines,
    Effect.fnUntraced(function* ({ playbook, schedule }) {
      const id = hatchRoutineId(bot.id, playbook.slug);
      // The ID is Hatch's own, so a task with it is a healthcheck installed before.
      if (tasks.some((task) => task.id === id)) return { id, created: false };
      yield* scheduler
        .upsert({
          id,
          title: playbook.title,
          prompt: playbook.content,
          schedule,
          enabled: true,
          projectId: main.projectId,
          threadId: main.id,
          threadMode: "fresh_session",
          workspaceStrategy: { type: "root" },
          modelSelection,
          runtimeMode: bot.defaultRuntimeMode ?? main.runtimeMode,
          interactionMode: "default",
          createdBy: "agent",
          creationSource: "mcp",
        })
        .pipe(
          Effect.mapError(
            (error) =>
              new OrchestratorMcpFailure({
                code: "orchestration_error",
                message: `Could not install Hatch's ${playbook.title}: ${error.message}`,
              }),
          ),
        );
      return { id, created: true };
    }),
  );
  const offerCheckup = yield* store
    .claimHatchCheckupOffer(bot.id)
    .pipe(Effect.mapError(unavailable));
  return { routines, offerCheckup };
});
