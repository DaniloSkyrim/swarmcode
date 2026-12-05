import {
  DEFAULT_PROVIDER_INTERACTION_MODE,
  DEFAULT_RUNTIME_MODE,
  type BotPlaybook,
  type BotSummary,
  type BotWorkflowStartResult,
  type BotWorkflowStopResult,
  type EnvironmentId,
  type MessageId,
  type ModelSelection,
  type ProviderInteractionMode,
  type RuntimeMode,
  type ScheduledTask,
  type ScheduledTaskUpsertInput,
  type ScheduledTaskUpsertSchedule,
  type ThreadId,
} from "@t3tools/contracts";
import {
  threadRuntimeIsActive,
  type EnvironmentThreadShell,
} from "@t3tools/client-runtime/state/models";
import {
  squashAtomCommandFailure,
  type AtomCommandResult,
} from "@t3tools/client-runtime/state/runtime";

import type { BotShowMeRecordingState } from "./BotWorkspaceRightPanel";
import { type BotOwnedThread, type BotOwner, threadsOwnedByBot } from "./botActivity";

export async function unwrapBotCommandResult<A, E>(
  command: Promise<AtomCommandResult<A, E>>,
): Promise<A> {
  const result = await command;
  if (result._tag === "Failure") throw squashAtomCommandFailure(result);
  return result.value;
}

/** A bot's routines are the scheduled tasks that post into its main chat. */
export function botSchedulesForBot(
  tasks: readonly ScheduledTask[],
  mainThreadId: ThreadId | null,
): readonly ScheduledTask[] {
  return mainThreadId === null ? [] : tasks.filter((task) => task.threadId === mainThreadId);
}

/** The work the bot's main chat delegated that is still open, newest first. */
export function botDelegatedThreads<
  T extends BotOwnedThread & {
    readonly archivedAt: string | null;
    readonly settledOverride?: "settled" | "active" | null | undefined;
    readonly updatedAt: string;
  },
>(bot: BotOwner, threads: readonly T[]): T[] {
  return threadsOwnedByBot(bot, threads)
    .filter(
      (thread) =>
        !(thread.id === bot.mainThreadId && thread.environmentId === bot.environmentId) &&
        thread.archivedAt === null &&
        // Upstream auto-settle dispatches thread.settle, so this one flag covers both ways in.
        thread.settledOverride !== "settled",
    )
    .toSorted((left, right) => right.updatedAt.localeCompare(left.updatedAt));
}

export function botWorkflowRecordingStarted(
  result: BotWorkflowStartResult,
): BotShowMeRecordingState {
  return { status: "recording", startedAt: result.startedAt };
}

export function botWorkflowRecordingStopped(
  result: BotWorkflowStopResult,
): BotShowMeRecordingState {
  return {
    status: "review",
    steps: result.steps,
    markdown: result.markdown,
    startedAt: result.startedAt,
    stoppedAt: result.stoppedAt,
  };
}

type PlaybookStartTurn = (value: {
  readonly environmentId: EnvironmentId;
  readonly input: {
    readonly threadId: ThreadId;
    readonly message: {
      readonly messageId: MessageId;
      readonly role: "user";
      readonly text: string;
      readonly attachments: readonly [];
    };
    readonly modelSelection?: ModelSelection;
    readonly runtimeMode: RuntimeMode;
    readonly interactionMode: ProviderInteractionMode;
    readonly dispatchMode: "queue";
  };
}) => Promise<AtomCommandResult<unknown, unknown>>;

