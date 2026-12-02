#!/usr/bin/env node
import * as NodeRuntime from "@effect/platform-node/NodeRuntime";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Console from "effect/Console";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import { Argument, Command, Flag } from "effect/cli";
import { hashFile } from "./r3-release/artifacts.ts";
import { failure, formatJson, updatePaths } from "./r3-update/io.ts";
import {
  appCount,
  ensureLauncher,
  inspectAppImage,
  linuxInstallPaths,
  openApp,
} from "./r3-update/linux.ts";

/**
 * Puts an R3 AppImage at the stable install path with its app-menu launcher. Use it for the first
 * install and to reinstall by hand; `r3-update` and the in-app updater replace it from then on.
 */
const cli = Command.make(
  "r3-linux-install",
  {
    appImage: Argument.String("appimage").pipe(
      Argument.withDescription("The R3 Code AppImage to install."),
    ),
    open: Flag.Boolean("open").pipe(
      Flag.withDefault(false),
      Flag.withDescription("Start R3 Code once it is installed."),
    ),
  },
  (options) =>
    Effect.scoped(
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        if (
          (yield* HostProcess.Platform) !== "linux" ||
          (yield* HostProcess.Architecture) !== "x64"
        ) {
          return yield* failure("install R3 AppImage", "Linux x64 is required");
        }
        const env = yield* HostProcess.Environment;
        const paths = linuxInstallPaths(
          yield* HostProcess.HomeDirectory,
          env.XDG_DATA_HOME,
          env.XDG_CONFIG_HOME,
        );
        const sourcePath = yield* fs.realPath(path.resolve(options.appImage));
        const sourceInfo = yield* fs.stat(sourcePath);
        if (sourceInfo.type !== "File") {
          return yield* failure("verify R3 AppImage", `${sourcePath} is not a regular file`);
        }
        const installedPath = yield* fs
          .realPath(paths.app)
          .pipe(Effect.orElseSucceed(() => paths.app));
        if (sourcePath === installedPath) {
          return yield* failure(
            "install R3 AppImage",
            `${paths.app} is already the installed copy`,
          );
        }
        if ((yield* appCount(paths.profile)) > 0) {
          return yield* failure("install R3 AppImage", "quit R3 Code first");
        }
        const previous = (yield* fs.exists(paths.app))
          ? (yield* inspectAppImage(paths.app)).version
          : null;
        const sourceDigest = yield* hashFile(sourcePath, "sha256", "hex");
        yield* fs.makeDirectory(paths.dir, { recursive: true, mode: 0o755 });
        const stagedDir = yield* fs.realPath(paths.dir);
        const staged = yield* Effect.scoped(
          Effect.gen(function* () {
            const stagedPath = yield* fs.makeTempFileScoped({
              directory: stagedDir,
              prefix: ".R3-Code.AppImage.",
              suffix: ".new",
            });
            yield* fs.copyFile(sourcePath, stagedPath);
            if ((yield* hashFile(stagedPath, "sha256", "hex")) !== sourceDigest) {
              return yield* failure("verify staged R3 AppImage", stagedPath);
            }
            yield* fs.chmod(stagedPath, 0o755);
            const inspected = yield* inspectAppImage(stagedPath);
            // A rename over the old copy: a launch never sees a half-written AppImage.
            yield* fs.rename(stagedPath, paths.app);
            return inspected;
          }),
        );
        yield* ensureLauncher(paths);
        if (options.open) yield* openApp(paths.app, (yield* updatePaths).t3Home);
        yield* Console.log(
          formatJson({
            installed: paths.app,
            version: staged.version,
            commit: staged.commit,
            previous,
            launcher: paths.launcher,
            opened: options.open,
          }),
        );
      }),
    ),
).pipe(Command.withDescription("Install an R3 Code AppImage for this Linux user."));

if (import.meta.main) {
  Command.run(cli, { version: "1.0.0" }).pipe(
    Effect.provide(NodeServices.layer),
    NodeRuntime.runMain,
  );
}
