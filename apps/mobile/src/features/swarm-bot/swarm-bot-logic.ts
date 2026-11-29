// Fork: Swarm Bot's pure rules, kept apart from the screens so they can be tested.
import { BOT_HANDLE_PATTERN, type BotSummary } from "@t3tools/contracts";
import { msg } from "gt-react-native";

import { m, type MessageResolver } from "../../i18n/messages";

/** The handle a name suggests: lowercase, dashes for gaps, at most 32 characters. */
export function slugifyBotHandle(name: string): string {
  return name
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 32)
    .replace(/-+$/g, "");
}

export function isValidBotHandle(handle: string): boolean {
  return BOT_HANDLE_PATTERN.test(handle);
}

/** Up to two initials from a name, for a monogram cell. */
export function botMonogram(name: string): string {
  const words = name.trim().split(/\s+/).filter(Boolean);
  if (words.length === 0) return "B";
  const letters = words.length === 1 ? words[0]!.slice(0, 2) : `${words[0]![0]}${words[1]![0]}`;
  return letters.toUpperCase();
}

/** What the bot is up to, in a few words for its row. */
export function botStatusLine(
  bot: Pick<
    BotSummary,
    | "activity"
    | "activeThreadsCount"
    | "unreadCount"
    | "pendingApprovalsCount"
    | "pendingQuestionsCount"
    | "archivedAt"
  >,
  resolve: MessageResolver = m,
): string {
  if (bot.archivedAt !== null) return resolve(msg("Archived", { $context: "bot state" }));
  switch (bot.activity) {
    case "needs_approval":
      return resolve(
        msg(
          "{count, plural, =1 {Needs your approval} other {Needs your approval on {count} requests}}",
          { count: Math.max(1, bot.pendingApprovalsCount) },
        ),
      );
    case "needs_input":
      return resolve(
        msg("{count, plural, =1 {Has a question for you} other {Has {count} questions for you}}", {
          count: Math.max(1, bot.pendingQuestionsCount),
        }),
      );
    case "working":
      return bot.activeThreadsCount > 1
        ? resolve(msg("Working in {count} threads", { count: bot.activeThreadsCount }))
        : resolve(msg("Working", { $context: "bot state" }));
    case "error":
      return resolve(msg("Stopped on an error", { $context: "bot state" }));
    case "idle":
      return bot.unreadCount > 0
        ? resolve(
            msg("{count, plural, one {{count} update} other {{count} updates}}", {
              count: bot.unreadCount,
            }),
          )
        : resolve(msg("Resting", { $context: "bot state, nothing to do" }));
  }
}
