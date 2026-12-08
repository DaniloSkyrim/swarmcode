import type {
  AgyPlaybookVersion,
  AgyWorkflowReplayResult,
  AgyWorkflowStep,
  BotId,
  BotPlaybook,
  EnvironmentId,
} from "@t3tools/contracts";
import { msg } from "gt-i18n";
import { useState } from "react";
import { Text, View } from "nitro-ui-renderer";

import { useMessages } from "../../../i18n/messages.ts";
import {
  extractAgyCommandError,
  useBotPlaybooks,
  useDeleteBotPlaybook,
  useHasAgyBotsV2Capability,
  usePlaybookVersionPermissions,
  usePlaybookVersions,
  useReplayWorkflow,
  useRollbackPlaybook,
  useSaveBotPlaybook,
  useSavePlaybookVersion,
  useUpdateWorkflowSteps,
} from "../../../state/agyBots.ts";
import { ActivityIndicator } from "../../../ui/ActivityIndicator.tsx";
import { Button } from "../../../ui/Button.tsx";
import { useTheme } from "../../../ui/theme.ts";
import { confirmAlert, prompt } from "../../../ui/uikit.ts";
import {
  computeSimpleLineDiff,
  formatDurationMs,
  formatRelativeTimestamp,
  reorderWorkflowSteps,
  slugifyBotHandle,
  toggleWorkflowStepEnabled,
  updateWorkflowStepLabel,
} from "./bots.logic.ts";
import { ActionChip, InlineBanner, InlineField, SectionCard, StatusPill } from "./NitroBotsUi.tsx";

export interface NitroBotPlaybooksSectionProps {
  readonly environmentId: EnvironmentId;
  readonly botId: BotId;
}

