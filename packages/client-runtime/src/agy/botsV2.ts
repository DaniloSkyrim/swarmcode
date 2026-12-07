// Fork: Shared Bots v2 client-runtime atoms (lazy presence delta stream, profile extensions,
// 6-archetype Hatch catalog, structured memory, and guarded RPC commands).
import {
  AGY_BOTS_V2_WS_METHODS,
  type AgyBotPresenceDelta,
  type AgyBotPresenceEntry,
  type BotId,
  type EnvironmentId,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Stream from "effect/Stream";
import { Atom, type AtomRegistry } from "effect/reactivity";

import type { EnvironmentRegistry } from "../connection/registry.ts";
import { subscribeDynamicWithSession } from "../rpc/client.ts";
import type { RpcSession } from "../rpc/session.ts";
import {
  createAtomCommandScheduler,
  createEnvironmentGuardedRpcQueryAtomFamily,
  createEnvironmentRpcCommand,
  createEnvironmentSubscriptionAtomFamily,
} from "../state/runtime.ts";

const EMPTY_PRESENCE_MAP: ReadonlyMap<BotId, AgyBotPresenceEntry> = new Map();

/** Applies an authoritative server presence delta onto the accumulated presence map. */
export function applyAgyBotPresenceDelta(
  previous: ReadonlyMap<BotId, AgyBotPresenceEntry>,
  delta: AgyBotPresenceDelta,
): ReadonlyMap<BotId, AgyBotPresenceEntry> {
  if (delta.fullSnapshot) {
    const next = new Map<BotId, AgyBotPresenceEntry>();
    for (const entry of delta.entries) {
      next.set(entry.botId, entry);
    }
    return next;
  }
  if (delta.entries.length === 0 && delta.removedBotIds.length === 0) {
    return previous;
  }
  const next = new Map<BotId, AgyBotPresenceEntry>(previous);
  for (const removedId of delta.removedBotIds) {
    next.delete(removedId);
  }
  for (const entry of delta.entries) {
    next.set(entry.botId, entry);
  }
  return next;
}

// Reset delta accumulation whenever the underlying WebSocket session reconnects so stale entries
// from a prior server lifetime never linger across sessions.
function hydrateSessionPresenceDeltaStream<E, R>(
  stream: Stream.Stream<readonly [RpcSession, AgyBotPresenceDelta], E, R>,
): Stream.Stream<ReadonlyMap<BotId, AgyBotPresenceEntry>, E, R> {
  return stream.pipe(
    Stream.mapAccum(
      () => ({
        session: null as RpcSession | null,
        entries: EMPTY_PRESENCE_MAP,
      }),
      (state, [session, delta]) => {
        const base = state.session === session ? state.entries : EMPTY_PRESENCE_MAP;
        const merged = applyAgyBotPresenceDelta(base, delta);
        return [{ session, entries: merged }, [merged]] as const;
      },
    ),
  );
}

export function createAgyBotsV2EnvironmentAtoms<R, E>(
  runtime: Atom.AtomRuntime<EnvironmentRegistry | R, E>,
) {
  const commandScheduler = createAtomCommandScheduler();
  const serialPerEnvironment = {
    mode: "serial" as const,
    key: ({ environmentId }: { readonly environmentId: string }) => environmentId,
  };

  // Per-(environmentId, botId) revision counter bumped after any structured memory mutation
  // so every filtered query atom for that bot refreshes automatically.
  const memoryRevision = Atom.family((key: string) =>
    Atom.make(0).pipe(Atom.withLabel(`environment-data:agy:bots-v2:memory-rev:${key}`)),
  );
  const memoryRevisionAtom = (environmentId: EnvironmentId, botId: BotId) =>
    memoryRevision(`${environmentId}:${botId}`);
  const bumpMemoryRevision = (
    {
      environmentId,
      input,
    }: {
      readonly environmentId: EnvironmentId;
      readonly input: { readonly botId: BotId };
    },
    registry: AtomRegistry.AtomRegistry,
  ) =>
    Effect.sync(() => {
      const atom = memoryRevisionAtom(environmentId, input.botId);
      registry.set(atom, registry.get(atom) + 1);
    });

  // Lazy presence delta stream: mounts only when a Bots view observes it (idleTtlMs: 30_000),
  // never subscribed on initial environment connect.
  const presence = createEnvironmentSubscriptionAtomFamily(runtime, {
    label: "environment-data:agy:bots-v2:presence",
    idleTtlMs: 30_000,
    subscribe: (_input: Record<string, never>) =>
      hydrateSessionPresenceDeltaStream(
        subscribeDynamicWithSession(AGY_BOTS_V2_WS_METHODS.presenceSubscribe, () =>
          Effect.succeed({}),
        ),
      ),
  });

  const profile = createEnvironmentGuardedRpcQueryAtomFamily(runtime, {
    label: "environment-data:agy:bots-v2:profile",
    tag: AGY_BOTS_V2_WS_METHODS.profileGet,
    staleTimeMs: 5_000,
  });

  const archetypes = createEnvironmentGuardedRpcQueryAtomFamily(runtime, {
    label: "environment-data:agy:bots-v2:archetypes",
    tag: AGY_BOTS_V2_WS_METHODS.archetypesList,
    staleTimeMs: 5 * 60_000,
  });

  const structuredMemory = createEnvironmentGuardedRpcQueryAtomFamily(runtime, {
    label: "environment-data:agy:bots-v2:memory",
    tag: AGY_BOTS_V2_WS_METHODS.memoryQuery,
    staleTimeMs: 5_000,
    refreshTrigger: ({ environmentId, input }) =>
      memoryRevisionAtom(environmentId, input.botId) as Atom.Atom<unknown>,
  });

  return {
    presence,
    profile,
    archetypes,
    structuredMemory,

    updateProfile: createEnvironmentRpcCommand(runtime, {
      label: "environment-command:agy:bots-v2:profile-update",
      tag: AGY_BOTS_V2_WS_METHODS.profileUpdate,
      scheduler: commandScheduler,
      concurrency: serialPerEnvironment,
      onSuccess: ({ environmentId, input }, registry) =>
        Effect.sync(() => {
          registry.refresh(profile({ environmentId, input: { botId: input.botId } }));
        }),
    }),

    hatchArchetype: createEnvironmentRpcCommand(runtime, {
      label: "environment-command:agy:bots-v2:archetypes-hatch",
      tag: AGY_BOTS_V2_WS_METHODS.archetypesHatch,
      scheduler: commandScheduler,
      concurrency: serialPerEnvironment,
    }),

    upsertMemory: createEnvironmentRpcCommand(runtime, {
      label: "environment-command:agy:bots-v2:memory-upsert",
      tag: AGY_BOTS_V2_WS_METHODS.memoryUpsert,
      scheduler: commandScheduler,
      concurrency: serialPerEnvironment,
      onSuccess: bumpMemoryRevision,
    }),

    pinMemory: createEnvironmentRpcCommand(runtime, {
      label: "environment-command:agy:bots-v2:memory-pin",
      tag: AGY_BOTS_V2_WS_METHODS.memoryPin,
      scheduler: commandScheduler,
      concurrency: serialPerEnvironment,
      onSuccess: bumpMemoryRevision,
    }),

    deleteMemory: createEnvironmentRpcCommand(runtime, {
      label: "environment-command:agy:bots-v2:memory-delete",
      tag: AGY_BOTS_V2_WS_METHODS.memoryDelete,
      scheduler: commandScheduler,
      concurrency: serialPerEnvironment,
      onSuccess: bumpMemoryRevision,
    }),

    bulkCleanupMemory: createEnvironmentRpcCommand(runtime, {
      label: "environment-command:agy:bots-v2:memory-bulk-cleanup",
      tag: AGY_BOTS_V2_WS_METHODS.memoryBulkCleanup,
      scheduler: commandScheduler,
      concurrency: serialPerEnvironment,
      onSuccess: bumpMemoryRevision,
    }),
  };
}
