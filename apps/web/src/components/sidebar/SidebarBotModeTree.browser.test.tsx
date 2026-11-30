import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";
import {
  type BotId,
  type BotWithLiveState,
  EnvironmentId,
  ProjectId,
  ThreadId,
} from "@t3tools/contracts";
import { expect, it, vi } from "vite-plus/test";
import { userEvent } from "vite-plus/test/browser";

import { render } from "../../../test/render";
import { makeThreadFixture } from "../../test-fixtures";
import { SidebarProvider } from "../ui/sidebar";
import { SidebarBotModeTree } from "./SidebarBotModeTree";

const OWNER_ID = "bot-owner" as BotId;

const owner = {
  id: OWNER_ID,
  name: "Repo Engineer",
  handle: "repo-engineer",
  avatar: { kind: "monogram", value: "RE", color: "info" },
  mainThreadId: ThreadId.make("thread-bot-main"),
  archivedAt: null,
  activity: "idle",
  pendingApprovalsCount: 0,
  pendingQuestionsCount: 0,
  environmentId: EnvironmentId.make("local"),
} as BotWithLiveState & { readonly environmentId: EnvironmentId };

function shell(id: string, minute: number, managedByBotId: BotId | null = null) {
  const timestamp = `2026-04-25T10:${String(minute).padStart(2, "0")}:00.000Z`;
  return {
    ...makeThreadFixture({
      environmentId: EnvironmentId.make("local"),
      id: ThreadId.make(id),
      projectId: ProjectId.make("project"),
      title: id,
      latestUserMessageAt: timestamp,
    }),
    managedByBotId,
  } as EnvironmentThreadShell;
}

it("lists threads no bot owns under Other threads, paged and collapsible", async () => {
  localStorage.removeItem("r3code:sidebar-bot-mode-other-collapsed");
  const userThreads = Array.from({ length: 12 }, (_, index) => shell(`user-${index}`, index));
  const threads = [
    ...userThreads,
    shell("bot-child", 30, OWNER_ID),
    shell("thread-bot-main", 31),
    { ...shell("user-archived", 32), archivedAt: "2026-04-25T11:00:00.000Z" },
  ] as EnvironmentThreadShell[];
  const onOpenThread = vi.fn();
  await using screen = await render(
    <SidebarProvider>
      <SidebarBotModeTree
        state={{ bots: [owner], treeShown: true, exitBotMode: vi.fn() }}
        threads={threads}
        activeThreadKey={null}
        projectByKey={new Map()}
        projectDisplayNameByKey={new Map()}
        onOpenThread={onOpenThread}
      />
    </SidebarProvider>,
  );

  const other = screen.getByTestId("sidebar-bot-mode-other-group");
  const otherRows = other.getByTestId("sidebar-bot-thread-row");
  await expect.element(other.getByText("Other threads")).toBeInTheDocument();
  expect(otherRows.elements().map((row) => row.textContent)).toEqual(
    Array.from({ length: 10 }, (_, index) => expect.stringContaining(`user-${11 - index}`)),
  );
  expect(other.getByText("bot-child").query()).toBeNull();
  expect(screen.getByText("thread-bot-main").query()).toBeNull();
  expect(screen.getByText("user-archived").query()).toBeNull();
  await expect.element(screen.getByText("bot-child")).toBeInTheDocument();

  await userEvent.click(other.getByTestId("sidebar-bot-mode-other-more"));
  await vi.waitFor(() => expect(otherRows.elements()).toHaveLength(12));
  expect(other.getByTestId("sidebar-bot-mode-other-more").query()).toBeNull();

  await userEvent.click(otherRows.nth(0));
  expect(onOpenThread).toHaveBeenCalledWith(userThreads[11]);

  await userEvent.click(other.getByRole("button", { name: /Other threads/ }));
  await vi.waitFor(() => expect(otherRows.elements()).toHaveLength(0));
  expect(localStorage.getItem("r3code:sidebar-bot-mode-other-collapsed")).toBe("true");
});
