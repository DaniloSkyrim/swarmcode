import {
  AgyWorkflowStep,
  type AgyPlaybookRollbackInput,
  type AgyPlaybookRollbackResult,
  type AgyPlaybookSaveVersionInput,
  type AgyPlaybookSaveVersionResult,
  type AgyPlaybookVersion,
  type AgyPlaybookVersionCreatedBy,
  type AgyPlaybookVersionsListInput,
  type AgyPlaybookVersionsListResult,
  type AgyWorkflowUpdateStepsInput,
  type AgyWorkflowUpdateStepsResult,
  type BotId,
} from "@t3tools/contracts";
import * as Context from "effect/Context";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";

import * as BotMemoryService from "../../bots/BotMemoryService.ts";
import * as BotStore from "../../bots/BotStore.ts";
import * as AgyDatabase from "../AgyDatabase.ts";

const DEFAULT_VERSIONS_LIMIT = 50;
const encodeJsonUnknown = Schema.encodeUnknownEffect(Schema.fromJsonString(Schema.Unknown));

export class AgyPlaybookVersionError extends Schema.TaggedError<AgyPlaybookVersionError>()(
  "AgyPlaybookVersionError",
  {
    operation: Schema.String,
    botId: Schema.optional(Schema.String),
    playbookSlug: Schema.optional(Schema.String),
    cause: Schema.Defect(),
  },
) {
  override get message(): string {
    return "Failed to access bot playbook version history.";
  }
}

export class AgyPlaybookVersionNotFoundError extends Schema.TaggedError<AgyPlaybookVersionNotFoundError>()(
  "AgyPlaybookVersionNotFoundError",
  {
    botId: Schema.String,
    playbookSlug: Schema.String,
    version: Schema.optional(Schema.Number),
  },
) {
  override get message(): string {
    return this.version === undefined
      ? `Playbook "${this.playbookSlug}" was not found.`
      : `Playbook "${this.playbookSlug}" version v${this.version} was not found.`;
  }
}

interface PlaybookVersionRow {
  readonly id: string;
  readonly bot_id: string;
  readonly playbook_slug: string;
  readonly version: number;
  readonly title: string;
  readonly description: string | null;
  readonly content: string;
  readonly steps_json: string | null;
  readonly change_note: string | null;
  readonly created_by: string;
  readonly created_at: string;
}

const decodeWorkflowStepOption = Schema.decodeUnknownOption(AgyWorkflowStep);

function parseStepsJson(json: string | null): ReadonlyArray<AgyWorkflowStep> | null {
  if (json === null) return null;
  try {
    const parsed = JSON.parse(json) as unknown;
    if (!Array.isArray(parsed)) return null;
    const validSteps: Array<AgyWorkflowStep> = [];
    for (const entry of parsed) {
      const decoded = decodeWorkflowStepOption(entry);
      if (Option.isSome(decoded)) {
        validSteps.push(decoded.value);
      }
    }
    return validSteps;
  } catch {
    return null;
  }
}

function normalizeCreatedBy(raw: string | null | undefined): AgyPlaybookVersionCreatedBy {
  if (raw === "user" || raw === "bot" || raw === "swarm_distill") {
    return raw;
  }
  return "bot";
}

function rowToVersion(row: PlaybookVersionRow): AgyPlaybookVersion {
  const rawTitle = row.title.trim() || row.playbook_slug.trim() || "Untitled playbook";
  const clampedTitle = rawTitle.slice(0, 160).trim() || "Untitled playbook";
  return {
    id: row.id,
    botId: row.bot_id as BotId,
    playbookSlug: row.playbook_slug,
    version: Math.max(1, Math.trunc(Number(row.version) || 1)),
    title: clampedTitle,
    description: row.description,
    content: row.content,
    steps: parseStepsJson(row.steps_json),
    changeNote: row.change_note,
    createdBy: normalizeCreatedBy(row.created_by),
    createdAt: row.created_at,
  };
}

