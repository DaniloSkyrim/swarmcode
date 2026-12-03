import {
  EnvironmentId,
  EventId,
  type OrchestrationV2AppThread,
  type OrchestrationV2DomainEvent,
  type OrchestrationV2Subagent,
  type ProjectId,
  ThreadId,
  TurnItemId,
} from "@t3tools/contracts";
import type * as DateTime from "effect/DateTime";

import {
  exportThreadTransfer,
  type ImportedThread,
  importThreadTransfer,
} from "../ThreadTransfer.ts";
import { type EnvMap, remapEnvIds } from "./envIds.ts";
import type { SourceThreadRecords } from "./source.ts";

const ENDED = new Set<OrchestrationV2Subagent["status"]>([
  "completed",
  "failed",
  "cancelled",
  "interrupted",
]);

/** Fields that point at state this install keeps and the target can't use. */
const LEFT_BEHIND = [
  "managedByBotId",
  "managedByLinkedBot",
  "workflowRun",
  "guestShare",
  "titleRegeneration",
  "rollbackRequestId",
  "rollbackFailure",
  "rollbackUnrestored",
  "limitRecovery",
] as const;

export const MOVED_IN_NOTICE =
  "Moved in from R3 Code. Its earlier turns ran there; the next turn starts a fresh session here with this history.";

/**
 * The notice is a `system_notice` row, not an assistant reply: a reply after the moved history
 * becomes that history's answer, and the timeline folds the real last answer into its work.
 */
export function movedInNoticeEvent(input: {
  readonly threadId: ThreadId;
  readonly at: DateTime.Utc;
  /** An existing row's position; EventSink keeps it. A new row goes after the history. */
  readonly ordinal?: number;
}): OrchestrationV2DomainEvent {
  const { threadId, at } = input;
  return {
    id: EventId.make(`r3-move:${threadId}:r3-move-in:notice`),
    type: "turn-item.updated",
    threadId,
    occurredAt: at,
    payload: {
      id: TurnItemId.make(`${threadId}:r3-move-in`),
      threadId,
      runId: null,
      nodeId: null,
      providerThreadId: null,
      providerTurnId: null,
      nativeItemRef: null,
      parentItemId: null,
      ordinal: input.ordinal ?? 0,
      status: "completed",
      title: null,
      startedAt: at,
      completedAt: at,
      updatedAt: at,
      type: "system_notice",
      level: "info",
      message: MOVED_IN_NOTICE,
    },
  };
}

/**
 * An R3 thread as the target writes it: under its own id, its visible history as run-less rows
 * the next turn gets as context, and everything else about it as it was: lineage, delegation,
 * pins, settling, archiving, links. The subagent records of children that land too keep their
 * ids, so each child still finds the task it was forked from.
 */
export function moveInThreadEvents(input: {
  readonly records: SourceThreadRecords;
  readonly sourceEnvironmentId: string;
  readonly targetEnvironmentId: string;
  readonly envMap: EnvMap;
  readonly projectId: ProjectId;
  readonly worktreePath: string | null;
  readonly keepParent: boolean;
  readonly settle: boolean;
  /** The mode it arrives in: its own, or its bot's for a main chat R3 left in another. */
  readonly runtimeMode: OrchestrationV2AppThread["runtimeMode"];
  /** Threads that exist in the target once this move-in is done. */
  readonly landedThreadIds: ReadonlySet<string>;
  readonly attachments: ReadonlyArray<{ readonly id: string; readonly bytes: Uint8Array }>;
  readonly now: DateTime.Utc;
}): ImportedThread {
  const { records } = input;
  const source = records.thread;
  const threadId = source.id;
  const driver =
    records.providerThreads.find(
      (providerThread) => providerThread.providerInstanceId === source.modelSelection.instanceId,
    )?.driver ?? null;
  const transfer = exportThreadTransfer({
    projection: records,
    source: {
      environmentId: EnvironmentId.make(input.sourceEnvironmentId),
      label: "R3 Code",
      threadId,
    },
    driver,
    repository: null,
    attachments: input.attachments.map(({ id, bytes }) => ({
      id,
      base64: Buffer.from(bytes).toString("base64"),
    })),
  });
  const moved = importThreadTransfer(transfer, {
    threadId,
    environmentId: EnvironmentId.make(input.targetEnvironmentId),
    label: "R3 Code",
    projectId: input.projectId,
    modelSelection: source.modelSelection,
    runtimeMode: input.runtimeMode,
    branch: source.branch,
    worktreePath: input.worktreePath,
    now: input.now,
  });

  const kept: Record<string, unknown> = { ...source };
  for (const field of LEFT_BEHIND) delete kept[field];
  const thread = {
    ...(kept as OrchestrationV2AppThread),
    projectId: input.projectId,
    worktreePath: input.worktreePath,
    runtimeMode: input.runtimeMode,
    activeProviderThreadId: null,
    historyOrigin: moved.thread.historyOrigin,
    // A subagent child keeps the task it came from; a fork's run stays behind.
    forkedFrom: source.forkedFrom?.type === "node" ? source.forkedFrom : null,
    lineage: input.keepParent
      ? source.lineage
      : { parentThreadId: null, relationshipToParent: null, rootThreadId: threadId },
    ...(input.settle ? { settledOverride: "settled" as const, settledAt: source.updatedAt } : {}),
    deletedAt: null,
  } satisfies OrchestrationV2AppThread;

  const subagents = records.subagents.flatMap((subagent): OrchestrationV2DomainEvent[] => {
    const local =
      subagent.childThreadId !== null && input.landedThreadIds.has(subagent.childThreadId);
    if (!local && subagent.remoteChild === undefined) return [];
    const {
      cancelledRunId: _cancelledRunId,
      workflow: _workflow,
      promptOmitted: _promptOmitted,
      resultOmitted: _resultOmitted,
      ...rest
    } = subagent;
    return [
      {
        id: EventId.make(`r3-move:${threadId}:subagent:${subagent.id}`),
        type: "subagent.updated",
        threadId,
        occurredAt: subagent.updatedAt,
        payload: {
          ...rest,
          childThreadId: local ? subagent.childThreadId : null,
          runId: null,
          providerThreadId: null,
          nativeTaskRef: null,
          status: ENDED.has(subagent.status) ? subagent.status : "interrupted",
          // No run here waits on its completion.
          completionDelivery: { state: "disposed", observedByRunId: null },
        },
      },
    ];
  });

  const [created, ...rest] = moved.events;
  const history = rest.filter((event) => !event.id.startsWith(`r3-move:${threadId}:moved-from:`));
  const events: ReadonlyArray<OrchestrationV2DomainEvent> = [
    { ...created!, payload: thread } as OrchestrationV2DomainEvent,
    ...history,
    ...subagents,
    movedInNoticeEvent({ threadId: ThreadId.make(threadId), at: input.now }),
  ];
  return {
    thread: remapEnvIds(thread, input.envMap),
    events: remapEnvIds(events, input.envMap),
    attachments: moved.attachments,
  };
}
