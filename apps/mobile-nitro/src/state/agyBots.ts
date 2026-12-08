// Fork: Thin Mobile-Nitro state wrappers over @t3tools/client-runtime R3 bots and Bots v2
// (lazy presence delta stream, profiles, archetypes, structured memory, playbook versions,
// triggers, audit trail, run control, workflow steps/replay, shared spaces, and swarm escalation).
import { useAtomValue } from "@effect/atom-react";
import {
  botThreadOwners,
  computeBudgetUtilization,
  presenceStateToLegacyActivity,
  resolveUnifiedBotPresence,
  sortHiveBots,
  summarizePresenceCounts,
  threadOwnerKey,
  threadsOwnedByBot,
  withUnifiedBotPresence,
  type AgyBotPresenceCounts,
  type AgyBudgetDimension,
  type AgyBudgetDimensionUtilization,
  type AgyBudgetUsageMetrics,
  type AgyBudgetUtilizationSummary,
  type PresenceCountSubject,
  type SortableHiveBot,
  type SortableHiveBotPresence,
  type UnifiedBotFallbackThread,
  type UnifiedBotOwnedThread,
  type UnifiedBotOwner,
  type UnifiedBotPresence,
  type UnifiedBotPresenceInput,
} from "@t3tools/client-runtime/agy/selectors";
import {
  applyAgyBotPresenceDelta,
  createAgyBotsV2EnvironmentAtoms,
} from "@t3tools/client-runtime/state/agy-bots-v2";
import { createBotEnvironmentAtoms } from "@t3tools/client-runtime/state/bots";
import {
  runAtomCommand,
  squashAtomCommandFailure,
  type AtomCommand,
  type AtomCommandResult,
} from "@t3tools/client-runtime/state/runtime";
import type {
  AgyBotArchetypeHatchInput,
  AgyBotArchetypeHatchResult,
  AgyBotArchetypesListResult,
  AgyBotAuditListInput,
  AgyBotAuditListResult,
  AgyBotEscalateToSwarmInput,
  AgyBotEscalateToSwarmResult,
  AgyBotMemoryBulkCleanupInput,
  AgyBotMemoryBulkCleanupResult,
  AgyBotMemoryDeleteInput,
  AgyBotMemoryDeleteResult,
  AgyBotMemoryPinInput,
  AgyBotMemoryPinResult,
  AgyBotMemoryQueryInput,
  AgyBotMemoryQueryResult,
  AgyBotMemoryUpsertInput,
  AgyBotMemoryUpsertResult,
  AgyBotPresenceEntry,
  AgyBotProfileGetResult,
  AgyBotProfileUpdateInput,
  AgyBotProfileUpdateResult,
  AgyBotRunControlInput,
  AgyBotRunControlResult,
  AgyBotTriggerDeleteInput,
  AgyBotTriggerDeleteResult,
  AgyBotTriggerRunNowInput,
  AgyBotTriggerRunNowResult,
  AgyBotTriggerUpsertInput,
  AgyBotTriggerUpsertResult,
  AgyBotTriggersListInput,
  AgyBotTriggersListResult,
  AgyPlaybookRollbackInput,
  AgyPlaybookRollbackResult,
  AgyPlaybookSaveVersionInput,
  AgyPlaybookSaveVersionResult,
  AgyPlaybookVersionsListResult,
  AgySpaceDeleteArtifactInput,
  AgySpaceDeleteArtifactResult,
  AgySpaceDeleteInput,
  AgySpaceDeleteResult,
  AgySpaceGetResult,
  AgySpaceReadArtifactResult,
  AgySpaceUpsertInput,
  AgySpaceUpsertResult,
  AgySpaceWriteArtifactInput,
  AgySpaceWriteArtifactResult,
  AgySpacesListInput,
  AgySpacesListResult,
  AgyWorkflowReplayInput,
  AgyWorkflowReplayResult,
  AgyWorkflowUpdateStepsInput,
  AgyWorkflowUpdateStepsResult,
  BotConnectedAppCatalogResult,
  BotConnectedAppSetupRecipeResult,
  BotGetResult,
  BotId,
  BotListResult,
  BotMemoryListResult,
  BotMemoryReadResult,
  BotPlaybookListResult,
  BotSettingsResult,
  BotSummary,
  EnvironmentId,
  SpaceId,
} from "@t3tools/contracts";
import * as Cause from "effect/Cause";
import { AsyncResult, Atom } from "effect/reactivity";
import { msg } from "gt-i18n";

import { connectionAtomRuntime } from "../connection/runtime.ts";
import { m } from "../i18n/messages.ts";
import { environmentPresentations } from "./environments.ts";
import { appAtomRegistry } from "./registry.ts";
import { serverEnvironment } from "./server.ts";

export const agyBotsR3Environment = createBotEnvironmentAtoms(connectionAtomRuntime);
export const agyBotsV2Environment = createAgyBotsV2EnvironmentAtoms(connectionAtomRuntime);

export type NitroEnvironmentPresentation =
  ReturnType<typeof environmentPresentations.presentationAtom> extends Atom.Atom<infer P>
    ? NonNullable<P>
    : never;

export interface AgyBotsCapabilityShape {
  readonly bots?: boolean | undefined;
  readonly agyBotsSwarmV2?: boolean | undefined;
}

export type AgyBotsCapabilitySource =
  | {
      readonly serverConfig?: {
        readonly environment?: { readonly capabilities?: AgyBotsCapabilityShape | undefined };
      } | null;
    }
  | {
      readonly environment?: { readonly capabilities?: AgyBotsCapabilityShape | undefined };
    };

export interface AgyQueryView<A> {
  readonly data: A | null;
  readonly error: string | null;
  readonly isPending: boolean;
  readonly isSuccess: boolean;
}

