import {
  CommandId,
  MessageId,
  type AgyBotRunControlInput,
  type AgyBotRunControlResult,
  type ThreadId,
} from "@t3tools/contracts";
import * as Context from "effect/Context";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

import * as BotStore from "../../bots/BotStore.ts";
import * as ProjectionStore from "../../orchestration-v2/ProjectionStore.ts";
import * as ThreadManagementService from "../../orchestration-v2/ThreadManagementService.ts";
import * as AgyBotAuditService from "./AgyBotAuditService.ts";
import * as AgyBotPresenceService from "./AgyBotPresenceService.ts";
import * as AgyBotProfileService from "./AgyBotProfileService.ts";

export class AgyBotRunControlError extends Schema.TaggedError<AgyBotRunControlError>()(
  "AgyBotRunControlError",
  {
    operation: Schema.String,
    botId: Schema.optional(Schema.String),
    message: Schema.String,
    cause: Schema.optional(Schema.Defect()),
  },
) {}

export class AgyBotRunControlService extends Context.Service<
  AgyBotRunControlService,
  {
    readonly control: (
      input: AgyBotRunControlInput,
    ) => Effect.Effect<AgyBotRunControlResult, AgyBotRunControlError>;
  }
>()("t3/agy/bots/AgyBotRunControlService") {}

