import type {
  BotActivityStatus,
  BotId,
  BotWithLiveState,
  EnvironmentId,
  OrchestrationV2LinkedBot,
  ThreadId,
} from "@t3tools/contracts";

import { resolveSidebarThreadStatus } from "../Sidebar.logic";

/** What says which bot owns a thread: a bot on its own server, or one on a linked server. */
export type BotOwnedThread = {
  readonly id: ThreadId;
  readonly environmentId: EnvironmentId;
  readonly managedByBotId?: BotId | null | undefined;
  readonly source?:
    | {
        readonly managedByBotId?: BotId | undefined;
        readonly managedByLinkedBot?: OrchestrationV2LinkedBot | undefined;
      }
    | undefined;
};

/** A bot, named by its server, as the bot lists from every connected server give it. */
export type BotOwner = Pick<BotWithLiveState, "id" | "mainThreadId"> & {
  readonly environmentId: EnvironmentId;
};

type BotActivityThread = Parameters<typeof resolveSidebarThreadStatus>[0] & BotOwnedThread;

type BotActivityBot = Pick<
  BotWithLiveState,
  "id" | "mainThreadId" | "activity" | "pendingApprovalsCount" | "pendingQuestionsCount"
> & {
  readonly environmentId: EnvironmentId;
};

/** The bot that manages a thread and the server it runs on, or null when no bot does. */
export function threadBotOwner(thread: BotOwnedThread): OrchestrationV2LinkedBot | null {
  const local = thread.managedByBotId ?? thread.source?.managedByBotId ?? null;
  if (local !== null) return { botId: local, environmentId: thread.environmentId };
  return thread.source?.managedByLinkedBot ?? null;
}

/** Whether `bot` owns `thread`: its main thread, or a thread it manages on any server. */
export function isThreadOwnedByBot(thread: BotOwnedThread, bot: BotOwner): boolean {
  if (thread.id === bot.mainThreadId && thread.environmentId === bot.environmentId) return true;
  const owner = threadBotOwner(thread);
  return owner !== null && owner.botId === bot.id && owner.environmentId === bot.environmentId;
}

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

/** The bot's main thread and every thread it manages, on its own server or a linked one. */
export function threadsOwnedByBot<T extends BotOwnedThread>(
  bot: BotOwner,
  threads: readonly T[],
): T[] {
  return threads.filter((thread) => isThreadOwnedByBot(thread, bot));
}

/**
 * Requests waiting in the bot's threads on linked servers. Its own server files the rest in its
 * inbox, but no server there knows the bot, so the client counts these from the threads it sees.
 */
function linkedPendingRequests(bot: BotActivityBot, botThreads: readonly BotActivityThread[]) {
  let approvals = 0;
  let questions = 0;
  for (const thread of botThreads) {
    if (thread.environmentId === bot.environmentId) continue;
    const status = resolveSidebarThreadStatus({ ...thread, pendingGuestMessageCount: 0 });
    if (status === "approval") approvals += 1;
    if (status === "input") questions += 1;
  }
  return { approvals, questions };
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
  const linked = linkedPendingRequests(bot, botThreads);
  if (linked.approvals > 0) return "needs_approval";
  if (linked.questions > 0) return "needs_input";
  if (botThreads.some(isBotThreadWorking)) return "working";
  if (bot.activity === "working" || bot.activity === "error") return bot.activity;
  return "idle";
}

/** Bots with the status and requests their threads show now; unchanged bots keep their identity. */
export function withEffectiveBotActivity<B extends BotActivityBot>(
  bots: readonly B[],
  threads: readonly BotActivityThread[],
): B[] {
  return bots.map((bot) => {
    const owned = threadsOwnedByBot(bot, threads);
    const activity = resolveEffectiveBotActivity(bot, owned);
    const linked = linkedPendingRequests(bot, owned);
    if (activity === bot.activity && linked.approvals === 0 && linked.questions === 0) return bot;
    return {
      ...bot,
      activity,
      pendingApprovalsCount: bot.pendingApprovalsCount + linked.approvals,
      pendingQuestionsCount: bot.pendingQuestionsCount + linked.questions,
    };
  });
}
