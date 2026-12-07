// Fork: Conversational Auth Handoff modal with live interactive PreviewStreamWebView takeover
// and 1-click "I'm Done — Resume" / "Cancel" resolution.
import type { ScopedNeedsYouItem } from "@t3tools/client-runtime/agy/selectors";
import type { PreviewTabId } from "@t3tools/contracts";
import { useGT, useMessages } from "gt-react-native";
import { useState } from "react";
import { Linking, Modal, Platform, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { AppBar } from "../../../components/ui/AppBar";
import { AppText as Text, AppTextInput as TextInput } from "../../../components/ui/AppText";
import { ScreenContent } from "../../../components/ui/ScreenContent";
import { useMobileNeedsYouPermissions, useMobileResolveNeedsYou } from "../../../state/agyNeedsYou";
import { PreviewStreamWebView } from "../../browser/PreviewStreamWebView";
import { SwarmBotButton } from "../../swarm-bot/SwarmBotButton";
import { useSwarmBotPalette } from "../../swarm-bot/swarm-bot-palette";
import {
  AUTH_HANDOFF_REASON_LABELS,
  buildNeedsYouResolveInput,
  toSafeExternalHttpUrl,
} from "./needsYouHelpers";

export interface AgyAuthHandoffModalProps {
  readonly visible: boolean;
  readonly item: ScopedNeedsYouItem | null;
  readonly onClose: () => void;
  readonly onResolved?: (action: "resume_after_auth" | "cancel_handoff") => void;
}

export function AgyAuthHandoffModal(props: AgyAuthHandoffModalProps) {
  const gt = useGT();
  const m = useMessages();
  const palette = useSwarmBotPalette();
  const insets = useSafeAreaInsets();
  const item = props.item;
  const environmentId = item?.environmentId ?? null;
  const permissions = useMobileNeedsYouPermissions(environmentId);
  const canOperateHandoff =
    permissions.canResolve && (permissions.canOperatePreview ?? permissions.canResolve);
  const { resolve } = useMobileResolveNeedsYou(environmentId);

  const [overridePreviewTabId, setOverridePreviewTabId] = useState<PreviewTabId | null>(null);
  const [overrideItemId, setOverrideItemId] = useState<string | null>(null);
  const [note, setNote] = useState("");
  const [busyAction, setBusyAction] = useState<
    "open_browser_takeover" | "resume_after_auth" | "cancel_handoff" | null
  >(null);

  if (!props.visible || item === null) return null;

  const handoff = item.authHandoff;
  const safeExternalUrl = toSafeExternalHttpUrl(handoff?.url);
  const activePreviewTabId =
    (overrideItemId === item.id ? overridePreviewTabId : null) ?? handoff?.previewTabId ?? null;
  const threadId = item.threadId;
  const canEmbedLiveStream = activePreviewTabId !== null && threadId !== null;
  const reasonLabel = handoff ? m(AUTH_HANDOFF_REASON_LABELS[handoff.reason]) : gt`Auth handoff`;

  const startBrowserTakeover = async () => {
    if (!canOperateHandoff || busyAction !== null) return;
    setBusyAction("open_browser_takeover");
    const result = await resolve(
      item.environmentId,
      buildNeedsYouResolveInput(item, "open_browser_takeover"),
      gt`Could not open the live browser takeover`,
    );
    setBusyAction(null);
    if (result?.previewTabId) {
      setOverrideItemId(item.id);
      setOverridePreviewTabId(result.previewTabId);
    }
  };

  const finishHandoff = async (action: "resume_after_auth" | "cancel_handoff") => {
    if (!canOperateHandoff || busyAction !== null) return;
    setBusyAction(action);
    const result = await resolve(
      item.environmentId,
      buildNeedsYouResolveInput(item, action, { handoffNote: note }),
      action === "resume_after_auth"
        ? gt`Could not resume after authentication`
        : gt`Could not cancel the auth handoff`,
    );
    setBusyAction(null);
    if (result !== null) {
      setNote("");
      props.onResolved?.(action);
      props.onClose();
    }
  };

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
          title={gt`Auth handoff`}
          subtitle={item.title}
          onClose={props.onClose}
          hideBottomBorder
        />
        <ScreenContent backgroundColor={palette.ground}>
          <View
            style={{
              flex: 1,
              width: "100%",
              maxWidth: 720,
              alignSelf: "center",
              paddingHorizontal: 16,
              paddingTop: 10,
              paddingBottom: Math.max(insets.bottom, 16),
              gap: 12,
            }}
          >
            <View
              style={{
                padding: 14,
                borderRadius: 16,
                borderWidth: 1,
                borderColor: palette.honey,
                backgroundColor: palette.cell,
                gap: 8,
              }}
            >
              <View
                style={{ flexDirection: "row", alignItems: "center", gap: 8, flexWrap: "wrap" }}
              >
                <View
                  testID="auth-handoff-reason-badge"
                  style={{
                    paddingHorizontal: 10,
                    paddingVertical: 3,
                    borderRadius: 999,
                    backgroundColor: palette.honey,
                  }}
                >
                  <Text className="font-t3-bold text-xs" style={{ color: palette.onHoney }}>
                    {reasonLabel}
                  </Text>
                </View>
                {handoff?.url ? (
                  <Text
                    className="min-w-0 flex-1 text-xs"
                    style={{ color: palette.wing }}
                    numberOfLines={1}
                  >
                    {handoff.url}
                  </Text>
                ) : null}
              </View>
              <Text className="text-sm leading-normal" style={{ color: palette.ink }}>
                {handoff?.instructions || item.summary}
              </Text>
            </View>

            <View
              style={{
                flex: 1,
                minHeight: 260,
                borderRadius: 18,
                borderWidth: 1,
                borderColor: palette.wax,
                backgroundColor: palette.cell,
                overflow: "hidden",
              }}
            >
              {canEmbedLiveStream ? (
                <PreviewStreamWebView
                  environmentId={item.environmentId}
                  threadId={String(threadId)}
                  tabId={String(activePreviewTabId)}
                  interactive
                  background={palette.ground}
                />
              ) : (
                <View
                  style={{
                    flex: 1,
                    alignItems: "center",
                    justifyContent: "center",
                    padding: 20,
                    gap: 12,
                  }}
                >
                  <Text
                    className="text-center font-t3-bold text-base"
                    style={{ color: palette.ink }}
                  >
                    {gt`Live browser session`}
                  </Text>
                  <Text
                    className="text-center text-sm leading-normal"
                    style={{ color: palette.inkMuted }}
                  >
                    {gt`Start the interactive browser stream to sign in, enter a 2FA code, or solve a challenge, then tap I'm Done, Resume.`}
                  </Text>
                  <View
                    style={{
                      flexDirection: "row",
                      flexWrap: "wrap",
                      gap: 10,
                      justifyContent: "center",
                    }}
                  >
                    <SwarmBotButton
                      label={gt`Start interactive browser`}
                      disabled={!canOperateHandoff}
                      loading={busyAction === "open_browser_takeover"}
                      onPress={() => void startBrowserTakeover()}
                    />
                    {safeExternalUrl !== null ? (
                      <SwarmBotButton
                        tone="quiet"
                        label={gt`Open link`}
                        onPress={() => void Linking.openURL(safeExternalUrl)}
                      />
                    ) : null}
                  </View>
                </View>
              )}
            </View>

            <View style={{ gap: 8 }}>
              <TextInput
                accessibilityLabel={gt`Optional note for the bot`}
                placeholder={gt`Optional note for the bot after sign-in…`}
                value={note}
                onChangeText={setNote}
                style={{
                  borderWidth: 1,
                  borderColor: palette.wax,
                  borderRadius: 12,
                  paddingHorizontal: 12,
                  paddingVertical: 10,
                  color: palette.ink,
                  backgroundColor: palette.cell,
                  fontSize: 14,
                }}
              />
              <View style={{ flexDirection: "row", gap: 10 }}>
                <SwarmBotButton
                  flex
                  label={gt`I'm Done, Resume`}
                  disabled={!canOperateHandoff || busyAction !== null}
                  loading={busyAction === "resume_after_auth"}
                  onPress={() => void finishHandoff("resume_after_auth")}
                />
                <SwarmBotButton
                  tone="danger"
                  label={gt`Cancel`}
                  disabled={!canOperateHandoff || busyAction !== null}
                  loading={busyAction === "cancel_handoff"}
                  onPress={() => void finishHandoff("cancel_handoff")}
                />
              </View>
            </View>
          </View>
        </ScreenContent>
      </View>
    </Modal>
  );
}
