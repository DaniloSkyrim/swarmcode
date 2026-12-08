import type { BotId, EnvironmentId, ThreadId } from "@t3tools/contracts";
import { msg } from "gt-i18n";
import { useState } from "react";
import { useRoute } from "nitro-ui-navigation";
import { Text, View } from "nitro-ui-renderer";

import { useMessages } from "../../../i18n/messages.ts";
import {
  extractAgyCommandError,
  resolveUnifiedBotPresence,
  useBotDetail,
  useBotPresence,
  useBotProfileV2,
  useBotRunControl,
  useEnsureBotMainThread,
  useEscalateBotToSwarm,
  useHasAgyBotsV2Capability,
} from "../../../state/agyBots.ts";
import { ActivityIndicator } from "../../../ui/ActivityIndicator.tsx";
import { NavigationBar } from "../../../ui/NavigationBar.tsx";
import { ScrollPage } from "../../../ui/ScrollPage.tsx";
import { SegmentedControl } from "../../../ui/SegmentedControl.tsx";
import { useTheme } from "../../../ui/theme.ts";
import { alert, prompt } from "../../../ui/uikit.ts";
import {
  BOT_PRESENCE_DESCRIPTORS,
  formatBudgetSummaryLine,
  formatPresenceTaskPreview,
} from "./bots.logic.ts";
import { NitroBotAppsSpacesSection } from "./NitroBotAppsSpacesSection.tsx";
import { NitroBotMemorySection } from "./NitroBotMemorySection.tsx";
import { NitroBotPlaybooksSection } from "./NitroBotPlaybooksSection.tsx";
import { ActionChip, EmptyCard, InlineBanner, SectionCard, StatusPill } from "./NitroBotsUi.tsx";
import { NitroBotTriggersAuditSection } from "./NitroBotTriggersAuditSection.tsx";

export type NitroBotDetailSection = "memory" | "playbooks" | "triggers" | "apps";

export interface NitroBotDetailScreenProps {
  readonly environmentId?: EnvironmentId;
  readonly botId?: BotId;
  readonly initialSection?: NitroBotDetailSection;
  readonly onOpenThread?: (params: {
    readonly environmentId: EnvironmentId;
    readonly threadId: ThreadId;
    readonly title: string;
    readonly subtitle: string;
  }) => void;
  readonly onOpenBotEditor?: (params: {
    readonly environmentId: EnvironmentId;
    readonly botId: BotId;
  }) => void;
  readonly onOpenEscalateToSwarm?: (params: {
    readonly environmentId: EnvironmentId;
    readonly botId: BotId;
    readonly sourceThreadId: ThreadId;
  }) => void;
  readonly onOpenSpaces?: (params: {
    readonly environmentId: EnvironmentId;
    readonly botId?: BotId;
  }) => void;
  readonly onOpenSwarm?: (params: {
    readonly environmentId: EnvironmentId;
    readonly threadId: ThreadId;
  }) => void;
}

type DetailRouteParams = {
  readonly environmentId?: EnvironmentId;
  readonly botId?: BotId;
  readonly initialSection?: NitroBotDetailSection;
};

