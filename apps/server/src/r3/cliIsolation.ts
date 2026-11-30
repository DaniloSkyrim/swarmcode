import {
  isOfficialT3Home,
  normalizeAppFlavor,
  officialT3HomeRefusalMessage,
  R3_HOME_NAME,
  readPackagedR3AppFlavor,
} from "@t3tools/shared/r3StateHome";
import * as Config from "effect/Config";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as CliError from "effect/cli/CliError";

const appFlavorConfig = Config.String("T3CODE_APP_FLAVOR").pipe(Config.option);

let cachedDefaultPackagedFlavor: "r3" | null | undefined;

function defaultPackagedAppFlavor(): "r3" | undefined {
  if (cachedDefaultPackagedFlavor === undefined) {
    cachedDefaultPackagedFlavor = readPackagedR3AppFlavor(import.meta.dirname) ?? null;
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
    if (isOfficialT3Home(baseDir, homeDirectory)) {
      return yield* new CliError.UserError({
        cause: baseDir,
        userMessage: officialT3HomeRefusalMessage(baseDir),
      });
    }
  },
);

export const resolveServerDefaultPort = Effect.fn("R3CliIsolation.resolveDefaultPort")(function* (
  defaultPort: number,
) {
  return (yield* isR3ServerBuild()) ? defaultPort + 1 : defaultPort;
});
