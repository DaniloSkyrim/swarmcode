import {
  BEE_SPRINGS,
  BOT_BEE_VIEWBOX_SIZE,
  SWARMCODE_BEE_DNA,
  clampUnit,
  computeSparkleDot,
  settledBotBeePose,
  squashStretch,
  type BotBeeAlertKind,
  type BotBeeArchetype,
  type BotBeeMood,
  type BotBeePose,
  type BotBeeWingTint,
} from "@t3tools/shared/beePersonality";
import {
  AbsoluteFill,
  Easing,
  Sequence,
  interpolate,
  spring,
  useCurrentFrame,
  useVideoConfig,
} from "remotion";

import { BotBeeArt } from "./BotBeeArt";

const PIXEL_Z_PATH = "M0 0h5v1h-5zM3 1h1v1h-1zM2 2h1v1h-1zM1 3h1v1h-1zM0 4h5v1h-5z";
const HEX_RING_PATH = "M64 12 L108 37 L108 91 L64 116 L20 91 L20 37 Z";
const SPARKLE_INDICES = [0, 1, 2, 3, 4, 5, 6, 7] as const;

export type BotBeeCompositionProps = {
  readonly archetype: BotBeeArchetype;
  readonly wingTint: BotBeeWingTint;
  readonly cellColor: string;
  readonly mood: BotBeeMood;
  readonly alertKind?: BotBeeAlertKind | null | undefined;
  readonly framed?: boolean | undefined;
};

/** Exact 1:2 asymmetric blink measured from the reference video (6f @ 30fps = 200ms). Never hits 0. */
export function asymmetricBlinkScaleY(frame: number, startFrame: number): number {
  const local = frame - startFrame;
  if (local < 0 || local > 6) return 1;
  if (local <= 2) {
    return interpolate(local, [0, 2], [1, 0.08], { easing: Easing.in(Easing.quad) });
  }
  if (local <= 5) {
    return interpolate(local, [2, 5], [0.08, 1.03], { easing: Easing.out(Easing.cubic) });
  }
  return interpolate(local, [5, 6], [1.03, 1]);
}

function applyArchetypeFollowThrough(
  pose: BotBeePose,
  archetype: BotBeeArchetype | undefined,
  mood: BotBeeMood,
  clamped: number,
  fps: number,
  envelope: number,
): BotBeePose {
  if (!archetype || envelope <= 0) return pose;

  // Lagged +3f accessory spring echoing Slot 5's emerald leaf follow-through.
  const accLag = spring({
    frame: Math.max(0, clamped - 6),
    fps,
    config: BEE_SPRINGS.accessoryFlick,
  });
  const accOvershoot = (accLag - 1) * envelope;

  switch (archetype) {
    case "queen": {
      const crownHop = Math.max(0, -pose.bodyY) * 0.26 * envelope;
      return {
        ...pose,
        accessoryLift: pose.accessoryLift - crownHop - Math.abs(accOvershoot) * 3.5,
        accessoryScale: pose.accessoryScale + accOvershoot * 0.08,
      };
    }
    case "pollinator": {
      const counterSwing = -pose.bodyRotate * 1.15 * envelope;
      return {
        ...pose,
        accessoryTilt: pose.accessoryTilt + counterSwing + accOvershoot * 10,
      };
    }
    case "worker": {
      const dip = mood === "working" ? 1.4 * envelope : 0;
      const landBounce = pose.scaleY < 0.96 ? -2.2 * envelope : 0;
      return {
        ...pose,
        accessoryLift: pose.accessoryLift + dip + landBounce,
      };
    }
    case "guard": {
      const snap = mood === "alert" ? accOvershoot * 0.14 : 0;
      return {
        ...pose,
        accessoryScale: pose.accessoryScale + snap,
      };
    }
    case "alchemist": {
      const pulse =
        mood === "thinking" || mood === "celebrating"
          ? Math.sin(clamped * 0.35) * 0.06 * envelope
          : 0;
      return {
        ...pose,
        accessoryScale: pose.accessoryScale + pulse,
      };
    }
    case "scout":
      return {
        ...pose,
        accessoryLift: pose.accessoryLift - Math.abs(pose.faceYaw) * 0.8 * envelope,
      };
  }
}

/**
 * Pure Remotion frame-to-pose solver for all 8 moods using R²-verified reference springs.
 * Always converges cleanly onto `settledBotBeePose(mood)` at frame 59 for 0-flicker static parity.
 */
