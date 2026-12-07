// @effect-diagnostics globalDate:off - Intl.DateTimeFormat operates on JS Date instances.
import type { AgyBotCronMisfirePolicy } from "@t3tools/contracts";
import * as Schema from "effect/Schema";

export class CronExpressionError extends Schema.TaggedError<CronExpressionError>()(
  "CronExpressionError",
  {
    message: Schema.String,
  },
) {}

export interface ParsedCronExpression {
  readonly expression: string;
  readonly minutes: ReadonlySet<number>;
  readonly hours: ReadonlySet<number>;
  readonly daysOfMonth: ReadonlySet<number>;
  readonly months: ReadonlySet<number>;
  readonly daysOfWeek: ReadonlySet<number>;
  readonly dayOfMonthWildcard: boolean;
  readonly dayOfWeekWildcard: boolean;
}

const SHORTCUTS: Readonly<Record<string, string>> = {
  "@yearly": "0 0 1 1 *",
  "@annually": "0 0 1 1 *",
  "@monthly": "0 0 1 * *",
  "@weekly": "0 0 * * 0",
  "@daily": "0 0 * * *",
  "@midnight": "0 0 * * *",
  "@hourly": "0 * * * *",
};

const MONTH_NAMES: Readonly<Record<string, number>> = {
  jan: 1,
  feb: 2,
  mar: 3,
  apr: 4,
  may: 5,
  jun: 6,
  jul: 7,
  aug: 8,
  sep: 9,
  oct: 10,
  nov: 11,
  dec: 12,
};

const WEEKDAY_NAMES: Readonly<Record<string, number>> = {
  sun: 0,
  mon: 1,
  tue: 2,
  wed: 3,
  thu: 4,
  fri: 5,
  sat: 6,
};

const WEEKDAY_SHORT_TO_INDEX: Readonly<Record<string, number>> = {
  Sun: 0,
  Mon: 1,
  Tue: 2,
  Wed: 3,
  Thu: 4,
  Fri: 5,
  Sat: 6,
};

function parseNumericToken(
  raw: string,
  min: number,
  max: number,
  names?: Readonly<Record<string, number>>,
  normalizeSevenToZero = false,
): number {
  const lower = raw.trim().toLowerCase();
  if (lower.length === 0) {
    throw new CronExpressionError({ message: `Empty value in cron field "${raw}".` });
  }
  let value: number;
  if (names !== undefined && Object.hasOwn(names, lower)) {
    value = names[lower]!;
  } else if (/^\d+$/.test(lower)) {
    value = Number(lower);
  } else {
    throw new CronExpressionError({ message: `Invalid token "${raw}" in cron expression.` });
  }
  if (normalizeSevenToZero && value === 7) {
    value = 0;
  }
  if (!Number.isInteger(value) || value < min || value > max) {
    throw new CronExpressionError({ message: `Value "${raw}" out of range [${min}, ${max}].` });
  }
  return value;
}

function parseField(
  field: string,
  min: number,
  max: number,
  options?: {
    readonly names?: Readonly<Record<string, number>>;
    readonly normalizeSevenToZero?: boolean;
  },
): { readonly values: Set<number>; readonly isWildcard: boolean } {
  const trimmed = field.trim();
  if (trimmed.length === 0) {
    throw new CronExpressionError({ message: "Cron field cannot be empty." });
  }
  const values = new Set<number>();
  const isWildcard = trimmed === "*";
  const parts = trimmed.split(",");

  for (const part of parts) {
    if (part.length === 0) {
      throw new CronExpressionError({ message: `Empty list segment in cron field "${field}".` });
    }
    const stepSplit = part.split("/");
    if (stepSplit.length > 2) {
      throw new CronExpressionError({
        message: `Invalid step syntax "${part}" in cron field "${field}".`,
      });
    }
    const base = stepSplit[0]!;
    let step = 1;
    if (stepSplit.length === 2) {
      const stepRaw = stepSplit[1]!;
      if (!/^\d+$/.test(stepRaw)) {
        throw new CronExpressionError({
          message: `Invalid step "${stepRaw}" in cron field "${field}".`,
        });
      }
      step = Number(stepRaw);
      if (!Number.isInteger(step) || step <= 0) {
        throw new CronExpressionError({
          message: `Step must be positive in cron field "${field}".`,
        });
      }
    }

    let rangeStart: number;
    let rangeEnd: number;
    if (base === "*") {
      rangeStart = min;
      rangeEnd = max;
    } else if (base.includes("-")) {
      const rangeSplit = base.split("-");
      if (rangeSplit.length !== 2) {
        throw new CronExpressionError({
          message: `Invalid range "${base}" in cron field "${field}".`,
        });
      }
      const rawStart = rangeSplit[0]!;
      const rawEnd = rangeSplit[1]!;
      rangeStart = parseNumericToken(
        rawStart,
        min,
        options?.normalizeSevenToZero ? 7 : max,
        options?.names,
        false,
      );
      rangeEnd = parseNumericToken(
        rawEnd,
        min,
        options?.normalizeSevenToZero ? 7 : max,
        options?.names,
        false,
      );
      if (options?.normalizeSevenToZero && rangeStart === 7) {
        rangeStart = 0;
        if (rangeEnd === 7) rangeEnd = 0;
      }
      if (rangeStart > rangeEnd) {
        throw new CronExpressionError({
          message: `Range start ${rangeStart} exceeds end ${rangeEnd} in cron field "${field}".`,
        });
      }
    } else {
      const single = parseNumericToken(
        base,
        min,
        options?.normalizeSevenToZero ? 7 : max,
        options?.names,
        options?.normalizeSevenToZero === true,
      );
      rangeStart = single;
      rangeEnd = stepSplit.length === 2 ? max : single;
    }

    for (let v = rangeStart; v <= rangeEnd; v += step) {
      values.add(options?.normalizeSevenToZero && v === 7 ? 0 : v);
    }
  }

  if (values.size === 0) {
    throw new CronExpressionError({ message: `Cron field "${field}" matched no valid values.` });
  }
  return { values, isWildcard };
}

