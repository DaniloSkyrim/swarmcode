import { useAtomValue } from "@effect/atom-react";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";
import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import type { BotWithLiveState, ScopedThreadRef } from "@t3tools/contracts";
import { resolveBotBeePersonality } from "@t3tools/shared/beePersonality";
import { useLocation, useRouter } from "@tanstack/react-router";
import * as Schema from "effect/Schema";
import { T, useGT, useMessages } from "gt-react";
import { HexagonIcon, ListTreeIcon, MessageSquareIcon, PlusIcon } from "lucide-react";
import { useState } from "react";

import { useLocalStorage } from "~/hooks/useLocalStorage";
import { usePrimarySettings } from "~/hooks/useSettings";
import { useStableCallback } from "~/hooks/useStableCallback";
import { cn } from "~/lib/utils";
import { providerInstanceEntriesFor } from "~/providerInstances";
import {
  botsDefaultModelSelectionAtom,
  botsListAtom,
  type EnvironmentBot,
  useBotsSupported,
  usePrimaryBotsSupported,
} from "~/state/bots";
import {
  useEnvironment,
  useEnvironmentProviders,
  useEnvironments,
  usePrimaryEnvironmentId,
} from "~/state/environments";
import { BotAvatarBadge } from "../bots/BotAvatarBadge";
import { BotBeeAvatar } from "../bots/bee/BotBeeAvatar";
import {
  describeBotModelSelection,
  resolveBotInheritedModelSelection,
} from "../bots/BotModelPicker.logic";
import { BotStatusDot, botActivityLabel } from "../bots/BotStatusDot";
import {
  type BotActivity,
  type BotOwnedThread,
  botThreadOwners,
  threadOwnerKey,
  withEffectiveBotActivity,
} from "../bots/botActivity";
import {
  botHiveArchetypeLabel,
  botHiveStatusBadgeVariant,
  botHiveStatusLine,
} from "../bots/botHive.logic";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { CollapsibleSectionHeader } from "../ui/collapsible-section-header";
import { PreviewCard, PreviewCardPopup, PreviewCardTrigger } from "../ui/preview-card";
import { ScrollArea } from "../ui/scroll-area";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { SidebarGroup, useSidebar } from "../ui/sidebar";
import { Toggle } from "../ui/toggle";
import { SidebarBotEditor } from "./SidebarBotEditor";
import {
  type SidebarBotTree,
  useOpenBotWorkspace,
  useSelectedSidebarBotId,
} from "./SidebarBotModeTree";

/** Everything the upstream sidebar needs from the bots layer, in one call. */
export function useSidebarBots(input: {
  readonly threads: readonly EnvironmentThreadShell[];
  readonly searching: boolean;
}) {
  const supported = useBotsSupported();
  const bots = useAtomValue(botsListAtom);
  const [botModeStored, setBotModeStored] = useLocalStorage(
    "r3code:sidebar-bot-mode-enabled",
    false,
    Schema.Boolean,
  );
  const toggleBotMode = useStableCallback(() => setBotModeStored((current) => !current));
  const botMode = supported && botModeStored;
  const treeShown = botMode && !input.searching;
  const { threads } = input;
  const owners = treeShown ? botThreadOwners(bots, threads) : null;
  const mainKeys = new Set(
    bots.flatMap((bot) =>
      bot.mainThreadId === null
        ? []
        : [threadOwnerKey({ environmentId: bot.environmentId, id: bot.mainThreadId })],
    ),
  );
  return {
    supported,
    botMode,
    treeShown,
    toggleBotMode,
    threads,
    bots: withEffectiveBotActivity(bots, threads),
    /** A bot's row stands for its main chat, so the list leaves main chats out in either mode. */
    listThreads: <T extends BotOwnedThread>(listed: readonly T[]): readonly T[] =>
      supported && mainKeys.size > 0
        ? listed.filter((thread) => !mainKeys.has(threadOwnerKey(thread)))
        : listed,
    /** Bot mode gives a bot's delegated work its own row; the list folds it into its parent. */
    ownRowKey: (ref: ScopedThreadRef): string | null => {
      const key = scopedThreadKey(ref);
      return owners?.has(key) === true ? key : null;
    },
  };
}

