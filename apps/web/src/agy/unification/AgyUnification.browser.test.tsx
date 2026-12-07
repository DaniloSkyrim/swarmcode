import "~/index.css";

import {
  BotId,
  EnvironmentId,
  ProjectId,
  ProviderDriverKind,
  ProviderInstanceId,
  ThreadId,
  type AgyBotEscalateToSwarmInput,
  type AgyBotEscalateToSwarmResult,
  type AgySwarmApplyLearningsInput,
  type AgySwarmApplyLearningsResult,
  type AgySwarmConsolidationProposal,
  type AgySwarmDistillLearningsInput,
  type AgySwarmDistillLearningsResult,
  type AgySwarmMember,
  type AgySwarmSnapshot,
  type ScopedThreadRef,
  type ServerProvider,
} from "@t3tools/contracts";
import * as Cause from "effect/Cause";
import { AsyncResult, Atom } from "effect/reactivity";
import { describe, expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import { SwarmAddWorkerDialog } from "~/components/swarm/SwarmAddWorkerDialog";
import { SwarmMembers } from "~/components/swarm/SwarmMembers";
import { SwarmOverview } from "~/components/swarm/SwarmOverview";
import type { EnvironmentBot } from "~/state/bots";
import { render } from "../../../test/render";
import { AgyConsolidationModal } from "./AgyConsolidationModal";
import { AgyEscalateToSwarmDialog } from "./AgyEscalateToSwarmDialog";
import { findActiveUnarchivedBot, sanitizeSwarmMemberName } from "./unificationDialogStore";

const ENV_ID = EnvironmentId.make("env-unify");
const PROJECT_ID = ProjectId.make("proj-unify");
const SOURCE_BOT_ID = BotId.make("bot-atlas");
const RECRUIT_BOT_ID = BotId.make("bot-scout");
const REVIEWER_BOT_ID = BotId.make("bot-sentinel");
const SOURCE_THREAD_ID = ThreadId.make("thread-bot-main");
const COORD_THREAD_ID = ThreadId.make("thread-swarm-coord");
const THREAD_REF: ScopedThreadRef = {
  environmentId: ENV_ID,
  threadId: COORD_THREAD_ID,
};

const { harness, mockSwarmEnv } = vi.hoisted(() => {
  const allowAtom = { _isMockAllowAtom: true };
  const makeTaggedCommand = (name: string) => ({
    label: name,
    permissionAtom: () => allowAtom,
  });
  return {
    mockSwarmEnv: {
      post: makeTaggedCommand("post"),
      kill: makeTaggedCommand("kill"),
      retry: makeTaggedCommand("retry"),
      add: makeTaggedCommand("add"),
      renameSwarm: makeTaggedCommand("renameSwarm"),
      loadPosts: makeTaggedCommand("loadPosts"),
      snapshot: makeTaggedCommand("snapshot"),
      setModel: makeTaggedCommand("setModel"),
      pause: makeTaggedCommand("pause"),
      resume: makeTaggedCommand("resume"),
      redirect: makeTaggedCommand("redirect"),
      land: makeTaggedCommand("land"),
      landBatch: makeTaggedCommand("landBatch"),
      worktreePreview: makeTaggedCommand("worktreePreview"),
      worktreeDiff: makeTaggedCommand("worktreeDiff"),
      mutateDag: makeTaggedCommand("mutateDag"),
      updateBudgets: makeTaggedCommand("updateBudgets"),
      channel: makeTaggedCommand("channel"),
      distillLearnings: makeTaggedCommand("distillLearnings"),
      applyLearnings: makeTaggedCommand("applyLearnings"),
    },
    harness: {
      navigateCalls: [] as Array<unknown>,
      openSwarmSurfaceCalls: [] as Array<ScopedThreadRef>,
      escalateAllowed: true,
      escalateCalls: [] as Array<AgyBotEscalateToSwarmInput>,
      escalateError: null as string | null,
      distillAllowed: true,
      applyAllowed: true,
      distillCalls: [] as Array<AgySwarmDistillLearningsInput>,
      applyCalls: [] as Array<AgySwarmApplyLearningsInput>,
      addWorkerCalls: [] as Array<unknown>,
      bots: [] as Array<EnvironmentBot>,
      proposal: null as AgySwarmConsolidationProposal | null,
    },
  };
});

const ALLOW_ATOM = Atom.make(true);
for (const entry of Object.values(mockSwarmEnv)) {
  entry.permissionAtom = () => ALLOW_ATOM as unknown as { _isMockAllowAtom: boolean };
}

const TEST_PROVIDERS: ReadonlyArray<ServerProvider> = [
  {
    instanceId: ProviderInstanceId.make("codex-default"),
    driver: ProviderDriverKind.make("codex"),
    displayName: "Codex",
    enabled: true,
    installed: true,
    version: "1.0.0",
    status: "ready",
    auth: { status: "authenticated" },
    checkedAt: "2026-01-01T00:00:00.000Z",
    models: [
      {
        slug: "gpt-5.4",
        name: "GPT-5.4",
        isCustom: false,
        isDefault: true,
        capabilities: null,
      },
    ],
    slashCommands: [],
    skills: [],
  },
];

vi.mock("@tanstack/react-router", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@tanstack/react-router")>();
  return {
    ...actual,
    useNavigate: () => (opts: unknown) => {
      harness.navigateCalls.push(opts);
      return Promise.resolve();
    },
  };
});

