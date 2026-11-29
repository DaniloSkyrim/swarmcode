// Fork: a bot drawn as a honeycomb cell in its colour, wearing its emoji, its initials, or two eyes.
import type { BotActivityStatus, BotAvatar } from "@t3tools/contracts";
import { Text, View } from "react-native";
import Svg, { Circle, Polygon } from "react-native-svg";

import { swarmBotActivityColor, swarmBotCellColor, useSwarmBotPalette } from "./swarm-bot-palette";

/** A pointy-top hexagon in a unit box, its corners softened by a round stroke. */
const HEX_POINTS = "50,6 88,28 88,72 50,94 12,72 12,28";

export function BotCell(props: {
  readonly avatar: BotAvatar;
  readonly size: number;
  /** Draws a ring in the ground colour, for cells that overlap in a stack. */
  readonly ringed?: boolean;
  readonly activity?: BotActivityStatus;
  /** The colour behind the cell, for its ring and status dot. Defaults to the ground. */
  readonly surface?: string;
}) {
  const palette = useSwarmBotPalette();
  const fill = swarmBotCellColor(props.avatar.color);
  const surface = props.surface ?? palette.ground;
  const { size, avatar } = props;
  const glyph =
    avatar.kind === "emoji"
      ? avatar.value
      : avatar.kind === "monogram"
        ? avatar.value.slice(0, 2).toUpperCase()
        : null;
  const dot = Math.max(6, Math.round(size * 0.26));
  return (
    <View style={{ width: size, height: size }} accessible={false}>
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
        {glyph === null ? (
          <>
            <Circle cx={39} cy={47} r={7} fill={palette.onHoney} />
            <Circle cx={61} cy={47} r={7} fill={palette.onHoney} />
          </>
        ) : null}
      </Svg>
      {glyph === null ? null : (
        <View
          pointerEvents="none"
          style={{
            position: "absolute",
            inset: 0,
            alignItems: "center",
            justifyContent: "center",
          }}
        >
          <Text
            allowFontScaling={false}
            style={{
              color: palette.onHoney,
              fontSize: size * (avatar.kind === "emoji" ? 0.46 : 0.34),
              fontWeight: "800",
            }}
          >
            {glyph}
          </Text>
        </View>
      )}
      {props.activity === undefined || props.activity === "idle" ? null : (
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
            backgroundColor: swarmBotActivityColor(props.activity, palette),
          }}
        />
      )}
    </View>
  );
}
