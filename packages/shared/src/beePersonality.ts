import {
  BOT_BEE_ARCHETYPES,
  BOT_BEE_WING_TINTS,
  type BotAvatar,
  type BotBeeArchetype,
  type BotBeePersonality,
  type BotBeeWingTint,
  type BotTemplate,
} from "@t3tools/contracts";

export type BotActivityStatus = "idle" | "working" | "needs_approval" | "needs_input" | "error";

export {
  BOT_BEE_ARCHETYPES,
  BOT_BEE_WING_TINTS,
  type BotBeeArchetype,
  type BotBeePersonality,
  type BotBeeWingTint,
};

export const BOT_BEE_MOODS = [
  "idle",
  "listening",
  "working",
  "thinking",
  "celebrating",
  "alert",
  "error",
  "sleeping",
] as const;
export type BotBeeMood = (typeof BOT_BEE_MOODS)[number];

export const BOT_BEE_COMPOSITION_FPS = 30;
export const BOT_BEE_COMPOSITION_FRAMES = 60;
export const BOT_BEE_VIEWBOX_SIZE = 128;

/**
 * R²-verified Remotion spring() presets fitted from the 60fps reference video
 * (physical-seconds invariant across 30fps and 60fps, ζ ∈ [0.40, 0.55] except softSettle).
 */
export const BEE_SPRINGS = {
  /** Primary body bounce and settle (ζ≈0.44, ~13% overshoot). */
  heroBounce: { mass: 1, stiffness: 290, damping: 15 },
  /** Joyful launch, liftoff, and celebrate hop (ζ≈0.41, ~25% overshoot). */
  joyHop: { mass: 1, stiffness: 250, damping: 13 },
  /** Taut UI badge/dot mitosis pop (ζ≈0.55, ~14% overshoot). */
  tautPop: { mass: 1, stiffness: 440, damping: 23 },
  /** Crisp scale-down and anticipation snap (ζ≈0.54, ~15% overshoot). */
  crispSnap: { mass: 1, stiffness: 560, damping: 26 },
  /** Lagged +2-3f accessory/crown/antenna follow-through flick (ζ≈0.41, ~28% overshoot). */
  accessoryFlick: { mass: 1, stiffness: 580, damping: 20 },
  /** Zero-overshoot calm settle for sleep and resting return (ζ≈0.95). */
  softSettle: { mass: 1, stiffness: 160, damping: 24 },
} as const;

/** Canonical Swarmcode mascot colours extracted from `scripts/agy/brand/swarmcode-bee.svg`. */
export const SWARMCODE_BEE_DNA = {
  outline: "#22161e",
  bodyHighlight: "#ffee8c",
  bodyPrimary: "#ffce2e",
  bodyShadow: "#e89614",
  stripe: "#2a1a16",
  cheek: "#ff8096",
  eyeGlint: "#ffffff",
  wingFill: "#d6f0ff",
  wingShadow: "#96c4eb",
  wingShine: "#ffffff",
  sparkleGold: "#ffce2e",
  sparkleLight: "#ffee8c",
  sparkleViolet: "#c9a7ff",
  nectar: "#ff8096",
} as const;

export interface BotBeeSurfacePalette {
  readonly ground: string;
  readonly cell: string;
  readonly cellPressed: string;
  readonly wax: string;
  readonly ink: string;
  readonly inkMuted: string;
  readonly honey: string;
  readonly onHoney: string;
  readonly honeyInk: string;
  readonly wing: string;
  readonly nectar: string;
}

