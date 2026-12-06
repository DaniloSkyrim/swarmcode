import { describe, expect, it } from "@effect/vitest";

import { mobileApplicationActiveWakeup } from "./app-state-wakeups";

describe("mobileApplicationActiveWakeup", () => {
  it.each([
    ["inactive without background", null, 5_000, undefined, null],
    ["background just under 10 s", 0, 9_999, undefined, "application-active-probe"],
    ["background of 10 s or more", 0, 10_000, undefined, "application-active-long"],
    [
      "native long background overrides delayed JS callback",
      9_995,
      10_000,
      60_000,
      "application-active-long",
    ],
    ["native brief background", 0, 50_000, 2_000, "application-active-probe"],
  ] as const)("%s", (_case, backgroundedAtMs, activeAtMs, nativeDurationMs, expected) => {
    expect(mobileApplicationActiveWakeup(backgroundedAtMs, activeAtMs, nativeDurationMs)).toBe(
      expected,
    );
  });
});
