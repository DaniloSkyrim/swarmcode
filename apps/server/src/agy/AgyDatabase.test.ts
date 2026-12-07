import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import { BotId } from "@t3tools/contracts";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as SqlClient from "effect/sql/SqlClient";

import * as ServerConfig from "../config.ts";
import * as AgyDatabase from "./AgyDatabase.ts";

const NOW = "2026-12-07T00:30:00.000Z";
const botId = (suffix: string) => BotId.make(`bot:${suffix}`);

const withTempDb = <A, E>(
  use: (dbPath: string) => Effect.Effect<A, E, AgyDatabase.AgyDatabase | FileSystem.FileSystem>,
) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const dir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-agy-db-" });
    const dbPath = path.join(dir, "agy", "agy.sqlite");
    return yield* Effect.provide(use(dbPath), AgyDatabase.layer({ filename: dbPath }));
  }).pipe(Effect.provide(NodeServices.layer), Effect.scoped);

it.effect("creates agy.sqlite with WAL/FK/busy_timeout pragmas and all tables idempotently", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const dir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-agy-db-idempotent-" });
    const dbPath = path.join(dir, "agy", "agy.sqlite");

    // First open creates parent directory, schema, triggers, and seeds metadata.
    yield* Effect.provide(
      Effect.gen(function* () {
        const db = yield* AgyDatabase.AgyDatabase;
        assert.equal(db.filename, dbPath);
        assert.equal(db.schemaVersion, AgyDatabase.AGY_SCHEMA_VERSION);

        const journal = yield* db.sql<{ readonly journal_mode: string }>`PRAGMA journal_mode`;
        const fk = yield* db.sql<{ readonly foreign_keys: number }>`PRAGMA foreign_keys`;
        const busy = yield* db.sql<{ readonly timeout: number }>`PRAGMA busy_timeout`;
        assert.equal(journal[0]?.journal_mode.toLowerCase(), "wal");
        assert.equal(Number(fk[0]?.foreign_keys), 1);
        assert.equal(Number(busy[0]?.timeout), 5000);

        const meta = yield* db.sql<{ readonly value: string }>`
          SELECT value FROM agy_schema_meta WHERE key = 'schema_version'
        `;
        assert.equal(meta[0]?.value, String(AgyDatabase.AGY_SCHEMA_VERSION));

        const tables = yield* db.sql<{ readonly name: string }>`
          SELECT name FROM sqlite_master
          WHERE type = 'table' AND name LIKE 'agy_%'
            AND name NOT LIKE 'agy_bot_memory_fts_%'
          ORDER BY name
        `;
        assert.deepEqual(
          tables.map((row) => row.name),
          [
            "agy_bot_budget_usage",
            "agy_bot_executions",
            "agy_bot_memory_entries",
            "agy_bot_memory_fts",
            "agy_bot_profiles",
            "agy_bot_run_usage",
            "agy_bot_triggers",
            "agy_needs_you_items",
            "agy_playbook_versions",
            "agy_schema_meta",
            "agy_space_artifacts",
            "agy_space_members",
            "agy_spaces",
            "agy_swarm_bot_threads",
            "agy_swarm_checkpoints",
            "agy_swarm_consolidations",
          ],
        );

        const triggers = yield* db.sql<{ readonly name: string }>`
          SELECT name FROM sqlite_master WHERE type = 'trigger' AND name LIKE 'agy_%' ORDER BY name
        `;
        assert.deepEqual(
          triggers.map((row) => row.name),
          ["agy_bot_memory_fts_ad", "agy_bot_memory_fts_ai", "agy_bot_memory_fts_au"],
        );

        // Verify foreign_keys = ON rejects orphan space member and cascades on space delete.
        const fkFail = yield* Effect.exit(
          db.sql`INSERT INTO agy_space_members (space_id, bot_id) VALUES ('missing-space', 'bot:a')`,
        );
        assert.isTrue(Exit.isFailure(fkFail));

        yield* db.sql`
          INSERT INTO agy_spaces (id, name, created_at, updated_at)
          VALUES ('space-1', 'Core', ${NOW}, ${NOW})
        `;
        yield* db.sql`
          INSERT INTO agy_space_members (space_id, bot_id) VALUES ('space-1', 'bot:keep')
        `;
        yield* db.sql`
          INSERT INTO agy_bot_profiles (bot_id, archetype_id, paused, profile_json, updated_at)
          VALUES ('bot:keep', 'engineer', 0, '{}', ${NOW})
        `;
      }),
      AgyDatabase.layer({ filename: dbPath }),
    ).pipe(Effect.scoped);

    // Second open on same file must be completely idempotent and retain prior data.
    yield* Effect.provide(
      Effect.gen(function* () {
        const db = yield* AgyDatabase.AgyDatabase;
        const profiles = yield* db.sql<{ readonly bot_id: string }>`
          SELECT bot_id FROM agy_bot_profiles
        `;
        assert.deepEqual(
          profiles.map((row) => row.bot_id),
          ["bot:keep"],
        );

        // Cascade delete on space removes its members.
        yield* db.sql`DELETE FROM agy_spaces WHERE id = 'space-1'`;
        const remainingMembers = yield* db.sql<{ readonly count: number | bigint }>`
          SELECT COUNT(*) AS count FROM agy_space_members WHERE space_id = 'space-1'
        `;
        assert.equal(Number(remainingMembers[0]?.count ?? 0), 0);
      }),
      AgyDatabase.layer({ filename: dbPath }),
    ).pipe(Effect.scoped);
  }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
);

