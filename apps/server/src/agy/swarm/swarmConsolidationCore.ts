import {
  AGY_BOT_MEMORY_CONTENT_MAX_LENGTH,
  AGY_BOT_MEMORY_TITLE_MAX_LENGTH,
  type AgyBotMemoryCategory,
  type AgySwarmApplyLearningsResult,
  type AgySwarmApplyLearningsTargetSelection,
  AgySwarmConsolidationProposal,
  type AgySwarmConsolidationProposedMemory,
  type AgySwarmConsolidationProposedPlaybook,
  type AgySwarmConsolidationTarget,
  type AgySwarmPlan,
  type BotId,
  type BotRecord,
  type ThreadId,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

import type * as BotService from "../../bots/BotService.ts";
import type * as AgyDatabase from "../AgyDatabase.ts";
import type * as AgyBotStructuredMemoryService from "../bots/AgyBotStructuredMemoryService.ts";
import type * as AgyPlaybookVersionService from "../bots/AgyPlaybookVersionService.ts";
import type * as Board from "./swarmBoard.ts";

export class AgySwarmConsolidationError extends Schema.TaggedError<
  AgySwarmConsolidationError,
  { readonly brand: unique symbol }
>()("AgySwarmConsolidationError", {
  code: Schema.Literals(["not_found", "invalid_state", "invalid_target", "storage_error"]),
  message: Schema.String,
  proposalId: Schema.optional(Schema.String),
  cause: Schema.optional(Schema.Defect()),
}) {}

export interface SwarmConsolidationSourceData {
  readonly id: string;
  readonly title: string;
  readonly coordinatorThreadId: ThreadId;
  readonly doneAt: string | null;
  readonly originBotId: BotId | null;
  readonly originThreadId: ThreadId | null;
  readonly pendingConsolidationId: string | null;
  readonly latestConsolidationId: string | null;
  readonly members: ReadonlyArray<{
    readonly name: string;
    readonly threadId: ThreadId;
    readonly role: "coordinator" | "worker";
    readonly botId: BotId | null;
    readonly botName: string | null;
    readonly botHandle: string | null;
  }>;
  readonly posts: ReadonlyArray<Board.StoredPost>;
  readonly plan: AgySwarmPlan | null;
}

interface ConsolidationRow {
  readonly id: string;
  readonly swarm_id: string;
  readonly status: string;
  readonly proposal_json: string;
  readonly created_at: string;
  readonly applied_at: string | null;
}

const decodeProposalJson = Schema.decodeUnknownEffect(
  Schema.fromJsonString(AgySwarmConsolidationProposal),
);
const encodeProposalJson = Schema.encodeUnknownEffect(
  Schema.fromJsonString(AgySwarmConsolidationProposal),
);

function normalizeSlug(raw: string, fallback: string): string {
  const cleaned = raw
    .toLowerCase()
    .replace(/[^a-z0-9]+/gu, "-")
    .replace(/^-+|-+$/gu, "")
    .slice(0, 64);
  if (cleaned.length > 0 && /^[a-z0-9]/u.test(cleaned)) {
    return cleaned;
  }
  return fallback;
}

function truncate(text: string, maxLength: number): string {
  const trimmed = text.trim();
  if (trimmed.length <= maxLength) return trimmed;
  return `${trimmed.slice(0, Math.max(1, maxLength - 1)).trimEnd()}…`;
}

function cleanPostBody(text: string): string {
  return text
    .replace(/^@[a-z0-9_-]+\s+/giu, "")
    .replace(/^\[(?:done|blocked|error|stall|quota)\]\s*/iu, "")
    .trim();
}

function classifyMemoryCategory(text: string): AgyBotMemoryCategory {
  const lower = text.toLowerCase();
  if (/\b(prefer|always use|never use|style|convention|rule|guideline|avoid)\b/u.test(lower)) {
    return "preference";
  }
  if (
    /\b(file|path|module|architecture|endpoint|schema|table|package|apps\/|packages\/)\b/u.test(
      lower,
    )
  ) {
    return "project_context";
  }
  if (/\b(failed|error|rollback|retry|incident|outage|timeout|stall|blocker)\b/u.test(lower)) {
    return "operational_history";
  }
  return "learned_fact";
}

function extractProcedureSteps(text: string): string | null {
  const lines = text
    .split(/\r?\n/u)
    .map((line) => line.trim())
    .filter((line) => line.length > 0);
  const stepLines = lines.filter((line) => /^(?:\d+[.)]|[-*])\s+\S/u.test(line));
  if (stepLines.length >= 2) {
    return stepLines.slice(0, 12).join("\n");
  }
  return null;
}

