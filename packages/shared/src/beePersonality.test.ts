import { describe, expect, it } from "vite-plus/test";

import {
  BEE_SPRINGS,
  BOT_BEE_ARCHETYPES,
  BOT_BEE_ARCHETYPE_SPECS,
  BOT_BEE_CELL_COLORS,
  BOT_BEE_MOODS,
  BOT_BEE_WING_PALETTES,
  BOT_BEE_WING_TINTS,
  computeSparkleDot,
  interpolateBotBeePose,
  resolveBotBeeAlertKind,
  resolveBotBeeArchetype,
  resolveBotBeeCellColor,
  resolveBotBeeCellColorKey,
  resolveBotBeeMood,
  resolveBotBeePersonality,
  settledBotBeePose,
  squashStretch,
} from "./beePersonality.ts";

describe("beePersonality", () => {
  it("respects explicit bee archetype and wingTint overrides over all heuristics", () => {
    const resolved = resolveBotBeePersonality({
      template: "hatch",
      handle: "security-audit",
      title: "Security Guard",
      avatar: { kind: "icon", value: "shield-check", color: "error" },
      bee: { archetype: "queen", wingTint: "rose" },
    });

    expect(resolved.archetype).toBe("queen");
    expect(resolved.wingTint).toBe("rose");
    expect(resolved.wingPalette).toEqual(BOT_BEE_WING_PALETTES.rose);
    expect(resolved.cellColorKey).toBe("error");
    expect(resolved.cellColor).toBe(BOT_BEE_CELL_COLORS.error);
    expect(resolved.isExplicit).toBe(true);
  });

  it("derives hatch template bots as alchemist with mint default wings", () => {
    const resolved = resolveBotBeePersonality({
      template: "hatch",
      name: "Hatch",
      handle: "hatch",
      avatar: { kind: "icon", value: "flask-conical", color: "success" },
    });

    expect(resolved.archetype).toBe("alchemist");
    expect(resolved.wingTint).toBe("mint");
    expect(resolved.cellColorKey).toBe("success");
    expect(resolved.isExplicit).toBe(false);
  });

  it("derives role-matched archetypes from avatar icons, emojis, and titles", () => {
    expect(
      resolveBotBeeArchetype({
        handle: "ada",
        avatar: { kind: "icon", value: "code", color: "blue" },
      }),
    ).toBe("worker");

    expect(
      resolveBotBeeArchetype({
        handle: "lens",
        avatar: { kind: "emoji", value: "🔍", color: "info" },
      }),
    ).toBe("scout");

    expect(
      resolveBotBeeArchetype({
        handle: "chief",
        title: "Architecture Planner",
      }),
    ).toBe("queen");

    expect(
      resolveBotBeeArchetype({
        handle: "gate",
        title: "Security & PR Reviewer",
      }),
    ).toBe("guard");

    expect(
      resolveBotBeeArchetype({
        handle: "dispatch",
        title: "Growth Inbox Ops",
      }),
    ).toBe("pollinator");
  });

  it("falls back deterministically by handle hash when metadata has no role keywords", () => {
    const first = resolveBotBeeArchetype({ handle: "aurora-42" });
    const second = resolveBotBeeArchetype({ handle: "aurora-42" });
    expect(first).toBe(second);
    expect(BOT_BEE_ARCHETYPES).toContain(first);

    const spread = new Set(
      Array.from({ length: 40 }, (_, index) => resolveBotBeeArchetype({ handle: `bot-${index}` })),
    );
    expect(spread.size).toBe(BOT_BEE_ARCHETYPES.length);
  });

  it("maps semantic and legacy R3 color aliases onto hive cell colors", () => {
    expect(resolveBotBeeCellColorKey("blue")).toBe("info");
    expect(resolveBotBeeCellColorKey("emerald")).toBe("success");
    expect(resolveBotBeeCellColorKey("amber")).toBe("warning");
    expect(resolveBotBeeCellColorKey("rose")).toBe("error");
    expect(resolveBotBeeCellColorKey("slate")).toBe("neutral");
    expect(resolveBotBeeCellColor("violet")).toBe(BOT_BEE_CELL_COLORS.accent);
    expect(resolveBotBeeCellColor(undefined)).toBe(BOT_BEE_CELL_COLORS.accent);
  });

  it("resolves moods in strict priority order and distinguishes alert kinds", () => {
    expect(resolveBotBeeMood({ activity: "working", archivedAt: "2026-01-01T00:00:00.000Z" })).toBe(
      "sleeping",
    );
    expect(resolveBotBeeMood({ activity: "working", offline: true })).toBe("sleeping");
    expect(resolveBotBeeMood({ activity: "error", celebrating: true })).toBe("error");
    expect(resolveBotBeeMood({ activity: "needs_approval", thinking: true })).toBe("alert");
    expect(resolveBotBeeMood({ activity: "needs_input" })).toBe("alert");
    expect(resolveBotBeeMood({ activity: "working", thinking: true })).toBe("thinking");
    expect(resolveBotBeeMood({ activity: "working" })).toBe("working");
    expect(resolveBotBeeMood({ activity: "idle", celebrating: true })).toBe("celebrating");
    expect(resolveBotBeeMood({ activity: "idle", listening: true })).toBe("listening");
    expect(resolveBotBeeMood({ activity: "idle" })).toBe("idle");

    expect(resolveBotBeeAlertKind("needs_approval")).toBe("approval");
    expect(resolveBotBeeAlertKind("needs_input")).toBe("input");
    expect(resolveBotBeeAlertKind("working")).toBeNull();
  });

  it("provides valid specs, palettes, and settled poses for every archetype, wing tint, and mood", () => {
    for (const archetype of BOT_BEE_ARCHETYPES) {
      const spec = BOT_BEE_ARCHETYPE_SPECS[archetype];
      expect(spec.archetype).toBe(archetype);
      expect(BOT_BEE_WING_TINTS).toContain(spec.defaultWingTint);
    }

    for (const mood of BOT_BEE_MOODS) {
      const pose = settledBotBeePose(mood);
      expect(pose.scaleX).toBeGreaterThan(0);
      expect(pose.scaleY).toBeGreaterThan(0);
      expect(pose.cheekOpacity).toBeGreaterThanOrEqual(0);
      expect(pose.cheekOpacity).toBeLessThanOrEqual(1);
    }

    const blended = interpolateBotBeePose(
      settledBotBeePose("idle"),
      settledBotBeePose("working"),
      0.5,
    );
    expect(blended.bodyY).toBe(-2.5);
    expect(blended.eyeStyle).toBe("focused");
  });

  it("provides R²-fitted springs, area-conserving squashStretch, and Slot 3 compass sparkle dots", () => {
    expect(BEE_SPRINGS.tautPop).toEqual({ mass: 1, stiffness: 440, damping: 23 });
    expect(BEE_SPRINGS.accessoryFlick).toEqual({ mass: 1, stiffness: 580, damping: 20 });

    const squashed = squashStretch(-0.14);
    expect(squashed.sy).toBeCloseTo(0.86, 2);
    expect(squashed.sx).toBeGreaterThan(1.05);
    expect(squashed.sx * squashed.sy).toBeGreaterThan(0.9);
    expect(squashed.sx * squashed.sy).toBeLessThan(1.05);

    const crest = computeSparkleDot(0, 1, -90, 46);
    const opposite = computeSparkleDot(4, 1, -90, 46);
    expect(crest.scale).toBeGreaterThan(opposite.scale * 1.5);
  });
});
