import type {
  BotInboxItem,
  BotInboxRespondInput,
  ProviderApprovalDecision,
  ProviderApprovalOption,
  ProviderUserInputAnswers,
  RuntimeRequestId,
  ScopedThreadRef,
  ThreadId,
} from "@t3tools/contracts";
import { RuntimeRequestId as RuntimeRequestIdSchema } from "@t3tools/contracts";
import {
  buildPendingUserInputAnswers,
  setPendingUserInputCustomAnswer,
  togglePendingUserInputOptionSelection,
  type PendingUserInputDraftAnswer,
} from "@t3tools/client-runtime/state/pending-user-input";
import type { ThreadUserInputQuestion } from "@t3tools/client-runtime/state/thread-requests";
import { T, useGT } from "gt-react";
import {
  ArrowRightLeftIcon,
  ChevronDownIcon,
  CircleCheckIcon,
  CircleXIcon,
  ExternalLinkIcon,
  GitBranchIcon,
} from "lucide-react";
import { useState } from "react";

import { derivePendingUserInputProgress } from "../../pendingUserInput";
import { cn } from "~/lib/utils";
import { ComposerPendingApprovalActions } from "../chat/ComposerPendingApprovalActions";
import { ComposerPendingUserInputPanel } from "../chat/ComposerPendingUserInputPanel";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Collapsible, CollapsiblePanel, CollapsibleTrigger } from "../ui/collapsible";
import { Textarea } from "../ui/textarea";

export interface BotInboxThreadContext {
  readonly title: string;
  readonly projectTitle?: string;
  readonly cwd?: string;
  readonly threadRef?: ScopedThreadRef;
}

export type BotInboxResolutionInput = Omit<BotInboxRespondInput, "id"> & {
  readonly decision?: ProviderApprovalDecision | undefined;
  readonly answers?: ProviderUserInputAnswers | undefined;
  readonly feedback?: string | undefined;
};

export interface BotInboxStripProps {
  readonly items: readonly BotInboxItem[];
  readonly threadContextByThreadId?: (threadId: ThreadId) => BotInboxThreadContext | undefined;
  readonly respondingItemIds?: ReadonlySet<string>;
  readonly disabled?: boolean;
  readonly onOpenThread: (item: BotInboxItem) => void;
  readonly onRespond: (item: BotInboxItem, response: BotInboxResolutionInput) => void;
}

type JsonObject = Record<string, unknown>;

function asObject(value: unknown): JsonObject | null {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as JsonObject)
    : null;
}

function parsePayload(item: BotInboxItem): JsonObject {
  if (typeof item.payloadJson !== "string") return {};
  try {
    return asObject(JSON.parse(item.payloadJson)) ?? {};
  } catch {
    return {};
  }
}

function stringField(object: JsonObject, key: string): string | undefined {
  const value = object[key];
  return typeof value === "string" && value.length > 0 ? value : undefined;
}

function approvalDetails(item: BotInboxItem) {
  const payload = parsePayload(item);
  const approval = asObject(payload.approval) ?? payload;
  const optionsValue = approval.options;
  const options = Array.isArray(optionsValue)
    ? optionsValue.flatMap((option): ProviderApprovalOption[] => {
        const object = asObject(option);
        if (
          !object ||
          typeof object.label !== "string" ||
          typeof object.decision !== "string" ||
          !["accept", "acceptForSession", "acceptAlways", "decline", "cancel"].includes(
            object.decision,
          )
        ) {
          return [];
        }
        return [
          {
            decision: object.decision as ProviderApprovalDecision,
            label: object.label,
            ...(typeof object.warning === "string" ? { warning: object.warning } : {}),
          },
        ];
      })
    : undefined;
  return {
    detail: stringField(approval, "detail") ?? item.summary,
    command: stringField(approval, "command"),
    file: stringField(approval, "file"),
    reason: stringField(approval, "reason"),
    options,
    responseCapability:
      approval.responseCapability === "not_resumable" ? "not_resumable" : undefined,
  };
}

