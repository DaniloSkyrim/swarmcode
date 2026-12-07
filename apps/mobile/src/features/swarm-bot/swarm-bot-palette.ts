// Fork: Swarm Bot's own colours, taken from the Swarmcode bee: a hive at night, wing glass by day.
import type { AgyBotBudgetStatus, AgyBotPresenceState, BotAvatar } from "@t3tools/contracts";
import {
  BEE_HIVE_PALETTE,
  BEE_WING_PALETTE,
  BOT_BEE_CELL_COLOR_KEYS,
  resolveBotBeeCellColor,
  resolveBotBeeCellColorKey,
  type BotActivityStatus,
  type BotBeeCellColorKey,
  type BotBeeSurfacePalette,
} from "@t3tools/shared/beePersonality";

import { useAppearancePreferences } from "../settings/appearance/AppearancePreferencesProvider";

export type SwarmBotPalette = BotBeeSurfacePalette;

const HIVE: SwarmBotPalette = BEE_HIVE_PALETTE;
const WING: SwarmBotPalette = BEE_WING_PALETTE;

export function useSwarmBotPalette(): SwarmBotPalette {
  return useAppearancePreferences().themeAppearance === "dark" ? HIVE : WING;
}

export type SwarmBotCellColor = BotBeeCellColorKey;

export const SWARM_BOT_CELL_COLORS: ReadonlyArray<SwarmBotCellColor> = BOT_BEE_CELL_COLOR_KEYS;

export function swarmBotCellColorName(color: BotAvatar["color"]): SwarmBotCellColor {
  return resolveBotBeeCellColorKey(color);
}

export function swarmBotCellColor(color: BotAvatar["color"]): string {
  return resolveBotBeeCellColor(color);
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

export function swarmBotPresenceColor(
  state: AgyBotPresenceState,
  palette: SwarmBotPalette,
): string {
  switch (state) {
    case "waiting_approval":
    case "running_routine":
      return palette.honeyInk;
    case "blocked":
      return palette.nectar;
    case "working":
    case "thinking":
      return palette.wing;
    case "idle":
      return palette.inkMuted;
  }
}

export function swarmBotBudgetColor(status: AgyBotBudgetStatus, palette: SwarmBotPalette): string {
  switch (status) {
    case "exceeded":
      return palette.nectar;
    case "warning":
      return palette.honeyInk;
    case "ok":
      return palette.inkMuted;
  }
}