/**
 * Deterministically distills concrete, deduplicated per-bot memories, playbooks, and artifact paths
 * from a swarm's board posts, completed DAG nodes, executive summary, milestones, and artifacts.
 */
export function distillConsolidationProposal(input: {
  readonly proposalId: string;
  readonly generatedAt: string;
  readonly swarm: SwarmConsolidationSourceData;
  readonly targetBots: ReadonlyArray<BotRecord>;
}): AgySwarmConsolidationProposal {
  const { proposalId, generatedAt, swarm, targetBots } = input;

  const sharedArtifactSet = new Set<string>();
  for (const artifact of swarm.plan?.artifacts ?? []) {
    const p = artifact.path.trim();
    if (p.length > 0) sharedArtifactSet.add(p);
  }
  for (const artifact of swarm.plan?.executiveSummary?.artifacts ?? []) {
    const p = artifact.path.trim();
    if (p.length > 0) sharedArtifactSet.add(p);
  }
  for (const post of swarm.posts) {
    if (post.spillPath) sharedArtifactSet.add(post.spillPath);
  }

  const doneNodes = (swarm.plan?.dag?.nodes ?? []).filter((node) => node.status === "done");
  const blockedOrFailedNodes = (swarm.plan?.dag?.nodes ?? []).filter(
    (node) => node.status === "failed" || node.status === "blocked",
  );
  const completedMilestones = (swarm.plan?.milestones ?? []).filter(
    (milestone) => milestone.status === "passed",
  );
  const executiveSummary = swarm.plan?.executiveSummary;

  const memberNamesByBotId = new Map<BotId, Set<string>>();
  for (const member of swarm.members) {
    if (member.botId === null) continue;
    const set = memberNamesByBotId.get(member.botId) ?? new Set<string>();
    set.add(member.name);
    memberNamesByBotId.set(member.botId, set);
  }

  const targets: AgySwarmConsolidationTarget[] = targetBots.map((bot, botIndex) => {
    const botMemberNames = memberNamesByBotId.get(bot.id) ?? new Set<string>();
    const memories: AgySwarmConsolidationProposedMemory[] = [];
    const seenMemoryKeys = new Set<string>();
    const playbooks: AgySwarmConsolidationProposedPlaybook[] = [];
    const seenSlugs = new Set<string>();
    const botArtifacts = new Set<string>(sharedArtifactSet);

    const pushMemory = (candidate: {
      readonly category: AgyBotMemoryCategory;
      readonly title: string;
      readonly content: string;
      readonly pinned: boolean;
      readonly tags: ReadonlyArray<string>;
      readonly selected?: boolean;
    }) => {
      if (memories.length >= 50) return;
      const title = truncate(candidate.title, AGY_BOT_MEMORY_TITLE_MAX_LENGTH);
      const content = truncate(candidate.content, AGY_BOT_MEMORY_CONTENT_MAX_LENGTH);
      if (title.length === 0 || content.length === 0) return;
      const dedupeKey = `${candidate.category}:${title.toLowerCase()}:${content.slice(0, 120).toLowerCase()}`;
      if (seenMemoryKeys.has(dedupeKey)) return;
      seenMemoryKeys.add(dedupeKey);
      const tags = [
        ...new Set(candidate.tags.map((t) => t.trim()).filter((t) => t.length > 0)),
      ].slice(0, 16);
      memories.push({
        tempId: `mem-${botIndex + 1}-${memories.length + 1}`,
        category: candidate.category,
        title,
        content,
        pinned: candidate.pinned,
        tags,
        selected: candidate.selected ?? true,
      });
    };

    const pushPlaybook = (candidate: {
      readonly slugSeed: string;
      readonly title: string;
      readonly description: string | null;
      readonly content: string;
      readonly selected?: boolean;
    }) => {
      if (playbooks.length >= 20) return;
      const slug = normalizeSlug(candidate.slugSeed, `swarm-playbook-${playbooks.length + 1}`);
      if (seenSlugs.has(slug)) return;
      const title = truncate(candidate.title, 160);
      const content = truncate(candidate.content, 65_536);
      if (title.length === 0 || content.length === 0) return;
      seenSlugs.add(slug);
      playbooks.push({
        tempId: `pb-${botIndex + 1}-${playbooks.length + 1}`,
        slug,
        title,
        description: candidate.description === null ? null : truncate(candidate.description, 1_000),
        content,
        selected: candidate.selected ?? true,
      });
    };

    // 1. Executive summary & key decisions.
    if (executiveSummary !== undefined) {
      if (executiveSummary.headline.trim().length > 0) {
        const verificationLines = executiveSummary.verificationEvidence
          .map((item) => item.trim())
          .filter((item) => item.length > 0);
        pushMemory({
          category: "project_context",
          title: `Swarm outcome: ${swarm.title}`,
          content: [
            executiveSummary.headline.trim(),
            ...(verificationLines.length > 0
              ? [`Verification:\n- ${verificationLines.join("\n- ")}`]
              : []),
          ].join("\n\n"),
          pinned: false,
          tags: ["swarm", "outcome"],
        });
      }
      for (const decision of executiveSummary.keyDecisions) {
        const trimmed = decision.trim();
        if (trimmed.length === 0) continue;
        pushMemory({
          category: classifyMemoryCategory(trimmed),
          title: `Decision (${swarm.title}): ${truncate(trimmed, 120)}`,
          content: trimmed,
          pinned: false,
          tags: ["swarm", "decision"],
        });
      }
    }

    // 2. Completed DAG deliverables (prioritizing nodes owned by this bot, then shared ones).
    const sortedDoneNodes = [...doneNodes].sort((a, b) => {
      const aMine = a.botId === bot.id || (a.owner !== null && botMemberNames.has(a.owner)) ? 0 : 1;
      const bMine = b.botId === bot.id || (b.owner !== null && botMemberNames.has(b.owner)) ? 0 : 1;
      return aMine - bMine;
    });
    for (const node of sortedDoneNodes) {
      const ownedByBot =
        node.botId === bot.id || (node.owner !== null && botMemberNames.has(node.owner));
      for (const ownPath of node.owns) {
        if (ownPath.trim().length > 0) botArtifacts.add(ownPath.trim());
      }
      const details = [
        node.deliverable?.trim(),
        node.verificationEvidence ? `Verification: ${node.verificationEvidence.trim()}` : undefined,
        node.owns.length > 0 ? `Owned paths: ${node.owns.join(", ")}` : undefined,
      ].filter((part): part is string => part !== undefined && part.length > 0);
      if (details.length > 0) {
        pushMemory({
          category: ownedByBot ? "project_context" : "learned_fact",
          title: `Deliverable: ${node.title}`,
          content: details.join("\n"),
          pinned: false,
          tags: ownedByBot ? ["swarm", "deliverable", "owned"] : ["swarm", "deliverable"],
        });
      }
      const steps = node.deliverable ? extractProcedureSteps(node.deliverable) : null;
      if (steps !== null) {
        pushPlaybook({
          slugSeed: `${swarm.title}-${node.id}`,
          title: `Procedure: ${node.title}`,
          description: `Reusable procedure distilled from swarm "${swarm.title}" task ${node.id}.`,
          content: `# ${node.title}\n\n${steps}${
            node.verificationEvidence
              ? `\n\n## Verification\n${node.verificationEvidence.trim()}`
              : ""
          }`,
        });
      }
    }

    // 3. Failure / blocker lessons from DAG nodes.
    for (const node of blockedOrFailedNodes) {
      const note = node.deliverable?.trim() || node.verificationEvidence?.trim();
      if (!note) continue;
      pushMemory({
        category: "operational_history",
        title: `Swarm blocker (${node.status}): ${node.title}`,
        content: note,
        pinned: false,
        tags: ["swarm", "lesson", node.status],
      });
    }

    // 4. Board posts: [done] completions, decisions, verified conclusions, failure lessons.
    const relevantPosts = swarm.posts.filter((post) => {
      if (post.kind === "brief") return false;
      const body = cleanPostBody(post.text);
      if (body.length < 12) return false;
      const authoredByBot = botMemberNames.has(post.from);
      if (post.kind === "stall") return true;
      if (/\[(?:done|blocked|error|decision|verified|lesson)\]/iu.test(post.text)) return true;
      if (authoredByBot && post.kind === "post") return true;
      if (post.from === "coordinator" && post.kind === "post") return true;
      return false;
    });

    for (const post of relevantPosts.slice(-24)) {
      const body = cleanPostBody(post.text);
      if (body.length === 0) continue;
      const isFailureLesson =
        post.kind === "stall" || /\[(?:blocked|error|stall)\]/iu.test(post.text);
      const isDone = /\[done\]/iu.test(post.text);
      const category: AgyBotMemoryCategory = isFailureLesson
        ? "operational_history"
        : classifyMemoryCategory(body);
      const firstLine = body.split(/\r?\n/u)[0]?.trim() ?? body;
      pushMemory({
        category,
        title: isDone
          ? `Completed (${post.from}): ${truncate(firstLine, 120)}`
          : isFailureLesson
            ? `Operational lesson (${post.from}): ${truncate(firstLine, 110)}`
            : `Swarm note (${post.from}): ${truncate(firstLine, 120)}`,
        content: body,
        pinned: false,
        tags: [
          "swarm",
          post.from,
          ...(isDone ? ["done"] : []),
          ...(isFailureLesson ? ["lesson"] : []),
        ],
      });

      const procedureSteps = extractProcedureSteps(body);
      if (procedureSteps !== null && (isDone || botMemberNames.has(post.from))) {
        pushPlaybook({
          slugSeed: `${swarm.title}-${post.from}-${post.seq}`,
          title: `Workflow from ${swarm.title} (#${post.seq})`,
          description: `Checklist distilled from @${post.from} post #${post.seq} in "${swarm.title}".`,
          content: `# ${swarm.title}: ${post.from}\n\n${procedureSteps}`,
        });
      }
    }

    // 5. Passed milestones with summaries.
    for (const milestone of completedMilestones) {
      if (!milestone.summary || milestone.summary.trim().length === 0) continue;
      pushMemory({
        category: "learned_fact",
        title: `Milestone passed: ${milestone.title}`,
        content: milestone.summary.trim(),
        pinned: false,
        tags: ["swarm", "milestone"],
      });
    }

    // 6. Synthesize a reusable playbook if we have >=2 completed DAG nodes/milestones and none yet.
    if (playbooks.length === 0 && (doneNodes.length >= 2 || completedMilestones.length >= 2)) {
      const steps =
        doneNodes.length >= 2
          ? doneNodes.map(
              (node, idx) =>
                `${idx + 1}. **${node.title}**${node.deliverable ? `: ${truncate(node.deliverable, 240)}` : ""}`,
            )
          : completedMilestones.map(
              (ms, idx) =>
                `${idx + 1}. **${ms.title}**${ms.summary ? `: ${truncate(ms.summary, 240)}` : ""}`,
            );
      pushPlaybook({
        slugSeed: `${swarm.title}-workflow`,
        title: `${swarm.title} Playbook`,
        description: `Reusable workflow distilled from completed swarm "${swarm.title}".`,
        content: `# ${swarm.title}\n\n${steps.join("\n")}`,
      });
    }

    // 7. Guarantee at least one concrete summary entry for the swarm.
    if (memories.length === 0) {
      const goalLine = swarm.plan?.goal.line ?? swarm.title;
      pushMemory({
        category: "operational_history",
        title: `Swarm summary: ${swarm.title}`,
        content: `Participated in swarm "${swarm.title}" (goal: ${goalLine}). Total board posts: ${swarm.posts.length}.`,
        pinned: false,
        tags: ["swarm", "summary"],
      });
    }

    return {
      botId: bot.id,
      botName: bot.name,
      proposedMemories: memories,
      proposedPlaybooks: playbooks,
      artifactPaths: [...botArtifacts].slice(0, 100),
    };
  });

  return {
    id: proposalId,
    swarmId: swarm.id,
    swarmTitle: swarm.title,
    status: "pending",
    generatedAt,
    appliedAt: null,
    targets,
  };
}

