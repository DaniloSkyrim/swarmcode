import { AppActivityIndicator } from "../../components/ui/AppActivityIndicator";
import { EnvironmentId, ThreadId } from "@t3tools/contracts";
import * as Haptics from "expo-haptics";
import { T, useGT, useMessages } from "gt-react-native";
import { useState, type ReactNode } from "react";
import {
  Linking,
  Modal,
  Platform,
  Pressable,
  ScrollView,
  useWindowDimensions,
  View,
} from "react-native";
import Animated, {
  Easing,
  Extrapolation,
  FadeIn,
  interpolate,
  ReduceMotion,
  useAnimatedStyle,
  useDerivedValue,
  withTiming,
} from "react-native-reanimated";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { FullWindowOverlay } from "react-native-screens";

import { AppBar } from "../../components/ui/AppBar";
import { AppText as Text } from "../../components/ui/AppText";
import { SymbolView } from "../../components/ui/AppSymbol";
import { ScreenContent } from "../../components/ui/ScreenContent";
import { useAndroidControlSizing } from "../../components/ui/useAndroidControlSizing";
import { cn } from "../../lib/cn";
import { useActiveSwarmThreads } from "../../state/agySwarm";
import { useThreadShells } from "../../state/entities";
import { useEnvironments } from "../../state/environments";
import { useBotsAcross, useSwarmBotEnvironments } from "../../state/swarmBot";
import { CompactVoiceWaveform, DictationElapsedTime } from "./ComposerDictationControl";
import {
  DEFAULT_VOICE_DISPATCH_DESTINATION,
  formatVoiceDispatchDestinationLabel,
  type VoiceDispatchDestination,
} from "./voiceDestination";
import { useGlobalVoiceInput } from "./VoiceInputProvider";
import { resolveVoiceComposerPresentation } from "./voiceInputPresentation";

const PILL_HEIGHT = 36;
const COLLAPSED_WIDTH = 64;
const EXPANDED_MAX_WIDTH = 280;
const IOS_BOTTOM_CHROME_CLEARANCE = 64;
const MORPH_TIMING = {
  duration: 260,
  easing: Easing.out(Easing.cubic),
  reduceMotion: ReduceMotion.System,
} as const;
const ENTERING = FadeIn.duration(180).reduceMotion(ReduceMotion.System);

export function GlobalVoiceInputControl(props: { readonly children: ReactNode }) {
  const voice = useGlobalVoiceInput();
  const [expanded, setExpanded] = useState(false);
  const resolveMessage = useMessages();
  const presentation = resolveVoiceComposerPresentation(
    voice.state,
    voice.elapsedSeconds,
    resolveMessage,
  );
  const visible =
    presentation.statusLabel !== null &&
    !(voice.ownerKey && voice.focusedOwners.has(voice.ownerKey));
  // A pill that reappears starts collapsed.
  if (!visible && expanded) setExpanded(false);
  const pill = visible ? (
    <EdgeDictationPill expanded={expanded} onExpandedChange={setExpanded} />
  ) : null;
  return (
    <>
      <View
        className="flex-1"
        onStartShouldSetResponderCapture={() => {
          if (expanded) setExpanded(false);
          return false;
        }}
      >
        {props.children}
      </View>
      {pill && Platform.OS === "ios" ? <FullWindowOverlay>{pill}</FullWindowOverlay> : pill}
    </>
  );
}

