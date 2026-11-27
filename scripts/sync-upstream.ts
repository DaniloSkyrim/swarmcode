#!/usr/bin/env node

import * as NodeRuntime from "@effect/platform-node/NodeRuntime";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Console from "effect/Console";
import * as Effect from "effect/Effect";
import * as Path from "effect/Path";
import type * as PlatformError from "effect/PlatformError";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import { Command, Flag } from "effect/cli";
import { ChildProcess, ChildProcessSpawner } from "effect/process";

class SyncUpstreamError extends Schema.TaggedError<
  SyncUpstreamError,
  { readonly brand: unique symbol }
>()("SyncUpstreamError", {
  operation: Schema.String,
  detail: Schema.String,
}) {
  override get message(): string {
    return `${this.operation}: ${this.detail}`;
  }
}

export interface UpstreamConflictClassification {
  readonly generated: ReadonlyArray<string>;
  readonly seam: ReadonlyArray<string>;
}

export interface UpstreamSyncAnalysis {
  readonly upstreamRef: string;
  readonly fetched: boolean;
  readonly ahead: number;
  readonly behind: number;
  readonly generatedConflicts: ReadonlyArray<string>;
  readonly seamConflicts: ReadonlyArray<string>;
}

const RepoRoot = Effect.service(Path.Path).pipe(
  Effect.flatMap((path) => path.fromFileUrl(new URL("..", import.meta.url))),
);

interface ProcessResult {
  readonly exitCode: number;
  readonly stdout: string;
  readonly stderr: string;
}

const collectBytes = (stream: Stream.Stream<Uint8Array, PlatformError.PlatformError>) =>
  Stream.runCollect(stream).pipe(Effect.map((chunks) => Buffer.concat(chunks)));

const runProcess = Effect.fn("syncUpstream.runProcess")(function* (input: {
  readonly command: string;
  readonly args: ReadonlyArray<string>;
  readonly cwd: string;
}) {
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  return yield* Effect.scoped(
    Effect.gen(function* () {
      const child = yield* spawner.spawn(
        ChildProcess.make(input.command, input.args, {
          cwd: input.cwd,
          stdin: "ignore",
        }),
      );
      const [stdout, stderr, exitCode] = yield* Effect.all(
        [collectBytes(child.stdout), collectBytes(child.stderr), child.exitCode],
        { concurrency: "unbounded" },
      );
      return {
        exitCode: Number(exitCode),
        stdout: stdout.toString(),
        stderr: stderr.toString(),
      } satisfies ProcessResult;
    }),
  );
});

const combineOutput = (result: ProcessResult) =>
  [result.stdout.trimEnd(), result.stderr.trimEnd()].filter(Boolean).join("\n");

const outputTail = (output: string, maxLength = 5000) =>
  output.length <= maxLength ? output : `…\n${output.slice(-maxLength)}`;

const runGit = Effect.fn("syncUpstream.runGit")(function* (
  root: string,
  args: ReadonlyArray<string>,
) {
  return yield* runProcess({
    command: "git",
    args: ["-c", "core.quotePath=false", ...args],
    cwd: root,
  }).pipe(
    Effect.mapError(
      (cause) =>
        new SyncUpstreamError({
          operation: `spawn git ${args.join(" ")}`,
          detail: String(cause),
        }),
    ),
  );
});

const runGitRequired = Effect.fn("syncUpstream.runGitRequired")(function* (
  root: string,
  args: ReadonlyArray<string>,
) {
  const result = yield* runGit(root, args);
  if (result.exitCode !== 0) {
    return yield* new SyncUpstreamError({
      operation: `git ${args.join(" ")}`,
      detail: outputTail(combineOutput(result) || `exited with code ${result.exitCode}`),
    });
  }
  return result.stdout;
});

const runVp = Effect.fn("syncUpstream.runVp")(function* (
  root: string,
  args: ReadonlyArray<string>,
) {
  const path = yield* Path.Path;
  const executablePath = yield* HostProcess.ExecutablePath;
  const vitePlusBin = yield* path.fromFileUrl(new URL(import.meta.resolve("vite-plus/bin"))).pipe(
    Effect.mapError(
      (cause) =>
        new SyncUpstreamError({
          operation: "resolve vite-plus/bin",
          detail: String(cause),
        }),
    ),
  );
  return yield* runProcess({
    command: executablePath,
    args: [vitePlusBin, ...args],
    cwd: root,
  }).pipe(
    Effect.mapError(
      (cause) =>
        new SyncUpstreamError({
          operation: `spawn vp ${args.join(" ")}`,
          detail: String(cause),
        }),
    ),
  );
});

