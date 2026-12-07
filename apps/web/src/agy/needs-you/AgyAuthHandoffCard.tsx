import type {
  AgyAuthHandoffReason,
  AgyNeedsYouQuickActionType,
  AgyNeedsYouResolveInput,
  PreviewTabId,
} from "@t3tools/contracts";
import type { ScopedNeedsYouItem } from "@t3tools/client-runtime/agy/selectors";
import { msg, T, useGT, useMessages, Var, type Msg } from "gt-react";
import {
  CheckCircle2Icon,
  ExternalLinkIcon,
  GlobeIcon,
  Maximize2Icon,
  MonitorIcon,
  ShieldAlertIcon,
  XCircleIcon,
} from "lucide-react";
import { useState } from "react";

import { ServerBrowserSurface } from "~/browser/ServerBrowserSurface";
import { Badge } from "~/components/ui/badge";
import { Button } from "~/components/ui/button";
import {
  Dialog,
  DialogDescription,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "~/components/ui/dialog";
import { Input } from "~/components/ui/input";

const AUTH_REASON_LABELS: Readonly<Record<AgyAuthHandoffReason, string | Msg>> = {
  login: msg({ context: "auth handoff reason" })`Login`,
  "2fa": msg({ context: "auth handoff reason" })`2FA`,
  captcha: msg({ context: "auth handoff reason" })`CAPTCHA`,
  oauth: msg({ context: "auth handoff reason" })`OAuth`,
  manual_step: msg({ context: "auth handoff reason" })`Manual step`,
};

function toSafeExternalHttpUrl(rawUrl: string | null | undefined): string | null {
  if (!rawUrl) return null;
  const trimmed = rawUrl.trim();
  if (trimmed.length === 0) return null;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol === "http:" || parsed.protocol === "https:") {
      return parsed.toString();
    }
    return null;
  } catch {
    return null;
  }
}

function formatCountdownHint(expiresAt: string | null | undefined): string | null {
  if (!expiresAt) return null;
  const remainingMs = Date.parse(expiresAt) - Date.now();
  if (!Number.isFinite(remainingMs)) return null;
  if (remainingMs <= 0) return "0m";
  const totalMinutes = Math.max(1, Math.ceil(remainingMs / 60_000));
  if (totalMinutes < 60) return `${totalMinutes}m`;
  const hours = Math.floor(totalMinutes / 60);
  const minutes = totalMinutes % 60;
  return minutes > 0 ? `${hours}h ${minutes}m` : `${hours}h`;
}

export interface AgyAuthHandoffCardProps {
  readonly item: ScopedNeedsYouItem;
  readonly busy: boolean;
  readonly allowed: boolean;
  readonly onResolve: (
    input: AgyNeedsYouResolveInput,
  ) => Promise<{ readonly previewTabId?: PreviewTabId | null | undefined } | null>;
}

