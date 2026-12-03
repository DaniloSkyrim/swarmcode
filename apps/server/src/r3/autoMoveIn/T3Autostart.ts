import type { R3T3Autostart, R3T3AutostartEntry } from "@t3tools/contracts";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import type * as PlatformError from "effect/PlatformError";
import * as Schema from "effect/Schema";

import {
  BOOT_SERVICE_LAUNCHD_LABEL,
  BOOT_SERVICE_PLIST_FILE,
  BOOT_SERVICE_UNIT_FILE,
  bootServiceProgramOf,
} from "../../cloud/bootService.ts";
import { serviceTaskIsDisabled } from "../../cloud/serviceProtocol.ts";
import * as ProcessRunner from "../../processRunner.ts";
import { serviceTaskName } from "../../serviceLauncher.ts";

const T3_MAC_APP = /^T3 Code( \((Beta|Nightly|Alpha)\))?\.app$/;

/**
 * Whose server a startup entry runs. R3's `t3 service install` writes T3's unit name, so only the
 * program it runs tells them apart. R3 never turns an `unknown` entry off.
 */
export function startupEntryOwner(input: {
  readonly unit: string;
  readonly ownPaths: ReadonlyArray<string>;
}): "r3" | "t3" | "unknown" {
  const program = bootServiceProgramOf(input.unit);
  if (program === undefined) return "unknown";
  // `t3 service install` never writes this line; a hand-written R3 unit under T3's name does.
  if (/^Environment=T3CODE_APP_FLAVOR=r3\s*$/m.test(input.unit)) return "r3";
  const normal = (file: string) => file.replaceAll("\\", "/").toLowerCase();
  const target = normal(program);
  const parent = (file: string) => file.slice(0, file.lastIndexOf("/"));
  for (const own of input.ownPaths.map(normal)) {
    if (target === own || (parent(own).length > 1 && target.startsWith(`${parent(own)}/`))) {
      return "r3";
    }
  }
  if (/(?:^|\/)\.r3-code\/|r3[- ]code/.test(target)) return "r3";
  const pinned = /\/runtime\/versions\/([^/]+)\/t3(?:\.exe)?$/.exec(target);
  if (pinned !== null) return pinned[1]!.includes("r3") ? "r3" : "t3";
  return /t3[- ]?code/.test(target) ? "t3" : "unknown";
}

/** A desktop file's `Exec` launches T3 Code's desktop app, and not R3 Code's. */
export function launchesT3Desktop(desktopFile: string): boolean {
  const exec = /^Exec=(.*)$/m.exec(desktopFile)?.[1]?.toLowerCase();
  return exec !== undefined && /t3[- _]?code/.test(exec) && !/r3[- _]?code/.test(exec);
}

const isHidden = (desktopFile: string) => /^Hidden=true\s*$/m.test(desktopFile);
const OVERRIDE_MARK = "# Written by R3 Code so T3 Code stops opening at login.";
const HIDDEN_BY_R3 = "Hidden=true";

export class T3AutostartCommandError extends Schema.TaggedError<T3AutostartCommandError>()(
  "T3AutostartCommandError",
  { command: Schema.String, exitCode: Schema.NullOr(Schema.Number) },
) {
  override get message(): string {
    return `${this.command} exited with ${this.exitCode ?? "no code"}.`;
  }
}

type SwitchError =
  | PlatformError.PlatformError
  | ProcessRunner.ProcessRunError
  | T3AutostartCommandError;

/** One entry and how to switch it; `turnOff` and `turnOn` are absent for a `manual` entry. */
interface StartupEntry extends R3T3AutostartEntry {
  readonly turnOff?: Effect.Effect<void, SwitchError>;
  readonly turnOn?: Effect.Effect<void, SwitchError>;
}

