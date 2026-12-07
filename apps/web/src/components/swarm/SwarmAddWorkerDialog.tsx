// Fork: dialog for adding a worker directly from the swarm board UI.
import { useAtomValue } from "@effect/atom-react";
import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import {
  AGY_FAILOVER_TRIGGERS,
  AGY_FALLBACK_MODEL_CHAIN_MAX_LENGTH,
  type AgyBudgetExceedAction,
  type AgyFailoverTrigger,
  type AgyFallbackModelEntry,
  type AgyOperationalBudget,
  type AgySwarmSnapshot,
  type BotId,
  type ModelSelection,
  type ScopedThreadRef,
} from "@t3tools/contracts";
import { createModelSelection, pickModelSelection } from "@t3tools/shared/model";
import { msg, T, useGT, useMessages, Var, type Msg } from "gt-react";
import { HexagonIcon, PlusIcon, Trash2Icon, UsersIcon } from "lucide-react";
import { useId, useState } from "react";

import { parseOptionalPositiveFloat, parseOptionalPositiveInt } from "~/agy/swarm/swarmFormatters";
import { sanitizeSwarmMemberName } from "~/agy/unification";
import { BotBeeAvatar } from "~/components/bots/bee/BotBeeAvatar";
import { useEnvironmentSettings } from "~/hooks/useSettings";
import { cn } from "~/lib/utils";
import { getCustomModelOptionsByInstance } from "~/modelSelection";
import { providerInstanceEntriesFor } from "~/providerInstances";
import { agySwarmEnvironment } from "~/state/agySwarm";
import { botsListAtom } from "~/state/bots";
import { useQuietThreadShell } from "~/state/entities";
import { useEnvironmentProviders } from "~/state/environments";
import { EMPTY_SERVER_PROVIDERS } from "~/state/server";
import { useOrchestrationCommand } from "~/state/use-orchestration-command";
import { ProviderModelPicker } from "../chat/ProviderModelPicker";
import { TraitsPicker } from "../chat/TraitsPicker";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Checkbox } from "../ui/checkbox";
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
import { Label } from "../ui/label";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { Textarea } from "../ui/textarea";
import { toastManager } from "../ui/toast";
import { MAIN_CHANNEL, parseDelimitedList, visibleChannels } from "./swarmBoard.logic";

const VALID_MEMBER_NAME = /^[a-z0-9][a-z0-9_-]{0,39}$/u;
const FORK_NONE_VALUE = "__none__";
const REASONING_OPTION_IDS = new Set([
  "reasoningEffort",
  "effort",
  "thought_level",
  "thinkingLevel",
]);

const TRIGGER_LABELS: Readonly<Record<AgyFailoverTrigger, string | Msg>> = {
  usage_limit: msg("Usage limit"),
  rate_limit: msg("Rate limit"),
  transient_error: msg("Transient error"),
};

const EXCEED_ACTIONS: readonly AgyBudgetExceedAction[] = ["warn", "pause_and_ask", "stop"];
const EXCEED_ACTION_LABELS: Readonly<Record<AgyBudgetExceedAction, string | Msg>> = {
  warn: msg("Warn only"),
  pause_and_ask: msg("Pause and ask"),
  stop: msg("Stop run"),
};

function extractReasoningEffort(selection: ModelSelection | null): string | undefined {
  const option = selection?.options?.find(
    (entry) => typeof entry.value === "string" && REASONING_OPTION_IDS.has(entry.id),
  );
  return typeof option?.value === "string" ? option.value : undefined;
}

export type SwarmAddWorkerTab = "specialist" | "bot";

