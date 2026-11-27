import {
  DEFAULT_PROVIDER_INTERACTION_MODE,
  DEFAULT_RUNTIME_MODE,
  type BotInboxDismissInput,
  type BotInboxItem,
  type BotInboxRespondInput,
  type BotPlaybook,
  type BotSummary,
  type BotWorkflowStartResult,
  type BotWorkflowStopResult,
  type EnvironmentId,
  type MessageId,
  type ModelSelection,
  type ProjectId,
  type ProviderApprovalDecision,
  type ProviderInteractionMode,
  type ProviderUserInputAnswers,
  type RuntimeMode,
  type ScheduledTask,
  type ScheduledTaskUpsertInput,
  type ScheduledTaskUpsertSchedule,
  type ThreadId,
} from "@t3tools/contracts";
import {
  squashAtomCommandFailure,
  type AtomCommandResult,
} from "@t3tools/client-runtime/state/runtime";

import type { BotShowMeRecordingState } from "./BotWorkspaceRightPanel";

type BotProviderModelOptionSource = {
  readonly instanceId: ModelSelection["instanceId"];
  readonly displayName: string;
  readonly enabled: boolean;
  readonly models: ReadonlyArray<{
    readonly slug: string;
    readonly name: string;
  }>;
};

export function botPreferredModelOptions(
  entries: ReadonlyArray<BotProviderModelOptionSource>,
): Array<{ readonly id: string; readonly label: string; readonly selection: ModelSelection }> {
  return entries
    .filter((entry) => entry.enabled)
    .flatMap((entry) =>
      entry.models.map((model) => ({
        id: JSON.stringify([entry.instanceId, model.slug]),
        label: `${entry.displayName} · ${model.name}`,
        selection: { instanceId: entry.instanceId, model: model.slug },
      })),
    );
}

export async function unwrapBotCommandResult<A, E>(
  command: Promise<AtomCommandResult<A, E>>,
): Promise<A> {
  const result = await command;
  if (result._tag === "Failure") throw squashAtomCommandFailure(result);
  return result.value;
}

export function botSchedulesForBot(
  tasks: readonly ScheduledTask[],
  botId: BotSummary["id"],
): readonly ScheduledTask[] {
  return tasks.filter((task) => task.managedByBotId === botId);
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

type BotInboxRespondTransportInput = BotInboxRespondInput & {
  readonly botId?: BotInboxItem["botId"] | undefined;
  readonly decision?: ProviderApprovalDecision | undefined;
  readonly answers?: ProviderUserInputAnswers | undefined;
  readonly feedback?: string | undefined;
};

export async function respondToBotInboxItem(input: {
  readonly item: BotInboxItem;
  readonly response: {
    readonly status: BotInboxRespondInput["status"];
    readonly response?: string | undefined;
    readonly decision?: ProviderApprovalDecision | undefined;
    readonly answers?: ProviderUserInputAnswers | undefined;
    readonly feedback?: string | undefined;
  };
  readonly respond: (input: BotInboxRespondInput) => Promise<AtomCommandResult<unknown, unknown>>;
  readonly dismiss: (input: BotInboxDismissInput) => Promise<AtomCommandResult<unknown, unknown>>;
}): Promise<void> {
  if (input.response.status === "dismissed") {
    await unwrapBotCommandResult(input.dismiss({ botId: input.item.botId, itemId: input.item.id }));
    return;
  }
  const request: BotInboxRespondTransportInput = {
    id: input.item.id,
    botId: input.item.botId,
    status: "resolved",
    decision: input.response.decision,
    answers: input.response.answers,
    feedback: input.response.feedback,
    response: input.response.response,
  };
  await unwrapBotCommandResult(input.respond(request));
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
    readonly dispatchMode: "start";
  };
}) => Promise<AtomCommandResult<unknown, unknown>>;

export async function runBotPlaybookNow(input: {
  readonly environmentId: EnvironmentId;
  readonly bot: BotSummary;
  readonly playbook: BotPlaybook;
  readonly messageId: MessageId;
  readonly startTurn: PlaybookStartTurn;
  readonly threadRuntimeMode?: RuntimeMode | null | undefined;
  readonly threadInteractionMode?: ProviderInteractionMode | null | undefined;
  readonly threadModelSelection?: ModelSelection | null | undefined;
}): Promise<void> {
  if (input.bot.mainThreadId === null) {
    throw new Error("The bot's main thread is not ready.");
  }
  const modelSelection =
    input.bot.preferredModelSelection ?? input.threadModelSelection ?? undefined;
  await unwrapBotCommandResult(
    input.startTurn({
      environmentId: input.environmentId,
      input: {
        threadId: input.bot.mainThreadId,
        message: {
          messageId: input.messageId,
          role: "user",
          text: input.playbook.content,
          attachments: [],
        },
        ...(modelSelection === undefined ? {} : { modelSelection }),
        runtimeMode:
          input.threadRuntimeMode ?? input.bot.defaultRuntimeMode ?? DEFAULT_RUNTIME_MODE,
        interactionMode: input.threadInteractionMode ?? DEFAULT_PROVIDER_INTERACTION_MODE,
        dispatchMode: "start",
      },
    }),
  );
}

export function botScheduleUpsertInput(input: {
  readonly bot: BotSummary;
  readonly title: string;
  readonly prompt: string;
  readonly projectId: ProjectId;
  readonly schedule: ScheduledTaskUpsertSchedule;
  readonly modelSelection: ModelSelection;
  readonly runtimeMode?: RuntimeMode | null | undefined;
  readonly interactionMode?: ProviderInteractionMode | null | undefined;
}): ScheduledTaskUpsertInput {
  return {
    title: input.title,
    prompt: input.prompt,
    enabled: true,
    schedule: input.schedule,
    projectId: input.projectId,
    managedByBotId: input.bot.id,
    workspaceStrategy: { type: "root" },
    modelSelection: input.modelSelection,
    runtimeMode: input.runtimeMode ?? input.bot.defaultRuntimeMode ?? DEFAULT_RUNTIME_MODE,
    interactionMode: input.interactionMode ?? DEFAULT_PROVIDER_INTERACTION_MODE,
    createdBy: "user",
    creationSource: "web",
  };
}