it.effect("sanitizeFtsQuery neutralizes FTS5 syntax, operators, and punctuation", () =>
  Effect.sync(() => {
    assert.isNull(AgyDatabase.sanitizeFtsQuery(""));
    assert.isNull(AgyDatabase.sanitizeFtsQuery('   !!! --- "" () * : ^ '));
    assert.equal(AgyDatabase.sanitizeFtsQuery("deploy"), '"deploy"*');
    assert.equal(
      AgyDatabase.sanitizeFtsQuery("PR-123 AND NOT foo:bar"),
      '"PR"* "123"* "AND"* "NOT"* "foo"* "bar"*',
    );
    assert.equal(AgyDatabase.sanitizeFtsQuery("Operações críticas"), '"Operações"* "críticas"*');

    const manyWords = Array.from({ length: 25 }, (_, i) => `tok${i}`).join(" ");
    const sanitized = AgyDatabase.sanitizeFtsQuery(manyWords);
    assert.isNotNull(sanitized);
    assert.equal(sanitized!.split(" ").length, 16);
  }),
);

it.effect("FTS5 triggers stay synced across insert, update, delete, and sanitized search", () =>
  Effect.gen(function* () {
    const db = yield* AgyDatabase.AgyDatabase;
    const owner = botId("fts");

    const search = (rawQuery: string) =>
      Effect.gen(function* () {
        const ftsQuery = AgyDatabase.sanitizeFtsQuery(rawQuery);
        if (ftsQuery === null) return [] as Array<string>;
        const rows = yield* db.sql<{ readonly id: string }>`
          SELECT e.id
          FROM agy_bot_memory_entries e
          JOIN agy_bot_memory_fts fts ON fts.rowid = e.rowid
          WHERE e.bot_id = ${owner} AND agy_bot_memory_fts MATCH ${ftsQuery}
          ORDER BY e.id
        `;
        return rows.map((row) => row.id);
      });

    yield* db.sql`
      INSERT INTO agy_bot_memory_entries (
        id, bot_id, category, title, content, pinned, tags_json, source, created_at, updated_at
      ) VALUES (
        'mem-1', ${owner}, 'project_context', 'Operações SQLite WAL',
        'Always isolate fork tables inside agy.sqlite (PR-42).',
        1, '["sqlite","ops"]', 'user', ${NOW}, ${NOW}
      )
    `;

    // Matches diacritic-folded terms, prefixes, tags, and punctuation-heavy sanitized input.
    assert.deepEqual(yield* search("operacoes"), ["mem-1"]);
    assert.deepEqual(yield* search("isolat"), ["mem-1"]);
    assert.deepEqual(yield* search("PR-42"), ["mem-1"]);
    assert.deepEqual(yield* search('"SQLite" (PR-42)* : ^ -ops!'), ["mem-1"]);
    // Malformed column filter / boolean operator input executes safely without throwing.
    assert.deepEqual(yield* search('title:bogus "sqlite" AND (NOT crash*)'), []);

    // Update content & title: old terms disappear, new terms match.
    yield* db.sql`
      UPDATE agy_bot_memory_entries
      SET title = 'Deployment Runbook',
          content = 'Run smoke checks before tagging release.',
          tags_json = '["release"]',
          updated_at = '2026-12-07T01:00:00.000Z'
      WHERE id = 'mem-1'
    `;
    assert.deepEqual(yield* search("sqlite"), []);
    assert.deepEqual(yield* search("runbook release"), ["mem-1"]);

    // Non-indexed column update (pinning) keeps index valid.
    yield* db.sql`UPDATE agy_bot_memory_entries SET pinned = 0 WHERE id = 'mem-1'`;
    assert.deepEqual(yield* search("smoke"), ["mem-1"]);

    // Delete removes row from FTS5.
    yield* db.sql`DELETE FROM agy_bot_memory_entries WHERE id = 'mem-1'`;
    assert.deepEqual(yield* search("smoke"), []);

    // Built-in FTS5 integrity check confirms zero drift.
    yield* db.sql`INSERT INTO agy_bot_memory_fts(agy_bot_memory_fts) VALUES('integrity-check')`;
  }).pipe(Effect.provide(AgyDatabase.layerMemory)),
);

