// Fork: Swarm Bot's reads across every connected environment, combining R3 Code's shared bot atoms
// with Swarmcode Bots v2 lazy presence, profile extensions, 6-archetype Hatch, and structured memory.
import { useAtomValue } from "@effect/atom-react";
import { botThreadOwners, threadOwnerKey } from "@t3tools/client-runtime/agy/selectors";
import { createAgyBotsV2EnvironmentAtoms } from "@t3tools/client-runtime/state/agy-bots-v2";
import { createBotEnvironmentAtoms } from "@t3tools/client-runtime/state/bots";
import type {
  AgyBotMemoryQueryInput,
  AgyBotPresenceEntry,
  BotId,
  BotListResult,
  BotSummary,
  EnvironmentId,
  ThreadId,
} from "@t3tools/contracts";
import { AsyncResult, Atom } from "effect/reactivity";

import { connectionAtomRuntime } from "../connection/runtime";
import { resolveThreadListV2Status } from "../features/threads/threadListV2";
import { useEnvironmentServerConfig, useThreadShells } from "./entities";
import { useEnvironments, type EnvironmentPresentation } from "./environments";
import { useEnvironmentQuery } from "./query";

export const swarmBotEnvironment = createBotEnvironmentAtoms(connectionAtomRuntime);
export const agyBotsV2Environment = createAgyBotsV2EnvironmentAtoms(connectionAtomRuntime);

export type WaitingRequestKind = "permission_approval" | "user_question";

export interface EnvironmentBots {
  readonly environmentId: EnvironmentId;
  readonly result: AsyncResult.AsyncResult<BotListResult, unknown>;
}

export interface WaitingRequest {
  readonly environmentId: EnvironmentId;
  readonly bot: BotSummary;
  readonly threadEnvironmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly kind: WaitingRequestKind;
  readonly title: string;
  readonly timestamp: string;
}

const EMPTY_PRESENCE_BY_BOT: ReadonlyMap<BotId, AgyBotPresenceEntry> = new Map();
const EMPTY_PRESENCE_BY_ENV: ReadonlyMap<
  EnvironmentId,
  ReadonlyMap<BotId, AgyBotPresenceEntry>
> = new Map();
const EMPTY_PRESENCE_RESULT_ATOM = Atom.make(
  AsyncResult.initial<ReadonlyMap<BotId, AgyBotPresenceEntry>, never>(false),
).pipe(Atom.withLabel("mobile-swarm-bot:presence:empty"));
const EMPTY_FALSE_ATOM = Atom.make(false).pipe(Atom.withLabel("mobile-swarm-bot:permission:false"));

const botsAcross = Atom.family((environmentIdsKey: string) => {
  const sources = (JSON.parse(environmentIdsKey) as EnvironmentId[]).map((environmentId) => ({
    environmentId,
    // Share the single includeArchived subscription across active/archived views and per-bot refreshes.
    atom: swarmBotEnvironment.live({ environmentId, input: { includeArchived: true } }),
  }));
  return Atom.make((get): ReadonlyArray<EnvironmentBots> =>
    sources.map(({ environmentId, atom }) => ({ environmentId, result: get(atom) })),
  ).pipe(Atom.withLabel(`mobile-swarm-bot:bots-across:${environmentIdsKey}`));
});

// Lazy multi-environment presence map: only mounted by active Swarm Bot screens,
// and only subscribes to environments advertising `capabilities.agyBotsSwarmV2 === true`.
const presenceAcross = Atom.family((environmentIdsKey: string) => {
  const ids = JSON.parse(environmentIdsKey) as EnvironmentId[];
  if (ids.length === 0) {
    return Atom.make(EMPTY_PRESENCE_BY_ENV).pipe(
      Atom.withLabel("mobile-swarm-bot:presence-across:empty"),
    );
  }
  const sources = ids.map((environmentId) => ({
    environmentId,
    atom: agyBotsV2Environment.presence({ environmentId, input: {} }),
  }));
  return Atom.make((get): ReadonlyMap<EnvironmentId, ReadonlyMap<BotId, AgyBotPresenceEntry>> => {
    const byEnv = new Map<EnvironmentId, ReadonlyMap<BotId, AgyBotPresenceEntry>>();
    for (const { environmentId, atom } of sources) {
      const result = get(atom);
      if (result._tag === "Success") {
        byEnv.set(environmentId, result.value);
      }
    }
    return byEnv;
  }).pipe(Atom.withLabel(`mobile-swarm-bot:presence-across:${environmentIdsKey}`));
});

