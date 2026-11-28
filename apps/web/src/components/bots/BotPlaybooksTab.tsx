import type { BotPlaybook } from "@t3tools/contracts";
import { T, useGT, useLocale } from "gt-react";
import { BookOpen, CircleAlert, Clock3, Play, Plus, Save } from "lucide-react";
import { useState } from "react";

import { Badge } from "~/components/ui/badge";
import { Button } from "~/components/ui/button";
import { Input } from "~/components/ui/input";
import { Label } from "~/components/ui/label";
import { Skeleton } from "~/components/ui/skeleton";
import { Textarea } from "~/components/ui/textarea";
import { cn } from "~/lib/utils";

import type { BotPlaybookDraftInput, BotWorkspaceActionResult } from "./BotWorkspaceRightPanel";

export interface BotPlaybooksTabProps {
  readonly playbooks: readonly BotPlaybook[];
  /** The hash of each saved file by path, so an edit only overwrites the version it started from. */
  readonly fileSha256ByPath?: ReadonlyMap<string, string> | undefined;
  readonly loading?: boolean | undefined;
  readonly onSavePlaybook?:
    | ((input: BotPlaybookDraftInput) => BotWorkspaceActionResult)
    | undefined;
  readonly onRunPlaybook?: ((playbook: BotPlaybook) => void) | undefined;
  readonly onSchedulePlaybook?: ((playbook: BotPlaybook) => void) | undefined;
}

interface PlaybookEditorDraft {
  readonly title: string;
  readonly description: string;
  readonly content: string;
}

export function botPlaybookSlugFromTitle(title: string): string | null {
  const slug = title
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9-_]+/g, "-")
    .replace(/-+/g, "-")
    .replace(/^[^a-z0-9]+/, "")
    .replace(/[-_]+$/, "")
    .slice(0, 64);
  return slug.length > 0 ? slug : null;
}

/** A new playbook must not exist yet; an edit must match the file it was read from, when known. */
function playbookExpectedSha256(
  playbook: BotPlaybook | undefined,
  fileSha256ByPath: ReadonlyMap<string, string> | undefined,
): { readonly expectedSha256?: string | null } {
  if (playbook === undefined) return { expectedSha256: null };
  const sha256 = fileSha256ByPath?.get(playbook.relativePath);
  return sha256 === undefined ? {} : { expectedSha256: sha256 };
}

