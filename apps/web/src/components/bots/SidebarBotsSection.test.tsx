import type { BotId, BotWithLiveState, RunId, ThreadId } from "@t3tools/contracts";
import type { ThreadRunSummary } from "@t3tools/client-runtime/state/shell";
import { describe, expect, it } from "vite-plus/test";

import {
  filterOutBotOwnedSidebarThreads,
  groupSidebarBotThreads,
  sidebarThreadManagingBotId,
} from "../sidebar/SidebarBotModeTree";
import {
  nextSidebarBotsDisplayMode,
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

type SidebarThreadFixture = {
  readonly id: ThreadId;
  readonly managedByBotId?: BotId | null | undefined;
  readonly source?: { readonly managedByBotId?: BotId };
  readonly archivedAt: string | null;
  readonly latestUserMessageAt: string | null;
  readonly latestRun: ThreadRunSummary | null;
  readonly updatedAt: string;
};

function runSummary(overrides: Partial<ThreadRunSummary> = {}): ThreadRunSummary {
  return {
    runId: "run-1" as RunId,
    status: "completed",
    requestedAt: null,
    startedAt: null,
    completedAt: "2026-04-25T12:00:00.000Z",
    assistantMessageId: null,
    ...overrides,
  };
}

function thread(overrides: Partial<SidebarThreadFixture> = {}): SidebarThreadFixture {
  return {
    id: "thread-1" as ThreadId,
    managedByBotId: null,
    archivedAt: null,
    latestUserMessageAt: null,
    latestRun: null,
    updatedAt: "2026-04-25T12:00:00.000Z",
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

describe("nextSidebarBotsDisplayMode", () => {
  it("cycles avatars, expanded, collapsed, then back to avatars", () => {
    expect(nextSidebarBotsDisplayMode("avatars")).toBe("expanded");
    expect(nextSidebarBotsDisplayMode("expanded")).toBe("collapsed");
    expect(nextSidebarBotsDisplayMode("collapsed")).toBe("avatars");
  });
});

describe("sidebarThreadManagingBotId", () => {
  it("prefers the presented owner and falls back to the source shell", () => {
    const botId = "bot-owner" as BotId;
    expect(sidebarThreadManagingBotId(thread({ managedByBotId: botId }))).toBe(botId);
    expect(
      sidebarThreadManagingBotId(
        thread({ managedByBotId: undefined, source: { managedByBotId: botId } }),
      ),
    ).toBe(botId);
  });
});

describe("filterOutBotOwnedSidebarThreads", () => {
  it("keeps user threads while removing bot-managed and bot-main threads", () => {
    const owner = bot({
      id: "bot-owner" as BotId,
      mainThreadId: "thread-bot-main" as ThreadId,
    });
    const userThread = thread({ id: "thread-user" as ThreadId });
    const managedThread = thread({
      id: "thread-managed" as ThreadId,
      managedByBotId: owner.id,
    });
    const sourceManagedThread = thread({
      id: "thread-source-managed" as ThreadId,
      managedByBotId: undefined,
      source: { managedByBotId: owner.id },
    });
    const botMainThread = thread({
      id: "thread-bot-main" as ThreadId,
      managedByBotId: null,
    });

    expect(
      filterOutBotOwnedSidebarThreads(
        [userThread, managedThread, sourceManagedThread, botMainThread],
        [owner],
      ).map((entry) => entry.id),
    ).toEqual(["thread-user"]);
  });
});

describe("groupSidebarBotThreads", () => {
  it("groups non-archived managed threads under their owning bot, newest first", () => {
    const atlas = bot({
      id: "bot-atlas" as BotId,
      mainThreadId: "thread-atlas-main" as ThreadId,
    });
    const sentinel = bot({ id: "bot-sentinel" as BotId });
    const empty = bot({ id: "bot-empty" as BotId });
    const archivedBot = bot({
      id: "bot-archived" as BotId,
      archivedAt: "2026-04-25T01:00:00.000Z",
    });
    const atlasOlder = thread({
      id: "thread-atlas-older" as ThreadId,
      managedByBotId: atlas.id,
      latestRun: runSummary({
        runId: "run-older" as RunId,
        completedAt: "2026-04-25T10:00:00.000Z",
      }),
      updatedAt: "2026-04-25T10:00:00.000Z",
    });
    const atlasNewer = thread({
      id: "thread-atlas-newer" as ThreadId,
      managedByBotId: atlas.id,
      latestRun: runSummary({
        runId: "run-newer" as RunId,
        completedAt: "2026-04-25T11:00:00.000Z",
      }),
      updatedAt: "2026-04-25T09:00:00.000Z",
    });
    const sentinelChild = thread({
      id: "thread-sentinel-child" as ThreadId,
      managedByBotId: sentinel.id,
    });
    const atlasMain = thread({
      id: "thread-atlas-main" as ThreadId,
      managedByBotId: atlas.id,
    });
    const atlasArchivedChild = thread({
      id: "thread-atlas-archived" as ThreadId,
      managedByBotId: atlas.id,
      archivedAt: "2026-04-25T12:30:00.000Z",
    });
    const unowned = thread({ id: "thread-user" as ThreadId });

    const groups = groupSidebarBotThreads(
      [atlas, sentinel, empty, archivedBot],
      [atlasOlder, sentinelChild, atlasNewer, atlasMain, atlasArchivedChild, unowned],
    );

    expect(groups.map((group) => group.bot.id)).toEqual(["bot-atlas", "bot-sentinel", "bot-empty"]);
    expect(groups[0]?.threads.map((entry) => entry.id)).toEqual([
      "thread-atlas-newer",
      "thread-atlas-older",
    ]);
    expect(groups[1]?.threads.map((entry) => entry.id)).toEqual(["thread-sentinel-child"]);
    expect(groups[2]?.threads).toEqual([]);
  });

  it("uses source ownership when the presented shell has no direct owner field", () => {
    const owner = bot({ id: "bot-owner" as BotId });
    const child = thread({
      id: "thread-child" as ThreadId,
      managedByBotId: undefined,
      source: { managedByBotId: owner.id },
    });

    expect(groupSidebarBotThreads([owner], [child])[0]?.threads.map((entry) => entry.id)).toEqual([
      "thread-child",
    ]);
  });
});
