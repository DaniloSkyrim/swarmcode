#!/usr/bin/env node

import * as NodeRuntime from "@effect/platform-node/NodeRuntime";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Console from "effect/Console";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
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

export const UPSTREAM_GITHUB_REPO = "pingdotgg/t3code";

export const RELEASE_CHANNELS = ["nightly", "stable", "main"] as const;
export type ReleaseChannel = (typeof RELEASE_CHANNELS)[number];

export interface ParsedReleaseTag {
  readonly tag: string;
  readonly major: number;
  readonly minor: number;
  readonly patch: number;
  readonly kind: "stable" | "nightly";
  /** Nightly build date as YYYYMMDD; absent for stable tags. */
  readonly date?: number;
  /** Nightly build number; absent for stable tags. */
  readonly build?: number;
}

export interface UpstreamReleaseInfo {
  readonly name: string;
  readonly tagName: string;
  readonly publishedAt?: string;
  readonly url?: string;
  readonly headline?: string;
  readonly highlights: ReadonlyArray<string>;
}

export interface UpstreamSyncAnalysis {
  readonly upstreamRef: string;
  readonly fetched: boolean;
  readonly ahead: number;
  readonly behind: number;
  readonly generatedConflicts: ReadonlyArray<string>;
  readonly seamConflicts: ReadonlyArray<string>;
  /** Release channel used to pick upstreamRef; absent for legacy callers. */
  readonly channel?: ReleaseChannel;
  /** True when upstreamRef came from an explicit --tag. */
  readonly explicitTag?: boolean;
  /** Newest official release tag on the channel already merged into HEAD. */
  readonly currentTag?: string;
  /** Official GitHub release metadata for upstreamRef, when it could be fetched. */
  readonly release?: UpstreamReleaseInfo;
}

const STABLE_TAG_PATTERN = /^v(\d+)\.(\d+)\.(\d+)$/;
const NIGHTLY_TAG_PATTERN = /^v(\d+)\.(\d+)\.(\d+)-nightly\.(\d{8})\.(\d+)$/;

/**
 * Parse an official T3 Code desktop release tag. Only `vX.Y.Z` stable tags and
 * `vX.Y.Z-nightly.YYYYMMDD.BUILD` nightly tags are recognized; everything else
 * (android-beta-*, mobile builds, preview/alpha tags, `nightly-v…` aliases) is ignored.
 */
export function parseReleaseTag(tag: string): ParsedReleaseTag | undefined {
  const trimmed = tag.trim();
  const stable = STABLE_TAG_PATTERN.exec(trimmed);
  if (stable !== null) {
    return {
      tag: trimmed,
      major: Number(stable[1]),
      minor: Number(stable[2]),
      patch: Number(stable[3]),
      kind: "stable",
    };
  }
  const nightly = NIGHTLY_TAG_PATTERN.exec(trimmed);
  if (nightly !== null) {
    return {
      tag: trimmed,
      major: Number(nightly[1]),
      minor: Number(nightly[2]),
      patch: Number(nightly[3]),
      kind: "nightly",
      date: Number(nightly[4]),
      build: Number(nightly[5]),
    };
  }
  return undefined;
}

/**
 * Semver-style ordering: higher major/minor/patch wins; at the same version a
 * stable release outranks its nightly prereleases; nightlies order by date, then build.
 * Returns a negative number when `a < b`, positive when `a > b`, and 0 when equal.
 */
export function compareReleaseTags(
  a: ParsedReleaseTag | string,
  b: ParsedReleaseTag | string,
): number {
  const left = typeof a === "string" ? parseReleaseTag(a) : a;
  const right = typeof b === "string" ? parseReleaseTag(b) : b;
  if (left === undefined || right === undefined) {
    if (left === right) return 0;
    return left === undefined ? -1 : 1;
  }
  return (
    left.major - right.major ||
    left.minor - right.minor ||
    left.patch - right.patch ||
    (left.kind === right.kind ? 0 : left.kind === "stable" ? 1 : -1) ||
    (left.date ?? 0) - (right.date ?? 0) ||
    (left.build ?? 0) - (right.build ?? 0)
  );
}

