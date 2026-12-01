import { BotId, EnvironmentId, type BotWithLiveState } from "@t3tools/contracts";
import type { ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vite-plus/test";

import type { EnvironmentBot } from "~/state/bots";
import { BotAvatarBadge } from "./BotAvatarBadge";
import { BotHiveCard } from "./BotHiveCard";
import {
  filterHiveBots,
  HATCH_BOT_CREATE_INPUT,
  sortHiveBots,
  summarizeHiveFleet,
  botHiveStatusLine,
} from "./botHive.logic";

vi.mock(import("gt-react"), async (importOriginal) => {
  const actual = await importOriginal();
  const resolve = (source: string, variables?: Record<string, unknown>) => {
    const decoded = actual.decodeOptions(source);
    const base = typeof decoded?.$_source === "string" ? decoded.$_source : source;
    const values = typeof decoded?.$_source === "string" ? decoded : (variables ?? {});
    return base.replace(/\{(\w+)\}/g, (match, key: string) =>
      key in values ? String(values[key]) : match,
    );
  };
  return {
    ...actual,
    T: (({ children }: { readonly children: ReactNode }) => children) as never,
    Var: (({ children }: { readonly children: ReactNode }) => children) as never,
    useGT: (() => resolve) as never,
    useLocale: (() => "en-US") as never,
    useMessages: (() => resolve) as never,
  };
});

const ENV_PRIMARY = EnvironmentId.make("env-primary");
const ENV_REMOTE = EnvironmentId.make("env-remote");

function makeBot(overrides: Partial<EnvironmentBot> = {}): EnvironmentBot {
  const base: BotWithLiveState = {
    id: BotId.make("bot-1"),
    name: "Repo Engineer",
    handle: "repo-engineer",
    rolePrompt: "Own repository work.",
    title: "Repository engineer",
    description: "Maintains builds and pull requests.",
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
  return {
    ...base,
    environmentId: ENV_PRIMARY,
    ...overrides,
  };
}

describe("botHive.logic", () => {
  it("sorts active bots by urgency (approval > input > error > working > unread > idle) and archived last", () => {
    const idle = makeBot({ id: BotId.make("idle"), name: "Idle", activity: "idle" });
    const working = makeBot({ id: BotId.make("working"), name: "Working", activity: "working" });
    const errored = makeBot({ id: BotId.make("error"), name: "Errored", activity: "error" });
    const question = makeBot({
      id: BotId.make("question"),
      name: "Question",
      activity: "needs_input",
      pendingQuestionsCount: 1,
    });
    const approval = makeBot({
      id: BotId.make("approval"),
      name: "Approval",
      activity: "needs_approval",
      pendingApprovalsCount: 2,
    });
    const unread = makeBot({ id: BotId.make("unread"), name: "Unread", unreadCount: 3 });
    const archived = makeBot({
      id: BotId.make("archived"),
      name: "Archived",
      archivedAt: "2026-04-25T02:00:00.000Z",
    });

    const sorted = sortHiveBots([idle, archived, unread, working, errored, question, approval]);
    expect(sorted.map((entry) => entry.id)).toEqual([
      "approval",
      "question",
      "error",
      "working",
      "unread",
      "idle",
      "archived",
    ]);
  });

  it("filters bots by query across name, handle, role, archetype, and environment", () => {
    const hatch = makeBot({
      id: BotId.make("hatch"),
      name: "Hatch",
      handle: "hatch",
      template: "hatch",
      environmentId: ENV_PRIMARY,
    });
    const scout = makeBot({
      id: BotId.make("scout"),
      name: "QA Explorer",
      handle: "qa-explorer",
      bee: { archetype: "scout", wingTint: "ice" },
      environmentId: ENV_REMOTE,
    });

    expect(filterHiveBots([hatch, scout], { query: "@qa-explorer" }).map((b) => b.id)).toEqual([
      "scout",
    ]);
    expect(filterHiveBots([hatch, scout], { query: "alchemist" }).map((b) => b.id)).toEqual([
      "hatch",
    ]);
    expect(
      filterHiveBots([hatch, scout], { query: "", environmentId: ENV_REMOTE }).map((b) => b.id),
    ).toEqual(["scout"]);
  });

  it("summarizes fleet counts and detects Hatch presence", () => {
    const summary = summarizeHiveFleet([
      makeBot({ id: BotId.make("hatch"), template: "hatch", activity: "working" }),
      makeBot({
        id: BotId.make("guard"),
        activity: "needs_approval",
        pendingApprovalsCount: 2,
      }),
      makeBot({
        id: BotId.make("old"),
        archivedAt: "2026-04-24T00:00:00.000Z",
      }),
    ]);

    expect(summary).toEqual({
      active: 2,
      working: 1,
      waiting: 1,
      attentionRequests: 2,
      hasHatch: true,
    });
    expect(HATCH_BOT_CREATE_INPUT).toEqual({ template: "hatch", name: "Hatch" });
  });

  it("produces concise status lines for active and archived states", () => {
    expect(botHiveStatusLine(makeBot({ archivedAt: "2026-04-25T00:00:00.000Z" }))).toBe("Archived");
    expect(botHiveStatusLine(makeBot({ activity: "working", activeThreadsCount: 1 }))).toBe(
      "Working",
    );
    expect(botHiveStatusLine(makeBot({ activity: "working", activeThreadsCount: 3 }))).toBe(
      "Working in 3 threads",
    );
    expect(botHiveStatusLine(makeBot({ activity: "error" }))).toBe("Stopped on an error");
    expect(botHiveStatusLine(makeBot({ activity: "idle", unreadCount: 0 }))).toBe("Resting");
  });
});

describe("BotAvatarBadge", () => {
  it("renders a zero-Remotion micro BotBeeAvatar preserving size classes and accessibility props", () => {
    const html = renderToStaticMarkup(
      <BotAvatarBadge
        avatar={{ kind: "icon", value: "shield-check", color: "error" }}
        bot={{ handle: "sentinel", bee: { archetype: "guard", wingTint: "honey" } }}
        size="lg"
        decorative={false}
        label="Sentinel bee"
      />,
    );

    expect(html).toContain('data-bee-art="true"');
    expect(html).toContain('data-bee-archetype="guard"');
    expect(html).toContain('role="img"');
    expect(html).toContain('aria-label="Sentinel bee"');
    expect(html).toContain("size-10");
    expect(html).not.toContain("data-bee-player");
  });

  it("supports custom className overrides for inline mention chips", () => {
    const html = renderToStaticMarkup(
      <BotAvatarBadge
        avatar={{ kind: "monogram", value: "AD", color: "info" }}
        size="sm"
        className="size-[1em]"
      />,
    );

    expect(html).toContain('data-bee-art="true"');
    expect(html).toContain("size-[1em]");
  });
});

describe("BotHiveCard", () => {
  it("renders active card with resting card-tier bee, archetype/model pills, and chat/manage/archive actions", () => {
    const bot = makeBot({
      name: "Ada",
      handle: "ada",
      bee: { archetype: "worker", wingTint: "ice" },
      defaultRuntimeMode: "auto-accept-edits",
      connectedAppIds: ["github", "linear"],
      identityDrift: true,
    });
    const html = renderToStaticMarkup(
      <BotHiveCard
        bot={bot}
        modelLabel="Claude · Sonnet"
        onOpenChat={vi.fn()}
        onArchive={vi.fn()}
      />,
    );

    expect(html).toContain("Ada");
    expect(html).toContain("@ada");
    expect(html).toContain('data-bee-card-resting="true"');
    expect(html).toContain('data-bee-archetype="worker"');
    expect(html).toContain("Worker");
    expect(html).toContain("Claude · Sonnet");
    expect(html).toContain("Auto-accept edits");
    expect(html).toContain("Identity drift");
    expect(html).toContain("Open chat");
    expect(html).toContain("Manage");
    expect(html).toContain('data-testid="bot-hive-archive-button"');
    expect(html).not.toContain('data-testid="bot-hive-restore-button"');
  });

  it("renders archived card with Restore and Delete controls to close the archived one-way door", () => {
    const bot = makeBot({
      name: "Old Scout",
      handle: "old-scout",
      archivedAt: "2026-04-25T04:00:00.000Z",
    });
    const html = renderToStaticMarkup(
      <BotHiveCard
        bot={bot}
        modelLabel={null}
        archived
        onOpenChat={vi.fn()}
        onRestore={vi.fn()}
        onRequestDelete={vi.fn()}
      />,
    );

    expect(html).toContain('data-bot-archived="true"');
    expect(html).toContain("Old Scout");
    expect(html).toContain("Archived");
    expect(html).toContain('data-testid="bot-hive-restore-button"');
    expect(html).toContain("Restore");
    expect(html).toContain('data-testid="bot-hive-delete-button"');
    expect(html).toContain("Delete");
    expect(html).not.toContain('data-testid="bot-hive-open-chat-button"');
  });
});
