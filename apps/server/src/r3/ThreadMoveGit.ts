import { R3ThreadMoveError, type VcsCreateWorktreeInput } from "@t3tools/contracts";
import { normalizeGitRemoteUrl } from "@t3tools/shared/git";
import * as Effect from "effect/Effect";

import type { ThreadTransferRepository } from "./ThreadTransfer.ts";

/** Runs git in `cwd` and answers its trimmed stdout, or fails with git's own words. */
export type Git = (
  cwd: string,
  args: ReadonlyArray<string>,
  env?: Readonly<Record<string, string>>,
) => Effect.Effect<string, R3ThreadMoveError>;

const refuse = (message: string) => Effect.fail(new R3ThreadMoveError({ message }));

/** Git output, or null when git answered with an error. */
const attempt = (git: Git, cwd: string, args: ReadonlyArray<string>) =>
  git(cwd, args).pipe(Effect.orElseSucceed(() => null));

const transferBranchFor = (threadId: string) =>
  `transfer/${
    threadId
      .replace(/[^A-Za-z0-9._-]+/g, "-")
      .replace(/^[-.]+|[-.]+$/g, "")
      .slice(0, 80)
      .replace(/[-.]+$/g, "") || "thread"
  }`;

/**
 * Readies the thread's checkout to be continued elsewhere without committing anything to the
 * person's branch: pushes the branch, and with `includeUncommitted` pushes a WIP commit of the
 * working tree, built in a separate index, to `transfer/<thread>`. Null outside a repository.
 */
export const prepareSourceRepository = Effect.fn("ThreadMoveGit.prepareSource")(function* (
  git: Git,
  input: {
    readonly cwd: string;
    readonly threadId: string;
    readonly targetLabel: string;
    readonly includeUncommitted: boolean;
    readonly removeFile: (path: string) => Effect.Effect<void>;
  },
) {
  const { cwd } = input;
  if ((yield* attempt(git, cwd, ["rev-parse", "--is-inside-work-tree"])) !== "true") return null;
  const branch = yield* attempt(git, cwd, ["symbolic-ref", "--quiet", "--short", "HEAD"]);
  if (branch === null || branch === "") {
    return yield* refuse("This thread's checkout is on a detached HEAD. Check out a branch first.");
  }
  const configured = yield* attempt(git, cwd, ["config", "--get", `branch.${branch}.remote`]);
  const remote =
    configured === null || configured === "" || configured === "." ? "origin" : configured;
  const remoteUrl = yield* attempt(git, cwd, ["remote", "get-url", remote]);
  if (remoteUrl === null || remoteUrl === "") {
    return yield* refuse(
      `This thread's repository has no "${remote}" remote, so the other machine cannot fetch ${branch}. Add one first.`,
    );
  }
  const commit = yield* git(cwd, ["rev-parse", "HEAD"]);
  const dirty = (yield* git(cwd, ["status", "--porcelain", "--untracked-files=all"])) !== "";
  if (dirty && !input.includeUncommitted) {
    return yield* refuse(
      `This thread's checkout has uncommitted changes. Commit them, or move with includeUncommitted to carry them in a WIP commit on ${transferBranchFor(input.threadId)}.`,
    );
  }
  yield* git(cwd, ["push", "--quiet", remote, `refs/heads/${branch}:refs/heads/${branch}`]).pipe(
    Effect.mapError(
      (error) =>
        new R3ThreadMoveError({
          message: `Could not push ${branch} to ${remote}, so the move stopped. Pull or rebase it, then move again. ${error.message}`,
        }),
    ),
  );
  if (!dirty) return { remoteUrl, branch, commit, uncommitted: null };

  const transferBranch = transferBranchFor(input.threadId);
  const index = yield* git(cwd, [
    "rev-parse",
    "--path-format=absolute",
    "--git-path",
    "r3-move-index",
  ]);
  // A separate index leaves what the person staged alone. HEAD's own dates make a retry with
  // the same changes the same commit, which pushes as a no-op.
  const indexEnv = { GIT_INDEX_FILE: index };
  const tree = yield* Effect.ensuring(
    git(cwd, ["read-tree", "HEAD"], indexEnv).pipe(
      Effect.andThen(git(cwd, ["add", "--all"], indexEnv)),
      Effect.andThen(git(cwd, ["write-tree"], indexEnv)),
    ),
    input.removeFile(index),
  );
  const date = yield* git(cwd, ["log", "-1", "--format=%cI", "HEAD"]);
  const identity = (yield* attempt(git, cwd, ["var", "GIT_AUTHOR_IDENT"])) === null;
  const wip = yield* git(
    cwd,
    [
      "commit-tree",
      tree,
      "-p",
      commit,
      "-m",
      `WIP: uncommitted changes moved to ${input.targetLabel}`,
    ],
    {
      GIT_AUTHOR_DATE: date,
      GIT_COMMITTER_DATE: date,
      ...(identity
        ? {
            GIT_AUTHOR_NAME: "R3 Code",
            GIT_AUTHOR_EMAIL: "r3code@localhost",
            GIT_COMMITTER_NAME: "R3 Code",
            GIT_COMMITTER_EMAIL: "r3code@localhost",
          }
        : {}),
    },
  );
  yield* git(cwd, ["push", "--quiet", remote, `${wip}:refs/heads/${transferBranch}`]).pipe(
    Effect.mapError(
      (error) =>
        new R3ThreadMoveError({
          message: `Could not push the uncommitted changes to ${remote}/${transferBranch}. If that branch is left from an earlier move, delete it there and move again. ${error.message}`,
        }),
    ),
  );
  return { remoteUrl, branch, commit, uncommitted: { branch: transferBranch, commit: wip } };
});

