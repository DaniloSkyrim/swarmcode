// Fork: one bot, as Swarm Bot shows it: what it waits on, its threads, its memory and its playbooks.
import {
  AuthOrchestrationOperateScope,
  DEFAULT_PROVIDER_INTERACTION_MODE,
  DEFAULT_RUNTIME_MODE,
  MessageId,
  type BotHandoff,
  type BotId,
  type BotInboxItem,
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
import { msg, useGT, useMessages } from "gt-react-native";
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
  swarmBotEnvironment,
  useBotsAcross,
  useSwarmBot,
  WAITING_KINDS,
} from "../../state/swarmBot";
import { threadEnvironment } from "../../state/threads";
import { useAtomCommand } from "../../state/use-atom-command";
import { useEnvironments } from "../../state/environments";
import {
  RUNTIME_MODE_CHOICES,
  withManagedRuntimeModeLimits,
} from "../threads/thread-settings-options";
import { useOpenLinkedThread } from "../threads/useOpenLinkedThread";
import { BotCell } from "./BotCell";
import { SwarmBotButton, SwarmBotChip } from "./SwarmBotButton";
import { settleSwarmBotCommand } from "./swarm-bot-commands";
import {
  BOT_BEE_ARCHETYPE_LABELS,
  BOT_CONNECTED_APP_SCOPE_LABELS,
  BOT_CONNECTED_APP_STATUS_LABELS,
  botStatusLine,
  formatBotRuntimeMode,
  orderBotConnectedApps,
  resolveBotModelSummary,
  toggleBotConnectedAppId,
} from "./swarm-bot-logic";
import { swarmBotActivityColor, useSwarmBotPalette } from "./swarm-bot-palette";

export type SwarmBotTarget = {
  readonly environmentId: EnvironmentId;
  readonly botId: BotId;
};

type Section = "activity" | "threads" | "memory" | "playbooks" | "access";

const SECTIONS = [
  { value: "activity", label: msg("Activity", { $context: "tab, a bot's requests and handoffs" }) },
  { value: "threads", label: msg("Threads", { $context: "tab, a bot's chat threads" }) },
  { value: "memory", label: msg("Memory", { $context: "tab, a bot's memory files" }) },
  { value: "playbooks", label: msg("Playbooks", { $context: "tab, a bot's saved routines" }) },
  {
    value: "access",
    label: msg("Access", { $context: "tab, a bot's model, mode and connected apps" }),
  },
] as const satisfies ReadonlyArray<{ readonly value: Section; readonly label: string }>;

const INBOX_KIND_LABELS = {
  permission_approval: msg("Wants your approval"),
  user_question: msg("Has a question"),
  pr_update: msg("Pull request update"),
  run_completed: msg("Finished a run"),
  run_failed: msg("A run failed"),
  handoff: msg("Handoff", { $context: "noun, work passed between bots" }),
  mention: msg("Mentioned in a thread"),
} as const satisfies Record<BotInboxItem["kind"], string>;