function questionOption(value: unknown): ThreadUserInputQuestion["options"][number] | null {
  const object = asObject(value);
  if (!object || typeof object.label !== "string") {
    return null;
  }
  return {
    label: object.label,
    description:
      typeof object.description === "string" && object.description.length > 0
        ? object.description
        : object.label,
    ...(typeof object.value === "string" ? { value: object.value } : {}),
    ...(typeof object.preview === "string" ? { preview: object.preview } : {}),
  };
}

function questionDetails(item: BotInboxItem) {
  const payload = parsePayload(item);
  const questionPayload = asObject(payload.userInput) ?? payload;
  const questionsValue = questionPayload.questions;
  const questions = Array.isArray(questionsValue)
    ? questionsValue.flatMap((value): ThreadUserInputQuestion[] => {
        const object = asObject(value);
        if (
          !object ||
          typeof object.id !== "string" ||
          typeof object.header !== "string" ||
          typeof object.question !== "string"
        ) {
          return [];
        }
        const options = Array.isArray(object.options)
          ? object.options.flatMap((option) => {
              const parsed = questionOption(option);
              return parsed ? [parsed] : [];
            })
          : [];
        return [
          {
            id: object.id,
            header: object.header,
            question: object.question,
            options,
            ...(typeof object.allowCustomAnswer === "boolean"
              ? { allowCustomAnswer: object.allowCustomAnswer }
              : {}),
            ...(typeof object.initialAnswer === "string"
              ? { initialAnswer: object.initialAnswer }
              : {}),
            ...(typeof object.required === "boolean" ? { required: object.required } : {}),
            multiSelect: typeof object.multiSelect === "boolean" ? object.multiSelect : false,
          },
        ];
      })
    : [];
  const rawResponseCapability = questionPayload.responseCapability;
  const responseCapability =
    rawResponseCapability === "live"
      ? ("live" as const)
      : rawResponseCapability === "message"
        ? ("message" as const)
        : rawResponseCapability === "not_resumable"
          ? ("not_resumable" as const)
          : undefined;
  const responseMode =
    questionPayload.responseMode === "message" || responseCapability === "message"
      ? ("message" as const)
      : undefined;
  return {
    questions,
    responseCapability,
    responseMode,
    dismissible: responseMode === "message" || questionPayload.dismissible === true,
    question: stringField(questionPayload, "question") ?? item.summary ?? item.title,
    choices: Array.isArray(questionPayload.choices)
      ? questionPayload.choices.filter((choice): choice is string => typeof choice === "string")
      : [],
  };
}

function runtimeRequestId(item: BotInboxItem): RuntimeRequestId {
  return RuntimeRequestIdSchema.make(item.runtimeRequestId ?? item.id);
}

function ItemHeader({
  item,
  context,
  eyebrow,
  onOpenThread,
}: {
  readonly item: BotInboxItem;
  readonly context: BotInboxThreadContext | undefined;
  readonly eyebrow: string;
  readonly onOpenThread: (item: BotInboxItem) => void;
}) {
  const gt = useGT();
  return (
    <div className="flex min-w-0 items-start justify-between gap-3">
      <div className="min-w-0">
        <p className="text-2xs font-medium uppercase tracking-wide text-muted-foreground">
          {eyebrow}
        </p>
        <h3 className="mt-1 truncate text-sm font-medium">{item.title}</h3>
        <div className="mt-1 flex min-w-0 items-center gap-1.5 text-xs text-muted-foreground">
          <span className="truncate">{context?.title ?? item.threadId}</span>
          {context?.projectTitle ? (
            <Badge size="sm" variant="outline">
              {context.projectTitle}
            </Badge>
          ) : null}
        </div>
      </div>
      <Button
        size="icon-xs"
        variant="ghost-muted"
        aria-label={gt("Open thread")}
        onClick={() => onOpenThread(item)}
      >
        <ExternalLinkIcon aria-hidden />
      </Button>
    </div>
  );
}