/** Dark theme hive palette aligned with mobile Swarm Bot (`HIVE`). */
export const BEE_HIVE_PALETTE: BotBeeSurfacePalette = {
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

/** Light theme wing-glass palette aligned with mobile Swarm Bot (`WING`). */
export const BEE_WING_PALETTE: BotBeeSurfacePalette = {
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

export const BOT_BEE_CELL_COLORS = {
  accent: "#B79CFF",
  info: "#6FB7F0",
  success: "#7BD88F",
  warning: "#FFCE2E",
  error: "#FF8096",
  neutral: "#B8AC94",
} as const;

export type BotBeeCellColorKey = keyof typeof BOT_BEE_CELL_COLORS;

export const BOT_BEE_CELL_COLOR_KEYS: ReadonlyArray<BotBeeCellColorKey> = [
  "accent",
  "info",
  "success",
  "warning",
  "error",
  "neutral",
];

const CELL_COLOR_ALIASES: Readonly<Record<string, BotBeeCellColorKey>> = {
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
  honey: "warning",
  error: "error",
  destructive: "error",
  red: "error",
  rose: "error",
  nectar: "error",
  neutral: "neutral",
  gray: "neutral",
  grey: "neutral",
  slate: "neutral",
  zinc: "neutral",
};

export function resolveBotBeeCellColorKey(color?: string | null): BotBeeCellColorKey {
  if (!color) return "accent";
  const normalized = color.trim().toLowerCase();
  return CELL_COLOR_ALIASES[normalized] ?? "accent";
}

export function resolveBotBeeCellColor(color?: string | null): string {
  return BOT_BEE_CELL_COLORS[resolveBotBeeCellColorKey(color)];
}

export interface BotBeeWingPalette {
  readonly tint: BotBeeWingTint;
  readonly fill: string;
  readonly shadow: string;
  readonly shine: string;
  readonly swatch: string;
}

export const BOT_BEE_WING_PALETTES: Readonly<Record<BotBeeWingTint, BotBeeWingPalette>> = {
  ice: {
    tint: "ice",
    fill: "#d6f0ff",
    shadow: "#96c4eb",
    shine: "#ffffff",
    swatch: "#96c4eb",
  },
  honey: {
    tint: "honey",
    fill: "#fff2b2",
    shadow: "#f0b429",
    shine: "#ffffff",
    swatch: "#ffce2e",
  },
  violet: {
    tint: "violet",
    fill: "#e9d8ff",
    shadow: "#b79cff",
    shine: "#ffffff",
    swatch: "#b79cff",
  },
  mint: {
    tint: "mint",
    fill: "#d5f7df",
    shadow: "#7bd88f",
    shine: "#ffffff",
    swatch: "#7bd88f",
  },
  rose: {
    tint: "rose",
    fill: "#ffd9e2",
    shadow: "#ff8096",
    shine: "#ffffff",
    swatch: "#ff8096",
  },
};

export type BotBeeAccessory = "visor" | "goggles" | "crown" | "shield" | "monocle" | "satchel";

export interface BotBeeArchetypeSpec {
  readonly archetype: BotBeeArchetype;
  readonly accessory: BotBeeAccessory;
  readonly defaultWingTint: BotBeeWingTint;
  readonly defaultCellColorKey: BotBeeCellColorKey;
  readonly accentHex: string;
  readonly secondaryHex: string;
}

export const BOT_BEE_ARCHETYPE_SPECS: Readonly<Record<BotBeeArchetype, BotBeeArchetypeSpec>> = {
  worker: {
    archetype: "worker",
    accessory: "visor",
    defaultWingTint: "ice",
    defaultCellColorKey: "warning",
    accentHex: "#ffce2e",
    secondaryHex: "#e89614",
  },
  scout: {
    archetype: "scout",
    accessory: "goggles",
    defaultWingTint: "ice",
    defaultCellColorKey: "info",
    accentHex: "#6fb7f0",
    secondaryHex: "#2d78b4",
  },
  queen: {
    archetype: "queen",
    accessory: "crown",
    defaultWingTint: "violet",
    defaultCellColorKey: "warning",
    accentHex: "#ffce2e",
    secondaryHex: "#b79cff",
  },
  guard: {
    archetype: "guard",
    accessory: "shield",
    defaultWingTint: "honey",
    defaultCellColorKey: "error",
    accentHex: "#ff8096",
    secondaryHex: "#ffce2e",
  },
  alchemist: {
    archetype: "alchemist",
    accessory: "monocle",
    defaultWingTint: "mint",
    defaultCellColorKey: "success",
    accentHex: "#22ba6b",
    secondaryHex: "#7bd88f",
  },
  pollinator: {
    archetype: "pollinator",
    accessory: "satchel",
    defaultWingTint: "violet",
    defaultCellColorKey: "accent",
    accentHex: "#b79cff",
    secondaryHex: "#ffce2e",
  },
};

const AVATAR_VALUE_ARCHETYPE: Readonly<Record<string, BotBeeArchetype>> = {
  code: "worker",
  "code-2": "worker",
  wrench: "worker",
  hammer: "worker",
  terminal: "worker",
  cpu: "worker",
  "git-branch": "worker",
  "git-pull-request": "worker",
  cog: "worker",
  settings: "worker",
  "repo-engineer": "worker",
  "🛠️": "worker",
  "🔧": "worker",
  "💻": "worker",
  "⚙️": "worker",
  "🐝": "worker",
  radar: "scout",
  globe: "scout",
  search: "scout",
  compass: "scout",
  telescope: "scout",
  bug: "scout",
  eye: "scout",
  scan: "scout",
  "qa-browser-tester": "scout",
  "🔍": "scout",
  "🔎": "scout",
  "🧭": "scout",
  "🌐": "scout",
  "👀": "scout",
  "🐛": "scout",
  brain: "queen",
  crown: "queen",
  sparkles: "queen",
  "wand-sparkles": "queen",
  network: "queen",
  "git-fork": "queen",
  "🧠": "queen",
  "👑": "queen",
  "✨": "queen",
  "🎯": "queen",
  shield: "guard",
  "shield-check": "guard",
  "shield-alert": "guard",
  lock: "guard",
  key: "guard",
  "key-round": "guard",
  siren: "guard",
  "file-check": "guard",
  "🛡️": "guard",
  "🔒": "guard",
  "🚨": "guard",
  "✅": "guard",
  "flask-conical": "alchemist",
  "flask-round": "alchemist",
  "test-tube": "alchemist",
  atom: "alchemist",
  beaker: "alchemist",
  palette: "alchemist",
  egg: "alchemist",
  "🧪": "alchemist",
  "⚗️": "alchemist",
  "🧬": "alchemist",
  "🐣": "alchemist",
  inbox: "pollinator",
  mail: "pollinator",
  "messages-square": "pollinator",
  "message-circle": "pollinator",
  rocket: "pollinator",
  send: "pollinator",
  megaphone: "pollinator",
  bell: "pollinator",
  "share-2": "pollinator",
  "growth-inbox-ops": "pollinator",
  "📬": "pollinator",
  "📩": "pollinator",
  "💬": "pollinator",
  "🚀": "pollinator",
  "📣": "pollinator",
};

const KEYWORD_RULES: ReadonlyArray<readonly [archetype: BotBeeArchetype, pattern: RegExp]> = [
  ["alchemist", /\b(hatch|alchem\w*|lab|labs|design\w*|experiment\w*|prototype|synth\w*)\b/i],
  [
    "queen",
    /\b(queen|architect\w*|orchestrat\w*|coordinat\w*|plan\w*|strateg\w*|lead|director|chief)\b/i,
  ],
  [
    "pollinator",
    /\b(pollinat\w*|inbox|messenger|comms|growth|release\w*|courier|sync|notif\w*|dispatch\w*|mail|support)\b/i,
  ],
  [
    "guard",
    /\b(guard\w*|security|secops|audit\w*|review\w*|approv\w*|gatekeep\w*|ops|shield|compliance|sentinel|watch\w*)\b/i,
  ],
  [
    "scout",
    /\b(scout\w*|qa|test\w*|browser|research\w*|explor\w*|search\w*|inspect\w*|probe|triage)\b/i,
  ],
  [
    "worker",
    /\b(worker|engineer\w*|build\w*|coder|code|dev|developer|fix\w*|refactor\w*|repo|implement\w*|craft\w*)\b/i,
  ],
];

function hashStringFnv1a(value: string): number {
  let hash = 0x811c9dc5;
  for (let i = 0; i < value.length; i += 1) {
    hash ^= value.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return hash >>> 0;
}

export interface BotBeeIdentitySource {
  readonly handle?: string | null | undefined;
  readonly name?: string | null | undefined;
  readonly title?: string | null | undefined;
  readonly template?: BotTemplate | string | null | undefined;
  readonly avatar?: Pick<BotAvatar, "kind" | "value" | "color"> | null | undefined;
  readonly bee?: BotBeePersonality | null | undefined;
}

export interface ResolvedBotBeePersonality {
  readonly archetype: BotBeeArchetype;
  readonly spec: BotBeeArchetypeSpec;
  readonly wingTint: BotBeeWingTint;
  readonly wingPalette: BotBeeWingPalette;
  readonly cellColorKey: BotBeeCellColorKey;
  readonly cellColor: string;
  readonly isExplicit: boolean;
}

/** Deterministically derives a bot's bee archetype, wing tint, and hive cell colour. */
export function resolveBotBeeArchetype(source: BotBeeIdentitySource): BotBeeArchetype {
  if (source.bee?.archetype) return source.bee.archetype;
  if (source.template === "hatch") return "alchemist";

  const avatarValue = source.avatar?.value?.trim();
  if (avatarValue) {
    const direct =
      AVATAR_VALUE_ARCHETYPE[avatarValue] ?? AVATAR_VALUE_ARCHETYPE[avatarValue.toLowerCase()];
    if (direct) return direct;
  }

  const text = [source.title, source.name, source.handle]
    .filter((part): part is string => typeof part === "string" && part.trim().length > 0)
    .join(" ")
    .replace(/[-_]+/g, " ");
  if (text.length > 0) {
    for (const [archetype, pattern] of KEYWORD_RULES) {
      if (pattern.test(text)) return archetype;
    }
  }

  const seed =
    (source.handle ?? source.name ?? source.title ?? "bee").trim().toLowerCase() || "bee";
  const index = hashStringFnv1a(seed) % BOT_BEE_ARCHETYPES.length;
  return BOT_BEE_ARCHETYPES[index] ?? "worker";
}

export function resolveBotBeePersonality(source: BotBeeIdentitySource): ResolvedBotBeePersonality {
  const archetype = resolveBotBeeArchetype(source);
  const spec = BOT_BEE_ARCHETYPE_SPECS[archetype];
  const wingTint = source.bee?.wingTint ?? spec.defaultWingTint;
  const wingPalette = BOT_BEE_WING_PALETTES[wingTint];
  const cellColorKey = source.avatar?.color
    ? resolveBotBeeCellColorKey(source.avatar.color)
    : spec.defaultCellColorKey;

  return {
    archetype,
    spec,
    wingTint,
    wingPalette,
    cellColorKey,
    cellColor: BOT_BEE_CELL_COLORS[cellColorKey],
    isExplicit: source.bee?.archetype !== undefined,
  };
}

export interface BotBeeMoodInput {
  readonly activity?: BotActivityStatus | null | undefined;
  readonly archivedAt?: string | null | undefined;
  readonly offline?: boolean | undefined;
  readonly listening?: boolean | undefined;
  readonly thinking?: boolean | undefined;
  readonly celebrating?: boolean | undefined;
}

export function resolveBotBeeMood(input: BotBeeMoodInput): BotBeeMood {
  if (input.archivedAt != null || input.offline === true) return "sleeping";
  if (input.activity === "error") return "error";
  if (input.activity === "needs_approval" || input.activity === "needs_input") return "alert";
  if (input.thinking === true) return "thinking";
  if (input.activity === "working") return "working";
  if (input.celebrating === true) return "celebrating";
  if (input.listening === true) return "listening";
  return "idle";
}

export type BotBeeAlertKind = "approval" | "input";

export function resolveBotBeeAlertKind(
  activity?: BotActivityStatus | null,
): BotBeeAlertKind | null {
  if (activity === "needs_approval") return "approval";
  if (activity === "needs_input") return "input";
  return null;
}

export type BotBeeEyeStyle =
  | "oval"
  | "dot"
  | "happy"
  | "slit"
  | "wink"
  | "focused"
  | "alert"
  | "wince";

export interface BotBeePose {
  /** Horizontal offset in 128x128 SVG units. */
  readonly bodyX: number;
  /** Vertical offset in 128x128 SVG units (negative = airborne hop). */
  readonly bodyY: number;
  /** Body tilt in degrees around bottom-center ground pin (64, 92). */
  readonly bodyRotate: number;
  /** Area-conserving squash-and-stretch horizontal scale. */
  readonly scaleX: number;
  /** Area-conserving squash-and-stretch vertical scale. */
  readonly scaleY: number;
  /** Uniform scale multiplier (1.0 normal, ~0.84 during 8-dot halo burst). */
  readonly uniformScale: number;
  /** 2.5D spherical horizontal yaw (-1 left .. 0 front .. +1 right). */
  readonly faceYaw: number;
  /** 2.5D spherical vertical pitch (-1 up .. 0 .. +1 down). */
  readonly facePitch: number;
  /** Expressive geometric eye primitive. */
  readonly eyeStyle: BotBeeEyeStyle;
  /** Left eye vertical scale (0.08..1.18; never 0 so closed lids stay tactile). */
  readonly leftEyeScaleY: number;
  /** Right eye vertical scale (independent for asymmetric winks and blinks). */
  readonly rightEyeScaleY: number;
  /** Cheek blush opacity (0..1). */
  readonly cheekOpacity: number;
  /** Front wing rotation in degrees around shoulder hinge. */
  readonly wingAngle: number;
  /** Back wing rotation in degrees around shoulder hinge. */
  readonly backWingAngle: number;
  /** Wing vertical scale for flutter foreshortening. */
  readonly wingScaleY: number;
  /** Left antenna tilt in degrees (lagged +2..3f behind body). */
  readonly antennaLeftDeg: number;
  /** Right antenna tilt in degrees (offset +1f from left for asymmetry). */
  readonly antennaRightDeg: number;
  /** Archetype headgear follow-through scale (1.0 resting, pops with accessoryFlick). */
  readonly accessoryScale: number;
  /** Archetype headgear secondary lift in SVG units (negative = up). */
  readonly accessoryLift: number;
  /** Archetype headgear secondary counter-tilt in degrees. */
  readonly accessoryTilt: number;
  /** Ground shadow scale inversely coupled to bodyY lift. */
  readonly shadowScale: number;
  /** Mood secondary FX progress (0..1). */
  readonly fxProgress: number;
  /** Mood secondary FX visibility (0..1). */
  readonly fxOpacity: number;
}

const SETTLED_POSES: Readonly<Record<BotBeeMood, BotBeePose>> = {
  idle: {
    bodyX: 0,
    bodyY: 0,
    bodyRotate: 0,
    scaleX: 1,
    scaleY: 1,
    uniformScale: 1,
    faceYaw: 0.12,
    facePitch: 0,
    eyeStyle: "oval",
    leftEyeScaleY: 1,
    rightEyeScaleY: 1,
    cheekOpacity: 0.68,
    wingAngle: 0,
    backWingAngle: -4,
    wingScaleY: 1,
    antennaLeftDeg: 0,
    antennaRightDeg: 0,
    accessoryScale: 1,
    accessoryLift: 0,
    accessoryTilt: 0,
    shadowScale: 1,
    fxProgress: 1,
    fxOpacity: 0,
  },
  listening: {
    bodyX: -2.5,
    bodyY: -1,
    bodyRotate: -5,
    scaleX: 1,
    scaleY: 1,
    uniformScale: 1,
    faceYaw: -0.45,
    facePitch: -0.1,
    eyeStyle: "oval",
    leftEyeScaleY: 1.04,
    rightEyeScaleY: 1.04,
    cheekOpacity: 0.78,
    wingAngle: -10,
    backWingAngle: -14,
    wingScaleY: 0.96,
    antennaLeftDeg: -12,
    antennaRightDeg: -6,
    accessoryScale: 1,
    accessoryLift: -0.5,
    accessoryTilt: -2,
    shadowScale: 0.94,
    fxProgress: 0.78,
    fxOpacity: 0.78,
  },
  working: {
    bodyX: 0,
    bodyY: -5,
    bodyRotate: -5,
    scaleX: 1.02,
    scaleY: 0.98,
    uniformScale: 1,
    faceYaw: -0.25,
    facePitch: 0.05,
    eyeStyle: "focused",
    leftEyeScaleY: 1,
    rightEyeScaleY: 1,
    cheekOpacity: 0.6,
    wingAngle: -18,
    backWingAngle: -24,
    wingScaleY: 0.88,
    antennaLeftDeg: -9,
    antennaRightDeg: -4,
    accessoryScale: 1,
    accessoryLift: 0.5,
    accessoryTilt: -2,
    shadowScale: 0.76,
    fxProgress: 0.8,
    fxOpacity: 0.85,
  },
  thinking: {
    bodyX: 1,
    bodyY: -1.5,
    bodyRotate: 6.5,
    scaleX: 1,
    scaleY: 1,
    uniformScale: 1,
    faceYaw: 0.55,
    facePitch: -0.45,
    eyeStyle: "oval",
    leftEyeScaleY: 1,
    rightEyeScaleY: 1,
    cheekOpacity: 0.52,
    wingAngle: 6,
    backWingAngle: 2,
    wingScaleY: 0.95,
    antennaLeftDeg: 4,
    antennaRightDeg: 16,
    accessoryScale: 1,
    accessoryLift: 0,
    accessoryTilt: 2,
    shadowScale: 0.92,
    fxProgress: 1,
    fxOpacity: 0.92,
  },
  celebrating: {
    bodyX: 0,
    bodyY: -2,
    bodyRotate: -2,
    scaleX: 1.02,
    scaleY: 0.98,
    uniformScale: 1,
    faceYaw: 0.08,
    facePitch: -0.1,
    eyeStyle: "happy",
    leftEyeScaleY: 1,
    rightEyeScaleY: 1,
    cheekOpacity: 1,
    wingAngle: -14,
    backWingAngle: -20,
    wingScaleY: 1.02,
    antennaLeftDeg: -10,
    antennaRightDeg: 10,
    accessoryScale: 1,
    accessoryLift: -1,
    accessoryTilt: 0,
    shadowScale: 0.88,
    fxProgress: 0.92,
    fxOpacity: 0.9,
  },
  alert: {
    bodyX: 0,
    bodyY: -3,
    bodyRotate: 0,
    scaleX: 1,
    scaleY: 1.02,
    uniformScale: 1,
    faceYaw: 0,
    facePitch: -0.15,
    eyeStyle: "alert",
    leftEyeScaleY: 1.08,
    rightEyeScaleY: 1.08,
    cheekOpacity: 0.48,
    wingAngle: -20,
    backWingAngle: -26,
    wingScaleY: 1.02,
    antennaLeftDeg: -14,
    antennaRightDeg: 14,
    accessoryScale: 1.02,
    accessoryLift: -1,
    accessoryTilt: 0,
    shadowScale: 0.86,
    fxProgress: 1,
    fxOpacity: 1,
  },
  error: {
    bodyX: 0,
    bodyY: 1.5,
    bodyRotate: -6,
    scaleX: 1.03,
    scaleY: 0.96,
    uniformScale: 1,
    faceYaw: -0.35,
    facePitch: 0.2,
    eyeStyle: "wince",
    leftEyeScaleY: 1,
    rightEyeScaleY: 1,
    cheekOpacity: 0.35,
    wingAngle: 15,
    backWingAngle: 11,
    wingScaleY: 0.86,
    antennaLeftDeg: 12,
    antennaRightDeg: 28,
    accessoryScale: 1,
    accessoryLift: 0.5,
    accessoryTilt: -4,
    shadowScale: 1.04,
    fxProgress: 0.88,
    fxOpacity: 0.88,
  },
  sleeping: {
    bodyX: 0,
    bodyY: 2.5,
    bodyRotate: 2.5,
    scaleX: 1.05,
    scaleY: 0.95,
    uniformScale: 1,
    faceYaw: 0.1,
    facePitch: 0.25,
    eyeStyle: "slit",
    leftEyeScaleY: 1,
    rightEyeScaleY: 1,
    cheekOpacity: 0.58,
    wingAngle: 22,
    backWingAngle: 17,
    wingScaleY: 0.72,
    antennaLeftDeg: 15,
    antennaRightDeg: 20,
    accessoryScale: 1,
    accessoryLift: 1,
    accessoryTilt: 2,
    shadowScale: 1.08,
    fxProgress: 0.9,
    fxOpacity: 0.9,
  },
};

/** Exact resting pose rendered at static rest and converged onto at frame 59 of Remotion playback. */
export function settledBotBeePose(mood: BotBeeMood): BotBeePose {
  return SETTLED_POSES[mood];
}

export function clampUnit(value: number): number {
  return value < 0 ? 0 : value > 1 ? 1 : value;
}

function lerpNumber(from: number, to: number, t: number): number {
  return from + (to - from) * t;
}

/** Area-conserving squash & stretch helper (sx * sy ≈ 1.0). Positive = stretch, negative = squash. */
export function squashStretch(amount: number): { readonly sx: number; readonly sy: number } {
  const sy = Math.max(0.75, 1 + amount);
  const sx = 1 / Math.sqrt(sy);
  return { sx, sy };
}

/** Slot 3 8-point compass sparkle ring dot with clockwise traveling Gaussian scale wave (1.0x <-> 1.85x). */
export function computeSparkleDot(
  index: number,
  ringProgress: number,
  waveDeg: number,
  radius = 46,
): { readonly x: number; readonly y: number; readonly scale: number } {
  const angleDeg = index * 45 - 90;
  const rad = (angleDeg * Math.PI) / 180;
  const diff = Math.abs(((((angleDeg - waveDeg) % 360) + 540) % 360) - 180);
  const waveBoost = Math.exp(-(diff * diff) / (2 * 38 * 38));
  const dotScale = ringProgress * (0.62 + 0.54 * waveBoost);
  const r = radius * ringProgress;
  return {
    x: 64 + Math.cos(rad) * r,
    y: 64 + Math.sin(rad) * r,
    scale: Math.max(0, dotScale),
  };
}

export function interpolateBotBeePose(
  from: BotBeePose,
  to: BotBeePose,
  progress: number,
): BotBeePose {
  const t = clampUnit(progress);
  return {
    bodyX: lerpNumber(from.bodyX, to.bodyX, t),
    bodyY: lerpNumber(from.bodyY, to.bodyY, t),
    bodyRotate: lerpNumber(from.bodyRotate, to.bodyRotate, t),
    scaleX: lerpNumber(from.scaleX, to.scaleX, t),
    scaleY: lerpNumber(from.scaleY, to.scaleY, t),
    uniformScale: lerpNumber(from.uniformScale, to.uniformScale, t),
    faceYaw: lerpNumber(from.faceYaw, to.faceYaw, t),
    facePitch: lerpNumber(from.facePitch, to.facePitch, t),
    eyeStyle: t < 0.5 ? from.eyeStyle : to.eyeStyle,
    leftEyeScaleY: lerpNumber(from.leftEyeScaleY, to.leftEyeScaleY, t),
    rightEyeScaleY: lerpNumber(from.rightEyeScaleY, to.rightEyeScaleY, t),
    cheekOpacity: lerpNumber(from.cheekOpacity, to.cheekOpacity, t),
    wingAngle: lerpNumber(from.wingAngle, to.wingAngle, t),
    backWingAngle: lerpNumber(from.backWingAngle, to.backWingAngle, t),
    wingScaleY: lerpNumber(from.wingScaleY, to.wingScaleY, t),
    antennaLeftDeg: lerpNumber(from.antennaLeftDeg, to.antennaLeftDeg, t),
    antennaRightDeg: lerpNumber(from.antennaRightDeg, to.antennaRightDeg, t),
    accessoryScale: lerpNumber(from.accessoryScale, to.accessoryScale, t),
    accessoryLift: lerpNumber(from.accessoryLift, to.accessoryLift, t),
    accessoryTilt: lerpNumber(from.accessoryTilt, to.accessoryTilt, t),
    shadowScale: lerpNumber(from.shadowScale, to.shadowScale, t),
    fxProgress: lerpNumber(from.fxProgress, to.fxProgress, t),
    fxOpacity: lerpNumber(from.fxOpacity, to.fxOpacity, t),
  };
}