it.effect("archiveBotData and unarchiveBotData preserve user-disabled triggers", () =>
  Effect.gen(function* () {
    const db = yield* AgyDatabase.AgyDatabase;
    const botA = botId("a");
    const botB = botId("b");

    yield* db.sql`
      INSERT INTO agy_bot_triggers (id, bot_id, name, kind, enabled, paused_by_archive, config_json, prompt, updated_at)
      VALUES
        ('trig-a-on-1', ${botA}, 'Daily digest', 'cron', 1, 0, '{}', 'Summarize PRs', ${NOW}),
        ('trig-a-on-2', ${botA}, 'CI watch', 'pr_event', 1, 0, '{}', 'Inspect CI', ${NOW}),
        ('trig-a-manual-off', ${botA}, 'Manual off', 'cron', 0, 0, '{}', 'Disabled by user', ${NOW}),
        ('trig-b-on', ${botB}, 'Other bot', 'cron', 1, 0, '{}', 'Other work', ${NOW})
    `;

    const archived = yield* db.archiveBotData(botA);
    assert.deepEqual(archived, { pausedTriggerCount: 2 });

    const afterArchive = yield* db.sql<{
      readonly id: string;
      readonly enabled: number;
      readonly paused_by_archive: number;
    }>`SELECT id, enabled, paused_by_archive FROM agy_bot_triggers ORDER BY id`;
    assert.deepEqual(afterArchive, [
      { id: "trig-a-manual-off", enabled: 0, paused_by_archive: 0 },
      { id: "trig-a-on-1", enabled: 0, paused_by_archive: 1 },
      { id: "trig-a-on-2", enabled: 0, paused_by_archive: 1 },
      { id: "trig-b-on", enabled: 1, paused_by_archive: 0 },
    ]);

    const restored = yield* db.unarchiveBotData(botA);
    assert.deepEqual(restored, { restoredTriggerCount: 2 });

    const afterUnarchive = yield* db.sql<{
      readonly id: string;
      readonly enabled: number;
      readonly paused_by_archive: number;
    }>`SELECT id, enabled, paused_by_archive FROM agy_bot_triggers ORDER BY id`;
    assert.deepEqual(afterUnarchive, [
      { id: "trig-a-manual-off", enabled: 0, paused_by_archive: 0 },
      { id: "trig-a-on-1", enabled: 1, paused_by_archive: 0 },
      { id: "trig-a-on-2", enabled: 1, paused_by_archive: 0 },
      { id: "trig-b-on", enabled: 1, paused_by_archive: 0 },
    ]);
  }).pipe(Effect.provide(AgyDatabase.layerMemory)),
);

