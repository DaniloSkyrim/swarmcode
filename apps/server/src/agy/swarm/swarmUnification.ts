import {
  AGY_SWARM_TITLE_MAX_LENGTH,
  type AgyBotEscalateToSwarmInput,
  type AgyBotEscalateToSwarmResult,
  type AgySwarmApplyLearningsInput,
  type AgySwarmApplyLearningsResult,
  type AgySwarmDistillLearningsInput,
  type AgySwarmDistillLearningsResult,
  type AgySwarmKind,
  type AgySwarmMemberName,
  type AgySwarmStrategyMode,
  type BotId,
  type BotRecord,
  CommandId,
  linkOriginIsFenced,
  MessageId,
  type OrchestrationV2ConversationMessage,
  type OrchestrationV2LinkOrigin,
  type ProviderInteractionMode,
  type RuntimeMode,
  type ThreadId,
} from "@t3tools/contracts";
import * as Context from "effect/Context";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";

import { createdOverLink } from "../../bots/BotLinkAccess.ts";
import * as BotService from "../../bots/BotService.ts";
import * as ProjectionStore from "../../orchestration-v2/ProjectionStore.ts";
import * as ThreadLaunchService from "../../orchestration-v2/ThreadLaunchService.ts";
import * as ThreadManagementService from "../../orchestration-v2/ThreadManagementService.ts";
import { forkParked } from "../../serverActivation.ts";
import * as AgyDatabase from "../AgyDatabase.ts";
import * as AgyBotProfileService from "../bots/AgyBotProfileService.ts";
import * as AgyBotStructuredMemoryService from "../bots/AgyBotStructuredMemoryService.ts";
import * as AgyPlaybookVersionService from "../bots/AgyPlaybookVersionService.ts";
import * as AgyNeedsYouService from "../needsYou/AgyNeedsYouService.ts";
import * as AgySwarm from "./AgySwarm.ts";
import {
  applyConsolidationProposal,
  distillConsolidationProposal,
  findLatestPendingConsolidationForSwarm,
  loadConsolidationProposalById,
  saveConsolidationProposal,
} from "./swarmConsolidationCore.ts";
import { buildSwarmStrategyPromptGuidance } from "./swarmModes.ts";

export class AgySwarmUnificationError extends Schema.TaggedError<
  AgySwarmUnificationError,
  { readonly brand: unique symbol }
>()("AgySwarmUnificationError", {
  operation: Schema.String,
  message: Schema.String,
  code: Schema.optional(Schema.Literals(["invalid_request", "capability_denied"])),
  botId: Schema.optional(Schema.String),
  swarmId: Schema.optional(Schema.String),
  cause: Schema.optional(Schema.Defect()),
}) {}

export interface AgySwarmEscalateInternalOptions {
  readonly linkOrigin?: OrchestrationV2LinkOrigin | null | undefined;
  readonly maxRuntimeMode?: RuntimeMode | undefined;
  readonly interactionMode?: ProviderInteractionMode | undefined;
  readonly createdBy?: "user" | "agent" | undefined;
  readonly creationSource?: "server" | "mcp" | undefined;
}

export interface AgySwarmDistillInternalOptions {
  readonly fencingLinkOrigin?: OrchestrationV2LinkOrigin | undefined;
}

const RUNTIME_MODE_RANK: Readonly<Record<RuntimeMode, number>> = {
  "approval-required": 0,
  "auto-accept-edits": 1,
  auto: 2,
  "full-access": 3,
};

function clampRuntimeMode(candidate: RuntimeMode, ceiling: RuntimeMode): RuntimeMode {
  return RUNTIME_MODE_RANK[candidate] <= RUNTIME_MODE_RANK[ceiling] ? candidate : ceiling;
}

function linkOriginRuntimeCeiling(
  origin: OrchestrationV2LinkOrigin | null | undefined,
): RuntimeMode | null {
  if (origin == null || !linkOriginIsFenced(origin)) return null;
  if (origin.access === undefined || origin.access === "read-only") {
    return "approval-required";
  }
  return origin.access;
}

const RESERVED_MEMBER_NAMES = new Set(["coordinator", "all", "user", "system"]);

