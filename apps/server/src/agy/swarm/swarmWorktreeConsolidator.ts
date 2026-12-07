// Swarm v2 worktree consolidation engine: non-mutating conflict dry-run preview
// (`git merge-tree --write-tree -z --name-only` with Git < 2.38 detached temp-worktree fallback),
// structured bounded per-worker diff inspection, and ordered sequential batch landing.
import * as NodeOS from "node:os";

import type {
  AgySwarmLandBatchItemResult,
  AgySwarmLandBatchResult,
  AgySwarmLandResult,
  AgySwarmLandStrategy,
  AgySwarmMemberName,
  AgySwarmWorktreeDiffFile,
  AgySwarmWorktreeDiffResult,
  AgySwarmWorktreeDiffStat,
  AgySwarmWorktreePreviewItem,
  AgySwarmWorktreePreviewResult,
} from "@t3tools/contracts";
import { randomUuidV4 } from "@t3tools/provider-core/server/randomUuid";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

export interface ConsolidatorGitResult {
  readonly stdout: string;
  readonly stderr: string;
  readonly exitCode: number;
}

export type ConsolidatorGitRunner = (
  cwd: string,
  args: ReadonlyArray<string>,
) => Effect.Effect<ConsolidatorGitResult>;

export interface WorktreePreviewTarget {
  readonly name: AgySwarmMemberName;
  readonly branch: string;
  readonly worktreePath: string;
}

