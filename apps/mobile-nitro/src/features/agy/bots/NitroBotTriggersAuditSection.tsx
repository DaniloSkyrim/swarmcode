import type {
  AgyBotExecutionStatus,
  AgyBotPrEventType,
  AgyBotTrigger,
  AgyBotTriggerKind,
  BotId,
  EnvironmentId,
  ThreadId,
} from "@t3tools/contracts";
import { msg } from "gt-i18n";
import { useState } from "react";
import { Text, View } from "nitro-ui-renderer";

import { useMessages } from "../../../i18n/messages.ts";
import {
  extractAgyCommandError,
  useBotAuditTrail,
  useBotTriggerPermissions,
  useBotTriggers,
  useDeleteBotTrigger,
  useHasAgyBotsV2Capability,
  useRunBotTriggerNow,
  useUpsertBotTrigger,
} from "../../../state/agyBots.ts";
import { ActivityIndicator } from "../../../ui/ActivityIndicator.tsx";
import { Button } from "../../../ui/Button.tsx";
import { SegmentedControl } from "../../../ui/SegmentedControl.tsx";
import { useTheme } from "../../../ui/theme.ts";
import { confirmAlert } from "../../../ui/uikit.ts";
import {
  BOT_EXECUTION_STATUS_LABELS,
  BOT_TRIGGER_KIND_LABELS,
  botExecutionStatusTone,
  buildTriggerUpsertPayload,
  createDefaultTriggerDraft,
  formatCompactCount,
  formatDurationMs,
  formatRelativeTimestamp,
  type BotTriggerDraft,
} from "./bots.logic.ts";
import {
  ActionChip,
  InlineBanner,
  InlineField,
  SectionCard,
  StatusPill,
  SwitchRow,
} from "./NitroBotsUi.tsx";

const TRIGGER_KINDS: ReadonlyArray<AgyBotTriggerKind> = [
  "cron",
  "repo_change",
  "pr_event",
  "bot_handoff",
  "swarm_completed",
];
const PR_EVENT_TYPES: ReadonlyArray<AgyBotPrEventType> = [
  "opened",
  "review_requested",
  "checks_failed",
  "merged",
];
const AUDIT_STATUS_FILTERS: ReadonlyArray<AgyBotExecutionStatus | "all"> = [
  "all",
  "running",
  "completed",
  "failed",
];

function triggerToDraft(trigger: AgyBotTrigger): BotTriggerDraft {
  const base = createDefaultTriggerDraft();
  return {
    ...base,
    id: trigger.id,
    name: trigger.name,
    enabled: trigger.enabled,
    kind: trigger.kind,
    prompt: trigger.prompt,
    playbookSlug: trigger.playbookSlug ?? "",
    ...(trigger.config.kind === "cron"
      ? { cronExpression: trigger.config.expression, cronTimezone: trigger.config.timezone }
      : {}),
    ...(trigger.config.kind === "repo_change"
      ? {
          projectId: trigger.config.projectId ? String(trigger.config.projectId) : "",
          branchPattern: trigger.config.branchPattern ?? "",
          pathGlobsText: trigger.config.pathGlobs.join(", "),
        }
      : {}),
    ...(trigger.config.kind === "pr_event"
      ? {
          projectId: trigger.config.projectId ? String(trigger.config.projectId) : "",
          prEvents: trigger.config.events,
        }
      : {}),
    ...(trigger.config.kind === "bot_handoff" ? { tagFilter: trigger.config.tagFilter ?? "" } : {}),
    ...(trigger.config.kind === "swarm_completed"
      ? {
          onlyWhenParticipating: trigger.config.onlyWhenParticipating,
          originBotOnly: trigger.config.originBotOnly,
        }
      : {}),
  };
}

export interface NitroBotTriggersAuditSectionProps {
  readonly environmentId: EnvironmentId;
  readonly botId: BotId;
  readonly onOpenThread?: (params: {
    readonly environmentId: EnvironmentId;
    readonly threadId: ThreadId;
    readonly title: string;
    readonly subtitle: string;
  }) => void;
}

