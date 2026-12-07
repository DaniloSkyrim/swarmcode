import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import type { AgySwarmLandResult, AgySwarmMemberName } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import { ChildProcess, ChildProcessSpawner } from "effect/process";
import * as Stream from "effect/Stream";

import {
  assertSafeGitRef,
  type ConsolidatorGitRunner,
  isGitMergeTreeWriteTreeSupported,
  landBatch,
  parseGitVersion,
  parseMergeTreeZOutput,
  parsePorcelainDirtyFiles,
  truncateUtf8,
  worktreeDiff,
  worktreePreview,
} from "./swarmWorktreeConsolidator.ts";

const memberName = (s: string) => s as AgySwarmMemberName;

const makeRealGitRunner =
  (spawner: ChildProcessSpawner.ChildProcessSpawner["Service"]): ConsolidatorGitRunner =>
  (cwd, args) =>
    Effect.scoped(
      Effect.gen(function* () {
        const child = yield* spawner.spawn(
          ChildProcess.make("git", [...args], {
            cwd,
            stdout: "pipe",
            stderr: "pipe",
          }),
        );
        const [stdout, stderr, exitCode] = yield* Effect.all(
          [
            Stream.mkString(Stream.decodeText(child.stdout)),
            Stream.mkString(Stream.decodeText(child.stderr)),
            child.exitCode,
          ],
          { concurrency: 3 },
        );
        return { stdout, stderr, exitCode: Number(exitCode) };
      }),
    ).pipe(
      Effect.catch((error) => Effect.succeed({ stdout: "", stderr: String(error), exitCode: 1 })),
    );

it("parses git versions, porcelain dirty status, merge-tree NUL output, and UTF-8 truncation", () => {
  assert.deepStrictEqual(parseGitVersion("git version 2.47.1.windows.1"), [2, 47]);
  assert.isTrue(isGitMergeTreeWriteTreeSupported("git version 2.38.0"));
  assert.isFalse(isGitMergeTreeWriteTreeSupported("git version 2.37.9"));

  assert.deepStrictEqual(
    parsePorcelainDirtyFiles(" M src/a.ts\n?? untracked.txt\nR  old.ts -> new.ts\n"),
    ["src/a.ts", "untracked.txt", "new.ts"],
  );

  const oid = "a".repeat(40);
  const parsed = parseMergeTreeZOutput(`${oid}\0src/conflict.ts\0src/other.ts\0\0CONFLICT info`);
  assert.strictEqual(parsed.treeOid, oid);
  assert.deepStrictEqual(parsed.conflicts, ["src/conflict.ts", "src/other.ts"]);

  const trunc = truncateUtf8("hello 🚀 world", 8);
  assert.isTrue(trunc.truncated);
  assert.isAtMost(Buffer.byteLength(trunc.text, "utf8"), 8);
});

