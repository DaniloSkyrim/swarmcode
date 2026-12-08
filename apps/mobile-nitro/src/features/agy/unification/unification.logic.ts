// Fork: pure payload builders and selection helpers for Bots x Swarm unification
// (Escalate Bot -> Swarm and Closed Learning Loop Consolidation Review).
import {
  AGY_SWARM_TITLE_MAX_LENGTH,
  type AgyBotEscalateToSwarmInput,
  type AgyNeedsYouResolveInput,
  type AgySwarmApplyLearningsTargetSelection,
  type AgySwarmConsolidationProposal,
  type AgySwarmConsolidationTarget,
  type AgySwarmKind,
  type AgySwarmStrategyMode,
  type BotId,
  type ProjectId,
  type ThreadId,
} from "@t3tools/contracts";

import type { AgySwarmBudgetPreset } from "../../../state/agySwarm.ts";

export const ESCALATE_RECENT_MESSAGE_PRESETS = [0, 6, 12, 25, 50] as const;

export interface EscalateToSwarmFormDraft {
  readonly botId: BotId;
  readonly sourceThreadId: ThreadId;
  readonly title: string;
  readonly goal: string;
  readonly constraints?: string;
  readonly strategy: AgySwarmStrategyMode | null;
  readonly kind: AgySwarmKind;
  readonly inheritMemory: boolean;
  readonly inheritRecentMessages: number;
  readonly includeConstraints?: boolean;
  readonly workspace: "inherit" | "worktree";
  readonly budgetPreset?: AgySwarmBudgetPreset | null;
  readonly recruitBotIds: ReadonlyArray<BotId>;
  readonly projectId?: ProjectId | null;
}

/** Builds a schema-valid `AgyBotEscalateToSwarmInput` from the escalation screen draft. */
export function buildEscalateToSwarmPayload(
  draft: EscalateToSwarmFormDraft,
): AgyBotEscalateToSwarmInput {
  const trimmedTitle = draft.title.trim().slice(0, AGY_SWARM_TITLE_MAX_LENGTH);
  const goalSections: string[] = [];
  const trimmedGoal = draft.goal.trim();
  if (trimmedGoal.length > 0) {
    goalSections.push(trimmedGoal);
  }
  const trimmedConstraints = draft.constraints?.trim() ?? "";
  if (draft.includeConstraints !== false && trimmedConstraints.length > 0) {
    goalSections.push(`Constraints:\n${trimmedConstraints}`);
  }
  if (draft.budgetPreset !== undefined && draft.budgetPreset !== null) {
    goalSections.push(`Budget preset: ${draft.budgetPreset}`);
  }
  const combinedGoal = goalSections.join("\n\n").slice(0, 8_192);

  const clampedRecentMessages = Math.max(0, Math.min(50, Math.floor(draft.inheritRecentMessages)));
  const uniqueRecruitBotIds = [
    ...new Set(draft.recruitBotIds.filter((id) => id !== draft.botId)),
  ].slice(0, 20);

  return {
    botId: draft.botId,
    sourceThreadId: draft.sourceThreadId,
    ...(trimmedTitle.length > 0 ? { title: trimmedTitle } : {}),
    ...(combinedGoal.length > 0 ? { goal: combinedGoal } : {}),
    ...(draft.strategy !== null ? { strategy: draft.strategy } : {}),
    kind: draft.kind,
    inheritMemory: draft.inheritMemory,
    inheritRecentMessages: clampedRecentMessages,
    workspace: draft.workspace,
    ...(uniqueRecruitBotIds.length > 0 ? { recruitBotIds: uniqueRecruitBotIds } : {}),
    ...(draft.projectId ? { projectId: draft.projectId } : {}),
  };
}

/** Deep-clones consolidation targets so inline edits never mutate upstream proposal snapshots. */
export function cloneConsolidationTargets(
  targets: ReadonlyArray<AgySwarmConsolidationTarget>,
): AgySwarmConsolidationTarget[] {
  return targets.map((target) => ({
    ...target,
    proposedMemories: target.proposedMemories.map((memory) => ({
      ...memory,
      tags: [...memory.tags],
    })),
    proposedPlaybooks: target.proposedPlaybooks.map((playbook) => ({ ...playbook })),
    artifactPaths: [...target.artifactPaths],
  }));
}

