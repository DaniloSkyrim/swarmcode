import "~/index.css";

import {
  EnvironmentId,
  ThreadId,
  type AgySwarmMember,
  type AgySwarmPost,
  type AgySwarmSnapshot,
  type ScopedThreadRef,
} from "@t3tools/contracts";
import { describe, expect, it, vi } from "vite-plus/test";
import { userEvent } from "vite-plus/test/browser";

import { render } from "../../../test/render";
import { SwarmBoard } from "./SwarmBoard";
import { SwarmGraph } from "./SwarmGraph";
import { SwarmMembers } from "./SwarmMembers";
import { SwarmTitleRenameInput } from "./SwarmPanel";
import { NO_POST_FILTER, type PostFilter } from "./swarmBoard.logic";

const threadRef: ScopedThreadRef = {
  environmentId: EnvironmentId.make("env-1"),
  threadId: ThreadId.make("thread-coordinator"),
};

function makeMember(name: string, overrides: Partial<AgySwarmMember> = {}): AgySwarmMember {
  return {
    name,
    threadId: ThreadId.make(`thread-${name}`),
    role: name === "coordinator" ? "coordinator" : "worker",
    addedBy: name === "coordinator" ? "user" : "coordinator",
    instanceId: null,
    model: "gemini-3.1-pro",
    workspace: "inherit",
    channels: ["main"],
    brief: null,
    createdAt: "2026-01-01T00:00:00.000Z",
    killedAt: null,
    lastReadSeq: 0,
    lastPostSeq: null,
    state: "working",
    activity: null,
    ...overrides,
  } as AgySwarmMember;
}

function makePost(seq: number, overrides: Partial<AgySwarmPost> = {}): AgySwarmPost {
  return {
    seq,
    from: "coordinator",
    text: "",
    mentions: [],
    channel: "main",
    kind: "post",
    createdAt: "2026-01-01T00:00:00.000Z",
    ...overrides,
  };
}

function makeSwarm(): AgySwarmSnapshot {
  const members: ReadonlyArray<AgySwarmMember> = [
    makeMember("coordinator", {
      state: "waiting",
      lastReadSeq: 1,
      lastPostSeq: 1,
      channels: ["main", "ui"],
    }),
    makeMember("alpha", {
      state: "needs-input",
      activity: "Waiting for schema decision",
      brief: "Own the SwarmBoard and SwarmGraph visual polish.",
      owns: ["apps/web/src/components/swarm/SwarmBoard.tsx"],
      workspace: "worktree",
      branch: "feat/swarm-tabs",
      channels: ["main", "ui"],
      lastReadSeq: 2,
      lastPostSeq: 2,
      metrics: {
        turns: 4,
        inputTokens: 42_000,
        outputTokens: 6_000,
        cachedInputTokens: 20_000,
        reasoningTokens: 1_500,
        totalTokens: 48_000,
        lastContextTokens: 160_000,
        maxContextTokens: 200_000,
      },
    }),
    makeMember("beta", {
      state: "working",
      activity: "Running browser suite",
      addedBy: "alpha",
      channels: ["main"],
      lastReadSeq: 3,
      lastPostSeq: 3,
    }),
  ];

  const posts: ReadonlyArray<AgySwarmPost> = [
    makePost(1, {
      from: "coordinator",
      mentions: ["alpha"],
      channel: "main",
      text: "@alpha Start redesigning the tabs.",
      createdAt: "2026-01-01T00:00:00.000Z",
    }),
    makePost(2, {
      from: "alpha",
      mentions: ["coordinator", "beta"],
      channel: "ui",
      text: "@coordinator @beta [done] Shipped channel ribbon referencing #1.",
      createdAt: "2026-01-01T00:01:00.000Z",
    }),
    makePost(3, {
      from: "beta",
      mentions: ["alpha"],
      channel: "main",
      text: "@alpha [blocked] Waiting on test fixture from #2.",
      createdAt: "2026-01-01T00:02:00.000Z",
    }),
  ];

  return {
    id: "swarm-tabs-1",
    kind: "swarm",
    title: "Swarm Tabs Polish",
    coordinatorThreadId: ThreadId.make("thread-coordinator"),
    createdAt: "2026-01-01T00:00:00.000Z",
    doneAt: null,
    plan: null,
    channels: [
      { name: "main", topic: "Core coordination", createdBy: "coordinator", archived: false },
      {
        name: "ui",
        topic: "Board & Graph visual craft",
        createdBy: "coordinator",
        archived: false,
      },
    ],
    members,
    posts,
    head: posts.length,
  } as unknown as AgySwarmSnapshot;
}

