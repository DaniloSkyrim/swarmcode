import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it } from "@effect/vitest";
import {
  AGY_BOT_ARCHETYPE_IDS,
  AgyBotTriggerConfig,
  AgyPlaybookVersionCreatedBy,
  BotHandle,
  BotId,
  ProviderInstanceId,
  RunId,
  ThreadId,
  defaultAgyOperationalBudget,
  type BotRecord,
  type ModelSelection,
} from "@t3tools/contracts";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Layer from "effect/Layer";
import * as PubSub from "effect/PubSub";
import * as Ref from "effect/Ref";
import * as Schema from "effect/Schema";
import * as TestClock from "effect/testing/TestClock";

import * as BotMemoryService from "../../bots/BotMemoryService.ts";
import * as BotService from "../../bots/BotService.ts";
import * as AgyDatabase from "../AgyDatabase.ts";
import * as AgyLayers from "../AgyLayers.ts";
import * as AgyBotArchetypeService from "./AgyBotArchetypeService.ts";
import * as AgyBotProfileService from "./AgyBotProfileService.ts";
import * as AgyBotStructuredMemoryService from "./AgyBotStructuredMemoryService.ts";
import * as AgyBudgetStore from "./AgyBudgetStore.ts";

const NOW = "2026-12-07T00:30:00.000Z";
const decodePlaybookCreatedBy = Schema.decodeUnknownEffect(AgyPlaybookVersionCreatedBy);
const decodeTriggerConfig = Schema.decodeUnknownEffect(AgyBotTriggerConfig);
const encodeTriggerConfig = Schema.encodeEffect(AgyBotTriggerConfig);
const botId = (suffix: string) => BotId.make(`bot:${suffix}`);
const threadId = (suffix: string) => ThreadId.make(`thread:${suffix}`);
const runId = (suffix: string) => RunId.make(`run:${suffix}`);

const primaryModel: ModelSelection = {
  instanceId: ProviderInstanceId.make("claudeAgent"),
  model: "claude-opus-4-6",
};
const fallbackModel: ModelSelection = {
  instanceId: ProviderInstanceId.make("codex"),
  model: "gpt-5.4",
};

const makeCoreLayer = () =>
  AgyLayers.makeAgyCoreDataLayer(AgyDatabase.layerMemory).pipe(
    Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
  );

describe("AgyBotProfileService", () => {
  it.effect("persists profile extensions, pause toggles, and model failover cooldowns", () =>
    Effect.gen(function* () {
      const profiles = yield* AgyBotProfileService.AgyBotProfileService;
      const id = botId("profile-1");

      const initial = yield* profiles.getProfile(id);
      assert.equal(initial.botId, id);
      assert.equal(initial.autoFailoverEnabled, false);
      assert.equal(initial.paused, false);
      assert.equal(yield* profiles.isPaused(id), false);

      const updated = yield* profiles.updateProfile({
        botId: id,
        archetypeId: "engineer",
        autoFailoverEnabled: true,
        failoverCooldownSec: 60,
        fallbackModelChain: [
          { selection: fallbackModel, triggerOn: ["usage_limit", "rate_limit"] },
        ],
        budget: defaultAgyOperationalBudget({
          maxDailyTokens: 50_000,
          warningThresholdPct: 80,
          onExceed: "stop",
        }),
        autonomyPolicy: {
          level: "supervised",
          requireApprovalFor: ["shell", "external_write"],
          allowedToolScopes: { github: ["list_prs", "get_pr"] },
        },
      });
      assert.equal(updated.archetypeId, "engineer");
      assert.equal(updated.autoFailoverEnabled, true);
      assert.deepEqual(yield* profiles.getAllowedToolScopes(id), {
        github: ["list_prs", "get_pr"],
      });
      assert.deepEqual(yield* profiles.getRequireApprovalFor(id), ["shell", "external_write"]);

      const pausedProfile = yield* profiles.setPaused(id, true);
      assert.equal(pausedProfile.paused, true);
      assert.equal(yield* profiles.isPaused(id), true);

      const primaryKey = AgyBotProfileService.modelSelectionKey(primaryModel);
      assert.equal(
        yield* profiles.hasEligibleFallbackCandidate(id, "usage_limit", primaryKey),
        true,
      );
      assert.equal(
        yield* profiles.hasEligibleFallbackCandidate(id, "transient_error", primaryKey),
        false,
      );

      yield* profiles.recordModelCooldown(id, fallbackModel, 60);
      assert.equal(yield* profiles.isModelInCooldown(id, fallbackModel), true);
      assert.equal(
        yield* profiles.hasEligibleFallbackCandidate(id, "usage_limit", primaryKey),
        false,
      );

      yield* TestClock.adjust(Duration.seconds(61));
      assert.equal(yield* profiles.isModelInCooldown(id, fallbackModel), false);
      assert.equal(
        yield* profiles.hasEligibleFallbackCandidate(id, "usage_limit", primaryKey),
        true,
      );

      // Pause/unpause reversible via updateProfile and allowedToolScopes canonicalized on save.
      const toggledPausedProfile = yield* profiles.updateProfile({
        botId: id,
        paused: true,
        autonomyPolicy: {
          level: "balanced",
          requireApprovalFor: ["git_push"],
          allowedToolScopes: {
            "  GitHub  ": ["list_prs", "get_pr"],
            "google-calendar": ["list_events"],
          },
        },
      });
      assert.equal(toggledPausedProfile.paused, true);
      assert.deepEqual(toggledPausedProfile.autonomyPolicy.allowedToolScopes, {
        github: ["list_prs", "get_pr"],
        google_calendar: ["list_events"],
      });

      const unpausedProfile = yield* profiles.updateProfile({
        botId: id,
        paused: false,
      });
      assert.equal(unpausedProfile.paused, false);
      assert.equal(yield* profiles.isPaused(id), false);
    }).pipe(Effect.provide(makeCoreLayer()), Effect.scoped),
  );
});

