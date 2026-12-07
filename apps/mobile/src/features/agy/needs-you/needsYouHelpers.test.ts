import { BotId, EnvironmentId, ThreadId } from "@t3tools/contracts";
import type { ScopedNeedsYouItem } from "@t3tools/client-runtime/agy/selectors";
import { describe, expect, it } from "vite-plus/test";

import {
  buildNeedsYouResolveInput,
  countForNeedsYouTab,
  filterNeedsYouByTab,
  groupMobileNeedsYouItems,
  resolveQuickActionsForItem,
  toSafeExternalHttpUrl,
} from "./needsYouHelpers";

const ENV = EnvironmentId.make("env-1");
const BOT = BotId.make("bot-1");
const THREAD = ThreadId.make("thread-1");

function makeItem(overrides: Partial<ScopedNeedsYouItem> & { id: string }): ScopedNeedsYouItem {
  return {
    environmentId: ENV,
    kind: "approval",
    source: "bot",
    priority: "normal",
    status: "open",
    botId: BOT,
    swarmId: null,
    memberName: null,
    threadId: THREAD,
    providerSessionId: null,
    requestId: "req-1",
    title: "Approve git push",
    summary: "Bot wants to push feature branch.",
    detail: null,
    authHandoff: null,
    questionOptions: [],
    deliverableRef: null,
    quickActions: [],
    createdAt: "2026-12-07T08:00:00.000Z",
    updatedAt: "2026-12-07T08:00:00.000Z",
    snoozedUntil: null,
    ...overrides,
  };
}

describe("needsYouHelpers", () => {
  it("filters by tab and sorts critical before high and normal", () => {
    const items: ScopedNeedsYouItem[] = [
      makeItem({ id: "normal-approval", kind: "approval", priority: "normal" }),
      makeItem({ id: "critical-auth", kind: "auth_handoff", priority: "critical" }),
      makeItem({ id: "snoozed-q", kind: "question", status: "snoozed" }),
      makeItem({ id: "resolved-fail", kind: "failure_alert", status: "resolved" }),
    ];

    const grouped = groupMobileNeedsYouItems(items);
    expect(countForNeedsYouTab(grouped.counts, "all")).toBe(2);
    expect(countForNeedsYouTab(grouped.counts, "auth_handoff")).toBe(1);
    expect(countForNeedsYouTab(grouped.counts, "snoozed")).toBe(1);
    expect(countForNeedsYouTab(grouped.counts, "history")).toBe(1);

    expect(filterNeedsYouByTab(items, "all").map((item) => item.id)).toEqual([
      "critical-auth",
      "normal-approval",
    ]);
    expect(filterNeedsYouByTab(items, "snoozed").map((item) => item.id)).toEqual(["snoozed-q"]);
    expect(filterNeedsYouByTab(items, "history").map((item) => item.id)).toEqual(["resolved-fail"]);
  });

  it("builds typed resolve payloads for approvals, questions, budget extension, redirect, and auth handoff", () => {
    const item = makeItem({ id: "ny-1", requestId: "q-42" });

    expect(buildNeedsYouResolveInput(item, "approve")).toEqual({
      itemId: "ny-1",
      actionType: "approve",
      decision: "accept",
    });
    expect(buildNeedsYouResolveInput(item, "approve_session")).toEqual({
      itemId: "ny-1",
      actionType: "approve_session",
      decision: "acceptForSession",
    });
    expect(buildNeedsYouResolveInput(item, "deny")).toEqual({
      itemId: "ny-1",
      actionType: "deny",
      decision: "decline",
    });
    expect(
      buildNeedsYouResolveInput(item, "answer", {
        selectedOptionId: "opt-a",
        answerText: "Use option A",
      }),
    ).toEqual({
      itemId: "ny-1",
      actionType: "answer",
      answers: { "q-42": "opt-a" },
      feedback: "Use option A",
    });
    expect(
      buildNeedsYouResolveInput(
        makeItem({ id: "ny-2", requestId: "req-99", questionId: "q-deploy-target" }),
        "answer",
        {
          selectedOptionId: "staging",
          answerText: "Staging",
        },
      ),
    ).toEqual({
      itemId: "ny-2",
      actionType: "answer",
      answers: { "q-deploy-target": "staging" },
      feedback: "Staging",
    });
    expect(
      buildNeedsYouResolveInput(
        makeItem({ id: "ny-3", requestId: null, questionId: null }),
        "answer",
        {
          answerText: "Custom answer",
        },
      ),
    ).toEqual({
      itemId: "ny-3",
      actionType: "answer",
      answers: { answer: "Custom answer" },
      feedback: "Custom answer",
    });
    expect(buildNeedsYouResolveInput(item, "extend_budget_resume")).toEqual({
      itemId: "ny-1",
      actionType: "extend_budget_resume",
      budgetExtension: {
        addTokensPerRun: 50_000,
        addTurnsPerRun: 10,
        addDurationSec: 300,
      },
    });
    expect(
      buildNeedsYouResolveInput(item, "redirect", { instruction: "Focus on tests first" }),
    ).toEqual({
      itemId: "ny-1",
      actionType: "redirect",
      instruction: "Focus on tests first",
    });
    expect(
      buildNeedsYouResolveInput(item, "resume_after_auth", { handoffNote: "2FA done" }),
    ).toEqual({
      itemId: "ny-1",
      actionType: "resume_after_auth",
      handoffNote: "2FA done",
    });
  });

  it("provides fallback quickActions when server omits them", () => {
    const labels = {
      approve: "Approve",
      approveSession: "Approve session",
      deny: "Deny",
      openBrowser: "Open browser takeover",
      resumeAfterAuth: "I'm Done, Resume",
      retry: "Retry",
      fallbackModel: "Switch fallback",
      extendBudget: "Extend budget",
      redirect: "Redirect",
      landWorktree: "Land worktree",
      applyLearnings: "Apply learnings",
    };

    const actions = resolveQuickActionsForItem(makeItem({ id: "a1", kind: "approval" }), labels);
    expect(actions.map((action) => action.actionType)).toEqual([
      "approve",
      "approve_session",
      "deny",
    ]);

    const authActions = resolveQuickActionsForItem(
      makeItem({ id: "a2", kind: "auth_handoff" }),
      labels,
    );
    expect(authActions.map((action) => action.actionType)).toEqual([
      "open_browser_takeover",
      "resume_after_auth",
    ]);
  });

  it("validates external URLs to allow only http: and https: schemes", () => {
    expect(toSafeExternalHttpUrl("https://example.com/2fa?step=1")).toBe(
      "https://example.com/2fa?step=1",
    );
    expect(toSafeExternalHttpUrl("http://localhost:3000/login")).toBe(
      "http://localhost:3000/login",
    );
    expect(toSafeExternalHttpUrl("javascript:alert(1)")).toBeNull();
    expect(toSafeExternalHttpUrl("file:///etc/passwd")).toBeNull();
    expect(toSafeExternalHttpUrl("data:text/html,<script>alert(1)</script>")).toBeNull();
    expect(toSafeExternalHttpUrl("   ")).toBeNull();
    expect(toSafeExternalHttpUrl(null)).toBeNull();
  });
});