function deriveRecruitedMemberName(handle: string, usedNames: Set<string>): AgySwarmMemberName {
  let base = handle
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/gu, "-")
    .replace(/^[^a-z0-9]+/gu, "")
    .replace(/-+$/gu, "")
    .slice(0, 20);
  if (base.length === 0 || RESERVED_MEMBER_NAMES.has(base) || base.startsWith("coordinator-")) {
    base = `bot-${base || "member"}`.slice(0, 20);
  }
  let candidate = base;
  let suffix = 2;
  while (usedNames.has(candidate) || RESERVED_MEMBER_NAMES.has(candidate)) {
    const suffixText = `-${suffix}`;
    candidate = `${base.slice(0, Math.max(1, 24 - suffixText.length))}${suffixText}`;
    suffix += 1;
  }
  usedNames.add(candidate);
  return candidate as AgySwarmMemberName;
}

function quoteXmlAttr(value: string): string {
  return `"${value.replaceAll("\\", "\\\\").replaceAll('"', '\\"')}"`;
}

function summarizeConversationMessages(
  messages: ReadonlyArray<OrchestrationV2ConversationMessage>,
  limit: number,
): ReadonlyArray<{ readonly role: string; readonly text: string }> {
  if (limit <= 0 || messages.length === 0) return [];
  const sorted = [...messages]
    .filter((msg) => msg.text.trim().length > 0)
    .sort(
      (left, right) =>
        DateTime.toEpochMillis(left.createdAt) - DateTime.toEpochMillis(right.createdAt),
    );
  return sorted.slice(-limit).map((msg) => ({
    role: msg.role,
    text: msg.text.trim().slice(0, 1_500),
  }));
}

export class AgySwarmUnificationService extends Context.Service<
  AgySwarmUnificationService,
  {
    readonly escalateBotToSwarm: (
      input: AgyBotEscalateToSwarmInput,
      options?: AgySwarmEscalateInternalOptions,
    ) => Effect.Effect<AgyBotEscalateToSwarmResult, AgySwarmUnificationError>;
    readonly distillLearnings: (
      input: AgySwarmDistillLearningsInput,
      options?: AgySwarmDistillInternalOptions,
    ) => Effect.Effect<AgySwarmDistillLearningsResult, AgySwarmUnificationError>;
    readonly applyLearnings: (
      input: AgySwarmApplyLearningsInput,
    ) => Effect.Effect<AgySwarmApplyLearningsResult, AgySwarmUnificationError>;
  }
>()("t3/agy/swarm/swarmUnification/AgySwarmUnificationService") {}

