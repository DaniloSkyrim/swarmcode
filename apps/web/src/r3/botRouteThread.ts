import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import type { BotId, EnvironmentId, ScopedThreadRef, ThreadId } from "@t3tools/contracts";

/** A bot's page shows its main chat, so the window title names that chat as a thread route does. */
export function botRouteMainThreadRef(
  params: { readonly botId?: string },
  bots: ReadonlyArray<{
    readonly id: BotId;
    readonly environmentId: EnvironmentId;
    readonly mainThreadId: ThreadId | null;
  }>,
): ScopedThreadRef | null {
  if (params.botId === undefined) return null;
  const bot = bots.find((entry) => entry.id === params.botId);
  return bot?.mainThreadId == null ? null : scopeThreadRef(bot.environmentId, bot.mainThreadId);
}
