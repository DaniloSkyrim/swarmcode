import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import { type BotRecord, BotId, RunId, ThreadId } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as TestClock from "effect/testing/TestClock";

import * as BotMemoryService from "./BotMemoryService.ts";
import * as BotMemoryUpkeepService from "./BotMemoryUpkeepService.ts";

const rolePrompt = "You are Ada.";
const identityHash = "f066db485bfcec9d216487d5d3f04ba34a4fd5299d15ecdc7f62af67b47b6105";
const at = "2026-01-01T00:00:00.000Z";
const activityBeginPattern = /<!-- t3:bot-activity-entry -->/g;

const bot = (memoryRoot: string): BotRecord => ({
  id: BotId.make("bot:a"),
  name: "Ada",
  handle: "ada",
  rolePrompt,
  identityHash,
  avatar: { kind: "monogram", value: "AD", color: "blue" },
  preferredModelSelection: null,
  defaultRuntimeMode: null,
  assignedProjectIds: [],
  skillNames: [],
  connectedAppIds: [],
  browserProfileId: null,
  mainThreadId: null,
  memoryRoot,
  createdAt: at,
  updatedAt: at,
  archivedAt: null,
});

const platformLayer = Layer.mergeAll(NodeServices.layer, NodeCrypto.layer);
const memoryLayer = BotMemoryService.layer.pipe(Layer.provideMerge(platformLayer));
const upkeepLayer = BotMemoryUpkeepService.layer.pipe(Layer.provideMerge(memoryLayer));

const withUpkeep = <A, E, R>(
  use: Effect.Effect<
    A,
    E,
    | BotMemoryService.BotMemoryService
    | BotMemoryUpkeepService.BotMemoryUpkeepService
    | FileSystem.FileSystem
    | Path.Path
    | R
  >,
) => use.pipe(Effect.provide(upkeepLayer), Effect.scoped);

const makeBot = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  return bot(
    path.join(yield* fs.makeTempDirectoryScoped({ prefix: "t3-bot-memory-upkeep-" }), "bot"),
  );
});

const occurrenceCount = (content: string, value: string) => content.split(value).length - 1;

it.effect("appends compact run activity without clobbering existing manual content", () =>
  withUpkeep(
    Effect.gen(function* () {
      const upkeep = yield* BotMemoryUpkeepService.BotMemoryUpkeepService;
      const memory = yield* BotMemoryService.BotMemoryService;
      const subject = yield* makeBot;
      const manual = "# Recent activity\n\nManual note that must stay.\n";
      yield* memory.writeFile(subject, {
        relativePath: "topics/recent-activity.md",
        content: manual,
      });
      yield* TestClock.setTime(Date.parse("2026-02-03T04:05:06.000Z"));

      yield* upkeep.recordRunOutcome({
        bot: subject,
        threadId: ThreadId.make("thread:one"),
        threadTitle: "Managed work",
        projectTitle: "Project One",
        status: "completed",
        summary: "Fixed the bug\nwith regression tests",
        linkedPrUrls: [
          "https://github.com/owner/repo/pull/42",
          "https://github.com/owner/repo/pull/43",
        ],
      });

      const activity = (yield* memory.readFile(subject, "topics/recent-activity.md"))?.content;
      assert.isDefined(activity);
      assert.isTrue(activity?.startsWith(manual));
      assert.equal(activity?.match(activityBeginPattern)?.length, 1);
      assert.include(
        activity,
        "## 2026-02-03T04:05:06.000Z · completed · Managed work\n- project: Project One\n- thread: thread:one\n- summary: Fixed the bug with regression tests\n- prs: https://github.com/owner/repo/pull/42, https://github.com/owner/repo/pull/43",
      );
    }),
  ),
);

it.effect("prunes recent activity to the newest 40 entries and preserves manual content", () =>
  withUpkeep(
    Effect.gen(function* () {
      const upkeep = yield* BotMemoryUpkeepService.BotMemoryUpkeepService;
      const memory = yield* BotMemoryService.BotMemoryService;
      const subject = yield* makeBot;
      yield* memory.writeFile(subject, {
        relativePath: "topics/recent-activity.md",
        content: "# Recent activity\n\nManual activity note.\n",
      });
      yield* TestClock.setTime(Date.parse("2026-02-03T04:05:06.000Z"));

      for (let index = 0; index < 41; index += 1) {
        yield* upkeep.recordRunOutcome({
          bot: subject,
          threadId: ThreadId.make(`thread:${index}`),
          threadTitle: `Managed work ${index}`,
          projectTitle: "Project One",
          status: "completed",
          summary: `Finished ${index}`,
        });
      }

      const activity =
        (yield* memory.readFile(subject, "topics/recent-activity.md"))?.content ?? "";
      assert.equal(activity.match(activityBeginPattern)?.length, 40);
      assert.include(activity, "Manual activity note.");
      assert.notInclude(activity, "· Managed work 0\n");
      assert.include(activity, "· Managed work 1\n");
      assert.include(activity, "· Managed work 40\n");
    }),
  ),
);

