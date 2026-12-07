// Fork: the Swarm Bot tab. What the bots wait on gathers at the top; the 6-state live hive follows.
import { useAtomValue } from "@effect/atom-react";
import type { BotSummary, EnvironmentId } from "@t3tools/contracts";
import { useNavigation } from "@react-navigation/native";
import { part, plural, useGT, useMessages } from "gt-react-native";
import { use, useState } from "react";
import { Platform, Pressable, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { AppBar } from "../../components/ui/AppBar";
import { AppText as Text } from "../../components/ui/AppText";
import { EmptyState } from "../../components/ui/EmptyState";
import { ScreenContent } from "../../components/ui/ScreenContent";
import { NativeScrollView as ScrollView } from "../../native/NativeScrollViewMarker";
import { NativeWorkspaceTabActivityContext } from "../../native/v5-workspace-context";
import { useThreadShells } from "../../state/entities";
import { formatEnvironmentQueryError } from "../../state/query";
import {
  agyBotsV2Environment,
  hasAgyBotsV2Capability,
  swarmBotEnvironment,
  useArchivedBots,
  useBotsAcross,
  useCanHatchBotArchetype,
  useCanUpdateBotProfileV2,
  useMobileBotPresenceMap,
  useSwarmBotEnvironments,
  useWaitingAcross,
} from "../../state/swarmBot";
import { useAtomCommand } from "../../state/use-atom-command";
import { NAVIGATION_TAB_LABELS } from "../layout/workspace/navigation-tab-order";
import { useOpenLinkedThread } from "../threads/useOpenLinkedThread";
import { BotCell } from "./BotCell";
import { SwarmBotButton } from "./SwarmBotButton";
import { WaitingForYou } from "./WaitingForYou";
import { settleSwarmBotCommand } from "./swarm-bot-commands";
import {
  BOT_BUDGET_STATUS_LABELS,
  BOT_PRESENCE_STATE_LABELS,
  botPresencePreviewLine,
  botPresenceStatusLine,
  sortHiveBots,
  summarizePresenceCounts,
  withUnifiedBotPresence,
  type AgyBotPresenceCounts,
  type MobileBotWithPresence,
} from "./swarm-bot-logic";
import {
  swarmBotBudgetColor,
  swarmBotPresenceColor,
  useSwarmBotPalette,
} from "./swarm-bot-palette";

export function BotsHiveRouteScreen() {
  return <SwarmBotScreen showBackButton />;
}

export function SwarmBotScreen(props: { readonly showBackButton?: boolean } = {}) {
  const m = useMessages();
  const palette = useSwarmBotPalette();
  const navigation = useNavigation();
  // The workspace can ask a tab for its header alone, as Usage does.
  const headerOnly = use(NativeWorkspaceTabActivityContext)?.headerOnly === true;
  return (
    <View
      collapsable={false}
      className="flex-1 android:bg-header"
      style={Platform.OS === "android" ? undefined : { backgroundColor: palette.ground }}
    >
      <AppBar
        title={m(NAVIGATION_TAB_LABELS.bots)}
        {...(props.showBackButton ? { onBack: () => navigation.goBack() } : {})}
        hideBottomBorder
      />
      {headerOnly ? null : (
        <ScreenContent backgroundColor={palette.ground}>
          <SwarmBotHive />
        </ScreenContent>
      )}
    </View>
  );
}

function SwarmBotHive() {
  const gt = useGT();
  const m = useMessages();
  const palette = useSwarmBotPalette();
  const insets = useSafeAreaInsets();
  const navigation = useNavigation();
  const openThread = useOpenLinkedThread();
  const { isReady, connected, withBots, withBotsV2 } = useSwarmBotEnvironments();
  const across = useBotsAcross(withBots);
  const presenceByEnv = useMobileBotPresenceMap(withBots);
  const shells = useThreadShells();
  const legacyOnlyEnvs = withBots.filter((environment) => !hasAgyBotsV2Capability(environment));
  const waiting = useWaitingAcross(legacyOnlyEnvs);
  const [showArchived, setShowArchived] = useState(false);

  if (isReady && connected.length === 0) {
    return (
      <View className="flex-1" style={{ backgroundColor: palette.ground }}>
        <EmptyState
          variant="plain"
          title={gt`No environment connected`}
          detail={gt`Connect your computer to Swarmcode to meet its bots.`}
        />
      </View>
    );
  }
  if (connected.length > 0 && withBots.length === 0) {
    return (
      <View className="flex-1" style={{ backgroundColor: palette.ground }}>
        <EmptyState
          variant="plain"
          title={gt`Bots need a newer Swarmcode`}
          detail={gt`Update Swarmcode on your computer, then come back to see its bots here.`}
        />
      </View>
    );
  }

  const sections = withBots.map((environment) => {
    const result = across.find(
      (entry) => entry.environmentId === environment.environmentId,
    )?.result;
    const activeBots =
      result?._tag === "Success"
        ? sortHiveBots(
            withUnifiedBotPresence(
              result.value.bots
                .filter((bot) => bot.archivedAt === null)
                .map((bot) => ({
                  ...bot,
                  environmentId: environment.environmentId,
                })),
              {
                serverPresenceByBotId: presenceByEnv.get(environment.environmentId),
                threads: shells,
              },
            ),
          )
        : null;
    return {
      environment,
      hasV2: hasAgyBotsV2Capability(environment),
      bots: activeBots,
      error: result?._tag === "Failure" ? formatEnvironmentQueryError(result.cause, m) : null,
    };
  });

  const allActiveBots = sections.flatMap((section) => section.bots ?? []);
  const presenceCounts = summarizePresenceCounts(allActiveBots);
  const total = allActiveBots.length;
  const settled = sections.every((section) => section.bots !== null || section.error !== null);
  const labelled = withBots.length > 1;
  const createIn = withBots[0]?.environmentId ?? null;
  const createInHasV2 = withBots[0] ? hasAgyBotsV2Capability(withBots[0]) : false;

  const openBot = (environmentId: EnvironmentId, bot: BotSummary) =>
    navigation.navigate("SwarmBot", { environmentId, botId: bot.id });
  const newBot = (environmentId: EnvironmentId) =>
    navigation.navigate("SwarmBotEditor", { environmentId });

  return (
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
          Platform.OS === "android" ? Math.max(insets.bottom, 18) + 18 : insets.bottom + 96,
        gap: 20,
      }}
    >
      <WaitingForYou
        environments={withBots}
        hasV2Environments={withBotsV2.length > 0}
        requests={waiting}
        onOpenNeedsYouThread={(environmentId, threadId) =>
          openThread({
            environmentId: String(environmentId),
            threadId: String(threadId),
          })
        }
        onOpen={(request) =>
          openThread({
            environmentId: String(request.threadEnvironmentId),
            threadId: String(request.threadId),
          })
        }
      />
      {presenceCounts.total > 0 ? <HivePresenceSummaryStrip counts={presenceCounts} /> : null}
      {settled &&
      total === 0 &&
      !showArchived &&
      sections.every((section) => section.error === null) ? (
        <View style={{ gap: 16, paddingTop: 24, alignItems: "center" }}>
          <View style={{ flexDirection: "row" }}>
            {(
              [
                { color: "success", archetype: "alchemist" },
                { color: "warning", archetype: "worker" },
                { color: "info", archetype: "scout" },
              ] as const
            ).map((entry, index) => (
              <View key={entry.archetype} style={{ marginLeft: index === 0 ? 0 : -10 }}>
                <BotCell
                  avatar={{ kind: "icon", value: "bot", color: entry.color }}
                  bee={{ archetype: entry.archetype }}
                  size={44}
                  ringed
                />
              </View>
            ))}
          </View>
          <Text className="text-center font-t3-bold text-xl" style={{ color: palette.ink }}>
            {gt`Your hive is empty`}
          </Text>
          <Text
            className="text-center text-sm leading-normal"
            style={{ color: palette.inkMuted, maxWidth: 300 }}
          >
            {gt`A bot keeps a role, a memory and its own threads. Give it work from here and it answers in Swarmcode's threads.`}
          </Text>
          {createIn === null ? null : (
            <EmptyHiveCreateActions
              environmentId={createIn}
              hasV2={createInHasV2}
              onCreate={() => newBot(createIn)}
              onStartWithHatch={() =>
                navigation.navigate("SwarmBotEditor", { environmentId: createIn, hatch: true })
              }
            />
          )}
        </View>
      ) : (
        sections.map((section) => (
          <View key={section.environment.environmentId} style={{ gap: 8 }}>
            <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
              <Text
                className="min-w-0 flex-1 font-t3-bold text-lg"
                style={{ color: palette.ink }}
                numberOfLines={1}
              >
                {labelled ? section.environment.label : gt`Your bots`}
              </Text>
              <EnvironmentNewBotButton
                environmentId={section.environment.environmentId}
                hasV2={section.hasV2}
                onPress={() => newBot(section.environment.environmentId)}
              />
            </View>
            {section.error === null ? null : (
              <Text className="text-sm" style={{ color: palette.nectar }}>
                {section.error}
              </Text>
            )}
            {section.bots?.map((bot) => (
              <EnvironmentBotRow
                key={bot.id}
                environmentId={section.environment.environmentId}
                hasV2={section.hasV2}
                bot={bot}
                statusLine={botPresenceStatusLine(bot, m)}
                onPress={() => openBot(section.environment.environmentId, bot)}
              />
            ))}
            {showArchived ? (
              <ArchivedBots
                environmentId={section.environment.environmentId}
                onOpen={(bot) => openBot(section.environment.environmentId, bot)}
              />
            ) : null}
          </View>
        ))
      )}
      {settled ? (
        <SwarmBotButton
          tone="quiet"
          label={showArchived ? gt`Hide archived bots` : gt`Show archived bots`}
          onPress={() => setShowArchived(!showArchived)}
        />
      ) : null}
    </ScrollView>
  );
}