export async function sendBotPromptNow(input: {
  readonly environmentId: EnvironmentId;
  readonly bot: BotSummary;
  readonly text: string;
  readonly messageId: MessageId;
  readonly startTurn: PlaybookStartTurn;
  readonly threadRuntimeMode?: RuntimeMode | null | undefined;
  readonly threadInteractionMode?: ProviderInteractionMode | null | undefined;
  /** The bot's own model, else the default model for bots, else the thread's current one. */
  readonly modelSelection: ModelSelection | null;
}): Promise<void> {
  if (input.bot.mainThreadId === null) {
    throw new Error("The bot's main thread is not ready.");
  }
  const modelSelection = input.modelSelection ?? undefined;
  await unwrapBotCommandResult(
    input.startTurn({
      environmentId: input.environmentId,
      input: {
        threadId: input.bot.mainThreadId,
        message: {
          messageId: input.messageId,
          role: "user",
          text: input.text,
          attachments: [],
        },
        ...(modelSelection === undefined ? {} : { modelSelection }),
        runtimeMode:
          input.threadRuntimeMode ?? input.bot.defaultRuntimeMode ?? DEFAULT_RUNTIME_MODE,
        interactionMode: input.threadInteractionMode ?? DEFAULT_PROVIDER_INTERACTION_MODE,
        // Behind whatever the bot is already doing, rather than failing while it works.
        dispatchMode: "queue",
      },
    }),
  );
}

export async function runBotPlaybookNow(input: {
  readonly environmentId: EnvironmentId;
  readonly bot: BotSummary;
  readonly playbook: BotPlaybook;
  readonly messageId: MessageId;
  readonly startTurn: PlaybookStartTurn;
  readonly threadRuntimeMode?: RuntimeMode | null | undefined;
  readonly threadInteractionMode?: ProviderInteractionMode | null | undefined;
  /** The bot's own model, else the default model for bots, else the thread's current one. */
  readonly modelSelection: ModelSelection | null;
}): Promise<void> {
  await sendBotPromptNow({
    environmentId: input.environmentId,
    bot: input.bot,
    text: input.playbook.content,
    messageId: input.messageId,
    startTurn: input.startTurn,
    threadRuntimeMode: input.threadRuntimeMode,
    threadInteractionMode: input.threadInteractionMode,
    modelSelection: input.modelSelection,
  });
}

export function isBotMainThreadEmpty(
  shell: Pick<
    EnvironmentThreadShell,
    "itemCount" | "visibleItemCount" | "latestRun" | "latestUserMessageAt" | "runtime"
  > | null,
  detail?: {
    readonly messages: readonly unknown[];
    readonly runs: readonly unknown[];
  } | null,
): boolean {
  if (shell !== null) {
    if (typeof shell.itemCount !== "number") return false;
    return (
      shell.itemCount === 0 &&
      (shell.visibleItemCount ?? 0) === 0 &&
      shell.latestRun === null &&
      shell.latestUserMessageAt === null &&
      !threadRuntimeIsActive(shell.runtime)
    );
  }
  if (detail !== null && detail !== undefined) {
    return detail.messages.length === 0 && detail.runs.length === 0;
  }
  return false;
}

/** A routine posts into the bot's main chat, in a fresh session each run, in the chat's mode. */
export function botScheduleUpsertInput(input: {
  readonly id?: ScheduledTask["id"] | undefined;
  readonly enabled?: boolean | undefined;
  readonly mainThread: {
    readonly id: ThreadId;
    readonly projectId: ScheduledTaskUpsertInput["projectId"];
    readonly runtimeMode: RuntimeMode;
    readonly interactionMode: ProviderInteractionMode;
  };
  readonly title: string;
  readonly prompt: string;
  readonly schedule: ScheduledTaskUpsertSchedule;
  readonly modelSelection: ModelSelection;
}): ScheduledTaskUpsertInput {
  return {
    ...(input.id === undefined ? {} : { id: input.id, requireExisting: true }),
    title: input.title,
    prompt: input.prompt,
    enabled: input.enabled ?? true,
    schedule: input.schedule,
    projectId: input.mainThread.projectId,
    threadId: input.mainThread.id,
    threadMode: "fresh_session",
    workspaceStrategy: { type: "root" },
    modelSelection: input.modelSelection,
    runtimeMode: input.mainThread.runtimeMode,
    interactionMode: input.mainThread.interactionMode,
    createdBy: "user",
    creationSource: "web",
  };
}