export type SidebarBotsState = ReturnType<typeof useSidebarBots>;
type SidebarBot = EnvironmentBot & BotActivity;

export function visibleSidebarBots<B extends Pick<BotWithLiveState, "archivedAt">>(
  bots: readonly B[],
): readonly B[] {
  return bots.filter((bot) => bot.archivedAt === null);
}

export function pendingBotRequestCount(
  bot: Pick<BotActivity, "pendingApprovalsCount" | "pendingQuestionsCount">,
): number {
  return bot.pendingApprovalsCount + bot.pendingQuestionsCount;
}

/** The second line of a bot row: its status while it is busy, otherwise its role. */
export function sidebarBotDetailKind(
  bot: Pick<BotActivity, "activity"> & Pick<BotWithLiveState, "title" | "handle">,
): BotActivity["activity"] | "title" | "handle" {
  return bot.activity === "idle" ? (bot.title === undefined ? "handle" : "title") : bot.activity;
}

function BotAvatarWithStatus({ bot, size }: { bot: SidebarBot; size: "sm" | "md" }) {
  return (
    <span className="relative inline-flex shrink-0">
      <BotAvatarBadge avatar={bot.avatar} bot={bot} activity={bot.activity} size={size} />
      <BotStatusDot
        status={bot.activity}
        decorative
        className="absolute -right-0.5 -bottom-0.5 size-2.5 ring-2 ring-inset ring-sidebar"
      />
    </span>
  );
}

/** The machine a bot runs on, when that is not the primary server. */
function useBotMachineLabel(bot: EnvironmentBot): string | null {
  const primary = usePrimaryEnvironmentId();
  const environment = useEnvironment(bot.environmentId);
  return bot.environmentId === primary ? null : (environment?.label ?? null);
}