const findEntries = Effect.fn("R3T3Autostart.findEntries")(function* () {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const runner = yield* ProcessRunner.ProcessRunner;
  const platform = yield* HostProcess.Platform;
  const home = yield* HostProcess.HomeDirectory;
  const env = yield* HostProcess.Environment;
  const ownPaths = [yield* HostProcess.ExecutablePath, yield* HostProcess.InvokedAs].filter(
    (file) => file.length > 0,
  );
  const read = (file: string) => fs.readFileString(file).pipe(Effect.option);
  const run = (command: string, args: ReadonlyArray<string>) =>
    runner.run({ command, args, timeout: Duration.seconds(15), maxOutputBytes: 262_144 });
  const mustRun = (command: string, args: ReadonlyArray<string>) =>
    run(command, args).pipe(
      Effect.flatMap((result) =>
        result.code === 0
          ? Effect.void
          : Effect.fail(
              new T3AutostartCommandError({
                command,
                exitCode: result.code === null ? null : Number(result.code),
              }),
            ),
      ),
    );
  const entries: Array<StartupEntry> = [];

  if (platform === "linux") {
    const configHome = path.isAbsolute(env.XDG_CONFIG_HOME ?? "")
      ? env.XDG_CONFIG_HOME!
      : path.join(home, ".config");
    const unit = yield* read(path.join(configHome, "systemd", "user", BOOT_SERVICE_UNIT_FILE));
    if (unit._tag === "Some") {
      const owner = startupEntryOwner({ unit: unit.value, ownPaths });
      const base = {
        id: `systemd-user:${BOOT_SERVICE_UNIT_FILE}`,
        kind: "systemd-user",
        label: "T3 Code background service",
      } as const;
      if (owner === "unknown") entries.push({ ...base, state: "manual" });
      if (owner === "t3") {
        const enabled = yield* run("systemctl", ["--user", "is-enabled", BOOT_SERVICE_UNIT_FILE]);
        entries.push({
          ...base,
          state: enabled.stdout.trim() === "enabled" ? "on" : "off",
          turnOff: mustRun("systemctl", ["--user", "disable", "--now", BOOT_SERVICE_UNIT_FILE]),
          // Not --now: a T3 server started while R3 runs would fight it for the home's lock.
          turnOn: mustRun("systemctl", ["--user", "enable", BOOT_SERVICE_UNIT_FILE]),
        });
      }
    }

    const userDir = path.join(configHome, "autostart");
    const systemDirs = (env.XDG_CONFIG_DIRS || "/etc/xdg")
      .split(":")
      .filter((dir) => path.isAbsolute(dir))
      .map((dir) => path.join(dir, "autostart"));
    const desktopFiles = (dir: string) =>
      fs.readDirectory(dir).pipe(
        Effect.map((names) => names.filter((name) => name.endsWith(".desktop")).toSorted()),
        Effect.orElseSucceed(() => [] as ReadonlyArray<string>),
      );
    const userNames = new Set(yield* desktopFiles(userDir));
    for (const name of userNames) {
      const file = path.join(userDir, name);
      const text = yield* read(file);
      if (text._tag === "None" || !launchesT3Desktop(text.value)) continue;
      entries.push({
        id: `xdg-autostart:${name}`,
        kind: "xdg-autostart",
        label: `T3 Code at login (${name})`,
        state: isHidden(text.value) ? "off" : "on",
        turnOff: read(file).pipe(
          Effect.flatMap((current) =>
            current._tag === "None" || isHidden(current.value)
              ? Effect.void
              : fs.writeFileString(
                  file,
                  current.value.replace(
                    /^\[Desktop Entry\][^\n]*\n?/m,
                    (header) =>
                      `${header.endsWith("\n") ? header : `${header}\n`}${HIDDEN_BY_R3}\n`,
                  ),
                ),
          ),
        ),
        turnOn: read(file).pipe(
          Effect.flatMap((current) =>
            current._tag === "None"
              ? Effect.void
              : fs.writeFileString(file, current.value.replace(/^Hidden=true\s*\n?/m, "")),
          ),
        ),
      });
    }
    for (const dir of systemDirs) {
      for (const name of yield* desktopFiles(dir)) {
        const text = yield* read(path.join(dir, name));
        if (text._tag === "None" || !launchesT3Desktop(text.value)) continue;
        const override = path.join(userDir, name);
        const ownOverride = yield* read(override).pipe(
          Effect.map((current) => current._tag === "Some" && current.value.includes(OVERRIDE_MARK)),
        );
        // A user file of the same name decides for this one; it was listed above if it is T3's.
        if (userNames.has(name) && !ownOverride) continue;
        entries.push({
          id: `xdg-autostart-system:${name}`,
          kind: "xdg-autostart",
          label: `T3 Code at login for every user (${name})`,
          state: ownOverride ? "off" : "on",
          turnOff: fs
            .makeDirectory(userDir, { recursive: true })
            .pipe(
              Effect.andThen(
                fs.writeFileString(
                  override,
                  `[Desktop Entry]\n${OVERRIDE_MARK}\nType=Application\nName=T3 Code\nHidden=true\n`,
                ),
              ),
            ),
          turnOn: read(override).pipe(
            Effect.flatMap((current) =>
              current._tag === "Some" && current.value.includes(OVERRIDE_MARK)
                ? fs.remove(override)
                : Effect.void,
            ),
          ),
        });
        userNames.add(name);
      }
    }
  }

  if (platform === "darwin") {
    const plist = yield* read(path.join(home, "Library", "LaunchAgents", BOOT_SERVICE_PLIST_FILE));
    const uid = yield* HostProcess.UserId;
    if (plist._tag === "Some") {
      const owner = startupEntryOwner({ unit: plist.value, ownPaths });
      const base = {
        id: `launchd:${BOOT_SERVICE_LAUNCHD_LABEL}`,
        kind: "launchd",
        label: "T3 Code background service",
      } as const;
      if (owner === "unknown" || (owner === "t3" && uid === undefined)) {
        entries.push({ ...base, state: "manual" });
      } else if (owner === "t3") {
        const target = `gui/${uid}/${BOOT_SERVICE_LAUNCHD_LABEL}`;
        const disabled = yield* run("launchctl", ["print-disabled", `gui/${uid}`]);
        const off =
          disabled.stdout.includes(`"${BOOT_SERVICE_LAUNCHD_LABEL}" => disabled`) ||
          disabled.stdout.includes(`"${BOOT_SERVICE_LAUNCHD_LABEL}" => true`);
        entries.push({
          ...base,
          state: off ? "off" : "on",
          // bootout fails when the service is not loaded; disable is what keeps it off.
          turnOff: run("launchctl", ["bootout", target]).pipe(
            Effect.andThen(mustRun("launchctl", ["disable", target])),
          ),
          turnOn: mustRun("launchctl", ["enable", target]),
        });
      }
    }
    // Login Items can't be read without asking for Automation access, so an installed T3 Code is
    // only a "may", and the notice words it that way.
    for (const dir of ["/Applications", path.join(home, "Applications")]) {
      const apps = yield* fs.readDirectory(dir).pipe(Effect.orElseSucceed(() => []));
      if (!apps.some((name) => T3_MAC_APP.test(name))) continue;
      entries.push({
        id: "macos-login-item:T3 Code",
        kind: "macos-login-item",
        label: "T3 Code in Login Items",
        state: "manual",
      });
      break;
    }
  }

  if (platform === "win32") {
    const systemRoot = env.SystemRoot || env.windir || "C:\\Windows";
    const schtasks = `${systemRoot}\\System32\\schtasks.exe`;
    const taskName = serviceTaskName(env.USERDOMAIN ?? "", env.USERNAME ?? "");
    const task = yield* run(schtasks, ["/Query", "/TN", taskName, "/XML"]).pipe(Effect.option);
    if (task._tag === "Some" && task.value.code === 0) {
      const owner = startupEntryOwner({ unit: task.value.stdout, ownPaths });
      const base = {
        id: `schtasks:${taskName}`,
        kind: "schtasks",
        label: "T3 Code background service",
      } as const;
      if (owner === "unknown") entries.push({ ...base, state: "manual" });
      if (owner === "t3") {
        entries.push({
          ...base,
          state: serviceTaskIsDisabled(task.value.stdout) ? "off" : "on",
          turnOff: mustRun(schtasks, ["/Change", "/TN", taskName, "/DISABLE"]).pipe(
            Effect.andThen(run(schtasks, ["/End", "/TN", taskName])),
          ),
          turnOn: mustRun(schtasks, ["/Change", "/TN", taskName, "/ENABLE"]),
        });
      }
    }
    if (env.APPDATA) {
      const startup = path.join(
        env.APPDATA,
        "Microsoft",
        "Windows",
        "Start Menu",
        "Programs",
        "Startup",
      );
      const shortcuts = yield* fs.readDirectory(startup).pipe(Effect.orElseSucceed(() => []));
      for (const name of shortcuts.toSorted()) {
        const lower = name.toLowerCase();
        if (!/t3[- ]?code/.test(lower) || /r3[- ]?code/.test(lower)) continue;
        entries.push({
          id: `windows-startup:${name}`,
          kind: "windows-startup",
          label: `T3 Code in the Startup folder (${name})`,
          state: "manual",
        });
      }
    }
  }
  return entries;
});

