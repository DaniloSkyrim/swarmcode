import type { ScopedNeedsYouItem } from "@t3tools/client-runtime/agy/selectors";
import {
  BotId,
  EnvironmentId,
  PreviewTabId,
  ProjectId,
  SpaceId,
  ThreadId,
  type AgyBotExecutionRecord,
  type AgyBotRunControlInput,
  type AgyBotTrigger,
  type AgyBotTriggerRunNowInput,
  type AgyBotTriggerUpsertInput,
  type AgyNeedsYouItemActionInput,
  type AgyNeedsYouResolveInput,
  type AgyNeedsYouSnoozeInput,
  type AgyPlaybookRollbackInput,
  type AgyPlaybookVersion,
  type AgySpace,
  type AgySpaceArtifact,
  type AgySpaceUpsertInput,
  type AgySpaceWriteArtifactInput,
  type AgyWorkflowReplayInput,
  type AgyWorkflowStep,
  type AgyWorkflowUpdateStepsInput,
} from "@t3tools/contracts";
import { AsyncResult } from "effect/reactivity";
import { describe, expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";
import "~/index.css";

import { render } from "../../../test/render";
import { AgyNeedsYouInboxView } from "../needs-you";
import { AgySpacesView } from "../spaces";
import {
  AgyBotRunControlBar,
  AgyPlaybookVersionsDrawer,
  AgyTriggersAndAuditPanel,
  AgyWorkflowStepsEditor,
} from "./index";

const ENV_PRIMARY = EnvironmentId.make("env:primary");
const BOT_ID = BotId.make("bot:engineer");
const PROJECT_ID = ProjectId.make("proj:app");
const SPACE_ID = SpaceId.make("space:release");
const THREAD_ID = ThreadId.make("thread:run-1");
const PREVIEW_TAB_ID = PreviewTabId.make("tab:auth-1");
const NOW = "2026-04-01T12:00:00.000Z";

const SAMPLE_NEEDS_YOU_ITEMS: readonly ScopedNeedsYouItem[] = [
  {
    environmentId: ENV_PRIMARY,
    id: "ny-approval-1",
    kind: "approval",
    source: "bot",
    priority: "high",
    status: "open",
    botId: BOT_ID,
    swarmId: null,
    memberName: null,
    threadId: THREAD_ID,
    providerSessionId: null,
    requestId: "req-1",
    title: "Approve git push to release branch",
    summary: "Engineer bot wants to push 3 verified commits.",
    detail: "git push origin release/v2",
    authHandoff: null,
    questionOptions: [],
    deliverableRef: null,
    quickActions: [],
    createdAt: NOW,
    updatedAt: NOW,
    snoozedUntil: null,
    expiresAt: null,
  },
  {
    environmentId: ENV_PRIMARY,
    id: "ny-question-1",
    kind: "question",
    source: "swarm",
    priority: "normal",
    status: "open",
    botId: null,
    swarmId: "swarm-1",
    memberName: "reviewer-1",
    threadId: THREAD_ID,
    providerSessionId: null,
    requestId: "req-2",
    title: "Select rollout strategy",
    summary: "Should we enable the flag for 10% or 100%?",
    detail: null,
    authHandoff: null,
    questionOptions: [
      { id: "opt-canary", label: "Canary 10%" },
      { id: "opt-full", label: "Full 100%" },
    ],
    deliverableRef: null,
    quickActions: [],
    createdAt: NOW,
    updatedAt: NOW,
    snoozedUntil: null,
    expiresAt: null,
  },
  {
    environmentId: ENV_PRIMARY,
    id: "ny-auth-1",
    kind: "auth_handoff",
    source: "bot",
    priority: "critical",
    status: "open",
    botId: BOT_ID,
    swarmId: null,
    memberName: null,
    threadId: THREAD_ID,
    providerSessionId: null,
    requestId: null,
    title: "Complete GitHub 2FA",
    summary: "Waiting for 2FA verification to publish release.",
    detail: null,
    authHandoff: {
      handoffId: "handoff-1",
      reason: "2fa",
      url: "https://github.com/sessions/two-factor",
      previewTabId: PREVIEW_TAB_ID,
      browserProfileId: null,
      instructions: "Enter your authenticator code in the browser stream, then resume.",
    },
    questionOptions: [],
    deliverableRef: null,
    quickActions: [],
    createdAt: NOW,
    updatedAt: NOW,
    snoozedUntil: null,
    expiresAt: "2026-04-01T13:00:00.000Z",
  },
  {
    environmentId: ENV_PRIMARY,
    id: "ny-snoozed-1",
    kind: "deliverable_review",
    source: "bot",
    priority: "normal",
    status: "snoozed",
    botId: BOT_ID,
    swarmId: null,
    memberName: null,
    threadId: THREAD_ID,
    providerSessionId: null,
    requestId: null,
    title: "Snoozed changelog review",
    summary: "Draft changelog ready for sign-off.",
    detail: null,
    authHandoff: null,
    questionOptions: [],
    deliverableRef: null,
    quickActions: [],
    createdAt: NOW,
    updatedAt: NOW,
    snoozedUntil: "2026-04-01T14:00:00.000Z",
    expiresAt: null,
  },
  {
    environmentId: ENV_PRIMARY,
    id: "ny-history-1",
    kind: "failure_alert",
    source: "bot",
    priority: "high",
    status: "dismissed",
    botId: BOT_ID,
    swarmId: null,
    memberName: null,
    threadId: THREAD_ID,
    providerSessionId: null,
    requestId: null,
    title: "Previous flaky CI run",
    summary: "Resolved earlier.",
    detail: null,
    authHandoff: null,
    questionOptions: [],
    deliverableRef: null,
    quickActions: [],
    createdAt: NOW,
    updatedAt: NOW,
    snoozedUntil: null,
    expiresAt: null,
  },
];

const SAMPLE_SPACE: AgySpace = {
  id: SPACE_ID,
  name: "Release Room",
  description: "Shared release coordination space",
  icon: "🚀",
  projectIds: [PROJECT_ID],
  memberBotIds: [],
  sharedContext: "# Release Checklist\nRun smoke tests.",
  artifactCount: 1,
  createdAt: NOW,
  updatedAt: NOW,
  archivedAt: null,
};

const SAMPLE_ARTIFACT: AgySpaceArtifact = {
  id: "art-1",
  spaceId: SPACE_ID,
  relativePath: "notes/release.md",
  title: "Release Notes",
  mimeType: "text/markdown",
  sizeBytes: 128,
  sha256: "a".repeat(64),
  createdByBotId: BOT_ID,
  createdBySwarmId: null,
  updatedAt: NOW,
};

const SAMPLE_WORKFLOW_STEPS: readonly AgyWorkflowStep[] = [
  {
    stepId: "step-1",
    enabled: true,
    label: "Open dashboard",
    action: "navigate",
    url: "https://app.example.com/dashboard",
    timestamp: NOW,
    waitAfterMs: 250,
  },
  {
    stepId: "step-2",
    enabled: true,
    label: "Enter search term",
    action: "input",
    url: "https://app.example.com/dashboard",
    timestamp: NOW,
    dataTestId: "search-box",
    placeholder: "Search...",
    parameterName: "query",
    value: "{{query}}",
    sensitiveRedacted: false,
    waitAfterMs: 100,
  },
];

const SAMPLE_PLAYBOOK_VERSIONS: readonly AgyPlaybookVersion[] = [
  {
    id: "pbv-2",
    botId: BOT_ID,
    playbookSlug: "release-flow",
    version: 2,
    title: "Release Flow",
    description: "Automated release checklist",
    content: "1. Build\n2. Verify staging\n3. Publish",
    steps: [...SAMPLE_WORKFLOW_STEPS],
    changeNote: "Added staging verification",
    createdBy: "user",
    createdAt: NOW,
  },
  {
    id: "pbv-1",
    botId: BOT_ID,
    playbookSlug: "release-flow",
    version: 1,
    title: "Release Flow",
    description: "Initial version",
    content: "1. Build\n2. Publish",
    steps: null,
    changeNote: "Initial draft",
    createdBy: "bot",
    createdAt: NOW,
  },
];

const SAMPLE_TRIGGERS: readonly AgyBotTrigger[] = [
  {
    id: "trig-1",
    botId: BOT_ID,
    name: "Morning Triage",
    enabled: true,
    kind: "cron",
    prompt: "Summarize open PRs and CI failures.",
    playbookSlug: null,
    config: {
      kind: "cron",
      expression: "0 9 * * 1-5",
      timezone: "UTC",
      misfire: "skip",
    },
    lastTriggeredAt: NOW,
    nextRunAt: "2026-04-02T09:00:00.000Z",
    runCount: 4,
    lastStatus: "completed",
    lastError: null,
    updatedAt: NOW,
  },
];

const SAMPLE_AUDIT_RECORDS: readonly AgyBotExecutionRecord[] = [
  {
    id: "exec-1",
    botId: BOT_ID,
    threadId: THREAD_ID,
    runId: "run-1",
    triggerKind: "cron",
    triggerLabel: "Morning Triage",
    triggerId: "trig-1",
    status: "completed",
    modelUsed: "claude-sonnet-4-6",
    failoverEvents: [
      {
        from: "gpt-5.4",
        to: "claude-sonnet-4-6",
        reason: "rate_limit",
        at: NOW,
      },
    ],
    toolsInvoked: [{ name: "github.list_prs", count: 3, errorCount: 0 }],
    tokensIn: 1200,
    tokensOut: 450,
    cachedTokens: 300,
    estimatedCostUsd: 0.0125,
    durationMs: 4200,
    summary: "Reviewed 3 pull requests with zero blockers.",
    error: null,
    startedAt: NOW,
    finishedAt: NOW,
  },
];

const mocks = {
  needsYouItems: SAMPLE_NEEDS_YOU_ITEMS,
  resolveRun: vi.fn<(input: AgyNeedsYouResolveInput) => Promise<unknown>>(),
  snoozeRun: vi.fn<(input: AgyNeedsYouSnoozeInput) => Promise<unknown>>(),
  unsnoozeRun: vi.fn<(input: AgyNeedsYouItemActionInput) => Promise<unknown>>(),
  dismissRun: vi.fn<(input: AgyNeedsYouItemActionInput) => Promise<unknown>>(),
  reopenRun: vi.fn<(input: AgyNeedsYouItemActionInput) => Promise<unknown>>(),
  upsertSpaceRun: vi.fn<(input: AgySpaceUpsertInput) => Promise<unknown>>(),
  deleteSpaceRun: vi.fn(),
  writeArtifactRun: vi.fn<(input: AgySpaceWriteArtifactInput) => Promise<unknown>>(),
  deleteArtifactRun: vi.fn(),
  saveVersionRun: vi.fn(),
  rollbackRun: vi.fn<(input: AgyPlaybookRollbackInput) => Promise<unknown>>(),
  upsertTriggerRun: vi.fn<(input: AgyBotTriggerUpsertInput) => Promise<unknown>>(),
  deleteTriggerRun: vi.fn(),
  runTriggerNowRun: vi.fn<(input: AgyBotTriggerRunNowInput) => Promise<unknown>>(),
  updateStepsRun: vi.fn<(input: AgyWorkflowUpdateStepsInput) => Promise<unknown>>(),
  replayWorkflowRun: vi.fn<(input: AgyWorkflowReplayInput) => Promise<unknown>>(),
  runControlRun: vi.fn<(input: AgyBotRunControlInput) => Promise<unknown>>(),
  navigate: vi.fn(async () => undefined),
};

vi.mock("@tanstack/react-router", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@tanstack/react-router")>();
  return {
    ...actual,
    useNavigate: () => mocks.navigate,
  };
});

