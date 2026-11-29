// Fork: the two quick sheets of a bot: give it a task in a project, or hand its work to another bot.
import { useAtomValue } from "@effect/atom-react";
import type { BotSummary, ProjectId } from "@t3tools/contracts";
import { useNavigation, type StaticScreenProps } from "@react-navigation/native";
import { useGT } from "gt-react-native";
import { useState, type ReactNode } from "react";
import { View } from "react-native";

import { AppText as Text, AppTextInput as TextInput } from "../../components/ui/AppText";
import * as Dialog from "../../components/ui/Dialog";
import { FitSheet } from "../../components/ui/FitSheet";
import { SheetHeader } from "../../components/ui/SheetHeader";
import { useProjects } from "../../state/entities";
import { swarmBotEnvironment, useSwarmBot } from "../../state/swarmBot";
import { useAtomCommand } from "../../state/use-atom-command";
import { useOpenLinkedThread } from "../threads/useOpenLinkedThread";
import { BotCell } from "./BotCell";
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
      contentContainerStyle={{ paddingHorizontal: 16, paddingTop: 16, paddingBottom: 20 }}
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

/** Starts a new thread in which the bot works on one task. */
export function SwarmBotTaskRouteScreen({ route }: StaticScreenProps<SwarmBotTarget>) {
  const { environmentId, botId } = route.params;
  const gt = useGT();
  const navigation = useNavigation();
  const openThread = useOpenLinkedThread();
  const palette = useSwarmBotPalette();
  const { bot } = useSwarmBot(environmentId, botId);
  const launch = useAtomCommand(swarmBotEnvironment.launchThread, { reportFailure: false });
  const canLaunch = useAtomValue(swarmBotEnvironment.launchThread.permissionAtom(environmentId));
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
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);

  const start = async () => {
    if (busy || !canLaunch || chosen === null || message.trim() === "") return;
    setBusy(true);
    const launched = await settleSwarmBotCommand(
      launch({ environmentId, input: { botId, projectId: chosen, message: message.trim() } }),
      gt("Could not start the task"),
    );
    setBusy(false);
    if (launched === null) return;
    navigation.goBack();
    openThread({ environmentId: String(environmentId), threadId: String(launched.threadId) });
  };

  return (
    <BotSheet
      bot={bot}
      title={gt("Give a task")}
      confirmLabel={gt("Start")}
      canConfirm={canLaunch && chosen !== null && message.trim() !== ""}
      busy={busy}
      onConfirm={() => void start()}
    >
      {ordered.length === 0 ? (
        <Text className="text-sm" style={{ color: palette.inkMuted }}>
          {gt("Add a project to this environment first. A task runs inside a project.")}
        </Text>
      ) : (
        <View style={{ gap: 8 }}>
          <Label>{gt("Project")}</Label>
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
        <Label>{gt("Task")}</Label>
        <TextInput
          value={message}
          onChangeText={setMessage}
          multiline
          autoFocus
          textAlignVertical="top"
          style={{ minHeight: 120 }}
          placeholder={gt("Fix the flaky login test and open a pull request.")}
          accessibilityLabel={gt("Task")}
        />
      </View>
    </BotSheet>
  );
}

/** Passes the bot's main chat on to another bot, with a note on what to do next. */
export function SwarmBotHandoffRouteScreen({ route }: StaticScreenProps<SwarmBotTarget>) {
  const { environmentId, botId } = route.params;
  const gt = useGT();
  const navigation = useNavigation();
  const palette = useSwarmBotPalette();
  const { bot } = useSwarmBot(environmentId, botId);
  const ensureMainThread = useAtomCommand(swarmBotEnvironment.ensureMainThread, {
    reportFailure: false,
  });
  const createHandoff = useAtomCommand(swarmBotEnvironment.createHandoff, {
    reportFailure: false,
  });
  const canHandoff = useAtomValue(swarmBotEnvironment.createHandoff.permissionAtom(environmentId));
  const canEnsureMainThread = useAtomValue(
    swarmBotEnvironment.ensureMainThread.permissionAtom(environmentId),
  );
  const canConfirmHandoff = canHandoff && (bot?.mainThreadId !== null || canEnsureMainThread);
  const list = useAtomValue(swarmBotEnvironment.live({ environmentId, input: {} }));
  const others =
    list._tag === "Success"
      ? list.value.bots.filter((other) => other.id !== botId && other.archivedAt === null)
      : [];
  const [toBotId, setToBotId] = useState<BotSummary["id"] | null>(null);
  const target = others.find((other) => other.id === toBotId) ?? null;
  const [prompt, setPrompt] = useState("");
  const [busy, setBusy] = useState(false);

  const handOff = async () => {
    if (busy || !canConfirmHandoff || bot === null || target === null || prompt.trim() === "")
      return;
    setBusy(true);
    const sourceThreadId =
      bot.mainThreadId ??
      (
        await settleSwarmBotCommand(
          ensureMainThread({ environmentId, input: { botId } }),
          gt("Could not open the bot's chat"),
        )
      )?.threadId ??
      null;
    const created =
      sourceThreadId === null
        ? null
        : await settleSwarmBotCommand(
            createHandoff({
              environmentId,
              input: {
                fromBotId: botId,
                toBotId: target.id,
                sourceThreadId,
                prompt: prompt.trim(),
              },
            }),
            gt("Could not hand off the work"),
          );
    setBusy(false);
    if (created === null) return;
    navigation.goBack();
    Dialog.alert(gt("Handed to @{handle}", { handle: target.handle }));
  };

  return (
    <BotSheet
      bot={bot}
      title={gt("Hand off")}
      confirmLabel={gt("Hand off")}
      canConfirm={canConfirmHandoff && bot !== null && target !== null && prompt.trim() !== ""}
      busy={busy}
      onConfirm={() => void handOff()}
    >
      {others.length === 0 ? (
        <Text className="text-sm" style={{ color: palette.inkMuted }}>
          {gt("There is no other bot to take this work. Create one first.")}
        </Text>
      ) : (
        <View style={{ gap: 8 }}>
          <Label>{gt("To", { $context: "the bot that takes over the work" })}</Label>
          <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
            {others.map((other) => (
              <SwarmBotChip
                key={other.id}
                label={`@${other.handle}`}
                selected={other.id === toBotId}
                onPress={() => setToBotId(other.id)}
                leading={<BotCell avatar={other.avatar} size={18} />}
              />
            ))}
          </View>
        </View>
      )}
      <View style={{ gap: 8 }}>
        <Label>{gt("What to do next")}</Label>
        <TextInput
          value={prompt}
          onChangeText={setPrompt}
          multiline
          textAlignVertical="top"
          style={{ minHeight: 110 }}
          placeholder={gt("Review the changes and ship them if the tests pass.")}
          accessibilityLabel={gt("What to do next")}
        />
        <Text className="text-xs" style={{ color: palette.inkMuted }}>
          {gt("The other bot reads this bot's chat and picks up from there.")}
        </Text>
      </View>
    </BotSheet>
  );
}