export function parseCronExpression(raw: string): ParsedCronExpression {
  const trimmed = raw.trim();
  const expanded = SHORTCUTS[trimmed.toLowerCase()] ?? trimmed;
  const fields = expanded.split(/\s+/);
  if (fields.length !== 5) {
    throw new CronExpressionError({
      message: `Expected a 5-field cron expression (minute hour dom month dow), got "${raw}".`,
    });
  }
  const minutes = parseField(fields[0]!, 0, 59);
  const hours = parseField(fields[1]!, 0, 23);
  const daysOfMonth = parseField(fields[2]!, 1, 31);
  const months = parseField(fields[3]!, 1, 12, { names: MONTH_NAMES });
  const daysOfWeek = parseField(fields[4]!, 0, 6, {
    names: WEEKDAY_NAMES,
    normalizeSevenToZero: true,
  });

  return {
    expression: expanded,
    minutes: minutes.values,
    hours: hours.values,
    daysOfMonth: daysOfMonth.values,
    months: months.values,
    daysOfWeek: daysOfWeek.values,
    dayOfMonthWildcard: daysOfMonth.isWildcard,
    dayOfWeekWildcard: daysOfWeek.isWildcard,
  };
}

const formatterCache = new Map<string, Intl.DateTimeFormat>();

function getTimezoneFormatter(timezone: string): Intl.DateTimeFormat {
  const trimmed = timezone.trim();
  const cached = formatterCache.get(trimmed);
  if (cached !== undefined) return cached;
  try {
    const formatter = new Intl.DateTimeFormat("en-US", {
      timeZone: trimmed,
      year: "numeric",
      month: "numeric",
      day: "numeric",
      hour: "numeric",
      minute: "numeric",
      weekday: "short",
      hourCycle: "h23",
    });
    if (formatterCache.size >= 128) formatterCache.clear();
    formatterCache.set(trimmed, formatter);
    return formatter;
  } catch {
    throw new CronExpressionError({ message: `Invalid IANA timezone "${timezone}".` });
  }
}

export function assertValidTimezone(timezone: string): void {
  getTimezoneFormatter(timezone);
}

interface ZonedParts {
  readonly year: number;
  readonly month: number;
  readonly day: number;
  readonly hour: number;
  readonly minute: number;
  readonly weekday: number;
}

function zonedPartsOf(date: Date, formatter: Intl.DateTimeFormat): ZonedParts {
  let year = 0;
  let month = 0;
  let day = 0;
  let hour = 0;
  let minute = 0;
  let weekday = 0;
  for (const part of formatter.formatToParts(date)) {
    if (part.type === "year") year = Number(part.value);
    else if (part.type === "month") month = Number(part.value);
    else if (part.type === "day") day = Number(part.value);
    else if (part.type === "hour") hour = Number(part.value) % 24;
    else if (part.type === "minute") minute = Number(part.value);
    else if (part.type === "weekday") weekday = WEEKDAY_SHORT_TO_INDEX[part.value] ?? 0;
  }
  return { year, month, day, hour, minute, weekday };
}