/** This machine's remote with the moved thread's repository, by normalized URL. */
export const matchingRemote = Effect.fn("ThreadMoveGit.matchingRemote")(function* (
  git: Git,
  cwd: string,
  remoteUrl: string,
) {
  const wanted = normalizeGitRemoteUrl(remoteUrl);
  const listed = yield* attempt(git, cwd, ["remote", "-v"]);
  for (const line of (listed ?? "").split("\n")) {
    const [name, url, kind] = line.trim().split(/\s+/);
    if (name && url && kind === "(fetch)" && normalizeGitRemoteUrl(url) === wanted) return name;
  }
  return null;
});

interface WorktreeEntry {
  readonly path: string;
  readonly head: string | null;
  readonly branch: string | null;
}

const parseWorktrees = (porcelain: string): ReadonlyArray<WorktreeEntry> =>
  porcelain
    .split(/\n\n+/)
    .map((block) => {
      const lines = block.split("\n");
      const value = (key: string) =>
        lines.find((line) => line.startsWith(`${key} `))?.slice(key.length + 1) ?? null;
      return { path: value("worktree") ?? "", head: value("HEAD"), branch: value("branch") };
    })
    .filter((entry) => entry.path !== "");

/**
 * Puts the moved branch in a checkout here, from this machine's own clone: the worktree that
 * already has it at the moved commit, or a new worktree. With uncommitted changes, those are
 * restored over it as uncommitted again.
 */
export const checkoutOnTarget = Effect.fn("ThreadMoveGit.checkoutOnTarget")(function* (
  git: Git,
  createWorktree: (input: VcsCreateWorktreeInput) => Effect.Effect<string, R3ThreadMoveError>,
  input: {
    readonly projectRoot: string;
    readonly remote: string;
    readonly repository: ThreadTransferRepository;
  },
) {
  const { projectRoot: root, remote, repository } = input;
  const { branch, commit, uncommitted } = repository;
  yield* git(root, [
    "fetch",
    "--quiet",
    remote,
    `+refs/heads/${branch}:refs/remotes/${remote}/${branch}`,
    ...(uncommitted === null
      ? []
      : [`+refs/heads/${uncommitted.branch}:refs/remotes/${remote}/${uncommitted.branch}`]),
  ]);
  for (const wanted of [commit, uncommitted?.commit]) {
    if (
      wanted !== undefined &&
      (yield* attempt(git, root, ["cat-file", "-e", `${wanted}^{commit}`])) === null
    ) {
      return yield* refuse(
        `${remote} has no commit ${wanted.slice(0, 12)} here. Push it there first.`,
      );
    }
  }
  const worktrees = parseWorktrees(yield* git(root, ["worktree", "list", "--porcelain"]));
  const checkedOut = worktrees.find((entry) => entry.branch === `refs/heads/${branch}`);
  let path: string;
  if (checkedOut !== undefined) {
    if (checkedOut.head !== commit) {
      return yield* refuse(
        `${branch} is checked out at ${checkedOut.path} here on another commit. Bring it to ${commit.slice(0, 12)} or check out another branch there, then move again.`,
      );
    }
    path = checkedOut.path;
  } else {
    const local = yield* attempt(git, root, [
      "rev-parse",
      "--verify",
      "--quiet",
      `refs/heads/${branch}`,
    ]);
    if (local !== null && local !== "" && local !== commit) {
      if ((yield* attempt(git, root, ["merge-base", "--is-ancestor", local, commit])) === null) {
        return yield* refuse(
          `${branch} here has commits the moved thread does not. Push or move them off that branch, then move again.`,
        );
      }
      yield* git(root, ["update-ref", `refs/heads/${branch}`, commit, local]);
    }
    path = yield* createWorktree(
      local !== null && local !== ""
        ? { cwd: root, refName: branch, path: null }
        : { cwd: root, refName: `${remote}/${branch}`, newRefName: branch, path: null },
    );
  }
  if (uncommitted !== null) {
    if ((yield* git(path, ["status", "--porcelain", "--untracked-files=no"])) !== "") {
      return yield* refuse(
        `${path} has its own uncommitted changes here, so the moved ones cannot be restored over them.`,
      );
    }
    yield* git(path, ["restore", `--source=${uncommitted.commit}`, "--worktree", "--", "."]);
  }
  const rootPath = worktrees[0]?.path;
  return { branch, worktreePath: path === rootPath ? null : path };
});
