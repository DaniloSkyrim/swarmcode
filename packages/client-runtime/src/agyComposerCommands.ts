// Fork: composer-side handling of the Antigravity slash commands, shared by web and mobile.
// Native-first: a command the provider or upstream T3 already offers under the same name wins,
// so the fork's entry is hidden and its text reaches the provider untouched. The board commands
// are the exception: the fork's run on every provider and the provider's are hidden.
import {
  AGY_BOARD_COMMANDS,
  AGY_COMMANDS,
  AGY_PROMPT_COMMANDS,
  AGY_SWARM_STRATEGY_MODES,
  AGY_UI_COMMANDS,
  formatAgySwarmStrategyDirective,
  isAgyBoardCommandName,
  parseAgyPromptCommands,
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

const AGY_SWARM_BUDGET_PRESETS = ["light", "standard", "deep"] as const;
export type AgySwarmBudgetPreset = (typeof AGY_SWARM_BUDGET_PRESETS)[number];

const SWARM_STRATEGY_TOKEN_PATTERN = /^--strategy=([a-z_]+)(?=\s|$)/u;
const SWARM_BUDGET_TOKEN_PATTERN = /^--budget=(light|standard|deep)(?=\s|$)/u;
const SWARM_ROLE_MODEL_TOKEN_PATTERN =
  /^--role-model=([A-Za-z0-9._/@:-]+)=([A-Za-z0-9._/@:-]+)(?=\s|$)/u;
const SWARM_ROLE_MODEL_TOKEN_SANITIZE_PATTERN = /[^A-Za-z0-9._/@:-]+/gu;

function sanitizeRoleModelToken(raw: string): string {
  return raw.trim().replace(SWARM_ROLE_MODEL_TOKEN_SANITIZE_PATTERN, "");
}

/**
 * True when the composer text invokes the `/swarm board` UI command, alone or after stacked
 * leading fork prompt commands (e.g. `/plan /swarm board`, `/plan /grill-me /swarm board`).
 */
export function isSwarmBoardUiComposerText(text: string): boolean {
  let cursor = 0;
  while (cursor < text.length && /\s/u.test(text[cursor]!)) {
    cursor += 1;
  }
  while (cursor < text.length && text[cursor] === "/") {
    const slice = text.slice(cursor);
    if (/^\/swarm\s+board\s*$/u.test(slice)) {
      return true;
    }
    const match = /^\/([a-z][a-z-]*)(?=\s|$)/u.exec(slice);
    const name = match?.[1];
    if (match === null || name === undefined) return false;
    const command = AGY_PROMPT_COMMANDS.find((candidate) => candidate === name);
    if (command === undefined) return false;
    cursor += match[0].length;
    while (cursor < text.length && /\s/u.test(text[cursor]!)) {
      cursor += 1;
    }
  }
  return false;
}

/**
 * True when the composer text invokes a board slash command (`/swarm`, `/teamwork`, or `/boost`,
 * alone or stacked after other fork prompt commands) and is NOT the `/swarm board` UI command
 * (even when stacked after leading prompt commands like `/plan /swarm board`).
 */
export function isSwarmBoardComposerText(text: string): boolean {
  if (isSwarmBoardUiComposerText(text)) return false;
  const parsed = parseAgyPromptCommands(text);
  if (parsed === null) return false;
  return parsed.commands.some((command) => AGY_BOARD_COMMANDS.includes(command));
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

interface SwarmDirectivesState {
  readonly strategy: AgySwarmStrategyMode | null;
  readonly budget: AgySwarmBudgetPreset | null;
  readonly roleModels: Readonly<Record<string, string>>;
}

interface ParsedLeadingSwarmDirectives extends SwarmDirectivesState {
  readonly matchedAny: boolean;
  readonly leadingWs: string;
  readonly remainder: string;
}

function parseLeadingSwarmDirectives(tail: string): ParsedLeadingSwarmDirectives {
  const leadingWsMatch = /^(\s*)/u.exec(tail);
  const leadingWs = leadingWsMatch?.[1] ?? "";
  let cursor = leadingWs.length;
  let afterLastDirective = cursor;
  let strategy: AgySwarmStrategyMode | null = null;
  let budget: AgySwarmBudgetPreset | null = null;
  const roleModels: Record<string, string> = {};
  let matchedAny = false;

  while (cursor < tail.length) {
    const slice = tail.slice(cursor);
    const strategyMatch = SWARM_STRATEGY_TOKEN_PATTERN.exec(slice);
    const rawStrategy = strategyMatch?.[1];
    const parsedStrategy =
      rawStrategy !== undefined
        ? AGY_SWARM_STRATEGY_MODES.find((candidate) => candidate === rawStrategy)
        : undefined;
    if (strategyMatch !== null && parsedStrategy !== undefined) {
      strategy = parsedStrategy;
      matchedAny = true;
      cursor += strategyMatch[0].length;
      afterLastDirective = cursor;
      while (cursor < tail.length && /\s/u.test(tail[cursor]!)) {
        cursor += 1;
      }
      continue;
    }

    const budgetMatch = SWARM_BUDGET_TOKEN_PATTERN.exec(slice);
    const rawBudget = budgetMatch?.[1];
    const parsedBudget =
      rawBudget !== undefined
        ? AGY_SWARM_BUDGET_PRESETS.find((candidate) => candidate === rawBudget)
        : undefined;
    if (budgetMatch !== null && parsedBudget !== undefined) {
      budget = parsedBudget;
      matchedAny = true;
      cursor += budgetMatch[0].length;
      afterLastDirective = cursor;
      while (cursor < tail.length && /\s/u.test(tail[cursor]!)) {
        cursor += 1;
      }
      continue;
    }

    const roleModelMatch = SWARM_ROLE_MODEL_TOKEN_PATTERN.exec(slice);
    const role = roleModelMatch?.[1]?.replace(/^@+/u, "");
    const model = roleModelMatch?.[2];
    if (roleModelMatch !== null && role !== undefined && role.length > 0 && model !== undefined) {
      roleModels[role] = model;
      matchedAny = true;
      cursor += roleModelMatch[0].length;
      afterLastDirective = cursor;
      while (cursor < tail.length && /\s/u.test(tail[cursor]!)) {
        cursor += 1;
      }
      continue;
    }

    break;
  }

  return {
    strategy,
    budget,
    roleModels,
    matchedAny,
    leadingWs,
    remainder: matchedAny ? tail.slice(afterLastDirective) : tail.slice(leadingWs.length),
  };
}

function parseBoardDirectivesFromComposerText(text: string): ParsedLeadingSwarmDirectives | null {
  if (!isSwarmBoardComposerText(text)) return null;
  const split = splitLeadingPromptCommands(text);
  if (split === null) return null;
  return parseLeadingSwarmDirectives(split.tail);
}

/**
 * Extracts the active Swarm v2 strategy mode from composer text (e.g. `/swarm --strategy=staged_pipeline ...`).
 * Returns null for `/swarm board`, stacked `/plan /swarm board`, non-board prompts, plain prose,
 * or unrecognized strategy names.
 */
export function extractSwarmStrategyFromComposerText(text: string): AgySwarmStrategyMode | null {
  return parseBoardDirectivesFromComposerText(text)?.strategy ?? null;
}

/**
 * Extracts the active `--budget=<light|standard|deep>` directive from board composer text.
 * Returns null for `/swarm board`, stacked `/plan /swarm board`, non-board prompts, or unknown values.
 */
export function extractSwarmBudgetPresetFromComposerText(
  text: string,
): AgySwarmBudgetPreset | null {
  return parseBoardDirectivesFromComposerText(text)?.budget ?? null;
}

/**
 * Extracts repeatable `--role-model=<role>=<model>` directives from board composer text.
 * Returns `{}` for `/swarm board`, stacked `/plan /swarm board`, non-board prompts, or no hints.
 */
export function extractSwarmRoleModelsFromComposerText(
  text: string,
): Readonly<Record<string, string>> {
  return parseBoardDirectivesFromComposerText(text)?.roleModels ?? {};
}

function formatSwarmDirectiveTokens(directives: SwarmDirectivesState): string[] {
  const tokens: string[] = [];
  if (directives.strategy !== null) {
    tokens.push(formatAgySwarmStrategyDirective(directives.strategy));
  }
  if (directives.budget !== null) {
    tokens.push(`--budget=${directives.budget}`);
  }
  for (const [rawRole, rawModel] of Object.entries(directives.roleModels)) {
    const role = sanitizeRoleModelToken(rawRole).replace(/^@+/u, "");
    const model = sanitizeRoleModelToken(rawModel);
    if (role.length > 0 && model.length > 0) {
      tokens.push(`--role-model=${role}=${model}`);
    }
  }
  return tokens;
}

function updateSwarmDirectivesInComposerText(
  text: string,
  update: (current: SwarmDirectivesState) => SwarmDirectivesState,
  defaultCommand: AgySwarmKind = "swarm",
): string {
  if (isSwarmBoardUiComposerText(text)) {
    return text;
  }

  const split = splitLeadingPromptCommands(text);
  const hasBoardCommand =
    split !== null && split.commands.some((command) => AGY_BOARD_COMMANDS.includes(command));

  if (!hasBoardCommand) {
    const nextDirectives = update({ strategy: null, budget: null, roleModels: {} });
    const nextTokens = formatSwarmDirectiveTokens(nextDirectives);
    if (nextTokens.length === 0) return text;
    const directiveBlock = nextTokens.join(" ");
    if (split !== null) {
      const trimmedTail = split.tail.trimStart();
      if (trimmedTail.length === 0) {
        return `${split.prefix} /${defaultCommand} ${directiveBlock} `;
      }
      const separator = split.tail.startsWith("\n") ? "\n" : " ";
      return `${split.prefix} /${defaultCommand} ${directiveBlock}${separator}${trimmedTail}`;
    }
    const trimmed = text.trimStart();
    return trimmed.length === 0
      ? `/${defaultCommand} ${directiveBlock} `
      : `/${defaultCommand} ${directiveBlock} ${trimmed}`;
  }

  const parsed = parseLeadingSwarmDirectives(split.tail);
  const nextDirectives = update({
    strategy: parsed.strategy,
    budget: parsed.budget,
    roleModels: parsed.roleModels,
  });
  const nextTokens = formatSwarmDirectiveTokens(nextDirectives);

  if (!parsed.matchedAny && nextTokens.length === 0) {
    return text;
  }

  const directiveSuffix = nextTokens.length > 0 ? ` ${nextTokens.join(" ")}` : "";
  if (parsed.matchedAny) {
    if (parsed.remainder.trim().length === 0) {
      return `${split.prefix}${directiveSuffix} `;
    }
    const remainderHasNewline = /^\r?\n/u.test(parsed.remainder);
    return remainderHasNewline
      ? `${split.prefix}${directiveSuffix}${parsed.remainder}`
      : `${split.prefix}${directiveSuffix} ${parsed.remainder.trimStart()}`;
  }

  if (parsed.remainder.length === 0) {
    return `${split.prefix}${directiveSuffix} `;
  }
  const tailHasNewline = parsed.leadingWs.includes("\n");
  return tailHasNewline
    ? `${split.prefix}${directiveSuffix}\n${parsed.remainder}`
    : `${split.prefix}${directiveSuffix} ${parsed.remainder}`;
}

/**
 * Inserts, replaces, or strips `--strategy=<mode>` on composer text for `/swarm`, `/teamwork`, and
 * `/boost` prompts while never modifying `/swarm board` (alone or stacked) and preserving
 * multi-line task formatting and sibling `--budget=` / `--role-model=` directives.
 */
export function applySwarmStrategyToComposerText(
  text: string,
  strategy: AgySwarmStrategyMode | null,
  defaultCommand: AgySwarmKind = "swarm",
): string {
  return updateSwarmDirectivesInComposerText(
    text,
    (current) => ({ ...current, strategy }),
    defaultCommand,
  );
}

/**
 * Inserts, replaces, or strips `--budget=<light|standard|deep>` on composer text for board
 * commands while leaving `/swarm board` (alone or stacked) untouched and preserving sibling
 * directives and multi-line task formatting.
 */
export function applySwarmBudgetPresetToComposerText(
  text: string,
  budget: AgySwarmBudgetPreset | null,
  defaultCommand: AgySwarmKind = "swarm",
): string {
  return updateSwarmDirectivesInComposerText(
    text,
    (current) => ({ ...current, budget }),
    defaultCommand,
  );
}

/**
 * Inserts, updates, or removes repeatable `--role-model=<role>=<model>` directives on composer text
 * for board commands, sanitizing role/model tokens to `[A-Za-z0-9._/@:-]+` while leaving
 * `/swarm board` (alone or stacked) untouched and preserving sibling directives and formatting.
 */
export function applySwarmRoleModelsToComposerText(
  text: string,
  roleModels: Readonly<Record<string, string>>,
  defaultCommand: AgySwarmKind = "swarm",
): string {
  return updateSwarmDirectivesInComposerText(
    text,
    (current) => ({ ...current, roleModels }),
    defaultCommand,
  );
}