/** Renders editable structured browser workflow steps to clean markdown for R3 playbooks. */
function renderWorkflowStepsMarkdown(
  title: string,
  description: string | null,
  steps: ReadonlyArray<AgyWorkflowStep>,
): string {
  const lines: Array<string> = [`# ${title}`];
  if (description !== null && description.trim().length > 0) {
    lines.push("", description.trim());
  }
  const paramNames = [
    ...new Set(
      steps
        .map((step) => step.parameterName?.trim())
        .filter((name): name is string => name !== undefined && name.length > 0),
    ),
  ];
  if (paramNames.length > 0) {
    lines.push("", "## Parameters", ...paramNames.map((name) => `- \`{{${name}}}\``));
  }
  lines.push("", "## Steps");
  steps.forEach((step, index) => {
    const statusPrefix = step.enabled ? "" : "[disabled] ";
    const locator =
      step.dataTestId !== undefined
        ? `data-testid="${step.dataTestId}"`
        : step.role !== undefined
          ? `role=${step.role}${step.ariaLabel ? ` name="${step.ariaLabel}"` : ""}`
          : step.ariaLabel !== undefined
            ? `label="${step.ariaLabel}"`
            : step.placeholder !== undefined
              ? `placeholder="${step.placeholder}"`
              : step.selector !== undefined
                ? `selector="${step.selector}"`
                : step.url;
    const valuePart =
      step.parameterName !== undefined
        ? ` with \`{{${step.parameterName}}}\``
        : step.value !== undefined && step.value.length > 0
          ? ` with "${step.sensitiveRedacted ? "[redacted]" : step.value}"`
          : "";
    lines.push(
      `${index + 1}. ${statusPrefix}**${step.label}** (\`${step.action}\` on ${locator})${valuePart}`,
    );
  });
  return lines.join("\n");
}

export class AgyPlaybookVersionService extends Context.Service<
  AgyPlaybookVersionService,
  {
    readonly versions: (
      input: AgyPlaybookVersionsListInput,
    ) => Effect.Effect<AgyPlaybookVersionsListResult, AgyPlaybookVersionError>;
    readonly getVersion: (
      botId: BotId,
      playbookSlug: string,
      version?: number,
    ) => Effect.Effect<
      AgyPlaybookVersion,
      AgyPlaybookVersionError | AgyPlaybookVersionNotFoundError
    >;
    readonly saveVersion: (
      input: AgyPlaybookSaveVersionInput,
    ) => Effect.Effect<AgyPlaybookSaveVersionResult, AgyPlaybookVersionError>;
    readonly rollback: (
      input: AgyPlaybookRollbackInput,
    ) => Effect.Effect<
      AgyPlaybookRollbackResult,
      AgyPlaybookVersionError | AgyPlaybookVersionNotFoundError
    >;
    readonly updateSteps: (
      input: AgyWorkflowUpdateStepsInput,
    ) => Effect.Effect<AgyWorkflowUpdateStepsResult, AgyPlaybookVersionError>;
  }
>()("t3/agy/bots/AgyPlaybookVersionService") {}

