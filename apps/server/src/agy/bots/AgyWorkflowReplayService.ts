import {
  PreviewTabId,
  ThreadId,
  type AgyWorkflowReplayInput,
  type AgyWorkflowReplayResult,
  type AgyWorkflowStep,
  type AgyWorkflowStepReplayResult,
} from "@t3tools/contracts";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

import * as BotStore from "../../bots/BotStore.ts";
import * as ServerBrowser from "../../preview/ServerBrowser.ts";
import * as AgyNeedsYouService from "../needsYou/AgyNeedsYouService.ts";
import * as AgyBotAuditService from "./AgyBotAuditService.ts";
import * as AgyBotProfileService from "./AgyBotProfileService.ts";
import * as AgyPlaybookVersionService from "./AgyPlaybookVersionService.ts";

export class AgyWorkflowReplayError extends Schema.TaggedError<AgyWorkflowReplayError>()(
  "AgyWorkflowReplayError",
  {
    operation: Schema.String,
    botId: Schema.optional(Schema.String),
    playbookSlug: Schema.optional(Schema.String),
    message: Schema.String,
    cause: Schema.optional(Schema.Defect()),
  },
) {}

const TEMPLATE_PARAM_PATTERN = /\{\{\s*([a-zA-Z_][a-zA-Z0-9_-]{0,63})\s*\}\}/g;

function findMissingWorkflowParameters(
  raw: string,
  parameters: Readonly<Record<string, string>>,
): ReadonlyArray<string> {
  const missing: Array<string> = [];
  for (const match of raw.matchAll(TEMPLATE_PARAM_PATTERN)) {
    const key = match[1];
    if (key !== undefined && !Object.hasOwn(parameters, key) && !missing.includes(key)) {
      missing.push(key);
    }
  }
  return missing;
}

function substituteWorkflowParameters(
  raw: string,
  parameters: Readonly<Record<string, string>>,
): string {
  return raw.replace(TEMPLATE_PARAM_PATTERN, (match, key: string) =>
    Object.hasOwn(parameters, key) ? parameters[key]! : match,
  );
}

function resolveStepValue(
  step: AgyWorkflowStep,
  parameters: Readonly<Record<string, string>>,
): string | undefined {
  if (step.parameterName !== undefined && Object.hasOwn(parameters, step.parameterName)) {
    return parameters[step.parameterName];
  }
  if (step.value === undefined) return undefined;
  return substituteWorkflowParameters(step.value, parameters);
}

export class AgyWorkflowReplayService extends Context.Service<
  AgyWorkflowReplayService,
  {
    readonly replay: (
      input: AgyWorkflowReplayInput,
    ) => Effect.Effect<AgyWorkflowReplayResult, AgyWorkflowReplayError>;
  }
>()("t3/agy/bots/AgyWorkflowReplayService") {}

