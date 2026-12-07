import {
  BOT_HANDLE_PATTERN,
  type BotConnectedAppScopeContract,
  type BotCreateInput,
  type BotFactoryPlaybook,
  type BotProvenance,
  BotOperationError,
  type BotDeleteInput,
  type BotGlobalSettings,
  type BotGetInput,
  type BotId,
  type BotListInput,
  type BotRecord,
  type BotSetMainThreadInput,
  type BotSettingsUpdateInput,
  type BotSummary,
  type BotUpdateInput,
  BotId as BotIdSchema,
  type RuntimeMode,
  type ScheduledTask,
  type ScheduledTaskId,
  type ThreadId,
  CommandId,
  isLiveSubagentShell,
  linkOriginIsFenced,
} from "@t3tools/contracts";
import { resolveProjectSettings } from "@t3tools/shared/projectSettings";
import * as Cause from "effect/Cause";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Digest from "effect/crypto/Digest";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Hex from "effect/encoding/Hex";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as PubSub from "effect/PubSub";
import * as Schema from "effect/Schema";
import type * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";
import * as Semaphore from "effect/Semaphore";
import * as SqlClient from "effect/sql/SqlClient";

import * as AgyBotThreadRegistry from "../agy/AgyBotThreadRegistry.ts";
import * as ServerConfig from "../config.ts";
import * as ThreadManagement from "../orchestration-v2/ThreadManagementService.ts";
import * as ProjectService from "../project/ProjectService.ts";
import * as ScheduledTaskService from "../scheduledTasks/ScheduledTaskService.ts";
import * as ServerSettings from "../serverSettings.ts";
import {
  botMainThreadTitle,
  legacyBotMainThreadTitle,
  renameBotIdentityHeading,
} from "./BotIdentity.ts";
import * as BotMemoryService from "./BotMemoryService.ts";
import * as BotStore from "./BotStore.ts";
import { threadOwningBotByLookup } from "./BotOwnership.ts";
import {
  type BotFactoryCaller,
  validateFactoryGrants,
  validateSelfEdit,
} from "./BotFactoryPolicy.ts";
import { createdOverLink } from "./BotLinkAccess.ts";
import { hatchRetiredPromptHashes, hatchRoutines, hatchTemplate } from "./BotHatch.ts";

export class BotServiceError extends Schema.TaggedError<
  BotServiceError,
  { readonly brand: unique symbol }
>()("BotServiceError", {
  operation: Schema.String,
  cause: Schema.Defect(),
}) {
  override get message(): string {
    return "A bot operation failed.";
  }
}

export class BotNotFoundError extends Schema.TaggedError<
  BotNotFoundError,
  { readonly brand: unique symbol }
>()("BotNotFoundError", {
  botId: Schema.String,
}) {
  override get message(): string {
    return "That bot no longer exists.";
  }
}

export class BotHandleTakenError extends Schema.TaggedError<
  BotHandleTakenError,
  { readonly brand: unique symbol }
>()("BotHandleTakenError", { handle: Schema.String }) {
  override get message(): string {
    return "That bot handle is already in use.";
  }
}

export class BotHandleInvalidError extends Schema.TaggedError<
  BotHandleInvalidError,
  { readonly brand: unique symbol }
>()("BotHandleInvalidError", { handle: Schema.String }) {
  override get message(): string {
    return "Bot handles use lowercase letters, numbers, hyphens and underscores, and start with a letter or number.";
  }
}

type BotServiceFailure =
  | BotServiceError
  | BotNotFoundError
  | BotHandleTakenError
  | BotHandleInvalidError
  | BotOperationError;

interface FactoryCreation {
  readonly caller: BotFactoryCaller;
  readonly playbooks?: ReadonlyArray<BotFactoryPlaybook> | undefined;
  /** The user approved this design knowing the calling thread is past its burst limit. */
  readonly pastBurst?: boolean | undefined;
}

/** Slug-normalizes a display name or handle without making it unique. */
function normalizeBotHandle(value: string): string {
  const normalized = value
    .normalize("NFKD")
    .toLowerCase()
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-z0-9-_]+/g, "-")
    .replace(/^[^a-z0-9]+/, "")
    .replace(/[-_]+$/, "")
    .slice(0, 32)
    .replace(/[-_]+$/, "");
  return BOT_HANDLE_PATTERN.test(normalized) ? normalized : "";
}

const serviceError = (operation: string) => (cause: unknown) =>
  new BotServiceError({ operation, cause });

const monogramFor = (name: string) => {
  const letters = name
    .match(/[\p{L}\p{N}]/gu)
    ?.slice(0, 2)
    .join("")
    .toUpperCase();
  return letters === undefined || letters === "" ? "B" : letters;
};

export class BotService extends Context.Service<
  BotService,
  {
    readonly create: (
      input: BotCreateInput,
      factory?: FactoryCreation,
    ) => Effect.Effect<BotRecord, BotServiceFailure>;
    readonly update: (
      input: BotUpdateInput,
      caller?: BotFactoryCaller,
    ) => Effect.Effect<BotRecord, BotServiceFailure>;
    readonly get: (input: BotGetInput) => Effect.Effect<BotRecord | null, BotServiceError>;
    readonly getSummary: (input: BotGetInput) => Effect.Effect<BotSummary | null, BotServiceError>;
    readonly list: (
      input?: BotListInput,
    ) => Effect.Effect<ReadonlyArray<BotRecord>, BotServiceError>;
    readonly listSummaries: (
      input?: BotListInput,
    ) => Effect.Effect<ReadonlyArray<BotSummary>, BotServiceError>;
    readonly archive: (
      id: BotId,
      archived?: boolean,
    ) => Effect.Effect<BotRecord, BotServiceFailure>;
    readonly delete: (input: BotDeleteInput) => Effect.Effect<boolean, BotServiceError>;
    readonly setMainThreadId: (
      input: BotSetMainThreadInput,
    ) => Effect.Effect<BotRecord, BotServiceFailure>;
    readonly getSettings: Effect.Effect<BotGlobalSettings, BotServiceError>;
    /** Saves the settings shared by every bot and tells live bot subscribers. */
    readonly updateSettings: (
      input: BotSettingsUpdateInput,
    ) => Effect.Effect<BotGlobalSettings, BotServiceError>;
    /** The live summaries now and after every bot write, with subscription ordered before the read. */
    readonly streamBotUpdates: (
      input?: BotListInput,
    ) => Stream.Stream<ReadonlyArray<BotSummary>, BotServiceError>;
    /** Scoped coalesced invalidation subscription ordered before an initial summary read. */
    readonly subscribeBotChanges: Effect.Effect<PubSub.Subscription<void>, never, Scope.Scope>;
    /** Tells live bot subscribers to refresh (e.g. after an external IDENTITY.md write). */
    readonly notifyChange: Effect.Effect<void>;
    /** Serializes ensureMainThread per bot across WS RPC and MCP callers. */
    readonly withMainThreadLock: <A, E, R>(
      botId: BotId,
      effect: Effect.Effect<A, E, R>,
    ) => Effect.Effect<A, E, R>;
    /** The bot whose main chat `threadId` is or descends from, archived bots included. */
    readonly threadOwner: (threadId: ThreadId) => Effect.Effect<BotRecord | null, BotServiceError>;
    /** Once per install: pins every bot's main chat and drops the old " main" title suffix. */
    readonly pinMainThreadsOnce: Effect.Effect<void>;
    /** Once per install: moves R3's earlier bot-tagged threads and routines onto main chats. */
    readonly moveToDelegateOnlyOnce: Effect.Effect<void>;
    /** Once per install: unpins and pauses bots archived before archiving did that. */
    readonly quietArchivedBotsOnce: Effect.Effect<void>;
    /** Once per install: every bot's routines take its mode, archived bots' included. */
    readonly matchRoutineModesOnce: Effect.Effect<void>;
    /** Once per install: each unarchived bot's main chat takes the bot's mode. */
    readonly matchMainChatModesOnce: Effect.Effect<void>;
  }