vi.mock("~/components/swarm/openSwarmSurface", () => ({
  openSwarmSurface: (ref: ScopedThreadRef) => {
    harness.openSwarmSurfaceCalls.push(ref);
  },
}));

vi.mock("~/state/agyBotsV2", () => ({
  useEscalateAgyBotToSwarm: () => ({
    allowed: harness.escalateAllowed,
    run: async (input: AgyBotEscalateToSwarmInput) => {
      harness.escalateCalls.push(input);
      if (harness.escalateError !== null) {
        return AsyncResult.failure(Cause.fail(new Error(harness.escalateError)));
      }
      const result: AgyBotEscalateToSwarmResult = {
        swarmId: "swarm-escalated-1",
        coordinatorThreadId: COORD_THREAD_ID,
        title: input.title ?? "Escalated Swarm",
        strategy: input.strategy ?? "coordinator_specialists",
        kind: input.kind ?? "swarm",
        recruitedMembers: (input.recruitBotIds ?? []).map((_, index) => `bot-${index + 1}`),
        inheritedMemoryCount: input.inheritMemory === false ? 0 : 4,
        inheritedMessageCount: input.inheritRecentMessages ?? 12,
      };
      return AsyncResult.success(result);
    },
  }),
}));

vi.mock("~/state/agySwarm", () => ({
  agySwarmEnvironment: mockSwarmEnv,
  useDistillSwarmLearnings: () => ({
    allowed: harness.distillAllowed,
    run: async (input: AgySwarmDistillLearningsInput) => {
      harness.distillCalls.push(input);
      const proposal = harness.proposal ?? makeProposal();
      const result: AgySwarmDistillLearningsResult = {
        proposal: input.forceRegenerate ? { ...proposal, id: `${proposal.id}-regen` } : proposal,
        needsYouItemId: null,
        reused: !input.forceRegenerate,
      };
      return AsyncResult.success(result);
    },
  }),
  useApplySwarmLearnings: () => ({
    allowed: harness.applyAllowed,
    run: async (input: AgySwarmApplyLearningsInput) => {
      harness.applyCalls.push(input);
      const baseProposal = harness.proposal ?? makeProposal();
      if (input.dismiss === true) {
        const result: AgySwarmApplyLearningsResult = {
          proposal: { ...baseProposal, status: "dismissed" },
          appliedMemoriesCount: 0,
          appliedPlaybooksCount: 0,
          updatedBotIds: [],
        };
        return AsyncResult.success(result);
      }
      let memories = 0;
      let playbooks = 0;
      const updatedBotIds: BotId[] = [];
      for (const target of input.targets ?? []) {
        const mCount = target.memories.filter((entry) => entry.selected).length;
        const pCount = target.playbooks.filter((entry) => entry.selected).length;
        memories += mCount;
        playbooks += pCount;
        if (mCount > 0 || pCount > 0) updatedBotIds.push(target.botId);
      }
      const result: AgySwarmApplyLearningsResult = {
        proposal: { ...baseProposal, status: "applied" },
        appliedMemoriesCount: memories,
        appliedPlaybooksCount: playbooks,
        updatedBotIds,
      };
      return AsyncResult.success(result);
    },
  }),
}));

vi.mock("~/state/bots", async (importOriginal) => {
  const actual = await importOriginal<typeof import("~/state/bots")>();
  const { Atom: ReactivityAtom } = await import("effect/reactivity");
  return {
    ...actual,
    botsListAtom: ReactivityAtom.make(() => harness.bots),
    refreshBotManageLists: () => {},
  };
});

