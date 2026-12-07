// Fork: a bot drawn as a honeycomb cell in its colour, wearing its emoji, its initials, or two eyes,
// accented with Swarmcode's shared bee personality (archetype crest + wing tint) and a bounded one-shot spring.
import { presenceStateToLegacyActivity } from "@t3tools/client-runtime/agy/selectors";
import type { AgyBotPresenceState, BotAvatar, BotBeePersonality } from "@t3tools/contracts";
import {
  SWARMCODE_BEE_DNA,
  resolveBotBeeMood,
  resolveBotBeePersonality,
  type BotActivityStatus,
  type BotBeeArchetype,
  type BotBeeIdentitySource,
  type BotBeeMood,
  type BotBeeWingPalette,
} from "@t3tools/shared/beePersonality";
import { useEffect, useRef, useState } from "react";
import { Animated, Text, View } from "react-native";
import Svg, { Circle, Ellipse, G, Path, Polygon, Rect } from "react-native-svg";

import { useReduceMotionEnabled } from "../../lib/appState";
import {
  swarmBotActivityColor,
  swarmBotPresenceColor,
  useSwarmBotPalette,
} from "./swarm-bot-palette";

/** A pointy-top hexagon in a unit box, its corners softened by a round stroke. */
const HEX_POINTS = "50,6 88,28 88,72 50,94 12,72 12,28";

export interface BotCellProps {
  readonly avatar: BotAvatar;
  readonly size: number;
  /** Bot metadata used to derive deterministic bee archetype & wing tint. */
  readonly bot?: BotBeeIdentitySource | null;
  /** Explicit bee personality override (takes precedence over `bot?.bee`). */
  readonly bee?: BotBeePersonality | null;
  /** Draws a ring in the ground colour, for cells that overlap in a stack. */
  readonly ringed?: boolean;
  readonly activity?: BotActivityStatus;
  /** Optional 6-state Bots v2 presence state; drives status dot color and bee mood. */
  readonly presenceState?: AgyBotPresenceState;
  readonly archivedAt?: string | null;
  /** The colour behind the cell, for its ring and status dot. Defaults to the ground. */
  readonly surface?: string;
  /** Render subtle wing tints and archetype accents (defaults to true when `bot` or `bee` is passed). */
  readonly showPersonality?: boolean;
  /** Increment to play a single bounded one-shot spring settle (e.g. when picking traits in the editor). */
  readonly pulseKey?: number;
}

function renderWingAccents(wingPalette: BotBeeWingPalette, compact: boolean) {
  if (compact) {
    return (
      <G>
        <Ellipse
          cx={37}
          cy={23}
          rx={8}
          ry={4}
          rotation={-24}
          origin="37, 23"
          fill={wingPalette.fill}
          fillOpacity={0.8}
        />
        <Ellipse
          cx={63}
          cy={23}
          rx={8}
          ry={4}
          rotation={24}
          origin="63, 23"
          fill={wingPalette.fill}
          fillOpacity={0.8}
        />
      </G>
    );
  }
  return (
    <G>
      <Ellipse
        cx={34}
        cy={26}
        rx={11.5}
        ry={6.2}
        rotation={-26}
        origin="34, 26"
        fill={wingPalette.fill}
        fillOpacity={0.88}
        stroke={wingPalette.shadow}
        strokeWidth={2}
      />
      <Ellipse
        cx={66}
        cy={26}
        rx={11.5}
        ry={6.2}
        rotation={26}
        origin="66, 26"
        fill={wingPalette.fill}
        fillOpacity={0.88}
        stroke={wingPalette.shadow}
        strokeWidth={2}
      />
      <Path
        d="M28 24 Q33 21 38 23 M72 24 Q67 21 62 23"
        fill="none"
        stroke={wingPalette.shine}
        strokeWidth={1.8}
        strokeLinecap="round"
        opacity={0.85}
      />
    </G>
  );
}

