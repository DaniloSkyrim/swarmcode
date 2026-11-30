import { useAtomMount } from "@effect/atom-react";
import { offersLinkedEnvironments } from "@t3tools/client-runtime/link-request";
import type { ScopedThreadRef } from "@t3tools/contracts";
import { Atom } from "effect/reactivity";

import { appAtomRegistry } from "~/rpc/atomRegistry";
import { moveThreadToMachinePermissionAtom } from "~/state/bots";
import { readThreadShell } from "~/state/entities";
import { peerLinkEnvironment } from "~/state/peerLinks";
import { environmentPresentations, environmentSummaries } from "~/state/presentation";

import { canMoveThreadToMachine } from "./threadMove.logic";

/** Connected environments this client may move threads from that link to another machine. */
const movableThreadEnvironmentsAtom = Atom.make((get) => {
  const configs = get(environmentPresentations.serverConfigsAtom);
  return new Set(
    get(environmentSummaries.connectedEnvironmentIdsAtom).filter((environmentId) => {
      if (!offersLinkedEnvironments(configs.get(environmentId))) return false;
      if (!get(moveThreadToMachinePermissionAtom(environmentId))) return false;
      const names = get(peerLinkEnvironment.names({ environmentId, input: {} }));
      return names._tag === "Success" && names.value.links.length > 0;
    }),
  );
}).pipe(Atom.withLabel("r3:thread-move:environments"));

/** Keeps link names loaded for a thread menu's host, which reads them only when the menu opens. */
export function useThreadMoveAvailability(): void {
  useAtomMount(movableThreadEnvironmentsAtom);
}

export function readCanMoveThreadToMachine(threadRef: ScopedThreadRef): boolean {
  return canMoveThreadToMachine(
    readThreadShell(threadRef),
    appAtomRegistry.get(movableThreadEnvironmentsAtom),
  );
}

export const moveThreadDialogThreadAtom = Atom.make<ScopedThreadRef | null>(null).pipe(
  Atom.keepAlive,
  Atom.withLabel("r3:thread-move:dialog-thread"),
);

export function openMoveThreadDialog(threadRef: ScopedThreadRef): void {
  appAtomRegistry.set(moveThreadDialogThreadAtom, threadRef);
}
