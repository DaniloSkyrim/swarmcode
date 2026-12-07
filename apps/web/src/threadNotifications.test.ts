import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";

const SOUND_SECONDS = 0.6;

const audio = { currentTime: 0, started: 0 };

class FakeAudioContext {
  state = "running";
  destination = {};
  get currentTime() {
    return audio.currentTime;
  }
  resume() {
    return Promise.resolve();
  }
  decodeAudioData() {
    return Promise.resolve({ duration: SOUND_SECONDS });
  }
  createBufferSource() {
    return {
      buffer: null,
      connect() {},
      start() {
        audio.started += 1;
      },
    };
  }
}

async function loadUnlocked() {
  const notifications = await import("./threadNotifications");
  notifications.unlockNotificationAudio();
  return notifications;
}

beforeEach(() => {
  vi.resetModules();
  audio.currentTime = 0;
  audio.started = 0;
  vi.stubGlobal("AudioContext", FakeAudioContext);
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => ({ arrayBuffer: async () => new ArrayBuffer(0) })),
  );
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("playNotificationSound", () => {
  it("preloads both sounds on unlock and reuses them for playback", async () => {
    const { unlockNotificationAudio, playNotificationSound } = await loadUnlocked();
    expect(fetch).toHaveBeenCalledTimes(2);
    unlockNotificationAudio();
    await playNotificationSound("completion", () => true);
    await playNotificationSound("input", () => true);
    expect(fetch).toHaveBeenCalledTimes(2);
    expect(audio.started).toBe(2);
  });
});

describe("setNotificationBadgeSource", () => {
  it("deduplicates overlapping keys across threads and needsYou without overwrite races", async () => {
    const setDesktopBadge = vi.fn(async () => undefined);
    vi.stubGlobal("window", {
      desktopBridge: {
        getClientPlatform: () => "darwin",
        setNotificationBadge: setDesktopBadge,
      },
    });

    const { setNotificationBadge, setNotificationBadgeSource } =
      await import("./threadNotifications");

    expect(setNotificationBadgeSource("threads", ["thread:env-1:t-1", "thread:env-1:t-2"])).toBe(2);
    expect(setDesktopBadge).toHaveBeenLastCalledWith({ count: 2, image: null });

    // Adding an overlapping thread approval key + a distinct auth handoff key yields 3, not 4.
    expect(setNotificationBadgeSource("needsYou", ["thread:env-1:t-1", "handoff:env-1:h-1"])).toBe(
      3,
    );
    expect(setDesktopBadge).toHaveBeenLastCalledWith({ count: 3, image: null });

    // Clearing the threads source must NOT wipe out the active needsYou keys.
    expect(setNotificationBadgeSource("threads", [])).toBe(2);
    expect(setDesktopBadge).toHaveBeenLastCalledWith({ count: 2, image: null });

    // Legacy setNotificationBadge(0) only clears the threads slot and keeps needsYou intact.
    setNotificationBadge(0);
    expect(setDesktopBadge).toHaveBeenLastCalledWith({ count: 2, image: null });

    // Clearing needsYou brings the aggregated badge to 0.
    expect(setNotificationBadgeSource("needsYou", ["", "   "])).toBe(0);
    expect(setDesktopBadge).toHaveBeenLastCalledWith({ count: 0, image: null });
  });

  it("deduplicates overlapping pending thread approvals between canonical thread keys and dedupeNeedsYouNotificationKeys", async () => {
    const setDesktopBadge = vi.fn(async () => undefined);
    vi.stubGlobal("window", {
      desktopBridge: {
        getClientPlatform: () => "darwin",
        setNotificationBadge: setDesktopBadge,
      },
    });

    const [
      { setNotificationBadgeSource },
      { dedupeNeedsYouNotificationKeys, threadNotificationBadgeKey },
    ] = await Promise.all([
      import("./threadNotifications"),
      import("@t3tools/client-runtime/agy/selectors"),
    ]);
    const { EnvironmentId, PreviewTabId, ThreadId } = await import("@t3tools/contracts");

    const envId = EnvironmentId.make("env-1");
    const threadId = ThreadId.make("thread-42");
    const now = "2026-04-01T12:00:00.000Z";
    const openApproval = {
      environmentId: envId,
      id: "ny-approval-overlap",
      kind: "approval" as const,
      source: "bot" as const,
      priority: "high" as const,
      status: "open" as const,
      botId: null,
      swarmId: null,
      memberName: null,
      threadId,
      providerSessionId: null,
      requestId: "req-42",
      title: "Approve push",
      summary: "Push release branch",
      detail: null,
      authHandoff: null,
      questionOptions: [],
      deliverableRef: null,
      quickActions: [],
      createdAt: now,
      updatedAt: now,
      snoozedUntil: null,
      expiresAt: null,
    };
    const nonOverlappingHandoff = {
      ...openApproval,
      id: "ny-handoff-1",
      kind: "auth_handoff" as const,
      priority: "critical" as const,
      threadId: null,
      requestId: null,
      authHandoff: {
        handoffId: "handoff-99",
        reason: "2fa" as const,
        url: "https://github.com/sessions/two-factor",
        previewTabId: PreviewTabId.make("tab-1"),
        browserProfileId: null,
        instructions: "Enter 2FA code",
      },
    };

    const threadBadgeKey = threadNotificationBadgeKey(envId, threadId);
    expect(setNotificationBadgeSource("threads", [threadBadgeKey])).toBe(1);

    // Same thread approval reported by Needs You must deduplicate to badge count 1 (never 2).
    const dedupedApprovalOnly = dedupeNeedsYouNotificationKeys([openApproval]);
    expect(dedupedApprovalOnly.itemKeys).toEqual([threadBadgeKey]);
    expect(setNotificationBadgeSource("needsYou", dedupedApprovalOnly.itemKeys)).toBe(1);
    expect(setDesktopBadge).toHaveBeenLastCalledWith({ count: 1, image: null });

    // Adding a non-overlapping Needs You auth handoff raises the count to 2.
    const dedupedWithHandoff = dedupeNeedsYouNotificationKeys([
      openApproval,
      nonOverlappingHandoff,
    ]);
    expect(setNotificationBadgeSource("needsYou", dedupedWithHandoff.itemKeys)).toBe(2);
    expect(setDesktopBadge).toHaveBeenLastCalledWith({ count: 2, image: null });

    // Clearing threads preserves active non-overlapping Needs You items.
    const handoffOnly = dedupeNeedsYouNotificationKeys([nonOverlappingHandoff]);
    expect(setNotificationBadgeSource("needsYou", handoffOnly.itemKeys)).toBe(2);
    expect(setNotificationBadgeSource("threads", [])).toBe(1);
    expect(setDesktopBadge).toHaveBeenLastCalledWith({ count: 1, image: null });
  });
});
