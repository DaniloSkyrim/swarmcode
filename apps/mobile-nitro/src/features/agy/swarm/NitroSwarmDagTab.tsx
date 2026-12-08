// Fork: Swarm v2 interactive topological Task DAG tab grouped by rank/layer with dependency
// chips, ownership conflict warnings, and real mutations via useSwarmMutateDag.
import {
  AGY_SWARM_TASK_NODE_STATUSES,
  type AgySwarmDagMutation,
  type AgySwarmSnapshot,
  type AgySwarmTaskNode,
  type AgySwarmTaskNodeStatus,
  type EnvironmentId,
  type ThreadId,
} from "@t3tools/contracts";
import { msg } from "gt-i18n";
import { useState } from "react";
import { Text, View } from "nitro-ui-renderer";

import { useMessages } from "../../../i18n/messages.ts";
import {
  useAgySwarmDagLayout,
  useAgySwarmPermissions,
  useAgySwarmProgress,
  useSwarmMutateDag,
} from "../../../state/agySwarm.ts";
import { Button } from "../../../ui/Button.tsx";
import { useTheme } from "../../../ui/theme.ts";
import { alert, confirmAlert } from "../../../ui/uikit.ts";
import {
  SwarmBadge,
  SwarmCard,
  SwarmChip,
  SwarmEmptyState,
  SwarmField,
  SwarmProgressBar,
  SwarmSectionHeader,
  type SwarmTone,
} from "./NitroSwarmPrimitives.tsx";
import {
  extractSwarmCommandError,
  groupDagLayers,
  parseOwnedPaths,
  resolveTaskDependencies,
  slugifyTaskId,
} from "./swarm.logic.ts";

export interface NitroSwarmDagTabProps {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly swarm: AgySwarmSnapshot;
}

function statusTone(status: AgySwarmTaskNodeStatus): SwarmTone {
  switch (status) {
    case "done":
      return "success";
    case "in_progress":
    case "review":
      return "primary";
    case "blocked":
      return "warning";
    case "failed":
      return "danger";
    case "pending":
    case "ready":
    case "cancelled":
      return "muted";
  }
}