it.effect(
  "deleteBotData atomically removes bot-owned rows without touching other bots or history",
  () =>
    withTempDb(() =>
      Effect.gen(function* () {
        const db = yield* AgyDatabase.AgyDatabase;
        const botA = botId("delete-me");
        const botB = botId("keep-me");

        yield* db.sql`
        INSERT INTO agy_spaces (id, name, created_at, updated_at)
        VALUES ('space-shared', 'Shared Space', ${NOW}, ${NOW})
      `;

        for (const target of [botA, botB]) {
          yield* db.sql`
          INSERT INTO agy_bot_profiles (bot_id, archetype_id, paused, profile_json, updated_at)
          VALUES (${target}, 'engineer', 0, '{}', ${NOW})
        `;
          yield* db.sql`
          INSERT INTO agy_bot_memory_entries (
            id, bot_id, category, title, content, pinned, tags_json, source, created_at, updated_at
          ) VALUES (
            ${`mem-${target}`}, ${target}, 'learned_fact', ${`Fact for ${target}`},
            ${`Secret token for ${target}`}, 1, '[]', 'user', ${NOW}, ${NOW}
          )
        `;
          yield* db.sql`
          INSERT INTO agy_playbook_versions (
            id, bot_id, playbook_slug, version, title, content, created_by, created_at
          ) VALUES (
            ${`pb-${target}`}, ${target}, 'triage', 1, 'Triage', '# Steps', 'user', ${NOW}
          )
        `;
          yield* db.sql`
          INSERT INTO agy_bot_triggers (
            id, bot_id, name, kind, enabled, paused_by_archive, config_json, prompt, updated_at
          ) VALUES (
            ${`tr-${target}`}, ${target}, 'Trigger', 'cron', 1, 0, '{}', 'Run', ${NOW}
          )
        `;
          yield* db.sql`
          INSERT INTO agy_space_members (space_id, bot_id) VALUES ('space-shared', ${target})
        `;
          yield* db.sql`
          INSERT INTO agy_swarm_bot_threads (thread_id, bot_id, swarm_id, member_name, read_only, created_at)
          VALUES (${`th-${target}`}, ${target}, 'swarm-1', 'worker-1', 0, ${NOW})
        `;
          yield* db.sql`
          INSERT INTO agy_bot_budget_usage (bot_id, day_key, daily_tokens_used, updated_at)
          VALUES (${target}, '2026-12-07', 1200, ${NOW})
        `;
          yield* db.sql`
          INSERT INTO agy_bot_run_usage (run_id, bot_id, day_key, tokens_used, turns_used, active, updated_at)
          VALUES (${`run-${target}`}, ${target}, '2026-12-07', 600, 1, 1, ${NOW})
        `;
          yield* db.sql`
          INSERT INTO agy_bot_executions (
            id, bot_id, thread_id, trigger_kind, trigger_label, status, started_at
          ) VALUES (
            ${`exec-${target}`}, ${target}, ${`th-${target}`}, 'manual', 'Chat', 'completed', ${NOW}
          )
        `;
        }

        // Needs You items: open + snoozed + resolved for botA, plus open for botB.
        yield* db.sql`
        INSERT INTO agy_needs_you_items (
          id, kind, source, priority, status, bot_id, payload_json, created_at, updated_at
        ) VALUES
          ('ny-a-open', 'approval', 'bot', 'high', 'open', ${botA}, '{}', ${NOW}, ${NOW}),
          ('ny-a-snoozed', 'question', 'bot', 'normal', 'snoozed', ${botA}, '{}', ${NOW}, ${NOW}),
          ('ny-a-resolved', 'approval', 'bot', 'normal', 'resolved', ${botA}, '{}', ${NOW}, ${NOW}),
          ('ny-b-open', 'approval', 'bot', 'high', 'open', ${botB}, '{}', ${NOW}, ${NOW})
      `;

        const deleted = yield* db.deleteBotData(botA);
        assert.deepEqual(deleted, {
          deletedTriggers: 1,
          deletedSpaceMemberships: 1,
          deletedNeedsYouItems: 2,
          deletedProfiles: 1,
          deletedMemories: 1,
          deletedPlaybookVersions: 1,
          deletedSwarmThreads: 1,
          deletedBudgetUsageRows: 1,
          deletedRunUsageRows: 1,
        });

        const remainingRunUsage = yield* db.sql<{ readonly bot_id: string }>`
          SELECT bot_id FROM agy_bot_run_usage
        `;
        assert.deepEqual(
          remainingRunUsage.map((row) => row.bot_id),
          [botB],
        );

        // Resolved Needs You item and execution audit trail remain preserved.
        const remainingNeedsYou = yield* db.sql<{ readonly id: string }>`
        SELECT id FROM agy_needs_you_items ORDER BY id
      `;
        assert.deepEqual(
          remainingNeedsYou.map((row) => row.id),
          ["ny-a-resolved", "ny-b-open"],
        );
        const remainingExecutions = yield* db.sql<{ readonly id: string }>`
        SELECT id FROM agy_bot_executions ORDER BY id
      `;
        assert.deepEqual(
          remainingExecutions.map((row) => row.id),
          [`exec-${botA}`, `exec-${botB}`],
        );

        // botB data remains untouched across every cleaned table.
        const remainingProfiles = yield* db.sql<{ readonly bot_id: string }>`
        SELECT bot_id FROM agy_bot_profiles
      `;
        assert.deepEqual(
          remainingProfiles.map((row) => row.bot_id),
          [botB],
        );

        // FTS5 no longer matches botA's deleted memory and stays internally consistent.
        const ftsMatches = yield* db.sql<{ readonly id: string }>`
        SELECT e.id
        FROM agy_bot_memory_entries e
        JOIN agy_bot_memory_fts fts ON fts.rowid = e.rowid
        WHERE agy_bot_memory_fts MATCH '"Secret"*'
      `;
        assert.deepEqual(
          ftsMatches.map((row) => row.id),
          [`mem-${botB}`],
        );
        yield* db.sql`INSERT INTO agy_bot_memory_fts(agy_bot_memory_fts) VALUES('integrity-check')`;
      }),
    ),
);

