import type { BrowserProfile, PreviewAutomationWorkflowStep } from "@t3tools/contracts";
import { T, useGT } from "gt-react";
import { CircleAlert, CircleStop, Globe2, Play, Plus, Save, Video } from "lucide-react";
import { useState } from "react";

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
import { Skeleton } from "~/components/ui/skeleton";

import { botPlaybookFreeSlug } from "./BotPlaybooksTab";
import type {
  BotPlaybookDraftInput,
  BotShowMeRecordingState,
  BotWorkspaceActionResult,
} from "./BotWorkspaceRightPanel";

export interface BotBrowserTabProps {
  readonly browserProfileId: string | null;
  readonly profiles: readonly BrowserProfile[];
  readonly recording: BotShowMeRecordingState;
  /** Slugs already used by this bot's playbooks; a recording never overwrites one. */
  readonly playbookSlugs?: readonly string[] | undefined;
  readonly loading?: boolean | undefined;
  readonly onSelectProfile?:
    | ((profileId: BrowserProfile["id"]) => BotWorkspaceActionResult)
    | undefined;
  readonly onCreateDedicatedProfile?: (() => BotWorkspaceActionResult) | undefined;
  readonly onOpenBrowserTab?: ((profileId: BrowserProfile["id"]) => void) | undefined;
  readonly onOpenEphemeralTab?: (() => void) | undefined;
  readonly onStartRecording?: (() => BotWorkspaceActionResult) | undefined;
  readonly onStopRecording?: (() => BotWorkspaceActionResult) | undefined;
  readonly onSavePlaybook?:
    | ((input: BotPlaybookDraftInput) => BotWorkspaceActionResult)
    | undefined;
}

function botWorkflowStepKey(step: PreviewAutomationWorkflowStep): string {
  return [
    step.timestamp,
    step.action,
    step.url,
    step.ariaLabel ?? "",
    step.placeholder ?? "",
    step.dataTestId ?? "",
    step.selector ?? "",
    step.value ?? "",
    String(step.checked ?? ""),
  ].join("\n");
}

export function botWorkflowStepTarget(step: PreviewAutomationWorkflowStep): string {
  return (
    step.ariaLabel ?? step.placeholder ?? step.dataTestId ?? step.selector ?? step.role ?? step.url
  );
}

