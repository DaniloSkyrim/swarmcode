import type {
  AgyAuthHandoffReason,
  AgyNeedsYouItem,
  AgyNeedsYouKind,
  AgyNeedsYouPriority,
  AgyNeedsYouQuickAction,
  AgyNeedsYouQuickActionType,
  AgyNeedsYouResolveInput,
  AgyNeedsYouSource,
  AgyNeedsYouStatus,
  EnvironmentId,
  PreviewTabId,
  ThreadId,
} from "@t3tools/contracts";
import { msg, type Msg } from "gt-i18n";

import type { AgyNeedsYouFilterTab } from "../../../state/agyNeedsYou.ts";
import type { BotTone } from "../bots/bots.logic.ts";

export const NEEDS_YOU_TAB_LABELS: Record<AgyNeedsYouFilterTab, string | Msg> = {
  all: msg({ context: "Needs You filter" })`All`,
  approval: msg({ context: "Needs You filter" })`Approvals`,
  question: msg({ context: "Needs You filter" })`Questions`,
  auth_handoff: msg({ context: "Needs You filter" })`Auth Handoffs`,
  failure_alert: msg({ context: "Needs You filter" })`Failures`,
  deliverable_review: msg({ context: "Needs You filter" })`Deliverables`,
  bot: msg({ context: "Needs You filter" })`Bots`,
  swarm: msg({ context: "Needs You filter" })`Swarms`,
  snoozed: msg({ context: "Needs You filter" })`Snoozed`,
  history: msg({ context: "Needs You filter" })`History`,
};

export const NEEDS_YOU_KIND_LABELS: Record<AgyNeedsYouKind, string | Msg> = {
  approval: msg({ context: "Needs You kind" })`Approval`,
  question: msg({ context: "Needs You kind" })`Question`,
  auth_handoff: msg({ context: "Needs You kind" })`Auth handoff`,
  failure_alert: msg({ context: "Needs You kind" })`Failure`,
  deliverable_review: msg({ context: "Needs You kind" })`Deliverable`,
};

export const NEEDS_YOU_PRIORITY_LABELS: Record<AgyNeedsYouPriority, string | Msg> = {
  critical: msg({ context: "Needs You priority" })`Critical`,
  high: msg({ context: "Needs You priority" })`High`,
  normal: msg({ context: "Needs You priority" })`Normal`,
};

export const NEEDS_YOU_SOURCE_LABELS: Record<AgyNeedsYouSource, string | Msg> = {
  bot: msg({ context: "Needs You source" })`Bot`,
  swarm: msg({ context: "Needs You source" })`Swarm`,
  space: msg({ context: "Needs You source" })`Space`,
};

export const NEEDS_YOU_STATUS_LABELS: Record<AgyNeedsYouStatus, string | Msg> = {
  open: msg({ context: "Needs You status" })`Open`,
  snoozed: msg({ context: "Needs You status" })`Snoozed`,
  resolved: msg({ context: "Needs You status" })`Resolved`,
  dismissed: msg({ context: "Needs You status" })`Dismissed`,
};

export const AUTH_HANDOFF_REASON_LABELS: Record<AgyAuthHandoffReason, string | Msg> = {
  login: msg({ context: "Auth handoff reason" })`Login`,
  "2fa": msg({ context: "Auth handoff reason" })`2FA`,
  captcha: msg({ context: "Auth handoff reason" })`CAPTCHA`,
  oauth: msg({ context: "Auth handoff reason" })`OAuth`,
  manual_step: msg({ context: "Auth handoff reason" })`Manual step`,
};

export const SNOOZE_PRESETS: ReadonlyArray<{
  readonly minutes: number;
  readonly label: string | Msg;
}> = [
  { minutes: 15, label: msg("15 minutes") },
  { minutes: 60, label: msg("1 hour") },
  { minutes: 240, label: msg("4 hours") },
  { minutes: 1_440, label: msg("Tomorrow (24h)") },
];

export function needsYouPriorityTone(priority: AgyNeedsYouPriority): BotTone {
  switch (priority) {
    case "critical":
      return "danger";
    case "high":
      return "warning";
    case "normal":
      return "muted";
  }
}