export const loadConsolidationProposalById = Effect.fn(
  "SwarmConsolidationCore.loadConsolidationProposalById",
)(function* (db: AgyDatabase.AgyDatabase["Service"], proposalId: string) {
  const rows = yield* db.sql<ConsolidationRow>`
    SELECT id, swarm_id, status, proposal_json, created_at, applied_at
    FROM agy_swarm_consolidations
    WHERE id = ${proposalId}
    LIMIT 1
  `.pipe(
    Effect.mapError(
      (cause) =>
        new AgySwarmConsolidationError({
          code: "storage_error",
          proposalId,
          message: "Failed to load swarm consolidation proposal.",
          cause,
        }),
    ),
  );
  const row = rows[0];
  if (row === undefined) return null;
  const decoded = yield* decodeProposalJson(row.proposal_json).pipe(
    Effect.mapError(
      (cause) =>
        new AgySwarmConsolidationError({
          code: "storage_error",
          proposalId,
          message: `Swarm consolidation proposal "${proposalId}" has invalid stored payload.`,
          cause,
        }),
    ),
  );
  return {
    row,
    proposal: {
      ...decoded,
      status: row.status as AgySwarmConsolidationProposal["status"],
      appliedAt: row.applied_at,
    } satisfies AgySwarmConsolidationProposal,
  };
});