function stepVariant(action: PreviewAutomationWorkflowStep["action"]) {
  if (action === "input") return "info" as const;
  if (action === "submit") return "warning" as const;
  if (action === "navigate") return "outline" as const;
  return "secondary" as const;
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function BrowserSkeleton() {
  return (
    <div className="space-y-3">
      <Skeleton className="h-24 w-full" shape="card" />
      <Skeleton className="h-40 w-full" shape="card" />
    </div>
  );
}

export function BotBrowserTab(props: BotBrowserTabProps) {
  const gt = useGT();
  const [selectedProfileOverride, setSelectedProfileOverride] = useState<string | null>(null);
  const [titleDraft, setTitleDraft] = useState<{
    readonly reviewKey: string;
    readonly value: string;
  } | null>(null);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  const selectableProfiles = props.profiles.filter(
    (profile, index) =>
      (profile.kind === "persistent" || profile.id === props.browserProfileId) &&
      props.profiles.findIndex((candidate) => candidate.id === profile.id) === index,
  );
  const selectedProfileId =
    selectedProfileOverride ?? props.browserProfileId ?? selectableProfiles[0]?.id ?? null;
  const selectedProfile = selectableProfiles.find((profile) => profile.id === selectedProfileId);
  const assignedProfile = selectableProfiles.find(
    (profile) => profile.id === props.browserProfileId,
  );
  const reviewKey =
    props.recording.status === "review"
      ? (props.recording.startedAt ?? props.recording.stoppedAt ?? "review")
      : "";
  const playbookTitle =
    titleDraft?.reviewKey === reviewKey ? titleDraft.value : gt("Recorded workflow");

  const selectProfile = (value: string | null) => {
    if (value === null) return;
    const profileId = value as BrowserProfile["id"];
    setSelectedProfileOverride(profileId);
    void props.onSelectProfile?.(profileId);
  };

  const savePlaybook = () => {
    const save = props.onSavePlaybook;
    if (props.recording.status !== "review" || !save) return;
    const title = playbookTitle.trim();
    const slug = botPlaybookFreeSlug(title, props.playbookSlugs ?? []);
    if (slug === null) return;
    setSaveError(null);
    setSaving(true);
    void Promise.resolve()
      .then(() =>
        save({
          slug,
          title,
          content: props.recording.status === "review" ? props.recording.markdown : "",
          expectedSha256: null,
        }),
      )
      .then(
        () => setSaving(false),
        (error: unknown) => {
          setSaving(false);
          setSaveError(errorMessage(error));
        },
      );
  };

  if (props.loading) return <BrowserSkeleton />;

  return (
    <div className="space-y-4">
      <section className="rounded-lg border border-border bg-card p-3">
        <div className="flex items-start justify-between gap-2">
          <div>
            <h3 className="text-sm font-semibold text-foreground">
              <T>Dedicated browser profile</T>
            </h3>
            <p className="mt-1 text-xs text-muted-foreground">
              <T>Keep this bot's cookies, sign-ins, and browsing state separate.</T>
            </p>
          </div>
          {props.browserProfileId ? (
            <Badge size="sm" variant="success">
              <T>Assigned</T>
            </Badge>
          ) : (
            <Badge size="sm" variant="outline">
              <T>Not assigned</T>
            </Badge>
          )}
        </div>

        <div className="mt-3 space-y-3">
          <div className="space-y-1.5">
            <Label htmlFor="bot-browser-profile">
              <T>Profile</T>
            </Label>
            <Select onValueChange={selectProfile} value={selectedProfileId}>
              <SelectTrigger aria-label={gt("Browser profile")} id="bot-browser-profile">
                <SelectValue placeholder={gt("Select a browser profile")} />
              </SelectTrigger>
              <SelectPopup>
                {selectableProfiles.map((profile) => (
                  <SelectItem key={profile.id} value={profile.id}>
                    {profile.name}
                  </SelectItem>
                ))}
              </SelectPopup>
            </Select>
          </div>

          {assignedProfile ? (
            <p className="text-xs text-muted-foreground">
              {gt("Assigned profile: {name}", { name: assignedProfile.name })}
            </p>
          ) : (
            <div className="rounded-lg border border-dashed border-border px-3 py-3">
              <p className="text-sm font-medium text-foreground">
                <T>No dedicated profile yet</T>
              </p>
              <p className="mt-1 text-xs text-muted-foreground">
                <T>Create one to isolate this bot's browsing from your personal browser state.</T>
              </p>
              <Button
                className="mt-3"
                disabled={!props.onCreateDedicatedProfile}
                onClick={() => void props.onCreateDedicatedProfile?.()}
                size="sm"
                variant="outline"
              >
                <Plus />
                <T>Create dedicated profile</T>
              </Button>
            </div>
          )}

          <div className="flex flex-wrap gap-2">
            <Button
              disabled={!selectedProfile || !props.onOpenBrowserTab}
              onClick={() => selectedProfile && props.onOpenBrowserTab?.(selectedProfile.id)}
              size="sm"
            >
              <Globe2 />
              <T>Open Browser Tab</T>
            </Button>
            <Button
              disabled={!props.onOpenEphemeralTab}
              onClick={() => props.onOpenEphemeralTab?.()}
              size="sm"
              variant="outline"
            >
              <Play />
              <T>Open Ephemeral Tab</T>
            </Button>
          </div>
        </div>
      </section>

      <section className="rounded-lg border border-border bg-card p-3">
        <div className="flex items-start justify-between gap-2">
          <div>
            <h3 className="text-sm font-semibold text-foreground">
              <T>Show Me workflow recorder</T>
            </h3>
            <p className="mt-1 text-xs text-muted-foreground">
              <T>Capture clicks, inputs, submits, and navigations as a reusable playbook.</T>
            </p>
          </div>
          <Badge
            size="sm"
            variant={
              props.recording.status === "recording"
                ? "info"
                : props.recording.status === "review"
                  ? "warning"
                  : "outline"
            }
          >
            {props.recording.status === "recording" ? (
              <T>Recording</T>
            ) : props.recording.status === "review" ? (
              <T>Review</T>
            ) : (
              <T>Idle</T>
            )}
          </Badge>
        </div>

        {props.recording.status === "idle" ? (
          <div className="mt-3 rounded-lg border border-dashed border-border px-3 py-4 text-center">
            <Video className="mx-auto size-5 text-muted-foreground" />
            <p className="mt-2 text-sm font-medium text-foreground">
              <T>Ready to record</T>
            </p>
            <p className="mt-1 text-xs text-muted-foreground">
              <T>Open the bot's browser tab, then demonstrate the workflow once.</T>
            </p>
            <Button
              className="mt-3"
              disabled={!props.onStartRecording}
              onClick={() => void props.onStartRecording?.()}
              size="sm"
            >
              <Video />
              <T>Start Show Me Recording</T>
            </Button>
          </div>
        ) : null}

        {props.recording.status === "recording" ? (
          <div className="mt-3 rounded-lg border border-info/32 bg-info/8 px-3 py-3">
            <div className="flex items-start gap-2">
              <Video className="mt-0.5 size-4 shrink-0 text-info-foreground" />
              <div className="min-w-0 flex-1">
                <p className="text-sm font-medium text-foreground">
                  <T>Recording in the bot's preview tab</T>
                </p>
                <p className="mt-1 text-xs text-muted-foreground">
                  {props.recording.stepCount === undefined
                    ? gt("Perform the workflow once. Password values are redacted.")
                    : gt(
                        "{count, plural, one {{count} step captured} other {{count} steps captured}}",
                        {
                          count: props.recording.stepCount,
                        },
                      )}
                </p>
                <Button
                  className="mt-3"
                  disabled={!props.onStopRecording}
                  onClick={() => void props.onStopRecording?.()}
                  size="sm"
                  variant="outline"
                >
                  <CircleStop />
                  <T>Stop Recording</T>
                </Button>
              </div>
            </div>
          </div>
        ) : null}

        {props.recording.status === "review" ? (
          <div className="mt-3 space-y-3">
            <div className="rounded-lg border border-border">
              <div className="border-b border-border px-3 py-2">
                <p className="text-sm font-medium text-foreground">
                  {gt(
                    "{count, plural, one {{count} captured step} other {{count} captured steps}}",
                    {
                      count: props.recording.steps.length,
                    },
                  )}
                </p>
              </div>
              <div className="max-h-64 overflow-y-auto">
                {props.recording.steps.map((step, index) => (
                  <div
                    className="flex items-start gap-2 border-b border-border px-3 py-2 last:border-b-0"
                    key={botWorkflowStepKey(step)}
                  >
                    <Badge size="sm" variant="outline">
                      {index + 1}
                    </Badge>
                    <div className="min-w-0 flex-1">
                      <div className="flex min-w-0 items-center gap-2">
                        <Badge size="sm" variant={stepVariant(step.action)}>
                          {step.action}
                        </Badge>
                        <span className="min-w-0 truncate text-sm text-foreground">
                          {botWorkflowStepTarget(step)}
                        </span>
                      </div>
                      {step.value ? (
                        <code className="mt-1 block truncate text-xs text-muted-foreground">
                          {step.value}
                        </code>
                      ) : null}
                    </div>
                  </div>
                ))}
              </div>
            </div>

            <div className="space-y-1.5">
              <Label htmlFor="bot-show-me-playbook-title">
                <T>Playbook title</T>
              </Label>
              <Input
                aria-label={gt("Playbook title")}
                id="bot-show-me-playbook-title"
                onChange={(event) => setTitleDraft({ reviewKey, value: event.target.value })}
                placeholder={gt("Name this workflow")}
                value={playbookTitle}
              />
            </div>

            {saveError ? (
              <div className="rounded-lg border border-destructive/32 bg-destructive/8 px-3 py-2 text-sm text-destructive">
                <div className="flex items-start gap-2">
                  <CircleAlert className="mt-0.5 size-4 shrink-0" />
                  <p>{saveError}</p>
                </div>
              </div>
            ) : null}

            <Button
              className="w-full"
              disabled={saving || playbookTitle.trim().length === 0 || !props.onSavePlaybook}
              onClick={savePlaybook}
              size="sm"
            >
              <Save />
              {saving ? <T>Saving…</T> : <T>Save as Playbook</T>}
            </Button>
          </div>
        ) : null}
      </section>
    </div>
  );
}
