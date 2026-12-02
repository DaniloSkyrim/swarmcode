import appCss from "../../index.css?inline";
import type { EnvironmentServerConfig } from "@t3tools/client-runtime/connection";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";
import { type BotId, EnvironmentId, ProjectId, ThreadId } from "@t3tools/contracts";
import { expect, it, vi } from "vite-plus/test";
import { userEvent } from "vite-plus/test/browser";

import { render } from "../../../test/render";
import { useHandleNewThread } from "../../hooks/useHandleNewThread";
import { useThreadRouteTarget } from "../../hooks/useThreadRouteTarget";
import { readLocalApi } from "../../localApi";
import type { EnvironmentBot } from "../../state/bots";
import { useProjects, useQuietThreadShells, useServerConfigs } from "../../state/entities";
import { makeThreadFixture } from "../../test-fixtures";
import type { Project } from "../../types";
import Sidebar from "../Sidebar";
import { SidebarProvider } from "../ui/sidebar";

const ENVIRONMENT_ID = EnvironmentId.make("local");
const PROJECT_ID = ProjectId.make("project");
const BOT_ID = "bot-owner" as BotId;
const BOT_MODE_KEY = "r3code:sidebar-bot-mode-enabled";
const COLLAPSED_KEY = "r3code:sidebar-bot-mode-collapsed-groups";

const owner = vi.hoisted(
  () =>
    ({
      id: "bot-owner",
      name: "Repo Engineer",
      handle: "repo-engineer",
      avatar: { kind: "monogram", value: "RE", color: "info" },
      mainThreadId: "thread-bot-main",
      archivedAt: null,
      activity: "idle",
      pendingApprovalsCount: 0,
      pendingQuestionsCount: 0,
      environmentId: "local",
    }) as unknown as EnvironmentBot,
);

vi.mock(import("../../state/bots"), async (original) => {
  const { Atom } = await import("effect/reactivity");
  return {
    ...(await original()),
    botsListAtom: Atom.make([owner]),
    useBotsSupported: () => true,
    usePrimaryBotsSupported: () => true,
  };
});
vi.mock("../../state/entities", { spy: true });
vi.mock("../../hooks/useHandleNewThread", { spy: true });
vi.mock("../../hooks/useThreadRouteTarget", { spy: true });
vi.mock("../../localApi", { spy: true });
vi.mock("./SidebarChrome", () => ({
  SidebarChromeHeader: () => null,
  SidebarChromeFooter: () => null,
}));

const project: Project = {
  id: PROJECT_ID,
  environmentId: ENVIRONMENT_ID,
  title: "project",
  workspaceRoot: "/projects/project",
  repositoryIdentity: null,
  defaultModelSelection: null,
  createdAt: "2026-01-01T00:00:00.000Z",
  updatedAt: "2026-01-01T00:00:00.000Z",
  scripts: [],
};

function shell(
  id: string,
  minute: number,
  overrides: Partial<EnvironmentThreadShell> & { managedByBotId?: BotId } = {},
) {
  return {
    ...makeThreadFixture({
      environmentId: ENVIRONMENT_ID,
      id: ThreadId.make(id),
      projectId: PROJECT_ID,
      title: id,
      latestUserMessageAt: `2026-04-25T10:${String(minute).padStart(2, "0")}:00.000Z`,
    }),
    ...overrides,
  } as EnvironmentThreadShell;
}

const settledAt = "2026-04-25T09:00:00.000Z";
const botThreads = Array.from({ length: 10 }, (_, index) =>
  shell(`bot-thread-${index}`, index, { managedByBotId: BOT_ID }),
);
const threads = [
  ...botThreads,
  shell("bot-settled", 20, { managedByBotId: BOT_ID, settledOverride: "settled", settledAt }),
  // Upstream auto-settle (thread.auto-settle) dispatches thread.settle: the same flag, no click.
  shell("bot-auto-settled", 23, {
    managedByBotId: BOT_ID,
    settledOverride: "settled",
    settledAt: "2026-04-25T10:23:00.000Z",
  }),
  shell("thread-bot-main", 21),
  shell("user-thread", 22),
];

const contextMenu = vi.fn();

function seedSidebar(shells: readonly EnvironmentThreadShell[]) {
  localStorage.setItem(BOT_MODE_KEY, "true");
  localStorage.removeItem(COLLAPSED_KEY);
  contextMenu.mockReset().mockResolvedValue(null);
  vi.mocked(readLocalApi).mockReturnValue({ contextMenu: { show: contextMenu } } as never);
  vi.mocked(useProjects).mockReturnValue([project]);
  vi.mocked(useQuietThreadShells).mockReturnValue(shells);
  vi.mocked(useServerConfigs).mockReturnValue(
    new Map([
      [
        ENVIRONMENT_ID,
        {
          scratchWorkspaceRoot: null,
          shellThreadFamilies: false,
          environment: { capabilities: {} },
        } as unknown as EnvironmentServerConfig,
      ],
    ]),
  );
  vi.mocked(useThreadRouteTarget).mockReturnValue(null as never);
  vi.mocked(useHandleNewThread).mockReturnValue({
    activeDraftThread: null,
    activeThread: null,
    defaultProjectRef: { environmentId: ENVIRONMENT_ID, projectId: PROJECT_ID },
    defaultProjectFallbackReady: true,
    handleNewThread: vi.fn().mockResolvedValue(null),
    routeDraftId: null,
    routeThreadRef: null,
  });
}

