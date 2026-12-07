// Swarm v2 orchestration strategy modes: coordinator prompt guidance, initial DAG skeletons,
// and cross-provider diversity hints for the 4 built-in swarm strategies.
import type {
  AgyOperationalBudget,
  AgySwarmStrategyMode,
  AgySwarmTaskGraph,
  AgySwarmTaskNode,
} from "@t3tools/contracts";

import { buildTaskGraph } from "./swarmDag.ts";

export type AgySwarmBudgetPreset = "light" | "standard" | "deep";

export const AGY_SWARM_BUDGET_PRESETS: Readonly<
  Record<AgySwarmBudgetPreset, AgyOperationalBudget>
> = {
  light: {
    maxTokensPerRun: 150_000,
    maxDurationSec: 900,
    maxTurnsPerRun: 25,
    maxDailyTokens: null,
    maxDailySpendUsd: null,
    warningThresholdPct: 80,
    onExceed: "pause_and_ask",
  },
  standard: {
    maxTokensPerRun: 500_000,
    maxDurationSec: 2_700,
    maxTurnsPerRun: 60,
    maxDailyTokens: null,
    maxDailySpendUsd: null,
    warningThresholdPct: 80,
    onExceed: "pause_and_ask",
  },
  deep: {
    maxTokensPerRun: 1_500_000,
    maxDurationSec: 7_200,
    maxTurnsPerRun: 120,
    maxDailyTokens: null,
    maxDailySpendUsd: null,
    warningThresholdPct: 80,
    onExceed: "warn",
  },
};

export interface SwarmStrategyDefinition {
  readonly mode: AgySwarmStrategyMode;
  readonly label: string;
  readonly summary: string;
  readonly coordinatorGuidance: ReadonlyArray<string>;
  readonly crossProviderHint: string;
  readonly defaultWorkspace: "inherit" | "worktree";
}

const SWARM_STRATEGY_DEFINITIONS: Readonly<Record<AgySwarmStrategyMode, SwarmStrategyDefinition>> =
  {
    coordinator_specialists: {
      mode: "coordinator_specialists",
      label: "Coordinator + Specialists",
      summary:
        "Decompose the objective into disjoint specialist slices with explicit file ownership, track progress via the Task DAG, and verify before landing.",
      coordinatorGuidance: [
        'Split work by subsystem/module so every writer has disjoint `owns[]` patterns (use `workspace:"worktree"` whenever two writers must touch overlapping paths).',
        'Record tasks in the Task DAG (`t3_swarm{action:"dag"}`) with explicit `dependsOn` edges and assign specialist workers (`backend`, `frontend`, `verifier`).',
        "Keep coordinator turns concise: monitor progress, unblock dependencies, and run a final verification pass before posting `[done]`.",
      ],
      crossProviderHint:
        "Run implementation specialists on your primary coding model and assign the `verifier` or review slice to a distinct provider/model when available.",
      defaultWorkspace: "worktree",
    },
    fanout_fanin: {
      mode: "fanout_fanin",
      label: "Fan-Out / Fan-In",
      summary:
        "Shard independent homogeneous work across parallel workers (`n` / `workerTasks`), then converge findings or diffs in a dedicated synthesis phase.",
      coordinatorGuidance: [
        'Partition the work into independent, evenly sized shards and launch them in one parallel `t3_swarm{action:"add", wakePolicy:"batch_done", ...}` call.',
        "Require every shard worker to write detailed output to the shared swarm directory and post a short summary with the artifact path.",
        "Once all shards complete, run a dedicated fan-in synthesizer (or consolidate directly) that reconciles findings, removes duplicates, and produces one unified deliverable.",
      ],
      crossProviderHint:
        "Use fast, cost-effective models for parallel read-only exploration shards and a high-reasoning model for the fan-in synthesis node.",
      defaultWorkspace: "inherit",
    },
    staged_pipeline: {
      mode: "staged_pipeline",
      label: "Staged Pipeline",
      summary:
        "Execute sequential dependency stages (Plan -> Implement -> Verify -> Land) enforced through chained Task DAG edges.",
      coordinatorGuidance: [
        "Model each phase as a chained Task DAG node (`dependsOn` pointing to the previous stage) so downstream stages start `pending` and automatically transition to `ready` only when upstream stages reach `done`.",
        "Gate each stage transition with concrete verification evidence (`verificationEvidence`) before launching the next stage's worker.",
        "Do not launch downstream writers while an upstream design/contract stage is still open.",
      ],
      crossProviderHint:
        "Use a high-reasoning model for design/planning and final verification gates, and specialized fast coding models for the middle implementation stage.",
      defaultWorkspace: "worktree",
    },
    adversarial: {
      mode: "adversarial",
      label: "Adversarial Review",
      summary:
        "Pair builders against independent red-team critics and a `readOnly:true` auditor across distinct providers to eliminate blind spots.",
      coordinatorGuidance: [
        "Assign a builder to produce the solution in an isolated worktree, then dispatch an adversarial `critic`/`challenger` (and optional `readOnly:true` `auditor`) to actively try to break assumptions, edge cases, and security boundaries.",
        "Require concrete repros or file/line citations for every objection; iterate fix -> re-challenge rounds until the auditor signs off cleanly.",
        "Track each adversarial gate in the Task DAG so unresolved critiques visibly block final sign-off.",
      ],
      crossProviderHint:
        "Strongly prefer cross-provider diversity: run the builder on one provider (e.g. Claude/Antigravity) and the adversarial critic/auditor on a different provider family (e.g. Codex/Gemini) to minimize correlated blind spots.",
      defaultWorkspace: "worktree",
    },
  };

