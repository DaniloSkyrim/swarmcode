// Fork: create or edit a bot: how it looks, what it is called, and the role it plays.
import { useAtomValue } from "@effect/atom-react";
import type { BotAvatar, BotId, EnvironmentId, ProjectId } from "@t3tools/contracts";
import { StackActions, useNavigation, type StaticScreenProps } from "@react-navigation/native";
import { useGT } from "gt-react-native";
import { useState } from "react";
import { Platform, Pressable, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { AppBar } from "../../components/ui/AppBar";
import { AppText as Text, AppTextInput as TextInput } from "../../components/ui/AppText";
import { ScreenContent } from "../../components/ui/ScreenContent";
import { SegmentedControl } from "../../components/ui/SegmentedControl";
import { NativeScrollView as ScrollView } from "../../native/NativeScrollViewMarker";
import { useProjects } from "../../state/entities";
import { swarmBotEnvironment, useSwarmBot } from "../../state/swarmBot";
import { useAtomCommand } from "../../state/use-atom-command";
import { BotCell } from "./BotCell";
import { SwarmBotButton, SwarmBotChip } from "./SwarmBotButton";
import { settleSwarmBotCommand } from "./swarm-bot-commands";
import { botMonogram, isValidBotHandle, slugifyBotHandle } from "./swarm-bot-logic";
import {
  SWARM_BOT_CELL_COLORS,
  swarmBotCellColorName,
  useSwarmBotPalette,
  type SwarmBotCellColor,
} from "./swarm-bot-palette";

export type SwarmBotEditorTarget = {
  readonly environmentId: EnvironmentId;
  /** Absent to create a bot. */
  readonly botId?: BotId;
  /** Start from Hatch, R3 Code's bot that designs bots. */
  readonly hatch?: boolean;
};

const EMOJIS = ["🐝", "🤖", "🦉", "🦊", "🐙", "🛠️", "🧪", "📦"] as const;

interface Draft {
  readonly name: string;
  readonly handle: string;
  readonly handleTouched: boolean;
  readonly title: string;
  readonly description: string;
  readonly rolePrompt: string;
  readonly avatarKind: BotAvatar["kind"];
  readonly emoji: string;
  readonly color: SwarmBotCellColor;
  readonly projectIds: ReadonlyArray<ProjectId>;
}

export function SwarmBotEditorRouteScreen({ route }: StaticScreenProps<SwarmBotEditorTarget>) {
  const { environmentId, botId } = route.params;
  return botId === undefined ? (
    <BotEditor environmentId={environmentId} hatch={route.params.hatch === true} initial={null} />
  ) : (
    <ExistingBotEditor environmentId={environmentId} botId={botId} />
  );
}

function ExistingBotEditor(props: {
  readonly environmentId: EnvironmentId;
  readonly botId: BotId;
}) {
  const { bot, status } = useSwarmBot(props.environmentId, props.botId);
  if (bot === null) return <EditorLoading failed={status === "error"} />;
  return <BotEditor key={bot.id} environmentId={props.environmentId} hatch={false} initial={bot} />;
}

function EditorLoading(props: { readonly failed: boolean }) {
  const gt = useGT();
  const navigation = useNavigation();
  const palette = useSwarmBotPalette();
  return (
    <View
      className="flex-1 android:bg-header"
      style={Platform.OS === "android" ? undefined : { backgroundColor: palette.ground }}
    >
      <AppBar title={gt("Edit bot")} onBack={() => navigation.goBack()} hideBottomBorder />
      <ScreenContent backgroundColor={palette.ground}>
        <Text className="px-6 py-10 text-center text-sm" style={{ color: palette.inkMuted }}>
          {props.failed ? gt("This bot is gone.") : gt("Loading bot…")}
        </Text>
      </ScreenContent>
    </View>
  );
}

function BotEditor(props: {
  readonly environmentId: EnvironmentId;
  readonly hatch: boolean;
  readonly initial: ReturnType<typeof useSwarmBot>["bot"];
}) {
  const gt = useGT();
  const navigation = useNavigation();
  const palette = useSwarmBotPalette();
  const insets = useSafeAreaInsets();
  const create = useAtomCommand(swarmBotEnvironment.create, { reportFailure: false });
  const update = useAtomCommand(swarmBotEnvironment.update, { reportFailure: false });
  const canCreate = useAtomValue(swarmBotEnvironment.create.permissionAtom(props.environmentId));
  const canUpdate = useAtomValue(swarmBotEnvironment.update.permissionAtom(props.environmentId));
  const canSave = props.initial === null ? canCreate : canUpdate;
  const projects = useProjects().filter(
    (project) => project.environmentId === props.environmentId && project.archivedAt == null,
  );
  const { initial } = props;
  const [saving, setSaving] = useState(false);
  const [draft, setDraft] = useState<Draft>(() =>
    initial !== null
      ? {
          name: initial.name,
          handle: initial.handle,
          handleTouched: true,
          title: initial.title ?? "",
          description: initial.description ?? "",
          rolePrompt: initial.rolePrompt,
          avatarKind: initial.avatar.kind,
          emoji: initial.avatar.kind === "emoji" ? initial.avatar.value : EMOJIS[0],
          color: swarmBotCellColorName(initial.avatar.color),
          projectIds: initial.assignedProjectIds,
        }
      : {
          name: props.hatch ? "Hatch" : "",
          handle: props.hatch ? "hatch" : "",
          handleTouched: props.hatch,
          title: props.hatch ? gt("Bot designer") : "",
          description: props.hatch
            ? gt("Designs bots and reviews the fleet for friction and waste.")
            : "",
          rolePrompt: "",
          avatarKind: props.hatch ? "icon" : "monogram",
          emoji: EMOJIS[0],
          color: props.hatch ? "success" : "warning",
          projectIds: [],
        },
  );
  const patch = (next: Partial<Draft>) => setDraft((current) => ({ ...current, ...next }));
  // The Hatch template sets its own name, handle and role on the server.
  const templated = props.hatch && initial === null;
  const avatar: BotAvatar = {
    kind: draft.avatarKind,
    value:
      draft.avatarKind === "emoji"
        ? draft.emoji
        : draft.avatarKind === "monogram"
          ? botMonogram(draft.name)
          : initial?.avatar.kind === "icon"
            ? initial.avatar.value
            : props.hatch
              ? "flask-conical"
              : "bot",
    color: draft.color,
  };
  const name = draft.name.trim();
  const handle = draft.handle.trim();
  const problem =
    name.length === 0
      ? gt("Give the bot a name.")
      : !isValidBotHandle(handle)
        ? gt("A handle uses lowercase letters, digits, dashes or underscores, 32 at most.")
        : null;

  const save = async () => {
    if (saving || problem !== null || !canSave) return;
    setSaving(true);
    const fields = {
      name,
      handle,
      title: draft.title.trim() || null,
      description: draft.description.trim() || null,
      ...(templated ? {} : { rolePrompt: draft.rolePrompt }),
      avatar,
      assignedProjectIds: draft.projectIds,
    };
    if (initial !== null) {
      const saved = await settleSwarmBotCommand(
        update({ environmentId: props.environmentId, input: { id: initial.id, ...fields } }),
        gt("Could not save the bot"),
      );
      setSaving(false);
      if (saved !== null) navigation.goBack();
      return;
    }
    const created = await settleSwarmBotCommand(
      create({
        environmentId: props.environmentId,
        input: { ...fields, ...(props.hatch ? { template: "hatch" as const } : {}) },
      }),
      gt("Could not create the bot"),
    );
    setSaving(false);
    if (created !== null) {
      navigation.dispatch(
        StackActions.replace("SwarmBot", {
          environmentId: props.environmentId,
          botId: created.bot.id,
        }),
      );
    }
  };

  const field = (label: string, input: React.ReactNode, hint?: string) => (
    <View style={{ gap: 6 }}>
      <Text className="font-t3-medium text-sm" style={{ color: palette.ink }}>
        {label}
      </Text>
      {input}
      {hint ? (
        <Text className="text-xs" style={{ color: palette.inkMuted }}>
          {hint}
        </Text>
      ) : null}
    </View>
  );

  return (
    <View
      className="flex-1 android:bg-header"
      style={Platform.OS === "android" ? undefined : { backgroundColor: palette.ground }}
    >
      <AppBar
        title={initial === null ? gt("New bot") : gt("Edit bot")}
        onBack={() => navigation.goBack()}
        hideBottomBorder
      />
      <ScreenContent backgroundColor={palette.ground}>
        <ScrollView
          style={{ backgroundColor: palette.ground }}
          keyboardShouldPersistTaps="handled"
          automaticallyAdjustKeyboardInsets
          contentContainerStyle={{
            width: "100%",
            maxWidth: 720,
            alignSelf: "center",
            padding: 16,
            paddingBottom: insets.bottom + 96,
            gap: 18,
          }}
        >
          <View style={{ alignItems: "center", gap: 14 }}>
            <BotCell avatar={avatar} size={84} />
            <View style={{ flexDirection: "row", gap: 10 }}>
              {SWARM_BOT_CELL_COLORS.map((color) => (
                <Pressable
                  key={color}
                  accessibilityRole="radio"
                  accessibilityState={{ selected: draft.color === color }}
                  accessibilityLabel={gt("Cell colour {color}", { color })}
                  hitSlop={4}
                  onPress={() => patch({ color })}
                  style={{
                    padding: 2,
                    borderRadius: 999,
                    borderWidth: 2,
                    borderColor: draft.color === color ? palette.ink : "transparent",
                  }}
                >
                  <BotCell avatar={{ kind: "icon", value: "bot", color }} size={26} />
                </Pressable>
              ))}
            </View>
            <SegmentedControl
              options={[
                { value: "monogram", label: gt("Initials") },
                { value: "emoji", label: gt("Emoji") },
                { value: "icon", label: gt("Eyes", { $context: "bot avatar style, two eyes" }) },
              ]}
              selected={draft.avatarKind}
              onSelect={(avatarKind) => patch({ avatarKind })}
              size="compact"
              className="w-72"
            />
            {draft.avatarKind === "emoji" ? (
              <View
                style={{ flexDirection: "row", flexWrap: "wrap", justifyContent: "center", gap: 8 }}
              >
                {EMOJIS.map((emoji) => (
                  <Pressable
                    key={emoji}
                    accessibilityRole="radio"
                    accessibilityState={{ selected: draft.emoji === emoji }}
                    accessibilityLabel={emoji}
                    onPress={() => patch({ emoji })}
                    style={{
                      width: 40,
                      height: 40,
                      borderRadius: 12,
                      alignItems: "center",
                      justifyContent: "center",
                      backgroundColor: draft.emoji === emoji ? palette.cellPressed : palette.cell,
                    }}
                  >
                    <Text style={{ fontSize: 20 }}>{emoji}</Text>
                  </Pressable>
                ))}
              </View>
            ) : null}
          </View>
          {templated ? (
            <Text className="text-center text-sm" style={{ color: palette.inkMuted }}>
              {gt("Hatch keeps its own name, handle and role. Change them once it is created.")}
            </Text>
          ) : null}
          {templated
            ? null
            : field(
                gt("Name"),
                <TextInput
                  value={draft.name}
                  onChangeText={(next) =>
                    setDraft((current) => ({
                      ...current,
                      name: next,
                      ...(current.handleTouched ? {} : { handle: slugifyBotHandle(next) }),
                    }))
                  }
                  placeholder={gt("Release captain")}
                  maxLength={100}
                  accessibilityLabel={gt("Name")}
                />,
              )}
          {templated
            ? null
            : field(
                gt("Handle"),
                <TextInput
                  value={draft.handle}
                  onChangeText={(next) =>
                    patch({ handle: next.toLowerCase(), handleTouched: true })
                  }
                  autoCapitalize="none"
                  autoCorrect={false}
                  maxLength={32}
                  accessibilityLabel={gt("Handle")}
                />,
                gt("Mention it as @{handle} in any thread.", { handle: handle || "handle" }),
              )}
          {field(
            gt("Title"),
            <TextInput
              value={draft.title}
              onChangeText={(next) => patch({ title: next })}
              placeholder={gt("Keeps releases on schedule")}
              maxLength={160}
              accessibilityLabel={gt("Title")}
            />,
          )}
          {field(
            gt("Description"),
            <TextInput
              value={draft.description}
              onChangeText={(next) => patch({ description: next })}
              multiline
              accessibilityLabel={gt("Description")}
            />,
          )}
          {templated
            ? null
            : field(
                gt("Role"),
                <TextInput
                  value={draft.rolePrompt}
                  onChangeText={(next) => patch({ rolePrompt: next })}
                  multiline
                  textAlignVertical="top"
                  style={{ minHeight: 140 }}
                  placeholder={gt("What the bot does, how it works, and what it must never do.")}
                  accessibilityLabel={gt("Role")}
                />,
                gt("The bot reads this before every turn. It is saved as IDENTITY.md."),
              )}
          {projects.length === 0
            ? null
            : field(
                gt("Projects"),
                <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
                  {projects.map((project) => {
                    const selected = draft.projectIds.includes(project.id);
                    return (
                      <SwarmBotChip
                        key={project.id}
                        role="checkbox"
                        label={project.title}
                        selected={selected}
                        onPress={() =>
                          setDraft((current) => ({
                            ...current,
                            projectIds: current.projectIds.includes(project.id)
                              ? current.projectIds.filter((id) => id !== project.id)
                              : [...current.projectIds, project.id],
                          }))
                        }
                      />
                    );
                  })}
                </View>,
                gt("Where the bot works. It can still be asked about any project."),
              )}
          {problem !== null && (draft.name.length > 0 || draft.handleTouched) ? (
            <Text className="text-sm" style={{ color: palette.nectar }}>
              {problem}
            </Text>
          ) : null}
          <SwarmBotButton
            label={initial === null ? gt("Create bot") : gt("Save bot")}
            disabled={problem !== null || !canSave}
            loading={saving}
            onPress={() => void save()}
          />
        </ScrollView>
      </ScreenContent>
    </View>
  );
}
