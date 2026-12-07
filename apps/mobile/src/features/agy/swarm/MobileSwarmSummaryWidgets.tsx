// Fork: Swarm v2 Overview widgets (strategy badge, real DAG progress, budget burn + edit sheet,
// rich timeline, and Final Executive Summary card).
import { useAtomValue } from "@effect/atom-react";
import {
  computeSwarmBudgetBurn,
  computeSwarmProgress,
  getSwarmStrategyPreset,
  type AgyBudgetDimension,
  type AgySwarmProgressSource,
} from "@t3tools/client-runtime/agy/selectors";
import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import {
  AGY_BUDGET_WARNING_MAX_PCT,
  AGY_BUDGET_WARNING_MIN_PCT,
  type AgyBotBudgetStatus,
  type AgyBudgetExceedAction,
  type AgyOperationalBudget,
  type AgySwarmExecutiveSummary,
  type AgySwarmExecutiveSummaryStatus,
  type AgySwarmSnapshot,
  type AgySwarmStrategyMode,
  type AgySwarmTimelineEvent,
  type AgySwarmTimelineEventKind,
  type EnvironmentId,
  type ThreadId,
} from "@t3tools/contracts";
import * as Haptics from "expo-haptics";
import { msg, T, useGT, useMessages, Var, type Msg } from "gt-react-native";
import { useState } from "react";
import { Modal, ScrollView, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { AppBar } from "../../../components/ui/AppBar";
import { SymbolView, type AppSymbolName } from "../../../components/ui/AppSymbol";
import { AppText as Text, AppTextInput as TextInput } from "../../../components/ui/AppText";
import { Button } from "../../../components/ui/Button";
import { Chip } from "../../../components/ui/Chip";
import * as Dialog from "../../../components/ui/Dialog";
import { KeyboardSheetBody } from "../../../components/ui/KeyboardSheetBody";
import { ScreenContent } from "../../../components/ui/ScreenContent";
import { SegmentedControl } from "../../../components/ui/SegmentedControl";
import { cn } from "../../../lib/cn";
import { agySwarmEnvironment } from "../../../state/agySwarm";
import { useAtomCommand } from "../../../state/use-atom-command";

export interface SwarmScreenTarget {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
}

const PROGRESS_SOURCE_LABELS = {
  dag: msg({ context: "swarm progress source" })`DAG`,
  milestones: msg({ context: "swarm progress source" })`Milestones`,
  tasks: msg({ context: "swarm progress source" })`Tasks`,
  members: msg({ context: "swarm progress source" })`Members`,
} as const satisfies Record<AgySwarmProgressSource, string | Msg>;

const BUDGET_STATUS_LABELS = {
  ok: msg({ context: "swarm budget status" })`Healthy`,
  warning: msg({ context: "swarm budget status" })`Near limit`,
  exceeded: msg({ context: "swarm budget status" })`Limit exceeded`,
} as const satisfies Record<AgyBotBudgetStatus, string | Msg>;

const BUDGET_DIMENSIONS: ReadonlyArray<AgyBudgetDimension> = [
  "runTokens",
  "runTurns",
  "runDurationSec",
  "dailyTokens",
  "dailySpendUsd",
];

const BUDGET_DIMENSION_LABELS = {
  runTokens: msg({ context: "budget dimension" })`Run tokens`,
  runTurns: msg({ context: "budget dimension" })`Run turns`,
  runDurationSec: msg({ context: "budget dimension" })`Duration`,
  dailyTokens: msg({ context: "budget dimension" })`Daily tokens`,
  dailySpendUsd: msg({ context: "budget dimension" })`Daily spend`,
} as const satisfies Record<AgyBudgetDimension, string | Msg>;

const EXCEED_ACTION_LABELS = {
  warn: msg({ context: "budget exceed action" })`Warn`,
  pause_and_ask: msg({ context: "budget exceed action" })`Pause`,
  stop: msg({ context: "budget exceed action" })`Stop`,
} as const satisfies Record<AgyBudgetExceedAction, string | Msg>;

const TIMELINE_KIND_LABELS = {
  diff_landed: msg({ context: "swarm timeline event kind" })`Landed`,
  artifact: msg({ context: "swarm timeline event kind" })`Artifact`,
  screenshot: msg({ context: "swarm timeline event kind" })`Screenshot`,
  decision: msg({ context: "swarm timeline event kind" })`Decision`,
  gate: msg({ context: "swarm timeline event kind" })`Gate`,
  failover: msg({ context: "swarm timeline event kind" })`Failover`,
  recovery: msg({ context: "swarm timeline event kind" })`Recovery`,
} as const satisfies Record<AgySwarmTimelineEventKind, string | Msg>;

const TIMELINE_KIND_ICONS: Readonly<Record<AgySwarmTimelineEventKind, AppSymbolName>> = {
  diff_landed: "point.topleft.down.curvedto.point.bottomright.up",
  artifact: "doc.text",
  screenshot: "photo",
  decision: "checkmark.circle",
  gate: "exclamationmark.shield",
  failover: "arrow.left.arrow.right",
  recovery: "arrow.clockwise",
};

const EXEC_SUMMARY_STATUS_LABELS = {
  in_progress: msg({ context: "executive summary status" })`In progress`,
  completed: msg({ context: "executive summary status" })`Completed`,
  partial: msg({ context: "executive summary status" })`Partial`,
  blocked: msg({ context: "executive summary status" })`Blocked`,
} as const satisfies Record<AgySwarmExecutiveSummaryStatus, string | Msg>;

function formatCompactTokens(tokens: number): string {
  if (tokens < 1_000) return String(Math.max(0, Math.round(tokens)));
  if (tokens < 10_000) {
    const tenths = Math.round(tokens / 100) / 10;
    return `${tenths.toFixed(1).replace(/\.0$/u, "")}k`;
  }
  if (tokens < 1_000_000) return `${Math.round(tokens / 1_000)}k`;
  const tenths = Math.round(tokens / 100_000) / 10;
  return `${tenths.toFixed(1).replace(/\.0$/u, "")}M`;
}

function formatUsd(amount: number): string {
  if (amount <= 0) return "$0.00";
  if (amount < 0.01) return "<$0.01";
  return `$${amount.toFixed(2)}`;
}

function formatDuration(seconds: number): string {
  const safe = Math.max(0, Math.floor(seconds));
  if (safe < 60) return `${safe}s`;
  const minutes = Math.floor(safe / 60);
  const remSec = safe % 60;
  if (minutes < 60) return remSec > 0 ? `${minutes}m ${remSec}s` : `${minutes}m`;
  const hours = Math.floor(minutes / 60);
  const remMin = minutes % 60;
  return remMin > 0 ? `${hours}h ${remMin}m` : `${hours}h`;
}

function formatBudgetValue(dimension: AgyBudgetDimension, value: number): string {
  if (dimension === "dailySpendUsd") return formatUsd(value);
  if (dimension === "runDurationSec") return formatDuration(value);
  if (dimension === "runTokens" || dimension === "dailyTokens") {
    return formatCompactTokens(value);
  }
  return String(Math.round(value));
}

function parseOptionalPositiveInt(raw: string): number | null {
  const trimmed = raw.trim();
  if (trimmed.length === 0) return null;
  const parsed = Number.parseInt(trimmed, 10);
  if (!Number.isFinite(parsed) || parsed <= 0) return null;
  return parsed;
}

function parseOptionalPositiveFloat(raw: string): number | null {
  const trimmed = raw.trim();
  if (trimmed.length === 0) return null;
  const parsed = Number.parseFloat(trimmed);
  if (!Number.isFinite(parsed) || parsed <= 0) return null;
  return parsed;
}

function buildBudgetPayload(draft: {
  readonly maxTokensPerRun: string;
  readonly maxTurnsPerRun: string;
  readonly maxDurationSec: string;
  readonly maxDailySpendUsd: string;
  readonly warningThresholdPct: string;
  readonly onExceed: AgyBudgetExceedAction;
}): AgyOperationalBudget | null {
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
  const parsedWarning = parseOptionalPositiveInt(draft.warningThresholdPct) ?? 80;
  const warningThresholdPct = Math.min(
    AGY_BUDGET_WARNING_MAX_PCT,
    Math.max(AGY_BUDGET_WARNING_MIN_PCT, parsedWarning),
  );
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

export function MobileSwarmStrategyBadge(props: { readonly strategy: AgySwarmStrategyMode }) {
  const resolve = useMessages();
  const preset = getSwarmStrategyPreset(props.strategy);
  return (
    <View
      testID="mobile-swarm-strategy-badge"
      className="flex-row items-center gap-1 rounded-md bg-screen px-1.5 py-0.5"
    >
      <SymbolView name="flowchart" size={11} tintColorClassName="accent-primary" />
      <Text className="text-[11px] font-t3-medium text-primary">{resolve(preset.label)}</Text>
    </View>
  );
}

export function MobileSwarmProgressCard(props: {
  readonly swarm: AgySwarmSnapshot;
  readonly onOpenDag?: () => void;
}) {
  const gt = useGT();
  const resolve = useMessages();
  const progress = computeSwarmProgress(props.swarm);

  const barTone =
    progress.failedNodes > 0
      ? "bg-danger"
      : progress.blockedNodes > 0 || progress.conflictCount > 0
        ? "bg-warning-foreground"
        : "bg-adaptive-emerald-600-400";

  return (
    <View
      testID="mobile-swarm-progress-card"
      className="gap-2 rounded-2xl border border-border bg-subtle/70 px-4 py-3"
    >
      <View className="flex-row items-center justify-between gap-2">
        <View className="flex-row items-center gap-1.5">
          <Text className="text-xs font-t3-bold text-foreground">
            <T>Progress</T>
          </Text>
          <View className="rounded-md bg-screen px-1.5 py-0.5">
            <Text className="text-[10px] font-t3-medium text-foreground-muted">
              {resolve(PROGRESS_SOURCE_LABELS[progress.source])}
            </Text>
          </View>
        </View>
        <Text className="font-mono text-xs font-t3-bold tabular-nums text-foreground">
          {progress.percent}%
        </Text>
      </View>

      <View className="h-2 overflow-hidden rounded-full bg-screen">
        <View
          className={cn("h-full rounded-full", barTone)}
          style={{ width: `${Math.min(100, Math.max(0, progress.percent))}%` }}
        />
      </View>

      <View className="flex-row flex-wrap items-center gap-x-3 gap-y-1">
        <Text className="text-xs text-foreground-muted tabular-nums">
          <T>
            <Var>{progress.doneNodes}</Var>/<Var>{progress.activeNodes}</Var> done
          </T>
        </Text>
        {progress.inProgressNodes > 0 ? (
          <Text className="text-xs text-foreground-muted tabular-nums">
            <T>
              <Var>{progress.inProgressNodes}</Var> active
            </T>
          </Text>
        ) : null}
        {progress.reviewNodes > 0 ? (
          <Text className="text-xs text-foreground-muted tabular-nums">
            <T>
              <Var>{progress.reviewNodes}</Var> review
            </T>
          </Text>
        ) : null}
        {progress.blockedNodes > 0 ? (
          <Text className="text-xs font-t3-medium text-warning-foreground tabular-nums">
            <T>
              <Var>{progress.blockedNodes}</Var> blocked
            </T>
          </Text>
        ) : null}
        {progress.failedNodes > 0 ? (
          <Text className="text-xs font-t3-medium text-danger-foreground tabular-nums">
            <T>
              <Var>{progress.failedNodes}</Var> failed
            </T>
          </Text>
        ) : null}
        {progress.conflictCount > 0 ? (
          <Text className="text-xs font-t3-medium text-warning-foreground tabular-nums">
            <T>
              <Var>{progress.conflictCount}</Var> conflicts
            </T>
          </Text>
        ) : null}
      </View>

      {props.onOpenDag ? (
        <View className="pt-0.5">
          <Button
            tone="text"
            size="compact"
            icon="flowchart"
            label={gt`Inspect task DAG`}
            onPress={props.onOpenDag}
          />
        </View>
      ) : null}
    </View>
  );
}

export function MobileSwarmBudgetCard(props: {
  readonly target: SwarmScreenTarget;
  readonly swarm: AgySwarmSnapshot;
}) {
  const gt = useGT();
  const resolve = useMessages();
  const insets = useSafeAreaInsets();
  const canUpdateBudgets = useAtomValue(
    agySwarmEnvironment.updateBudgets.permissionAtom(props.target.environmentId),
  );
  const updateBudgets = useAtomCommand(agySwarmEnvironment.updateBudgets, {
    label: "update swarm budgets",
    reportFailure: false,
  });

  const burn = computeSwarmBudgetBurn(props.swarm);
  const [editOpen, setEditOpen] = useState(false);
  const [saving, setSaving] = useState(false);

  const existingSwarmBudget = props.swarm.plan?.budgets?.swarm ?? null;
  const existingWorkerBudget = props.swarm.plan?.budgets?.defaultWorker ?? null;

  const [swarmMaxTokens, setSwarmMaxTokens] = useState("");
  const [swarmMaxTurns, setSwarmMaxTurns] = useState("");
  const [swarmMaxDuration, setSwarmMaxDuration] = useState("");
  const [swarmMaxSpend, setSwarmMaxSpend] = useState("");
  const [warningPct, setWarningPct] = useState("80");
  const [onExceed, setOnExceed] = useState<AgyBudgetExceedAction>("pause_and_ask");
  const [workerMaxTokens, setWorkerMaxTokens] = useState("");
  const [workerMaxTurns, setWorkerMaxTurns] = useState("");
  const [resetExceeded, setResetExceeded] = useState(false);

  const openEditor = () => {
    setSwarmMaxTokens(
      existingSwarmBudget?.maxTokensPerRun != null
        ? String(existingSwarmBudget.maxTokensPerRun)
        : "",
    );
    setSwarmMaxTurns(
      existingSwarmBudget?.maxTurnsPerRun != null ? String(existingSwarmBudget.maxTurnsPerRun) : "",
    );
    setSwarmMaxDuration(
      existingSwarmBudget?.maxDurationSec != null ? String(existingSwarmBudget.maxDurationSec) : "",
    );
    setSwarmMaxSpend(
      existingSwarmBudget?.maxDailySpendUsd != null
        ? String(existingSwarmBudget.maxDailySpendUsd)
        : "",
    );
    setWarningPct(String(existingSwarmBudget?.warningThresholdPct ?? 80));
    setOnExceed(existingSwarmBudget?.onExceed ?? "pause_and_ask");
    setWorkerMaxTokens(
      existingWorkerBudget?.maxTokensPerRun != null
        ? String(existingWorkerBudget.maxTokensPerRun)
        : "",
    );
    setWorkerMaxTurns(
      existingWorkerBudget?.maxTurnsPerRun != null
        ? String(existingWorkerBudget.maxTurnsPerRun)
        : "",
    );
    setResetExceeded(burn.overallStatus === "exceeded");
    setEditOpen(true);
  };

  const handleSave = async () => {
    if (saving || !canUpdateBudgets) return;
    setSaving(true);
    const swarmBudget = buildBudgetPayload({
      maxTokensPerRun: swarmMaxTokens,
      maxTurnsPerRun: swarmMaxTurns,
      maxDurationSec: swarmMaxDuration,
      maxDailySpendUsd: swarmMaxSpend,
      warningThresholdPct: warningPct,
      onExceed,
    });
    const workerBudget = buildBudgetPayload({
      maxTokensPerRun: workerMaxTokens,
      maxTurnsPerRun: workerMaxTurns,
      maxDurationSec: "",
      maxDailySpendUsd: "",
      warningThresholdPct: warningPct,
      onExceed,
    });
    const result = await updateBudgets({
      environmentId: props.target.environmentId,
      input: {
        threadId: props.target.threadId,
        swarm: swarmBudget,
        defaultWorker: workerBudget,
        ...(resetExceeded ? { resetExceeded: true } : {}),
      },
    });
    setSaving(false);
    if (result._tag === "Failure") {
      if (isAtomCommandInterrupted(result)) return;
      Dialog.alert(
        gt`Couldn't update budgets`,
        thrownErrorMessage(squashAtomCommandFailure(result), resolve) ?? gt`Try again.`,
      );
      return;
    }
    void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
    setEditOpen(false);
  };

  const statusTone =
    burn.overallStatus === "exceeded"
      ? "bg-danger text-danger-foreground"
      : burn.overallStatus === "warning"
        ? "bg-warning text-warning-foreground"
        : "bg-screen text-foreground-muted";

  const hasAnyUsage = burn.totalTokens > 0 || burn.totalTurns > 0 || burn.totalEstimatedCostUsd > 0;
  const configuredDimensions =
    burn.swarm === null
      ? []
      : BUDGET_DIMENSIONS.flatMap((dimension) => {
          const entry = burn.swarm!.dimensions[dimension];
          return entry.limit === null ? [] : [{ dimension, entry }];
        });

  if (!hasAnyUsage && burn.swarmBudget === null && !canUpdateBudgets) {
    return null;
  }

  return (
    <View
      testID="mobile-swarm-budget-card"
      className="gap-2.5 rounded-2xl border border-border bg-subtle/70 px-4 py-3"
    >
      <View className="flex-row items-center justify-between gap-2">
        <View className="flex-row items-center gap-1.5">
          <Text className="text-xs font-t3-bold text-foreground">
            <T>Budget & burn</T>
          </Text>
          <View className={cn("rounded-md px-1.5 py-0.5", statusTone)}>
            <Text
              className={cn(
                "text-[10px] font-t3-medium",
                burn.overallStatus === "exceeded"
                  ? "text-danger-foreground"
                  : burn.overallStatus === "warning"
                    ? "text-warning-foreground"
                    : "text-foreground-muted",
              )}
            >
              {resolve(BUDGET_STATUS_LABELS[burn.overallStatus])}
            </Text>
          </View>
        </View>
        {canUpdateBudgets ? (
          <Chip
            size="small"
            icon="slider.horizontal.3"
            label={gt`Edit budgets`}
            onPress={openEditor}
          />
        ) : null}
      </View>

      <View className="flex-row flex-wrap items-center gap-x-3 gap-y-1">
        <Text className="font-mono text-xs tabular-nums text-foreground">
          {formatCompactTokens(burn.totalTokens)} tok
        </Text>
        <Text className="font-mono text-xs tabular-nums text-foreground-muted">
          {burn.totalTurns}t
        </Text>
        {burn.totalEstimatedCostUsd > 0 ? (
          <Text className="font-mono text-xs tabular-nums text-foreground-muted">
            {formatUsd(burn.totalEstimatedCostUsd)}
          </Text>
        ) : null}
        {burn.durationSec > 0 ? (
          <Text className="font-mono text-xs tabular-nums text-foreground-muted">
            {formatDuration(burn.durationSec)}
          </Text>
        ) : null}
      </View>

      {configuredDimensions.length > 0 ? (
        <View className="gap-2 pt-0.5">
          {configuredDimensions.map(({ dimension, entry }) => {
            const pct = Math.min(100, Math.max(0, Math.round(entry.clampedPercent ?? 0)));
            const barColor =
              entry.status === "exceeded"
                ? "bg-danger"
                : entry.status === "warning"
                  ? "bg-warning-foreground"
                  : "bg-primary";
            return (
              <View key={dimension} className="gap-1">
                <View className="flex-row items-center justify-between gap-2">
                  <Text className="text-[11px] text-foreground-muted">
                    {resolve(BUDGET_DIMENSION_LABELS[dimension])}
                  </Text>
                  <Text className="font-mono text-[11px] tabular-nums text-foreground-muted">
                    {formatBudgetValue(dimension, entry.used)} /{" "}
                    {formatBudgetValue(dimension, entry.limit ?? 0)} ({pct}%)
                  </Text>
                </View>
                <View className="h-1.5 overflow-hidden rounded-full bg-screen">
                  <View
                    className={cn("h-full rounded-full", barColor)}
                    style={{ width: `${pct}%` }}
                  />
                </View>
              </View>
            );
          })}
        </View>
      ) : (
        <Text className="text-xs text-foreground-muted">
          <T>No hard budget caps configured yet.</T>
        </Text>
      )}

      <Modal
        visible={editOpen}
        animationType="slide"
        presentationStyle="pageSheet"
        onRequestClose={() => setEditOpen(false)}
      >
        <View collapsable={false} className="flex-1 bg-sheet">
          <AppBar
            title={gt`Edit swarm budgets`}
            subtitle={props.swarm.title || gt`Swarm`}
            onClose={() => setEditOpen(false)}
          />
          <ScreenContent>
            <KeyboardSheetBody>
              <ScrollView
                nestedScrollEnabled
                keyboardShouldPersistTaps="handled"
                className="flex-1"
                contentContainerClassName="gap-3.5 pb-6"
                contentContainerStyle={{ paddingBottom: Math.max(insets.bottom, 20) + 12 }}
              >
                <Text className="text-xs font-t3-bold text-foreground">
                  <T>Swarm-wide limits</T>
                </Text>
                <View className="gap-1.5">
                  <Text className="text-xs text-foreground-muted">
                    <T>Max tokens per run</T>
                  </Text>
                  <TextInput
                    keyboardType="number-pad"
                    value={swarmMaxTokens}
                    editable={!saving}
                    placeholder={gt`e.g. 500000`}
                    accessibilityLabel={gt`Swarm max tokens`}
                    onChangeText={setSwarmMaxTokens}
                  />
                </View>
                <View className="gap-1.5">
                  <Text className="text-xs text-foreground-muted">
                    <T>Max turns per run</T>
                  </Text>
                  <TextInput
                    keyboardType="number-pad"
                    value={swarmMaxTurns}
                    editable={!saving}
                    placeholder={gt`e.g. 80`}
                    accessibilityLabel={gt`Swarm max turns`}
                    onChangeText={setSwarmMaxTurns}
                  />
                </View>
                <View className="gap-1.5">
                  <Text className="text-xs text-foreground-muted">
                    <T>Max duration (seconds)</T>
                  </Text>
                  <TextInput
                    keyboardType="number-pad"
                    value={swarmMaxDuration}
                    editable={!saving}
                    placeholder={gt`e.g. 3600`}
                    accessibilityLabel={gt`Swarm max duration`}
                    onChangeText={setSwarmMaxDuration}
                  />
                </View>
                <View className="gap-1.5">
                  <Text className="text-xs text-foreground-muted">
                    <T>Max daily spend (USD)</T>
                  </Text>
                  <TextInput
                    keyboardType="decimal-pad"
                    value={swarmMaxSpend}
                    editable={!saving}
                    placeholder={gt`e.g. 15.00`}
                    accessibilityLabel={gt`Swarm max daily spend`}
                    onChangeText={setSwarmMaxSpend}
                  />
                </View>

                <Text className="pt-1 text-xs font-t3-bold text-foreground">
                  <T>Default worker limits</T>
                </Text>
                <View className="gap-1.5">
                  <Text className="text-xs text-foreground-muted">
                    <T>Worker max tokens</T>
                  </Text>
                  <TextInput
                    keyboardType="number-pad"
                    value={workerMaxTokens}
                    editable={!saving}
                    placeholder={gt`e.g. 150000`}
                    accessibilityLabel={gt`Worker max tokens`}
                    onChangeText={setWorkerMaxTokens}
                  />
                </View>
                <View className="gap-1.5">
                  <Text className="text-xs text-foreground-muted">
                    <T>Worker max turns</T>
                  </Text>
                  <TextInput
                    keyboardType="number-pad"
                    value={workerMaxTurns}
                    editable={!saving}
                    placeholder={gt`e.g. 25`}
                    accessibilityLabel={gt`Worker max turns`}
                    onChangeText={setWorkerMaxTurns}
                  />
                </View>

                <View className="gap-1.5">
                  <Text className="text-xs text-foreground-muted">
                    <T>Warning threshold (%)</T>
                  </Text>
                  <TextInput
                    keyboardType="number-pad"
                    value={warningPct}
                    editable={!saving}
                    placeholder="80"
                    accessibilityLabel={gt`Warning threshold percent`}
                    onChangeText={setWarningPct}
                  />
                </View>

                <View className="gap-1.5">
                  <Text className="text-xs text-foreground-muted">
                    <T>When limit is exceeded</T>
                  </Text>
                  <SegmentedControl
                    size="compact"
                    selected={onExceed}
                    onSelect={setOnExceed}
                    options={[
                      { value: "warn", label: resolve(EXCEED_ACTION_LABELS.warn) },
                      {
                        value: "pause_and_ask",
                        label: resolve(EXCEED_ACTION_LABELS.pause_and_ask),
                      },
                      { value: "stop", label: resolve(EXCEED_ACTION_LABELS.stop) },
                    ]}
                  />
                </View>

                <View className="flex-row flex-wrap gap-2">
                  <Chip
                    size="small"
                    label={gt`Reset exceeded lock`}
                    selected={resetExceeded}
                    disabled={saving}
                    onPress={() => setResetExceeded((current) => !current)}
                  />
                </View>

                <View className="flex-row items-center justify-end gap-2 pt-2">
                  <Button
                    tone="secondary"
                    size="compact"
                    label={gt`Cancel`}
                    disabled={saving}
                    onPress={() => setEditOpen(false)}
                  />
                  <Button
                    tone="primary"
                    size="compact"
                    label={saving ? gt`Saving…` : gt`Save budgets`}
                    loading={saving}
                    disabled={saving}
                    onPress={() => void handleSave()}
                  />
                </View>
              </ScrollView>
            </KeyboardSheetBody>
          </ScreenContent>
        </View>
      </Modal>
    </View>
  );
}

export function MobileSwarmTimelineSection(props: {
  readonly timeline: ReadonlyArray<AgySwarmTimelineEvent>;
}) {
  const resolve = useMessages();
  if (props.timeline.length === 0) return null;

  const recent = [...props.timeline].reverse().slice(0, 20);
  return (
    <View testID="mobile-swarm-timeline-section" className="gap-2">
      <View className="flex-row items-center justify-between px-1">
        <Text className="text-xs font-t3-medium text-foreground-muted">
          <T>Timeline</T>
        </Text>
        <Text className="font-mono text-xs tabular-nums text-foreground-muted">
          {props.timeline.length}
        </Text>
      </View>
      {recent.map((event) => (
        <View
          key={event.id ?? `${event.at}:${event.kind}:${event.title}`}
          className="flex-row items-start gap-2.5 rounded-2xl bg-subtle/60 px-3.5 py-2.5"
        >
          <View className="mt-0.5 size-7 items-center justify-center rounded-lg bg-screen">
            <SymbolView
              name={TIMELINE_KIND_ICONS[event.kind]}
              size={14}
              tintColorClassName={
                event.kind === "failover"
                  ? "accent-warning-foreground"
                  : event.kind === "diff_landed" || event.kind === "recovery"
                    ? "accent-primary"
                    : "accent-foreground-muted"
              }
            />
          </View>
          <View className="min-w-0 flex-1 gap-0.5">
            <View className="flex-row flex-wrap items-center gap-1.5">
              <View className="rounded-md bg-screen px-1.5 py-0.5">
                <Text className="text-[10px] font-t3-medium text-foreground-muted">
                  {resolve(TIMELINE_KIND_LABELS[event.kind])}
                </Text>
              </View>
              {event.member ? (
                <Text className="font-mono text-[11px] text-foreground-muted">@{event.member}</Text>
              ) : null}
            </View>
            <Text className="text-xs font-t3-medium text-foreground">{event.title}</Text>
            {event.summary ? (
              <Text className="text-xs text-foreground-muted">{event.summary}</Text>
            ) : null}
            {event.path ? (
              <Text selectable className="font-mono text-[11px] text-foreground-muted">
                {event.path}
              </Text>
            ) : null}
          </View>
        </View>
      ))}
    </View>
  );
}

export function MobileSwarmExecutiveSummaryCard(props: {
  readonly summary: AgySwarmExecutiveSummary;
}) {
  const resolve = useMessages();
  const { summary } = props;
  const statusClass =
    summary.status === "completed"
      ? "bg-adaptive-emerald-500-a12-a16 text-adaptive-emerald-700-300"
      : summary.status === "blocked"
        ? "bg-danger text-danger-foreground"
        : summary.status === "partial"
          ? "bg-warning text-warning-foreground"
          : "bg-screen text-foreground-muted";

  return (
    <View
      testID="mobile-swarm-executive-summary"
      className="gap-2.5 rounded-2xl border border-border bg-subtle px-4 py-3.5"
    >
      <View className="flex-row items-center justify-between gap-2">
        <Text className="text-xs font-t3-bold text-foreground">
          <T>Executive summary</T>
        </Text>
        <View className={cn("rounded-md px-1.5 py-0.5", statusClass)}>
          <Text className="text-[10px] font-t3-medium">
            {resolve(EXEC_SUMMARY_STATUS_LABELS[summary.status])}
          </Text>
        </View>
      </View>

      <Text className="text-sm font-t3-medium text-foreground">{summary.headline}</Text>

      <View className="flex-row flex-wrap items-center gap-x-3 gap-y-1">
        <Text className="font-mono text-xs tabular-nums text-foreground-muted">
          <T>
            <Var>{summary.filesChanged}</Var> files
          </T>
        </Text>
        <Text className="font-mono text-xs tabular-nums text-adaptive-emerald-700-300">
          +{summary.insertions}
        </Text>
        <Text className="font-mono text-xs tabular-nums text-danger-foreground">
          -{summary.deletions}
        </Text>
        <Text className="font-mono text-xs tabular-nums text-foreground-muted">
          <T>
            <Var>{summary.commitsLanded}</Var> commits
          </T>
        </Text>
      </View>

      {summary.verificationEvidence.length > 0 ? (
        <View className="gap-1">
          <Text className="text-[11px] font-t3-medium text-foreground-muted">
            <T>Verification</T>
          </Text>
          {summary.verificationEvidence.map((item) => (
            <Text key={`v-${item}`} className="text-xs text-foreground">
              • {item}
            </Text>
          ))}
        </View>
      ) : null}

      {summary.keyDecisions.length > 0 ? (
        <View className="gap-1">
          <Text className="text-[11px] font-t3-medium text-foreground-muted">
            <T>Key decisions</T>
          </Text>
          {summary.keyDecisions.map((item) => (
            <Text key={`d-${item}`} className="text-xs text-foreground-muted">
              • {item}
            </Text>
          ))}
        </View>
      ) : null}

      {summary.openIssues.length > 0 ? (
        <View className="gap-1">
          <Text className="text-[11px] font-t3-medium text-warning-foreground">
            <T>Open issues</T>
          </Text>
          {summary.openIssues.map((item) => (
            <Text key={`i-${item}`} className="text-xs text-warning-foreground">
              • {item}
            </Text>
          ))}
        </View>
      ) : null}

      {summary.artifacts.length > 0 ? (
        <View className="gap-1">
          <Text className="text-[11px] font-t3-medium text-foreground-muted">
            <T>Deliverables</T>
          </Text>
          {summary.artifacts.map((artifact) => (
            <View key={`${artifact.label}:${artifact.path}`} className="gap-0.5">
              <Text className="text-xs font-t3-medium text-foreground">{artifact.label}</Text>
              <Text selectable className="font-mono text-[11px] text-foreground-muted">
                {artifact.path}
              </Text>
            </View>
          ))}
        </View>
      ) : null}
    </View>
  );
}