export interface AgyGuardedCommand<W, A, E = unknown> {
  readonly allowed: boolean;
  readonly run: (input: W) => Promise<AtomCommandResult<A, E>>;
}

export interface EnvironmentBotsEntry {
  readonly environmentId: EnvironmentId;
  readonly result: AsyncResult.AsyncResult<BotListResult, unknown>;
}

export interface AgyBotEnvironmentEntry {
  readonly environmentId: EnvironmentId;
  readonly label: string;
  readonly isConnected: boolean;
  readonly isPinned: boolean;
  readonly hasBots: boolean;
  readonly hasBotsV2: boolean;
  readonly presentation: NitroEnvironmentPresentation;
}

export interface ProjectedHiveBot {
  readonly key: string;
  readonly environmentId: EnvironmentId;
  readonly bot: BotSummary;
  readonly id: BotId;
  readonly name: string;
  readonly updatedAt: string;
  readonly presence: UnifiedBotPresence;
}

const EMPTY_PRESENCE_BY_BOT: ReadonlyMap<BotId, AgyBotPresenceEntry> = new Map();
const EMPTY_PRESENCE_BY_ENV: ReadonlyMap<
  EnvironmentId,
  ReadonlyMap<BotId, AgyBotPresenceEntry>
> = new Map();

const NO_RESULT_ATOM = Atom.make(AsyncResult.initial<never, never>(false)).pipe(
  Atom.withLabel("nitro:agy-bots:none"),
);
const EMPTY_BOT_LIST_RESULT_ATOM = Atom.make(AsyncResult.initial<BotListResult, never>(false)).pipe(
  Atom.withLabel("nitro:agy-bots:env-bots:empty"),
);
const EMPTY_PRESENCE_RESULT_ATOM = Atom.make(
  AsyncResult.initial<ReadonlyMap<BotId, AgyBotPresenceEntry>, never>(false),
).pipe(Atom.withLabel("nitro:agy-bots:presence:empty"));
const FALSE_ATOM = Atom.make(false).pipe(Atom.withLabel("nitro:agy-bots:false"));

function capabilitiesOf(
  source: AgyBotsCapabilitySource | null | undefined,
): AgyBotsCapabilityShape | undefined {
  if (source == null) return undefined;
  if ("serverConfig" in source) {
    return source.serverConfig?.environment?.capabilities;
  }
  if ("environment" in source) {
    return source.environment?.capabilities;
  }
  return undefined;
}

/** Whether a server config or environment presentation advertises R3 persistent bots. */
export function hasAgyBotsCapability(source: AgyBotsCapabilitySource | null | undefined): boolean {
  return capabilitiesOf(source)?.bots === true;
}

/** Whether a server config or environment presentation advertises Swarmcode Bots & Swarm v2. */
export function hasAgyBotsV2Capability(
  source: AgyBotsCapabilitySource | null | undefined,
): boolean {
  return capabilitiesOf(source)?.agyBotsSwarmV2 === true;
}

/** Canonical deduped, sorted JSON key for environment-ID atom families. */
export function botEnvironmentIdsKey(environmentIds: Iterable<EnvironmentId>): string {
  const unique = [...new Set(environmentIds)].sort();
  return JSON.stringify(unique);
}

/** Canonical cross-environment roster key for a persistent bot. */
export function botRosterKey(environmentId: EnvironmentId, botId: BotId): string {
  return `${environmentId}:${botId}`;
}

/** Parses a `botRosterKey` back into `{ environmentId, botId }`, or returns null if malformed. */
export function parseBotRosterKey(
  key: string,
): { readonly environmentId: EnvironmentId; readonly botId: BotId } | null {
  const separator = key.indexOf(":");
  if (separator <= 0 || separator === key.length - 1) return null;
  const environmentId = key.slice(0, separator) as EnvironmentId;
  const botId = key.slice(separator + 1) as BotId;
  return { environmentId, botId };
}

/** Filters an optional environment-ID list to those advertising `agyBotsSwarmV2`. */
export function filterV2EnvironmentIds(
  requestedIds: Iterable<EnvironmentId> | undefined,
  supportedV2Ids: ReadonlyArray<EnvironmentId>,
): ReadonlyArray<EnvironmentId> {
  if (requestedIds === undefined) return supportedV2Ids;
  const supported = new Set(supportedV2Ids);
  const filtered: EnvironmentId[] = [];
  const seen = new Set<EnvironmentId>();
  for (const id of requestedIds) {
    if (!supported.has(id) || seen.has(id)) continue;
    seen.add(id);
    filtered.push(id);
  }
  return filtered;
}

/** Formats an Effect Cause into a user-readable error string without throwing. */
export function formatAgyCauseError(cause: Cause.Cause<unknown>, fallback: string): string {
  if (Cause.hasInterruptsOnly(cause)) return m(msg("The connection dropped before this finished."));
  const error = Cause.squash(cause);
  return error instanceof Error && error.message.trim().length > 0 ? error.message : fallback;
}

/** Returns a settled failure result when a capability or permission guard blocks a command. */
export function unavailableAgyCommandResult<A>(
  message: string,
): Promise<AtomCommandResult<A, unknown>> {
  return Promise.resolve(AsyncResult.failure<A, unknown>(Cause.fail(new Error(message))));
}

/** Extracts an Error message from a failed `AtomCommandResult`, or null on success. */
export function extractAgyCommandError<A, E>(result: AtomCommandResult<A, E>): string | null {
  if (result._tag === "Success") return null;
  const squashed = squashAtomCommandFailure(result);
  return squashed instanceof Error && squashed.message.trim().length > 0
    ? squashed.message
    : m(msg("The command failed."));
}

/**
 * Projects multi-environment bot lists + lazy v2 presence maps + fallback thread activity
 * into a canonically sorted Hive roster via `@t3tools/client-runtime/agy/selectors`.
 */
