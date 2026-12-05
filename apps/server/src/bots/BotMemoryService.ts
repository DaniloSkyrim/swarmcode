import * as HostProcess from "@t3tools/shared/HostProcess";
import {
  BOT_IDENTITY_MAX_BYTES,
  BOT_MEMORY_FILE_MAX_BYTES,
  BOT_PLAYBOOK_MAX_BYTES,
  BotPlaybookId,
  type BotMemoryFile,
  type BotMemoryFileKind,
  type BotPlaybook,
  type BotPlaybookSaveInput,
  type BotRecord,
} from "@t3tools/contracts";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Digest from "effect/crypto/Digest";
import * as Effect from "effect/Effect";
import * as Hex from "effect/encoding/Hex";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";

import { writeFileStringAtomically } from "@t3tools/shared/atomicWrite";

const BOT_MEMORY_CONTEXT_MEMORY_BYTES = 12_000;
const BOT_MEMORY_FILE_PATH_PATTERN =
  /^(?:IDENTITY\.md|MEMORY\.md|(?:topics|playbooks)\/[a-z0-9][a-z0-9-_]{0,63}\.md)$/;
const MEMORY_FILE_SLUG_PATTERN = /^[a-z0-9][a-z0-9-_]{0,63}\.md$/;
const TRUNCATED_MEMORY_NOTICE = "\n\n[Memory truncated]";

export class BotMemoryPathError extends Schema.TaggedError<
  BotMemoryPathError,
  { readonly brand: unique symbol }
>()("BotMemoryPathError", { relativePath: Schema.String }) {
  override get message(): string {
    return "That bot memory path is not allowed.";
  }
}

export class BotMemoryConflictError extends Schema.TaggedError<
  BotMemoryConflictError,
  { readonly brand: unique symbol }
>()("BotMemoryConflictError", {
  relativePath: Schema.String,
  expectedSha256: Schema.NullOr(Schema.String),
  actualSha256: Schema.NullOr(Schema.String),
}) {
  override get message(): string {
    return "The bot memory file changed since it was read.";
  }
}

export class BotMemorySizeLimitError extends Schema.TaggedError<
  BotMemorySizeLimitError,
  { readonly brand: unique symbol }
>()("BotMemorySizeLimitError", {
  relativePath: Schema.String,
  byteLength: Schema.Int,
  maxBytes: Schema.Int,
}) {
  override get message(): string {
    return `${this.relativePath} exceeds the ${Math.floor(this.maxBytes / 1024)} KiB size limit (${this.byteLength} bytes).`;
  }
}

export class BotMemoryIoError extends Schema.TaggedError<
  BotMemoryIoError,
  { readonly brand: unique symbol }
>()("BotMemoryIoError", {
  operation: Schema.String,
  relativePath: Schema.optional(Schema.String),
  cause: Schema.Defect(),
}) {
  override get message(): string {
    return "A bot memory file operation failed.";
  }
}

type BotMemoryError =
  | BotMemoryPathError
  | BotMemoryConflictError
  | BotMemorySizeLimitError
  | BotMemoryIoError;

type MemoryBot = Pick<BotRecord, "id" | "memoryRoot" | "identityHash" | "rolePrompt">;

export interface BotPromptSections {
  readonly identity: { readonly content: string; readonly updatedAt: string };
  readonly memory: { readonly content: string; readonly updatedAt: string };
}

