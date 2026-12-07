// Fork: the model and effort pickers for one swarm member, backed by agySwarmEnvironment.setModel.
import { useAtomValue } from "@effect/atom-react";
import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import { threadRuntimeIsActive } from "@t3tools/client-runtime/state/models";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import {
  type AgyBotBudgetStatus,
  type AgySwarmMemberFailureClass,
  type AgySwarmMemberState,
  AuthOrchestrationOperateScope,
  type ModelSelection,
  type ScopedThreadRef,
} from "@t3tools/contracts";
import {
  createModelSelection,
  modelSelectionsEqual,
  pickModelSelection,
} from "@t3tools/shared/model";
import { T, useGT, useMessages, Var } from "gt-react";
import { AlertTriangleIcon, ZapIcon } from "lucide-react";
import { useState } from "react";

import { useEnvironmentSettings } from "~/hooks/useSettings";
import { getCustomModelOptionsByInstance } from "~/modelSelection";
import { providerInstanceEntriesFor } from "~/providerInstances";
import { agySwarmEnvironment } from "~/state/agySwarm";
import { useQuietThreadShell } from "~/state/entities";
import { useEnvironmentProviders } from "~/state/environments";
import { EMPTY_SERVER_PROVIDERS } from "~/state/server";
import { useEnvironmentScope } from "~/state/session";
import { threadEnvironment } from "~/state/threads";
import { useOrchestrationCommand } from "~/state/use-orchestration-command";
import { ProviderModelPicker } from "../chat/ProviderModelPicker";
import { TraitsPicker } from "../chat/TraitsPicker";
import {
  AlertDialog,
  AlertDialogClose,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogPopup,
  AlertDialogTitle,
} from "../ui/alert-dialog";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Checkbox } from "../ui/checkbox";
import { toastManager } from "../ui/toast";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";

const REASONING_OPTION_IDS = new Set([
  "reasoningEffort",
  "effort",
  "thought_level",
  "thinkingLevel",
]);

function extractReasoningEffort(selection: ModelSelection | null): string | undefined {
  const option = selection?.options?.find(
    (entry) => typeof entry.value === "string" && REASONING_OPTION_IDS.has(entry.id),
  );
  return typeof option?.value === "string" ? option.value : undefined;
}

/**
 * Switches a member's model and reasoning effort via `agySwarmEnvironment.setModel`.
 * When moving a working member across providers, prompts to interrupt the active turn cleanly.
 */
