import { squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import type { ScopedNeedsYouItem } from "@t3tools/client-runtime/agy/selectors";
import type {
  AgyNeedsYouKind,
  AgyNeedsYouPriority,
  AgyNeedsYouQuickAction,
  AgyNeedsYouQuickActionType,
  AgyNeedsYouResolveInput,
  AgyNeedsYouSource,
  EnvironmentId,
  PreviewTabId,
  ThreadId,
} from "@t3tools/contracts";
import { msg, T, useGT, useMessages, Var, type Msg } from "gt-react";
import {
  AlertTriangleIcon,
  AlarmClockIcon,
  AlarmClockOffIcon,
  ArrowUpRightIcon,
  BrainIcon,
  CheckIcon,
  ChevronDownIcon,
  ChevronUpIcon,
  ClockIcon,
  CornerDownRightIcon,
  FileCheck2Icon,
  HelpCircleIcon,
  RefreshCwIcon,
  RepeatIcon,
  RotateCcwIcon,
  SendIcon,
  ShieldCheckIcon,
  ShieldQuestionIcon,
  XIcon,
} from "lucide-react";
import { useState } from "react";

import { openSwarmConsolidationModal } from "~/agy/unification";
import { Alert, AlertDescription } from "~/components/ui/alert";
import { Badge } from "~/components/ui/badge";
import { Button } from "~/components/ui/button";
import { Input } from "~/components/ui/input";
import { Popover, PopoverPopup, PopoverTrigger } from "~/components/ui/popover";
import {
  useAgyNeedsYouActionPermissions,
  useDismissAgyNeedsYou,
  useReopenAgyNeedsYou,
  useResolveAgyNeedsYou,
  useSnoozeAgyNeedsYou,
  useUnsnoozeAgyNeedsYou,
} from "~/state/agyNeedsYou";
import { AgyAuthHandoffCard } from "./AgyAuthHandoffCard";

const KIND_LABELS: Readonly<Record<AgyNeedsYouKind, string | Msg>> = {
  approval: msg({ context: "needs you item kind" })`Approval`,
  question: msg({ context: "needs you item kind" })`Question`,
  auth_handoff: msg({ context: "needs you item kind" })`Auth Handoff`,
  failure_alert: msg({ context: "needs you item kind" })`Failure`,
  deliverable_review: msg({ context: "needs you item kind" })`Deliverable`,
};

const SOURCE_LABELS: Readonly<Record<AgyNeedsYouSource, string | Msg>> = {
  bot: msg({ context: "needs you item source" })`Bot`,
  swarm: msg({ context: "needs you item source" })`Swarm`,
  space: msg({ context: "needs you item source" })`Space`,
};

const PRIORITY_LABELS: Readonly<Record<AgyNeedsYouPriority, string | Msg>> = {
  critical: msg({ context: "needs you priority" })`Critical`,
  high: msg({ context: "needs you priority" })`High`,
  normal: msg({ context: "needs you priority" })`Normal`,
};

const SNOOZE_PRESETS_MINUTES = [15, 60, 240] as const;

function priorityBadgeVariant(priority: AgyNeedsYouPriority) {
  if (priority === "critical") return "destructive" as const;
  if (priority === "high") return "warning" as const;
  return "secondary" as const;
}

function quickActionButtonVariant(style: AgyNeedsYouQuickAction["style"]) {
  if (style === "primary") return "default" as const;
  if (style === "destructive") return "destructive-outline" as const;
  return "outline" as const;
}

function formatShortTime(iso: string): string {
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) return iso;
  return new Date(ms).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
}

function errorMessageOf(error: unknown, fallback: string): string {
  if (error instanceof Error && error.message.trim().length > 0) return error.message;
  if (typeof error === "string" && error.trim().length > 0) return error;
  return fallback;
}

