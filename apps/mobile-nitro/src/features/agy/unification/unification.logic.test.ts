import {
  BotId,
  ProjectId,
  ThreadId,
  type AgySwarmConsolidationProposal,
  type AgySwarmConsolidationTarget,
} from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import {
  buildApplyLearningsSelectionPayload,
  buildConsolidationNeedsYouResolveInput,
  buildEscalateToSwarmPayload,
  chooseConsolidationApplyRoute,
  cloneConsolidationTargets,
  editConsolidationMemory,
  editConsolidationPlaybook,
  hasConsolidationCustomEdits,
  setAllConsolidationItemsSelected,
  summarizeConsolidationSelection,
  toggleConsolidationMemory,
  toggleConsolidationMemoryPinned,
  toggleConsolidationPlaybook,
} from "./unification.logic.ts";

const botA = BotId.make("bot-atlas");
const botB = BotId.make("bot-nova");
const thread1 = ThreadId.make("thread-bot-main");

function makeProposal(): AgySwarmConsolidationProposal {
  const targets: AgySwarmConsolidationTarget[] = [
    {
      botId: botA,
      botName: "Atlas",
      proposedMemories: [
        {
          tempId: "mem-1",
          category: "project_context",
          title: "Nitro List scrolling",
          content: "Use ScrollPage over raw ScrollView for unbounded pages.",
          pinned: false,
          tags: ["nitro", "ui"],
          selected: true,
        },
        {
          tempId: "mem-2",
          category: "learned_fact",
          title: "Windows serial Vitest",
          content: "Run typecheck, tests, and lint sequentially on Windows.",
          pinned: true,
          tags: ["windows"],
          selected: false,
        },
      ],
      proposedPlaybooks: [
        {
          tempId: "pb-1",
          slug: "nitro-release-check",
          title: "Nitro Release Check",
          description: "Pre-flight verification sequence",
          content: "1. Typecheck\n2. Vitest\n3. Lint",
          selected: true,
        },
      ],
      artifactPaths: ["docs/release.md"],
    },
  ];
  return {
    id: "prop-42",
    swarmId: "swarm-42",
    swarmTitle: "Nitro Release Swarm",
    status: "pending",
    generatedAt: "2026-04-02T12:00:00.000Z",
    targets,
  };
}

