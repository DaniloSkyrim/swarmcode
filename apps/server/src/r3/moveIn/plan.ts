import type { RuntimeMode } from "@t3tools/contracts";

import { collectEnvIds, collectEnvIdsInText, type EnvMap } from "./envIds.ts";
import type { R3Source, SourceBot, SourceProject, SourceThread, SqlRow } from "./source.ts";
import type { LedgerKind, TargetState } from "./target.ts";

export const MOVE_IN_RUNTIME_MODE: RuntimeMode = "full-access";

export interface ProjectStep {
  readonly source: SourceProject;
  readonly action: "join" | "create" | "done";
  readonly targetId: string;
  readonly title: string;
  readonly workspaceRoot: string;
  readonly isScratch: boolean;
}

export interface ThreadStep {
  readonly thread: SourceThread;
  readonly action: "import" | "done" | "conflict" | "skip";
  readonly reason: string | null;
  /** Its lineage parent lands here too, so the tree stays. */
  readonly keepParent: boolean;
  /** Finished work R3 tagged to a bot: it arrives settled. */
  readonly settle: boolean;
}

export interface RowStep {
  readonly id: string;
  readonly label: string;
  readonly action: "import" | "done" | "conflict";
  readonly reason: string | null;
}

export interface ModeChange {
  readonly kind: "bot" | "schedule";
  readonly id: string;
  readonly label: string;
  readonly from: RuntimeMode;
  readonly why: string;
}

/** A main chat still in the mode R3 gave it, moving to its bot's mode as delegate-only bots do. */
export interface MainChatMode {
  readonly threadId: string;
  readonly label: string;
  readonly from: RuntimeMode;
  readonly to: RuntimeMode;
}

export interface MoveInPlan {
  readonly sourceEnvironmentId: string;
  readonly targetEnvironmentId: string;
  readonly envMap: EnvMap;
  readonly unmappedEnvIds: ReadonlyArray<{ readonly id: string; readonly references: number }>;
  readonly projects: ReadonlyArray<ProjectStep>;
  readonly threads: ReadonlyArray<ThreadStep>;
  readonly bots: ReadonlyArray<RowStep>;
  readonly schedules: ReadonlyArray<RowStep>;
  /** Modes R3 set itself; they move to full-access. */
  readonly modeChanges: ReadonlyArray<ModeChange>;
  /** Modes the data can't tell apart from a choice; left as they are unless named with --full-access. */
  readonly modeQuestions: ReadonlyArray<ModeChange>;
  readonly mainChatModes: ReadonlyArray<MainChatMode>;
  /** Routines R3 linked to a bot with no main chat here: they arrive turned off. */
  readonly orphanedRoutines: ReadonlyArray<RowStep>;
  readonly counts: {
    readonly attachments: number;
    readonly memoryFiles: number;
    readonly scratchFolders: number;
    readonly r3Worktrees: number;
    readonly busyThreads: number;
    readonly retiredInboxItems: number;
    readonly retiredHandoffs: number;
    readonly droppedRunCount: number;
  };
}

const comparableRoot = (root: string) => root.replace(/[\\/]+$/, "") || root;

export const isWithin = (root: string, file: string) =>
  comparableRoot(file) === comparableRoot(root) || file.startsWith(`${comparableRoot(root)}/`);

const MODES = new Set<string>(["approval-required", "auto", "full-access"]);
const asMode = (value: unknown): RuntimeMode | null =>
  typeof value === "string" && MODES.has(value) ? (value as RuntimeMode) : null;

/** Parents before children, so a child always finds its parent already written. */
function parentsFirst(threads: ReadonlyArray<SourceThread>): ReadonlyArray<SourceThread> {
  const ids = new Set(threads.map((thread) => thread.records.thread.id as string));
  const byParent = new Map<string | null, Array<SourceThread>>();
  for (const thread of threads) {
    const parent = thread.records.thread.lineage.parentThreadId;
    const key = parent !== null && ids.has(parent) ? parent : null;
    byParent.set(key, [...(byParent.get(key) ?? []), thread]);
  }
  const ordered: Array<SourceThread> = [];
  const queue = [...(byParent.get(null) ?? [])];
  while (queue.length > 0) {
    const next = queue.shift()!;
    ordered.push(next);
    queue.push(...(byParent.get(next.records.thread.id) ?? []));
  }
  return ordered;
}

