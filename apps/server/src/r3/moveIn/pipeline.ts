import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as References from "effect/References";

import * as ServerSecretStore from "../../auth/ServerSecretStore.ts";
import * as BotDatabase from "../../bots/BotDatabase.ts";
import * as ServerConfig from "../../config.ts";
import * as RuntimeLayer from "../../orchestration-v2/runtimeLayer.ts";
import * as SqlitePersistence from "../../persistence/Sqlite.ts";
import * as ManagedPolicy from "../../policy/ManagedPolicy.ts";
import * as ProjectEnrichmentService from "../../project/ProjectEnrichmentService.ts";
import * as ProjectFaviconResolver from "../../project/ProjectFaviconResolver.ts";
import * as RepositoryIdentityResolver from "../../project/RepositoryIdentityResolver.ts";
import * as T3ProjectFileLoader from "../../project/T3ProjectFileLoader.ts";
import * as ServerSettings from "../../serverSettings.ts";
import * as WorkspacePaths from "../../workspace/WorkspacePaths.ts";
import { applyMoveIn } from "./apply.ts";
import type { EnvMap } from "./envIds.ts";
import { type MoveInPlan, planMoveIn } from "./plan.ts";
import type { R3Source } from "./source.ts";
import { readTargetState } from "./target.ts";

/** The target's own write path, built only after this process owns its home. */
const targetLayer = RuntimeLayer.layerProjectService.pipe(
  Layer.provideMerge(RuntimeLayer.layerEventSink),
  Layer.provideMerge(ProjectEnrichmentService.layer),
  Layer.provideMerge(RepositoryIdentityResolver.layer),
  Layer.provideMerge(
    ProjectFaviconResolver.layer.pipe(
      Layer.provide(WorkspacePaths.layer),
      Layer.provide(T3ProjectFileLoader.layer),
    ),
  ),
  Layer.provideMerge(WorkspacePaths.layer),
  Layer.provideMerge(
    ServerSettings.layer.pipe(
      Layer.provide(Layer.merge(ServerSecretStore.layer, ManagedPolicy.layer)),
    ),
  ),
  Layer.provideMerge(BotDatabase.layerConfig),
  Layer.provideMerge(SqlitePersistence.layerConfig),
);

interface PlanInput {
  readonly config: ServerConfig.ServerConfig["Service"];
  readonly source: R3Source;
  readonly envMap: EnvMap;
  readonly fullAccess: ReadonlySet<string>;
}

/** Reads the target without writing to it and plans the move-in. */
export const planTarget = Effect.fn("R3MoveIn.planTarget")(function* (input: PlanInput) {
  const target = yield* readTargetState({
    baseDir: input.config.baseDir,
    stateDir: input.config.stateDir,
    dbPath: input.config.dbPath,
    environmentIdPath: input.config.environmentIdPath,
    sourceEnvironmentId: input.source.environmentId,
  });
  const plan = planMoveIn({
    source: input.source,
    target,
    envMap: input.envMap,
    fullAccess: input.fullAccess,
  });
  return { target, plan };
});

/**
 * Plans and applies a move-in through the target's own services, which bring its database up to
 * this build's schema first. The caller must own the target's home. `onPlan` sees the plan
 * before anything is written to the target's data.
 */
export const moveInToTarget = Effect.fn("R3MoveIn.moveInToTarget")(function* (
  input: PlanInput & {
    readonly onPlan?: ((plan: MoveInPlan) => Effect.Effect<void>) | undefined;
    readonly onStep?: ((label: string) => Effect.Effect<void>) | undefined;
  },
) {
  return yield* Effect.gen(function* () {
    const { target, plan } = yield* planTarget(input);
    if (input.onPlan !== undefined) yield* input.onPlan(plan);
    const result = yield* applyMoveIn({
      source: input.source,
      plan,
      target: { stateDir: input.config.stateDir, attachmentsDir: input.config.attachmentsDir },
      onStep: input.onStep,
    });
    return { target, plan, result };
  }).pipe(
    Effect.provide(
      targetLayer.pipe(
        Layer.provide(ServerConfig.layer(input.config)),
        // Quiet: the target's own migrations would log the desktop's progress markers mid-way.
        Layer.provide(Layer.succeed(References.MinimumLogLevel, "Warn")),
      ),
    ),
  );
});
