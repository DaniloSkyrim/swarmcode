import {
  BOT_HANDLE_PATTERN,
  type BotHandoff,
  type BotHandoffCreateInput,
  type BotHandoffId,
  type BotId,
  type BotInboxItem,
  BotHandoffId as BotHandoffIdSchema,
  type MessageId,
  type RunId,
  type ThreadId,
} from "@t3tools/contracts";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as PubSub from "effect/PubSub";
import * as Schema from "effect/Schema";
import type * as Scope from "effect/Scope";
import * as Semaphore from "effect/Semaphore";

import * as BotStore from "./BotStore.ts";

const MAX_HANDOFF_DEPTH = 4;

const MENTION_PATTERN = /(^|[^A-Za-z0-9_@])@([a-z0-9][a-z0-9-_]{0,31})(?![a-z0-9-_])/gi;

/** Lowercase bot handles mentioned with `@handle`, deduplicated in first-use order. */
export function extractBotMentions(text: string): ReadonlyArray<string> {
  const seen = new Set<string>();
  const mentions: string[] = [];
  for (const match of text.matchAll(MENTION_PATTERN)) {
    const handle = match[2]?.toLowerCase();
    if (handle === undefined || seen.has(handle)) continue;
    seen.add(handle);
    mentions.push(handle);
  }
  return mentions;
}

export class BotHandoffServiceError extends Schema.TaggedError<
  BotHandoffServiceError,
  { readonly brand: unique symbol }
>()("BotHandoffServiceError", { operation: Schema.String, cause: Schema.Defect() }) {
  override get message(): string {
    return "A bot handoff operation failed.";
  }
}

export class BotHandoffNotFoundError extends Schema.TaggedError<
  BotHandoffNotFoundError,
  { readonly brand: unique symbol }
>()("BotHandoffNotFoundError", { handoffId: Schema.String }) {
  override get message(): string {
    return "That bot handoff no longer exists.";
  }
}

export class BotHandoffTargetError extends Schema.TaggedError<
  BotHandoffTargetError,
  { readonly brand: unique symbol }
>()("BotHandoffTargetError", { target: Schema.String }) {
  override get message(): string {
    return "The handoff target bot could not be found.";
  }
}

export class BotHandoffSelfError extends Schema.TaggedError<
  BotHandoffSelfError,
  { readonly brand: unique symbol }
>()("BotHandoffSelfError", { botId: Schema.String }) {
  override get message(): string {
    return "A bot cannot hand off to itself.";
  }
}

export class BotHandoffCycleError extends Schema.TaggedError<
  BotHandoffCycleError,
  { readonly brand: unique symbol }
>()("BotHandoffCycleError", { fromBotId: Schema.String, toBotId: Schema.String }) {
  override get message(): string {
    return "That handoff would create an active bot handoff cycle.";
  }
}

export class BotHandoffDepthError extends Schema.TaggedError<
  BotHandoffDepthError,
  { readonly brand: unique symbol }
>()("BotHandoffDepthError", { depth: Schema.Number, maxDepth: Schema.Number }) {
  override get message(): string {
    return "That handoff exceeds the maximum bot handoff depth.";
  }
}

export class BotHandoffStatusError extends Schema.TaggedError<
  BotHandoffStatusError,
  { readonly brand: unique symbol }
>()("BotHandoffStatusError", { handoffId: Schema.String, status: Schema.String }) {
  override get message(): string {
    return "That bot handoff can no longer change state.";
  }
}

type HandoffFailure =
  | BotHandoffServiceError
  | BotHandoffNotFoundError
  | BotHandoffTargetError
  | BotHandoffSelfError
  | BotHandoffCycleError
  | BotHandoffDepthError
  | BotHandoffStatusError;

const serviceError = (operation: string) => (cause: unknown) =>
  new BotHandoffServiceError({ operation, cause });

export interface BotHandoffStartCorrelation {
  readonly targetMessageId?: MessageId | null | undefined;
  readonly targetRunId?: RunId | null | undefined;
}

