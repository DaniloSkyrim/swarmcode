// Fork: Recruit Persistent Bot & New Specialist panel for adding workers to an active Swarm.
import { useAtomValue } from "@effect/atom-react";
import type { AgySwarmSnapshot, BotId, EnvironmentId, ThreadId } from "@t3tools/contracts";
import { msg } from "gt-i18n";
import { useState } from "react";
import { Text, View } from "nitro-ui-renderer";

import { useMessages } from "../../../i18n/messages.ts";
import {
  resolveUnifiedBotPresence,
  useBotPresenceForEnvironment,
  useEnvironmentBots,
} from "../../../state/agyBots.ts";
import { useSwarmAddWorker } from "../../../state/agySwarm.ts";
import { serverEnvironment } from "../../../state/server.ts";
import { Button } from "../../../ui/Button.tsx";
import { Icon } from "../../../ui/Icon.tsx";
import { Pressable } from "../../../ui/Pressable.tsx";
import { SegmentedControl } from "../../../ui/SegmentedControl.tsx";
import { useTheme } from "../../../ui/theme.ts";
import { buildModelOptions } from "../../modelPicker/modelOptions.ts";
import { Switch } from "../../settings/controls.tsx";
import {
  SwarmBadge,
  SwarmCard,
  SwarmChip,
  SwarmEmptyState,
  SwarmField,
} from "./NitroSwarmPrimitives.tsx";
import {
  extractSwarmCommandError,
  isValidSwarmMemberName,
  parseOwnedPaths,
  REASONING_EFFORT_OPTIONS,
  suggestRecruitMemberName,
  type SwarmReasoningEffort,
} from "./swarm.logic.ts";

export interface NitroRecruitBotPanelProps {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly swarm: AgySwarmSnapshot;
  readonly onAdded?: (memberName: string) => void;
  readonly onCancel?: () => void;
}

type RecruitMode = "bot" | "specialist";

