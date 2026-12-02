import type { BotBeeArchetype, BotBeePersonality, BotBeeWingTint } from "@t3tools/contracts";
import {
  BOT_BEE_ARCHETYPES,
  BOT_BEE_CELL_COLORS,
  BOT_BEE_CELL_COLOR_KEYS,
  BOT_BEE_WING_PALETTES,
  BOT_BEE_WING_TINTS,
  resolveBotBeeCellColor,
  resolveBotBeeCellColorKey,
  resolveBotBeePersonality,
  type BotBeeCellColorKey,
  type BotBeeIdentitySource,
  type BotBeeMood,
} from "@t3tools/shared/beePersonality";
import { T, msg, useGT, useMessages, type Msg } from "gt-react";
import { RotateCcwIcon } from "lucide-react";
import { useState } from "react";

import { Button } from "~/components/ui/button";
import { cn } from "~/lib/utils";
import { BotBeeArt } from "./BotBeeArt";
import { BotBeeAvatar } from "./BotBeeAvatar";

const ARCHETYPE_LABELS: Readonly<Record<BotBeeArchetype, string | Msg>> = {
  worker: msg({ context: "bot bee archetype" })`Worker`,
  scout: msg({ context: "bot bee archetype" })`Scout`,
  queen: msg({ context: "bot bee archetype" })`Queen`,
  guard: msg({ context: "bot bee archetype" })`Guard`,
  alchemist: msg({ context: "bot bee archetype" })`Alchemist`,
  pollinator: msg({ context: "bot bee archetype" })`Pollinator`,
};

const ARCHETYPE_ROLES: Readonly<Record<BotBeeArchetype, string | Msg>> = {
  worker: msg({ context: "bot bee archetype role" })`Builder and repo engineer`,
  scout: msg({ context: "bot bee archetype role" })`QA explorer and researcher`,
  queen: msg({ context: "bot bee archetype role" })`Planner and coordinator`,
  guard: msg({ context: "bot bee archetype role" })`Reviewer and gatekeeper`,
  alchemist: msg({ context: "bot bee archetype role" })`Designer and experimenter`,
  pollinator: msg({ context: "bot bee archetype role" })`Inbox and release courier`,
};

const WING_TINT_LABELS: Readonly<Record<BotBeeWingTint, string | Msg>> = {
  ice: msg({ context: "bot bee wing tint" })`Ice`,
  honey: msg({ context: "bot bee wing tint" })`Honey`,
  violet: msg({ context: "bot bee wing tint" })`Violet`,
  mint: msg({ context: "bot bee wing tint" })`Mint`,
  rose: msg({ context: "bot bee wing tint" })`Rose`,
};

const CELL_COLOR_LABELS: Readonly<Record<BotBeeCellColorKey, string | Msg>> = {
  accent: msg({ context: "bot hive cell colour" })`Violet`,
  info: msg({ context: "bot hive cell colour" })`Sky`,
  success: msg({ context: "bot hive cell colour" })`Mint`,
  warning: msg({ context: "bot hive cell colour" })`Honey`,
  error: msg({ context: "bot hive cell colour" })`Nectar`,
  neutral: msg({ context: "bot hive cell colour" })`Sand`,
};

const AUDITION_MOODS: ReadonlyArray<{
  readonly mood: BotBeeMood;
  readonly label: string | Msg;
}> = [
  { mood: "idle", label: msg({ context: "bot bee mood audition" })`Idle` },
  { mood: "working", label: msg({ context: "bot bee mood audition" })`Working` },
  { mood: "thinking", label: msg({ context: "bot bee mood audition" })`Thinking` },
  { mood: "alert", label: msg({ context: "bot bee mood audition" })`Alert` },
  { mood: "celebrating", label: msg({ context: "bot bee mood audition" })`Celebrate` },
];

export interface BotBeeStudioSectionProps {
  /** Current explicit bee personality, or undefined when auto-derived from bot metadata. */
  readonly value: BotBeePersonality | undefined;
  /** Called whenever the user picks a bee archetype/wing tint or resets to auto. */
  readonly onChange: (next: BotBeePersonality | undefined) => void;
  /** Bot metadata used to preview automatic derivation and hive cell tint. */
  readonly previewBot?: BotBeeIdentitySource | null | undefined;
  /** Optional hive cell color name (e.g. from avatar.color). */
  readonly color?: string | null | undefined;
  /** Optional callback to also let the user pick hive cell color inside the studio. */
  readonly onColorChange?: ((color: BotBeeCellColorKey) => void) | undefined;
  readonly className?: string | undefined;
}

