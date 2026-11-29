// @effect-diagnostics nodeBuiltinImport:off - resolving symlinked state homes runs synchronously during startup.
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

function matchesAnyTarget(
  dir: string,
  targets: ReadonlyArray<string>,
  homeDirectory: string,
  windows: boolean,
  allowInside: boolean,
): boolean {
  const matches = (a: string, b: string) => {
    if (!isAbsolutePath(a, windows) || !isAbsolutePath(b, windows)) return false;
    const left = segments(a, windows);
    const right = segments(b, windows);
    if (allowInside ? left.length < right.length : left.length !== right.length) return false;
    return right.every((segment, index) => left[index] === segment);
  };
  const named = expandHome(dir.trim(), homeDirectory, windows);
  if (targets.some((target) => matches(named, target))) return true;
  // A symlink can name T3 Code's home too, either way round.
  const realDir = resolveRealPath(named, windows);
  if (realDir === null) return false;
  return targets.some((target) => {
    const realTarget = resolveRealPath(target, windows);
    return realTarget !== null && matches(realDir, realTarget);
  });
}

/**
 * Whether `dir` names official T3 Code's home, `officialHome`. T3 Code exports its T3CODE_HOME
 * to its terminals and agents, so R3 started from one inherits it; on Windows the inherited value
 * may differ from R3's own spelling in case, separators or a trailing separator, start with an
 * unexpanded `~`, or be a symlink to it.
 */
export function isOfficialT3Home(dir: string, officialHome: string): boolean {
  const windows = WINDOWS_PATH.test(officialHome);
  const pathMod = windows ? NodePath.win32 : NodePath.posix;
  const homeDirectory = pathMod.dirname(stripTrailingSeparators(officialHome, windows));
  return matchesAnyTarget(dir, [officialHome], homeDirectory, windows, false);
}

/**
 * Whether `dir` is or sits inside official T3 Code's home (`~/.t3` and its nightly and dev
 * variants) after expanding `~`, normalizing separators and `.`/`..`, and following symlinks.
 */
export function isOfficialT3HomeOrInside(dir: string, homeDirectory: string): boolean {
  const windows = WINDOWS_PATH.test(homeDirectory);
  const pathMod = windows ? NodePath.win32 : NodePath.posix;
  const targets = OFFICIAL_T3_HOME_NAMES.map((name) => pathMod.join(homeDirectory, name));
  return matchesAnyTarget(dir, targets, homeDirectory, windows, true);
}
