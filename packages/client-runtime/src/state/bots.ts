import { WS_METHODS, type BotId } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import type { Atom, AtomRegistry } from "effect/reactivity";

import { configureBotConnectedApp, startBotWorkflow, stopBotWorkflow } from "../rpc/client.ts";

import type { EnvironmentRegistry } from "../connection/registry.ts";
import {
  createAtomCommandScheduler,
  createEnvironmentGuardedRpcQueryAtomFamily,
  createEnvironmentRpcCommand,
  createEnvironmentRpcSubscriptionAtomFamily,
} from "./runtime.ts";

/**
 * Bot reads are environment-scoped like every other server domain. `bots.subscribe`
 * is the live list; detail collections re-read when that live list changes, which
 * covers inbox counts, memory drift, ownership, and lifecycle updates without
 * subscribing every component to every collection.
 */
export function createBotEnvironmentAtoms<R, E>(
  runtime: Atom.AtomRuntime<EnvironmentRegistry | R, E>,
) {
  const commandScheduler = createAtomCommandScheduler();
  const serialPerEnvironment = {
    mode: "serial" as const,
    key: ({ environmentId }: { readonly environmentId: string }) => environmentId,
  };

  const live = createEnvironmentRpcSubscriptionAtomFamily(runtime, {
    label: "environment-data:bots:live",
    tag: WS_METHODS.botsSubscribe,
  });
  const liveSignal = (environmentId: Parameters<typeof live>[0]["environmentId"]) =>
    live({ environmentId, input: {} }) as Atom.Atom<unknown>;
  const connectedAppsCatalog = createEnvironmentGuardedRpcQueryAtomFamily(runtime, {
    label: "environment-data:bots:connected-apps-catalog",
    tag: WS_METHODS.botsConnectedAppsCatalog,
    staleTimeMs: 5 * 60_000,
  });

  const settings = createEnvironmentGuardedRpcQueryAtomFamily(runtime, {
    label: "environment-data:bots:settings",
    tag: WS_METHODS.botsSettingsGet,
    staleTimeMs: 30_000,
    refreshTrigger: ({ environmentId }) => liveSignal(environmentId),
  });
  const managedThreads = createEnvironmentGuardedRpcQueryAtomFamily(runtime, {
    label: "environment-data:bots:managed-threads",
    tag: WS_METHODS.botsThreadsList,
    staleTimeMs: 5_000,
    refreshTrigger: ({ environmentId }) => liveSignal(environmentId),
  });
  const memory = createEnvironmentGuardedRpcQueryAtomFamily(runtime, {
    label: "environment-data:bots:memory",
    tag: WS_METHODS.botsMemoryList,
    staleTimeMs: 5_000,
    refreshTrigger: ({ environmentId }) => liveSignal(environmentId),
  });
  const playbooks = createEnvironmentGuardedRpcQueryAtomFamily(runtime, {
    label: "environment-data:bots:playbooks",
    tag: WS_METHODS.botsPlaybooksList,
    staleTimeMs: 5_000,
    refreshTrigger: ({ environmentId }) => liveSignal(environmentId),
  });
  const handoffs = createEnvironmentGuardedRpcQueryAtomFamily(runtime, {
    label: "environment-data:bots:handoffs",
    tag: WS_METHODS.botsHandoffsList,
    staleTimeMs: 5_000,
    refreshTrigger: ({ environmentId }) => liveSignal(environmentId),
  });
  // Writes do not move the live bot list, so the reads they change refresh here.
  const refreshBotFiles = (
    {
      environmentId,
      input,
    }: {
      readonly environmentId: Parameters<typeof live>[0]["environmentId"];
      readonly input: { readonly botId: BotId };
    },
    registry: AtomRegistry.AtomRegistry,
  ) =>
    Effect.sync(() => {
      registry.refresh(memory({ environmentId, input: { botId: input.botId } }));
      registry.refresh(playbooks({ environmentId, input: { botId: input.botId } }));
    });

  return {
    live,
    settings,
    get: createEnvironmentGuardedRpcQueryAtomFamily(runtime, {
      label: "environment-data:bots:get",
      tag: WS_METHODS.botsGet,
      staleTimeMs: 5_000,
      refreshTrigger: ({ environmentId }) => liveSignal(environmentId),
    }),
    inbox: createEnvironmentGuardedRpcQueryAtomFamily(runtime, {
      label: "environment-data:bots:inbox",
      tag: WS_METHODS.botsInboxList,
      staleTimeMs: 0,
      refreshTrigger: ({ environmentId }) => liveSignal(environmentId),
    }),
    managedThreads,
    memory,
    memoryFile: createEnvironmentGuardedRpcQueryAtomFamily(runtime, {
      label: "environment-data:bots:memory-file",
      tag: WS_METHODS.botsMemoryRead,
      staleTimeMs: 5_000,
      refreshTrigger: ({ environmentId }) => liveSignal(environmentId),
    }),
    playbooks,
    handoffs,
    connectedAppsCatalog,
    connectedAppSetupRecipe: createEnvironmentGuardedRpcQueryAtomFamily(runtime, {
      label: "environment-data:bots:connected-app-setup-recipe",
      tag: WS_METHODS.botsConnectedAppsSetupRecipe,
      staleTimeMs: 5 * 60_000,
    }),

    create: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:bots:create",
      tag: WS_METHODS.botsCreate,
      scheduler: commandScheduler,
      concurrency: serialPerEnvironment,
    }),
    update: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:bots:update",
      tag: WS_METHODS.botsUpdate,
      scheduler: commandScheduler,
      concurrency: serialPerEnvironment,
    }),
    delete: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:bots:delete",
      tag: WS_METHODS.botsDelete,
      scheduler: commandScheduler,
      concurrency: serialPerEnvironment,
    }),
    ensureMainThread: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:bots:ensure-main-thread",
      tag: WS_METHODS.botsEnsureMainThread,
      concurrency: {
        mode: "singleFlight",
        key: ({ environmentId, input }) => JSON.stringify([environmentId, input.botId]),
      },
    }),
    respondToInbox: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:bots:inbox-respond",
      tag: WS_METHODS.botsInboxRespond,
      concurrency: {
        mode: "singleFlight",
        key: ({ environmentId, input }) => JSON.stringify([environmentId, input.id]),
      },
    }),
    dismissInbox: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:bots:inbox-dismiss",
      tag: WS_METHODS.botsInboxDismiss,
      concurrency: {
        mode: "singleFlight",
        key: ({ environmentId, input }) => JSON.stringify([environmentId, input.itemId]),
      },
    }),
    launchThread: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:bots:threads-launch",
      tag: WS_METHODS.botsThreadsLaunch,
      scheduler: commandScheduler,
      concurrency: serialPerEnvironment,
      onSuccess: ({ environmentId, input }, registry) =>
        Effect.sync(() =>
          registry.refresh(managedThreads({ environmentId, input: { botId: input.botId } })),
        ),
    }),
    moveThread: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:bots:threads-move",
      tag: WS_METHODS.botsThreadsMove,
      scheduler: commandScheduler,
      concurrency: serialPerEnvironment,
      onSuccess: ({ environmentId }, registry, result) =>
        Effect.sync(() => {
          for (const botId of [result.fromBotId, result.toBotId]) {
            if (botId !== null)
              registry.refresh(managedThreads({ environmentId, input: { botId } }));
          }
        }),
    }),
    writeMemoryFile: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:bots:memory-write",
      tag: WS_METHODS.botsMemoryWrite,
      scheduler: commandScheduler,
      concurrency: serialPerEnvironment,
      onSuccess: refreshBotFiles,
    }),
    savePlaybook: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:bots:playbook-save",
      tag: WS_METHODS.botsPlaybooksSave,
      scheduler: commandScheduler,
      concurrency: serialPerEnvironment,
      onSuccess: refreshBotFiles,
    }),
    configureConnectedApp: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:bots:connected-app-configure",
      tag: WS_METHODS.botsConnectedAppsConfigure,
      execute: (input) => configureBotConnectedApp(input),
      scheduler: commandScheduler,
      concurrency: serialPerEnvironment,
      onSuccess: ({ environmentId }, registry) =>
        Effect.sync(() => registry.refresh(connectedAppsCatalog({ environmentId, input: {} }))),
    }),
    workflowStart: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:bots:workflow-start",
      tag: WS_METHODS.botsWorkflowStart,
      execute: (input) => startBotWorkflow(input),
      scheduler: commandScheduler,
      concurrency: serialPerEnvironment,
    }),
    workflowStop: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:bots:workflow-stop",
      tag: WS_METHODS.botsWorkflowStop,
      execute: (input) => stopBotWorkflow(input),
      scheduler: commandScheduler,
      concurrency: serialPerEnvironment,
    }),
    updateSettings: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:bots:settings-update",
      tag: WS_METHODS.botsSettingsUpdate,
      scheduler: commandScheduler,
      concurrency: serialPerEnvironment,
      onSuccess: ({ environmentId }, registry) =>
        Effect.sync(() => registry.refresh(settings({ environmentId, input: {} }))),
    }),
    createHandoff: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:bots:handoff-create",
      tag: WS_METHODS.botsHandoffsCreate,
      scheduler: commandScheduler,
      concurrency: serialPerEnvironment,
      onSuccess: ({ environmentId, input }, registry) =>
        Effect.sync(() =>
          registry.refresh(handoffs({ environmentId, input: { botId: input.fromBotId } })),
        ),
    }),
    moveThreadToMachine: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:r3:thread-move",
      tag: WS_METHODS.r3ThreadsMove,
      scheduler: commandScheduler,
      concurrency: serialPerEnvironment,
    }),
  };
}