export function AgyAuthHandoffCard({ item, busy, allowed, onResolve }: AgyAuthHandoffCardProps) {
  const gt = useGT();
  const m = useMessages();
  const handoff = item.authHandoff;
  const [embeddedOpen, setEmbeddedOpen] = useState(false);
  const [popoutOpen, setPopoutOpen] = useState(false);
  const [overrideTabId, setOverrideTabId] = useState<PreviewTabId | null>(null);
  const [handoffNote, setHandoffNote] = useState("");

  if (handoff === null) return null;

  const activeTabId = overrideTabId ?? handoff.previewTabId;
  const canStreamTakeover = activeTabId !== null && item.threadId !== null;
  const safeExternalUrl = toSafeExternalHttpUrl(handoff.url);
  const countdown = formatCountdownHint(item.expiresAt);
  const isOpen = item.status === "open";

  const triggerTakeover = async (openPopout: boolean) => {
    if (activeTabId === null) {
      const result = await onResolve({
        itemId: item.id,
        actionType: "open_browser_takeover",
      });
      if (result?.previewTabId) {
        setOverrideTabId(result.previewTabId);
      }
    }
    if (openPopout) {
      setPopoutOpen(true);
    } else {
      setEmbeddedOpen(true);
    }
  };

  const handleCompletion = async (actionType: AgyNeedsYouQuickActionType) => {
    const trimmedNote = handoffNote.trim();
    await onResolve({
      itemId: item.id,
      actionType,
      ...(trimmedNote.length > 0 ? { handoffNote: trimmedNote } : {}),
    });
    setEmbeddedOpen(false);
    setPopoutOpen(false);
  };

  return (
    <div className="space-y-3 rounded-lg border border-warning/35 bg-warning/5 p-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2">
          <ShieldAlertIcon aria-hidden className="size-4 text-warning-foreground" />
          <Badge variant="warning" size="sm">
            {m(AUTH_REASON_LABELS[handoff.reason])}
          </Badge>
          {countdown !== null ? (
            <Badge variant="outline" size="sm">
              <T>
                Expires in <Var>{countdown}</Var>
              </T>
            </Badge>
          ) : null}
        </div>
        {handoff.url ? (
          <div className="flex min-w-0 items-center gap-1.5 text-xs text-muted-foreground">
            <GlobeIcon aria-hidden className="size-3.5 shrink-0" />
            <span className="max-w-xs truncate font-mono">{handoff.url}</span>
            {safeExternalUrl !== null ? (
              <a
                href={safeExternalUrl}
                target="_blank"
                rel="noreferrer"
                className="inline-flex items-center text-foreground hover:underline"
                aria-label={gt`Open target URL in external browser`}
              >
                <ExternalLinkIcon aria-hidden className="size-3.5" />
              </a>
            ) : null}
          </div>
        ) : null}
      </div>

      {handoff.instructions.trim().length > 0 ? (
        <p className="text-sm text-foreground">{handoff.instructions}</p>
      ) : null}

      {isOpen ? (
        <div className="space-y-2.5">
          <div className="flex flex-wrap items-center gap-2">
            <Button
              size="xs"
              variant="secondary"
              disabled={busy || !allowed}
              onClick={() => {
                if (embeddedOpen) {
                  setEmbeddedOpen(false);
                } else {
                  void triggerTakeover(false);
                }
              }}
            >
              <MonitorIcon aria-hidden />
              {embeddedOpen ? gt`Hide Interactive Takeover` : gt`Open Interactive Takeover`}
            </Button>

            <Button
              size="xs"
              variant="outline"
              disabled={busy || !allowed}
              onClick={() => {
                void triggerTakeover(true);
              }}
            >
              <Maximize2Icon aria-hidden />
              {gt`Pop out Takeover`}
            </Button>
          </div>

          {embeddedOpen && !popoutOpen ? (
            <div className="overflow-hidden rounded-md border border-border bg-background">
              {canStreamTakeover ? (
                <div className="relative h-80 w-full">
                  <ServerBrowserSurface
                    environmentId={item.environmentId}
                    threadId={item.threadId}
                    tabId={activeTabId}
                    visible
                    className="absolute inset-0 h-full w-full"
                  />
                </div>
              ) : (
                <div className="flex flex-col items-start gap-1.5 p-4 text-xs text-muted-foreground">
                  <p className="font-medium text-foreground">
                    {gt`Waiting for live browser session`}
                  </p>
                  <p>
                    {gt`No preview tab stream is attached yet. Complete the step in your browser or retry opening takeover, then resume the bot.`}
                  </p>
                </div>
              )}
            </div>
          ) : null}

          <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
            <div className="min-w-0 flex-1">
              <Input
                size="sm"
                value={handoffNote}
                disabled={busy || !allowed}
                onChange={(event) => setHandoffNote(event.target.value)}
                placeholder={gt`Optional note for the bot when resuming...`}
                aria-label={gt`Optional resume note`}
              />
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <Button
                size="xs"
                variant="default"
                disabled={busy || !allowed}
                onClick={() => {
                  void handleCompletion("resume_after_auth");
                }}
              >
                <CheckCircle2Icon aria-hidden />
                {gt`I'm Done, Resume`}
              </Button>
              <Button
                size="xs"
                variant="destructive-outline"
                disabled={busy || !allowed}
                onClick={() => {
                  void handleCompletion("cancel_handoff");
                }}
              >
                <XCircleIcon aria-hidden />
                {gt`Cancel Handoff`}
              </Button>
            </div>
          </div>
        </div>
      ) : null}

      <Dialog open={popoutOpen} onOpenChange={setPopoutOpen}>
        <DialogPopup className="max-w-5xl">
          <DialogHeader>
            <DialogTitle>{item.title}</DialogTitle>
            <DialogDescription>
              {handoff.instructions || gt`Complete the authentication step, then resume the bot.`}
            </DialogDescription>
          </DialogHeader>
          <DialogPanel>
            <div className="space-y-3">
              <div className="relative h-[60vh] min-h-96 w-full overflow-hidden rounded-md border border-border bg-background">
                {canStreamTakeover ? (
                  <ServerBrowserSurface
                    environmentId={item.environmentId}
                    threadId={item.threadId}
                    tabId={activeTabId}
                    visible={popoutOpen}
                    className="absolute inset-0 h-full w-full"
                  />
                ) : (
                  <div className="flex h-full items-center justify-center p-6 text-sm text-muted-foreground">
                    {gt`Live preview stream is not attached for this handoff.`}
                  </div>
                )}
              </div>
              <div className="flex flex-wrap items-center justify-end gap-2">
                <Button
                  size="sm"
                  variant="destructive-outline"
                  disabled={busy || !allowed}
                  onClick={() => {
                    void handleCompletion("cancel_handoff");
                  }}
                >
                  <XCircleIcon aria-hidden />
                  {gt`Cancel Handoff`}
                </Button>
                <Button
                  size="sm"
                  variant="default"
                  disabled={busy || !allowed}
                  onClick={() => {
                    void handleCompletion("resume_after_auth");
                  }}
                >
                  <CheckCircle2Icon aria-hidden />
                  {gt`I'm Done, Resume`}
                </Button>
              </div>
            </div>
          </DialogPanel>
        </DialogPopup>
      </Dialog>
    </div>
  );
}