function EdgeDictationPill(props: {
  readonly expanded: boolean;
  readonly onExpandedChange: (expanded: boolean) => void;
}) {
  const voice = useGlobalVoiceInput();
  const insets = useSafeAreaInsets();
  const { width } = useWindowDimensions();
  const { fabSize } = useAndroidControlSizing();
  const { expanded, onExpandedChange: setExpanded } = props;
  const progress = useDerivedValue(() => withTiming(expanded ? 1 : 0, MORPH_TIMING));

  const expandedWidth = Math.min(width - insets.left - insets.right - 32, EXPANDED_MAX_WIDTH);
  const pillStyle = useAnimatedStyle(() => ({
    width: interpolate(progress.value, [0, 1], [COLLAPSED_WIDTH, expandedWidth]),
  }));
  const collapsedStyle = useAnimatedStyle(() => ({
    opacity: interpolate(progress.value, [0, 0.4], [1, 0], Extrapolation.CLAMP),
  }));
  const expandedStyle = useAnimatedStyle(() => ({
    opacity: interpolate(progress.value, [0.3, 1], [0, 1], Extrapolation.CLAMP),
  }));

  const bottom =
    Platform.OS === "android"
      ? Math.max(insets.bottom, 16) + 16 + fabSize + 12
      : Math.max(insets.bottom, 12) + IOS_BOTTOM_CHROME_CLEARANCE;

  const gt = useGT();
  const resolveMessage = useMessages();
  const [destinationPickerOpen, setDestinationPickerOpen] = useState(false);
  const presentation = resolveVoiceComposerPresentation(
    voice.state,
    voice.elapsedSeconds,
    resolveMessage,
  );
  const phase = voice.state.phase;
  const isError = phase === "error";
  const openSettings = isError && voice.state.errorAction === "settings";
  const fallbackLabel =
    voice.label ?? gt({ context: "noun, the draft being dictated into" })`Draft`;
  const label = formatVoiceDispatchDestinationLabel(voice.dispatchDestination, fallbackLabel);
  const hasCustomDestination = voice.dispatchDestination.kind !== "active_thread";

  return (
    <View pointerEvents="box-none" className="absolute inset-0">
      <Animated.View
        entering={ENTERING}
        className="absolute rounded-l-full border border-r-0 border-border bg-card shadow-md shadow-black/10"
        style={[{ bottom, right: insets.right, height: PILL_HEIGHT }, pillStyle]}
      >
        <View className="flex-1 overflow-hidden rounded-l-full">
          <Animated.View
            accessibilityElementsHidden={expanded}
            importantForAccessibility={expanded ? "no-hide-descendants" : "auto"}
            pointerEvents={expanded ? "none" : "auto"}
            className="absolute bottom-0 right-0 top-0"
            style={[{ width: COLLAPSED_WIDTH }, collapsedStyle]}
          >
            <Pressable
              accessibilityLabel={gt`${{ status: presentation.statusLabel }}, dictating into ${{ destination: label }}`}
              accessibilityHint={gt`Shows dictation controls`}
              accessibilityRole="button"
              className="flex-1 flex-row items-center justify-center gap-1.5 active:opacity-70"
              hitSlop={{ top: 6, bottom: 6, left: 6 }}
              onPress={() => setExpanded(true)}
            >
              {isError ? (
                <SymbolView
                  name="exclamationmark.circle"
                  size={16}
                  tintColorClassName="accent-danger-foreground"
                  type="monochrome"
                />
              ) : phase === "recording" ? (
                <>
                  <View className="size-2 rounded-full bg-danger-foreground" />
                  <DictationElapsedTime
                    className="text-foreground"
                    seconds={voice.elapsedSeconds}
                  />
                </>
              ) : (
                <AppActivityIndicator size="small" colorClassName="accent-icon-muted" />
              )}
            </Pressable>
          </Animated.View>

          <Animated.View
            accessibilityElementsHidden={!expanded}
            importantForAccessibility={expanded ? "auto" : "no-hide-descendants"}
            pointerEvents={expanded ? "auto" : "none"}
            className="absolute bottom-0 right-0 top-0 flex-row items-center gap-1.5 pl-1 pr-1.5"
            style={[{ width: expandedWidth }, expandedStyle]}
          >
            <Pressable
              accessibilityLabel={isError ? gt`Dismiss voice input error` : gt`Cancel dictation`}
              accessibilityRole="button"
              className="size-[30px] items-center justify-center active:opacity-70"
              onPress={voice.cancel}
            >
              <SymbolView
                name="xmark"
                size={13}
                tintColorClassName="accent-icon-muted"
                type="monochrome"
              />
            </Pressable>
            <Pressable
              testID="voice-destination-selector-trigger"
              accessibilityLabel={
                isError
                  ? (presentation.statusLabel ?? label)
                  : gt`Voice destination: ${{ destination: label }}`
              }
              accessibilityHint={
                isError
                  ? gt`Hides dictation controls`
                  : gt`Choose thread, bot, or swarm destination`
              }
              accessibilityRole="button"
              className="min-w-0 flex-1 flex-row items-center gap-1 self-stretch active:opacity-70"
              onPress={() => {
                if (isError) {
                  setExpanded(false);
                  return;
                }
                void Haptics.selectionAsync();
                setDestinationPickerOpen(true);
              }}
            >
              {!isError && hasCustomDestination ? (
                <SymbolView
                  name={voice.dispatchDestination.kind === "bot" ? "hexagon" : "flowchart"}
                  size={11}
                  tintColorClassName="accent-primary"
                />
              ) : null}
              <Text
                className={cn(
                  "min-w-0 flex-1 text-xs",
                  isError
                    ? "text-danger-foreground"
                    : hasCustomDestination
                      ? "font-t3-medium text-primary"
                      : "font-t3-medium text-foreground",
                )}
                numberOfLines={1}
              >
                {isError ? presentation.statusLabel : label}
              </Text>
              {!isError ? (
                <SymbolView
                  name="chevron.down"
                  size={10}
                  tintColorClassName={hasCustomDestination ? "accent-primary" : "accent-icon-muted"}
                />
              ) : null}
            </Pressable>
            {phase === "recording" ? (
              <>
                <CompactVoiceWaveform audioLevels={voice.audioLevels} />
                <DictationElapsedTime
                  className="text-foreground-muted"
                  seconds={voice.elapsedSeconds}
                />
                <Pressable
                  accessibilityLabel={gt`Finish dictation`}
                  accessibilityRole="button"
                  className="size-[30px] items-center justify-center active:opacity-70"
                  onPress={voice.stop}
                >
                  <View className="size-[24px] items-center justify-center rounded-full bg-primary">
                    <SymbolView
                      name="checkmark"
                      size={12}
                      weight="semibold"
                      tintColorClassName="accent-primary-foreground"
                      type="monochrome"
                    />
                  </View>
                </Pressable>
              </>
            ) : isError ? (
              voice.isAvailable ? (
                <Pressable
                  accessibilityLabel={
                    openSettings ? gt`Open microphone settings` : gt`Retry dictation`
                  }
                  accessibilityRole="button"
                  className="size-[30px] items-center justify-center active:opacity-70"
                  onPress={() => {
                    if (!openSettings) {
                      void voice.session.retry();
                      return;
                    }
                    voice.cancel();
                    void Linking.openSettings();
                  }}
                >
                  <SymbolView name="mic" size={16} tintColorClassName="accent-icon" />
                </Pressable>
              ) : null
            ) : (
              <View
                accessibilityLabel={presentation.statusLabel ?? undefined}
                className="size-[30px] items-center justify-center"
              >
                <AppActivityIndicator size="small" colorClassName="accent-icon-muted" />
              </View>
            )}
          </Animated.View>
        </View>
      </Animated.View>
      <VoiceDestinationPickerSheet
        visible={destinationPickerOpen}
        selected={voice.dispatchDestination}
        activeThreadLabel={fallbackLabel}
        onSelect={(next) => {
          void Haptics.selectionAsync();
          voice.selectDispatchDestination(next);
          setDestinationPickerOpen(false);
        }}
        onClose={() => setDestinationPickerOpen(false)}
      />
    </View>
  );
}