export function toggleConsolidationMemory(
  targets: ReadonlyArray<AgySwarmConsolidationTarget>,
  botId: BotId,
  tempId: string,
): AgySwarmConsolidationTarget[] {
  return targets.map((target) =>
    target.botId !== botId
      ? target
      : {
          ...target,
          proposedMemories: target.proposedMemories.map((memory) =>
            memory.tempId === tempId ? { ...memory, selected: !memory.selected } : memory,
          ),
        },
  );
}

export function toggleConsolidationMemoryPinned(
  targets: ReadonlyArray<AgySwarmConsolidationTarget>,
  botId: BotId,
  tempId: string,
): AgySwarmConsolidationTarget[] {
  return targets.map((target) =>
    target.botId !== botId
      ? target
      : {
          ...target,
          proposedMemories: target.proposedMemories.map((memory) =>
            memory.tempId === tempId ? { ...memory, pinned: !memory.pinned } : memory,
          ),
        },
  );
}

export function editConsolidationMemory(
  targets: ReadonlyArray<AgySwarmConsolidationTarget>,
  botId: BotId,
  tempId: string,
  field: "title" | "content",
  value: string,
): AgySwarmConsolidationTarget[] {
  return targets.map((target) =>
    target.botId !== botId
      ? target
      : {
          ...target,
          proposedMemories: target.proposedMemories.map((memory) =>
            memory.tempId === tempId ? { ...memory, [field]: value } : memory,
          ),
        },
  );
}

export function toggleConsolidationPlaybook(
  targets: ReadonlyArray<AgySwarmConsolidationTarget>,
  botId: BotId,
  tempId: string,
): AgySwarmConsolidationTarget[] {
  return targets.map((target) =>
    target.botId !== botId
      ? target
      : {
          ...target,
          proposedPlaybooks: target.proposedPlaybooks.map((playbook) =>
            playbook.tempId === tempId ? { ...playbook, selected: !playbook.selected } : playbook,
          ),
        },
  );
}

export function editConsolidationPlaybook(
  targets: ReadonlyArray<AgySwarmConsolidationTarget>,
  botId: BotId,
  tempId: string,
  field: "title" | "content",
  value: string,
): AgySwarmConsolidationTarget[] {
  return targets.map((target) =>
    target.botId !== botId
      ? target
      : {
          ...target,
          proposedPlaybooks: target.proposedPlaybooks.map((playbook) =>
            playbook.tempId === tempId ? { ...playbook, [field]: value } : playbook,
          ),
        },
  );
}

export function setAllConsolidationItemsSelected(
  targets: ReadonlyArray<AgySwarmConsolidationTarget>,
  selected: boolean,
): AgySwarmConsolidationTarget[] {
  return targets.map((target) => ({
    ...target,
    proposedMemories: target.proposedMemories.map((memory) => ({ ...memory, selected })),
    proposedPlaybooks: target.proposedPlaybooks.map((playbook) => ({ ...playbook, selected })),
  }));
}

export interface ConsolidationSelectionSummary {
  readonly targetCount: number;
  readonly totalMemories: number;
  readonly totalPlaybooks: number;
  readonly selectedMemories: number;
  readonly selectedPlaybooks: number;
  readonly totalSelected: number;
  readonly totalItems: number;
}

export function summarizeConsolidationSelection(
  targets: ReadonlyArray<AgySwarmConsolidationTarget>,
): ConsolidationSelectionSummary {
  let totalMemories = 0;
  let totalPlaybooks = 0;
  let selectedMemories = 0;
  let selectedPlaybooks = 0;

  for (const target of targets) {
    for (const memory of target.proposedMemories) {
      totalMemories += 1;
      if (memory.selected) selectedMemories += 1;
    }
    for (const playbook of target.proposedPlaybooks) {
      totalPlaybooks += 1;
      if (playbook.selected) selectedPlaybooks += 1;
    }
  }

  return {
    targetCount: targets.length,
    totalMemories,
    totalPlaybooks,
    selectedMemories,
    selectedPlaybooks,
    totalSelected: selectedMemories + selectedPlaybooks,
    totalItems: totalMemories + totalPlaybooks,
  };
}

