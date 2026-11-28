export interface UpstreamConflictClassification {
  readonly generated: ReadonlyArray<string>;
  readonly seam: ReadonlyArray<string>;
}

export const UPSTREAM_GITHUB_REPO = "pingdotgg/t3code";

export type ReleaseChannel = "nightly" | "stable" | "main";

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