function HivePresenceSummaryStrip(props: { readonly counts: AgyBotPresenceCounts }) {
  const gt = useGT();
  const palette = useSwarmBotPalette();
  const { counts } = props;
  const pills: Array<{ readonly key: string; readonly label: string; readonly color: string }> = [
    {
      key: "active",
      label: gt`${{ count: counts.active }} active`,
      color: counts.active > 0 ? palette.wing : palette.inkMuted,
    },
  ];
  if (counts.attention > 0) {
    pills.unshift({
      key: "attention",
      label: gt`${{ count: counts.attention }} need attention`,
      color: counts.byState.blocked > 0 ? palette.nectar : palette.honeyInk,
    });
  }
  if (counts.paused > 0) {
    pills.push({
      key: "paused",
      label: gt`${{ count: counts.paused }} paused`,
      color: palette.inkMuted,
    });
  }
  pills.push({
    key: "total",
    label: gt`${plural({ count: counts.total }, { one: part`${{ count: counts.total }} bot`, other: part`${{ count: counts.total }} bots` })}`,
    color: palette.inkMuted,
  });

  return (
    <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
      {pills.map((pill) => (
        <View
          key={pill.key}
          style={{
            flexDirection: "row",
            alignItems: "center",
            gap: 5,
            paddingHorizontal: 10,
            paddingVertical: 5,
            borderRadius: 999,
            borderWidth: 1,
            borderColor: palette.wax,
            backgroundColor: palette.cell,
          }}
        >
          <View
            style={{
              width: 6,
              height: 6,
              borderRadius: 3,
              backgroundColor: pill.color,
            }}
          />
          <Text className="font-t3-medium text-xs" style={{ color: pill.color }}>
            {pill.label}
          </Text>
        </View>
      ))}
    </View>
  );
}

