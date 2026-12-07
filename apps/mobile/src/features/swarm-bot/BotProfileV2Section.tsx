// Fork: Reusable Bot Profile v2 editor (Fallback Model Chain, Operational Budgets + live utilization,
// and Autonomy Policy + per-app MCP tool allowlist) for mobile Bot Editor and Archetype Hatch.
import {
  AGY_AUTONOMY_APPROVAL_GATES,
  AGY_BOT_AUTONOMY_LEVELS,
  AGY_BUDGET_WARNING_MAX_PCT,
  AGY_BUDGET_WARNING_MIN_PCT,
  AGY_FAILOVER_COOLDOWN_MAX_SEC,
  AGY_FAILOVER_COOLDOWN_MIN_SEC,
  AGY_FAILOVER_TRIGGERS,
  AGY_FALLBACK_MODEL_CHAIN_MAX_LENGTH,
  type AgyBotBudgetUsageSnapshot,
  type AgyBudgetExceedAction,
  type AgyFallbackModelEntry,
  type ModelSelection,
  type ServerConfig,
} from "@t3tools/contracts";
import { part, plural, useGT, useMessages } from "gt-react-native";
import { useState } from "react";
import { Pressable, View } from "react-native";

import { AppText as Text, AppTextInput as TextInput } from "../../components/ui/AppText";
import { NativeSwitch } from "../../components/ui/NativeSwitch";
import { buildModelOptions } from "../../lib/modelOptions";
import { SwarmBotButton, SwarmBotChip } from "./SwarmBotButton";
import {
  BOT_APPROVAL_GATE_LABELS,
  BOT_AUTONOMY_LEVEL_DESCRIPTIONS,
  BOT_AUTONOMY_LEVEL_LABELS,
  BOT_BUDGET_EXCEED_LABELS,
  BOT_BUDGET_STATUS_LABELS,
  BOT_FAILOVER_TRIGGER_LABELS,
  computeBudgetUtilization,
  formatBudgetUtilizationHeadline,
  formatCompactTokenCount,
  formatModelSelectionName,
  moveListItem,
  normalizeToolScopeAppKey,
  parseProfileV2Draft,
  toggleApprovalGate,
  toggleFailoverTrigger,
  type BotProfileV2Draft,
} from "./swarm-bot-logic";
import { swarmBotBudgetColor, useSwarmBotPalette } from "./swarm-bot-palette";

const BUDGET_EXCEED_ACTIONS: ReadonlyArray<AgyBudgetExceedAction> = [
  "warn",
  "pause_and_ask",
  "stop",
];

function modelKey(selection: ModelSelection): string {
  return `${selection.instanceId}::${selection.model}`;
}

export interface BotProfileV2SectionProps {
  readonly draft: BotProfileV2Draft;
  readonly onChange: (next: BotProfileV2Draft) => void;
  readonly serverConfig: ServerConfig | null;
  readonly connectedAppIds?: ReadonlyArray<string>;
  readonly usage?: AgyBotBudgetUsageSnapshot | null;
  readonly paused?: boolean;
  readonly onTogglePaused?: (nextPaused: boolean) => void;
  readonly togglingPaused?: boolean;
  readonly disabled?: boolean;
  readonly showToolScopes?: boolean;
  readonly validationError?: string | null;
}

