import { useAtomValue } from "@effect/atom-react";
import { squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import type { AgySpace, BotId, EnvironmentId, ProjectId, SpaceId } from "@t3tools/contracts";
import { T, useGT, Var } from "gt-react";
import {
  ArchiveIcon,
  ArchiveRestoreIcon,
  FolderGit2Icon,
  LayersIcon,
  PlusIcon,
  SaveIcon,
  Trash2Icon,
  UsersIcon,
} from "lucide-react";
import { useState } from "react";

import { WorkspacePageHeader } from "~/components/WorkspacePageHeader";
import { BotAvatarBadge } from "~/components/bots/BotAvatarBadge";
import { Alert, AlertDescription } from "~/components/ui/alert";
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
import {
  Empty,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "~/components/ui/empty";
import { Input } from "~/components/ui/input";
import { Label } from "~/components/ui/label";
import {
  Select,
  SelectItem,
  SelectPopup,
  SelectTrigger,
  SelectValue,
} from "~/components/ui/select";
import { SidebarInset } from "~/components/ui/sidebar";
import { Textarea } from "~/components/ui/textarea";
import { isElectron } from "~/env";
import {
  useAgyBotsV2EnvironmentIds,
  useAgySpaceDetail,
  useAgySpaces,
  useDeleteAgySpace,
  useUpsertAgySpace,
} from "~/state/agyBotsV2";
import { botsListAtom } from "~/state/bots";
import { useProjects } from "~/state/entities";
import { useEnvironments, usePrimaryEnvironmentId } from "~/state/environments";
import { AgySpaceArtifactsPanel } from "./AgySpaceArtifactsPanel";

interface SpaceDraft {
  readonly id?: SpaceId;
  readonly name: string;
  readonly description: string;
  readonly icon: string;
  readonly memberBotIds: readonly BotId[];
  readonly projectIds: readonly ProjectId[];
  readonly sharedContext: string;
}

function draftFromSpace(space: AgySpace): SpaceDraft {
  return {
    id: space.id,
    name: space.name,
    description: space.description,
    icon: space.icon ?? "",
    memberBotIds: space.memberBotIds,
    projectIds: space.projectIds,
    sharedContext: space.sharedContext,
  };
}

function emptySpaceDraft(): SpaceDraft {
  return {
    name: "",
    description: "",
    icon: "",
    memberBotIds: [],
    projectIds: [],
    sharedContext: "",
  };
}

function errorMessageOf(error: unknown, fallback: string): string {
  if (error instanceof Error && error.message.trim().length > 0) return error.message;
  if (typeof error === "string" && error.trim().length > 0) return error;
  return fallback;
}

export interface AgySpacesViewProps {
  readonly initialEnvironmentId?: EnvironmentId | null | undefined;
}

export function AgySpacesView({ initialEnvironmentId }: AgySpacesViewProps = {}) {
  const gt = useGT();
  const { environments } = useEnvironments();
  const primaryEnvironmentId = usePrimaryEnvironmentId();
  const v2EnvironmentIds = useAgyBotsV2EnvironmentIds();
  const allBots = useAtomValue(botsListAtom);
  const allProjects = useProjects();

  const [selectedEnvOverride, setSelectedEnvOverride] = useState<EnvironmentId | null>(
    initialEnvironmentId ?? null,
  );
  const activeEnvironmentId: EnvironmentId | null =
    selectedEnvOverride && v2EnvironmentIds.includes(selectedEnvOverride)
      ? selectedEnvOverride
      : primaryEnvironmentId && v2EnvironmentIds.includes(primaryEnvironmentId)
        ? primaryEnvironmentId
        : (v2EnvironmentIds[0] ?? null);

  const [showArchived, setShowArchived] = useState(false);
  const [selectedSpaceId, setSelectedSpaceId] = useState<SpaceId | null>(null);
  const [creatingNew, setCreatingNew] = useState(false);
  const [draftOverride, setDraftOverride] = useState<SpaceDraft | null>(null);
  const [busy, setBusy] = useState(false);
  const [confirmDeleteOpen, setConfirmDeleteOpen] = useState(false);
  const [feedback, setFeedback] = useState<{
    readonly tone: "error" | "info";
    readonly message: string;
  } | null>(null);

  const spacesQuery = useAgySpaces(activeEnvironmentId, { includeArchived: true });
  const allSpaces = spacesQuery.data?.spaces ?? [];
  const visibleSpaces = allSpaces.filter((space) =>
    showArchived ? space.archivedAt !== null : space.archivedAt === null,
  );

  const resolvedSpaceId: SpaceId | null = creatingNew
    ? null
    : selectedSpaceId !== null && visibleSpaces.some((space) => space.id === selectedSpaceId)
      ? selectedSpaceId
      : (visibleSpaces[0]?.id ?? null);

  const detailQuery = useAgySpaceDetail(
    activeEnvironmentId,
    resolvedSpaceId !== null ? { spaceId: resolvedSpaceId } : null,
  );
  const activeSpace =
    detailQuery.data?.space ?? visibleSpaces.find((space) => space.id === resolvedSpaceId) ?? null;
  const activeArtifacts = detailQuery.data?.artifacts ?? [];

  const upsertSpace = useUpsertAgySpace(activeEnvironmentId);
  const deleteSpace = useDeleteAgySpace(activeEnvironmentId);

  const envBots = allBots.filter((bot) => bot.environmentId === activeEnvironmentId);
  const envProjects = allProjects.filter(
    (project) => project.environmentId === activeEnvironmentId,
  );

  const currentDraft: SpaceDraft | null = creatingNew
    ? (draftOverride ?? emptySpaceDraft())
    : activeSpace
      ? (draftOverride ?? draftFromSpace(activeSpace))
      : null;

  const isDirty = draftOverride !== null;

  const patchDraft = (updater: (base: SpaceDraft) => SpaceDraft) => {
    const base = draftOverride ?? (activeSpace ? draftFromSpace(activeSpace) : emptySpaceDraft());
    setDraftOverride(updater(base));
    setFeedback(null);
  };

  const selectSpace = (spaceId: SpaceId) => {
    setCreatingNew(false);
    setSelectedSpaceId(spaceId);
    setDraftOverride(null);
    setFeedback(null);
  };

  const startNewSpace = () => {
    setCreatingNew(true);
    setDraftOverride(emptySpaceDraft());
    setFeedback(null);
  };

  const toggleBotMembership = (botId: BotId) => {
    patchDraft((base) => {
      const exists = base.memberBotIds.includes(botId);
      return {
        ...base,
        memberBotIds: exists
          ? base.memberBotIds.filter((id) => id !== botId)
          : [...base.memberBotIds, botId],
      };
    });
  };

  const toggleProjectLink = (projectId: ProjectId) => {
    patchDraft((base) => {
      const exists = base.projectIds.includes(projectId);
      return {
        ...base,
        projectIds: exists
          ? base.projectIds.filter((id) => id !== projectId)
          : [...base.projectIds, projectId],
      };
    });
  };

  const handleSave = async () => {
    if (!currentDraft || currentDraft.name.trim().length === 0) return;
    setBusy(true);
    setFeedback(null);
    const trimmedIcon = currentDraft.icon.trim();
    const result = await upsertSpace.run({
      ...(currentDraft.id ? { id: currentDraft.id } : {}),
      name: currentDraft.name.trim(),
      description: currentDraft.description.trim(),
      icon: trimmedIcon.length > 0 ? trimmedIcon : null,
      memberBotIds: [...currentDraft.memberBotIds],
      projectIds: [...currentDraft.projectIds],
      sharedContext: currentDraft.sharedContext,
    });
    setBusy(false);
    if (result._tag === "Failure") {
      setFeedback({
        tone: "error",
        message: errorMessageOf(squashAtomCommandFailure(result), gt`Failed to save space.`),
      });
      return;
    }
    if (result._tag === "Success") {
      setCreatingNew(false);
      setSelectedSpaceId(result.value.space.id);
      setDraftOverride(null);
      setFeedback({
        tone: "info",
        message: result.value.created ? gt`Space created.` : gt`Space saved.`,
      });
    }
  };

  const handleArchiveMode = async (mode: "archive" | "unarchive" | "delete") => {
    if (!activeSpace) return;
    setBusy(true);
    setFeedback(null);
    const result = await deleteSpace.run({ spaceId: activeSpace.id, mode });
    setBusy(false);
    setConfirmDeleteOpen(false);
    if (result._tag === "Failure") {
      setFeedback({
        tone: "error",
        message: errorMessageOf(squashAtomCommandFailure(result), gt`Failed to update space.`),
      });
      return;
    }
    setDraftOverride(null);
    if (mode === "delete" || mode === "archive") {
      setSelectedSpaceId(null);
    }
    setFeedback({
      tone: "info",
      message:
        mode === "archive"
          ? gt`Space archived.`
          : mode === "unarchive"
            ? gt`Space restored.`
            : gt`Space deleted.`,
    });
  };

  const activeCount = allSpaces.filter((space) => space.archivedAt === null).length;
  const archivedCount = allSpaces.filter((space) => space.archivedAt !== null).length;

  return (
    <SidebarInset className="flex h-full min-h-0 flex-col">
      <WorkspacePageHeader electron={isElectron}>
        <div className="flex min-w-0 flex-1 items-center justify-between gap-3">
          <div className="flex min-w-0 items-center gap-2.5">
            <LayersIcon aria-hidden className="size-4 text-muted-foreground" />
            <h1 className="truncate text-sm font-semibold text-foreground">{gt`Shared Spaces`}</h1>
            <Badge variant="secondary" size="sm">
              {activeCount}
            </Badge>
          </div>
          <div className="flex items-center gap-2">
            {v2EnvironmentIds.length > 1 && activeEnvironmentId !== null ? (
              <Select
                value={activeEnvironmentId}
                onValueChange={(value) => {
                  if (value) {
                    setSelectedEnvOverride(value as EnvironmentId);
                    setSelectedSpaceId(null);
                    setDraftOverride(null);
                  }
                }}
              >
                <SelectTrigger size="sm" aria-label={gt`Target environment`}>
                  <SelectValue />
                </SelectTrigger>
                <SelectPopup>
                  {v2EnvironmentIds.map((envId) => {
                    const label =
                      environments.find((candidate) => candidate.environmentId === envId)?.label ??
                      envId;
                    return (
                      <SelectItem key={envId} value={envId}>
                        {label}
                      </SelectItem>
                    );
                  })}
                </SelectPopup>
              </Select>
            ) : null}
            <Button
              size="xs"
              variant="default"
              disabled={!upsertSpace.allowed || busy}
              onClick={startNewSpace}
            >
              <PlusIcon aria-hidden />
              {gt`New Space`}
            </Button>
          </div>
        </div>
      </WorkspacePageHeader>

      {activeEnvironmentId === null ? (
        <div className="flex flex-1 items-center justify-center p-6">
          <Empty>
            <EmptyHeader>
              <EmptyMedia variant="icon">
                <LayersIcon aria-hidden />
              </EmptyMedia>
              <EmptyTitle>{gt`Shared Spaces unavailable`}</EmptyTitle>
              <EmptyDescription>
                {gt`Connect to an environment supporting Bots v2 to create shared multi-bot spaces.`}
              </EmptyDescription>
            </EmptyHeader>
          </Empty>
        </div>
      ) : (
        <div className="mx-auto grid min-h-0 w-full max-w-6xl flex-1 grid-cols-1 gap-4 overflow-y-auto px-4 py-4 sm:px-6 lg:grid-cols-12">
          <aside className="space-y-3 lg:col-span-4">
            <div className="flex items-center gap-1.5">
              <Button
                size="xs-pill"
                variant={!showArchived ? "default" : "outline"}
                onClick={() => {
                  setShowArchived(false);
                  setCreatingNew(false);
                  setDraftOverride(null);
                }}
              >
                <T>
                  Active (<Var>{activeCount}</Var>)
                </T>
              </Button>
              <Button
                size="xs-pill"
                variant={showArchived ? "default" : "outline"}
                onClick={() => {
                  setShowArchived(true);
                  setCreatingNew(false);
                  setDraftOverride(null);
                }}
              >
                <T>
                  Archived (<Var>{archivedCount}</Var>)
                </T>
              </Button>
            </div>

            {visibleSpaces.length === 0 ? (
              <div className="rounded-xl border border-dashed border-border p-4 text-xs text-muted-foreground">
                {showArchived
                  ? gt`No archived spaces.`
                  : gt`No active spaces yet. Create one to share context and files across multiple bots.`}
              </div>
            ) : (
              <div className="space-y-2">
                {visibleSpaces.map((space) => {
                  const selected = !creatingNew && resolvedSpaceId === space.id;
                  return (
                    <button
                      key={space.id}
                      type="button"
                      onClick={() => selectSpace(space.id)}
                      className={
                        selected
                          ? "w-full rounded-xl border border-primary/40 bg-primary/5 p-3 text-left"
                          : "w-full rounded-xl border border-border bg-card p-3 text-left hover:bg-muted/30"
                      }
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="truncate text-sm font-semibold text-foreground">
                          {space.icon ? `${space.icon} ${space.name}` : space.name}
                        </span>
                        {space.archivedAt !== null ? (
                          <Badge variant="secondary" size="sm">
                            {gt`Archived`}
                          </Badge>
                        ) : null}
                      </div>
                      {space.description ? (
                        <p className="mt-0.5 line-clamp-2 text-xs text-muted-foreground">
                          {space.description}
                        </p>
                      ) : null}
                      <div className="mt-2 flex flex-wrap items-center gap-1.5">
                        <Badge variant="outline" size="sm">
                          <T>
                            <Var>{space.memberBotIds.length}</Var> bots
                          </T>
                        </Badge>
                        <Badge variant="outline" size="sm">
                          <T>
                            <Var>{space.artifactCount}</Var> files
                          </T>
                        </Badge>
                      </div>
                    </button>
                  );
                })}
              </div>
            )}
          </aside>

          <main className="space-y-4 lg:col-span-8">
            {feedback !== null ? (
              <Alert variant={feedback.tone === "error" ? "error" : "info"}>
                <AlertDescription>{feedback.message}</AlertDescription>
              </Alert>
            ) : null}

            {currentDraft === null ? (
              <div className="flex min-h-64 items-center justify-center rounded-xl border border-dashed border-border p-8">
                <Empty>
                  <EmptyHeader>
                    <EmptyMedia variant="icon">
                      <LayersIcon aria-hidden />
                    </EmptyMedia>
                    <EmptyTitle>{gt`Select or create a Shared Space`}</EmptyTitle>
                    <EmptyDescription>
                      {gt`Spaces give a team of bots shared markdown context, linked repositories, and a common artifact vault.`}
                    </EmptyDescription>
                  </EmptyHeader>
                </Empty>
              </div>
            ) : (
              <>
                <section className="space-y-4 rounded-xl border border-border bg-card p-4">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <h2 className="text-sm font-semibold text-foreground">
                      {creatingNew ? gt`New Space` : gt`Space Details`}
                    </h2>
                    <div className="flex flex-wrap items-center gap-2">
                      {!creatingNew && activeSpace ? (
                        activeSpace.archivedAt === null ? (
                          <Button
                            size="xs"
                            variant="outline"
                            disabled={busy || !deleteSpace.allowed}
                            onClick={() => {
                              void handleArchiveMode("archive");
                            }}
                          >
                            <ArchiveIcon aria-hidden />
                            {gt`Archive`}
                          </Button>
                        ) : (
                          <Button
                            size="xs"
                            variant="secondary"
                            disabled={busy || !deleteSpace.allowed}
                            onClick={() => {
                              void handleArchiveMode("unarchive");
                            }}
                          >
                            <ArchiveRestoreIcon aria-hidden />
                            {gt`Restore`}
                          </Button>
                        )
                      ) : null}
                      {!creatingNew && activeSpace ? (
                        <Button
                          size="xs"
                          variant="destructive-outline"
                          disabled={busy || !deleteSpace.allowed}
                          onClick={() => setConfirmDeleteOpen(true)}
                        >
                          <Trash2Icon aria-hidden />
                          {gt`Delete`}
                        </Button>
                      ) : null}
                    </div>
                  </div>

                  <div className="grid grid-cols-1 gap-3 sm:grid-cols-12">
                    <div className="space-y-1 sm:col-span-2">
                      <Label htmlFor="space-icon">{gt`Icon`}</Label>
                      <Input
                        id="space-icon"
                        size="sm"
                        value={currentDraft.icon}
                        onChange={(event) =>
                          patchDraft((base) => ({ ...base, icon: event.target.value }))
                        }
                        placeholder="🚀"
                      />
                    </div>
                    <div className="space-y-1 sm:col-span-5">
                      <Label htmlFor="space-name">{gt`Name`}</Label>
                      <Input
                        id="space-name"
                        size="sm"
                        value={currentDraft.name}
                        onChange={(event) =>
                          patchDraft((base) => ({ ...base, name: event.target.value }))
                        }
                        placeholder={gt`Release Engineering`}
                      />
                    </div>
                    <div className="space-y-1 sm:col-span-5">
                      <Label htmlFor="space-description">{gt`Description`}</Label>
                      <Input
                        id="space-description"
                        size="sm"
                        value={currentDraft.description}
                        onChange={(event) =>
                          patchDraft((base) => ({ ...base, description: event.target.value }))
                        }
                        placeholder={gt`Shared context and release artifacts`}
                      />
                    </div>
                  </div>

                  <div className="space-y-2">
                    <div className="flex items-center gap-1.5">
                      <UsersIcon aria-hidden className="size-3.5 text-muted-foreground" />
                      <span className="text-xs font-medium text-foreground">{gt`Member Bots`}</span>
                    </div>
                    {envBots.length === 0 ? (
                      <p className="text-xs text-muted-foreground">
                        {gt`No bots on this environment yet.`}
                      </p>
                    ) : (
                      <div className="flex flex-wrap gap-2">
                        {envBots.map((bot) => {
                          const assigned = currentDraft.memberBotIds.includes(bot.id);
                          return (
                            <Button
                              key={bot.id}
                              size="xs"
                              variant={assigned ? "default" : "outline"}
                              onClick={() => toggleBotMembership(bot.id)}
                            >
                              <BotAvatarBadge avatar={bot.avatar} bot={bot} size="sm" />
                              <span>{bot.name}</span>
                            </Button>
                          );
                        })}
                      </div>
                    )}
                  </div>

                  <div className="space-y-2">
                    <div className="flex items-center gap-1.5">
                      <FolderGit2Icon aria-hidden className="size-3.5 text-muted-foreground" />
                      <span className="text-xs font-medium text-foreground">
                        {gt`Linked Projects`}
                      </span>
                    </div>
                    {envProjects.length === 0 ? (
                      <p className="text-xs text-muted-foreground">
                        {gt`No projects on this environment yet.`}
                      </p>
                    ) : (
                      <div className="flex flex-wrap gap-2">
                        {envProjects.map((project) => {
                          const linked = currentDraft.projectIds.includes(project.id);
                          return (
                            <Button
                              key={project.id}
                              size="xs"
                              variant={linked ? "secondary" : "outline"}
                              onClick={() => toggleProjectLink(project.id)}
                            >
                              <FolderGit2Icon aria-hidden />
                              <span>{project.title}</span>
                            </Button>
                          );
                        })}
                      </div>
                    )}
                  </div>

                  <div className="space-y-1.5">
                    <div className="flex items-center justify-between gap-2">
                      <Label htmlFor="space-shared-context">{gt`Shared Context (Markdown)`}</Label>
                      <span className="text-2xs text-muted-foreground">
                        {isDirty ? gt`Unsaved changes` : gt`Saved`}
                      </span>
                    </div>
                    <Textarea
                      id="space-shared-context"
                      rows={6}
                      value={currentDraft.sharedContext}
                      onChange={(event) =>
                        patchDraft((base) => ({ ...base, sharedContext: event.target.value }))
                      }
                      placeholder={gt`Write shared guidelines, active goals, and conventions injected into member bots...`}
                    />
                  </div>

                  <div className="flex items-center justify-end gap-2">
                    {isDirty ? (
                      <Button
                        size="xs"
                        variant="ghost"
                        disabled={busy}
                        onClick={() => {
                          setDraftOverride(null);
                          if (creatingNew) setCreatingNew(false);
                        }}
                      >
                        {gt`Discard`}
                      </Button>
                    ) : null}
                    <Button
                      size="xs"
                      variant="default"
                      disabled={
                        busy ||
                        !upsertSpace.allowed ||
                        currentDraft.name.trim().length === 0 ||
                        (!creatingNew && !isDirty)
                      }
                      onClick={() => {
                        void handleSave();
                      }}
                    >
                      <SaveIcon aria-hidden />
                      {creatingNew ? gt`Create Space` : gt`Save Space`}
                    </Button>
                  </div>
                </section>

                {!creatingNew && activeSpace !== null ? (
                  <AgySpaceArtifactsPanel
                    environmentId={activeEnvironmentId}
                    spaceId={activeSpace.id}
                    artifacts={activeArtifacts}
                    readOnly={activeSpace.archivedAt !== null}
                  />
                ) : null}
              </>
            )}
          </main>
        </div>
      )}

      <AlertDialog open={confirmDeleteOpen} onOpenChange={setConfirmDeleteOpen}>
        <AlertDialogPopup>
          <AlertDialogHeader>
            <AlertDialogTitle>{gt`Delete Shared Space?`}</AlertDialogTitle>
            <AlertDialogDescription>
              {gt`This permanently deletes the space and all shared artifacts inside it. You can archive a space instead if you may restore it later.`}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogClose render={<Button variant="outline">{gt`Cancel`}</Button>} />
            <Button
              variant="destructive"
              disabled={busy}
              onClick={() => {
                void handleArchiveMode("delete");
              }}
            >
              {gt`Delete Permanently`}
            </Button>
          </AlertDialogFooter>
        </AlertDialogPopup>
      </AlertDialog>
    </SidebarInset>
  );
}
