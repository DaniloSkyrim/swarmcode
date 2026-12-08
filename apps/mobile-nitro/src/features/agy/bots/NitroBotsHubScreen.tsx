import type { BotId, BotSummary, EnvironmentId, ThreadId } from "@t3tools/contracts";
import { msg } from "gt-i18n";
import { useState } from "react";
import { Text, View } from "nitro-ui-renderer";

import { useMessages } from "../../../i18n/messages.ts";
import {
  extractAgyCommandError,
  projectHiveBots,
  useAgyBotEnvironments,
  useBotPresenceAcross,
  useBotsAcross,
  useEnsureBotMainThread,
  useUpdateBot,
  type ProjectedHiveBot,
} from "../../../state/agyBots.ts";
import { formatNeedsYouBadge, useOpenNeedsYouCount } from "../../../state/agyNeedsYou.ts";
import { Button } from "../../../ui/Button.tsx";
import { LargeTitle } from "../../../ui/Grouped.tsx";
import { Icon } from "../../../ui/Icon.tsx";
import { Pressable } from "../../../ui/Pressable.tsx";
import { useSafeArea } from "../../../ui/safeArea.ts";
import { ScrollPage } from "../../../ui/ScrollPage.tsx";
import { useTheme } from "../../../ui/theme.ts";
import { alert } from "../../../ui/uikit.ts";
import {
  BOT_PRESENCE_DESCRIPTORS,
  budgetStatusTone,
  formatPresenceTaskPreview,
  formatRelativeTimestamp,
  summarizeBotHiveStats,
} from "./bots.logic.ts";
import {
  ActionChip,
  EmptyCard,
  HorizontalChipStrip,
  InlineBanner,
  SectionCard,
  StatusPill,
} from "./NitroBotsUi.tsx";

export interface NitroBotsHubScreenProps {
  readonly onOpenBotDetail?: (params: {
    readonly environmentId: EnvironmentId;
    readonly botId: BotId;
  }) => void;
  readonly onOpenBotEditor?: (params: {
    readonly environmentId?: EnvironmentId;
    readonly botId?: BotId;
    readonly mode?: "hatch" | "edit";
  }) => void;
  readonly onOpenNeedsYou?: (params?: { readonly environmentId?: EnvironmentId }) => void;
  readonly onOpenSpaces?: (params?: { readonly environmentId?: EnvironmentId }) => void;
  readonly onOpenThread?: (params: {
    readonly environmentId: EnvironmentId;
    readonly threadId: ThreadId;
    readonly title: string;
    readonly subtitle: string;
  }) => void;
  readonly onOpenEscalateToSwarm?: (params: {
    readonly environmentId: EnvironmentId;
    readonly botId: BotId;
    readonly sourceThreadId: ThreadId;
  }) => void;
  readonly selectedBotKey?: string | null;
}

function ArchivedBotRow(props: {
  readonly environmentId: EnvironmentId;
  readonly environmentLabel: string;
  readonly bot: BotSummary;
}) {
  const m = useMessages();
  const theme = useTheme();
  const updateBot = useUpdateBot(props.environmentId);
  const [restoring, setRestoring] = useState(false);

  const handleRestore = async () => {
    if (!updateBot.allowed || restoring) return;
    setRestoring(true);
    const result = await updateBot.run({ id: props.bot.id, archived: false });
    setRestoring(false);
    const error = extractAgyCommandError(result);
    if (error !== null) {
      alert(m(msg("Could not restore bot")), error);
    }
  };

  return (
    <View
      layout={{
        flexDirection: "row",
        alignItems: "center",
        gap: 10,
        paddingTop: 8,
        paddingBottom: 8,
      }}
    >
      <View layout={{ flex: 1, gap: 2 }}>
        <Text fontSize={15} fontWeight="medium" color={theme.foreground} numberOfLines={1}>
          {props.bot.name}
        </Text>
        <Text fontSize={12} color={theme.secondary} numberOfLines={1}>
          {`@${props.bot.handle} · ${props.environmentLabel}`}
        </Text>
      </View>
      <ActionChip
        label={restoring ? m(msg("Restoring...")) : m(msg("Restore"))}
        icon="arrow.uturn.backward"
        disabled={!updateBot.allowed || restoring}
        onPress={() => void handleRestore()}
      />
    </View>
  );
}