function matchesDay(parsed: ParsedCronExpression, dom: number, dow: number): boolean {
  const domMatch = parsed.daysOfMonth.has(dom);
  const dowMatch = parsed.daysOfWeek.has(dow);
  if (!parsed.dayOfMonthWildcard && !parsed.dayOfWeekWildcard) {
    return domMatch || dowMatch;
  }
  return domMatch && dowMatch;
}

export function matchesCronAt(parsed: ParsedCronExpression, timezone: string, date: Date): boolean {
  const formatter = getTimezoneFormatter(timezone);
  const parts = zonedPartsOf(date, formatter);
  return (
    parsed.months.has(parts.month) &&
    matchesDay(parsed, parts.day, parts.weekday) &&
    parsed.hours.has(parts.hour) &&
    parsed.minutes.has(parts.minute)
  );
}

const MINUTE_MS = 60_000;
const HOUR_MS = 60 * MINUTE_MS;
const DAY_MS = 24 * HOUR_MS;
const FOUR_YEARS_MS = 4 * 366 * DAY_MS;

export const DEFAULT_CRON_ON_TIME_GRACE_MS = 60_000;

function advanceToNextDay(candidateMs: number, parts: ZonedParts): number {
  if (parts.hour < 23) {
    // Jump near 23:00 local time (or 00:00 on a 23-hour spring-forward day) without ever overshooting midnight.
    const next = candidateMs + (23 - parts.hour) * HOUR_MS - parts.minute * MINUTE_MS;
    return next > candidateMs ? next : candidateMs + HOUR_MS;
  }
  const minutesToMidnight = Math.max(1, 60 - parts.minute);
  return candidateMs + minutesToMidnight * MINUTE_MS;
}

/**
 * Computes the strictly-next instant after `after` matching the 5-field cron expression in `timezone`.
 * Uses DST-safe forward stepping with coarse jumps across non-matching hours/days/months.
 */
export function computeNextCronRun(expression: string, timezone: string, after: Date): Date {
  const parsed = parseCronExpression(expression);
  const formatter = getTimezoneFormatter(timezone);
  // Start on the next whole minute strictly after `after`.
  let cursorMs = Math.floor(after.getTime() / MINUTE_MS) * MINUTE_MS + MINUTE_MS;
  const deadlineMs = cursorMs + FOUR_YEARS_MS;

  while (cursorMs <= deadlineMs) {
    const candidate = new Date(cursorMs);
    const parts = zonedPartsOf(candidate, formatter);

    if (!parsed.months.has(parts.month)) {
      if (parts.day <= 26) {
        // Every calendar month has at least 28 days, so jumping to day ~26 never crosses into the next month.
        cursorMs += (26 - parts.day) * DAY_MS;
        cursorMs = Math.floor(cursorMs / MINUTE_MS) * MINUTE_MS;
        if (cursorMs <= candidate.getTime()) {
          cursorMs = advanceToNextDay(candidate.getTime(), parts);
        }
      } else {
        cursorMs = advanceToNextDay(candidate.getTime(), parts);
      }
      continue;
    }

    if (!matchesDay(parsed, parts.day, parts.weekday)) {
      cursorMs = advanceToNextDay(candidate.getTime(), parts);
      continue;
    }

    if (!parsed.hours.has(parts.hour)) {
      const minutesToNextHour = 60 - parts.minute;
      cursorMs += Math.max(1, minutesToNextHour) * MINUTE_MS;
      continue;
    }

    if (!parsed.minutes.has(parts.minute)) {
      cursorMs += MINUTE_MS;
      continue;
    }

    return candidate;
  }

  throw new CronExpressionError({
    message: `Cron expression "${expression}" did not match any time within 4 years in timezone "${timezone}".`,
  });
}

export function evaluateCronMisfire(input: {
  readonly expression: string;
  readonly timezone: string;
  readonly misfire: AgyBotCronMisfirePolicy;
  readonly scheduledFor: Date;
  readonly now: Date;
  readonly onTimeGraceMs?: number | undefined;
}): { readonly shouldFireNow: boolean; readonly nextRunAt: Date } {
  const { expression, timezone, misfire, scheduledFor, now } = input;
  const latenessMs = now.getTime() - scheduledFor.getTime();
  if (latenessMs < 0) {
    return { shouldFireNow: false, nextRunAt: scheduledFor };
  }
  const graceMs = Math.max(0, input.onTimeGraceMs ?? DEFAULT_CRON_ON_TIME_GRACE_MS);
  const nextRunAt = computeNextCronRun(expression, timezone, now);
  if (latenessMs <= graceMs) {
    return { shouldFireNow: true, nextRunAt };
  }
  return {
    shouldFireNow: misfire === "run_once",
    nextRunAt,
  };
}
