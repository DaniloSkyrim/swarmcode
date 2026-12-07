import {
  AGY_BOT_MEMORY_CONTENT_MAX_LENGTH,
  AGY_BOT_MEMORY_TAGS_MAX_COUNT,
  AGY_BOT_MEMORY_TITLE_MAX_LENGTH,
  type AgyBotMemoryBulkCleanupInput,
  type AgyBotMemoryBulkCleanupResult,
  type AgyBotMemoryCategory,
  type AgyBotMemoryDeleteInput,
  type AgyBotMemoryDeleteResult,
  type AgyBotMemoryEntry,
  type AgyBotMemoryPinInput,
  type AgyBotMemoryPinResult,
  type AgyBotMemoryQueryInput,
  type AgyBotMemoryQueryResult,
  type AgyBotMemorySource,
  type AgyBotMemorySourceRef,
  type AgyBotMemoryUpsertInput,
  type AgyBotMemoryUpsertResult,
  type BotId,
} from "@t3tools/contracts";
import * as Context from "effect/Context";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

import * as BotMemoryService from "../../bots/BotMemoryService.ts";
import * as BotStore from "../../bots/BotStore.ts";
import * as AgyDatabase from "../AgyDatabase.ts";

export const AGY_STRUCTURED_MEMORY_PROMPT_MAX_BYTES = 10 * 1024;
const DEFAULT_QUERY_LIMIT = 50;
const MAX_QUERY_LIMIT = 200;
const encodeJsonUnknown = Schema.encodeUnknownEffect(Schema.fromJsonString(Schema.Unknown));

export class AgyBotStructuredMemoryError extends Schema.TaggedError<AgyBotStructuredMemoryError>()(
  "AgyBotStructuredMemoryError",
  {
    operation: Schema.String,
    botId: Schema.optional(Schema.String),
    memoryId: Schema.optional(Schema.String),
    cause: Schema.Defect(),
  },
) {
  override get message(): string {
    return "Failed to access structured bot memory.";
  }
}

export class AgyBotMemoryNotFoundError extends Schema.TaggedError<AgyBotMemoryNotFoundError>()(
  "AgyBotMemoryNotFoundError",
  {
    botId: Schema.String,
    id: Schema.String,
  },
) {
  override get message(): string {
    return "Structured memory entry was not found.";
  }
}

interface MemoryRow {
  readonly id: string;
  readonly bot_id: string;
  readonly category: string;
  readonly title: string;
  readonly content: string;
  readonly pinned: number;
  readonly tags_json: string;
  readonly source: string;
  readonly source_ref_json: string | null;
  readonly created_at: string;
  readonly updated_at: string;
  readonly archived_at: string | null;
}

export interface ParsedMarkdownMemoryItem {
  readonly category: AgyBotMemoryCategory;
  readonly title: string;
  readonly content: string;
  readonly tags: ReadonlyArray<string>;
}

const utf8Bytes = (text: string): number => Buffer.byteLength(text, "utf8");

function truncateUtf8Bytes(text: string, maxBytes: number): string {
  if (maxBytes <= 0) return "";
  if (utf8Bytes(text) <= maxBytes) return text;
  const suffix = "…";
  const target = Math.max(0, maxBytes - utf8Bytes(suffix));
  let low = 0;
  let high = text.length;
  while (low < high) {
    const mid = Math.ceil((low + high) / 2);
    if (utf8Bytes(text.slice(0, mid)) <= target) {
      low = mid;
    } else {
      high = mid - 1;
    }
  }
  let cut = low;
  if (cut > 0) {
    const code = text.charCodeAt(cut - 1);
    if (code >= 0xd800 && code <= 0xdbff) {
      cut -= 1;
    }
  }
  return `${text.slice(0, cut)}${suffix}`;
}

