// Fork: Composer Swarm strategy, budget preset, and role-model override picker for Mobile-Nitro.
import { useAtomValue } from "@effect/atom-react";
import type { AgySwarmKind, AgySwarmStrategyMode, EnvironmentId } from "@t3tools/contracts";
import { Atom } from "effect/reactivity";
import { msg } from "gt-i18n";
import { useState } from "react";
import { Text, View } from "nitro-ui-renderer";

import { useMessages } from "../../../i18n/messages.ts";
import {
  getSwarmStrategyPreset,
  SWARM_STRATEGY_PRESETS,
  type AgySwarmBudgetPreset,
  type AgySwarmStrategyPreset,
} from "../../../state/agySwarm.ts";
import { serverEnvironment } from "../../../state/server.ts";
import { Button } from "../../../ui/Button.tsx";
import { Icon } from "../../../ui/Icon.tsx";
import { Pressable } from "../../../ui/Pressable.tsx";
import { useTheme } from "../../../ui/theme.ts";
import { buildModelOptions } from "../../modelPicker/modelOptions.ts";
import { SwarmBadge, SwarmCard, SwarmChip, SwarmField } from "./NitroSwarmPrimitives.tsx";
import {
  applyComposerBudgetPreset,
  applyComposerStrategy,
  clearAllComposerSwarmDirectives,
  getRoleSuggestionsForStrategy,
  parseComposerSwarmDirectives,
  removeComposerRoleModel,
  SWARM_BUDGET_PRESET_OPTIONS,
  upsertComposerRoleModel,
} from "./strategyPicker.logic.ts";

const NO_CONFIG_ATOM = Atom.make(null);

export interface NitroSwarmStrategyPickerProps {
  readonly draftText: string;
  readonly onChangeDraftText: (nextText: string) => void;
  readonly environmentId?: EnvironmentId | null;
  readonly disabled?: boolean;
  /** When true, shows even before `/swarm` is typed (e.g. inside command menus). Defaults to false. */
  readonly alwaysShow?: boolean;
  readonly defaultCommand?: AgySwarmKind;
}

function budgetPresetLabel(
  preset: AgySwarmBudgetPreset,
  m: ReturnType<typeof useMessages>,
): string {
  switch (preset) {
    case "light":
      return m(msg("Light"));
    case "standard":
      return m(msg("Standard"));
    case "deep":
      return m(msg("Deep"));
  }
}

function kindLabel(kind: AgySwarmKind, m: ReturnType<typeof useMessages>): string {
  switch (kind) {
    case "swarm":
      return m(msg("Swarm"));
    case "teamwork":
      return m(msg("Teamwork"));
    case "boost":
      return m(msg("Boost"));
  }
}

