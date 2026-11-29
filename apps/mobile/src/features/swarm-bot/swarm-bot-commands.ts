// Fork: runs a Swarm Bot command and says what failed, in one place for every screen.
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
  type AtomCommandResult,
} from "@t3tools/client-runtime/state/runtime";

import * as Dialog from "../../components/ui/Dialog";

/** The value on success; null after telling the user why it failed. */
export async function settleSwarmBotCommand<A, E>(
  command: Promise<AtomCommandResult<A, E>>,
  failureTitle: string,
): Promise<A | null> {
  const result = await command;
  if (result._tag === "Success") return result.value;
  if (!isAtomCommandInterrupted(result)) {
    const error = squashAtomCommandFailure(result);
    Dialog.alert(failureTitle, error instanceof Error ? error.message : String(error));
  }
  return null;
}
