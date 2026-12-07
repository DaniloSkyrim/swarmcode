import type { BotId, ThreadId } from "@t3tools/contracts";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";

import * as AgyDatabase from "./AgyDatabase.ts";

export interface AgyBotThreadBinding {
  readonly threadId: ThreadId;
  readonly botId: BotId | null;
  readonly swarmId: string;
  readonly memberName: string;
  readonly readOnly: boolean;
  readonly createdAt: string;
}

export const SWARM_LINEAGE_MAX_DEPTH = 32;

export interface SwarmThreadLineageNode {
  readonly id: ThreadId;
  readonly lineage?:
    | {
        readonly parentThreadId?: ThreadId | null | undefined;
        readonly relationshipToParent?: string | null | undefined;
        readonly swarmMember?: boolean | undefined;
      }
    | null
    | undefined;
}

/**
 * Walks `startThread` and its ancestors along `relationshipToParent === "subagent"`,
 * bounded by `SWARM_LINEAGE_MAX_DEPTH` with a visited-set cycle guard.
 */
export const collectSubagentLineage = Effect.fn("AgyBotThreadRegistry.collectSubagentLineage")(
  function* <E, R>(
    startThread: SwarmThreadLineageNode,
    getThreadShell: (id: ThreadId) => Effect.Effect<SwarmThreadLineageNode | null, E, R>,
  ): Effect.fn.Return<ReadonlyArray<SwarmThreadLineageNode>, E, R> {
    const chain: SwarmThreadLineageNode[] = [];
    const visited = new Set<ThreadId>();
    let current: SwarmThreadLineageNode | null = startThread;
    for (let depth = 0; current !== null && depth < SWARM_LINEAGE_MAX_DEPTH; depth += 1) {
      if (visited.has(current.id)) break;
      visited.add(current.id);
      chain.push(current);
      const parentId: ThreadId | null =
        current.lineage?.relationshipToParent === "subagent"
          ? (current.lineage.parentThreadId ?? null)
          : null;
      if (parentId === null || visited.has(parentId)) break;
      current = yield* getThreadShell(parentId);
    }
    return chain;
  },
);

export interface AgyBotThreadRegisterInput {
  readonly threadId: ThreadId;
  readonly botId?: BotId | null | undefined;
  readonly swarmId: string;
  readonly memberName: string;
  readonly readOnly: boolean;
  readonly createdAt?: string | undefined;
}

export class AgyBotThreadRegistryError extends Schema.TaggedError<
  AgyBotThreadRegistryError,
  { readonly brand: unique symbol }
>()("AgyBotThreadRegistryError", {
  operation: Schema.String,
  threadId: Schema.optional(Schema.String),
  swarmId: Schema.optional(Schema.String),
  botId: Schema.optional(Schema.String),
  cause: Schema.Defect(),
}) {
  override get message(): string {
    return "Failed to access swarm bot thread registry.";
  }
}

interface SwarmBotThreadRow {
  readonly thread_id: string;
  readonly bot_id: string | null;
  readonly swarm_id: string;
  readonly member_name: string;
  readonly read_only: number;
  readonly created_at: string;
}

function rowToBinding(row: SwarmBotThreadRow): AgyBotThreadBinding {
  return {
    threadId: row.thread_id as ThreadId,
    botId: row.bot_id === null ? null : (row.bot_id as BotId),
    swarmId: row.swarm_id,
    memberName: row.member_name,
    readOnly: Number(row.read_only) !== 0,
    createdAt: row.created_at,
  };
}

/**
 * Tier-1 `AgyDatabase`-only registry mapping swarm threads to optional `BotId` + `readOnly` policy
 * so lower-tier runtime services avoid circular DI with `AgySwarm` or `OrchestratorV2`.
 */
export class AgyBotThreadRegistry extends Context.Service<
  AgyBotThreadRegistry,
  {
    readonly register: (
      input: AgyBotThreadRegisterInput,
    ) => Effect.Effect<AgyBotThreadBinding, AgyBotThreadRegistryError>;
    readonly getBinding: (
      threadId: ThreadId,
    ) => Effect.Effect<AgyBotThreadBinding | null, AgyBotThreadRegistryError>;
    readonly isReadOnly: (threadId: ThreadId) => Effect.Effect<boolean, AgyBotThreadRegistryError>;
    readonly listBySwarm: (
      swarmId: string,
    ) => Effect.Effect<ReadonlyArray<AgyBotThreadBinding>, AgyBotThreadRegistryError>;
    readonly listByBot: (
      botId: BotId,
    ) => Effect.Effect<ReadonlyArray<AgyBotThreadBinding>, AgyBotThreadRegistryError>;
    readonly listActiveSwarmIdsForBot: (
      botId: BotId,
    ) => Effect.Effect<ReadonlyArray<string>, AgyBotThreadRegistryError>;
    readonly setReadOnly: (
      threadId: ThreadId,
      readOnly: boolean,
    ) => Effect.Effect<boolean, AgyBotThreadRegistryError>;
    readonly unregister: (threadId: ThreadId) => Effect.Effect<boolean, AgyBotThreadRegistryError>;
    readonly unregisterBySwarm: (
      swarmId: string,
    ) => Effect.Effect<number, AgyBotThreadRegistryError>;
  }
