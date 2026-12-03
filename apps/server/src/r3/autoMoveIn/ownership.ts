import * as Effect from "effect/Effect";
import * as Option from "effect/Option";

import * as ServerOwnership from "../../serverOwnership.ts";
import { readPersistedServerRuntimeState } from "../../serverRuntimeState.ts";

/**
 * The server's ownership lock, with one plain line when another server holds the home. R3 runs on
 * T3 Code's home, so that is usually T3 Code itself. The error and its exit code are unchanged.
 */
export const acquireR3ServerOwnership = Effect.fn("R3AutoMoveIn.acquireOwnership")(function* (
  statePath: string,
) {
  return yield* ServerOwnership.acquireServerOwnership(statePath).pipe(
    Effect.catchTags({
      ServerAlreadyRunningError: (error) =>
        readPersistedServerRuntimeState(statePath).pipe(
          Effect.orElseSucceed(() => Option.none()),
          Effect.flatMap((owner) =>
            Effect.logError(
              `T3 Code is running on ${error.stateDir}${Option.isSome(owner) ? ` (pid ${owner.value.pid})` : ""}. Quit T3 Code or stop its background service, then start R3 Code again.`,
            ),
          ),
          Effect.andThen(Effect.fail(error)),
        ),
    }),
  );
});
