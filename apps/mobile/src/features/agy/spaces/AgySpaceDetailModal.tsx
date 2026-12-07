// Fork: Shared Multi-Bot Space detail modal — edit shared context, manage member bots,
// and browse/read/write/delete Space artifacts.
import type {
  AgySpace,
  AgySpaceArtifact,
  BotId,
  BotSummary,
  EnvironmentId,
  SpaceId,
} from "@t3tools/contracts";
import { part, plural, useGT } from "gt-react-native";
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
  useMobileDeleteSpace,
  useMobileDeleteSpaceArtifact,
  useMobileSpaceArtifact,
  useMobileSpaceDetail,
  useMobileSpacePermissions,
  useMobileUpsertSpace,
  useMobileWriteSpaceArtifact,
} from "../../../state/swarmBot";
import { SwarmBotButton, SwarmBotChip } from "../../swarm-bot/SwarmBotButton";
import { useSwarmBotPalette } from "../../swarm-bot/swarm-bot-palette";

type SpaceDetailTab = "overview" | "members" | "artifacts";

function formatBytes(sizeBytes: number): string {
  if (sizeBytes < 1024) return `${sizeBytes} B`;
  if (sizeBytes < 1024 * 1024) return `${(sizeBytes / 1024).toFixed(1)} KB`;
  return `${(sizeBytes / (1024 * 1024)).toFixed(1)} MB`;
}

export interface AgySpaceDetailModalProps {
  readonly visible: boolean;
  readonly environmentId: EnvironmentId | null;
  readonly spaceId: SpaceId | null;
  readonly initialSpace?: AgySpace | null;
  readonly availableBots: ReadonlyArray<BotSummary>;
  readonly onClose: () => void;
}

