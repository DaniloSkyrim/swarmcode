import { BotId, EnvironmentId, type BotWithLiveState } from "@t3tools/contracts";
import { describe, expect, it, vi } from "vite-plus/test";

import type { EnvironmentBot } from "~/state/bots";
import { buildCommandPaletteBotItems } from "./CommandPaletteBotItems";

const ENV_PRIMARY = EnvironmentId.make("env-primary");
const ENV_REMOTE = EnvironmentId.make("env-remote");

function makeBot(overrides: Partial<EnvironmentBot> = {}): EnvironmentBot {
  const base: BotWithLiveState = {
    id: BotId.make("bot-1"),
    name: "Ada",
    handle: "ada",
    rolePrompt: "Own repo work.",
    title: "Repo Engineer",
    avatar: { kind: "icon", value: "code", color: "info" },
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
  };
  return { ...base, environmentId: ENV_PRIMARY, ...overrides };
}

describe("buildCommandPaletteBotItems", () => {
  it("returns no items when bots are unsupported", () => {
    const items = buildCommandPaletteBotItems({
      supported: false,
      canCreate: false,
      bots: [makeBot()],
      environmentLabelById: new Map(),
      primaryEnvironmentId: ENV_PRIMARY,
      onOpenHive: vi.fn(async () => {}),
      onCreateBot: vi.fn(async () => {}),
      onOpenBot: vi.fn(async () => {}),
    });

    expect(items).toEqual([]);
  });

  it("builds Hive, Create, and active bot jump items with waiting bots first and archived omitted", async () => {
    const onOpenHive = vi.fn(async () => {});
    const onCreateBot = vi.fn(async () => {});
    const onOpenBot = vi.fn(async () => {});
    const idleBot = makeBot({ id: BotId.make("bot-idle"), name: "Idle Bee", handle: "idle-bee" });
    const waitingBot = makeBot({
      id: BotId.make("bot-wait"),
      name: "Guard Bee",
      handle: "guard-bee",
      environmentId: ENV_REMOTE,
      activity: "needs_approval",
      pendingApprovalsCount: 2,
      bee: { archetype: "guard", wingTint: "honey" },
    });
    const archivedBot = makeBot({
      id: BotId.make("bot-archived"),
      name: "Retired",
      handle: "retired",
      archivedAt: "2026-04-25T01:00:00.000Z",
    });

    const items = buildCommandPaletteBotItems({
      supported: true,
      canCreate: true,
      bots: [idleBot, archivedBot, waitingBot],
      environmentLabelById: new Map([
        [ENV_PRIMARY, "Local"],
        [ENV_REMOTE, "Linux Box"],
      ]),
      primaryEnvironmentId: ENV_PRIMARY,
      onOpenHive,
      onCreateBot,
      onOpenBot,
    });

    expect(items.map((item) => item.value)).toEqual([
      "action:bots-hive",
      "action:bots-create",
      `bot:${ENV_REMOTE}:bot-wait`,
      `bot:${ENV_PRIMARY}:bot-idle`,
    ]);

    const hiveItem = items[0]!;
    expect(hiveItem.title).toBe("Open Bots Hive");
    expect(hiveItem.titleTrailingContent).toBeDefined();

    const guardItem = items[2]!;
    expect(guardItem.title).toBe("Guard Bee");
    expect(guardItem.description).toContain("@guard-bee");
    expect(guardItem.description).toContain("Linux Box");
    expect(guardItem.searchTerms).toContain("@guard-bee");
    expect(guardItem.searchTerms).toContain("guard");
    expect(guardItem.titleTrailingContent).toBeDefined();

    await hiveItem.run();
    await items[1]!.run();
    await guardItem.run();

    expect(onOpenHive).toHaveBeenCalledTimes(1);
    expect(onCreateBot).toHaveBeenCalledTimes(1);
    expect(onOpenBot).toHaveBeenCalledWith(BotId.make("bot-wait"));
  });

  it("omits Create new bot when primary server does not support bots", () => {
    const items = buildCommandPaletteBotItems({
      supported: true,
      canCreate: false,
      bots: [makeBot({ environmentId: ENV_REMOTE })],
      environmentLabelById: new Map([[ENV_REMOTE, "Remote"]]),
      primaryEnvironmentId: ENV_PRIMARY,
      onOpenHive: vi.fn(async () => {}),
      onCreateBot: vi.fn(async () => {}),
      onOpenBot: vi.fn(async () => {}),
    });

    expect(items.map((item) => item.value)).toEqual([
      "action:bots-hive",
      `bot:${ENV_REMOTE}:bot-1`,
    ]);
  });
});
