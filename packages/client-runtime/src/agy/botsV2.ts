// Fork: Shared Bots v2 & M3 Autonomy/Spaces client-runtime atoms (lazy presence delta stream,
// profile extensions, 6-archetype Hatch, structured memory, playbook versions, triggers, audit
// trail, run control, workflow replay, shared spaces, and guarded RPC commands).
import {
  AGY_BOTS_V2_WS_METHODS,
  type AgyBotPresenceDelta,
  type AgyBotPresenceEntry,
  type BotId,
  type EnvironmentId,
  type SpaceId,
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

  const makeRevisionFamily = (prefix: string) =>
    Atom.family((key: string) => Atom.make(0).pipe(Atom.withLabel(`${prefix}:${key}`)));

  const bumpAtom = (atom: Atom.Writable<number, number>, registry: AtomRegistry.AtomRegistry) => {
    registry.set(atom, registry.get(atom) + 1);
  };

  const memoryRevision = makeRevisionFamily("environment-data:agy:bots-v2:memory-rev");
  const playbookRevision = makeRevisionFamily("environment-data:agy:bots-v2:playbook-rev");
  const triggerRevision = makeRevisionFamily("environment-data:agy:bots-v2:trigger-rev");
  const auditRevision = makeRevisionFamily("environment-data:agy:bots-v2:audit-rev");
  const spacesListRevision = makeRevisionFamily("environment-data:agy:spaces:list-rev");
  const spaceDetailRevision = makeRevisionFamily("environment-data:agy:spaces:detail-rev");

  const memoryRevisionAtom = (environmentId: EnvironmentId, botId: BotId) =>
    memoryRevision(`${environmentId}:${botId}`);
  const playbookRevisionAtom = (environmentId: EnvironmentId, botId: BotId, slug: string) =>
    playbookRevision(`${environmentId}:${botId}:${slug}`);
  const triggerRevisionAtom = (environmentId: EnvironmentId, botId?: BotId) =>
    triggerRevision(`${environmentId}:${botId ?? "*"}`);
  const auditRevisionAtom = (environmentId: EnvironmentId, botId: BotId) =>
    auditRevision(`${environmentId}:${botId}`);
  const spacesListRevisionAtom = (environmentId: EnvironmentId) =>
    spacesListRevision(environmentId);
  const spaceDetailRevisionAtom = (environmentId: EnvironmentId, spaceId: SpaceId) =>
    spaceDetailRevision(`${environmentId}:${spaceId}`);

  const bumpMemoryRevision = (
    {
      environmentId,
      input,
    }: {
      readonly environmentId: EnvironmentId;
      readonly input: { readonly botId: BotId };
    },
    registry: AtomRegistry.AtomRegistry,
  ) => Effect.sync(() => bumpAtom(memoryRevisionAtom(environmentId, input.botId), registry));

  const bumpPlaybookRevision = (
    {
      environmentId,
      input,
    }: {
      readonly environmentId: EnvironmentId;
      readonly input: { readonly botId: BotId; readonly playbookSlug: string };
    },
    registry: AtomRegistry.AtomRegistry,
  ) =>
    Effect.sync(() =>
      bumpAtom(playbookRevisionAtom(environmentId, input.botId, input.playbookSlug), registry),
    );

  const bumpTriggerRevision = (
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
      bumpAtom(triggerRevisionAtom(environmentId, input.botId), registry);
      bumpAtom(triggerRevisionAtom(environmentId), registry);
    });

  const bumpAuditRevision = (
    {
      environmentId,
      input,
    }: {
      readonly environmentId: EnvironmentId;
      readonly input: { readonly botId: BotId };
    },
    registry: AtomRegistry.AtomRegistry,
  ) => Effect.sync(() => bumpAtom(auditRevisionAtom(environmentId, input.botId), registry));

  const bumpSpaceRevisions = (
    environmentId: EnvironmentId,
    spaceId: SpaceId | undefined,
    registry: AtomRegistry.AtomRegistry,
  ) => {
    bumpAtom(spacesListRevisionAtom(environmentId), registry);
    if (spaceId !== undefined) {
      bumpAtom(spaceDetailRevisionAtom(environmentId, spaceId), registry);
    }
  };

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

  const playbookVersions = createEnvironmentGuardedRpcQueryAtomFamily(runtime, {
    label: "environment-data:agy:bots-v2:playbook-versions",
    tag: AGY_BOTS_V2_WS_METHODS.playbooksVersions,
    staleTimeMs: 5_000,
    refreshTrigger: ({ environmentId, input }) =>
      playbookRevisionAtom(environmentId, input.botId, input.playbookSlug) as Atom.Atom<unknown>,
  });

  const triggers = createEnvironmentGuardedRpcQueryAtomFamily(runtime, {
    label: "environment-data:agy:bots-v2:triggers",
    tag: AGY_BOTS_V2_WS_METHODS.triggersList,
    staleTimeMs: 5_000,
    refreshTrigger: ({ environmentId, input }) =>
      triggerRevisionAtom(environmentId, input.botId) as Atom.Atom<unknown>,
  });

  const auditTrail = createEnvironmentGuardedRpcQueryAtomFamily(runtime, {
    label: "environment-data:agy:bots-v2:audit",
    tag: AGY_BOTS_V2_WS_METHODS.auditList,
    staleTimeMs: 5_000,
    refreshTrigger: ({ environmentId, input }) =>
      auditRevisionAtom(environmentId, input.botId) as Atom.Atom<unknown>,
  });

  const spaces = createEnvironmentGuardedRpcQueryAtomFamily(runtime, {
    label: "environment-data:agy:spaces:list",
    tag: AGY_BOTS_V2_WS_METHODS.spacesList,
    staleTimeMs: 5_000,
    refreshTrigger: ({ environmentId }) =>
      spacesListRevisionAtom(environmentId) as Atom.Atom<unknown>,
  });

  const spaceDetail = createEnvironmentGuardedRpcQueryAtomFamily(runtime, {
    label: "environment-data:agy:spaces:detail",
    tag: AGY_BOTS_V2_WS_METHODS.spacesGet,
    staleTimeMs: 5_000,
    refreshTrigger: ({ environmentId, input }) =>
      spaceDetailRevisionAtom(environmentId, input.spaceId) as Atom.Atom<unknown>,
  });

  const readSpaceArtifact = createEnvironmentGuardedRpcQueryAtomFamily(runtime, {
    label: "environment-data:agy:spaces:artifact",
    tag: AGY_BOTS_V2_WS_METHODS.spacesReadArtifact,
    staleTimeMs: 5_000,
    refreshTrigger: ({ environmentId, input }) =>
      spaceDetailRevisionAtom(environmentId, input.spaceId) as Atom.Atom<unknown>,
  });

  return {
    presence,
    profile,
    archetypes,
    structuredMemory,
    playbookVersions,
    triggers,
    auditTrail,
    spaces,
    spaceDetail,
    readSpaceArtifact,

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

    savePlaybookVersion: createEnvironmentRpcCommand(runtime, {
      label: "environment-command:agy:bots-v2:playbook-save-version",
      tag: AGY_BOTS_V2_WS_METHODS.playbooksSaveVersion,
      scheduler: commandScheduler,
      concurrency: serialPerEnvironment,
      onSuccess: bumpPlaybookRevision,
    }),

    rollbackPlaybook: createEnvironmentRpcCommand(runtime, {
      label: "environment-command:agy:bots-v2:playbook-rollback",
      tag: AGY_BOTS_V2_WS_METHODS.playbooksRollback,
      scheduler: commandScheduler,
      concurrency: serialPerEnvironment,
      onSuccess: bumpPlaybookRevision,
    }),

    upsertTrigger: createEnvironmentRpcCommand(runtime, {
      label: "environment-command:agy:bots-v2:triggers-upsert",
      tag: AGY_BOTS_V2_WS_METHODS.triggersUpsert,
      scheduler: commandScheduler,
      concurrency: serialPerEnvironment,
      onSuccess: bumpTriggerRevision,
    }),

    deleteTrigger: createEnvironmentRpcCommand(runtime, {
      label: "environment-command:agy:bots-v2:triggers-delete",
      tag: AGY_BOTS_V2_WS_METHODS.triggersDelete,
      scheduler: commandScheduler,
      concurrency: serialPerEnvironment,
      onSuccess: bumpTriggerRevision,
    }),

    runTriggerNow: createEnvironmentRpcCommand(runtime, {
      label: "environment-command:agy:bots-v2:triggers-run-now",
      tag: AGY_BOTS_V2_WS_METHODS.triggersRunNow,
      scheduler: commandScheduler,
      concurrency: serialPerEnvironment,
      onSuccess: ({ environmentId, input }, registry) =>
        Effect.sync(() => {
          bumpAtom(triggerRevisionAtom(environmentId, input.botId), registry);
          bumpAtom(triggerRevisionAtom(environmentId), registry);
          bumpAtom(auditRevisionAtom(environmentId, input.botId), registry);
        }),
    }),

    runControl: createEnvironmentRpcCommand(runtime, {
      label: "environment-command:agy:bots-v2:run-control",
      tag: AGY_BOTS_V2_WS_METHODS.runControl,
      scheduler: commandScheduler,
      concurrency: serialPerEnvironment,
      onSuccess: ({ environmentId, input }, registry) =>
        Effect.sync(() => {
          registry.refresh(profile({ environmentId, input: { botId: input.botId } }));
          bumpAtom(auditRevisionAtom(environmentId, input.botId), registry);
        }),
    }),

    updateWorkflowSteps: createEnvironmentRpcCommand(runtime, {
      label: "environment-command:agy:bots-v2:workflow-update-steps",
      tag: AGY_BOTS_V2_WS_METHODS.workflowUpdateSteps,
      scheduler: commandScheduler,
      concurrency: serialPerEnvironment,
      onSuccess: bumpPlaybookRevision,
    }),

    replayWorkflow: createEnvironmentRpcCommand(runtime, {
      label: "environment-command:agy:bots-v2:workflow-replay",
      tag: AGY_BOTS_V2_WS_METHODS.workflowReplay,
      scheduler: commandScheduler,
      concurrency: serialPerEnvironment,
      onSuccess: bumpAuditRevision,
    }),

    upsertSpace: createEnvironmentRpcCommand(runtime, {
      label: "environment-command:agy:spaces:upsert",
      tag: AGY_BOTS_V2_WS_METHODS.spacesUpsert,
      scheduler: commandScheduler,
      concurrency: serialPerEnvironment,
      onSuccess: ({ environmentId, input }, registry) =>
        Effect.sync(() => bumpSpaceRevisions(environmentId, input.id, registry)),
    }),

    deleteSpace: createEnvironmentRpcCommand(runtime, {
      label: "environment-command:agy:spaces:delete",
      tag: AGY_BOTS_V2_WS_METHODS.spacesDelete,
      scheduler: commandScheduler,
      concurrency: serialPerEnvironment,
      onSuccess: ({ environmentId, input }, registry) =>
        Effect.sync(() => bumpSpaceRevisions(environmentId, input.spaceId, registry)),
    }),

    writeSpaceArtifact: createEnvironmentRpcCommand(runtime, {
      label: "environment-command:agy:spaces:write-artifact",
      tag: AGY_BOTS_V2_WS_METHODS.spacesWriteArtifact,
      scheduler: commandScheduler,
      concurrency: serialPerEnvironment,
      onSuccess: ({ environmentId, input }, registry) =>
        Effect.sync(() => bumpSpaceRevisions(environmentId, input.spaceId, registry)),
    }),

    deleteSpaceArtifact: createEnvironmentRpcCommand(runtime, {
      label: "environment-command:agy:spaces:delete-artifact",
      tag: AGY_BOTS_V2_WS_METHODS.spacesDeleteArtifact,
      scheduler: commandScheduler,
      concurrency: serialPerEnvironment,
      onSuccess: ({ environmentId, input }, registry) =>
        Effect.sync(() => bumpSpaceRevisions(environmentId, input.spaceId, registry)),
    }),

    escalateToSwarm: createEnvironmentRpcCommand(runtime, {
      label: "environment-command:agy:bots-v2:escalate-to-swarm",
      tag: AGY_BOTS_V2_WS_METHODS.escalateToSwarm,
      scheduler: commandScheduler,
      concurrency: serialPerEnvironment,
      onSuccess: bumpAuditRevision,
    }),
  };
}
