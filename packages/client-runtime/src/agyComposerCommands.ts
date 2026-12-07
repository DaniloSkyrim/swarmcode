// Fork: composer-side handling of the Antigravity slash commands, shared by web and mobile.
// Native-first: a command the provider or upstream T3 already offers under the same name wins,
// so the fork's entry is hidden and its text reaches the provider untouched. The board commands
// are the exception: the fork's run on every provider and the provider's are hidden.
import {
  AGY_BOARD_COMMANDS,
  AGY_COMMANDS,
  AGY_PROMPT_COMMANDS,
  AGY_UI_COMMANDS,
  formatAgySwarmStrategyDirective,
  isAgyBoardCommandName,
  parseAgyPromptCommands,
  parseAgySwarmStrategyDirective,
  type AgyCommandInfo,
  type AgyPromptCommand,
  type AgySwarmKind,
  type AgySwarmStrategyMode,
  type ProviderInteractionMode,
} from "@t3tools/contracts";
import { mFallback, msg, type M } from "gt-i18n";

/** Slash commands upstream T3 already implements in the composer. */
const UPSTREAM_SLASH_COMMANDS = ["model", "side", "btw", "clear", "compact", "usage-limits"];

const AGY_COMMAND_DESCRIPTIONS: Readonly<Record<string, string>> = {
  plan: msg("Explore, clarify, and draft a reviewable implementation plan before editing"),
  "grill-me": msg("Get interviewed one question at a time, with a recommended answer each"),
  boost: msg("Multi-agent deep reasoning: solve, challenge, fix, and verify in rounds"),
  swarm: msg("Named workers and a verifier coordinating on a shared message board"),
  teamwork: msg("Scoping interview, then a team with milestone review gates"),
  goal: msg("Work autonomously until the goal is verified complete"),
  learn: msg("Turn this session's corrections into a rule or skill you approve"),
  browser: msg("Hand browsing, UI checks, and screenshots to a browser subagent"),
  schedule: msg("Wake the agent later in this thread, once or on a schedule"),
  "run-workflow": msg("Write and run a workflow that orchestrates many agents"),
  "swarm board": msg("Open the live swarm board"),
  diff: msg("Open the diff viewer"),
  rename: msg("Rename this thread"),
  fork: msg("Fork this thread"),
  rewind: msg("Roll the conversation back to an earlier message"),
  settings: msg("Open settings"),
  keybindings: msg("Edit keyboard shortcuts"),
  mcp: msg("Manage MCP servers"),
  skills: msg("Browse skills"),
  usage: msg("Show model usage limits"),
  context: msg("Show context window usage"),
  effort: msg("Set reasoning effort"),
  new: msg("Start a new thread"),
  resume: msg("Find and reopen a thread"),
  copy: msg("Copy the last response"),
  help: msg("List the available commands"),
};

export interface AgyMenuCommand {
  readonly name: string;
  readonly description: string;
  readonly argumentHint: string | null;
  readonly kind: AgyCommandInfo["kind"];
}

/** Lowercased names the fork must yield to: the provider's own commands plus upstream's. */
export function agyNativeCommandNames(
  providerCommands: ReadonlyArray<{ readonly name: string }>,
): ReadonlySet<string> {
  return new Set([
    ...UPSTREAM_SLASH_COMMANDS,
    ...providerCommands
      .map((command) => command.name.toLowerCase())
      .filter((name) => !isAgyBoardCommandName(name)),
  ]);
}

/** False for a provider command the fork replaces, so the menu shows one entry per name. */
export function agyKeepsProviderCommand(command: { readonly name: string }): boolean {
  return !isAgyBoardCommandName(command.name);
}

function isYielded(name: string, nativeNames: ReadonlySet<string>): boolean {
  return nativeNames.has(name) || nativeNames.has(name.split(" ")[0] ?? name);
}

/**
 * True when everything before the cursor is only fork prompt commands (`/plan /grill-me `), so a
 * further command can stack on them.
 */
export function agyCommandsMayStack(textBeforeTrigger: string): boolean {
  const tokens = textBeforeTrigger.trim().split(/\s+/u).filter(Boolean);
  return tokens.every((token) => AGY_PROMPT_COMMANDS.some((command) => token === `/${command}`));
}