const view = (entries: ReadonlyArray<StartupEntry>, disabledByR3: ReadonlyArray<string>) => {
  const stopped = new Set(disabledByR3);
  return {
    entries: entries.map(({ id, kind, label, state }) => ({ id, kind, label, state })),
    stoppedByR3: entries.some((entry) => stopped.has(entry.id) && entry.state === "off"),
  } satisfies R3T3Autostart;
};

/** T3 Code's startup entries on this machine, and whether R3 still holds any of them off. */
export const readT3Autostart = Effect.fn("R3T3Autostart.read")(function* (
  disabledByR3: ReadonlyArray<string>,
) {
  return view(yield* findEntries(), disabledByR3);
});

/**
 * Turns every T3 startup entry that is on off. Returns the ids it turned off, which are the only
 * ones `restoreT3Autostart` turns back on. Never uninstalls T3 Code or touches its data.
 */
export const stopT3Autostart = Effect.fn("R3T3Autostart.stop")(function* () {
  const turnedOff: Array<string> = [];
  const failed: Array<string> = [];
  for (const entry of yield* findEntries()) {
    if (entry.state !== "on" || entry.turnOff === undefined) continue;
    const done = yield* entry.turnOff.pipe(
      Effect.as(true),
      Effect.catchCause((cause) =>
        Effect.logWarning("R3 could not turn a T3 Code startup entry off", {
          entry: entry.id,
          cause,
        }).pipe(Effect.as(false)),
      ),
    );
    (done ? turnedOff : failed).push(entry.id);
  }
  return { turnedOff, failed };
});

