import {
  BOT_BEE_ARCHETYPE_SPECS,
  BOT_BEE_VIEWBOX_SIZE,
  BOT_BEE_WING_PALETTES,
  SWARMCODE_BEE_DNA,
  settledBotBeePose,
  type BotBeeAlertKind,
  type BotBeeArchetype,
  type BotBeeEyeStyle,
  type BotBeeMood,
  type BotBeePose,
  type BotBeeWingTint,
} from "@t3tools/shared/beePersonality";
import { useId } from "react";

import { cn } from "~/lib/utils";

const HEX_CELL_PATH = "M64 7 L111 34 L111 94 L64 121 L17 94 L17 34 Z";
const PIXEL_Z_PATH = "M0 0h5v1h-5zM3 1h1v1h-1zM2 2h1v1h-1zM1 3h1v1h-1zM0 4h5v1h-5z";
/** Plump bottom-weighted squircle bee body capsule resting on ground line y=92. */
const BEE_BODY_PATH =
  "M30 69 C30 49 44 41 64 41 C84 41 98 49 98 69 C98 85 86 92 64 92 C42 92 30 85 30 69 Z";

export interface BotBeeArtProps {
  readonly archetype: BotBeeArchetype;
  readonly wingTint: BotBeeWingTint;
  readonly cellColor: string;
  readonly mood: BotBeeMood;
  readonly pose?: BotBeePose | undefined;
  readonly alertKind?: BotBeeAlertKind | null | undefined;
  /** Render inside the Swarmcode pointy-top honeycomb badge (default true). */
  readonly framed?: boolean | undefined;
  /** Rendered pixel width/height; omit to fill parent container cleanly. */
  readonly size?: number | undefined;
  /** Compact rendering suppresses fine FX details for <= 28px micro icons. */
  readonly detailLevel?: "micro" | "full" | undefined;
  /** Hide built-in mood FX when a Remotion composition layers dedicated Sequence FX. */
  readonly hideStaticFx?: boolean | undefined;
  readonly decorative?: boolean | undefined;
  readonly label?: string | undefined;
  readonly className?: string | undefined;
}

