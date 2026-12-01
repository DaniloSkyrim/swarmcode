import type { BotActivityStatus } from "@t3tools/contracts";
import {
  resolveBotBeeAlertKind,
  resolveBotBeeCellColor,
  resolveBotBeeMood,
  resolveBotBeePersonality,
  type BotBeeAlertKind,
  type BotBeeArchetype,
  type BotBeeIdentitySource,
  type BotBeeMood,
  type BotBeeWingTint,
} from "@t3tools/shared/beePersonality";
import { Suspense, lazy, useState } from "react";

import { cn } from "~/lib/utils";
import { BotBeeArt } from "./BotBeeArt";
import { usePrefersReducedMotion } from "./prefersReducedMotion";

const LazyBotBeePlayer = lazy(() => import("./BotBeePlayer"));

export type BotBeeAvatarTier = "micro" | "card" | "hero";

const DEFAULT_TIER_SIZES: Readonly<Record<BotBeeAvatarTier, number>> = {
  micro: 24,
  card: 48,
  hero: 88,
};

export interface BotBeeAvatarProps {
  /** Bot metadata used to derive (or read explicit) bee personality. */
  readonly bot?: BotBeeIdentitySource | null | undefined;
  /** Explicit archetype override merged on top of `bot`. */
  readonly archetype?: BotBeeArchetype | undefined;
  /** Explicit wing tint override merged on top of `bot`. */
  readonly wingTint?: BotBeeWingTint | undefined;
  /** Semantic or legacy color name (e.g. "accent", "info", "blue"). */
  readonly color?: string | null | undefined;
  /** Explicit mood; when omitted, derived from `activity`, `archivedAt`, `listening`, `thinking`, `celebrating`. */
  readonly mood?: BotBeeMood | undefined;
  readonly activity?: BotActivityStatus | null | undefined;
  readonly archivedAt?: string | null | undefined;
  readonly offline?: boolean | undefined;
  readonly listening?: boolean | undefined;
  readonly thinking?: boolean | undefined;
  readonly celebrating?: boolean | undefined;
  readonly alertKind?: BotBeeAlertKind | null | undefined;
  /**
   * Rendering tier:
   * - `micro`: pure zero-Remotion SVG (`BotBeeArt`), ideal for sidebars, lists, mentions, and menus.
   * - `card`: static `BotBeeArt` until hovered, clicked, or active, then lazy-loads Remotion `<Player>`.
   * - `hero`: focal showcase surface that lazy-loads Remotion `<Player>` immediately with `BotBeeArt` fallback.
   */
  readonly tier?: BotBeeAvatarTier | undefined;
  /** Display size in pixels. Defaults by tier: micro=24, card=48, hero=88. */
  readonly size?: number | undefined;
  /** Draw the pointy-top honeycomb hex frame behind the bee (default true). */
  readonly framed?: boolean | undefined;
  /** Increment to replay a bounded Remotion burst on `card`/`hero` tiers. */
  readonly burstKey?: number | undefined;
  /** Trigger a bounded burst on initial mount for `card`/`hero` tiers. */
  readonly playOnMount?: boolean | undefined;
  /** Enable hover/click burst interactions on `card`/`hero` tiers (default true). */
  readonly interactive?: boolean | undefined;
  readonly decorative?: boolean | undefined;
  readonly label?: string | undefined;
  readonly className?: string | undefined;
}

export function BotBeeAvatar({
  bot,
  archetype,
  wingTint,
  color,
  mood: moodOverride,
  activity,
  archivedAt,
  offline,
  listening,
  thinking,
  celebrating,
  alertKind: alertKindOverride,
  tier = "micro",
  size,
  framed = true,
  burstKey = 0,
  playOnMount = false,
  interactive = true,
  decorative = true,
  label,
  className,
}: BotBeeAvatarProps) {
  const prefersReducedMotion = usePrefersReducedMotion();
  const [cardEngaged, setCardEngaged] = useState(false);

  const resolvedSize = size ?? DEFAULT_TIER_SIZES[tier];
  const personality = resolveBotBeePersonality({
    ...bot,
    bee:
      archetype !== undefined || wingTint !== undefined
        ? {
            archetype:
              archetype ?? bot?.bee?.archetype ?? resolveBotBeePersonality(bot ?? {}).archetype,
            ...(wingTint !== undefined
              ? { wingTint }
              : bot?.bee?.wingTint !== undefined
                ? { wingTint: bot.bee.wingTint }
                : {}),
          }
        : bot?.bee,
  });

  const cellColor = color ? resolveBotBeeCellColor(color) : personality.cellColor;
  const mood =
    moodOverride ??
    resolveBotBeeMood({
      activity,
      archivedAt,
      offline,
      listening,
      thinking,
      celebrating,
    });
  const alertKind = alertKindOverride ?? resolveBotBeeAlertKind(activity);

  const staticArt = (
    <BotBeeArt
      archetype={personality.archetype}
      wingTint={personality.wingTint}
      cellColor={cellColor}
      mood={mood}
      alertKind={alertKind}
      framed={framed}
      size={resolvedSize}
      detailLevel={tier === "micro" ? "micro" : "full"}
      decorative={decorative}
      label={label}
      className={className}
    />
  );

  if (tier === "micro" || prefersReducedMotion) {
    return staticArt;
  }

  const shouldMountPlayer =
    tier === "hero" || cardEngaged || playOnMount || burstKey > 0 || mood !== "idle";

  if (!shouldMountPlayer) {
    const engageCard = () => {
      if (interactive) {
        setCardEngaged(true);
      }
    };

    return (
      <span
        onPointerEnter={interactive ? engageCard : undefined}
        onClick={interactive ? engageCard : undefined}
        data-bee-card-resting
        className={cn(
          "inline-flex shrink-0 select-none items-center justify-center",
          interactive && "cursor-pointer",
          className,
        )}
        style={{ width: resolvedSize, height: resolvedSize }}
      >
        {staticArt}
      </span>
    );
  }

  return (
    <Suspense fallback={staticArt}>
      <LazyBotBeePlayer
        archetype={personality.archetype}
        wingTint={personality.wingTint}
        cellColor={cellColor}
        mood={mood}
        alertKind={alertKind}
        framed={framed}
        size={resolvedSize}
        burstKey={burstKey}
        playOnMount={playOnMount || cardEngaged}
        interactive={interactive}
        decorative={decorative}
        label={label}
        className={className}
      />
    </Suspense>
  );
}
