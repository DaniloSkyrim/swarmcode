import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";

import * as ServerConfig from "../../config.ts";
import * as ProcessRunner from "../../processRunner.ts";
import * as R3MoveIn from "./R3MoveIn.ts";
import { writeMoveInRecord } from "./record.ts";

it.layer(NodeServices.layer)("R3 move-in RPCs", (it) => {
  it.effect("acknowledges with T3's startup turned off, then turns exactly that back on", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const home = yield* fs.makeTempDirectoryScoped({ prefix: "r3-move-in-rpc-" });
      const unitDir = path.join(home, ".config", "systemd", "user");
      yield* fs.makeDirectory(unitDir, { recursive: true });
      yield* fs.writeFileString(
        path.join(unitDir, "t3code.service"),
        `ExecStart=${home}/.t3/runtime/versions/0.1.14/t3 __service-launcher`,
      );
      let enabled = true;
      const commands: Array<string> = [];
      const runner = ProcessRunner.ProcessRunner.of({
        run: (input) =>
          Effect.sync(() => {
            commands.push(input.args.join(" "));
            if (input.args[1] === "disable") enabled = false;
            if (input.args[1] === "enable") enabled = true;
            return {
              stdout: input.args[1] === "is-enabled" ? (enabled ? "enabled" : "disabled") : "",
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
      const config = yield* ServerConfig.ServerConfig.pipe(
        Effect.provide(ServerConfig.layerTest(home, path.join(home, ".t3"))),
      );
      const moveIn = yield* R3MoveIn.make.pipe(
        Effect.provideService(ServerConfig.ServerConfig, config),
        Effect.provideService(ProcessRunner.ProcessRunner, runner),
      );
      const host = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
        effect.pipe(
          Effect.provideService(HostProcess.HomeDirectory, home),
          Effect.provideService(HostProcess.Platform, "linux"),
          Effect.provideService(HostProcess.Environment, {}),
        );

      assert.isNull(yield* moveIn.get.pipe(host));
      const refused = yield* moveIn.setT3Autostart({ enabled: false }).pipe(host, Effect.flip);
      assert.strictEqual(refused.message, "R3 never moved data into this home.");
      assert.isTrue(enabled);

      yield* writeMoveInRecord(config.stateDir, {
        version: 1,
        status: "done",
        mode: "merge",
        sourceDir: path.join(home, ".r3-code", "userdata"),
        sourceEnvironmentId: "env",
        startedAt: "2026-12-03T00:00:00.000Z",
        finishedAt: "2026-12-03T00:01:00.000Z",
        attempts: 1,
        summary: null,
        skipped: [],
        error: null,
        acknowledgedAt: null,
        t3AutostartDisabled: [],
      });
      const acknowledged = yield* moveIn.acknowledge({ stopT3Autostart: true }).pipe(host);
      assert.isNotNull(acknowledged.record.acknowledgedAt);
      assert.deepStrictEqual(acknowledged.record.t3AutostartDisabled, [
        "systemd-user:t3code.service",
      ]);
      assert.isTrue(acknowledged.t3Autostart.stoppedByR3);
      assert.isFalse(enabled);

      const restored = yield* moveIn.setT3Autostart({ enabled: true }).pipe(host);
      assert.isFalse(restored.stoppedByR3);
      assert.deepStrictEqual(
        restored.entries.map((entry) => entry.state),
        ["on"],
      );
      const view = yield* moveIn.get.pipe(host);
      assert.deepStrictEqual(view?.record.t3AutostartDisabled, []);
      assert.deepStrictEqual(
        commands.filter((command) => !command.includes("is-enabled")),
        ["--user disable --now t3code.service", "--user enable t3code.service"],
      );

      // Turned off outside R3, as a switch script does: it reads off, and turning it on works.
      enabled = false;
      const offElsewhere = yield* moveIn.get.pipe(host);
      assert.deepStrictEqual(
        offElsewhere?.t3Autostart.entries.map((entry) => entry.state),
        ["off"],
      );
      assert.isFalse(offElsewhere?.t3Autostart.stoppedByR3);
      const turnedOn = yield* moveIn.setT3Autostart({ enabled: true }).pipe(host);
      assert.deepStrictEqual(
        turnedOn.entries.map((entry) => entry.state),
        ["on"],
      );
      assert.isTrue(enabled);
    }),
  );
});