/** Full Bot Detail screen: presence + run controls + Escalate to Swarm + 4 segmented sections. */
export function NitroBotDetailScreen(props: NitroBotDetailScreenProps = {}) {
  const m = useMessages();
  const theme = useTheme();
  const routeParams = useRoute().params as DetailRouteParams | undefined;
  const environmentId = props.environmentId ?? routeParams?.environmentId ?? null;
  const botId = props.botId ?? routeParams?.botId ?? null;

  const [section, setSection] = useState<NitroBotDetailSection>(
    props.initialSection ?? routeParams?.initialSection ?? "memory",
  );
  const [busyAction, setBusyAction] = useState<string | null>(null);
  const [banner, setBanner] = useState<string | null>(null);

  const hasV2 = useHasAgyBotsV2Capability(environmentId);
  const detailQuery = useBotDetail(environmentId, botId);
  const serverPresence = useBotPresence(environmentId, botId);
  const profileQuery = useBotProfileV2(environmentId, botId);
  const ensureThread = useEnsureBotMainThread(environmentId);
  const runControl = useBotRunControl(environmentId);
  const escalateCmd = useEscalateBotToSwarm(environmentId);

  const bot = detailQuery.data?.bot ?? null;
  const presence =
    botId !== null
      ? resolveUnifiedBotPresence({
          botId,
          serverPresence,
          fallbackUpdatedAt: bot?.updatedAt ?? new Date(0).toISOString(),
        })
      : null;

  const ensureMainThreadId = async (): Promise<ThreadId | null> => {
    if (bot === null) return null;
    if (bot.mainThreadId !== null) return bot.mainThreadId;
    if (!ensureThread.allowed) {
      setBanner(m(msg("Permission denied to open this bot's chat thread.")));
      return null;
    }
    const result = await ensureThread.run({ botId: bot.id });
    if (result._tag === "Success") return result.value.threadId;
    setBanner(extractAgyCommandError(result));
    return null;
  };

  const handleOpenChat = async () => {
    if (environmentId === null || bot === null || busyAction !== null) return;
    setBusyAction("chat");
    setBanner(null);
    const threadId = await ensureMainThreadId();
    setBusyAction(null);
    if (threadId !== null) {
      props.onOpenThread?.({
        environmentId,
        threadId,
        title: bot.name,
        subtitle: `@${bot.handle}`,
      });
    }
  };

  const handleRunControl = async (action: "pause" | "resume" | "redirect") => {
    if (bot === null || !runControl.allowed || busyAction !== null) return;
    let instruction: string | undefined;
    if (action === "redirect") {
      const entered = await prompt({
        title: m(msg`Redirect ${{ name: bot.name }}`),
        initialValue: "",
        confirmText: m(msg("Send redirect")),
      });
      if (entered === undefined || entered.trim().length === 0) return;
      instruction = entered.trim();
    }
    setBusyAction(action);
    setBanner(null);
    const result = await runControl.run({
      botId: bot.id,
      action,
      ...(instruction !== undefined ? { instruction } : {}),
      ...(presence?.activeThreadId ? { threadId: presence.activeThreadId } : {}),
    });
    setBusyAction(null);
    const err = extractAgyCommandError(result);
    if (err !== null) setBanner(err);
  };

  const handleEscalateToSwarm = async () => {
    if (environmentId === null || bot === null || busyAction !== null) return;
    setBusyAction("escalate");
    setBanner(null);
    const sourceThreadId = presence?.activeThreadId ?? (await ensureMainThreadId());
    if (sourceThreadId === null) {
      setBusyAction(null);
      return;
    }
    if (props.onOpenEscalateToSwarm) {
      setBusyAction(null);
      props.onOpenEscalateToSwarm({ environmentId, botId: bot.id, sourceThreadId });
      return;
    }
    if (!escalateCmd.allowed) {
      setBusyAction(null);
      setBanner(m(msg("Escalating to a swarm requires Bots v2 support and operator permissions.")));
      return;
    }
    const goal = await prompt({
      title: m(msg`Escalate ${{ name: bot.name }} to Swarm`),
      initialValue: "",
      confirmText: m(msg("Launch Swarm")),
    });
    if (goal === undefined) {
      setBusyAction(null);
      return;
    }
    const trimmedGoal = goal.trim();
    const result = await escalateCmd.run({
      botId: bot.id,
      sourceThreadId,
      ...(trimmedGoal.length > 0 ? { goal: trimmedGoal } : {}),
      inheritMemory: true,
    });
    setBusyAction(null);
    if (result._tag === "Success") {
      if (props.onOpenSwarm) {
        props.onOpenSwarm({ environmentId, threadId: result.value.coordinatorThreadId });
      } else if (props.onOpenThread) {
        props.onOpenThread({
          environmentId,
          threadId: result.value.coordinatorThreadId,
          title: result.value.title,
          subtitle: m(msg("Escalated Swarm")),
        });
      } else {
        alert(m(msg("Swarm launched")), m(msg`Created swarm "${{ title: result.value.title }}".`));
      }
      return;
    }
    setBanner(extractAgyCommandError(result));
  };

  const descriptor = presence ? BOT_PRESENCE_DESCRIPTORS[presence.state] : null;
  const taskPreview = presence ? formatPresenceTaskPreview(presence) : null;
  const budgetSummary = formatBudgetSummaryLine(
    profileQuery.data?.profile ?? null,
    profileQuery.data?.usage ?? null,
  );

  return (
    <View layout={{ flex: 1 }} style={{ background: theme.screen }}>
      <NavigationBar title={{ text: bot?.name ?? m(msg("Bot")) }} />
      <ScrollPage
        gap={14}
        paddingTop={12}
        paddingBottom={32}
        paddingHorizontal={16}
        background={theme.screen}
      >
        {environmentId === null || botId === null ? (
          <EmptyCard
            icon="exclamationmark.circle"
            title={m(msg("Bot not specified"))}
            detail={m(
              msg(
                "Select a bot from the Bots Hive to inspect its memory, playbooks, and triggers.",
              ),
            )}
          />
        ) : detailQuery.isPending && bot === null ? (
          <View layout={{ alignItems: "center", paddingTop: 32, paddingBottom: 32 }}>
            <ActivityIndicator />
          </View>
        ) : bot === null ? (
          <EmptyCard
            icon="exclamationmark.triangle"
            title={m(msg("Could not load bot"))}
            detail={
              detailQuery.error ??
              m(msg("This bot may have been deleted or the machine is offline."))
            }
          />
        ) : (
          <>
            {banner ? <InlineBanner tone="danger" message={banner} /> : null}

            <SectionCard
              title={bot.name}
              subtitle={`@${bot.handle}${bot.title ? ` · ${bot.title}` : ""}`}
              trailing={
                descriptor ? (
                  <StatusPill
                    label={m(descriptor.label)}
                    icon={descriptor.icon}
                    tone={descriptor.tone}
                  />
                ) : undefined
              }
            >
              {taskPreview ? (
                <Text fontSize={14} color={theme.foreground} numberOfLines={3}>
                  {taskPreview}
                </Text>
              ) : bot.description ? (
                <Text fontSize={13} color={theme.secondary} numberOfLines={3}>
                  {bot.description}
                </Text>
              ) : null}

              <View layout={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
                {presence?.activeModelLabel ? (
                  <StatusPill label={presence.activeModelLabel} icon="cpu" />
                ) : null}
                {presence?.failoverActive ? (
                  <StatusPill
                    label={m(msg("Failover active"))}
                    icon="arrow.left.arrow.right"
                    tone="warning"
                  />
                ) : null}
                {hasV2 ? (
                  <StatusPill
                    label={budgetSummary.headline}
                    icon="chart.bar.xaxis"
                    tone={budgetSummary.tone}
                  />
                ) : null}
              </View>

              <View layout={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
                <ActionChip
                  label={busyAction === "chat" ? m(msg("Opening...")) : m(msg("Chat"))}
                  icon="bubble.left"
                  tone="primary"
                  disabled={
                    busyAction !== null || (!props.onOpenThread && bot.mainThreadId === null)
                  }
                  onPress={() => void handleOpenChat()}
                />
                {hasV2 ? (
                  <>
                    <ActionChip
                      label={presence?.paused ? m(msg("Resume")) : m(msg("Pause"))}
                      icon={presence?.paused ? "play.fill" : "pause"}
                      disabled={busyAction !== null || !runControl.allowed}
                      onPress={() => void handleRunControl(presence?.paused ? "resume" : "pause")}
                    />
                    <ActionChip
                      label={m(msg("Redirect"))}
                      icon="arrow.turn.left.up"
                      disabled={busyAction !== null || !runControl.allowed}
                      onPress={() => void handleRunControl("redirect")}
                    />
                  </>
                ) : null}
                {props.onOpenBotEditor ? (
                  <ActionChip
                    label={m(msg("Edit"))}
                    icon="pencil"
                    onPress={() => props.onOpenBotEditor?.({ environmentId, botId: bot.id })}
                  />
                ) : null}
                <ActionChip
                  label={
                    busyAction === "escalate"
                      ? m(msg("Escalating..."))
                      : m(msg("Escalate to Swarm"))
                  }
                  icon="flowchart"
                  disabled={
                    busyAction !== null || (!props.onOpenEscalateToSwarm && !escalateCmd.allowed)
                  }
                  onPress={() => void handleEscalateToSwarm()}
                />
              </View>
            </SectionCard>

            <SegmentedControl
              options={[
                { value: "memory", label: m(msg("Memory")) },
                { value: "playbooks", label: m(msg("Playbooks")) },
                { value: "triggers", label: m(msg("Triggers")) },
                { value: "apps", label: m(msg("Apps")) },
              ]}
              selected={section}
              onSelect={setSection}
            />

            {section === "memory" ? (
              <NitroBotMemorySection environmentId={environmentId} botId={bot.id} />
            ) : section === "playbooks" ? (
              <NitroBotPlaybooksSection environmentId={environmentId} botId={bot.id} />
            ) : section === "triggers" ? (
              <NitroBotTriggersAuditSection
                environmentId={environmentId}
                botId={bot.id}
                onOpenThread={props.onOpenThread}
              />
            ) : (
              <NitroBotAppsSpacesSection
                environmentId={environmentId}
                botId={bot.id}
                bot={bot}
                onOpenSpaces={props.onOpenSpaces}
              />
            )}
          </>
        )}
      </ScrollPage>
    </View>
  );
}