export const findLatestPendingConsolidationForSwarm = Effect.fn(
  "SwarmConsolidationCore.findLatestPendingConsolidationForSwarm",
)(function* (db: AgyDatabase.AgyDatabase["Service"], swarmId: string) {
  const rows = yield* db.sql<ConsolidationRow>`
    SELECT id, swarm_id, status, proposal_json, created_at, applied_at
    FROM agy_swarm_consolidations
    WHERE swarm_id = ${swarmId} AND status = 'pending'
    ORDER BY created_at DESC, id DESC
    LIMIT 1
  `.pipe(
    Effect.mapError(
      (cause) =>
        new AgySwarmConsolidationError({
          code: "storage_error",
          message: "Failed to query pending swarm consolidation proposals.",
          cause,
        }),
    ),
  );
  const row = rows[0];
  if (row === undefined) return null;
  const decoded = yield* decodeProposalJson(row.proposal_json).pipe(
    Effect.mapError(
      (cause) =>
        new AgySwarmConsolidationError({
          code: "storage_error",
          proposalId: row.id,
          message: `Pending swarm consolidation "${row.id}" has invalid stored payload.`,
          cause,
        }),
    ),
  );
  return {
    ...decoded,
    status: row.status as AgySwarmConsolidationProposal["status"],
    appliedAt: row.applied_at,
  } satisfies AgySwarmConsolidationProposal;
});

