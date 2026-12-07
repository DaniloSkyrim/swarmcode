// Fork: Bot Pause / Resume / Redirect run control bar with inline Redirect prompt modal.
import type { BotId, EnvironmentId, ThreadId } from "@t3tools/contracts";
import { useGT } from "gt-react-native";
import { useState } from "react";
import { Modal, Platform, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { AppBar } from "../../../components/ui/AppBar";
import { AppText as Text, AppTextInput as TextInput } from "../../../components/ui/AppText";
import { ScreenContent } from "../../../components/ui/ScreenContent";
import { useMobileBotRunControl } from "../../../state/swarmBot";
import { SwarmBotButton } from "../../swarm-bot/SwarmBotButton";
import { useSwarmBotPalette } from "../../swarm-bot/swarm-bot-palette";

export interface AgyBotRunControlBarProps {
  readonly environmentId: EnvironmentId;
  readonly botId: BotId;
  readonly botName: string;
  readonly isPaused: boolean;
  readonly activeThreadId: ThreadId | null;
  readonly onActionComplete?: (action: "pause" | "resume" | "redirect") => void;
}

export function AgyBotRunControlBar(props: AgyBotRunControlBarProps) {
  const gt = useGT();
  const palette = useSwarmBotPalette();
  const insets = useSafeAreaInsets();
  const { runControl, canRunControl } = useMobileBotRunControl(props.environmentId);

  const [busyAction, setBusyAction] = useState<"pause" | "resume" | "redirect" | null>(null);
  const [redirectModalOpen, setRedirectModalOpen] = useState(false);
  const [instruction, setInstruction] = useState("");
  const [feedback, setFeedback] = useState<string | null>(null);

  if (!canRunControl) return null;

  const handlePauseResume = async () => {
    if (busyAction !== null) return;
    const action = props.isPaused ? "resume" : "pause";
    setBusyAction(action);
    const result = await runControl(
      {
        botId: props.botId,
        action,
        ...(props.activeThreadId !== null ? { threadId: props.activeThreadId } : {}),
      },
      action === "pause" ? gt`Could not pause the bot` : gt`Could not resume the bot`,
    );
    setBusyAction(null);
    if (result !== null) {
      setFeedback(
        action === "pause"
          ? result.interruptedRun
            ? gt`Bot paused and active run interrupted.`
            : gt`Bot paused.`
          : gt`Bot resumed.`,
      );
      props.onActionComplete?.(action);
    }
  };

  const handleRedirect = async () => {
    const trimmed = instruction.trim();
    if (busyAction !== null || trimmed.length === 0) return;
    setBusyAction("redirect");
    const result = await runControl(
      {
        botId: props.botId,
        action: "redirect",
        instruction: trimmed,
        ...(props.activeThreadId !== null ? { threadId: props.activeThreadId } : {}),
      },
      gt`Could not redirect the bot`,
    );
    setBusyAction(null);
    if (result !== null) {
      setInstruction("");
      setRedirectModalOpen(false);
      setFeedback(gt`Redirect instruction sent to ${{ name: props.botName }}.`);
      props.onActionComplete?.("redirect");
    }
  };

  return (
    <View testID="bot-run-control-bar" style={{ gap: 8 }}>
      <View style={{ flexDirection: "row", gap: 8 }}>
        <SwarmBotButton
          flex
          tone={props.isPaused ? "honey" : "quiet"}
          label={props.isPaused ? gt`Resume bot` : gt`Pause bot`}
          disabled={busyAction !== null}
          loading={busyAction === "pause" || busyAction === "resume"}
          onPress={() => void handlePauseResume()}
        />
        <SwarmBotButton
          flex
          tone="quiet"
          label={gt`Redirect`}
          disabled={busyAction !== null}
          onPress={() => setRedirectModalOpen(true)}
        />
      </View>

      {feedback ? (
        <Text className="text-xs" style={{ color: palette.wing }}>
          {feedback}
        </Text>
      ) : null}

      <Modal
        visible={redirectModalOpen}
        animationType="slide"
        presentationStyle="pageSheet"
        onRequestClose={() => setRedirectModalOpen(false)}
      >
        <View
          className="flex-1 android:bg-header"
          style={Platform.OS === "android" ? undefined : { backgroundColor: palette.ground }}
        >
          <AppBar
            title={gt`Redirect bot`}
            subtitle={props.botName}
            onClose={() => setRedirectModalOpen(false)}
            hideBottomBorder
          />
          <ScreenContent backgroundColor={palette.ground}>
            <View
              style={{
                width: "100%",
                maxWidth: 720,
                alignSelf: "center",
                paddingHorizontal: 16,
                paddingTop: 14,
                paddingBottom: Math.max(insets.bottom, 20),
                gap: 12,
              }}
            >
              <Text className="text-sm leading-normal" style={{ color: palette.inkMuted }}>
                {gt`Interrupt or steer the bot's active work with a new instruction.`}
              </Text>
              <TextInput
                accessibilityLabel={gt`Redirect instruction`}
                placeholder={gt`Stop the current refactor and prioritize fixing the failing mobile tests…`}
                value={instruction}
                onChangeText={setInstruction}
                multiline
                style={{
                  borderWidth: 1,
                  borderColor: palette.wax,
                  borderRadius: 14,
                  paddingHorizontal: 12,
                  paddingVertical: 10,
                  color: palette.ink,
                  backgroundColor: palette.cell,
                  fontSize: 14,
                  minHeight: 120,
                  textAlignVertical: "top",
                }}
              />
              <View style={{ flexDirection: "row", gap: 10 }}>
                <SwarmBotButton
                  flex
                  label={gt`Send redirect`}
                  disabled={busyAction !== null || instruction.trim().length === 0}
                  loading={busyAction === "redirect"}
                  onPress={() => void handleRedirect()}
                />
                <SwarmBotButton
                  tone="quiet"
                  label={gt`Cancel`}
                  disabled={busyAction !== null}
                  onPress={() => setRedirectModalOpen(false)}
                />
              </View>
            </View>
          </ScreenContent>
        </View>
      </Modal>
    </View>
  );
}
