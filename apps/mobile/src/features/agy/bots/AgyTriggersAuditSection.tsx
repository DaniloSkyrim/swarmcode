// Fork: Bot Triggers (Cron + Event triggers) and Execution Audit Trail section for mobile.
import {
  ProjectId,
  type AgyBotCronMisfirePolicy,
  type AgyBotExecutionRecord,
  type AgyBotExecutionStatus,
  type AgyBotPrEventType,
  type AgyBotTrigger,
  type AgyBotTriggerConfig,
  type AgyBotTriggerKind,
  type BotId,
  type EnvironmentId,
} from "@t3tools/contracts";
import { msg, useGT, useMessages, type Msg } from "gt-react-native";
import { useState } from "react";
import { Pressable, View } from "react-native";

import { RelativeTime } from "../../../components/RelativeTime";
import { AppText as Text, AppTextInput as TextInput } from "../../../components/ui/AppText";
import * as Dialog from "../../../components/ui/Dialog";
import { NativeSwitch } from "../../../components/ui/NativeSwitch";
import { SegmentedControl } from "../../../components/ui/SegmentedControl";
import { useProjects } from "../../../state/entities";
import {
  useMobileBotAuditTrail,
  useMobileBotTriggerPermissions,
  useMobileBotTriggers,
  useMobileDeleteBotTrigger,
  useMobileRunBotTriggerNow,
  useMobileUpsertBotTrigger,
} from "../../../state/swarmBot";
import { SwarmBotButton, SwarmBotChip } from "../../swarm-bot/SwarmBotButton";
import { useSwarmBotPalette, type SwarmBotPalette } from "../../swarm-bot/swarm-bot-palette";

type SubView = "triggers" | "audit";

const TRIGGER_KIND_LABELS: Record<AgyBotTriggerKind, string | Msg> = {
  cron: msg({ context: "bot trigger kind" })`Cron`,
  repo_change: msg({ context: "bot trigger kind" })`Repo change`,
  pr_event: msg({ context: "bot trigger kind" })`PR event`,
  bot_handoff: msg({ context: "bot trigger kind" })`Bot handoff`,
  swarm_completed: msg({ context: "bot trigger kind" })`Swarm done`,
};

const TRIGGER_KINDS: ReadonlyArray<AgyBotTriggerKind> = [
  "cron",
  "repo_change",
  "pr_event",
  "bot_handoff",
  "swarm_completed",
];

const PR_EVENTS: ReadonlyArray<{ readonly id: AgyBotPrEventType; readonly label: string | Msg }> = [
  { id: "opened", label: msg({ context: "PR event" })`Opened` },
  { id: "review_requested", label: msg({ context: "PR event" })`Review requested` },
  { id: "checks_failed", label: msg({ context: "PR event" })`Checks failed` },
  { id: "merged", label: msg({ context: "PR event" })`Merged` },
];

const AUDIT_STATUS_LABELS: Record<AgyBotExecutionStatus, string | Msg> = {
  running: msg({ context: "audit execution status" })`Running`,
  paused: msg({ context: "audit execution status" })`Paused`,
  completed: msg({ context: "audit execution status" })`Completed`,
  failed: msg({ context: "audit execution status" })`Failed`,
  cancelled: msg({ context: "audit execution status" })`Cancelled`,
};

function auditStatusColor(status: AgyBotExecutionStatus, palette: SwarmBotPalette): string {
  switch (status) {
    case "running":
    case "completed":
      return palette.wing;
    case "paused":
      return palette.honeyInk;
    case "failed":
      return palette.nectar;
    case "cancelled":
      return palette.inkMuted;
  }
}

function formatDuration(durationMs: number | null): string | null {
  if (durationMs === null) return null;
  if (durationMs < 1_000) return `${durationMs}ms`;
  const sec = durationMs / 1_000;
  if (sec < 60) return `${sec.toFixed(1)}s`;
  const min = Math.floor(sec / 60);
  const rem = Math.round(sec % 60);
  return `${min}m ${rem}s`;
}

