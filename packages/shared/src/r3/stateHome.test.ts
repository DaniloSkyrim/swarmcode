// @effect-diagnostics nodeBuiltinImport:off - symlink cases need a real directory tree.
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import { assert, describe, it } from "@effect/vitest";

import { isOfficialT3Home, isOfficialT3HomeOrInside, normalizeAppFlavor } from "./stateHome.ts";

describe("r3 stateHome", () => {
  it("normalizes R3 and standard app flavors", () => {
    assert.equal(normalizeAppFlavor("r3"), "r3");
    assert.equal(normalizeAppFlavor(" R3 "), "r3");
    assert.equal(normalizeAppFlavor("bots"), "r3");
    assert.equal(normalizeAppFlavor("standard"), "standard");
    assert.equal(normalizeAppFlavor(undefined), "standard");
  });

  it("matches official T3 homes, variants, and descendants on POSIX and Windows", () => {
    const posixHome = "/home/alice";
    for (const candidate of [
      "/home/alice/.t3",
      "/home/alice/.t3/",
      "/home/alice/.t3/userdata",
      "/home/alice/.t3/dev",
      "/home/alice/.t3-nightly",
      "/home/alice/.t3-nightly/userdata/nested",
      "/home/alice/.t3-dev",
      "/home/alice/.t3-dev/sub",
      "/home/alice/./.t3",
      "/home/alice/other/../.t3-nightly",
      "~/.t3",
      "~/.t3/userdata",
      "~\\.t3-nightly",
      "~/.t3-dev/worktrees/demo",
    ]) {
      assert.isTrue(
        isOfficialT3HomeOrInside(candidate, posixHome),
        `expected ${candidate} to match official T3 home`,
      );
    }

    for (const allowed of [
      "/home/alice",
      "/home/alice/.r3-code",
      "/home/alice/.t3-other",
      "/home/alice/.t3-nightly-other",
      "/home/alice/.T3",
      "~/.r3-code",
      "~bob/.t3",
      "home/alice/.t3",
      "/tmp/worktree/.t3",
    ]) {
      assert.isFalse(
        isOfficialT3HomeOrInside(allowed, posixHome),
        `expected ${allowed} to be allowed`,
      );
    }

    const windowsHome = "C:\\Users\\Alice";
    for (const candidate of [
      "C:\\Users\\Alice\\.t3",
      "C:\\Users\\Alice\\.t3\\userdata",
      "c:\\users\\alice\\.T3-NIGHTLY\\userdata",
      "C:/Users/Alice/.t3-dev/sub",
      "\\\\?\\C:\\Users\\Alice\\.t3\\nested",
      "~\\.t3\\userdata",
    ]) {
      assert.isTrue(
        isOfficialT3HomeOrInside(candidate, windowsHome),
        `expected ${candidate} to match Windows official T3 home`,
      );
    }

    for (const allowed of [
      "C:\\Users\\Alice\\.r3-code",
      "C:\\Users\\Alice\\.t3-other",
      "D:\\Users\\Alice\\.t3",
      "C:\\Users\\Bob\\.t3",
    ]) {
      assert.isFalse(
        isOfficialT3HomeOrInside(allowed, windowsHome),
        `expected ${allowed} to be allowed on Windows`,
      );
    }
  });

  it("follows symlinks, non-existent children under symlinks, dangling symlinks, and reverse symlinks", () => {
    const root = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "r3-shared-state-home-"));
    try {
      const home = NodePath.join(root, "home");
      const externalStore = NodePath.join(root, "external-t3");
      NodeFS.mkdirSync(home, { recursive: true });
      NodeFS.mkdirSync(externalStore, { recursive: true });

      const official = NodePath.join(home, ".t3");
      NodeFS.mkdirSync(official);
      NodeFS.symlinkSync(official, NodePath.join(home, "t3-link"));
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

      assert.isTrue(isOfficialT3Home(NodePath.join(home, "t3-link"), official));
      assert.isTrue(isOfficialT3HomeOrInside(NodePath.join(home, "t3-link"), home));
      assert.isTrue(isOfficialT3HomeOrInside(NodePath.join(home, "t3-link", "missing-sub"), home));
      assert.isTrue(isOfficialT3HomeOrInside(externalStore, home));
      assert.isTrue(isOfficialT3HomeOrInside(NodePath.join(externalStore, "userdata"), home));
      assert.isTrue(isOfficialT3HomeOrInside(NodePath.join(home, "dangling-dev"), home));
      assert.isTrue(isOfficialT3HomeOrInside(NodePath.join(home, "dangling-dev", "child"), home));
      assert.isTrue(
        isOfficialT3HomeOrInside(NodePath.join(root, "sub-alias", "rel-dev", "nested"), home),
      );
      assert.isFalse(isOfficialT3HomeOrInside(NodePath.join(home, "loop-a"), home));
      assert.isFalse(isOfficialT3HomeOrInside(NodePath.join(home, ".r3-code"), home));
    } finally {
      NodeFS.rmSync(root, { recursive: true, force: true });
    }
  });
});
