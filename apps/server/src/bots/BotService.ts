import {
  BOT_HANDLE_PATTERN,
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
  type ThreadId,
  CommandId,
  linkOriginIsFenced,
} from "@t3tools/contracts";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Digest from "effect/crypto/Digest";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Effect from "effect/Effect";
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

import * as ServerConfig from "../config.ts";
import * as ThreadManagement from "../orchestration-v2/ThreadManagementService.ts";
import * as ScheduledTaskService from "../scheduledTasks/ScheduledTaskService.ts";
import {
  botMainThreadTitle,
  legacyBotMainThreadTitle,
  renameBotIdentityHeading,
} from "./BotIdentity.ts";
import * as BotMemoryService from "./BotMemoryService.ts";
import * as BotStore from "./BotStore.ts";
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

/**
 * The bot's live state from its inbox and handoffs. Unread inbox items are not work:
 * a finished run leaves a pending `run_completed` until it is read, so only blocked
 * requests, a running handoff or an unrecovered latest failure change the status.
 */
const liveActivity = (stats: BotStore.BotSummaryStats): BotSummary["activity"] => {
  if (stats.pendingApprovalsCount > 0) return "needs_approval";
  if (stats.pendingQuestionsCount > 0) return "needs_input";
  if (stats.hasWorkingHandoff) return "working";
  if (stats.hasPendingLatestFailure) return "error";
  return "idle";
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
    /** Once per install: pins every bot's main chat and drops the old " main" title suffix. */
    readonly pinMainThreadsOnce: Effect.Effect<void>;
  }
>()("t3/bots/BotService") {}