describe("AgyBotStructuredMemoryService", () => {
  it.effect(
    "supports CRUD, sanitized FTS5 search, strict pin protection, markdown import, and 10 KiB priority prompt section",
    () =>
      Effect.gen(function* () {
        const memory = yield* AgyBotStructuredMemoryService.AgyBotStructuredMemoryService;
        const id = botId("mem-1");

        // Non-destructive first-open import from MEMORY.md when empty.
        const imported = yield* memory.query(
          { botId: id, importMarkdownIfEmpty: true },
          {
            readMarkdown: () =>
              Effect.succeed(
                [
                  "# Preferences",
                  "- **Concise PR notes**: Always include verification commands.",
                  "# Project Context",
                  "- Monorepo: Uses Effect v4 and Vite+.",
                ].join("\n"),
              ),
          },
        );
        assert.equal(imported.importedMarkdownCount, 2);
        assert.equal(imported.total, 2);
        assert.isTrue(imported.entries.every((e) => e.source === "migrated_markdown"));

        // Second query with importMarkdownIfEmpty does not duplicate entries.
        const secondImport = yield* memory.query(
          { botId: id, importMarkdownIfEmpty: true },
          { readMarkdown: () => Effect.succeed("- Extra line that must not re-import") },
        );
        assert.equal(secondImport.importedMarkdownCount, undefined);
        assert.equal(secondImport.total, 2);

        // Upsert pinned + unpinned entries and verify FTS5 search handles adversarial syntax cleanly.
        const pinnedEntry = yield* memory.upsert({
          botId: id,
          category: "preference",
          title: "Never force push main",
          content: "Always protect main branch and require human confirmation for git push.",
          pinned: true,
          tags: ["git", "safety"],
          source: "user",
        });
        assert.equal(pinnedEntry.created, true);

        const historyEntry = yield* memory.upsert({
          botId: id,
          category: "operational_history",
          title: "Deploy check 42",
          content: "Verified staging deployment with zero errors.",
          pinned: false,
          tags: ["deploy"],
          source: "bot_run",
        });

        const ftsResult = yield* memory.query({
          botId: id,
          query: 'force" push:* (main)',
        });
        assert.equal(ftsResult.total, 1);
        assert.equal(ftsResult.entries[0]?.id, pinnedEntry.entry.id);

        // FTS5 operator injection like OR is neutralized into a literal word rather than an operator or syntax error.
        const neutralized = yield* memory.query({
          botId: id,
          query: 'force" OR push:*',
        });
        assert.equal(neutralized.total, 0);

        // Strict pin protection: bulkCleanup NEVER archives or deletes pinned entries, even if explicitly listed.
        const archiveCleanup = yield* memory.bulkCleanup({
          botId: id,
          mode: "archive",
          ids: [pinnedEntry.entry.id, historyEntry.entry.id],
          unpinnedOnly: false,
        });
        assert.deepEqual(archiveCleanup.affectedIds, [historyEntry.entry.id]);

        const deleteCleanup = yield* memory.bulkCleanup({
          botId: id,
          mode: "delete",
          ids: [pinnedEntry.entry.id],
          unpinnedOnly: false,
        });
        assert.equal(deleteCleanup.affectedCount, 0);

        // Restore archived entry cleanly.
        const restored = yield* memory.bulkCleanup({
          botId: id,
          mode: "restore",
          ids: [historyEntry.entry.id],
        });
        assert.deepEqual(restored.affectedIds, [historyEntry.entry.id]);

        // Pin toggle & 10 KiB prompt budget prioritizing pinned -> preference -> project_context -> learned_fact -> operational_history.
        const bigBody = "x".repeat(3_500);
        yield* memory.upsert({
          botId: id,
          category: "operational_history",
          title: "Huge operational log 1",
          content: bigBody,
          pinned: false,
        });
        yield* memory.upsert({
          botId: id,
          category: "operational_history",
          title: "Huge operational log 2",
          content: bigBody,
          pinned: false,
        });
        yield* memory.upsert({
          botId: id,
          category: "operational_history",
          title: "Huge operational log 3",
          content: bigBody,
          pinned: false,
        });
        yield* memory.upsert({
          botId: id,
          category: "project_context",
          title: "Architecture invariant",
          content: "Two-tier acyclic DI keeps runtimeLayer clean.",
          pinned: false,
        });

        const section = yield* memory.buildPromptSection(id);
        assert.isNotNull(section);
        assert.isAtMost(
          Buffer.byteLength(section!.text, "utf8"),
          AgyBotStructuredMemoryService.AGY_STRUCTURED_MEMORY_PROMPT_MAX_BYTES,
        );
        const pinnedIdx = section!.text.indexOf("Never force push main");
        const prefIdx = section!.text.indexOf("Concise PR notes");
        const ctxIdx = section!.text.indexOf("Architecture invariant");
        assert.isTrue(pinnedIdx >= 0 && prefIdx > pinnedIdx && ctxIdx > prefIdx);
      }).pipe(Effect.provide(makeCoreLayer()), Effect.scoped),
  );
});

