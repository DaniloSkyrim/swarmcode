import * as NodeOS from "node:os";

import { R3_HOME_NAME } from "@t3tools/shared/r3StateHome";
import * as Console from "effect/Console";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as References from "effect/References";
import { GlobalFlag } from "effect/cli";

import * as ServerSecretStore from "../../auth/ServerSecretStore.ts";
import * as BotDatabase from "../../bots/BotDatabase.ts";
import { resolveCliAuthConfig } from "../../cli/config.ts";
import * as ServerConfig from "../../config.ts";
import * as RuntimeLayer from "../../orchestration-v2/runtimeLayer.ts";
import * as SqlitePersistence from "../../persistence/Sqlite.ts";
import * as ManagedPolicy from "../../policy/ManagedPolicy.ts";
import * as ProcessRunner from "../../processRunner.ts";
import * as ProjectEnrichmentService from "../../project/ProjectEnrichmentService.ts";
import * as ProjectFaviconResolver from "../../project/ProjectFaviconResolver.ts";
import * as RepositoryIdentityResolver from "../../project/RepositoryIdentityResolver.ts";
import * as T3ProjectFileLoader from "../../project/T3ProjectFileLoader.ts";
import * as ServerOwnership from "../../serverOwnership.ts";
import { readLiveServerRuntimeState } from "../../serverRuntimeState.ts";
import * as ServerSettings from "../../serverSettings.ts";
import * as WorkspacePaths from "../../workspace/WorkspacePaths.ts";
import { applyMoveIn } from "./apply.ts";
import { parseEnvMapFlags } from "./envIds.ts";
import { planMoveIn } from "./plan.ts";
import { formatPlan, formatResult, planSummary } from "./report.ts";
import { MoveInError, readR3Source } from "./source.ts";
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

export interface MoveInFlags {
  readonly baseDir: Option.Option<string>;
  readonly from: Option.Option<string>;
  readonly r3Home: Option.Option<string>;
  readonly envMap: ReadonlyArray<string>;
  readonly fullAccess: ReadonlyArray<string>;
  readonly apply: boolean;
  readonly json: boolean;
}

export const runMoveIn = Effect.fn("R3MoveIn.run")(function* (flags: MoveInFlags) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const logLevel = yield* GlobalFlag.LogLevel;
  const config = yield* resolveCliAuthConfig({ baseDir: flags.baseDir }, logLevel, {
    quietLogs: true,
    prepareDirectories: flags.apply,
  });
  const from = path.resolve(
    Option.getOrElse(flags.from, () => path.join(NodeOS.homedir(), R3_HOME_NAME, "userdata")),
  );
  if (from === path.resolve(config.stateDir)) {
    return yield* new MoveInError({
      message: `The R3 data at ${from} is this server's own data. Point --base-dir at the data dir to move into.`,
    });
  }
  const envMap = parseEnvMapFlags(flags.envMap);
  if ("error" in envMap) return yield* new MoveInError({ message: envMap.error });

  const workDir = yield* fs.makeTempDirectoryScoped({ prefix: "r3-move-in-" });
  const source = yield* readR3Source({
    userdataDir: from,
    home: Option.getOrUndefined(flags.r3Home),
    workDir,
  });
  const readTarget = readTargetState({
    baseDir: config.baseDir,
    stateDir: config.stateDir,
    dbPath: config.dbPath,
    environmentIdPath: config.environmentIdPath,
    sourceEnvironmentId: source.environmentId,
  });
  const plan = (target: Effect.Success<typeof readTarget>) =>
    planMoveIn({
      source,
      target,
      envMap: envMap.map,
      fullAccess: new Set(flags.fullAccess.map((id) => id.trim())),
    });
  const print = (text: string, data: unknown) =>
    Console.log(flags.json ? JSON.stringify(data, null, 2) : text);
  const header = (target: Effect.Success<typeof readTarget>, verb: string) =>
    `${verb} ${from} -> ${config.stateDir} (target schema ${target.migrationHead ?? "new"}, source schema ${source.migrationHead})`;

  if (!flags.apply) {
    const target = yield* readTarget;
    const moveIn = plan(target);
    return yield* print(
      `${formatPlan(moveIn, header(target, "Dry run: nothing written."))}\n\nRun again with --apply to move in.`,
      { dryRun: true, ...planSummary(moveIn) },
    );
  }

  const r3Server = yield* readLiveServerRuntimeState(path.join(from, "server-runtime.json"));
  if (Option.isSome(r3Server)) {
    return yield* new MoveInError({
      message: `R3 is still running from ${from} (pid ${r3Server.value.pid}). Stop it first, so its threads stop changing.`,
    });
  }
  yield* ServerOwnership.acquireServerOwnership(config.serverRuntimeStatePath).pipe(
    Effect.provide(ProcessRunner.layer),
    Effect.catchTags({
      ServerAlreadyRunningError: () =>
        new MoveInError({
          message: `A server is running on ${config.stateDir}. Stop it, move in, then start it again.`,
        }),
    }),
  );
  return yield* Effect.gen(function* () {
    const target = yield* readTarget;
    const moveIn = plan(target);
    const result = yield* applyMoveIn({
      source,
      plan: moveIn,
      target: { stateDir: config.stateDir, attachmentsDir: config.attachmentsDir },
    });
    yield* print(`${formatPlan(moveIn, header(target, "Moved in"))}\n${formatResult(result)}`, {
      dryRun: false,
      ...planSummary(moveIn),
      result,
    });
    if (result.failed.length > 0) process.exitCode = 1;
  }).pipe(
    Effect.provide(
      targetLayer.pipe(
        Layer.provide(ServerConfig.layer(config)),
        Layer.provide(Layer.succeed(References.MinimumLogLevel, "Warn")),
      ),
    ),
  );
}, Effect.scoped);
