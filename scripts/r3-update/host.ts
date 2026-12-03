import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as Path from "effect/Path";
import { command, failure, run } from "./io.ts";
import * as linux from "./linux.ts";
import * as macos from "./macos.ts";
import { R3_APP } from "./model.ts";

type Bundle = macos.Bundle;

const ditto = (source: string, target: string) => command("/usr/bin/ditto", [source, target]);
const copy = (source: string, target: string) =>
  command("cp", ["-a", "--reflink=auto", "--", source, target]);

/** How the updater installs, inspects, starts and stops R3 on macOS. */
const macHost = {
  platform: "mac",
  app: R3_APP,
  staged: "/Applications/.R3 Code.app.new",
  previous: "/Applications/.R3 Code.app.old",
  failed: "/Applications/.R3 Code.app.failed",
  /** The installed app's name inside a backup. */
  backupApp: "R3 Code.app",
  artifactExtension: ".dmg",
  // An ad hoc signed build is a new app to macOS privacy controls, so a Dock-style launch can
  // block the server on a Desktop/Documents access prompt until someone answers it.
  installedHealthCheck:
    "verify installed R3 server (if R3 is waiting on a macOS folder-access prompt, allow it, or set up R3_CODESIGN_IDENTITY so permissions survive updates)",
  copyApp: ditto,
  copyTree: ditto,
  inspect: macos.inspectBundle,
  verifyStaged: (app: string) =>
    command("/usr/bin/codesign", ["--verify", "--deep", "--strict", app]).pipe(Effect.asVoid),
  health: macos.backendHealth,
  appCount: (app: string) => macos.appCount(app),
  isAlive: (pid: number) =>
    run("/bin/ps", ["-p", String(pid), "-o", "pid="]).pipe(Effect.map(({ code }) => code === 0)),
  quit: macos.quitApp,
  open: (app: string, t3Home: string) => macos.openApp(app, t3Home).pipe(Effect.asVoid),
  /** `bundle` as it runs once installed at {@link R3_APP}. */
  installed: (bundle: Bundle, path: Path.Path) => ({
    ...bundle,
    bundle: R3_APP,
    executable: path.join(R3_APP, "Contents", "MacOS", path.basename(bundle.executable)),
  }),
  afterInstall: Effect.void,
  /** Opens a built artifact for its smoke test and install; the scope unmounts it. */
  openArtifact: macos.mountDmg,
  smokeTest: macos.smokeTest,
} as const;

/** How the updater installs, inspects, starts and stops R3's AppImage on Linux. */
const linuxHost = (paths: linux.LinuxInstallPaths) =>
  ({
    platform: "linux",
    app: paths.app,
    staged: paths.staged,
    previous: paths.previous,
    failed: paths.failed,
    backupApp: "R3-Code.AppImage",
    artifactExtension: ".AppImage",
    installedHealthCheck: "verify installed R3 server",
    copyApp: copy,
    copyTree: copy,
    inspect: linux.inspectAppImage,
    // AppImages carry no signature; inspecting one checks its R3 manifest and desktop entry.
    verifyStaged: (_app: string) => Effect.void,
    health: linux.backendHealth,
    // One R3 runs per profile, so the profile's lock names it whichever AppImage it runs from.
    appCount: (_app: string) => linux.appCount(paths.profile),
    isAlive: linux.isAlive,
    quit: (_app: string, state: string) => linux.quitApp(paths.profile, state),
    open: linux.openApp,
    installed: (bundle: Bundle, _path: Path.Path) => ({
      ...bundle,
      bundle: paths.app,
      executable: paths.app,
    }),
    afterInstall: linux.ensureLauncher(paths),
    openArtifact: linux.inspectAppImage,
    smokeTest: linux.smokeTest,
  }) as const;

export type UpdateHost = typeof macHost | ReturnType<typeof linuxHost>;

/** The updater's host: macOS, or Linux x64 for the AppImage. */
export const updateHost = Effect.gen(function* () {
  const platform = yield* HostProcess.Platform;
  if (platform === "darwin") return macHost as UpdateHost;
  if (platform === "linux" && (yield* HostProcess.Architecture) === "x64") {
    const env = yield* HostProcess.Environment;
    return linuxHost(
      linux.linuxInstallPaths(
        yield* HostProcess.HomeDirectory,
        env.XDG_DATA_HOME,
        env.XDG_CONFIG_HOME,
      ),
    ) as UpdateHost;
  }
  return yield* failure("run R3 updater", "macOS or Linux x64 is required");
});
