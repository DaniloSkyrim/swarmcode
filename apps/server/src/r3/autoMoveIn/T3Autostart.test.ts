import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it } from "@effect/vitest";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";

import * as ProcessRunner from "../../processRunner.ts";
import {
  launchesT3Desktop,
  readT3Autostart,
  restoreT3Autostart,
  startupEntryOwner,
  stopT3Autostart,
} from "./T3Autostart.ts";

const T3_UNIT = (home: string) =>
  [
    "[Service]",
    `Environment=T3CODE_HOME=${home}/.t3`,
    `ExecStart=${home}/.t3/runtime/versions/0.1.14-nightly.20261130.5479/t3 __service-launcher`,
  ].join("\n");

/** systemd, launchd and Task Scheduler as far as these tests need them, keeping on/off state. */
const fakeRunner = (initiallyOn: boolean) => {
  const commands: Array<string> = [];
  let on = initiallyOn;
  const runner = ProcessRunner.ProcessRunner.of({
    run: (input) =>
      Effect.sync(() => {
        const command = `${input.command.split("\\").at(-1)} ${input.args.join(" ")}`;
        commands.push(command);
        if (input.args.includes("disable") || input.args.includes("/DISABLE")) on = false;
        if (input.args.includes("enable") || input.args.includes("/ENABLE")) on = true;
        const stdout = command.includes("is-enabled")
          ? on
            ? "enabled\n"
            : "disabled\n"
          : command.includes("print-disabled")
            ? `disabled services = {\n\t"com.t3tools.t3code.service" => ${on ? "enabled" : "disabled"}\n}\n` // r3-compat: allow
            : command.includes("/XML")
              ? `<Task><Settings>${on ? "" : "<Enabled>false</Enabled>"}</Settings><Actions><Exec><Arguments>--headless "C:\\Users\\me\\.t3\\runtime\\versions\\0.1.14\\t3.exe"</Arguments></Exec></Actions></Task>`
              : "";
        return {
          stdout,
          stderr: "",
          code: ChildProcessSpawner.ExitCode(0),
          timedOut: false,
          stdoutTruncated: false,
          stderrTruncated: false,
          stdoutInvalidUtf8: false,
          stderrInvalidUtf8: false,
        };
      }),
  });
  return { runner, commands };
};

const withHost =
  (input: {
    readonly home: string;
    readonly platform: NodeJS.Platform;
    readonly runner: ProcessRunner.ProcessRunner["Service"];
    readonly env?: NodeJS.ProcessEnv;
    readonly executable?: string;
  }) =>
  <A, E, R>(effect: Effect.Effect<A, E, R>) =>
    effect.pipe(
      Effect.provideService(ProcessRunner.ProcessRunner, input.runner),
      Effect.provideService(HostProcess.HomeDirectory, input.home),
      Effect.provideService(HostProcess.Platform, input.platform),
      Effect.provideService(HostProcess.Environment, input.env ?? {}),
      Effect.provideService(HostProcess.UserId, 501),
      Effect.provideService(
        HostProcess.ExecutablePath,
        input.executable ?? "/opt/R3 Code/resources/r3code",
      ),
      Effect.provideService(HostProcess.InvokedAs, ""),
    );

describe("which server a startup entry runs", () => {
  const own = ["/opt/R3 Code/resources/r3code"];
  it("tells T3's pinned runtime from R3's own install", () => {
    assert.strictEqual(startupEntryOwner({ unit: T3_UNIT("/home/me"), ownPaths: own }), "t3");
    assert.strictEqual(
      startupEntryOwner({
        unit: `ExecStart="/opt/R3 Code/resources/r3code" --serve`,
        ownPaths: own,
      }),
      "r3",
    );
    assert.strictEqual(
      startupEntryOwner({
        unit: `${T3_UNIT("/home/me")}\nEnvironment=T3CODE_APP_FLAVOR=r3`,
        ownPaths: own,
      }),
      "r3",
    );
    assert.strictEqual(
      startupEntryOwner({ unit: "ExecStart=/home/me/.r3-code/bin/t3 serve", ownPaths: own }),
      "r3",
    );
    assert.strictEqual(
      startupEntryOwner({
        unit: "ExecStart=/home/me/.t3/runtime/versions/5580.r3.1/t3 __service-launcher",
        ownPaths: own,
      }),
      "r3",
    );
  });

  it("calls this process's own runtime R3's, even in T3's layout", () => {
    const runtime = "/home/me/.t3/runtime/versions/0.1.14/t3";
    assert.strictEqual(
      startupEntryOwner({ unit: `ExecStart=${runtime} __service-launcher`, ownPaths: [runtime] }),
      "r3",
    );
  });

  it("leaves a program it can't place unknown", () => {
    assert.strictEqual(
      startupEntryOwner({ unit: "ExecStart=/usr/local/bin/t3 serve", ownPaths: own }),
      "unknown",
    );
    assert.strictEqual(startupEntryOwner({ unit: "[Unit]", ownPaths: own }), "unknown");
  });

  it("reads a desktop file's Exec for T3's app, not R3's", () => {
    assert.isTrue(launchesT3Desktop("[Desktop Entry]\nExec=/home/me/Apps/T3-Code.AppImage %U"));
    assert.isFalse(launchesT3Desktop("[Desktop Entry]\nExec=/home/me/Apps/R3-Code.AppImage %U"));
    assert.isFalse(launchesT3Desktop("[Desktop Entry]\nExec=firefox"));
  });
});