export function computeBotBeeFramePose(
  mood: BotBeeMood,
  frame: number,
  fps: number,
  durationInFrames: number,
  archetype?: BotBeeArchetype,
): BotBeePose {
  const base = settledBotBeePose(mood);
  const lastFrame = Math.max(1, durationInFrames - 1);
  const clamped = Math.max(0, Math.min(frame, lastFrame));

  if (clamped >= lastFrame) {
    return base;
  }

  // Smoothly damp transient deltas over the final 9 frames so frame 59 === settledBotBeePose(mood).
  const envelope = interpolate(clamped, [Math.max(1, lastFrame - 9), lastFrame], [1, 0], {
    extrapolateLeft: "clamp",
    extrapolateRight: "clamp",
    easing: Easing.out(Easing.cubic),
  });

  let pose: BotBeePose;

  switch (mood) {
    case "idle": {
      const gazeYaw = interpolate(
        clamped,
        [0, 6, 15, 27, 40, 59],
        [0, -0.55, 0.48, 0.32, base.faceYaw, base.faceYaw],
        {
          extrapolateLeft: "clamp",
          extrapolateRight: "clamp",
          easing: Easing.inOut(Easing.sin),
        },
      );
      const tilt = interpolate(clamped, [0, 6, 15, 34, 59], [0, -4.5, 4, -0.8, 0], {
        extrapolateLeft: "clamp",
        extrapolateRight: "clamp",
        easing: Easing.inOut(Easing.sin),
      });
      const antLagL = spring({
        frame: Math.max(0, clamped - 2),
        fps,
        config: BEE_SPRINGS.accessoryFlick,
      });
      const antLagR = spring({
        frame: Math.max(0, clamped - 3),
        fps,
        config: BEE_SPRINGS.accessoryFlick,
      });
      const blink = Math.min(
        asymmetricBlinkScaleY(clamped, 18),
        asymmetricBlinkScaleY(clamped, 28),
      );
      const wingBreath = Math.sin(clamped * 0.42) * 5.5 * envelope;

      pose = {
        ...base,
        bodyRotate: tilt * envelope,
        faceYaw: gazeYaw,
        leftEyeScaleY: blink,
        rightEyeScaleY: blink,
        wingAngle: base.wingAngle + wingBreath,
        backWingAngle: base.backWingAngle + wingBreath * 0.9,
        wingScaleY: 1 - Math.abs(wingBreath) * 0.012,
        antennaLeftDeg: base.antennaLeftDeg + (antLagL - 1) * 14 * envelope + tilt * 0.55,
        antennaRightDeg: base.antennaRightDeg + (antLagR - 1) * 14 * envelope + tilt * 0.7,
      };
      break;
    }

    case "listening": {
      const squashAmt = interpolate(clamped, [0, 2, 4, 9], [0, -0.09, -0.08, 0], {
        extrapolateLeft: "clamp",
        extrapolateRight: "clamp",
      });
      const leanSpring = spring({
        frame: Math.max(0, clamped - 4),
        fps,
        config: BEE_SPRINGS.heroBounce,
      });
      const perkL = spring({
        frame: Math.max(0, clamped - 6),
        fps,
        config: BEE_SPRINGS.accessoryFlick,
      });
      const perkR = spring({
        frame: Math.max(0, clamped - 8),
        fps,
        config: BEE_SPRINGS.accessoryFlick,
      });
      const { sx, sy } = squashStretch(squashAmt * envelope);
      const blink = asymmetricBlinkScaleY(clamped, 44);
      const wingWave = Math.sin(clamped * 0.5) * 7 * envelope;

      pose = {
        ...base,
        bodyX: interpolate(leanSpring, [0, 1], [0, base.bodyX]),
        bodyY: interpolate(leanSpring, [0, 1], [0, base.bodyY]),
        bodyRotate: interpolate(leanSpring, [0, 1], [0, base.bodyRotate]),
        scaleX: sx,
        scaleY: sy,
        faceYaw: interpolate(leanSpring, [0, 1], [0, base.faceYaw]),
        leftEyeScaleY: base.leftEyeScaleY * blink,
        rightEyeScaleY: base.rightEyeScaleY * blink,
        wingAngle: base.wingAngle + wingWave,
        backWingAngle: base.backWingAngle + wingWave * 1.1,
        antennaLeftDeg: interpolate(perkL, [0, 1], [0, base.antennaLeftDeg]),
        antennaRightDeg: interpolate(perkR, [0, 1], [0, base.antennaRightDeg]),
        fxProgress: clampUnit(clamped / 44),
      };
      break;
    }

    case "working": {
      const antSquash = interpolate(clamped, [0, 2, 4, 8], [0, -0.13, -0.12, 0], {
        extrapolateLeft: "clamp",
        extrapolateRight: "clamp",
      });
      const launchStretch = interpolate(clamped, [4, 9, 17], [0, 0.11, 0], {
        extrapolateLeft: "clamp",
        extrapolateRight: "clamp",
      });
      const lift = spring({
        frame: Math.max(0, clamped - 4),
        fps,
        config: BEE_SPRINGS.joyHop,
      });
      const { sx, sy } = squashStretch((antSquash + launchStretch) * envelope);
      // 120 BPM rhythmic wing-flap cycles + figure-8 micro-drift
      const beatPhase = clamped * ((Math.PI * 2) / 15);
      const buzzY = Math.sin(beatPhase * 2) * 3.2 * envelope;
      const buzzX = Math.cos(beatPhase) * 2.4 * envelope;
      const flap = Math.sin(clamped * 1.45) * 24 * envelope;
      const inAnticipation = clamped < 5;

      pose = {
        ...base,
        bodyX: base.bodyX + buzzX,
        bodyY: interpolate(lift, [0, 1], [0, base.bodyY]) + buzzY,
        bodyRotate: base.bodyRotate + Math.sin(beatPhase) * 3.5 * envelope,
        scaleX: inAnticipation ? sx : base.scaleX + (sx - 1) * envelope,
        scaleY: inAnticipation ? sy : base.scaleY + (sy - 1) * envelope,
        eyeStyle: inAnticipation ? "dot" : "focused",
        leftEyeScaleY: 1 + Math.max(0, launchStretch) * 0.9 * envelope,
        rightEyeScaleY: 1 + Math.max(0, launchStretch) * 0.9 * envelope,
        wingAngle: base.wingAngle + flap,
        backWingAngle: base.backWingAngle + flap * 0.92,
        wingScaleY: Math.max(
          0.62,
          base.wingScaleY - Math.abs(Math.sin(clamped * 1.45)) * 0.25 * envelope,
        ),
        antennaLeftDeg: base.antennaLeftDeg + Math.sin(beatPhase * 2 - 0.5) * 6 * envelope,
        antennaRightDeg: base.antennaRightDeg - Math.sin(beatPhase * 2 - 0.7) * 6 * envelope,
        fxProgress: clampUnit(clamped / 48),
      };
      break;
    }

    case "thinking": {
      const antSquash = interpolate(clamped, [0, 2, 5, 9], [0, -0.07, -0.06, 0], {
        extrapolateLeft: "clamp",
        extrapolateRight: "clamp",
      });
      const tiltSpring = spring({
        frame: Math.max(0, clamped - 2),
        fps,
        config: BEE_SPRINGS.heroBounce,
      });
      const curlSpring = spring({
        frame: Math.max(0, clamped - 6),
        fps,
        config: BEE_SPRINGS.accessoryFlick,
      });
      const { sx, sy } = squashStretch(antSquash * envelope);
      const blink = asymmetricBlinkScaleY(clamped, 26);

      pose = {
        ...base,
        bodyY: base.bodyY + Math.sin(clamped * 0.26) * 1.6 * envelope,
        bodyRotate: interpolate(tiltSpring, [0, 1], [-1, base.bodyRotate]),
        scaleX: sx,
        scaleY: sy,
        faceYaw: interpolate(tiltSpring, [0, 1], [0, base.faceYaw]),
        facePitch: interpolate(tiltSpring, [0, 1], [0, base.facePitch]),
        leftEyeScaleY: blink,
        rightEyeScaleY: blink,
        wingAngle: base.wingAngle + Math.sin(clamped * 0.3) * 4.5 * envelope,
        backWingAngle: base.backWingAngle + Math.sin(clamped * 0.3) * 4 * envelope,
        antennaRightDeg: interpolate(curlSpring, [0, 1], [0, base.antennaRightDeg]),
        fxProgress: clampUnit(clamped / 46),
      };
      break;
    }

    case "celebrating": {
      // Floor anticipation squash (f=0..5) -> launch stretch & joyful hop + Slot 3 room-making scale -> landing impact squash -> clean settle
      const antSquash = interpolate(clamped, [0, 3, 5, 8], [0, -0.15, -0.14, 0], {
        extrapolateLeft: "clamp",
        extrapolateRight: "clamp",
        easing: Easing.inOut(Easing.quad),
      });
      const launchStretch = interpolate(clamped, [5, 10, 17], [0, 0.14, 0], {
        extrapolateLeft: "clamp",
        extrapolateRight: "clamp",
      });
      const landSquash = interpolate(clamped, [38, 42, 47, 53], [0, -0.09, -0.07, 0], {
        extrapolateLeft: "clamp",
        extrapolateRight: "clamp",
      });
      const hop = spring({
        frame: Math.max(0, clamped - 5),
        fps,
        config: BEE_SPRINGS.joyHop,
      });
      // Slot 3 subtle body shrink while the 8-dot sparkle ring blooms around the bee
      const shrinkIn = spring({
        frame: Math.max(0, clamped - 6),
        fps,
        config: BEE_SPRINGS.crispSnap,
      });
      const expandOut = spring({
        frame: Math.max(0, clamped - 36),
        fps,
        config: BEE_SPRINGS.joyHop,
      });
      const haloShrink = Math.max(0, shrinkIn - expandOut);
      const uniformScale = 1 - haloShrink * 0.16 * envelope;

      const accPop = spring({
        frame: Math.max(0, clamped - 8),
        fps,
        config: BEE_SPRINGS.accessoryFlick,
      });
      const { sx, sy } = squashStretch((antSquash + launchStretch + landSquash) * envelope);
      const hopArc = Math.sin(Math.min(1, hop) * Math.PI) * 11 * envelope;
      const flap = Math.sin(clamped * 1.25) * 24 * envelope;

      pose = {
        ...base,
        bodyY: base.bodyY - hopArc,
        bodyRotate: base.bodyRotate + Math.sin(clamped * 0.42) * 5.5 * envelope,
        scaleX: sx,
        scaleY: sy,
        uniformScale,
        eyeStyle: clamped < 7 ? "dot" : "happy",
        cheekOpacity: clamped < 7 ? 0.72 : 1,
        wingAngle: base.wingAngle + flap,
        backWingAngle: base.backWingAngle + flap * 0.9,
        antennaLeftDeg: base.antennaLeftDeg - hopArc * 0.7,
        antennaRightDeg: base.antennaRightDeg + hopArc * 0.7,
        accessoryScale: 1 + (accPop - 1) * 0.25 * envelope,
        accessoryLift: base.accessoryLift - Math.max(0, accPop - 0.85) * 4 * envelope,
        fxProgress: clampUnit(clamped / 48),
      };
      break;
    }

    case "alert": {
      const antDip = interpolate(clamped, [0, 2, 3, 6], [0, -0.11, -0.1, 0], {
        extrapolateLeft: "clamp",
        extrapolateRight: "clamp",
      });
      const popStretch = interpolate(clamped, [3, 7, 15], [0, 0.13, 0], {
        extrapolateLeft: "clamp",
        extrapolateRight: "clamp",
      });
      const landSquash = interpolate(clamped, [16, 19, 25], [0, -0.08, 0], {
        extrapolateLeft: "clamp",
        extrapolateRight: "clamp",
      });
      const jump = spring({
        frame: Math.max(0, clamped - 3),
        fps,
        config: BEE_SPRINGS.joyHop,
      });
      const { sx, sy } = squashStretch((antDip + popStretch + landSquash) * envelope);
      const jumpPeak = Math.sin(Math.min(1, jump) * Math.PI) * 9.5 * envelope;
      const blink = asymmetricBlinkScaleY(clamped, 36);
      const flap = Math.sin(clamped * 1.15) * 16 * envelope;

      pose = {
        ...base,
        bodyY: base.bodyY - jumpPeak,
        scaleX: sx,
        scaleY: sy,
        eyeStyle: clamped < 3 ? "dot" : "alert",
        leftEyeScaleY: (base.leftEyeScaleY + Math.max(0, popStretch) * 0.7 * envelope) * blink,
        rightEyeScaleY: (base.rightEyeScaleY + Math.max(0, popStretch) * 0.7 * envelope) * blink,
        wingAngle: base.wingAngle + flap,
        backWingAngle: base.backWingAngle + flap * 0.9,
        antennaLeftDeg: base.antennaLeftDeg - jumpPeak * 0.9,
        antennaRightDeg: base.antennaRightDeg + jumpPeak * 0.9,
        fxProgress: clampUnit(clamped / 36),
      };
      break;
    }

    case "error": {
      const startleHop = interpolate(clamped, [0, 2, 5], [0, -4.5, 0], {
        extrapolateLeft: "clamp",
        extrapolateRight: "clamp",
      });
      const shakeT = Math.max(0, clamped - 3);
      const wobble =
        clamped >= 3 && clamped <= 26
          ? Math.sin(shakeT * 0.95) * Math.exp(-shakeT * 0.14) * 7.5 * envelope
          : 0;
      const slump = spring({
        frame: Math.max(0, clamped - 16),
        fps,
        config: BEE_SPRINGS.softSettle,
      });
      const droopLag = spring({
        frame: Math.max(0, clamped - 5),
        fps,
        config: BEE_SPRINGS.softSettle,
      });

      pose = {
        ...base,
        bodyX: base.bodyX + wobble,
        bodyY: startleHop + interpolate(slump, [0, 1], [0, base.bodyY]),
        bodyRotate: interpolate(slump, [0, 1], [0, base.bodyRotate]) + wobble * 1.2,
        faceYaw: interpolate(slump, [0, 1], [0, base.faceYaw]),
        wingAngle: base.wingAngle + Math.abs(wobble) * 1.3,
        backWingAngle: base.backWingAngle + Math.abs(wobble),
        antennaLeftDeg: base.antennaLeftDeg + wobble * 1.1,
        antennaRightDeg: interpolate(droopLag, [0, 1], [4, base.antennaRightDeg]) + wobble * 1.4,
        fxProgress: clampUnit(clamped / 40),
      };
      break;
    }

    case "sleeping": {
      const slowClose = interpolate(clamped, [0, 8], [1, 0.1], {
        extrapolateLeft: "clamp",
        extrapolateRight: "clamp",
        easing: Easing.inOut(Easing.quad),
      });
      const settle = spring({
        frame: Math.max(0, clamped - 6),
        fps,
        config: BEE_SPRINGS.softSettle,
      });
      const breath = Math.sin(clamped * 0.22) * 1.2 * envelope;

      pose = {
        ...base,
        bodyY: interpolate(settle, [0, 1], [0, base.bodyY]) + breath,
        scaleX: interpolate(settle, [0, 1], [1, base.scaleX]) + breath * 0.012,
        scaleY: interpolate(settle, [0, 1], [1, base.scaleY]) - breath * 0.012,
        eyeStyle: clamped < 8 ? "oval" : "slit",
        leftEyeScaleY: clamped < 8 ? slowClose : 1,
        rightEyeScaleY: clamped < 8 ? slowClose : 1,
        wingAngle: interpolate(settle, [0, 1], [4, base.wingAngle]),
        backWingAngle: interpolate(settle, [0, 1], [0, base.backWingAngle]),
        wingScaleY: interpolate(settle, [0, 1], [0.95, base.wingScaleY]),
        antennaLeftDeg: interpolate(settle, [0, 1], [0, base.antennaLeftDeg]),
        antennaRightDeg: interpolate(settle, [0, 1], [0, base.antennaRightDeg]),
        fxProgress: clampUnit(clamped / 50),
      };
      break;
    }
  }

  return applyArchetypeFollowThrough(pose, archetype, mood, clamped, fps, envelope);
}

