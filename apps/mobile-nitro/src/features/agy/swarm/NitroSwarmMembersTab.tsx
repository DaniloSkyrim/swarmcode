// Fork: Swarm v2 Members tab — persistent bot identity, failover indicators, 1-click surgical
// controls (Inspect Thread, Inspect Diff, Pause/Resume, Redirect, Hot-Swap Model/Effort with
// stopIfWorking guard, Direct Land, Retry/Retire), and Recruit Persistent Bot panel.
import { useAtomValue } from "@effect/atom-react";
import type {
  AgySwarmLandResult,
  AgySwarmLandStrategy,
  AgySwarmMember,
  AgySwarmSnapshot,
  AgySwarmWorktreeDiffResult,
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
  useSwarmKillWorker,
  useSwarmLand,
  useSwarmPause,
  useSwarmRedirect,
  useSwarmResume,
  useSwarmRetryWorker,
  useSwarmSetModel,
  useSwarmWorktreeDiff,
} from "../../../state/agySwarm.ts";
import { serverEnvironment } from "../../../state/server.ts";
import { Button } from "../../../ui/Button.tsx";
import { SegmentedControl } from "../../../ui/SegmentedControl.tsx";
import { useTheme } from "../../../ui/theme.ts";
import { alert, confirmAlert } from "../../../ui/uikit.ts";
import { buildModelOptions } from "../../modelPicker/modelOptions.ts";
import { Switch } from "../../settings/controls.tsx";
import { NitroRecruitBotPanel } from "./NitroRecruitBotPanel.tsx";
import {
  SwarmBadge,
  SwarmCard,
  SwarmChip,
  SwarmEmptyState,
  SwarmField,
  SwarmSectionHeader,
  type SwarmTone,
} from "./NitroSwarmPrimitives.tsx";
import {
  evaluateHotSwapModelGuard,
  extractSwarmCommandError,
  formatCompactTokens,
  formatCostUsd,
  isDirtyWorktreeError,
  isMemberStalled,
  isStopIfWorkingRequiredError,
  REASONING_EFFORT_OPTIONS,
  type SwarmReasoningEffort,
} from "./swarm.logic.ts";

export interface NitroSwarmThreadTarget {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly title: string;
}

export interface NitroSwarmMembersTabProps {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly swarm: AgySwarmSnapshot;
  readonly onOpenThread?: (target: NitroSwarmThreadTarget) => void;
}

type ActiveMemberPanel = "redirect" | "model" | "land" | "diff";

function memberStatusLabelAndTone(
  member: AgySwarmMember,
  swarm: AgySwarmSnapshot,
  m: ReturnType<typeof useMessages>,
): { readonly label: string; readonly tone: SwarmTone } {
  if (member.state === "killed") return { label: m(msg("Killed")), tone: "muted" };
  if (member.paused === true) return { label: m(msg("Paused")), tone: "warning" };
  if (isMemberStalled(member, swarm)) return { label: m(msg("Stalled")), tone: "warning" };
  if (member.state === "working") return { label: m(msg("Working")), tone: "primary" };
  if (member.state === "waiting") return { label: m(msg("Waiting")), tone: "success" };
  return { label: m(msg("Stopped")), tone: "muted" };
}