function renderSingleEye(
  cx: number,
  cy: number,
  scaleX: number,
  scaleY: number,
  style: BotBeeEyeStyle,
  side: "left" | "right",
  isMicro: boolean,
) {
  const rx = 4.9 * scaleX;
  const ry = 8.9;
  const clampedScaleY = Math.max(0.08, scaleY);

  if (style === "happy" || (style === "wink" && side === "left")) {
    const w = 7.4 * scaleX;
    const h = 6.2;
    return (
      <path
        d={`M${(cx - w).toFixed(1)} ${(cy + 2.2).toFixed(1)} Q${cx.toFixed(1)} ${(cy - h).toFixed(1)} ${(cx + w).toFixed(1)} ${(cy + 2.2).toFixed(1)}`}
        fill="none"
        stroke={SWARMCODE_BEE_DNA.outline}
        strokeWidth={4.2}
        strokeLinecap="round"
      />
    );
  }

  if (style === "slit" || (style === "wink" && side === "right")) {
    const w = 6.2 * scaleX;
    return (
      <rect
        x={cx - w}
        y={cy - 1.7}
        width={w * 2}
        height={3.4}
        rx={1.7}
        fill={SWARMCODE_BEE_DNA.outline}
      />
    );
  }

  if (style === "wince") {
    const dir = side === "left" ? 1 : -1;
    const w = 5.4 * scaleX;
    return (
      <path
        d={`M${(cx - dir * w).toFixed(1)} ${(cy - 4.4).toFixed(1)} L${(cx + dir * w * 0.7).toFixed(1)} ${cy.toFixed(1)} L${(cx - dir * w).toFixed(1)} ${(cy + 4.4).toFixed(1)}`}
        fill="none"
        stroke={SWARMCODE_BEE_DNA.outline}
        strokeWidth={3.6}
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    );
  }

  if (style === "dot") {
    const dotR = 5.3;
    return (
      <g
        transform={`translate(${cx.toFixed(2)} ${cy.toFixed(2)}) scale(${scaleX.toFixed(3)} ${clampedScaleY.toFixed(3)}) translate(${(-cx).toFixed(2)} ${(-cy).toFixed(2)})`}
      >
        <circle cx={cx} cy={cy} r={dotR} fill={SWARMCODE_BEE_DNA.outline} />
        {!isMicro ? (
          <circle cx={cx - 1.6} cy={cy - 1.8} r={1.6} fill={SWARMCODE_BEE_DNA.eyeGlint} />
        ) : null}
      </g>
    );
  }

  const effectiveRy = style === "alert" ? ry * 1.08 : ry;
  return (
    <g
      transform={`translate(${cx.toFixed(2)} ${cy.toFixed(2)}) scale(1 ${clampedScaleY.toFixed(3)}) translate(${(-cx).toFixed(2)} ${(-cy).toFixed(2)})`}
    >
      <rect
        x={cx - rx}
        y={cy - effectiveRy}
        width={rx * 2}
        height={effectiveRy * 2}
        rx={rx}
        fill={SWARMCODE_BEE_DNA.outline}
      />
      {clampedScaleY > 0.35 ? (
        <circle
          cx={cx - rx * 0.25}
          cy={cy - effectiveRy * 0.34}
          r={Math.max(1.5, rx * 0.38)}
          fill={SWARMCODE_BEE_DNA.eyeGlint}
        />
      ) : null}
      {style === "focused" ? (
        <path
          d={
            side === "left"
              ? `M${(cx - rx - 1.5).toFixed(1)} ${(cy - effectiveRy - 1.2).toFixed(1)} L${(cx + rx + 1.8).toFixed(1)} ${(cy - effectiveRy + 2.4).toFixed(1)}`
              : `M${(cx - rx - 1.8).toFixed(1)} ${(cy - effectiveRy + 2.4).toFixed(1)} L${(cx + rx + 1.5).toFixed(1)} ${(cy - effectiveRy - 1.2).toFixed(1)}`
          }
          stroke={SWARMCODE_BEE_DNA.outline}
          strokeWidth={3.2}
          strokeLinecap="round"
        />
      ) : null}
    </g>
  );
}

