import type { AgyBotPresenceEntry, BotId, IsoDateTime, ThreadId } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import { presenceListsEqual } from "./agyBotsV2";
import { nextNeedsYouBadgeCounts } from "./agyNeedsYou";

const makePresence = (overrides: Partial<AgyBotPresenceEntry> = {}): AgyBotPresenceEntry => ({
  botId: "bot-1" as BotId,
  state: "working",
  currentTaskTitle: "Triaging",
  currentToolLabel: "git_diff",
  progressPercent: 50,
  activeRoutineId: null,
  activeRoutineName: null,
  activeSwarmIds: ["swarm-1"],
  activeThreadId: "thread-1" as ThreadId,
  paused: false,
  pendingNeedsYouCount: 1,
  activeModelLabel: "gpt-5",
  failoverActive: false,
  blockedReason: null,
  lastActivityAt: "2026-01-01T00:00:00.000Z" as IsoDateTime,
  ...overrides,
});

describe("nextNeedsYouBadgeCounts", () => {
  it("preserves reference identity when open and critical counts are unchanged", () => {
    const initial = nextNeedsYouBadgeCounts({ open: 0, critical: 0 }, 3, 1);
    expect(initial).toEqual({ open: 3, critical: 1 });
    const unchanged = nextNeedsYouBadgeCounts(initial, 3, 1);
    expect(unchanged).toBe(initial);
  });

  it("returns a new object when either open or critical count changes", () => {
    const initial = nextNeedsYouBadgeCounts({ open: 0, critical: 0 }, 2, 0);
    const updated = nextNeedsYouBadgeCounts(initial, 2, 1);
    expect(updated).not.toBe(initial);
    expect(updated).toEqual({ open: 2, critical: 1 });
  });
});

describe("presenceListsEqual", () => {
  it("treats structurally identical presence lists as equal", () => {
    const a = [makePresence()];
    const b = [makePresence()];
    expect(presenceListsEqual(a, b)).toBe(true);
  });

  it("detects scalar and activeSwarmIds changes", () => {
    const a = [makePresence()];
    expect(presenceListsEqual(a, [makePresence({ progressPercent: 75 })])).toBe(false);
    expect(presenceListsEqual(a, [makePresence({ activeSwarmIds: ["swarm-1", "swarm-2"] })])).toBe(
      false,
    );
    expect(presenceListsEqual(a, [])).toBe(false);
  });
});
