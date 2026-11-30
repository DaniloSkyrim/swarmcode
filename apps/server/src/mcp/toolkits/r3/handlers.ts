import { OrchestratorMcpFailure } from "@t3tools/contracts";
import { formatThreadLink } from "@t3tools/shared/threadLinks";
import * as Effect from "effect/Effect";

import * as ThreadMove from "../../../r3/ThreadMove.ts";
import * as McpToolAccess from "../../McpToolAccess.ts";
import { R3Toolkit } from "./tools.ts";

const refused = (error: { readonly message: string }) =>
  new OrchestratorMcpFailure({ code: "invalid_request", message: error.message });

export const layer = McpToolAccess.toLayer(R3Toolkit, {
  t3_thread_move: McpToolAccess.writesEnvironment((input) =>
    Effect.gen(function* () {
      const moves = yield* ThreadMove.ThreadMove;
      const result = yield* moves.move(input).pipe(Effect.mapError(refused));
      return {
        ...result,
        link: formatThreadLink({
          environmentId: result.targetEnvironmentId,
          threadId: result.targetThreadId,
        }),
      };
    }),
  ),
  // The calling machine's link must have full access: the thread lands in its own modes.
  t3_thread_move_receive: McpToolAccess.writesEnvironment(
    (input) =>
      Effect.flatMap(ThreadMove.ThreadMove, (moves) =>
        moves.receive(input).pipe(Effect.mapError(refused)),
      ),
    { linkedCallers: "allowed" },
  ),
});
