import * as Schema from "effect/Schema";

const phases = [
  "checking",
  "merging",
  "conflicts",
  "dependencies",
  "compatibility",
  "building",
  "smoke",
  "ready",
  "waiting-for-idle",
  "backing-up",
  "quitting",
  "swapping",
  "verifying",
  "restoring",
  "complete",
  "failed",
] as const;

export const UpdateStatus = Schema.Struct({
  phase: Schema.Literals(phases),
  targetTag: Schema.NullOr(Schema.String),
  startedAt: Schema.String,
  updatedAt: Schema.String,
  backupPath: Schema.NullOr(Schema.String),
  error: Schema.NullOr(Schema.String),
  rolledBack: Schema.Boolean,
  dryRun: Schema.Boolean,
  worktree: Schema.optional(Schema.String),
  generatedConflicts: Schema.optional(Schema.Array(Schema.String)),
  seamConflicts: Schema.optional(Schema.Array(Schema.String)),
  dmg: Schema.optional(Schema.String),
  /** The built Linux AppImage; macOS reports its DMG as `dmg`. */
  artifact: Schema.optional(Schema.String),
  sourceCommit: Schema.optional(Schema.String),
  workerPid: Schema.optional(Schema.Int),
});
export type UpdateStatus = typeof UpdateStatus.Type;

export const Release = Schema.Struct({
  tag: Schema.String,
  name: Schema.String,
  changes: Schema.Number,
  highlights: Schema.Array(Schema.String),
  url: Schema.String,
});
export type Release = typeof Release.Type;

export const UpdateConfig = Schema.Struct({
  repo: Schema.String,
  node: Schema.String,
  pnpm: Schema.String,
  path: Schema.String,
  channel: Schema.Literals(["nightly", "stable"]),
  autoInstall: Schema.Boolean,
  signingIdentity: Schema.optional(Schema.String),
});

export function isR3UpdateBusy(status: UpdateStatus | null | undefined) {
  return (
    status != null &&
    status.phase !== "conflicts" &&
    status.phase !== "complete" &&
    status.phase !== "failed" &&
    !(status.phase === "ready" && status.dryRun)
  );
}

export const R3UpdateView = Schema.Struct({
  configured: Schema.Boolean,
  status: Schema.NullOr(UpdateStatus),
  release: Schema.NullOr(Release),
});

export function launchR3UpdaterArgs(input: {
  readonly label: string;
  readonly log: string;
  readonly home: string;
  readonly path: string;
  readonly signingIdentity?: string;
  readonly node: string;
  readonly script: string;
  readonly args: ReadonlyArray<string>;
}) {
  return [
    "submit",
    "-l",
    input.label,
    "-o",
    input.log,
    "-e",
    input.log,
    "--",
    "/usr/bin/env",
    "-i",
    `HOME=${input.home}`,
    `PATH=${input.path}`,
    ...(input.signingIdentity ? [`R3_CODESIGN_IDENTITY=${input.signingIdentity}`] : []),
    "/bin/sh",
    "-c",
    '"$@"; result=$?; /bin/launchctl remove "$0"; exit "$result"',
    input.label,
    input.node,
    input.script,
    "--worker",
    ...input.args,
  ];
}

const sessionVariables = [
  "DISPLAY",
  "WAYLAND_DISPLAY",
  "XAUTHORITY",
  "XDG_RUNTIME_DIR",
  "DBUS_SESSION_BUS_ADDRESS",
  "XDG_SESSION_TYPE",
  "XDG_CURRENT_DESKTOP",
] as const;
const dataVariables = ["XDG_CONFIG_HOME", "XDG_DATA_HOME", "XDG_CACHE_HOME", "XDG_STATE_HOME"];

/**
 * `systemd-run` arguments that give a unit the caller's graphical session. A caller without a
 * display (an SSH shell) leaves the user manager's own desktop session in place.
 */
export function systemdSessionArguments(env: Readonly<Record<string, string | undefined>>) {
  const own = env.DISPLAY || env.WAYLAND_DISPLAY;
  return [
    ...dataVariables.flatMap((name) => (env[name] ? [`--setenv=${name}=${env[name]}`] : [])),
    ...(own
      ? sessionVariables.map((name) =>
          env[name] ? `--setenv=${name}=${env[name]}` : `--property=UnsetEnvironment=${name}`,
        )
      : []),
  ];
}

/** systemd expands `%` specifiers in unit properties; refuse values it would rewrite. */
export const isSystemdSafe = (values: ReadonlyArray<string>) =>
  values.find((value) => /[%\n\r\0]/.test(value)) === undefined;

/** Runs the updater body as a transient user service, so quitting R3 or a terminal cannot stop it. */
export function launchR3UpdaterLinuxArgs(input: {
  readonly unit: string;
  readonly log: string;
  readonly home: string;
  readonly path: string;
  readonly env: Readonly<Record<string, string | undefined>>;
  readonly node: string;
  readonly script: string;
  readonly args: ReadonlyArray<string>;
}) {
  const argv = [input.node, input.script, "--worker", ...input.args];
  if (!isSystemdSafe([input.log, input.home, input.path, ...argv])) return undefined;
  return [
    "--user",
    "--collect",
    "--quiet",
    `--unit=${input.unit}`,
    `--property=StandardOutput=append:${input.log}`,
    `--property=StandardError=append:${input.log}`,
    `--setenv=HOME=${input.home}`,
    `--setenv=PATH=${input.path}`,
    ...systemdSessionArguments(input.env),
    "--",
    ...argv,
  ];
}

export const R3UpdateDrainRecord = Schema.Struct({
  token: Schema.String,
  blockOnBoot: Schema.Boolean,
});
