import { assert, it } from "@effect/vitest";
import { EnvironmentId, ProviderInstanceId, RunId, ThreadId } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Predicate from "effect/Predicate";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";

import * as AgySwarm from "../../../agy/swarm/AgySwarm.ts";
import * as ThreadManagementService from "../../../orchestration-v2/ThreadManagementService.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";
import * as McpToolAccess from "../../McpToolAccess.ts";
import { advertisedJsonSchema } from "../../advertisedJsonSchema.ts";
import * as SwarmHandlers from "./handlers.ts";
import { SwarmToolkit } from "./tools.ts";

function findForbiddenSchemaConstructs(node: unknown, path = "$"): string[] {
  const issues: string[] = [];
  if (Array.isArray(node)) {
    for (const [index, item] of node.entries()) {
      issues.push(...findForbiddenSchemaConstructs(item, `${path}[${index}]`));
    }
    return issues;
  }
  if (!Predicate.isObject(node)) return issues;
  for (const [key, value] of Object.entries(node)) {
    if (key === "anyOf" || key === "oneOf") {
      issues.push(`${path}.${key}`);
    }
    if (key === "additionalProperties" && Predicate.isObject(value)) {
      issues.push(`${path}.additionalProperties(object)`);
    }
    issues.push(...findForbiddenSchemaConstructs(value, `${path}.${key}`));
  }
  return issues;
}

it("advertises flat Antigravity-compatible JSON Schemas for all swarm tools", () => {
  const toolNames = Object.keys(SwarmToolkit.tools).toSorted();
  assert.deepStrictEqual(toolNames, ["post_message", "read_board", "swarm_wait", "t3_swarm"]);

  for (const [name, tool] of Object.entries(SwarmToolkit.tools)) {
    const schema = advertisedJsonSchema(tool);
    assert.deepStrictEqual(
      findForbiddenSchemaConstructs(schema),
      [],
      `Tool ${name} advertised an incompatible JSON Schema construct`,
    );
  }

  const swarmProps = advertisedJsonSchema(SwarmToolkit.tools.t3_swarm).properties as Record<
    string,
    { type?: string }
  >;
  assert.strictEqual(swarmProps.n?.type, "integer");

  const readProps = advertisedJsonSchema(SwarmToolkit.tools.read_board).properties as Record<
    string,
    { type?: string }
  >;
  assert.strictEqual(readProps.since?.type, "integer");
  assert.strictEqual(readProps.limit?.type, "integer");

  const waitProps = advertisedJsonSchema(SwarmToolkit.tools.swarm_wait).properties as Record<
    string,
    { type?: string }
  >;
  assert.strictEqual(waitProps.since?.type, "integer");
  assert.strictEqual(waitProps.timeout?.type, "integer");

  const swarmPayloadBytes = Buffer.byteLength(
    JSON.stringify({
      name: SwarmToolkit.tools.t3_swarm.name,
      description: SwarmToolkit.tools.t3_swarm.description,
      inputSchema: advertisedJsonSchema(SwarmToolkit.tools.t3_swarm),
    }),
  );
  assert.isBelow(
    swarmPayloadBytes,
    5_200,
    `t3_swarm advertised payload grew to ${swarmPayloadBytes} bytes`,
  );
});