function SidebarBotPreviewBody({
  bot,
  machine,
  onOpen,
}: {
  readonly bot: SidebarBot;
  readonly machine: string | null;
  readonly onOpen: () => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const providersByEnvironment = useEnvironmentProviders();
  const { environments } = useEnvironments();
  const primarySettings = usePrimarySettings();
  const botsDefault = useAtomValue(botsDefaultModelSelectionAtom(bot.environmentId));
  const providers = providersByEnvironment.get(bot.environmentId) ?? [];
  const environmentDefault =
    environments.find((candidate) => candidate.environmentId === bot.environmentId)?.serverConfig
      ?.settings.defaultModelSelection ?? null;
  const effectiveSelection =
    bot.preferredModelSelection ??
    resolveBotInheritedModelSelection({ botsDefault, environmentDefault, providers });
  const modelLabel =
    effectiveSelection === null
      ? null
      : describeBotModelSelection(
          effectiveSelection,
          providerInstanceEntriesFor(providers, primarySettings, null),
        );
  const personality = resolveBotBeePersonality(bot);
  const archetypeLabel = botHiveArchetypeLabel(personality.archetype, m);
  const statusLine = botHiveStatusLine(bot, m);
  const statusVariant = botHiveStatusBadgeVariant(bot);

  return (
    <div className="space-y-2.5 p-3" data-testid="sidebar-bot-preview-card">
      <div className="flex items-start gap-2.5">
        <BotBeeAvatar bot={bot} activity={bot.activity} tier="card" size={44} playOnMount />
        <div className="min-w-0 flex-1">
          <div className="flex items-center justify-between gap-2">
            <span className="truncate text-sm font-semibold text-foreground">{bot.name}</span>
            <Badge size="sm" variant={statusVariant}>
              {m(botActivityLabel(bot.activity))}
            </Badge>
          </div>
          <p className="truncate font-mono text-xs text-muted-foreground">@{bot.handle}</p>
          {bot.title ? (
            <p className="mt-0.5 truncate text-xs text-muted-foreground">{bot.title}</p>
          ) : null}
        </div>
      </div>

      <p className="text-xs text-foreground/85">{statusLine}</p>

      <div className="flex flex-wrap items-center gap-1.5">
        <Badge size="sm" variant="outline">
          {archetypeLabel}
        </Badge>
        <Badge size="sm" variant="secondary">
          {modelLabel ?? gt`Default model`}
        </Badge>
        {machine !== null ? (
          <Badge size="sm" variant="outline">
            {machine}
          </Badge>
        ) : null}
      </div>

      <div className="flex items-center justify-end border-t border-border/70 pt-2">
        <Button size="xs" variant="outline" onClick={onOpen}>
          <MessageSquareIcon aria-hidden />
          <T>Open chat</T>
        </Button>
      </div>
    </div>
  );
}

function SidebarBotRow({
  bot,
  selected,
  onSelect,
}: {
  readonly bot: SidebarBot;
  readonly selected: boolean;
  readonly onSelect: () => void;
}) {
  const m = useMessages();
  const [previewOpen, setPreviewOpen] = useState(false);
  const machine = useBotMachineLabel(bot);
  const detailKind = sidebarBotDetailKind(bot);
  const role =
    detailKind === "title"
      ? bot.title
      : detailKind === "handle"
        ? `@${bot.handle}`
        : m(botActivityLabel(detailKind));
  const detail = machine === null ? role : `${role} · ${machine}`;
  const pendingCount = pendingBotRequestCount(bot);
  return (
    <PreviewCard open={previewOpen} onOpenChange={setPreviewOpen}>
      <PreviewCardTrigger
        delay={400}
        closeDelay={120}
        render={
          <button
            type="button"
            aria-current={selected ? "page" : undefined}
            data-testid="sidebar-bot-row"
            onClick={() => {
              setPreviewOpen(false);
              onSelect();
            }}
            className={cn(
              "flex min-h-10 w-full cursor-pointer items-center gap-2.5 rounded-(--control-radius) px-(--sidebar-row-content-inset) py-1.5 text-left text-sidebar-foreground outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
              selected ? "bg-sidebar-row-active" : "hover:bg-sidebar-row-hover",
            )}
          />
        }
      >
        <BotAvatarWithStatus bot={bot} size="sm" />
        <span className="min-w-0 flex-1">
          <span className="flex min-w-0 items-center gap-1.5">
            <span className="min-w-0 flex-1 truncate text-sm font-medium">{bot.name}</span>
            {pendingCount > 0 ? (
              <Badge size="sm" variant={bot.pendingApprovalsCount > 0 ? "warning" : "info"}>
                {pendingCount}
              </Badge>
            ) : null}
          </span>
          <span className="block truncate text-xs text-sidebar-muted-foreground">{detail}</span>
        </span>
      </PreviewCardTrigger>
      {previewOpen ? (
        <PreviewCardPopup side="right" align="start" className="w-72 max-w-[calc(100vw-2rem)]">
          <SidebarBotPreviewBody
            bot={bot}
            machine={machine}
            onOpen={() => {
              setPreviewOpen(false);
              onSelect();
            }}
          />
        </PreviewCardPopup>
      ) : null}
    </PreviewCard>
  );
}

function SidebarBotAvatarButton({
  bot,
  selected,
  onSelect,
}: {
  readonly bot: SidebarBot;
  readonly selected: boolean;
  readonly onSelect: () => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const [previewOpen, setPreviewOpen] = useState(false);
  const machine = useBotMachineLabel(bot);
  const status = gt`${{ name: bot.name }} · ${{ status: m(botActivityLabel(bot.activity)) }}`;
  const label = machine === null ? status : `${status} · ${machine}`;
  return (
    <PreviewCard open={previewOpen} onOpenChange={setPreviewOpen}>
      <PreviewCardTrigger
        delay={350}
        closeDelay={120}
        render={
          <button
            type="button"
            aria-current={selected ? "page" : undefined}
            aria-label={label}
            data-testid="sidebar-bot-avatar"
            onClick={() => {
              setPreviewOpen(false);
              onSelect();
            }}
            className={cn(
              "relative inline-flex size-7 shrink-0 cursor-pointer rounded-full outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset",
              selected
                ? "ring-2 ring-primary ring-inset"
                : "hover:ring-2 hover:ring-sidebar-foreground/25 hover:ring-inset",
            )}
          />
        }
      >
        <BotAvatarWithStatus bot={bot} size="md" />
      </PreviewCardTrigger>
      {previewOpen ? (
        <PreviewCardPopup side="right" align="start" className="w-72 max-w-[calc(100vw-2rem)]">
          <SidebarBotPreviewBody
            bot={bot}
            machine={machine}
            onOpen={() => {
              setPreviewOpen(false);
              onSelect();
            }}
          />
        </PreviewCardPopup>
      ) : null}
    </PreviewCard>
  );
}

/**
 * The bots above the thread list. Expanded, each bot is a row; collapsed, the bots shrink to a
 * strip of avatars that scrolls once it overflows. Bot mode draws the bots in the list as a tree,
 * and this header's chevron then collapses or expands every group of it.
 */
export function SidebarBotsSection({
  state,
  tree,
}: {
  readonly state: SidebarBotsState;
  readonly tree: SidebarBotTree | null;
}) {
  if (!state.supported) return null;
  return (
    <SidebarGroup className="shrink-0">
      <SidebarBotsSectionBody
        bots={state.bots}
        botMode={state.botMode}
        tree={tree}
        onToggleBotMode={state.toggleBotMode}
      />
    </SidebarGroup>
  );
}

function SidebarBotsSectionBody({
  bots,
  botMode,
  tree,
  onToggleBotMode,
}: {
  readonly bots: readonly SidebarBot[];
  readonly botMode: boolean;
  readonly tree: SidebarBotTree | null;
  readonly onToggleBotMode: () => void;
}) {
  const gt = useGT();
  const router = useRouter();
  const { setOpenMobile } = useSidebar();
  const pathname = useLocation({ select: (location) => location.pathname });
  const isHiveSelected = pathname === "/bots" || pathname === "/bots/";
  const openHive = useStableCallback(() => {
    setOpenMobile(false);
    void router.navigate({ to: "/bots" });
  });
  const [expanded, setExpanded] = useLocalStorage(
    "r3code:sidebar-bots-expanded",
    false,
    Schema.Boolean,
  );
  const [editorOpen, setEditorOpen] = useState(false);
  // New bots are made on the primary server.
  const canCreate = usePrimaryBotsSupported();
  const openBot = useOpenBotWorkspace();
  const selectedBotId = useSelectedSidebarBotId();
  const visibleBots = visibleSidebarBots(bots);
  const needsYou = visibleBots.some((bot) => pendingBotRequestCount(bot) > 0);
  const treeHasGroups = tree !== null && tree.groups.length > 0;

  return (
    <section aria-label={gt`Bots`}>
      <div className="group/bots-header relative mx-0.5">
        <CollapsibleSectionHeader
          {...(treeHasGroups
            ? {
                expanded: !tree.allCollapsed,
                onClick: () => tree.setAllCollapsed(!tree.allCollapsed),
                "aria-label": tree.allCollapsed ? gt`Expand all bots` : gt`Collapse all bots`,
              }
            : { expanded, onClick: () => setExpanded((current) => !current) })}
          data-testid="sidebar-bots-toggle"
          accessory={
            // Bot mode lists the bots below and keeps the actions shown, so it drops the count
            // but keeps an accessory: that hides the header's rule, which would run under them.
            tree !== null ? (
              <span aria-hidden />
            ) : visibleBots.length > 0 ? (
              <span
                className={cn(
                  "font-normal tabular-nums group-hover/bots-header:invisible group-has-[[data-bots-header-actions]:focus-within]/bots-header:invisible pointer-coarse:invisible",
                  isHiveSelected && "invisible",
                )}
              >
                {visibleBots.length}
              </span>
            ) : undefined
          }
        >
          <T>Bots</T>
          {needsYou ? (
            <span className="ms-1.5 inline-block size-1.5 rounded-full bg-warning align-middle">
              <span className="sr-only">
                <T>A bot needs you</T>
              </span>
            </span>
          ) : null}
        </CollapsibleSectionHeader>
        {/* Sits over the count, which hides on hover or focus, and left of the chevron. */}
        <span
          data-bots-header-actions
          className={cn(
            "absolute inset-y-0 right-6 flex items-center gap-0.5",
            tree === null &&
              !isHiveSelected &&
              "opacity-0 focus-within:opacity-100 group-hover/bots-header:opacity-100 pointer-coarse:opacity-100",
          )}
        >
          <SharedTooltipTrigger
            render={
              <Button
                size="icon-xs"
                variant={isHiveSelected ? "secondary" : "ghost-muted"}
                aria-label={gt`Open Bots Hive`}
                aria-current={isHiveSelected ? "page" : undefined}
                data-testid="sidebar-bots-hive-button"
                onClick={openHive}
              />
            }
            label={gt`Open Bots Hive`}
            side="bottom"
          >
            <HexagonIcon aria-hidden />
          </SharedTooltipTrigger>
          <SharedTooltipTrigger
            render={
              <Toggle
                aria-label={gt`Bot mode`}
                pressed={botMode}
                size="xs"
                variant="ghost"
                onPressedChange={onToggleBotMode}
              />
            }
            label={botMode ? gt`All threads` : gt`Bot mode: group threads under their bots`}
            side="bottom"
          >
            <ListTreeIcon aria-hidden className="size-3.5" />
          </SharedTooltipTrigger>
          {canCreate ? (
            <SharedTooltipTrigger
              render={
                <Button
                  size="icon-xs"
                  variant="ghost-muted"
                  aria-label={gt`New bot`}
                  onClick={() => setEditorOpen(true)}
                />
              }
              label={gt`New bot`}
              side="bottom"
            >
              <PlusIcon aria-hidden />
            </SharedTooltipTrigger>
          ) : null}
        </span>
      </div>
      {visibleBots.length === 0 ? (
        <div className="mx-0.5 flex flex-col gap-0.5">
          <button
            type="button"
            aria-current={isHiveSelected ? "page" : undefined}
            data-testid="sidebar-bots-empty-hive-link"
            onClick={openHive}
            className={cn(
              "flex h-8 w-full cursor-pointer items-center gap-2 rounded-(--control-radius) px-2 text-xs outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
              isHiveSelected
                ? "bg-sidebar-row-active text-sidebar-foreground"
                : "text-sidebar-muted-foreground hover:bg-sidebar-row-hover hover:text-sidebar-foreground",
            )}
          >
            <HexagonIcon aria-hidden className="size-3.5" />
            <T>Open Bots Hive</T>
          </button>
          {canCreate ? (
            <button
              type="button"
              onClick={() => setEditorOpen(true)}
              className="flex h-8 w-full cursor-pointer items-center gap-2 rounded-(--control-radius) px-2 text-xs text-sidebar-muted-foreground outline-none hover:bg-sidebar-row-hover hover:text-sidebar-foreground focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
            >
              <PlusIcon aria-hidden className="size-3.5" />
              <T>New bot</T>
            </button>
          ) : null}
        </div>
      ) : tree !== null ? null : expanded ? (
        <ul className="flex flex-col gap-px" data-testid="sidebar-bot-expanded-list">
          <li>
            <button
              type="button"
              aria-current={isHiveSelected ? "page" : undefined}
              data-testid="sidebar-bots-hive-row"
              onClick={openHive}
              className={cn(
                "flex h-8 w-full cursor-pointer items-center gap-2 rounded-(--control-radius) px-(--sidebar-row-content-inset) text-left text-xs outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
                isHiveSelected
                  ? "bg-sidebar-row-active text-sidebar-foreground"
                  : "text-sidebar-muted-foreground hover:bg-sidebar-row-hover hover:text-sidebar-foreground",
              )}
            >
              <HexagonIcon aria-hidden className="size-3.5 shrink-0" />
              <span className="truncate font-medium">
                <T>All bots</T>
              </span>
            </button>
          </li>
          {visibleBots.map((bot) => (
            <li key={bot.id}>
              <SidebarBotRow
                bot={bot}
                selected={selectedBotId === bot.id}
                onSelect={() => openBot(bot.id)}
              />
            </li>
          ))}
        </ul>
      ) : (
        <ScrollArea hideScrollbars className="h-9" data-testid="sidebar-bot-avatar-strip">
          <div className="flex h-full w-max items-center gap-1.5 px-2">
            {visibleBots.map((bot) => (
              <SidebarBotAvatarButton
                key={bot.id}
                bot={bot}
                selected={selectedBotId === bot.id}
                onSelect={() => openBot(bot.id)}
              />
            ))}
          </div>
        </ScrollArea>
      )}
      <SidebarBotEditor open={editorOpen} onClose={() => setEditorOpen(false)} />
    </section>
  );
}