function normalizeTags(tags: ReadonlyArray<string> | undefined): Array<string> {
  if (tags === undefined || tags.length === 0) return [];
  const seen = new Set<string>();
  const out: Array<string> = [];
  for (const raw of tags) {
    const trimmed = raw.trim();
    if (trimmed.length === 0) continue;
    const lowered = trimmed.toLowerCase();
    if (seen.has(lowered)) continue;
    seen.add(lowered);
    out.push(trimmed);
    if (out.length >= AGY_BOT_MEMORY_TAGS_MAX_COUNT) break;
  }
  return out;
}

function parseTagsJson(raw: string): Array<string> {
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed)
      ? parsed.filter((item): item is string => typeof item === "string" && item.trim().length > 0)
      : [];
  } catch {
    return [];
  }
}

function parseSourceRefJson(raw: string | null): AgyBotMemorySourceRef | undefined {
  if (raw === null || raw.trim().length === 0) return undefined;
  try {
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    if (typeof parsed !== "object" || parsed === null) return undefined;
    const ref: {
      threadId?: AgyBotMemorySourceRef["threadId"];
      swarmId?: string;
      runId?: string;
    } = {};
    if (typeof parsed.threadId === "string" && parsed.threadId.trim().length > 0) {
      ref.threadId = parsed.threadId as AgyBotMemorySourceRef["threadId"];
    }
    if (typeof parsed.swarmId === "string" && parsed.swarmId.trim().length > 0) {
      ref.swarmId = parsed.swarmId;
    }
    if (typeof parsed.runId === "string" && parsed.runId.trim().length > 0) {
      ref.runId = parsed.runId;
    }
    return Object.keys(ref).length === 0 ? undefined : ref;
  } catch {
    return undefined;
  }
}

function rowToMemoryEntry(row: MemoryRow): AgyBotMemoryEntry {
  const sourceRef = parseSourceRefJson(row.source_ref_json);
  return {
    id: row.id,
    botId: row.bot_id as BotId,
    category: row.category as AgyBotMemoryCategory,
    title: row.title,
    content: row.content,
    pinned: row.pinned === 1,
    tags: parseTagsJson(row.tags_json),
    source: row.source as AgyBotMemorySource,
    ...(sourceRef === undefined ? {} : { sourceRef }),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    archivedAt: row.archived_at,
  };
}

function inferCategoryFromHeading(heading: string): AgyBotMemoryCategory {
  const lower = heading.toLowerCase();
  if (lower.includes("prefer") || lower.includes("style") || lower.includes("rule")) {
    return "preference";
  }
  if (lower.includes("project") || lower.includes("repo") || lower.includes("context")) {
    return "project_context";
  }
  if (lower.includes("history") || lower.includes("log") || lower.includes("run")) {
    return "operational_history";
  }
  return "learned_fact";
}