const normalizeGitPath = (file: string) => file.replaceAll("\\", "/");

export function isGeneratedUpstreamFile(file: string): boolean {
  const normalized = normalizeGitPath(file);
  if (normalized === "apps/web/src/routeTree.gen.ts") return true;
  const prefix = "apps/web/src/i18n/translations/";
  return (
    normalized.startsWith(prefix) &&
    normalized.endsWith(".json") &&
    !normalized.slice(prefix.length).includes("/")
  );
}

export function classifyUpstreamConflicts(
  files: ReadonlyArray<string>,
): UpstreamConflictClassification {
  const normalized = [...new Set(files.map(normalizeGitPath).filter(Boolean))].sort();
  return {
    generated: normalized.filter(isGeneratedUpstreamFile),
    seam: normalized.filter((file) => !isGeneratedUpstreamFile(file)),
  };
}

export function parseAheadBehind(output: string): { ahead: number; behind: number } | undefined {
  const match = /^\s*(\d+)\s+(\d+)\s*$/.exec(output);
  if (match?.[1] === undefined || match[2] === undefined) return undefined;
  return { ahead: Number(match[1]), behind: Number(match[2]) };
}

export function parseMergeTreeConflicts(output: string): ReadonlyArray<string> {
  const entries = output.split("\0").filter(Boolean);
  return entries.slice(1);
}

export function formatSyncCheckSummary(report: UpstreamSyncAnalysis): string {
  const lines = [
    "Upstream sync check",
    `  upstream: ${report.upstreamRef}${report.fetched ? " (fetched)" : " (not fetched)"}`,
    `  commits: ${report.ahead} ahead, ${report.behind} behind`,
  ];
  const conflictCount = report.generatedConflicts.length + report.seamConflicts.length;
  if (conflictCount === 0) {
    lines.push("  merge: clean in-memory merge; no conflicting files");
    return lines.join("\n");
  }

  lines.push(`  merge: ${conflictCount} conflicting file(s)`);
  lines.push(`  auto-regenerable generated conflicts: ${report.generatedConflicts.length}`);
  for (const file of report.generatedConflicts) {
    lines.push(`    - ${file}`);
  }
  lines.push(`  real seam conflicts: ${report.seamConflicts.length}`);
  for (const file of report.seamConflicts) {
    lines.push(`    - ${file}`);
  }
  if (report.seamConflicts.length === 0) {
    lines.push("  apply: safe to auto-resolve every conflict by regenerating web artifacts");
  } else {
    lines.push(
      "  apply: generated files will be resolved; listed seam files need manual attention",
    );
  }
  return lines.join("\n");
}

const zPaths = (output: string) => output.split("\0").filter(Boolean);

const upstreamRefExists = Effect.fn("syncUpstream.upstreamRefExists")(function* (root: string) {
  const result = yield* runGit(root, [
    "rev-parse",
    "--verify",
    "--quiet",
    "upstream/main^{commit}",
  ]);
  return result.exitCode === 0;
});

const analyzeUpstreamSync = Effect.fn("syncUpstream.analyze")(function* (input: {
  readonly root: string;
  readonly fetch: boolean;
}) {
  if (input.fetch) {
    yield* runGitRequired(input.root, ["fetch", "upstream", "main"]);
  }
  if (!(yield* upstreamRefExists(input.root))) {
    return yield* new SyncUpstreamError({
      operation: "resolve upstream/main",
      detail: input.fetch
        ? "upstream/main is unavailable after git fetch upstream main."
        : "upstream/main is unavailable; run without --no-fetch or fetch it first.",
    });
  }

  const countsOutput = yield* runGitRequired(input.root, [
    "rev-list",
    "--left-right",
    "--count",
    "HEAD...upstream/main",
  ]);
  const counts = parseAheadBehind(countsOutput);
  if (counts === undefined) {
    return yield* new SyncUpstreamError({
      operation: "parse git rev-list counts",
      detail: `unexpected output: ${countsOutput.trim()}`,
    });
  }

  const mergeTree = yield* runGit(input.root, [
    "merge-tree",
    "--write-tree",
    "--name-only",
    "--no-messages",
    "-z",
    "HEAD",
    "upstream/main",
  ]);
  if (mergeTree.exitCode !== 0 && mergeTree.exitCode !== 1) {
    return yield* new SyncUpstreamError({
      operation: "git merge-tree --write-tree HEAD upstream/main",
      detail: outputTail(combineOutput(mergeTree) || `exited with code ${mergeTree.exitCode}`),
    });
  }
  const conflicts = classifyUpstreamConflicts(parseMergeTreeConflicts(mergeTree.stdout));
  return {
    upstreamRef: "upstream/main",
    fetched: input.fetch,
    ahead: counts.ahead,
    behind: counts.behind,
    generatedConflicts: conflicts.generated,
    seamConflicts: conflicts.seam,
  } satisfies UpstreamSyncAnalysis;
});

