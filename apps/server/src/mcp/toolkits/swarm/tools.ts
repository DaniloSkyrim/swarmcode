// Fork: the swarm board tools. Registered outside layerTools so upstream's tool budget test
// measures only upstream tools.
import {
  AgySwarmKind,
  AgySwarmPlan,
  AgySwarmWakePolicy,
  OrchestratorMcpFailure,
} from "@t3tools/contracts";
import * as Schema from "effect/Schema";
import { McpSchema, Tool, Toolkit } from "effect/ai";

import * as AgySwarm from "../../../agy/swarm/AgySwarm.ts";
import * as ThreadManagementService from "../../../orchestration-v2/ThreadManagementService.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";

const dependencies = [
  McpInvocationContext.McpInvocationContext,
  ThreadManagementService.ThreadManagementService,
  AgySwarm.AgySwarm,
];

// Flat Antigravity-compatible schemas (no NullOr/Union/Record -> zero anyOf/oneOf).
const SwarmBudgetSpec = Schema.Struct({
  maxTokensPerRun: Schema.optional(Schema.Finite),
  maxTurnsPerRun: Schema.optional(Schema.Finite),
  maxDurationSec: Schema.optional(Schema.Finite),
  maxDailyTokens: Schema.optional(Schema.Finite),
  maxDailySpendUsd: Schema.optional(Schema.Finite),
  warningThresholdPct: Schema.optional(Schema.Finite),
  onExceed: Schema.optional(Schema.String),
});

const SwarmDagNodeSpec = Schema.Struct({
  id: Schema.String,
  title: Schema.String,
  status: Schema.optional(Schema.String),
  owner: Schema.optional(Schema.String),
  dependsOn: Schema.optional(Schema.Array(Schema.String)),
  owns: Schema.optional(Schema.Array(Schema.String)),
  stage: Schema.optional(Schema.String),
  blockedReason: Schema.optional(Schema.String),
  verificationEvidence: Schema.optional(Schema.String),
});

const SwarmWorkerSpec = Schema.Struct({
  name: Schema.String,
  brief: Schema.String,
  model: Schema.optional(Schema.String),
  reasoningEffort: Schema.optional(Schema.String),
  workspace: Schema.optional(Schema.Literals(["inherit", "worktree"])),
  channels: Schema.optional(Schema.Array(Schema.String)),
  fork: Schema.optional(Schema.String),
  owns: Schema.optional(Schema.Array(Schema.String)),
  readOnly: Schema.optional(Schema.Boolean),
  manager: Schema.optional(Schema.Boolean),
  botId: Schema.optional(Schema.String),
  fallbackModels: Schema.optional(Schema.Array(Schema.String)),
  budget: Schema.optional(SwarmBudgetSpec),
  taskNodeIds: Schema.optional(Schema.Array(Schema.String)),
});

const SwarmPlanTaskEntry = Schema.Struct({
  worker: Schema.String,
  summary: Schema.String,
});

const SwarmTool = Tool.make("t3_swarm", {
  description:
    "Swarm control: status, models, add, kill, land, model, title, plan, channel, dag, pause, resume, redirect, budget, consolidate.",
  parameters: Schema.Struct({
    action: Schema.Literals([
      "status",
      "models",
      "add",
      "kill",
      "land",
      "model",
      "title",
      "plan",
      "channel",
      "dag",
      "pause",
      "resume",
      "redirect",
      "budget",
      "consolidate",
    ]),
    name: Schema.optional(Schema.String),
    names: Schema.optional(Schema.Array(Schema.String)),
    brief: Schema.optional(Schema.String),
    model: Schema.optional(Schema.String),
    reasoningEffort: Schema.optional(Schema.String).annotate({
      description: '"minimal"|"low"|"medium"|"high"|"xhigh"',
    }),
    n: Schema.optional(Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 16 }))),
    workerTasks: Schema.optional(Schema.Array(Schema.String)),
    workers: Schema.optional(Schema.Array(SwarmWorkerSpec)),
    fork: Schema.optional(Schema.String),
    workspace: Schema.optional(Schema.Literals(["inherit", "worktree"])),
    channels: Schema.optional(Schema.Array(Schema.String)),
    owns: Schema.optional(Schema.Array(Schema.String)),
    readOnly: Schema.optional(Schema.Boolean),
    manager: Schema.optional(Schema.Boolean),
    botId: Schema.optional(Schema.String),
    fallbackModels: Schema.optional(Schema.Array(Schema.String)),
    budget: Schema.optional(SwarmBudgetSpec),
    taskNodeIds: Schema.optional(Schema.Array(Schema.String)),
    wakePolicy: Schema.optional(AgySwarmWakePolicy),
    batchWakeTimeoutSec: Schema.optional(
      Schema.Int.check(Schema.isBetween({ minimum: 10, maximum: 900 })),
    ),
    force: Schema.optional(Schema.Boolean),
    strategy: Schema.optional(Schema.String),
    killAfter: Schema.optional(Schema.Boolean),
    stopOnConflict: Schema.optional(Schema.Boolean),
    stopIfWorking: Schema.optional(Schema.Boolean),
    resume: Schema.optional(Schema.Boolean),
    resetExceeded: Schema.optional(Schema.Boolean),
    message: Schema.optional(Schema.String),
    instruction: Schema.optional(Schema.String),
    all: Schema.optional(Schema.Boolean),
    title: Schema.optional(Schema.String),
    kind: Schema.optional(AgySwarmKind),
    goal: Schema.optional(AgySwarmPlan.fields.goal),
    planTasks: Schema.optional(Schema.Array(SwarmPlanTaskEntry)),
    threads: Schema.optional(AgySwarmPlan.fields.threads),
    mode: Schema.optional(AgySwarmPlan.fields.mode),
    integrityMode: Schema.optional(AgySwarmPlan.fields.integrityMode),
    projectDir: Schema.optional(AgySwarmPlan.fields.projectDir),
    artifacts: Schema.optional(AgySwarmPlan.fields.artifacts),
    milestones: Schema.optional(AgySwarmPlan.fields.milestones),
    rounds: Schema.optional(AgySwarmPlan.fields.rounds),
    finalAudit: Schema.optional(AgySwarmPlan.fields.finalAudit),
    op: Schema.optional(Schema.String),
    channel: Schema.optional(Schema.String),
    topic: Schema.optional(Schema.String),
    nodeId: Schema.optional(Schema.String),
    nodeStatus: Schema.optional(Schema.String),
    dagNodes: Schema.optional(Schema.Array(SwarmDagNodeSpec)),
    targetBotIds: Schema.optional(Schema.Array(Schema.String)),
  }),
  success: Schema.Struct({ result: Schema.String }),
  failure: OrchestratorMcpFailure,
  failureMode: "return",
  dependencies,
})
  .annotate(Tool.Title, "Swarm")
  .annotate(Tool.Readonly, false)
  .annotate(Tool.Destructive, true)
  .annotate(Tool.Idempotent, false)
  .annotate(Tool.OpenWorld, false)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients);

