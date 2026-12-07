// Fork: Pure Needs You filter, label, and 1-click resolve payload helpers for mobile.
import {
  filterNeedsYouItems,
  groupNeedsYouItems,
  sortNeedsYouItems,
  type AgyNeedsYouCounts,
  type NeedsYouFilterOptions,
  type ScopedNeedsYouItem,
} from "@t3tools/client-runtime/agy/selectors";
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
} from "@t3tools/contracts";
import { msg, type Msg } from "gt-react-native";

export type NeedsYouFilterTab =
  | "all"
  | "approval"
  | "question"
  | "auth_handoff"
  | "failure_alert"
  | "deliverable_review"
  | "snoozed"
  | "history";

export const NEEDS_YOU_FILTER_TABS: ReadonlyArray<{
  readonly id: NeedsYouFilterTab;
  readonly label: string | Msg;
}> = [
  { id: "all", label: msg({ context: "Needs You filter" })`All` },
  { id: "approval", label: msg({ context: "Needs You filter" })`Approvals` },
  { id: "question", label: msg({ context: "Needs You filter" })`Questions` },
  { id: "auth_handoff", label: msg({ context: "Needs You filter" })`Auth` },
  { id: "failure_alert", label: msg({ context: "Needs You filter" })`Failures` },
  { id: "deliverable_review", label: msg({ context: "Needs You filter" })`Deliverables` },
  { id: "snoozed", label: msg({ context: "Needs You filter" })`Snoozed` },
  { id: "history", label: msg({ context: "Needs You filter" })`History` },
];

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

export function countForNeedsYouTab(counts: AgyNeedsYouCounts, tab: NeedsYouFilterTab): number {
  switch (tab) {
    case "all":
      return counts.open;
    case "approval":
      return counts.approvals;
    case "question":
      return counts.questions;
    case "auth_handoff":
      return counts.authHandoffs;
    case "failure_alert":
      return counts.failures;
    case "deliverable_review":
      return counts.deliverables;
    case "snoozed":
      return counts.snoozed;
    case "history":
      return counts.history;
  }
}

export function filterNeedsYouByTab(
  items: ReadonlyArray<ScopedNeedsYouItem>,
  tab: NeedsYouFilterTab,
  query = "",
): ReadonlyArray<ScopedNeedsYouItem> {
  const filter: NeedsYouFilterOptions =
    tab === "all"
      ? { bucket: "open", query }
      : tab === "snoozed"
        ? { bucket: "snoozed", query }
        : tab === "history"
          ? { bucket: "history", query }
          : { bucket: "open", kind: tab, query };
  return sortNeedsYouItems(filterNeedsYouItems(items, filter));
}

export function groupMobileNeedsYouItems(items: ReadonlyArray<ScopedNeedsYouItem>) {
  return groupNeedsYouItems(items);
}

/** Provides fallback 1-click actions when a server emits an item without explicit quickActions. */
export function resolveQuickActionsForItem(
  item: AgyNeedsYouItem,
  labels: {
    readonly approve: string;
    readonly approveSession: string;
    readonly deny: string;
    readonly openBrowser: string;
    readonly resumeAfterAuth: string;
    readonly retry: string;
    readonly fallbackModel: string;
    readonly extendBudget: string;
    readonly redirect: string;
    readonly landWorktree: string;
    readonly applyLearnings: string;
  },
): ReadonlyArray<AgyNeedsYouQuickAction> {
  if (item.quickActions.length > 0) {
    return item.quickActions;
  }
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
    case "auth_handoff":
      return [
        {
          id: "open_browser_takeover",
          label: labels.openBrowser,
          style: "primary",
          actionType: "open_browser_takeover",
        },
        {
          id: "resume_after_auth",
          label: labels.resumeAfterAuth,
          style: "secondary",
          actionType: "resume_after_auth",
        },
      ];
    case "failure_alert":
      return [
        { id: "retry", label: labels.retry, style: "primary", actionType: "retry" },
        {
          id: "switch_fallback_model",
          label: labels.fallbackModel,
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
    case "question":
      return [];
  }
}

export interface BuildResolveInputExtra {
  readonly answerText?: string;
  readonly selectedOptionId?: string;
  readonly instruction?: string;
  readonly feedback?: string;
  readonly handoffNote?: string;
  readonly payload?: Readonly<Record<string, unknown>>;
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
