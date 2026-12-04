import type { MoveInResult } from "./apply.ts";
import type { MoveInPlan } from "./plan.ts";

const tally = (steps: ReadonlyArray<{ readonly action: string }>) => {
  const counts = new Map<string, number>();
  for (const step of steps) counts.set(step.action, (counts.get(step.action) ?? 0) + 1);
  return [...counts].map(([action, count]) => `${count} ${action}`).join(", ") || "none";
};

/** The plan as JSON-friendly data: counts and the items that need a look, not every row. */
export function planSummary(plan: MoveInPlan) {
  const listed = <T extends { readonly action: string }>(
    steps: ReadonlyArray<T>,
    label: (step: T) => string,
    reason: (step: T) => string | null,
  ) =>
    steps
      .filter((step) => step.action === "conflict" || step.action === "skip")
      .map((step) => ({ item: label(step), action: step.action, reason: reason(step) }));
  return {
    environment: {
      source: plan.sourceEnvironmentId,
      target: plan.targetEnvironmentId,
      mapped: Object.fromEntries(plan.envMap),
      unmapped: plan.unmappedEnvIds,
    },
    projects: plan.projects.map((step) => ({
      source: `${step.source.title} (${step.source.workspaceRoot})`,
      action: step.action,
      target: `${step.title} [${step.targetId}]`,
    })),
    counts: {
      projects: tally(plan.projects),
      threads: tally(plan.threads),
      settledOnArrival: plan.threads.filter((step) => step.action === "import" && step.settle)
        .length,
      bots: tally(plan.bots),
      schedules: tally(plan.schedules),
      ...plan.counts,
    },
    modeChanges: plan.modeChanges,
    needsOwnerDecision: plan.modeQuestions,
    mainChatModes: plan.mainChatModes,
    routinesTurnedOff: plan.orphanedRoutines.map((step) => `${step.label} (${step.id})`),
    skipped: [
      ...listed(
        plan.threads,
        (step) => `thread "${step.thread.records.thread.title}" (${step.thread.records.thread.id})`,
        (step) => step.reason,
      ),
      ...listed(
        plan.bots,
        (step) => `bot ${step.label}`,
        (step) => step.reason,
      ),
      ...listed(
        plan.schedules,
        (step) => `schedule ${step.label}`,
        (step) => step.reason,
      ),
    ],
  };
}

export function formatPlan(plan: MoveInPlan, header: string): string {
  const summary = planSummary(plan);
  const lines = [header, ""];
  lines.push(`Environment: ${plan.sourceEnvironmentId} (R3) -> ${plan.targetEnvironmentId} (here)`);
  for (const [from, to] of plan.envMap) {
    if (from !== plan.sourceEnvironmentId) lines.push(`  also remapped: ${from} -> ${to}`);
  }
  lines.push(
    plan.unmappedEnvIds.length === 0
      ? "  No other environment ids are referenced."
      : `  Unmapped environment ids (left as they are; pass --env-map OLD=NEW if that machine moves too):`,
  );
  for (const { id, references } of plan.unmappedEnvIds) {
    lines.push(`    ${id}  ${references} reference${references === 1 ? "" : "s"}`);
  }
  lines.push("", "Projects:");
  for (const step of plan.projects) {
    const verb =
      step.action === "join"
        ? "joins"
        : step.action === "create"
          ? "becomes new"
          : "already moved to";
    lines.push(
      `  ${step.source.title} (${step.source.workspaceRoot}) ${verb} "${step.title}" [${step.targetId}]`,
    );
  }
  const counts = summary.counts;
  lines.push(
    "",
    `Threads:   ${counts.threads} (${counts.settledOnArrival} bot-tagged finished threads arrive settled)`,
    `Bots:      ${counts.bots}`,
    `Schedules: ${counts.schedules}`,
    `Files:     ${counts.attachments} attachments, ${counts.memoryFiles} bot memory files, ${counts.scratchFolders} scratch folders`,
  );
  if (plan.modeChanges.length > 0) {
    lines.push("", "Modes R3 set itself, moving to full-access:");
    for (const change of plan.modeChanges) {
      lines.push(`  ${change.kind} ${change.label}: ${change.from} -> full-access. ${change.why}`);
    }
  }
  if (plan.mainChatModes.length > 0) {
    lines.push("", "Main chats still in the mode R3 gave them, taking their bot's mode:");
    for (const change of plan.mainChatModes) {
      lines.push(`  ${change.label} [${change.threadId}]: ${change.from} -> ${change.to}`);
    }
  }
  if (plan.orphanedRoutines.length > 0) {
    lines.push("", "Routines whose bot has no main chat here, arriving turned off:");
    for (const step of plan.orphanedRoutines) lines.push(`  ${step.label} (${step.id})`);
  }
  if (plan.modeQuestions.length > 0) {
    lines.push("", "Needs owner decision (left as they are; pass --full-access ID to change):");
    for (const question of plan.modeQuestions) {
      lines.push(
        `  ${question.kind} ${question.label} [${question.id}]: ${question.from}. ${question.why}`,
      );
    }
  }
  if (summary.skipped.length > 0) {
    lines.push("", "Skipped:");
    for (const skipped of summary.skipped) {
      lines.push(`  ${skipped.item}: ${skipped.action}. ${skipped.reason ?? ""}`.trimEnd());
    }
  }
  lines.push("", "Not carried:");
  lines.push(
    `  Runs, provider sessions and checkpoints of ${plan.threads.filter((step) => step.action === "import").length} threads (${counts.droppedRunCount} runs): history arrives as run-less rows and the next turn starts a fresh session with it as context.`,
  );
  if (counts.busyThreads > 0) {
    lines.push(
      `  ${counts.busyThreads} threads had a turn running when R3 last wrote them; that turn does not continue.`,
    );
  }
  if (counts.retiredInboxItems + counts.retiredHandoffs > 0) {
    lines.push(
      `  ${counts.retiredInboxItems} bot inbox items and ${counts.retiredHandoffs} handoffs: bots no longer have an inbox or handoffs; their threads carry the work.`,
    );
  }
  lines.push(
    "  The bot router cursor: it counts R3's own event log; the target starts from its own.",
  );
  if (counts.r3Worktrees > 0) {
    lines.push(
      `  ${counts.r3Worktrees} threads work in git worktrees under R3's home. They stay where they are; keep that folder until those threads are done.`,
    );
  }
  return lines.join("\n");
}

export function formatResult(result: MoveInResult): string {
  const { written } = result;
  const lines = [
    "",
    `Written: ${written.project} projects, ${written.thread} threads, ${written.bot} bots, ${written.schedule} schedules, ${written.botRows} other bot rows, ${written.memoryFiles} memory files, ${written.attachments} attachments.`,
  ];
  if (result.failed.length > 0) {
    lines.push(`Failed (${result.failed.length}); rerun to finish them:`);
    for (const failure of result.failed) lines.push(`  ${failure.item}: ${failure.reason}`);
  }
  return lines.join("\n");
}
