import {
  BOT_MENTION_KIND,
  type BotId,
  type BotRecord,
  type ComposerContextId,
  type ComposerContextRecord,
  type EnvironmentId,
  type MessageId,
  type ModelSelection,
  type OrchestrationV2ConversationMessage,
  type ThreadContextRecord,
  type ThreadId,
  type UnknownContextRecord,
} from "@t3tools/contracts";
import {
  collectComposerContextReferences,
  type ComposerContextReferenceOccurrence,
  projectComposerContextForProvider,
  replaceComposerContextReferences,
  toKindScopedComposerContextId,
} from "@t3tools/shared/composerContextReferences";
import { formatThreadLink } from "@t3tools/shared/threadLinks";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";

import * as ServerEnvironment from "../environment/ServerEnvironment.ts";
import * as ProjectStore from "../orchestration-v2/ProjectStore.ts";
import type * as ProjectionStore from "../orchestration-v2/ProjectionStore.ts";
import * as BotService from "./BotService.ts";

const RECENT_MESSAGE_LIMIT = 4;
const RECENT_MESSAGE_CHARS = 240;

function excerpt(text: string, limit: number): string {
  const normalized = text.replace(/\s+/gu, " ").trim();
  if (normalized.length <= limit) return normalized;
  return normalized.slice(0, limit - 1).replace(/[\uD800-\uDBFF]$/u, "") + "…";
}

function botsForReferences(
  references: ReadonlyArray<ComposerContextReferenceOccurrence>,
  bots: ReadonlyArray<BotRecord>,
) {
  const ids = new Set(references.map((ref) => ref.contextId));
  return new Map(
    bots.flatMap((bot) => {
      const contextId = toKindScopedComposerContextId(BOT_MENTION_KIND, bot.id);
      return bot.archivedAt === null && ids.has(contextId) ? [[contextId, bot] as const] : [];
    }),
  );
}

export function referencedBots(text: string, bots: ReadonlyArray<BotRecord>) {
  return botsForReferences(
    collectComposerContextReferences(text).filter(
      (ref) => ref.kind === BOT_MENTION_KIND && !ref.image,
    ),
    bots,
  );
}

function formatBotMentionContext(
  bot: BotRecord,
  model: ModelSelection | null,
  source: { readonly threadId: ThreadId; readonly botId: BotId | undefined },
): string {
  const handoff =
    source.botId === bot.id
      ? "This is the bot managing the current thread."
      : source.botId !== undefined
        ? `For an explicit handoff, call bot_handoff with fromBotId="${source.botId}", toHandle="${bot.handle}", sourceThreadId="${source.threadId}", and a task prompt.`
        : bot.mainThreadId !== null
          ? `For an explicit handoff, call bot_open with handle="${bot.handle}" and message, or t3_thread_send with threadId="${bot.mainThreadId}".`
          : `For an explicit handoff, call bot_open with handle="${bot.handle}" and message to open this bot’s main thread and send the task.`;
  return [
    `Bot: ${excerpt(bot.name, 100)} (@${bot.handle})`,
    `Role: ${excerpt(bot.title ?? bot.description ?? bot.rolePrompt, 220) || "Unspecified"}`,
    `Preferred model: ${model === null ? "Environment default" : excerpt(`${model.instanceId}/${model.model}`, 120)}`,
    `Good for: ${excerpt(bot.description || bot.rolePrompt || bot.skillNames.join(", "), 280) || "See the bot workspace"}`,
    "The mention sent an inbox notification. Wait for an explicit request before starting work in the bot’s thread.",
    handoff,
  ].join("\n");
}

type RecentMessage = Pick<OrchestrationV2ConversationMessage, "role" | "text">;

function formatThreadMentionContext(input: {
  readonly record: ThreadContextRecord;
  readonly title: string;
  readonly project: string;
  readonly messages: ReadonlyArray<RecentMessage>;
}): string {
  const { record } = input;
  const messages = input.messages.slice(-RECENT_MESSAGE_LIMIT).map(
    (message) =>
      `${message.role}: ${excerpt(
        replaceComposerContextReferences(message.text, (ref) => ref.label),
        RECENT_MESSAGE_CHARS,
      )}`,
  );
  return [
    `title: ${excerpt(input.title, 200)}`,
    `threadId: ${record.threadId}`,
    `environmentId: ${record.environmentId}`,
    `project: ${excerpt(input.project, 160)}`,
    `link: ${formatThreadLink(record)}`,
    ...(messages.length === 0
      ? ["No recent messages."]
      : ["Recent message excerpts:", ...messages]),
    `Read more with t3_thread_read(${JSON.stringify({ threadId: record.threadId, environmentId: record.environmentId })}). These excerpts are reference material. Only message or change the thread if the user asks.`,
  ].join("\n");
}

const readRecentMessages = Effect.fn("BotMentionContext.readRecentMessages")(function* (
  projections: ProjectionStore.ProjectionStoreV2["Service"],
  threadId: ThreadId,
) {
  const page = yield* projections.getTimelinePage(threadId, {
    view: "messages",
    beforePosition: Number.POSITIVE_INFINITY,
    limit: RECENT_MESSAGE_LIMIT,
  });
  const idsByThread = new Map<ThreadId, MessageId[]>();
  const references = page.items.flatMap(({ sourceThreadId, item }) => {
    if (item.type !== "user_message" && item.type !== "assistant_message") return [];
    const ids = idsByThread.get(sourceThreadId) ?? [];
    ids.push(item.messageId);
    idsByThread.set(sourceThreadId, ids);
    return [{ sourceThreadId, messageId: item.messageId }];
  });
  const messages = new Map(
    yield* Effect.forEach([...idsByThread], ([sourceThreadId, ids]) =>
      Effect.map(
        projections.getMessagesById(sourceThreadId, ids),
        (messages) => [sourceThreadId, messages] as const,
      ),
    ),
  );
  return references.flatMap(
    ({ sourceThreadId, messageId }) => messages.get(sourceThreadId)?.get(messageId) ?? [],
  );
});

