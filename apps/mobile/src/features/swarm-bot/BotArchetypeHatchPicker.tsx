// Fork: Instant 6-Archetype Hatch picker for mobile (fetched live via `agy.bots.archetypes.list`,
// customizable name/model/fallback/budget/autonomy/triggers, hatching atomically via `agy.bots.archetypes.hatch`).
import {
  AGY_FAILOVER_COOLDOWN_DEFAULT_SEC,
  type AgyBotArchetypeId,
  type AgyBotArchetypeSpec,
  type BotId,
  type EnvironmentId,
  type ModelSelection,
  type ProjectId,
} from "@t3tools/contracts";
import { part, plural, useGT, useMessages } from "gt-react-native";
import { useState } from "react";
import { Pressable, View } from "react-native";

import { AppText as Text, AppTextInput as TextInput } from "../../components/ui/AppText";
import { NativeSwitch } from "../../components/ui/NativeSwitch";
import { buildModelOptions } from "../../lib/modelOptions";
import { useEnvironmentServerConfig, useProjects } from "../../state/entities";
import {
  agyBotsV2Environment,
  hasAgyBotsV2Capability,
  useCanHatchBotArchetype,
  useMobileBotArchetypes,
  useSwarmBotEnvironments,
} from "../../state/swarmBot";
import { useAtomCommand } from "../../state/use-atom-command";
import { BotCell } from "./BotCell";
import { BotProfileV2Section } from "./BotProfileV2Section";
import { SwarmBotButton, SwarmBotChip } from "./SwarmBotButton";
import { settleSwarmBotCommand } from "./swarm-bot-commands";
import {
  BOT_AUTONOMY_LEVEL_LABELS,
  createProfileV2Draft,
  formatCompactTokenCount,
  formatModelSelectionName,
  isValidBotHandle,
  parseProfileV2Draft,
  slugifyBotHandle,
  type BotProfileV2Draft,
} from "./swarm-bot-logic";
import { useSwarmBotPalette } from "./swarm-bot-palette";

interface ArchetypeCustomizationDraft {
  readonly archetypeId: AgyBotArchetypeId;
  readonly name: string;
  readonly handle: string;
  readonly handleTouched: boolean;
  readonly modelSelection: ModelSelection | null;
  readonly profile: BotProfileV2Draft;
  readonly enableStarterTriggers: boolean;
  readonly extraRoleInstructions: string;
  readonly projectIds: ReadonlyArray<ProjectId>;
}

function createCustomizationFromArchetype(spec: AgyBotArchetypeSpec): ArchetypeCustomizationDraft {
  return {
    archetypeId: spec.id,
    name: spec.name,
    handle: slugifyBotHandle(spec.name),
    handleTouched: false,
    modelSelection: null,
    profile: createProfileV2Draft({
      fallbackModelChain: [],
      autoFailoverEnabled: false,
      failoverCooldownSec: AGY_FAILOVER_COOLDOWN_DEFAULT_SEC,
      budget: spec.defaultBudget,
      autonomyPolicy: spec.autonomyPolicy,
    }),
    enableStarterTriggers: spec.starterTriggerDrafts.some((trigger) => trigger.enabledByDefault),
    extraRoleInstructions: "",
    projectIds: [],
  };
}

