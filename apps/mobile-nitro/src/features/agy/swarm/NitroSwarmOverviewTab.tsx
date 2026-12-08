// Fork: Swarm v2 Overview tab — Goal, strategy, DAG progress, budget burn & editor,
// Consolidate Learnings CTA, Final Executive Summary, Rich Timeline, Milestones & Rounds.
import type {
  AgyOperationalBudget,
  AgySwarmConsolidationProposal,
  AgySwarmSnapshot,
  AgySwarmTimelineEventKind,
  EnvironmentId,
  ThreadId,
} from "@t3tools/contracts";
import { msg } from "gt-i18n";
import { useState } from "react";
import { Text, View } from "nitro-ui-renderer";

import { useMessages } from "../../../i18n/messages.ts";
import {
  useAgySwarmBudgetBurn,
  useAgySwarmPermissions,
  useAgySwarmProgress,
  useSwarmDistillLearnings,
  useSwarmPause,
  useSwarmRename,
  useSwarmResume,
  useSwarmUpdateBudgets,
} from "../../../state/agySwarm.ts";
import { Button } from "../../../ui/Button.tsx";
import { Icon } from "../../../ui/Icon.tsx";
import { SegmentedControl } from "../../../ui/SegmentedControl.tsx";
import { useTheme } from "../../../ui/theme.ts";
import { alert, prompt } from "../../../ui/uikit.ts";
import { Switch } from "../../settings/controls.tsx";
import {
  SwarmBadge,
  SwarmCard,
  SwarmChip,
  SwarmEmptyState,
  SwarmField,
  SwarmProgressBar,
  SwarmSectionHeader,
  type SwarmTone,
} from "./NitroSwarmPrimitives.tsx";
import {
  buildSwarmBudgetUpdateInput,
  computePeakBudgetPercent,
  extractSwarmCommandError,
  formatCompactTokens,
  formatCostUsd,
  formatDurationCompact,
  shouldShowConsolidateLearnings,
  summarizeSwarmHeader,
} from "./swarm.logic.ts";

export interface NitroSwarmConsolidationTarget {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly swarmTitle: string;
  readonly proposal?: AgySwarmConsolidationProposal | null;
  readonly proposalId?: string | null;
  readonly needsYouItemId?: string | null;
}

export interface NitroSwarmOverviewTabProps {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly swarm: AgySwarmSnapshot;
  readonly onOpenConsolidation?: (target: NitroSwarmConsolidationTarget) => void;
  readonly onJumpToTab?: (tab: "dag" | "board" | "members" | "worktrees") => void;
}

function timelineIcon(kind: AgySwarmTimelineEventKind): string {
  switch (kind) {
    case "diff_landed":
      return "point.topleft.down.curvedto.point.bottomright.up";
    case "artifact":
      return "doc.text";
    case "screenshot":
      return "photo";
    case "decision":
      return "checkmark.shield";
    case "gate":
      return "checkmark.circle";
    case "failover":
      return "bolt.circle";
    case "recovery":
      return "arrow.triangle.2.circlepath";
  }
}

function timelineTone(kind: AgySwarmTimelineEventKind): SwarmTone {
  switch (kind) {
    case "diff_landed":
    case "gate":
    case "recovery":
      return "success";
    case "failover":
      return "warning";
    case "decision":
    case "artifact":
    case "screenshot":
      return "primary";
  }
}