export function projectHiveBots(input: {
  readonly across: ReadonlyArray<EnvironmentBotsEntry>;
  readonly presenceByEnvironment?:
    | ReadonlyMap<EnvironmentId, ReadonlyMap<BotId, AgyBotPresenceEntry>>
    | undefined;
  readonly fallbackThreads?: ReadonlyArray<UnifiedBotFallbackThread> | undefined;
  readonly includeArchived?: boolean | undefined;
}): ReadonlyArray<ProjectedHiveBot> {
  const includeArchived = input.includeArchived === true;
  const entries: ProjectedHiveBot[] = [];

  for (const { environmentId, result } of input.across) {
    if (result._tag !== "Success") continue;
    const envPresence = input.presenceByEnvironment?.get(environmentId);
    for (const bot of result.value.bots) {
      if (!includeArchived && bot.archivedAt !== null) continue;
      const ownedThreads =
        input.fallbackThreads === undefined
          ? undefined
          : threadsOwnedByBot(
              { id: bot.id, mainThreadId: bot.mainThreadId, environmentId },
              input.fallbackThreads,
            );
      const presence = resolveUnifiedBotPresence({
        botId: bot.id,
        serverPresence: envPresence?.get(bot.id) ?? null,
        threads: ownedThreads,
        fallbackUpdatedAt: bot.updatedAt,
      });
      entries.push({
        key: botRosterKey(environmentId, bot.id),
        environmentId,
        bot,
        id: bot.id,
        name: bot.name,
        updatedAt: bot.updatedAt,
        presence,
      });
    }
  }

  return sortHiveBots(entries);
}

export const agyBotsEnvironmentIdsAtom = Atom.make((get): ReadonlyArray<EnvironmentId> => {
  const ids: EnvironmentId[] = [];
  for (const [environmentId, config] of get(environmentPresentations.serverConfigsAtom)) {
    if (hasAgyBotsCapability(config)) {
      ids.push(environmentId);
    }
  }
  return ids;
}).pipe(Atom.withLabel("nitro:agy-bots:env-ids"));

export const agyBotsV2EnvironmentIdsAtom = Atom.make((get): ReadonlyArray<EnvironmentId> => {
  const ids: EnvironmentId[] = [];
  for (const [environmentId, config] of get(environmentPresentations.serverConfigsAtom)) {
    if (hasAgyBotsV2Capability(config)) {
      ids.push(environmentId);
    }
  }
  return ids;
}).pipe(Atom.withLabel("nitro:agy-bots:v2-env-ids"));

export const agyBotsAvailableAtom = Atom.family((environmentId: EnvironmentId) =>
  Atom.make((get): boolean =>
    hasAgyBotsCapability(get(serverEnvironment.configValueAtom(environmentId))),
  ).pipe(Atom.withLabel(`nitro:agy-bots:available:${environmentId}`)),
);

export const agyBotsV2AvailableAtom = Atom.family((environmentId: EnvironmentId) =>
  Atom.make((get): boolean =>
    hasAgyBotsV2Capability(get(serverEnvironment.configValueAtom(environmentId))),
  ).pipe(Atom.withLabel(`nitro:agy-bots:v2-available:${environmentId}`)),
);

const botsAcrossAtomFamily = Atom.family((environmentIdsKey: string) => {
  const ids = JSON.parse(environmentIdsKey) as EnvironmentId[];
  const sources = ids.map((environmentId) => ({
    environmentId,
    atom: agyBotsR3Environment.live({ environmentId, input: { includeArchived: true } }),
  }));
  return Atom.make((get): ReadonlyArray<EnvironmentBotsEntry> =>
    sources.map(({ environmentId, atom }) => ({ environmentId, result: get(atom) })),
  ).pipe(Atom.withLabel(`nitro:agy-bots:bots-across:${environmentIdsKey}`));
});

const presenceAcrossAtomFamily = Atom.family((environmentIdsKey: string) => {
  const ids = JSON.parse(environmentIdsKey) as EnvironmentId[];
  if (ids.length === 0) {
    return Atom.make(EMPTY_PRESENCE_BY_ENV).pipe(
      Atom.withLabel("nitro:agy-bots:presence-across:empty"),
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
  }).pipe(Atom.withLabel(`nitro:agy-bots:presence-across:${environmentIdsKey}`));
});

function useAgyQueryAtom<A, E>(
  atom: Atom.Atom<AsyncResult.AsyncResult<A, E>> | null,
  fallbackError = m(msg("The environment request failed.")),
): AgyQueryView<A> {
  const result = useAtomValue(atom ?? NO_RESULT_ATOM);
  if (atom === null) {
    return { data: null, error: null, isPending: false, isSuccess: false };
  }
  return {
    data: AsyncResult.getOrElse(result, () => null),
    error: result._tag === "Failure" ? formatAgyCauseError(result.cause, fallbackError) : null,
    isPending: result.waiting,
    isSuccess: result._tag === "Success",
  };
}

type EnvironmentScopedCommand<W, A, E> = AtomCommand<
  { readonly environmentId: EnvironmentId; readonly input: W },
  A,
  E
> & {
  readonly permissionAtom: (environmentId: EnvironmentId | null) => Atom.Atom<boolean>;
};