function EmptyHiveCreateActions(props: {
  readonly environmentId: EnvironmentId;
  readonly hasV2: boolean;
  readonly onCreate: () => void;
  readonly onStartWithHatch: () => void;
}) {
  const gt = useGT();
  const canCreate = useAtomValue(swarmBotEnvironment.create.permissionAtom(props.environmentId));
  const canHatchArchetype = useCanHatchBotArchetype(props.environmentId);
  if (!canCreate && !canHatchArchetype) return null;
  return (
    <View style={{ gap: 10, alignSelf: "stretch" }}>
      <SwarmBotButton
        label={props.hasV2 && canHatchArchetype ? gt`Hatch from archetype` : gt`Create a bot`}
        onPress={props.onCreate}
      />
      {canCreate ? (
        <SwarmBotButton
          tone="quiet"
          label={gt`Start with Hatch, the bot that designs bots`}
          onPress={props.onStartWithHatch}
        />
      ) : null}
    </View>
  );
}

function EnvironmentNewBotButton(props: {
  readonly environmentId: EnvironmentId;
  readonly hasV2: boolean;
  readonly onPress: () => void;
}) {
  const gt = useGT();
  const palette = useSwarmBotPalette();
  const canCreate = useAtomValue(swarmBotEnvironment.create.permissionAtom(props.environmentId));
  const canHatchArchetype = useCanHatchBotArchetype(props.environmentId);
  if (!canCreate && !canHatchArchetype) return null;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={props.hasV2 ? gt`Hatch or create a bot` : gt`Create a bot`}
      hitSlop={8}
      onPress={props.onPress}
      style={({ pressed }) => ({
        paddingHorizontal: 12,
        paddingVertical: 6,
        borderRadius: 999,
        backgroundColor: palette.honey,
        opacity: pressed ? 0.75 : 1,
      })}
    >
      <Text className="font-t3-bold text-sm" style={{ color: palette.onHoney }}>
        {props.hasV2 ? gt`Hatch / New` : gt`New bot`}
      </Text>
    </Pressable>
  );
}

