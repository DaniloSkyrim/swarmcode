import { lazy, Suspense } from "react";
import { useAtomValue } from "@effect/atom-react";
import type { BotId, EnvironmentId } from "@t3tools/contracts";
import { resolveBotBeePersonality } from "@t3tools/shared/beePersonality";
import { useNavigate } from "@tanstack/react-router";
import { msg, useMessages, plural, part } from "gt-react";
import { HexagonIcon, PlusIcon } from "lucide-react";
import { Suspense, lazy } from "react";

import { m, type MessageResolver } from "../i18n/messages";
import {
  botsListAtom,
  closeCreateBotDialog,
  createBotDialogOpenAtom,
  openCreateBotDialog,
  useBotsSupported,
  usePrimaryBotsSupported,
} from "../state/bots";
import { useQuietThreadShells } from "../state/entities";
import { BotAvatarBadge } from "./bots/BotAvatarBadge";
import { withEffectiveBotActivity } from "./bots/botActivity";
import {
  botHiveArchetypeLabel,
  botHivePendingCount,
  botHiveStatusLine,
  sortHiveBots,
  summarizeHiveFleet,
  type HiveBot,
} from "./bots/botHive.logic";
import { ITEM_ICON_CLASS, type CommandPaletteActionItem } from "./CommandPalette.logic";
import { Badge } from "./ui/badge";

const LazySidebarBotEditor = lazy(() =>
  import("./sidebar/SidebarBotEditor").then((module) => ({ default: module.SidebarBotEditor })),
);

export function buildCommandPaletteBotItems(
  input: {
    readonly supported: boolean;
    readonly canCreate: boolean;
    readonly bots: readonly HiveBot[];
    readonly environmentLabelById: ReadonlyMap<EnvironmentId, string>;
    readonly primaryEnvironmentId: EnvironmentId | null;
    readonly onOpenHive: () => Promise<void>;
    readonly onCreateBot: () => Promise<void>;
    readonly onOpenBot: (botId: BotId) => Promise<void>;
  },
  resolve: MessageResolver = m,
): CommandPaletteActionItem[] {
  if (!input.supported) return [];

  const activeBots = sortHiveBots(input.bots.filter((bot) => bot.archivedAt === null));
  const summary = summarizeHiveFleet(activeBots);
  const items: CommandPaletteActionItem[] = [
    {
      kind: "action",
      value: "action:bots-hive",
      searchTerms: ["bots", "hive", "bee", "fleet", "archived bots", "waiting", "assistants"],
      title: resolve(msg("Open Bots Hive")),
      description:
        summary.active > 0
          ? resolve(
              msg`${plural({ count: summary.active }, { one: part`${{ count: summary.active }} active bot`, other: part`${{ count: summary.active }} active bots` })}`,
            )
          : resolve(msg("Manage bots, approvals, and archived slots")),
      icon: <HexagonIcon className={ITEM_ICON_CLASS} />,
      ...(summary.attentionRequests > 0
        ? {
            titleTrailingContent: (
              <Badge size="sm" variant="warning">
                {summary.attentionRequests}
              </Badge>
            ),
          }
        : {}),
      run: input.onOpenHive,
    },
  ];

  if (input.canCreate) {
    items.push({
      kind: "action",
      value: "action:bots-create",
      searchTerms: ["new bot", "create bot", "hatch", "bots", "hive", "bee", "agent"],
      title: resolve(msg("Create new bot")),
      description: resolve(msg("Hatch a new specialist bee bot")),
      icon: <PlusIcon className={ITEM_ICON_CLASS} />,
      run: input.onCreateBot,
    });
  }

  for (const bot of activeBots) {
    const personality = resolveBotBeePersonality(bot);
    const archetypeLabel = botHiveArchetypeLabel(personality.archetype, resolve);
    const statusLine = botHiveStatusLine(bot, resolve);
    const pendingCount = botHivePendingCount(bot);
    const machineLabel =
      bot.environmentId === input.primaryEnvironmentId
        ? null
        : (input.environmentLabelById.get(bot.environmentId) ?? null);
    const descriptionParts = [`@${bot.handle}`, statusLine];
    if (machineLabel !== null) descriptionParts.push(machineLabel);

    items.push({
      kind: "action",
      value: `bot:${bot.environmentId}:${bot.id}`,
      searchTerms: [
        bot.name,
        bot.handle,
        `@${bot.handle}`,
        bot.title ?? "",
        personality.archetype,
        archetypeLabel,
        statusLine,
        "bot",
        "hive",
      ],
      title: bot.name,
      description: descriptionParts.join(" · "),
      icon: (
        <BotAvatarBadge
          avatar={bot.avatar}
          bot={bot}
          activity={bot.activity}
          size="sm"
          className="size-4"
        />
      ),
      ...(pendingCount > 0
        ? {
            titleTrailingContent: (
              <Badge size="sm" variant={bot.pendingApprovalsCount > 0 ? "warning" : "info"}>
                {pendingCount}
              </Badge>
            ),
          }
        : {}),
      run: () => input.onOpenBot(bot.id),
    });
  }

  return items;
}

export function useCommandPaletteBotItems(input: {
  readonly environmentLabelById: ReadonlyMap<EnvironmentId, string>;
  readonly primaryEnvironmentId: EnvironmentId | null;
}): CommandPaletteActionItem[] {
  const messages = useMessages();
  const navigate = useNavigate();
  const supported = useBotsSupported();
  const canCreate = usePrimaryBotsSupported();
  const rawBots = useAtomValue(botsListAtom);
  const threads = useQuietThreadShells();
  const bots = supported ? withEffectiveBotActivity(rawBots, threads) : [];

  return buildCommandPaletteBotItems(
    {
      supported,
      canCreate,
      bots,
      environmentLabelById: input.environmentLabelById,
      primaryEnvironmentId: input.primaryEnvironmentId,
      onOpenHive: async () => {
        await navigate({ to: "/bots" });
      },
      onCreateBot: async () => {
        openCreateBotDialog();
      },
      onOpenBot: async (botId) => {
        await navigate({ to: "/bots/$botId", params: { botId } });
      },
    },
    messages,
  );
}

/** Mounted once beside the Command Palette so Cmd+K and the Hive Hub share one creator dialog. */
export function BotCreateDialogHost() {
  const open = useAtomValue(createBotDialogOpenAtom);
  if (!open) return null;
  return (
    <Suspense fallback={null}>
      <LazySidebarBotEditor open onClose={closeCreateBotDialog} />
    </Suspense>
  );
}
