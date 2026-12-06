import { Radio as RadioPrimitive } from "@base-ui/react/radio";
import { RadioGroup as RadioGroupPrimitive } from "@base-ui/react/radio-group";
import {
  DEFAULT_CLIENT_SETTINGS,
  type AccentPreset,
  type ClientSettings,
  type ClientSettingsPatch,
} from "@t3tools/contracts/settings";
import { msg, useGT, useMessages, type Msg } from "gt-react";
import { CheckIcon } from "lucide-react";

import {
  getClientSettings,
  persistClientSettingsPatch,
  useClientSettings,
} from "../../hooks/useSettings";
import {
  getThemeSnapshot,
  readThemeHalvesRaw,
  refreshTheme,
  setAppearanceMode,
  setTheme,
  useTheme,
} from "../../hooks/useTheme";
import { m } from "../../i18n/messages";
import {
  getThemeDefinition,
  measureThemeColorContrast,
  THEME_HALVES_STORAGE_KEY,
  type ThemeAppearance,
  type ThemeColors,
  type ThemeHalves,
} from "../../themePalette";
import { SettingsGroup } from "../settings/SettingsGroup";
import { SettingResetButton, SettingsRow } from "../settings/settingsLayout";
import { useScopedSettings, useUpdateScopedSettings } from "../settings/useScopedSettings";
import { Button } from "../ui/button";
import { toastManager } from "../ui/toast";

export interface AccentPresetOption {
  readonly id: AccentPreset;
  readonly label: string | Msg;
  readonly lightFill: string;
  readonly darkFill: string;
}

export const ACCENT_PRESETS: ReadonlyArray<AccentPresetOption> = [
  { id: "default", label: msg("Default"), lightFill: "#1b4ed8", darkFill: "#346bf1" },
  {
    id: "honey",
    label: msg("Honey"),
    lightFill: "oklch(0.52 0.112 74)",
    darkFill: "oklch(0.845 0.16 88)",
  },
  {
    id: "violet",
    label: msg("Violet"),
    lightFill: "oklch(0.5 0.19 291)",
    darkFill: "oklch(0.74 0.15 292)",
  },
  {
    id: "frost",
    label: msg("Frost"),
    lightFill: "oklch(0.52 0.115 246)",
    darkFill: "oklch(0.8 0.075 244)",
  },
  {
    id: "emerald",
    label: msg("Emerald"),
    lightFill: "oklch(0.5 0.115 160)",
    darkFill: "oklch(0.8 0.13 160)",
  },
  {
    id: "rose",
    label: msg("Rose"),
    lightFill: "oklch(0.53 0.185 14)",
    darkFill: "oklch(0.76 0.15 12)",
  },
];

export interface InterfaceDensityStop {
  readonly id: "compact" | "comfortable" | "spacious";
  readonly label: string | Msg;
  readonly fontSize: number;
}

export const INTERFACE_DENSITY_STOPS: ReadonlyArray<InterfaceDensityStop> = [
  {
    id: "compact",
    label: msg({ context: "interface density stop, adjective" })`Compact`,
    fontSize: 14,
  },
  { id: "comfortable", label: msg("Comfortable"), fontSize: 16 },
  { id: "spacious", label: msg("Spacious"), fontSize: 18 },
];

const ACCENT_PRESET_SET: ReadonlySet<string> = new Set(ACCENT_PRESETS.map((preset) => preset.id));

function isAccentPreset(value: unknown): value is AccentPreset {
  return typeof value === "string" && ACCENT_PRESET_SET.has(value);
}

export function isNeutralThemeActive(
  theme: string,
  themeHalves: ThemeHalves | null,
  resolvedTheme: ThemeAppearance,
): boolean {
  const activeId = themeHalves?.[resolvedTheme] ?? getThemeDefinition(theme)?.id ?? null;
  return activeId === null;
}