export function SwarmMemberModelControls(props: {
  readonly threadRef: ScopedThreadRef;
  readonly memberName: string;
  readonly fallbackModel: string | null;
  readonly memberState?: AgySwarmMemberState | undefined;
  readonly lastFailureClass?: AgySwarmMemberFailureClass | null | undefined;
  readonly swarmThreadRef?: ScopedThreadRef | undefined;
  readonly failoverCount?: number | undefined;
  readonly activeFailoverFrom?: string | null | undefined;
  readonly budgetStatus?: AgyBotBudgetStatus | undefined;
}) {
  const gt = useGT();
  const m = useMessages();
  const shell = useQuietThreadShell(props.threadRef);
  const canOperate = useEnvironmentScope(
    props.threadRef.environmentId,
    AuthOrchestrationOperateScope,
  );
  const canSetSwarmModel = useAtomValue(
    agySwarmEnvironment.setModel.permissionAtom(
      props.swarmThreadRef?.environmentId ?? props.threadRef.environmentId,
    ),
  );
  const settings = useEnvironmentSettings(props.threadRef.environmentId);
  const providers =
    useEnvironmentProviders().get(props.threadRef.environmentId) ?? EMPTY_SERVER_PROVIDERS;
  const setThreadModelSelection = useOrchestrationCommand(threadEnvironment.setModelSelection, {
    label: "change model",
  });
  const setSwarmModel = useOrchestrationCommand(agySwarmEnvironment.setModel, {
    label: "switch swarm member model",
  });

  const [pendingCrossProvider, setPendingCrossProvider] = useState<{
    readonly next: ModelSelection;
    readonly resumeAfter: boolean;
    readonly submitting: boolean;
  } | null>(null);

  const failoverCount = props.failoverCount ?? 0;
  const showFailoverBadge = failoverCount > 0 || Boolean(props.activeFailoverFrom);
  const showBudgetBadge = props.budgetStatus === "warning" || props.budgetStatus === "exceeded";

  const statusBadges = (
    <>
      {showFailoverBadge ? (
        <Tooltip>
          <TooltipTrigger
            render={
              <Badge
                variant="warning"
                size="sm"
                data-testid={`member-failover-badge-${props.memberName}`}
              />
            }
          >
            <ZapIcon />
            {failoverCount > 0 ? gt`Failover ×${{ count: failoverCount }}` : <T>Failover</T>}
          </TooltipTrigger>
          <TooltipPopup>
            {props.activeFailoverFrom
              ? gt`Failed over from ${{ model: props.activeFailoverFrom }}`
              : gt`Automatic model failover triggered ${{ count: failoverCount }} time(s).`}
          </TooltipPopup>
        </Tooltip>
      ) : null}
      {showBudgetBadge ? (
        <Badge
          variant={props.budgetStatus === "exceeded" ? "error" : "warning"}
          size="sm"
          data-testid={`member-budget-badge-${props.memberName}`}
        >
          <AlertTriangleIcon />
          {props.budgetStatus === "exceeded" ? <T>Budget exceeded</T> : <T>Budget warning</T>}
        </Badge>
      ) : null}
    </>
  );

  if (shell === null) {
    return props.fallbackModel || showFailoverBadge || showBudgetBadge ? (
      <div className="flex min-w-0 flex-wrap items-center gap-1">
        {props.fallbackModel ? (
          <span className="block max-w-[9.5rem] truncate font-mono text-2xs text-muted-foreground">
            {props.fallbackModel}
          </span>
        ) : null}
        {statusBadges}
      </div>
    ) : null;
  }

  const selection = shell.modelSelection;
  const entries = providerInstanceEntriesFor(providers, settings, shell.projectId);
  const modelOptions = getCustomModelOptionsByInstance(
    settings,
    providers,
    selection.instanceId,
    selection.model,
  );
  const activeEntry = entries.find((entry) => entry.instanceId === selection.instanceId);
  const isBusy =
    props.memberState === "working" ||
    threadRuntimeIsActive(shell.runtime) ||
    (shell.runtime?.activeRunId ?? null) !== null;
  const canEdit = props.swarmThreadRef !== undefined ? canSetSwarmModel && canOperate : canOperate;

  const commitSwarmModel = async (
    next: ModelSelection,
    options?: { readonly stopIfWorking?: boolean; readonly resume?: boolean },
  ) => {
    if (!props.swarmThreadRef) {
      const result = await setThreadModelSelection({
        environmentId: props.threadRef.environmentId,
        input: { threadId: props.threadRef.threadId, modelSelection: next },
      });
      if (result._tag === "Failure") {
        if (isAtomCommandInterrupted(result)) return;
        toastManager.add({
          type: "error",
          title: gt`Could not change this member's model`,
          description: thrownErrorMessage(squashAtomCommandFailure(result), m) ?? gt`Try again.`,
        });
      }
      return;
    }

    const reasoningEffort = extractReasoningEffort(next);
    const shouldResume = options?.resume ?? props.memberState === "stopped";
    const result = await setSwarmModel({
      environmentId: props.swarmThreadRef.environmentId,
      input: {
        threadId: props.swarmThreadRef.threadId,
        name: props.memberName,
        model: `${next.instanceId}/${next.model}`,
        ...(reasoningEffort ? { reasoningEffort } : {}),
        ...(shouldResume ? { resume: true } : {}),
        ...(options?.stopIfWorking ? { stopIfWorking: true } : {}),
      },
    });
    if (result._tag === "Failure") {
      if (isAtomCommandInterrupted(result)) return;
      toastManager.add({
        type: "error",
        title: gt`Could not switch model for @${{ member: props.memberName }}`,
        description: thrownErrorMessage(squashAtomCommandFailure(result), m) ?? gt`Try again.`,
      });
      return;
    }
    toastManager.add({
      type: "success",
      title: shouldResume
        ? gt`Switched & resumed @${{ member: props.memberName }}`
        : gt`Switched model for @${{ member: props.memberName }}`,
      description: `${next.instanceId}/${next.model}`,
    });
  };

  const apply = async (next: ModelSelection) => {
    if (!canEdit || modelSelectionsEqual(next, selection)) return;
    if (next.instanceId !== selection.instanceId && isBusy) {
      if (props.swarmThreadRef !== undefined) {
        setPendingCrossProvider({ next, resumeAfter: true, submitting: false });
        return;
      }
      toastManager.add({
        type: "info",
        title: gt`${{ member: props.memberName }} is working`,
        description: gt`Switch its provider after this turn ends. A model from the same provider can change now.`,
      });
      return;
    }
    await commitSwarmModel(next);
  };

  const handleConfirmCrossProvider = async () => {
    if (!pendingCrossProvider || pendingCrossProvider.submitting) return;
    const { next, resumeAfter } = pendingCrossProvider;
    setPendingCrossProvider({ next, resumeAfter, submitting: true });
    await commitSwarmModel(next, { stopIfWorking: true, resume: resumeAfter });
    setPendingCrossProvider(null);
  };

  return (
    <div className="flex min-w-0 flex-wrap items-center gap-1">
      <ProviderModelPicker
        environmentId={props.threadRef.environmentId}
        activeInstanceId={selection.instanceId}
        model={selection.model}
        activeModelOptions={selection.options ?? null}
        lockedProvider={null}
        instanceEntries={entries}
        modelOptionsByInstance={modelOptions}
        size="xs"
        compact
        disabled={!canEdit}
        triggerClassName="max-w-[min(9rem,100%)] shrink"
        triggerAriaLabel={gt`Model for ${{ member: props.memberName }}`}
        onInstanceModelChange={(instanceId, model, nextModelOptions) =>
          void apply(
            nextModelOptions !== undefined
              ? createModelSelection(instanceId, model, nextModelOptions)
              : pickModelSelection(selection, instanceId, model),
          )
        }
      />
      {activeEntry ? (
        <TraitsPicker
          size="xs"
          disabled={!canEdit}
          provider={activeEntry.driverKind}
          instanceId={selection.instanceId}
          models={activeEntry.models}
          model={selection.model}
          modelOptions={selection.options ?? []}
          allowPromptInjectedEffort={false}
          triggerClassName="max-w-full"
          onModelOptionsChange={(options) =>
            void apply(createModelSelection(selection.instanceId, selection.model, options))
          }
        />
      ) : null}
      {statusBadges}

      <AlertDialog
        open={pendingCrossProvider !== null}
        onOpenChange={(nextOpen) => {
          if (!nextOpen && !pendingCrossProvider?.submitting) {
            setPendingCrossProvider(null);
          }
        }}
      >
        <AlertDialogPopup data-testid={`set-model-confirm-${props.memberName}`}>
          <AlertDialogHeader>
            <AlertDialogTitle>
              <T>
                Interrupt @<Var>{props.memberName}</Var> to switch provider?
              </T>
            </AlertDialogTitle>
            <AlertDialogDescription>
              <T>
                This worker is currently running a turn. Switching to{" "}
                <Var>
                  {pendingCrossProvider
                    ? `${pendingCrossProvider.next.instanceId}/${pendingCrossProvider.next.model}`
                    : ""}
                </Var>{" "}
                will stop the active turn before changing providers.
              </T>
            </AlertDialogDescription>
          </AlertDialogHeader>
          <div className="px-6 pb-2">
            <label className="flex items-center gap-2 text-xs text-foreground">
              <Checkbox
                checked={pendingCrossProvider?.resumeAfter ?? true}
                disabled={pendingCrossProvider?.submitting}
                onCheckedChange={(checked) => {
                  if (!pendingCrossProvider) return;
                  setPendingCrossProvider({
                    ...pendingCrossProvider,
                    resumeAfter: checked === true,
                  });
                }}
              />
              <span>
                <T>Resume worker immediately on the new provider</T>
              </span>
            </label>
          </div>
          <AlertDialogFooter>
            <AlertDialogClose
              render={<Button variant="ghost" disabled={pendingCrossProvider?.submitting} />}
            >
              <T>Cancel</T>
            </AlertDialogClose>
            <Button
              type="button"
              variant="default"
              disabled={pendingCrossProvider?.submitting}
              data-testid={`set-model-confirm-submit-${props.memberName}`}
              onClick={() => void handleConfirmCrossProvider()}
            >
              {pendingCrossProvider?.submitting ? <T>Switching…</T> : <T>Stop turn & switch</T>}
            </Button>
          </AlertDialogFooter>
        </AlertDialogPopup>
      </AlertDialog>
    </div>
  );
}