it("decodes batch workers, workerTasks, and planTasks cleanly", () => {
  const decode = Schema.decodeUnknownSync(SwarmToolkit.tools.t3_swarm.parametersSchema);
  const batch = decode({
    action: "add",
    workers: [
      { name: "api", brief: "implement endpoints", workspace: "worktree" },
      { name: "ui", brief: "wire panel", channels: ["frontend"] },
    ],
  });
  assert.lengthOf(batch.workers ?? [], 2);

  const plan = decode({
    action: "plan",
    goal: { title: "Ship swarm fixes", line: "Stabilize board and spawns." },
    planTasks: [{ worker: "api", summary: "endpoints" }],
  });
  assert.deepStrictEqual(plan.planTasks, [{ worker: "api", summary: "endpoints" }]);

  const numbered = decode({
    action: "add",
    name: "fix",
    brief: "fix lint errors",
    n: 2,
    workerTasks: ["packages/contracts", "apps/server"],
  });
  assert.strictEqual(numbered.n, 2);
  assert.lengthOf(numbered.workerTasks ?? [], 2);

  const withPhase3 = decode({
    action: "add",
    name: "worker",
    brief: "implement feature",
    reasoningEffort: "high",
    owns: ["apps/server/src/agy"],
  });
  assert.strictEqual(withPhase3.reasoningEffort, "high");
  assert.deepStrictEqual(withPhase3.owns, ["apps/server/src/agy"]);

  const selfSwitch = decode({
    action: "model",
    model: "gemini-3.8-flash",
    reasoningEffort: "medium",
    resume: true,
  });
  assert.isUndefined(selfSwitch.name);
  assert.strictEqual(selfSwitch.resume, true);

  const teamworkManager = decode({
    action: "add",
    name: "orchestrator",
    brief: "Drive milestones",
    manager: true,
    workers: [{ name: "auditor", brief: "Audit codebase", readOnly: true }],
  });
  assert.strictEqual(teamworkManager.manager, true);
  assert.strictEqual(teamworkManager.workers?.[0]?.readOnly, true);

  const richPlan = decode({
    action: "plan",
    goal: { title: "Ship Teamwork v2", line: "3 milestones with review gates" },
    mode: "general",
    integrityMode: "development",
    projectDir: "/tmp/project",
    artifacts: [{ label: "Plan", path: "/tmp/project/plan.md" }],
    milestones: [
      {
        id: "m1",
        title: "Bootstrap",
        status: "verifying",
        gates: { critic: "passed", challenger: "running", auditor: "pending" },
      },
    ],
    rounds: [{ round: 0, status: "fixed", worker: "deep-coder", summary: "Baseline done" }],
    finalAudit: { status: "running", auditor: "success-auditor", summary: "Checking build" },
  });
  assert.strictEqual(richPlan.integrityMode, "development");
  assert.strictEqual(richPlan.milestones?.[0]?.gates?.critic, "passed");
  assert.strictEqual(richPlan.rounds?.[0]?.status, "fixed");
  assert.strictEqual(richPlan.finalAudit?.status, "running");

  const decodeRead = Schema.decodeUnknownSync(SwarmToolkit.tools.read_board.parametersSchema);
  const targetedRead = decodeRead({
    seqs: [3, 7],
    includeBriefs: true,
    includeSystem: false,
  });
  assert.deepStrictEqual(targetedRead.seqs, [3, 7]);
  assert.strictEqual(targetedRead.includeBriefs, true);
  assert.strictEqual(targetedRead.includeSystem, false);
});

it.effect("rejects top-level per-worker options when batch workers array is supplied", () => {
  const dependencies = Layer.mergeAll(
    Layer.succeed(McpInvocationContext.McpInvocationContext, {
      environmentId: EnvironmentId.make("env:test"),
      requestNamespace: "thread:test",
      thread: {
        threadId: ThreadId.make("thread:coord"),
        providerInstanceId: ProviderInstanceId.make("codex"),
        providerSessionId: "session:1",
      },
      client: undefined,
      issuedAt: 0,
      capabilities: new Set(["orchestration" as const]),
    }),
    Layer.succeed(AgySwarm.AgySwarm, {} as AgySwarm.AgySwarmShape),
    Layer.mock(ThreadManagementService.ThreadManagementService)({
      getThreadShell: (threadId) =>
        Effect.succeed({
          id: threadId,
          archivedAt: null,
          deletedAt: null,
          activeRunId: RunId.make("run:coord"),
          providerInstanceId: ProviderInstanceId.make("codex"),
          runtimeMode: "full-access",
          interactionMode: "default",
          linkOrigin: null,
        } as never),
    }),
  );
  return Effect.gen(function* () {
    const toolkit = yield* SwarmToolkit.pipe(
      Effect.provide(
        McpToolAccess.HandlersLayer.layer(SwarmHandlers.layer).pipe(Layer.provide(dependencies)),
      ),
    );
    const collected = yield* toolkit
      .handle("t3_swarm", {
        action: "add",
        workers: [{ name: "api", brief: "implement endpoints" }],
        workspace: "worktree",
      })
      .pipe(Stream.unwrap, Stream.runCollect, Effect.provide(dependencies));
    const entry = collected.at(-1);
    assert.isTrue(entry?.isFailure);
    assert.include((entry?.result as { message?: string } | undefined)?.message ?? "", "workers[]");
  });
});