export function needsYouKindTone(kind: AgyNeedsYouKind): BotTone {
  switch (kind) {
    case "approval":
      return "working";
    case "question":
      return "merged";
    case "auth_handoff":
      return "warning";
    case "failure_alert":
      return "danger";
    case "deliverable_review":
      return "done";
  }
}

export function toSafeExternalHttpUrl(rawUrl: string | null | undefined): string | null {
  if (!rawUrl) return null;
  const trimmed = rawUrl.trim();
  if (trimmed.length === 0) return null;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol === "http:" || parsed.protocol === "https:") {
      return parsed.toString();
    }
    return null;
  } catch {
    return null;
  }
}

export function formatExpiryCountdown(
  expiresAt: string | null | undefined,
  nowMs = Date.now(),
): string | null {
  if (!expiresAt) return null;
  const parsed = Date.parse(expiresAt);
  if (!Number.isFinite(parsed)) return null;
  const remainingMs = parsed - nowMs;
  if (remainingMs <= 0) return "0m";
  const totalMinutes = Math.max(1, Math.ceil(remainingMs / 60_000));
  if (totalMinutes < 60) return `${totalMinutes}m`;
  const hours = Math.floor(totalMinutes / 60);
  const minutes = totalMinutes % 60;
  return minutes > 0 ? `${hours}h ${minutes}m` : `${hours}h`;
}

export interface AuthHandoffBrowserTarget {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId | null;
  readonly previewTabId: string | null;
  readonly safeExternalUrl: string | null;
  readonly canStreamLive: boolean;
  readonly isStandaloneTab: boolean;
}

/**
 * Resolves the live browser preview target for an Auth Handoff card.
 * Supports BOTH thread-backed tabs (`threadId !== null`) AND standalone server browser tabs
 * (`threadId === null` with `previewTabId !== null`) via Nitro's extended PreviewStream.
 */
export function resolveAuthHandoffBrowserTarget(input: {
  readonly environmentId: EnvironmentId;
  readonly item: Pick<AgyNeedsYouItem, "threadId" | "authHandoff">;
  readonly overridePreviewTabId?: PreviewTabId | string | null | undefined;
}): AuthHandoffBrowserTarget {
  const rawOverride =
    typeof input.overridePreviewTabId === "string" ? input.overridePreviewTabId.trim() : "";
  const rawHandoffTab =
    typeof input.item.authHandoff?.previewTabId === "string"
      ? input.item.authHandoff.previewTabId.trim()
      : "";
  const previewTabId =
    rawOverride.length > 0 ? rawOverride : rawHandoffTab.length > 0 ? rawHandoffTab : null;
  const threadId = input.item.threadId ?? null;
  return {
    environmentId: input.environmentId,
    threadId,
    previewTabId,
    safeExternalUrl: toSafeExternalHttpUrl(input.item.authHandoff?.url),
    canStreamLive: previewTabId !== null,
    isStandaloneTab: previewTabId !== null && threadId === null,
  };
}

export interface BuildResolveInputExtra {
  readonly answerText?: string;
  readonly selectedOptionId?: string;
  readonly instruction?: string;
  readonly feedback?: string;
  readonly handoffNote?: string;
  readonly payload?: Readonly<Record<string, unknown>>;
}

