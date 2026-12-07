import { squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import {
  AGY_SPACE_ARTIFACT_MAX_BYTES,
  type AgySpaceArtifact,
  type EnvironmentId,
  type SpaceId,
} from "@t3tools/contracts";
import { T, useGT, Var } from "gt-react";
import {
  FileCode2Icon,
  FilePlus2Icon,
  FileTextIcon,
  SaveIcon,
  Trash2Icon,
  UploadIcon,
  XIcon,
} from "lucide-react";
import { useRef, useState } from "react";

import { Alert, AlertDescription } from "~/components/ui/alert";
import { Badge } from "~/components/ui/badge";
import { Button } from "~/components/ui/button";
import { Input } from "~/components/ui/input";
import { Label } from "~/components/ui/label";
import { Textarea } from "~/components/ui/textarea";
import {
  useDeleteAgySpaceArtifact,
  useReadAgySpaceArtifact,
  useWriteAgySpaceArtifact,
} from "~/state/agyBotsV2";

function formatBytes(sizeBytes: number): string {
  if (sizeBytes < 1024) return `${sizeBytes} B`;
  if (sizeBytes < 1024 * 1024) return `${(sizeBytes / 1024).toFixed(1)} KB`;
  return `${(sizeBytes / (1024 * 1024)).toFixed(2)} MB`;
}

function errorMessageOf(error: unknown, fallback: string): string {
  if (error instanceof Error && error.message.trim().length > 0) return error.message;
  if (typeof error === "string" && error.trim().length > 0) return error;
  return fallback;
}

async function readUploadedTextFile(file: File): Promise<string | null> {
  try {
    return await file.text();
  } catch {
    return null;
  }
}

function inferMimeType(relativePath: string): string {
  const lower = relativePath.toLowerCase();
  if (lower.endsWith(".md") || lower.endsWith(".markdown")) return "text/markdown";
  if (lower.endsWith(".json")) return "application/json";
  if (lower.endsWith(".ts") || lower.endsWith(".tsx")) return "text/typescript";
  if (lower.endsWith(".js") || lower.endsWith(".jsx")) return "text/javascript";
  if (lower.endsWith(".yaml") || lower.endsWith(".yml")) return "application/yaml";
  return "text/plain";
}

export interface AgySpaceArtifactsPanelProps {
  readonly environmentId: EnvironmentId;
  readonly spaceId: SpaceId;
  readonly artifacts: readonly AgySpaceArtifact[];
  readonly readOnly?: boolean | undefined;
}

export function AgySpaceArtifactsPanel({
  environmentId,
  spaceId,
  artifacts,
  readOnly = false,
}: AgySpaceArtifactsPanelProps) {
  const gt = useGT();
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const [selectedPath, setSelectedPath] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const [draftPath, setDraftPath] = useState("");
  const [draftTitle, setDraftTitle] = useState("");
  const [draftContent, setDraftContent] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState<{
    readonly tone: "error" | "info";
    readonly message: string;
  } | null>(null);

  const effectivePath =
    selectedPath !== null && artifacts.some((artifact) => artifact.relativePath === selectedPath)
      ? selectedPath
      : (artifacts[0]?.relativePath ?? null);

  const artifactQuery = useReadAgySpaceArtifact(
    environmentId,
    !creating && effectivePath !== null ? { spaceId, relativePath: effectivePath } : null,
  );
  const writeArtifact = useWriteAgySpaceArtifact(environmentId);
  const deleteArtifact = useDeleteAgySpaceArtifact(environmentId);

  const loadedArtifact = artifactQuery.data?.artifact ?? null;
  const loadedContent = artifactQuery.data?.content ?? "";
  const editorContent = draftContent !== null ? draftContent : loadedContent;
  const canMutate = !readOnly && writeArtifact.allowed;

  const openCreateForm = () => {
    setCreating(true);
    setDraftPath("notes/brief.md");
    setDraftTitle("");
    setDraftContent("");
    setFeedback(null);
  };

  const selectArtifact = (relativePath: string) => {
    setCreating(false);
    setSelectedPath(relativePath);
    setDraftContent(null);
    setFeedback(null);
  };

  const handleSave = async () => {
    const targetPath = creating ? draftPath.trim() : effectivePath;
    if (!targetPath) return;
    setBusy(true);
    setFeedback(null);
    const title = draftTitle.trim();
    const result = await writeArtifact.run({
      spaceId,
      relativePath: targetPath,
      ...(title.length > 0 ? { title } : {}),
      mimeType: inferMimeType(targetPath),
      content: editorContent,
      ...(!creating && loadedArtifact ? { expectedSha256: loadedArtifact.sha256 } : {}),
    });
    setBusy(false);
    if (result._tag === "Failure") {
      setFeedback({
        tone: "error",
        message: errorMessageOf(squashAtomCommandFailure(result), gt`Failed to save artifact.`),
      });
      return;
    }
    setCreating(false);
    setSelectedPath(targetPath);
    setDraftContent(null);
    setDraftTitle("");
    setFeedback({ tone: "info", message: gt`Artifact saved.` });
  };

  const handleDelete = async (artifact: AgySpaceArtifact) => {
    setBusy(true);
    setFeedback(null);
    const result = await deleteArtifact.run({
      spaceId,
      relativePath: artifact.relativePath,
      expectedSha256: artifact.sha256,
    });
    setBusy(false);
    if (result._tag === "Failure") {
      setFeedback({
        tone: "error",
        message: errorMessageOf(squashAtomCommandFailure(result), gt`Failed to delete artifact.`),
      });
      return;
    }
    if (selectedPath === artifact.relativePath) {
      setSelectedPath(null);
      setDraftContent(null);
    }
    setFeedback({ tone: "info", message: gt`Artifact deleted.` });
  };

  const handleFileUpload = async (file: File | null) => {
    if (!file) return;
    if (file.size > AGY_SPACE_ARTIFACT_MAX_BYTES) {
      setFeedback({
        tone: "error",
        message: gt`File exceeds the 512 KB shared artifact size limit.`,
      });
      return;
    }
    const text = await readUploadedTextFile(file);
    if (text === null) {
      setFeedback({ tone: "error", message: gt`Could not read uploaded file as text.` });
      return;
    }
    setBusy(true);
    setFeedback(null);
    const relativePath = file.name.replaceAll("\\", "/");
    const result = await writeArtifact.run({
      spaceId,
      relativePath,
      title: file.name,
      mimeType: file.type || inferMimeType(relativePath),
      content: text,
    });
    setBusy(false);
    if (result._tag === "Failure") {
      setFeedback({
        tone: "error",
        message: errorMessageOf(squashAtomCommandFailure(result), gt`Failed to upload artifact.`),
      });
      return;
    }
    setCreating(false);
    setSelectedPath(relativePath);
    setDraftContent(null);
    setFeedback({ tone: "info", message: gt`Uploaded artifact.` });
  };

  return (
    <section className="space-y-3 rounded-xl border border-border bg-card p-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <FileCode2Icon aria-hidden className="size-4 text-muted-foreground" />
          <h3 className="text-sm font-semibold text-foreground">{gt`Shared Artifacts`}</h3>
          <Badge variant="secondary" size="sm">
            {artifacts.length}
          </Badge>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <input
            ref={fileInputRef}
            type="file"
            className="hidden"
            onChange={(event) => {
              const file = event.target.files?.[0] ?? null;
              event.target.value = "";
              void handleFileUpload(file);
            }}
          />
          <Button
            size="xs"
            variant="outline"
            disabled={busy || !canMutate}
            onClick={() => fileInputRef.current?.click()}
          >
            <UploadIcon aria-hidden />
            {gt`Upload File`}
          </Button>
          <Button
            size="xs"
            variant="secondary"
            disabled={busy || !canMutate}
            onClick={openCreateForm}
          >
            <FilePlus2Icon aria-hidden />
            {gt`New Artifact`}
          </Button>
        </div>
      </div>

      {feedback !== null ? (
        <Alert variant={feedback.tone === "error" ? "error" : "info"}>
          <AlertDescription>{feedback.message}</AlertDescription>
        </Alert>
      ) : null}

      <div className="grid grid-cols-1 gap-3 lg:grid-cols-12">
        <div className="space-y-1.5 lg:col-span-4">
          {artifacts.length === 0 && !creating ? (
            <p className="rounded-lg border border-dashed border-border p-3 text-xs text-muted-foreground">
              {gt`No shared files yet. Create a markdown note or upload a file so member bots can share it.`}
            </p>
          ) : (
            artifacts.map((artifact) => {
              const isSelected = !creating && effectivePath === artifact.relativePath;
              return (
                <div
                  key={artifact.id}
                  className={
                    isSelected
                      ? "flex items-center justify-between gap-2 rounded-lg border border-primary/40 bg-primary/5 p-2"
                      : "flex items-center justify-between gap-2 rounded-lg border border-border/70 bg-background p-2"
                  }
                >
                  <button
                    type="button"
                    className="min-w-0 flex-1 text-left"
                    onClick={() => selectArtifact(artifact.relativePath)}
                  >
                    <div className="flex items-center gap-1.5">
                      <FileTextIcon
                        aria-hidden
                        className="size-3.5 shrink-0 text-muted-foreground"
                      />
                      <span className="truncate text-xs font-medium text-foreground">
                        {artifact.title}
                      </span>
                    </div>
                    <p className="truncate font-mono text-2xs text-muted-foreground">
                      {artifact.relativePath} · {formatBytes(artifact.sizeBytes)}
                    </p>
                  </button>
                  <Button
                    size="icon-xs"
                    variant="ghost-destructive"
                    disabled={busy || !deleteArtifact.allowed || readOnly}
                    aria-label={gt`Delete artifact`}
                    onClick={() => {
                      void handleDelete(artifact);
                    }}
                  >
                    <Trash2Icon aria-hidden />
                  </Button>
                </div>
              );
            })
          )}
        </div>

        <div className="space-y-2.5 lg:col-span-8">
          {creating ? (
            <div className="space-y-2.5 rounded-lg border border-border bg-background p-3">
              <div className="flex items-center justify-between gap-2">
                <span className="text-xs font-semibold text-foreground">{gt`Create Artifact`}</span>
                <Button
                  size="icon-xs"
                  variant="ghost"
                  aria-label={gt`Cancel new artifact`}
                  onClick={() => {
                    setCreating(false);
                    setDraftContent(null);
                  }}
                >
                  <XIcon aria-hidden />
                </Button>
              </div>
              <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                <div className="space-y-1">
                  <Label htmlFor="space-artifact-path">{gt`Relative path`}</Label>
                  <Input
                    id="space-artifact-path"
                    size="sm"
                    value={draftPath}
                    onChange={(event) => setDraftPath(event.target.value)}
                    placeholder="docs/plan.md"
                  />
                </div>
                <div className="space-y-1">
                  <Label htmlFor="space-artifact-title">{gt`Title (optional)`}</Label>
                  <Input
                    id="space-artifact-title"
                    size="sm"
                    value={draftTitle}
                    onChange={(event) => setDraftTitle(event.target.value)}
                    placeholder={gt`Architecture Plan`}
                  />
                </div>
              </div>
              <div className="space-y-1">
                <Label htmlFor="space-artifact-content">{gt`Content`}</Label>
                <Textarea
                  id="space-artifact-content"
                  rows={8}
                  value={editorContent}
                  onChange={(event) => setDraftContent(event.target.value)}
                  placeholder={gt`Write markdown, JSON, or notes shared across bots...`}
                />
              </div>
              <div className="flex justify-end gap-2">
                <Button
                  size="xs"
                  variant="default"
                  disabled={busy || !canMutate || draftPath.trim().length === 0}
                  onClick={() => {
                    void handleSave();
                  }}
                >
                  <SaveIcon aria-hidden />
                  {gt`Create Artifact`}
                </Button>
              </div>
            </div>
          ) : effectivePath !== null ? (
            <div className="space-y-2.5 rounded-lg border border-border bg-background p-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="min-w-0">
                  <p className="truncate text-xs font-semibold text-foreground">
                    {loadedArtifact?.title ?? effectivePath}
                  </p>
                  <p className="truncate font-mono text-2xs text-muted-foreground">
                    {effectivePath}
                  </p>
                </div>
                {loadedArtifact ? (
                  <Badge variant="outline" size="sm">
                    <T>
                      <Var>{loadedArtifact.mimeType}</Var>
                    </T>
                  </Badge>
                ) : null}
              </div>

              {artifactQuery.isPending ? (
                <p className="py-6 text-center text-xs text-muted-foreground">
                  {gt`Loading artifact...`}
                </p>
              ) : (
                <>
                  <Textarea
                    rows={9}
                    value={editorContent}
                    disabled={busy || !canMutate}
                    onChange={(event) => setDraftContent(event.target.value)}
                    aria-label={gt`Artifact content`}
                  />
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-2xs text-muted-foreground">
                      {draftContent !== null && draftContent !== loadedContent
                        ? gt`Unsaved changes`
                        : gt`Saved`}
                    </span>
                    <Button
                      size="xs"
                      variant="default"
                      disabled={
                        busy ||
                        !canMutate ||
                        draftContent === null ||
                        draftContent === loadedContent
                      }
                      onClick={() => {
                        void handleSave();
                      }}
                    >
                      <SaveIcon aria-hidden />
                      {gt`Save Artifact`}
                    </Button>
                  </div>
                </>
              )}
            </div>
          ) : (
            <div className="flex h-full min-h-32 items-center justify-center rounded-lg border border-dashed border-border p-6 text-xs text-muted-foreground">
              {gt`Select an artifact to inspect or edit it.`}
            </div>
          )}
        </div>
      </div>
    </section>
  );
}
