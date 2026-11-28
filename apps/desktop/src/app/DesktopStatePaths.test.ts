import { assert, it } from "@effect/vitest";
import * as Option from "effect/Option";

import {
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

it.each(["/home/alice/.t3", "/home/alice/.t3/"])(
  "keeps R3 out of official T3 Code's home when it inherits T3CODE_HOME=%s",
  (inherited) => {
    const resolve = (appFlavor: "standard" | "r3") =>
      resolveDesktopBaseDir({
        homeDirectory: "/home/alice",
        joinPath,
        t3Home: Option.some(inherited),
        appFlavor,
      });
    assert.equal(resolve("r3"), "/home/alice/.r3-code");
    assert.equal(resolve("standard"), inherited);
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
