// @effect-diagnostics nodeBuiltinImport:off -- Symlink and desktop IPC socket regression fixtures use real filesystem and socket handles.
import * as NodeFSP from "node:fs/promises";
import * as NodeNet from "node:net";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it } from "@effect/vitest";
import type { DesktopAppActivationRequest } from "@t3tools/contracts";
import { resolveDesktopAppControlAddress } from "@t3tools/shared/desktopAppControl";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as NetService from "@t3tools/shared/Net";
import * as ConfigProvider from "effect/ConfigProvider";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Result from "effect/Result";
import { Command } from "effect/cli";
import * as CliError from "effect/cli/CliError";

import { makeCli } from "../binCli.ts";
import { resolveServerConfig, type CliServerFlags } from "../cli/config.ts";
import { DEFAULT_PORT } from "../config.ts";
import { readPackagedAppFlavor } from "./cliIsolation.ts";

const emptyServerFlags = (overrides: Partial<CliServerFlags> = {}): CliServerFlags => ({
  mode: Option.none(),
  port: Option.none(),
  host: Option.none(),
  baseDir: Option.none(),
  cwd: Option.none(),
  devUrl: Option.none(),
  noBrowser: Option.none(),
  bootstrapFd: Option.none(),
  autoBootstrapProjectFromCwd: Option.none(),
  logWebSocketEvents: Option.none(),
  tailscaleServeEnabled: Option.none(),
  tailscaleServePort: Option.none(),
  lan: Option.none(),
  ...overrides,
});

const resolveConfigWithEnv = (input: {
  readonly home: string;
  readonly flags?: Partial<CliServerFlags>;
  readonly env?: Record<string, string>;
  readonly prepareDirectories?: boolean;
  readonly selectAutomaticPort?: (
    preferred: number,
    host: string | undefined,
  ) => Effect.Effect<number, NetService.NetError | CliError.UserError>;
}) =>
  resolveServerConfig(emptyServerFlags(input.flags), Option.none(), {
    prepareDirectories: input.prepareDirectories ?? false,
    ...(input.selectAutomaticPort ? { selectAutomaticPort: input.selectAutomaticPort } : {}),
  }).pipe(
    Effect.provide(
      Layer.mergeAll(
        NodeServices.layer,
        NodeCrypto.layer,
        NetService.layer,
        ConfigProvider.layer(ConfigProvider.fromEnv({ env: input.env ?? {} })),
      ),
    ),
    Effect.provideService(HostProcess.HomeDirectory, input.home),
  );

const startFakeDesktop = Effect.fn(function* (baseDir: string) {
  const platform = yield* HostProcess.Platform;
  const userId = yield* HostProcess.UserId;
  const target = resolveDesktopAppControlAddress({
    stateDir: NodePath.join(baseDir, "userdata"),
    platform,
    tempDir: NodeOS.tmpdir(),
    userId,
    joinPath: NodePath.join,
  });
  return yield* Effect.acquireRelease(
    Effect.promise(async () => {
      if (target.directory !== null) {
        await NodeFSP.mkdir(target.directory, { recursive: true, mode: 0o700 });
        await NodeFSP.unlink(target.address).catch((error: NodeJS.ErrnoException) => {
          if (error.code !== "ENOENT") throw error;
        });
      }
      const received: DesktopAppActivationRequest[] = [];
      const server = NodeNet.createServer((socket) => {
        socket.setEncoding("utf8");
        let buffer = "";
        socket.on("data", (chunk) => {
          buffer += chunk;
          const newline = buffer.indexOf("\n");
          if (newline === -1) return;
          const request = JSON.parse(buffer.slice(0, newline)) as DesktopAppActivationRequest;
          received.push(request);
          socket.end(
            `${JSON.stringify({
              version: 1,
              requestId: request.requestId,
              ok: true,
              projectId: "project-1",
              threadId: "thread-1",
            })}\n`,
          );
        });
      });
      await new Promise<void>((resolve, reject) => {
        server.once("error", reject);
        server.listen(target.address, resolve);
      });
      return { server, received, target };
    }),
    ({ server, target: ownedTarget }) =>
      Effect.promise(async () => {
        await new Promise<void>((resolve) => server.close(() => resolve()));
        if (ownedTarget.directory !== null) {
          await NodeFSP.unlink(ownedTarget.address).catch((error: NodeJS.ErrnoException) => {
            if (error.code !== "ENOENT") throw error;
          });
        }
      }),
  );
});