describe("AgyBudgetStore", () => {
  it.effect(
    "tracks daily and per-run budgets, emits warning at threshold, and enforces pre-turn exceed actions",
    () =>
      Effect.gen(function* () {
        const profiles = yield* AgyBotProfileService.AgyBotProfileService;
        const budgets = yield* AgyBudgetStore.AgyBudgetStore;
        const id = botId("budget-1");
        const tid = threadId("budget-1");

        yield* profiles.updateProfile({
          botId: id,
          budget: defaultAgyOperationalBudget({
            maxDailyTokens: 1_000,
            maxTokensPerRun: 500,
            warningThresholdPct: 80,
            onExceed: "stop",
          }),
        });

        const before = yield* budgets.checkPreTurnBudget(id, tid);
        assert.equal(before.allowed, true);
        assert.equal(before.action, "allow");

        yield* budgets.recordRunStarted({ botId: id, runId: runId("r1") });
        const warnSnap = yield* budgets.recordTurnUsage({
          botId: id,
          runId: runId("r1"),
          tokensDelta: 400,
          turnsDelta: 1,
        });
        assert.equal(warnSnap.status, "warning");
        assert.equal(warnSnap.activeRunTokensUsed, 400);
        assert.equal(warnSnap.dailyTokensUsed, 400);

        const exceededRun = yield* budgets.recordTurnUsage({
          botId: id,
          runId: runId("r1"),
          tokensDelta: 200,
          turnsDelta: 1,
        });
        assert.equal(exceededRun.status, "exceeded");
        assert.include(exceededRun.exceededReason ?? "", "Run tokens");

        // Clearing active run resets run counters while preserving daily totals (600 / 1000 -> ok).
        const afterClear = yield* budgets.clearActiveRun(id, runId("r1"));
        assert.equal(afterClear.activeRunId, null);
        assert.equal(afterClear.dailyTokensUsed, 600);
        assert.equal(afterClear.status, "ok");

        // Push daily total over 1000 and confirm pre-turn gate blocks under `stop` and allows under `warn`.
        yield* budgets.recordTurnUsage({
          botId: id,
          runId: runId("r2"),
          tokensDelta: 500,
        });
        yield* budgets.clearActiveRun(id, runId("r2"));

        const blocked = yield* budgets.checkPreTurnBudget(id, tid);
        assert.equal(blocked.allowed, false);
        assert.equal(blocked.action, "stop");

        yield* profiles.updateProfile({
          botId: id,
          budget: defaultAgyOperationalBudget({
            maxDailyTokens: 1_000,
            warningThresholdPct: 80,
            onExceed: "warn",
          }),
        });
        const warnOnly = yield* budgets.checkPreTurnBudget(id, tid);
        assert.equal(warnOnly.allowed, true);
        assert.equal(warnOnly.action, "warn");
      }).pipe(Effect.provide(makeCoreLayer()), Effect.scoped),
  );

  it.effect(
    "enforces per-run limits across concurrent runs and UTC midnight rollover, and unblocks on unpause",
    () =>
      Effect.gen(function* () {
        yield* TestClock.setTime(Date.parse("2026-12-07T23:59:30.000Z"));
        const profiles = yield* AgyBotProfileService.AgyBotProfileService;
        const budgets = yield* AgyBudgetStore.AgyBudgetStore;
        const id = botId("budget-concurrent");
        const tid = threadId("budget-concurrent");

        yield* profiles.updateProfile({
          botId: id,
          budget: defaultAgyOperationalBudget({
            maxTokensPerRun: 1_000,
            maxTurnsPerRun: 2,
            onExceed: "pause_and_ask",
          }),
        });

        // Concurrent interleaved turns on runA and runB must NOT reset each other or inflate dailyRunsCount.
        const rA = runId("conc-a");
        const rB = runId("conc-b");
        const s1 = yield* budgets.recordTurnUsage({
          botId: id,
          runId: rA,
          tokensDelta: 600,
          turnsDelta: 1,
        });
        assert.equal(s1.status, "ok");
        assert.equal(s1.activeRunTokensUsed, 600);
        assert.equal(s1.dailyRunsCount, 1);

        const s2 = yield* budgets.recordTurnUsage({
          botId: id,
          runId: rB,
          tokensDelta: 600,
          turnsDelta: 1,
        });
        assert.equal(s2.status, "ok");
        assert.equal(s2.activeRunTokensUsed, 600);
        assert.equal(s2.dailyRunsCount, 2);

        const s3 = yield* budgets.recordTurnUsage({
          botId: id,
          runId: rA,
          tokensDelta: 600,
          turnsDelta: 1,
        });
        assert.equal(s3.status, "exceeded");
        assert.equal(s3.activeRunTokensUsed, 1_200);
        assert.equal(s3.activeRunTurnsUsed, 2);
        assert.equal(s3.dailyRunsCount, 2);

        const s4 = yield* budgets.recordTurnUsage({
          botId: id,
          runId: rB,
          tokensDelta: 600,
          turnsDelta: 1,
        });
        assert.equal(s4.status, "exceeded");
        assert.equal(s4.activeRunTokensUsed, 1_200);
        assert.equal(s4.dailyRunsCount, 2);

        yield* budgets.clearActiveRun(id, rA);
        yield* budgets.clearActiveRun(id, rB);

        // Run crossing UTC midnight keeps per-run token accumulation intact.
        const rMidnight = runId("midnight-run");
        const beforeMidnight = yield* budgets.recordTurnUsage({
          botId: id,
          runId: rMidnight,
          tokensDelta: 600,
          turnsDelta: 1,
        });
        assert.equal(beforeMidnight.dayKey, "2026-12-07");
        assert.equal(beforeMidnight.status, "ok");

        yield* TestClock.adjust(Duration.seconds(60));
        const afterMidnight = yield* budgets.recordTurnUsage({
          botId: id,
          runId: rMidnight,
          tokensDelta: 600,
          turnsDelta: 1,
        });
        assert.equal(afterMidnight.dayKey, "2026-12-08");
        assert.equal(afterMidnight.activeRunTokensUsed, 1_200);
        assert.equal(afterMidnight.status, "exceeded");
        yield* budgets.clearActiveRun(id, rMidnight);

        // Reversible pause via updateProfile unblocks checkPreTurnBudget.
        yield* profiles.setPaused(id, true);
        assert.equal((yield* budgets.checkPreTurnBudget(id, tid)).allowed, false);
        yield* profiles.updateProfile({ botId: id, paused: false });
        assert.equal((yield* budgets.checkPreTurnBudget(id, tid)).allowed, true);
      }).pipe(Effect.provide(makeCoreLayer()), Effect.scoped),
  );
});