/** Slot 3 8-point compass sparkle halo with clockwise traveling Gaussian scale wave (1.0x <-> 1.85x). */
function SparkleHaloOverlay() {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();

  const popIn = spring({
    frame,
    fps,
    config: BEE_SPRINGS.joyHop,
  });
  const collapseOut = spring({
    frame: Math.max(0, frame - 32),
    fps,
    config: BEE_SPRINGS.crispSnap,
  });
  const ringProgress = Math.max(0, popIn - collapseOut);
  // Clockwise wave sweeps 360 deg over 24 frames (3f per dot, matching Slot 3's exact tempo).
  const waveDeg = -90 + frame * 15;

  const settledOpacity = interpolate(frame, [38, 46], [0, 0.9], {
    extrapolateLeft: "clamp",
    extrapolateRight: "clamp",
  });

  return (
    <svg
      viewBox={`0 0 ${BOT_BEE_VIEWBOX_SIZE} ${BOT_BEE_VIEWBOX_SIZE}`}
      className="pointer-events-none absolute inset-0 size-full overflow-visible"
      aria-hidden
    >
      {ringProgress > 0.02
        ? SPARKLE_INDICES.map((index) => {
            const dot = computeSparkleDot(index, ringProgress, waveDeg, 47);
            const fill =
              index % 2 === 0 ? SWARMCODE_BEE_DNA.sparkleGold : SWARMCODE_BEE_DNA.sparkleViolet;
            return (
              <circle
                key={index}
                cx={dot.x}
                cy={dot.y}
                r={5.2 * dot.scale}
                fill={fill}
                stroke={SWARMCODE_BEE_DNA.outline}
                strokeWidth={dot.scale > 0.35 ? 1.8 : 0}
              />
            );
          })
        : null}

      {settledOpacity > 0.02 ? (
        <g opacity={settledOpacity}>
          <g transform="translate(26 26) scale(1.05)">
            <path
              d="M0 -6 L1.8 -1.8 L6 0 L1.8 1.8 L0 6 L-1.8 1.8 L-6 0 L-1.8 -1.8 Z"
              fill={SWARMCODE_BEE_DNA.sparkleGold}
            />
            <circle cx={0} cy={0} r={1.6} fill={SWARMCODE_BEE_DNA.sparkleLight} />
          </g>
          <g transform="translate(102 27) scale(0.95)">
            <path
              d="M0 -6 L1.8 -1.8 L6 0 L1.8 1.8 L0 6 L-1.8 1.8 L-6 0 L-1.8 -1.8 Z"
              fill={SWARMCODE_BEE_DNA.sparkleViolet}
            />
            <circle cx={0} cy={0} r={1.6} fill={SWARMCODE_BEE_DNA.eyeGlint} />
          </g>
          <g transform="translate(99 92) scale(0.72)">
            <path
              d="M0 -6 L1.8 -1.8 L6 0 L1.8 1.8 L0 6 L-1.8 1.8 L-6 0 L-1.8 -1.8 Z"
              fill={SWARMCODE_BEE_DNA.sparkleGold}
            />
            <circle cx={0} cy={0} r={1.6} fill={SWARMCODE_BEE_DNA.eyeGlint} />
          </g>
        </g>
      ) : null}
    </svg>
  );
}