function renderEyes(mood: BotBeeMood, eyeColor: string, hasPersonality: boolean) {
  const cy = hasPersonality ? 53 : 47;
  if (mood === "sleeping") {
    return (
      <G>
        <Path
          d={`M32 ${cy} Q39 ${cy + 5} 46 ${cy}`}
          fill="none"
          stroke={eyeColor}
          strokeWidth={3.4}
          strokeLinecap="round"
        />
        <Path
          d={`M54 ${cy} Q61 ${cy + 5} 68 ${cy}`}
          fill="none"
          stroke={eyeColor}
          strokeWidth={3.4}
          strokeLinecap="round"
        />
      </G>
    );
  }
  if (mood === "error") {
    return (
      <G>
        <Path
          d={`M34 ${cy - 4} L43 ${cy} L34 ${cy + 4}`}
          fill="none"
          stroke={eyeColor}
          strokeWidth={3.2}
          strokeLinecap="round"
          strokeLinejoin="round"
        />
        <Path
          d={`M66 ${cy - 4} L57 ${cy} L66 ${cy + 4}`}
          fill="none"
          stroke={eyeColor}
          strokeWidth={3.2}
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      </G>
    );
  }
  const radius = mood === "alert" ? 7.6 : 6.8;
  return (
    <G>
      <Circle cx={39} cy={cy} r={radius} fill={eyeColor} />
      <Circle cx={61} cy={cy} r={radius} fill={eyeColor} />
      {hasPersonality ? (
        <>
          <Circle cx={36.8} cy={cy - 2.3} r={2.2} fill={SWARMCODE_BEE_DNA.eyeGlint} />
          <Circle cx={58.8} cy={cy - 2.3} r={2.2} fill={SWARMCODE_BEE_DNA.eyeGlint} />
          <Ellipse
            cx={29}
            cy={cy + 8}
            rx={4.2}
            ry={2.4}
            fill={SWARMCODE_BEE_DNA.cheek}
            opacity={0.62}
          />
          <Ellipse
            cx={71}
            cy={cy + 8}
            rx={4.2}
            ry={2.4}
            fill={SWARMCODE_BEE_DNA.cheek}
            opacity={0.62}
          />
        </>
      ) : null}
      {mood === "working" ? (
        <>
          <Path
            d={`M32 ${cy - 8.5} L46 ${cy - 6}`}
            stroke={eyeColor}
            strokeWidth={2.6}
            strokeLinecap="round"
          />
          <Path
            d={`M68 ${cy - 8.5} L54 ${cy - 6}`}
            stroke={eyeColor}
            strokeWidth={2.6}
            strokeLinecap="round"
          />
        </>
      ) : null}
    </G>
  );
}

/**
 * Subtle archetype emblem matching Web's `BOT_BEE_ARCHETYPE_SPECS`:
 * positioned around the eyes when showing bee eyes, or tucked at the lower hex crest when showing
 * a monogram/emoji so text stays legible.
 */
