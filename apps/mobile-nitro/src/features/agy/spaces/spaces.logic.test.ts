import { BotId, SpaceId, type AgySpace, type BotSummary } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import {
  buildSpaceArtifactWritePayload,
  buildSpaceUpsertPayload,
  filterSpaces,
  formatArtifactBytes,
  inferArtifactMimeType,
  isValidArtifactPath,
  normalizeArtifactPath,
  resolveSpaceMemberBots,
  toggleSpaceMemberBot,
} from "./spaces.logic.ts";

const botA = BotId.make("bot-a");
const botB = BotId.make("bot-b");
const spaceId = SpaceId.make("space-launch");

function makeSpace(overrides: Partial<AgySpace> = {}): AgySpace {
  return {
    id: spaceId,
    name: "Launch War Room",
    description: "Coordinating release",
    icon: null,
    projectIds: [],
    memberBotIds: [botA],
    sharedContext: "Freeze main at 5pm",
    artifactCount: 2,
    createdAt: "2026-12-07T00:00:00.000Z",
    updatedAt: "2026-12-07T01:00:00.000Z",
    archivedAt: null,
    ...overrides,
  };
}

function makeBotSummary(id: BotId, name: string): BotSummary {
  return {
    id,
    name,
    handle: String(id),
    rolePrompt: "",
    identityHash: "0".repeat(64),
    avatar: { kind: "emoji", value: "🐝", color: "#f59e0b" },
    preferredModelSelection: null,
    defaultRuntimeMode: null,
    assignedProjectIds: [],
    skillNames: [],
    connectedAppIds: [],
    browserProfileId: null,
    mainThreadId: null,
    memoryRoot: "/tmp/bot",
    createdAt: "2026-12-07T00:00:00.000Z",
    updatedAt: "2026-12-07T00:00:00.000Z",
    archivedAt: null,
    identityDrift: false,
  };
}

describe("spaces.logic", () => {
  it("filters active, archived, and queried Spaces", () => {
    const active = makeSpace({ id: SpaceId.make("s1"), name: "Release", archivedAt: null });
    const archived = makeSpace({
      id: SpaceId.make("s2"),
      name: "Old Sprint",
      archivedAt: "2026-12-01T00:00:00.000Z",
    });

    expect(filterSpaces([active, archived], "active").map((s) => s.id)).toEqual(["s1"]);
    expect(filterSpaces([active, archived], "archived").map((s) => s.id)).toEqual(["s2"]);
    expect(filterSpaces([active, archived], "all", "sprint").map((s) => s.id)).toEqual(["s2"]);
  });

  it("formats artifact byte sizes and validates/normalizes artifact paths", () => {
    expect(formatArtifactBytes(512)).toBe("512 B");
    expect(formatArtifactBytes(2048)).toBe("2.0 KB");
    expect(formatArtifactBytes(2 * 1024 * 1024)).toBe("2.0 MB");

    expect(normalizeArtifactPath("/notes\\\\brief.md")).toBe("notes/brief.md");
    expect(isValidArtifactPath("notes/brief.md")).toBe(true);
    expect(isValidArtifactPath("../secrets.env")).toBe(false);
    expect(isValidArtifactPath("")).toBe(false);
    expect(inferArtifactMimeType("plan.md")).toBe("text/markdown");
    expect(inferArtifactMimeType("config.json")).toBe("application/json");
  });

  it("toggles and resolves member bots and builds validated upsert/artifact payloads", () => {
    const added = toggleSpaceMemberBot([botA], botB);
    expect(added).toEqual([botA, botB]);
    expect(toggleSpaceMemberBot(added, botA)).toEqual([botB]);

    const resolved = resolveSpaceMemberBots(
      [botA, botB],
      [makeBotSummary(botA, "Alpha"), makeBotSummary(botB, "Beta")],
    );
    expect(resolved.map((b) => b.name)).toEqual(["Alpha", "Beta"]);

    const spacePayload = buildSpaceUpsertPayload({
      name: "  Infra  ",
      description: "  Ops  ",
      sharedContext: "Check alarms",
      memberBotIds: [botA, botA],
    });
    expect(spacePayload.ok).toBe(true);
    if (spacePayload.ok) {
      expect(spacePayload.payload.name).toBe("Infra");
      expect(spacePayload.payload.memberBotIds).toEqual([botA]);
    }

    expect(
      buildSpaceUpsertPayload({
        name: "   ",
        description: "",
        sharedContext: "",
        memberBotIds: [],
      }).ok,
    ).toBe(false);

    const artifactPayload = buildSpaceArtifactWritePayload({
      spaceId,
      relativePath: "/docs/runbook.md",
      title: "",
      content: "# Runbook",
    });
    expect(artifactPayload.ok).toBe(true);
    if (artifactPayload.ok) {
      expect(artifactPayload.payload.relativePath).toBe("docs/runbook.md");
      expect(artifactPayload.payload.title).toBe("runbook.md");
      expect(artifactPayload.payload.mimeType).toBe("text/markdown");
    }

    expect(
      buildSpaceArtifactWritePayload({
        spaceId,
        relativePath: "../escape.md",
        title: "Bad",
        content: "x",
      }).ok,
    ).toBe(false);
  });
});
