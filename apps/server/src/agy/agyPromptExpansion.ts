// Fork: turns `/plan`, `/swarm` and the other Antigravity-style commands into instructions for
// providers that lack them. The transcript keeps the user's text; only the provider sees this.
import {
  AGY_BOARD_COMMANDS,
  AGY_SWARM_STRATEGY_MODES,
  type AgyPromptCommand,
  type AgySwarmKind,
  type AgySwarmStrategyMode,
  parseAgyPromptCommands,
} from "@t3tools/contracts";

import {
  AGY_SWARM_BUDGET_PRESETS,
  type AgySwarmBudgetPreset,
  buildSwarmStrategyPromptGuidance,
} from "./swarm/swarmModes.ts";

export { AGY_SWARM_BUDGET_PRESETS, type AgySwarmBudgetPreset };

import {
  BOOST_PROMPT,
  BROWSER_PROMPT,
  GOAL_PROMPT,
  GRILL_ME_PROMPT,
  LEARN_PROMPT,
  PLAN_PROMPT,
  RUN_WORKFLOW_PROMPT,
  SCHEDULE_PROMPT,
  SWARM_COORDINATOR_PROMPT,
  swarmCoordinatorReminder,
  TEAMWORK_PROMPT,
} from "./agyPrompts.ts";

/** Providers whose own CLI runs these commands; their text goes through untouched, except the board commands. */
const NATIVE_DRIVERS: ReadonlySet<string> = new Set(["antigravity"]);
/** Single commands a provider's CLI runs itself, beyond what its session advertises. */
const NATIVE_COMMANDS: Readonly<Record<string, ReadonlyArray<AgyPromptCommand>>> = {
  opencode: ["goal"],
};

const INSTRUCTIONS: Record<AgyPromptCommand, ReadonlyArray<string>> = {
  plan: [PLAN_PROMPT],
  "grill-me": [GRILL_ME_PROMPT],
  boost: [BOOST_PROMPT],
  swarm: [SWARM_COORDINATOR_PROMPT],
  teamwork: [TEAMWORK_PROMPT],
  goal: [GOAL_PROMPT],
  learn: [LEARN_PROMPT],
  browser: [BROWSER_PROMPT],
  schedule: [SCHEDULE_PROMPT],
  "run-workflow": [RUN_WORKFLOW_PROMPT],
};

export interface AgyExpansionSession {
  readonly driver: string;
  /** The provider runs `/goal` itself. */
  readonly nativeGoals: boolean;
  /** The thread currently coordinates an active swarm with at least one live worker. */
  readonly activeSwarmCoordinator?: boolean | undefined;
  /** Kind of the active swarm coordinated by this thread, if any. */
  readonly activeSwarmKind?: AgySwarmKind | undefined;
}

/** Leading board command kind (`/teamwork`, `/boost`, `/swarm`) in a user message, if any. */
export function detectAgyBoardCommandKind(text: string): AgySwarmKind | null {
  const parsed = parseAgyPromptCommands(text);
  if (parsed === null) return null;
  if (parsed.commands.includes("teamwork")) return "teamwork";
  if (parsed.commands.includes("boost")) return "boost";
  if (parsed.commands.includes("swarm")) return "swarm";
  return null;
}

export interface AgyBoardCommandLaunchConfig {
  readonly kind: AgySwarmKind;
  readonly strategy: AgySwarmStrategyMode | null;
  readonly budgetPreset: AgySwarmBudgetPreset | null;
  readonly roleModelHints: Readonly<Record<string, string>>;
  readonly task: string;
}

const STRATEGY_FLAG_RE = /^--strategy=([a-z_]+)(?=\s|$)/u;
const BUDGET_FLAG_RE = /^--budget=(light|standard|deep)(?=\s|$)/iu;
const ROLE_MODEL_FLAG_RE = /^--role-model=@?([a-z0-9_-]+)=([^\s]+)(?=\s|$)/iu;

/**
 * Parses leading launch directives (`--strategy=<mode>`, `--budget=<light|standard|deep>`,
 * repeatable `--role-model=<role>=<model>`) on a `/swarm`, `/teamwork`, or `/boost` message.
 * Returns `null` for non-board text, non-board commands, and `/swarm board` (including stacked
 * prefixes like `/plan /swarm board`).
 */