export function BotProfileV2Section(props: BotProfileV2SectionProps) {
  const gt = useGT();
  const m = useMessages();
  const palette = useSwarmBotPalette();
  const { draft, onChange, serverConfig, disabled = false } = props;
  const showToolScopes = props.showToolScopes ?? true;
  const [addModelOpen, setAddModelOpen] = useState(false);
  const [newScopeAppId, setNewScopeAppId] = useState("");

  const patch = (next: Partial<BotProfileV2Draft>) => onChange({ ...draft, ...next });

  const modelOptions = serverConfig
    ? buildModelOptions(serverConfig, null, undefined, null).filter(
        (option) => !option.isHidden && !option.isUnavailable,
      )
    : [];
  const existingKeys = new Set(draft.fallbackModelChain.map((entry) => modelKey(entry.selection)));
  const addableModels = modelOptions.filter(
    (option) => !existingKeys.has(modelKey(option.selection)),
  );
  const canAddMoreFallbacks =
    !disabled && draft.fallbackModelChain.length < AGY_FALLBACK_MODEL_CHAIN_MAX_LENGTH;

  const addFallbackModel = (selection: ModelSelection) => {
    if (!canAddMoreFallbacks || existingKeys.has(modelKey(selection))) return;
    const entry: AgyFallbackModelEntry = {
      selection,
      triggerOn: [...AGY_FAILOVER_TRIGGERS],
    };
    patch({ fallbackModelChain: [...draft.fallbackModelChain, entry] });
    setAddModelOpen(false);
  };

  const removeFallbackModel = (index: number) => {
    if (disabled) return;
    patch({
      fallbackModelChain: draft.fallbackModelChain.filter((_, current) => current !== index),
    });
  };

  const moveFallbackModel = (index: number, delta: -1 | 1) => {
    if (disabled) return;
    patch({ fallbackModelChain: moveListItem(draft.fallbackModelChain, index, delta) });
  };

  const toggleFallbackTrigger = (
    index: number,
    trigger: (typeof AGY_FAILOVER_TRIGGERS)[number],
  ) => {
    if (disabled) return;
    patch({
      fallbackModelChain: draft.fallbackModelChain.map((entry, current) =>
        current === index
          ? { ...entry, triggerOn: toggleFailoverTrigger(entry.triggerOn, trigger) }
          : entry,
      ),
    });
  };

  const scopeAppIds = [
    ...new Set([
      ...(props.connectedAppIds ?? []).map(normalizeToolScopeAppKey),
      ...Object.keys(draft.allowedToolScopesText).map(normalizeToolScopeAppKey),
    ]),
  ].filter((id) => id.length > 0);

  const updateAppScopeText = (appId: string, value: string) => {
    const normalized = normalizeToolScopeAppKey(appId);
    if (disabled || normalized.length === 0) return;
    patch({
      allowedToolScopesText: {
        ...draft.allowedToolScopesText,
        [normalized]: value,
      },
    });
  };

  const addCustomScopeApp = () => {
    const normalized = normalizeToolScopeAppKey(newScopeAppId);
    if (disabled || normalized.length === 0) return;
    if (!(normalized in draft.allowedToolScopesText)) {
      patch({
        allowedToolScopesText: {
          ...draft.allowedToolScopesText,
          [normalized]: "",
        },
      });
    }
    setNewScopeAppId("");
  };

  const parsedDraft = parseProfileV2Draft(draft, m);
  const utilization =
    props.usage != null && parsedDraft.ok
      ? computeBudgetUtilization(parsedDraft.budget, props.usage)
      : null;

  return (
    <View style={{ gap: 16 }}>
      {props.paused !== undefined && props.onTogglePaused !== undefined ? (
        props.paused ? (
          <View
            testID="bot-profile-v2-paused-banner"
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
            <SwarmBotButton
              label={gt`Resume bot`}
              loading={props.togglingPaused === true}
              disabled={disabled}
              onPress={() => props.onTogglePaused?.(false)}
            />
          </View>
        ) : (
          <View
            testID="bot-profile-v2-active-banner"
            style={{
              flexDirection: "row",
              alignItems: "center",
              justifyContent: "space-between",
              gap: 12,
              padding: 14,
              borderRadius: 16,
              borderWidth: 1,
              borderColor: palette.wax,
              backgroundColor: palette.cell,
            }}
          >
            <View className="min-w-0 flex-1" style={{ gap: 2 }}>
              <Text className="font-t3-bold text-sm" style={{ color: palette.ink }}>
                {gt`Bot active`}
              </Text>
              <Text className="text-xs" style={{ color: palette.inkMuted }}>
                {gt`Pause this bot to block new turns without deleting its schedule.`}
              </Text>
            </View>
            <SmallActionPill
              label={gt`Pause bot`}
              disabled={disabled || props.togglingPaused === true}
              onPress={() => props.onTogglePaused?.(true)}
            />
          </View>
        )
      ) : null}

      {props.usage != null && utilization !== null ? (
        <BudgetUtilizationCard usage={props.usage} utilization={utilization} />
      ) : null}

      <SectionCard
        title={gt`Fallback model chain`}
        subtitle={gt`Automatically switch models on usage limits, rate limits, or transient errors (up to ${{ max: AGY_FALLBACK_MODEL_CHAIN_MAX_LENGTH }}).`}
      >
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
              {gt`Auto-failover`}
            </Text>
            <Text className="text-xs" style={{ color: palette.inkMuted }}>
              {gt`Advance through the chain automatically when a trigger fires.`}
            </Text>
          </View>
          <NativeSwitch
            accessibilityLabel={gt`Enable auto-failover`}
            value={draft.autoFailoverEnabled}
            disabled={disabled}
            onValueChange={(autoFailoverEnabled) => patch({ autoFailoverEnabled })}
          />
        </View>

        <CompactNumberField
          label={gt`Failover cooldown (seconds)`}
          value={draft.failoverCooldownSec}
          placeholder="120"
          hint={gt`Between ${{ min: AGY_FAILOVER_COOLDOWN_MIN_SEC }} and ${{ max: AGY_FAILOVER_COOLDOWN_MAX_SEC }} seconds before retrying primary.`}
          disabled={disabled}
          onChangeText={(failoverCooldownSec) => patch({ failoverCooldownSec })}
        />

        {draft.fallbackModelChain.length === 0 ? (
          <Text className="text-xs" style={{ color: palette.inkMuted }}>
            {gt`No fallback models configured yet.`}
          </Text>
        ) : (
          <View style={{ gap: 10 }}>
            {draft.fallbackModelChain.map((entry, index) => {
              const formatted = formatModelSelectionName(entry.selection, serverConfig);
              return (
                <View
                  key={modelKey(entry.selection)}
                  style={{
                    gap: 8,
                    padding: 10,
                    borderRadius: 12,
                    borderWidth: 1,
                    borderColor: palette.wax,
                    backgroundColor: palette.ground,
                  }}
                >
                  <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
                    <View className="min-w-0 flex-1">
                      <Text
                        className="font-t3-medium text-sm"
                        style={{ color: palette.ink }}
                        numberOfLines={1}
                      >
                        {`${index + 1}. ${formatted.label}`}
                      </Text>
                      {formatted.providerLabel ? (
                        <Text
                          className="text-xs"
                          style={{ color: palette.inkMuted }}
                          numberOfLines={1}
                        >
                          {formatted.providerLabel}
                        </Text>
                      ) : null}
                    </View>
                    <View style={{ flexDirection: "row", gap: 6 }}>
                      <SmallActionPill
                        label={gt({ context: "reorder fallback item up" })`Up`}
                        disabled={disabled || index === 0}
                        onPress={() => moveFallbackModel(index, -1)}
                      />
                      <SmallActionPill
                        label={gt({ context: "reorder fallback item down" })`Down`}
                        disabled={disabled || index === draft.fallbackModelChain.length - 1}
                        onPress={() => moveFallbackModel(index, 1)}
                      />
                      <SmallActionPill
                        label={gt({ context: "remove fallback item" })`Remove`}
                        tone="danger"
                        disabled={disabled}
                        onPress={() => removeFallbackModel(index)}
                      />
                    </View>
                  </View>
                  <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
                    {AGY_FAILOVER_TRIGGERS.map((trigger) => (
                      <SwarmBotChip
                        key={trigger}
                        role="checkbox"
                        label={m(BOT_FAILOVER_TRIGGER_LABELS[trigger])}
                        selected={entry.triggerOn.includes(trigger)}
                        disabled={disabled}
                        onPress={() => toggleFallbackTrigger(index, trigger)}
                      />
                    ))}
                  </View>
                </View>
              );
            })}
          </View>
        )}

        {canAddMoreFallbacks && addableModels.length > 0 ? (
          <View style={{ gap: 8 }}>
            <SmallActionPill
              label={
                addModelOpen
                  ? gt({ context: "close fallback model picker" })`Close model list`
                  : gt`Add fallback model`
              }
              onPress={() => setAddModelOpen((open) => !open)}
            />
            {addModelOpen ? (
              <View style={{ gap: 6 }}>
                {addableModels.map((option) => (
                  <Pressable
                    key={option.key}
                    accessibilityRole="button"
                    accessibilityLabel={gt`Add ${{ model: option.label }} as fallback`}
                    onPress={() => addFallbackModel(option.selection)}
                    style={({ pressed }) => ({
                      flexDirection: "row",
                      alignItems: "center",
                      justifyContent: "space-between",
                      gap: 8,
                      paddingHorizontal: 12,
                      paddingVertical: 9,
                      borderRadius: 12,
                      borderWidth: 1,
                      borderColor: palette.wax,
                      backgroundColor: pressed ? palette.cellPressed : palette.ground,
                    })}
                  >
                    <View className="min-w-0 flex-1">
                      <Text
                        className="font-t3-medium text-sm"
                        style={{ color: palette.ink }}
                        numberOfLines={1}
                      >
                        {option.label}
                      </Text>
                      <Text
                        className="text-xs"
                        style={{ color: palette.inkMuted }}
                        numberOfLines={1}
                      >
                        {option.providerLabel}
                      </Text>
                    </View>
                    <Text className="font-t3-medium text-xs" style={{ color: palette.honeyInk }}>
                      {gt({ context: "verb, adds model to chain" })`Add`}
                    </Text>
                  </Pressable>
                ))}
              </View>
            ) : null}
          </View>
        ) : null}
      </SectionCard>

      <SectionCard
        title={gt`Operational budgets`}
        subtitle={gt`Cap run and daily consumption. Leave a field blank for no cap.`}
      >
        <CompactNumberField
          label={gt`Max tokens per run`}
          value={draft.maxTokensPerRun}
          placeholder={gt`Unlimited`}
          disabled={disabled}
          onChangeText={(maxTokensPerRun) => patch({ maxTokensPerRun })}
        />
        <CompactNumberField
          label={gt`Max turns per run`}
          value={draft.maxTurnsPerRun}
          placeholder={gt`Unlimited`}
          disabled={disabled}
          onChangeText={(maxTurnsPerRun) => patch({ maxTurnsPerRun })}
        />
        <CompactNumberField
          label={gt`Max duration per run (seconds)`}
          value={draft.maxDurationSec}
          placeholder={gt`Unlimited`}
          disabled={disabled}
          onChangeText={(maxDurationSec) => patch({ maxDurationSec })}
        />
        <CompactNumberField
          label={gt`Max daily tokens`}
          value={draft.maxDailyTokens}
          placeholder={gt`Unlimited`}
          disabled={disabled}
          onChangeText={(maxDailyTokens) => patch({ maxDailyTokens })}
        />
        <CompactNumberField
          label={gt`Max daily spend (USD)`}
          value={draft.maxDailySpendUsd}
          placeholder={gt`Unlimited`}
          keyboardType="decimal-pad"
          disabled={disabled}
          onChangeText={(maxDailySpendUsd) => patch({ maxDailySpendUsd })}
        />
        <CompactNumberField
          label={gt`Warning threshold (%)`}
          value={draft.warningThresholdPct}
          placeholder="80"
          hint={gt`Warn between ${{ min: AGY_BUDGET_WARNING_MIN_PCT }}% and ${{ max: AGY_BUDGET_WARNING_MAX_PCT }}% of any configured limit.`}
          disabled={disabled}
          onChangeText={(warningThresholdPct) => patch({ warningThresholdPct })}
        />
        <View style={{ gap: 6 }}>
          <Text className="font-t3-medium text-xs" style={{ color: palette.ink }}>
            {gt`When budget is exceeded`}
          </Text>
          <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
            {BUDGET_EXCEED_ACTIONS.map((action) => (
              <SwarmBotChip
                key={action}
                label={m(BOT_BUDGET_EXCEED_LABELS[action])}
                selected={draft.onExceed === action}
                disabled={disabled}
                onPress={() => patch({ onExceed: action })}
              />
            ))}
          </View>
        </View>
      </SectionCard>

      <SectionCard
        title={gt`Autonomy policy`}
        subtitle={m(BOT_AUTONOMY_LEVEL_DESCRIPTIONS[draft.autonomyLevel])}
      >
        <View style={{ gap: 6 }}>
          <Text className="font-t3-medium text-xs" style={{ color: palette.ink }}>
            {gt`Autonomy level`}
          </Text>
          <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
            {AGY_BOT_AUTONOMY_LEVELS.map((level) => (
              <SwarmBotChip
                key={level}
                label={m(BOT_AUTONOMY_LEVEL_LABELS[level])}
                selected={draft.autonomyLevel === level}
                disabled={disabled}
                onPress={() => patch({ autonomyLevel: level })}
              />
            ))}
          </View>
        </View>

        <View style={{ gap: 6 }}>
          <Text className="font-t3-medium text-xs" style={{ color: palette.ink }}>
            {gt`Require your approval for`}
          </Text>
          <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
            {AGY_AUTONOMY_APPROVAL_GATES.map((gate) => (
              <SwarmBotChip
                key={gate}
                role="checkbox"
                label={m(BOT_APPROVAL_GATE_LABELS[gate])}
                selected={draft.requireApprovalFor.includes(gate)}
                disabled={disabled}
                onPress={() =>
                  patch({ requireApprovalFor: toggleApprovalGate(draft.requireApprovalFor, gate) })
                }
              />
            ))}
          </View>
        </View>

        {showToolScopes ? (
          <View style={{ gap: 8 }}>
            <Text className="font-t3-medium text-xs" style={{ color: palette.ink }}>
              {gt`Per-app allowed MCP tools`}
            </Text>
            <Text className="text-xs" style={{ color: palette.inkMuted }}>
              {gt`Comma-separated tool names per app. Leave blank to inherit the app's read/write scope.`}
            </Text>
            {scopeAppIds.map((appId) => (
              <View key={appId} style={{ gap: 4 }}>
                <Text className="font-t3-medium text-xs" style={{ color: palette.ink }}>
                  {appId}
                </Text>
                <TextInput
                  value={draft.allowedToolScopesText[appId] ?? ""}
                  onChangeText={(value) => updateAppScopeText(appId, value)}
                  editable={!disabled}
                  autoCapitalize="none"
                  autoCorrect={false}
                  placeholder={gt`Inherit app scope (e.g. list_prs, create_comment)`}
                  accessibilityLabel={gt`Allowed tools for ${{ app: appId }}`}
                />
              </View>
            ))}
            {!disabled ? (
              <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
                <View className="min-w-0 flex-1">
                  <TextInput
                    value={newScopeAppId}
                    onChangeText={setNewScopeAppId}
                    autoCapitalize="none"
                    autoCorrect={false}
                    placeholder={gt`Add app ID (e.g. github)`}
                    accessibilityLabel={gt`App ID for tool allowlist`}
                  />
                </View>
                <SmallActionPill
                  label={gt({ context: "verb, adds app to tool allowlist" })`Add app`}
                  disabled={newScopeAppId.trim().length === 0}
                  onPress={addCustomScopeApp}
                />
              </View>
            ) : null}
          </View>
        ) : null}
      </SectionCard>

      {props.validationError ? (
        <Text className="text-sm" style={{ color: palette.nectar }}>
          {props.validationError}
        </Text>
      ) : null}
    </View>
  );
}