vi.mock("~/state/use-orchestration-command", () => ({
  useOrchestrationCommand:
    (command: { readonly label?: string }) => async (payload: { readonly input?: unknown }) => {
      if (command.label === "add") {
        harness.addWorkerCalls.push(payload.input);
        return AsyncResult.success({ message: "Recruited worker." });
      }
      return AsyncResult.success({ message: "ok" });
    },
}));

vi.mock("~/state/entities", async (importOriginal) => {
  const actual = await importOriginal<typeof import("~/state/entities")>();
  return {
    ...actual,
    useQuietThreadShell: () => null,
  };
});

vi.mock("~/state/environments", async (importOriginal) => {
  const actual = await importOriginal<typeof import("~/state/environments")>();
  return {
    ...actual,
    useEnvironmentProviders: () => new Map([[ENV_ID, TEST_PROVIDERS]]),
  };
});

vi.mock("~/hooks/useSettings", async (importOriginal) => {
  const actual = await importOriginal<typeof import("~/hooks/useSettings")>();
  return {
    ...actual,
    useEnvironmentSettings: () => ({}),
  };
});

vi.mock("~/state/session", async (importOriginal) => {
  const actual = await importOriginal<typeof import("~/state/session")>();
  return {
    ...actual,
    useEnvironmentScope: () => true,
  };
});

function makeBot(id: BotId, name: string, handle: string, title: string): EnvironmentBot {
  return {
    id,
    environmentId: ENV_ID,
    name,
    handle,
    title,
    avatar: { kind: "emoji", value: "🐝", color: "accent" },
    bee: { archetype: "scout", wingTint: "honey" },
    mainThreadId: ThreadId.make(`thread-${handle}`),
    preferredModelSelection: {
      provider: "codex",
      instanceId: ProviderInstanceId.make("codex-default"),
      model: "gpt-5.4",
    },
    archivedAt: null,
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
    connectedAppIds: [],
    liveState: {
      status: "idle",
      unreadCount: 0,
      pendingApprovals: 0,
      pendingQuestions: 0,
    },
  } as unknown as EnvironmentBot;
}

function makeMember(name: string, overrides: Partial<AgySwarmMember> = {}): AgySwarmMember {
  return {
    name,
    threadId: ThreadId.make(`thread-${name}`),
    role: name === "coordinator" ? "coordinator" : "worker",
    addedBy: "coordinator",
    instanceId: null,
    workspace: "inherit",
    channels: ["main"],
    brief: "Own the target module cleanly.",
    createdAt: "2026-01-01T00:00:00.000Z",
    state: "working",
    lastReadSeq: 0,
    lastPostSeq: null,
    killedAt: null,
    activity: null,
    model: "gpt-5.4",
    ...overrides,
  } as AgySwarmMember;
}

function makeSnapshot(overrides: Partial<AgySwarmSnapshot> = {}): AgySwarmSnapshot {
  return {
    id: "swarm-unify-1",
    kind: "swarm",
    title: "Release Hardening Swarm",
    coordinatorThreadId: COORD_THREAD_ID,
    createdAt: "2026-01-01T00:00:00.000Z",
    doneAt: null,
    plan: null,
    channels: [{ name: "main", topic: "", createdBy: "coordinator", archived: false }],
    members: [
      makeMember("coordinator", { state: "waiting" }),
      makeMember("scout-bee", {
        botId: RECRUIT_BOT_ID,
        botName: "Scout",
        botHandle: "scout",
        botBeePersonality: { archetype: "scout", wingTint: "honey" },
        readOnly: true,
        state: "working",
      }),
    ],
    posts: [],
    head: 0,
    ...overrides,
  } as unknown as AgySwarmSnapshot;
}

function makeProposal(): AgySwarmConsolidationProposal {
  return {
    id: "prop-unify-1",
    swarmId: "swarm-unify-1",
    swarmTitle: "Release Hardening Swarm",
    status: "pending",
    generatedAt: "2026-01-01T00:00:00.000Z",
    appliedAt: null,
    targets: [
      {
        botId: RECRUIT_BOT_ID,
        botName: "Scout",
        proposedMemories: [
          {
            tempId: "mem-1",
            category: "learned_fact",
            title: "Use sequential checks on Windows",
            content: "Run test, typecheck, and lint sequentially on Windows worktrees.",
            pinned: false,
            tags: ["windows", "ci"],
            selected: true,
          },
          {
            tempId: "mem-2",
            category: "operational_history",
            title: "Discardable noisy observation",
            content: "Temporary debug line that should not be saved.",
            pinned: false,
            tags: ["debug"],
            selected: true,
          },
        ],
        proposedPlaybooks: [
          {
            tempId: "pb-1",
            slug: "windows-verify-flow",
            title: "Windows Verification Checklist",
            description: "Sequential browser test and lint recipe",
            content: "1. Run vp test run\n2. Run typecheck\n3. Run vp lint",
            selected: true,
          },
        ],
        artifactPaths: ["apps/web/src/agy/unification/AgyConsolidationModal.tsx"],
      },
    ],
  };
}

