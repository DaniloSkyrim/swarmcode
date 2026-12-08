// Fork: pure composer Swarm strategy and role-model directive helpers
// for NitroSwarmStrategyPicker.
import type { AgySwarmKind, AgySwarmStrategyMode } from "@t3tools/contracts";

import {
  applySwarmRoleModelsToComposerText,
  applySwarmStrategyToComposerText,
  extractSwarmRoleModelsFromComposerText,
  extractSwarmStrategyFromComposerText,
  getSwarmStrategyPreset,
  isSwarmBoardComposerText,
  isSwarmBoardUiComposerText,
  type AgySwarmStrategyRoleTemplate,
} from "../../../state/agySwarm.ts";

export interface ParsedComposerSwarmDirectives {
  readonly isSwarmBoard: boolean;
  readonly isBoardUiCommand: boolean;
  readonly strategy: AgySwarmStrategyMode | null;
  readonly roleModels: Readonly<Record<string, string>>;
  readonly roleModelCount: number;
  readonly hasAnyDirective: boolean;
}

/** Extracts the complete Swarm v2 directive state from a composer draft string. */
export function parseComposerSwarmDirectives(draftText: string): ParsedComposerSwarmDirectives {
  const isBoardUiCommand = isSwarmBoardUiComposerText(draftText);
  const isSwarmBoard = isSwarmBoardComposerText(draftText);
  if (!isSwarmBoard) {
    return {
      isSwarmBoard: false,
      isBoardUiCommand,
      strategy: null,
      roleModels: {},
      roleModelCount: 0,
      hasAnyDirective: false,
    };
  }
  const strategy = extractSwarmStrategyFromComposerText(draftText);
  const roleModels = extractSwarmRoleModelsFromComposerText(draftText);
  const roleModelCount = Object.keys(roleModels).length;
  return {
    isSwarmBoard: true,
    isBoardUiCommand: false,
    strategy,
    roleModels,
    roleModelCount,
    hasAnyDirective: strategy !== null || roleModelCount > 0,
  };
}

/** Updates only the `--strategy=` directive on the composer draft. */
export function applyComposerStrategy(
  draftText: string,
  mode: AgySwarmStrategyMode | null,
  defaultCommand: AgySwarmKind = "swarm",
): string {
  return applySwarmStrategyToComposerText(draftText, mode, defaultCommand);
}

/** Inserts or updates a single `--role-model=<role>=<model>` directive on the composer draft. */
export function upsertComposerRoleModel(
  draftText: string,
  role: string,
  model: string,
  defaultCommand: AgySwarmKind = "swarm",
): string {
  const cleanRole = role.trim();
  const cleanModel = model.trim();
  if (!cleanRole || !cleanModel) return draftText;
  const current = extractSwarmRoleModelsFromComposerText(draftText);
  return applySwarmRoleModelsToComposerText(
    draftText,
    { ...current, [cleanRole]: cleanModel },
    defaultCommand,
  );
}

/** Removes a single `--role-model=<role>=...` entry while preserving other directives. */
export function removeComposerRoleModel(draftText: string, role: string): string {
  const current = extractSwarmRoleModelsFromComposerText(draftText);
  if (!(role in current)) return draftText;
  const next: Record<string, string> = {};
  for (const [key, value] of Object.entries(current)) {
    if (key !== role) next[key] = value;
  }
  return applySwarmRoleModelsToComposerText(draftText, next);
}

/** Clears strategy and all role-model directives from the composer draft. */
export function clearAllComposerSwarmDirectives(draftText: string): string {
  let next = applySwarmStrategyToComposerText(draftText, null);
  next = applySwarmRoleModelsToComposerText(next, {});
  return next;
}

const DEFAULT_FALLBACK_ROLES: ReadonlyArray<string> = [
  "coordinator",
  "architect",
  "worker",
  "verifier",
];

/** Returns suggested role names for role-model overrides given the active strategy. */
export function getRoleSuggestionsForStrategy(
  mode: AgySwarmStrategyMode | null,
): ReadonlyArray<string> {
  if (mode === null) return DEFAULT_FALLBACK_ROLES;
  const preset = getSwarmStrategyPreset(mode);
  const names = new Set<string>(["coordinator"]);
  for (const template of preset.roleTemplates as ReadonlyArray<AgySwarmStrategyRoleTemplate>) {
    names.add(template.name);
  }
  return [...names];
}
