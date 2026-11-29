// @effect-diagnostics nodeBuiltinImport:off - resolving symlinked state homes and packaged manifests runs synchronously during startup.
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

export const R3_HOME_NAME = ".r3-code";
const OFFICIAL_T3_HOME_NAMES = [".t3", ".t3-nightly", ".t3-dev"] as const;

/** A drive-letter, UNC or extended-length path: Windows spells one directory many ways. */
const WINDOWS_PATH = /^(?:[A-Za-z]:[\\/]|\\\\|\/\/)/;
const MAX_SYMLINK_HOPS = 40;

export function normalizeAppFlavor(value: string | null | undefined): "standard" | "r3" {
  const normalized = value?.trim().toLowerCase();
  return normalized === "r3" || normalized === "bots" ? "r3" : "standard";
}

export function officialT3HomeRefusalMessage(baseDir: string): string {
  return `Refusing to use official T3 Code data directory (${baseDir}) in R3 Code. Unset T3CODE_HOME or pass a different --base-dir (default: ~/${R3_HOME_NAME}).`;
}

/**
 * Reads `t3codeAppFlavor` from the packaged app manifest beside the bundled server entry:
 * `app.asar/package.json` on macOS/Linux, or the sibling `app.asar/package.json` when running from
 * Windows `resources/server.asar`. Unpacked dev checkouts carry no `t3codeAppFlavor` field.
 */
export function readPackagedR3AppFlavor(moduleDir: string | undefined): "r3" | undefined {
  if (!moduleDir) return undefined;
  const candidates = [
    NodePath.resolve(moduleDir, "../../..", "package.json"),
    NodePath.resolve(moduleDir, "../../../..", "app.asar", "package.json"),
  ];
  for (const manifestPath of candidates) {
    try {
      const parsed: unknown = JSON.parse(NodeFS.readFileSync(manifestPath, "utf8"));
      if (
        typeof parsed === "object" &&
        parsed !== null &&
        "t3codeAppFlavor" in parsed &&
        typeof parsed.t3codeAppFlavor === "string" &&
        normalizeAppFlavor(parsed.t3codeAppFlavor) === "r3"
      ) {
        return "r3";
      }
    } catch {
      // Missing or unreadable manifest: keep checking candidates.
    }
  }
  return undefined;
}

/** The path's segments with `.`, `..` and repeated or trailing separators resolved away. */
function segments(value: string, windows: boolean): ReadonlyArray<string> {
  const unified = windows ? value.replace(/^\\\\\?\\/, "").replaceAll("\\", "/") : value;
  const resolved: string[] = [];
  for (const segment of unified.split("/")) {
    if (segment === "" || segment === ".") continue;
    if (segment === "..") {
      if (!windows || resolved.length > 1) resolved.pop();
    } else {
      resolved.push(windows ? segment.toLowerCase() : segment);
    }
  }
  return resolved;
}

function isAbsolutePath(value: string, windows: boolean): boolean {
  return windows ? WINDOWS_PATH.test(value) : value.startsWith("/");
}

function stripTrailingSeparators(value: string, windows: boolean): string {
  if (windows) {
    const stripped = value.replace(/[\\/]+$/, "");
    return /^[A-Za-z]:$/.test(stripped) ? `${stripped}\\` : stripped || value;
  }
  return value.replace(/\/+$/, "") || "/";
}

function expandHome(dir: string, homeDirectory: string, windows: boolean): string {
  if (dir !== "~" && !/^~[\\/]/.test(dir)) return dir;
  const home = stripTrailingSeparators(homeDirectory, windows);
  if (dir === "~") return home;
  const separator = windows ? "\\" : "/";
  // The server expands `~\` like `~/` on every platform.
  return home.endsWith(separator) ? `${home}${dir.slice(2)}` : `${home}${separator}${dir.slice(2)}`;
}

/**
 * Resolves symlinks for `value`, including dangling symlinks and non-existent children under a
 * symlinked ancestor, so a target like `~/t3-link/new-child` still resolves into `~/.t3`.
 */