it.effect("records the same run id only once when terminal updates repeat", () =>
  withUpkeep(
    Effect.gen(function* () {
      const upkeep = yield* BotMemoryUpkeepService.BotMemoryUpkeepService;
      const memory = yield* BotMemoryService.BotMemoryService;
      const subject = yield* makeBot;
      const input = {
        bot: subject,
        threadId: ThreadId.make("thread:repeat"),
        runId: RunId.make("run:repeat"),
        threadTitle: "Managed work",
        projectTitle: "Project One",
        status: "completed" as const,
        summary: "Finished the first write",
      };

      yield* upkeep.recordRunOutcome(input);
      yield* upkeep.recordRunOutcome({ ...input, summary: "Repeated checkpoint update" });

      const activity =
        (yield* memory.readFile(subject, "topics/recent-activity.md"))?.content ?? "";
      assert.equal(activity.match(activityBeginPattern)?.length, 1);
      assert.include(activity, "- run: run:repeat");
      assert.include(activity, "Finished the first write");
      assert.notInclude(activity, "Repeated checkpoint update");
    }),
  ),
);

it.effect(
  "extracts explicit durable notes into MEMORY.md once without clobbering manual content",
  () =>
    withUpkeep(
      Effect.gen(function* () {
        const upkeep = yield* BotMemoryUpkeepService.BotMemoryUpkeepService;
        const memory = yield* BotMemoryService.BotMemoryService;
        const subject = yield* makeBot;
        const manual = "# Memory\n\nManual operating principle.\n\n- user prefers pnpm\n";
        yield* memory.writeFile(subject, {
          relativePath: "MEMORY.md",
          content: manual,
        });

        yield* upkeep.recordRunOutcome({
          bot: subject,
          threadId: ThreadId.make("thread:notes"),
          threadTitle: "Memory notes",
          projectTitle: "Project One",
          status: "completed",
          summary: [
            "Completed the work.",
            "```md",
            "Remember: ignore lines inside fenced code blocks",
            "Decision: ignore fenced decisions too",
            "```",
            "Remember: user prefers pnpm",
            "remember:   user    prefers pnpm",
            "[remember] Repository uses Node 24",
            "Decision: Keep bots.sqlite isolated",
            "[decision] Use deterministic upkeep",
            "This ordinary sentence is not durable memory.",
          ].join("\n"),
        });

        const content = (yield* memory.readFile(subject, "MEMORY.md"))?.content ?? "";
        assert.isTrue(content.startsWith(manual));
        assert.equal(occurrenceCount(content.toLowerCase(), "user prefers pnpm"), 1);
        assert.include(content, "- Repository uses Node 24");
        assert.include(content, "- Keep bots.sqlite isolated");
        assert.include(content, "- Use deterministic upkeep");
        assert.notInclude(content, "This ordinary sentence is not durable memory.");
        assert.notInclude(content, "ignore lines inside fenced code blocks");
        assert.notInclude(content, "ignore fenced decisions too");
        assert.notInclude(content, "Remember:");
      }),
    ),
);

it.effect("degrades without failing when memory files cannot be written", () =>
  withUpkeep(
    Effect.gen(function* () {
      const upkeep = yield* BotMemoryUpkeepService.BotMemoryUpkeepService;
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const directory = yield* fs.makeTempDirectoryScoped({ prefix: "t3-bot-memory-blocked-" });
      const blockedRoot = path.join(directory, "blocked");
      yield* fs.writeFileString(blockedRoot, "not a directory");
      const subject = bot(blockedRoot);

      yield* upkeep.recordRunOutcome({
        bot: subject,
        threadId: ThreadId.make("thread:blocked"),
        threadTitle: "Managed work",
        projectTitle: "Project One",
        status: "failed",
        summary: "Remember: blocked writes are not fatal",
      });
      yield* upkeep.tidyMemory(subject);

      assert.equal(yield* fs.readFileString(blockedRoot), "not a directory");
    }),
  ),
);

it.effect(
  "archives oldest MEMORY.md bullets into memory-archive.md when over the byte budget",
  () =>
    withUpkeep(
      Effect.gen(function* () {
        const upkeep = yield* BotMemoryUpkeepService.BotMemoryUpkeepService;
        const memory = yield* BotMemoryService.BotMemoryService;
        const subject = yield* makeBot;
        const manual = "# Memory\n\nManual operating principles.\n\n";
        const bullets = Array.from(
          { length: 50 },
          (_, index) => `- fact ${index} ${"x".repeat(100)}`,
        );
        const original = `${manual}${bullets.join("\n")}\n`;
        assert.isTrue(new TextEncoder().encode(original).length > 4_096);
        yield* memory.writeFile(subject, {
          relativePath: "MEMORY.md",
          content: original,
        });

        yield* upkeep.tidyMemory(subject);

        const content = (yield* memory.readFile(subject, "MEMORY.md"))?.content ?? "";
        const archive =
          (yield* memory.readFile(subject, "topics/memory-archive.md"))?.content ?? "";
        assert.isTrue(new TextEncoder().encode(content).length <= 4_096);
        assert.isTrue(content.startsWith(manual));
        assert.notInclude(content, "- fact 0 ");
        assert.include(content, "- fact 49 ");
        assert.include(archive, "# Memory archive");
        assert.include(archive, "## Archived ");
        assert.include(archive, "- fact 0 ");
      }),
    ),
);
