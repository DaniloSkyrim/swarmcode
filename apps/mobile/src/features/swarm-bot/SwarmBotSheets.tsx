// Fork: quick sheet to give a bot a task in its main chat, optionally scoping a project.
import { useAtomValue } from "@effect/atom-react";
import {
  AuthOrchestrationOperateScope,
  DEFAULT_PROVIDER_INTERACTION_MODE,
  DEFAULT_RUNTIME_MODE,
  MessageId,
  type BotSummary,
  type ProjectId,
} from "@t3tools/contracts";
import { useNavigation, type StaticScreenProps } from "@react-navigation/native";
import { useGT } from "gt-react-native";
import { useState, type ReactNode } from "react";
import { View } from "react-native";

import { AppText as Text, AppTextInput as TextInput } from "../../components/ui/AppText";
import { FitSheet } from "../../components/ui/FitSheet";
import { SheetHeader } from "../../components/ui/SheetHeader";
import { uuidv4 } from "../../lib/uuid";
import { useProjects, useThreadShells } from "../../state/entities";
import { useEnvironmentScope } from "../../state/session";
import { swarmBotEnvironment, useSwarmBot } from "../../state/swarmBot";
import { threadEnvironment } from "../../state/threads";
import { useAtomCommand } from "../../state/use-atom-command";
import { useOpenLinkedThread } from "../threads/useOpenLinkedThread";
import { SwarmBotChip } from "./SwarmBotButton";
import { settleSwarmBotCommand } from "./swarm-bot-commands";
import { useSwarmBotPalette } from "./swarm-bot-palette";
import type { SwarmBotTarget } from "./SwarmBotRouteScreen";

function BotSheet(props: {
  readonly bot: BotSummary | null;
  readonly title: string;
  readonly confirmLabel: string;
  readonly canConfirm: boolean;
  readonly busy: boolean;
  readonly onConfirm: () => void;
  readonly children: ReactNode;
}) {
  const navigation = useNavigation();
  return (
    <FitSheet
      avoidsKeyboard
      header={
        <SheetHeader
          title={props.title}
          {...(props.bot ? { subtitle: `@${props.bot.handle}` } : {})}
          onCancel={() => navigation.goBack()}
          dismissDisabled={props.busy}
          confirm={{
            label: props.confirmLabel,
            onPress: props.onConfirm,
            disabled: !props.canConfirm,
            loading: props.busy,
          }}
        />
      }
      keyboardShouldPersistTaps="handled"
      contentContainerClassName="px-4 pt-4"
    >
      <View style={{ gap: 16 }} pointerEvents={props.busy ? "none" : "auto"}>
        {props.children}
      </View>
    </FitSheet>
  );
}

function Label(props: { readonly children: string }) {
  const palette = useSwarmBotPalette();
  return (
    <Text className="font-t3-medium text-sm" style={{ color: palette.ink }}>
      {props.children}
    </Text>
  );
}

/** Sends a task prompt into the bot's main chat so the bot can work or delegate it. */
export function SwarmBotTaskRouteScreen({ route }: StaticScreenProps<SwarmBotTarget>) {
  const { environmentId, botId } = route.params;
  const gt = useGT();
  const navigation = useNavigation();
  const openThread = useOpenLinkedThread();
  const palette = useSwarmBotPalette();
  const { bot } = useSwarmBot(environmentId, botId);
  const shells = useThreadShells();
  const ensureMainThread = useAtomCommand(swarmBotEnvironment.ensureMainThread, {
    reportFailure: false,
  });
  const startTurn = useAtomCommand(threadEnvironment.startTurn, { reportFailure: false });
  const canStartTurn = useEnvironmentScope(environmentId, AuthOrchestrationOperateScope);
  const canEnsureMainThread = useAtomValue(
    swarmBotEnvironment.ensureMainThread.permissionAtom(environmentId),
  );
  const canSend =
    bot !== null && canStartTurn && (bot.mainThreadId !== null || canEnsureMainThread);
  const projects = useProjects().filter(
    (project) => project.environmentId === environmentId && project.archivedAt == null,
  );
  const assigned = bot?.assignedProjectIds ?? [];
  // The bot's own projects lead; the rest follow. filter() already copied the array.
  const ordered = projects.sort(
    (left, right) => Number(assigned.includes(right.id)) - Number(assigned.includes(left.id)),
  );
  const [projectId, setProjectId] = useState<ProjectId | null>(null);
  const chosen = projectId ?? ordered[0]?.id ?? null;
  const chosenProject = ordered.find((project) => project.id === chosen) ?? null;
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);

  const start = async () => {
    if (busy || !canSend || bot === null || message.trim() === "") return;
    setBusy(true);
    const threadId =
      bot.mainThreadId ??
      (
        await settleSwarmBotCommand(
          ensureMainThread({ environmentId, input: { botId } }),
          gt`Could not open the bot's chat`,
        )
      )?.threadId ??
      null;
    if (threadId === null) {
      setBusy(false);
      return;
    }
    const shell = shells.find(
      (candidate) => candidate.environmentId === environmentId && candidate.id === threadId,
    );
    const trimmed = message.trim();
    const promptText =
      chosenProject === null ? trimmed : `Project: ${chosenProject.title}\n\n${trimmed}`;
    const started = await settleSwarmBotCommand(
      startTurn({
        environmentId,
        input: {
          threadId,
          message: {
            messageId: MessageId.make(uuidv4()),
            role: "user",
            text: promptText,
            attachments: [],
          },
          runtimeMode: shell?.runtimeMode ?? bot.defaultRuntimeMode ?? DEFAULT_RUNTIME_MODE,
          interactionMode: shell?.interactionMode ?? DEFAULT_PROVIDER_INTERACTION_MODE,
          dispatchMode: "queue",
          createdAt: new Date().toISOString(),
        },
      }),
      gt`Could not start the task`,
    );
    setBusy(false);
    if (started === null) return;
    navigation.goBack();
    openThread({ environmentId: String(environmentId), threadId: String(threadId) });
  };

  return (
    <BotSheet
      bot={bot}
      title={gt`Give a task`}
      confirmLabel={gt`Start`}
      canConfirm={canSend && message.trim() !== ""}
      busy={busy}
      onConfirm={() => void start()}
    >
      {ordered.length === 0 ? (
        <Text className="text-sm" style={{ color: palette.inkMuted }}>
          {gt`Add a project to this environment first. A task runs inside a project.`}
        </Text>
      ) : (
        <View style={{ gap: 8 }}>
          <Label>{gt`Project`}</Label>
          <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
            {ordered.map((project) => (
              <SwarmBotChip
                key={project.id}
                label={project.title}
                selected={project.id === chosen}
                onPress={() => setProjectId(project.id)}
              />
            ))}
          </View>
        </View>
      )}
      <View style={{ gap: 8 }}>
        <Label>{gt`Task`}</Label>
        <TextInput
          value={message}
          onChangeText={setMessage}
          multiline
          autoFocus
          textAlignVertical="top"
          style={{ minHeight: 120 }}
          placeholder={gt`Fix the flaky login test and open a pull request.`}
          accessibilityLabel={gt`Task`}
        />
      </View>
    </BotSheet>
  );
}
