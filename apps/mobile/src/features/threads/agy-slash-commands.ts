// Fork: the Antigravity prompt commands for the mobile `/` menu and Swarm v2 strategy composer helpers.
// UI commands are web-only for now, and commands do not stack here because the menu builder sees only
// the text of the trigger.
import {
  agyMenuCommands,
  agyNativeCommandNames,
  applySwarmStrategyToComposerText,
  extractSwarmStrategyFromComposerText,
  isSwarmBoardComposerText,
} from "@t3tools/client-runtime/agyComposerCommands";
import type { AgySwarmKind, AgySwarmStrategyMode, ServerProvider } from "@t3tools/contracts";

import type { MessageResolver } from "../../i18n/messages";
import type { ComposerCommandItem } from "./ComposerCommandPopover";

const NO_UI_COMMANDS: ReadonlySet<string> = new Set();

export function agySlashCommandItems(input: {
  readonly query: string;
  readonly providerSlashCommands: ServerProvider["slashCommands"];
  readonly resolve: MessageResolver;
}): ComposerCommandItem[] {
  const query = input.query.toLowerCase();
  return agyMenuCommands({
    textBeforeTrigger: "",
    nativeNames: agyNativeCommandNames(input.providerSlashCommands),
    uiAvailable: NO_UI_COMMANDS,
    resolve: input.resolve,
  })
    .filter((command) => command.name.includes(query))
    .map((command) => ({
      id: `agycmd:${command.name}`,
      type: "provider-slash-command" as const,
      command: {
        name: command.name,
        description: command.description,
        ...(command.argumentHint === null ? {} : { input: { hint: command.argumentHint } }),
      },
      label: `/${command.name}`,
      description: command.description,
    }));
}

/** True when the mobile composer should offer the Swarm v2 strategy picker (never on `/swarm board`). */
export function isSwarmStrategyPickerVisible(draftText: string): boolean {
  return isSwarmBoardComposerText(draftText);
}

/** Extracts the active `--strategy=<mode>` from the mobile composer draft, or null when unset/ineligible. */
export function activeSwarmStrategyForDraft(draftText: string): AgySwarmStrategyMode | null {
  return extractSwarmStrategyFromComposerText(draftText);
}

/** Applies, updates, or clears `--strategy=<mode>` on a mobile composer draft without mutating `/swarm board`. */
export function applySwarmStrategyToDraft(
  draftText: string,
  strategy: AgySwarmStrategyMode | null,
  defaultCommand?: AgySwarmKind,
): string {
  return applySwarmStrategyToComposerText(draftText, strategy, defaultCommand);
}