function renderAccessory(archetype: BotBeeArchetype, faceOffsetX: number, pose: BotBeePose) {
  const spec = BOT_BEE_ARCHETYPE_SPECS[archetype];
  const parallaxX = faceOffsetX * 1.15;
  const yawForeshorten = Math.max(0.74, Math.cos(pose.faceYaw * 0.65));
  const pivotX = archetype === "pollinator" ? 78 : 64;
  const pivotY = archetype === "pollinator" ? 79 : archetype === "alchemist" ? 68 : 42;
  const accTransform = `translate(${parallaxX.toFixed(2)} ${pose.accessoryLift.toFixed(2)}) translate(${pivotX} ${pivotY}) rotate(${pose.accessoryTilt.toFixed(2)}) scale(${(pose.accessoryScale * yawForeshorten).toFixed(3)} ${pose.accessoryScale.toFixed(3)}) translate(${-pivotX} ${-pivotY})`;

  switch (archetype) {
    case "worker":
      return (
        <g transform={accTransform} data-bee-accessory="visor">
          <path
            d="M41 47 C43 32 52 29 64 29 C76 29 85 32 87 47 Z"
            fill={spec.accentHex}
            stroke={SWARMCODE_BEE_DNA.outline}
            strokeWidth={3.6}
            strokeLinejoin="round"
          />
          <path
            d="M36 47 L92 47"
            stroke={SWARMCODE_BEE_DNA.outline}
            strokeWidth={4.4}
            strokeLinecap="round"
          />
          <path
            d="M49 34 L79 34"
            stroke={SWARMCODE_BEE_DNA.bodyHighlight}
            strokeWidth={2.6}
            strokeLinecap="round"
          />
          <rect x={60.5} y={31} width={7} height={13} rx={2.5} fill={spec.secondaryHex} />
        </g>
      );
    case "scout":
      return (
        <g transform={accTransform} data-bee-accessory="goggles">
          <path
            d="M38 48 Q64 41 90 48"
            fill="none"
            stroke={SWARMCODE_BEE_DNA.outline}
            strokeWidth={4}
            strokeLinecap="round"
          />
          <circle
            cx={52}
            cy={46}
            r={8.5}
            fill={spec.accentHex}
            stroke={SWARMCODE_BEE_DNA.outline}
            strokeWidth={3.2}
          />
          <circle
            cx={76}
            cy={46}
            r={8.5}
            fill={spec.accentHex}
            stroke={SWARMCODE_BEE_DNA.outline}
            strokeWidth={3.2}
          />
          <circle
            cx={52}
            cy={46}
            r={5.2}
            fill="none"
            stroke={SWARMCODE_BEE_DNA.bodyPrimary}
            strokeWidth={1.8}
          />
          <circle
            cx={76}
            cy={46}
            r={5.2}
            fill="none"
            stroke={SWARMCODE_BEE_DNA.bodyPrimary}
            strokeWidth={1.8}
          />
          <path
            d="M49 44 L53 41.5 M73 44 L77 41.5"
            stroke={SWARMCODE_BEE_DNA.eyeGlint}
            strokeWidth={2}
            strokeLinecap="round"
          />
        </g>
      );
    case "queen":
      return (
        <g transform={accTransform} data-bee-accessory="crown">
          <path
            d="M46 44 L43 26 L55 34 L64 21 L73 34 L85 26 L82 44 Z"
            fill={SWARMCODE_BEE_DNA.bodyPrimary}
            stroke={SWARMCODE_BEE_DNA.outline}
            strokeWidth={3.4}
            strokeLinejoin="round"
          />
          <path
            d="M47 41 L81 41"
            stroke={SWARMCODE_BEE_DNA.bodyShadow}
            strokeWidth={3}
            strokeLinecap="round"
          />
          <circle cx={64} cy={35} r={3.1} fill={spec.secondaryHex} />
        </g>
      );
    case "guard":
      return (
        <g transform={accTransform} data-bee-accessory="shield">
          <path
            d="M38 49 Q64 42 90 49"
            fill="none"
            stroke={SWARMCODE_BEE_DNA.outline}
            strokeWidth={4.2}
            strokeLinecap="round"
          />
          <polygon
            points="64,29 75,35 75,47 64,54 53,47 53,35"
            fill={spec.accentHex}
            stroke={SWARMCODE_BEE_DNA.outline}
            strokeWidth={3.2}
            strokeLinejoin="round"
          />
          <polygon points="64,34 70,38 70,45 64,49 58,45 58,38" fill={spec.secondaryHex} />
        </g>
      );
    case "alchemist":
      return (
        <g transform={accTransform} data-bee-accessory="monocle">
          {/* Single chromatic emerald accent echoing Slot 5's emerald leaf discipline */}
          <circle
            cx={75}
            cy={69}
            r={11.2}
            fill={spec.accentHex}
            fillOpacity={0.28}
            stroke={spec.accentHex}
            strokeWidth={3}
          />
          <circle
            cx={75}
            cy={69}
            r={12.4}
            fill="none"
            stroke={SWARMCODE_BEE_DNA.outline}
            strokeWidth={1.8}
          />
          <path
            d="M86 71 Q91 77 88 85"
            fill="none"
            stroke={SWARMCODE_BEE_DNA.bodyShadow}
            strokeWidth={2.4}
            strokeLinecap="round"
          />
          <circle
            cx={79}
            cy={37}
            r={4}
            fill={spec.accentHex}
            stroke={SWARMCODE_BEE_DNA.outline}
            strokeWidth={2.2}
          />
          <circle cx={85} cy={29} r={2.3} fill={spec.secondaryHex} />
        </g>
      );
    case "pollinator":
      return (
        <g transform={accTransform} data-bee-accessory="satchel">
          <path
            d="M42 50 Q62 67 80 80"
            fill="none"
            stroke={SWARMCODE_BEE_DNA.outline}
            strokeWidth={3.4}
            strokeLinecap="round"
          />
          <rect
            x={69}
            y={73}
            width={20}
            height={15}
            rx={4}
            fill={spec.accentHex}
            stroke={SWARMCODE_BEE_DNA.outline}
            strokeWidth={3}
          />
          <path
            d="M69 76 L79 82 L89 76"
            fill="none"
            stroke={SWARMCODE_BEE_DNA.outline}
            strokeWidth={2.4}
            strokeLinejoin="round"
          />
          <circle cx={79} cy={82} r={2.4} fill={spec.secondaryHex} />
        </g>
      );
  }
}