function useGuardedR3BotCommand<W, A, E>(
  command: EnvironmentScopedCommand<W, A, E>,
  environmentId: EnvironmentId | null,
): AgyGuardedCommand<W, A, E> {
  const hasBots = useHasAgyBotsCapability(environmentId);
  const permitted =
    useAtomValue(
      environmentId !== null && hasBots ? command.permissionAtom(environmentId) : FALSE_ATOM,
    ) === true;
  const allowed = environmentId !== null && hasBots && permitted;

  return {
    allowed,
    run: (input: W) => {
      if (environmentId === null || !hasBots) {
        return unavailableAgyCommandResult<A>(
          m(msg("Bots are not available on the target environment.")),
        ) as Promise<AtomCommandResult<A, E>>;
      }
      if (!permitted) {
        return unavailableAgyCommandResult<A>(
          m(
            msg("You do not have permission to perform this bot action on the target environment."),
          ),
        ) as Promise<AtomCommandResult<A, E>>;
      }
      return runAtomCommand(
        appAtomRegistry,
        command,
        { environmentId, input },
        { reportFailure: false },
      );
    },
  };
}

function useGuardedV2BotCommand<W, A, E>(
  command: EnvironmentScopedCommand<W, A, E>,
  environmentId: EnvironmentId | null,
): AgyGuardedCommand<W, A, E> {
  const hasV2 = useHasAgyBotsV2Capability(environmentId);
  const permitted =
    useAtomValue(
      environmentId !== null && hasV2 ? command.permissionAtom(environmentId) : FALSE_ATOM,
    ) === true;
  const allowed = environmentId !== null && hasV2 && permitted;

  return {
    allowed,
    run: (input: W) => {
      if (environmentId === null || !hasV2) {
        return unavailableAgyCommandResult<A>(
          m(msg("Bots v2 is not available on the target environment.")),
        ) as Promise<AtomCommandResult<A, E>>;
      }
      if (!permitted) {
        return unavailableAgyCommandResult<A>(
          m(
            msg(
              "You do not have permission to perform this Bots v2 action on the target environment.",
            ),
          ),
        ) as Promise<AtomCommandResult<A, E>>;
      }
      return runAtomCommand(
        appAtomRegistry,
        command,
        { environmentId, input },
        { reportFailure: false },
      );
    },
  };
}

export function useHasAgyBotsCapability(environmentId: EnvironmentId | null): boolean {
  return (
    useAtomValue(environmentId === null ? FALSE_ATOM : agyBotsAvailableAtom(environmentId)) === true
  );
}

export function useHasAgyBotsV2Capability(environmentId: EnvironmentId | null): boolean {
  return (
    useAtomValue(environmentId === null ? FALSE_ATOM : agyBotsV2AvailableAtom(environmentId)) ===
    true
  );
}

export function useAgyBotsEnvironmentIds(): ReadonlyArray<EnvironmentId> {
  return useAtomValue(agyBotsEnvironmentIdsAtom);
}

export function useAgyBotsV2EnvironmentIds(): ReadonlyArray<EnvironmentId> {
  return useAtomValue(agyBotsV2EnvironmentIdsAtom);
}

/** Connected/configured environments split by R3 bots and Bots v2 capabilities. */
export function useAgyBotEnvironments(): {
  readonly environments: ReadonlyArray<AgyBotEnvironmentEntry>;
  readonly withBots: ReadonlyArray<AgyBotEnvironmentEntry>;
  readonly withBotsV2: ReadonlyArray<AgyBotEnvironmentEntry>;
} {
  const presentations = useAtomValue(environmentPresentations.presentationsAtom);
  const environments: AgyBotEnvironmentEntry[] = [];
  for (const [environmentId, presentation] of presentations) {
    environments.push({
      environmentId,
      label: presentation.entry.target.label,
      isConnected: presentation.connection.phase === "connected",
      isPinned: presentation.entry.pinned === true,
      hasBots: hasAgyBotsCapability(presentation),
      hasBotsV2: hasAgyBotsV2Capability(presentation),
      presentation,
    });
  }
  const withBots = environments.filter((entry) => entry.hasBots);
  const withBotsV2 = withBots.filter((entry) => entry.hasBotsV2);
  return { environments, withBots, withBotsV2 };
}

/** Multi-environment live bot subscription snapshots. */
export function useBotsAcross(
  environmentIds: Iterable<EnvironmentId>,
): ReadonlyArray<EnvironmentBotsEntry> {
  return useAtomValue(botsAcrossAtomFamily(botEnvironmentIdsKey(environmentIds)));
}

/** Persistent bots for a single environment (active by default, or including archived). */
export function useEnvironmentBots(
  environmentId: EnvironmentId | null,
  options?: { readonly includeArchived?: boolean | undefined },
): ReadonlyArray<BotSummary> {
  const hasBots = useHasAgyBotsCapability(environmentId);
  const result = useAtomValue(
    environmentId !== null && hasBots
      ? agyBotsR3Environment.live({ environmentId, input: { includeArchived: true } })
      : EMPTY_BOT_LIST_RESULT_ATOM,
  );
  if (result._tag !== "Success") return [];
  return options?.includeArchived === true
    ? result.value.bots
    : result.value.bots.filter((bot) => bot.archivedAt === null);
}

/** Archived persistent bots for a single environment. */
export function useArchivedBots(environmentId: EnvironmentId | null): ReadonlyArray<BotSummary> {
  const hasBots = useHasAgyBotsCapability(environmentId);
  const result = useAtomValue(
    environmentId !== null && hasBots
      ? agyBotsR3Environment.live({ environmentId, input: { includeArchived: true } })
      : EMPTY_BOT_LIST_RESULT_ATOM,
  );
  return result._tag === "Success"
    ? result.value.bots.filter((bot) => bot.archivedAt !== null)
    : [];
}

/** Single bot detail, refreshed when the environment live bot list updates. */
export function useBotDetail(
  environmentId: EnvironmentId | null,
  botId: BotId | null,
  enabled = true,
): AgyQueryView<BotGetResult> {
  const hasBots = useHasAgyBotsCapability(environmentId);
  return useAgyQueryAtom(
    enabled && hasBots && environmentId !== null && botId !== null
      ? agyBotsR3Environment.get({ environmentId, input: { id: botId } })
      : null,
  );
}

