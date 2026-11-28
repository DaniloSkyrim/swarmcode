import * as NodeSqlite from "node:sqlite";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { UpdateStatus, launchR3UpdaterArgs } from "@t3tools/contracts";
import { assert, describe, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import { findR3SigningIdentity } from "./build-desktop-artifact.ts";
import { planBotMigration } from "./r3-migrate-upstream-sync.ts";
import {
  isLegacyUpstreamSyncMemory,
  upstreamSyncMemory,
  upstreamSyncPlaybook,
} from "./r3-update/upstreamSyncBot.ts";
import {
  forkMigrations,
  isAppSource,
  isolationViolations,
  persistenceSeamViolations,
  seamBudget,
} from "./r3-update/compat.ts";
import {
  backupDatabase,
  git,
  guardPath,
  holdLock,
  readJson,
  run,
  withDatabase,
  updatePaths,
  writeJson,
} from "./r3-update/io.ts";
import { descendantPids, openPathsUnder, readAsarFile } from "./r3-update/macos.ts";
import { createPackage } from "@electron/asar";
import { prepare, type Report } from "./r3-update/prepare.ts";
import {
  parseWorktrees,
  pruneLeftovers,
  staleBuilds,
  staleWorktrees,
} from "./r3-update/cleanup.ts";
import {
  backupRetention,
  planBuild,
  preRollbackRetention,
  rollbackDatabases,
  sameBuild,
  sameRelease,
  updaterPath,
} from "./r3-update/model.ts";

describe("R3 updater planning", () => {
  it("runs all gates for a fresh build and reuses a gated artifact", () => {
    assert.deepEqual(planBuild({ skipBuild: false, ready: false }), [
      "dependencies",
      "compatibility",
      "building",
      "smoke",
    ]);
    assert.deepEqual(planBuild({ skipBuild: true, ready: false }), [
      "dependencies",
      "compatibility",
      "smoke",
    ]);
    assert.deepEqual(planBuild({ skipBuild: false, ready: true }), ["smoke"]);
  });

  it("prunes only finalized R3 backup names outside the three newest", () => {
    const backup = (day: number) => `202611${day}T123456789Z-0.1.14-to-v0.1.15`;
    assert.deepEqual(
      backupRetention([backup(25), backup(27), ".pending-a", backup(26), backup(28), "unrelated"]),
      [backup(25)],
    );
  });

  it("always restores both databases after a failed install", () => {
    assert.deepEqual(
      rollbackDatabases({
        automatic: true,
        stateMigrationsChanged: false,
        migrationLedgerChanged: false,
        botsSchemaChanged: false,
      }),
      { state: true, bots: true },
    );
  });

  it("requires the state backup for changed migration code or a changed ledger", () => {
    assert.isTrue(
      rollbackDatabases({
        automatic: false,
        stateMigrationsChanged: true,
        migrationLedgerChanged: false,
        botsSchemaChanged: false,
      }).state,
    );
    assert.isTrue(
      rollbackDatabases({
        automatic: false,
        stateMigrationsChanged: false,
        migrationLedgerChanged: true,
        botsSchemaChanged: false,
      }).state,
    );
    assert.deepEqual(
      rollbackDatabases({
        automatic: false,
        stateMigrationsChanged: false,
        migrationLedgerChanged: false,
        botsSchemaChanged: false,
      }),
      { state: false, bots: false },
    );
  });

  it("keeps live bot data on a manual rollback unless the bots schema changed", () => {
    const manual = {
      automatic: false,
      stateMigrationsChanged: false,
      migrationLedgerChanged: false,
    } as const;
    assert.isFalse(rollbackDatabases({ ...manual, botsSchemaChanged: false }).bots);
    assert.isTrue(rollbackDatabases({ ...manual, botsSchemaChanged: true }).bots);
  });

  it("tells apart two releases built from the same commit", () => {
    const first = { version: "0.1.13-nightly.20261125.5258.r3.1", commit: "031fc4c3d7e7" };
    assert.isTrue(sameBuild(first, { ...first }));
    assert.isFalse(sameBuild(first, { ...first, version: "0.1.13-nightly.20261125.5258.r3.2" }));
    assert.isFalse(sameBuild(first, { ...first, commit: "b3dafe2c9202" }));
  });

  it("keeps the newest three pre-rollback snapshots and ignores other entries", () => {
    const snap = (minute: number) => `20261128T0${minute}0000000Z`;
    assert.deepEqual(
      preRollbackRetention([snap(1), ".pending-x", snap(4), snap(2), snap(3), "notes"]),
      [snap(1)],
    );
  });

  it("passes paths and arguments to the launchd wrapper as separate argv entries", () => {
    const node = "/path with spaces/node";
    const script = "/R3 source/scripts/r3-update.ts";
    const args = launchR3UpdaterArgs({
      label: "r3.test",
      log: "/test/log",
      home: "/test",
      path: "/bin",
      node,
      script,
      signingIdentity: "R3 Local Signing",
      args: ["--rollback", "/backups/test backup"],
    });
    assert.include(args, "R3_CODESIGN_IDENTITY=R3 Local Signing");
    assert.deepEqual(args.slice(-5), [
      node,
      script,
      "--worker",
      "--rollback",
      "/backups/test backup",
    ]);
  });
});

describe("R3 updater storage", () => {
  it.effect("reads a replaced archive at the same path instead of its cached header", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const dir = yield* fs.makeTempDirectoryScoped({ prefix: "r3-asar-" });
      const archive = path.join(dir, "app.asar");
      const pack = (version: string, padding: string) =>
        Effect.gen(function* () {
          const source = path.join(dir, `src-${version}`);
          yield* fs.makeDirectory(source);
          yield* fs.writeFileString(path.join(source, "package.json"), JSON.stringify({ version }));
          yield* fs.writeFileString(path.join(source, "padding.txt"), padding);
          yield* Effect.promise(() => createPackage(source, archive));
        });
      yield* pack("0.1.13", "");
      assert.include(readAsarFile(archive, "package.json"), "0.1.13");
      yield* pack("0.1.14-nightly.20261127.5359", "x".repeat(4096));
      assert.include(readAsarFile(archive, "package.json"), "0.1.14-nightly.20261127.5359");
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

  it("collects the smoke launch's whole process tree", () => {
    const table = ["1 0", "100 1", "101 100", "102 100", "103 101", "200 1", " 104   102 "].join(
      "\n",
    );
    assert.deepEqual(descendantPids(table, 100), [100, 101, 102, 103, 104]);
  });

  it("flags only files the smoke launch holds under the real .t3", () => {
    const lsof = [
      "p100",
      "n/Users/a/.t3/userdata/state.sqlite",
      "n/Users/a/.t3x/other",
      "n/tmp/x",
      "n/Users/a/.t3",
    ].join("\n");
    assert.deepEqual(openPathsUnder(lsof, "/Users/a/.t3"), [
      "/Users/a/.t3/userdata/state.sqlite",
      "/Users/a/.t3",
    ]);
  });

  it.effect("keeps PATH when a gate adds environment, and drops it only when isolated", () =>
    Effect.gen(function* () {
      const extended = yield* run("/usr/bin/env", [], { env: { R3_GATE_PROBE: "1" } });
      assert.include(extended.stdout, "R3_GATE_PROBE=1");
      assert.match(extended.stdout, /^PATH=/m);
      const isolated = yield* run("/usr/bin/env", [], {
        env: { R3_GATE_PROBE: "1" },
        isolated: true,
      });
      assert.notMatch(isolated.stdout, /^PATH=/m);
    }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect("publishes and decodes status atomically without following a redirected file", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const temp = yield* fs.makeTempDirectoryScoped();
        const dir = yield* fs.realPath(temp);
        const file = path.join(dir, "update-status.json");
        assert.isUndefined(yield* readJson(UpdateStatus, file));
        const at = "2026-11-28T02:00:00Z";
        const ready = {
          phase: "ready",
          startedAt: at,
          updatedAt: at,
          targetTag: "v0.1.15",
          error: null,
          backupPath: null,
          rolledBack: false,
          dryRun: true,
        } as const;
        yield* writeJson(file, ready);
        assert.deepEqual(yield* readJson(UpdateStatus, file), ready);
        assert.strictEqual((yield* fs.stat(file)).mode & 0o777, 0o600);
        const alias = path.join(dir, "alias.json");
        yield* fs.symlink(file, alias);
        assert.strictEqual((yield* guardPath(alias).pipe(Effect.exit))._tag, "Failure");
      }),
    ).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect("excludes a second worker and releases the lock at scope exit", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const dir = yield* fs.makeTempDirectoryScoped();
        const file = path.join(dir, "lock.sqlite");
        yield* Effect.scoped(
          Effect.gen(function* () {
            yield* holdLock(file);
            const second = yield* Effect.scoped(holdLock(file)).pipe(Effect.exit);
            assert.strictEqual(second._tag, "Failure");
          }),
        );
        yield* Effect.scoped(holdLock(file));
      }),
    ).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect("snapshots committed WAL data and leaves later writes in the live database", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const dir = yield* fs.makeTempDirectoryScoped();
        const source = path.join(dir, "live.sqlite");
        const dest = path.join(dir, "backup.sqlite");
        using writer = new NodeSqlite.DatabaseSync(source);
        writer.exec(
          "PRAGMA journal_mode=WAL; CREATE TABLE test (value INTEGER); INSERT INTO test VALUES (1);",
        );
        assert.isTrue(yield* fs.exists(`${source}-wal`));
        yield* backupDatabase(source, dest);
        writer.exec("INSERT INTO test VALUES (2);");
        const rows = yield* withDatabase(dest, (db) => db.prepare("SELECT value FROM test").all());
        assert.deepEqual(
          rows.map((row) => row.value),
          [1],
        );
      }),
    ).pipe(Effect.provide(NodeServices.layer)),
  );
});