const DEFAULT_WORKTREE_DIFF_MAX_BYTES = 128 * 1024;
const GIT_OID_HEX_PATTERN = /^[0-9a-f]{40,64}$/iu;
const UNSAFE_GIT_REF_CONTROL_OR_SPACE_RE = /[\u0000-\u001f\u007f\s]/u;
const UNSAFE_GIT_REF_META_RE = /[~^:?*[\\]/u;

export class InvalidGitRefError extends Schema.TaggedError<InvalidGitRefError>()(
  "InvalidGitRefError",
  { reason: Schema.String },
) {
  override get message(): string {
    return this.reason;
  }
}

/**
 * Validates that a git ref, branch name, or object OID is safe to pass to `git`
 * without option injection (`-` prefix), range smuggling (`..`), or malformed ref syntax.
 */
export function assertSafeGitRef(ref: string, label = "git ref"): string {
  if (typeof ref !== "string" || ref.length === 0) {
    throw new InvalidGitRefError({ reason: `Invalid ${label}: ref must not be empty.` });
  }
  if (ref.startsWith("-")) {
    throw new InvalidGitRefError({
      reason: `Invalid ${label} "${ref}": ref must not start with "-".`,
    });
  }
  if (UNSAFE_GIT_REF_CONTROL_OR_SPACE_RE.test(ref)) {
    throw new InvalidGitRefError({
      reason: `Invalid ${label}: ref must not contain whitespace or control characters.`,
    });
  }
  if (ref === "@" || ref.includes("..") || ref.includes("@{")) {
    throw new InvalidGitRefError({
      reason: `Invalid ${label} "${ref}": disallowed git ref sequence.`,
    });
  }
  if (UNSAFE_GIT_REF_META_RE.test(ref)) {
    throw new InvalidGitRefError({
      reason: `Invalid ${label} "${ref}": disallowed git ref character.`,
    });
  }
  if (ref.startsWith("/") || ref.endsWith("/") || ref.includes("//") || ref.endsWith(".")) {
    throw new InvalidGitRefError({ reason: `Invalid ${label} "${ref}": malformed git ref path.` });
  }
  for (const segment of ref.split("/")) {
    if (segment.length === 0 || segment.startsWith(".") || segment.endsWith(".lock")) {
      throw new InvalidGitRefError({
        reason: `Invalid ${label} "${ref}": disallowed git ref component.`,
      });
    }
  }
  return ref;
}

const isInvalidGitRefError = Schema.is(InvalidGitRefError);

const validateSafeGitRef = (
  ref: string,
  label: string,
): Effect.Effect<string, InvalidGitRefError> =>
  Effect.try({
    try: () => assertSafeGitRef(ref, label),
    catch: (error) =>
      isInvalidGitRefError(error) ? error : new InvalidGitRefError({ reason: String(error) }),
  });

export function parseGitVersion(versionStdout: string): readonly [number, number] | null {
  const match = /\bgit\s+version\s+(\d+)\.(\d+)/iu.exec(versionStdout);
  if (match === null || match[1] === undefined || match[2] === undefined) return null;
  const major = Number.parseInt(match[1], 10);
  const minor = Number.parseInt(match[2], 10);
  if (Number.isNaN(major) || Number.isNaN(minor)) return null;
  return [major, minor] as const;
}

export function isGitMergeTreeWriteTreeSupported(versionStdout: string): boolean {
  const parsed = parseGitVersion(versionStdout);
  if (parsed === null) return false;
  const [major, minor] = parsed;
  return major > 2 || (major === 2 && minor >= 38);
}

export function parsePorcelainDirtyFiles(stdout: string): string[] {
  const files: string[] = [];
  const seen = new Set<string>();
  for (const rawLine of stdout.split(/\r?\n/u)) {
    if (rawLine.length < 4) continue;
    let filePart = rawLine.slice(3).trim();
    if (filePart.includes(" -> ")) {
      const arrowIdx = filePart.lastIndexOf(" -> ");
      filePart = filePart.slice(arrowIdx + 4).trim();
    }
    if (filePart.startsWith('"') && filePart.endsWith('"') && filePart.length >= 2) {
      filePart = filePart.slice(1, -1);
    }
    if (filePart.length > 0 && !seen.has(filePart)) {
      seen.add(filePart);
      files.push(filePart);
    }
  }
  return files;
}

export function parseNumstat(stdout: string): {
  readonly stat: AgySwarmWorktreeDiffStat;
  readonly byFile: ReadonlyMap<string, { readonly additions: number; readonly deletions: number }>;
} {
  let filesChanged = 0;
  let insertions = 0;
  let deletions = 0;
  const byFile = new Map<string, { readonly additions: number; readonly deletions: number }>();

  const record = (addRaw: string, delRaw: string, filePath: string): void => {
    const trimmedPath = filePath.trim();
    if (trimmedPath.length === 0) return;
    const additions = addRaw === "-" ? 0 : Math.max(0, Number.parseInt(addRaw, 10) || 0);
    const del = delRaw === "-" ? 0 : Math.max(0, Number.parseInt(delRaw, 10) || 0);
    filesChanged += 1;
    insertions += additions;
    deletions += del;
    byFile.set(trimmedPath, { additions, deletions: del });
  };

  if (stdout.includes("\0")) {
    const tokens = stdout.split("\0");
    let i = 0;
    while (i < tokens.length) {
      const token = tokens[i]!;
      i += 1;
      if (token.length === 0) continue;
      const parts = token.split("\t");
      if (parts.length < 3) continue;
      const addRaw = parts[0]!;
      const delRaw = parts[1]!;
      let filePath = parts.slice(2).join("\t");
      if (filePath.length === 0) {
        // Under `-z`, git emits `<add>\t<del>\t\0<oldPath>\0<newPath>\0` for renames/copies.
        const oldPath = tokens[i] ?? "";
        const newPath = tokens[i + 1] ?? "";
        i += 2;
        filePath = newPath.length > 0 ? newPath : oldPath;
      }
      record(addRaw, delRaw, filePath);
    }
  } else {
    for (const rawLine of stdout.split(/\r?\n/u)) {
      const line = rawLine.trim();
      if (line.length === 0) continue;
      const parts = line.split("\t");
      if (parts.length < 3) continue;
      record(parts[0]!, parts[1]!, parts.slice(2).join("\t"));
    }
  }

  return {
    stat: { filesChanged, insertions, deletions },
    byFile,
  };
}

function parseNameStatus(
  stdout: string,
): ReadonlyArray<{ readonly status: string; readonly path: string }> {
  const out: Array<{ readonly status: string; readonly path: string }> = [];
  if (stdout.includes("\0")) {
    const tokens = stdout.split("\0");
    let i = 0;
    while (i < tokens.length) {
      const status = (tokens[i] ?? "").trim();
      i += 1;
      if (status.length === 0) continue;
      if (status.startsWith("R") || status.startsWith("C")) {
        const oldPath = tokens[i] ?? "";
        const newPath = tokens[i + 1] ?? "";
        i += 2;
        const filePath = (newPath.length > 0 ? newPath : oldPath).trim();
        if (filePath.length > 0) {
          out.push({ status, path: filePath });
        }
      } else {
        const filePath = (tokens[i] ?? "").trim();
        i += 1;
        if (filePath.length > 0) {
          out.push({ status, path: filePath });
        }
      }
    }
    return out;
  }

  for (const rawLine of stdout.split(/\r?\n/u)) {
    const line = rawLine.trim();
    if (line.length === 0) continue;
    const parts = line.split("\t");
    if (parts.length < 2) continue;
    const status = parts[0]!.trim();
    const filePath = (parts.length >= 3 ? parts[2] : parts[1])!.trim();
    if (status.length > 0 && filePath.length > 0) {
      out.push({ status, path: filePath });
    }
  }
  return out;
}

/**
 * Parses `git merge-tree --write-tree -z --name-only` NUL-delimited output:
 * - Token 0 is the merged tree OID.
 * - On conflict (exit code 1), tokens 1..k up to the first empty token `""` are conflicted file paths.
 */
export function parseMergeTreeZOutput(stdout: string): {
  readonly treeOid: string | null;
  readonly conflicts: string[];
} {
  const tokens = stdout.split("\0");
  const rawOid = tokens[0]?.trim() ?? "";
  const treeOid = GIT_OID_HEX_PATTERN.test(rawOid) ? rawOid : null;
  const conflicts: string[] = [];
  const seen = new Set<string>();
  for (let i = 1; i < tokens.length; i++) {
    const token = tokens[i]!;
    if (token === "") break;
    const trimmed = token.trim();
    if (trimmed.length > 0 && !seen.has(trimmed)) {
      seen.add(trimmed);
      conflicts.push(trimmed);
    }
  }
  return { treeOid, conflicts };
}

export function truncateUtf8(
  text: string,
  maxBytes: number,
): { readonly text: string; readonly truncated: boolean } {
  const limit = Math.max(1, Math.floor(maxBytes));
  const buf = Buffer.from(text, "utf8");
  if (buf.byteLength <= limit) {
    return { text, truncated: false };
  }
  let end = limit;
  while (end > 0 && (buf[end]! & 0xc0) === 0x80) {
    end -= 1;
  }
  return {
    text: buf.subarray(0, end).toString("utf8"),
    truncated: true,
  };
}

function joinTempDir(root: string, leaf: string): string {
  const trimmed = root.replace(/[\\/]+$/u, "");
  const sep = trimmed.includes("\\") ? "\\" : "/";
  return `${trimmed}${sep}${leaf}`;
}

const runTempWorktreeConflictDryRun = Effect.fn("SwarmWorktreeConsolidator.tempWorktreeDryRun")(
  function* (input: {
    readonly coordinatorDir: string;
    readonly baseRef: string;
    readonly branch: string;
    readonly gitRunner: ConsolidatorGitRunner;
    readonly tempRootDir?: string | undefined;
  }) {
    const baseRef = yield* validateSafeGitRef(input.baseRef, "baseRef");
    const branch = yield* validateSafeGitRef(input.branch, "branch");
    const nonce = yield* randomUuidV4;
    const fsOpt = yield* Effect.serviceOption(FileSystem.FileSystem);
    const tempDir = joinTempDir(
      input.tempRootDir ?? NodeOS.tmpdir(),
      `t3-swarm-preview-${nonce.slice(0, 12)}`,
    );
    const cleanup = Effect.gen(function* () {
      yield* input
        .gitRunner(input.coordinatorDir, ["worktree", "remove", "--force", tempDir])
        .pipe(Effect.ignore);
      if (Option.isSome(fsOpt)) {
        yield* fsOpt.value.remove(tempDir, { recursive: true, force: true }).pipe(Effect.ignore);
      }
    });

    return yield* Effect.gen(function* () {
      const addRes = yield* input.gitRunner(input.coordinatorDir, [
        "worktree",
        "add",
        "--detach",
        "--end-of-options",
        tempDir,
        baseRef,
      ]);
      if (addRes.exitCode !== 0) {
        return {
          clean: false,
          conflicts: [] as string[],
          error: addRes.stderr.trim() || addRes.stdout.trim() || "Failed to create temp worktree.",
        };
      }
      const mergeRes = yield* input.gitRunner(tempDir, [
        "merge",
        "--no-commit",
        "--no-ff",
        "--end-of-options",
        branch,
      ]);
      if (mergeRes.exitCode === 0) {
        return { clean: true, conflicts: [] as string[], error: undefined };
      }
      const conflictRes = yield* input.gitRunner(tempDir, [
        "diff",
        "--name-only",
        "--diff-filter=U",
      ]);
      const conflicts = conflictRes.stdout
        .split(/\r?\n/u)
        .map((line) => line.trim())
        .filter((line) => line.length > 0);
      return {
        clean: false,
        conflicts,
        error:
          conflicts.length > 0
            ? undefined
            : mergeRes.stderr.trim() || mergeRes.stdout.trim() || "Merge dry-run failed.",
      };
    }).pipe(Effect.ensuring(cleanup));
  },
);

/**
 * Non-mutating conflict & diff preview for one or more swarm worker worktrees.
 * Checks dirty/untracked files on BOTH coordinator and worker workspaces, calculates
 * ahead commit counts + diff stats, and chains virtual tree OIDs sequentially when
 * Git >= 2.38 `merge-tree --write-tree` is available so inter-branch conflicts are caught.
 */
export const worktreePreview = Effect.fn("SwarmWorktreeConsolidator.worktreePreview")(
  function* (input: {
    readonly coordinatorDir: string;
    readonly baseBranch: string;
    readonly worktrees: ReadonlyArray<WorktreePreviewTarget>;
    readonly strategy?: AgySwarmLandStrategy | undefined;
    readonly gitRunner: ConsolidatorGitRunner;
    readonly tempRootDir?: string | undefined;
  }) {
    const baseBranch = yield* validateSafeGitRef(input.baseBranch, "baseBranch");
    for (const wt of input.worktrees) {
      yield* validateSafeGitRef(wt.branch, `worktree branch (${wt.name})`);
    }

    const [coordStatusRes, versionRes, baseOidRes] = yield* Effect.all([
      input.gitRunner(input.coordinatorDir, ["status", "--porcelain"]),
      input.gitRunner(input.coordinatorDir, ["--version"]),
      input.gitRunner(input.coordinatorDir, [
        "rev-parse",
        "--verify",
        "--end-of-options",
        baseBranch,
      ]),
    ]);

    const coordinatorDirtyFiles =
      coordStatusRes.exitCode === 0 ? parsePorcelainDirtyFiles(coordStatusRes.stdout) : [];
    const coordinatorDirty = coordinatorDirtyFiles.length > 0;
    const canUseMergeTree =
      versionRes.exitCode === 0 && isGitMergeTreeWriteTreeSupported(versionRes.stdout);
    const rawBaseCommitOid =
      baseOidRes.exitCode === 0 && baseOidRes.stdout.trim().length > 0
        ? baseOidRes.stdout.trim()
        : baseBranch;
    const baseCommitOid = yield* validateSafeGitRef(rawBaseCommitOid, "baseCommitOid");

    let chainedTreeOid: string | null = null;
    const items: AgySwarmWorktreePreviewItem[] = [];

    for (const wt of input.worktrees) {
      const [wtStatusRes, aheadRes, numstatRes] = yield* Effect.all([
        input.gitRunner(wt.worktreePath, ["status", "--porcelain"]),
        input.gitRunner(input.coordinatorDir, [
          "rev-list",
          "--count",
          "--end-of-options",
          `${baseBranch}..${wt.branch}`,
          "--",
        ]),
        input.gitRunner(input.coordinatorDir, [
          "diff",
          "--numstat",
          "-z",
          "--end-of-options",
          `${baseBranch}...${wt.branch}`,
          "--",
        ]),
      ]);

      const dirtyFiles =
        wtStatusRes.exitCode === 0 ? parsePorcelainDirtyFiles(wtStatusRes.stdout) : [];
      const dirty = dirtyFiles.length > 0;
      const aheadCommits =
        aheadRes.exitCode === 0 ? Math.max(0, Number.parseInt(aheadRes.stdout.trim(), 10) || 0) : 0;
      const { stat: diffStat } =
        numstatRes.exitCode === 0
          ? parseNumstat(numstatRes.stdout)
          : { stat: { filesChanged: 0, insertions: 0, deletions: 0 } };

      if (aheadCommits === 0) {
        items.push({
          name: wt.name,
          branch: wt.branch,
          worktreePath: wt.worktreePath,
          baseBranch: input.baseBranch,
          aheadCommits: 0,
          dirty,
          dirtyFiles,
          coordinatorDirty,
          coordinatorDirtyFiles,
          clean: !dirty && !coordinatorDirty,
          conflicts: [],
          diffStat,
          previewMethod: "skipped",
        });
        continue;
      }

      if (canUseMergeTree) {
        const safeChainedTreeOid =
          chainedTreeOid !== null ? yield* validateSafeGitRef(chainedTreeOid, "treeOid") : null;
        let mergeTreeRes =
          safeChainedTreeOid !== null
            ? yield* input.gitRunner(input.coordinatorDir, [
                "merge-tree",
                "--write-tree",
                "-z",
                "--name-only",
                `--merge-base=${baseCommitOid}`,
                "--end-of-options",
                safeChainedTreeOid,
                wt.branch,
              ])
            : yield* input.gitRunner(input.coordinatorDir, [
                "merge-tree",
                "--write-tree",
                "-z",
                "--name-only",
                "--end-of-options",
                baseCommitOid,
                wt.branch,
              ]);

        if (safeChainedTreeOid !== null && mergeTreeRes.exitCode > 1) {
          mergeTreeRes = yield* input.gitRunner(input.coordinatorDir, [
            "merge-tree",
            "--write-tree",
            "-z",
            "--name-only",
            "--end-of-options",
            baseCommitOid,
            wt.branch,
          ]);
        }

        if (mergeTreeRes.exitCode === 0) {
          const parsed = parseMergeTreeZOutput(mergeTreeRes.stdout);
          if (parsed.treeOid !== null) {
            chainedTreeOid = yield* validateSafeGitRef(parsed.treeOid, "treeOid");
          }
          items.push({
            name: wt.name,
            branch: wt.branch,
            worktreePath: wt.worktreePath,
            baseBranch: input.baseBranch,
            aheadCommits,
            dirty,
            dirtyFiles,
            coordinatorDirty,
            coordinatorDirtyFiles,
            clean: !dirty && !coordinatorDirty,
            conflicts: [],
            diffStat,
            previewMethod: "merge-tree",
          });
        } else if (mergeTreeRes.exitCode === 1) {
          const parsed = parseMergeTreeZOutput(mergeTreeRes.stdout);
          items.push({
            name: wt.name,
            branch: wt.branch,
            worktreePath: wt.worktreePath,
            baseBranch: input.baseBranch,
            aheadCommits,
            dirty,
            dirtyFiles,
            coordinatorDirty,
            coordinatorDirtyFiles,
            clean: false,
            conflicts: parsed.conflicts,
            diffStat,
            previewMethod: "merge-tree",
          });
        } else {
          items.push({
            name: wt.name,
            branch: wt.branch,
            worktreePath: wt.worktreePath,
            baseBranch: input.baseBranch,
            aheadCommits,
            dirty,
            dirtyFiles,
            coordinatorDirty,
            coordinatorDirtyFiles,
            clean: false,
            conflicts: [],
            diffStat,
            previewMethod: "merge-tree",
            error:
              mergeTreeRes.stderr.trim() ||
              mergeTreeRes.stdout.trim() ||
              "git merge-tree failed unexpectedly.",
          });
        }
        continue;
      }

      const tempDryRun = yield* runTempWorktreeConflictDryRun({
        coordinatorDir: input.coordinatorDir,
        baseRef: baseCommitOid,
        branch: wt.branch,
        gitRunner: input.gitRunner,
        tempRootDir: input.tempRootDir,
      });
      items.push({
        name: wt.name,
        branch: wt.branch,
        worktreePath: wt.worktreePath,
        baseBranch: input.baseBranch,
        aheadCommits,
        dirty,
        dirtyFiles,
        coordinatorDirty,
        coordinatorDirtyFiles,
        clean: tempDryRun.clean && !dirty && !coordinatorDirty,
        conflicts: tempDryRun.conflicts,
        diffStat,
        previewMethod: "temp-worktree",
        ...(tempDryRun.error === undefined ? {} : { error: tempDryRun.error }),
      });
    }

    return {
      coordinatorDirty,
      coordinatorDirtyFiles,
      items,
    } satisfies AgySwarmWorktreePreviewResult;
  },
);

/**
 * Returns structured per-file change metadata, bounded unified diff (`maxBytes` default 128KB),
 * and dirty file status for a single worker worktree against `baseRef`.
 */
export const worktreeDiff = Effect.fn("SwarmWorktreeConsolidator.worktreeDiff")(function* (input: {
  readonly name: AgySwarmMemberName;
  readonly branch: string;
  readonly worktreePath: string;
  readonly baseRef: string;
  readonly maxBytes?: number | undefined;
  readonly gitRunner: ConsolidatorGitRunner;
}) {
  const baseRef = yield* validateSafeGitRef(input.baseRef, "baseRef");
  const branch = yield* validateSafeGitRef(input.branch, "branch");
  const maxBytes = input.maxBytes ?? DEFAULT_WORKTREE_DIFF_MAX_BYTES;
  const range = `${baseRef}...${branch}`;

  const [statusRes, nameStatusRes, numstatRes, diffRes] = yield* Effect.all([
    input.gitRunner(input.worktreePath, ["status", "--porcelain"]),
    input.gitRunner(input.worktreePath, [
      "diff",
      "--name-status",
      "-z",
      "--end-of-options",
      range,
      "--",
    ]),
    input.gitRunner(input.worktreePath, [
      "diff",
      "--numstat",
      "-z",
      "--end-of-options",
      range,
      "--",
    ]),
    input.gitRunner(input.worktreePath, ["diff", "--end-of-options", range, "--"]),
  ]);

  const dirtyFiles = statusRes.exitCode === 0 ? parsePorcelainDirtyFiles(statusRes.stdout) : [];
  const dirty = dirtyFiles.length > 0;
  const statusEntries = nameStatusRes.exitCode === 0 ? parseNameStatus(nameStatusRes.stdout) : [];
  const { byFile } =
    numstatRes.exitCode === 0
      ? parseNumstat(numstatRes.stdout)
      : { byFile: new Map<string, { readonly additions: number; readonly deletions: number }>() };

  const files: AgySwarmWorktreeDiffFile[] = [];
  const seen = new Set<string>();
  for (const entry of statusEntries) {
    seen.add(entry.path);
    const counts = byFile.get(entry.path);
    files.push({
      path: entry.path,
      status: entry.status,
      additions: counts?.additions ?? 0,
      deletions: counts?.deletions ?? 0,
    });
  }
  for (const [filePath, counts] of byFile) {
    if (seen.has(filePath)) continue;
    files.push({
      path: filePath,
      status: "M",
      additions: counts.additions,
      deletions: counts.deletions,
    });
  }

  const rawDiff = diffRes.exitCode === 0 ? diffRes.stdout : "";
  const { text: diff, truncated } = truncateUtf8(rawDiff, maxBytes);

  return {
    name: input.name,
    branch: input.branch,
    baseRef: input.baseRef,
    files,
    diff,
    truncated,
    dirty,
    dirtyFiles,
  } satisfies AgySwarmWorktreeDiffResult;
});

/**
 * Executes ordered sequential landing across multiple worker branches.
 * With `stopOnConflict: true` (default), stops immediately on the first failing/conflicting
 * branch, leaving already-landed commits intact and listing skipped remaining branches.
 */
export const landBatch = Effect.fn("SwarmWorktreeConsolidator.landBatch")(function* <E>(
  input: {
    readonly names: ReadonlyArray<AgySwarmMemberName>;
    readonly strategy?: AgySwarmLandStrategy | undefined;
    readonly killAfter?: boolean | undefined;
    readonly stopOnConflict?: boolean | undefined;
  },
  landOne: (item: {
    readonly name: AgySwarmMemberName;
    readonly strategy: AgySwarmLandStrategy;
    readonly killAfter: boolean;
  }) => Effect.Effect<AgySwarmLandResult, E>,
  formatError: (error: E) => string = (error) =>
    error instanceof Error ? error.message : String(error),
) {
  const strategy: AgySwarmLandStrategy = input.strategy ?? "merge";
  const killAfter = input.killAfter ?? false;
  const stopOnConflict = input.stopOnConflict ?? true;

  const landedNames: AgySwarmMemberName[] = [];
  let failedName: AgySwarmMemberName | null = null;
  const skippedNames: AgySwarmMemberName[] = [];
  const results: AgySwarmLandBatchItemResult[] = [];

  for (let i = 0; i < input.names.length; i++) {
    const name = input.names[i]!;
    const outcome = yield* landOne({ name, strategy, killAfter }).pipe(Effect.result);

    if (outcome._tag === "Success" && outcome.success.landed) {
      landedNames.push(name);
      results.push({
        name,
        landed: true,
        ...(outcome.success.commitHash === undefined
          ? {}
          : { commitHash: outcome.success.commitHash }),
        strategy: outcome.success.strategy,
        message: outcome.success.message,
      });
      continue;
    }

    const conflicts = outcome._tag === "Success" ? outcome.success.conflicts : undefined;
    const message =
      outcome._tag === "Success" ? outcome.success.message : formatError(outcome.failure);
    failedName ??= name;
    results.push({
      name,
      landed: false,
      strategy,
      ...(conflicts === undefined ? {} : { conflicts }),
      message,
    });

    if (stopOnConflict) {
      for (let j = i + 1; j < input.names.length; j++) {
        const skipped = input.names[j]!;
        skippedNames.push(skipped);
        results.push({
          name: skipped,
          landed: false,
          skipped: true,
          strategy,
          message: `Skipped because landing "${name}" did not complete cleanly.`,
        });
      }
      break;
    }
  }

  const summary =
    failedName === null
      ? `Landed ${landedNames.length} worktree(s) via ${strategy}: ${landedNames.join(", ")}.`
      : `Landed ${landedNames.length} worktree(s); stopped on "${failedName}"${skippedNames.length > 0 ? ` (${skippedNames.length} skipped: ${skippedNames.join(", ")})` : ""}.`;

  return {
    landedNames,
    failedName,
    skippedNames,
    results,
    message: summary,
  } satisfies AgySwarmLandBatchResult;
});