function renderSparkle(cx: number, cy: number, scale: number, fill: string, center: string) {
  return (
    <g transform={`translate(${cx.toFixed(1)} ${cy.toFixed(1)}) scale(${scale.toFixed(2)})`}>
      <path d="M0 -6 L1.8 -1.8 L6 0 L1.8 1.8 L0 6 L-1.8 1.8 L-6 0 L-1.8 -1.8 Z" fill={fill} />
      <circle cx={0} cy={0} r={1.6} fill={center} />
    </g>
  );
}

function renderStaticMoodFx(mood: BotBeeMood, pose: BotBeePose, alertKind: BotBeeAlertKind | null) {
  if (pose.fxOpacity <= 0.02) return null;

  switch (mood) {
    case "working":
      return (
        <g opacity={pose.fxOpacity} data-bee-fx="working">
          {renderSparkle(
            102,
            46,
            0.95,
            SWARMCODE_BEE_DNA.sparkleGold,
            SWARMCODE_BEE_DNA.sparkleLight,
          )}
          {renderSparkle(107, 66, 0.7, SWARMCODE_BEE_DNA.sparkleViolet, SWARMCODE_BEE_DNA.eyeGlint)}
        </g>
      );
    case "listening":
      return (
        <g
          opacity={pose.fxOpacity}
          fill="none"
          stroke={SWARMCODE_BEE_DNA.wingShadow}
          strokeWidth={3.2}
          strokeLinecap="round"
          data-bee-fx="listening"
        >
          <path d="M22 48 Q16 58 22 68" />
          <path d="M15 44 Q7 58 15 72" opacity={0.65} />
        </g>
      );
    case "thinking":
      return (
        <g opacity={pose.fxOpacity} data-bee-fx="thinking">
          <circle
            cx={86}
            cy={24}
            r={4.2}
            fill={SWARMCODE_BEE_DNA.bodyPrimary}
            stroke={SWARMCODE_BEE_DNA.outline}
            strokeWidth={2.2}
          />
          <circle
            cx={97}
            cy={24}
            r={4.2}
            fill={SWARMCODE_BEE_DNA.bodyPrimary}
            stroke={SWARMCODE_BEE_DNA.outline}
            strokeWidth={2.2}
          />
          <circle
            cx={108}
            cy={24}
            r={4.2}
            fill={SWARMCODE_BEE_DNA.bodyHighlight}
            stroke={SWARMCODE_BEE_DNA.outline}
            strokeWidth={2.2}
          />
        </g>
      );
    case "celebrating":
      return (
        <g opacity={pose.fxOpacity} data-bee-fx="celebrating">
          {renderSparkle(
            26,
            26,
            1.05,
            SWARMCODE_BEE_DNA.sparkleGold,
            SWARMCODE_BEE_DNA.sparkleLight,
          )}
          {renderSparkle(
            102,
            27,
            0.95,
            SWARMCODE_BEE_DNA.sparkleViolet,
            SWARMCODE_BEE_DNA.eyeGlint,
          )}
          {renderSparkle(99, 92, 0.72, SWARMCODE_BEE_DNA.sparkleGold, SWARMCODE_BEE_DNA.eyeGlint)}
        </g>
      );
    case "alert": {
      const symbol = alertKind === "input" ? "?" : "!";
      const badgeFill = alertKind === "input" ? "#6FB7F0" : SWARMCODE_BEE_DNA.bodyPrimary;
      return (
        <g opacity={pose.fxOpacity} data-bee-fx="alert">
          <circle
            cx={100}
            cy={28}
            r={12.5}
            fill={badgeFill}
            stroke={SWARMCODE_BEE_DNA.outline}
            strokeWidth={3.2}
          />
          <text
            x={100}
            y={33.8}
            textAnchor="middle"
            fontSize={16.5}
            fontWeight={800}
            fill={SWARMCODE_BEE_DNA.outline}
          >
            {symbol}
          </text>
        </g>
      );
    }
    case "error":
      return (
        <g opacity={pose.fxOpacity} data-bee-fx="error">
          <circle
            cx={100}
            cy={30}
            r={11.5}
            fill={SWARMCODE_BEE_DNA.nectar}
            stroke={SWARMCODE_BEE_DNA.outline}
            strokeWidth={3.2}
          />
          <path
            d="M96 26 L104 34 M104 26 L96 34"
            stroke={SWARMCODE_BEE_DNA.outline}
            strokeWidth={3}
            strokeLinecap="round"
          />
        </g>
      );
    case "sleeping":
      return (
        <g opacity={pose.fxOpacity} data-bee-fx="sleeping">
          <path
            d={PIXEL_Z_PATH}
            transform="translate(88 22) scale(2.5)"
            fill={SWARMCODE_BEE_DNA.wingFill}
            stroke={SWARMCODE_BEE_DNA.outline}
            strokeWidth={0.45}
            strokeLinejoin="round"
          />
        </g>
      );
    case "idle":
      return null;
  }
}