export function buildNeedsYouResolveInput(
  item: Pick<AgyNeedsYouItem, "id" | "requestId" | "questionId">,
  actionType: AgyNeedsYouQuickActionType,
  extra: BuildResolveInputExtra = {},
): AgyNeedsYouResolveInput {
  const trimmedNote = extra.handoffNote?.trim();
  const trimmedFeedback = extra.feedback?.trim();
  const trimmedInstruction = extra.instruction?.trim();
  const trimmedAnswer = extra.answerText?.trim();

  switch (actionType) {
    case "approve":
      return {
        itemId: item.id,
        actionType,
        decision: "accept",
        ...(trimmedFeedback ? { feedback: trimmedFeedback } : {}),
        ...(extra.payload ? { payload: extra.payload } : {}),
      };
    case "approve_session":
      return {
        itemId: item.id,
        actionType,
        decision: "acceptForSession",
        ...(extra.payload ? { payload: extra.payload } : {}),
      };
    case "deny":
      return {
        itemId: item.id,
        actionType,
        decision: "decline",
        ...(trimmedFeedback ? { feedback: trimmedFeedback } : {}),
        ...(extra.payload ? { payload: extra.payload } : {}),
      };
    case "answer": {
      const answerKey = item.questionId?.trim() || item.requestId?.trim() || "answer";
      const answerValue = extra.selectedOptionId ?? trimmedAnswer ?? "";
      return {
        itemId: item.id,
        actionType,
        answers: { [answerKey]: answerValue },
        ...(trimmedAnswer ? { feedback: trimmedAnswer } : {}),
        ...(extra.payload ? { payload: extra.payload } : {}),
      };
    }
    case "extend_budget_resume":
      return {
        itemId: item.id,
        actionType,
        budgetExtension: {
          addTokensPerRun: 50_000,
          addTurnsPerRun: 10,
          addDurationSec: 300,
        },
        ...(extra.payload ? { payload: extra.payload } : {}),
      };
    case "redirect":
      return {
        itemId: item.id,
        actionType,
        ...(trimmedInstruction ? { instruction: trimmedInstruction } : {}),
        ...(extra.payload ? { payload: extra.payload } : {}),
      };
    case "resume_after_auth":
    case "cancel_handoff":
      return {
        itemId: item.id,
        actionType,
        ...(trimmedNote ? { handoffNote: trimmedNote } : {}),
        ...(extra.payload ? { payload: extra.payload } : {}),
      };
    default:
      return {
        itemId: item.id,
        actionType,
        ...(extra.payload ? { payload: extra.payload } : {}),
      };
  }
}

export function resolveFallbackQuickActions(
  item: Pick<AgyNeedsYouItem, "kind" | "quickActions">,
  labels: {
    readonly approve: string;
    readonly approveSession: string;
    readonly deny: string;
    readonly retry: string;
    readonly switchFallback: string;
    readonly extendBudget: string;
    readonly redirect: string;
    readonly landWorktree: string;
    readonly applyLearnings: string;
  },
): ReadonlyArray<AgyNeedsYouQuickAction> {
  if (item.quickActions.length > 0) return item.quickActions;
  switch (item.kind) {
    case "approval":
      return [
        { id: "approve", label: labels.approve, style: "primary", actionType: "approve" },
        {
          id: "approve_session",
          label: labels.approveSession,
          style: "secondary",
          actionType: "approve_session",
        },
        { id: "deny", label: labels.deny, style: "destructive", actionType: "deny" },
      ];
    case "failure_alert":
      return [
        { id: "retry", label: labels.retry, style: "primary", actionType: "retry" },
        {
          id: "switch_fallback_model",
          label: labels.switchFallback,
          style: "secondary",
          actionType: "switch_fallback_model",
        },
        {
          id: "extend_budget_resume",
          label: labels.extendBudget,
          style: "secondary",
          actionType: "extend_budget_resume",
        },
        { id: "redirect", label: labels.redirect, style: "secondary", actionType: "redirect" },
      ];
    case "deliverable_review":
      return [
        {
          id: "land_worktree",
          label: labels.landWorktree,
          style: "primary",
          actionType: "land_worktree",
        },
        {
          id: "apply_learnings",
          label: labels.applyLearnings,
          style: "secondary",
          actionType: "apply_learnings",
        },
      ];
    case "auth_handoff":
    case "question":
      return [];
  }
}

/** Zero one-way doors: helper checks for reversibility controls across Snoozed & History tabs. */
export function canUnsnoozeItem(status: AgyNeedsYouStatus): boolean {
  return status === "snoozed";
}

export function canReopenItem(status: AgyNeedsYouStatus): boolean {
  return status === "resolved" || status === "dismissed";
}

export function canSnoozeOrDismissItem(status: AgyNeedsYouStatus): boolean {
  return status === "open";
}
