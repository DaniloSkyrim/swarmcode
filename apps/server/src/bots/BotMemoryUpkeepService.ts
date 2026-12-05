import { type BotRecord, type RunId, type ThreadId } from "@t3tools/contracts";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Semaphore from "effect/Semaphore";

import * as BotMemoryService from "./BotMemoryService.ts";

const RECENT_ACTIVITY_PATH = "topics/recent-activity.md";
const MEMORY_ARCHIVE_PATH = "topics/memory-archive.md";
const MEMORY_PATH = "MEMORY.md";
const MAX_RECENT_ACTIVITY_ENTRIES = 40;
const MEMORY_BYTE_BUDGET = 4_096;
const MAX_DURABLE_NOTE_CHARS = 500;
const ACTIVITY_ENTRY_BEGIN = "<!-- t3:bot-activity-entry -->";
const ACTIVITY_ENTRY_END = "<!-- /t3:bot-activity-entry -->";

const textEncoder = new TextEncoder();

type MemoryUpkeepBot = Pick<BotRecord, "id" | "memoryRoot" | "identityHash" | "rolePrompt">;

type TerminalRunStatus = "completed" | "failed";

export class BotMemoryUpkeepService extends Context.Service<
  BotMemoryUpkeepService,
  {
    /** Append a bounded activity entry and any explicitly marked durable notes; never fails. */
    readonly recordRunOutcome: (input: {
      readonly bot: MemoryUpkeepBot;
      readonly threadId: ThreadId;
      readonly runId?: RunId | undefined;
      readonly threadTitle: string;
      readonly projectTitle: string;
      readonly status: TerminalRunStatus;
      readonly summary: string;
      readonly linkedPrUrls?: ReadonlyArray<string> | undefined;
    }) => Effect.Effect<void>;
    /** Roll oldest memory bullets into the archive when MEMORY.md exceeds its budget; never fails. */
    readonly tidyMemory: (bot: MemoryUpkeepBot) => Effect.Effect<void>;
  }
>()("t3/bots/BotMemoryUpkeepService") {}

const byteLength = (value: string) => textEncoder.encode(value).length;

const boundedChars = (value: string, length: number) => Array.from(value).slice(0, length).join("");

const singleLine = (value: string, length = 300, fallback = "(none)") => {
  const cleaned = boundedChars(value.replace(/\s+/g, " ").trim(), length);
  return cleaned.length === 0 ? fallback : cleaned;
};

const normalizeNote = (value: string) => value.replace(/\s+/g, " ").trim().toLowerCase();

const ensureBlockSeparation = (current: string, block: string) => {
  const separator = current.endsWith("\n\n") ? "" : current.endsWith("\n") ? "\n" : "\n\n";
  return `${current}${separator}${block}\n`;
};

const appendMarkdownBlock = (current: string | null, emptyHeading: string, block: string) => {
  if (current === null || current.length === 0) return `${emptyHeading}\n\n${block}\n`;
  return ensureBlockSeparation(current, block);
};

const activityEntry = (
  input: {
    readonly threadId: ThreadId;
    readonly runId?: RunId | undefined;
    readonly threadTitle: string;
    readonly projectTitle: string;
    readonly status: TerminalRunStatus;
    readonly summary: string;
    readonly linkedPrUrls?: ReadonlyArray<string> | undefined;
  },
  at: string,
) => {
  const linkedPrUrls = Array.from(
    new Set(
      (input.linkedPrUrls ?? []).map((url) => singleLine(url, 500, "")).filter((url) => url !== ""),
    ),
  );
  const lines = [
    ACTIVITY_ENTRY_BEGIN,
    `## ${at} · ${input.status} · ${singleLine(input.threadTitle, 160)}`,
    `- project: ${singleLine(input.projectTitle, 160)}`,
    `- thread: ${input.threadId}`,
    ...(input.runId === undefined ? [] : [`- run: ${input.runId}`]),
    `- summary: ${singleLine(input.summary, 400)}`,
    ...(linkedPrUrls.length === 0 ? [] : [`- prs: ${linkedPrUrls.join(", ")}`]),
    ACTIVITY_ENTRY_END,
  ];
  return lines.join("\n");
};

const activityEntryRanges = (lines: ReadonlyArray<string>) => {
  const ranges: Array<{ readonly start: number; readonly end: number }> = [];
  for (let index = 0; index < lines.length; index += 1) {
    if (lines[index] !== ACTIVITY_ENTRY_BEGIN) continue;
    const endMarker = lines.indexOf(ACTIVITY_ENTRY_END, index + 1);
    if (endMarker === -1) continue;
    let end = endMarker;
    while (end + 1 < lines.length && lines[end + 1]?.trim() === "") end += 1;
    ranges.push({ start: index, end });
    index = end;
  }
  return ranges;
};

const pruneActivityContent = (content: string) => {
  const lines = content.split("\n");
  const ranges = activityEntryRanges(lines);
  const excess = ranges.length - MAX_RECENT_ACTIVITY_ENTRIES;
  if (excess <= 0) return content;
  const removed = new Array<boolean>(lines.length).fill(false);
  for (const range of ranges.slice(0, excess)) {
    for (let index = range.start; index <= range.end; index += 1) removed[index] = true;
  }
  return lines.filter((_, index) => removed[index] !== true).join("\n");
};

