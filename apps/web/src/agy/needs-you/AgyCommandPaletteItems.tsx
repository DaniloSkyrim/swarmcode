import { useAtomValue } from "@effect/atom-react";
import type { ThreadId } from "@t3tools/contracts";
import { useNavigate, useParams } from "@tanstack/react-router";
import { msg, part, plural, useMessages } from "gt-react";
import {
  BrainIcon,
  HexagonIcon,
  InboxIcon,
  LayersIcon,
  PanelRightOpenIcon,
  RocketIcon,
  UserPlusIcon,
} from "lucide-react";

import {
  openEscalateToSwarmDialog,
  openRecruitBotDialog,
  openSwarmConsolidationModal,
} from "~/agy/unification";
import { ITEM_ICON_CLASS, type CommandPaletteActionItem } from "~/components/CommandPalette.logic";
import { Badge } from "~/components/ui/badge";
import { useShownThreadRouteTarget } from "~/hooks/useShownThreadRouteTarget";
import { m, type MessageResolver } from "~/i18n/messages";
import { useAgyBotsV2EnvironmentIds } from "~/state/agyBotsV2";
import { toggleAgyNeedsYouDrawer, useAgyNeedsYouCounts } from "~/state/agyNeedsYou";
import { agySwarmEnvironment, useAgySwarm } from "~/state/agySwarm";
import { botsListAtom } from "~/state/bots";

interface BuildAgyCommandPaletteItemsInput {
  readonly enabled: boolean;
  readonly openNeedsYouCount: number;
  readonly criticalNeedsYouCount: number;
  readonly activeBotName: string | null;
  readonly activeSwarmTitle: string | null;
  readonly canRecruitBotIntoSwarm: boolean;
  readonly canConsolidateSwarmLearnings: boolean;
  readonly onOpenNeedsYouInbox: () => Promise<void>;
  readonly onToggleNeedsYouDrawer: () => Promise<void>;
  readonly onOpenSpaces: () => Promise<void>;
  readonly onOpenBotsHive: () => Promise<void>;
  readonly onEscalateActiveBot: (() => Promise<void>) | null;
  readonly onRecruitBotIntoSwarm: (() => Promise<void>) | null;
  readonly onConsolidateSwarmLearnings: (() => Promise<void>) | null;
}

