// Fork: Swarm Bot's own colours, taken from the Swarmcode bee: a hive at night, wing glass by day.
import type { BotActivityStatus, BotAvatar } from "@t3tools/contracts";

import { useAppearancePreferences } from "../settings/appearance/AppearancePreferencesProvider";

export interface SwarmBotPalette {
  readonly ground: string;
  readonly cell: string;
  readonly cellPressed: string;
  readonly wax: string;
  readonly ink: string;
  readonly inkMuted: string;
  /** Honey as a fill, under `onHoney` text. */
  readonly honey: string;
  readonly onHoney: string;
  /** Honey as text or a stroke on `ground`. */
  readonly honeyInk: string;
  readonly wing: string;
  readonly nectar: string;
}

const HIVE: SwarmBotPalette = {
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
};

const WING: SwarmBotPalette = {
  ground: "#F1F6FA",
  cell: "#FFFFFF",
  cellPressed: "#E3EDF5",
  wax: "#D2DEE8",
  ink: "#22161E",
  inkMuted: "#5D6873",
  honey: "#FFCE2E",
  onHoney: "#22161E",
  honeyInk: "#8A5A00",
  wing: "#2D78B4",
  nectar: "#C2324F",
};

export function useSwarmBotPalette(): SwarmBotPalette {
  return useAppearancePreferences().themeAppearance === "dark" ? HIVE : WING;
}

/** Bots pick a colour by name (R3 Code's names); each lands on one of the hive's cell colours. */
const CELL_COLORS = {
  accent: "#B79CFF",
  info: "#6FB7F0",
  success: "#7BD88F",
  warning: "#FFCE2E",
  error: "#FF8096",
  neutral: "#B8AC94",
} as const;

export type SwarmBotCellColor = keyof typeof CELL_COLORS;

export const SWARM_BOT_CELL_COLORS = Object.keys(CELL_COLORS) as ReadonlyArray<SwarmBotCellColor>;

const COLOR_ALIASES: Readonly<Record<string, SwarmBotCellColor>> = {
  primary: "accent",
  violet: "accent",
  purple: "accent",
  fuchsia: "accent",
  pink: "accent",
  indigo: "accent",
  blue: "info",
  sky: "info",
  cyan: "info",
  teal: "info",
  green: "success",
  emerald: "success",
  lime: "success",
  amber: "warning",
  orange: "warning",
  yellow: "warning",
  destructive: "error",
  red: "error",
  rose: "error",
  gray: "neutral",
  grey: "neutral",
  slate: "neutral",
  zinc: "neutral",
};

export function swarmBotCellColorName(color: BotAvatar["color"]): SwarmBotCellColor {
  const name = color.trim().toLowerCase();
  if (Object.hasOwn(CELL_COLORS, name)) return name as SwarmBotCellColor;
  return (Object.hasOwn(COLOR_ALIASES, name) ? COLOR_ALIASES[name] : undefined) ?? "accent";
}

export function swarmBotCellColor(color: BotAvatar["color"]): string {
  return CELL_COLORS[swarmBotCellColorName(color)];
}

export function swarmBotActivityColor(
  activity: BotActivityStatus,
  palette: SwarmBotPalette,
): string {
  switch (activity) {
    case "needs_approval":
    case "needs_input":
      return palette.honeyInk;
    case "working":
      return palette.wing;
    case "error":
      return palette.nectar;
    case "idle":
      return palette.inkMuted;
  }
}