describe("AgyBotStructuredMemoryService bulk cleanup source filter & restore", () => {
  it.effect(
    "filters bulkCleanup by source server-side, supports restore via bulkCleanup and upsert, and avoids dangling surrogates",
    () =>
      Effect.gen(function* () {
        const memory = yield* AgyBotStructuredMemoryService.AgyBotStructuredMemoryService;
        const id = botId("mem-source-cleanup");

        const userMem = yield* memory.upsert({
          botId: id,
          category: "operational_history",
          title: "Manual user note",
          content: "Created directly by the user.",
          source: "user",
        });
        const botRunMem = yield* memory.upsert({
          botId: id,
          category: "operational_history",
          title: "Auto bot note",
          content: "Created during an automated bot run.",
          source: "bot_run",
        });

        // Bulk archive ONLY source="bot_run".
        const archived = yield* memory.bulkCleanup({
          botId: id,
          mode: "archive",
          category: "operational_history",
          source: "bot_run",
        });
        assert.deepEqual(archived.affectedIds, [botRunMem.entry.id]);

        const activeOnly = yield* memory.query({ botId: id, includeArchived: false });
        assert.deepEqual(
          activeOnly.entries.map((e) => e.id),
          [userMem.entry.id],
        );

        // Restore via bulkCleanup(mode: "restore") with source filter.
        const restored = yield* memory.bulkCleanup({
          botId: id,
          mode: "restore",
          source: "bot_run",
        });
        assert.deepEqual(restored.affectedIds, [botRunMem.entry.id]);
        const afterRestore = yield* memory.query({ botId: id, includeArchived: false });
        assert.equal(afterRestore.entries.length, 2);

        // Soft-delete then restore via upsert(id).
        yield* memory.delete({ botId: id, id: botRunMem.entry.id, hardDelete: false });
        const restoredViaUpsert = yield* memory.upsert({
          id: botRunMem.entry.id,
          botId: id,
          category: "operational_history",
          title: "Restored auto bot note",
          content: "Back to active.",
        });
        assert.equal(restoredViaUpsert.entry.archivedAt, null);

        // Surrogate-pair truncation safety under 10 KiB cap.
        const emojiText = "🚀".repeat(4_000);
        yield* memory.upsert({
          botId: id,
          category: "learned_fact",
          title: "Emoji stress",
          content: emojiText,
          pinned: true,
        });
        const section = yield* memory.buildPromptSection(id);
        assert.isNotNull(section);
        const sectionText = section!.text;
        for (let i = 0; i < sectionText.length; i += 1) {
          const code = sectionText.charCodeAt(i);
          if (code >= 0xd800 && code <= 0xdbff) {
            const next = sectionText.charCodeAt(i + 1);
            assert.isTrue(next >= 0xdc00 && next <= 0xdfff);
            i += 1;
          }
        }
      }).pipe(Effect.provide(makeCoreLayer()), Effect.scoped),
  );
});