export function detectAgyBoardCommandLaunchConfig(
  text: string,
): AgyBoardCommandLaunchConfig | null {
  const trimmedStart = text.trimStart();
  if (!trimmedStart.startsWith("/")) return null;
  const parsed = parseAgyPromptCommands(trimmedStart);
  if (parsed === null) return null;
  const kind: AgySwarmKind | null = parsed.commands.includes("teamwork")
    ? "teamwork"
    : parsed.commands.includes("boost")
      ? "boost"
      : parsed.commands.includes("swarm")
        ? "swarm"
        : null;
  if (kind === null) return null;

  let strategy: AgySwarmStrategyMode | null = null;
  let budgetPreset: AgySwarmBudgetPreset | null = null;
  const roleModelHints: Record<string, string> = {};

  let rest = parsed.task;
  while (rest.length > 0) {
    const stratMatch = STRATEGY_FLAG_RE.exec(rest);
    if (stratMatch !== null) {
      const mode = AGY_SWARM_STRATEGY_MODES.find((candidate) => candidate === stratMatch[1]);
      if (mode !== undefined) {
        strategy = mode;
        rest = rest.slice(stratMatch[0].length).trimStart();
        continue;
      }
    }
    const budgetMatch = BUDGET_FLAG_RE.exec(rest);
    if (budgetMatch !== null) {
      budgetPreset = budgetMatch[1]!.toLowerCase() as AgySwarmBudgetPreset;
      rest = rest.slice(budgetMatch[0].length).trimStart();
      continue;
    }
    const roleMatch = ROLE_MODEL_FLAG_RE.exec(rest);
    if (roleMatch !== null) {
      const role = roleMatch[1]!.toLowerCase();
      const model = roleMatch[2]!.trim();
      if (role.length > 0 && model.length > 0) {
        roleModelHints[role] = model;
        rest = rest.slice(roleMatch[0].length).trimStart();
        continue;
      }
    }
    break;
  }

  return {
    kind,
    strategy,
    budgetPreset,
    roleModelHints,
    task: rest.trim(),
  };
}

/** Leading `--strategy=<mode>` directive on a board command message, if any. */
export function detectAgyBoardCommandStrategy(text: string): AgySwarmStrategyMode | null {
  return detectAgyBoardCommandLaunchConfig(text)?.strategy ?? null;
}

export function expandAgyCommandText(text: string, session: AgyExpansionSession): string | null {
  const parsed = parseAgyPromptCommands(text);
  if (parsed === null) {
    if (session.activeSwarmCoordinator !== true) return null;
    const trimmed = text.trimStart();
    if (trimmed.startsWith("/") || trimmed.startsWith("[swarm]")) return null;
    return `${swarmCoordinatorReminder(session.activeSwarmKind ?? "swarm")}\n\n${text}`;
  }
  const nativeDriver = NATIVE_DRIVERS.has(session.driver);
  const nativeForDriver = NATIVE_COMMANDS[session.driver] ?? [];
  const shouldExpand = (command: AgyPromptCommand) =>
    (!nativeDriver || AGY_BOARD_COMMANDS.includes(command)) &&
    !(command === "goal" && session.nativeGoals) &&
    !nativeForDriver.includes(command);
  if (!parsed.commands.some(shouldExpand)) return null;
  const blocks = [...new Set(parsed.commands.flatMap((command) => INSTRUCTIONS[command]))];
  const isBoardCommand = parsed.commands.some((command) => AGY_BOARD_COMMANDS.includes(command));
  const launchConfig = isBoardCommand ? detectAgyBoardCommandLaunchConfig(text) : null;
  if (launchConfig !== null && launchConfig.strategy !== null) {
    blocks.push(buildSwarmStrategyPromptGuidance(launchConfig.strategy));
  }
  if (launchConfig !== null && launchConfig.budgetPreset !== null) {
    const preset = AGY_SWARM_BUDGET_PRESETS[launchConfig.budgetPreset];
    blocks.push(
      [
        `<swarm_budget preset="${launchConfig.budgetPreset}">`,
        `Swarm budget cap preset: ${launchConfig.budgetPreset} (max ${preset.maxTokensPerRun?.toLocaleString("en-US") ?? "unlimited"} tokens, ${preset.maxTurnsPerRun ?? "unlimited"} turns, ${preset.maxDurationSec !== null ? `${Math.round(preset.maxDurationSec / 60)}m` : "unlimited"} duration, onExceed=${preset.onExceed}).`,
        "Stay lean on turns and context so the swarm completes cleanly within budget.",
        "</swarm_budget>",
      ].join("\n"),
    );
  }
  if (launchConfig !== null) {
    const roleEntries = Object.entries(launchConfig.roleModelHints);
    if (roleEntries.length > 0) {
      blocks.push(
        [
          "<swarm_role_models>",
          'User-requested model slots by role (pass these `model` values in `t3_swarm{action:"add"}` when spawning matching workers):',
          ...roleEntries.map(([role, model]) => `- @${role}: ${model}`),
          "</swarm_role_models>",
        ].join("\n"),
      );
    }
  }
  const effectiveTask = launchConfig !== null ? launchConfig.task : parsed.task;
  const task = effectiveTask === "" ? "(no task text)" : effectiveTask;
  return `${blocks.join("\n\n")}\n\nThe user invoked ${parsed.commands.map((command) => `/${command}`).join(" ")}. Their request:\n<user_request>\n${task}\n</user_request>`;
}

/** `message` with its text expanded, or `message` itself when nothing applies. */
export function expandAgyMessage<M extends { readonly text: string }>(
  message: M,
  session: AgyExpansionSession,
): M {
  const text = expandAgyCommandText(message.text, session);
  return text === null ? message : { ...message, text };
}
