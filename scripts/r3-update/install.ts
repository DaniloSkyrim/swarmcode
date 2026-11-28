import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as SecureRandom from "effect/crypto/SecureRandom";
import {
  command,
  failure,
  guardPath,
  requestDrain,
  readJson,
  waitFor,
  writeJson,
  backupDatabase,
  type UpdatePaths,
} from "./io.ts";
import {
  appCount,
  backendHealth,
  inspectBundle,
  legacyIdle,
  migrationLedger,
  openApp,
  schemaFingerprint,
  quitApp,
  readRuntime,
  type Bundle,
} from "./macos.ts";
import {
  BackupManifest,
  backupRetention,
  PRE_ROLLBACK_DIR,
  preRollbackRetention,
  R3_APP,
  R3_DATABASES,
  rollbackDatabases,
} from "./model.ts";
import type { Report } from "./prepare.ts";

const stagedApp = "/Applications/.R3 Code.app.new";
// An ad hoc signed build is a new app to macOS privacy controls, so a Dock-style launch can block
// the server on a Desktop/Documents access prompt until someone answers it.
const INSTALLED_HEALTH_CHECK =
  "verify installed R3 server (if R3 is waiting on a macOS folder-access prompt, allow it, or set up R3_CODESIGN_IDENTITY so permissions survive updates)";
const previousApp = "/Applications/.R3 Code.app.old";
const failedApp = "/Applications/.R3 Code.app.failed";
const backupAppName = "R3 Code.app";
const smallSettings = ["settings.json", "keybindings.json", "desktop-settings.json"] as const;
/** Bot memory, playbooks, and connected apps; it belongs with bots.sqlite. */
const botFilesDir = "bots";
const backupName = /^\d{8}T\d{9}Z-[\w.-]+-to-v[\w.-]+$/;
const Journal = Schema.Struct({
  backupPath: Schema.String,
  wasRunning: Schema.Boolean,
  mode: Schema.Literals(["install", "rollback"]),
  phase: Schema.Literals(["armed", "swapping", "verified"]),
});
const decodeIdle = Schema.decodeUnknownEffect(Schema.Struct({ idle: Schema.Boolean }));
const copyBundle = (source: string, target: string) => command("/usr/bin/ditto", [source, target]);

const copyBotFiles = Effect.fn("r3Update.copyBotFiles")(function* (from: string, to: string) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const source = path.join(from, botFilesDir);
  if (!(yield* fs.exists(source))) return false;
  yield* checkPath(source);
  yield* command("/usr/bin/ditto", [source, path.join(to, botFilesDir)]);
  return true;
});

const sync = (file: string) =>
  Effect.flatMap(FileSystem.FileSystem, (fs) =>
    Effect.scoped(fs.open(file, { flag: "r" }).pipe(Effect.flatMap((handle) => handle.sync))),
  );

const checkPath = (file: string) =>
  Effect.flatMap(FileSystem.FileSystem, (fs) =>
    fs
      .realPath(file)
      .pipe(
        Effect.flatMap((actual) =>
          actual === file ? Effect.void : Effect.fail(failure("refuse redirected R3 path", file)),
        ),
      ),
  );

const checkLivePaths = Effect.fn("r3Update.checkLivePaths")(function* (paths: UpdatePaths) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  for (const file of [
    paths.state,
    ...R3_DATABASES.flatMap((name) => [name, `${name}-wal`, `${name}-shm`]).map((name) =>
      path.join(paths.state, name),
    ),
  ]) {
    if (yield* fs.exists(file)) yield* checkPath(file);
  }
});

