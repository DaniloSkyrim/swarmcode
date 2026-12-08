import { useAtomValue } from "@effect/atom-react";
import { createAgyBotsV2EnvironmentAtoms } from "@t3tools/client-runtime/state/agy-bots-v2";
import {
  createEnvironmentRpcCommand,
  type AtomCommand,
  type AtomCommandResult,
} from "@t3tools/client-runtime/state/runtime";
import {
  WS_METHODS,
  type AgyBotArchetypeHatchInput,
  type AgyBotArchetypeHatchResult,
  type AgyBotArchetypesListResult,
  type AgyBotAuditListInput,
  type AgyBotAuditListResult,
  type AgyBotEscalateToSwarmInput,
  type AgyBotEscalateToSwarmResult,
  type AgyBotMemoryBulkCleanupInput,
  type AgyBotMemoryBulkCleanupResult,
  type AgyBotMemoryDeleteInput,
  type AgyBotMemoryDeleteResult,
  type AgyBotMemoryPinInput,
  type AgyBotMemoryPinResult,
  type AgyBotMemoryQueryInput,
  type AgyBotMemoryQueryResult,
  type AgyBotMemoryUpsertInput,
  type AgyBotMemoryUpsertResult,
  type AgyBotPresenceEntry,
  type AgyBotProfileGetResult,
  type AgyBotProfileUpdateInput,
  type AgyBotProfileUpdateResult,
  type AgyBotRunControlInput,
  type AgyBotRunControlResult,
  type AgyBotTriggerDeleteInput,
  type AgyBotTriggerDeleteResult,
  type AgyBotTriggerRunNowInput,
  type AgyBotTriggerRunNowResult,
  type AgyBotTriggerUpsertInput,
  type AgyBotTriggerUpsertResult,
  type AgyBotTriggersListInput,
  type AgyBotTriggersListResult,
  type AgyPlaybookRollbackInput,
  type AgyPlaybookRollbackResult,
  type AgyPlaybookSaveVersionInput,
  type AgyPlaybookSaveVersionResult,
  type AgyPlaybookVersionsListInput,
  type AgyPlaybookVersionsListResult,
  type AgySpaceDeleteArtifactInput,
  type AgySpaceDeleteArtifactResult,
  type AgySpaceDeleteInput,
  type AgySpaceDeleteResult,
  type AgySpaceGetInput,
  type AgySpaceGetResult,
  type AgySpaceReadArtifactInput,
  type AgySpaceReadArtifactResult,
  type AgySpaceUpsertInput,
  type AgySpaceUpsertResult,
  type AgySpaceWriteArtifactInput,
  type AgySpaceWriteArtifactResult,
  type AgySpacesListInput,
  type AgySpacesListResult,
  type AgyWorkflowReplayInput,
  type AgyWorkflowReplayResult,
  type AgyWorkflowUpdateStepsInput,
  type AgyWorkflowUpdateStepsResult,
  type BotCreateInput,
  type BotEnsureMainThreadResult,
  type BotId,
  type EnvironmentId,
} from "@t3tools/contracts";
import * as Cause from "effect/Cause";
import { AsyncResult, Atom } from "effect/reactivity";
import { useMessages } from "gt-react";

import { connectionAtomRuntime } from "../connection/runtime";
import { primaryEnvironmentIdAtom } from "./primaryEnvironment";
import { type EnvironmentQueryView, useEnvironmentQuery } from "./query";
import { environmentServerConfigsAtom } from "./server";
import { useAtomCommand } from "./use-atom-command";

const agyBotsV2Environment = createAgyBotsV2EnvironmentAtoms(connectionAtomRuntime);

const createBotOnEnvironmentCommand = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "web-agy-bots-v2:bots-create",
  tag: WS_METHODS.botsCreate,
});

const ensureBotMainThreadOnEnvironmentCommand = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "web-agy-bots-v2:bots-ensure-main-thread",
  tag: WS_METHODS.botsEnsureMainThread,
});