>()("t3/bots/BotService") {}

const make = Effect.gen(function* () {
  const store = yield* BotStore.BotStore;
  const memory = yield* BotMemoryService.BotMemoryService;
  const scheduledTasks = yield* Effect.serviceOption(ScheduledTaskService.ScheduledTaskService);
  const threads = yield* Effect.serviceOption(ThreadManagement.ThreadManagementService);
  const serverSettings = yield* Effect.serviceOption(ServerSettings.ServerSettingsService);
  const projectService = yield* Effect.serviceOption(ProjectService.ProjectService);
  const stateSql = yield* Effect.serviceOption(SqlClient.SqlClient);
  const threadRegistry = yield* Effect.serviceOption(AgyBotThreadRegistry.AgyBotThreadRegistry);
  const config = yield* ServerConfig.ServerConfig;
  const path = yield* Path.Path;
  const fs = yield* FileSystem.FileSystem;
  const random = yield* SecureRandom.SecureRandom;
  const digest = yield* Digest.Digest;
  const changes = yield* PubSub.sliding<void>(1);
  const writes = (yield* Semaphore.make(1)).withPermits(1);
  const mainThreadLocks = new Map<BotId, Semaphore.Semaphore>();

  const mainThreadLockFor = (botId: BotId) => {
    let lock = mainThreadLocks.get(botId);
    if (lock === undefined) {
      lock = Semaphore.makeUnsafe(1);
      mainThreadLocks.set(botId, lock);
    }
    return lock;
  };

  const normalizeConnectedAppScopes = (
    appIds: ReadonlyArray<string>,
    scopes: Readonly<Record<string, BotConnectedAppScopeContract>> | undefined,
  ): Readonly<Record<string, BotConnectedAppScopeContract>> | undefined => {
    if (scopes === undefined) return undefined;
    const allowed = new Set(appIds);
    const next: Record<string, BotConnectedAppScopeContract> = {};
    for (const [appId, scope] of Object.entries(scopes)) {
      if (allowed.has(appId)) next[appId] = scope;
    }
    return Object.keys(next).length === 0 ? undefined : next;
  };

  const nowIso = Effect.map(DateTime.now, DateTime.formatIso);
  const sha256 = (content: string) =>
    digest
      .digest(Digest.sha256, new TextEncoder().encode(content))
      .pipe(Effect.map(Hex.encode), Effect.mapError(serviceError("hash")));
  const publish = PubSub.publish(changes, undefined);

  const requireValidHandle = (handle: string, original: string) =>
    BOT_HANDLE_PATTERN.test(handle)
      ? Effect.succeed(handle)
      : Effect.fail(new BotHandleInvalidError({ handle: original }));

  const uniqueHandle = Effect.fnUntraced(function* (
    base: string,
    input: { readonly explicit: boolean; readonly excludingId?: BotId | undefined },
  ) {
    for (let suffix = 1; suffix < 1000; suffix += 1) {
      const suffixText = suffix === 1 ? "" : `-${suffix}`;
      const candidate = `${base.slice(0, 32 - suffixText.length)}${suffixText}`.replace(
        /[-_]+$/,
        "",
      );
      if (!BOT_HANDLE_PATTERN.test(candidate)) {
        return yield* new BotHandleInvalidError({ handle: base });
      }
      const existing = yield* store
        .getBotByHandle(candidate)
        .pipe(Effect.mapError(serviceError("bots.lookupHandle")));
      if (existing === null || existing.id === input.excludingId) return candidate;
      if (input.explicit) return yield* new BotHandleTakenError({ handle: candidate });
    }
    return yield* new BotHandleTakenError({ handle: base });
  });

  const summarize = Effect.fnUntraced(function* (bot: BotRecord) {
    const identityDrift = yield* memory
      .identityDrift(bot)
      .pipe(Effect.mapError(serviceError("bots.identityDrift")));
    return { ...bot, identityDrift } satisfies BotSummary;
  });

  // Coalesce concurrent listSummaries calls (e.g. N WS subscribers waking together) into one read.
  type AllSummariesOutcome =
    | { readonly _tag: "ok"; readonly summaries: ReadonlyArray<BotSummary> }
    | { readonly _tag: "retry" };
  let inFlightAllSummaries: Deferred.Deferred<AllSummariesOutcome, BotServiceError> | null = null;
  const loadAllSummariesCoalesced: Effect.Effect<
    ReadonlyArray<BotSummary>,
    BotServiceError
  > = Effect.suspend(() => {
    const existing = inFlightAllSummaries;
    if (existing !== null) {
      return Deferred.await(existing).pipe(
        Effect.flatMap((outcome) =>
          outcome._tag === "ok" ? Effect.succeed(outcome.summaries) : loadAllSummariesCoalesced,
        ),
      );
    }
    return Effect.uninterruptibleMask((restore) =>
      Effect.gen(function* () {
        const raced = inFlightAllSummaries;
        if (raced !== null) {
          const outcome = yield* restore(Deferred.await(raced));
          return outcome._tag === "ok"
            ? outcome.summaries
            : yield* restore(loadAllSummariesCoalesced);
        }
        const deferred = yield* Deferred.make<AllSummariesOutcome, BotServiceError>();
        inFlightAllSummaries = deferred;
        return yield* restore(
          Effect.gen(function* () {
            const bots = yield* store
              .listBots({ includeArchived: true })
              .pipe(Effect.mapError(serviceError("bots.list")));
            return yield* Effect.forEach(bots, summarize, { concurrency: 8 });
          }),
        ).pipe(
          Effect.onExit((exit) => {
            if (inFlightAllSummaries === deferred) inFlightAllSummaries = null;
            if (Exit.isSuccess(exit)) {
              return Deferred.succeed(deferred, { _tag: "ok", summaries: exit.value }).pipe(
                Effect.asVoid,
              );
            }
            if (Cause.hasInterruptsOnly(exit.cause)) {
              return Deferred.succeed(deferred, { _tag: "retry" }).pipe(Effect.asVoid);
            }
            return Deferred.failCause(deferred, exit.cause).pipe(Effect.asVoid);
          }),
        );
      }),
    );
  });

  const listSummaries: BotService["Service"]["listSummaries"] = Effect.fn(
    "BotService.listSummaries",
  )(function* (input) {
    const all = yield* loadAllSummariesCoalesced;
    return input?.includeArchived === true ? all : all.filter((bot) => bot.archivedAt === null);
  });

  const threadOwner: BotService["Service"]["threadOwner"] = Effect.fn("BotService.threadOwner")(
    function* (threadId) {
      const registry = Option.orElse(
        yield* Effect.serviceOption(AgyBotThreadRegistry.AgyBotThreadRegistry),
        () => threadRegistry,
      );
      const lookupBotForThread = Effect.fnUntraced(function* (candidateThreadId: ThreadId) {
        const byMain = yield* store
          .getBotByMainThreadId(candidateThreadId, { includeArchived: true })
          .pipe(Effect.mapError(serviceError("bots.getByMainThreadId")));
        if (byMain !== null) return byMain;
        if (Option.isNone(registry)) return null;
        const binding = yield* registry.value
          .getBinding(candidateThreadId)
          .pipe(Effect.orElseSucceed(() => null));
        return binding?.botId != null
          ? yield* store.getBot(binding.botId).pipe(Effect.mapError(serviceError("bots.get")))
          : null;
      });
      if (Option.isSome(threads)) {
        const thread = yield* threads.value
          .getThreadShell(threadId)
          .pipe(Effect.orElseSucceed(() => null));
        if (thread === null) return null;
        const owned = yield* threadOwningBotByLookup(
          thread,
          lookupBotForThread,
          threads.value.getThreadShell,
        );
        if (owned !== null) return owned;
      }
      const binding = Option.isSome(registry)
        ? yield* registry.value.getBinding(threadId).pipe(Effect.orElseSucceed(() => null))
        : null;
      return binding?.botId != null
        ? yield* store.getBot(binding.botId).pipe(Effect.mapError(serviceError("bots.get")))
        : null;
    },
  );

  const requireFactoryCreator = Effect.fnUntraced(function* (caller: BotFactoryCaller) {
    if (caller.botId === undefined) return null;
    const creator = yield* store
      .getBot(caller.botId)
      .pipe(Effect.mapError(serviceError("bots.get")));
    if (creator === null || creator.archivedAt !== null || creator.canCreateBots !== true) {
      return yield* new BotOperationError({
        message: "This bot needs the Can create bots grant in the Bots UI.",
      });
    }
    return creator;
  });

  const memoryFailure = (operation: string) => (cause: unknown) =>
    new BotStore.BotStoreError({ operation, cause });
  const syncIdentity = (bot: BotRecord) =>
    memory.syncIdentity(bot).pipe(Effect.mapError(memoryFailure("bots.syncIdentity")));

  const renameMainThread = Effect.fn("BotService.renameMainThread")(function* (
    previous: BotRecord,
    bot: BotRecord,
  ) {
    if (
      Option.isNone(threads) ||
      bot.mainThreadId === null ||
      bot.mainThreadId !== previous.mainThreadId
    )
      return;
    const thread = yield* threads.value.getThreadShell(bot.mainThreadId);
    if (
      thread === null ||
      thread.deletedAt !== null ||
      (thread.title !== botMainThreadTitle(previous.name) &&
        thread.title !== legacyBotMainThreadTitle(previous.name))
    ) {
      return;
    }
    yield* threads.value.dispatch({
      type: "thread.metadata.update",
      commandId: CommandId.make(`bot-main-title:${yield* random.uuidV4()}`),
      threadId: thread.id,
      title: botMainThreadTitle(bot.name),
    });
  });

  // A bot's main chat is a pinned thread, so stock clients list bots under Pinned.
  const pinMainThread = Effect.fn("BotService.pinMainThread")(function* (
    threadId: ThreadId | null,
  ) {
    if (Option.isNone(threads) || threadId === null) return;
    const thread = yield* threads.value.getThreadShell(threadId);
    if (
      thread === null ||
      thread.deletedAt !== null ||
      thread.archivedAt !== null ||
      thread.pinnedAt != null
    ) {
      return;
    }
    yield* threads.value.dispatch({
      type: "thread.pin",
      commandId: CommandId.make(`bot-main-pin:${yield* random.uuidV4()}`),
      threadId,
    });
  });

  const pinNewMainThread = (previous: BotRecord | null, bot: BotRecord) =>
    bot.mainThreadId === null || bot.mainThreadId === previous?.mainThreadId
      ? Effect.void
      : pinMainThread(bot.mainThreadId).pipe(
          Effect.catchCause((cause) =>
            Effect.logWarning("Could not pin the bot's main thread", { botId: bot.id, cause }),
          ),
        );

  const resumeArchivePausedRoutine = Effect.fn("BotService.resumeArchivePausedRoutine")(function* (
    bot: BotRecord,
    mainThreadId: ThreadId,
    id: ScheduledTaskId,
    tasks: ReadonlyArray<ScheduledTask>,
  ) {
    if (Option.isNone(scheduledTasks)) return;
    const task = tasks.find((candidate) => candidate.id === id);
    if (task !== undefined && !task.enabled && task.threadId === mainThreadId) {
      if (
        task.schedule.type === "once" &&
        Date.parse(task.schedule.runAt) <= DateTime.toEpochMillis(yield* DateTime.now)
      ) {
        yield* Effect.logInfo("A one-time routine's run time passed while its bot was archived", {
          botId: bot.id,
          taskId: id,
        });
      } else {
        yield* scheduledTasks.value.setEnabled({ id, enabled: true });
      }
    }
    yield* store.forgetArchivePausedRoutine(bot.id, id);
  });

  /**
   * An archived bot leaves the sidebar's bot tree, so its main chat stops being pinned and its
   * routines pause; restoring it pins the chat again and resumes only what archiving paused.
   */
  const applyArchived = Effect.fn("BotService.applyArchived")(function* (bot: BotRecord) {
    if (Option.isNone(threads) || bot.mainThreadId === null) return;
    const mainThreadId = bot.mainThreadId;
    if (bot.archivedAt === null) {
      yield* pinMainThread(mainThreadId);
      if (Option.isNone(scheduledTasks)) return;
      const { tasks } = yield* scheduledTasks.value.list();
      // Each routine on its own: one that can't resume yet keeps its record for the next restore.
      for (const id of yield* store.listArchivePausedRoutines(bot.id)) {
        yield* resumeArchivePausedRoutine(bot, mainThreadId, id, tasks).pipe(
          Effect.catchCause((cause) =>
            Effect.logWarning("Could not resume a routine archiving paused", {
              botId: bot.id,
              taskId: id,
              cause,
            }),
          ),
        );
      }
      return;
    }
    const main = yield* threads.value.getThreadShell(mainThreadId);
    if (main !== null && main.pinnedAt != null) {
      yield* threads.value.dispatch({
        type: "thread.unpin",
        commandId: CommandId.make(`bot-main-unpin:${yield* random.uuidV4()}`),
        threadId: mainThreadId,
      });
    }
    if (Option.isNone(scheduledTasks)) return;
    const { tasks } = yield* scheduledTasks.value.list();
    for (const task of tasks) {
      if (!task.enabled || task.threadId !== mainThreadId) continue;
      // Recorded first: a crash in between leaves a routine that restoring turns on again.
      yield* store.recordArchivePausedRoutine(bot.id, task.id);
      yield* scheduledTasks.value.setEnabled({ id: task.id, enabled: false });
    }
  });

  const syncArchived = (previous: BotRecord, bot: BotRecord) =>
    (previous.archivedAt === null) === (bot.archivedAt === null)
      ? Effect.void
      : applyArchived(bot).pipe(
          Effect.catchCause((cause) =>
            Effect.logWarning("Could not update the archived bot's main chat and routines", {
              botId: bot.id,
              cause,
            }),
          ),
        );

  /** Routines on a bot's main chat run in the bot's mode; paused ones stay paused. */
  const matchRoutineModes = Effect.fn("BotService.matchRoutineModes")(function* (
    bot: BotRecord,
    targetMode: RuntimeMode | null = bot.defaultRuntimeMode,
  ) {
    const mode = targetMode;
    if (mode == null || bot.mainThreadId === null || Option.isNone(scheduledTasks)) return;
    const { tasks } = yield* scheduledTasks.value.list();
    for (const task of tasks) {
      if (task.threadId !== bot.mainThreadId || task.runtimeMode === mode) continue;
      yield* scheduledTasks.value
        .upsert({
          id: task.id,
          requireExisting: true,
          title: task.title,
          prompt: task.prompt,
          enabled: task.enabled,
          schedule: task.schedule,
          projectId: task.projectId,
          threadId: task.threadId,
          workspaceStrategy: task.workspaceStrategy,
          modelSelection: task.modelSelection,
          runtimeMode: mode,
          interactionMode: task.interactionMode,
          createdBy: task.createdBy,
          creationSource: task.creationSource,
        })
        .pipe(
          Effect.catchCause((cause) =>
            Effect.logWarning("Could not move a bot routine to the bot's mode", {
              botId: bot.id,
              taskId: task.id,
              cause,
            }),
          ),
        );
    }
  });

  /**
   * "busy" when the main chat has a run going: a mode change can end its turn, so it waits for the
   * next start instead (see matchMainChatModesOnce).
   */
  const matchMainChatMode = Effect.fn("BotService.matchMainChatMode")(function* (
    bot: BotRecord,
    targetMode: RuntimeMode | null = bot.defaultRuntimeMode,
  ) {
    const mode = targetMode;
    if (mode == null || bot.mainThreadId === null || Option.isNone(threads)) return "unchanged";
    const main = yield* threads.value.getThreadShell(bot.mainThreadId);
    if (main === null || main.deletedAt !== null || main.runtimeMode === mode) return "unchanged";
    if (main.activeRunId !== null) {
      yield* Effect.logWarning(
        "The bot's main chat has a run going, so it keeps its mode until R3 next starts",
        { bot: bot.handle, threadId: main.id, mode: main.runtimeMode, botMode: mode },
      );
      return "busy";
    }
    yield* threads.value.dispatch({
      type: "thread.runtime-mode.set",
      commandId: CommandId.make(`bot-main-mode:${yield* random.uuidV4()}`),
      threadId: main.id,
      runtimeMode: mode,
    });
    yield* Effect.logInfo("Moved a bot's main chat to the bot's mode", {
      bot: bot.handle,
      threadId: main.id,
      from: main.runtimeMode,
      to: mode,
    });
    return "changed";
  });

  const resolveInheritedRuntimeMode = Effect.fnUntraced(function* (bot: BotRecord) {
    if (Option.isNone(serverSettings)) return null;
    const settings = yield* serverSettings.value.getSettings;
    let projectId = bot.assignedProjectIds[0] ?? null;
    if (bot.mainThreadId !== null && Option.isSome(threads)) {
      const main = yield* threads.value
        .getThreadShell(bot.mainThreadId)
        .pipe(Effect.orElseSucceed(() => null));
      if (main !== null && main.deletedAt === null) {
        projectId = main.projectId;
      }
    }
    if (projectId === null) {
      return settings.defaultRuntimeMode;
    }
    const project = Option.isSome(projectService)
      ? yield* projectService.value.getById(projectId).pipe(
          Effect.map(Option.getOrNull),
          Effect.orElseSucceed(() => null),
        )
      : null;
    return resolveProjectSettings(settings, projectId, project).settings.defaultRuntimeMode;
  });

  const MAIN_CHAT_MODES_STEP = "r3:main-chat-modes";
  // A bound routine runs in its thread's mode, so the main chat moves with the bot too.
  const syncRuntimeMode = (previous: BotRecord, bot: BotRecord) => {
    if (bot.defaultRuntimeMode === previous.defaultRuntimeMode) return Effect.void;
    return Effect.gen(function* () {
      const targetMode = bot.defaultRuntimeMode ?? (yield* resolveInheritedRuntimeMode(bot));
      if (targetMode === null) return;
      if ((yield* matchMainChatMode(bot, targetMode)) === "busy") {
        yield* store.markStepPending(MAIN_CHAT_MODES_STEP);
      }
      yield* matchRoutineModes(bot, targetMode);
    }).pipe(
      Effect.catchCause((cause) =>
        Effect.logWarning("Could not move the bot's main chat and routines to its mode", {
          botId: bot.id,
          cause,
        }),
      ),
    );
  };

  const ROUTINE_MODES_STEP = "r3:routine-modes";
  const matchRoutineModesOnce = Effect.gen(function* () {
    if (yield* store.isStepDone(ROUTINE_MODES_STEP)) return;
    for (const bot of yield* store.listBots({ includeArchived: true })) {
      yield* matchRoutineModes(bot);
    }
    yield* store.markStepDone(ROUTINE_MODES_STEP);
  }).pipe(
    Effect.catchCause((cause) =>
      Effect.logWarning("Could not move bot routines to their bots' modes", { cause }),
    ),
  );

  /**
   * Main chats left on another mode than their bot's (archived bots stay as they are): once per
   * install, and again on the start after a change waited for a run or failed.
   */
  const matchMainChatModesOnce = Effect.gen(function* () {
    if (Option.isNone(threads) || (yield* store.isStepDone(MAIN_CHAT_MODES_STEP))) return;
    let settled = true;
    for (const bot of yield* store.listBots({ includeArchived: false })) {
      const outcome = yield* matchMainChatMode(bot).pipe(
        Effect.catchCause((cause) =>
          Effect.logWarning("Could not move a bot's main chat to the bot's mode", {
            botId: bot.id,
            cause,
          }).pipe(Effect.as("failed" as const)),
        ),
      );
      if (outcome === "busy" || outcome === "failed") settled = false;
    }
    if (settled) yield* store.markStepDone(MAIN_CHAT_MODES_STEP);
  }).pipe(
    Effect.catchCause((cause) =>
      Effect.logWarning("Could not move bots' main chats to their bots' modes", { cause }),
    ),
  );

  /** Once per install: bots archived before archiving did this get it done now. */
  const ARCHIVED_BOTS_STEP = "r3:archived-bots-quiet";
  const quietArchivedBotsOnce = Effect.gen(function* () {
    if (Option.isNone(threads) || (yield* store.isStepDone(ARCHIVED_BOTS_STEP))) return;
    for (const bot of yield* store.listBots({ includeArchived: true })) {
      if (bot.archivedAt !== null) yield* applyArchived(bot);
    }
    yield* store.markStepDone(ARCHIVED_BOTS_STEP);
  }).pipe(
    Effect.catchCause((cause) =>
      Effect.logWarning("Could not unpin and pause archived bots", { cause }),
    ),
  );

  const PIN_MAIN_THREADS_STEP = "r3:main-threads-pinned";
  const pinMainThreadsOnce = Effect.gen(function* () {
    if (Option.isNone(threads) || (yield* store.isStepDone(PIN_MAIN_THREADS_STEP))) return;
    for (const bot of yield* store.listBots({ includeArchived: true })) {
      if (bot.mainThreadId === null) continue;
      if (bot.archivedAt === null) yield* pinMainThread(bot.mainThreadId);
      const thread = yield* threads.value.getThreadShell(bot.mainThreadId);
      if (thread === null || thread.title !== legacyBotMainThreadTitle(bot.name)) continue;
      yield* threads.value.dispatch({
        type: "thread.metadata.update",
        commandId: CommandId.make(`bot-main-title:${yield* random.uuidV4()}`),
        threadId: thread.id,
        title: botMainThreadTitle(bot.name),
      });
    }
    yield* store.markStepDone(PIN_MAIN_THREADS_STEP);
  }).pipe(
    Effect.catchCause((cause) =>
      Effect.logWarning("Could not pin the bots' main threads", { cause }),
    ),
  );

  /**
   * Once per install, after bot work became whatever a bot's main chat delegated: routines early
   * R3 linked to a bot post into its main chat (or are turned off when the bot has none), finished
   * threads R3 tagged with a bot are settled (running ones stay as ordinary threads), main chats
   * still in the mode R3 gave them take the bot's own mode, and the retired tables go.
   */
  const DELEGATE_ONLY_STEP = "r3:delegate-only-bots";
  const moveToDelegateOnlyOnce = Effect.gen(function* () {
    if (
      Option.isNone(threads) ||
      Option.isNone(scheduledTasks) ||
      (yield* store.isStepDone(DELEGATE_ONLY_STEP))
    ) {
      return;
    }
    const bots = yield* store.listBots({ includeArchived: true });
    const links = yield* store.listLegacyScheduleBotLinks();
    const { tasks } = links.length === 0 ? { tasks: [] } : yield* scheduledTasks.value.list();
    const orphaned: Array<string> = [];
    for (const link of links) {
      const task = tasks.find(({ id }) => id === link.scheduledTaskId);
      if (task === undefined || task.threadId !== null) continue;
      const bot = bots.find(({ id }) => id === link.botId);
      const main =
        bot?.mainThreadId == null ? null : yield* threads.value.getThreadShell(bot.mainThreadId);
      if (main === null || main.deletedAt !== null) {
        // With no main chat to post into, it would run as nobody's routine: turn it off.
        orphaned.push(`${task.title} (${task.id})`);
        if (task.enabled) yield* scheduledTasks.value.setEnabled({ id: task.id, enabled: false });
        continue;
      }
      yield* scheduledTasks.value.upsert({
        id: task.id,
        requireExisting: true,
        title: task.title,
        prompt: task.prompt,
        enabled: task.enabled,
        schedule: task.schedule,
        projectId: main.projectId,
        threadId: main.id,
        threadMode: "fresh_session",
        workspaceStrategy: { type: "root" },
        modelSelection: task.modelSelection,
        runtimeMode: task.runtimeMode,
        interactionMode: task.interactionMode,
      });
    }
    if (orphaned.length > 0) {
      yield* Effect.logWarning(
        "Turned off bot routines whose bot has no main chat; turn them back on in Routines",
        { routines: orphaned },
      );
    }
    if (Option.isSome(stateSql)) {
      const mainThreadIds = new Set(bots.map(({ mainThreadId }) => mainThreadId));
      const tagged = yield* stateSql.value<{ readonly thread_id: string }>`
        SELECT thread_id FROM orchestration_v2_projection_threads
        WHERE deleted_at IS NULL AND archived_at IS NULL
          AND (json_extract(payload_json, '$.managedByBotId') IS NOT NULL
            OR json_extract(payload_json, '$.managedByLinkedBot') IS NOT NULL)
      `;
      for (const { thread_id } of tagged) {
        const thread = yield* threads.value.getThreadShell(thread_id as ThreadId);
        if (
          thread === null ||
          mainThreadIds.has(thread.id) ||
          thread.settledOverride === "settled" ||
          thread.activeRunId !== null ||
          isLiveSubagentShell(thread)
        ) {
          continue;
        }
        yield* threads.value.settleThread({
          threadId: thread.id,
          commandId: CommandId.make(`bot-legacy-settle:${yield* random.uuidV4()}`),
          byOwnAgent: false,
        });
      }
    }
    if (Option.isSome(stateSql)) {
      // R3 never changed a main chat's mode after making it, so a mode event is the user's.
      for (const bot of bots) {
        if (bot.mainThreadId === null || bot.defaultRuntimeMode == null) continue;
        const main = yield* threads.value.getThreadShell(bot.mainThreadId);
        if (main === null || main.deletedAt !== null) continue;
        if (main.runtimeMode === bot.defaultRuntimeMode) continue;
        const changed = yield* stateSql.value<{ readonly found: number }>`
          SELECT 1 AS found FROM orchestration_events
          WHERE aggregate_kind = 'thread' AND stream_id = ${main.id}
            AND event_type = 'thread.runtime-mode-updated'
          LIMIT 1
        `;
        if (changed.length > 0) continue;
        yield* threads.value.dispatch({
          type: "thread.runtime-mode.set",
          commandId: CommandId.make(`bot-legacy-mode:${yield* random.uuidV4()}`),
          threadId: main.id,
          runtimeMode: bot.defaultRuntimeMode,
        });
      }
    }
    yield* store.retireLegacyTables;
    yield* store.markStepDone(DELEGATE_ONLY_STEP);
  }).pipe(
    Effect.catchCause((cause) =>
      Effect.logWarning("Could not move R3's bot work onto main chats", { cause }),
    ),
  );

  // A Hatch still on a prompt R3 shipped earlier follows the template; an edited one is the user's.
  yield* Effect.gen(function* () {
    const current = yield* sha256(hatchTemplate.rolePrompt);
    for (const bot of yield* store.listBots({ includeArchived: true })) {
      if (bot.template !== "hatch" || !hatchRetiredPromptHashes.has(bot.identityHash)) continue;
      const next: BotRecord = {
        ...bot,
        rolePrompt: hatchTemplate.rolePrompt,
        identityHash: current,
        updatedAt: yield* nowIso,
      };
      yield* store.updateBot(next, syncIdentity(next));
      yield* Effect.logInfo("Updated Hatch to the current template", { botId: bot.id });
    }
  }).pipe(
    Effect.catchCause((cause) => Effect.logWarning("Could not update Hatch's template", { cause })),
  );

  return BotService.of({
    create: Effect.fn("BotService.create")(function* (request, factory) {
      const bot = yield* writes(
        Effect.gen(function* () {
          const caller = factory?.caller;
          const creator = caller === undefined ? null : yield* requireFactoryCreator(caller);
          const template = request.template;
          const playbooks =
            template === "hatch"
              ? hatchRoutines.map(({ playbook }) => playbook)
              : (factory?.playbooks ?? []);
          if (caller !== undefined) {
            if (template !== undefined || request.mainThreadId !== undefined) {
              return yield* new BotOperationError({
                message:
                  "Only the Bots UI can install a built-in template or assign a main thread.",
              });
            }
            yield* validateFactoryGrants(caller, creator, request);
            if (factory?.pastBurst === true && caller.linkOrigin !== undefined) {
              return yield* new BotOperationError({
                message: new BotStore.BotCreationLimitError({ limit: "burst" }).message,
              });
            }
            if (new Set(playbooks.map(({ slug }) => slug)).size !== playbooks.length) {
              return yield* new BotOperationError({ message: "Playbook slugs must be unique." });
            }
          }
          const input =
            template === "hatch"
              ? {
                  ...hatchTemplate,
                  ...request,
                  name: hatchTemplate.name,
                  handle: hatchTemplate.handle,
                  rolePrompt: hatchTemplate.rolePrompt,
                }
              : request;
          const uuid = yield* random.uuidV4().pipe(Effect.mapError(serviceError("bots.createId")));
          const id = BotIdSchema.make(uuid);
          const baseHandle = normalizeBotHandle(input.handle ?? input.name);
          if (baseHandle === "") {
            return yield* new BotHandleInvalidError({ handle: input.handle ?? input.name });
          }
          yield* requireValidHandle(baseHandle, input.handle ?? input.name);
          const handle = yield* uniqueHandle(baseHandle, { explicit: input.handle !== undefined });
          const rolePrompt = input.rolePrompt ?? "";
          const identityHash = yield* sha256(rolePrompt);
          const at = yield* nowIso;
          const provenance: BotProvenance =
            caller === undefined
              ? { kind: "user", createdAt: at }
              : {
                  ...(creator === null
                    ? { kind: "thread" as const }
                    : { kind: "bot" as const, botId: creator.id, handle: creator.handle }),
                  threadId: caller.threadId,
                  threadTitle: caller.threadTitle,
                  ...(caller.linkOrigin === undefined ? {} : { linkOrigin: caller.linkOrigin }),
                  createdAt: at,
                };
          const connectedAppIds = input.connectedAppIds ?? [];
          const connectedAppScopes = normalizeConnectedAppScopes(
            connectedAppIds,
            input.connectedAppScopes,
          );
          const created: BotRecord = {
            id,
            name: input.name,
            handle,
            ...(input.title == null ? {} : { title: input.title }),
            ...(input.description == null ? {} : { description: input.description }),
            rolePrompt,
            identityHash,
            avatar: input.avatar ?? {
              kind: "monogram",
              value: monogramFor(input.name),
              color: "blue",
            },
            ...(input.bee === undefined ? {} : { bee: input.bee }),
            preferredModelSelection: input.preferredModelSelection ?? null,
            defaultRuntimeMode: input.defaultRuntimeMode ?? null,
            assignedProjectIds: input.assignedProjectIds ?? [],
            skillNames: input.skillNames ?? [],
            connectedAppIds,
            ...(connectedAppScopes === undefined ? {} : { connectedAppScopes }),
            browserProfileId: input.browserProfileId ?? null,
            mainThreadId: input.mainThreadId ?? null,
            memoryRoot: path.join(config.stateDir, "bots", id),
            createdAt: at,
            updatedAt: at,
            archivedAt: null,
            provenance,
            canCreateBots: template === "hatch",
            ...(template === undefined ? {} : { template }),
          };
          let initialized = false;
          const initialize = Effect.gen(function* () {
            initialized = true;
            yield* memory
              .writeFile(created, { relativePath: "MEMORY.md", content: "", expectedSha256: null })
              .pipe(Effect.mapError(memoryFailure("bots.createMemory")));
            yield* syncIdentity(created);
            for (const playbook of playbooks) {
              yield* memory
                .savePlaybook(created, { ...playbook, expectedSha256: null })
                .pipe(Effect.mapError(memoryFailure("bots.seedPlaybook")));
            }
          });
          yield* store.createBot(created, initialize, { pastBurst: factory?.pastBurst }).pipe(
            Effect.onError(() =>
              initialized
                ? fs
                    .remove(created.memoryRoot, { recursive: true, force: true })
                    .pipe(Effect.ignore)
                : Effect.void,
            ),
            Effect.mapError((error) =>
              error._tag === "BotCreationLimitError"
                ? new BotOperationError({ message: error.message })
                : serviceError("bots.create")(error),
            ),
          );
          return created;
        }),
      );
      yield* publish;
      yield* pinNewMainThread(null, bot);
      return bot;
    }),

    update: Effect.fn("BotService.update")(function* (input, caller) {
      const { existing, bot } = yield* writes(
        Effect.gen(function* () {
          const current = yield* store
            .getBot(input.id)
            .pipe(Effect.mapError(serviceError("bots.get")));
          if (current === null) return yield* new BotNotFoundError({ botId: input.id });
          if (caller?.botId === current.id && caller.linkOrigin === undefined) {
            yield* validateSelfEdit(current, input);
          } else if (caller !== undefined) {
            const creator = yield* requireFactoryCreator(caller);
            if (
              caller.linkOrigin !== undefined &&
              linkOriginIsFenced(caller.linkOrigin) &&
              !createdOverLink(current, caller.linkOrigin)
            ) {
              return yield* new BotOperationError({
                message: `${caller.linkOrigin.label} links here below full access, so it can update only bots it created. Link it again with Full access to update @${current.handle}.`,
              });
            }
            if (input.canCreateBots !== undefined || input.mainThreadId !== undefined) {
              return yield* new BotOperationError({
                message: "Only the Bots UI can change the factory grant or main thread.",
              });
            }
            if (
              creator !== null &&
              (current.provenance?.kind !== "bot" ||
                current.provenance.botId !== creator.id ||
                current.canCreateBots === true)
            ) {
              return yield* new BotOperationError({
                message:
                  "A bot can only update bots it created that lack the Can create bots grant.",
              });
            }
            const archiveOnly = Object.entries(input).every(
              ([field, value]) =>
                field === "id" || (field === "archived" && value === true) || value === undefined,
            );
            if (!archiveOnly) {
              const nextScopes =
                input.connectedAppScopes === undefined
                  ? current.connectedAppScopes
                  : input.connectedAppScopes;
              yield* validateFactoryGrants(caller, creator, {
                ...(input.assignedProjectIds === undefined
                  ? {}
                  : { assignedProjectIds: input.assignedProjectIds }),
                connectedAppIds: input.connectedAppIds ?? current.connectedAppIds,
                ...(nextScopes === undefined ? {} : { connectedAppScopes: nextScopes }),
                browserProfileId:
                  input.browserProfileId === undefined
                    ? current.browserProfileId
                    : input.browserProfileId,
                defaultRuntimeMode:
                  input.defaultRuntimeMode === undefined
                    ? current.defaultRuntimeMode
                    : input.defaultRuntimeMode,
              });
            }
          }
          const at = yield* nowIso;
          const handleSource = input.handle;
          const handle =
            handleSource === undefined
              ? current.handle
              : yield* uniqueHandle(
                  yield* requireValidHandle(normalizeBotHandle(handleSource), handleSource),
                  {
                    explicit: true,
                    excludingId: input.id,
                  },
                );
          const name = input.name ?? current.name;
          const renamed = name !== current.name || handle !== current.handle;
          const prompt = input.rolePrompt ?? current.rolePrompt;
          const rolePrompt = renamed
            ? renameBotIdentityHeading(prompt, current, { name, handle })
            : prompt;
          const title = input.title === undefined ? current.title : (input.title ?? undefined);
          const description =
            input.description === undefined
              ? current.description
              : (input.description ?? undefined);
          const bee = input.bee === undefined ? current.bee : (input.bee ?? undefined);
          const archivedAt =
            input.archived === undefined
              ? current.archivedAt
              : input.archived
                ? (current.archivedAt ?? at)
                : null;
          if (input.archived === false) {
            const conflicting = yield* store
              .getBotByHandle(handle)
              .pipe(Effect.mapError(serviceError("bots.lookupHandle")));
            if (conflicting !== null && conflicting.id !== input.id) {
              return yield* new BotHandleTakenError({ handle });
            }
          }
          const {
            title: _existingTitle,
            description: _existingDescription,
            bee: _existingBee,
            connectedAppScopes: existingConnectedAppScopes,
            ...base
          } = current;
          const nextConnectedAppIds = input.connectedAppIds ?? current.connectedAppIds;
          const nextConnectedAppScopes = normalizeConnectedAppScopes(
            nextConnectedAppIds,
            input.connectedAppScopes === undefined
              ? existingConnectedAppScopes
              : input.connectedAppScopes,
          );
          const nextBot: BotRecord = {
            ...base,
            name,
            handle,
            ...(title === undefined ? {} : { title }),
            ...(description === undefined ? {} : { description }),
            rolePrompt,
            identityHash:
              rolePrompt === current.rolePrompt ? current.identityHash : yield* sha256(rolePrompt),
            avatar: input.avatar ?? current.avatar,
            ...(bee === undefined ? {} : { bee }),
            preferredModelSelection:
              input.preferredModelSelection === undefined
                ? current.preferredModelSelection
                : input.preferredModelSelection,
            defaultRuntimeMode:
              input.defaultRuntimeMode === undefined
                ? current.defaultRuntimeMode
                : input.defaultRuntimeMode,
            assignedProjectIds: input.assignedProjectIds ?? current.assignedProjectIds,
            skillNames: input.skillNames ?? current.skillNames,
            connectedAppIds: nextConnectedAppIds,
            ...(nextConnectedAppScopes === undefined
              ? {}
              : { connectedAppScopes: nextConnectedAppScopes }),
            browserProfileId:
              input.browserProfileId === undefined
                ? current.browserProfileId
                : input.browserProfileId,
            mainThreadId:
              input.mainThreadId === undefined ? current.mainThreadId : input.mainThreadId,
            updatedAt: at,
            archivedAt,
            canCreateBots: input.canCreateBots ?? current.canCreateBots ?? false,
          };
          const identityUpdate =
            input.rolePrompt !== undefined
              ? syncIdentity(nextBot)
              : rolePrompt !== current.rolePrompt
                ? memory.identityDrift(current).pipe(
                    Effect.mapError(memoryFailure("bots.identityDrift")),
                    Effect.flatMap((drift) =>
                      drift ? Effect.void : Effect.asVoid(syncIdentity(nextBot)),
                    ),
                  )
                : undefined;
          const updated = yield* store
            .updateBot(nextBot, identityUpdate)
            .pipe(Effect.mapError(serviceError("bots.update")));
          if (!updated) return yield* new BotNotFoundError({ botId: input.id });
          return { existing: current, bot: nextBot };
        }),
      );
      if (bot.name !== existing.name) {
        yield* renameMainThread(existing, bot).pipe(
          Effect.catchCause((cause) =>
            Effect.logWarning("Could not rename the bot's main thread", { botId: bot.id, cause }),
          ),
        );
      }
      yield* publish;
      yield* pinNewMainThread(existing, bot);
      yield* syncArchived(existing, bot);
      yield* syncRuntimeMode(existing, bot);
      return bot;
    }),

    get: Effect.fn("BotService.get")(function* (input) {
      return yield* store.getBot(input.id).pipe(Effect.mapError(serviceError("bots.get")));
    }),

    getSummary: Effect.fn("BotService.getSummary")(function* (input) {
      const bot = yield* store.getBot(input.id).pipe(Effect.mapError(serviceError("bots.get")));
      if (bot === null) return null;
      return yield* summarize(bot);
    }),

    list: Effect.fn("BotService.list")(function* (input) {
      return yield* store
        .listBots({ includeArchived: input?.includeArchived === true })
        .pipe(Effect.mapError(serviceError("bots.list")));
    }),

    listSummaries,

    archive: Effect.fn("BotService.archive")(function* (id, archived = true) {
      const { existing, bot } = yield* writes(
        Effect.gen(function* () {
          const current = yield* store.getBot(id).pipe(Effect.mapError(serviceError("bots.get")));
          if (current === null) return yield* new BotNotFoundError({ botId: id });
          if (!archived) {
            const conflicting = yield* store
              .getBotByHandle(current.handle)
              .pipe(Effect.mapError(serviceError("bots.lookupHandle")));
            if (conflicting !== null && conflicting.id !== id) {
              return yield* new BotHandleTakenError({ handle: current.handle });
            }
          }
          const at = yield* nowIso;
          const nextBot: BotRecord = {
            ...current,
            updatedAt: at,
            archivedAt: archived ? (current.archivedAt ?? at) : null,
          };
          const updated = yield* store
            .updateBot(nextBot)
            .pipe(Effect.mapError(serviceError("bots.update")));
          if (!updated) return yield* new BotNotFoundError({ botId: id });
          return { existing: current, bot: nextBot };
        }),
      );
      yield* publish;
      yield* syncArchived(existing, bot);
      return bot;
    }),

    delete: Effect.fn("BotService.delete")(function* (input) {
      const outcome = yield* writes(
        Effect.gen(function* () {
          const existing = yield* store
            .getBot(input.id)
            .pipe(Effect.mapError(serviceError("bots.get")));
          if (existing === null) return null;
          // A bot's routines post into its main chat, so they go with it.
          if (Option.isSome(scheduledTasks) && existing.mainThreadId !== null) {
            yield* scheduledTasks.value
              .deleteForThread(existing.mainThreadId)
              .pipe(Effect.mapError(serviceError("bots.deleteSchedule")));
          }
          const deleted = yield* store
            .deleteBot(input.id)
            .pipe(Effect.mapError(serviceError("bots.delete")));
          return deleted ? existing : null;
        }),
      );
      if (outcome === null) return false;
      mainThreadLocks.delete(outcome.id);
      yield* memory.evictCache(outcome);
      const botsDir = path.resolve(config.stateDir, "bots");
      const resolvedRoot = path.resolve(outcome.memoryRoot);
      if (path.dirname(resolvedRoot) === botsDir && path.basename(resolvedRoot) === outcome.id) {
        yield* fs.remove(resolvedRoot, { recursive: true, force: true }).pipe(
          Effect.catchCause((cause) =>
            Effect.logWarning("Could not remove deleted bot's memory directory", {
              botId: outcome.id,
              memoryRoot: resolvedRoot,
              cause,
            }),
          ),
        );
      }
      if (Option.isSome(threads) && outcome.mainThreadId !== null) {
        const mainThreadId = outcome.mainThreadId;
        yield* Effect.gen(function* () {
          const main = yield* threads.value.getThreadShell(mainThreadId);
          if (main !== null && main.pinnedAt != null) {
            yield* threads.value.dispatch({
              type: "thread.unpin",
              commandId: CommandId.make(`bot-main-unpin:${yield* random.uuidV4()}`),
              threadId: mainThreadId,
            });
          }
        }).pipe(
          Effect.catchCause((cause) =>
            Effect.logWarning("Could not unpin deleted bot's main thread", {
              botId: outcome.id,
              threadId: mainThreadId,
              cause,
            }),
          ),
        );
      }
      yield* publish;
      return true;
    }),

    setMainThreadId: Effect.fn("BotService.setMainThreadId")(function* (input) {
      const { existing, bot } = yield* writes(
        Effect.gen(function* () {
          const current = yield* store
            .getBot(input.id)
            .pipe(Effect.mapError(serviceError("bots.get")));
          if (current === null) return yield* new BotNotFoundError({ botId: input.id });
          const nextBot: BotRecord = {
            ...current,
            mainThreadId: input.threadId,
            updatedAt: yield* nowIso,
          };
          const updated = yield* store
            .updateBot(nextBot)
            .pipe(Effect.mapError(serviceError("bots.update")));
          if (!updated) return yield* new BotNotFoundError({ botId: input.id });
          return { existing: current, bot: nextBot };
        }),
      );
      yield* publish;
      yield* pinNewMainThread(existing, bot);
      return bot;
    }),

    getSettings: store.getGlobalSettings.pipe(Effect.mapError(serviceError("bots.getSettings"))),

    updateSettings: Effect.fn("BotService.updateSettings")(function* (input) {
      const settings = yield* store
        .setGlobalSettings({ defaultModelSelection: input.defaultModelSelection })
        .pipe(Effect.mapError(serviceError("bots.updateSettings")));
      yield* publish;
      return settings;
    }),

    streamBotUpdates: (input) =>
      Stream.unwrap(
        Effect.gen(function* () {
          const subscription = yield* PubSub.subscribe(changes);
          return Stream.concat(
            Stream.fromEffect(listSummaries(input)),
            Stream.fromSubscription(subscription).pipe(
              Stream.mapEffect(() => listSummaries(input)),
            ),
          );
        }),
      ),

    subscribeBotChanges: PubSub.subscribe(changes),
    notifyChange: publish,
    withMainThreadLock: Effect.fn("BotService.withMainThreadLock")(function* <A, E, R>(
      botId: BotId,
      effect: Effect.Effect<A, E, R>,
    ) {
      return yield* mainThreadLockFor(botId).withPermits(1)(effect);
    }),

    threadOwner,
    pinMainThreadsOnce,
    moveToDelegateOnlyOnce,
    quietArchivedBotsOnce,
    matchRoutineModesOnce,
    matchMainChatModesOnce,
  });
});

export const layer = Layer.effect(BotService, make);