export const waitForIdle = Effect.fn("r3Update.waitForIdle")(function* (
  paths: UpdatePaths,
  installed: Bundle,
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const drain = path.join(paths.state, "update-drain.json");
  yield* guardPath(drain);
  const token = yield* Effect.flatMap(SecureRandom.SecureRandom, (random) => random.uuidV4());
  yield* Effect.acquireRelease(writeJson(drain, { token, blockOnBoot: false }), () =>
    Effect.gen(function* () {
      const health = yield* backendHealth(paths.state, installed);
      if (health) yield* requestDrain(`${health.url}/api/r3-update/drain`, token, "DELETE");
      yield* fs.remove(drain, { force: true });
    }).pipe(
      Effect.ensuring(fs.remove(drain, { force: true }).pipe(Effect.ignore())),
      Effect.ignore({ log: true }),
    ),
  );
  const probe = Effect.gen(function* () {
    const count = yield* appCount(installed.bundle);
    if (count > 1)
      return yield* failure("wait for R3", "multiple R3 processes at the installed app path");
    if (count === 0) {
      const runtime = yield* readRuntime(paths.state);
      if (runtime) {
        const live = yield* command("/bin/ps", ["-p", String(runtime.pid), "-o", "pid="]).pipe(
          Effect.option,
        );
        if (live._tag === "Some")
          return yield* failure(
            "verify R3 server ownership",
            "a server still owns this home without the desktop app",
          );
      }
      return { running: false };
    }
    const health = yield* backendHealth(paths.state, installed);
    if (!health) return undefined;
    const response = yield* requestDrain(`${health.url}/api/r3-update/drain`, token);
    if (response.status === 404 || response.status === 405) {
      const idle = yield* legacyIdle(
        path.join(paths.state, "statev2.sqlite"),
        path.join(paths.state, "bots.sqlite"),
      );
      return idle
        ? yield* failure(
            "quiesce this installed R3 build",
            "Quit the idle R3 Code app normally, then retry. This build predates the run-admission guard.",
          )
        : undefined;
    }
    if (response.status !== 200)
      return yield* failure("drain R3 server", `HTTP ${response.status}`);
    const idle = yield* decodeIdle(response.body);
    return idle.idle ? { running: true } : undefined;
  });
  const idle = yield* waitFor(
    probe,
    "300 seconds",
    "wait for active R3 threads, runs, and handoffs",
  );
  return {
    ...idle,
    recheck: probe,
    armBoot: writeJson(drain, { token, blockOnBoot: true }),
    finish: (health: { readonly url: string }) =>
      requestDrain(`${health.url}/api/r3-update/drain`, token, "DELETE").pipe(
        Effect.andThen(fs.remove(drain, { force: true })),
      ),
  };
});

const makeBackup = Effect.fn("r3Update.makeBackup")(function* (input: {
  readonly paths: UpdatePaths;
  readonly installed: Bundle;
  readonly next: Bundle;
  readonly tag: string;
  readonly stateMigrationsChanged: boolean;
}) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const { paths, installed, next, tag, stateMigrationsChanged } = input;
  const timestamp = DateTime.formatIso(yield* DateTime.now).replace(/[-:.]/g, "");
  const name = `${timestamp}-${installed.version}-to-${tag}`;
  if (!backupName.test(name)) return yield* failure("name backup", name);
  yield* fs.makeDirectory(paths.backups, { recursive: true, mode: 0o700 });
  yield* checkPath(paths.backups);
  const partial = yield* fs.makeTempDirectoryScoped({
    directory: paths.backups,
    prefix: ".pending-",
  });
  const backupPath = path.join(paths.backups, name);
  yield* copyBundle(installed.bundle, path.join(partial, backupAppName));
  yield* inspectBundle(path.join(partial, backupAppName));
  for (const filename of R3_DATABASES) {
    const source = path.join(paths.state, filename);
    yield* backupDatabase(source, path.join(partial, filename));
    yield* sync(path.join(partial, filename));
  }
  const settings = [];
  for (const name of smallSettings) {
    const source = path.join(paths.state, name);
    if (yield* fs.exists(source)) {
      yield* checkPath(source);
      yield* fs.copyFile(source, path.join(partial, name));
      yield* sync(path.join(partial, name));
      settings.push(name);
    }
  }
  const botFiles = yield* copyBotFiles(paths.state, partial);
  const manifest = {
    targetTag: tag,
    fromVersion: installed.version,
    toVersion: next.version,
    toCommit: next.commit,
    stateMigrationsChanged,
    databases: R3_DATABASES,
    settings,
    botFiles,
  } satisfies BackupManifest;
  yield* writeJson(path.join(partial, "backup.json"), manifest);
  yield* fs.rename(partial, backupPath);
  yield* sync(paths.backups);
  const old = backupRetention(yield* fs.readDirectory(paths.backups));
  yield* Effect.forEach(
    old,
    (name) => fs.remove(path.join(paths.backups, name), { recursive: true }),
    { discard: true },
  ).pipe(Effect.ignore({ log: true }));
  return backupPath;
});

