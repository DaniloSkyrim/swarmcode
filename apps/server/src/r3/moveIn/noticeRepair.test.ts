import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import {
  EventId,
  MessageId,
  OrchestrationV2AppThread,
  type OrchestrationV2DomainEvent,
  ThreadId,
  TurnItemId,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";

import * as EventSink from "../../orchestration-v2/EventSink.ts";
import * as EventStore from "../../orchestration-v2/EventStore.ts";
import * as ProjectionStore from "../../orchestration-v2/ProjectionStore.ts";
import * as ProjectStore from "../../orchestration-v2/ProjectStore.ts";
import * as SqlitePersistence from "../../persistence/Sqlite.ts";
import { repairMoveNotices } from "./noticeRepair.ts";
import { MOVED_IN_NOTICE } from "./threadEvents.ts";

const decodeThread = Schema.decodeUnknownSync(Schema.toCodecJson(OrchestrationV2AppThread));

const storeLayer = (dbPath: string) =>
  EventSink.layer.pipe(
    Layer.provideMerge(Layer.mergeAll(EventStore.layer, ProjectionStore.layer, ProjectStore.layer)),
    Layer.provideMerge(SqlitePersistence.layerFromPath(dbPath)),
  );

const threadId = ThreadId.make("bot-main");
const created = DateTime.makeUnsafe("2026-12-01T13:00:00.000Z");
const answered = DateTime.makeUnsafe("2026-12-01T13:24:00.000Z");
const movedAt = DateTime.makeUnsafe("2026-12-03T07:39:50.000Z");

const historyItem = (
  key: string,
  at: DateTime.Utc,
  fields: Record<string, unknown>,
): OrchestrationV2DomainEvent =>
  ({
    id: EventId.make(`seed:${key}`),
    type: "turn-item.updated",
    threadId,
    occurredAt: at,
    payload: {
      id: TurnItemId.make(`${threadId}:moved-item:${key}`),
      threadId,
      runId: null,
      nodeId: null,
      providerThreadId: null,
      providerTurnId: null,
      nativeItemRef: null,
      parentItemId: null,
      ordinal: 0,
      status: "completed",
      title: null,
      startedAt: at,
      completedAt: at,
      updatedAt: at,
      ...fields,
    },
  }) as OrchestrationV2DomainEvent;

/** A notice as earlier moves wrote it: a server-written reply and its turn item. */
const oldNoticeReply = (
  itemId: string,
  text: string,
  at: DateTime.Utc,
): ReadonlyArray<OrchestrationV2DomainEvent> => {
  const messageId = MessageId.make(`${itemId}:message`);
  return [
    {
      id: EventId.make(`seed:${itemId}:message`),
      type: "message.updated",
      threadId,
      occurredAt: at,
      payload: {
        createdBy: "system",
        creationSource: "server",
        id: messageId,
        threadId,
        runId: null,
        nodeId: null,
        role: "assistant",
        text,
        attachments: [],
        streaming: false,
        createdAt: at,
        updatedAt: at,
      },
    },
    historyItem(itemId, at, {
      id: TurnItemId.make(itemId),
      type: "assistant_message",
      messageId,
      text,
      streaming: false,
    }),
  ];
};

/**
 * A thread moved Mac → ROG and then moved in, as earlier code wrote it: run-less history whose
 * "Moved here from" reply moved along under a history item id, then the move-in reply.
 */
const movedInBeforeTheFix: ReadonlyArray<OrchestrationV2DomainEvent> = [
  {
    id: EventId.make("seed:created"),
    type: "thread.created",
    threadId,
    providerInstanceId: "codex" as never,
    occurredAt: created,
    payload: decodeThread({
      createdBy: "user",
      creationSource: "web",
      id: threadId,
      projectId: "repo",
      title: "Bot main",
      providerInstanceId: "codex",
      modelSelection: { instanceId: "codex", model: "gpt-test" },
      runtimeMode: "full-access",
      interactionMode: "default",
      branch: null,
      worktreePath: null,
      linkedPullRequest: null,
      branchPullRequest: null,
      activeProviderThreadId: null,
      lineage: { parentThreadId: null, relationshipToParent: null, rootThreadId: threadId },
      forkedFrom: null,
      createdAt: DateTime.formatIso(created),
      updatedAt: DateTime.formatIso(answered),
      archivedAt: null,
      settledOverride: null,
      settledAt: null,
      pinnedAt: null,
      pinOrderKey: null,
      activeOrderKey: null,
      lastVisitedAt: null,
      deletedAt: null,
      historyOrigin: "v1_import",
    }),
  },
  historyItem("prompt", created, {
    type: "user_message",
    messageId: MessageId.make("prompt"),
    text: "Check the build",
    attachments: [],
    inputIntent: "turn_start",
    createdBy: "user",
    creationSource: "web",
  }),
  historyItem("answer", answered, {
    type: "assistant_message",
    messageId: MessageId.make("answer"),
    text: "The build is green.",
    streaming: false,
  }),
  ...oldNoticeReply(
    `${threadId}:moved-item:3`,
    "Moved here from **MacBook Air**: [Bot main](t3-thread://v2/mac-env/bot-main). Its earlier turns ran there; the next turn starts a fresh session here with this history.",
    answered,
  ),
  historyItem("later-answer", answered, {
    type: "assistant_message",
    messageId: MessageId.make("later-answer"),
    text: "Still green.",
    streaming: false,
  }),
  ...oldNoticeReply(
    `${threadId}:r3-move-in`,
    "Moved in from **R3 Code**. Its earlier turns ran there; the next turn starts a fresh session here with this history.",
    movedAt,
  ),
];

it.layer(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer))("repairMoveNotices", (it) => {
  it.effect("turns old move replies into notices in place, once", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const dir = yield* fs.makeTempDirectoryScoped({ prefix: "r3-notice-repair-" });
      yield* Effect.gen(function* () {
        const sink = yield* EventSink.EventSinkV2;
        const projections = yield* ProjectionStore.ProjectionStoreV2;
        const sql = yield* SqlClient.SqlClient;
        yield* sink.write({ events: movedInBeforeTheFix });
        const shape = projections
          .getThreadRecords(threadId, ["turnItems"])
          .pipe(
            Effect.map(({ turnItems }) =>
              turnItems.map((item) => [
                item.type,
                item.ordinal,
                DateTime.formatIso(item.updatedAt),
                item.type === "system_notice"
                  ? item.message
                  : item.type === "assistant_message"
                    ? item.text
                    : null,
              ]),
            ),
          );
        const before = yield* shape;
        const notice = (row: (typeof before)[number], message: string) => [
          "system_notice",
          row[1],
          row[2],
          message,
        ];

        yield* repairMoveNotices;
        const after = yield* shape;
        assert.deepStrictEqual(after, [
          ...before.slice(0, 2),
          notice(
            before[2]!,
            "Moved here from MacBook Air: Bot main. Its earlier turns ran there; the next turn starts a fresh session here with this history.",
          ),
          before[3]!,
          notice(before[4]!, MOVED_IN_NOTICE),
        ]);

        const events = sql<{ readonly count: number }>`
          SELECT COUNT(*) AS count FROM orchestration_events
        `;
        const written = yield* events;
        assert.isAbove(written[0]!.count, 0);
        yield* repairMoveNotices;
        assert.deepStrictEqual(yield* events, written);
        assert.deepStrictEqual(yield* shape, after);

        // Once stamped in orchestration_v2_projection_metadata, subsequent boots skip the scan immediately.
        const stamp = yield* sql<{
          readonly projection_name: string;
          readonly last_sequence: number;
        }>`
          SELECT projection_name, last_sequence
          FROM orchestration_v2_projection_metadata
          WHERE projection_name = 'r3-move-notices-repaired-v1'
        `;
        assert.lengthOf(stamp, 1);
        assert.equal(stamp[0]!.last_sequence, 2);

        yield* sink.write({
          events: oldNoticeReply(`${threadId}:late-notice`, "Moved to **Later**.", movedAt),
        });
        const countBeforeSkippedRepair = yield* events;
        yield* repairMoveNotices;
        assert.deepStrictEqual(yield* events, countBeforeSkippedRepair);
      }).pipe(Effect.provide(storeLayer(path.join(dir, "statev2.sqlite"))));
    }).pipe(Effect.scoped),
  );
});