it.effect(
  "previews clean & inter-branch conflicting worktrees via real git merge-tree and temp-worktree fallback",
  () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
      const gitRunner = makeRealGitRunner(spawner);

      const runGitOrThrow = (cwd: string, args: ReadonlyArray<string>) =>
        gitRunner(cwd, args).pipe(
          Effect.tap((res) =>
            Effect.sync(() => {
              assert.strictEqual(res.exitCode, 0, `git ${args.join(" ")} failed: ${res.stderr}`);
            }),
          ),
        );

      const rootDir = yield* fs.makeTempDirectory({ prefix: "t3-swarm-wt-consolidator-" });
      const repoDir = path.join(rootDir, "repo");
      const wtA = path.join(rootDir, "wt-a");
      const wtB = path.join(rootDir, "wt-b");
      const wtC = path.join(rootDir, "wt-c");

      yield* Effect.gen(function* () {
        yield* fs.makeDirectory(repoDir, { recursive: true });
        yield* runGitOrThrow(repoDir, ["init", "-b", "main"]);
        yield* runGitOrThrow(repoDir, ["config", "user.email", "test@t3.codes"]);
        yield* runGitOrThrow(repoDir, ["config", "user.name", "Test"]);
        yield* fs.writeFileString(path.join(repoDir, "shared.txt"), "line1\nline2\n");
        yield* fs.writeFileString(path.join(repoDir, "only-a.txt"), "base\n");
        yield* runGitOrThrow(repoDir, ["add", "."]);
        yield* runGitOrThrow(repoDir, ["commit", "-m", "init"]);

        yield* runGitOrThrow(repoDir, ["worktree", "add", "-b", "swarm/worker-a", wtA, "main"]);
        yield* fs.writeFileString(path.join(wtA, "shared.txt"), "worker-a change\nline2\n");
        yield* fs.writeFileString(path.join(wtA, "only-a.txt"), "base\nfrom a\n");
        yield* runGitOrThrow(wtA, ["add", "."]);
        yield* runGitOrThrow(wtA, ["commit", "-m", "worker a"]);

        yield* runGitOrThrow(repoDir, ["worktree", "add", "-b", "swarm/worker-b", wtB, "main"]);
        yield* fs.writeFileString(path.join(wtB, "only-b.txt"), "hello from b\n");
        yield* runGitOrThrow(wtB, ["add", "."]);
        yield* runGitOrThrow(wtB, ["commit", "-m", "worker b"]);

        yield* runGitOrThrow(repoDir, ["worktree", "add", "-b", "swarm/worker-c", wtC, "main"]);
        yield* fs.writeFileString(
          path.join(wtC, "shared.txt"),
          "worker-c conflicting change\nline2\n",
        );
        yield* runGitOrThrow(wtC, ["add", "."]);
        yield* runGitOrThrow(wtC, ["commit", "-m", "worker c"]);

        // 1. Multi-branch preview catches inter-branch conflict between worker-a and worker-c
        const preview = yield* worktreePreview({
          coordinatorDir: repoDir,
          baseBranch: "main",
          worktrees: [
            { name: memberName("worker-a"), branch: "swarm/worker-a", worktreePath: wtA },
            { name: memberName("worker-b"), branch: "swarm/worker-b", worktreePath: wtB },
            { name: memberName("worker-c"), branch: "swarm/worker-c", worktreePath: wtC },
          ],
          gitRunner,
        });

        assert.isFalse(preview.coordinatorDirty);
        assert.lengthOf(preview.items, 3);
        assert.isTrue(preview.items[0]!.clean);
        assert.strictEqual(preview.items[0]!.aheadCommits, 1);
        assert.strictEqual(preview.items[0]!.diffStat.filesChanged, 2);
        assert.isTrue(preview.items[1]!.clean);
        assert.isFalse(preview.items[2]!.clean);
        assert.include(preview.items[2]!.conflicts, "shared.txt");

        // 2. worktreeDiff returns files + bounded diff + dirty detection
        yield* fs.writeFileString(path.join(wtB, "scratch.tmp"), "dirty");
        const diff = yield* worktreeDiff({
          name: memberName("worker-b"),
          branch: "swarm/worker-b",
          worktreePath: wtB,
          baseRef: "main",
          maxBytes: 64,
          gitRunner,
        });
        assert.isTrue(diff.dirty);
        assert.include(diff.dirtyFiles, "scratch.tmp");
        assert.strictEqual(diff.files[0]?.path, "only-b.txt");
        assert.strictEqual(diff.files[0]?.status, "A");
        assert.isTrue(diff.truncated);

        // 3. Git < 2.38 fallback uses temp-worktree and cleans it up in Effect.ensuring
        const oldGitRunner: ConsolidatorGitRunner = (cwd, args) =>
          args[0] === "--version"
            ? Effect.succeed({ stdout: "git version 2.35.0", stderr: "", exitCode: 0 })
            : gitRunner(cwd, args);
        const fallbackTempRoot = path.join(rootDir, "fallback-tmp");
        yield* fs.makeDirectory(fallbackTempRoot, { recursive: true });
        const fallbackPreview = yield* worktreePreview({
          coordinatorDir: repoDir,
          baseBranch: "main",
          worktrees: [
            { name: memberName("worker-a"), branch: "swarm/worker-a", worktreePath: wtA },
          ],
          gitRunner: oldGitRunner,
          tempRootDir: fallbackTempRoot,
        });
        assert.strictEqual(fallbackPreview.items[0]?.previewMethod, "temp-worktree");
        assert.isTrue(fallbackPreview.items[0]?.clean);
        const leftover = yield* fs.readDirectory(fallbackTempRoot);
        assert.deepStrictEqual(leftover, []);
      }).pipe(
        Effect.ensuring(fs.remove(rootDir, { recursive: true, force: true }).pipe(Effect.ignore)),
      );
    }).pipe(Effect.provide(NodeServices.layer)),
);

it.effect(
  "landBatch stops on conflict preserving already-landed commits and reports skipped branches",
  () =>
    Effect.gen(function* () {
      const called: string[] = [];
      const result = yield* landBatch(
        {
          names: [memberName("a"), memberName("b"), memberName("c")],
          strategy: "squash",
          killAfter: true,
          stopOnConflict: true,
        },
        ({ name, strategy }): Effect.Effect<AgySwarmLandResult> => {
          called.push(name);
          if (name === "a") {
            return Effect.succeed({
              landed: true,
              commitHash: "1111111",
              strategy,
              message: "Landed a",
            });
          }
          return Effect.succeed({
            landed: false,
            strategy,
            conflicts: ["src/shared.ts"],
            message: "Conflict in src/shared.ts",
          });
        },
      );

      assert.deepStrictEqual(called, ["a", "b"]);
      assert.deepStrictEqual(result.landedNames, ["a"]);
      assert.strictEqual(result.failedName, "b");
      assert.deepStrictEqual(result.skippedNames, ["c"]);
      assert.strictEqual(result.results[2]?.skipped, true);
    }),
);

