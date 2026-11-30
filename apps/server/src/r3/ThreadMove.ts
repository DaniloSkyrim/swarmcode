import {
  CommandId,
  type EnvironmentId,
  GitRefName,
  isRuntimeModeAbove,
  type ModelSelection,
  type OrchestrationProjectShell,
  ProjectId,
  type ProviderDriverKind,
  type R3ThreadMoveInput,
  R3ThreadMoveError,
  type R3ThreadMoveResult,
  ThreadId,
} from "@t3tools/contracts";
import { formatThreadLink } from "@t3tools/shared/threadLinks";
import * as Context from "effect/Context";
import * as Digest from "effect/crypto/Digest";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";

import { resolveAttachmentPath } from "../attachmentStore.ts";
import { BotDatabase } from "../bots/BotDatabase.ts";
import * as BotStore from "../bots/BotStore.ts";
import * as ServerConfig from "../config.ts";
import * as ServerEnvironment from "../environment/ServerEnvironment.ts";
import * as GitWorkflowService from "../git/GitWorkflowService.ts";
import * as EventSink from "../orchestration-v2/EventSink.ts";
import * as Orchestrator from "../orchestration-v2/Orchestrator.ts";
import * as ThreadCommandExecutor from "../orchestration-v2/ThreadCommandExecutor.ts";
import * as RuntimeLayer from "../orchestration-v2/runtimeLayer.ts";
import * as PeerLinks from "../peer/PeerLinks.ts";
import * as PeerMcpClient from "../peer/PeerMcpClient.ts";
import * as ProjectService from "../project/ProjectService.ts";
import * as ProviderRegistry from "../provider/ProviderRegistry.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as VcsProcess from "../vcs/VcsProcess.ts";
import { threadMoves } from "./ThreadMoveGuard.ts";
import {
  checkoutOnTarget,
  type Git,
  matchingRemote,
  prepareSourceRepository,
} from "./ThreadMoveGit.ts";
import {
  attachmentsOf,
  busyReason,
  decodeThreadTransfer,
  encodeThreadTransfer,
  exportThreadTransfer,
  importThreadTransfer,
  movedAwayText,
  movedNoticeEvents,
  movedThreadId,
  transferHistory,
} from "./ThreadTransfer.ts";

/** The tool a linked machine answers a move with; only another machine's link calls it. */
export const RECEIVE_TOOL = "t3_thread_move_receive";

export const ThreadMoveReceived = Schema.Struct({
  threadId: ThreadId,
  projectId: ProjectId,
  branch: Schema.NullOr(GitRefName),
  worktreePath: Schema.NullOr(Schema.String),
});
export type ThreadMoveReceived = typeof ThreadMoveReceived.Type;

/** The attachment bytes one move carries, inline in a single MCP call. */
const MAX_ATTACHMENT_BYTES = 32 * 1024 * 1024;

const refuse = (message: string) => new R3ThreadMoveError({ message });
const because = (message: string) => (cause: unknown) =>
  refuse(`${message}${cause instanceof Error && cause.message ? ` ${cause.message}` : ""}`);

export class ThreadMove extends Context.Service<
  ThreadMove,
  {
    /** Moves a thread here to a linked machine; this copy becomes read-only and archived. */
    readonly move: (
      input: R3ThreadMoveInput,
    ) => Effect.Effect<R3ThreadMoveResult, R3ThreadMoveError>;
    /** Takes in a thread another machine moves here, from its transfer JSON. */
    readonly receive: (input: {
      readonly transfer: string;
      readonly targetProjectId?: ProjectId | undefined;
    }) => Effect.Effect<ThreadMoveReceived, R3ThreadMoveError>;
  }
>()("t3/r3/ThreadMove") {}