vi.mock("~/browser/ServerBrowserSurface", () => ({
  ServerBrowserSurface: (props: { tabId: string }) => (
    <div data-testid="mock-server-browser-surface">Live Stream: {props.tabId}</div>
  ),
}));

vi.mock("~/state/environments", () => ({
  useEnvironments: () => ({
    environments: [{ environmentId: ENV_PRIMARY, label: "Primary Local" }],
  }),
  usePrimaryEnvironmentId: () => ENV_PRIMARY,
}));

vi.mock("~/state/entities", () => ({
  useProjects: () => [
    {
      id: PROJECT_ID,
      environmentId: ENV_PRIMARY,
      title: "t3code",
      workspaceRoot: "/repo/t3code",
    },
  ],
}));

vi.mock("~/state/bots", async () => {
  const { Atom } = await import("effect/reactivity");
  const mockBotsAtom = Atom.make([
    {
      id: "bot:engineer",
      environmentId: "env:primary",
      handle: "engineer",
      name: "Engineer Bee",
      avatar: { kind: "monogram" as const, value: "EB", color: "accent" },
      archivedAt: null,
    },
  ]);
  return {
    botsListAtom: mockBotsAtom,
  };
});

vi.mock("~/state/agyNeedsYou", () => ({
  useAgyNeedsYouAcross: () => ({
    items: mocks.needsYouItems,
    openCount: 3,
    criticalCount: 1,
  }),
  useAgyNeedsYouCounts: () => ({
    open: 3,
    critical: 1,
    high: 1,
    snoozed: 1,
    history: 1,
    approvals: 1,
    questions: 1,
    authHandoffs: 1,
    failures: 0,
    deliverables: 0,
    byBot: {},
    bySwarm: {},
  }),
  useResolveAgyNeedsYou: () => ({ allowed: true, run: mocks.resolveRun }),
  useSnoozeAgyNeedsYou: () => ({ allowed: true, run: mocks.snoozeRun }),
  useUnsnoozeAgyNeedsYou: () => ({ allowed: true, run: mocks.unsnoozeRun }),
  useDismissAgyNeedsYou: () => ({ allowed: true, run: mocks.dismissRun }),
  useReopenAgyNeedsYou: () => ({ allowed: true, run: mocks.reopenRun }),
  setAgyNeedsYouDrawerOpen: vi.fn(),
  toggleAgyNeedsYouDrawer: vi.fn(),
  useAgyNeedsYouDrawerOpen: () => false,
}));

