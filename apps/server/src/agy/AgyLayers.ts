import type { BotId } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Ref from "effect/Ref";
import * as Stream from "effect/Stream";

import * as BotService from "../bots/BotService.ts";
import { forkParked } from "../serverActivation.ts";
import * as AgyBotThreadRegistry from "./AgyBotThreadRegistry.ts";
import * as AgyDatabase from "./AgyDatabase.ts";
import * as AgyBotArchetypeService from "./bots/AgyBotArchetypeService.ts";
import * as AgyBotAuditService from "./bots/AgyBotAuditService.ts";
import * as AgyBotPresenceService from "./bots/AgyBotPresenceService.ts";
import * as AgyBotProfileService from "./bots/AgyBotProfileService.ts";
import * as AgyBotRunControlService from "./bots/AgyBotRunControlService.ts";
import * as AgyBotStructuredMemoryService from "./bots/AgyBotStructuredMemoryService.ts";
import * as AgyBotTriggerEngine from "./bots/AgyBotTriggerEngine.ts";
import * as AgyBudgetStore from "./bots/AgyBudgetStore.ts";
import * as AgyBudgetWatchdog from "./bots/AgyBudgetWatchdog.ts";
import * as AgyModelFailoverService from "./bots/AgyModelFailoverService.ts";
import * as AgyPlaybookVersionService from "./bots/AgyPlaybookVersionService.ts";
import * as AgyWorkflowReplayService from "./bots/AgyWorkflowReplayService.ts";
import * as AgyNeedsYouService from "./needsYou/AgyNeedsYouService.ts";
import * as AgySpaceService from "./spaces/AgySpaceService.ts";
import * as SwarmRecovery from "./swarm/swarmRecovery.ts";
import * as AgySwarmUnificationService from "./swarm/swarmUnification.ts";

/**
 * Tier-1 core data layer wired into `orchestration-v2/runtimeLayer.ts`.
 * Strictly zero dependencies on OrchestratorV2, EventSinkV2, ThreadManagementService,
 * AgySwarm, ServerBrowser, or BotService.
 */
export const makeAgyCoreDataLayer = <E, R>(
  databaseLayer: Layer.Layer<AgyDatabase.AgyDatabase, E, R>,
) => {
  const layerProfiles = AgyBotProfileService.layer.pipe(Layer.provide(databaseLayer));
  const layerMemory = AgyBotStructuredMemoryService.layer.pipe(Layer.provide(databaseLayer));
  const layerBudgets = AgyBudgetStore.layer.pipe(
    Layer.provide(Layer.merge(databaseLayer, layerProfiles)),
  );
  const layerSpaces = AgySpaceService.layer.pipe(Layer.provide(databaseLayer));
  const layerAudit = AgyBotAuditService.layer.pipe(Layer.provide(databaseLayer));
  const layerThreadRegistry = AgyBotThreadRegistry.layer.pipe(Layer.provide(databaseLayer));
  return Layer.mergeAll(
    databaseLayer,
    layerProfiles,
    layerMemory,
    layerBudgets,
    layerSpaces,
    layerAudit,
    layerThreadRegistry,
  );
};

export const AgyCoreDataLayer = makeAgyCoreDataLayer(AgyDatabase.layerConfig);

const collectKnownAgyBotIds = Effect.fn("AgyLayers.collectKnownAgyBotIds")(function* (
  db: AgyDatabase.AgyDatabase["Service"],
) {
  const rows = yield* db.sql<{ readonly bot_id: string }>`
    SELECT DISTINCT bot_id FROM (
      SELECT bot_id FROM agy_bot_profiles
      UNION SELECT bot_id FROM agy_bot_memory_entries
      UNION SELECT bot_id FROM agy_playbook_versions
      UNION SELECT bot_id FROM agy_bot_triggers
      UNION SELECT bot_id FROM agy_space_members
      UNION SELECT bot_id FROM agy_needs_you_items WHERE bot_id IS NOT NULL AND status IN ('open', 'snoozed')
      UNION SELECT bot_id FROM agy_swarm_bot_threads WHERE bot_id IS NOT NULL
      UNION SELECT bot_id FROM agy_bot_budget_usage
      UNION SELECT bot_id FROM agy_bot_run_usage
    )
  `.pipe(Effect.orElseSucceed(() => []));
  return rows.map((row) => row.bot_id as BotId);
});

/**
 * Reconciles `bots.sqlite` bot lifecycle transitions (archive, unarchive, delete) into `agy.sqlite`.
 * Runs both at server startup and on every `BotService.subscribeBotChanges` notification.
 */