it.effect(
  "rejects option-injection git refs before spawning git and preserves exact stats on renamed files",
  () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
      const gitRunner = makeRealGitRunner(spawner);

      // Direct ref validator checks
      assert.strictEqual(assertSafeGitRef("main", "baseBranch"), "main");
      assert.strictEqual(assertSafeGitRef("swarm/worker-a", "branch"), "swarm/worker-a");
      assert.throws(() => assertSafeGitRef("--output=/tmp/pwned", "baseRef"));
      assert.throws(() => assertSafeGitRef("-n", "branch"));
      assert.throws(() => assertSafeGitRef("main..other", "baseRef"));
      assert.throws(() => assertSafeGitRef("HEAD@{1}", "baseRef"));
      assert.throws(() => assertSafeGitRef("HEAD~1", "baseRef"));
      assert.throws(() => assertSafeGitRef("refs/heads/foo.lock", "branch"));
      assert.throws(() => assertSafeGitRef("bad branch", "branch"));
      assert.throws(() => assertSafeGitRef("", "branch"));

      const rootDir = yield* fs.makeTempDirectory({ prefix: "t3-swarm-wt-security-" });
      const repoDir = path.join(rootDir, "repo");
      const wtRename = path.join(rootDir, "wt-rename");
      const injectedOutFile = path.join(rootDir, "pwned.txt");

      yield* Effect.gen(function* () {
        const runGitOrThrow = (cwd: string, args: ReadonlyArray<string>) =>
          gitRunner(cwd, args).pipe(
            Effect.tap((res) =>
              Effect.sync(() => {
                assert.strictEqual(res.exitCode, 0, `git ${args.join(" ")} failed: ${res.stderr}`);
              }),
            ),
          );

        yield* fs.makeDirectory(repoDir, { recursive: true });
        yield* runGitOrThrow(repoDir, ["init", "-b", "main"]);
        yield* runGitOrThrow(repoDir, ["config", "user.email", "test@t3.codes"]);
        yield* runGitOrThrow(repoDir, ["config", "user.name", "Test"]);
        yield* fs.writeFileString(
          path.join(repoDir, "rename_me.txt"),
          "alpha\nbeta\ngamma\ndelta\nepsilon\n",
        );
        yield* runGitOrThrow(repoDir, ["add", "."]);
        yield* runGitOrThrow(repoDir, ["commit", "-m", "init"]);

        yield* runGitOrThrow(repoDir, [
          "worktree",
          "add",
          "-b",
          "swarm/rename-worker",
          wtRename,
          "main",
        ]);
        yield* runGitOrThrow(wtRename, ["mv", "rename_me.txt", "renamed.txt"]);
        yield* fs.writeFileString(
          path.join(wtRename, "renamed.txt"),
          "alpha\nbeta\ngamma\ndelta\nepsilon\nadded-line\n",
        );
        yield* runGitOrThrow(wtRename, ["add", "."]);
        yield* runGitOrThrow(wtRename, ["commit", "-m", "rename with edit"]);

        // 1. --output=<path> injection in worktreeDiff & worktreePreview MUST fail before spawning git
        let spawned = false;
        const trackingRunner: ConsolidatorGitRunner = (cwd, args) => {
          spawned = true;
          return gitRunner(cwd, args);
        };
        const diffRes = yield* worktreeDiff({
          name: memberName("rename-worker"),
          branch: "swarm/rename-worker",
          worktreePath: wtRename,
          baseRef: `--output=${injectedOutFile}`,
          gitRunner: trackingRunner,
        }).pipe(Effect.result);
        assert.strictEqual(diffRes._tag, "Failure");
        assert.isFalse(spawned, "git must not be spawned on invalid baseRef");
        assert.isFalse(
          yield* fs.exists(injectedOutFile),
          "injected output file must not be written",
        );

        const previewRes = yield* worktreePreview({
          coordinatorDir: repoDir,
          baseBranch: "main",
          worktrees: [
            {
              name: memberName("bad-worker"),
              branch: `--output=${injectedOutFile}`,
              worktreePath: wtRename,
            },
          ],
          gitRunner: trackingRunner,
        }).pipe(Effect.result);
        assert.strictEqual(previewRes._tag, "Failure");
        assert.isFalse(spawned, "git must not be spawned on invalid worker branch");
        assert.isFalse(yield* fs.exists(injectedOutFile));

        // 2. Renamed files keep exact additions/deletions on destination path with no bogus duplicate
        const diff = yield* worktreeDiff({
          name: memberName("rename-worker"),
          branch: "swarm/rename-worker",
          worktreePath: wtRename,
          baseRef: "main",
          gitRunner,
        });
        assert.lengthOf(diff.files, 1);
        assert.strictEqual(diff.files[0]?.path, "renamed.txt");
        assert.isTrue(diff.files[0]?.status.startsWith("R"));
        assert.strictEqual(diff.files[0]?.additions, 1);
        assert.strictEqual(diff.files[0]?.deletions, 0);
      }).pipe(
        Effect.ensuring(fs.remove(rootDir, { recursive: true, force: true }).pipe(Effect.ignore)),
      );
    }).pipe(Effect.provide(NodeServices.layer)),
);