type AppearanceResetSettings = Pick<
  ClientSettings,
  | "appearanceContrast"
  | "glassOpacity"
  | "accentPreset"
  | "fontSizeInterface"
  | "fontSizePrompt"
  | "fontSizeCode"
  | "fontSizeTerminal"
  | "fontFamilySans"
  | "fontFamilyComposer"
  | "fontFamilyCode"
  | "fontFamilyTerminal"
  | "fontSmoothing"
>;

function pickAppearanceResetSettings(settings: ClientSettings): AppearanceResetSettings {
  return {
    appearanceContrast: settings.appearanceContrast,
    glassOpacity: settings.glassOpacity,
    accentPreset: settings.accentPreset,
    fontSizeInterface: settings.fontSizeInterface,
    fontSizePrompt: settings.fontSizePrompt,
    fontSizeCode: settings.fontSizeCode,
    fontSizeTerminal: settings.fontSizeTerminal,
    fontFamilySans: settings.fontFamilySans,
    fontFamilyComposer: settings.fontFamilyComposer,
    fontFamilyCode: settings.fontFamilyCode,
    fontFamilyTerminal: settings.fontFamilyTerminal,
    fontSmoothing: settings.fontSmoothing,
  };
}

const DEFAULT_APPEARANCE_RESET_SETTINGS: AppearanceResetSettings =
  pickAppearanceResetSettings(DEFAULT_CLIENT_SETTINGS);

const APPEARANCE_RESET_KEYS = Object.keys(DEFAULT_APPEARANCE_RESET_SETTINGS) as ReadonlyArray<
  keyof AppearanceResetSettings
>;

function isAppearanceCustomized(
  themeState: {
    readonly theme: string;
    readonly appearanceMode: string;
    readonly themeHalves: ThemeHalves | null;
  },
  settings: ClientSettings,
): boolean {
  if (
    themeState.theme !== "system" ||
    themeState.appearanceMode !== "system" ||
    themeState.themeHalves !== null
  ) {
    return true;
  }
  return APPEARANCE_RESET_KEYS.some(
    (key) => settings[key] !== DEFAULT_APPEARANCE_RESET_SETTINGS[key],
  );
}

function restoreThemeHalves(halves: { readonly light?: string; readonly dark?: string }): void {
  if (typeof window === "undefined") return;
  try {
    if (halves.light === undefined && halves.dark === undefined) {
      window.localStorage.removeItem(THEME_HALVES_STORAGE_KEY);
    } else {
      window.localStorage.setItem(THEME_HALVES_STORAGE_KEY, JSON.stringify(halves));
    }
  } catch {
    // Ignore storage write errors during undo.
  }
  refreshTheme();
}

export function resetAppearance(): void {
  const previousThemeState = getThemeSnapshot();
  const previousHalves = readThemeHalvesRaw();
  const previousSettings = pickAppearanceResetSettings(getClientSettings());

  setAppearanceMode("system");
  setTheme("system");
  void persistClientSettingsPatch(DEFAULT_APPEARANCE_RESET_SETTINGS satisfies ClientSettingsPatch);

  let toastId: string | null = null;
  toastId = toastManager.add({
    title: m(msg("Appearance reset")),
    actionProps: {
      children: m(msg("Undo")),
      onClick: () => {
        setAppearanceMode(previousThemeState.appearanceMode);
        setTheme(previousThemeState.theme);
        if (previousHalves.light !== undefined || previousHalves.dark !== undefined) {
          restoreThemeHalves(previousHalves);
        }
        void persistClientSettingsPatch(previousSettings satisfies ClientSettingsPatch);
        if (toastId !== null) toastManager.close(toastId);
      },
    },
  });
}

