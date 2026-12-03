import type { R3MoveInRecord, R3MoveInSkip } from "@t3tools/contracts";
import {
  DATABASE_MIGRATION_PROGRESS_MESSAGE,
  DATABASE_MIGRATIONS_FINISHED_MESSAGE,
  DATABASE_MIGRATIONS_STARTED_MESSAGE,
} from "@t3tools/shared/databaseMigrationLog";
import * as HostProcess from "@t3tools/shared/HostProcess";
import { R3_HOME_NAME } from "@t3tools/shared/r3StateHome";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Cause from "effect/Cause";
import * as Schema from "effect/Schema";

import type * as ServerConfig from "../../config.ts";
import { migrationManifest } from "../../persistence/Migrations.ts";
import { recordedMigrations } from "../../persistence/databaseMigrationHead.ts";
import { readLiveServerRuntimeState } from "../../serverRuntimeState.ts";
import { newerDatabaseRefusal } from "../LegacyMigrationLedger.ts";
import { applyStepCount } from "../moveIn/apply.ts";
import { moveInToTarget } from "../moveIn/pipeline.ts";
import { readR3Source } from "../moveIn/source.ts";
import { adoptR3Data, adoptStepCount, planAdopt } from "./adopt.ts";
import { mergeIdentityFiles } from "./mergeFiles.ts";
import { decideMoveIn, readMoveInRecord, writeMoveInRecord } from "./record.ts";

type MoveInConfig = ServerConfig.ServerConfig["Service"];

/** Merge retries a move-in whose items failed this many times, then keeps what landed. */
const MERGE_ATTEMPTS = 3;

export class R3SourceRunningError extends Schema.TaggedError<R3SourceRunningError>()(
  "R3SourceRunningError",
  { sourceDir: Schema.String, pid: Schema.Number },
) {
  override get message(): string {
    return `R3 Code is still running from ${this.sourceDir} (pid ${this.pid}), so its data can't move into this home yet. Quit R3 Code and start again.`;
  }
}

export class R3AdoptError extends Schema.TaggedError<R3AdoptError>()("R3AdoptError", {
  sourceDir: Schema.String,
  stateDir: Schema.String,
  cause: Schema.Defect(),
}) {
  override get message(): string {
    return `R3 Code could not move its data from ${this.sourceDir} into ${this.stateDir}, so it did not start: starting now would give this machine a new identity and lose its pairings. Start R3 Code again to retry.`;
  }
}

/** Refused before anything is written: the guard's own words for data a newer build wrote. */
export class R3MoveInNewerDataError extends Schema.TaggedError<R3MoveInNewerDataError>()(
  "R3MoveInNewerDataError",
  { refusal: Schema.String },
) {
  override get message(): string {
    return this.refusal;
  }
}

const messageOf = (error: unknown) =>
  error instanceof Error && error.message.length > 0 ? error.message : String(error);

const newerRefusal = (dbPath: string) => {
  const recorded = recordedMigrations(dbPath);
  return recorded === null ? null : newerDatabaseRefusal(recorded, migrationManifest);
};

/** Logs the desktop's migration markers, so it waits for the move-in instead of timing out. */
const makeProgress = (total: number) => {
  let current = 0;
  return (label: string) => {
    current = Math.min(current + 1, total);
    const progress = `${current} of ${total}`;
    return Effect.log(`${DATABASE_MIGRATION_PROGRESS_MESSAGE} (${progress})`).pipe(
      Effect.annotateLogs({ migration: `r3-move-in:${label}`, progress }),
    );
  };
};

/**
 * Moves R3 Code's old data dir into T3 Code's home the first time R3 runs on it. Runs before
 * anything opens or creates the target's identity, secrets or database, while this process holds
 * the home's ownership lock. `onStep` is a test seam that runs before each step.
 */