/** Detects whether the user edited selection flags, pin state, or text relative to the original proposal. */
export function hasConsolidationCustomEdits(
  original: AgySwarmConsolidationProposal | null,
  editedTargets: ReadonlyArray<AgySwarmConsolidationTarget>,
): boolean {
  if (!original) return false;
  if (original.targets.length !== editedTargets.length) return true;
  for (let i = 0; i < original.targets.length; i += 1) {
    const origTarget = original.targets[i]!;
    const editTarget = editedTargets[i]!;
    if (origTarget.botId !== editTarget.botId) return true;
    if (origTarget.proposedMemories.length !== editTarget.proposedMemories.length) return true;
    for (let j = 0; j < origTarget.proposedMemories.length; j += 1) {
      const om = origTarget.proposedMemories[j]!;
      const em = editTarget.proposedMemories[j]!;
      if (
        om.selected !== em.selected ||
        om.pinned !== em.pinned ||
        om.title.trim() !== em.title.trim() ||
        om.content.trim() !== em.content.trim()
      ) {
        return true;
      }
    }
    if (origTarget.proposedPlaybooks.length !== editTarget.proposedPlaybooks.length) return true;
    for (let j = 0; j < origTarget.proposedPlaybooks.length; j += 1) {
      const op = origTarget.proposedPlaybooks[j]!;
      const ep = editTarget.proposedPlaybooks[j]!;
      if (
        op.selected !== ep.selected ||
        op.title.trim() !== ep.title.trim() ||
        op.content.trim() !== ep.content.trim()
      ) {
        return true;
      }
    }
  }
  return false;
}

/** Builds the `targets` array for `agy.swarm.applyLearnings`. */
export function buildApplyLearningsSelectionPayload(
  targets: ReadonlyArray<AgySwarmConsolidationTarget>,
): AgySwarmApplyLearningsTargetSelection[] {
  return targets.map((target) => ({
    botId: target.botId,
    memories: target.proposedMemories.map((memory) => ({
      ...memory,
      title: (memory.title.trim() || memory.title).slice(0, 200),
      content: (memory.content.trim() || memory.content).slice(0, 16_384),
    })),
    playbooks: target.proposedPlaybooks.map((playbook) => ({
      ...playbook,
      title: (playbook.title.trim() || playbook.title).slice(0, 160),
      content: (playbook.content.trim() || playbook.content).slice(0, 65_536),
    })),
  }));
}

/** Builds `AgyNeedsYouResolveInput` for applying or dismissing a Needs You consolidation card. */
export function buildConsolidationNeedsYouResolveInput(input: {
  readonly itemId: string;
  readonly proposalId: string;
  readonly targets: ReadonlyArray<AgySwarmConsolidationTarget>;
  readonly dismiss?: boolean;
}): AgyNeedsYouResolveInput {
  if (input.dismiss === true) {
    return {
      itemId: input.itemId,
      actionType: "dismiss",
      payload: {
        proposalId: input.proposalId,
        dismiss: true,
      },
    };
  }
  return {
    itemId: input.itemId,
    actionType: "apply_learnings",
    payload: {
      proposalId: input.proposalId,
      targets: buildApplyLearningsSelectionPayload(input.targets),
    },
  };
}

export type ConsolidationApplyRoute = "apply_learnings_rpc" | "needs_you_resolve" | "none";

/**
 * Selects the apply route: custom edits ALWAYS require `applyLearnings` RPC (refusing fallback
 * routes that could drop edits on older/restricted servers); unedited proposals prefer Needs You
 * resolve when linked and permitted.
 */
export function chooseConsolidationApplyRoute(input: {
  readonly needsYouItemId: string | null | undefined;
  readonly hasCustomEdits: boolean;
  readonly canApplyLearnings: boolean;
  readonly canResolveNeedsYou: boolean;
}): ConsolidationApplyRoute {
  const hasNeedsYou = Boolean(input.needsYouItemId && input.needsYouItemId.trim().length > 0);
  if (input.hasCustomEdits) {
    return input.canApplyLearnings ? "apply_learnings_rpc" : "none";
  }
  if (hasNeedsYou && input.canResolveNeedsYou) {
    return "needs_you_resolve";
  }
  if (input.canApplyLearnings) {
    return "apply_learnings_rpc";
  }
  return "none";
}
