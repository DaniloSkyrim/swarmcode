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
});
