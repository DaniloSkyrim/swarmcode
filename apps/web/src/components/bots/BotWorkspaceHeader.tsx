import type {
  BotBeeArchetype,
  BotPlaybook,
  BotSummary,
  EnvironmentId,
  ModelSelection,
  RuntimeMode,
  ThreadId,
} from "@t3tools/contracts";
import { AgyBotRunControlBar } from "~/agy/bots";
import { AgyEscalateToSwarmButton } from "~/agy/unification";
import { resolveBotBeePersonality } from "@t3tools/shared/beePersonality";
import { msg, T, useGT, useMessages, type Msg } from "gt-react";
import {
  Archive,
  BookOpen,
  CircleAlert,
  CircleStop,
  Cpu,
  MoreHorizontal,
  Pencil,
  Play,
  SlidersHorizontal,
} from "lucide-react";

import { Badge } from "~/components/ui/badge";
import { Button } from "~/components/ui/button";
import { Menu, MenuItem, MenuPopup, MenuSeparator, MenuTrigger } from "~/components/ui/menu";
import { Popover, PopoverPopup, PopoverTitle, PopoverTrigger } from "~/components/ui/popover";
import { Skeleton } from "~/components/ui/skeleton";

import { BotBeeAvatar } from "./bee/BotBeeAvatar";
import type { BotActivity, BotActivityStatus } from "./botActivity";
import { BOT_RUNTIME_MODE_LABELS } from "./botRuntimeModes";
import { BotStatusDot, botActivityLabel } from "./BotStatusDot";
import type { BotShowMeRecordingState } from "./BotWorkspaceRightPanel";

export const BOT_BEE_ARCHETYPE_LABELS: Readonly<Record<BotBeeArchetype, string | Msg>> = {
  worker: msg({ context: "bot bee archetype" })`Worker`,
  scout: msg({ context: "bot bee archetype" })`Scout`,
  queen: msg({ context: "bot bee archetype" })`Queen`,
  guard: msg({ context: "bot bee archetype" })`Guard`,
  alchemist: msg({ context: "bot bee archetype" })`Alchemist`,
  pollinator: msg({ context: "bot bee archetype" })`Pollinator`,
};

export function botActivityBadgeVariant(activity: BotActivityStatus) {
  switch (activity) {
    case "working":
      return "info" as const;
    case "needs_approval":
    case "needs_input":
      return "warning" as const;
    case "error":
      return "error" as const;
    case "idle":
      return "outline" as const;
  }
}

export function compactModelLabel(selection: ModelSelection | null | undefined): string | null {
  if (selection === null || selection === undefined) return null;
  const trimmed = selection.model.trim();
  if (trimmed.length === 0) return null;
  const segments = trimmed.split("/");
  return segments[segments.length - 1] ?? trimmed;
}

export interface BotWorkspaceHeaderLeadingProps {
  readonly bot: BotSummary & Pick<BotActivity, "activity">;
  readonly recording: BotShowMeRecordingState;
  readonly onOpenIdentityDrift: () => void;
}

export function BotWorkspaceHeaderLeading({
  bot,
  recording,
  onOpenIdentityDrift,
}: BotWorkspaceHeaderLeadingProps) {
  const gt = useGT();
  const messages = useMessages();
  const personality = resolveBotBeePersonality(bot);
  const archetypeLabel = messages(BOT_BEE_ARCHETYPE_LABELS[personality.archetype]);

  return (
    <div className="flex min-w-0 flex-1 items-center gap-2.5 [-webkit-app-region:no-drag]">
      <BotBeeAvatar
        activity={bot.activity}
        archivedAt={bot.archivedAt}
        bot={bot}
        interactive
        playOnMount
        size={30}
        thinking={recording.status === "recording"}
        tier="hero"
      />
      <div className="flex min-w-0 items-center gap-2">
        <h1 className="truncate text-sm font-semibold text-foreground">{bot.name}</h1>
        <span className="hidden shrink-0 text-xs text-muted-foreground sm:inline">
          @{bot.handle}
        </span>
        <span className="hidden shrink-0 lg:inline-flex">
          <Badge size="sm" variant="secondary">
            {archetypeLabel}
          </Badge>
        </span>
        {bot.title ? (
          <span className="hidden max-w-44 truncate text-xs text-muted-foreground xl:inline">
            {bot.title}
          </span>
        ) : null}
        <Badge size="sm" variant={botActivityBadgeVariant(bot.activity)}>
          <BotStatusDot decorative status={bot.activity} />
          {messages(botActivityLabel(bot.activity))}
        </Badge>
        {bot.identityDrift ? (
          <Button
            aria-label={gt`Review changed IDENTITY.md file`}
            onClick={onOpenIdentityDrift}
            size="xs"
            variant="outline"
          >
            <CircleAlert aria-hidden className="text-warning" />
            <span className="hidden sm:inline">
              <T>Role drifted</T>
            </span>
          </Button>
        ) : null}
      </div>
    </div>
  );
}

