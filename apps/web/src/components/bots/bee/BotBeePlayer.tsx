import { Player, type PlayerRef } from "@remotion/player";
import {
  BOT_BEE_COMPOSITION_FRAMES,
  BOT_BEE_COMPOSITION_FPS,
  BOT_BEE_VIEWBOX_SIZE,
  type BotBeeAlertKind,
  type BotBeeArchetype,
  type BotBeeMood,
  type BotBeeWingTint,
} from "@t3tools/shared/beePersonality";
import { useEffect, useRef } from "react";

import { cn } from "~/lib/utils";
import { BotBeeArt } from "./BotBeeArt";
import { BotBeeComposition, type BotBeeCompositionProps } from "./BotBeeComposition";
import { usePrefersReducedMotion } from "./prefersReducedMotion";

const HOVER_COOLDOWN_MS = 1500;
const CLICK_COOLDOWN_MS = 250;
const SETTLED_FRAME = BOT_BEE_COMPOSITION_FRAMES - 1;
const MEDIA_CONTROLS_BEHAVIOR = { mode: "do-nothing" as const };

function triggerPlayerBurst(
  player: PlayerRef | null,
  isVisible: boolean,
  prefersReducedMotion: boolean,
) {
  if (!player || prefersReducedMotion || !isVisible) return;
  if (typeof document !== "undefined" && document.visibilityState !== "visible") return;
  player.seekTo(0);
  player.play();
}

export interface BotBeePlayerProps {
  readonly archetype: BotBeeArchetype;
  readonly wingTint: BotBeeWingTint;
  readonly cellColor: string;
  readonly mood: BotBeeMood;
  readonly alertKind?: BotBeeAlertKind | null | undefined;
  readonly framed?: boolean | undefined;
  readonly size: number;
  /** Increment to force a fresh bounded burst (e.g. Studio audition pill). */
  readonly burstKey?: number | undefined;
  /** Play a single bounded burst on mount once visible. */
  readonly playOnMount?: boolean | undefined;
  /** Trigger bounded bursts on hover and click (default true). */
  readonly interactive?: boolean | undefined;
  readonly decorative?: boolean | undefined;
  readonly label?: string | undefined;
  readonly className?: string | undefined;
}

function BotBeePlayer({
  archetype,
  wingTint,
  cellColor,
  mood,
  alertKind = null,
  framed = true,
  size,
  burstKey = 0,
  playOnMount = false,
  interactive = true,
  decorative = true,
  label,
  className,
}: BotBeePlayerProps) {
  const prefersReducedMotion = usePrefersReducedMotion();
  const containerRef = useRef<HTMLDivElement | null>(null);
  const playerRef = useRef<PlayerRef | null>(null);
  const isVisibleRef = useRef(true);
  const lastHoverBurstRef = useRef(0);
  const lastClickBurstRef = useRef(0);
  const hasMountedRef = useRef(false);
  const prevMoodRef = useRef<BotBeeMood>(mood);
  const prevBurstKeyRef = useRef<number>(burstKey);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- pauses the imperative Remotion Player when offscreen or hidden via DOM listeners.
  useEffect(() => {
    if (prefersReducedMotion) return;

    const pauseIfHidden = () => {
      if (document.visibilityState !== "visible") {
        playerRef.current?.pause();
      }
    };

    document.addEventListener("visibilitychange", pauseIfHidden);

    let observer: IntersectionObserver | null = null;
    const node = containerRef.current;
    if (node && typeof IntersectionObserver !== "undefined") {
      observer = new IntersectionObserver((entries) => {
        for (const entry of entries) {
          isVisibleRef.current = entry.isIntersecting;
          if (!entry.isIntersecting) {
            playerRef.current?.pause();
          }
        }
      });
      observer.observe(node);
    }

    return () => {
      document.removeEventListener("visibilitychange", pauseIfHidden);
      observer?.disconnect();
    };
  }, [prefersReducedMotion]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- drives imperative Remotion PlayerRef seekTo/play on mood or burst transitions.
  useEffect(() => {
    if (prefersReducedMotion) return;

    const moodChanged = prevMoodRef.current !== mood;
    const burstChanged = prevBurstKeyRef.current !== burstKey;
    prevMoodRef.current = mood;
    prevBurstKeyRef.current = burstKey;

    if (!hasMountedRef.current) {
      hasMountedRef.current = true;
      if (playOnMount || burstKey > 0) {
        triggerPlayerBurst(playerRef.current, isVisibleRef.current, prefersReducedMotion);
      }
      return;
    }

    if (moodChanged || burstChanged) {
      triggerPlayerBurst(playerRef.current, isVisibleRef.current, prefersReducedMotion);
    }
  }, [prefersReducedMotion, mood, burstKey, playOnMount]);

  if (prefersReducedMotion) {
    return (
      <BotBeeArt
        archetype={archetype}
        wingTint={wingTint}
        cellColor={cellColor}
        mood={mood}
        alertKind={alertKind}
        framed={framed}
        size={size}
        decorative={decorative}
        label={label}
        className={className}
      />
    );
  }

  const inputProps: BotBeeCompositionProps = {
    archetype,
    wingTint,
    cellColor,
    mood,
    alertKind,
    framed,
  };

  const handlePointerEnter = () => {
    if (!interactive) return;
    const now = Date.now();
    if (now - lastHoverBurstRef.current < HOVER_COOLDOWN_MS) return;
    lastHoverBurstRef.current = now;
    triggerPlayerBurst(playerRef.current, isVisibleRef.current, prefersReducedMotion);
  };

  const handleClick = () => {
    if (!interactive) return;
    const now = Date.now();
    if (now - lastClickBurstRef.current < CLICK_COOLDOWN_MS) return;
    lastClickBurstRef.current = now;
    triggerPlayerBurst(playerRef.current, isVisibleRef.current, prefersReducedMotion);
  };

  return (
    <div
      ref={containerRef}
      role={decorative ? undefined : "img"}
      aria-hidden={decorative || undefined}
      aria-label={decorative ? undefined : label}
      onPointerEnter={interactive ? handlePointerEnter : undefined}
      onClick={interactive ? handleClick : undefined}
      data-bee-player
      data-bee-archetype={archetype}
      data-bee-mood={mood}
      className={cn(
        "relative inline-flex shrink-0 select-none items-center justify-center",
        interactive && "cursor-pointer",
        className,
      )}
      style={{ width: size, height: size }}
    >
      <Player
        ref={playerRef}
        component={BotBeeComposition}
        inputProps={inputProps}
        compositionWidth={BOT_BEE_VIEWBOX_SIZE}
        compositionHeight={BOT_BEE_VIEWBOX_SIZE}
        fps={BOT_BEE_COMPOSITION_FPS}
        durationInFrames={BOT_BEE_COMPOSITION_FRAMES}
        initialFrame={playOnMount ? 0 : SETTLED_FRAME}
        loop={false}
        autoPlay={false}
        controls={false}
        clickToPlay={false}
        doubleClickToFullscreen={false}
        spaceKeyToPlayOrPause={false}
        allowFullscreen={false}
        moveToBeginningWhenEnded={false}
        initiallyMuted
        numberOfSharedAudioTags={0}
        browserMediaControlsBehavior={MEDIA_CONTROLS_BEHAVIOR}
        overflowVisible
        acknowledgeRemotionLicense
        style={{ width: size, height: size }}
      />
    </div>
  );
}

export default BotBeePlayer;
