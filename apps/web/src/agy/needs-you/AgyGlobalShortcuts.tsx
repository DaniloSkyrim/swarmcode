import { useAtomValue } from "@effect/atom-react";
import type { ThreadId } from "@t3tools/contracts";
import { useNavigate, useParams } from "@tanstack/react-router";
import { useGT } from "gt-react";
import { useEffect } from "react";

import { AgyUnificationDialogHost, openEscalateToSwarmDialog } from "~/agy/unification";
import { isCommandPaletteOpen } from "~/commandPaletteBus";
import { toastManager } from "~/components/ui/toast";
import { resolveShortcutCommand } from "~/keybindings";
import { isTerminalFocused } from "~/lib/terminalFocus";
import { toggleAgyNeedsYouDrawer } from "~/state/agyNeedsYou";
import { botsListAtom } from "~/state/bots";
import { primaryServerKeybindingsAtom } from "~/state/server";
import { resolveThreadRouteTarget } from "~/threadRoutes";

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
 * Handles global Swarmcode shortcuts (`needsYou.toggle` / Alt+N, `bots.openHive` / Alt+B,
 * and `bots.escalateToSwarm` / Alt+Shift+S) across every `_chat.*` route while respecting
 * terminal focus, editable inputs, keybinding capture inputs, and the command palette.
 * Also hosts the global Swarm-Bot unification modals.
 */
export function AgyGlobalShortcuts() {
  const gt = useGT();
  const navigate = useNavigate();
  const keybindings = useAtomValue(primaryServerKeybindingsAtom);
  const bots = useAtomValue(botsListAtom);
  const params = useParams({ strict: false }) as {
    readonly botId?: string | undefined;
    readonly environmentId?: string | undefined;
    readonly threadId?: string | undefined;
  };
  const threadRouteTarget = resolveThreadRouteTarget(params);
  const activeThreadRef = threadRouteTarget?.kind === "server" ? threadRouteTarget.threadRef : null;

  const activeBot =
    params.botId !== undefined
      ? (bots.find((bot) => bot.id === params.botId) ?? null)
      : activeThreadRef !== null
        ? (bots.find(
            (bot) =>
              bot.environmentId === activeThreadRef.environmentId &&
              bot.mainThreadId === activeThreadRef.threadId,
          ) ?? null)
        : null;
  const activeBotSourceThreadId: ThreadId | null =
    activeBot === null
      ? null
      : activeThreadRef !== null && activeThreadRef.environmentId === activeBot.environmentId
        ? activeThreadRef.threadId
        : activeBot.mainThreadId;

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- window keydown listener for global Needs You, Bot Hive, and Escalate-to-Swarm shortcuts across all _chat routes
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
          candidate === "needsYou.toggle" ||
          candidate === "bots.openHive" ||
          candidate === "bots.escalateToSwarm",
      });

      if (command === "needsYou.toggle") {
        event.preventDefault();
        event.stopPropagation();
        toggleAgyNeedsYouDrawer();
      } else if (command === "bots.openHive") {
        event.preventDefault();
        event.stopPropagation();
        void navigate({ to: "/bots" });
      } else if (command === "bots.escalateToSwarm") {
        event.preventDefault();
        event.stopPropagation();
        if (activeBot !== null && activeBotSourceThreadId !== null) {
          openEscalateToSwarmDialog({
            environmentId: activeBot.environmentId,
            botId: activeBot.id,
            botName: activeBot.name,
            sourceThreadId: activeBotSourceThreadId,
          });
        } else {
          toastManager.add({
            type: "info",
            title: gt`No active bot conversation`,
            description: gt`Open a bot workspace or conversation first to escalate it into a swarm.`,
          });
        }
      }
    };

    window.addEventListener("keydown", onKeyDown);
    return () => {
      window.removeEventListener("keydown", onKeyDown);
    };
  }, [activeBot, activeBotSourceThreadId, gt, keybindings, navigate]);

  return <AgyUnificationDialogHost />;
}