/** Sends a transfer over the link to `environmentId` and returns what that machine made of it. */
export const sendTransfer = (
  peer: PeerMcpClient.PeerMcpClient["Service"],
  input: {
    readonly environmentId: EnvironmentId;
    readonly transfer: string;
    readonly targetProjectId?: ProjectId | undefined;
  },
) =>
  peer
    .call({
      environmentId: input.environmentId,
      tool: RECEIVE_TOOL,
      arguments: {
        transfer: input.transfer,
        ...(input.targetProjectId === undefined ? {} : { targetProjectId: input.targetProjectId }),
      },
      // A move needs full access here, and the receiving side checks the link's own.
      limits: { runtimeMode: "full-access", interactionMode: "default" },
      success: ThreadMoveReceived,
    })
    .pipe(Effect.mapError((failure) => refuse(failure.message)));

const make = Effect.gen(function* () {
  const orchestrator = yield* Orchestrator.OrchestratorV2;
  const eventSink = yield* EventSink.EventSinkV2;
  const commands = yield* ThreadCommandExecutor.ThreadCommandExecutor;
  const projects = yield* ProjectService.ProjectService;
  const botStore = yield* BotStore.BotStore;
  const sql: SqlClient.SqlClient = yield* BotDatabase;
  const peer = yield* PeerMcpClient.PeerMcpClient;
  const links = yield* PeerLinks.PeerLinks;
  const environment = yield* ServerEnvironment.ServerEnvironment;
  const config = yield* ServerConfig.ServerConfig;
  const settings = yield* ServerSettings.ServerSettingsService;
  const providers = yield* ProviderRegistry.ProviderRegistry;
  const vcs = yield* VcsProcess.VcsProcess;
  const gitWorkflow = yield* GitWorkflowService.GitWorkflowService;
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const digest = yield* Digest.Digest;

  const git: Git = (cwd, args, env) =>
    vcs
      .run({
        operation: "ThreadMove.git",
        command: "git",
        args,
        cwd,
        ...(env === undefined ? {} : { env }),
        timeoutMs: 120_000,
        allowNonZeroExit: true,
      })
      .pipe(
        Effect.mapError(because(`git ${args[0]} failed.`)),
        Effect.flatMap((output) =>
          output.exitCode === 0
            ? Effect.succeed(output.stdout.trim())
            : Effect.fail(refuse(output.stderr.trim() || `git ${args[0]} failed.`)),
        ),
      );

  // Moves outlive restarts: the threads they left stay read-only.
  const recorded = yield* sql<{
    readonly source_thread_id: string;
    readonly target_environment_id: string;
    readonly target_label: string;
    readonly target_thread_id: string;
  }>`SELECT source_thread_id, target_environment_id, target_label, target_thread_id FROM r3_thread_moves`.pipe(
    Effect.orElseSucceed(() => []),
  );
  for (const row of recorded) {
    threadMoves.moved(ThreadId.make(row.source_thread_id), {
      label: row.target_label,
      link: formatThreadLink({
        environmentId: row.target_environment_id as EnvironmentId,
        threadId: ThreadId.make(row.target_thread_id),
      }),
    });
  }

  const readAttachments = Effect.fn("ThreadMove.readAttachments")(function* (
    history: ReturnType<typeof transferHistory>,
  ) {
    let total = 0;
    const read: Array<{ id: string; base64: string }> = [];
    for (const attachment of attachmentsOf(history)) {
      const file = resolveAttachmentPath({ attachmentsDir: config.attachmentsDir, attachment });
      if (file === null) continue;
      const bytes = yield* fs.readFile(file).pipe(Effect.orElseSucceed(() => null));
      if (bytes === null) continue;
      total += bytes.byteLength;
      if (total > MAX_ATTACHMENT_BYTES) {
        return yield* refuse(
          "This thread's attachments are over the 32 MB a move carries. Remove some, or fork a shorter thread and move that.",
        );
      }
      read.push({ id: attachment.id, base64: Buffer.from(bytes).toString("base64") });
    }
    return read;
  });

  const move: ThreadMove["Service"]["move"] = Effect.fn("ThreadMove.move")(function* (input) {
    const { threadId } = input;
    const here = yield* environment.getDescriptor;
    if (input.targetEnvironmentId === here.environmentId) {
      return yield* refuse("The thread is already on this machine. Pick a linked machine.");
    }
    const link = (yield* links.list.pipe(
      Effect.mapError(because("Could not read linked machines.")),
    )).find((candidate) => candidate.environmentId === input.targetEnvironmentId);
    if (link === undefined) {
      return yield* refuse(
        "That machine is not linked here. Link it in Settings → Connections, with full access.",
      );
    }
    const records = yield* orchestrator
      .getThreadRecords(threadId, ["runs"])
      .pipe(Effect.mapError(() => refuse(`Thread ${threadId} was not found.`)));
    const { thread } = records;
    if (thread.deletedAt !== null) return yield* refuse(`Thread ${threadId} was not found.`);
    if (
      thread.lineage.relationshipToParent === "subagent" ||
      thread.lineage.sideChat === true ||
      thread.delegatedFrom !== undefined
    ) {
      return yield* refuse("Only a top-level thread can move. Move the thread it belongs to.");
    }
    const busy = busyReason(records.runs);
    if (busy !== null) return yield* refuse(busy);
    if (!threadMoves.begin(threadId)) {
      const state = threadMoves.get(threadId);
      return yield* refuse(
        state?.state === "moved"
          ? `This thread already moved to ${state.label}.`
          : "This thread is already moving.",
      );
    }

    return yield* Effect.gen(function* () {
      // New work is held off now; what was admitted before has committed once the lock frees.
      const projection = yield* commands
        .withLock(
          threadId,
          orchestrator.getThreadRecords(threadId, ["runs", "nodes", "messages", "turnItems"]),
        )
        .pipe(Effect.mapError(because("Could not read the thread.")));
      const stillBusy = busyReason(projection.runs);
      if (stillBusy !== null) return yield* refuse(stillBusy);
      const project = yield* projects.getById(thread.projectId).pipe(
        Effect.mapError(because("Could not read the thread's project.")),
        Effect.flatMap((found) =>
          found._tag === "Some"
            ? Effect.succeed(found.value)
            : Effect.fail(refuse("The thread's project was not found.")),
        ),
      );
      const repository = yield* prepareSourceRepository(git, {
        cwd: thread.worktreePath ?? project.workspaceRoot,
        threadId,
        targetLabel: link.label,
        includeUncommitted: input.includeUncommitted === true,
        removeFile: (file) => fs.remove(file).pipe(Effect.ignore),
      });
      if (repository === null && input.targetProjectId === undefined) {
        return yield* refuse(
          "This thread's project is not a git repository, so no project there can be matched to it. Pass targetProjectId.",
        );
      }
      const managingBotHandle =
        thread.managedByBotId === undefined
          ? null
          : ((yield* botStore.getBot(thread.managedByBotId).pipe(Effect.orElseSucceed(() => null)))
              ?.handle ?? null);
      const history = transferHistory(projection);
      const driver =
        (yield* providers.getProviders).find(
          (provider) => provider.instanceId === thread.modelSelection.instanceId,
        )?.driver ?? null;
      const transfer = exportThreadTransfer({
        projection,
        source: { environmentId: here.environmentId, label: here.label, threadId },
        driver,
        managingBotHandle,
        repository,
        attachments: yield* readAttachments(history),
      });
      const received = yield* sendTransfer(peer, {
        environmentId: input.targetEnvironmentId,
        transfer: encodeThreadTransfer(transfer),
        targetProjectId: input.targetProjectId,
      });

      const now = yield* DateTime.now;
      yield* sql`
        INSERT OR REPLACE INTO r3_thread_moves (
          source_thread_id, target_environment_id, target_label, target_thread_id, moved_at
        ) VALUES (
          ${threadId}, ${input.targetEnvironmentId}, ${link.label}, ${received.threadId},
          ${DateTime.formatIso(now)}
        )
      `.pipe(Effect.mapError(because("The thread moved, but this machine could not record it.")));
      threadMoves.moved(threadId, {
        label: link.label,
        link: formatThreadLink({
          environmentId: input.targetEnvironmentId,
          threadId: received.threadId,
        }),
      });
      const lastRun = projection.runs.toSorted((left, right) => right.ordinal - left.ordinal)[0];
      yield* commands
        .withLock(
          threadId,
          eventSink.write({
            events: movedNoticeEvents({
              threadId,
              runId: lastRun?.id ?? null,
              key: `moved-to:${received.threadId}`,
              text: movedAwayText({
                label: link.label,
                environmentId: input.targetEnvironmentId,
                threadId: received.threadId,
                title: thread.title,
              }),
              now,
            }),
          }),
        )
        .pipe(
          Effect.catchCause((cause) =>
            Effect.logWarning("Could not add the moved notice", { cause }),
          ),
        );
      if (thread.archivedAt === null) {
        yield* orchestrator
          .dispatch({
            type: "thread.archive",
            commandId: CommandId.make(`r3-move:archive:${threadId}`),
            threadId,
          })
          .pipe(
            Effect.catchCause((cause) =>
              Effect.logWarning("Could not archive the moved thread", { cause }),
            ),
          );
      }
      return {
        sourceThreadId: threadId,
        targetEnvironmentId: input.targetEnvironmentId,
        targetProjectId: received.projectId,
        targetThreadId: received.threadId,
        branch: received.branch,
        uncommittedBranch: repository?.uncommitted?.branch ?? null,
      } satisfies R3ThreadMoveResult;
    }).pipe(Effect.onError(() => Effect.sync(() => threadMoves.abandon(threadId))));
  });

  const resolveProject = Effect.fn("ThreadMove.resolveProject")(function* (
    remoteUrl: string | null,
    requested: ProjectId | undefined,
    sourceLabel: string,
  ) {
    const shells = (yield* projects
      .listShells()
      .pipe(Effect.mapError(because("Could not read projects here.")))).filter(
      (project) => project.archivedAt == null,
    );
    const candidates =
      requested === undefined ? shells : shells.filter((project) => project.id === requested);
    if (requested !== undefined && candidates.length === 0) {
      return yield* refuse(`There is no project ${requested} here.`);
    }
    if (remoteUrl === null) {
      const [project] = candidates;
      if (requested === undefined || project === undefined) {
        return yield* refuse(
          "The moved thread has no git remote to match a project by. Pass targetProjectId.",
        );
      }
      return { project, remote: null };
    }
    const matches: Array<{ project: OrchestrationProjectShell; remote: string }> = [];
    for (const project of candidates) {
      const remote = yield* matchingRemote(git, project.workspaceRoot, remoteUrl);
      if (remote !== null) matches.push({ project, remote });
    }
    if (matches.length === 1) return matches[0]!;
    if (matches.length === 0) {
      return yield* refuse(
        requested === undefined
          ? `No project here has the remote ${remoteUrl} that the thread on ${sourceLabel} uses. Clone the repository here and add it as a project, or pass targetProjectId.`
          : `Project ${requested} here has no remote ${remoteUrl}.`,
      );
    }
    return yield* refuse(
      `Several projects here have the remote ${remoteUrl}: ${matches
        .map(({ project }) => `${project.title} (${project.id})`)
        .join(", ")}. Pass targetProjectId.`,
    );
  });

  /** The thread's model when this machine has its provider, else the same driver's, else the project's. */
  const modelSelectionHere = Effect.fn("ThreadMove.modelSelectionHere")(function* (
    wanted: ModelSelection,
    driver: ProviderDriverKind | null,
    project: OrchestrationProjectShell,
  ) {
    const available = (yield* providers.getProviders).filter((provider) => provider.enabled);
    if (available.some((provider) => provider.instanceId === wanted.instanceId)) return wanted;
    const sameDriver =
      driver === null ? undefined : available.find((provider) => provider.driver === driver);
    if (sameDriver !== undefined) return { ...wanted, instanceId: sameDriver.instanceId };
    return project.defaultModelSelection ?? wanted;
  });

  const receive: ThreadMove["Service"]["receive"] = Effect.fn("ThreadMove.receive")(
    function* (input) {
      const decoded = decodeThreadTransfer(input.transfer);
      if (Result.isFailure(decoded)) return yield* refuse(decoded.failure);
      const transfer = decoded.success;
      const threadId = yield* movedThreadId(transfer.source).pipe(
        Effect.provideService(Digest.Digest, digest),
      );
      // A retry after a lost answer finds the thread the first attempt made.
      const existing = yield* orchestrator
        .getThreadShell(threadId)
        .pipe(Effect.orElseSucceed(() => null));
      if (existing !== null && existing.deletedAt === null) {
        return {
          threadId,
          projectId: existing.projectId,
          branch: existing.branch,
          worktreePath: existing.worktreePath,
        };
      }
      const { project, remote } = yield* resolveProject(
        transfer.repository?.remoteUrl ?? null,
        input.targetProjectId,
        transfer.source.label,
      );
      const checkout =
        transfer.repository === null || remote === null
          ? { branch: null, worktreePath: null }
          : yield* checkoutOnTarget(
              git,
              (worktree) =>
                gitWorkflow.createWorktree(worktree).pipe(
                  Effect.map((created) => created.worktree.path),
                  Effect.mapError((error) =>
                    refuse(`Could not create the worktree here. ${error.detail}`),
                  ),
                ),
              { projectRoot: project.workspaceRoot, remote, repository: transfer.repository },
            );
      const ceiling = settings.managedPolicy?.limits?.maxRuntimeMode;
      const runtimeMode =
        ceiling !== undefined && isRuntimeModeAbove(transfer.thread.runtimeMode, ceiling)
          ? ceiling
          : transfer.thread.runtimeMode;
      const bot =
        transfer.managingBotHandle === null
          ? null
          : yield* botStore
              .getBotByHandle(transfer.managingBotHandle)
              .pipe(Effect.orElseSucceed(() => null));
      const here = yield* environment.getDescriptor;
      const imported = importThreadTransfer(transfer, {
        threadId,
        environmentId: here.environmentId,
        label: here.label,
        projectId: project.id,
        modelSelection: yield* modelSelectionHere(
          transfer.thread.modelSelection,
          transfer.thread.driver,
          project,
        ),
        runtimeMode,
        branch: checkout.branch,
        worktreePath: checkout.worktreePath,
        managedByBotId: bot?.id ?? null,
        now: yield* DateTime.now,
      });
      for (const { attachment, bytes } of imported.attachments) {
        const file = resolveAttachmentPath({ attachmentsDir: config.attachmentsDir, attachment });
        if (file === null) continue;
        yield* fs
          .makeDirectory(path.dirname(file), { recursive: true })
          .pipe(
            Effect.andThen(fs.writeFile(file, bytes)),
            Effect.mapError(because("Could not store a moved attachment here.")),
          );
      }
      yield* eventSink
        .write({ events: imported.events })
        .pipe(Effect.mapError(because("Could not create the moved thread here.")));
      return {
        threadId,
        projectId: project.id,
        branch: checkout.branch,
        worktreePath: checkout.worktreePath,
      };
    },
  );

  return ThreadMove.of({ move, receive });
});

export const layer = Layer.effect(ThreadMove, make).pipe(
  Layer.provide(
    Layer.mergeAll(VcsProcess.layer, RuntimeLayer.layerEventSink, ThreadCommandExecutor.layer),
  ),
);