/** Slot 6 exact tautPop mitosis split + +4f staggered 3-dot wave with +6% vertical dot stretch. */
function ThinkingDotsOverlay() {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();

  const split = spring({
    frame,
    fps,
    config: BEE_SPRINGS.tautPop,
  });
  const baseY = 24;
  const centerX = 97;
  const pitch = 11;
  const dotOffsets = [-1, 0, 1] as const;

  return (
    <svg
      viewBox={`0 0 ${BOT_BEE_VIEWBOX_SIZE} ${BOT_BEE_VIEWBOX_SIZE}`}
      className="pointer-events-none absolute inset-0 size-full overflow-visible"
      aria-hidden
    >
      {dotOffsets.map((offset, idx) => {
        const x = centerX + offset * pitch * split;
        // Exact +4f stagger per dot over frames 10..42
        const localHop = frame - (10 + idx * 4);
        const hopPhase = localHop >= 0 && localHop <= 16 ? Math.sin((localHop / 16) * Math.PI) : 0;
        const y = baseY - hopPhase * 6;
        // Exact Slot 6 +6% vertical micro-stretch per dot mid-hop
        const sx = 1 - hopPhase * 0.05;
        const sy = 1 + hopPhase * 0.06;
        const fill = idx === 2 ? SWARMCODE_BEE_DNA.bodyHighlight : SWARMCODE_BEE_DNA.bodyPrimary;

        return (
          <g
            key={offset}
            transform={`translate(${x.toFixed(2)} ${y.toFixed(2)}) scale(${sx.toFixed(3)} ${sy.toFixed(3)}) translate(${(-x).toFixed(2)} ${(-y).toFixed(2)})`}
            opacity={Math.min(0.92, split * 1.15)}
          >
            <circle
              cx={x}
              cy={y}
              r={4.2}
              fill={fill}
              stroke={SWARMCODE_BEE_DNA.outline}
              strokeWidth={2.2}
            />
          </g>
        );
      })}
    </svg>
  );
}

