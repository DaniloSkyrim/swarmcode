import { describe, expect, it } from "vite-plus/test";

import type { RecentThreadShortcut } from "../../persistence/imperative";
import {
  BOTS_HIVE_SHORTCUT_HREF,
  BOTS_HIVE_SHORTCUT_ID,
  NEEDS_YOU_SHORTCUT_HREF,
  NEEDS_YOU_SHORTCUT_ID,
  buildShortcutActions,
  buildStaticShortcutActions,
  shortcutHref,
  withRecentThreadShortcut,
} from "./appShortcuts";

function thread(suffix: string, title = `Thread ${suffix}`): RecentThreadShortcut {
  return { environmentId: `env-${suffix}`, threadId: `thread-${suffix}`, title };
}

describe("withRecentThreadShortcut", () => {
  it("moves a reopened thread to the front without duplicating it", () => {
    const next = withRecentThreadShortcut([thread("a"), thread("b")], thread("b"));
    expect(next.map((entry) => entry.threadId)).toEqual(["thread-b", "thread-a"]);
  });
});

describe("shortcutHref", () => {
  it("accepts exactly the destinations shortcuts can produce", () => {
    expect(shortcutHref({ id: "x", title: "x", params: { href: "/new" } })).toBe("/new");
    expect(shortcutHref({ id: "x", title: "x", params: { href: "/needs-you" } })).toBe(
      "/needs-you",
    );
    expect(shortcutHref({ id: "x", title: "x", params: { href: "/bots" } })).toBe("/bots");
    expect(shortcutHref({ id: "x", title: "x", params: { href: "/threads/env-1/thread-2" } })).toBe(
      "/threads/env-1/thread-2",
    );
    expect(
      shortcutHref({ id: "x", title: "x", params: { href: "/threads/env%201/thread%2F2" } }),
    ).toBe("/threads/env%201/thread%2F2");
    expect(shortcutHref({ id: "x", title: "x", params: { href: "/settings" } })).toBeNull();
    expect(shortcutHref({ id: "x", title: "x", params: { href: "https://evil.test" } })).toBeNull();
  });
});

describe("buildShortcutActions", () => {
  it("includes New task, Needs You Inbox, Bots Hive, and recent threads", () => {
    const actions = buildShortcutActions([thread("a", "Alpha"), thread("b", "Beta")]);
    expect(actions.map((action) => ({ id: action.id, href: action.params?.href }))).toEqual([
      { id: "new-task", href: "/new" },
      { id: NEEDS_YOU_SHORTCUT_ID, href: NEEDS_YOU_SHORTCUT_HREF },
      { id: BOTS_HIVE_SHORTCUT_ID, href: BOTS_HIVE_SHORTCUT_HREF },
      { id: "thread:/threads/env-a/thread-a", href: "/threads/env-a/thread-a" },
      { id: "thread:/threads/env-b/thread-b", href: "/threads/env-b/thread-b" },
    ]);
    expect(buildStaticShortcutActions().map((action) => action.id)).toEqual([
      "new-task",
      NEEDS_YOU_SHORTCUT_ID,
      BOTS_HIVE_SHORTCUT_ID,
    ]);
  });
});