export interface BotWorkspaceHeaderActionsProps {
  readonly bot: BotSummary;
  readonly environmentId?: EnvironmentId | null | undefined;
  readonly threadId?: ThreadId | null | undefined;
  readonly effectiveModelSelection: ModelSelection | null | undefined;
  readonly effectiveRuntimeMode: RuntimeMode | null;
  readonly recording: BotShowMeRecordingState;
  readonly manageOpen: boolean;
  readonly pendingCount: number;
  readonly actionableCount: number;
  readonly playbooks: readonly BotPlaybook[];
  readonly playbooksLoading: boolean;
  readonly playbooksPopoverOpen: boolean;
  readonly onPlaybooksPopoverOpenChange: (open: boolean) => void;
  readonly onRunPlaybook: (playbook: BotPlaybook) => void;
  readonly onOpenPlaybooksTab: () => void;
  readonly onOpenAccessTab: () => void;
  readonly onOpenManage: () => void;
  readonly onStopRecording: () => void;
  readonly onOpenEditor: () => void;
  readonly onArchiveBot: () => void;
}

export function BotWorkspaceHeaderActions({
  bot,
  environmentId,
  threadId,
  effectiveModelSelection,
  effectiveRuntimeMode,
  recording,
  manageOpen,
  pendingCount,
  actionableCount,
  playbooks,
  playbooksLoading,
  playbooksPopoverOpen,
  onPlaybooksPopoverOpenChange,
  onRunPlaybook,
  onOpenPlaybooksTab,
  onOpenAccessTab,
  onOpenManage,
  onStopRecording,
  onOpenEditor,
  onArchiveBot,
}: BotWorkspaceHeaderActionsProps) {
  const gt = useGT();
  const messages = useMessages();
  const modelLabel = compactModelLabel(effectiveModelSelection) ?? gt`Default model`;
  const runtimeLabel =
    effectiveRuntimeMode !== null
      ? messages(BOT_RUNTIME_MODE_LABELS[effectiveRuntimeMode])
      : gt`Workspace default`;

  return (
    <>
      <AgyBotRunControlBar
        botId={bot.id}
        environmentId={environmentId ?? null}
        showStatusBadge={false}
        threadId={threadId ?? null}
      />
      <AgyEscalateToSwarmButton
        bot={bot}
        environmentId={environmentId ?? null}
        threadId={threadId ?? null}
      />
      {recording.status === "recording" ? (
        <Button onClick={onStopRecording} size="xs" variant="destructive">
          <CircleStop aria-hidden />
          <T>Stop recording</T>
        </Button>
      ) : null}

      <span className="hidden items-center lg:inline-flex">
        <Button
          aria-label={gt`Model and runtime settings: ${{ model: modelLabel }}, ${{ runtime: runtimeLabel }}`}
          onClick={onOpenAccessTab}
          size="xs"
          variant="ghost"
        >
          <Cpu aria-hidden />
          <span className="max-w-28 truncate">{modelLabel}</span>
          <span aria-hidden className="text-muted-foreground">
            ·
          </span>
          <span className="text-muted-foreground">{runtimeLabel}</span>
        </Button>
      </span>

      <Popover onOpenChange={onPlaybooksPopoverOpenChange} open={playbooksPopoverOpen}>
        <PopoverTrigger
          render={
            <Button
              aria-expanded={playbooksPopoverOpen}
              aria-haspopup="dialog"
              aria-label={gt`Playbooks`}
              size="xs"
              variant="outline"
            >
              <BookOpen aria-hidden />
              <span className="hidden sm:inline">
                <T>Playbooks</T>
              </span>
              {playbooks.length > 0 ? (
                <Badge size="sm" variant="secondary">
                  {playbooks.length}
                </Badge>
              ) : null}
            </Button>
          }
        />
        <PopoverPopup align="end" padding="compact" width="md">
          <div className="space-y-2">
            <div className="flex items-center justify-between gap-2 border-b border-border pb-2">
              <PopoverTitle>
                <T>Run playbook</T>
              </PopoverTitle>
              <Button
                onClick={() => {
                  onPlaybooksPopoverOpenChange(false);
                  onOpenPlaybooksTab();
                }}
                size="xs"
                variant="ghost"
              >
                <T>Manage</T>
              </Button>
            </div>
            {playbooksLoading ? (
              <div className="space-y-1.5 py-1">
                <Skeleton className="h-9 w-full" />
                <Skeleton className="h-9 w-full" />
              </div>
            ) : playbooks.length === 0 ? (
              <div className="space-y-2 py-2 text-center">
                <p className="text-xs text-muted-foreground">
                  <T>Save repeatable instructions as playbooks to run them in one click.</T>
                </p>
                <Button
                  onClick={() => {
                    onPlaybooksPopoverOpenChange(false);
                    onOpenPlaybooksTab();
                  }}
                  size="xs"
                  variant="outline"
                >
                  <BookOpen aria-hidden />
                  <T>Create playbook</T>
                </Button>
              </div>
            ) : (
              <div className="max-h-72 space-y-1 overflow-y-auto">
                {playbooks.map((playbook) => (
                  <button
                    className="flex w-full cursor-pointer items-start gap-2.5 rounded-md px-2.5 py-2 text-left outline-none transition-colors hover:bg-accent focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
                    key={playbook.id}
                    onClick={() => {
                      onPlaybooksPopoverOpenChange(false);
                      onRunPlaybook(playbook);
                    }}
                    type="button"
                  >
                    <Play aria-hidden className="mt-0.5 size-3.5 shrink-0 text-primary" />
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-sm font-medium text-foreground">
                        {playbook.title}
                      </span>
                      {playbook.description ? (
                        <span className="mt-0.5 line-clamp-2 block text-xs text-muted-foreground">
                          {playbook.description}
                        </span>
                      ) : null}
                    </span>
                  </button>
                ))}
              </div>
            )}
          </div>
        </PopoverPopup>
      </Popover>

      <Button
        aria-expanded={manageOpen}
        aria-haspopup="dialog"
        onClick={onOpenManage}
        size="xs"
        variant="outline"
      >
        <SlidersHorizontal aria-hidden />
        <T>Manage</T>
        {pendingCount > 0 ? (
          <Badge size="sm" variant={actionableCount > 0 ? "warning" : "info"}>
            {pendingCount}
          </Badge>
        ) : null}
      </Button>

      <Menu>
        <MenuTrigger
          render={
            <Button aria-label={gt`Bot actions`} size="icon-xs" variant="ghost">
              <MoreHorizontal aria-hidden />
            </Button>
          }
        />
        <MenuPopup align="end">
          <MenuItem onClick={onOpenEditor}>
            <Pencil aria-hidden />
            <T>Edit bot…</T>
          </MenuItem>
          <MenuSeparator />
          <MenuItem onClick={onArchiveBot} variant="destructive">
            <Archive aria-hidden />
            <T>Archive bot</T>
          </MenuItem>
        </MenuPopup>
      </Menu>
    </>
  );
}