export function hasAgyBotsV2Capability(
  environment: Pick<EnvironmentPresentation, "serverConfig"> | null | undefined,
): boolean {
  return environment?.serverConfig?.environment.capabilities.agyBotsSwarmV2 === true;
}

export function useHasAgyBotsV2Capability(environmentId: EnvironmentId | null): boolean {
  const serverConfig = useEnvironmentServerConfig(environmentId);
  return serverConfig?.environment.capabilities.agyBotsSwarmV2 === true;
}

/** Connected environments whose server has bots (and which also support Bots v2). */
export function useSwarmBotEnvironments(): {
  readonly isReady: boolean;
  readonly connected: ReadonlyArray<EnvironmentPresentation>;
  readonly withBots: ReadonlyArray<EnvironmentPresentation>;
  readonly withBotsV2: ReadonlyArray<EnvironmentPresentation>;
} {
  const { environments, isReady } = useEnvironments();
  const withBots = environments.filter(
    (environment) => environment.serverConfig?.environment.capabilities.bots === true,
  );
  return {
    isReady,
    connected: environments,
    withBots,
    withBotsV2: withBots.filter(hasAgyBotsV2Capability),
  };
}

const environmentIdsKey = (environments: ReadonlyArray<EnvironmentPresentation>) =>
  JSON.stringify([...new Set(environments.map((environment) => environment.environmentId))].sort());

export function useBotsAcross(environments: ReadonlyArray<EnvironmentPresentation>) {
  return useAtomValue(botsAcross(environmentIdsKey(environments)));
}

/** Lazy live presence map across Bots-v2-capable environments (never subscribed on connect). */
export function useMobileBotPresenceMap(
  environments: ReadonlyArray<EnvironmentPresentation>,
): ReadonlyMap<EnvironmentId, ReadonlyMap<BotId, AgyBotPresenceEntry>> {
  const v2Environments = environments.filter(hasAgyBotsV2Capability);
  return useAtomValue(presenceAcross(environmentIdsKey(v2Environments)));
}

/** Lazy live presence entry for a single bot (returns null when server lacks `agyBotsSwarmV2`). */
export function useMobileBotPresence(
  environmentId: EnvironmentId,
  botId: BotId,
): AgyBotPresenceEntry | null {
  const hasV2 = useHasAgyBotsV2Capability(environmentId);
  const result = useAtomValue(
    hasV2
      ? agyBotsV2Environment.presence({ environmentId, input: {} })
      : EMPTY_PRESENCE_RESULT_ATOM,
  );
  if (result._tag !== "Success") return null;
  return result.value.get(botId) ?? null;
}

export function useMobileBotPresenceForEnvironment(
  environmentId: EnvironmentId,
): ReadonlyMap<BotId, AgyBotPresenceEntry> {
  const hasV2 = useHasAgyBotsV2Capability(environmentId);
  const result = useAtomValue(
    hasV2
      ? agyBotsV2Environment.presence({ environmentId, input: {} })
      : EMPTY_PRESENCE_RESULT_ATOM,
  );
  return result._tag === "Success" ? result.value : EMPTY_PRESENCE_BY_BOT;
}

/** Pending approvals and questions derived from each bot's owned threads, oldest first. */
export function useWaitingAcross(
  environments: ReadonlyArray<EnvironmentPresentation>,
): ReadonlyArray<WaitingRequest> {
  const across = useBotsAcross(environments);
  const shells = useThreadShells();
  const botOwners: Array<BotSummary & { readonly environmentId: EnvironmentId }> = [];
  for (const { environmentId, result } of across) {
    if (result._tag !== "Success") continue;
    for (const bot of result.value.bots) {
      if (bot.archivedAt === null) botOwners.push({ ...bot, environmentId });
    }
  }
  if (botOwners.length === 0) return [];
  const owners = botThreadOwners(botOwners, shells);
  const waiting: WaitingRequest[] = [];
  for (const thread of shells) {
    if (thread.archivedAt !== null) continue;
    const owner = owners.get(threadOwnerKey(thread));
    if (owner === undefined) continue;
    const status = resolveThreadListV2Status({ ...thread, pendingGuestMessageCount: 0 });
    if (status !== "approval" && status !== "input") continue;
    waiting.push({
      environmentId: owner.environmentId,
      bot: owner,
      threadEnvironmentId: thread.environmentId,
      threadId: thread.id,
      kind: status === "approval" ? "permission_approval" : "user_question",
      title: thread.title,
      timestamp: thread.pendingUserInputAt ?? thread.updatedAt,
    });
  }
  return waiting.sort((left, right) => left.timestamp.localeCompare(right.timestamp));
}