function parseMarkdownMemories(markdown: string): ReadonlyArray<ParsedMarkdownMemoryItem> {
  const lines = markdown.split(/\r?\n/u);
  const items: Array<ParsedMarkdownMemoryItem> = [];
  let currentCategory: AgyBotMemoryCategory = "learned_fact";
  let currentTag: string | null = null;

  for (const rawLine of lines) {
    const trimmed = rawLine.trim();
    if (trimmed.length === 0) continue;
    const headingMatch = /^#{1,6}\s+(.+)$/u.exec(trimmed);
    if (headingMatch !== null) {
      const heading = headingMatch[1]!.trim();
      currentCategory = inferCategoryFromHeading(heading);
      const slug = heading
        .toLowerCase()
        .replace(/[^a-z0-9]+/gu, "-")
        .replace(/^-+|-+$/gu, "");
      currentTag = slug.length > 0 && slug !== "memory" ? slug.slice(0, 32) : null;
      continue;
    }
    const bulletMatch = /^(?:[-*+]|\d+\.)\s+(.+)$/u.exec(trimmed);
    if (bulletMatch === null) continue;
    const body = bulletMatch[1]!.trim();
    if (body.length === 0) continue;

    let title: string;
    let content: string;
    const boldTitleMatch = /^\*\*([^*]{1,160})\*\*\s*[:-]?\s*(.*)$/u.exec(body);
    if (boldTitleMatch !== null) {
      title = boldTitleMatch[1]!.trim();
      content = (boldTitleMatch[2]!.trim() || title).slice(0, AGY_BOT_MEMORY_CONTENT_MAX_LENGTH);
    } else {
      const colonIndex = body.indexOf(":");
      if (colonIndex > 2 && colonIndex <= 80) {
        title = body.slice(0, colonIndex).trim();
        content = body.slice(colonIndex + 1).trim() || body;
      } else {
        title = body.slice(0, Math.min(80, AGY_BOT_MEMORY_TITLE_MAX_LENGTH)).trim();
        content = body;
      }
    }
    const cleanTitle = title.slice(0, AGY_BOT_MEMORY_TITLE_MAX_LENGTH).trim();
    const cleanContent = content.slice(0, AGY_BOT_MEMORY_CONTENT_MAX_LENGTH).trim();
    if (cleanTitle.length === 0 || cleanContent.length === 0) continue;
    items.push({
      category: currentCategory,
      title: cleanTitle,
      content: cleanContent,
      tags: currentTag === null ? ["migrated"] : ["migrated", currentTag],
    });
  }
  return items;
}

const PROMPT_CATEGORY_ORDER: ReadonlyArray<AgyBotMemoryCategory> = [
  "preference",
  "project_context",
  "learned_fact",
  "operational_history",
];

function formatPromptMemoryLine(entry: AgyBotMemoryEntry): string {
  const pinMarker = entry.pinned ? "[PINNED] " : "";
  const tagsSuffix = entry.tags.length > 0 ? ` (${entry.tags.join(", ")})` : "";
  return `- ${pinMarker}[${entry.category}] ${entry.title}${tagsSuffix}: ${entry.content}`;
}

function buildStructuredMemoryPromptSection(
  botId: BotId,
  entries: ReadonlyArray<AgyBotMemoryEntry>,
  maxBytes = AGY_STRUCTURED_MEMORY_PROMPT_MAX_BYTES,
): { readonly text: string; readonly updatedAt: string } | null {
  const active = entries.filter((entry) => entry.archivedAt === null);
  if (active.length === 0) return null;

  const byUpdatedDesc = (left: AgyBotMemoryEntry, right: AgyBotMemoryEntry) =>
    right.updatedAt.localeCompare(left.updatedAt);

  const pinned = active.filter((entry) => entry.pinned).sort(byUpdatedDesc);
  const prioritized: Array<AgyBotMemoryEntry> = [...pinned];
  for (const category of PROMPT_CATEGORY_ORDER) {
    const group = active
      .filter((entry) => !entry.pinned && entry.category === category)
      .sort(byUpdatedDesc);
    prioritized.push(...group);
  }

  const header = `<bot_structured_memory id=${JSON.stringify(botId)}>\n`;
  const footer = "\n</bot_structured_memory>";
  const envelopeBytes = utf8Bytes(header) + utf8Bytes(footer);
  const bodyBudget = Math.max(0, maxBytes - envelopeBytes);

  const lines: Array<string> = [];
  let usedBytes = 0;
  let latestUpdatedAt = "";

  for (const entry of prioritized) {
    const line = formatPromptMemoryLine(entry);
    const separatorBytes = lines.length === 0 ? 0 : 1;
    const lineBytes = utf8Bytes(line);
    if (usedBytes + separatorBytes + lineBytes <= bodyBudget) {
      lines.push(line);
      usedBytes += separatorBytes + lineBytes;
      if (entry.updatedAt > latestUpdatedAt) latestUpdatedAt = entry.updatedAt;
      continue;
    }
    if (entry.pinned) {
      const remaining = bodyBudget - usedBytes - separatorBytes;
      if (remaining > 24) {
        const clipped = truncateUtf8Bytes(line, remaining);
        lines.push(clipped);
        usedBytes += separatorBytes + utf8Bytes(clipped);
        if (entry.updatedAt > latestUpdatedAt) latestUpdatedAt = entry.updatedAt;
      }
      continue;
    }
    break;
  }

  if (lines.length === 0) return null;
  return {
    text: `${header}${lines.join("\n")}${footer}`,
    updatedAt: latestUpdatedAt || active[0]!.updatedAt,
  };
}

