// Fork: Closed Learning Loop review & apply modal for distilling Swarm memories and playbooks
// back into persistent bots.
import type {
  AgySwarmApplyLearningsResult,
  AgySwarmApplyLearningsTargetSelection,
  AgySwarmConsolidationProposal,
  AgySwarmConsolidationTarget,
  EnvironmentId,
  ThreadId,
} from "@t3tools/contracts";
import * as Haptics from "expo-haptics";
import { part, plural, T, useGT, Var } from "gt-react-native";
import { useEffect, useState } from "react";
import { Modal, Pressable, ScrollView, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { AppActivityIndicator } from "../../../components/ui/AppActivityIndicator";
import { AppBar } from "../../../components/ui/AppBar";
import { SymbolView } from "../../../components/ui/AppSymbol";
import { AppText as Text, AppTextInput as TextInput } from "../../../components/ui/AppText";
import { Button } from "../../../components/ui/Button";
import { Chip } from "../../../components/ui/Chip";
import { KeyboardSheetBody } from "../../../components/ui/KeyboardSheetBody";
import { ScreenContent } from "../../../components/ui/ScreenContent";
import { cn } from "../../../lib/cn";
import { useStableCallback } from "../../../lib/useStableCallback";
import {
  useMobileSwarmApplyLearnings,
  useMobileSwarmDistillLearnings,
} from "../../../state/agySwarm";

export interface MobileConsolidationModalProps {
  readonly visible: boolean;
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly swarmTitle?: string;
  readonly proposalId?: string | null;
  readonly onClose: () => void;
  readonly onApplied?: (result: AgySwarmApplyLearningsResult) => void;
  readonly onDismissed?: (result: AgySwarmApplyLearningsResult) => void;
}

function cloneTargets(
  targets: ReadonlyArray<AgySwarmConsolidationTarget>,
): AgySwarmConsolidationTarget[] {
  return targets.map((target) => ({
    ...target,
    proposedMemories: target.proposedMemories.map((memory) => ({
      ...memory,
      tags: [...memory.tags],
    })),
    proposedPlaybooks: target.proposedPlaybooks.map((playbook) => ({ ...playbook })),
    artifactPaths: [...target.artifactPaths],
  }));
}

export function MobileConsolidationModal(props: MobileConsolidationModalProps) {
  const gt = useGT();
  const insets = useSafeAreaInsets();
  const { distillLearnings, canDistill } = useMobileSwarmDistillLearnings(props.environmentId);
  const { applyLearnings, canApply } = useMobileSwarmApplyLearnings(props.environmentId);

  const [loading, setLoading] = useState(false);
  const [submitting, setSubmitting] = useState<"apply" | "dismiss" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [proposal, setProposal] = useState<AgySwarmConsolidationProposal | null>(null);
  const [targets, setTargets] = useState<AgySwarmConsolidationTarget[]>([]);

  const executeDistill = useStableCallback(
    async (
      _environmentId: EnvironmentId,
      threadId: ThreadId,
      proposalId: string | null | undefined,
      forceRegenerate: boolean,
    ) => {
      if (!canDistill) {
        setError(gt`You do not have permission to distill learnings for this swarm.`);
        return;
      }
      setLoading(true);
      setError(null);
      const result = await distillLearnings({
        threadId,
        ...(proposalId && !forceRegenerate ? { proposalId } : {}),
        ...(forceRegenerate ? { forceRegenerate: true } : {}),
      });
      setLoading(false);
      if (result === null) {
        setError(gt`Could not distill learnings right now. Try again.`);
        return;
      }
      setProposal(result.proposal);
      setTargets(cloneTargets(result.proposal.targets));
    },
  );

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- fetches distilled learning proposal from server when modal opens or target changes
  useEffect(() => {
    if (!props.visible) return;
    let cancelled = false;
    void Promise.resolve().then(() => {
      if (!cancelled) {
        void executeDistill(props.environmentId, props.threadId, props.proposalId, false);
      }
    });
    return () => {
      cancelled = true;
    };
  }, [props.visible, props.environmentId, props.threadId, props.proposalId, executeDistill]);

  const updateTarget = (
    botId: AgySwarmConsolidationTarget["botId"],
    updater: (target: AgySwarmConsolidationTarget) => AgySwarmConsolidationTarget,
  ) => {
    setTargets((current) =>
      current.map((target) => (target.botId === botId ? updater(target) : target)),
    );
  };

  const toggleMemorySelected = (botId: AgySwarmConsolidationTarget["botId"], tempId: string) => {
    void Haptics.selectionAsync();
    updateTarget(botId, (target) => ({
      ...target,
      proposedMemories: target.proposedMemories.map((memory) =>
        memory.tempId === tempId ? { ...memory, selected: !memory.selected } : memory,
      ),
    }));
  };

  const toggleMemoryPinned = (botId: AgySwarmConsolidationTarget["botId"], tempId: string) => {
    void Haptics.selectionAsync();
    updateTarget(botId, (target) => ({
      ...target,
      proposedMemories: target.proposedMemories.map((memory) =>
        memory.tempId === tempId ? { ...memory, pinned: !memory.pinned } : memory,
      ),
    }));
  };

  const editMemoryField = (
    botId: AgySwarmConsolidationTarget["botId"],
    tempId: string,
    field: "title" | "content",
    value: string,
  ) => {
    updateTarget(botId, (target) => ({
      ...target,
      proposedMemories: target.proposedMemories.map((memory) =>
        memory.tempId === tempId ? { ...memory, [field]: value } : memory,
      ),
    }));
  };

  const togglePlaybookSelected = (botId: AgySwarmConsolidationTarget["botId"], tempId: string) => {
    void Haptics.selectionAsync();
    updateTarget(botId, (target) => ({
      ...target,
      proposedPlaybooks: target.proposedPlaybooks.map((playbook) =>
        playbook.tempId === tempId ? { ...playbook, selected: !playbook.selected } : playbook,
      ),
    }));
  };

  const editPlaybookField = (
    botId: AgySwarmConsolidationTarget["botId"],
    tempId: string,
    field: "title" | "content",
    value: string,
  ) => {
    updateTarget(botId, (target) => ({
      ...target,
      proposedPlaybooks: target.proposedPlaybooks.map((playbook) =>
        playbook.tempId === tempId ? { ...playbook, [field]: value } : playbook,
      ),
    }));
  };

  let selectedMemoriesCount = 0;
  let selectedPlaybooksCount = 0;
  for (const target of targets) {
    for (const memory of target.proposedMemories) {
      if (memory.selected) selectedMemoriesCount += 1;
    }
    for (const playbook of target.proposedPlaybooks) {
      if (playbook.selected) selectedPlaybooksCount += 1;
    }
  }
  const totalSelected = selectedMemoriesCount + selectedPlaybooksCount;
  const isBusy = loading || submitting !== null;

  const handleApply = async () => {
    if (!proposal || !canApply || isBusy || totalSelected === 0) return;
    setSubmitting("apply");
    const selectionPayload: AgySwarmApplyLearningsTargetSelection[] = targets.map((target) => ({
      botId: target.botId,
      memories: target.proposedMemories.map((memory) => ({
        ...memory,
        title: memory.title.trim() || memory.title,
        content: memory.content.trim() || memory.content,
      })),
      playbooks: target.proposedPlaybooks.map((playbook) => ({
        ...playbook,
        title: playbook.title.trim() || playbook.title,
        content: playbook.content.trim() || playbook.content,
      })),
    }));
    const result = await applyLearnings({
      threadId: props.threadId,
      proposalId: proposal.id,
      targets: selectionPayload,
    });
    setSubmitting(null);
    if (result === null) return;
    void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
    setProposal(result.proposal);
    props.onApplied?.(result);
    props.onClose();
  };

  const handleDismiss = async () => {
    if (!proposal || !canApply || isBusy) return;
    setSubmitting("dismiss");
    const result = await applyLearnings({
      threadId: props.threadId,
      proposalId: proposal.id,
      dismiss: true,
    });
    setSubmitting(null);
    if (result === null) return;
    void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
    setProposal(result.proposal);
    props.onDismissed?.(result);
    props.onClose();
  };

  const subtitle = proposal?.swarmTitle ?? props.swarmTitle;

  return (
    <Modal
      visible={props.visible}
      animationType="slide"
      presentationStyle="pageSheet"
      onRequestClose={() => {
        if (submitting === null) props.onClose();
      }}
    >
      <View collapsable={false} testID="mobile-consolidation-modal" className="flex-1 bg-sheet">
        <AppBar
          title={gt`Consolidate learnings`}
          subtitle={subtitle}
          onClose={submitting !== null ? undefined : props.onClose}
        />
        <ScreenContent>
          <KeyboardSheetBody>
            <ScrollView
              nestedScrollEnabled
              keyboardShouldPersistTaps="handled"
              className="flex-1"
              contentContainerClassName="gap-4 px-5 pt-3"
              contentContainerStyle={{ paddingBottom: Math.max(insets.bottom, 20) + 16 }}
            >
              <View className="flex-row items-center justify-between gap-2">
                <Text className="min-w-0 flex-1 text-xs text-foreground-muted">
                  <T>
                    Review and edit distilled memories and playbooks before saving them to
                    persistent bots.
                  </T>
                </Text>
                <Button
                  tone="secondary"
                  size="compact"
                  icon="arrow.clockwise"
                  label={loading ? gt`Distilling…` : gt`Re-distill`}
                  accessibilityLabel={gt`Re-distill learnings`}
                  disabled={isBusy || !canDistill}
                  onPress={() =>
                    void executeDistill(props.environmentId, props.threadId, props.proposalId, true)
                  }
                />
              </View>

              {loading ? (
                <View className="items-center gap-2 py-8">
                  <AppActivityIndicator size="small" colorClassName="accent-primary" />
                  <Text className="text-xs text-foreground-muted">
                    <T>Distilling swarm memories and playbooks…</T>
                  </Text>
                </View>
              ) : error !== null ? (
                <View className="gap-3 rounded-2xl border border-danger/40 bg-danger/10 p-4">
                  <Text className="text-xs text-danger-foreground">{error}</Text>
                  <Button
                    tone="secondary"
                    size="compact"
                    label={gt`Try again`}
                    onPress={() =>
                      void executeDistill(
                        props.environmentId,
                        props.threadId,
                        props.proposalId,
                        false,
                      )
                    }
                  />
                </View>
              ) : targets.length === 0 ? (
                <View className="items-center gap-2 rounded-2xl border border-border bg-subtle/60 p-5">
                  <Text className="text-sm font-t3-bold text-foreground">
                    <T>No learnings proposed yet</T>
                  </Text>
                  <Text className="text-center text-xs text-foreground-muted">
                    <T>
                      Recruit a persistent bot or run more swarm turns, then tap Re-distill to
                      extract memories and playbooks.
                    </T>
                  </Text>
                </View>
              ) : (
                targets.map((target) => (
                  <View
                    key={target.botId}
                    testID={`consolidation-target-${target.botId}`}
                    className="gap-3 rounded-2xl border border-border bg-subtle/60 p-3.5"
                  >
                    <View className="flex-row items-center justify-between gap-2">
                      <Text className="text-sm font-t3-bold text-foreground">{target.botName}</Text>
                      <Text className="font-mono text-xs text-foreground-muted">
                        {gt`${plural({ count: target.proposedMemories.filter((m) => m.selected).length }, { one: part`${{ count: target.proposedMemories.filter((m) => m.selected).length }} memory`, other: part`${{ count: target.proposedMemories.filter((m) => m.selected).length }} memories` })} · ${plural({ count: target.proposedPlaybooks.filter((p) => p.selected).length }, { one: part`${{ count: target.proposedPlaybooks.filter((p) => p.selected).length }} playbook`, other: part`${{ count: target.proposedPlaybooks.filter((p) => p.selected).length }} playbooks` })}`}
                      </Text>
                    </View>

                    {target.proposedMemories.length > 0 ? (
                      <View className="gap-2.5">
                        <Text className="text-xs font-t3-medium text-foreground-muted">
                          <T>Proposed memories</T>
                        </Text>
                        {target.proposedMemories.map((memory) => (
                          <View
                            key={memory.tempId}
                            testID={`consolidation-memory-${memory.tempId}`}
                            className={cn(
                              "gap-2 rounded-xl border p-3",
                              memory.selected
                                ? "border-primary/40 bg-screen"
                                : "border-border bg-screen/50 opacity-60",
                            )}
                          >
                            <View className="flex-row flex-wrap items-center justify-between gap-2">
                              <Pressable
                                testID={`toggle-memory-${memory.tempId}`}
                                accessibilityRole="checkbox"
                                accessibilityState={{ checked: memory.selected }}
                                accessibilityLabel={gt`Select memory ${{ title: memory.title }}`}
                                disabled={isBusy}
                                onPress={() => toggleMemorySelected(target.botId, memory.tempId)}
                                className="flex-row items-center gap-1.5"
                              >
                                <SymbolView
                                  name={memory.selected ? "checkmark.circle.fill" : "circle"}
                                  size={16}
                                  tintColorClassName={
                                    memory.selected ? "accent-primary" : "accent-foreground-muted"
                                  }
                                />
                                <Text className="text-xs font-t3-medium text-foreground">
                                  {memory.selected ? <T>Include</T> : <T>Skipped</T>}
                                </Text>
                              </Pressable>

                              <View className="flex-row items-center gap-1.5">
                                <View className="rounded-md bg-subtle px-1.5 py-0.5">
                                  <Text className="font-mono text-[11px] text-foreground-muted">
                                    {memory.category}
                                  </Text>
                                </View>
                                <Chip
                                  size="small"
                                  label={memory.pinned ? gt`Pinned` : gt`Pin`}
                                  selected={memory.pinned}
                                  disabled={isBusy || !memory.selected}
                                  onPress={() => toggleMemoryPinned(target.botId, memory.tempId)}
                                />
                              </View>
                            </View>

                            <TextInput
                              testID={`memory-title-${memory.tempId}`}
                              accessibilityLabel={gt`Memory title`}
                              value={memory.title}
                              editable={!isBusy && memory.selected}
                              onChangeText={(value) =>
                                editMemoryField(target.botId, memory.tempId, "title", value)
                              }
                            />
                            <TextInput
                              testID={`memory-content-${memory.tempId}`}
                              accessibilityLabel={gt`Memory content`}
                              multiline
                              value={memory.content}
                              editable={!isBusy && memory.selected}
                              onChangeText={(value) =>
                                editMemoryField(target.botId, memory.tempId, "content", value)
                              }
                              className="min-h-16"
                            />
                          </View>
                        ))}
                      </View>
                    ) : null}

                    {target.proposedPlaybooks.length > 0 ? (
                      <View className="gap-2.5">
                        <Text className="text-xs font-t3-medium text-foreground-muted">
                          <T>Proposed playbooks</T>
                        </Text>
                        {target.proposedPlaybooks.map((playbook) => (
                          <View
                            key={playbook.tempId}
                            testID={`consolidation-playbook-${playbook.tempId}`}
                            className={cn(
                              "gap-2 rounded-xl border p-3",
                              playbook.selected
                                ? "border-primary/40 bg-screen"
                                : "border-border bg-screen/50 opacity-60",
                            )}
                          >
                            <View className="flex-row flex-wrap items-center justify-between gap-2">
                              <Pressable
                                testID={`toggle-playbook-${playbook.tempId}`}
                                accessibilityRole="checkbox"
                                accessibilityState={{ checked: playbook.selected }}
                                accessibilityLabel={gt`Select playbook ${{ title: playbook.title }}`}
                                disabled={isBusy}
                                onPress={() =>
                                  togglePlaybookSelected(target.botId, playbook.tempId)
                                }
                                className="flex-row items-center gap-1.5"
                              >
                                <SymbolView
                                  name={playbook.selected ? "checkmark.circle.fill" : "circle"}
                                  size={16}
                                  tintColorClassName={
                                    playbook.selected ? "accent-primary" : "accent-foreground-muted"
                                  }
                                />
                                <Text className="text-xs font-t3-medium text-foreground">
                                  {playbook.selected ? <T>Include</T> : <T>Skipped</T>}
                                </Text>
                              </Pressable>

                              <View className="rounded-md bg-subtle px-1.5 py-0.5">
                                <Text className="font-mono text-[11px] text-foreground-muted">
                                  {playbook.slug}
                                </Text>
                              </View>
                            </View>

                            <TextInput
                              testID={`playbook-title-${playbook.tempId}`}
                              accessibilityLabel={gt`Playbook title`}
                              value={playbook.title}
                              editable={!isBusy && playbook.selected}
                              onChangeText={(value) =>
                                editPlaybookField(target.botId, playbook.tempId, "title", value)
                              }
                            />
                            <TextInput
                              testID={`playbook-content-${playbook.tempId}`}
                              accessibilityLabel={gt`Playbook content`}
                              multiline
                              value={playbook.content}
                              editable={!isBusy && playbook.selected}
                              onChangeText={(value) =>
                                editPlaybookField(target.botId, playbook.tempId, "content", value)
                              }
                              className="min-h-20"
                            />
                          </View>
                        ))}
                      </View>
                    ) : null}

                    {target.artifactPaths.length > 0 ? (
                      <View className="gap-1">
                        <Text className="text-xs font-t3-medium text-foreground-muted">
                          <T>Artifacts referenced</T>
                        </Text>
                        {target.artifactPaths.map((artifactPath) => (
                          <Text
                            key={artifactPath}
                            selectable
                            className="font-mono text-xs text-foreground-muted"
                          >
                            {artifactPath}
                          </Text>
                        ))}
                      </View>
                    ) : null}
                  </View>
                ))
              )}

              {proposal !== null ? (
                <View className="flex-row items-center justify-between gap-2 pt-2">
                  <Button
                    tone="secondary"
                    size="compact"
                    label={submitting === "dismiss" ? gt`Dismissing…` : gt`Dismiss`}
                    accessibilityLabel={gt`Dismiss learnings proposal`}
                    loading={submitting === "dismiss"}
                    disabled={isBusy || !canApply}
                    onPress={() => void handleDismiss()}
                  />
                  <Button
                    tone="primary"
                    size="compact"
                    icon="checkmark"
                    label={
                      submitting === "apply"
                        ? gt`Applying…`
                        : gt`Apply Selected (${{ count: totalSelected }})`
                    }
                    accessibilityLabel={gt`Apply selected learnings`}
                    loading={submitting === "apply"}
                    disabled={isBusy || !canApply || totalSelected === 0}
                    onPress={() => void handleApply()}
                  />
                </View>
              ) : null}

              {proposal !== null && proposal.status !== "pending" ? (
                <Text className="text-center text-xs text-foreground-muted">
                  <T>
                    Status: <Var>{proposal.status}</Var>
                  </T>
                </Text>
              ) : null}
            </ScrollView>
          </KeyboardSheetBody>
        </ScreenContent>
      </View>
    </Modal>
  );
}