const make = Effect.gen(function* () {
  const db = yield* AgyDatabase.AgyDatabase;
  const bots = yield* BotService.BotService;
  const profiles = yield* AgyBotProfileService.AgyBotProfileService;
  const structuredMemory = yield* AgyBotStructuredMemoryService.AgyBotStructuredMemoryService;
  const playbookVersions = yield* AgyPlaybookVersionService.AgyPlaybookVersionService;
  const threads = yield* ThreadManagementService.ThreadManagementService;
  const launches = yield* ThreadLaunchService.ThreadLaunchService;
  const projections = yield* ProjectionStore.ProjectionStoreV2;
  const swarm = yield* AgySwarm.AgySwarm;
  const needsYouOpt = yield* Effect.serviceOption(AgyNeedsYouService.AgyNeedsYouService);
  const random = yield* SecureRandom.SecureRandom;
  const nextUuid = () => random.uuidV4().pipe(Effect.orDie);

  const findOpenNeedsYouForConsolidation = Effect.fn(
    "AgySwarmUnificationService.findOpenNeedsYouForConsolidation",
  )(function* (consolidationId: string) {
    if (Option.isNone(needsYouOpt)) return null;
    const items = yield* needsYouOpt.value
      .listItems({ includeHistory: false })
      .pipe(Effect.orElseSucceed(() => []));
    return (
      items.find(
        (item) =>
          item.kind === "deliverable_review" &&
          item.deliverableRef?.consolidationId === consolidationId,
      ) ?? null
    );
  });

  const upsertConsolidationNeedsYouCard = Effect.fn(
    "AgySwarmUnificationService.upsertConsolidationNeedsYouCard",
  )(function* (input: {
    readonly proposalId: string;
    readonly swarmId: string;
    readonly swarmTitle: string;
    readonly coordinatorThreadId: ThreadId;
    readonly primaryBotId: BotId | null;
    readonly targetCount: number;
    readonly memoryCount: number;
    readonly playbookCount: number;
    readonly artifactPaths: ReadonlyArray<string>;
  }) {
    if (Option.isNone(needsYouOpt)) return null;
    const existing = yield* findOpenNeedsYouForConsolidation(input.proposalId);
    const card = yield* needsYouOpt.value
      .upsertItem({
        ...(existing !== null ? { id: existing.id } : {}),
        kind: "deliverable_review",
        source: "swarm",
        priority: "normal",
        status: "open",
        botId: input.primaryBotId,
        swarmId: input.swarmId,
        threadId: input.coordinatorThreadId,
        title: `Review learnings from "${input.swarmTitle}"`.slice(0, 240),
        summary: `Distilled ${input.memoryCount} memory entry${input.memoryCount === 1 ? "" : " entries"} and ${input.playbookCount} playbook${input.playbookCount === 1 ? "" : "s"} for ${input.targetCount} persistent bot${input.targetCount === 1 ? "" : "s"}.`,
        deliverableRef: {
          consolidationId: input.proposalId,
          artifactPaths: [...input.artifactPaths].slice(0, 50),
        },
        quickActions: [
          {
            id: "apply",
            label: "Apply learnings",
            actionType: "apply_learnings",
            style: "primary",
          },
          {
            id: "dismiss",
            label: "Dismiss",
            actionType: "dismiss",
            style: "secondary",
          },
        ],
      })
      .pipe(Effect.orElseSucceed(() => null));
    return card?.id ?? existing?.id ?? null;
  });

  const escalateBotToSwarm: AgySwarmUnificationService["Service"]["escalateBotToSwarm"] = Effect.fn(
    "AgySwarmUnificationService.escalateBotToSwarm",
  )(function* (input, options) {
    const bot = yield* bots.get({ id: input.botId }).pipe(
      Effect.mapError(
        (cause) =>
          new AgySwarmUnificationError({
            operation: "escalateBotToSwarm",
            botId: input.botId,
            message: "Failed to load source bot.",
            cause,
          }),
      ),
    );
    if (bot === null || bot.archivedAt !== null) {
      return yield* new AgySwarmUnificationError({
        operation: "escalateBotToSwarm",
        botId: input.botId,
        message: "Source bot does not exist or is archived.",
      });
    }

    const sourceThread = yield* threads.getThreadShell(input.sourceThreadId).pipe(
      Effect.mapError(
        (cause) =>
          new AgySwarmUnificationError({
            operation: "escalateBotToSwarm",
            botId: bot.id,
            message: "Failed to load source thread.",
            cause,
          }),
      ),
    );
    if (sourceThread === null || sourceThread.deletedAt !== null) {
      return yield* new AgySwarmUnificationError({
        operation: "escalateBotToSwarm",
        botId: bot.id,
        message: `Source thread "${input.sourceThreadId}" was not found.`,
      });
    }

    const effectiveLinkOrigin: OrchestrationV2LinkOrigin | null =
      options?.linkOrigin != null && linkOriginIsFenced(options.linkOrigin)
        ? options.linkOrigin
        : sourceThread.linkOrigin != null && linkOriginIsFenced(sourceThread.linkOrigin)
          ? sourceThread.linkOrigin
          : (options?.linkOrigin ?? sourceThread.linkOrigin ?? null);
    const fencedOrigin =
      effectiveLinkOrigin !== null && linkOriginIsFenced(effectiveLinkOrigin)
        ? effectiveLinkOrigin
        : null;
    if (fencedOrigin !== null && !createdOverLink(bot, fencedOrigin)) {
      return yield* new AgySwarmUnificationError({
        operation: "escalateBotToSwarm",
        code: "capability_denied",
        botId: bot.id,
        message: `Linked caller cannot escalate "@${bot.handle}", a bot that link did not create.`,
      });
    }

    // Validate recruited bots upfront before launching any threads.
    const uniqueRecruitIds = [...new Set(input.recruitBotIds ?? [])].filter((id) => id !== bot.id);
    const recruitBots: BotRecord[] = [];
    for (const recruitId of uniqueRecruitIds) {
      const candidate = yield* bots.get({ id: recruitId }).pipe(
        Effect.mapError(
          (cause) =>
            new AgySwarmUnificationError({
              operation: "escalateBotToSwarm",
              botId: recruitId,
              message: `Failed to load recruited bot "${recruitId}".`,
              cause,
            }),
        ),
      );
      if (candidate === null || candidate.archivedAt !== null) {
        return yield* new AgySwarmUnificationError({
          operation: "escalateBotToSwarm",
          botId: recruitId,
          message: `Recruited bot "${recruitId}" does not exist or is archived.`,
        });
      }
      if (fencedOrigin !== null && !createdOverLink(candidate, fencedOrigin)) {
        return yield* new AgySwarmUnificationError({
          operation: "escalateBotToSwarm",
          code: "capability_denied",
          botId: recruitId,
          message: `Linked caller cannot recruit "@${candidate.handle}", a bot that link did not create.`,
        });
      }
      recruitBots.push(candidate);
    }

    // Inherit recent conversation messages.
    const messageLimit = Math.min(Math.max(input.inheritRecentMessages ?? 10, 0), 50);
    const threadRecords =
      messageLimit > 0
        ? yield* projections.getThreadRecords(sourceThread.id, ["messages"]).pipe(
            Effect.orElseSucceed(() => ({
              messages: [] as OrchestrationV2ConversationMessage[],
            })),
          )
        : { messages: [] as OrchestrationV2ConversationMessage[] };
    const recentMessages = summarizeConversationMessages(threadRecords.messages, messageLimit);

    // Inherit structured memory (pinned first, then top recent facts/preferences/project_context).
    const inheritedMemories =
      input.inheritMemory === false
        ? []
        : (yield* structuredMemory
            .query({ botId: bot.id, limit: 30, includeArchived: false })
            .pipe(Effect.orElseSucceed(() => ({ entries: [], total: 0, hasMore: false })))).entries;

    const profile = yield* profiles.getProfile(bot.id).pipe(Effect.orElseSucceed(() => null));

    const strategy: AgySwarmStrategyMode = input.strategy ?? "coordinator_specialists";
    const kind: AgySwarmKind = input.kind ?? "swarm";
    const projectId = input.projectId ?? sourceThread.projectId;
    const rawTitle =
      input.title?.trim() || `${bot.name}: ${sourceThread.title || "Swarm Escalation"}`;
    const title = rawTitle.slice(0, AGY_SWARM_TITLE_MAX_LENGTH).trim() || `${bot.name} Swarm`;
    const latestUserMsg = [...recentMessages].reverse().find((msg) => msg.role === "user")?.text;
    const goal =
      input.goal?.trim() ||
      latestUserMsg?.slice(0, 600) ||
      `Continue and scale work escalated from @${bot.handle} (${sourceThread.title}).`;

    const modelSelection = bot.preferredModelSelection ?? sourceThread.modelSelection;
    const requiresTurnApproval =
      profile !== null &&
      (profile.autonomyPolicy.level === "supervised" ||
        profile.autonomyPolicy.requireApprovalFor.includes("shell") ||
        profile.autonomyPolicy.requireApprovalFor.includes("git_push"));
    let runtimeMode: RuntimeMode = requiresTurnApproval
      ? "approval-required"
      : (bot.defaultRuntimeMode ?? sourceThread.runtimeMode);
    if (options?.maxRuntimeMode !== undefined) {
      runtimeMode = clampRuntimeMode(runtimeMode, options.maxRuntimeMode);
    }
    const linkCeiling = linkOriginRuntimeCeiling(effectiveLinkOrigin);
    if (linkCeiling !== null) {
      runtimeMode = clampRuntimeMode(runtimeMode, linkCeiling);
    }
    const interactionMode: ProviderInteractionMode = options?.interactionMode ?? "default";
    const createdBy = options?.createdBy ?? "user";
    const creationSource = options?.creationSource ?? "server";

    const launchCommandId = CommandId.make(`agy-escalate:${yield* nextUuid()}`);
    const launched = yield* launches
      .launch({
        commandId: launchCommandId,
        projectId,
        title,
        titleRenamed: true,
        modelSelection,
        runtimeMode,
        interactionMode,
        ...(effectiveLinkOrigin !== null ? { linkOrigin: effectiveLinkOrigin } : {}),
        workspaceStrategy:
          sourceThread.worktreePath !== null
            ? {
                type: "existing_worktree",
                worktreePath: sourceThread.worktreePath,
                ...(sourceThread.branch !== null ? { branch: sourceThread.branch } : {}),
              }
            : { type: "root" },
        createdBy,
        creationSource,
      })
      .pipe(
        Effect.mapError(
          (cause) =>
            new AgySwarmUnificationError({
              operation: "escalateBotToSwarm",
              botId: bot.id,
              message: `Failed to create swarm coordinator thread: ${cause.message}`,
              cause,
            }),
        ),
      );
    const coordinatorThreadId = launched.threadId;

    if (swarm.initializeEscalatedSwarm === undefined) {
      return yield* new AgySwarmUnificationError({
        operation: "escalateBotToSwarm",
        botId: bot.id,
        message: "Swarm runtime does not support escalation initialization.",
      });
    }

    const initialized = yield* swarm
      .initializeEscalatedSwarm({
        coordinatorThreadId,
        title,
        kind,
        strategy,
        originBotId: bot.id,
        originThreadId: sourceThread.id,
        goal,
        ...(profile?.budget ? { budgets: { swarm: profile.budget } } : {}),
      })
      .pipe(
        Effect.mapError(
          (cause) =>
            new AgySwarmUnificationError({
              operation: "escalateBotToSwarm",
              botId: bot.id,
              message: `Failed to initialize escalated swarm: ${cause.message}`,
              cause,
            }),
        ),
      );

    // Recruit requested persistent bots into the new swarm.
    const recruitedMembers: AgySwarmMemberName[] = [];
    if (recruitBots.length > 0) {
      const usedNames = new Set<string>(["coordinator"]);
      const workerWorkspace = input.workspace ?? "inherit";
      const workerSpecs = recruitBots.map((recruitBot) => {
        const memberName = deriveRecruitedMemberName(recruitBot.handle, usedNames);
        recruitedMembers.push(memberName);
        return {
          name: memberName,
          botId: recruitBot.id,
          workspace: workerWorkspace,
          brief: [
            `You were recruited as persistent bot @${recruitBot.handle} (${recruitBot.name}) into escalated swarm "${title}".`,
            `Goal: ${goal}`,
            "Coordinate via post_message and read_board, and wait for or act on coordinator assignments.",
          ].join("\n\n"),
        };
      });
      yield* swarm
        .add(coordinatorThreadId, {
          workers: workerSpecs,
          title,
          kind,
          strategy,
        })
        .pipe(
          Effect.mapError(
            (cause) =>
              new AgySwarmUnificationError({
                operation: "escalateBotToSwarm",
                botId: bot.id,
                swarmId: initialized.swarmId,
                message: `Swarm created, but failed to recruit persistent bots: ${cause.message}`,
                cause,
              }),
          ),
        );
    }

    // Build seeded coordinator prompt so zero re-explaining is required.
    const constraintLines: string[] = [];
    if (profile !== null) {
      constraintLines.push(`- Autonomy level: ${profile.autonomyPolicy.level}`);
      if (profile.autonomyPolicy.requireApprovalFor.length > 0) {
        constraintLines.push(
          `- Approval gates: ${profile.autonomyPolicy.requireApprovalFor.join(", ")}`,
        );
      }
      if (profile.fallbackModelChain.length > 0) {
        constraintLines.push(
          `- Fallback model chain: ${profile.fallbackModelChain.map((e) => `${e.selection.instanceId}/${e.selection.model}`).join(" -> ")}`,
        );
      }
      if (profile.budget.maxTokensPerRun !== null || profile.budget.maxDailySpendUsd !== null) {
        constraintLines.push(
          `- Operational budget: maxTokensPerRun=${profile.budget.maxTokensPerRun ?? "unlimited"}, maxDailySpendUsd=${profile.budget.maxDailySpendUsd ?? "unlimited"}, onExceed=${profile.budget.onExceed}`,
        );
      }
    }

    const memorySection =
      inheritedMemories.length === 0
        ? ""
        : [
            "## Inherited Bot Structured Memory",
            ...inheritedMemories.map(
              (entry) =>
                `- [${entry.category}${entry.pinned ? ", pinned" : ""}] **${entry.title}**: ${entry.content.slice(0, 600)}`,
            ),
          ].join("\n");

    const transcriptSection =
      recentMessages.length === 0
        ? ""
        : [
            "## Inherited Recent Conversation",
            ...recentMessages.map((msg) => `- **${msg.role}**: ${msg.text}`),
          ].join("\n");

    const recruitedSection =
      recruitedMembers.length === 0
        ? ""
        : `## Recruited Persistent Bots\nAlready recruited onto the board: ${recruitedMembers.map((name) => `@${name}`).join(", ")}.`;

    const coordinatorPrompt = [
      `<escalated_from_bot botId=${quoteXmlAttr(bot.id)} handle=${quoteXmlAttr(bot.handle)} sourceThreadId=${quoteXmlAttr(sourceThread.id)} swarmId=${quoteXmlAttr(initialized.swarmId)}>`,
      `This swarm was escalated from persistent bot **${bot.name}** (@${bot.handle}). You are the swarm coordinator inheriting its context, memory, and constraints; do not ask the user to re-explain.`,
      `## Goal\n${goal}`,
      ...(constraintLines.length > 0
        ? [`## Inherited Constraints\n${constraintLines.join("\n")}`]
        : []),
      ...(memorySection.length > 0 ? [memorySection] : []),
      ...(transcriptSection.length > 0 ? [transcriptSection] : []),
      ...(recruitedSection.length > 0 ? [recruitedSection] : []),
      buildSwarmStrategyPromptGuidance(strategy),
      "</escalated_from_bot>",
    ].join("\n\n");

    const msgCommandId = CommandId.make(`agy-escalate-msg:${yield* nextUuid()}`);
    yield* threads
      .sendToThread({
        projectId,
        commandId: msgCommandId,
        messageId: MessageId.make(msgCommandId),
        threadId: coordinatorThreadId,
        text: coordinatorPrompt,
        attachments: [],
        mode: "queue",
        createdBy,
        creationSource,
      })
      .pipe(
        Effect.mapError(
          (cause) =>
            new AgySwarmUnificationError({
              operation: "escalateBotToSwarm",
              botId: bot.id,
              swarmId: initialized.swarmId,
              message: `Failed to start escalated swarm coordinator turn: ${cause.message}`,
              cause,
            }),
        ),
      );

    return {
      swarmId: initialized.swarmId,
      coordinatorThreadId,
      title: initialized.title,
      strategy,
      kind,
      recruitedMembers,
      inheritedMemoryCount: inheritedMemories.length,
      inheritedMessageCount: recentMessages.length,
    } satisfies AgyBotEscalateToSwarmResult;
  });

  const distillLearnings: AgySwarmUnificationService["Service"]["distillLearnings"] = Effect.fn(
    "AgySwarmUnificationService.distillLearnings",
  )(function* (input, options) {
    if (swarm.getStoredSwarmForConsolidation === undefined) {
      return yield* new AgySwarmUnificationError({
        operation: "distillLearnings",
        message: "Swarm runtime does not expose consolidation state.",
      });
    }
    const storedSwarm = yield* swarm.getStoredSwarmForConsolidation(input.threadId);
    if (storedSwarm === null) {
      return yield* new AgySwarmUnificationError({
        operation: "distillLearnings",
        message: `No swarm found for thread "${input.threadId}".`,
      });
    }

    const fencingOrigin =
      options?.fencingLinkOrigin !== undefined && linkOriginIsFenced(options.fencingLinkOrigin)
        ? options.fencingLinkOrigin
        : undefined;

    const assertBotsWithinFencingLink = Effect.fnUntraced(function* (botIds: Iterable<BotId>) {
      if (fencingOrigin === undefined) return;
      const checked = new Set<BotId>();
      for (const botId of botIds) {
        if (checked.has(botId)) continue;
        checked.add(botId);
        const bot = yield* bots.get({ id: botId }).pipe(
          Effect.mapError(
            (cause) =>
              new AgySwarmUnificationError({
                operation: "distillLearnings",
                swarmId: storedSwarm.id,
                botId,
                message: `Failed to verify target bot "${botId}" against link fence.`,
                cause,
              }),
          ),
        );
        if (bot !== null && !createdOverLink(bot, fencingOrigin)) {
          return yield* new AgySwarmUnificationError({
            operation: "distillLearnings",
            code: "capability_denied",
            swarmId: storedSwarm.id,
            botId,
            message: `Linked caller cannot consolidate learnings to "@${bot.handle}", a bot that link did not create.`,
          });
        }
      }
    });

    const swarmParticipantBotIds = new Set<BotId>();
    if (storedSwarm.originBotId !== null) swarmParticipantBotIds.add(storedSwarm.originBotId);
    for (const member of storedSwarm.members) {
      if (member.botId !== null) swarmParticipantBotIds.add(member.botId);
    }
    for (const explicitId of input.targetBotIds ?? []) {
      swarmParticipantBotIds.add(explicitId);
    }
    yield* assertBotsWithinFencingLink(swarmParticipantBotIds);

    if (input.proposalId !== undefined) {
      const loaded = yield* loadConsolidationProposalById(db, input.proposalId).pipe(
        Effect.mapError(
          (cause) =>
            new AgySwarmUnificationError({
              operation: "distillLearnings",
              swarmId: storedSwarm.id,
              message: cause.message,
              cause,
            }),
        ),
      );
      if (loaded === null) {
        return yield* new AgySwarmUnificationError({
          operation: "distillLearnings",
          swarmId: storedSwarm.id,
          message: `Consolidation proposal "${input.proposalId}" was not found.`,
        });
      }
      if (loaded.proposal.swarmId !== storedSwarm.id) {
        return yield* new AgySwarmUnificationError({
          operation: "distillLearnings",
          swarmId: storedSwarm.id,
          message: `Consolidation proposal "${input.proposalId}" does not belong to this swarm.`,
        });
      }
      yield* assertBotsWithinFencingLink(loaded.proposal.targets.map((target) => target.botId));
      const existingCard = yield* findOpenNeedsYouForConsolidation(loaded.proposal.id);
      return {
        proposal: loaded.proposal,
        needsYouItemId: existingCard?.id ?? null,
        reused: true,
      } satisfies AgySwarmDistillLearningsResult;
    }

    if (input.forceRegenerate !== true) {
      const pending = yield* findLatestPendingConsolidationForSwarm(db, storedSwarm.id).pipe(
        Effect.mapError(
          (cause) =>
            new AgySwarmUnificationError({
              operation: "distillLearnings",
              swarmId: storedSwarm.id,
              message: cause.message,
              cause,
            }),
        ),
      );
      if (pending !== null) {
        yield* assertBotsWithinFencingLink(pending.targets.map((target) => target.botId));
        let needsYouItemId: string | null =
          (yield* findOpenNeedsYouForConsolidation(pending.id))?.id ?? null;
        if (needsYouItemId === null && input.createNeedsYouCard !== false) {
          const memoryCount = pending.targets.reduce(
            (sum, target) => sum + target.proposedMemories.length,
            0,
          );
          const playbookCount = pending.targets.reduce(
            (sum, target) => sum + target.proposedPlaybooks.length,
            0,
          );
          const artifactPaths = [
            ...new Set(pending.targets.flatMap((target) => target.artifactPaths)),
          ];
          needsYouItemId = yield* upsertConsolidationNeedsYouCard({
            proposalId: pending.id,
            swarmId: storedSwarm.id,
            swarmTitle: storedSwarm.title,
            coordinatorThreadId: storedSwarm.coordinatorThreadId,
            primaryBotId: storedSwarm.originBotId ?? pending.targets[0]?.botId ?? null,
            targetCount: pending.targets.length,
            memoryCount,
            playbookCount,
            artifactPaths,
          });
        }
        return {
          proposal: pending,
          needsYouItemId,
          reused: true,
        } satisfies AgySwarmDistillLearningsResult;
      }
    }

    // Collect participating persistent bots + originBotId + explicit targetBotIds.
    const explicitTargetSet = new Set<BotId>(input.targetBotIds ?? []);
    const candidateBotIds = new Set<BotId>();
    if (storedSwarm.originBotId !== null) candidateBotIds.add(storedSwarm.originBotId);
    for (const member of storedSwarm.members) {
      if (member.botId !== null) candidateBotIds.add(member.botId);
    }
    for (const explicitId of explicitTargetSet) {
      candidateBotIds.add(explicitId);
    }

    const targetBots: BotRecord[] = [];
    for (const botId of candidateBotIds) {
      const bot = yield* bots.get({ id: botId }).pipe(Effect.orElseSucceed(() => null));
      if (bot === null || bot.archivedAt !== null) {
        if (explicitTargetSet.has(botId)) {
          return yield* new AgySwarmUnificationError({
            operation: "distillLearnings",
            swarmId: storedSwarm.id,
            botId,
            message: `Requested target bot "${botId}" does not exist or is archived.`,
          });
        }
        continue;
      }
      targetBots.push(bot);
    }

    if (targetBots.length === 0) {
      return yield* new AgySwarmUnificationError({
        operation: "distillLearnings",
        swarmId: storedSwarm.id,
        message:
          "No persistent bots participated in this swarm; specify targetBotIds to consolidate learnings.",
      });
    }

    const proposalId = `cons-${yield* nextUuid()}`;
    const generatedAt = DateTime.formatIso(yield* DateTime.now);
    const proposal = distillConsolidationProposal({
      proposalId,
      generatedAt,
      swarm: storedSwarm,
      targetBots,
    });

    yield* saveConsolidationProposal(db, proposal).pipe(
      Effect.mapError(
        (cause) =>
          new AgySwarmUnificationError({
            operation: "distillLearnings",
            swarmId: storedSwarm.id,
            message: cause.message,
            cause,
          }),
      ),
    );

    if (swarm.setConsolidationState !== undefined) {
      yield* swarm
        .setConsolidationState(storedSwarm.coordinatorThreadId, {
          pendingConsolidationId: proposal.id,
          latestConsolidationId: proposal.id,
        })
        .pipe(Effect.ignore);
    }

    const memoryCount = proposal.targets.reduce(
      (sum, target) => sum + target.proposedMemories.length,
      0,
    );
    const playbookCount = proposal.targets.reduce(
      (sum, target) => sum + target.proposedPlaybooks.length,
      0,
    );
    const artifactPaths = [...new Set(proposal.targets.flatMap((target) => target.artifactPaths))];

    const needsYouItemId =
      input.createNeedsYouCard === false
        ? null
        : yield* upsertConsolidationNeedsYouCard({
            proposalId: proposal.id,
            swarmId: storedSwarm.id,
            swarmTitle: storedSwarm.title,
            coordinatorThreadId: storedSwarm.coordinatorThreadId,
            primaryBotId: storedSwarm.originBotId ?? targetBots[0]?.id ?? null,
            targetCount: proposal.targets.length,
            memoryCount,
            playbookCount,
            artifactPaths,
          });

    return {
      proposal,
      needsYouItemId,
      reused: false,
    } satisfies AgySwarmDistillLearningsResult;
  });

  const applyLearnings: AgySwarmUnificationService["Service"]["applyLearnings"] = Effect.fn(
    "AgySwarmUnificationService.applyLearnings",
  )(function* (input) {
    let expectedSwarmId: string | undefined;
    if (input.threadId !== undefined && swarm.getStoredSwarmForConsolidation !== undefined) {
      const storedSwarm = yield* swarm.getStoredSwarmForConsolidation(input.threadId);
      if (storedSwarm === null) {
        return yield* new AgySwarmUnificationError({
          operation: "applyLearnings",
          message: `No swarm found for thread "${input.threadId}".`,
        });
      }
      expectedSwarmId = storedSwarm.id;
    }

    const result = yield* applyConsolidationProposal(
      { db, bots, structuredMemory, playbookVersions },
      {
        proposalId: input.proposalId,
        expectedSwarmId,
        targets: input.targets,
        dismiss: input.dismiss,
      },
    ).pipe(
      Effect.mapError(
        (cause) =>
          new AgySwarmUnificationError({
            operation: "applyLearnings",
            message: cause.message,
            cause,
          }),
      ),
    );

    if (swarm.setConsolidationStateBySwarmId !== undefined) {
      yield* swarm
        .setConsolidationStateBySwarmId(result.proposal.swarmId, {
          pendingConsolidationId: null,
          latestConsolidationId: result.proposal.id,
        })
        .pipe(Effect.ignore);
    }

    if (Option.isSome(needsYouOpt)) {
      const openCard = yield* findOpenNeedsYouForConsolidation(result.proposal.id);
      if (openCard !== null) {
        if (input.dismiss === true) {
          yield* needsYouOpt.value.dismiss({ itemId: openCard.id }).pipe(Effect.ignore);
        } else if (needsYouOpt.value.markItemResolved !== undefined) {
          yield* needsYouOpt.value.markItemResolved(openCard.id).pipe(Effect.ignore);
        } else {
          yield* needsYouOpt.value.dismiss({ itemId: openCard.id }).pipe(Effect.ignore);
        }
      }
    }

    return result;
  });

  // Automatically distill pending consolidation proposals when a swarm with persistent bots finishes.
  if (swarm.subscribeSwarmCompleted !== undefined) {
    const subscription = yield* swarm.subscribeSwarmCompleted;
    yield* forkParked(
      Stream.fromSubscription(subscription).pipe(
        Stream.runForEach((completed) =>
          Effect.gen(function* () {
            if (completed.originBotId === null && completed.participantBotIds.length === 0) {
              return;
            }
            yield* distillLearnings({
              threadId: completed.coordinatorThreadId,
              createNeedsYouCard: true,
            }).pipe(Effect.ignore);
          }),
        ),
        Effect.ignoreCause,
      ),
    );
  }

  return AgySwarmUnificationService.of({
    escalateBotToSwarm,
    distillLearnings,
    applyLearnings,
  });
});

export const layer = Layer.effect(AgySwarmUnificationService, make);