const EMPTY_PRESENCE_MAP: ReadonlyMap<BotId, AgyBotPresenceEntry> = new Map();
const EMPTY_PRESENCE_RESULT_ATOM = Atom.make(
  AsyncResult.success<ReadonlyMap<BotId, AgyBotPresenceEntry>, unknown>(EMPTY_PRESENCE_MAP),
).pipe(Atom.withLabel("web-agy-bots-v2:empty-presence"));
const FALSE_ATOM = Atom.make(false).pipe(Atom.withLabel("web-agy-bots-v2:false"));

const EMPTY_PRESENCE_LIST: readonly AgyBotPresenceEntry[] = [];

function stringArraysEqual(left: readonly string[], right: readonly string[]): boolean {
  if (left === right) return true;
  if (left.length !== right.length) return false;
  for (let i = 0; i < left.length; i += 1) {
    if (left[i] !== right[i]) return false;
  }
  return true;
}

function presenceEntryEqual(left: AgyBotPresenceEntry, right: AgyBotPresenceEntry): boolean {
  if (left === right) return true;
  return (
    left.botId === right.botId &&
    left.state === right.state &&
    left.currentTaskTitle === right.currentTaskTitle &&
    left.currentToolLabel === right.currentToolLabel &&
    left.progressPercent === right.progressPercent &&
    left.activeRoutineId === right.activeRoutineId &&
    left.activeRoutineName === right.activeRoutineName &&
    left.activeThreadId === right.activeThreadId &&
    left.paused === right.paused &&
    left.pendingNeedsYouCount === right.pendingNeedsYouCount &&
    left.activeModelLabel === right.activeModelLabel &&
    left.failoverActive === right.failoverActive &&
    left.blockedReason === right.blockedReason &&
    left.lastActivityAt === right.lastActivityAt &&
    stringArraysEqual(left.activeSwarmIds, right.activeSwarmIds)
  );
}

export function presenceListsEqual(
  left: readonly AgyBotPresenceEntry[],
  right: readonly AgyBotPresenceEntry[],
): boolean {
  if (left === right) return true;
  if (left.length !== right.length) return false;
  for (let i = 0; i < left.length; i += 1) {
    if (!presenceEntryEqual(left[i]!, right[i]!)) return false;
  }
  return true;
}

let previousAgyBotsV2EnvIds: readonly EnvironmentId[] = [];
const agyBotsV2EnvironmentIdsAtom = Atom.make((get): readonly EnvironmentId[] => {
  const primary = get(primaryEnvironmentIdAtom);
  const ids: EnvironmentId[] = [];
  for (const [environmentId, config] of get(environmentServerConfigsAtom)) {
    if (config.environment.capabilities.agyBotsSwarmV2 === true) {
      ids.push(environmentId);
    }
  }
  const sorted = ids.toSorted(
    (left, right) => Number(right === primary) - Number(left === primary),
  );
  if (stringArraysEqual(previousAgyBotsV2EnvIds, sorted)) {
    return previousAgyBotsV2EnvIds;
  }
  previousAgyBotsV2EnvIds = sorted;
  return sorted;
}).pipe(Atom.withLabel("web-agy-bots-v2-environment-ids"));

const agyBotsV2AvailableAtom = Atom.family((environmentId: EnvironmentId) =>
  Atom.make(
    (get): boolean =>
      get(environmentServerConfigsAtom).get(environmentId)?.environment.capabilities
        .agyBotsSwarmV2 === true,
  ).pipe(Atom.withLabel(`web-agy-bots-v2-available:${environmentId}`)),
);

