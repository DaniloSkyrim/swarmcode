import type { OrchestrationV2ServerCommand, ThreadId } from "@t3tools/contracts";

type MoveState =
  | { readonly state: "moving" }
  | { readonly state: "moved"; readonly label: string; readonly link: string };

/**
 * Threads that moved to another machine, or are moving now. The orchestrator asks it before a
 * command that would start or answer work, so a moved thread stays read-only here. A module
 * value, like the update drain, because the orchestrator has no R3 service to read it from.
 */
const moves = new Map<ThreadId, MoveState>();

export const threadMoves = {
  /** Holds new work off the thread while it moves; false when it is moving or moved already. */
  begin(threadId: ThreadId): boolean {
    if (moves.has(threadId)) return false;
    moves.set(threadId, { state: "moving" });
    return true;
  },
  abandon(threadId: ThreadId) {
    if (moves.get(threadId)?.state === "moving") moves.delete(threadId);
  },
  moved(threadId: ThreadId, target: { readonly label: string; readonly link: string }) {
    moves.set(threadId, { state: "moved", ...target });
  },
  get: (threadId: ThreadId) => moves.get(threadId),
  /** For tests only: forget every move. */
  reset() {
    moves.clear();
  },
};

/** The thread a command would start or answer work in, for the commands a moved thread refuses. */
function workThreadId(command: OrchestrationV2ServerCommand): ThreadId | undefined {
  switch (command.type) {
    case "message.dispatch":
    case "thread.guest-message.submit":
    case "prepared-run.release":
    case "prepared-run.retry":
    case "runtime-request.respond":
    case "queued-run.start":
    case "queue.resume":
    case "queued-message.promote-to-steer":
    case "checkpoint.rollback":
      return command.threadId;
    case "thread.merge_back":
      return command.targetThreadId;
    case "delegated_task.request":
      return command.parentThreadId;
    default:
      return undefined;
  }
}

/** Why the orchestrator refuses `command`, or undefined. Forks stay allowed: they continue here. */
export function movedThreadRefusal(command: OrchestrationV2ServerCommand): string | undefined {
  const threadId = workThreadId(command);
  const move = threadId === undefined ? undefined : moves.get(threadId);
  if (move === undefined) return undefined;
  return move.state === "moving"
    ? "This thread is moving to another machine. Wait for the move to finish."
    : `This thread moved to ${move.label} and is read-only here. Continue it there (${move.link}), or fork it to keep working here.`;
}