describe("R3 server CLI isolation", () => {
  it.layer(NodeServices.layer)("official T3 home guard", (it) => {
    it.effect("refuses official T3 homes, variants, subfolders, ~, and symlinks in R3 mode", () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const home = yield* fs.makeTempDirectoryScoped({ prefix: "r3-cli-home-" });
        const officialT3 = path.join(home, ".t3");
        const officialNightly = path.join(home, ".t3-nightly");
        yield* fs.makeDirectory(officialT3, { recursive: true });
        yield* fs.makeDirectory(officialNightly, { recursive: true });
        yield* fs.symlink(officialT3, path.join(home, "t3-link"));
        yield* fs.symlink(officialNightly, path.join(home, "nightly-link"));
        yield* fs.symlink(path.join(home, ".t3-dev"), path.join(home, "dangling-dev-link"));

        const forbidden = [
          "~/.t3",
          "~\\.t3",
          "~/.t3/userdata",
          "~/.t3-nightly",
          "~/.t3-nightly/userdata",
          "~/.t3-dev",
          "~/.t3-dev/sub",
          officialT3,
          `${home}/./.t3`,
          `${home}/other/../.t3-nightly`,
          path.join(home, "t3-link"),
          path.join(home, "t3-link", "new-child"),
          path.join(home, "nightly-link", "userdata"),
          path.join(home, "dangling-dev-link"),
          path.join(home, "dangling-dev-link", "nested"),
        ];

        for (const candidate of forbidden) {
          const viaFlag = yield* resolveConfigWithEnv({
            home,
            flags: { baseDir: Option.some(candidate) },
            env: { T3CODE_APP_FLAVOR: "r3" },
            prepareDirectories: true,
            selectAutomaticPort: () => Effect.succeed(3774),
          }).pipe(Effect.result);
          assert.isTrue(
            Result.isFailure(viaFlag) && CliError.isCliError(viaFlag.failure),
            `expected --base-dir ${candidate} to be refused in R3 mode`,
          );

          const viaEnv = yield* resolveConfigWithEnv({
            home,
            env: { T3CODE_APP_FLAVOR: "r3", T3CODE_HOME: candidate },
            prepareDirectories: true,
            selectAutomaticPort: () => Effect.succeed(3774),
          }).pipe(Effect.result);
          assert.isTrue(
            Result.isFailure(viaEnv) && CliError.isCliError(viaEnv.failure),
            `expected T3CODE_HOME=${candidate} to be refused in R3 mode`,
          );
        }

        // Refusal happens before directory preparation, so no userdata directory was created.
        assert.isFalse(yield* fs.exists(path.join(officialT3, "userdata")));
        assert.isFalse(yield* fs.exists(path.join(officialNightly, "userdata")));
        assert.isFalse(yield* fs.exists(path.join(home, ".t3-dev")));
      }).pipe(Effect.scoped),
    );

    it.effect("defaults R3 to ~/.r3-code and leaves stock T3 Code unchanged", () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const home = yield* fs.makeTempDirectoryScoped({ prefix: "r3-cli-default-" });

        const r3Default = yield* resolveConfigWithEnv({
          home,
          env: { T3CODE_APP_FLAVOR: "r3" },
          selectAutomaticPort: () => Effect.succeed(3774),
        });
        assert.equal(r3Default.baseDir, path.join(home, ".r3-code"));

        const r3Custom = yield* resolveConfigWithEnv({
          home,
          flags: { baseDir: Option.some(path.join(home, ".t3-other")) },
          env: { T3CODE_APP_FLAVOR: "r3" },
          selectAutomaticPort: () => Effect.succeed(3774),
        });
        assert.equal(r3Custom.baseDir, path.join(home, ".t3-other"));

        const stockDefault = yield* resolveConfigWithEnv({
          home,
          selectAutomaticPort: () => Effect.succeed(3773),
        });
        assert.equal(stockDefault.baseDir, path.join(home, ".t3"));

        const stockExplicit = yield* resolveConfigWithEnv({
          home,
          flags: { baseDir: Option.some("~/.t3-nightly") },
          env: { T3CODE_APP_FLAVOR: "standard" },
          selectAutomaticPort: () => Effect.succeed(3773),
        });
        assert.equal(stockExplicit.baseDir, path.join(home, ".t3-nightly"));
      }).pipe(Effect.scoped),
    );

    it.effect("refuses t3 app --base-dir ~/.t3 and official T3CODE_HOME in R3 mode", () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const home = yield* fs.makeTempDirectoryScoped({ prefix: "r3-cli-app-" });
        const officialT3 = path.join(home, ".t3");
        const workspace = path.join(home, "project");
        yield* fs.makeDirectory(officialT3, { recursive: true });
        yield* fs.makeDirectory(workspace, { recursive: true });
        yield* fs.symlink(officialT3, path.join(home, "t3-link"));

        const desktop = yield* startFakeDesktop(officialT3);

        const runApp = (args: ReadonlyArray<string>, env: Record<string, string>) =>
          Command.runWith(makeCli(), { version: "0.0.0" })(["app", ...args]).pipe(
            Effect.provide(
              Layer.mergeAll(
                NodeServices.layer,
                NodeCrypto.layer,
                NetService.layer,
                ConfigProvider.layer(ConfigProvider.fromEnv({ env })),
              ),
            ),
            Effect.provideService(HostProcess.HomeDirectory, home),
            Effect.provideService(HostProcess.WorkingDirectory, workspace),
          );

        const byFlag = yield* runApp(["--base-dir", "~/.t3", workspace], {
          T3CODE_APP_FLAVOR: "r3",
        }).pipe(Effect.result);
        assert.isTrue(Result.isFailure(byFlag) && CliError.isCliError(byFlag.failure));

        const bySymlink = yield* runApp(["--base-dir", path.join(home, "t3-link"), workspace], {
          T3CODE_APP_FLAVOR: "r3",
        }).pipe(Effect.result);
        assert.isTrue(Result.isFailure(bySymlink) && CliError.isCliError(bySymlink.failure));

        const byEnv = yield* runApp([workspace], {
          T3CODE_APP_FLAVOR: "r3",
          T3CODE_HOME: "~/.t3",
        }).pipe(Effect.result);
        assert.isTrue(Result.isFailure(byEnv) && CliError.isCliError(byEnv.failure));

        assert.equal(desktop.received.length, 0);

        // Stock T3 Code still reaches the official desktop socket.
        yield* runApp(["--base-dir", "~/.t3", workspace], {});
        assert.equal(desktop.received.length, 1);
      }).pipe(Effect.scoped),
    );
  });

  it.layer(NodeServices.layer)("automatic port search", (it) => {
    it.effect(
      "starts automatic port search at R3's port (3774) in R3 mode and 3773 in stock mode",
      () =>
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem;
          const home = yield* fs.makeTempDirectoryScoped({ prefix: "r3-cli-port-" });
          const probed: Array<number> = [];

          const probePort = (preferred: number) => {
            probed.push(preferred);
            return Effect.succeed(preferred);
          };

          const r3Web = yield* resolveConfigWithEnv({
            home,
            env: { T3CODE_APP_FLAVOR: "r3" },
            selectAutomaticPort: probePort,
          });
          assert.equal(r3Web.port, DEFAULT_PORT + 1);

          const botsAlias = yield* resolveConfigWithEnv({
            home,
            env: { T3CODE_APP_FLAVOR: "bots" },
            selectAutomaticPort: probePort,
          });
          assert.equal(botsAlias.port, DEFAULT_PORT + 1);

          const r3Desktop = yield* resolveConfigWithEnv({
            home,
            flags: { mode: Option.some("desktop") },
            env: { T3CODE_APP_FLAVOR: "r3" },
            selectAutomaticPort: probePort,
          });
          assert.equal(r3Desktop.port, DEFAULT_PORT + 1);

          const stockWeb = yield* resolveConfigWithEnv({
            home,
            selectAutomaticPort: probePort,
          });
          assert.equal(stockWeb.port, DEFAULT_PORT);

          assert.deepEqual(probed, [DEFAULT_PORT + 1, DEFAULT_PORT + 1, DEFAULT_PORT]);
        }).pipe(Effect.scoped),
    );
  });

  it.layer(NodeServices.layer)("packaged flavor detection", (it) => {
    it.effect("reads t3codeAppFlavor from app.asar and Windows sibling app.asar manifests", () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const root = yield* fs.makeTempDirectoryScoped({ prefix: "r3-packaged-flavor-" });

        // macOS / Linux layout: app.asar/apps/server/dist + app.asar/package.json
        const posixDist = path.join(root, "posix", "app.asar", "apps", "server", "dist");
        yield* fs.makeDirectory(posixDist, { recursive: true });
        yield* fs.writeFileString(
          path.join(root, "posix", "app.asar", "package.json"),
          JSON.stringify({ name: "t3code", t3codeAppFlavor: "r3" }),
        );
        assert.equal(readPackagedAppFlavor(posixDist), "r3");

        // Windows layout: resources/server.asar/apps/server/dist + sibling resources/app.asar/package.json
        const winDist = path.join(
          root,
          "win",
          "resources",
          "server.asar",
          "apps",
          "server",
          "dist",
        );
        yield* fs.makeDirectory(winDist, { recursive: true });
        yield* fs.makeDirectory(path.join(root, "win", "resources", "app.asar"), {
          recursive: true,
        });
        yield* fs.writeFileString(
          path.join(root, "win", "resources", "server.asar", "package.json"),
          JSON.stringify({ name: "t3code-server" }),
        );
        yield* fs.writeFileString(
          path.join(root, "win", "resources", "app.asar", "package.json"),
          JSON.stringify({ name: "t3code", t3codeAppFlavor: "r3" }),
        );
        assert.equal(readPackagedAppFlavor(winDist), "r3");

        // Standard / unpacked layout: no t3codeAppFlavor field.
        const standardDist = path.join(root, "standard", "app.asar", "apps", "server", "dist");
        yield* fs.makeDirectory(standardDist, { recursive: true });
        yield* fs.writeFileString(
          path.join(root, "standard", "app.asar", "package.json"),
          JSON.stringify({ name: "t3code" }),
        );
        assert.isUndefined(readPackagedAppFlavor(standardDist));
      }).pipe(Effect.scoped),
    );
  });
});