const activityContentHasRun = (content: string, runId: RunId) => {
  const lines = content.split("\n");
  return activityEntryRanges(lines).some((range) =>
    lines.slice(range.start, range.end + 1).some((line) => line.trim() === `- run: ${runId}`),
  );
};

const appendActivityEntry = (current: string | null, entry: string, runId: RunId | undefined) => {
  if (current !== null && runId !== undefined && activityContentHasRun(current, runId)) {
    return current;
  }
  return appendMarkdownBlock(current, "# Recent activity", entry);
};

const durableNotePatterns = [
  /^\s*(?:[-*+]\s*)?remember\s*[:-]\s*(\S.*)$/i,
  /^\s*(?:[-*+]\s*)?\[remember\]\s*[:-]?\s*(\S.*)$/i,
  /^\s*(?:[-*+]\s*)?(?:decision|decided)\s*[:-]\s*(\S.*)$/i,
  /^\s*(?:[-*+]\s*)?\[decision\]\s*[:-]?\s*(\S.*)$/i,
];

const noteFromMarkedLine = (line: string) => {
  for (const pattern of durableNotePatterns) {
    const match = line.match(pattern);
    if (match?.[1] !== undefined) {
      const note = boundedChars(match[1].replace(/\s+/g, " ").trim(), MAX_DURABLE_NOTE_CHARS);
      if (note.length > 0) return note;
    }
  }
  return null;
};

const MAX_CONFLICT_RETRIES = 3;

