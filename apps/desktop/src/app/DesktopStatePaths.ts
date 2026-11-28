// @effect-diagnostics nodeBuiltinImport:off - the R3 state migration runs before Electron is ready and must stay synchronous.
import * as NodeFS from "node:fs";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

export class R3StateMigrationError extends Schema.TaggedError<R3StateMigrationError>()(
  "R3StateMigrationError",
  { stateDir: Schema.String, cause: Schema.Defect() },
) {
  override get message(): string {
    return `Failed to carry legacy T3 Bots state into ${this.stateDir}.`;
  }
}

const DESKTOP_APP_FLAVORS = ["standard", "r3"] as const;
export type DesktopAppFlavor = (typeof DESKTOP_APP_FLAVORS)[number];

export function normalizeDesktopAppFlavor(value: string | null | undefined): DesktopAppFlavor {
  const normalized = value?.trim().toLowerCase();
  return normalized === "r3" || normalized === "bots" ? "r3" : "standard";
}

export type JoinPath = (first: string, ...segments: string[]) => string;

function normalizeConfiguredBaseDir(t3Home: Option.Option<string>): Option.Option<string> {
  if (Option.isNone(t3Home)) {
    return Option.none();
  }
  const trimmed = t3Home.value.trim();
  return trimmed.length > 0 ? Option.some(trimmed) : Option.none();
}

export function resolveDesktopBaseDir(input: {
  readonly homeDirectory: string;
  readonly joinPath: JoinPath;
  readonly t3Home: Option.Option<string>;
  readonly appFlavor?: DesktopAppFlavor;
}): string {
  return Option.getOrElse(normalizeConfiguredBaseDir(input.t3Home), () =>
    input.joinPath(input.homeDirectory, input.appFlavor === "r3" ? ".r3-code" : ".t3"),
  );
}

export function resolveDesktopStateDir(input: {
  readonly baseDir: string;
  readonly isDevelopment: boolean;
  readonly joinPath: JoinPath;
  readonly t3Home: Option.Option<string>;
}): string {
  const useDevSubdir =
    input.isDevelopment && Option.isNone(normalizeConfiguredBaseDir(input.t3Home));
  return input.joinPath(input.baseDir, useDevSubdir ? "dev" : "userdata");
}

/**
 * Runs while the desktop environment is built, before Clerk registers its scheme, so it must not
 * yield to the event loop: Electron rejects scheme registration once the app is ready.
 */
export const migrateR3ServerState = Effect.fn("desktop.statePaths.migrateR3ServerState")(
  function* (input: {
    readonly appFlavor: DesktopAppFlavor;
    readonly baseDir: string;
    readonly stateDir: string;
    readonly homeDirectory: string;
    readonly isDevelopment: boolean;
    readonly joinPath: JoinPath;
  }) {
    if (input.appFlavor !== "r3" || input.isDevelopment) return false;
    const defaultBaseDir = input.joinPath(input.homeDirectory, ".r3-code");
    if (input.baseDir !== defaultBaseDir) return false;
    const legacyStateDir = input.joinPath(input.homeDirectory, ".t3-bots", "userdata");
    return yield* Effect.try({
      try: () => {
        if (NodeFS.existsSync(input.stateDir) || !NodeFS.existsSync(legacyStateDir)) return false;
        NodeFS.mkdirSync(input.baseDir, { recursive: true });
        NodeFS.cpSync(legacyStateDir, input.stateDir, { recursive: true });
        return true;
      },
      catch: (cause) => new R3StateMigrationError({ stateDir: input.stateDir, cause }),
    });
  },
);