export const saveConsolidationProposal = Effect.fn(
  "SwarmConsolidationCore.saveConsolidationProposal",
)(function* (db: AgyDatabase.AgyDatabase["Service"], proposal: AgySwarmConsolidationProposal) {
  const json = yield* encodeProposalJson(proposal).pipe(
    Effect.mapError(
      (cause) =>
        new AgySwarmConsolidationError({
          code: "storage_error",
          proposalId: proposal.id,
          message: "Failed to encode swarm consolidation proposal.",
          cause,
        }),
    ),
  );
  yield* db.sql`
    INSERT INTO agy_swarm_consolidations (
      id, swarm_id, status, proposal_json, created_at, applied_at
    ) VALUES (
      ${proposal.id},
      ${proposal.swarmId},
      ${proposal.status},
      ${json},
      ${proposal.generatedAt},
      ${proposal.appliedAt ?? null}
    )
    ON CONFLICT(id) DO UPDATE SET
      status = excluded.status,
      proposal_json = excluded.proposal_json,
      applied_at = excluded.applied_at
  `.pipe(
    Effect.mapError(
      (cause) =>
        new AgySwarmConsolidationError({
          code: "storage_error",
          proposalId: proposal.id,
          message: "Failed to persist swarm consolidation proposal.",
          cause,
        }),
    ),
  );
});

export interface ApplyConsolidationDeps {
  readonly db: AgyDatabase.AgyDatabase["Service"];
  readonly bots: BotService.BotService["Service"];
  readonly structuredMemory: AgyBotStructuredMemoryService.AgyBotStructuredMemoryService["Service"];
  readonly playbookVersions: AgyPlaybookVersionService.AgyPlaybookVersionService["Service"];
}

