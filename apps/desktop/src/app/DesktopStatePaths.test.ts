import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";

import {
  migrateR3ServerState,
  normalizeDesktopAppFlavor,
  resolveDesktopBaseDir,
  resolveDesktopStateDir,
} from "./DesktopStatePaths.ts";

const joinPath = (first: string, ...segments: string[]) => [first, ...segments].join("/");

it.each([
  {
    flavor: undefined,
    expectedBase: "/home/alice/.t3",
    expectedDevState: "/home/alice/.t3/dev",
    expectedProdState: "/home/alice/.t3/userdata",
  },
  {
    flavor: "standard" as const,
    expectedBase: "/home/alice/.t3",
    expectedDevState: "/home/alice/.t3/dev",
    expectedProdState: "/home/alice/.t3/userdata",
  },
  {
    flavor: "r3" as const,
    expectedBase: "/home/alice/.r3-code",
    expectedDevState: "/home/alice/.r3-code/dev",
    expectedProdState: "/home/alice/.r3-code/userdata",
  },
])(
  "resolves isolated state paths for flavor $flavor",
  ({ flavor, expectedBase, expectedDevState, expectedProdState }) => {
    const baseDir = resolveDesktopBaseDir({
      homeDirectory: "/home/alice",
      joinPath,
      t3Home: Option.none(),
      ...(flavor === undefined ? {} : { appFlavor: flavor }),
    });

    assert.equal(baseDir, expectedBase);
    assert.equal(
      resolveDesktopStateDir({ baseDir, isDevelopment: true, joinPath, t3Home: Option.none() }),
      expectedDevState,
    );
    assert.equal(
      resolveDesktopStateDir({ baseDir, isDevelopment: false, joinPath, t3Home: Option.none() }),
      expectedProdState,
    );
  },
);

it.each(["standard" as const, "r3" as const])(
  "keeps an explicit T3CODE_HOME override authoritative for %s",
  (flavor) => {
    const t3Home = Option.some("/tmp/t3-custom");
    const baseDir = resolveDesktopBaseDir({
      homeDirectory: "/home/alice",
      joinPath,
      t3Home,
      appFlavor: flavor,
    });

    assert.equal(baseDir, "/tmp/t3-custom");
    assert.equal(
      resolveDesktopStateDir({ baseDir, isDevelopment: true, joinPath, t3Home }),
      "/tmp/t3-custom/userdata",
    );
  },
);

it.each([
  { input: "r3", expected: "r3" as const },
  { input: "bots", expected: "r3" as const },
  { input: "standard", expected: "standard" as const },
  { input: "unknown", expected: "standard" as const },
])("normalizes desktop flavor $input to $expected", ({ input, expected }) => {
  assert.equal(normalizeDesktopAppFlavor(input), expected);
});

it.effect("copies legacy T3 Bots state into a fresh R3 Code home once", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const home = yield* fs.makeTempDirectoryScoped({ prefix: "r3-state-migration-" });
    const legacyStateDir = path.join(home, ".t3-bots", "userdata");
    yield* fs.makeDirectory(legacyStateDir, { recursive: true });
    yield* fs.writeFileString(path.join(legacyStateDir, "settings.json"), '{"bots":true}');

    const migrated = yield* migrateR3ServerState({
      appFlavor: "r3",
      baseDir: path.join(home, ".r3-code"),
      stateDir: path.join(home, ".r3-code", "userdata"),
      homeDirectory: home,
      isDevelopment: false,
      joinPath: path.join,
    });

    assert.isTrue(migrated);
    assert.equal(
      yield* fs.readFileString(path.join(home, ".r3-code", "userdata", "settings.json")),
      '{"bots":true}',
    );
    assert.isTrue(yield* fs.exists(path.join(legacyStateDir, "settings.json")));
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);

it.effect("does not overwrite existing R3 Code state", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const home = yield* fs.makeTempDirectoryScoped({ prefix: "r3-state-existing-" });
    const legacyStateDir = path.join(home, ".t3-bots", "userdata");
    const stateDir = path.join(home, ".r3-code", "userdata");
    yield* fs.makeDirectory(legacyStateDir, { recursive: true });
    yield* fs.makeDirectory(stateDir, { recursive: true });
    yield* fs.writeFileString(path.join(stateDir, "settings.json"), '{"r3":true}');

    const migrated = yield* migrateR3ServerState({
      appFlavor: "r3",
      baseDir: path.join(home, ".r3-code"),
      stateDir,
      homeDirectory: home,
      isDevelopment: false,
      joinPath: path.join,
    });

    assert.isFalse(migrated);
    assert.equal(yield* fs.readFileString(path.join(stateDir, "settings.json")), '{"r3":true}');
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);
