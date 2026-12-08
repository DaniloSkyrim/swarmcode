import { useAtomValue } from "@effect/atom-react";
import {
  AGY_BOT_AUTONOMY_LEVELS,
  BOT_BEE_ARCHETYPES,
  BOT_BEE_WING_TINTS,
  type AgyBotArchetypeSpec,
  type AgyBudgetExceedAction,
  type BotBeeArchetype,
  type BotBeeWingTint,
  type BotId,
  type EnvironmentId,
  type ModelSelection,
  type ServerConfig,
} from "@t3tools/contracts";
import { Atom } from "effect/reactivity";
import { msg } from "gt-i18n";
import { useState } from "react";
import { useRoute } from "nitro-ui-navigation";
import { Text, View } from "nitro-ui-renderer";

import { useMessages } from "../../../i18n/messages.ts";
import {
  extractAgyCommandError,
  useAgyBotEnvironments,
  useBotArchetypes,
  useBotDetail,
  useBotProfileV2,
  useCreateBot,
  useDeleteBot,
  useHasAgyBotsV2Capability,
  useHatchBotArchetype,
  useUpdateBot,
  useUpdateBotProfileV2,
} from "../../../state/agyBots.ts";
import { serverEnvironment } from "../../../state/server.ts";
import { ActivityIndicator } from "../../../ui/ActivityIndicator.tsx";
import { Button } from "../../../ui/Button.tsx";
import { Icon } from "../../../ui/Icon.tsx";
import { NavigationBar } from "../../../ui/NavigationBar.tsx";
import { Pressable } from "../../../ui/Pressable.tsx";
import { ScrollPage } from "../../../ui/ScrollPage.tsx";
import { SegmentedControl } from "../../../ui/SegmentedControl.tsx";
import { useTheme } from "../../../ui/theme.ts";
import { alert, chooseOption, confirmAlert } from "../../../ui/uikit.ts";
import { buildModelOptions } from "../../modelPicker/modelOptions.ts";
import {
  appendFallbackModel,
  BOT_APPROVAL_GATE_LABELS,
  BOT_APPROVAL_GATES_LIST,
  BOT_AUTONOMY_LEVEL_LABELS,
  BOT_BUDGET_EXCEED_LABELS,
  BOT_FAILOVER_TRIGGER_LABELS,
  BOT_FAILOVER_TRIGGERS_LIST,
  createProfileV2Draft,
  formatBudgetSummaryLine,
  formatModelSelectionLabel,
  isValidBotHandle,
  moveChainItem,
  parseProfileV2Draft,
  slugifyBotHandle,
  toggleApprovalGate,
  toggleFailoverTrigger,
  type BotProfileV2Draft,
} from "./bots.logic.ts";
import {
  ActionChip,
  EmptyCard,
  HorizontalChipStrip,
  InlineBanner,
  InlineField,
  SectionCard,
  StatusPill,
  SwitchRow,
} from "./NitroBotsUi.tsx";

const EMPTY_SERVER_CONFIG_ATOM = Atom.make<ServerConfig | null>(null);
const BUDGET_EXCEED_ACTIONS: ReadonlyArray<AgyBudgetExceedAction> = [
  "warn",
  "pause_and_ask",
  "stop",
];

export interface NitroBotHatchEditorScreenProps {
  readonly environmentId?: EnvironmentId;
  readonly botId?: BotId;
  readonly initialMode?: "hatch" | "edit";
  readonly onDone?: (result: {
    readonly environmentId: EnvironmentId;
    readonly botId: BotId;
    readonly deleted?: boolean;
  }) => void;
  readonly onCancel?: () => void;
}

type EditorRouteParams = {
  readonly environmentId?: EnvironmentId;
  readonly botId?: BotId;
  readonly mode?: "hatch" | "edit";
};

