// Tier-2 `AgySwarmRecoveryService` wired in `AgyLayers.ts` (`AgyRuntimeLayer`), sitting ABOVE
// `AgySwarm.layer`, `AgyDatabase`, `AgyNeedsYouService`, and `EventSinkV2`.
// Re-exports all pure recovery/checkpoint/reconciliation helpers from `swarmRecoveryCore.ts`.
import {
  type AgyBotBudgetStatus,
  type AgySwarmMemberName,
  type OrchestrationV2ProviderFailureClass,
  ThreadId,
} from "@t3tools/contracts";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Stream from "effect/Stream";

import * as EventSink from "../../orchestration-v2/EventSink.ts";
import * as ThreadManagementService from "../../orchestration-v2/ThreadManagementService.ts";
import { forkParked } from "../../serverActivation.ts";
import { classifyFailoverError } from "../bots/failoverClassifier.ts";
import * as AgyNeedsYouService from "../needsYou/AgyNeedsYouService.ts";
import * as AgySwarm from "./AgySwarm.ts";
import {
  type BehavioralLoopAlert,
  type ToolFailureSample,
  detectMessageRepeatLoop,
  detectToolErrorLoop,
  estimateSwarmMemberCostUsd,
  evaluateOperationalBudget,
  memberCurrentModelKey,
  modelSelectionKey,
  selectNextMemberFallback,
} from "./swarmRecoveryCore.ts";

export * from "./swarmRecoveryCore.ts";

const DEFAULT_FAILOVER_COOLDOWN_MS = 60_000;

function extractUnknownOutputTail(output: unknown, maxChars = 120): string | null {
  if (typeof output === "string") {
    const trimmed = output.trim();
    return trimmed.length > 0 ? trimmed.slice(-maxChars) : null;
  }
  if (output !== null && typeof output === "object") {
    const record = output as Record<string, unknown>;
    for (const key of ["error", "message", "detail", "stderr", "text"]) {
      const value = record[key];
      if (typeof value === "string" && value.trim().length > 0) {
        return value.trim().slice(-maxChars);
      }
    }
    try {
      const serialized = JSON.stringify(output);
      if (serialized && serialized !== "{}" && serialized !== "[]") {
        return serialized.slice(-maxChars);
      }
    } catch {
      return null;
    }
  }
  return null;
}

function buildCommandErrorSignature(item: {
  readonly input: string;
  readonly exitCode?: number | undefined;
  readonly output?: string | undefined;
  readonly title: string | null;
}): string {
  const parts: string[] = [];
  const cmd = item.input.replace(/\s+/gu, " ").trim().slice(0, 80);
  if (cmd.length > 0) parts.push(`cmd:${cmd}`);
  if (item.exitCode !== undefined && item.exitCode !== 0) {
    parts.push(`exit:${item.exitCode}`);
  }
  const outputTail =
    item.output !== undefined && item.output.trim().length > 0
      ? item.output.trim().slice(-100)
      : null;
  if (outputTail !== null) {
    parts.push(outputTail);
  } else if (item.title !== null && item.title.trim().length > 0) {
    parts.push(item.title.trim().slice(0, 80));
  }
  return parts.length > 0 ? parts.join(" | ") : "command execution failed";
}

function buildDynamicToolErrorSignature(item: {
  readonly toolName: string | null;
  readonly output?: unknown;
  readonly title: string | null;
}): string {
  const parts: string[] = [];
  const outputTail = extractUnknownOutputTail(item.output, 120);
  if (outputTail !== null) {
    parts.push(outputTail);
  }
  if (item.title !== null && item.title.trim().length > 0) {
    parts.push(item.title.trim().slice(0, 80));
  }
  if (parts.length === 0 && item.toolName !== null && item.toolName.trim().length > 0) {
    parts.push(`${item.toolName.trim()} failed`);
  }
  return parts.length > 0 ? parts.join(" | ") : "dynamic tool failed";
}