function ArchivedBots(props: {
  readonly environmentId: EnvironmentId;
  readonly onOpen: (bot: BotSummary) => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const palette = useSwarmBotPalette();
  const archived = withUnifiedBotPresence(
    useArchivedBots(props.environmentId).map((bot) => ({
      ...bot,
      environmentId: props.environmentId,
    })),
    { threads: [] },
  );
  if (archived.length === 0) {
    return (
      <Text className="py-2 text-sm" style={{ color: palette.inkMuted }}>
        {gt`No archived bots.`}
      </Text>
    );
  }
  return archived.map((bot) => (
    <BotRow
      key={bot.id}
      bot={bot}
      statusLine={botPresenceStatusLine(bot, m)}
      onPress={() => props.onOpen(bot)}
    />
  ));
}

function PresenceBadge(props: {
  readonly label: string;
  readonly color: string;
  readonly dot?: boolean;
}) {
  const palette = useSwarmBotPalette();
  return (
    <View
      style={{
        flexDirection: "row",
        alignItems: "center",
        gap: 4,
        paddingHorizontal: 7,
        paddingVertical: 2,
        borderRadius: 999,
        borderWidth: 1,
        borderColor: palette.wax,
        backgroundColor: palette.ground,
      }}
    >
      {props.dot ? (
        <View
          style={{
            width: 6,
            height: 6,
            borderRadius: 3,
            backgroundColor: props.color,
          }}
        />
      ) : null}
      <Text className="font-t3-medium text-xs" style={{ color: props.color }} numberOfLines={1}>
        {props.label}
      </Text>
    </View>
  );
}

function EnvironmentBotRow(props: {
  readonly environmentId: EnvironmentId;
  readonly hasV2: boolean;
  readonly bot: MobileBotWithPresence;
  readonly statusLine: string;
  readonly onPress: () => void;
}) {
  const gt = useGT();
  const canUpdateProfileV2 = useCanUpdateBotProfileV2(props.environmentId);
  const updateProfileV2 = useAtomCommand(agyBotsV2Environment.updateProfile, {
    reportFailure: false,
  });
  const [resuming, setResuming] = useState(false);

  const resume = async () => {
    if (!props.hasV2 || !canUpdateProfileV2 || resuming) return;
    setResuming(true);
    await settleSwarmBotCommand(
      updateProfileV2({
        environmentId: props.environmentId,
        input: { botId: props.bot.id, paused: false },
      }),
      gt`Could not resume the bot`,
    );
    setResuming(false);
  };

  return (
    <BotRow
      bot={props.bot}
      statusLine={props.statusLine}
      onPress={props.onPress}
      {...(props.hasV2 && canUpdateProfileV2 && props.bot.presence.paused
        ? { onResume: () => void resume(), resuming }
        : {})}
    />
  );
}

export function BotRow(props: {
  readonly bot: MobileBotWithPresence;
  readonly statusLine: string;
  readonly onPress: () => void;
  readonly onResume?: () => void;
  readonly resuming?: boolean;
}) {
  const gt = useGT();
  const m = useMessages();
  const palette = useSwarmBotPalette();
  const { bot } = props;
  const { presence } = bot;
  const stateColor = swarmBotPresenceColor(presence.state, palette);
  const stateLabel = m(BOT_PRESENCE_STATE_LABELS[presence.state]);
  const previewLine = botPresencePreviewLine(presence, m);
  const waiting = Math.max(
    presence.pendingNeedsYouCount,
    presence.pendingApprovalsCount + presence.pendingQuestionsCount,
  );
  const progressPercent =
    presence.progressPercent === null
      ? null
      : Math.min(100, Math.max(0, Math.round(presence.progressPercent)));
  const showBlockedCallout =
    presence.state === "blocked" &&
    presence.blockedReason !== null &&
    presence.blockedReason.trim().length > 0 &&
    presence.blockedReason.trim() !== props.statusLine;

  return (
    <View
      style={{
        borderRadius: 16,
        backgroundColor: palette.cell,
        opacity: bot.archivedAt === null ? 1 : 0.6,
        overflow: "hidden",
      }}
    >
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={`${bot.name}, ${stateLabel}, ${props.statusLine}`}
        onPress={props.onPress}
        style={({ pressed }) => ({
          flexDirection: "row",
          alignItems: "flex-start",
          gap: 12,
          paddingHorizontal: 12,
          paddingVertical: 12,
          backgroundColor: pressed ? palette.cellPressed : "transparent",
        })}
      >
        <View style={{ paddingTop: 2 }}>
          <BotCell
            avatar={bot.avatar}
            bot={bot}
            size={40}
            presenceState={presence.state}
            archivedAt={bot.archivedAt}
            surface={palette.cell}
          />
        </View>
        <View className="min-w-0 flex-1" style={{ gap: 4 }}>
          <View style={{ flexDirection: "row", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
            <Text
              className="shrink font-t3-bold text-base"
              style={{ color: palette.ink }}
              numberOfLines={1}
            >
              {bot.name}
            </Text>
            <Text
              className="shrink-0 text-xs"
              style={{ color: palette.inkMuted }}
              numberOfLines={1}
            >
              @{bot.handle}
            </Text>
            {bot.archivedAt === null ? (
              <PresenceBadge label={stateLabel} color={stateColor} dot />
            ) : null}
            {presence.paused ? (
              <PresenceBadge
                label={gt({ context: "bot state" })`Paused`}
                color={palette.inkMuted}
              />
            ) : null}
          </View>
          <Text className="text-sm" style={{ color: stateColor }} numberOfLines={2}>
            {props.statusLine}
          </Text>
          {previewLine ? (
            <Text className="text-xs" style={{ color: palette.inkMuted }} numberOfLines={1}>
              {previewLine}
            </Text>
          ) : null}
          {progressPercent !== null ? (
            <View
              accessibilityRole="progressbar"
              accessibilityValue={{ min: 0, max: 100, now: progressPercent }}
              style={{
                height: 4,
                borderRadius: 2,
                backgroundColor: palette.wax,
                overflow: "hidden",
                marginTop: 2,
              }}
            >
              <View
                style={{
                  height: "100%",
                  width: `${progressPercent}%`,
                  backgroundColor: stateColor,
                  borderRadius: 2,
                }}
              />
            </View>
          ) : null}
          {showBlockedCallout ? (
            <Text className="text-xs" style={{ color: palette.nectar }} numberOfLines={2}>
              {presence.blockedReason}
            </Text>
          ) : null}
          {presence.activeRoutineName !== null ||
          presence.activeSwarmIds.length > 0 ||
          presence.budgetStatus !== "ok" ||
          presence.failoverActive ? (
            <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 6, paddingTop: 2 }}>
              {presence.activeRoutineName !== null ? (
                <PresenceBadge
                  label={gt`Routine: ${{ name: presence.activeRoutineName }}`}
                  color={palette.honeyInk}
                />
              ) : null}
              {presence.activeSwarmIds.length > 0 ? (
                <PresenceBadge
                  label={gt`${plural({ count: presence.activeSwarmIds.length }, { one: part`${{ count: presence.activeSwarmIds.length }} swarm`, other: part`${{ count: presence.activeSwarmIds.length }} swarms` })}`}
                  color={palette.wing}
                />
              ) : null}
              {presence.budgetStatus !== "ok" ? (
                <PresenceBadge
                  label={m(BOT_BUDGET_STATUS_LABELS[presence.budgetStatus])}
                  color={swarmBotBudgetColor(presence.budgetStatus, palette)}
                />
              ) : null}
              {presence.failoverActive ? (
                <PresenceBadge
                  label={
                    presence.activeModelLabel
                      ? gt`Failover · ${{ model: presence.activeModelLabel }}`
                      : gt`Failover active`
                  }
                  color={palette.honeyInk}
                />
              ) : null}
            </View>
          ) : null}
        </View>
        {waiting > 0 ? (
          <View
            style={{
              minWidth: 22,
              height: 22,
              paddingHorizontal: 6,
              borderRadius: 11,
              alignItems: "center",
              justifyContent: "center",
              backgroundColor: palette.honey,
              marginTop: 2,
            }}
          >
            <Text
              className="font-t3-extrabold text-xs"
              style={{ color: palette.onHoney, fontVariant: ["tabular-nums"] }}
            >
              {waiting}
            </Text>
          </View>
        ) : null}
      </Pressable>
      {presence.paused && props.onResume !== undefined ? (
        <View
          style={{
            paddingHorizontal: 12,
            paddingBottom: 12,
            paddingLeft: 64,
            alignItems: "flex-start",
          }}
        >
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={gt`Resume bot`}
            disabled={props.resuming === true}
            onPress={() => props.onResume?.()}
            style={{
              paddingHorizontal: 10,
              paddingVertical: 4,
              borderRadius: 999,
              borderWidth: 1,
              borderColor: palette.honey,
              backgroundColor: palette.honey,
              opacity: props.resuming === true ? 0.5 : 1,
            }}
          >
            <Text className="font-t3-bold text-xs" style={{ color: palette.onHoney }}>
              {gt`Resume bot`}
            </Text>
          </Pressable>
        </View>
      ) : null}
    </View>
  );
}