const readBackup = Effect.fn("r3Update.readBackup")(function* (
  paths: UpdatePaths,
  selected?: string,
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  yield* checkPath(paths.backups);
  const name = (yield* fs.readDirectory(paths.backups))
    .filter((entry) => backupName.test(entry))
    .sort()
    .at(-1);
  const directory = selected
    ? path.resolve(selected)
    : name
      ? path.join(paths.backups, name)
      : undefined;
  if (
    !directory ||
    path.dirname(directory) !== paths.backups ||
    !backupName.test(path.basename(directory))
  ) {
    return yield* failure("select R3 backup", directory ?? "no backups found");
  }
  yield* checkPath(directory);
  const manifestFile = path.join(directory, "backup.json");
  yield* checkPath(manifestFile);
  const manifest = yield* readJson(BackupManifest, manifestFile);
  if (
    !manifest ||
    R3_DATABASES.some((db) => !manifest.databases.includes(db)) ||
    manifest.settings.some((name) => !(smallSettings as ReadonlyArray<string>).includes(name))
  ) {
    return yield* failure("read R3 backup manifest", directory);
  }
  for (const name of [
    ...manifest.databases,
    ...manifest.settings,
    ...(manifest.botFiles ? [botFilesDir] : []),
  ])
    yield* checkPath(path.join(directory, name));
  const old = yield* inspectBundle(path.join(directory, backupAppName));
  if (old.version !== manifest.fromVersion)
    return yield* failure("verify R3 backup version", directory);
  return { directory, manifest, old };
});

/**
 * Copies the live databases and settings aside before a rollback overwrites any of them, so a
 * rollback can never be the step that loses data. Kept under `<backups>/pre-rollback/<time>/`,
 * outside the update backups' naming, and pruned to the newest three.
 */
const snapshotLive = Effect.fn("r3Update.snapshotLive")(function* (paths: UpdatePaths) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const root = path.join(paths.backups, PRE_ROLLBACK_DIR);
  yield* fs.makeDirectory(root, { recursive: true, mode: 0o700 });
  yield* checkPath(root);
  const timestamp = DateTime.formatIso(yield* DateTime.now).replace(/[-:.]/g, "");
  const partial = yield* fs.makeTempDirectoryScoped({ directory: root, prefix: ".pending-" });
  for (const filename of R3_DATABASES) {
    const source = path.join(paths.state, filename);
    if (!(yield* fs.exists(source))) continue;
    yield* backupDatabase(source, path.join(partial, filename));
    yield* sync(path.join(partial, filename));
  }
  for (const name of smallSettings) {
    const source = path.join(paths.state, name);
    if (yield* fs.exists(source)) {
      yield* checkPath(source);
      yield* fs.copyFile(source, path.join(partial, name));
    }
  }
  yield* copyBotFiles(paths.state, partial);
  const snapshot = path.join(root, timestamp);
  yield* fs.rename(partial, snapshot);
  yield* sync(root);
  yield* Effect.forEach(
    preRollbackRetention(yield* fs.readDirectory(root)),
    (name) => fs.remove(path.join(root, name), { recursive: true }),
    { discard: true },
  ).pipe(Effect.ignore({ log: true }));
  return snapshot;
});

const restoreFile = Effect.fn("r3Update.restoreFile")(function* (
  source: string,
  destination: string,
  sqlite: boolean,
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const dir = yield* fs.makeTempDirectoryScoped({
    directory: path.dirname(destination),
    prefix: ".r3-restore-",
  });
  const temp = path.join(dir, "restore");
  yield* fs.copyFile(source, temp);
  yield* sync(temp);
  if (sqlite) {
    for (const suffix of ["-wal", "-shm", "-journal"])
      yield* fs.remove(destination + suffix, { force: true });
  }
  yield* fs.rename(temp, destination);
  yield* sync(path.dirname(destination));
});

const restoreBotFiles = Effect.fn("r3Update.restoreBotFiles")(function* (
  backup: string,
  state: string,
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const live = path.join(state, botFilesDir);
  const staging = yield* fs.makeTempDirectoryScoped({ directory: state, prefix: ".r3-restore-" });
  yield* command("/usr/bin/ditto", [path.join(backup, botFilesDir), path.join(staging, "new")]);
  if (yield* fs.exists(live)) {
    yield* checkPath(live);
    yield* fs.rename(live, path.join(staging, "old"));
  }
  yield* fs.rename(path.join(staging, "new"), live);
  yield* sync(state);
});

