import type { BotActivityStatus, BotId, BotWithLiveState, ThreadId } from "@t3tools/contracts";

import { resolveSidebarThreadStatus } from "../Sidebar.logic";

type BotActivityThread = Parameters<typeof resolveSidebarThreadStatus>[0] & {
  readonly id: ThreadId;
  readonly managedByBotId?: BotId | null | undefined;
  readonly source?: { readonly managedByBotId?: BotId | undefined } | undefined;
};

type BotActivityBot = Pick<BotWithLiveState, "id" | "mainThreadId" | "activity">;

/** Whether the agent is running a turn in the thread now, in the sidebar's own words. */
function isBotThreadWorking(thread: BotActivityThread): boolean {
  // A guest waiting doesn't hide that the agent is still working.
  const status = resolveSidebarThreadStatus({ ...thread, pendingGuestMessageCount: 0 });
  return (
    status === "preparing" ||
    status === "working" ||
    (status === "waiting" && thread.runtime?.status === "running")
  );
}

/** The bot's main thread and every thread it manages. */
export function threadsOwnedByBot<T extends BotActivityThread>(
  bot: Pick<BotWithLiveState, "id" | "mainThreadId">,
  threads: readonly T[],
): T[] {
  return threads.filter(
    (thread) =>
      thread.id === bot.mainThreadId ||
      (thread.managedByBotId ?? thread.source?.managedByBotId ?? null) === bot.id,
  );
}

/**
 * The status a bot shows: a request waiting on the user first, then a turn running in
 * any of its threads right now, then the server's live state. The server never reports
 * unread finished runs as work, and the client's threads catch runs it has not seen yet.
 */
export function resolveEffectiveBotActivity(
  bot: BotActivityBot,
  botThreads: readonly BotActivityThread[],
): BotActivityStatus {
  if (bot.activity === "needs_approval" || bot.activity === "needs_input") return bot.activity;
  if (botThreads.some(isBotThreadWorking)) return "working";
  if (bot.activity === "working" || bot.activity === "error") return bot.activity;
  return "idle";
}

/** Bots with the status their threads show now; unchanged bots keep their identity. */
export function withEffectiveBotActivity<B extends BotActivityBot>(
  bots: readonly B[],
  threads: readonly BotActivityThread[],
): B[] {
  return bots.map((bot) => {
    const activity = resolveEffectiveBotActivity(bot, threadsOwnedByBot(bot, threads));
    return activity === bot.activity ? bot : { ...bot, activity };
  });
}
