import {
  BOT_HANDLE_PATTERN,
  type BotCreateInput,
  type BotFactoryPlaybook,
  type BotProvenance,
  BotOperationError,
  type BotDeleteInput,
  type BotGlobalSettings,
  type BotHandoff,
  type BotGetInput,
  type BotId,
  type BotInboxItem,
  type BotListInput,
  type BotRecord,
  type BotSetMainThreadInput,
  type BotSettingsUpdateInput,
  type BotSummary,
  type BotUpdateInput,
  BotId as BotIdSchema,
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
import * as Stream from "effect/Stream";
import * as Semaphore from "effect/Semaphore";

import * as ServerConfig from "../config.ts";
import * as ScheduledTaskService from "../scheduledTasks/ScheduledTaskService.ts";
import * as BotMemoryService from "./BotMemoryService.ts";
import * as BotStore from "./BotStore.ts";
import { type BotFactoryCaller, validateFactoryGrants } from "./BotFactoryPolicy.ts";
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

const isTerminalRunItem = (item: BotInboxItem) =>
  item.kind === "run_completed" || item.kind === "run_failed";

/**
 * The bot's live state from its inbox and handoffs. Unread inbox items are not work:
 * a finished run leaves a pending `run_completed` until it is read, so only blocked
 * requests, a running handoff or an unrecovered latest failure change the status.
 */
const liveActivity = (input: {
  readonly inbox: ReadonlyArray<BotInboxItem>;
  readonly handoffs: ReadonlyArray<BotHandoff>;
  readonly botId: BotId;
}): BotSummary["activity"] => {
  const pending = input.inbox.filter((item) => item.status === "pending");
  if (pending.some((item) => item.kind === "permission_approval")) return "needs_approval";
  if (pending.some((item) => item.kind === "user_question")) return "needs_input";
  if (
    input.handoffs.some(
      (handoff) => handoff.toBotId === input.botId && handoff.status === "working",
    )
  ) {
    return "working";
  }
  const latestRun = input.inbox
    .filter(isTerminalRunItem)
    .reduce<BotInboxItem | null>(
      (latest, item) =>
        latest === null ||
        item.createdAt > latest.createdAt ||
        (item.createdAt === latest.createdAt && item.updatedAt > latest.updatedAt)
          ? item
          : latest,
      null,
    );
  if (latestRun?.kind === "run_failed" && latestRun.status === "pending") return "error";
  return "idle";
};

/** Threads with live or blocked work: pending requests and running handoffs, not unread history. */
const activeThreadIds = (input: {
  readonly inbox: ReadonlyArray<BotInboxItem>;
  readonly handoffs: ReadonlyArray<BotHandoff>;
  readonly botId: BotId;
}) =>
  new Set([
    ...input.inbox
      .filter(
        (item) =>
          item.status === "pending" &&
          (item.kind === "permission_approval" || item.kind === "user_question"),
      )
      .map((item) => item.threadId),
    ...input.handoffs.flatMap((handoff) =>
      handoff.toBotId === input.botId &&
      handoff.status === "working" &&
      handoff.targetThreadId !== null
        ? [handoff.targetThreadId]
        : [],
    ),
  ]);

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
  }
>()("t3/bots/BotService") {}

const make = Effect.gen(function* () {
  const store = yield* BotStore.BotStore;
  const memory = yield* BotMemoryService.BotMemoryService;
  const scheduledTasks = yield* Effect.serviceOption(ScheduledTaskService.ScheduledTaskService);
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

  const summarize = Effect.fnUntraced(function* (bot: BotRecord) {
    const inbox = yield* store
      .listInboxItems({ botId: bot.id })
      .pipe(Effect.mapError(serviceError("bots.listInbox")));
    const handoffs = yield* store
      .listHandoffs({ botId: bot.id, activeOnly: true })
      .pipe(Effect.mapError(serviceError("bots.listHandoffs")));
    const identityDrift = yield* memory
      .identityDrift(bot)
      .pipe(Effect.mapError(serviceError("bots.identityDrift")));
    const pending = inbox.filter((item) => item.status === "pending");
    const live = { inbox, handoffs, botId: bot.id };
    return {
      ...bot,
      activity: liveActivity(live),
      pendingApprovalsCount: pending.filter((item) => item.kind === "permission_approval").length,
      pendingQuestionsCount: pending.filter((item) => item.kind === "user_question").length,
      activeThreadsCount: activeThreadIds(live).size,
      unreadCount: pending.length,
      identityDrift,
    } satisfies BotSummary;
  });

  const listSummaries: BotService["Service"]["listSummaries"] = Effect.fn(
    "BotService.listSummaries",
  )(function* (input) {
    const bots = yield* store
      .listBots({ includeArchived: input?.includeArchived === true })
      .pipe(Effect.mapError(serviceError("bots.list")));
    return yield* Effect.forEach(bots, summarize);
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
      yield* store.createBot(bot, initialize).pipe(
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
      return bot;
    }, writes),

    update: Effect.fn("BotService.update")(function* (input, caller) {
      const existing = yield* store
        .getBot(input.id)
        .pipe(Effect.mapError(serviceError("bots.get")));
      if (existing === null) return yield* new BotNotFoundError({ botId: input.id });
      if (caller !== undefined) {
        const creator = yield* requireFactoryCreator(caller);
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
      const rolePrompt = input.rolePrompt ?? existing.rolePrompt;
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
        name: input.name ?? existing.name,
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
      const updated = yield* store
        .updateBot(bot, syncIdentity(bot))
        .pipe(Effect.mapError(serviceError("bots.update")));
      if (!updated) return yield* new BotNotFoundError({ botId: input.id });
      yield* publish;
      return bot;
    }, writes),

    get: Effect.fn("BotService.get")(function* (input) {
      return yield* store.getBot(input.id).pipe(Effect.mapError(serviceError("bots.get")));
    }),

    getSummary: Effect.fn("BotService.getSummary")(function* (input) {
      const bot = yield* store.getBot(input.id).pipe(Effect.mapError(serviceError("bots.get")));
      return bot === null ? null : yield* summarize(bot);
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
  });
});

export const layer = Layer.effect(BotService, make);