export interface AgyTriggersAuditSectionProps {
  readonly environmentId: EnvironmentId;
  readonly botId: BotId;
}

export function AgyTriggersAuditSection(props: AgyTriggersAuditSectionProps) {
  const gt = useGT();
  const [view, setView] = useState<SubView>("triggers");

  return (
    <View style={{ gap: 12 }}>
      <SegmentedControl
        selected={view}
        onSelect={setView}
        options={[
          { value: "triggers", label: gt`Triggers` },
          { value: "audit", label: gt`Audit trail` },
        ]}
      />
      {view === "triggers" ? (
        <TriggersPanel environmentId={props.environmentId} botId={props.botId} />
      ) : (
        <AuditTrailPanel environmentId={props.environmentId} botId={props.botId} />
      )}
    </View>
  );
}

function TriggersPanel(props: { readonly environmentId: EnvironmentId; readonly botId: BotId }) {
  const gt = useGT();
  const m = useMessages();
  const palette = useSwarmBotPalette();
  const allProjects = useProjects();
  const envProjects = allProjects.filter(
    (project) => project.environmentId === props.environmentId,
  );
  const defaultProjectId = envProjects[0]?.id ?? ProjectId.make("default");

  const triggersQuery = useMobileBotTriggers(props.environmentId, { botId: props.botId });
  const permissions = useMobileBotTriggerPermissions(props.environmentId);
  const upsertTrigger = useMobileUpsertBotTrigger();
  const deleteTrigger = useMobileDeleteBotTrigger();
  const runTriggerNow = useMobileRunBotTriggerNow();

  const [editorOpen, setEditorOpen] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [name, setName] = useState("");
  const [kind, setKind] = useState<AgyBotTriggerKind>("cron");
  const [prompt, setPrompt] = useState("");
  const [cronExpression, setCronExpression] = useState("0 9 * * 1-5");
  const [cronTimezone, setCronTimezone] = useState("UTC");
  const [cronMisfire, setCronMisfire] = useState<AgyBotCronMisfirePolicy>("skip");
  const [projectIdInput, setProjectIdInput] = useState<string>(String(defaultProjectId));
  const [branchPattern, setBranchPattern] = useState("main");
  const [pathGlobs, setPathGlobs] = useState("src/**");
  const [debounceSec, setDebounceSec] = useState("30");
  const [prEvents, setPrEvents] = useState<ReadonlyArray<AgyBotPrEventType>>(["opened"]);
  const [handoffTagFilter, setHandoffTagFilter] = useState("");
  const [onlyWhenParticipating, setOnlyWhenParticipating] = useState(true);
  const [originBotOnly, setOriginBotOnly] = useState(false);
  const [busyKey, setBusyKey] = useState<string | null>(null);

  const triggers = triggersQuery.data?.triggers ?? [];

  const openNewEditor = () => {
    setEditingId(null);
    setName("");
    setKind("cron");
    setPrompt("");
    setCronExpression("0 9 * * 1-5");
    setCronTimezone("UTC");
    setCronMisfire("skip");
    setProjectIdInput(String(defaultProjectId));
    setBranchPattern("main");
    setPathGlobs("src/**");
    setDebounceSec("30");
    setPrEvents(["opened"]);
    setHandoffTagFilter("");
    setOnlyWhenParticipating(true);
    setOriginBotOnly(false);
    setEditorOpen(true);
  };

  const openEditTrigger = (trigger: AgyBotTrigger) => {
    setEditingId(trigger.id);
    setName(trigger.name);
    setKind(trigger.kind);
    setPrompt(trigger.prompt);
    switch (trigger.config.kind) {
      case "cron":
        setCronExpression(trigger.config.expression);
        setCronTimezone(trigger.config.timezone);
        setCronMisfire(trigger.config.misfire);
        break;
      case "repo_change":
        setProjectIdInput(trigger.config.projectId ? String(trigger.config.projectId) : "");
        setBranchPattern(trigger.config.branchPattern ?? "");
        setPathGlobs(trigger.config.pathGlobs.join(", "));
        setDebounceSec(String(trigger.config.debounceSec));
        break;
      case "pr_event":
        setProjectIdInput(trigger.config.projectId ? String(trigger.config.projectId) : "");
        setPrEvents(trigger.config.events);
        break;
      case "bot_handoff":
        setHandoffTagFilter(trigger.config.tagFilter ?? "");
        break;
      case "swarm_completed":
        setOnlyWhenParticipating(trigger.config.onlyWhenParticipating);
        setOriginBotOnly(trigger.config.originBotOnly);
        break;
    }
    setEditorOpen(true);
  };

  const buildConfig = (): AgyBotTriggerConfig => {
    const resolvedProjectId = ProjectId.make(projectIdInput.trim() || String(defaultProjectId));
    switch (kind) {
      case "cron":
        return {
          kind: "cron",
          expression: cronExpression.trim() || "0 9 * * *",
          timezone: cronTimezone.trim() || "UTC",
          misfire: cronMisfire,
        };
      case "repo_change": {
        const parsedDebounce = Number.parseInt(debounceSec.trim(), 10);
        const safeDebounce = Number.isFinite(parsedDebounce)
          ? Math.min(3_600, Math.max(1, parsedDebounce))
          : 30;
        const globs = pathGlobs
          .split(",")
          .map((item) => item.trim())
          .filter((item) => item.length > 0);
        return {
          kind: "repo_change",
          projectId: resolvedProjectId,
          ...(branchPattern.trim().length > 0 ? { branchPattern: branchPattern.trim() } : {}),
          pathGlobs: globs,
          debounceSec: safeDebounce,
        };
      }
      case "pr_event":
        return {
          kind: "pr_event",
          projectId: resolvedProjectId,
          events: prEvents.length > 0 ? [...prEvents] : ["opened"],
        };
      case "bot_handoff":
        return {
          kind: "bot_handoff",
          ...(handoffTagFilter.trim().length > 0 ? { tagFilter: handoffTagFilter.trim() } : {}),
        };
      case "swarm_completed":
        return {
          kind: "swarm_completed",
          onlyWhenParticipating,
          originBotOnly,
        };
    }
  };

  const handleSave = async () => {
    if (!permissions.canUpsert || busyKey !== null) return;
    const trimmedName = name.trim();
    const trimmedPrompt = prompt.trim();
    if (trimmedName.length === 0 || trimmedPrompt.length === 0) return;
    setBusyKey("save");
    const saved = await upsertTrigger(props.environmentId, {
      ...(editingId ? { id: editingId } : {}),
      botId: props.botId,
      name: trimmedName,
      enabled: true,
      kind,
      prompt: trimmedPrompt,
      config: buildConfig(),
    });
    setBusyKey(null);
    if (saved !== null) {
      setEditorOpen(false);
    }
  };

  const handleToggleEnabled = async (trigger: AgyBotTrigger, enabled: boolean) => {
    if (!permissions.canUpsert || busyKey !== null) return;
    setBusyKey(`toggle:${trigger.id}`);
    await upsertTrigger(props.environmentId, {
      id: trigger.id,
      botId: props.botId,
      name: trigger.name,
      enabled,
      kind: trigger.kind,
      prompt: trigger.prompt,
      playbookSlug: trigger.playbookSlug,
      config: trigger.config,
    });
    setBusyKey(null);
  };

  const handleRunNow = async (trigger: AgyBotTrigger) => {
    if (!permissions.canRunNow || busyKey !== null) return;
    setBusyKey(`run:${trigger.id}`);
    await runTriggerNow(props.environmentId, {
      botId: props.botId,
      triggerId: trigger.id,
    });
    setBusyKey(null);
  };

  const handleDelete = (trigger: AgyBotTrigger) => {
    if (!permissions.canDelete || busyKey !== null) return;
    Dialog.confirm({
      title: gt`Delete trigger "${{ name: trigger.name }}"?`,
      message: gt`This stops future automatic runs for this trigger.`,
      confirmText: gt`Delete trigger`,
      destructive: true,
      onConfirm: () => {
        setBusyKey(`delete:${trigger.id}`);
        void deleteTrigger(props.environmentId, {
          botId: props.botId,
          triggerId: trigger.id,
        }).finally(() => setBusyKey(null));
      },
    });
  };

  const togglePrEvent = (eventType: AgyBotPrEventType) => {
    setPrEvents((current) => {
      if (current.includes(eventType)) {
        return current.length > 1 ? current.filter((item) => item !== eventType) : current;
      }
      return [...current, eventType];
    });
  };

  return (
    <View style={{ gap: 10 }}>
      {permissions.canUpsert ? (
        <SwarmBotButton
          tone="quiet"
          label={editorOpen ? gt`Close trigger editor` : gt`New trigger`}
          onPress={() => (editorOpen ? setEditorOpen(false) : openNewEditor())}
        />
      ) : null}

      {editorOpen ? (
        <View
          testID="trigger-editor-form"
          style={{
            padding: 14,
            borderRadius: 16,
            borderWidth: 1,
            borderColor: palette.honey,
            backgroundColor: palette.cell,
            gap: 10,
          }}
        >
          <Text className="font-t3-bold text-sm" style={{ color: palette.ink }}>
            {editingId ? gt`Edit trigger` : gt`Create trigger`}
          </Text>

          <TextInput
            accessibilityLabel={gt`Trigger name`}
            placeholder={gt`Daily PR triage`}
            value={name}
            onChangeText={setName}
            style={{
              borderWidth: 1,
              borderColor: palette.wax,
              borderRadius: 10,
              paddingHorizontal: 10,
              paddingVertical: 8,
              color: palette.ink,
              backgroundColor: palette.ground,
              fontSize: 13,
            }}
          />

          <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
            {TRIGGER_KINDS.map((item) => (
              <SwarmBotChip
                key={item}
                label={m(TRIGGER_KIND_LABELS[item])}
                selected={kind === item}
                onPress={() => setKind(item)}
              />
            ))}
          </View>

          {kind === "cron" ? (
            <View style={{ gap: 8 }}>
              <TextInput
                accessibilityLabel={gt`Cron expression`}
                placeholder={gt`0 9 * * 1-5`}
                value={cronExpression}
                onChangeText={setCronExpression}
                style={{
                  borderWidth: 1,
                  borderColor: palette.wax,
                  borderRadius: 10,
                  paddingHorizontal: 10,
                  paddingVertical: 8,
                  color: palette.ink,
                  backgroundColor: palette.ground,
                  fontSize: 13,
                }}
              />
              <TextInput
                accessibilityLabel={gt`Cron timezone`}
                placeholder={gt`UTC`}
                value={cronTimezone}
                onChangeText={setCronTimezone}
                style={{
                  borderWidth: 1,
                  borderColor: palette.wax,
                  borderRadius: 10,
                  paddingHorizontal: 10,
                  paddingVertical: 8,
                  color: palette.ink,
                  backgroundColor: palette.ground,
                  fontSize: 13,
                }}
              />
              <View style={{ flexDirection: "row", gap: 6 }}>
                <SwarmBotChip
                  label={gt`Skip misfire`}
                  selected={cronMisfire === "skip"}
                  onPress={() => setCronMisfire("skip")}
                />
                <SwarmBotChip
                  label={gt`Run once on misfire`}
                  selected={cronMisfire === "run_once"}
                  onPress={() => setCronMisfire("run_once")}
                />
              </View>
            </View>
          ) : null}

          {kind === "repo_change" ? (
            <View style={{ gap: 8 }}>
              {envProjects.length > 0 ? (
                <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
                  {envProjects.map((project) => (
                    <SwarmBotChip
                      key={project.id}
                      label={project.title}
                      selected={projectIdInput === String(project.id)}
                      onPress={() => setProjectIdInput(String(project.id))}
                    />
                  ))}
                </View>
              ) : null}
              <TextInput
                accessibilityLabel={gt`Branch pattern`}
                placeholder={gt`main`}
                value={branchPattern}
                onChangeText={setBranchPattern}
                style={{
                  borderWidth: 1,
                  borderColor: palette.wax,
                  borderRadius: 10,
                  paddingHorizontal: 10,
                  paddingVertical: 8,
                  color: palette.ink,
                  backgroundColor: palette.ground,
                  fontSize: 13,
                }}
              />
              <TextInput
                accessibilityLabel={gt`Path globs`}
                placeholder={gt`src/**, packages/**`}
                value={pathGlobs}
                onChangeText={setPathGlobs}
                style={{
                  borderWidth: 1,
                  borderColor: palette.wax,
                  borderRadius: 10,
                  paddingHorizontal: 10,
                  paddingVertical: 8,
                  color: palette.ink,
                  backgroundColor: palette.ground,
                  fontSize: 13,
                }}
              />
              <TextInput
                accessibilityLabel={gt`Debounce seconds`}
                placeholder={gt`30`}
                value={debounceSec}
                onChangeText={setDebounceSec}
                keyboardType="numeric"
                style={{
                  borderWidth: 1,
                  borderColor: palette.wax,
                  borderRadius: 10,
                  paddingHorizontal: 10,
                  paddingVertical: 8,
                  color: palette.ink,
                  backgroundColor: palette.ground,
                  fontSize: 13,
                }}
              />
            </View>
          ) : null}

          {kind === "pr_event" ? (
            <View style={{ gap: 8 }}>
              {envProjects.length > 0 ? (
                <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
                  {envProjects.map((project) => (
                    <SwarmBotChip
                      key={project.id}
                      label={project.title}
                      selected={projectIdInput === String(project.id)}
                      onPress={() => setProjectIdInput(String(project.id))}
                    />
                  ))}
                </View>
              ) : null}
              <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
                {PR_EVENTS.map((eventItem) => (
                  <SwarmBotChip
                    key={eventItem.id}
                    role="checkbox"
                    label={m(eventItem.label)}
                    selected={prEvents.includes(eventItem.id)}
                    onPress={() => togglePrEvent(eventItem.id)}
                  />
                ))}
              </View>
            </View>
          ) : null}

          {kind === "bot_handoff" ? (
            <TextInput
              accessibilityLabel={gt`Handoff tag filter`}
              placeholder={gt`Optional tag filter (e.g. release)`}
              value={handoffTagFilter}
              onChangeText={setHandoffTagFilter}
              style={{
                borderWidth: 1,
                borderColor: palette.wax,
                borderRadius: 10,
                paddingHorizontal: 10,
                paddingVertical: 8,
                color: palette.ink,
                backgroundColor: palette.ground,
                fontSize: 13,
              }}
            />
          ) : null}

          {kind === "swarm_completed" ? (
            <View style={{ gap: 8 }}>
              <View
                style={{
                  flexDirection: "row",
                  alignItems: "center",
                  justifyContent: "space-between",
                }}
              >
                <Text className="text-xs" style={{ color: palette.ink }}>
                  {gt`Only when this bot participated`}
                </Text>
                <NativeSwitch
                  accessibilityLabel={gt`Only when this bot participated`}
                  value={onlyWhenParticipating}
                  onValueChange={setOnlyWhenParticipating}
                />
              </View>
              <View
                style={{
                  flexDirection: "row",
                  alignItems: "center",
                  justifyContent: "space-between",
                }}
              >
                <Text className="text-xs" style={{ color: palette.ink }}>
                  {gt`Only for swarms launched by this bot`}
                </Text>
                <NativeSwitch
                  accessibilityLabel={gt`Only for swarms launched by this bot`}
                  value={originBotOnly}
                  onValueChange={setOriginBotOnly}
                />
              </View>
            </View>
          ) : null}

          <TextInput
            accessibilityLabel={gt`Trigger prompt`}
            placeholder={gt`What should this bot do when the trigger fires?`}
            value={prompt}
            onChangeText={setPrompt}
            multiline
            style={{
              borderWidth: 1,
              borderColor: palette.wax,
              borderRadius: 10,
              paddingHorizontal: 10,
              paddingVertical: 8,
              color: palette.ink,
              backgroundColor: palette.ground,
              fontSize: 13,
              minHeight: 72,
              textAlignVertical: "top",
            }}
          />

          <SwarmBotButton
            label={editingId ? gt`Save trigger` : gt`Create trigger`}
            disabled={busyKey !== null || name.trim().length === 0 || prompt.trim().length === 0}
            loading={busyKey === "save"}
            onPress={() => void handleSave()}
          />
        </View>
      ) : null}

      {triggersQuery.error ? (
        <Text className="text-sm" style={{ color: palette.nectar }}>
          {triggersQuery.error}
        </Text>
      ) : null}

      {triggers.length === 0 ? (
        <Text className="text-sm" style={{ color: palette.inkMuted }}>
          {gt`No cron or event triggers yet. Add one so this bot can react automatically.`}
        </Text>
      ) : (
        triggers.map((trigger) => (
          <View
            key={trigger.id}
            testID={`trigger-row-${trigger.id}`}
            style={{
              padding: 14,
              borderRadius: 16,
              borderWidth: 1,
              borderColor: palette.wax,
              backgroundColor: palette.cell,
              gap: 8,
            }}
          >
            <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
              <View style={{ flex: 1, gap: 2 }}>
                <Text className="font-t3-bold text-sm" style={{ color: palette.ink }}>
                  {trigger.name}
                </Text>
                <Text className="text-xs" style={{ color: palette.wing }}>
                  {m(TRIGGER_KIND_LABELS[trigger.kind])} · {gt`${{ count: trigger.runCount }} runs`}
                </Text>
              </View>
              <NativeSwitch
                accessibilityLabel={gt`Toggle trigger ${{ name: trigger.name }}`}
                disabled={!permissions.canUpsert || busyKey !== null}
                value={trigger.enabled}
                onValueChange={(next) => void handleToggleEnabled(trigger, next)}
              />
            </View>

            <Text className="text-xs" style={{ color: palette.inkMuted }} numberOfLines={2}>
              {trigger.prompt}
            </Text>

            {trigger.lastError ? (
              <Text className="text-xs" style={{ color: palette.nectar }}>
                {trigger.lastError}
              </Text>
            ) : null}

            <View
              style={{
                flexDirection: "row",
                alignItems: "center",
                gap: 10,
                flexWrap: "wrap",
                paddingTop: 6,
                borderTopWidth: 1,
                borderTopColor: palette.wax,
              }}
            >
              {trigger.lastTriggeredAt ? (
                <Text className="text-xs" style={{ color: palette.inkMuted }}>
                  {gt`Last run `}
                  <RelativeTime timestamp={trigger.lastTriggeredAt} />
                </Text>
              ) : null}
              <View style={{ flex: 1 }} />
              {permissions.canRunNow ? (
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel={gt`Run trigger ${{ name: trigger.name }} now`}
                  disabled={busyKey !== null}
                  onPress={() => void handleRunNow(trigger)}
                  style={{
                    paddingHorizontal: 10,
                    paddingVertical: 5,
                    borderRadius: 999,
                    backgroundColor: palette.honey,
                  }}
                >
                  <Text className="font-t3-bold text-xs" style={{ color: palette.onHoney }}>
                    {gt`Run now`}
                  </Text>
                </Pressable>
              ) : null}
              {permissions.canUpsert ? (
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel={gt`Edit trigger ${{ name: trigger.name }}`}
                  onPress={() => openEditTrigger(trigger)}
                >
                  <Text className="font-t3-medium text-xs" style={{ color: palette.inkMuted }}>
                    {gt`Edit`}
                  </Text>
                </Pressable>
              ) : null}
              {permissions.canDelete ? (
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel={gt`Delete trigger ${{ name: trigger.name }}`}
                  disabled={busyKey !== null}
                  onPress={() => handleDelete(trigger)}
                >
                  <Text className="font-t3-medium text-xs" style={{ color: palette.nectar }}>
                    {gt`Delete`}
                  </Text>
                </Pressable>
              ) : null}
            </View>
          </View>
        ))
      )}
    </View>
  );
}