const presenceAcrossAtomFamily = Atom.family((key: string) => {
  let previous: readonly AgyBotPresenceEntry[] = EMPTY_PRESENCE_LIST;
  return Atom.make((get): readonly AgyBotPresenceEntry[] => {
    if (key.length === 0) return EMPTY_PRESENCE_LIST;
    const environmentIds = key.split("\0") as EnvironmentId[];
    const entries: AgyBotPresenceEntry[] = [];
    for (const environmentId of environmentIds) {
      if (!get(agyBotsV2AvailableAtom(environmentId))) continue;
      const result = get(agyBotsV2Environment.presence({ environmentId, input: {} }));
      if (result._tag === "Success") {
        for (const entry of result.value.values()) {
          entries.push(entry);
        }
      }
    }
    if (entries.length === 0) {
      previous = EMPTY_PRESENCE_LIST;
      return EMPTY_PRESENCE_LIST;
    }
    if (presenceListsEqual(previous, entries)) {
      return previous;
    }
    previous = entries;
    return entries;
  }).pipe(Atom.withLabel(`web-agy-bots-v2-presence-across:${key}`));
});

function presenceAcrossKey(environmentIds: readonly EnvironmentId[]): string {
  if (environmentIds.length === 0) return "";
  return [...new Set(environmentIds)].toSorted().join("\0");
}

function extractPresenceMap(
  result: AsyncResult.AsyncResult<ReadonlyMap<BotId, AgyBotPresenceEntry>, unknown>,
): ReadonlyMap<BotId, AgyBotPresenceEntry> {
  return AsyncResult.getOrElse(result, () => EMPTY_PRESENCE_MAP);
}

function unavailableResult<A>(message: string): Promise<AtomCommandResult<A, unknown>> {
  return Promise.resolve(AsyncResult.failure<A, unknown>(Cause.fail(new Error(message))));
}

export interface AgyBotsV2Action<W, A, E = unknown> {
  readonly allowed: boolean;
  readonly run: (input: W) => Promise<AtomCommandResult<A, E>>;
}

function useGuardedAgyBotsV2Action<W, A, E>(
  command: AtomCommand<{ environmentId: EnvironmentId; input: W }, A, E> & {
    readonly permissionAtom: (environmentId: EnvironmentId | null) => Atom.Atom<boolean>;
  },
  environmentId: EnvironmentId | null,
): AgyBotsV2Action<W, A, E> {
  const available = useAgyBotsV2Available(environmentId);
  const permitted = useAtomValue(command.permissionAtom(environmentId)) === true;
  const runCommand = useAtomCommand(command, { reportFailure: false });
  const allowed = available && permitted && environmentId !== null;

  return {
    allowed,
    run: (input: W) => {
      if (environmentId === null || !available) {
        return unavailableResult<A>(
          "Bots v2 is not available on the target environment.",
        ) as Promise<AtomCommandResult<A, E>>;
      }
      if (!permitted) {
        return unavailableResult<A>(
          "You do not have permission to perform this action on the target environment.",
        ) as Promise<AtomCommandResult<A, E>>;
      }
      return runCommand({ environmentId, input });
    },
  };
}

export function useAgyBotsV2EnvironmentIds(): readonly EnvironmentId[] {
  const value = useAtomValue(agyBotsV2EnvironmentIdsAtom);
  return Array.isArray(value) ? value : [];
}

export function useAgyBotsV2Available(environmentId: EnvironmentId | null): boolean {
  return (
    useAtomValue(environmentId === null ? FALSE_ATOM : agyBotsV2AvailableAtom(environmentId)) ===
    true
  );
}

function useAgyBotPresenceMap(
  environmentId: EnvironmentId | null,
): ReadonlyMap<BotId, AgyBotPresenceEntry> {
  const available = useAgyBotsV2Available(environmentId);
  const targetAtom =
    available && environmentId !== null
      ? agyBotsV2Environment.presence({ environmentId, input: {} })
      : EMPTY_PRESENCE_RESULT_ATOM;
  const map = useAtomValue(targetAtom, extractPresenceMap);
  return map instanceof Map ? map : EMPTY_PRESENCE_MAP;
}