function ArchetypeCard(props: {
  readonly archetype: AgyBotArchetypeSpec;
  readonly selected: boolean;
  readonly onSelect: () => void;
}) {
  const m = useMessages();
  const theme = useTheme();
  const { archetype } = props;
  return (
    <Pressable
      onPress={props.onSelect}
      layout={{
        gap: 6,
        paddingLeft: 14,
        paddingRight: 14,
        paddingTop: 12,
        paddingBottom: 12,
        borderWidth: 1,
      }}
      style={{
        background: props.selected ? theme.splitSelection : theme.card,
        borderColor: props.selected ? theme.primary : theme.borderSubtle,
        cornerRadius: 16,
      }}
    >
      <View layout={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
        <View layout={{ flex: 1, gap: 2 }}>
          <Text fontSize={15} fontWeight="semibold" color={theme.foreground}>
            {archetype.name}
          </Text>
          <Text fontSize={13} color={theme.secondary} numberOfLines={2}>
            {archetype.tagline}
          </Text>
        </View>
        {props.selected ? (
          <Icon name="checkmark.circle.fill" size={20} color={theme.primary} />
        ) : null}
      </View>
      <View layout={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
        <StatusPill
          label={m(BOT_AUTONOMY_LEVEL_LABELS[archetype.autonomyPolicy.level])}
          icon="checkmark.shield"
          tone="working"
        />
        <StatusPill
          label={m(msg`${{ count: archetype.starterMemories.length }} memories`)}
          icon="brain"
        />
        <StatusPill
          label={m(msg`${{ count: archetype.starterPlaybooks.length }} playbooks`)}
          icon="book"
        />
        <StatusPill
          label={m(msg`${{ count: archetype.starterTriggerDrafts.length }} triggers`)}
          icon="alarm"
        />
      </View>
    </Pressable>
  );
}

/** Dual-mode 6-Archetype Hatch + Full Bot Profile v2 Editor for Nitro. */
export function NitroBotHatchEditorScreen(props: NitroBotHatchEditorScreenProps = {}) {
  const m = useMessages();
  const theme = useTheme();
  const routeParams = useRoute().params as EditorRouteParams | undefined;
  const { withBots, withBotsV2 } = useAgyBotEnvironments();

  const editingBotId = props.botId ?? routeParams?.botId ?? null;
  const initialEnv =
    props.environmentId ??
    routeParams?.environmentId ??
    withBotsV2[0]?.environmentId ??
    withBots[0]?.environmentId ??
    null;

  const [selectedEnvId, setSelectedEnvId] = useState<EnvironmentId | null>(initialEnv);
  const activeEnvId =
    editingBotId !== null
      ? initialEnv
      : selectedEnvId !== null && withBots.some((env) => env.environmentId === selectedEnvId)
        ? selectedEnvId
        : (withBotsV2[0]?.environmentId ?? withBots[0]?.environmentId ?? null);

  const hasV2 = useHasAgyBotsV2Capability(activeEnvId);
  const initialMode =
    editingBotId !== null
      ? "edit"
      : (props.initialMode ?? routeParams?.mode ?? (hasV2 ? "hatch" : "edit"));
  const [mode, setMode] = useState<"hatch" | "edit">(initialMode);

  const botDetail = useBotDetail(activeEnvId, editingBotId, editingBotId !== null);
  const profileV2Query = useBotProfileV2(activeEnvId, editingBotId, editingBotId !== null);
  const archetypesQuery = useBotArchetypes(activeEnvId, editingBotId === null && hasV2);
  const serverConfig = useAtomValue(
    activeEnvId !== null
      ? serverEnvironment.configValueAtom(activeEnvId)
      : EMPTY_SERVER_CONFIG_ATOM,
  );

  const createBot = useCreateBot(activeEnvId);
  const updateBot = useUpdateBot(activeEnvId);
  const deleteBot = useDeleteBot(activeEnvId);
  const hatchArchetype = useHatchBotArchetype(activeEnvId);
  const updateProfileV2 = useUpdateBotProfileV2(activeEnvId);

  // Hatch state
  const archetypes = archetypesQuery.data?.archetypes ?? [];
  const [selectedArchetypeId, setSelectedArchetypeId] = useState<AgyBotArchetypeSpec["id"] | null>(
    null,
  );
  const activeArchetype =
    archetypes.find((entry) => entry.id === selectedArchetypeId) ?? archetypes[0] ?? null;
  const [hatchCustomName, setHatchCustomName] = useState("");
  const [hatchExtraInstructions, setHatchExtraInstructions] = useState("");
  const [hatchModel, setHatchModel] = useState<ModelSelection | null>(null);
  const [hatchEnableTriggers, setHatchEnableTriggers] = useState(true);

  // Profile editor state
  const [hydratedBotKey, setHydratedBotKey] = useState<string | null>(null);
  const [hydratedProfileKey, setHydratedProfileKey] = useState<string | null>(null);
  const [name, setName] = useState("");
  const [handle, setHandle] = useState("");
  const [title, setTitle] = useState("");
  const [description, setDescription] = useState("");
  const [rolePrompt, setRolePrompt] = useState("");
  const [browserProfileId, setBrowserProfileId] = useState("");
  const [beeArchetype, setBeeArchetype] = useState<BotBeeArchetype>("worker");
  const [beeWingTint, setBeeWingTint] = useState<BotBeeWingTint>("honey");
  const [primaryModel, setPrimaryModel] = useState<ModelSelection | null>(null);
  const [v2Draft, setV2Draft] = useState<BotProfileV2Draft>(() => createProfileV2Draft(null));
  const [busy, setBusy] = useState(false);
  const [errorBanner, setErrorBanner] = useState<string | null>(null);

  const existingBot = botDetail.data?.bot ?? null;
  if (
    editingBotId !== null &&
    existingBot !== null &&
    hydratedBotKey !== `${existingBot.id}:${existingBot.updatedAt}`
  ) {
    setHydratedBotKey(`${existingBot.id}:${existingBot.updatedAt}`);
    setName(existingBot.name);
    setHandle(existingBot.handle);
    setTitle(existingBot.title ?? "");
    setDescription(existingBot.description ?? "");
    setRolePrompt(existingBot.rolePrompt);
    setBrowserProfileId(existingBot.browserProfileId ?? "");
    setBeeArchetype(existingBot.bee?.archetype ?? "worker");
    setBeeWingTint(existingBot.bee?.wingTint ?? "honey");
    setPrimaryModel(existingBot.preferredModelSelection);
  }

  const existingProfile = profileV2Query.data?.profile ?? null;
  if (
    editingBotId !== null &&
    existingProfile !== null &&
    hydratedProfileKey !== `${existingProfile.botId}:${existingProfile.updatedAt}`
  ) {
    setHydratedProfileKey(`${existingProfile.botId}:${existingProfile.updatedAt}`);
    setV2Draft(createProfileV2Draft(existingProfile));
  }

  const modelOptions = buildModelOptions(
    serverConfig,
    mode === "hatch" ? hatchModel : primaryModel,
    null,
    m,
  );

  const pickModel = async (
    current: ModelSelection | null,
    allowDefault: boolean,
  ): Promise<ModelSelection | null | undefined> => {
    const entries: Array<{
      readonly title: string;
      readonly selected: boolean;
      readonly selection: ModelSelection | null;
    }> = [];
    if (allowDefault) {
      entries.push({
        title: m(msg("Workspace default")),
        selected: current === null,
        selection: null,
      });
    }
    for (const option of modelOptions) {
      entries.push({
        title: `${option.label} (${option.providerLabel})`,
        selected:
          current !== null &&
          current.instanceId === option.selection.instanceId &&
          current.model === option.selection.model,
        selection: option.selection,
      });
    }
    if (entries.length === 0) {
      alert(m(msg("No models available")), m(msg("Connect a provider on this machine first.")));
      return undefined;
    }
    const chosen = await chooseOption(
      m(msg("Select model")),
      entries.map((entry) => ({ title: entry.title, selected: entry.selected })),
    );
    if (chosen < 0 || chosen >= entries.length) return undefined;
    return entries[chosen]!.selection;
  };

  const handleHatch = async () => {
    if (activeEnvId === null || activeArchetype === null || !hatchArchetype.allowed || busy) return;
    setBusy(true);
    setErrorBanner(null);
    const trimmedName = hatchCustomName.trim();
    const trimmedExtra = hatchExtraInstructions.trim();
    const result = await hatchArchetype.run({
      archetypeId: activeArchetype.id,
      ...(trimmedName.length > 0 ? { name: trimmedName } : {}),
      ...(trimmedExtra.length > 0 ? { extraRoleInstructions: trimmedExtra } : {}),
      ...(hatchModel !== null ? { modelSelection: hatchModel } : {}),
      enableStarterTriggers: hatchEnableTriggers,
    });
    setBusy(false);
    if (result._tag === "Success") {
      props.onDone?.({ environmentId: activeEnvId, botId: result.value.bot.id });
      return;
    }
    setErrorBanner(extractAgyCommandError(result));
  };

  const handleSaveProfile = async () => {
    if (activeEnvId === null || busy) return;
    const trimmedName = name.trim();
    if (trimmedName.length === 0) {
      setErrorBanner(m(msg("Bot name is required.")));
      return;
    }
    const resolvedHandle = handle.trim().length > 0 ? handle.trim() : slugifyBotHandle(trimmedName);
    if (!isValidBotHandle(resolvedHandle)) {
      setErrorBanner(
        m(
          msg(
            "Handle must start with a letter or digit and use lowercase letters, digits, - or _.",
          ),
        ),
      );
      return;
    }

    const parsedV2 = hasV2 ? parseProfileV2Draft(v2Draft) : null;
    if (parsedV2 !== null && !parsedV2.ok) {
      setErrorBanner(parsedV2.error);
      return;
    }

    setBusy(true);
    setErrorBanner(null);

    if (editingBotId === null) {
      if (!createBot.allowed) {
        setBusy(false);
        setErrorBanner(m(msg("You do not have permission to create bots on this machine.")));
        return;
      }
      const created = await createBot.run({
        name: trimmedName,
        handle: resolvedHandle,
        title: title.trim().length > 0 ? title.trim() : null,
        description: description.trim().length > 0 ? description.trim() : null,
        rolePrompt: rolePrompt.trim(),
        bee: { archetype: beeArchetype, wingTint: beeWingTint },
        preferredModelSelection: primaryModel,
        browserProfileId: browserProfileId.trim().length > 0 ? browserProfileId.trim() : null,
      });
      if (created._tag !== "Success") {
        setBusy(false);
        setErrorBanner(extractAgyCommandError(created));
        return;
      }
      const newBotId = created.value.bot.id;
      if (hasV2 && parsedV2 !== null && parsedV2.ok && updateProfileV2.allowed) {
        const v2Result = await updateProfileV2.run({
          botId: newBotId,
          ...parsedV2.payload,
        });
        const v2Err = extractAgyCommandError(v2Result);
        if (v2Err !== null) {
          setBusy(false);
          setErrorBanner(v2Err);
          return;
        }
      }
      setBusy(false);
      props.onDone?.({ environmentId: activeEnvId, botId: newBotId });
      return;
    }

    if (!updateBot.allowed) {
      setBusy(false);
      setErrorBanner(m(msg("You do not have permission to edit bots on this machine.")));
      return;
    }
    const updated = await updateBot.run({
      id: editingBotId,
      name: trimmedName,
      handle: resolvedHandle,
      title: title.trim().length > 0 ? title.trim() : null,
      description: description.trim().length > 0 ? description.trim() : null,
      rolePrompt: rolePrompt.trim(),
      bee: { archetype: beeArchetype, wingTint: beeWingTint },
      preferredModelSelection: primaryModel,
      browserProfileId: browserProfileId.trim().length > 0 ? browserProfileId.trim() : null,
    });
    if (updated._tag !== "Success") {
      setBusy(false);
      setErrorBanner(extractAgyCommandError(updated));
      return;
    }
    if (hasV2 && parsedV2 !== null && parsedV2.ok && updateProfileV2.allowed) {
      const v2Result = await updateProfileV2.run({
        botId: editingBotId,
        ...parsedV2.payload,
      });
      const v2Err = extractAgyCommandError(v2Result);
      if (v2Err !== null) {
        setBusy(false);
        setErrorBanner(v2Err);
        return;
      }
    }
    setBusy(false);
    props.onDone?.({ environmentId: activeEnvId, botId: editingBotId });
  };

  const handleToggleArchive = async () => {
    if (
      activeEnvId === null ||
      editingBotId === null ||
      existingBot === null ||
      !updateBot.allowed
    ) {
      return;
    }
    setBusy(true);
    const result = await updateBot.run({
      id: editingBotId,
      archived: existingBot.archivedAt === null,
    });
    setBusy(false);
    const err = extractAgyCommandError(result);
    if (err !== null) {
      setErrorBanner(err);
      return;
    }
    props.onDone?.({ environmentId: activeEnvId, botId: editingBotId });
  };

  const handleDelete = async () => {
    if (activeEnvId === null || editingBotId === null || !deleteBot.allowed || busy) return;
    const confirmed = await confirmAlert({
      title: m(msg`Delete ${{ name: existingBot?.name ?? m(msg("bot")) }}?`),
      message: m(msg("This permanently removes the bot, its memories, playbooks, and triggers.")),
      confirmTitle: m(msg("Delete bot")),
      destructive: true,
    });
    if (!confirmed) return;
    setBusy(true);
    const result = await deleteBot.run({ id: editingBotId });
    setBusy(false);
    const err = extractAgyCommandError(result);
    if (err !== null) {
      setErrorBanner(err);
      return;
    }
    props.onDone?.({ environmentId: activeEnvId, botId: editingBotId, deleted: true });
  };

  const handleAddFallbackModel = async () => {
    const selected = await pickModel(null, false);
    if (!selected) return;
    setV2Draft((current) => ({
      ...current,
      fallbackModelChain: appendFallbackModel(current.fallbackModelChain, selected),
    }));
  };

  const budgetSummary = formatBudgetSummaryLine(
    profileV2Query.data?.profile ?? null,
    profileV2Query.data?.usage ?? null,
  );

  return (
    <View layout={{ flex: 1 }} style={{ background: theme.screen }}>
      <NavigationBar
        title={{
          text:
            editingBotId !== null
              ? m(msg("Edit Bot"))
              : mode === "hatch"
                ? m(msg("Hatch Bot"))
                : m(msg("New Bot")),
        }}
      />
      <ScrollPage
        gap={14}
        paddingTop={12}
        paddingBottom={32}
        paddingHorizontal={16}
        background={theme.screen}
      >
        {activeEnvId === null ? (
          <EmptyCard
            icon="server.rack"
            title={m(msg("No machine available"))}
            detail={m(
              msg("Connect a Swarmcode machine with Bots enabled to create or edit a bot."),
            )}
          />
        ) : (
          <>
            {editingBotId === null && withBots.length > 1 ? (
              <SectionCard title={m(msg("Target machine"))}>
                <View layout={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
                  {withBots.map((env) => (
                    <ActionChip
                      key={env.environmentId}
                      label={env.label}
                      selected={activeEnvId === env.environmentId}
                      onPress={() => setSelectedEnvId(env.environmentId)}
                    />
                  ))}
                </View>
              </SectionCard>
            ) : null}

            {editingBotId === null && hasV2 ? (
              <SegmentedControl
                options={[
                  { value: "hatch", label: m(msg("6-Archetype Hatch")) },
                  { value: "edit", label: m(msg("Custom Profile")) },
                ]}
                selected={mode}
                onSelect={setMode}
              />
            ) : null}

            {errorBanner ? <InlineBanner tone="danger" message={errorBanner} /> : null}

            {editingBotId === null && mode === "hatch" && hasV2 ? (
              <>
                <SectionCard
                  title={m(msg("Choose an archetype"))}
                  subtitle={m(
                    msg(
                      "Each specialist starts pre-seeded with role prompts, memories, playbooks, and budgets.",
                    ),
                  )}
                >
                  {archetypesQuery.isPending && archetypes.length === 0 ? (
                    <View layout={{ alignItems: "center", paddingTop: 12, paddingBottom: 12 }}>
                      <ActivityIndicator />
                    </View>
                  ) : archetypes.length === 0 ? (
                    <Text fontSize={14} color={theme.secondary}>
                      {archetypesQuery.error ?? m(msg("No archetypes returned by host."))}
                    </Text>
                  ) : (
                    <View layout={{ gap: 10 }}>
                      {archetypes.map((archetype) => (
                        <ArchetypeCard
                          key={archetype.id}
                          archetype={archetype}
                          selected={activeArchetype?.id === archetype.id}
                          onSelect={() => setSelectedArchetypeId(archetype.id)}
                        />
                      ))}
                    </View>
                  )}
                </SectionCard>

                {activeArchetype !== null ? (
                  <SectionCard title={m(msg("Customize before hatching"))}>
                    <InlineField
                      label={m(msg("Custom name (optional)"))}
                      defaultValue={hatchCustomName}
                      placeholder={activeArchetype.name}
                      onChange={setHatchCustomName}
                    />
                    <InlineField
                      label={m(msg("Extra instructions (optional)"))}
                      defaultValue={hatchExtraInstructions}
                      placeholder={m(msg("Repository conventions, escalation rules, tone..."))}
                      multiline
                      onChange={setHatchExtraInstructions}
                    />
                    <View layout={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
                      <Text fontSize={14} color={theme.secondary} layout={{ flex: 1 }}>
                        {m(msg("Primary model"))}
                      </Text>
                      <ActionChip
                        label={formatModelSelectionLabel(hatchModel)}
                        icon="cpu"
                        onPress={() => {
                          void pickModel(hatchModel, true).then((selected) => {
                            if (selected !== undefined) setHatchModel(selected);
                          });
                        }}
                      />
                    </View>
                    <SwitchRow
                      title={m(msg("Enable starter triggers"))}
                      description={m(
                        msg("Activate the archetype's default cron and event triggers."),
                      )}
                      value={hatchEnableTriggers}
                      onChange={setHatchEnableTriggers}
                    />
                    <Button
                      label={
                        busy
                          ? m(msg("Hatching..."))
                          : m(msg`Hatch ${{ name: activeArchetype.name }}`)
                      }
                      tone="primary"
                      icon="plus"
                      fullWidth
                      disabled={busy || !hatchArchetype.allowed}
                      onPress={() => void handleHatch()}
                    />
                  </SectionCard>
                ) : null}
              </>
            ) : (
              <>
                <SectionCard title={m(msg("Identity & instructions"))}>
                  <InlineField
                    label={m(msg("Name"))}
                    valueKey={`name:${hydratedBotKey ?? "new"}`}
                    defaultValue={name}
                    placeholder={m(msg("e.g. Release Captain"))}
                    onChange={(value) => {
                      setName(value);
                      if (editingBotId === null && handle.trim().length === 0) {
                        setHandle(slugifyBotHandle(value));
                      }
                    }}
                  />
                  <InlineField
                    label={m(msg("Handle"))}
                    valueKey={`handle:${hydratedBotKey ?? "new"}`}
                    defaultValue={handle}
                    placeholder="release-captain"
                    onChange={setHandle}
                  />
                  <InlineField
                    label={m(msg("Role / Title"))}
                    valueKey={`title:${hydratedBotKey ?? "new"}`}
                    defaultValue={title}
                    placeholder={m(msg("Short role summary"))}
                    onChange={setTitle}
                  />
                  <InlineField
                    label={m(msg("Description"))}
                    valueKey={`desc:${hydratedBotKey ?? "new"}`}
                    defaultValue={description}
                    placeholder={m(msg("What this bot owns"))}
                    onChange={setDescription}
                  />
                  <InlineField
                    label={m(msg("Instructions / System prompt"))}
                    valueKey={`prompt:${hydratedBotKey ?? "new"}`}
                    defaultValue={rolePrompt}
                    placeholder={m(msg("Operating instructions, priorities, and guardrails"))}
                    multiline
                    onChange={setRolePrompt}
                  />
                  <InlineField
                    label={m(msg("Browser profile ID (optional)"))}
                    valueKey={`browser:${hydratedBotKey ?? "new"}`}
                    defaultValue={browserProfileId}
                    placeholder={m(msg("default"))}
                    onChange={setBrowserProfileId}
                  />
                  <View layout={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
                    <Text fontSize={14} color={theme.secondary} layout={{ flex: 1 }}>
                      {m(msg("Primary model"))}
                    </Text>
                    <ActionChip
                      label={formatModelSelectionLabel(primaryModel)}
                      icon="cpu"
                      onPress={() => {
                        void pickModel(primaryModel, true).then((selected) => {
                          if (selected !== undefined) setPrimaryModel(selected);
                        });
                      }}
                    />
                  </View>
                  <View layout={{ gap: 6 }}>
                    <Text fontSize={13} fontWeight="medium" color={theme.secondary}>
                      {m(msg("Personality archetype"))}
                    </Text>
                    <HorizontalChipStrip>
                      {BOT_BEE_ARCHETYPES.map((entry) => (
                        <ActionChip
                          key={entry}
                          label={entry}
                          selected={beeArchetype === entry}
                          onPress={() => setBeeArchetype(entry)}
                        />
                      ))}
                    </HorizontalChipStrip>
                  </View>
                  <View layout={{ gap: 6 }}>
                    <Text fontSize={13} fontWeight="medium" color={theme.secondary}>
                      {m(msg("Accent wing tint"))}
                    </Text>
                    <HorizontalChipStrip>
                      {BOT_BEE_WING_TINTS.map((tint) => (
                        <ActionChip
                          key={tint}
                          label={tint}
                          selected={beeWingTint === tint}
                          onPress={() => setBeeWingTint(tint)}
                        />
                      ))}
                    </HorizontalChipStrip>
                  </View>
                </SectionCard>

                {hasV2 ? (
                  <>
                    <SectionCard
                      title={m(msg("Fallback model chain"))}
                      subtitle={m(msg("Automatically fail over when usage or rate limits hit."))}
                    >
                      <SwitchRow
                        title={m(msg("Auto-failover"))}
                        description={m(
                          msg("Switch to the next fallback model on eligible errors."),
                        )}
                        value={v2Draft.autoFailoverEnabled}
                        onChange={(value) =>
                          setV2Draft((current) => ({ ...current, autoFailoverEnabled: value }))
                        }
                      />
                      <InlineField
                        label={m(msg("Cooldown between failovers (seconds, 30–3600)"))}
                        valueKey={`cooldown:${hydratedProfileKey ?? "new"}`}
                        defaultValue={v2Draft.failoverCooldownSec}
                        placeholder="120"
                        onChange={(value) =>
                          setV2Draft((current) => ({ ...current, failoverCooldownSec: value }))
                        }
                      />
                      {v2Draft.fallbackModelChain.map((entry, index) => (
                        <View
                          key={`${entry.selection.instanceId}:${entry.selection.model}`}
                          layout={{
                            gap: 8,
                            paddingLeft: 12,
                            paddingRight: 12,
                            paddingTop: 10,
                            paddingBottom: 10,
                            borderWidth: 1,
                          }}
                          style={{
                            background: theme.card,
                            borderColor: theme.borderSubtle,
                            cornerRadius: 12,
                          }}
                        >
                          <View layout={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
                            <Text
                              fontSize={14}
                              fontWeight="semibold"
                              color={theme.foreground}
                              layout={{ flex: 1 }}
                            >
                              {`${index + 1}. ${entry.selection.model}`}
                            </Text>
                            <ActionChip
                              label={m(msg("Up"))}
                              icon="arrow.up"
                              disabled={index === 0}
                              onPress={() =>
                                setV2Draft((current) => ({
                                  ...current,
                                  fallbackModelChain: moveChainItem(
                                    current.fallbackModelChain,
                                    index,
                                    -1,
                                  ),
                                }))
                              }
                            />
                            <ActionChip
                              label={m(msg("Down"))}
                              icon="arrow.down"
                              disabled={index === v2Draft.fallbackModelChain.length - 1}
                              onPress={() =>
                                setV2Draft((current) => ({
                                  ...current,
                                  fallbackModelChain: moveChainItem(
                                    current.fallbackModelChain,
                                    index,
                                    1,
                                  ),
                                }))
                              }
                            />
                            <ActionChip
                              label={m(msg("Remove"))}
                              icon="trash"
                              tone="danger"
                              onPress={() =>
                                setV2Draft((current) => ({
                                  ...current,
                                  fallbackModelChain: current.fallbackModelChain.filter(
                                    (_, i) => i !== index,
                                  ),
                                }))
                              }
                            />
                          </View>
                          <View layout={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
                            {BOT_FAILOVER_TRIGGERS_LIST.map((trigger) => (
                              <ActionChip
                                key={trigger}
                                label={m(BOT_FAILOVER_TRIGGER_LABELS[trigger])}
                                selected={entry.triggerOn.includes(trigger)}
                                onPress={() =>
                                  setV2Draft((current) => ({
                                    ...current,
                                    fallbackModelChain: current.fallbackModelChain.map((item, i) =>
                                      i === index
                                        ? {
                                            ...item,
                                            triggerOn: toggleFailoverTrigger(
                                              item.triggerOn,
                                              trigger,
                                            ),
                                          }
                                        : item,
                                    ),
                                  }))
                                }
                              />
                            ))}
                          </View>
                        </View>
                      ))}
                      <ActionChip
                        label={m(msg("Add fallback model"))}
                        icon="plus"
                        onPress={() => void handleAddFallbackModel()}
                      />
                    </SectionCard>

                    <SectionCard
                      title={m(msg("Operational budgets"))}
                      subtitle={
                        editingBotId !== null
                          ? budgetSummary.headline
                          : m(msg("Leave blank for unlimited."))
                      }
                    >
                      <InlineField
                        label={m(msg("Max tokens per run"))}
                        valueKey={`tok-run:${hydratedProfileKey ?? "new"}`}
                        defaultValue={v2Draft.maxTokensPerRun}
                        placeholder={m(msg("Unlimited"))}
                        onChange={(value) =>
                          setV2Draft((current) => ({ ...current, maxTokensPerRun: value }))
                        }
                      />
                      <InlineField
                        label={m(msg("Max turns per run"))}
                        valueKey={`turns-run:${hydratedProfileKey ?? "new"}`}
                        defaultValue={v2Draft.maxTurnsPerRun}
                        placeholder={m(msg("Unlimited"))}
                        onChange={(value) =>
                          setV2Draft((current) => ({ ...current, maxTurnsPerRun: value }))
                        }
                      />
                      <InlineField
                        label={m(msg("Max duration per run (seconds)"))}
                        valueKey={`dur-run:${hydratedProfileKey ?? "new"}`}
                        defaultValue={v2Draft.maxDurationSec}
                        placeholder={m(msg("Unlimited"))}
                        onChange={(value) =>
                          setV2Draft((current) => ({ ...current, maxDurationSec: value }))
                        }
                      />
                      <InlineField
                        label={m(msg("Max daily tokens"))}
                        valueKey={`tok-day:${hydratedProfileKey ?? "new"}`}
                        defaultValue={v2Draft.maxDailyTokens}
                        placeholder={m(msg("Unlimited"))}
                        onChange={(value) =>
                          setV2Draft((current) => ({ ...current, maxDailyTokens: value }))
                        }
                      />
                      <InlineField
                        label={m(msg("Max daily spend (USD)"))}
                        valueKey={`usd-day:${hydratedProfileKey ?? "new"}`}
                        defaultValue={v2Draft.maxDailySpendUsd}
                        placeholder={m(msg("Unlimited"))}
                        onChange={(value) =>
                          setV2Draft((current) => ({ ...current, maxDailySpendUsd: value }))
                        }
                      />
                      <InlineField
                        label={m(msg("Warning threshold (50–99%)"))}
                        valueKey={`warn-pct:${hydratedProfileKey ?? "new"}`}
                        defaultValue={v2Draft.warningThresholdPct}
                        placeholder="80"
                        onChange={(value) =>
                          setV2Draft((current) => ({ ...current, warningThresholdPct: value }))
                        }
                      />
                      <View layout={{ gap: 6 }}>
                        <Text fontSize={13} fontWeight="medium" color={theme.secondary}>
                          {m(msg("When budget is exceeded"))}
                        </Text>
                        <View layout={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
                          {BUDGET_EXCEED_ACTIONS.map((action) => (
                            <ActionChip
                              key={action}
                              label={m(BOT_BUDGET_EXCEED_LABELS[action])}
                              selected={v2Draft.onExceed === action}
                              onPress={() =>
                                setV2Draft((current) => ({ ...current, onExceed: action }))
                              }
                            />
                          ))}
                        </View>
                      </View>
                    </SectionCard>

                    <SectionCard
                      title={m(msg("Autonomy & MCP tool scopes"))}
                      subtitle={m(msg("Control approval gates and per-app tool allowlists."))}
                    >
                      <SegmentedControl
                        options={AGY_BOT_AUTONOMY_LEVELS.map((level) => ({
                          value: level,
                          label: m(BOT_AUTONOMY_LEVEL_LABELS[level]),
                        }))}
                        selected={v2Draft.autonomyLevel}
                        onSelect={(level) =>
                          setV2Draft((current) => ({ ...current, autonomyLevel: level }))
                        }
                      />
                      <View layout={{ gap: 6 }}>
                        <Text fontSize={13} fontWeight="medium" color={theme.secondary}>
                          {m(msg("Require approval for"))}
                        </Text>
                        <View layout={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
                          {BOT_APPROVAL_GATES_LIST.map((gate) => (
                            <ActionChip
                              key={gate}
                              label={m(BOT_APPROVAL_GATE_LABELS[gate])}
                              selected={v2Draft.requireApprovalFor.includes(gate)}
                              onPress={() =>
                                setV2Draft((current) => ({
                                  ...current,
                                  requireApprovalFor: toggleApprovalGate(
                                    current.requireApprovalFor,
                                    gate,
                                  ),
                                }))
                              }
                            />
                          ))}
                        </View>
                      </View>
                      <InlineField
                        label={m(msg("Granular MCP tool scopes (one per line: app: tool1, tool2)"))}
                        valueKey={`scopes:${hydratedProfileKey ?? "new"}`}
                        defaultValue={v2Draft.allowedToolScopesText}
                        placeholder={m(msg("github: list_prs, get_pr"))}
                        multiline
                        onChange={(value) =>
                          setV2Draft((current) => ({ ...current, allowedToolScopesText: value }))
                        }
                      />
                    </SectionCard>
                  </>
                ) : null}

                <View layout={{ gap: 10 }}>
                  <Button
                    label={
                      busy
                        ? m(msg("Saving..."))
                        : editingBotId !== null
                          ? m(msg("Save bot profile"))
                          : m(msg("Create bot"))
                    }
                    tone="primary"
                    icon="checkmark"
                    fullWidth
                    disabled={
                      busy || (editingBotId !== null ? !updateBot.allowed : !createBot.allowed)
                    }
                    onPress={() => void handleSaveProfile()}
                  />
                  {editingBotId !== null ? (
                    <View layout={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
                      <ActionChip
                        label={
                          existingBot?.archivedAt !== null
                            ? m(msg("Restore bot"))
                            : m(msg("Archive bot"))
                        }
                        icon="archivebox"
                        disabled={busy || !updateBot.allowed}
                        onPress={() => void handleToggleArchive()}
                      />
                      <ActionChip
                        label={m(msg("Delete bot"))}
                        icon="trash"
                        tone="danger"
                        disabled={busy || !deleteBot.allowed}
                        onPress={() => void handleDelete()}
                      />
                    </View>
                  ) : null}
                  {props.onCancel ? (
                    <Button
                      label={m(msg("Cancel"))}
                      tone="text"
                      fullWidth
                      onPress={props.onCancel}
                    />
                  ) : null}
                </View>
              </>
            )}
          </>
        )}
      </ScrollPage>
    </View>
  );
}