it.layer(NodeServices.layer)("T3 Code's startup entries", (it) => {
  it.effect("Linux: turns T3's user service off and back on without starting it", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const home = yield* fs.makeTempDirectoryScoped({ prefix: "r3-autostart-" });
      const unitDir = path.join(home, ".config", "systemd", "user");
      yield* fs.makeDirectory(unitDir, { recursive: true });
      yield* fs.writeFileString(path.join(unitDir, "t3code.service"), T3_UNIT(home));
      const { runner, commands } = fakeRunner(true);
      const host = withHost({ home, platform: "linux", runner });

      const before = yield* readT3Autostart([]).pipe(host);
      assert.deepStrictEqual(
        before.entries.map((entry) => [entry.id, entry.state]),
        [["systemd-user:t3code.service", "on"]],
      );
      const stopped = yield* stopT3Autostart().pipe(host);
      assert.deepStrictEqual(stopped, {
        turnedOff: ["systemd-user:t3code.service"],
        failed: [],
      });
      const after = yield* readT3Autostart(stopped.turnedOff).pipe(host);
      assert.isTrue(after.stoppedByR3);
      const restored = yield* restoreT3Autostart(stopped.turnedOff).pipe(host);
      assert.deepStrictEqual(restored.stillOff, []);
      assert.deepStrictEqual(
        commands.filter((command) => !command.includes("is-enabled")),
        ["systemctl --user disable --now t3code.service", "systemctl --user enable t3code.service"],
      );
      assert.strictEqual(
        yield* fs.readFileString(path.join(unitDir, "t3code.service")),
        T3_UNIT(home),
      );
    }),
  );

  it.effect("Linux: never lists R3's own service, and only reports one it can't place", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const home = yield* fs.makeTempDirectoryScoped({ prefix: "r3-autostart-" });
      const unitDir = path.join(home, ".config", "systemd", "user");
      yield* fs.makeDirectory(unitDir, { recursive: true });
      const unit = path.join(unitDir, "t3code.service");
      const { runner, commands } = fakeRunner(true);
      const host = withHost({ home, platform: "linux", runner });

      yield* fs.writeFileString(
        unit,
        `ExecStart="/opt/R3 Code/resources/r3code" __service-launcher`,
      );
      assert.deepStrictEqual((yield* readT3Autostart([]).pipe(host)).entries, []);
      assert.deepStrictEqual(yield* stopT3Autostart().pipe(host), { turnedOff: [], failed: [] });

      yield* fs.writeFileString(unit, "ExecStart=/usr/local/bin/t3 __service-launcher");
      assert.deepStrictEqual(
        (yield* readT3Autostart([]).pipe(host)).entries.map((entry) => entry.state),
        ["manual"],
      );
      assert.deepStrictEqual(yield* stopT3Autostart().pipe(host), { turnedOff: [], failed: [] });
      assert.deepStrictEqual(commands, []);
    }),
  );

  it.effect("Linux: hides T3's login entries and restores exactly what it changed", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const home = yield* fs.makeTempDirectoryScoped({ prefix: "r3-autostart-" });
      const userDir = path.join(home, ".config", "autostart");
      const systemRoot = path.join(home, "etc-xdg");
      yield* fs.makeDirectory(userDir, { recursive: true });
      yield* fs.makeDirectory(path.join(systemRoot, "autostart"), { recursive: true });
      const userEntry =
        "[Desktop Entry]\nType=Application\nName=T3 Code\nExec=/home/me/T3-Code.AppImage\n";
      yield* fs.writeFileString(path.join(userDir, "t3code.desktop"), userEntry);
      yield* fs.writeFileString(
        path.join(userDir, "r3code.desktop"),
        "[Desktop Entry]\nExec=/home/me/R3-Code.AppImage\n",
      );
      yield* fs.writeFileString(
        path.join(systemRoot, "autostart", "t3code-system.desktop"),
        "[Desktop Entry]\nExec=/opt/T3 Code/t3code\n",
      );
      const { runner } = fakeRunner(true);
      const host = withHost({
        home,
        platform: "linux",
        runner,
        env: { XDG_CONFIG_DIRS: systemRoot },
      });

      const stopped = yield* stopT3Autostart().pipe(host);
      assert.deepStrictEqual(stopped.turnedOff, [
        "xdg-autostart:t3code.desktop",
        "xdg-autostart-system:t3code-system.desktop",
      ]);
      assert.include(
        yield* fs.readFileString(path.join(userDir, "t3code.desktop")),
        "[Desktop Entry]\nHidden=true\n",
      );
      assert.include(
        yield* fs.readFileString(path.join(userDir, "t3code-system.desktop")),
        "Hidden=true",
      );
      assert.notInclude(yield* fs.readFileString(path.join(userDir, "r3code.desktop")), "Hidden");
      const view = yield* readT3Autostart(stopped.turnedOff).pipe(host);
      assert.deepStrictEqual(
        view.entries.map((entry) => entry.state),
        ["off", "off"],
      );

      yield* restoreT3Autostart(stopped.turnedOff).pipe(host);
      assert.strictEqual(yield* fs.readFileString(path.join(userDir, "t3code.desktop")), userEntry);
      assert.isFalse(yield* fs.exists(path.join(userDir, "t3code-system.desktop")));
    }),
  );

  it.effect("macOS: boots out and disables T3's launch agent, and lists its login item", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const home = yield* fs.makeTempDirectoryScoped({ prefix: "r3-autostart-" });
      const agents = path.join(home, "Library", "LaunchAgents");
      yield* fs.makeDirectory(agents, { recursive: true });
      yield* fs.makeDirectory(path.join(home, "Applications", "T3 Code (Nightly).app"), {
        recursive: true,
      }); // r3-compat: allow
      yield* fs.writeFileString(
        path.join(agents, "com.t3tools.t3code.service.plist"), // r3-compat: allow
        `<plist><dict><key>ProgramArguments</key><array><string>${home}/.t3/runtime/versions/0.1.14/t3</string></array></dict></plist>`,
      );
      const { runner, commands } = fakeRunner(true);
      const host = withHost({ home, platform: "darwin", runner });

      const view = yield* readT3Autostart([]).pipe(host);
      assert.deepStrictEqual(
        view.entries.map((entry) => [entry.kind, entry.state]),
        [
          ["launchd", "on"],
          ["macos-login-item", "manual"],
        ],
      );
      const stopped = yield* stopT3Autostart().pipe(host);
      assert.deepStrictEqual(stopped.turnedOff, ["launchd:com.t3tools.t3code.service"]); // r3-compat: allow
      yield* restoreT3Autostart(stopped.turnedOff).pipe(host);
      assert.deepStrictEqual(
        commands.filter((command) => !command.includes("print-disabled")),
        [
          "launchctl bootout gui/501/com.t3tools.t3code.service", // r3-compat: allow
          "launchctl disable gui/501/com.t3tools.t3code.service", // r3-compat: allow
          "launchctl enable gui/501/com.t3tools.t3code.service", // r3-compat: allow
        ],
      );
    }),
  );

  it.effect("Windows: disables and ends T3's scheduled task, then enables it again", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const home = yield* fs.makeTempDirectoryScoped({ prefix: "r3-autostart-" });
      const { runner, commands } = fakeRunner(true);
      const host = withHost({
        home,
        platform: "win32",
        runner,
        env: { SystemRoot: "C:\\Windows", USERDOMAIN: "BOX", USERNAME: "me" },
        executable: "C:\\Program Files\\R3 Code\\R3 Code.exe",
      });
      const stopped = yield* stopT3Autostart().pipe(host);
      assert.deepStrictEqual(stopped.turnedOff, ["schtasks:t3code-BOX-me"]);
      yield* restoreT3Autostart(stopped.turnedOff).pipe(host);
      assert.deepStrictEqual(
        commands.filter((command) => !command.includes("/XML")),
        [
          "schtasks.exe /Change /TN t3code-BOX-me /DISABLE",
          "schtasks.exe /End /TN t3code-BOX-me",
          "schtasks.exe /Change /TN t3code-BOX-me /ENABLE",
        ],
      );
    }),
  );
});