export function useAgyBotPresence(
  environmentId: EnvironmentId | null,
  botId: BotId | null,
): AgyBotPresenceEntry | null {
  const map = useAgyBotPresenceMap(environmentId);
  return botId === null || !(map instanceof Map) ? null : (map.get(botId) ?? null);
}

export function useAgyBotPresenceAcross(
  environmentIds: readonly EnvironmentId[],
): readonly AgyBotPresenceEntry[] {
  const value = useAtomValue(presenceAcrossAtomFamily(presenceAcrossKey(environmentIds)));
  return Array.isArray(value) ? value : [];
}

export function useAgyBotProfile(
  environmentId: EnvironmentId | null,
  botId: BotId | null,
): EnvironmentQueryView<AgyBotProfileGetResult, unknown> {
  const resolve = useMessages();
  const available = useAgyBotsV2Available(environmentId);
  return useEnvironmentQuery(
    available && environmentId !== null && botId !== null
      ? agyBotsV2Environment.profile({ environmentId, input: { botId } })
      : null,
    resolve,
  );
}

export function useAgyBotArchetypes(
  environmentId: EnvironmentId | null,
): EnvironmentQueryView<AgyBotArchetypesListResult, unknown> {
  const resolve = useMessages();
  const available = useAgyBotsV2Available(environmentId);
  return useEnvironmentQuery(
    available && environmentId !== null
      ? agyBotsV2Environment.archetypes({ environmentId, input: {} })
      : null,
    resolve,
  );
}

export function useAgyBotStructuredMemory(
  environmentId: EnvironmentId | null,
  queryInput: AgyBotMemoryQueryInput | null,
): EnvironmentQueryView<AgyBotMemoryQueryResult, unknown> {
  const resolve = useMessages();
  const available = useAgyBotsV2Available(environmentId);
  return useEnvironmentQuery(
    available && environmentId !== null && queryInput !== null
      ? agyBotsV2Environment.structuredMemory({ environmentId, input: queryInput })
      : null,
    resolve,
  );
}

export function useUpdateAgyBotProfile(
  environmentId: EnvironmentId | null,
): AgyBotsV2Action<AgyBotProfileUpdateInput, AgyBotProfileUpdateResult, unknown> {
  return useGuardedAgyBotsV2Action(agyBotsV2Environment.updateProfile, environmentId);
}

export function useHatchAgyBotArchetype(
  environmentId: EnvironmentId | null,
): AgyBotsV2Action<AgyBotArchetypeHatchInput, AgyBotArchetypeHatchResult, unknown> {
  return useGuardedAgyBotsV2Action(agyBotsV2Environment.hatchArchetype, environmentId);
}

export function useUpsertAgyBotMemory(
  environmentId: EnvironmentId | null,
): AgyBotsV2Action<AgyBotMemoryUpsertInput, AgyBotMemoryUpsertResult, unknown> {
  return useGuardedAgyBotsV2Action(agyBotsV2Environment.upsertMemory, environmentId);
}

export function usePinAgyBotMemory(
  environmentId: EnvironmentId | null,
): AgyBotsV2Action<AgyBotMemoryPinInput, AgyBotMemoryPinResult, unknown> {
  return useGuardedAgyBotsV2Action(agyBotsV2Environment.pinMemory, environmentId);
}

export function useDeleteAgyBotMemory(
  environmentId: EnvironmentId | null,
): AgyBotsV2Action<AgyBotMemoryDeleteInput, AgyBotMemoryDeleteResult, unknown> {
  return useGuardedAgyBotsV2Action(agyBotsV2Environment.deleteMemory, environmentId);
}

export function useBulkCleanupAgyBotMemory(
  environmentId: EnvironmentId | null,
): AgyBotsV2Action<AgyBotMemoryBulkCleanupInput, AgyBotMemoryBulkCleanupResult, unknown> {
  return useGuardedAgyBotsV2Action(agyBotsV2Environment.bulkCleanupMemory, environmentId);
}