export interface AgyBotMemoryQueryOptions {
  readonly readMarkdown?: () => Effect.Effect<string | null>;
}

export class AgyBotStructuredMemoryService extends Context.Service<
  AgyBotStructuredMemoryService,
  {
    readonly query: (
      input: AgyBotMemoryQueryInput,
      options?: AgyBotMemoryQueryOptions,
    ) => Effect.Effect<AgyBotMemoryQueryResult, AgyBotStructuredMemoryError>;
    readonly upsert: (
      input: AgyBotMemoryUpsertInput,
    ) => Effect.Effect<AgyBotMemoryUpsertResult, AgyBotStructuredMemoryError>;
    readonly pin: (
      input: AgyBotMemoryPinInput,
    ) => Effect.Effect<
      AgyBotMemoryPinResult,
      AgyBotStructuredMemoryError | AgyBotMemoryNotFoundError
    >;
    readonly delete: (
      input: AgyBotMemoryDeleteInput,
    ) => Effect.Effect<AgyBotMemoryDeleteResult, AgyBotStructuredMemoryError>;
    readonly bulkCleanup: (
      input: AgyBotMemoryBulkCleanupInput,
    ) => Effect.Effect<AgyBotMemoryBulkCleanupResult, AgyBotStructuredMemoryError>;
    readonly buildPromptSection: (
      botId: BotId,
    ) => Effect.Effect<
      { readonly text: string; readonly updatedAt: string } | null,
      AgyBotStructuredMemoryError
    >;
  }
>()("t3/agy/bots/AgyBotStructuredMemoryService") {}