function ApprovalCard({
  item,
  context,
  responding,
  disabled,
  onOpenThread,
  onRespond,
}: {
  readonly item: BotInboxItem;
  readonly context: BotInboxThreadContext | undefined;
  readonly responding: boolean;
  readonly disabled: boolean;
  readonly onOpenThread: (item: BotInboxItem) => void;
  readonly onRespond: BotInboxStripProps["onRespond"];
}) {
  const gt = useGT();
  const details = approvalDetails(item);
  return (
    <article className="rounded-lg border border-warning/30 bg-warning-surface p-3">
      <ItemHeader
        item={item}
        context={context}
        eyebrow={gt("Approval needed")}
        onOpenThread={onOpenThread}
      />
      {details.detail ? <p className="mt-2 text-sm">{details.detail}</p> : null}
      {details.command || details.file ? (
        <div className="mt-2 overflow-x-auto rounded-md bg-background/70 p-2 font-mono text-2xs">
          {details.command ? <code>{details.command}</code> : null}
          {details.file ? <code>{details.file}</code> : null}
        </div>
      ) : null}
      {details.reason ? (
        <p className="mt-2 text-xs text-muted-foreground">{details.reason}</p>
      ) : null}
      <div className="mt-3">
        <ComposerPendingApprovalActions
          presentation="inline"
          requestId={runtimeRequestId(item)}
          isResponding={responding}
          canRespond={details.responseCapability !== "not_resumable"}
          disabled={disabled}
          options={details.options}
          onRespondToApproval={(requestId, decision) => {
            onRespond(item, { status: "resolved", decision });
            return Promise.resolve();
          }}
        />
      </div>
      {details.responseCapability === "not_resumable" ? (
        <p className="mt-2 text-xs text-warning-foreground">
          <T>The original session cannot be resumed. Open the thread to review this request.</T>
        </p>
      ) : null}
    </article>
  );
}