const mergeHeadExists = Effect.fn("syncUpstream.mergeHeadExists")(function* (root: string) {
  const result = yield* runGit(root, ["rev-parse", "--verify", "--quiet", "MERGE_HEAD"]);
  return result.exitCode === 0;
});

const unmergedFiles = Effect.fn("syncUpstream.unmergedFiles")(function* (root: string) {
  const output = yield* runGitRequired(root, ["diff", "--name-only", "--diff-filter=U", "-z"]);
  return zPaths(output);
});

const printCommandFailure = Effect.fn("syncUpstream.printCommandFailure")(function* (
  label: string,
  result: ProcessResult,
) {
  yield* Console.error(`${label} exited with code ${result.exitCode}.`);
  const output = outputTail(combineOutput(result));
  if (output !== "") {
    yield* Console.error(output);
  }
});

const applyUpstreamSync = Effect.fn("syncUpstream.apply")(function* (input: {
  readonly root: string;
  readonly fetch: boolean;
}): Effect.fn.Return<
  boolean,
  SyncUpstreamError,
  ChildProcessSpawner.ChildProcessSpawner | Path.Path
> {
  const status = yield* runGitRequired(input.root, ["status", "--porcelain"]);
  if (status.trim() !== "") {
    return yield* new SyncUpstreamError({
      operation: "check working tree",
      detail:
        "the working tree is dirty; commit, stash, or discard every tracked and untracked change before --apply.",
    });
  }
  if (yield* mergeHeadExists(input.root)) {
    return yield* new SyncUpstreamError({
      operation: "check merge state",
      detail: "a merge is already in progress; finish or abort it before running --apply.",
    });
  }
  if (input.fetch) {
    yield* runGitRequired(input.root, ["fetch", "upstream", "main"]);
  }

  const analysis = yield* analyzeUpstreamSync({ root: input.root, fetch: false });
  yield* Console.log(formatSyncCheckSummary(analysis));
  if (analysis.behind === 0) {
    yield* Console.log("\nAlready up to date with upstream/main; no merge was started.");
    return true;
  }

  const merge = yield* runGit(input.root, ["merge", "--no-commit", "upstream/main"]);
  if (!(yield* mergeHeadExists(input.root))) {
    if (merge.exitCode === 0) {
      yield* Console.log("\nAlready up to date with upstream/main; no merge was started.");
      return true;
    }
    return yield* new SyncUpstreamError({
      operation: "git merge --no-commit upstream/main",
      detail: outputTail(combineOutput(merge) || "the merge failed before entering merge state"),
    });
  }

  yield* Console.log("\nMerge started with --no-commit; resolving generated files from upstream.");
  const initialConflicts = classifyUpstreamConflicts(yield* unmergedFiles(input.root));
  for (const file of initialConflicts.generated) {
    yield* runGitRequired(input.root, ["checkout", "--theirs", "--", file]);
    yield* runGitRequired(input.root, ["add", "--", file]);
  }
  if (initialConflicts.generated.length > 0) {
    yield* Console.log(
      `Auto-resolved ${initialConflicts.generated.length} generated file(s) with upstream's version:`,
    );
    for (const file of initialConflicts.generated) {
      yield* Console.log(`  - ${file}`);
    }
  }

  const remainingSeamConflicts = yield* unmergedFiles(input.root);
  if (remainingSeamConflicts.length > 0) {
    yield* Console.log("\nReal seam conflicts remain. Only these file(s) need manual attention:");
    for (const file of remainingSeamConflicts) {
      yield* Console.log(`  - ${file}`);
    }
    yield* Console.log(
      [
        "",
        "Next steps:",
        "  1. Resolve only the listed seam file(s); generated translation and routeTree conflicts were already taken from upstream.",
        "  2. git add <resolved-files>",
        "  3. vp run --filter @t3tools/web i18n:generate",
        "  4. vp run --filter @t3tools/web build",
        "  5. git add -- apps/web/src/i18n/translations apps/web/src/routeTree.gen.ts",
        "  6. vp run bots:compat",
        "  7. git commit --no-edit",
      ].join("\n"),
    );
    return false;
  }

  yield* Console.log("\nNo real seam conflicts remain; regenerating web artifacts.");
  const i18n = yield* runVp(input.root, ["run", "--filter", "@t3tools/web", "i18n:generate"]);
  if (i18n.exitCode !== 0) {
    yield* printCommandFailure("vp run --filter @t3tools/web i18n:generate", i18n);
    return false;
  }
  const build = yield* runVp(input.root, ["run", "--filter", "@t3tools/web", "build"]);
  if (build.exitCode !== 0) {
    yield* printCommandFailure("vp run --filter @t3tools/web build", build);
    return false;
  }
  yield* runGitRequired(input.root, [
    "add",
    "--",
    "apps/web/src/i18n/translations",
    "apps/web/src/routeTree.gen.ts",
  ]);

  yield* Console.log("\nRunning the T3 Bots compatibility gate.");
  const executablePath = yield* HostProcess.ExecutablePath;
  const path = yield* Path.Path;
  const compat = yield* runProcess({
    command: executablePath,
    args: [path.join(input.root, "scripts/bots-compat.ts")],
    cwd: input.root,
  }).pipe(
    Effect.mapError(
      (cause) =>
        new SyncUpstreamError({
          operation: "spawn scripts/bots-compat.ts",
          detail: String(cause),
        }),
    ),
  );
  const compatOutput = outputTail(combineOutput(compat), 12000);
  if (compatOutput !== "") {
    yield* Console.log(compatOutput);
  }
  if (compat.exitCode !== 0) {
    yield* Console.error(
      `bots-compat exited with code ${compat.exitCode}; resolve the failures before committing the merge.`,
    );
    return false;
  }

  yield* Console.log(
    [
      "",
      "Upstream sync is ready to commit.",
      "  commit:  git commit --no-edit",
      "  rebuild: vp run dist:desktop:artifact --platform mac --target dmg --arch arm64 --flavor bots",
    ].join("\n"),
  );
  return true;
});

