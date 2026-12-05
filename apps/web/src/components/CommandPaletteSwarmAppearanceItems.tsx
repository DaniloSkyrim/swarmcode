import { useGT, useMessages } from "gt-react";
import { CheckIcon, PaletteIcon, RotateCcwIcon, ScalingIcon, ShieldAlertIcon } from "lucide-react";

import { reloadInSafeTheme } from "../agy/safeTheme";
import { persistClientSettingsPatch, useClientSettings } from "../hooks/useSettings";
import { useTheme } from "../hooks/useTheme";
import {
  ADDON_ICON_CLASS,
  ITEM_ICON_CLASS,
  type CommandPaletteActionItem,
  type CommandPaletteSubmenuItem,
} from "./CommandPalette.logic";
import {
  ACCENT_PRESETS,
  INTERFACE_DENSITY_STOPS,
  isNeutralThemeActive,
  resetAppearance,
} from "./swarm/SwarmAppearanceControls";

export function useCommandPaletteSwarmAppearanceItems(): Array<
  CommandPaletteActionItem | CommandPaletteSubmenuItem
> {
  const gt = useGT();
  const messages = useMessages();
  const { theme, themeHalves, resolvedTheme } = useTheme();
  const fontSizeInterface = useClientSettings((settings) => settings.fontSizeInterface);
  const accentPreset = useClientSettings((settings) => settings.accentPreset);
  const neutralActive = isNeutralThemeActive(theme, themeHalves, resolvedTheme);

  const items: Array<CommandPaletteActionItem | CommandPaletteSubmenuItem> = [
    {
      kind: "submenu",
      value: "action:change-interface-density",
      searchTerms: ["density", "compact", "comfortable", "spacious", "zoom", "scale", "size"],
      title: gt`Change interface density`,
      icon: <ScalingIcon className={ITEM_ICON_CLASS} />,
      addonIcon: <ScalingIcon className={ADDON_ICON_CLASS} />,
      groups: [
        {
          value: "interface-density",
          label: gt`Change interface density`,
          items: INTERFACE_DENSITY_STOPS.map((stop) => {
            const label = messages(stop.label);
            const isCurrent = fontSizeInterface === stop.fontSize;
            return {
              kind: "action",
              value: `density:${stop.id}`,
              title: label,
              searchTerms: [label, stop.id, "density", "zoom", "scale", "size"],
              icon: <ScalingIcon className={ITEM_ICON_CLASS} />,
              ...(isCurrent
                ? { titleTrailingContent: <CheckIcon aria-hidden className="size-3.5" /> }
                : {}),
              run: async () => {
                await persistClientSettingsPatch({ fontSizeInterface: stop.fontSize });
              },
            };
          }),
        },
      ],
    },
  ];

  if (neutralActive) {
    items.push({
      kind: "submenu",
      value: "action:change-accent-color",
      searchTerms: ["accent", "color", "primary", "honey", "violet"],
      title: gt`Change accent color`,
      icon: <PaletteIcon className={ITEM_ICON_CLASS} />,
      addonIcon: <PaletteIcon className={ADDON_ICON_CLASS} />,
      groups: [
        {
          value: "accent-color",
          label: gt`Change accent color`,
          items: ACCENT_PRESETS.map((preset) => {
            const label = messages(preset.label);
            const fill = resolvedTheme === "dark" ? preset.darkFill : preset.lightFill;
            const isCurrent = accentPreset === preset.id;
            return {
              kind: "action",
              value: `accent:${preset.id}`,
              title: label,
              searchTerms: [label, preset.id, "accent", "color", "primary"],
              icon: (
                <span
                  aria-hidden
                  className="inline-block size-3.5 shrink-0 rounded-full ring-1 ring-inset ring-foreground/15"
                  style={{ backgroundColor: fill }}
                />
              ),
              ...(isCurrent
                ? { titleTrailingContent: <CheckIcon aria-hidden className="size-3.5" /> }
                : {}),
              run: async () => {
                await persistClientSettingsPatch({ accentPreset: preset.id });
              },
            };
          }),
        },
      ],
    });
  }

  items.push(
    {
      kind: "action",
      value: "action:reset-appearance",
      searchTerms: ["reset", "default", "theme", "appearance"],
      title: gt`Reset appearance`,
      icon: <RotateCcwIcon className={ITEM_ICON_CLASS} />,
      run: async () => {
        resetAppearance();
      },
    },
    {
      kind: "action",
      value: "action:reload-safe-theme",
      searchTerms: ["safe", "recover", "broken", "theme", "css"],
      title: gt`Reload in safe theme`,
      icon: <ShieldAlertIcon className={ITEM_ICON_CLASS} />,
      run: async () => {
        reloadInSafeTheme();
      },
    },
  );

  return items;
}