export function BudgetUtilizationCard(props: {
  readonly usage: AgyBotBudgetUsageSnapshot;
  readonly utilization: ReturnType<typeof computeBudgetUtilization>;
}) {
  const gt = useGT();
  const m = useMessages();
  const palette = useSwarmBotPalette();
  const statusColor = swarmBotBudgetColor(props.utilization.status, palette);
  const barPercent = props.utilization.clampedMaxPercent ?? 0;

  return (
    <View
      style={{
        gap: 8,
        padding: 14,
        borderRadius: 16,
        borderWidth: 1,
        borderColor: palette.wax,
        backgroundColor: palette.cell,
      }}
    >
      <View
        style={{
          flexDirection: "row",
          alignItems: "center",
          justifyContent: "space-between",
          gap: 8,
        }}
      >
        <Text className="font-t3-medium text-sm" style={{ color: palette.ink }}>
          {gt`Live budget usage`}
        </Text>
        <Text className="font-t3-bold text-xs" style={{ color: statusColor }}>
          {m(BOT_BUDGET_STATUS_LABELS[props.utilization.status])}
        </Text>
      </View>
      <Text className="text-sm" style={{ color: palette.ink }}>
        {formatBudgetUtilizationHeadline(props.utilization, props.usage, m)}
      </Text>
      {props.utilization.hasConfiguredLimit ? (
        <View
          accessibilityRole="progressbar"
          accessibilityValue={{ min: 0, max: 100, now: Math.round(barPercent) }}
          style={{
            height: 6,
            borderRadius: 3,
            backgroundColor: palette.wax,
            overflow: "hidden",
          }}
        >
          <View
            style={{
              height: "100%",
              width: `${barPercent}%`,
              borderRadius: 3,
              backgroundColor: props.utilization.status === "ok" ? palette.wing : statusColor,
            }}
          />
        </View>
      ) : null}
      <Text className="text-xs" style={{ color: palette.inkMuted }}>
        {gt`Today: ${{ tokens: formatCompactTokenCount(props.usage.dailyTokensUsed) }} tokens · $${{ spend: props.usage.dailySpendUsd.toFixed(2) }} · ${plural({ count: props.usage.dailyRunsCount }, { one: part`${{ count: props.usage.dailyRunsCount }} run`, other: part`${{ count: props.usage.dailyRunsCount }} runs` })}`}
      </Text>
      {props.usage.exceededReason ? (
        <Text className="text-xs" style={{ color: palette.nectar }}>
          {props.usage.exceededReason}
        </Text>
      ) : null}
    </View>
  );
}