/** Bot settings for an environment. */
export function useBotSettings(
  environmentId: EnvironmentId | null,
  enabled = true,
): AgyQueryView<BotSettingsResult> {
  const hasBots = useHasAgyBotsCapability(environmentId);
  return useAgyQueryAtom(
    enabled && hasBots && environmentId !== null
      ? agyBotsR3Environment.settings({ environmentId, input: {} })
      : null,
  );
}

/** Markdown memory files for a bot. */
export function useBotMemoryFiles(
  environmentId: EnvironmentId | null,
  botId: BotId | null,
  enabled = true,
): AgyQueryView<BotMemoryListResult> {
  const hasBots = useHasAgyBotsCapability(environmentId);
  return useAgyQueryAtom(
    enabled && hasBots && environmentId !== null && botId !== null
      ? agyBotsR3Environment.memory({ environmentId, input: { botId } })
      : null,
  );
}

/** Contents of a single bot memory file. */
export function useBotMemoryFile(
  environmentId: EnvironmentId | null,
  botId: BotId | null,
  relativePath: string | null,
  enabled = true,
): AgyQueryView<BotMemoryReadResult> {
  const hasBots = useHasAgyBotsCapability(environmentId);
  return useAgyQueryAtom(
    enabled && hasBots && environmentId !== null && botId !== null && relativePath !== null
      ? agyBotsR3Environment.memoryFile({ environmentId, input: { botId, relativePath } })
      : null,
  );
}

/** Playbooks configured for a bot. */
export function useBotPlaybooks(
  environmentId: EnvironmentId | null,
  botId: BotId | null,
  enabled = true,
): AgyQueryView<BotPlaybookListResult> {
  const hasBots = useHasAgyBotsCapability(environmentId);
  return useAgyQueryAtom(
    enabled && hasBots && environmentId !== null && botId !== null
      ? agyBotsR3Environment.playbooks({ environmentId, input: { botId } })
      : null,
  );
}

/** Connected apps catalog for an environment. */
export function useBotConnectedAppsCatalog(
  environmentId: EnvironmentId | null,
  enabled = true,
): AgyQueryView<BotConnectedAppCatalogResult> {
  const hasBots = useHasAgyBotsCapability(environmentId);
  return useAgyQueryAtom(
    enabled && hasBots && environmentId !== null
      ? agyBotsR3Environment.connectedAppsCatalog({ environmentId, input: {} })
      : null,
  );
}

/** Setup recipe for a specific connected app. */
export function useBotConnectedAppSetupRecipe(
  environmentId: EnvironmentId | null,
  appId: string | null,
  enabled = true,
): AgyQueryView<BotConnectedAppSetupRecipeResult> {
  const hasBots = useHasAgyBotsCapability(environmentId);
  return useAgyQueryAtom(
    enabled && hasBots && environmentId !== null && appId !== null
      ? agyBotsR3Environment.connectedAppSetupRecipe({ environmentId, input: { appId } })
      : null,
  );
}

export function useCreateBot(environmentId: EnvironmentId | null) {
  return useGuardedR3BotCommand(agyBotsR3Environment.create, environmentId);
}

export function useUpdateBot(environmentId: EnvironmentId | null) {
  return useGuardedR3BotCommand(agyBotsR3Environment.update, environmentId);
}

export function useDeleteBot(environmentId: EnvironmentId | null) {
  return useGuardedR3BotCommand(agyBotsR3Environment.delete, environmentId);
}

export function useEnsureBotMainThread(environmentId: EnvironmentId | null) {
  return useGuardedR3BotCommand(agyBotsR3Environment.ensureMainThread, environmentId);
}

export function useWriteBotMemoryFile(environmentId: EnvironmentId | null) {
  return useGuardedR3BotCommand(agyBotsR3Environment.writeMemoryFile, environmentId);
}

export function useDeleteBotMemoryFile(environmentId: EnvironmentId | null) {
  return useGuardedR3BotCommand(agyBotsR3Environment.deleteMemoryFile, environmentId);
}

export function useSaveBotPlaybook(environmentId: EnvironmentId | null) {
  return useGuardedR3BotCommand(agyBotsR3Environment.savePlaybook, environmentId);
}

export function useDeleteBotPlaybook(environmentId: EnvironmentId | null) {
  return useGuardedR3BotCommand(agyBotsR3Environment.deletePlaybook, environmentId);
}

export function useConfigureBotConnectedApp(environmentId: EnvironmentId | null) {
  return useGuardedR3BotCommand(agyBotsR3Environment.configureConnectedApp, environmentId);
}

export function useTestBotConnectedApp(environmentId: EnvironmentId | null) {
  return useGuardedR3BotCommand(agyBotsR3Environment.testConnectedApp, environmentId);
}

export function useStartBotWorkflow(environmentId: EnvironmentId | null) {
  return useGuardedR3BotCommand(agyBotsR3Environment.workflowStart, environmentId);
}

export function useStopBotWorkflow(environmentId: EnvironmentId | null) {
  return useGuardedR3BotCommand(agyBotsR3Environment.workflowStop, environmentId);
}

export function useUpdateBotSettings(environmentId: EnvironmentId | null) {
  return useGuardedR3BotCommand(agyBotsR3Environment.updateSettings, environmentId);
}

export function useMoveBotThreadToMachine(environmentId: EnvironmentId | null) {
  return useGuardedR3BotCommand(agyBotsR3Environment.moveThreadToMachine, environmentId);
}