export const runAutoMoveIn = Effect.fn("R3AutoMoveIn.run")(function* (
  config: MoveInConfig,
  options: { readonly onStep?: (label: string) => Effect.Effect<void> } = {},
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const home = yield* HostProcess.HomeDirectory;
  const stateDir = path.resolve(config.stateDir);
  if (stateDir !== path.join(home, ".t3", "userdata")) return;
  const sourceDir = path.join(home, R3_HOME_NAME, "userdata");
  const exists = (file: string) => fs.exists(file).pipe(Effect.orElseSucceed(() => false));
  if (!(yield* exists(path.join(sourceDir, "statev2.sqlite")))) return;

  const record = Option.getOrNull(yield* readMoveInRecord(stateDir));
  const targetHasData = (yield* exists(config.dbPath)) || (yield* exists(config.environmentIdPath));
  const decision = decideMoveIn({ record, targetHasData });
  if (decision.kind === "done") {
    return yield* Effect.logDebug("R3 move-in: already done", { stateDir });
  }
  const { mode } = decision;

  // The database guard refuses newer data later; nothing here may write to it first.
  if (mode === "merge" && newerRefusal(config.dbPath) !== null) {
    return yield* Effect.logWarning("R3 move-in: this home's data is newer; left as it is", {
      stateDir,
    });
  }
  if (mode === "adopt") {
    const refusal = newerRefusal(path.join(sourceDir, "statev2.sqlite"));
    if (refusal !== null) return yield* new R3MoveInNewerDataError({ refusal });
  }

  const live = yield* readLiveServerRuntimeState(path.join(sourceDir, "server-runtime.json"));
  if (Option.isSome(live)) {
    if (mode === "adopt") {
      return yield* new R3SourceRunningError({ sourceDir, pid: live.value.pid });
    }
    return yield* Effect.logWarning(
      `R3 move-in: R3 Code is still running from ${sourceDir} (pid ${live.value.pid}); serving this home's data and trying again on the next start`,
    );
  }

  const now = () => DateTime.now.pipe(Effect.map(DateTime.formatIso));
  const sourceEnvironmentId = (yield* fs
    .readFileString(path.join(sourceDir, "environment-id"))
    .pipe(Effect.orElseSucceed(() => ""))).trim();
  const running: R3MoveInRecord = {
    version: 1,
    status: "running",
    mode,
    sourceDir,
    sourceEnvironmentId,
    startedAt: yield* now(),
    finishedAt: null,
    attempts: (decision.previous?.attempts ?? 0) + 1,
    summary: null,
    skipped: [],
    error: null,
    acknowledgedAt: decision.previous?.acknowledgedAt ?? null,
    t3AutostartDisabled: decision.previous?.t3AutostartDisabled ?? [],
  };
  yield* writeMoveInRecord(stateDir, running);
  yield* Effect.log(`R3 move-in: importing from ${sourceDir} (${mode})`);
  yield* Effect.log(DATABASE_MIGRATIONS_STARTED_MESSAGE);
  const step = (progress: (label: string) => Effect.Effect<void>) => (label: string) =>
    progress(label).pipe(Effect.andThen(options.onStep?.(label) ?? Effect.void));

  if (mode === "adopt") {
    const entries = yield* fs.readDirectory(sourceDir).pipe(Effect.orElseSucceed(() => []));
    const progress = step(makeProgress(adoptStepCount(planAdopt(entries))));
    const adopted = yield* adoptR3Data({ sourceDir, targetDir: stateDir, onStep: progress }).pipe(
      Effect.catch((cause) =>
        writeMoveInRecord(stateDir, {
          ...running,
          status: "failed",
          error: cause.message,
        }).pipe(
          Effect.ignore({ log: true }),
          Effect.andThen(Effect.fail(new R3AdoptError({ sourceDir, stateDir, cause }))),
        ),
      ),
    );
    yield* writeMoveInRecord(stateDir, {
      ...running,
      status: "done",
      finishedAt: yield* now(),
      summary: adopted.summary,
    });
    yield* Effect.log(DATABASE_MIGRATIONS_FINISHED_MESSAGE).pipe(
      Effect.annotateLogs({ r3MoveIn: "adopt", pathsRewritten: adopted.rewritten }),
    );
    return;
  }

  // Merge never stops the server: T3's data is whole without it, and the next start retries.
  yield* mergeR3Data({ config, sourceDir, running, step }).pipe(
    Effect.catchCauseIf(
      (cause) => !Cause.hasInterruptsOnly(cause),
      (cause) =>
        writeMoveInRecord(stateDir, {
          ...running,
          status: "failed",
          finishedAt: null,
          error: messageOf(Cause.squash(cause)),
        }).pipe(
          Effect.ignore({ log: true }),
          Effect.andThen(
            Effect.logWarning(
              "R3 move-in: merging R3's data failed; serving this home's data and trying again on the next start",
              { cause },
            ),
          ),
        ),
    ),
  );
  yield* Effect.log(DATABASE_MIGRATIONS_FINISHED_MESSAGE).pipe(
    Effect.annotateLogs({ r3MoveIn: "merge" }),
  );
});

