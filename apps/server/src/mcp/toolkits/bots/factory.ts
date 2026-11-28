import {
  type BotFactoryCreateInput,
  type BotFactoryUpdateInput,
  type BotId,
  type BotRecord,
  OrchestratorMcpFailure,
  type OrchestrationV2ThreadShell,
  type ProjectId,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";

import { hatchRoutineId, hatchRoutines } from "../../../bots/BotHatch.ts";
import * as BotService from "../../../bots/BotService.ts";
import * as BotStore from "../../../bots/BotStore.ts";
import * as ProjectionStore from "../../../orchestration-v2/ProjectionStore.ts";
import * as ProjectService from "../../../project/ProjectService.ts";
import * as ScheduledTasks from "../../../scheduledTasks/ScheduledTaskService.ts";
import { assertNotLinked } from "../../linkOrigin.ts";
import { loadCaller, unavailable } from "../../threadAccess.ts";

const denied = (message: string) =>
  new OrchestratorMcpFailure({ code: "capability_denied", message });

const botForThread = Effect.fn("mcp.bots.factoryBotForThread")(function* (
  thread: OrchestrationV2ThreadShell,
) {
  const bots = yield* BotService.BotService;
  if (thread.managedByBotId !== undefined) {
    return {
      botId: thread.managedByBotId,
      bot: yield* bots.get({ id: thread.managedByBotId }).pipe(Effect.mapError(unavailable)),
    };
  }
  const records = yield* bots.list({ includeArchived: true }).pipe(Effect.mapError(unavailable));
  const bot =
    records.find(
      (candidate) => candidate.mainThreadId === thread.id && candidate.archivedAt === null,
    ) ??
    records.find((candidate) => candidate.mainThreadId === thread.id) ??
    null;
  return { botId: bot?.id, bot };
});

const isAllowedCaller = (
  thread: OrchestrationV2ThreadShell,
  botId: BotId | undefined,
  bot: BotRecord | null,
) =>
  botId === undefined
    ? thread.createdBy === "user"
    : bot !== null && bot.archivedAt === null && bot.canCreateBots === true;

const factoryThread = Effect.fn("mcp.bots.factoryCaller")(function* () {
  const context = yield* loadCaller();
  yield* assertNotLinked(context, "manage this environment's bots");
  const thread = context.caller;
  if (thread === undefined || thread.activeRunId === null) {
    return yield* denied("Bot factory tools need an active R3 thread run.");
  }
  const { botId, bot } = yield* botForThread(thread);
  if (!isAllowedCaller(thread, botId, bot)) {
    return yield* denied(
      botId === undefined
        ? "Use a user-created thread or a bot with the Can create bots grant."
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
  if (trigger.scheduledTaskId !== undefined && (bot?.template === "hatch" || botId === undefined)) {
    return yield* denied(
      "This scheduled run can propose bot changes. Apply them from an interactive thread.",
    );
  }
  if (trigger.senderThreadId !== undefined && trigger.senderThreadId !== thread.id) {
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
    if (!isAllowedCaller(sender, source.botId, source.bot)) {
      return yield* denied("The sending thread cannot use the bot factory.");
    }
  }
  return { thread, botId, bot };
});

const callerGrants = Effect.fn("mcp.bots.factoryGrants")(function* (
  requestedProjects: ReadonlyArray<ProjectId> | undefined,
) {
  const { thread, botId } = yield* factoryThread();
  const existingProjectIds = new Set<ProjectId>();
  if (requestedProjects?.length) {
    const projects = yield* ProjectService.ProjectService;
    for (const id of new Set(requestedProjects)) {
      const project = yield* projects.getById(id).pipe(Effect.mapError(unavailable));
      if (Option.isSome(project)) existingProjectIds.add(id);
    }
  }
  return {
    threadId: thread.id,
    threadTitle: thread.title,
    botId,
    runtimeMode: thread.runtimeMode,
    existingProjectIds,
  };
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

export const create = Effect.fn("mcp.bots.create")(function* ({
  playbooks,
  ...input
}: BotFactoryCreateInput) {
  const caller = yield* callerGrants(input.assignedProjectIds);
  const bots = yield* BotService.BotService;
  return yield* bots
    .create(input, { caller, playbooks })
    .pipe(Effect.map(result), Effect.mapError(factoryFailure));
});

export const update = Effect.fn("mcp.bots.update")(function* (input: BotFactoryUpdateInput) {
  const caller = yield* callerGrants(input.assignedProjectIds);
  const bots = yield* BotService.BotService;
  return yield* bots
    .update(input, caller)
    .pipe(Effect.map(result), Effect.mapError(factoryFailure));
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
  const scheduler = yield* ScheduledTasks.ScheduledTaskService;
  const store = yield* BotStore.BotStore;
  const { tasks } = yield* scheduler.list().pipe(Effect.mapError(unavailable));
  const routines = yield* Effect.forEach(
    hatchRoutines,
    Effect.fnUntraced(function* ({ playbook, schedule }) {
      const id = hatchRoutineId(bot.id, playbook.slug);
      const existing = tasks.find((task) => task.id === id);
      if (existing?.managedByBotId === bot.id) return { id, created: false };
      if (existing !== undefined)
        return yield* denied("A scheduled task conflicts with a Hatch healthcheck ID.");
      yield* scheduler
        .upsert({
          id,
          title: `Hatch · ${playbook.title}`,
          prompt: playbook.content,
          schedule,
          enabled: true,
          managedByBotId: bot.id,
          projectId: thread.projectId,
          threadMode: "new_thread",
          workspaceStrategy: { type: "root" },
          modelSelection: thread.modelSelection,
          runtimeMode: "approval-required",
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
