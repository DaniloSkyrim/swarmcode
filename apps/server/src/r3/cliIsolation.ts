// @effect-diagnostics nodeBuiltinImport:off - packaged flavor manifest lookup runs synchronously without adding FileSystem to CLI base-dir resolution.
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

import {
  isOfficialT3HomeOrInside,
  normalizeAppFlavor,
  R3_HOME_NAME,
} from "@t3tools/shared/r3StateHome";
import * as Config from "effect/Config";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as CliError from "effect/cli/CliError";

const appFlavorConfig = Config.String("T3CODE_APP_FLAVOR").pipe(
  Config.option,
  Config.map(Option.map((value) => value.trim())),
  Config.map(Option.filter((value) => value.length > 0)),
);

let cachedDefaultPackagedFlavor: "r3" | null | undefined;

/**
 * Reads `t3codeAppFlavor` from the packaged app manifest beside the bundled server entry:
 * `app.asar/package.json` on macOS/Linux, or the sibling `app.asar/package.json` when running from
 * Windows `resources/server.asar`. Unpacked dev checkouts carry no `t3codeAppFlavor` field.
 */
export function readPackagedAppFlavor(moduleDir = import.meta.dirname): "r3" | undefined {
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
        typeof (parsed as { readonly t3codeAppFlavor?: unknown }).t3codeAppFlavor === "string" &&
        normalizeAppFlavor((parsed as { readonly t3codeAppFlavor: string }).t3codeAppFlavor) ===
          "r3"
      ) {
        return "r3";
      }
    } catch {
      // Missing or unreadable manifest: keep checking candidates.
    }
  }
  return undefined;
}

function defaultPackagedAppFlavor(): "r3" | undefined {
  if (cachedDefaultPackagedFlavor === undefined) {
    cachedDefaultPackagedFlavor = readPackagedAppFlavor() ?? null;
  }
  return cachedDefaultPackagedFlavor ?? undefined;
}

const isR3ServerBuild = Effect.fn("R3CliIsolation.isR3ServerBuild")(function* () {
  if (defaultPackagedAppFlavor() === "r3") return true;
  const configured = yield* appFlavorConfig.pipe(Effect.orElseSucceed(() => Option.none()));
  return normalizeAppFlavor(Option.getOrUndefined(configured)) === "r3";
});

export const resolveServerDefaultHomeName = Effect.fn("R3CliIsolation.resolveDefaultHomeName")(
  function* () {
    return (yield* isR3ServerBuild()) ? R3_HOME_NAME : ".t3";
  },
);

export const assertAllowedServerBaseDir = Effect.fn("R3CliIsolation.assertAllowedBaseDir")(
  function* (baseDir: string, homeDirectory: string) {
    if (!(yield* isR3ServerBuild())) return;
    if (isOfficialT3HomeOrInside(baseDir, homeDirectory)) {
      return yield* new CliError.UserError({
        cause: baseDir,
        userMessage: `Refusing to use official T3 Code data directory (${baseDir}) in R3 Code. Unset T3CODE_HOME or pass a different --base-dir (default: ~/${R3_HOME_NAME}).`,
      });
    }
  },
);

export const resolveServerDefaultPort = Effect.fn("R3CliIsolation.resolveDefaultPort")(function* (
  defaultPort: number,
) {
  return (yield* isR3ServerBuild()) ? defaultPort + 1 : defaultPort;
});