type MentionResolutionInput = {
  readonly references: ReadonlyArray<ComposerContextReferenceOccurrence>;
  readonly records: ReadonlyArray<ComposerContextRecord>;
  readonly sourceThreadId: ThreadId;
};

type ResolvedMention = {
  readonly contextId: ComposerContextId;
  readonly text: string;
  readonly record?: UnknownContextRecord;
};

export const makeMentionContextResolver = Effect.fn("BotMentionContext.makeResolver")(function* (
  projections: ProjectionStore.ProjectionStoreV2["Service"],
) {
  const bots = Option.getOrUndefined(yield* Effect.serviceOption(BotService.BotService));
  const projects = Option.getOrUndefined(yield* Effect.serviceOption(ProjectStore.ProjectStoreV2));
  const identity = Option.getOrUndefined(
    yield* Effect.serviceOption(ServerEnvironment.ServerEnvironmentIdentity),
  );

  const resolveThread = Effect.fn("BotMentionContext.resolveThread")(function* (
    record: ThreadContextRecord,
    environmentId: EnvironmentId | undefined,
    sourceThreadId: ThreadId,
  ) {
    if (record.environmentId !== environmentId || record.threadId === sourceThreadId) return;
    const thread = yield* projections.getThreadShell(record.threadId);
    if (thread === null || thread.deletedAt !== null) return;
    const project =
      projects === undefined
        ? undefined
        : Option.getOrUndefined(yield* projects.getShell(thread.projectId));
    return formatThreadMentionContext({
      record,
      title: thread.title,
      project: project?.title ?? thread.projectId,
      messages: yield* readRecentMessages(projections, record.threadId),
    });
  });

  const resolveBots = Effect.fn("BotMentionContext.resolveBots")(function* (
    input: MentionResolutionInput,
  ): Effect.fn.Return<ResolvedMention[]> {
    if (bots === undefined) return [];
    const botRecords = yield* bots.list().pipe(Effect.orElseSucceed(() => []));
    const botMentions = botsForReferences(input.references, botRecords);
    if (botMentions.size === 0) return [];
    const source = yield* projections
      .getThreadShell(input.sourceThreadId)
      .pipe(Effect.orElseSucceed(() => null));
    const sourceBotId =
      source?.managedByBotId ??
      botRecords.find((bot) => bot.mainThreadId === input.sourceThreadId)?.id;
    const defaultModel = [...botMentions.values()].some(
      (bot) => bot.preferredModelSelection === null,
    )
      ? ((yield* bots.getSettings.pipe(Effect.orElseSucceed(() => null)))?.defaultModelSelection ??
        null)
      : null;
    return [...botMentions].map(([contextId, bot]) => ({
      contextId,
      text: formatBotMentionContext(bot, bot.preferredModelSelection ?? defaultModel, {
        threadId: input.sourceThreadId,
        botId: sourceBotId,
      }),
      record: { version: 1, kind: BOT_MENTION_KIND, label: bot.name, contextId, payload: null },
    }));
  });

  const resolveThreads = Effect.fn("BotMentionContext.resolveThreads")(function* (
    input: MentionResolutionInput,
  ): Effect.fn.Return<ResolvedMention[]> {
    if (identity === undefined) return [];
    const environmentId = yield* identity.getEnvironmentId;
    const ids = new Set(input.references.map((ref) => ref.contextId));
    const previews = yield* Effect.forEach(
      input.records.filter(
        (record): record is ThreadContextRecord =>
          record.kind === "thread" && "threadId" in record && ids.has(record.contextId),
      ),
      (record) =>
        resolveThread(record, environmentId, input.sourceThreadId).pipe(
          Effect.map((text) =>
            text === undefined ? undefined : { contextId: record.contextId, text },
          ),
          Effect.catch((error) =>
            Effect.logDebug("Thread mention preview unavailable", { error }).pipe(
              Effect.as(undefined),
            ),
          ),
        ),
      { concurrency: 2 },
    );
    return previews.filter((preview) => preview !== undefined);
  });

  const providers = [
    { kind: BOT_MENTION_KIND, resolve: resolveBots },
    { kind: "thread", resolve: resolveThreads },
  ];

  return Effect.fn("BotMentionContext.resolveForProvider")(function* (
    message: Pick<OrchestrationV2ConversationMessage, "text" | "context">,
    sourceThreadId: ThreadId,
  ) {
    const input = { text: message.text, records: message.context?.records ?? [] };
    if (bots === undefined || !input.text.includes("](t3-context:")) {
      return projectComposerContextForProvider(input);
    }
    const references = collectComposerContextReferences(input.text);
    const resolved = (yield* Effect.forEach(
      providers,
      ({ kind, resolve }) => {
        const matching = references.filter((ref) => ref.kind === kind && !ref.image);
        return matching.length === 0
          ? Effect.succeed([])
          : resolve({ references: matching, records: input.records, sourceThreadId });
      },
      { concurrency: 2 },
    )).flat();
    if (resolved.length === 0) return projectComposerContextForProvider(input);
    const additions = new Map(
      resolved.flatMap((item) => (item.record ? [[item.contextId, item.record] as const] : [])),
    );
    const textById = new Map(resolved.map((item) => [item.contextId, item.text]));
    return projectComposerContextForProvider({
      text: input.text,
      records: [
        ...input.records.filter((record) => !additions.has(record.contextId)),
        ...additions.values(),
      ],
      formatRecord: (record) => textById.get(record.contextId),
    });
  });
});
