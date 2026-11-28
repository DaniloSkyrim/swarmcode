import * as Console from "effect/Console";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";

import { git, type UpdatePaths } from "./io.ts";
import { R3_DIST_DIR } from "./model.ts";

/** Paths of every worktree in `git worktree list --porcelain` output. */
export const parseWorktrees = (porcelain: string) =>
  porcelain
    .split("\n")
    .filter((line) => line.startsWith("worktree "))
    .map((line) => line.slice("worktree ".length));

/**
 * Sync worktrees the updater made for releases other than the installed one. The checkout the
 * updater runs from is kept too: "Update now" runs the installed release's sync worktree.
 */
export function staleWorktrees(
  worktrees: ReadonlyArray<string>,
  worktreesDir: string,
  keepTag: string,
  running?: string,
) {
  return worktrees.filter(
    (worktree) =>
      worktree !== running &&
      worktree.startsWith(`${worktreesDir}/`) &&
      !worktree.slice(worktreesDir.length + 1).includes("/") &&
      worktree.slice(worktreesDir.length + 1) !== keepTag,
  );
}

const buildDir = /^v\d[\w.-]*-[A-Za-z0-9]{6}$/;

/** Build output folders the updater made, except the one holding the installed DMG. */
export function staleBuilds(names: ReadonlyArray<string>, keep: string | undefined) {
  return names.filter((name) => buildDir.test(name) && name !== keep);
}

/**
 * After an install, drops what older updates left: each release's worktree holds a full
 * dependency install (several GB) and each build about 500 MB. `git worktree remove` refuses a
 * worktree with uncommitted changes, so unfinished merge work is never lost; branches stay.
 */
export const pruneLeftovers = Effect.fn("r3Update.pruneLeftovers")(function* (input: {
  readonly root: string;
  readonly paths: UpdatePaths;
  readonly keepTag: string;
  readonly keepDmg?: string | undefined;
  readonly distDir?: string;
}) {
  const dist = input.distDir ?? R3_DIST_DIR;
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const listed = parseWorktrees(yield* git(input.root, "worktree", "list", "--porcelain"));
  for (const worktree of staleWorktrees(listed, input.paths.worktrees, input.keepTag, input.root)) {
    const removed = yield* git(input.root, "worktree", "remove", worktree).pipe(Effect.exit);
    if (removed._tag === "Failure") {
      yield* Console.log(`Kept ${worktree}: it has uncommitted changes.`);
      continue;
    }
    yield* fs.remove(path.join(input.paths.worktrees, `${path.basename(worktree)}.artifact.json`), {
      force: true,
    });
    yield* Console.log(`Removed old sync worktree ${worktree}.`);
  }
  yield* git(input.root, "worktree", "prune");
  if (!(yield* fs.exists(dist))) return;
  const keep =
    input.keepDmg && path.dirname(path.dirname(input.keepDmg)) === dist
      ? path.basename(path.dirname(input.keepDmg))
      : undefined;
  for (const name of staleBuilds(yield* fs.readDirectory(dist), keep)) {
    yield* fs.remove(path.join(dist, name), { recursive: true, force: true });
    yield* Console.log(`Removed old build ${path.join(dist, name)}.`);
  }
});