>()("t3/agy/AgyBotThreadRegistry") {}

const make = Effect.gen(function* () {
  const db = yield* AgyDatabase.AgyDatabase;

  const register = Effect.fn("AgyBotThreadRegistry.register")(function* (
    input: AgyBotThreadRegisterInput,
  ) {
    const swarmId = input.swarmId.trim();
    const memberName = input.memberName.trim();
    if (swarmId.length === 0 || memberName.length === 0) {
      return yield* new AgyBotThreadRegistryError({
        operation: "register",
        threadId: input.threadId,
        swarmId: input.swarmId,
        ...(input.botId !== undefined && input.botId !== null ? { botId: input.botId } : {}),
        cause: new Error("swarmId and memberName must be non-empty strings."),
      });
    }

    const createdAt = input.createdAt ?? DateTime.formatIso(yield* DateTime.now);
    const readOnlyInt = input.readOnly ? 1 : 0;

    return yield* db
      .withTransaction(
        Effect.gen(function* () {
          if (input.botId === undefined) {
            yield* db.sql`
              INSERT INTO agy_swarm_bot_threads (
                thread_id, bot_id, swarm_id, member_name, read_only, created_at
              ) VALUES (
                ${input.threadId},
                NULL,
                ${swarmId},
                ${memberName},
                ${readOnlyInt},
                ${createdAt}
              )
              ON CONFLICT(thread_id) DO UPDATE SET
                swarm_id = excluded.swarm_id,
                member_name = excluded.member_name,
                read_only = excluded.read_only
            `;
          } else {
            yield* db.sql`
              INSERT INTO agy_swarm_bot_threads (
                thread_id, bot_id, swarm_id, member_name, read_only, created_at
              ) VALUES (
                ${input.threadId},
                ${input.botId},
                ${swarmId},
                ${memberName},
                ${readOnlyInt},
                ${createdAt}
              )
              ON CONFLICT(thread_id) DO UPDATE SET
                bot_id = excluded.bot_id,
                swarm_id = excluded.swarm_id,
                member_name = excluded.member_name,
                read_only = excluded.read_only
            `;
          }

          const rows = yield* db.sql<SwarmBotThreadRow>`
            SELECT thread_id, bot_id, swarm_id, member_name, read_only, created_at
            FROM agy_swarm_bot_threads
            WHERE thread_id = ${input.threadId}
            LIMIT 1
          `;
          const row = rows[0];
          if (row === undefined) {
            return {
              threadId: input.threadId,
              botId: input.botId ?? null,
              swarmId,
              memberName,
              readOnly: input.readOnly,
              createdAt,
            } satisfies AgyBotThreadBinding;
          }
          return rowToBinding(row);
        }),
      )
      .pipe(
        Effect.mapError(
          (cause) =>
            new AgyBotThreadRegistryError({
              operation: "register",
              threadId: input.threadId,
              swarmId,
              ...(input.botId !== undefined && input.botId !== null ? { botId: input.botId } : {}),
              cause,
            }),
        ),
      );
  });

  const getBinding = Effect.fn("AgyBotThreadRegistry.getBinding")(function* (threadId: ThreadId) {
    const rows = yield* db.sql<SwarmBotThreadRow>`
      SELECT thread_id, bot_id, swarm_id, member_name, read_only, created_at
      FROM agy_swarm_bot_threads
      WHERE thread_id = ${threadId}
      LIMIT 1
    `.pipe(
      Effect.mapError(
        (cause) =>
          new AgyBotThreadRegistryError({
            operation: "getBinding",
            threadId,
            cause,
          }),
      ),
    );
    const row = rows[0];
    return row === undefined ? null : rowToBinding(row);
  });

  const isReadOnly = Effect.fn("AgyBotThreadRegistry.isReadOnly")(function* (threadId: ThreadId) {
    const binding = yield* getBinding(threadId);
    return binding?.readOnly ?? false;
  });

  const listBySwarm = Effect.fn("AgyBotThreadRegistry.listBySwarm")(function* (swarmId: string) {
    const rows = yield* db.sql<SwarmBotThreadRow>`
      SELECT thread_id, bot_id, swarm_id, member_name, read_only, created_at
      FROM agy_swarm_bot_threads
      WHERE swarm_id = ${swarmId}
      ORDER BY created_at ASC, thread_id ASC
    `.pipe(
      Effect.mapError(
        (cause) =>
          new AgyBotThreadRegistryError({
            operation: "listBySwarm",
            swarmId,
            cause,
          }),
      ),
    );
    return rows.map(rowToBinding);
  });

  const listByBot = Effect.fn("AgyBotThreadRegistry.listByBot")(function* (botId: BotId) {
    const rows = yield* db.sql<SwarmBotThreadRow>`
      SELECT thread_id, bot_id, swarm_id, member_name, read_only, created_at
      FROM agy_swarm_bot_threads
      WHERE bot_id = ${botId}
      ORDER BY created_at ASC, thread_id ASC
    `.pipe(
      Effect.mapError(
        (cause) =>
          new AgyBotThreadRegistryError({
            operation: "listByBot",
            botId,
            cause,
          }),
      ),
    );
    return rows.map(rowToBinding);
  });

  const listActiveSwarmIdsForBot = Effect.fn("AgyBotThreadRegistry.listActiveSwarmIdsForBot")(
    function* (botId: BotId) {
      const rows = yield* db.sql<{ readonly swarm_id: string }>`
        SELECT DISTINCT swarm_id
        FROM agy_swarm_bot_threads
        WHERE bot_id = ${botId}
        ORDER BY swarm_id ASC
      `.pipe(
        Effect.mapError(
          (cause) =>
            new AgyBotThreadRegistryError({
              operation: "listActiveSwarmIdsForBot",
              botId,
              cause,
            }),
        ),
      );
      return rows.map((row) => row.swarm_id);
    },
  );

  const setReadOnly = Effect.fn("AgyBotThreadRegistry.setReadOnly")(function* (
    threadId: ThreadId,
    readOnly: boolean,
  ) {
    return yield* db
      .withTransaction(
        Effect.gen(function* () {
          const existing = yield* db.sql<{ readonly count: number | bigint }>`
            SELECT COUNT(*) AS count
            FROM agy_swarm_bot_threads
            WHERE thread_id = ${threadId}
          `;
          if (Number(existing[0]?.count ?? 0) === 0) {
            return false;
          }
          yield* db.sql`
            UPDATE agy_swarm_bot_threads
            SET read_only = ${readOnly ? 1 : 0}
            WHERE thread_id = ${threadId}
          `;
          return true;
        }),
      )
      .pipe(
        Effect.mapError(
          (cause) =>
            new AgyBotThreadRegistryError({
              operation: "setReadOnly",
              threadId,
              cause,
            }),
        ),
      );
  });

  const unregister = Effect.fn("AgyBotThreadRegistry.unregister")(function* (threadId: ThreadId) {
    return yield* db
      .withTransaction(
        Effect.gen(function* () {
          const existing = yield* db.sql<{ readonly count: number | bigint }>`
            SELECT COUNT(*) AS count
            FROM agy_swarm_bot_threads
            WHERE thread_id = ${threadId}
          `;
          if (Number(existing[0]?.count ?? 0) === 0) {
            return false;
          }
          yield* db.sql`
            DELETE FROM agy_swarm_bot_threads
            WHERE thread_id = ${threadId}
          `;
          return true;
        }),
      )
      .pipe(
        Effect.mapError(
          (cause) =>
            new AgyBotThreadRegistryError({
              operation: "unregister",
              threadId,
              cause,
            }),
        ),
      );
  });

  const unregisterBySwarm = Effect.fn("AgyBotThreadRegistry.unregisterBySwarm")(function* (
    swarmId: string,
  ) {
    return yield* db
      .withTransaction(
        Effect.gen(function* () {
          const existing = yield* db.sql<{ readonly count: number | bigint }>`
            SELECT COUNT(*) AS count
            FROM agy_swarm_bot_threads
            WHERE swarm_id = ${swarmId}
          `;
          const count = Number(existing[0]?.count ?? 0);
          if (count === 0) {
            return 0;
          }
          yield* db.sql`
            DELETE FROM agy_swarm_bot_threads
            WHERE swarm_id = ${swarmId}
          `;
          return count;
        }),
      )
      .pipe(
        Effect.mapError(
          (cause) =>
            new AgyBotThreadRegistryError({
              operation: "unregisterBySwarm",
              swarmId,
              cause,
            }),
        ),
      );
  });

  return AgyBotThreadRegistry.of({
    register,
    getBinding,
    isReadOnly,
    listBySwarm,
    listByBot,
    listActiveSwarmIdsForBot,
    setReadOnly,
    unregister,
    unregisterBySwarm,
  });
});

export const layer = Layer.effect(AgyBotThreadRegistry, make);
