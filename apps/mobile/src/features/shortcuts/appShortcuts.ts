import type { Action } from "expo-quick-actions";
import { msg } from "gt-react-native";
import type { NavigationState } from "@react-navigation/native";
import { EnvironmentId, ThreadId, type ScopedThreadRef } from "@t3tools/contracts";

import { m } from "../../i18n/messages";
import type { RecentThreadShortcut } from "../../persistence/imperative";

const MAX_RECENT_THREAD_SHORTCUTS = 3;

export const NEW_TASK_SHORTCUT_ID = "new-task";
export const NEW_TASK_SHORTCUT_HREF = "/new";
export const NEEDS_YOU_SHORTCUT_ID = "needs-you-inbox";
export const NEEDS_YOU_SHORTCUT_HREF = "/needs-you";
export const BOTS_HIVE_SHORTCUT_ID = "bots-hive";
export const BOTS_HIVE_SHORTCUT_HREF = "/bots";

const STATIC_SHORTCUT_HREFS = new Set<string>([
  NEW_TASK_SHORTCUT_HREF,
  NEEDS_YOU_SHORTCUT_HREF,
  BOTS_HIVE_SHORTCUT_HREF,
]);

const SHORTCUT_ICON = "shortcut_icon";

const THREAD_SHORTCUT_HREF_PATTERN = /^\/threads\/([^/?#]+)\/([^/?#]+)$/;

function isSafeThreadShortcutSegment(rawSegment: string): boolean {
  if (rawSegment === "." || rawSegment === "..") {
    return false;
  }
  let decoded: string;
  try {
    decoded = decodeURIComponent(rawSegment);
  } catch {
    return false;
  }
  if (decoded.length === 0 || decoded === "." || decoded === "..") {
    return false;
  }
  return !decoded.split(/[/\\]/u).some((part) => part === "." || part === "..");
}

function threadShortcutHref(thread: RecentThreadShortcut): string {
  return `/threads/${encodeURIComponent(thread.environmentId)}/${encodeURIComponent(thread.threadId)}`;
}

function firstRouteParam(value: string | string[] | undefined): string | null {
  if (Array.isArray(value)) {
    return value[0] ?? null;
  }

  return value ?? null;
}

/** Never throw: malformed deep-link or restored ids can fail schema constructors during root-stack render. */
export function activeThreadRef(state: NavigationState): ScopedThreadRef | null {
  const route = state.routes[state.index];
  if (route?.name !== "Thread") {
    return null;
  }

  try {
    const params = route.params as
      | {
          readonly environmentId?: string | string[];
          readonly threadId?: string | string[];
        }
      | undefined;
    const environmentId = firstRouteParam(params?.environmentId)?.trim();
    const threadId = firstRouteParam(params?.threadId)?.trim();
    if (!environmentId || !threadId) {
      return null;
    }

    return {
      environmentId: EnvironmentId.make(environmentId),
      threadId: ThreadId.make(threadId),
    };
  } catch {
    return null;
  }
}

function threadShortcutLabel(thread: RecentThreadShortcut): string {
  const title = thread.title.trim();
  return title.length > 0
    ? title
    : m(msg({ context: "fallback name for an untitled thread" })`Thread`);
}

/** Launcher shortcuts survive updates; allowlist destinations so malformed or stale paths cannot navigate. */
export function shortcutHref(action: Action): string | null {
  const href = action.params?.href;
  if (typeof href !== "string") {
    return null;
  }

  if (STATIC_SHORTCUT_HREFS.has(href)) {
    return href;
  }

  const match = THREAD_SHORTCUT_HREF_PATTERN.exec(href);
  if (!match) {
    return null;
  }

  const environmentSegment = match[1];
  const threadSegment = match[2];
  if (
    environmentSegment === undefined ||
    threadSegment === undefined ||
    !isSafeThreadShortcutSegment(environmentSegment) ||
    !isSafeThreadShortcutSegment(threadSegment)
  ) {
    return null;
  }

  return href;
}

export function withRecentThreadShortcut(
  current: ReadonlyArray<RecentThreadShortcut>,
  opened: RecentThreadShortcut,
): ReadonlyArray<RecentThreadShortcut> {
  const existing = current.find(
    (thread) =>
      thread.environmentId === opened.environmentId && thread.threadId === opened.threadId,
  );
  const title = opened.title.trim().length > 0 ? opened.title : (existing?.title ?? opened.title);
  if (current[0] === existing && existing !== undefined && existing.title === title) {
    return current;
  }

  return [
    { environmentId: opened.environmentId, threadId: opened.threadId, title },
    ...current.filter((thread) => thread !== existing),
  ].slice(0, MAX_RECENT_THREAD_SHORTCUTS);
}

export function buildStaticShortcutActions(): Action[] {
  return [
    {
      id: NEW_TASK_SHORTCUT_ID,
      title: m(msg("New task")),
      icon: SHORTCUT_ICON,
      params: { href: NEW_TASK_SHORTCUT_HREF },
    },
    {
      id: NEEDS_YOU_SHORTCUT_ID,
      title: m(msg({ context: "app quick action shortcut" })`Needs You Inbox`),
      icon: SHORTCUT_ICON,
      params: { href: NEEDS_YOU_SHORTCUT_HREF },
    },
    {
      id: BOTS_HIVE_SHORTCUT_ID,
      title: m(msg({ context: "app quick action shortcut" })`Bots Hive`),
      icon: SHORTCUT_ICON,
      params: { href: BOTS_HIVE_SHORTCUT_HREF },
    },
  ];
}

export function buildShortcutActions(recents: ReadonlyArray<RecentThreadShortcut>): Action[] {
  return [
    ...buildStaticShortcutActions(),
    ...recents.slice(0, MAX_RECENT_THREAD_SHORTCUTS).map((thread): Action => ({
      // URI-encoded hrefs avoid env/thread id collisions that plain hyphen joins allow.
      id: `thread:${threadShortcutHref(thread)}`,
      title: threadShortcutLabel(thread),
      icon: SHORTCUT_ICON,
      params: { href: threadShortcutHref(thread) },
    })),
  ];
}
