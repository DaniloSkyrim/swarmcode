import * as Effect from "effect/Effect";

import * as DesktopHomeOwner from "../backend/DesktopHomeOwner.ts";

/**
 * What R3 does when its backend finds the home owned (exit 78). Only a held lock is T3 Code
 * running, which the startup check waits out, so only then does R3 relaunch into it. An older
 * service or a pre-lock owner exits 78 without the lock; relaunching on those would loop forever.
 */
export const whenHomeLocked = <R>(
  relaunch: Effect.Effect<void, never, R>,
  otherwise: Effect.Effect<void, never, R>,
) =>
  DesktopHomeOwner.isHomeOwnershipLocked().pipe(
    Effect.flatMap((locked) => (locked ? relaunch : otherwise)),
  );
