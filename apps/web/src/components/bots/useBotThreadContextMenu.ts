import {
  AuthOrchestrationOperateScope,
  type BotId,
  type ContextMenuItem,
  type ContextMenuSource,
  type EnvironmentId,
  type LocalApi,
  type ThreadId,
} from "@t3tools/contracts";
import { useAtomValue } from "@effect/atom-react";
import { useGT } from "gt-react";

import { botsListAtom } from "~/state/bots";
import { usePrimaryEnvironmentId } from "~/state/environments";
import { readEnvironmentScope } from "~/state/session";

import { botThreadMoveTargets, useMoveThreadToBot } from "./BotThreadMoveMenu";

const PREFIX = "r3-move-to-bot:";

interface MenuThread {
  readonly environmentId: EnvironmentId;
  readonly id: ThreadId;
  readonly managedByBotId?: BotId | undefined;
}

/**
 * Adds R3's "Move to bot" / "Assign to bot" entries to a thread's context menu and handles them,
 * so the menu's own caller only ever sees its own items. Bots live on the primary environment,
 * so threads from other environments get none.
 */
export function useBotThreadContextMenu() {
  const gt = useGT();
  const bots = useAtomValue(botsListAtom);
  const primaryEnvironmentId = usePrimaryEnvironmentId();
  const move = useMoveThreadToBot();

  const botItems = (thread: MenuThread): ReadonlyArray<ContextMenuItem> => {
    if (thread.environmentId !== primaryEnvironmentId) return [];
    if (!readEnvironmentScope(thread.environmentId, AuthOrchestrationOperateScope)) return [];
    const owner = thread.managedByBotId ?? null;
    const targets = botThreadMoveTargets(bots, thread.id, owner);
    if (targets.length === 0) return [];
    return [
      {
        id: `${PREFIX}menu`,
        label: owner === null ? gt("Assign to bot") : gt("Move to bot"),
        separatorBefore: true,
        children: targets.map((target) => ({ id: `${PREFIX}${target.id}`, label: target.name })),
      },
    ];
  };

  return (contextMenu: LocalApi["contextMenu"], thread: MenuThread) =>
    async <T extends string>(
      items: readonly ContextMenuItem<T>[],
      position?: { readonly x: number; readonly y: number },
      source?: ContextMenuSource,
    ): Promise<T | null> => {
      const clicked = await contextMenu.show<string>(
        [...items, ...botItems(thread)],
        position,
        source,
      );
      // Anything without the prefix is one of the caller's own items.
      if (clicked === null || !clicked.startsWith(PREFIX)) return clicked as T | null;
      const target = bots.find((bot) => `${PREFIX}${bot.id}` === clicked);
      if (target !== undefined) move(thread.id, target);
      return null;
    };
}
