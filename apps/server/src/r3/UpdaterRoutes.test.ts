import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import { readMaintainerUpdateConfig } from "./UpdaterRoutes.ts";

describe("R3 desktop update routes", () => {
  it.effect("only exposes the local updater on a configured machine using a local build", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const root = yield* fs.makeTempDirectoryScoped({ prefix: "r3-test-update-" });
        const config = {
          repo: "/test/source",
          node: "/test/bin/node",
          pnpm: "/test/bin/pnpm",
          path: "/test/bin",
          channel: "nightly",
          autoInstall: false,
        };
        assert.isUndefined(yield* readMaintainerUpdateConfig(root, false));
        assert.isUndefined(yield* readMaintainerUpdateConfig(root, true));
        yield* fs.writeFileString(
          path.join(root, "update-config.json"),
          '{"repo":"/test/source","node":"/test/bin/node","pnpm":"/test/bin/pnpm","path":"/test/bin","channel":"nightly","autoInstall":false}',
        );
        assert.deepEqual(yield* readMaintainerUpdateConfig(root, false), config);
        assert.isUndefined(yield* readMaintainerUpdateConfig(root, true));
      }),
    ).pipe(Effect.provide(NodeServices.layer)),
  );
});