describe("R3 compatibility checks", () => {
  it("allows unchanged upstream literals and flags added home and scheme literals", () => {
    const upstream = 'const url = "t3code://app";';
    assert.deepEqual(
      isolationViolations(
        `${upstream}\nconst a = "~/.t3";\nconst b = ".t3/state";\n${upstream}`,
        upstream,
      ),
      [
        { line: 2, literal: "~/.t3" },
        { line: 3, literal: ".t3/" },
        { line: 4, literal: "t3code://" },
      ],
    );
    assert.deepEqual(
      isolationViolations(
        'const port = 3773;\nopen("/Applications/T3 Code.app");\nconst id = "com.t3tools.t3code";\nconst v = "1.3773.0";',
      ).map(({ literal }) => literal),
      ["3773", "T3 Code.app", "com.t3tools.t3code"],
    );
    assert.deepEqual(
      isolationViolations('// talks to 3773\nconst id = "com.t3tools.t3code"; // r3-compat: allow'),
      [],
    );
    assert.isTrue(isAppSource("packages/shared/src/paths.ts"));
    assert.isFalse(isAppSource("apps/web/src/file.browser.test.tsx"));
    assert.isFalse(isAppSource("apps/server/src/testkit/fixture.ts"));
    assert.isTrue(isAppSource("apps/desktop/src/app.ts"));
  });

  it("allows only the legacy-ledger hook in upstream persistence", () => {
    const header = (file: string) =>
      `diff --git a/${file} b/${file}\nindex 1..2 100644\n--- a/${file}\n+++ b/${file}\n`;
    const migrations = "apps/server/src/persistence/Migrations.ts";
    const hook = `${header(migrations)}@@ -12,0 +13 @@\n+import { pruneLegacyR3MigrationRows } from "../r3/LegacyMigrationLedger.ts";\n@@ -341,0 +343 @@\n+  yield* pruneLegacyR3MigrationRows(migrationManifest);\n`;
    assert.deepEqual(persistenceSeamViolations(hook), []);
    assert.deepEqual(persistenceSeamViolations(`${hook}+  [121, "Bots", Migration0121],\n`), [
      migrations,
    ]);
    assert.deepEqual(
      persistenceSeamViolations(`${header("apps/server/src/persistence/Layers/Bots.ts")}+x\n`),
      ["apps/server/src/persistence/Layers/Bots.ts"],
    );
  });

  it("detects fork-only migration entries even when their ID was reused", () => {
    const upstream = '[120, "Official", Migration0120],';
    assert.deepEqual(forkMigrations(upstream, upstream), []);
    assert.deepEqual(forkMigrations('[120, "Different", Migration0120],', upstream), [
      "120_Different",
    ]);
  });

  it("counts only upstream-owned non-Bots files for the seam budget", () => {
    assert.deepEqual(
      seamBudget(
        "4\t2\tapps/a.ts\0-\t-\tapps/icon.png\x008\t3\tapps/bots/b.ts\x001\t0\tapps/c.ts\0",
        new Set(["apps/a.ts", "apps/icon.png", "apps/bots/b.ts"]),
      ),
      { files: 2, added: 4, removed: 2 },
    );
  });

  it("resolves a unique named signing identity and refuses ambiguous matches", () => {
    const name = "R3 Code Local Signing";
    const hash = "A".repeat(40);
    const line = `  1) ${hash} "${name}"`;
    assert.strictEqual(findR3SigningIdentity(line, name), hash);
    assert.isUndefined(findR3SigningIdentity(line + "\n" + line, name));
    assert.isUndefined(findR3SigningIdentity(line, "Other"));
  });

  it("rewrites stale upstream-sync memory but keeps its channel and history", () => {
    const previous =
      "# Upstream Sync Memory\n\n## Active Release Channel: stable\n\n## Commands\n\nvp run sync:upstream\n\n## Sync history\n\n- 2026-11-27 setup with backup/pre-sync refs\n";
    assert.isTrue(isLegacyUpstreamSyncMemory(previous));
    const next = upstreamSyncMemory(previous, "2026-11-28 migration");
    assert.include(next, "## Active Release Channel: stable");
    assert.include(next, "- 2026-11-27 setup with backup/pre-sync refs\n- 2026-11-28 migration\n");
    assert.isFalse(isLegacyUpstreamSyncMemory(next));
  });

  it("migrates only the known updater playbook and legacy scheduled prompts", () => {
    const files = [
      {
        name: "existing.md",
        text: 'title: "Update R3 Code to Latest Release"\n\nRun sync:upstream',
      },
      { name: "custom.md", text: "Another playbook" },
      { name: "check-upstream-nightly.md", text: "Preview the release" },
      { name: "rebuild.md", text: "vp run sync:upstream --apply" },
    ];
    assert.deepEqual(
      planBotMigration({
        files,
        schedules: [
          { id: "old", prompt: "Run sync:upstream" },
          {
            id: "previous",
            prompt: "Run scripts/r3-update.ts --dry-run and report ready to install",
          },
          { id: "new", prompt: upstreamSyncPlaybook },
          { id: "custom", prompt: "Run scripts/r3-update.ts" },
          { id: "unrelated", prompt: "Check the build" },
        ],
      }),
      {
        playbooks: ["existing.md", "release-an-r3-code-fix.md"],
        retire: ["check-upstream-nightly.md", "rebuild.md"],
        schedules: ["old", "previous"],
      },
    );
  });
});

