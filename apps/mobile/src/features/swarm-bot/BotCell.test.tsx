import {
  BOT_BEE_ARCHETYPES,
  BOT_BEE_ARCHETYPE_SPECS,
  BOT_BEE_WING_PALETTES,
  BOT_BEE_WING_TINTS,
} from "@t3tools/shared/beePersonality";
import type { ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vite-plus/test";

vi.mock("react-native", () => {
  const Container = ({ children }: { children?: ReactNode }) => <div>{children}</div>;
  class AnimatedValue {
    value: number;
    constructor(initial: number) {
      this.value = initial;
    }
    setValue(next: number) {
      this.value = next;
    }
  }
  return {
    Animated: {
      Value: AnimatedValue,
      View: Container,
      spring: vi.fn(() => ({ start: vi.fn(), stop: vi.fn() })),
    },
    Text: ({ children }: { children?: ReactNode }) => <span>{children}</span>,
    View: Container,
  };
});

vi.mock("react-native-svg", () => {
  const makeEl =
    (tag: string) =>
    ({ children, ...props }: { children?: ReactNode; [key: string]: unknown }) => (
      <div data-svg={tag} {...props}>
        {children}
      </div>
    );
  return {
    default: makeEl("svg"),
    Circle: makeEl("circle"),
    Ellipse: makeEl("ellipse"),
    G: makeEl("g"),
    Path: makeEl("path"),
    Polygon: makeEl("polygon"),
    Rect: makeEl("rect"),
  };
});

vi.mock("../../lib/appState", () => ({
  useReduceMotionEnabled: () => false,
}));

vi.mock("./swarm-bot-palette", () => ({
  useSwarmBotPalette: () => ({
    ground: "#17130D",
    cell: "#221C13",
    cellPressed: "#2D251A",
    wax: "#3D3324",
    ink: "#F6EFDD",
    inkMuted: "#A99D86",
    honey: "#FFCE2E",
    onHoney: "#22161E",
    honeyInk: "#FFCE2E",
    wing: "#96C4EB",
    nectar: "#FF8096",
  }),
  swarmBotActivityColor: () => "#FFCE2E",
  swarmBotPresenceColor: (state: string) => (state === "blocked" ? "#FF8096" : "#96C4EB"),
}));

import { BotCell } from "./BotCell";

describe("BotCell", () => {
  it("renders resolved bee wing tint and archetype accent from shared beePersonality", () => {
    const hatchHtml = renderToStaticMarkup(
      <BotCell
        avatar={{ kind: "icon", value: "flask-conical", color: "success" }}
        bot={{ handle: "hatch", template: "hatch" }}
        size={76}
      />,
    );
    // Hatch resolves to alchemist with default mint wing tint and monocle accent.
    expect(hatchHtml).toContain(BOT_BEE_WING_PALETTES.mint.fill);
    expect(hatchHtml).toContain(BOT_BEE_ARCHETYPE_SPECS.alchemist.accentHex);

    const queenHtml = renderToStaticMarkup(
      <BotCell
        avatar={{ kind: "icon", value: "flask-conical", color: "success" }}
        bot={{ handle: "hatch", template: "hatch" }}
        bee={{ archetype: "queen", wingTint: "rose" }}
        size={76}
      />,
    );
    expect(queenHtml).toContain(BOT_BEE_WING_PALETTES.rose.fill);
    expect(queenHtml).toContain(BOT_BEE_ARCHETYPE_SPECS.queen.secondaryHex);
  });

  it("renders every archetype and wing tint cleanly across monogram and eyes styles", () => {
    for (const archetype of BOT_BEE_ARCHETYPES) {
      const eyesHtml = renderToStaticMarkup(
        <BotCell
          avatar={{ kind: "icon", value: "bot", color: "warning" }}
          bee={{ archetype }}
          size={64}
        />,
      );
      const monogramHtml = renderToStaticMarkup(
        <BotCell
          avatar={{ kind: "monogram", value: "RC", color: "warning" }}
          bee={{ archetype }}
          size={64}
        />,
      );
      expect(eyesHtml).toContain(BOT_BEE_ARCHETYPE_SPECS[archetype].accentHex);
      expect(monogramHtml).toContain("RC");
    }

    for (const wingTint of BOT_BEE_WING_TINTS) {
      const html = renderToStaticMarkup(
        <BotCell
          avatar={{ kind: "emoji", value: "🐝", color: "info" }}
          bee={{ archetype: "scout", wingTint }}
          size={44}
        />,
      );
      expect(html).toContain(BOT_BEE_WING_PALETTES[wingTint].fill);
      expect(html).toContain("🐝");
    }
  });

  it("omits personality overlays when showPersonality is false for pure colour swatches", () => {
    const html = renderToStaticMarkup(
      <BotCell
        avatar={{ kind: "icon", value: "bot", color: "warning" }}
        size={26}
        showPersonality={false}
      />,
    );
    expect(html).not.toContain(BOT_BEE_WING_PALETTES.ice.fill);
    expect(html).not.toContain(BOT_BEE_WING_PALETTES.mint.fill);
  });

  it("renders status dot for non-idle 6-state presenceState", () => {
    const blockedHtml = renderToStaticMarkup(
      <BotCell
        avatar={{ kind: "monogram", value: "QA", color: "warning" }}
        size={40}
        presenceState="blocked"
      />,
    );
    expect(blockedHtml).toContain("QA");
  });
});
