// @effect-diagnostics-next-line nodeBuiltinImport:off
import * as NodeCrypto from "node:crypto";
import * as NodeOS from "node:os";

import {
  AGY_SPACE_ARTIFACT_MAX_BYTES,
  AgySpaceArtifactPath,
  SpaceId,
  type AgySpace,
  type AgySpaceArtifact,
  type AgySpaceDeleteArtifactInput,
  type AgySpaceDeleteArtifactResult,
  type AgySpaceDeleteInput,
  type AgySpaceDeleteResult,
  type AgySpaceGetResult,
  type AgySpaceReadArtifactInput,
  type AgySpaceReadArtifactResult,
  type AgySpaceUpsertInput,
  type AgySpaceUpsertResult,
  type AgySpaceWriteArtifactInput,
  type AgySpaceWriteArtifactResult,
  type AgySpacesListInput,
  type AgySpacesListResult,
  type BotId,
  type ProjectId,
} from "@t3tools/contracts";
import { writeFileStringAtomically } from "@t3tools/shared/atomicWrite";
import * as Context from "effect/Context";
import * as Digest from "effect/crypto/Digest";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Hex from "effect/encoding/Hex";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";

import * as ServerConfig from "../../config.ts";
import * as AgyDatabase from "../AgyDatabase.ts";

const SPACE_ID_SAFE_PATTERN = /^[a-zA-Z0-9][a-zA-Z0-9._:-]{0,127}$/;
const SPACE_PROMPT_MAX_BYTES = 8_192;
const SPACE_PROMPT_MAX_ARTIFACTS = 12;
const TRUNCATED_SPACE_NOTICE = "\n\n[Shared space context truncated]";

const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder();
const decodeArtifactPath = Schema.decodeUnknownOption(AgySpaceArtifactPath);

export class AgySpaceError extends Schema.TaggedError<AgySpaceError>()("AgySpaceError", {
  operation: Schema.String,
  spaceId: Schema.optional(Schema.String),
  cause: Schema.Defect(),
}) {
  override get message(): string {
    return "A shared space operation failed.";
  }
}

export class AgySpaceNotFoundError extends Schema.TaggedError<AgySpaceNotFoundError>()(
  "AgySpaceNotFoundError",
  {
    spaceId: Schema.String,
    relativePath: Schema.optional(Schema.String),
  },
) {
  override get message(): string {
    return this.relativePath === undefined
      ? `Shared space "${this.spaceId}" was not found.`
      : `Artifact "${this.relativePath}" was not found in shared space "${this.spaceId}".`;
  }
}

export class AgySpacePathError extends Schema.TaggedError<AgySpacePathError>()(
  "AgySpacePathError",
  {
    relativePath: Schema.String,
    reason: Schema.optional(Schema.String),
  },
) {
  override get message(): string {
    return this.reason ?? `Invalid shared space path "${this.relativePath}".`;
  }
}

export class AgySpaceConflictError extends Schema.TaggedError<AgySpaceConflictError>()(
  "AgySpaceConflictError",
  {
    relativePath: Schema.String,
    expectedSha256: Schema.NullOr(Schema.String),
    actualSha256: Schema.NullOr(Schema.String),
  },
) {
  override get message(): string {
    return `Artifact "${this.relativePath}" changed before this write could apply.`;
  }
}

export class AgySpaceSizeLimitError extends Schema.TaggedError<AgySpaceSizeLimitError>()(
  "AgySpaceSizeLimitError",
  {
    relativePath: Schema.String,
    byteLength: Schema.Number,
    maxBytes: Schema.Number,
  },
) {
  override get message(): string {
    return `Artifact "${this.relativePath}" exceeds the ${this.maxBytes}-byte limit.`;
  }
}

export type AgySpaceServiceError =
  | AgySpaceError
  | AgySpaceNotFoundError
  | AgySpacePathError
  | AgySpaceConflictError
  | AgySpaceSizeLimitError;

interface SpaceRow {
  readonly id: string;
  readonly name: string;
  readonly description: string;
  readonly icon: string | null;
  readonly project_ids_json: string;
  readonly shared_context: string;
  readonly created_at: string;
  readonly updated_at: string;
  readonly archived_at: string | null;
}

interface ArtifactRow {
  readonly id: string;
  readonly space_id: string;
  readonly relative_path: string;
  readonly title: string;
  readonly mime_type: string;
  readonly size_bytes: number;
  readonly sha256: string;
  readonly created_by_bot_id: string | null;
  readonly created_by_swarm_id: string | null;
  readonly updated_at: string;
}

function quoteJsonString(value: string): string {
  return JSON.stringify(value);
}

const encodeJsonUnknown = Schema.encodeUnknownEffect(Schema.fromJsonString(Schema.Unknown));

