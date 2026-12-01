import type { BotActivityStatus, BotAvatar } from "@t3tools/contracts";
import type { BotBeeIdentitySource } from "@t3tools/shared/beePersonality";
import { msg } from "gt-react";

import { cn } from "~/lib/utils";
import { BotBeeAvatar } from "./bee/BotBeeAvatar";

export type BotAvatarSemanticColor =
  | "neutral"
  | "accent"
  | "info"
  | "success"
  | "warning"
  | "error";

export const BOT_AVATAR_COLORS: ReadonlyArray<{
  readonly value: BotAvatarSemanticColor;
  readonly label: string;
  readonly className: string;
  readonly swatchClassName: string;
}> = [
  {
    value: "accent",
    label: msg("Accent", { $context: "bot avatar colour" }),
    className: "border-primary/30 bg-primary/10 text-primary",
    swatchClassName: "bg-primary",
  },
  {
    value: "info",
    label: msg("Blue", { $context: "bot avatar colour" }),
    className: "border-info/30 bg-info/10 text-info-foreground",
    swatchClassName: "bg-info",
  },
  {
    value: "success",
    label: msg("Green", { $context: "bot avatar colour" }),
    className: "border-success/30 bg-success/10 text-success-foreground",
    swatchClassName: "bg-success",
  },
  {
    value: "warning",
    label: msg("Amber", { $context: "bot avatar colour" }),
    className: "border-warning/30 bg-warning-surface text-warning-foreground",
    swatchClassName: "bg-warning",
  },
  {
    value: "error",
    label: msg("Red", { $context: "bot avatar colour" }),
    className: "border-error/30 bg-error-surface text-error-foreground",
    swatchClassName: "bg-error",
  },
  {
    value: "neutral",
    label: msg("Neutral", { $context: "bot avatar colour" }),
    className: "border-border bg-secondary text-secondary-foreground",
    swatchClassName: "bg-muted-foreground",
  },
];

const COLOR_ALIASES: Record<string, BotAvatarSemanticColor> = {
  accent: "accent",
  primary: "accent",
  violet: "accent",
  purple: "accent",
  fuchsia: "accent",
  pink: "accent",
  indigo: "accent",
  info: "info",
  blue: "info",
  sky: "info",
  cyan: "info",
  teal: "info",
  success: "success",
  green: "success",
  emerald: "success",
  lime: "success",
  warning: "warning",
  amber: "warning",
  orange: "warning",
  yellow: "warning",
  error: "error",
  destructive: "error",
  red: "error",
  rose: "error",
  neutral: "neutral",
  gray: "neutral",
  grey: "neutral",
  slate: "neutral",
  zinc: "neutral",
};

export function resolveBotAvatarColor(color: string): BotAvatarSemanticColor {
  return COLOR_ALIASES[color.trim().toLowerCase()] ?? "accent";
}

const SIZE_PIXELS = {
  sm: 24,
  md: 28,
  lg: 40,
} as const;

const SIZE_CLASS_NAMES = {
  sm: "size-6",
  md: "size-7",
  lg: "size-10",
} as const;

export function BotAvatarBadge({
  avatar,
  bot,
  activity,
  archivedAt,
  size = "md",
  decorative = true,
  label,
  className,
}: {
  readonly avatar: BotAvatar;
  readonly bot?: BotBeeIdentitySource | null | undefined;
  readonly activity?: BotActivityStatus | null | undefined;
  readonly archivedAt?: string | null | undefined;
  readonly size?: keyof typeof SIZE_PIXELS;
  readonly decorative?: boolean;
  readonly label?: string;
  readonly className?: string;
}) {
  return (
    <BotBeeAvatar
      bot={bot ?? { avatar }}
      color={avatar.color}
      activity={activity}
      archivedAt={archivedAt}
      tier="micro"
      size={SIZE_PIXELS[size]}
      decorative={decorative}
      label={decorative ? undefined : (label ?? avatar.value)}
      className={cn(SIZE_CLASS_NAMES[size], className)}
    />
  );
}