/** Whether a parsed release tag belongs to a channel. Nightly also tracks stable releases. */
export function isReleaseTagOnChannel(tag: ParsedReleaseTag, channel: ReleaseChannel): boolean {
  if (channel === "stable") return tag.kind === "stable";
  return true;
}

/** Newest release tag for the channel, or undefined when none match. */
export function selectLatestReleaseTag(
  tags: Iterable<string>,
  channel: ReleaseChannel,
): string | undefined {
  let best: ParsedReleaseTag | undefined;
  for (const raw of tags) {
    const parsed = parseReleaseTag(raw);
    if (parsed === undefined || !isReleaseTagOnChannel(parsed, channel)) continue;
    if (best === undefined || compareReleaseTags(parsed, best) > 0) best = parsed;
  }
  return best?.tag;
}

/** The channel a tag implies when passed explicitly via --tag. */
export function channelForReleaseTag(tag: string): ReleaseChannel | undefined {
  return parseReleaseTag(tag)?.kind;
}

export function parseTagList(output: string): ReadonlyArray<string> {
  return output
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
}

/**
 * Condense an official T3 Code GitHub release body to its headline
 * (`**vX** · N changes from M contributors`) and top-level highlight bullets,
 * skipping the collapsed full changelog.
 */
export function summarizeReleaseNotes(
  body: string,
  maxHighlights = 8,
): { readonly headline?: string; readonly highlights: ReadonlyArray<string> } {
  const visible = body.split(/<details>/i)[0] ?? "";
  const stripMarkdown = (text: string) =>
    text
      .replace(/\*\*(.+?)\*\*/g, "$1")
      .replace(/\[(.+?)\]\((.+?)\)/g, "$1")
      .trim();
  let headline: string | undefined;
  const highlights: Array<string> = [];
  for (const rawLine of visible.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (line === "") continue;
    const bullet = /^[-*]\s+(.+)$/.exec(line);
    if (bullet?.[1] !== undefined) {
      if (highlights.length < maxHighlights) highlights.push(stripMarkdown(bullet[1]));
      continue;
    }
    if (headline === undefined && !line.startsWith("#")) headline = stripMarkdown(line);
  }
  return headline === undefined ? { highlights } : { headline, highlights };
}

