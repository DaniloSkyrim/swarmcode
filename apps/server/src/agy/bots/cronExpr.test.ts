// @effect-diagnostics globalDate:off - Tests pure cron calendar evaluation with Date inputs.
import { describe, expect, it } from "vite-plus/test";

import {
  assertValidTimezone,
  computeNextCronRun,
  CronExpressionError,
  evaluateCronMisfire,
  matchesCronAt,
  parseCronExpression,
} from "./cronExpr.ts";

describe("cronExpr", () => {
  it("parses standard 5-field expressions, ranges, steps, lists, named tokens, and shortcuts", () => {
    const parsed = parseCronExpression("*/15 9-17/2 1,15 JAN-MAR MON-FRI");
    expect([...parsed.minutes]).toEqual([0, 15, 30, 45]);
    expect([...parsed.hours]).toEqual([9, 11, 13, 15, 17]);
    expect([...parsed.daysOfMonth]).toEqual([1, 15]);
    expect([...parsed.months]).toEqual([1, 2, 3]);
    expect([...parsed.daysOfWeek]).toEqual([1, 2, 3, 4, 5]);
    expect(parsed.dayOfMonthWildcard).toBe(false);
    expect(parsed.dayOfWeekWildcard).toBe(false);

    // Sunday accepts 0, 7, 7-7 (Sunday only), and 5-7 (Fri-Sun).
    const sunday7 = parseCronExpression("0 8 * * 7");
    expect([...sunday7.daysOfWeek]).toEqual([0]);
    const sundayRange = parseCronExpression("0 8 * * 7-7");
    expect([...sundayRange.daysOfWeek]).toEqual([0]);
    const weekendRange = parseCronExpression("0 8 * * 5-7");
    expect([...weekendRange.daysOfWeek]).toEqual([5, 6, 0]);

    const daily = parseCronExpression("@daily");
    expect([...daily.minutes]).toEqual([0]);
    expect([...daily.hours]).toEqual([0]);
  });

  it("rejects malformed cron expressions and invalid timezones", () => {
    expect(() => parseCronExpression("* * *")).toThrow(CronExpressionError);
    expect(() => parseCronExpression("60 * * * *")).toThrow(CronExpressionError);
    expect(() => parseCronExpression("*/0 * * * *")).toThrow(CronExpressionError);
    expect(() => parseCronExpression("10-5 * * * *")).toThrow(CronExpressionError);
    expect(() => assertValidTimezone("Mars/Olympus_Mons")).toThrow(CronExpressionError);
  });

  it("evaluates next run across UTC, IANA timezones, leap day, and DST spring-forward", () => {
    const nextUtc = computeNextCronRun("*/15 * * * *", "UTC", new Date("2026-12-07T10:03:45.000Z"));
    expect(nextUtc.toISOString()).toBe("2026-12-07T10:15:00.000Z");

    // 09:00 America/New_York in winter (EST = UTC-5) -> 14:00Z
    const nextEst = computeNextCronRun(
      "0 9 * * *",
      "America/New_York",
      new Date("2026-01-15T13:30:00.000Z"),
    );
    expect(nextEst.toISOString()).toBe("2026-01-15T14:00:00.000Z");

    // America/New_York spring forward on 2026-03-08 (02:00 jumps to 03:00 EDT = UTC-4).
    // 02:30 does not exist on 2026-03-08, so next match is 2026-03-09 02:30 EDT = 06:30Z.
    const nextDst = computeNextCronRun(
      "30 2 * * *",
      "America/New_York",
      new Date("2026-03-08T06:00:00.000Z"),
    );
    expect(nextDst.toISOString()).toBe("2026-03-09T06:30:00.000Z");

    // Leap day 2028-02-29
    const nextLeap = computeNextCronRun("0 0 29 2 *", "UTC", new Date("2026-03-01T00:00:00.000Z"));
    expect(nextLeap.toISOString()).toBe("2028-02-29T00:00:00.000Z");

    // Month-jump boundary: must never overshoot 00:00 on the 1st of a target month (including @yearly).
    const marchFirst = computeNextCronRun("0 0 1 3 *", "UTC", new Date("2026-02-28T02:00:00.000Z"));
    expect(marchFirst.toISOString()).toBe("2026-03-01T00:00:00.000Z");

    const yearly = computeNextCronRun("@yearly", "UTC", new Date("2026-01-01T00:01:00.000Z"));
    expect(yearly.toISOString()).toBe("2027-01-01T00:00:00.000Z");
  });

  it("applies Vixie DOM/DOW OR semantics when both are restricted", () => {
    // 15th of month OR Monday at 12:00 UTC
    const parsed = parseCronExpression("0 12 15 * MON");
    // 2026-12-07 is a Monday (not 15th) -> matches!
    expect(matchesCronAt(parsed, "UTC", new Date("2026-12-07T12:00:00.000Z"))).toBe(true);
    // 2026-12-15 is a Tuesday (15th) -> matches!
    expect(matchesCronAt(parsed, "UTC", new Date("2026-12-15T12:00:00.000Z"))).toBe(true);
    // 2026-12-08 is a Tuesday (not 15th) -> does not match!
    expect(matchesCronAt(parsed, "UTC", new Date("2026-12-08T12:00:00.000Z"))).toBe(false);
  });

  it("evaluates misfire policies (on-time grace window vs overdue skip/run_once)", () => {
    const now = new Date("2026-12-07T12:00:00.000Z");
    const pastDue = new Date("2026-12-07T10:00:00.000Z");

    // On-time runs (0ms or within grace window) MUST fire under BOTH skip and run_once.
    const onTimeExactSkip = evaluateCronMisfire({
      expression: "0 * * * *",
      timezone: "UTC",
      misfire: "skip",
      scheduledFor: now,
      now,
    });
    expect(onTimeExactSkip.shouldFireNow).toBe(true);
    expect(onTimeExactSkip.nextRunAt.toISOString()).toBe("2026-12-07T13:00:00.000Z");

    const onTimeGraceSkip = evaluateCronMisfire({
      expression: "0 * * * *",
      timezone: "UTC",
      misfire: "skip",
      scheduledFor: new Date("2026-12-07T11:59:30.000Z"),
      now,
    });
    expect(onTimeGraceSkip.shouldFireNow).toBe(true);

    // Genuinely overdue runs (> grace window) respect skip vs run_once.
    const skipped = evaluateCronMisfire({
      expression: "0 * * * *",
      timezone: "UTC",
      misfire: "skip",
      scheduledFor: pastDue,
      now,
    });
    expect(skipped.shouldFireNow).toBe(false);
    expect(skipped.nextRunAt.toISOString()).toBe("2026-12-07T13:00:00.000Z");

    const runOnce = evaluateCronMisfire({
      expression: "0 * * * *",
      timezone: "UTC",
      misfire: "run_once",
      scheduledFor: pastDue,
      now,
    });
    expect(runOnce.shouldFireNow).toBe(true);
    expect(runOnce.nextRunAt.toISOString()).toBe("2026-12-07T13:00:00.000Z");

    const future = new Date("2026-12-07T13:00:00.000Z");
    const notDue = evaluateCronMisfire({
      expression: "0 * * * *",
      timezone: "UTC",
      misfire: "run_once",
      scheduledFor: future,
      now,
    });
    expect(notDue.shouldFireNow).toBe(false);
    expect(notDue.nextRunAt.toISOString()).toBe("2026-12-07T13:00:00.000Z");
  });
});
