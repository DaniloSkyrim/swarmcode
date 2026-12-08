import type { AgySpace, BotId, BotSummary, EnvironmentId, SpaceId } from "@t3tools/contracts";
import { msg } from "gt-i18n";
import { useState } from "react";
import { useRoute } from "nitro-ui-navigation";
import { Text, View } from "nitro-ui-renderer";

import { useMessages } from "../../../i18n/messages.ts";
import {
  extractAgyCommandError,
  useAgyBotEnvironments,
  useBotsAcross,
  useDeleteSpace,
  useDeleteSpaceArtifact,
  useSpaceArtifact,
  useSpaceDetail,
  useSpacePermissions,
  useSpaces,
  useUpsertSpace,
  useWriteSpaceArtifact,
} from "../../../state/agyBots.ts";
import { ActivityIndicator } from "../../../ui/ActivityIndicator.tsx";
import { Button } from "../../../ui/Button.tsx";
import { NavigationBar } from "../../../ui/NavigationBar.tsx";
import { Pressable } from "../../../ui/Pressable.tsx";
import { ScrollPage } from "../../../ui/ScrollPage.tsx";
import { SegmentedControl } from "../../../ui/SegmentedControl.tsx";
import { useTheme } from "../../../ui/theme.ts";
import { confirmAlert } from "../../../ui/uikit.ts";
import { formatRelativeTimestamp } from "../bots/bots.logic.ts";
import {
  ActionChip,
  EmptyCard,
  HorizontalChipStrip,
  InlineBanner,
  InlineField,
  SectionCard,
  StatusPill,
} from "../bots/NitroBotsUi.tsx";
import {
  buildSpaceArtifactWritePayload,
  buildSpaceUpsertPayload,
  filterSpaces,
  formatArtifactBytes,
  resolveSpaceMemberBots,
  toggleSpaceMemberBot,
  type SpacesFilter,
} from "./spaces.logic.ts";

export interface NitroSpacesScreenProps {
  readonly environmentId?: EnvironmentId;
  readonly initialSpaceId?: SpaceId;
  readonly filterBotId?: BotId;
  readonly onOpenBotDetail?: (params: {
    readonly environmentId: EnvironmentId;
    readonly botId: BotId;
  }) => void;
  readonly onStartSwarm?: (params: {
    readonly environmentId: EnvironmentId;
    readonly spaceId: SpaceId;
    readonly spaceName: string;
    readonly memberBotIds: ReadonlyArray<BotId>;
  }) => void;
}

type SpacesRouteParams = {
  readonly environmentId?: EnvironmentId;
  readonly initialSpaceId?: SpaceId;
  readonly filterBotId?: BotId;
  readonly botId?: BotId;
};

