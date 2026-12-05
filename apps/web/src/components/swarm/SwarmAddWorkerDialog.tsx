// Fork: dialog for adding a worker directly from the swarm board UI.
import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import type { AgySwarmSnapshot, ModelSelection, ScopedThreadRef } from "@t3tools/contracts";
import { createModelSelection, pickModelSelection } from "@t3tools/shared/model";
import { T, useGT, useMessages } from "gt-react";
import { useId, useState } from "react";

import { useEnvironmentSettings } from "~/hooks/useSettings";
import { getCustomModelOptionsByInstance } from "~/modelSelection";
import { providerInstanceEntriesFor } from "~/providerInstances";
import { agySwarmEnvironment } from "~/state/agySwarm";
import { useQuietThreadShell } from "~/state/entities";
import { useEnvironmentProviders } from "~/state/environments";
import { EMPTY_SERVER_PROVIDERS } from "~/state/server";
import { useOrchestrationCommand } from "~/state/use-orchestration-command";
import { ProviderModelPicker } from "../chat/ProviderModelPicker";
import { TraitsPicker } from "../chat/TraitsPicker";
import { Button } from "../ui/button";
import {
  Dialog,
  DialogAction,
  DialogClose,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "../ui/dialog";
import { Input } from "../ui/input";
import { Textarea } from "../ui/textarea";
import { toastManager } from "../ui/toast";
import { MAIN_CHANNEL, parseDelimitedList, visibleChannels } from "./swarmBoard.logic";

const VALID_MEMBER_NAME = /^[a-z0-9][a-z0-9_-]{0,39}$/u;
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

export function SwarmAddWorkerDialog(props: {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly swarm: AgySwarmSnapshot;
  readonly threadRef: ScopedThreadRef;
}) {
  const gt = useGT();
  const m = useMessages();
  const idBase = useId();
  const [name, setName] = useState("");
  const [brief, setBrief] = useState("");
  const [workspace, setWorkspace] = useState<"inherit" | "worktree">("inherit");
  const [readOnly, setReadOnly] = useState(false);
  const [manager, setManager] = useState(false);
  const [customSelection, setCustomSelection] = useState<ModelSelection | null>(null);
  const [selectedChannels, setSelectedChannels] = useState<ReadonlySet<string>>(() => new Set());
  const [ownsRaw, setOwnsRaw] = useState("");
  const [pending, setPending] = useState(false);
  const [submitError, setSubmitError] = useState<string | null>(null);

  const coordinatorRef = scopeThreadRef(
    props.threadRef.environmentId,
    props.swarm.coordinatorThreadId,
  );
  const coordinatorShell = useQuietThreadShell(coordinatorRef);
  const settings = useEnvironmentSettings(props.threadRef.environmentId);
  const providers =
    useEnvironmentProviders().get(props.threadRef.environmentId) ?? EMPTY_SERVER_PROVIDERS;
  const activeSelection = customSelection ?? coordinatorShell?.modelSelection ?? null;
  const instanceEntries =
    coordinatorShell !== null
      ? providerInstanceEntriesFor(providers, settings, coordinatorShell.projectId)
      : [];
  const modelOptionsByInstance =
    activeSelection !== null
      ? getCustomModelOptionsByInstance(
          settings,
          providers,
          activeSelection.instanceId,
          activeSelection.model,
        )
      : undefined;
  const activeEntry =
    activeSelection !== null
      ? instanceEntries.find((entry) => entry.instanceId === activeSelection.instanceId)
      : undefined;
  const extraChannels = visibleChannels(props.swarm).filter((ch) => ch !== MAIN_CHANNEL);

  const addWorker = useOrchestrationCommand(agySwarmEnvironment.add, {
    label: "add swarm worker",
  });

  const normalizedName = name.trim().toLowerCase();
  const nameInvalid = normalizedName.length > 0 && !VALID_MEMBER_NAME.test(normalizedName);
  const nameTaken =
    normalizedName.length > 0 &&
    props.swarm.members.some((member) => member.name === normalizedName);
  const canSubmit =
    !pending && normalizedName.length > 0 && !nameInvalid && !nameTaken && brief.trim().length > 0;

  const resetForm = () => {
    setName("");
    setBrief("");
    setWorkspace("inherit");
    setReadOnly(false);
    setManager(false);
    setCustomSelection(null);
    setSelectedChannels(new Set());
    setOwnsRaw("");
    setSubmitError(null);
  };

  const toggleChannel = (channel: string) => {
    setSelectedChannels((current) => {
      const next = new Set(current);
      if (next.has(channel)) next.delete(channel);
      else next.add(channel);
      return next;
    });
  };

  const handleOpenChange = (nextOpen: boolean) => {
    if (!nextOpen && !pending) {
      setSubmitError(null);
    }
    props.onOpenChange(nextOpen);
  };

  const handleSubmit = async () => {
    if (!canSubmit) return;
    setPending(true);
    setSubmitError(null);
    const owns = parseDelimitedList(ownsRaw);
    const chosenChannels = [...selectedChannels].filter((ch) => extraChannels.includes(ch));
    const customModel =
      customSelection !== null ? `${customSelection.instanceId}/${customSelection.model}` : "";
    const reasoningEffort = extractReasoningEffort(customSelection);
    const result = await addWorker({
      environmentId: props.threadRef.environmentId,
      input: {
        threadId: props.threadRef.threadId,
        name: normalizedName,
        brief: brief.trim(),
        workspace: readOnly ? "inherit" : workspace,
        ...(readOnly ? { readOnly: true } : {}),
        ...(manager ? { manager: true } : {}),
        ...(customModel ? { model: customModel } : {}),
        ...(reasoningEffort ? { reasoningEffort } : {}),
        ...(chosenChannels.length > 0 ? { channels: chosenChannels } : {}),
        ...(owns.length > 0 ? { owns } : {}),
      },
    });
    setPending(false);
    if (result._tag === "Failure") {
      if (isAtomCommandInterrupted(result)) return;
      setSubmitError(
        thrownErrorMessage(squashAtomCommandFailure(result), m) ??
          gt`Could not add worker. Try again.`,
      );
      return;
    }
    toastManager.add({
      type: "success",
      title: gt`Added @${{ name: normalizedName }}`,
      description: result.value.message,
    });
    resetForm();
    props.onOpenChange(false);
  };

  return (
    <Dialog open={props.open} onOpenChange={handleOpenChange}>
      <DialogPopup>
        <DialogHeader>
          <DialogTitle>
            <T>Add worker</T>
          </DialogTitle>
          <DialogDescription>
            <T>Spawn a new member on this swarm board with its own brief.</T>
          </DialogDescription>
        </DialogHeader>
        <DialogPanel>
          <div className="flex flex-col gap-3">
            <div className="flex flex-col gap-1.5">
              <label htmlFor={`${idBase}-name`} className="text-xs font-medium text-foreground">
                <T>Name</T>
              </label>
              <Input
                id={`${idBase}-name`}
                value={name}
                placeholder={gt`e.g. reviewer, api-fix`}
                disabled={pending}
                aria-invalid={nameInvalid || nameTaken || undefined}
                onChange={(event) => setName(event.currentTarget.value)}
              />
              {nameInvalid ? (
                <p className="text-xs text-destructive-foreground">
                  <T>Use lowercase letters, digits, hyphens, or underscores.</T>
                </p>
              ) : nameTaken ? (
                <p className="text-xs text-destructive-foreground">
                  <T>A member with that name already exists.</T>
                </p>
              ) : null}
            </div>
            <div className="flex flex-col gap-1.5">
              <label htmlFor={`${idBase}-brief`} className="text-xs font-medium text-foreground">
                <T>Brief</T>
              </label>
              <Textarea
                id={`${idBase}-brief`}
                rows={3}
                value={brief}
                disabled={pending}
                placeholder={gt`What this worker owns and what done looks like`}
                onChange={(event) => setBrief(event.currentTarget.value)}
              />
            </div>
            <div className="flex flex-col gap-1.5">
              <span className="text-xs font-medium text-foreground">
                <T>Workspace</T>
              </span>
              <div className="flex flex-wrap gap-2">
                <Button
                  type="button"
                  size="xs"
                  variant={workspace === "inherit" ? "default" : "outline"}
                  aria-pressed={workspace === "inherit"}
                  disabled={pending}
                  onClick={() => setWorkspace("inherit")}
                >
                  <T>Shared workspace</T>
                </Button>
                <Button
                  type="button"
                  size="xs"
                  variant={workspace === "worktree" && !readOnly ? "default" : "outline"}
                  aria-pressed={workspace === "worktree" && !readOnly}
                  disabled={pending || readOnly}
                  onClick={() => setWorkspace("worktree")}
                >
                  <T>Isolated worktree</T>
                </Button>
              </div>
            </div>
            <div className="flex flex-col gap-1.5">
              <span className="text-xs font-medium text-foreground">
                <T>Role options</T>
              </span>
              <div className="flex flex-wrap gap-2">
                <Button
                  type="button"
                  size="xs"
                  variant={readOnly ? "default" : "outline"}
                  aria-pressed={readOnly}
                  disabled={pending}
                  onClick={() => {
                    setReadOnly((current) => {
                      const next = !current;
                      if (next) setWorkspace("inherit");
                      return next;
                    });
                  }}
                >
                  <T>Read-only</T>
                </Button>
                <Button
                  type="button"
                  size="xs"
                  variant={manager ? "default" : "outline"}
                  aria-pressed={manager}
                  disabled={pending}
                  onClick={() => setManager((current) => !current)}
                >
                  <T>Delegated manager</T>
                </Button>
              </div>
              {readOnly ? (
                <p className="text-xs text-muted-foreground">
                  <T>Read-only workers share the workspace and cannot edit repository files.</T>
                </p>
              ) : null}
            </div>
            <div className="flex flex-col gap-1.5">
              <div className="flex items-center justify-between gap-2">
                <span className="text-xs font-medium text-foreground">
                  <T>Model</T>
                </span>
                {customSelection !== null ? (
                  <Button
                    type="button"
                    size="micro"
                    variant="ghost-muted"
                    disabled={pending}
                    onClick={() => setCustomSelection(null)}
                  >
                    <T>Inherit coordinator</T>
                  </Button>
                ) : (
                  <span className="text-2xs text-muted-foreground">
                    <T>Inherits coordinator</T>
                  </span>
                )}
              </div>
              {activeSelection !== null && modelOptionsByInstance !== undefined ? (
                <div className="flex flex-wrap items-center gap-1.5">
                  <ProviderModelPicker
                    environmentId={props.threadRef.environmentId}
                    activeInstanceId={activeSelection.instanceId}
                    model={activeSelection.model}
                    activeModelOptions={activeSelection.options ?? null}
                    lockedProvider={null}
                    instanceEntries={instanceEntries}
                    modelOptionsByInstance={modelOptionsByInstance}
                    size="xs"
                    disabled={pending}
                    triggerAriaLabel={gt`Worker model`}
                    onInstanceModelChange={(instanceId, nextModel, nextModelOptions) =>
                      setCustomSelection(
                        nextModelOptions !== undefined
                          ? createModelSelection(instanceId, nextModel, nextModelOptions)
                          : pickModelSelection(activeSelection, instanceId, nextModel),
                      )
                    }
                  />
                  {activeEntry ? (
                    <TraitsPicker
                      size="xs"
                      disabled={pending}
                      provider={activeEntry.driverKind}
                      instanceId={activeSelection.instanceId}
                      models={activeEntry.models}
                      model={activeSelection.model}
                      modelOptions={activeSelection.options ?? []}
                      allowPromptInjectedEffort={false}
                      onModelOptionsChange={(options) =>
                        setCustomSelection(
                          createModelSelection(
                            activeSelection.instanceId,
                            activeSelection.model,
                            options,
                          ),
                        )
                      }
                    />
                  ) : null}
                </div>
              ) : (
                <p className="text-xs text-muted-foreground">
                  <T>Uses the coordinator's current model.</T>
                </p>
              )}
            </div>
            {extraChannels.length > 0 ? (
              <div className="flex flex-col gap-1.5">
                <span className="text-xs font-medium text-foreground">
                  <T>Channels (optional)</T>
                </span>
                <div className="flex flex-wrap gap-1.5">
                  {extraChannels.map((channel) => {
                    const active = selectedChannels.has(channel);
                    return (
                      <Button
                        key={channel}
                        type="button"
                        size="xs"
                        variant={active ? "default" : "outline"}
                        aria-pressed={active}
                        disabled={pending}
                        onClick={() => toggleChannel(channel)}
                      >
                        #{channel}
                      </Button>
                    );
                  })}
                </div>
              </div>
            ) : null}
            <div className="flex flex-col gap-1.5">
              <label htmlFor={`${idBase}-owns`} className="text-xs font-medium text-foreground">
                <T>Owned paths (optional)</T>
              </label>
              <Input
                id={`${idBase}-owns`}
                size="sm"
                value={ownsRaw}
                disabled={pending}
                placeholder={gt`src/api/, tests/`}
                onChange={(event) => setOwnsRaw(event.currentTarget.value)}
              />
            </div>
            {submitError ? (
              <p role="alert" className="text-xs text-destructive-foreground">
                {submitError}
              </p>
            ) : null}
          </div>
        </DialogPanel>
        <DialogFooter>
          <DialogClose render={<Button variant="ghost" disabled={pending} />}>
            <T>Cancel</T>
          </DialogClose>
          <DialogAction disabled={!canSubmit} onClick={() => void handleSubmit()}>
            {pending ? <T>Adding…</T> : <T>Add worker</T>}
          </DialogAction>
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}