function VoiceDestinationPickerSheet(props: {
  readonly visible: boolean;
  readonly selected: VoiceDispatchDestination;
  readonly activeThreadLabel: string;
  readonly onSelect: (destination: VoiceDispatchDestination) => void;
  readonly onClose: () => void;
}) {
  const gt = useGT();
  const insets = useSafeAreaInsets();
  const { environments } = useEnvironments();
  const { withBots } = useSwarmBotEnvironments();
  const botsAcross = useBotsAcross(withBots);
  const shells = useThreadShells();
  const activeSwarms = useActiveSwarmThreads(environments.map((env) => env.environmentId));

  const persistentBots: Array<Extract<VoiceDispatchDestination, { kind: "bot" }>> = [];
  for (const { environmentId, result } of botsAcross) {
    if (result._tag !== "Success") continue;
    for (const bot of result.value.bots) {
      if (bot.archivedAt !== null) continue;
      persistentBots.push({
        kind: "bot",
        environmentId,
        botId: bot.id,
        botName: bot.name,
        mainThreadId: bot.mainThreadId,
      });
    }
  }

  const swarmTargets: Array<Extract<VoiceDispatchDestination, { kind: "swarm" }>> = [];
  for (const key of activeSwarms.keys()) {
    const colon = key.indexOf(":");
    if (colon <= 0 || colon >= key.length - 1) continue;
    const rawEnvId = key.slice(0, colon);
    const rawThreadId = key.slice(colon + 1);
    const environmentId = EnvironmentId.make(rawEnvId);
    const threadId = ThreadId.make(rawThreadId);
    const shell = shells.find(
      (candidate) => candidate.environmentId === environmentId && candidate.id === threadId,
    );
    swarmTargets.push({
      kind: "swarm",
      environmentId,
      threadId,
      swarmTitle: shell?.title?.trim() || gt`Active swarm`,
    });
  }

  return (
    <Modal
      visible={props.visible}
      animationType="slide"
      presentationStyle="pageSheet"
      onRequestClose={props.onClose}
    >
      <View collapsable={false} testID="voice-destination-picker-sheet" className="flex-1 bg-sheet">
        <AppBar
          title={gt`Voice destination`}
          subtitle={gt`Route dictation to thread, bot, or swarm`}
          onClose={props.onClose}
        />
        <ScreenContent>
          <ScrollView
            nestedScrollEnabled
            className="flex-1"
            contentContainerClassName="gap-3 px-5 pt-3"
            contentContainerStyle={{ paddingBottom: Math.max(insets.bottom, 20) + 12 }}
          >
            <Pressable
              testID="voice-destination-active-thread"
              accessibilityRole="button"
              accessibilityState={{ selected: props.selected.kind === "active_thread" }}
              onPress={() => props.onSelect(DEFAULT_VOICE_DISPATCH_DESTINATION)}
              className={cn(
                "flex-row items-center justify-between gap-2 rounded-2xl border p-3.5 active:opacity-75",
                props.selected.kind === "active_thread"
                  ? "border-primary bg-primary/10"
                  : "border-border bg-subtle/70",
              )}
            >
              <View className="min-w-0 flex-1 gap-0.5">
                <Text className="text-sm font-t3-bold text-foreground">
                  <T>Active thread</T>
                </Text>
                <Text numberOfLines={1} className="text-xs text-foreground-muted">
                  {props.activeThreadLabel}
                </Text>
              </View>
              {props.selected.kind === "active_thread" ? (
                <SymbolView name="checkmark" size={14} tintColorClassName="accent-primary" />
              ) : null}
            </Pressable>

            <View className="gap-2">
              <Text className="text-xs font-t3-medium text-foreground-muted">
                <T>Persistent bots</T>
              </Text>
              {persistentBots.length === 0 ? (
                <Text className="text-xs text-foreground-muted">
                  <T>No active bots connected.</T>
                </Text>
              ) : (
                persistentBots.map((bot) => {
                  const selected =
                    props.selected.kind === "bot" &&
                    props.selected.environmentId === bot.environmentId &&
                    props.selected.botId === bot.botId;
                  return (
                    <Pressable
                      key={`${bot.environmentId}:${bot.botId}`}
                      testID={`voice-destination-bot-${bot.botId}`}
                      accessibilityRole="button"
                      accessibilityState={{ selected }}
                      onPress={() => props.onSelect(bot)}
                      className={cn(
                        "flex-row items-center justify-between gap-2 rounded-2xl border p-3 active:opacity-75",
                        selected ? "border-primary bg-primary/10" : "border-border bg-subtle/70",
                      )}
                    >
                      <View className="min-w-0 flex-1 flex-row items-center gap-2">
                        <SymbolView name="hexagon" size={14} tintColorClassName="accent-primary" />
                        <Text numberOfLines={1} className="text-sm font-t3-medium text-foreground">
                          {bot.botName}
                        </Text>
                      </View>
                      {selected ? (
                        <SymbolView
                          name="checkmark"
                          size={14}
                          tintColorClassName="accent-primary"
                        />
                      ) : null}
                    </Pressable>
                  );
                })
              )}
            </View>

            <View className="gap-2">
              <Text className="text-xs font-t3-medium text-foreground-muted">
                <T>Active swarms</T>
              </Text>
              {swarmTargets.length === 0 ? (
                <Text className="text-xs text-foreground-muted">
                  <T>No active swarms running right now.</T>
                </Text>
              ) : (
                swarmTargets.map((swarm) => {
                  const selected =
                    props.selected.kind === "swarm" &&
                    props.selected.environmentId === swarm.environmentId &&
                    props.selected.threadId === swarm.threadId;
                  return (
                    <Pressable
                      key={`${swarm.environmentId}:${swarm.threadId}`}
                      testID={`voice-destination-swarm-${swarm.threadId}`}
                      accessibilityRole="button"
                      accessibilityState={{ selected }}
                      onPress={() => props.onSelect(swarm)}
                      className={cn(
                        "flex-row items-center justify-between gap-2 rounded-2xl border p-3 active:opacity-75",
                        selected ? "border-primary bg-primary/10" : "border-border bg-subtle/70",
                      )}
                    >
                      <View className="min-w-0 flex-1 flex-row items-center gap-2">
                        <SymbolView
                          name="flowchart"
                          size={14}
                          tintColorClassName="accent-primary"
                        />
                        <Text numberOfLines={1} className="text-sm font-t3-medium text-foreground">
                          {swarm.swarmTitle}
                        </Text>
                      </View>
                      {selected ? (
                        <SymbolView
                          name="checkmark"
                          size={14}
                          tintColorClassName="accent-primary"
                        />
                      ) : null}
                    </Pressable>
                  );
                })
              )}
            </View>
          </ScrollView>
        </ScreenContent>
      </View>
    </Modal>
  );
}
