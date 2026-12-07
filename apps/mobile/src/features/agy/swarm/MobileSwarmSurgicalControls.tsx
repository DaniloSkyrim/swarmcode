// Fork: 1-click surgical swarm worker controls (Pause/Resume, Redirect, Direct Hot-Swap Model/Effort
// with busy cross-provider stopIfWorking confirmation, Inspect Diff sheet, Direct Land with conflict
// dry-run & strategy picker, and Guided Multi-Worktree Consolidation).
import { useAtomValue } from "@effect/atom-react";
import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import {
  type AgySwarmLandBatchResult,
  type AgySwarmLandStrategy,
  type AgySwarmMember,
  type AgySwarmSnapshot,
  type AgySwarmWorktreeDiffResult,
  type AgySwarmWorktreePreviewItem,
  type AgySwarmWorktreePreviewResult,
} from "@t3tools/contracts";
import * as Haptics from "expo-haptics";
import { msg, T, useGT, useMessages, Var, type Msg } from "gt-react-native";
import { useState } from "react";
import { Modal, Pressable, ScrollView, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { AppBar } from "../../../components/ui/AppBar";
import { SymbolView } from "../../../components/ui/AppSymbol";
import { AppText as Text, AppTextInput as TextInput } from "../../../components/ui/AppText";
import { Button } from "../../../components/ui/Button";
import { Chip } from "../../../components/ui/Chip";
import * as Dialog from "../../../components/ui/Dialog";
import { KeyboardSheetBody } from "../../../components/ui/KeyboardSheetBody";
import { ScreenContent } from "../../../components/ui/ScreenContent";
import { SegmentedControl } from "../../../components/ui/SegmentedControl";
import { cn } from "../../../lib/cn";
import { agySwarmEnvironment } from "../../../state/agySwarm";
import { serverEnvironment } from "../../../state/server";
import { useAtomCommand } from "../../../state/use-atom-command";
import type { SwarmScreenTarget } from "./MobileSwarmSummaryWidgets";

const LAND_STRATEGY_LABELS = {
  merge: msg({ context: "git land strategy" })`Merge`,
  squash: msg({ context: "git land strategy" })`Squash`,
  "cherry-pick": msg({ context: "git land strategy" })`Cherry-pick`,
} as const satisfies Record<AgySwarmLandStrategy, string | Msg>;

const REASONING_EFFORT_OPTIONS = ["low", "medium", "high", "xhigh"] as const;

function parseProviderPrefix(modelSpec: string): string | null {
  const slashIndex = modelSpec.indexOf("/");
  if (slashIndex <= 0) return null;
  return modelSpec.slice(0, slashIndex).trim() || null;
}

function isStopIfWorkingRequiredError(message: string | null | undefined): boolean {
  if (!message) return false;
  return /stopIfWorking|while it is working/iu.test(message);
}

export interface MobileSwarmHeaderControlsProps {
  readonly target: SwarmScreenTarget;
  readonly swarm: AgySwarmSnapshot;
  readonly onOpenConsolidate: () => void;
}

export function MobileSwarmHeaderControls(props: MobileSwarmHeaderControlsProps) {
  const gt = useGT();
  const resolve = useMessages();
  const canPause = useAtomValue(
    agySwarmEnvironment.pause.permissionAtom(props.target.environmentId),
  );
  const canResume = useAtomValue(
    agySwarmEnvironment.resume.permissionAtom(props.target.environmentId),
  );
  const canLandBatch = useAtomValue(
    agySwarmEnvironment.landBatch.permissionAtom(props.target.environmentId),
  );
  const canPreview = useAtomValue(
    agySwarmEnvironment.worktreePreview.permissionAtom(props.target.environmentId),
  );

  const pauseSwarm = useAtomCommand(agySwarmEnvironment.pause, {
    label: "pause swarm",
    reportFailure: false,
  });
  const resumeSwarm = useAtomCommand(agySwarmEnvironment.resume, {
    label: "resume swarm",
    reportFailure: false,
  });

  const [busyAction, setBusyAction] = useState<"pause" | "resume" | null>(null);

  const liveMembers = props.swarm.members.filter((member) => member.state !== "killed");
  const hasPaused = liveMembers.some((member) => member.paused === true);
  const hasUnpaused = liveMembers.some((member) => member.paused !== true);
  const worktreeWorkers = liveMembers.filter(
    (member) => member.role !== "coordinator" && member.workspace === "worktree",
  );

  const showPauseAll = canPause && hasUnpaused && props.swarm.doneAt === null;
  const showResumeAll = canResume && hasPaused;
  const showConsolidate =
    (canLandBatch || canPreview) &&
    (worktreeWorkers.length > 0 || props.swarm.pendingConsolidationId !== undefined);

  if (!showPauseAll && !showResumeAll && !showConsolidate) {
    return null;
  }

  const handlePauseAll = async () => {
    if (busyAction !== null) return;
    setBusyAction("pause");
    const result = await pauseSwarm({
      environmentId: props.target.environmentId,
      input: { threadId: props.target.threadId },
    });
    setBusyAction(null);
    if (result._tag === "Failure") {
      if (isAtomCommandInterrupted(result)) return;
      Dialog.alert(
        gt`Couldn't pause swarm`,
        thrownErrorMessage(squashAtomCommandFailure(result), resolve) ?? gt`Try again.`,
      );
      return;
    }
    void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
  };

  const handleResumeAll = async () => {
    if (busyAction !== null) return;
    setBusyAction("resume");
    const result = await resumeSwarm({
      environmentId: props.target.environmentId,
      input: { threadId: props.target.threadId },
    });
    setBusyAction(null);
    if (result._tag === "Failure") {
      if (isAtomCommandInterrupted(result)) return;
      Dialog.alert(
        gt`Couldn't resume swarm`,
        thrownErrorMessage(squashAtomCommandFailure(result), resolve) ?? gt`Try again.`,
      );
      return;
    }
    void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
  };

  return (
    <View
      testID="mobile-swarm-header-controls"
      className="flex-row flex-wrap items-center gap-2 pb-2"
    >
      {showPauseAll ? (
        <Chip
          size="small"
          icon="pause"
          label={busyAction === "pause" ? gt`Pausing…` : gt`Pause all`}
          disabled={busyAction !== null}
          onPress={() => void handlePauseAll()}
        />
      ) : null}
      {showResumeAll ? (
        <Chip
          size="small"
          icon="play"
          selected
          label={busyAction === "resume" ? gt`Resuming…` : gt`Resume all`}
          disabled={busyAction !== null}
          onPress={() => void handleResumeAll()}
        />
      ) : null}
      {showConsolidate ? (
        <Chip
          size="small"
          icon="point.topleft.down.curvedto.point.bottomright.up"
          selected={props.swarm.pendingConsolidationId !== undefined}
          label={
            worktreeWorkers.length > 0
              ? gt`Consolidate (${{ count: worktreeWorkers.length }})`
              : gt`Consolidate worktrees`
          }
          onPress={props.onOpenConsolidate}
        />
      ) : null}
    </View>
  );
}

export interface MobileSwarmWorkerSurgicalBarProps {
  readonly target: SwarmScreenTarget;
  readonly member: AgySwarmMember;
  readonly disabled?: boolean;
}

export function MobileSwarmWorkerSurgicalBar(props: MobileSwarmWorkerSurgicalBarProps) {
  const gt = useGT();
  const resolve = useMessages();
  const insets = useSafeAreaInsets();
  const { member, target } = props;

  const canPause = useAtomValue(agySwarmEnvironment.pause.permissionAtom(target.environmentId));
  const canResume = useAtomValue(agySwarmEnvironment.resume.permissionAtom(target.environmentId));
  const canRedirect = useAtomValue(
    agySwarmEnvironment.redirect.permissionAtom(target.environmentId),
  );
  const canSetModel = useAtomValue(
    agySwarmEnvironment.setModel.permissionAtom(target.environmentId),
  );
  const canDiff = useAtomValue(
    agySwarmEnvironment.worktreeDiff.permissionAtom(target.environmentId),
  );
  const canLand = useAtomValue(agySwarmEnvironment.land.permissionAtom(target.environmentId));
  const canPreview = useAtomValue(
    agySwarmEnvironment.worktreePreview.permissionAtom(target.environmentId),
  );
  const providers = useAtomValue(serverEnvironment.providersValueAtom(target.environmentId)) ?? [];

  const pauseWorker = useAtomCommand(agySwarmEnvironment.pause, {
    label: "pause swarm worker",
    reportFailure: false,
  });
  const resumeWorker = useAtomCommand(agySwarmEnvironment.resume, {
    label: "resume swarm worker",
    reportFailure: false,
  });
  const redirectWorker = useAtomCommand(agySwarmEnvironment.redirect, {
    label: "redirect swarm worker",
    reportFailure: false,
  });
  const setModelCommand = useAtomCommand(agySwarmEnvironment.setModel, {
    label: "switch swarm worker model",
    reportFailure: false,
  });
  const loadDiffCommand = useAtomCommand(agySwarmEnvironment.worktreeDiff, {
    label: "inspect worker worktree diff",
    reportFailure: false,
  });
  const previewCommand = useAtomCommand(agySwarmEnvironment.worktreePreview, {
    label: "preview worker worktree land",
    reportFailure: false,
  });
  const landCommand = useAtomCommand(agySwarmEnvironment.land, {
    label: "land worker worktree",
    reportFailure: false,
  });

  const [busy, setBusy] = useState(false);

  const [redirectOpen, setRedirectOpen] = useState(false);
  const [redirectText, setRedirectText] = useState("");

  const [modelOpen, setModelOpen] = useState(false);
  const [modelInput, setModelInput] = useState("");
  const [effortInput, setEffortInput] = useState<string>("");
  const [resumeOnSwitch, setResumeOnSwitch] = useState(false);

  const [diffOpen, setDiffOpen] = useState(false);
  const [diffLoading, setDiffLoading] = useState(false);
  const [diffError, setDiffError] = useState<string | null>(null);
  const [diffData, setDiffData] = useState<AgySwarmWorktreeDiffResult | null>(null);

  const [landOpen, setLandOpen] = useState(false);
  const [landStrategy, setLandStrategy] = useState<AgySwarmLandStrategy>("merge");
  const [landKillAfter, setLandKillAfter] = useState(true);
  const [landPreviewLoading, setLandPreviewLoading] = useState(false);
  const [landPreview, setLandPreview] = useState<AgySwarmWorktreePreviewItem | null>(null);
  const [landPreviewError, setLandPreviewError] = useState<string | null>(null);
  const [landing, setLanding] = useState(false);

  if (member.state === "killed") return null;

  const isWorktreeWorker = member.role !== "coordinator" && member.workspace === "worktree";
  const isPaused = member.paused === true;

  const modelCatalogOptions: Array<{
    readonly spec: string;
    readonly label: string;
    readonly providerLabel: string;
  }> = [];
  for (const provider of providers) {
    if (!provider.enabled) continue;
    const providerLabel = provider.displayName ?? provider.instanceId;
    for (const model of provider.models) {
      modelCatalogOptions.push({
        spec: `${provider.instanceId}/${model.slug}`,
        label: model.name || model.slug,
        providerLabel,
      });
    }
  }

  const handlePauseOrResume = async () => {
    if (busy || props.disabled) return;
    setBusy(true);
    const result = isPaused
      ? await resumeWorker({
          environmentId: target.environmentId,
          input: { threadId: target.threadId, name: member.name },
        })
      : await pauseWorker({
          environmentId: target.environmentId,
          input: { threadId: target.threadId, name: member.name },
        });
    setBusy(false);
    if (result._tag === "Failure") {
      if (isAtomCommandInterrupted(result)) return;
      Dialog.alert(
        isPaused
          ? gt`Couldn't resume @${{ member: member.name }}`
          : gt`Couldn't pause @${{ member: member.name }}`,
        thrownErrorMessage(squashAtomCommandFailure(result), resolve) ?? gt`Try again.`,
      );
      return;
    }
    void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
  };

  const handleSendRedirect = async () => {
    const trimmed = redirectText.trim();
    if (!trimmed || busy) return;
    setBusy(true);
    const result = await redirectWorker({
      environmentId: target.environmentId,
      input: {
        threadId: target.threadId,
        name: member.name,
        instruction: trimmed,
      },
    });
    setBusy(false);
    if (result._tag === "Failure") {
      if (isAtomCommandInterrupted(result)) return;
      Dialog.alert(
        gt`Couldn't redirect @${{ member: member.name }}`,
        thrownErrorMessage(squashAtomCommandFailure(result), resolve) ?? gt`Try again.`,
      );
      return;
    }
    void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
    setRedirectText("");
    setRedirectOpen(false);
  };

  const openModelModal = () => {
    const currentSpec =
      member.instanceId && member.model
        ? `${member.instanceId}/${member.model}`
        : (member.model ?? "");
    setModelInput(currentSpec);
    setEffortInput(member.reasoningEffort ?? "");
    setResumeOnSwitch(member.state === "stopped");
    setModelOpen(true);
  };

  const executeSetModel = async (stopIfWorking: boolean) => {
    const trimmedModel = modelInput.trim();
    if (!trimmedModel || busy) return;
    setBusy(true);
    const trimmedEffort = effortInput.trim();
    const result = await setModelCommand({
      environmentId: target.environmentId,
      input: {
        threadId: target.threadId,
        name: member.name,
        model: trimmedModel,
        ...(trimmedEffort ? { reasoningEffort: trimmedEffort } : {}),
        ...(resumeOnSwitch ? { resume: true } : {}),
        ...(stopIfWorking ? { stopIfWorking: true } : {}),
      },
    });
    setBusy(false);
    if (result._tag === "Failure") {
      if (isAtomCommandInterrupted(result)) return;
      const message = thrownErrorMessage(squashAtomCommandFailure(result), resolve);
      if (!stopIfWorking && isStopIfWorkingRequiredError(message)) {
        Dialog.confirm({
          title: gt`Stop @${{ member: member.name }} to switch provider?`,
          message:
            message ??
            gt`Switching to another provider while this worker is running requires stopping its current turn first.`,
          confirmText: gt`Stop & switch`,
          destructive: true,
          onConfirm: () => void executeSetModel(true),
        });
        return;
      }
      Dialog.alert(
        gt`Couldn't switch model for @${{ member: member.name }}`,
        message ?? gt`Try again.`,
      );
      return;
    }
    void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
    setModelOpen(false);
  };

  const handleSubmitModel = () => {
    const trimmedModel = modelInput.trim();
    if (!trimmedModel || busy) return;
    const targetProvider = parseProviderPrefix(trimmedModel);
    const isBusyCrossProvider =
      member.state === "working" &&
      targetProvider !== null &&
      member.instanceId !== null &&
      targetProvider !== member.instanceId;
    if (isBusyCrossProvider) {
      Dialog.confirm({
        title: gt`Stop @${{ member: member.name }} to switch provider?`,
        message: gt`@${{ member: member.name }} is currently working on ${{ from: member.instanceId }}. Switching to ${{ to: targetProvider }} will stop its active turn first.`,
        confirmText: gt`Stop & switch`,
        destructive: true,
        onConfirm: () => void executeSetModel(true),
      });
      return;
    }
    void executeSetModel(false);
  };

  const fetchDiff = async () => {
    setDiffLoading(true);
    setDiffError(null);
    const result = await loadDiffCommand({
      environmentId: target.environmentId,
      input: { threadId: target.threadId, name: member.name },
    });
    setDiffLoading(false);
    if (result._tag === "Failure") {
      if (isAtomCommandInterrupted(result)) return;
      setDiffError(
        thrownErrorMessage(squashAtomCommandFailure(result), resolve) ?? gt`Couldn't load diff.`,
      );
      return;
    }
    setDiffData(result.value);
  };

  const openDiffModal = () => {
    setDiffOpen(true);
    void fetchDiff();
  };

  const fetchLandPreview = async (strategy: AgySwarmLandStrategy) => {
    if (!canPreview) return;
    setLandPreviewLoading(true);
    setLandPreviewError(null);
    const result = await previewCommand({
      environmentId: target.environmentId,
      input: {
        threadId: target.threadId,
        names: [member.name],
        strategy,
      },
    });
    setLandPreviewLoading(false);
    if (result._tag === "Failure") {
      if (isAtomCommandInterrupted(result)) return;
      setLandPreviewError(
        thrownErrorMessage(squashAtomCommandFailure(result), resolve) ??
          gt`Couldn't run dry-run preview.`,
      );
      return;
    }
    setLandPreview(result.value.items[0] ?? null);
  };

  const openLandModal = () => {
    setLandOpen(true);
    setLandPreview(null);
    setLandPreviewError(null);
    void fetchLandPreview(landStrategy);
  };

  const handleLand = async () => {
    if (landing || !canLand) return;
    setLanding(true);
    const result = await landCommand({
      environmentId: target.environmentId,
      input: {
        threadId: target.threadId,
        name: member.name,
        strategy: landStrategy,
        killAfter: landKillAfter,
      },
    });
    setLanding(false);
    if (result._tag === "Failure") {
      if (isAtomCommandInterrupted(result)) return;
      Dialog.alert(
        gt`Couldn't land @${{ member: member.name }}`,
        thrownErrorMessage(squashAtomCommandFailure(result), resolve) ?? gt`Try again.`,
      );
      return;
    }
    const outcome = result.value;
    if (!outcome.landed) {
      Dialog.alert(gt`Land blocked for @${{ member: member.name }}`, outcome.message);
      return;
    }
    void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
    setLandOpen(false);
    Dialog.alert(gt`Landed @${{ member: member.name }}`, outcome.message);
  };

  const hasAnyAction =
    (isPaused ? canResume : canPause) ||
    canRedirect ||
    canSetModel ||
    (isWorktreeWorker && (canDiff || canLand));

  if (!hasAnyAction) return null;

  return (
    <View testID={`worker-surgical-bar-${member.name}`} className="pt-2">
      <View className="flex-row flex-wrap items-center gap-1.5">
        {isPaused && canResume ? (
          <Chip
            size="small"
            icon="play"
            selected
            label={gt`Resume`}
            disabled={busy || props.disabled}
            onPress={() => void handlePauseOrResume()}
          />
        ) : !isPaused && canPause ? (
          <Chip
            size="small"
            icon="pause"
            label={gt`Pause`}
            disabled={busy || props.disabled}
            onPress={() => void handlePauseOrResume()}
          />
        ) : null}

        {canRedirect ? (
          <Chip
            size="small"
            icon="arrow.uturn.forward"
            label={gt`Redirect`}
            disabled={busy || props.disabled}
            onPress={() => setRedirectOpen(true)}
          />
        ) : null}

        {canSetModel ? (
          <Chip
            size="small"
            icon="arrow.left.arrow.right"
            label={gt`Model`}
            disabled={busy || props.disabled}
            onPress={openModelModal}
          />
        ) : null}

        {isWorktreeWorker && canDiff ? (
          <Chip
            size="small"
            icon="file.diff"
            label={gt`Diff`}
            disabled={busy || props.disabled}
            onPress={openDiffModal}
          />
        ) : null}

        {isWorktreeWorker && canLand ? (
          <Chip
            size="small"
            icon="point.topleft.down.curvedto.point.bottomright.up"
            label={gt`Land`}
            disabled={busy || props.disabled}
            onPress={openLandModal}
          />
        ) : null}
      </View>

      <Modal
        visible={redirectOpen}
        animationType="slide"
        presentationStyle="pageSheet"
        onRequestClose={() => setRedirectOpen(false)}
      >
        <View collapsable={false} className="flex-1 bg-sheet">
          <AppBar
            title={gt`Redirect @${{ member: member.name }}`}
            onClose={() => setRedirectOpen(false)}
          />
          <ScreenContent>
            <KeyboardSheetBody>
              <ScrollView
                nestedScrollEnabled
                keyboardShouldPersistTaps="handled"
                className="flex-1"
                contentContainerClassName="gap-3.5 pb-6"
              >
                <Text className="text-xs text-foreground-muted">
                  <T>Interrupt or steer this worker with a fresh instruction.</T>
                </Text>
                <TextInput
                  multiline
                  value={redirectText}
                  editable={!busy}
                  placeholder={gt`Focus on fixing the failing typecheck in MobileSwarmDagTab.tsx…`}
                  accessibilityLabel={gt`Redirect instruction`}
                  onChangeText={setRedirectText}
                  className="min-h-28"
                />
                <View className="flex-row items-center justify-end gap-2">
                  <Button
                    tone="secondary"
                    size="compact"
                    label={gt`Cancel`}
                    disabled={busy}
                    onPress={() => setRedirectOpen(false)}
                  />
                  <Button
                    tone="primary"
                    size="compact"
                    label={busy ? gt`Sending…` : gt`Send redirect`}
                    loading={busy}
                    disabled={busy || redirectText.trim().length === 0}
                    onPress={() => void handleSendRedirect()}
                  />
                </View>
              </ScrollView>
            </KeyboardSheetBody>
          </ScreenContent>
        </View>
      </Modal>

      <Modal
        visible={modelOpen}
        animationType="slide"
        presentationStyle="pageSheet"
        onRequestClose={() => setModelOpen(false)}
      >
        <View collapsable={false} className="flex-1 bg-sheet">
          <AppBar
            title={gt`Switch model`}
            subtitle={`@${member.name}`}
            onClose={() => setModelOpen(false)}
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
                <View className="gap-1.5">
                  <Text className="text-xs font-t3-medium text-foreground-muted">
                    <T>Model identifier</T>
                  </Text>
                  <TextInput
                    autoCapitalize="none"
                    autoCorrect={false}
                    value={modelInput}
                    editable={!busy}
                    placeholder={gt`provider/model-slug or model-slug`}
                    accessibilityLabel={gt`Target model`}
                    onChangeText={setModelInput}
                  />
                </View>

                {modelCatalogOptions.length > 0 ? (
                  <View className="gap-1.5">
                    <Text className="text-xs font-t3-medium text-foreground-muted">
                      <T>Available provider models</T>
                    </Text>
                    <View className="flex-row flex-wrap gap-1.5">
                      {modelCatalogOptions.slice(0, 16).map((option) => (
                        <Chip
                          key={option.spec}
                          size="small"
                          label={`${option.providerLabel}: ${option.label}`}
                          selected={modelInput.trim() === option.spec}
                          onPress={() => setModelInput(option.spec)}
                        />
                      ))}
                    </View>
                  </View>
                ) : null}

                <View className="gap-1.5">
                  <Text className="text-xs font-t3-medium text-foreground-muted">
                    <T>Reasoning effort</T>
                  </Text>
                  <View className="flex-row flex-wrap gap-1.5">
                    <Chip
                      size="small"
                      label={gt`Default`}
                      selected={effortInput === ""}
                      onPress={() => setEffortInput("")}
                    />
                    {REASONING_EFFORT_OPTIONS.map((effort) => (
                      <Chip
                        key={effort}
                        size="small"
                        label={effort}
                        selected={effortInput === effort}
                        onPress={() => setEffortInput(effort)}
                      />
                    ))}
                  </View>
                </View>

                <View className="flex-row flex-wrap gap-2">
                  <Chip
                    size="small"
                    label={gt`Resume after switch`}
                    selected={resumeOnSwitch}
                    onPress={() => setResumeOnSwitch((current) => !current)}
                  />
                </View>

                <View className="flex-row items-center justify-end gap-2 pt-2">
                  <Button
                    tone="secondary"
                    size="compact"
                    label={gt`Cancel`}
                    disabled={busy}
                    onPress={() => setModelOpen(false)}
                  />
                  <Button
                    tone="primary"
                    size="compact"
                    label={busy ? gt`Switching…` : gt`Apply model`}
                    loading={busy}
                    disabled={busy || modelInput.trim().length === 0}
                    onPress={handleSubmitModel}
                  />
                </View>
              </ScrollView>
            </KeyboardSheetBody>
          </ScreenContent>
        </View>
      </Modal>

      <Modal
        visible={diffOpen}
        animationType="slide"
        presentationStyle="pageSheet"
        onRequestClose={() => setDiffOpen(false)}
      >
        <View collapsable={false} className="flex-1 bg-sheet">
          <AppBar
            title={gt`Worktree diff`}
            subtitle={`@${member.name}`}
            onClose={() => setDiffOpen(false)}
            actions={[
              {
                icon: "arrow.clockwise",
                accessibilityLabel: gt`Refresh diff`,
                onPress: () => void fetchDiff(),
              },
            ]}
          />
          <ScreenContent>
            <ScrollView
              nestedScrollEnabled
              className="flex-1"
              contentContainerClassName="gap-3 px-5 pt-3"
              contentContainerStyle={{ paddingBottom: Math.max(insets.bottom, 20) + 12 }}
            >
              {diffLoading ? (
                <Text className="py-6 text-center text-sm text-foreground-muted">
                  <T>Loading worktree diff…</T>
                </Text>
              ) : diffError ? (
                <View className="gap-2 rounded-2xl bg-danger/15 p-4">
                  <Text className="text-xs text-danger-foreground">{diffError}</Text>
                </View>
              ) : diffData ? (
                <>
                  <View className="gap-1 rounded-2xl border border-border bg-subtle/70 p-3.5">
                    <Text className="font-mono text-xs font-t3-bold text-foreground">
                      {diffData.branch} ← {diffData.baseRef}
                    </Text>
                    <Text className="text-xs text-foreground-muted tabular-nums">
                      <T>
                        <Var>{diffData.files.length}</Var> changed files
                      </T>
                    </Text>
                    {diffData.dirty ? (
                      <Text className="text-xs text-warning-foreground">
                        <T>
                          Uncommitted files: <Var>{diffData.dirtyFiles.join(", ")}</Var>
                        </T>
                      </Text>
                    ) : null}
                  </View>

                  {diffData.files.length > 0 ? (
                    <View className="gap-1.5 rounded-2xl border border-border bg-subtle/60 p-3.5">
                      <Text className="text-xs font-t3-medium text-foreground-muted">
                        <T>Changed files</T>
                      </Text>
                      {diffData.files.map((file) => (
                        <View
                          key={file.path}
                          className="flex-row items-center justify-between gap-2"
                        >
                          <Text
                            numberOfLines={1}
                            className="min-w-0 flex-1 font-mono text-xs text-foreground"
                          >
                            {file.status} {file.path}
                          </Text>
                          <Text className="shrink-0 font-mono text-xs tabular-nums text-foreground-muted">
                            +{file.additions} -{file.deletions}
                          </Text>
                        </View>
                      ))}
                    </View>
                  ) : null}

                  {diffData.truncated ? (
                    <Text className="text-xs text-warning-foreground">
                      <T>Diff output was truncated for mobile preview.</T>
                    </Text>
                  ) : null}

                  <View className="rounded-2xl border border-border bg-subtle p-3">
                    <Text selectable className="font-mono text-[11px] text-foreground">
                      {diffData.diff.trim().length > 0 ? diffData.diff : gt`No diff hunks.`}
                    </Text>
                  </View>
                </>
              ) : null}
            </ScrollView>
          </ScreenContent>
        </View>
      </Modal>

      <Modal
        visible={landOpen}
        animationType="slide"
        presentationStyle="pageSheet"
        onRequestClose={() => setLandOpen(false)}
      >
        <View collapsable={false} className="flex-1 bg-sheet">
          <AppBar
            title={gt`Land @${{ member: member.name }}`}
            subtitle={member.branch ?? gt`Worktree`}
            onClose={() => setLandOpen(false)}
          />
          <ScreenContent>
            <ScrollView
              nestedScrollEnabled
              className="flex-1"
              contentContainerClassName="gap-3.5 px-5 pt-3"
              contentContainerStyle={{ paddingBottom: Math.max(insets.bottom, 20) + 12 }}
            >
              <View className="gap-1.5">
                <Text className="text-xs font-t3-medium text-foreground-muted">
                  <T>Integration strategy</T>
                </Text>
                <SegmentedControl
                  size="compact"
                  selected={landStrategy}
                  onSelect={(next) => {
                    setLandStrategy(next);
                    void fetchLandPreview(next);
                  }}
                  options={[
                    { value: "merge", label: resolve(LAND_STRATEGY_LABELS.merge) },
                    { value: "squash", label: resolve(LAND_STRATEGY_LABELS.squash) },
                    { value: "cherry-pick", label: resolve(LAND_STRATEGY_LABELS["cherry-pick"]) },
                  ]}
                />
              </View>

              <View className="flex-row flex-wrap gap-2">
                <Chip
                  size="small"
                  label={gt`Retire worker after landing`}
                  selected={landKillAfter}
                  onPress={() => setLandKillAfter((current) => !current)}
                />
              </View>

              <View className="gap-2 rounded-2xl border border-border bg-subtle/70 p-3.5">
                <View className="flex-row items-center justify-between">
                  <Text className="text-xs font-t3-bold text-foreground">
                    <T>Conflict dry-run</T>
                  </Text>
                  {canPreview ? (
                    <Chip
                      size="small"
                      icon="arrow.clockwise"
                      label={gt`Re-check`}
                      disabled={landPreviewLoading}
                      onPress={() => void fetchLandPreview(landStrategy)}
                    />
                  ) : null}
                </View>
                {landPreviewLoading ? (
                  <Text className="text-xs text-foreground-muted">
                    <T>Checking mergeability…</T>
                  </Text>
                ) : landPreviewError ? (
                  <Text className="text-xs text-danger-foreground">{landPreviewError}</Text>
                ) : landPreview ? (
                  <View className="gap-1.5">
                    <View className="flex-row flex-wrap items-center gap-2">
                      <View
                        className={cn(
                          "rounded-md px-1.5 py-0.5",
                          landPreview.clean && !landPreview.dirty && !landPreview.coordinatorDirty
                            ? "bg-adaptive-emerald-500-a12-a16"
                            : "bg-warning",
                        )}
                      >
                        <Text
                          className={cn(
                            "text-[11px] font-t3-medium",
                            landPreview.clean && !landPreview.dirty && !landPreview.coordinatorDirty
                              ? "text-adaptive-emerald-700-300"
                              : "text-warning-foreground",
                          )}
                        >
                          {landPreview.clean ? <T>Clean merge</T> : <T>Conflicts detected</T>}
                        </Text>
                      </View>
                      <Text className="font-mono text-xs tabular-nums text-foreground-muted">
                        <T>
                          <Var>{landPreview.aheadCommits}</Var> commits ·{" "}
                          <Var>{landPreview.diffStat.filesChanged}</Var>f (+
                          <Var>{landPreview.diffStat.insertions}</Var> -
                          <Var>{landPreview.diffStat.deletions}</Var>)
                        </T>
                      </Text>
                    </View>
                    {landPreview.dirty ? (
                      <Text className="text-xs text-warning-foreground">
                        <T>
                          Worker worktree has uncommitted files:{" "}
                          <Var>{landPreview.dirtyFiles.join(", ")}</Var>
                        </T>
                      </Text>
                    ) : null}
                    {landPreview.coordinatorDirty ? (
                      <Text className="text-xs text-warning-foreground">
                        <T>Coordinator working tree has uncommitted changes.</T>
                      </Text>
                    ) : null}
                    {landPreview.conflicts.length > 0 ? (
                      <Text className="text-xs text-danger-foreground">
                        <T>
                          Conflicting files: <Var>{landPreview.conflicts.join(", ")}</Var>
                        </T>
                      </Text>
                    ) : null}
                    {landPreview.error ? (
                      <Text className="text-xs text-danger-foreground">{landPreview.error}</Text>
                    ) : null}
                  </View>
                ) : (
                  <Text className="text-xs text-foreground-muted">
                    <T>Dry-run preview unavailable.</T>
                  </Text>
                )}
              </View>

              <View className="flex-row items-center justify-end gap-2 pt-2">
                <Button
                  tone="secondary"
                  size="compact"
                  label={gt`Cancel`}
                  disabled={landing}
                  onPress={() => setLandOpen(false)}
                />
                <Button
                  tone="primary"
                  size="compact"
                  icon="point.topleft.down.curvedto.point.bottomright.up"
                  label={landing ? gt`Landing…` : gt`Land worktree`}
                  loading={landing}
                  disabled={landing || !canLand}
                  onPress={() => void handleLand()}
                />
              </View>
            </ScrollView>
          </ScreenContent>
        </View>
      </Modal>
    </View>
  );
}

export interface MobileSwarmConsolidationSheetProps {
  readonly visible: boolean;
  readonly target: SwarmScreenTarget;
  readonly swarm: AgySwarmSnapshot;
  readonly onClose: () => void;
}

export function MobileSwarmConsolidationSheet(props: MobileSwarmConsolidationSheetProps) {
  const gt = useGT();
  const resolve = useMessages();
  const insets = useSafeAreaInsets();
  const canPreview = useAtomValue(
    agySwarmEnvironment.worktreePreview.permissionAtom(props.target.environmentId),
  );
  const canLandBatch = useAtomValue(
    agySwarmEnvironment.landBatch.permissionAtom(props.target.environmentId),
  );
  const previewCommand = useAtomCommand(agySwarmEnvironment.worktreePreview, {
    label: "preview multi-worktree consolidation",
    reportFailure: false,
  });
  const landBatchCommand = useAtomCommand(agySwarmEnvironment.landBatch, {
    label: "batch land swarm worktrees",
    reportFailure: false,
  });

  const worktreeWorkers = props.swarm.members.filter(
    (member) =>
      member.state !== "killed" && member.role !== "coordinator" && member.workspace === "worktree",
  );

  const [strategy, setStrategy] = useState<AgySwarmLandStrategy>("merge");
  const [killAfter, setKillAfter] = useState(true);
  const [stopOnConflict, setStopOnConflict] = useState(true);
  const [selectedNames, setSelectedNames] = useState<ReadonlyArray<string>>(() =>
    worktreeWorkers.map((w) => w.name),
  );
  const [previewLoading, setPreviewLoading] = useState(false);
  const [previewResult, setPreviewResult] = useState<AgySwarmWorktreePreviewResult | null>(null);
  const [previewError, setPreviewError] = useState<string | null>(null);
  const [landingBatch, setLandingBatch] = useState(false);
  const [batchResult, setBatchResult] = useState<AgySwarmLandBatchResult | null>(null);

  if (!props.visible) return null;

  const activeSelection = selectedNames.filter((name) =>
    worktreeWorkers.some((worker) => worker.name === name),
  );
  const effectiveSelection =
    activeSelection.length > 0 || selectedNames.length === 0
      ? activeSelection
      : worktreeWorkers.map((w) => w.name);

  const toggleWorker = (name: string) => {
    setSelectedNames((current) =>
      current.includes(name) ? current.filter((item) => item !== name) : [...current, name],
    );
  };

  const runDryRun = async (nextStrategy: AgySwarmLandStrategy = strategy) => {
    if (!canPreview || previewLoading) return;
    setPreviewLoading(true);
    setPreviewError(null);
    const result = await previewCommand({
      environmentId: props.target.environmentId,
      input: {
        threadId: props.target.threadId,
        strategy: nextStrategy,
      },
    });
    setPreviewLoading(false);
    if (result._tag === "Failure") {
      if (isAtomCommandInterrupted(result)) return;
      setPreviewError(
        thrownErrorMessage(squashAtomCommandFailure(result), resolve) ??
          gt`Couldn't preview worktrees.`,
      );
      return;
    }
    setPreviewResult(result.value);
    if (selectedNames.length === 0) {
      setSelectedNames(result.value.items.map((item) => item.name));
    }
  };

  const handleLandBatch = async () => {
    if (!canLandBatch || landingBatch || effectiveSelection.length === 0) return;
    setLandingBatch(true);
    setBatchResult(null);
    const result = await landBatchCommand({
      environmentId: props.target.environmentId,
      input: {
        threadId: props.target.threadId,
        names: [...effectiveSelection],
        strategy,
        killAfter,
        stopOnConflict,
      },
    });
    setLandingBatch(false);
    if (result._tag === "Failure") {
      if (isAtomCommandInterrupted(result)) return;
      Dialog.alert(
        gt`Couldn't consolidate worktrees`,
        thrownErrorMessage(squashAtomCommandFailure(result), resolve) ?? gt`Try again.`,
      );
      return;
    }
    setBatchResult(result.value);
    void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
  };

  const previewByName = new Map<string, AgySwarmWorktreePreviewItem>(
    (previewResult?.items ?? []).map((item) => [item.name, item]),
  );

  return (
    <Modal
      visible={props.visible}
      animationType="slide"
      presentationStyle="pageSheet"
      onRequestClose={props.onClose}
    >
      <View collapsable={false} className="flex-1 bg-sheet">
        <AppBar
          title={gt`Consolidate worktrees`}
          subtitle={props.swarm.title || gt`Swarm`}
          onClose={props.onClose}
        />
        <ScreenContent>
          <ScrollView
            testID="mobile-swarm-consolidation-sheet"
            nestedScrollEnabled
            className="flex-1"
            contentContainerClassName="gap-3.5 px-5 pt-3"
            contentContainerStyle={{ paddingBottom: Math.max(insets.bottom, 20) + 12 }}
          >
            <View className="gap-1.5">
              <Text className="text-xs font-t3-medium text-foreground-muted">
                <T>Integration strategy</T>
              </Text>
              <SegmentedControl
                size="compact"
                selected={strategy}
                onSelect={(next) => {
                  setStrategy(next);
                  void runDryRun(next);
                }}
                options={[
                  { value: "merge", label: resolve(LAND_STRATEGY_LABELS.merge) },
                  { value: "squash", label: resolve(LAND_STRATEGY_LABELS.squash) },
                  { value: "cherry-pick", label: resolve(LAND_STRATEGY_LABELS["cherry-pick"]) },
                ]}
              />
            </View>

            <View className="flex-row flex-wrap items-center gap-2">
              <Chip
                size="small"
                label={gt`Retire after land`}
                selected={killAfter}
                onPress={() => setKillAfter((current) => !current)}
              />
              <Chip
                size="small"
                label={gt`Stop on conflict`}
                selected={stopOnConflict}
                onPress={() => setStopOnConflict((current) => !current)}
              />
              {canPreview ? (
                <Chip
                  size="small"
                  icon="arrow.clockwise"
                  label={previewLoading ? gt`Checking…` : gt`Run dry-run`}
                  disabled={previewLoading}
                  onPress={() => void runDryRun(strategy)}
                />
              ) : null}
            </View>

            {previewError ? (
              <Text className="text-xs text-danger-foreground">{previewError}</Text>
            ) : null}

            {previewResult?.coordinatorDirty ? (
              <View className="rounded-2xl bg-warning/50 px-3.5 py-2.5">
                <Text className="text-xs text-warning-foreground">
                  <T>
                    Coordinator working tree is dirty:{" "}
                    <Var>{previewResult.coordinatorDirtyFiles.join(", ")}</Var>
                  </T>
                </Text>
              </View>
            ) : null}

            {worktreeWorkers.length === 0 ? (
              <Text className="py-4 text-center text-sm text-foreground-muted">
                <T>No active worktree workers to consolidate.</T>
              </Text>
            ) : (
              <View className="gap-2">
                {worktreeWorkers.map((worker) => {
                  const selected = effectiveSelection.includes(worker.name);
                  const preview = previewByName.get(worker.name);
                  return (
                    <Pressable
                      key={worker.name}
                      testID={`consolidate-worker-${worker.name}`}
                      accessibilityRole="button"
                      accessibilityState={{ selected }}
                      onPress={() => toggleWorker(worker.name)}
                      className={cn(
                        "gap-1.5 rounded-2xl border px-3.5 py-3 active:opacity-75",
                        selected ? "border-primary bg-primary/10" : "border-border bg-subtle/70",
                      )}
                    >
                      <View className="flex-row items-center justify-between gap-2">
                        <Text className="text-sm font-t3-bold text-foreground">@{worker.name}</Text>
                        {selected ? (
                          <SymbolView
                            name="checkmark.circle.fill"
                            size={16}
                            tintColorClassName="accent-primary"
                          />
                        ) : (
                          <SymbolView
                            name="circle"
                            size={16}
                            tintColorClassName="accent-foreground-muted"
                          />
                        )}
                      </View>
                      {worker.branch ? (
                        <Text className="font-mono text-xs text-foreground-muted">
                          {worker.branch}
                        </Text>
                      ) : null}
                      {preview ? (
                        <View className="flex-row flex-wrap items-center gap-2">
                          <Text
                            className={cn(
                              "text-xs font-t3-medium",
                              preview.clean
                                ? "text-adaptive-emerald-700-300"
                                : "text-danger-foreground",
                            )}
                          >
                            {preview.clean ? <T>Clean</T> : <T>Conflicts</T>}
                          </Text>
                          <Text className="font-mono text-xs tabular-nums text-foreground-muted">
                            {preview.aheadCommits}c · +{preview.diffStat.insertions} -
                            {preview.diffStat.deletions}
                          </Text>
                          {preview.conflicts.length > 0 ? (
                            <Text className="text-xs text-danger-foreground">
                              {preview.conflicts.join(", ")}
                            </Text>
                          ) : null}
                        </View>
                      ) : null}
                    </Pressable>
                  );
                })}
              </View>
            )}

            {batchResult ? (
              <View
                testID="consolidation-batch-result"
                className="gap-1.5 rounded-2xl border border-border bg-subtle p-3.5"
              >
                <Text className="text-xs font-t3-bold text-foreground">{batchResult.message}</Text>
                {batchResult.results.map((item) => (
                  <Text
                    key={item.name}
                    className={cn(
                      "text-xs",
                      item.landed
                        ? "text-adaptive-emerald-700-300"
                        : item.skipped
                          ? "text-foreground-muted"
                          : "text-danger-foreground",
                    )}
                  >
                    • @{item.name}: {item.message}
                  </Text>
                ))}
              </View>
            ) : null}

            <View className="flex-row items-center justify-end gap-2 pt-2">
              <Button
                tone="secondary"
                size="compact"
                label={gt`Close`}
                disabled={landingBatch}
                onPress={props.onClose}
              />
              <Button
                tone="primary"
                size="compact"
                icon="point.topleft.down.curvedto.point.bottomright.up"
                label={
                  landingBatch
                    ? gt`Consolidating…`
                    : gt`Land selected (${{ count: effectiveSelection.length }})`
                }
                loading={landingBatch}
                disabled={landingBatch || !canLandBatch || effectiveSelection.length === 0}
                onPress={() => void handleLandBatch()}
              />
            </View>
          </ScrollView>
        </ScreenContent>
      </View>
    </Modal>
  );
}
