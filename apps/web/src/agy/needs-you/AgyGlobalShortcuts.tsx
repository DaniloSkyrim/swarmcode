import { useAtomValue } from "@effect/atom-react";
import { useNavigate } from "@tanstack/react-router";
import { useEffect } from "react";

import { isCommandPaletteOpen } from "~/commandPaletteBus";
import { resolveShortcutCommand } from "~/keybindings";
import { isTerminalFocused } from "~/lib/terminalFocus";
import { toggleAgyNeedsYouDrawer } from "~/state/agyNeedsYou";
import { primaryServerKeybindingsAtom } from "~/state/server";

function isEditableShortcutTarget(target: EventTarget | null): boolean {
  if (!(target instanceof Element)) return false;
  if (
    target instanceof HTMLInputElement ||
    target instanceof HTMLTextAreaElement ||
    target instanceof HTMLSelectElement
  ) {
    return true;
  }
  if (target instanceof HTMLElement && target.isContentEditable) return true;
  return target.closest('[contenteditable="true"], [role="textbox"]') !== null;
}

/**
 * Handles global Swarmcode shortcuts (`needsYou.toggle` / Alt+N and `bots.openHive` / Alt+B)
 * across every `_chat.*` route while respecting terminal focus, editable inputs,
 * keybinding capture inputs, and the command palette.
 */
export function AgyGlobalShortcuts() {
  const navigate = useNavigate();
  const keybindings = useAtomValue(primaryServerKeybindingsAtom);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- window keydown listener for global Needs You and Bot Hive shortcuts across all _chat routes
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.isComposing || event.keyCode === 229) return;
      if (isCommandPaletteOpen()) return;
      if (event.target instanceof Element && event.target.closest("[data-keybinding-capture]")) {
        return;
      }
      const terminalFocus = isTerminalFocused();
      const editableFocus = isEditableShortcutTarget(event.target);
      if (terminalFocus || editableFocus) return;

      const command = resolveShortcutCommand(event, keybindings, {
        platform: navigator.platform,
        context: {
          terminalFocus,
          editableFocus,
          modelPickerOpen: false,
        },
        matchCommand: (candidate) =>
          candidate === "needsYou.toggle" || candidate === "bots.openHive",
      });

      if (command === "needsYou.toggle") {
        event.preventDefault();
        event.stopPropagation();
        toggleAgyNeedsYouDrawer();
      } else if (command === "bots.openHive") {
        event.preventDefault();
        event.stopPropagation();
        void navigate({ to: "/bots" });
      }
    };

    window.addEventListener("keydown", onKeyDown);
    return () => {
      window.removeEventListener("keydown", onKeyDown);
    };
  }, [keybindings, navigate]);

  return null;
}
