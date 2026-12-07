import {
  getSwarmStrategyPreset,
  SWARM_STRATEGY_PRESETS,
} from "@t3tools/client-runtime/agy/selectors";
import {
  applySwarmBudgetPresetToComposerText,
  applySwarmRoleModelsToComposerText,
  applySwarmStrategyToComposerText,
  extractSwarmBudgetPresetFromComposerText,
  extractSwarmRoleModelsFromComposerText,
  extractSwarmStrategyFromComposerText,
  isSwarmBoardComposerText,
  isSwarmBoardUiComposerText,
  type AgySwarmBudgetPreset,
} from "@t3tools/client-runtime/agyComposerCommands";
import type { AgyOperationalBudget, AgySwarmKind, AgySwarmStrategyMode } from "@t3tools/contracts";
import { msg, T, useGT, useMessages, Var, type Msg } from "gt-react";
import {
  CheckIcon,
  ChevronDownIcon,
  GitForkIcon,
  LayersIcon,
  ShieldAlertIcon,
  SlidersHorizontalIcon,
  UsersIcon,
  XIcon,
} from "lucide-react";
import { useState } from "react";

import { Badge } from "~/components/ui/badge";
import { Button } from "~/components/ui/button";
import { Input } from "~/components/ui/input";
import { Popover, PopoverPopup, PopoverTrigger } from "~/components/ui/popover";
import { cn } from "~/lib/utils";
import { SWARM_BUDGET_PRESETS, type SwarmBudgetPresetOption } from "./swarmFormatters";

const BUDGET_PRESET_LABELS: Readonly<Record<SwarmBudgetPresetOption["id"], string | Msg>> = {
  none: msg("No cap"),
  compact: msg("Compact ($3 / 200k)"),
  standard: msg("Standard ($12 / 1M)"),
  extended: msg("Extended ($35 / 3M)"),
};

const BUDGET_PRESET_ID_TO_DIRECTIVE: Readonly<
  Record<SwarmBudgetPresetOption["id"], AgySwarmBudgetPreset | null>
> = {
  none: null,
  compact: "light",
  standard: "standard",
  extended: "deep",
};

const DIRECTIVE_TO_BUDGET_PRESET_ID: Readonly<
  Record<AgySwarmBudgetPreset, SwarmBudgetPresetOption["id"]>
> = {
  light: "compact",
  standard: "standard",
  deep: "extended",
};

function StrategyIcon(props: { readonly mode: AgySwarmStrategyMode }) {
  if (props.mode === "fanout_fanin") return <GitForkIcon className="size-3.5 shrink-0" />;
  if (props.mode === "staged_pipeline") return <LayersIcon className="size-3.5 shrink-0" />;
  if (props.mode === "adversarial") return <ShieldAlertIcon className="size-3.5 shrink-0" />;
  return <UsersIcon className="size-3.5 shrink-0" />;
}

export interface SwarmStrategyPickerProps {
  readonly composerText: string;
  readonly onComposerTextChange: (nextText: string) => void;
  readonly defaultCommand?: AgySwarmKind | undefined;
  readonly disabled?: boolean | undefined;
  readonly budgetPresetId?: SwarmBudgetPresetOption["id"] | undefined;
  readonly onBudgetPresetChange?:
    | ((presetId: SwarmBudgetPresetOption["id"], budget: AgyOperationalBudget | null) => void)
    | undefined;
  readonly roleModelHints?: Readonly<Record<string, string>> | undefined;
  readonly onRoleModelHintsChange?: ((hints: Readonly<Record<string, string>>) => void) | undefined;
}