function defaultHandledActionsForKind(
  kind: AgyNeedsYouKind,
): ReadonlySet<AgyNeedsYouQuickActionType> {
  if (kind === "approval") return new Set(["approve", "approve_session", "deny"]);
  if (kind === "question") return new Set(["answer"]);
  if (kind === "auth_handoff") {
    return new Set(["open_browser_takeover", "resume_after_auth", "cancel_handoff"]);
  }
  if (kind === "failure_alert") {
    return new Set([
      "retry",
      "switch_fallback_model",
      "extend_budget_resume",
      "redirect",
      "dismiss",
    ]);
  }
  return new Set(["dismiss"]);
}

export interface AgyNeedsYouItemCardProps {
  readonly item: ScopedNeedsYouItem;
  readonly environmentLabel?: string | null | undefined;
  readonly compact?: boolean | undefined;
  readonly onOpenThread?: (environmentId: EnvironmentId, threadId: ThreadId) => void;
  readonly onReviewConsolidation?: (item: ScopedNeedsYouItem, consolidationId: string) => void;
}

export function AgyNeedsYouItemCard({
  item,
  environmentLabel,
  compact = false,
  onOpenThread,
  onReviewConsolidation,
}: AgyNeedsYouItemCardProps) {
  const gt = useGT();
  const m = useMessages();

  const actionPermissions = useAgyNeedsYouActionPermissions(item.environmentId);
  const resolveAction = useResolveAgyNeedsYou(item.environmentId);
  const snoozeAction = useSnoozeAgyNeedsYou(item.environmentId);
  const unsnoozeAction = useUnsnoozeAgyNeedsYou(item.environmentId);
  const dismissAction = useDismissAgyNeedsYou(item.environmentId);
  const reopenAction = useReopenAgyNeedsYou(item.environmentId);
  const canOperatePreview = resolveAction.allowed && actionPermissions.canOperatePreview;
  const canLandWorktree = resolveAction.allowed && actionPermissions.canLandWorktree;
  const canOperateHandoffLifecycle =
    item.kind !== "auth_handoff" || actionPermissions.canOperatePreview;
  const canDismissItem = dismissAction.allowed && canOperateHandoffLifecycle;
  const canSnoozeItem = snoozeAction.allowed && canOperateHandoffLifecycle;
  const canUnsnoozeItem = unsnoozeAction.allowed && canOperateHandoffLifecycle;
  const canReopenItem = reopenAction.allowed && canOperateHandoffLifecycle;
  const questionKey = item.questionId?.trim() || item.requestId?.trim() || "answer";

  const [busy, setBusy] = useState(false);
  const [feedbackError, setFeedbackError] = useState<string | null>(null);
  const [detailExpanded, setDetailExpanded] = useState(false);
  const [approvalNote, setApprovalNote] = useState("");
  const [questionText, setQuestionText] = useState("");
  const [redirectOpen, setRedirectOpen] = useState(false);
  const [redirectInstruction, setRedirectInstruction] = useState("");
  const [snoozeOpen, setSnoozeOpen] = useState(false);

  const runResolve = async (
    input: AgyNeedsYouResolveInput,
  ): Promise<{ readonly previewTabId?: PreviewTabId | null | undefined } | null> => {
    setBusy(true);
    setFeedbackError(null);
    const result = await resolveAction.run(input);
    setBusy(false);
    if (result._tag === "Failure") {
      setFeedbackError(
        errorMessageOf(squashAtomCommandFailure(result), gt`Action failed. Please try again.`),
      );
      return null;
    }
    if (result._tag === "Success") {
      return { previewTabId: result.value.previewTabId };
    }
    return null;
  };

  const runSnooze = async (durationMinutes: number) => {
    setSnoozeOpen(false);
    setBusy(true);
    setFeedbackError(null);
    const result = await snoozeAction.run({ itemId: item.id, durationMinutes });
    setBusy(false);
    if (result._tag === "Failure") {
      setFeedbackError(
        errorMessageOf(squashAtomCommandFailure(result), gt`Failed to snooze item.`),
      );
    }
  };

  const runUnsnooze = async () => {
    setBusy(true);
    setFeedbackError(null);
    const result = await unsnoozeAction.run({ itemId: item.id });
    setBusy(false);
    if (result._tag === "Failure") {
      setFeedbackError(
        errorMessageOf(squashAtomCommandFailure(result), gt`Failed to unsnooze item.`),
      );
    }
  };

  const runDismiss = async () => {
    setBusy(true);
    setFeedbackError(null);
    const result = await dismissAction.run({ itemId: item.id });
    setBusy(false);
    if (result._tag === "Failure") {
      setFeedbackError(
        errorMessageOf(squashAtomCommandFailure(result), gt`Failed to dismiss item.`),
      );
    }
  };

  const runReopen = async () => {
    setBusy(true);
    setFeedbackError(null);
    const result = await reopenAction.run({ itemId: item.id });
    setBusy(false);
    if (result._tag === "Failure") {
      setFeedbackError(
        errorMessageOf(squashAtomCommandFailure(result), gt`Failed to reopen item.`),
      );
    }
  };

  const isOpen = item.status === "open";
  const isSnoozed = item.status === "snoozed";
  const isHistory = item.status === "resolved" || item.status === "dismissed";
  const consolidationId =
    item.kind === "deliverable_review" && item.deliverableRef?.consolidationId
      ? item.deliverableRef.consolidationId
      : null;
  const handledDefaults = defaultHandledActionsForKind(item.kind);
  const extraQuickActions = item.quickActions.filter(
    (action) =>
      !handledDefaults.has(action.actionType) &&
      !(consolidationId !== null && action.actionType === "apply_learnings"),
  );

  return (
    <article
      data-slot="needs-you-card"
      data-item-id={item.id}
      data-item-kind={item.kind}
      data-item-status={item.status}
      className={
        compact
          ? "space-y-2.5 rounded-lg border border-border bg-card p-3"
          : "space-y-3 rounded-xl border border-border bg-card p-4"
      }
    >
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0 flex-1 space-y-1">
          <div className="flex flex-wrap items-center gap-1.5">
            <Badge variant={priorityBadgeVariant(item.priority)} size="sm">
              {m(PRIORITY_LABELS[item.priority])}
            </Badge>
            <Badge variant="outline" size="sm">
              {m(KIND_LABELS[item.kind])}
            </Badge>
            <Badge variant="secondary" size="sm">
              {m(SOURCE_LABELS[item.source])}
            </Badge>
            {item.memberName ? (
              <Badge variant="info" size="sm">
                @{item.memberName}
              </Badge>
            ) : null}
            {environmentLabel ? (
              <Badge variant="outline" size="sm">
                {environmentLabel}
              </Badge>
            ) : null}
            {isSnoozed ? (
              <Badge variant="warning" size="sm">
                {gt`Snoozed`}
              </Badge>
            ) : null}
            {item.status === "resolved" ? (
              <Badge variant="success" size="sm">
                {gt`Resolved`}
              </Badge>
            ) : null}
            {item.status === "dismissed" ? (
              <Badge variant="secondary" size="sm">
                {gt`Dismissed`}
              </Badge>
            ) : null}
          </div>
          <h3 className="text-sm font-semibold text-foreground">{item.title}</h3>
          <p className="text-xs text-muted-foreground">{item.summary}</p>
        </div>

        <div className="flex shrink-0 items-center gap-1.5 text-xs text-muted-foreground">
          <ClockIcon aria-hidden className="size-3.5" />
          <span>{formatShortTime(item.createdAt)}</span>
          {item.threadId !== null && onOpenThread ? (
            <Button
              size="xs"
              variant="ghost"
              onClick={() => onOpenThread(item.environmentId, item.threadId!)}
            >
              <ArrowUpRightIcon aria-hidden />
              {gt`Thread`}
            </Button>
          ) : null}
        </div>
      </div>

      {item.detail ? (
        <div>
          <Button
            size="xs"
            variant="ghost-muted"
            onClick={() => setDetailExpanded((prev) => !prev)}
          >
            {detailExpanded ? <ChevronUpIcon aria-hidden /> : <ChevronDownIcon aria-hidden />}
            {detailExpanded ? gt`Hide details` : gt`Show details`}
          </Button>
          {detailExpanded ? (
            <pre className="mt-1.5 max-h-48 overflow-auto rounded-md border border-border bg-muted/40 p-2.5 text-xs whitespace-pre-wrap text-foreground">
              {item.detail}
            </pre>
          ) : null}
        </div>
      ) : null}

      {item.kind === "auth_handoff" && item.authHandoff !== null ? (
        <AgyAuthHandoffCard
          item={item}
          busy={busy}
          allowed={canOperatePreview}
          onResolve={runResolve}
        />
      ) : null}

      {isOpen && item.kind === "approval" ? (
        <div className="space-y-2 rounded-lg border border-border/70 bg-muted/20 p-2.5">
          <Input
            size="sm"
            value={approvalNote}
            disabled={busy || !resolveAction.allowed}
            onChange={(event) => setApprovalNote(event.target.value)}
            placeholder={gt`Optional approval feedback or reason...`}
            aria-label={gt`Approval feedback`}
          />
          <div className="flex flex-wrap items-center gap-2">
            <Button
              size="xs"
              variant="default"
              disabled={busy || !resolveAction.allowed}
              onClick={() => {
                const note = approvalNote.trim();
                void runResolve({
                  itemId: item.id,
                  actionType: "approve",
                  decision: "accept",
                  ...(note.length > 0 ? { feedback: note } : {}),
                });
              }}
            >
              <CheckIcon aria-hidden />
              {gt`Approve`}
            </Button>
            <Button
              size="xs"
              variant="secondary"
              disabled={busy || !resolveAction.allowed}
              onClick={() => {
                const note = approvalNote.trim();
                void runResolve({
                  itemId: item.id,
                  actionType: "approve_session",
                  decision: "acceptForSession",
                  ...(note.length > 0 ? { feedback: note } : {}),
                });
              }}
            >
              <ShieldCheckIcon aria-hidden />
              {gt`Approve Session`}
            </Button>
            <Button
              size="xs"
              variant="destructive-outline"
              disabled={busy || !resolveAction.allowed}
              onClick={() => {
                const note = approvalNote.trim();
                void runResolve({
                  itemId: item.id,
                  actionType: "deny",
                  decision: "decline",
                  ...(note.length > 0 ? { feedback: note } : {}),
                });
              }}
            >
              <XIcon aria-hidden />
              {gt`Deny`}
            </Button>
          </div>
        </div>
      ) : null}

      {isOpen && item.kind === "question" ? (
        <div className="space-y-2.5 rounded-lg border border-border/70 bg-muted/20 p-2.5">
          {item.questionOptions.length > 0 ? (
            <div className="flex flex-wrap gap-2">
              {item.questionOptions.map((option) => (
                <Button
                  key={option.id}
                  size="xs"
                  variant="outline"
                  disabled={busy || !resolveAction.allowed}
                  onClick={() => {
                    void runResolve({
                      itemId: item.id,
                      actionType: "answer",
                      answers: { [questionKey]: option.label },
                      payload: { optionId: option.id },
                    });
                  }}
                >
                  <HelpCircleIcon aria-hidden />
                  <span>{option.label}</span>
                </Button>
              ))}
            </div>
          ) : null}
          <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
            <div className="min-w-0 flex-1">
              <Input
                size="sm"
                value={questionText}
                disabled={busy || !resolveAction.allowed}
                onChange={(event) => setQuestionText(event.target.value)}
                placeholder={gt`Type a custom answer...`}
                aria-label={gt`Custom answer`}
              />
            </div>
            <Button
              size="xs"
              variant="default"
              disabled={busy || !resolveAction.allowed || questionText.trim().length === 0}
              onClick={() => {
                const trimmed = questionText.trim();
                if (trimmed.length === 0) return;
                void runResolve({
                  itemId: item.id,
                  actionType: "answer",
                  answers: { [questionKey]: trimmed },
                });
              }}
            >
              <SendIcon aria-hidden />
              {gt`Submit Answer`}
            </Button>
          </div>
        </div>
      ) : null}

      {isOpen && item.kind === "failure_alert" ? (
        <div className="space-y-2 rounded-lg border border-destructive/25 bg-destructive/5 p-2.5">
          <div className="flex flex-wrap items-center gap-2">
            <Button
              size="xs"
              variant="default"
              disabled={busy || !resolveAction.allowed}
              onClick={() => {
                void runResolve({ itemId: item.id, actionType: "retry" });
              }}
            >
              <RefreshCwIcon aria-hidden />
              {gt`Retry`}
            </Button>
            <Button
              size="xs"
              variant="secondary"
              disabled={busy || !resolveAction.allowed}
              onClick={() => {
                void runResolve({ itemId: item.id, actionType: "switch_fallback_model" });
              }}
            >
              <RepeatIcon aria-hidden />
              {gt`Switch Fallback Model`}
            </Button>
            <Button
              size="xs"
              variant="outline"
              disabled={busy || !resolveAction.allowed}
              onClick={() => {
                void runResolve({ itemId: item.id, actionType: "extend_budget_resume" });
              }}
            >
              <AlertTriangleIcon aria-hidden />
              {gt`Extend Budget & Resume`}
            </Button>
            <Button
              size="xs"
              variant="outline"
              disabled={busy || !resolveAction.allowed}
              onClick={() => setRedirectOpen((prev) => !prev)}
            >
              <CornerDownRightIcon aria-hidden />
              {gt`Redirect`}
            </Button>
          </div>

          {redirectOpen ? (
            <div className="flex flex-col gap-2 pt-1 sm:flex-row sm:items-center">
              <div className="min-w-0 flex-1">
                <Input
                  size="sm"
                  value={redirectInstruction}
                  disabled={busy || !resolveAction.allowed}
                  onChange={(event) => setRedirectInstruction(event.target.value)}
                  placeholder={gt`Give new direction to recover from this failure...`}
                  aria-label={gt`Redirect instruction`}
                />
              </div>
              <Button
                size="xs"
                variant="default"
                disabled={busy || !resolveAction.allowed || redirectInstruction.trim().length === 0}
                onClick={() => {
                  const trimmed = redirectInstruction.trim();
                  if (trimmed.length === 0) return;
                  void runResolve({
                    itemId: item.id,
                    actionType: "redirect",
                    instruction: trimmed,
                  });
                }}
              >
                <SendIcon aria-hidden />
                {gt`Send Redirect`}
              </Button>
            </div>
          ) : null}
        </div>
      ) : null}

      {item.kind === "deliverable_review" && item.deliverableRef !== null ? (
        <div className="space-y-1.5 rounded-lg border border-border/70 bg-muted/20 p-2.5 text-xs">
          {item.deliverableRef.worktreeBranches &&
          item.deliverableRef.worktreeBranches.length > 0 ? (
            <div className="flex flex-wrap items-center gap-1.5">
              <span className="font-medium text-muted-foreground">{gt`Branches:`}</span>
              {item.deliverableRef.worktreeBranches.map((branch) => (
                <Badge key={branch} variant="outline" size="sm">
                  {branch}
                </Badge>
              ))}
            </div>
          ) : null}
          {item.deliverableRef.artifactPaths && item.deliverableRef.artifactPaths.length > 0 ? (
            <div className="flex flex-wrap items-center gap-1.5">
              <FileCheck2Icon aria-hidden className="size-3.5 text-muted-foreground" />
              {item.deliverableRef.artifactPaths.map((artifactPath) => (
                <span key={artifactPath} className="font-mono text-foreground">
                  {artifactPath}
                </span>
              ))}
            </div>
          ) : null}
          {isOpen && consolidationId !== null ? (
            <div className="flex flex-wrap items-center gap-2 pt-1">
              {item.threadId !== null ? (
                <Button
                  size="xs"
                  variant="default"
                  disabled={busy}
                  data-testid={`needs-you-review-consolidation-${item.id}`}
                  onClick={() => {
                    if (onReviewConsolidation) {
                      onReviewConsolidation(item, consolidationId);
                    } else if (item.threadId !== null) {
                      openSwarmConsolidationModal({
                        environmentId: item.environmentId,
                        threadId: item.threadId,
                        swarmTitle: item.title,
                        proposalId: consolidationId,
                      });
                    }
                  }}
                >
                  <BrainIcon aria-hidden />
                  {gt`Review & Apply`}
                </Button>
              ) : null}
              <Button
                size="xs"
                variant="outline"
                disabled={busy || !resolveAction.allowed}
                data-testid={`needs-you-apply-all-consolidation-${item.id}`}
                onClick={() => {
                  void runResolve({
                    itemId: item.id,
                    actionType: "apply_learnings",
                  });
                }}
              >
                <CheckIcon aria-hidden />
                {gt`Apply All`}
              </Button>
            </div>
          ) : null}
        </div>
      ) : null}

      {isOpen && extraQuickActions.length > 0 ? (
        <div className="flex flex-wrap items-center gap-2">
          {extraQuickActions.map((action) => {
            const actionAllowed =
              action.actionType === "land_worktree"
                ? canLandWorktree
                : action.actionType === "open_browser_takeover" ||
                    action.actionType === "resume_after_auth" ||
                    action.actionType === "cancel_handoff"
                  ? canOperatePreview
                  : resolveAction.allowed;
            return (
              <Button
                key={action.id}
                size="xs"
                variant={quickActionButtonVariant(action.style)}
                disabled={busy || !actionAllowed}
                onClick={() => {
                  void runResolve({
                    itemId: item.id,
                    actionType: action.actionType,
                    ...(action.payload ? { payload: action.payload } : {}),
                  });
                }}
              >
                <ShieldQuestionIcon aria-hidden />
                {action.label}
              </Button>
            );
          })}
        </div>
      ) : null}

      {feedbackError !== null ? (
        <Alert variant="error">
          <AlertDescription>{feedbackError}</AlertDescription>
        </Alert>
      ) : null}

      <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border/60 pt-2">
        <div className="text-xs text-muted-foreground">
          {isSnoozed && item.snoozedUntil ? (
            <T>
              Snoozed until <Var>{formatShortTime(item.snoozedUntil)}</Var>
            </T>
          ) : null}
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          {isOpen ? (
            <>
              <Popover open={snoozeOpen} onOpenChange={setSnoozeOpen}>
                <PopoverTrigger
                  render={
                    <Button size="xs" variant="ghost-muted" disabled={busy || !canSnoozeItem}>
                      <AlarmClockIcon aria-hidden />
                      {gt`Snooze`}
                    </Button>
                  }
                />
                <PopoverPopup side="top" align="end">
                  <div className="flex flex-col gap-1 p-1">
                    {SNOOZE_PRESETS_MINUTES.map((minutes) => (
                      <Button
                        key={minutes}
                        size="xs"
                        variant="ghost"
                        onClick={() => {
                          void runSnooze(minutes);
                        }}
                      >
                        {minutes === 15
                          ? gt`15 minutes`
                          : minutes === 60
                            ? gt`1 hour`
                            : gt`4 hours`}
                      </Button>
                    ))}
                  </div>
                </PopoverPopup>
              </Popover>

              <Button
                size="xs"
                variant="ghost-muted"
                disabled={busy || !canDismissItem}
                onClick={() => {
                  void runDismiss();
                }}
              >
                <XIcon aria-hidden />
                {gt`Dismiss`}
              </Button>
            </>
          ) : null}

          {isSnoozed ? (
            <>
              <Button
                size="xs"
                variant="secondary"
                disabled={busy || !canUnsnoozeItem}
                onClick={() => {
                  void runUnsnooze();
                }}
              >
                <AlarmClockOffIcon aria-hidden />
                {gt`Unsnooze`}
              </Button>
              <Button
                size="xs"
                variant="ghost-muted"
                disabled={busy || !canDismissItem}
                onClick={() => {
                  void runDismiss();
                }}
              >
                <XIcon aria-hidden />
                {gt`Dismiss`}
              </Button>
            </>
          ) : null}

          {isHistory ? (
            <Button
              size="xs"
              variant="outline"
              disabled={busy || !canReopenItem}
              onClick={() => {
                void runReopen();
              }}
            >
              <RotateCcwIcon aria-hidden />
              {gt`Reopen`}
            </Button>
          ) : null}
        </div>
      </div>
    </article>
  );
}