function FullQuestionCard({
  item,
  context,
  questions,
  dismissible,
  responseCapability,
  responseMode,
  responding,
  disabled,
  onOpenThread,
  onRespond,
}: {
  readonly item: BotInboxItem;
  readonly context: BotInboxThreadContext | undefined;
  readonly questions: readonly ThreadUserInputQuestion[];
  readonly dismissible: boolean;
  readonly responseCapability: "live" | "message" | "not_resumable" | undefined;
  readonly responseMode: "message" | undefined;
  readonly responding: boolean;
  readonly disabled: boolean;
  readonly onOpenThread: (item: BotInboxItem) => void;
  readonly onRespond: BotInboxStripProps["onRespond"];
}) {
  const gt = useGT();
  const [answers, setAnswers] = useState<Record<string, PendingUserInputDraftAnswer>>({});
  const [questionIndex, setQuestionIndex] = useState(0);
  const canUsePanel = context?.threadRef !== undefined;
  const progress = derivePendingUserInputProgress(questions, answers, questionIndex);
  const requestId = runtimeRequestId(item);
  const pendingUserInput = canUsePanel
    ? {
        requestId,
        createdAt: item.createdAt,
        questions: [...questions],
        responseCapability: responseCapability ?? ("live" as const),
        ...(responseMode === "message" ? { responseMode } : {}),
        dismissible,
      }
    : null;
  const advance = () => {
    if (!progress.activeQuestion) return;
    if (progress.isLastQuestion) {
      const resolvedAnswers = buildPendingUserInputAnswers(questions, answers);
      if (resolvedAnswers) onRespond(item, { status: "resolved", answers: resolvedAnswers });
      return;
    }
    if (progress.canAdvance) setQuestionIndex(progress.questionIndex + 1);
  };
  return (
    <article className="rounded-lg border border-info/30 bg-info/10 p-3">
      <ItemHeader
        item={item}
        context={context}
        eyebrow={gt("Input needed")}
        onOpenThread={onOpenThread}
      />
      {canUsePanel && pendingUserInput ? (
        <div className="mt-3">
          <ComposerPendingUserInputPanel
            pendingUserInputs={[pendingUserInput]}
            cwd={context.cwd}
            threadRef={context.threadRef}
            disabled={disabled || responseCapability === "not_resumable"}
            respondingRequestIds={responding ? [requestId] : []}
            answers={answers}
            questionIndex={questionIndex}
            onToggleOption={(questionId, optionValue) =>
              setAnswers((current) => {
                const question = questions.find((candidate) => candidate.id === questionId);
                if (!question) return current;
                return {
                  ...current,
                  [questionId]: togglePendingUserInputOptionSelection(
                    question,
                    current[questionId],
                    optionValue,
                  ),
                };
              })
            }
            onAdvance={advance}
            onDismiss={() => onRespond(item, { status: "dismissed" })}
          />
        </div>
      ) : progress.activeQuestion ? (
        <div className="mt-3 space-y-3">
          <div>
            <p className="text-xs font-medium text-muted-foreground">
              {progress.activeQuestion.header}
            </p>
            <p className="mt-1 text-sm">{progress.activeQuestion.question}</p>
          </div>
          {progress.activeQuestion.options.length > 0 ? (
            <div className="flex flex-wrap gap-2">
              {progress.activeQuestion.options.map((option) => {
                const optionValue = option.value ?? option.label;
                const selected = progress.selectedOptionValues.includes(optionValue);
                return (
                  <Button
                    key={optionValue}
                    type="button"
                    size="xs"
                    variant={selected ? "default" : "outline"}
                    aria-pressed={selected}
                    onClick={() => {
                      const question = progress.activeQuestion;
                      if (!question) return;
                      setAnswers((current) => ({
                        ...current,
                        [question.id]: togglePendingUserInputOptionSelection(
                          question,
                          current[question.id],
                          optionValue,
                        ),
                      }));
                    }}
                  >
                    {option.label}
                  </Button>
                );
              })}
            </div>
          ) : null}
        </div>
      ) : null}
      {progress.activeQuestion?.allowCustomAnswer !== false ? (
        <div className="mt-3">
          <Textarea
            rows={2}
            value={progress.customAnswer}
            aria-label={gt("Answer")}
            placeholder={gt("Write an answer")}
            onChange={(event) => {
              const question = progress.activeQuestion;
              if (!question) return;
              setAnswers((current) => ({
                ...current,
                [question.id]: setPendingUserInputCustomAnswer(
                  question,
                  current[question.id],
                  event.currentTarget.value,
                ),
              }));
            }}
          />
        </div>
      ) : null}
      <div className="mt-3 flex items-center justify-end gap-2">
        {dismissible ? (
          <Button
            type="button"
            size="xs"
            variant="outline"
            disabled={responding || disabled}
            onClick={() => onRespond(item, { status: "dismissed" })}
          >
            <T>Dismiss</T>
          </Button>
        ) : null}
        <Button
          type="button"
          size="xs"
          disabled={
            responding || disabled || !progress.canAdvance || responseCapability === "not_resumable"
          }
          onClick={advance}
        >
          {responding ? (
            <T>Responding</T>
          ) : progress.isLastQuestion ? (
            <T>Submit answer</T>
          ) : (
            <T>Continue</T>
          )}
        </Button>
      </div>
      {responseCapability === "not_resumable" ? (
        <p className="mt-2 text-xs text-info-foreground">
          <T>The original session cannot be resumed. Open the thread to answer there.</T>
        </p>
      ) : null}
    </article>
  );
}

