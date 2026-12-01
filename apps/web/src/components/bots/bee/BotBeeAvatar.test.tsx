import {
  BOT_BEE_ARCHETYPES,
  BOT_BEE_ARCHETYPE_SPECS,
  BOT_BEE_COMPOSITION_FPS,
  BOT_BEE_COMPOSITION_FRAMES,
  BOT_BEE_MOODS,
  settledBotBeePose,
} from "@t3tools/shared/beePersonality";
import type { ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vite-plus/test";

import { BotBeeArt } from "./BotBeeArt";
import { BotBeeAvatar } from "./BotBeeAvatar";
import { asymmetricBlinkScaleY, computeBotBeeFramePose } from "./BotBeeComposition";
import { BotBeeStudioSection } from "./BotBeeStudioSection";

vi.mock(import("gt-react"), async (importOriginal) => {
  const actual = await importOriginal();
  const resolve = (source: string, variables?: Record<string, unknown>) => {
    const decoded = actual.decodeOptions(source);
    const base = typeof decoded?.$_source === "string" ? decoded.$_source : source;
    const values = typeof decoded?.$_source === "string" ? decoded : (variables ?? {});
    return base.replace(/\{(\w+)\}/g, (match, key: string) =>
      key in values ? String(values[key]) : match,
    );
  };
  return {
    ...actual,
    T: (({ children }: { readonly children: ReactNode }) => children) as never,
    useGT: (() => resolve) as never,
    useLocale: (() => "en-US") as never,
    useMessages: (() => resolve) as never,
  };
});

describe("BotBeeArt", () => {
  it("renders every archetype with its distinct accessory silhouette", () => {
    for (const archetype of BOT_BEE_ARCHETYPES) {
      const html = renderToStaticMarkup(
        <BotBeeArt
          archetype={archetype}
          wingTint="ice"
          cellColor="#FFCE2E"
          mood="idle"
          size={64}
        />,
      );
      expect(html).toContain(`data-bee-archetype="${archetype}"`);
      expect(html).toContain(
        `data-bee-accessory="${BOT_BEE_ARCHETYPE_SPECS[archetype].accessory}"`,
      );
      expect(html).toContain('data-body="true"');
      expect(html).toContain("translate(64 92)");
      expect(html).toContain('data-stripes="true"');
      expect(html).toContain('data-face="true"');
    }
  });

  it("renders expressive mood FX for non-idle moods and distinguishes approval vs input alerts", () => {
    const approvalHtml = renderToStaticMarkup(
      <BotBeeArt
        archetype="guard"
        wingTint="honey"
        cellColor="#FF8096"
        mood="alert"
        alertKind="approval"
        size={64}
      />,
    );
    expect(approvalHtml).toContain('data-bee-fx="alert"');
    expect(approvalHtml).toContain(">!<");

    const inputHtml = renderToStaticMarkup(
      <BotBeeArt
        archetype="guard"
        wingTint="honey"
        cellColor="#FF8096"
        mood="alert"
        alertKind="input"
        size={64}
      />,
    );
    expect(inputHtml).toContain(">?<");

    const sleepHtml = renderToStaticMarkup(
      <BotBeeArt
        archetype="queen"
        wingTint="violet"
        cellColor="#B79CFF"
        mood="sleeping"
        size={64}
      />,
    );
    expect(sleepHtml).toContain('data-bee-fx="sleeping"');
  });
});

describe("computeBotBeeFramePose", () => {
  it("animates every mood across 60 frames and converges exactly onto settledBotBeePose on frame 59", () => {
    const lastFrame = BOT_BEE_COMPOSITION_FRAMES - 1;
    for (const mood of BOT_BEE_MOODS) {
      const start = computeBotBeeFramePose(
        mood,
        0,
        BOT_BEE_COMPOSITION_FPS,
        BOT_BEE_COMPOSITION_FRAMES,
      );
      const mid = computeBotBeeFramePose(
        mood,
        15,
        BOT_BEE_COMPOSITION_FPS,
        BOT_BEE_COMPOSITION_FRAMES,
      );
      const end = computeBotBeeFramePose(
        mood,
        lastFrame,
        BOT_BEE_COMPOSITION_FPS,
        BOT_BEE_COMPOSITION_FRAMES,
        "queen",
      );

      expect(Number.isFinite(start.bodyY)).toBe(true);
      expect(Number.isFinite(mid.wingAngle)).toBe(true);
      expect(end).toEqual(settledBotBeePose(mood));
    }
  });

  it("applies exact 1:2 asymmetric blink cadence that never collapses to 0", () => {
    expect(asymmetricBlinkScaleY(18, 18)).toBe(1);
    expect(asymmetricBlinkScaleY(20, 18)).toBeCloseTo(0.08, 3);
    expect(asymmetricBlinkScaleY(23, 18)).toBeCloseTo(1.03, 3);
    expect(asymmetricBlinkScaleY(24, 18)).toBe(1);
  });

  it("applies floor anticipation squash on celebrating and archetype follow-through on queen crown", () => {
    const anticipation = computeBotBeeFramePose(
      "celebrating",
      3,
      BOT_BEE_COMPOSITION_FPS,
      BOT_BEE_COMPOSITION_FRAMES,
      "queen",
    );
    expect(anticipation.scaleX).toBeGreaterThan(1.05);
    expect(anticipation.scaleY).toBeLessThan(0.9);
    expect(anticipation.eyeStyle).toBe("dot");

    const apexQueen = computeBotBeeFramePose(
      "celebrating",
      12,
      BOT_BEE_COMPOSITION_FPS,
      BOT_BEE_COMPOSITION_FRAMES,
      "queen",
    );
    expect(apexQueen.eyeStyle).toBe("happy");
    expect(apexQueen.accessoryLift).toBeLessThan(0);
  });
});

describe("BotBeeAvatar", () => {
  it("renders zero-Remotion static BotBeeArt for micro tier and derives archetype from bot metadata", () => {
    const html = renderToStaticMarkup(
      <BotBeeAvatar
        bot={{
          template: "hatch",
          handle: "hatch",
          name: "Hatch",
          avatar: { kind: "icon", value: "flask-conical", color: "success" },
        }}
        tier="micro"
        size={24}
      />,
    );

    expect(html).toContain('data-bee-art="true"');
    expect(html).toContain('data-bee-archetype="alchemist"');
    expect(html).not.toContain("data-bee-player");
  });

  it("keeps idle card tier in resting static mode with zero Remotion player cost until hovered or active", () => {
    const html = renderToStaticMarkup(
      <BotBeeAvatar
        bot={{
          handle: "ada",
          name: "Ada",
          title: "Repo Engineer",
          avatar: { kind: "icon", value: "code", color: "info" },
        }}
        activity="idle"
        tier="card"
        size={48}
      />,
    );

    expect(html).toContain('data-bee-card-resting="true"');
    expect(html).toContain('data-bee-archetype="worker"');
    expect(html).not.toContain("data-bee-player");
  });

  it("renders accessible img semantics when decorative is false", () => {
    const html = renderToStaticMarkup(
      <BotBeeAvatar
        archetype="queen"
        wingTint="violet"
        color="accent"
        tier="micro"
        decorative={false}
        label="Queen bee avatar"
      />,
    );

    expect(html).toContain('role="img"');
    expect(html).toContain('aria-label="Queen bee avatar"');
  });
});

describe("BotBeeStudioSection", () => {
  it("renders archetype controls, wing tint swatches, and mood audition buttons", () => {
    const html = renderToStaticMarkup(
      <BotBeeStudioSection
        value={{ archetype: "scout", wingTint: "violet" }}
        onChange={vi.fn()}
        color="info"
        onColorChange={vi.fn()}
      />,
    );

    expect(html).toContain("Bee personality");
    expect(html).toContain("Worker");
    expect(html).toContain("Scout");
    expect(html).toContain("Queen");
    expect(html).toContain("Guard");
    expect(html).toContain("Alchemist");
    expect(html).toContain("Pollinator");
    expect(html).toContain("Ice wings");
    expect(html).toContain("Violet wings");
    expect(html).toContain("Celebrate");
    expect(html).toContain("Working");
  });
});