/** Why a schedule's mode is R3's own, or null when the data can't tell. */
function routineModeOrigin(row: SqlRow, bot: SourceBot | undefined): string | null {
  const id = String(row.task_id);
  if (bot === undefined) return null;
  if (id.startsWith(`hatch:${bot.id}:`)) {
    return "Hatch healthcheck: R3's setup hard-coded this mode.";
  }
  if (id.startsWith(`bot:${bot.id}:`) && row.created_by === "agent") {
    const botMode = asMode(bot.payload.defaultRuntimeMode);
    if (row.runtime_mode !== botMode) {
      return `Routine R3 created with the bot; it kept the bot's mode from then (now ${botMode ?? "unset"}).`;
    }
  }
  return null;
}

export function planMoveIn(input: {
  readonly source: R3Source;
  readonly target: TargetState;
  /** Other machines' ids, old to new; the source's own id maps to the target's on its own. */
  readonly envMap: EnvMap;
  /** Bot ids or handles and schedule ids the owner moves to full-access. */
  readonly fullAccess: ReadonlySet<string>;
}): MoveInPlan {
  const { source, target } = input;
  const envMap = new Map(input.envMap);
  envMap.set(source.environmentId, target.environmentId);
  const ledger = new Map(
    target.ledger.map((entry) => [`${entry.kind}\0${entry.sourceKey}`, entry.targetKey]),
  );
  const claimed = (kind: LedgerKind, key: string) => ledger.get(`${kind}\0${key}`);

  // Projects: the same folder joins the project already there.
  const usedProjectIds = new Set(target.projects.map((project) => project.id));
  const projects = source.projects.map((project): ProjectStep => {
    const isScratch = comparableRoot(project.workspaceRoot) === comparableRoot(source.scratchRoot);
    const workspaceRoot = isScratch ? target.scratchRoot : project.workspaceRoot;
    const title = isScratch ? "No project" : project.title;
    const done = claimed("project", project.id);
    if (
      done !== undefined &&
      target.projects.some((candidate) => candidate.id === done && !candidate.deleted)
    ) {
      return { source: project, action: "done", targetId: done, title, workspaceRoot, isScratch };
    }
    const existing = target.projects.find(
      (candidate) =>
        !candidate.deleted &&
        comparableRoot(candidate.workspaceRoot) === comparableRoot(workspaceRoot),
    );
    if (existing !== undefined) {
      return {
        source: project,
        action: "join",
        targetId: existing.id,
        title: existing.title,
        workspaceRoot,
        isScratch,
      };
    }
    const targetId = usedProjectIds.has(project.id) ? `r3-move-in:${project.id}` : project.id;
    usedProjectIds.add(targetId);
    return { source: project, action: "create", targetId, title, workspaceRoot, isScratch };
  });
  const projectIds = new Set(projects.map((step) => step.source.id));

  // Threads keep their ids, so bots, schedules, links and children still find them.
  const mainThreadIds = new Set(
    source.bots.flatMap((bot) =>
      typeof bot.payload.mainThreadId === "string" ? [bot.payload.mainThreadId] : [],
    ),
  );
  const landing = new Set<string>();
  const threads = parentsFirst(source.threads).map((thread): ThreadStep => {
    const record = thread.records.thread;
    const parent = record.lineage.parentThreadId;
    const keepParent = parent !== null && landing.has(parent);
    const settle =
      thread.botTagged &&
      !thread.busy &&
      record.settledAt === null &&
      record.archivedAt === null &&
      !mainThreadIds.has(record.id);
    const step = (action: ThreadStep["action"], reason: string | null): ThreadStep => {
      if (action === "import" || action === "done") landing.add(record.id);
      return { thread, action, reason, keepParent, settle };
    };
    const done = claimed("thread", record.id) !== undefined;
    if (done && target.threadIds.has(record.id)) return step("done", null);
    if (!done && target.threadIds.has(record.id)) {
      return step("conflict", "A different thread with this id is already in the target.");
    }
    if (!projectIds.has(record.projectId)) {
      return step("skip", "Its project was deleted in R3.");
    }
    return step(
      "import",
      thread.busy ? "A turn was running when R3 stopped; its history so far comes over." : null,
    );
  });

  // Bots keep their ids and handles.
  const activeHandles = new Map(
    target.bots.filter((bot) => !bot.archived).map((bot) => [bot.handle, bot.id]),
  );
  const targetBotIds = new Set(target.bots.map((bot) => bot.id));
  const bots = source.bots.map((bot): RowStep => {
    const label = `@${bot.handle}`;
    const done = claimed("bot", bot.id) !== undefined;
    if (done) {
      return {
        id: bot.id,
        label,
        action: targetBotIds.has(bot.id) ? "done" : "import",
        reason: null,
      };
    }
    if (targetBotIds.has(bot.id)) {
      return {
        id: bot.id,
        label,
        action: "conflict",
        reason: "A bot with this id is already in the target.",
      };
    }
    const holder = activeHandles.get(bot.handle);
    if (bot.row.archived_at === null && holder !== undefined && holder !== bot.id) {
      return {
        id: bot.id,
        label,
        action: "conflict",
        reason: `The handle ${label} is taken in the target.`,
      };
    }
    return { id: bot.id, label, action: "import", reason: null };
  });

  const scheduleProjects = new Set(projects.map((step) => step.source.id));
  const schedules = source.schedules.map((row): RowStep => {
    const id = String(row.task_id);
    const label = String(row.title);
    const done = claimed("schedule", id) !== undefined;
    if (done) {
      return { id, label, action: target.scheduleIds.has(id) ? "done" : "import", reason: null };
    }
    if (target.scheduleIds.has(id)) {
      return {
        id,
        label,
        action: "conflict",
        reason: "A scheduled task with this id is already in the target.",
      };
    }
    if (!scheduleProjects.has(String(row.project_id))) {
      return { id, label, action: "conflict", reason: "Its project was deleted in R3." };
    }
    return { id, label, action: "import", reason: null };
  });

  // Modes: change only what R3 set itself; ask about the rest.
  const named = (...keys: ReadonlyArray<string>) =>
    keys.some((key) => input.fullAccess.has(key) || input.fullAccess.has(`@${key}`));
  const modeChanges: Array<ModeChange> = [];
  const modeQuestions: Array<ModeChange> = [];
  const botById = new Map(source.bots.map((bot) => [bot.id, bot]));
  for (const bot of source.bots) {
    const mode = asMode(bot.payload.defaultRuntimeMode);
    if (mode === null || mode === MOVE_IN_RUNTIME_MODE) continue;
    const change: ModeChange = {
      kind: "bot",
      id: bot.id,
      label: `@${bot.handle}`,
      from: mode,
      why: "The bot's default mode: set when it was made, by its creator or a later edit.",
    };
    if (named(bot.id, bot.handle))
      modeChanges.push({ ...change, why: "Named with --full-access." });
    else modeQuestions.push(change);
  }
  const scheduleBot = new Map(
    source.botTables.bot_schedule_links.map((link) => [
      String(link.scheduled_task_id),
      botById.get(String(link.bot_id)),
    ]),
  );
  for (const row of source.schedules) {
    const mode = asMode(row.runtime_mode);
    const bot = scheduleBot.get(String(row.task_id));
    if (mode === null || mode === MOVE_IN_RUNTIME_MODE || bot === undefined) continue;
    const id = String(row.task_id);
    const label = `${String(row.title)} (${id})`;
    const origin = routineModeOrigin(row, bot);
    if (origin !== null) modeChanges.push({ kind: "schedule", id, label, from: mode, why: origin });
    else if (named(id)) {
      modeChanges.push({
        kind: "schedule",
        id,
        label,
        from: mode,
        why: "Named with --full-access.",
      });
    } else {
      modeQuestions.push({
        kind: "schedule",
        id,
        label,
        from: mode,
        why: "A routine an agent scheduled: it took the mode of the thread that made it.",
      });
    }
  }

  // A bot's main chat takes the bot's mode unless the user changed it there.
  const fullAccessBots = new Set(
    modeChanges.filter((change) => change.kind === "bot").map((change) => change.id),
  );
  const threadSteps = new Map(threads.map((step) => [String(step.thread.records.thread.id), step]));
  const mainChatModes = source.bots.flatMap((bot): MainChatMode[] => {
    const to = fullAccessBots.has(bot.id)
      ? MOVE_IN_RUNTIME_MODE
      : asMode(bot.payload.defaultRuntimeMode);
    const step = threadSteps.get(String(bot.payload.mainThreadId));
    if (to === null || step?.action !== "import" || step.thread.modeChanged) return [];
    const { id, title, runtimeMode } = step.thread.records.thread;
    return runtimeMode === to ? [] : [{ threadId: id, label: title, from: runtimeMode, to }];
  });
  const landedBots = new Set(
    bots.filter((step) => step.action !== "conflict").map((step) => step.id),
  );
  const hasMainChat = new Set(
    source.bots.flatMap((bot) => {
      const step = threadSteps.get(String(bot.payload.mainThreadId));
      return landedBots.has(bot.id) && (step?.action === "import" || step?.action === "done")
        ? [bot.id]
        : [];
    }),
  );
  const linkedBot = new Map(
    source.botTables.bot_schedule_links.map((link) => [
      String(link.scheduled_task_id),
      String(link.bot_id),
    ]),
  );
  const unboundRows = new Set(
    source.schedules.flatMap((row) => (row.thread_id === null ? [String(row.task_id)] : [])),
  );
  const orphanedRoutines = schedules.filter((step) => {
    const bot = linkedBot.get(step.id);
    return (
      step.action === "import" &&
      unboundRows.has(step.id) &&
      bot !== undefined &&
      !hasMainChat.has(bot)
    );
  });

  // Environment ids anything still references, with no mapping.
  const found = new Map<string, number>();
  for (const { records } of source.threads) collectEnvIds(records, found);
  for (const bot of source.bots) collectEnvIds(bot.payload, found);
  for (const rows of Object.values(source.botTables)) {
    for (const row of rows) {
      for (const value of Object.values(row)) {
        if (typeof value === "string") collectEnvIdsInText(value, found);
      }
    }
  }
  for (const row of source.schedules) collectEnvIdsInText(String(row.prompt), found);
  for (const file of source.memoryFiles)
    if (file.text !== null) collectEnvIdsInText(file.text, found);
  const unmappedEnvIds = [...found]
    .filter(([id]) => !envMap.has(id) && id !== target.environmentId)
    .map(([id, references]) => ({ id, references }))
    .toSorted((left, right) => right.references - left.references);

  const imported = threads.filter((step) => step.action === "import");
  const attachmentIds = new Set(
    imported.flatMap((step) =>
      step.thread.records.messages.flatMap((message) => message.attachments.map(({ id }) => id)),
    ),
  );
  const worktreeOf = (step: ThreadStep) => step.thread.records.thread.worktreePath;
  return {
    sourceEnvironmentId: source.environmentId,
    targetEnvironmentId: target.environmentId,
    envMap,
    unmappedEnvIds,
    projects,
    threads,
    bots,
    schedules,
    modeChanges,
    modeQuestions,
    mainChatModes,
    orphanedRoutines,
    counts: {
      attachments: attachmentIds.size,
      memoryFiles: source.memoryFiles.length,
      scratchFolders: new Set(
        imported.flatMap((step) => {
          const path = worktreeOf(step);
          return path !== null && isWithin(source.scratchRoot, path) ? [path] : [];
        }),
      ).size,
      r3Worktrees: imported.filter((step) => {
        const path = worktreeOf(step);
        return path !== null && isWithin(source.worktreesDir, path);
      }).length,
      busyThreads: imported.filter((step) => step.thread.busy).length,
      retiredInboxItems: source.botTables.bot_inbox_items.length,
      retiredHandoffs: source.botTables.bot_handoffs.length,
      droppedRunCount: imported.reduce((sum, step) => sum + step.thread.records.runs.length, 0),
    },
  };
}
