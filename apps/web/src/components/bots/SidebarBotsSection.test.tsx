import type { BotId, BotWithLiveState } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import {
  sidebarBotDetailKind,
  summarizeSidebarBots,
  visibleSidebarBots,
} from "../sidebar/SidebarBotsSection";

function bot(overrides: Partial<BotWithLiveState>): BotWithLiveState {
  return {
    id: "bot-1" as BotId,
    name: "Repo Engineer",
    handle: "repo-engineer",
    rolePrompt: "Own repository work.",
    title: "Repository engineer",
    avatar: { kind: "monogram", value: "RE", color: "info" },
    identityHash: "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef",
    preferredModelSelection: null,
    defaultRuntimeMode: null,
    assignedProjectIds: [],
    skillNames: [],
    connectedAppIds: [],
    browserProfileId: null,
    mainThreadId: null,
    memoryRoot: "/tmp/bot-1",
    createdAt: "2026-04-25T00:00:00.000Z",
    updatedAt: "2026-04-25T00:00:00.000Z",
    archivedAt: null,
    activity: "idle",
    pendingApprovalsCount: 0,
    pendingQuestionsCount: 0,
    activeThreadsCount: 0,
    unreadCount: 0,
    identityDrift: false,
    ...overrides,
  };
}

describe("visibleSidebarBots", () => {
  it("removes archived bots", () => {
    const active = bot({ id: "bot-active" as BotId });
    const archived = bot({
      id: "bot-archived" as BotId,
      archivedAt: "2026-04-25T01:00:00.000Z",
    });
    expect(visibleSidebarBots([active, archived]).map((entry) => entry.id)).toEqual(["bot-active"]);
  });
});

describe("summarizeSidebarBots", () => {
  it("counts visible bots and attention requests", () => {
    const summary = summarizeSidebarBots([
      bot({
        id: "bot-a" as BotId,
        pendingApprovalsCount: 2,
        pendingQuestionsCount: 1,
      }),
      bot({ id: "bot-b" as BotId, pendingQuestionsCount: 3 }),
      bot({ id: "bot-c" as BotId, archivedAt: "2026-04-25T01:00:00.000Z" }),
    ]);
    expect(summary).toEqual({
      count: 2,
      pendingApprovalsCount: 2,
      pendingQuestionsCount: 4,
      attentionCount: 6,
      hasAttention: true,
    });
  });

  it("reports no attention when pending requests are zero", () => {
    expect(summarizeSidebarBots([bot({})]).hasAttention).toBe(false);
  });
});

describe("sidebarBotDetailKind", () => {
  it("uses activity status for non-idle bots", () => {
    expect(sidebarBotDetailKind(bot({ activity: "needs_approval" }))).toBe("needs_approval");
    expect(sidebarBotDetailKind(bot({ activity: "working" }))).toBe("working");
  });

  it("uses title for idle bots when present", () => {
    expect(sidebarBotDetailKind(bot({ activity: "idle" }))).toBe("title");
  });

  it("falls back to handle for idle bots without a title", () => {
    expect(sidebarBotDetailKind(bot({ activity: "idle", title: undefined }))).toBe("handle");
  });
});