const execute = Effect.fn("syncUpstream.execute")(function* (input: {
  readonly check: boolean;
  readonly apply: boolean;
  readonly fetch: boolean;
}) {
  if (input.check && input.apply) {
    return yield* new SyncUpstreamError({
      operation: "parse mode",
      detail: "choose either --check or --apply, not both.",
    });
  }

  const root = yield* RepoRoot;
  if (input.apply) {
    return yield* applyUpstreamSync({ root, fetch: input.fetch });
  }

  const report = yield* analyzeUpstreamSync({ root, fetch: input.fetch });
  yield* Console.log(formatSyncCheckSummary(report));
  return report.seamConflicts.length === 0;
});

const command = Command.make(
  "sync-upstream",
  {
    check: Flag.Boolean("check").pipe(
      Flag.withDescription(
        "Analyze the upstream merge without changing the working tree (default).",
      ),
      Flag.withDefault(false),
    ),
    apply: Flag.Boolean("apply").pipe(
      Flag.withDescription("Merge upstream/main and auto-resolve generated web artifacts."),
      Flag.withDefault(false),
    ),
    fetch: Flag.Boolean("fetch").pipe(
      Flag.withDescription("Fetch upstream main first; use --no-fetch for a fully local check."),
      Flag.withDefault(true),
    ),
  },
  (input) =>
    execute(input).pipe(
      Effect.catchTags({
        SyncUpstreamError: (error) => Console.error(error.message).pipe(Effect.as(false)),
      }),
      Effect.flatMap((ok) =>
        Effect.sync(() => {
          if (!ok) process.exitCode = 1;
        }),
      ),
    ),
).pipe(Command.withDescription("Check or apply an upstream/main sync for the Bots branch."));

if (import.meta.main) {
  Effect.gen(function* () {
    const argv = yield* HostProcess.Arguments;
    const args = argv.slice(2);
    yield* Command.runWith(command, { version: "0.0.0" })(args[0] === "--" ? args.slice(1) : args);
  }).pipe(Effect.provide(NodeServices.layer), NodeRuntime.runMain);
}