export function NitroSwarmOverviewTab(props: NitroSwarmOverviewTabProps) {
  const theme = useTheme();
  const m = useMessages();
  const permissions = useAgySwarmPermissions(props.environmentId);
  const progress = useAgySwarmProgress(props.swarm);
  const budgetBurn = useAgySwarmBudgetBurn(props.swarm);
  const summary = summarizeSwarmHeader(props.swarm, progress, budgetBurn);

  const pauseCmd = useSwarmPause(props.environmentId);
  const resumeCmd = useSwarmResume(props.environmentId);
  const renameCmd = useSwarmRename(props.environmentId);
  const updateBudgetsCmd = useSwarmUpdateBudgets(props.environmentId);
  const distillCmd = useSwarmDistillLearnings(props.environmentId);

  const [busyAction, setBusyAction] = useState<string | null>(null);
  const [budgetEditOpen, setBudgetEditOpen] = useState(false);
  const currentSwarmBudget = props.swarm.plan?.budgets?.swarm ?? null;
  const [maxTokensDraft, setMaxTokensDraft] = useState(
    currentSwarmBudget?.maxTokensPerRun ? String(currentSwarmBudget.maxTokensPerRun) : "",
  );
  const [maxTurnsDraft, setMaxTurnsDraft] = useState(
    currentSwarmBudget?.maxTurnsPerRun ? String(currentSwarmBudget.maxTurnsPerRun) : "",
  );
  const [maxDurationDraft, setMaxDurationDraft] = useState(
    currentSwarmBudget?.maxDurationSec ? String(currentSwarmBudget.maxDurationSec) : "",
  );
  const [maxSpendDraft, setMaxSpendDraft] = useState(
    currentSwarmBudget?.maxDailySpendUsd ? String(currentSwarmBudget.maxDailySpendUsd) : "",
  );
  const [onExceedDraft, setOnExceedDraft] = useState<NonNullable<AgyOperationalBudget["onExceed"]>>(
    currentSwarmBudget?.onExceed ?? "pause_and_ask",
  );
  const [resetExceededDraft, setResetExceededDraft] = useState(false);
  const [budgetError, setBudgetError] = useState<string | null>(null);
  const [distillMessage, setDistillMessage] = useState<string | null>(null);

  const liveMembers = props.swarm.members.filter((member) => member.state !== "killed");
  const hasPaused = liveMembers.some((member) => member.paused === true);
  const hasUnpaused = liveMembers.some((member) => member.paused !== true);
  const worktreeCount = liveMembers.filter(
    (member) => member.role !== "coordinator" && member.workspace === "worktree",
  ).length;
  const peakBudgetPercent = computePeakBudgetPercent(budgetBurn);
  const budgetTone: "primary" | "warning" | "danger" =
    budgetBurn.overallStatus === "exceeded" ||
    (peakBudgetPercent !== null && peakBudgetPercent >= 100)
      ? "danger"
      : budgetBurn.overallStatus === "warning" ||
          (peakBudgetPercent !== null && peakBudgetPercent >= 80)
        ? "warning"
        : "primary";

  const handleRename = async () => {
    if (!permissions.canRename || busyAction !== null) return;
    const next = await prompt({
      title: m(msg("Rename swarm")),
      initialValue: props.swarm.title,
      confirmText: m(msg("Rename")),
    });
    if (!next || next.trim().length === 0 || next.trim() === props.swarm.title.trim()) return;
    setBusyAction("rename");
    const result = await renameCmd.run({ threadId: props.threadId, title: next.trim() });
    setBusyAction(null);
    const err = extractSwarmCommandError(result, m(msg("Could not rename swarm.")));
    if (err) alert(m(msg("Rename failed")), err);
  };

  const handlePauseAll = async () => {
    if (!permissions.canPause || busyAction !== null) return;
    setBusyAction("pause");
    const result = await pauseCmd.run({ threadId: props.threadId });
    setBusyAction(null);
    const err = extractSwarmCommandError(result, m(msg("Could not pause swarm.")));
    if (err) alert(m(msg("Pause failed")), err);
  };

  const handleResumeAll = async () => {
    if (!permissions.canResume || busyAction !== null) return;
    setBusyAction("resume");
    const result = await resumeCmd.run({ threadId: props.threadId });
    setBusyAction(null);
    const err = extractSwarmCommandError(result, m(msg("Could not resume swarm.")));
    if (err) alert(m(msg("Resume failed")), err);
  };

  const handleSaveBudgets = async () => {
    if (!permissions.canUpdateBudgets || busyAction !== null) return;
    setBudgetError(null);
    setBusyAction("budgets");
    const payload = buildSwarmBudgetUpdateInput(props.threadId, {
      maxTokensPerRun: maxTokensDraft,
      maxTurnsPerRun: maxTurnsDraft,
      maxDurationSec: maxDurationDraft,
      maxDailySpendUsd: maxSpendDraft,
      onExceed: onExceedDraft,
      resetExceeded: resetExceededDraft,
    });
    const result = await updateBudgetsCmd.run(payload);
    setBusyAction(null);
    const err = extractSwarmCommandError(result, m(msg("Could not update swarm budgets.")));
    if (err) {
      setBudgetError(err);
      return;
    }
    setResetExceededDraft(false);
    setBudgetEditOpen(false);
  };

  const handleConsolidateLearnings = async () => {
    if (busyAction !== null) return;
    if (props.onOpenConsolidation && props.swarm.pendingConsolidationId) {
      props.onOpenConsolidation({
        environmentId: props.environmentId,
        threadId: props.threadId,
        swarmTitle: props.swarm.title,
        proposalId: props.swarm.pendingConsolidationId,
      });
      return;
    }
    if (!permissions.canDistillLearnings) {
      if (props.onOpenConsolidation) {
        props.onOpenConsolidation({
          environmentId: props.environmentId,
          threadId: props.threadId,
          swarmTitle: props.swarm.title,
          proposalId: props.swarm.latestConsolidationId ?? null,
        });
      }
      return;
    }
    setDistillMessage(null);
    setBusyAction("distill");
    const result = await distillCmd.run({
      threadId: props.threadId,
      createNeedsYouCard: false,
    });
    setBusyAction(null);
    const err = extractSwarmCommandError(result, m(msg("Could not distill swarm learnings.")));
    if (err) {
      alert(m(msg("Consolidation failed")), err);
      return;
    }
    if (result._tag === "Success") {
      if (props.onOpenConsolidation) {
        props.onOpenConsolidation({
          environmentId: props.environmentId,
          threadId: props.threadId,
          swarmTitle: result.value.proposal.swarmTitle || props.swarm.title,
          proposal: result.value.proposal,
          proposalId: result.value.proposal.id,
          needsYouItemId: result.value.needsYouItemId,
        });
      } else {
        setDistillMessage(
          m(
            msg`Distilled learnings for ${{ count: result.value.proposal.targets.length }} bot(s).`,
          ),
        );
      }
    }
  };

  const executiveSummary = props.swarm.plan?.executiveSummary ?? null;
  const timeline = props.swarm.plan?.timeline ?? [];
  const milestones = props.swarm.plan?.milestones ?? [];
  const rounds = props.swarm.plan?.rounds ?? [];
  const showConsolidateCard =
    shouldShowConsolidateLearnings(props.swarm) || permissions.canDistillLearnings;

  return (
    <View layout={{ gap: 14 }}>
      {/* Goal & Swarm Controls Card */}
      <SwarmCard gap={10}>
        <View layout={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 6 }}>
          <SwarmBadge
            label={
              props.swarm.kind === "boost"
                ? m(msg("Boost"))
                : props.swarm.kind === "teamwork"
                  ? m(msg("Teamwork"))
                  : m(msg("Swarm"))
            }
            tone="neutral"
          />
          {summary.strategyPreset ? (
            <SwarmBadge icon="flowchart" label={m(summary.strategyPreset.label)} tone="primary" />
          ) : null}
          <SwarmBadge
            label={summary.isDone ? m(msg("Completed")) : m(msg("Active"))}
            tone={summary.isDone ? "success" : "primary"}
          />
          {props.swarm.plan?.integrityMode ? (
            <SwarmBadge label={props.swarm.plan.integrityMode} tone="muted" />
          ) : null}
        </View>

        <View layout={{ gap: 4 }}>
          <Text fontSize={17} fontWeight="bold" color={theme.foreground} numberOfLines={0}>
            {props.swarm.plan?.goal.title || props.swarm.title || m(msg("Swarm"))}
          </Text>
          {props.swarm.plan?.goal.line ? (
            <Text fontSize={13} lineHeight={19} color={theme.secondary} numberOfLines={0}>
              {props.swarm.plan.goal.line}
            </Text>
          ) : null}
        </View>

        <View layout={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
          {permissions.canPause && hasUnpaused && !summary.isDone ? (
            <SwarmChip
              icon="pause"
              label={busyAction === "pause" ? m(msg("Pausing…")) : m(msg("Pause all"))}
              disabled={busyAction !== null}
              onPress={() => void handlePauseAll()}
            />
          ) : null}
          {permissions.canResume && hasPaused ? (
            <SwarmChip
              icon="play"
              selected
              label={busyAction === "resume" ? m(msg("Resuming…")) : m(msg("Resume all"))}
              disabled={busyAction !== null}
              onPress={() => void handleResumeAll()}
            />
          ) : null}
          {permissions.canRename ? (
            <SwarmChip
              icon="pencil"
              label={m(msg("Rename"))}
              disabled={busyAction !== null}
              onPress={() => void handleRename()}
            />
          ) : null}
          {worktreeCount > 0 && props.onJumpToTab ? (
            <SwarmChip
              icon="point.topleft.down.curvedto.point.bottomright.up"
              tone="primary"
              label={m(msg`Worktrees (${{ count: worktreeCount }})`)}
              onPress={() => props.onJumpToTab?.("worktrees")}
            />
          ) : null}
        </View>
      </SwarmCard>

      {/* Real DAG Progress Card */}
      <SwarmCard gap={10}>
        <SwarmSectionHeader
          title={m(msg("Progress"))}
          subtitle={
            progress.totalNodes > 0
              ? m(
                  msg`${{ done: progress.doneNodes }} of ${{ total: progress.totalNodes }} complete`,
                )
              : m(msg("Tracking live member progress"))
          }
          trailing={
            <SwarmBadge
              label={m(msg`${{ percent: progress.percent }}%`)}
              tone={progress.percent >= 100 ? "success" : "primary"}
            />
          }
        />
        <SwarmProgressBar
          percent={progress.percent}
          tone={
            progress.failedNodes > 0
              ? "danger"
              : progress.blockedNodes > 0
                ? "warning"
                : progress.percent >= 100
                  ? "success"
                  : "primary"
          }
          height={8}
        />
        <View layout={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
          <SwarmBadge label={m(msg`${{ count: progress.doneNodes }} done`)} tone="success" />
          <SwarmBadge
            label={m(msg`${{ count: progress.inProgressNodes }} active`)}
            tone="primary"
          />
          {progress.reviewNodes > 0 ? (
            <SwarmBadge label={m(msg`${{ count: progress.reviewNodes }} review`)} tone="primary" />
          ) : null}
          {progress.blockedNodes > 0 ? (
            <SwarmBadge
              label={m(msg`${{ count: progress.blockedNodes }} blocked`)}
              tone="warning"
            />
          ) : null}
          {progress.failedNodes > 0 ? (
            <SwarmBadge label={m(msg`${{ count: progress.failedNodes }} failed`)} tone="danger" />
          ) : null}
          {progress.conflictCount > 0 ? (
            <SwarmBadge
              icon="exclamationmark.triangle"
              label={m(msg`${{ count: progress.conflictCount }} conflicts`)}
              tone="warning"
            />
          ) : null}
        </View>
      </SwarmCard>

      {/* Budget Burn Meter + Inline Editor */}
      <SwarmCard
        tone={budgetTone === "danger" ? "danger" : budgetTone === "warning" ? "warning" : "default"}
        gap={10}
      >
        <SwarmSectionHeader
          title={m(msg("Budget & burn"))}
          subtitle={m(
            msg`${{ tokens: formatCompactTokens(budgetBurn.totalTokens) }} tokens · ${{ turns: budgetBurn.totalTurns }} turns · ${{ cost: formatCostUsd(budgetBurn.totalEstimatedCostUsd) }} · ${{ duration: formatDurationCompact(budgetBurn.durationSec) }}`,
          )}
          trailing={
            <View layout={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
              <SwarmBadge
                label={
                  budgetTone === "danger"
                    ? m(msg("Cap reached"))
                    : budgetTone === "warning"
                      ? m(msg`Warning ${{ percent: peakBudgetPercent ?? 80 }}%`)
                      : peakBudgetPercent !== null
                        ? m(msg`${{ percent: peakBudgetPercent }}%`)
                        : m(msg("OK"))
                }
                tone={
                  budgetTone === "danger"
                    ? "danger"
                    : budgetTone === "warning"
                      ? "warning"
                      : "success"
                }
              />
              {permissions.canUpdateBudgets ? (
                <SwarmChip
                  icon="slider.horizontal.3"
                  label={budgetEditOpen ? m(msg("Close")) : m(msg("Edit"))}
                  onPress={() => setBudgetEditOpen((open) => !open)}
                />
              ) : null}
            </View>
          }
        />

        {peakBudgetPercent !== null ? (
          <SwarmProgressBar percent={Math.min(100, peakBudgetPercent)} tone={budgetTone} />
        ) : null}

        {budgetEditOpen && permissions.canUpdateBudgets ? (
          <View layout={{ gap: 10, paddingTop: 4 }}>
            <SwarmField
              label={m(msg("Max tokens per run"))}
              value={maxTokensDraft}
              onChangeText={setMaxTokensDraft}
              placeholder={m(msg("e.g. 250000 (blank = unlimited)"))}
            />
            <SwarmField
              label={m(msg("Max turns per run"))}
              value={maxTurnsDraft}
              onChangeText={setMaxTurnsDraft}
              placeholder={m(msg("e.g. 40"))}
            />
            <SwarmField
              label={m(msg("Max duration (seconds)"))}
              value={maxDurationDraft}
              onChangeText={setMaxDurationDraft}
              placeholder={m(msg("e.g. 1800"))}
            />
            <SwarmField
              label={m(msg("Max spend (USD)"))}
              value={maxSpendDraft}
              onChangeText={setMaxSpendDraft}
              placeholder={m(msg("e.g. 5.00"))}
            />
            <View layout={{ gap: 6 }}>
              <Text fontSize={12} fontWeight="semibold" color={theme.secondary}>
                {m(msg("When budget is exceeded"))}
              </Text>
              <SegmentedControl<NonNullable<AgyOperationalBudget["onExceed"]>>
                options={[
                  { value: "warn", label: m(msg("Warn")) },
                  { value: "pause_and_ask", label: m(msg("Pause & ask")) },
                  { value: "stop", label: m(msg("Stop")) },
                ]}
                selected={onExceedDraft}
                onSelect={setOnExceedDraft}
                compact
              />
            </View>
            <View
              layout={{
                flexDirection: "row",
                alignItems: "center",
                justifyContent: "space-between",
                gap: 10,
              }}
            >
              <Text fontSize={13} color={theme.foreground} layout={{ flex: 1 }}>
                {m(msg("Reset exceeded status & allow resume"))}
              </Text>
              <Switch value={resetExceededDraft} onChange={setResetExceededDraft} />
            </View>
            {budgetError ? (
              <Text fontSize={12} color={theme.danger} numberOfLines={0}>
                {budgetError}
              </Text>
            ) : null}
            <Button
              label={busyAction === "budgets" ? m(msg("Saving…")) : m(msg("Save budget limits"))}
              tone="primary"
              compact
              disabled={busyAction !== null}
              onPress={() => void handleSaveBudgets()}
            />
          </View>
        ) : null}
      </SwarmCard>

      {/* Consolidate Learnings CTA */}
      {showConsolidateCard ? (
        <SwarmCard tone="primary" gap={10}>
          <SwarmSectionHeader
            title={m(msg("Consolidate learnings"))}
            subtitle={
              props.swarm.pendingConsolidationId
                ? m(msg("A learning proposal is ready for review and apply."))
                : m(msg("Distill reusable memories and playbooks back into participating bots."))
            }
          />
          {distillMessage ? (
            <Text fontSize={12} color={theme.done} numberOfLines={0}>
              {distillMessage}
            </Text>
          ) : null}
          <Button
            label={
              busyAction === "distill"
                ? m(msg("Distilling…"))
                : props.swarm.pendingConsolidationId
                  ? m(msg("Review learning proposal"))
                  : m(msg("Distill & review learnings"))
            }
            tone="primary"
            compact
            icon="brain"
            disabled={busyAction !== null}
            onPress={() => void handleConsolidateLearnings()}
          />
        </SwarmCard>
      ) : null}

      {/* Final Executive Summary Card */}
      {executiveSummary ? (
        <SwarmCard gap={10}>
          <SwarmSectionHeader
            title={m(msg("Executive summary"))}
            subtitle={executiveSummary.headline}
            trailing={
              <SwarmBadge
                label={executiveSummary.status.replaceAll("_", " ")}
                tone={
                  executiveSummary.status === "completed"
                    ? "success"
                    : executiveSummary.status === "blocked"
                      ? "danger"
                      : executiveSummary.status === "partial"
                        ? "warning"
                        : "primary"
                }
              />
            }
          />
          <View layout={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
            <SwarmBadge
              label={m(msg`${{ count: executiveSummary.filesChanged }} files`)}
              tone="neutral"
            />
            <SwarmBadge label={`+${executiveSummary.insertions}`} tone="success" />
            <SwarmBadge label={`-${executiveSummary.deletions}`} tone="danger" />
            <SwarmBadge
              label={m(msg`${{ count: executiveSummary.commitsLanded }} commits`)}
              tone="primary"
            />
          </View>

          {executiveSummary.keyDecisions.length > 0 ? (
            <View layout={{ gap: 4 }}>
              <Text fontSize={12} fontWeight="bold" color={theme.secondary}>
                {m(msg("Key decisions"))}
              </Text>
              {executiveSummary.keyDecisions.map((decision) => (
                <Text
                  key={decision}
                  fontSize={13}
                  lineHeight={18}
                  color={theme.foreground}
                  numberOfLines={0}
                >
                  {`• ${decision}`}
                </Text>
              ))}
            </View>
          ) : null}

          {executiveSummary.verificationEvidence.length > 0 ? (
            <View layout={{ gap: 4 }}>
              <Text fontSize={12} fontWeight="bold" color={theme.secondary}>
                {m(msg("Verification evidence"))}
              </Text>
              {executiveSummary.verificationEvidence.map((item) => (
                <Text key={item} fontSize={12} lineHeight={17} color={theme.done} numberOfLines={0}>
                  {`✓ ${item}`}
                </Text>
              ))}
            </View>
          ) : null}

          {executiveSummary.openIssues.length > 0 ? (
            <View layout={{ gap: 4 }}>
              <Text fontSize={12} fontWeight="bold" color={theme.warningForeground}>
                {m(msg("Open issues"))}
              </Text>
              {executiveSummary.openIssues.map((issue) => (
                <Text
                  key={issue}
                  fontSize={12}
                  lineHeight={17}
                  color={theme.warningForeground}
                  numberOfLines={0}
                >
                  {`! ${issue}`}
                </Text>
              ))}
            </View>
          ) : null}

          {executiveSummary.artifacts.length > 0 ? (
            <View layout={{ gap: 4 }}>
              <Text fontSize={12} fontWeight="bold" color={theme.secondary}>
                {m(msg("Artifacts"))}
              </Text>
              {executiveSummary.artifacts.map((artifact) => (
                <Text key={artifact.path} fontSize={12} color={theme.primaryText} numberOfLines={2}>
                  {`${artifact.label}: ${artifact.path}`}
                </Text>
              ))}
            </View>
          ) : null}
        </SwarmCard>
      ) : null}

      {/* Milestones & Boost Rounds (when present) */}
      {milestones.length > 0 ? (
        <SwarmCard gap={8}>
          <SwarmSectionHeader title={m(msg("Milestones"))} />
          {milestones.map((milestone) => (
            <View
              key={milestone.id}
              layout={{
                gap: 4,
                paddingTop: 6,
                paddingBottom: 6,
              }}
            >
              <View
                layout={{
                  flexDirection: "row",
                  alignItems: "center",
                  justifyContent: "space-between",
                  gap: 8,
                }}
              >
                <Text
                  fontSize={14}
                  fontWeight="semibold"
                  color={theme.foreground}
                  layout={{ flex: 1 }}
                >
                  {milestone.title}
                </Text>
                <SwarmBadge
                  label={milestone.status.replaceAll("_", " ")}
                  tone={
                    milestone.status === "passed"
                      ? "success"
                      : milestone.status === "blocked"
                        ? "danger"
                        : "primary"
                  }
                />
              </View>
              {milestone.summary ? (
                <Text fontSize={12} color={theme.secondary} numberOfLines={0}>
                  {milestone.summary}
                </Text>
              ) : null}
            </View>
          ))}
        </SwarmCard>
      ) : null}

      {rounds.length > 0 ? (
        <SwarmCard gap={8}>
          <SwarmSectionHeader title={m(msg("Boost rounds"))} />
          {rounds.map((round) => (
            <View
              key={`${round.round}-${round.worker}`}
              layout={{ flexDirection: "row", alignItems: "center", gap: 8 }}
            >
              <SwarmBadge label={m(msg`R${{ n: round.round }}`)} tone="neutral" />
              <Text fontSize={13} fontWeight="semibold" color={theme.foreground}>
                {round.worker}
              </Text>
              <SwarmBadge
                label={round.status}
                tone={
                  round.status === "clean" || round.status === "fixed"
                    ? "success"
                    : round.status === "blocked"
                      ? "danger"
                      : "primary"
                }
              />
              {round.summary ? (
                <Text fontSize={12} color={theme.secondary} numberOfLines={1} layout={{ flex: 1 }}>
                  {round.summary}
                </Text>
              ) : null}
            </View>
          ))}
        </SwarmCard>
      ) : null}

      {/* Rich Timeline */}
      <View layout={{ gap: 8 }}>
        <SwarmSectionHeader
          title={m(msg("Timeline"))}
          subtitle={m(msg("Decisions, landed diffs, artifacts, failovers, and screenshots"))}
        />
        {timeline.length === 0 ? (
          <SwarmEmptyState
            icon="clock"
            title={m(msg("No timeline events yet"))}
            description={m(
              msg("Key decisions, diffs, failovers, and deliverables will appear here live."),
            )}
          />
        ) : (
          <SwarmCard gap={10}>
            {[...timeline].reverse().map((event, idx) => (
              <View
                key={event.id ?? `${event.at}-${idx}`}
                layout={{ flexDirection: "row", gap: 10, alignItems: "flex-start" }}
              >
                <Icon name={timelineIcon(event.kind)} size={16} color={theme.primaryText} />
                <View layout={{ flex: 1, minWidth: 0, gap: 3 }}>
                  <View
                    layout={{
                      flexDirection: "row",
                      flexWrap: "wrap",
                      alignItems: "center",
                      gap: 6,
                    }}
                  >
                    <Text
                      fontSize={13}
                      fontWeight="bold"
                      color={theme.foreground}
                      numberOfLines={0}
                    >
                      {event.title}
                    </Text>
                    <SwarmBadge
                      label={event.kind.replaceAll("_", " ")}
                      tone={timelineTone(event.kind)}
                    />
                    {event.member ? <SwarmBadge label={event.member} tone="muted" /> : null}
                  </View>
                  {event.summary ? (
                    <Text fontSize={12} lineHeight={17} color={theme.secondary} numberOfLines={0}>
                      {event.summary}
                    </Text>
                  ) : null}
                  {event.path ? (
                    <Text fontSize={11} color={theme.primaryText} numberOfLines={2}>
                      {event.path}
                    </Text>
                  ) : null}
                  <Text fontSize={11} color={theme.muted}>
                    {event.at}
                  </Text>
                </View>
              </View>
            ))}
          </SwarmCard>
        )}
      </View>
    </View>
  );
}