vi.mock("~/state/agyBotsV2", () => ({
  useAgyBotsV2Available: () => true,
  useAgyBotsV2EnvironmentIds: () => [ENV_PRIMARY],
  useAgyBotPresence: () => ({
    botId: BOT_ID,
    state: "working",
    updatedAt: NOW,
  }),
  useAgySpaces: () => ({
    data: { spaces: [SAMPLE_SPACE] },
    dataUpdatedAt: 1,
    error: null,
    failure: null,
    isPending: false,
    isSuccess: true,
    refresh: vi.fn(),
  }),
  useAgySpaceDetail: () => ({
    data: { space: SAMPLE_SPACE, artifacts: [SAMPLE_ARTIFACT] },
    dataUpdatedAt: 1,
    error: null,
    failure: null,
    isPending: false,
    isSuccess: true,
    refresh: vi.fn(),
  }),
  useReadAgySpaceArtifact: () => ({
    data: { artifact: SAMPLE_ARTIFACT, content: "# Release v2\nAll checks green." },
    dataUpdatedAt: 1,
    error: null,
    failure: null,
    isPending: false,
    isSuccess: true,
    refresh: vi.fn(),
  }),
  useUpsertAgySpace: () => ({ allowed: true, run: mocks.upsertSpaceRun }),
  useDeleteAgySpace: () => ({ allowed: true, run: mocks.deleteSpaceRun }),
  useWriteAgySpaceArtifact: () => ({ allowed: true, run: mocks.writeArtifactRun }),
  useDeleteAgySpaceArtifact: () => ({ allowed: true, run: mocks.deleteArtifactRun }),
  useAgyPlaybookVersions: () => ({
    data: {
      botId: BOT_ID,
      playbookSlug: "release-flow",
      versions: SAMPLE_PLAYBOOK_VERSIONS,
      latestVersion: 2,
    },
    dataUpdatedAt: 1,
    error: null,
    failure: null,
    isPending: false,
    isSuccess: true,
    refresh: vi.fn(),
  }),
  useSaveAgyPlaybookVersion: () => ({ allowed: true, run: mocks.saveVersionRun }),
  useRollbackAgyPlaybook: () => ({ allowed: true, run: mocks.rollbackRun }),
  useAgyBotTriggers: () => ({
    data: { triggers: SAMPLE_TRIGGERS },
    dataUpdatedAt: 1,
    error: null,
    failure: null,
    isPending: false,
    isSuccess: true,
    refresh: vi.fn(),
  }),
  useUpsertAgyBotTrigger: () => ({ allowed: true, run: mocks.upsertTriggerRun }),
  useDeleteAgyBotTrigger: () => ({ allowed: true, run: mocks.deleteTriggerRun }),
  useRunAgyBotTriggerNow: () => ({ allowed: true, run: mocks.runTriggerNowRun }),
  useAgyBotAuditTrail: () => ({
    data: {
      records: SAMPLE_AUDIT_RECORDS,
      nextCursor: null,
      hasMore: false,
    },
    dataUpdatedAt: 1,
    error: null,
    failure: null,
    isPending: false,
    isSuccess: true,
    refresh: vi.fn(),
  }),
  useUpdateAgyWorkflowSteps: () => ({ allowed: true, run: mocks.updateStepsRun }),
  useReplayAgyWorkflow: () => ({ allowed: true, run: mocks.replayWorkflowRun }),
  useAgyBotRunControl: () => ({ allowed: true, run: mocks.runControlRun }),
}));

