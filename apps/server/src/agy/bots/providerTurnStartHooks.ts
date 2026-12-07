import type {
  ModelSelection,
  OrchestrationV2ProviderFailure,
  RuntimeMode,
  ThreadId,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Stream from "effect/Stream";

import * as BotService from "../../bots/BotService.ts";
import type * as ProjectionStore from "../../orchestration-v2/ProjectionStore.ts";
import { forkParked } from "../../serverActivation.ts";
import * as AgyBotProfileService from "./AgyBotProfileService.ts";
import * as AgyBudgetStore from "./AgyBudgetStore.ts";
import { classifyFailoverError } from "./failoverClassifier.ts";

/**
 * Tier-1 hooks invoked by `ProviderTurnStartService` without introducing any dependency
 * on Tier-2 runtime services (`AgyModelFailoverService`, `AgyBudgetWatchdog`, etc.).
 */
export const makeAgyTurnStartHooks = Effect.gen(function* () {
  const botServiceOpt = yield* Effect.serviceOption(BotService.BotService);
  const budgetStoreOpt = yield* Effect.serviceOption(AgyBudgetStore.AgyBudgetStore);
  const profileServiceOpt = yield* Effect.serviceOption(AgyBotProfileService.AgyBotProfileService);

  const checkPreTurnBudget = Effect.fnUntraced(function* (threadId: ThreadId) {
    const bots = Option.getOrUndefined(botServiceOpt);
    const budgets = Option.getOrUndefined(budgetStoreOpt);
    if (bots === undefined || budgets === undefined) {
      return { allowed: true as const, reason: null as string | null };
    }
    const bot = yield* bots.threadOwner(threadId).pipe(Effect.orElseSucceed(() => null));
    if (bot === null || bot.archivedAt !== null) {
      return { allowed: true as const, reason: null as string | null };
    }
    const decision = yield* budgets
      .checkPreTurnBudget(bot.id, threadId)
      .pipe(Effect.orElseSucceed(() => null));
    if (decision === null || decision.allowed) {
      return { allowed: true as const, reason: null as string | null };
    }
    return { allowed: false as const, reason: decision.reason };
  });

  const recordPreLaunchFailure = Effect.fnUntraced(function* (input: {
    readonly threadId: ThreadId;
    readonly modelSelection: ModelSelection;
    readonly failure: OrchestrationV2ProviderFailure;
  }) {
    const bots = Option.getOrUndefined(botServiceOpt);
    const profiles = Option.getOrUndefined(profileServiceOpt);
    if (bots === undefined || profiles === undefined) return;
    const trigger = classifyFailoverError({
      errorClass: input.failure.class,
      message: input.failure.message,
      code: input.failure.code,
    });
    if (trigger === null) return;
    const bot = yield* bots.threadOwner(input.threadId).pipe(Effect.orElseSucceed(() => null));
    if (bot === null || bot.archivedAt !== null) return;
    yield* profiles.recordModelCooldown(bot.id, input.modelSelection).pipe(Effect.ignore);
  });

  const resolveEffectiveRuntimeMode = Effect.fnUntraced(function* (thread: {
    readonly id: ThreadId;
    readonly runtimeMode: RuntimeMode;
  }): Effect.fn.Return<RuntimeMode> {
    const bots = Option.getOrUndefined(botServiceOpt);
    const profiles = Option.getOrUndefined(profileServiceOpt);
    if (bots === undefined || profiles === undefined) return thread.runtimeMode;
    const bot = yield* bots.threadOwner(thread.id).pipe(Effect.orElseSucceed(() => null));
    if (bot === null || bot.archivedAt !== null) return thread.runtimeMode;
    const profile = yield* profiles.getProfile(bot.id).pipe(Effect.orElseSucceed(() => null));
    if (profile === null) return thread.runtimeMode;
    const requiresTurnApproval =
      profile.autonomyPolicy.level === "supervised" ||
      profile.autonomyPolicy.requireApprovalFor.includes("shell") ||
      profile.autonomyPolicy.requireApprovalFor.includes("git_push");
    return requiresTurnApproval ? "approval-required" : thread.runtimeMode;
  });

  return { checkPreTurnBudget, recordPreLaunchFailure, resolveEffectiveRuntimeMode };
});

/**
 * Tier-1 guard for `UsageLimitRecoveryWorker` so it defers to `AgyModelFailoverService`
 * whenever an active bot thread has an in-flight/dispatched failover lease or an eligible
 * fallback model candidate matching the same failure classification, and yields immediately
 * once failover exhausts all candidates.
 */
export const makeUsageLimitFailoverGuard = Effect.fn("makeUsageLimitFailoverGuard")(function* (
  projections: ProjectionStore.ProjectionStoreV2["Service"],
  onFailoverYielded?: Effect.Effect<void>,
) {
  const botServiceOpt = yield* Effect.serviceOption(BotService.BotService);
  const profileServiceOpt = yield* Effect.serviceOption(AgyBotProfileService.AgyBotProfileService);

  if (onFailoverYielded !== undefined && Option.isSome(profileServiceOpt)) {
    const yieldedSub = yield* profileServiceOpt.value.subscribeFailoverYielded;
    yield* forkParked(
      Stream.fromSubscription(yieldedSub).pipe(
        Stream.runForEach(() => onFailoverYielded),
        Effect.ignoreCause,
      ),
    );
  }

  return Effect.fnUntraced(function* (threadId: ThreadId): Effect.fn.Return<boolean> {
    const bots = Option.getOrUndefined(botServiceOpt);
    const profiles = Option.getOrUndefined(profileServiceOpt);
    if (bots === undefined || profiles === undefined) return false;
    const bot = yield* bots.threadOwner(threadId).pipe(Effect.orElseSucceed(() => null));
    if (bot === null || bot.archivedAt !== null) return false;
    const shell = yield* projections
      .getThreadShell(threadId)
      .pipe(Effect.orElseSucceed(() => null));
    if (shell === null) return false;

    if (shell.latestRunId !== null) {
      const lease = yield* profiles.getFailoverRunState(threadId, shell.latestRunId);
      if (lease === "in_flight" || lease === "dispatched" || lease === "held") {
        return true;
      }
      if (lease === "yielded") {
        return false;
      }
    } else if (yield* profiles.hasInFlightFailoverOnThread(threadId)) {
      return true;
    }

    const trigger = classifyFailoverError({
      errorClass: shell.lastErrorClass,
      message: shell.lastError,
      code: shell.lastErrorCode,
    });
    if (trigger === null) return false;
    const currentKey = AgyBotProfileService.modelSelectionKey(shell.modelSelection);
    return yield* profiles
      .hasEligibleFallbackCandidate(bot.id, trigger, currentKey)
      .pipe(Effect.orElseSucceed(() => false));
  });
});