export function AccentPresetRow() {
  const gt = useGT();
  const messages = useMessages();
  const { theme, themeHalves, resolvedTheme } = useTheme();
  const settings = useScopedSettings();
  const updateSettings = useUpdateScopedSettings();

  if (!isNeutralThemeActive(theme, themeHalves, resolvedTheme)) {
    return null;
  }

  return (
    <SettingsGroup className="mt-3">
      <SettingsRow
        title={gt`Accent`}
        description={gt`Recolors buttons, links and focus in the default theme. Named themes keep their own accent.`}
        resetAction={
          settings.accentPreset !== DEFAULT_CLIENT_SETTINGS.accentPreset ? (
            <SettingResetButton
              ariaLabel={gt`Reset accent to default`}
              onClick={() => updateSettings({ accentPreset: DEFAULT_CLIENT_SETTINGS.accentPreset })}
            />
          ) : null
        }
        control={
          <RadioGroupPrimitive
            aria-label={gt`Accent`}
            className="flex flex-wrap items-center"
            value={settings.accentPreset}
            onValueChange={(value) => {
              if (isAccentPreset(value)) {
                updateSettings({ accentPreset: value });
              }
            }}
          >
            {ACCENT_PRESETS.map((preset) => {
              const presetLabel = messages(preset.label);
              const fill = resolvedTheme === "dark" ? preset.darkFill : preset.lightFill;
              return (
                <RadioPrimitive.Root
                  key={preset.id}
                  value={preset.id}
                  aria-label={presetLabel}
                  title={presetLabel}
                  className="group relative flex size-8 shrink-0 cursor-pointer items-center justify-center rounded-full outline-none focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring"
                >
                  <span
                    aria-hidden
                    className="flex size-7 items-center justify-center rounded-full transition-shadow duration-150 group-hover:ring-2 group-hover:ring-inset group-hover:ring-ring/50 group-data-checked:ring-2 group-data-checked:ring-inset group-data-checked:ring-ring"
                  >
                    <span
                      aria-hidden
                      className="size-5 rounded-full"
                      style={{ backgroundColor: fill }}
                    />
                  </span>
                </RadioPrimitive.Root>
              );
            })}
          </RadioGroupPrimitive>
        }
      />
    </SettingsGroup>
  );
}

export function ResetAppearanceButton() {
  const gt = useGT();
  const { theme, appearanceMode, themeHalves } = useTheme();
  const settings = useClientSettings();

  if (!isAppearanceCustomized({ theme, appearanceMode, themeHalves }, settings)) {
    return null;
  }

  return (
    <Button size="xs" variant="ghost" onClick={resetAppearance}>
      {gt`Reset appearance`}
    </Button>
  );
}

const CONTRAST_PAIRS: ReadonlyArray<{
  readonly id: string;
  readonly label: string | Msg;
  readonly fg: keyof ThemeColors;
  readonly bg: keyof ThemeColors;
}> = [
  { id: "text", label: msg("Text"), fg: "text", bg: "canvas" },
  { id: "action", label: msg("Action"), fg: "messageActionForeground", bg: "messageAction" },
  { id: "muted", label: msg("Muted"), fg: "mutedForeground", bg: "canvas" },
];

export function ThemeContrastReadout({ colors }: { readonly colors: ThemeColors }) {
  const gt = useGT();
  const messages = useMessages();

  return (
    <div className="flex flex-wrap items-center gap-x-4 gap-y-1 border-t border-border/60 pt-3 text-xs text-muted-foreground tabular-nums">
      {CONTRAST_PAIRS.map((pair) => {
        const ratio = measureThemeColorContrast(colors[pair.fg], colors[pair.bg]);
        if (ratio === null) return null;
        const passes = ratio >= 4.5;
        return (
          <span key={pair.id} className="inline-flex items-center gap-1">
            <span>{messages(pair.label)}</span>
            <span className={passes ? "text-foreground" : "font-medium text-warning-foreground"}>
              {ratio.toFixed(1)}:1
            </span>
            {passes ? (
              <CheckIcon aria-hidden className="size-3 text-muted-foreground" />
            ) : (
              <span className="text-warning-foreground">{gt`Low contrast`}</span>
            )}
          </span>
        );
      })}
    </div>
  );
}