export class BotMemoryService extends Context.Service<
  BotMemoryService,
  {
    readonly readFile: (
      bot: MemoryBot,
      relativePath: string,
    ) => Effect.Effect<BotMemoryFile | null, BotMemoryPathError | BotMemoryIoError>;
    readonly writeFile: (
      bot: MemoryBot,
      input: {
        readonly relativePath: string;
        readonly content: string;
        readonly expectedSha256?: string | null | undefined;
      },
    ) => Effect.Effect<BotMemoryFile, BotMemoryError>;
    readonly deleteFile: (
      bot: MemoryBot,
      relativePath: string,
      options?: { readonly expectedSha256?: string | null | undefined },
    ) => Effect.Effect<boolean, BotMemoryPathError | BotMemoryConflictError | BotMemoryIoError>;
    readonly evictCache: (bot: Pick<BotRecord, "memoryRoot">) => Effect.Effect<void>;
    readonly listFiles: (
      bot: MemoryBot,
    ) => Effect.Effect<ReadonlyArray<BotMemoryFile>, BotMemoryPathError | BotMemoryIoError>;
    /** Writes the record's role prompt as IDENTITY.md, replacing the previous standing identity. */
    readonly syncIdentity: (bot: MemoryBot) => Effect.Effect<BotMemoryFile, BotMemoryError>;
    /** True when IDENTITY.md is absent or no longer hashes to the record's identity hash. */
    readonly identityDrift: (
      bot: MemoryBot,
    ) => Effect.Effect<boolean, BotMemoryPathError | BotMemoryIoError>;
    readonly savePlaybook: (
      bot: MemoryBot,
      input: Omit<BotPlaybookSaveInput, "botId"> & {
        readonly botId?: BotRecord["id"] | undefined;
      },
    ) => Effect.Effect<BotPlaybook, BotMemoryError>;
    readonly listPlaybooks: (
      bot: MemoryBot,
    ) => Effect.Effect<ReadonlyArray<BotPlaybook>, BotMemoryPathError | BotMemoryIoError>;
    /** Concise identity and durable memory context for a turn involving this bot. */
    readonly buildBotPromptContext: (
      bot: MemoryBot,
    ) => Effect.Effect<string, BotMemoryPathError | BotMemoryIoError>;
    /** Granular identity and memory prompt sections for prompt-cache-preserving appContext blocks. */
    readonly buildBotPromptSections: (
      bot: MemoryBot,
    ) => Effect.Effect<BotPromptSections, BotMemoryPathError | BotMemoryIoError>;
  }
>()("t3/bots/BotMemoryService") {}

const memoryKind = (relativePath: string): BotMemoryFileKind | null => {
  if (relativePath === "IDENTITY.md") return "identity";
  if (relativePath === "MEMORY.md") return "memory";
  if (relativePath.startsWith("topics/")) return "topic";
  if (relativePath.startsWith("playbooks/")) return "playbook";
  return null;
};

const ioError = (operation: string, relativePath?: string) => (cause: unknown) =>
  new BotMemoryIoError({
    operation,
    ...(relativePath === undefined ? {} : { relativePath }),
    cause,
  });

const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder();

const maxBytesForPath = (relativePath: string): number => {
  if (relativePath === "IDENTITY.md") return BOT_IDENTITY_MAX_BYTES;
  if (relativePath.startsWith("playbooks/")) return BOT_PLAYBOOK_MAX_BYTES;
  return BOT_MEMORY_FILE_MAX_BYTES;
};

const enforceSizeLimit = (relativePath: string, content: string) => {
  const byteLength = textEncoder.encode(content).length;
  const maxBytes = maxBytesForPath(relativePath);
  if (byteLength > maxBytes) {
    return Effect.fail(new BotMemorySizeLimitError({ relativePath, byteLength, maxBytes }));
  }
  return Effect.void;
};

const truncateUtf8 = (content: string, byteBudget: number) => {
  const bytes = textEncoder.encode(content);
  if (bytes.length <= byteBudget) return content;
  const noticeBytes = textEncoder.encode(TRUNCATED_MEMORY_NOTICE);
  let end = Math.max(0, byteBudget - noticeBytes.length);
  // Step back past any UTF-8 continuation bytes so slicing never splits a multi-byte codepoint.
  while (end > 0 && end < bytes.length && (bytes[end]! & 0xc0) === 0x80) {
    end -= 1;
  }
  return `${textDecoder.decode(bytes.slice(0, end))}${TRUNCATED_MEMORY_NOTICE}`;
};

const playbookSlugFromPath = (relativePath: string) =>
  relativePath.slice("playbooks/".length, -".md".length);

const serializePlaybook = (input: {
  readonly title: string;
  readonly description?: string | null | undefined;
  readonly content: string;
}) =>
  [
    "---",
    `title: ${JSON.stringify(input.title)}`,
    `description: ${JSON.stringify(input.description ?? null)}`,
    "---",
    "",
    input.content,
  ].join("\n");

const parsePlaybook = (
  bot: MemoryBot,
  slug: string,
  relativePath: string,
  raw: string,
  updatedAt: string,
): BotPlaybook => {
  const frontmatter = raw.match(/^---\ntitle: (.*)\ndescription: (.*)\n---\n\n([\s\S]*)$/);
  if (frontmatter !== null) {
    try {
      const title = JSON.parse(frontmatter[1]!) as unknown;
      const description = JSON.parse(frontmatter[2]!) as unknown;
      if (typeof title === "string" && (typeof description === "string" || description === null)) {
        return {
          id: BotPlaybookId.make(`bot-playbook:${bot.id}:${slug}`),
          slug,
          title,
          description,
          relativePath,
          content: frontmatter[3]!,
          updatedAt,
        };
      }
    } catch {
      // A hand-edited playbook is still usable as plain markdown.
    }
  }
  return {
    id: BotPlaybookId.make(`bot-playbook:${bot.id}:${slug}`),
    slug,
    title: slug,
    description: null,
    relativePath,
    content: raw,
    updatedAt,
  };
};