function SectionCard(props: {
  readonly title: string;
  readonly subtitle: string;
  readonly children: React.ReactNode;
}) {
  const palette = useSwarmBotPalette();
  return (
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
      <View style={{ gap: 2 }}>
        <Text className="font-t3-medium text-sm" style={{ color: palette.ink }}>
          {props.title}
        </Text>
        <Text className="text-xs" style={{ color: palette.inkMuted }}>
          {props.subtitle}
        </Text>
      </View>
      {props.children}
    </View>
  );
}

function CompactNumberField(props: {
  readonly label: string;
  readonly value: string;
  readonly placeholder: string;
  readonly hint?: string;
  readonly keyboardType?: "number-pad" | "decimal-pad";
  readonly disabled: boolean;
  readonly onChangeText: (value: string) => void;
}) {
  const palette = useSwarmBotPalette();
  return (
    <View style={{ gap: 4 }}>
      <Text className="font-t3-medium text-xs" style={{ color: palette.ink }}>
        {props.label}
      </Text>
      <TextInput
        value={props.value}
        onChangeText={props.onChangeText}
        editable={!props.disabled}
        keyboardType={props.keyboardType ?? "number-pad"}
        placeholder={props.placeholder}
        accessibilityLabel={props.label}
      />
      {props.hint ? (
        <Text className="text-xs" style={{ color: palette.inkMuted }}>
          {props.hint}
        </Text>
      ) : null}
    </View>
  );
}

function SmallActionPill(props: {
  readonly label: string;
  readonly tone?: "default" | "danger";
  readonly disabled?: boolean;
  readonly onPress: () => void;
}) {
  const palette = useSwarmBotPalette();
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={props.label}
      accessibilityState={{ disabled: Boolean(props.disabled) }}
      disabled={props.disabled}
      onPress={props.onPress}
      style={({ pressed }) => ({
        paddingHorizontal: 10,
        paddingVertical: 5,
        borderRadius: 999,
        borderWidth: 1,
        borderColor: palette.wax,
        backgroundColor: pressed ? palette.cellPressed : palette.cell,
        opacity: props.disabled ? 0.4 : 1,
        alignSelf: "flex-start",
      })}
    >
      <Text
        className="font-t3-medium text-xs"
        style={{ color: props.tone === "danger" ? palette.nectar : palette.ink }}
      >
        {props.label}
      </Text>
    </Pressable>
  );
}