export function NitroSwarmMembersTab(props: NitroSwarmMembersTabProps) {
  const theme = useTheme();
  const m = useMessages();
  const permissions = useAgySwarmPermissions(props.environmentId);
  const budgetBurn = useAgySwarmBudgetBurn(props.swarm);
  const serverConfig = useAtomValue(serverEnvironment.configValueAtom(props.environmentId));

  const pauseCmd = useSwarmPause(props.environmentId);
  const resumeCmd = useSwarmResume(props.environmentId);
  const redirectCmd = useSwarmRedirect(props.environmentId);
  const setModelCmd = useSwarmSetModel(props.environmentId);
  const landCmd = useSwarmLand(props.environmentId);
  const diffCmd = useSwarmWorktreeDiff(props.environmentId);
  const retryCmd = useSwarmRetryWorker(props.environmentId);
  const killCmd = useSwarmKillWorker(props.environmentId);

  const [recruitOpen, setRecruitOpen] = useState(false);
  const [showKilled, setShowKilled] = useState(false);
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [openPanel, setOpenPanel] = useState<{
    readonly memberName: string;
    readonly panel: ActiveMemberPanel;
  } | null>(null);

  // Redirect draft
  const [redirectInstruction, setRedirectInstruction] = useState("");

  // Hot-swap model draft
  const [targetModel, setTargetModel] = useState("");
  const [modelInputKey, setModelInputKey] = useState(0);
  const [targetEffort, setTargetEffort] = useState<SwarmReasoningEffort | null>(null);
  const [confirmStopIfWorking, setConfirmStopIfWorking] = useState(false);
  const [resumeAfterSwap, setResumeAfterSwap] = useState(true);

  // Direct land draft
  const [landStrategy, setLandStrategy] = useState<AgySwarmLandStrategy>("merge");
  const [landKillAfter, setLandKillAfter] = useState(false);
  const [landFeedbackByMember, setLandFeedbackByMember] = useState<
    Readonly<Record<string, AgySwarmLandResult>>
  >({});

  // Inline diff cache
  const [diffByMember, setDiffByMember] = useState<
    Readonly<Record<string, AgySwarmWorktreeDiffResult>>
  >({});
  const [diffErrorByMember, setDiffErrorByMember] = useState<Readonly<Record<string, string>>>({});

  const modelOptions = buildModelOptions(serverConfig, null, null, m).slice(0, 10);
  const liveMembers = props.swarm.members.filter((member) => member.state !== "killed");
  const killedMembers = props.swarm.members.filter((member) => member.state === "killed");
  const displayedMembers = showKilled ? [...liveMembers, ...killedMembers] : liveMembers;

  const togglePanel = (member: AgySwarmMember, panel: ActiveMemberPanel) => {
    if (openPanel?.memberName === member.name && openPanel.panel === panel) {
      setOpenPanel(null);
      return;
    }
    setOpenPanel({ memberName: member.name, panel });
    if (panel === "redirect") {
      setRedirectInstruction("");
    } else if (panel === "model") {
      const currentSpec =
        member.instanceId && member.model
          ? `${member.instanceId}/${member.model}`
          : (member.model ?? "");
      setTargetModel(currentSpec);
      setModelInputKey((k) => k + 1);
      setTargetEffort(
        (REASONING_EFFORT_OPTIONS as ReadonlyArray<string>).includes(member.reasoningEffort ?? "")
          ? (member.reasoningEffort as SwarmReasoningEffort)
          : null,
      );
      setConfirmStopIfWorking(false);
      setResumeAfterSwap(true);
    } else if (panel === "diff") {
      void loadDiff(member.name);
    }
  };

  const loadDiff = async (memberName: string) => {
    if (!permissions.canInspectWorktree) return;
    setBusyKey(`diff:${memberName}`);
    const result = await diffCmd.run({
      threadId: props.threadId,
      name: memberName,
      maxBytes: 24_000,
    });
    setBusyKey(null);
    const err = extractSwarmCommandError(result, m(msg("Could not inspect worktree diff.")));
    if (err) {
      setDiffErrorByMember((prev) => ({ ...prev, [memberName]: err }));
      return;
    }
    if (result._tag === "Success") {
      setDiffErrorByMember((prev) => {
        const next = { ...prev };
        delete next[memberName];
        return next;
      });
      setDiffByMember((prev) => ({ ...prev, [memberName]: result.value }));
    }
  };

  const handlePauseOrResume = async (member: AgySwarmMember) => {
    if (busyKey !== null) return;
    const isPaused = member.paused === true;
    setBusyKey(`pause:${member.name}`);
    const result = isPaused
      ? await resumeCmd.run({ threadId: props.threadId, name: member.name })
      : await pauseCmd.run({ threadId: props.threadId, name: member.name });
    setBusyKey(null);
    const err = extractSwarmCommandError(
      result,
      isPaused ? m(msg("Could not resume worker.")) : m(msg("Could not pause worker.")),
    );
    if (err) alert(m(msg("Action failed")), err);
  };

  const handleRedirect = async (member: AgySwarmMember) => {
    const trimmed = redirectInstruction.trim();
    if (!permissions.canRedirect || busyKey !== null || trimmed.length === 0) return;
    setBusyKey(`redirect:${member.name}`);
    const result = await redirectCmd.run({
      threadId: props.threadId,
      name: member.name,
      instruction: trimmed,
    });
    setBusyKey(null);
    const err = extractSwarmCommandError(result, m(msg("Could not redirect worker.")));
    if (err) {
      alert(m(msg("Redirect failed")), err);
      return;
    }
    setRedirectInstruction("");
    setOpenPanel(null);
  };

  const handleHotSwapModel = async (member: AgySwarmMember) => {
    const spec = targetModel.trim();
    if (!permissions.canSetModel || busyKey !== null || spec.length === 0) return;
    const guard = evaluateHotSwapModelGuard(member, spec);
    if (guard.requiresStopConfirmation && !confirmStopIfWorking) {
      alert(
        m(msg("Confirm active turn interruption")),
        m(msg("Enable 'Stop active turn if working' to switch a working member across providers.")),
      );
      return;
    }

    setBusyKey(`model:${member.name}`);
    const firstResult = await setModelCmd.run({
      threadId: props.threadId,
      name: member.name,
      model: spec,
      ...(targetEffort !== null ? { reasoningEffort: targetEffort } : {}),
      resume: resumeAfterSwap,
      ...(confirmStopIfWorking ? { stopIfWorking: true } : {}),
    });
    setBusyKey(null);

    const firstErr = extractSwarmCommandError(firstResult, m(msg("Could not switch model.")));
    if (firstErr === null) {
      setOpenPanel(null);
      return;
    }

    if (!confirmStopIfWorking && isStopIfWorkingRequiredError(firstErr)) {
      const confirmed = await confirmAlert({
        title: m(msg("Stop working member to swap model?")),
        message: firstErr,
        confirmTitle: m(msg("Stop & switch")),
        destructive: true,
      });
      if (!confirmed) return;
      setBusyKey(`model:${member.name}`);
      const retryResult = await setModelCmd.run({
        threadId: props.threadId,
        name: member.name,
        model: spec,
        ...(targetEffort !== null ? { reasoningEffort: targetEffort } : {}),
        resume: resumeAfterSwap,
        stopIfWorking: true,
      });
      setBusyKey(null);
      const retryErr = extractSwarmCommandError(retryResult, m(msg("Could not switch model.")));
      if (retryErr) {
        alert(m(msg("Model swap failed")), retryErr);
      } else {
        setOpenPanel(null);
      }
      return;
    }

    alert(m(msg("Model swap failed")), firstErr);
  };

  const handleDirectLand = async (member: AgySwarmMember) => {
    if (!permissions.canLand || busyKey !== null) return;
    setBusyKey(`land:${member.name}`);
    const result = await landCmd.run({
      threadId: props.threadId,
      name: member.name,
      strategy: landStrategy,
      killAfter: landKillAfter,
    });
    setBusyKey(null);
    const err = extractSwarmCommandError(result, m(msg("Could not land worker worktree.")));
    if (err) {
      alert(m(msg("Land failed")), err);
      return;
    }
    if (result._tag === "Success") {
      setLandFeedbackByMember((prev) => ({ ...prev, [member.name]: result.value }));
      if (result.value.landed) {
        setOpenPanel(null);
      }
    }
  };

  const handleRetry = async (member: AgySwarmMember) => {
    if (!permissions.canRetry || busyKey !== null) return;
    setBusyKey(`retry:${member.name}`);
    const result = await retryCmd.run({ threadId: props.threadId, name: member.name });
    setBusyKey(null);
    const err = extractSwarmCommandError(result, m(msg("Could not retry worker.")));
    if (err) alert(m(msg("Retry failed")), err);
  };

  const handleRetire = async (member: AgySwarmMember) => {
    if (!permissions.canKill || busyKey !== null) return;
    const confirmed = await confirmAlert({
      title: m(msg`Retire ${member.name}?`),
      message: m(
        msg("Retiring ends this worker permanently and removes any isolated worktree checkout."),
      ),
      confirmTitle: m(msg("Retire")),
      destructive: true,
    });
    if (!confirmed) return;

    setBusyKey(`kill:${member.name}`);
    const result = await killCmd.run({ threadId: props.threadId, name: member.name });
    setBusyKey(null);
    const err = extractSwarmCommandError(result, m(msg("Could not retire worker.")));
    if (err === null) return;

    if (isDirtyWorktreeError(err)) {
      const forceConfirmed = await confirmAlert({
        title: m(msg("Force discard uncommitted changes?")),
        message: err,
        confirmTitle: m(msg("Force retire")),
        destructive: true,
      });
      if (!forceConfirmed) return;
      setBusyKey(`kill:${member.name}`);
      const forceResult = await killCmd.run({
        threadId: props.threadId,
        name: member.name,
        force: true,
      });
      setBusyKey(null);
      const forceErr = extractSwarmCommandError(
        forceResult,
        m(msg("Could not force retire worker.")),
      );
      if (forceErr) alert(m(msg("Retire failed")), forceErr);
      return;
    }

    alert(m(msg("Retire failed")), err);
  };

  return (
    <View layout={{ gap: 12 }}>
      <SwarmCard gap={8}>
        <SwarmSectionHeader
          title={m(msg("Swarm members"))}
          subtitle={m(
            msg`${{ live: liveMembers.length }} active · ${{ retired: killedMembers.length }} retired`,
          )}
          trailing={
            <View layout={{ flexDirection: "row", gap: 6 }}>
              {killedMembers.length > 0 ? (
                <SwarmChip
                  label={showKilled ? m(msg("Hide retired")) : m(msg("Show retired"))}
                  selected={showKilled}
                  onPress={() => setShowKilled((v) => !v)}
                />
              ) : null}
              {permissions.canAdd ? (
                <SwarmChip
                  icon={recruitOpen ? "xmark" : "person.badge.plus"}
                  selected={recruitOpen}
                  label={recruitOpen ? m(msg("Close")) : m(msg("Add / Recruit"))}
                  onPress={() => setRecruitOpen((v) => !v)}
                />
              ) : null}
            </View>
          }
        />
      </SwarmCard>

      {recruitOpen && permissions.canAdd ? (
        <NitroRecruitBotPanel
          environmentId={props.environmentId}
          threadId={props.threadId}
          swarm={props.swarm}
          onAdded={() => setRecruitOpen(false)}
          onCancel={() => setRecruitOpen(false)}
        />
      ) : null}

      {displayedMembers.length === 0 ? (
        <SwarmEmptyState
          icon="person.2"
          title={m(msg("No live members"))}
          description={m(msg("Recruit a persistent bot or spawn a specialist to begin."))}
        />
      ) : (
        displayedMembers.map((member) => {
          const statusInfo = memberStatusLabelAndTone(member, props.swarm, m);
          const isKilled = member.state === "killed";
          const isCoordinator = member.role === "coordinator";
          const isWorktree = !isCoordinator && member.workspace === "worktree";
          const hasBotIdentity = Boolean(member.botId);
          const hasFailover = (member.failoverCount ?? 0) > 0 || Boolean(member.activeFailoverFrom);
          const memberBurn = budgetBurn.membersByName[member.name];
          const activePanel = openPanel?.memberName === member.name ? openPanel.panel : null;
          const landResult = landFeedbackByMember[member.name];
          const diffData = diffByMember[member.name];
          const diffError = diffErrorByMember[member.name];
          const hotSwapGuard = evaluateHotSwapModelGuard(member, targetModel);

          return (
            <SwarmCard
              key={member.name}
              tone={
                memberBurn?.status === "exceeded"
                  ? "danger"
                  : statusInfo.tone === "warning"
                    ? "warning"
                    : "default"
              }
              gap={10}
            >
              {/* Member Identity & Status Header */}
              <View
                layout={{
                  flexDirection: "row",
                  flexWrap: "wrap",
                  alignItems: "center",
                  gap: 6,
                }}
              >
                <Text fontSize={15} fontWeight="bold" color={theme.foreground}>
                  {member.name}
                </Text>
                <SwarmBadge label={statusInfo.label} tone={statusInfo.tone} />
                {isCoordinator ? <SwarmBadge label={m(msg("Coordinator"))} tone="primary" /> : null}
                {hasBotIdentity ? (
                  <SwarmBadge
                    icon="brain"
                    label={
                      member.botName
                        ? m(msg`Bot: ${{ name: member.botName }}`)
                        : m(msg("Persistent Bot"))
                    }
                    tone="primary"
                  />
                ) : null}
                {member.readOnly ? (
                  <SwarmBadge icon="eye" label={m(msg("Read-only"))} tone="muted" />
                ) : null}
                {isWorktree ? (
                  <SwarmBadge
                    icon="point.topleft.down.curvedto.point.bottomright.up"
                    label={member.branch || m(msg("Worktree"))}
                    tone={member.worktreeDirty ? "warning" : "neutral"}
                  />
                ) : null}
              </View>

              {/* Model, Effort, Failover & Usage Row */}
              <View
                layout={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 6 }}
              >
                <SwarmBadge
                  icon="cpu"
                  label={
                    member.model
                      ? member.reasoningEffort
                        ? `${member.model} · ${member.reasoningEffort}`
                        : member.model
                      : m(msg("Default model"))
                  }
                  tone="neutral"
                />
                {hasFailover ? (
                  <SwarmBadge
                    icon="bolt.circle"
                    label={
                      member.activeFailoverFrom
                        ? m(msg`Failover from ${{ from: member.activeFailoverFrom }}`)
                        : m(msg`Failover ×${{ count: member.failoverCount ?? 1 }}`)
                    }
                    tone="warning"
                  />
                ) : null}
                {member.metrics ? (
                  <Text fontSize={11} color={theme.secondary}>
                    {m(
                      msg`${{ tokens: formatCompactTokens(member.metrics.totalTokens) }} tok · ${{ turns: member.metrics.turns }} turns${{ cost: member.estimatedCostUsd ? ` · ${formatCostUsd(member.estimatedCostUsd)}` : "" }}`,
                    )}
                  </Text>
                ) : null}
              </View>

              {member.activity ? (
                <Text fontSize={12} lineHeight={17} color={theme.secondary} numberOfLines={3}>
                  {member.activity}
                </Text>
              ) : null}

              {member.owns && member.owns.length > 0 ? (
                <View layout={{ flexDirection: "row", flexWrap: "wrap", gap: 4 }}>
                  {member.owns.map((pathGlob) => (
                    <SwarmBadge key={pathGlob} icon="doc.text" label={pathGlob} tone="muted" />
                  ))}
                </View>
              ) : null}

              {landResult ? (
                <Text
                  fontSize={12}
                  color={landResult.landed ? theme.done : theme.danger}
                  numberOfLines={0}
                >
                  {landResult.landed
                    ? m(
                        msg`Landed (${{ strategy: landResult.strategy }})${{ sha: landResult.commitHash ? ` · ${landResult.commitHash.slice(0, 8)}` : "" }}`,
                      )
                    : landResult.message}
                </Text>
              ) : null}

              {/* 1-Click Surgical Control Strip */}
              {!isKilled ? (
                <View layout={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
                  {props.onOpenThread ? (
                    <SwarmChip
                      icon="bubble.left.and.text.bubble.right"
                      label={m(msg("Inspect Thread"))}
                      onPress={() =>
                        props.onOpenThread?.({
                          environmentId: props.environmentId,
                          threadId: member.threadId,
                          title: member.name,
                        })
                      }
                    />
                  ) : null}

                  {isWorktree && permissions.canInspectWorktree ? (
                    <SwarmChip
                      icon="doc.text"
                      selected={activePanel === "diff"}
                      label={m(msg("Inspect Diff"))}
                      disabled={busyKey !== null}
                      onPress={() => togglePanel(member, "diff")}
                    />
                  ) : null}

                  {(member.paused === true ? permissions.canResume : permissions.canPause) ? (
                    <SwarmChip
                      icon={member.paused === true ? "play" : "pause"}
                      tone={member.paused === true ? "success" : undefined}
                      label={member.paused === true ? m(msg("Resume")) : m(msg("Pause"))}
                      disabled={busyKey !== null}
                      onPress={() => void handlePauseOrResume(member)}
                    />
                  ) : null}

                  {permissions.canRedirect ? (
                    <SwarmChip
                      icon="arrow.uturn.forward"
                      selected={activePanel === "redirect"}
                      label={m(msg("Redirect"))}
                      disabled={busyKey !== null}
                      onPress={() => togglePanel(member, "redirect")}
                    />
                  ) : null}

                  {permissions.canSetModel ? (
                    <SwarmChip
                      icon="cpu"
                      selected={activePanel === "model"}
                      label={m(msg("Hot-Swap Model"))}
                      disabled={busyKey !== null}
                      onPress={() => togglePanel(member, "model")}
                    />
                  ) : null}

                  {isWorktree && permissions.canLand ? (
                    <SwarmChip
                      icon="point.topleft.down.curvedto.point.bottomright.up"
                      selected={activePanel === "land"}
                      tone="primary"
                      label={m(msg("Land Worktree"))}
                      disabled={busyKey !== null}
                      onPress={() => togglePanel(member, "land")}
                    />
                  ) : null}

                  {!isCoordinator &&
                  permissions.canRetry &&
                  (isMemberStalled(member, props.swarm) || member.state === "stopped") ? (
                    <SwarmChip
                      icon="arrow.triangle.2.circlepath"
                      tone="warning"
                      label={m(msg("Retry"))}
                      disabled={busyKey !== null}
                      onPress={() => void handleRetry(member)}
                    />
                  ) : null}

                  {!isCoordinator && permissions.canKill ? (
                    <SwarmChip
                      icon="trash"
                      tone="danger"
                      label={m(msg("Retire"))}
                      disabled={busyKey !== null}
                      onPress={() => void handleRetire(member)}
                    />
                  ) : null}
                </View>
              ) : null}

              {/* Inline Panel: Redirect */}
              {activePanel === "redirect" ? (
                <View layout={{ gap: 8, paddingTop: 4 }}>
                  <SwarmField
                    label={m(msg`Redirect ${member.name}`)}
                    value={redirectInstruction}
                    onChangeText={setRedirectInstruction}
                    multiline
                    minHeight={68}
                    placeholder={m(msg("Send course-correction instructions…"))}
                  />
                  <Button
                    label={
                      busyKey === `redirect:${member.name}`
                        ? m(msg("Sending…"))
                        : m(msg("Send redirect"))
                    }
                    tone="primary"
                    compact
                    disabled={busyKey !== null || redirectInstruction.trim().length === 0}
                    onPress={() => void handleRedirect(member)}
                  />
                </View>
              ) : null}

              {/* Inline Panel: Hot-Swap Model / Effort */}
              {activePanel === "model" ? (
                <View layout={{ gap: 10, paddingTop: 4 }}>
                  {modelOptions.length > 0 ? (
                    <View layout={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
                      {modelOptions.map((option) => {
                        const spec = `${option.selection.instanceId}/${option.selection.model}`;
                        return (
                          <SwarmChip
                            key={option.key}
                            label={option.shortName}
                            selected={targetModel === spec}
                            onPress={() => {
                              setTargetModel(spec);
                              setModelInputKey((k) => k + 1);
                            }}
                          />
                        );
                      })}
                    </View>
                  ) : null}

                  <View key={modelInputKey}>
                    <SwarmField
                      label={m(msg("Model spec"))}
                      value={targetModel}
                      onChangeText={setTargetModel}
                      placeholder={m(msg("provider/model or model-slug"))}
                    />
                  </View>

                  <View layout={{ gap: 6 }}>
                    <Text fontSize={12} fontWeight="semibold" color={theme.secondary}>
                      {m(msg("Reasoning effort"))}
                    </Text>
                    <View layout={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
                      <SwarmChip
                        label={m(msg("Keep default"))}
                        selected={targetEffort === null}
                        onPress={() => setTargetEffort(null)}
                      />
                      {REASONING_EFFORT_OPTIONS.map((option) => (
                        <SwarmChip
                          key={option}
                          label={option}
                          selected={targetEffort === option}
                          onPress={() => setTargetEffort(option)}
                        />
                      ))}
                    </View>
                  </View>

                  {hotSwapGuard.isWorking ? (
                    <View
                      layout={{
                        flexDirection: "row",
                        alignItems: "center",
                        justifyContent: "space-between",
                        gap: 10,
                      }}
                    >
                      <View layout={{ flex: 1, gap: 2 }}>
                        <Text fontSize={13} fontWeight="semibold" color={theme.warningForeground}>
                          {m(msg("Stop active turn if working"))}
                        </Text>
                        <Text fontSize={11} color={theme.secondary} numberOfLines={0}>
                          {hotSwapGuard.isCrossProvider
                            ? m(
                                msg(
                                  "Required for switching an actively working member across providers.",
                                ),
                              )
                            : m(msg("Interrupt the current turn to apply the model change now."))}
                        </Text>
                      </View>
                      <Switch value={confirmStopIfWorking} onChange={setConfirmStopIfWorking} />
                    </View>
                  ) : null}

                  <View
                    layout={{
                      flexDirection: "row",
                      alignItems: "center",
                      justifyContent: "space-between",
                      gap: 10,
                    }}
                  >
                    <Text fontSize={13} color={theme.foreground} layout={{ flex: 1 }}>
                      {m(msg("Resume worker after switching"))}
                    </Text>
                    <Switch value={resumeAfterSwap} onChange={setResumeAfterSwap} />
                  </View>

                  <Button
                    label={
                      busyKey === `model:${member.name}`
                        ? m(msg("Switching…"))
                        : m(msg("Apply model swap"))
                    }
                    tone="primary"
                    compact
                    disabled={
                      busyKey !== null ||
                      targetModel.trim().length === 0 ||
                      (hotSwapGuard.requiresStopConfirmation && !confirmStopIfWorking)
                    }
                    onPress={() => void handleHotSwapModel(member)}
                  />
                </View>
              ) : null}

              {/* Inline Panel: Direct Land Worktree */}
              {activePanel === "land" ? (
                <View layout={{ gap: 10, paddingTop: 4 }}>
                  <View layout={{ gap: 6 }}>
                    <Text fontSize={12} fontWeight="semibold" color={theme.secondary}>
                      {m(msg("Integration strategy"))}
                    </Text>
                    <SegmentedControl<AgySwarmLandStrategy>
                      options={[
                        { value: "merge", label: m(msg("Merge")) },
                        { value: "squash", label: m(msg("Squash")) },
                        { value: "cherry-pick", label: m(msg("Cherry-pick")) },
                      ]}
                      selected={landStrategy}
                      onSelect={setLandStrategy}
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
                      {m(msg("Retire worker & clean up worktree after landing"))}
                    </Text>
                    <Switch value={landKillAfter} onChange={setLandKillAfter} />
                  </View>
                  <Button
                    label={
                      busyKey === `land:${member.name}`
                        ? m(msg("Landing…"))
                        : m(msg`Land ${member.name}`)
                    }
                    tone="primary"
                    compact
                    disabled={busyKey !== null}
                    onPress={() => void handleDirectLand(member)}
                  />
                </View>
              ) : null}

              {/* Inline Panel: Worktree Diff Inspector */}
              {activePanel === "diff" ? (
                <View layout={{ gap: 8, paddingTop: 4 }}>
                  {busyKey === `diff:${member.name}` ? (
                    <Text fontSize={12} color={theme.secondary}>
                      {m(msg("Loading worktree diff…"))}
                    </Text>
                  ) : diffError ? (
                    <Text fontSize={12} color={theme.danger} numberOfLines={0}>
                      {diffError}
                    </Text>
                  ) : diffData ? (
                    <View layout={{ gap: 8 }}>
                      <View layout={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
                        <SwarmBadge
                          label={`${diffData.branch} → ${diffData.baseRef}`}
                          tone="primary"
                        />
                        <SwarmBadge
                          label={m(msg`${{ count: diffData.files.length }} files`)}
                          tone="neutral"
                        />
                        {diffData.dirty ? (
                          <SwarmBadge label={m(msg("Dirty worktree"))} tone="warning" />
                        ) : null}
                      </View>
                      {diffData.files.map((file) => (
                        <Text
                          key={file.path}
                          fontSize={12}
                          color={theme.foreground}
                          numberOfLines={1}
                        >
                          {`${file.status} ${file.path} (+${file.additions} / -${file.deletions})`}
                        </Text>
                      ))}
                      {diffData.diff.trim().length > 0 ? (
                        <View
                          layout={{
                            paddingLeft: 10,
                            paddingRight: 10,
                            paddingTop: 8,
                            paddingBottom: 8,
                          }}
                          style={{ background: theme.codeBackground, cornerRadius: 10 }}
                        >
                          <Text
                            fontSize={11}
                            lineHeight={16}
                            color={theme.foreground}
                            numberOfLines={40}
                          >
                            {diffData.diff.slice(0, 4000)}
                          </Text>
                        </View>
                      ) : (
                        <Text fontSize={12} color={theme.secondary}>
                          {m(msg("No committed diff against base ref."))}
                        </Text>
                      )}
                      {diffData.truncated ? (
                        <Text fontSize={11} color={theme.muted}>
                          {m(msg("Diff output truncated for mobile preview."))}
                        </Text>
                      ) : null}
                    </View>
                  ) : null}
                </View>
              ) : null}
            </SwarmCard>
          );
        })
      )}
    </View>
  );
}