const make = Effect.gen(function* () {
  const db = yield* AgyDatabase.AgyDatabase;
  const random = yield* SecureRandom.SecureRandom;
  const nextUuid = () => random.uuidV4().pipe(Effect.orDie);
  const botStoreOption = yield* Effect.serviceOption(BotStore.BotStore);
  const botMemoryOption = yield* Effect.serviceOption(BotMemoryService.BotMemoryService);

  const readFallbackMarkdown = (botId: BotId): Effect.Effect<string | null> => {
    const botStore = Option.getOrUndefined(botStoreOption);
    const botMemory = Option.getOrUndefined(botMemoryOption);
    if (botStore === undefined || botMemory === undefined) return Effect.succeed(null);
    return Effect.gen(function* () {
      const bot = yield* botStore.getBot(botId);
      if (bot === null) return null;
      const file = yield* botMemory.readFile(bot, "MEMORY.md");
      return file?.content ?? null;
    }).pipe(Effect.orElseSucceed(() => null));
  };

  const maybeImportMarkdown = Effect.fn("AgyBotStructuredMemoryService.maybeImportMarkdown")(
    function* (botId: BotId, options?: AgyBotMemoryQueryOptions) {
      const existing = yield* db.sql<{ readonly count: number | bigint }>`
        SELECT COUNT(*) AS count FROM agy_bot_memory_entries WHERE bot_id = ${botId}
      `.pipe(
        Effect.mapError(
          (cause) =>
            new AgyBotStructuredMemoryError({ operation: "importMarkdownCount", botId, cause }),
        ),
      );
      if (Number(existing[0]?.count ?? 0) > 0) return 0;

      const markdown = yield* options?.readMarkdown !== undefined
        ? options.readMarkdown()
        : readFallbackMarkdown(botId);
      if (markdown === null || markdown.trim().length === 0) return 0;

      const parsed = parseMarkdownMemories(markdown);
      if (parsed.length === 0) return 0;

      const now = DateTime.formatIso(yield* DateTime.now);
      return yield* db
        .withTransaction(
          Effect.gen(function* () {
            const recheck = yield* db.sql<{ readonly count: number | bigint }>`
              SELECT COUNT(*) AS count FROM agy_bot_memory_entries WHERE bot_id = ${botId}
            `;
            if (Number(recheck[0]?.count ?? 0) > 0) return 0;

            for (const item of parsed) {
              const id = `mem_${yield* nextUuid()}`;
              const tagsJson = yield* encodeJsonUnknown(normalizeTags(item.tags));
              yield* db.sql`
                INSERT INTO agy_bot_memory_entries (
                  id, bot_id, category, title, content, pinned, tags_json, source, source_ref_json,
                  created_at, updated_at, archived_at
                ) VALUES (
                  ${id}, ${botId}, ${item.category}, ${item.title}, ${item.content}, 0,
                  ${tagsJson}, 'migrated_markdown', ${null},
                  ${now}, ${now}, ${null}
                )
              `;
            }
            return parsed.length;
          }),
        )
        .pipe(
          Effect.mapError(
            (cause) =>
              new AgyBotStructuredMemoryError({ operation: "importMarkdown", botId, cause }),
          ),
        );
    },
  );

  const query = Effect.fn("AgyBotStructuredMemoryService.query")(function* (
    input: AgyBotMemoryQueryInput,
    options?: AgyBotMemoryQueryOptions,
  ) {
    let importedMarkdownCount = 0;
    if (input.importMarkdownIfEmpty === true) {
      importedMarkdownCount = yield* maybeImportMarkdown(input.botId, options);
    }

    const rawQuery = input.query?.trim() ?? "";
    const ftsQuery = rawQuery.length > 0 ? AgyDatabase.sanitizeFtsQuery(rawQuery) : null;
    if (rawQuery.length > 0 && ftsQuery === null) {
      return {
        entries: [],
        total: 0,
        hasMore: false,
        ...(importedMarkdownCount > 0 ? { importedMarkdownCount } : {}),
      } satisfies AgyBotMemoryQueryResult;
    }

    const includeArchived = input.includeArchived === true ? 1 : 0;
    const categoryFilter = input.category ?? null;
    const pinnedOnly = input.pinnedOnly === true ? 1 : 0;

    const rows = yield* (
      ftsQuery !== null
        ? db.sql<MemoryRow>`
            SELECT e.*
            FROM agy_bot_memory_entries e
            JOIN agy_bot_memory_fts ON agy_bot_memory_fts.rowid = e.rowid
            WHERE agy_bot_memory_fts MATCH ${ftsQuery}
              AND e.bot_id = ${input.botId}
              AND (${includeArchived} = 1 OR e.archived_at IS NULL)
              AND (${categoryFilter} IS NULL OR e.category = ${categoryFilter})
              AND (${pinnedOnly} = 0 OR e.pinned = 1)
            ORDER BY e.pinned DESC, bm25(agy_bot_memory_fts), e.updated_at DESC
          `
        : db.sql<MemoryRow>`
            SELECT e.*
            FROM agy_bot_memory_entries e
            WHERE e.bot_id = ${input.botId}
              AND (${includeArchived} = 1 OR e.archived_at IS NULL)
              AND (${categoryFilter} IS NULL OR e.category = ${categoryFilter})
              AND (${pinnedOnly} = 0 OR e.pinned = 1)
            ORDER BY e.pinned DESC, e.updated_at DESC
          `
    ).pipe(
      Effect.mapError(
        (cause) =>
          new AgyBotStructuredMemoryError({ operation: "query", botId: input.botId, cause }),
      ),
    );

    let entries = rows.map(rowToMemoryEntry);
    const requestedTags = normalizeTags(input.tags).map((tag) => tag.toLowerCase());
    if (requestedTags.length > 0) {
      entries = entries.filter((entry) => {
        const entryTags = new Set(entry.tags.map((tag) => tag.toLowerCase()));
        return requestedTags.every((tag) => entryTags.has(tag));
      });
    }

    const total = entries.length;
    const offset = Math.max(0, input.offset ?? 0);
    const limit = Math.min(MAX_QUERY_LIMIT, Math.max(1, input.limit ?? DEFAULT_QUERY_LIMIT));
    const page = entries.slice(offset, offset + limit);

    return {
      entries: page,
      total,
      hasMore: offset + page.length < total,
      ...(importedMarkdownCount > 0 ? { importedMarkdownCount } : {}),
    } satisfies AgyBotMemoryQueryResult;
  });

  const upsert = Effect.fn("AgyBotStructuredMemoryService.upsert")(function* (
    input: AgyBotMemoryUpsertInput,
  ) {
    const now = DateTime.formatIso(yield* DateTime.now);
    const id = input.id?.trim() || `mem_${yield* nextUuid()}`;
    const title = input.title.trim().slice(0, AGY_BOT_MEMORY_TITLE_MAX_LENGTH);
    const content = input.content.trim().slice(0, AGY_BOT_MEMORY_CONTENT_MAX_LENGTH);
    const tags = normalizeTags(input.tags);

    return yield* db
      .withTransaction(
        Effect.gen(function* () {
          const existingRows = yield* db.sql<MemoryRow>`
            SELECT * FROM agy_bot_memory_entries
            WHERE id = ${id} AND bot_id = ${input.botId}
            LIMIT 1
          `;
          const existing = existingRows[0];
          if (existing !== undefined) {
            const pinned = input.pinned === undefined ? existing.pinned : input.pinned ? 1 : 0;
            const source: AgyBotMemorySource =
              input.source ?? (existing.source as AgyBotMemorySource);
            const sourceRefJson =
              input.sourceRef === undefined
                ? existing.source_ref_json
                : yield* encodeJsonUnknown(input.sourceRef);
            const tagsJson =
              input.tags === undefined ? existing.tags_json : yield* encodeJsonUnknown(tags);
            yield* db.sql`
              UPDATE agy_bot_memory_entries
              SET category = ${input.category},
                  title = ${title},
                  content = ${content},
                  pinned = ${pinned},
                  tags_json = ${tagsJson},
                  source = ${source},
                  source_ref_json = ${sourceRefJson},
                  updated_at = ${now},
                  archived_at = NULL
              WHERE id = ${id} AND bot_id = ${input.botId}
            `;
            const updatedRows = yield* db.sql<MemoryRow>`
              SELECT * FROM agy_bot_memory_entries
              WHERE id = ${id} AND bot_id = ${input.botId}
              LIMIT 1
            `;
            return {
              entry: rowToMemoryEntry(updatedRows[0]!),
              created: false,
            } satisfies AgyBotMemoryUpsertResult;
          }

          const pinned = input.pinned === true ? 1 : 0;
          const source: AgyBotMemorySource = input.source ?? "user";
          const sourceRefJson =
            input.sourceRef === undefined ? null : yield* encodeJsonUnknown(input.sourceRef);
          const tagsJson = yield* encodeJsonUnknown(tags);
          yield* db.sql`
            INSERT INTO agy_bot_memory_entries (
              id, bot_id, category, title, content, pinned, tags_json, source, source_ref_json,
              created_at, updated_at, archived_at
            ) VALUES (
              ${id}, ${input.botId}, ${input.category}, ${title}, ${content}, ${pinned},
              ${tagsJson}, ${source}, ${sourceRefJson}, ${now}, ${now}, ${null}
            )
          `;
          const insertedRows = yield* db.sql<MemoryRow>`
            SELECT * FROM agy_bot_memory_entries
            WHERE id = ${id} AND bot_id = ${input.botId}
            LIMIT 1
          `;
          return {
            entry: rowToMemoryEntry(insertedRows[0]!),
            created: true,
          } satisfies AgyBotMemoryUpsertResult;
        }),
      )
      .pipe(
        Effect.mapError(
          (cause) =>
            new AgyBotStructuredMemoryError({
              operation: "upsert",
              botId: input.botId,
              memoryId: id,
              cause,
            }),
        ),
      );
  });

  const pin = Effect.fn("AgyBotStructuredMemoryService.pin")(function* (
    input: AgyBotMemoryPinInput,
  ) {
    const now = DateTime.formatIso(yield* DateTime.now);
    const existingRows = yield* db.sql<MemoryRow>`
      SELECT * FROM agy_bot_memory_entries
      WHERE id = ${input.id} AND bot_id = ${input.botId}
      LIMIT 1
    `.pipe(
      Effect.mapError(
        (cause) =>
          new AgyBotStructuredMemoryError({
            operation: "pinRead",
            botId: input.botId,
            memoryId: input.id,
            cause,
          }),
      ),
    );
    if (existingRows.length === 0) {
      return yield* new AgyBotMemoryNotFoundError({ botId: input.botId, id: input.id });
    }
    const pinnedFlag = input.pinned ? 1 : 0;
    yield* db.sql`
      UPDATE agy_bot_memory_entries
      SET pinned = ${pinnedFlag}, updated_at = ${now}
      WHERE id = ${input.id} AND bot_id = ${input.botId}
    `.pipe(
      Effect.mapError(
        (cause) =>
          new AgyBotStructuredMemoryError({
            operation: "pinWrite",
            botId: input.botId,
            memoryId: input.id,
            cause,
          }),
      ),
    );
    const updatedRows = yield* db.sql<MemoryRow>`
      SELECT * FROM agy_bot_memory_entries
      WHERE id = ${input.id} AND bot_id = ${input.botId}
      LIMIT 1
    `.pipe(
      Effect.mapError(
        (cause) =>
          new AgyBotStructuredMemoryError({
            operation: "pinReload",
            botId: input.botId,
            memoryId: input.id,
            cause,
          }),
      ),
    );
    return { entry: rowToMemoryEntry(updatedRows[0]!) } satisfies AgyBotMemoryPinResult;
  });

  const deleteEntry = Effect.fn("AgyBotStructuredMemoryService.delete")(function* (
    input: AgyBotMemoryDeleteInput,
  ) {
    const now = DateTime.formatIso(yield* DateTime.now);
    return yield* db
      .withTransaction(
        Effect.gen(function* () {
          const existing = yield* db.sql<{
            readonly id: string;
            readonly archived_at: string | null;
          }>`
            SELECT id, archived_at FROM agy_bot_memory_entries
            WHERE id = ${input.id} AND bot_id = ${input.botId}
            LIMIT 1
          `;
          if (existing.length === 0) {
            return {
              botId: input.botId,
              id: input.id,
              deleted: false,
            } satisfies AgyBotMemoryDeleteResult;
          }
          if (input.hardDelete === true) {
            yield* db.sql`
              DELETE FROM agy_bot_memory_entries
              WHERE id = ${input.id} AND bot_id = ${input.botId}
            `;
            return {
              botId: input.botId,
              id: input.id,
              deleted: true,
            } satisfies AgyBotMemoryDeleteResult;
          }
          if (existing[0]!.archived_at !== null) {
            return {
              botId: input.botId,
              id: input.id,
              deleted: false,
            } satisfies AgyBotMemoryDeleteResult;
          }
          yield* db.sql`
            UPDATE agy_bot_memory_entries
            SET archived_at = ${now}, updated_at = ${now}
            WHERE id = ${input.id} AND bot_id = ${input.botId}
          `;
          return {
            botId: input.botId,
            id: input.id,
            deleted: true,
          } satisfies AgyBotMemoryDeleteResult;
        }),
      )
      .pipe(
        Effect.mapError(
          (cause) =>
            new AgyBotStructuredMemoryError({
              operation: "delete",
              botId: input.botId,
              memoryId: input.id,
              cause,
            }),
        ),
      );
  });

  const bulkCleanup = Effect.fn("AgyBotStructuredMemoryService.bulkCleanup")(function* (
    input: AgyBotMemoryBulkCleanupInput,
  ) {
    const now = DateTime.formatIso(yield* DateTime.now);
    const idFilter =
      input.ids !== undefined && input.ids.length > 0 ? new Set(input.ids) : undefined;
    const categoryFilter = input.category ?? null;
    const sourceFilter = input.source ?? null;
    const olderThan = input.olderThan ?? null;

    return yield* db
      .withTransaction(
        Effect.gen(function* () {
          const candidates = yield* db.sql<MemoryRow>`
            SELECT * FROM agy_bot_memory_entries
            WHERE bot_id = ${input.botId}
              AND (${categoryFilter} IS NULL OR category = ${categoryFilter})
              AND (${sourceFilter} IS NULL OR source = ${sourceFilter})
          `;

          const matchingIds: Array<string> = [];
          for (const row of candidates) {
            if (idFilter !== undefined && !idFilter.has(row.id)) continue;
            if (olderThan !== null && !(row.updated_at < olderThan)) continue;

            if (input.mode === "restore") {
              if (row.archived_at === null) continue;
              matchingIds.push(row.id);
              continue;
            }

            // Pinned rules are strictly immutable under bulk cleanup (archive or delete).
            if (row.pinned === 1) continue;
            if (input.mode === "archive" && row.archived_at !== null) continue;
            matchingIds.push(row.id);
          }

          for (const id of matchingIds) {
            if (input.mode === "restore") {
              yield* db.sql`
                UPDATE agy_bot_memory_entries
                SET archived_at = NULL, updated_at = ${now}
                WHERE id = ${id} AND bot_id = ${input.botId}
              `;
            } else if (input.mode === "archive") {
              yield* db.sql`
                UPDATE agy_bot_memory_entries
                SET archived_at = ${now}, updated_at = ${now}
                WHERE id = ${id} AND bot_id = ${input.botId} AND pinned = 0
              `;
            } else {
              yield* db.sql`
                DELETE FROM agy_bot_memory_entries
                WHERE id = ${id} AND bot_id = ${input.botId} AND pinned = 0
              `;
            }
          }

          return {
            botId: input.botId,
            mode: input.mode,
            affectedCount: matchingIds.length,
            affectedIds: matchingIds,
          } satisfies AgyBotMemoryBulkCleanupResult;
        }),
      )
      .pipe(
        Effect.mapError(
          (cause) =>
            new AgyBotStructuredMemoryError({
              operation: "bulkCleanup",
              botId: input.botId,
              cause,
            }),
        ),
      );
  });

  const buildPromptSection = Effect.fn("AgyBotStructuredMemoryService.buildPromptSection")(
    function* (botId: BotId) {
      const rows = yield* db.sql<MemoryRow>`
        SELECT * FROM agy_bot_memory_entries
        WHERE bot_id = ${botId} AND archived_at IS NULL
        ORDER BY pinned DESC, updated_at DESC
      `.pipe(
        Effect.mapError(
          (cause) =>
            new AgyBotStructuredMemoryError({ operation: "buildPromptSection", botId, cause }),
        ),
      );
      if (rows.length === 0) return null;
      return buildStructuredMemoryPromptSection(botId, rows.map(rowToMemoryEntry));
    },
  );

  return AgyBotStructuredMemoryService.of({
    query,
    upsert,
    pin,
    delete: deleteEntry,
    bulkCleanup,
    buildPromptSection,
  });
});

export const layer = Layer.effect(AgyBotStructuredMemoryService, make);
