import { R3_NEWER_DATA_MESSAGE } from "@t3tools/shared/r3StateHome";
import * as Effect from "effect/Effect";
import * as Migrator from "effect/sql/Migrator";
import * as SqlClient from "effect/sql/SqlClient";

import { isR3ServerBuild } from "./cliIsolation.ts";

// Early R3 builds recorded these in the shared migration ledger. Bot state now lives in
// bots.sqlite, and a leftover row would make the migrator skip upstream's migration with that id.
const R3_LEGACY_MIGRATIONS = new Set(["Bots"]);

type LedgerRow = { readonly id: number; readonly name: string };
type Manifest = ReadonlyArray<readonly [id: number, name: string]>;

const newerDatabaseMessage = (migrations: ReadonlyArray<string>) =>
  `${R3_NEWER_DATA_MESSAGE} (migrations: ${migrations.join(", ")}). Update R3 Code first. R3 Code did not start, and the database was not changed.`;

/** Ledger rows written by early R3 builds that no longer belong to this build's manifest. */
export function legacyR3MigrationRows(
  recorded: ReadonlyArray<LedgerRow>,
  manifest: Manifest,
): ReadonlyArray<number> {
  const manifestNames = new Map(manifest);
  return recorded
    .filter((row) => R3_LEGACY_MIGRATIONS.has(row.name) && manifestNames.get(row.id) !== row.name)
    .map((row) => row.id);
}

/** Migrations a newer build recorded past this build's head, as `<id>_<name>`. */
function newerR3MigrationRows(
  recorded: ReadonlyArray<LedgerRow>,
  manifest: Manifest,
): ReadonlyArray<string> {
  const head = Math.max(...manifest.map(([id]) => id));
  const legacy = new Set(legacyR3MigrationRows(recorded, manifest));
  return recorded
    .filter((row) => row.id > head && !legacy.has(row.id))
    .map((row) => `${row.id}_${row.name}`);
}

/** The guard's refusal for a database a newer build wrote, or null when this build may open it. */
export function newerDatabaseRefusal(
  recorded: ReadonlyArray<LedgerRow>,
  manifest: Manifest,
): string | null {
  const newer = newerR3MigrationRows(recorded, manifest);
  return newer.length === 0 ? null : newerDatabaseMessage(newer);
}

/**
 * Runs before the migrator. R3 shares T3 Code's database, and upstream only warns about migrations
 * it does not know, so R3 refuses to run on data a newer T3 Code or R3 Code wrote. Otherwise it
 * removes R3's legacy ledger rows; their tables stay as a fallback copy of old bot state.
 */
export const guardR3MigrationLedger = Effect.fn("guardR3MigrationLedger")(function* (
  manifest: Manifest,
) {
  const sql = yield* SqlClient.SqlClient;
  const ledger = yield* sql`
    SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'effect_sql_migrations'
  `;
  if (ledger.length === 0) return [];
  const recorded = (yield* sql<{ readonly migration_id: number; readonly name: string }>`
    SELECT migration_id, name FROM effect_sql_migrations
  `).map((row) => ({ id: row.migration_id, name: row.name }));
  if (yield* isR3ServerBuild()) {
    const refusal = newerDatabaseRefusal(recorded, manifest);
    if (refusal !== null) {
      return yield* new Migrator.MigrationError({ kind: "BadState", message: refusal });
    }
  }
  const stale = legacyR3MigrationRows(recorded, manifest);
  if (stale.length === 0) return [];
  yield* sql`DELETE FROM effect_sql_migrations WHERE migration_id IN ${sql.in(stale)}`;
  yield* Effect.logInfo("Removed legacy R3 migration ledger rows", { migrationIds: stale });
  return stale;
});