const make = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const digest = yield* Digest.Digest;
  const writeLock = yield* Semaphore.make(1);
  const identityHashCache = new Map<
    string,
    { readonly statKey: string; readonly sha256: string }
  >();

  const IDENTITY_STAT_CACHE_GRACE_MS = 2_000;
  const identityStatKey = (info: FileSystem.File.Info, observedAtMs: number): string | null => {
    if (Option.isNone(info.mtime)) return null;
    const mtimeMs = info.mtime.value.getTime();
    // Skip caching until mtime is past coarse kernel timer and filesystem granularity (up to 2s).
    if (observedAtMs - mtimeMs < IDENTITY_STAT_CACHE_GRACE_MS) return null;
    const ino = Option.getOrElse(info.ino, () => -1n);
    return `${info.dev}:${ino}:${info.size}:${mtimeMs}`;
  };

  const cacheIdentityHash = (target: string, statKey: string | null, hash: string) => {
    if (statKey === null) {
      identityHashCache.delete(target);
      return;
    }
    if (identityHashCache.size >= 256 && !identityHashCache.has(target)) {
      identityHashCache.clear();
    }
    identityHashCache.set(target, { statKey, sha256: hash });
  };

  const appName =
    (yield* HostProcess.Environment).T3CODE_APP_FLAVOR === "r3" ? "R3 Code" : "T3 Code";

  const sha256 = Effect.fnUntraced(function* (content: string) {
    return yield* digest
      .digest(Digest.sha256, textEncoder.encode(content))
      .pipe(Effect.map(Hex.encode), Effect.mapError(ioError("hash")));
  });

  const validateRelativePath = (relativePath: string) =>
    BOT_MEMORY_FILE_PATH_PATTERN.test(relativePath)
      ? Effect.void
      : Effect.fail(new BotMemoryPathError({ relativePath }));

  const targetPath = (bot: MemoryBot, relativePath: string) =>
    path.resolve(bot.memoryRoot, ...relativePath.split("/"));

  const symlinkStatus = (target: string) =>
    fs.lstat(target).pipe(
      Effect.map((info) => info.type === "SymbolicLink"),
      Effect.catchIf(
        (error) => error.reason._tag === "NotFound",
        () => Effect.succeed(false),
      ),
    );

  const resolveTarget = Effect.fnUntraced(function* (bot: MemoryBot, relativePath: string) {
    yield* validateRelativePath(relativePath);
    const target = targetPath(bot, relativePath);
    const root = path.resolve(bot.memoryRoot);
    if (target !== root && !target.startsWith(`${root}${path.sep}`)) {
      return yield* new BotMemoryPathError({ relativePath });
    }
    if (yield* symlinkStatus(target).pipe(Effect.mapError(ioError("stat", relativePath)))) {
      return yield* new BotMemoryPathError({ relativePath });
    }
    const parent = path.dirname(target);
    if (
      parent !== root &&
      (yield* symlinkStatus(parent).pipe(Effect.mapError(ioError("stat", relativePath))))
    ) {
      return yield* new BotMemoryPathError({ relativePath });
    }
    return target;
  });

  const fileTime = (mtime: Option.Option<Date>) =>
    Option.match(mtime, {
      onNone: () => "1970-01-01T00:00:00.000Z",
      onSome: (value) => value.toISOString(),
    });

  const atomicWrite = (filePath: string, contents: string) =>
    writeFileStringAtomically({ filePath, contents }).pipe(
      Effect.provideService(FileSystem.FileSystem, fs),
      Effect.provideService(Path.Path, path),
    );

  const readFileAt = Effect.fnUntraced(function* (
    bot: MemoryBot,
    relativePath: string,
    target: string,
  ) {
    const stat = yield* fs.stat(target).pipe(
      Effect.asSome,
      Effect.catchIf(
        (error) => error.reason._tag === "NotFound",
        () => Effect.succeedNone,
      ),
      Effect.mapError(ioError("read", relativePath)),
    );
    if (Option.isNone(stat)) return null;
    const content = yield* fs
      .readFileString(target)
      .pipe(Effect.mapError(ioError("read", relativePath)));
    const kind = memoryKind(relativePath);
    if (kind === null)
      return yield* Effect.die(new Error("Validated bot memory path had no kind."));
    return {
      relativePath,
      kind,
      content,
      sha256: yield* sha256(content),
      updatedAt: fileTime(stat.value.mtime),
    } satisfies BotMemoryFile;
  });

  const readFile: BotMemoryService["Service"]["readFile"] = Effect.fn("BotMemoryService.readFile")(
    function* (bot, relativePath) {
      const target = yield* resolveTarget(bot, relativePath);
      return yield* readFileAt(bot, relativePath, target);
    },
  );

  const listExistingFiles = Effect.fnUntraced(
    function* (bot: MemoryBot) {
      const root = path.resolve(bot.memoryRoot);
      const rootExists = yield* fs.exists(root);
      if (!rootExists) return [];
      const entries: Array<{ readonly relativePath: string }> = [];
      for (const name of ["IDENTITY.md", "MEMORY.md"]) {
        if (yield* fs.exists(path.join(root, name))) {
          entries.push({ relativePath: name });
        }
      }
      for (const directory of ["topics", "playbooks"]) {
        const directoryPath = path.join(root, directory);
        const stat = yield* fs.lstat(directoryPath).pipe(
          Effect.asSome,
          Effect.catchIf(
            (error) => error.reason._tag === "NotFound",
            () => Effect.succeedNone,
          ),
        );
        if (Option.isNone(stat) || stat.value.type !== "Directory") continue;
        const names = yield* fs.readDirectory(directoryPath);
        for (const name of names.sort()) {
          if (!MEMORY_FILE_SLUG_PATTERN.test(name)) continue;
          entries.push({ relativePath: `${directory}/${name}` });
        }
      }
      return entries;
    },
    (effect) => effect.pipe(Effect.mapError(ioError("list"))),
  );

  const readPlaybookFile = Effect.fnUntraced(function* (
    bot: MemoryBot,
    file: { readonly relativePath: string },
  ) {
    const memoryFile = yield* readFile(bot, file.relativePath);
    if (memoryFile === null) return null;
    return parsePlaybook(
      bot,
      playbookSlugFromPath(file.relativePath),
      file.relativePath,
      memoryFile.content,
      memoryFile.updatedAt,
    );
  });

  return BotMemoryService.of({
    readFile,

    writeFile: Effect.fn("BotMemoryService.writeFile")(function* (bot, input) {
      return yield* writeLock.withPermits(1)(
        Effect.gen(function* () {
          const target = yield* resolveTarget(bot, input.relativePath);
          yield* enforceSizeLimit(input.relativePath, input.content);
          const current = yield* readFileAt(bot, input.relativePath, target);
          if (
            input.expectedSha256 !== undefined &&
            input.expectedSha256 !== (current?.sha256 ?? null)
          ) {
            return yield* new BotMemoryConflictError({
              relativePath: input.relativePath,
              expectedSha256: input.expectedSha256,
              actualSha256: current?.sha256 ?? null,
            });
          }
          yield* atomicWrite(target, input.content).pipe(
            Effect.mapError(ioError("write", input.relativePath)),
          );
          if (input.relativePath === "IDENTITY.md") identityHashCache.delete(target);
          const written = yield* readFileAt(bot, input.relativePath, target);
          if (written === null) {
            return yield* new BotMemoryIoError({
              operation: "write",
              relativePath: input.relativePath,
              cause: new Error("The memory file was missing after its write."),
            });
          }
          return written;
        }),
      );
    }),

    deleteFile: Effect.fn("BotMemoryService.deleteFile")(function* (bot, relativePath, options) {
      return yield* writeLock.withPermits(1)(
        Effect.gen(function* () {
          const target = yield* resolveTarget(bot, relativePath);
          if (options?.expectedSha256 !== undefined) {
            const current = yield* readFileAt(bot, relativePath, target);
            if (options.expectedSha256 !== (current?.sha256 ?? null)) {
              return yield* new BotMemoryConflictError({
                relativePath,
                expectedSha256: options.expectedSha256,
                actualSha256: current?.sha256 ?? null,
              });
            }
          }
          if (relativePath === "IDENTITY.md") identityHashCache.delete(target);
          return yield* fs.remove(target).pipe(
            Effect.as(true),
            Effect.catchIf(
              (error) => error.reason._tag === "NotFound",
              () => Effect.succeed(false),
            ),
            Effect.mapError(ioError("delete", relativePath)),
          );
        }),
      );
    }),

    evictCache: Effect.fn("BotMemoryService.evictCache")((bot) =>
      Effect.sync(() => {
        identityHashCache.delete(path.resolve(bot.memoryRoot, "IDENTITY.md"));
      }),
    ),

    listFiles: Effect.fn("BotMemoryService.listFiles")(function* (bot) {
      const entries = yield* listExistingFiles(bot);
      const files = yield* Effect.forEach(entries, (entry) => readFile(bot, entry.relativePath));
      return files.flatMap((file) => (file === null ? [] : [file]));
    }),

    syncIdentity: Effect.fn("BotMemoryService.syncIdentity")(function* (bot) {
      return yield* writeLock.withPermits(1)(
        Effect.gen(function* () {
          const relativePath = "IDENTITY.md";
          const target = yield* resolveTarget(bot, relativePath);
          yield* atomicWrite(target, bot.rolePrompt).pipe(
            Effect.mapError(ioError("write", relativePath)),
          );
          identityHashCache.delete(target);
          const written = yield* readFileAt(bot, relativePath, target);
          if (written === null) {
            return yield* new BotMemoryIoError({
              operation: "write",
              relativePath,
              cause: new Error("The identity file was missing after its write."),
            });
          }
          return written;
        }),
      );
    }),

    identityDrift: Effect.fn("BotMemoryService.identityDrift")(function* (bot) {
      const relativePath = "IDENTITY.md";
      const target = targetPath(bot, relativePath);
      const root = path.resolve(bot.memoryRoot);
      if (target !== root && !target.startsWith(`${root}${path.sep}`)) {
        return yield* new BotMemoryPathError({ relativePath });
      }
      const observedAtMs = yield* Clock.currentTimeMillis;
      const info = yield* fs.lstat(target).pipe(
        Effect.asSome,
        Effect.catchIf(
          (error) => error.reason._tag === "NotFound",
          () => Effect.succeedNone,
        ),
        Effect.mapError(ioError("stat", relativePath)),
      );
      if (Option.isNone(info)) {
        identityHashCache.delete(target);
        return true;
      }
      if (info.value.type === "SymbolicLink") {
        return yield* new BotMemoryPathError({ relativePath });
      }
      const statKey = identityStatKey(info.value, observedAtMs);
      if (statKey !== null) {
        const cached = identityHashCache.get(target);
        if (cached !== undefined && cached.statKey === statKey) {
          return cached.sha256 !== bot.identityHash;
        }
      }
      const content = yield* fs.readFileString(target).pipe(
        Effect.asSome,
        Effect.catchIf(
          (error) => error.reason._tag === "NotFound",
          () => Effect.succeedNone,
        ),
        Effect.mapError(ioError("read", relativePath)),
      );
      if (Option.isNone(content)) {
        identityHashCache.delete(target);
        return true;
      }
      const hash = yield* sha256(content.value);
      cacheIdentityHash(target, statKey, hash);
      return hash !== bot.identityHash;
    }),

    savePlaybook: Effect.fn("BotMemoryService.savePlaybook")(function* (bot, input) {
      const relativePath = `playbooks/${input.slug}.md`;
      const file = yield* writeLock.withPermits(1)(
        Effect.gen(function* () {
          const target = yield* resolveTarget(bot, relativePath);
          const current = yield* readFileAt(bot, relativePath, target);
          if (
            input.expectedSha256 !== undefined &&
            input.expectedSha256 !== (current?.sha256 ?? null)
          ) {
            return yield* new BotMemoryConflictError({
              relativePath,
              expectedSha256: input.expectedSha256,
              actualSha256: current?.sha256 ?? null,
            });
          }
          const raw = serializePlaybook(input);
          yield* enforceSizeLimit(relativePath, raw);
          yield* atomicWrite(target, raw).pipe(Effect.mapError(ioError("write", relativePath)));
          const written = yield* readFileAt(bot, relativePath, target);
          if (written === null) {
            return yield* new BotMemoryIoError({
              operation: "write",
              relativePath,
              cause: new Error("The playbook was missing after its write."),
            });
          }
          return written;
        }),
      );
      const playbook = parsePlaybook(bot, input.slug, relativePath, file.content, file.updatedAt);
      return playbook;
    }),

    listPlaybooks: Effect.fn("BotMemoryService.listPlaybooks")(function* (bot) {
      const entries = (yield* listExistingFiles(bot)).filter((entry) =>
        entry.relativePath.startsWith("playbooks/"),
      );
      const playbooks = yield* Effect.forEach(entries, (entry) => readPlaybookFile(bot, entry));
      return playbooks.flatMap((playbook) => (playbook === null ? [] : [playbook]));
    }),

    buildBotPromptContext: Effect.fn("BotMemoryService.buildBotPromptContext")(function* (bot) {
      const memoryRoot = path.resolve(bot.memoryRoot);
      const identity = yield* readFile(bot, "IDENTITY.md");
      const memory = yield* readFile(bot, "MEMORY.md");
      const entries = yield* listExistingFiles(bot);
      const topics = entries
        .map((entry) => entry.relativePath)
        .filter((relativePath) => relativePath.startsWith("topics/"));
      const playbooks = entries
        .map((entry) => entry.relativePath)
        .filter((relativePath) => relativePath.startsWith("playbooks/"));
      const sections = [
        "## Bot identity",
        `You are a bot running inside ${appName}.`,
        truncateUtf8(identity?.content ?? bot.rolePrompt, BOT_IDENTITY_MAX_BYTES),
        "",
        "## Bot memory and playbook paths",
        `Memory root: ${memoryRoot}`,
        `Playbooks directory: ${path.join(memoryRoot, "playbooks")}`,
        "Use `bot_memory_read` and `bot_playbook_list` or read directly from the paths above.",
        "Never search `~` or `$HOME` for bot memory or playbooks. If a file is missing, report it.",
        "",
        "## Always-loaded memory",
        memory === null ? "(none)" : truncateUtf8(memory.content, BOT_MEMORY_CONTEXT_MEMORY_BYTES),
        "",
        "## Memory upkeep",
        "`MEMORY.md` is auto-loaded every turn; `topics/recent-activity.md` tracks recent managed runs.",
        "When you learn durable user preferences, repo quirks, or key decisions, persist them with `bot_memory_write`.",
        "",
        "## Available memory files",
        topics.length === 0 ? "Topics: none" : `Topics: ${topics.join(", ")}`,
        playbooks.length === 0 ? "Playbooks: none" : `Playbooks: ${playbooks.join(", ")}`,
      ];
      return sections.join("\n");
    }),

    buildBotPromptSections: Effect.fn("BotMemoryService.buildBotPromptSections")(function* (bot) {
      const memoryRoot = path.resolve(bot.memoryRoot);
      const identity = yield* readFile(bot, "IDENTITY.md");
      const memory = yield* readFile(bot, "MEMORY.md");
      const entries = yield* listExistingFiles(bot);
      const topics = entries
        .map((entry) => entry.relativePath)
        .filter((relativePath) => relativePath.startsWith("topics/"));
      const playbooks = entries
        .map((entry) => entry.relativePath)
        .filter((relativePath) => relativePath.startsWith("playbooks/"));
      const identityContent = [
        "## Bot identity",
        `You are a bot running inside ${appName}.`,
        truncateUtf8(identity?.content ?? bot.rolePrompt, BOT_IDENTITY_MAX_BYTES),
        "",
        "## Bot memory and playbook paths",
        `Memory root: ${memoryRoot}`,
        `Playbooks directory: ${path.join(memoryRoot, "playbooks")}`,
        "Use `bot_memory_read` and `bot_playbook_list` or read directly from the paths above.",
        "Never search `~` or `$HOME` for bot memory or playbooks. If a file is missing, report it.",
        "",
        "## Memory upkeep",
        "`MEMORY.md` is auto-loaded every turn; `topics/recent-activity.md` tracks recent managed runs.",
        "When you learn durable user preferences, repo quirks, or key decisions, persist them with `bot_memory_write`.",
      ].join("\n");
      const memoryContent = [
        "## Always-loaded memory",
        memory === null ? "(none)" : truncateUtf8(memory.content, BOT_MEMORY_CONTEXT_MEMORY_BYTES),
        "",
        "## Available memory files",
        topics.length === 0 ? "Topics: none" : `Topics: ${topics.join(", ")}`,
        playbooks.length === 0 ? "Playbooks: none" : `Playbooks: ${playbooks.join(", ")}`,
      ].join("\n");
      return {
        identity: {
          content: identityContent,
          updatedAt: identity?.updatedAt ?? "1970-01-01T00:00:00.000Z",
        },
        memory: {
          content: memoryContent,
          updatedAt: memory?.updatedAt ?? "1970-01-01T00:00:00.000Z",
        },
      } satisfies BotPromptSections;
    }),
  });
});

export const layer = Layer.effect(BotMemoryService, make);
