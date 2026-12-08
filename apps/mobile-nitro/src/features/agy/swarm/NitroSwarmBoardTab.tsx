// Fork: Swarm v2 live message Board tab — lossless delta stream, channel selector/create/archive,
// load older posts pagination, spill indicator, and real post composer.
import type { AgySwarmPost, AgySwarmSnapshot, EnvironmentId, ThreadId } from "@t3tools/contracts";
import { msg } from "gt-i18n";
import { useState } from "react";
import { Text, View } from "nitro-ui-renderer";

import { useMessages } from "../../../i18n/messages.ts";
import {
  useAgySwarmPermissions,
  useSwarmChannel,
  useSwarmLoadPosts,
  useSwarmPostMessage,
} from "../../../state/agySwarm.ts";
import { Button } from "../../../ui/Button.tsx";
import { useTheme } from "../../../ui/theme.ts";
import { alert, confirmAlert } from "../../../ui/uikit.ts";
import {
  SwarmBadge,
  SwarmCard,
  SwarmChip,
  SwarmEmptyState,
  SwarmField,
  SwarmSectionHeader,
} from "./NitroSwarmPrimitives.tsx";
import {
  extractSwarmCommandError,
  filterBoardPosts,
  hasOlderBoardPosts,
  mergeBoardPosts,
  oldestLoadedPostSeq,
  resolveBoardChannels,
} from "./swarm.logic.ts";

export interface NitroSwarmBoardTabProps {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly swarm: AgySwarmSnapshot;
}

