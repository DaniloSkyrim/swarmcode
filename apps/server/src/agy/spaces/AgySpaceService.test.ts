import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { describe, expect, it } from "@effect/vitest";
import { BotId, ProjectId, SpaceId } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";

import * as ServerConfig from "../../config.ts";
import * as AgyDatabase from "../AgyDatabase.ts";
import * as AgySpaceService from "./AgySpaceService.ts";

const BOT_A = BotId.make("bot:space-a");
const BOT_B = BotId.make("bot:space-b");
const PROJ_1 = ProjectId.make("proj:space-1");

const makeSpaceLayer = (stateDir: string) =>
  AgySpaceService.layer.pipe(
    Layer.provideMerge(AgyDatabase.layerMemory.pipe(Layer.provide(NodeServices.layer))),
    Layer.provideMerge(
      Layer.succeed(ServerConfig.ServerConfig, {
        stateDir,
      } as ServerConfig.ServerConfig["Service"]),
    ),
    Layer.provideMerge(NodeServices.layer),
    Layer.provideMerge(NodeCrypto.layer),
  );

describe("AgySpaceService", () => {
  it.effect(
    "manages space CRUD, membership, atomic artifacts, sha256 concurrency, archive/delete, and prompt section",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const tmpDir = yield* fs.makeTempDirectoryScoped({ prefix: "agy-spaces-" });

        yield* Effect.gen(function* () {
          const spaces = yield* AgySpaceService.AgySpaceService;

          const created = yield* spaces.upsert({
            id: SpaceId.make("space:release-war-room"),
            name: "Release War Room",
            description: "Shared coordination for v2 launch",
            projectIds: [PROJ_1],
            memberBotIds: [BOT_A, BOT_B],
            sharedContext: "Freeze merges on Fridays after 16:00 UTC.",
          });
          expect(created.created).toBe(true);
          expect(created.space.memberBotIds).toEqual([BOT_A, BOT_B]);
          expect(yield* spaces.isBotMember(created.space.id, BOT_A)).toBe(true);
          expect(yield* spaces.isBotMember(created.space.id, BotId.make("bot:outsider"))).toBe(
            false,
          );

          // Write artifact & verify sha256 + byte length + read back.
          const written = yield* spaces.writeArtifact({
            spaceId: created.space.id,
            relativePath: "notes/plan.md",
            title: "Launch Plan",
            content: "# Launch\nShip it!",
            createdByBotId: BOT_A,
          });
          expect(written.created).toBe(true);
          expect(written.artifact.sha256).toMatch(/^[0-9a-f]{64}$/);
          expect(written.artifact.sizeBytes).toBe(Buffer.byteLength("# Launch\nShip it!", "utf8"));
          expect(written.artifact.mimeType).toBe("text/markdown");

          const read = yield* spaces.readArtifact({
            spaceId: created.space.id,
            relativePath: "notes/plan.md",
          });
          expect(read.content).toBe("# Launch\nShip it!");
          expect(read.artifact.sha256).toBe(written.artifact.sha256);

          // Optimistic lock mismatch fails with AgySpaceConflictError.
          const conflict = yield* Effect.result(
            spaces.writeArtifact({
              spaceId: created.space.id,
              relativePath: "notes/plan.md",
              content: "Stale write",
              expectedSha256: "0".repeat(64),
            }),
          );
          expect(conflict._tag).toBe("Failure");
          if (conflict._tag === "Failure") {
            expect(conflict.failure._tag).toBe("AgySpaceConflictError");
          }

          // Prompt section includes shared context and artifact paths for member bot, null for non-member.
          const prompt = yield* spaces.buildPromptSection(BOT_A);
          expect(prompt).not.toBeNull();
          expect(prompt?.text).toContain("<shared_space");
          expect(prompt?.text).toContain("Freeze merges on Fridays");
          expect(prompt?.text).toContain("notes/plan.md");
          expect(yield* spaces.buildPromptSection(BotId.make("bot:outsider"))).toBeNull();

          // Archive & unarchive lifecycle.
          const archived = yield* spaces.delete({ spaceId: created.space.id, mode: "archive" });
          expect(archived.deleted).toBe(false);
          expect(archived.space?.archivedAt).not.toBeNull();
          expect((yield* spaces.list({ includeArchived: false })).spaces).toHaveLength(0);
          expect((yield* spaces.list({ includeArchived: true })).spaces).toHaveLength(1);

          const unarchived = yield* spaces.delete({ spaceId: created.space.id, mode: "unarchive" });
          expect(unarchived.space?.archivedAt).toBeNull();

          // Delete artifact then permanently delete space.
          const delArt = yield* spaces.deleteArtifact({
            spaceId: created.space.id,
            relativePath: "notes/plan.md",
            expectedSha256: written.artifact.sha256,
          });
          expect(delArt.deleted).toBe(true);

          const deleted = yield* spaces.delete({ spaceId: created.space.id, mode: "delete" });
          expect(deleted.deleted).toBe(true);
          expect((yield* spaces.list({ includeArchived: true })).spaces).toHaveLength(0);
        }).pipe(Effect.provide(makeSpaceLayer(tmpDir)));
      }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect("rejects path traversal, absolute paths, and symlink escapes", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const tmpDir = yield* fs.makeTempDirectoryScoped({ prefix: "agy-spaces-sec-" });
      const outsideFile = path.join(tmpDir, "outside-secret.txt");
      yield* fs.writeFileString(outsideFile, "TOP_SECRET");

      yield* Effect.gen(function* () {
        const spaces = yield* AgySpaceService.AgySpaceService;
        const { space } = yield* spaces.upsert({
          id: SpaceId.make("space:sec"),
          name: "Security Test",
          memberBotIds: [BOT_A],
        });

        for (const badPath of ["../escape.txt", "/etc/passwd", "a/../../escape.txt", "a\\b.txt"]) {
          const res = yield* Effect.result(
            spaces.writeArtifact({
              spaceId: space.id,
              relativePath: badPath,
              content: "nope",
            }),
          );
          expect(res._tag).toBe("Failure");
          if (res._tag === "Failure") {
            expect(res.failure._tag).toBe("AgySpacePathError");
          }
        }

        // Plant a symlink inside the space's files directory pointing outside and verify rejection.
        const filesDir = path.join(
          tmpDir,
          "agy",
          "spaces",
          AgySpaceService.spaceIdDirSegment(space.id),
          "files",
        );
        const linkPath = path.join(filesDir, "escape-link.txt");
        yield* fs.makeDirectory(filesDir, { recursive: true });
        yield* fs.symlink(outsideFile, linkPath).pipe(Effect.ignore);
        const linkExists = yield* fs.lstat(linkPath).pipe(
          Effect.map((info) => info.type === "SymbolicLink"),
          Effect.orElseSucceed(() => false),
        );
        if (linkExists) {
          const symWrite = yield* Effect.result(
            spaces.writeArtifact({
              spaceId: space.id,
              relativePath: "escape-link.txt",
              content: "overwrite",
            }),
          );
          expect(symWrite._tag).toBe("Failure");
          if (symWrite._tag === "Failure") {
            expect(symWrite.failure._tag).toBe("AgySpacePathError");
          }
        }

        // spaceIdDirSegment must be strictly injective: "team:alpha" and "team_x3a_alpha" must NEVER collide!
        expect(AgySpaceService.spaceIdDirSegment("team:alpha")).not.toBe(
          AgySpaceService.spaceIdDirSegment("team_x3a_alpha"),
        );
        const spaceColon = (yield* spaces.upsert({
          id: SpaceId.make("team:alpha"),
          name: "Team Alpha Colon",
          memberBotIds: [BOT_A],
        })).space;
        const spaceUnderscore = (yield* spaces.upsert({
          id: SpaceId.make("team_x3a_alpha"),
          name: "Team Alpha Underscore",
          memberBotIds: [BOT_B],
        })).space;
        yield* spaces.writeArtifact({
          spaceId: spaceColon.id,
          relativePath: "secret.md",
          content: "ORIGINAL_COLON_CONTENT",
        });
        yield* spaces.writeArtifact({
          spaceId: spaceUnderscore.id,
          relativePath: "secret.md",
          content: "UNDERSCORE_CONTENT",
        });
        const colonReadBack = yield* spaces.readArtifact({
          spaceId: spaceColon.id,
          relativePath: "secret.md",
        });
        expect(colonReadBack.content).toBe("ORIGINAL_COLON_CONTENT");

        // Case-insensitive FS (Windows NTFS / macOS APFS) and Windows path safety:
        // "TeamAlpha" vs "teamalpha", "team.alpha" vs "team_alpha", trailing dot "team.", and reserved "con".
        const upperSeg = AgySpaceService.spaceIdDirSegment("TeamAlpha");
        const lowerSeg = AgySpaceService.spaceIdDirSegment("teamalpha");
        expect(upperSeg).toBe(upperSeg.toLowerCase());
        expect(lowerSeg).toBe(lowerSeg.toLowerCase());
        expect(upperSeg.toLowerCase()).not.toBe(lowerSeg.toLowerCase());
        expect(AgySpaceService.spaceIdDirSegment("team.alpha")).not.toBe(
          AgySpaceService.spaceIdDirSegment("team_alpha"),
        );
        expect(AgySpaceService.spaceIdDirSegment("team.").endsWith(".")).toBe(false);
        expect(AgySpaceService.spaceIdDirSegment("con").startsWith("s_con_")).toBe(true);
        expect(AgySpaceService.spaceIdDirSegment("con")).not.toBe(
          AgySpaceService.spaceIdDirSegment("_r_con"),
        );
        const longUpperId = SpaceId.make("A:".repeat(64));
        const longLowerId = SpaceId.make("a:".repeat(64));
        const longUpperSeg = AgySpaceService.spaceIdDirSegment(longUpperId);
        const longLowerSeg = AgySpaceService.spaceIdDirSegment(longLowerId);
        expect(longUpperSeg.length).toBeLessThanOrEqual(64);
        expect(longLowerSeg.length).toBeLessThanOrEqual(64);
        expect(longUpperSeg).not.toBe(longLowerSeg);
        yield* spaces.upsert({ id: longUpperId, name: "Long Upper", memberBotIds: [BOT_A] });
        yield* spaces.writeArtifact({
          spaceId: longUpperId,
          relativePath: "long.txt",
          content: "LONG_OK",
        });
        expect(
          (yield* spaces.readArtifact({ spaceId: longUpperId, relativePath: "long.txt" })).content,
        ).toBe("LONG_OK");

        const spaceUpper = (yield* spaces.upsert({
          id: SpaceId.make("TeamAlpha"),
          name: "TeamAlpha Upper",
          memberBotIds: [BOT_A],
        })).space;
        const spaceLower = (yield* spaces.upsert({
          id: SpaceId.make("teamalpha"),
          name: "teamalpha Lower",
          memberBotIds: [BOT_B],
        })).space;
        const spaceTrailingDot = (yield* spaces.upsert({
          id: SpaceId.make("team."),
          name: "Trailing Dot",
          memberBotIds: [BOT_A],
        })).space;
        const spaceCon = (yield* spaces.upsert({
          id: SpaceId.make("con"),
          name: "Reserved Device Name",
          memberBotIds: [BOT_A],
        })).space;

        yield* spaces.writeArtifact({
          spaceId: spaceUpper.id,
          relativePath: "secret.md",
          content: "UPPER_SECRET",
        });
        yield* spaces.writeArtifact({
          spaceId: spaceLower.id,
          relativePath: "secret.md",
          content: "LOWER_SECRET",
        });
        yield* spaces.writeArtifact({
          spaceId: spaceTrailingDot.id,
          relativePath: "note.md",
          content: "DOT_OK",
        });
        yield* spaces.writeArtifact({
          spaceId: spaceCon.id,
          relativePath: "note.md",
          content: "CON_OK",
        });

        expect(
          (yield* spaces.readArtifact({ spaceId: spaceUpper.id, relativePath: "secret.md" }))
            .content,
        ).toBe("UPPER_SECRET");
        expect(
          (yield* spaces.readArtifact({ spaceId: spaceLower.id, relativePath: "secret.md" }))
            .content,
        ).toBe("LOWER_SECRET");
        expect(
          (yield* spaces.readArtifact({ spaceId: spaceTrailingDot.id, relativePath: "note.md" }))
            .content,
        ).toBe("DOT_OK");
        expect(
          (yield* spaces.readArtifact({ spaceId: spaceCon.id, relativePath: "note.md" })).content,
        ).toBe("CON_OK");

        // Hard-deleting "teamalpha" must NEVER wipe "TeamAlpha"'s files on case-insensitive FS.
        yield* spaces.delete({ spaceId: spaceLower.id, mode: "delete" });
        expect(
          (yield* spaces.readArtifact({ spaceId: spaceUpper.id, relativePath: "secret.md" }))
            .content,
        ).toBe("UPPER_SECRET");

        // Archiving a space must reject subsequent writeArtifact and deleteArtifact mutations.
        yield* spaces.delete({ spaceId: spaceColon.id, mode: "archive" });
        const archivedWrite = yield* Effect.result(
          spaces.writeArtifact({
            spaceId: spaceColon.id,
            relativePath: "after-archive.md",
            content: "blocked",
          }),
        );
        expect(archivedWrite._tag).toBe("Failure");
        if (archivedWrite._tag === "Failure") {
          expect(archivedWrite.failure._tag).toBe("AgySpacePathError");
        }
        const archivedDelete = yield* Effect.result(
          spaces.deleteArtifact({
            spaceId: spaceColon.id,
            relativePath: "secret.md",
          }),
        );
        expect(archivedDelete._tag).toBe("Failure");
        if (archivedDelete._tag === "Failure") {
          expect(archivedDelete.failure._tag).toBe("AgySpacePathError");
        }
      }).pipe(Effect.provide(makeSpaceLayer(tmpDir)));
    }).pipe(Effect.provide(NodeServices.layer)),
  );
});
