// @effect-diagnostics nodeBuiltinImport:off - symlink and manifest cases need a real directory tree.
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import { assert, describe, it } from "@effect/vitest";

import {
  assertAllowedR3BaseDirSync,
  isOfficialT3Home,
  normalizeAppFlavor,
  officialT3HomeRefusalMessage,
  readPackagedR3AppFlavor,
} from "./stateHome.ts";

describe("r3 stateHome", () => {
  it("normalizes R3 and standard app flavors", () => {
    assert.equal(normalizeAppFlavor("r3"), "r3");
    assert.equal(normalizeAppFlavor(" R3 "), "r3");
    assert.equal(normalizeAppFlavor("bots"), "r3");
    assert.equal(normalizeAppFlavor("standard"), "standard");
    assert.equal(normalizeAppFlavor(undefined), "standard");
  });

  it("matches official T3 homes, variants, and descendants on POSIX and Windows while allowing worktrees", () => {
    const posixHome = "/home/alice";
    for (const candidate of [
      "/home/alice/.t3",
      "/home/alice/.t3/",
      "/home/alice/.t3/userdata",
      "/home/alice/.t3/dev",
      "/home/alice/.t3/worktrees",
      "/home/alice/.t3/worktrees/r3code",
      "/home/alice/.t3-nightly",
      "/home/alice/.t3-nightly/userdata/nested",
      "/home/alice/.t3-nightly/worktrees",
      "/home/alice/.t3-nightly/worktrees/r3code",
      "/home/alice/.t3-dev",
      "/home/alice/.t3-dev/sub",
      "/home/alice/.t3-dev/worktrees/demo",
      "/home/alice/./.t3",
      "/home/alice/other/../.t3-nightly",
      "/home/alice/.t3/worktrees/r3code/fix/../../../userdata",
      "/home/alice/.t3/worktrees/r3code/fix/../../other",
      "~/.t3",
      "~/.t3/userdata",
      "~\\.t3-nightly",
      "~/.t3-dev/worktrees/demo",
    ]) {
      assert.isTrue(
        isOfficialT3Home(candidate, posixHome),
        `expected ${candidate} to match official T3 home`,
      );
    }

    for (const allowed of [
      "/home/alice",
      "/home/alice/.r3-code",
      "/home/alice/.t3-other",
      "/home/alice/.t3-nightly-other",
      "/home/alice/.T3",
      "/home/alice/.t3/worktrees/r3code/fix",
      "/home/alice/.t3/worktrees/r3code/fix/.t3",
      "/home/alice/.t3-nightly/worktrees/r3code/fix/.t3",
      "/home/alice/.t3-dev/worktrees/r3code/fix/.t3",
      "~/.t3-nightly/worktrees/r3code/fix/.t3",
      "~/.r3-code",
      "~bob/.t3",
      "home/alice/.t3",
      "/tmp/worktree/.t3",
    ]) {
      assert.isFalse(isOfficialT3Home(allowed, posixHome), `expected ${allowed} to be allowed`);
    }

    const windowsHome = "C:\\Users\\Alice";
    for (const candidate of [
      "C:\\Users\\Alice\\.t3",
      "C:\\Users\\Alice\\.t3\\userdata",
      "C:\\Users\\Alice\\.t3\\worktrees",
      "C:\\Users\\Alice\\.t3\\worktrees\\repo",
      "c:\\users\\alice\\.T3-NIGHTLY\\userdata",
      "C:/Users/Alice/.t3-dev/sub",
      "\\\\?\\C:\\Users\\Alice\\.t3\\nested",
      "~\\.t3\\userdata",
    ]) {
      assert.isTrue(
        isOfficialT3Home(candidate, windowsHome),
        `expected ${candidate} to match Windows official T3 home`,
      );
    }

    for (const allowed of [
      "C:\\Users\\Alice\\.r3-code",
      "C:\\Users\\Alice\\.t3-other",
      "C:\\Users\\Alice\\.t3\\worktrees\\repo\\branch\\.t3",
      "c:\\users\\alice\\.t3-nightly\\WORKTREES\\repo\\branch\\.t3",
      "D:\\Users\\Alice\\.t3",
      "C:\\Users\\Bob\\.t3",
    ]) {
      assert.isFalse(
        isOfficialT3Home(allowed, windowsHome),
        `expected ${allowed} to be allowed on Windows`,
      );
    }
  });

  it("follows symlinks including worktree escapes, dangling symlinks, and reverse symlinks", () => {
    const root = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "r3-shared-state-home-"));
    try {
      const home = NodePath.join(root, "home");
      const externalStore = NodePath.join(root, "external-t3");
      NodeFS.mkdirSync(home, { recursive: true });
      NodeFS.mkdirSync(externalStore, { recursive: true });

      const official = NodePath.join(home, ".t3");
      const officialUserdata = NodePath.join(official, "userdata");
      const worktreeDir = NodePath.join(official, "worktrees", "r3code", "fix");
      NodeFS.mkdirSync(officialUserdata, { recursive: true });
      NodeFS.mkdirSync(worktreeDir, { recursive: true });
      NodeFS.symlinkSync(official, NodePath.join(home, "t3-link"));
      // Symlinks inside a worktree pointing back to official userdata or home stay refused.
      NodeFS.symlinkSync(officialUserdata, NodePath.join(worktreeDir, "userdata-link"));
      NodeFS.symlinkSync("../../..", NodePath.join(worktreeDir, "home-link"));
      NodeFS.symlinkSync("../../../missing-userdata", NodePath.join(worktreeDir, "dangling-link"));
      // Reverse direction: official ~/.t3-nightly itself points elsewhere.
      NodeFS.symlinkSync(externalStore, NodePath.join(home, ".t3-nightly"));
      // Dangling symlink pointing to non-existent ~/.t3-dev.
      NodeFS.symlinkSync(".t3-dev", NodePath.join(home, "dangling-dev"));
      // Symlink loop must terminate safely without matching.
      NodeFS.symlinkSync("loop-b", NodePath.join(home, "loop-a"));
      NodeFS.symlinkSync("loop-a", NodePath.join(home, "loop-b"));
      // Relative symlink inside a symlinked directory resolves against the real parent.
      const subDir = NodePath.join(home, "sub");
      NodeFS.mkdirSync(subDir);
      NodeFS.symlinkSync("../.t3-dev", NodePath.join(subDir, "rel-dev"));
      NodeFS.symlinkSync(subDir, NodePath.join(root, "sub-alias"));

      assert.isTrue(isOfficialT3Home(NodePath.join(home, "t3-link"), home));
      assert.isTrue(isOfficialT3Home(NodePath.join(home, "t3-link", "missing-sub"), home));
      assert.isTrue(isOfficialT3Home(externalStore, home));
      assert.isTrue(isOfficialT3Home(NodePath.join(externalStore, "userdata"), home));
      assert.isTrue(isOfficialT3Home(NodePath.join(home, "dangling-dev"), home));
      assert.isTrue(isOfficialT3Home(NodePath.join(home, "dangling-dev", "child"), home));
      assert.isTrue(isOfficialT3Home(NodePath.join(root, "sub-alias", "rel-dev", "nested"), home));
      assert.isFalse(isOfficialT3Home(NodePath.join(worktreeDir, ".t3"), home));
      assert.isTrue(isOfficialT3Home(NodePath.join(worktreeDir, "userdata-link"), home));
      assert.isTrue(isOfficialT3Home(NodePath.join(worktreeDir, "userdata-link", "child"), home));
      assert.isTrue(isOfficialT3Home(NodePath.join(worktreeDir, "home-link"), home));
      assert.isTrue(isOfficialT3Home(NodePath.join(worktreeDir, "dangling-link"), home));
      assert.isFalse(isOfficialT3Home(NodePath.join(home, "loop-a"), home));
      assert.isFalse(isOfficialT3Home(NodePath.join(home, ".r3-code"), home));

      // Relative paths must never resolve against process.cwd() inside isOfficialT3Home.
      const relativeToOfficial = NodePath.relative(process.cwd(), official);
      const relativeToLink = NodePath.relative(process.cwd(), NodePath.join(home, "t3-link"));
      assert.isFalse(NodePath.isAbsolute(relativeToOfficial));
      assert.isFalse(isOfficialT3Home(relativeToOfficial, home));
      assert.isFalse(isOfficialT3Home(relativeToLink, home));
      assert.isFalse(isOfficialT3Home("~bob/.t3", home));
    } finally {
      NodeFS.rmSync(root, { recursive: true, force: true });
    }
  });

  it("reads t3codeAppFlavor from app.asar and Windows sibling app.asar manifests", () => {
    const root = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "r3-packaged-flavor-"));
    try {
      // macOS / Linux layout: app.asar/apps/server/dist + app.asar/package.json
      const posixDist = NodePath.join(root, "posix", "app.asar", "apps", "server", "dist");
      NodeFS.mkdirSync(posixDist, { recursive: true });
      NodeFS.writeFileSync(
        NodePath.join(root, "posix", "app.asar", "package.json"),
        JSON.stringify({ name: "t3code", t3codeAppFlavor: "r3" }),
      );
      assert.equal(readPackagedR3AppFlavor(posixDist), "r3");

      // Windows layout: resources/server.asar/apps/server/dist + sibling resources/app.asar/package.json
      const winDist = NodePath.join(
        root,
        "win",
        "resources",
        "server.asar",
        "apps",
        "server",
        "dist",
      );
      NodeFS.mkdirSync(winDist, { recursive: true });
      NodeFS.mkdirSync(NodePath.join(root, "win", "resources", "app.asar"), { recursive: true });
      NodeFS.writeFileSync(
        NodePath.join(root, "win", "resources", "server.asar", "package.json"),
        JSON.stringify({ name: "t3code-server" }),
      );
      NodeFS.writeFileSync(
        NodePath.join(root, "win", "resources", "app.asar", "package.json"),
        JSON.stringify({ name: "t3code", t3codeAppFlavor: "bots" }),
      );
      assert.equal(readPackagedR3AppFlavor(winDist), "r3");

      // Standard / unpacked layout: no t3codeAppFlavor field.
      const standardDist = NodePath.join(root, "standard", "app.asar", "apps", "server", "dist");
      NodeFS.mkdirSync(standardDist, { recursive: true });
      NodeFS.writeFileSync(
        NodePath.join(root, "standard", "app.asar", "package.json"),
        JSON.stringify({ name: "t3code" }),
      );
      assert.isUndefined(readPackagedR3AppFlavor(standardDist));
      assert.isUndefined(readPackagedR3AppFlavor(undefined));

      // Synchronous startup guard honors both packaged manifest and T3CODE_APP_FLAVOR.
      const home = NodePath.join(root, "home");
      NodeFS.mkdirSync(NodePath.join(home, ".t3"), { recursive: true });
      assert.throws(
        () =>
          assertAllowedR3BaseDirSync("~/.t3", {
            moduleDir: posixDist,
            env: {},
            homeDirectory: home,
          }),
        officialT3HomeRefusalMessage(NodePath.join(home, ".t3")),
      );
      assert.doesNotThrow(() =>
        assertAllowedR3BaseDirSync("~/.t3", {
          moduleDir: standardDist,
          env: {},
          homeDirectory: home,
        }),
      );
      assert.doesNotThrow(() =>
        assertAllowedR3BaseDirSync("~/.t3-nightly/worktrees/r3code/fix/.t3", {
          moduleDir: posixDist,
          env: {},
          homeDirectory: home,
        }),
      );
    } finally {
      NodeFS.rmSync(root, { recursive: true, force: true });
    }
  });
});
