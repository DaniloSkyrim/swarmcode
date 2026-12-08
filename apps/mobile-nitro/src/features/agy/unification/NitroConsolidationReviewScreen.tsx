// Fork: Closed Learning Loop Consolidation Review screen for Mobile-Nitro.
// Distills/loads proposed memories & playbooks per participating bot, lets the user toggle
// checkboxes & edit inline text, and applies via useSwarmApplyLearnings or resolveNeedsYou.
import { runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import type {
  AgyNeedsYouResolveResult,
  AgySwarmApplyLearningsResult,
  AgySwarmConsolidationProposal,
  AgySwarmConsolidationTarget,
  EnvironmentId,
  ThreadId,
} from "@t3tools/contracts";
import { msg } from "gt-i18n";
import { useEffect, useState } from "react";
import { Text, View } from "nitro-ui-renderer";

import { m as formatMessage, useMessages } from "../../../i18n/messages.ts";
import { extractAgyCommandError } from "../../../state/agyBots.ts";
import { useResolveNeedsYou } from "../../../state/agyNeedsYou.ts";
import {
  agySwarmEnvironment,
  useSwarmApplyLearnings,
  useSwarmDistillLearnings,
} from "../../../state/agySwarm.ts";
import { appAtomRegistry } from "../../../state/registry.ts";
import { ActivityIndicator } from "../../../ui/ActivityIndicator.tsx";
import { Button } from "../../../ui/Button.tsx";
import { Icon } from "../../../ui/Icon.tsx";
import { NavigationBar } from "../../../ui/NavigationBar.tsx";
import { Pressable } from "../../../ui/Pressable.tsx";
import { ScrollPage } from "../../../ui/ScrollPage.tsx";
import { useTheme } from "../../../ui/theme.ts";
import { alert, confirmAlert } from "../../../ui/uikit.ts";
import {
  SwarmBadge,
  SwarmCard,
  SwarmChip,
  SwarmEmptyState,
  SwarmField,
  SwarmSectionHeader,
} from "../swarm/NitroSwarmPrimitives.tsx";
import {
  buildApplyLearningsSelectionPayload,
  buildConsolidationNeedsYouResolveInput,
  chooseConsolidationApplyRoute,
  cloneConsolidationTargets,
  editConsolidationMemory,
  editConsolidationPlaybook,
  hasConsolidationCustomEdits,
  setAllConsolidationItemsSelected,
  summarizeConsolidationSelection,
  toggleConsolidationMemory,
  toggleConsolidationMemoryPinned,
  toggleConsolidationPlaybook,
} from "./unification.logic.ts";

export interface NitroConsolidationReviewScreenProps {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly swarmTitle?: string | null;
  readonly proposal?: AgySwarmConsolidationProposal | null;
  readonly proposalId?: string | null;
  readonly needsYouItemId?: string | null;
  readonly onClose?: () => void;
  readonly onApplied?: (result: AgySwarmApplyLearningsResult) => void;
  readonly onDismissed?: () => void;
  readonly onNeedsYouResolved?: (result: AgyNeedsYouResolveResult) => void;
}

export function NitroConsolidationReviewScreen(props: NitroConsolidationReviewScreenProps) {
  const theme = useTheme();
  const m = useMessages();
  const distillCmd = useSwarmDistillLearnings(props.environmentId);
  const applyCmd = useSwarmApplyLearnings(props.environmentId);
  const resolveNeedsYouCmd = useResolveNeedsYou(props.environmentId);

  const [proposal, setProposal] = useState<AgySwarmConsolidationProposal | null>(
    props.proposal ?? null,
  );
  const [targets, setTargets] = useState<AgySwarmConsolidationTarget[]>(() =>
    props.proposal ? cloneConsolidationTargets(props.proposal.targets) : [],
  );
  const [resolvedNeedsYouId, setResolvedNeedsYouId] = useState<string | null>(
    props.needsYouItemId ?? null,
  );
  const [loading, setLoading] = useState(false);
  const [submitting, setSubmitting] = useState<"apply" | "dismiss" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [editVersion, setEditVersion] = useState(0);

  const loadProposal = async (forceRegenerate: boolean) => {
    if (!distillCmd.allowed) {
      setError(m(msg("You do not have permission to distill learnings for this swarm.")));
      return;
    }
    setLoading(true);
    setError(null);
    const result = await distillCmd.run({
      threadId: props.threadId,
      ...(props.proposalId && !forceRegenerate ? { proposalId: props.proposalId } : {}),
      ...(forceRegenerate ? { forceRegenerate: true } : {}),
    });
    setLoading(false);
    if (result._tag !== "Success") {
      setError(
        extractAgyCommandError(result) ?? m(msg("Could not distill swarm learnings right now.")),
      );
      return;
    }
    setProposal(result.value.proposal);
    setTargets(cloneConsolidationTargets(result.value.proposal.targets));
    setResolvedNeedsYouId(
      result.value.needsYouItemId ?? (forceRegenerate ? null : resolvedNeedsYouId),
    );
    setEditVersion((v) => v + 1);
  };

  useEffect(() => {
    if (props.proposal) return;
    let cancelled = false;
    void Promise.resolve().then(async () => {
      if (cancelled) return;
      if (!distillCmd.allowed) {
        setError(
          formatMessage(msg("You do not have permission to distill learnings for this swarm.")),
        );
        return;
      }
      setLoading(true);
      setError(null);
      const result = await runAtomCommand(
        appAtomRegistry,
        agySwarmEnvironment.distillLearnings,
        {
          environmentId: props.environmentId,
          input: {
            threadId: props.threadId,
            ...(props.proposalId ? { proposalId: props.proposalId } : {}),
          },
        },
        { reportFailure: false },
      );
      if (cancelled) return;
      setLoading(false);
      if (result._tag !== "Success") {
        setError(
          extractAgyCommandError(result) ??
            formatMessage(msg("Could not distill swarm learnings right now.")),
        );
        return;
      }
      setProposal(result.value.proposal);
      setTargets(cloneConsolidationTargets(result.value.proposal.targets));
      setResolvedNeedsYouId((current) => result.value.needsYouItemId ?? current);
      setEditVersion((v) => v + 1);
    });
    return () => {
      cancelled = true;
    };
  }, [props.environmentId, props.threadId, props.proposalId, props.proposal, distillCmd.allowed]);

  const selection = summarizeConsolidationSelection(targets);
  const hasEdits = hasConsolidationCustomEdits(proposal, targets);
  const applyRoute = chooseConsolidationApplyRoute({
    needsYouItemId: resolvedNeedsYouId,
    hasCustomEdits: hasEdits,
    canApplyLearnings: applyCmd.allowed,
    canResolveNeedsYou: resolveNeedsYouCmd.allowed,
  });
  const isBusy = loading || submitting !== null;
  const canDismissProposal =
    applyCmd.allowed || (resolvedNeedsYouId !== null && resolveNeedsYouCmd.allowed);

  const handleApply = async () => {
    if (!proposal || isBusy || selection.totalSelected === 0 || applyRoute === "none") return;
    setSubmitting("apply");
    setError(null);

    if (applyRoute === "needs_you_resolve" && resolvedNeedsYouId) {
      const resolveInput = buildConsolidationNeedsYouResolveInput({
        itemId: resolvedNeedsYouId,
        proposalId: proposal.id,
        targets,
      });
      const result = await resolveNeedsYouCmd.run(resolveInput);
      setSubmitting(null);
      if (result._tag !== "Success") {
        const err = extractAgyCommandError(result) ?? m(msg("Could not apply learnings."));
        setError(err);
        alert(m(msg("Apply failed")), err);
        return;
      }
      props.onNeedsYouResolved?.(result.value);
      props.onClose?.();
      return;
    }

    const result = await applyCmd.run({
      threadId: props.threadId,
      proposalId: proposal.id,
      targets: buildApplyLearningsSelectionPayload(targets),
    });
    setSubmitting(null);
    if (result._tag !== "Success") {
      const err = extractAgyCommandError(result) ?? m(msg("Could not apply learnings."));
      setError(err);
      alert(m(msg("Apply failed")), err);
      return;
    }
    setProposal(result.value.proposal);
    props.onApplied?.(result.value);
    props.onClose?.();
  };

  const handleDismiss = async () => {
    if (!proposal || isBusy || !canDismissProposal) return;
    const confirmed = await confirmAlert({
      title: m(msg("Dismiss learning proposal?")),
      message: m(msg("No memories or playbooks will be written to participating bots.")),
      confirmTitle: m(msg("Dismiss")),
      destructive: true,
    });
    if (!confirmed) return;

    setSubmitting("dismiss");
    setError(null);

    if (applyCmd.allowed) {
      const result = await applyCmd.run({
        threadId: props.threadId,
        proposalId: proposal.id,
        dismiss: true,
      });
      setSubmitting(null);
      if (result._tag !== "Success") {
        const err = extractAgyCommandError(result) ?? m(msg("Could not dismiss proposal."));
        setError(err);
        alert(m(msg("Dismiss failed")), err);
        return;
      }
      setProposal(result.value.proposal);
      props.onDismissed?.();
      props.onClose?.();
      return;
    }

    if (resolvedNeedsYouId && resolveNeedsYouCmd.allowed) {
      const resolveInput = buildConsolidationNeedsYouResolveInput({
        itemId: resolvedNeedsYouId,
        proposalId: proposal.id,
        targets,
        dismiss: true,
      });
      const result = await resolveNeedsYouCmd.run(resolveInput);
      setSubmitting(null);
      if (result._tag !== "Success") {
        const err = extractAgyCommandError(result) ?? m(msg("Could not dismiss proposal."));
        setError(err);
        alert(m(msg("Dismiss failed")), err);
        return;
      }
      props.onNeedsYouResolved?.(result.value);
      props.onDismissed?.();
      props.onClose?.();
      return;
    }

    setSubmitting(null);
  };

  const subtitle = proposal?.swarmTitle || props.swarmTitle || m(msg("Swarm consolidation"));

  return (
    <View layout={{ flex: 1 }} style={{ background: theme.sheet }}>
      <NavigationBar
        title={{
          text: m(msg("Consolidate learnings")),
          subtitle,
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
        {/* Summary & Bulk Controls */}
        <SwarmCard key="header" gap={10}>
          <SwarmSectionHeader
            title={m(msg("Closed learning loop review"))}
            subtitle={m(
              msg`${{ selected: selection.totalSelected }} of ${{ total: selection.totalItems }} items selected across ${{ bots: selection.targetCount }} bot(s)`,
            )}
            trailing={
              distillCmd.allowed ? (
                <SwarmChip
                  icon="arrow.clockwise"
                  label={loading ? m(msg("Distilling…")) : m(msg("Regenerate"))}
                  disabled={isBusy}
                  onPress={() => void loadProposal(true)}
                />
              ) : null
            }
          />
          {proposal ? (
            <View layout={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
              <SwarmBadge
                label={proposal.status}
                tone={
                  proposal.status === "applied"
                    ? "success"
                    : proposal.status === "dismissed"
                      ? "muted"
                      : "primary"
                }
              />
              <SwarmBadge
                label={m(msg`${{ count: selection.selectedMemories }} memories`)}
                tone="neutral"
              />
              <SwarmBadge
                label={m(msg`${{ count: selection.selectedPlaybooks }} playbooks`)}
                tone="neutral"
              />
              {selection.totalItems > 0 ? (
                <SwarmChip
                  label={
                    selection.totalSelected === selection.totalItems
                      ? m(msg("Deselect all"))
                      : m(msg("Select all"))
                  }
                  disabled={isBusy}
                  onPress={() =>
                    setTargets((current) =>
                      setAllConsolidationItemsSelected(
                        current,
                        selection.totalSelected !== selection.totalItems,
                      ),
                    )
                  }
                />
              ) : null}
            </View>
          ) : null}
        </SwarmCard>

        {error ? (
          <SwarmCard key="error" tone="danger" gap={6}>
            <Text fontSize={13} color={theme.danger} numberOfLines={0}>
              {error}
            </Text>
          </SwarmCard>
        ) : null}

        {loading && proposal === null ? (
          <View
            key="loading"
            layout={{ alignItems: "center", justifyContent: "center", paddingTop: 32, gap: 10 }}
          >
            <ActivityIndicator />
            <Text fontSize={14} color={theme.secondary}>
              {m(msg("Distilling swarm memories and playbooks…"))}
            </Text>
          </View>
        ) : targets.length === 0 ? (
          <SwarmEmptyState
            key="empty"
            icon="brain"
            title={m(msg("No learnings proposed yet"))}
            description={m(
              msg(
                "Only swarms with participating persistent bots produce memory and playbook proposals.",
              ),
            )}
          />
        ) : (
          <View key={`targets-${editVersion}`} layout={{ gap: 14 }}>
            {targets.map((target) => (
              <SwarmCard key={target.botId} gap={12}>
                <SwarmSectionHeader
                  title={target.botName}
                  subtitle={m(
                    msg`${{ memories: target.proposedMemories.length }} memories · ${{ playbooks: target.proposedPlaybooks.length }} playbooks`,
                  )}
                  trailing={<SwarmBadge icon="brain" label={m(msg("Bot"))} tone="primary" />}
                />

                {/* Proposed Memories */}
                {target.proposedMemories.length > 0 ? (
                  <View layout={{ gap: 10 }}>
                    <Text fontSize={12} fontWeight="bold" color={theme.secondary}>
                      {m(msg("Proposed memories"))}
                    </Text>
                    {target.proposedMemories.map((memory) => (
                      <View
                        key={memory.tempId}
                        layout={{
                          paddingLeft: 12,
                          paddingRight: 12,
                          paddingTop: 10,
                          paddingBottom: 10,
                          gap: 8,
                          borderWidth: 1,
                        }}
                        style={{
                          background: memory.selected ? theme.card : theme.subtle,
                          borderColor: memory.selected ? theme.primary : theme.borderSubtle,
                          cornerRadius: 14,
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
                          <Pressable
                            onPress={() =>
                              setTargets((cur) =>
                                toggleConsolidationMemory(cur, target.botId, memory.tempId),
                              )
                            }
                            layout={{
                              flexDirection: "row",
                              alignItems: "center",
                              gap: 8,
                              flex: 1,
                            }}
                          >
                            <Icon
                              name={memory.selected ? "checkmark.circle.fill" : "circle"}
                              size={20}
                              color={memory.selected ? theme.primaryText : theme.iconMuted}
                            />
                            <SwarmBadge label={memory.category} tone="neutral" />
                          </Pressable>

                          <SwarmChip
                            icon={memory.pinned ? "pin" : "pin.slash"}
                            selected={memory.pinned}
                            label={memory.pinned ? m(msg("Pinned")) : m(msg("Pin"))}
                            onPress={() =>
                              setTargets((cur) =>
                                toggleConsolidationMemoryPinned(cur, target.botId, memory.tempId),
                              )
                            }
                          />
                        </View>

                        <SwarmField
                          label={m(msg("Title"))}
                          value={memory.title}
                          onChangeText={(value) =>
                            setTargets((cur) =>
                              editConsolidationMemory(
                                cur,
                                target.botId,
                                memory.tempId,
                                "title",
                                value,
                              ),
                            )
                          }
                        />
                        <SwarmField
                          label={m(msg("Content"))}
                          value={memory.content}
                          multiline
                          minHeight={72}
                          onChangeText={(value) =>
                            setTargets((cur) =>
                              editConsolidationMemory(
                                cur,
                                target.botId,
                                memory.tempId,
                                "content",
                                value,
                              ),
                            )
                          }
                        />
                        {memory.tags.length > 0 ? (
                          <View layout={{ flexDirection: "row", flexWrap: "wrap", gap: 4 }}>
                            {memory.tags.map((tag) => (
                              <SwarmBadge key={tag} icon="tag" label={tag} tone="muted" />
                            ))}
                          </View>
                        ) : null}
                      </View>
                    ))}
                  </View>
                ) : null}

                {/* Proposed Playbooks */}
                {target.proposedPlaybooks.length > 0 ? (
                  <View layout={{ gap: 10 }}>
                    <Text fontSize={12} fontWeight="bold" color={theme.secondary}>
                      {m(msg("Proposed playbooks"))}
                    </Text>
                    {target.proposedPlaybooks.map((playbook) => (
                      <View
                        key={playbook.tempId}
                        layout={{
                          paddingLeft: 12,
                          paddingRight: 12,
                          paddingTop: 10,
                          paddingBottom: 10,
                          gap: 8,
                          borderWidth: 1,
                        }}
                        style={{
                          background: playbook.selected ? theme.card : theme.subtle,
                          borderColor: playbook.selected ? theme.primary : theme.borderSubtle,
                          cornerRadius: 14,
                        }}
                      >
                        <Pressable
                          onPress={() =>
                            setTargets((cur) =>
                              toggleConsolidationPlaybook(cur, target.botId, playbook.tempId),
                            )
                          }
                          layout={{ flexDirection: "row", alignItems: "center", gap: 8 }}
                        >
                          <Icon
                            name={playbook.selected ? "checkmark.circle.fill" : "circle"}
                            size={20}
                            color={playbook.selected ? theme.primaryText : theme.iconMuted}
                          />
                          <SwarmBadge icon="doc.text" label={playbook.slug} tone="primary" />
                        </Pressable>

                        {playbook.description ? (
                          <Text fontSize={12} color={theme.secondary} numberOfLines={0}>
                            {playbook.description}
                          </Text>
                        ) : null}

                        <SwarmField
                          label={m(msg("Playbook title"))}
                          value={playbook.title}
                          onChangeText={(value) =>
                            setTargets((cur) =>
                              editConsolidationPlaybook(
                                cur,
                                target.botId,
                                playbook.tempId,
                                "title",
                                value,
                              ),
                            )
                          }
                        />
                        <SwarmField
                          label={m(msg("Playbook steps"))}
                          value={playbook.content}
                          multiline
                          minHeight={84}
                          onChangeText={(value) =>
                            setTargets((cur) =>
                              editConsolidationPlaybook(
                                cur,
                                target.botId,
                                playbook.tempId,
                                "content",
                                value,
                              ),
                            )
                          }
                        />
                      </View>
                    ))}
                  </View>
                ) : null}

                {target.artifactPaths.length > 0 ? (
                  <View layout={{ gap: 4 }}>
                    <Text fontSize={11} fontWeight="semibold" color={theme.muted}>
                      {m(msg("Referenced artifacts"))}
                    </Text>
                    {target.artifactPaths.map((path) => (
                      <Text key={path} fontSize={11} color={theme.primaryText} numberOfLines={1}>
                        {path}
                      </Text>
                    ))}
                  </View>
                ) : null}
              </SwarmCard>
            ))}
          </View>
        )}

        {/* Footer Actions */}
        {proposal ? (
          <View key="actions" layout={{ gap: 10 }}>
            {applyRoute === "none" && hasEdits && !applyCmd.allowed ? (
              <Text fontSize={12} color={theme.secondary} numberOfLines={0}>
                {m(msg("Applying custom edits requires swarm apply learnings permission."))}
              </Text>
            ) : null}
            <Button
              label={
                submitting === "apply"
                  ? m(msg("Applying learnings…"))
                  : m(msg`Apply selected (${{ count: selection.totalSelected }})`)
              }
              tone="primary"
              icon="checkmark.circle"
              fullWidth
              disabled={isBusy || selection.totalSelected === 0 || applyRoute === "none"}
              onPress={() => void handleApply()}
            />
            <Button
              label={submitting === "dismiss" ? m(msg("Dismissing…")) : m(msg("Dismiss proposal"))}
              tone="secondary"
              fullWidth
              disabled={isBusy || !canDismissProposal}
              onPress={() => void handleDismiss()}
            />
          </View>
        ) : null}
      </ScrollPage>
    </View>
  );
}
