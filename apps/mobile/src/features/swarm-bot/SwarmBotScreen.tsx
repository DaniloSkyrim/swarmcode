// Fork: the Swarm Bot tab. What the bots wait on gathers at the top; the bots follow.
import { useAtomValue } from "@effect/atom-react";
import type { BotSummary, EnvironmentId } from "@t3tools/contracts";
import { useNavigation } from "@react-navigation/native";
import { useGT, useMessages } from "gt-react-native";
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
  swarmBotEnvironment,
  useArchivedBots,
  useBotsAcross,
  useSwarmBotEnvironments,
  useWaitingAcross,
} from "../../state/swarmBot";
import { NAVIGATION_TAB_LABELS } from "../layout/workspace/navigation-tab-order";
import { useOpenLinkedThread } from "../threads/useOpenLinkedThread";
import { BotCell } from "./BotCell";
import { SwarmBotButton } from "./SwarmBotButton";
import { WaitingForYou } from "./WaitingForYou";
import {
  botStatusLine,
  withEffectiveMobileBotActivity,
  type MobileBotWithActivity,
} from "./swarm-bot-logic";
import { swarmBotActivityColor, useSwarmBotPalette } from "./swarm-bot-palette";

export function SwarmBotScreen() {
  const m = useMessages();
  const palette = useSwarmBotPalette();
  // The workspace can ask a tab for its header alone, as Usage does.
  const headerOnly = use(NativeWorkspaceTabActivityContext)?.headerOnly === true;
  return (
    <View
      collapsable={false}
      className="flex-1 android:bg-header"
      style={Platform.OS === "android" ? undefined : { backgroundColor: palette.ground }}
    >
      <AppBar title={m(NAVIGATION_TAB_LABELS.bots)} hideBottomBorder />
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
  const { isReady, connected, withBots } = useSwarmBotEnvironments();
  const across = useBotsAcross(withBots);
  const shells = useThreadShells();
  const waiting = useWaitingAcross(withBots);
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
    return {
      environment,
      bots:
        result?._tag === "Success"
          ? withEffectiveMobileBotActivity(
              result.value.bots.map((bot) => ({
                ...bot,
                environmentId: environment.environmentId,
              })),
              shells,
            )
          : null,
      error: result?._tag === "Failure" ? formatEnvironmentQueryError(result.cause, m) : null,
    };
  });
  const total = sections.reduce((sum, section) => sum + (section.bots?.length ?? 0), 0);
  const settled = sections.every((section) => section.bots !== null || section.error !== null);
  const labelled = withBots.length > 1;
  const createIn = withBots[0]?.environmentId ?? null;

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
        requests={waiting}
        onOpen={(request) =>
          openThread({
            environmentId: String(request.threadEnvironmentId),
            threadId: String(request.threadId),
          })
        }
      />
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
                onPress={() => newBot(section.environment.environmentId)}
              />
            </View>
            {section.error === null ? null : (
              <Text className="text-sm" style={{ color: palette.nectar }}>
                {section.error}
              </Text>
            )}
            {section.bots?.map((bot) => (
              <BotRow
                key={bot.id}
                bot={bot}
                statusLine={botStatusLine(bot, m)}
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

function EmptyHiveCreateActions(props: {
  readonly environmentId: EnvironmentId;
  readonly onCreate: () => void;
  readonly onStartWithHatch: () => void;
}) {
  const gt = useGT();
  const canCreate = useAtomValue(swarmBotEnvironment.create.permissionAtom(props.environmentId));
  if (!canCreate) return null;
  return (
    <View style={{ gap: 10, alignSelf: "stretch" }}>
      <SwarmBotButton label={gt`Create a bot`} onPress={props.onCreate} />
      <SwarmBotButton
        tone="quiet"
        label={gt`Start with Hatch, the bot that designs bots`}
        onPress={props.onStartWithHatch}
      />
    </View>
  );
}

function EnvironmentNewBotButton(props: {
  readonly environmentId: EnvironmentId;
  readonly onPress: () => void;
}) {
  const gt = useGT();
  const palette = useSwarmBotPalette();
  const canCreate = useAtomValue(swarmBotEnvironment.create.permissionAtom(props.environmentId));
  if (!canCreate) return null;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={gt`Create a bot`}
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
        {gt`New bot`}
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
  const archived = withEffectiveMobileBotActivity(
    useArchivedBots(props.environmentId).map((bot) => ({
      ...bot,
      environmentId: props.environmentId,
    })),
    [],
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
      statusLine={botStatusLine(bot, m)}
      onPress={() => props.onOpen(bot)}
    />
  ));
}

export function BotRow(props: {
  readonly bot: MobileBotWithActivity;
  readonly statusLine: string;
  readonly onPress: () => void;
}) {
  const palette = useSwarmBotPalette();
  const { bot } = props;
  const waiting = bot.pendingApprovalsCount + bot.pendingQuestionsCount;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={`${bot.name}, ${props.statusLine}`}
      onPress={props.onPress}
      style={({ pressed }) => ({
        flexDirection: "row",
        alignItems: "center",
        gap: 12,
        paddingHorizontal: 12,
        paddingVertical: 12,
        borderRadius: 16,
        backgroundColor: pressed ? palette.cellPressed : palette.cell,
        opacity: bot.archivedAt === null ? 1 : 0.6,
      })}
    >
      <BotCell
        avatar={bot.avatar}
        bot={bot}
        size={40}
        activity={bot.activity}
        archivedAt={bot.archivedAt}
        surface={palette.cell}
      />
      <View className="min-w-0 flex-1">
        <View style={{ flexDirection: "row", alignItems: "baseline", gap: 6 }}>
          <Text
            className="shrink font-t3-bold text-base"
            style={{ color: palette.ink }}
            numberOfLines={1}
          >
            {bot.name}
          </Text>
          <Text className="shrink-0 text-xs" style={{ color: palette.inkMuted }} numberOfLines={1}>
            @{bot.handle}
          </Text>
        </View>
        <Text
          className="text-sm"
          style={{ color: swarmBotActivityColor(bot.activity, palette) }}
          numberOfLines={1}
        >
          {props.statusLine}
        </Text>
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
  );
}
