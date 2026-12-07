import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import {
  AGY_BOT_MEMORY_CATEGORIES,
  AGY_BOT_MEMORY_TAGS_MAX_COUNT,
  type AgyBotMemoryCategory,
  type AgySwarmApplyLearningsResult,
  type AgySwarmConsolidationProposal,
  type AgySwarmConsolidationProposedMemory,
  type AgySwarmConsolidationProposedPlaybook,
  type AgySwarmConsolidationTarget,
  type BotId,
  type EnvironmentId,
  type ThreadId,
} from "@t3tools/contracts";
import { msg, part, plural, T, useGT, useMessages, Var, type Msg } from "gt-react";
import {
  AlertTriangleIcon,
  BookOpenIcon,
  BrainIcon,
  CheckIcon,
  FileTextIcon,
  PinIcon,
  RefreshCwIcon,
  XIcon,
} from "lucide-react";
import { useEffect, useEffectEvent, useId, useState } from "react";

import { Alert, AlertDescription, AlertTitle } from "~/components/ui/alert";
import { Badge } from "~/components/ui/badge";
import { Button } from "~/components/ui/button";
import { Checkbox } from "~/components/ui/checkbox";
import {
  Dialog,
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
import { Spinner } from "~/components/ui/spinner";
import { Switch } from "~/components/ui/switch";
import { Textarea } from "~/components/ui/textarea";
import { toastManager } from "~/components/ui/toast";
import { appAtomRegistry } from "~/rpc/atomRegistry";
import { useApplySwarmLearnings, useDistillSwarmLearnings } from "~/state/agySwarm";
import { refreshBotManageLists } from "~/state/bots";

const MEMORY_CATEGORY_LABELS: Readonly<Record<AgyBotMemoryCategory, string | Msg>> = {
  learned_fact: msg({ context: "bot memory category" })`Learned fact`,
  preference: msg({ context: "bot memory category" })`Preference`,
  project_context: msg({ context: "bot memory category" })`Project context`,
  operational_history: msg({ context: "bot memory category" })`Operational history`,
};

function parseTagsInput(raw: string): string[] {
  const seen = new Set<string>();
  const tags: string[] = [];
  for (const segment of raw.split(",")) {
    const trimmed = segment.trim();
    if (trimmed.length === 0 || seen.has(trimmed)) continue;
    seen.add(trimmed);
    tags.push(trimmed);
    if (tags.length >= AGY_BOT_MEMORY_TAGS_MAX_COUNT) break;
  }
  return tags;
}

function buildTagDraftsMap(
  targets: readonly AgySwarmConsolidationTarget[],
): Readonly<Record<string, string>> {
  const map: Record<string, string> = {};
  for (const target of targets) {
    for (const memory of target.proposedMemories) {
      map[`${target.botId}:${memory.tempId}`] = memory.tags.join(", ");
    }
  }
  return map;
}

function countSelectedItems(targets: readonly AgySwarmConsolidationTarget[]): {
  readonly memories: number;
  readonly playbooks: number;
  readonly total: number;
} {
  let memories = 0;
  let playbooks = 0;
  for (const target of targets) {
    for (const memory of target.proposedMemories) {
      if (memory.selected) memories += 1;
    }
    for (const playbook of target.proposedPlaybooks) {
      if (playbook.selected) playbooks += 1;
    }
  }
  return { memories, playbooks, total: memories + playbooks };
}

export interface AgyConsolidationModalProps {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly swarmTitle: string;
  readonly proposalId?: string | undefined;
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly onApplied?: ((result: AgySwarmApplyLearningsResult) => void) | undefined;
}

export function AgyConsolidationModal({
  environmentId,
  threadId,
  swarmTitle,
  proposalId,
  open,
  onOpenChange,
  onApplied,
}: AgyConsolidationModalProps) {
  const gt = useGT();
  const resolve = useMessages();
  const idBase = useId();

  const distillAction = useDistillSwarmLearnings(environmentId);
  const applyAction = useApplySwarmLearnings(environmentId);

  const [distillToken, setDistillToken] = useState(0);
  const [forceRegenerateNext, setForceRegenerateNext] = useState(false);
  const [loadedState, setLoadedState] = useState<{
    readonly requestKey: string | null;
    readonly proposal: AgySwarmConsolidationProposal | null;
    readonly error: string | null;
  }>({
    requestKey: null,
    proposal: null,
    error: null,
  });
  const [draftTargets, setDraftTargets] = useState<readonly AgySwarmConsolidationTarget[]>([]);
  const [tagDrafts, setTagDrafts] = useState<Readonly<Record<string, string>>>({});
  const [submitting, setSubmitting] = useState<"apply" | "dismiss" | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);

  const requestKey =
    open && distillAction.allowed
      ? `${environmentId}:${threadId}:${proposalId ?? "latest"}:${distillToken}:${forceRegenerateNext ? "force" : "reuse"}`
      : null;

  const fetchProposal = useEffectEvent(
    (activeKey: string, forceRegenerate: boolean, isCancelled: () => boolean) => {
      void distillAction
        .run({
          threadId,
          ...(!forceRegenerate && proposalId !== undefined ? { proposalId } : {}),
          ...(forceRegenerate ? { forceRegenerate: true } : {}),
        })
        .then((result) => {
          if (isCancelled()) return;
          if (result._tag === "Failure") {
            if (isAtomCommandInterrupted(result)) return;
            setLoadedState((current) => ({
              requestKey: activeKey,
              proposal: current.proposal,
              error:
                thrownErrorMessage(squashAtomCommandFailure(result), resolve) ??
                gt`Could not distill swarm learnings.`,
            }));
            return;
          }
          const nextProposal = result.value.proposal;
          setLoadedState({
            requestKey: activeKey,
            proposal: nextProposal,
            error: null,
          });
          setDraftTargets(nextProposal.targets);
          setTagDrafts(buildTagDraftsMap(nextProposal.targets));
          setActionError(null);
        });
    },
  );

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- fetches or re-distills the consolidation proposal from server when modal opens or user clicks Re-distill
  useEffect(() => {
    if (requestKey === null) return;
    let cancelled = false;
    fetchProposal(requestKey, forceRegenerateNext, () => cancelled);
    return () => {
      cancelled = true;
    };
  }, [requestKey, forceRegenerateNext]);

  const loading = requestKey !== null && loadedState.requestKey !== requestKey;
  const proposal = loadedState.proposal;
  const loadError = loadedState.error;
  const busy = loading || submitting !== null;
  const isClosedProposal =
    proposal !== null && (proposal.status === "applied" || proposal.status === "dismissed");
  const selectedCounts = countSelectedItems(draftTargets);

  const updateMemory = (
    botId: BotId,
    tempId: string,
    updater: (memory: AgySwarmConsolidationProposedMemory) => AgySwarmConsolidationProposedMemory,
  ) => {
    setDraftTargets((current) =>
      current.map((target) =>
        target.botId !== botId
          ? target
          : {
              ...target,
              proposedMemories: target.proposedMemories.map((memory) =>
                memory.tempId === tempId ? updater(memory) : memory,
              ),
            },
      ),
    );
  };

  const updatePlaybook = (
    botId: BotId,
    tempId: string,
    updater: (
      playbook: AgySwarmConsolidationProposedPlaybook,
    ) => AgySwarmConsolidationProposedPlaybook,
  ) => {
    setDraftTargets((current) =>
      current.map((target) =>
        target.botId !== botId
          ? target
          : {
              ...target,
              proposedPlaybooks: target.proposedPlaybooks.map((playbook) =>
                playbook.tempId === tempId ? updater(playbook) : playbook,
              ),
            },
      ),
    );
  };

  const setBotSelectionAll = (botId: BotId, selected: boolean) => {
    setDraftTargets((current) =>
      current.map((target) =>
        target.botId !== botId
          ? target
          : {
              ...target,
              proposedMemories: target.proposedMemories.map((memory) => ({
                ...memory,
                selected,
              })),
              proposedPlaybooks: target.proposedPlaybooks.map((playbook) => ({
                ...playbook,
                selected,
              })),
            },
      ),
    );
  };

  const handleRedistill = () => {
    if (busy || !distillAction.allowed) return;
    setActionError(null);
    setForceRegenerateNext(true);
    setDistillToken((count) => count + 1);
  };

  const handleApplySelected = async () => {
    if (busy || !applyAction.allowed || proposal === null || selectedCounts.total === 0) return;
    setSubmitting("apply");
    setActionError(null);

    const targetsPayload = draftTargets.map((target) => ({
      botId: target.botId,
      memories: target.proposedMemories.map((memory) => {
        const rawTags = tagDrafts[`${target.botId}:${memory.tempId}`];
        return {
          ...memory,
          title: memory.title.trim() || memory.title,
          content: memory.content.trim() || memory.content,
          tags: rawTags !== undefined ? parseTagsInput(rawTags) : memory.tags,
        };
      }),
      playbooks: target.proposedPlaybooks.map((playbook) => ({
        ...playbook,
        slug: playbook.slug.trim() || playbook.slug,
        title: playbook.title.trim() || playbook.title,
        description:
          playbook.description !== null && playbook.description.trim().length > 0
            ? playbook.description.trim()
            : null,
        content: playbook.content.trim() || playbook.content,
      })),
    }));

    const result = await applyAction.run({
      threadId,
      proposalId: proposal.id,
      targets: targetsPayload,
    });

    setSubmitting(null);

    if (result._tag === "Failure") {
      if (isAtomCommandInterrupted(result)) return;
      setActionError(
        thrownErrorMessage(squashAtomCommandFailure(result), resolve) ??
          gt`Could not apply selected learnings. Try again.`,
      );
      return;
    }

    const applied = result.value;
    for (const updatedBotId of applied.updatedBotIds) {
      refreshBotManageLists(appAtomRegistry, updatedBotId, ["memory", "playbooks"]);
    }

    toastManager.add({
      type: "success",
      title: gt`Learnings applied`,
      description: gt`Saved ${{ memories: applied.appliedMemoriesCount }} memories and ${{ playbooks: applied.appliedPlaybooksCount }} playbooks.`,
    });

    setLoadedState((current) => ({
      ...current,
      proposal: applied.proposal,
    }));
    onApplied?.(applied);
    onOpenChange(false);
  };

  const handleDismiss = async () => {
    if (busy || !applyAction.allowed || proposal === null || proposal.status === "applied") return;
    setSubmitting("dismiss");
    setActionError(null);

    const result = await applyAction.run({
      threadId,
      proposalId: proposal.id,
      dismiss: true,
    });

    setSubmitting(null);

    if (result._tag === "Failure") {
      if (isAtomCommandInterrupted(result)) return;
      setActionError(
        thrownErrorMessage(squashAtomCommandFailure(result), resolve) ??
          gt`Could not dismiss consolidation proposal. Try again.`,
      );
      return;
    }

    toastManager.add({
      type: "info",
      title: gt`Consolidation dismissed`,
      description: gt`You can re-distill learnings anytime from the swarm overview.`,
    });

    setLoadedState((current) => ({
      ...current,
      proposal: result.value.proposal,
    }));
    onApplied?.(result.value);
    onOpenChange(false);
  };

  const handleModalOpenChange = (nextOpen: boolean) => {
    if (!nextOpen) {
      setForceRegenerateNext(false);
    }
    onOpenChange(nextOpen);
  };

  return (
    <Dialog open={open} onOpenChange={handleModalOpenChange}>
      <DialogPopup className="max-w-3xl" data-testid="agy-consolidation-modal">
        <DialogHeader>
          <div className="flex flex-wrap items-center gap-2 pe-8">
            <BrainIcon aria-hidden className="size-4 text-muted-foreground" />
            <DialogTitle>
              <T>
                Consolidate learnings: <Var>{proposal?.swarmTitle || swarmTitle}</Var>
              </T>
            </DialogTitle>
            {proposal !== null ? (
              <Badge
                size="sm"
                variant={
                  proposal.status === "applied"
                    ? "success"
                    : proposal.status === "dismissed"
                      ? "secondary"
                      : "info"
                }
              >
                {proposal.status === "applied"
                  ? gt`Applied`
                  : proposal.status === "dismissed"
                    ? gt`Dismissed`
                    : gt`Pending review`}
              </Badge>
            ) : null}
          </div>
          <DialogDescription>
            <T>
              Review, edit, and apply distilled memories and playbooks back to each participating
              bot.
            </T>
          </DialogDescription>
        </DialogHeader>

        <DialogPanel>
          <div className="flex flex-col gap-4">
            {!distillAction.allowed ? (
              <Alert variant="warning">
                <AlertTriangleIcon aria-hidden />
                <AlertTitle>
                  <T>Permission required</T>
                </AlertTitle>
                <AlertDescription>
                  <T>
                    You do not have permission to distill or apply swarm learnings on this
                    environment.
                  </T>
                </AlertDescription>
              </Alert>
            ) : null}

            {loading ? (
              <div
                className="flex flex-col items-center justify-center gap-2 py-10 text-xs text-muted-foreground"
                data-testid="consolidation-loading"
              >
                <Spinner />
                <span>
                  <T>Distilling learnings from swarm outcomes…</T>
                </span>
              </div>
            ) : null}

            {!loading && loadError !== null ? (
              <Alert variant="error" data-testid="consolidation-load-error">
                <AlertTriangleIcon aria-hidden />
                <AlertDescription>{loadError}</AlertDescription>
              </Alert>
            ) : null}

            {!loading && loadError === null && proposal !== null && draftTargets.length === 0 ? (
              <Empty>
                <EmptyHeader>
                  <EmptyTitle>
                    <T>No participating persistent bots</T>
                  </EmptyTitle>
                  <EmptyDescription>
                    <T>
                      This swarm had no persistent bots to receive consolidated memories or
                      playbooks.
                    </T>
                  </EmptyDescription>
                </EmptyHeader>
              </Empty>
            ) : null}

            {!loading && draftTargets.length > 0 ? (
              <div className="flex flex-col gap-4" data-testid="consolidation-targets">
                {draftTargets.map((target) => {
                  const targetMemorySelected = target.proposedMemories.filter(
                    (memory) => memory.selected,
                  ).length;
                  const targetPlaybookSelected = target.proposedPlaybooks.filter(
                    (playbook) => playbook.selected,
                  ).length;
                  const hasAnyItems =
                    target.proposedMemories.length > 0 || target.proposedPlaybooks.length > 0;

                  return (
                    <section
                      key={target.botId}
                      data-testid={`consolidation-bot-${target.botId}`}
                      className="flex flex-col gap-3 rounded-lg border border-border/80 bg-card/40 p-3"
                    >
                      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border/60 pb-2">
                        <div className="flex items-center gap-2">
                          <span className="text-sm font-semibold text-foreground">
                            {target.botName}
                          </span>
                          <Badge size="sm" variant="secondary">
                            {gt`${plural(
                              { count: targetMemorySelected },
                              {
                                one: part`${{ count: targetMemorySelected }} memory`,
                                other: part`${{ count: targetMemorySelected }} memories`,
                              },
                            )}`}
                          </Badge>
                          <Badge size="sm" variant="outline">
                            {gt`${plural(
                              { count: targetPlaybookSelected },
                              {
                                one: part`${{ count: targetPlaybookSelected }} playbook`,
                                other: part`${{ count: targetPlaybookSelected }} playbooks`,
                              },
                            )}`}
                          </Badge>
                        </div>

                        {hasAnyItems && !isClosedProposal ? (
                          <div className="flex items-center gap-1.5">
                            <Button
                              size="xs"
                              variant="ghost"
                              disabled={busy}
                              onClick={() => setBotSelectionAll(target.botId, true)}
                            >
                              <T>Select all</T>
                            </Button>
                            <Button
                              size="xs"
                              variant="ghost"
                              disabled={busy}
                              onClick={() => setBotSelectionAll(target.botId, false)}
                            >
                              <T>Clear</T>
                            </Button>
                          </div>
                        ) : null}
                      </div>

                      {target.proposedMemories.length > 0 ? (
                        <div className="flex flex-col gap-2">
                          <div className="flex items-center gap-1.5 text-xs font-medium text-muted-foreground">
                            <BrainIcon aria-hidden className="size-3.5" />
                            <span>
                              <T>Proposed memories</T>
                            </span>
                          </div>
                          {target.proposedMemories.map((memory) => {
                            const draftKey = `${target.botId}:${memory.tempId}`;
                            const checkId = `${idBase}-mem-${draftKey}`;
                            const pinId = `${idBase}-pin-${draftKey}`;
                            const catId = `${idBase}-cat-${draftKey}`;
                            const tagsValue = tagDrafts[draftKey] ?? memory.tags.join(", ");

                            return (
                              <div
                                key={memory.tempId}
                                data-testid={`consolidation-memory-${memory.tempId}`}
                                className="flex flex-col gap-2 rounded-md border border-border/70 bg-background/70 p-2.5"
                              >
                                <div className="flex flex-wrap items-center gap-2">
                                  <Checkbox
                                    id={checkId}
                                    checked={memory.selected}
                                    disabled={busy || isClosedProposal}
                                    aria-label={gt`Select memory ${{ title: memory.title }}`}
                                    onCheckedChange={(checked) =>
                                      updateMemory(target.botId, memory.tempId, (current) => ({
                                        ...current,
                                        selected: checked === true,
                                      }))
                                    }
                                  />
                                  <div className="min-w-0 flex-1">
                                    <Input
                                      size="sm"
                                      value={memory.title}
                                      disabled={busy || isClosedProposal}
                                      aria-label={gt`Memory title`}
                                      onChange={(event) => {
                                        const nextTitle = event.currentTarget.value;
                                        updateMemory(target.botId, memory.tempId, (current) => ({
                                          ...current,
                                          title: nextTitle,
                                        }));
                                      }}
                                    />
                                  </div>
                                  <Select
                                    value={memory.category}
                                    disabled={busy || isClosedProposal}
                                    onValueChange={(value) => {
                                      if (
                                        value === "learned_fact" ||
                                        value === "preference" ||
                                        value === "project_context" ||
                                        value === "operational_history"
                                      ) {
                                        updateMemory(target.botId, memory.tempId, (current) => ({
                                          ...current,
                                          category: value,
                                        }));
                                      }
                                    }}
                                  >
                                    <SelectTrigger id={catId} size="sm">
                                      <SelectValue>
                                        {resolve(MEMORY_CATEGORY_LABELS[memory.category])}
                                      </SelectValue>
                                    </SelectTrigger>
                                    <SelectPopup>
                                      {AGY_BOT_MEMORY_CATEGORIES.map((category) => (
                                        <SelectItem key={category} value={category}>
                                          {resolve(MEMORY_CATEGORY_LABELS[category])}
                                        </SelectItem>
                                      ))}
                                    </SelectPopup>
                                  </Select>
                                  <div className="flex items-center gap-1.5">
                                    <PinIcon
                                      aria-hidden
                                      className="size-3.5 text-muted-foreground"
                                    />
                                    <Label htmlFor={pinId}>
                                      <T>Pinned</T>
                                    </Label>
                                    <Switch
                                      id={pinId}
                                      size="sm"
                                      checked={memory.pinned}
                                      disabled={busy || isClosedProposal}
                                      onCheckedChange={(checked) =>
                                        updateMemory(target.botId, memory.tempId, (current) => ({
                                          ...current,
                                          pinned: checked === true,
                                        }))
                                      }
                                    />
                                  </div>
                                </div>

                                <Textarea
                                  rows={2}
                                  value={memory.content}
                                  disabled={busy || isClosedProposal}
                                  aria-label={gt`Memory content`}
                                  onChange={(event) => {
                                    const nextContent = event.currentTarget.value;
                                    updateMemory(target.botId, memory.tempId, (current) => ({
                                      ...current,
                                      content: nextContent,
                                    }));
                                  }}
                                />

                                <div className="flex items-center gap-2">
                                  <span className="shrink-0 text-2xs font-medium text-muted-foreground">
                                    <T>Tags</T>
                                  </span>
                                  <div className="min-w-0 flex-1">
                                    <Input
                                      size="sm"
                                      value={tagsValue}
                                      disabled={busy || isClosedProposal}
                                      placeholder={gt`comma-separated tags`}
                                      aria-label={gt`Memory tags`}
                                      onChange={(event) => {
                                        const nextRaw = event.currentTarget.value;
                                        setTagDrafts((current) => ({
                                          ...current,
                                          [draftKey]: nextRaw,
                                        }));
                                        updateMemory(target.botId, memory.tempId, (current) => ({
                                          ...current,
                                          tags: parseTagsInput(nextRaw),
                                        }));
                                      }}
                                    />
                                  </div>
                                </div>
                              </div>
                            );
                          })}
                        </div>
                      ) : null}

                      {target.proposedPlaybooks.length > 0 ? (
                        <div className="flex flex-col gap-2">
                          <div className="flex items-center gap-1.5 text-xs font-medium text-muted-foreground">
                            <BookOpenIcon aria-hidden className="size-3.5" />
                            <span>
                              <T>Proposed playbooks</T>
                            </span>
                          </div>
                          {target.proposedPlaybooks.map((playbook) => {
                            const checkId = `${idBase}-pb-${target.botId}-${playbook.tempId}`;
                            return (
                              <div
                                key={playbook.tempId}
                                data-testid={`consolidation-playbook-${playbook.tempId}`}
                                className="flex flex-col gap-2 rounded-md border border-border/70 bg-background/70 p-2.5"
                              >
                                <div className="flex flex-wrap items-center gap-2">
                                  <Checkbox
                                    id={checkId}
                                    checked={playbook.selected}
                                    disabled={busy || isClosedProposal}
                                    aria-label={gt`Select playbook ${{ title: playbook.title }}`}
                                    onCheckedChange={(checked) =>
                                      updatePlaybook(target.botId, playbook.tempId, (current) => ({
                                        ...current,
                                        selected: checked === true,
                                      }))
                                    }
                                  />
                                  <div className="min-w-0 flex-1">
                                    <Input
                                      size="sm"
                                      value={playbook.title}
                                      disabled={busy || isClosedProposal}
                                      aria-label={gt`Playbook title`}
                                      onChange={(event) => {
                                        const nextTitle = event.currentTarget.value;
                                        updatePlaybook(
                                          target.botId,
                                          playbook.tempId,
                                          (current) => ({
                                            ...current,
                                            title: nextTitle,
                                          }),
                                        );
                                      }}
                                    />
                                  </div>
                                  <div className="w-40 shrink-0">
                                    <Input
                                      size="sm"
                                      value={playbook.slug}
                                      disabled={busy || isClosedProposal}
                                      aria-label={gt`Playbook slug`}
                                      onChange={(event) => {
                                        const nextSlug = event.currentTarget.value;
                                        updatePlaybook(
                                          target.botId,
                                          playbook.tempId,
                                          (current) => ({
                                            ...current,
                                            slug: nextSlug,
                                          }),
                                        );
                                      }}
                                    />
                                  </div>
                                </div>

                                <Input
                                  size="sm"
                                  value={playbook.description ?? ""}
                                  disabled={busy || isClosedProposal}
                                  placeholder={gt`Short description (optional)`}
                                  aria-label={gt`Playbook description`}
                                  onChange={(event) => {
                                    const nextDescription = event.currentTarget.value;
                                    updatePlaybook(target.botId, playbook.tempId, (current) => ({
                                      ...current,
                                      description:
                                        nextDescription.length > 0 ? nextDescription : null,
                                    }));
                                  }}
                                />

                                <Textarea
                                  rows={3}
                                  value={playbook.content}
                                  disabled={busy || isClosedProposal}
                                  aria-label={gt`Playbook content`}
                                  onChange={(event) => {
                                    const nextContent = event.currentTarget.value;
                                    updatePlaybook(target.botId, playbook.tempId, (current) => ({
                                      ...current,
                                      content: nextContent,
                                    }));
                                  }}
                                />
                              </div>
                            );
                          })}
                        </div>
                      ) : null}

                      {target.artifactPaths.length > 0 ? (
                        <div className="flex flex-col gap-1 rounded-md border border-border/60 bg-muted/20 p-2">
                          <div className="flex items-center gap-1.5 text-2xs font-medium text-muted-foreground">
                            <FileTextIcon aria-hidden className="size-3.5" />
                            <span>
                              <T>Referenced artifacts</T>
                            </span>
                          </div>
                          <ul className="flex flex-wrap gap-1.5">
                            {target.artifactPaths.map((artifactPath) => (
                              <li
                                key={artifactPath}
                                className="rounded bg-background/80 px-1.5 py-0.5 font-mono text-2xs text-foreground"
                              >
                                {artifactPath}
                              </li>
                            ))}
                          </ul>
                        </div>
                      ) : null}
                    </section>
                  );
                })}
              </div>
            ) : null}

            {actionError !== null ? (
              <Alert variant="error" data-testid="consolidation-action-error">
                <AlertTriangleIcon aria-hidden />
                <AlertDescription>{actionError}</AlertDescription>
              </Alert>
            ) : null}
          </div>
        </DialogPanel>

        <DialogFooter>
          <div className="flex w-full flex-wrap items-center justify-between gap-2">
            <Button
              size="sm"
              variant="outline"
              disabled={busy || !distillAction.allowed}
              data-testid="consolidation-redistill-button"
              onClick={handleRedistill}
            >
              <RefreshCwIcon aria-hidden />
              <T>Re-distill</T>
            </Button>

            <div className="flex flex-wrap items-center gap-2">
              <DialogClose render={<Button size="sm" variant="ghost" disabled={busy} />}>
                <T>Close</T>
              </DialogClose>

              {proposal !== null && proposal.status === "pending" ? (
                <Button
                  size="sm"
                  variant="outline"
                  disabled={busy || !applyAction.allowed}
                  data-testid="consolidation-dismiss-button"
                  onClick={() => void handleDismiss()}
                >
                  <XIcon aria-hidden />
                  {submitting === "dismiss" ? <T>Dismissing…</T> : <T>Dismiss</T>}
                </Button>
              ) : null}

              {proposal !== null && proposal.status === "pending" ? (
                <Button
                  size="sm"
                  variant="default"
                  disabled={busy || !applyAction.allowed || selectedCounts.total === 0}
                  data-testid="consolidation-apply-button"
                  onClick={() => void handleApplySelected()}
                >
                  <CheckIcon aria-hidden />
                  {submitting === "apply" ? (
                    <T>Applying…</T>
                  ) : (
                    <T>
                      Apply Selected (<Var>{selectedCounts.total}</Var>)
                    </T>
                  )}
                </Button>
              ) : null}
            </div>
          </div>
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}
