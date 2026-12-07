import { useAtomValue } from "@effect/atom-react";
import { computeDagLayout } from "@t3tools/client-runtime/agy/selectors";
import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import {
  AGY_SWARM_TASK_NODE_STATUSES,
  type AgySwarmDagMutation,
  type AgySwarmMember,
  type AgySwarmSnapshot,
  type AgySwarmTaskGraph,
  type AgySwarmTaskNode,
  type AgySwarmTaskNodeStatus,
  type ScopedThreadRef,
} from "@t3tools/contracts";
import { Atom } from "effect/reactivity";
import { msg, T, useGT, useMessages, Var, type Msg } from "gt-react";
import {
  AlertTriangleIcon,
  CheckCircle2Icon,
  FolderIcon,
  GitBranchIcon,
  PlusIcon,
  Trash2Icon,
  UnlockIcon,
  UserIcon,
  XIcon,
} from "lucide-react";
import { useId, useState } from "react";

import { Alert, AlertDescription, AlertTitle } from "~/components/ui/alert";
import { Badge } from "~/components/ui/badge";
import { Button } from "~/components/ui/button";
import {
  Dialog,
  DialogAction,
  DialogClose,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "~/components/ui/dialog";
import { Empty, EmptyDescription, EmptyHeader, EmptyTitle } from "~/components/ui/empty";
import { Input } from "~/components/ui/input";
import { Label } from "~/components/ui/label";
import {
  Select,
  SelectItem,
  SelectPopup,
  SelectTrigger,
  SelectValue,
} from "~/components/ui/select";
import { Textarea } from "~/components/ui/textarea";
import { toastManager } from "~/components/ui/toast";
import { cn } from "~/lib/utils";
import { agySwarmEnvironment } from "~/state/agySwarm";
import { useOrchestrationCommand } from "~/state/use-orchestration-command";

const NODE_STATUS_LABELS: Readonly<Record<AgySwarmTaskNodeStatus, string | Msg>> = {
  pending: msg("Pending"),
  ready: msg("Ready"),
  in_progress: msg("In progress"),
  blocked: msg("Blocked"),
  review: msg("Review"),
  done: msg("Done"),
  failed: msg("Failed"),
  cancelled: msg("Cancelled"),
};

const NODE_STATUS_VARIANTS: Readonly<
  Record<AgySwarmTaskNodeStatus, "outline" | "secondary" | "info" | "warning" | "success" | "error">
> = {
  pending: "outline",
  ready: "secondary",
  in_progress: "info",
  blocked: "warning",
  review: "info",
  done: "success",
  failed: "error",
  cancelled: "outline",
};

const UNASSIGNED_VALUE = "__unassigned__";
const EMPTY_DAG: AgySwarmTaskGraph = {
  nodes: [],
  ownershipConflicts: [],
  progressPercent: 0,
};

const FALSE_PERMISSION_ATOM = Atom.make(false);

function splitCsvList(raw: string): string[] {
  return raw
    .split(/[,\n]+/u)
    .map((entry) => entry.trim())
    .filter((entry) => entry.length > 0);
}

export function SwarmDagView(props: {
  readonly swarm: AgySwarmSnapshot;
  readonly threadRef?: ScopedThreadRef | undefined;
  readonly onNavigateToMember?: ((name: string) => void) | undefined;
}) {
  const gt = useGT();
  const resolve = useMessages();
  const idBase = useId();

  const dag = props.swarm.plan?.dag ?? null;
  const layout = computeDagLayout(dag ?? EMPTY_DAG, {
    nodeWidth: 236,
    nodeHeight: 96,
    columnGap: 68,
    rowGap: 20,
    paddingX: 20,
    paddingY: 20,
  });

  const [selectedNodeId, setSelectedNodeId] = useState<string | null>(null);
  const [mutating, setMutating] = useState(false);
  const [unblockNote, setUnblockNote] = useState("");
  const [addOpen, setAddOpen] = useState(false);
  const [newId, setNewId] = useState("");
  const [newTitle, setNewTitle] = useState("");
  const [newStage, setNewStage] = useState("");
  const [newOwner, setNewOwner] = useState<string>(UNASSIGNED_VALUE);
  const [newDependsOn, setNewDependsOn] = useState("");
  const [newOwns, setNewOwns] = useState("");
  const [newDeliverable, setNewDeliverable] = useState("");
  const [formError, setFormError] = useState<string | null>(null);

  const canMutateDag = useAtomValue(
    props.threadRef
      ? agySwarmEnvironment.mutateDag.permissionAtom(props.threadRef.environmentId)
      : FALSE_PERMISSION_ATOM,
  );
  const allowMutation = props.threadRef !== undefined && canMutateDag;
  const mutateDag = useOrchestrationCommand(agySwarmEnvironment.mutateDag, {
    label: "mutate swarm task DAG",
  });

  const nodeById = new Map(layout.nodes.map((entry) => [entry.id, entry]));
  const selectedLayoutNode =
    selectedNodeId !== null ? (nodeById.get(selectedNodeId) ?? null) : null;
  const selectedNode: AgySwarmTaskNode | null = selectedLayoutNode?.node ?? null;
  const liveMembers: ReadonlyArray<AgySwarmMember> = props.swarm.members.filter(
    (member) => member.state !== "killed",
  );
  const ownershipConflicts = dag?.ownershipConflicts ?? [];

  const runMutation = async (mutation: AgySwarmDagMutation, successTitle: string) => {
    if (!props.threadRef || !allowMutation || mutating) return false;
    setMutating(true);
    const result = await mutateDag({
      environmentId: props.threadRef.environmentId,
      input: {
        threadId: props.threadRef.threadId,
        mutation,
      },
    });
    setMutating(false);
    if (result._tag === "Failure") {
      if (isAtomCommandInterrupted(result)) return false;
      toastManager.add({
        type: "error",
        title: gt`Task DAG update failed`,
        description:
          thrownErrorMessage(squashAtomCommandFailure(result), resolve) ?? gt`Try again.`,
      });
      return false;
    }
    toastManager.add({
      type: "success",
      title: successTitle,
      description: result.value.message,
    });
    return true;
  };

  const handleAddSubmit = async () => {
    const trimmedId = newId.trim();
    const trimmedTitle = newTitle.trim();
    if (!trimmedId || !trimmedTitle) {
      setFormError(gt`Task ID and title are required.`);
      return;
    }
    setFormError(null);
    const ok = await runMutation(
      {
        kind: "upsert_node",
        node: {
          id: trimmedId,
          title: trimmedTitle,
          status: "ready",
          owner: newOwner === UNASSIGNED_VALUE ? null : newOwner,
          dependsOn: splitCsvList(newDependsOn),
          owns: splitCsvList(newOwns),
          ...(newStage.trim() ? { stage: newStage.trim() } : {}),
          ...(newDeliverable.trim() ? { deliverable: newDeliverable.trim() } : {}),
        },
      },
      gt`Added task ${trimmedId}`,
    );
    if (ok) {
      setSelectedNodeId(trimmedId);
      setNewId("");
      setNewTitle("");
      setNewStage("");
      setNewOwner(UNASSIGNED_VALUE);
      setNewDependsOn("");
      setNewOwns("");
      setNewDeliverable("");
      setAddOpen(false);
    }
  };

  const handleStatusChange = (nodeId: string, status: AgySwarmTaskNodeStatus) => {
    void runMutation({ kind: "update_status", nodeId, status }, gt`Updated task status`);
  };

  const handleReassign = (nodeId: string, nextOwner: string) => {
    const owner = nextOwner === UNASSIGNED_VALUE ? null : nextOwner;
    void runMutation({ kind: "reassign", nodeId, owner }, gt`Reassigned task owner`);
  };

  const handleUnblock = async (nodeId: string) => {
    const trimmedNote = unblockNote.trim();
    const ok = await runMutation(
      {
        kind: "unblock",
        nodeId,
        ...(trimmedNote ? { note: trimmedNote } : {}),
      },
      gt`Unblocked task`,
    );
    if (ok) setUnblockNote("");
  };

  const handleRemove = async (nodeId: string) => {
    const ok = await runMutation({ kind: "remove_node", nodeId }, gt`Removed task`);
    if (ok && selectedNodeId === nodeId) {
      setSelectedNodeId(null);
    }
  };

  return (
    <div className="flex min-h-0 flex-1 flex-col" data-testid="swarm-dag-view">
      <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-border/50 px-3 py-2">
        <div className="flex flex-wrap items-center gap-2 text-2xs text-muted-foreground">
          <span className="font-mono tabular-nums">
            {gt`${{ count: layout.nodes.length }} tasks`}
          </span>
          {dag !== null ? (
            <Badge variant="outline" size="sm">
              {dag.progressPercent}%
            </Badge>
          ) : null}
          {ownershipConflicts.length > 0 ? (
            <Badge variant="warning" size="sm" data-testid="swarm-dag-conflict-summary">
              <AlertTriangleIcon />
              {gt`${{ count: ownershipConflicts.length }} overlap`}
            </Badge>
          ) : null}
          {layout.hasCycle ? (
            <Badge variant="error" size="sm" data-testid="swarm-dag-cycle-badge">
              <AlertTriangleIcon />
              <T>Cycle detected</T>
            </Badge>
          ) : null}
        </div>
        {allowMutation ? (
          <Button
            type="button"
            variant="outline"
            size="micro"
            disabled={mutating}
            data-testid="swarm-dag-add-task-button"
            onClick={() => {
              setFormError(null);
              setAddOpen(true);
            }}
          >
            <PlusIcon />
            <T>Add task</T>
          </Button>
        ) : null}
      </div>

      {layout.hasCycle ? (
        <div className="shrink-0 px-3 pt-2">
          <Alert variant="error">
            <AlertTriangleIcon />
            <AlertTitle>
              <T>Circular dependency in task DAG</T>
            </AlertTitle>
            <AlertDescription>
              <T>
                Cycle involves: <Var>{layout.cycleNodeIds.join(", ")}</Var>
              </T>
            </AlertDescription>
          </Alert>
        </div>
      ) : null}

      {ownershipConflicts.length > 0 ? (
        <div className="shrink-0 px-3 pt-2" data-testid="swarm-dag-conflicts-banner">
          <Alert variant="warning">
            <AlertTriangleIcon />
            <AlertTitle>
              <T>Ownership overlaps detected</T>
            </AlertTitle>
            <AlertDescription>
              {ownershipConflicts.map((conflict) => (
                <div
                  key={`${conflict.pathA}:${conflict.pathB}:${conflict.taskIds.join(",")}:${conflict.owners.join(",")}`}
                  className="font-mono text-2xs"
                >
                  {conflict.pathA} ↔ {conflict.pathB} ({conflict.taskIds.join(", ")})
                  {conflict.resolvedByWorktree ? ` · ${gt`isolated by worktree`}` : ""}
                </div>
              ))}
            </AlertDescription>
          </Alert>
        </div>
      ) : null}

      {layout.nodes.length === 0 ? (
        <div className="flex min-h-0 flex-1 items-center justify-center p-6">
          <Empty size="compact">
            <EmptyHeader>
              <EmptyTitle>
                <T>No tasks in DAG yet</T>
              </EmptyTitle>
              <EmptyDescription>
                <T>
                  Tasks added by the coordinator or from this view appear here with dependency edges
                  and ownership checks.
                </T>
              </EmptyDescription>
            </EmptyHeader>
            {allowMutation ? (
              <Button type="button" variant="outline" size="xs" onClick={() => setAddOpen(true)}>
                <PlusIcon />
                <T>Create first task</T>
              </Button>
            ) : null}
          </Empty>
        </div>
      ) : (
        <div className="min-h-0 flex-1 overflow-auto overscroll-contain bg-muted/15 p-2">
          <div
            className="relative"
            style={{
              width: `${Math.max(layout.width, 420)}px`,
              height: `${Math.max(layout.height, 200)}px`,
            }}
          >
            <svg
              aria-hidden
              width={Math.max(layout.width, 420)}
              height={Math.max(layout.height, 200)}
              className="pointer-events-none absolute inset-0"
            >
              {layout.edges.map((edge) => {
                const fromNode = nodeById.get(edge.from);
                const toNode = nodeById.get(edge.to);
                if (!fromNode || !toNode) return null;
                const x1 = fromNode.x + fromNode.width;
                const y1 = fromNode.y + fromNode.height / 2;
                const x2 = toNode.x;
                const y2 = toNode.y + toNode.height / 2;
                const midX = (x1 + x2) / 2;
                const d = `M ${x1} ${y1} C ${midX} ${y1}, ${midX} ${y2}, ${x2} ${y2}`;
                return (
                  <path
                    key={edge.id}
                    d={d}
                    fill="none"
                    stroke="currentColor"
                    strokeWidth={edge.isCriticalPath || edge.isBlocking ? 2.25 : 1.5}
                    strokeDasharray={edge.isBlocking ? "5 3" : undefined}
                    className={cn(
                      edge.isCycleEdge
                        ? "text-destructive"
                        : edge.isBlocking
                          ? "text-warning-foreground"
                          : edge.isCriticalPath
                            ? "text-primary"
                            : "text-border",
                    )}
                    data-edge-critical={edge.isCriticalPath ? "true" : undefined}
                    data-edge-blocking={edge.isBlocking ? "true" : undefined}
                  />
                );
              })}
            </svg>

            {layout.nodes.map((entry) => {
              const { node } = entry;
              const selected = selectedNodeId === entry.id;
              return (
                <button
                  key={entry.id}
                  type="button"
                  data-testid={`swarm-dag-node-${entry.id}`}
                  data-critical-path={entry.isCriticalPath ? "true" : undefined}
                  data-has-conflict={entry.hasConflict ? "true" : undefined}
                  aria-pressed={selected}
                  onClick={() => setSelectedNodeId(selected ? null : entry.id)}
                  style={{
                    left: `${entry.x}px`,
                    top: `${entry.y}px`,
                    width: `${entry.width}px`,
                    height: `${entry.height}px`,
                  }}
                  className={cn(
                    "absolute flex cursor-pointer flex-col justify-between rounded-lg border bg-card px-2.5 py-2 text-left shadow-xs transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
                    selected
                      ? "border-primary ring-1 ring-primary/40"
                      : entry.hasConflict
                        ? "border-warning/65"
                        : entry.isCriticalPath
                          ? "border-primary/45"
                          : "border-border/75 hover:border-border",
                  )}
                >
                  <div className="flex items-start justify-between gap-1.5">
                    <span className="line-clamp-2 min-w-0 flex-1 text-xs font-semibold leading-tight text-foreground">
                      {node.title}
                    </span>
                    <Badge variant={NODE_STATUS_VARIANTS[node.status]} size="sm">
                      {resolve(NODE_STATUS_LABELS[node.status])}
                    </Badge>
                  </div>
                  <div className="flex flex-wrap items-center gap-1 text-2xs text-muted-foreground">
                    <span className="font-mono text-3xs text-muted-foreground/80">{node.id}</span>
                    {node.owner ? (
                      <span className="rounded-sm bg-muted/75 px-1 py-0.5 font-mono text-3xs text-foreground">
                        @{node.owner}
                      </span>
                    ) : (
                      <span className="text-3xs text-muted-foreground/75">
                        <T>Unassigned</T>
                      </span>
                    )}
                    {entry.hasConflict ? (
                      <Badge variant="warning" size="sm">
                        <AlertTriangleIcon />
                        <T>Conflict</T>
                      </Badge>
                    ) : entry.hasWorktreeOverlap ? (
                      <Badge variant="outline" size="sm">
                        <GitBranchIcon />
                        <T>Worktree</T>
                      </Badge>
                    ) : null}
                  </div>
                </button>
              );
            })}
          </div>
        </div>
      )}

      {selectedNode ? (
        <div
          className="flex shrink-0 flex-col gap-2.5 border-t border-border/60 bg-card/85 px-3.5 py-3 text-xs"
          data-testid="swarm-dag-node-inspector"
        >
          <div className="flex items-start justify-between gap-2">
            <div className="flex min-w-0 flex-col gap-0.5">
              <div className="flex flex-wrap items-center gap-1.5">
                <span className="font-mono text-2xs text-muted-foreground">{selectedNode.id}</span>
                <span className="font-semibold text-foreground">{selectedNode.title}</span>
                {selectedNode.stage ? (
                  <Badge variant="outline" size="sm">
                    {selectedNode.stage}
                  </Badge>
                ) : null}
              </div>
              {selectedNode.description ? (
                <p className="whitespace-pre-wrap wrap-anywhere text-xs text-muted-foreground">
                  {selectedNode.description}
                </p>
              ) : null}
            </div>
            <Button
              type="button"
              variant="ghost-muted"
              size="icon-micro"
              aria-label={gt`Close task inspector`}
              onClick={() => setSelectedNodeId(null)}
            >
              <XIcon />
            </Button>
          </div>

          {selectedNode.blockedReason ? (
            <div className="rounded-md border border-warning/40 bg-warning/10 px-2.5 py-1.5 text-2xs text-warning-foreground">
              <T>
                Blocked: <Var>{selectedNode.blockedReason}</Var>
              </T>
            </div>
          ) : null}

          {selectedNode.verificationEvidence ? (
            <div className="flex items-center gap-1.5 rounded-md border border-success/35 bg-success/10 px-2.5 py-1.5 font-mono text-2xs text-success-foreground">
              <CheckCircle2Icon aria-hidden className="size-3.5 shrink-0" />
              <span className="truncate">{selectedNode.verificationEvidence}</span>
            </div>
          ) : null}

          {selectedNode.owns.length > 0 ? (
            <div className="flex flex-wrap items-center gap-1">
              <FolderIcon aria-hidden className="size-3 text-muted-foreground" />
              {selectedNode.owns.map((path) => (
                <span
                  key={path}
                  className="rounded-sm border border-border/60 bg-background/60 px-1.5 py-0.5 font-mono text-3xs text-muted-foreground"
                >
                  {path}
                </span>
              ))}
            </div>
          ) : null}

          {allowMutation ? (
            <div className="flex flex-wrap items-center gap-2 pt-0.5">
              <div className="flex items-center gap-1.5">
                <span className="text-2xs text-muted-foreground">
                  <T>Status</T>
                </span>
                <Select
                  value={selectedNode.status}
                  disabled={mutating}
                  onValueChange={(value) => {
                    if (
                      value !== null &&
                      AGY_SWARM_TASK_NODE_STATUSES.includes(value as AgySwarmTaskNodeStatus)
                    ) {
                      handleStatusChange(selectedNode.id, value as AgySwarmTaskNodeStatus);
                    }
                  }}
                >
                  <SelectTrigger
                    size="sm"
                    aria-label={gt`Task status`}
                    data-testid="swarm-dag-status-select"
                  >
                    <SelectValue>{resolve(NODE_STATUS_LABELS[selectedNode.status])}</SelectValue>
                  </SelectTrigger>
                  <SelectPopup>
                    {AGY_SWARM_TASK_NODE_STATUSES.map((status) => (
                      <SelectItem key={status} value={status}>
                        {resolve(NODE_STATUS_LABELS[status])}
                      </SelectItem>
                    ))}
                  </SelectPopup>
                </Select>
              </div>

              <div className="flex items-center gap-1.5">
                <UserIcon aria-hidden className="size-3 text-muted-foreground" />
                <Select
                  value={selectedNode.owner ?? UNASSIGNED_VALUE}
                  disabled={mutating}
                  onValueChange={(value) => {
                    if (value !== null) handleReassign(selectedNode.id, value);
                  }}
                >
                  <SelectTrigger
                    size="sm"
                    aria-label={gt`Task owner`}
                    data-testid="swarm-dag-owner-select"
                  >
                    <SelectValue>
                      {selectedNode.owner ? `@${selectedNode.owner}` : gt`Unassigned`}
                    </SelectValue>
                  </SelectTrigger>
                  <SelectPopup>
                    <SelectItem value={UNASSIGNED_VALUE}>{gt`Unassigned`}</SelectItem>
                    {liveMembers.map((member) => (
                      <SelectItem key={member.name} value={member.name}>
                        @{member.name}
                      </SelectItem>
                    ))}
                  </SelectPopup>
                </Select>
              </div>

              {selectedNode.status === "blocked" ? (
                <div className="flex flex-1 items-center gap-1.5">
                  <Input
                    size="sm"
                    value={unblockNote}
                    disabled={mutating}
                    placeholder={gt`Unblock note (optional)`}
                    aria-label={gt`Unblock note`}
                    onChange={(event) => setUnblockNote(event.currentTarget.value)}
                  />
                  <Button
                    type="button"
                    variant="outline"
                    size="xs"
                    disabled={mutating}
                    data-testid="swarm-dag-unblock-button"
                    onClick={() => void handleUnblock(selectedNode.id)}
                  >
                    <UnlockIcon />
                    <T>Unblock</T>
                  </Button>
                </div>
              ) : null}

              {selectedNode.owner && props.onNavigateToMember ? (
                <Button
                  type="button"
                  variant="ghost-muted"
                  size="micro"
                  onClick={() => props.onNavigateToMember?.(selectedNode.owner!)}
                >
                  <T>Inspect owner</T>
                </Button>
              ) : null}

              <Button
                type="button"
                variant="ghost-destructive"
                size="micro"
                className="ms-auto"
                disabled={mutating}
                data-testid="swarm-dag-remove-button"
                onClick={() => void handleRemove(selectedNode.id)}
              >
                <Trash2Icon />
                <T>Remove</T>
              </Button>
            </div>
          ) : null}
        </div>
      ) : null}

      <Dialog open={addOpen} onOpenChange={setAddOpen}>
        <DialogPopup>
          <DialogHeader>
            <DialogTitle>
              <T>Add DAG task</T>
            </DialogTitle>
            <DialogDescription>
              <T>Add a task node with optional dependencies, owner, and file ownership.</T>
            </DialogDescription>
          </DialogHeader>
          <DialogPanel>
            <div className="flex flex-col gap-3">
              <div className="grid grid-cols-2 gap-2">
                <div className="flex flex-col gap-1">
                  <Label htmlFor={`${idBase}-task-id`}>
                    <T>Task ID</T>
                  </Label>
                  <Input
                    id={`${idBase}-task-id`}
                    size="sm"
                    value={newId}
                    disabled={mutating}
                    placeholder="task-api"
                    onChange={(event) => setNewId(event.currentTarget.value)}
                  />
                </div>
                <div className="flex flex-col gap-1">
                  <Label htmlFor={`${idBase}-task-stage`}>
                    <T>Stage (optional)</T>
                  </Label>
                  <Input
                    id={`${idBase}-task-stage`}
                    size="sm"
                    value={newStage}
                    disabled={mutating}
                    placeholder="implement"
                    onChange={(event) => setNewStage(event.currentTarget.value)}
                  />
                </div>
              </div>
              <div className="flex flex-col gap-1">
                <Label htmlFor={`${idBase}-task-title`}>
                  <T>Title</T>
                </Label>
                <Input
                  id={`${idBase}-task-title`}
                  size="sm"
                  value={newTitle}
                  disabled={mutating}
                  placeholder={gt`Implement API endpoint`}
                  onChange={(event) => setNewTitle(event.currentTarget.value)}
                />
              </div>
              <div className="flex flex-col gap-1">
                <Label htmlFor={`${idBase}-task-owner`}>
                  <T>Owner (optional)</T>
                </Label>
                <Select
                  value={newOwner}
                  disabled={mutating}
                  onValueChange={(value) => {
                    if (value !== null) setNewOwner(value);
                  }}
                >
                  <SelectTrigger id={`${idBase}-task-owner`} size="sm">
                    <SelectValue>
                      {newOwner === UNASSIGNED_VALUE ? gt`Unassigned` : `@${newOwner}`}
                    </SelectValue>
                  </SelectTrigger>
                  <SelectPopup>
                    <SelectItem value={UNASSIGNED_VALUE}>{gt`Unassigned`}</SelectItem>
                    {liveMembers.map((member) => (
                      <SelectItem key={member.name} value={member.name}>
                        @{member.name}
                      </SelectItem>
                    ))}
                  </SelectPopup>
                </Select>
              </div>
              <div className="flex flex-col gap-1">
                <Label htmlFor={`${idBase}-task-deps`}>
                  <T>Depends on (comma-separated IDs)</T>
                </Label>
                <Input
                  id={`${idBase}-task-deps`}
                  size="sm"
                  value={newDependsOn}
                  disabled={mutating}
                  placeholder="task-schema, task-contracts"
                  onChange={(event) => setNewDependsOn(event.currentTarget.value)}
                />
              </div>
              <div className="flex flex-col gap-1">
                <Label htmlFor={`${idBase}-task-owns`}>
                  <T>Owned paths (comma-separated)</T>
                </Label>
                <Input
                  id={`${idBase}-task-owns`}
                  size="sm"
                  value={newOwns}
                  disabled={mutating}
                  placeholder="apps/server/src/api/"
                  onChange={(event) => setNewOwns(event.currentTarget.value)}
                />
              </div>
              <div className="flex flex-col gap-1">
                <Label htmlFor={`${idBase}-task-deliverable`}>
                  <T>Deliverable (optional)</T>
                </Label>
                <Textarea
                  id={`${idBase}-task-deliverable`}
                  rows={2}
                  value={newDeliverable}
                  disabled={mutating}
                  placeholder={gt`Expected output or verification criteria`}
                  onChange={(event) => setNewDeliverable(event.currentTarget.value)}
                />
              </div>
              {formError ? (
                <p role="alert" className="text-xs text-destructive-foreground">
                  {formError}
                </p>
              ) : null}
            </div>
          </DialogPanel>
          <DialogFooter>
            <DialogClose render={<Button variant="ghost" disabled={mutating} />}>
              <T>Cancel</T>
            </DialogClose>
            <DialogAction
              disabled={mutating || newId.trim().length === 0 || newTitle.trim().length === 0}
              data-testid="swarm-dag-create-submit"
              onClick={() => void handleAddSubmit()}
            >
              {mutating ? <T>Saving…</T> : <T>Add task</T>}
            </DialogAction>
          </DialogFooter>
        </DialogPopup>
      </Dialog>
    </div>
  );
}
