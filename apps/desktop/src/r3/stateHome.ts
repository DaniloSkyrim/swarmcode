import type { DesktopAppFlavor } from "../app/DesktopStatePaths.ts";

export { isOfficialT3Home, normalizeAppFlavor } from "@t3tools/shared/r3StateHome";

/**
 * The server prefers T3CODE_HOME to the desktop's bootstrap home, so an inherited T3 Code home the
 * desktop ignored would still reach R3's backend. Whenever one is set, R3 hands its backend the
 * home it resolved under that name instead, which keeps the two on the same state directory.
 */
export const r3BackendHomeEnv = (
  flavor: DesktopAppFlavor,
  inheritedHome: string | undefined,
  baseDir: string,
): { readonly T3CODE_HOME?: string } =>
  flavor === "r3" && inheritedHome?.trim() ? { T3CODE_HOME: baseDir } : {};