const make = Effect.gen(function* () {
  const store = yield* BotStore.BotStore;
  const memory = yield* BotMemoryService.BotMemoryService;
  const scheduledTasks = yield* Effect.serviceOption(ScheduledTaskService.ScheduledTaskService);
  const threads = yield* Effect.serviceOption(ThreadManagement.ThreadManagementService);
  const config = yield* ServerConfig.ServerConfig;
  const path = yield* Path.Path;
  const fs = yield* FileSystem.FileSystem;
  const random = yield* SecureRandom.SecureRandom;
  const digest = yield* Digest.Digest;
  const changes = yield* PubSub.sliding<void>(1);
  const writes = (yield* Semaphore.make(1)).withPermits(1);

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

  const summarizeWithStats = Effect.fnUntraced(function* (
    bot: BotRecord,
    stats: BotStore.BotSummaryStats,
  ) {
    const identityDrift = yield* memory
      .identityDrift(bot)
      .pipe(Effect.mapError(serviceError("bots.identityDrift")));
    return {
      ...bot,
      activity: liveActivity(stats),
      pendingApprovalsCount: stats.pendingApprovalsCount,
      pendingQuestionsCount: stats.pendingQuestionsCount,
      activeThreadsCount: stats.activeThreadsCount,
      unreadCount: stats.unreadCount,
      identityDrift,
    } satisfies BotSummary;
  });

  const listSummaries: BotService["Service"]["listSummaries"] = Effect.fn(
    "BotService.listSummaries",
  )(function* (input) {
    const includeArchived = input?.includeArchived === true;
    const bots = yield* store
      .listBots({ includeArchived })
      .pipe(Effect.mapError(serviceError("bots.list")));
    if (bots.length === 0) return [];
    const statsByBot = yield* store
      .listBotSummaryStats({ includeArchived })
      .pipe(Effect.mapError(serviceError("bots.summaryStats")));
    return yield* Effect.forEach(
      bots,
      (bot) => summarizeWithStats(bot, statsByBot.get(bot.id) ?? BotStore.EMPTY_BOT_SUMMARY_STATS),
      { concurrency: 8 },
    );
  });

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
      (thread.managedByBotId !== undefined && thread.managedByBotId !== bot.id) ||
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

  const PIN_MAIN_THREADS_STEP = "r3:main-threads-pinned";
  const pinMainThreadsOnce = Effect.gen(function* () {
    if (Option.isNone(threads) || (yield* store.isStepDone(PIN_MAIN_THREADS_STEP))) return;
    for (const bot of yield* store.listBots({ includeArchived: true })) {
      if (bot.mainThreadId === null) continue;
      yield* pinMainThread(bot.mainThreadId);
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

  const syncRenamedTitles = Effect.fn("BotService.syncRenamedTitles")(function* (
    previous: BotRecord,
    bot: BotRecord,
  ) {
    yield* renameMainThread(previous, bot).pipe(
      Effect.catchCause((cause) =>
        Effect.logWarning("Could not rename the bot's main thread", { botId: bot.id, cause }),
      ),
    );
    if (Option.isSome(scheduledTasks)) {
      yield* scheduledTasks.value
        .renameBotRoutines(bot.id, previous.name, bot.name)
        .pipe(
          Effect.catchCause((cause) =>
            Effect.logWarning("Could not rename the bot's routines", { botId: bot.id, cause }),
          ),
        );
    }
  });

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
            message: "Only the Bots UI can install a built-in template or assign a main thread.",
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
      const bot: BotRecord = {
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
        preferredModelSelection: input.preferredModelSelection ?? null,
        defaultRuntimeMode: input.defaultRuntimeMode ?? null,
        assignedProjectIds: input.assignedProjectIds ?? [],
        skillNames: input.skillNames ?? [],
        connectedAppIds: input.connectedAppIds ?? [],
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
          .writeFile(bot, { relativePath: "MEMORY.md", content: "", expectedSha256: null })
          .pipe(Effect.mapError(memoryFailure("bots.createMemory")));
        yield* syncIdentity(bot);
        for (const playbook of playbooks) {
          yield* memory
            .savePlaybook(bot, { ...playbook, expectedSha256: null })
            .pipe(Effect.mapError(memoryFailure("bots.seedPlaybook")));
        }
      });
      yield* store.createBot(bot, initialize, { pastBurst: factory?.pastBurst }).pipe(
        Effect.onError(() =>
          initialized
            ? fs.remove(bot.memoryRoot, { recursive: true, force: true }).pipe(Effect.ignore)
            : Effect.void,
        ),
        Effect.mapError((error) =>
          error._tag === "BotCreationLimitError"
            ? new BotOperationError({ message: error.message })
            : serviceError("bots.create")(error),
        ),
      );
      yield* publish;
      yield* pinNewMainThread(null, bot);
      return bot;
    }, writes),

    update: Effect.fn("BotService.update")(function* (input, caller) {
      const existing = yield* store
        .getBot(input.id)
        .pipe(Effect.mapError(serviceError("bots.get")));
      if (existing === null) return yield* new BotNotFoundError({ botId: input.id });
      if (caller?.botId === existing.id && caller.linkOrigin === undefined) {
        yield* validateSelfEdit(existing, input);
      } else if (caller !== undefined) {
        const creator = yield* requireFactoryCreator(caller);
        if (
          caller.linkOrigin !== undefined &&
          linkOriginIsFenced(caller.linkOrigin) &&
          !createdOverLink(existing, caller.linkOrigin)
        ) {
          return yield* new BotOperationError({
            message: `${caller.linkOrigin.label} links here below full access, so it can update only bots it created. Link it again with Full access to update @${existing.handle}.`,
          });
        }
        if (input.canCreateBots !== undefined || input.mainThreadId !== undefined) {
          return yield* new BotOperationError({
            message: "Only the Bots UI can change the factory grant or main thread.",
          });
        }
        if (
          creator !== null &&
          (existing.provenance?.kind !== "bot" ||
            existing.provenance.botId !== creator.id ||
            existing.canCreateBots === true)
        ) {
          return yield* new BotOperationError({
            message: "A bot can only update bots it created that lack the Can create bots grant.",
          });
        }
        const archiveOnly = Object.entries(input).every(
          ([field, value]) =>
            field === "id" || (field === "archived" && value === true) || value === undefined,
        );
        if (!archiveOnly) {
          yield* validateFactoryGrants(caller, creator, {
            ...(input.assignedProjectIds === undefined
              ? {}
              : { assignedProjectIds: input.assignedProjectIds }),
            connectedAppIds: input.connectedAppIds ?? existing.connectedAppIds,
            browserProfileId:
              input.browserProfileId === undefined
                ? existing.browserProfileId
                : input.browserProfileId,
            defaultRuntimeMode:
              input.defaultRuntimeMode === undefined
                ? existing.defaultRuntimeMode
                : input.defaultRuntimeMode,
          });
        }
      }
      const at = yield* nowIso;
      const handleSource = input.handle;
      const handle =
        handleSource === undefined
          ? existing.handle
          : yield* uniqueHandle(
              yield* requireValidHandle(normalizeBotHandle(handleSource), handleSource),
              {
                explicit: true,
                excludingId: input.id,
              },
            );
      const name = input.name ?? existing.name;
      const renamed = name !== existing.name || handle !== existing.handle;
      const prompt = input.rolePrompt ?? existing.rolePrompt;
      const rolePrompt = renamed
        ? renameBotIdentityHeading(prompt, existing, { name, handle })
        : prompt;
      const title = input.title === undefined ? existing.title : (input.title ?? undefined);
      const description =
        input.description === undefined ? existing.description : (input.description ?? undefined);
      const archivedAt =
        input.archived === undefined
          ? existing.archivedAt
          : input.archived
            ? (existing.archivedAt ?? at)
            : null;
      if (input.archived === false) {
        const conflicting = yield* store
          .getBotByHandle(handle)
          .pipe(Effect.mapError(serviceError("bots.lookupHandle")));
        if (conflicting !== null && conflicting.id !== input.id) {
          return yield* new BotHandleTakenError({ handle });
        }
      }
      const { title: _existingTitle, description: _existingDescription, ...base } = existing;
      const bot: BotRecord = {
        ...base,
        name,
        handle,
        ...(title === undefined ? {} : { title }),
        ...(description === undefined ? {} : { description }),
        rolePrompt,
        identityHash:
          rolePrompt === existing.rolePrompt ? existing.identityHash : yield* sha256(rolePrompt),
        avatar: input.avatar ?? existing.avatar,
        preferredModelSelection:
          input.preferredModelSelection === undefined
            ? existing.preferredModelSelection
            : input.preferredModelSelection,
        defaultRuntimeMode:
          input.defaultRuntimeMode === undefined
            ? existing.defaultRuntimeMode
            : input.defaultRuntimeMode,
        assignedProjectIds: input.assignedProjectIds ?? existing.assignedProjectIds,
        skillNames: input.skillNames ?? existing.skillNames,
        connectedAppIds: input.connectedAppIds ?? existing.connectedAppIds,
        browserProfileId:
          input.browserProfileId === undefined ? existing.browserProfileId : input.browserProfileId,
        mainThreadId: input.mainThreadId === undefined ? existing.mainThreadId : input.mainThreadId,
        updatedAt: at,
        archivedAt,
        canCreateBots: input.canCreateBots ?? existing.canCreateBots ?? false,
      };
      const identityUpdate =
        input.rolePrompt !== undefined
          ? syncIdentity(bot)
          : rolePrompt !== existing.rolePrompt
            ? memory.identityDrift(existing).pipe(
                Effect.mapError(memoryFailure("bots.identityDrift")),
                Effect.flatMap((drift) => (drift ? Effect.void : Effect.asVoid(syncIdentity(bot)))),
              )
            : undefined;
      const updated = yield* store
        .updateBot(bot, identityUpdate)
        .pipe(Effect.mapError(serviceError("bots.update")));
      if (!updated) return yield* new BotNotFoundError({ botId: input.id });
      if (bot.name !== existing.name) yield* syncRenamedTitles(existing, bot);
      yield* publish;
      yield* pinNewMainThread(existing, bot);
      return bot;
    }, writes),

    get: Effect.fn("BotService.get")(function* (input) {
      return yield* store.getBot(input.id).pipe(Effect.mapError(serviceError("bots.get")));
    }),

    getSummary: Effect.fn("BotService.getSummary")(function* (input) {
      const bot = yield* store.getBot(input.id).pipe(Effect.mapError(serviceError("bots.get")));
      if (bot === null) return null;
      const statsByBot = yield* store
        .listBotSummaryStats({ botId: bot.id })
        .pipe(Effect.mapError(serviceError("bots.summaryStats")));
      return yield* summarizeWithStats(
        bot,
        statsByBot.get(bot.id) ?? BotStore.EMPTY_BOT_SUMMARY_STATS,
      );
    }),

    list: Effect.fn("BotService.list")(function* (input) {
      return yield* store
        .listBots({ includeArchived: input?.includeArchived === true })
        .pipe(Effect.mapError(serviceError("bots.list")));
    }),

    listSummaries,

    archive: Effect.fn("BotService.archive")(function* (id, archived = true) {
      const existing = yield* store.getBot(id).pipe(Effect.mapError(serviceError("bots.get")));
      if (existing === null) return yield* new BotNotFoundError({ botId: id });
      if (!archived) {
        const conflicting = yield* store
          .getBotByHandle(existing.handle)
          .pipe(Effect.mapError(serviceError("bots.lookupHandle")));
        if (conflicting !== null && conflicting.id !== id) {
          return yield* new BotHandleTakenError({ handle: existing.handle });
        }
      }
      const at = yield* nowIso;
      const bot: BotRecord = {
        ...existing,
        updatedAt: at,
        archivedAt: archived ? (existing.archivedAt ?? at) : null,
      };
      const updated = yield* store
        .updateBot(bot)
        .pipe(Effect.mapError(serviceError("bots.update")));
      if (!updated) return yield* new BotNotFoundError({ botId: id });
      yield* publish;
      return bot;
    }, writes),

    delete: Effect.fn("BotService.delete")(function* (input) {
      const existing = yield* store
        .getBot(input.id)
        .pipe(Effect.mapError(serviceError("bots.get")));
      if (existing === null) return false;
      if (Option.isSome(scheduledTasks)) {
        const links = yield* store
          .listScheduleBotLinks()
          .pipe(Effect.mapError(serviceError("bots.listScheduleLinks")));
        yield* Effect.forEach(
          links.filter((link) => link.botId === input.id),
          (link) =>
            scheduledTasks.value
              .delete({ id: link.scheduledTaskId })
              .pipe(Effect.mapError(serviceError("bots.deleteSchedule"))),
          { discard: true },
        );
      }
      const deleted = yield* store
        .deleteBot(input.id)
        .pipe(Effect.mapError(serviceError("bots.delete")));
      if (deleted) yield* publish;
      return deleted;
    }, writes),

    setMainThreadId: Effect.fn("BotService.setMainThreadId")(function* (input) {
      const existing = yield* store
        .getBot(input.id)
        .pipe(Effect.mapError(serviceError("bots.get")));
      if (existing === null) return yield* new BotNotFoundError({ botId: input.id });
      const bot: BotRecord = {
        ...existing,
        mainThreadId: input.threadId,
        updatedAt: yield* nowIso,
      };
      const updated = yield* store
        .updateBot(bot)
        .pipe(Effect.mapError(serviceError("bots.update")));
      if (!updated) return yield* new BotNotFoundError({ botId: input.id });
      yield* publish;
      yield* pinNewMainThread(existing, bot);
      return bot;
    }, writes),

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

    pinMainThreadsOnce,
  });
});

export const layer = Layer.effect(BotService, make);