export function SwarmStrategyPicker(props: SwarmStrategyPickerProps) {
  const gt = useGT();
  const resolve = useMessages();
  const [open, setOpen] = useState(false);
  const [showAdvanced, setShowAdvanced] = useState(false);

  const isBoardCommand = isSwarmBoardUiComposerText(props.composerText);
  const activeStrategy = extractSwarmStrategyFromComposerText(props.composerText);
  const activePreset = activeStrategy ? getSwarmStrategyPreset(activeStrategy) : null;
  const parsedBudgetDirective = extractSwarmBudgetPresetFromComposerText(props.composerText);
  const activeBudgetPresetId: SwarmBudgetPresetOption["id"] =
    props.budgetPresetId ??
    (parsedBudgetDirective ? DIRECTIVE_TO_BUDGET_PRESET_ID[parsedBudgetDirective] : "none");
  const activeRoleHints =
    props.roleModelHints ?? extractSwarmRoleModelsFromComposerText(props.composerText);
  const hasBoardPrefix = isSwarmBoardComposerText(props.composerText);
  const resolvedDefaultCommand: AgySwarmKind =
    props.defaultCommand ?? (activePreset ? activePreset.recommendedKind : "swarm");

  const handleSelectStrategy = (mode: AgySwarmStrategyMode | null) => {
    const nextText = applySwarmStrategyToComposerText(
      props.composerText,
      mode,
      props.defaultCommand ?? (mode ? getSwarmStrategyPreset(mode).recommendedKind : "swarm"),
    );
    props.onComposerTextChange(nextText);
    if (mode === null) {
      setOpen(false);
    }
  };

  const handleBudgetPresetSelect = (preset: SwarmBudgetPresetOption) => {
    const directivePreset = BUDGET_PRESET_ID_TO_DIRECTIVE[preset.id];
    const nextText = applySwarmBudgetPresetToComposerText(
      props.composerText,
      directivePreset,
      resolvedDefaultCommand,
    );
    props.onComposerTextChange(nextText);
    props.onBudgetPresetChange?.(preset.id, preset.budget);
  };

  const handleRoleHintChange = (roleName: string, value: string) => {
    const next: Record<string, string> = { ...activeRoleHints };
    if (value.trim().length === 0) {
      delete next[roleName];
    } else {
      next[roleName] = value;
    }
    const nextText = applySwarmRoleModelsToComposerText(
      props.composerText,
      next,
      resolvedDefaultCommand,
    );
    props.onComposerTextChange(nextText);
    props.onRoleModelHintsChange?.(next);
  };

  if (isBoardCommand) {
    return null;
  }

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger
        render={
          <Button
            type="button"
            variant={activePreset ? "secondary" : "outline"}
            size="xs-pill"
            disabled={props.disabled}
            data-testid="swarm-strategy-picker-trigger"
            aria-label={
              activePreset
                ? gt`Swarm strategy: ${{ strategy: resolve(activePreset.label) }}`
                : gt`Choose swarm strategy`
            }
          />
        }
      >
        {activePreset ? (
          <StrategyIcon mode={activePreset.mode} />
        ) : (
          <SlidersHorizontalIcon className="size-3.5 shrink-0" />
        )}
        <span className="max-w-[11rem] truncate">
          {activePreset ? resolve(activePreset.label) : <T>Strategy</T>}
        </span>
        <ChevronDownIcon className="size-3 shrink-0 opacity-70" />
      </PopoverTrigger>

      <PopoverPopup align="start" sideOffset={6} className="w-[min(26rem,calc(100vw-2rem))]">
        <div className="flex flex-col gap-3" data-testid="swarm-strategy-picker-popover">
          <div className="flex items-start justify-between gap-2">
            <div className="flex flex-col gap-0.5">
              <span className="text-xs font-semibold text-foreground">
                <T>Swarm strategy mode</T>
              </span>
              <span className="text-2xs text-muted-foreground">
                {hasBoardPrefix ? (
                  <T>Updates the strategy directive in your prompt.</T>
                ) : (
                  <T>Prepends a swarm command and strategy directive to your prompt.</T>
                )}
              </span>
            </div>
            {activeStrategy ? (
              <Button
                type="button"
                variant="ghost-muted"
                size="micro"
                data-testid="swarm-strategy-clear"
                onClick={() => handleSelectStrategy(null)}
              >
                <XIcon />
                <T>Clear</T>
              </Button>
            ) : null}
          </div>

          <div className="flex flex-col gap-1.5" role="radiogroup" aria-label={gt`Swarm strategy`}>
            {SWARM_STRATEGY_PRESETS.map((preset) => {
              const selected = activeStrategy === preset.mode;
              return (
                <button
                  key={preset.mode}
                  type="button"
                  role="radio"
                  aria-checked={selected}
                  data-testid={`swarm-strategy-option-${preset.mode}`}
                  onClick={() => handleSelectStrategy(preset.mode)}
                  className={cn(
                    "flex w-full cursor-pointer flex-col gap-1.5 rounded-lg border px-2.5 py-2 text-left transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
                    selected
                      ? "border-primary/50 bg-primary/8"
                      : "border-border/60 bg-card/40 hover:border-border hover:bg-muted/40",
                  )}
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="inline-flex min-w-0 items-center gap-1.5 text-xs font-semibold text-foreground">
                      <StrategyIcon mode={preset.mode} />
                      <span className="truncate">{resolve(preset.label)}</span>
                    </span>
                    <div className="flex shrink-0 items-center gap-1">
                      <Badge variant="outline" size="sm">
                        /{preset.recommendedKind}
                      </Badge>
                      {selected ? (
                        <CheckIcon aria-hidden className="size-3.5 text-primary" />
                      ) : null}
                    </div>
                  </div>
                  <p className="text-2xs leading-4 text-muted-foreground">
                    {resolve(preset.shortDescription)}
                  </p>
                  <div className="flex flex-wrap items-center gap-1">
                    {preset.defaultStages.map((stage) => (
                      <span
                        key={stage}
                        className="rounded-sm bg-muted/70 px-1.5 py-0.5 font-mono text-3xs text-muted-foreground"
                      >
                        {stage}
                      </span>
                    ))}
                  </div>
                </button>
              );
            })}
          </div>

          {activePreset ? (
            <div className="flex flex-col gap-2 rounded-lg border border-border/60 bg-muted/25 p-2.5">
              <div className="flex flex-col gap-1">
                <span className="text-3xs font-semibold uppercase tracking-wider text-muted-foreground">
                  <T>Provider diversity hint</T>
                </span>
                <p className="text-2xs leading-4 text-foreground/85">
                  {resolve(activePreset.providerDiversityHint)}
                </p>
              </div>

              <div className="flex flex-col gap-1">
                <span className="text-3xs font-semibold uppercase tracking-wider text-muted-foreground">
                  <T>Budget cap preset (optional)</T>
                </span>
                <div className="flex flex-wrap gap-1">
                  {SWARM_BUDGET_PRESETS.map((preset) => (
                    <Button
                      key={preset.id}
                      type="button"
                      size="micro"
                      variant={activeBudgetPresetId === preset.id ? "default" : "outline"}
                      aria-pressed={activeBudgetPresetId === preset.id}
                      data-testid={`swarm-strategy-budget-${preset.id}`}
                      onClick={() => handleBudgetPresetSelect(preset)}
                    >
                      {resolve(BUDGET_PRESET_LABELS[preset.id])}
                    </Button>
                  ))}
                </div>
              </div>

              <div className="flex flex-col gap-1.5">
                <Button
                  type="button"
                  variant="ghost-muted"
                  size="micro"
                  className="self-start"
                  aria-expanded={showAdvanced}
                  data-testid="swarm-strategy-role-hints-toggle"
                  onClick={() => setShowAdvanced((current) => !current)}
                >
                  {showAdvanced ? (
                    <T>Hide role model hints</T>
                  ) : (
                    <T>
                      Role model hints (<Var>{activePreset.roleTemplates.length}</Var>)
                    </T>
                  )}
                </Button>
                {showAdvanced ? (
                  <div className="flex flex-col gap-1.5">
                    {activePreset.roleTemplates.map((role) => (
                      <div key={role.name} className="flex items-center gap-2">
                        <span className="w-24 shrink-0 truncate font-mono text-2xs text-foreground">
                          @{role.name}
                        </span>
                        <Input
                          size="sm"
                          value={activeRoleHints[role.name] ?? ""}
                          placeholder={gt`e.g. provider/model`}
                          aria-label={gt`Model hint for ${{ role: role.name }}`}
                          data-testid={`swarm-strategy-role-hint-${role.name}`}
                          onChange={(event) =>
                            handleRoleHintChange(role.name, event.currentTarget.value)
                          }
                        />
                      </div>
                    ))}
                  </div>
                ) : null}
              </div>
            </div>
          ) : null}
        </div>
      </PopoverPopup>
    </Popover>
  );
}