export function NitroBotPlaybooksSection(props: NitroBotPlaybooksSectionProps) {
  const m = useMessages();
  const theme = useTheme();
  const hasV2 = useHasAgyBotsV2Capability(props.environmentId);

  const playbooksQuery = useBotPlaybooks(props.environmentId, props.botId);
  const savePlaybook = useSaveBotPlaybook(props.environmentId);
  const deletePlaybook = useDeleteBotPlaybook(props.environmentId);
  const versionPermissions = usePlaybookVersionPermissions(props.environmentId);
  const saveVersion = useSavePlaybookVersion(props.environmentId);
  const rollbackPlaybook = useRollbackPlaybook(props.environmentId);
  const updateSteps = useUpdateWorkflowSteps(props.environmentId);
  const replayWorkflow = useReplayWorkflow(props.environmentId);

  const playbooks = playbooksQuery.data?.playbooks ?? [];
  const [selectedSlug, setSelectedSlug] = useState<string | null>(null);
  const activePlaybook: BotPlaybook | null =
    playbooks.find((pb) => pb.slug === selectedSlug) ?? playbooks[0] ?? null;

  const versionsQuery = usePlaybookVersions(
    props.environmentId,
    props.botId,
    activePlaybook?.slug ?? null,
    hasV2 && activePlaybook !== null,
  );
  const versions = versionsQuery.data?.versions ?? [];
  const latestVersion: AgyPlaybookVersion | null = versions[0] ?? null;

  const [editingNew, setEditingNew] = useState(false);
  const [editingPlaybook, setEditingPlaybook] = useState(false);
  const [slugDraft, setSlugDraft] = useState("");
  const [titleDraft, setTitleDraft] = useState("");
  const [descDraft, setDescDraft] = useState("");
  const [contentDraft, setContentDraft] = useState("");
  const [changeNoteDraft, setChangeNoteDraft] = useState("");
  const [diffVersionId, setDiffVersionId] = useState<string | null>(null);
  const [stepsDraft, setStepsDraft] = useState<ReadonlyArray<AgyWorkflowStep>>([]);
  const [stepsVersionKey, setStepsVersionKey] = useState<string | null>(null);
  const [lastReplay, setLastReplay] = useState<AgyWorkflowReplayResult | null>(null);
  const [busy, setBusy] = useState(false);
  const [banner, setBanner] = useState<string | null>(null);

  const nextStepsVersionKey =
    activePlaybook === null
      ? null
      : latestVersion !== null
        ? `${activePlaybook.slug}:${latestVersion.id}:${latestVersion.version}`
        : `${activePlaybook.slug}:empty`;
  if (stepsVersionKey !== nextStepsVersionKey) {
    setStepsVersionKey(nextStepsVersionKey);
    setStepsDraft(latestVersion?.steps ?? []);
  }

  const openEditor = (playbook: BotPlaybook | null) => {
    setBanner(null);
    if (playbook === null) {
      setEditingNew(true);
      setEditingPlaybook(true);
      setSlugDraft("");
      setTitleDraft("");
      setDescDraft("");
      setContentDraft("");
      setChangeNoteDraft("");
    } else {
      setEditingNew(false);
      setEditingPlaybook(true);
      setSlugDraft(playbook.slug);
      setTitleDraft(playbook.title);
      setDescDraft(playbook.description ?? "");
      setContentDraft(playbook.content);
      setChangeNoteDraft("");
    }
  };

  const handleSavePlaybook = async () => {
    const title = titleDraft.trim();
    const slug = (slugDraft.trim() || slugifyBotHandle(title)).toLowerCase();
    if (title.length === 0 || slug.length === 0) {
      setBanner(m(msg("Title and slug are required.")));
      return;
    }
    setBusy(true);
    setBanner(null);
    if (hasV2 && versionPermissions.canSaveVersion) {
      const result = await saveVersion.run({
        botId: props.botId,
        playbookSlug: slug,
        title,
        description: descDraft.trim().length > 0 ? descDraft.trim() : null,
        content: contentDraft,
        ...(changeNoteDraft.trim().length > 0 ? { changeNote: changeNoteDraft.trim() } : {}),
        createdBy: "user",
      });
      setBusy(false);
      const err = extractAgyCommandError(result);
      if (err !== null) {
        setBanner(err);
        return;
      }
      setSelectedSlug(slug);
      setEditingPlaybook(false);
      setEditingNew(false);
      return;
    }
    if (!savePlaybook.allowed) {
      setBusy(false);
      setBanner(m(msg("Permission denied for saving playbooks.")));
      return;
    }
    const result = await savePlaybook.run({
      botId: props.botId,
      slug,
      title,
      description: descDraft.trim().length > 0 ? descDraft.trim() : null,
      content: contentDraft,
    });
    setBusy(false);
    const err = extractAgyCommandError(result);
    if (err !== null) {
      setBanner(err);
      return;
    }
    setSelectedSlug(slug);
    setEditingPlaybook(false);
    setEditingNew(false);
  };

  const handleDeletePlaybook = async (playbook: BotPlaybook) => {
    if (!deletePlaybook.allowed || busy) return;
    const confirmed = await confirmAlert({
      title: m(msg`Delete playbook "${{ title: playbook.title }}"?`),
      message: m(msg("This deletes the playbook from the bot workspace.")),
      confirmTitle: m(msg("Delete playbook")),
      destructive: true,
    });
    if (!confirmed) return;
    setBusy(true);
    const result = await deletePlaybook.run({ botId: props.botId, slug: playbook.slug });
    setBusy(false);
    const err = extractAgyCommandError(result);
    if (err !== null) {
      setBanner(err);
      return;
    }
    if (selectedSlug === playbook.slug) setSelectedSlug(null);
  };

  const handleRollback = async (version: AgyPlaybookVersion) => {
    if (!activePlaybook || !versionPermissions.canRollback || busy) return;
    const confirmed = await confirmAlert({
      title: m(msg`Rollback to v${{ version: version.version }}?`),
      message: m(msg("This saves a new latest version matching the selected snapshot.")),
      confirmTitle: m(msg("Rollback")),
    });
    if (!confirmed) return;
    setBusy(true);
    const result = await rollbackPlaybook.run({
      botId: props.botId,
      playbookSlug: activePlaybook.slug,
      targetVersion: version.version,
      changeNote: `Rolled back to v${version.version}`,
    });
    setBusy(false);
    const err = extractAgyCommandError(result);
    if (err !== null) setBanner(err);
  };

  const handleSaveSteps = async () => {
    if (!activePlaybook || !versionPermissions.canUpdateSteps || busy) return;
    setBusy(true);
    setBanner(null);
    const result = await updateSteps.run({
      botId: props.botId,
      playbookSlug: activePlaybook.slug,
      steps: [...stepsDraft],
      title: activePlaybook.title,
      description: activePlaybook.description,
      changeNote: "Updated Show Me workflow steps",
      createdBy: "user",
    });
    setBusy(false);
    const err = extractAgyCommandError(result);
    if (err !== null) setBanner(err);
  };

  const handleAddStep = async () => {
    const nextIndex = stepsDraft.length + 1;
    const defaultLabel = m(msg`Step ${{ stepNumber: nextIndex }}`);
    const label = await prompt({
      title: m(msg("Add workflow step")),
      initialValue: defaultLabel,
      confirmText: m(msg("Add")),
    });
    if (label === undefined) return;
    const trimmedLabel = label.trim() || defaultLabel;
    const lastUrl = stepsDraft.at(-1)?.url?.trim();
    const nextStep: AgyWorkflowStep = {
      stepId: `step-${Date.now()}-${nextIndex}`,
      action: "navigate",
      url: lastUrl && lastUrl.length > 0 ? lastUrl : "https://example.com",
      timestamp: new Date().toISOString(),
      enabled: true,
      label: trimmedLabel.slice(0, 200),
    };
    setStepsDraft([...stepsDraft, nextStep]);
  };

  const handleEditStepLabel = async (step: AgyWorkflowStep) => {
    const nextLabel = await prompt({
      title: m(msg("Edit step label")),
      initialValue: step.label,
      confirmText: m(msg("Update")),
    });
    if (nextLabel === undefined) return;
    setStepsDraft(updateWorkflowStepLabel(stepsDraft, step.stepId, nextLabel));
  };

  const handleReplay = async () => {
    if (!activePlaybook || !versionPermissions.canReplay || busy) return;
    setBusy(true);
    setBanner(null);
    const result = await replayWorkflow.run({
      botId: props.botId,
      playbookSlug: activePlaybook.slug,
      ...(latestVersion !== null ? { version: latestVersion.version } : {}),
    });
    setBusy(false);
    if (result._tag === "Success") {
      setLastReplay(result.value);
      return;
    }
    setBanner(extractAgyCommandError(result));
  };

  const inspectedVersion = versions.find((v) => v.id === diffVersionId) ?? null;
  const diffLines =
    inspectedVersion !== null && latestVersion !== null
      ? computeSimpleLineDiff(inspectedVersion.content, latestVersion.content)
      : [];

  return (
    <View layout={{ gap: 12 }}>
      {banner ? <InlineBanner tone="danger" message={banner} /> : null}

      <SectionCard
        title={m(msg("Playbooks"))}
        subtitle={m(msg`${{ count: playbooks.length }} saved playbooks`)}
        trailing={
          <ActionChip
            label={m(msg("New"))}
            icon="plus"
            tone="primary"
            disabled={!savePlaybook.allowed && !versionPermissions.canSaveVersion}
            onPress={() => openEditor(null)}
          />
        }
      >
        {playbooksQuery.isPending && playbooks.length === 0 ? (
          <ActivityIndicator />
        ) : playbooks.length === 0 ? (
          <Text fontSize={14} color={theme.secondary}>
            {m(msg("No playbooks yet. Create a repeatable routine or record a Show Me workflow."))}
          </Text>
        ) : (
          <View layout={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
            {playbooks.map((pb) => (
              <ActionChip
                key={pb.slug}
                label={pb.title}
                icon="book"
                selected={activePlaybook?.slug === pb.slug}
                onPress={() => {
                  setSelectedSlug(pb.slug);
                  setDiffVersionId(null);
                  setLastReplay(null);
                }}
              />
            ))}
          </View>
        )}
      </SectionCard>

      {editingPlaybook ? (
        <SectionCard title={editingNew ? m(msg("Create playbook")) : m(msg("Edit playbook"))}>
          <InlineField
            label={m(msg("Title"))}
            valueKey={`pb-title:${editingNew ? "new" : slugDraft}`}
            defaultValue={titleDraft}
            placeholder={m(msg("Daily triage checklist"))}
            onChange={setTitleDraft}
          />
          <InlineField
            label={m(msg("Slug"))}
            valueKey={`pb-slug:${editingNew ? "new" : slugDraft}`}
            defaultValue={slugDraft}
            placeholder="daily-triage"
            disabled={!editingNew}
            onChange={setSlugDraft}
          />
          <InlineField
            label={m(msg("Description"))}
            valueKey={`pb-desc:${editingNew ? "new" : slugDraft}`}
            defaultValue={descDraft}
            placeholder={m(msg("When and how to run this playbook"))}
            onChange={setDescDraft}
          />
          <InlineField
            label={m(msg("Instructions (Markdown)"))}
            valueKey={`pb-content:${editingNew ? "new" : slugDraft}`}
            defaultValue={contentDraft}
            placeholder={m(msg("1. Check open alerts..."))}
            multiline
            onChange={setContentDraft}
          />
          {hasV2 ? (
            <InlineField
              label={m(msg("Version change note (optional)"))}
              defaultValue={changeNoteDraft}
              placeholder={m(msg("Tightened step 2 verification"))}
              onChange={setChangeNoteDraft}
            />
          ) : null}
          <View layout={{ flexDirection: "row", gap: 8 }}>
            <Button
              label={busy ? m(msg("Saving...")) : m(msg("Save"))}
              tone="primary"
              compact
              disabled={busy}
              onPress={() => void handleSavePlaybook()}
            />
            <Button
              label={m(msg("Cancel"))}
              tone="secondary"
              compact
              onPress={() => setEditingPlaybook(false)}
            />
          </View>
        </SectionCard>
      ) : null}

      {activePlaybook !== null ? (
        <>
          <SectionCard
            title={activePlaybook.title}
            subtitle={`${activePlaybook.slug} · ${formatRelativeTimestamp(activePlaybook.updatedAt)}`}
            trailing={
              <View layout={{ flexDirection: "row", gap: 6 }}>
                <ActionChip
                  label={m(msg("Edit"))}
                  icon="pencil"
                  onPress={() => openEditor(activePlaybook)}
                />
                <ActionChip
                  label={m(msg("Delete"))}
                  icon="trash"
                  tone="danger"
                  disabled={busy || !deletePlaybook.allowed}
                  onPress={() => void handleDeletePlaybook(activePlaybook)}
                />
              </View>
            }
          >
            {activePlaybook.description ? (
              <Text fontSize={13} color={theme.secondary} numberOfLines={0}>
                {activePlaybook.description}
              </Text>
            ) : null}
            <Text fontSize={14} color={theme.foreground} numberOfLines={12}>
              {activePlaybook.content || m(msg("(Empty playbook body)"))}
            </Text>
          </SectionCard>

          {hasV2 ? (
            <SectionCard
              title={m(msg`Show Me workflow steps (${{ count: stepsDraft.length }})`)}
              subtitle={m(msg("Add, reorder, toggle, rename, or replay browser workflow steps."))}
              trailing={
                <View layout={{ flexDirection: "row", gap: 6 }}>
                  <ActionChip
                    label={m(msg("Add step"))}
                    icon="plus"
                    disabled={busy || !versionPermissions.canUpdateSteps}
                    onPress={() => void handleAddStep()}
                  />
                  <ActionChip
                    label={busy ? m(msg("Running...")) : m(msg("Replay"))}
                    icon="play.fill"
                    tone="primary"
                    disabled={busy || !versionPermissions.canReplay || stepsDraft.length === 0}
                    onPress={() => void handleReplay()}
                  />
                </View>
              }
            >
              {stepsDraft.length === 0 ? (
                <Text fontSize={14} color={theme.secondary} numberOfLines={0}>
                  {m(
                    msg("No workflow steps yet. Add a step to start authoring Show Me automation."),
                  )}
                </Text>
              ) : (
                stepsDraft.map((step, index) => (
                  <View
                    key={step.stepId}
                    layout={{
                      gap: 6,
                      paddingLeft: 12,
                      paddingRight: 12,
                      paddingTop: 8,
                      paddingBottom: 8,
                      borderWidth: 1,
                    }}
                    style={{
                      background: theme.card,
                      borderColor: theme.borderSubtle,
                      cornerRadius: 12,
                      opacity: step.enabled ? 1 : 0.55,
                    }}
                  >
                    <View layout={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
                      <Text
                        fontSize={14}
                        fontWeight="medium"
                        color={theme.foreground}
                        layout={{ flex: 1 }}
                      >
                        {`${index + 1}. ${step.label}`}
                      </Text>
                      <StatusPill label={step.action} />
                    </View>
                    <View layout={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
                      <ActionChip
                        label={step.enabled ? m(msg("Enabled")) : m(msg("Skipped"))}
                        icon={step.enabled ? "checkmark.circle" : "slash.circle"}
                        onPress={() =>
                          setStepsDraft(toggleWorkflowStepEnabled(stepsDraft, step.stepId))
                        }
                      />
                      <ActionChip
                        label={m(msg("Rename"))}
                        icon="pencil"
                        onPress={() => void handleEditStepLabel(step)}
                      />
                      <ActionChip
                        label={m(msg("Up"))}
                        icon="arrow.up"
                        disabled={index === 0}
                        onPress={() => setStepsDraft(reorderWorkflowSteps(stepsDraft, index, -1))}
                      />
                      <ActionChip
                        label={m(msg("Down"))}
                        icon="arrow.down"
                        disabled={index === stepsDraft.length - 1}
                        onPress={() => setStepsDraft(reorderWorkflowSteps(stepsDraft, index, 1))}
                      />
                      <ActionChip
                        label={m(msg("Remove"))}
                        icon="trash"
                        tone="danger"
                        onPress={() =>
                          setStepsDraft(
                            stepsDraft.filter((candidate) => candidate.stepId !== step.stepId),
                          )
                        }
                      />
                    </View>
                  </View>
                ))
              )}
              <Button
                label={busy ? m(msg("Saving steps...")) : m(msg("Save workflow steps"))}
                tone="secondary"
                compact
                disabled={
                  busy ||
                  !versionPermissions.canUpdateSteps ||
                  (stepsDraft.length === 0 && (latestVersion?.steps?.length ?? 0) === 0)
                }
                onPress={() => void handleSaveSteps()}
              />
              {lastReplay !== null ? (
                <View layout={{ gap: 6, paddingTop: 6 }}>
                  <StatusPill
                    label={m(
                      msg`Replay ${{ status: lastReplay.status }} · ${{ completed: lastReplay.completedSteps }}/${{ total: lastReplay.totalSteps }} steps`,
                    )}
                    tone={
                      lastReplay.status === "completed"
                        ? "done"
                        : lastReplay.status === "waiting_human_auth"
                          ? "warning"
                          : "danger"
                    }
                  />
                  {lastReplay.stepResults.map((stepRes) => (
                    <Text key={stepRes.stepId} fontSize={12} color={theme.secondary}>
                      {`${stepRes.stepId}: ${stepRes.status} (${formatDurationMs(stepRes.durationMs)})${stepRes.error ? `: ${stepRes.error}` : ""}`}
                    </Text>
                  ))}
                </View>
              ) : null}
            </SectionCard>
          ) : null}

          {hasV2 ? (
            <SectionCard
              title={m(msg`Version history (${{ count: versions.length }})`)}
              subtitle={m(msg("Inspect changes or roll back to any snapshot."))}
            >
              {versionsQuery.isPending && versions.length === 0 ? (
                <ActivityIndicator />
              ) : versions.length === 0 ? (
                <Text fontSize={14} color={theme.secondary}>
                  {m(msg("No saved version snapshots yet."))}
                </Text>
              ) : (
                versions.map((ver, index) => (
                  <View
                    key={ver.id}
                    layout={{
                      gap: 6,
                      paddingTop: 8,
                      paddingBottom: 8,
                    }}
                  >
                    {index > 0 ? (
                      <View layout={{ height: 1 }} style={{ background: theme.separator }} />
                    ) : null}
                    <View layout={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
                      <StatusPill label={`v${ver.version}`} tone={index === 0 ? "done" : "muted"} />
                      <Text fontSize={13} color={theme.secondary} layout={{ flex: 1 }}>
                        {`${ver.createdBy} · ${formatRelativeTimestamp(ver.createdAt)}`}
                      </Text>
                    </View>
                    {ver.changeNote ? (
                      <Text fontSize={13} color={theme.foreground} numberOfLines={2}>
                        {ver.changeNote}
                      </Text>
                    ) : null}
                    <View layout={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
                      {index > 0 ? (
                        <>
                          <ActionChip
                            label={
                              diffVersionId === ver.id
                                ? m(msg("Hide diff"))
                                : m(msg("Diff vs latest"))
                            }
                            icon="eye"
                            onPress={() =>
                              setDiffVersionId((current) => (current === ver.id ? null : ver.id))
                            }
                          />
                          <ActionChip
                            label={m(msg("Rollback"))}
                            icon="arrow.uturn.backward"
                            disabled={busy || !versionPermissions.canRollback}
                            onPress={() => void handleRollback(ver)}
                          />
                        </>
                      ) : null}
                    </View>
                    {diffVersionId === ver.id && diffLines.length > 0 ? (
                      <View
                        layout={{
                          gap: 2,
                          paddingLeft: 10,
                          paddingRight: 10,
                          paddingTop: 8,
                          paddingBottom: 8,
                        }}
                        style={{ background: theme.codeBackground, cornerRadius: 10 }}
                      >
                        {diffLines.map((line) => (
                          <Text
                            key={`${ver.id}:${line.key}`}
                            fontSize={12}
                            color={
                              line.kind === "added"
                                ? theme.done
                                : line.kind === "removed"
                                  ? theme.danger
                                  : theme.secondary
                            }
                            numberOfLines={2}
                          >
                            {`${line.kind === "added" ? "+" : line.kind === "removed" ? "-" : " "} ${line.text}`}
                          </Text>
                        ))}
                      </View>
                    ) : null}
                  </View>
                ))
              )}
            </SectionCard>
          ) : null}
        </>
      ) : null}
    </View>
  );
}
