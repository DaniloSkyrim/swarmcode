import { EnvironmentId, PreviewTabId, ThreadId, type AgyNeedsYouItem } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import {
  buildNeedsYouResolveInput,
  canReopenItem,
  canSnoozeOrDismissItem,
  canUnsnoozeItem,
  formatExpiryCountdown,
  needsYouKindTone,
  needsYouPriorityTone,
  resolveAuthHandoffBrowserTarget,
  resolveFallbackQuickActions,
  toSafeExternalHttpUrl,
} from "./needsYou.logic.ts";

const envId = EnvironmentId.make("env-1");
const threadId = ThreadId.make("thread-1");

function makeItem(overrides: Partial<AgyNeedsYouItem> = {}): AgyNeedsYouItem {
  return {
    id: "ny-1",
    kind: "approval",
    source: "bot",
    priority: "high",
    status: "open",
    botId: null,
    swarmId: null,
    memberName: null,
    threadId,
    providerSessionId: null,
    requestId: "req-1",
    title: "Approve shell command",
    summary: "Run deployment script",
    detail: null,
    authHandoff: null,
    questionId: null,
    questionOptions: [],
    deliverableRef: null,
    quickActions: [],
    createdAt: "2026-12-07T00:00:00.000Z",
    updatedAt: "2026-12-07T00:00:00.000Z",
    snoozedUntil: null,
    expiresAt: null,
    ...overrides,
  };
}

describe("needsYou.logic", () => {
  it("builds exact RPC resolve payloads for approvals, questions, failures, and auth handoffs", () => {
    const approval = makeItem({ id: "ny-approve", kind: "approval" });
    expect(buildNeedsYouResolveInput(approval, "approve")).toEqual({
      itemId: "ny-approve",
      actionType: "approve",
      decision: "accept",
    });
    expect(buildNeedsYouResolveInput(approval, "approve_session")).toEqual({
      itemId: "ny-approve",
      actionType: "approve_session",
      decision: "acceptForSession",
    });
    expect(buildNeedsYouResolveInput(approval, "deny", { feedback: "Not now" })).toEqual({
      itemId: "ny-approve",
      actionType: "deny",
      decision: "decline",
      feedback: "Not now",
    });

    const question = makeItem({ id: "ny-q", kind: "question", questionId: "q-42" });
    expect(buildNeedsYouResolveInput(question, "answer", { answerText: "Ship it" })).toEqual({
      itemId: "ny-q",
      actionType: "answer",
      answers: { "q-42": "Ship it" },
      feedback: "Ship it",
    });

    const failure = makeItem({ id: "ny-f", kind: "failure_alert" });
    const ext = buildNeedsYouResolveInput(failure, "extend_budget_resume");
    expect(ext.budgetExtension?.addTokensPerRun).toBe(50_000);
    expect(buildNeedsYouResolveInput(failure, "redirect", { instruction: "Use mock DB" })).toEqual({
      itemId: "ny-f",
      actionType: "redirect",
      instruction: "Use mock DB",
    });

    const auth = makeItem({ id: "ny-auth", kind: "auth_handoff" });
    expect(
      buildNeedsYouResolveInput(auth, "resume_after_auth", { handoffNote: "Solved 2FA" }),
    ).toEqual({
      itemId: "ny-auth",
      actionType: "resume_after_auth",
      handoffNote: "Solved 2FA",
    });
  });

  it("resolves auth handoff browser targets for both thread-backed and standalone preview tabs", () => {
    const standalone = resolveAuthHandoffBrowserTarget({
      environmentId: envId,
      item: {
        threadId: null,
        authHandoff: {
          handoffId: "h-1",
          reason: "2fa",
          url: "https://github.com/login",
          previewTabId: PreviewTabId.make("tab-standalone-9"),
          browserProfileId: null,
          instructions: "Enter TOTP code",
        },
      },
    });
    expect(standalone.canStreamLive).toBe(true);
    expect(standalone.isStandaloneTab).toBe(true);
    expect(standalone.threadId).toBeNull();
    expect(standalone.previewTabId).toBe("tab-standalone-9");
    expect(standalone.safeExternalUrl).toBe("https://github.com/login");

    const overridden = resolveAuthHandoffBrowserTarget({
      environmentId: envId,
      item: {
        threadId,
        authHandoff: {
          handoffId: "h-2",
          reason: "captcha",
          url: "javascript:alert(1)",
          previewTabId: null,
          browserProfileId: null,
          instructions: "Complete CAPTCHA",
        },
      },
      overridePreviewTabId: PreviewTabId.make("tab-live-4"),
    });
    expect(overridden.canStreamLive).toBe(true);
    expect(overridden.isStandaloneTab).toBe(false);
    expect(overridden.previewTabId).toBe("tab-live-4");
    expect(overridden.safeExternalUrl).toBeNull();
  });

  it("validates external URLs and formats expiry countdowns", () => {
    expect(toSafeExternalHttpUrl("https://example.com/auth")).toBe("https://example.com/auth");
    expect(toSafeExternalHttpUrl("javascript:void(0)")).toBeNull();
    expect(toSafeExternalHttpUrl("  ")).toBeNull();

    const now = Date.parse("2026-12-07T12:00:00.000Z");
    expect(formatExpiryCountdown("2026-12-07T12:15:00.000Z", now)).toBe("15m");
    expect(formatExpiryCountdown("2026-12-07T14:30:00.000Z", now)).toBe("2h 30m");
    expect(formatExpiryCountdown("2026-12-07T11:59:00.000Z", now)).toBe("0m");
  });

  it("enforces zero one-way doors for Snoozed and History reversibility helpers", () => {
    expect(canSnoozeOrDismissItem("open")).toBe(true);
    expect(canSnoozeOrDismissItem("snoozed")).toBe(false);
    expect(canUnsnoozeItem("snoozed")).toBe(true);
    expect(canUnsnoozeItem("open")).toBe(false);
    expect(canReopenItem("resolved")).toBe(true);
    expect(canReopenItem("dismissed")).toBe(true);
    expect(canReopenItem("open")).toBe(false);
  });

  it("provides fallback quick actions and priority/kind tones", () => {
    const actions = resolveFallbackQuickActions(makeItem({ kind: "failure_alert" }), {
      approve: "Approve",
      approveSession: "Approve session",
      deny: "Deny",
      retry: "Retry",
      switchFallback: "Switch fallback",
      extendBudget: "Extend budget",
      redirect: "Redirect",
      landWorktree: "Land worktree",
      applyLearnings: "Apply learnings",
    });
    expect(actions.map((a) => a.actionType)).toEqual([
      "retry",
      "switch_fallback_model",
      "extend_budget_resume",
      "redirect",
    ]);
    expect(needsYouPriorityTone("critical")).toBe("danger");
    expect(needsYouKindTone("auth_handoff")).toBe("warning");
  });
});