export interface ApplyConsolidationRequest {
  readonly proposalId: string;
  readonly expectedSwarmId?: string | undefined;
  readonly targets?: ReadonlyArray<AgySwarmApplyLearningsTargetSelection> | undefined;
  readonly dismiss?: boolean | undefined;
}

const inFlightProposalIds = new Set<string>();

/**
 * Shared real consolidation executor used by BOTH `AgySwarmUnificationService.applyLearnings`
 * and `AgyNeedsYouService.resolve({ actionType: "apply_learnings" })` without circular DI.
 */
export const applyConsolidationProposal = Effect.fn(
  "SwarmConsolidationCore.applyConsolidationProposal",
)(function* (deps: ApplyConsolidationDeps, input: ApplyConsolidationRequest) {
  if (inFlightProposalIds.has(input.proposalId)) {
    return yield* new AgySwarmConsolidationError({
      code: "invalid_state",
      proposalId: input.proposalId,
      message: `Consolidation proposal "${input.proposalId}" is currently being applied.`,
    });
  }
  inFlightProposalIds.add(input.proposalId);

  return yield* Effect.gen(function* () {
    const loaded = yield* loadConsolidationProposalById(deps.db, input.proposalId);
    if (loaded === null) {
      return yield* new AgySwarmConsolidationError({
        code: "not_found",
        proposalId: input.proposalId,
        message: `Swarm consolidation proposal "${input.proposalId}" was not found.`,
      });
    }
    const { row, proposal } = loaded;
    if (input.expectedSwarmId !== undefined && proposal.swarmId !== input.expectedSwarmId) {
      return yield* new AgySwarmConsolidationError({
        code: "invalid_state",
        proposalId: proposal.id,
        message: `Consolidation proposal "${proposal.id}" does not belong to this swarm.`,
      });
    }
    if (row.status === "applying") {
      return yield* new AgySwarmConsolidationError({
        code: "invalid_state",
        proposalId: proposal.id,
        message: `Consolidation proposal "${proposal.id}" is currently being applied.`,
      });
    }

    if (input.dismiss === true) {
      if (row.status === "applied") {
        return yield* new AgySwarmConsolidationError({
          code: "invalid_state",
          proposalId: proposal.id,
          message: `Consolidation proposal "${proposal.id}" has already been applied and cannot be dismissed.`,
        });
      }
      if (row.status === "dismissed") {
        return yield* new AgySwarmConsolidationError({
          code: "invalid_state",
          proposalId: proposal.id,
          message: `Consolidation proposal "${proposal.id}" has already been dismissed.`,
        });
      }
      const claimedDismiss = yield* deps.db.sql<{ readonly id: string }>`
        UPDATE agy_swarm_consolidations
        SET status = 'applying'
        WHERE id = ${proposal.id} AND status = 'pending'
        RETURNING id
      `.pipe(
        Effect.mapError(
          (cause) =>
            new AgySwarmConsolidationError({
              code: "storage_error",
              proposalId: proposal.id,
              message: "Failed to claim swarm consolidation proposal for dismissal.",
              cause,
            }),
        ),
      );
      if (claimedDismiss.length === 0) {
        return yield* new AgySwarmConsolidationError({
          code: "invalid_state",
          proposalId: proposal.id,
          message: `Consolidation proposal "${proposal.id}" is no longer pending.`,
        });
      }
      const dismissedProposal: AgySwarmConsolidationProposal = {
        ...proposal,
        status: "dismissed",
      };
      yield* saveConsolidationProposal(deps.db, dismissedProposal).pipe(
        Effect.onError(() =>
          deps.db.sql`
            UPDATE agy_swarm_consolidations
            SET status = 'pending'
            WHERE id = ${proposal.id} AND status = 'applying'
          `.pipe(Effect.ignore),
        ),
      );
      return {
        proposal: dismissedProposal,
        appliedMemoriesCount: 0,
        appliedPlaybooksCount: 0,
        updatedBotIds: [],
      } satisfies AgySwarmApplyLearningsResult;
    }

    if (row.status === "applied") {
      return yield* new AgySwarmConsolidationError({
        code: "invalid_state",
        proposalId: proposal.id,
        message: `Consolidation proposal "${proposal.id}" has already been applied.`,
      });
    }
    if (row.status === "dismissed") {
      return yield* new AgySwarmConsolidationError({
        code: "invalid_state",
        proposalId: proposal.id,
        message: `Consolidation proposal "${proposal.id}" was dismissed and cannot be applied.`,
      });
    }

    // Atomic SQLite compare-and-swap claim BEFORE executing any memory/playbook writes.
    const claimed = yield* deps.db.sql<{ readonly id: string }>`
      UPDATE agy_swarm_consolidations
      SET status = 'applying'
      WHERE id = ${proposal.id} AND status = 'pending'
      RETURNING id
    `.pipe(
      Effect.mapError(
        (cause) =>
          new AgySwarmConsolidationError({
            code: "storage_error",
            proposalId: proposal.id,
            message: "Failed to claim swarm consolidation proposal.",
            cause,
          }),
      ),
    );
    if (claimed.length === 0) {
      return yield* new AgySwarmConsolidationError({
        code: "invalid_state",
        proposalId: proposal.id,
        message: `Consolidation proposal "${proposal.id}" is no longer pending.`,
      });
    }

    const appliedMemoryKeys = new Set<string>();
    const appliedPlaybookKeys = new Set<string>();
    let pendingTargetsForRollback: Array<AgySwarmConsolidationTarget> | null = null;
    const rollbackClaim = () => {
      if (
        pendingTargetsForRollback !== null &&
        (appliedMemoryKeys.size > 0 || appliedPlaybookKeys.size > 0)
      ) {
        const recoveredProposal: AgySwarmConsolidationProposal = {
          ...proposal,
          status: "pending",
          targets: pendingTargetsForRollback.map((target) => ({
            ...target,
            proposedMemories: target.proposedMemories.map((mem) =>
              appliedMemoryKeys.has(`${target.botId}:${mem.tempId}`)
                ? { ...mem, selected: false }
                : mem,
            ),
            proposedPlaybooks: target.proposedPlaybooks.map((pb) =>
              appliedPlaybookKeys.has(`${target.botId}:${pb.tempId}`)
                ? { ...pb, selected: false }
                : pb,
            ),
          })),
        };
        return deps.db.sql`
          UPDATE agy_swarm_consolidations
          SET status = 'pending',
              proposal_json = ${JSON.stringify(recoveredProposal)}
          WHERE id = ${proposal.id} AND status = 'applying'
        `.pipe(Effect.ignore);
      }
      return deps.db.sql`
        UPDATE agy_swarm_consolidations
        SET status = 'pending'
        WHERE id = ${proposal.id} AND status = 'applying'
      `.pipe(Effect.ignore);
    };

    return yield* Effect.gen(function* () {
      const originalTargetsByBotId = new Map(
        proposal.targets.map((target) => [target.botId, target] as const),
      );

      // Build effective targets list and validate every active bot with selected items before mutating anything.
      const effectiveTargets: AgySwarmConsolidationTarget[] = [];
      const validatedBots = new Map<BotId, BotRecord>();

      if (input.targets !== undefined) {
        if (input.targets.length === 0) {
          return yield* new AgySwarmConsolidationError({
            code: "invalid_target",
            proposalId: proposal.id,
            message: "At least one consolidation target is required.",
          });
        }
        for (const override of input.targets) {
          const hasSelected =
            override.memories.some((m) => m.selected) || override.playbooks.some((p) => p.selected);
          const original = originalTargetsByBotId.get(override.botId);
          let botName = original?.botName ?? String(override.botId);
          if (hasSelected) {
            if (original === undefined) {
              return yield* new AgySwarmConsolidationError({
                code: "invalid_target",
                proposalId: proposal.id,
                message: `Target bot "${override.botId}" is not part of consolidation proposal "${proposal.id}".`,
              });
            }
            const bot = yield* deps.bots.get({ id: override.botId }).pipe(
              Effect.mapError(
                (cause) =>
                  new AgySwarmConsolidationError({
                    code: "storage_error",
                    proposalId: proposal.id,
                    message: `Failed to verify target bot "${override.botId}".`,
                    cause,
                  }),
              ),
            );
            if (bot === null || bot.archivedAt !== null) {
              return yield* new AgySwarmConsolidationError({
                code: "invalid_target",
                proposalId: proposal.id,
                message: `Target bot "${override.botId}" does not exist or is archived.`,
              });
            }
            validatedBots.set(bot.id, bot);
            botName = original?.botName ?? bot.name;
          }
          effectiveTargets.push({
            botId: override.botId,
            botName,
            proposedMemories: [...override.memories],
            proposedPlaybooks: [...override.playbooks],
            artifactPaths: original ? [...original.artifactPaths] : [],
          });
        }
      } else {
        for (const target of proposal.targets) {
          const hasSelected =
            target.proposedMemories.some((m) => m.selected) ||
            target.proposedPlaybooks.some((p) => p.selected);
          if (hasSelected) {
            const bot = yield* deps.bots.get({ id: target.botId }).pipe(
              Effect.mapError(
                (cause) =>
                  new AgySwarmConsolidationError({
                    code: "storage_error",
                    proposalId: proposal.id,
                    message: `Failed to verify target bot "${target.botId}".`,
                    cause,
                  }),
              ),
            );
            if (bot === null || bot.archivedAt !== null) {
              return yield* new AgySwarmConsolidationError({
                code: "invalid_target",
                proposalId: proposal.id,
                message: `Target bot "${target.botId}" does not exist or is archived.`,
              });
            }
            validatedBots.set(bot.id, bot);
          }
          effectiveTargets.push(target);
        }
      }

      pendingTargetsForRollback = effectiveTargets;

      let appliedMemoriesCount = 0;
      let appliedPlaybooksCount = 0;
      const updatedBotIds = new Set<BotId>();

      for (const target of effectiveTargets) {
        for (const mem of target.proposedMemories) {
          if (!mem.selected) continue;
          yield* deps.structuredMemory
            .upsert({
              botId: target.botId,
              category: mem.category,
              title: mem.title,
              content: mem.content,
              pinned: mem.pinned,
              tags: [...mem.tags],
              source: "swarm_distill",
              sourceRef: {
                swarmId: proposal.swarmId,
                runId: proposal.id,
              },
            })
            .pipe(
              Effect.mapError(
                (cause) =>
                  new AgySwarmConsolidationError({
                    code: "storage_error",
                    proposalId: proposal.id,
                    message: `Failed to write consolidated memory "${mem.title}" to bot "${target.botName}".`,
                    cause,
                  }),
              ),
            );
          appliedMemoryKeys.add(`${target.botId}:${mem.tempId}`);
          appliedMemoriesCount += 1;
          updatedBotIds.add(target.botId);
        }

        for (const pb of target.proposedPlaybooks) {
          if (!pb.selected) continue;
          yield* deps.playbookVersions
            .saveVersion({
              botId: target.botId,
              playbookSlug: pb.slug,
              title: pb.title,
              description: pb.description,
              content: pb.content,
              changeNote: truncate(
                `Consolidated from swarm "${proposal.swarmTitle}" (${proposal.id})`,
                500,
              ),
              createdBy: "swarm_distill",
            })
            .pipe(
              Effect.mapError(
                (cause) =>
                  new AgySwarmConsolidationError({
                    code: "storage_error",
                    proposalId: proposal.id,
                    message: `Failed to save consolidated playbook "${pb.slug}" to bot "${target.botName}".`,
                    cause,
                  }),
              ),
            );
          appliedPlaybookKeys.add(`${target.botId}:${pb.tempId}`);
          appliedPlaybooksCount += 1;
          updatedBotIds.add(target.botId);
        }
      }

      const nowIso = DateTime.formatIso(yield* DateTime.now);
      const appliedProposal: AgySwarmConsolidationProposal = {
        ...proposal,
        status: "applied",
        appliedAt: nowIso,
        targets: effectiveTargets,
      };
      yield* saveConsolidationProposal(deps.db, appliedProposal);

      return {
        proposal: appliedProposal,
        appliedMemoriesCount,
        appliedPlaybooksCount,
        updatedBotIds: [...updatedBotIds],
      } satisfies AgySwarmApplyLearningsResult;
    }).pipe(Effect.onError(() => rollbackClaim()));
  }).pipe(
    Effect.ensuring(
      Effect.sync(() => {
        inFlightProposalIds.delete(input.proposalId);
      }),
    ),
  );
});
