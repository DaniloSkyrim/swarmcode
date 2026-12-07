// Fork: Playbook Versions history sheet — inspect immutable snapshots, save new versions,
// roll back in 1 click, and jump into Show Me workflow steps & replay.
import type {
  AgyPlaybookVersion,
  AgyPlaybookVersionCreatedBy,
  BotId,
  BotPlaybook,
  EnvironmentId,
} from "@t3tools/contracts";
import { msg, useGT, useMessages, type Msg } from "gt-react-native";
import { useState } from "react";
import { Modal, Platform, Pressable, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { RelativeTime } from "../../../components/RelativeTime";
import { AppBar } from "../../../components/ui/AppBar";
import { AppText as Text, AppTextInput as TextInput } from "../../../components/ui/AppText";
import * as Dialog from "../../../components/ui/Dialog";
import { ScreenContent } from "../../../components/ui/ScreenContent";
import { NativeScrollView as ScrollView } from "../../../native/NativeScrollViewMarker";
import {
  useMobilePlaybookVersionPermissions,
  useMobilePlaybookVersions,
  useMobileRollbackPlaybook,
  useMobileSavePlaybookVersion,
} from "../../../state/swarmBot";
import { SwarmBotButton } from "../../swarm-bot/SwarmBotButton";
import { useSwarmBotPalette } from "../../swarm-bot/swarm-bot-palette";

const CREATED_BY_LABELS: Record<AgyPlaybookVersionCreatedBy, string | Msg> = {
  user: msg({ context: "playbook version author" })`You`,
  bot: msg({ context: "playbook version author" })`Bot`,
  swarm_distill: msg({ context: "playbook version author" })`Swarm distill`,
};

export interface AgyPlaybookVersionsSheetProps {
  readonly visible: boolean;
  readonly environmentId: EnvironmentId;
  readonly botId: BotId;
  readonly playbook: BotPlaybook | null;
  readonly onClose: () => void;
  readonly onOpenReplay?: (version: AgyPlaybookVersion | null) => void;
}

export function AgyPlaybookVersionsSheet(props: AgyPlaybookVersionsSheetProps) {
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
  const saveVersion = useMobileSavePlaybookVersion();
  const rollbackPlaybook = useMobileRollbackPlaybook();

  const [changeNote, setChangeNote] = useState("");
  const [busy, setBusy] = useState(false);

  if (!props.visible || playbook === null) return null;

  const versions = versionsQuery.data?.versions ?? [];
  const latestVersion = versionsQuery.data?.latestVersion ?? null;
  const latestEntry =
    versions.find((entry) => entry.version === latestVersion) ?? versions[0] ?? null;

  const handleSaveSnapshot = async () => {
    if (!permissions.canSaveVersion || busy) return;
    setBusy(true);
    const saved = await saveVersion(props.environmentId, {
      botId: props.botId,
      playbookSlug: playbook.slug,
      title: playbook.title,
      description: playbook.description,
      content: playbook.content,
      steps: latestEntry?.steps ?? null,
      changeNote: changeNote.trim() || null,
      createdBy: "user",
    });
    setBusy(false);
    if (saved !== null) {
      setChangeNote("");
    }
  };

  const handleRollback = (version: AgyPlaybookVersion) => {
    if (!permissions.canRollback || busy) return;
    Dialog.confirm({
      title: gt`Roll back to v${{ version: version.version }}?`,
      message: gt`Creates a new version restoring the playbook content and workflow steps from v${{ version: version.version }}.`,
      confirmText: gt`Roll back`,
      onConfirm: () => {
        setBusy(true);
        void rollbackPlaybook(props.environmentId, {
          botId: props.botId,
          playbookSlug: playbook.slug,
          targetVersion: version.version,
        }).finally(() => setBusy(false));
      },
    });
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
          title={gt`Playbook versions`}
          subtitle={playbook.title}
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
            {props.onOpenReplay ? (
              <SwarmBotButton
                label={gt`Inspect & replay workflow steps`}
                onPress={() => props.onOpenReplay?.(latestEntry)}
              />
            ) : null}

            {permissions.canSaveVersion ? (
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
                  {gt`Save snapshot`}
                </Text>
                <TextInput
                  accessibilityLabel={gt`Version change note`}
                  placeholder={gt`Optional note for this snapshot…`}
                  value={changeNote}
                  onChangeText={setChangeNote}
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
                <SwarmBotButton
                  tone="quiet"
                  label={gt`Save version`}
                  disabled={busy}
                  loading={busy}
                  onPress={() => void handleSaveSnapshot()}
                />
              </View>
            ) : null}

            {versionsQuery.error ? (
              <Text className="text-sm" style={{ color: palette.nectar }}>
                {versionsQuery.error}
              </Text>
            ) : null}

            {versions.length === 0 ? (
              <Text className="text-sm" style={{ color: palette.inkMuted }}>
                {gt`No saved versions yet. Save a snapshot to enable 1-click rollback.`}
              </Text>
            ) : (
              versions.map((entry) => {
                const isLatest = entry.version === latestVersion;
                const stepCount = entry.steps?.length ?? 0;
                return (
                  <View
                    key={entry.id}
                    testID={`playbook-version-${entry.version}`}
                    style={{
                      padding: 14,
                      borderRadius: 16,
                      borderWidth: 1,
                      borderColor: isLatest ? palette.honey : palette.wax,
                      backgroundColor: palette.cell,
                      gap: 8,
                    }}
                  >
                    <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
                      <Text className="font-t3-bold text-base" style={{ color: palette.ink }}>
                        {gt`v${{ version: entry.version }}`}
                      </Text>
                      {isLatest ? (
                        <Text className="font-t3-bold text-xs" style={{ color: palette.honeyInk }}>
                          {gt`Current`}
                        </Text>
                      ) : null}
                      <Text className="text-xs" style={{ color: palette.wing }}>
                        {m(CREATED_BY_LABELS[entry.createdBy])}
                      </Text>
                      <View style={{ flex: 1 }} />
                      <Text className="text-xs" style={{ color: palette.inkMuted }}>
                        <RelativeTime timestamp={entry.createdAt} />
                      </Text>
                    </View>

                    {entry.changeNote ? (
                      <Text className="text-sm" style={{ color: palette.ink }}>
                        {entry.changeNote}
                      </Text>
                    ) : null}

                    <Text className="text-xs" style={{ color: palette.inkMuted }} numberOfLines={3}>
                      {entry.content}
                    </Text>

                    <View
                      style={{
                        flexDirection: "row",
                        alignItems: "center",
                        gap: 10,
                        flexWrap: "wrap",
                        paddingTop: 4,
                        borderTopWidth: 1,
                        borderTopColor: palette.wax,
                      }}
                    >
                      {stepCount > 0 ? (
                        <Text className="text-xs" style={{ color: palette.wing }}>
                          {gt`${{ count: stepCount }} workflow steps`}
                        </Text>
                      ) : null}
                      <View style={{ flex: 1 }} />
                      {props.onOpenReplay && stepCount > 0 ? (
                        <Pressable
                          accessibilityRole="button"
                          accessibilityLabel={gt`Replay v${{ version: entry.version }}`}
                          onPress={() => props.onOpenReplay?.(entry)}
                        >
                          <Text className="font-t3-bold text-xs" style={{ color: palette.wing }}>
                            {gt`Replay steps`}
                          </Text>
                        </Pressable>
                      ) : null}
                      {!isLatest && permissions.canRollback ? (
                        <Pressable
                          accessibilityRole="button"
                          accessibilityLabel={gt`Rollback to v${{ version: entry.version }}`}
                          disabled={busy}
                          onPress={() => handleRollback(entry)}
                          style={{
                            paddingHorizontal: 10,
                            paddingVertical: 5,
                            borderRadius: 999,
                            backgroundColor: palette.honey,
                          }}
                        >
                          <Text className="font-t3-bold text-xs" style={{ color: palette.onHoney }}>
                            {gt`Rollback`}
                          </Text>
                        </Pressable>
                      ) : null}
                    </View>
                  </View>
                );
              })
            )}
          </ScrollView>
        </ScreenContent>
      </View>
    </Modal>
  );
}