const make = Effect.gen(function* () {
  const db = yield* AgyDatabase.AgyDatabase;
  const botStore = yield* BotStore.BotStore;
  const botMemory = yield* BotMemoryService.BotMemoryService;
  const random = yield* SecureRandom.SecureRandom;
  const writeLock = yield* Semaphore.make(1);
  const nextUuid = () => random.uuidV4().pipe(Effect.orDie);

  const requireBot = Effect.fn("AgyPlaybookVersionService.requireBot")(function* (
    botId: BotId,
    operation: string,
    playbookSlug: string,
  ) {
    const bot = yield* botStore
      .getBot(botId)
      .pipe(
        Effect.mapError(
          (cause) => new AgyPlaybookVersionError({ operation, botId, playbookSlug, cause }),
        ),
      );
    if (bot === null) {
      return yield* new AgyPlaybookVersionError({
        operation,
        botId,
        playbookSlug,
        cause: new Error(`Bot "${botId}" was not found.`),
      });
    }
    return bot;
  });

  const seedFromR3IfEmpty = Effect.fn("AgyPlaybookVersionService.seedFromR3IfEmpty")(function* (
    botId: BotId,
    playbookSlug: string,
  ) {
    const existingCountRows = yield* db.sql<{ readonly count: number | bigint }>`
      SELECT COUNT(*) AS count
      FROM agy_playbook_versions
      WHERE bot_id = ${botId} AND playbook_slug = ${playbookSlug}
    `.pipe(
      Effect.mapError(
        (cause) =>
          new AgyPlaybookVersionError({
            operation: "seedCheck",
            botId,
            playbookSlug,
            cause,
          }),
      ),
    );
    if (Number(existingCountRows[0]?.count ?? 0) > 0) return;

    const bot = yield* botStore.getBot(botId).pipe(Effect.orElseSucceed(() => null));
    if (bot === null) return;
    const playbooks = yield* botMemory.listPlaybooks(bot).pipe(Effect.orElseSucceed(() => []));
    const matching = playbooks.find((playbook) => playbook.slug === playbookSlug);
    if (matching === undefined) return;

    const id = `pbv:${yield* nextUuid()}`;
    const createdAt = matching.updatedAt || DateTime.formatIso(yield* DateTime.now);
    yield* db.sql`
      INSERT OR IGNORE INTO agy_playbook_versions (
        id, bot_id, playbook_slug, version, title, description, content, steps_json,
        change_note, created_by, created_at
      ) VALUES (
        ${id}, ${botId}, ${playbookSlug}, 1, ${matching.title}, ${matching.description},
        ${matching.content}, NULL, 'Imported from playbook file', 'user', ${createdAt}
      )
    `.pipe(
      Effect.mapError(
        (cause) =>
          new AgyPlaybookVersionError({
            operation: "seedInsert",
            botId,
            playbookSlug,
            cause,
          }),
      ),
    );
  });

  const versions = Effect.fn("AgyPlaybookVersionService.versions")(function* (
    input: AgyPlaybookVersionsListInput,
  ) {
    yield* seedFromR3IfEmpty(input.botId, input.playbookSlug);
    const limit = Math.max(1, Math.min(100, input.limit ?? DEFAULT_VERSIONS_LIMIT));
    const rows = yield* db.sql<PlaybookVersionRow>`
      SELECT id, bot_id, playbook_slug, version, title, description, content, steps_json,
             change_note, created_by, created_at
      FROM agy_playbook_versions
      WHERE bot_id = ${input.botId} AND playbook_slug = ${input.playbookSlug}
      ORDER BY version DESC
      LIMIT ${limit}
    `.pipe(
      Effect.mapError(
        (cause) =>
          new AgyPlaybookVersionError({
            operation: "versions",
            botId: input.botId,
            playbookSlug: input.playbookSlug,
            cause,
          }),
      ),
    );
    const decoded = rows.map(rowToVersion);
    return {
      botId: input.botId,
      playbookSlug: input.playbookSlug,
      versions: decoded,
      latestVersion: decoded[0]?.version ?? null,
    } satisfies AgyPlaybookVersionsListResult;
  });

  const getVersion = Effect.fn("AgyPlaybookVersionService.getVersion")(function* (
    botId: BotId,
    playbookSlug: string,
    version?: number,
  ) {
    yield* seedFromR3IfEmpty(botId, playbookSlug);
    const rows =
      version === undefined
        ? yield* db.sql<PlaybookVersionRow>`
            SELECT id, bot_id, playbook_slug, version, title, description, content, steps_json,
                   change_note, created_by, created_at
            FROM agy_playbook_versions
            WHERE bot_id = ${botId} AND playbook_slug = ${playbookSlug}
            ORDER BY version DESC
            LIMIT 1
          `.pipe(
            Effect.mapError(
              (cause) =>
                new AgyPlaybookVersionError({
                  operation: "getVersion",
                  botId,
                  playbookSlug,
                  cause,
                }),
            ),
          )
        : yield* db.sql<PlaybookVersionRow>`
            SELECT id, bot_id, playbook_slug, version, title, description, content, steps_json,
                   change_note, created_by, created_at
            FROM agy_playbook_versions
            WHERE bot_id = ${botId} AND playbook_slug = ${playbookSlug} AND version = ${version}
            LIMIT 1
          `.pipe(
            Effect.mapError(
              (cause) =>
                new AgyPlaybookVersionError({
                  operation: "getVersion",
                  botId,
                  playbookSlug,
                  cause,
                }),
            ),
          );
    const row = rows[0];
    if (row === undefined) {
      return yield* new AgyPlaybookVersionNotFoundError({
        botId,
        playbookSlug,
        ...(version === undefined ? {} : { version }),
      });
    }
    return rowToVersion(row);
  });

  const saveVersionInternal = Effect.fn("AgyPlaybookVersionService.saveVersionInternal")(function* (
    input: AgyPlaybookSaveVersionInput,
  ) {
    const bot = yield* requireBot(input.botId, "saveVersion", input.playbookSlug);
    yield* seedFromR3IfEmpty(input.botId, input.playbookSlug);

    const latestRows = yield* db.sql<{
      readonly version: number;
      readonly steps_json: string | null;
    }>`
      SELECT version, steps_json
      FROM agy_playbook_versions
      WHERE bot_id = ${input.botId} AND playbook_slug = ${input.playbookSlug}
      ORDER BY version DESC
      LIMIT 1
    `.pipe(
      Effect.mapError(
        (cause) =>
          new AgyPlaybookVersionError({
            operation: "saveVersionMax",
            botId: input.botId,
            playbookSlug: input.playbookSlug,
            cause,
          }),
      ),
    );
    const latest = latestRows[0];
    const nextVersion = Number(latest?.version ?? 0) + 1;
    const description = input.description ?? null;
    // Preserve structured workflow steps across markdown-only saves; explicit null/array overrides them.
    const steps: ReadonlyArray<AgyWorkflowStep> | null =
      input.steps !== undefined
        ? input.steps
        : latest !== undefined
          ? parseStepsJson(latest.steps_json)
          : null;
    const stepsJson =
      steps === null
        ? null
        : yield* encodeJsonUnknown(steps).pipe(
            Effect.mapError(
              (cause) =>
                new AgyPlaybookVersionError({
                  operation: "saveVersionStepsEncode",
                  botId: input.botId,
                  playbookSlug: input.playbookSlug,
                  cause,
                }),
            ),
          );
    const changeNote = input.changeNote ?? null;
    const createdBy: AgyPlaybookVersionCreatedBy = input.createdBy ?? "user";
    const createdAt = DateTime.formatIso(yield* DateTime.now);
    const id = `pbv:${yield* nextUuid()}`;

    // Write-through to R3 BotMemoryService first so R3 PlaybooksTab & BotTurnContext never drift.
    yield* botMemory
      .savePlaybook(bot, {
        slug: input.playbookSlug,
        title: input.title,
        description,
        content: input.content,
      })
      .pipe(
        Effect.mapError(
          (cause) =>
            new AgyPlaybookVersionError({
              operation: "saveVersionWriteThrough",
              botId: input.botId,
              playbookSlug: input.playbookSlug,
              cause,
            }),
        ),
      );

    yield* db.sql`
      INSERT INTO agy_playbook_versions (
        id, bot_id, playbook_slug, version, title, description, content, steps_json,
        change_note, created_by, created_at
      ) VALUES (
        ${id}, ${input.botId}, ${input.playbookSlug}, ${nextVersion}, ${input.title},
        ${description}, ${input.content}, ${stepsJson}, ${changeNote}, ${createdBy}, ${createdAt}
      )
    `.pipe(
      Effect.mapError(
        (cause) =>
          new AgyPlaybookVersionError({
            operation: "saveVersionInsert",
            botId: input.botId,
            playbookSlug: input.playbookSlug,
            cause,
          }),
      ),
    );

    return {
      version: {
        id,
        botId: input.botId,
        playbookSlug: input.playbookSlug,
        version: nextVersion,
        title: input.title,
        description,
        content: input.content,
        steps,
        changeNote,
        createdBy,
        createdAt,
      },
    } satisfies AgyPlaybookSaveVersionResult;
  });

  const saveVersion = Effect.fn("AgyPlaybookVersionService.saveVersion")(function* (
    input: AgyPlaybookSaveVersionInput,
  ) {
    return yield* writeLock.withPermits(1)(saveVersionInternal(input));
  });

  const rollback = Effect.fn("AgyPlaybookVersionService.rollback")(function* (
    input: AgyPlaybookRollbackInput,
  ) {
    return yield* writeLock.withPermits(1)(
      Effect.gen(function* () {
        const target = yield* getVersion(input.botId, input.playbookSlug, input.targetVersion);
        const latest = yield* getVersion(input.botId, input.playbookSlug);
        const saved = yield* saveVersionInternal({
          botId: input.botId,
          playbookSlug: input.playbookSlug,
          title: target.title,
          description: target.description,
          content: target.content,
          steps: target.steps,
          changeNote: input.changeNote ?? `Rolled back to v${target.version}`,
          createdBy: "user",
        });
        return {
          version: saved.version,
          rolledBackFromVersion: latest.version,
        } satisfies AgyPlaybookRollbackResult;
      }),
    );
  });

  const updateSteps = Effect.fn("AgyPlaybookVersionService.updateSteps")(function* (
    input: AgyWorkflowUpdateStepsInput,
  ) {
    return yield* writeLock.withPermits(1)(
      Effect.gen(function* () {
        const existing = yield* getVersion(input.botId, input.playbookSlug).pipe(
          Effect.catchTags({
            AgyPlaybookVersionNotFoundError: () => Effect.succeed(null),
          }),
        );
        const title = input.title ?? existing?.title ?? input.playbookSlug;
        const description =
          input.description !== undefined ? input.description : (existing?.description ?? null);
        const content = renderWorkflowStepsMarkdown(title, description, input.steps);
        const saved = yield* saveVersionInternal({
          botId: input.botId,
          playbookSlug: input.playbookSlug,
          title,
          description,
          content,
          steps: input.steps,
          changeNote: input.changeNote ?? "Updated workflow steps",
          createdBy: input.createdBy ?? "user",
        });
        return {
          version: saved.version,
        } satisfies AgyWorkflowUpdateStepsResult;
      }),
    );
  });

  return AgyPlaybookVersionService.of({
    versions,
    getVersion,
    saveVersion,
    rollback,
    updateSteps,
  });
});

export const layer = Layer.effect(AgyPlaybookVersionService, make);