/** Lazy live presence map across V2-capable environments (never subscribes to legacy servers). */
export function useBotPresenceAcross(
  environmentIds?: Iterable<EnvironmentId>,
): ReadonlyMap<EnvironmentId, ReadonlyMap<BotId, AgyBotPresenceEntry>> {
  const supportedV2Ids = useAgyBotsV2EnvironmentIds();
  const effectiveIds = filterV2EnvironmentIds(environmentIds, supportedV2Ids);
  return useAtomValue(presenceAcrossAtomFamily(botEnvironmentIdsKey(effectiveIds)));
}

/** Lazy live presence map for a single environment (empty map on legacy servers). */
export function useBotPresenceForEnvironment(
  environmentId: EnvironmentId | null,
): ReadonlyMap<BotId, AgyBotPresenceEntry> {
  const hasV2 = useHasAgyBotsV2Capability(environmentId);
  const result = useAtomValue(
    environmentId !== null && hasV2
      ? agyBotsV2Environment.presence({ environmentId, input: {} })
      : EMPTY_PRESENCE_RESULT_ATOM,
  );
  return result._tag === "Success" ? result.value : EMPTY_PRESENCE_BY_BOT;
}

/** Lazy live presence entry for a single bot (null on legacy servers or before hydration). */
export function useBotPresence(
  environmentId: EnvironmentId | null,
  botId: BotId | null,
): AgyBotPresenceEntry | null {
  const presenceMap = useBotPresenceForEnvironment(environmentId);
  return botId === null ? null : (presenceMap.get(botId) ?? null);
}

/** Bot Profile v2 + operational budget usage, gated on `capabilities.agyBotsSwarmV2`. */
export function useBotProfileV2(
  environmentId: EnvironmentId | null,
  botId: BotId | null,
  enabled = true,
): AgyQueryView<AgyBotProfileGetResult> {
  const hasV2 = useHasAgyBotsV2Capability(environmentId);
  return useAgyQueryAtom(
    enabled && hasV2 && environmentId !== null && botId !== null
      ? agyBotsV2Environment.profile({ environmentId, input: { botId } })
      : null,
  );
}

/** Curated 6-archetype Hatch catalog, gated on `capabilities.agyBotsSwarmV2`. */
export function useBotArchetypes(
  environmentId: EnvironmentId | null,
  enabled = true,
): AgyQueryView<AgyBotArchetypesListResult> {
  const hasV2 = useHasAgyBotsV2Capability(environmentId);
  return useAgyQueryAtom(
    enabled && hasV2 && environmentId !== null
      ? agyBotsV2Environment.archetypes({ environmentId, input: {} })
      : null,
  );
}

/** Structured bot memory query (category, FTS query, pinned filter, MEMORY.md import). */
export function useBotStructuredMemory(
  environmentId: EnvironmentId | null,
  input: AgyBotMemoryQueryInput | null,
  enabled = true,
): AgyQueryView<AgyBotMemoryQueryResult> {
  const hasV2 = useHasAgyBotsV2Capability(environmentId);
  return useAgyQueryAtom(
    enabled && hasV2 && environmentId !== null && input !== null
      ? agyBotsV2Environment.structuredMemory({ environmentId, input })
      : null,
  );
}

/** Playbook version history, gated on `capabilities.agyBotsSwarmV2`. */
export function usePlaybookVersions(
  environmentId: EnvironmentId | null,
  botId: BotId | null,
  playbookSlug: string | null,
  enabled = true,
  limit = 25,
): AgyQueryView<AgyPlaybookVersionsListResult> {
  const hasV2 = useHasAgyBotsV2Capability(environmentId);
  return useAgyQueryAtom(
    enabled && hasV2 && environmentId !== null && botId !== null && playbookSlug !== null
      ? agyBotsV2Environment.playbookVersions({
          environmentId,
          input: { botId, playbookSlug, limit },
        })
      : null,
  );
}

/** Cron and event triggers for a bot, gated on `capabilities.agyBotsSwarmV2`. */
export function useBotTriggers(
  environmentId: EnvironmentId | null,
  input: AgyBotTriggersListInput | null,
  enabled = true,
): AgyQueryView<AgyBotTriggersListResult> {
  const hasV2 = useHasAgyBotsV2Capability(environmentId);
  return useAgyQueryAtom(
    enabled && hasV2 && environmentId !== null && input !== null
      ? agyBotsV2Environment.triggers({ environmentId, input })
      : null,
  );
}

/** Execution audit trail for a bot, gated on `capabilities.agyBotsSwarmV2`. */
export function useBotAuditTrail(
  environmentId: EnvironmentId | null,
  input: AgyBotAuditListInput | null,
  enabled = true,
): AgyQueryView<AgyBotAuditListResult> {
  const hasV2 = useHasAgyBotsV2Capability(environmentId);
  return useAgyQueryAtom(
    enabled && hasV2 && environmentId !== null && input !== null
      ? agyBotsV2Environment.auditTrail({ environmentId, input })
      : null,
  );
}

/** Shared Multi-Bot Spaces list, gated on `capabilities.agyBotsSwarmV2`. */
export function useSpaces(
  environmentId: EnvironmentId | null,
  input: AgySpacesListInput = {},
  enabled = true,
): AgyQueryView<AgySpacesListResult> {
  const hasV2 = useHasAgyBotsV2Capability(environmentId);
  return useAgyQueryAtom(
    enabled && hasV2 && environmentId !== null
      ? agyBotsV2Environment.spaces({ environmentId, input })
      : null,
  );
}

/** Shared Space detail and artifact catalog, gated on `capabilities.agyBotsSwarmV2`. */
export function useSpaceDetail(
  environmentId: EnvironmentId | null,
  spaceId: SpaceId | null,
  enabled = true,
): AgyQueryView<AgySpaceGetResult> {
  const hasV2 = useHasAgyBotsV2Capability(environmentId);
  return useAgyQueryAtom(
    enabled && hasV2 && environmentId !== null && spaceId !== null
      ? agyBotsV2Environment.spaceDetail({ environmentId, input: { spaceId } })
      : null,
  );
}