function resolveRealPath(value: string, windows: boolean): string | null {
  const pathMod = windows ? NodePath.win32 : NodePath.posix;
  let current = stripTrailingSeparators(value, windows);
  const tail: string[] = [];
  let hops = 0;

  for (;;) {
    try {
      const resolved = NodeFS.realpathSync.native(current);
      return tail.length === 0 ? resolved : pathMod.join(resolved, ...tail.reverse());
    } catch {
      // Fall through to dangling-symlink or ancestor resolution.
    }

    try {
      const linkTarget = NodeFS.readlinkSync(current);
      hops += 1;
      if (hops > MAX_SYMLINK_HOPS) return null;
      const parentDir = pathMod.dirname(current);
      let realParent = parentDir;
      try {
        realParent = NodeFS.realpathSync.native(parentDir);
      } catch {
        // Keep lexical parent if realpath is unavailable.
      }
      current = stripTrailingSeparators(pathMod.resolve(realParent, linkTarget), windows);
      continue;
    } catch {
      // Not a symlink; walk up to the parent directory.
    }

    const parent = pathMod.dirname(current);
    if (parent === current) return null;
    const base = pathMod.basename(current);
    if (base.length > 0) tail.push(base);
    current = stripTrailingSeparators(parent, windows);
  }
}

function matchesOfficialTarget(candidate: string, target: string, windows: boolean): boolean {
  if (!isAbsolutePath(candidate, windows) || !isAbsolutePath(target, windows)) return false;
  const left = segments(candidate, windows);
  const right = segments(target, windows);
  if (left.length < right.length) return false;
  if (!right.every((segment, index) => left[index] === segment)) return false;
  // Allow user git worktree checkouts strictly inside `<officialHome>/worktrees/<project>/<worktree>/...`
  // while keeping `<officialHome>/worktrees` and `<officialHome>/worktrees/<project>` refused.
  if (left[right.length] === "worktrees" && left.length >= right.length + 3) return false;
  return true;
}

/**
 * Whether `dir` is or sits inside an official T3 Code home (`~/.t3`, `~/.t3-nightly`, `~/.t3-dev`)
 * after expanding `~`, normalizing separators and `.`/`..`, and following symlinks. Worktree
 * checkouts under `<officialHome>/worktrees/<project>/<worktree>/...` are allowed unless they
 * resolve via symlink back into an official T3 Code home.
 */
export function isOfficialT3Home(dir: string, homeDirectory: string): boolean {
  const windows = WINDOWS_PATH.test(homeDirectory);
  if (!isAbsolutePath(homeDirectory, windows)) return false;
  const named = expandHome(dir.trim(), homeDirectory, windows);
  if (!isAbsolutePath(named, windows)) return false;
  const pathMod = windows ? NodePath.win32 : NodePath.posix;
  const targets = OFFICIAL_T3_HOME_NAMES.map((name) => pathMod.join(homeDirectory, name));
  if (targets.some((target) => matchesOfficialTarget(named, target, windows))) return true;
  // A symlink can name T3 Code's home too, either way round (including from inside a worktree).
  const realDir = resolveRealPath(named, windows);
  if (realDir === null) return false;
  return targets.some((target) => {
    const realTarget = resolveRealPath(target, windows);
    return realTarget !== null && matchesOfficialTarget(realDir, realTarget, windows);
  });
}

/**
 * Synchronous, zero-Effect guard for standalone startup paths such as `serviceLauncher.ts`.
 */
export function assertAllowedR3BaseDirSync(
  baseDir: string,
  options: {
    readonly moduleDir?: string | undefined;
    readonly env?: Readonly<Record<string, string | undefined>> | undefined;
    readonly homeDirectory: string;
  },
): void {
  const isR3 =
    readPackagedR3AppFlavor(options.moduleDir) === "r3" ||
    normalizeAppFlavor(options.env?.T3CODE_APP_FLAVOR) === "r3";
  if (!isR3) return;
  const windows = WINDOWS_PATH.test(options.homeDirectory);
  const pathMod = windows ? NodePath.win32 : NodePath.posix;
  const resolved = pathMod.resolve(expandHome(baseDir.trim(), options.homeDirectory, windows));
  if (isOfficialT3Home(resolved, options.homeDirectory)) {
    throw new Error(officialT3HomeRefusalMessage(resolved));
  }
}