describe("unification.logic", () => {
  it("builds a clean Escalate Bot -> Swarm RPC payload with constraints, budget hint, and deduplicated recruits", () => {
    const payload = buildEscalateToSwarmPayload({
      botId: botA,
      sourceThreadId: thread1,
      title: "  Atlas Release Swarm  ",
      goal: "Ship M6 cleanly",
      constraints: "Do not touch routes.ts",
      includeConstraints: true,
      strategy: "adversarial",
      kind: "boost",
      inheritMemory: true,
      inheritRecentMessages: 75, // clamped to 50
      workspace: "worktree",
      budgetPreset: "standard",
      recruitBotIds: [botA, botB, botB], // excludes self and dedupes
      projectId: ProjectId.make("proj-1"),
    });

    expect(payload).toEqual({
      botId: botA,
      sourceThreadId: thread1,
      title: "Atlas Release Swarm",
      goal: "Ship M6 cleanly\n\nConstraints:\nDo not touch routes.ts\n\nBudget preset: standard",
      strategy: "adversarial",
      kind: "boost",
      inheritMemory: true,
      inheritRecentMessages: 50,
      workspace: "worktree",
      recruitBotIds: [botB],
      projectId: ProjectId.make("proj-1"),
    });
  });

  it("supports cloning, toggling, pinning, inline editing, and summarizing consolidation items", () => {
    const proposal = makeProposal();
    let targets = cloneConsolidationTargets(proposal.targets);

    expect(hasConsolidationCustomEdits(proposal, targets)).toBe(false);
    expect(summarizeConsolidationSelection(targets)).toEqual({
      targetCount: 1,
      totalMemories: 2,
      totalPlaybooks: 1,
      selectedMemories: 1,
      selectedPlaybooks: 1,
      totalSelected: 2,
      totalItems: 3,
    });

    targets = toggleConsolidationMemory(targets, botA, "mem-2");
    targets = toggleConsolidationMemoryPinned(targets, botA, "mem-1");
    targets = editConsolidationMemory(targets, botA, "mem-1", "title", "  Updated Nitro Title  ");
    targets = toggleConsolidationPlaybook(targets, botA, "pb-1");
    targets = editConsolidationPlaybook(targets, botA, "pb-1", "content", "  New steps  ");

    expect(hasConsolidationCustomEdits(proposal, targets)).toBe(true);
    expect(summarizeConsolidationSelection(targets)).toEqual({
      targetCount: 1,
      totalMemories: 2,
      totalPlaybooks: 1,
      selectedMemories: 2,
      selectedPlaybooks: 0,
      totalSelected: 2,
      totalItems: 3,
    });

    const selectionPayload = buildApplyLearningsSelectionPayload(targets);
    expect(selectionPayload[0]?.memories[0]?.title).toBe("Updated Nitro Title");
    expect(selectionPayload[0]?.memories[0]?.pinned).toBe(true);
    expect(selectionPayload[0]?.playbooks[0]?.content).toBe("New steps");
    expect(selectionPayload[0]?.playbooks[0]?.selected).toBe(false);

    // Original proposal stayed untouched
    expect(proposal.targets[0]?.proposedMemories[0]?.title).toBe("Nitro List scrolling");

    const allOff = setAllConsolidationItemsSelected(targets, false);
    expect(summarizeConsolidationSelection(allOff).totalSelected).toBe(0);
  });

  it("routes consolidation apply cleanly between Needs You resolve and applyLearnings RPC", () => {
    // Opened from Needs You with no edits -> Needs You resolve
    expect(
      chooseConsolidationApplyRoute({
        needsYouItemId: "ny-1",
        hasCustomEdits: false,
        canApplyLearnings: true,
        canResolveNeedsYou: true,
      }),
    ).toBe("needs_you_resolve");

    // Opened from Needs You WITH inline edits -> applyLearnings RPC (which writes edits & closes Needs You)
    expect(
      chooseConsolidationApplyRoute({
        needsYouItemId: "ny-1",
        hasCustomEdits: true,
        canApplyLearnings: true,
        canResolveNeedsYou: true,
      }),
    ).toBe("apply_learnings_rpc");

    // Direct from Swarm without Needs You -> applyLearnings RPC
    expect(
      chooseConsolidationApplyRoute({
        needsYouItemId: null,
        hasCustomEdits: false,
        canApplyLearnings: true,
        canResolveNeedsYou: true,
      }),
    ).toBe("apply_learnings_rpc");

    // Custom edits WITHOUT applyLearnings permission MUST refuse needs_you_resolve fallback
    expect(
      chooseConsolidationApplyRoute({
        needsYouItemId: "ny-1",
        hasCustomEdits: true,
        canApplyLearnings: false,
        canResolveNeedsYou: true,
      }),
    ).toBe("none");

    // Unchecking "DO NOT WRITE ME" registers as a custom edit and marks selected: false everywhere
    const baseProposal = makeProposal();
    const proposalWithForbidden: AgySwarmConsolidationProposal = {
      ...baseProposal,
      targets: baseProposal.targets.map((target) => ({
        ...target,
        proposedMemories: [
          {
            tempId: "mem-forbidden",
            category: "learned_fact",
            title: "DO NOT WRITE ME",
            content: "Must never be written once unchecked.",
            pinned: false,
            tags: ["blocked"],
            selected: true,
          },
          ...target.proposedMemories,
        ],
      })),
    };
    const editedTargets = toggleConsolidationMemory(
      cloneConsolidationTargets(proposalWithForbidden.targets),
      botA,
      "mem-forbidden",
    );
    expect(hasConsolidationCustomEdits(proposalWithForbidden, editedTargets)).toBe(true);
    expect(
      chooseConsolidationApplyRoute({
        needsYouItemId: "ny-1",
        hasCustomEdits: hasConsolidationCustomEdits(proposalWithForbidden, editedTargets),
        canApplyLearnings: false,
        canResolveNeedsYou: true,
      }),
    ).toBe("none");
    const applySelection = buildApplyLearningsSelectionPayload(editedTargets);
    expect(
      applySelection[0]?.memories.find((mem) => mem.title === "DO NOT WRITE ME")?.selected,
    ).toBe(false);

    // No permissions -> none
    expect(
      chooseConsolidationApplyRoute({
        needsYouItemId: null,
        hasCustomEdits: false,
        canApplyLearnings: false,
        canResolveNeedsYou: false,
      }),
    ).toBe("none");

    const proposal = makeProposal();
    const resolveInput = buildConsolidationNeedsYouResolveInput({
      itemId: "ny-1",
      proposalId: proposal.id,
      targets: proposal.targets,
    });
    expect(resolveInput.itemId).toBe("ny-1");
    expect(resolveInput.actionType).toBe("apply_learnings");
    expect(resolveInput.payload?.proposalId).toBe("prop-42");

    const dismissInput = buildConsolidationNeedsYouResolveInput({
      itemId: "ny-1",
      proposalId: proposal.id,
      targets: proposal.targets,
      dismiss: true,
    });
    expect(dismissInput.actionType).toBe("dismiss");
  });
});