it.effect("leaves a conflicting merge in its sync worktree and safely reports it on retry", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const dir = yield* fs.realPath(yield* fs.makeTempDirectoryScoped());
      const root = path.join(dir, "checkout");
      yield* fs.makeDirectory(root);
      yield* git(root, "init", "-b", "fork");
      yield* git(root, "config", "user.name", "R3 updater test");
      yield* git(root, "config", "user.email", "updater@example.test");
      const file = path.join(root, "seam.ts");
      yield* git(root, "config", "commit.gpgsign", "false");
      const commit = Effect.fn("r3Update.testCommit")(function* (content: string) {
        yield* fs.writeFileString(file, content);
        yield* git(root, "add", "seam.ts");
        yield* git(root, "commit", "-qm", content.trim());
        return yield* git(root, "rev-parse", "HEAD");
      });
      const common = yield* commit("common\n");
      const source = yield* commit("fork\n");
      yield* git(root, "switch", "--detach", common);
      const target = yield* commit("upstream\n");
      yield* git(root, "switch", "fork");
      const paths = yield* Effect.provideService(updatePaths, HostProcess.HomeDirectory, dir);
      const reports: ReadonlyArray<{
        phase: UpdateStatus["phase"];
        patch?: Partial<UpdateStatus>;
      }>[] = [];
      const runAttempt = Effect.gen(function* () {
        const attempt: { phase: UpdateStatus["phase"]; patch?: Partial<UpdateStatus> }[] = [];
        const report: Report = (phase, patch) =>
          Effect.sync(() => {
            attempt.push({ phase, ...(patch ? { patch } : {}) });
          });
        const exit = yield* prepare({
          root,
          paths,
          report,
          pnpm: "unexpected-pnpm",
          skipBuild: undefined,
          release: {
            current: false,
            target,
            from: common,
            installedCommit: undefined,
            release: {
              tag: "v1.0.0",
              name: "Test release",
              highlights: [],
              changes: 1,
              url: "https://example.com",
            },
          },
        }).pipe(Effect.exit);
        assert.strictEqual(exit._tag, "Failure");
        reports.push(attempt);
      });
      yield* runAttempt;
      yield* runAttempt;
      const worktree = path.join(paths.worktrees, "v1.0.0");
      for (const attempt of reports) {
        assert.deepEqual(
          attempt.map(({ phase }) => phase),
          ["merging", "conflicts"],
        );
        assert.deepEqual(attempt.at(-1)?.patch?.seamConflicts, ["seam.ts"]);
        assert.deepEqual(attempt.at(-1)?.patch?.generatedConflicts, []);
        assert.strictEqual(attempt[0]?.patch?.worktree, worktree);
      }
      assert.strictEqual(yield* git(worktree, "rev-parse", "MERGE_HEAD"), target);
      assert.strictEqual(yield* git(root, "rev-parse", "HEAD"), source);
      assert.strictEqual(yield* git(root, "status", "--porcelain"), "");
    }),
  ).pipe(Effect.provide(NodeServices.layer)),
);