async function renderSidebar(shells: readonly EnvironmentThreadShell[] = threads) {
  seedSidebar(shells);
  return render(
    <SidebarProvider>
      <Sidebar routeReveal={{ observedKey: null, pendingKey: null }} />
    </SidebarProvider>,
  );
}

function botRowTitles(container: HTMLElement): string[] {
  return Array.from(
    container.querySelectorAll<HTMLElement>(`[data-sidebar-parent="bot-group:${BOT_ID}"]`),
  ).flatMap((row) => (row.dataset.sidebarRow?.endsWith(":more") ? [] : [row.textContent ?? ""]));
}

it("previews a bot's newest active threads and leaves settled and auto-settled ones to the Settled shelf", async () => {
  await using screen = await renderSidebar();
  await expect.element(screen.getByText("Repo Engineer")).toBeInTheDocument();

  await vi.waitFor(() => expect(botRowTitles(screen.container)).toHaveLength(6));
  expect(botRowTitles(screen.container)[0]).toContain("bot-thread-9");
  expect(screen.getByText("bot-settled").query()).toBeNull();
  expect(screen.getByText("bot-auto-settled").query()).toBeNull();
  expect(screen.getByText("thread-bot-main").query()).toBeNull();
  await expect.element(screen.getByText("user-thread")).toBeInTheDocument();
  const shelf = screen.container.querySelector<HTMLElement>('[data-sidebar-row="shelf:settled"]');
  expect(shelf?.textContent).toBe("Settled2");

  await userEvent.click(screen.getByRole("button", { name: "Show 4 more", exact: true }));
  await vi.waitFor(() => expect(botRowTitles(screen.container)).toHaveLength(10));
  await userEvent.click(screen.getByRole("button", { name: "Show less", exact: true }));
  await vi.waitFor(() => expect(botRowTitles(screen.container)).toHaveLength(6));

  await userEvent.click(screen.getByRole("button", { name: "Collapse all bots" }));
  await vi.waitFor(() => expect(botRowTitles(screen.container)).toHaveLength(0));
  expect(screen.getByText("user-thread").query()).toBeNull();
  await userEvent.click(screen.getByRole("button", { name: "Expand all bots" }));
  await vi.waitFor(() => expect(botRowTitles(screen.container)).toHaveLength(6));
});

it("gives bot rows the list's own thread menu, with Settle and Un-settle", async () => {
  await using screen = await renderSidebar();
  await userEvent.click(screen.getByText("bot-thread-9"), { button: "right" });
  await vi.waitFor(() => expect(contextMenu).toHaveBeenCalledTimes(1));
  const ids = (call: unknown[] | undefined) =>
    (call![0] as ReadonlyArray<{ id: string }>).map((item) => item.id);
  expect(ids(contextMenu.mock.lastCall)).toContain("settle");

  const shelf = screen.container.querySelector<HTMLElement>('[data-sidebar-row="shelf:settled"]')!;
  if (shelf.getAttribute("aria-expanded") === "false") await userEvent.click(shelf);
  await userEvent.click(screen.getByText("bot-settled"), { button: "right" });
  await vi.waitFor(() => expect(contextMenu).toHaveBeenCalledTimes(2));
  expect(ids(contextMenu.mock.lastCall)).toContain("unsettle");
});

it("lists the subagents of a bot's main chat under the bot, which stands for that chat", async () => {
  const subagentOf = (parent: string) => ({
    parentThreadId: ThreadId.make(parent),
    relationshipToParent: "subagent" as const,
    rootThreadId: ThreadId.make(parent),
  });
  await using screen = await renderSidebar([
    shell("thread-bot-main", 21),
    shell("delegated-from-bot-chat", 30, {
      managedByBotId: BOT_ID,
      lineage: subagentOf("thread-bot-main"),
    }),
    shell("user-thread", 22),
    shell("user-thread-subagent", 31, { lineage: subagentOf("user-thread") }),
  ]);

  await vi.waitFor(() =>
    expect(botRowTitles(screen.container)).toEqual([
      expect.stringContaining("delegated-from-bot-chat"),
    ]),
  );
  await expect.element(screen.getByText("user-thread", { exact: true })).toBeInTheDocument();
  expect(screen.getByText("user-thread-subagent").query()).toBeNull();
});

it("never draws the bot count under the header's actions, even with a mouse-focused action", async () => {
  const style = document.createElement("style");
  style.textContent = appCss;
  document.head.append(style);
  try {
    await using screen = await renderSidebar();
    const header = screen.getByTestId("sidebar-bots-toggle");
    const botMode = screen.getByRole("button", { name: "Bot mode" });
    // Off, then on again: a mouse click leaves focus on the toggle without :focus-visible.
    await userEvent.click(botMode);
    await expect.element(header).toHaveTextContent("Bots1");
    await userEvent.click(botMode);
    await userEvent.click(botMode);
    await userEvent.unhover(header);
    expect(document.activeElement).toBe(botMode.element());
    const count = Array.from(header.element().querySelectorAll("span")).find(
      (span) => span.textContent === "1",
    )!;
    const actions = botMode.element().closest<HTMLElement>("[data-bots-header-actions]")!;
    expect(getComputedStyle(actions).opacity).toBe("1");
    expect(getComputedStyle(count).visibility).toBe("hidden");

    // Bot mode keeps one header row: no count, the actions shown, the chevron collapsing every bot.
    await userEvent.click(botMode);
    await expect.element(header).toHaveAccessibleName("Collapse all bots");
    expect(header.element().textContent).toBe("Bots");
    expect(screen.getByText("All threads").query()).toBeNull();
    expect(getComputedStyle(actions).opacity).toBe("1");
  } finally {
    style.remove();
  }
});
