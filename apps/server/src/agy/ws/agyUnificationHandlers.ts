import {
  AGY_BOTS_V2_WS_METHODS,
  AGY_WS_METHODS,
  type AgyBotEscalateToSwarmInput,
  AgyBotV2RequestError,
  type AgySwarmApplyLearningsInput,
  type AgySwarmDistillLearningsInput,
  AgySwarmRequestError,
  type BotId,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";

import type * as AgySwarmUnificationService from "../swarm/swarmUnification.ts";

const botRequestError = (message: string, botId?: BotId) =>
  new AgyBotV2RequestError({
    message,
    ...(botId === undefined ? {} : { botId }),
  });

const swarmRequestError = (message: string) => new AgySwarmRequestError({ message });

export function makeAgyUnificationHandlers(deps: {
  readonly unification: Option.Option<
    AgySwarmUnificationService.AgySwarmUnificationService["Service"]
  >;
}) {
  const { unification } = deps;

  return {
    [AGY_BOTS_V2_WS_METHODS.escalateToSwarm]: (input: AgyBotEscalateToSwarmInput) =>
      Option.isSome(unification)
        ? unification.value
            .escalateBotToSwarm(input)
            .pipe(Effect.mapError((error) => botRequestError(error.message, input.botId)))
        : Effect.fail(botRequestError("Swarm unification service is unavailable.", input.botId)),

    [AGY_WS_METHODS.swarmDistillLearnings]: (input: AgySwarmDistillLearningsInput) =>
      Option.isSome(unification)
        ? unification.value
            .distillLearnings(input)
            .pipe(Effect.mapError((error) => swarmRequestError(error.message)))
        : Effect.fail(swarmRequestError("Swarm unification service is unavailable.")),

    [AGY_WS_METHODS.swarmApplyLearnings]: (input: AgySwarmApplyLearningsInput) =>
      Option.isSome(unification)
        ? unification.value
            .applyLearnings(input)
            .pipe(Effect.mapError((error) => swarmRequestError(error.message)))
        : Effect.fail(swarmRequestError("Swarm unification service is unavailable.")),
  };
}
