import {
  agyKeepsProviderCommand,
  agyMenuCommands,
  agyNativeCommandNames,
  applySwarmStrategyToComposerText,
  extractSwarmStrategyFromComposerText,
  isSwarmBoardComposerText,
  isSwarmBoardUiComposerText,
  type AgyMenuCommand,
} from "@t3tools/client-runtime/agyComposerCommands";
import type { AgySwarmKind, AgySwarmStrategyMode } from "@t3tools/contracts";

import type { MessageResolver } from "../../../i18n/messages.ts";

export const AGY_SWARM_SLASH_COMMANDS = ["swarm", "teamwork", "boost"] as const;
export type AgySwarmSlashCommand = (typeof AGY_SWARM_SLASH_COMMANDS)[number];

export interface AgyComposerSlashItem {
  readonly id: string;
  readonly command: AgySwarmSlashCommand | "swarm board";
  readonly label: string;
  readonly description: string;
  readonly argumentHint: string | null;
  readonly opensBoard: boolean;
}

const SWARM_BOARD_UI_SET: ReadonlySet<string> = new Set(["swarm board"]);
const EMPTY_UI_SET: ReadonlySet<string> = new Set();

function isAgySwarmMenuCommand(
  command: AgyMenuCommand,
): command is AgyMenuCommand & { readonly name: AgySwarmSlashCommand | "swarm board" } {
  return (
    command.name === "swarm board" ||
    AGY_SWARM_SLASH_COMMANDS.some((candidate) => candidate === command.name)
  );
}

/**
 * Returns `/swarm`, `/teamwork`, `/boost` (plus `/swarm board` when the thread has an active swarm)
 * for the Nitro composer `/` command menu, following `@t3tools/client-runtime/agyComposerCommands`.
 */
export function agySwarmSlashMenuItems(input: {
  readonly query: string;
  readonly textBeforeTrigger?: string;
  readonly providerSlashCommands: ReadonlyArray<{ readonly name: string }>;
  readonly hasActiveSwarm?: boolean;
  readonly resolve: MessageResolver;
}): AgyComposerSlashItem[] {
  const query = input.query.trim().toLowerCase();
  const menuCommands = agyMenuCommands({
    textBeforeTrigger: input.textBeforeTrigger ?? "",
    nativeNames: agyNativeCommandNames(input.providerSlashCommands),
    uiAvailable: input.hasActiveSwarm === true ? SWARM_BOARD_UI_SET : EMPTY_UI_SET,
    resolve: input.resolve,
  });

  return menuCommands
    .filter(isAgySwarmMenuCommand)
    .filter((command) => query.length === 0 || command.name.toLowerCase().includes(query))
    .map((command) => ({
      id: `agycmd:${command.name}`,
      command: command.name,
      label: `/${command.name}`,
      description: command.description,
      argumentHint: command.argumentHint,
      opensBoard: command.name === "swarm board",
    }));
}

/** Filters out provider slash commands replaced by the fork's `/swarm`, `/teamwork`, `/boost`. */
export function keepsProviderCommandInNitroMenu(command: { readonly name: string }): boolean {
  return agyKeepsProviderCommand(command);
}

/** True when the composer text invokes `/swarm`, `/teamwork`, or `/boost` (never `/swarm board`). */
export function isNitroSwarmComposerDraft(draftText: string): boolean {
  return isSwarmBoardComposerText(draftText);
}

/** True when the composer text is the `/swarm board` UI command to open the live Swarm sheet. */
export function isNitroSwarmBoardCommand(text: string): boolean {
  return isSwarmBoardUiComposerText(text);
}

/** Extracts active `--strategy=<mode>` from the draft text, or null if unset/ineligible. */
export function activeNitroSwarmStrategy(draftText: string): AgySwarmStrategyMode | null {
  return extractSwarmStrategyFromComposerText(draftText);
}

/** Applies or clears `--strategy=<mode>` on the composer draft text cleanly. */
export function applyNitroSwarmStrategy(
  draftText: string,
  strategy: AgySwarmStrategyMode | null,
  defaultCommand?: AgySwarmKind,
): string {
  return applySwarmStrategyToComposerText(draftText, strategy, defaultCommand);
}
