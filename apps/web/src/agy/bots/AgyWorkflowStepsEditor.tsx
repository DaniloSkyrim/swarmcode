import { squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import type {
  AgyWorkflowReplayResult,
  AgyWorkflowStep,
  AgyWorkflowStepReplayResult,
  BotId,
  BotPlaybook,
  EnvironmentId,
  PreviewAutomationWorkflowStep,
} from "@t3tools/contracts";
import { T, useGT, Var } from "gt-react";
import {
  AlertTriangleIcon,
  ArrowDownIcon,
  ArrowUpIcon,
  CheckCircle2Icon,
  LockIcon,
  PlayIcon,
  PlusIcon,
  SaveIcon,
  ShieldAlertIcon,
  Trash2Icon,
  XCircleIcon,
} from "lucide-react";
import { useState } from "react";

import { Alert, AlertDescription, AlertTitle } from "~/components/ui/alert";
import { Badge } from "~/components/ui/badge";
import { Button } from "~/components/ui/button";
import { Input } from "~/components/ui/input";
import { Label } from "~/components/ui/label";
import {
  Select,
  SelectItem,
  SelectPopup,
  SelectTrigger,
  SelectValue,
} from "~/components/ui/select";
import { Switch } from "~/components/ui/switch";
import {
  useAgyBotsV2Available,
  useAgyPlaybookVersions,
  useReplayAgyWorkflow,
  useUpdateAgyWorkflowSteps,
} from "~/state/agyBotsV2";
import { setAgyNeedsYouDrawerOpen } from "~/state/agyNeedsYou";

function errorMessageOf(error: unknown, fallback: string): string {
  if (error instanceof Error && error.message.trim().length > 0) return error.message;
  if (typeof error === "string" && error.trim().length > 0) return error;
  return fallback;
}

function summarizeLocators(step: AgyWorkflowStep): readonly string[] {
  const parts: string[] = [];
  if (step.dataTestId) parts.push(`data-testid="${step.dataTestId}"`);
  if (step.role) parts.push(`role=${step.role}`);
  if (step.ariaLabel) parts.push(`aria="${step.ariaLabel}"`);
  if (step.placeholder) parts.push(`placeholder="${step.placeholder}"`);
  if (step.text) parts.push(`text="${step.text}"`);
  if (step.selector) parts.push(`css=${step.selector}`);
  return parts;
}

function stepResultBadgeVariant(status: AgyWorkflowStepReplayResult["status"]) {
  if (status === "passed") return "success" as const;
  if (status === "failed") return "destructive" as const;
  if (status === "waiting_human_auth") return "warning" as const;
  return "secondary" as const;
}

type RecordedWorkflowStepInput = PreviewAutomationWorkflowStep & {
  readonly text?: string | undefined;
  readonly sensitiveRedacted?: boolean | undefined;
};

function buildRecordedStepLabel(step: RecordedWorkflowStepInput, index: number): string {
  const target =
    step.ariaLabel?.trim() ||
    step.placeholder?.trim() ||
    step.text?.trim() ||
    step.dataTestId?.trim() ||
    step.role?.trim() ||
    step.selector?.trim() ||
    step.url.trim();
  const raw = target.length > 0 ? `${step.action}: ${target}` : `Step ${index + 1}: ${step.action}`;
  return raw.slice(0, 200);
}

/**
 * Converts recorded Show Me browser workflow steps into structured `AgyWorkflowStep[]`
 * while preserving every Playwright semantic locator and sensitive redaction marker.
 */
export function convertRecordedWorkflowSteps(
  steps: readonly RecordedWorkflowStepInput[],
): AgyWorkflowStep[] {
  return steps.map((step, index) => {
    const redacted =
      step.sensitiveRedacted === true ||
      (typeof step.value === "string" && step.value.includes("[REDACTED]"));
    return {
      action: step.action,
      url: step.url,
      timestamp: step.timestamp || new Date().toISOString(),
      ...(step.role !== undefined ? { role: step.role } : {}),
      ...(step.ariaLabel !== undefined ? { ariaLabel: step.ariaLabel } : {}),
      ...(step.placeholder !== undefined ? { placeholder: step.placeholder } : {}),
      ...(step.dataTestId !== undefined ? { dataTestId: step.dataTestId } : {}),
      ...(step.selector !== undefined ? { selector: step.selector } : {}),
      ...(step.event !== undefined ? { event: step.event } : {}),
      ...(step.value !== undefined ? { value: step.value } : {}),
      ...(step.checked !== undefined ? { checked: step.checked } : {}),
      ...(step.text !== undefined ? { text: step.text } : {}),
      ...(redacted ? { sensitiveRedacted: true } : {}),
      stepId: `step-${index + 1}`,
      enabled: true,
      label: buildRecordedStepLabel(step, index),
    };
  });
}

export interface AgyWorkflowStepsEditorProps {
  readonly environmentId: EnvironmentId | null;
  readonly botId: BotId | null;
  readonly playbookSlug: string;
  readonly initialSteps: readonly AgyWorkflowStep[];
  readonly version?: number | undefined;
  readonly onStepsSaved?: ((steps: readonly AgyWorkflowStep[]) => void) | undefined;
}

export function AgyWorkflowStepsEditor({
  environmentId,
  botId,
  playbookSlug,
  initialSteps,
  version,
  onStepsSaved,
}: AgyWorkflowStepsEditorProps) {
  const gt = useGT();
  const available = useAgyBotsV2Available(environmentId);
  const updateSteps = useUpdateAgyWorkflowSteps(environmentId);
  const replayWorkflow = useReplayAgyWorkflow(environmentId);

  const [stepsOverride, setStepsOverride] = useState<readonly AgyWorkflowStep[] | null>(null);
  const [savedState, setSavedState] = useState<{
    readonly steps: readonly AgyWorkflowStep[];
    readonly version: number;
  } | null>(null);
  const [changeNote, setChangeNote] = useState("");
  const [paramValues, setParamValues] = useState<Record<string, string>>({});
  const [saving, setSaving] = useState(false);
  const [replaying, setReplaying] = useState(false);
  const [replayResult, setReplayResult] = useState<AgyWorkflowReplayResult | null>(null);
  const [feedback, setFeedback] = useState<{
    readonly tone: "error" | "info";
    readonly message: string;
  } | null>(null);

  if (!available || environmentId === null || botId === null) return null;

  const activeSavedSteps =
    savedState !== null && (version === undefined || version <= savedState.version)
      ? savedState.steps
      : null;
  const steps = stepsOverride ?? activeSavedSteps ?? initialSteps;
  const dirty = stepsOverride !== null;

  const parameterNames: string[] = [];
  for (const step of steps) {
    if (step.parameterName && !parameterNames.includes(step.parameterName)) {
      parameterNames.push(step.parameterName);
    }
  }

  const resultByStepId = new Map<string, AgyWorkflowStepReplayResult>();
  if (replayResult) {
    for (const stepResult of replayResult.stepResults) {
      resultByStepId.set(stepResult.stepId, stepResult);
    }
  }

  const updateStepAt = (index: number, updater: (step: AgyWorkflowStep) => AgyWorkflowStep) => {
    const next = steps.map((step, i) => (i === index ? updater(step) : step));
    setStepsOverride(next);
    setFeedback(null);
  };

  const moveStep = (index: number, direction: -1 | 1) => {
    const target = index + direction;
    if (target < 0 || target >= steps.length) return;
    const next = [...steps];
    const current = next[index]!;
    next[index] = next[target]!;
    next[target] = current;
    setStepsOverride(next);
    setFeedback(null);
  };

  const handleAddStep = () => {
    const nextIndex = steps.length + 1;
    const lastUrl = steps.at(-1)?.url?.trim();
    const nextStep: AgyWorkflowStep = {
      stepId: `step-${Date.now()}-${nextIndex}`,
      action: "navigate",
      url: lastUrl && lastUrl.length > 0 ? lastUrl : "https://example.com",
      timestamp: new Date().toISOString(),
      enabled: true,
      label: gt`Step ${{ stepNumber: nextIndex }}`,
    };
    setStepsOverride([...steps, nextStep]);
    setFeedback(null);
  };

  const removeStepAt = (index: number) => {
    const next = steps.filter((_, currentIndex) => currentIndex !== index);
    setStepsOverride(next);
    setFeedback(null);
  };

  const handleSave = async () => {
    setSaving(true);
    setFeedback(null);
    const trimmedNote = changeNote.trim();
    const result = await updateSteps.run({
      botId,
      playbookSlug,
      steps: [...steps],
      ...(trimmedNote.length > 0 ? { changeNote: trimmedNote } : {}),
    });
    setSaving(false);
    if (result._tag === "Failure") {
      setFeedback({
        tone: "error",
        message: errorMessageOf(
          squashAtomCommandFailure(result),
          gt`Failed to save workflow steps.`,
        ),
      });
      return;
    }
    const persistedSteps =
      result._tag === "Success" ? (result.value.version.steps ?? [...steps]) : [...steps];
    const persistedVersion =
      result._tag === "Success" ? result.value.version.version : (version ?? 1);
    setSavedState({ steps: persistedSteps, version: persistedVersion });
    setStepsOverride(null);
    setChangeNote("");
    onStepsSaved?.(persistedSteps);
    setFeedback({ tone: "info", message: gt`Workflow steps saved as a new playbook version.` });
  };

  const handleReplay = async () => {
    setReplaying(true);
    setFeedback(null);
    const parameters: Record<string, string> = {};
    for (const name of parameterNames) {
      const value = paramValues[name];
      if (value !== undefined && value.length > 0) {
        parameters[name] = value;
      }
    }
    const result = await replayWorkflow.run({
      botId,
      playbookSlug,
      ...(version !== undefined ? { version } : {}),
      ...(Object.keys(parameters).length > 0 ? { parameters } : {}),
    });
    setReplaying(false);
    if (result._tag === "Failure") {
      setFeedback({
        tone: "error",
        message: errorMessageOf(squashAtomCommandFailure(result), gt`Workflow replay failed.`),
      });
      return;
    }
    if (result._tag === "Success") {
      setReplayResult(result.value);
    }
  };

  return (
    <div className="space-y-3" data-slot="workflow-steps-editor">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <h4 className="text-xs font-semibold text-foreground">{gt`Show Me v2 Workflow Steps`}</h4>
          <Badge variant="secondary" size="sm">
            {steps.length}
          </Badge>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Button
            size="xs"
            variant="outline"
            disabled={saving || !updateSteps.allowed}
            onClick={handleAddStep}
          >
            <PlusIcon aria-hidden />
            {gt`Add Step`}
          </Button>
          <Button
            size="xs"
            variant="secondary"
            disabled={replaying || !replayWorkflow.allowed || steps.length === 0}
            onClick={() => {
              void handleReplay();
            }}
          >
            <PlayIcon aria-hidden />
            {replaying ? gt`Replaying...` : gt`Test / Replay`}
          </Button>
          <Button
            size="xs"
            variant="default"
            disabled={saving || !updateSteps.allowed || !dirty}
            onClick={() => {
              void handleSave();
            }}
          >
            <SaveIcon aria-hidden />
            {gt`Save Steps`}
          </Button>
        </div>
      </div>

      {parameterNames.length > 0 ? (
        <div className="space-y-2 rounded-lg border border-border/70 bg-muted/20 p-2.5">
          <p className="text-xs font-medium text-foreground">{gt`Replay Parameters`}</p>
          <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
            {parameterNames.map((paramName) => (
              <div key={paramName} className="space-y-1">
                <Label htmlFor={`wf-param-${paramName}`}>{`{{${paramName}}}`}</Label>
                <Input
                  id={`wf-param-${paramName}`}
                  size="sm"
                  value={paramValues[paramName] ?? ""}
                  onChange={(event) =>
                    setParamValues((prev) => ({ ...prev, [paramName]: event.target.value }))
                  }
                  placeholder={gt`Enter runtime value...`}
                />
              </div>
            ))}
          </div>
        </div>
      ) : null}

      {replayResult !== null ? (
        replayResult.status === "waiting_human_auth" ? (
          <Alert variant="warning">
            <ShieldAlertIcon aria-hidden />
            <AlertTitle>{gt`Replay paused for human authentication`}</AlertTitle>
            <AlertDescription>
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span>
                  {gt`Complete the interactive browser handoff in Needs You to continue this replay.`}
                </span>
                <Button size="xs" variant="default" onClick={() => setAgyNeedsYouDrawerOpen(true)}>
                  {gt`Open Needs You`}
                </Button>
              </div>
            </AlertDescription>
          </Alert>
        ) : replayResult.status === "completed" ? (
          <Alert variant="success">
            <CheckCircle2Icon aria-hidden />
            <AlertDescription>
              <T>
                Replay completed (<Var>{replayResult.completedSteps}</Var>/
                <Var>{replayResult.totalSteps}</Var> steps).
              </T>
            </AlertDescription>
          </Alert>
        ) : (
          <Alert variant="error">
            <XCircleIcon aria-hidden />
            <AlertDescription>
              {replayResult.error ?? gt`Workflow replay failed on a step.`}
            </AlertDescription>
          </Alert>
        )
      ) : null}

      {feedback !== null ? (
        <Alert variant={feedback.tone === "error" ? "error" : "info"}>
          <AlertDescription>{feedback.message}</AlertDescription>
        </Alert>
      ) : null}

      {steps.length === 0 ? (
        <p className="rounded-lg border border-dashed border-border p-4 text-xs text-muted-foreground">
          {gt`No recorded browser workflow steps on this playbook version.`}
        </p>
      ) : (
        <div className="space-y-2">
          {steps.map((step, index) => {
            const locators = summarizeLocators(step);
            const stepResult = resultByStepId.get(step.stepId);
            return (
              <div
                key={step.stepId}
                data-step-id={step.stepId}
                className="space-y-2 rounded-lg border border-border bg-card p-3"
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex min-w-0 flex-1 items-center gap-2">
                    <Badge variant="outline" size="sm">
                      #{index + 1}
                    </Badge>
                    <Badge variant="secondary" size="sm">
                      {step.action}
                    </Badge>
                    {step.sensitiveRedacted ? (
                      <Badge variant="warning" size="sm">
                        <LockIcon aria-hidden />
                        {gt`Redacted`}
                      </Badge>
                    ) : null}
                    {stepResult ? (
                      <Badge variant={stepResultBadgeVariant(stepResult.status)} size="sm">
                        {stepResult.status} · {stepResult.durationMs}ms
                      </Badge>
                    ) : null}
                  </div>
                  <div className="flex items-center gap-1.5">
                    <Switch
                      checked={step.enabled}
                      aria-label={gt`Enable step`}
                      onCheckedChange={(checked) =>
                        updateStepAt(index, (current) => ({ ...current, enabled: checked }))
                      }
                    />
                    <Button
                      size="icon-xs"
                      variant="ghost"
                      disabled={index === 0}
                      aria-label={gt`Move step up`}
                      onClick={() => moveStep(index, -1)}
                    >
                      <ArrowUpIcon aria-hidden />
                    </Button>
                    <Button
                      size="icon-xs"
                      variant="ghost"
                      disabled={index === steps.length - 1}
                      aria-label={gt`Move step down`}
                      onClick={() => moveStep(index, 1)}
                    >
                      <ArrowDownIcon aria-hidden />
                    </Button>
                    <Button
                      size="icon-xs"
                      variant="ghost"
                      disabled={saving || !updateSteps.allowed}
                      aria-label={gt`Remove step`}
                      onClick={() => removeStepAt(index)}
                    >
                      <Trash2Icon aria-hidden />
                    </Button>
                  </div>
                </div>

                <div className="grid grid-cols-1 gap-2 sm:grid-cols-12">
                  <div className="space-y-1 sm:col-span-5">
                    <Label htmlFor={`step-label-${step.stepId}`}>{gt`Step label`}</Label>
                    <Input
                      id={`step-label-${step.stepId}`}
                      size="sm"
                      value={step.label}
                      onChange={(event) =>
                        updateStepAt(index, (current) => ({
                          ...current,
                          label: event.target.value,
                        }))
                      }
                    />
                  </div>
                  <div className="space-y-1 sm:col-span-4">
                    <Label htmlFor={`step-param-${step.stepId}`}>{gt`Parameter ({{var}})`}</Label>
                    <Input
                      id={`step-param-${step.stepId}`}
                      size="sm"
                      value={step.parameterName ?? ""}
                      placeholder="query_term"
                      onChange={(event) => {
                        const raw = event.target.value.trim();
                        updateStepAt(index, (current) => {
                          if (raw.length === 0) {
                            const { parameterName: _removed, ...rest } = current;
                            return rest;
                          }
                          return { ...current, parameterName: raw };
                        });
                      }}
                    />
                  </div>
                  <div className="space-y-1 sm:col-span-3">
                    <Label htmlFor={`step-wait-${step.stepId}`}>{gt`Wait after (ms)`}</Label>
                    <Input
                      id={`step-wait-${step.stepId}`}
                      size="sm"
                      type="number"
                      min={0}
                      max={60_000}
                      value={step.waitAfterMs ?? 0}
                      onChange={(event) => {
                        const parsed = Number(event.target.value);
                        const clamped = Number.isFinite(parsed)
                          ? Math.max(0, Math.min(60_000, Math.round(parsed)))
                          : 0;
                        updateStepAt(index, (current) => ({ ...current, waitAfterMs: clamped }));
                      }}
                    />
                  </div>
                </div>

                <div className="flex flex-wrap items-center gap-1.5 text-2xs text-muted-foreground">
                  <span className="truncate font-mono">{step.url}</span>
                  {locators.map((locator) => (
                    <Badge key={locator} variant="outline" size="sm">
                      {locator}
                    </Badge>
                  ))}
                </div>

                {stepResult?.error ? (
                  <p className="flex items-center gap-1.5 text-xs text-destructive-foreground">
                    <AlertTriangleIcon aria-hidden className="size-3.5 shrink-0" />
                    <span>{stepResult.error}</span>
                  </p>
                ) : null}
              </div>
            );
          })}
        </div>
      )}

      {dirty ? (
        <div className="space-y-1">
          <Label htmlFor="workflow-steps-change-note">{gt`Version note (optional)`}</Label>
          <Input
            id="workflow-steps-change-note"
            size="sm"
            value={changeNote}
            onChange={(event) => setChangeNote(event.target.value)}
            placeholder={gt`Describe what changed in these steps...`}
          />
        </div>
      ) : null}
    </div>
  );
}

export interface ConnectedAgyWorkflowStepsEditorProps {
  readonly environmentId: EnvironmentId | null;
  readonly botId: BotId | null;
  readonly playbooks: readonly Pick<BotPlaybook, "slug" | "title">[];
  readonly initialPlaybookSlug?: string | null | undefined;
}

export function ConnectedAgyWorkflowStepsEditor({
  environmentId,
  botId,
  playbooks,
  initialPlaybookSlug,
}: ConnectedAgyWorkflowStepsEditorProps) {
  const gt = useGT();
  const available = useAgyBotsV2Available(environmentId);
  const [selectedSlug, setSelectedSlug] = useState<string | null>(initialPlaybookSlug ?? null);

  const activePlaybook =
    playbooks.find((entry) => entry.slug === selectedSlug) ?? playbooks[0] ?? null;
  const versionsQuery = useAgyPlaybookVersions(
    environmentId,
    available && botId !== null && activePlaybook !== null
      ? { botId, playbookSlug: activePlaybook.slug, limit: 10 }
      : null,
  );

  if (!available || environmentId === null || botId === null || activePlaybook === null) {
    return null;
  }

  const versions = versionsQuery.data?.versions ?? [];
  const latestVersion = versions[0] ?? null;
  const fetchedSteps = latestVersion?.steps ?? [];

  return (
    <div
      className="mt-4 space-y-3 rounded-lg border border-border bg-card p-3"
      data-slot="connected-workflow-steps-editor"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <Label htmlFor="connected-workflow-playbook-select">{gt`Workflow Playbook`}</Label>
        <div className="min-w-44 flex-1 sm:max-w-xs">
          <Select
            value={activePlaybook.slug}
            onValueChange={(value) => {
              if (value !== null) setSelectedSlug(value);
            }}
          >
            <SelectTrigger
              id="connected-workflow-playbook-select"
              size="sm"
              aria-label={gt`Select playbook for workflow steps`}
            >
              <SelectValue />
            </SelectTrigger>
            <SelectPopup>
              {playbooks.map((playbook) => (
                <SelectItem key={playbook.slug} value={playbook.slug}>
                  {playbook.title || playbook.slug}
                </SelectItem>
              ))}
            </SelectPopup>
          </Select>
        </div>
      </div>

      {versionsQuery.isPending && versions.length === 0 ? (
        <p className="text-xs text-muted-foreground">{gt`Loading saved workflow steps...`}</p>
      ) : (
        <AgyWorkflowStepsEditor
          key={activePlaybook.slug}
          environmentId={environmentId}
          botId={botId}
          playbookSlug={activePlaybook.slug}
          initialSteps={fetchedSteps}
          version={latestVersion?.version}
          onStepsSaved={() => {
            versionsQuery.refresh();
          }}
        />
      )}
    </div>
  );
}
