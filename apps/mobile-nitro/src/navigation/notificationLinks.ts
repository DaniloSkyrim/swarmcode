import { type AppLink, parseAppLink } from "./appLinks.ts";

function isAllowedNotificationDeepLink(deepLink: string): boolean {
  if (deepLink.includes("#")) return false;
  const queryIndex = deepLink.indexOf("?");
  if (queryIndex === -1) return true;
  const path = deepLink.slice(0, queryIndex);
  if (path !== "/needs-you" && !path.startsWith("/needs-you/")) return false;
  const params = new URLSearchParams(deepLink.slice(queryIndex + 1));
  for (const key of params.keys()) {
    if (key !== "tab") return false;
  }
  return true;
}

/**
 * The thread a tapped notification opens, from the relay's `{ environmentId, threadId, deepLink }`
 * body (apps/mobile's extractAgentNotificationDeepLink). Only thread links are followed.
 */
export function notificationLinkFromBody(body: string): AppLink | null {
  let data: unknown;
  try {
    data = JSON.parse(body);
  } catch {
    return null;
  }
  if (typeof data !== "object" || data === null) return null;
  const { deepLink, environmentId, threadId } = data as Readonly<Record<string, unknown>>;
  if (typeof deepLink === "string" && isAllowedNotificationDeepLink(deepLink)) {
    const link = parseAppLink(deepLink);
    if (
      link !== null &&
      (link.kind === "thread" ||
        link.kind === "thread-swarm" ||
        link.kind === "bots" ||
        link.kind === "bot" ||
        link.kind === "needs-you" ||
        link.kind === "spaces")
    ) {
      return link;
    }
  }
  if (
    typeof environmentId === "string" &&
    environmentId.length > 0 &&
    typeof threadId === "string" &&
    threadId.length > 0
  ) {
    return { kind: "thread", environmentId, threadId };
  }
  return null;
}