function FallbackQuestionCard({
  item,
  context,
  question,
  choices,
  responding,
  disabled,
  onOpenThread,
  onRespond,
}: {
  readonly item: BotInboxItem;
  readonly context: BotInboxThreadContext | undefined;
  readonly question: string;
  readonly choices: readonly string[];
  readonly responding: boolean;
  readonly disabled: boolean;
  readonly onOpenThread: (item: BotInboxItem) => void;
  readonly onRespond: BotInboxStripProps["onRespond"];
}) {
  const gt = useGT();
  const [choice, setChoice] = useState<string | null>(null);
  const [answer, setAnswer] = useState("");
  const response = choice ?? answer.trim();
  return (
    <article className="rounded-lg border border-info/30 bg-info/10 p-3">
      <ItemHeader
        item={item}
        context={context}
        eyebrow={gt("Input needed")}
        onOpenThread={onOpenThread}
      />
      <p className="mt-2 text-sm">{question}</p>
      {choices.length > 0 ? (
        <div className="mt-3 flex flex-wrap gap-2">
          {choices.map((candidate) => (
            <Button
              key={candidate}
              type="button"
              size="xs"
              variant={choice === candidate ? "default" : "outline"}
              aria-pressed={choice === candidate}
              onClick={() => {
                setChoice(candidate);
                setAnswer("");
              }}
            >
              {candidate}
            </Button>
          ))}
        </div>
      ) : null}
      <div className="mt-3">
        <Textarea
          rows={2}
          value={answer}
          aria-label={gt("Answer")}
          placeholder={gt("Write an answer")}
          onChange={(event) => {
            setAnswer(event.currentTarget.value);
            if (event.currentTarget.value.trim().length > 0) setChoice(null);
          }}
        />
      </div>
      <div className="mt-3 flex justify-end">
        <Button
          type="button"
          size="xs"
          disabled={responding || disabled || response.length === 0}
          onClick={() => onRespond(item, { status: "resolved", response })}
        >
          {responding ? <T>Responding</T> : <T>Submit answer</T>}
        </Button>
      </div>
    </article>
  );
}

function QuestionCard(props: {
  readonly item: BotInboxItem;
  readonly context: BotInboxThreadContext | undefined;
  readonly responding: boolean;
  readonly disabled: boolean;
  readonly onOpenThread: (item: BotInboxItem) => void;
  readonly onRespond: BotInboxStripProps["onRespond"];
}) {
  const details = questionDetails(props.item);
  return details.questions.length > 0 ? (
    <FullQuestionCard
      {...props}
      questions={details.questions}
      dismissible={details.dismissible}
      responseCapability={details.responseCapability}
      responseMode={details.responseMode}
    />
  ) : (
    <FallbackQuestionCard
      item={props.item}
      context={props.context}
      question={details.question}
      choices={details.choices}
      responding={props.responding}
      disabled={props.disabled}
      onOpenThread={props.onOpenThread}
      onRespond={props.onRespond}
    />
  );
}

const UPDATE_PRESENTATION = {
  pr_update: { icon: GitBranchIcon, className: "border-border bg-card text-card-foreground" },
  run_completed: {
    icon: CircleCheckIcon,
    className: "border-success/30 bg-success-surface text-success-foreground",
  },
  run_failed: {
    icon: CircleXIcon,
    className: "border-error/30 bg-error-surface text-error-foreground",
  },
  handoff: { icon: ArrowRightLeftIcon, className: "border-border bg-card text-card-foreground" },
} as const;

