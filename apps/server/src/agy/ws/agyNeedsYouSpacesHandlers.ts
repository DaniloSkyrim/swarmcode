import {
  AGY_BOTS_V2_WS_METHODS,
  AgyBotV2RequestError,
  type AgyBotAuditListInput,
  type AgyBotRunControlInput,
  type AgyBotTriggerDeleteInput,
  type AgyBotTriggerRunNowInput,
  type AgyBotTriggerUpsertInput,
  type AgyBotTriggersListInput,
  type AgyNeedsYouDelta,
  type AgyNeedsYouItemActionInput,
  type AgyNeedsYouResolveInput,
  type AgyNeedsYouSnoozeInput,
  type AgyNeedsYouSubscribeInput,
  type AgyPlaybookRollbackInput,
  type AgyPlaybookSaveVersionInput,
  type AgyPlaybookVersionsListInput,
  type AgySpaceDeleteArtifactInput,
  type AgySpaceDeleteInput,
  type AgySpaceGetInput,
  type AgySpaceReadArtifactInput,
  type AgySpaceUpsertInput,
  type AgySpaceWriteArtifactInput,
  type AgySpacesListInput,
  type AgyWorkflowReplayInput,
  type AgyWorkflowUpdateStepsInput,
  type BotId,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Stream from "effect/Stream";

import type * as BotStore from "../../bots/BotStore.ts";
import type * as AgyBotAuditService from "../bots/AgyBotAuditService.ts";
import type * as AgyBotRunControlService from "../bots/AgyBotRunControlService.ts";
import type * as AgyBotTriggerEngine from "../bots/AgyBotTriggerEngine.ts";
import type * as AgyPlaybookVersionService from "../bots/AgyPlaybookVersionService.ts";
import type * as AgyWorkflowReplayService from "../bots/AgyWorkflowReplayService.ts";
import type * as AgyNeedsYouService from "../needsYou/AgyNeedsYouService.ts";
import type * as AgySpaceService from "../spaces/AgySpaceService.ts";

const requestError = (message: string, botId?: BotId) =>
  new AgyBotV2RequestError({
    message,
    ...(botId === undefined ? {} : { botId }),
  });

const EMPTY_NEEDS_YOU_DELTA: AgyNeedsYouDelta = {
  seq: 0,
  fullSnapshot: true,
  upserts: [],
  removedIds: [],
  openCount: 0,
  criticalCount: 0,
};

export function makeAgyNeedsYouSpacesHandlers(deps: {
  readonly botStore: BotStore.BotStore["Service"];
  readonly playbookVersions: Option.Option<
    AgyPlaybookVersionService.AgyPlaybookVersionService["Service"]
  >;
  readonly triggers: Option.Option<AgyBotTriggerEngine.AgyBotTriggerEngine["Service"]>;
  readonly audit: Option.Option<AgyBotAuditService.AgyBotAuditService["Service"]>;
  readonly runControl: Option.Option<AgyBotRunControlService.AgyBotRunControlService["Service"]>;
  readonly workflowReplay: Option.Option<
    AgyWorkflowReplayService.AgyWorkflowReplayService["Service"]
  >;
  readonly needsYou: Option.Option<AgyNeedsYouService.AgyNeedsYouService["Service"]>;
  readonly spaces: Option.Option<AgySpaceService.AgySpaceService["Service"]>;
}) {
  const {
    botStore,
    playbookVersions,
    triggers,
    audit,
    runControl,
    workflowReplay,
    needsYou,
    spaces,
  } = deps;

  const requireService = <S>(opt: Option.Option<S>, label: string, botId?: BotId) =>
    Effect.fromOption(opt).pipe(
      Effect.mapError(() => requestError(`${label} is unavailable.`, botId)),
    );

  const requireBot = Effect.fn("AgyNeedsYouSpacesHandlers.requireBot")(function* (botId: BotId) {
    const bot = yield* botStore
      .getBot(botId)
      .pipe(Effect.mapError(() => requestError("Failed to load bot.", botId)));
    if (bot === null) {
      return yield* requestError("Bot not found.", botId);
    }
    return bot;
  });

  return {
    [AGY_BOTS_V2_WS_METHODS.playbooksVersions]: Effect.fn(
      "AgyNeedsYouSpacesHandlers.playbooksVersions",
    )(function* (input: AgyPlaybookVersionsListInput) {
      yield* requireBot(input.botId);
      const service = yield* requireService(
        playbookVersions,
        "Playbook version service",
        input.botId,
      );
      return yield* service
        .versions(input)
        .pipe(Effect.mapError((error) => requestError(error.message, input.botId)));
    }),

    [AGY_BOTS_V2_WS_METHODS.playbooksSaveVersion]: Effect.fn(
      "AgyNeedsYouSpacesHandlers.playbooksSaveVersion",
    )(function* (input: AgyPlaybookSaveVersionInput) {
      yield* requireBot(input.botId);
      const service = yield* requireService(
        playbookVersions,
        "Playbook version service",
        input.botId,
      );
      return yield* service
        .saveVersion(input)
        .pipe(Effect.mapError((error) => requestError(error.message, input.botId)));
    }),

    [AGY_BOTS_V2_WS_METHODS.playbooksRollback]: Effect.fn(
      "AgyNeedsYouSpacesHandlers.playbooksRollback",
    )(function* (input: AgyPlaybookRollbackInput) {
      yield* requireBot(input.botId);
      const service = yield* requireService(
        playbookVersions,
        "Playbook version service",
        input.botId,
      );
      return yield* service
        .rollback(input)
        .pipe(Effect.mapError((error) => requestError(error.message, input.botId)));
    }),

    [AGY_BOTS_V2_WS_METHODS.triggersList]: Effect.fn("AgyNeedsYouSpacesHandlers.triggersList")(
      function* (input: AgyBotTriggersListInput) {
        if (input.botId !== undefined) yield* requireBot(input.botId);
        const service = yield* requireService(triggers, "Bot trigger engine", input.botId);
        return yield* service
          .list(input)
          .pipe(Effect.mapError((error) => requestError(error.message, input.botId)));
      },
    ),

    [AGY_BOTS_V2_WS_METHODS.triggersUpsert]: Effect.fn("AgyNeedsYouSpacesHandlers.triggersUpsert")(
      function* (input: AgyBotTriggerUpsertInput) {
        yield* requireBot(input.botId);
        const service = yield* requireService(triggers, "Bot trigger engine", input.botId);
        return yield* service
          .upsert(input)
          .pipe(Effect.mapError((error) => requestError(error.message, input.botId)));
      },
    ),

    [AGY_BOTS_V2_WS_METHODS.triggersDelete]: Effect.fn("AgyNeedsYouSpacesHandlers.triggersDelete")(
      function* (input: AgyBotTriggerDeleteInput) {
        yield* requireBot(input.botId);
        const service = yield* requireService(triggers, "Bot trigger engine", input.botId);
        return yield* service
          .delete(input)
          .pipe(Effect.mapError((error) => requestError(error.message, input.botId)));
      },
    ),

    [AGY_BOTS_V2_WS_METHODS.triggersRunNow]: Effect.fn("AgyNeedsYouSpacesHandlers.triggersRunNow")(
      function* (input: AgyBotTriggerRunNowInput) {
        yield* requireBot(input.botId);
        const service = yield* requireService(triggers, "Bot trigger engine", input.botId);
        return yield* service
          .runNow(input)
          .pipe(Effect.mapError((error) => requestError(error.message, input.botId)));
      },
    ),

    [AGY_BOTS_V2_WS_METHODS.auditList]: Effect.fn("AgyNeedsYouSpacesHandlers.auditList")(function* (
      input: AgyBotAuditListInput,
    ) {
      yield* requireBot(input.botId);
      const service = yield* requireService(audit, "Bot audit service", input.botId);
      return yield* service
        .list(input)
        .pipe(Effect.mapError((error) => requestError(error.message, input.botId)));
    }),

    [AGY_BOTS_V2_WS_METHODS.runControl]: Effect.fn("AgyNeedsYouSpacesHandlers.runControl")(
      function* (input: AgyBotRunControlInput) {
        yield* requireBot(input.botId);
        const service = yield* requireService(runControl, "Bot run control service", input.botId);
        return yield* service
          .control(input)
          .pipe(Effect.mapError((error) => requestError(error.message, input.botId)));
      },
    ),

    [AGY_BOTS_V2_WS_METHODS.workflowUpdateSteps]: Effect.fn(
      "AgyNeedsYouSpacesHandlers.workflowUpdateSteps",
    )(function* (input: AgyWorkflowUpdateStepsInput) {
      yield* requireBot(input.botId);
      const service = yield* requireService(
        playbookVersions,
        "Playbook version service",
        input.botId,
      );
      return yield* service
        .updateSteps(input)
        .pipe(Effect.mapError((error) => requestError(error.message, input.botId)));
    }),

    [AGY_BOTS_V2_WS_METHODS.workflowReplay]: Effect.fn("AgyNeedsYouSpacesHandlers.workflowReplay")(
      function* (input: AgyWorkflowReplayInput) {
        yield* requireBot(input.botId);
        const service = yield* requireService(
          workflowReplay,
          "Workflow replay service",
          input.botId,
        );
        return yield* service
          .replay(input)
          .pipe(Effect.mapError((error) => requestError(error.message, input.botId)));
      },
    ),

    [AGY_BOTS_V2_WS_METHODS.needsYouSubscribe]: (input: AgyNeedsYouSubscribeInput) =>
      Option.match(needsYou, {
        onNone: () => Stream.succeed(EMPTY_NEEDS_YOU_DELTA),
        onSome: (service) => service.streamDeltas(input),
      }),

    [AGY_BOTS_V2_WS_METHODS.needsYouResolve]: Effect.fn(
      "AgyNeedsYouSpacesHandlers.needsYouResolve",
    )(function* (input: AgyNeedsYouResolveInput) {
      const service = yield* requireService(needsYou, "Needs You service");
      return yield* service
        .resolve(input)
        .pipe(Effect.mapError((error) => requestError(error.message)));
    }),

    [AGY_BOTS_V2_WS_METHODS.needsYouSnooze]: Effect.fn("AgyNeedsYouSpacesHandlers.needsYouSnooze")(
      function* (input: AgyNeedsYouSnoozeInput) {
        const service = yield* requireService(needsYou, "Needs You service");
        return yield* service
          .snooze(input)
          .pipe(Effect.mapError((error) => requestError(error.message)));
      },
    ),

    [AGY_BOTS_V2_WS_METHODS.needsYouUnsnooze]: Effect.fn(
      "AgyNeedsYouSpacesHandlers.needsYouUnsnooze",
    )(function* (input: AgyNeedsYouItemActionInput) {
      const service = yield* requireService(needsYou, "Needs You service");
      return yield* service
        .unsnooze(input)
        .pipe(Effect.mapError((error) => requestError(error.message)));
    }),

    [AGY_BOTS_V2_WS_METHODS.needsYouDismiss]: Effect.fn(
      "AgyNeedsYouSpacesHandlers.needsYouDismiss",
    )(function* (input: AgyNeedsYouItemActionInput) {
      const service = yield* requireService(needsYou, "Needs You service");
      return yield* service
        .dismiss(input)
        .pipe(Effect.mapError((error) => requestError(error.message)));
    }),

    [AGY_BOTS_V2_WS_METHODS.needsYouReopen]: Effect.fn("AgyNeedsYouSpacesHandlers.needsYouReopen")(
      function* (input: AgyNeedsYouItemActionInput) {
        const service = yield* requireService(needsYou, "Needs You service");
        return yield* service
          .reopen(input)
          .pipe(Effect.mapError((error) => requestError(error.message)));
      },
    ),

    [AGY_BOTS_V2_WS_METHODS.spacesList]: Effect.fn("AgyNeedsYouSpacesHandlers.spacesList")(
      function* (input: AgySpacesListInput) {
        const service = yield* requireService(spaces, "Shared spaces service");
        return yield* service
          .list(input)
          .pipe(Effect.mapError((error) => requestError(error.message)));
      },
    ),

    [AGY_BOTS_V2_WS_METHODS.spacesGet]: Effect.fn("AgyNeedsYouSpacesHandlers.spacesGet")(function* (
      input: AgySpaceGetInput,
    ) {
      const service = yield* requireService(spaces, "Shared spaces service");
      return yield* service
        .get(input.spaceId)
        .pipe(Effect.mapError((error) => requestError(error.message)));
    }),

    [AGY_BOTS_V2_WS_METHODS.spacesReadArtifact]: Effect.fn(
      "AgyNeedsYouSpacesHandlers.spacesReadArtifact",
    )(function* (input: AgySpaceReadArtifactInput) {
      const service = yield* requireService(spaces, "Shared spaces service");
      return yield* service
        .readArtifact(input)
        .pipe(Effect.mapError((error) => requestError(error.message)));
    }),

    [AGY_BOTS_V2_WS_METHODS.spacesUpsert]: Effect.fn("AgyNeedsYouSpacesHandlers.spacesUpsert")(
      function* (input: AgySpaceUpsertInput) {
        const service = yield* requireService(spaces, "Shared spaces service");
        return yield* service
          .upsert(input)
          .pipe(Effect.mapError((error) => requestError(error.message)));
      },
    ),

    [AGY_BOTS_V2_WS_METHODS.spacesDelete]: Effect.fn("AgyNeedsYouSpacesHandlers.spacesDelete")(
      function* (input: AgySpaceDeleteInput) {
        const service = yield* requireService(spaces, "Shared spaces service");
        return yield* service
          .delete(input)
          .pipe(Effect.mapError((error) => requestError(error.message)));
      },
    ),

    [AGY_BOTS_V2_WS_METHODS.spacesWriteArtifact]: Effect.fn(
      "AgyNeedsYouSpacesHandlers.spacesWriteArtifact",
    )(function* (input: AgySpaceWriteArtifactInput) {
      const service = yield* requireService(spaces, "Shared spaces service");
      return yield* service
        .writeArtifact(input)
        .pipe(Effect.mapError((error) => requestError(error.message)));
    }),

    [AGY_BOTS_V2_WS_METHODS.spacesDeleteArtifact]: Effect.fn(
      "AgyNeedsYouSpacesHandlers.spacesDeleteArtifact",
    )(function* (input: AgySpaceDeleteArtifactInput) {
      const service = yield* requireService(spaces, "Shared spaces service");
      return yield* service
        .deleteArtifact(input)
        .pipe(Effect.mapError((error) => requestError(error.message)));
    }),
  };
}
