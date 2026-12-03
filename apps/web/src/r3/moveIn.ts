import {
  createEnvironmentGuardedRpcQueryAtomFamily,
  createEnvironmentRpcCommand,
} from "@t3tools/client-runtime/state/runtime";
import { WS_METHODS, type EnvironmentId, type R3MoveInView } from "@t3tools/contracts";
import { Atom } from "effect/reactivity";

import { connectionAtomRuntime } from "../connection/runtime";

/** What a server moved in from R3's old data dir, or null when it never did. */
export const r3MoveInViewAtom = createEnvironmentGuardedRpcQueryAtomFamily(connectionAtomRuntime, {
  label: "environment-data:r3:move-in",
  tag: WS_METHODS.r3MoveInGet,
  staleTimeMs: 5 * 60_000,
});

export const r3MoveInAcknowledge = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "environment-data:r3:move-in-acknowledge",
  tag: WS_METHODS.r3MoveInAcknowledge,
});

export const r3T3AutostartSet = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "environment-data:r3:t3-autostart",
  tag: WS_METHODS.r3T3AutostartSet,
});

/** The environment whose move-in notice Settings reopened. */
export const r3MoveInReviewAtom = Atom.make<EnvironmentId | null>(null).pipe(
  Atom.keepAlive,
  Atom.withLabel("r3-move-in-review"),
);

/** The notice shows once, after a finished move-in nobody has acknowledged. */
export const isR3MoveInNoticeDue = (view: R3MoveInView | null): view is R3MoveInView =>
  view !== null && view.record.status === "done" && view.record.acknowledgedAt === null;

/** Startup entries R3 can switch; `manual` ones need the user. */
export const switchableT3Autostart = (view: R3MoveInView) =>
  view.t3Autostart.entries.filter((entry) => entry.state !== "manual");