it.effect(
  "refuses to prepare an older release tag from a checkout containing a newer upstream tag",
  () =>
    Effect.scoped(
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const dir = yield* fs.realPath(yield* fs.makeTempDirectoryScoped());
        const root = path.join(dir, "checkout");
        yield* fs.makeDirectory(root);
        yield* git(root, "init", "-b", "fork");
        yield* git(root, "config", "user.name", "R3 updater test");
        yield* git(root, "config", "user.email", "updater@example.test");
        yield* git(root, "config", "commit.gpgsign", "false");
        yield* git(root, "commit", "--allow-empty", "-qm", "upstream base");
        const target = yield* git(root, "rev-parse", "HEAD");
        yield* git(root, "commit", "--allow-empty", "-qm", "newer upstream");
        yield* git(root, "update-ref", "refs/r3-update/upstream/tags/v1.0.1", "HEAD");
        const paths = yield* Effect.provideService(updatePaths, HostProcess.HomeDirectory, dir);
        const error = yield* prepare({
          root,
          paths,
          report: () => Effect.void,
          pnpm: "unexpected-pnpm",
          skipBuild: undefined,
          forRelease: true,
          release: {
            current: true,
            target,
            from: target,
            installedCommit: undefined,
            release: {
              tag: "v1.0.0",
              name: "Test release",
              highlights: [],
              changes: 1,
              url: "https://example.com",
            },
          },
        }).pipe(Effect.flip);
        assert.include(String(error), "already contains newer upstream tag v1.0.1");
      }),
    ).pipe(Effect.provide(NodeServices.layer)),
);