function SpaceDetailPanel(props: {
  readonly environmentId: EnvironmentId;
  readonly spaceId: SpaceId;
  readonly initialSpace: AgySpace | null;
  readonly availableBots: ReadonlyArray<BotSummary>;
  readonly onBack: () => void;
  readonly onOpenBotDetail?: NitroSpacesScreenProps["onOpenBotDetail"];
  readonly onStartSwarm?: NitroSpacesScreenProps["onStartSwarm"];
}) {
  const m = useMessages();
  const theme = useTheme();
  const detailQuery = useSpaceDetail(props.environmentId, props.spaceId);
  const perms = useSpacePermissions(props.environmentId);
  const upsertSpace = useUpsertSpace(props.environmentId);
  const deleteSpace = useDeleteSpace(props.environmentId);
  const writeArtifact = useWriteSpaceArtifact(props.environmentId);
  const deleteArtifact = useDeleteSpaceArtifact(props.environmentId);

  const space = detailQuery.data?.space ?? props.initialSpace;
  const artifacts = detailQuery.data?.artifacts ?? [];

  const [tab, setTab] = useState<"overview" | "members" | "artifacts">("overview");
  const [hydratedKey, setHydratedKey] = useState<string | null>(null);
  const [nameDraft, setNameDraft] = useState("");
  const [descDraft, setDescDraft] = useState("");
  const [contextDraft, setContextDraft] = useState("");
  const [busy, setBusy] = useState(false);
  const [banner, setBanner] = useState<string | null>(null);

  // Artifact editor state
  const [selectedArtifactPath, setSelectedArtifactPath] = useState<string | null>(null);
  const [creatingArtifact, setCreatingArtifact] = useState(false);
  const [artifactPathDraft, setArtifactPathDraft] = useState("");
  const [artifactTitleDraft, setArtifactTitleDraft] = useState("");
  const [artifactContentDraft, setArtifactContentDraft] = useState("");
  const [hydratedArtifactKey, setHydratedArtifactKey] = useState<string | null>(null);

  if (space !== null && hydratedKey !== `${space.id}:${space.updatedAt}`) {
    setHydratedKey(`${space.id}:${space.updatedAt}`);
    setNameDraft(space.name);
    setDescDraft(space.description);
    setContextDraft(space.sharedContext);
  }

  const artifactQuery = useSpaceArtifact(
    props.environmentId,
    props.spaceId,
    creatingArtifact ? null : selectedArtifactPath,
    !creatingArtifact && selectedArtifactPath !== null,
  );
  const loadedArtifact = artifactQuery.data;
  if (
    !creatingArtifact &&
    selectedArtifactPath !== null &&
    loadedArtifact !== null &&
    hydratedArtifactKey !== `${selectedArtifactPath}:${loadedArtifact.artifact.sha256}`
  ) {
    setHydratedArtifactKey(`${selectedArtifactPath}:${loadedArtifact.artifact.sha256}`);
    setArtifactPathDraft(loadedArtifact.artifact.relativePath);
    setArtifactTitleDraft(loadedArtifact.artifact.title);
    setArtifactContentDraft(loadedArtifact.content);
  }

  if (space === null) {
    return (
      <View layout={{ alignItems: "center", paddingTop: 24, paddingBottom: 24 }}>
        <ActivityIndicator />
      </View>
    );
  }

  const memberBots = resolveSpaceMemberBots(space.memberBotIds, props.availableBots);

  const handleSaveOverview = async () => {
    if (!perms.canUpsert || busy) return;
    const validated = buildSpaceUpsertPayload({
      id: space.id,
      name: nameDraft,
      description: descDraft,
      sharedContext: contextDraft,
      memberBotIds: space.memberBotIds,
    });
    if (!validated.ok) {
      setBanner(validated.error);
      return;
    }
    setBusy(true);
    setBanner(null);
    const result = await upsertSpace.run({
      ...validated.payload,
      projectIds: space.projectIds,
      icon: space.icon,
    });
    setBusy(false);
    const err = extractAgyCommandError(result);
    if (err !== null) setBanner(err);
  };

  const handleToggleMember = async (botId: BotId) => {
    if (!perms.canUpsert || busy) return;
    const nextMembers = toggleSpaceMemberBot(space.memberBotIds, botId);
    setBusy(true);
    setBanner(null);
    const result = await upsertSpace.run({
      id: space.id,
      name: space.name,
      description: space.description,
      sharedContext: space.sharedContext,
      memberBotIds: [...nextMembers],
      projectIds: space.projectIds,
      icon: space.icon,
    });
    setBusy(false);
    const err = extractAgyCommandError(result);
    if (err !== null) setBanner(err);
  };

  const handleArchiveToggle = async () => {
    if (!perms.canDelete || busy) return;
    setBusy(true);
    const result = await deleteSpace.run({
      spaceId: space.id,
      mode: space.archivedAt !== null ? "unarchive" : "archive",
    });
    setBusy(false);
    const err = extractAgyCommandError(result);
    if (err !== null) setBanner(err);
  };

  const handleDeleteSpace = async () => {
    if (!perms.canDelete || busy) return;
    const confirmed = await confirmAlert({
      title: m(msg`Delete Space "${{ name: space.name }}"?`),
      message: m(
        msg("All shared context and artifacts in this Space will be permanently deleted."),
      ),
      confirmTitle: m(msg("Delete space")),
      destructive: true,
    });
    if (!confirmed) return;
    setBusy(true);
    const result = await deleteSpace.run({ spaceId: space.id, mode: "delete" });
    setBusy(false);
    const err = extractAgyCommandError(result);
    if (err !== null) {
      setBanner(err);
      return;
    }
    props.onBack();
  };

  const handleSaveArtifact = async () => {
    if (!perms.canWriteArtifact || busy) return;
    const validated = buildSpaceArtifactWritePayload({
      spaceId: space.id,
      relativePath: artifactPathDraft,
      title: artifactTitleDraft,
      content: artifactContentDraft,
      expectedSha256: !creatingArtifact ? (loadedArtifact?.artifact.sha256 ?? null) : null,
    });
    if (!validated.ok) {
      setBanner(validated.error);
      return;
    }
    setBusy(true);
    setBanner(null);
    const result = await writeArtifact.run(validated.payload);
    setBusy(false);
    const err = extractAgyCommandError(result);
    if (err !== null) {
      setBanner(err);
      return;
    }
    setCreatingArtifact(false);
    setSelectedArtifactPath(validated.payload.relativePath);
  };

  const handleDeleteArtifact = async (relativePath: string, sha256?: string) => {
    if (!perms.canDeleteArtifact || busy) return;
    const confirmed = await confirmAlert({
      title: m(msg`Delete artifact "${{ path: relativePath }}"?`),
      message: m(msg("This permanently removes the shared artifact from the Space.")),
      confirmTitle: m(msg("Delete artifact")),
      destructive: true,
    });
    if (!confirmed) return;
    setBusy(true);
    const result = await deleteArtifact.run({
      spaceId: space.id,
      relativePath,
      ...(sha256 ? { expectedSha256: sha256 } : {}),
    });
    setBusy(false);
    const err = extractAgyCommandError(result);
    if (err !== null) {
      setBanner(err);
      return;
    }
    if (selectedArtifactPath === relativePath) {
      setSelectedArtifactPath(null);
      setHydratedArtifactKey(null);
    }
  };

  return (
    <View layout={{ gap: 12 }}>
      <View layout={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 8 }}>
        <ActionChip label={m(msg("All Spaces"))} icon="chevron.left" onPress={props.onBack} />
        {props.onStartSwarm ? (
          <ActionChip
            label={m(msg("Start Swarm"))}
            icon="flowchart"
            tone="primary"
            onPress={() =>
              props.onStartSwarm?.({
                environmentId: props.environmentId,
                spaceId: space.id,
                spaceName: space.name,
                memberBotIds: space.memberBotIds,
              })
            }
          />
        ) : null}
      </View>

      {banner ? <InlineBanner tone="danger" message={banner} /> : null}

      <SegmentedControl
        compact
        options={[
          { value: "overview", label: m(msg("Context")) },
          { value: "members", label: m(msg`Bots (${{ count: space.memberBotIds.length }})`) },
          { value: "artifacts", label: m(msg`Artifacts (${{ count: artifacts.length }})`) },
        ]}
        selected={tab}
        onSelect={setTab}
      />

      {tab === "overview" ? (
        <SectionCard
          title={space.name}
          subtitle={formatRelativeTimestamp(space.updatedAt)}
          trailing={
            space.archivedAt !== null ? (
              <StatusPill label={m(msg("Archived"))} tone="warning" />
            ) : undefined
          }
        >
          <InlineField
            label={m(msg("Space name"))}
            valueKey={`sp-name:${hydratedKey ?? space.id}`}
            defaultValue={nameDraft}
            onChange={setNameDraft}
          />
          <InlineField
            label={m(msg("Description"))}
            valueKey={`sp-desc:${hydratedKey ?? space.id}`}
            defaultValue={descDraft}
            placeholder={m(msg("Purpose and scope of this Space"))}
            onChange={setDescDraft}
          />
          <InlineField
            label={m(msg("Shared context"))}
            valueKey={`sp-ctx:${hydratedKey ?? space.id}`}
            defaultValue={contextDraft}
            placeholder={m(
              msg("Decisions, architecture notes, and instructions shared by all member bots"),
            )}
            multiline
            onChange={setContextDraft}
          />
          <View layout={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
            <Button
              label={busy ? m(msg("Saving...")) : m(msg("Save context"))}
              tone="primary"
              compact
              disabled={busy || !perms.canUpsert}
              onPress={() => void handleSaveOverview()}
            />
            <ActionChip
              label={space.archivedAt !== null ? m(msg("Unarchive")) : m(msg("Archive"))}
              icon="archivebox"
              disabled={busy || !perms.canDelete}
              onPress={() => void handleArchiveToggle()}
            />
            <ActionChip
              label={m(msg("Delete"))}
              icon="trash"
              tone="danger"
              disabled={busy || !perms.canDelete}
              onPress={() => void handleDeleteSpace()}
            />
          </View>
        </SectionCard>
      ) : tab === "members" ? (
        <SectionCard
          title={m(msg("Member bots"))}
          subtitle={m(
            msg("Assigned bots automatically read shared context and artifacts from this Space."),
          )}
        >
          {props.availableBots.length === 0 ? (
            <Text fontSize={14} color={theme.secondary}>
              {m(msg("No active bots on this machine yet."))}
            </Text>
          ) : (
            <View layout={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
              {props.availableBots.map((bot) => {
                const assigned = space.memberBotIds.includes(bot.id);
                return (
                  <ActionChip
                    key={bot.id}
                    label={bot.name}
                    icon={assigned ? "checkmark.circle" : "plus"}
                    selected={assigned}
                    disabled={busy || !perms.canUpsert}
                    onPress={() => void handleToggleMember(bot.id)}
                  />
                );
              })}
            </View>
          )}
          {memberBots.length > 0 && props.onOpenBotDetail ? (
            <View layout={{ gap: 6, paddingTop: 6 }}>
              <Text fontSize={13} fontWeight="medium" color={theme.secondary}>
                {m(msg("Quick open member bot"))}
              </Text>
              <View layout={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
                {memberBots.map((bot) => (
                  <ActionChip
                    key={`open:${bot.id}`}
                    label={`@${bot.handle}`}
                    icon="arrow.up.right"
                    onPress={() =>
                      props.onOpenBotDetail?.({ environmentId: props.environmentId, botId: bot.id })
                    }
                  />
                ))}
              </View>
            </View>
          ) : null}
        </SectionCard>
      ) : (
        <>
          <SectionCard
            title={m(msg("Shared artifacts"))}
            subtitle={m(msg`${{ count: artifacts.length }} files in Space`)}
            trailing={
              <ActionChip
                label={m(msg("New"))}
                icon="plus"
                tone="primary"
                disabled={!perms.canWriteArtifact}
                onPress={() => {
                  setCreatingArtifact(true);
                  setSelectedArtifactPath(null);
                  setArtifactPathDraft("notes/brief.md");
                  setArtifactTitleDraft("Brief");
                  setArtifactContentDraft("");
                }}
              />
            }
          >
            {artifacts.length === 0 ? (
              <Text fontSize={14} color={theme.secondary}>
                {m(msg("No shared artifacts yet. Create one for bots and swarms to share."))}
              </Text>
            ) : (
              artifacts.map((artifact) => (
                <Pressable
                  key={artifact.id}
                  onPress={() => {
                    setCreatingArtifact(false);
                    setSelectedArtifactPath(artifact.relativePath);
                    setHydratedArtifactKey(null);
                  }}
                  layout={{
                    flexDirection: "row",
                    alignItems: "center",
                    gap: 10,
                    paddingLeft: 12,
                    paddingRight: 12,
                    paddingTop: 10,
                    paddingBottom: 10,
                    borderWidth: 1,
                  }}
                  style={{
                    background:
                      !creatingArtifact && selectedArtifactPath === artifact.relativePath
                        ? theme.splitSelection
                        : theme.card,
                    borderColor: theme.borderSubtle,
                    cornerRadius: 12,
                  }}
                >
                  <View layout={{ flex: 1, gap: 2 }}>
                    <Text fontSize={14} fontWeight="semibold" color={theme.foreground}>
                      {artifact.title}
                    </Text>
                    <Text fontSize={12} color={theme.secondary}>
                      {`${artifact.relativePath} · ${formatArtifactBytes(artifact.sizeBytes)}`}
                    </Text>
                  </View>
                  <StatusPill label={formatRelativeTimestamp(artifact.updatedAt)} />
                </Pressable>
              ))
            )}
          </SectionCard>

          {creatingArtifact || selectedArtifactPath !== null ? (
            <SectionCard
              title={creatingArtifact ? m(msg("Create artifact")) : (selectedArtifactPath ?? "")}
            >
              <InlineField
                label={m(msg("Relative path"))}
                valueKey={`art-path:${creatingArtifact ? "new" : (selectedArtifactPath ?? "")}`}
                defaultValue={artifactPathDraft}
                placeholder="notes/spec.md"
                disabled={!creatingArtifact}
                onChange={setArtifactPathDraft}
              />
              <InlineField
                label={m(msg("Title"))}
                valueKey={`art-title:${creatingArtifact ? "new" : (hydratedArtifactKey ?? "loading")}`}
                defaultValue={artifactTitleDraft}
                placeholder={m(msg("Artifact title"))}
                onChange={setArtifactTitleDraft}
              />
              <InlineField
                label={m(msg("Content"))}
                valueKey={`art-body:${creatingArtifact ? "new" : (hydratedArtifactKey ?? "loading")}`}
                defaultValue={artifactContentDraft}
                placeholder={m(msg("Markdown, JSON, or plain text"))}
                multiline
                onChange={setArtifactContentDraft}
              />
              <View layout={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
                <Button
                  label={busy ? m(msg("Saving...")) : m(msg("Save artifact"))}
                  tone="primary"
                  compact
                  disabled={busy || !perms.canWriteArtifact}
                  onPress={() => void handleSaveArtifact()}
                />
                {!creatingArtifact && selectedArtifactPath !== null ? (
                  <ActionChip
                    label={m(msg("Delete"))}
                    icon="trash"
                    tone="danger"
                    disabled={busy || !perms.canDeleteArtifact}
                    onPress={() =>
                      void handleDeleteArtifact(
                        selectedArtifactPath,
                        loadedArtifact?.artifact.sha256,
                      )
                    }
                  />
                ) : null}
                <Button
                  label={m(msg("Close"))}
                  tone="secondary"
                  compact
                  onPress={() => {
                    setCreatingArtifact(false);
                    setSelectedArtifactPath(null);
                  }}
                />
              </View>
            </SectionCard>
          ) : null}
        </>
      )}
    </View>
  );
}

/** Shared Multi-Bot Spaces screen: create/edit Spaces, assign member bots, and manage artifacts. */
export function NitroSpacesScreen(props: NitroSpacesScreenProps = {}) {
  const m = useMessages();
  const theme = useTheme();
  const routeParams = useRoute().params as SpacesRouteParams | undefined;
  const { withBotsV2 } = useAgyBotEnvironments();

  const initialEnv =
    props.environmentId ?? routeParams?.environmentId ?? withBotsV2[0]?.environmentId ?? null;
  const filterBotId = props.filterBotId ?? routeParams?.filterBotId ?? routeParams?.botId;

  const [selectedEnvId, setSelectedEnvId] = useState<EnvironmentId | null>(initialEnv);
  const activeEnvId =
    selectedEnvId !== null && withBotsV2.some((env) => env.environmentId === selectedEnvId)
      ? selectedEnvId
      : (withBotsV2[0]?.environmentId ?? null);

  const [filter, setFilter] = useState<SpacesFilter>("active");
  const [searchQuery, setSearchQuery] = useState("");
  const [selectedSpaceId, setSelectedSpaceId] = useState<SpaceId | null>(
    props.initialSpaceId ?? routeParams?.initialSpaceId ?? null,
  );
  const [creating, setCreating] = useState(false);
  const [newName, setNewName] = useState("");
  const [newDesc, setNewDesc] = useState("");
  const [newContext, setNewContext] = useState("");
  const [newMembers, setNewMembers] = useState<ReadonlyArray<BotId>>(
    filterBotId ? [filterBotId] : [],
  );
  const [busy, setBusy] = useState(false);
  const [banner, setBanner] = useState<string | null>(null);

  const acrossBots = useBotsAcross(activeEnvId !== null ? [activeEnvId] : []);
  const availableBots: ReadonlyArray<BotSummary> =
    acrossBots[0]?.result._tag === "Success"
      ? acrossBots[0].result.value.bots.filter((bot) => bot.archivedAt === null)
      : [];

  const spacesQuery = useSpaces(
    activeEnvId,
    { includeArchived: true, ...(filterBotId ? { botId: filterBotId } : {}) },
    activeEnvId !== null,
  );
  const perms = useSpacePermissions(activeEnvId);
  const upsertSpace = useUpsertSpace(activeEnvId);

  const allSpaces = spacesQuery.data?.spaces ?? [];
  const visibleSpaces = filterSpaces(allSpaces, filter, searchQuery);
  const selectedSpace = allSpaces.find((space) => space.id === selectedSpaceId) ?? null;

  const handleCreateSpace = async () => {
    if (activeEnvId === null || !perms.canUpsert || busy) return;
    const validated = buildSpaceUpsertPayload({
      name: newName,
      description: newDesc,
      sharedContext: newContext,
      memberBotIds: newMembers,
    });
    if (!validated.ok) {
      setBanner(validated.error);
      return;
    }
    setBusy(true);
    setBanner(null);
    const result = await upsertSpace.run(validated.payload);
    setBusy(false);
    if (result._tag === "Success") {
      setCreating(false);
      setNewName("");
      setNewDesc("");
      setNewContext("");
      setNewMembers(filterBotId ? [filterBotId] : []);
      setSelectedSpaceId(result.value.space.id);
      return;
    }
    setBanner(extractAgyCommandError(result));
  };

  return (
    <View layout={{ flex: 1 }} style={{ background: theme.screen }}>
      <NavigationBar
        title={{ text: selectedSpace ? selectedSpace.name : m(msg("Shared Spaces")) }}
      />
      <ScrollPage
        gap={14}
        paddingTop={12}
        paddingBottom={32}
        paddingHorizontal={16}
        background={theme.screen}
      >
        {activeEnvId === null ? (
          <EmptyCard
            icon="square.3.layers.3d"
            title={m(msg("Spaces need Bots & Swarm v2"))}
            detail={m(
              msg(
                "Connect a Swarmcode machine with v2 support to create shared multi-bot Spaces and artifacts.",
              ),
            )}
          />
        ) : selectedSpaceId !== null ? (
          <SpaceDetailPanel
            environmentId={activeEnvId}
            spaceId={selectedSpaceId}
            initialSpace={selectedSpace}
            availableBots={availableBots}
            onBack={() => setSelectedSpaceId(null)}
            onOpenBotDetail={props.onOpenBotDetail}
            onStartSwarm={props.onStartSwarm}
          />
        ) : (
          <>
            {withBotsV2.length > 1 ? (
              <HorizontalChipStrip>
                {withBotsV2.map((env) => (
                  <ActionChip
                    key={env.environmentId}
                    label={env.label}
                    selected={activeEnvId === env.environmentId}
                    onPress={() => {
                      setSelectedEnvId(env.environmentId);
                      setSelectedSpaceId(null);
                    }}
                  />
                ))}
              </HorizontalChipStrip>
            ) : null}

            <SegmentedControl
              compact
              options={[
                { value: "active", label: m(msg("Active")) },
                { value: "archived", label: m(msg("Archived")) },
                { value: "all", label: m(msg("All")) },
              ]}
              selected={filter}
              onSelect={setFilter}
            />

            <View layout={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
              <ActionChip
                label={creating ? m(msg("Hide form")) : m(msg("New Space"))}
                icon={creating ? "xmark" : "plus"}
                tone="primary"
                disabled={!perms.canUpsert}
                onPress={() => setCreating((current) => !current)}
              />
            </View>

            {banner ? <InlineBanner tone="danger" message={banner} /> : null}

            {creating ? (
              <SectionCard title={m(msg("Create Shared Space"))}>
                <InlineField
                  label={m(msg("Name"))}
                  defaultValue={newName}
                  placeholder={m(msg("e.g. Q4 Launch War Room"))}
                  onChange={setNewName}
                />
                <InlineField
                  label={m(msg("Description"))}
                  defaultValue={newDesc}
                  placeholder={m(msg("Shared goals and deliverables"))}
                  onChange={setNewDesc}
                />
                <InlineField
                  label={m(msg("Shared context"))}
                  defaultValue={newContext}
                  placeholder={m(msg("Briefing, conventions, and links shared across bots"))}
                  multiline
                  onChange={setNewContext}
                />
                {availableBots.length > 0 ? (
                  <View layout={{ gap: 6 }}>
                    <Text fontSize={13} fontWeight="medium" color={theme.secondary}>
                      {m(msg("Assign member bots"))}
                    </Text>
                    <View layout={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
                      {availableBots.map((bot) => (
                        <ActionChip
                          key={bot.id}
                          label={bot.name}
                          selected={newMembers.includes(bot.id)}
                          onPress={() => setNewMembers(toggleSpaceMemberBot(newMembers, bot.id))}
                        />
                      ))}
                    </View>
                  </View>
                ) : null}
                <Button
                  label={busy ? m(msg("Creating...")) : m(msg("Create Space"))}
                  tone="primary"
                  compact
                  disabled={busy || !perms.canUpsert}
                  onPress={() => void handleCreateSpace()}
                />
              </SectionCard>
            ) : null}

            <InlineField
              label={m(msg("Search Spaces"))}
              defaultValue={searchQuery}
              placeholder={m(msg("Filter by name, description, or context..."))}
              onChange={setSearchQuery}
            />

            {spacesQuery.isPending && allSpaces.length === 0 ? (
              <View layout={{ alignItems: "center", paddingTop: 24, paddingBottom: 24 }}>
                <ActivityIndicator />
              </View>
            ) : visibleSpaces.length === 0 ? (
              <EmptyCard
                icon="square.3.layers.3d"
                title={m(msg("No Spaces here yet"))}
                detail={m(
                  msg(
                    "Create a shared Space so specialist bots can collaborate on shared context and artifacts.",
                  ),
                )}
              />
            ) : (
              visibleSpaces.map((space) => (
                <Pressable key={space.id} onPress={() => setSelectedSpaceId(space.id)}>
                  <SectionCard
                    title={space.name}
                    subtitle={space.description || m(msg("Shared multi-bot workspace"))}
                    trailing={
                      space.archivedAt !== null ? (
                        <StatusPill label={m(msg("Archived"))} tone="warning" />
                      ) : undefined
                    }
                  >
                    <View layout={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
                      <StatusPill
                        label={m(msg`${{ count: space.memberBotIds.length }} bots`)}
                        icon="person.2"
                      />
                      <StatusPill
                        label={m(msg`${{ count: space.artifactCount }} artifacts`)}
                        icon="doc.text"
                      />
                      <StatusPill label={formatRelativeTimestamp(space.updatedAt)} icon="clock" />
                    </View>
                  </SectionCard>
                </Pressable>
              ))
            )}
          </>
        )}
      </ScrollPage>
    </View>
  );
}
