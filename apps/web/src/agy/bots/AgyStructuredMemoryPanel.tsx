import { LegendList } from "@legendapp/list/react";
import { squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import {
  AGY_BOT_MEMORY_CATEGORIES,
  AGY_BOT_MEMORY_SOURCES,
  AGY_BOT_MEMORY_TAGS_MAX_COUNT,
  type AgyBotMemoryBulkCleanupMode,
  type AgyBotMemoryCategory,
  type AgyBotMemoryEntry,
  type AgyBotMemoryQueryInput,
  type AgyBotMemorySource,
  type BotId,
  type EnvironmentId,
} from "@t3tools/contracts";
import { msg, part, plural, T, useGT, useMessages, type Msg } from "gt-react";
import {
  AlertTriangleIcon,
  ArchiveIcon,
  BrainIcon,
  FileDownIcon,
  FileTextIcon,
  LayersIcon,
  PencilIcon,
  PinIcon,
  PinOffIcon,
  PlusIcon,
  RotateCcwIcon,
  SearchIcon,
  ShieldCheckIcon,
  TagIcon,
  Trash2Icon,
  XIcon,
} from "lucide-react";
import { type ReactNode, useState } from "react";

import { Alert, AlertDescription, AlertTitle } from "~/components/ui/alert";
import {
  AlertDialog,
  AlertDialogClose,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogPopup,
  AlertDialogTitle,
} from "~/components/ui/alert-dialog";
import { Badge } from "~/components/ui/badge";
import { Button } from "~/components/ui/button";
import { Empty, EmptyDescription, EmptyHeader, EmptyTitle } from "~/components/ui/empty";
import { Input } from "~/components/ui/input";
import { InputGroup, InputGroupAddon, InputGroupInput } from "~/components/ui/input-group";
import { Label } from "~/components/ui/label";
import {
  Select,
  SelectItem,
  SelectPopup,
  SelectTrigger,
  SelectValue,
} from "~/components/ui/select";
import { Switch } from "~/components/ui/switch";
import { Textarea } from "~/components/ui/textarea";
import { cn } from "~/lib/utils";
import {
  useAgyBotStructuredMemory,
  useAgyBotsV2Available,
  useBulkCleanupAgyBotMemory,
  useDeleteAgyBotMemory,
  usePinAgyBotMemory,
  useUpsertAgyBotMemory,
} from "~/state/agyBotsV2";

const MEMORY_CATEGORY_LABELS: Readonly<Record<AgyBotMemoryCategory, string | Msg>> = {
  learned_fact: msg({ context: "bot memory category" })`Learned Facts`,
  preference: msg({ context: "bot memory category" })`Preferences`,
  project_context: msg({ context: "bot memory category" })`Project Context`,
  operational_history: msg({ context: "bot memory category" })`History`,
};

const MEMORY_SOURCE_LABELS: Readonly<Record<AgyBotMemorySource, string | Msg>> = {
  user: msg({ context: "bot memory source" })`User`,
  bot_run: msg({ context: "bot memory source" })`Bot run`,
  swarm_distill: msg({ context: "bot memory source" })`Swarm distill`,
  archetype: msg({ context: "bot memory source" })`Archetype`,
  migrated_markdown: msg({ context: "bot memory source" })`MEMORY.md`,
};

type MemoryViewMode = "structured" | "raw";
type OlderThanOption = "any" | "7d" | "30d" | "90d";

const ALL_VALUE = "__all__";

interface MemoryEditorDraft {
  readonly id?: string;
  readonly category: AgyBotMemoryCategory;
  readonly title: string;
  readonly content: string;
  readonly tagsText: string;
  readonly pinned: boolean;
}

function emptyMemoryDraft(defaultCategory: AgyBotMemoryCategory): MemoryEditorDraft {
  return {
    category: defaultCategory,
    title: "",
    content: "",
    tagsText: "",
    pinned: false,
  };
}

function draftFromEntry(entry: AgyBotMemoryEntry): MemoryEditorDraft {
  return {
    id: entry.id,
    category: entry.category,
    title: entry.title,
    content: entry.content,
    tagsText: entry.tags.join(", "),
    pinned: entry.pinned,
  };
}

function parseTagsText(raw: string): string[] {
  const seen = new Set<string>();
  const tags: string[] = [];
  for (const partValue of raw.split(",")) {
    const trimmed = partValue.trim();
    if (trimmed.length === 0 || seen.has(trimmed)) continue;
    seen.add(trimmed);
    tags.push(trimmed);
    if (tags.length >= AGY_BOT_MEMORY_TAGS_MAX_COUNT) break;
  }
  return tags;
}

function computeOlderThanIso(option: OlderThanOption): string | undefined {
  if (option === "any") return undefined;
  const days = option === "7d" ? 7 : option === "30d" ? 30 : 90;
  return new Date(Date.now() - days * 86_400_000).toISOString();
}

function errorText(error: unknown, fallback: string): string {
  if (error instanceof Error && error.message.trim().length > 0) return error.message;
  if (typeof error === "string" && error.trim().length > 0) return error;
  return fallback;
}

export interface AgyStructuredMemoryPanelProps {
  readonly environmentId: EnvironmentId | null;
  readonly botId: BotId | null;
  /** Optional R3 BotMemoryTab slot rendered under the "Advanced / Raw Files" toggle. */
  readonly rawFilesSlot?: ReactNode | undefined;
  readonly className?: string | undefined;
}

export function AgyStructuredMemoryPanel({
  environmentId,
  botId,
  rawFilesSlot,
  className,
}: AgyStructuredMemoryPanelProps) {
  const gt = useGT();
  const m = useMessages();
  const v2Available = useAgyBotsV2Available(environmentId);

  const [viewMode, setViewMode] = useState<MemoryViewMode>("structured");
  const [categoryFilter, setCategoryFilter] = useState<AgyBotMemoryCategory | "all">("all");
  const [searchQuery, setSearchQuery] = useState("");
  const [pinnedOnly, setPinnedOnly] = useState(false);
  const [includeArchived, setIncludeArchived] = useState(false);
  const [importMarkdownRequested, setImportMarkdownRequested] = useState(false);

  const [editorDraft, setEditorDraft] = useState<MemoryEditorDraft | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [savingDraft, setSavingDraft] = useState(false);
  const [actionFeedback, setActionFeedback] = useState<{
    readonly tone: "error" | "info";
    readonly message: string;
  } | null>(null);

  const [cleanupOpen, setCleanupOpen] = useState(false);
  const [cleanupMode, setCleanupMode] = useState<AgyBotMemoryBulkCleanupMode>("archive");
  const [cleanupCategory, setCleanupCategory] = useState<AgyBotMemoryCategory | "all">("all");
  const [cleanupSource, setCleanupSource] = useState<AgyBotMemorySource | "all">("all");
  const [cleanupOlderThan, setCleanupOlderThan] = useState<OlderThanOption>("any");
  const [cleaningUp, setCleaningUp] = useState(false);

  const trimmedQuery = searchQuery.trim();
  const queryInput: AgyBotMemoryQueryInput | null =
    botId === null
      ? null
      : {
          botId,
          ...(categoryFilter !== "all" ? { category: categoryFilter } : {}),
          ...(trimmedQuery.length > 0 ? { query: trimmedQuery } : {}),
          ...(pinnedOnly ? { pinnedOnly: true } : {}),
          ...(includeArchived ? { includeArchived: true } : {}),
          ...(importMarkdownRequested ? { importMarkdownIfEmpty: true } : {}),
          limit: 200,
        };

  const memoryQuery = useAgyBotStructuredMemory(environmentId, queryInput);
  const upsertAction = useUpsertAgyBotMemory(environmentId);
  const pinAction = usePinAgyBotMemory(environmentId);
  const deleteAction = useDeleteAgyBotMemory(environmentId);
  const bulkCleanupAction = useBulkCleanupAgyBotMemory(environmentId);

  if (!v2Available) {
    if (rawFilesSlot !== undefined) {
      return <div className={className}>{rawFilesSlot}</div>;
    }
    return (
      <Alert variant="warning" data-testid="agy-memory-v2-unavailable" className={className}>
        <AlertTriangleIcon aria-hidden />
        <AlertTitle>
          <T>Structured Memory unavailable</T>
        </AlertTitle>
        <AlertDescription>
          <T>This environment does not support Bots v2 structured memory yet.</T>
        </AlertDescription>
      </Alert>
    );
  }

  const entries = memoryQuery.data?.entries ?? [];
  const totalCount = memoryQuery.data?.total ?? entries.length;
  const importedMarkdownCount = memoryQuery.data?.importedMarkdownCount ?? 0;

  const handleTogglePin = async (entry: AgyBotMemoryEntry) => {
    if (botId === null || !pinAction.allowed || busyId !== null) return;
    setBusyId(entry.id);
    setActionFeedback(null);
    const result = await pinAction.run({
      botId,
      id: entry.id,
      pinned: !entry.pinned,
    });
    setBusyId(null);
    if (result._tag === "Failure") {
      setActionFeedback({
        tone: "error",
        message: errorText(squashAtomCommandFailure(result), gt`Could not update pin state.`),
      });
    }
  };

  const handleDeleteEntry = async (entry: AgyBotMemoryEntry) => {
    if (botId === null || !deleteAction.allowed || busyId !== null) return;
    setBusyId(entry.id);
    setActionFeedback(null);
    const hardDelete = entry.archivedAt !== null;
    const result = await deleteAction.run({
      botId,
      id: entry.id,
      hardDelete,
    });
    setBusyId(null);
    if (result._tag === "Failure") {
      setActionFeedback({
        tone: "error",
        message: errorText(squashAtomCommandFailure(result), gt`Could not delete memory entry.`),
      });
      return;
    }
    if (editorDraft?.id === entry.id) {
      setEditorDraft(null);
    }
  };

  const handleRestoreEntry = async (entry: AgyBotMemoryEntry) => {
    if (botId === null || !bulkCleanupAction.allowed || busyId !== null) return;
    setBusyId(entry.id);
    setActionFeedback(null);
    const result = await bulkCleanupAction.run({
      botId,
      mode: "restore",
      ids: [entry.id],
      unpinnedOnly: false,
    });
    setBusyId(null);
    if (result._tag === "Failure") {
      setActionFeedback({
        tone: "error",
        message: errorText(squashAtomCommandFailure(result), gt`Could not restore memory entry.`),
      });
      return;
    }
    setActionFeedback({
      tone: "info",
      message: gt`Memory restored.`,
    });
  };

  const handleSaveDraft = async () => {
    if (botId === null || editorDraft === null || !upsertAction.allowed || savingDraft) return;
    const trimmedTitle = editorDraft.title.trim();
    const trimmedContent = editorDraft.content.trim();
    if (trimmedTitle.length === 0 || trimmedContent.length === 0) {
      setActionFeedback({
        tone: "error",
        message: gt`Both a title and content are required.`,
      });
      return;
    }
    setSavingDraft(true);
    setActionFeedback(null);
    const tags = parseTagsText(editorDraft.tagsText);
    const result = await upsertAction.run({
      ...(editorDraft.id !== undefined ? { id: editorDraft.id } : {}),
      botId,
      category: editorDraft.category,
      title: trimmedTitle,
      content: trimmedContent,
      pinned: editorDraft.pinned,
      tags,
      source: "user",
    });
    setSavingDraft(false);
    if (result._tag === "Failure") {
      setActionFeedback({
        tone: "error",
        message: errorText(squashAtomCommandFailure(result), gt`Could not save memory entry.`),
      });
      return;
    }
    setEditorDraft(null);
    setActionFeedback({
      tone: "info",
      message: editorDraft.id !== undefined ? gt`Memory updated.` : gt`Memory saved.`,
    });
  };

  const handleRunBulkCleanup = async () => {
    if (botId === null || !bulkCleanupAction.allowed || cleaningUp) return;
    setCleaningUp(true);
    setActionFeedback(null);

    const olderThanIso = computeOlderThanIso(cleanupOlderThan);
    const result = await bulkCleanupAction.run({
      botId,
      mode: cleanupMode,
      ...(cleanupCategory !== "all" ? { category: cleanupCategory } : {}),
      ...(cleanupSource !== "all" ? { source: cleanupSource } : {}),
      ...(olderThanIso !== undefined ? { olderThan: olderThanIso } : {}),
      unpinnedOnly: cleanupMode !== "restore",
    });
    setCleaningUp(false);
    setCleanupOpen(false);

    if (result._tag === "Failure") {
      setActionFeedback({
        tone: "error",
        message: errorText(squashAtomCommandFailure(result), gt`Bulk cleanup failed.`),
      });
      return;
    }
    if (result._tag === "Success") {
      const count = result.value.affectedCount;
      setActionFeedback({
        tone: "info",
        message:
          cleanupMode === "delete"
            ? gt`${plural({ count }, { one: part`Deleted ${{ count }} unpinned memory.`, other: part`Deleted ${{ count }} unpinned memories.` })}`
            : cleanupMode === "restore"
              ? gt`${plural({ count }, { one: part`Restored ${{ count }} archived memory.`, other: part`Restored ${{ count }} archived memories.` })}`
              : gt`${plural({ count }, { one: part`Archived ${{ count }} unpinned memory.`, other: part`Archived ${{ count }} unpinned memories.` })}`,
      });
    }
  };

  const handleImportMarkdown = () => {
    setImportMarkdownRequested(true);
    memoryQuery.refresh();
    setActionFeedback({
      tone: "info",
      message: gt`Checked MEMORY.md for importable entries.`,
    });
  };

  const renderMemoryRow = ({ item }: { readonly item: AgyBotMemoryEntry }) => {
    const rowBusy = busyId === item.id;
    const isArchived = item.archivedAt !== null;
    return (
      <div className="pb-2">
        <article
          data-testid={`agy-memory-row-${item.id}`}
          data-memory-pinned={item.pinned ? "true" : "false"}
          data-memory-archived={isArchived ? "true" : "false"}
          className={cn(
            "flex flex-col gap-2 rounded-lg border p-3 transition-colors",
            isArchived
              ? "border-dashed border-border/70 bg-muted/25 opacity-80"
              : item.pinned
                ? "border-primary/40 bg-primary/4"
                : "border-border/75 bg-card/80 hover:border-foreground/20",
          )}
        >
          <div className="flex items-start justify-between gap-2">
            <div className="min-w-0 flex-1">
              <div className="flex flex-wrap items-center gap-1.5">
                <h4 className="truncate text-sm font-medium text-foreground">{item.title}</h4>
                {item.pinned ? (
                  <Badge
                    size="sm"
                    variant="info"
                    data-testid={`agy-memory-pinned-badge-${item.id}`}
                  >
                    <PinIcon aria-hidden />
                    <T>Pinned rule</T>
                  </Badge>
                ) : null}
                {isArchived ? (
                  <Badge
                    size="sm"
                    variant="warning"
                    data-testid={`agy-memory-archived-badge-${item.id}`}
                  >
                    <ArchiveIcon aria-hidden />
                    <T>Archived</T>
                  </Badge>
                ) : null}
              </div>
              <div className="mt-1 flex flex-wrap items-center gap-1">
                <Badge size="sm" variant="secondary">
                  {m(MEMORY_CATEGORY_LABELS[item.category])}
                </Badge>
                <Badge size="sm" variant="outline" data-testid={`agy-memory-source-${item.id}`}>
                  {m(MEMORY_SOURCE_LABELS[item.source])}
                </Badge>
                {item.tags.map((tag) => (
                  <Badge key={tag} size="sm" variant="outline">
                    <TagIcon aria-hidden />
                    {tag}
                  </Badge>
                ))}
              </div>
            </div>

            <div className="flex shrink-0 items-center gap-1">
              {isArchived ? (
                <Button
                  type="button"
                  size="micro"
                  variant="outline"
                  disabled={!bulkCleanupAction.allowed || rowBusy}
                  data-testid={`agy-memory-restore-btn-${item.id}`}
                  onClick={() => void handleRestoreEntry(item)}
                >
                  <RotateCcwIcon aria-hidden />
                  <T>Restore</T>
                </Button>
              ) : (
                <>
                  <Button
                    type="button"
                    size="icon-xs"
                    variant={item.pinned ? "secondary" : "ghost"}
                    disabled={!pinAction.allowed || rowBusy}
                    aria-label={item.pinned ? gt`Unpin memory` : gt`Pin memory`}
                    data-testid={`agy-memory-pin-btn-${item.id}`}
                    onClick={() => void handleTogglePin(item)}
                  >
                    {item.pinned ? <PinOffIcon aria-hidden /> : <PinIcon aria-hidden />}
                  </Button>
                  <Button
                    type="button"
                    size="icon-xs"
                    variant="ghost"
                    disabled={!upsertAction.allowed || rowBusy}
                    aria-label={gt`Edit memory`}
                    data-testid={`agy-memory-edit-btn-${item.id}`}
                    onClick={() => setEditorDraft(draftFromEntry(item))}
                  >
                    <PencilIcon aria-hidden />
                  </Button>
                </>
              )}
              <Button
                type="button"
                size="icon-xs"
                variant="ghost-destructive"
                disabled={!deleteAction.allowed || rowBusy}
                aria-label={isArchived ? gt`Delete memory permanently` : gt`Delete memory`}
                data-testid={`agy-memory-delete-btn-${item.id}`}
                onClick={() => void handleDeleteEntry(item)}
              >
                <Trash2Icon aria-hidden />
              </Button>
            </div>
          </div>

          <p className="whitespace-pre-wrap text-xs text-foreground/85 wrap-anywhere">
            {item.content}
          </p>
        </article>
      </div>
    );
  };

  return (
    <section
      data-testid="agy-structured-memory-panel"
      className={cn("flex min-h-0 flex-1 flex-col gap-3", className)}
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <BrainIcon aria-hidden className="size-4 shrink-0 text-primary" />
          <h3 className="text-sm font-semibold text-foreground">
            <T>Structured Memory</T>
          </h3>
          <Badge size="sm" variant="secondary" data-testid="agy-memory-total-badge">
            {totalCount}
          </Badge>
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          {rawFilesSlot !== undefined ? (
            <div
              role="tablist"
              aria-label={gt`Memory view`}
              className="inline-flex items-center gap-1 rounded-md border border-border/70 bg-muted/40 p-0.5"
            >
              <Button
                type="button"
                role="tab"
                aria-selected={viewMode === "structured"}
                size="micro"
                variant={viewMode === "structured" ? "default" : "ghost"}
                data-testid="agy-memory-mode-structured"
                onClick={() => setViewMode("structured")}
              >
                <LayersIcon aria-hidden />
                <T>Structured</T>
              </Button>
              <Button
                type="button"
                role="tab"
                aria-selected={viewMode === "raw"}
                size="micro"
                variant={viewMode === "raw" ? "default" : "ghost"}
                data-testid="agy-memory-mode-raw"
                onClick={() => setViewMode("raw")}
              >
                <FileTextIcon aria-hidden />
                <T>Advanced / Raw Files</T>
              </Button>
            </div>
          ) : null}
        </div>
      </div>

      {viewMode === "raw" && rawFilesSlot !== undefined ? (
        <div data-testid="agy-memory-raw-slot" className="min-h-0 flex-1">
          {rawFilesSlot}
        </div>
      ) : (
        <>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div
              role="tablist"
              aria-label={gt`Memory category`}
              className="flex flex-wrap items-center gap-1"
            >
              <Button
                type="button"
                role="tab"
                aria-selected={categoryFilter === "all"}
                size="micro"
                variant={categoryFilter === "all" ? "default" : "outline"}
                data-testid="agy-memory-cat-all"
                onClick={() => setCategoryFilter("all")}
              >
                <T>All</T>
              </Button>
              {AGY_BOT_MEMORY_CATEGORIES.map((category) => (
                <Button
                  key={category}
                  type="button"
                  role="tab"
                  aria-selected={categoryFilter === category}
                  size="micro"
                  variant={categoryFilter === category ? "default" : "outline"}
                  data-testid={`agy-memory-cat-${category}`}
                  onClick={() => setCategoryFilter(category)}
                >
                  {m(MEMORY_CATEGORY_LABELS[category])}
                </Button>
              ))}
            </div>

            <div className="flex flex-wrap items-center gap-1.5">
              <Button
                type="button"
                size="xs"
                variant="outline"
                data-testid="agy-memory-import-md-btn"
                onClick={handleImportMarkdown}
              >
                <FileDownIcon aria-hidden />
                <T>Import from MEMORY.md</T>
              </Button>
              <Button
                type="button"
                size="xs"
                variant="outline"
                disabled={!bulkCleanupAction.allowed}
                data-testid="agy-memory-bulk-cleanup-btn"
                onClick={() => setCleanupOpen(true)}
              >
                <Trash2Icon aria-hidden />
                <T>Bulk Cleanup</T>
              </Button>
              <Button
                type="button"
                size="xs"
                variant="default"
                disabled={!upsertAction.allowed}
                data-testid="agy-memory-add-btn"
                onClick={() =>
                  setEditorDraft(
                    emptyMemoryDraft(categoryFilter === "all" ? "learned_fact" : categoryFilter),
                  )
                }
              >
                <PlusIcon aria-hidden />
                <T>Add Memory</T>
              </Button>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <div className="min-w-48 flex-1">
              <InputGroup>
                <InputGroupAddon align="inline-start">
                  <SearchIcon aria-hidden className="size-3.5 text-muted-foreground" />
                </InputGroupAddon>
                <InputGroupInput
                  type="search"
                  size="sm"
                  aria-label={gt`Search structured memory`}
                  data-testid="agy-memory-search-input"
                  value={searchQuery}
                  onChange={(event) => setSearchQuery(event.target.value)}
                  placeholder={gt`Search facts, rules, tags...`}
                />
              </InputGroup>
            </div>

            <div className="flex items-center gap-2 rounded-lg border border-border/70 bg-muted/25 px-2.5 py-1">
              <Switch
                size="sm"
                aria-label={gt`Pinned only`}
                data-testid="agy-memory-pinned-only-switch"
                checked={pinnedOnly}
                onCheckedChange={setPinnedOnly}
              />
              <span className="text-xs text-foreground">
                <T>Pinned only</T>
              </span>
            </div>

            <div className="flex items-center gap-2 rounded-lg border border-border/70 bg-muted/25 px-2.5 py-1">
              <Switch
                size="sm"
                aria-label={gt`Show archived`}
                data-testid="agy-memory-show-archived-switch"
                checked={includeArchived}
                onCheckedChange={setIncludeArchived}
              />
              <span className="text-xs text-foreground">
                <T>Show archived</T>
              </span>
            </div>
          </div>

          {importedMarkdownCount > 0 ? (
            <Alert variant="info" data-testid="agy-memory-imported-banner">
              <FileDownIcon aria-hidden />
              <AlertDescription>
                {gt`${plural({ count: importedMarkdownCount }, { one: part`Imported ${{ count: importedMarkdownCount }} entry from MEMORY.md.`, other: part`Imported ${{ count: importedMarkdownCount }} entries from MEMORY.md.` })}`}
              </AlertDescription>
            </Alert>
          ) : null}

          {actionFeedback !== null ? (
            <Alert
              variant={actionFeedback.tone === "error" ? "error" : "info"}
              data-testid="agy-memory-feedback"
            >
              <AlertDescription>{actionFeedback.message}</AlertDescription>
            </Alert>
          ) : null}

          {memoryQuery.error !== null ? (
            <Alert variant="error" data-testid="agy-memory-load-error">
              <AlertTriangleIcon aria-hidden />
              <AlertDescription>{memoryQuery.error}</AlertDescription>
            </Alert>
          ) : null}

          {editorDraft !== null ? (
            <div
              data-testid="agy-memory-editor-form"
              className="flex flex-col gap-3 rounded-xl border border-primary/35 bg-muted/25 p-3.5"
            >
              <div className="flex items-center justify-between gap-2">
                <h4 className="text-xs font-semibold text-foreground">
                  {editorDraft.id !== undefined ? <T>Edit memory</T> : <T>New memory</T>}
                </h4>
                <Button
                  type="button"
                  size="icon-xs"
                  variant="ghost"
                  aria-label={gt`Close memory editor`}
                  onClick={() => setEditorDraft(null)}
                >
                  <XIcon aria-hidden />
                </Button>
              </div>

              <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
                <div className="flex flex-col gap-1">
                  <Label htmlFor="agy-memory-draft-category">
                    <T>Category</T>
                  </Label>
                  <Select
                    value={editorDraft.category}
                    onValueChange={(nextValue) => {
                      if (nextValue) {
                        setEditorDraft({
                          ...editorDraft,
                          category: nextValue as AgyBotMemoryCategory,
                        });
                      }
                    }}
                  >
                    <SelectTrigger id="agy-memory-draft-category" size="sm">
                      <SelectValue>{m(MEMORY_CATEGORY_LABELS[editorDraft.category])}</SelectValue>
                    </SelectTrigger>
                    <SelectPopup>
                      {AGY_BOT_MEMORY_CATEGORIES.map((cat) => (
                        <SelectItem key={cat} value={cat}>
                          {m(MEMORY_CATEGORY_LABELS[cat])}
                        </SelectItem>
                      ))}
                    </SelectPopup>
                  </Select>
                </div>

                <div className="flex flex-col gap-1">
                  <Label htmlFor="agy-memory-draft-tags">
                    <T>Tags (comma separated)</T>
                  </Label>
                  <Input
                    id="agy-memory-draft-tags"
                    size="sm"
                    value={editorDraft.tagsText}
                    onChange={(event) =>
                      setEditorDraft({ ...editorDraft, tagsText: event.target.value })
                    }
                    placeholder={gt`style, api, repo`}
                  />
                </div>
              </div>

              <div className="flex flex-col gap-1">
                <Label htmlFor="agy-memory-draft-title">
                  <T>Title</T>
                </Label>
                <Input
                  id="agy-memory-draft-title"
                  size="sm"
                  value={editorDraft.title}
                  onChange={(event) =>
                    setEditorDraft({ ...editorDraft, title: event.target.value })
                  }
                  placeholder={gt`Short summary of this fact or rule`}
                />
              </div>

              <div className="flex flex-col gap-1">
                <Label htmlFor="agy-memory-draft-content">
                  <T>Content</T>
                </Label>
                <Textarea
                  id="agy-memory-draft-content"
                  rows={3}
                  value={editorDraft.content}
                  onChange={(event) =>
                    setEditorDraft({ ...editorDraft, content: event.target.value })
                  }
                  placeholder={gt`Write the exact fact, preference, or operational note...`}
                />
              </div>

              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <Switch
                    size="sm"
                    aria-label={gt`Pin as durable rule`}
                    checked={editorDraft.pinned}
                    onCheckedChange={(checked) =>
                      setEditorDraft({ ...editorDraft, pinned: checked })
                    }
                  />
                  <span className="text-xs text-foreground">
                    <T>Pin as durable rule (always injected, never bulk-evicted)</T>
                  </span>
                </div>

                <div className="flex items-center gap-1.5">
                  <Button
                    type="button"
                    size="xs"
                    variant="outline"
                    onClick={() => setEditorDraft(null)}
                  >
                    <T>Cancel</T>
                  </Button>
                  <Button
                    type="button"
                    size="xs"
                    variant="default"
                    disabled={savingDraft || !upsertAction.allowed}
                    data-testid="agy-memory-save-btn"
                    onClick={() => void handleSaveDraft()}
                  >
                    {savingDraft ? <T>Saving...</T> : <T>Save Memory</T>}
                  </Button>
                </div>
              </div>
            </div>
          ) : null}

          {entries.length === 0 ? (
            <Empty data-testid="agy-memory-empty">
              <EmptyHeader>
                <EmptyTitle>
                  {memoryQuery.isPending ? (
                    <T>Loading structured memory...</T>
                  ) : (
                    <T>No memories match this view</T>
                  )}
                </EmptyTitle>
                <EmptyDescription>
                  <T>
                    Add a durable rule, clear your search filters, or import existing bullet points
                    from MEMORY.md.
                  </T>
                </EmptyDescription>
              </EmptyHeader>
            </Empty>
          ) : entries.length > 25 ? (
            <div
              data-testid="agy-memory-list-container"
              className="h-96 min-h-72 flex-1 overflow-hidden"
            >
              <LegendList<AgyBotMemoryEntry>
                data={entries}
                keyExtractor={(item) => item.id}
                estimatedItemSize={120}
                renderItem={renderMemoryRow}
                recycleItems
                style={{ height: 384, width: "100%" }}
              />
            </div>
          ) : (
            <div data-testid="agy-memory-list-container" className="flex flex-col overflow-y-auto">
              {entries.map((entry) => (
                <div key={entry.id}>{renderMemoryRow({ item: entry })}</div>
              ))}
            </div>
          )}

          <AlertDialog open={cleanupOpen} onOpenChange={setCleanupOpen}>
            <AlertDialogPopup>
              <AlertDialogHeader>
                <AlertDialogTitle>
                  <T>Bulk Cleanup Structured Memory</T>
                </AlertDialogTitle>
                <AlertDialogDescription>
                  <T>
                    Archive or permanently delete older unpinned memories to keep this bot focused.
                  </T>
                </AlertDialogDescription>
              </AlertDialogHeader>

              <div className="flex flex-col gap-3 px-6 pb-4">
                <Alert variant="info" data-testid="agy-cleanup-pinned-notice">
                  <ShieldCheckIcon aria-hidden />
                  <AlertDescription>
                    <T>
                      Pinned rules are always protected and will never be archived or deleted by
                      bulk cleanup.
                    </T>
                  </AlertDescription>
                </Alert>

                <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
                  <div className="flex flex-col gap-1">
                    <Label htmlFor="agy-cleanup-mode">
                      <T>Action</T>
                    </Label>
                    <Select
                      value={cleanupMode}
                      onValueChange={(nextValue) => {
                        if (
                          nextValue === "archive" ||
                          nextValue === "restore" ||
                          nextValue === "delete"
                        ) {
                          setCleanupMode(nextValue);
                        }
                      }}
                    >
                      <SelectTrigger id="agy-cleanup-mode" size="sm">
                        <SelectValue>
                          {cleanupMode === "archive"
                            ? gt`Archive (recoverable)`
                            : cleanupMode === "restore"
                              ? gt`Restore archived`
                              : gt`Delete permanently`}
                        </SelectValue>
                      </SelectTrigger>
                      <SelectPopup>
                        <SelectItem value="archive">{gt`Archive (recoverable)`}</SelectItem>
                        <SelectItem value="restore">{gt`Restore archived`}</SelectItem>
                        <SelectItem value="delete">{gt`Delete permanently`}</SelectItem>
                      </SelectPopup>
                    </Select>
                  </div>

                  <div className="flex flex-col gap-1">
                    <Label htmlFor="agy-cleanup-category">
                      <T>Category filter</T>
                    </Label>
                    <Select
                      value={cleanupCategory === "all" ? ALL_VALUE : cleanupCategory}
                      onValueChange={(nextValue) => {
                        if (nextValue === null || nextValue === ALL_VALUE) {
                          setCleanupCategory("all");
                        } else {
                          setCleanupCategory(nextValue as AgyBotMemoryCategory);
                        }
                      }}
                    >
                      <SelectTrigger id="agy-cleanup-category" size="sm">
                        <SelectValue>
                          {cleanupCategory === "all"
                            ? gt`All categories`
                            : m(MEMORY_CATEGORY_LABELS[cleanupCategory])}
                        </SelectValue>
                      </SelectTrigger>
                      <SelectPopup>
                        <SelectItem value={ALL_VALUE}>{gt`All categories`}</SelectItem>
                        {AGY_BOT_MEMORY_CATEGORIES.map((cat) => (
                          <SelectItem key={cat} value={cat}>
                            {m(MEMORY_CATEGORY_LABELS[cat])}
                          </SelectItem>
                        ))}
                      </SelectPopup>
                    </Select>
                  </div>

                  <div className="flex flex-col gap-1">
                    <Label htmlFor="agy-cleanup-source">
                      <T>Source filter</T>
                    </Label>
                    <Select
                      value={cleanupSource === "all" ? ALL_VALUE : cleanupSource}
                      onValueChange={(nextValue) => {
                        if (nextValue === null || nextValue === ALL_VALUE) {
                          setCleanupSource("all");
                        } else {
                          setCleanupSource(nextValue as AgyBotMemorySource);
                        }
                      }}
                    >
                      <SelectTrigger id="agy-cleanup-source" size="sm">
                        <SelectValue>
                          {cleanupSource === "all"
                            ? gt`All sources`
                            : m(MEMORY_SOURCE_LABELS[cleanupSource])}
                        </SelectValue>
                      </SelectTrigger>
                      <SelectPopup>
                        <SelectItem value={ALL_VALUE}>{gt`All sources`}</SelectItem>
                        {AGY_BOT_MEMORY_SOURCES.map((source) => (
                          <SelectItem key={source} value={source}>
                            {m(MEMORY_SOURCE_LABELS[source])}
                          </SelectItem>
                        ))}
                      </SelectPopup>
                    </Select>
                  </div>

                  <div className="flex flex-col gap-1">
                    <Label htmlFor="agy-cleanup-age">
                      <T>Age filter</T>
                    </Label>
                    <Select
                      value={cleanupOlderThan}
                      onValueChange={(nextValue) => {
                        if (
                          nextValue === "any" ||
                          nextValue === "7d" ||
                          nextValue === "30d" ||
                          nextValue === "90d"
                        ) {
                          setCleanupOlderThan(nextValue);
                        }
                      }}
                    >
                      <SelectTrigger id="agy-cleanup-age" size="sm">
                        <SelectValue>
                          {cleanupOlderThan === "any"
                            ? gt`Any age`
                            : cleanupOlderThan === "7d"
                              ? gt`Older than 7 days`
                              : cleanupOlderThan === "30d"
                                ? gt`Older than 30 days`
                                : gt`Older than 90 days`}
                        </SelectValue>
                      </SelectTrigger>
                      <SelectPopup>
                        <SelectItem value="any">{gt`Any age`}</SelectItem>
                        <SelectItem value="7d">{gt`Older than 7 days`}</SelectItem>
                        <SelectItem value="30d">{gt`Older than 30 days`}</SelectItem>
                        <SelectItem value="90d">{gt`Older than 90 days`}</SelectItem>
                      </SelectPopup>
                    </Select>
                  </div>
                </div>
              </div>

              <AlertDialogFooter>
                <AlertDialogClose render={<Button type="button" variant="outline" />}>
                  <T>Cancel</T>
                </AlertDialogClose>
                <Button
                  type="button"
                  variant={cleanupMode === "delete" ? "destructive" : "default"}
                  disabled={cleaningUp || !bulkCleanupAction.allowed}
                  data-testid="agy-cleanup-confirm-btn"
                  onClick={() => void handleRunBulkCleanup()}
                >
                  {cleaningUp ? (
                    <T>Running cleanup...</T>
                  ) : cleanupMode === "delete" ? (
                    <T>Delete matching unpinned</T>
                  ) : cleanupMode === "restore" ? (
                    <T>Restore matching archived</T>
                  ) : (
                    <T>Archive matching unpinned</T>
                  )}
                </Button>
              </AlertDialogFooter>
            </AlertDialogPopup>
          </AlertDialog>
        </>
      )}
    </section>
  );
}
