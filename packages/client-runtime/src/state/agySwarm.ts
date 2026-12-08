// Fork: the swarm board of a thread and environment-wide active swarm state.
// Kept apart from the upstream state modules so merges stay clean.
import {
  AGY_WS_METHODS,
  type AgyActiveSwarmsSnapshot,
  type AgySwarmMember,
  type AgySwarmPost,
  type AgySwarmSnapshot,
  type EnvironmentId,
  type ThreadId,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Stream from "effect/Stream";
import { AsyncResult, Atom } from "effect/reactivity";

import type { EnvironmentRegistry } from "../connection/registry.ts";
import { requestInSession, subscribeDynamicWithSession } from "../rpc/client.ts";
import type { RpcSession } from "../rpc/session.ts";
import {
  createEnvironmentRpcCommand,
  createEnvironmentRpcSubscriptionAtomFamily,
  createEnvironmentSubscriptionAtomFamily,
} from "./runtime.ts";

const EMPTY_ACTIVE_SWARMS: ReadonlyMap<string, string> = new Map();

function activeSwarmKey(thread: {
  readonly environmentId: EnvironmentId;
  readonly id: ThreadId;
}): string {
  return `${thread.environmentId}:${thread.id}`;
}

export function activeSwarmEnvironmentIdsKey(environmentIds: Iterable<EnvironmentId>): string {
  const unique = [...new Set(environmentIds)].sort();
  return JSON.stringify(unique);
}

export function hasActiveSwarm(
  activeSwarms: ReadonlyMap<string, string> | undefined,
  thread: { readonly environmentId: EnvironmentId; readonly id: ThreadId },
): boolean {
  return activeSwarms?.has(activeSwarmKey(thread)) === true;
}

export function extractActiveSwarmStartedAt(
  result: AsyncResult.AsyncResult<AgyActiveSwarmsSnapshot, unknown>,
  threadId: ThreadId,
): string | null {
  const snapshot = Option.getOrUndefined(AsyncResult.value(result));
  if (snapshot === undefined) return null;
  for (const entry of snapshot.active) {
    if (entry.threadId === threadId) return entry.startedAt;
  }
  return null;
}

function mapsEqual(left: ReadonlyMap<string, string>, right: ReadonlyMap<string, string>): boolean {
  if (left.size !== right.size) return false;
  for (const [key, value] of left) {
    if (right.get(key) !== value) return false;
  }
  return true;
}

export interface MergeDeltaSwarmSnapshotResult {
  readonly snapshot: AgySwarmSnapshot | null;
  readonly needsResync: boolean;
}

function rehydrateMembersByName(
  previous: AgySwarmSnapshot | null,
  next: AgySwarmSnapshot,
): { readonly members: ReadonlyArray<AgySwarmMember>; readonly missingBrief: boolean } {
  const sameSwarm = previous !== null && previous.id === next.id;
  const previousBriefByName = new Map<string, string>();
  if (sameSwarm) {
    for (const member of previous.members) {
      if (member.briefOmitted === true || member.brief === null) {
        continue;
      }
      previousBriefByName.set(member.name, member.brief);
    }
  }
  let missingBrief = false;
  const members = next.members.map((member): AgySwarmMember => {
    if (member.briefOmitted !== true) {
      return member;
    }
    const { briefOmitted: _omitted, ...rest } = member;
    const prevBrief = sameSwarm ? previousBriefByName.get(member.name) : undefined;
    if (prevBrief !== undefined && prevBrief !== null) {
      return { ...rest, brief: prevBrief };
    }
    missingBrief = true;
    return { ...rest, brief: null, briefOmitted: true };
  });
  return { members, missingBrief };
}

function isStrictlyIncreasingPosts(posts: ReadonlyArray<AgySwarmPost>): boolean {
  for (let i = 1; i < posts.length; i += 1) {
    if (posts[i]!.seq <= posts[i - 1]!.seq) return false;
  }
  return true;
}

function appendPostsDedup(
  existing: ReadonlyArray<AgySwarmPost>,
  delta: ReadonlyArray<AgySwarmPost>,
): ReadonlyArray<AgySwarmPost> {
  if (delta.length === 0) return existing;
  const lastExisting = existing.at(-1);
  if (
    (lastExisting === undefined || delta[0]!.seq > lastExisting.seq) &&
    isStrictlyIncreasingPosts(delta)
  ) {
    return existing.length === 0 ? [...delta] : [...existing, ...delta];
  }
  const bySeq = new Map<number, AgySwarmPost>();
  for (const post of existing) bySeq.set(post.seq, post);
  for (const post of delta) bySeq.set(post.seq, post);
  const merged = [...bySeq.values()].sort((a, b) => a.seq - b.seq);
  return merged;
}

/**
 * Losslessly rehydrates incremental `postsDelta` and name-keyed `briefOmitted` frames.
 * On any `postsBaseHead !== previous.head` mismatch (or omitted posts without prior state),
 * retains `previous?.posts ?? []` (never wipes board to `[]`) and signals `needsResync: true`.
 */
export function mergeDeltaSwarmSnapshotWithStatus(
  previous: AgySwarmSnapshot | null,
  next: AgySwarmSnapshot | null,
): MergeDeltaSwarmSnapshotResult {
  if (next === null) {
    return { snapshot: null, needsResync: false };
  }

  const { members, missingBrief } = rehydrateMembersByName(previous, next);
  const isDeltaOrOmitted = next.postsOmitted === true || next.postsDelta !== undefined;
  const { postsOmitted: _omitted, postsDelta: _delta, postsBaseHead: _baseHead, ...rest } = next;

  if (!isDeltaOrOmitted) {
    return {
      snapshot: { ...rest, members },
      needsResync: missingBrief,
    };
  }

  const sameSwarm = previous !== null && previous.id === next.id;
  if (next.postsDelta !== undefined) {
    if (sameSwarm && next.postsBaseHead === previous.head) {
      return {
        snapshot: {
          ...rest,
          members,
          posts: appendPostsDedup(previous.posts, next.postsDelta),
        },
        needsResync: missingBrief,
      };
    }
    // Base-head mismatch: retain prior posts and their true head (never advance to next.head)
    // so subsequent deltas cannot falsely match a skipped head before full resync succeeds.
    return {
      snapshot: {
        ...rest,
        head: sameSwarm ? previous.head : 0,
        members,
        posts: sameSwarm ? previous.posts : [],
      },
      needsResync: true,
    };
  }

  // Unchanged-head frame (`postsOmitted: true` without `postsDelta`).
  const baseMatches =
    sameSwarm &&
    previous.head === next.head &&
    (next.postsBaseHead === undefined || next.postsBaseHead === previous.head);
  if (baseMatches) {
    return {
      snapshot: {
        ...rest,
        members,
        posts: previous.posts,
      },
      needsResync: missingBrief,
    };
  }

  return {
    snapshot: {
      ...rest,
      head: sameSwarm ? previous.head : 0,
      members,
      posts: sameSwarm ? previous.posts : [],
    },
    needsResync: true,
  };
}

/** Rehydrates unchanged-head or incremental delta snapshots into a complete `AgySwarmSnapshot`. */
export function mergeDeltaSwarmSnapshot(
  previous: AgySwarmSnapshot | null,
  next: AgySwarmSnapshot | null,
): AgySwarmSnapshot | null {
  return mergeDeltaSwarmSnapshotWithStatus(previous, next).snapshot;
}

// Reset delta rehydration whenever the underlying WebSocket session changes so
// a reconnect after a server-side board reset never splices stale posts from a prior session.
// On base-head mismatch, retains previous posts and triggers a clean `agy.swarm.snapshot` full resync.
export function hydrateSessionSwarmSnapshotStream<E, R, E2 = never, R2 = never>(
  stream: Stream.Stream<readonly [RpcSession, AgySwarmSnapshot | null], E, R>,
  fetchFullSnapshot?: (session: RpcSession) => Effect.Effect<AgySwarmSnapshot | null, E2, R2>,
): Stream.Stream<AgySwarmSnapshot | null, E, R | R2> {
  return Stream.suspend(() => {
    let currentSession: RpcSession | null = null;
    let currentSnapshot: AgySwarmSnapshot | null = null;
    let lastResyncKey: string | null = null;

    return stream.pipe(
      Stream.mapEffect(([session, next]) =>
        Effect.gen(function* () {
          const previous = currentSession === session ? currentSnapshot : null;
          if (currentSession !== session) {
            currentSession = session;
            lastResyncKey = null;
          }
          const { snapshot, needsResync } = mergeDeltaSwarmSnapshotWithStatus(previous, next);
          currentSnapshot = snapshot;

          if (!needsResync || fetchFullSnapshot === undefined || snapshot === null) {
            if (!needsResync) {
              lastResyncKey = null;
            }
            return snapshot;
          }

          const missingBriefNames = snapshot.members
            .filter((member) => member.briefOmitted === true)
            .map((member) => member.name)
            .join(",");
          const resyncKey = `${snapshot.id}:${next?.head ?? snapshot.head}:${snapshot.head}:${missingBriefNames}`;
          if (lastResyncKey === resyncKey) {
            return snapshot;
          }

          const resynced = yield* fetchFullSnapshot(session).pipe(
            Effect.orElseSucceed(() => undefined),
          );
          if (resynced !== undefined) {
            currentSnapshot = resynced;
            lastResyncKey = resynced === null ? null : resyncKey;
            return resynced;
          }
          lastResyncKey = null;
          return snapshot;
        }),
      ),
    );
  });
}

export function createAgySwarmEnvironmentAtoms<R, E>(
  runtime: Atom.AtomRuntime<EnvironmentRegistry | R, E>,
) {
  const activeSwarms = createEnvironmentRpcSubscriptionAtomFamily(runtime, {
    label: "environment-data:agy:swarm:active",
    tag: AGY_WS_METHODS.swarmActiveSubscribe,
    idleTtlMs: 30_000,
  });

  const activeSwarmsAcross = Atom.family((environmentIdsKey: string) => {
    const environmentIds = JSON.parse(environmentIdsKey) as EnvironmentId[];
    if (environmentIds.length === 0) {
      return Atom.make(EMPTY_ACTIVE_SWARMS).pipe(
        Atom.withLabel("environment-data:agy:swarm:active-across:empty"),
      );
    }
    const sources = environmentIds.map((environmentId) => ({
      environmentId,
      atom: activeSwarms({ environmentId, input: {} }),
    }));
    let previous: ReadonlyMap<string, string> = EMPTY_ACTIVE_SWARMS;
    return Atom.make((get): ReadonlyMap<string, string> => {
      const next = new Map<string, string>();
      for (const { environmentId, atom } of sources) {
        const snapshot = Option.getOrUndefined(AsyncResult.value(get(atom)));
        if (snapshot === undefined) continue;
        for (const entry of snapshot.active) {
          next.set(`${environmentId}:${entry.threadId}`, entry.startedAt);
        }
      }
      if (next.size === 0) {
        previous = EMPTY_ACTIVE_SWARMS;
        return EMPTY_ACTIVE_SWARMS;
      }
      if (mapsEqual(previous, next)) return previous;
      previous = next;
      return next;
    }).pipe(
      Atom.setIdleTTL(0),
      Atom.withLabel(`environment-data:agy:swarm:active-across:${environmentIdsKey}`),
    );
  });

  return {
    // Emits the swarm the thread belongs to now and on every change, or null when it is in none.
    swarm: createEnvironmentSubscriptionAtomFamily(runtime, {
      label: "environment-data:agy:swarm",
      idleTtlMs: 30_000,
      subscribe: (input: { readonly threadId: ThreadId }) =>
        hydrateSessionSwarmSnapshotStream(
          subscribeDynamicWithSession(AGY_WS_METHODS.swarmSubscribe, () => Effect.succeed(input)),
          (session) => requestInSession(session, AGY_WS_METHODS.swarmSnapshot, input),
        ),
    }),
    // Emits active coordinator threads across one environment on state transitions.
    activeSwarms,
    // Aggregated map of `${environmentId}:${threadId}` -> active start timestamp across environments.
    activeSwarmsAcross,
    post: createEnvironmentRpcCommand(runtime, {
      label: "environment-command:agy:swarm:post",
      tag: AGY_WS_METHODS.swarmPost,
    }),
    kill: createEnvironmentRpcCommand(runtime, {
      label: "environment-command:agy:swarm:kill",
      tag: AGY_WS_METHODS.swarmKill,
    }),
    retry: createEnvironmentRpcCommand(runtime, {
      label: "environment-command:agy:swarm:retry",
      tag: AGY_WS_METHODS.swarmRetry,
    }),
    add: createEnvironmentRpcCommand(runtime, {
      label: "environment-command:agy:swarm:add",
      tag: AGY_WS_METHODS.swarmAdd,
    }),
    renameSwarm: createEnvironmentRpcCommand(runtime, {
      label: "environment-command:agy:swarm:rename",
      tag: AGY_WS_METHODS.swarmRename,
    }),
    loadPosts: createEnvironmentRpcCommand(runtime, {
      label: "environment-command:agy:swarm:load-posts",
      tag: AGY_WS_METHODS.swarmLoadPosts,
    }),
    snapshot: createEnvironmentRpcCommand(runtime, {
      label: "environment-command:agy:swarm:snapshot",
      tag: AGY_WS_METHODS.swarmSnapshot,
    }),
    setModel: createEnvironmentRpcCommand(runtime, {
      label: "environment-command:agy:swarm:set-model",
      tag: AGY_WS_METHODS.swarmSetModel,
    }),
    pause: createEnvironmentRpcCommand(runtime, {
      label: "environment-command:agy:swarm:pause",
      tag: AGY_WS_METHODS.swarmPause,
    }),
    resume: createEnvironmentRpcCommand(runtime, {
      label: "environment-command:agy:swarm:resume",
      tag: AGY_WS_METHODS.swarmResume,
    }),
    redirect: createEnvironmentRpcCommand(runtime, {
      label: "environment-command:agy:swarm:redirect",
      tag: AGY_WS_METHODS.swarmRedirect,
    }),
    land: createEnvironmentRpcCommand(runtime, {
      label: "environment-command:agy:swarm:land",
      tag: AGY_WS_METHODS.swarmLand,
    }),
    landBatch: createEnvironmentRpcCommand(runtime, {
      label: "environment-command:agy:swarm:land-batch",
      tag: AGY_WS_METHODS.swarmLandBatch,
    }),
    worktreePreview: createEnvironmentRpcCommand(runtime, {
      label: "environment-command:agy:swarm:worktree-preview",
      tag: AGY_WS_METHODS.swarmWorktreePreview,
    }),
    worktreeDiff: createEnvironmentRpcCommand(runtime, {
      label: "environment-command:agy:swarm:worktree-diff",
      tag: AGY_WS_METHODS.swarmWorktreeDiff,
    }),
    mutateDag: createEnvironmentRpcCommand(runtime, {
      label: "environment-command:agy:swarm:mutate-dag",
      tag: AGY_WS_METHODS.swarmMutateDag,
    }),
    channel: createEnvironmentRpcCommand(runtime, {
      label: "environment-command:agy:swarm:channel",
      tag: AGY_WS_METHODS.swarmChannel,
    }),
    distillLearnings: createEnvironmentRpcCommand(runtime, {
      label: "environment-command:agy:swarm:distill-learnings",
      tag: AGY_WS_METHODS.swarmDistillLearnings,
    }),
    applyLearnings: createEnvironmentRpcCommand(runtime, {
      label: "environment-command:agy:swarm:apply-learnings",
      tag: AGY_WS_METHODS.swarmApplyLearnings,
    }),
  };
}
