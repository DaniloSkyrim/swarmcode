import type { AgySwarmTimelineEvent, AgySwarmTimelineEventKind } from "@t3tools/contracts";
import { msg, T, useGT, useMessages, type Msg } from "gt-react";
import {
  CameraIcon,
  CheckIcon,
  CopyIcon,
  FileTextIcon,
  GitCommitHorizontalIcon,
  LightbulbIcon,
  RefreshCwIcon,
  ShieldCheckIcon,
  ZapIcon,
} from "lucide-react";
import { useState } from "react";

import { Badge } from "~/components/ui/badge";
import { Button } from "~/components/ui/button";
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
import { MiddleTruncate } from "~/components/ui/middle-truncate";
import { toastManager } from "~/components/ui/toast";
import { isImagePath } from "./swarmFormatters";

const EVENT_LABELS: Readonly<Record<AgySwarmTimelineEventKind, string | Msg>> = {
  diff_landed: msg("Diff landed"),
  artifact: msg("Artifact"),
  screenshot: msg("Screenshot"),
  decision: msg("Decision"),
  gate: msg("Gate"),
  failover: msg("Failover"),
  recovery: msg("Recovery"),
};

const EVENT_VARIANTS: Readonly<
  Record<AgySwarmTimelineEventKind, "success" | "info" | "warning" | "outline" | "secondary">
> = {
  diff_landed: "success",
  artifact: "outline",
  screenshot: "info",
  decision: "secondary",
  gate: "info",
  failover: "warning",
  recovery: "success",
};

function TimelineKindIcon(props: { readonly kind: AgySwarmTimelineEventKind }) {
  switch (props.kind) {
    case "diff_landed":
      return (
        <GitCommitHorizontalIcon
          aria-hidden
          className="size-3.5 shrink-0 text-success-foreground"
        />
      );
    case "screenshot":
      return <CameraIcon aria-hidden className="size-3.5 shrink-0 text-info-foreground" />;
    case "decision":
      return <LightbulbIcon aria-hidden className="size-3.5 shrink-0 text-warning-foreground" />;
    case "gate":
      return <ShieldCheckIcon aria-hidden className="size-3.5 shrink-0 text-info-foreground" />;
    case "failover":
      return <ZapIcon aria-hidden className="size-3.5 shrink-0 text-warning-foreground" />;
    case "recovery":
      return <RefreshCwIcon aria-hidden className="size-3.5 shrink-0 text-success-foreground" />;
    default:
      return <FileTextIcon aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />;
  }
}

function formatTimelineTime(iso: string): string {
  const parsed = Date.parse(iso);
  if (!Number.isFinite(parsed)) return iso;
  return new Date(parsed).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
}