describe("SwarmTabs", () => {
  it("renders SwarmBoard channel ribbon, semantic badges, clickable mentions, and #seq citation jump", async () => {
    const swarm = makeSwarm();
    const onNavigateToMember = vi.fn();
    let currentFilter: PostFilter = NO_POST_FILTER;
    const onFilterChange = vi.fn((next: PostFilter) => {
      currentFilter = next;
    });

    await using screen = await render(
      <div className="flex h-[700px] w-[460px] flex-col bg-background text-foreground">
        <SwarmBoard
          swarm={swarm}
          threadRef={threadRef}
          filter={currentFilter}
          onFilterChange={onFilterChange}
          follow={true}
          onFollowChange={() => {}}
          onNavigateToMember={onNavigateToMember}
        />
      </div>,
    );

    const channelRibbon = screen.getByTestId("swarm-board-channels");
    await expect.element(channelRibbon).toBeVisible();
    await expect.element(channelRibbon.getByText("#ui")).toBeVisible();

    await expect.element(screen.getByText("Done")).toBeVisible();
    await expect.element(screen.getByText("Blocked")).toBeVisible();

    // Clicking an @mention pill navigates to that member.
    await userEvent.click(screen.getByRole("button", { name: "@beta" }).first());
    expect(onNavigateToMember).toHaveBeenCalledWith("beta");

    // Clicking a #1 citation jumps to and highlights post #1.
    await userEvent.click(screen.getByRole("button", { name: "#1" }).first());
    const post1 = screen.container.querySelector('[data-seq="1"]');
    expect(post1?.getAttribute("data-highlighted")).toBe("true");
  });

  it("renders SwarmMembers with priority grouping, context bar, and focused inspector", async () => {
    const swarm = makeSwarm();
    const onNavigateToBoardMember = vi.fn();
    const onNavigateToGraphMember = vi.fn();

    await using screen = await render(
      <div className="flex h-[700px] w-[460px] flex-col bg-background text-foreground">
        <SwarmMembers
          swarm={swarm}
          threadRef={threadRef}
          focusedMember="alpha"
          onNavigateToBoardMember={onNavigateToBoardMember}
          onNavigateToGraphMember={onNavigateToGraphMember}
        />
      </div>,
    );

    await expect.element(screen.getByTestId("member-context-bar-alpha")).toBeVisible();
    const inspector = screen.getByTestId("member-inspector-alpha");
    await expect.element(inspector).toBeVisible();
    await expect
      .element(inspector.getByText("Own the SwarmBoard and SwarmGraph visual polish."))
      .toBeVisible();
    await expect.element(inspector.getByText("Last read #2 (1 behind)")).toBeVisible();

    await userEvent.click(inspector.getByRole("button", { name: "Board" }));
    expect(onNavigateToBoardMember).toHaveBeenCalledWith("alpha");

    await userEvent.click(inspector.getByRole("button", { name: "Graph" }));
    expect(onNavigateToGraphMember).toHaveBeenCalledWith("alpha");
  });

  it("renders SwarmGraph with interactive node inspector and clickable replay caption bar", async () => {
    const swarm = makeSwarm();
    const onNavigateToMember = vi.fn();
    const onNavigateToBoardMember = vi.fn();
    const onNavigateToBoardSeq = vi.fn();

    await using screen = await render(
      <div className="flex h-[700px] w-[520px] flex-col bg-background text-foreground">
        <SwarmGraph
          swarm={swarm}
          onNavigateToMember={onNavigateToMember}
          onNavigateToBoardMember={onNavigateToBoardMember}
          onNavigateToBoardSeq={onNavigateToBoardSeq}
        />
      </div>,
    );

    // Click alpha node to open its inspector.
    await userEvent.click(screen.getByRole("button", { name: "Inspect @alpha in graph" }));
    const nodeInspector = screen.getByTestId("swarm-graph-node-inspector");
    await expect.element(nodeInspector).toBeVisible();
    await expect.element(nodeInspector.getByText("Waiting for schema decision")).toBeVisible();

    await userEvent.click(nodeInspector.getByRole("button", { name: "Inspect member" }));
    expect(onNavigateToMember).toHaveBeenCalledWith("alpha");

    await userEvent.click(nodeInspector.getByRole("button", { name: "Filter board" }));
    expect(onNavigateToBoardMember).toHaveBeenCalledWith("alpha");

    // Step back into replay mode and verify the Replay Post Caption bar with clickable #seq.
    await userEvent.click(screen.getByRole("button", { name: "Step back" }));
    const caption = screen.getByTestId("swarm-graph-replay-caption");
    await expect.element(caption).toBeVisible();
    await expect.element(caption.getByText("Shipped channel ribbon referencing #1.")).toBeVisible();

    await userEvent.click(caption.getByRole("button", { name: "#2" }));
    expect(onNavigateToBoardSeq).toHaveBeenCalledWith(2, "ui");
  });

  it("commits on Enter without double-committing on blur and cancels on Escape in SwarmTitleRenameInput", async () => {
    const onTitleChange = vi.fn();
    const onCommit = vi.fn(() => true);
    const onCancel = vi.fn();

    await using screen = await render(
      <div className="w-[320px] bg-background p-2 text-foreground">
        <SwarmTitleRenameInput
          title="Renamed Swarm"
          pending={false}
          onTitleChange={onTitleChange}
          onCommit={onCommit}
          onCancel={onCancel}
        />
      </div>,
    );

    const input = screen.getByRole("textbox", { name: "Swarm title" });
    await expect.element(input).toHaveValue("Renamed Swarm");
    await userEvent.keyboard("{Enter}");
    expect(onCommit).toHaveBeenCalledTimes(1);
    expect(onCancel).not.toHaveBeenCalled();

    // Separate mount for Escape cancel check.
    onCommit.mockClear();
    onCancel.mockClear();
    await using cancelScreen = await render(
      <div className="w-[320px] bg-background p-2 text-foreground">
        <SwarmTitleRenameInput
          title="Draft Title"
          pending={false}
          onTitleChange={onTitleChange}
          onCommit={onCommit}
          onCancel={onCancel}
        />
      </div>,
    );
    await expect.element(cancelScreen.getByRole("textbox", { name: "Swarm title" })).toBeVisible();
    await userEvent.keyboard("{Escape}");
    expect(onCancel).toHaveBeenCalledTimes(1);
    expect(onCommit).not.toHaveBeenCalled();
  });

  it("guards double-submit while in flight and allows retrying after a failed commit", async () => {
    const onTitleChange = vi.fn();
    const onCancel = vi.fn();
    let resolveFirst!: (committed: boolean) => void;
    const onCommit = vi
      .fn<() => Promise<boolean>>()
      .mockImplementationOnce(
        () =>
          new Promise<boolean>((resolve) => {
            resolveFirst = resolve;
          }),
      )
      .mockResolvedValueOnce(false)
      .mockResolvedValueOnce(true);

    await using screen = await render(
      <div className="w-[320px] bg-background p-2 text-foreground">
        <SwarmTitleRenameInput
          title="Retryable Swarm"
          pending={false}
          onTitleChange={onTitleChange}
          onCommit={onCommit}
          onCancel={onCancel}
        />
      </div>,
    );

    const input = screen.getByRole("textbox", { name: "Swarm title" });
    await expect.element(input).toHaveValue("Retryable Swarm");

    // Rapid double Enter / Save click while first commit is in flight must not double-submit.
    await userEvent.keyboard("{Enter}");
    await userEvent.keyboard("{Enter}");
    await userEvent.click(screen.getByRole("button", { name: "Save swarm title" }));
    expect(onCommit).toHaveBeenCalledTimes(1);

    // First commit fails -> settled flag resets so Save button can retry.
    resolveFirst(false);
    await Promise.resolve();
    await userEvent.click(screen.getByRole("button", { name: "Save swarm title" }));
    expect(onCommit).toHaveBeenCalledTimes(2);

    // Second commit also fails -> blur can still retry.
    await Promise.resolve();
    (input.element() as HTMLInputElement).focus();
    (input.element() as HTMLInputElement).blur();
    expect(onCommit).toHaveBeenCalledTimes(3);
  });
});