const extractDurableNotes = (summary: string) => {
  const notes: Array<string> = [];
  const seen = new Set<string>();
  let fenceChar: "`" | "~" | null = null;
  let fenceLen = 0;
  for (const line of summary.split(/\r?\n/)) {
    const trimmed = line.trimStart();
    if (fenceChar !== null) {
      const closeMatch = trimmed.match(/^(`{3,}|~{3,})\s*$/);
      if (
        closeMatch?.[1] !== undefined &&
        closeMatch[1][0] === fenceChar &&
        closeMatch[1].length >= fenceLen
      ) {
        fenceChar = null;
        fenceLen = 0;
      }
      continue;
    }
    const openMatch = trimmed.match(/^(`{3,}|~{3,})/);
    if (openMatch?.[1] !== undefined) {
      fenceChar = openMatch[1][0] as "`" | "~";
      fenceLen = openMatch[1].length;
      continue;
    }
    const note = noteFromMarkedLine(line);
    if (note === null) continue;
    const key = normalizeNote(note);
    if (seen.has(key)) continue;
    seen.add(key);
    notes.push(note);
  }
  return notes;
};

const memoryKeyFromLine = (line: string) => {
  const trimmed = line.trim();
  if (trimmed.length === 0) return null;
  const withoutBullet = trimmed.replace(/^[-*+]\s+/, "");
  const note = noteFromMarkedLine(withoutBullet) ?? withoutBullet;
  const key = normalizeNote(note);
  return key.length === 0 ? null : key;
};

const memoryContentWithDurableNotes = (current: string | null, notes: ReadonlyArray<string>) => {
  const existingKeys = new Set(
    (current ?? "").split("\n").flatMap((line) => {
      const key = memoryKeyFromLine(line);
      return key === null ? [] : [key];
    }),
  );
  const additions: Array<string> = [];
  for (const note of notes) {
    const key = normalizeNote(note);
    if (existingKeys.has(key)) continue;
    existingKeys.add(key);
    additions.push(note);
  }
  if (additions.length === 0) return current ?? "# Memory\n";
  return appendMarkdownBlock(current, "# Memory", additions.map((note) => `- ${note}`).join("\n"));
};

const isMemoryBulletLine = (line: string) => /^\s*[-*+]\s+\S/.test(line);

const planMemoryTidy = (content: string) => {
  const initialBytes = byteLength(content);
  if (initialBytes <= MEMORY_BYTE_BUDGET) {
    return { content, archivedLines: [] as ReadonlyArray<string> };
  }
  const lines = content.split("\n");
  const lineByteLengths = lines.map((line) => byteLength(line));
  const removeIndexes = new Set<number>();
  let remainingBytes = initialBytes;
  let remainingLines = lines.length;

  const markRemoved = (index: number) => {
    removeIndexes.add(index);
    remainingBytes -= lineByteLengths[index]! + (remainingLines > 1 ? 1 : 0);
    remainingLines -= 1;
  };

  for (let index = 0; index < lines.length; index += 1) {
    if (remainingBytes <= MEMORY_BYTE_BUDGET) break;
    if (!isMemoryBulletLine(lines[index]!)) continue;
    markRemoved(index);
  }
  // If oversized non-bullet prose still exceeds budget, archive oldest non-heading prose lines.
  for (let index = 0; index < lines.length; index += 1) {
    if (remainingBytes <= MEMORY_BYTE_BUDGET) break;
    if (removeIndexes.has(index)) continue;
    const trimmed = lines[index]!.trim();
    if (trimmed.length === 0 || trimmed.startsWith("#")) continue;
    markRemoved(index);
  }
  return {
    content: lines.filter((_, index) => !removeIndexes.has(index)).join("\n"),
    archivedLines: lines.filter((_, index) => removeIndexes.has(index)),
  };
};

const appendArchiveEntries = (
  current: string | null,
  archivedLines: ReadonlyArray<string>,
  at: string,
) => {
  const existingKeys = new Set(
    (current ?? "").split("\n").flatMap((line) => {
      const key = memoryKeyFromLine(line);
      return key === null ? [] : [key];
    }),
  );
  const additions: Array<string> = [];
  for (const line of archivedLines) {
    const key = memoryKeyFromLine(line);
    if (key === null || existingKeys.has(key)) continue;
    existingKeys.add(key);
    additions.push(line);
  }
  if (additions.length === 0) return current ?? "# Memory archive\n";
  return appendMarkdownBlock(
    current,
    "# Memory archive",
    [`## Archived ${at}`, ...additions].join("\n"),
  );
};

const make = Effect.gen(function* () {
  const memory = yield* BotMemoryService.BotMemoryService;
  const upkeepLock = yield* Semaphore.make(1);

  const writeTransformedFile = Effect.fnUntraced(function* (
    bot: MemoryUpkeepBot,
    relativePath: string,
    transform: (current: string | null) => string,
  ) {
    for (let attempt = 1; ; attempt += 1) {
      const current = yield* memory.readFile(bot, relativePath);
      const content = transform(current?.content ?? null);
      if (current !== null && content === current.content) return current;
      const result = yield* memory
        .writeFile(bot, {
          relativePath,
          content,
          expectedSha256: current?.sha256 ?? null,
        })
        .pipe(
          Effect.catchTags({
            BotMemoryConflictError: (error) =>
              attempt < MAX_CONFLICT_RETRIES ? Effect.succeed(null) : Effect.fail(error),
          }),
        );
      if (result !== null) return result;
    }
  });

  const logFailure = (operation: string, bot: MemoryUpkeepBot) => (error: unknown) =>
    Effect.logWarning("Bot memory upkeep failed", {
      operation,
      botId: bot.id,
      error,
    });

  const recordRunOutcomeUnsafe = Effect.fnUntraced(function* (
    input: Parameters<BotMemoryUpkeepService["Service"]["recordRunOutcome"]>[0],
  ) {
    yield* upkeepLock.withPermits(1)(
      Effect.gen(function* () {
        const at = DateTime.formatIso(yield* DateTime.now);
        yield* writeTransformedFile(input.bot, RECENT_ACTIVITY_PATH, (current) =>
          pruneActivityContent(appendActivityEntry(current, activityEntry(input, at), input.runId)),
        ).pipe(Effect.catch(logFailure("recordRunOutcome.activity", input.bot)));

        const notes = extractDurableNotes(input.summary);
        if (notes.length === 0) return;
        yield* writeTransformedFile(input.bot, MEMORY_PATH, (current) =>
          memoryContentWithDurableNotes(current, notes),
        ).pipe(Effect.catch(logFailure("recordRunOutcome.memory", input.bot)));
      }),
    );
  });

  const tidyMemoryUnsafe = Effect.fnUntraced(function* (bot: MemoryUpkeepBot) {
    yield* upkeepLock.withPermits(1)(
      Effect.gen(function* () {
        for (let attempt = 1; ; attempt += 1) {
          const current = yield* memory.readFile(bot, MEMORY_PATH);
          if (current === null) return;
          const plan = planMemoryTidy(current.content);
          if (plan.archivedLines.length === 0 || plan.content === current.content) return;
          const at = DateTime.formatIso(yield* DateTime.now);
          yield* writeTransformedFile(bot, MEMORY_ARCHIVE_PATH, (archive) =>
            appendArchiveEntries(archive, plan.archivedLines, at),
          );
          const written = yield* memory
            .writeFile(bot, {
              relativePath: MEMORY_PATH,
              content: plan.content,
              expectedSha256: current.sha256,
            })
            .pipe(
              Effect.catchTags({
                BotMemoryConflictError: (error) =>
                  attempt < MAX_CONFLICT_RETRIES ? Effect.succeed(null) : Effect.fail(error),
              }),
            );
          if (written !== null) return;
        }
      }),
    );
  });

  return BotMemoryUpkeepService.of({
    recordRunOutcome: Effect.fn("BotMemoryUpkeepService.recordRunOutcome")(function* (input) {
      yield* recordRunOutcomeUnsafe(input);
    }),

    tidyMemory: Effect.fn("BotMemoryUpkeepService.tidyMemory")(function* (bot) {
      yield* tidyMemoryUnsafe(bot).pipe(Effect.catch(logFailure("tidyMemory", bot)));
    }),
  });
});

export const layer = Layer.effect(BotMemoryUpkeepService, make);