function resetHarness() {
  harness.navigateCalls = [];
  harness.openSwarmSurfaceCalls = [];
  harness.escalateAllowed = true;
  harness.escalateCalls = [];
  harness.escalateError = null;
  harness.distillAllowed = true;
  harness.applyAllowed = true;
  harness.distillCalls = [];
  harness.applyCalls = [];
  harness.addWorkerCalls = [];
  harness.proposal = makeProposal();
  harness.bots = [
    makeBot(SOURCE_BOT_ID, "Atlas", "atlas", "Lead release coordinator"),
    makeBot(RECRUIT_BOT_ID, "Scout", "scout", "Fast codebase researcher"),
    makeBot(REVIEWER_BOT_ID, "Sentinel", "sentinel", "Security and test reviewer"),
  ];
}

describe("AgyEscalateToSwarmDialog", () => {
  it("submits customized escalation config, opens swarm surface, and navigates to coordinator", async () => {
    resetHarness();
    const onOpenChange = vi.fn();
    const onEscalated = vi.fn();

    await using screen = await render(
      <AgyEscalateToSwarmDialog
        open
        onOpenChange={onOpenChange}
        environmentId={ENV_ID}
        botId={SOURCE_BOT_ID}
        botName="Atlas"
        sourceThreadId={SOURCE_THREAD_ID}
        projectId={PROJECT_ID}
        onEscalated={onEscalated}
      />,
    );

    await expect.element(screen.getByTestId("agy-escalate-to-swarm-dialog")).toBeVisible();
    await userEvent.fill(
      screen.getByLabelText("Swarm goal"),
      "Audit and ship Milestone 5 unification UI",
    );
    await userEvent.fill(screen.getByLabelText("Custom swarm title (optional)"), "M5 Web Unify");
    await userEvent.click(screen.getByTestId("escalate-strategy-fanout_fanin"));
    await userEvent.click(screen.getByText("Scout"));
    await userEvent.click(screen.getByTestId("escalate-submit-button"));

    await expect.poll(() => harness.escalateCalls.length).toBe(1);
    expect(harness.escalateCalls[0]).toMatchObject({
      botId: SOURCE_BOT_ID,
      sourceThreadId: SOURCE_THREAD_ID,
      projectId: PROJECT_ID,
      goal: "Audit and ship Milestone 5 unification UI",
      title: "M5 Web Unify",
      strategy: "fanout_fanin",
      inheritMemory: true,
      inheritRecentMessages: 12,
      recruitBotIds: [RECRUIT_BOT_ID],
    });
    expect(harness.openSwarmSurfaceCalls).toEqual([THREAD_REF]);
    expect(harness.navigateCalls).toContainEqual({
      to: "/$environmentId/$threadId",
      params: { environmentId: ENV_ID, threadId: COORD_THREAD_ID },
    });
    expect(onEscalated).toHaveBeenCalledTimes(1);
    expect(onOpenChange).toHaveBeenCalledWith(false);
  });

  it("shows permission warning and disables submission when escalation is not permitted", async () => {
    resetHarness();
    harness.escalateAllowed = false;

    await using screen = await render(
      <AgyEscalateToSwarmDialog
        open
        onOpenChange={vi.fn()}
        environmentId={ENV_ID}
        botId={SOURCE_BOT_ID}
        botName="Atlas"
        sourceThreadId={SOURCE_THREAD_ID}
      />,
    );

    await expect.element(screen.getByText("Permission required")).toBeVisible();
    await expect.element(screen.getByTestId("escalate-submit-button")).toBeDisabled();
  });
});

