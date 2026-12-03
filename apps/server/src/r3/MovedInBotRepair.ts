import {
  CommandId,
  EventId,
  type OrchestrationV2AppThread,
  type RuntimeMode,
  ThreadId,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as SqlClient from "effect/sql/SqlClient";

import * as BotStore from "../bots/BotStore.ts";
import * as ServerConfig from "../config.ts";
import * as EventSink from "../orchestration-v2/EventSink.ts";
import * as ProjectionStore from "../orchestration-v2/ProjectionStore.ts";
import * as ThreadCommandExecutor from "../orchestration-v2/ThreadCommandExecutor.ts";
import * as ThreadManagement from "../orchestration-v2/ThreadManagementService.ts";
import { readMoveInRecord } from "./autoMoveIn/record.ts";
import { moveInError, readRows } from "./moveIn/source.ts";

/**
 * Fixes what earlier move-ins did to bots' threads, from the R3 install they came from (read-only):
 * threads R3 tagged with a bot go under its main chat, and a main chat the move-in left in another
 * mode takes its bot's unless the user chose it. Reruns only when more threads have moved in.
 */
export const repairMovedInBotThreads = Effect.fn("R3MovedInBotRepair.run")(function* () {
  const config = yield* ServerConfig.ServerConfig;
  const record = Option.getOrNull(yield* readMoveInRecord(config.stateDir));
  if (record === null || record.status !== "done") return;
  const store = yield* BotStore.BotStore;
  const movedThreads = yield* store.listMoveInItems(record.sourceEnvironmentId, "thread");
  if (movedThreads.size === 0) return;
  const step = `r3:moved-in-bot-repair:${record.sourceEnvironmentId}:${movedThreads.size}`;
  if (yield* store.isStepDone(step)) return;

  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const sourceDb = path.join(record.sourceDir, "statev2.sqlite");
  if (yield* fs.exists(sourceDb).pipe(Effect.orElseSucceed(() => false))) {
    const read = (sql: string) =>
      Effect.try({
        try: () => readRows(sourceDb, sql),
        catch: moveInError(`Could not read ${sourceDb}.`),
      });
    const tags = (yield* read(`
      SELECT thread_id, json_extract(payload_json, '$.managedByBotId') AS bot_id
      FROM orchestration_v2_projection_threads
      WHERE json_extract(payload_json, '$.managedByBotId') IS NOT NULL
    `)).map((row) => ({ threadId: String(row.thread_id), botId: String(row.bot_id) }));
    const sourceModeChanged = new Set(
      (yield* read(`
        SELECT DISTINCT stream_id AS thread_id FROM orchestration_events
        WHERE aggregate_kind = 'thread' AND event_type = 'thread.runtime-mode-updated'
      `)).map((row) => String(row.thread_id)),
    );
    const botIds = yield* store.listMoveInItems(record.sourceEnvironmentId, "bot");
    const bots = yield* store.listBots({ includeArchived: true });
    const mainThreadIds = new Set<string | null>(bots.map(({ mainThreadId }) => mainThreadId));
    const owned = tags.flatMap((tag) => {
      const threadId = movedThreads.get(tag.threadId);
      const bot = bots.find(({ id }) => id === (botIds.get(tag.botId) ?? tag.botId));
      return threadId === undefined || mainThreadIds.has(threadId) || bot?.mainThreadId == null
        ? []
        : [{ threadId: ThreadId.make(threadId), mainThreadId: bot.mainThreadId }];
    });
    yield* nestUnderMainChats(owned);

    const sourceIds = new Map([...movedThreads].map(([source, target]) => [target, source]));
    yield* matchMainChatModes(
      bots.flatMap(({ mainThreadId, defaultRuntimeMode: mode }) => {
        const source = mainThreadId === null ? undefined : sourceIds.get(mainThreadId);
        return mainThreadId === null ||
          mode == null ||
          source === undefined ||
          sourceModeChanged.has(source)
          ? []
          : [{ mainThreadId, mode }];
      }),
    );
  }
  yield* store.markStepDone(step);
});

const nestUnderMainChats = Effect.fn("R3MovedInBotRepair.nest")(function* (
  owned: ReadonlyArray<{ readonly threadId: ThreadId; readonly mainThreadId: ThreadId }>,
) {
  const projections = yield* ProjectionStore.ProjectionStoreV2;
  const sink = yield* EventSink.EventSinkV2;
  const commands = yield* ThreadCommandExecutor.ThreadCommandExecutor;
  const sql = yield* SqlClient.SqlClient;
  const now = yield* DateTime.now;
  const write = (thread: OrchestrationV2AppThread, lineage: OrchestrationV2AppThread["lineage"]) =>
    commands.withLock(
      thread.id,
      sink.write({
        events: [
          {
            id: EventId.make(`r3-moved-in-bot-repair:${thread.id}:${lineage.rootThreadId}`),
            type: "thread.metadata-updated",
            threadId: thread.id,
            occurredAt: now,
            payload: { ...thread, lineage },
          },
        ],
      }),
    );
  for (const { threadId, mainThreadId } of owned) {
    const [thread, main] = [
      yield* projections.findThread(threadId),
      yield* projections.findThread(mainThreadId),
    ];
    if (thread === null || main === null || thread.deletedAt !== null || main.deletedAt !== null) {
      continue;
    }
    const rootThreadId = main.lineage.rootThreadId;
    if (thread.lineage.parentThreadId === null) {
      yield* write(thread, {
        parentThreadId: main.id,
        relationshipToParent: "subagent",
        rootThreadId,
      });
    } else if (thread.lineage.parentThreadId !== main.id) {
      continue;
    }
    // Its own delegated threads still name it as their root.
    const subtree = yield* sql<{ readonly thread_id: string }>`
      SELECT thread_id FROM orchestration_v2_projection_threads
      WHERE json_extract(payload_json, '$.lineage.rootThreadId') = ${thread.id}
        AND thread_id <> ${thread.id}
    `;
    for (const { thread_id } of subtree) {
      const child = yield* projections.findThread(ThreadId.make(thread_id));
      if (child !== null) yield* write(child, { ...child.lineage, rootThreadId });
    }
  }
});

const matchMainChatModes = Effect.fn("R3MovedInBotRepair.modes")(function* (
  mainChats: ReadonlyArray<{ readonly mainThreadId: ThreadId; readonly mode: RuntimeMode }>,
) {
  const threads = yield* ThreadManagement.ThreadManagementService;
  const sql = yield* SqlClient.SqlClient;
  for (const { mainThreadId, mode } of mainChats) {
    const main = yield* threads.getThreadShell(mainThreadId);
    if (main === null || main.deletedAt !== null || main.runtimeMode === mode) continue;
    const changedHere = yield* sql`
      SELECT 1 FROM orchestration_events
      WHERE aggregate_kind = 'thread' AND stream_id = ${mainThreadId}
        AND event_type = 'thread.runtime-mode-updated'
      LIMIT 1
    `;
    if (changedHere.length > 0) continue;
    yield* threads.dispatch({
      type: "thread.runtime-mode.set",
      commandId: CommandId.make(`r3-moved-in-mode:${mainThreadId}:${mode}`),
      threadId: mainThreadId,
      runtimeMode: mode,
    });
  }
});