const cleanSwapFiles = (fs: FileSystem.FileSystem) =>
  Effect.forEach(
    [stagedApp, previousApp, failedApp],
    (file) => fs.remove(file, { recursive: true, force: true }),
    { discard: true },
  );

export const restore = Effect.fn("r3Update.restore")(function* (input: {
  readonly paths: UpdatePaths;
  readonly report: Report;
  readonly backupPath?: string | undefined;
  readonly automatic: boolean;
}) {
  const { paths, report, automatic } = input;
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const { directory, manifest, old } = yield* readBackup(paths, input.backupPath);
  yield* report("restoring", { backupPath: directory, targetTag: manifest.targetTag });
  yield* checkLivePaths(paths);
  const current = (yield* fs.exists(R3_APP)) ? yield* inspectBundle(R3_APP) : undefined;
  if (
    !automatic &&
    current &&
    current.commit === old.commit &&
    (yield* backendHealth(paths.state, current))
  ) {
    yield* report("complete", { rolledBack: true });
    return;
  }
  if (!automatic && !input.backupPath && current && current.version !== manifest.toVersion) {
    return yield* failure(
      "verify rollback source version",
      `installed ${current.version}, backup is for ${manifest.toVersion}`,
    );
  }
  const drain = !automatic && current ? yield* waitForIdle(paths, current) : undefined;
  const walChanged = yield* Effect.gen(function* () {
    const backup = yield* migrationLedger(path.join(directory, "statev2.sqlite"));
    const live = yield* migrationLedger(path.join(paths.state, "statev2.sqlite"));
    return backup !== live;
  }).pipe(Effect.orElseSucceed(() => true));
  const botsSchemaChanged = yield* Effect.gen(function* () {
    const backup = yield* schemaFingerprint(path.join(directory, "bots.sqlite"));
    const live = yield* schemaFingerprint(path.join(paths.state, "bots.sqlite"));
    return backup !== live;
  }).pipe(Effect.orElseSucceed(() => true));
  const databases = rollbackDatabases({
    automatic,
    stateMigrationsChanged:
      manifest.stateMigrationsChanged ||
      (current !== undefined && manifest.toCommit !== current.commit),
    migrationLedgerChanged: walChanged,
    botsSchemaChanged,
  });
  yield* fs.remove(stagedApp, { recursive: true, force: true });
  yield* copyBundle(old.bundle, stagedApp);
  yield* inspectBundle(stagedApp);
  if (!automatic)
    yield* writeJson(paths.journal, {
      backupPath: directory,
      wasRunning: true,
      mode: "rollback",
      phase: "swapping",
    } satisfies typeof Journal.Type);
  if (drain && !(yield* drain.recheck))
    return yield* failure("recheck before R3 restore", "new work was admitted");
  yield* quitApp(R3_APP, paths.state);
  // Snapshot after quitting so the copy holds the final live state. A failed install may have
  // left a database unreadable; that must not block its automatic rollback.
  const snapshot = yield* Effect.scoped(snapshotLive(paths)).pipe(
    automatic ? Effect.option : Effect.map(Option.some),
  );
  if (Option.isSome(snapshot))
    yield* Effect.logInfo("saved live R3 data before rollback", { snapshot: snapshot.value });
  if (yield* fs.exists(R3_APP)) {
    yield* fs.remove(failedApp, { recursive: true, force: true });
    yield* fs.rename(R3_APP, failedApp);
  }
  if (databases.state)
    yield* restoreFile(
      path.join(directory, "statev2.sqlite"),
      path.join(paths.state, "statev2.sqlite"),
      true,
    );
  if (databases.bots)
    yield* restoreFile(
      path.join(directory, "bots.sqlite"),
      path.join(paths.state, "bots.sqlite"),
      true,
    );
  if (databases.bots && manifest.botFiles)
    yield* Effect.scoped(restoreBotFiles(directory, paths.state));
  // An automatic rollback undoes a failed install, so the backup's settings are the user's own. A
  // manual one may come days later; keep the settings changed since (the snapshot has them too).
  if (automatic)
    for (const name of manifest.settings)
      yield* restoreFile(path.join(directory, name), path.join(paths.state, name), false);
  yield* fs.rename(stagedApp, R3_APP);
  yield* fs.remove(path.join(paths.state, "update-drain.json"), { force: true });
  yield* openApp(R3_APP, paths.base);
  yield* waitFor(
    backendHealth(paths.state, {
      ...old,
      bundle: R3_APP,
      executable: path.join(R3_APP, "Contents", "MacOS", path.basename(old.executable)),
    }),
    "120 seconds",
    "verify restored R3 server",
  );
  yield* writeJson(paths.journal, {
    backupPath: directory,
    wasRunning: true,
    mode: "rollback",
    phase: "verified",
  } satisfies typeof Journal.Type);
  yield* cleanSwapFiles(fs);
  yield* fs.remove(paths.journal);
  if (!automatic) yield* report("complete", { rolledBack: true });
});

