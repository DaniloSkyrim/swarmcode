import type { ServerSelfUpdateCapability } from "@t3tools/contracts";
import * as Effect from "effect/Effect";

import { isR3ServerBuild } from "./cliIsolation.ts";

/**
 * A boot-service update installs official `t3` from T3 Code's release feed, which would replace R3
 * on its own T3 home. R3 updates only from R3 releases (its desktop app's updater, or
 * `pnpm r3:install-linux`), so an R3 server never offers that update to a phone or browser.
 */
export const r3SelfUpdateCapability = Effect.fn("r3.selfUpdateCapability")(function* (
  capability: ServerSelfUpdateCapability | null,
) {
  return capability === "boot-service" && (yield* isR3ServerBuild()) ? null : capability;
});