function UpdateChip({
  item,
  context,
  disabled,
  onOpenThread,
  onRespond,
}: {
  readonly item: BotInboxItem;
  readonly context: BotInboxThreadContext | undefined;
  readonly disabled: boolean;
  readonly onOpenThread: (item: BotInboxItem) => void;
  readonly onRespond: BotInboxStripProps["onRespond"];
}) {
  const gt = useGT();
  const presentation =
    item.kind === "pr_update" ||
    item.kind === "run_completed" ||
    item.kind === "run_failed" ||
    item.kind === "handoff"
      ? UPDATE_PRESENTATION[item.kind]
      : UPDATE_PRESENTATION.handoff;
  const Icon = presentation.icon;
  return (
    <article className={cn("rounded-md border p-2", presentation.className)}>
      <div className="flex min-w-0 items-start gap-2">
        <Icon aria-hidden className="mt-0.5 size-3.5 shrink-0" />
        <div className="min-w-0 flex-1">
          <p className="truncate text-xs font-medium">{item.title}</p>
          {item.summary ? (
            <p className="mt-0.5 line-clamp-2 text-2xs text-muted-foreground">{item.summary}</p>
          ) : null}
          {context?.title ? (
            <p className="mt-0.5 truncate text-2xs text-muted-foreground">{context.title}</p>
          ) : null}
        </div>
      </div>
      <div className="mt-2 flex justify-end gap-1.5">
        <Button type="button" size="xs" variant="outline" onClick={() => onOpenThread(item)}>
          <T>Open thread</T>
        </Button>
        <Button
          type="button"
          size="xs"
          variant="ghost-muted"
          disabled={disabled}
          aria-label={gt("Dismiss update")}
          onClick={() => onRespond(item, { status: "dismissed" })}
        >
          <T>Dismiss</T>
        </Button>
      </div>
    </article>
  );
}

export function BotInboxStrip({
  items,
  threadContextByThreadId,
  respondingItemIds,
  disabled = false,
  onOpenThread,
  onRespond,
}: BotInboxStripProps) {
  const gt = useGT();
  const [updatesExpanded, setUpdatesExpanded] = useState(false);
  const pendingItems = items.filter((item) => item.status === "pending");
  const approvals = pendingItems.filter((item) => item.kind === "permission_approval");
  const questions = pendingItems.filter((item) => item.kind === "user_question");
  const updates = pendingItems.filter(
    (item) =>
      item.kind === "pr_update" ||
      item.kind === "run_completed" ||
      item.kind === "run_failed" ||
      item.kind === "handoff",
  );
  const contextFor = (item: BotInboxItem) => threadContextByThreadId?.(item.threadId);
  if (pendingItems.length === 0) return null;
  return (
    <section aria-label={gt("Bot inbox")} className="space-y-3">
      {approvals.length + questions.length > 0 ? (
        <div className="space-y-2">
          <div className="flex items-center gap-2">
            <h2 className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
              <T>Action required</T>
            </h2>
            <Badge size="sm" variant="warning">
              {approvals.length + questions.length}
            </Badge>
          </div>
          {approvals.map((item) => (
            <ApprovalCard
              key={item.id}
              item={item}
              context={contextFor(item)}
              responding={respondingItemIds?.has(item.id) === true}
              disabled={disabled}
              onOpenThread={onOpenThread}
              onRespond={onRespond}
            />
          ))}
          {questions.map((item) => (
            <QuestionCard
              key={item.id}
              item={item}
              context={contextFor(item)}
              responding={respondingItemIds?.has(item.id) === true}
              disabled={disabled}
              onOpenThread={onOpenThread}
              onRespond={onRespond}
            />
          ))}
        </div>
      ) : null}
      {updates.length > 0 ? (
        <Collapsible open={updatesExpanded} onOpenChange={setUpdatesExpanded}>
          <CollapsibleTrigger className="flex w-full cursor-pointer items-center gap-2 rounded-md px-1 py-1 text-left text-xs font-semibold uppercase tracking-wide text-muted-foreground outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring">
            <span className="min-w-0 flex-1 truncate">
              <T>Recent updates</T>
            </span>
            <Badge size="sm" variant="outline">
              {updates.length}
            </Badge>
            <ChevronDownIcon
              aria-hidden
              className={cn("size-3.5 transition-transform", updatesExpanded && "rotate-180")}
            />
          </CollapsibleTrigger>
          <CollapsiblePanel>
            <div className="grid gap-2 pt-2 sm:grid-cols-2">
              {updates.map((item) => (
                <UpdateChip
                  key={item.id}
                  item={item}
                  context={contextFor(item)}
                  disabled={disabled}
                  onOpenThread={onOpenThread}
                  onRespond={onRespond}
                />
              ))}
            </div>
          </CollapsiblePanel>
        </Collapsible>
      ) : null}
    </section>
  );
}
