import type { PendingThreadRequests } from "@t3tools/client-runtime/state/thread-requests";
import {
  BotId,
  BotInboxItemId,
  EnvironmentId,
  RuntimeRequestId,
  ThreadId,
  type BotInboxItem,
} from "@t3tools/contracts";
import { AsyncResult, Atom } from "effect/reactivity";
import { expect, it, vi } from "vite-plus/test";

import { render } from "../../../test/render";

const state = vi.hoisted(() => ({
  respond: vi.fn(),
  requestsAtom: null as unknown,
  requestedThreads: [] as unknown[],
}));

vi.mock("../../state/session", () => ({ useEnvironmentScope: () => true }));
vi.mock("../../state/use-atom-command", () => ({ useAtomCommand: () => state.respond }));
vi.mock("../../state/threads", () => ({
  environmentThreadDetails: {
    pendingRequestsAtom: (ref: unknown) => {
      state.requestedThreads.push(ref);
      return state.requestsAtom;
    },
  },
  threadEnvironment: { respondToApproval: {} },
}));

import { BotInboxStrip } from "./BotInboxStrip";

const environmentId = EnvironmentId.make("env");
const threadId = ThreadId.make("bot-child");
const requestId = RuntimeRequestId.make("request-1");

const approvalItem: BotInboxItem = {
  id: BotInboxItemId.make("bot-inbox:runtime:bot:request-1"),
  botId: BotId.make("bot"),
  kind: "permission_approval",
  status: "pending",
  threadId,
  projectId: null,
  runtimeRequestId: requestId,
  runId: null,
  turnItemId: null,
  handoffId: null,
  title: "Approve command",
  summary: null,
  payloadJson: null,
  createdAt: "2026-11-30T00:00:00.000Z",
  updatedAt: "2026-11-30T00:00:00.000Z",
  resolvedAt: null,
};

function pendingRequests(id: RuntimeRequestId): PendingThreadRequests {
  return {
    approvals: [
      {
        requestId: id,
        requestKind: "command",
        detail: "git push origin main",
        createdAt: "2026-11-30T00:00:00.000Z",
        responseCapability: "live",
      },
    ],
    userInputs: [],
  };
}

function resetState(heldRequestId = requestId) {
  state.respond.mockReset();
  state.respond.mockResolvedValue(AsyncResult.success(undefined));
  state.requestedThreads = [];
  state.requestsAtom = Atom.make<PendingThreadRequests | null>(pendingRequests(heldRequestId));
}

function strip(onOpenThread = vi.fn()) {
  return (
    <BotInboxStrip
      environmentId={environmentId}
      items={[approvalItem]}
      onOpenThread={onOpenThread}
      threadContextByThreadId={() => ({ title: "Release checks", projectTitle: "t3code" })}
    />
  );
}

it("answers an approval from the strip with the thread's own approval command", async () => {
  resetState();
  await using screen = await render(strip());

  await expect.element(screen.getByText("Command approval")).toBeInTheDocument();
  await expect.element(screen.getByText("git push origin main")).toBeInTheDocument();
  await expect.element(screen.getByText("Release checks")).toBeInTheDocument();
  expect(state.requestedThreads).toContainEqual({ environmentId, threadId });

  await screen.getByRole("button", { name: "Approve", exact: true }).click();
  expect(state.respond).toHaveBeenCalledWith({
    environmentId,
    input: { threadId, requestId, decision: "accept" },
  });

  await screen.getByRole("button", { name: "Decline", exact: true }).click();
  expect(state.respond).toHaveBeenLastCalledWith({
    environmentId,
    input: { threadId, requestId, decision: "decline" },
  });
});

it("keeps Open thread and offers no controls once the thread no longer holds the request", async () => {
  resetState(RuntimeRequestId.make("other-request"));
  const onOpenThread = vi.fn();
  await using screen = await render(strip(onOpenThread));

  await screen.getByRole("button", { name: "Open thread" }).click();
  expect(onOpenThread).toHaveBeenCalledWith(approvalItem);
  await expect
    .element(screen.getByRole("button", { name: "Approve", exact: true }))
    .not.toBeInTheDocument();
});

it("marks an approval the run already answered as asked again", async () => {
  resetState();
  const runId = "run:1";
  const pending = {
    ...approvalItem,
    runId,
    title: 'Allow the t3-code MCP server to run tool "t3_thread_read"?',
  };
  const answered = (index: number): BotInboxItem => ({
    ...pending,
    id: BotInboxItemId.make(`bot-inbox:runtime:bot:answered-${index}`),
    runtimeRequestId: `answered-${index}`,
    status: "resolved",
    resolvedAt: "2026-11-30T00:00:01.000Z",
  });
  await using screen = await render(
    <BotInboxStrip
      environmentId={environmentId}
      history={[answered(1), answered(2), { ...answered(3), runId: "run:earlier" }, pending]}
      items={[pending]}
      onOpenThread={vi.fn()}
    />,
  );

  await expect.element(screen.getByText("Answered · asked again (2)")).toBeInTheDocument();
});

it("offers the provider's session grant as a button, not only under More", async () => {
  resetState();
  state.requestsAtom = Atom.make<PendingThreadRequests | null>({
    approvals: [
      {
        ...pendingRequests(requestId).approvals[0]!,
        requestKind: "mcp-elicitation",
        options: [
          { decision: "cancel", label: "Cancel" },
          { decision: "decline", label: "Decline" },
          { decision: "acceptForSession", label: "Always allow this session" },
          { decision: "acceptAlways", label: "Always allow" },
          { decision: "accept", label: "Approve" },
        ],
      },
    ],
    userInputs: [],
  });
  await using screen = await render(strip());

  await screen.getByRole("button", { name: "Always allow this session", exact: true }).click();
  expect(state.respond).toHaveBeenCalledWith({
    environmentId,
    input: { threadId, requestId, decision: "acceptForSession" },
  });
});
