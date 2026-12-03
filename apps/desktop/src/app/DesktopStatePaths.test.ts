import { assert, it } from "@effect/vitest";
import * as Option from "effect/Option";

import {
  normalizeDesktopAppFlavor,
  resolveDesktopBaseDir,
  resolveDesktopStateDir,
} from "./DesktopStatePaths.ts";

const joinPath = (first: string, ...segments: string[]) => [first, ...segments].join("/");

it("resolves T3 Code's home by default, which R3 shares", () => {
  const baseDir = resolveDesktopBaseDir({
    homeDirectory: "/home/alice",
    joinPath,
    t3Home: Option.none(),
  });

  assert.equal(baseDir, "/home/alice/.t3");
  assert.equal(
    resolveDesktopStateDir({ baseDir, isDevelopment: true, joinPath, t3Home: Option.none() }),
    "/home/alice/.t3/dev",
  );
  assert.equal(
    resolveDesktopStateDir({ baseDir, isDevelopment: false, joinPath, t3Home: Option.none() }),
    "/home/alice/.t3/userdata",
  );
});

it.each(["/tmp/t3-custom", "/home/alice/.t3"])("keeps T3CODE_HOME=%s authoritative", (home) => {
  const t3Home = Option.some(home);
  const baseDir = resolveDesktopBaseDir({ homeDirectory: "/home/alice", joinPath, t3Home });

  assert.equal(baseDir, home);
  assert.equal(
    resolveDesktopStateDir({ baseDir, isDevelopment: true, joinPath, t3Home }),
    `${home}/userdata`,
  );
});

it.each([
  { input: "r3", expected: "r3" as const },
  { input: "bots", expected: "r3" as const },
  { input: "standard", expected: "standard" as const },
  { input: "unknown", expected: "standard" as const },
])("normalizes desktop flavor $input to $expected", ({ input, expected }) => {
  assert.equal(normalizeDesktopAppFlavor(input), expected);
});
