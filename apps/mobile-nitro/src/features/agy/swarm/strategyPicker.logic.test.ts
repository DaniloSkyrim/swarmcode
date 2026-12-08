import * as Layer from "effect/Layer";
import { Atom } from "effect/reactivity";
import { describe, expect, it, vi } from "vite-plus/test";

vi.mock("../../../connection/runtime.ts", () => ({
  connectionAtomRuntime: Atom.runtime(Layer.empty),
  serverConfigOptions: {},
}));

import {
  applyComposerBudgetPreset,
  applyComposerStrategy,
  clearAllComposerSwarmDirectives,
  getRoleSuggestionsForStrategy,
  parseComposerSwarmDirectives,
  removeComposerRoleModel,
  upsertComposerRoleModel,
} from "./strategyPicker.logic.ts";

describe("strategyPicker.logic", () => {
  it("round-trips strategy, budget preset, and role-model directives on composer text", () => {
    let draft = "/swarm Build the mobile dashboard";
    expect(parseComposerSwarmDirectives(draft)).toEqual({
      isSwarmBoard: true,
      isBoardUiCommand: false,
      strategy: null,
      budget: null,
      roleModels: {},
      roleModelCount: 0,
      hasAnyDirective: false,
    });

    draft = applyComposerStrategy(draft, "staged_pipeline");
    draft = applyComposerBudgetPreset(draft, "deep");
    draft = upsertComposerRoleModel(draft, "architect", "anthropic/claude-opus-4-6");
    draft = upsertComposerRoleModel(draft, "verifier", "openai/gpt-5.4");

    const parsed = parseComposerSwarmDirectives(draft);
    expect(parsed.isSwarmBoard).toBe(true);
    expect(parsed.strategy).toBe("staged_pipeline");
    expect(parsed.budget).toBe("deep");
    expect(parsed.roleModels).toEqual({
      architect: "anthropic/claude-opus-4-6",
      verifier: "openai/gpt-5.4",
    });
    expect(parsed.roleModelCount).toBe(2);
    expect(parsed.hasAnyDirective).toBe(true);
    expect(draft).toContain("Build the mobile dashboard");

    const removedOne = removeComposerRoleModel(draft, "architect");
    const parsedAfterRemove = parseComposerSwarmDirectives(removedOne);
    expect(parsedAfterRemove.roleModels).toEqual({ verifier: "openai/gpt-5.4" });
    expect(parsedAfterRemove.strategy).toBe("staged_pipeline");
    expect(parsedAfterRemove.budget).toBe("deep");

    const cleared = clearAllComposerSwarmDirectives(removedOne);
    const parsedAfterClear = parseComposerSwarmDirectives(cleared);
    expect(parsedAfterClear.hasAnyDirective).toBe(false);
    expect(cleared).toContain("Build the mobile dashboard");
  });

  it("never mutates /swarm board UI commands and rejects plain prose as non-board", () => {
    const uiCmd = "/swarm board";
    expect(parseComposerSwarmDirectives(uiCmd)).toEqual({
      isSwarmBoard: false,
      isBoardUiCommand: true,
      strategy: null,
      budget: null,
      roleModels: {},
      roleModelCount: 0,
      hasAnyDirective: false,
    });
    expect(applyComposerStrategy(uiCmd, "adversarial")).toBe(uiCmd);
    expect(applyComposerBudgetPreset(uiCmd, "light")).toBe(uiCmd);

    const stacked = "/plan /teamwork Ship v2";
    const updated = applyComposerStrategy(stacked, "fanout_fanin");
    expect(parseComposerSwarmDirectives(updated).strategy).toBe("fanout_fanin");
    expect(updated).toContain("/plan /teamwork");
    expect(updated).toContain("Ship v2");
  });

  it("returns strategy-specific role suggestions including coordinator", () => {
    const adversarialRoles = getRoleSuggestionsForStrategy("adversarial");
    expect(adversarialRoles).toContain("coordinator");
    expect(adversarialRoles.length).toBeGreaterThan(1);

    const autoRoles = getRoleSuggestionsForStrategy(null);
    expect(autoRoles).toEqual(["coordinator", "architect", "worker", "verifier"]);
  });
});
