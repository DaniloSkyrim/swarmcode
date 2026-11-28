import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

// Early R3 builds recorded these in the shared migration ledger. Bot state now lives in
// bots.sqlite, and a leftover row would make the migrator skip upstream's migration with that id.
const R3_LEGACY_MIGRATIONS = new Set(["Bots"]);

/** Ledger rows written by early R3 builds that no longer belong to this build's manifest. */
export function legacyR3MigrationRows(
  recorded: ReadonlyArray<{ readonly id: number; readonly name: string }>,
  manifest: ReadonlyArray<readonly [id: number, name: string]>,
): ReadonlyArray<number> {
  const manifestNames = new Map(manifest);
  return recorded
    .filter((row) => R3_LEGACY_MIGRATIONS.has(row.name) && manifestNames.get(row.id) !== row.name)
    .map((row) => row.id);
}

/** Removes R3's legacy ledger rows. Their tables stay as a fallback copy of old bot state. */
export const pruneLegacyR3MigrationRows = Effect.fn("pruneLegacyR3MigrationRows")(function* (
  manifest: ReadonlyArray<readonly [id: number, name: string]>,
) {
  const sql = yield* SqlClient.SqlClient;
  const ledger = yield* sql`
    SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'effect_sql_migrations'
  `;
  if (ledger.length === 0) return [];
  const recorded = yield* sql<{ readonly migration_id: number; readonly name: string }>`
    SELECT migration_id, name FROM effect_sql_migrations
  `;
  const stale = legacyR3MigrationRows(
    recorded.map((row) => ({ id: row.migration_id, name: row.name })),
    manifest,
  );
  if (stale.length === 0) return [];
  yield* sql`DELETE FROM effect_sql_migrations WHERE migration_id IN ${sql.in(stale)}`;
  yield* Effect.logInfo("Removed legacy R3 migration ledger rows", { migrationIds: stale });
  return stale;
});
