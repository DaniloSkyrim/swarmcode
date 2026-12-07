import { useAtomValue } from "@effect/atom-react";
import { SWARM_STRATEGY_PRESETS } from "@t3tools/client-runtime/agy/selectors";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import {
  AGY_SWARM_TITLE_MAX_LENGTH,
  type AgyBotEscalateToSwarmResult,
  type AgySwarmKind,
  type AgySwarmStrategyMode,
  type BotId,
  type EnvironmentId,
  type ProjectId,
  type ThreadId,
} from "@t3tools/contracts";
import { useNavigate } from "@tanstack/react-router";
import { msg, part, plural, T, useGT, useMessages, Var, type Msg } from "gt-react";
import {
  AlertTriangleIcon,
  GitForkIcon,
  LayersIcon,
  RocketIcon,
  ShieldAlertIcon,
  UsersIcon,
} from "lucide-react";
import { useId, useState } from "react";

import { BotBeeAvatar } from "~/components/bots/bee/BotBeeAvatar";
import { openSwarmSurface } from "~/components/swarm/openSwarmSurface";
import { Alert, AlertDescription, AlertTitle } from "~/components/ui/alert";
import { Badge } from "~/components/ui/badge";
import { Button } from "~/components/ui/button";
import { Checkbox } from "~/components/ui/checkbox";
import {
  Dialog,
  DialogAction,
  DialogClose,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "~/components/ui/dialog";
import { Input } from "~/components/ui/input";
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
import { toastManager } from "~/components/ui/toast";
import { cn } from "~/lib/utils";
import { useEscalateAgyBotToSwarm } from "~/state/agyBotsV2";
import { botsListAtom } from "~/state/bots";

const SWARM_KINDS: readonly AgySwarmKind[] = ["swarm", "teamwork", "boost"];
const WORKSPACE_MODES = ["inherit", "worktree"] as const;
type WorkspaceMode = (typeof WORKSPACE_MODES)[number];

const SWARM_KIND_LABELS: Readonly<Record<AgySwarmKind, string | Msg>> = {
  swarm: msg({ context: "swarm kind" })`Swarm`,
  teamwork: msg({ context: "swarm kind" })`Teamwork`,
  boost: msg({ context: "swarm kind" })`Boost`,
};

const WORKSPACE_LABELS: Readonly<Record<WorkspaceMode, string | Msg>> = {
  inherit: msg({ context: "swarm workspace mode" })`Shared workspace`,
  worktree: msg({ context: "swarm workspace mode" })`Isolated worktrees`,
};

const DEFAULT_RECENT_MESSAGES = 12;
const MIN_RECENT_MESSAGES = 0;
const MAX_RECENT_MESSAGES = 50;

function StrategyModeIcon({ mode }: { readonly mode: AgySwarmStrategyMode }) {
  if (mode === "fanout_fanin") return <GitForkIcon aria-hidden className="size-3.5 shrink-0" />;
  if (mode === "staged_pipeline") return <LayersIcon aria-hidden className="size-3.5 shrink-0" />;
  if (mode === "adversarial") return <ShieldAlertIcon aria-hidden className="size-3.5 shrink-0" />;
  return <UsersIcon aria-hidden className="size-3.5 shrink-0" />;
}

function clampRecentMessages(value: number): number {
  if (!Number.isFinite(value)) return DEFAULT_RECENT_MESSAGES;
  return Math.max(MIN_RECENT_MESSAGES, Math.min(MAX_RECENT_MESSAGES, Math.trunc(value)));
}

export interface AgyEscalateToSwarmDialogProps {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly environmentId: EnvironmentId;
  readonly botId: BotId;
  readonly botName: string;
  readonly sourceThreadId: ThreadId;
  readonly projectId?: ProjectId | undefined;
  readonly initialGoal?: string | undefined;
  readonly onEscalated?: ((result: AgyBotEscalateToSwarmResult) => void) | undefined;
}

export function AgyEscalateToSwarmDialog({
  open,
  onOpenChange,
  environmentId,
  botId,
  botName,
  sourceThreadId,
  projectId,
  initialGoal,
  onEscalated,
}: AgyEscalateToSwarmDialogProps) {
  const gt = useGT();
  const resolve = useMessages();
  const navigate = useNavigate();
  const idBase = useId();

  const escalateAction = useEscalateAgyBotToSwarm(environmentId);
  const allActiveBots = useAtomValue(botsListAtom);
  const recruitableBots = allActiveBots.filter(
    (bot) => bot.environmentId === environmentId && bot.id !== botId && bot.archivedAt === null,
  );

  const [goal, setGoal] = useState(initialGoal ?? "");
  const [title, setTitle] = useState("");
  const [strategy, setStrategy] = useState<AgySwarmStrategyMode>("coordinator_specialists");
  const [kind, setKind] = useState<AgySwarmKind>("swarm");
  const [workspace, setWorkspace] = useState<WorkspaceMode>("inherit");
  const [inheritMemory, setInheritMemory] = useState(true);
  const [inheritRecentMessages, setInheritRecentMessages] = useState(DEFAULT_RECENT_MESSAGES);
  const [selectedBotIds, setSelectedBotIds] = useState<ReadonlySet<BotId>>(() => new Set());
  const [pending, setPending] = useState(false);
  const [submitError, setSubmitError] = useState<string | null>(null);

  const resetForm = () => {
    setGoal(initialGoal ?? "");
    setTitle("");
    setStrategy("coordinator_specialists");
    setKind("swarm");
    setWorkspace("inherit");
    setInheritMemory(true);
    setInheritRecentMessages(DEFAULT_RECENT_MESSAGES);
    setSelectedBotIds(new Set());
    setSubmitError(null);
  };

  const handleOpenChange = (nextOpen: boolean) => {
    if (!nextOpen && !pending) {
      resetForm();
    }
    onOpenChange(nextOpen);
  };

  const toggleRecruitBot = (candidateId: BotId) => {
    setSelectedBotIds((current) => {
      const next = new Set(current);
      if (next.has(candidateId)) {
        next.delete(candidateId);
      } else if (next.size < 20) {
        next.add(candidateId);
      }
      return next;
    });
  };

  const handleSubmit = async () => {
    if (pending || !escalateAction.allowed) return;
    setPending(true);
    setSubmitError(null);

    const trimmedGoal = goal.trim();
    const trimmedTitle = title.trim().slice(0, AGY_SWARM_TITLE_MAX_LENGTH);
    const recruitBotIds = recruitableBots
      .filter((bot) => selectedBotIds.has(bot.id))
      .map((bot) => bot.id);

    const result = await escalateAction.run({
      botId,
      sourceThreadId,
      ...(trimmedGoal.length > 0 ? { goal: trimmedGoal } : {}),
      ...(trimmedTitle.length > 0 ? { title: trimmedTitle } : {}),
      strategy,
      kind,
      workspace,
      inheritMemory,
      inheritRecentMessages: clampRecentMessages(inheritRecentMessages),
      ...(recruitBotIds.length > 0 ? { recruitBotIds } : {}),
      ...(projectId !== undefined ? { projectId } : {}),
    });

    setPending(false);

    if (result._tag === "Failure") {
      if (isAtomCommandInterrupted(result)) return;
      setSubmitError(
        thrownErrorMessage(squashAtomCommandFailure(result), resolve) ??
          gt`Could not escalate conversation to a swarm. Try again.`,
      );
      return;
    }

    const created = result.value;
    const coordinatorRef = scopeThreadRef(environmentId, created.coordinatorThreadId);
    openSwarmSurface(coordinatorRef);

    toastManager.add({
      type: "success",
      title: gt`Swarm launched: ${{ title: created.title }}`,
      description:
        created.recruitedMembers.length > 0
          ? gt`${plural(
              { count: created.recruitedMembers.length },
              {
                one: part`Recruited ${{ count: created.recruitedMembers.length }} bot with ${{ memories: created.inheritedMemoryCount }} memories`,
                other: part`Recruited ${{ count: created.recruitedMembers.length }} bots with ${{ memories: created.inheritedMemoryCount }} memories`,
              },
            )}`
          : gt`Inherited ${{ memories: created.inheritedMemoryCount }} memories and ${{ messages: created.inheritedMessageCount }} messages.`,
    });

    onEscalated?.(created);
    resetForm();
    onOpenChange(false);

    void navigate({
      to: "/$environmentId/$threadId",
      params: {
        environmentId,
        threadId: created.coordinatorThreadId,
      },
    });
  };

  return (
    <Dialog open={open} onOpenChange={handleOpenChange}>
      <DialogPopup className="max-w-2xl" data-testid="agy-escalate-to-swarm-dialog">
        <DialogHeader>
          <DialogTitle>
            <T>
              Escalate <Var>{botName}</Var> to Swarm
            </T>
          </DialogTitle>
          <DialogDescription>
            <T>
              Promote this bot conversation into a coordinated multi-agent swarm while carrying over
              selected memory, recent context, and teammates.
            </T>
          </DialogDescription>
        </DialogHeader>

        <DialogPanel>
          <div className="flex flex-col gap-4">
            {!escalateAction.allowed ? (
              <Alert variant="warning">
                <AlertTriangleIcon aria-hidden />
                <AlertTitle>
                  <T>Permission required</T>
                </AlertTitle>
                <AlertDescription>
                  <T>
                    You do not have permission to escalate bot conversations to swarms on this
                    environment.
                  </T>
                </AlertDescription>
              </Alert>
            ) : null}

            <div className="flex flex-col gap-1.5">
              <Label htmlFor={`${idBase}-goal`}>
                <T>Swarm goal</T>
              </Label>
              <Textarea
                id={`${idBase}-goal`}
                rows={3}
                value={goal}
                disabled={pending}
                placeholder={gt`Describe the outcome this swarm should deliver (leave blank to infer from recent conversation)`}
                onChange={(event) => setGoal(event.currentTarget.value)}
              />
            </div>

            <div className="flex flex-col gap-1.5">
              <Label htmlFor={`${idBase}-title`}>
                <T>Custom swarm title (optional)</T>
              </Label>
              <Input
                id={`${idBase}-title`}
                value={title}
                maxLength={AGY_SWARM_TITLE_MAX_LENGTH}
                disabled={pending}
                placeholder={gt`e.g. Release hardening sprint`}
                onChange={(event) => setTitle(event.currentTarget.value)}
              />
            </div>

            <div className="flex flex-col gap-2">
              <span className="text-xs font-medium text-foreground">
                <T>Strategy mode</T>
              </span>
              <div
                className="grid grid-cols-1 gap-2 sm:grid-cols-2"
                role="radiogroup"
                aria-label={gt`Swarm strategy mode`}
              >
                {SWARM_STRATEGY_PRESETS.map((preset) => {
                  const selected = strategy === preset.mode;
                  return (
                    <button
                      key={preset.mode}
                      type="button"
                      role="radio"
                      aria-checked={selected}
                      disabled={pending}
                      data-testid={`escalate-strategy-${preset.mode}`}
                      onClick={() => {
                        setStrategy(preset.mode);
                        setKind(preset.recommendedKind);
                      }}
                      className={cn(
                        "flex flex-col gap-1 rounded-lg border px-3 py-2 text-left transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
                        selected
                          ? "border-primary/60 bg-primary/8 text-foreground"
                          : "border-border/70 bg-card/40 text-foreground hover:border-border hover:bg-card/70",
                      )}
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="inline-flex items-center gap-1.5 text-xs font-semibold">
                          <StrategyModeIcon mode={preset.mode} />
                          <span>{resolve(preset.label)}</span>
                        </span>
                        <Badge size="sm" variant={selected ? "default" : "outline"}>
                          {resolve(SWARM_KIND_LABELS[preset.recommendedKind])}
                        </Badge>
                      </div>
                      <p className="text-2xs leading-4 text-muted-foreground">
                        {resolve(preset.shortDescription)}
                      </p>
                    </button>
                  );
                })}
              </div>
            </div>

            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div className="flex flex-col gap-1.5">
                <Label htmlFor={`${idBase}-kind`}>
                  <T>Swarm kind</T>
                </Label>
                <Select
                  value={kind}
                  disabled={pending}
                  onValueChange={(value) => {
                    if (value === "swarm" || value === "teamwork" || value === "boost") {
                      setKind(value);
                    }
                  }}
                >
                  <SelectTrigger id={`${idBase}-kind`} size="sm">
                    <SelectValue>{resolve(SWARM_KIND_LABELS[kind])}</SelectValue>
                  </SelectTrigger>
                  <SelectPopup>
                    {SWARM_KINDS.map((option) => (
                      <SelectItem key={option} value={option}>
                        {resolve(SWARM_KIND_LABELS[option])}
                      </SelectItem>
                    ))}
                  </SelectPopup>
                </Select>
              </div>

              <div className="flex flex-col gap-1.5">
                <Label htmlFor={`${idBase}-workspace`}>
                  <T>Workspace mode</T>
                </Label>
                <Select
                  value={workspace}
                  disabled={pending}
                  onValueChange={(value) => {
                    if (value === "inherit" || value === "worktree") {
                      setWorkspace(value);
                    }
                  }}
                >
                  <SelectTrigger id={`${idBase}-workspace`} size="sm">
                    <SelectValue>{resolve(WORKSPACE_LABELS[workspace])}</SelectValue>
                  </SelectTrigger>
                  <SelectPopup>
                    {WORKSPACE_MODES.map((option) => (
                      <SelectItem key={option} value={option}>
                        {resolve(WORKSPACE_LABELS[option])}
                      </SelectItem>
                    ))}
                  </SelectPopup>
                </Select>
              </div>
            </div>

            <div className="flex flex-col gap-3 rounded-lg border border-border/70 bg-muted/20 p-3">
              <div className="flex items-center justify-between gap-3">
                <div className="flex flex-col gap-0.5">
                  <Label htmlFor={`${idBase}-inherit-memory`}>
                    <T>Inherit bot memory</T>
                  </Label>
                  <span className="text-2xs text-muted-foreground">
                    <T>
                      Seed the coordinator with pinned and relevant structured memories from{" "}
                      <Var>{botName}</Var>.
                    </T>
                  </span>
                </div>
                <Switch
                  id={`${idBase}-inherit-memory`}
                  checked={inheritMemory}
                  disabled={pending}
                  onCheckedChange={(checked) => setInheritMemory(checked === true)}
                />
              </div>

              <div className="flex flex-col gap-1.5">
                <div className="flex items-center justify-between gap-2">
                  <Label htmlFor={`${idBase}-recent-messages`}>
                    <T>Recent conversation messages to carry over</T>
                  </Label>
                  <Badge size="sm" variant="secondary">
                    <T>
                      <Var>{inheritRecentMessages}</Var> messages
                    </T>
                  </Badge>
                </div>
                <div className="flex items-center gap-3">
                  <input
                    id={`${idBase}-recent-messages`}
                    type="range"
                    min={MIN_RECENT_MESSAGES}
                    max={MAX_RECENT_MESSAGES}
                    step={1}
                    value={inheritRecentMessages}
                    disabled={pending}
                    aria-label={gt`Recent messages slider`}
                    className="h-1.5 flex-1 cursor-pointer accent-primary"
                    onChange={(event) =>
                      setInheritRecentMessages(
                        clampRecentMessages(Number(event.currentTarget.value)),
                      )
                    }
                  />
                  <div className="w-20 shrink-0">
                    <Input
                      type="number"
                      size="sm"
                      min={MIN_RECENT_MESSAGES}
                      max={MAX_RECENT_MESSAGES}
                      value={String(inheritRecentMessages)}
                      disabled={pending}
                      aria-label={gt`Recent messages count`}
                      onChange={(event) =>
                        setInheritRecentMessages(
                          clampRecentMessages(Number(event.currentTarget.value)),
                        )
                      }
                    />
                  </div>
                </div>
              </div>
            </div>

            <div className="flex flex-col gap-2">
              <div className="flex items-center justify-between gap-2">
                <span className="text-xs font-medium text-foreground">
                  <T>Pre-recruit persistent bots (optional)</T>
                </span>
                {selectedBotIds.size > 0 ? (
                  <Badge size="sm" variant="info">
                    <T>
                      <Var>{selectedBotIds.size}</Var> selected
                    </T>
                  </Badge>
                ) : null}
              </div>

              {recruitableBots.length === 0 ? (
                <p className="rounded-lg border border-border/60 bg-muted/15 px-3 py-2 text-xs text-muted-foreground">
                  <T>
                    No other active bots in this environment yet. You can recruit bots anytime from
                    the swarm board.
                  </T>
                </p>
              ) : (
                <div
                  className="flex max-h-48 flex-col gap-1.5 overflow-y-auto rounded-lg border border-border/70 p-2"
                  data-testid="escalate-recruit-bot-list"
                >
                  {recruitableBots.map((candidate) => {
                    const checked = selectedBotIds.has(candidate.id);
                    const checkboxId = `${idBase}-bot-${candidate.id}`;
                    return (
                      <label
                        key={candidate.id}
                        htmlFor={checkboxId}
                        className={cn(
                          "flex cursor-pointer items-center gap-2.5 rounded-md border px-2.5 py-2 transition-colors",
                          checked
                            ? "border-primary/50 bg-primary/6"
                            : "border-transparent hover:bg-muted/40",
                        )}
                      >
                        <Checkbox
                          id={checkboxId}
                          checked={checked}
                          disabled={pending}
                          onCheckedChange={() => toggleRecruitBot(candidate.id)}
                        />
                        <BotBeeAvatar
                          bot={candidate}
                          color={candidate.avatar.color}
                          tier="micro"
                          size={24}
                        />
                        <div className="flex min-w-0 flex-1 flex-col">
                          <div className="flex items-center gap-1.5">
                            <span className="truncate text-xs font-medium text-foreground">
                              {candidate.name}
                            </span>
                            <span className="truncate font-mono text-2xs text-muted-foreground">
                              @{candidate.handle}
                            </span>
                          </div>
                          {candidate.title ? (
                            <span className="truncate text-2xs text-muted-foreground">
                              {candidate.title}
                            </span>
                          ) : null}
                        </div>
                      </label>
                    );
                  })}
                </div>
              )}
            </div>

            {submitError !== null ? (
              <Alert variant="error" data-testid="escalate-submit-error">
                <AlertTriangleIcon aria-hidden />
                <AlertDescription>{submitError}</AlertDescription>
              </Alert>
            ) : null}
          </div>
        </DialogPanel>

        <DialogFooter>
          <DialogClose render={<Button variant="ghost" disabled={pending} />}>
            <T>Cancel</T>
          </DialogClose>
          <DialogAction
            disabled={pending || !escalateAction.allowed}
            data-testid="escalate-submit-button"
            onClick={() => void handleSubmit()}
          >
            <RocketIcon aria-hidden />
            {pending ? <T>Launching swarm…</T> : <T>Launch Swarm</T>}
          </DialogAction>
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}
