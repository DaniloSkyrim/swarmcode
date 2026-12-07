// Fork: Shared Multi-Bot Spaces screen (exported cleanly for Stack.tsx route registration AND
// direct modal presentation from SwarmBotScreen).
import type { AgySpace, BotId, BotSummary, EnvironmentId, SpaceId } from "@t3tools/contracts";
import { useNavigation } from "@react-navigation/native";
import { part, plural, useGT } from "gt-react-native";
import { useState } from "react";
import { Platform, Pressable, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { RelativeTime } from "../../../components/RelativeTime";
import { AppBar } from "../../../components/ui/AppBar";
import { AppText as Text, AppTextInput as TextInput } from "../../../components/ui/AppText";
import * as Dialog from "../../../components/ui/Dialog";
import { EmptyState } from "../../../components/ui/EmptyState";
import { ScreenContent } from "../../../components/ui/ScreenContent";
import { NativeScrollView as ScrollView } from "../../../native/NativeScrollViewMarker";
import {
  useBotsAcross,
  useMobileDeleteSpace,
  useMobileSpacePermissions,
  useMobileSpaces,
  useMobileUpsertSpace,
  useSwarmBotEnvironments,
} from "../../../state/swarmBot";
import { SwarmBotButton, SwarmBotChip } from "../../swarm-bot/SwarmBotButton";
import { useSwarmBotPalette } from "../../swarm-bot/swarm-bot-palette";
import { AgySpaceDetailModal } from "./AgySpaceDetailModal";

type SpacesFilter = "active" | "archived" | "all";

export interface AgySpacesScreenProps {
  readonly environmentId?: EnvironmentId;
  readonly route?: { readonly params?: { readonly environmentId?: EnvironmentId } };
  readonly onClose?: () => void;
}

export function AgySpacesScreen(props: AgySpacesScreenProps = {}) {
  const gt = useGT();
  const palette = useSwarmBotPalette();
  const insets = useSafeAreaInsets();
  const navigation = useNavigation();
  const { withBotsV2 } = useSwarmBotEnvironments();
  const acrossBots = useBotsAcross(withBotsV2);

  const initialEnvId =
    props.environmentId ??
    props.route?.params?.environmentId ??
    withBotsV2[0]?.environmentId ??
    null;
  const [selectedEnvId, setSelectedEnvId] = useState<EnvironmentId | null>(initialEnvId);
  const activeEnvId =
    selectedEnvId !== null &&
    withBotsV2.some((environment) => environment.environmentId === selectedEnvId)
      ? selectedEnvId
      : (withBotsV2[0]?.environmentId ?? null);

  const [filter, setFilter] = useState<SpacesFilter>("active");
  const [creating, setCreating] = useState(false);
  const [newName, setNewName] = useState("");
  const [newDescription, setNewDescription] = useState("");
  const [newSharedContext, setNewSharedContext] = useState("");
  const [newMemberBotIds, setNewMemberBotIds] = useState<ReadonlyArray<BotId>>([]);
  const [busy, setBusy] = useState(false);
  const [detailSpaceId, setDetailSpaceId] = useState<SpaceId | null>(null);

  const spacesQuery = useMobileSpaces(activeEnvId, { includeArchived: true }, activeEnvId !== null);
  const permissions = useMobileSpacePermissions(activeEnvId);
  const upsertSpace = useMobileUpsertSpace();
  const deleteSpace = useMobileDeleteSpace();

  const availableBots: ReadonlyArray<BotSummary> = (() => {
    if (activeEnvId === null) return [];
    const entry = acrossBots.find((item) => item.environmentId === activeEnvId);
    if (!entry || entry.result._tag !== "Success") return [];
    return entry.result.value.bots.filter((bot) => bot.archivedAt === null);
  })();

  const allSpaces = spacesQuery.data?.spaces ?? [];
  const activeSpaces = allSpaces.filter((space) => space.archivedAt === null);
  const archivedSpaces = allSpaces.filter((space) => space.archivedAt !== null);
  const visibleSpaces =
    filter === "active" ? activeSpaces : filter === "archived" ? archivedSpaces : allSpaces;
  const detailSpace = allSpaces.find((space) => space.id === detailSpaceId) ?? null;

  const toggleNewMember = (botId: BotId) => {
    setNewMemberBotIds((current) =>
      current.includes(botId) ? current.filter((id) => id !== botId) : [...current, botId],
    );
  };

  const handleCreateSpace = async () => {
    const trimmedName = newName.trim();
    if (activeEnvId === null || !permissions.canUpsert || busy || trimmedName.length === 0) return;
    setBusy(true);
    const created = await upsertSpace(activeEnvId, {
      name: trimmedName,
      description: newDescription.trim(),
      sharedContext: newSharedContext,
      memberBotIds: [...newMemberBotIds],
    });
    setBusy(false);
    if (created !== null) {
      setCreating(false);
      setNewName("");
      setNewDescription("");
      setNewSharedContext("");
      setNewMemberBotIds([]);
      setDetailSpaceId(created.space.id);
    }
  };

  const handleArchiveToggle = async (space: AgySpace) => {
    if (activeEnvId === null || !permissions.canDelete || busy) return;
    setBusy(true);
    await deleteSpace(activeEnvId, {
      spaceId: space.id,
      mode: space.archivedAt !== null ? "unarchive" : "archive",
    });
    setBusy(false);
  };

  const handleDelete = (space: AgySpace) => {
    if (activeEnvId === null || !permissions.canDelete || busy) return;
    Dialog.confirm({
      title: gt`Delete ${{ name: space.name }}?`,
      message: gt`All shared context and artifacts in this space will be permanently deleted.`,
      confirmText: gt`Delete space`,
      destructive: true,
      onConfirm: () => {
        setBusy(true);
        void deleteSpace(activeEnvId, { spaceId: space.id, mode: "delete" }).finally(() =>
          setBusy(false),
        );
      },
    });
  };

  return (
    <View
      className="flex-1 android:bg-header"
      style={Platform.OS === "android" ? undefined : { backgroundColor: palette.ground }}
    >
      <AppBar
        title={gt`Spaces`}
        subtitle={
          activeSpaces.length > 0
            ? gt`${plural({ count: activeSpaces.length }, { one: part`${{ count: activeSpaces.length }} active space`, other: part`${{ count: activeSpaces.length }} active spaces` })}`
            : gt`Shared multi-bot workspaces`
        }
        {...(props.onClose ? { onClose: props.onClose } : { onBack: () => navigation.goBack() })}
        hideBottomBorder
      />
      <ScreenContent backgroundColor={palette.ground}>
        {activeEnvId === null ? (
          <EmptyState
            variant="plain"
            title={gt`Spaces need a newer Swarmcode`}
            detail={gt`Update Swarmcode on your computer to create shared multi-bot Spaces and artifacts.`}
          />
        ) : (
          <ScrollView
            contentInsetAdjustmentBehavior="automatic"
            style={{ backgroundColor: palette.ground }}
            contentContainerStyle={{
              width: "100%",
              maxWidth: 720,
              alignSelf: "center",
              paddingHorizontal: 16,
              paddingTop: 12,
              paddingBottom:
                Platform.OS === "android" ? Math.max(insets.bottom, 18) + 18 : insets.bottom + 80,
              gap: 14,
            }}
          >
            {withBotsV2.length > 1 ? (
              <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
                {withBotsV2.map((environment) => (
                  <SwarmBotChip
                    key={environment.environmentId}
                    label={environment.label}
                    selected={environment.environmentId === activeEnvId}
                    onPress={() => setSelectedEnvId(environment.environmentId)}
                  />
                ))}
              </View>
            ) : null}

            <View
              style={{
                flexDirection: "row",
                flexWrap: "wrap",
                alignItems: "center",
                justifyContent: "space-between",
                gap: 8,
              }}
            >
              <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
                <SwarmBotChip
                  role="tab"
                  label={gt`Active (${{ count: activeSpaces.length }})`}
                  selected={filter === "active"}
                  onPress={() => setFilter("active")}
                />
                <SwarmBotChip
                  role="tab"
                  label={gt`Archived (${{ count: archivedSpaces.length }})`}
                  selected={filter === "archived"}
                  onPress={() => setFilter("archived")}
                />
                <SwarmBotChip
                  role="tab"
                  label={gt`All (${{ count: allSpaces.length }})`}
                  selected={filter === "all"}
                  onPress={() => setFilter("all")}
                />
              </View>

              {permissions.canUpsert ? (
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel={creating ? gt`Cancel new space` : gt`New space`}
                  onPress={() => setCreating(!creating)}
                  style={({ pressed }) => ({
                    paddingHorizontal: 12,
                    paddingVertical: 7,
                    borderRadius: 999,
                    backgroundColor: palette.honey,
                    opacity: pressed ? 0.75 : 1,
                  })}
                >
                  <Text className="font-t3-bold text-xs" style={{ color: palette.onHoney }}>
                    {creating ? gt`Cancel` : gt`New space`}
                  </Text>
                </Pressable>
              ) : null}
            </View>

            {creating ? (
              <View
                testID="create-space-form"
                style={{
                  padding: 14,
                  borderRadius: 18,
                  borderWidth: 1,
                  borderColor: palette.honey,
                  backgroundColor: palette.cell,
                  gap: 10,
                }}
              >
                <Text className="font-t3-bold text-base" style={{ color: palette.ink }}>
                  {gt`Create shared space`}
                </Text>
                <TextInput
                  accessibilityLabel={gt`New space name`}
                  placeholder={gt`Release coordination`}
                  value={newName}
                  onChangeText={setNewName}
                  style={{
                    borderWidth: 1,
                    borderColor: palette.wax,
                    borderRadius: 12,
                    paddingHorizontal: 12,
                    paddingVertical: 9,
                    color: palette.ink,
                    backgroundColor: palette.ground,
                    fontSize: 14,
                  }}
                />
                <TextInput
                  accessibilityLabel={gt`New space description`}
                  placeholder={gt`Short description…`}
                  value={newDescription}
                  onChangeText={setNewDescription}
                  style={{
                    borderWidth: 1,
                    borderColor: palette.wax,
                    borderRadius: 12,
                    paddingHorizontal: 12,
                    paddingVertical: 9,
                    color: palette.ink,
                    backgroundColor: palette.ground,
                    fontSize: 14,
                  }}
                />
                <TextInput
                  accessibilityLabel={gt`New space shared context`}
                  placeholder={gt`Shared context for member bots…`}
                  value={newSharedContext}
                  onChangeText={setNewSharedContext}
                  multiline
                  style={{
                    borderWidth: 1,
                    borderColor: palette.wax,
                    borderRadius: 12,
                    paddingHorizontal: 12,
                    paddingVertical: 9,
                    color: palette.ink,
                    backgroundColor: palette.ground,
                    fontSize: 14,
                    minHeight: 80,
                    textAlignVertical: "top",
                  }}
                />
                {availableBots.length > 0 ? (
                  <View style={{ gap: 6 }}>
                    <Text className="font-t3-medium text-xs" style={{ color: palette.inkMuted }}>
                      {gt`Member bots`}
                    </Text>
                    <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
                      {availableBots.map((bot) => (
                        <SwarmBotChip
                          key={bot.id}
                          role="checkbox"
                          label={bot.name}
                          selected={newMemberBotIds.includes(bot.id)}
                          onPress={() => toggleNewMember(bot.id)}
                        />
                      ))}
                    </View>
                  </View>
                ) : null}
                <SwarmBotButton
                  label={gt`Create space`}
                  disabled={busy || newName.trim().length === 0}
                  loading={busy}
                  onPress={() => void handleCreateSpace()}
                />
              </View>
            ) : null}

            {spacesQuery.error ? (
              <Text className="text-sm" style={{ color: palette.nectar }}>
                {spacesQuery.error}
              </Text>
            ) : null}

            {visibleSpaces.length === 0 ? (
              <View style={{ paddingVertical: 24, alignItems: "center", gap: 6 }}>
                <Text className="font-t3-bold text-base" style={{ color: palette.ink }}>
                  {filter === "archived" ? gt`No archived spaces` : gt`No spaces yet`}
                </Text>
                <Text className="text-center text-sm" style={{ color: palette.inkMuted }}>
                  {gt`Create a Space to give multiple bots shared context and a persistent artifact library.`}
                </Text>
              </View>
            ) : (
              visibleSpaces.map((space) => {
                const archived = space.archivedAt !== null;
                return (
                  <View
                    key={space.id}
                    testID={`space-card-${space.id}`}
                    style={{
                      padding: 14,
                      borderRadius: 18,
                      borderWidth: 1,
                      borderColor: palette.wax,
                      backgroundColor: palette.cell,
                      gap: 8,
                    }}
                  >
                    <Pressable
                      accessibilityRole="button"
                      accessibilityLabel={gt`Open space ${{ name: space.name }}`}
                      onPress={() => setDetailSpaceId(space.id)}
                      style={{ gap: 4 }}
                    >
                      <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
                        <Text
                          className="min-w-0 flex-1 font-t3-bold text-base"
                          style={{ color: palette.ink }}
                          numberOfLines={1}
                        >
                          {space.name}
                        </Text>
                        {archived ? (
                          <Text
                            className="font-t3-medium text-xs"
                            style={{ color: palette.honeyInk }}
                          >
                            {gt`Archived`}
                          </Text>
                        ) : null}
                        <Text className="text-xs" style={{ color: palette.inkMuted }}>
                          <RelativeTime timestamp={space.updatedAt} />
                        </Text>
                      </View>
                      {space.description ? (
                        <Text
                          className="text-sm leading-normal"
                          style={{ color: palette.inkMuted }}
                          numberOfLines={2}
                        >
                          {space.description}
                        </Text>
                      ) : null}
                      <Text className="text-xs" style={{ color: palette.wing }}>
                        {gt`${plural({ count: space.memberBotIds.length }, { one: part`${{ count: space.memberBotIds.length }} bot`, other: part`${{ count: space.memberBotIds.length }} bots` })} · ${plural({ count: space.artifactCount }, { one: part`${{ count: space.artifactCount }} artifact`, other: part`${{ count: space.artifactCount }} artifacts` })}`}
                      </Text>
                    </Pressable>

                    {permissions.canDelete ? (
                      <View
                        style={{
                          flexDirection: "row",
                          gap: 12,
                          paddingTop: 6,
                          borderTopWidth: 1,
                          borderTopColor: palette.wax,
                        }}
                      >
                        <Pressable
                          accessibilityRole="button"
                          accessibilityLabel={
                            archived
                              ? gt`Restore ${{ name: space.name }}`
                              : gt`Archive ${{ name: space.name }}`
                          }
                          disabled={busy}
                          onPress={() => void handleArchiveToggle(space)}
                        >
                          <Text
                            className="font-t3-medium text-xs"
                            style={{ color: palette.inkMuted }}
                          >
                            {archived ? gt`Restore` : gt`Archive`}
                          </Text>
                        </Pressable>
                        <Pressable
                          accessibilityRole="button"
                          accessibilityLabel={gt`Delete ${{ name: space.name }}`}
                          disabled={busy}
                          onPress={() => handleDelete(space)}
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
                );
              })
            )}
          </ScrollView>
        )}
      </ScreenContent>

      <AgySpaceDetailModal
        visible={detailSpaceId !== null}
        environmentId={activeEnvId}
        spaceId={detailSpaceId}
        initialSpace={detailSpace}
        availableBots={availableBots}
        onClose={() => setDetailSpaceId(null)}
      />
    </View>
  );
}