const PostMessageTool = Tool.make("post_message", {
  description:
    "Post on your swarm's board. @name, @group, @#channel and @all wake those members; a post naming nobody wakes nobody. " +
    "Refer to earlier posts as #<seq>.",
  parameters: Schema.Struct({
    text: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(20_000)),
    channel: Schema.optional(Schema.String).annotate({
      description: "Defaults to your own channel (coordinator defaults to main).",
    }),
  }),
  success: Schema.Struct({
    seq: Schema.Int,
    mentions: Schema.Array(Schema.String),
    note: Schema.optional(Schema.String),
  }),
  failure: OrchestratorMcpFailure,
  failureMode: "return",
  dependencies,
})
  .annotate(Tool.Title, "Post on the swarm board")
  .annotate(Tool.Readonly, false)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, false)
  .annotate(Tool.OpenWorld, false)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients);

const ReadBoardTool = Tool.make("read_board", {
  description:
    'Read your swarm\'s board after post #since (default: what you last read), or fetch cited `#seq` posts directly via `seqs`. channel:"*" reads every channel you can see.',
  parameters: Schema.Struct({
    since: Schema.optional(Schema.Int),
    channel: Schema.optional(Schema.String),
    limit: Schema.optional(Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 300 }))),
    seqs: Schema.optional(
      Schema.Array(Schema.Int.check(Schema.isGreaterThanOrEqualTo(1))).check(
        Schema.isMaxLength(50),
      ),
    ),
    includeBriefs: Schema.optional(Schema.Boolean),
    includeSystem: Schema.optional(Schema.Boolean),
  }),
  success: Schema.Struct({ posts: Schema.String, head: Schema.Int }),
  failure: OrchestratorMcpFailure,
  failureMode: "return",
  dependencies,
})
  .annotate(Tool.Title, "Read the swarm board")
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, true)
  .annotate(Tool.OpenWorld, false)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients);

const SwarmWaitTool = Tool.make("swarm_wait", {
  description:
    "Short in-turn wait (<=45s) for board posts after #since that mention you (mentions_only, the default) or any post you can see. " +
    "Returns with timedOut if nothing arrives. Do NOT call in a loop after timedOut: true; end your turn instead to sleep for free and wake automatically on mention.",
  parameters: Schema.Struct({
    since: Schema.optional(Schema.Int),
    mentions_only: Schema.optional(Schema.Boolean),
    timeout: Schema.optional(
      Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 45 })),
    ).annotate({ description: "Seconds, at most 45." }),
  }),
  success: Schema.Struct({ posts: Schema.String, head: Schema.Int, timedOut: Schema.Boolean }),
  failure: OrchestratorMcpFailure,
  failureMode: "return",
  dependencies,
})
  .annotate(Tool.Title, "Wait for the swarm board")
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, true)
  .annotate(Tool.OpenWorld, false)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients);

export const SwarmToolkit = Toolkit.make(SwarmTool, PostMessageTool, ReadBoardTool, SwarmWaitTool);