describe("leftover cleanup", () => {
  it("selects only the updater's other sync worktrees and builds", () => {
    assert.deepEqual(
      parseWorktrees(
        "worktree /repo\nHEAD abc\nbranch refs/heads/main\n\nworktree /w/v2\nHEAD def\n",
      ),
      ["/repo", "/w/v2"],
    );
    assert.deepEqual(
      staleWorktrees(["/repo", "/w/v1", "/w/v2", "/w/v1/nested", "/wx/v1"], "/w", "v2"),
      ["/w/v1"],
    );
    // "Update now" runs from the installed release's worktree; updating from it keeps it.
    assert.deepEqual(staleWorktrees(["/w/v1", "/w/v2", "/w/v3"], "/w", "v3", "/w/v1"), ["/w/v2"]);
    assert.equal(
      updaterPath("/fnm/node-versions/v26/bin/node", "/opt/homebrew/bin/pnpm"),
      "/fnm/node-versions/v26/bin:/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin",
    );
    assert.ok(sameRelease("0.1.14-nightly.20261127.5359", "v0.1.14-nightly.20261127.5359"));
    assert.ok(sameRelease("0.1.14-nightly.20261127.5359.r3.2", "v0.1.14-nightly.20261127.5359"));
    assert.notOk(sameRelease("0.1.14-nightly.20261127.5359.r3.", "v0.1.14-nightly.20261127.5359"));
    assert.notOk(sameRelease("0.1.14-nightly.20261127.53590", "v0.1.14-nightly.20261127.5359"));
    assert.deepEqual(
      staleBuilds(
        ["v1.0.0-abc123", "v2.0.0-def456", "R3-Code-0.1.13-arm64.dmg", "v2.0.0-x"],
        "v2.0.0-def456",
      ),
      ["v1.0.0-abc123"],
    );
  });

  it.effect("removes clean old worktrees and builds but keeps uncommitted work", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const dir = yield* fs.realPath(yield* fs.makeTempDirectoryScoped());
        const root = path.join(dir, "checkout");
        yield* fs.makeDirectory(root);
        yield* git(root, "init", "-b", "fork");
        yield* git(root, "config", "user.name", "R3 updater test");
        yield* git(root, "config", "user.email", "updater@example.test");
        yield* git(root, "config", "commit.gpgsign", "false");
        yield* fs.writeFileString(path.join(root, "a.txt"), "a\n");
        yield* git(root, "add", "a.txt");
        yield* git(root, "commit", "-qm", "a");
        const paths = yield* Effect.provideService(updatePaths, HostProcess.HomeDirectory, dir);
        yield* fs.makeDirectory(paths.worktrees, { recursive: true });
        for (const tag of ["v1", "v2", "v3"]) {
          yield* git(
            root,
            "worktree",
            "add",
            "-q",
            "-b",
            `sync/${tag}`,
            path.join(paths.worktrees, tag),
          );
          yield* fs.writeFileString(path.join(paths.worktrees, `${tag}.artifact.json`), "{}");
        }
        yield* fs.writeFileString(path.join(paths.worktrees, "v2", "a.txt"), "unfinished\n");
        const dist = path.join(dir, "dist");
        for (const name of ["v1-aaaaaa", "v3-bbbbbb", "v3-cccccc"]) {
          yield* fs.makeDirectory(path.join(dist, name), { recursive: true });
        }
        yield* fs.writeFileString(path.join(dist, "manual.dmg"), "");
        yield* pruneLeftovers({
          root,
          paths,
          keepTag: "v3",
          keepDmg: path.join(dist, "v3-cccccc", "R3.dmg"),
          distDir: dist,
        });
        assert.isFalse(yield* fs.exists(path.join(paths.worktrees, "v1")));
        assert.isFalse(yield* fs.exists(path.join(paths.worktrees, "v1.artifact.json")));
        assert.isTrue(yield* fs.exists(path.join(paths.worktrees, "v2", "a.txt")));
        assert.isTrue(yield* fs.exists(path.join(paths.worktrees, "v3")));
        assert.strictEqual(
          yield* git(root, "rev-parse", "--verify", "sync/v1"),
          yield* git(root, "rev-parse", "HEAD"),
        );
        assert.deepEqual((yield* fs.readDirectory(dist)).toSorted(), ["manual.dmg", "v3-cccccc"]);
      }),
    ).pipe(Effect.provide(NodeServices.layer)),
  );
});