export function useCreateBotOnEnvironment(): (args: {
  readonly environmentId: EnvironmentId;
  readonly input: BotCreateInput;
}) => Promise<AtomCommandResult<unknown, unknown>> {
  return useAtomCommand(createBotOnEnvironmentCommand, { reportFailure: false });
}

export function useEnsureBotMainThreadOnEnvironment(): (args: {
  readonly environmentId: EnvironmentId;
  readonly input: { readonly botId: BotId };
}) => Promise<AtomCommandResult<BotEnsureMainThreadResult, unknown>> {
  return useAtomCommand(ensureBotMainThreadOnEnvironmentCommand, { reportFailure: false });
}

export function useAgyPlaybookVersions(
  environmentId: EnvironmentId | null,
  input: AgyPlaybookVersionsListInput | null,
): EnvironmentQueryView<AgyPlaybookVersionsListResult, unknown> {
  const resolve = useMessages();
  const available = useAgyBotsV2Available(environmentId);
  return useEnvironmentQuery(
    available && environmentId !== null && input !== null
      ? agyBotsV2Environment.playbookVersions({ environmentId, input })
      : null,
    resolve,
  );
}

export function useSaveAgyPlaybookVersion(
  environmentId: EnvironmentId | null,
): AgyBotsV2Action<AgyPlaybookSaveVersionInput, AgyPlaybookSaveVersionResult, unknown> {
  return useGuardedAgyBotsV2Action(agyBotsV2Environment.savePlaybookVersion, environmentId);
}

export function useRollbackAgyPlaybook(
  environmentId: EnvironmentId | null,
): AgyBotsV2Action<AgyPlaybookRollbackInput, AgyPlaybookRollbackResult, unknown> {
  return useGuardedAgyBotsV2Action(agyBotsV2Environment.rollbackPlaybook, environmentId);
}

export function useAgyBotTriggers(
  environmentId: EnvironmentId | null,
  input: AgyBotTriggersListInput | null,
): EnvironmentQueryView<AgyBotTriggersListResult, unknown> {
  const resolve = useMessages();
  const available = useAgyBotsV2Available(environmentId);
  return useEnvironmentQuery(
    available && environmentId !== null && input !== null
      ? agyBotsV2Environment.triggers({ environmentId, input })
      : null,
    resolve,
  );
}

export function useUpsertAgyBotTrigger(
  environmentId: EnvironmentId | null,
): AgyBotsV2Action<AgyBotTriggerUpsertInput, AgyBotTriggerUpsertResult, unknown> {
  return useGuardedAgyBotsV2Action(agyBotsV2Environment.upsertTrigger, environmentId);
}

export function useDeleteAgyBotTrigger(
  environmentId: EnvironmentId | null,
): AgyBotsV2Action<AgyBotTriggerDeleteInput, AgyBotTriggerDeleteResult, unknown> {
  return useGuardedAgyBotsV2Action(agyBotsV2Environment.deleteTrigger, environmentId);
}

export function useRunAgyBotTriggerNow(
  environmentId: EnvironmentId | null,
): AgyBotsV2Action<AgyBotTriggerRunNowInput, AgyBotTriggerRunNowResult, unknown> {
  return useGuardedAgyBotsV2Action(agyBotsV2Environment.runTriggerNow, environmentId);
}

export function useAgyBotAuditTrail(
  environmentId: EnvironmentId | null,
  input: AgyBotAuditListInput | null,
): EnvironmentQueryView<AgyBotAuditListResult, unknown> {
  const resolve = useMessages();
  const available = useAgyBotsV2Available(environmentId);
  return useEnvironmentQuery(
    available && environmentId !== null && input !== null
      ? agyBotsV2Environment.auditTrail({ environmentId, input })
      : null,
    resolve,
  );
}