describe("SwarmAddWorkerDialog Recruit Persistent Bot tab", () => {
  it("lists environment bots, pre-fills sanitized member name, and submits with botId", async () => {
    resetHarness();
    const swarm = makeSnapshot();
    const onOpenChange = vi.fn();

    await using screen = await render(
      <SwarmAddWorkerDialog
        open
        onOpenChange={onOpenChange}
        swarm={swarm}
        threadRef={THREAD_REF}
      />,
    );

    await userEvent.click(screen.getByTestId("add-worker-tab-bot"));
    await expect.element(screen.getByTestId("add-worker-bot-picker")).toBeVisible();
    await expect.element(screen.getByText("In swarm")).toBeVisible();

    await userEvent.click(screen.getByTestId(`recruit-bot-option-${REVIEWER_BOT_ID}`));
    await expect.element(screen.getByLabelText("Swarm member name")).toHaveValue("sentinel");

    await userEvent.click(screen.getByRole("button", { name: "Read-only" }));
    await userEvent.fill(screen.getByLabelText("Owns paths (optional)"), "apps/web/src/agy");
    await userEvent.fill(
      screen.getByLabelText("Brief"),
      "Audit the unification components for regressions.",
    );
    await userEvent.click(screen.getByTestId("add-worker-submit-button"));

    await expect.poll(() => harness.addWorkerCalls.length).toBe(1);
    expect(harness.addWorkerCalls[0]).toMatchObject({
      threadId: COORD_THREAD_ID,
      name: "sentinel",
      botId: REVIEWER_BOT_ID,
      readOnly: true,
      workspace: "inherit",
      owns: ["apps/web/src/agy"],
      brief: "Audit the unification components for regressions.",
    });
    expect(onOpenChange).toHaveBeenCalledWith(false);
  });
});

describe("SwarmMembers recruited persistent bot visuals", () => {
  it("renders Bot identity badge, bee visual, read-only badge, and navigates to bot workspace", async () => {
    resetHarness();
    const swarm = makeSnapshot();

    await using screen = await render(
      <div className="flex h-[680px] w-[480px] flex-col bg-background text-foreground">
        <SwarmMembers swarm={swarm} threadRef={THREAD_REF} />
      </div>,
    );

    await expect.element(screen.getByTestId("member-bot-bee-scout-bee")).toBeVisible();
    await expect
      .element(screen.getByTestId("member-bot-badge-scout-bee"))
      .toHaveTextContent("@scout");
    await expect.element(screen.getByText("Read-only")).toBeVisible();

    await userEvent.click(screen.getByTestId("member-open-bot-scout-bee"));
    expect(harness.navigateCalls).toContainEqual({
      to: "/bots/$botId",
      params: { botId: RECRUIT_BOT_ID },
    });
  });
});

