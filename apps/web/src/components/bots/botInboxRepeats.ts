import type { BotInboxItem } from "@t3tools/contracts";

/**
 * How many times this run already answered the same approval. Codex asks again for every MCP
 * tool call, so an answered card is replaced by an identical one that would otherwise look dead.
 */
export function approvalRepeatCount(
  item: BotInboxItem,
  history: ReadonlyArray<BotInboxItem>,
): number {
  if (item.kind !== "permission_approval" || item.runId === null) return 0;
  return history.filter(
    (earlier) =>
      earlier.id !== item.id &&
      earlier.kind === "permission_approval" &&
      earlier.status === "resolved" &&
      earlier.threadId === item.threadId &&
      earlier.runId === item.runId &&
      earlier.title === item.title,
  ).length;
}