it.effect("forwards one-shot add metadata (title/plan/wakePolicy) and batch kill names[]", () => {
  const addCalls: Array<AgySwarm.AddInput> = [];
  const killCalls: Array<{
    readonly targets: string | ReadonlyArray<string>;
    readonly force?: boolean | undefined;
  }> = [];
  const landCalls: Array<AgySwarm.LandInput> = [];
  const dependencies = Layer.mergeAll(
    Layer.succeed(McpInvocationContext.McpInvocationContext, {
      environmentId: EnvironmentId.make("env:test"),
      requestNamespace: "thread:test",
      thread: {
        threadId: ThreadId.make("thread:coord"),
        providerInstanceId: ProviderInstanceId.make("codex"),
        providerSessionId: "session:1",
      },
      client: undefined,
      issuedAt: 0,
      capabilities: new Set(["orchestration" as const]),
    }),
    Layer.mock(AgySwarm.AgySwarm)({
      add: (_threadId, input) => {
        addCalls.push(input);
        return Effect.succeed("Added api, ui.");
      },
      kill: (_threadId, targets, options) => {
        killCalls.push({ targets, force: options?.force });
        return Effect.succeed("Killed api, ui.");
      },
      land: (_threadId, input) => {
        landCalls.push(input);
        return Effect.succeed(`Landed ${input.name}.`);
      },
    }),
    Layer.mock(ThreadManagementService.ThreadManagementService)({
      getThreadShell: (threadId) =>
        Effect.succeed({
          id: threadId,
          archivedAt: null,
          deletedAt: null,
          activeRunId: RunId.make("run:coord"),
          providerInstanceId: ProviderInstanceId.make("codex"),
          runtimeMode: "full-access",
          interactionMode: "default",
          linkOrigin: null,
        } as never),
    }),
  );
  return Effect.gen(function* () {
    const toolkit = yield* SwarmToolkit.pipe(
      Effect.provide(
        McpToolAccess.HandlersLayer.layer(SwarmHandlers.layer).pipe(Layer.provide(dependencies)),
      ),
    );
    const addRes = yield* toolkit
      .handle("t3_swarm", {
        action: "add",
        title: "One-shot Launch",
        kind: "swarm",
        goal: { title: "Ship optimizations", line: "Backend + tests in one turn" },
        planTasks: [{ worker: "api", summary: "backend" }],
        wakePolicy: "batch_done",
        workers: [
          { name: "api", brief: "build api" },
          { name: "ui", brief: "build ui" },
        ],
      })
      .pipe(Stream.unwrap, Stream.runCollect, Effect.provide(dependencies));
    assert.isFalse(addRes.at(-1)?.isFailure);
    assert.lengthOf(addCalls, 1);
    assert.strictEqual(addCalls[0]?.title, "One-shot Launch");
    assert.strictEqual(addCalls[0]?.wakePolicy, "batch_done");
    assert.deepStrictEqual(addCalls[0]?.planTasks, { api: "backend" });

    const killRes = yield* toolkit
      .handle("t3_swarm", {
        action: "kill",
        names: ["api", "ui"],
        force: true,
      })
      .pipe(Stream.unwrap, Stream.runCollect, Effect.provide(dependencies));
    assert.isFalse(killRes.at(-1)?.isFailure);
    assert.deepStrictEqual(killCalls, [{ targets: ["api", "ui"], force: true }]);

    const landRes = yield* toolkit
      .handle("t3_swarm", {
        action: "land",
        name: "api",
        strategy: "squash",
        killAfter: true,
      })
      .pipe(Stream.unwrap, Stream.runCollect, Effect.provide(dependencies));
    assert.isFalse(landRes.at(-1)?.isFailure);
    assert.deepStrictEqual(landCalls, [{ name: "api", strategy: "squash", killAfter: true }]);
  });
});

