import { useAtomValue } from "@effect/atom-react";
import type { DesktopEnvironmentBootstrap } from "@t3tools/contracts";
import { Atom } from "effect/reactivity";

import { readDesktopSecondaryBootstraps } from "./desktopLocal";

const DESKTOP_LOCAL_BOOTSTRAPS_CHANGED_EVENT = "t3:local-environment-bootstraps-changed";

/**
 * Driven by push notifications from desktop preload whenever backend pool
 * membership, readiness, or bootstrap tokens change; failed reads retain the
 * latest successful snapshot while empty reads clear it.
 */
const desktopLocalBootstrapsAtom = Atom.make((get) => {
  if (typeof window !== "undefined") {
    const onChanged = () => {
      get.setSelf(readDesktopSecondaryBootstraps());
    };
    window.addEventListener(DESKTOP_LOCAL_BOOTSTRAPS_CHANGED_EVENT, onChanged);
    get.addFinalizer(() => {
      window.removeEventListener(DESKTOP_LOCAL_BOOTSTRAPS_CHANGED_EVENT, onChanged);
    });
  }
  return readDesktopSecondaryBootstraps();
}).pipe(Atom.withLabel("desktop-local-bootstraps"));

export function useDesktopLocalBootstraps(): ReadonlyArray<DesktopEnvironmentBootstrap> {
  return useAtomValue(desktopLocalBootstrapsAtom);
}