export function BotBeeStudioSection({
  value,
  onChange,
  previewBot,
  color,
  onColorChange,
  className,
}: BotBeeStudioSectionProps) {
  const gt = useGT();
  const resolveMessage = useMessages();
  const [auditionMood, setAuditionMood] = useState<BotBeeMood>("idle");
  const [burstKey, setBurstKey] = useState(0);

  const resolved = resolveBotBeePersonality({
    ...previewBot,
    bee: value ?? previewBot?.bee,
  });
  const activeColorKey = color ? resolveBotBeeCellColorKey(color) : resolved.cellColorKey;
  const activeCellHex = color ? resolveBotBeeCellColor(color) : resolved.cellColor;
  const isCustom = value !== undefined;

  const triggerBurst = () => {
    setBurstKey((current) => current + 1);
  };

  const selectArchetype = (archetype: BotBeeArchetype) => {
    onChange({
      archetype,
      ...(value?.wingTint !== undefined ? { wingTint: value.wingTint } : {}),
    });
    triggerBurst();
  };

  const selectWingTint = (wingTint: BotBeeWingTint) => {
    onChange({
      archetype: value?.archetype ?? resolved.archetype,
      wingTint,
    });
    triggerBurst();
  };

  const selectMood = (mood: BotBeeMood) => {
    setAuditionMood(mood);
    triggerBurst();
  };

  const resetPersonality = () => {
    onChange(undefined);
    triggerBurst();
  };

  return (
    <section
      aria-label={gt`Bee personality studio`}
      className={cn("rounded-xl border border-border/70 bg-card/45 p-3.5", className)}
    >
      <div className="mb-3 flex items-center justify-between gap-2">
        <div className="min-w-0">
          <div className="flex items-center gap-2">
            <h3 className="font-medium text-foreground text-xs">
              <T>Bee personality</T>
            </h3>
            <span className="rounded-full border border-border/70 bg-secondary/70 px-1.5 py-0.5 text-3xs font-medium text-muted-foreground">
              {isCustom ? <T>Custom</T> : <T>Auto</T>}
            </span>
          </div>
          <p className="truncate text-muted-foreground text-xs">
            {resolveMessage(ARCHETYPE_ROLES[resolved.archetype])}
          </p>
        </div>
        {isCustom ? (
          <Button
            size="xs"
            variant="ghost-muted"
            onClick={resetPersonality}
            aria-label={gt`Reset to automatic bee`}
          >
            <RotateCcwIcon aria-hidden />
            <T>Auto</T>
          </Button>
        ) : null}
      </div>

      <div className="grid gap-3.5 sm:grid-cols-[136px_minmax(0,1fr)]">
        {/* Live Remotion Hero Stage */}
        <div className="flex flex-col items-center justify-between gap-2.5 rounded-lg border border-border/60 bg-background/60 p-3">
          <BotBeeAvatar
            archetype={resolved.archetype}
            wingTint={resolved.wingTint}
            color={activeColorKey}
            mood={auditionMood}
            alertKind={auditionMood === "alert" ? "approval" : null}
            tier="hero"
            size={92}
            burstKey={burstKey}
            playOnMount
            decorative={false}
            label={gt`${{ archetype: resolveMessage(ARCHETYPE_LABELS[resolved.archetype]) }} bee preview`}
          />
          <div className="text-center">
            <div className="font-semibold text-foreground text-xs">
              {resolveMessage(ARCHETYPE_LABELS[resolved.archetype])}
            </div>
            <div className="text-2xs text-muted-foreground">
              <T>Click bee to buzz</T>
            </div>
          </div>
        </div>

        {/* Controls: Archetypes, Wing Tints, Optional Cell Color, Mood Audition */}
        <div className="flex min-w-0 flex-col gap-3">
          <div>
            <div className="mb-1.5 text-2xs font-medium text-muted-foreground">
              <T>Archetype</T>
            </div>
            <div role="group" aria-label={gt`Bee archetype`} className="grid grid-cols-3 gap-1.5">
              {BOT_BEE_ARCHETYPES.map((archetype) => {
                const selected = resolved.archetype === archetype;
                const label = resolveMessage(ARCHETYPE_LABELS[archetype]);
                return (
                  <button
                    key={archetype}
                    type="button"
                    aria-pressed={selected}
                    onClick={() => selectArchetype(archetype)}
                    className={cn(
                      "flex cursor-pointer items-center gap-1.5 rounded-lg border px-2 py-1.5 text-left text-xs transition-colors outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
                      selected
                        ? "border-primary/60 bg-primary/10 font-medium text-foreground ring-1 ring-inset ring-primary/35"
                        : "border-border/70 bg-background/50 text-muted-foreground hover:border-border hover:bg-accent/50 hover:text-foreground",
                    )}
                  >
                    <BotBeeArt
                      archetype={archetype}
                      wingTint={resolved.wingTint}
                      cellColor={activeCellHex}
                      mood="idle"
                      size={24}
                      detailLevel="micro"
                    />
                    <span className="truncate">{label}</span>
                  </button>
                );
              })}
            </div>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <div className="mb-1.5 text-2xs font-medium text-muted-foreground">
                <T>Wing tint</T>
              </div>
              <div
                role="group"
                aria-label={gt`Bee wing tint`}
                className="flex flex-wrap items-center gap-1.5"
              >
                {BOT_BEE_WING_TINTS.map((tint) => {
                  const palette = BOT_BEE_WING_PALETTES[tint];
                  const selected = resolved.wingTint === tint;
                  const label = resolveMessage(WING_TINT_LABELS[tint]);
                  return (
                    <button
                      key={tint}
                      type="button"
                      aria-label={gt`${{ tint: label }} wings`}
                      aria-pressed={selected}
                      onClick={() => selectWingTint(tint)}
                      className={cn(
                        "flex size-6 cursor-pointer items-center justify-center rounded-full border transition-transform outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
                        selected
                          ? "scale-105 border-foreground/80 ring-2 ring-inset ring-background"
                          : "border-border/80 opacity-85 hover:opacity-100",
                      )}
                      style={{ backgroundColor: palette.swatch }}
                    />
                  );
                })}
              </div>
            </div>

            {onColorChange ? (
              <div>
                <div className="mb-1.5 text-2xs font-medium text-muted-foreground">
                  <T>Hive cell</T>
                </div>
                <div
                  role="group"
                  aria-label={gt`Hive cell color`}
                  className="flex flex-wrap items-center gap-1.5"
                >
                  {BOT_BEE_CELL_COLOR_KEYS.map((colorKey) => {
                    const selected = activeColorKey === colorKey;
                    const label = resolveMessage(CELL_COLOR_LABELS[colorKey]);
                    return (
                      <button
                        key={colorKey}
                        type="button"
                        aria-label={gt`${{ color: label }} hive cell`}
                        aria-pressed={selected}
                        onClick={() => {
                          onColorChange(colorKey);
                          triggerBurst();
                        }}
                        className={cn(
                          "flex size-6 cursor-pointer items-center justify-center rounded-full border transition-transform outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
                          selected
                            ? "scale-105 border-foreground/80 ring-2 ring-inset ring-background"
                            : "border-border/80 opacity-85 hover:opacity-100",
                        )}
                        style={{ backgroundColor: BOT_BEE_CELL_COLORS[colorKey] }}
                      />
                    );
                  })}
                </div>
              </div>
            ) : null}
          </div>

          <div>
            <div className="mb-1.5 text-2xs font-medium text-muted-foreground">
              <T>Audition mood</T>
            </div>
            <div role="group" aria-label={gt`Audition bee mood`} className="flex flex-wrap gap-1">
              {AUDITION_MOODS.map((entry) => {
                const active = auditionMood === entry.mood;
                return (
                  <Button
                    key={entry.mood}
                    size="xs"
                    variant={active ? "secondary" : "ghost-muted"}
                    aria-pressed={active}
                    onClick={() => selectMood(entry.mood)}
                  >
                    {resolveMessage(entry.label)}
                  </Button>
                );
              })}
            </div>
          </div>
        </div>
      </div>
    </section>
  );
}