const mergeR3Data = Effect.fn("R3AutoMoveIn.merge")(function* (input: {
  readonly config: MoveInConfig;
  readonly sourceDir: string;
  readonly running: R3MoveInRecord;
  readonly step: (
    progress: (label: string) => Effect.Effect<void>,
  ) => (label: string) => Effect.Effect<void>;
}) {
  const fs = yield* FileSystem.FileSystem;
  const { config, sourceDir, running } = input;
  const workDir = yield* fs.makeTempDirectoryScoped({
    directory: config.stateDir,
    prefix: ".r3-move-in-",
  });
  const source = yield* readR3Source({ userdataDir: sourceDir, workDir });
  let progress: (label: string) => Effect.Effect<void> = () => Effect.void;
  const { plan, result } = yield* moveInToTarget({
    config,
    source,
    envMap: new Map(),
    fullAccess: new Set(),
    onPlan: (moveIn) =>
      Effect.sync(() => {
        progress = input.step(makeProgress(applyStepCount(moveIn) + 1));
      }),
    onStep: (label) => progress(label),
  });
  yield* progress("settings, keybindings, themes and secrets");
  const files = yield* mergeIdentityFiles({ sourceDir, targetDir: config.stateDir });

  const skipped: Array<R3MoveInSkip> = [...files.skipped];
  const planned = (
    kind: R3MoveInSkip["kind"],
    steps: ReadonlyArray<{ readonly action: string; readonly reason: string | null }>,
    name: (index: number) => string,
  ) =>
    steps.forEach((planStep, index) => {
      if (planStep.action === "conflict" || planStep.action === "skip") {
        skipped.push({ kind, name: name(index), reason: planStep.reason ?? "Not moved." });
      }
    });
  planned("thread", plan.threads, (index) => plan.threads[index]!.thread.records.thread.title);
  planned("bot", plan.bots, (index) => plan.bots[index]!.label);
  planned("routine", plan.schedules, (index) => plan.schedules[index]!.label);
  for (const failure of result.failed) {
    skipped.push({ kind: kindOf(failure.item), name: failure.item, reason: failure.reason });
  }
  const retry = result.failed.length > 0 && running.attempts < MERGE_ATTEMPTS;
  yield* writeMoveInRecord(config.stateDir, {
    ...running,
    status: retry ? "failed" : "done",
    finishedAt: retry ? null : DateTime.formatIso(yield* DateTime.now),
    error: retry ? `${result.failed.length} items could not move in; trying again.` : null,
    skipped,
    summary: {
      projects: result.written.project,
      threads: result.written.thread,
      bots: result.written.bot,
      routines: result.written.schedule,
      settings: files.settings,
      secrets: files.secrets,
      keybindings: files.keybindings,
      themes: files.themes,
    },
  });
}, Effect.scoped);

const kindOf = (item: string): R3MoveInSkip["kind"] => {
  if (item.startsWith("project")) return "project";
  if (item.startsWith("thread")) return "thread";
  if (item.startsWith("bot") || item.startsWith("memory")) return "bot";
  if (item.startsWith("scheduled")) return "routine";
  return "setting";
};
