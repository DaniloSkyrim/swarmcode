import { scopeThreadRef, scopedThreadKey } from "@t3tools/client-runtime/environment";
import type { ScopedThreadRef } from "@t3tools/contracts";
import * as Option from "effect/Option";
import { AsyncResult } from "effect/reactivity";

import { openSideThread } from "~/lib/sideChatPane";
import { useRightPanelStore } from "~/rightPanelStore";
import { appAtomRegistry } from "~/rpc/atomRegistry";
import { agySwarmEnvironment } from "~/state/agySwarm";
import { nextNeedsInputMember } from "./swarmBoard.logic";

const AUTO_OPENED_KEY = "t3code:swarm-auto-opened:v1";
const AUTO_OPENED_LIMIT = 200;
const JUMP_WAIT_MS = 3_000;
const STORAGE_UNAVAILABLE = Symbol("storage-unavailable");

let autoOpenedCache: Set<string> | null = null;
let lastAutoOpenedRaw: string | null | typeof STORAGE_UNAVAILABLE = null;
let pendingJump: { readonly threadKey: string; readonly cancel: () => void } | null = null;

function readAutoOpenedSet(): Set<string> {
  let raw: string | null | typeof STORAGE_UNAVAILABLE;
  try {
    raw = localStorage.getItem(AUTO_OPENED_KEY);
  } catch {
    raw = STORAGE_UNAVAILABLE;
  }
  if (autoOpenedCache !== null && raw === lastAutoOpenedRaw) {
    return autoOpenedCache;
  }
  lastAutoOpenedRaw = raw;
  if (raw === STORAGE_UNAVAILABLE) {
    autoOpenedCache ??= new Set();
    return autoOpenedCache;
  }
  try {
    const parsed: unknown = JSON.parse(raw ?? "[]");
    autoOpenedCache = new Set(
      Array.isArray(parsed)
        ? parsed.filter((entry): entry is string => typeof entry === "string")
        : [],
    );
  } catch {
    autoOpenedCache = new Set();
  }
  return autoOpenedCache;
}

/** Whether the board already opened itself for this thread, here or in an earlier session. */
export function swarmAutoOpened(threadRef: ScopedThreadRef): boolean {
  return readAutoOpenedSet().has(scopedThreadKey(threadRef));
}

export function markSwarmAutoOpened(threadRef: ScopedThreadRef): void {
  const key = scopedThreadKey(threadRef);
  const known = readAutoOpenedSet();
  if (known.has(key)) return;
  known.add(key);
  while (known.size > AUTO_OPENED_LIMIT) {
    const oldest = known.values().next().value;
    if (oldest === undefined) break;
    known.delete(oldest);
  }
  try {
    const serialized = JSON.stringify([...known]);
    localStorage.setItem(AUTO_OPENED_KEY, serialized);
    lastAutoOpenedRaw = serialized;
  } catch {
    // Storage can be blocked; keep the in-memory set for this session.
    lastAutoOpenedRaw = STORAGE_UNAVAILABLE;
  }
}

/** Opens (or focuses) the thread's swarm board in its right panel. */
export function openSwarmSurface(threadRef: ScopedThreadRef): void {
  markSwarmAutoOpened(threadRef);
  useRightPanelStore.getState().open(threadRef, "swarm");
}

function openNeedsInputOrBoard(
  threadRef: ScopedThreadRef,
  navigate: (target: ScopedThreadRef) => void,
  swarm: { readonly members: Parameters<typeof nextNeedsInputMember>[0] } | null,
): boolean {
  const target = swarm ? nextNeedsInputMember(swarm.members, threadRef.threadId) : null;
  if (target === null) {
    openSwarmSurface(threadRef);
    return false;
  }
  openSideThread({
    threadRef: scopeThreadRef(threadRef.environmentId, target.threadId),
    panelRef: threadRef,
    intent: "primary",
    navigate,
  });
  return true;
}

/** Cancels a pending deferred jump wait (scoped to `threadKey` when provided). */
export function cancelPendingSwarmJump(threadKey?: string): void {
  if (pendingJump === null) return;
  if (threadKey !== undefined && pendingJump.threadKey !== threadKey) return;
  pendingJump.cancel();
}

/**
 * Jumps directly to the next swarm member awaiting user input; if none is waiting,
 * opens the swarm board instead so the user can inspect member states.
 */
export function jumpToNextNeedsInputMember(
  threadRef: ScopedThreadRef,
  navigate: (target: ScopedThreadRef) => void,
): boolean {
  cancelPendingSwarmJump();
  const threadKey = scopedThreadKey(threadRef);
  const atom = agySwarmEnvironment.swarm({
    environmentId: threadRef.environmentId,
    input: { threadId: threadRef.threadId },
  });
  const current = appAtomRegistry.get(atom);
  if (!AsyncResult.isInitial(current)) {
    const swarm = Option.getOrUndefined(AsyncResult.value(current)) ?? null;
    return openNeedsInputOrBoard(threadRef, navigate, swarm);
  }
  // When the swarm panel has been closed past idleTtlMs, wait briefly for the first snapshot.
  let settled = false;
  let jumped = false;
  let unsubscribe = () => {};
  const cancel = () => {
    if (settled) return;
    settled = true;
    window.clearTimeout(timer);
    unsubscribe();
    if (pendingJump?.cancel === cancel) pendingJump = null;
  };
  const finish = (
    swarm: { readonly members: Parameters<typeof nextNeedsInputMember>[0] } | null,
  ) => {
    if (settled) return;
    cancel();
    jumped = openNeedsInputOrBoard(threadRef, navigate, swarm);
  };
  pendingJump = { threadKey, cancel };
  const timer = window.setTimeout(() => finish(null), JUMP_WAIT_MS);
  unsubscribe = appAtomRegistry.subscribe(
    atom,
    (next) => {
      if (AsyncResult.isInitial(next)) return;
      finish(Option.getOrUndefined(AsyncResult.value(next)) ?? null);
    },
    { immediate: true },
  );
  if (settled) unsubscribe();
  return jumped;
}