export function getSwarmStrategyDefinition(
  strategy: AgySwarmStrategyMode,
): SwarmStrategyDefinition {
  return SWARM_STRATEGY_DEFINITIONS[strategy];
}

export function buildSwarmStrategyPromptGuidance(strategy: AgySwarmStrategyMode): string {
  const def = SWARM_STRATEGY_DEFINITIONS[strategy];
  const bullets = def.coordinatorGuidance.map((line, i) => `${i + 1}. ${line}`).join("\n");
  return `<swarm_strategy mode="${def.mode}">
Strategy: **${def.label}**: ${def.summary}

Execution rules:
${bullets}

Cross-provider diversity: ${def.crossProviderHint}
Persist this strategy on the swarm overview (\`strategy: "${def.mode}"\`) and maintain the Task DAG with \`t3_swarm{action:"dag"}\`.
</swarm_strategy>`;
}

/**
 * Generates an initial starter Task DAG skeleton appropriate for the chosen strategy mode.
 */
export function createInitialStrategyDagSkeleton(
  strategy: AgySwarmStrategyMode,
  goalTitle: string,
): AgySwarmTaskGraph {
  const cleanGoal = goalTitle.trim().slice(0, 140) || "Swarm objective";
  let nodes: AgySwarmTaskNode[];

  switch (strategy) {
    case "staged_pipeline":
      nodes = [
        {
          id: "stage-1-plan",
          title: `Plan & contracts: ${cleanGoal}`.slice(0, 200),
          status: "pending",
          owner: null,
          dependsOn: [],
          owns: [],
          stage: "plan",
        },
        {
          id: "stage-2-implement",
          title: `Implement: ${cleanGoal}`.slice(0, 200),
          status: "pending",
          owner: null,
          dependsOn: ["stage-1-plan"],
          owns: [],
          stage: "implement",
        },
        {
          id: "stage-3-verify",
          title: `Verify & test: ${cleanGoal}`.slice(0, 200),
          status: "pending",
          owner: null,
          dependsOn: ["stage-2-implement"],
          owns: [],
          stage: "verify",
        },
        {
          id: "stage-4-land",
          title: `Consolidate & land: ${cleanGoal}`.slice(0, 200),
          status: "pending",
          owner: null,
          dependsOn: ["stage-3-verify"],
          owns: [],
          stage: "land",
        },
      ];
      break;

    case "fanout_fanin":
      nodes = [
        {
          id: "fanout-shards",
          title: `Parallel shard execution: ${cleanGoal}`.slice(0, 200),
          status: "pending",
          owner: null,
          dependsOn: [],
          owns: [],
          stage: "fanout",
        },
        {
          id: "fanin-synthesis",
          title: `Synthesize & consolidate shards: ${cleanGoal}`.slice(0, 200),
          status: "pending",
          owner: null,
          dependsOn: ["fanout-shards"],
          owns: [],
          stage: "fanin",
        },
      ];
      break;

    case "adversarial":
      nodes = [
        {
          id: "build-proposal",
          title: `Build solution: ${cleanGoal}`.slice(0, 200),
          status: "pending",
          owner: null,
          dependsOn: [],
          owns: [],
          stage: "build",
        },
        {
          id: "red-team-critique",
          title: `Adversarial critique & edge-case hunt`.slice(0, 200),
          status: "pending",
          owner: null,
          dependsOn: ["build-proposal"],
          owns: [],
          stage: "critique",
        },
        {
          id: "final-audit",
          title: `Independent read-only audit & sign-off`.slice(0, 200),
          status: "pending",
          owner: null,
          dependsOn: ["red-team-critique"],
          owns: [],
          stage: "audit",
        },
      ];
      break;

    case "coordinator_specialists":
    default:
      nodes = [
        {
          id: "decompose-scope",
          title: `Decompose & assign specialists: ${cleanGoal}`.slice(0, 200),
          status: "pending",
          owner: null,
          dependsOn: [],
          owns: [],
          stage: "plan",
        },
        {
          id: "specialist-execution",
          title: `Specialist implementation: ${cleanGoal}`.slice(0, 200),
          status: "pending",
          owner: null,
          dependsOn: ["decompose-scope"],
          owns: [],
          stage: "execute",
        },
        {
          id: "integration-verify",
          title: `Verify & integrate deliverables`.slice(0, 200),
          status: "pending",
          owner: null,
          dependsOn: ["specialist-execution"],
          owns: [],
          stage: "verify",
        },
      ];
      break;
  }

  return buildTaskGraph(nodes, new Map());
}
