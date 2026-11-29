import { describe, expect, it } from "vite-plus/test";

import { botMonogram, botStatusLine, isValidBotHandle, slugifyBotHandle } from "./swarm-bot-logic";

const idle = {
  activity: "idle",
  activeThreadsCount: 0,
  unreadCount: 0,
  pendingApprovalsCount: 0,
  pendingQuestionsCount: 0,
  archivedAt: null,
} as const;

describe("slugifyBotHandle", () => {
  it("suggests a handle the server accepts", () => {
    const handle = slugifyBotHandle("  Revisão de Código!! ");
    expect(handle).toBe("revisao-de-codigo");
    expect(isValidBotHandle(handle)).toBe(true);
  });

  it("stays within 32 characters without a trailing dash", () => {
    const handle = slugifyBotHandle("a".repeat(31) + " bee");
    expect(handle.length).toBeLessThanOrEqual(32);
    expect(handle.endsWith("-")).toBe(false);
  });
});

describe("botMonogram", () => {
  it("takes the first letters of two words, or two letters of one", () => {
    expect(botMonogram("Release captain")).toBe("RC");
    expect(botMonogram("hatch")).toBe("HA");
    expect(botMonogram("   ")).toBe("B");
  });
});

describe("botStatusLine", () => {
  it("leads with what waits on the user", () => {
    expect(botStatusLine({ ...idle, activity: "needs_approval", pendingApprovalsCount: 1 })).toBe(
      "Needs your approval",
    );
    expect(botStatusLine({ ...idle, activity: "needs_input", pendingQuestionsCount: 3 })).toBe(
      "Has 3 questions for you",
    );
  });

  it("counts threads and updates", () => {
    expect(botStatusLine({ ...idle, activity: "working", activeThreadsCount: 2 })).toBe(
      "Working in 2 threads",
    );
    expect(botStatusLine({ ...idle, unreadCount: 1 })).toBe("1 update");
    expect(botStatusLine(idle)).toBe("Resting");
    expect(botStatusLine({ ...idle, archivedAt: "2026-11-28T00:00:00.000Z" })).toBe("Archived");
  });
});