/** Read a single Shared Space artifact, gated on `capabilities.agyBotsSwarmV2`. */
export function useSpaceArtifact(
  environmentId: EnvironmentId | null,
  spaceId: SpaceId | null,
  relativePath: string | null,
  enabled = true,
): AgyQueryView<AgySpaceReadArtifactResult> {
  const hasV2 = useHasAgyBotsV2Capability(environmentId);
  return useAgyQueryAtom(
    enabled && hasV2 && environmentId !== null && spaceId !== null && relativePath !== null
      ? agyBotsV2Environment.readSpaceArtifact({
          environmentId,
          input: { spaceId, relativePath },
        })
      : null,
  );
}

export function useBotMemoryPermissions(environmentId: EnvironmentId | null) {
  const hasV2 = useHasAgyBotsV2Capability(environmentId);
  const canUpsert =
    useAtomValue(
      environmentId !== null && hasV2
        ? agyBotsV2Environment.upsertMemory.permissionAtom(environmentId)
        : FALSE_ATOM,
    ) === true;
  const canPin =
    useAtomValue(
      environmentId !== null && hasV2
        ? agyBotsV2Environment.pinMemory.permissionAtom(environmentId)
        : FALSE_ATOM,
    ) === true;
  const canDelete =
    useAtomValue(
      environmentId !== null && hasV2
        ? agyBotsV2Environment.deleteMemory.permissionAtom(environmentId)
        : FALSE_ATOM,
    ) === true;
  const canBulkCleanup =
    useAtomValue(
      environmentId !== null && hasV2
        ? agyBotsV2Environment.bulkCleanupMemory.permissionAtom(environmentId)
        : FALSE_ATOM,
    ) === true;
  return { canUpsert, canPin, canDelete, canBulkCleanup } as const;
}

export function usePlaybookVersionPermissions(environmentId: EnvironmentId | null) {
  const hasV2 = useHasAgyBotsV2Capability(environmentId);
  const canSaveVersion =
    useAtomValue(
      environmentId !== null && hasV2
        ? agyBotsV2Environment.savePlaybookVersion.permissionAtom(environmentId)
        : FALSE_ATOM,
    ) === true;
  const canRollback =
    useAtomValue(
      environmentId !== null && hasV2
        ? agyBotsV2Environment.rollbackPlaybook.permissionAtom(environmentId)
        : FALSE_ATOM,
    ) === true;
  const canUpdateSteps =
    useAtomValue(
      environmentId !== null && hasV2
        ? agyBotsV2Environment.updateWorkflowSteps.permissionAtom(environmentId)
        : FALSE_ATOM,
    ) === true;
  const canReplay =
    useAtomValue(
      environmentId !== null && hasV2
        ? agyBotsV2Environment.replayWorkflow.permissionAtom(environmentId)
        : FALSE_ATOM,
    ) === true;
  return { canSaveVersion, canRollback, canUpdateSteps, canReplay } as const;
}

export function useBotTriggerPermissions(environmentId: EnvironmentId | null) {
  const hasV2 = useHasAgyBotsV2Capability(environmentId);
  const canUpsert =
    useAtomValue(
      environmentId !== null && hasV2
        ? agyBotsV2Environment.upsertTrigger.permissionAtom(environmentId)
        : FALSE_ATOM,
    ) === true;
  const canDelete =
    useAtomValue(
      environmentId !== null && hasV2
        ? agyBotsV2Environment.deleteTrigger.permissionAtom(environmentId)
        : FALSE_ATOM,
    ) === true;
  const canRunNow =
    useAtomValue(
      environmentId !== null && hasV2
        ? agyBotsV2Environment.runTriggerNow.permissionAtom(environmentId)
        : FALSE_ATOM,
    ) === true;
  return { canUpsert, canDelete, canRunNow } as const;
}

export function useSpacePermissions(environmentId: EnvironmentId | null) {
  const hasV2 = useHasAgyBotsV2Capability(environmentId);
  const canUpsert =
    useAtomValue(
      environmentId !== null && hasV2
        ? agyBotsV2Environment.upsertSpace.permissionAtom(environmentId)
        : FALSE_ATOM,
    ) === true;
  const canDelete =
    useAtomValue(
      environmentId !== null && hasV2
        ? agyBotsV2Environment.deleteSpace.permissionAtom(environmentId)
        : FALSE_ATOM,
    ) === true;
  const canWriteArtifact =
    useAtomValue(
      environmentId !== null && hasV2
        ? agyBotsV2Environment.writeSpaceArtifact.permissionAtom(environmentId)
        : FALSE_ATOM,
    ) === true;
  const canDeleteArtifact =
    useAtomValue(
      environmentId !== null && hasV2
        ? agyBotsV2Environment.deleteSpaceArtifact.permissionAtom(environmentId)
        : FALSE_ATOM,
    ) === true;
  return { canUpsert, canDelete, canWriteArtifact, canDeleteArtifact } as const;
}

export function useUpdateBotProfileV2(
  environmentId: EnvironmentId | null,
): AgyGuardedCommand<AgyBotProfileUpdateInput, AgyBotProfileUpdateResult> {
  return useGuardedV2BotCommand(agyBotsV2Environment.updateProfile, environmentId);
}

export function useHatchBotArchetype(
  environmentId: EnvironmentId | null,
): AgyGuardedCommand<AgyBotArchetypeHatchInput, AgyBotArchetypeHatchResult> {
  return useGuardedV2BotCommand(agyBotsV2Environment.hatchArchetype, environmentId);
}

export function useUpsertBotMemory(
  environmentId: EnvironmentId | null,
): AgyGuardedCommand<AgyBotMemoryUpsertInput, AgyBotMemoryUpsertResult> {
  return useGuardedV2BotCommand(agyBotsV2Environment.upsertMemory, environmentId);
}

