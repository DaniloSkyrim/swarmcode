import { useNavigate } from "@tanstack/react-router";
import { msg, part, plural, useMessages } from "gt-react";
import { HexagonIcon, InboxIcon, LayersIcon, PanelRightOpenIcon } from "lucide-react";

import { ITEM_ICON_CLASS, type CommandPaletteActionItem } from "~/components/CommandPalette.logic";
import { Badge } from "~/components/ui/badge";
import { m, type MessageResolver } from "~/i18n/messages";
import { useAgyBotsV2EnvironmentIds } from "~/state/agyBotsV2";
import { toggleAgyNeedsYouDrawer, useAgyNeedsYouCounts } from "~/state/agyNeedsYou";

export interface BuildAgyCommandPaletteItemsInput {
  readonly enabled: boolean;
  readonly openNeedsYouCount: number;
  readonly criticalNeedsYouCount: number;
  readonly onOpenNeedsYouInbox: () => Promise<void>;
  readonly onToggleNeedsYouDrawer: () => Promise<void>;
  readonly onOpenSpaces: () => Promise<void>;
  readonly onOpenBotsHive: () => Promise<void>;
}

export function buildAgyCommandPaletteItems(
  input: BuildAgyCommandPaletteItemsInput,
  resolve: MessageResolver = m,
): CommandPaletteActionItem[] {
  if (!input.enabled) return [];

  const needsYouBadge =
    input.openNeedsYouCount > 0 ? (
      <Badge size="sm" variant={input.criticalNeedsYouCount > 0 ? "destructive" : "warning"}>
        {input.openNeedsYouCount}
      </Badge>
    ) : undefined;

  return [
    {
      kind: "action",
      value: "action:agy-needs-you-inbox",
      searchTerms: [
        "needs you",
        "inbox",
        "approvals",
        "questions",
        "auth handoff",
        "alerts",
        "triage",
      ],
      title: resolve(msg("Open Needs You Inbox")),
      description:
        input.openNeedsYouCount > 0
          ? resolve(
              msg`${plural(
                { count: input.openNeedsYouCount },
                {
                  one: part`${{ count: input.openNeedsYouCount }} item waiting for you`,
                  other: part`${{ count: input.openNeedsYouCount }} items waiting for you`,
                },
              )}`,
            )
          : resolve(msg("Review bot & swarm approvals, questions, and auth handoffs")),
      icon: <InboxIcon className={ITEM_ICON_CLASS} />,
      ...(needsYouBadge ? { titleTrailingContent: needsYouBadge } : {}),
      run: input.onOpenNeedsYouInbox,
    },
    {
      kind: "action",
      value: "action:agy-needs-you-drawer",
      searchTerms: ["needs you", "drawer", "quick triage", "inbox", "handoff"],
      title: resolve(msg("Toggle Needs You Drawer")),
      description: resolve(msg("Open or close the slide-over Needs You triage drawer")),
      icon: <PanelRightOpenIcon className={ITEM_ICON_CLASS} />,
      shortcutCommand: "needsYou.toggle",
      ...(needsYouBadge ? { titleTrailingContent: needsYouBadge } : {}),
      run: input.onToggleNeedsYouDrawer,
    },
    {
      kind: "action",
      value: "action:agy-spaces",
      searchTerms: ["spaces", "shared spaces", "multi-bot", "artifacts", "shared context"],
      title: resolve(msg("Open Shared Spaces")),
      description: resolve(msg("Collaborate across bots with shared context and artifacts")),
      icon: <LayersIcon className={ITEM_ICON_CLASS} />,
      run: input.onOpenSpaces,
    },
    {
      kind: "action",
      value: "action:agy-bots-hive-shortcut",
      searchTerms: ["bots", "hive", "bee", "fleet"],
      title: resolve(msg("Open Bots Hive")),
      description: resolve(msg("Jump to the Bots Hive dashboard")),
      icon: <HexagonIcon className={ITEM_ICON_CLASS} />,
      shortcutCommand: "bots.openHive",
      run: input.onOpenBotsHive,
    },
  ];
}

export function useAgyCommandPaletteItems(): CommandPaletteActionItem[] {
  const resolve = useMessages();
  const navigate = useNavigate();
  const v2Environments = useAgyBotsV2EnvironmentIds();
  const counts = useAgyNeedsYouCounts();

  return buildAgyCommandPaletteItems(
    {
      enabled: v2Environments.length > 0,
      openNeedsYouCount: counts.open,
      criticalNeedsYouCount: counts.critical,
      onOpenNeedsYouInbox: async () => {
        await navigate({ to: "/needs-you" });
      },
      onToggleNeedsYouDrawer: async () => {
        toggleAgyNeedsYouDrawer();
      },
      onOpenSpaces: async () => {
        await navigate({ to: "/spaces" });
      },
      onOpenBotsHive: async () => {
        await navigate({ to: "/bots" });
      },
    },
    resolve,
  );
}