describe("AgyBotArchetypeService & Cross-DB lifecycle cleanup", () => {
  it.effect(
    "serves all 6 archetypes, hatches atomically with rollback on failure, and reconciles archive/unarchive/delete",
    () =>
      Effect.gen(function* () {
        const storedBotsRef = yield* Ref.make<Map<BotId, BotRecord>>(new Map());
        const savedPlaybooksRef = yield* Ref.make<
          Array<{ readonly botId: BotId; readonly slug: string }>
        >([]);
        const failPlaybookSaveRef = yield* Ref.make(false);
        const botChanges = yield* PubSub.unbounded<void>();

        const mockBotServiceLayer = Layer.mock(BotService.BotService)({
          create: (input) =>
            Effect.gen(function* () {
              const id = botId(`hatched-${(yield* Ref.get(storedBotsRef)).size + 1}`);
              const handle = BotHandle.make(
                (input.handle ?? input.name)
                  .toLowerCase()
                  .replace(/[^a-z0-9]+/gu, "-")
                  .replace(/^-+|-+$/gu, "") || "bot",
              );
              const record: BotRecord = {
                id,
                name: input.name,
                handle,
                ...(input.title ? { title: input.title } : {}),
                ...(input.description ? { description: input.description } : {}),
                rolePrompt: input.rolePrompt ?? "",
                identityHash: "a".repeat(64),
                avatar: input.avatar ?? { kind: "monogram", value: "B", color: "#2563eb" },
                ...(input.bee === undefined ? {} : { bee: input.bee }),
                preferredModelSelection: input.preferredModelSelection ?? null,
                defaultRuntimeMode: input.defaultRuntimeMode ?? null,
                assignedProjectIds: input.assignedProjectIds ?? [],
                skillNames: input.skillNames ?? [],
                connectedAppIds: input.connectedAppIds ?? [],
                browserProfileId: input.browserProfileId ?? null,
                mainThreadId: input.mainThreadId ?? null,
                memoryRoot: `/tmp/${id}`,
                createdAt: NOW,
                updatedAt: NOW,
                archivedAt: null,
              };
              yield* Ref.update(storedBotsRef, (map) => new Map(map).set(id, record));
              yield* PubSub.publish(botChanges, undefined);
              return record;
            }),
          delete: ({ id }) =>
            Effect.gen(function* () {
              const existed = yield* Ref.modify(storedBotsRef, (map) => {
                const had = map.has(id);
                const next = new Map(map);
                next.delete(id);
                return [had, next] as const;
              });
              yield* PubSub.publish(botChanges, undefined);
              return existed;
            }),
          list: (input) =>
            Ref.get(storedBotsRef).pipe(
              Effect.map((map) =>
                [...map.values()].filter(
                  (record) => input?.includeArchived === true || record.archivedAt === null,
                ),
              ),
            ),
          subscribeBotChanges: PubSub.subscribe(botChanges),
        });

        const mockBotMemoryLayer = Layer.mock(BotMemoryService.BotMemoryService)({
          savePlaybook: (bot, input) =>
            Effect.gen(function* () {
              if (yield* Ref.get(failPlaybookSaveRef)) {
                return yield* new BotMemoryService.BotMemoryIoError({
                  operation: "savePlaybook",
                  relativePath: `playbooks/${input.slug}.md`,
                  cause: new Error("simulated disk failure"),
                });
              }
              yield* Ref.update(savedPlaybooksRef, (list) => [
                ...list,
                { botId: bot.id, slug: input.slug },
              ]);
              return {
                id: `${bot.id}:${input.slug}` as never,
                slug: input.slug,
                title: input.title,
                description: input.description ?? null,
                relativePath: `playbooks/${input.slug}.md`,
                content: input.content,
                updatedAt: NOW,
              };
            }),
        });

        const coreLayer = makeCoreLayer();
        const testLayer = AgyBotArchetypeService.layer.pipe(
          Layer.provideMerge(coreLayer),
          Layer.provideMerge(mockBotServiceLayer),
          Layer.provideMerge(mockBotMemoryLayer),
        );

        yield* Effect.gen(function* () {
          const archetypes = yield* AgyBotArchetypeService.AgyBotArchetypeService;
          const agyDb = yield* AgyDatabase.AgyDatabase;
          const botService = yield* BotService.BotService;
          const memory = yield* AgyBotStructuredMemoryService.AgyBotStructuredMemoryService;

          const catalog = yield* archetypes.list();
          assert.deepEqual(
            catalog.map((item) => item.id),
            [...AGY_BOT_ARCHETYPE_IDS],
          );
          assert.isTrue(
            catalog.every(
              (item) =>
                item.starterMemories.length > 0 &&
                item.starterPlaybooks.length > 0 &&
                item.starterTriggerDrafts.length > 0 &&
                item.starterTriggerDrafts.every((d) => d.enabledByDefault === false),
            ),
          );

          // Atomic hatch with starter triggers enabled.
          const hatched = yield* archetypes.hatch({
            archetypeId: "engineer",
            name: "Ada Engenheira",
            enableStarterTriggers: true,
          });
          assert.equal(hatched.profile.archetypeId, "engineer");
          assert.isAbove(hatched.seededMemoryCount, 0);
          assert.isAbove(hatched.seededPlaybookSlugs.length, 0);
          assert.isAbove(hatched.seededTriggerCount, 0);

          const seededMem = yield* memory.query({ botId: hatched.bot.id });
          assert.equal(seededMem.total, hatched.seededMemoryCount);
          assert.isTrue(seededMem.entries.every((e) => e.source === "archetype"));

          const triggerRows = yield* agyDb.sql<{
            readonly enabled: number;
            readonly paused_by_archive: number;
            readonly config_json: string;
          }>`
          SELECT enabled, paused_by_archive, config_json FROM agy_bot_triggers WHERE bot_id = ${hatched.bot.id}
        `;
          assert.equal(triggerRows[0]?.enabled, 1);

          // E2E-B1 & E2E-B2 regression: hatched playbook versions & trigger configs must strictly decode/encode.
          const pbRows = yield* agyDb.sql<{ readonly created_by: string }>`
          SELECT created_by FROM agy_playbook_versions WHERE bot_id = ${hatched.bot.id}
        `;
          assert.isAbove(pbRows.length, 0);
          for (const row of pbRows) {
            const createdBy = yield* decodePlaybookCreatedBy(row.created_by);
            assert.equal(createdBy, "bot");
          }
          for (const row of triggerRows) {
            const parsed = yield* decodeTriggerConfig(JSON.parse(row.config_json));
            const encoded = yield* encodeTriggerConfig(parsed);
            assert.isDefined(encoded);
          }

          // Cross-DB lifecycle reconcile: archive pauses triggers, unarchive restores, delete wipes agy data.
          const archivedRef = yield* Ref.make<Map<BotId, boolean>>(new Map());
          yield* AgyLayers.reconcileBotLifecycle(botService, agyDb, archivedRef);

          yield* Ref.update(storedBotsRef, (map) => {
            const next = new Map(map);
            next.set(hatched.bot.id, { ...hatched.bot, archivedAt: NOW });
            return next;
          });
          yield* AgyLayers.reconcileBotLifecycle(botService, agyDb, archivedRef);
          const afterArchive = yield* agyDb.sql<{
            readonly enabled: number;
            readonly paused_by_archive: number;
          }>`
          SELECT enabled, paused_by_archive FROM agy_bot_triggers WHERE bot_id = ${hatched.bot.id}
        `;
          assert.equal(afterArchive[0]?.enabled, 0);
          assert.equal(afterArchive[0]?.paused_by_archive, 1);

          yield* Ref.update(storedBotsRef, (map) => {
            const next = new Map(map);
            next.set(hatched.bot.id, { ...hatched.bot, archivedAt: null });
            return next;
          });
          yield* AgyLayers.reconcileBotLifecycle(botService, agyDb, archivedRef);
          const afterUnarchive = yield* agyDb.sql<{
            readonly enabled: number;
            readonly paused_by_archive: number;
          }>`
          SELECT enabled, paused_by_archive FROM agy_bot_triggers WHERE bot_id = ${hatched.bot.id}
        `;
          assert.equal(afterUnarchive[0]?.enabled, 1);
          assert.equal(afterUnarchive[0]?.paused_by_archive, 0);

          yield* botService.delete({ id: hatched.bot.id });
          yield* AgyLayers.reconcileBotLifecycle(botService, agyDb, archivedRef);
          const remainingProfiles = yield* agyDb.sql<{ readonly bot_id: string }>`
          SELECT bot_id FROM agy_bot_profiles WHERE bot_id = ${hatched.bot.id}
        `;
          assert.equal(remainingProfiles.length, 0);

          // Atomic rollback when playbook seeding fails: zero leftover bot or agy rows.
          yield* Ref.set(failPlaybookSaveRef, true);
          const failedHatch = yield* Effect.exit(
            archetypes.hatch({ archetypeId: "operations", name: "Ops Rollback" }),
          );
          assert.isTrue(Exit.isFailure(failedHatch));
          assert.equal((yield* Ref.get(storedBotsRef)).size, 0);
          const leftoverMem = yield* agyDb.sql<{ readonly id: string }>`
          SELECT id FROM agy_bot_memory_entries
        `;
          assert.equal(leftoverMem.length, 0);
        }).pipe(Effect.provide(testLayer), Effect.scoped);
      }),
  );

  it.effect(
    "skips lifecycle reconciliation on transient bots.list() failure without wiping agy.sqlite and clears cooldowns on real deletion",
    () =>
      Effect.gen(function* () {
        const idA = botId("transient-a");
        const idB = botId("transient-b");
        const botsRef = yield* Ref.make<Array<BotRecord>>([
          {
            id: idA,
            name: "Bot A",
            handle: BotHandle.make("bota"),
            title: "Bot A",
            description: "",
            rolePrompt: "Role A",
            identityHash: "a".repeat(64),
            avatar: { kind: "emoji", value: "🐝", color: "amber" },
            bee: { archetype: "worker" },
            preferredModelSelection: null,
            defaultRuntimeMode: "full-access",
            assignedProjectIds: [],
            skillNames: [],
            connectedAppIds: [],
            connectedAppScopes: {},
            browserProfileId: null,
            canCreateBots: false,
            mainThreadId: null,
            memoryRoot: "/tmp/bota",
            createdAt: NOW,
            updatedAt: NOW,
            archivedAt: null,
          },
          {
            id: idB,
            name: "Bot B",
            handle: BotHandle.make("botb"),
            title: "Bot B",
            description: "",
            rolePrompt: "Role B",
            identityHash: "b".repeat(64),
            avatar: { kind: "emoji", value: "🐝", color: "amber" },
            bee: { archetype: "worker" },
            preferredModelSelection: null,
            defaultRuntimeMode: "full-access",
            assignedProjectIds: [],
            skillNames: [],
            connectedAppIds: [],
            connectedAppScopes: {},
            browserProfileId: null,
            canCreateBots: false,
            mainThreadId: null,
            memoryRoot: "/tmp/botb",
            createdAt: NOW,
            updatedAt: NOW,
            archivedAt: null,
          },
        ]);
        const failListRef = yield* Ref.make(false);

        const mockBots = BotService.BotService.of({
          list: () =>
            Ref.get(failListRef).pipe(
              Effect.flatMap((shouldFail) =>
                shouldFail
                  ? Effect.fail(
                      new BotService.BotServiceError({
                        operation: "bots.list",
                        cause: new Error("SQLITE_BUSY"),
                      }),
                    )
                  : Ref.get(botsRef),
              ),
            ),
        } as unknown as BotService.BotService["Service"]);

        yield* Effect.gen(function* () {
          const agyDb = yield* AgyDatabase.AgyDatabase;
          const profiles = yield* AgyBotProfileService.AgyBotProfileService;
          const memory = yield* AgyBotStructuredMemoryService.AgyBotStructuredMemoryService;
          const archivedRef = yield* Ref.make<Map<BotId, boolean>>(new Map());

          yield* profiles.updateProfile({ botId: idA, autoFailoverEnabled: true });
          yield* profiles.updateProfile({ botId: idB, autoFailoverEnabled: true });
          yield* profiles.recordModelCooldown(idB, primaryModel, 120);
          yield* memory.upsert({
            botId: idA,
            category: "learned_fact",
            title: "Keep safe",
            content: "Must survive transient bots.list error.",
            pinned: true,
          });

          // Healthy initial reconcile.
          yield* AgyLayers.reconcileBotLifecycle(mockBots, agyDb, archivedRef, profiles);

          // Transient SQLITE_BUSY on bots.list MUST NOT wipe agy.sqlite!
          yield* Ref.set(failListRef, true);
          yield* AgyLayers.reconcileBotLifecycle(mockBots, agyDb, archivedRef, profiles);

          const profilesAfterError = yield* agyDb.sql<{ readonly bot_id: string }>`
            SELECT bot_id FROM agy_bot_profiles ORDER BY bot_id
          `;
          assert.deepEqual(
            profilesAfterError.map((r) => r.bot_id),
            [idA, idB],
          );
          const memoriesAfterError = yield* memory.query({ botId: idA });
          assert.equal(memoriesAfterError.entries.length, 1);

          // Real deletion removes only idB and clears its in-memory model cooldowns.
          yield* Ref.set(failListRef, false);
          yield* Ref.update(botsRef, (list) => list.filter((b) => b.id !== idB));
          yield* AgyLayers.reconcileBotLifecycle(mockBots, agyDb, archivedRef, profiles);

          const profilesAfterDelete = yield* agyDb.sql<{ readonly bot_id: string }>`
            SELECT bot_id FROM agy_bot_profiles ORDER BY bot_id
          `;
          assert.deepEqual(
            profilesAfterDelete.map((r) => r.bot_id),
            [idA],
          );
          assert.equal(yield* profiles.isModelInCooldown(idB, primaryModel), false);
        }).pipe(Effect.provide(makeCoreLayer()), Effect.scoped);
      }),
  );
});