it.effect("layerConfig opens <stateDir>/agy/agy.sqlite", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const baseDir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-agy-db-config-" });

    const configLayer = ServerConfig.ServerConfig.layerTest(process.cwd(), baseDir);
    const dbLayer = AgyDatabase.layerConfig.pipe(Layer.provideMerge(configLayer));
    yield* Effect.provide(
      Effect.gen(function* () {
        const config = yield* ServerConfig.ServerConfig;
        const db = yield* AgyDatabase.AgyDatabase;
        const expectedPath = path.join(config.stateDir, "agy", "agy.sqlite");
        assert.equal(db.filename, expectedPath);
        assert.isTrue(yield* fs.exists(expectedPath));
      }),
      dbLayer,
    ).pipe(Effect.scoped);
  }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
);

it.effect(
  "creates M3 lookup indexes, idempotently re-bootstraps, and cascades agy_spaces delete to members and artifacts",
  () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const dir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-agy-db-m3-" });
      const dbPath = path.join(dir, "agy", "agy.sqlite");

      const expectedM3Indexes = [
        "idx_agy_bot_executions_run",
        "idx_agy_bot_triggers_schedule",
        "idx_agy_needs_you_items_request",
        "idx_agy_needs_you_items_snoozed",
        "idx_agy_needs_you_items_thread",
      ];

      yield* Effect.provide(
        Effect.gen(function* () {
          const db = yield* AgyDatabase.AgyDatabase;
          const indexes = yield* db.sql<{ readonly name: string }>`
            SELECT name FROM sqlite_master
            WHERE type = 'index' AND name IN (
              'idx_agy_needs_you_items_request',
              'idx_agy_needs_you_items_thread',
              'idx_agy_needs_you_items_snoozed',
              'idx_agy_bot_triggers_schedule',
              'idx_agy_bot_executions_run'
            )
            ORDER BY name
          `;
          assert.deepEqual(
            indexes.map((row) => row.name),
            expectedM3Indexes,
          );

          const triggerCols = yield* db.sql<{ readonly name: string }>`
            PRAGMA table_info(agy_bot_triggers)
          `;
          assert.isTrue(triggerCols.some((col) => col.name === "created_at"));

          const needsYouCols = yield* db.sql<{ readonly name: string }>`
            PRAGMA table_info(agy_needs_you_items)
          `;
          assert.isTrue(needsYouCols.some((col) => col.name === "expires_at"));

          // Insert space + member + artifact to verify full cascade delete.
          yield* db.sql`
            INSERT INTO agy_spaces (id, name, description, shared_context, created_at, updated_at)
            VALUES ('space-m3', 'War Room', 'Release room', 'Freeze at 18:00', ${NOW}, ${NOW})
          `;
          yield* db.sql`
            INSERT INTO agy_space_members (space_id, bot_id) VALUES ('space-m3', 'bot:release')
          `;
          yield* db.sql`
            INSERT INTO agy_space_artifacts (
              id, space_id, relative_path, title, mime_type, size_bytes, sha256,
              created_by_bot_id, created_by_swarm_id, updated_at
            ) VALUES (
              'art-m3', 'space-m3', 'reports/release.md', 'Release Notes', 'text/markdown',
              42, ${"b".repeat(64)}, 'bot:release', NULL, ${NOW}
            )
          `;
        }),
        AgyDatabase.layer({ filename: dbPath }),
      ).pipe(Effect.scoped);

      // Re-open the same file to verify idempotent bootstrap + cascade delete of members and artifacts.
      yield* Effect.provide(
        Effect.gen(function* () {
          const db = yield* AgyDatabase.AgyDatabase;
          const indexes = yield* db.sql<{ readonly name: string }>`
            SELECT name FROM sqlite_master
            WHERE type = 'index' AND name IN (
              'idx_agy_needs_you_items_request',
              'idx_agy_needs_you_items_thread',
              'idx_agy_needs_you_items_snoozed',
              'idx_agy_bot_triggers_schedule',
              'idx_agy_bot_executions_run'
            )
            ORDER BY name
          `;
          assert.deepEqual(
            indexes.map((row) => row.name),
            expectedM3Indexes,
          );

          yield* db.sql`DELETE FROM agy_spaces WHERE id = 'space-m3'`;
          const membersLeft = yield* db.sql<{ readonly count: number | bigint }>`
            SELECT COUNT(*) AS count FROM agy_space_members WHERE space_id = 'space-m3'
          `;
          const artifactsLeft = yield* db.sql<{ readonly count: number | bigint }>`
            SELECT COUNT(*) AS count FROM agy_space_artifacts WHERE space_id = 'space-m3'
          `;
          assert.equal(Number(membersLeft[0]?.count ?? 0), 0);
          assert.equal(Number(artifactsLeft[0]?.count ?? 0), 0);
        }),
        AgyDatabase.layer({ filename: dbPath }),
      ).pipe(Effect.scoped);
    }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
);

