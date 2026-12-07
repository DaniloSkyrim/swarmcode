// Fork: Show Me v2 Workflow Steps & Replay sheet — inspect, toggle, parameterize, save,
// replay recorded steps, and jump straight to Auth Handoff when a step hits waiting_human_auth.
import type { ScopedNeedsYouItem } from "@t3tools/client-runtime/agy/selectors";
import type {
  AgyPlaybookVersion,
  AgyWorkflowReplayResult,
  AgyWorkflowStep,
  AgyWorkflowStepReplayResult,
  BotId,
  BotPlaybook,
  EnvironmentId,
  ThreadId,
} from "@t3tools/contracts";
import { msg, useGT, useMessages, type Msg } from "gt-react-native";
import { useState } from "react";
import { Modal, Platform, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { AppBar } from "../../../components/ui/AppBar";
import { AppText as Text, AppTextInput as TextInput } from "../../../components/ui/AppText";
import { NativeSwitch } from "../../../components/ui/NativeSwitch";
import { ScreenContent } from "../../../components/ui/ScreenContent";
import { NativeScrollView as ScrollView } from "../../../native/NativeScrollViewMarker";
import { useMobileNeedsYouForEnvironment } from "../../../state/agyNeedsYou";
import {
  useMobilePlaybookVersionPermissions,
  useMobilePlaybookVersions,
  useMobileReplayWorkflow,
  useMobileUpdateWorkflowSteps,
} from "../../../state/swarmBot";
import { SwarmBotButton } from "../../swarm-bot/SwarmBotButton";
import { useSwarmBotPalette, type SwarmBotPalette } from "../../swarm-bot/swarm-bot-palette";
import { AgyAuthHandoffModal } from "../needs-you/AgyAuthHandoffModal";

const STEP_STATUS_LABELS: Record<AgyWorkflowStepReplayResult["status"], string | Msg> = {
  passed: msg({ context: "workflow replay step status" })`Passed`,
  skipped: msg({ context: "workflow replay step status" })`Skipped`,
  failed: msg({ context: "workflow replay step status" })`Failed`,
  waiting_human_auth: msg({ context: "workflow replay step status" })`Waiting for auth`,
};

function stepStatusColor(
  status: AgyWorkflowStepReplayResult["status"],
  palette: SwarmBotPalette,
): string {
  switch (status) {
    case "passed":
      return palette.wing;
    case "skipped":
      return palette.inkMuted;
    case "failed":
      return palette.nectar;
    case "waiting_human_auth":
      return palette.honeyInk;
  }
}

export interface AgyWorkflowReplaySheetProps {
  readonly visible: boolean;
  readonly environmentId: EnvironmentId;
  readonly botId: BotId;
  readonly botMainThreadId: ThreadId | null;
  readonly playbook: BotPlaybook | null;
  readonly initialVersion?: AgyPlaybookVersion | null;
  readonly onClose: () => void;
}

export function AgyWorkflowReplaySheet(props: AgyWorkflowReplaySheetProps) {
  const gt = useGT();
  const m = useMessages();
  const palette = useSwarmBotPalette();
  const insets = useSafeAreaInsets();
  const playbook = props.playbook;

  const versionsQuery = useMobilePlaybookVersions(
    props.environmentId,
    props.botId,
    playbook?.slug ?? null,
    props.visible && playbook !== null,
  );
  const permissions = useMobilePlaybookVersionPermissions(props.environmentId);
  const updateSteps = useMobileUpdateWorkflowSteps();
  const replayWorkflow = useMobileReplayWorkflow();
  const envNeedsYou = useMobileNeedsYouForEnvironment(props.environmentId);

  const activeVersion =
    props.initialVersion ??
    versionsQuery.data?.versions.find(
      (entry) => entry.version === versionsQuery.data?.latestVersion,
    ) ??
    versionsQuery.data?.versions[0] ??
    null;

  const sourceKey = activeVersion ? `${activeVersion.id}:${activeVersion.version}` : null;
  const [draftKey, setDraftKey] = useState<string | null>(null);
  const [steps, setSteps] = useState<Array<AgyWorkflowStep>>([]);
  const [paramValues, setParamValues] = useState<Record<string, string>>({});
  const [replayResult, setReplayResult] = useState<AgyWorkflowReplayResult | null>(null);
  const [busy, setBusy] = useState<"save" | "replay" | null>(null);
  const [handoffModalOpen, setHandoffModalOpen] = useState(false);

  if (sourceKey !== null && draftKey !== sourceKey && activeVersion !== null) {
    setDraftKey(sourceKey);
    const nextSteps = [...(activeVersion.steps ?? [])];
    setSteps(nextSteps);
    const initialParams: Record<string, string> = {};
    for (const step of nextSteps) {
      if (step.parameterName) {
        initialParams[step.parameterName] = step.value ?? "";
      }
    }
    setParamValues(initialParams);
    setReplayResult(null);
  }

  if (!props.visible || playbook === null) return null;

  const toggleStep = (stepId: string, enabled: boolean) => {
    setSteps((current) =>
      current.map((step) => (step.stepId === stepId ? { ...step, enabled } : step)),
    );
  };

  const updateStepParameterName = (stepId: string, rawName: string) => {
    const trimmed = rawName.trim();
    setSteps((current) =>
      current.map((step) => {
        if (step.stepId !== stepId) return step;
        if (trimmed.length === 0) {
          const { parameterName: _removed, ...rest } = step;
          return rest;
        }
        return { ...step, parameterName: trimmed };
      }),
    );
  };

  const handleSaveSteps = async () => {
    if (!permissions.canUpdateSteps || busy !== null) return;
    setBusy("save");
    await updateSteps(props.environmentId, {
      botId: props.botId,
      playbookSlug: playbook.slug,
      steps,
      title: playbook.title,
      description: playbook.description,
    });
    setBusy(null);
  };

  const handleReplay = async (resumeFromStepId?: string) => {
    if (!permissions.canReplay || busy !== null) return;
    const validParams: Record<string, string> = {};
    for (const step of steps) {
      if (step.parameterName && /^[a-zA-Z_][a-zA-Z0-9_-]{0,63}$/.test(step.parameterName)) {
        const value = paramValues[step.parameterName];
        if (value !== undefined) {
          validParams[step.parameterName] = value;
        }
      }
    }
    setBusy("replay");
    const result = await replayWorkflow(props.environmentId, {
      botId: props.botId,
      playbookSlug: playbook.slug,
      ...(activeVersion ? { version: activeVersion.version } : {}),
      ...(Object.keys(validParams).length > 0 ? { parameters: validParams } : {}),
      ...(resumeFromStepId ? { resumeFromStepId } : {}),
    });
    setBusy(null);
    if (result !== null) {
      setReplayResult(result);
    }
  };

  const stepStatusById = new Map<string, AgyWorkflowStepReplayResult>(
    (replayResult?.stepResults ?? []).map((entry) => [entry.stepId, entry]),
  );

  const authStep = (replayResult?.stepResults ?? []).find(
    (entry) => entry.status === "waiting_human_auth",
  );
  const waitingForAuth = replayResult?.status === "waiting_human_auth" || authStep !== undefined;

  const matchedAuthItem: ScopedNeedsYouItem | null = (() => {
    if (!waitingForAuth) return null;
    const handoffId = replayResult?.authHandoffId ?? null;
    if (handoffId !== null) {
      for (const item of envNeedsYou.items.values()) {
        if (item.authHandoff?.handoffId === handoffId || item.id === handoffId) {
          return { ...item, environmentId: props.environmentId };
        }
      }
    }
    for (const item of envNeedsYou.items.values()) {
      if (item.kind === "auth_handoff" && item.status === "open" && item.botId === props.botId) {
        return { ...item, environmentId: props.environmentId };
      }
    }
    if (handoffId === null) return null;
    const now = playbook.updatedAt;
    return {
      environmentId: props.environmentId,
      id: handoffId,
      kind: "auth_handoff",
      source: "bot",
      priority: "critical",
      status: "open",
      botId: props.botId,
      swarmId: null,
      memberName: null,
      threadId: props.botMainThreadId,
      providerSessionId: null,
      requestId: null,
      title: gt`Authentication required for ${{ title: playbook.title }}`,
      summary: gt`Workflow replay paused for human sign-in. Complete authentication and resume.`,
      detail: null,
      authHandoff: {
        handoffId,
        reason: "login",
        url: steps.find((step) => step.stepId === authStep?.stepId)?.url ?? null,
        previewTabId: null,
        browserProfileId: null,
        instructions: gt`Complete authentication in the browser, then tap I'm Done, Resume.`,
      },
      questionOptions: [],
      deliverableRef: null,
      quickActions: [],
      createdAt: now,
      updatedAt: now,
      snoozedUntil: null,
    };
  })();

  const parameterizedSteps = steps.filter(
    (step) =>
      typeof step.parameterName === "string" &&
      /^[a-zA-Z_][a-zA-Z0-9_-]{0,63}$/.test(step.parameterName),
  );

  return (
    <Modal
      visible={props.visible}
      animationType="slide"
      presentationStyle="pageSheet"
      onRequestClose={props.onClose}
    >
      <View
        className="flex-1 android:bg-header"
        style={Platform.OS === "android" ? undefined : { backgroundColor: palette.ground }}
      >
        <AppBar
          title={gt`Show Me workflow`}
          subtitle={
            activeVersion
              ? gt`${{ title: playbook.title }} · v${{ version: activeVersion.version }}`
              : playbook.title
          }
          onClose={props.onClose}
          hideBottomBorder
        />
        <ScreenContent backgroundColor={palette.ground}>
          <ScrollView
            contentInsetAdjustmentBehavior="automatic"
            style={{ backgroundColor: palette.ground }}
            contentContainerStyle={{
              width: "100%",
              maxWidth: 720,
              alignSelf: "center",
              paddingHorizontal: 16,
              paddingTop: 12,
              paddingBottom: Math.max(insets.bottom, 24) + 32,
              gap: 14,
            }}
          >
            {waitingForAuth ? (
              <View
                testID="workflow-auth-handoff-banner"
                style={{
                  padding: 14,
                  borderRadius: 16,
                  borderWidth: 1,
                  borderColor: palette.honey,
                  backgroundColor: palette.cell,
                  gap: 10,
                }}
              >
                <Text className="font-t3-bold text-sm" style={{ color: palette.honeyInk }}>
                  {gt`Waiting for human authentication`}
                </Text>
                <Text className="text-xs leading-normal" style={{ color: palette.inkMuted }}>
                  {gt`Replay hit a sign-in or challenge step. Complete authentication and resume from the paused step.`}
                </Text>
                <View style={{ flexDirection: "row", gap: 8 }}>
                  {matchedAuthItem ? (
                    <SwarmBotButton
                      flex
                      label={gt`Open Auth Handoff`}
                      onPress={() => setHandoffModalOpen(true)}
                    />
                  ) : null}
                  {authStep && permissions.canReplay ? (
                    <SwarmBotButton
                      tone="quiet"
                      label={gt`Resume step`}
                      disabled={busy !== null}
                      onPress={() => void handleReplay(authStep.stepId)}
                    />
                  ) : null}
                </View>
              </View>
            ) : null}

            {replayResult ? (
              <View
                testID="workflow-replay-summary"
                style={{
                  padding: 12,
                  borderRadius: 14,
                  borderWidth: 1,
                  borderColor: replayResult.status === "failed" ? palette.nectar : palette.wax,
                  backgroundColor: palette.cell,
                  gap: 4,
                }}
              >
                <Text className="font-t3-bold text-sm" style={{ color: palette.ink }}>
                  {gt`Replay: ${{ completed: replayResult.completedSteps }}/${{ total: replayResult.totalSteps }} steps`}
                </Text>
                {replayResult.error ? (
                  <Text className="text-xs" style={{ color: palette.nectar }}>
                    {replayResult.error}
                  </Text>
                ) : null}
              </View>
            ) : null}

            {parameterizedSteps.length > 0 ? (
              <View
                style={{
                  padding: 14,
                  borderRadius: 16,
                  borderWidth: 1,
                  borderColor: palette.wax,
                  backgroundColor: palette.cell,
                  gap: 10,
                }}
              >
                <Text className="font-t3-bold text-sm" style={{ color: palette.ink }}>
                  {gt`Replay parameters`}
                </Text>
                {parameterizedSteps.map((step) => {
                  const key = step.parameterName!;
                  return (
                    <View key={`param-${step.stepId}`} style={{ gap: 4 }}>
                      <Text className="font-t3-medium text-xs" style={{ color: palette.inkMuted }}>
                        {key}
                      </Text>
                      <TextInput
                        accessibilityLabel={gt`Parameter ${{ name: key }}`}
                        value={paramValues[key] ?? ""}
                        onChangeText={(value) =>
                          setParamValues((current) => ({ ...current, [key]: value }))
                        }
                        style={{
                          borderWidth: 1,
                          borderColor: palette.wax,
                          borderRadius: 10,
                          paddingHorizontal: 10,
                          paddingVertical: 8,
                          color: palette.ink,
                          backgroundColor: palette.ground,
                          fontSize: 13,
                        }}
                      />
                    </View>
                  );
                })}
              </View>
            ) : null}

            {steps.length === 0 ? (
              <Text className="text-sm" style={{ color: palette.inkMuted }}>
                {gt`This playbook has no recorded Show Me workflow steps yet.`}
              </Text>
            ) : (
              steps.map((step, index) => {
                const statusResult = stepStatusById.get(step.stepId);
                return (
                  <View
                    key={step.stepId}
                    testID={`workflow-step-${step.stepId}`}
                    style={{
                      padding: 12,
                      borderRadius: 14,
                      borderWidth: 1,
                      borderColor:
                        statusResult?.status === "waiting_human_auth"
                          ? palette.honey
                          : statusResult?.status === "failed"
                            ? palette.nectar
                            : palette.wax,
                      backgroundColor: palette.cell,
                      gap: 8,
                    }}
                  >
                    <View style={{ flexDirection: "row", alignItems: "center", gap: 10 }}>
                      <View style={{ flex: 1, gap: 2 }}>
                        <Text className="font-t3-bold text-sm" style={{ color: palette.ink }}>
                          {`${index + 1}. ${step.label}`}
                        </Text>
                        <Text
                          className="text-xs"
                          style={{ color: palette.inkMuted }}
                          numberOfLines={1}
                        >
                          {`${step.action} · ${step.url}`}
                        </Text>
                      </View>
                      <NativeSwitch
                        accessibilityLabel={gt`Enable step ${{ label: step.label }}`}
                        disabled={!permissions.canUpdateSteps || busy !== null}
                        value={step.enabled}
                        onValueChange={(enabled) => toggleStep(step.stepId, enabled)}
                      />
                    </View>

                    <TextInput
                      accessibilityLabel={gt`Parameter name for ${{ label: step.label }}`}
                      placeholder={gt`Optional parameter name (e.g. target_email)`}
                      value={step.parameterName ?? ""}
                      editable={permissions.canUpdateSteps}
                      onChangeText={(next) => updateStepParameterName(step.stepId, next)}
                      style={{
                        borderWidth: 1,
                        borderColor: palette.wax,
                        borderRadius: 10,
                        paddingHorizontal: 10,
                        paddingVertical: 7,
                        color: palette.ink,
                        backgroundColor: palette.ground,
                        fontSize: 12,
                      }}
                    />

                    {statusResult ? (
                      <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
                        <Text
                          className="font-t3-bold text-xs"
                          style={{ color: stepStatusColor(statusResult.status, palette) }}
                        >
                          {m(STEP_STATUS_LABELS[statusResult.status])}
                        </Text>
                        <Text className="text-xs" style={{ color: palette.inkMuted }}>
                          {gt`${{ ms: statusResult.durationMs }} ms`}
                        </Text>
                        {statusResult.error ? (
                          <Text
                            className="min-w-0 flex-1 text-xs"
                            style={{ color: palette.nectar }}
                            numberOfLines={2}
                          >
                            {statusResult.error}
                          </Text>
                        ) : null}
                      </View>
                    ) : null}
                  </View>
                );
              })
            )}

            {steps.length > 0 ? (
              <View style={{ flexDirection: "row", gap: 10 }}>
                {permissions.canUpdateSteps ? (
                  <SwarmBotButton
                    flex
                    tone="quiet"
                    label={gt`Save steps`}
                    disabled={busy !== null}
                    loading={busy === "save"}
                    onPress={() => void handleSaveSteps()}
                  />
                ) : null}
                {permissions.canReplay ? (
                  <SwarmBotButton
                    flex
                    label={gt`Replay workflow`}
                    disabled={busy !== null}
                    loading={busy === "replay"}
                    onPress={() => void handleReplay()}
                  />
                ) : null}
              </View>
            ) : null}
          </ScrollView>
        </ScreenContent>
      </View>

      <AgyAuthHandoffModal
        visible={handoffModalOpen && matchedAuthItem !== null}
        item={matchedAuthItem}
        onClose={() => setHandoffModalOpen(false)}
        onResolved={(action) => {
          if (action === "resume_after_auth" && authStep) {
            void handleReplay(authStep.stepId);
          }
        }}
      />
    </Modal>
  );
}