function buildAgyCommandPaletteItems(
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

  const items: CommandPaletteActionItem[] = [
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

  if (input.onEscalateActiveBot !== null && input.activeBotName !== null) {
    items.push({
      kind: "action",
      value: "action:agy-escalate-bot-to-swarm",
      searchTerms: [
        "escalate",
        "swarm",
        "bot",
        "promote",
        "multi-agent",
        "teamwork",
        input.activeBotName,
      ],
      title: resolve(msg("Escalate Active Bot to Swarm")),
      description: resolve(
        msg`Launch a coordinated swarm from ${{ botName: input.activeBotName }}`,
      ),
      icon: <RocketIcon className={ITEM_ICON_CLASS} />,
      shortcutCommand: "bots.escalateToSwarm",
      run: input.onEscalateActiveBot,
    });
  }

  if (
    input.canRecruitBotIntoSwarm &&
    input.onRecruitBotIntoSwarm !== null &&
    input.activeSwarmTitle !== null
  ) {
    items.push({
      kind: "action",
      value: "action:agy-recruit-bot-to-swarm",
      searchTerms: ["recruit", "bot", "swarm", "add worker", "persistent bot", "teammate"],
      title: resolve(msg("Recruit Bot into Active Swarm")),
      description: resolve(msg`Add a persistent bot to ${{ swarmTitle: input.activeSwarmTitle }}`),
      icon: <UserPlusIcon className={ITEM_ICON_CLASS} />,
      run: input.onRecruitBotIntoSwarm,
    });
  }

  if (
    input.canConsolidateSwarmLearnings &&
    input.onConsolidateSwarmLearnings !== null &&
    input.activeSwarmTitle !== null
  ) {
    items.push({
      kind: "action",
      value: "action:agy-consolidate-swarm-learnings",
      searchTerms: ["consolidate", "learnings", "distill", "memory", "playbook", "swarm", "review"],
      title: resolve(msg("Consolidate Swarm Learnings")),
      description: resolve(
        msg`Review and apply memories and playbooks from ${{ swarmTitle: input.activeSwarmTitle }}`,
      ),
      icon: <BrainIcon className={ITEM_ICON_CLASS} />,
      run: input.onConsolidateSwarmLearnings,
    });
  }

  return items;
}

export function useAgyCommandPaletteItems(): CommandPaletteActionItem[] {
  const resolve = useMessages();
  const navigate = useNavigate();
  const v2Environments = useAgyBotsV2EnvironmentIds();
  const counts = useAgyNeedsYouCounts();
  const bots = useAtomValue(botsListAtom);
  const { shownTarget } = useShownThreadRouteTarget();
  const params = useParams({ strict: false }) as {
    readonly botId?: string | undefined;
  };

  const activeThreadRef = shownTarget?.kind === "server" ? shownTarget.threadRef : null;
  const activeSwarmView = useAgySwarm(
    activeThreadRef?.environmentId ?? null,
    activeThreadRef?.threadId ?? null,
  );
  const activeSwarm = activeSwarmView.swarm;
  const canAddSwarmWorker =
    useAtomValue(agySwarmEnvironment.add.permissionAtom(activeThreadRef?.environmentId ?? null)) ===
    true;
  const canDistillSwarmLearnings =
    useAtomValue(
      agySwarmEnvironment.distillLearnings.permissionAtom(activeThreadRef?.environmentId ?? null),
    ) === true;

  const activeBot =
    params.botId !== undefined
      ? (bots.find((bot) => bot.id === params.botId) ?? null)
      : activeThreadRef !== null
        ? (bots.find(
            (bot) =>
              bot.environmentId === activeThreadRef.environmentId &&
              bot.mainThreadId === activeThreadRef.threadId,
          ) ?? null)
        : null;
  const activeBotSourceThreadId: ThreadId | null =
    activeBot === null
      ? null
      : activeThreadRef !== null && activeThreadRef.environmentId === activeBot.environmentId
        ? activeThreadRef.threadId
        : activeBot.mainThreadId;

  return buildAgyCommandPaletteItems(
    {
      enabled: v2Environments.length > 0,
      openNeedsYouCount: counts.open,
      criticalNeedsYouCount: counts.critical,
      activeBotName: activeBot?.name ?? null,
      activeSwarmTitle: activeSwarm?.title ?? null,
      canRecruitBotIntoSwarm: activeThreadRef !== null && activeSwarm !== null && canAddSwarmWorker,
      canConsolidateSwarmLearnings:
        activeThreadRef !== null && activeSwarm !== null && canDistillSwarmLearnings,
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
      onEscalateActiveBot:
        activeBot !== null && activeBotSourceThreadId !== null
          ? async () => {
              openEscalateToSwarmDialog({
                environmentId: activeBot.environmentId,
                botId: activeBot.id,
                botName: activeBot.name,
                sourceThreadId: activeBotSourceThreadId,
              });
            }
          : null,
      onRecruitBotIntoSwarm:
        activeThreadRef !== null && activeSwarm !== null
          ? async () => {
              openRecruitBotDialog({
                environmentId: activeThreadRef.environmentId,
                threadId: activeThreadRef.threadId,
              });
            }
          : null,
      onConsolidateSwarmLearnings:
        activeThreadRef !== null && activeSwarm !== null
          ? async () => {
              openSwarmConsolidationModal({
                environmentId: activeThreadRef.environmentId,
                threadId: activeThreadRef.threadId,
                swarmTitle: activeSwarm.title,
                proposalId:
                  activeSwarm.pendingConsolidationId ??
                  activeSwarm.latestConsolidationId ??
                  undefined,
              });
            }
          : null,
    },
    resolve,
  );
}
