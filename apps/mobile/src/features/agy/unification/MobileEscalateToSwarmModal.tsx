// Fork: Modal sheet for escalating a persistent Bot chat into a coordinated multi-agent Swarm.
import {
  SWARM_STRATEGY_PRESETS,
  type AgySwarmStrategyPreset,
} from "@t3tools/client-runtime/agy/selectors";
import {
  AGY_SWARM_TITLE_MAX_LENGTH,
  type AgyBotEscalateToSwarmInput,
  type AgyBotEscalateToSwarmResult,
  type AgySwarmKind,
  type AgySwarmStrategyMode,
  type BotId,
  type EnvironmentId,
  type ThreadId,
} from "@t3tools/contracts";
import * as Haptics from "expo-haptics";
import { msg, T, useGT, useMessages, type Msg } from "gt-react-native";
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
import { useMobileEnvironmentBots, useMobileEscalateToSwarm } from "../../../state/swarmBot";

const RECENT_MESSAGE_PRESETS = [0, 6, 12, 25, 50] as const;

const SWARM_KIND_LABELS = {
  swarm: msg({ context: "swarm kind option" })`Swarm`,
  teamwork: msg({ context: "swarm kind option" })`Teamwork`,
  boost: msg({ context: "swarm kind option" })`Boost`,
} as const satisfies Record<AgySwarmKind, string | Msg>;

type EscalateSubmissionOutcome =
  | { readonly ok: true; readonly result: AgyBotEscalateToSwarmResult | null }
  | { readonly ok: false; readonly missingThread: true }
  | { readonly ok: false; readonly missingThread: false; readonly message: string | null };

async function submitEscalateToSwarmRequest(input: {
  readonly sourceThreadId: ThreadId | null;
  readonly resolveSourceThreadId?: (() => Promise<ThreadId | null>) | undefined;
  readonly escalateToSwarm: (
    payload: AgyBotEscalateToSwarmInput,
  ) => Promise<AgyBotEscalateToSwarmResult | null>;
  readonly botId: BotId;
  readonly title: string;
  readonly goal: string;
  readonly strategy: AgySwarmStrategyMode | null;
  readonly kind: AgySwarmKind;
  readonly inheritMemory: boolean;
  readonly inheritRecentMessages: number;
  readonly workspace: "inherit" | "worktree";
  readonly recruitBotIds: ReadonlyArray<BotId>;
}): Promise<EscalateSubmissionOutcome> {
  try {
    const resolvedThreadId =
      input.sourceThreadId ??
      (input.resolveSourceThreadId ? await input.resolveSourceThreadId() : null);
    if (resolvedThreadId === null) {
      return { ok: false, missingThread: true };
    }

    const trimmedTitle = input.title.trim().slice(0, AGY_SWARM_TITLE_MAX_LENGTH);
    const trimmedGoal = input.goal.trim();
    const result = await input.escalateToSwarm({
      botId: input.botId,
      sourceThreadId: resolvedThreadId,
      ...(trimmedTitle.length > 0 ? { title: trimmedTitle } : {}),
      ...(trimmedGoal.length > 0 ? { goal: trimmedGoal } : {}),
      ...(input.strategy !== null ? { strategy: input.strategy } : {}),
      kind: input.kind,
      inheritMemory: input.inheritMemory,
      inheritRecentMessages: input.inheritRecentMessages,
      workspace: input.workspace,
      ...(input.recruitBotIds.length > 0 ? { recruitBotIds: [...input.recruitBotIds] } : {}),
    });
    return { ok: true, result };
  } catch (cause) {
    const message =
      cause instanceof Error && cause.message.trim().length > 0 ? cause.message : null;
    return { ok: false, missingThread: false, message };
  }
}

export interface MobileEscalateToSwarmModalProps {
  readonly visible: boolean;
  readonly environmentId: EnvironmentId;
  readonly botId: BotId;
  readonly botName: string;
  readonly sourceThreadId: ThreadId | null;
  readonly resolveSourceThreadId?: () => Promise<ThreadId | null>;
  readonly onClose: () => void;
  readonly onEscalated: (result: AgyBotEscalateToSwarmResult) => void;
}