export function NitroSwarmDagTab(props: NitroSwarmDagTabProps) {
  const theme = useTheme();
  const m = useMessages();
  const permissions = useAgySwarmPermissions(props.environmentId);
  const mutateDag = useSwarmMutateDag(props.environmentId);
  const dagLayout = useAgySwarmDagLayout(props.swarm);
  const progress = useAgySwarmProgress(props.swarm);

  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [addFormOpen, setAddFormOpen] = useState(false);
  const [editingStatusId, setEditingStatusId] = useState<string | null>(null);
  const [statusNote, setStatusNote] = useState("");
  const [reassigningId, setReassigningId] = useState<string | null>(null);

  const [newTitle, setNewTitle] = useState("");
  const [newId, setNewId] = useState("");
  const [newDescription, setNewDescription] = useState("");
  const [newStage, setNewStage] = useState("");
  const [newOwner, setNewOwner] = useState<string | null>(null);
  const [newDependsOn, setNewDependsOn] = useState<ReadonlyArray<string>>([]);
  const [newOwns, setNewOwns] = useState("");
  const [formKey, setFormKey] = useState(0);

  const dag = props.swarm.plan?.dag ?? null;
  const nodes = dag?.nodes ?? [];
  const conflicts = dag?.ownershipConflicts ?? [];
  const layers = groupDagLayers(dagLayout);
  const nodeById = new Map<string, AgySwarmTaskNode>(nodes.map((node) => [node.id, node]));
  const existingIds = new Set(nodes.map((node) => node.id));
  const liveMembers = props.swarm.members.filter((member) => member.state !== "killed");

  const runMutation = async (mutation: AgySwarmDagMutation, key: string): Promise<boolean> => {
    if (!permissions.canMutateDag || busyKey !== null) return false;
    setBusyKey(key);
    const result = await mutateDag.run({ threadId: props.threadId, mutation });
    setBusyKey(null);
    const err = extractSwarmCommandError(result, m(msg("Could not update task DAG.")));
    if (err) {
      alert(m(msg("Task update failed")), err);
      return false;
    }
    return true;
  };

  const handleAddNode = async () => {
    const title = newTitle.trim();
    if (!title) {
      alert(m(msg("Title required")), m(msg("Enter a title for the new task node.")));
      return;
    }
    const id = newId.trim() ? newId.trim() : slugifyTaskId(title, existingIds);
    const ownerMember = newOwner ? liveMembers.find((member) => member.name === newOwner) : null;
    const owns = parseOwnedPaths(newOwns);
    const ok = await runMutation(
      {
        kind: "upsert_node",
        node: {
          id,
          title,
          ...(newDescription.trim() ? { description: newDescription.trim() } : {}),
          status: "pending",
          owner: newOwner,
          ...(ownerMember?.botId ? { botId: ownerMember.botId } : {}),
          ...(newDependsOn.length > 0 ? { dependsOn: [...newDependsOn] } : {}),
          ...(owns.length > 0 ? { owns } : {}),
          ...(newStage.trim() ? { stage: newStage.trim() } : {}),
        },
      },
      "add-node",
    );
    if (ok) {
      setNewTitle("");
      setNewId("");
      setNewDescription("");
      setNewStage("");
      setNewOwner(null);
      setNewDependsOn([]);
      setNewOwns("");
      setFormKey((k) => k + 1);
      setAddFormOpen(false);
    }
  };

  const handleSetStatus = async (nodeId: string, status: AgySwarmTaskNodeStatus) => {
    const note = statusNote.trim();
    const ok = await runMutation(
      {
        kind: "update_status",
        nodeId,
        status,
        ...(status === "blocked" && note ? { blockedReason: note } : {}),
        ...(status === "done" && note ? { verificationEvidence: note } : {}),
      },
      `status:${nodeId}`,
    );
    if (ok) {
      setEditingStatusId(null);
      setStatusNote("");
    }
  };

  const handleUnblock = async (nodeId: string) => {
    await runMutation({ kind: "unblock", nodeId }, `unblock:${nodeId}`);
  };

  const handleReassign = async (nodeId: string, ownerName: string | null) => {
    const member = ownerName ? liveMembers.find((mItem) => mItem.name === ownerName) : null;
    const ok = await runMutation(
      {
        kind: "reassign",
        nodeId,
        owner: ownerName,
        botId: member?.botId ?? null,
      },
      `reassign:${nodeId}`,
    );
    if (ok) {
      setReassigningId(null);
    }
  };

  const handleRemove = async (node: AgySwarmTaskNode) => {
    const confirmed = await confirmAlert({
      title: m(msg("Remove task node?")),
      message: m(msg`Remove "${{ title: node.title }}" from the swarm DAG?`),
      confirmTitle: m(msg("Remove")),
      destructive: true,
    });
    if (!confirmed) return;
    await runMutation({ kind: "remove_node", nodeId: node.id }, `remove:${node.id}`);
  };

  const toggleDependency = (depId: string) => {
    setNewDependsOn((current) =>
      current.includes(depId) ? current.filter((id) => id !== depId) : [...current, depId],
    );
  };

  return (
    <View layout={{ gap: 14 }}>
      <SwarmCard gap={10}>
        <SwarmSectionHeader
          title={m(msg("Task dependency graph"))}
          subtitle={m(
            msg`${{ total: nodes.length }} tasks · ${{ layers: layers.length }} topological layers`,
          )}
          trailing={
            permissions.canMutateDag ? (
              <SwarmChip
                icon={addFormOpen ? "xmark" : "plus"}
                selected={addFormOpen}
                label={addFormOpen ? m(msg("Cancel")) : m(msg("Add task"))}
                onPress={() => setAddFormOpen((open) => !open)}
              />
            ) : null
          }
        />
        <SwarmProgressBar
          percent={progress.percent}
          tone={progress.blockedNodes > 0 ? "warning" : "primary"}
        />
      </SwarmCard>

      {dagLayout.hasCycle ? (
        <SwarmCard tone="danger" gap={6}>
          <Text fontSize={13} fontWeight="bold" color={theme.danger}>
            {m(msg("Dependency cycle detected"))}
          </Text>
          <Text fontSize={12} color={theme.danger} numberOfLines={0}>
            {m(msg`Cyclic task IDs: ${{ ids: dagLayout.cycleNodeIds.join(", ") }}`)}
          </Text>
        </SwarmCard>
      ) : null}

      {conflicts.length > 0 ? (
        <SwarmCard tone="warning" gap={8}>
          <Text fontSize={13} fontWeight="bold" color={theme.warningForeground}>
            {m(msg`Ownership overlaps (${{ count: conflicts.length }})`)}
          </Text>
          {conflicts.map((conflict) => (
            <View
              key={`${conflict.pathA}:${conflict.pathB}:${conflict.taskIds.join(",")}`}
              layout={{ gap: 2 }}
            >
              <Text fontSize={12} fontWeight="semibold" color={theme.warningForeground}>
                {`${conflict.pathA} ↔ ${conflict.pathB}`}
              </Text>
              <Text fontSize={11} color={theme.warningForeground} numberOfLines={0}>
                {conflict.resolvedByWorktree
                  ? m(msg`Owners: ${{ owners: conflict.owners.join(", ") }} · Isolated by worktree`)
                  : m(
                      msg`Owners: ${{ owners: conflict.owners.join(", ") }} · Shared workspace conflict!`,
                    )}
              </Text>
            </View>
          ))}
        </SwarmCard>
      ) : null}

      {addFormOpen && permissions.canMutateDag ? (
        <SwarmCard key={formKey} gap={10}>
          <Text fontSize={14} fontWeight="bold" color={theme.foreground}>
            {m(msg("New DAG task node"))}
          </Text>
          <SwarmField
            label={m(msg("Title"))}
            value={newTitle}
            onChangeText={setNewTitle}
            placeholder={m(msg("e.g. Wire navigation routes"))}
          />
          <SwarmField
            label={m(msg("Node ID (optional)"))}
            value={newId}
            onChangeText={setNewId}
            placeholder={m(msg("Auto-generated from title if blank"))}
          />
          <SwarmField
            label={m(msg("Description (optional)"))}
            value={newDescription}
            onChangeText={setNewDescription}
            multiline
            minHeight={64}
            placeholder={m(msg("Deliverable criteria or notes…"))}
          />
          <SwarmField
            label={m(msg("Stage (optional)"))}
            value={newStage}
            onChangeText={setNewStage}
            placeholder={m(msg("e.g. scope, implement, verify"))}
          />
          <View layout={{ gap: 6 }}>
            <Text fontSize={12} fontWeight="semibold" color={theme.secondary}>
              {m(msg("Owner"))}
            </Text>
            <View layout={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
              <SwarmChip
                label={m(msg("Unassigned"))}
                selected={newOwner === null}
                onPress={() => setNewOwner(null)}
              />
              {liveMembers.map((member) => (
                <SwarmChip
                  key={member.name}
                  label={member.name}
                  selected={newOwner === member.name}
                  onPress={() => setNewOwner(member.name)}
                />
              ))}
            </View>
          </View>
          {nodes.length > 0 ? (
            <View layout={{ gap: 6 }}>
              <Text fontSize={12} fontWeight="semibold" color={theme.secondary}>
                {m(msg("Depends on"))}
              </Text>
              <View layout={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
                {nodes.map((node) => (
                  <SwarmChip
                    key={node.id}
                    label={node.id}
                    selected={newDependsOn.includes(node.id)}
                    onPress={() => toggleDependency(node.id)}
                  />
                ))}
              </View>
            </View>
          ) : null}
          <SwarmField
            label={m(msg("Owned paths (optional)"))}
            value={newOwns}
            onChangeText={setNewOwns}
            placeholder={m(msg("Comma or newline separated globs"))}
          />
          <Button
            label={busyKey === "add-node" ? m(msg("Adding…")) : m(msg("Create task node"))}
            tone="primary"
            compact
            icon="plus"
            disabled={busyKey !== null || newTitle.trim().length === 0}
            onPress={() => void handleAddNode()}
          />
        </SwarmCard>
      ) : null}

      {layers.length === 0 ? (
        <SwarmEmptyState
          icon="square.3.layers.3d"
          title={m(msg("No DAG tasks yet"))}
          description={m(
            msg("Tasks with dependencies and file ownership will appear here grouped by layer."),
          )}
        />
      ) : (
        layers.map((layer) => (
          <View key={`layer-${layer.rank}`} layout={{ gap: 8 }}>
            <View
              layout={{
                flexDirection: "row",
                alignItems: "center",
                flexWrap: "wrap",
                gap: 6,
              }}
            >
              <SwarmBadge
                icon="square.3.layers.3d"
                label={m(msg`Layer ${{ rank: layer.rank + 1 }}`)}
                tone="primary"
              />
              {layer.stages.map((stage) => (
                <SwarmBadge key={stage} label={stage} tone="neutral" />
              ))}
              <Text fontSize={12} color={theme.secondary}>
                {m(msg`${{ done: layer.doneCount }}/${{ total: layer.nodes.length }} done`)}
              </Text>
            </View>

            {layer.nodes.map((layoutNode) => {
              const { node } = layoutNode;
              const deps = resolveTaskDependencies(node, nodeById);
              const isEditingStatus = editingStatusId === node.id;
              const isReassigning = reassigningId === node.id;

              return (
                <SwarmCard
                  key={node.id}
                  tone={
                    layoutNode.inCycle ? "danger" : layoutNode.hasConflict ? "warning" : "default"
                  }
                  gap={8}
                >
                  <View
                    layout={{
                      flexDirection: "row",
                      flexWrap: "wrap",
                      alignItems: "center",
                      gap: 6,
                    }}
                  >
                    <SwarmBadge
                      label={node.status.replaceAll("_", " ")}
                      tone={statusTone(node.status)}
                    />
                    <SwarmBadge label={node.id} tone="muted" />
                    {node.owner ? (
                      <SwarmBadge icon="person.2" label={node.owner} tone="neutral" />
                    ) : (
                      <SwarmBadge label={m(msg("Unassigned"))} tone="muted" />
                    )}
                    {layoutNode.isCriticalPath ? (
                      <SwarmBadge label={m(msg("Critical path"))} tone="primary" />
                    ) : null}
                    {layoutNode.hasConflict ? (
                      <SwarmBadge
                        icon="exclamationmark.triangle"
                        label={m(msg("Ownership conflict"))}
                        tone="warning"
                      />
                    ) : null}
                  </View>

                  <Text fontSize={15} fontWeight="bold" color={theme.foreground} numberOfLines={0}>
                    {node.title}
                  </Text>

                  {node.description ? (
                    <Text fontSize={13} lineHeight={18} color={theme.secondary} numberOfLines={0}>
                      {node.description}
                    </Text>
                  ) : null}

                  {deps.length > 0 ? (
                    <View layout={{ gap: 4 }}>
                      <Text fontSize={11} fontWeight="semibold" color={theme.muted}>
                        {m(msg("Depends on"))}
                      </Text>
                      <View layout={{ flexDirection: "row", flexWrap: "wrap", gap: 5 }}>
                        {deps.map((dep) => (
                          <SwarmBadge
                            key={dep.id}
                            icon={dep.satisfied ? "checkmark.circle" : "clock"}
                            label={dep.id}
                            tone={dep.satisfied ? "success" : dep.missing ? "danger" : "warning"}
                          />
                        ))}
                      </View>
                    </View>
                  ) : null}

                  {node.owns.length > 0 ? (
                    <View layout={{ flexDirection: "row", flexWrap: "wrap", gap: 5 }}>
                      {node.owns.map((pathGlob) => (
                        <SwarmBadge key={pathGlob} icon="doc.text" label={pathGlob} tone="muted" />
                      ))}
                    </View>
                  ) : null}

                  {node.blockedReason ? (
                    <Text fontSize={12} color={theme.warningForeground} numberOfLines={0}>
                      {m(msg`Blocked: ${{ reason: node.blockedReason }}`)}
                    </Text>
                  ) : null}

                  {node.verificationEvidence ? (
                    <Text fontSize={12} color={theme.done} numberOfLines={0}>
                      {m(msg`Verified: ${{ evidence: node.verificationEvidence }}`)}
                    </Text>
                  ) : null}

                  {permissions.canMutateDag ? (
                    <View
                      layout={{ flexDirection: "row", flexWrap: "wrap", gap: 6, paddingTop: 2 }}
                    >
                      {node.status === "blocked" ? (
                        <SwarmChip
                          icon="play"
                          tone="success"
                          label={m(msg("Unblock"))}
                          disabled={busyKey !== null}
                          onPress={() => void handleUnblock(node.id)}
                        />
                      ) : null}
                      <SwarmChip
                        icon="slider.horizontal.3"
                        selected={isEditingStatus}
                        label={m(msg("Status"))}
                        disabled={busyKey !== null}
                        onPress={() => {
                          setEditingStatusId(isEditingStatus ? null : node.id);
                          setReassigningId(null);
                          setStatusNote(node.blockedReason ?? node.verificationEvidence ?? "");
                        }}
                      />
                      <SwarmChip
                        icon="person.2"
                        selected={isReassigning}
                        label={m(msg("Reassign"))}
                        disabled={busyKey !== null}
                        onPress={() => {
                          setReassigningId(isReassigning ? null : node.id);
                          setEditingStatusId(null);
                        }}
                      />
                      <SwarmChip
                        icon="trash"
                        tone="danger"
                        label={m(msg("Remove"))}
                        disabled={busyKey !== null}
                        onPress={() => void handleRemove(node)}
                      />
                    </View>
                  ) : null}

                  {isEditingStatus && permissions.canMutateDag ? (
                    <View layout={{ gap: 8, paddingTop: 4 }}>
                      <SwarmField
                        label={m(msg("Optional note / evidence"))}
                        value={statusNote}
                        onChangeText={setStatusNote}
                        placeholder={m(msg("Blocker reason or verification summary…"))}
                      />
                      <View layout={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
                        {AGY_SWARM_TASK_NODE_STATUSES.map((status) => (
                          <SwarmChip
                            key={status}
                            label={status.replaceAll("_", " ")}
                            selected={node.status === status}
                            disabled={busyKey !== null}
                            onPress={() => void handleSetStatus(node.id, status)}
                          />
                        ))}
                      </View>
                    </View>
                  ) : null}

                  {isReassigning && permissions.canMutateDag ? (
                    <View
                      layout={{ flexDirection: "row", flexWrap: "wrap", gap: 6, paddingTop: 4 }}
                    >
                      <SwarmChip
                        label={m(msg("Unassigned"))}
                        selected={node.owner === null}
                        disabled={busyKey !== null}
                        onPress={() => void handleReassign(node.id, null)}
                      />
                      {liveMembers.map((member) => (
                        <SwarmChip
                          key={member.name}
                          label={member.name}
                          selected={node.owner === member.name}
                          disabled={busyKey !== null}
                          onPress={() => void handleReassign(node.id, member.name)}
                        />
                      ))}
                    </View>
                  ) : null}
                </SwarmCard>
              );
            })}
          </View>
        ))
      )}
    </View>
  );
}
