import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { describe, expect, it } from "@effect/vitest";
import {
  AgyPlaybookRollbackResult,
  AgyPlaybookSaveVersionResult,
  AgyPlaybookVersionsListResult,
  BotHandle,
  BotId,
  type AgyWorkflowStep,
  type BotRecord,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";

import * as BotMemoryService from "../../bots/BotMemoryService.ts";
import * as BotStore from "../../bots/BotStore.ts";
import * as AgyDatabase from "../AgyDatabase.ts";
import * as AgyPlaybookVersionService from "./AgyPlaybookVersionService.ts";

const NOW = "2026-12-07T06:00:00.000Z";
const BOT_ID = BotId.make("bot:pb-test");

const makeTestLayer = (memoryRoot: string) => {
  const bot: BotRecord = {
    id: BOT_ID,
    name: "Ops Bot",
    handle: BotHandle.make("ops"),
    rolePrompt: "Operations assistant",
    identityHash: "a".repeat(64),
    avatar: { kind: "monogram", value: "OB", color: "#2563eb" },
    preferredModelSelection: null,
    defaultRuntimeMode: "auto",
    assignedProjectIds: [],
    skillNames: [],
    connectedAppIds: [],
    browserProfileId: null,
    mainThreadId: null,
    memoryRoot,
    createdAt: NOW,
    updatedAt: NOW,
    archivedAt: null,
  };

  const botStoreLayer = Layer.succeed(BotStore.BotStore, {
    getBot: (id: BotId) => Effect.succeed(id === BOT_ID ? bot : null),
  } as unknown as BotStore.BotStore["Service"]);

  const dbLayer = AgyDatabase.layerMemory.pipe(Layer.provide(NodeServices.layer));
  const memoryLayer = BotMemoryService.layer.pipe(
    Layer.provide(Layer.merge(NodeServices.layer, NodeCrypto.layer)),
  );

  return AgyPlaybookVersionService.layer.pipe(
    Layer.provideMerge(Layer.mergeAll(dbLayer, botStoreLayer, memoryLayer, NodeCrypto.layer)),
  );
};

describe("AgyPlaybookVersionService", () => {
  it.effect(
    "seeds v1 from existing R3 playbook, saves versions with R3 write-through, and rolls back",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const tmpDir = yield* fs.makeTempDirectoryScoped({ prefix: "agy-pbv-" });
        const testLayer = makeTestLayer(tmpDir);

        yield* Effect.gen(function* () {
          const memory = yield* BotMemoryService.BotMemoryService;
          const botStore = yield* BotStore.BotStore;
          const service = yield* AgyPlaybookVersionService.AgyPlaybookVersionService;
          const bot = (yield* botStore.getBot(BOT_ID))!;

          // Seed an initial R3 playbook on disk without any rows in agy_playbook_versions.
          yield* memory.savePlaybook(bot, {
            slug: "deploy-check",
            title: "Deploy Checklist",
            description: "Pre-flight verification",
            content: "1. Run tests\n2. Check staging",
          });

          const initial = yield* service.versions({ botId: BOT_ID, playbookSlug: "deploy-check" });
          expect(initial.latestVersion).toBe(1);
          expect(initial.versions).toHaveLength(1);
          expect(initial.versions[0]?.content).toContain("Check staging");

          // Save v2 and confirm write-through to R3 BotMemoryService disk file.
          const savedV2 = yield* service.saveVersion({
            botId: BOT_ID,
            playbookSlug: "deploy-check",
            title: "Deploy Checklist v2",
            description: "Updated checklist",
            content: "1. Run tests\n2. Verify canary\n3. Tag release",
            changeNote: "Add canary verification",
            createdBy: "user",
          });
          expect(savedV2.version.version).toBe(2);

          const r3AfterV2 = (yield* memory.listPlaybooks(bot)).find(
            (p) => p.slug === "deploy-check",
          );
          expect(r3AfterV2?.title).toBe("Deploy Checklist v2");
          expect(r3AfterV2?.content).toContain("Verify canary");

          // Rollback to v1 creates monotonic v3 AND writes v1 content back to R3 file!
          const rolled = yield* service.rollback({
            botId: BOT_ID,
            playbookSlug: "deploy-check",
            targetVersion: 1,
          });
          expect(rolled.rolledBackFromVersion).toBe(2);
          expect(rolled.version.version).toBe(3);
          expect(rolled.version.content).toContain("Check staging");

          const r3AfterRollback = (yield* memory.listPlaybooks(bot)).find(
            (p) => p.slug === "deploy-check",
          );
          expect(r3AfterRollback?.content).toContain("Check staging");
          expect(r3AfterRollback?.content).not.toContain("Verify canary");

          // updateSteps persists structured AgyWorkflowStep[] AND renders clean markdown to R3.
          const steps: ReadonlyArray<AgyWorkflowStep> = [
            {
              stepId: "s1",
              enabled: true,
              label: "Open dashboard",
              action: "navigate",
              url: "https://example.test/{{env}}",
              timestamp: NOW,
            },
            {
              stepId: "s2",
              enabled: true,
              label: "Enter release tag",
              action: "input",
              url: "https://example.test/{{env}}",
              timestamp: NOW,
              dataTestId: "release-input",
              parameterName: "releaseTag",
              value: "v1.0.0",
              waitAfterMs: 250,
            },
          ];
          const updated = yield* service.updateSteps({
            botId: BOT_ID,
            playbookSlug: "deploy-check",
            steps,
            title: "Deploy Automation",
          });
          expect(updated.version.version).toBe(4);
          expect(updated.version.steps).toHaveLength(2);
          expect(updated.version.steps?.[1]?.parameterName).toBe("releaseTag");

          const r3AfterSteps = (yield* memory.listPlaybooks(bot)).find(
            (p) => p.slug === "deploy-check",
          );
          expect(r3AfterSteps?.title).toBe("Deploy Automation");
          expect(r3AfterSteps?.content).toContain("{{releaseTag}}");
          expect(r3AfterSteps?.content).toContain('data-testid="release-input"');

          // Saving a markdown-only edit (steps omitted) must preserve existing structured steps.
          const markdownOnly = yield* service.saveVersion({
            botId: BOT_ID,
            playbookSlug: "deploy-check",
            title: "Deploy Automation",
            content: "# Deploy Automation\nUpdated prose notes.",
            changeNote: "Docs tweak",
          });
          expect(markdownOnly.version.version).toBe(5);
          expect(markdownOnly.version.steps).toHaveLength(2);
          expect(markdownOnly.version.steps?.[1]?.parameterName).toBe("releaseTag");

          // Explicitly passing steps: null clears stored steps.
          const clearedSteps = yield* service.saveVersion({
            botId: BOT_ID,
            playbookSlug: "deploy-check",
            title: "Deploy Automation",
            content: "# Deploy Automation\nManual only.",
            steps: null,
          });
          expect(clearedSteps.version.version).toBe(6);
          expect(clearedSteps.version.steps).toBeNull();

          // E2E-B1 regression: RPC response schemas MUST encode snapshots, rollbacks,
          // and legacy SQLite rows containing invalid created_by values like 'archetype'/'system'.
          const db = yield* AgyDatabase.AgyDatabase;
          yield* db.sql`
            INSERT INTO agy_playbook_versions (
              id, bot_id, playbook_slug, version, title, description, content,
              steps_json, change_note, created_by, created_at
            ) VALUES (
              'pbv:legacy-archetype', ${BOT_ID}, 'legacy-playbook', 1,
              'Legacy Archetype Playbook', NULL, '# Legacy',
              NULL, 'Seeded from archetype', 'archetype', ${NOW}
            ), (
              'pbv:legacy-system', ${BOT_ID}, 'legacy-playbook', 2,
              'Legacy System Playbook', NULL, '# Legacy v2',
              NULL, 'Legacy sync', 'system', ${NOW}
            )
          `;

          const encodeList = Schema.encodeEffect(AgyPlaybookVersionsListResult);
          const encodeSave = Schema.encodeEffect(AgyPlaybookSaveVersionResult);
          const encodeRollback = Schema.encodeEffect(AgyPlaybookRollbackResult);

          expect(yield* encodeSave(savedV2)).toBeDefined();
          expect(yield* encodeRollback(rolled)).toBeDefined();

          const deployList = yield* service.versions({
            botId: BOT_ID,
            playbookSlug: "deploy-check",
          });
          expect(yield* encodeList(deployList)).toBeDefined();

          const legacyList = yield* service.versions({
            botId: BOT_ID,
            playbookSlug: "legacy-playbook",
          });
          expect(legacyList.versions).toHaveLength(2);
          expect(legacyList.versions.every((v) => v.createdBy === "bot")).toBe(true);
          expect(yield* encodeList(legacyList)).toBeDefined();

          // CHAL-NB3 regression: corrupt steps_json entries are filtered out and oversized titles
          // are clamped to 160 chars so RPC encoding never throws SchemaError.
          const overlongTitle = `Oversized Playbook Title ${"X".repeat(220)}`;
          const validStep: AgyWorkflowStep = {
            stepId: "step-valid-1",
            action: "navigate",
            url: "https://example.com/status",
            timestamp: NOW,
            enabled: true,
            label: "Open status page",
          };
          yield* db.sql`
            INSERT INTO agy_playbook_versions (
              id, bot_id, playbook_slug, version, title, description, content,
              steps_json, change_note, created_by, created_at
            ) VALUES (
              'pbv:corrupt-steps', ${BOT_ID}, 'corrupt-steps-playbook', 1,
              ${overlongTitle}, NULL, '# Corrupt steps',
              ${JSON.stringify([{ bad: true }, validStep, "not-an-object"])},
              NULL, 'bot', ${NOW}
            )
          `;
          const corruptList = yield* service.versions({
            botId: BOT_ID,
            playbookSlug: "corrupt-steps-playbook",
          });
          expect(corruptList.versions).toHaveLength(1);
          expect(corruptList.versions[0]?.title.length).toBe(160);
          expect(corruptList.versions[0]?.steps).toEqual([validStep]);
          expect(yield* encodeList(corruptList)).toBeDefined();
        }).pipe(Effect.provide(testLayer));
      }).pipe(Effect.provide(NodeServices.layer)),
  );
});
