// Fork: Escalate a persistent Bot conversation into a coordinated Swarm v2 run.
import type {
  AgyBotEscalateToSwarmResult,
  AgySwarmKind,
  AgySwarmStrategyMode,
  BotId,
  EnvironmentId,
  ProjectId,
  ThreadId,
} from "@t3tools/contracts";
import { msg } from "gt-i18n";
import { useState } from "react";
import { Text, View } from "nitro-ui-renderer";

import { useMessages } from "../../../i18n/messages.ts";
import {
  extractAgyCommandError,
  resolveUnifiedBotPresence,
  useBotPresenceForEnvironment,
  useEnvironmentBots,
  useEscalateBotToSwarm,
} from "../../../state/agyBots.ts";
import {
  SWARM_STRATEGY_PRESETS,
  type AgySwarmBudgetPreset,
  type AgySwarmStrategyPreset,
} from "../../../state/agySwarm.ts";
import { Button } from "../../../ui/Button.tsx";
import { Icon } from "../../../ui/Icon.tsx";
import { NavigationBar } from "../../../ui/NavigationBar.tsx";
import { Pressable } from "../../../ui/Pressable.tsx";
import { ScrollPage } from "../../../ui/ScrollPage.tsx";
import { SegmentedControl } from "../../../ui/SegmentedControl.tsx";
import { useTheme } from "../../../ui/theme.ts";
import { alert } from "../../../ui/uikit.ts";
import { Switch } from "../../settings/controls.tsx";
import {
  SwarmBadge,
  SwarmCard,
  SwarmChip,
  SwarmField,
  SwarmSectionHeader,
} from "../swarm/NitroSwarmPrimitives.tsx";
import { SWARM_BUDGET_PRESET_OPTIONS } from "../swarm/strategyPicker.logic.ts";
import {
  buildEscalateToSwarmPayload,
  ESCALATE_RECENT_MESSAGE_PRESETS,
} from "./unification.logic.ts";

export interface NitroEscalatedSwarmTarget {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly title: string;
  readonly swarmId: string;
}

export interface NitroEscalateToSwarmScreenProps {
  readonly environmentId: EnvironmentId;
  readonly botId: BotId;
  readonly botName: string;
  readonly sourceThreadId: ThreadId | null;
  readonly projectId?: ProjectId | null;
  readonly resolveSourceThreadId?: () => Promise<ThreadId | null>;
  readonly onClose?: () => void;
  readonly onEscalated?: (result: AgyBotEscalateToSwarmResult) => void;
  readonly onOpenSwarm?: (target: NitroEscalatedSwarmTarget) => void;
}