export function useAgyBotRunControl(
  environmentId: EnvironmentId | null,
): AgyBotsV2Action<AgyBotRunControlInput, AgyBotRunControlResult, unknown> {
  return useGuardedAgyBotsV2Action(agyBotsV2Environment.runControl, environmentId);
}

export function useUpdateAgyWorkflowSteps(
  environmentId: EnvironmentId | null,
): AgyBotsV2Action<AgyWorkflowUpdateStepsInput, AgyWorkflowUpdateStepsResult, unknown> {
  return useGuardedAgyBotsV2Action(agyBotsV2Environment.updateWorkflowSteps, environmentId);
}

export function useReplayAgyWorkflow(
  environmentId: EnvironmentId | null,
): AgyBotsV2Action<AgyWorkflowReplayInput, AgyWorkflowReplayResult, unknown> {
  return useGuardedAgyBotsV2Action(agyBotsV2Environment.replayWorkflow, environmentId);
}

export function useAgySpaces(
  environmentId: EnvironmentId | null,
  input: AgySpacesListInput | null = {},
): EnvironmentQueryView<AgySpacesListResult, unknown> {
  const resolve = useMessages();
  const available = useAgyBotsV2Available(environmentId);
  return useEnvironmentQuery(
    available && environmentId !== null && input !== null
      ? agyBotsV2Environment.spaces({ environmentId, input })
      : null,
    resolve,
  );
}

export function useAgySpaceDetail(
  environmentId: EnvironmentId | null,
  input: AgySpaceGetInput | null,
): EnvironmentQueryView<AgySpaceGetResult, unknown> {
  const resolve = useMessages();
  const available = useAgyBotsV2Available(environmentId);
  return useEnvironmentQuery(
    available && environmentId !== null && input !== null
      ? agyBotsV2Environment.spaceDetail({ environmentId, input })
      : null,
    resolve,
  );
}

export function useReadAgySpaceArtifact(
  environmentId: EnvironmentId | null,
  input: AgySpaceReadArtifactInput | null,
): EnvironmentQueryView<AgySpaceReadArtifactResult, unknown> {
  const resolve = useMessages();
  const available = useAgyBotsV2Available(environmentId);
  return useEnvironmentQuery(
    available && environmentId !== null && input !== null
      ? agyBotsV2Environment.readSpaceArtifact({ environmentId, input })
      : null,
    resolve,
  );
}

export function useUpsertAgySpace(
  environmentId: EnvironmentId | null,
): AgyBotsV2Action<AgySpaceUpsertInput, AgySpaceUpsertResult, unknown> {
  return useGuardedAgyBotsV2Action(agyBotsV2Environment.upsertSpace, environmentId);
}

export function useDeleteAgySpace(
  environmentId: EnvironmentId | null,
): AgyBotsV2Action<AgySpaceDeleteInput, AgySpaceDeleteResult, unknown> {
  return useGuardedAgyBotsV2Action(agyBotsV2Environment.deleteSpace, environmentId);
}

export function useWriteAgySpaceArtifact(
  environmentId: EnvironmentId | null,
): AgyBotsV2Action<AgySpaceWriteArtifactInput, AgySpaceWriteArtifactResult, unknown> {
  return useGuardedAgyBotsV2Action(agyBotsV2Environment.writeSpaceArtifact, environmentId);
}

export function useDeleteAgySpaceArtifact(
  environmentId: EnvironmentId | null,
): AgyBotsV2Action<AgySpaceDeleteArtifactInput, AgySpaceDeleteArtifactResult, unknown> {
  return useGuardedAgyBotsV2Action(agyBotsV2Environment.deleteSpaceArtifact, environmentId);
}

export function useEscalateAgyBotToSwarm(
  environmentId: EnvironmentId | null,
): AgyBotsV2Action<AgyBotEscalateToSwarmInput, AgyBotEscalateToSwarmResult, unknown> {
  return useGuardedAgyBotsV2Action(agyBotsV2Environment.escalateToSwarm, environmentId);
}
