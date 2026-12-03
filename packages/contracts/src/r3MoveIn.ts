import * as Schema from "effect/Schema";

/**
 * `adopt`: this home had no data, so R3's whole data dir became it, identity included.
 * `merge`: T3 Code was already here; its identity stays and R3's work is added beside it.
 */
export const R3MoveInMode = Schema.Literals(["adopt", "merge"]);
export type R3MoveInMode = typeof R3MoveInMode.Type;

export const R3MoveInStatus = Schema.Literals(["running", "done", "failed"]);
export type R3MoveInStatus = typeof R3MoveInStatus.Type;

export const R3MoveInSummary = Schema.Struct({
  projects: Schema.Number,
  threads: Schema.Number,
  bots: Schema.Number,
  routines: Schema.Number,
  settings: Schema.Number,
  secrets: Schema.Number,
  keybindings: Schema.Number,
  themes: Schema.Number,
});
export type R3MoveInSummary = typeof R3MoveInSummary.Type;

export const R3MoveInSkipKind = Schema.Literals([
  "identity",
  "setting",
  "secret",
  "keybinding",
  "theme",
  "project",
  "thread",
  "bot",
  "routine",
  "other",
]);

/** Something R3 had that stayed behind; `reason` is the server's English detail line. */
export const R3MoveInSkip = Schema.Struct({
  kind: R3MoveInSkipKind,
  name: Schema.String,
  reason: Schema.String,
});
export type R3MoveInSkip = typeof R3MoveInSkip.Type;

/** The durable record at `<stateDir>/r3-move-in.json`. */
export const R3MoveInRecord = Schema.Struct({
  version: Schema.Literal(1),
  status: R3MoveInStatus,
  mode: R3MoveInMode,
  sourceDir: Schema.String,
  sourceEnvironmentId: Schema.String,
  startedAt: Schema.String,
  finishedAt: Schema.NullOr(Schema.String),
  attempts: Schema.Number,
  summary: Schema.NullOr(R3MoveInSummary),
  skipped: Schema.Array(R3MoveInSkip),
  error: Schema.NullOr(Schema.String),
  acknowledgedAt: Schema.NullOr(Schema.String),
  /** Startup entries R3 turned off, kept so turning them back on restores exactly these. */
  t3AutostartDisabled: Schema.Array(Schema.String),
});
export type R3MoveInRecord = typeof R3MoveInRecord.Type;

export const R3T3AutostartEntryKind = Schema.Literals([
  "systemd-user",
  "xdg-autostart",
  "launchd",
  "macos-login-item",
  "schtasks",
  "windows-startup",
]);

export const R3T3AutostartEntry = Schema.Struct({
  id: Schema.String,
  kind: R3T3AutostartEntryKind,
  label: Schema.String,
  /** `manual`: R3 can't change it without admin rights or another app's permission. */
  state: Schema.Literals(["on", "off", "manual"]),
});
export type R3T3AutostartEntry = typeof R3T3AutostartEntry.Type;

export const R3T3Autostart = Schema.Struct({
  entries: Schema.Array(R3T3AutostartEntry),
  /** True while any entry R3 turned off is still off. */
  stoppedByR3: Schema.Boolean,
});
export type R3T3Autostart = typeof R3T3Autostart.Type;

export const R3MoveInView = Schema.Struct({
  record: R3MoveInRecord,
  t3Autostart: R3T3Autostart,
  /** R3 serves T3 Code's own home, so T3's startup entries can't be turned on. Absent from older servers. */
  servesT3Home: Schema.optional(Schema.Boolean),
});
export type R3MoveInView = typeof R3MoveInView.Type;

export const R3MoveInGetInput = Schema.Struct({});
/** Null when this server never moved R3 data in. */
export const R3MoveInGetResult = Schema.NullOr(R3MoveInView);

export const R3MoveInAcknowledgeInput = Schema.Struct({
  stopT3Autostart: Schema.Boolean,
});

export const R3T3AutostartSetInput = Schema.Struct({
  /** False turns T3 Code's startup entries off and stops its service; true restores R3's changes. */
  enabled: Schema.Boolean,
});

export class R3MoveInError extends Schema.TaggedError<R3MoveInError>()("R3MoveInError", {
  message: Schema.String,
}) {}
