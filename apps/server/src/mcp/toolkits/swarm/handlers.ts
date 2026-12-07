import {
  AGY_SWARM_LAND_STRATEGIES,
  AGY_SWARM_STRATEGY_MODES,
  AGY_SWARM_TASK_NODE_STATUSES,
  type AgyBudgetExceedAction,
  type AgyFallbackModelEntry,
  type AgyOperationalBudget,
  type AgySwarmDagMutation,
  type AgySwarmDagNodeInput,
  type AgySwarmLandStrategy,
  type AgySwarmMemberName,
  type AgySwarmStrategyMode,
  type AgySwarmTaskNodeStatus,
  BotId,
  type ModelSelection,
  OrchestratorMcpFailure,
  ProviderInstanceId,
  type ThreadId,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";

import * as AgyBotThreadRegistry from "../../../agy/AgyBotThreadRegistry.ts";
import * as AgyDatabase from "../../../agy/AgyDatabase.ts";
import * as AgySwarm from "../../../agy/swarm/AgySwarm.ts";
import * as AgySwarmUnificationService from "../../../agy/swarm/swarmUnification.ts";
import { createdOverLink } from "../../../bots/BotLinkAccess.ts";
import * as BotService from "../../../bots/BotService.ts";
import { assertNotLinked, assertSameLink, fencingLinkOrigin } from "../../linkOrigin.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";
import * as McpToolAccess from "../../McpToolAccess.ts";
import { loadCaller, unavailable } from "../../threadAccess.ts";
import { SwarmToolkit } from "./tools.ts";

const invalid = (message: string) =>
  new OrchestratorMcpFailure({ code: "invalid_request", message });

const denied = (message: string) =>
  new OrchestratorMcpFailure({ code: "capability_denied", message });

const required = <A>(value: A | undefined, name: string) =>
  value === undefined
    ? Effect.fail(invalid(`This action needs \`${name}\`.`))
    : Effect.succeed(value);

const asLandStrategy = (value: string | undefined): AgySwarmLandStrategy | undefined =>
  value !== undefined && (AGY_SWARM_LAND_STRATEGIES as ReadonlyArray<string>).includes(value)
    ? (value as AgySwarmLandStrategy)
    : undefined;

const asSwarmStrategy = (value: string | undefined): AgySwarmStrategyMode | undefined =>
  value !== undefined && (AGY_SWARM_STRATEGY_MODES as ReadonlyArray<string>).includes(value)
    ? (value as AgySwarmStrategyMode)
    : undefined;

const asTaskNodeStatus = (value: string | undefined): AgySwarmTaskNodeStatus | undefined =>
  value !== undefined && (AGY_SWARM_TASK_NODE_STATUSES as ReadonlyArray<string>).includes(value)
    ? (value as AgySwarmTaskNodeStatus)
    : undefined;

const asBudgetExceedAction = (value: string | undefined): AgyBudgetExceedAction =>
  value === "warn" || value === "stop" || value === "pause_and_ask" ? value : "pause_and_ask";

interface FlatBudgetSpec {
  readonly maxTokensPerRun?: number | undefined;
  readonly maxTurnsPerRun?: number | undefined;
  readonly maxDurationSec?: number | undefined;
  readonly maxDailyTokens?: number | undefined;
  readonly maxDailySpendUsd?: number | undefined;
  readonly warningThresholdPct?: number | undefined;
  readonly onExceed?: string | undefined;
}

function toOperationalBudget(spec: FlatBudgetSpec | undefined): AgyOperationalBudget | undefined {
  if (spec === undefined) return undefined;
  const intOrNull = (n: number | undefined) =>
    n === undefined ? null : Math.max(1, Math.round(n));
  return {
    maxTokensPerRun: intOrNull(spec.maxTokensPerRun),
    maxTurnsPerRun: intOrNull(spec.maxTurnsPerRun),
    maxDurationSec: intOrNull(spec.maxDurationSec),
    maxDailyTokens: intOrNull(spec.maxDailyTokens),
    maxDailySpendUsd: spec.maxDailySpendUsd ?? null,
    warningThresholdPct: Math.min(99, Math.max(50, Math.round(spec.warningThresholdPct ?? 80))),
    onExceed: asBudgetExceedAction(spec.onExceed),
  };
}

function parseFallbackModelSpec(raw: string): AgyFallbackModelEntry | null {
  const trimmed = raw.trim();
  if (trimmed.length === 0) return null;
  const slash = trimmed.indexOf("/");
  const instanceRaw = slash > 0 ? trimmed.slice(0, slash) : "antigravity";
  const model = slash > 0 ? trimmed.slice(slash + 1).trim() : trimmed;
  if (model.length === 0) return null;
  const selection: ModelSelection = {
    instanceId: ProviderInstanceId.make(instanceRaw),
    model,
  };
  return {
    selection,
    triggerOn: ["usage_limit", "rate_limit", "transient_error"],
  };
}

function toFallbackEntries(
  specs: ReadonlyArray<string> | undefined,
): ReadonlyArray<AgyFallbackModelEntry> | undefined {
  if (specs === undefined) return undefined;
  const parsed = specs
    .map(parseFallbackModelSpec)
    .filter((entry): entry is AgyFallbackModelEntry => entry !== null);
  return parsed.length > 0 ? parsed : undefined;
}

function toDagNodeInput(raw: {
  readonly id: string;
  readonly title: string;
  readonly description?: string | undefined;
  readonly status?: string | undefined;
  readonly owner?: string | undefined;
  readonly botId?: string | undefined;
  readonly dependsOn?: ReadonlyArray<string> | undefined;
  readonly owns?: ReadonlyArray<string> | undefined;
  readonly deliverable?: string | undefined;
  readonly blockedReason?: string | undefined;
  readonly verificationEvidence?: string | undefined;
  readonly stage?: string | undefined;
}): AgySwarmDagNodeInput {
  const status = asTaskNodeStatus(raw.status);
  return {
    id: raw.id,
    title: raw.title,
    ...(raw.description === undefined ? {} : { description: raw.description }),
    ...(status === undefined ? {} : { status }),
    ...(raw.owner === undefined ? {} : { owner: raw.owner as AgySwarmMemberName }),
    ...(raw.botId === undefined ? {} : { botId: BotId.make(raw.botId) }),
    ...(raw.dependsOn === undefined ? {} : { dependsOn: [...raw.dependsOn] }),
    ...(raw.owns === undefined ? {} : { owns: [...raw.owns] }),
    ...(raw.deliverable === undefined ? {} : { deliverable: raw.deliverable }),
    ...(raw.blockedReason === undefined ? {} : { blockedReason: raw.blockedReason }),
    ...(raw.verificationEvidence === undefined
      ? {}
      : { verificationEvidence: raw.verificationEvidence }),
    ...(raw.stage === undefined ? {} : { stage: raw.stage }),
  };
}

/** The calling thread and the swarm service, with swarm refusals as invalid requests. */
const asCaller = Effect.fn("SwarmHandlers.asCaller")(function* <A, R = never>(
  use: (
    swarm: AgySwarm.AgySwarmShape,
    threadId: ThreadId,
  ) => Effect.Effect<A, AgySwarm.AgySwarmError | OrchestratorMcpFailure, R>,
) {
  const scope = yield* McpInvocationContext.McpInvocationContext;
  const thread = yield* McpInvocationContext.requireThreadScope(scope, "The swarm");
  const swarm = yield* AgySwarm.AgySwarm;
  return yield* use(swarm, thread.thread.threadId).pipe(
    Effect.mapError((error) => (error._tag === "AgySwarmError" ? invalid(error.message) : error)),
  );
});

const lookupSwarmBindingForThread = Effect.fn("SwarmHandlers.lookupSwarmBindingForThread")(
  function* (threadId: ThreadId) {
    const registryOpt = yield* Effect.serviceOption(AgyBotThreadRegistry.AgyBotThreadRegistry);
    if (Option.isSome(registryOpt)) {
      return yield* registryOpt.value
        .getBinding(threadId)
        .pipe(Effect.mapError(() => unavailable()));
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
      botId: row.bot_id === null ? null : BotId.make(row.bot_id),
      swarmId: row.swarm_id,
      memberName: row.member_name,
      readOnly: Number(row.read_only) !== 0,
      createdAt: row.created_at,
    } satisfies AgyBotThreadRegistry.AgyBotThreadBinding;
  },
);

const assertWritableSwarmCaller = Effect.fn("SwarmHandlers.assertWritableSwarmCaller")(function* (
  swarm: AgySwarm.AgySwarmShape,
  threadId: ThreadId,
) {
  const info = yield* Effect.suspend(() =>
    swarm.memberForThread === undefined ? Effect.succeed(null) : swarm.memberForThread(threadId),
  ).pipe(Effect.catchDefect(() => Effect.succeed(null)));
  if (info?.readOnly === true) {
    return yield* denied("Read-only swarm worker cannot execute mutating t3_swarm actions.");
  }
  const context = yield* loadCaller();
  const chain =
    context.caller !== undefined
      ? yield* AgyBotThreadRegistry.collectSubagentLineage(context.caller, (id) =>
          context.threads.getThreadShell(id).pipe(Effect.mapError(() => unavailable())),
        )
      : [{ id: threadId, lineage: undefined }];
  for (const node of chain) {
    const binding = yield* lookupSwarmBindingForThread(node.id);
    if (binding?.readOnly === true) {
      return yield* denied("Read-only swarm worker cannot execute mutating t3_swarm actions.");
    }
  }
});

export const layer = McpToolAccess.toLayer(SwarmToolkit, {
  t3_swarm: McpToolAccess.actsAsCaller(
    (input) =>
      asCaller((swarm, threadId) =>
        Effect.gen(function* () {
          const isReadOnlyAction =
            input.action === "status" ||
            input.action === "models" ||
            (input.action === "channel" && input.op === "list") ||
            (input.action === "consolidate" && (input.op === "preview" || input.op === "diff"));
          if (!isReadOnlyAction) {
            yield* assertWritableSwarmCaller(swarm, threadId);
          }

          switch (input.action) {
            case "status":
              return { result: yield* swarm.status(threadId) };
            case "models":
              return { result: yield* swarm.models(threadId, { all: input.all }) };
            case "add": {
              const planTasks =
                input.planTasks === undefined
                  ? undefined
                  : Object.fromEntries(
                      input.planTasks.map((entry) => [entry.worker, entry.summary]),
                    );
              const swarmStrategy = asSwarmStrategy(input.strategy);
              if (input.strategy !== undefined && swarmStrategy === undefined) {
                return yield* invalid(
                  `Invalid swarm strategy "${input.strategy}". Expected one of: ${AGY_SWARM_STRATEGY_MODES.join(", ")}.`,
                );
              }
              const meta = {
                title: input.title,
                kind: input.kind,
                goal: input.goal,
                planTasks,
                threads: input.threads,
                mode: input.mode,
                integrityMode: input.integrityMode,
                projectDir: input.projectDir,
                artifacts: input.artifacts,
                milestones: input.milestones,
                rounds: input.rounds,
                finalAudit: input.finalAudit,
                strategy: swarmStrategy,
                wakePolicy: input.wakePolicy,
                batchWakeTimeoutSec: input.batchWakeTimeoutSec,
              };
              if (input.workers !== undefined) {
                if (
                  input.name !== undefined ||
                  input.brief !== undefined ||
                  input.n !== undefined ||
                  input.workerTasks !== undefined ||
                  input.model !== undefined ||
                  input.reasoningEffort !== undefined ||
                  input.fork !== undefined ||
                  input.workspace !== undefined ||
                  input.channels !== undefined ||
                  input.owns !== undefined ||
                  input.readOnly !== undefined ||
                  input.manager !== undefined ||
                  input.botId !== undefined ||
                  input.fallbackModels !== undefined ||
                  input.budget !== undefined ||
                  input.taskNodeIds !== undefined
                ) {
                  return yield* invalid(
                    "Pass either `workers` (with each worker's own options inside `workers[]`) or top-level single/numbered add fields, not both.",
                  );
                }
                return {
                  result: yield* swarm.add(threadId, {
                    workers: input.workers.map((w) => ({
                      name: w.name,
                      brief: w.brief,
                      model: w.model,
                      reasoningEffort: w.reasoningEffort,
                      workspace: w.workspace,
                      channels: w.channels,
                      fork: w.fork,
                      owns: w.owns,
                      readOnly: w.readOnly,
                      manager: w.manager,
                      botId: w.botId === undefined ? undefined : BotId.make(w.botId),
                      fallbackModels: toFallbackEntries(w.fallbackModels),
                      budget: toOperationalBudget(w.budget),
                      taskNodeIds: w.taskNodeIds,
                    })),
                    ...meta,
                  }),
                };
              }
              const tasks = input.workerTasks;
              return {
                result: yield* swarm.add(threadId, {
                  name: yield* required(input.name, "name"),
                  brief: yield* required(input.brief, "brief"),
                  model: input.model,
                  reasoningEffort: input.reasoningEffort,
                  n: input.n ?? tasks?.length,
                  tasks,
                  fork: input.fork,
                  workspace: input.workspace,
                  channels: input.channels,
                  owns: input.owns,
                  readOnly: input.readOnly,
                  manager: input.manager,
                  botId: input.botId === undefined ? undefined : BotId.make(input.botId),
                  fallbackModels: toFallbackEntries(input.fallbackModels),
                  budget: toOperationalBudget(input.budget),
                  taskNodeIds: input.taskNodeIds,
                  ...meta,
                }),
              };
            }
            case "kill": {
              const targets =
                input.names !== undefined && input.names.length > 0
                  ? input.name !== undefined
                    ? [input.name, ...input.names]
                    : input.names
                  : yield* required(input.name, "name");
              return {
                result: yield* swarm.kill(threadId, targets, {
                  force: input.force,
                }),
              };
            }
            case "land": {
              const landStrategy = asLandStrategy(input.strategy);
              if (input.strategy !== undefined && landStrategy === undefined) {
                return yield* invalid(
                  `Invalid land strategy "${input.strategy}". Expected merge, squash, or cherry-pick.`,
                );
              }
              return {
                result: yield* swarm.land(threadId, {
                  name: yield* required(input.name, "name"),
                  strategy: landStrategy,
                  killAfter: input.killAfter,
                }),
              };
            }
            case "model":
              return {
                result: yield* swarm.setModel(threadId, {
                  name: input.name,
                  model: yield* required(input.model, "model"),
                  reasoningEffort: input.reasoningEffort,
                  resume: input.resume,
                  stopIfWorking: input.stopIfWorking,
                }),
              };
            case "title":
              return {
                result: yield* swarm.setTitle(
                  threadId,
                  yield* required(input.title, "title"),
                  input.kind,
                ),
              };
            case "plan": {
              const tasks =
                input.planTasks === undefined
                  ? undefined
                  : Object.fromEntries(
                      input.planTasks.map((entry) => [entry.worker, entry.summary]),
                    );
              const swarmStrategy = asSwarmStrategy(input.strategy);
              return {
                result: yield* swarm.setPlan(threadId, {
                  goal: input.goal,
                  tasks,
                  threads: input.threads,
                  mode: input.mode,
                  integrityMode: input.integrityMode,
                  projectDir: input.projectDir,
                  artifacts: input.artifacts,
                  milestones: input.milestones,
                  rounds: input.rounds,
                  finalAudit: input.finalAudit,
                  strategy: swarmStrategy,
                }),
              };
            }
            case "channel": {
              const channelOp = yield* required(input.op, "op");
              if (
                channelOp !== "create" &&
                channelOp !== "join" &&
                channelOp !== "leave" &&
                channelOp !== "archive" &&
                channelOp !== "list"
              ) {
                return yield* invalid(
                  `Invalid channel op "${channelOp}". Expected create, join, leave, archive, or list.`,
                );
              }
              return {
                result: yield* swarm.channel(threadId, {
                  op: channelOp,
                  channel: input.channel,
                  topic: input.topic,
                  name: input.name,
                }),
              };
            }
            case "pause":
              return {
                result: yield* swarm.pause(threadId, {
                  name: input.name,
                  reason: input.message,
                }),
              };
            case "resume":
              return {
                result: yield* swarm.resume(threadId, {
                  name: input.name,
                  message: input.message,
                }),
              };
            case "redirect":
              return {
                result: yield* swarm.redirect(threadId, {
                  name: yield* required(input.name, "name"),
                  instruction: yield* required(input.instruction, "instruction"),
                  channel: input.channel,
                }),
              };
            case "budget": {
              const budget = toOperationalBudget(input.budget);
              return {
                result: yield* swarm.updateBudgets(threadId, {
                  ...(input.name === "defaultWorker" && budget !== undefined
                    ? { defaultWorker: budget }
                    : input.name !== undefined && budget !== undefined
                      ? { memberBudgets: { [input.name]: budget } }
                      : budget !== undefined
                        ? { swarm: budget }
                        : {}),
                  ...(input.resetExceeded !== undefined
                    ? { resetExceeded: input.resetExceeded }
                    : {}),
                }),
              };
            }
            case "dag": {
              const op = yield* required(input.op, "op");
              let mutation: AgySwarmDagMutation;
              switch (op) {
                case "upsert_node": {
                  const node = yield* required(input.dagNodes?.[0], "dagNodes");
                  mutation = { kind: "upsert_node", node: toDagNodeInput(node) };
                  break;
                }
                case "update_status": {
                  const rawStatus = yield* required(input.nodeStatus, "nodeStatus");
                  const status = asTaskNodeStatus(rawStatus);
                  if (status === undefined) {
                    return yield* invalid(
                      `Invalid nodeStatus "${rawStatus}". Expected one of: ${AGY_SWARM_TASK_NODE_STATUSES.join(", ")}.`,
                    );
                  }
                  mutation = {
                    kind: "update_status",
                    nodeId: yield* required(input.nodeId, "nodeId"),
                    status,
                    ...(input.dagNodes?.[0]?.blockedReason !== undefined
                      ? { blockedReason: input.dagNodes[0].blockedReason }
                      : status === "blocked" && input.message !== undefined
                        ? { blockedReason: input.message }
                        : {}),
                    ...(input.dagNodes?.[0]?.verificationEvidence !== undefined
                      ? { verificationEvidence: input.dagNodes[0].verificationEvidence }
                      : status === "done" && input.message !== undefined
                        ? { verificationEvidence: input.message }
                        : {}),
                  };
                  break;
                }
                case "reassign": {
                  mutation = {
                    kind: "reassign",
                    nodeId: yield* required(input.nodeId, "nodeId"),
                    owner: input.name === undefined ? null : (input.name as AgySwarmMemberName),
                    ...(input.botId === undefined ? {} : { botId: BotId.make(input.botId) }),
                  };
                  break;
                }
                case "unblock": {
                  mutation = {
                    kind: "unblock",
                    nodeId: yield* required(input.nodeId, "nodeId"),
                    ...(input.message === undefined ? {} : { note: input.message }),
                  };
                  break;
                }
                case "remove_node": {
                  mutation = {
                    kind: "remove_node",
                    nodeId: yield* required(input.nodeId, "nodeId"),
                  };
                  break;
                }
                case "replace_dag": {
                  const nodes = yield* required(input.dagNodes, "dagNodes");
                  mutation = { kind: "replace_dag", nodes: nodes.map(toDagNodeInput) };
                  break;
                }
                default:
                  return yield* invalid(
                    `Invalid dag op "${op}". Expected upsert_node, update_status, reassign, unblock, remove_node, or replace_dag.`,
                  );
              }
              const res = yield* swarm.mutateDag(threadId, mutation);
              return {
                result: `${res.message} Progress: ${res.dag.progressPercent}% (${res.dag.nodes.length} nodes, ${res.dag.ownershipConflicts.length} conflicts).`,
              };
            }
            case "consolidate": {
              const op = input.op;
              const landStrategy = asLandStrategy(input.strategy);
              if (op === "diff") {
                const targetName = yield* required(input.name, "name");
                const diff = yield* swarm.worktreeDiff(threadId, {
                  name: targetName as AgySwarmMemberName,
                });
                const fileLines = diff.files.map(
                  (f) => `  ${f.status} ${f.path} (+${f.additions}/-${f.deletions})`,
                );
                return {
                  result: [
                    `Diff for ${diff.name} (${diff.branch} vs ${diff.baseRef}, dirty=${diff.dirty}, truncated=${diff.truncated}):`,
                    ...(fileLines.length > 0 ? fileLines : ["  (no committed file changes)"]),
                  ].join("\n"),
                };
              }
              if (op === "land") {
                const targetNames =
                  input.names !== undefined && input.names.length > 0
                    ? input.names
                    : input.name !== undefined
                      ? [input.name]
                      : yield* required(input.names, "names");
                const res = yield* swarm.landBatch(threadId, {
                  names: targetNames as AgySwarmMemberName[],
                  strategy: landStrategy,
                  killAfter: input.killAfter,
                  stopOnConflict: input.stopOnConflict,
                });
                return { result: res.message };
              }
              const wantsLearnings =
                op === "learnings" ||
                op === "distill" ||
                (op === undefined &&
                  input.names === undefined &&
                  input.name === undefined &&
                  input.strategy === undefined);
              if (wantsLearnings) {
                const unificationOpt = yield* Effect.serviceOption(
                  AgySwarmUnificationService.AgySwarmUnificationService,
                );
                if (Option.isSome(unificationOpt)) {
                  const storedSwarm =
                    swarm.getStoredSwarmForConsolidation !== undefined
                      ? yield* swarm.getStoredSwarmForConsolidation(threadId)
                      : null;
                  const shouldRunLearnings =
                    op === "learnings" ||
                    op === "distill" ||
                    (input.targetBotIds !== undefined && input.targetBotIds.length > 0) ||
                    (storedSwarm !== null &&
                      (storedSwarm.originBotId !== null ||
                        storedSwarm.members.some((m) => m.botId !== null)));
                  if (shouldRunLearnings) {
                    const info = yield* Effect.suspend(() =>
                      swarm.memberForThread === undefined
                        ? Effect.succeed(null)
                        : swarm.memberForThread(threadId),
                    ).pipe(Effect.catchDefect(() => Effect.succeed(null)));
                    if (info !== null && info.role !== "coordinator" && info.botId == null) {
                      return yield* denied(
                        "Stateless swarm workers cannot consolidate learnings into persistent bots.",
                      );
                    }
                    const context = yield* loadCaller();
                    const chain =
                      context.caller !== undefined
                        ? yield* AgyBotThreadRegistry.collectSubagentLineage(context.caller, (id) =>
                            context.threads
                              .getThreadShell(id)
                              .pipe(Effect.mapError(() => unavailable())),
                          )
                        : [{ id: threadId, lineage: undefined }];
                    for (const node of chain) {
                      const binding = yield* lookupSwarmBindingForThread(node.id);
                      if (
                        (binding !== null &&
                          binding.botId === null &&
                          binding.memberName !== "coordinator") ||
                        (node.lineage?.swarmMember === true &&
                          binding?.botId == null &&
                          info?.botId == null &&
                          info?.role !== "coordinator")
                      ) {
                        return yield* denied(
                          "Stateless swarm workers cannot consolidate learnings into persistent bots.",
                        );
                      }
                    }
                    const origin = fencingLinkOrigin(context);
                    const botsOpt = yield* Effect.serviceOption(BotService.BotService);
                    if (origin !== undefined) {
                      if (storedSwarm !== null) {
                        const coordShell = yield* context.threads
                          .getThreadShell(storedSwarm.coordinatorThreadId)
                          .pipe(Effect.mapError(() => unavailable()));
                        if (coordShell !== null) {
                          yield* assertSameLink(context, coordShell);
                        } else {
                          yield* assertNotLinked(
                            context,
                            "consolidate learnings for a swarm outside this link",
                          );
                        }
                      }
                      if (input.targetBotIds !== undefined && Option.isSome(botsOpt)) {
                        for (const rawId of input.targetBotIds) {
                          const targetBot = yield* botsOpt.value
                            .get({ id: BotId.make(rawId) })
                            .pipe(Effect.mapError(() => unavailable()));
                          if (targetBot !== null && !createdOverLink(targetBot, origin)) {
                            yield* assertNotLinked(
                              context,
                              `consolidate learnings to @${targetBot.handle}, a bot that link did not create`,
                            );
                          }
                        }
                      }
                    }
                    const callerBot = Option.isSome(botsOpt)
                      ? yield* botsOpt.value
                          .threadOwner(threadId)
                          .pipe(Effect.mapError(() => unavailable()))
                      : null;
                    const actingBotId = callerBot?.id ?? info?.botId ?? null;
                    if (
                      actingBotId !== null &&
                      storedSwarm !== null &&
                      input.targetBotIds !== undefined
                    ) {
                      const coordinatorOwner = Option.isSome(botsOpt)
                        ? yield* botsOpt.value
                            .threadOwner(storedSwarm.coordinatorThreadId)
                            .pipe(Effect.mapError(() => unavailable()))
                        : null;
                      const allowedBotIds = new Set<BotId>([actingBotId]);
                      if (storedSwarm.originBotId !== null) {
                        allowedBotIds.add(storedSwarm.originBotId);
                      }
                      if (coordinatorOwner !== null) {
                        allowedBotIds.add(coordinatorOwner.id);
                      }
                      for (const member of storedSwarm.members) {
                        if (member.botId !== null) {
                          allowedBotIds.add(member.botId);
                        }
                      }
                      const actorLabel =
                        callerBot !== null ? `@${callerBot.handle}` : `bot "${actingBotId}"`;
                      for (const rawId of input.targetBotIds) {
                        const targetBotId = BotId.make(rawId);
                        if (!allowedBotIds.has(targetBotId)) {
                          return yield* denied(
                            `Bot ${actorLabel} cannot consolidate learnings into bot "${targetBotId}", which did not participate in this swarm.`,
                          );
                        }
                      }
                    }
                    const distilled = yield* unificationOpt.value
                      .distillLearnings(
                        {
                          threadId,
                          ...(input.force === undefined ? {} : { forceRegenerate: input.force }),
                          ...(input.targetBotIds === undefined
                            ? {}
                            : { targetBotIds: input.targetBotIds.map((id) => BotId.make(id)) }),
                        },
                        origin === undefined ? undefined : { fencingLinkOrigin: origin },
                      )
                      .pipe(
                        Effect.mapError((error) =>
                          error.code === "capability_denied"
                            ? denied(error.message)
                            : invalid(error.message),
                        ),
                      );
                    const targetCount = distilled.proposal.targets.length;
                    const memCount = distilled.proposal.targets.reduce(
                      (sum, target) => sum + target.proposedMemories.length,
                      0,
                    );
                    const pbCount = distilled.proposal.targets.reduce(
                      (sum, target) => sum + target.proposedPlaybooks.length,
                      0,
                    );
                    return {
                      result: `Consolidation proposal ${distilled.proposal.id} (${distilled.reused ? "reused pending" : "generated"}): ${memCount} memories and ${pbCount} playbooks for ${targetCount} bot(s)${distilled.needsYouItemId !== null ? ` [Needs You: ${distilled.needsYouItemId}]` : ""}.`,
                    };
                  }
                } else if (op === "learnings" || op === "distill") {
                  return yield* invalid("Swarm unification service is unavailable.");
                }
              }
              const preview = yield* swarm.worktreePreview(threadId, {
                names: input.names as AgySwarmMemberName[] | undefined,
                strategy: landStrategy,
              });
              const lines = preview.items.map(
                (item) =>
                  `${item.name} (${item.branch}): ${item.clean ? "clean" : "conflict/dirty"} ahead=${item.aheadCommits} files=${item.diffStat.filesChanged}${item.conflicts.length > 0 ? ` conflicts=[${item.conflicts.join(", ")}]` : ""}`,
              );
              return {
                result:
                  lines.length === 0
                    ? "No active worktree branches to consolidate."
                    : `Worktree preview (coordinatorDirty=${preview.coordinatorDirty}):\n${lines.join("\n")}`,
              };
            }
          }
        }),
      ),
    { allowReadOnlySwarmMember: true },
  ),
  post_message: McpToolAccess.actsAsCaller(
    (input) =>
      asCaller((swarm, threadId) =>
        swarm.post(threadId, { text: input.text, channel: input.channel }).pipe(
          Effect.map((result) => ({
            seq: result.seq,
            mentions: [...result.mentions],
            ...(result.note === undefined ? {} : { note: result.note }),
          })),
        ),
      ),
    { allowReadOnlySwarmMember: true },
  ),
  read_board: McpToolAccess.readsAsCaller((input) =>
    asCaller((swarm, threadId) =>
      swarm.read(threadId, {
        since: input.since,
        channel: input.channel,
        limit: input.limit,
        seqs: input.seqs,
        includeBriefs: input.includeBriefs,
        includeSystem: input.includeSystem,
      }),
    ),
  ),
  swarm_wait: McpToolAccess.readsAsCaller((input) =>
    asCaller((swarm, threadId) =>
      swarm.wait(threadId, {
        since: input.since,
        mentionsOnly: input.mentions_only,
        timeoutSeconds: input.timeout,
      }),
    ),
  ),
} satisfies McpToolAccess.Handlers<typeof SwarmToolkit.tools>);