function SparkleTrail(props: {
  readonly cx: number;
  readonly cy: number;
  readonly dx: number;
  readonly dy: number;
  readonly fill: string;
  readonly center: string;
  readonly maxScale: number;
  readonly settleOpacity: number;
}) {
  const frame = useCurrentFrame();
  const { fps, durationInFrames } = useVideoConfig();
  const pop = spring({ frame, fps, config: BEE_SPRINGS.tautPop });
  const x = props.cx + props.dx * pop;
  const y = props.cy + props.dy * pop;
  const scale = interpolate(pop, [0, 0.65, 1], [0.1, props.maxScale * 1.15, props.maxScale]);
  const opacity = interpolate(
    frame,
    [0, 4, Math.max(8, durationInFrames - 10), Math.max(9, durationInFrames - 1)],
    [0, 1, 0.95, props.settleOpacity],
    { extrapolateLeft: "clamp", extrapolateRight: "clamp" },
  );

  return (
    <svg
      viewBox={`0 0 ${BOT_BEE_VIEWBOX_SIZE} ${BOT_BEE_VIEWBOX_SIZE}`}
      className="pointer-events-none absolute inset-0 size-full overflow-visible"
      aria-hidden
    >
      <g
        transform={`translate(${x.toFixed(1)} ${y.toFixed(1)}) scale(${scale.toFixed(2)})`}
        opacity={opacity}
      >
        <path
          d="M0 -6 L1.8 -1.8 L6 0 L1.8 1.8 L0 6 L-1.8 1.8 L-6 0 L-1.8 -1.8 Z"
          fill={props.fill}
        />
        <circle cx={0} cy={0} r={1.6} fill={props.center} />
      </g>
    </svg>
  );
}