export function NitroRecruitBotPanel(props: NitroRecruitBotPanelProps) {
  const theme = useTheme();
  const m = useMessages();
  const addWorker = useSwarmAddWorker(props.environmentId);
  const bots = useEnvironmentBots(props.environmentId);
  const presenceMap = useBotPresenceForEnvironment(props.environmentId);
  const serverConfig = useAtomValue(serverEnvironment.configValueAtom(props.environmentId));

  const [mode, setMode] = useState<RecruitMode>(bots.length > 0 ? "bot" : "specialist");
  const [selectedBotId, setSelectedBotId] = useState<BotId | null>(bots[0]?.id ?? null);
  const [name, setName] = useState("");
  const [nameFieldKey, setNameFieldKey] = useState(0);
  const [brief, setBrief] = useState("");
  const [workspace, setWorkspace] = useState<"inherit" | "worktree">("worktree");
  const [readOnly, setReadOnly] = useState(false);
  const [ownsText, setOwnsText] = useState("");
  const [modelSpec, setModelSpec] = useState("");
  const [modelFieldKey, setModelFieldKey] = useState(0);
  const [effort, setEffort] = useState<SwarmReasoningEffort | null>(null);
  const [forkFrom, setForkFrom] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const existingNames = new Set(props.swarm.members.map((member) => member.name));
  const liveMembers = props.swarm.members.filter((member) => member.state !== "killed");
  const recruitedBotIds = new Set(
    liveMembers.map((member) => member.botId).filter((id): id is BotId => Boolean(id)),
  );
  const modelOptions = buildModelOptions(serverConfig, null, null, m).slice(0, 10);

  const selectedBot = bots.find((bot) => bot.id === selectedBotId) ?? null;

  const handleSelectBot = (botId: BotId, botName: string) => {
    setSelectedBotId(botId);
    setName(suggestRecruitMemberName(botName, existingNames));
    setNameFieldKey((k) => k + 1);
    setError(null);
  };

  const handleSubmit = async () => {
    if (!addWorker.allowed || submitting) return;
    setError(null);

    if (mode === "bot" && selectedBot === null) {
      setError(m(msg("Select a persistent bot to recruit.")));
      return;
    }

    const resolvedName =
      name.trim().length > 0
        ? name.trim().toLowerCase()
        : mode === "bot" && selectedBot !== null
          ? suggestRecruitMemberName(selectedBot.name, existingNames)
          : "";

    if (!isValidSwarmMemberName(resolvedName)) {
      setError(
        m(
          msg(
            "Member name must be 1–24 lowercase letters, digits, '-' or '_', and cannot be reserved.",
          ),
        ),
      );
      return;
    }
    if (existingNames.has(resolvedName)) {
      setError(m(msg`A member named "${{ name: resolvedName }}" already exists.`));
      return;
    }

    const trimmedBrief =
      brief.trim().length > 0
        ? brief.trim()
        : mode === "bot" && selectedBot !== null
          ? m(msg`Assist the swarm using ${{ botName: selectedBot.name }}'s expertise.`)
          : "";

    if (trimmedBrief.length === 0) {
      setError(m(msg("Enter a clear assignment brief for the new worker.")));
      return;
    }

    const owns = parseOwnedPaths(ownsText);
    setSubmitting(true);
    const result = await addWorker.run({
      threadId: props.threadId,
      name: resolvedName,
      brief: trimmedBrief,
      workspace,
      ...(readOnly ? { readOnly: true } : {}),
      ...(owns.length > 0 ? { owns } : {}),
      ...(mode === "bot" && selectedBot !== null ? { botId: selectedBot.id } : {}),
      ...(mode === "specialist" && modelSpec.trim().length > 0 ? { model: modelSpec.trim() } : {}),
      ...(mode === "specialist" && effort !== null ? { reasoningEffort: effort } : {}),
      ...(mode === "specialist" && forkFrom !== null ? { fork: forkFrom } : {}),
    });
    setSubmitting(false);

    const failure = extractSwarmCommandError(result, m(msg("Could not add worker.")));
    if (failure !== null) {
      setError(failure);
      return;
    }
    props.onAdded?.(resolvedName);
  };

  return (
    <SwarmCard padding={14} gap={12}>
      <View
        layout={{
          flexDirection: "row",
          alignItems: "center",
          justifyContent: "space-between",
          gap: 8,
        }}
      >
        <View layout={{ flex: 1, gap: 2 }}>
          <Text fontSize={15} fontWeight="bold" color={theme.foreground}>
            {m(msg("Add swarm member"))}
          </Text>
          <Text fontSize={12} color={theme.secondary}>
            {m(msg("Recruit a persistent bot or spawn a fresh specialist."))}
          </Text>
        </View>
        {props.onCancel ? (
          <Pressable
            onPress={props.onCancel}
            layout={{ paddingLeft: 8, paddingRight: 4, paddingTop: 4, paddingBottom: 4 }}
          >
            <Icon name="xmark" size={16} color={theme.secondary} />
          </Pressable>
        ) : null}
      </View>

      <SegmentedControl<RecruitMode>
        options={[
          { value: "bot", label: m(msg("Recruit Bot")) },
          { value: "specialist", label: m(msg("New Specialist")) },
        ]}
        selected={mode}
        onSelect={(next) => {
          setMode(next);
          setError(null);
        }}
        compact
      />

      {mode === "bot" ? (
        bots.length === 0 ? (
          <SwarmEmptyState
            icon="person.2"
            title={m(msg("No persistent bots available"))}
            description={m(
              msg(
                "Create a bot in this environment or switch to New Specialist to spawn a worker.",
              ),
            )}
          />
        ) : (
          <View layout={{ gap: 8 }}>
            <Text fontSize={12} fontWeight="semibold" color={theme.secondary}>
              {m(msg("Choose persistent bot"))}
            </Text>
            {bots.map((bot) => {
              const selected = selectedBotId === bot.id;
              const alreadyRecruited = recruitedBotIds.has(bot.id);
              const presence = resolveUnifiedBotPresence({
                botId: bot.id,
                serverPresence: presenceMap.get(bot.id) ?? null,
              });
              const presenceTone =
                presence.state === "working" ||
                presence.state === "thinking" ||
                presence.state === "running_routine"
                  ? "primary"
                  : presence.state === "waiting_approval" || presence.state === "blocked"
                    ? "warning"
                    : "muted";
              return (
                <Pressable
                  key={bot.id}
                  onPress={() => handleSelectBot(bot.id, bot.name)}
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
                    name="brain"
                    size={18}
                    color={selected ? theme.primaryText : theme.iconMuted}
                  />
                  <View layout={{ flex: 1, minWidth: 0, gap: 3 }}>
                    <View layout={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
                      <Text
                        fontSize={14}
                        fontWeight="bold"
                        color={theme.foreground}
                        numberOfLines={1}
                      >
                        {bot.name}
                      </Text>
                      {alreadyRecruited ? (
                        <SwarmBadge label={m(msg("In swarm"))} tone="muted" />
                      ) : null}
                    </View>
                    <Text fontSize={12} color={theme.secondary} numberOfLines={1}>
                      {bot.title || bot.handle || m(msg("Persistent bot"))}
                    </Text>
                  </View>
                  <SwarmBadge label={presence.state.replaceAll("_", " ")} tone={presenceTone} />
                  {selected ? (
                    <Icon name="checkmark.circle.fill" size={18} color={theme.primaryText} />
                  ) : null}
                </Pressable>
              );
            })}
          </View>
        )
      ) : null}

      <View key={nameFieldKey}>
        <SwarmField
          label={m(msg("Member name"))}
          value={name}
          onChangeText={setName}
          placeholder={
            mode === "bot" && selectedBot
              ? suggestRecruitMemberName(selectedBot.name, existingNames)
              : m(msg("e.g. reviewer, api-worker"))
          }
          helperText={m(msg("Lowercase letters, digits, '-' or '_' (max 24 chars)."))}
        />
      </View>

      <SwarmField
        label={m(msg("Assignment brief"))}
        value={brief}
        onChangeText={setBrief}
        multiline
        minHeight={72}
        placeholder={
          mode === "bot"
            ? m(msg("Optional task instructions for this bot…"))
            : m(msg("Describe what this specialist owns and what done looks like…"))
        }
      />

      {mode === "specialist" ? (
        <View layout={{ gap: 10 }}>
          <View layout={{ gap: 6 }}>
            <Text fontSize={12} fontWeight="semibold" color={theme.secondary}>
              {m(msg("Model (optional)"))}
            </Text>
            {modelOptions.length > 0 ? (
              <View layout={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
                <SwarmChip
                  label={m(msg("Default"))}
                  selected={modelSpec.trim().length === 0}
                  onPress={() => {
                    setModelSpec("");
                    setModelFieldKey((k) => k + 1);
                  }}
                />
                {modelOptions.map((option) => {
                  const spec = `${option.selection.instanceId}/${option.selection.model}`;
                  return (
                    <SwarmChip
                      key={option.key}
                      label={option.shortName}
                      selected={modelSpec === spec}
                      onPress={() => {
                        setModelSpec(spec);
                        setModelFieldKey((k) => k + 1);
                      }}
                    />
                  );
                })}
              </View>
            ) : null}
            <View key={modelFieldKey}>
              <SwarmField
                label={m(msg("Custom model spec"))}
                value={modelSpec}
                onChangeText={setModelSpec}
                placeholder={m(msg("instance/model or leave empty for default"))}
              />
            </View>
          </View>

          <View layout={{ gap: 6 }}>
            <Text fontSize={12} fontWeight="semibold" color={theme.secondary}>
              {m(msg("Reasoning effort"))}
            </Text>
            <View layout={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
              <SwarmChip
                label={m(msg("Default"))}
                selected={effort === null}
                onPress={() => setEffort(null)}
              />
              {REASONING_EFFORT_OPTIONS.map((option) => (
                <SwarmChip
                  key={option}
                  label={option}
                  selected={effort === option}
                  onPress={() => setEffort(option)}
                />
              ))}
            </View>
          </View>

          <View layout={{ gap: 6 }}>
            <Text fontSize={12} fontWeight="semibold" color={theme.secondary}>
              {m(msg("Fork conversation context from"))}
            </Text>
            <View layout={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
              <SwarmChip
                label={m(msg("Fresh start"))}
                selected={forkFrom === null}
                onPress={() => setForkFrom(null)}
              />
              {liveMembers.map((member) => (
                <SwarmChip
                  key={member.name}
                  label={member.name}
                  selected={forkFrom === member.name}
                  onPress={() => setForkFrom(member.name)}
                />
              ))}
            </View>
          </View>
        </View>
      ) : null}

      <View layout={{ gap: 6 }}>
        <Text fontSize={12} fontWeight="semibold" color={theme.secondary}>
          {m(msg("Workspace"))}
        </Text>
        <SegmentedControl<"worktree" | "inherit">
          options={[
            { value: "worktree", label: m(msg("Isolated worktree")) },
            { value: "inherit", label: m(msg("Shared workspace")) },
          ]}
          selected={workspace}
          onSelect={setWorkspace}
          compact
        />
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
          <Text fontSize={13} fontWeight="semibold" color={theme.foreground}>
            {m(msg("Read-only mode"))}
          </Text>
          <Text fontSize={12} color={theme.secondary}>
            {m(msg("Restrict worker to inspection and review without file edits."))}
          </Text>
        </View>
        <Switch value={readOnly} onChange={setReadOnly} />
      </View>

      <SwarmField
        label={m(msg("Owned paths (optional)"))}
        value={ownsText}
        onChangeText={setOwnsText}
        placeholder={m(msg("e.g. apps/mobile-nitro/**, docs/**"))}
      />

      {error ? (
        <Text fontSize={13} color={theme.danger} numberOfLines={0}>
          {error}
        </Text>
      ) : null}

      <View layout={{ flexDirection: "row", gap: 8, justifyContent: "flex-end" }}>
        {props.onCancel ? (
          <Button
            label={m(msg("Cancel"))}
            tone="secondary"
            compact
            disabled={submitting}
            onPress={props.onCancel}
          />
        ) : null}
        <Button
          label={
            submitting
              ? m(msg("Adding…"))
              : mode === "bot"
                ? m(msg("Recruit Bot"))
                : m(msg("Spawn Worker"))
          }
          tone="primary"
          compact
          icon="person.badge.plus"
          disabled={!addWorker.allowed || submitting || (mode === "bot" && selectedBot === null)}
          onPress={() => void handleSubmit()}
        />
      </View>
    </SwarmCard>
  );
}