const make = Effect.gen(function* () {
  const botStore = yield* BotStore.BotStore;
  const profiles = yield* AgyBotProfileService.AgyBotProfileService;
  const audit = yield* AgyBotAuditService.AgyBotAuditService;
  const projections = yield* ProjectionStore.ProjectionStoreV2;
  const threadManagement = yield* ThreadManagementService.ThreadManagementService;
  const random = yield* SecureRandom.SecureRandom;
  const presenceOpt = yield* Effect.serviceOption(AgyBotPresenceService.AgyBotPresenceService);
  const nextUuid = () => random.uuidV4().pipe(Effect.orDie);

  const refreshPresence = (botId: AgyBotRunControlInput["botId"], clearBlocked: boolean) =>
    Option.match(presenceOpt, {
      onNone: () => Effect.void,
      onSome: (presence) =>
        clearBlocked
          ? presence.setBlockedReason(botId, null).pipe(Effect.ignore)
          : presence.refreshBot(botId).pipe(Effect.ignore),
    });

  const control = Effect.fn("AgyBotRunControlService.control")(function* (
    input: AgyBotRunControlInput,
  ) {
    const bot = yield* botStore.getBot(input.botId).pipe(
      Effect.mapError(
        (cause) =>
          new AgyBotRunControlError({
            operation: input.action,
            botId: input.botId,
            message: "Failed to load bot.",
            cause,
          }),
      ),
    );
    if (bot === null) {
      return yield* new AgyBotRunControlError({
        operation: input.action,
        botId: input.botId,
        message: "Bot not found.",
      });
    }
    if (bot.archivedAt !== null) {
      return yield* new AgyBotRunControlError({
        operation: input.action,
        botId: input.botId,
        message: "Archived bots cannot be controlled until unarchived.",
      });
    }

    const targetThreadId: ThreadId | null = input.threadId ?? bot.mainThreadId;
    const shell =
      targetThreadId === null
        ? null
        : yield* projections.getThreadShell(targetThreadId).pipe(Effect.orElseSucceed(() => null));

    if (input.action === "pause") {
      yield* profiles.setPaused(bot.id, true).pipe(
        Effect.mapError(
          (cause) =>
            new AgyBotRunControlError({
              operation: "pause",
              botId: bot.id,
              message: "Failed to persist paused state.",
              cause,
            }),
        ),
      );

      let interruptedRun = false;
      let dispatchedCommandId: CommandId | null = null;
      if (targetThreadId !== null && shell !== null && shell.activeRunId !== null) {
        const commandId = CommandId.make(`agy-run-pause:${yield* nextUuid()}`);
        yield* threadManagement
          .dispatch({
            type: "run.interrupt",
            commandId,
            threadId: targetThreadId,
            runId: shell.activeRunId,
            reason: "Paused by user via bot run control.",
            holdQueue: true,
          })
          .pipe(
            Effect.mapError(
              (cause) =>
                new AgyBotRunControlError({
                  operation: "pause.interrupt",
                  botId: bot.id,
                  message: "Failed to interrupt active run.",
                  cause,
                }),
            ),
          );
        interruptedRun = true;
        dispatchedCommandId = commandId;

        const runningAudit = yield* audit
          .findByRunId(shell.activeRunId)
          .pipe(Effect.orElseSucceed(() => null));
        if (runningAudit !== null && runningAudit.status === "running") {
          yield* audit.recordUpdate(runningAudit.id, { status: "paused" }).pipe(Effect.ignore);
        }
      }

      yield* refreshPresence(bot.id, false);
      return {
        botId: bot.id,
        action: "pause",
        paused: true,
        threadId: targetThreadId,
        interruptedRun,
        dispatchedCommandId,
      } satisfies AgyBotRunControlResult;
    }

    if (input.action === "resume") {
      yield* profiles.setPaused(bot.id, false).pipe(
        Effect.mapError(
          (cause) =>
            new AgyBotRunControlError({
              operation: "resume",
              botId: bot.id,
              message: "Failed to clear paused state.",
              cause,
            }),
        ),
      );

      let dispatchedCommandId: CommandId | null = null;
      if (targetThreadId !== null) {
        if (input.instruction !== undefined) {
          const commandId = CommandId.make(`agy-run-resume:${yield* nextUuid()}`);
          const messageId = MessageId.make(`msg:${yield* nextUuid()}`);
          const dispatchMode =
            shell !== null && shell.activeRunId !== null
              ? ({ type: "queue_after_active" } as const)
              : ({ type: "start_immediately" } as const);
          yield* threadManagement
            .dispatch({
              type: "message.dispatch",
              commandId,
              threadId: targetThreadId,
              messageId,
              text: input.instruction,
              attachments: [],
              dispatchMode,
              createdBy: "user",
              creationSource: "server",
            })
            .pipe(
              Effect.mapError(
                (cause) =>
                  new AgyBotRunControlError({
                    operation: "resume.dispatch",
                    botId: bot.id,
                    message: "Failed to dispatch resume instruction.",
                    cause,
                  }),
              ),
            );
          dispatchedCommandId = commandId;
          yield* audit
            .recordStart({
              botId: bot.id,
              threadId: targetThreadId,
              triggerKind: "manual",
              triggerLabel: "Resumed with instruction",
              modelUsed:
                shell !== null
                  ? `${shell.modelSelection.instanceId}/${shell.modelSelection.model}`
                  : null,
            })
            .pipe(Effect.ignore);
        } else {
          const commandId = CommandId.make(`agy-queue-resume:${yield* nextUuid()}`);
          yield* threadManagement
            .dispatch({
              type: "queue.resume",
              commandId,
              threadId: targetThreadId,
            })
            .pipe(Effect.ignore);
          dispatchedCommandId = commandId;
        }
      }

      yield* refreshPresence(bot.id, true);
      return {
        botId: bot.id,
        action: "resume",
        paused: false,
        threadId: targetThreadId,
        interruptedRun: false,
        dispatchedCommandId,
      } satisfies AgyBotRunControlResult;
    }

    // redirect
    if (input.instruction === undefined || input.instruction.trim().length === 0) {
      return yield* new AgyBotRunControlError({
        operation: "redirect",
        botId: bot.id,
        message: "A corrective instruction is required to redirect a bot.",
      });
    }
    if (targetThreadId === null) {
      return yield* new AgyBotRunControlError({
        operation: "redirect",
        botId: bot.id,
        message: "Bot has no main thread to redirect.",
      });
    }

    yield* profiles.setPaused(bot.id, false).pipe(
      Effect.mapError(
        (cause) =>
          new AgyBotRunControlError({
            operation: "redirect",
            botId: bot.id,
            message: "Failed to clear paused state before redirect.",
            cause,
          }),
      ),
    );

    let interruptedRun = false;
    if (shell !== null && shell.activeRunId !== null) {
      const stopCmdId = CommandId.make(`agy-run-redirect-stop:${yield* nextUuid()}`);
      yield* threadManagement
        .dispatch({
          type: "run.interrupt",
          commandId: stopCmdId,
          threadId: targetThreadId,
          runId: shell.activeRunId,
          reason: "Redirected by user.",
        })
        .pipe(Effect.ignore);
      interruptedRun = true;

      const runningAudit = yield* audit
        .findByRunId(shell.activeRunId)
        .pipe(Effect.orElseSucceed(() => null));
      if (runningAudit !== null && runningAudit.status === "running") {
        yield* audit
          .recordFinish(runningAudit.id, {
            status: "cancelled",
            summary: "Interrupted for user redirect.",
          })
          .pipe(Effect.ignore);
      }
    }

    const latestShell = yield* projections
      .getThreadShell(targetThreadId)
      .pipe(Effect.orElseSucceed(() => shell));
    const commandId = CommandId.make(`agy-run-redirect:${yield* nextUuid()}`);
    const messageId = MessageId.make(`msg:${yield* nextUuid()}`);
    const dispatchMode =
      latestShell !== null && latestShell.activeRunId !== null
        ? ({ type: "restart_active", targetRunId: latestShell.activeRunId } as const)
        : ({ type: "start_immediately" } as const);

    yield* threadManagement
      .dispatch({
        type: "message.dispatch",
        commandId,
        threadId: targetThreadId,
        messageId,
        text: input.instruction,
        attachments: [],
        dispatchMode,
        createdBy: "user",
        creationSource: "server",
      })
      .pipe(
        Effect.mapError(
          (cause) =>
            new AgyBotRunControlError({
              operation: "redirect.dispatch",
              botId: bot.id,
              message: "Failed to dispatch redirect instruction.",
              cause,
            }),
        ),
      );

    yield* audit
      .recordStart({
        botId: bot.id,
        threadId: targetThreadId,
        triggerKind: "redirect",
        triggerLabel: "Redirected by user",
        modelUsed:
          latestShell !== null
            ? `${latestShell.modelSelection.instanceId}/${latestShell.modelSelection.model}`
            : null,
        summary: input.instruction.slice(0, 240),
      })
      .pipe(Effect.ignore);

    yield* refreshPresence(bot.id, true);
    return {
      botId: bot.id,
      action: "redirect",
      paused: false,
      threadId: targetThreadId,
      interruptedRun,
      dispatchedCommandId: commandId,
    } satisfies AgyBotRunControlResult;
  });

  return AgyBotRunControlService.of({ control });
});

export const layer = Layer.effect(AgyBotRunControlService, make);
