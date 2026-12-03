import { normalizeAppFlavor, readPackagedR3AppFlavor } from "@t3tools/shared/r3StateHome";
import * as Config from "effect/Config";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";

const appFlavorConfig = Config.String("T3CODE_APP_FLAVOR").pipe(Config.option);

let cachedDefaultPackagedFlavor: "r3" | null | undefined;

function defaultPackagedAppFlavor(): "r3" | undefined {
  if (cachedDefaultPackagedFlavor === undefined) {
    cachedDefaultPackagedFlavor = readPackagedR3AppFlavor(import.meta.dirname) ?? null;
  }
  return cachedDefaultPackagedFlavor ?? undefined;
}

export const isR3ServerBuild = Effect.fn("R3CliIsolation.isR3ServerBuild")(function* () {
  if (defaultPackagedAppFlavor() === "r3") return true;
  const configured = yield* appFlavorConfig.pipe(Effect.orElseSucceed(() => Option.none()));
  return normalizeAppFlavor(Option.getOrUndefined(configured)) === "r3";
});

export const resolveServerDefaultPort = Effect.fn("R3CliIsolation.resolveDefaultPort")(function* (
  defaultPort: number,
) {
  return (yield* isR3ServerBuild()) ? defaultPort + 1 : defaultPort;
});
