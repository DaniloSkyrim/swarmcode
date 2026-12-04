import { WS_METHODS } from "@t3tools/contracts";
import * as Effect from "effect/Effect";

import * as ProcessRunner from "../../processRunner.ts";
import * as R3MoveIn from "./R3MoveIn.ts";

/** `r3.moveIn.*` and `r3.t3Autostart.set`; the RPC group's middleware authorizes each call. */
export const makeR3MoveInRpcHandlers = Effect.gen(function* () {
  const moveIn = yield* R3MoveIn.make.pipe(Effect.provide(ProcessRunner.layer));
  return {
    [WS_METHODS.r3MoveInGet]: () => moveIn.get,
    [WS_METHODS.r3MoveInAcknowledge]: (input: { readonly stopT3Autostart: boolean }) =>
      moveIn.acknowledge(input),
    [WS_METHODS.r3T3AutostartSet]: (input: { readonly enabled: boolean }) =>
      moveIn.setT3Autostart(input),
  };
});
