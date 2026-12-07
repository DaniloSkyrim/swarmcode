import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import {
  AGY_BOT_AUTONOMY_LEVELS,
  AGY_FALLBACK_MODEL_CHAIN_MAX_LENGTH,
  defaultAgyOperationalBudget,
  type AgyBotArchetypeHatchInput,
  type AgyBotArchetypeHatchResult,
  type AgyBotArchetypeId,
  type AgyBotArchetypeSpec,
  type AgyBotAutonomyLevel,
  type AgyBudgetExceedAction,
  type AgyFallbackModelEntry,
  type AgyOperationalBudget,
  type BotId,
  type EnvironmentId,
  type ModelSelection,
  type ThreadId,
} from "@t3tools/contracts";
import { msg, part, plural, T, useGT, useMessages, Var, type Msg } from "gt-react";
import {
  AlertTriangleIcon,
  BookOpenIcon,
  BrainIcon,
  CheckIcon,
  Clock3Icon,
  HexagonIcon,
  MessageSquarePlusIcon,
  PlugIcon,
  PlusIcon,
  RocketIcon,
  ServerIcon,
  Trash2Icon,
} from "lucide-react";
import { useState } from "react";

import { BotBeeAvatar } from "~/components/bots/bee/BotBeeAvatar";
import { Alert, AlertDescription, AlertTitle } from "~/components/ui/alert";
import { Badge } from "~/components/ui/badge";
import { Button } from "~/components/ui/button";
import {
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "~/components/ui/dialog";
import { Input } from "~/components/ui/input";
import { Label } from "~/components/ui/label";
import {
  Select,
  SelectItem,
  SelectPopup,
  SelectTrigger,
  SelectValue,
} from "~/components/ui/select";
import { Switch } from "~/components/ui/switch";
import { Textarea } from "~/components/ui/textarea";
import { useComposerDraftStore } from "~/composerDraftStore";
import { usePrimarySettings } from "~/hooks/useSettings";
import { cn } from "~/lib/utils";
import {
  useAgyBotArchetypes,
  useAgyBotsV2Available,
  useAgyBotsV2EnvironmentIds,
  useEnsureBotMainThreadOnEnvironment,
  useHatchAgyBotArchetype,
} from "~/state/agyBotsV2";
import { openCreateBotDialog } from "~/state/bots";
import {
  useEnvironmentProviders,
  useEnvironments,
  usePrimaryEnvironmentId,
} from "~/state/environments";
import { AgyModelSelectionPicker, firstAvailableModelSelection } from "./AgyModelSelectionPicker";

type HatchStudioTab = "instant" | "sculpt";
type BudgetPresetId = "archetype" | "conservative" | "balanced" | "high";

const AUTONOMY_LABELS: Readonly<Record<AgyBotAutonomyLevel, string | Msg>> = {
  supervised: msg({ context: "bot autonomy level" })`Supervised`,
  balanced: msg({ context: "bot autonomy level" })`Balanced`,
  autonomous: msg({ context: "bot autonomy level" })`Autonomous`,
};

const BUDGET_EXCEED_ACTIONS: readonly AgyBudgetExceedAction[] = ["warn", "pause_and_ask", "stop"];

const EXCEED_ACTION_LABELS: Readonly<Record<AgyBudgetExceedAction, string | Msg>> = {
  warn: msg({ context: "budget exceed action" })`Warn only`,
  pause_and_ask: msg({ context: "budget exceed action" })`Pause and ask`,
  stop: msg({ context: "budget exceed action" })`Stop run`,
};

const BUDGET_PRESETS: Readonly<Record<Exclude<BudgetPresetId, "archetype">, AgyOperationalBudget>> =
  {
    conservative: {
      maxTokensPerRun: 120_000,
      maxTurnsPerRun: 12,
      maxDurationSec: 300,
      maxDailyTokens: 500_000,
      maxDailySpendUsd: 2.5,
      warningThresholdPct: 80,
      onExceed: "pause_and_ask",
    },
    balanced: {
      maxTokensPerRun: 300_000,
      maxTurnsPerRun: 30,
      maxDurationSec: 900,
      maxDailyTokens: 2_000_000,
      maxDailySpendUsd: 10,
      warningThresholdPct: 80,
      onExceed: "pause_and_ask",
    },
    high: {
      maxTokensPerRun: 1_000_000,
      maxTurnsPerRun: 60,
      maxDurationSec: 1_800,
      maxDailyTokens: 8_000_000,
      maxDailySpendUsd: 35,
      warningThresholdPct: 85,
      onExceed: "warn",
    },
  };

const DEFAULT_FAILOVER_TRIGGERS: AgyFallbackModelEntry["triggerOn"] = [
  "usage_limit",
  "rate_limit",
  "transient_error",
];

function parseOptionalPositiveInt(raw: string): number | null {
  const trimmed = raw.trim();
  if (trimmed.length === 0) return null;
  const parsed = Number.parseInt(trimmed, 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : null;
}

function parseOptionalPositiveFloat(raw: string): number | null {
  const trimmed = raw.trim();
  if (trimmed.length === 0) return null;
  const parsed = Number.parseFloat(trimmed);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : null;
}

function slugifyHandle(name: string): string {
  return name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 32);
}

function errorMessageFromUnknown(error: unknown, fallback: string): string {
  if (error instanceof Error && error.message.trim().length > 0) return error.message;
  if (typeof error === "string" && error.trim().length > 0) return error;
  return fallback;
}

interface DraftFallbackModel {
  readonly key: string;
  readonly selection: ModelSelection;
}

let nextHatchFallbackSeq = 0;

function nextHatchFallbackKey(): string {
  nextHatchFallbackSeq += 1;
  return `hatch-fb-${nextHatchFallbackSeq}`;
}

export interface AgyHiveHatchStudioButtonProps {
  readonly disabled?: boolean | undefined;
  readonly onClick: () => void;
}

export function AgyHiveHatchStudioButton({
  disabled = false,
  onClick,
}: AgyHiveHatchStudioButtonProps) {
  return (
    <Button
      type="button"
      size="xs"
      variant="outline"
      data-testid="agy-hive-hatch-studio-btn"
      disabled={disabled}
      onClick={onClick}
    >
      <HexagonIcon aria-hidden />
      <T>Hatch Studio</T>
    </Button>
  );
}

export function useSeedAgyConversationalHatchDraft() {
  const gt = useGT();
  const ensureMainThread = useEnsureBotMainThreadOnEnvironment();

  return async (input: {
    readonly environmentId: EnvironmentId;
    readonly botId: BotId;
    readonly mainThreadId: ThreadId | null;
    readonly archetype: AgyBotArchetypeSpec | null;
  }): Promise<void> => {
    if (input.archetype === null) return;
    let threadId = input.mainThreadId;
    if (threadId === null) {
      const ensured = await ensureMainThread({
        environmentId: input.environmentId,
        input: { botId: input.botId },
      });
      if (ensured._tag === "Success") {
        threadId = ensured.value.threadId;
      }
    }
    if (threadId === null) return;
    const prompt = gt`Help me sculpt a custom bot based on the ${{ archetype: input.archetype.name }} (${{ archetypeId: input.archetype.id }}) archetype: ${{ tagline: input.archetype.tagline }}`;
    useComposerDraftStore
      .getState()
      .setPrompt(scopeThreadRef(input.environmentId, threadId), prompt);
  };
}

export interface AgyHatchDialogProps {
  readonly open: boolean;
  readonly onClose: () => void;
  readonly defaultEnvironmentId?: EnvironmentId | null | undefined;
  readonly onHatched?:
    | ((result: AgyBotArchetypeHatchResult, environmentId: EnvironmentId) => void)
    | undefined;
  readonly onStartConversationalHatch?:
    | ((input: {
        readonly environmentId: EnvironmentId;
        readonly archetype: AgyBotArchetypeSpec | null;
      }) => void)
    | undefined;
}

export function AgyHatchDialog({
  open,
  onClose,
  defaultEnvironmentId = null,
  onHatched,
  onStartConversationalHatch,
}: AgyHatchDialogProps) {
  return (
    <Dialog
      open={open}
      onOpenChange={(nextOpen) => {
        if (!nextOpen) onClose();
      }}
    >
      {open ? (
        <AgyHatchDialogContent
          key={defaultEnvironmentId ?? "__default__"}
          onClose={onClose}
          defaultEnvironmentId={defaultEnvironmentId}
          onHatched={onHatched}
          onStartConversationalHatch={onStartConversationalHatch}
        />
      ) : null}
    </Dialog>
  );
}

function AgyHatchDialogContent({
  onClose,
  defaultEnvironmentId = null,
  onHatched,
  onStartConversationalHatch,
}: Omit<AgyHatchDialogProps, "open">) {
  const gt = useGT();
  const m = useMessages();
  const { environments } = useEnvironments();
  const primaryEnvironmentId = usePrimaryEnvironmentId();
  const v2EnvironmentIds = useAgyBotsV2EnvironmentIds();
  const providersByEnv = useEnvironmentProviders();
  const settings = usePrimarySettings();

  const initialEnvironmentId =
    defaultEnvironmentId ??
    v2EnvironmentIds[0] ??
    primaryEnvironmentId ??
    environments[0]?.environmentId ??
    null;

  const [tab, setTab] = useState<HatchStudioTab>("instant");
  const [selectedEnvironmentId, setSelectedEnvironmentId] = useState<EnvironmentId | null>(
    initialEnvironmentId,
  );

  const effectiveEnvironmentId =
    selectedEnvironmentId !== null &&
    (environments.length === 0 ||
      environments.some((env) => env.environmentId === selectedEnvironmentId))
      ? selectedEnvironmentId
      : initialEnvironmentId;

  const v2Available = useAgyBotsV2Available(effectiveEnvironmentId);
  const archetypesQuery = useAgyBotArchetypes(effectiveEnvironmentId);
  const hatchAction = useHatchAgyBotArchetype(effectiveEnvironmentId);

  const archetypes = archetypesQuery.data?.archetypes ?? [];

  const [selectedArchetypeId, setSelectedArchetypeId] = useState<AgyBotArchetypeId | "none" | null>(
    null,
  );
  const [botNameDraft, setBotNameDraft] = useState<string | null>(null);
  const [modelSelection, setModelSelection] = useState<ModelSelection | null>(null);
  const [fallbackModels, setFallbackModels] = useState<readonly DraftFallbackModel[]>([]);
  const [budgetPreset, setBudgetPreset] = useState<BudgetPresetId>("archetype");
  const [customBudget, setCustomBudget] = useState<AgyOperationalBudget | null>(null);
  const [autonomyOverride, setAutonomyOverride] = useState<AgyBotAutonomyLevel | null>(null);
  const [enableStarterTriggers, setEnableStarterTriggers] = useState(false);
  const [extraInstructions, setExtraInstructions] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState<string | null>(null);

  const selectedArchetype =
    selectedArchetypeId === "none"
      ? null
      : (archetypes.find((item) => item.id === selectedArchetypeId) ?? archetypes[0] ?? null);

  const effectiveBotName = botNameDraft ?? selectedArchetype?.name ?? "";
  const effectiveAutonomyLevel: AgyBotAutonomyLevel =
    autonomyOverride ?? selectedArchetype?.autonomyPolicy.level ?? "balanced";
  const effectiveBudget: AgyOperationalBudget =
    customBudget ??
    (budgetPreset === "archetype"
      ? (selectedArchetype?.defaultBudget ?? defaultAgyOperationalBudget())
      : BUDGET_PRESETS[budgetPreset]);

  const selectArchetype = (spec: AgyBotArchetypeSpec) => {
    setSelectedArchetypeId(spec.id);
    setBotNameDraft(spec.name);
    setAutonomyOverride(spec.autonomyPolicy.level);
    setBudgetPreset("archetype");
    setCustomBudget(null);
    setSubmitError(null);
  };

  const applyBudgetPreset = (preset: BudgetPresetId) => {
    setBudgetPreset(preset);
    if (preset === "archetype") {
      setCustomBudget(null);
    } else {
      setCustomBudget(BUDGET_PRESETS[preset]);
    }
  };

  const updateBudgetField = <K extends keyof AgyOperationalBudget>(
    key: K,
    value: AgyOperationalBudget[K],
  ) => {
    setCustomBudget({ ...effectiveBudget, [key]: value });
  };

  const addFallbackModel = () => {
    if (fallbackModels.length >= AGY_FALLBACK_MODEL_CHAIN_MAX_LENGTH) return;
    const envProviders =
      effectiveEnvironmentId === null ? [] : (providersByEnv.get(effectiveEnvironmentId) ?? []);
    const candidate = modelSelection ?? firstAvailableModelSelection(envProviders, settings);
    if (candidate === null) return;
    setFallbackModels([...fallbackModels, { key: nextHatchFallbackKey(), selection: candidate }]);
  };

  const updateFallbackModel = (key: string, next: ModelSelection | null) => {
    if (next === null) return;
    setFallbackModels(
      fallbackModels.map((item) => (item.key === key ? { ...item, selection: next } : item)),
    );
  };

  const removeFallbackModel = (key: string) => {
    setFallbackModels(fallbackModels.filter((item) => item.key !== key));
  };

  const handleHatchSubmit = async () => {
    if (selectedArchetype === null || effectiveEnvironmentId === null || submitting) return;
    setSubmitting(true);
    setSubmitError(null);

    const trimmedName = effectiveBotName.trim();
    const handle = slugifyHandle(trimmedName || selectedArchetype.name);
    const trimmedInstructions = extraInstructions.trim();

    const payload: AgyBotArchetypeHatchInput = {
      archetypeId: selectedArchetype.id,
      ...(trimmedName.length > 0 ? { name: trimmedName } : {}),
      ...(handle.length > 0 ? { handle } : {}),
      ...(modelSelection !== null ? { modelSelection } : {}),
      ...(fallbackModels.length > 0
        ? {
            fallbackModelChain: fallbackModels.map(({ selection }) => ({
              selection,
              triggerOn: DEFAULT_FAILOVER_TRIGGERS,
            })),
            autoFailoverEnabled: true,
          }
        : {}),
      budget: effectiveBudget,
      autonomyPolicy: {
        ...selectedArchetype.autonomyPolicy,
        level: effectiveAutonomyLevel,
      },
      enableStarterTriggers,
      ...(trimmedInstructions.length > 0 ? { extraRoleInstructions: trimmedInstructions } : {}),
    };

    const result = await hatchAction.run(payload);
    setSubmitting(false);

    if (result._tag === "Failure") {
      const err = squashAtomCommandFailure(result);
      setSubmitError(errorMessageFromUnknown(err, gt`Could not hatch bot from archetype.`));
      return;
    }

    if (result._tag === "Success") {
      onHatched?.(result.value, effectiveEnvironmentId);
      onClose();
    }
  };

  const handleStartSculpt = () => {
    if (effectiveEnvironmentId !== null && onStartConversationalHatch) {
      onStartConversationalHatch({
        environmentId: effectiveEnvironmentId,
        archetype: selectedArchetype,
      });
      onClose();
      return;
    }
    onClose();
    openCreateBotDialog();
  };

  const selectedEnvLabel =
    environments.find((env) => env.environmentId === effectiveEnvironmentId)?.label ??
    effectiveEnvironmentId ??
    gt`No environment`;

  return (
    <DialogPopup className="max-w-4xl">
      <DialogHeader>
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0 flex-1">
            <DialogTitle>
              <span className="inline-flex items-center gap-2">
                <HexagonIcon aria-hidden className="size-5 shrink-0 text-warning" />
                <T>Hatch Studio</T>
              </span>
            </DialogTitle>
            <DialogDescription>
              <T>
                Launch a specialized persistent bot from a curated archetype or sculpt one
                conversationally with Hatch.
              </T>
            </DialogDescription>
          </div>
          {environments.length > 0 ? (
            <div className="flex items-center gap-2">
              <ServerIcon aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />
              <div className="w-48">
                <Select
                  value={effectiveEnvironmentId ?? ""}
                  disabled={environments.length <= 1}
                  onValueChange={(nextValue) => {
                    if (nextValue) {
                      setSelectedEnvironmentId(nextValue as EnvironmentId);
                      setSubmitError(null);
                    }
                  }}
                >
                  <SelectTrigger
                    size="xs"
                    aria-label={gt`Target environment`}
                    data-testid="agy-hatch-env-select"
                  >
                    <SelectValue>{selectedEnvLabel}</SelectValue>
                  </SelectTrigger>
                  <SelectPopup>
                    {environments.map((environment) => (
                      <SelectItem key={environment.environmentId} value={environment.environmentId}>
                        {environment.label}
                      </SelectItem>
                    ))}
                  </SelectPopup>
                </Select>
              </div>
            </div>
          ) : null}
        </div>

        <div
          role="tablist"
          aria-label={gt`Hatch mode`}
          className="mt-2 inline-flex w-fit items-center gap-1 rounded-lg border border-border/70 bg-muted/40 p-1"
        >
          <Button
            type="button"
            role="tab"
            aria-selected={tab === "instant"}
            size="xs"
            variant={tab === "instant" ? "default" : "ghost"}
            data-testid="agy-hatch-tab-instant"
            onClick={() => setTab("instant")}
          >
            <RocketIcon aria-hidden />
            <T>Instant Archetypes</T>
          </Button>
          <Button
            type="button"
            role="tab"
            aria-selected={tab === "sculpt"}
            size="xs"
            variant={tab === "sculpt" ? "default" : "ghost"}
            data-testid="agy-hatch-tab-sculpt"
            onClick={() => setTab("sculpt")}
          >
            <MessageSquarePlusIcon aria-hidden />
            <T>Sculpt with Hatch</T>
          </Button>
        </div>
      </DialogHeader>

      <DialogPanel>
        {tab === "instant" ? (
          <div className="flex flex-col gap-5">
            {!v2Available ? (
              <Alert variant="warning" data-testid="agy-hatch-v2-unavailable">
                <AlertTriangleIcon aria-hidden />
                <AlertTitle>
                  <T>Instant Archetypes unavailable on this environment</T>
                </AlertTitle>
                <AlertDescription>
                  <T>
                    This environment does not advertise Bots v2 support yet. Pick another
                    environment above or switch to Sculpt with Hatch.
                  </T>
                </AlertDescription>
              </Alert>
            ) : archetypesQuery.error !== null ? (
              <Alert variant="error" data-testid="agy-hatch-load-error">
                <AlertTriangleIcon aria-hidden />
                <AlertTitle>
                  <T>Could not load archetypes</T>
                </AlertTitle>
                <AlertDescription>{archetypesQuery.error}</AlertDescription>
              </Alert>
            ) : archetypesQuery.isPending && archetypes.length === 0 ? (
              <div className="rounded-lg border border-border/70 bg-muted/20 p-6 text-center text-sm text-muted-foreground">
                <T>Loading curated archetypes...</T>
              </div>
            ) : (
              <>
                <div
                  data-testid="agy-hatch-archetype-grid"
                  className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3"
                >
                  {archetypes.map((spec) => {
                    const selected = selectedArchetype?.id === spec.id;
                    return (
                      <button
                        key={spec.id}
                        type="button"
                        aria-pressed={selected}
                        data-testid={`agy-archetype-card-${spec.id}`}
                        onClick={() => selectArchetype(spec)}
                        className={cn(
                          "flex cursor-pointer flex-col gap-2.5 rounded-xl border p-3.5 text-left transition-colors outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
                          selected
                            ? "border-primary bg-primary/5"
                            : "border-border bg-card hover:border-foreground/25",
                        )}
                      >
                        <div className="flex items-start justify-between gap-2">
                          <div className="flex min-w-0 items-center gap-2.5">
                            <BotBeeAvatar
                              bot={{
                                handle: spec.id,
                                name: spec.name,
                                bee: spec.bee,
                                avatar: spec.avatar,
                              }}
                              tier="micro"
                              size={36}
                              interactive={false}
                            />
                            <div className="min-w-0">
                              <div className="truncate text-sm font-semibold text-foreground">
                                {spec.name}
                              </div>
                              <div className="mt-0.5 flex items-center gap-1">
                                <Badge size="sm" variant="outline">
                                  {m(AUTONOMY_LABELS[spec.autonomyPolicy.level])}
                                </Badge>
                              </div>
                            </div>
                          </div>
                          {selected ? (
                            <span className="inline-flex size-5 shrink-0 items-center justify-center rounded-full bg-primary text-primary-foreground">
                              <CheckIcon aria-hidden className="size-3" />
                            </span>
                          ) : null}
                        </div>

                        <p className="line-clamp-2 text-xs text-muted-foreground">{spec.tagline}</p>

                        <div className="mt-auto flex flex-wrap items-center gap-1.5 pt-1">
                          <Badge size="sm" variant="secondary">
                            <BrainIcon aria-hidden />
                            {gt`${plural({ count: spec.starterMemories.length }, { one: part`${{ count: spec.starterMemories.length }} memory`, other: part`${{ count: spec.starterMemories.length }} memories` })}`}
                          </Badge>
                          <Badge size="sm" variant="secondary">
                            <BookOpenIcon aria-hidden />
                            {gt`${plural({ count: spec.starterPlaybooks.length }, { one: part`${{ count: spec.starterPlaybooks.length }} playbook`, other: part`${{ count: spec.starterPlaybooks.length }} playbooks` })}`}
                          </Badge>
                          {spec.recommendedAppIds.length > 0 ? (
                            <Badge size="sm" variant="outline">
                              <PlugIcon aria-hidden />
                              {spec.recommendedAppIds.slice(0, 2).join(", ")}
                              {spec.recommendedAppIds.length > 2
                                ? ` +${spec.recommendedAppIds.length - 2}`
                                : ""}
                            </Badge>
                          ) : null}
                        </div>
                      </button>
                    );
                  })}
                </div>

                {selectedArchetype !== null ? (
                  <div
                    data-testid="agy-hatch-customization"
                    className="flex flex-col gap-4 rounded-xl border border-border/80 bg-muted/20 p-4"
                  >
                    <div className="flex flex-wrap items-start justify-between gap-2 border-b border-border/60 pb-3">
                      <div className="min-w-0">
                        <h3 className="text-sm font-semibold text-foreground">
                          <T>
                            Customize <Var>{selectedArchetype.name}</Var>
                          </T>
                        </h3>
                        <p className="text-xs text-muted-foreground">{selectedArchetype.tagline}</p>
                      </div>
                      {selectedArchetype.recommendedAppIds.length > 0 ? (
                        <div className="flex flex-wrap items-center gap-1">
                          {selectedArchetype.recommendedAppIds.map((appId) => (
                            <Badge key={appId} size="sm" variant="outline">
                              <PlugIcon aria-hidden />
                              {appId}
                            </Badge>
                          ))}
                        </div>
                      ) : null}
                    </div>

                    <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
                      {selectedArchetype.starterMemories.length > 0 ? (
                        <div className="rounded-lg border border-border/60 bg-card/60 p-3">
                          <div className="mb-1.5 flex items-center gap-1.5 text-xs font-medium text-foreground">
                            <BrainIcon aria-hidden className="size-3.5 text-muted-foreground" />
                            <T>Starter memories seeded</T>
                          </div>
                          <ul className="space-y-1 text-xs text-muted-foreground">
                            {selectedArchetype.starterMemories.slice(0, 3).map((mem) => (
                              <li key={mem.title} className="truncate">
                                · {mem.title}
                              </li>
                            ))}
                          </ul>
                        </div>
                      ) : null}

                      {selectedArchetype.starterPlaybooks.length > 0 ? (
                        <div className="rounded-lg border border-border/60 bg-card/60 p-3">
                          <div className="mb-1.5 flex items-center gap-1.5 text-xs font-medium text-foreground">
                            <BookOpenIcon aria-hidden className="size-3.5 text-muted-foreground" />
                            <T>Starter playbooks seeded</T>
                          </div>
                          <ul className="space-y-1 text-xs text-muted-foreground">
                            {selectedArchetype.starterPlaybooks.slice(0, 3).map((pb) => (
                              <li key={pb.slug} className="truncate">
                                · {pb.title}
                              </li>
                            ))}
                          </ul>
                        </div>
                      ) : null}
                    </div>

                    <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                      <div className="flex flex-col gap-1.5">
                        <Label htmlFor="agy-hatch-bot-name">
                          <T>Bot name</T>
                        </Label>
                        <Input
                          id="agy-hatch-bot-name"
                          value={effectiveBotName}
                          onChange={(event) => setBotNameDraft(event.target.value)}
                          placeholder={selectedArchetype.name}
                        />
                      </div>

                      <div className="flex flex-col gap-1.5">
                        <Label htmlFor="agy-hatch-autonomy">
                          <T>Autonomy level</T>
                        </Label>
                        <Select
                          value={effectiveAutonomyLevel}
                          onValueChange={(nextValue) => {
                            if (nextValue) {
                              setAutonomyOverride(nextValue as AgyBotAutonomyLevel);
                            }
                          }}
                        >
                          <SelectTrigger id="agy-hatch-autonomy" size="sm">
                            <SelectValue>{m(AUTONOMY_LABELS[effectiveAutonomyLevel])}</SelectValue>
                          </SelectTrigger>
                          <SelectPopup>
                            {AGY_BOT_AUTONOMY_LEVELS.map((level) => (
                              <SelectItem key={level} value={level}>
                                {m(AUTONOMY_LABELS[level])}
                              </SelectItem>
                            ))}
                          </SelectPopup>
                        </Select>
                      </div>
                    </div>

                    <div className="flex flex-col gap-1.5">
                      <Label>
                        <T>Primary model</T>
                      </Label>
                      <AgyModelSelectionPicker
                        environmentId={effectiveEnvironmentId}
                        value={modelSelection}
                        onChange={setModelSelection}
                        allowClear
                        emptyLabel={gt`Environment default`}
                      />
                    </div>

                    <div className="flex flex-col gap-2">
                      <div className="flex items-center justify-between gap-2">
                        <Label>
                          <T>Optional fallback models</T>
                        </Label>
                        <Button
                          type="button"
                          size="xs"
                          variant="outline"
                          disabled={fallbackModels.length >= AGY_FALLBACK_MODEL_CHAIN_MAX_LENGTH}
                          onClick={addFallbackModel}
                        >
                          <PlusIcon aria-hidden />
                          <T>Add fallback</T>
                        </Button>
                      </div>
                      {fallbackModels.length > 0 ? (
                        <div className="flex flex-col gap-1.5">
                          {fallbackModels.map((item) => (
                            <div
                              key={item.key}
                              className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border/60 bg-card/60 px-2.5 py-1.5"
                            >
                              <AgyModelSelectionPicker
                                environmentId={effectiveEnvironmentId}
                                value={item.selection}
                                onChange={(next) => updateFallbackModel(item.key, next)}
                              />
                              <Button
                                type="button"
                                size="icon-xs"
                                variant="ghost-destructive"
                                aria-label={gt`Remove fallback model`}
                                onClick={() => removeFallbackModel(item.key)}
                              >
                                <Trash2Icon aria-hidden />
                              </Button>
                            </div>
                          ))}
                        </div>
                      ) : (
                        <p className="text-xs text-muted-foreground">
                          <T>
                            Add backup models to automatically fail over on rate or usage limits.
                          </T>
                        </p>
                      )}
                    </div>

                    <div className="flex flex-col gap-2">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <Label>
                          <T>Operational budget</T>
                        </Label>
                        <div className="flex flex-wrap items-center gap-1">
                          {(
                            [
                              ["archetype", gt`Archetype default`],
                              ["conservative", gt`Conservative`],
                              ["balanced", gt`Balanced`],
                              ["high", gt`High capacity`],
                            ] as const
                          ).map(([presetId, presetLabel]) => (
                            <Button
                              key={presetId}
                              type="button"
                              size="micro"
                              variant={budgetPreset === presetId ? "default" : "outline"}
                              onClick={() => applyBudgetPreset(presetId)}
                            >
                              {presetLabel}
                            </Button>
                          ))}
                        </div>
                      </div>

                      <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
                        <div className="flex flex-col gap-1">
                          <Label htmlFor="agy-hatch-max-tokens">
                            <T>Max tokens / run</T>
                          </Label>
                          <Input
                            id="agy-hatch-max-tokens"
                            size="sm"
                            type="number"
                            min={1}
                            value={effectiveBudget.maxTokensPerRun ?? ""}
                            onChange={(event) =>
                              updateBudgetField(
                                "maxTokensPerRun",
                                parseOptionalPositiveInt(event.target.value),
                              )
                            }
                          />
                        </div>
                        <div className="flex flex-col gap-1">
                          <Label htmlFor="agy-hatch-max-turns">
                            <T>Max turns / run</T>
                          </Label>
                          <Input
                            id="agy-hatch-max-turns"
                            size="sm"
                            type="number"
                            min={1}
                            value={effectiveBudget.maxTurnsPerRun ?? ""}
                            onChange={(event) =>
                              updateBudgetField(
                                "maxTurnsPerRun",
                                parseOptionalPositiveInt(event.target.value),
                              )
                            }
                          />
                        </div>
                        <div className="flex flex-col gap-1">
                          <Label htmlFor="agy-hatch-daily-usd">
                            <T>Daily spend ($)</T>
                          </Label>
                          <Input
                            id="agy-hatch-daily-usd"
                            size="sm"
                            type="number"
                            min={0.01}
                            step={0.5}
                            value={effectiveBudget.maxDailySpendUsd ?? ""}
                            onChange={(event) =>
                              updateBudgetField(
                                "maxDailySpendUsd",
                                parseOptionalPositiveFloat(event.target.value),
                              )
                            }
                          />
                        </div>
                        <div className="flex flex-col gap-1">
                          <Label htmlFor="agy-hatch-on-exceed">
                            <T>On exceed</T>
                          </Label>
                          <Select
                            value={effectiveBudget.onExceed}
                            onValueChange={(nextValue) => {
                              if (nextValue) {
                                updateBudgetField("onExceed", nextValue as AgyBudgetExceedAction);
                              }
                            }}
                          >
                            <SelectTrigger id="agy-hatch-on-exceed" size="sm">
                              <SelectValue>
                                {m(EXCEED_ACTION_LABELS[effectiveBudget.onExceed])}
                              </SelectValue>
                            </SelectTrigger>
                            <SelectPopup>
                              {BUDGET_EXCEED_ACTIONS.map((action) => (
                                <SelectItem key={action} value={action}>
                                  {m(EXCEED_ACTION_LABELS[action])}
                                </SelectItem>
                              ))}
                            </SelectPopup>
                          </Select>
                        </div>
                      </div>
                    </div>

                    <div className="flex items-center justify-between gap-3 rounded-lg border border-border/60 bg-card/60 px-3 py-2">
                      <div className="min-w-0">
                        <div className="flex items-center gap-1.5 text-xs font-medium text-foreground">
                          <Clock3Icon aria-hidden className="size-3.5 text-muted-foreground" />
                          <T>Enable starter triggers</T>
                        </div>
                        <p className="text-xs text-muted-foreground">
                          {selectedArchetype.starterTriggerDrafts.length > 0
                            ? gt`${plural({ count: selectedArchetype.starterTriggerDrafts.length }, { one: part`Starts ${{ count: selectedArchetype.starterTriggerDrafts.length }} curated routine automatically.`, other: part`Starts ${{ count: selectedArchetype.starterTriggerDrafts.length }} curated routines automatically.` })}`
                            : gt`This archetype has no starter triggers; you can add routines later.`}
                        </p>
                      </div>
                      <Switch
                        aria-label={gt`Enable starter triggers`}
                        checked={enableStarterTriggers}
                        disabled={selectedArchetype.starterTriggerDrafts.length === 0}
                        onCheckedChange={setEnableStarterTriggers}
                      />
                    </div>

                    <div className="flex flex-col gap-1.5">
                      <Label htmlFor="agy-hatch-extra-instructions">
                        <T>Extra role instructions (optional)</T>
                      </Label>
                      <Textarea
                        id="agy-hatch-extra-instructions"
                        rows={2}
                        value={extraInstructions}
                        onChange={(event) => setExtraInstructions(event.target.value)}
                        placeholder={gt`Add team conventions, repositories, or guardrails for this bot...`}
                      />
                    </div>

                    {submitError !== null ? (
                      <Alert variant="error" data-testid="agy-hatch-submit-error">
                        <AlertTriangleIcon aria-hidden />
                        <AlertDescription>{submitError}</AlertDescription>
                      </Alert>
                    ) : null}
                  </div>
                ) : null}
              </>
            )}
          </div>
        ) : (
          <div
            data-testid="agy-hatch-sculpt-panel"
            className="flex flex-col gap-4 rounded-xl border border-border/80 bg-muted/20 p-5"
          >
            <div className="flex items-start gap-3">
              <BotBeeAvatar
                bot={
                  selectedArchetype
                    ? {
                        handle: selectedArchetype.id,
                        name: selectedArchetype.name,
                        bee: selectedArchetype.bee,
                        avatar: selectedArchetype.avatar,
                      }
                    : { handle: "hatch", name: "Hatch", bee: { archetype: "alchemist" } }
                }
                tier="micro"
                size={48}
                interactive={false}
              />
              <div className="min-w-0 flex-1">
                <h3 className="text-sm font-semibold text-foreground">
                  <T>Sculpt a custom bot conversationally with Hatch</T>
                </h3>
                <p className="mt-1 text-xs text-muted-foreground">
                  <T>
                    Describe what you want automated in plain language. Hatch will craft the role,
                    memory rules, playbooks, and connected apps on <Var>{selectedEnvLabel}</Var>.
                  </T>
                </p>
              </div>
            </div>

            {selectedArchetype !== null ? (
              <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border/60 bg-card/70 px-3 py-2 text-xs">
                <span>
                  <T>
                    Starting blueprint:{" "}
                    <strong>
                      <Var>{selectedArchetype.name}</Var>
                    </strong>
                  </T>
                </span>
                <Button
                  type="button"
                  size="xs"
                  variant="ghost"
                  onClick={() => setSelectedArchetypeId("none")}
                >
                  <T>Start blank instead</T>
                </Button>
              </div>
            ) : null}

            <div className="flex justify-end">
              <Button
                type="button"
                variant="default"
                data-testid="agy-hatch-start-sculpt-button"
                onClick={handleStartSculpt}
              >
                <MessageSquarePlusIcon aria-hidden />
                <T>Start Sculpting with Hatch</T>
              </Button>
            </div>
          </div>
        )}
      </DialogPanel>

      <DialogFooter>
        <Button type="button" variant="outline" onClick={onClose}>
          <T>Cancel</T>
        </Button>
        {tab === "instant" ? (
          <Button
            type="button"
            variant="default"
            data-testid="agy-hatch-submit-button"
            disabled={
              !v2Available || !hatchAction.allowed || selectedArchetype === null || submitting
            }
            onClick={() => void handleHatchSubmit()}
          >
            <RocketIcon aria-hidden />
            {submitting ? <T>Hatching...</T> : <T>Hatch Bot</T>}
          </Button>
        ) : null}
      </DialogFooter>
    </DialogPopup>
  );
}