function renderArchetypeAccent(
  archetype: BotBeeArchetype,
  accentHex: string,
  secondaryHex: string,
  forGlyph: boolean,
) {
  if (forGlyph) {
    switch (archetype) {
      case "worker":
        return (
          <G>
            <Path
              d="M38 77 C41 72 59 72 62 77 L60 81 L40 81 Z"
              fill={accentHex}
              stroke={SWARMCODE_BEE_DNA.outline}
              strokeWidth={2.2}
              strokeLinejoin="round"
            />
          </G>
        );
      case "scout":
        return (
          <G>
            <Circle
              cx={44}
              cy={77}
              r={4.2}
              fill={accentHex}
              stroke={SWARMCODE_BEE_DNA.outline}
              strokeWidth={2}
            />
            <Circle
              cx={56}
              cy={77}
              r={4.2}
              fill={accentHex}
              stroke={SWARMCODE_BEE_DNA.outline}
              strokeWidth={2}
            />
          </G>
        );
      case "queen":
        return (
          <G>
            <Path
              d="M40 81 L39 73 L45 77 L50 71 L55 77 L61 73 L60 81 Z"
              fill={SWARMCODE_BEE_DNA.bodyPrimary}
              stroke={SWARMCODE_BEE_DNA.outline}
              strokeWidth={2}
              strokeLinejoin="round"
            />
            <Circle cx={50} cy={78} r={1.8} fill={secondaryHex} />
          </G>
        );
      case "guard":
        return (
          <G>
            <Polygon
              points="50,70 57,74 57,80 50,84 43,80 43,74"
              fill={accentHex}
              stroke={SWARMCODE_BEE_DNA.outline}
              strokeWidth={2}
              strokeLinejoin="round"
            />
            <Polygon
              points="50,73 53.5,75.2 53.5,78.8 50,81 46.5,78.8 46.5,75.2"
              fill={secondaryHex}
            />
          </G>
        );
      case "alchemist":
        return (
          <G>
            <Circle
              cx={50}
              cy={77}
              r={5.2}
              fill={accentHex}
              fillOpacity={0.55}
              stroke={SWARMCODE_BEE_DNA.outline}
              strokeWidth={2}
            />
            <Circle cx={48.2} cy={75.2} r={1.4} fill={SWARMCODE_BEE_DNA.eyeGlint} />
          </G>
        );
      case "pollinator":
        return (
          <G>
            <Rect
              x={42}
              y={72}
              width={16}
              height={10.5}
              rx={2.5}
              fill={accentHex}
              stroke={SWARMCODE_BEE_DNA.outline}
              strokeWidth={2}
            />
            <Path
              d="M42.5 74.5 L50 79 L57.5 74.5"
              fill="none"
              stroke={SWARMCODE_BEE_DNA.outline}
              strokeWidth={1.8}
              strokeLinejoin="round"
            />
            <Circle cx={50} cy={78.5} r={1.6} fill={secondaryHex} />
          </G>
        );
    }
  }

  switch (archetype) {
    case "worker":
      return (
        <G>
          <Path
            d="M32 41 C36 31 64 31 68 41 L70 44 L30 44 Z"
            fill={accentHex}
            stroke={SWARMCODE_BEE_DNA.outline}
            strokeWidth={2.6}
            strokeLinejoin="round"
          />
          <Path
            d="M34 42 Q50 38 66 42"
            fill="none"
            stroke={SWARMCODE_BEE_DNA.bodyHighlight}
            strokeWidth={2}
            strokeLinecap="round"
          />
        </G>
      );
    case "scout":
      return (
        <G>
          <Path
            d="M28 42 Q50 36 72 42"
            fill="none"
            stroke={SWARMCODE_BEE_DNA.outline}
            strokeWidth={2.8}
            strokeLinecap="round"
          />
          <Circle
            cx={41}
            cy={40}
            r={6}
            fill={accentHex}
            stroke={SWARMCODE_BEE_DNA.outline}
            strokeWidth={2.4}
          />
          <Circle
            cx={59}
            cy={40}
            r={6}
            fill={accentHex}
            stroke={SWARMCODE_BEE_DNA.outline}
            strokeWidth={2.4}
          />
          <Path
            d="M38.5 38.5 L42 37 M56.5 38.5 L60 37"
            stroke={SWARMCODE_BEE_DNA.eyeGlint}
            strokeWidth={1.7}
            strokeLinecap="round"
          />
        </G>
      );
    case "queen":
      return (
        <G>
          <Path
            d="M36 40 L34 27 L43 34 L50 23 L57 34 L66 27 L64 40 Z"
            fill={SWARMCODE_BEE_DNA.bodyPrimary}
            stroke={SWARMCODE_BEE_DNA.outline}
            strokeWidth={2.4}
            strokeLinejoin="round"
          />
          <Circle cx={50} cy={35.5} r={2.3} fill={secondaryHex} />
        </G>
      );
    case "guard":
      return (
        <G>
          <Polygon
            points="50,67 59,72 59,80 50,85 41,80 41,72"
            fill={accentHex}
            stroke={SWARMCODE_BEE_DNA.outline}
            strokeWidth={2.4}
            strokeLinejoin="round"
          />
          <Polygon
            points="50,71 54.5,73.5 54.5,78.5 50,81 45.5,78.5 45.5,73.5"
            fill={secondaryHex}
          />
        </G>
      );
    case "alchemist":
      return (
        <G>
          <Circle
            cx={61}
            cy={53}
            r={10}
            fill={accentHex}
            fillOpacity={0.28}
            stroke={SWARMCODE_BEE_DNA.outline}
            strokeWidth={2.4}
          />
          <Path
            d="M71 55 Q75 61 72 68"
            fill="none"
            stroke={SWARMCODE_BEE_DNA.outline}
            strokeWidth={2}
            strokeLinecap="round"
          />
          <Circle cx={56} cy={47.5} r={1.8} fill={SWARMCODE_BEE_DNA.eyeGlint} />
        </G>
      );
    case "pollinator":
      return (
        <G>
          <Rect
            x={40}
            y={69}
            width={20}
            height={13}
            rx={3}
            fill={accentHex}
            stroke={SWARMCODE_BEE_DNA.outline}
            strokeWidth={2.4}
          />
          <Path
            d="M41 72 L50 78 L59 72"
            fill="none"
            stroke={SWARMCODE_BEE_DNA.outline}
            strokeWidth={2}
            strokeLinejoin="round"
          />
          <Circle cx={50} cy={77.5} r={2} fill={secondaryHex} />
        </G>
      );
  }
}

