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

export const R3UpdateDrainRecord = Schema.Struct({
  token: Schema.String,
  blockOnBoot: Schema.Boolean,
});
