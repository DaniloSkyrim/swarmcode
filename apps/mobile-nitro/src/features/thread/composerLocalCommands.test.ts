import { describe, expect, it } from "@effect/vitest";
import { mFallback } from "gt-i18n";

import {
  AGY_SWARM_SLASH_COMMANDS,
  activeNitroSwarmStrategy,
  agySwarmSlashMenuItems,
  applyNitroSwarmStrategy,
  isNitroSwarmBoardCommand,
  isNitroSwarmComposerDraft,
  keepsProviderCommandInNitroMenu,
} from "../agy/navigation/agyComposerSlashCommands.ts";

describe("composerLocalCommands — Agy Swarm slash commands", () => {
  it("exposes /swarm, /teamwork, and /boost in the slash menu", () => {
    expect(AGY_SWARM_SLASH_COMMANDS).toEqual(["swarm", "teamwork", "boost"]);
    const items = agySwarmSlashMenuItems({
      query: "",
      providerSlashCommands: [],
      hasActiveSwarm: false,
      resolve: mFallback,
    });
    expect(items.map((item) => item.command)).toEqual(["boost", "swarm", "teamwork"]);
    expect(items.every((item) => !item.opensBoard)).toBe(true);
  });

  it("includes /swarm board only when the thread has an active swarm", () => {
    const withSwarm = agySwarmSlashMenuItems({
      query: "swarm",
      providerSlashCommands: [],
      hasActiveSwarm: true,
      resolve: mFallback,
    });
    expect(withSwarm.map((item) => item.command)).toEqual(["swarm", "swarm board"]);
    expect(withSwarm.find((item) => item.command === "swarm board")?.opensBoard).toBe(true);

    const withoutSwarm = agySwarmSlashMenuItems({
      query: "swarm",
      providerSlashCommands: [],
      hasActiveSwarm: false,
      resolve: mFallback,
    });
    expect(withoutSwarm.map((item) => item.command)).toEqual(["swarm"]);
  });

  it("replaces provider-defined /swarm, /teamwork, /boost without duplicates", () => {
    expect(keepsProviderCommandInNitroMenu({ name: "swarm" })).toBe(false);
    expect(keepsProviderCommandInNitroMenu({ name: "teamwork" })).toBe(false);
    expect(keepsProviderCommandInNitroMenu({ name: "boost" })).toBe(false);
    expect(keepsProviderCommandInNitroMenu({ name: "compact" })).toBe(true);

    const items = agySwarmSlashMenuItems({
      query: "",
      providerSlashCommands: [{ name: "swarm" }, { name: "teamwork" }, { name: "boost" }],
      hasActiveSwarm: false,
      resolve: mFallback,
    });
    expect(items.map((item) => item.command)).toEqual(["boost", "swarm", "teamwork"]);
  });

  it("detects swarm composer drafts vs /swarm board UI commands", () => {
    expect(isNitroSwarmComposerDraft("/swarm Fix tests")).toBe(true);
    expect(isNitroSwarmComposerDraft("/teamwork Plan rollout")).toBe(true);
    expect(isNitroSwarmComposerDraft("/boost Deep review")).toBe(true);
    expect(isNitroSwarmComposerDraft("/plan /swarm Refactor")).toBe(true);
    expect(isNitroSwarmComposerDraft("/swarm board")).toBe(false);
    expect(isNitroSwarmComposerDraft("hello world")).toBe(false);

    expect(isNitroSwarmBoardCommand("/swarm board")).toBe(true);
    expect(isNitroSwarmBoardCommand("/plan /swarm board")).toBe(true);
    expect(isNitroSwarmBoardCommand("/swarm Fix tests")).toBe(false);
  });

  it("applies and extracts swarm strategy directives cleanly", () => {
    const applied = applyNitroSwarmStrategy("/swarm Refactor auth", "fanout_fanin");
    expect(applied).toContain("--strategy=fanout_fanin");
    expect(activeNitroSwarmStrategy(applied)).toBe("fanout_fanin");

    const cleared = applyNitroSwarmStrategy(applied, null);
    expect(activeNitroSwarmStrategy(cleared)).toBeNull();
    expect(cleared).toBe("/swarm Refactor auth");
  });
});
