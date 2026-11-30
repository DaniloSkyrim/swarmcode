import { BotId, ThreadId } from "@t3tools/contracts";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";
import "~/index.css";

import type { ContextMenuItem, EnvironmentId, LocalApi } from "@t3tools/contracts";
import { useState } from "react";

import { render } from "../../../test/render";
import { BotThreadMoveMenu } from "./BotThreadMoveMenu";
import { useBotThreadContextMenu } from "./useBotThreadContextMenu";

const fixture = vi.hoisted(() => {
  const bot = (id: string, name: string, mainThreadId: string | null) => ({
    id,
    name,
    handle: name.toLowerCase(),
    rolePrompt: "Work.",
    identityHash: "a".repeat(64),
    avatar: { kind: "monogram", value: name.slice(0, 2).toUpperCase(), color: "blue" },
    preferredModelSelection: null,
    defaultRuntimeMode: null,
    assignedProjectIds: [],
    skillNames: [],
    connectedAppIds: [],
    browserProfileId: null,
    mainThreadId,
    memoryRoot: `/tmp/${name}`,
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
    archivedAt: null,
    activity: "idle",
    pendingApprovalsCount: 0,
    pendingQuestionsCount: 0,
    activeThreadsCount: 0,
    unreadCount: 0,
    identityDrift: false,
    environmentId: "environment:a",
  });
  return {
    bots: [
      bot("bot:ada", "Ada", "thread:ada-main"),
      bot("bot:worker", "Worker", null),
      { ...bot("bot:retired", "Retired", null), archivedAt: "2026-01-02T00:00:00.000Z" },
    ],
    moves: [] as unknown[],
  };
});

vi.mock("@effect/atom-react", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@effect/atom-react")>()),
  useAtomValue: () => fixture.bots,
}));
vi.mock("~/state/bots", () => ({
  botsListAtom: "bots-list",
  useMoveBotThread: () => async (environmentId: unknown, input: object) => {
    fixture.moves.push({ environmentId, ...input });
    return { _tag: "Success", value: {} };
  },
}));
vi.mock("~/state/environments", () => ({ usePrimaryEnvironmentId: () => "environment:a" }));
vi.mock("~/state/session", () => ({ readEnvironmentScope: () => true }));
vi.mock("~/components/ui/toast", async (importOriginal) => ({
  ...(await importOriginal<typeof import("~/components/ui/toast")>()),
  toastManager: { add: vi.fn() },
}));

it("moves a bot's thread to another active bot", async () => {
  await using _screen = await render(
    <BotThreadMoveMenu
      environmentId={"environment:a" as EnvironmentId}
      ownerBotId={BotId.make("bot:ada")}
      threadId={ThreadId.make("thread:work")}
    />,
  );

  await userEvent.click(page.getByRole("button", { name: "Thread actions" }));
  await expect.element(page.getByText("Move to bot")).toBeVisible();
  await expect.element(page.getByRole("menuitem", { name: /Retired/ })).not.toBeInTheDocument();
  await userEvent.click(page.getByRole("menuitem", { name: /Worker/ }));

  expect(fixture.moves).toEqual([
    { environmentId: "environment:a", threadId: "thread:work", toBotId: "bot:worker" },
  ]);
});

it("offers nothing for a bot's main thread", async () => {
  await using _screen = await render(
    <BotThreadMoveMenu
      environmentId={"environment:a" as EnvironmentId}
      ownerBotId={BotId.make("bot:ada")}
      threadId={ThreadId.make("thread:ada-main")}
    />,
  );

  await expect
    .element(page.getByRole("button", { name: "Thread actions" }))
    .not.toBeInTheDocument();
});

it("assigns a thread no bot manages from the menu", async () => {
  fixture.moves.length = 0;
  await using _screen = await render(
    <BotThreadMoveMenu
      environmentId={"environment:a" as EnvironmentId}
      ownerBotId={null}
      threadId={ThreadId.make("thread:user")}
    />,
  );

  await userEvent.click(page.getByRole("button", { name: "Thread actions" }));
  await expect.element(page.getByText("Assign to bot")).toBeVisible();
  await userEvent.click(page.getByRole("menuitem", { name: /Ada/ }));

  expect(fixture.moves).toEqual([
    { environmentId: "environment:a", threadId: "thread:user", toBotId: "bot:ada" },
  ]);
});

function ContextMenuProbe(props: { readonly pick: (items: readonly ContextMenuItem[]) => string }) {
  const withBotThreadMenu = useBotThreadContextMenu();
  const [result, setResult] = useState<string>("");
  const contextMenu = {
    show: async (items: readonly ContextMenuItem[]) => props.pick(items),
  } as unknown as LocalApi["contextMenu"];
  const open = async () => {
    const clicked = await withBotThreadMenu(contextMenu, {
      environmentId: "environment:a" as EnvironmentId,
      id: ThreadId.make("thread:user"),
    })([{ id: "rename", label: "Rename" }]);
    setResult(String(clicked));
  };
  return (
    <button onClick={() => void open()} type="button">
      {`result:${result}`}
    </button>
  );
}

it("adds Assign to bot to a thread's context menu and handles it there", async () => {
  fixture.moves.length = 0;
  const menus: string[][] = [];
  await using _screen = await render(
    <ContextMenuProbe
      pick={(items) => {
        menus.push(items.map((item) => item.label));
        return items.at(-1)!.children!.find((child) => child.label === "Worker")!.id;
      }}
    />,
  );

  await userEvent.click(page.getByRole("button", { name: "result:" }));
  await expect.element(page.getByRole("button", { name: "result:null" })).toBeVisible();
  expect(menus).toEqual([["Rename", "Assign to bot"]]);
  expect(fixture.moves).toEqual([
    { environmentId: "environment:a", threadId: "thread:user", toBotId: "bot:worker" },
  ]);
});

it("passes the menu's own choices through", async () => {
  await using _screen = await render(<ContextMenuProbe pick={() => "rename"} />);

  await userEvent.click(page.getByRole("button", { name: "result:" }));
  await expect.element(page.getByRole("button", { name: "result:rename" })).toBeVisible();
});