export class BotHandoffService extends Context.Service<
  BotHandoffService,
  {
    readonly create: (input: BotHandoffCreateInput) => Effect.Effect<BotHandoff, HandoffFailure>;
    /** Marks a pending handoff as running in its target thread, optionally correlated to its message/run. */
    readonly start: (
      id: BotHandoffId,
      targetThreadId: ThreadId,
      correlation?: BotHandoffStartCorrelation,
    ) => Effect.Effect<BotHandoff, HandoffFailure>;
    readonly complete: (
      id: BotHandoffId,
      outcome?: {
        readonly summary?: string | null | undefined;
        readonly targetThreadId?: ThreadId | null | undefined;
      },
    ) => Effect.Effect<BotHandoff, HandoffFailure>;
    readonly fail: (
      id: BotHandoffId,
      outcome?: {
        readonly summary?: string | null | undefined;
        readonly targetThreadId?: ThreadId | null | undefined;
      },
    ) => Effect.Effect<BotHandoff, HandoffFailure>;
    readonly cancel: (id: BotHandoffId) => Effect.Effect<BotHandoff, HandoffFailure>;
    /** Finishes a handoff and writes its completion inbox item in one bots.sqlite transaction. */
    readonly finishWithInboxItem: (
      id: BotHandoffId,
      status: "completed" | "failed",
      outcome: {
        readonly summary?: string | null | undefined;
        readonly targetThreadId?: ThreadId | null | undefined;
      },
      buildInboxItem: (handoff: BotHandoff) => BotInboxItem,
    ) => Effect.Effect<
      { readonly handoff: BotHandoff; readonly inboxItemWritten: BotInboxItem | null },
      HandoffFailure
    >;
    /** Scoped coalesced invalidation subscription ordered before an initial summary read. */
    readonly subscribeHandoffSignals: Effect.Effect<PubSub.Subscription<void>, never, Scope.Scope>;
  }
>()("t3/bots/BotHandoffService") {}

const activePathExists = (
  handoffs: ReadonlyArray<BotHandoff>,
  fromBotId: BotId,
  toBotId: BotId,
) => {
  const outgoing = new Map<BotId, Array<BotId>>();
  for (const handoff of handoffs) {
    outgoing.set(handoff.fromBotId, [...(outgoing.get(handoff.fromBotId) ?? []), handoff.toBotId]);
  }
  const visited = new Set<BotId>();
  const pending = [fromBotId];
  while (pending.length > 0) {
    const current = pending.pop()!;
    if (current === toBotId) return true;
    if (visited.has(current)) continue;
    visited.add(current);
    pending.push(...(outgoing.get(current) ?? []));
  }
  return false;
};

