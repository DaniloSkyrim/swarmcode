// Fork: create or edit a bot: 6-archetype Instant Hatch, custom/Hatch sculpting,
// and Bot Profile v2 (fallback model chain, operational budgets, autonomy & tool scopes).
import { useAtomValue } from "@effect/atom-react";
import type {
  BotAvatar,
  BotBeeArchetype,
  BotBeePersonality,
  BotBeeWingTint,
  BotId,
  EnvironmentId,
  ProjectId,
} from "@t3tools/contracts";
import {
  BOT_BEE_ARCHETYPES,
  BOT_BEE_ARCHETYPE_SPECS,
  BOT_BEE_WING_PALETTES,
  BOT_BEE_WING_TINTS,
  resolveBotBeePersonality,
} from "@t3tools/shared/beePersonality";
import { StackActions, useNavigation, type StaticScreenProps } from "@react-navigation/native";
import { useGT, useMessages } from "gt-react-native";
import { useState } from "react";
import { Platform, Pressable, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { AppBar } from "../../components/ui/AppBar";
import { AppText as Text, AppTextInput as TextInput } from "../../components/ui/AppText";
import { ScreenContent } from "../../components/ui/ScreenContent";
import { SegmentedControl } from "../../components/ui/SegmentedControl";
import { NativeScrollView as ScrollView } from "../../native/NativeScrollViewMarker";
import { useEnvironmentServerConfig, useProjects } from "../../state/entities";
import {
  agyBotsV2Environment,
  swarmBotEnvironment,
  useCanUpdateBotProfileV2,
  useHasAgyBotsV2Capability,
  useMobileBotProfileV2,
  useSwarmBot,
} from "../../state/swarmBot";
import { useAtomCommand } from "../../state/use-atom-command";
import { BotArchetypeHatchPicker } from "./BotArchetypeHatchPicker";
import { BotCell } from "./BotCell";
import { BotProfileV2Section } from "./BotProfileV2Section";
import { SwarmBotButton, SwarmBotChip } from "./SwarmBotButton";
import { settleSwarmBotCommand } from "./swarm-bot-commands";
import {
  BOT_BEE_ARCHETYPE_LABELS,
  BOT_BEE_ARCHETYPE_ROLES,
  BOT_BEE_WING_TINT_LABELS,
  botMonogram,
  createProfileV2Draft,
  isValidBotHandle,
  parseProfileV2Draft,
  slugifyBotHandle,
  type BotProfileV2Draft,
} from "./swarm-bot-logic";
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

type CreationMode = "archetypes" | "custom" | "hatch";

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
  readonly bee: BotBeePersonality | undefined;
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
      <AppBar title={gt`Edit bot`} onBack={() => navigation.goBack()} hideBottomBorder />
      <ScreenContent backgroundColor={palette.ground}>
        <Text className="px-6 py-10 text-center text-sm" style={{ color: palette.inkMuted }}>
          {props.failed ? gt`This bot is gone.` : gt`Loading bot…`}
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
  const m = useMessages();
  const navigation = useNavigation();
  const palette = useSwarmBotPalette();
  const insets = useSafeAreaInsets();
  const hasV2 = useHasAgyBotsV2Capability(props.environmentId);
  const serverConfig = useEnvironmentServerConfig(props.environmentId);
  const create = useAtomCommand(swarmBotEnvironment.create, { reportFailure: false });
  const update = useAtomCommand(swarmBotEnvironment.update, { reportFailure: false });
  const updateProfileV2 = useAtomCommand(agyBotsV2Environment.updateProfile, {
    reportFailure: false,
  });
  const canCreate = useAtomValue(swarmBotEnvironment.create.permissionAtom(props.environmentId));
  const canUpdate = useAtomValue(swarmBotEnvironment.update.permissionAtom(props.environmentId));
  const canUpdateProfileV2 = useCanUpdateBotProfileV2(props.environmentId);
  const projects = useProjects().filter(
    (project) => project.environmentId === props.environmentId && project.archivedAt == null,
  );
  const { initial } = props;

  const [creationMode, setCreationMode] = useState<CreationMode>(() =>
    initial !== null ? "custom" : props.hatch ? "hatch" : hasV2 ? "archetypes" : "custom",
  );
  const effectiveCreationMode: CreationMode =
    initial !== null ? "custom" : !hasV2 && creationMode === "archetypes" ? "custom" : creationMode;

  const profileV2Query = useMobileBotProfileV2(
    props.environmentId,
    initial?.id ?? ("" as BotId),
    initial !== null && hasV2,
  );
  const [profileV2DraftOverride, setProfileV2DraftOverride] = useState<BotProfileV2Draft | null>(
    null,
  );
  const effectiveProfileV2Draft =
    profileV2DraftOverride ??
    (profileV2Query.data !== null ? createProfileV2Draft(profileV2Query.data.profile) : null);

  const [saving, setSaving] = useState(false);
  const [togglingPaused, setTogglingPaused] = useState(false);
  const [previewPulse, setPreviewPulse] = useState(0);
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
          bee: initial.bee,
          projectIds: initial.assignedProjectIds,
        }
      : {
          name: props.hatch ? "Hatch" : "",
          handle: props.hatch ? "hatch" : "",
          handleTouched: props.hatch,
          title: props.hatch ? gt`Bot designer` : "",
          description: props.hatch
            ? gt`Designs bots and reviews the fleet for friction and waste.`
            : "",
          rolePrompt: "",
          avatarKind: props.hatch ? "icon" : "monogram",
          emoji: EMOJIS[0],
          color: props.hatch ? "success" : "warning",
          bee: undefined,
          projectIds: [],
        },
  );
  const patch = (next: Partial<Draft>) => setDraft((current) => ({ ...current, ...next }));
  const bumpPreview = () => setPreviewPulse((current) => current + 1);

  const selectCreationMode = (nextMode: CreationMode) => {
    setCreationMode(nextMode);
    if (nextMode === "hatch" && draft.name.trim() === "") {
      patch({
        name: "Hatch",
        handle: "hatch",
        handleTouched: true,
        title: gt`Bot designer`,
        description: gt`Designs bots and reviews the fleet for friction and waste.`,
        avatarKind: "icon",
        color: "success",
      });
    } else if (nextMode === "custom" && draft.name === "Hatch" && draft.handle === "hatch") {
      patch({
        name: "",
        handle: "",
        handleTouched: false,
        title: "",
        description: "",
        avatarKind: "monogram",
        color: "warning",
      });
    }
  };

  // The Hatch template sets its own name, handle and role on the server.
  const templated = effectiveCreationMode === "hatch" && initial === null;
  const avatar: BotAvatar = {
    kind: draft.avatarKind,
    value:
      draft.avatarKind === "emoji"
        ? draft.emoji
        : draft.avatarKind === "monogram"
          ? botMonogram(draft.name)
          : initial?.avatar.kind === "icon"
            ? initial.avatar.value
            : templated
              ? "flask-conical"
              : "bot",
    color: draft.color,
  };
  const previewIdentity = {
    name: draft.name,
    handle: draft.handle,
    title: draft.title,
    template: initial?.template ?? (templated ? ("hatch" as const) : undefined),
    avatar,
    bee: draft.bee,
  };
  const resolvedBee = resolveBotBeePersonality(previewIdentity);
  const selectArchetype = (archetype: BotBeeArchetype) => {
    patch({
      bee: {
        archetype,
        ...(draft.bee?.wingTint !== undefined ? { wingTint: draft.bee.wingTint } : {}),
      },
    });
    bumpPreview();
  };
  const selectWingTint = (wingTint: BotBeeWingTint) => {
    patch({
      bee: {
        archetype: draft.bee?.archetype ?? resolvedBee.archetype,
        wingTint,
      },
    });
    bumpPreview();
  };
  const resetBee = () => {
    patch({ bee: undefined });
    bumpPreview();
  };

  const name = draft.name.trim();
  const handle = draft.handle.trim();
  const parsedProfileV2 =
    initial !== null && hasV2 && effectiveProfileV2Draft !== null
      ? parseProfileV2Draft(effectiveProfileV2Draft, m)
      : null;
  const profileProblem =
    parsedProfileV2 !== null && !parsedProfileV2.ok ? parsedProfileV2.error : null;

  const baseProblem =
    name.length === 0
      ? gt`Give the bot a name.`
      : !isValidBotHandle(handle)
        ? gt`A handle uses lowercase letters, digits, dashes or underscores, 32 at most.`
        : null;
  const problem = baseProblem ?? profileProblem;
  const canSave = initial === null ? canCreate : canUpdate || (hasV2 && canUpdateProfileV2);

  const togglePaused = async (nextPaused: boolean) => {
    if (initial === null || !hasV2 || !canUpdateProfileV2 || togglingPaused) return;
    setTogglingPaused(true);
    await settleSwarmBotCommand(
      updateProfileV2({
        environmentId: props.environmentId,
        input: { botId: initial.id, paused: nextPaused },
      }),
      nextPaused ? gt`Could not pause the bot` : gt`Could not resume the bot`,
    );
    setTogglingPaused(false);
  };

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
      let baseOk = true;
      if (canUpdate) {
        const beePatch =
          draft.bee !== undefined
            ? { bee: draft.bee }
            : initial.bee !== undefined
              ? { bee: null }
              : {};
        const saved = await settleSwarmBotCommand(
          update({
            environmentId: props.environmentId,
            input: { id: initial.id, ...fields, ...beePatch },
          }),
          gt`Could not save the bot`,
        );
        baseOk = saved !== null;
      }

      let profileOk = true;
      if (
        baseOk &&
        hasV2 &&
        canUpdateProfileV2 &&
        profileV2DraftOverride !== null &&
        parsedProfileV2 !== null &&
        parsedProfileV2.ok
      ) {
        const savedProfile = await settleSwarmBotCommand(
          updateProfileV2({
            environmentId: props.environmentId,
            input: {
              botId: initial.id,
              fallbackModelChain: parsedProfileV2.fallbackModelChain,
              autoFailoverEnabled: parsedProfileV2.autoFailoverEnabled,
              failoverCooldownSec: parsedProfileV2.failoverCooldownSec,
              budget: parsedProfileV2.budget,
              autonomyPolicy: parsedProfileV2.autonomyPolicy,
            },
          }),
          gt`Could not save bot profile settings`,
        );
        profileOk = savedProfile !== null;
      }
      setSaving(false);
      if (baseOk && profileOk) navigation.goBack();
      return;
    }
    const created = await settleSwarmBotCommand(
      create({
        environmentId: props.environmentId,
        input: {
          ...fields,
          ...(draft.bee !== undefined ? { bee: draft.bee } : {}),
          ...(templated ? { template: "hatch" as const } : {}),
        },
      }),
      gt`Could not create the bot`,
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
        title={initial === null ? gt`New bot` : gt`Edit bot`}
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
          {initial === null && hasV2 ? (
            <SegmentedControl
              options={[
                { value: "archetypes", label: gt({ context: "bot creation tab" })`Archetypes` },
                { value: "custom", label: gt({ context: "bot creation tab" })`Custom` },
                { value: "hatch", label: gt({ context: "bot creation tab" })`Sculpt` },
              ]}
              selected={effectiveCreationMode}
              onSelect={selectCreationMode}
              size="compact"
            />
          ) : null}

          {initial === null && effectiveCreationMode === "archetypes" ? (
            <BotArchetypeHatchPicker
              initialEnvironmentId={props.environmentId}
              onHatched={(envId, hatchedBotId) =>
                navigation.dispatch(
                  StackActions.replace("SwarmBot", {
                    environmentId: envId,
                    botId: hatchedBotId,
                  }),
                )
              }
            />
          ) : (
            <>
              <View style={{ alignItems: "center", gap: 14 }}>
                <BotCell
                  avatar={avatar}
                  bot={previewIdentity}
                  bee={draft.bee ?? null}
                  size={84}
                  pulseKey={previewPulse}
                />
                <View style={{ flexDirection: "row", gap: 10 }}>
                  {SWARM_BOT_CELL_COLORS.map((color) => (
                    <Pressable
                      key={color}
                      accessibilityRole="radio"
                      accessibilityState={{ selected: draft.color === color }}
                      accessibilityLabel={gt`Cell colour ${{ color }}`}
                      hitSlop={4}
                      onPress={() => {
                        patch({ color });
                        bumpPreview();
                      }}
                      style={{
                        padding: 2,
                        borderRadius: 999,
                        borderWidth: 2,
                        borderColor: draft.color === color ? palette.ink : "transparent",
                      }}
                    >
                      <BotCell
                        avatar={{ kind: "icon", value: "bot", color }}
                        size={26}
                        showPersonality={false}
                      />
                    </Pressable>
                  ))}
                </View>
                <SegmentedControl
                  options={[
                    { value: "monogram", label: gt`Initials` },
                    { value: "emoji", label: gt`Emoji` },
                    { value: "icon", label: gt({ context: "bot avatar style, two eyes" })`Eyes` },
                  ]}
                  selected={draft.avatarKind}
                  onSelect={(avatarKind) => patch({ avatarKind })}
                  size="compact"
                  className="w-72"
                />
                {draft.avatarKind === "emoji" ? (
                  <View
                    style={{
                      flexDirection: "row",
                      flexWrap: "wrap",
                      justifyContent: "center",
                      gap: 8,
                    }}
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
                          backgroundColor:
                            draft.emoji === emoji ? palette.cellPressed : palette.cell,
                        }}
                      >
                        <Text style={{ fontSize: 20 }}>{emoji}</Text>
                      </Pressable>
                    ))}
                  </View>
                ) : null}
              </View>
              <View
                style={{
                  gap: 12,
                  padding: 14,
                  borderRadius: 16,
                  borderWidth: 1,
                  borderColor: palette.wax,
                  backgroundColor: palette.cell,
                }}
              >
                <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
                  <View className="min-w-0 flex-1" style={{ gap: 2 }}>
                    <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
                      <Text className="font-t3-medium text-sm" style={{ color: palette.ink }}>
                        {gt`Bee personality`}
                      </Text>
                      <View
                        style={{
                          paddingHorizontal: 7,
                          paddingVertical: 2,
                          borderRadius: 999,
                          borderWidth: 1,
                          borderColor: palette.wax,
                        }}
                      >
                        <Text className="text-xs" style={{ color: palette.inkMuted }}>
                          {draft.bee !== undefined
                            ? gt({ context: "bee personality override state" })`Custom`
                            : gt({ context: "bee personality auto-derived state" })`Auto`}
                        </Text>
                      </View>
                    </View>
                    <Text className="text-xs" style={{ color: palette.inkMuted }} numberOfLines={1}>
                      {m(BOT_BEE_ARCHETYPE_ROLES[resolvedBee.archetype])}
                    </Text>
                  </View>
                  {draft.bee !== undefined ? (
                    <Pressable
                      accessibilityRole="button"
                      accessibilityLabel={gt`Reset to automatic bee`}
                      hitSlop={8}
                      onPress={resetBee}
                    >
                      <Text className="font-t3-medium text-xs" style={{ color: palette.honeyInk }}>
                        {gt({ context: "verb, reset bee personality to automatic" })`Reset`}
                      </Text>
                    </Pressable>
                  ) : null}
                </View>
                <View style={{ gap: 6 }}>
                  <Text className="text-xs" style={{ color: palette.inkMuted }}>
                    {gt`Archetype`}
                  </Text>
                  <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
                    {BOT_BEE_ARCHETYPES.map((archetype) => {
                      const selected = resolvedBee.archetype === archetype;
                      const spec = BOT_BEE_ARCHETYPE_SPECS[archetype];
                      return (
                        <SwarmBotChip
                          key={archetype}
                          label={m(BOT_BEE_ARCHETYPE_LABELS[archetype])}
                          selected={selected}
                          onPress={() => selectArchetype(archetype)}
                          leading={
                            <View
                              style={{
                                width: 8,
                                height: 8,
                                borderRadius: 4,
                                backgroundColor: selected ? palette.onHoney : spec.accentHex,
                              }}
                            />
                          }
                        />
                      );
                    })}
                  </View>
                </View>
                <View style={{ gap: 6 }}>
                  <Text className="text-xs" style={{ color: palette.inkMuted }}>
                    {gt`Wing tint`}
                  </Text>
                  <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 10 }}>
                    {BOT_BEE_WING_TINTS.map((tint) => {
                      const wing = BOT_BEE_WING_PALETTES[tint];
                      const selected = resolvedBee.wingTint === tint;
                      const label = m(BOT_BEE_WING_TINT_LABELS[tint]);
                      return (
                        <Pressable
                          key={tint}
                          accessibilityRole="radio"
                          accessibilityState={{ selected }}
                          accessibilityLabel={gt`${{ tint: label }} wings`}
                          hitSlop={4}
                          onPress={() => selectWingTint(tint)}
                          style={{
                            flexDirection: "row",
                            alignItems: "center",
                            gap: 6,
                            paddingHorizontal: 10,
                            paddingVertical: 6,
                            borderRadius: 999,
                            borderWidth: 1,
                            borderColor: selected ? palette.ink : palette.wax,
                            backgroundColor: selected ? palette.cellPressed : palette.ground,
                          }}
                        >
                          <View
                            style={{
                              width: 12,
                              height: 12,
                              borderRadius: 6,
                              backgroundColor: wing.swatch,
                              borderWidth: 1,
                              borderColor: wing.shadow,
                            }}
                          />
                          <Text className="text-xs" style={{ color: palette.ink }}>
                            {label}
                          </Text>
                        </Pressable>
                      );
                    })}
                  </View>
                </View>
              </View>
              {templated ? (
                <Text className="text-center text-sm" style={{ color: palette.inkMuted }}>
                  {gt`Hatch keeps its own name, handle and role. Change them once it is created.`}
                </Text>
              ) : null}
              {templated
                ? null
                : field(
                    gt`Name`,
                    <TextInput
                      value={draft.name}
                      onChangeText={(next) =>
                        setDraft((current) => ({
                          ...current,
                          name: next,
                          ...(current.handleTouched ? {} : { handle: slugifyBotHandle(next) }),
                        }))
                      }
                      placeholder={gt`Release captain`}
                      maxLength={100}
                      accessibilityLabel={gt`Name`}
                    />,
                  )}
              {templated
                ? null
                : field(
                    gt`Handle`,
                    <TextInput
                      value={draft.handle}
                      onChangeText={(next) =>
                        patch({ handle: next.toLowerCase(), handleTouched: true })
                      }
                      autoCapitalize="none"
                      autoCorrect={false}
                      maxLength={32}
                      accessibilityLabel={gt`Handle`}
                    />,
                    gt`Mention it as @${{ handle: handle || "handle" }} in any thread.`,
                  )}
              {field(
                gt`Title`,
                <TextInput
                  value={draft.title}
                  onChangeText={(next) => patch({ title: next })}
                  placeholder={gt`Keeps releases on schedule`}
                  maxLength={160}
                  accessibilityLabel={gt`Title`}
                />,
              )}
              {field(
                gt`Description`,
                <TextInput
                  value={draft.description}
                  onChangeText={(next) => patch({ description: next })}
                  multiline
                  accessibilityLabel={gt`Description`}
                />,
              )}
              {templated
                ? null
                : field(
                    gt`Role`,
                    <TextInput
                      value={draft.rolePrompt}
                      onChangeText={(next) => patch({ rolePrompt: next })}
                      multiline
                      textAlignVertical="top"
                      style={{ minHeight: 140 }}
                      placeholder={gt`What the bot does, how it works, and what it must never do.`}
                      accessibilityLabel={gt`Role`}
                    />,
                    gt`The bot reads this before every turn. It is saved as IDENTITY.md.`,
                  )}
              {projects.length === 0
                ? null
                : field(
                    gt`Projects`,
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
                    gt`Where the bot works. It can still be asked about any project.`,
                  )}

              {initial !== null && hasV2 ? (
                profileV2Query.isPending && effectiveProfileV2Draft === null ? (
                  <Text className="py-2 text-sm" style={{ color: palette.inkMuted }}>
                    {gt`Loading fallback chain, budgets & autonomy…`}
                  </Text>
                ) : profileV2Query.error && effectiveProfileV2Draft === null ? (
                  <Text className="text-sm" style={{ color: palette.nectar }}>
                    {profileV2Query.error}
                  </Text>
                ) : effectiveProfileV2Draft !== null ? (
                  <BotProfileV2Section
                    draft={effectiveProfileV2Draft}
                    onChange={setProfileV2DraftOverride}
                    serverConfig={serverConfig}
                    connectedAppIds={initial.connectedAppIds}
                    usage={profileV2Query.data?.usage ?? null}
                    paused={profileV2Query.data?.profile.paused ?? false}
                    onTogglePaused={(nextPaused) => void togglePaused(nextPaused)}
                    togglingPaused={togglingPaused}
                    disabled={!canUpdateProfileV2}
                    validationError={profileProblem}
                  />
                ) : null
              ) : null}

              {baseProblem !== null && (draft.name.length > 0 || draft.handleTouched) ? (
                <Text className="text-sm" style={{ color: palette.nectar }}>
                  {baseProblem}
                </Text>
              ) : null}
              <SwarmBotButton
                label={initial === null ? gt`Create bot` : gt`Save bot`}
                disabled={problem !== null || !canSave}
                loading={saving}
                onPress={() => void save()}
              />
            </>
          )}
        </ScrollView>
      </ScreenContent>
    </View>
  );
}