export const reconcileBotLifecycle = Effect.fn("AgyLayers.reconcileBotLifecycle")(function* (
  bots: BotService.BotService["Service"],
  db: AgyDatabase.AgyDatabase["Service"],
  archivedByBotRef: Ref.Ref<Map<BotId, boolean>>,
  profiles?: AgyBotProfileService.AgyBotProfileService["Service"],
) {
  const listExit = yield* Effect.exit(bots.list({ includeArchived: true }));
  if (Exit.isFailure(listExit)) {
    yield* Effect.logWarning("AgyLayers.reconcileBotLifecycle.bots-list-failed", {
      cause: listExit.cause,
    });
    return;
  }
  const records = listExit.value;
  const currentById = new Map<BotId, boolean>();
  for (const bot of records) {
    currentById.set(bot.id, bot.archivedAt !== null);
  }

  const prevState = yield* Ref.getAndSet(archivedByBotRef, currentById);

  // Clean up bots deleted in bots.sqlite (whether online or while server was offline).
  const agyBotIds = yield* collectKnownAgyBotIds(db);
  const toDelete = new Set<BotId>();
  for (const id of agyBotIds) {
    if (!currentById.has(id)) toDelete.add(id);
  }
  for (const id of prevState.keys()) {
    if (!currentById.has(id)) toDelete.add(id);
  }
  for (const id of toDelete) {
    yield* db.deleteBotData(id).pipe(Effect.ignore);
    if (profiles !== undefined) {
      yield* profiles.clearModelCooldowns(id).pipe(Effect.ignore);
    }
  }

  // Sync archive/unarchive trigger states idempotently.
  for (const [id, isArchived] of currentById) {
    const wasArchived = prevState.get(id);
    if (isArchived && wasArchived !== true) {
      yield* db.archiveBotData(id).pipe(Effect.ignore);
    } else if (!isArchived && wasArchived !== false) {
      yield* db.unarchiveBotData(id).pipe(Effect.ignore);
    }
  }
});

const layerBotLifecycleSync = Layer.effectDiscard(
  Effect.gen(function* () {
    const bots = yield* BotService.BotService;
    const db = yield* AgyDatabase.AgyDatabase;
    const profiles = Option.getOrUndefined(
      yield* Effect.serviceOption(AgyBotProfileService.AgyBotProfileService),
    );
    const archivedByBotRef = yield* Ref.make<Map<BotId, boolean>>(new Map());

    // Subscribe before startup reconcile so no concurrent change is missed.
    const subscription = yield* bots.subscribeBotChanges;
    yield* reconcileBotLifecycle(bots, db, archivedByBotRef, profiles);

    yield* forkParked(
      Stream.fromSubscription(subscription).pipe(
        Stream.runForEach(() =>
          reconcileBotLifecycle(bots, db, archivedByBotRef, profiles).pipe(Effect.ignoreCause),
        ),
        Effect.ignoreCause,
      ),
    );
  }),
);

const layerPresence = AgyBotPresenceService.layer;
const layerPlaybookVersions = AgyPlaybookVersionService.layer;
const layerRunControl = AgyBotRunControlService.layer.pipe(Layer.provide(layerPresence));
const layerNeedsYou = AgyNeedsYouService.layer.pipe(
  Layer.provide(Layer.mergeAll(layerPresence, layerRunControl, layerPlaybookVersions)),
);
const layerWorkflowReplay = AgyWorkflowReplayService.layer.pipe(
  Layer.provide(Layer.merge(layerPlaybookVersions, layerNeedsYou)),
);
const layerTriggerEngine = AgyBotTriggerEngine.layer.pipe(
  Layer.provide(Layer.mergeAll(layerPresence, layerNeedsYou, layerPlaybookVersions)),
);
const layerSwarmUnification = AgySwarmUnificationService.layer.pipe(
  Layer.provide(Layer.mergeAll(layerNeedsYou, layerPlaybookVersions)),
);

/**
 * Tier-2 runtime layer wired ABOVE `layerOrchestrationV2Runtime` + `AgySwarm.layer` + `ServerBrowser` in `server.ts`.
 */
export const AgyRuntimeLayer = Layer.mergeAll(
  layerPresence,
  layerPlaybookVersions,
  layerRunControl,
  layerNeedsYou,
  layerWorkflowReplay,
  layerTriggerEngine,
  layerSwarmUnification,
  AgyBotArchetypeService.layer,
  AgyModelFailoverService.layer.pipe(Layer.provide(Layer.merge(layerPresence, layerNeedsYou))),
  AgyBudgetWatchdog.layer.pipe(Layer.provide(Layer.merge(layerPresence, layerNeedsYou))),
  SwarmRecovery.layer.pipe(Layer.provide(layerNeedsYou)),
  layerBotLifecycleSync,
);
