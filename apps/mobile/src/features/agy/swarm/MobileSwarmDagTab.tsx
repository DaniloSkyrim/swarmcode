// Fork: mobile-ergonomic topological Task DAG tab with dependency chips, conflict badges,
// real progress %, and 1-click task mutations via agySwarmEnvironment.mutateDag.
import { useAtomValue } from "@effect/atom-react";
import {
  computeDagLayout,
  computeSwarmProgress,
  type AgySwarmDagLayoutNode,
} from "@t3tools/client-runtime/agy/selectors";
import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import {
  AGY_SWARM_TASK_NODE_STATUSES,
  type AgySwarmDagMutation,
  type AgySwarmSnapshot,
  type AgySwarmTaskNode,
  type AgySwarmTaskNodeStatus,
} from "@t3tools/contracts";
import * as Haptics from "expo-haptics";
import { msg, T, useGT, useMessages, Var, type Msg } from "gt-react-native";
import { useState } from "react";
import { Modal, Pressable, ScrollView, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { AppBar } from "../../../components/ui/AppBar";
import { SymbolView } from "../../../components/ui/AppSymbol";
import { AppText as Text, AppTextInput as TextInput } from "../../../components/ui/AppText";
import { Button } from "../../../components/ui/Button";
import { Chip } from "../../../components/ui/Chip";
import * as Dialog from "../../../components/ui/Dialog";
import { KeyboardSheetBody } from "../../../components/ui/KeyboardSheetBody";
import { ScreenContent } from "../../../components/ui/ScreenContent";
import { cn } from "../../../lib/cn";
import { agySwarmEnvironment } from "../../../state/agySwarm";
import { useAtomCommand } from "../../../state/use-atom-command";
import type { SwarmScreenTarget } from "./MobileSwarmSummaryWidgets";

const TASK_STATUS_LABELS = {
  pending: msg({ context: "swarm task status" })`Pending`,
  ready: msg({ context: "swarm task status" })`Ready`,
  in_progress: msg({ context: "swarm task status" })`In progress`,
  blocked: msg({ context: "swarm task status" })`Blocked`,
  review: msg({ context: "swarm task status" })`Review`,
  done: msg({ context: "swarm task status" })`Done`,
  failed: msg({ context: "swarm task status" })`Failed`,
  cancelled: msg({ context: "swarm task status" })`Cancelled`,
} as const satisfies Record<AgySwarmTaskNodeStatus, string | Msg>;

function taskStatusBadgeClass(status: AgySwarmTaskNodeStatus): {
  readonly bg: string;
  readonly text: string;
} {
  switch (status) {
    case "done":
      return {
        bg: "bg-adaptive-emerald-500-a12-a16",
        text: "text-adaptive-emerald-700-300",
      };
    case "in_progress":
    case "review":
      return {
        bg: "bg-primary/15",
        text: "text-primary",
      };
    case "blocked":
      return {
        bg: "bg-warning",
        text: "text-warning-foreground",
      };
    case "failed":
      return {
        bg: "bg-danger",
        text: "text-danger-foreground",
      };
    case "ready":
    case "pending":
    case "cancelled":
      return {
        bg: "bg-screen",
        text: "text-foreground-muted",
      };
  }
}

function parseOwnedPathList(raw: string): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const part of raw.split(/[,\n]/u)) {
    const trimmed = part.trim();
    if (!trimmed || seen.has(trimmed)) continue;
    seen.add(trimmed);
    out.push(trimmed);
  }
  return out;
}

function slugifyTaskId(raw: string): string {
  const slug = raw
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/gu, "-")
    .replace(/^-+|-+$/gu, "")
    .slice(0, 32);
  return slug || "task-1";
}

export interface MobileSwarmDagTabProps {
  readonly target: SwarmScreenTarget;
  readonly swarm: AgySwarmSnapshot;
}

