import { squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import type { BotId, EnvironmentId, ThreadId } from "@t3tools/contracts";
import { useGT } from "gt-react";
import { CornerDownRightIcon, PauseIcon, PlayIcon, SendIcon } from "lucide-react";
import { useState } from "react";

import { Badge } from "~/components/ui/badge";
import { Button } from "~/components/ui/button";
import { Input } from "~/components/ui/input";
import { Popover, PopoverPopup, PopoverTrigger } from "~/components/ui/popover";
import { useAgyBotPresence, useAgyBotRunControl, useAgyBotsV2Available } from "~/state/agyBotsV2";

function errorMessageOf(error: unknown, fallback: string): string {
  if (error instanceof Error && error.message.trim().length > 0) return error.message;
  if (typeof error === "string" && error.trim().length > 0) return error;
  return fallback;
}

export interface AgyBotRunControlBarProps {
  readonly environmentId: EnvironmentId | null;
  readonly botId: BotId | null;
  readonly threadId?: ThreadId | null | undefined;
  readonly initialPaused?: boolean | undefined;
  readonly showStatusBadge?: boolean | undefined;
}

export function AgyBotRunControlBar({
  environmentId,
  botId,
  threadId = null,
  initialPaused = false,
  showStatusBadge = true,
}: AgyBotRunControlBarProps) {
  const gt = useGT();
  const available = useAgyBotsV2Available(environmentId);
  const presence = useAgyBotPresence(environmentId, botId);
  const runControl = useAgyBotRunControl(environmentId);

  const [pausedOverride, setPausedOverride] = useState<boolean | null>(null);
  const [busy, setBusy] = useState(false);
  const [redirectOpen, setRedirectOpen] = useState(false);
  const [instruction, setInstruction] = useState("");
  const [statusMessage, setStatusMessage] = useState<string | null>(null);
  const [errorText, setErrorText] = useState<string | null>(null);

  if (!available || environmentId === null || botId === null) return null;

  const isPaused = pausedOverride ?? initialPaused;
  const presenceState = presence?.state ?? "idle";
  const isRunning =
    presenceState === "working" ||
    presenceState === "thinking" ||
    presenceState === "running_routine";

  const handlePauseResume = async () => {
    const action = isPaused ? "resume" : "pause";
    setBusy(true);
    setErrorText(null);
    setStatusMessage(null);
    const result = await runControl.run({
      botId,
      action,
      ...(threadId !== null ? { threadId } : {}),
    });
    setBusy(false);
    if (result._tag === "Failure") {
      setErrorText(
        errorMessageOf(squashAtomCommandFailure(result), gt`Run control request failed.`),
      );
      return;
    }
    if (result._tag === "Success") {
      setPausedOverride(result.value.paused);
      setStatusMessage(result.value.paused ? gt`Bot paused` : gt`Bot resumed`);
    }
  };

  const handleRedirect = async () => {
    const trimmed = instruction.trim();
    if (trimmed.length === 0) return;
    setBusy(true);
    setErrorText(null);
    setStatusMessage(null);
    const result = await runControl.run({
      botId,
      action: "redirect",
      instruction: trimmed,
      ...(threadId !== null ? { threadId } : {}),
    });
    setBusy(false);
    if (result._tag === "Failure") {
      setErrorText(errorMessageOf(squashAtomCommandFailure(result), gt`Failed to redirect bot.`));
      return;
    }
    if (result._tag === "Success") {
      setPausedOverride(result.value.paused);
      setInstruction("");
      setRedirectOpen(false);
      setStatusMessage(gt`Redirect sent`);
    }
  };

  return (
    <div data-slot="bot-run-control-bar" className="flex flex-wrap items-center gap-1.5">
      {showStatusBadge || isPaused ? (
        <Badge size="sm" variant={isPaused ? "warning" : isRunning ? "info" : "secondary"}>
          {isPaused ? gt`Paused` : isRunning ? gt`Active` : gt`Idle`}
        </Badge>
      ) : null}

      <Button
        size="xs"
        variant={isPaused ? "default" : "outline"}
        disabled={busy || !runControl.allowed}
        onClick={() => {
          void handlePauseResume();
        }}
      >
        {isPaused ? <PlayIcon aria-hidden /> : <PauseIcon aria-hidden />}
        {isPaused ? gt`Resume` : gt`Pause`}
      </Button>

      <Popover open={redirectOpen} onOpenChange={setRedirectOpen}>
        <PopoverTrigger
          render={
            <Button size="xs" variant="outline" disabled={busy || !runControl.allowed}>
              <CornerDownRightIcon aria-hidden />
              {gt`Redirect`}
            </Button>
          }
        />
        <PopoverPopup side="bottom" align="end">
          <div className="w-80 space-y-2 p-2.5">
            <p className="text-xs font-medium text-foreground">{gt`Steer or redirect this bot`}</p>
            <Input
              size="sm"
              value={instruction}
              disabled={busy}
              onChange={(event) => setInstruction(event.target.value)}
              placeholder={gt`New instruction for the active run...`}
              aria-label={gt`Redirect instruction`}
            />
            <div className="flex justify-end gap-1.5">
              <Button size="xs" variant="ghost" onClick={() => setRedirectOpen(false)}>
                {gt`Cancel`}
              </Button>
              <Button
                size="xs"
                variant="default"
                disabled={busy || instruction.trim().length === 0}
                onClick={() => {
                  void handleRedirect();
                }}
              >
                <SendIcon aria-hidden />
                {gt`Send Redirect`}
              </Button>
            </div>
          </div>
        </PopoverPopup>
      </Popover>

      {statusMessage !== null ? (
        <span className="text-xs text-muted-foreground">{statusMessage}</span>
      ) : null}
      {errorText !== null ? (
        <span className="text-xs text-destructive-foreground">{errorText}</span>
      ) : null}
    </div>
  );
}
