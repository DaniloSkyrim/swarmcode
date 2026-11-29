// @effect-diagnostics nodeBuiltinImport:off - the symlink case needs a real directory tree.
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import { assert, describe, it } from "@effect/vitest";
import * as Option from "effect/Option";

import { resolveDesktopBaseDir } from "../app/DesktopStatePaths.ts";
import { isOfficialT3Home } from "./stateHome.ts";

const windowsHome = "C:\\Users\\Alice";
const posixHome = "/home/alice";
const joinWindowsPath = (first: string, ...segments: string[]) => [first, ...segments].join("\\");
const joinPosixPath = (first: string, ...segments: string[]) => [first, ...segments].join("/");
const resolveOnWindows = (t3Home: string, appFlavor: "standard" | "r3") =>
  resolveDesktopBaseDir({
    homeDirectory: windowsHome,
    joinPath: joinWindowsPath,
    t3Home: Option.some(t3Home),
    appFlavor,
  });
const resolveOnPosix = (t3Home: string, appFlavor: "standard" | "r3") =>
  resolveDesktopBaseDir({
    homeDirectory: posixHome,
    joinPath: joinPosixPath,
    t3Home: Option.some(t3Home),
    appFlavor,
  });

describe("R3 on Windows", () => {
  it.each([
    "C:\\Users\\Alice\\.t3",
    "C:\\Users\\Alice\\.t3\\",
    "C:\\Users\\Alice\\.t3\\\\",
    "C:\\Users\\Alice\\.t3\\nested",
    "C:\\Users\\Alice\\.t3\\worktrees",
    "C:\\Users\\Alice\\.t3\\worktrees\\repo",
    "C:\\Users\\Alice\\.t3-nightly",
    "C:\\Users\\Alice\\.t3-nightly\\userdata",
    "C:\\Users\\Alice\\.t3-dev",
    "c:\\users\\alice\\.T3",
    "C:/Users/Alice/.t3",
    "C:/Users/Alice/.t3/",
    "C:\\Users\\Alice\\\\.t3",
    "C:\\Users\\Alice\\.\\.t3",
    "C:\\Users\\Bob\\..\\Alice\\.t3",
    "\\\\?\\C:\\Users\\Alice\\.t3",
    "  C:\\Users\\Alice\\.t3  ",
  ])("ignores an inherited T3CODE_HOME of %s", (inherited) => {
    assert.isTrue(isOfficialT3Home(inherited, windowsHome));
    assert.equal(resolveOnWindows(inherited, "r3"), "C:\\Users\\Alice\\.r3-code");
    assert.equal(resolveOnWindows(inherited, "standard"), inherited.trim());
  });

  it.each([
    "C:\\Users\\Alice\\.t3-other",
    "C:\\Users\\Alice\\.t3\\worktrees\\repo\\branch\\.t3",
    "D:\\Users\\Alice\\.t3",
    "C:\\Users\\Bob\\.t3",
    "C:\\Users\\Alice\\.r3-code",
  ])("keeps an explicit T3CODE_HOME of %s", (explicit) => {
    assert.isFalse(isOfficialT3Home(explicit, windowsHome));
    assert.equal(resolveOnWindows(explicit, "r3"), explicit);
  });

  it("keeps POSIX homes case-sensitive", () => {
    assert.isTrue(isOfficialT3Home("/home/alice//.t3/", posixHome));
    assert.isFalse(isOfficialT3Home("/home/alice/.T3", posixHome));
  });
});

describe("R3 on macOS and Linux", () => {
  it("ignores inherited official T3 homes and variants while keeping worktree state dirs", () => {
    assert.isTrue(isOfficialT3Home("~/.t3", posixHome));
    assert.isTrue(isOfficialT3Home("~/.t3/", posixHome));
    assert.isTrue(isOfficialT3Home("~\\.t3", posixHome));
    assert.isTrue(isOfficialT3Home("~/.t3-nightly/userdata", posixHome));
    assert.isTrue(isOfficialT3Home("~/.t3-dev/sub", posixHome));
    assert.isTrue(isOfficialT3Home("~\\.t3", windowsHome));
    assert.equal(resolveOnPosix("~/.t3-nightly", "r3"), "/home/alice/.r3-code");
    assert.equal(resolveOnPosix("/home/alice/.t3-dev/userdata", "r3"), "/home/alice/.r3-code");

    const worktreeStateDir = "/home/alice/.t3-nightly/worktrees/r3code/fix/.t3";
    assert.isFalse(isOfficialT3Home(worktreeStateDir, posixHome));
    assert.equal(resolveOnPosix(worktreeStateDir, "r3"), worktreeStateDir);
    assert.isFalse(isOfficialT3Home("~/.r3-code", posixHome));
    assert.isFalse(isOfficialT3Home("~bob/.t3", posixHome));
  });

  it("ignores an inherited T3CODE_HOME that is a symlink to T3 Code's home", () => {
    const home = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "r3-state-home-"));
    try {
      const official = NodePath.join(home, ".t3");
      NodeFS.mkdirSync(official);
      NodeFS.symlinkSync(official, NodePath.join(home, "t3-link"));
      NodeFS.mkdirSync(NodePath.join(home, ".r3-code"));
      assert.isTrue(isOfficialT3Home(NodePath.join(home, "t3-link"), home));
      assert.isTrue(isOfficialT3Home(NodePath.join(home, "t3-link", "..", ".t3"), home));
      assert.isFalse(isOfficialT3Home(NodePath.join(home, ".r3-code"), home));
    } finally {
      NodeFS.rmSync(home, { recursive: true, force: true });
    }
  });
});
