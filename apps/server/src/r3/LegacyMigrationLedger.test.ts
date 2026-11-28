import { assert, describe, it } from "@effect/vitest";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

import { migrationManifest, runMigrations } from "../persistence/Migrations.ts";
import { legacyR3MigrationRows } from "./LegacyMigrationLedger.ts";

const latestId = Math.max(...migrationManifest.map(([id]) => id));

describe("legacy R3 migration ledger", () => {
  it("selects only R3's own rows that the manifest does not claim", () => {
    const manifest = [
      [119, "WorkflowRunSubject"],
      [120, "UpstreamNext"],
    ] as const;
    assert.deepStrictEqual(
      legacyR3MigrationRows(
        [
          { id: 119, name: "WorkflowRunSubject" },
          { id: 120, name: "Bots" },
          { id: 121, name: "SomethingUnknown" },
        ],
        manifest,
      ),
      [120],
    );
    assert.deepStrictEqual(legacyR3MigrationRows([{ id: 120, name: "Bots" }], [[120, "Bots"]]), []);
  });

  it.effect("lets the next upstream migration run after an early R3 build recorded Bots", () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* runMigrations({ toMigrationInclusive: latestId - 1 });
      yield* sql`
        INSERT INTO effect_sql_migrations (migration_id, name) VALUES (${latestId}, 'Bots')
      `;
      const executed = yield* runMigrations();
      assert.deepStrictEqual(
        executed.map(([id]) => id),
        [latestId],
      );
      const rows = yield* sql<{ readonly name: string }>`
        SELECT name FROM effect_sql_migrations WHERE migration_id = ${latestId}
      `;
      assert.deepStrictEqual(
        rows.map((row) => row.name),
        migrationManifest.filter(([id]) => id === latestId).map(([, name]) => name),
      );
    }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: ":memory:" }))),
  );
});
