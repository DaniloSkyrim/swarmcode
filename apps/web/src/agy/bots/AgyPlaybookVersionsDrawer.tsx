import { squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import type {
  AgyPlaybookVersion,
  AgyPlaybookVersionCreatedBy,
  BotId,
  BotPlaybook,
  EnvironmentId,
} from "@t3tools/contracts";
import { msg, T, useGT, useMessages, Var, type Msg } from "gt-react";
import { HistoryIcon, RotateCcwIcon, SaveIcon, WorkflowIcon } from "lucide-react";
import { useState } from "react";

import { Alert, AlertDescription } from "~/components/ui/alert";
import { Badge } from "~/components/ui/badge";
import { Button } from "~/components/ui/button";
import { Input } from "~/components/ui/input";
import { Label } from "~/components/ui/label";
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
import {
  useAgyBotsV2Available,
  useAgyPlaybookVersions,
  useRollbackAgyPlaybook,
  useSaveAgyPlaybookVersion,
} from "~/state/agyBotsV2";
import { AgyWorkflowStepsEditor } from "./AgyWorkflowStepsEditor";

const CREATED_BY_LABELS: Readonly<Record<AgyPlaybookVersionCreatedBy, string | Msg>> = {
  user: msg({ context: "playbook version author" })`User`,
  bot: msg({ context: "playbook version author" })`Bot`,
  swarm_distill: msg({ context: "playbook version author" })`Swarm distill`,
};

interface SideBySideLine {
  readonly lineNumber: number;
  readonly left: string;
  readonly right: string;
  readonly changed: boolean;
}

function buildSideBySideDiff(leftText: string, rightText: string): SideBySideLine[] {
  const leftLines = leftText.split("\n");
  const rightLines = rightText.split("\n");
  const maxLines = Math.max(leftLines.length, rightLines.length);
  const rows: SideBySideLine[] = [];
  for (let i = 0; i < maxLines; i += 1) {
    const left = leftLines[i] ?? "";
    const right = rightLines[i] ?? "";
    rows.push({
      lineNumber: i + 1,
      left,
      right,
      changed: left !== right,
    });
  }
  return rows;
}

function errorMessageOf(error: unknown, fallback: string): string {
  if (error instanceof Error && error.message.trim().length > 0) return error.message;
  if (typeof error === "string" && error.trim().length > 0) return error;
  return fallback;
}

export interface AgyPlaybookVersionsDrawerProps {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly environmentId: EnvironmentId | null;
  readonly botId: BotId | null;
  readonly playbookSlug: string;
  readonly currentTitle?: string | undefined;
  readonly currentDescription?: string | null | undefined;
  readonly currentContent?: string | undefined;
  readonly onRolledBack?: ((version: AgyPlaybookVersion) => void) | undefined;
}

export function AgyPlaybookVersionsDrawer({
  open,
  onOpenChange,
  environmentId,
  botId,
  playbookSlug,
  currentTitle,
  currentDescription,
  currentContent,
  onRolledBack,
}: AgyPlaybookVersionsDrawerProps) {
  const gt = useGT();
  const m = useMessages();
  const available = useAgyBotsV2Available(environmentId);

  const versionsQuery = useAgyPlaybookVersions(
    environmentId,
    open && botId !== null ? { botId, playbookSlug, limit: 50 } : null,
  );
  const saveVersion = useSaveAgyPlaybookVersion(environmentId);
  const rollbackPlaybook = useRollbackAgyPlaybook(environmentId);

  const [selectedVersionNum, setSelectedVersionNum] = useState<number | null>(null);
  const [drawerTab, setDrawerTab] = useState<"diff" | "steps">("diff");
  const [snapshotNote, setSnapshotNote] = useState("");
  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState<{
    readonly tone: "error" | "info";
    readonly message: string;
  } | null>(null);

  if (!available || environmentId === null || botId === null) return null;

  const versions = versionsQuery.data?.versions ?? [];
  const latestVersion = versionsQuery.data?.latestVersion ?? versions[0]?.version ?? null;
  const selectedVersion =
    versions.find((entry) => entry.version === selectedVersionNum) ?? versions[0] ?? null;

  const selectedIndex = selectedVersion
    ? versions.findIndex((entry) => entry.version === selectedVersion.version)
    : -1;
  const compareVersion =
    selectedIndex >= 0 && selectedIndex + 1 < versions.length
      ? (versions[selectedIndex + 1] ?? null)
      : null;

  const leftTitle = compareVersion
    ? `v${compareVersion.version}`
    : currentContent !== undefined
      ? gt`Current Draft`
      : gt`Previous`;
  const leftContent = compareVersion ? compareVersion.content : (currentContent ?? "");
  const rightContent = selectedVersion?.content ?? "";
  const diffRows = buildSideBySideDiff(leftContent, rightContent);

  const handleSaveSnapshot = async () => {
    const contentToSave = currentContent ?? selectedVersion?.content ?? "";
    const titleToSave = currentTitle ?? selectedVersion?.title ?? playbookSlug;
    setBusy(true);
    setFeedback(null);
    const trimmedNote = snapshotNote.trim();
    const result = await saveVersion.run({
      botId,
      playbookSlug,
      title: titleToSave,
      description: currentDescription ?? selectedVersion?.description ?? null,
      content: contentToSave,
      steps: selectedVersion?.steps ?? null,
      ...(trimmedNote.length > 0 ? { changeNote: trimmedNote } : {}),
    });
    setBusy(false);
    if (result._tag === "Failure") {
      setFeedback({
        tone: "error",
        message: errorMessageOf(
          squashAtomCommandFailure(result),
          gt`Failed to save playbook snapshot.`,
        ),
      });
      return;
    }
    if (result._tag === "Success") {
      setSelectedVersionNum(result.value.version.version);
      setSnapshotNote("");
      setFeedback({ tone: "info", message: gt`Saved new version snapshot.` });
    }
  };

  const handleRollback = async (target: AgyPlaybookVersion) => {
    setBusy(true);
    setFeedback(null);
    const result = await rollbackPlaybook.run({
      botId,
      playbookSlug,
      targetVersion: target.version,
      changeNote: `Rollback to v${target.version}`,
    });
    setBusy(false);
    if (result._tag === "Failure") {
      setFeedback({
        tone: "error",
        message: errorMessageOf(squashAtomCommandFailure(result), gt`Failed to rollback playbook.`),
      });
      return;
    }
    if (result._tag === "Success") {
      setSelectedVersionNum(result.value.version.version);
      onRolledBack?.(result.value.version);
      setFeedback({
        tone: "info",
        message: gt`Rolled back playbook to selected version.`,
      });
    }
  };

  const hasSteps = Boolean(selectedVersion?.steps && selectedVersion.steps.length > 0);

  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetPopup side="right" className="w-full max-w-4xl">
        <SheetHeader>
          <div className="flex items-center gap-2 pr-8">
            <HistoryIcon aria-hidden className="size-4 text-muted-foreground" />
            <SheetTitle>
              <T>
                Playbook Versions: <Var>{playbookSlug}</Var>
              </T>
            </SheetTitle>
            {latestVersion !== null ? (
              <Badge variant="secondary" size="sm">
                v{latestVersion}
              </Badge>
            ) : null}
          </div>
          <SheetDescription>
            {gt`Inspect side-by-side diffs, save version snapshots, roll back safely, and edit Show Me v2 workflow steps.`}
          </SheetDescription>
        </SheetHeader>

        <div className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto px-6 pb-6">
          <div className="flex flex-col gap-2 rounded-lg border border-border bg-muted/20 p-3 sm:flex-row sm:items-center">
            <div className="min-w-0 flex-1">
              <Input
                size="sm"
                value={snapshotNote}
                disabled={busy || !saveVersion.allowed}
                onChange={(event) => setSnapshotNote(event.target.value)}
                placeholder={gt`Optional snapshot change note...`}
                aria-label={gt`Snapshot change note`}
              />
            </div>
            <Button
              size="xs"
              variant="default"
              disabled={busy || !saveVersion.allowed}
              onClick={() => {
                void handleSaveSnapshot();
              }}
            >
              <SaveIcon aria-hidden />
              {gt`Save Snapshot`}
            </Button>
          </div>

          {feedback !== null ? (
            <Alert variant={feedback.tone === "error" ? "error" : "info"}>
              <AlertDescription>{feedback.message}</AlertDescription>
            </Alert>
          ) : null}

          <div className="grid min-h-0 flex-1 grid-cols-1 gap-3 lg:grid-cols-12">
            <div className="space-y-1.5 lg:col-span-4">
              {versions.length === 0 ? (
                <p className="rounded-lg border border-dashed border-border p-3 text-xs text-muted-foreground">
                  {gt`No saved versions yet. Save a snapshot to start tracking history.`}
                </p>
              ) : (
                versions.map((entry) => {
                  const selected = selectedVersion?.version === entry.version;
                  return (
                    <button
                      key={entry.id}
                      type="button"
                      onClick={() => setSelectedVersionNum(entry.version)}
                      className={
                        selected
                          ? "w-full rounded-lg border border-primary/40 bg-primary/5 p-2.5 text-left"
                          : "w-full rounded-lg border border-border bg-card p-2.5 text-left hover:bg-muted/30"
                      }
                    >
                      <div className="flex flex-wrap items-center justify-between gap-1.5">
                        <div className="flex items-center gap-1.5">
                          <Badge variant={selected ? "default" : "secondary"} size="sm">
                            v{entry.version}
                          </Badge>
                          <Badge variant="outline" size="sm">
                            {m(CREATED_BY_LABELS[entry.createdBy])}
                          </Badge>
                        </div>
                        <span className="text-2xs text-muted-foreground">
                          {new Date(entry.createdAt).toLocaleDateString()}
                        </span>
                      </div>
                      <p className="mt-1 truncate text-xs font-medium text-foreground">
                        {entry.title}
                      </p>
                      {entry.changeNote ? (
                        <p className="mt-0.5 line-clamp-2 text-2xs text-muted-foreground">
                          {entry.changeNote}
                        </p>
                      ) : null}
                    </button>
                  );
                })
              )}
            </div>

            <div className="space-y-3 lg:col-span-8">
              {selectedVersion === null ? (
                <div className="flex h-40 items-center justify-center rounded-lg border border-dashed border-border p-4 text-xs text-muted-foreground">
                  {gt`Select a version to view its diff or workflow steps.`}
                </div>
              ) : (
                <>
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-1.5">
                      <Button
                        size="xs-pill"
                        variant={drawerTab === "diff" ? "default" : "outline"}
                        onClick={() => setDrawerTab("diff")}
                      >
                        {gt`Side-by-Side Diff`}
                      </Button>
                      {hasSteps ? (
                        <Button
                          size="xs-pill"
                          variant={drawerTab === "steps" ? "default" : "outline"}
                          onClick={() => setDrawerTab("steps")}
                        >
                          <WorkflowIcon aria-hidden />
                          <T>
                            Workflow Steps (<Var>{selectedVersion.steps?.length ?? 0}</Var>)
                          </T>
                        </Button>
                      ) : null}
                    </div>

                    <Button
                      size="xs"
                      variant="secondary"
                      disabled={
                        busy ||
                        !rollbackPlaybook.allowed ||
                        selectedVersion.version === latestVersion
                      }
                      onClick={() => {
                        void handleRollback(selectedVersion);
                      }}
                    >
                      <RotateCcwIcon aria-hidden />
                      <T>
                        Rollback to v<Var>{selectedVersion.version}</Var>
                      </T>
                    </Button>
                  </div>

                  {drawerTab === "steps" && hasSteps ? (
                    <AgyWorkflowStepsEditor
                      environmentId={environmentId}
                      botId={botId}
                      playbookSlug={playbookSlug}
                      initialSteps={selectedVersion.steps ?? []}
                      version={selectedVersion.version}
                    />
                  ) : (
                    <div className="overflow-hidden rounded-lg border border-border bg-background">
                      <div className="grid grid-cols-2 border-b border-border bg-muted/40 text-xs font-medium text-muted-foreground">
                        <div className="border-r border-border px-3 py-1.5">{leftTitle}</div>
                        <div className="px-3 py-1.5">v{selectedVersion.version}</div>
                      </div>
                      <div className="max-h-96 overflow-auto font-mono text-xs">
                        {diffRows.map((row) => (
                          <div
                            key={row.lineNumber}
                            className="grid grid-cols-2 border-b border-border/40"
                          >
                            <div
                              className={
                                row.changed
                                  ? "border-r border-border bg-destructive/10 px-2.5 py-0.5 whitespace-pre-wrap text-foreground"
                                  : "border-r border-border px-2.5 py-0.5 whitespace-pre-wrap text-muted-foreground"
                              }
                            >
                              {row.left || " "}
                            </div>
                            <div
                              className={
                                row.changed
                                  ? "bg-success/10 px-2.5 py-0.5 whitespace-pre-wrap text-foreground"
                                  : "px-2.5 py-0.5 whitespace-pre-wrap text-muted-foreground"
                              }
                            >
                              {row.right || " "}
                            </div>
                          </div>
                        ))}
                      </div>
                    </div>
                  )}
                </>
              )}
            </div>
          </div>
        </div>
      </SheetPopup>
    </Sheet>
  );
}

