import { assert, it } from "@effect/vitest";
import { AGY_SWARM_STRATEGY_MODES } from "@t3tools/contracts";

import {
  buildSwarmStrategyPromptGuidance,
  createInitialStrategyDagSkeleton,
  getSwarmStrategyDefinition,
} from "./swarmModes.ts";

it("defines guidance, cross-provider diversity hints, and acyclic DAG skeletons for all 4 strategies", () => {
  for (const mode of AGY_SWARM_STRATEGY_MODES) {
    const def = getSwarmStrategyDefinition(mode);
    assert.strictEqual(def.mode, mode);
    assert.isAbove(def.coordinatorGuidance.length, 0);
    assert.isAbove(def.crossProviderHint.length, 10);

    const prompt = buildSwarmStrategyPromptGuidance(mode);
    assert.include(prompt, `<swarm_strategy mode="${mode}">`);
    assert.include(prompt, def.crossProviderHint);

    const dag = createInitialStrategyDagSkeleton(mode, "Ship Swarm v2");
    assert.isAbove(dag.nodes.length, 1);
    // First stage has no dependencies so it must reconcile automatically to "ready"
    assert.strictEqual(dag.nodes[0]?.status, "ready");
    assert.strictEqual(dag.nodes[dag.nodes.length - 1]?.status, "pending");
    assert.strictEqual(dag.progressPercent, 0);
  }
});

it("gives staged_pipeline a 4-stage sequential dependency chain", () => {
  const dag = createInitialStrategyDagSkeleton("staged_pipeline", "Auth refactor");
  assert.deepStrictEqual(
    dag.nodes.map((n) => n.id),
    ["stage-1-plan", "stage-2-implement", "stage-3-verify", "stage-4-land"],
  );
  assert.deepStrictEqual(dag.nodes[1]?.dependsOn, ["stage-1-plan"]);
  assert.deepStrictEqual(dag.nodes[2]?.dependsOn, ["stage-2-implement"]);
  assert.deepStrictEqual(dag.nodes[3]?.dependsOn, ["stage-3-verify"]);
});
