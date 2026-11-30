import type { BotId, BotSummary, ThreadId } from "@t3tools/contracts";
import { useAtomValue } from "@effect/atom-react";
import { useGT } from "gt-react";
import { MoreHorizontal } from "lucide-react";

import { Button } from "~/components/ui/button";
import {
  Menu,
  MenuGroup,
  MenuGroupLabel,
  MenuItem,
  MenuPopup,
  MenuTrigger,
} from "~/components/ui/menu";
import { toastManager } from "~/components/ui/toast";
import { botsListAtom, useMoveBotThread } from "~/state/bots";
import { usePrimaryEnvironmentId } from "~/state/environments";

import { BotAvatarBadge } from "./BotAvatarBadge";
import { unwrapBotCommandResult } from "./BotWorkspaceView.logic";

/**
 * Bots a thread can go to: every active bot but its manager. A bot's main thread stays with its
 * bot, even one from before threads recorded their manager.
 */
export function botThreadMoveTargets(
  bots: readonly BotSummary[],
  threadId: ThreadId,
  ownerBotId: BotId | null,
): readonly BotSummary[] {
  if (bots.some((bot) => bot.mainThreadId === threadId)) return [];
  return bots.filter((bot) => bot.id !== ownerBotId && bot.archivedAt === null);
}

/** Hands a thread to a bot and reports the outcome in a toast. */
export function useMoveThreadToBot() {
  const gt = useGT();
  // Threads move only between bots on the primary server, where the menu is offered.
  const moveThread = useMoveBotThread(usePrimaryEnvironmentId());
  return (threadId: ThreadId, target: BotSummary) => {
    unwrapBotCommandResult(moveThread({ threadId, toBotId: target.id })).then(
      () =>
        toastManager.add({ type: "success", title: gt("Moved to {bot}", { bot: target.name }) }),
      (error: unknown) =>
        toastManager.add({
          type: "error",
          title: gt("Could not move the thread"),
          description: error instanceof Error ? error.message : String(error),
        }),
    );
  };
}

/** A thread's "Move to bot" menu, or "Assign to bot" when no bot manages it yet. */
export function BotThreadMoveMenu(props: {
  readonly threadId: ThreadId;
  readonly ownerBotId: BotId | null;
  /** Classes for the wrapper, such as positioning it over a row. */
  readonly className?: string | undefined;
}) {
  const gt = useGT();
  const primaryEnvironmentId = usePrimaryEnvironmentId();
  const bots = useAtomValue(botsListAtom).filter(
    (bot) => bot.environmentId === primaryEnvironmentId,
  );
  const move = useMoveThreadToBot();
  const targets = botThreadMoveTargets(bots, props.threadId, props.ownerBotId);
  if (targets.length === 0) return null;

  return (
    <span className={props.className}>
      <Menu>
        <MenuTrigger
          render={
            <Button aria-label={gt("Thread actions")} size="icon-xs" variant="ghost">
              <MoreHorizontal aria-hidden />
            </Button>
          }
        />
        <MenuPopup align="end">
          <MenuGroup>
            <MenuGroupLabel>
              {props.ownerBotId === null ? gt("Assign to bot") : gt("Move to bot")}
            </MenuGroupLabel>
            {targets.map((target) => (
              <MenuItem key={target.id} onClick={() => move(props.threadId, target)}>
                <BotAvatarBadge avatar={target.avatar} size="sm" />
                <span className="min-w-0 truncate">{target.name}</span>
              </MenuItem>
            ))}
          </MenuGroup>
        </MenuPopup>
      </Menu>
    </span>
  );
}