/** The slug for a new playbook, numbered when the title's slug is taken. */
export function botPlaybookFreeSlug(title: string, takenSlugs: readonly string[]): string | null {
  const base = botPlaybookSlugFromTitle(title);
  if (base === null) return null;
  const taken = new Set(takenSlugs);
  let slug = base;
  for (let index = 2; taken.has(slug); index += 1) {
    const suffix = `-${index}`;
    slug = `${base.slice(0, 64 - suffix.length)}${suffix}`;
  }
  return slug;
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function formatUpdatedAt(value: string, locale: string | undefined): string {
  const time = Date.parse(value);
  if (!Number.isFinite(time)) return value;
  return new Intl.DateTimeFormat(locale, { month: "short", day: "numeric" }).format(new Date(time));
}

function PlaybooksSkeleton() {
  return (
    <div className="space-y-3">
      <Skeleton className="h-20 w-full" shape="card" />
      <Skeleton className="h-56 w-full" shape="card" />
    </div>
  );
}

export function BotPlaybooksTab(props: BotPlaybooksTabProps) {
  const gt = useGT();
  const locale = useLocale();
  const [selectedSlug, setSelectedSlug] = useState<string | null>(null);
  const [drafts, setDrafts] = useState<Readonly<Record<string, PlaybookEditorDraft>>>({});
  const [newTitle, setNewTitle] = useState("");
  const [localError, setLocalError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  const playbooks = props.playbooks.toSorted((left, right) =>
    left.title.localeCompare(right.title),
  );
  const selectedPlaybook = playbooks.find((playbook) => playbook.slug === selectedSlug);
  const selectedIsLocalDraft =
    selectedSlug !== null && selectedPlaybook === undefined && Object.hasOwn(drafts, selectedSlug);
  const activeSlug =
    selectedPlaybook?.slug ?? (selectedIsLocalDraft ? selectedSlug : (playbooks[0]?.slug ?? null));
  const activePlaybook =
    activeSlug === null ? undefined : playbooks.find((playbook) => playbook.slug === activeSlug);
  const activeDraft = activeSlug === null ? undefined : drafts[activeSlug];
  const title = activeDraft?.title ?? activePlaybook?.title ?? "";
  const description = activeDraft?.description ?? activePlaybook?.description ?? "";
  const content = activeDraft?.content ?? activePlaybook?.content ?? "";
  const isNew = activeSlug !== null && activePlaybook === undefined && activeDraft !== undefined;
  const dirty =
    activeSlug !== null &&
    (isNew ||
      title !== (activePlaybook?.title ?? "") ||
      description !== (activePlaybook?.description ?? "") ||
      content !== (activePlaybook?.content ?? ""));
  const effectivePlaybook = activePlaybook
    ? {
        ...activePlaybook,
        title,
        description: description.trim() ? description : null,
        content,
      }
    : null;

  const updateDraft = (patch: Partial<PlaybookEditorDraft>) => {
    if (activeSlug === null) return;
    setDrafts((current) => ({
      ...current,
      [activeSlug]: {
        title,
        description,
        content,
        ...current[activeSlug],
        ...patch,
      },
    }));
  };

  const createPlaybook = () => {
    const trimmedTitle = newTitle.trim();
    const slug = botPlaybookSlugFromTitle(trimmedTitle);
    if (slug === null) return;
    if (!playbooks.some((playbook) => playbook.slug === slug)) {
      setDrafts((current) => ({
        ...current,
        [slug]: {
          title: trimmedTitle,
          description: "",
          content: `# ${trimmedTitle}\n\n`,
        },
      }));
    }
    setSelectedSlug(slug);
    setNewTitle("");
    setLocalError(null);
  };

  const saveActive = () => {
    const save = props.onSavePlaybook;
    if (activeSlug === null || !save || title.trim().length === 0) return;
    setLocalError(null);
    setSaving(true);
    void Promise.resolve()
      .then(() =>
        save({
          slug: activeSlug,
          title: title.trim(),
          description: description.trim() ? description.trim() : null,
          content,
          ...playbookExpectedSha256(activePlaybook, props.fileSha256ByPath),
        }),
      )
      .then(
        () => {
          setSaving(false);
          setDrafts((current) => {
            const draft = current[activeSlug];
            if (
              activePlaybook === undefined ||
              draft === undefined ||
              draft.title !== title ||
              draft.description !== description ||
              draft.content !== content
            ) {
              return current;
            }
            const next = { ...current };
            delete next[activeSlug];
            return next;
          });
        },
        (error: unknown) => {
          setSaving(false);
          setLocalError(errorMessage(error));
        },
      );
  };

  if (props.loading) return <PlaybooksSkeleton />;

  return (
    <div className="space-y-4">
      <section className="space-y-2">
        <div className="flex items-center justify-between gap-2">
          <h3 className="text-sm font-semibold text-foreground">
            <T>Saved playbooks</T>
          </h3>
          <Badge size="sm" variant="outline">
            {playbooks.length}
          </Badge>
        </div>
        {playbooks.length === 0 && !isNew ? (
          <div className="rounded-lg border border-dashed border-border px-3 py-5 text-center">
            <BookOpen className="mx-auto size-5 text-muted-foreground" />
            <p className="mt-2 text-sm font-medium text-foreground">
              <T>No playbooks yet</T>
            </p>
            <p className="mt-1 text-xs text-muted-foreground">
              <T>Save repeatable Markdown routines here or record one with Show Me.</T>
            </p>
          </div>
        ) : (
          <div className="grid gap-1.5">
            {playbooks.map((playbook) => {
              const selected = playbook.slug === activeSlug;
              const draft = drafts[playbook.slug];
              const playbookDirty =
                draft !== undefined &&
                (draft.title !== playbook.title ||
                  draft.description !== (playbook.description ?? "") ||
                  draft.content !== playbook.content);
              return (
                <button
                  className={cn(
                    "flex w-full cursor-pointer items-start gap-2 rounded-lg border px-2.5 py-2 text-left transition-colors",
                    selected
                      ? "border-border bg-accent text-foreground"
                      : "border-transparent text-muted-foreground hover:bg-accent/60 hover:text-foreground",
                  )}
                  key={playbook.slug}
                  onClick={() => setSelectedSlug(playbook.slug)}
                  type="button"
                >
                  <BookOpen className="mt-0.5 size-4 shrink-0" />
                  <span className="min-w-0 flex-1">
                    <span className="flex min-w-0 items-center gap-2">
                      <span className="min-w-0 truncate text-sm font-medium">{playbook.title}</span>
                      {playbookDirty ? (
                        <Badge size="sm" variant="warning">
                          <T>Unsaved</T>
                        </Badge>
                      ) : null}
                    </span>
                    <span className="mt-0.5 block truncate text-xs">
                      {playbook.description ?? formatUpdatedAt(playbook.updatedAt, locale)}
                    </span>
                  </span>
                </button>
              );
            })}
            {isNew && activeSlug !== null ? (
              <button
                className="flex w-full cursor-pointer items-start gap-2 rounded-lg border border-border bg-accent px-2.5 py-2 text-left text-foreground"
                onClick={() => setSelectedSlug(activeSlug)}
                type="button"
              >
                <BookOpen className="mt-0.5 size-4 shrink-0" />
                <span className="min-w-0 flex-1">
                  <span className="flex min-w-0 items-center gap-2">
                    <span className="min-w-0 truncate text-sm font-medium">{title}</span>
                    <Badge size="sm" variant="warning">
                      <T>Unsaved</T>
                    </Badge>
                  </span>
                  <span className="mt-0.5 block truncate text-xs">
                    <T>New playbook draft</T>
                  </span>
                </span>
              </button>
            ) : null}
          </div>
        )}
      </section>

      {activeSlug !== null ? (
        <section className="rounded-lg border border-border bg-card p-3">
          <div className="flex items-start justify-between gap-2">
            <div className="min-w-0">
              <h3 className="truncate text-sm font-semibold text-foreground">{title}</h3>
              <p className="mt-1 text-xs text-muted-foreground">
                <code>playbooks/{activeSlug}.md</code>
              </p>
            </div>
            {dirty ? (
              <Badge size="sm" variant="warning">
                <T>Unsaved</T>
              </Badge>
            ) : null}
          </div>

          <div className="mt-3 space-y-3">
            <div className="space-y-1.5">
              <Label htmlFor="bot-playbook-title">
                <T>Title</T>
              </Label>
              <Input
                aria-label={gt("Playbook title")}
                id="bot-playbook-title"
                onChange={(event) => updateDraft({ title: event.target.value })}
                value={title}
              />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="bot-playbook-description">
                <T>Description</T>
              </Label>
              <Input
                aria-label={gt("Playbook description")}
                id="bot-playbook-description"
                onChange={(event) => updateDraft({ description: event.target.value })}
                placeholder={gt("What this routine accomplishes")}
                value={description}
              />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="bot-playbook-content">
                <T>Markdown instructions</T>
              </Label>
              <Textarea
                aria-label={gt("Playbook Markdown")}
                id="bot-playbook-content"
                onChange={(event) => updateDraft({ content: event.target.value })}
                rows={12}
                value={content}
              />
            </div>
          </div>

          {localError ? (
            <div className="mt-3 rounded-lg border border-destructive/32 bg-destructive/8 px-3 py-2 text-sm text-destructive">
              <div className="flex items-start gap-2">
                <CircleAlert className="mt-0.5 size-4 shrink-0" />
                <p>{localError}</p>
              </div>
            </div>
          ) : null}

          <div className="mt-3 flex flex-wrap gap-2">
            <Button
              disabled={!dirty || saving || title.trim().length === 0 || !props.onSavePlaybook}
              onClick={saveActive}
              size="sm"
            >
              <Save />
              {saving ? <T>Saving…</T> : <T>Save playbook</T>}
            </Button>
            <Button
              disabled={!effectivePlaybook || dirty || !props.onRunPlaybook}
              onClick={() => effectivePlaybook && props.onRunPlaybook?.(effectivePlaybook)}
              size="sm"
              variant="outline"
            >
              <Play />
              <T>Run Now</T>
            </Button>
            <Button
              disabled={!effectivePlaybook || dirty || !props.onSchedulePlaybook}
              onClick={() => effectivePlaybook && props.onSchedulePlaybook?.(effectivePlaybook)}
              size="sm"
              variant="outline"
            >
              <Clock3 />
              <T>Schedule Routine</T>
            </Button>
          </div>
        </section>
      ) : null}

      <section className="rounded-lg border border-border bg-card p-3">
        <div className="space-y-2">
          <Label htmlFor="bot-new-playbook-title">
            <T>New playbook</T>
          </Label>
          <div className="flex gap-2">
            <Input
              aria-label={gt("New playbook title")}
              id="bot-new-playbook-title"
              onChange={(event) => setNewTitle(event.target.value)}
              placeholder={gt("Weekly repository review")}
              value={newTitle}
            />
            <Button
              disabled={botPlaybookSlugFromTitle(newTitle) === null}
              onClick={createPlaybook}
              size="sm"
              variant="outline"
            >
              <Plus />
              <T>New playbook</T>
            </Button>
          </div>
          <p className="text-xs text-muted-foreground">
            <T>Create an unsaved Markdown routine in playbooks.</T>
          </p>
        </div>
      </section>
    </div>
  );
}