function AuditTrailPanel(props: { readonly environmentId: EnvironmentId; readonly botId: BotId }) {
  const gt = useGT();
  const m = useMessages();
  const palette = useSwarmBotPalette();

  const [statusFilter, setStatusFilter] = useState<AgyBotExecutionStatus | "all">("all");
  const [cursor, setCursor] = useState<string | undefined>(undefined);
  const [accumulated, setAccumulated] = useState<ReadonlyArray<AgyBotExecutionRecord>>([]);
  const [lastPageSignature, setLastPageSignature] = useState<string | null>(null);

  const auditQuery = useMobileBotAuditTrail(props.environmentId, {
    botId: props.botId,
    limit: 20,
    ...(statusFilter !== "all" ? { status: statusFilter } : {}),
    ...(cursor ? { cursor } : {}),
  });

  const pageRecords = auditQuery.data?.records ?? [];
  const pageSignature =
    auditQuery.data !== undefined
      ? `${statusFilter}:${cursor ?? "first"}:${pageRecords.map((r) => r.id).join(",")}`
      : null;

  if (pageSignature !== null && pageSignature !== lastPageSignature) {
    setLastPageSignature(pageSignature);
    if (cursor === undefined) {
      setAccumulated(pageRecords);
    } else {
      const seen = new Set(accumulated.map((record) => record.id));
      const merged = [...accumulated];
      for (const record of pageRecords) {
        if (!seen.has(record.id)) {
          merged.push(record);
        }
      }
      setAccumulated(merged);
    }
  }

  const records = cursor === undefined ? pageRecords : accumulated;
  const hasMore = auditQuery.data?.hasMore === true && auditQuery.data.nextCursor !== null;

  const selectStatus = (next: AgyBotExecutionStatus | "all") => {
    setStatusFilter(next);
    setCursor(undefined);
    setAccumulated([]);
    setLastPageSignature(null);
  };

  return (
    <View style={{ gap: 10 }}>
      <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
        <SwarmBotChip
          role="tab"
          label={gt`All`}
          selected={statusFilter === "all"}
          onPress={() => selectStatus("all")}
        />
        {(["running", "completed", "failed", "paused"] as const).map((status) => (
          <SwarmBotChip
            key={status}
            role="tab"
            label={m(AUDIT_STATUS_LABELS[status])}
            selected={statusFilter === status}
            onPress={() => selectStatus(status)}
          />
        ))}
      </View>

      {auditQuery.error ? (
        <Text className="text-sm" style={{ color: palette.nectar }}>
          {auditQuery.error}
        </Text>
      ) : null}

      {records.length === 0 ? (
        <Text className="text-sm" style={{ color: palette.inkMuted }}>
          {gt`No execution audit records yet.`}
        </Text>
      ) : (
        records.map((record) => {
          const duration = formatDuration(record.durationMs);
          const totalTokens = record.tokensIn + record.tokensOut;
          return (
            <View
              key={record.id}
              testID={`audit-record-${record.id}`}
              style={{
                padding: 14,
                borderRadius: 16,
                borderWidth: 1,
                borderColor: palette.wax,
                backgroundColor: palette.cell,
                gap: 6,
                minWidth: 0,
                overflow: "hidden",
              }}
            >
              <View style={{ flexDirection: "row", alignItems: "center", gap: 8, minWidth: 0 }}>
                <Text
                  className="font-t3-bold text-xs"
                  style={{ color: auditStatusColor(record.status, palette), flexShrink: 0 }}
                >
                  {m(AUDIT_STATUS_LABELS[record.status])}
                </Text>
                <Text
                  className="min-w-0 flex-1 font-t3-medium text-sm"
                  style={{ color: palette.ink }}
                  numberOfLines={1}
                >
                  {record.triggerLabel}
                </Text>
                <Text className="text-xs" style={{ color: palette.inkMuted, flexShrink: 0 }}>
                  <RelativeTime timestamp={record.startedAt} />
                </Text>
              </View>

              <View
                style={{
                  flexDirection: "row",
                  flexWrap: "wrap",
                  alignItems: "center",
                  gap: 8,
                  minWidth: 0,
                }}
              >
                {record.modelUsed ? (
                  <Text
                    className="text-xs"
                    style={{ color: palette.wing, flexShrink: 1 }}
                    numberOfLines={1}
                  >
                    {record.modelUsed}
                  </Text>
                ) : null}
                <Text className="text-xs" style={{ color: palette.inkMuted, flexShrink: 1 }}>
                  {gt`${{ tokens: totalTokens }} tok`}
                </Text>
                {record.estimatedCostUsd !== null ? (
                  <Text className="text-xs" style={{ color: palette.inkMuted, flexShrink: 1 }}>
                    {`$${record.estimatedCostUsd.toFixed(4)}`}
                  </Text>
                ) : null}
                {duration ? (
                  <Text className="text-xs" style={{ color: palette.inkMuted, flexShrink: 1 }}>
                    {duration}
                  </Text>
                ) : null}
              </View>

              {record.failoverEvents.length > 0 ? (
                <View style={{ gap: 2, minWidth: 0 }}>
                  {record.failoverEvents.map((event) => (
                    <Text
                      key={`${record.id}-failover-${event.at}-${event.from}-${event.to}`}
                      className="text-xs"
                      style={{ color: palette.honeyInk, flexShrink: 1 }}
                    >
                      {gt`Failover: ${{ from: event.from }} → ${{ to: event.to }} (${{ reason: event.reason }})`}
                    </Text>
                  ))}
                </View>
              ) : null}

              {record.toolsInvoked.length > 0 ? (
                <View
                  style={{
                    flexDirection: "row",
                    flexWrap: "wrap",
                    gap: 6,
                    minWidth: 0,
                  }}
                >
                  {record.toolsInvoked.map((tool) => (
                    <View
                      key={`${record.id}-tool-${tool.name}`}
                      style={{
                        paddingHorizontal: 8,
                        paddingVertical: 2,
                        borderRadius: 999,
                        borderWidth: 1,
                        borderColor: tool.errorCount > 0 ? palette.nectar : palette.wax,
                        backgroundColor: palette.cellPressed,
                        maxWidth: "100%",
                        minWidth: 0,
                        flexShrink: 1,
                      }}
                    >
                      <Text
                        className="text-xs"
                        style={{
                          color: tool.errorCount > 0 ? palette.nectar : palette.inkMuted,
                          flexShrink: 1,
                        }}
                        numberOfLines={1}
                      >
                        {tool.errorCount > 0
                          ? gt`${{ name: tool.name }} ×${{ count: tool.count }} (${{ errors: tool.errorCount }} err)`
                          : `${tool.name} ×${tool.count}`}
                      </Text>
                    </View>
                  ))}
                </View>
              ) : null}

              {record.summary ? (
                <Text className="text-xs leading-normal" style={{ color: palette.ink }}>
                  {record.summary}
                </Text>
              ) : null}

              {record.error ? (
                <Text className="text-xs leading-normal" style={{ color: palette.nectar }}>
                  {record.error}
                </Text>
              ) : null}
            </View>
          );
        })
      )}

      {hasMore ? (
        <SwarmBotButton
          tone="quiet"
          label={gt`Load more`}
          onPress={() => {
            if (auditQuery.data?.nextCursor) {
              setCursor(auditQuery.data.nextCursor);
            }
          }}
        />
      ) : null}
    </View>
  );
}