export function usePinBotMemory(
  environmentId: EnvironmentId | null,
): AgyGuardedCommand<AgyBotMemoryPinInput, AgyBotMemoryPinResult> {
  return useGuardedV2BotCommand(agyBotsV2Environment.pinMemory, environmentId);
}

export function useDeleteBotMemory(
  environmentId: EnvironmentId | null,
): AgyGuardedCommand<AgyBotMemoryDeleteInput, AgyBotMemoryDeleteResult> {
  return useGuardedV2BotCommand(agyBotsV2Environment.deleteMemory, environmentId);
}

export function useBulkCleanupBotMemory(
  environmentId: EnvironmentId | null,
): AgyGuardedCommand<AgyBotMemoryBulkCleanupInput, AgyBotMemoryBulkCleanupResult> {
  return useGuardedV2BotCommand(agyBotsV2Environment.bulkCleanupMemory, environmentId);
}

export function useSavePlaybookVersion(
  environmentId: EnvironmentId | null,
): AgyGuardedCommand<AgyPlaybookSaveVersionInput, AgyPlaybookSaveVersionResult> {
  return useGuardedV2BotCommand(agyBotsV2Environment.savePlaybookVersion, environmentId);
}

export function useRollbackPlaybook(
  environmentId: EnvironmentId | null,
): AgyGuardedCommand<AgyPlaybookRollbackInput, AgyPlaybookRollbackResult> {
  return useGuardedV2BotCommand(agyBotsV2Environment.rollbackPlaybook, environmentId);
}

export function useUpdateWorkflowSteps(
  environmentId: EnvironmentId | null,
): AgyGuardedCommand<AgyWorkflowUpdateStepsInput, AgyWorkflowUpdateStepsResult> {
  return useGuardedV2BotCommand(agyBotsV2Environment.updateWorkflowSteps, environmentId);
}

export function useReplayWorkflow(
  environmentId: EnvironmentId | null,
): AgyGuardedCommand<AgyWorkflowReplayInput, AgyWorkflowReplayResult> {
  return useGuardedV2BotCommand(agyBotsV2Environment.replayWorkflow, environmentId);
}

export function useUpsertBotTrigger(
  environmentId: EnvironmentId | null,
): AgyGuardedCommand<AgyBotTriggerUpsertInput, AgyBotTriggerUpsertResult> {
  return useGuardedV2BotCommand(agyBotsV2Environment.upsertTrigger, environmentId);
}

export function useDeleteBotTrigger(
  environmentId: EnvironmentId | null,
): AgyGuardedCommand<AgyBotTriggerDeleteInput, AgyBotTriggerDeleteResult> {
  return useGuardedV2BotCommand(agyBotsV2Environment.deleteTrigger, environmentId);
}

export function useRunBotTriggerNow(
  environmentId: EnvironmentId | null,
): AgyGuardedCommand<AgyBotTriggerRunNowInput, AgyBotTriggerRunNowResult> {
  return useGuardedV2BotCommand(agyBotsV2Environment.runTriggerNow, environmentId);
}

export function useBotRunControl(
  environmentId: EnvironmentId | null,
): AgyGuardedCommand<AgyBotRunControlInput, AgyBotRunControlResult> {
  return useGuardedV2BotCommand(agyBotsV2Environment.runControl, environmentId);
}

export function useUpsertSpace(
  environmentId: EnvironmentId | null,
): AgyGuardedCommand<AgySpaceUpsertInput, AgySpaceUpsertResult> {
  return useGuardedV2BotCommand(agyBotsV2Environment.upsertSpace, environmentId);
}

export function useDeleteSpace(
  environmentId: EnvironmentId | null,
): AgyGuardedCommand<AgySpaceDeleteInput, AgySpaceDeleteResult> {
  return useGuardedV2BotCommand(agyBotsV2Environment.deleteSpace, environmentId);
}

export function useWriteSpaceArtifact(
  environmentId: EnvironmentId | null,
): AgyGuardedCommand<AgySpaceWriteArtifactInput, AgySpaceWriteArtifactResult> {
  return useGuardedV2BotCommand(agyBotsV2Environment.writeSpaceArtifact, environmentId);
}

export function useDeleteSpaceArtifact(
  environmentId: EnvironmentId | null,
): AgyGuardedCommand<AgySpaceDeleteArtifactInput, AgySpaceDeleteArtifactResult> {
  return useGuardedV2BotCommand(agyBotsV2Environment.deleteSpaceArtifact, environmentId);
}

export function useEscalateBotToSwarm(
  environmentId: EnvironmentId | null,
): AgyGuardedCommand<AgyBotEscalateToSwarmInput, AgyBotEscalateToSwarmResult> {
  return useGuardedV2BotCommand(agyBotsV2Environment.escalateToSwarm, environmentId);
}

// Re-export pure client-runtime selectors directly so Wave B imports from one Nitro state module.
export {
  applyAgyBotPresenceDelta,
  botThreadOwners,
  computeBudgetUtilization,
  presenceStateToLegacyActivity,
  resolveUnifiedBotPresence,
  sortHiveBots,
  summarizePresenceCounts,
  threadOwnerKey,
  threadsOwnedByBot,
  withUnifiedBotPresence,
};

export type {
  AgyBotPresenceCounts,
  AgyBudgetDimension,
  AgyBudgetDimensionUtilization,
  AgyBudgetUsageMetrics,
  AgyBudgetUtilizationSummary,
  PresenceCountSubject,
  SortableHiveBot,
  SortableHiveBotPresence,
  UnifiedBotFallbackThread,
  UnifiedBotOwnedThread,
  UnifiedBotOwner,
  UnifiedBotPresence,
  UnifiedBotPresenceInput,
};