export interface ConnectedAgyPlaybookVersionsSectionProps {
  readonly environmentId: EnvironmentId | null;
  readonly botId: BotId | null;
  readonly playbooks: readonly Pick<BotPlaybook, "slug" | "title" | "description" | "content">[];
}

export function ConnectedAgyPlaybookVersionsSection({
  environmentId,
  botId,
  playbooks,
}: ConnectedAgyPlaybookVersionsSectionProps) {
  const gt = useGT();
  const available = useAgyBotsV2Available(environmentId);
  const [selectedSlug, setSelectedSlug] = useState<string | null>(null);
  const [drawerOpen, setDrawerOpen] = useState(false);

  if (!available || environmentId === null || botId === null || playbooks.length === 0) {
    return null;
  }

  const activePlaybook = playbooks.find((entry) => entry.slug === selectedSlug) ?? playbooks[0]!;

  return (
    <div
      className="mt-4 flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border bg-card p-3"
      data-slot="playbook-versions-bar"
    >
      <div className="flex min-w-0 flex-1 flex-wrap items-center gap-2">
        <Label htmlFor="playbook-version-history-select">{gt`Playbook Versions`}</Label>
        <div className="min-w-44 flex-1 sm:max-w-xs">
          <Select
            value={activePlaybook.slug}
            onValueChange={(value) => {
              if (value !== null) setSelectedSlug(value);
            }}
          >
            <SelectTrigger
              id="playbook-version-history-select"
              size="sm"
              aria-label={gt`Select playbook for version history`}
            >
              <SelectValue />
            </SelectTrigger>
            <SelectPopup>
              {playbooks.map((playbook) => (
                <SelectItem key={playbook.slug} value={playbook.slug}>
                  {playbook.title || playbook.slug}
                </SelectItem>
              ))}
            </SelectPopup>
          </Select>
        </div>
      </div>

      <Button size="xs" variant="secondary" onClick={() => setDrawerOpen(true)}>
        <HistoryIcon aria-hidden />
        {gt`Version history`}
      </Button>

      <AgyPlaybookVersionsDrawer
        key={activePlaybook.slug}
        open={drawerOpen}
        onOpenChange={setDrawerOpen}
        environmentId={environmentId}
        botId={botId}
        playbookSlug={activePlaybook.slug}
        currentTitle={activePlaybook.title}
        currentDescription={activePlaybook.description}
        currentContent={activePlaybook.content}
      />
    </div>
  );
}