describe("AgyConsolidationModal and SwarmOverview banner", () => {
  it("distills proposal, allows inline editing and selection filtering, and applies selected items", async () => {
    resetHarness();
    const onOpenChange = vi.fn();
    const onApplied = vi.fn();

    await using screen = await render(
      <AgyConsolidationModal
        open
        onOpenChange={onOpenChange}
        environmentId={ENV_ID}
        threadId={COORD_THREAD_ID}
        swarmTitle="Release Hardening Swarm"
        proposalId="prop-unify-1"
        onApplied={onApplied}
      />,
    );

    await expect.element(screen.getByTestId("consolidation-targets")).toBeVisible();
    expect(harness.distillCalls).toHaveLength(1);
    expect(harness.distillCalls[0]).toMatchObject({
      threadId: COORD_THREAD_ID,
      proposalId: "prop-unify-1",
    });

    const mem1Card = page.getByTestId("consolidation-memory-mem-1");
    await userEvent.fill(
      mem1Card.getByLabelText("Memory title"),
      "Always run sequential checks on Windows",
    );
    await userEvent.click(mem1Card.getByRole("switch"));

    const mem2Card = page.getByTestId("consolidation-memory-mem-2");
    await userEvent.click(mem2Card.getByRole("checkbox"));

    await expect
      .element(screen.getByTestId("consolidation-apply-button"))
      .toHaveTextContent("Apply Selected (2)");

    await userEvent.click(screen.getByTestId("consolidation-apply-button"));

    await expect.poll(() => harness.applyCalls.length).toBe(1);
    const applyPayload = harness.applyCalls[0];
    expect(applyPayload?.proposalId).toBe("prop-unify-1");
    const target = applyPayload?.targets?.[0];
    expect(target?.botId).toBe(RECRUIT_BOT_ID);
    expect(target?.memories[0]).toMatchObject({
      tempId: "mem-1",
      title: "Always run sequential checks on Windows",
      pinned: true,
      selected: true,
    });
    expect(target?.memories[1]).toMatchObject({
      tempId: "mem-2",
      selected: false,
    });
    expect(onApplied).toHaveBeenCalledTimes(1);
    expect(onOpenChange).toHaveBeenCalledWith(false);
  });

  it("supports Re-distill with forceRegenerate and Dismiss action", async () => {
    resetHarness();
    const onOpenChange = vi.fn();

    await using screen = await render(
      <AgyConsolidationModal
        open
        onOpenChange={onOpenChange}
        environmentId={ENV_ID}
        threadId={COORD_THREAD_ID}
        swarmTitle="Release Hardening Swarm"
      />,
    );

    await expect.element(screen.getByTestId("consolidation-targets")).toBeVisible();
    await userEvent.click(screen.getByTestId("consolidation-redistill-button"));

    await expect.poll(() => harness.distillCalls.length).toBe(2);
    expect(harness.distillCalls[1]).toMatchObject({
      threadId: COORD_THREAD_ID,
      forceRegenerate: true,
    });

    await userEvent.click(screen.getByTestId("consolidation-dismiss-button"));
    await expect.poll(() => harness.applyCalls.length).toBe(1);
    expect(harness.applyCalls[0]).toMatchObject({
      threadId: COORD_THREAD_ID,
      proposalId: "prop-unify-1-regen",
      dismiss: true,
    });
    expect(onOpenChange).toHaveBeenCalledWith(false);
  });

  it("shows Consolidate Learnings banner in SwarmOverview and opens modal on click", async () => {
    resetHarness();
    const swarm = makeSnapshot({
      doneAt: "2026-01-01T01:00:00.000Z",
      pendingConsolidationId: "prop-unify-1",
    });

    await using screen = await render(
      <div className="flex h-[760px] w-[480px] flex-col bg-background text-foreground">
        <SwarmOverview
          swarm={swarm}
          threadRef={THREAD_REF}
          onOpenMember={vi.fn()}
          onFilterBoardByMember={vi.fn()}
        />
      </div>,
    );

    await expect.element(screen.getByTestId("swarm-consolidate-learnings-banner")).toBeVisible();
    await userEvent.click(screen.getByTestId("swarm-consolidate-learnings-button"));
    await expect.element(screen.getByTestId("agy-consolidation-modal")).toBeVisible();
  });
});

describe("unification member-name parity and archived-bot filtering", () => {
  it("avoids all reserved member names and never returns a colliding base on suffix exhaustion", () => {
    expect(sanitizeSwarmMemberName("coordinator")).toBe("bot-coordinator");
    expect(sanitizeSwarmMemberName("all")).toBe("bot-all");
    expect(sanitizeSwarmMemberName("user")).toBe("bot-user");
    expect(sanitizeSwarmMemberName("coordinator-qa")).toBe("bot-coordinator-qa");

    const taken = new Set<string>(["scout"]);
    for (let suffix = 2; suffix <= 105; suffix += 1) {
      taken.add(`scout-${suffix}`);
    }
    const candidate = sanitizeSwarmMemberName("scout", taken);
    expect(taken.has(candidate)).toBe(false);
    expect(candidate.length).toBeLessThanOrEqual(24);
  });

  it("excludes archived bots from shortcut and command-palette escalation resolution", () => {
    const activeBot = {
      id: SOURCE_BOT_ID,
      environmentId: ENV_ID,
      mainThreadId: SOURCE_THREAD_ID,
      archivedAt: null,
    };
    const archivedBot = {
      id: RECRUIT_BOT_ID,
      environmentId: ENV_ID,
      mainThreadId: COORD_THREAD_ID,
      archivedAt: "2026-01-01T00:00:00.000Z",
    };
    const bots = [activeBot, archivedBot];

    expect(
      findActiveUnarchivedBot(bots, { botId: RECRUIT_BOT_ID, activeThreadRef: null }),
    ).toBeNull();
    expect(
      findActiveUnarchivedBot(bots, {
        activeThreadRef: { environmentId: ENV_ID, threadId: COORD_THREAD_ID },
      }),
    ).toBeNull();
    expect(findActiveUnarchivedBot(bots, { botId: SOURCE_BOT_ID, activeThreadRef: null })).toBe(
      activeBot,
    );
    expect(
      findActiveUnarchivedBot(bots, {
        activeThreadRef: { environmentId: ENV_ID, threadId: SOURCE_THREAD_ID },
      }),
    ).toBe(activeBot);
  });
});