function parseProjectIds(json: string): ReadonlyArray<ProjectId> {
  try {
    const parsed = JSON.parse(json) as unknown;
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(
      (entry): entry is ProjectId => typeof entry === "string" && entry.length > 0,
    );
  } catch {
    return [];
  }
}

function dedupeStrings<T extends string>(values: ReadonlyArray<T>): Array<T> {
  const seen = new Set<T>();
  const out: Array<T> = [];
  for (const value of values) {
    if (seen.has(value)) continue;
    seen.add(value);
    out.push(value);
  }
  return out;
}

function inferMimeType(relativePath: string): string {
  const lower = relativePath.toLowerCase();
  if (lower.endsWith(".md") || lower.endsWith(".markdown")) return "text/markdown";
  if (lower.endsWith(".json")) return "application/json";
  if (lower.endsWith(".yaml") || lower.endsWith(".yml")) return "application/yaml";
  if (lower.endsWith(".csv")) return "text/csv";
  if (lower.endsWith(".html") || lower.endsWith(".htm")) return "text/html";
  if (lower.endsWith(".ts") || lower.endsWith(".tsx")) return "text/typescript";
  if (lower.endsWith(".js") || lower.endsWith(".mjs")) return "text/javascript";
  return "text/plain";
}

function defaultArtifactTitle(relativePath: string): string {
  const segments = relativePath.split("/");
  return segments[segments.length - 1] ?? relativePath;
}

function truncateUtf8(content: string, byteBudget: number): string {
  const bytes = textEncoder.encode(content);
  if (bytes.length <= byteBudget) return content;
  const noticeBytes = textEncoder.encode(TRUNCATED_SPACE_NOTICE);
  let end = Math.max(0, byteBudget - noticeBytes.length);
  while (end > 0 && end < bytes.length && (bytes[end]! & 0xc0) === 0x80) {
    end -= 1;
  }
  return `${textDecoder.decode(bytes.slice(0, end))}${TRUNCATED_SPACE_NOTICE}`;
}

function rowToArtifact(row: ArtifactRow): AgySpaceArtifact {
  return {
    id: row.id,
    spaceId: row.space_id as SpaceId,
    relativePath: row.relative_path,
    title: row.title,
    mimeType: row.mime_type,
    sizeBytes: Number(row.size_bytes),
    sha256: row.sha256,
    createdByBotId: row.created_by_bot_id as BotId | null,
    createdBySwarmId: row.created_by_swarm_id,
    updatedAt: row.updated_at,
  };
}

/** Bounded, case-insensitive FS & Windows safe directory name (always <= 60 lowercase ASCII chars). */
export function spaceIdDirSegment(spaceId: string): string {
  const slug =
    spaceId
      .toLowerCase()
      .replace(/[^a-z0-9-]+/g, "_")
      .replace(/^_+|_+$/g, "")
      .slice(0, 32) || "space";
  const digest = NodeCrypto.createHash("sha256").update(spaceId, "utf8").digest("hex").slice(0, 24);
  return `s_${slug}_${digest}`;
}

function isWithinDirectory(root: string, candidate: string, sep: string): boolean {
  const normalizedRoot = root.endsWith(sep) ? root.slice(0, -sep.length) : root;
  if (sep === "\\") {
    const lowerRoot = normalizedRoot.toLowerCase();
    const lowerCandidate = candidate.toLowerCase();
    return lowerCandidate === lowerRoot || lowerCandidate.startsWith(`${lowerRoot}${sep}`);
  }
  return candidate === normalizedRoot || candidate.startsWith(`${normalizedRoot}${sep}`);
}

export class AgySpaceService extends Context.Service<
  AgySpaceService,
  {
    readonly list: (
      input?: AgySpacesListInput,
    ) => Effect.Effect<AgySpacesListResult, AgySpaceError>;
    readonly get: (
      spaceId: SpaceId,
    ) => Effect.Effect<AgySpaceGetResult, AgySpaceError | AgySpaceNotFoundError>;
    readonly upsert: (
      input: AgySpaceUpsertInput,
    ) => Effect.Effect<AgySpaceUpsertResult, AgySpaceError | AgySpacePathError>;
    readonly delete: (
      input: AgySpaceDeleteInput,
    ) => Effect.Effect<AgySpaceDeleteResult, AgySpaceError | AgySpaceNotFoundError>;
    readonly isBotMember: (spaceId: SpaceId, botId: BotId) => Effect.Effect<boolean, AgySpaceError>;
    readonly readArtifact: (
      input: AgySpaceReadArtifactInput,
    ) => Effect.Effect<
      AgySpaceReadArtifactResult,
      AgySpaceError | AgySpaceNotFoundError | AgySpacePathError
    >;
    readonly writeArtifact: (
      input: AgySpaceWriteArtifactInput,
    ) => Effect.Effect<AgySpaceWriteArtifactResult, AgySpaceServiceError>;
    readonly deleteArtifact: (
      input: AgySpaceDeleteArtifactInput,
    ) => Effect.Effect<
      AgySpaceDeleteArtifactResult,
      AgySpaceError | AgySpaceNotFoundError | AgySpacePathError | AgySpaceConflictError
    >;
    readonly buildPromptSection: (
      botId: BotId,
    ) => Effect.Effect<{ readonly text: string; readonly updatedAt: string } | null, AgySpaceError>;
  }