export function NitroSwarmBoardTab(props: NitroSwarmBoardTabProps) {
  const theme = useTheme();
  const m = useMessages();
  const permissions = useAgySwarmPermissions(props.environmentId);
  const postCmd = useSwarmPostMessage(props.environmentId);
  const loadPostsCmd = useSwarmLoadPosts(props.environmentId);
  const channelCmd = useSwarmChannel(props.environmentId);

  const [selectedChannel, setSelectedChannel] = useState<string>("*");
  const [includeSystem, setIncludeSystem] = useState(false);
  const [olderPosts, setOlderPosts] = useState<AgySwarmPost[]>([]);
  const [serverHasMore, setServerHasMore] = useState<boolean | null>(null);
  const [loadingOlder, setLoadingOlder] = useState(false);

  const [composerText, setComposerText] = useState("");
  const [composerKey, setComposerKey] = useState(0);
  const [posting, setPosting] = useState(false);

  const [channelFormOpen, setChannelFormOpen] = useState(false);
  const [newChannelName, setNewChannelName] = useState("");
  const [newChannelTopic, setNewChannelTopic] = useState("");
  const [channelBusy, setChannelBusy] = useState(false);

  const mergedPosts = mergeBoardPosts(props.swarm.posts, olderPosts);
  const channels = resolveBoardChannels(props.swarm.channels, mergedPosts);
  const visiblePosts = filterBoardPosts(mergedPosts, selectedChannel, includeSystem);
  const canLoadOlder = hasOlderBoardPosts(props.swarm, olderPosts, serverHasMore);
  const activeChannelObj =
    selectedChannel === "*" ? null : (channels.find((ch) => ch.name === selectedChannel) ?? null);
  const postChannelTarget = selectedChannel === "*" ? "main" : selectedChannel;
  const liveMembers = props.swarm.members.filter((member) => member.state !== "killed");

  const handleLoadOlder = async () => {
    if (loadingOlder) return;
    const beforeSeq = oldestLoadedPostSeq(props.swarm, olderPosts);
    if (beforeSeq === null || beforeSeq <= 1) {
      setServerHasMore(false);
      return;
    }
    setLoadingOlder(true);
    const result = await loadPostsCmd.run({
      threadId: props.threadId,
      beforeSeq,
      limit: 50,
    });
    setLoadingOlder(false);
    const err = extractSwarmCommandError(result, m(msg("Could not load older posts.")));
    if (err) {
      alert(m(msg("Load failed")), err);
      return;
    }
    if (result._tag === "Success") {
      setOlderPosts((current) => mergeBoardPosts(result.value.posts, current));
      setServerHasMore(result.value.hasMore);
    }
  };

  const handleSendPost = async () => {
    const trimmed = composerText.trim();
    if (!permissions.canPost || posting || trimmed.length === 0) return;
    setPosting(true);
    const result = await postCmd.run({
      threadId: props.threadId,
      text: trimmed,
      channel: postChannelTarget,
    });
    setPosting(false);
    const err = extractSwarmCommandError(result, m(msg("Could not post message to board.")));
    if (err) {
      alert(m(msg("Post failed")), err);
      return;
    }
    setComposerText("");
    setComposerKey((k) => k + 1);
  };

  const handleCreateChannel = async () => {
    const name = newChannelName.trim().toLowerCase().replace(/^#/u, "");
    if (!permissions.canManageChannels || channelBusy || name.length === 0) return;
    setChannelBusy(true);
    const result = await channelCmd.run({
      threadId: props.threadId,
      op: "create",
      channel: name,
      ...(newChannelTopic.trim() ? { topic: newChannelTopic.trim() } : {}),
    });
    setChannelBusy(false);
    const err = extractSwarmCommandError(result, m(msg("Could not create channel.")));
    if (err) {
      alert(m(msg("Channel failed")), err);
      return;
    }
    setSelectedChannel(name);
    setNewChannelName("");
    setNewChannelTopic("");
    setChannelFormOpen(false);
  };

  const handleArchiveChannel = async (channelName: string) => {
    if (!permissions.canManageChannels || channelBusy || channelName === "main") return;
    const confirmed = await confirmAlert({
      title: m(msg`Archive #${{ channel: channelName }}?`),
      message: m(msg("Archived channels remain readable but no longer accept new messages.")),
      confirmTitle: m(msg("Archive")),
      destructive: true,
    });
    if (!confirmed) return;
    setChannelBusy(true);
    const result = await channelCmd.run({
      threadId: props.threadId,
      op: "archive",
      channel: channelName,
    });
    setChannelBusy(false);
    const err = extractSwarmCommandError(result, m(msg("Could not archive channel.")));
    if (err) {
      alert(m(msg("Archive failed")), err);
    }
  };

  const insertMention = (memberName: string) => {
    const prefix = composerText.length > 0 && !composerText.endsWith(" ") ? " " : "";
    setComposerText(`${composerText}${prefix}@${memberName} `);
    setComposerKey((k) => k + 1);
  };

  return (
    <View layout={{ gap: 12 }}>
      {/* Channel Selector & Controls */}
      <SwarmCard gap={10}>
        <SwarmSectionHeader
          title={m(msg("Channels"))}
          subtitle={m(
            msg`${{ count: mergedPosts.length }} posts loaded · head #${{ head: props.swarm.head }}`,
          )}
          trailing={
            <View layout={{ flexDirection: "row", gap: 6 }}>
              <SwarmChip
                label={includeSystem ? m(msg("System: On")) : m(msg("System: Off"))}
                selected={includeSystem}
                onPress={() => setIncludeSystem((v) => !v)}
              />
              {permissions.canManageChannels ? (
                <SwarmChip
                  icon={channelFormOpen ? "xmark" : "plus"}
                  selected={channelFormOpen}
                  label={m(msg("Channel"))}
                  onPress={() => setChannelFormOpen((open) => !open)}
                />
              ) : null}
            </View>
          }
        />

        <View layout={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
          <SwarmChip
            label={m(msg("All"))}
            selected={selectedChannel === "*"}
            onPress={() => setSelectedChannel("*")}
          />
          {channels.map((channel) => (
            <SwarmChip
              key={channel.name}
              label={
                channel.archived ? `#${channel.name} (${m(msg("archived"))})` : `#${channel.name}`
              }
              selected={selectedChannel === channel.name}
              tone={channel.archived ? "muted" : undefined}
              onPress={() => setSelectedChannel(channel.name)}
            />
          ))}
        </View>

        {activeChannelObj && activeChannelObj.topic ? (
          <Text fontSize={12} color={theme.secondary} numberOfLines={0}>
            {activeChannelObj.topic}
          </Text>
        ) : null}

        {activeChannelObj &&
        activeChannelObj.name !== "main" &&
        !activeChannelObj.archived &&
        permissions.canManageChannels ? (
          <SwarmChip
            icon="trash"
            tone="warning"
            label={m(msg`Archive #${{ channel: activeChannelObj.name }}`)}
            disabled={channelBusy}
            onPress={() => void handleArchiveChannel(activeChannelObj.name)}
          />
        ) : null}

        {channelFormOpen && permissions.canManageChannels ? (
          <View layout={{ gap: 8, paddingTop: 4 }}>
            <SwarmField
              label={m(msg("New channel name"))}
              value={newChannelName}
              onChangeText={setNewChannelName}
              placeholder={m(msg("e.g. qa, design, backend"))}
            />
            <SwarmField
              label={m(msg("Topic (optional)"))}
              value={newChannelTopic}
              onChangeText={setNewChannelTopic}
              placeholder={m(msg("What this channel coordinates"))}
            />
            <Button
              label={channelBusy ? m(msg("Creating…")) : m(msg("Create channel"))}
              tone="primary"
              compact
              disabled={channelBusy || newChannelName.trim().length === 0}
              onPress={() => void handleCreateChannel()}
            />
          </View>
        ) : null}
      </SwarmCard>

      {/* Post Composer */}
      {permissions.canPost && activeChannelObj?.archived !== true ? (
        <SwarmCard gap={8}>
          <Text fontSize={12} fontWeight="semibold" color={theme.secondary}>
            {m(msg`Post to #${{ channel: postChannelTarget }}`)}
          </Text>
          {liveMembers.length > 0 ? (
            <View layout={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
              <SwarmChip label="@all" tone="muted" onPress={() => insertMention("all")} />
              {liveMembers.slice(0, 8).map((member) => (
                <SwarmChip
                  key={member.name}
                  label={`@${member.name}`}
                  tone="muted"
                  onPress={() => insertMention(member.name)}
                />
              ))}
            </View>
          ) : null}
          <View key={composerKey}>
            <SwarmField
              label={m(msg("Message"))}
              value={composerText}
              onChangeText={setComposerText}
              multiline
              minHeight={68}
              placeholder={m(msg("Mention @member to wake them…"))}
            />
          </View>
          <Button
            label={posting ? m(msg("Posting…")) : m(msg("Post to board"))}
            tone="primary"
            compact
            icon="bubble.left.and.text.bubble.right"
            disabled={posting || composerText.trim().length === 0}
            onPress={() => void handleSendPost()}
          />
        </SwarmCard>
      ) : null}

      {/* Load Older Posts */}
      {canLoadOlder ? (
        <Button
          label={loadingOlder ? m(msg("Loading older posts…")) : m(msg("Load older posts"))}
          tone="secondary"
          compact
          fullWidth
          disabled={loadingOlder}
          onPress={() => void handleLoadOlder()}
        />
      ) : null}

      {/* Posts Feed */}
      {visiblePosts.length === 0 ? (
        <SwarmEmptyState
          icon="bubble.left.and.text.bubble.right"
          title={m(msg("No board posts yet"))}
          description={m(
            msg("Messages posted by the coordinator, workers, or you will stream here live."),
          )}
        />
      ) : (
        [...visiblePosts].reverse().map((post) => (
          <SwarmCard
            key={post.seq}
            tone={post.kind === "stall" ? "warning" : "default"}
            padding={12}
            gap={6}
          >
            <View
              layout={{
                flexDirection: "row",
                flexWrap: "wrap",
                alignItems: "center",
                gap: 6,
              }}
            >
              <SwarmBadge label={`#${post.seq}`} tone="muted" />
              <Text fontSize={13} fontWeight="bold" color={theme.foreground}>
                {post.from}
              </Text>
              <SwarmBadge label={`#${post.channel}`} tone="neutral" />
              {post.kind !== "post" ? (
                <SwarmBadge label={post.kind} tone={post.kind === "stall" ? "warning" : "muted"} />
              ) : null}
              {post.spillPath ? (
                <SwarmBadge icon="doc.text" label={m(msg("Spilled"))} tone="warning" />
              ) : null}
            </View>

            <Text fontSize={13} lineHeight={19} color={theme.foreground} numberOfLines={0}>
              {post.text}
            </Text>

            {post.spillPath ? (
              <Text fontSize={11} color={theme.warningForeground} numberOfLines={2}>
                {m(msg`Full content spilled to: ${{ path: post.spillPath }}`)}
              </Text>
            ) : null}

            <View
              layout={{
                flexDirection: "row",
                flexWrap: "wrap",
                alignItems: "center",
                justifyContent: "space-between",
                gap: 6,
              }}
            >
              {post.mentions.length > 0 ? (
                <Text fontSize={11} color={theme.primaryText}>
                  {post.mentions.map((mention) => `@${mention}`).join(" ")}
                </Text>
              ) : (
                <View />
              )}
              <Text fontSize={11} color={theme.muted}>
                {post.createdAt}
              </Text>
            </View>
          </SwarmCard>
        ))
      )}
    </View>
  );
}