export function MobileSwarmDagTab(props: MobileSwarmDagTabProps) {
  const gt = useGT();
  const resolve = useMessages();
  const insets = useSafeAreaInsets();
  const canMutateDag = useAtomValue(
    agySwarmEnvironment.mutateDag.permissionAtom(props.target.environmentId),
  );
  const mutateDag = useAtomCommand(agySwarmEnvironment.mutateDag, {
    label: "mutate swarm task DAG",
    reportFailure: false,
  });

  const [busyNodeId, setBusyNodeId] = useState<string | null>(null);
  const [addModalOpen, setAddModalOpen] = useState(false);
  const [statusModalNode, setStatusModalNode] = useState<AgySwarmTaskNode | null>(null);
  const [statusDraft, setStatusDraft] = useState<AgySwarmTaskNodeStatus>("in_progress");
  const [statusNote, setStatusNote] = useState("");
  const [reassignNode, setReassignNode] = useState<AgySwarmTaskNode | null>(null);

  const [newTaskId, setNewTaskId] = useState("");
  const [newTaskTitle, setNewTaskTitle] = useState("");
  const [newTaskDescription, setNewTaskDescription] = useState("");
  const [newTaskStage, setNewTaskStage] = useState("");
  const [newTaskOwner, setNewTaskOwner] = useState<string | null>(null);
  const [newTaskDependsOn, setNewTaskDependsOn] = useState<ReadonlyArray<string>>([]);
  const [newTaskOwns, setNewTaskOwns] = useState("");
  const [submitting, setSubmitting] = useState(false);

  const dag = props.swarm.plan?.dag ?? null;
  const layout = computeDagLayout(dag ?? { nodes: [], ownershipConflicts: [], progressPercent: 0 });
  const progress = computeSwarmProgress(props.swarm);
  const nodeById = new Map<string, AgySwarmTaskNode>(
    (dag?.nodes ?? []).map((node) => [node.id, node]),
  );
  const liveMembers = props.swarm.members.filter((member) => member.state !== "killed");

  const runMutation = async (mutation: AgySwarmDagMutation, key: string): Promise<boolean> => {
    if (!canMutateDag || busyNodeId !== null || submitting) return false;
    setBusyNodeId(key);
    setSubmitting(true);
    const result = await mutateDag({
      environmentId: props.target.environmentId,
      input: {
        threadId: props.target.threadId,
        mutation,
      },
    });
    setBusyNodeId(null);
    setSubmitting(false);
    if (result._tag === "Failure") {
      if (isAtomCommandInterrupted(result)) return false;
      Dialog.alert(
        gt`Couldn't update task DAG`,
        thrownErrorMessage(squashAtomCommandFailure(result), resolve) ?? gt`Try again.`,
      );
      return false;
    }
    void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
    return true;
  };

  const openAddModal = () => {
    setNewTaskId("");
    setNewTaskTitle("");
    setNewTaskDescription("");
    setNewTaskStage("");
    setNewTaskOwner(null);
    setNewTaskDependsOn([]);
    setNewTaskOwns("");
    setAddModalOpen(true);
  };

  const handleAddTask = async () => {
    const trimmedTitle = newTaskTitle.trim();
    if (!trimmedTitle) return;
    const resolvedId = newTaskId.trim() || slugifyTaskId(trimmedTitle);
    const owns = parseOwnedPathList(newTaskOwns);
    const ok = await runMutation(
      {
        kind: "upsert_node",
        node: {
          id: resolvedId,
          title: trimmedTitle,
          ...(newTaskDescription.trim() ? { description: newTaskDescription.trim() } : {}),
          ...(newTaskStage.trim() ? { stage: newTaskStage.trim() } : {}),
          owner: newTaskOwner,
          dependsOn: [...newTaskDependsOn],
          owns,
        },
      },
      `add:${resolvedId}`,
    );
    if (ok) {
      setAddModalOpen(false);
    }
  };

  const openStatusModal = (node: AgySwarmTaskNode) => {
    setStatusModalNode(node);
    setStatusDraft(node.status);
    setStatusNote(node.blockedReason ?? node.verificationEvidence ?? "");
  };

  const handleApplyStatus = async () => {
    if (statusModalNode === null) return;
    const trimmedNote = statusNote.trim();
    const ok = await runMutation(
      {
        kind: "update_status",
        nodeId: statusModalNode.id,
        status: statusDraft,
        ...(statusDraft === "blocked"
          ? { blockedReason: trimmedNote || null }
          : statusDraft === "done" || statusDraft === "review"
            ? { verificationEvidence: trimmedNote || null }
            : {}),
      },
      statusModalNode.id,
    );
    if (ok) {
      setStatusModalNode(null);
    }
  };

  const handleUnblock = (node: AgySwarmTaskNode) => {
    void runMutation({ kind: "unblock", nodeId: node.id }, node.id);
  };

  const handleReassign = async (owner: string | null) => {
    if (reassignNode === null) return;
    const ok = await runMutation(
      {
        kind: "reassign",
        nodeId: reassignNode.id,
        owner,
      },
      reassignNode.id,
    );
    if (ok) {
      setReassignNode(null);
    }
  };

  const confirmRemove = (node: AgySwarmTaskNode) => {
    Dialog.confirm({
      title: gt`Remove task "${{ title: node.title }}"?`,
      message: gt`Removes task #${{ id: node.id }} from the swarm DAG and clears references to it.`,
      confirmText: gt`Remove`,
      destructive: true,
      onConfirm: () => {
        void runMutation({ kind: "remove_node", nodeId: node.id }, node.id);
      },
    });
  };

  const toggleDependency = (depId: string) => {
    setNewTaskDependsOn((current) =>
      current.includes(depId) ? current.filter((id) => id !== depId) : [...current, depId],
    );
  };

  const renderTaskCard = (layoutNode: AgySwarmDagLayoutNode) => {
    const { node } = layoutNode;
    const badge = taskStatusBadgeClass(node.status);
    const nodeBusy = busyNodeId === node.id;

    return (
      <View
        key={node.id}
        testID={`dag-task-card-${node.id}`}
        className={cn(
          "gap-2 rounded-2xl border px-3.5 py-3",
          layoutNode.hasConflict || layoutNode.inCycle
            ? "border-warning-foreground/50 bg-subtle"
            : "border-border bg-subtle/70",
        )}
      >
        <View className="flex-row items-start justify-between gap-2">
          <View className="min-w-0 flex-1 gap-0.5">
            <View className="flex-row flex-wrap items-center gap-1.5">
              <Text className="font-mono text-[11px] text-foreground-muted">#{node.id}</Text>
              {node.stage ? (
                <View className="rounded-md bg-screen px-1.5 py-0.5">
                  <Text className="font-mono text-[10px] text-foreground-muted">{node.stage}</Text>
                </View>
              ) : null}
              {layoutNode.isCriticalPath ? (
                <View className="rounded-md bg-primary/15 px-1.5 py-0.5">
                  <Text className="text-[10px] font-t3-medium text-primary">
                    <T>Critical path</T>
                  </Text>
                </View>
              ) : null}
              {layoutNode.hasConflict ? (
                <View
                  testID={`dag-conflict-badge-${node.id}`}
                  className="flex-row items-center gap-1 rounded-md bg-warning px-1.5 py-0.5"
                >
                  <SymbolView
                    name="exclamationmark.triangle"
                    size={10}
                    tintColorClassName="accent-warning-foreground"
                  />
                  <Text className="text-[10px] font-t3-medium text-warning-foreground">
                    <T>Ownership conflict</T>
                  </Text>
                </View>
              ) : layoutNode.hasWorktreeOverlap ? (
                <View className="rounded-md bg-screen px-1.5 py-0.5">
                  <Text className="text-[10px] font-t3-medium text-foreground-muted">
                    <T>Worktree overlap</T>
                  </Text>
                </View>
              ) : null}
              {layoutNode.inCycle ? (
                <View className="rounded-md bg-danger px-1.5 py-0.5">
                  <Text className="text-[10px] font-t3-medium text-danger-foreground">
                    <T>Cycle</T>
                  </Text>
                </View>
              ) : null}
            </View>
            <Text className="text-sm font-t3-bold text-foreground">{node.title}</Text>
          </View>
          <View className={cn("shrink-0 rounded-md px-2 py-0.5", badge.bg)}>
            <Text className={cn("text-[11px] font-t3-medium", badge.text)}>
              {resolve(TASK_STATUS_LABELS[node.status])}
            </Text>
          </View>
        </View>

        {node.description ? (
          <Text className="text-xs text-foreground-muted">{node.description}</Text>
        ) : null}

        <View className="flex-row flex-wrap items-center gap-x-3 gap-y-1">
          <View className="flex-row items-center gap-1">
            <SymbolView
              name="person.crop.circle"
              size={12}
              tintColorClassName="accent-foreground-muted"
            />
            <Text className="font-mono text-xs text-foreground-muted">
              {node.owner ? `@${node.owner}` : gt`Unassigned`}
            </Text>
          </View>
          {node.worktreeBranch ? (
            <View className="flex-row items-center gap-1">
              <SymbolView
                name="arrow.branch"
                size={11}
                tintColorClassName="accent-foreground-muted"
              />
              <Text numberOfLines={1} className="font-mono text-xs text-foreground-muted">
                {node.worktreeBranch}
              </Text>
            </View>
          ) : null}
        </View>

        {node.dependsOn.length > 0 ? (
          <View className="flex-row flex-wrap items-center gap-1.5">
            <Text className="text-[11px] font-t3-medium text-foreground-muted">
              <T>Depends on:</T>
            </Text>
            {node.dependsOn.map((depId) => {
              const dep = nodeById.get(depId);
              const depDone = dep?.status === "done";
              return (
                <View
                  key={depId}
                  className={cn(
                    "flex-row items-center gap-1 rounded-md px-1.5 py-0.5",
                    depDone ? "bg-adaptive-emerald-500-a12-a16" : "bg-screen",
                  )}
                >
                  <Text
                    className={cn(
                      "font-mono text-[11px]",
                      depDone ? "text-adaptive-emerald-700-300" : "text-foreground-muted",
                    )}
                  >
                    #{depId}
                  </Text>
                </View>
              );
            })}
          </View>
        ) : null}

        {node.owns.length > 0 ? (
          <View className="flex-row flex-wrap items-center gap-1.5">
            <SymbolView name="folder" size={11} tintColorClassName="accent-foreground-muted" />
            {node.owns.map((ownedPath) => (
              <View key={ownedPath} className="rounded-md bg-screen px-1.5 py-0.5">
                <Text className="font-mono text-[11px] text-foreground-muted">{ownedPath}</Text>
              </View>
            ))}
          </View>
        ) : null}

        {node.blockedReason ? (
          <View className="rounded-xl bg-warning/60 px-2.5 py-1.5">
            <Text className="text-xs text-warning-foreground">{node.blockedReason}</Text>
          </View>
        ) : null}

        {node.verificationEvidence ? (
          <Text className="text-xs text-adaptive-emerald-700-300">
            <T>
              Verified: <Var>{node.verificationEvidence}</Var>
            </T>
          </Text>
        ) : null}

        {canMutateDag ? (
          <View className="flex-row flex-wrap items-center gap-1.5 pt-1">
            {node.status === "blocked" ? (
              <Chip
                size="small"
                icon="play"
                label={gt`Unblock`}
                disabled={nodeBusy}
                onPress={() => handleUnblock(node)}
              />
            ) : null}
            <Chip
              size="small"
              icon="checkmark.circle"
              label={gt`Status`}
              disabled={nodeBusy}
              onPress={() => openStatusModal(node)}
            />
            <Chip
              size="small"
              icon="person.crop.circle"
              label={gt`Reassign`}
              disabled={nodeBusy}
              onPress={() => setReassignNode(node)}
            />
            <Chip
              size="small"
              icon="trash"
              label={gt`Remove`}
              disabled={nodeBusy}
              onPress={() => confirmRemove(node)}
            />
          </View>
        ) : null}
      </View>
    );
  };

  return (
    <ScrollView
      testID="mobile-swarm-dag-tab"
      nestedScrollEnabled
      className="flex-1"
      contentInsetAdjustmentBehavior="automatic"
      contentContainerClassName="gap-3.5 px-5 pt-2"
      contentContainerStyle={{ paddingBottom: Math.max(insets.bottom, 16) + 12 }}
    >
      <View className="gap-2 rounded-2xl border border-border bg-subtle/70 px-4 py-3">
        <View className="flex-row items-center justify-between gap-2">
          <View className="flex-row items-center gap-1.5">
            <Text className="text-xs font-t3-bold text-foreground">
              <T>Task DAG</T>
            </Text>
            <Text className="font-mono text-xs tabular-nums text-foreground-muted">
              {progress.percent}%
            </Text>
          </View>
          {canMutateDag ? (
            <Chip size="small" icon="plus" label={gt`Add task`} onPress={openAddModal} />
          ) : null}
        </View>
        <View className="h-1.5 overflow-hidden rounded-full bg-screen">
          <View
            className="h-full rounded-full bg-adaptive-emerald-600-400"
            style={{ width: `${Math.min(100, Math.max(0, progress.percent))}%` }}
          />
        </View>
        <Text className="text-xs text-foreground-muted tabular-nums">
          <T>
            <Var>{progress.doneNodes}</Var>/<Var>{progress.activeNodes}</Var> done ·{" "}
            <Var>{layout.nodes.length}</Var> tasks across <Var>{layout.layers.length}</Var> waves
          </T>
        </Text>
      </View>

      {layout.hasCycle ? (
        <View
          testID="dag-cycle-warning"
          className="flex-row items-start gap-2 rounded-2xl border border-danger/50 bg-danger/15 px-3.5 py-2.5"
        >
          <SymbolView
            name="exclamationmark.triangle"
            size={15}
            tintColorClassName="accent-danger-foreground"
          />
          <Text className="min-w-0 flex-1 text-xs text-danger-foreground">
            <T>
              Dependency cycle detected involving:{" "}
              <Var>{layout.cycleNodeIds.map((id) => `#${id}`).join(", ")}</Var>
            </T>
          </Text>
        </View>
      ) : null}

      {dag !== null && dag.ownershipConflicts.length > 0 ? (
        <View
          testID="dag-conflicts-banner"
          className="gap-1.5 rounded-2xl border border-warning-foreground/40 bg-warning/50 px-3.5 py-2.5"
        >
          <View className="flex-row items-center gap-1.5">
            <SymbolView
              name="exclamationmark.triangle"
              size={14}
              tintColorClassName="accent-warning-foreground"
            />
            <Text className="text-xs font-t3-bold text-warning-foreground">
              <T>
                Ownership overlaps (<Var>{dag.ownershipConflicts.length}</Var>)
              </T>
            </Text>
          </View>
          {dag.ownershipConflicts.map((conflict) => (
            <Text
              key={`${conflict.pathA}:${conflict.pathB}:${conflict.taskIds.join(",")}`}
              className="text-xs text-warning-foreground"
            >
              • {conflict.pathA} ↔ {conflict.pathB} (
              {conflict.owners.map((o) => `@${o}`).join(", ")})
              {conflict.resolvedByWorktree ? ` (${gt`isolated in worktrees`})` : ""}
            </Text>
          ))}
        </View>
      ) : null}

      {layout.layers.length === 0 ? (
        <View className="items-center gap-3 rounded-2xl border border-border bg-subtle/60 px-4 py-6">
          <SymbolView name="flowchart" size={24} tintColorClassName="accent-foreground-muted" />
          <Text className="text-center text-sm font-t3-medium text-foreground">
            <T>No task DAG defined yet</T>
          </Text>
          <Text className="text-center text-xs text-foreground-muted">
            <T>
              Tasks with dependencies, file ownership, and real progress appear here once planned.
            </T>
          </Text>
          {canMutateDag ? (
            <Button
              tone="primary"
              size="compact"
              icon="plus"
              label={gt`Add task`}
              onPress={openAddModal}
            />
          ) : null}
        </View>
      ) : (
        layout.layers.map((layer) => {
          const rankNumber = (layer[0]?.rank ?? 0) + 1;
          return (
            <View key={`rank-${rankNumber}`} className="gap-2">
              <View className="flex-row items-center justify-between px-1">
                <Text className="text-xs font-t3-bold text-foreground-muted">
                  <T>
                    Wave <Var>{rankNumber}</Var>
                  </T>
                </Text>
                <Text className="font-mono text-xs tabular-nums text-foreground-muted">
                  {layer.length}
                </Text>
              </View>
              {layer.map(renderTaskCard)}
            </View>
          );
        })
      )}

      <Modal
        visible={addModalOpen}
        animationType="slide"
        presentationStyle="pageSheet"
        onRequestClose={() => setAddModalOpen(false)}
      >
        <View collapsable={false} className="flex-1 bg-sheet">
          <AppBar title={gt`Add DAG task`} onClose={() => setAddModalOpen(false)} />
          <ScreenContent>
            <KeyboardSheetBody>
              <ScrollView
                nestedScrollEnabled
                keyboardShouldPersistTaps="handled"
                className="flex-1"
                contentContainerClassName="gap-3.5 pb-6"
              >
                <View className="gap-1.5">
                  <Text className="text-xs font-t3-medium text-foreground-muted">
                    <T>Task title</T>
                  </Text>
                  <TextInput
                    value={newTaskTitle}
                    editable={!submitting}
                    placeholder={gt`e.g. Implement OAuth token refresh`}
                    accessibilityLabel={gt`Task title`}
                    onChangeText={setNewTaskTitle}
                  />
                </View>
                <View className="gap-1.5">
                  <Text className="text-xs font-t3-medium text-foreground-muted">
                    <T>Task ID (optional)</T>
                  </Text>
                  <TextInput
                    autoCapitalize="none"
                    autoCorrect={false}
                    value={newTaskId}
                    editable={!submitting}
                    placeholder={gt`Auto-generated from title`}
                    accessibilityLabel={gt`Task ID`}
                    onChangeText={setNewTaskId}
                  />
                </View>
                <View className="gap-1.5">
                  <Text className="text-xs font-t3-medium text-foreground-muted">
                    <T>Description (optional)</T>
                  </Text>
                  <TextInput
                    multiline
                    value={newTaskDescription}
                    editable={!submitting}
                    placeholder={gt`Scope and acceptance criteria`}
                    accessibilityLabel={gt`Task description`}
                    onChangeText={setNewTaskDescription}
                    className="min-h-20"
                  />
                </View>
                <View className="gap-1.5">
                  <Text className="text-xs font-t3-medium text-foreground-muted">
                    <T>Stage (optional)</T>
                  </Text>
                  <TextInput
                    autoCapitalize="none"
                    autoCorrect={false}
                    value={newTaskStage}
                    editable={!submitting}
                    placeholder={gt`e.g. implement, verify`}
                    accessibilityLabel={gt`Task stage`}
                    onChangeText={setNewTaskStage}
                  />
                </View>
                <View className="gap-1.5">
                  <Text className="text-xs font-t3-medium text-foreground-muted">
                    <T>Owner</T>
                  </Text>
                  <View className="flex-row flex-wrap gap-1.5">
                    <Chip
                      size="small"
                      label={gt`Unassigned`}
                      selected={newTaskOwner === null}
                      onPress={() => setNewTaskOwner(null)}
                    />
                    {liveMembers.map((member) => (
                      <Chip
                        key={member.name}
                        size="small"
                        label={`@${member.name}`}
                        selected={newTaskOwner === member.name}
                        onPress={() => setNewTaskOwner(member.name)}
                      />
                    ))}
                  </View>
                </View>
                {(dag?.nodes.length ?? 0) > 0 ? (
                  <View className="gap-1.5">
                    <Text className="text-xs font-t3-medium text-foreground-muted">
                      <T>Depends on</T>
                    </Text>
                    <View className="flex-row flex-wrap gap-1.5">
                      {(dag?.nodes ?? []).map((existing) => (
                        <Chip
                          key={existing.id}
                          size="small"
                          label={`#${existing.id}`}
                          selected={newTaskDependsOn.includes(existing.id)}
                          onPress={() => toggleDependency(existing.id)}
                        />
                      ))}
                    </View>
                  </View>
                ) : null}
                <View className="gap-1.5">
                  <Text className="text-xs font-t3-medium text-foreground-muted">
                    <T>Owned paths (optional)</T>
                  </Text>
                  <TextInput
                    autoCapitalize="none"
                    autoCorrect={false}
                    value={newTaskOwns}
                    editable={!submitting}
                    placeholder={gt`apps/mobile/src/features/agy/`}
                    accessibilityLabel={gt`Owned paths`}
                    onChangeText={setNewTaskOwns}
                  />
                </View>
                <View className="flex-row items-center justify-end gap-2 pt-2">
                  <Button
                    tone="secondary"
                    size="compact"
                    label={gt`Cancel`}
                    disabled={submitting}
                    onPress={() => setAddModalOpen(false)}
                  />
                  <Button
                    tone="primary"
                    size="compact"
                    label={submitting ? gt`Adding…` : gt`Add task`}
                    loading={submitting}
                    disabled={submitting || newTaskTitle.trim().length === 0}
                    onPress={() => void handleAddTask()}
                  />
                </View>
              </ScrollView>
            </KeyboardSheetBody>
          </ScreenContent>
        </View>
      </Modal>

      <Modal
        visible={statusModalNode !== null}
        animationType="slide"
        presentationStyle="pageSheet"
        onRequestClose={() => setStatusModalNode(null)}
      >
        <View collapsable={false} className="flex-1 bg-sheet">
          <AppBar
            title={gt`Update task status`}
            subtitle={
              statusModalNode ? `#${statusModalNode.id} · ${statusModalNode.title}` : undefined
            }
            onClose={() => setStatusModalNode(null)}
          />
          <ScreenContent>
            <KeyboardSheetBody>
              <ScrollView
                nestedScrollEnabled
                keyboardShouldPersistTaps="handled"
                className="flex-1"
                contentContainerClassName="gap-3.5 pb-6"
              >
                <View className="flex-row flex-wrap gap-2">
                  {AGY_SWARM_TASK_NODE_STATUSES.map((status) => (
                    <Chip
                      key={status}
                      size="small"
                      label={resolve(TASK_STATUS_LABELS[status])}
                      selected={statusDraft === status}
                      disabled={submitting}
                      onPress={() => setStatusDraft(status)}
                    />
                  ))}
                </View>
                {statusDraft === "blocked" || statusDraft === "done" || statusDraft === "review" ? (
                  <View className="gap-1.5">
                    <Text className="text-xs font-t3-medium text-foreground-muted">
                      {statusDraft === "blocked" ? (
                        <T>Blocked reason (optional)</T>
                      ) : (
                        <T>Verification evidence (optional)</T>
                      )}
                    </Text>
                    <TextInput
                      multiline
                      value={statusNote}
                      editable={!submitting}
                      placeholder={
                        statusDraft === "blocked"
                          ? gt`What is blocking this task?`
                          : gt`Tests run, commit hash, or proof`
                      }
                      accessibilityLabel={gt`Task status note`}
                      onChangeText={setStatusNote}
                      className="min-h-20"
                    />
                  </View>
                ) : null}
                <View className="flex-row items-center justify-end gap-2 pt-2">
                  <Button
                    tone="secondary"
                    size="compact"
                    label={gt`Cancel`}
                    disabled={submitting}
                    onPress={() => setStatusModalNode(null)}
                  />
                  <Button
                    tone="primary"
                    size="compact"
                    label={submitting ? gt`Updating…` : gt`Save status`}
                    loading={submitting}
                    disabled={submitting}
                    onPress={() => void handleApplyStatus()}
                  />
                </View>
              </ScrollView>
            </KeyboardSheetBody>
          </ScreenContent>
        </View>
      </Modal>

      <Modal
        visible={reassignNode !== null}
        animationType="slide"
        presentationStyle="pageSheet"
        onRequestClose={() => setReassignNode(null)}
      >
        <View collapsable={false} className="flex-1 bg-sheet">
          <AppBar
            title={gt`Reassign task`}
            subtitle={reassignNode ? `#${reassignNode.id} · ${reassignNode.title}` : undefined}
            onClose={() => setReassignNode(null)}
          />
          <ScreenContent>
            <ScrollView
              nestedScrollEnabled
              className="flex-1"
              contentContainerClassName="gap-2 px-5 pt-3"
              contentContainerStyle={{ paddingBottom: Math.max(insets.bottom, 20) + 12 }}
            >
              <Pressable
                accessibilityRole="button"
                disabled={submitting}
                onPress={() => void handleReassign(null)}
                className={cn(
                  "flex-row items-center justify-between rounded-2xl border px-4 py-3 active:opacity-75",
                  reassignNode?.owner === null
                    ? "border-primary bg-primary/10"
                    : "border-border bg-subtle/70",
                )}
              >
                <Text className="text-sm font-t3-medium text-foreground">
                  <T>Unassigned</T>
                </Text>
                {reassignNode?.owner === null ? (
                  <SymbolView name="checkmark" size={14} tintColorClassName="accent-primary" />
                ) : null}
              </Pressable>
              {liveMembers.map((member) => {
                const selected = reassignNode?.owner === member.name;
                return (
                  <Pressable
                    key={member.name}
                    accessibilityRole="button"
                    disabled={submitting}
                    onPress={() => void handleReassign(member.name)}
                    className={cn(
                      "flex-row items-center justify-between rounded-2xl border px-4 py-3 active:opacity-75",
                      selected ? "border-primary bg-primary/10" : "border-border bg-subtle/70",
                    )}
                  >
                    <View className="min-w-0 flex-1">
                      <Text className="text-sm font-t3-bold text-foreground">@{member.name}</Text>
                      {member.model ? (
                        <Text numberOfLines={1} className="font-mono text-xs text-foreground-muted">
                          {member.model}
                        </Text>
                      ) : null}
                    </View>
                    {selected ? (
                      <SymbolView name="checkmark" size={14} tintColorClassName="accent-primary" />
                    ) : null}
                  </Pressable>
                );
              })}
            </ScrollView>
          </ScreenContent>
        </View>
      </Modal>
    </ScrollView>
  );
}
