// Fork: one bot, as Swarm Bot shows it: what it waits on, its threads, its memory and its playbooks.
import {
  AuthOrchestrationOperateScope,
  DEFAULT_PROVIDER_INTERACTION_MODE,
  DEFAULT_RUNTIME_MODE,
  MessageId,
  type AgyPlaybookVersion,
  type BotConnectedAppScopeContract,
  type BotId,
  type BotPlaybook,
  type BotSummary,
  type EnvironmentId,
  type ModelSelection,
  type RuntimeMode,
  type ThreadId,
} from "@t3tools/contracts";
import { resolveBotBeePersonality } from "@t3tools/shared/beePersonality";
import { useAtomValue } from "@effect/atom-react";
import { useNavigation, type StaticScreenProps } from "@react-navigation/native";
import { msg, useGT, useMessages, plural, part, type Msg } from "gt-react-native";
import { useRef, useState, type ReactNode } from "react";
import { Platform, Pressable, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { RelativeTime } from "../../components/RelativeTime";
import { AppBar } from "../../components/ui/AppBar";
import { AppText as Text } from "../../components/ui/AppText";
import * as Dialog from "../../components/ui/Dialog";
import { NativeSwitch } from "../../components/ui/NativeSwitch";
import { ScreenContent } from "../../components/ui/ScreenContent";
import { NativeScrollView as ScrollView } from "../../native/NativeScrollViewMarker";
import { buildModelOptions } from "../../lib/modelOptions";
import { uuidv4 } from "../../lib/uuid";
import { useEnvironmentServerConfig, useThreadShells } from "../../state/entities";
import { useEnvironmentQuery } from "../../state/query";
import { useEnvironmentScope } from "../../state/session";
import { serverEnvironment } from "../../state/server";
import {
  agyBotsV2Environment,
  swarmBotEnvironment,
  useCanUpdateBotProfileV2,
  useHasAgyBotsV2Capability,
  useMobileBotPresence,
  useMobileBotProfileV2,
  useMobileEscalateToSwarm,
  useSwarmBot,
} from "../../state/swarmBot";
import { threadEnvironment } from "../../state/threads";
import { useAtomCommand } from "../../state/use-atom-command";
import {
  RUNTIME_MODE_CHOICES,
  withManagedRuntimeModeLimits,
} from "../threads/thread-settings-options";
import { resolveThreadListV2Status } from "../threads/threadListV2";
import { useOpenLinkedThread } from "../threads/useOpenLinkedThread";
import { AgyBotRunControlBar } from "../agy/bots/AgyBotRunControlBar";
import { AgyPlaybookVersionsSheet } from "../agy/bots/AgyPlaybookVersionsSheet";
import { AgyTriggersAuditSection } from "../agy/bots/AgyTriggersAuditSection";
import { AgyWorkflowReplaySheet } from "../agy/bots/AgyWorkflowReplaySheet";
import { MobileEscalateToSwarmModal } from "../agy/unification/MobileEscalateToSwarmModal";
import { BotCell } from "./BotCell";
import { BudgetUtilizationCard } from "./BotProfileV2Section";
import { BotStructuredMemorySection } from "./BotStructuredMemorySection";
import { SwarmBotButton, SwarmBotChip } from "./SwarmBotButton";
import { settleSwarmBotCommand } from "./swarm-bot-commands";
import {
  BOT_AUTONOMY_LEVEL_LABELS,
  BOT_BEE_ARCHETYPE_LABELS,
  BOT_BUDGET_STATUS_LABELS,
  BOT_CONNECTED_APP_SCOPE_LABELS,
  BOT_CONNECTED_APP_STATUS_LABELS,
  BOT_PRESENCE_STATE_LABELS,
  botPresencePreviewLine,
  botPresenceStatusLine,
  computeBudgetUtilization,
  formatBotRuntimeMode,
  orderBotConnectedApps,
  resolveBotModelSummary,
  resolveUnifiedBotPresence,
  threadsOwnedByBot,
  toggleBotConnectedAppId,
} from "./swarm-bot-logic";
import {
  swarmBotBudgetColor,
  swarmBotPresenceColor,
  useSwarmBotPalette,
} from "./swarm-bot-palette";

export type SwarmBotTarget = {
  readonly environmentId: EnvironmentId;
  readonly botId: BotId;
};

type Section = "activity" | "threads" | "memory" | "playbooks" | "autonomy" | "access";

const SECTIONS = [
  { value: "activity", label: msg({ context: "tab, a bot's requests and handoffs" })`Activity` },
  { value: "threads", label: msg({ context: "tab, a bot's chat threads" })`Threads` },
  { value: "memory", label: msg({ context: "tab, a bot's memory files" })`Memory` },
  { value: "playbooks", label: msg({ context: "tab, a bot's saved routines" })`Playbooks` },
  {
    value: "autonomy",
    label: msg({ context: "tab, a bot's triggers and execution audit" })`Triggers & Audit`,
  },
  {
    value: "access",
    label: msg({ context: "tab, a bot's model, mode and connected apps" })`Access`,
  },
] as const satisfies ReadonlyArray<{ readonly value: Section; readonly label: string | Msg }>;

export function SwarmBotRouteScreen({ route }: StaticScreenProps<SwarmBotTarget>) {
  const { environmentId, botId } = route.params;
  const gt = useGT();
  const m = useMessages();
  const palette = useSwarmBotPalette();
  const insets = useSafeAreaInsets();
  const navigation = useNavigation();
  const openThread = useOpenLinkedThread();
  const { bot, status } = useSwarmBot(environmentId, botId);
  const serverConfig = useEnvironmentServerConfig(environmentId);
  const botSettings = useEnvironmentQuery(
    swarmBotEnvironment.settings({ environmentId, input: {} }),
  );
  const [section, setSection] = useState<Section>("activity");
  const [opening, setOpening] = useState(false);
  const [togglingPaused, setTogglingPaused] = useState(false);
  const [escalateOpen, setEscalateOpen] = useState(false);
  const ensureMainThread = useAtomCommand(swarmBotEnvironment.ensureMainThread, {
    reportFailure: false,
  });
  const updateBot = useAtomCommand(swarmBotEnvironment.update, { reportFailure: false });
  const deleteBot = useAtomCommand(swarmBotEnvironment.delete, { reportFailure: false });
  const updateProfileV2 = useAtomCommand(agyBotsV2Environment.updateProfile, {
    reportFailure: false,
  });
  const canUpdate = useAtomValue(swarmBotEnvironment.update.permissionAtom(environmentId));
  const canDelete = useAtomValue(swarmBotEnvironment.delete.permissionAtom(environmentId));
  const canEnsureMainThread = useAtomValue(
    swarmBotEnvironment.ensureMainThread.permissionAtom(environmentId),
  );
  const canStartTurn = useEnvironmentScope(environmentId, AuthOrchestrationOperateScope);
  const hasV2 = useHasAgyBotsV2Capability(environmentId);
  const canUpdateProfileV2 = useCanUpdateBotProfileV2(environmentId);
  const { canEscalate } = useMobileEscalateToSwarm(environmentId);
  const serverPresence = useMobileBotPresence(environmentId, botId);
  const profileV2 = useMobileBotProfileV2(environmentId, botId, hasV2);
  const shells = useThreadShells();

  if (bot === null) {
    return (
      <View
        className="flex-1 android:bg-header"
        style={Platform.OS === "android" ? undefined : { backgroundColor: palette.ground }}
      >
        <AppBar title={gt`Bot`} onBack={() => navigation.goBack()} hideBottomBorder />
        <ScreenContent backgroundColor={palette.ground}>
          <Text className="px-6 py-10 text-center text-sm" style={{ color: palette.inkMuted }}>
            {status === "loading" ? gt`Loading bot…` : gt`This bot is gone.`}
          </Text>
        </ScreenContent>
      </View>
    );
  }

  const mainThread = async (): Promise<ThreadId | null> => {
    if (bot.mainThreadId !== null) {
      const liveMain = shells.find(
        (candidate) =>
          candidate.environmentId === environmentId &&
          candidate.id === bot.mainThreadId &&
          candidate.archivedAt === null,
      );
      if (liveMain !== undefined) return bot.mainThreadId;
    }
    const ensured = await settleSwarmBotCommand(
      ensureMainThread({ environmentId, input: { botId } }),
      gt`Could not open the bot's chat`,
    );
    return ensured?.threadId ?? null;
  };
  const openChat = async () => {
    if (opening) return;
    setOpening(true);
    const threadId = await mainThread().finally(() => setOpening(false));
    if (threadId !== null)
      openThread({ environmentId: String(environmentId), threadId: String(threadId) });
  };
  const archived = bot.archivedAt !== null;
  const isPaused =
    hasV2 && (serverPresence?.paused === true || profileV2.data?.profile.paused === true);
  const setPaused = async (nextPaused: boolean) => {
    if (!hasV2 || !canUpdateProfileV2 || togglingPaused) return;
    setTogglingPaused(true);
    await settleSwarmBotCommand(
      updateProfileV2({ environmentId, input: { botId, paused: nextPaused } }),
      nextPaused ? gt`Could not pause the bot` : gt`Could not resume the bot`,
    );
    setTogglingPaused(false);
  };
  const setArchived = (next: boolean) =>
    void settleSwarmBotCommand(
      updateBot({ environmentId, input: { id: botId, archived: next } }),
      next ? gt`Could not archive the bot` : gt`Could not restore the bot`,
    );
  const confirmDelete = () =>
    Dialog.confirm({
      title: gt`Delete ${{ name: bot.name }}?`,
      message: gt`Its role, memory and playbooks are deleted. Its threads stay in Swarmcode.`,
      confirmText: gt`Delete bot`,
      destructive: true,
      onConfirm: () =>
        void settleSwarmBotCommand(
          deleteBot({ environmentId, input: { id: botId } }),
          gt`Could not delete the bot`,
        ).then((deleted) => {
          if (deleted !== null) navigation.goBack();
        }),
    });

  const actionItems = [
    ...(hasV2 && canEscalate && !archived && (bot.mainThreadId !== null || canEnsureMainThread)
      ? [
          {
            id: "escalate-to-swarm",
            title: gt`Escalate to Swarm`,
            icon: "flowchart",
            onPress: () => setEscalateOpen(true),
          },
        ]
      : []),
    ...(hasV2 && canUpdateProfileV2 && !archived
      ? [
          {
            id: "pause",
            title: isPaused ? gt`Resume bot` : gt`Pause bot`,
            icon: isPaused ? "play.circle" : "pause.circle",
            onPress: () => void setPaused(!isPaused),
          },
        ]
      : []),
    ...(canUpdate
      ? [
          {
            id: "edit",
            title: gt`Edit bot`,
            icon: "pencil",
            onPress: () => navigation.navigate("SwarmBotEditor", { environmentId, botId }),
          },
          {
            id: "archive",
            title: archived ? gt`Restore bot` : gt`Archive bot`,
            icon: archived ? "tray.and.arrow.up" : "archivebox",
            onPress: () => setArchived(!archived),
          },
        ]
      : []),
    ...(canDelete
      ? [
          {
            id: "delete",
            title: gt`Delete bot`,
            icon: "trash",
            destructive: true,
            onPress: confirmDelete,
          },
        ]
      : []),
  ];

  const personality = resolveBotBeePersonality(bot);
  const ownedThreads = threadsOwnedByBot(
    { id: bot.id, mainThreadId: bot.mainThreadId, environmentId },
    shells,
  );
  const livePresence = resolveUnifiedBotPresence({
    botId: bot.id,
    serverPresence,
    threads: ownedThreads,
    fallbackUpdatedAt: bot.updatedAt,
  });
  const liveBot = { ...bot, presence: livePresence };
  const presenceColor = swarmBotPresenceColor(livePresence.state, palette);
  const presencePreview = botPresencePreviewLine(livePresence, m);
  const canGiveTask = canStartTurn && (bot.mainThreadId !== null || canEnsureMainThread);
  const modelSummary = resolveBotModelSummary(
    {
      preferredModelSelection: bot.preferredModelSelection,
      globalDefaultModelSelection: botSettings.data?.settings.defaultModelSelection ?? null,
      serverConfig,
    },
    m,
  );
  const runtimeModeLabel = formatBotRuntimeMode(bot.defaultRuntimeMode, m);
  const grantedAppsCount = bot.connectedAppIds.length;

  return (
    <View
      className="flex-1 android:bg-header"
      style={Platform.OS === "android" ? undefined : { backgroundColor: palette.ground }}
    >
      <AppBar
        title={bot.name}
        subtitle={`@${bot.handle}`}
        onBack={() => navigation.goBack()}
        hideBottomBorder
        {...(actionItems.length > 0
          ? {
              menus: [
                {
                  title: gt`Bot actions`,
                  icon: "ellipsis.circle",
                  items: actionItems,
                },
              ],
            }
          : {})}
      />
      <ScreenContent backgroundColor={palette.ground}>
        <ScrollView
          style={{ backgroundColor: palette.ground }}
          contentContainerStyle={{
            width: "100%",
            maxWidth: 720,
            alignSelf: "center",
            paddingHorizontal: 16,
            paddingBottom: insets.bottom + 96,
            gap: 18,
          }}
        >
          <View style={{ alignItems: "center", gap: 8, paddingTop: 18 }}>
            <BotCell
              avatar={bot.avatar}
              bot={bot}
              size={76}
              presenceState={livePresence.state}
              archivedAt={bot.archivedAt}
            />
            {bot.title ? (
              <Text className="text-center font-t3-bold text-lg" style={{ color: palette.ink }}>
                {bot.title}
              </Text>
            ) : null}
            {bot.description ? (
              <Text
                className="text-center text-sm leading-normal"
                style={{ color: palette.inkMuted, maxWidth: 320 }}
              >
                {bot.description}
              </Text>
            ) : null}
            <Text className="text-center font-t3-medium text-sm" style={{ color: presenceColor }}>
              {botPresenceStatusLine(liveBot, m)}
            </Text>
            {presencePreview ? (
              <Text className="text-center text-xs" style={{ color: palette.inkMuted }}>
                {presencePreview}
              </Text>
            ) : null}
            {livePresence.progressPercent !== null ? (
              <View
                accessibilityRole="progressbar"
                accessibilityValue={{
                  min: 0,
                  max: 100,
                  now: Math.min(100, Math.max(0, Math.round(livePresence.progressPercent))),
                }}
                style={{
                  width: 200,
                  height: 5,
                  borderRadius: 3,
                  backgroundColor: palette.wax,
                  overflow: "hidden",
                }}
              >
                <View
                  style={{
                    height: "100%",
                    width: `${Math.min(100, Math.max(0, Math.round(livePresence.progressPercent)))}%`,
                    backgroundColor: presenceColor,
                    borderRadius: 3,
                  }}
                />
              </View>
            ) : null}
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={gt`Inspect model, runtime mode and connected apps`}
              onPress={() => setSection("access")}
              style={{
                flexDirection: "row",
                flexWrap: "wrap",
                justifyContent: "center",
                gap: 6,
                paddingTop: 4,
              }}
            >
              <ContextPill
                label={m(BOT_PRESENCE_STATE_LABELS[livePresence.state])}
                dotColor={presenceColor}
              />
              {livePresence.budgetStatus !== "ok" ? (
                <ContextPill
                  label={m(BOT_BUDGET_STATUS_LABELS[livePresence.budgetStatus])}
                  dotColor={swarmBotBudgetColor(livePresence.budgetStatus, palette)}
                />
              ) : null}
              {livePresence.failoverActive ? (
                <ContextPill
                  label={
                    livePresence.activeModelLabel
                      ? gt`Failover · ${{ model: livePresence.activeModelLabel }}`
                      : gt`Failover active`
                  }
                  dotColor={palette.honeyInk}
                />
              ) : null}
              {livePresence.activeSwarmIds.length > 0 ? (
                <ContextPill
                  label={gt`${plural({ count: livePresence.activeSwarmIds.length }, { one: part`${{ count: livePresence.activeSwarmIds.length }} swarm`, other: part`${{ count: livePresence.activeSwarmIds.length }} swarms` })}`}
                  dotColor={palette.wing}
                />
              ) : null}
              <ContextPill
                label={m(BOT_BEE_ARCHETYPE_LABELS[personality.archetype])}
                dotColor={personality.wingPalette.swatch}
              />
              <ContextPill label={modelSummary.label} />
              <ContextPill label={runtimeModeLabel} />
              <ContextPill
                label={
                  grantedAppsCount === 0
                    ? gt`No apps`
                    : gt`${plural({ count: grantedAppsCount }, { one: part`${{ count: grantedAppsCount }} app`, other: part`${{ count: grantedAppsCount }} apps` })}`
                }
              />
            </Pressable>
          </View>
          {archived ? (
            canUpdate ? (
              <SwarmBotButton label={gt`Restore bot`} onPress={() => setArchived(false)} />
            ) : null
          ) : (
            <View style={{ gap: 10 }}>
              {isPaused ? (
                <View
                  testID="swarm-bot-paused-banner"
                  style={{
                    gap: 10,
                    padding: 14,
                    borderRadius: 16,
                    borderWidth: 1,
                    borderColor: palette.honey,
                    backgroundColor: palette.cell,
                  }}
                >
                  <View style={{ gap: 2 }}>
                    <Text className="font-t3-bold text-sm" style={{ color: palette.honeyInk }}>
                      {gt`Bot paused`}
                    </Text>
                    <Text className="text-xs" style={{ color: palette.inkMuted }}>
                      {gt`This bot will not start new turns until you resume it.`}
                    </Text>
                  </View>
                  {canUpdateProfileV2 ? (
                    <SwarmBotButton
                      label={gt`Resume bot`}
                      loading={togglingPaused}
                      onPress={() => void setPaused(false)}
                    />
                  ) : null}
                </View>
              ) : null}
              {bot.mainThreadId !== null || canEnsureMainThread ? (
                <SwarmBotButton
                  label={gt`Open chat`}
                  loading={opening}
                  onPress={() => void openChat()}
                />
              ) : null}
              {canGiveTask ? (
                <SwarmBotButton
                  tone="quiet"
                  label={gt`Give a task`}
                  onPress={() => navigation.navigate("SwarmBotTask", { environmentId, botId })}
                />
              ) : null}
              {hasV2 && canEscalate && (bot.mainThreadId !== null || canEnsureMainThread) ? (
                <SwarmBotButton
                  tone="quiet"
                  label={gt`Escalate to Swarm`}
                  onPress={() => setEscalateOpen(true)}
                />
              ) : null}
              {hasV2 ? (
                <AgyBotRunControlBar
                  environmentId={environmentId}
                  botId={botId}
                  botName={bot.name}
                  isPaused={isPaused}
                  activeThreadId={serverPresence?.activeThreadId ?? bot.mainThreadId}
                />
              ) : null}
            </View>
          )}
          <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
            {SECTIONS.filter((option) => option.value !== "autonomy" || hasV2).map((option) => (
              <SwarmBotChip
                key={option.value}
                role="tab"
                label={m(option.label)}
                selected={section === option.value}
                onPress={() => setSection(option.value)}
              />
            ))}
          </View>
          {section === "activity" ? (
            <BotActivity bot={bot} environmentId={environmentId} />
          ) : section === "threads" ? (
            <BotThreads bot={bot} environmentId={environmentId} />
          ) : section === "memory" ? (
            <BotMemory bot={bot} environmentId={environmentId} />
          ) : section === "playbooks" ? (
            <BotPlaybooks
              bot={bot}
              environmentId={environmentId}
              hasV2={hasV2}
              mainThread={mainThread}
            />
          ) : section === "autonomy" && hasV2 ? (
            <AgyTriggersAuditSection environmentId={environmentId} botId={botId} />
          ) : (
            <BotAccess
              bot={bot}
              environmentId={environmentId}
              canUpdate={canUpdate && !archived}
              canUpdateProfileV2={hasV2 && canUpdateProfileV2 && !archived}
              hasV2={hasV2}
              globalDefaultModelSelection={botSettings.data?.settings.defaultModelSelection ?? null}
            />
          )}
        </ScrollView>
      </ScreenContent>
      {hasV2 && !archived ? (
        <MobileEscalateToSwarmModal
          visible={escalateOpen}
          environmentId={environmentId}
          botId={botId}
          botName={bot.name}
          sourceThreadId={bot.mainThreadId}
          resolveSourceThreadId={mainThread}
          onClose={() => setEscalateOpen(false)}
          onEscalated={(result) => {
            setEscalateOpen(false);
            openThread({
              environmentId: String(environmentId),
              threadId: String(result.coordinatorThreadId),
            });
          }}
        />
      ) : null}
    </View>
  );
}

interface SectionProps {
  readonly bot: BotSummary;
  readonly environmentId: EnvironmentId;
}

function Quiet(props: { readonly children: string }) {
  const palette = useSwarmBotPalette();
  return (
    <Text className="py-4 text-center text-sm" style={{ color: palette.inkMuted }}>
      {props.children}
    </Text>
  );
}

function Row(props: {
  readonly title: string;
  readonly detail?: string | null;
  readonly detailColor?: string;
  readonly timestamp?: string;
  readonly onPress?: () => void;
  readonly trailing?: ReactNode;
}) {
  const palette = useSwarmBotPalette();
  return (
    <Pressable
      accessibilityRole={props.onPress ? "button" : undefined}
      disabled={props.onPress === undefined}
      onPress={props.onPress}
      style={({ pressed }) => ({
        flexDirection: "row",
        alignItems: "center",
        gap: 10,
        paddingHorizontal: 14,
        paddingVertical: 12,
        borderRadius: 14,
        backgroundColor: pressed ? palette.cellPressed : palette.cell,
      })}
    >
      <View className="min-w-0 flex-1">
        <Text className="font-t3-medium text-sm" style={{ color: palette.ink }} numberOfLines={2}>
          {props.title}
        </Text>
        {props.detail ? (
          <Text
            className="text-xs"
            style={{ color: props.detailColor ?? palette.inkMuted }}
            numberOfLines={2}
          >
            {props.detail}
          </Text>
        ) : null}
      </View>
      {props.trailing}
      {props.timestamp ? (
        <Text className="text-xs" style={{ color: palette.inkMuted }}>
          <RelativeTime timestamp={props.timestamp} />
        </Text>
      ) : null}
    </Pressable>
  );
}

function Heading(props: { readonly children: string }) {
  const palette = useSwarmBotPalette();
  return (
    <Text className="pt-2 font-t3-bold text-base" style={{ color: palette.ink }}>
      {props.children}
    </Text>
  );
}

function ContextPill(props: { readonly label: string; readonly dotColor?: string }) {
  const palette = useSwarmBotPalette();
  return (
    <View
      style={{
        flexDirection: "row",
        alignItems: "center",
        gap: 5,
        paddingHorizontal: 9,
        paddingVertical: 4,
        borderRadius: 999,
        borderWidth: 1,
        borderColor: palette.wax,
        backgroundColor: palette.cell,
      }}
    >
      {props.dotColor ? (
        <View
          style={{
            width: 7,
            height: 7,
            borderRadius: 3.5,
            backgroundColor: props.dotColor,
          }}
        />
      ) : null}
      <Text className="text-xs" style={{ color: palette.inkMuted }} numberOfLines={1}>
        {props.label}
      </Text>
    </View>
  );
}

function BotActivity(props: SectionProps) {
  const gt = useGT();
  const palette = useSwarmBotPalette();
  const openThread = useOpenLinkedThread();
  const shells = useThreadShells();
  const ownedThreads = threadsOwnedByBot(
    { id: props.bot.id, mainThreadId: props.bot.mainThreadId, environmentId: props.environmentId },
    shells,
  ).filter((shell) => shell.archivedAt === null);

  const waitingThreads = ownedThreads
    .flatMap((thread) => {
      const status = resolveThreadListV2Status({ ...thread, pendingGuestMessageCount: 0 });
      if (status !== "approval" && status !== "input") return [];
      return [{ thread, status }];
    })
    .sort((left, right) => {
      if (left.status !== right.status) return left.status === "approval" ? -1 : 1;
      const leftAt = left.thread.pendingUserInputAt ?? left.thread.updatedAt;
      const rightAt = right.thread.pendingUserInputAt ?? right.thread.updatedAt;
      return leftAt.localeCompare(rightAt);
    });

  const activeThreads = ownedThreads
    .flatMap((thread) => {
      const status = resolveThreadListV2Status({ ...thread, pendingGuestMessageCount: 0 });
      if (status === "approval" || status === "input") return [];
      if (
        status === "working" ||
        status === "failed" ||
        (status === "waiting" && thread.runtime?.status === "running")
      ) {
        return [{ thread, status }];
      }
      return [];
    })
    .sort((left, right) => right.thread.updatedAt.localeCompare(left.thread.updatedAt));

  return (
    <View style={{ gap: 8 }}>
      {waitingThreads.length === 0 && activeThreads.length === 0 ? (
        <Quiet>{gt`Nothing waits on you.`}</Quiet>
      ) : null}
      {waitingThreads.map(({ thread, status }) => (
        <Row
          key={`${thread.environmentId}:${thread.id}`}
          title={thread.title}
          detail={status === "approval" ? gt`Wants your approval` : gt`Has a question`}
          detailColor={palette.honeyInk}
          timestamp={thread.pendingUserInputAt ?? thread.updatedAt}
          onPress={() =>
            openThread({
              environmentId: String(thread.environmentId),
              threadId: String(thread.id),
            })
          }
        />
      ))}
      {activeThreads.map(({ thread, status }) => (
        <Row
          key={`${thread.environmentId}:${thread.id}`}
          title={thread.title}
          detail={
            status === "failed"
              ? gt({ context: "bot state" })`Stopped on an error`
              : gt({ context: "thread state" })`Working`
          }
          detailColor={status === "failed" ? palette.nectar : palette.wing}
          timestamp={thread.updatedAt}
          onPress={() =>
            openThread({
              environmentId: String(thread.environmentId),
              threadId: String(thread.id),
            })
          }
        />
      ))}
    </View>
  );
}

function BotThreads(props: SectionProps) {
  const gt = useGT();
  const palette = useSwarmBotPalette();
  const openThread = useOpenLinkedThread();
  const shells = useThreadShells();
  const threads = threadsOwnedByBot(
    { id: props.bot.id, mainThreadId: props.bot.mainThreadId, environmentId: props.environmentId },
    shells,
  )
    .filter((shell) => shell.archivedAt === null)
    .sort((left, right) => {
      const leftMain =
        left.environmentId === props.environmentId &&
        String(left.id) === String(props.bot.mainThreadId);
      const rightMain =
        right.environmentId === props.environmentId &&
        String(right.id) === String(props.bot.mainThreadId);
      if (leftMain !== rightMain) return leftMain ? -1 : 1;
      return right.updatedAt.localeCompare(left.updatedAt);
    });
  if (threads.length === 0) return <Quiet>{gt`No threads yet. Give the bot a task.`}</Quiet>;
  return (
    <View style={{ gap: 8 }}>
      {threads.map((thread) => {
        const running =
          thread.runtime?.status === "running" ||
          thread.runtime?.status === "starting" ||
          thread.runtime?.status === "preparing";
        const waiting = thread.hasPendingApprovals || thread.hasPendingUserInput;
        const isMain =
          thread.environmentId === props.environmentId &&
          String(thread.id) === String(props.bot.mainThreadId);
        return (
          <Row
            key={`${thread.environmentId}:${thread.id}`}
            title={thread.title}
            detail={
              isMain
                ? gt`Main chat`
                : waiting
                  ? gt`Waiting for you`
                  : running
                    ? gt({ context: "thread state" })`Working`
                    : null
            }
            detailColor={waiting ? palette.honeyInk : running ? palette.wing : undefined}
            timestamp={thread.updatedAt}
            onPress={() =>
              openThread({
                environmentId: String(thread.environmentId),
                threadId: String(thread.id),
              })
            }
          />
        );
      })}
    </View>
  );
}

function BotMemory(props: SectionProps) {
  const gt = useGT();
  const palette = useSwarmBotPalette();
  const navigation = useNavigation();
  const hasV2 = useHasAgyBotsV2Capability(props.environmentId);
  const memory = useEnvironmentQuery(
    swarmBotEnvironment.memory({
      environmentId: props.environmentId,
      input: { botId: props.bot.id },
    }),
  );
  const canWriteMemory = useAtomValue(
    swarmBotEnvironment.writeMemoryFile.permissionAtom(props.environmentId),
  );
  const files = memory.data?.files.filter((file) => file.kind !== "playbook") ?? [];
  const renderRawFiles = () => (
    <View style={{ gap: 8 }}>
      {memory.data?.identityDrift ? (
        <Text className="text-sm" style={{ color: palette.honeyInk }}>
          {gt`IDENTITY.md changed outside Swarmcode. Open it to keep the new text or the bot's role.`}
        </Text>
      ) : null}
      {memory.error ? <Quiet>{memory.error}</Quiet> : null}
      {memory.isSuccess && files.length === 0 ? <Quiet>{gt`No memory yet.`}</Quiet> : null}
      {files.map((file) => (
        <Row
          key={file.relativePath}
          title={file.relativePath}
          detail={file.content.trim().split("\n")[0]?.slice(0, 120) ?? null}
          timestamp={file.updatedAt}
          onPress={() =>
            navigation.navigate("SwarmBotFile", {
              environmentId: props.environmentId,
              botId: props.bot.id,
              file: { kind: "memory", relativePath: file.relativePath },
            })
          }
        />
      ))}
      {canWriteMemory ? (
        <SwarmBotButton
          tone="quiet"
          label={gt`Add a memory note`}
          onPress={() =>
            navigation.navigate("SwarmBotFile", {
              environmentId: props.environmentId,
              botId: props.bot.id,
              file: { kind: "memory", relativePath: null },
            })
          }
        />
      ) : null}
    </View>
  );

  return (
    <BotStructuredMemorySection
      environmentId={props.environmentId}
      botId={props.bot.id}
      hasV2={hasV2}
      renderRawFiles={renderRawFiles}
    />
  );
}

function BotPlaybooks(
  props: SectionProps & {
    readonly hasV2: boolean;
    readonly mainThread: () => Promise<ThreadId | null>;
  },
) {
  const gt = useGT();
  const navigation = useNavigation();
  const palette = useSwarmBotPalette();
  const playbooks = useEnvironmentQuery(
    swarmBotEnvironment.playbooks({
      environmentId: props.environmentId,
      input: { botId: props.bot.id },
    }),
  );
  const tasks = useEnvironmentQuery(
    serverEnvironment.scheduledTasksLive({ environmentId: props.environmentId, input: {} }),
  );
  const shells = useThreadShells();
  const startTurn = useAtomCommand(threadEnvironment.startTurn, { reportFailure: false });
  const setEnabled = useAtomCommand(serverEnvironment.setScheduledTaskEnabled, {
    reportFailure: false,
  });
  const runNow = useAtomCommand(serverEnvironment.runScheduledTaskNow, { reportFailure: false });
  const canStartTurn = useEnvironmentScope(props.environmentId, AuthOrchestrationOperateScope);
  const canEnsureMainThread = useAtomValue(
    swarmBotEnvironment.ensureMainThread.permissionAtom(props.environmentId),
  );
  const canRunPlaybook = canStartTurn && (props.bot.mainThreadId !== null || canEnsureMainThread);
  const canSavePlaybook = useAtomValue(
    swarmBotEnvironment.savePlaybook.permissionAtom(props.environmentId),
  );
  const canRunRoutine = useAtomValue(
    serverEnvironment.runScheduledTaskNow.permissionAtom(props.environmentId),
  );
  const canToggleRoutine = useAtomValue(
    serverEnvironment.setScheduledTaskEnabled.permissionAtom(props.environmentId),
  );
  const [runningPlaybookIds, setRunningPlaybookIds] = useState<ReadonlySet<string>>(
    () => new Set(),
  );
  const runningPlaybooksRef = useRef<Set<string>>(new Set());
  const [versionsPlaybook, setVersionsPlaybook] = useState<BotPlaybook | null>(null);
  const [replayPlaybook, setReplayPlaybook] = useState<BotPlaybook | null>(null);
  const [replayVersion, setReplayVersion] = useState<AgyPlaybookVersion | null>(null);
  const routines = (tasks.data?.tasks ?? []).filter(
    (task) => props.bot.mainThreadId !== null && task.threadId === props.bot.mainThreadId,
  );
  const run = async (playbook: BotPlaybook) => {
    const id = String(playbook.id);
    if (!canRunPlaybook || runningPlaybooksRef.current.has(id)) return;
    runningPlaybooksRef.current.add(id);
    setRunningPlaybookIds(new Set(runningPlaybooksRef.current));
    const runTask = async () => {
      const threadId = await props.mainThread();
      if (threadId === null) return;
      const shell = shells.find(
        (candidate) => candidate.environmentId === props.environmentId && candidate.id === threadId,
      );
      const started = await settleSwarmBotCommand(
        startTurn({
          environmentId: props.environmentId,
          input: {
            threadId,
            message: {
              messageId: MessageId.make(uuidv4()),
              role: "user",
              text: playbook.content,
              attachments: [],
            },
            runtimeMode: shell?.runtimeMode ?? props.bot.defaultRuntimeMode ?? DEFAULT_RUNTIME_MODE,
            interactionMode: shell?.interactionMode ?? DEFAULT_PROVIDER_INTERACTION_MODE,
            // Behind whatever the bot is doing now, rather than failing while it works.
            dispatchMode: "queue",
            createdAt: new Date().toISOString(),
          },
        }),
        gt`Could not run the playbook`,
      );
      if (started !== null) {
        Dialog.alert(
          gt`Playbook sent`,
          gt`${{ title: playbook.title }} runs in the bot's main chat.`,
        );
      }
    };
    await runTask().finally(() => {
      runningPlaybooksRef.current.delete(id);
      setRunningPlaybookIds(new Set(runningPlaybooksRef.current));
    });
  };
  const list = playbooks.data?.playbooks ?? [];
  return (
    <View style={{ gap: 8 }}>
      {playbooks.error ? <Quiet>{playbooks.error}</Quiet> : null}
      {playbooks.isSuccess && list.length === 0 ? (
        <Quiet>{gt`No playbooks yet. A playbook is a set of steps the bot can run again.`}</Quiet>
      ) : null}
      {list.map((playbook) => (
        <Row
          key={playbook.id}
          title={playbook.title}
          detail={playbook.description}
          timestamp={playbook.updatedAt}
          onPress={() =>
            navigation.navigate("SwarmBotFile", {
              environmentId: props.environmentId,
              botId: props.bot.id,
              file: { kind: "playbook", slug: playbook.slug },
            })
          }
          trailing={
            <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
              {props.hasV2 ? (
                <>
                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel={gt`Versions for ${{ title: playbook.title }}`}
                    hitSlop={6}
                    onPress={() => setVersionsPlaybook(playbook)}
                    style={({ pressed }) => ({
                      paddingHorizontal: 8,
                      paddingVertical: 5,
                      borderRadius: 999,
                      borderWidth: 1,
                      borderColor: palette.wax,
                      backgroundColor: pressed ? palette.cellPressed : palette.ground,
                    })}
                  >
                    <Text className="font-t3-medium text-xs" style={{ color: palette.inkMuted }}>
                      {gt`Versions`}
                    </Text>
                  </Pressable>
                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel={gt`Workflow steps for ${{ title: playbook.title }}`}
                    hitSlop={6}
                    onPress={() => {
                      setReplayVersion(null);
                      setReplayPlaybook(playbook);
                    }}
                    style={({ pressed }) => ({
                      paddingHorizontal: 8,
                      paddingVertical: 5,
                      borderRadius: 999,
                      borderWidth: 1,
                      borderColor: palette.wax,
                      backgroundColor: pressed ? palette.cellPressed : palette.ground,
                    })}
                  >
                    <Text className="font-t3-medium text-xs" style={{ color: palette.wing }}>
                      {gt`Steps`}
                    </Text>
                  </Pressable>
                </>
              ) : null}
              {props.bot.archivedAt === null && canRunPlaybook ? (
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel={gt`Run ${{ title: playbook.title }}`}
                  disabled={runningPlaybookIds.has(String(playbook.id))}
                  hitSlop={8}
                  onPress={() => void run(playbook)}
                  style={({ pressed }) => ({
                    paddingHorizontal: 10,
                    paddingVertical: 5,
                    borderRadius: 999,
                    backgroundColor: palette.honey,
                    opacity: runningPlaybookIds.has(String(playbook.id)) ? 0.5 : pressed ? 0.75 : 1,
                  })}
                >
                  <Text className="font-t3-bold text-xs" style={{ color: palette.onHoney }}>
                    {gt({ context: "verb, runs a playbook now" })`Run`}
                  </Text>
                </Pressable>
              ) : null}
            </View>
          }
        />
      ))}
      {canSavePlaybook ? (
        <SwarmBotButton
          tone="quiet"
          label={gt`New playbook`}
          onPress={() =>
            navigation.navigate("SwarmBotFile", {
              environmentId: props.environmentId,
              botId: props.bot.id,
              file: { kind: "playbook", slug: null },
            })
          }
        />
      ) : null}
      {routines.length === 0 ? null : (
        <>
          <Heading>{gt`Routines`}</Heading>
          {routines.map((task) => (
            <Row
              key={task.id}
              title={task.title}
              detail={task.enabled ? gt`On a schedule` : gt({ context: "routine state" })`Paused`}
              {...(canRunRoutine
                ? {
                    onPress: () =>
                      void settleSwarmBotCommand(
                        runNow({ environmentId: props.environmentId, input: { id: task.id } }),
                        gt`Could not run the routine`,
                      ),
                  }
                : {})}
              trailing={
                <NativeSwitch
                  accessibilityLabel={gt`Run ${{ title: task.title }} on its schedule`}
                  disabled={!canToggleRoutine}
                  value={task.enabled}
                  onValueChange={(enabled) =>
                    void settleSwarmBotCommand(
                      setEnabled({
                        environmentId: props.environmentId,
                        input: { id: task.id, enabled },
                      }),
                      gt`Could not update the routine`,
                    )
                  }
                />
              }
            />
          ))}
          {canRunRoutine ? (
            <Text className="text-xs" style={{ color: palette.inkMuted }}>
              {gt`Tap a routine to run it now.`}
            </Text>
          ) : null}
        </>
      )}
      {props.hasV2 ? (
        <>
          <AgyPlaybookVersionsSheet
            visible={versionsPlaybook !== null}
            environmentId={props.environmentId}
            botId={props.bot.id}
            playbook={versionsPlaybook}
            onClose={() => setVersionsPlaybook(null)}
            onOpenReplay={(version) => {
              const target = versionsPlaybook;
              setVersionsPlaybook(null);
              setReplayVersion(version);
              setReplayPlaybook(target);
            }}
          />
          <AgyWorkflowReplaySheet
            visible={replayPlaybook !== null}
            environmentId={props.environmentId}
            botId={props.bot.id}
            botMainThreadId={props.bot.mainThreadId}
            playbook={replayPlaybook}
            initialVersion={replayVersion}
            onClose={() => {
              setReplayPlaybook(null);
              setReplayVersion(null);
            }}
          />
        </>
      ) : null}
    </View>
  );
}

function BotAccess(
  props: SectionProps & {
    readonly canUpdate: boolean;
    readonly canUpdateProfileV2: boolean;
    readonly hasV2: boolean;
    readonly globalDefaultModelSelection: ModelSelection | null;
  },
) {
  const gt = useGT();
  const m = useMessages();
  const navigation = useNavigation();
  const palette = useSwarmBotPalette();
  const serverConfig = useEnvironmentServerConfig(props.environmentId);
  const catalog = useEnvironmentQuery(
    swarmBotEnvironment.connectedAppsCatalog({ environmentId: props.environmentId, input: {} }),
  );
  const profileV2 = useMobileBotProfileV2(props.environmentId, props.bot.id, props.hasV2);
  const updateBot = useAtomCommand(swarmBotEnvironment.update, { reportFailure: false });
  const [modelPickerOpen, setModelPickerOpen] = useState(false);
  const [savingModel, setSavingModel] = useState(false);
  const [savingMode, setSavingMode] = useState(false);
  const [savingAppIds, setSavingAppIds] = useState<ReadonlySet<string>>(() => new Set());
  const savingAppsRef = useRef<Set<string>>(new Set());

  const modelSummary = resolveBotModelSummary(
    {
      preferredModelSelection: props.bot.preferredModelSelection,
      globalDefaultModelSelection: props.globalDefaultModelSelection,
      serverConfig,
    },
    m,
  );
  const modelOptions = serverConfig
    ? buildModelOptions(serverConfig, props.bot.preferredModelSelection, undefined, null).filter(
        (option) => !option.isHidden && !option.isUnavailable,
      )
    : [];
  const runtimeModeChoices = withManagedRuntimeModeLimits(
    RUNTIME_MODE_CHOICES,
    [serverConfig?.managedPolicy],
    m,
  );

  const selectModel = async (next: ModelSelection | null) => {
    if (!props.canUpdate || savingModel) return;
    setSavingModel(true);
    const saved = await settleSwarmBotCommand(
      updateBot({
        environmentId: props.environmentId,
        input: { id: props.bot.id, preferredModelSelection: next },
      }),
      gt`Could not update the bot's model`,
    );
    setSavingModel(false);
    if (saved !== null) setModelPickerOpen(false);
  };

  const selectRuntimeMode = async (next: RuntimeMode | null) => {
    if (!props.canUpdate || savingMode || props.bot.defaultRuntimeMode === next) return;
    setSavingMode(true);
    await settleSwarmBotCommand(
      updateBot({
        environmentId: props.environmentId,
        input: { id: props.bot.id, defaultRuntimeMode: next },
      }),
      gt`Could not update the bot's runtime mode`,
    );
    setSavingMode(false);
  };

  const toggleApp = async (appId: string, granted: boolean) => {
    if (!props.canUpdate || savingAppsRef.current.has(appId)) return;
    savingAppsRef.current.add(appId);
    setSavingAppIds(new Set(savingAppsRef.current));
    const nextIds = toggleBotConnectedAppId(props.bot.connectedAppIds, appId, granted);
    const nextScopes = { ...props.bot.connectedAppScopes };
    if (!granted) delete nextScopes[appId];
    await settleSwarmBotCommand(
      updateBot({
        environmentId: props.environmentId,
        input: { id: props.bot.id, connectedAppIds: [...nextIds], connectedAppScopes: nextScopes },
      }),
      gt`Could not update connected apps`,
    );
    savingAppsRef.current.delete(appId);
    setSavingAppIds(new Set(savingAppsRef.current));
  };

  const setAppScope = (appId: string, appName: string, nextScope: BotConnectedAppScopeContract) => {
    if (!props.canUpdate || savingAppsRef.current.has(appId)) return;
    const apply = async () => {
      savingAppsRef.current.add(appId);
      setSavingAppIds(new Set(savingAppsRef.current));
      await settleSwarmBotCommand(
        updateBot({
          environmentId: props.environmentId,
          input: {
            id: props.bot.id,
            connectedAppScopes: {
              ...props.bot.connectedAppScopes,
              [appId]: nextScope,
            },
          },
        }),
        gt`Could not update connected app scope`,
      );
      savingAppsRef.current.delete(appId);
      setSavingAppIds(new Set(savingAppsRef.current));
    };
    if (nextScope === "write") {
      Dialog.confirm({
        title: gt`Allow write access to ${{ app: appName }}?`,
        message: gt`Write access lets @${{ handle: props.bot.handle }} invoke non-read-only tools in ${{ app: appName }}.`,
        confirmText: gt`Allow write`,
        destructive: true,
        onConfirm: () => void apply(),
      });
      return;
    }
    void apply();
  };

  const orderedApps = orderBotConnectedApps(catalog.data?.apps ?? [], props.bot.connectedAppIds);
  const catalogIds = new Set((catalog.data?.apps ?? []).map((entry) => entry.id));
  const unknownGrantedIds = props.bot.connectedAppIds.filter((id) => !catalogIds.has(id));

  return (
    <View style={{ gap: 10 }}>
      <Heading>{gt`Model`}</Heading>
      <Row
        title={modelSummary.label}
        detail={modelSummary.detail}
        onPress={
          props.canUpdate && modelOptions.length > 0
            ? () => setModelPickerOpen((open) => !open)
            : undefined
        }
        trailing={
          props.canUpdate && modelOptions.length > 0 ? (
            <Text className="font-t3-medium text-xs" style={{ color: palette.honeyInk }}>
              {modelPickerOpen
                ? gt({ context: "verb, closes inline model picker" })`Close`
                : gt({ context: "verb, opens inline model picker" })`Change`}
            </Text>
          ) : undefined
        }
      />
      {modelPickerOpen && props.canUpdate ? (
        <View style={{ gap: 6, paddingLeft: 8 }}>
          <Row
            title={gt`Use default model`}
            detail={gt`Inherits the hive or workspace default.`}
            detailColor={props.bot.preferredModelSelection === null ? palette.honeyInk : undefined}
            onPress={() => void selectModel(null)}
            trailing={
              props.bot.preferredModelSelection === null ? (
                <Text className="font-t3-bold text-xs" style={{ color: palette.honeyInk }}>
                  {gt`Selected`}
                </Text>
              ) : undefined
            }
          />
          {modelOptions.map((option) => {
            const selected =
              props.bot.preferredModelSelection !== null &&
              props.bot.preferredModelSelection.instanceId === option.selection.instanceId &&
              props.bot.preferredModelSelection.model === option.selection.model;
            return (
              <Row
                key={option.key}
                title={option.label}
                detail={option.providerLabel}
                detailColor={selected ? palette.honeyInk : undefined}
                onPress={() => void selectModel(option.selection)}
                trailing={
                  selected ? (
                    <Text className="font-t3-bold text-xs" style={{ color: palette.honeyInk }}>
                      {gt`Selected`}
                    </Text>
                  ) : undefined
                }
              />
            );
          })}
        </View>
      ) : null}

      <Heading>{gt`Runtime mode`}</Heading>
      <View
        style={{
          gap: 10,
          paddingHorizontal: 14,
          paddingVertical: 12,
          borderRadius: 14,
          backgroundColor: palette.cell,
        }}
      >
        <Text className="text-xs" style={{ color: palette.inkMuted }}>
          {props.bot.defaultRuntimeMode === null
            ? gt`Uses the workspace default runtime mode.`
            : m(
                RUNTIME_MODE_CHOICES.find((choice) => choice.mode === props.bot.defaultRuntimeMode)
                  ?.description ?? msg("Custom runtime mode."),
              )}
        </Text>
        <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
          <SwarmBotChip
            label={gt({ context: "bot runtime mode inherited from workspace" })`Default`}
            selected={props.bot.defaultRuntimeMode === null}
            disabled={!props.canUpdate || savingMode}
            onPress={() => void selectRuntimeMode(null)}
          />
          {runtimeModeChoices.map((choice) => (
            <SwarmBotChip
              key={choice.mode}
              label={m(choice.label)}
              selected={props.bot.defaultRuntimeMode === choice.mode}
              disabled={!props.canUpdate || savingMode || choice.disabledReason !== undefined}
              onPress={() => void selectRuntimeMode(choice.mode)}
            />
          ))}
        </View>
      </View>

      {props.hasV2 ? (
        <View style={{ gap: 10 }}>
          <Heading>{gt`Failover, budget & autonomy`}</Heading>
          {profileV2.error ? <Quiet>{profileV2.error}</Quiet> : null}
          {profileV2.data !== null ? (
            <>
              <BudgetUtilizationCard
                usage={profileV2.data.usage}
                utilization={computeBudgetUtilization(
                  profileV2.data.profile.budget,
                  profileV2.data.usage,
                )}
              />
              <Row
                title={
                  profileV2.data.profile.fallbackModelChain.length === 0
                    ? gt`No fallback models`
                    : gt`${plural({ count: profileV2.data.profile.fallbackModelChain.length }, { one: part`${{ count: profileV2.data.profile.fallbackModelChain.length }} fallback model`, other: part`${{ count: profileV2.data.profile.fallbackModelChain.length }} fallback models` })}`
                }
                detail={
                  profileV2.data.profile.autoFailoverEnabled
                    ? gt`Auto-failover on · ${{ seconds: profileV2.data.profile.failoverCooldownSec }}s cooldown`
                    : gt`Auto-failover off`
                }
              />
              <Row
                title={gt`Autonomy · ${{ level: m(BOT_AUTONOMY_LEVEL_LABELS[profileV2.data.profile.autonomyPolicy.level]) }}`}
                detail={gt`${plural({ count: profileV2.data.profile.autonomyPolicy.requireApprovalFor.length }, { one: part`${{ count: profileV2.data.profile.autonomyPolicy.requireApprovalFor.length }} approval gate`, other: part`${{ count: profileV2.data.profile.autonomyPolicy.requireApprovalFor.length }} approval gates` })}`}
              />
            </>
          ) : null}
          {props.canUpdateProfileV2 ? (
            <SwarmBotButton
              tone="quiet"
              label={gt`Edit fallback, budget & autonomy`}
              onPress={() =>
                navigation.navigate("SwarmBotEditor", {
                  environmentId: props.environmentId,
                  botId: props.bot.id,
                })
              }
            />
          ) : null}
        </View>
      ) : null}

      <Heading>{gt`Connected apps`}</Heading>
      {catalog.error ? <Quiet>{catalog.error}</Quiet> : null}
      {catalog.isSuccess && orderedApps.length === 0 && unknownGrantedIds.length === 0 ? (
        <Quiet>{gt`No connected apps are configured on this environment.`}</Quiet>
      ) : null}
      {orderedApps.map(({ entry, granted }) => {
        const currentScope = props.bot.connectedAppScopes?.[entry.id] ?? entry.defaultScope;
        const statusLabel = m(BOT_CONNECTED_APP_STATUS_LABELS[entry.status]);
        const scopeLabel = m(BOT_CONNECTED_APP_SCOPE_LABELS[currentScope]);
        const detail =
          entry.status === "needs_config" && entry.setupHint
            ? `${statusLabel} · ${entry.setupHint}`
            : `${statusLabel} · ${scopeLabel}`;
        const detailColor =
          entry.status === "connected"
            ? palette.wing
            : entry.status === "needs_config"
              ? palette.honeyInk
              : palette.inkMuted;
        return (
          <Row
            key={entry.id}
            title={entry.name}
            detail={detail}
            detailColor={detailColor}
            onPress={
              granted && props.canUpdate
                ? () =>
                    setAppScope(entry.id, entry.name, currentScope === "write" ? "read" : "write")
                : undefined
            }
            trailing={
              <NativeSwitch
                accessibilityLabel={gt`Allow ${{ app: entry.name }} for ${{ bot: props.bot.name }}`}
                disabled={!props.canUpdate || savingAppIds.has(entry.id)}
                value={granted}
                onValueChange={(next) => void toggleApp(entry.id, next)}
              />
            }
          />
        );
      })}
      {unknownGrantedIds.map((appId) => (
        <Row
          key={appId}
          title={appId}
          detail={gt`Granted · Not in host catalog`}
          detailColor={palette.honeyInk}
          trailing={
            <NativeSwitch
              accessibilityLabel={gt`Allow ${{ app: appId }} for ${{ bot: props.bot.name }}`}
              disabled={!props.canUpdate || savingAppIds.has(appId)}
              value
              onValueChange={(next) => void toggleApp(appId, next)}
            />
          }
        />
      ))}
    </View>
  );
}