export function parseGhReleaseView(json: string): UpstreamReleaseInfo | undefined {
  let value: unknown;
  try {
    value = JSON.parse(json);
  } catch {
    return undefined;
  }
  if (typeof value !== "object" || value === null) return undefined;
  const record = value as Record<string, unknown>;
  const str = (key: string) =>
    typeof record[key] === "string" && record[key] !== "" ? (record[key] as string) : undefined;
  const tagName = str("tagName");
  if (tagName === undefined) return undefined;
  const notes = summarizeReleaseNotes(str("body") ?? "");
  const publishedAt = str("publishedAt");
  const url = str("url");
  return {
    name: str("name") ?? tagName,
    tagName,
    ...(publishedAt === undefined ? {} : { publishedAt }),
    ...(url === undefined ? {} : { url }),
    ...(notes.headline === undefined ? {} : { headline: notes.headline }),
    highlights: notes.highlights,
  };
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

export const R3_REBUILD_COMMAND =
  "T3CODE_DESKTOP_OUTPUT_DIR=/tmp/r3-code-dist vp run dist:desktop:artifact --platform mac --target dmg --arch arm64 --flavor r3";

const describeChannel = (channel: ReleaseChannel, explicitTag: boolean) => {
  if (explicitTag) return `${channel} (explicit --tag)`;
  switch (channel) {
    case "nightly":
      return `nightly (official ${UPSTREAM_GITHUB_REPO} Nightly + Stable releases)`;
    case "stable":
      return `stable (official ${UPSTREAM_GITHUB_REPO} Stable releases)`;
    case "main":
      return "main (raw upstream/main, unreleased)";
  }
};

export function formatReleaseSummary(release: UpstreamReleaseInfo, indent = "  "): string {
  const lines = [
    `${indent}release: ${release.name}${release.publishedAt ? ` · published ${release.publishedAt}` : ""}`,
  ];
  if (release.url) lines.push(`${indent}  ${release.url}`);
  if (release.headline) lines.push(`${indent}  ${release.headline}`);
  for (const highlight of release.highlights) {
    lines.push(`${indent}  • ${highlight}`);
  }
  return lines.join("\n");
}

export function formatSyncCheckSummary(report: UpstreamSyncAnalysis): string {
  const lines = ["Upstream sync check"];
  if (report.channel !== undefined) {
    lines.push(`  channel: ${describeChannel(report.channel, report.explicitTag === true)}`);
  }
  lines.push(
    `  upstream: ${report.upstreamRef}${report.fetched ? " (fetched)" : " (not fetched)"}`,
  );
  if (report.channel !== undefined) {
    lines.push(
      `  current: ${report.currentTag ?? "no official release tag is merged into HEAD yet"}`,
    );
  }
  if (report.release !== undefined) {
    lines.push(formatReleaseSummary(report.release));
  }
  lines.push(`  commits: ${report.ahead} ahead, ${report.behind} behind`);
  if (report.behind === 0) {
    lines.push(`  status: already synced; ${report.upstreamRef} is fully merged into HEAD`);
    return lines.join("\n");
  }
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

const refExists = Effect.fn("syncUpstream.refExists")(function* (root: string, ref: string) {
  const result = yield* runGit(root, ["rev-parse", "--verify", "--quiet", `${ref}^{commit}`]);
  return result.exitCode === 0;
});

const fetchUpstream = Effect.fn("syncUpstream.fetchUpstream")(function* (root: string) {
  yield* runGitRequired(root, ["fetch", "upstream", "main"]);
  // Tags are fetched separately so a single clobbered local tag cannot block the main fetch.
  const tags = yield* runGit(root, ["fetch", "upstream", "--tags"]);
  if (tags.exitCode !== 0) {
    yield* Console.error(
      `warning: git fetch upstream --tags exited with code ${tags.exitCode}; continuing with local tag refs.\n${outputTail(combineOutput(tags), 1500)}`,
    );
  }
});

const listReleaseTags = Effect.fn("syncUpstream.listReleaseTags")(function* (
  root: string,
  mergedInto?: string,
) {
  const args = ["tag", "--list", "v*"];
  if (mergedInto !== undefined) args.push("--merged", mergedInto);
  return parseTagList(yield* runGitRequired(root, args));
});

const GH_RELEASE_TIMEOUT = "15 seconds";

/** Best-effort official release metadata; undefined when gh is missing, offline, or unauthenticated. */
const fetchReleaseInfo = Effect.fn("syncUpstream.fetchReleaseInfo")(function* (
  root: string,
  tag: string,
) {
  const result = yield* runProcess({
    command: "gh",
    args: [
      "release",
      "view",
      tag,
      "-R",
      UPSTREAM_GITHUB_REPO,
      "--json",
      "name,tagName,publishedAt,body,url",
    ],
    cwd: root,
  }).pipe(
    Effect.timeoutOption(GH_RELEASE_TIMEOUT),
    Effect.catch(() => Effect.succeedNone),
  );
  if (result._tag === "None" || result.value.exitCode !== 0) return undefined;
  return parseGhReleaseView(result.value.stdout);
});

interface ResolvedTarget {
  readonly ref: string;
  readonly channel: ReleaseChannel;
  readonly explicitTag: boolean;
  readonly releaseTag?: string;
}

const resolveTarget = Effect.fn("syncUpstream.resolveTarget")(function* (input: {
  readonly root: string;
  readonly channel: ReleaseChannel;
  readonly tag: string | undefined;
  readonly fetched: boolean;
}) {
  const fetchHint = input.fetched
    ? "after git fetch upstream main --tags"
    : "locally; run without --no-fetch or fetch upstream tags first";
  if (input.tag !== undefined) {
    const tag = input.tag.trim();
    if (!(yield* refExists(input.root, `refs/tags/${tag}`))) {
      return yield* new SyncUpstreamError({
        operation: `resolve tag ${tag}`,
        detail: `tag ${tag} is unavailable ${fetchHint}.`,
      });
    }
    return {
      ref: tag,
      channel: channelForReleaseTag(tag) ?? input.channel,
      explicitTag: true,
      releaseTag: tag,
    } satisfies ResolvedTarget;
  }
  if (input.channel === "main") {
    if (!(yield* refExists(input.root, "upstream/main"))) {
      return yield* new SyncUpstreamError({
        operation: "resolve upstream/main",
        detail: `upstream/main is unavailable ${fetchHint}.`,
      });
    }
    return { ref: "upstream/main", channel: "main", explicitTag: false } satisfies ResolvedTarget;
  }
  const latest = selectLatestReleaseTag(yield* listReleaseTags(input.root), input.channel);
  if (latest === undefined) {
    return yield* new SyncUpstreamError({
      operation: `resolve latest ${input.channel} release`,
      detail: `no official ${input.channel} release tag (v<major>.<minor>.<patch>${input.channel === "nightly" ? "[-nightly.<date>.<build>]" : ""}) is available ${fetchHint}.`,
    });
  }
  return {
    ref: latest,
    channel: input.channel,
    explicitTag: false,
    releaseTag: latest,
  } satisfies ResolvedTarget;
});

interface SyncTargetInput {
  readonly root: string;
  readonly fetch: boolean;
  readonly channel: ReleaseChannel;
  readonly tag: string | undefined;
  readonly releaseNotes: boolean;
}

const analyzeUpstreamSync = Effect.fn("syncUpstream.analyze")(function* (
  input: SyncTargetInput & { readonly fetched?: boolean },
) {
  if (input.fetch) {
    yield* fetchUpstream(input.root);
  }
  const fetched = input.fetch || input.fetched === true;
  const target = yield* resolveTarget({
    root: input.root,
    channel: input.channel,
    tag: input.tag,
    fetched,
  });

  const countsOutput = yield* runGitRequired(input.root, [
    "rev-list",
    "--left-right",
    "--count",
    `HEAD...${target.ref}`,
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
    target.ref,
  ]);
  if (mergeTree.exitCode !== 0 && mergeTree.exitCode !== 1) {
    return yield* new SyncUpstreamError({
      operation: `git merge-tree --write-tree HEAD ${target.ref}`,
      detail: outputTail(combineOutput(mergeTree) || `exited with code ${mergeTree.exitCode}`),
    });
  }
  const conflicts = classifyUpstreamConflicts(parseMergeTreeConflicts(mergeTree.stdout));

  const currentTag = selectLatestReleaseTag(
    yield* listReleaseTags(input.root, "HEAD"),
    target.channel === "main" ? "nightly" : target.channel,
  );
  const release =
    input.releaseNotes && target.releaseTag !== undefined
      ? yield* fetchReleaseInfo(input.root, target.releaseTag)
      : undefined;

  return {
    upstreamRef: target.ref,
    fetched,
    ahead: counts.ahead,
    behind: counts.behind,
    generatedConflicts: conflicts.generated,
    seamConflicts: conflicts.seam,
    channel: target.channel,
    explicitTag: target.explicitTag,
    ...(currentTag === undefined ? {} : { currentTag }),
    ...(release === undefined ? {} : { release }),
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

export function formatMergeMessage(report: UpstreamSyncAnalysis): string {
  if (report.release !== undefined) {
    return `Merge T3 Code ${report.upstreamRef} into R3 Code (${report.release.name})`;
  }
  if (report.upstreamRef === "upstream/main") return "Merge upstream/main into R3 Code";
  return `Merge T3 Code ${report.upstreamRef} into R3 Code`;
}

const applyUpstreamSync = Effect.fn("syncUpstream.apply")(function* (
  input: SyncTargetInput,
): Effect.fn.Return<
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

  const analysis = yield* analyzeUpstreamSync(input);
  const target = analysis.upstreamRef;
  yield* Console.log(formatSyncCheckSummary(analysis));
  if (analysis.behind === 0) {
    yield* Console.log(`\nR3 Code is already up to date with ${target}; no merge was started.`);
    return true;
  }

  // --no-ff guarantees an explicit merge state even when HEAD could fast-forward.
  const merge = yield* runGit(input.root, [
    "merge",
    "--no-commit",
    "--no-ff",
    "-m",
    formatMergeMessage(analysis),
    target,
  ]);
  if (!(yield* mergeHeadExists(input.root))) {
    if (merge.exitCode === 0) {
      yield* Console.log(`\nAlready up to date with ${target}; no merge was started.`);
      return true;
    }
    return yield* new SyncUpstreamError({
      operation: `git merge --no-commit --no-ff ${target}`,
      detail: outputTail(combineOutput(merge) || "the merge failed before entering merge state"),
    });
  }

  yield* Console.log(
    `\nMerge of ${target} started with --no-commit; resolving generated files from upstream.`,
  );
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
        "Next steps (the merge is still open):",
        "  1. Resolve only the listed seam file(s), keeping upstream's changes and R3 Code's Bots/branding wiring; generated translation and routeTree conflicts were already taken from upstream.",
        "  2. git add <resolved-files>",
        "  3. vp run --filter @t3tools/web i18n:generate",
        "  4. vp run --filter @t3tools/web build",
        "  5. git add -- apps/web/src/i18n/translations apps/web/src/r3/i18n/*.json apps/web/src/routeTree.gen.ts",
        "  6. vp run bots:compat   (fix every FAIL before committing)",
        "  7. git commit --no-edit",
        `  8. ${R3_REBUILD_COMMAND}`,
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
    "apps/web/src/r3/i18n/*.json",
    "apps/web/src/routeTree.gen.ts",
  ]);

  yield* Console.log("\nRunning the R3 Code compatibility gate.");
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
      `R3 Code sync to ${target} is ready to commit.`,
      "  commit:  git commit --no-edit",
      `  rebuild: ${R3_REBUILD_COMMAND}`,
      "  verify:  hdiutil verify /tmp/r3-code-dist/R3-Code-<version>-arm64.dmg",
    ].join("\n"),
  );
  return true;
});

