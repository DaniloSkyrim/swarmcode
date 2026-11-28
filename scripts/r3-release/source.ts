import { UpdateStatus } from "@t3tools/contracts";
import * as Console from "effect/Console";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import { failure, readJson, run } from "../r3-update/io.ts";
import type { R3ReleasePlan } from "./model.ts";

/** Runs a release step; a failure keeps its stdout, where gates like bots:compat report. */
export const tool = (
  env: NodeJS.ProcessEnv,
  cwd: string,
  name: string,
  ...args: ReadonlyArray<string>
) =>
  run(name, args, { cwd, env, isolated: true }).pipe(
    Effect.flatMap(({ stdout, stderr, code }) =>
      code === 0
        ? Effect.succeed(stdout.trim())
        : Effect.fail(
            failure(
              `${name} ${args.join(" ")}`,
              [stdout.trim().slice(-6000), stderr.trim().slice(-2000)].filter(Boolean).join("\n") ||
                `exit ${code}`,
            ),
          ),
    ),
  );

export function matchesReadySource(
  status: UpdateStatus | undefined,
  worktree: string,
  commit: string,
  plan: R3ReleasePlan,
) {
  return (
    status?.phase === "ready" &&
    status.dryRun &&
    status.worktree === worktree &&
    status.sourceCommit === commit &&
    status.targetTag === plan.upstreamTag
  );
}

export const resolveReleaseSource = Effect.fn("r3Release.resolveSource")(function* (input: {
  readonly root: string;
  readonly worktree: string | undefined;
  readonly readyStatus: string | undefined;
  readonly commit: string | undefined;
  readonly plan: R3ReleasePlan;
  readonly env: NodeJS.ProcessEnv;
}) {
  const fs = yield* FileSystem.FileSystem;
  const git = (cwd: string, ...args: ReadonlyArray<string>) => tool(input.env, cwd, "git", ...args);
  if (!input.worktree || !input.readyStatus) {
    if (!input.commit)
      return yield* failure(
        "select release source",
        "specify --commit or a verified sync worktree",
      );
    return yield* git(
      input.root,
      "rev-parse",
      "--verify",
      "--end-of-options",
      `${input.commit}^{commit}`,
    );
  }

  const worktree = yield* fs.realPath(input.worktree);
  const common = ["rev-parse", "--path-format=absolute", "--git-common-dir"];
  if ((yield* git(worktree, ...common)) !== (yield* git(input.root, ...common))) {
    return yield* failure("verify R3 sync worktree", `${worktree} belongs to another repository`);
  }
  const commit = yield* git(worktree, "rev-parse", "HEAD");
  const status = yield* readJson(UpdateStatus, input.readyStatus);
  if (
    !matchesReadySource(status, worktree, commit, input.plan) ||
    (yield* git(worktree, "status", "--porcelain", "--untracked-files=normal"))
  ) {
    return yield* failure(
      "verify R3 sync worktree",
      "rerun the upstream dry run and use its unchanged ready commit",
    );
  }
  return commit;
});

export const detachedReleaseWorktree = Effect.fn("r3Release.detachedWorktree")(function* (
  repo: string,
  commit: string,
  env: NodeJS.ProcessEnv,
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const temp = yield* fs.makeTempDirectoryScoped({
    directory: path.dirname(repo),
    prefix: "r3-release-build-",
  });
  const worktree = path.join(temp, "source");
  yield* Effect.acquireRelease(
    tool(env, repo, "git", "worktree", "add", "--detach", worktree, commit),
    () =>
      tool(env, repo, "git", "worktree", "remove", "--force", worktree).pipe(
        Effect.catch(() =>
          Console.error(`Could not remove the temporary Git worktree registration for ${worktree}`),
        ),
      ),
  );
  return worktree;
});