export function AgySpaceDetailModal(props: AgySpaceDetailModalProps) {
  const gt = useGT();
  const palette = useSwarmBotPalette();
  const insets = useSafeAreaInsets();
  const detail = useMobileSpaceDetail(props.environmentId, props.spaceId, props.visible);
  const permissions = useMobileSpacePermissions(props.environmentId);
  const upsertSpace = useMobileUpsertSpace();
  const deleteSpace = useMobileDeleteSpace();
  const writeArtifact = useMobileWriteSpaceArtifact();
  const deleteArtifact = useMobileDeleteSpaceArtifact();

  const space = detail.data?.space ?? props.initialSpace ?? null;
  const artifacts = detail.data?.artifacts ?? [];

  const [tab, setTab] = useState<SpaceDetailTab>("overview");
  const [draftSpaceId, setDraftSpaceId] = useState<string | null>(null);
  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const [sharedContext, setSharedContext] = useState("");
  const [saving, setSaving] = useState(false);

  const [selectedArtifactPath, setSelectedArtifactPath] = useState<string | null>(null);
  const [creatingArtifact, setCreatingArtifact] = useState(false);
  const [artifactPathInput, setArtifactPathInput] = useState("");
  const [artifactTitleInput, setArtifactTitleInput] = useState("");
  const [artifactContentInput, setArtifactContentInput] = useState("");
  const [loadedArtifactKey, setLoadedArtifactKey] = useState<string | null>(null);

  if (space !== null && draftSpaceId !== String(space.id)) {
    setDraftSpaceId(String(space.id));
    setName(space.name);
    setDescription(space.description);
    setSharedContext(space.sharedContext);
    setSelectedArtifactPath(null);
    setCreatingArtifact(false);
    setLoadedArtifactKey(null);
  }

  const activeArtifactQuery = useMobileSpaceArtifact(
    props.environmentId,
    props.spaceId,
    creatingArtifact ? null : selectedArtifactPath,
    props.visible && !creatingArtifact && selectedArtifactPath !== null,
  );

  const activeArtifactData = activeArtifactQuery.data;
  if (
    !creatingArtifact &&
    selectedArtifactPath !== null &&
    activeArtifactData !== null &&
    activeArtifactData !== undefined &&
    loadedArtifactKey !== `${selectedArtifactPath}:${activeArtifactData.artifact.sha256}`
  ) {
    setLoadedArtifactKey(`${selectedArtifactPath}:${activeArtifactData.artifact.sha256}`);
    setArtifactPathInput(activeArtifactData.artifact.relativePath);
    setArtifactTitleInput(activeArtifactData.artifact.title);
    setArtifactContentInput(activeArtifactData.content);
  }

  if (!props.visible || props.environmentId === null || props.spaceId === null || space === null) {
    return null;
  }

  const envId = props.environmentId;
  const spaceId = props.spaceId;
  const isArchived = space.archivedAt !== null;

  const handleSaveOverview = async () => {
    const trimmedName = name.trim();
    if (!permissions.canUpsert || saving || trimmedName.length === 0) return;
    setSaving(true);
    await upsertSpace(envId, {
      id: spaceId,
      name: trimmedName,
      description: description.trim(),
      sharedContext,
      memberBotIds: space.memberBotIds,
      projectIds: space.projectIds,
      icon: space.icon,
    });
    setSaving(false);
  };

  const handleToggleMember = async (botId: BotId) => {
    if (!permissions.canUpsert || saving) return;
    const exists = space.memberBotIds.includes(botId);
    const nextMembers = exists
      ? space.memberBotIds.filter((id) => id !== botId)
      : [...space.memberBotIds, botId];
    setSaving(true);
    await upsertSpace(envId, {
      id: spaceId,
      name: space.name,
      description: space.description,
      sharedContext: space.sharedContext,
      memberBotIds: nextMembers,
      projectIds: space.projectIds,
      icon: space.icon,
    });
    setSaving(false);
  };

  const handleArchiveToggle = async () => {
    if (!permissions.canDelete || saving) return;
    setSaving(true);
    await deleteSpace(envId, {
      spaceId,
      mode: isArchived ? "unarchive" : "archive",
    });
    setSaving(false);
  };

  const handleDeleteSpace = () => {
    if (!permissions.canDelete || saving) return;
    Dialog.confirm({
      title: gt`Delete ${{ name: space.name }}?`,
      message: gt`All shared context and artifacts in this space will be permanently deleted.`,
      confirmText: gt`Delete space`,
      destructive: true,
      onConfirm: () => {
        setSaving(true);
        void deleteSpace(envId, { spaceId, mode: "delete" }).then((result) => {
          setSaving(false);
          if (result !== null) props.onClose();
        });
      },
    });
  };

  const openNewArtifact = () => {
    setCreatingArtifact(true);
    setSelectedArtifactPath(null);
    setLoadedArtifactKey(null);
    setArtifactPathInput("");
    setArtifactTitleInput("");
    setArtifactContentInput("");
  };

  const openExistingArtifact = (artifact: AgySpaceArtifact) => {
    setCreatingArtifact(false);
    setSelectedArtifactPath(artifact.relativePath);
    setLoadedArtifactKey(null);
    setArtifactPathInput(artifact.relativePath);
    setArtifactTitleInput(artifact.title);
  };

  const handleSaveArtifact = async () => {
    const relativePath = artifactPathInput.trim();
    if (!permissions.canWriteArtifact || saving || relativePath.length === 0) return;
    const title = artifactTitleInput.trim() || relativePath;
    setSaving(true);
    const expectedSha256 =
      !creatingArtifact && activeArtifactQuery.data
        ? activeArtifactQuery.data.artifact.sha256
        : undefined;
    const result = await writeArtifact(envId, {
      spaceId,
      relativePath,
      title,
      mimeType: relativePath.endsWith(".json") ? "application/json" : "text/markdown",
      content: artifactContentInput,
      ...(expectedSha256 ? { expectedSha256 } : {}),
    });
    setSaving(false);
    if (result !== null) {
      setCreatingArtifact(false);
      setSelectedArtifactPath(result.artifact.relativePath);
      setLoadedArtifactKey(`${result.artifact.relativePath}:${result.artifact.sha256}`);
    }
  };

  const handleDeleteArtifact = (artifact: AgySpaceArtifact) => {
    if (!permissions.canDeleteArtifact || saving) return;
    Dialog.confirm({
      title: gt`Delete ${{ title: artifact.title }}?`,
      message: gt`This removes ${artifact.relativePath} from the shared space.`,
      confirmText: gt`Delete artifact`,
      destructive: true,
      onConfirm: () => {
        setSaving(true);
        void deleteArtifact(envId, {
          spaceId,
          relativePath: artifact.relativePath,
          expectedSha256: artifact.sha256,
        }).then((result) => {
          setSaving(false);
          if (result !== null && selectedArtifactPath === artifact.relativePath) {
            setSelectedArtifactPath(null);
            setLoadedArtifactKey(null);
          }
        });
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
          title={space.name}
          subtitle={
            isArchived
              ? gt`Archived space`
              : gt`${plural({ count: space.memberBotIds.length }, { one: part`${{ count: space.memberBotIds.length }} bot`, other: part`${{ count: space.memberBotIds.length }} bots` })} · ${plural({ count: artifacts.length }, { one: part`${{ count: artifacts.length }} artifact`, other: part`${{ count: artifacts.length }} artifacts` })}`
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
            <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
              <SwarmBotChip
                role="tab"
                label={gt`Context`}
                selected={tab === "overview"}
                onPress={() => setTab("overview")}
              />
              <SwarmBotChip
                role="tab"
                label={gt`Members (${{ count: space.memberBotIds.length }})`}
                selected={tab === "members"}
                onPress={() => setTab("members")}
              />
              <SwarmBotChip
                role="tab"
                label={gt`Artifacts (${{ count: artifacts.length }})`}
                selected={tab === "artifacts"}
                onPress={() => setTab("artifacts")}
              />
            </View>

            {tab === "overview" ? (
              <View style={{ gap: 12 }}>
                <View style={{ gap: 6 }}>
                  <Text className="font-t3-medium text-xs" style={{ color: palette.inkMuted }}>
                    {gt`Space name`}
                  </Text>
                  <TextInput
                    accessibilityLabel={gt`Space name`}
                    value={name}
                    onChangeText={setName}
                    editable={permissions.canUpsert}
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
                </View>

                <View style={{ gap: 6 }}>
                  <Text className="font-t3-medium text-xs" style={{ color: palette.inkMuted }}>
                    {gt`Description`}
                  </Text>
                  <TextInput
                    accessibilityLabel={gt`Space description`}
                    value={description}
                    onChangeText={setDescription}
                    editable={permissions.canUpsert}
                    placeholder={gt`What bots collaborate on here…`}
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
                </View>

                <View style={{ gap: 6 }}>
                  <Text className="font-t3-medium text-xs" style={{ color: palette.inkMuted }}>
                    {gt`Shared context`}
                  </Text>
                  <TextInput
                    accessibilityLabel={gt`Shared context`}
                    value={sharedContext}
                    onChangeText={setSharedContext}
                    editable={permissions.canUpsert}
                    multiline
                    placeholder={gt`Shared goals, conventions, API notes, or scratchpad for member bots…`}
                    style={{
                      borderWidth: 1,
                      borderColor: palette.wax,
                      borderRadius: 12,
                      paddingHorizontal: 12,
                      paddingVertical: 10,
                      color: palette.ink,
                      backgroundColor: palette.cell,
                      fontSize: 14,
                      minHeight: 140,
                      textAlignVertical: "top",
                    }}
                  />
                </View>

                {permissions.canUpsert ? (
                  <SwarmBotButton
                    label={gt`Save space`}
                    disabled={saving || name.trim().length === 0}
                    loading={saving}
                    onPress={() => void handleSaveOverview()}
                  />
                ) : null}

                {permissions.canDelete ? (
                  <View style={{ flexDirection: "row", gap: 10 }}>
                    <SwarmBotButton
                      flex
                      tone="quiet"
                      label={isArchived ? gt`Restore space` : gt`Archive space`}
                      disabled={saving}
                      onPress={() => void handleArchiveToggle()}
                    />
                    <SwarmBotButton
                      tone="danger"
                      label={gt`Delete`}
                      disabled={saving}
                      onPress={handleDeleteSpace}
                    />
                  </View>
                ) : null}
              </View>
            ) : null}

            {tab === "members" ? (
              <View style={{ gap: 10 }}>
                <Text className="text-xs leading-normal" style={{ color: palette.inkMuted }}>
                  {gt`Toggle bots to include them in this shared workspace. Member bots can read shared context and exchange artifacts.`}
                </Text>
                {props.availableBots.length === 0 ? (
                  <Text className="text-sm" style={{ color: palette.inkMuted }}>
                    {gt`No bots available in this environment yet.`}
                  </Text>
                ) : (
                  <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
                    {props.availableBots.map((bot) => {
                      const assigned = space.memberBotIds.includes(bot.id);
                      return (
                        <SwarmBotChip
                          key={bot.id}
                          role="checkbox"
                          label={`${bot.name} (@${bot.handle})`}
                          selected={assigned}
                          disabled={!permissions.canUpsert || saving}
                          onPress={() => void handleToggleMember(bot.id)}
                        />
                      );
                    })}
                  </View>
                )}
              </View>
            ) : null}

            {tab === "artifacts" ? (
              <View style={{ gap: 12 }}>
                {permissions.canWriteArtifact ? (
                  <SwarmBotButton
                    tone="quiet"
                    label={gt`New artifact`}
                    disabled={saving}
                    onPress={openNewArtifact}
                  />
                ) : null}

                {creatingArtifact || selectedArtifactPath !== null ? (
                  <View
                    style={{
                      padding: 14,
                      borderRadius: 16,
                      borderWidth: 1,
                      borderColor: palette.honey,
                      backgroundColor: palette.cell,
                      gap: 10,
                    }}
                  >
                    <Text className="font-t3-bold text-sm" style={{ color: palette.ink }}>
                      {creatingArtifact ? gt`Create artifact` : gt`Edit artifact`}
                    </Text>
                    <TextInput
                      accessibilityLabel={gt`Artifact path`}
                      placeholder={gt`notes/summary.md`}
                      value={artifactPathInput}
                      onChangeText={setArtifactPathInput}
                      editable={creatingArtifact && permissions.canWriteArtifact}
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
                    <TextInput
                      accessibilityLabel={gt`Artifact title`}
                      placeholder={gt`Artifact title`}
                      value={artifactTitleInput}
                      onChangeText={setArtifactTitleInput}
                      editable={permissions.canWriteArtifact}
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
                    <TextInput
                      accessibilityLabel={gt`Artifact content`}
                      placeholder={gt`Markdown or JSON content…`}
                      value={artifactContentInput}
                      onChangeText={setArtifactContentInput}
                      editable={permissions.canWriteArtifact}
                      multiline
                      style={{
                        borderWidth: 1,
                        borderColor: palette.wax,
                        borderRadius: 10,
                        paddingHorizontal: 10,
                        paddingVertical: 8,
                        color: palette.ink,
                        backgroundColor: palette.ground,
                        fontSize: 13,
                        minHeight: 120,
                        textAlignVertical: "top",
                      }}
                    />
                    <View style={{ flexDirection: "row", gap: 8 }}>
                      {permissions.canWriteArtifact ? (
                        <SwarmBotButton
                          flex
                          label={gt`Save artifact`}
                          disabled={saving || artifactPathInput.trim().length === 0}
                          loading={saving}
                          onPress={() => void handleSaveArtifact()}
                        />
                      ) : null}
                      <SwarmBotButton
                        tone="quiet"
                        label={gt`Close`}
                        onPress={() => {
                          setCreatingArtifact(false);
                          setSelectedArtifactPath(null);
                        }}
                      />
                    </View>
                  </View>
                ) : null}

                {artifacts.length === 0 ? (
                  <Text className="text-sm" style={{ color: palette.inkMuted }}>
                    {gt`No artifacts yet. Bots and humans can share plans, reports, and specs here.`}
                  </Text>
                ) : (
                  artifacts.map((artifact) => (
                    <View
                      key={artifact.id}
                      style={{
                        padding: 12,
                        borderRadius: 14,
                        borderWidth: 1,
                        borderColor:
                          selectedArtifactPath === artifact.relativePath
                            ? palette.honey
                            : palette.wax,
                        backgroundColor: palette.cell,
                        gap: 6,
                      }}
                    >
                      <Pressable
                        accessibilityRole="button"
                        accessibilityLabel={gt`Open artifact ${{ title: artifact.title }}`}
                        onPress={() => openExistingArtifact(artifact)}
                        style={{ gap: 2 }}
                      >
                        <Text className="font-t3-bold text-sm" style={{ color: palette.ink }}>
                          {artifact.title}
                        </Text>
                        <Text className="text-xs" style={{ color: palette.wing }}>
                          {artifact.relativePath}
                        </Text>
                        <Text className="text-xs" style={{ color: palette.inkMuted }}>
                          {formatBytes(artifact.sizeBytes)} ·{" "}
                          <RelativeTime timestamp={artifact.updatedAt} />
                        </Text>
                      </Pressable>
                      {permissions.canDeleteArtifact ? (
                        <View style={{ flexDirection: "row", justifyContent: "flex-end" }}>
                          <Pressable
                            accessibilityRole="button"
                            accessibilityLabel={gt`Delete artifact ${{ title: artifact.title }}`}
                            onPress={() => handleDeleteArtifact(artifact)}
                            style={{ paddingVertical: 4, paddingHorizontal: 8 }}
                          >
                            <Text
                              className="font-t3-medium text-xs"
                              style={{ color: palette.nectar }}
                            >
                              {gt`Delete`}
                            </Text>
                          </Pressable>
                        </View>
                      ) : null}
                    </View>
                  ))
                )}
              </View>
            ) : null}
          </ScrollView>
        </ScreenContent>
      </View>
    </Modal>
  );
}