export function BotCell(props: BotCellProps) {
  const palette = useSwarmBotPalette();
  const reduceMotion = useReduceMotionEnabled();
  const showPersonality =
    props.showPersonality ?? (props.bot !== undefined || props.bee !== undefined);
  const personality = resolveBotBeePersonality({
    ...props.bot,
    avatar: props.avatar,
    ...(props.bee !== undefined ? { bee: props.bee } : {}),
  });
  const effectiveActivity =
    props.presenceState !== undefined
      ? presenceStateToLegacyActivity(props.presenceState)
      : props.activity;
  const mood = resolveBotBeeMood({
    activity: effectiveActivity,
    archivedAt: props.archivedAt,
  });
  const indicatorColor =
    props.presenceState !== undefined
      ? props.presenceState === "idle"
        ? null
        : swarmBotPresenceColor(props.presenceState, palette)
      : props.activity === undefined || props.activity === "idle"
        ? null
        : swarmBotActivityColor(props.activity, palette);
  const fill = personality.cellColor;
  const surface = props.surface ?? palette.ground;
  const { size, avatar } = props;
  const glyph =
    avatar.kind === "emoji"
      ? avatar.value
      : avatar.kind === "monogram"
        ? avatar.value.slice(0, 2).toUpperCase()
        : null;
  const dot = Math.max(6, Math.round(size * 0.26));

  // Bounded one-shot native-driver spring on trait/activity transitions (never loops).
  const [settleScale] = useState(() => new Animated.Value(1));
  const springSignature = `${personality.archetype}:${personality.wingTint}:${mood}:${props.pulseKey ?? 0}`;
  const previousSignatureRef = useRef<string | null>(null);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- drives React Native's native Animated.spring on trait or activity change
  useEffect(() => {
    const previous = previousSignatureRef.current;
    previousSignatureRef.current = springSignature;
    if (previous === null || previous === springSignature || reduceMotion) return;
    settleScale.setValue(0.92);
    const animation = Animated.spring(settleScale, {
      toValue: 1,
      tension: 260,
      friction: 14,
      useNativeDriver: true,
    });
    animation.start();
    return () => {
      animation.stop();
    };
  }, [reduceMotion, settleScale, springSignature]);

  return (
    <Animated.View
      style={{ width: size, height: size, transform: [{ scale: settleScale }] }}
      accessible={false}
    >
      <Svg width={size} height={size} viewBox="0 0 100 100">
        {props.ringed ? (
          <Polygon
            points={HEX_POINTS}
            fill={surface}
            stroke={surface}
            strokeWidth={22}
            strokeLinejoin="round"
          />
        ) : null}
        <Polygon
          points={HEX_POINTS}
          fill={fill}
          stroke={fill}
          strokeWidth={12}
          strokeLinejoin="round"
        />
        {showPersonality && size >= 24
          ? renderWingAccents(personality.wingPalette, size < 36)
          : null}
        {glyph === null ? renderEyes(mood, palette.onHoney, showPersonality) : null}
        {showPersonality && size >= 28
          ? renderArchetypeAccent(
              personality.archetype,
              personality.spec.accentHex,
              personality.spec.secondaryHex,
              glyph !== null,
            )
          : null}
      </Svg>
      {glyph === null ? null : (
        <View
          pointerEvents="none"
          style={{
            position: "absolute",
            inset: 0,
            alignItems: "center",
            justifyContent: "center",
            paddingBottom: showPersonality && size >= 28 ? Math.round(size * 0.08) : 0,
          }}
        >
          <Text
            allowFontScaling={false}
            style={{
              color: palette.onHoney,
              fontSize: size * (avatar.kind === "emoji" ? 0.44 : 0.33),
              fontWeight: "800",
            }}
          >
            {glyph}
          </Text>
        </View>
      )}
      {indicatorColor === null ? null : (
        <View
          style={{
            position: "absolute",
            right: -1,
            bottom: 0,
            width: dot,
            height: dot,
            borderRadius: dot / 2,
            borderWidth: 2,
            borderColor: surface,
            backgroundColor: indicatorColor,
          }}
        />
      )}
    </Animated.View>
  );
}