/** One bot, read again whenever the live list moves. */
export function useSwarmBot(environmentId: EnvironmentId, botId: BotSummary["id"]) {
  const result = useAtomValue(swarmBotEnvironment.get({ environmentId, input: { id: botId } }));
  return {
    bot: result._tag === "Success" ? result.value.bot : null,
    status: result._tag === "Success" ? "ready" : result._tag === "Failure" ? "error" : "loading",
  } as const;
}

/** Archived bots, read only while someone looks at them. */
export function useArchivedBots(environmentId: EnvironmentId) {
  const result = useAtomValue(
    swarmBotEnvironment.live({ environmentId, input: { includeArchived: true } }),
  );
  return result._tag === "Success"
    ? result.value.bots.filter((bot) => bot.archivedAt !== null)
    : [];
}

/** Bot Profile v2 + live operational budget usage, gated on `capabilities.agyBotsSwarmV2`. */
export function useMobileBotProfileV2(environmentId: EnvironmentId, botId: BotId, enabled = true) {
  const hasV2 = useHasAgyBotsV2Capability(environmentId);
  return useEnvironmentQuery(
    enabled && hasV2 ? agyBotsV2Environment.profile({ environmentId, input: { botId } }) : null,
  );
}

export function useCanUpdateBotProfileV2(environmentId: EnvironmentId | null): boolean {
  const hasV2 = useHasAgyBotsV2Capability(environmentId);
  return useAtomValue(
    environmentId !== null && hasV2
      ? agyBotsV2Environment.updateProfile.permissionAtom(environmentId)
      : EMPTY_FALSE_ATOM,
  );
}

/** Curated 6-archetype Hatch catalog, gated on `capabilities.agyBotsSwarmV2`. */
export function useMobileBotArchetypes(environmentId: EnvironmentId | null, enabled = true) {
  const hasV2 = useHasAgyBotsV2Capability(environmentId);
  return useEnvironmentQuery(
    environmentId !== null && enabled && hasV2
      ? agyBotsV2Environment.archetypes({ environmentId, input: {} })
      : null,
  );
}

export function useCanHatchBotArchetype(environmentId: EnvironmentId | null): boolean {
  const hasV2 = useHasAgyBotsV2Capability(environmentId);
  return useAtomValue(
    environmentId !== null && hasV2
      ? agyBotsV2Environment.hatchArchetype.permissionAtom(environmentId)
      : EMPTY_FALSE_ATOM,
  );
}

/** Structured bot memory query (category, FTS query, pinned filter, optional MEMORY.md import). */
export function useMobileBotStructuredMemory(
  environmentId: EnvironmentId,
  input: AgyBotMemoryQueryInput,
  enabled = true,
) {
  const hasV2 = useHasAgyBotsV2Capability(environmentId);
  return useEnvironmentQuery(
    enabled && hasV2 ? agyBotsV2Environment.structuredMemory({ environmentId, input }) : null,
  );
}

export function useMobileBotMemoryPermissions(environmentId: EnvironmentId) {
  const hasV2 = useHasAgyBotsV2Capability(environmentId);
  const canUpsert = useAtomValue(
    hasV2 ? agyBotsV2Environment.upsertMemory.permissionAtom(environmentId) : EMPTY_FALSE_ATOM,
  );
  const canPin = useAtomValue(
    hasV2 ? agyBotsV2Environment.pinMemory.permissionAtom(environmentId) : EMPTY_FALSE_ATOM,
  );
  const canDelete = useAtomValue(
    hasV2 ? agyBotsV2Environment.deleteMemory.permissionAtom(environmentId) : EMPTY_FALSE_ATOM,
  );
  const canBulkCleanup = useAtomValue(
    hasV2 ? agyBotsV2Environment.bulkCleanupMemory.permissionAtom(environmentId) : EMPTY_FALSE_ATOM,
  );
  return {
    canUpsert,
    canPin,
    canDelete,
    canBulkCleanup,
  } as const;
}