const execute = Effect.fn("syncUpstream.execute")(function* (input: {
  readonly check: boolean;
  readonly apply: boolean;
  readonly fetch: boolean;
  readonly channel: ReleaseChannel;
  readonly tag: Option.Option<string>;
  readonly releaseNotes: boolean;
}) {
  if (input.check && input.apply) {
    return yield* new SyncUpstreamError({
      operation: "parse mode",
      detail: "choose either --check or --apply, not both.",
    });
  }

  const root = yield* RepoRoot;
  const target: SyncTargetInput = {
    root,
    fetch: input.fetch,
    channel: input.channel,
    tag: Option.getOrUndefined(input.tag),
    // Release notes need the network; a --no-fetch run stays fully local.
    releaseNotes: input.releaseNotes && input.fetch,
  };
  if (input.apply) {
    return yield* applyUpstreamSync(target);
  }

  const report = yield* analyzeUpstreamSync(target);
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
      Flag.withDescription(
        "Merge the selected T3 Code release and auto-resolve generated web artifacts.",
      ),
      Flag.withDefault(false),
    ),
    fetch: Flag.Boolean("fetch").pipe(
      Flag.withDescription(
        "Fetch upstream main and tags first; use --no-fetch for a fully local check.",
      ),
      Flag.withDefault(true),
    ),
    channel: Flag.Literals("channel", RELEASE_CHANNELS).pipe(
      Flag.withDescription(
        "Release channel to track: nightly (default; newest official Nightly or Stable release), stable (newest vX.Y.Z), or main (raw upstream/main).",
      ),
      Flag.withDefault("nightly" as const),
    ),
    tag: Flag.String("tag").pipe(
      Flag.withDescription(
        "Explicit official release tag to sync, e.g. v0.1.14-nightly.20261127.5359 or v0.1.13.",
      ),
      Flag.optional,
    ),
    releaseNotes: Flag.Boolean("release-notes").pipe(
      Flag.withDescription(
        "Summarize the official GitHub release notes via gh (best effort); --no-release-notes skips it.",
      ),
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
).pipe(
  Command.withDescription(
    "Check or apply an official T3 Code release (nightly, stable, or upstream/main) onto R3 Code.",
  ),
);

if (import.meta.main) {
  Effect.gen(function* () {
    const argv = yield* HostProcess.Arguments;
    const args = argv.slice(2);
    yield* Command.runWith(command, { version: "0.0.0" })(args[0] === "--" ? args.slice(1) : args);
  }).pipe(Effect.provide(NodeServices.layer), NodeRuntime.runMain);
}