export function SwarmTimelineSection(props: {
  readonly events: ReadonlyArray<AgySwarmTimelineEvent>;
  readonly onSelectMember?: ((memberName: string) => void) | undefined;
}) {
  const gt = useGT();
  const resolve = useMessages();
  const [previewEvent, setPreviewEvent] = useState<AgySwarmTimelineEvent | null>(null);
  const [copiedPath, setCopiedPath] = useState<string | null>(null);

  if (props.events.length === 0) return null;

  const copyPath = (path: string) => {
    if (typeof navigator === "undefined" || !navigator.clipboard) return;
    void navigator.clipboard.writeText(path).then(
      () => {
        setCopiedPath(path);
        toastManager.add({ type: "success", title: gt`Copied path` });
      },
      () => {
        toastManager.add({ type: "error", title: gt`Could not copy path` });
      },
    );
  };

  return (
    <section className="flex flex-col gap-2" data-testid="swarm-overview-timeline">
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-1.5">
          <h3 className="text-3xs font-semibold uppercase tracking-wider text-muted-foreground/80">
            <T>Timeline</T>
          </h3>
          <span className="font-mono text-2xs tabular-nums text-muted-foreground">
            {props.events.length}
          </span>
        </div>
      </div>

      <ol className="flex flex-col gap-1.5">
        {props.events.map((event, index) => {
          const key = event.id ?? `${event.kind}:${event.at}:${index}`;
          return (
            <li
              key={key}
              className="flex flex-col gap-1 rounded-lg border border-border/60 bg-card/45 px-3 py-2"
              data-timeline-kind={event.kind}
            >
              <div className="flex flex-wrap items-center gap-1.5">
                <TimelineKindIcon kind={event.kind} />
                <span className="min-w-0 flex-1 truncate text-xs font-medium text-foreground">
                  {event.title}
                </span>
                <Badge variant={EVENT_VARIANTS[event.kind]} size="sm">
                  {resolve(EVENT_LABELS[event.kind])}
                </Badge>
                {event.member ? (
                  props.onSelectMember ? (
                    <button
                      type="button"
                      onClick={() => props.onSelectMember?.(event.member!)}
                      className="cursor-pointer rounded-sm bg-muted/70 px-1.5 py-0.5 font-mono text-2xs text-foreground hover:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
                    >
                      @{event.member}
                    </button>
                  ) : (
                    <span className="rounded-sm bg-muted/70 px-1.5 py-0.5 font-mono text-2xs text-muted-foreground">
                      @{event.member}
                    </span>
                  )
                ) : null}
                <span className="font-mono text-2xs tabular-nums text-muted-foreground">
                  {formatTimelineTime(event.at)}
                </span>
              </div>

              {event.summary ? (
                <p className="whitespace-pre-wrap wrap-anywhere text-xs leading-5 text-muted-foreground">
                  {event.summary}
                </p>
              ) : null}

              {event.path ? (
                <div className="flex items-center gap-1.5 pt-0.5">
                  <button
                    type="button"
                    data-testid={`timeline-preview-${key}`}
                    onClick={() => setPreviewEvent(event)}
                    className="flex min-w-0 flex-1 cursor-pointer items-center gap-1 rounded-md border border-border/50 bg-background/60 px-2 py-1 text-left font-mono text-2xs text-info-foreground hover:border-border hover:bg-muted/40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
                  >
                    <MiddleTruncate value={event.path} showTitle={false} />
                  </button>
                  <Button
                    type="button"
                    variant="ghost-muted"
                    size="icon-micro"
                    aria-label={gt`Copy path`}
                    onClick={() => copyPath(event.path!)}
                  >
                    {copiedPath === event.path ? <CheckIcon /> : <CopyIcon />}
                  </Button>
                </div>
              ) : null}
            </li>
          );
        })}
      </ol>

      <Dialog
        open={previewEvent !== null}
        onOpenChange={(nextOpen) => {
          if (!nextOpen) setPreviewEvent(null);
        }}
      >
        <DialogPopup>
          <DialogHeader>
            <DialogTitle>{previewEvent?.title ?? gt`Timeline item`}</DialogTitle>
            <DialogDescription>
              {previewEvent ? resolve(EVENT_LABELS[previewEvent.kind]) : ""}
            </DialogDescription>
          </DialogHeader>
          <DialogPanel>
            {previewEvent ? (
              <div className="flex flex-col gap-3" data-testid="timeline-preview-dialog-body">
                {previewEvent.summary ? (
                  <p className="whitespace-pre-wrap wrap-anywhere text-xs leading-5 text-foreground/90">
                    {previewEvent.summary}
                  </p>
                ) : null}
                {previewEvent.path ? (
                  <div className="flex flex-col gap-2">
                    <div className="flex items-center justify-between gap-2 rounded-md border border-border/60 bg-muted/35 px-2.5 py-2 font-mono text-xs text-foreground">
                      <span className="min-w-0 break-all">{previewEvent.path}</span>
                      <Button
                        type="button"
                        variant="outline"
                        size="micro"
                        onClick={() => copyPath(previewEvent.path!)}
                      >
                        <CopyIcon />
                        <T>Copy</T>
                      </Button>
                    </div>
                    {previewEvent.kind === "screenshot" || isImagePath(previewEvent.path) ? (
                      <div className="overflow-hidden rounded-lg border border-border/60 bg-muted/20 p-2">
                        <p className="text-2xs text-muted-foreground">
                          <T>Screenshot path recorded by swarm:</T>{" "}
                          <span className="font-mono text-foreground">{previewEvent.path}</span>
                        </p>
                      </div>
                    ) : null}
                  </div>
                ) : null}
              </div>
            ) : null}
          </DialogPanel>
          <DialogFooter>
            <DialogClose render={<Button variant="ghost" />}>
              <T>Close</T>
            </DialogClose>
          </DialogFooter>
        </DialogPopup>
      </Dialog>
    </section>
  );
}