const make = Effect.gen(function* () {
  const playbookVersions = yield* AgyPlaybookVersionService.AgyPlaybookVersionService;
  const botStore = yield* BotStore.BotStore;
  const audit = yield* AgyBotAuditService.AgyBotAuditService;
  const needsYou = yield* AgyNeedsYouService.AgyNeedsYouService;
  const random = yield* SecureRandom.SecureRandom;
  const browserOpt = yield* Effect.serviceOption(ServerBrowser.ServerBrowser);
  const profilesOpt = yield* Effect.serviceOption(AgyBotProfileService.AgyBotProfileService);
  const nextUuid = () => random.uuidV4().pipe(Effect.orDie);

  const replay: AgyWorkflowReplayService["Service"]["replay"] = Effect.fn(
    "AgyWorkflowReplayService.replay",
  )(function* (input: AgyWorkflowReplayInput) {
    const bot = yield* botStore.getBot(input.botId).pipe(
      Effect.mapError(
        (cause) =>
          new AgyWorkflowReplayError({
            operation: "loadBot",
            botId: input.botId,
            playbookSlug: input.playbookSlug,
            message: "Failed to load bot for workflow replay.",
            cause,
          }),
      ),
    );
    if (bot === null) {
      return yield* new AgyWorkflowReplayError({
        operation: "loadBot",
        botId: input.botId,
        playbookSlug: input.playbookSlug,
        message: "Bot not found.",
      });
    }
    if (bot.archivedAt !== null) {
      return yield* new AgyWorkflowReplayError({
        operation: "checkBotState",
        botId: input.botId,
        playbookSlug: input.playbookSlug,
        message: "Cannot replay a workflow for an archived bot.",
      });
    }
    if (Option.isSome(profilesOpt)) {
      const paused = yield* profilesOpt.value
        .isPaused(bot.id)
        .pipe(Effect.orElseSucceed(() => false));
      if (paused) {
        return yield* new AgyWorkflowReplayError({
          operation: "checkBotState",
          botId: input.botId,
          playbookSlug: input.playbookSlug,
          message: "Cannot replay a workflow while the bot is paused.",
        });
      }
    }

    const version = yield* playbookVersions
      .getVersion(input.botId, input.playbookSlug, input.version)
      .pipe(
        Effect.mapError(
          (cause) =>
            new AgyWorkflowReplayError({
              operation: "loadVersion",
              botId: input.botId,
              playbookSlug: input.playbookSlug,
              message: cause.message,
              cause,
            }),
        ),
      );

    const steps = version.steps;
    if (steps === null || steps.length === 0) {
      return yield* new AgyWorkflowReplayError({
        operation: "validateSteps",
        botId: input.botId,
        playbookSlug: input.playbookSlug,
        message: `Playbook "${input.playbookSlug}" v${version.version} has no recorded workflow steps.`,
      });
    }

    const browser = Option.getOrUndefined(browserOpt);
    if (browser?.executeWorkflowStep === undefined) {
      return yield* new AgyWorkflowReplayError({
        operation: "browserUnavailable",
        botId: input.botId,
        playbookSlug: input.playbookSlug,
        message: "ServerBrowser workflow execution is unavailable.",
      });
    }
    const executeStep = browser.executeWorkflowStep;

    const runId = `wf-replay:${yield* nextUuid()}`;
    const threadId = bot.mainThreadId ?? ThreadId.make(`workflow:${bot.id}`);
    const parameters = input.parameters ?? {};

    let startIndex = 0;
    if (input.resumeFromStepId !== undefined) {
      const foundIndex = steps.findIndex((step) => step.stepId === input.resumeFromStepId);
      if (foundIndex === -1) {
        return yield* new AgyWorkflowReplayError({
          operation: "resumeFromStepId",
          botId: input.botId,
          playbookSlug: input.playbookSlug,
          message: `Resume step "${input.resumeFromStepId}" was not found in playbook v${version.version}.`,
        });
      }
      startIndex = foundIndex;
    }

    for (let i = startIndex; i < steps.length; i += 1) {
      const step = steps[i]!;
      if (!step.enabled) continue;
      const missingInUrl = findMissingWorkflowParameters(step.url, parameters);
      const missingInValue =
        step.parameterName !== undefined && Object.hasOwn(parameters, step.parameterName)
          ? []
          : step.value !== undefined
            ? findMissingWorkflowParameters(step.value, parameters)
            : [];
      const missing = [...new Set([...missingInUrl, ...missingInValue])];
      if (missing.length > 0) {
        return yield* new AgyWorkflowReplayError({
          operation: "validateParameters",
          botId: input.botId,
          playbookSlug: input.playbookSlug,
          message: `Missing required workflow parameter(s) ${missing.map((k) => `"${k}"`).join(", ")} for step "${step.label}".`,
        });
      }
    }

    const auditRow = yield* audit
      .recordStart({
        botId: bot.id,
        threadId,
        runId,
        triggerKind: "workflow_replay",
        triggerLabel: `${version.title} (v${version.version})`,
      })
      .pipe(Effect.orElseSucceed(() => null));

    const stepResults: Array<AgyWorkflowStepReplayResult> = [];
    let completedSteps = 0;
    let currentTabId: string | undefined = input.previewTabId;

    // Mark already-completed steps before resumeFromStepId as skipped.
    for (let i = 0; i < startIndex; i += 1) {
      stepResults.push({
        stepId: steps[i]!.stepId,
        status: "skipped",
        durationMs: 0,
      });
    }

    let pendingAuthBarrier: {
      readonly step: AgyWorkflowStep;
      readonly resumeFromStepId: string | null;
      readonly tabId: string;
      readonly url: string;
      readonly reason: "login" | "2fa" | "captcha" | "oauth" | "manual_step";
      readonly instructions: string;
    } | null = null;
    let failedStep: { readonly stepId: string; readonly error: string } | null = null;

    // Acquire per-browserProfileId lock during active step execution, releasing BEFORE handing off to human auth.
    yield* needsYou.withBrowserProfileLock(
      bot.browserProfileId,
      Effect.gen(function* () {
        for (let i = startIndex; i < steps.length; i += 1) {
          const step = steps[i]!;
          if (!step.enabled) {
            stepResults.push({
              stepId: step.stepId,
              status: "skipped",
              durationMs: 0,
            });
            continue;
          }

          const stepStartMs = yield* Clock.currentTimeMillis;
          const resolvedUrl = substituteWorkflowParameters(step.url, parameters);
          const resolvedValue = resolveStepValue(step, parameters);

          const outcome = yield* executeStep({
            threadId,
            tabId: currentTabId,
            profileId: bot.browserProfileId,
            step,
            resolvedValue,
            resolvedUrl,
          });
          const stepEndMs = yield* Clock.currentTimeMillis;
          const durationMs = Math.max(0, stepEndMs - stepStartMs);

          if (outcome.status === "auth_barrier") {
            currentTabId = outcome.tabId;
            stepResults.push({
              stepId: step.stepId,
              status: "waiting_human_auth",
              durationMs,
            });
            // If an auth barrier appeared AFTER a non-navigate click/submit already fired, resume
            // from the next step rather than re-clicking or double-submitting.
            const resumeFromStepId =
              outcome.phase === "post" && step.action !== "navigate"
                ? (steps[i + 1]?.stepId ?? null)
                : step.stepId;
            pendingAuthBarrier = {
              step,
              resumeFromStepId,
              tabId: outcome.tabId,
              url: outcome.url,
              reason: outcome.reason,
              instructions: outcome.instructions,
            };
            break;
          }

          if (outcome.status === "failed") {
            if (outcome.tabId !== null) currentTabId = outcome.tabId;
            stepResults.push({
              stepId: step.stepId,
              status: "failed",
              durationMs,
              error: outcome.error,
            });
            failedStep = { stepId: step.stepId, error: outcome.error };
            break;
          }

          currentTabId = outcome.tabId;
          if (step.waitAfterMs !== undefined && step.waitAfterMs > 0) {
            yield* Effect.sleep(Duration.millis(step.waitAfterMs));
          }
          completedSteps += 1;
          stepResults.push({
            stepId: step.stepId,
            status: "passed",
            durationMs,
          });
        }
      }),
    );

    if (pendingAuthBarrier !== null) {
      const barrier = pendingAuthBarrier as {
        readonly step: AgyWorkflowStep;
        readonly resumeFromStepId: string | null;
        readonly tabId: string;
        readonly url: string;
        readonly reason: "login" | "2fa" | "captcha" | "oauth" | "manual_step";
        readonly instructions: string;
      };
      const handoff = yield* needsYou
        .requestHumanHandoff({
          botId: bot.id,
          threadId,
          previewTabId: PreviewTabId.make(barrier.tabId),
          browserProfileId: bot.browserProfileId,
          reason: barrier.reason,
          url: barrier.url,
          instructions: barrier.instructions,
          title: `Auth required for ${version.title}`,
          workflowResume:
            barrier.resumeFromStepId === null
              ? null
              : {
                  botId: bot.id,
                  playbookSlug: input.playbookSlug,
                  version: version.version,
                  resumeFromStepId: barrier.resumeFromStepId,
                  parameters,
                  previewTabId: PreviewTabId.make(barrier.tabId),
                },
        })
        .pipe(
          Effect.mapError(
            (cause) =>
              new AgyWorkflowReplayError({
                operation: "requestHumanHandoff",
                botId: bot.id,
                playbookSlug: input.playbookSlug,
                message: cause.message,
                cause,
              }),
          ),
        );

      if (auditRow !== null) {
        yield* audit
          .recordUpdate(auditRow.id, {
            status: "paused",
            summary: `Waiting for human auth at step "${barrier.step.label}".`,
          })
          .pipe(Effect.ignore);
      }

      return {
        runId,
        status: "waiting_human_auth",
        completedSteps,
        totalSteps: steps.length,
        authHandoffId: handoff.handoffId,
        stepResults,
      } satisfies AgyWorkflowReplayResult;
    }

    if (failedStep !== null) {
      const failure = failedStep as { readonly stepId: string; readonly error: string };
      if (auditRow !== null) {
        yield* audit
          .recordFinish(auditRow.id, {
            status: "failed",
            error: failure.error,
            summary: `Failed at step ${failure.stepId}`,
          })
          .pipe(Effect.ignore);
      }
      return {
        runId,
        status: "failed",
        completedSteps,
        totalSteps: steps.length,
        failedStepId: failure.stepId,
        error: failure.error,
        stepResults,
      } satisfies AgyWorkflowReplayResult;
    }

    if (auditRow !== null) {
      yield* audit
        .recordFinish(auditRow.id, {
          status: "completed",
          summary: `Completed ${completedSteps}/${steps.length} workflow steps.`,
        })
        .pipe(Effect.ignore);
    }

    return {
      runId,
      status: "completed",
      completedSteps,
      totalSteps: steps.length,
      stepResults,
    } satisfies AgyWorkflowReplayResult;
  });

  // Wire automatic workflow step resume when a human finishes an auth handoff in Needs You.
  yield* needsYou.registerWorkflowResumeHandler((meta) =>
    replay({
      botId: meta.botId,
      playbookSlug: meta.playbookSlug,
      version: meta.version,
      parameters: meta.parameters,
      resumeFromStepId: meta.resumeFromStepId,
      ...(meta.previewTabId === null ? {} : { previewTabId: meta.previewTabId }),
    }).pipe(Effect.asVoid, Effect.ignoreCause),
  );

  return AgyWorkflowReplayService.of({ replay });
});

export const layer = Layer.effect(AgyWorkflowReplayService, make);