export interface AgySwarmRecoveryServiceShape {
  readonly evaluateMemberFailure: (input: {
    readonly threadId: ThreadId;
    readonly errorClass?: OrchestrationV2ProviderFailureClass | null | undefined;
    readonly errorMessage?: string | null | undefined;
  }) => Effect.Effect<{
    readonly action: "failover" | "alerted" | "ignored";
    readonly model?: string;
  }>;
  readonly recordToolOutcome: (input: {
    readonly threadId: ThreadId;
    readonly toolName: string;
    readonly failed: boolean;
    readonly errorSignature?: string | undefined;
  }) => Effect.Effect<BehavioralLoopAlert | null>;
  readonly evaluateSwarmBudgets: (threadId: ThreadId) => Effect.Effect<void>;
  readonly checkMessageRepeatLoop: (
    threadId: ThreadId,
  ) => Effect.Effect<BehavioralLoopAlert | null>;
}

export class AgySwarmRecoveryService extends Context.Service<
  AgySwarmRecoveryService,
  AgySwarmRecoveryServiceShape
>()("t3/agy/swarm/swarmRecovery/AgySwarmRecoveryService") {}

const makeAgySwarmRecoveryService = Effect.fn("AgySwarmRecoveryService.make")(function* (options?: {
  readonly failoverCooldownMs?: number | undefined;
}) {
  const swarmOpt = yield* Effect.serviceOption(AgySwarm.AgySwarm);
  const needsYouOpt = yield* Effect.serviceOption(AgyNeedsYouService.AgyNeedsYouService);
  const eventSinkOpt = yield* Effect.serviceOption(EventSink.EventSinkV2);
  const threadsOpt = yield* Effect.serviceOption(ThreadManagementService.ThreadManagementService);
  const failoverCooldownMs = options?.failoverCooldownMs ?? DEFAULT_FAILOVER_COOLDOWN_MS;

  const toolFailuresByThread = new Map<string, ToolFailureSample[]>();
  const alertedLoopKeys = new Set<string>();
  const attemptedModelsByThread = new Map<string, Set<string>>();
  const cooldownUntilByThreadAndModel = new Map<string, Map<string, number>>();
  const alertedBudgetKeys = new Set<string>();

  const raiseNeedsYouAlert = Effect.fn("AgySwarmRecoveryService.raiseNeedsYouAlert")(
    function* (input: {
      readonly id: string;
      readonly priority: "critical" | "high" | "normal";
      readonly swarmId: string;
      readonly memberName: AgySwarmMemberName;
      readonly threadId: ThreadId;
      readonly title: string;
      readonly summary: string;
      readonly detail?: string | undefined;
      readonly quickActions: ReadonlyArray<{
        readonly id: string;
        readonly label: string;
        readonly style: "primary" | "secondary" | "destructive";
        readonly actionType:
          | "retry"
          | "switch_fallback_model"
          | "extend_budget_resume"
          | "redirect"
          | "dismiss";
      }>;
    }) {
      if (Option.isNone(needsYouOpt)) return;
      yield* needsYouOpt.value
        .upsertItem({
          id: input.id,
          kind: "failure_alert",
          source: "swarm",
          priority: input.priority,
          swarmId: input.swarmId,
          memberName: input.memberName,
          threadId: input.threadId,
          title: input.title,
          summary: input.summary,
          ...(input.detail === undefined ? {} : { detail: input.detail }),
          quickActions: input.quickActions,
        })
        .pipe(Effect.ignore);
    },
  );

  const recordToolOutcome: AgySwarmRecoveryServiceShape["recordToolOutcome"] = Effect.fn(
    "AgySwarmRecoveryService.recordToolOutcome",
  )(function* (input) {
    if (!input.failed) {
      toolFailuresByThread.delete(input.threadId);
      return null;
    }
    if (Option.isNone(swarmOpt)) return null;
    const memberInfo = yield* (
      swarmOpt.value.memberForThread?.(input.threadId) ?? Effect.succeed(null)
    );
    if (memberInfo === null || memberInfo.role === "coordinator") return null;

    const snap =
      typeof swarmOpt.value.snapshot === "function"
        ? yield* swarmOpt.value.snapshot(input.threadId).pipe(Effect.orElseSucceed(() => null))
        : null;
    if (snap !== null) {
      if (snap.doneAt !== null) return null;
      const member = snap.members.find((m) => m.threadId === input.threadId);
      if (member === undefined || member.role === "coordinator" || member.killedAt !== null) {
        return null;
      }
    }

    const nowMs = yield* Clock.currentTimeMillis;
    const samples = toolFailuresByThread.get(input.threadId) ?? [];
    samples.push({
      memberName: memberInfo.memberName,
      toolName: input.toolName,
      errorSignature: input.errorSignature ?? "tool failed",
      atMs: nowMs,
    });
    if (samples.length > 10) samples.splice(0, samples.length - 10);
    toolFailuresByThread.set(input.threadId, samples);

    const alert = detectToolErrorLoop(samples);
    if (alert === null || alertedLoopKeys.has(alert.key)) return alert;
    alertedLoopKeys.add(alert.key);

    yield* (
      swarmOpt.value.recordRecoveryEvent?.(input.threadId, {
        kind: "recovery",
        title: `Tool error loop on @${memberInfo.memberName}`,
        summary: alert.summary,
        member: memberInfo.memberName,
        boardAlertText: `@coordinator [recovery] ${alert.summary}. Consider pausing, redirecting, or switching model.`,
      }) ?? Effect.void
    ).pipe(Effect.ignore);

    yield* raiseNeedsYouAlert({
      id: `swarm-loop:${memberInfo.swarmId}:${memberInfo.memberName}:tool`,
      priority: "high",
      swarmId: memberInfo.swarmId,
      memberName: memberInfo.memberName as AgySwarmMemberName,
      threadId: input.threadId,
      title: `Swarm worker @${memberInfo.memberName} stuck in tool error loop`,
      summary: alert.summary,
      quickActions: [
        { id: "retry", label: "Retry", style: "primary", actionType: "retry" },
        { id: "redirect", label: "Redirect", style: "secondary", actionType: "redirect" },
        { id: "dismiss", label: "Dismiss", style: "destructive", actionType: "dismiss" },
      ],
    });
    return alert;
  });

  const checkMessageRepeatLoop: AgySwarmRecoveryServiceShape["checkMessageRepeatLoop"] = Effect.fn(
    "AgySwarmRecoveryService.checkMessageRepeatLoop",
  )(function* (threadId) {
    if (Option.isNone(swarmOpt)) return null;
    const snap = yield* swarmOpt.value.snapshot(threadId);
    if (snap === null || snap.doneAt !== null) return null;
    const member = snap.members.find((m) => m.threadId === threadId);
    if (member === undefined || member.role === "coordinator" || member.killedAt !== null) {
      return null;
    }
    const alert = detectMessageRepeatLoop(
      { posts: snap.posts.map((p) => ({ ...p, mentions: [...p.mentions] })) },
      member.name,
    );
    if (alert === null || alertedLoopKeys.has(alert.key)) return alert;
    alertedLoopKeys.add(alert.key);

    yield* (
      swarmOpt.value.recordRecoveryEvent?.(threadId, {
        kind: "recovery",
        title: `Repeat message loop on @${member.name}`,
        summary: alert.summary,
        member: member.name,
        boardAlertText: `@coordinator [recovery] ${alert.summary}. Pause or redirect @${member.name}.`,
      }) ?? Effect.void
    ).pipe(Effect.ignore);

    yield* raiseNeedsYouAlert({
      id: `swarm-loop:${snap.id}:${member.name}:repeat`,
      priority: "high",
      swarmId: snap.id,
      memberName: member.name as AgySwarmMemberName,
      threadId,
      title: `Swarm worker @${member.name} repeating board messages`,
      summary: alert.summary,
      quickActions: [
        { id: "redirect", label: "Redirect", style: "primary", actionType: "redirect" },
        { id: "retry", label: "Retry", style: "secondary", actionType: "retry" },
        { id: "dismiss", label: "Dismiss", style: "destructive", actionType: "dismiss" },
      ],
    });
    return alert;
  });

  const evaluateMemberFailure: AgySwarmRecoveryServiceShape["evaluateMemberFailure"] = Effect.fn(
    "AgySwarmRecoveryService.evaluateMemberFailure",
  )(function* (input) {
    if (Option.isNone(swarmOpt)) return { action: "ignored" as const };
    const swarmService = swarmOpt.value;
    const snap = yield* swarmService.snapshot(input.threadId);
    if (snap === null || snap.doneAt !== null) return { action: "ignored" as const };
    const member = snap.members.find((m) => m.threadId === input.threadId);
    if (member === undefined || member.killedAt !== null || member.paused === true) {
      return { action: "ignored" as const };
    }

    const trigger = classifyFailoverError({
      errorClass: input.errorClass ?? undefined,
      message: input.errorMessage ?? undefined,
    });
    if (trigger === null) return { action: "ignored" as const };

    const nowMs = yield* Clock.currentTimeMillis;
    let attempted = attemptedModelsByThread.get(input.threadId);
    if (attempted === undefined) {
      attempted = new Set<string>();
      attemptedModelsByThread.set(input.threadId, attempted);
    }
    let cooldowns = cooldownUntilByThreadAndModel.get(input.threadId);
    if (cooldowns === undefined) {
      cooldowns = new Map<string, number>();
      cooldownUntilByThreadAndModel.set(input.threadId, cooldowns);
    }
    const failedKey = memberCurrentModelKey(member);
    if (failedKey !== "/") {
      attempted.add(failedKey);
      cooldowns.set(failedKey, nowMs + failoverCooldownMs);
    }

    if (swarmService.applyMemberFailover !== undefined) {
      while (true) {
        const candidate = selectNextMemberFallback({
          member,
          trigger,
          attemptedKeys: attempted,
          cooldownUntilByKey: cooldowns,
          nowMs,
        });
        if (candidate === null) break;
        const candidateKey = modelSelectionKey(candidate.selection);
        const targetSpec = `${candidate.selection.instanceId}/${candidate.selection.model}`;
        attempted.add(candidateKey);
        const switchOutcome = yield* swarmService
          .applyMemberFailover(input.threadId, {
            name: member.name,
            model: targetSpec,
            trigger,
            fromModel: member.model ?? failedKey,
          })
          .pipe(Effect.result);

        if (switchOutcome._tag === "Success") {
          return { action: "failover" as const, model: targetSpec };
        }
        cooldowns.set(candidateKey, nowMs + failoverCooldownMs);
      }
    }

    if (member.fallbackModels && member.fallbackModels.length > 0) {
      const alertText =
        member.role === "coordinator"
          ? `[quota] coordinator exhausted all fallback models (${trigger}): ${(input.errorMessage ?? "turn failed").slice(0, 180)}. Switch coordinator's model in the Swarm panel to resume.`
          : `@coordinator [quota] ${member.name} exhausted all fallback models (${trigger}): ${(input.errorMessage ?? "turn failed").slice(0, 180)}. Switch its model manually with t3_swarm{action:"model", name:"${member.name}", model:"...", resume:true}.`;
      yield* (
        swarmService.recordRecoveryEvent?.(input.threadId, {
          kind: "failover",
          title: `Failover exhausted for @${member.name}`,
          summary: `All fallback models exhausted after ${trigger}: ${input.errorMessage ?? "provider failure"}`,
          member: member.name,
          boardAlertText: alertText,
        }) ?? Effect.void
      ).pipe(Effect.ignore);
    }

    yield* raiseNeedsYouAlert({
      id: `swarm-failover:${snap.id}:${member.name}:${trigger}`,
      priority: "high",
      swarmId: snap.id,
      memberName: member.name as AgySwarmMemberName,
      threadId: input.threadId,
      title: `Swarm @${member.name} hit ${trigger.replaceAll("_", " ")}`,
      summary: input.errorMessage?.slice(0, 220) || `Member failed with ${trigger}.`,
      quickActions: [
        { id: "retry", label: "Retry", style: "primary", actionType: "retry" },
        {
          id: "switch_fallback",
          label: "Switch Model",
          style: "secondary",
          actionType: "switch_fallback_model",
        },
        { id: "dismiss", label: "Dismiss", style: "destructive", actionType: "dismiss" },
      ],
    });
    return { action: "alerted" as const };
  });

  const evaluateSwarmBudgets: AgySwarmRecoveryServiceShape["evaluateSwarmBudgets"] = Effect.fn(
    "AgySwarmRecoveryService.evaluateSwarmBudgets",
  )(function* (threadId) {
    if (Option.isNone(swarmOpt)) return;
    const swarmService = swarmOpt.value;
    const snap = yield* swarmService.snapshot(threadId);
    if (snap === null || snap.doneAt !== null) return;

    const member = snap.members.find((m) => m.threadId === threadId);
    if (member === undefined || member.killedAt !== null) return;

    const nowMs = yield* Clock.currentTimeMillis;
    const memberDurationSec = Math.max(
      0,
      Math.floor((nowMs - Date.parse(member.createdAt)) / 1000),
    );
    const memberCostUsd = estimateSwarmMemberCostUsd(member.metrics);
    const effectiveMemberBudget = member.budget ?? snap.plan?.budgets?.defaultWorker ?? null;
    const memberEval = evaluateOperationalBudget(effectiveMemberBudget, {
      tokens: member.metrics?.totalTokens ?? 0,
      turns: member.metrics?.turns ?? 0,
      durationSec: memberDurationSec,
      spendUsd: memberCostUsd,
    });

    const swarmBudget = snap.plan?.budgets?.swarm ?? null;
    const swarmDurationSec = Math.max(0, Math.floor((nowMs - Date.parse(snap.createdAt)) / 1000));
    const swarmCostUsd = estimateSwarmMemberCostUsd(snap.metrics);
    const swarmEval = evaluateOperationalBudget(swarmBudget, {
      tokens: snap.metrics?.totalTokens ?? 0,
      turns: snap.metrics?.turns ?? 0,
      durationSec: swarmDurationSec,
      spendUsd: swarmCostUsd,
    });

    const effectiveStatus: AgyBotBudgetStatus =
      memberEval.status === "exceeded" || swarmEval.status === "exceeded"
        ? "exceeded"
        : memberEval.status === "warning" || swarmEval.status === "warning"
          ? "warning"
          : "ok";

    yield* (
      swarmService.updateMemberBudgetState?.(threadId, {
        name: member.name,
        budgetStatus: effectiveStatus,
        estimatedCostUsd: memberCostUsd,
      }) ?? Effect.void
    ).pipe(Effect.ignore);

    const exceededBudget =
      memberEval.status === "exceeded"
        ? { budget: effectiveMemberBudget!, reason: memberEval.reason!, scope: member.name }
        : swarmEval.status === "exceeded"
          ? { budget: swarmBudget!, reason: swarmEval.reason!, scope: "swarm" }
          : null;

    if (exceededBudget === null) return;
    const alertKey = `budget:${snap.id}:${exceededBudget.scope}:${exceededBudget.reason}`;
    if (alertedBudgetKeys.has(alertKey)) return;
    alertedBudgetKeys.add(alertKey);

    if (exceededBudget.budget.onExceed === "pause_and_ask") {
      yield* swarmService
        .pause(snap.coordinatorThreadId, {
          name: exceededBudget.scope === "swarm" ? undefined : member.name,
          reason: `Budget exceeded: ${exceededBudget.reason}`,
        })
        .pipe(Effect.ignore);
      yield* raiseNeedsYouAlert({
        id: `swarm-budget:${snap.id}:${exceededBudget.scope}`,
        priority: "critical",
        swarmId: snap.id,
        memberName: member.name as AgySwarmMemberName,
        threadId,
        title: `Swarm budget exceeded (${exceededBudget.scope})`,
        summary: exceededBudget.reason,
        quickActions: [
          {
            id: "extend_budget",
            label: "Extend Budget & Resume",
            style: "primary",
            actionType: "extend_budget_resume",
          },
          { id: "dismiss", label: "Dismiss", style: "destructive", actionType: "dismiss" },
        ],
      });
    } else if (exceededBudget.budget.onExceed === "stop") {
      yield* swarmService
        .pause(snap.coordinatorThreadId, {
          name: exceededBudget.scope === "swarm" ? undefined : member.name,
          reason: `Stopped (budget exceeded): ${exceededBudget.reason}`,
        })
        .pipe(Effect.ignore);
    } else {
      yield* (
        swarmService.recordRecoveryEvent?.(threadId, {
          kind: "recovery",
          title: `Budget exceeded (${exceededBudget.scope})`,
          summary: exceededBudget.reason,
          member: member.name,
          boardAlertText: `@coordinator [budget] ${exceededBudget.scope} exceeded operational budget: ${exceededBudget.reason}`,
        }) ?? Effect.void
      ).pipe(Effect.ignore);
    }
  });

  if (Option.isSome(eventSinkOpt) && Option.isSome(swarmOpt)) {
    const startAfterSequence = yield* Effect.suspend(() =>
      typeof eventSinkOpt.value.latestSequence === "function"
        ? eventSinkOpt.value.latestSequence()
        : Effect.undefined,
    ).pipe(Effect.catchCause(() => Effect.undefined));
    yield* forkParked(
      eventSinkOpt.value
        .stream({
          eventTypes: ["turn-item.updated", "run.updated"],
          bounded: false,
          ...(startAfterSequence === undefined ? {} : { afterSequence: startAfterSequence }),
        })
        .pipe(
          Stream.catchCause(() => Stream.empty),
          Stream.runForEach((envelope) =>
            Effect.gen(function* () {
              const event = envelope.event;
              const threadId = ThreadId.make(event.threadId);
              if (event.type === "turn-item.updated") {
                const item = event.payload;
                if (item.type === "command_execution") {
                  if (item.status !== "failed" && item.status !== "completed") return;
                  const failed =
                    item.status === "failed" ||
                    item.outputIndicatesFailure === true ||
                    (item.exitCode !== undefined && item.exitCode !== 0);
                  if (failed) {
                    yield* recordToolOutcome({
                      threadId,
                      toolName: "command_execution",
                      failed: true,
                      errorSignature: buildCommandErrorSignature(item),
                    });
                  } else {
                    yield* recordToolOutcome({
                      threadId,
                      toolName: "command_execution",
                      failed: false,
                    });
                  }
                  return;
                }
                if (item.type === "dynamic_tool") {
                  const toolName = item.toolName ?? "dynamic_tool";
                  if (item.status === "failed") {
                    yield* recordToolOutcome({
                      threadId,
                      toolName,
                      failed: true,
                      errorSignature: buildDynamicToolErrorSignature(item),
                    });
                  } else if (item.status === "completed") {
                    yield* recordToolOutcome({
                      threadId,
                      toolName,
                      failed: false,
                    });
                  }
                }
                return;
              }

              if (event.type === "run.updated") {
                const status = event.payload.status;
                if (status === "completed") {
                  attemptedModelsByThread.delete(threadId);
                  toolFailuresByThread.delete(threadId);
                  yield* evaluateSwarmBudgets(threadId);
                  yield* checkMessageRepeatLoop(threadId);
                } else if (status === "failed") {
                  const shell = Option.isSome(threadsOpt)
                    ? yield* threadsOpt.value
                        .getThreadShell(threadId)
                        .pipe(Effect.orElseSucceed(() => null))
                    : null;
                  yield* evaluateMemberFailure({
                    threadId,
                    errorClass: shell?.lastErrorClass ?? undefined,
                    errorMessage: shell?.lastError ?? undefined,
                  });
                  yield* evaluateSwarmBudgets(threadId);
                }
              }
            }).pipe(Effect.ignoreCause),
          ),
          Effect.ignoreCause,
        ),
    );
  }

  return {
    evaluateMemberFailure,
    recordToolOutcome,
    evaluateSwarmBudgets,
    checkMessageRepeatLoop,
  } satisfies AgySwarmRecoveryServiceShape;
});

export const layer = Layer.effect(AgySwarmRecoveryService, makeAgySwarmRecoveryService());
export const makeLayer = (options?: { readonly failoverCooldownMs?: number | undefined }) =>
  Layer.effect(AgySwarmRecoveryService, makeAgySwarmRecoveryService(options));