function ListeningArcs() {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();
  const pop = spring({ frame, fps, config: BEE_SPRINGS.tautPop });
  const innerOpacity = interpolate(frame, [0, 6, 36, 48], [0, 0.95, 0.85, 0.78], {
    extrapolateLeft: "clamp",
    extrapolateRight: "clamp",
  });
  const outerOpacity = interpolate(frame, [5, 14, 36, 48], [0, 0.8, 0.65, 0.52], {
    extrapolateLeft: "clamp",
    extrapolateRight: "clamp",
  });
  const drift = interpolate(pop, [0, 1], [3, 0]);

  return (
    <svg
      viewBox={`0 0 ${BOT_BEE_VIEWBOX_SIZE} ${BOT_BEE_VIEWBOX_SIZE}`}
      className="pointer-events-none absolute inset-0 size-full overflow-visible"
      aria-hidden
    >
      <g
        fill="none"
        stroke={SWARMCODE_BEE_DNA.wingShadow}
        strokeWidth={3.2}
        strokeLinecap="round"
        transform={`translate(${drift.toFixed(1)} 0)`}
      >
        <path d="M22 48 Q16 58 22 68" opacity={innerOpacity} />
        <path d="M15 44 Q7 58 15 72" opacity={outerOpacity} />
      </g>
    </svg>
  );
}

