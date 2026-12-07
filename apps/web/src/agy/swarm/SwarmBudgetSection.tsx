import { useAtomValue } from "@effect/atom-react";
import { computeSwarmBudgetBurn } from "@t3tools/client-runtime/agy/selectors";
import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import {
  defaultAgyOperationalBudget,
  type AgyBudgetExceedAction,
  type AgyOperationalBudget,
  type AgySwarmSnapshot,
  type ScopedThreadRef,
} from "@t3tools/contracts";
import { msg, T, useGT, useMessages, type Msg } from "gt-react";
import { AlertTriangleIcon, GaugeIcon, SlidersHorizontalIcon } from "lucide-react";
import { useId, useState } from "react";

import { Badge } from "~/components/ui/badge";
import { Button } from "~/components/ui/button";
import { Checkbox } from "~/components/ui/checkbox";
import {
  Dialog,
  DialogAction,
  DialogClose,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "~/components/ui/dialog";
import { Input } from "~/components/ui/input";
import { Label } from "~/components/ui/label";
import {
  Select,
  SelectItem,
  SelectPopup,
  SelectTrigger,
  SelectValue,
} from "~/components/ui/select";
import { toastManager } from "~/components/ui/toast";
import { cn } from "~/lib/utils";
import { agySwarmEnvironment } from "~/state/agySwarm";
import { useOrchestrationCommand } from "~/state/use-orchestration-command";
import {
  budgetBadgeVariant,
  formatCompactTokens,
  formatDurationCompact,
  formatUsd,
  parseOptionalPositiveFloat,
  parseOptionalPositiveInt,
} from "./swarmFormatters";

const BUDGET_STATUS_LABELS: Readonly<Record<"ok" | "warning" | "exceeded", string | Msg>> = {
  ok: msg("Healthy"),
  warning: msg("Near limit"),
  exceeded: msg("Exceeded"),
};

const EXCEED_ACTION_LABELS: Readonly<Record<AgyBudgetExceedAction, string | Msg>> = {
  warn: msg("Warn only"),
  pause_and_ask: msg("Pause and ask"),
  stop: msg("Stop run"),
};

const EXCEED_ACTIONS: readonly AgyBudgetExceedAction[] = ["warn", "pause_and_ask", "stop"];

interface BudgetDraft {
  readonly maxTokensPerRun: string;
  readonly maxTurnsPerRun: string;
  readonly maxDurationSec: string;
  readonly maxDailySpendUsd: string;
  readonly warningThresholdPct: string;
  readonly onExceed: AgyBudgetExceedAction;
}

function budgetToDraft(budget: AgyOperationalBudget | null | undefined): BudgetDraft {
  const base = budget ?? defaultAgyOperationalBudget();
  return {
    maxTokensPerRun: base.maxTokensPerRun !== null ? String(base.maxTokensPerRun) : "",
    maxTurnsPerRun: base.maxTurnsPerRun !== null ? String(base.maxTurnsPerRun) : "",
    maxDurationSec: base.maxDurationSec !== null ? String(base.maxDurationSec) : "",
    maxDailySpendUsd: base.maxDailySpendUsd !== null ? String(base.maxDailySpendUsd) : "",
    warningThresholdPct: String(base.warningThresholdPct),
    onExceed: base.onExceed,
  };
}

function draftToBudget(draft: BudgetDraft): AgyOperationalBudget | null {
  const maxTokensPerRun = parseOptionalPositiveInt(draft.maxTokensPerRun);
  const maxTurnsPerRun = parseOptionalPositiveInt(draft.maxTurnsPerRun);
  const maxDurationSec = parseOptionalPositiveInt(draft.maxDurationSec);
  const maxDailySpendUsd = parseOptionalPositiveFloat(draft.maxDailySpendUsd);
  if (
    maxTokensPerRun === null &&
    maxTurnsPerRun === null &&
    maxDurationSec === null &&
    maxDailySpendUsd === null
  ) {
    return null;
  }
  const rawThreshold = parseOptionalPositiveInt(draft.warningThresholdPct) ?? 80;
  const warningThresholdPct = Math.max(50, Math.min(99, rawThreshold));
  return {
    maxTokensPerRun,
    maxTurnsPerRun,
    maxDurationSec,
    maxDailyTokens: null,
    maxDailySpendUsd,
    warningThresholdPct,
    onExceed: draft.onExceed,
  };
}

function BudgetFieldsGroup(props: {
  readonly idPrefix: string;
  readonly title: string;
  readonly draft: BudgetDraft;
  readonly disabled: boolean;
  readonly onChange: (next: BudgetDraft) => void;
}) {
  const gt = useGT();
  const resolve = useMessages();
  return (
    <div className="flex flex-col gap-2.5 rounded-lg border border-border/60 bg-muted/20 p-3">
      <span className="text-xs font-semibold text-foreground">{props.title}</span>
      <div className="grid grid-cols-2 gap-2">
        <div className="flex flex-col gap-1">
          <Label htmlFor={`${props.idPrefix}-tokens`}>
            <T>Max tokens</T>
          </Label>
          <Input
            id={`${props.idPrefix}-tokens`}
            size="sm"
            inputMode="numeric"
            value={props.draft.maxTokensPerRun}
            disabled={props.disabled}
            placeholder={gt`Unlimited`}
            onChange={(event) =>
              props.onChange({ ...props.draft, maxTokensPerRun: event.currentTarget.value })
            }
          />
        </div>
        <div className="flex flex-col gap-1">
          <Label htmlFor={`${props.idPrefix}-turns`}>
            <T>Max turns</T>
          </Label>
          <Input
            id={`${props.idPrefix}-turns`}
            size="sm"
            inputMode="numeric"
            value={props.draft.maxTurnsPerRun}
            disabled={props.disabled}
            placeholder={gt`Unlimited`}
            onChange={(event) =>
              props.onChange({ ...props.draft, maxTurnsPerRun: event.currentTarget.value })
            }
          />
        </div>
        <div className="flex flex-col gap-1">
          <Label htmlFor={`${props.idPrefix}-duration`}>
            <T>Max duration (sec)</T>
          </Label>
          <Input
            id={`${props.idPrefix}-duration`}
            size="sm"
            inputMode="numeric"
            value={props.draft.maxDurationSec}
            disabled={props.disabled}
            placeholder={gt`Unlimited`}
            onChange={(event) =>
              props.onChange({ ...props.draft, maxDurationSec: event.currentTarget.value })
            }
          />
        </div>
        <div className="flex flex-col gap-1">
          <Label htmlFor={`${props.idPrefix}-spend`}>
            <T>Max spend (USD)</T>
          </Label>
          <Input
            id={`${props.idPrefix}-spend`}
            size="sm"
            inputMode="decimal"
            value={props.draft.maxDailySpendUsd}
            disabled={props.disabled}
            placeholder={gt`Unlimited`}
            onChange={(event) =>
              props.onChange({ ...props.draft, maxDailySpendUsd: event.currentTarget.value })
            }
          />
        </div>
        <div className="flex flex-col gap-1">
          <Label htmlFor={`${props.idPrefix}-warn`}>
            <T>Warning %</T>
          </Label>
          <Input
            id={`${props.idPrefix}-warn`}
            size="sm"
            inputMode="numeric"
            value={props.draft.warningThresholdPct}
            disabled={props.disabled}
            placeholder="80"
            onChange={(event) =>
              props.onChange({ ...props.draft, warningThresholdPct: event.currentTarget.value })
            }
          />
        </div>
        <div className="flex flex-col gap-1">
          <Label htmlFor={`${props.idPrefix}-action`}>
            <T>On exceed</T>
          </Label>
          <Select
            value={props.draft.onExceed}
            disabled={props.disabled}
            onValueChange={(value) => {
              if (value === "warn" || value === "pause_and_ask" || value === "stop") {
                props.onChange({ ...props.draft, onExceed: value });
              }
            }}
          >
            <SelectTrigger id={`${props.idPrefix}-action`} size="sm">
              <SelectValue>{resolve(EXCEED_ACTION_LABELS[props.draft.onExceed])}</SelectValue>
            </SelectTrigger>
            <SelectPopup>
              {EXCEED_ACTIONS.map((action) => (
                <SelectItem key={action} value={action}>
                  {resolve(EXCEED_ACTION_LABELS[action])}
                </SelectItem>
              ))}
            </SelectPopup>
          </Select>
        </div>
      </div>
    </div>
  );
}

export function SwarmBudgetSection(props: {
  readonly swarm: AgySwarmSnapshot;
  readonly threadRef: ScopedThreadRef;
}) {
  const gt = useGT();
  const resolve = useMessages();
  const idBase = useId();
  const [modalOpen, setModalOpen] = useState(false);
  const [swarmDraft, setSwarmDraft] = useState<BudgetDraft>(() =>
    budgetToDraft(props.swarm.plan?.budgets?.swarm),
  );
  const [workerDraft, setWorkerDraft] = useState<BudgetDraft>(() =>
    budgetToDraft(props.swarm.plan?.budgets?.defaultWorker),
  );
  const [resetExceeded, setResetExceeded] = useState(false);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);

  const canUpdateBudgets = useAtomValue(
    agySwarmEnvironment.updateBudgets.permissionAtom(props.threadRef.environmentId),
  );
  const updateBudgets = useOrchestrationCommand(agySwarmEnvironment.updateBudgets, {
    label: "update swarm budgets",
  });

  const burn = computeSwarmBudgetBurn(props.swarm);
  const maxPct = burn.swarm?.maxPercent ?? 0;
  const clampedPct = Math.round(
    burn.swarm?.clampedMaxPercent ?? Math.max(0, Math.min(100, maxPct)),
  );
  const hasAnyBudget =
    burn.swarmBudget !== null ||
    props.swarm.plan?.budgets?.defaultWorker !== undefined ||
    burn.overallStatus !== "ok";
  const hasUsage = burn.totalTokens > 0 || burn.totalTurns > 0 || burn.totalEstimatedCostUsd > 0;

  if (!hasAnyBudget && !hasUsage && !canUpdateBudgets) {
    return null;
  }

  const openModal = () => {
    setSwarmDraft(budgetToDraft(props.swarm.plan?.budgets?.swarm));
    setWorkerDraft(budgetToDraft(props.swarm.plan?.budgets?.defaultWorker));
    setResetExceeded(burn.overallStatus === "exceeded");
    setSaveError(null);
    setModalOpen(true);
  };

  const handleSave = async () => {
    if (saving) return;
    setSaving(true);
    setSaveError(null);
    const result = await updateBudgets({
      environmentId: props.threadRef.environmentId,
      input: {
        threadId: props.threadRef.threadId,
        swarm: draftToBudget(swarmDraft),
        defaultWorker: draftToBudget(workerDraft),
        ...(resetExceeded ? { resetExceeded: true } : {}),
      },
    });
    setSaving(false);
    if (result._tag === "Failure") {
      if (isAtomCommandInterrupted(result)) return;
      setSaveError(
        thrownErrorMessage(squashAtomCommandFailure(result), resolve) ??
          gt`Could not update swarm budgets.`,
      );
      return;
    }
    toastManager.add({
      type: "success",
      title: gt`Updated swarm budgets`,
      description: result.value.message,
    });
    setModalOpen(false);
  };

  const barToneClass =
    burn.overallStatus === "exceeded"
      ? "bg-destructive"
      : burn.overallStatus === "warning"
        ? "bg-warning"
        : "bg-success";

  return (
    <section
      className={cn(
        "flex flex-col gap-2 rounded-xl border px-3 py-2.5",
        burn.overallStatus === "exceeded"
          ? "border-destructive/45 bg-destructive/[0.06]"
          : burn.overallStatus === "warning"
            ? "border-warning/45 bg-warning/[0.06]"
            : "border-border/65 bg-card/50",
      )}
      data-testid="swarm-overview-budget"
      data-budget-status={burn.overallStatus}
    >
      <div className="flex items-center justify-between gap-2">
        <div className="flex min-w-0 items-center gap-1.5">
          {burn.overallStatus !== "ok" ? (
            <AlertTriangleIcon
              aria-hidden
              className={cn(
                "size-3.5 shrink-0",
                burn.overallStatus === "exceeded"
                  ? "text-destructive-foreground"
                  : "text-warning-foreground",
              )}
            />
          ) : (
            <GaugeIcon aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />
          )}
          <span className="text-xs font-semibold text-foreground">
            <T>Budget burn</T>
          </span>
          <Badge variant={budgetBadgeVariant(burn.overallStatus)} size="sm">
            {resolve(BUDGET_STATUS_LABELS[burn.overallStatus])}
          </Badge>
          {burn.swarm !== null ? (
            <span className="font-mono text-2xs tabular-nums text-muted-foreground">
              {Math.round(maxPct)}%
            </span>
          ) : null}
        </div>
        {canUpdateBudgets ? (
          <Button
            type="button"
            variant="outline"
            size="micro"
            data-testid="swarm-budget-edit-button"
            onClick={openModal}
          >
            <SlidersHorizontalIcon />
            <T>Edit / Extend Budgets</T>
          </Button>
        ) : null}
      </div>

      {burn.swarm !== null ? (
        <div
          role="progressbar"
          aria-label={gt`Budget utilization`}
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={clampedPct}
          className="h-1.5 w-full overflow-hidden rounded-full bg-muted"
        >
          <div
            className={cn("h-full transition-[width]", barToneClass)}
            style={{ width: `${clampedPct}%` }}
          />
        </div>
      ) : null}

      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 font-mono text-2xs tabular-nums text-muted-foreground">
        <span>
          {gt`${{ tokens: formatCompactTokens(burn.totalTokens) }} tokens`}
          {burn.swarmBudget?.maxTokensPerRun
            ? ` / ${formatCompactTokens(burn.swarmBudget.maxTokensPerRun)}`
            : ""}
        </span>
        <span>
          {gt`${{ turns: burn.totalTurns }} turns`}
          {burn.swarmBudget?.maxTurnsPerRun ? ` / ${burn.swarmBudget.maxTurnsPerRun}` : ""}
        </span>
        {burn.totalEstimatedCostUsd > 0 || burn.swarmBudget?.maxDailySpendUsd ? (
          <span>
            {formatUsd(burn.totalEstimatedCostUsd)}
            {burn.swarmBudget?.maxDailySpendUsd
              ? ` / ${formatUsd(burn.swarmBudget.maxDailySpendUsd)}`
              : ""}
          </span>
        ) : null}
        {burn.durationSec > 0 ? <span>{formatDurationCompact(burn.durationSec)}</span> : null}
      </div>

      <Dialog open={modalOpen} onOpenChange={setModalOpen}>
        <DialogPopup>
          <DialogHeader>
            <DialogTitle>
              <T>Edit & extend swarm budgets</T>
            </DialogTitle>
            <DialogDescription>
              <T>
                Configure swarm-wide and default worker guardrails. Leave a field blank for no cap.
              </T>
            </DialogDescription>
          </DialogHeader>
          <DialogPanel>
            <div className="flex flex-col gap-3">
              <BudgetFieldsGroup
                idPrefix={`${idBase}-swarm`}
                title={gt`Swarm budget`}
                draft={swarmDraft}
                disabled={saving}
                onChange={setSwarmDraft}
              />
              <BudgetFieldsGroup
                idPrefix={`${idBase}-worker`}
                title={gt`Default worker budget`}
                draft={workerDraft}
                disabled={saving}
                onChange={setWorkerDraft}
              />
              <label className="flex items-center gap-2 text-xs text-foreground">
                <Checkbox
                  checked={resetExceeded}
                  disabled={saving}
                  onCheckedChange={(checked) => setResetExceeded(checked === true)}
                />
                <span>
                  <T>Reset exceeded status and unblock paused workers</T>
                </span>
              </label>
              {saveError ? (
                <p role="alert" className="text-xs text-destructive-foreground">
                  {saveError}
                </p>
              ) : null}
            </div>
          </DialogPanel>
          <DialogFooter>
            <DialogClose render={<Button variant="ghost" disabled={saving} />}>
              <T>Cancel</T>
            </DialogClose>
            <DialogAction
              disabled={saving}
              data-testid="swarm-budget-save-button"
              onClick={() => void handleSave()}
            >
              {saving ? <T>Saving…</T> : <T>Save budgets</T>}
            </DialogAction>
          </DialogFooter>
        </DialogPopup>
      </Dialog>
    </section>
  );
}