function setupMocks() {
  vi.clearAllMocks();
  mocks.resolveRun.mockResolvedValue(
    AsyncResult.success({ item: SAMPLE_NEEDS_YOU_ITEMS[0], resolved: true }),
  );
  mocks.snoozeRun.mockResolvedValue(AsyncResult.success({ item: SAMPLE_NEEDS_YOU_ITEMS[0] }));
  mocks.unsnoozeRun.mockResolvedValue(AsyncResult.success({ item: SAMPLE_NEEDS_YOU_ITEMS[3] }));
  mocks.dismissRun.mockResolvedValue(AsyncResult.success({ item: SAMPLE_NEEDS_YOU_ITEMS[0] }));
  mocks.reopenRun.mockResolvedValue(AsyncResult.success({ item: SAMPLE_NEEDS_YOU_ITEMS[4] }));
  mocks.upsertSpaceRun.mockResolvedValue(
    AsyncResult.success({ space: SAMPLE_SPACE, created: false }),
  );
  mocks.writeArtifactRun.mockResolvedValue(
    AsyncResult.success({ artifact: SAMPLE_ARTIFACT, created: true }),
  );
  mocks.rollbackRun.mockResolvedValue(
    AsyncResult.success({ version: SAMPLE_PLAYBOOK_VERSIONS[0], rolledBackFromVersion: 2 }),
  );
  mocks.upsertTriggerRun.mockResolvedValue(
    AsyncResult.success({ trigger: SAMPLE_TRIGGERS[0], created: true }),
  );
  mocks.runTriggerNowRun.mockResolvedValue(
    AsyncResult.success({
      trigger: SAMPLE_TRIGGERS[0],
      executionId: "exec-new",
      threadId: THREAD_ID,
    }),
  );
  mocks.updateStepsRun.mockResolvedValue(
    AsyncResult.success({ version: SAMPLE_PLAYBOOK_VERSIONS[0] }),
  );
  mocks.replayWorkflowRun.mockResolvedValue(
    AsyncResult.success({
      runId: "replay-1",
      status: "waiting_human_auth",
      completedSteps: 1,
      totalSteps: 2,
      authHandoffId: "handoff-99",
      stepResults: [
        { stepId: "step-1", status: "passed", durationMs: 120 },
        { stepId: "step-2", status: "waiting_human_auth", durationMs: 300 },
      ],
    }),
  );
  mocks.runControlRun.mockImplementation(async (input) =>
    AsyncResult.success({
      botId: input.botId,
      action: input.action,
      paused: input.action === "pause",
      threadId: THREAD_ID,
      interruptedRun: input.action === "pause",
    }),
  );
}