export const recover = Effect.fn("r3Update.recover")(function* (
  paths: UpdatePaths,
  report: Report,
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const journal = yield* readJson(Journal, paths.journal);
  if (!journal) return false;
  if (journal.phase === "verified") {
    yield* cleanSwapFiles(fs);
    yield* fs.remove(paths.journal);
    return false;
  }
  if (journal.phase === "armed") {
    yield* fs.remove(path.join(paths.state, "update-drain.json"), { force: true });
    if (journal.wasRunning && (yield* appCount(R3_APP)) === 0) yield* openApp(R3_APP, paths.base);
    yield* cleanSwapFiles(fs);
    yield* fs.remove(paths.journal);
    return false;
  }
  yield* restore({ paths, report, backupPath: journal.backupPath, automatic: true });
  yield* report("failed", { rolledBack: true, error: "Recovered an interrupted R3 update." });
  return true;
});

export const install = Effect.fn("r3Update.install")(function* (input: {
  readonly paths: UpdatePaths;
  readonly current: Bundle;
  readonly next: Bundle;
  readonly tag: string;
  readonly stateMigrationsChanged: boolean;
  readonly report: Report;
}) {
  const { paths, current, next, tag, report } = input;
  const fs = yield* FileSystem.FileSystem;
  yield* checkLivePaths(paths);
  for (const file of [stagedApp, previousApp, failedApp]) {
    if (yield* fs.exists(file)) return yield* failure("inspect prior installation files", file);
  }
  yield* Effect.scoped(
    Effect.gen(function* () {
      yield* Effect.addFinalizer(() =>
        fs.exists(paths.journal).pipe(
          Effect.flatMap((exists) =>
            exists ? Effect.void : fs.remove(stagedApp, { recursive: true, force: true }),
          ),
          Effect.ignore({ log: true }),
        ),
      );
      yield* copyBundle(next.bundle, stagedApp);
      const staged = yield* inspectBundle(stagedApp);
      yield* command("/usr/bin/codesign", ["--verify", "--deep", "--strict", stagedApp]);
      if (staged.commit !== next.commit)
        return yield* failure("verify staged build", staged.commit);
      yield* report("waiting-for-idle");
      const idle = yield* waitForIdle(paths, current);
      yield* report("backing-up");
      const backupPath = yield* makeBackup({
        paths,
        installed: current,
        next,
        tag,
        stateMigrationsChanged: input.stateMigrationsChanged,
      });
      yield* report("backing-up", { backupPath });
      const ready = yield* idle.recheck;
      if (!ready || idle.running !== ready.running)
        return yield* failure("recheck R3 activity", "R3 restarted during backup; retry");
      const journal = {
        backupPath,
        wasRunning: idle.running,
        mode: "install",
        phase: "armed",
      } satisfies typeof Journal.Type;
      yield* writeJson(paths.journal, journal);
      yield* report("quitting", { backupPath });
      yield* idle.armBoot;
      yield* quitApp(R3_APP, paths.state);
      yield* report("swapping");
      yield* writeJson(paths.journal, { ...journal, phase: "swapping" });
      yield* fs.rename(R3_APP, previousApp);
      yield* fs.rename(stagedApp, R3_APP);
      yield* report("verifying");
      yield* openApp(R3_APP, paths.base);
      const installed = yield* inspectBundle(R3_APP);
      if (installed.commit !== next.commit)
        return yield* failure("verify installed build", installed.commit);
      const health = yield* waitFor(
        backendHealth(paths.state, installed),
        "120 seconds",
        INSTALLED_HEALTH_CHECK,
      );
      yield* writeJson(paths.journal, { ...journal, phase: "verified" });
      yield* idle.finish(health);
      yield* cleanSwapFiles(fs);
      yield* fs.remove(paths.journal);
    }),
  );
});