const make = Effect.gen(function* () {
  const store = yield* BotStore.BotStore;
  const random = yield* SecureRandom.SecureRandom;
  const handoffLock = yield* Semaphore.make(1);
  const handoffSignals = yield* PubSub.sliding<void>(1);
  const nowIso = Effect.map(DateTime.now, DateTime.formatIso);

  const publish = PubSub.publish(handoffSignals, undefined);

  const requireHandoff = Effect.fnUntraced(function* (id: BotHandoffId) {
    const handoff = yield* store.getHandoff(id).pipe(Effect.mapError(serviceError("handoffs.get")));
    if (handoff === null) return yield* new BotHandoffNotFoundError({ handoffId: id });
    return handoff;
  });

  const updateHandoff = Effect.fnUntraced(function* (handoff: BotHandoff) {
    const updated = yield* store
      .updateHandoff(handoff)
      .pipe(Effect.mapError(serviceError("handoffs.update")));
    if (!updated) return yield* new BotHandoffNotFoundError({ handoffId: handoff.id });
    yield* publish;
    return handoff;
  });

  const buildFinishedHandoff = Effect.fnUntraced(function* (
    current: BotHandoff,
    status: "completed" | "failed" | "cancelled",
    outcome:
      | {
          readonly summary?: string | null | undefined;
          readonly targetThreadId?: ThreadId | null | undefined;
        }
      | undefined,
  ) {
    if (current.status !== "pending" && current.status !== "working") {
      return yield* new BotHandoffStatusError({ handoffId: current.id, status: current.status });
    }
    const at = yield* nowIso;
    return {
      ...current,
      status,
      summary: outcome?.summary === undefined ? current.summary : outcome.summary,
      targetThreadId:
        outcome?.targetThreadId === undefined ? current.targetThreadId : outcome.targetThreadId,
      updatedAt: at,
      completedAt: at,
    } satisfies BotHandoff;
  });

  const finish = Effect.fnUntraced(function* (
    id: BotHandoffId,
    status: "completed" | "failed" | "cancelled",
    outcome:
      | {
          readonly summary?: string | null | undefined;
          readonly targetThreadId?: ThreadId | null | undefined;
        }
      | undefined,
  ) {
    const current = yield* requireHandoff(id);
    if (current.status === status) return current;
    const next = yield* buildFinishedHandoff(current, status, outcome);
    return yield* updateHandoff(next);
  }, handoffLock.withPermits(1));

  return BotHandoffService.of({
    create: Effect.fn("BotHandoffService.create")(function* (input) {
      return yield* handoffLock.withPermits(1)(
        Effect.gen(function* () {
          const fromBot = yield* store
            .getBot(input.fromBotId)
            .pipe(Effect.mapError(serviceError("handoffs.getFromBot")));
          if (fromBot === null || fromBot.archivedAt !== null) {
            return yield* new BotHandoffTargetError({ target: input.fromBotId });
          }
          const toHandle = input.toHandle?.toLowerCase();
          const toBot =
            input.toBotId !== undefined
              ? yield* store
                  .getBot(input.toBotId)
                  .pipe(Effect.mapError(serviceError("handoffs.getToBot")))
              : toHandle !== undefined && BOT_HANDLE_PATTERN.test(toHandle)
                ? yield* store
                    .getBotByHandle(toHandle)
                    .pipe(Effect.mapError(serviceError("handoffs.getToBot")))
                : null;
          if (toBot === null || toBot.archivedAt !== null) {
            return yield* new BotHandoffTargetError({
              target: input.toBotId ?? input.toHandle ?? "unspecified",
            });
          }
          if (toBot.id === input.fromBotId) {
            return yield* new BotHandoffSelfError({ botId: input.fromBotId });
          }
          const active = yield* store.listActiveHandoffs.pipe(
            Effect.mapError(serviceError("handoffs.listActive")),
          );
          if (activePathExists(active, toBot.id, input.fromBotId)) {
            return yield* new BotHandoffCycleError({
              fromBotId: input.fromBotId,
              toBotId: toBot.id,
            });
          }
          const depth = active
            .filter(
              (handoff) =>
                handoff.toBotId === input.fromBotId &&
                handoff.targetThreadId === input.sourceThreadId,
            )
            .reduce((maximum, handoff) => Math.max(maximum, handoff.depth + 1), 0);
          if (depth > MAX_HANDOFF_DEPTH) {
            return yield* new BotHandoffDepthError({ depth, maxDepth: MAX_HANDOFF_DEPTH });
          }
          const uuid = yield* random
            .uuidV4()
            .pipe(Effect.mapError(serviceError("handoffs.createId")));
          const at = yield* nowIso;
          const handoff: BotHandoff = {
            id: BotHandoffIdSchema.make(uuid),
            fromBotId: input.fromBotId,
            toBotId: toBot.id,
            sourceThreadId: input.sourceThreadId,
            targetThreadId: input.targetThreadId ?? null,
            prompt: input.prompt,
            summary: input.summary ?? null,
            status: "pending",
            depth,
            createdAt: at,
            updatedAt: at,
            completedAt: null,
          };
          yield* store
            .createHandoff(handoff)
            .pipe(Effect.mapError(serviceError("handoffs.create")));
          yield* publish;
          return handoff;
        }),
      );
    }),

    start: Effect.fn("BotHandoffService.start")(function* (id, targetThreadId, correlation) {
      const current = yield* requireHandoff(id);
      const nextMessageId =
        correlation?.targetMessageId === undefined
          ? current.targetMessageId
          : correlation.targetMessageId;
      const nextRunId =
        correlation?.targetRunId === undefined ? current.targetRunId : correlation.targetRunId;
      if (current.status === "working" && current.targetThreadId === targetThreadId) {
        if (nextMessageId === current.targetMessageId && nextRunId === current.targetRunId) {
          return current;
        }
        return yield* updateHandoff({
          ...current,
          ...(nextMessageId === undefined ? {} : { targetMessageId: nextMessageId }),
          ...(nextRunId === undefined ? {} : { targetRunId: nextRunId }),
          updatedAt: yield* nowIso,
        });
      }
      if (current.status !== "pending") {
        return yield* new BotHandoffStatusError({ handoffId: id, status: current.status });
      }
      return yield* updateHandoff({
        ...current,
        status: "working",
        targetThreadId,
        ...(nextMessageId === undefined ? {} : { targetMessageId: nextMessageId }),
        ...(nextRunId === undefined ? {} : { targetRunId: nextRunId }),
        updatedAt: yield* nowIso,
      });
    }, handoffLock.withPermits(1)),

    complete: Effect.fn("BotHandoffService.complete")(function* (id, outcome) {
      return yield* finish(id, "completed", outcome);
    }),

    fail: Effect.fn("BotHandoffService.fail")(function* (id, outcome) {
      return yield* finish(id, "failed", outcome);
    }),

    cancel: Effect.fn("BotHandoffService.cancel")(function* (id) {
      return yield* finish(id, "cancelled", undefined);
    }),

    finishWithInboxItem: Effect.fn("BotHandoffService.finishWithInboxItem")(function* (
      id,
      status,
      outcome,
      buildInboxItem,
    ) {
      const current = yield* requireHandoff(id);
      if (current.status === status) {
        const inboxItemWritten = yield* store
          .upsertInboxItemIfChanged(buildInboxItem(current))
          .pipe(Effect.mapError(serviceError("handoffs.finishInbox")));
        return { handoff: current, inboxItemWritten };
      }
      const next = yield* buildFinishedHandoff(current, status, outcome);
      const result = yield* store
        .updateHandoffWithInboxItem(next, buildInboxItem(next))
        .pipe(Effect.mapError(serviceError("handoffs.finishWithInboxItem")));
      if (!result.updated) return yield* new BotHandoffNotFoundError({ handoffId: id });
      yield* publish;
      return { handoff: next, inboxItemWritten: result.inboxItem };
    }, handoffLock.withPermits(1)),

    subscribeHandoffSignals: PubSub.subscribe(handoffSignals),
  });
});

export const layer = Layer.effect(BotHandoffService, make);