it("exposes minimal..xhigh reasoningEffort description and decodes M4 swarm actions", () => {
  const swarmProps = advertisedJsonSchema(SwarmToolkit.tools.t3_swarm).properties as Record<
    string,
    { description?: string; enum?: string[] }
  >;
  assert.include(swarmProps.reasoningEffort?.description ?? "", "minimal");
  assert.include(swarmProps.reasoningEffort?.description ?? "", "xhigh");
  for (const action of ["dag", "pause", "resume", "redirect", "budget", "consolidate"]) {
    assert.include(swarmProps.action?.enum ?? [], action);
  }

  const decode = Schema.decodeUnknownSync(SwarmToolkit.tools.t3_swarm.parametersSchema);
  const addWithM4 = decode({
    action: "add",
    name: "specialist",
    brief: "implement dag",
    strategy: "staged_pipeline",
    botId: "bot-1",
    fallbackModels: ["codex/gpt-5.4"],
    budget: { maxTokensPerRun: 50_000, onExceed: "pause_and_ask" },
    taskNodeIds: ["stage-1-plan"],
  });
  assert.strictEqual(addWithM4.botId, "bot-1");
  assert.deepStrictEqual(addWithM4.taskNodeIds, ["stage-1-plan"]);

  const dagMut = decode({
    action: "dag",
    op: "upsert_node",
    dagNodes: [{ id: "n1", title: "Contracts", owns: ["packages/contracts/**"] }],
  });
  assert.strictEqual(dagMut.op, "upsert_node");
});

it.effect(
  "blocks readOnly swarm workers from mutating t3_swarm actions while allowing status/models",
  () => {
    const dependencies = Layer.mergeAll(
      Layer.succeed(McpInvocationContext.McpInvocationContext, {
        environmentId: EnvironmentId.make("env:test"),
        requestNamespace: "thread:ro-worker",
        thread: {
          threadId: ThreadId.make("thread:ro-worker"),
          providerInstanceId: ProviderInstanceId.make("codex"),
          providerSessionId: "session:ro",
        },
        client: undefined,
        issuedAt: 0,
        capabilities: new Set(["orchestration" as const]),
      }),
      Layer.mock(AgySwarm.AgySwarm)({
        status: () => Effect.succeed("ok status"),
        models: () => Effect.succeed("ok models"),
        land: () => Effect.succeed("should not run"),
        kill: () => Effect.succeed("should not run"),
        pause: () => Effect.succeed("should not run"),
        memberForThread: () =>
          Effect.succeed({
            swarmId: "swarm-1",
            memberName: "auditor",
            role: "worker" as const,
            readOnly: true,
            coordinatorThreadId: ThreadId.make("thread:coord"),
          }),
      }),
      Layer.mock(ThreadManagementService.ThreadManagementService)({
        getThreadShell: (threadId) =>
          Effect.succeed({
            id: threadId,
            archivedAt: null,
            deletedAt: null,
            activeRunId: RunId.make("run:ro"),
            providerInstanceId: ProviderInstanceId.make("codex"),
            runtimeMode: "full-access",
            interactionMode: "plan",
            linkOrigin: null,
          } as never),
      }),
    );
    return Effect.gen(function* () {
      const toolkit = yield* SwarmToolkit.pipe(
        Effect.provide(
          McpToolAccess.HandlersLayer.layer(SwarmHandlers.layer).pipe(Layer.provide(dependencies)),
        ),
      );
      const statusRes = yield* toolkit
        .handle("t3_swarm", { action: "status" })
        .pipe(Stream.unwrap, Stream.runCollect, Effect.provide(dependencies));
      assert.isFalse(statusRes.at(-1)?.isFailure);

      for (const payload of [
        { action: "land" as const, name: "builder" },
        { action: "kill" as const, name: "builder" },
        { action: "pause" as const, name: "builder" },
        { action: "dag" as const, op: "remove_node" as const, nodeId: "n1" },
      ]) {
        const res = yield* toolkit
          .handle("t3_swarm", payload)
          .pipe(Stream.unwrap, Stream.runCollect, Effect.provide(dependencies));
        const last = res.at(-1);
        assert.isTrue(last?.isFailure);
        assert.strictEqual((last?.result as { code?: string })?.code, "capability_denied");
      }
    });
  },
);
