import { useAtomValue } from "@effect/atom-react";
import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import {
  AGY_SWARM_LAND_STRATEGIES,
  type AgySwarmLandBatchResult,
  type AgySwarmLandStrategy,
  type AgySwarmSnapshot,
  type AgySwarmWorktreePreviewItem,
  type AgySwarmWorktreePreviewResult,
  type ScopedThreadRef,
} from "@t3tools/contracts";
import { msg, T, useGT, useMessages, Var, type Msg } from "gt-react";
import {
  AlertTriangleIcon,
  ArrowDownIcon,
  ArrowUpIcon,
  CheckCircle2Icon,
  GitBranchIcon,
  RefreshCwIcon,
  WrenchIcon,
  XCircleIcon,
} from "lucide-react";
import { useEffect, useEffectEvent, useState } from "react";

import { Alert, AlertDescription, AlertTitle } from "~/components/ui/alert";
import { Badge } from "~/components/ui/badge";
import { Button } from "~/components/ui/button";
import { Checkbox } from "~/components/ui/checkbox";
import { Empty, EmptyDescription, EmptyHeader, EmptyTitle } from "~/components/ui/empty";
import {
  Select,
  SelectItem,
  SelectPopup,
  SelectTrigger,
  SelectValue,
} from "~/components/ui/select";
import {
  Sheet,
  SheetDescription,
  SheetHeader,
  SheetPopup,
  SheetTitle,
} from "~/components/ui/sheet";
import { Spinner } from "~/components/ui/spinner";
import { toastManager } from "~/components/ui/toast";
import { agySwarmEnvironment } from "~/state/agySwarm";
import { useAtomCommand } from "~/state/use-atom-command";
import { useOrchestrationCommand } from "~/state/use-orchestration-command";

const LAND_STRATEGY_LABELS: Readonly<Record<AgySwarmLandStrategy, string | Msg>> = {
  merge: msg("Merge"),
  squash: msg("Squash"),
  "cherry-pick": msg("Cherry-pick"),
};

function uniqueResolverName(swarm: AgySwarmSnapshot, targetName: string): string {
  const existing = new Set(swarm.members.map((member) => member.name));
  const base = `resolve-${targetName}`
    .replace(/[^a-z0-9_-]/giu, "-")
    .toLowerCase()
    .slice(0, 34);
  if (!existing.has(base)) return base;
  for (let i = 2; i < 99; i += 1) {
    const candidate = `${base}-${i}`.slice(0, 40);
    if (!existing.has(candidate)) return candidate;
  }
  return `resolver-${Date.now() % 10000}`;
}