export function NitroSwarmStrategyPicker(props: NitroSwarmStrategyPickerProps) {
  const theme = useTheme();
  const m = useMessages();
  const [expanded, setExpanded] = useState(false);
  const [roleDraft, setRoleDraft] = useState("");
  const [modelDraft, setModelDraft] = useState("");
  const [roleDraftKey, setRoleDraftKey] = useState(0);

  const serverConfig = useAtomValue(
    props.environmentId ? serverEnvironment.configValueAtom(props.environmentId) : NO_CONFIG_ATOM,
  );

  const parsed = parseComposerSwarmDirectives(props.draftText);
  if (!parsed.isSwarmBoard && props.alwaysShow !== true) {
    return null;
  }
  if (parsed.isBoardUiCommand) {
    return null;
  }

  const defaultCommand = props.defaultCommand ?? "swarm";
  const disabled = props.disabled === true;
  const activePreset = parsed.strategy === null ? null : getSwarmStrategyPreset(parsed.strategy);
  const modelOptions = buildModelOptions(serverConfig, null, null, m).slice(0, 8);
  const roleSuggestions = getRoleSuggestionsForStrategy(parsed.strategy);
  const roleModelEntries = Object.entries(parsed.roleModels);

  const selectStrategy = (nextMode: AgySwarmStrategyMode | null) => {
    if (disabled) return;
    props.onChangeDraftText(applyComposerStrategy(props.draftText, nextMode, defaultCommand));
  };

  const selectBudget = (nextBudget: AgySwarmBudgetPreset | null) => {
    if (disabled) return;
    props.onChangeDraftText(applyComposerBudgetPreset(props.draftText, nextBudget, defaultCommand));
  };

  const addRoleModel = () => {
    if (disabled) return;
    const role = roleDraft.trim();
    const model = modelDraft.trim();
    if (!role || !model) return;
    props.onChangeDraftText(upsertComposerRoleModel(props.draftText, role, model, defaultCommand));
    setRoleDraft("");
    setModelDraft("");
    setRoleDraftKey((key) => key + 1);
  };

  const removeRole = (role: string) => {
    if (disabled) return;
    props.onChangeDraftText(removeComposerRoleModel(props.draftText, role));
  };

  const clearAll = () => {
    if (disabled) return;
    props.onChangeDraftText(clearAllComposerSwarmDirectives(props.draftText));
  };

  return (
    <View layout={{ gap: 8, paddingBottom: 6 }}>
      <View
        layout={{
          flexDirection: "row",
          alignItems: "center",
          flexWrap: "wrap",
          gap: 6,
        }}
      >
        <SwarmChip
          icon="flowchart"
          selected={activePreset !== null || expanded}
          disabled={disabled}
          label={
            activePreset
              ? m(msg`Strategy: ${{ label: m(activePreset.label) }}`)
              : m(msg("Strategy: Auto"))
          }
          onPress={() => setExpanded((open) => !open)}
        />
        {parsed.budget !== null ? (
          <SwarmBadge
            icon="slider.horizontal.3"
            label={m(msg`Budget: ${{ preset: budgetPresetLabel(parsed.budget, m) }}`)}
            tone="primary"
          />
        ) : null}
        {parsed.roleModelCount > 0 ? (
          <SwarmBadge
            icon="cpu"
            label={m(msg`${{ count: parsed.roleModelCount }} role models`)}
            tone="primary"
          />
        ) : null}
        {parsed.hasAnyDirective ? (
          <SwarmChip
            icon="xmark"
            tone="muted"
            disabled={disabled}
            label={m(msg("Clear"))}
            onPress={clearAll}
          />
        ) : null}
      </View>

      {expanded ? (
        <SwarmCard padding={12} gap={12}>
          <View
            layout={{
              flexDirection: "row",
              alignItems: "center",
              justifyContent: "space-between",
            }}
          >
            <View layout={{ gap: 2, flex: 1 }}>
              <Text fontSize={14} fontWeight="bold" color={theme.foreground}>
                {m(msg("Swarm strategy & directives"))}
              </Text>
              <Text fontSize={12} color={theme.secondary}>
                {m(msg("Configure topology, budget preset, and per-role models."))}
              </Text>
            </View>
            <Pressable
              onPress={() => setExpanded(false)}
              layout={{ paddingLeft: 8, paddingRight: 4, paddingTop: 4, paddingBottom: 4 }}
            >
              <Icon name="chevron.up" size={14} color={theme.secondary} />
            </Pressable>
          </View>

          <View layout={{ gap: 6 }}>
            <Pressable
              onPress={() => selectStrategy(null)}
              layout={{
                paddingLeft: 12,
                paddingRight: 12,
                paddingTop: 10,
                paddingBottom: 10,
                gap: 4,
                borderWidth: 1,
              }}
              style={{
                background: parsed.strategy === null ? theme.subtleStrong : theme.card,
                borderColor: parsed.strategy === null ? theme.primary : theme.borderSubtle,
                cornerRadius: 12,
              }}
            >
              <View
                layout={{
                  flexDirection: "row",
                  alignItems: "center",
                  justifyContent: "space-between",
                }}
              >
                <Text fontSize={13} fontWeight="bold" color={theme.foreground}>
                  {m(msg("Auto (default)"))}
                </Text>
                {parsed.strategy === null ? (
                  <Icon name="checkmark" size={14} color={theme.primaryText} />
                ) : null}
              </View>
              <Text fontSize={12} color={theme.secondary} numberOfLines={0}>
                {m(msg("Let the coordinator pick the orchestration topology automatically."))}
              </Text>
            </Pressable>

            {SWARM_STRATEGY_PRESETS.map((preset: AgySwarmStrategyPreset) => {
              const selected = parsed.strategy === preset.mode;
              return (
                <Pressable
                  key={preset.mode}
                  onPress={() => selectStrategy(preset.mode)}
                  layout={{
                    paddingLeft: 12,
                    paddingRight: 12,
                    paddingTop: 10,
                    paddingBottom: 10,
                    gap: 6,
                    borderWidth: 1,
                  }}
                  style={{
                    background: selected ? theme.subtleStrong : theme.card,
                    borderColor: selected ? theme.primary : theme.borderSubtle,
                    cornerRadius: 12,
                  }}
                >
                  <View
                    layout={{
                      flexDirection: "row",
                      alignItems: "center",
                      justifyContent: "space-between",
                      gap: 8,
                    }}
                  >
                    <View
                      layout={{
                        flexDirection: "row",
                        alignItems: "center",
                        flexWrap: "wrap",
                        gap: 6,
                        flex: 1,
                      }}
                    >
                      <Text fontSize={13} fontWeight="bold" color={theme.foreground}>
                        {m(preset.label)}
                      </Text>
                      <SwarmBadge label={kindLabel(preset.recommendedKind, m)} tone="muted" />
                    </View>
                    {selected ? (
                      <Icon name="checkmark" size={14} color={theme.primaryText} />
                    ) : null}
                  </View>
                  <Text fontSize={12} color={theme.secondary} numberOfLines={0}>
                    {m(preset.shortDescription)}
                  </Text>
                  <View layout={{ flexDirection: "row", flexWrap: "wrap", gap: 4 }}>
                    {preset.defaultStages.map((stage) => (
                      <SwarmBadge key={stage} label={stage} tone="neutral" />
                    ))}
                  </View>
                  <Text fontSize={11} color={theme.muted} numberOfLines={0}>
                    {m(preset.providerDiversityHint)}
                  </Text>
                </Pressable>
              );
            })}
          </View>

          <View layout={{ gap: 6 }}>
            <Text fontSize={12} fontWeight="semibold" color={theme.secondary}>
              {m(msg("Budget preset"))}
            </Text>
            <View layout={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
              <SwarmChip
                label={m(msg("Auto"))}
                selected={parsed.budget === null}
                disabled={disabled}
                onPress={() => selectBudget(null)}
              />
              {SWARM_BUDGET_PRESET_OPTIONS.map((preset) => (
                <SwarmChip
                  key={preset}
                  label={budgetPresetLabel(preset, m)}
                  selected={parsed.budget === preset}
                  disabled={disabled}
                  onPress={() => selectBudget(preset)}
                />
              ))}
            </View>
          </View>

          <View layout={{ gap: 8 }}>
            <Text fontSize={12} fontWeight="semibold" color={theme.secondary}>
              {m(msg("Role model overrides"))}
            </Text>
            {roleModelEntries.length > 0 ? (
              <View layout={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
                {roleModelEntries.map(([role, model]) => (
                  <SwarmChip
                    key={role}
                    icon="xmark"
                    tone="primary"
                    label={`${role}=${model}`}
                    disabled={disabled}
                    onPress={() => removeRole(role)}
                  />
                ))}
              </View>
            ) : null}

            <View layout={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
              {roleSuggestions.map((role) => (
                <SwarmChip
                  key={role}
                  label={role}
                  selected={roleDraft === role}
                  disabled={disabled}
                  onPress={() => {
                    setRoleDraft(role);
                    setRoleDraftKey((k) => k + 1);
                  }}
                />
              ))}
            </View>

            {modelOptions.length > 0 ? (
              <View layout={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
                {modelOptions.map((option) => {
                  const spec = `${option.selection.instanceId}/${option.selection.model}`;
                  return (
                    <SwarmChip
                      key={option.key}
                      label={option.shortName}
                      selected={modelDraft === spec}
                      disabled={disabled}
                      onPress={() => {
                        setModelDraft(spec);
                        setRoleDraftKey((k) => k + 1);
                      }}
                    />
                  );
                })}
              </View>
            ) : null}

            <View key={roleDraftKey} layout={{ gap: 8 }}>
              <SwarmField
                label={m(msg("Role"))}
                value={roleDraft}
                onChangeText={setRoleDraft}
                placeholder={m(msg("e.g. architect, verifier"))}
              />
              <SwarmField
                label={m(msg("Model"))}
                value={modelDraft}
                onChangeText={setModelDraft}
                placeholder={m(msg("e.g. provider/model-slug"))}
              />
            </View>
            <Button
              label={m(msg("Add role model"))}
              tone="secondary"
              compact
              icon="plus"
              disabled={disabled || roleDraft.trim().length === 0 || modelDraft.trim().length === 0}
              onPress={addRoleModel}
            />
          </View>
        </SwarmCard>
      ) : null}
    </View>
  );
}