/**
 * The fork's commands for the `/` menu. Prompt commands may stack after earlier prompt commands;
 * UI commands appear only at the start of an empty prompt and only when `uiAvailable` has them.
 */
export function agyMenuCommands(input: {
  readonly textBeforeTrigger: string;
  readonly nativeNames: ReadonlySet<string>;
  readonly uiAvailable: ReadonlySet<string>;
  readonly resolve?: M;
}): AgyMenuCommand[] {
  const resolve = input.resolve ?? mFallback;
  const atStart = input.textBeforeTrigger.trim() === "";
  if (!atStart && !agyCommandsMayStack(input.textBeforeTrigger)) return [];
  const used = new Set(input.textBeforeTrigger.trim().split(/\s+/u));
  return AGY_COMMANDS.filter((command) => {
    if (isYielded(command.name, input.nativeNames)) return false;
    if (command.kind === "ui") return atStart && input.uiAvailable.has(command.name);
    return !used.has(`/${command.name}`);
  }).map((command) => ({
    name: command.name,
    argumentHint: command.argumentHint,
    kind: command.kind,
    description: resolve(AGY_COMMAND_DESCRIPTIONS[command.name] ?? command.description),
  }));
}

/** `/plan` at the start of a message, alone or stacked, sends the turn in plan mode. */
export function agyInteractionModeForText(text: string): ProviderInteractionMode {
  return parseAgyPromptCommands(text)?.commands.includes("plan") ? "plan" : "default";
}

export interface AgyUiCommandCall {
  readonly name: (typeof AGY_UI_COMMANDS)[number];
  readonly argument: string;
}

/**
 * A message that is exactly one UI command, such as `/diff` or `/rename New title`. Returns
 * null for anything else, for commands that are unavailable, and for ones a native command owns.
 */
export function parseAgyUiCommand(
  text: string,
  nativeNames: ReadonlySet<string>,
  uiAvailable: ReadonlySet<string>,
): AgyUiCommandCall | null {
  const match = /^\/(swarm\s+board|[a-z][a-z-]*)(?:\s+([\s\S]*))?$/u.exec(text.trim());
  const rawName = match?.[1]?.replace(/\s+/u, " ");
  const name = AGY_UI_COMMANDS.find((candidate) => candidate === rawName);
  if (name === undefined || !uiAvailable.has(name) || isYielded(name, nativeNames)) return null;
  const argument = (match?.[2] ?? "").trim();
  if (name === "rename" ? argument.length === 0 : argument.length > 0) return null;
  return { name, argument };
}

/** Whether picking this command from the menu runs it at once instead of inserting `/name `. */
export function agyUiCommandRunsOnSelect(name: string): boolean {
  return AGY_UI_COMMANDS.some((command) => command === name) && name !== "rename";
}

/** `/name` for every command the fork offers right now, for a `/help` listing. */
export function agyHelpCommandNames(
  nativeNames: ReadonlySet<string>,
  uiAvailable: ReadonlySet<string>,
): string[] {
  return agyMenuCommands({ textBeforeTrigger: "", nativeNames, uiAvailable }).map(
    (command) => `/${command.name}`,
  );
}

const SWARM_BOARD_UI_EXACT_PATTERN = /^\s*\/swarm\s+board\s*$/u;

/**
 * True when the composer text invokes a board slash command (`/swarm`, `/teamwork`, or `/boost`,
 * alone or stacked after other fork prompt commands) and is NOT the `/swarm board` UI command.
 */
export function isSwarmBoardComposerText(text: string): boolean {
  if (SWARM_BOARD_UI_EXACT_PATTERN.test(text)) return false;
  const parsed = parseAgyPromptCommands(text);
  if (parsed === null) return false;
  return parsed.commands.some((command) => AGY_BOARD_COMMANDS.includes(command));
}

/**
 * Extracts the active Swarm v2 strategy mode from composer text (e.g. `/swarm --strategy=staged_pipeline ...`).
 * Returns null for `/swarm board`, non-board prompts, plain prose, or unrecognized strategy names.
 */
export function extractSwarmStrategyFromComposerText(text: string): AgySwarmStrategyMode | null {
  if (!isSwarmBoardComposerText(text)) return null;
  return parseAgySwarmStrategyDirective(text).strategy;
}

interface LeadingCommandSplit {
  readonly commands: ReadonlyArray<AgyPromptCommand>;
  readonly prefix: string;
  readonly tail: string;
}