export function SwarmConsolidateWorktreesDrawer(props: {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly swarm: AgySwarmSnapshot;
  readonly threadRef: ScopedThreadRef;
}) {
  const gt = useGT();
  const resolve = useMessages();
  const [strategy, setStrategy] = useState<AgySwarmLandStrategy>("merge");
  const [killAfter, setKillAfter] = useState(true);
  const [previewState, setPreviewState] = useState<{
    readonly requestKey: string | null;
    readonly error: string | null;
    readonly preview: AgySwarmWorktreePreviewResult | null;
  }>({
    requestKey: null,
    error: null,
    preview: null,
  });
  const [orderedNames, setOrderedNames] = useState<ReadonlyArray<string>>([]);
  const [requestedOrder, setRequestedOrder] = useState<ReadonlyArray<string> | null>(null);
  const [selectedNames, setSelectedNames] = useState<ReadonlySet<string>>(() => new Set());
  const [landing, setLanding] = useState(false);
  const [batchResult, setBatchResult] = useState<AgySwarmLandBatchResult | null>(null);
  const [spawningResolverFor, setSpawningResolverFor] = useState<string | null>(null);
  const [refreshToken, setRefreshToken] = useState(0);

  const canPreview = useAtomValue(
    agySwarmEnvironment.worktreePreview.permissionAtom(props.threadRef.environmentId),
  );
  const canLandBatch = useAtomValue(
    agySwarmEnvironment.landBatch.permissionAtom(props.threadRef.environmentId),
  );
  const canAddWorker = useAtomValue(
    agySwarmEnvironment.add.permissionAtom(props.threadRef.environmentId),
  );

  const runPreview = useAtomCommand(agySwarmEnvironment.worktreePreview, {
    label: "preview swarm worktrees",
    reportFailure: false,
  });
  const runLandBatch = useOrchestrationCommand(agySwarmEnvironment.landBatch, {
    label: "land clean swarm worktrees",
  });
  const addResolverWorker = useOrchestrationCommand(agySwarmEnvironment.add, {
    label: "spawn conflict resolver worker",
  });

  const requestedOrderKey = requestedOrder ? requestedOrder.join(",") : "";
  const requestKey =
    props.open && canPreview
      ? `${props.threadRef.environmentId}:${props.threadRef.threadId}:${strategy}:${requestedOrderKey}:${refreshToken}`
      : null;

  const loadPreview = useEffectEvent((activeKey: string, isCancelled: () => boolean) => {
    void runPreview({
      environmentId: props.threadRef.environmentId,
      input: {
        threadId: props.threadRef.threadId,
        strategy,
        ...(requestedOrder && requestedOrder.length > 0 ? { names: requestedOrder } : {}),
      },
    }).then((result) => {
      if (isCancelled()) return;
      if (result._tag === "Failure") {
        if (isAtomCommandInterrupted(result)) return;
        setPreviewState((current) => ({
          requestKey: activeKey,
          preview: current.preview,
          error:
            thrownErrorMessage(squashAtomCommandFailure(result), resolve) ??
            gt`Could not preview worktrees.`,
        }));
        return;
      }
      setPreviewState({
        requestKey: activeKey,
        error: null,
        preview: result.value,
      });
      const nextNames = result.value.items.map((item) => item.name);
      setOrderedNames(nextNames);
      setSelectedNames(
        new Set(result.value.items.filter((item) => item.clean).map((item) => item.name)),
      );
    });
  });

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- runs live git worktree preview when consolidation drawer opens or strategy refreshes
  useEffect(() => {
    if (requestKey === null) return;
    let cancelled = false;
    loadPreview(requestKey, () => cancelled);
    return () => {
      cancelled = true;
    };
  }, [requestKey]);

  const loading = requestKey !== null && previewState.requestKey !== requestKey;
  const error = previewState.error;
  const preview = previewState.preview;

  const itemByName = new Map(preview?.items.map((item) => [item.name, item]) ?? []);
  const orderedItems: AgySwarmWorktreePreviewItem[] = orderedNames
    .map((name) => itemByName.get(name))
    .filter((item): item is AgySwarmWorktreePreviewItem => item !== undefined);

  const selectedCleanNames = orderedItems
    .filter((item) => selectedNames.has(item.name) && item.clean)
    .map((item) => item.name);

  const moveItem = (index: number, delta: -1 | 1) => {
    const target = index + delta;
    if (target < 0 || target >= orderedNames.length) return;
    const copy = [...orderedNames];
    const current = copy[index]!;
    copy[index] = copy[target]!;
    copy[target] = current;
    setOrderedNames(copy);
    setRequestedOrder(copy);
  };

  const toggleSelected = (name: string) => {
    setSelectedNames((current) => {
      const next = new Set(current);
      if (next.has(name)) next.delete(name);
      else next.add(name);
      return next;
    });
  };

  const handleLandAllClean = async () => {
    if (!canLandBatch || landing || selectedCleanNames.length === 0) return;
    setLanding(true);
    setBatchResult(null);
    const result = await runLandBatch({
      environmentId: props.threadRef.environmentId,
      input: {
        threadId: props.threadRef.threadId,
        names: selectedCleanNames,
        strategy,
        killAfter,
        stopOnConflict: true,
      },
    });
    setLanding(false);
    if (result._tag === "Failure") {
      if (isAtomCommandInterrupted(result)) return;
      toastManager.add({
        type: "error",
        title: gt`Consolidation failed`,
        description:
          thrownErrorMessage(squashAtomCommandFailure(result), resolve) ?? gt`Try again.`,
      });
      return;
    }
    setBatchResult(result.value);
    toastManager.add({
      type: result.value.failedName ? "warning" : "success",
      title: result.value.failedName
        ? gt`Landed ${{ count: result.value.landedNames.length }} branches; stopped on conflict`
        : gt`Landed ${{ count: result.value.landedNames.length }} branches cleanly`,
      description: result.value.message,
    });
    if (killAfter && result.value.landedNames.length > 0) {
      const retired = new Set(result.value.landedNames);
      setRequestedOrder((current) => {
        if (current === null) return null;
        const remaining = current.filter((name) => !retired.has(name));
        return remaining.length > 0 ? remaining : null;
      });
    }
    setRefreshToken((count) => count + 1);
  };

  const handleSpawnResolver = async (item: AgySwarmWorktreePreviewItem) => {
    if (!canAddWorker || spawningResolverFor !== null) return;
    setSpawningResolverFor(item.name);
    const resolverName = uniqueResolverName(props.swarm, item.name);
    const conflictSummary =
      item.conflicts.length > 0 ? item.conflicts.join(", ") : gt`branch merge conflicts`;
    const result = await addResolverWorker({
      environmentId: props.threadRef.environmentId,
      input: {
        threadId: props.threadRef.threadId,
        name: resolverName,
        workspace: "inherit",
        brief: `Resolve merge conflicts between branch ${item.branch} (owned by @${item.name}) and ${item.baseBranch}. Conflicted files: ${conflictSummary}. Reconcile changes carefully, run targeted verification, and report back to @coordinator when clean to land.`,
      },
    });
    setSpawningResolverFor(null);
    if (result._tag === "Failure") {
      if (isAtomCommandInterrupted(result)) return;
      toastManager.add({
        type: "error",
        title: gt`Could not spawn conflict resolver`,
        description:
          thrownErrorMessage(squashAtomCommandFailure(result), resolve) ?? gt`Try again.`,
      });
      return;
    }
    toastManager.add({
      type: "success",
      title: gt`Spawned @${{ name: resolverName }}`,
      description: result.value.message,
    });
  };

  return (
    <Sheet open={props.open} onOpenChange={props.onOpenChange}>
      <SheetPopup side="right" className="max-w-2xl">
        <SheetHeader>
          <div className="flex items-center justify-between gap-2 pe-8">
            <SheetTitle>
              <T>Consolidate worktrees</T>
            </SheetTitle>
            <Button
              type="button"
              variant="outline"
              size="micro"
              disabled={loading || !canPreview}
              data-testid="swarm-consolidate-refresh"
              onClick={() => setRefreshToken((count) => count + 1)}
            >
              <RefreshCwIcon />
              <T>Refresh preview</T>
            </Button>
          </div>
          <SheetDescription>
            <T>
              Preview conflict status across worker branches, set landing order, and land clean
              worktrees safely.
            </T>
          </SheetDescription>
        </SheetHeader>

        <div
          className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto px-6 pb-6"
          data-testid="swarm-consolidate-drawer"
        >
          <div className="flex flex-wrap items-center gap-3 rounded-lg border border-border/60 bg-muted/20 p-3">
            <div className="flex items-center gap-2">
              <span className="text-xs font-medium text-foreground">
                <T>Strategy</T>
              </span>
              <Select
                value={strategy}
                disabled={landing}
                onValueChange={(value) => {
                  if (value === "merge" || value === "squash" || value === "cherry-pick") {
                    setStrategy(value);
                  }
                }}
              >
                <SelectTrigger size="sm" aria-label={gt`Landing strategy`}>
                  <SelectValue>{resolve(LAND_STRATEGY_LABELS[strategy])}</SelectValue>
                </SelectTrigger>
                <SelectPopup>
                  {AGY_SWARM_LAND_STRATEGIES.map((option) => (
                    <SelectItem key={option} value={option}>
                      {resolve(LAND_STRATEGY_LABELS[option])}
                    </SelectItem>
                  ))}
                </SelectPopup>
              </Select>
            </div>

            <label className="flex items-center gap-2 text-xs text-foreground">
              <Checkbox
                checked={killAfter}
                disabled={landing}
                onCheckedChange={(checked) => setKillAfter(checked === true)}
              />
              <span>
                <T>Retire workers after landing</T>
              </span>
            </label>

            {canLandBatch ? (
              <Button
                type="button"
                variant="default"
                size="xs"
                className="ms-auto"
                disabled={
                  landing ||
                  loading ||
                  selectedCleanNames.length === 0 ||
                  preview?.coordinatorDirty === true
                }
                data-testid="swarm-consolidate-land-clean"
                onClick={() => void handleLandAllClean()}
              >
                <GitBranchIcon />
                {landing ? (
                  <T>Landing…</T>
                ) : (
                  <T>
                    Land All Clean (<Var>{selectedCleanNames.length}</Var>)
                  </T>
                )}
              </Button>
            ) : null}
          </div>

          {preview?.coordinatorDirty ? (
            <Alert variant="warning" data-testid="swarm-consolidate-coordinator-dirty">
              <AlertTriangleIcon />
              <AlertTitle>
                <T>Coordinator workspace has uncommitted changes</T>
              </AlertTitle>
              <AlertDescription>
                <T>Commit or stash coordinator edits before landing branches:</T>{" "}
                <span className="font-mono text-2xs">
                  {preview.coordinatorDirtyFiles.join(", ")}
                </span>
              </AlertDescription>
            </Alert>
          ) : null}

          {error ? (
            <Alert variant="error">
              <AlertTriangleIcon />
              <AlertTitle>
                <T>Preview failed</T>
              </AlertTitle>
              <AlertDescription>{error}</AlertDescription>
            </Alert>
          ) : null}

          {batchResult ? (
            <div
              className="flex flex-col gap-1.5 rounded-lg border border-border/70 bg-card/70 p-3 text-xs"
              data-testid="swarm-consolidate-batch-result"
            >
              <div className="font-semibold text-foreground">{batchResult.message}</div>
              <ul className="flex flex-col gap-1">
                {batchResult.results.map((entry) => (
                  <li key={entry.name} className="flex items-center gap-2 font-mono text-2xs">
                    {entry.landed ? (
                      <CheckCircle2Icon className="size-3.5 shrink-0 text-success-foreground" />
                    ) : (
                      <XCircleIcon className="size-3.5 shrink-0 text-destructive-foreground" />
                    )}
                    <span>@{entry.name}</span>
                    <span className="text-muted-foreground">{entry.message}</span>
                  </li>
                ))}
              </ul>
            </div>
          ) : null}

          {loading && !preview ? (
            <div className="flex items-center gap-2 py-8 text-xs text-muted-foreground">
              <Spinner size="sm" />
              <span>
                <T>Checking worker branches…</T>
              </span>
            </div>
          ) : orderedItems.length === 0 ? (
            <Empty size="compact">
              <EmptyHeader>
                <EmptyTitle>
                  <T>No worktree branches to consolidate</T>
                </EmptyTitle>
                <EmptyDescription>
                  <T>Active isolated worktree workers will appear here once spawned.</T>
                </EmptyDescription>
              </EmptyHeader>
            </Empty>
          ) : (
            <ul className="flex flex-col gap-2" data-testid="swarm-consolidate-list">
              {orderedItems.map((item, index) => {
                const checked = selectedNames.has(item.name);
                return (
                  <li
                    key={item.name}
                    data-testid={`swarm-consolidate-item-${item.name}`}
                    className="flex flex-col gap-2 rounded-xl border border-border/65 bg-card/55 p-3"
                  >
                    <div className="flex flex-wrap items-center gap-2">
                      <Checkbox
                        checked={checked}
                        disabled={!item.clean || landing}
                        aria-label={gt`Select @${{ name: item.name }}`}
                        onCheckedChange={() => toggleSelected(item.name)}
                      />
                      <span className="font-mono text-xs font-semibold text-foreground">
                        @{item.name}
                      </span>
                      <Badge variant={item.clean ? "success" : "error"} size="sm">
                        {item.clean ? <T>Clean</T> : <T>Conflict</T>}
                      </Badge>
                      <Badge variant="outline" size="sm">
                        {item.previewMethod}
                      </Badge>
                      {item.dirty ? (
                        <Badge variant="warning" size="sm">
                          <T>Dirty</T>
                        </Badge>
                      ) : null}
                      <span className="font-mono text-2xs tabular-nums text-muted-foreground">
                        {gt`${{ count: item.aheadCommits }} commits`} ·{" "}
                        {gt`${{ files: item.diffStat.filesChanged }} files`} (
                        <span className="text-success-foreground">+{item.diffStat.insertions}</span>
                        /
                        <span className="text-destructive-foreground">
                          -{item.diffStat.deletions}
                        </span>
                        )
                      </span>
                      <div className="ms-auto flex items-center gap-0.5">
                        <Button
                          type="button"
                          variant="ghost-muted"
                          size="icon-micro"
                          disabled={index === 0 || landing}
                          data-testid={`swarm-consolidate-move-up-${item.name}`}
                          aria-label={gt`Move @${{ name: item.name }} up`}
                          onClick={() => moveItem(index, -1)}
                        >
                          <ArrowUpIcon />
                        </Button>
                        <Button
                          type="button"
                          variant="ghost-muted"
                          size="icon-micro"
                          disabled={index === orderedItems.length - 1 || landing}
                          data-testid={`swarm-consolidate-move-down-${item.name}`}
                          aria-label={gt`Move @${{ name: item.name }} down`}
                          onClick={() => moveItem(index, 1)}
                        >
                          <ArrowDownIcon />
                        </Button>
                      </div>
                    </div>

                    <div className="font-mono text-2xs text-muted-foreground">
                      {item.branch} → {item.baseBranch}
                    </div>

                    {item.dirty && item.dirtyFiles.length > 0 ? (
                      <div className="rounded-md border border-warning/40 bg-warning/10 px-2.5 py-1.5 font-mono text-2xs text-warning-foreground">
                        <T>Uncommitted:</T> {item.dirtyFiles.join(", ")}
                      </div>
                    ) : null}

                    {item.conflicts.length > 0 ? (
                      <div className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-destructive/40 bg-destructive/10 px-2.5 py-1.5 text-2xs text-destructive-foreground">
                        <span className="min-w-0 font-mono">
                          <T>Conflicts:</T> {item.conflicts.join(", ")}
                        </span>
                        {canAddWorker ? (
                          <Button
                            type="button"
                            variant="outline"
                            size="micro"
                            disabled={spawningResolverFor !== null}
                            data-testid={`swarm-consolidate-resolve-${item.name}`}
                            onClick={() => void handleSpawnResolver(item)}
                          >
                            <WrenchIcon />
                            {spawningResolverFor === item.name ? (
                              <T>Spawning…</T>
                            ) : (
                              <T>Spawn Conflict Resolver</T>
                            )}
                          </Button>
                        ) : null}
                      </div>
                    ) : null}

                    {item.error ? (
                      <p className="text-2xs text-destructive-foreground">{item.error}</p>
                    ) : null}
                  </li>
                );
              })}
            </ul>
          )}
        </div>
      </SheetPopup>
    </Sheet>
  );
}