describe("M3 Web Autonomy & Inbox UI", () => {
  it("AgyNeedsYouInboxView resolves approvals, questions, auth handoffs, snoozed, and history items inline", async () => {
    setupMocks();
    await using screen = await render(<AgyNeedsYouInboxView />);

    await expect.element(screen.getByText("Approve git push to release branch")).toBeVisible();
    await expect.element(screen.getByText("Select rollout strategy")).toBeVisible();
    await expect.element(screen.getByText("Complete GitHub 2FA")).toBeVisible();

    // 1-click Approve
    await userEvent.click(screen.getByRole("button", { name: "Approve", exact: true }));
    expect(mocks.resolveRun).toHaveBeenCalledWith(
      expect.objectContaining({
        itemId: "ny-approval-1",
        actionType: "approve",
        decision: "accept",
      }),
    );

    // 1-click structured question answer
    await userEvent.click(screen.getByRole("button", { name: "Canary 10%" }));
    expect(mocks.resolveRun).toHaveBeenCalledWith(
      expect.objectContaining({
        itemId: "ny-question-1",
        actionType: "answer",
        answers: { answer: "Canary 10%" },
      }),
    );

    // Auth Handoff: open embedded interactive browser takeover + I'm Done — Resume
    await userEvent.click(screen.getByRole("button", { name: /Open Interactive Takeover/i }));
    await expect.element(screen.getByTestId("mock-server-browser-surface")).toBeVisible();
    await userEvent.click(screen.getByRole("button", { name: /I'm Done, Resume/i }));
    expect(mocks.resolveRun).toHaveBeenCalledWith(
      expect.objectContaining({
        itemId: "ny-auth-1",
        actionType: "resume_after_auth",
      }),
    );

    // Snoozed filter -> Unsnooze
    await userEvent.click(screen.getByRole("tab", { name: /Snoozed/i }));
    await expect.element(screen.getByText("Snoozed changelog review")).toBeVisible();
    await userEvent.click(screen.getByRole("button", { name: "Unsnooze" }));
    expect(mocks.unsnoozeRun).toHaveBeenCalledWith({ itemId: "ny-snoozed-1" });

    // History filter -> Reopen
    await userEvent.click(screen.getByRole("tab", { name: /History/i }));
    await expect.element(screen.getByText("Previous flaky CI run")).toBeVisible();
    await userEvent.click(screen.getByRole("button", { name: "Reopen" }));
    expect(mocks.reopenRun).toHaveBeenCalledWith({ itemId: "ny-history-1" });
  });

  it("AgySpacesView toggles bot membership, saves space, reads & creates artifacts", async () => {
    setupMocks();
    await using screen = await render(<AgySpacesView />);

    await expect.element(screen.getByText("Shared Spaces")).toBeVisible();
    await expect.element(screen.getByText("Release Notes").first()).toBeVisible();
    await expect
      .element(screen.getByLabelText("Artifact content"))
      .toHaveValue("# Release v2\nAll checks green.");

    // Toggle bot membership & save space
    await userEvent.click(screen.getByRole("button", { name: /Engineer Bee/i }));
    await userEvent.click(screen.getByRole("button", { name: "Save Space" }));
    expect(mocks.upsertSpaceRun).toHaveBeenCalledWith(
      expect.objectContaining({
        id: SPACE_ID,
        name: "Release Room",
        memberBotIds: [BOT_ID],
      }),
    );

    // Create a new artifact
    await userEvent.click(screen.getByRole("button", { name: "New Artifact" }));
    await userEvent.fill(screen.getByLabelText("Relative path"), "docs/runbook.md");
    await userEvent.fill(screen.getByLabelText("Content"), "# Runbook\nVerify pods.");
    await userEvent.click(screen.getByRole("button", { name: "Create Artifact" }));
    expect(mocks.writeArtifactRun).toHaveBeenCalledWith(
      expect.objectContaining({
        spaceId: SPACE_ID,
        relativePath: "docs/runbook.md",
        content: "# Runbook\nVerify pods.",
      }),
    );
  });

  it("AgyPlaybookVersionsDrawer renders version diff and performs 1-click rollback", async () => {
    setupMocks();
    await using _screen = await render(
      <AgyPlaybookVersionsDrawer
        open
        onOpenChange={() => undefined}
        environmentId={ENV_PRIMARY}
        botId={BOT_ID}
        playbookSlug="release-flow"
      />,
    );

    await expect.element(page.getByText("Added staging verification")).toBeVisible();
    await userEvent.click(page.getByText("Initial draft"));
    await userEvent.click(page.getByRole("button", { name: /Rollback to v1/i }));
    expect(mocks.rollbackRun).toHaveBeenCalledWith(
      expect.objectContaining({
        botId: BOT_ID,
        playbookSlug: "release-flow",
        targetVersion: 1,
      }),
    );
  });

  it("AgyTriggersAndAuditPanel creates triggers, runs now, and renders audit trail details", async () => {
    setupMocks();
    await using screen = await render(
      <AgyTriggersAndAuditPanel environmentId={ENV_PRIMARY} botId={BOT_ID} />,
    );

    await expect.element(screen.getByText("Morning Triage")).toBeVisible();

    // Run Now on existing trigger
    await userEvent.click(screen.getByRole("button", { name: "Run Now" }));
    expect(mocks.runTriggerNowRun).toHaveBeenCalledWith({
      botId: BOT_ID,
      triggerId: "trig-1",
    });

    // Create a new trigger
    await userEvent.click(screen.getByRole("button", { name: "New Trigger" }));
    await userEvent.fill(screen.getByLabelText("Trigger Name"), "Nightly Sweep");
    await userEvent.fill(screen.getByLabelText("Prompt / Instructions"), "Check nightly tests.");
    await userEvent.click(screen.getByRole("button", { name: "Save Trigger" }));
    expect(mocks.upsertTriggerRun).toHaveBeenCalledWith(
      expect.objectContaining({
        botId: BOT_ID,
        name: "Nightly Sweep",
        kind: "cron",
      }),
    );

    // Switch to Audit Trail tab and inspect model, failover, and tool badges
    await userEvent.click(screen.getByRole("tab", { name: /Audit Trail/i }));
    await expect.element(screen.getByText("claude-sonnet-4-6")).toBeVisible();
    await expect.element(screen.getByText(/1 failover/i)).toBeVisible();
    await expect.element(screen.getByText(/github\.list_prs/i)).toBeVisible();
  });

  it("AgyWorkflowStepsEditor reorders steps, saves steps, and replays with auth handoff banner", async () => {
    setupMocks();
    await using screen = await render(
      <AgyWorkflowStepsEditor
        environmentId={ENV_PRIMARY}
        botId={BOT_ID}
        playbookSlug="release-flow"
        initialSteps={SAMPLE_WORKFLOW_STEPS}
      />,
    );

    await expect.element(screen.getByText('data-testid="search-box"')).toBeVisible();

    // Move second step up and save
    const moveUpButtons = screen.getByRole("button", { name: "Move step up" }).all();
    await userEvent.click(moveUpButtons[1]!);
    await userEvent.click(screen.getByRole("button", { name: "Save Steps" }));
    expect(mocks.updateStepsRun).toHaveBeenCalledWith(
      expect.objectContaining({
        botId: BOT_ID,
        playbookSlug: "release-flow",
        steps: [
          expect.objectContaining({ stepId: "step-2" }),
          expect.objectContaining({ stepId: "step-1" }),
        ],
      }),
    );

    // Replay workflow with parameter value
    await userEvent.fill(screen.getByLabelText("{{query}}"), "release-v2");
    await userEvent.click(screen.getByRole("button", { name: "Test / Replay" }));
    expect(mocks.replayWorkflowRun).toHaveBeenCalledWith(
      expect.objectContaining({
        botId: BOT_ID,
        playbookSlug: "release-flow",
        parameters: { query: "release-v2" },
      }),
    );
    await expect.element(screen.getByText("Replay paused for human authentication")).toBeVisible();
  });

  it("AgyBotRunControlBar pauses, resumes, and sends redirect instructions", async () => {
    setupMocks();
    await using screen = await render(
      <AgyBotRunControlBar environmentId={ENV_PRIMARY} botId={BOT_ID} threadId={THREAD_ID} />,
    );

    // Pause -> Resume
    await userEvent.click(screen.getByRole("button", { name: "Pause" }));
    expect(mocks.runControlRun).toHaveBeenCalledWith({
      botId: BOT_ID,
      action: "pause",
      threadId: THREAD_ID,
    });

    await userEvent.click(screen.getByRole("button", { name: "Resume" }));
    expect(mocks.runControlRun).toHaveBeenCalledWith({
      botId: BOT_ID,
      action: "resume",
      threadId: THREAD_ID,
    });

    // Redirect popover
    await userEvent.click(screen.getByRole("button", { name: "Redirect" }));
    await userEvent.fill(page.getByLabelText("Redirect instruction"), "Prioritize hotfix PR #42");
    await userEvent.click(page.getByRole("button", { name: "Send Redirect" }));
    expect(mocks.runControlRun).toHaveBeenCalledWith({
      botId: BOT_ID,
      action: "redirect",
      instruction: "Prioritize hotfix PR #42",
      threadId: THREAD_ID,
    });
  });
});
