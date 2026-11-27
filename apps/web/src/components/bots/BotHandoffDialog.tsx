import type { BotId, BotSummary, ThreadId } from "@t3tools/contracts";
import { T, useGT } from "gt-react";
import { ArrowRightLeft, Check } from "lucide-react";
import { useRef, useState, type FormEvent, type Ref } from "react";

import { Button } from "~/components/ui/button";
import {
  Dialog,
  DialogAction,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "~/components/ui/dialog";
import { Input } from "~/components/ui/input";
import { Label } from "~/components/ui/label";
import { Spinner } from "~/components/ui/spinner";
import { Textarea } from "~/components/ui/textarea";
import { cn } from "~/lib/utils";

import { BotAvatarBadge } from "./BotAvatarBadge";
import { BotStatusDot } from "./BotStatusDot";

export interface BotHandoffSubmitInput {
  readonly toBotId: BotId;
  readonly prompt: string;
}

export interface BotHandoffDialogProps {
  readonly open: boolean;
  readonly sourceBot: BotSummary;
  readonly targetBots: readonly BotSummary[];
  readonly initialTargetBotId?: BotId | null | undefined;
  readonly sourceThreadId: ThreadId | null;
  readonly onClose: () => void;
  readonly onSubmit: (input: BotHandoffSubmitInput) => Promise<void>;
}

export function botHandoffTargetBots(
  bots: readonly BotSummary[],
  sourceBotId: BotId,
): readonly BotSummary[] {
  return bots.filter((bot) => bot.id !== sourceBotId && bot.archivedAt === null);
}

export function filterBotHandoffTargets(
  targets: readonly BotSummary[],
  query: string,
): readonly BotSummary[] {
  const needle = query.trim().toLowerCase();
  if (needle.length === 0) return targets;
  return targets.filter((bot) =>
    [bot.name, bot.handle, bot.title ?? ""].some((value) => value.toLowerCase().includes(needle)),
  );
}

export function botHandoffInitialTargetId(
  targetBots: readonly BotSummary[],
  initialTargetBotId: BotId | null | undefined,
): BotId | null {
  if (initialTargetBotId != null && targetBots.some((bot) => bot.id === initialTargetBotId)) {
    return initialTargetBotId;
  }
  return targetBots[0]?.id ?? null;
}

export function BotHandoffDialogContent({
  sourceBot,
  targetBots,
  initialTargetBotId,
  sourceThreadId,
  onClose,
  onSubmit,
  promptRef,
}: Omit<BotHandoffDialogProps, "open"> & {
  readonly promptRef?: Ref<HTMLTextAreaElement>;
}) {
  const gt = useGT();
  const [query, setQuery] = useState("");
  const [selectedTargetId, setSelectedTargetId] = useState<BotId | null>(() =>
    botHandoffInitialTargetId(targetBots, initialTargetBotId),
  );
  const [prompt, setPrompt] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const visibleTargets = filterBotHandoffTargets(targetBots, query);
  const selectedTarget = targetBots.find((bot) => bot.id === selectedTargetId) ?? null;
  const trimmedPrompt = prompt.trim();
  const canSubmit =
    !submitting && selectedTarget !== null && trimmedPrompt.length > 0 && sourceThreadId !== null;

  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!canSubmit || selectedTarget === null) return;
    setSubmitting(true);
    setError(null);
    void onSubmit({ toBotId: selectedTarget.id, prompt: trimmedPrompt }).then(
      () => {
        setSubmitting(false);
        setQuery("");
        setPrompt("");
        onClose();
      },
      (cause: unknown) => {
        setSubmitting(false);
        setError(
          cause instanceof Error && cause.message.trim().length > 0
            ? cause.message
            : gt("The handoff could not be sent."),
        );
      },
    );
  };

  return (
    <form className="flex min-h-0 flex-col" onSubmit={submit}>
      <DialogHeader>
        <DialogTitle>
          <T>Hand off to another bot</T>
        </DialogTitle>
        <DialogDescription>
          {gt(
            "Choose a teammate to continue work from the main conversation of {botName}. The target bot receives the task and reports back to this bot's inbox.",
            { botName: sourceBot.name },
          )}
        </DialogDescription>
      </DialogHeader>
      <DialogPanel>
        <div className="space-y-4">
          <div className="space-y-2">
            <Label htmlFor="bot-handoff-search">
              <T>Target bot</T>
            </Label>
            <Input
              aria-label={gt("Search target bots")}
              autoComplete="off"
              disabled={submitting}
              id="bot-handoff-search"
              onChange={(event) => setQuery(event.currentTarget.value)}
              placeholder={gt("Search bots")}
              role="searchbox"
              type="search"
              value={query}
            />
            <div
              aria-label={gt("Available target bots")}
              className="max-h-64 space-y-1 overflow-y-auto rounded-lg border border-border p-1"
              role="listbox"
            >
              {visibleTargets.length === 0 ? (
                <p className="px-2 py-4 text-center text-sm text-muted-foreground">
                  <T>No bots match your search.</T>
                </p>
              ) : (
                visibleTargets.map((target) => {
                  const selected = target.id === selectedTarget?.id;
                  return (
                    <button
                      aria-selected={selected}
                      className={cn(
                        "flex w-full cursor-pointer items-center gap-3 rounded-md border border-transparent px-2.5 py-2 text-left transition-colors hover:bg-accent/50 disabled:cursor-not-allowed disabled:opacity-64",
                        selected && "border-border bg-accent/60",
                      )}
                      disabled={submitting}
                      key={target.id}
                      onClick={() => setSelectedTargetId(target.id)}
                      role="option"
                      type="button"
                    >
                      <BotAvatarBadge avatar={target.avatar} size="sm" />
                      <span className="min-w-0 flex-1">
                        <span className="flex min-w-0 items-center gap-2">
                          <span className="min-w-0 truncate text-sm font-medium text-foreground">
                            {target.name}
                          </span>
                          <BotStatusDot status={target.activity} />
                        </span>
                        <span className="mt-0.5 block truncate text-xs text-muted-foreground">
                          @{target.handle}
                          {target.title ? ` · ${target.title}` : ""}
                        </span>
                      </span>
                      {selected ? <Check aria-hidden className="size-4 text-primary" /> : null}
                    </button>
                  );
                })
              )}
            </div>
            <p className="text-xs text-muted-foreground" id="bot-handoff-target-help">
              {selectedTarget
                ? gt("@{handle} will receive this task and report back to this bot's inbox.", {
                    handle: selectedTarget.handle,
                  })
                : gt(
                    "Choose which bot receives this task. It will report back to this bot's inbox.",
                  )}
            </p>
          </div>

          <div className="space-y-2">
            <Label htmlFor="bot-handoff-prompt">
              <T>Task for the target bot</T>
            </Label>
            <Textarea
              ref={promptRef}
              aria-describedby="bot-handoff-target-help"
              disabled={submitting}
              id="bot-handoff-prompt"
              onChange={(event) => setPrompt(event.currentTarget.value)}
              placeholder={gt(
                "Describe the outcome you need, relevant context, and what should be reported back.",
              )}
              rows={5}
              value={prompt}
            />
          </div>

          {sourceThreadId === null ? (
            <div className="rounded-md border border-warning/30 bg-warning-surface px-3 py-2 text-sm text-warning-foreground">
              <T>The bot main thread is still preparing. Wait for it before sending a handoff.</T>
            </div>
          ) : null}
          {error ? (
            <p className="text-sm text-destructive" role="alert">
              {error}
            </p>
          ) : null}
        </div>
      </DialogPanel>
      <DialogFooter>
        <Button disabled={submitting} onClick={onClose} variant="outline">
          <T>Cancel</T>
        </Button>
        <DialogAction disabled={!canSubmit} type="submit">
          {submitting ? <Spinner /> : <ArrowRightLeft />}
          {submitting ? gt("Sending…") : gt("Send handoff")}
        </DialogAction>
      </DialogFooter>
    </form>
  );
}

export function BotHandoffDialog(props: BotHandoffDialogProps) {
  const promptRef = useRef<HTMLTextAreaElement>(null);
  return (
    <Dialog
      onOpenChange={(nextOpen) => {
        if (!nextOpen) props.onClose();
      }}
      open={props.open}
    >
      <DialogPopup
        className="w-full sm:max-w-xl"
        {...(props.initialTargetBotId == null ? {} : { initialFocus: promptRef })}
      >
        <BotHandoffDialogContent
          initialTargetBotId={props.initialTargetBotId}
          onClose={props.onClose}
          onSubmit={props.onSubmit}
          promptRef={promptRef}
          sourceBot={props.sourceBot}
          sourceThreadId={props.sourceThreadId}
          targetBots={props.targetBots}
        />
      </DialogPopup>
    </Dialog>
  );
}