const HANDOFF_STATUS_LABELS = {
  pending: msg("Waiting", { $context: "handoff state" }),
  working: msg("Working", { $context: "handoff state" }),
  completed: msg("Done", { $context: "handoff state" }),
  failed: msg("Failed", { $context: "handoff state" }),
  cancelled: msg("Cancelled", { $context: "handoff state" }),
} as const satisfies Record<BotHandoff["status"], string>;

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
  const ensureMainThread = useAtomCommand(swarmBotEnvironment.ensureMainThread, {
    reportFailure: false,
  });
  const updateBot = useAtomCommand(swarmBotEnvironment.update, { reportFailure: false });
  const deleteBot = useAtomCommand(swarmBotEnvironment.delete, { reportFailure: false });
  const canUpdate = useAtomValue(swarmBotEnvironment.update.permissionAtom(environmentId));
  const canDelete = useAtomValue(swarmBotEnvironment.delete.permissionAtom(environmentId));
  const canEnsureMainThread = useAtomValue(
    swarmBotEnvironment.ensureMainThread.permissionAtom(environmentId),
  );
  const canLaunchThread = useAtomValue(
    swarmBotEnvironment.launchThread.permissionAtom(environmentId),
  );
  const canCreateHandoff = useAtomValue(
    swarmBotEnvironment.createHandoff.permissionAtom(environmentId),
  );

  if (bot === null) {
    return (
      <View
        className="flex-1 android:bg-header"
        style={Platform.OS === "android" ? undefined : { backgroundColor: palette.ground }}
      >
        <AppBar title={gt("Bot")} onBack={() => navigation.goBack()} hideBottomBorder />
        <ScreenContent backgroundColor={palette.ground}>
          <Text className="px-6 py-10 text-center text-sm" style={{ color: palette.inkMuted }}>
            {status === "loading" ? gt("Loading bot…") : gt("This bot is gone.")}
          </Text>
        </ScreenContent>
      </View>
    );
  }

  const mainThread = async (): Promise<ThreadId | null> => {
    if (bot.mainThreadId !== null) return bot.mainThreadId;
    const ensured = await settleSwarmBotCommand(
      ensureMainThread({ environmentId, input: { botId } }),
      gt("Could not open the bot's chat"),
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
  const setArchived = (next: boolean) =>
    void settleSwarmBotCommand(
      updateBot({ environmentId, input: { id: botId, archived: next } }),
      next ? gt("Could not archive the bot") : gt("Could not restore the bot"),
    );
  const confirmDelete = () =>
    Dialog.confirm({
      title: gt("Delete {name}?", { name: bot.name }),
      message: gt("Its role, memory and playbooks are deleted. Its threads stay in Swarmcode."),
      confirmText: gt("Delete bot"),
      destructive: true,
      onConfirm: () =>
        void settleSwarmBotCommand(
          deleteBot({ environmentId, input: { id: botId } }),
          gt("Could not delete the bot"),
        ).then((deleted) => {
          if (deleted !== null) navigation.goBack();
        }),
    });

  const actionItems = [
    ...(canUpdate
      ? [
          {
            id: "edit",
            title: gt("Edit bot"),
            icon: "pencil",
            onPress: () => navigation.navigate("SwarmBotEditor", { environmentId, botId }),
          },
          {
            id: "archive",
            title: archived ? gt("Restore bot") : gt("Archive bot"),
            icon: archived ? "tray.and.arrow.up" : "archivebox",
            onPress: () => setArchived(!archived),
          },
        ]
      : []),
    ...(canDelete
      ? [
          {
            id: "delete",
            title: gt("Delete bot"),
            icon: "trash",
            destructive: true,
            onPress: confirmDelete,
          },
        ]
      : []),
  ];

  const personality = resolveBotBeePersonality(bot);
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
                  title: gt("Bot actions"),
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
              activity={bot.activity}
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
            <Text
              className="text-center font-t3-medium text-sm"
              style={{ color: swarmBotActivityColor(bot.activity, palette) }}
            >
              {botStatusLine(bot, m)}
            </Text>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={gt("Inspect model, runtime mode and connected apps")}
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
                label={m(BOT_BEE_ARCHETYPE_LABELS[personality.archetype])}
                dotColor={personality.wingPalette.swatch}
              />
              <ContextPill label={modelSummary.label} />
              <ContextPill label={runtimeModeLabel} />
              <ContextPill
                label={
                  grantedAppsCount === 0
                    ? gt("No apps")
                    : gt("{count, plural, one {{count} app} other {{count} apps}}", {
                        count: grantedAppsCount,
                      })
                }
              />
            </Pressable>
          </View>
          {archived ? (
            canUpdate ? (
              <SwarmBotButton label={gt("Restore bot")} onPress={() => setArchived(false)} />
            ) : null
          ) : (
            <View style={{ gap: 10 }}>
              {bot.mainThreadId !== null || canEnsureMainThread ? (
                <SwarmBotButton
                  label={gt("Open chat")}
                  loading={opening}
                  onPress={() => void openChat()}
                />
              ) : null}
              {canLaunchThread || canCreateHandoff ? (
                <View style={{ flexDirection: "row", gap: 10 }}>
                  {canLaunchThread ? (
                    <SwarmBotButton
                      flex
                      tone="quiet"
                      label={gt("Give a task")}
                      onPress={() => navigation.navigate("SwarmBotTask", { environmentId, botId })}
                    />
                  ) : null}
                  {canCreateHandoff ? (
                    <SwarmBotButton
                      flex
                      tone="quiet"
                      label={gt("Hand off")}
                      onPress={() =>
                        navigation.navigate("SwarmBotHandoff", { environmentId, botId })
                      }
                    />
                  ) : null}
                </View>
              ) : null}
            </View>
          )}
          <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
            {SECTIONS.map((option) => (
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
            <BotPlaybooks bot={bot} environmentId={environmentId} mainThread={mainThread} />
          ) : (
            <BotAccess
              bot={bot}
              environmentId={environmentId}
              canUpdate={canUpdate && !archived}
              globalDefaultModelSelection={botSettings.data?.settings.defaultModelSelection ?? null}
            />
          )}
        </ScrollView>
      </ScreenContent>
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
  const m = useMessages();
  const palette = useSwarmBotPalette();
  const openThread = useOpenLinkedThread();
  const { environments } = useEnvironments();
  const environment = environments.filter((entry) => entry.environmentId === props.environmentId);
  const bots = useBotsAcross(environment)[0]?.result;
  const inbox = useEnvironmentQuery(
    swarmBotEnvironment.inbox({
      environmentId: props.environmentId,
      input: { botId: props.bot.id, status: "pending" },
    }),
  );
  const handoffs = useEnvironmentQuery(
    swarmBotEnvironment.handoffs({
      environmentId: props.environmentId,
      input: { botId: props.bot.id },
    }),
  );
  const dismiss = useAtomCommand(swarmBotEnvironment.dismissInbox, { reportFailure: false });
  const canDismiss = useAtomValue(
    swarmBotEnvironment.dismissInbox.permissionAtom(props.environmentId),
  );
  const [dismissingIds, setDismissingIds] = useState<ReadonlySet<string>>(() => new Set());
  const dismissingRef = useRef<Set<string>>(new Set());
  const handleDismiss = async (item: BotInboxItem) => {
    const id = String(item.id);
    if (dismissingRef.current.has(id)) return;
    dismissingRef.current.add(id);
    setDismissingIds(new Set(dismissingRef.current));
    await settleSwarmBotCommand(
      dismiss({
        environmentId: props.environmentId,
        input: { botId: props.bot.id, itemId: item.id },
      }),
      gt("Could not dismiss the update"),
    );
    dismissingRef.current.delete(id);
    setDismissingIds(new Set(dismissingRef.current));
  };
  const handleOf = (botId: BotId) =>
    bots?._tag === "Success"
      ? (bots.value.bots.find((candidate) => candidate.id === botId)?.handle ?? null)
      : null;
  const open = (threadId: string) =>
    openThread({ environmentId: String(props.environmentId), threadId });
  const items = inbox.data?.items ?? [];
  const asks = items.filter((item) => WAITING_KINDS.includes(item.kind));
  const news = items.filter((item) => !WAITING_KINDS.includes(item.kind));
  const handoffList = handoffs.data?.handoffs ?? [];
  return (
    <View style={{ gap: 8 }}>
      {inbox.error ? <Quiet>{inbox.error}</Quiet> : null}
      {asks.length + news.length === 0 && inbox.isSuccess ? (
        <Quiet>{gt("Nothing waits on you.")}</Quiet>
      ) : null}
      {asks.map((item) => (
        <Row
          key={item.id}
          title={item.title}
          detail={m(INBOX_KIND_LABELS[item.kind])}
          detailColor={palette.honeyInk}
          timestamp={item.createdAt}
          onPress={() => open(String(item.threadId))}
        />
      ))}
      {news.map((item) => (
        <Row
          key={item.id}
          title={item.title}
          detail={item.summary ?? m(INBOX_KIND_LABELS[item.kind])}
          timestamp={item.createdAt}
          onPress={() => open(String(item.threadId))}
          trailing={
            canDismiss ? (
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={gt("Dismiss {title}", { title: item.title })}
                disabled={dismissingIds.has(String(item.id))}
                hitSlop={8}
                onPress={() => void handleDismiss(item)}
              >
                <Text className="font-t3-medium text-xs" style={{ color: palette.inkMuted }}>
                  {gt("Dismiss")}
                </Text>
              </Pressable>
            ) : undefined
          }
        />
      ))}
      {handoffList.length === 0 ? null : (
        <>
          <Heading>{gt("Handoffs")}</Heading>
          {handoffList.map((handoff) => {
            const outgoing = handoff.fromBotId === props.bot.id;
            const other = handleOf(outgoing ? handoff.toBotId : handoff.fromBotId);
            const direction = outgoing
              ? other === null
                ? gt("Handed to another bot")
                : gt("Handed to @{handle}", { handle: other })
              : other === null
                ? gt("From another bot")
                : gt("From @{handle}", { handle: other });
            const target = handoff.targetThreadId ?? handoff.sourceThreadId;
            return (
              <Row
                key={handoff.id}
                title={handoff.prompt}
                detail={`${direction}, ${m(HANDOFF_STATUS_LABELS[handoff.status])}`}
                timestamp={handoff.updatedAt}
                onPress={() => open(String(target))}
              />
            );
          })}
        </>
      )}
    </View>
  );
}

function BotThreads(props: SectionProps) {
  const gt = useGT();
  const palette = useSwarmBotPalette();
  const openThread = useOpenLinkedThread();
  const managed = useEnvironmentQuery(
    swarmBotEnvironment.managedThreads({
      environmentId: props.environmentId,
      input: { botId: props.bot.id },
    }),
  );
  const shells = useThreadShells();
  const ids = new Set<string>([
    ...(props.bot.mainThreadId === null ? [] : [String(props.bot.mainThreadId)]),
    ...(managed.data?.threadIds ?? []).map(String),
  ]);
  const threads = shells
    .filter(
      (shell) =>
        shell.environmentId === props.environmentId &&
        shell.archivedAt === null &&
        (ids.has(String(shell.id)) || shell.source.managedByBotId === props.bot.id),
    )
    .sort((left, right) =>
      String(left.id) === String(props.bot.mainThreadId)
        ? -1
        : String(right.id) === String(props.bot.mainThreadId)
          ? 1
          : right.updatedAt.localeCompare(left.updatedAt),
    );
  if (managed.error) return <Quiet>{managed.error}</Quiet>;
  if (threads.length === 0) return <Quiet>{gt("No threads yet. Give the bot a task.")}</Quiet>;
  return (
    <View style={{ gap: 8 }}>
      {threads.map((thread) => {
        const running =
          thread.runtime?.status === "running" ||
          thread.runtime?.status === "starting" ||
          thread.runtime?.status === "preparing";
        const waiting = thread.hasPendingApprovals || thread.hasPendingUserInput;
        return (
          <Row
            key={thread.id}
            title={thread.title}
            detail={
              String(thread.id) === String(props.bot.mainThreadId)
                ? gt("Main chat")
                : waiting
                  ? gt("Waiting for you")
                  : running
                    ? gt("Working", { $context: "thread state" })
                    : null
            }
            detailColor={waiting ? palette.honeyInk : running ? palette.wing : undefined}
            timestamp={thread.updatedAt}
            onPress={() =>
              openThread({
                environmentId: String(props.environmentId),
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
  return (
    <View style={{ gap: 8 }}>
      {memory.data?.identityDrift ? (
        <Text className="text-sm" style={{ color: palette.honeyInk }}>
          {gt(
            "IDENTITY.md changed outside Swarmcode. Open it to keep the new text or the bot's role.",
          )}
        </Text>
      ) : null}
      {memory.error ? <Quiet>{memory.error}</Quiet> : null}
      {memory.isSuccess && files.length === 0 ? <Quiet>{gt("No memory yet.")}</Quiet> : null}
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
          label={gt("Add a memory note")}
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
}

function BotPlaybooks(
  props: SectionProps & { readonly mainThread: () => Promise<ThreadId | null> },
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
  const routines = (tasks.data?.tasks ?? []).filter((task) => task.managedByBotId === props.bot.id);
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
        gt("Could not run the playbook"),
      );
      if (started !== null) {
        Dialog.alert(
          gt("Playbook sent"),
          gt("{title} runs in the bot's main chat.", { title: playbook.title }),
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
        <Quiet>{gt("No playbooks yet. A playbook is a set of steps the bot can run again.")}</Quiet>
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
            props.bot.archivedAt === null && canRunPlaybook ? (
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={gt("Run {title}", { title: playbook.title })}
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
                  {gt("Run", { $context: "verb, runs a playbook now" })}
                </Text>
              </Pressable>
            ) : null
          }
        />
      ))}
      {canSavePlaybook ? (
        <SwarmBotButton
          tone="quiet"
          label={gt("New playbook")}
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
          <Heading>{gt("Routines")}</Heading>
          {routines.map((task) => (
            <Row
              key={task.id}
              title={task.title}
              detail={
                task.enabled ? gt("On a schedule") : gt("Paused", { $context: "routine state" })
              }
              {...(canRunRoutine
                ? {
                    onPress: () =>
                      void settleSwarmBotCommand(
                        runNow({ environmentId: props.environmentId, input: { id: task.id } }),
                        gt("Could not run the routine"),
                      ),
                  }
                : {})}
              trailing={
                <NativeSwitch
                  accessibilityLabel={gt("Run {title} on its schedule", { title: task.title })}
                  disabled={!canToggleRoutine}
                  value={task.enabled}
                  onValueChange={(enabled) =>
                    void settleSwarmBotCommand(
                      setEnabled({
                        environmentId: props.environmentId,
                        input: { id: task.id, enabled },
                      }),
                      gt("Could not update the routine"),
                    )
                  }
                />
              }
            />
          ))}
          {canRunRoutine ? (
            <Text className="text-xs" style={{ color: palette.inkMuted }}>
              {gt("Tap a routine to run it now.")}
            </Text>
          ) : null}
        </>
      )}
    </View>
  );
}

function BotAccess(
  props: SectionProps & {
    readonly canUpdate: boolean;
    readonly globalDefaultModelSelection: ModelSelection | null;
  },
) {
  const gt = useGT();
  const m = useMessages();
  const palette = useSwarmBotPalette();
  const serverConfig = useEnvironmentServerConfig(props.environmentId);
  const catalog = useEnvironmentQuery(
    swarmBotEnvironment.connectedAppsCatalog({ environmentId: props.environmentId, input: {} }),
  );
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
      gt("Could not update the bot's model"),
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
      gt("Could not update the bot's runtime mode"),
    );
    setSavingMode(false);
  };

  const toggleApp = async (appId: string, granted: boolean) => {
    if (!props.canUpdate || savingAppsRef.current.has(appId)) return;
    savingAppsRef.current.add(appId);
    setSavingAppIds(new Set(savingAppsRef.current));
    const nextIds = toggleBotConnectedAppId(props.bot.connectedAppIds, appId, granted);
    await settleSwarmBotCommand(
      updateBot({
        environmentId: props.environmentId,
        input: { id: props.bot.id, connectedAppIds: [...nextIds] },
      }),
      gt("Could not update connected apps"),
    );
    savingAppsRef.current.delete(appId);
    setSavingAppIds(new Set(savingAppsRef.current));
  };

  const orderedApps = orderBotConnectedApps(catalog.data?.apps ?? [], props.bot.connectedAppIds);
  const catalogIds = new Set((catalog.data?.apps ?? []).map((entry) => entry.id));
  const unknownGrantedIds = props.bot.connectedAppIds.filter((id) => !catalogIds.has(id));

  return (
    <View style={{ gap: 10 }}>
      <Heading>{gt("Model")}</Heading>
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
                ? gt("Close", { $context: "verb, closes inline model picker" })
                : gt("Change", { $context: "verb, opens inline model picker" })}
            </Text>
          ) : undefined
        }
      />
      {modelPickerOpen && props.canUpdate ? (
        <View style={{ gap: 6, paddingLeft: 8 }}>
          <Row
            title={gt("Use default model")}
            detail={gt("Inherits the hive or workspace default.")}
            detailColor={props.bot.preferredModelSelection === null ? palette.honeyInk : undefined}
            onPress={() => void selectModel(null)}
            trailing={
              props.bot.preferredModelSelection === null ? (
                <Text className="font-t3-bold text-xs" style={{ color: palette.honeyInk }}>
                  {gt("Selected")}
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
                      {gt("Selected")}
                    </Text>
                  ) : undefined
                }
              />
            );
          })}
        </View>
      ) : null}

      <Heading>{gt("Runtime mode")}</Heading>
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
            ? gt("Uses the workspace default runtime mode.")
            : m(
                RUNTIME_MODE_CHOICES.find((choice) => choice.mode === props.bot.defaultRuntimeMode)
                  ?.description ?? msg("Custom runtime mode."),
              )}
        </Text>
        <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
          <SwarmBotChip
            label={gt("Default", { $context: "bot runtime mode inherited from workspace" })}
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

      <Heading>{gt("Connected apps")}</Heading>
      {catalog.error ? <Quiet>{catalog.error}</Quiet> : null}
      {catalog.isSuccess && orderedApps.length === 0 && unknownGrantedIds.length === 0 ? (
        <Quiet>{gt("No connected apps are configured on this environment.")}</Quiet>
      ) : null}
      {orderedApps.map(({ entry, granted }) => {
        const statusLabel = m(BOT_CONNECTED_APP_STATUS_LABELS[entry.status]);
        const scopeLabel = m(BOT_CONNECTED_APP_SCOPE_LABELS[entry.defaultScope]);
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
            trailing={
              <NativeSwitch
                accessibilityLabel={gt("Allow {app} for {bot}", {
                  app: entry.name,
                  bot: props.bot.name,
                })}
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
          detail={gt("Granted · Not in host catalog")}
          detailColor={palette.honeyInk}
          trailing={
            <NativeSwitch
              accessibilityLabel={gt("Allow {app} for {bot}", {
                app: appId,
                bot: props.bot.name,
              })}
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