function splitLeadingPromptCommands(text: string): LeadingCommandSplit | null {
  let cursor = 0;
  while (cursor < text.length && /\s/u.test(text[cursor]!)) {
    cursor += 1;
  }
  const commands: AgyPromptCommand[] = [];
  let lastCommandEnd = cursor;

  while (cursor < text.length && text[cursor] === "/") {
    const slice = text.slice(cursor);
    const match = /^\/([a-z][a-z-]*)(?=\s|$)/u.exec(slice);
    const name = match?.[1];
    if (match === null || name === undefined) break;
    const command = AGY_PROMPT_COMMANDS.find((candidate) => candidate === name);
    if (command === undefined) break;
    if (command === "swarm" && /^\/swarm\s+board\s*$/u.test(slice)) break;
    if (!commands.includes(command)) commands.push(command);
    lastCommandEnd = cursor + match[0].length;
    cursor = lastCommandEnd;
    while (cursor < text.length && /\s/u.test(text[cursor]!)) {
      cursor += 1;
    }
  }

  if (commands.length === 0) return null;
  return {
    commands,
    prefix: text.slice(0, lastCommandEnd).trim(),
    tail: text.slice(lastCommandEnd),
  };
}

/**
 * Inserts, replaces, or strips `--strategy=<mode>` on composer text for `/swarm`, `/teamwork`, and
 * `/boost` prompts while never modifying `/swarm board` or preserving multi-line task formatting.
 */
export function applySwarmStrategyToComposerText(
  text: string,
  strategy: AgySwarmStrategyMode | null,
  defaultCommand: AgySwarmKind = "swarm",
): string {
  if (SWARM_BOARD_UI_EXACT_PATTERN.test(text)) {
    return text;
  }

  const split = splitLeadingPromptCommands(text);
  const hasBoardCommand =
    split !== null && split.commands.some((command) => AGY_BOARD_COMMANDS.includes(command));

  if (!hasBoardCommand) {
    if (strategy === null) return text;
    const directive = formatAgySwarmStrategyDirective(strategy);
    if (split !== null) {
      const trimmedTail = split.tail.trimStart();
      if (trimmedTail.length === 0) {
        return `${split.prefix} /${defaultCommand} ${directive} `;
      }
      const separator = split.tail.startsWith("\n") ? "\n" : " ";
      return `${split.prefix} /${defaultCommand} ${directive}${separator}${trimmedTail}`;
    }
    const trimmed = text.trimStart();
    return trimmed.length === 0
      ? `/${defaultCommand} ${directive} `
      : `/${defaultCommand} ${directive} ${trimmed}`;
  }

  const leadingWsMatch = /^(\s*)/u.exec(split.tail);
  const leadingWs = leadingWsMatch?.[1] ?? "";
  const afterWs = split.tail.slice(leadingWs.length);
  const parsedDirective = parseAgySwarmStrategyDirective(afterWs);

  if (parsedDirective.rawDirective !== null) {
    const remainder = afterWs.slice(parsedDirective.rawDirective.length);
    if (strategy === null) {
      if (remainder.trim().length === 0) {
        return `${split.prefix} `;
      }
      const remainderHasNewline = /^\r?\n/u.test(remainder);
      return remainderHasNewline
        ? `${split.prefix}${remainder}`
        : `${split.prefix} ${remainder.trimStart()}`;
    }
    const nextDirective = formatAgySwarmStrategyDirective(strategy);
    if (remainder.trim().length === 0) {
      return `${split.prefix} ${nextDirective} `;
    }
    const remainderHasNewline = /^\r?\n/u.test(remainder);
    return remainderHasNewline
      ? `${split.prefix} ${nextDirective}${remainder}`
      : `${split.prefix} ${nextDirective} ${remainder.trimStart()}`;
  }

  if (strategy === null) {
    return text;
  }

  const nextDirective = formatAgySwarmStrategyDirective(strategy);
  if (afterWs.length === 0) {
    return `${split.prefix} ${nextDirective} `;
  }
  const tailHasNewline = leadingWs.includes("\n");
  return tailHasNewline
    ? `${split.prefix} ${nextDirective}\n${afterWs}`
    : `${split.prefix} ${nextDirective} ${afterWs}`;
}
