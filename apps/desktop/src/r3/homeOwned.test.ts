import * as NodeSqlite from "node:sqlite";

import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Ref from "effect/Ref";

import * as DesktopConfig from "../app/DesktopConfig.ts";
import * as DesktopEnvironment from "../app/DesktopEnvironment.ts";
import { whenHomeLocked } from "./homeOwned.ts";

const inTempHome = (
  run: (
    userdata: string,
  ) => Effect.Effect<void, never, DesktopEnvironment.DesktopEnvironment | Path.Path>,
) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const home = yield* fs.makeTempDirectoryScoped({ prefix: "r3-home-owned-" });
    yield* fs.makeDirectory(`${home}/userdata`, { recursive: true });
    return yield* run(`${home}/userdata`).pipe(
      Effect.provide(
        DesktopEnvironment.layer({
          dirname: "/repo/apps/desktop/src",
          homeDirectory: home,
          platform: "linux",
          processArch: "x64",
          appVersion: "0.0.0",
          appPath: "/repo",
          isPackaged: true,
          resourcesPath: "/missing/resources",
          runningUnderArm64Translation: false,
        }).pipe(
          Layer.provide(
            Layer.mergeAll(NodeServices.layer, DesktopConfig.layerTest({ T3CODE_HOME: home })),
          ),
        ),
      ),
    );
  }).pipe(Effect.provide(NodeServices.layer));

it.effect("relaunches only while a running server holds the home's lock", () =>
  inTempHome((userdata) =>
    Effect.gen(function* () {
      const chosen = yield* Ref.make<Array<string>>([]);
      const decide = whenHomeLocked(
        Ref.update(chosen, (all) => [...all, "relaunch"]),
        Ref.update(chosen, (all) => [...all, "stay"]),
      );

      // An older service or a pre-lock owner exits 78 too, but holds no lock.
      yield* decide;
      const held = new NodeSqlite.DatabaseSync(`${userdata}/server-owner.sqlite`);
      held.exec("BEGIN EXCLUSIVE;");
      yield* decide;
      held.close();
      yield* decide;

      assert.deepStrictEqual(yield* Ref.get(chosen), ["stay", "relaunch", "stay"]);
    }),
  ),
);