export function SwarmAddWorkerDialog(props: {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly swarm: AgySwarmSnapshot;
  readonly threadRef: ScopedThreadRef;
  readonly initialTab?: SwarmAddWorkerTab | undefined;
}) {
  const gt = useGT();
  const m = useMessages();
  const idBase = useId();
  const [activeTab, setActiveTab] = useState<SwarmAddWorkerTab>(props.initialTab ?? "specialist");
  const [selectedBotId, setSelectedBotId] = useState<BotId | null>(null);
  const [name, setName] = useState("");
  const [brief, setBrief] = useState("");
  const [workspace, setWorkspace] = useState<"inherit" | "worktree">("inherit");
  const [readOnly, setReadOnly] = useState(false);
  const [manager, setManager] = useState(false);
  const [forkSource, setForkSource] = useState<string>(FORK_NONE_VALUE);
  const [customSelection, setCustomSelection] = useState<ModelSelection | null>(null);
  const [fallbackModels, setFallbackModels] = useState<
    ReadonlyArray<{ readonly key: string; readonly entry: AgyFallbackModelEntry }>
  >([]);
  const [fallbackSeq, setFallbackSeq] = useState(1);
  const [selectedChannels, setSelectedChannels] = useState<ReadonlySet<string>>(() => new Set());
  const [selectedTaskNodeIds, setSelectedTaskNodeIds] = useState<ReadonlySet<string>>(
    () => new Set(),
  );
  const [ownsRaw, setOwnsRaw] = useState("");
  const [showAdvanced, setShowAdvanced] = useState(false);
  const [maxTokensRaw, setMaxTokensRaw] = useState("");
  const [maxTurnsRaw, setMaxTurnsRaw] = useState("");
  const [maxDurationRaw, setMaxDurationRaw] = useState("");
  const [maxSpendRaw, setMaxSpendRaw] = useState("");
  const [budgetOnExceed, setBudgetOnExceed] = useState<AgyBudgetExceedAction>("pause_and_ask");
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
  const dagNodes = props.swarm.plan?.dag?.nodes ?? [];
  const allActiveBots = useAtomValue(botsListAtom);
  const environmentBots = allActiveBots.filter(
    (bot) => bot.environmentId === props.threadRef.environmentId && bot.archivedAt === null,
  );
  const activeBotMemberIds = new Set(
    props.swarm.members
      .filter((member) => member.state !== "killed" && member.botId != null)
      .map((member) => member.botId),
  );
  const selectedBot =
    selectedBotId === null
      ? null
      : (environmentBots.find((bot) => bot.id === selectedBotId) ?? null);

  const addWorker = useOrchestrationCommand(agySwarmEnvironment.add, {
    label: "add swarm worker",
  });

  const normalizedName = name.trim().toLowerCase();
  const nameInvalid = normalizedName.length > 0 && !VALID_MEMBER_NAME.test(normalizedName);
  const nameTaken =
    normalizedName.length > 0 &&
    props.swarm.members.some((member) => member.name === normalizedName);
  const botRequirementMet = activeTab !== "bot" || selectedBot !== null;
  const canSubmit =
    !pending &&
    botRequirementMet &&
    normalizedName.length > 0 &&
    !nameInvalid &&
    !nameTaken &&
    brief.trim().length > 0;

  const resetForm = () => {
    setActiveTab(props.initialTab ?? "specialist");
    setSelectedBotId(null);
    setName("");
    setBrief("");
    setWorkspace("inherit");
    setReadOnly(false);
    setManager(false);
    setForkSource(FORK_NONE_VALUE);
    setCustomSelection(null);
    setFallbackModels([]);
    setSelectedChannels(new Set());
    setSelectedTaskNodeIds(new Set());
    setOwnsRaw("");
    setMaxTokensRaw("");
    setMaxTurnsRaw("");
    setMaxDurationRaw("");
    setMaxSpendRaw("");
    setBudgetOnExceed("pause_and_ask");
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

  const toggleTaskNode = (nodeId: string) => {
    setSelectedTaskNodeIds((current) => {
      const next = new Set(current);
      if (next.has(nodeId)) next.delete(nodeId);
      else next.add(nodeId);
      return next;
    });
  };

  const handleAddFallback = () => {
    if (fallbackModels.length >= AGY_FALLBACK_MODEL_CHAIN_MAX_LENGTH) return;
    const seedSelection =
      activeSelection ??
      (() => {
        const entry = instanceEntries.find((candidate) => candidate.models.length > 0);
        const firstModel = entry?.models[0];
        return entry && firstModel
          ? { instanceId: entry.instanceId, model: firstModel.slug }
          : null;
      })();
    if (!seedSelection) return;
    const key = `fb-${fallbackSeq}`;
    setFallbackSeq((seq) => seq + 1);
    setFallbackModels((current) => [
      ...current,
      { key, entry: { selection: seedSelection, triggerOn: ["usage_limit", "rate_limit"] } },
    ]);
  };

  const updateFallbackSelection = (targetKey: string, nextSelection: ModelSelection) => {
    setFallbackModels((current) =>
      current.map((item) =>
        item.key === targetKey
          ? { ...item, entry: { ...item.entry, selection: nextSelection } }
          : item,
      ),
    );
  };

  const toggleFallbackTrigger = (targetKey: string, trigger: AgyFailoverTrigger) => {
    setFallbackModels((current) =>
      current.map((item) => {
        if (item.key !== targetKey) return item;
        const exists = item.entry.triggerOn.includes(trigger);
        const nextTriggers = exists
          ? item.entry.triggerOn.filter((candidate) => candidate !== trigger)
          : [...item.entry.triggerOn, trigger];
        return {
          ...item,
          entry: {
            ...item.entry,
            triggerOn: nextTriggers.length > 0 ? nextTriggers : [trigger],
          },
        };
      }),
    );
  };

  const removeFallback = (targetKey: string) => {
    setFallbackModels((current) => current.filter((item) => item.key !== targetKey));
  };

  const buildOptionalBudget = (): AgyOperationalBudget | undefined => {
    const maxTokensPerRun = parseOptionalPositiveInt(maxTokensRaw);
    const maxTurnsPerRun = parseOptionalPositiveInt(maxTurnsRaw);
    const maxDurationSec = parseOptionalPositiveInt(maxDurationRaw);
    const maxDailySpendUsd = parseOptionalPositiveFloat(maxSpendRaw);
    if (
      maxTokensPerRun === null &&
      maxTurnsPerRun === null &&
      maxDurationSec === null &&
      maxDailySpendUsd === null
    ) {
      return undefined;
    }
    return {
      maxTokensPerRun,
      maxTurnsPerRun,
      maxDurationSec,
      maxDailyTokens: null,
      maxDailySpendUsd,
      warningThresholdPct: 80,
      onExceed: budgetOnExceed,
    };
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
    const chosenTaskNodes = [...selectedTaskNodeIds].filter((id) =>
      dagNodes.some((node) => node.id === id),
    );
    const customModel =
      activeTab === "specialist" && customSelection !== null
        ? `${customSelection.instanceId}/${customSelection.model}`
        : "";
    const reasoningEffort =
      activeTab === "specialist" ? extractReasoningEffort(customSelection) : undefined;
    const budget = activeTab === "specialist" ? buildOptionalBudget() : undefined;
    const result = await addWorker({
      environmentId: props.threadRef.environmentId,
      input: {
        threadId: props.threadRef.threadId,
        name: normalizedName,
        brief: brief.trim(),
        workspace: readOnly ? "inherit" : workspace,
        ...(readOnly ? { readOnly: true } : {}),
        ...(activeTab === "bot" && selectedBot !== null ? { botId: selectedBot.id } : {}),
        ...(activeTab === "specialist" && manager ? { manager: true } : {}),
        ...(activeTab === "specialist" && forkSource !== FORK_NONE_VALUE
          ? { fork: forkSource }
          : {}),
        ...(customModel ? { model: customModel } : {}),
        ...(reasoningEffort ? { reasoningEffort } : {}),
        ...(activeTab === "specialist" && fallbackModels.length > 0
          ? { fallbackModels: fallbackModels.map((item) => item.entry) }
          : {}),
        ...(budget ? { budget } : {}),
        ...(activeTab === "specialist" && chosenChannels.length > 0
          ? { channels: chosenChannels }
          : {}),
        ...(activeTab === "specialist" && chosenTaskNodes.length > 0
          ? { taskNodeIds: chosenTaskNodes }
          : {}),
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
            <div
              role="tablist"
              aria-label={gt`Worker source`}
              className="grid grid-cols-2 gap-1.5 rounded-lg border border-border/70 bg-muted/30 p-1"
            >
              <Button
                type="button"
                role="tab"
                size="xs"
                variant={activeTab === "specialist" ? "default" : "ghost"}
                aria-selected={activeTab === "specialist"}
                disabled={pending}
                data-testid="add-worker-tab-specialist"
                onClick={() => {
                  setActiveTab("specialist");
                  setSubmitError(null);
                }}
              >
                <UsersIcon aria-hidden />
                <T>New Specialist</T>
              </Button>
              <Button
                type="button"
                role="tab"
                size="xs"
                variant={activeTab === "bot" ? "default" : "ghost"}
                aria-selected={activeTab === "bot"}
                disabled={pending}
                data-testid="add-worker-tab-bot"
                onClick={() => {
                  setActiveTab("bot");
                  setSubmitError(null);
                }}
              >
                <HexagonIcon aria-hidden />
                <T>Recruit Persistent Bot</T>
              </Button>
            </div>

            {activeTab === "bot" ? (
              <div className="flex flex-col gap-2" data-testid="add-worker-bot-picker">
                <span className="text-xs font-medium text-foreground">
                  <T>Select a persistent bot</T>
                </span>
                {environmentBots.length === 0 ? (
                  <p className="rounded-lg border border-border/60 bg-muted/20 px-3 py-2.5 text-xs text-muted-foreground">
                    <T>
                      No active persistent bots found in this environment. Create a bot in the Bots
                      Hive first to recruit it here.
                    </T>
                  </p>
                ) : (
                  <div className="flex max-h-52 flex-col gap-1.5 overflow-y-auto rounded-lg border border-border/70 p-1.5">
                    {environmentBots.map((bot) => {
                      const isSelected = selectedBotId === bot.id;
                      const alreadyRecruited = activeBotMemberIds.has(bot.id);
                      const modelName = bot.preferredModelSelection?.model ?? null;
                      return (
                        <button
                          key={bot.id}
                          type="button"
                          disabled={pending}
                          data-testid={`recruit-bot-option-${bot.id}`}
                          aria-pressed={isSelected}
                          onClick={() => {
                            setSelectedBotId(bot.id);
                            const taken = new Set(props.swarm.members.map((member) => member.name));
                            setName(sanitizeSwarmMemberName(bot.handle || bot.name, taken));
                          }}
                          className={cn(
                            "flex items-center gap-2.5 rounded-md border px-2.5 py-2 text-left transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
                            isSelected
                              ? "border-primary/60 bg-primary/8"
                              : "border-transparent hover:bg-muted/40",
                          )}
                        >
                          <BotBeeAvatar bot={bot} color={bot.avatar.color} tier="micro" size={28} />
                          <div className="flex min-w-0 flex-1 flex-col gap-0.5">
                            <div className="flex flex-wrap items-center gap-1.5">
                              <span className="truncate text-xs font-semibold text-foreground">
                                {bot.name}
                              </span>
                              <span className="truncate font-mono text-2xs text-muted-foreground">
                                @{bot.handle}
                              </span>
                              {alreadyRecruited ? (
                                <Badge size="sm" variant="secondary">
                                  <T>In swarm</T>
                                </Badge>
                              ) : null}
                            </div>
                            {bot.title ? (
                              <span className="truncate text-2xs text-muted-foreground">
                                {bot.title}
                              </span>
                            ) : null}
                          </div>
                          {modelName ? (
                            <Badge size="sm" variant="outline">
                              {modelName}
                            </Badge>
                          ) : null}
                        </button>
                      );
                    })}
                  </div>
                )}
              </div>
            ) : null}

            <div className="flex flex-col gap-1.5">
              <label htmlFor={`${idBase}-name`} className="text-xs font-medium text-foreground">
                {activeTab === "bot" ? <T>Swarm member name</T> : <T>Name</T>}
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
                {activeTab === "specialist" ? (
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
                ) : null}
              </div>
              {readOnly ? (
                <p className="text-xs text-muted-foreground">
                  <T>Read-only workers share the workspace and cannot edit repository files.</T>
                </p>
              ) : null}
            </div>
            {activeTab === "bot" ? (
              <div className="flex flex-col gap-1.5">
                <Label htmlFor={`${idBase}-bot-owns`}>
                  <T>Owns paths (optional)</T>
                </Label>
                <Input
                  id={`${idBase}-bot-owns`}
                  size="sm"
                  value={ownsRaw}
                  disabled={pending}
                  placeholder={gt`e.g. apps/web/src/agy, docs/`}
                  onChange={(event) => setOwnsRaw(event.currentTarget.value)}
                />
              </div>
            ) : null}
            {activeTab === "specialist" ? (
              <>
                <div className="flex flex-col gap-1.5">
                  <Label htmlFor={`${idBase}-fork`}>
                    <T>Fork conversation from (optional)</T>
                  </Label>
                  <Select
                    value={forkSource}
                    disabled={pending}
                    onValueChange={(value) => {
                      if (value !== null) setForkSource(value);
                    }}
                  >
                    <SelectTrigger
                      id={`${idBase}-fork`}
                      size="sm"
                      data-testid="add-worker-fork-select"
                    >
                      <SelectValue>
                        {forkSource === FORK_NONE_VALUE ? gt`Start fresh` : `@${forkSource}`}
                      </SelectValue>
                    </SelectTrigger>
                    <SelectPopup>
                      <SelectItem value={FORK_NONE_VALUE}>{gt`Start fresh`}</SelectItem>
                      {props.swarm.members.map((member) => (
                        <SelectItem key={member.name} value={member.name}>
                          @{member.name}
                        </SelectItem>
                      ))}
                    </SelectPopup>
                  </Select>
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
                {dagNodes.length > 0 ? (
                  <div className="flex flex-col gap-1.5">
                    <span className="text-xs font-medium text-foreground">
                      <T>Assign DAG tasks (optional)</T>
                    </span>
                    <div className="flex flex-wrap gap-1.5">
                      {dagNodes.map((node) => {
                        const active = selectedTaskNodeIds.has(node.id);
                        return (
                          <Button
                            key={node.id}
                            type="button"
                            size="xs"
                            variant={active ? "default" : "outline"}
                            aria-pressed={active}
                            disabled={pending}
                            data-testid={`add-worker-dag-task-${node.id}`}
                            onClick={() => toggleTaskNode(node.id)}
                          >
                            <span>{node.id}</span>
                            <Badge variant="outline" size="sm">
                              {node.title}
                            </Badge>
                          </Button>
                        );
                      })}
                    </div>
                  </div>
                ) : null}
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

                <div className="flex flex-col gap-2">
                  <Button
                    type="button"
                    variant="ghost-muted"
                    size="micro"
                    className="self-start"
                    aria-expanded={showAdvanced}
                    data-testid="add-worker-advanced-toggle"
                    onClick={() => setShowAdvanced((current) => !current)}
                  >
                    {showAdvanced ? (
                      <T>Hide failover & budget options</T>
                    ) : (
                      <T>Failover chain & per-worker budget (optional)</T>
                    )}
                  </Button>
                  {showAdvanced ? (
                    <div className="flex flex-col gap-3 rounded-lg border border-border/60 bg-muted/20 p-3">
                      <div className="flex flex-col gap-2">
                        <div className="flex items-center justify-between gap-2">
                          <span className="text-xs font-medium text-foreground">
                            <T>
                              Fallback model chain (<Var>{fallbackModels.length}</Var>/
                              <Var>{AGY_FALLBACK_MODEL_CHAIN_MAX_LENGTH}</Var>)
                            </T>
                          </span>
                          <Button
                            type="button"
                            variant="outline"
                            size="micro"
                            disabled={
                              pending ||
                              fallbackModels.length >= AGY_FALLBACK_MODEL_CHAIN_MAX_LENGTH ||
                              instanceEntries.length === 0
                            }
                            onClick={handleAddFallback}
                          >
                            <PlusIcon />
                            <T>Add fallback</T>
                          </Button>
                        </div>
                        {fallbackModels.map(({ key, entry }) => {
                          const entryOptions = getCustomModelOptionsByInstance(
                            settings,
                            providers,
                            entry.selection.instanceId,
                            entry.selection.model,
                          );
                          return (
                            <div
                              key={key}
                              className="flex flex-col gap-1.5 rounded-md border border-border/55 bg-background/60 p-2"
                            >
                              <div className="flex items-center justify-between gap-2">
                                <ProviderModelPicker
                                  environmentId={props.threadRef.environmentId}
                                  activeInstanceId={entry.selection.instanceId}
                                  model={entry.selection.model}
                                  activeModelOptions={entry.selection.options ?? null}
                                  lockedProvider={null}
                                  instanceEntries={instanceEntries}
                                  modelOptionsByInstance={entryOptions}
                                  size="xs"
                                  disabled={pending}
                                  onInstanceModelChange={(instanceId, nextModel, nextOpts) =>
                                    updateFallbackSelection(
                                      key,
                                      nextOpts !== undefined
                                        ? createModelSelection(instanceId, nextModel, nextOpts)
                                        : pickModelSelection(
                                            entry.selection,
                                            instanceId,
                                            nextModel,
                                          ),
                                    )
                                  }
                                />
                                <Button
                                  type="button"
                                  variant="ghost-destructive"
                                  size="icon-micro"
                                  aria-label={gt`Remove fallback`}
                                  disabled={pending}
                                  onClick={() => removeFallback(key)}
                                >
                                  <Trash2Icon />
                                </Button>
                              </div>
                              <div className="flex flex-wrap gap-2">
                                {AGY_FAILOVER_TRIGGERS.map((trigger) => (
                                  <label
                                    key={trigger}
                                    className="flex items-center gap-1 text-2xs text-muted-foreground"
                                  >
                                    <Checkbox
                                      checked={entry.triggerOn.includes(trigger)}
                                      disabled={pending}
                                      onCheckedChange={() => toggleFallbackTrigger(key, trigger)}
                                    />
                                    <span>{m(TRIGGER_LABELS[trigger])}</span>
                                  </label>
                                ))}
                              </div>
                            </div>
                          );
                        })}
                      </div>

                      <div className="flex flex-col gap-2">
                        <span className="text-xs font-medium text-foreground">
                          <T>Per-worker budget caps</T>
                        </span>
                        <div className="grid grid-cols-2 gap-2">
                          <div className="flex flex-col gap-1">
                            <Label htmlFor={`${idBase}-budget-tokens`}>
                              <T>Max tokens</T>
                            </Label>
                            <Input
                              id={`${idBase}-budget-tokens`}
                              size="sm"
                              inputMode="numeric"
                              value={maxTokensRaw}
                              disabled={pending}
                              placeholder={gt`Default`}
                              onChange={(event) => setMaxTokensRaw(event.currentTarget.value)}
                            />
                          </div>
                          <div className="flex flex-col gap-1">
                            <Label htmlFor={`${idBase}-budget-turns`}>
                              <T>Max turns</T>
                            </Label>
                            <Input
                              id={`${idBase}-budget-turns`}
                              size="sm"
                              inputMode="numeric"
                              value={maxTurnsRaw}
                              disabled={pending}
                              placeholder={gt`Default`}
                              onChange={(event) => setMaxTurnsRaw(event.currentTarget.value)}
                            />
                          </div>
                          <div className="flex flex-col gap-1">
                            <Label htmlFor={`${idBase}-budget-duration`}>
                              <T>Max duration (sec)</T>
                            </Label>
                            <Input
                              id={`${idBase}-budget-duration`}
                              size="sm"
                              inputMode="numeric"
                              value={maxDurationRaw}
                              disabled={pending}
                              placeholder={gt`Default`}
                              onChange={(event) => setMaxDurationRaw(event.currentTarget.value)}
                            />
                          </div>
                          <div className="flex flex-col gap-1">
                            <Label htmlFor={`${idBase}-budget-spend`}>
                              <T>Max spend (USD)</T>
                            </Label>
                            <Input
                              id={`${idBase}-budget-spend`}
                              size="sm"
                              inputMode="decimal"
                              value={maxSpendRaw}
                              disabled={pending}
                              placeholder={gt`Default`}
                              onChange={(event) => setMaxSpendRaw(event.currentTarget.value)}
                            />
                          </div>
                        </div>
                        <div className="flex items-center gap-2">
                          <Label htmlFor={`${idBase}-budget-action`}>
                            <T>On exceed</T>
                          </Label>
                          <Select
                            value={budgetOnExceed}
                            disabled={pending}
                            onValueChange={(value) => {
                              if (
                                value === "warn" ||
                                value === "pause_and_ask" ||
                                value === "stop"
                              ) {
                                setBudgetOnExceed(value);
                              }
                            }}
                          >
                            <SelectTrigger id={`${idBase}-budget-action`} size="sm">
                              <SelectValue>{m(EXCEED_ACTION_LABELS[budgetOnExceed])}</SelectValue>
                            </SelectTrigger>
                            <SelectPopup>
                              {EXCEED_ACTIONS.map((action) => (
                                <SelectItem key={action} value={action}>
                                  {m(EXCEED_ACTION_LABELS[action])}
                                </SelectItem>
                              ))}
                            </SelectPopup>
                          </Select>
                        </div>
                      </div>
                    </div>
                  ) : null}
                </div>
              </>
            ) : null}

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
          <DialogAction
            disabled={!canSubmit}
            data-testid="add-worker-submit-button"
            onClick={() => void handleSubmit()}
          >
            {pending ? (
              activeTab === "bot" ? (
                <T>Recruiting…</T>
              ) : (
                <T>Adding…</T>
              )
            ) : activeTab === "bot" ? (
              <T>Recruit bot</T>
            ) : (
              <T>Add worker</T>
            )}
          </DialogAction>
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}