export function NitroBotTriggersAuditSection(props: NitroBotTriggersAuditSectionProps) {
  const m = useMessages();
  const theme = useTheme();
  const hasV2 = useHasAgyBotsV2Capability(props.environmentId);
  const [subView, setSubView] = useState<"triggers" | "audit">("triggers");
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState<BotTriggerDraft>(createDefaultTriggerDraft);
  const [auditFilter, setAuditFilter] = useState<AgyBotExecutionStatus | "all">("all");
  const [busy, setBusy] = useState(false);
  const [banner, setBanner] = useState<string | null>(null);

  const triggersQuery = useBotTriggers(
    props.environmentId,
    { botId: props.botId },
    hasV2 && subView === "triggers",
  );
  const auditQuery = useBotAuditTrail(
    props.environmentId,
    {
      botId: props.botId,
      limit: 30,
      ...(auditFilter === "all" ? {} : { status: auditFilter }),
    },
    hasV2 && subView === "audit",
  );
  const perms = useBotTriggerPermissions(props.environmentId);
  const upsertTrigger = useUpsertBotTrigger(props.environmentId);
  const deleteTrigger = useDeleteBotTrigger(props.environmentId);
  const runNow = useRunBotTriggerNow(props.environmentId);

  if (!hasV2) {
    return (
      <InlineBanner
        tone="warning"
        message={m(
          msg(
            "Update Swarmcode on this machine to configure Cron/Event Triggers and view the Execution Audit Trail.",
          ),
        )}
      />
    );
  }

  const triggers = triggersQuery.data?.triggers ?? [];
  const records = auditQuery.data?.records ?? [];

  const handleSaveTrigger = async () => {
    if (!perms.canUpsert || busy) return;
    const parsed = buildTriggerUpsertPayload(props.botId, draft);
    if (!parsed.ok) {
      setBanner(parsed.error);
      return;
    }
    setBusy(true);
    setBanner(null);
    const result = await upsertTrigger.run(parsed.payload);
    setBusy(false);
    const err = extractAgyCommandError(result);
    if (err !== null) {
      setBanner(err);
      return;
    }
    setEditing(false);
  };

  const handleToggleEnabled = async (trigger: AgyBotTrigger) => {
    if (!perms.canUpsert || busy) return;
    setBusy(true);
    const result = await upsertTrigger.run({
      id: trigger.id,
      botId: props.botId,
      name: trigger.name,
      enabled: !trigger.enabled,
      kind: trigger.kind,
      prompt: trigger.prompt,
      playbookSlug: trigger.playbookSlug,
      config: trigger.config,
    });
    setBusy(false);
    const err = extractAgyCommandError(result);
    if (err !== null) setBanner(err);
  };

  const handleDelete = async (trigger: AgyBotTrigger) => {
    if (!perms.canDelete || busy) return;
    const confirmed = await confirmAlert({
      title: m(msg`Delete trigger "${{ name: trigger.name }}"?`),
      message: m(msg("Future scheduled or event-driven runs for this trigger will stop.")),
      confirmTitle: m(msg("Delete trigger")),
      destructive: true,
    });
    if (!confirmed) return;
    setBusy(true);
    const result = await deleteTrigger.run({ botId: props.botId, triggerId: trigger.id });
    setBusy(false);
    const err = extractAgyCommandError(result);
    if (err !== null) setBanner(err);
  };

  const handleRunNow = async (trigger: AgyBotTrigger) => {
    if (!perms.canRunNow || busy) return;
    setBusy(true);
    setBanner(null);
    const result = await runNow.run({ botId: props.botId, triggerId: trigger.id });
    setBusy(false);
    if (result._tag === "Success") {
      props.onOpenThread?.({
        environmentId: props.environmentId,
        threadId: result.value.threadId,
        title: trigger.name,
        subtitle: m(BOT_TRIGGER_KIND_LABELS[trigger.kind]),
      });
      return;
    }
    setBanner(extractAgyCommandError(result));
  };

  return (
    <View layout={{ gap: 12 }}>
      <SegmentedControl
        compact
        options={[
          { value: "triggers", label: m(msg`Triggers (${{ count: triggers.length }})`) },
          { value: "audit", label: m(msg("Audit Trail")) },
        ]}
        selected={subView}
        onSelect={setSubView}
      />

      {banner ? <InlineBanner tone="danger" message={banner} /> : null}

      {subView === "triggers" ? (
        <>
          <SectionCard
            title={m(msg("Cron & event triggers"))}
            subtitle={m(
              msg("Automate this bot on schedules, PR events, repo pushes, or swarm completions."),
            )}
            trailing={
              <ActionChip
                label={m(msg("New"))}
                icon="plus"
                tone="primary"
                disabled={!perms.canUpsert}
                onPress={() => {
                  setDraft(createDefaultTriggerDraft());
                  setEditing(true);
                }}
              />
            }
          >
            {triggersQuery.isPending && triggers.length === 0 ? (
              <ActivityIndicator />
            ) : triggers.length === 0 ? (
              <Text fontSize={14} color={theme.secondary}>
                {m(msg("No triggers configured yet."))}
              </Text>
            ) : (
              triggers.map((trigger) => (
                <View
                  key={trigger.id}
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
                    cornerRadius: 14,
                  }}
                >
                  <View layout={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
                    <View layout={{ flex: 1, gap: 2 }}>
                      <Text fontSize={15} fontWeight="semibold" color={theme.foreground}>
                        {trigger.name}
                      </Text>
                      <Text fontSize={12} color={theme.secondary}>
                        {m(
                          msg`${{ kind: m(BOT_TRIGGER_KIND_LABELS[trigger.kind]) }} · ${{ count: trigger.runCount }} runs`,
                        )}
                        {trigger.lastTriggeredAt
                          ? ` · ${formatRelativeTimestamp(trigger.lastTriggeredAt)}`
                          : ""}
                      </Text>
                    </View>
                    <StatusPill
                      label={trigger.enabled ? m(msg("Enabled")) : m(msg("Paused"))}
                      tone={trigger.enabled ? "done" : "muted"}
                    />
                  </View>
                  <Text fontSize={13} color={theme.secondary} numberOfLines={2}>
                    {trigger.prompt}
                  </Text>
                  {trigger.lastError ? (
                    <Text fontSize={12} color={theme.danger} numberOfLines={2}>
                      {trigger.lastError}
                    </Text>
                  ) : null}
                  <View layout={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
                    <ActionChip
                      label={m(msg("Run now"))}
                      icon="play.fill"
                      tone="primary"
                      disabled={busy || !perms.canRunNow}
                      onPress={() => void handleRunNow(trigger)}
                    />
                    <ActionChip
                      label={trigger.enabled ? m(msg("Disable")) : m(msg("Enable"))}
                      icon={trigger.enabled ? "pause" : "play"}
                      disabled={busy || !perms.canUpsert}
                      onPress={() => void handleToggleEnabled(trigger)}
                    />
                    <ActionChip
                      label={m(msg("Edit"))}
                      icon="pencil"
                      disabled={busy || !perms.canUpsert}
                      onPress={() => {
                        setDraft(triggerToDraft(trigger));
                        setEditing(true);
                      }}
                    />
                    <ActionChip
                      label={m(msg("Delete"))}
                      icon="trash"
                      tone="danger"
                      disabled={busy || !perms.canDelete}
                      onPress={() => void handleDelete(trigger)}
                    />
                  </View>
                </View>
              ))
            )}
          </SectionCard>

          {editing ? (
            <SectionCard title={draft.id ? m(msg("Edit trigger")) : m(msg("New trigger"))}>
              <View layout={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
                {TRIGGER_KINDS.map((kind) => (
                  <ActionChip
                    key={kind}
                    label={m(BOT_TRIGGER_KIND_LABELS[kind])}
                    selected={draft.kind === kind}
                    onPress={() => setDraft((current) => ({ ...current, kind }))}
                  />
                ))}
              </View>
              <InlineField
                label={m(msg("Name"))}
                valueKey={`tr-name:${draft.id ?? "new"}`}
                defaultValue={draft.name}
                placeholder={m(msg("Morning PR digest"))}
                onChange={(name) => setDraft((current) => ({ ...current, name }))}
              />
              <InlineField
                label={m(msg("Prompt"))}
                valueKey={`tr-prompt:${draft.id ?? "new"}`}
                defaultValue={draft.prompt}
                placeholder={m(msg("Summarize failed checks and open blockers"))}
                multiline
                onChange={(prompt) => setDraft((current) => ({ ...current, prompt }))}
              />
              <InlineField
                label={m(msg("Playbook slug (optional)"))}
                valueKey={`tr-pb:${draft.id ?? "new"}`}
                defaultValue={draft.playbookSlug}
                placeholder="daily-triage"
                onChange={(playbookSlug) => setDraft((current) => ({ ...current, playbookSlug }))}
              />
              {draft.kind === "cron" ? (
                <>
                  <InlineField
                    label={m(msg("Cron expression"))}
                    valueKey={`tr-cron:${draft.id ?? "new"}`}
                    defaultValue={draft.cronExpression}
                    placeholder="0 9 * * 1-5"
                    onChange={(cronExpression) =>
                      setDraft((current) => ({ ...current, cronExpression }))
                    }
                  />
                  <InlineField
                    label={m(msg("Timezone"))}
                    valueKey={`tr-tz:${draft.id ?? "new"}`}
                    defaultValue={draft.cronTimezone}
                    placeholder="UTC"
                    onChange={(cronTimezone) =>
                      setDraft((current) => ({ ...current, cronTimezone }))
                    }
                  />
                </>
              ) : null}
              {draft.kind === "repo_change" || draft.kind === "pr_event" ? (
                <InlineField
                  label={m(msg("Project ID (optional)"))}
                  valueKey={`tr-proj:${draft.id ?? "new"}`}
                  defaultValue={draft.projectId}
                  placeholder="project-id"
                  onChange={(projectId) => setDraft((current) => ({ ...current, projectId }))}
                />
              ) : null}
              {draft.kind === "repo_change" ? (
                <>
                  <InlineField
                    label={m(msg("Branch pattern"))}
                    valueKey={`tr-branch:${draft.id ?? "new"}`}
                    defaultValue={draft.branchPattern}
                    placeholder="main"
                    onChange={(branchPattern) =>
                      setDraft((current) => ({ ...current, branchPattern }))
                    }
                  />
                  <InlineField
                    label={m(msg("Path globs (comma separated)"))}
                    valueKey={`tr-globs:${draft.id ?? "new"}`}
                    defaultValue={draft.pathGlobsText}
                    placeholder="apps/**, packages/**"
                    onChange={(pathGlobsText) =>
                      setDraft((current) => ({ ...current, pathGlobsText }))
                    }
                  />
                </>
              ) : null}
              {draft.kind === "pr_event" ? (
                <View layout={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
                  {PR_EVENT_TYPES.map((evt) => (
                    <ActionChip
                      key={evt}
                      label={evt}
                      selected={draft.prEvents.includes(evt)}
                      onPress={() =>
                        setDraft((current) => ({
                          ...current,
                          prEvents: current.prEvents.includes(evt)
                            ? current.prEvents.filter((entry) => entry !== evt)
                            : [...current.prEvents, evt],
                        }))
                      }
                    />
                  ))}
                </View>
              ) : null}
              {draft.kind === "bot_handoff" ? (
                <InlineField
                  label={m(msg("Tag filter (optional)"))}
                  valueKey={`tr-tag:${draft.id ?? "new"}`}
                  defaultValue={draft.tagFilter}
                  placeholder="needs-qa"
                  onChange={(tagFilter) => setDraft((current) => ({ ...current, tagFilter }))}
                />
              ) : null}
              {draft.kind === "swarm_completed" ? (
                <>
                  <SwitchRow
                    title={m(msg("Only when participating"))}
                    value={draft.onlyWhenParticipating}
                    onChange={(onlyWhenParticipating) =>
                      setDraft((current) => ({ ...current, onlyWhenParticipating }))
                    }
                  />
                  <SwitchRow
                    title={m(msg("Origin bot only"))}
                    value={draft.originBotOnly}
                    onChange={(originBotOnly) =>
                      setDraft((current) => ({ ...current, originBotOnly }))
                    }
                  />
                </>
              ) : null}
              <SwitchRow
                title={m(msg("Enabled"))}
                value={draft.enabled}
                onChange={(enabled) => setDraft((current) => ({ ...current, enabled }))}
              />
              <View layout={{ flexDirection: "row", gap: 8 }}>
                <Button
                  label={busy ? m(msg("Saving...")) : m(msg("Save trigger"))}
                  tone="primary"
                  compact
                  disabled={busy || !perms.canUpsert}
                  onPress={() => void handleSaveTrigger()}
                />
                <Button
                  label={m(msg("Cancel"))}
                  tone="secondary"
                  compact
                  onPress={() => setEditing(false)}
                />
              </View>
            </SectionCard>
          ) : null}
        </>
      ) : (
        <SectionCard
          title={m(msg("Execution audit trail"))}
          subtitle={m(msg("Cause, models, failovers, tools, tokens, and errors for every run."))}
        >
          <View layout={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
            {AUDIT_STATUS_FILTERS.map((status) => (
              <ActionChip
                key={status}
                label={status === "all" ? m(msg("All")) : m(BOT_EXECUTION_STATUS_LABELS[status])}
                selected={auditFilter === status}
                onPress={() => setAuditFilter(status)}
              />
            ))}
          </View>
          {auditQuery.isPending && records.length === 0 ? (
            <ActivityIndicator />
          ) : records.length === 0 ? (
            <Text fontSize={14} color={theme.secondary}>
              {m(msg("No execution records match this filter."))}
            </Text>
          ) : (
            records.map((record) => (
              <View
                key={record.id}
                layout={{
                  gap: 6,
                  paddingLeft: 12,
                  paddingRight: 12,
                  paddingTop: 10,
                  paddingBottom: 10,
                  borderWidth: 1,
                  minWidth: 0,
                  overflow: "hidden",
                }}
                style={{
                  background: theme.card,
                  borderColor: theme.borderSubtle,
                  cornerRadius: 14,
                }}
              >
                <View layout={{ flexDirection: "row", alignItems: "center", gap: 8, minWidth: 0 }}>
                  <StatusPill
                    label={m(BOT_EXECUTION_STATUS_LABELS[record.status])}
                    tone={botExecutionStatusTone(record.status)}
                  />
                  <Text
                    fontSize={13}
                    fontWeight="medium"
                    color={theme.foreground}
                    layout={{ flex: 1, minWidth: 0 }}
                    numberOfLines={1}
                  >
                    {record.triggerLabel || record.triggerKind}
                  </Text>
                  <Text fontSize={12} color={theme.muted} layout={{ flexShrink: 0 }}>
                    {formatDurationMs(record.durationMs)}
                  </Text>
                </View>
                <View
                  layout={{
                    flexDirection: "row",
                    flexWrap: "wrap",
                    alignItems: "center",
                    gap: 6,
                    minWidth: 0,
                  }}
                >
                  <Text
                    fontSize={12}
                    color={theme.secondary}
                    layout={{ flexShrink: 1 }}
                    numberOfLines={1}
                  >
                    {record.modelUsed ?? m(msg("Default model"))}
                  </Text>
                  <Text fontSize={12} color={theme.secondary} layout={{ flexShrink: 1 }}>
                    {m(
                      msg`${{ tokens: formatCompactCount(record.tokensIn + record.tokensOut) }} tokens`,
                    )}
                  </Text>
                  {record.estimatedCostUsd !== null ? (
                    <Text fontSize={12} color={theme.secondary} layout={{ flexShrink: 1 }}>
                      {`$${record.estimatedCostUsd.toFixed(3)}`}
                    </Text>
                  ) : null}
                  <Text fontSize={12} color={theme.muted} layout={{ flexShrink: 1 }}>
                    {formatRelativeTimestamp(record.startedAt)}
                  </Text>
                </View>
                {record.failoverEvents.length > 0 ? (
                  <View layout={{ flexDirection: "row", flexWrap: "wrap", gap: 6, minWidth: 0 }}>
                    <StatusPill
                      label={m(
                        msg`${{ count: record.failoverEvents.length }} failover(s): ${{ last: record.failoverEvents[record.failoverEvents.length - 1]!.to }}`,
                      )}
                      icon="arrow.left.arrow.right"
                      tone="warning"
                    />
                  </View>
                ) : null}
                {record.toolsInvoked.length > 0 ? (
                  <View layout={{ flexDirection: "row", flexWrap: "wrap", gap: 6, minWidth: 0 }}>
                    {record.toolsInvoked.map((tool) => (
                      <View
                        key={`${record.id}-tool-${tool.name}`}
                        layout={{
                          paddingLeft: 8,
                          paddingRight: 8,
                          paddingTop: 2,
                          paddingBottom: 2,
                          borderWidth: 1,
                          maxWidth: "100%",
                          minWidth: 0,
                          flexShrink: 1,
                        }}
                        style={{
                          background: tool.errorCount > 0 ? theme.dangerBackground : theme.subtle,
                          borderColor:
                            tool.errorCount > 0 ? theme.dangerBorder : theme.borderSubtle,
                          cornerRadius: 999,
                        }}
                      >
                        <Text
                          fontSize={11}
                          color={tool.errorCount > 0 ? theme.danger : theme.secondary}
                          layout={{ flexShrink: 1 }}
                          numberOfLines={1}
                        >
                          {tool.errorCount > 0
                            ? m(
                                msg`${{ name: tool.name }} ×${{ count: tool.count }} (${{ errors: tool.errorCount }} err)`,
                              )
                            : `${tool.name} ×${tool.count}`}
                        </Text>
                      </View>
                    ))}
                  </View>
                ) : null}
                {record.summary ? (
                  <Text fontSize={13} color={theme.foreground} numberOfLines={3}>
                    {record.summary}
                  </Text>
                ) : null}
                {record.error ? (
                  <Text fontSize={12} color={theme.danger} numberOfLines={3}>
                    {record.error}
                  </Text>
                ) : null}
              </View>
            ))
          )}
        </SectionCard>
      )}
    </View>
  );
}