it.effect("migrates legacy M2 agy_bot_triggers and agy_needs_you_items tables safely", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const dir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-agy-db-legacy-" });
    const dbPath = path.join(dir, "agy", "agy.sqlite");
    yield* fs.makeDirectory(path.dirname(dbPath), { recursive: true });

    // Seed pre-M3 tables lacking created_at / expires_at columns and M3 indexes.
    yield* Effect.provide(
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        yield* sql`
          CREATE TABLE agy_bot_triggers (
            id TEXT PRIMARY KEY,
            bot_id TEXT NOT NULL,
            name TEXT NOT NULL,
            kind TEXT NOT NULL,
            enabled INTEGER NOT NULL DEFAULT 1,
            config_json TEXT NOT NULL,
            prompt TEXT NOT NULL,
            playbook_slug TEXT,
            last_triggered_at TEXT,
            next_run_at TEXT,
            run_count INTEGER NOT NULL DEFAULT 0,
            last_status TEXT,
            last_error TEXT,
            updated_at TEXT NOT NULL
          )
        `;
        yield* sql`
          INSERT INTO agy_bot_triggers (id, bot_id, name, kind, enabled, config_json, prompt, updated_at)
          VALUES ('legacy-trig', 'bot:legacy', 'Daily', 'cron', 1, '{}', 'Run', ${NOW})
        `;
        yield* sql`
          CREATE TABLE agy_needs_you_items (
            id TEXT PRIMARY KEY,
            kind TEXT NOT NULL,
            source TEXT NOT NULL,
            priority TEXT NOT NULL,
            status TEXT NOT NULL,
            bot_id TEXT,
            swarm_id TEXT,
            member_name TEXT,
            thread_id TEXT,
            provider_session_id TEXT,
            request_id TEXT,
            payload_json TEXT NOT NULL,
            snoozed_until TEXT,
            created_at TEXT NOT NULL,
            updated_at TEXT NOT NULL
          )
        `;
        yield* sql`
          INSERT INTO agy_needs_you_items (
            id, kind, source, priority, status, bot_id, payload_json, created_at, updated_at
          ) VALUES (
            'legacy-ny', 'approval', 'bot', 'high', 'open', 'bot:legacy', '{}', ${NOW}, ${NOW}
          )
        `;
      }),
      NodeSqliteClient.layer({ filename: dbPath, readerWorker: false, writerWorker: false }),
    ).pipe(Effect.scoped);

    yield* Effect.provide(
      Effect.gen(function* () {
        const db = yield* AgyDatabase.AgyDatabase;
        const trig = yield* db.sql<{
          readonly id: string;
          readonly paused_by_archive: number;
          readonly created_at: string | null;
        }>`SELECT id, paused_by_archive, created_at FROM agy_bot_triggers WHERE id = 'legacy-trig'`;
        assert.deepEqual(trig, [{ id: "legacy-trig", paused_by_archive: 0, created_at: null }]);

        const item = yield* db.sql<{
          readonly id: string;
          readonly expires_at: string | null;
        }>`SELECT id, expires_at FROM agy_needs_you_items WHERE id = 'legacy-ny'`;
        assert.deepEqual(item, [{ id: "legacy-ny", expires_at: null }]);
      }),
      AgyDatabase.layer({ filename: dbPath }),
    ).pipe(Effect.scoped);
  }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
);