function HiveBotCard(props: {
  readonly entry: ProjectedHiveBot;
  readonly environmentLabel: string;
  readonly selected: boolean;
  readonly onOpenBotDetail?: NitroBotsHubScreenProps["onOpenBotDetail"];
  readonly onOpenThread?: NitroBotsHubScreenProps["onOpenThread"];
  readonly onOpenEscalateToSwarm?: NitroBotsHubScreenProps["onOpenEscalateToSwarm"];
}) {
  const m = useMessages();
  const theme = useTheme();
  const ensureThread = useEnsureBotMainThread(props.entry.environmentId);
  const [openingChat, setOpeningChat] = useState(false);
  const { bot, presence, environmentId } = props.entry;
  const descriptor = BOT_PRESENCE_DESCRIPTORS[presence.state];
  const taskPreview = formatPresenceTaskPreview(presence);
  const updatedText = formatRelativeTimestamp(presence.lastActivityAt ?? bot.updatedAt);

  const handleQuickChat = async () => {
    if (!props.onOpenThread || openingChat) return;
    if (bot.mainThreadId !== null) {
      props.onOpenThread({
        environmentId,
        threadId: bot.mainThreadId,
        title: bot.name,
        subtitle: `@${bot.handle}`,
      });
      return;
    }
    if (!ensureThread.allowed) return;
    setOpeningChat(true);
    const result = await ensureThread.run({ botId: bot.id });
    setOpeningChat(false);
    if (result._tag === "Success") {
      props.onOpenThread({
        environmentId,
        threadId: result.value.threadId,
        title: bot.name,
        subtitle: `@${bot.handle}`,
      });
      return;
    }
    const error = extractAgyCommandError(result);
    if (error !== null) alert(m(msg("Could not open bot chat")), error);
  };

  const handleQuickEscalate = async () => {
    if (!props.onOpenEscalateToSwarm || openingChat) return;
    if (bot.mainThreadId !== null) {
      props.onOpenEscalateToSwarm({
        environmentId,
        botId: bot.id,
        sourceThreadId: bot.mainThreadId,
      });
      return;
    }
    if (!ensureThread.allowed) return;
    setOpeningChat(true);
    const result = await ensureThread.run({ botId: bot.id });
    setOpeningChat(false);
    if (result._tag === "Success") {
      props.onOpenEscalateToSwarm({
        environmentId,
        botId: bot.id,
        sourceThreadId: result.value.threadId,
      });
    }
  };

  return (
    <View
      layout={{
        gap: 10,
        paddingLeft: 16,
        paddingRight: 16,
        paddingTop: 14,
        paddingBottom: 14,
        borderWidth: 1,
      }}
      style={{
        background: props.selected ? theme.splitSelection : theme.groupedCard,
        borderColor: props.selected ? theme.primary : theme.borderSubtle,
        cornerRadius: 18,
      }}
    >
      <Pressable
        onPress={() => props.onOpenBotDetail?.({ environmentId, botId: bot.id })}
        layout={{ gap: 8 }}
      >
        <View layout={{ flexDirection: "row", alignItems: "center", gap: 10 }}>
          <View
            layout={{
              width: 38,
              height: 38,
              alignItems: "center",
              justifyContent: "center",
            }}
            style={{ background: theme.subtle, cornerRadius: 12 }}
          >
            <Text fontSize={18}>
              {bot.avatar.kind === "emoji" ? bot.avatar.value : bot.name.slice(0, 1).toUpperCase()}
            </Text>
          </View>
          <View layout={{ flex: 1, gap: 2 }}>
            <View layout={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
              <Text fontSize={16} fontWeight="semibold" color={theme.foreground} numberOfLines={1}>
                {bot.name}
              </Text>
              <Text fontSize={12} color={theme.muted} numberOfLines={1}>
                {`@${bot.handle}`}
              </Text>
            </View>
            <Text fontSize={12} color={theme.secondary} numberOfLines={1}>
              {props.environmentLabel}
              {updatedText ? ` · ${updatedText}` : ""}
            </Text>
          </View>
          <StatusPill label={m(descriptor.label)} icon={descriptor.icon} tone={descriptor.tone} />
        </View>

        {taskPreview ? (
          <Text fontSize={14} color={theme.foreground} numberOfLines={2}>
            {taskPreview}
          </Text>
        ) : bot.description ? (
          <Text fontSize={13} color={theme.secondary} numberOfLines={2}>
            {bot.description}
          </Text>
        ) : null}

        <View layout={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
          {presence.activeRoutineName ? (
            <StatusPill
              label={presence.activeRoutineName}
              icon="calendar.badge.clock"
              tone="done"
            />
          ) : null}
          {presence.activeSwarmIds.length > 0 ? (
            <StatusPill
              label={m(msg`Swarm (${{ count: presence.activeSwarmIds.length }})`)}
              icon="flowchart"
              tone="merged"
            />
          ) : null}
          {presence.budgetStatus !== "ok" ? (
            <StatusPill
              label={
                presence.budgetStatus === "exceeded"
                  ? m(msg("Budget exceeded"))
                  : m(msg("Budget warning"))
              }
              icon="chart.bar.xaxis"
              tone={budgetStatusTone(presence.budgetStatus)}
            />
          ) : null}
          {presence.failoverActive ? (
            <StatusPill
              label={m(msg("Failover active"))}
              icon="arrow.left.arrow.right"
              tone="warning"
            />
          ) : null}
          {presence.paused ? (
            <StatusPill label={m(msg("Paused"))} icon="pause" tone="muted" />
          ) : null}
          {presence.pendingNeedsYouCount > 0 ? (
            <StatusPill
              label={m(msg`${{ count: presence.pendingNeedsYouCount }} needs you`)}
              icon="bell.badge"
              tone="warning"
            />
          ) : null}
        </View>
      </Pressable>

      <View layout={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
        {props.onOpenThread ? (
          <ActionChip
            label={openingChat ? m(msg("Opening...")) : m(msg("Chat"))}
            icon="bubble.left"
            tone="primary"
            disabled={openingChat || (bot.mainThreadId === null && !ensureThread.allowed)}
            onPress={() => void handleQuickChat()}
          />
        ) : null}
        {props.onOpenBotDetail ? (
          <ActionChip
            label={m(msg("Inspect"))}
            icon="slider.horizontal.3"
            onPress={() => props.onOpenBotDetail?.({ environmentId, botId: bot.id })}
          />
        ) : null}
        {props.onOpenEscalateToSwarm ? (
          <ActionChip
            label={m(msg("Escalate"))}
            icon="flowchart"
            disabled={openingChat || (bot.mainThreadId === null && !ensureThread.allowed)}
            onPress={() => void handleQuickEscalate()}
          />
        ) : null}
      </View>
    </View>
  );
}

/** Root screen for the Nitro `"bots"` tab: Hive roster, Needs You badge, Spaces, and Hatch CTA. */
export function NitroBotsHubScreen(props: NitroBotsHubScreenProps = {}) {
  const m = useMessages();
  const theme = useTheme();
  const insets = useSafeArea("top");
  const { withBots, withBotsV2 } = useAgyBotEnvironments();
  const [selectedEnvId, setSelectedEnvId] = useState<EnvironmentId | "all">("all");
  const [showArchived, setShowArchived] = useState(false);

  const envIds =
    selectedEnvId === "all" ? withBots.map((entry) => entry.environmentId) : [selectedEnvId];
  const acrossBots = useBotsAcross(envIds);
  const presenceByEnvironment = useBotPresenceAcross(envIds);
  const openNeedsYouCount = useOpenNeedsYouCount(envIds);
  const needsYouBadge = formatNeedsYouBadge(openNeedsYouCount);

  const labelByEnv = new Map(withBots.map((entry) => [entry.environmentId, entry.label]));
  const activeBots = projectHiveBots({
    across: acrossBots,
    presenceByEnvironment,
    includeArchived: false,
  });
  const archivedEntries = acrossBots.flatMap((entry) =>
    entry.result._tag === "Success"
      ? entry.result.value.bots
          .filter((bot) => bot.archivedAt !== null)
          .map((bot) => ({ environmentId: entry.environmentId, bot }))
      : [],
  );
  const stats = summarizeBotHiveStats(activeBots);
  const targetEnvId =
    selectedEnvId !== "all"
      ? selectedEnvId
      : (withBotsV2[0]?.environmentId ?? withBots[0]?.environmentId);

  return (
    <ScrollPage gap={14} paddingBottom={28} background={theme.screen}>
      <LargeTitle title={m(msg("Bots Hive"))} topInset={insets.top} />

      <HorizontalChipStrip>
        <ActionChip
          label={m(msg("Needs You"))}
          icon="bell.badge"
          {...(needsYouBadge !== undefined ? { badge: needsYouBadge } : {})}
          tone={openNeedsYouCount > 0 ? "primary" : "default"}
          onPress={() =>
            props.onOpenNeedsYou?.(
              targetEnvId !== undefined ? { environmentId: targetEnvId } : undefined,
            )
          }
        />
        <ActionChip
          label={m(msg("Spaces"))}
          icon="square.3.layers.3d"
          onPress={() =>
            props.onOpenSpaces?.(
              targetEnvId !== undefined ? { environmentId: targetEnvId } : undefined,
            )
          }
        />
        <ActionChip
          label={m(msg("Hatch Bot"))}
          icon="plus"
          tone="primary"
          disabled={targetEnvId === undefined}
          onPress={() =>
            props.onOpenBotEditor?.({
              ...(targetEnvId !== undefined ? { environmentId: targetEnvId } : {}),
              mode: "hatch",
            })
          }
        />
      </HorizontalChipStrip>

      {withBots.length > 1 ? (
        <HorizontalChipStrip>
          <ActionChip
            label={m(msg("All machines"))}
            selected={selectedEnvId === "all"}
            onPress={() => setSelectedEnvId("all")}
          />
          {withBots.map((env) => (
            <ActionChip
              key={env.environmentId}
              label={env.label}
              selected={selectedEnvId === env.environmentId}
              onPress={() => setSelectedEnvId(env.environmentId)}
            />
          ))}
        </HorizontalChipStrip>
      ) : null}

      <View layout={{ paddingLeft: 16, paddingRight: 16, gap: 12 }}>
        {withBots.length === 0 ? (
          <EmptyCard
            icon="server.rack"
            title={m(msg("No bots-capable machine connected"))}
            detail={m(
              msg(
                "Connect a Swarmcode machine with persistent Bots enabled to hatch bots, track live presence, and coordinate Spaces.",
              ),
            )}
          />
        ) : (
          <>
            {withBotsV2.length === 0 ? (
              <InlineBanner
                tone="warning"
                message={m(
                  msg(
                    "Connected machines support basic Bots. Update Swarmcode on your host for live 6-state presence, Needs You inbox, and Spaces.",
                  ),
                )}
              />
            ) : null}

            <View layout={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
              <StatusPill
                label={m(msg`${{ count: stats.active }} active`)}
                icon="bolt.circle"
                tone={stats.active > 0 ? "working" : "muted"}
              />
              <StatusPill
                label={m(msg`${{ count: stats.needsAttention }} waiting`)}
                icon="bell.badge"
                tone={stats.needsAttention > 0 ? "warning" : "muted"}
              />
              <StatusPill
                label={m(msg`${{ count: stats.idle }} idle`)}
                icon="circle.dashed"
                tone="muted"
              />
            </View>

            {activeBots.length === 0 ? (
              <EmptyCard
                icon="atom"
                title={m(msg("Your hive is ready"))}
                detail={m(
                  msg(
                    "Hatch a specialist bot from a curated archetype or build a custom profile with fallback models, budgets, and triggers.",
                  ),
                )}
                action={
                  <Button
                    label={m(msg("Hatch your first bot"))}
                    tone="primary"
                    icon="plus"
                    onPress={() =>
                      props.onOpenBotEditor?.({
                        ...(targetEnvId !== undefined ? { environmentId: targetEnvId } : {}),
                        mode: "hatch",
                      })
                    }
                  />
                }
              />
            ) : (
              activeBots.map((entry) => (
                <HiveBotCard
                  key={entry.key}
                  entry={entry}
                  environmentLabel={
                    labelByEnv.get(entry.environmentId) ?? String(entry.environmentId)
                  }
                  selected={props.selectedBotKey === entry.key}
                  onOpenBotDetail={props.onOpenBotDetail}
                  onOpenThread={props.onOpenThread}
                  onOpenEscalateToSwarm={props.onOpenEscalateToSwarm}
                />
              ))
            )}

            {archivedEntries.length > 0 ? (
              <SectionCard
                title={m(msg`Archived bots (${{ count: archivedEntries.length }})`)}
                trailing={
                  <Pressable onPress={() => setShowArchived((current) => !current)}>
                    <Icon
                      name={showArchived ? "chevron.up" : "chevron.down"}
                      size={16}
                      color={theme.secondary}
                    />
                  </Pressable>
                }
              >
                {showArchived
                  ? archivedEntries.map((entry) => (
                      <ArchivedBotRow
                        key={`${entry.environmentId}:${entry.bot.id}`}
                        environmentId={entry.environmentId}
                        environmentLabel={
                          labelByEnv.get(entry.environmentId) ?? String(entry.environmentId)
                        }
                        bot={entry.bot}
                      />
                    ))
                  : null}
              </SectionCard>
            ) : null}
          </>
        )}
      </View>
    </ScrollPage>
  );
}
