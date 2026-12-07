import {
  AGY_WS_METHODS,
  type AgySwarmChannelInput,
  type AgySwarmLandBatchInput,
  type AgySwarmLandInput,
  type AgySwarmMutateDagInput,
  type AgySwarmPauseInput,
  type AgySwarmRedirectInput,
  AgySwarmRequestError,
  type AgySwarmResumeInput,
  type AgySwarmSetModelInput,
  type AgySwarmSnapshotInput,
  type AgySwarmUpdateBudgetsInput,
  type AgySwarmWorktreeDiffInput,
  type AgySwarmWorktreePreviewInput,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";

import type * as AgySwarm from "../swarm/AgySwarm.ts";

export function makeAgySwarmV2Handlers(deps: {
  readonly agySwarm: Option.Option<AgySwarm.AgySwarmShape>;
}) {
  const { agySwarm } = deps;

  const toRequestError = (error: AgySwarm.AgySwarmError) =>
    new AgySwarmRequestError({ message: error.message });

  const requireSwarm = <A>(
    run: (service: AgySwarm.AgySwarmShape) => Effect.Effect<A, AgySwarm.AgySwarmError>,
  ): Effect.Effect<A, AgySwarmRequestError> =>
    Option.isSome(agySwarm)
      ? run(agySwarm.value).pipe(Effect.mapError(toRequestError))
      : Effect.fail(new AgySwarmRequestError({ message: "Swarm service is unavailable." }));

  return {
    [AGY_WS_METHODS.swarmSnapshot]: (input: AgySwarmSnapshotInput) =>
      Option.isSome(agySwarm)
        ? agySwarm.value.getFullSnapshot(input.threadId)
        : Effect.succeed(null),

    [AGY_WS_METHODS.swarmSetModel]: (input: AgySwarmSetModelInput) =>
      requireSwarm((service) =>
        service
          .userSetModel(input.threadId, {
            name: input.name,
            model: input.model,
            ...(input.reasoningEffort === undefined
              ? {}
              : { reasoningEffort: input.reasoningEffort }),
            ...(input.resume === undefined ? {} : { resume: input.resume }),
            ...(input.stopIfWorking === undefined ? {} : { stopIfWorking: input.stopIfWorking }),
          })
          .pipe(Effect.map((message) => ({ message }))),
      ),

    [AGY_WS_METHODS.swarmPause]: (input: AgySwarmPauseInput) =>
      requireSwarm((service) =>
        service
          .userPause(input.threadId, {
            ...(input.name === undefined ? {} : { name: input.name }),
            ...(input.reason === undefined ? {} : { reason: input.reason }),
          })
          .pipe(Effect.map((message) => ({ message }))),
      ),

    [AGY_WS_METHODS.swarmResume]: (input: AgySwarmResumeInput) =>
      requireSwarm((service) =>
        service
          .userResume(input.threadId, {
            ...(input.name === undefined ? {} : { name: input.name }),
            ...(input.message === undefined ? {} : { message: input.message }),
          })
          .pipe(Effect.map((message) => ({ message }))),
      ),

    [AGY_WS_METHODS.swarmRedirect]: (input: AgySwarmRedirectInput) =>
      requireSwarm((service) =>
        service
          .userRedirect(input.threadId, {
            name: input.name,
            instruction: input.instruction,
            ...(input.channel === undefined ? {} : { channel: input.channel }),
          })
          .pipe(Effect.map((message) => ({ message }))),
      ),

    [AGY_WS_METHODS.swarmLand]: (input: AgySwarmLandInput) =>
      requireSwarm((service) =>
        service.userLand(input.threadId, {
          name: input.name,
          ...(input.strategy === undefined ? {} : { strategy: input.strategy }),
          ...(input.killAfter === undefined ? {} : { killAfter: input.killAfter }),
        }),
      ),

    [AGY_WS_METHODS.swarmLandBatch]: (input: AgySwarmLandBatchInput) =>
      requireSwarm((service) =>
        service.userLandBatch(input.threadId, {
          names: input.names,
          ...(input.strategy === undefined ? {} : { strategy: input.strategy }),
          ...(input.killAfter === undefined ? {} : { killAfter: input.killAfter }),
          ...(input.stopOnConflict === undefined ? {} : { stopOnConflict: input.stopOnConflict }),
        }),
      ),

    [AGY_WS_METHODS.swarmWorktreePreview]: (input: AgySwarmWorktreePreviewInput) =>
      requireSwarm((service) =>
        service.userWorktreePreview(input.threadId, {
          ...(input.names === undefined ? {} : { names: input.names }),
          ...(input.strategy === undefined ? {} : { strategy: input.strategy }),
        }),
      ),

    [AGY_WS_METHODS.swarmWorktreeDiff]: (input: AgySwarmWorktreeDiffInput) =>
      requireSwarm((service) =>
        service.userWorktreeDiff(input.threadId, {
          name: input.name,
          ...(input.maxBytes === undefined ? {} : { maxBytes: input.maxBytes }),
        }),
      ),

    [AGY_WS_METHODS.swarmMutateDag]: (input: AgySwarmMutateDagInput) =>
      requireSwarm((service) => service.userMutateDag(input.threadId, input.mutation)),

    [AGY_WS_METHODS.swarmUpdateBudgets]: (input: AgySwarmUpdateBudgetsInput) =>
      requireSwarm((service) =>
        service
          .userUpdateBudgets(input.threadId, {
            ...(input.swarm === undefined ? {} : { swarm: input.swarm }),
            ...(input.defaultWorker === undefined ? {} : { defaultWorker: input.defaultWorker }),
            ...(input.memberBudgets === undefined ? {} : { memberBudgets: input.memberBudgets }),
            ...(input.resetExceeded === undefined ? {} : { resetExceeded: input.resetExceeded }),
          })
          .pipe(Effect.map((message) => ({ message }))),
      ),

    [AGY_WS_METHODS.swarmChannel]: (input: AgySwarmChannelInput) =>
      requireSwarm((service) =>
        service
          .userChannel(input.threadId, {
            op: input.op,
            channel: input.channel,
            ...(input.topic === undefined ? {} : { topic: input.topic }),
          })
          .pipe(Effect.map((message) => ({ message }))),
      ),
  };
}
