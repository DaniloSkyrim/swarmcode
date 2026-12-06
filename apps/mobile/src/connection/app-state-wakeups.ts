import type { Wakeups } from "@t3tools/client-runtime/connection";

const MOBILE_LONG_BACKGROUND_AFTER_MS = 10_000;

export type MobileApplicationActiveWakeup = Extract<
  Wakeups.ConnectionWakeup,
  "application-active-probe" | "application-active-long"
>;

export function mobileApplicationActiveWakeup(
  backgroundedAtMs: number | null,
  activeAtMs: number,
  nativeBackgroundDurationMs?: number | null,
): MobileApplicationActiveWakeup | null {
  // Prefer the native background duration recorded synchronously when iOS entered background,
  // because a queued JS `background` callback can run milliseconds before `active` on resume.
  if (
    nativeBackgroundDurationMs !== undefined &&
    nativeBackgroundDurationMs !== null &&
    Number.isFinite(nativeBackgroundDurationMs) &&
    nativeBackgroundDurationMs >= 0
  ) {
    return nativeBackgroundDurationMs >= MOBILE_LONG_BACKGROUND_AFTER_MS
      ? "application-active-long"
      : "application-active-probe";
  }
  // iOS goes inactive without suspending for Control Center, alerts, and the app switcher.
  if (backgroundedAtMs === null) return null;
  return activeAtMs - backgroundedAtMs >= MOBILE_LONG_BACKGROUND_AFTER_MS
    ? "application-active-long"
    : "application-active-probe";
}