export function BotArchetypeHatchPicker(props: {
  readonly initialEnvironmentId: EnvironmentId;
  readonly onHatched: (environmentId: EnvironmentId, botId: BotId) => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const palette = useSwarmBotPalette();
  const { withBots } = useSwarmBotEnvironments();
  const v2Environments = withBots.filter(hasAgyBotsV2Capability);
  const [selectedEnvironmentId, setSelectedEnvironmentId] = useState<EnvironmentId>(
    props.initialEnvironmentId,
  );
  const effectiveEnvironmentId =
    v2Environments.some((env) => env.environmentId === selectedEnvironmentId) ||
    v2Environments.length === 0
      ? selectedEnvironmentId
      : v2Environments[0]!.environmentId;

  const archetypesQuery = useMobileBotArchetypes(effectiveEnvironmentId);
  const canHatch = useCanHatchBotArchetype(effectiveEnvironmentId);
  const hatchArchetype = useAtomCommand(agyBotsV2Environment.hatchArchetype, {
    reportFailure: false,
  });
  const serverConfig = useEnvironmentServerConfig(effectiveEnvironmentId);
  const projects = useProjects().filter(
    (project) => project.environmentId === effectiveEnvironmentId && project.archivedAt == null,
  );

  const archetypes = archetypesQuery.data?.archetypes ?? [];
  const [customization, setCustomization] = useState<ArchetypeCustomizationDraft | null>(null);
  const [modelPickerOpen, setModelPickerOpen] = useState(false);
  const [showAdvanced, setShowAdvanced] = useState(false);
  const [hatching, setHatching] = useState(false);

  const activeSpec =
    archetypes.find((entry) => entry.id === customization?.archetypeId) ?? archetypes[0] ?? null;
  const activeDraft =
    customization !== null && activeSpec !== null && customization.archetypeId === activeSpec.id
      ? customization
      : activeSpec !== null
        ? createCustomizationFromArchetype(activeSpec)
        : null;

  const selectArchetype = (spec: AgyBotArchetypeSpec) => {
    setCustomization(createCustomizationFromArchetype(spec));
    setModelPickerOpen(false);
  };

  const updateDraft = (
    updater: (current: ArchetypeCustomizationDraft) => ArchetypeCustomizationDraft,
  ) => {
    if (activeDraft === null) return;
    setCustomization(updater(activeDraft));
  };

  const modelOptions = serverConfig
    ? buildModelOptions(serverConfig, activeDraft?.modelSelection ?? null, undefined, null).filter(
        (option) => !option.isHidden && !option.isUnavailable,
      )
    : [];

  const parsedProfile = activeDraft !== null ? parseProfileV2Draft(activeDraft.profile, m) : null;
  const trimmedName = activeDraft?.name.trim() ?? "";
  const trimmedHandle = activeDraft?.handle.trim() ?? "";
  const validationProblem =
    activeDraft === null
      ? null
      : trimmedName.length === 0
        ? gt`Give the bot a name.`
        : !isValidBotHandle(trimmedHandle)
          ? gt`A handle uses lowercase letters, digits, dashes or underscores, 32 at most.`
          : parsedProfile !== null && !parsedProfile.ok
            ? parsedProfile.error
            : null;

  const hatchNow = async () => {
    if (
      hatching ||
      !canHatch ||
      activeSpec === null ||
      activeDraft === null ||
      parsedProfile === null ||
      !parsedProfile.ok ||
      validationProblem !== null
    ) {
      return;
    }
    setHatching(true);
    const trimmedExtra = activeDraft.extraRoleInstructions.trim();
    const result = await settleSwarmBotCommand(
      hatchArchetype({
        environmentId: effectiveEnvironmentId,
        input: {
          archetypeId: activeSpec.id,
          name: trimmedName,
          handle: trimmedHandle,
          modelSelection: activeDraft.modelSelection,
          fallbackModelChain: parsedProfile.fallbackModelChain,
          autoFailoverEnabled: parsedProfile.autoFailoverEnabled,
          budget: parsedProfile.budget,
          autonomyPolicy: parsedProfile.autonomyPolicy,
          projectIds: [...activeDraft.projectIds],
          enableStarterTriggers: activeDraft.enableStarterTriggers,
          ...(trimmedExtra.length > 0 ? { extraRoleInstructions: trimmedExtra } : {}),
        },
      }),
      gt`Could not hatch the bot`,
    );
    setHatching(false);
    if (result !== null) {
      props.onHatched(effectiveEnvironmentId, result.bot.id);
    }
  };

  return (
    <View style={{ gap: 16 }}>
      {v2Environments.length > 1 ? (
        <View style={{ gap: 6 }}>
          <Text className="font-t3-medium text-sm" style={{ color: palette.ink }}>
            {gt`Target environment`}
          </Text>
          <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
            {v2Environments.map((environment) => (
              <SwarmBotChip
                key={environment.environmentId}
                label={environment.label}
                selected={environment.environmentId === effectiveEnvironmentId}
                onPress={() => {
                  setSelectedEnvironmentId(environment.environmentId);
                  setModelPickerOpen(false);
                }}
              />
            ))}
          </View>
        </View>
      ) : null}

      <View style={{ gap: 8 }}>
        <Text className="font-t3-medium text-sm" style={{ color: palette.ink }}>
          {gt`Choose an archetype`}
        </Text>
        <Text className="text-xs" style={{ color: palette.inkMuted }}>
          {gt`Each archetype seeds a role prompt, starter memories, playbooks, budget, and autonomy policy in one step.`}
        </Text>

        {archetypesQuery.isPending && archetypes.length === 0 ? (
          <Text className="py-4 text-center text-sm" style={{ color: palette.inkMuted }}>
            {gt`Loading archetypes…`}
          </Text>
        ) : null}

        {archetypesQuery.error ? (
          <View style={{ gap: 8 }}>
            <Text className="text-sm" style={{ color: palette.nectar }}>
              {archetypesQuery.error}
            </Text>
            <SwarmBotButton
              tone="quiet"
              label={gt`Retry`}
              onPress={() => archetypesQuery.refresh()}
            />
          </View>
        ) : null}

        <View style={{ gap: 10 }}>
          {archetypes.map((spec) => {
            const selected = activeSpec?.id === spec.id;
            const avatar = spec.avatar ?? {
              kind: "icon" as const,
              value: "bot",
              color: "warning" as const,
            };
            return (
              <Pressable
                key={spec.id}
                accessibilityRole="radio"
                accessibilityState={{ selected }}
                accessibilityLabel={`${spec.name}: ${spec.tagline}`}
                onPress={() => selectArchetype(spec)}
                style={({ pressed }) => ({
                  flexDirection: "row",
                  alignItems: "flex-start",
                  gap: 12,
                  padding: 12,
                  borderRadius: 16,
                  borderWidth: selected ? 2 : 1,
                  borderColor: selected ? palette.honey : palette.wax,
                  backgroundColor: pressed ? palette.cellPressed : palette.cell,
                })}
              >
                <BotCell avatar={avatar} bee={spec.bee} size={42} surface={palette.cell} />
                <View className="min-w-0 flex-1" style={{ gap: 4 }}>
                  <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
                    <Text
                      className="shrink font-t3-bold text-base"
                      style={{ color: palette.ink }}
                      numberOfLines={1}
                    >
                      {spec.name}
                    </Text>
                    <View
                      style={{
                        paddingHorizontal: 7,
                        paddingVertical: 2,
                        borderRadius: 999,
                        borderWidth: 1,
                        borderColor: palette.wax,
                        backgroundColor: palette.ground,
                      }}
                    >
                      <Text className="text-xs" style={{ color: palette.inkMuted }}>
                        {m(BOT_AUTONOMY_LEVEL_LABELS[spec.autonomyPolicy.level])}
                      </Text>
                    </View>
                  </View>
                  <Text className="text-xs leading-normal" style={{ color: palette.inkMuted }}>
                    {spec.tagline}
                  </Text>
                  <Text className="text-xs" style={{ color: palette.honeyInk }}>
                    {gt`${plural({ count: spec.starterMemories.length }, { one: part`${{ count: spec.starterMemories.length }} memory`, other: part`${{ count: spec.starterMemories.length }} memories` })} · ${plural({ count: spec.starterPlaybooks.length }, { one: part`${{ count: spec.starterPlaybooks.length }} playbook`, other: part`${{ count: spec.starterPlaybooks.length }} playbooks` })} · ${plural({ count: spec.starterTriggerDrafts.length }, { one: part`${{ count: spec.starterTriggerDrafts.length }} trigger`, other: part`${{ count: spec.starterTriggerDrafts.length }} triggers` })}`}
                  </Text>
                  {spec.defaultBudget.maxDailyTokens !== null ||
                  spec.defaultBudget.maxDailySpendUsd !== null ? (
                    <Text className="text-xs" style={{ color: palette.inkMuted }}>
                      {spec.defaultBudget.maxDailySpendUsd !== null
                        ? gt`Default daily cap: $${{ usd: spec.defaultBudget.maxDailySpendUsd.toFixed(2) }}`
                        : gt`Default daily cap: ${{ tokens: formatCompactTokenCount(spec.defaultBudget.maxDailyTokens ?? 0) }} tokens`}
                    </Text>
                  ) : null}
                </View>
              </Pressable>
            );
          })}
        </View>
      </View>

      {activeSpec !== null && activeDraft !== null ? (
        <View style={{ gap: 14 }}>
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
            <Text className="font-t3-bold text-sm" style={{ color: palette.ink }}>
              {gt`Customize ${{ name: activeSpec.name }}`}
            </Text>

            <View style={{ gap: 4 }}>
              <Text className="font-t3-medium text-xs" style={{ color: palette.ink }}>
                {gt`Name`}
              </Text>
              <TextInput
                value={activeDraft.name}
                onChangeText={(nextName) =>
                  updateDraft((current) => ({
                    ...current,
                    name: nextName,
                    ...(current.handleTouched ? {} : { handle: slugifyBotHandle(nextName) }),
                  }))
                }
                maxLength={100}
                accessibilityLabel={gt`Archetype bot name`}
              />
            </View>

            <View style={{ gap: 4 }}>
              <Text className="font-t3-medium text-xs" style={{ color: palette.ink }}>
                {gt`Handle`}
              </Text>
              <TextInput
                value={activeDraft.handle}
                onChangeText={(nextHandle) =>
                  updateDraft((current) => ({
                    ...current,
                    handle: nextHandle.toLowerCase(),
                    handleTouched: true,
                  }))
                }
                autoCapitalize="none"
                autoCorrect={false}
                maxLength={32}
                accessibilityLabel={gt`Archetype bot handle`}
              />
            </View>

            <View style={{ gap: 6 }}>
              <Text className="font-t3-medium text-xs" style={{ color: palette.ink }}>
                {gt`Primary model`}
              </Text>
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={gt`Choose primary model`}
                onPress={() => setModelPickerOpen((open) => !open)}
                style={({ pressed }) => ({
                  flexDirection: "row",
                  alignItems: "center",
                  justifyContent: "space-between",
                  paddingHorizontal: 12,
                  paddingVertical: 10,
                  borderRadius: 12,
                  borderWidth: 1,
                  borderColor: palette.wax,
                  backgroundColor: pressed ? palette.cellPressed : palette.ground,
                })}
              >
                <Text className="text-sm" style={{ color: palette.ink }} numberOfLines={1}>
                  {activeDraft.modelSelection === null
                    ? gt`Use workspace or hive default`
                    : formatModelSelectionName(activeDraft.modelSelection, serverConfig).label}
                </Text>
                <Text className="font-t3-medium text-xs" style={{ color: palette.honeyInk }}>
                  {modelPickerOpen
                    ? gt({ context: "verb, closes model picker" })`Close`
                    : gt({ context: "verb, opens model picker" })`Change`}
                </Text>
              </Pressable>
              {modelPickerOpen ? (
                <View style={{ gap: 6 }}>
                  <SwarmBotChip
                    label={gt`Workspace default`}
                    selected={activeDraft.modelSelection === null}
                    onPress={() => {
                      updateDraft((current) => ({ ...current, modelSelection: null }));
                      setModelPickerOpen(false);
                    }}
                  />
                  {modelOptions.map((option) => {
                    const selected =
                      activeDraft.modelSelection !== null &&
                      activeDraft.modelSelection.instanceId === option.selection.instanceId &&
                      activeDraft.modelSelection.model === option.selection.model;
                    return (
                      <SwarmBotChip
                        key={option.key}
                        label={`${option.label} · ${option.providerLabel}`}
                        selected={selected}
                        onPress={() => {
                          updateDraft((current) => ({
                            ...current,
                            modelSelection: option.selection,
                          }));
                          setModelPickerOpen(false);
                        }}
                      />
                    );
                  })}
                </View>
              ) : null}
            </View>

            {activeSpec.starterTriggerDrafts.length > 0 ? (
              <View
                style={{
                  flexDirection: "row",
                  alignItems: "center",
                  justifyContent: "space-between",
                  gap: 12,
                }}
              >
                <View className="min-w-0 flex-1" style={{ gap: 2 }}>
                  <Text className="font-t3-medium text-sm" style={{ color: palette.ink }}>
                    {gt`Enable starter triggers`}
                  </Text>
                  <Text className="text-xs" style={{ color: palette.inkMuted }}>
                    {activeSpec.starterTriggerDrafts.map((trigger) => trigger.name).join(" · ")}
                  </Text>
                </View>
                <NativeSwitch
                  accessibilityLabel={gt`Enable starter triggers`}
                  value={activeDraft.enableStarterTriggers}
                  onValueChange={(enableStarterTriggers) =>
                    updateDraft((current) => ({ ...current, enableStarterTriggers }))
                  }
                />
              </View>
            ) : null}

            {projects.length > 0 ? (
              <View style={{ gap: 6 }}>
                <Text className="font-t3-medium text-xs" style={{ color: palette.ink }}>
                  {gt`Assigned projects`}
                </Text>
                <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
                  {projects.map((project) => {
                    const selected = activeDraft.projectIds.includes(project.id);
                    return (
                      <SwarmBotChip
                        key={project.id}
                        role="checkbox"
                        label={project.title}
                        selected={selected}
                        onPress={() =>
                          updateDraft((current) => ({
                            ...current,
                            projectIds: current.projectIds.includes(project.id)
                              ? current.projectIds.filter((id) => id !== project.id)
                              : [...current.projectIds, project.id],
                          }))
                        }
                      />
                    );
                  })}
                </View>
              </View>
            ) : null}

            <View style={{ gap: 4 }}>
              <Text className="font-t3-medium text-xs" style={{ color: palette.ink }}>
                {gt`Extra instructions (optional)`}
              </Text>
              <TextInput
                value={activeDraft.extraRoleInstructions}
                onChangeText={(extraRoleInstructions) =>
                  updateDraft((current) => ({ ...current, extraRoleInstructions }))
                }
                multiline
                placeholder={gt`Add repo conventions, team rules, or escalation preferences.`}
                accessibilityLabel={gt`Extra role instructions`}
              />
            </View>
          </View>

          <SwarmBotButton
            tone="quiet"
            label={
              showAdvanced
                ? gt`Hide fallback, budget & autonomy`
                : gt`Customize fallback, budget & autonomy`
            }
            onPress={() => setShowAdvanced((open) => !open)}
          />

          {showAdvanced ? (
            <BotProfileV2Section
              draft={activeDraft.profile}
              onChange={(profile) => updateDraft((current) => ({ ...current, profile }))}
              serverConfig={serverConfig}
              showToolScopes={false}
            />
          ) : null}

          {validationProblem !== null ? (
            <Text className="text-sm" style={{ color: palette.nectar }}>
              {validationProblem}
            </Text>
          ) : null}

          {!canHatch ? (
            <Text className="text-xs" style={{ color: palette.inkMuted }}>
              {gt`You do not have permission to hatch bots in this environment.`}
            </Text>
          ) : null}

          <SwarmBotButton
            label={gt`Hatch ${{ name: trimmedName || activeSpec.name }}`}
            disabled={!canHatch || validationProblem !== null}
            loading={hatching}
            onPress={() => void hatchNow()}
          />
        </View>
      ) : null}
    </View>
  );
}
