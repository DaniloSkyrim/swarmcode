import * as Schema from "effect/Schema";

export const BackupManifest = Schema.Struct({
  targetTag: Schema.String,
  fromVersion: Schema.String,
  toVersion: Schema.String,
  toCommit: Schema.optional(Schema.String),
  stateMigrationsChanged: Schema.Boolean,
  databases: Schema.Array(Schema.Literals(["statev2.sqlite", "bots.sqlite"])),
  settings: Schema.Array(Schema.String),
});
export type BackupManifest = typeof BackupManifest.Type;

export function planBuild(input: { readonly skipBuild: boolean; readonly ready: boolean }) {
  if (input.ready) return ["smoke"] as const;
  if (input.skipBuild) return ["dependencies", "compatibility", "smoke"] as const;
  return ["dependencies", "compatibility", "building", "smoke"] as const;
}

export function backupRetention(names: ReadonlyArray<string>, keep = 3) {
  return names
    .filter((name) => /^\d{8}T\d{9}Z-[\w.-]+-to-v[\w.-]+$/.test(name))
    .sort()
    .reverse()
    .slice(keep);
}

/**
 * A failed install restores both databases. A manual rollback, possibly days later, restores
 * one only when the older build cannot read it, so data written since survives. Live copies
 * are snapshotted first either way.
 */
export function rollbackDatabases(input: {
  readonly automatic: boolean;
  readonly stateMigrationsChanged: boolean;
  readonly migrationLedgerChanged: boolean;
  readonly botsSchemaChanged: boolean;
}) {
  return {
    state: input.automatic || input.stateMigrationsChanged || input.migrationLedgerChanged,
    bots: input.automatic || input.botsSchemaChanged,
  };
}

export const PRE_ROLLBACK_DIR = "pre-rollback";
const preRollbackName = /^\d{8}T\d{9}Z$/;

export function preRollbackRetention(names: ReadonlyArray<string>, keep = 3) {
  return names
    .filter((name) => preRollbackName.test(name))
    .sort()
    .reverse()
    .slice(keep);
}

export const migrationIds = (source: string) =>
  [...source.matchAll(/^\s*\[\s*(\d+)\s*,\s*"([^"]+)"\s*,\s*Migration\w+/gm)].map(
    ([, id, name]) => `${id}_${name}`,
  );

export const R3_BUNDLE_ID = "com.rohit3a.r3code";
export const R3_SCHEME = "r3code";
export const R3_APP = "/Applications/R3 Code.app";
export const R3_DIST_DIR = "/tmp/r3-code-dist";
export const R3_DATABASES = ["statev2.sqlite", "bots.sqlite"] as const;