function AlertOverlay({ alertKind }: { readonly alertKind: BotBeeAlertKind | null }) {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();
  // +3f lagged badge pop using accessoryFlick (+28% crisp overshoot)
  const badgePop = spring({
    frame: Math.max(0, frame - 3),
    fps,
    config: BEE_SPRINGS.accessoryFlick,
  });
  const ringScale = interpolate(frame, [0, 22], [0.94, 1.12], {
    extrapolateLeft: "clamp",
    extrapolateRight: "clamp",
    easing: Easing.out(Easing.cubic),
  });
  const ringOpacity = interpolate(frame, [0, 5, 22], [0, 0.75, 0], {
    extrapolateLeft: "clamp",
    extrapolateRight: "clamp",
  });
  const symbol = alertKind === "input" ? "?" : "!";
  const badgeFill = alertKind === "input" ? "#6FB7F0" : SWARMCODE_BEE_DNA.bodyPrimary;

  return (
    <svg
      viewBox={`0 0 ${BOT_BEE_VIEWBOX_SIZE} ${BOT_BEE_VIEWBOX_SIZE}`}
      className="pointer-events-none absolute inset-0 size-full overflow-visible"
      aria-hidden
    >
      <g
        transform={`translate(64 64) scale(${ringScale.toFixed(3)}) translate(-64 -64)`}
        opacity={ringOpacity}
      >
        <path
          d={HEX_RING_PATH}
          fill="none"
          stroke={badgeFill}
          strokeWidth={3.8}
          strokeLinejoin="round"
        />
      </g>
      <g
        transform={`translate(100 28) scale(${Math.max(0.01, badgePop).toFixed(3)}) translate(-100 -28)`}
      >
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
    </svg>
  );
}

function ErrorOverlay() {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();
  const pop = spring({ frame, fps, config: BEE_SPRINGS.tautPop });
  const puffSpread = interpolate(frame, [0, 18], [0, 1], {
    extrapolateLeft: "clamp",
    extrapolateRight: "clamp",
    easing: Easing.out(Easing.cubic),
  });
  const puffOpacity = interpolate(frame, [0, 4, 20], [0, 0.85, 0], {
    extrapolateLeft: "clamp",
    extrapolateRight: "clamp",
  });

  return (
    <svg
      viewBox={`0 0 ${BOT_BEE_VIEWBOX_SIZE} ${BOT_BEE_VIEWBOX_SIZE}`}
      className="pointer-events-none absolute inset-0 size-full overflow-visible"
      aria-hidden
    >
      {puffOpacity > 0.02 ? (
        <g opacity={puffOpacity} fill={SWARMCODE_BEE_DNA.nectar}>
          <circle cx={96 - puffSpread * 8} cy={22 - puffSpread * 6} r={3.2} />
          <circle cx={108 + puffSpread * 6} cy={26 - puffSpread * 4} r={2.6} />
          <circle cx={104 + puffSpread * 5} cy={40 + puffSpread * 4} r={2.4} />
        </g>
      ) : null}
      <g
        transform={`translate(100 30) scale(${Math.max(0.05, pop).toFixed(3)}) translate(-100 -30)`}
      >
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
    </svg>
  );
}