export function NitroEscalateToSwarmScreen(props: NitroEscalateToSwarmScreenProps) {
  const theme = useTheme();
  const m = useMessages();
  const escalateCmd = useEscalateBotToSwarm(props.environmentId);
  const environmentBots = useEnvironmentBots(props.environmentId);
  const presenceMap = useBotPresenceForEnvironment(props.environmentId);

  const [title, setTitle] = useState(() => `${props.botName} Swarm`);
  const [goal, setGoal] = useState("");
  const [constraints, setConstraints] = useState("");
  const [includeConstraints, setIncludeConstraints] = useState(true);
  const [kind, setKind] = useState<AgySwarmKind>("swarm");
  const [strategy, setStrategy] = useState<AgySwarmStrategyMode | null>("coordinator_specialists");
  const [inheritMemory, setInheritMemory] = useState(true);
  const [inheritRecentMessages, setInheritRecentMessages] = useState<number>(12);
  const [workspace, setWorkspace] = useState<"inherit" | "worktree">("worktree");
  const [budgetPreset, setBudgetPreset] = useState<AgySwarmBudgetPreset | null>(null);
  const [recruitBotIds, setRecruitBotIds] = useState<ReadonlyArray<BotId>>([]);
  const [submitting, setSubmitting] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  const recruitableBots = environmentBots.filter((bot) => bot.id !== props.botId);

  const toggleRecruitBot = (botId: BotId) => {
    setRecruitBotIds((current) =>
      current.includes(botId) ? current.filter((id) => id !== botId) : [...current, botId],
    );
  };

  const handleSelectStrategy = (preset: AgySwarmStrategyPreset) => {
    setStrategy(preset.mode);
    setKind(preset.recommendedKind);
  };

  const handleEscalate = async () => {
    if (submitting || !escalateCmd.allowed) return;
    setSubmitting(true);
    setErrorMessage(null);

    let resolvedThreadId = props.sourceThreadId;
    if (resolvedThreadId === null && props.resolveSourceThreadId) {
      resolvedThreadId = await props.resolveSourceThreadId().catch(() => null);
    }

    if (resolvedThreadId === null) {
      setSubmitting(false);
      const msgText = m(msg("Open this bot's chat first so there is a thread to escalate."));
      setErrorMessage(msgText);
      alert(m(msg("Cannot escalate yet")), msgText);
      return;
    }

    const payload = buildEscalateToSwarmPayload({
      botId: props.botId,
      sourceThreadId: resolvedThreadId,
      title,
      goal,
      constraints,
      includeConstraints,
      strategy,
      kind,
      inheritMemory,
      inheritRecentMessages,
      workspace,
      budgetPreset,
      recruitBotIds,
      projectId: props.projectId ?? null,
    });

    const result = await escalateCmd.run(payload);
    setSubmitting(false);

    if (result._tag !== "Success") {
      const err = extractAgyCommandError(result);
      const message = err ?? m(msg("Could not escalate bot to a swarm."));
      setErrorMessage(message);
      alert(m(msg("Escalation failed")), message);
      return;
    }

    props.onEscalated?.(result.value);
    props.onOpenSwarm?.({
      environmentId: props.environmentId,
      threadId: result.value.coordinatorThreadId,
      title: result.value.title,
      swarmId: result.value.swarmId,
    });
  };

  return (
    <View layout={{ flex: 1 }} style={{ background: theme.sheet }}>
      <NavigationBar
        title={{
          text: m(msg("Escalate to Swarm")),
          subtitle: props.botName,
        }}
        {...(props.onClose
          ? {
              actions: {
                items: [{ id: "close", title: m(msg("Close")), systemImage: "xmark" }],
                onSelect: () => props.onClose?.(),
              },
            }
          : {})}
      />

      <ScrollPage
        gap={14}
        paddingTop={12}
        paddingBottom={32}
        paddingHorizontal={16}
        background={theme.sheet}
      >
        {!escalateCmd.allowed ? (
          <SwarmCard key="unavailable" tone="warning" gap={6}>
            <Text fontSize={13} fontWeight="bold" color={theme.warningForeground}>
              {m(msg("Swarm escalation unavailable"))}
            </Text>
            <Text fontSize={12} color={theme.warningForeground} numberOfLines={0}>
              {m(
                msg(
                  "This environment does not currently expose Swarmcode Bots v2 escalation permissions.",
                ),
              )}
            </Text>
          </SwarmCard>
        ) : null}

        {/* Title & Goal */}
        <SwarmCard key="goal" gap={12}>
          <SwarmSectionHeader
            title={m(msg("Swarm mission"))}
            subtitle={m(
              msg`Promote ${{ botName: props.botName }} into a coordinated multi-agent swarm.`,
            )}
          />
          <SwarmField
            label={m(msg("Swarm title"))}
            value={title}
            onChangeText={setTitle}
            placeholder={m(msg("e.g. Architecture Refactor Swarm"))}
          />
          <SwarmField
            label={m(msg("Goal / prompt"))}
            value={goal}
            onChangeText={setGoal}
            multiline
            minHeight={92}
            placeholder={m(msg("Describe the outcome, deliverables, and verification criteria…"))}
          />
        </SwarmCard>

        {/* Strategy Mode & Kind */}
        <SwarmCard key="strategy" gap={10}>
          <SwarmSectionHeader
            title={m(msg("Strategy mode"))}
            subtitle={m(msg("Pick how workers decompose, parallelize, and verify work."))}
          />

          <SegmentedControl<AgySwarmKind>
            options={[
              { value: "swarm", label: m(msg("Swarm")) },
              { value: "teamwork", label: m(msg("Teamwork")) },
              { value: "boost", label: m(msg("Boost")) },
            ]}
            selected={kind}
            onSelect={setKind}
            compact
          />

          <View layout={{ gap: 8 }}>
            {SWARM_STRATEGY_PRESETS.map((preset) => {
              const selected = strategy === preset.mode;
              return (
                <Pressable
                  key={preset.mode}
                  onPress={() => handleSelectStrategy(preset)}
                  layout={{
                    paddingLeft: 12,
                    paddingRight: 12,
                    paddingTop: 10,
                    paddingBottom: 10,
                    gap: 5,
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
                    <Text fontSize={14} fontWeight="bold" color={theme.foreground}>
                      {m(preset.label)}
                    </Text>
                    {selected ? (
                      <Icon name="checkmark.circle.fill" size={16} color={theme.primaryText} />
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
                </Pressable>
              );
            })}
          </View>
        </SwarmCard>

        {/* Context, Memory & Constraints */}
        <SwarmCard key="context" gap={12}>
          <SwarmSectionHeader
            title={m(msg("Inherited context & guardrails"))}
            subtitle={m(msg("Choose what the swarm inherits from this bot conversation."))}
          />

          <View
            layout={{
              flexDirection: "row",
              alignItems: "center",
              justifyContent: "space-between",
              gap: 10,
            }}
          >
            <View layout={{ flex: 1, gap: 2 }}>
              <Text fontSize={14} fontWeight="semibold" color={theme.foreground}>
                {m(msg("Inherit persistent memory"))}
              </Text>
              <Text fontSize={12} color={theme.secondary}>
                {m(msg("Pass this bot's pinned facts and structured memory into the swarm."))}
              </Text>
            </View>
            <Switch value={inheritMemory} onChange={setInheritMemory} />
          </View>

          <View layout={{ gap: 6 }}>
            <Text fontSize={12} fontWeight="semibold" color={theme.secondary}>
              {m(msg("Recent chat messages to carry over"))}
            </Text>
            <View layout={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
              {ESCALATE_RECENT_MESSAGE_PRESETS.map((count) => (
                <SwarmChip
                  key={count}
                  label={count === 0 ? m(msg("None")) : m(msg`Last ${{ count }}`)}
                  selected={inheritRecentMessages === count}
                  onPress={() => setInheritRecentMessages(count)}
                />
              ))}
            </View>
          </View>

          <View
            layout={{
              flexDirection: "row",
              alignItems: "center",
              justifyContent: "space-between",
              gap: 10,
            }}
          >
            <View layout={{ flex: 1, gap: 2 }}>
              <Text fontSize={14} fontWeight="semibold" color={theme.foreground}>
                {m(msg("Include custom constraints"))}
              </Text>
              <Text fontSize={12} color={theme.secondary}>
                {m(msg("Append explicit boundaries or non-goals to the swarm brief."))}
              </Text>
            </View>
            <Switch value={includeConstraints} onChange={setIncludeConstraints} />
          </View>

          {includeConstraints ? (
            <SwarmField
              label={m(msg("Constraints (optional)"))}
              value={constraints}
              onChangeText={setConstraints}
              multiline
              minHeight={68}
              placeholder={m(msg("e.g. Keep changes inside apps/mobile-nitro, no schema breaks"))}
            />
          ) : null}
        </SwarmCard>

        {/* Workspace & Budget */}
        <SwarmCard key="workspace" gap={12}>
          <SwarmSectionHeader title={m(msg("Workspace & budget"))} />
          <SegmentedControl<"worktree" | "inherit">
            options={[
              { value: "worktree", label: m(msg("Isolated worktrees")) },
              { value: "inherit", label: m(msg("Shared workspace")) },
            ]}
            selected={workspace}
            onSelect={setWorkspace}
            compact
          />

          <View layout={{ gap: 6 }}>
            <Text fontSize={12} fontWeight="semibold" color={theme.secondary}>
              {m(msg("Budget preset (optional)"))}
            </Text>
            <View layout={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
              <SwarmChip
                label={m(msg("Auto"))}
                selected={budgetPreset === null}
                onPress={() => setBudgetPreset(null)}
              />
              {SWARM_BUDGET_PRESET_OPTIONS.map((preset) => (
                <SwarmChip
                  key={preset}
                  label={
                    preset === "light"
                      ? m(msg("Light"))
                      : preset === "standard"
                        ? m(msg("Standard"))
                        : m(msg("Deep"))
                  }
                  selected={budgetPreset === preset}
                  onPress={() => setBudgetPreset(preset)}
                />
              ))}
            </View>
          </View>
        </SwarmCard>

        {/* Co-recruit Persistent Bots */}
        {recruitableBots.length > 0 ? (
          <SwarmCard key="recruits" gap={10}>
            <SwarmSectionHeader
              title={m(msg("Recruit additional bots"))}
              subtitle={m(msg("Optional teammates to join the swarm immediately."))}
            />
            <View layout={{ gap: 8 }}>
              {recruitableBots.map((bot) => {
                const selected = recruitBotIds.includes(bot.id);
                const presence = resolveUnifiedBotPresence({
                  botId: bot.id,
                  serverPresence: presenceMap.get(bot.id) ?? null,
                });
                return (
                  <Pressable
                    key={bot.id}
                    onPress={() => toggleRecruitBot(bot.id)}
                    layout={{
                      flexDirection: "row",
                      alignItems: "center",
                      gap: 10,
                      paddingLeft: 12,
                      paddingRight: 12,
                      paddingTop: 10,
                      paddingBottom: 10,
                      borderWidth: 1,
                    }}
                    style={{
                      background: selected ? theme.subtleStrong : theme.card,
                      borderColor: selected ? theme.primary : theme.borderSubtle,
                      cornerRadius: 12,
                    }}
                  >
                    <Icon
                      name={selected ? "checkmark.circle.fill" : "circle"}
                      size={18}
                      color={selected ? theme.primaryText : theme.iconMuted}
                    />
                    <View layout={{ flex: 1, minWidth: 0, gap: 2 }}>
                      <Text
                        fontSize={14}
                        fontWeight="bold"
                        color={theme.foreground}
                        numberOfLines={1}
                      >
                        {bot.name}
                      </Text>
                      <Text fontSize={12} color={theme.secondary} numberOfLines={1}>
                        {bot.title || bot.handle || m(msg("Persistent bot"))}
                      </Text>
                    </View>
                    <SwarmBadge label={presence.state.replaceAll("_", " ")} tone="muted" />
                  </Pressable>
                );
              })}
            </View>
          </SwarmCard>
        ) : null}

        {errorMessage ? (
          <Text key="error" fontSize={13} color={theme.danger} numberOfLines={0}>
            {errorMessage}
          </Text>
        ) : null}

        <Button
          key="submit"
          label={submitting ? m(msg("Escalating to swarm…")) : m(msg("Launch Swarm"))}
          tone="primary"
          icon="flowchart"
          fullWidth
          disabled={submitting || !escalateCmd.allowed}
          onPress={() => void handleEscalate()}
        />
      </ScrollPage>
    </View>
  );
}