/**
 * Turns on every T3 startup entry R3 can switch that is off, however it was turned off: the user
 * asked for T3 to start at login. Returns the ids still off.
 */
export const startT3Autostart = Effect.fn("R3T3Autostart.start")(function* () {
  const off = (yield* findEntries()).filter(
    (entry) => entry.state === "off" && entry.turnOn !== undefined,
  );
  return yield* restoreT3Autostart(off.map((entry) => entry.id));
});

/** Turns back on exactly the entries in `ids` that are still off. Returns the ids still off. */
export const restoreT3Autostart = Effect.fn("R3T3Autostart.restore")(function* (
  ids: ReadonlyArray<string>,
) {
  const stillOff: Array<string> = [];
  const entries = yield* findEntries();
  for (const id of ids) {
    const entry = entries.find((candidate) => candidate.id === id);
    if (entry === undefined || entry.state !== "off" || entry.turnOn === undefined) continue;
    const done = yield* entry.turnOn.pipe(
      Effect.as(true),
      Effect.catchCause((cause) =>
        Effect.logWarning("R3 could not turn a T3 Code startup entry back on", {
          entry: id,
          cause,
        }).pipe(Effect.as(false)),
      ),
    );
    if (!done) stillOff.push(id);
  }
  return { stillOff };
});