function SleepingZOverlay() {
  const frame = useCurrentFrame();
  const driftBig = interpolate(frame, [0, 38], [10, 0], {
    extrapolateLeft: "clamp",
    extrapolateRight: "clamp",
    easing: Easing.out(Easing.cubic),
  });
  const opacityBig = interpolate(frame, [0, 10, 44], [0, 0.95, 0.9], {
    extrapolateLeft: "clamp",
    extrapolateRight: "clamp",
  });
  const driftSmall = interpolate(frame, [12, 42], [12, -4], {
    extrapolateLeft: "clamp",
    extrapolateRight: "clamp",
    easing: Easing.out(Easing.cubic),
  });
  const opacitySmall = interpolate(frame, [12, 20, 38, 46], [0, 0.85, 0.65, 0], {
    extrapolateLeft: "clamp",
    extrapolateRight: "clamp",
  });

  return (
    <svg
      viewBox={`0 0 ${BOT_BEE_VIEWBOX_SIZE} ${BOT_BEE_VIEWBOX_SIZE}`}
      className="pointer-events-none absolute inset-0 size-full overflow-visible"
      aria-hidden
    >
      <path
        d={PIXEL_Z_PATH}
        transform={`translate(88 ${(22 + driftBig).toFixed(1)}) scale(2.5)`}
        fill={SWARMCODE_BEE_DNA.wingFill}
        stroke={SWARMCODE_BEE_DNA.outline}
        strokeWidth={0.45}
        strokeLinejoin="round"
        opacity={opacityBig}
      />
      {opacitySmall > 0.02 ? (
        <path
          d={PIXEL_Z_PATH}
          transform={`translate(103 ${(14 + driftSmall).toFixed(1)}) scale(1.6)`}
          fill={SWARMCODE_BEE_DNA.wingShadow}
          opacity={opacitySmall}
        />
      ) : null}
    </svg>
  );
}

export function BotBeeComposition({
  archetype,
  wingTint,
  cellColor,
  mood,
  alertKind = null,
  framed = true,
}: BotBeeCompositionProps) {
  const frame = useCurrentFrame();
  const { fps, durationInFrames } = useVideoConfig();
  const pose = computeBotBeeFramePose(mood, frame, fps, durationInFrames, archetype);

  return (
    <AbsoluteFill>
      <BotBeeArt
        archetype={archetype}
        wingTint={wingTint}
        cellColor={cellColor}
        mood={mood}
        pose={pose}
        alertKind={alertKind}
        framed={framed}
        hideStaticFx
        className="size-full"
      />

      {mood === "working" ? (
        <>
          <Sequence from={8}>
            <SparkleTrail
              cx={94}
              cy={50}
              dx={8}
              dy={-4}
              fill={SWARMCODE_BEE_DNA.sparkleGold}
              center={SWARMCODE_BEE_DNA.sparkleLight}
              maxScale={0.95}
              settleOpacity={0.85}
            />
          </Sequence>
          <Sequence from={18}>
            <SparkleTrail
              cx={99}
              cy={70}
              dx={8}
              dy={-4}
              fill={SWARMCODE_BEE_DNA.sparkleViolet}
              center={SWARMCODE_BEE_DNA.eyeGlint}
              maxScale={0.7}
              settleOpacity={0.8}
            />
          </Sequence>
        </>
      ) : null}

      {mood === "listening" ? (
        <Sequence from={6}>
          <ListeningArcs />
        </Sequence>
      ) : null}

      {mood === "thinking" ? (
        <Sequence from={5}>
          <ThinkingDotsOverlay />
        </Sequence>
      ) : null}

      {mood === "celebrating" ? (
        <Sequence from={5}>
          <SparkleHaloOverlay />
        </Sequence>
      ) : null}

      {mood === "alert" ? (
        <Sequence from={3}>
          <AlertOverlay alertKind={alertKind} />
        </Sequence>
      ) : null}

      {mood === "error" ? (
        <Sequence from={4}>
          <ErrorOverlay />
        </Sequence>
      ) : null}

      {mood === "sleeping" ? (
        <Sequence from={10}>
          <SleepingZOverlay />
        </Sequence>
      ) : null}
    </AbsoluteFill>
  );
}