export function MobileEscalateToSwarmModal(props: MobileEscalateToSwarmModalProps) {
  const gt = useGT();
  const resolve = useMessages();
  const insets = useSafeAreaInsets();
  const { escalateToSwarm, canEscalate } = useMobileEscalateToSwarm(props.environmentId);
  const environmentBots = useMobileEnvironmentBots(props.environmentId);

  const [title, setTitle] = useState(() => `${props.botName} Swarm`);
  const [goal, setGoal] = useState("");
  const [kind, setKind] = useState<AgySwarmKind>("swarm");
  const [strategy, setStrategy] = useState<AgySwarmStrategyMode | null>("coordinator_specialists");
  const [inheritMemory, setInheritMemory] = useState(true);
  const [inheritRecentMessages, setInheritRecentMessages] = useState<number>(12);
  const [workspace, setWorkspace] = useState<"inherit" | "worktree">("inherit");
  const [recruitBotIds, setRecruitBotIds] = useState<ReadonlyArray<BotId>>([]);
  const [submitting, setSubmitting] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  const recruitableBots = environmentBots.filter((bot) => bot.id !== props.botId);

  const toggleRecruitBot = (botId: BotId) => {
    void Haptics.selectionAsync();
    setRecruitBotIds((current) =>
      current.includes(botId) ? current.filter((id) => id !== botId) : [...current, botId],
    );
  };

  const handleSelectStrategy = (preset: AgySwarmStrategyPreset) => {
    void Haptics.selectionAsync();
    setStrategy(preset.mode);
    setKind(preset.recommendedKind);
  };

  const handleEscalate = async () => {
    if (submitting || !canEscalate) return;
    setSubmitting(true);
    setErrorMessage(null);
    const outcome = await submitEscalateToSwarmRequest({
      sourceThreadId: props.sourceThreadId,
      resolveSourceThreadId: props.resolveSourceThreadId,
      escalateToSwarm,
      botId: props.botId,
      title,
      goal,
      strategy,
      kind,
      inheritMemory,
      inheritRecentMessages,
      workspace,
      recruitBotIds,
    });
    setSubmitting(false);
    if (!outcome.ok) {
      const message = outcome.missingThread
        ? gt`Open this bot's chat first so there is a thread to escalate.`
        : (outcome.message ?? gt`Try again.`);
      setErrorMessage(message);
      Dialog.alert(gt`Could not escalate to a swarm`, message);
      return;
    }
    if (outcome.result === null) return;
    void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
    props.onEscalated(outcome.result);
  };

  return (
    <Modal
      visible={props.visible}
      animationType="slide"
      presentationStyle="pageSheet"
      onRequestClose={() => {
        if (!submitting) props.onClose();
      }}
    >
      <View collapsable={false} testID="mobile-escalate-to-swarm-modal" className="flex-1 bg-sheet">
        <AppBar
          title={gt`Escalate to Swarm`}
          subtitle={props.botName}
          onClose={submitting ? undefined : props.onClose}
        />
        <ScreenContent>
          <KeyboardSheetBody>
            <ScrollView
              nestedScrollEnabled
              keyboardShouldPersistTaps="handled"
              className="flex-1"
              contentContainerClassName="gap-4 px-5 pt-3"
              contentContainerStyle={{ paddingBottom: Math.max(insets.bottom, 20) + 16 }}
            >
              <View className="gap-1.5">
                <Text className="text-xs font-t3-medium text-foreground-muted">
                  <T>Swarm title</T>
                </Text>
                <TextInput
                  testID="escalate-title-input"
                  accessibilityLabel={gt`Swarm title`}
                  value={title}
                  editable={!submitting}
                  maxLength={AGY_SWARM_TITLE_MAX_LENGTH}
                  placeholder={gt`e.g. Ship checkout fix`}
                  onChangeText={setTitle}
                />
              </View>

              <View className="gap-1.5">
                <Text className="text-xs font-t3-medium text-foreground-muted">
                  <T>Goal</T>
                </Text>
                <TextInput
                  testID="escalate-goal-input"
                  accessibilityLabel={gt`Swarm goal`}
                  multiline
                  value={goal}
                  editable={!submitting}
                  placeholder={gt`Describe what the swarm should accomplish together…`}
                  onChangeText={setGoal}
                  className="min-h-20"
                />
              </View>

              <View className="gap-1.5">
                <Text className="text-xs font-t3-medium text-foreground-muted">
                  <T>Swarm kind</T>
                </Text>
                <SegmentedControl
                  size="compact"
                  selected={kind}
                  onSelect={(next) => {
                    if (!submitting) setKind(next);
                  }}
                  options={[
                    { value: "swarm", label: resolve(SWARM_KIND_LABELS.swarm) },
                    { value: "teamwork", label: resolve(SWARM_KIND_LABELS.teamwork) },
                    { value: "boost", label: resolve(SWARM_KIND_LABELS.boost) },
                  ]}
                />
              </View>

              <View className="gap-2">
                <Text className="text-xs font-t3-medium text-foreground-muted">
                  <T>Coordination strategy</T>
                </Text>
                {SWARM_STRATEGY_PRESETS.map((preset) => {
                  const selected = strategy === preset.mode;
                  return (
                    <Pressable
                      key={preset.mode}
                      testID={`escalate-strategy-${preset.mode}`}
                      accessibilityRole="button"
                      accessibilityState={{ selected }}
                      disabled={submitting}
                      onPress={() => handleSelectStrategy(preset)}
                      className={cn(
                        "gap-1 rounded-2xl border p-3 active:opacity-75",
                        selected ? "border-primary bg-primary/10" : "border-border bg-subtle/70",
                      )}
                    >
                      <View className="flex-row items-center justify-between gap-2">
                        <View className="min-w-0 flex-1 flex-row flex-wrap items-center gap-1.5">
                          <Text className="text-sm font-t3-bold text-foreground">
                            {resolve(preset.label)}
                          </Text>
                          <View className="rounded-md bg-screen px-1.5 py-0.5">
                            <Text className="text-[11px] font-t3-medium text-foreground-muted">
                              {resolve(SWARM_KIND_LABELS[preset.recommendedKind])}
                            </Text>
                          </View>
                        </View>
                        {selected ? (
                          <SymbolView
                            name="checkmark"
                            size={14}
                            tintColorClassName="accent-primary"
                          />
                        ) : null}
                      </View>
                      <Text className="text-xs text-foreground-muted">
                        {resolve(preset.shortDescription)}
                      </Text>
                    </Pressable>
                  );
                })}
              </View>

              <View className="gap-2">
                <Text className="text-xs font-t3-medium text-foreground-muted">
                  <T>Context handoff</T>
                </Text>
                <View className="flex-row flex-wrap gap-2">
                  <Chip
                    size="small"
                    label={inheritMemory ? gt`Inherit bot memory: On` : gt`Inherit bot memory: Off`}
                    accessibilityLabel={gt`Inherit bot memory`}
                    selected={inheritMemory}
                    disabled={submitting}
                    onPress={() => {
                      void Haptics.selectionAsync();
                      setInheritMemory((current) => !current);
                    }}
                  />
                </View>

                <View className="gap-1.5 pt-1">
                  <Text className="text-xs font-t3-medium text-foreground-muted">
                    <T>Recent chat messages to carry over</T>
                  </Text>
                  <View className="flex-row flex-wrap gap-1.5">
                    {RECENT_MESSAGE_PRESETS.map((count) => (
                      <Chip
                        key={count}
                        size="small"
                        label={count === 0 ? gt`None` : String(count)}
                        accessibilityLabel={
                          count === 0
                            ? gt`Carry over no messages`
                            : gt`Carry over ${{ count }} recent messages`
                        }
                        selected={inheritRecentMessages === count}
                        disabled={submitting}
                        onPress={() => {
                          void Haptics.selectionAsync();
                          setInheritRecentMessages(count);
                        }}
                      />
                    ))}
                  </View>
                </View>

                <View className="gap-1.5 pt-1">
                  <Text className="text-xs font-t3-medium text-foreground-muted">
                    <T>Worker workspace</T>
                  </Text>
                  <SegmentedControl
                    size="compact"
                    selected={workspace}
                    onSelect={(next) => {
                      if (!submitting) setWorkspace(next);
                    }}
                    options={[
                      { value: "inherit", label: gt`Shared` },
                      { value: "worktree", label: gt`Isolated worktree` },
                    ]}
                  />
                </View>
              </View>

              <View className="gap-2">
                <Text className="text-xs font-t3-medium text-foreground-muted">
                  <T>Recruit persistent bots (optional)</T>
                </Text>
                {recruitableBots.length === 0 ? (
                  <Text className="text-xs text-foreground-muted">
                    <T>No other active bots in this environment yet.</T>
                  </Text>
                ) : (
                  <View className="flex-row flex-wrap gap-2">
                    {recruitableBots.map((bot) => {
                      const selected = recruitBotIds.includes(bot.id);
                      return (
                        <Chip
                          key={bot.id}
                          size="small"
                          label={`${bot.name} (@${bot.handle})`}
                          accessibilityLabel={gt`Recruit ${{ name: bot.name }}`}
                          selected={selected}
                          disabled={submitting}
                          onPress={() => toggleRecruitBot(bot.id)}
                        />
                      );
                    })}
                  </View>
                )}
              </View>

              {errorMessage !== null ? (
                <View
                  testID="escalate-error-banner"
                  className="rounded-xl border border-danger/30 bg-danger/10 px-3 py-2"
                >
                  <Text className="text-xs text-danger-foreground">{errorMessage}</Text>
                </View>
              ) : null}

              <View className="flex-row items-center justify-end gap-2 pt-2">
                <Button
                  tone="secondary"
                  size="compact"
                  label={gt`Cancel`}
                  disabled={submitting}
                  onPress={props.onClose}
                />
                <Button
                  tone="primary"
                  size="compact"
                  icon="flowchart"
                  label={submitting ? gt`Escalating…` : gt`Escalate to Swarm`}
                  accessibilityLabel={gt`Confirm escalate to swarm`}
                  loading={submitting}
                  disabled={submitting || !canEscalate}
                  onPress={() => void handleEscalate()}
                />
              </View>
            </ScrollView>
          </KeyboardSheetBody>
        </ScreenContent>
      </View>
    </Modal>
  );
}