>()("t3/agy/spaces/AgySpaceService") {}

const make = Effect.gen(function* () {
  const db = yield* AgyDatabase.AgyDatabase;
  const configOpt = yield* Effect.serviceOption(ServerConfig.ServerConfig);
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const random = yield* SecureRandom.SecureRandom;
  const digest = yield* Digest.Digest;
  const writeLock = yield* Semaphore.make(1);

  const nextUuid = () => random.uuidV4().pipe(Effect.orDie);
  const sha256Hex = (content: string) =>
    digest
      .digest(Digest.sha256, textEncoder.encode(content))
      .pipe(Effect.map(Hex.encode), Effect.orDie);

  const stateDir = Option.isSome(configOpt)
    ? configOpt.value.stateDir
    : path.join(NodeOS.tmpdir(), `t3-agy-memory-${yield* nextUuid()}`);
  const spacesBaseDir = path.resolve(stateDir, "agy", "spaces");

  const validateSpaceId = (spaceId: string) =>
    SPACE_ID_SAFE_PATTERN.test(spaceId) && !spaceId.includes("..")
      ? Effect.void
      : Effect.fail(
          new AgySpacePathError({
            relativePath: spaceId,
            reason: `Invalid space id "${spaceId}".`,
          }),
        );

  const spaceDir = (spaceId: SpaceId) => path.resolve(spacesBaseDir, spaceIdDirSegment(spaceId));
  const spaceFilesDir = (spaceId: SpaceId) =>
    path.resolve(spacesBaseDir, spaceIdDirSegment(spaceId), "files");

  const assertNoSymlinkEscape = Effect.fn("AgySpaceService.assertNoSymlinkEscape")(function* (
    spaceId: SpaceId,
    relativePath: string,
    options?: { readonly ensureRootExists?: boolean },
  ) {
    yield* validateSpaceId(spaceId);
    const decoded = decodeArtifactPath(relativePath);
    if (Option.isNone(decoded)) {
      return yield* new AgySpacePathError({
        relativePath,
        reason: `Artifact path "${relativePath}" must be a safe relative POSIX path.`,
      });
    }
    const cleanRel = decoded.value;
    const filesRoot = spaceFilesDir(spaceId);
    const segments = cleanRel.split("/");
    const resolvedTarget = path.resolve(filesRoot, ...segments);
    if (resolvedTarget === filesRoot || !isWithinDirectory(filesRoot, resolvedTarget, path.sep)) {
      return yield* new AgySpacePathError({
        relativePath,
        reason: `Artifact path "${relativePath}" escapes the shared space root.`,
      });
    }

    if (options?.ensureRootExists === true) {
      yield* fs
        .makeDirectory(filesRoot, { recursive: true })
        .pipe(
          Effect.mapError(
            (cause) => new AgySpaceError({ operation: "makeDirectory", spaceId, cause }),
          ),
        );
    }

    const rootInfo = yield* fs.lstat(filesRoot).pipe(
      Effect.asSome,
      Effect.catchIf(
        (error) => error.reason._tag === "NotFound",
        () => Effect.succeedNone,
      ),
      Effect.mapError((cause) => new AgySpaceError({ operation: "lstatRoot", spaceId, cause })),
    );
    if (Option.isSome(rootInfo) && rootInfo.value.type === "SymbolicLink") {
      return yield* new AgySpacePathError({
        relativePath,
        reason: "Shared space root cannot be a symbolic link.",
      });
    }

    const realRoot = Option.isSome(rootInfo)
      ? yield* fs
          .realPath(filesRoot)
          .pipe(
            Effect.mapError(
              (cause) => new AgySpaceError({ operation: "realPathRoot", spaceId, cause }),
            ),
          )
      : filesRoot;

    // Walk every path segment under filesRoot: reject any symlink and verify realpath containment.
    let cursor = filesRoot;
    for (const segment of segments) {
      cursor = path.resolve(cursor, segment);
      const info = yield* fs.lstat(cursor).pipe(
        Effect.asSome,
        Effect.catchIf(
          (error) => error.reason._tag === "NotFound",
          () => Effect.succeedNone,
        ),
        Effect.mapError(
          (cause) => new AgySpaceError({ operation: "lstatSegment", spaceId, cause }),
        ),
      );
      if (Option.isNone(info)) {
        break;
      }
      if (info.value.type === "SymbolicLink") {
        return yield* new AgySpacePathError({
          relativePath,
          reason: `Symbolic links are not allowed inside shared spaces ("${relativePath}").`,
        });
      }
      const realCursor = yield* fs
        .realPath(cursor)
        .pipe(
          Effect.mapError(
            (cause) => new AgySpaceError({ operation: "realPathSegment", spaceId, cause }),
          ),
        );
      if (!isWithinDirectory(realRoot, realCursor, path.sep)) {
        return yield* new AgySpacePathError({
          relativePath,
          reason: `Path "${relativePath}" resolves outside the shared space root.`,
        });
      }
    }

    return { cleanRel, filesRoot, targetPath: resolvedTarget };
  });

  const hydrateSpaces = Effect.fn("AgySpaceService.hydrateSpaces")(function* (
    rows: ReadonlyArray<SpaceRow>,
  ) {
    if (rows.length === 0) return [] as Array<AgySpace>;
    const memberRows = yield* db.sql<{ readonly space_id: string; readonly bot_id: string }>`
      SELECT space_id, bot_id FROM agy_space_members ORDER BY bot_id ASC
    `.pipe(Effect.mapError((cause) => new AgySpaceError({ operation: "hydrateMembers", cause })));
    const artifactCountRows = yield* db.sql<{
      readonly space_id: string;
      readonly count: number | bigint;
    }>`
      SELECT space_id, COUNT(*) AS count FROM agy_space_artifacts GROUP BY space_id
    `.pipe(
      Effect.mapError((cause) => new AgySpaceError({ operation: "hydrateArtifactCounts", cause })),
    );

    const membersBySpace = new Map<string, Array<BotId>>();
    for (const row of memberRows) {
      const list = membersBySpace.get(row.space_id) ?? [];
      list.push(row.bot_id as BotId);
      membersBySpace.set(row.space_id, list);
    }
    const countBySpace = new Map<string, number>();
    for (const row of artifactCountRows) {
      countBySpace.set(row.space_id, Number(row.count));
    }

    return rows.map((row): AgySpace => ({
      id: row.id as SpaceId,
      name: row.name,
      description: row.description,
      icon: row.icon,
      projectIds: parseProjectIds(row.project_ids_json),
      memberBotIds: membersBySpace.get(row.id) ?? [],
      sharedContext: row.shared_context,
      artifactCount: countBySpace.get(row.id) ?? 0,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
      archivedAt: row.archived_at,
    }));
  });

  const loadSpaceRow = Effect.fn("AgySpaceService.loadSpaceRow")(function* (spaceId: SpaceId) {
    const rows = yield* db.sql<SpaceRow>`
      SELECT id, name, description, icon, project_ids_json, shared_context, created_at, updated_at, archived_at
      FROM agy_spaces
      WHERE id = ${spaceId}
      LIMIT 1
    `.pipe(
      Effect.mapError((cause) => new AgySpaceError({ operation: "loadSpaceRow", spaceId, cause })),
    );
    return rows[0] ?? null;
  });

  const list = Effect.fn("AgySpaceService.list")(function* (input?: AgySpacesListInput) {
    const includeArchived = input?.includeArchived === true;
    const rows = includeArchived
      ? yield* db.sql<SpaceRow>`
          SELECT id, name, description, icon, project_ids_json, shared_context, created_at, updated_at, archived_at
          FROM agy_spaces
          ORDER BY updated_at DESC, id ASC
        `.pipe(Effect.mapError((cause) => new AgySpaceError({ operation: "list", cause })))
      : yield* db.sql<SpaceRow>`
          SELECT id, name, description, icon, project_ids_json, shared_context, created_at, updated_at, archived_at
          FROM agy_spaces
          WHERE archived_at IS NULL
          ORDER BY updated_at DESC, id ASC
        `.pipe(Effect.mapError((cause) => new AgySpaceError({ operation: "list", cause })));

    const hydrated = yield* hydrateSpaces(rows);
    const filtered = hydrated.filter((space) => {
      if (input?.botId !== undefined && !space.memberBotIds.includes(input.botId)) {
        return false;
      }
      if (input?.projectId !== undefined && !space.projectIds.includes(input.projectId)) {
        return false;
      }
      return true;
    });
    return { spaces: filtered } satisfies AgySpacesListResult;
  });

  const get = Effect.fn("AgySpaceService.get")(function* (spaceId: SpaceId) {
    const row = yield* loadSpaceRow(spaceId);
    if (row === null) {
      return yield* new AgySpaceNotFoundError({ spaceId });
    }
    const [space] = yield* hydrateSpaces([row]);
    if (space === undefined) {
      return yield* new AgySpaceNotFoundError({ spaceId });
    }
    const artifactRows = yield* db.sql<ArtifactRow>`
      SELECT id, space_id, relative_path, title, mime_type, size_bytes, sha256,
             created_by_bot_id, created_by_swarm_id, updated_at
      FROM agy_space_artifacts
      WHERE space_id = ${spaceId}
      ORDER BY updated_at DESC, relative_path ASC
    `.pipe(
      Effect.mapError((cause) => new AgySpaceError({ operation: "getArtifacts", spaceId, cause })),
    );
    return {
      space,
      artifacts: artifactRows.map(rowToArtifact),
    } satisfies AgySpaceGetResult;
  });

  const upsert = Effect.fn("AgySpaceService.upsert")(function* (input: AgySpaceUpsertInput) {
    const now = DateTime.formatIso(yield* DateTime.now);
    const spaceId = input.id ?? SpaceId.make(`space:${yield* nextUuid()}`);
    yield* validateSpaceId(spaceId);

    const existing = yield* loadSpaceRow(spaceId);
    const created = existing === null;
    const description = input.description ?? existing?.description ?? "";
    const icon = input.icon !== undefined ? input.icon : (existing?.icon ?? null);
    const projectIds =
      input.projectIds !== undefined
        ? dedupeStrings(input.projectIds)
        : existing !== null
          ? parseProjectIds(existing.project_ids_json)
          : [];
    const sharedContext = input.sharedContext ?? existing?.shared_context ?? "";
    const createdAt = existing?.created_at ?? now;
    const archivedAt = existing?.archived_at ?? null;
    const projectIdsJson = yield* encodeJsonUnknown(projectIds).pipe(
      Effect.mapError((cause) => new AgySpaceError({ operation: "upsertEncode", spaceId, cause })),
    );

    yield* db
      .withTransaction(
        Effect.gen(function* () {
          yield* db.sql`
            INSERT INTO agy_spaces (
              id, name, description, icon, project_ids_json, shared_context, created_at, updated_at, archived_at
            ) VALUES (
              ${spaceId}, ${input.name}, ${description}, ${icon}, ${projectIdsJson},
              ${sharedContext}, ${createdAt}, ${now}, ${archivedAt}
            )
            ON CONFLICT(id) DO UPDATE SET
              name = excluded.name,
              description = excluded.description,
              icon = excluded.icon,
              project_ids_json = excluded.project_ids_json,
              shared_context = excluded.shared_context,
              updated_at = excluded.updated_at
          `;
          if (input.memberBotIds !== undefined) {
            const members = dedupeStrings(input.memberBotIds);
            yield* db.sql`DELETE FROM agy_space_members WHERE space_id = ${spaceId}`;
            for (const botId of members) {
              yield* db.sql`
                INSERT OR IGNORE INTO agy_space_members (space_id, bot_id)
                VALUES (${spaceId}, ${botId})
              `;
            }
          }
        }),
      )
      .pipe(Effect.mapError((cause) => new AgySpaceError({ operation: "upsert", spaceId, cause })));

    const freshRow = yield* loadSpaceRow(spaceId);
    const [space] = freshRow !== null ? yield* hydrateSpaces([freshRow]) : [];
    if (space === undefined) {
      return yield* new AgySpaceError({
        operation: "upsert",
        spaceId,
        cause: new Error("Space disappeared immediately after upsert."),
      });
    }
    return { space, created } satisfies AgySpaceUpsertResult;
  });

  const deleteSpace = Effect.fn("AgySpaceService.delete")(function* (input: AgySpaceDeleteInput) {
    const mode = input.mode ?? "archive";
    const existing = yield* loadSpaceRow(input.spaceId);
    if (existing === null) {
      return yield* new AgySpaceNotFoundError({ spaceId: input.spaceId });
    }
    const now = DateTime.formatIso(yield* DateTime.now);
    if (mode === "archive" || mode === "unarchive") {
      const archivedAt = mode === "archive" ? now : null;
      yield* db.sql`
        UPDATE agy_spaces
        SET archived_at = ${archivedAt}, updated_at = ${now}
        WHERE id = ${input.spaceId}
      `.pipe(
        Effect.mapError(
          (cause) => new AgySpaceError({ operation: mode, spaceId: input.spaceId, cause }),
        ),
      );
      const updated = yield* loadSpaceRow(input.spaceId);
      const [space] = updated !== null ? yield* hydrateSpaces([updated]) : [];
      return {
        spaceId: input.spaceId,
        mode,
        deleted: false,
        space: space ?? null,
      } satisfies AgySpaceDeleteResult;
    }

    yield* writeLock.withPermits(1)(
      Effect.gen(function* () {
        yield* db.sql`DELETE FROM agy_spaces WHERE id = ${input.spaceId}`.pipe(
          Effect.mapError(
            (cause) => new AgySpaceError({ operation: "delete", spaceId: input.spaceId, cause }),
          ),
        );
        if (SPACE_ID_SAFE_PATTERN.test(input.spaceId) && !input.spaceId.includes("..")) {
          const dir = spaceDir(input.spaceId);
          if (isWithinDirectory(spacesBaseDir, dir, path.sep) && dir !== spacesBaseDir) {
            yield* fs.remove(dir, { recursive: true, force: true }).pipe(Effect.ignore);
          }
        }
      }),
    );

    return {
      spaceId: input.spaceId,
      mode: "delete",
      deleted: true,
      space: null,
    } satisfies AgySpaceDeleteResult;
  });

  const isBotMember = Effect.fn("AgySpaceService.isBotMember")(function* (
    spaceId: SpaceId,
    botId: BotId,
  ) {
    const rows = yield* db.sql<{ readonly count: number | bigint }>`
      SELECT COUNT(*) AS count
      FROM agy_space_members
      WHERE space_id = ${spaceId} AND bot_id = ${botId}
    `.pipe(
      Effect.mapError((cause) => new AgySpaceError({ operation: "isBotMember", spaceId, cause })),
    );
    return Number(rows[0]?.count ?? 0) > 0;
  });

  const readArtifact = Effect.fn("AgySpaceService.readArtifact")(function* (
    input: AgySpaceReadArtifactInput,
  ) {
    const spaceRow = yield* loadSpaceRow(input.spaceId);
    if (spaceRow === null) {
      return yield* new AgySpaceNotFoundError({ spaceId: input.spaceId });
    }
    const { cleanRel, targetPath } = yield* assertNoSymlinkEscape(
      input.spaceId,
      input.relativePath,
    );
    const metaRows = yield* db.sql<ArtifactRow>`
      SELECT id, space_id, relative_path, title, mime_type, size_bytes, sha256,
             created_by_bot_id, created_by_swarm_id, updated_at
      FROM agy_space_artifacts
      WHERE space_id = ${input.spaceId} AND relative_path = ${cleanRel}
      LIMIT 1
    `.pipe(
      Effect.mapError(
        (cause) =>
          new AgySpaceError({ operation: "readArtifactMeta", spaceId: input.spaceId, cause }),
      ),
    );
    const meta = metaRows[0];
    if (meta === undefined) {
      return yield* new AgySpaceNotFoundError({
        spaceId: input.spaceId,
        relativePath: cleanRel,
      });
    }
    const content = yield* fs.readFileString(targetPath).pipe(
      Effect.asSome,
      Effect.catchIf(
        (error) => error.reason._tag === "NotFound",
        () => Effect.succeedNone,
      ),
      Effect.mapError(
        (cause) =>
          new AgySpaceError({ operation: "readArtifactFile", spaceId: input.spaceId, cause }),
      ),
    );
    if (Option.isNone(content)) {
      return yield* new AgySpaceNotFoundError({
        spaceId: input.spaceId,
        relativePath: cleanRel,
      });
    }
    const actualSha = yield* sha256Hex(content.value);
    const actualBytes = textEncoder.encode(content.value).length;
    return {
      artifact: {
        ...rowToArtifact(meta),
        sha256: actualSha,
        sizeBytes: actualBytes,
      },
      content: content.value,
    } satisfies AgySpaceReadArtifactResult;
  });

  const writeArtifact = Effect.fn("AgySpaceService.writeArtifact")(function* (
    input: AgySpaceWriteArtifactInput,
  ) {
    return yield* writeLock.withPermits(1)(
      Effect.gen(function* () {
        const spaceRow = yield* loadSpaceRow(input.spaceId);
        if (spaceRow === null) {
          return yield* new AgySpaceNotFoundError({ spaceId: input.spaceId });
        }
        if (spaceRow.archived_at !== null) {
          return yield* new AgySpacePathError({
            relativePath: input.relativePath,
            reason: `Shared space "${input.spaceId}" is archived and read-only.`,
          });
        }
        const byteLength = textEncoder.encode(input.content).length;
        if (byteLength > AGY_SPACE_ARTIFACT_MAX_BYTES) {
          return yield* new AgySpaceSizeLimitError({
            relativePath: input.relativePath,
            byteLength,
            maxBytes: AGY_SPACE_ARTIFACT_MAX_BYTES,
          });
        }

        const { cleanRel, targetPath } = yield* assertNoSymlinkEscape(
          input.spaceId,
          input.relativePath,
          { ensureRootExists: true },
        );

        const existingRows = yield* db.sql<ArtifactRow>`
          SELECT id, space_id, relative_path, title, mime_type, size_bytes, sha256,
                 created_by_bot_id, created_by_swarm_id, updated_at
          FROM agy_space_artifacts
          WHERE space_id = ${input.spaceId} AND relative_path = ${cleanRel}
          LIMIT 1
        `.pipe(
          Effect.mapError(
            (cause) =>
              new AgySpaceError({ operation: "writeArtifactCheck", spaceId: input.spaceId, cause }),
          ),
        );
        const existing = existingRows[0] ?? null;
        if (input.expectedSha256 !== undefined) {
          const actualSha = existing?.sha256 ?? null;
          if (input.expectedSha256 !== actualSha) {
            return yield* new AgySpaceConflictError({
              relativePath: cleanRel,
              expectedSha256: input.expectedSha256,
              actualSha256: actualSha,
            });
          }
        }

        yield* writeFileStringAtomically({
          filePath: targetPath,
          contents: input.content,
        }).pipe(
          Effect.provideService(FileSystem.FileSystem, fs),
          Effect.provideService(Path.Path, path),
          Effect.mapError(
            (cause) =>
              new AgySpaceError({ operation: "writeArtifactFile", spaceId: input.spaceId, cause }),
          ),
        );

        const now = DateTime.formatIso(yield* DateTime.now);
        const sha256 = yield* sha256Hex(input.content);
        const id = existing?.id ?? `artifact:${yield* nextUuid()}`;
        const title = input.title ?? existing?.title ?? defaultArtifactTitle(cleanRel);
        const mimeType = input.mimeType ?? existing?.mime_type ?? inferMimeType(cleanRel);
        const createdByBotId =
          input.createdByBotId !== undefined
            ? input.createdByBotId
            : (existing?.created_by_bot_id ?? null);
        const createdBySwarmId =
          input.createdBySwarmId !== undefined
            ? input.createdBySwarmId
            : (existing?.created_by_swarm_id ?? null);

        yield* db
          .withTransaction(
            Effect.gen(function* () {
              yield* db.sql`
                INSERT INTO agy_space_artifacts (
                  id, space_id, relative_path, title, mime_type, size_bytes, sha256,
                  created_by_bot_id, created_by_swarm_id, updated_at
                ) VALUES (
                  ${id}, ${input.spaceId}, ${cleanRel}, ${title}, ${mimeType}, ${byteLength},
                  ${sha256}, ${createdByBotId}, ${createdBySwarmId}, ${now}
                )
                ON CONFLICT(space_id, relative_path) DO UPDATE SET
                  title = excluded.title,
                  mime_type = excluded.mime_type,
                  size_bytes = excluded.size_bytes,
                  sha256 = excluded.sha256,
                  created_by_bot_id = excluded.created_by_bot_id,
                  created_by_swarm_id = excluded.created_by_swarm_id,
                  updated_at = excluded.updated_at
              `;
              yield* db.sql`
                UPDATE agy_spaces SET updated_at = ${now} WHERE id = ${input.spaceId}
              `;
            }),
          )
          .pipe(
            Effect.mapError(
              (cause) =>
                new AgySpaceError({
                  operation: "writeArtifactMeta",
                  spaceId: input.spaceId,
                  cause,
                }),
            ),
          );

        return {
          artifact: {
            id,
            spaceId: input.spaceId,
            relativePath: cleanRel,
            title,
            mimeType,
            sizeBytes: byteLength,
            sha256,
            createdByBotId: createdByBotId as BotId | null,
            createdBySwarmId,
            updatedAt: now,
          },
          created: existing === null,
        } satisfies AgySpaceWriteArtifactResult;
      }),
    );
  });

  const deleteArtifact = Effect.fn("AgySpaceService.deleteArtifact")(function* (
    input: AgySpaceDeleteArtifactInput,
  ) {
    return yield* writeLock.withPermits(1)(
      Effect.gen(function* () {
        const spaceRow = yield* loadSpaceRow(input.spaceId);
        if (spaceRow === null) {
          return yield* new AgySpaceNotFoundError({ spaceId: input.spaceId });
        }
        if (spaceRow.archived_at !== null) {
          return yield* new AgySpacePathError({
            relativePath: input.relativePath,
            reason: `Shared space "${input.spaceId}" is archived and read-only.`,
          });
        }
        const { cleanRel, targetPath } = yield* assertNoSymlinkEscape(
          input.spaceId,
          input.relativePath,
        );
        const existingRows = yield* db.sql<ArtifactRow>`
          SELECT id, space_id, relative_path, title, mime_type, size_bytes, sha256,
                 created_by_bot_id, created_by_swarm_id, updated_at
          FROM agy_space_artifacts
          WHERE space_id = ${input.spaceId} AND relative_path = ${cleanRel}
          LIMIT 1
        `.pipe(
          Effect.mapError(
            (cause) =>
              new AgySpaceError({
                operation: "deleteArtifactCheck",
                spaceId: input.spaceId,
                cause,
              }),
          ),
        );
        const existing = existingRows[0] ?? null;
        if (input.expectedSha256 !== undefined) {
          const actualSha = existing?.sha256 ?? null;
          if (input.expectedSha256 !== actualSha) {
            return yield* new AgySpaceConflictError({
              relativePath: cleanRel,
              expectedSha256: input.expectedSha256,
              actualSha256: actualSha,
            });
          }
        }
        if (existing === null) {
          return {
            spaceId: input.spaceId,
            relativePath: cleanRel,
            deleted: false,
          } satisfies AgySpaceDeleteArtifactResult;
        }
        yield* fs.remove(targetPath, { force: true }).pipe(
          Effect.catchIf(
            (error) => error.reason._tag === "NotFound",
            () => Effect.void,
          ),
          Effect.mapError(
            (cause) =>
              new AgySpaceError({ operation: "deleteArtifactFile", spaceId: input.spaceId, cause }),
          ),
        );
        const now = DateTime.formatIso(yield* DateTime.now);
        yield* db
          .withTransaction(
            Effect.gen(function* () {
              yield* db.sql`
                DELETE FROM agy_space_artifacts
                WHERE space_id = ${input.spaceId} AND relative_path = ${cleanRel}
              `;
              yield* db.sql`
                UPDATE agy_spaces SET updated_at = ${now} WHERE id = ${input.spaceId}
              `;
            }),
          )
          .pipe(
            Effect.mapError(
              (cause) =>
                new AgySpaceError({
                  operation: "deleteArtifactMeta",
                  spaceId: input.spaceId,
                  cause,
                }),
            ),
          );
        return {
          spaceId: input.spaceId,
          relativePath: cleanRel,
          deleted: true,
        } satisfies AgySpaceDeleteArtifactResult;
      }),
    );
  });

  const buildPromptSection = Effect.fn("AgySpaceService.buildPromptSection")(function* (
    botId: BotId,
  ) {
    const { spaces } = yield* list({ botId, includeArchived: false });
    if (spaces.length === 0) return null;

    let latestUpdatedAt = spaces[0]!.updatedAt;
    const blocks: Array<string> = [];
    for (const space of spaces) {
      if (space.updatedAt > latestUpdatedAt) latestUpdatedAt = space.updatedAt;
      const artifactRows = yield* db.sql<
        Pick<ArtifactRow, "relative_path" | "title" | "updated_at">
      >`
        SELECT relative_path, title, updated_at
        FROM agy_space_artifacts
        WHERE space_id = ${space.id}
        ORDER BY updated_at DESC, relative_path ASC
        LIMIT ${SPACE_PROMPT_MAX_ARTIFACTS}
      `.pipe(
        Effect.mapError(
          (cause) =>
            new AgySpaceError({
              operation: "buildPromptSectionArtifacts",
              spaceId: space.id,
              cause,
            }),
        ),
      );
      const lines: Array<string> = [`### Space: ${space.name} (id=${quoteJsonString(space.id)})`];
      if (space.description.trim().length > 0) {
        lines.push(`Description: ${space.description.trim()}`);
      }
      if (space.sharedContext.trim().length > 0) {
        lines.push("", space.sharedContext.trim());
      }
      if (artifactRows.length > 0) {
        lines.push("", "Artifacts (use space_read / space_write):");
        for (const artifact of artifactRows) {
          if (artifact.updated_at > latestUpdatedAt) latestUpdatedAt = artifact.updated_at;
          lines.push(`- ${artifact.relative_path} (${artifact.title})`);
        }
      }
      blocks.push(lines.join("\n"));
    }

    const body = truncateUtf8(blocks.join("\n\n"), SPACE_PROMPT_MAX_BYTES);
    const text = [
      `<shared_space botId=${quoteJsonString(botId)}>`,
      "You are a member of the following shared multi-bot spaces. Use `space_list`, `space_read`, and `space_write` to collaborate on artifacts.",
      "",
      body,
      "</shared_space>",
    ].join("\n");
    return { text, updatedAt: latestUpdatedAt };
  });

  return AgySpaceService.of({
    list,
    get,
    upsert,
    delete: deleteSpace,
    isBotMember,
    readArtifact,
    writeArtifact,
    deleteArtifact,
    buildPromptSection,
  });
});

export const layer = Layer.effect(AgySpaceService, make);