export function BotBeeArt({
  archetype,
  wingTint,
  cellColor,
  mood,
  pose: poseOverride,
  alertKind = null,
  framed = true,
  size,
  detailLevel,
  hideStaticFx = false,
  decorative = true,
  label,
  className,
}: BotBeeArtProps) {
  const uid = useId().replace(/:/g, "");
  const pose = poseOverride ?? settledBotBeePose(mood);
  const wingPalette = BOT_BEE_WING_PALETTES[wingTint];
  const isMicro =
    detailLevel === "micro" || (detailLevel === undefined && size !== undefined && size <= 28);

  const bodyClipId = `bee-body-clip-${uid}`;

  // Bottom-center ground pinning at (64, 92) so squash presses firmly into the floor.
  const combinedScaleX = pose.scaleX * pose.uniformScale;
  const combinedScaleY = pose.scaleY * pose.uniformScale;
  const bodyTransform = `translate(${pose.bodyX.toFixed(2)} ${pose.bodyY.toFixed(2)}) translate(64 92) rotate(${pose.bodyRotate.toFixed(2)}) scale(${combinedScaleX.toFixed(3)} ${combinedScaleY.toFixed(3)}) translate(-64 -92)`;

  // 2.5D spherical face projection + differential near/far eye foreshortening.
  const sinYaw = Math.sin(pose.faceYaw * 1.05);
  const cosYaw = Math.max(0.65, Math.cos(pose.faceYaw * 0.72));
  const faceOffsetX = sinYaw * 9.5;
  const faceOffsetY = pose.facePitch * 5.2;
  const eyeHalfGap = 11.2 * cosYaw;
  const leftEyeX = 64 + faceOffsetX - eyeHalfGap;
  const rightEyeX = 64 + faceOffsetX + eyeHalfGap;
  const eyeY = 69.5 + faceOffsetY;
  const leftEyeScaleX = Math.max(0.68, 1 - sinYaw * 0.16);
  const rightEyeScaleX = Math.max(0.68, 1 + sinYaw * 0.16);

  // Spherical wrap for clipped espresso stripes (+0.55x face parallax).
  const stripeShiftX = faceOffsetX * 0.55;

  // Wings sit behind upper flanks and counter-shift subtly with yaw.
  const wingShiftX = -faceOffsetX * 0.28;
  const leftWingTransform = `translate(${wingShiftX.toFixed(2)} 0) translate(43 56) rotate(${(-pose.backWingAngle).toFixed(2)}) scale(1 ${pose.wingScaleY.toFixed(3)}) translate(-43 -56)`;
  const rightWingTransform = `translate(${wingShiftX.toFixed(2)} 0) translate(85 56) rotate(${pose.wingAngle.toFixed(2)}) scale(1 ${pose.wingScaleY.toFixed(3)}) translate(-85 -56)`;

  const leftAntennaTransform = `translate(${(faceOffsetX * 0.65).toFixed(2)} 0) translate(51 44) rotate(${pose.antennaLeftDeg.toFixed(2)}) translate(-51 -44)`;
  const rightAntennaTransform = `translate(${(faceOffsetX * 0.65).toFixed(2)} 0) translate(77 44) rotate(${pose.antennaRightDeg.toFixed(2)}) translate(-77 -44)`;

  const liftFactor = Math.max(0.55, 1 + pose.bodyY * 0.025);
  const effectiveShadowScale = pose.shadowScale * pose.uniformScale * liftFactor;
  const shadowTransform = `translate(64 98) scale(${effectiveShadowScale.toFixed(3)} 1) translate(-64 -98)`;
  const shadowOpacity = Math.max(0.08, 0.22 * liftFactor);

  return (
    <svg
      role={decorative ? undefined : "img"}
      aria-hidden={decorative || undefined}
      aria-label={decorative ? undefined : label}
      width={size}
      height={size}
      viewBox={`0 0 ${BOT_BEE_VIEWBOX_SIZE} ${BOT_BEE_VIEWBOX_SIZE}`}
      className={cn("block shrink-0 select-none overflow-visible", className)}
      data-bee-art
      data-bee-archetype={archetype}
      data-bee-mood={mood}
    >
      <defs>
        <clipPath id={bodyClipId}>
          <path d={BEE_BODY_PATH} />
        </clipPath>
      </defs>

      {framed ? (
        <g data-bee-frame>
          <path
            d={HEX_CELL_PATH}
            fill={cellColor}
            fillOpacity={0.18}
            stroke={cellColor}
            strokeOpacity={0.68}
            strokeWidth={4.5}
            strokeLinejoin="round"
          />
        </g>
      ) : null}

      <g data-shadow>
        <ellipse
          cx={64}
          cy={98}
          rx={24}
          ry={4.8}
          fill={SWARMCODE_BEE_DNA.outline}
          opacity={shadowOpacity}
          transform={shadowTransform}
        />
      </g>

      <g transform={bodyTransform} data-body data-bee-rig>
        {/* Symmetrical swept glass wings behind upper shoulders */}
        <g transform={leftWingTransform} data-wing-far data-bee-wing-back>
          <path
            d="M44 57 C24 53 16 35 28 28 C39 22 50 38 47 55 Z"
            fill={wingPalette.fill}
            stroke={SWARMCODE_BEE_DNA.outline}
            strokeWidth={3.4}
            strokeLinejoin="round"
          />
          <path d="M36 53 C25 49 21 39 26 33 C23 41 28 49 38 53 Z" fill={wingPalette.shadow} />
        </g>
        <g transform={rightWingTransform} data-wing-near data-bee-wing-front>
          <path
            d="M84 57 C104 53 112 35 100 28 C89 22 78 38 81 55 Z"
            fill={wingPalette.fill}
            stroke={SWARMCODE_BEE_DNA.outline}
            strokeWidth={3.4}
            strokeLinejoin="round"
          />
          <path d="M92 53 C103 49 107 39 102 33 C105 41 100 49 90 53 Z" fill={wingPalette.shadow} />
          {!isMicro ? (
            <path
              d="M90 36 C95 34 99 36 100 40"
              fill="none"
              stroke={wingPalette.shine}
              strokeWidth={2.6}
              strokeLinecap="round"
            />
          ) : null}
        </g>

        {/* Articulated antennae */}
        <g data-antennae>
          <g transform={leftAntennaTransform} data-bee-antenna-left>
            <path
              d="M51 44 C47 34 43 29 38 27"
              fill="none"
              stroke={SWARMCODE_BEE_DNA.outline}
              strokeWidth={3.6}
              strokeLinecap="round"
            />
            <circle cx={37.5} cy={26.5} r={3.8} fill={SWARMCODE_BEE_DNA.outline} />
          </g>
          <g transform={rightAntennaTransform} data-bee-antenna-right>
            <path
              d="M77 44 C81 34 85 29 90 27"
              fill="none"
              stroke={SWARMCODE_BEE_DNA.outline}
              strokeWidth={3.6}
              strokeLinecap="round"
            />
            <circle cx={90.5} cy={26.5} r={3.8} fill={SWARMCODE_BEE_DNA.outline} />
          </g>
        </g>

        {/* Flat 2-step honey capsule + 2.5D wrapped espresso stripes */}
        <g clipPath={`url(#${bodyClipId})`}>
          <rect x={24} y={36} width={80} height={60} fill={SWARMCODE_BEE_DNA.bodyPrimary} />
          <ellipse cx={64} cy={43} rx={30} ry={8.5} fill={SWARMCODE_BEE_DNA.bodyHighlight} />
          <ellipse cx={64} cy={93} rx={36} ry={10} fill={SWARMCODE_BEE_DNA.bodyShadow} />
          {/* Wrapped side stripes shift with faceYaw for spherical 2.5D depth */}
          <g transform={`translate(${stripeShiftX.toFixed(2)} 0)`} data-stripes>
            <path
              d="M23 58 C34 56 41 59 43 68 C45 77 38 86 24 89 Z"
              fill={SWARMCODE_BEE_DNA.stripe}
            />
            <path
              d="M105 58 C94 56 87 59 85 68 C83 77 90 86 104 89 Z"
              fill={SWARMCODE_BEE_DNA.stripe}
            />
            <rect x={26} y={84} width={76} height={9} rx={4} fill={SWARMCODE_BEE_DNA.stripe} />
          </g>
        </g>

        {/* Bold plum-ink body silhouette */}
        <path
          d={BEE_BODY_PATH}
          fill="none"
          stroke={SWARMCODE_BEE_DNA.outline}
          strokeWidth={4.2}
          strokeLinejoin="round"
        />

        {/* Expressive 2.5D face: oversized tall-pill eyes + rosy cheeks */}
        <g data-face>
          <ellipse
            cx={leftEyeX - 5.2 * cosYaw}
            cy={eyeY + 9.2}
            rx={4.6 * leftEyeScaleX}
            ry={2.8}
            fill={SWARMCODE_BEE_DNA.cheek}
            opacity={pose.cheekOpacity}
          />
          <ellipse
            cx={rightEyeX + 5.2 * cosYaw}
            cy={eyeY + 9.2}
            rx={4.6 * rightEyeScaleX}
            ry={2.8}
            fill={SWARMCODE_BEE_DNA.cheek}
            opacity={pose.cheekOpacity}
          />
          {renderSingleEye(
            leftEyeX,
            eyeY,
            leftEyeScaleX,
            pose.leftEyeScaleY,
            pose.eyeStyle,
            "left",
            isMicro,
          )}
          {renderSingleEye(
            rightEyeX,
            eyeY,
            rightEyeScaleX,
            pose.rightEyeScaleY,
            pose.eyeStyle,
            "right",
            isMicro,
          )}
        </g>

        {/* Archetype signature accessory with +1.15x parallax and lagged follow-through */}
        <g data-accessory>{renderAccessory(archetype, faceOffsetX, pose)}</g>
      </g>

      {!isMicro && !hideStaticFx ? (
        <g data-fx>{renderStaticMoodFx(mood, pose, alertKind)}</g>
      ) : null}
    </svg>
  );
}
