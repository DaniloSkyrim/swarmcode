import {
  computeBudgetUtilization,
  type AgyBudgetDimension,
} from "@t3tools/client-runtime/agy/selectors";
import { squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import {
  AGY_AUTONOMY_APPROVAL_GATES,
  AGY_BOT_AUTONOMY_LEVELS,
  AGY_FAILOVER_COOLDOWN_MAX_SEC,
  AGY_FAILOVER_COOLDOWN_MIN_SEC,
  AGY_FAILOVER_TRIGGERS,
  AGY_FALLBACK_MODEL_CHAIN_MAX_LENGTH,
  defaultAgyBotBudgetUsageSnapshot,
  defaultAgyBotProfileExtension,
  ProviderInstanceId,
  type AgyAutonomyApprovalGate,
  type AgyBotAutonomyLevel,
  type AgyBotAutonomyPolicy,
  type AgyBotProfileExtension,
  type AgyBudgetExceedAction,
  type AgyFailoverTrigger,
  type AgyFallbackModelEntry,
  type AgyOperationalBudget,
  type BotId,
  type EnvironmentId,
  type ModelSelection,
} from "@t3tools/contracts";
import { msg, T, useGT, useMessages, Var, type Msg } from "gt-react";
import {
  AlertTriangleIcon,
  ArrowDownIcon,
  ArrowLeftRightIcon,
  ArrowUpIcon,
  CheckIcon,
  GaugeIcon,
  PauseIcon,
  PlayIcon,
  PlugIcon,
  PlusIcon,
  RotateCcwIcon,
  SaveIcon,
  ShieldCheckIcon,
  Trash2Icon,
  XIcon,
} from "lucide-react";
import { useState } from "react";

import { Alert, AlertAction, AlertDescription, AlertTitle } from "~/components/ui/alert";
import { Badge } from "~/components/ui/badge";
import { Button } from "~/components/ui/button";
import { Checkbox } from "~/components/ui/checkbox";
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
import { usePrimarySettings } from "~/hooks/useSettings";
import { cn } from "~/lib/utils";
import { useAgyBotProfile, useAgyBotsV2Available, useUpdateAgyBotProfile } from "~/state/agyBotsV2";
import { useEnvironmentProviders } from "~/state/environments";
import { AgyModelSelectionPicker, firstAvailableModelSelection } from "./AgyModelSelectionPicker";
import { agyBudgetStatusBadgeVariant } from "./AgyPresenceWidgets";

const FAILOVER_TRIGGER_LABELS: Readonly<Record<AgyFailoverTrigger, string | Msg>> = {
  usage_limit: msg({ context: "model failover trigger" })`Usage limit`,
  rate_limit: msg({ context: "model failover trigger" })`Rate limit`,
  transient_error: msg({ context: "model failover trigger" })`Transient error`,
};

const AUTONOMY_LEVEL_LABELS: Readonly<Record<AgyBotAutonomyLevel, string | Msg>> = {
  supervised: msg({ context: "bot autonomy level" })`Supervised`,
  balanced: msg({ context: "bot autonomy level" })`Balanced`,
  autonomous: msg({ context: "bot autonomy level" })`Autonomous`,
};

const APPROVAL_GATE_LABELS: Readonly<Record<AgyAutonomyApprovalGate, string | Msg>> = {
  shell: msg({ context: "bot approval gate" })`Shell commands`,
  external_write: msg({ context: "bot approval gate" })`External writes`,
  browser_submit: msg({ context: "bot approval gate" })`Browser form submits`,
  git_push: msg({ context: "bot approval gate" })`Git push`,
  bot_factory: msg({ context: "bot approval gate" })`Bot creation / edits`,
};

const BUDGET_EXCEED_ACTIONS: readonly AgyBudgetExceedAction[] = ["warn", "pause_and_ask", "stop"];

const EXCEED_ACTION_LABELS: Readonly<Record<AgyBudgetExceedAction, string | Msg>> = {
  warn: msg({ context: "budget exceed action" })`Warn only`,
  pause_and_ask: msg({ context: "budget exceed action" })`Pause and ask`,
  stop: msg({ context: "budget exceed action" })`Stop run`,
};

const BUDGET_DIMENSION_LABELS: Readonly<Record<AgyBudgetDimension, string | Msg>> = {
  dailySpendUsd: msg({ context: "budget dimension" })`Daily spend`,
  dailyTokens: msg({ context: "budget dimension" })`Daily tokens`,
  runTokens: msg({ context: "budget dimension" })`Run tokens`,
  runTurns: msg({ context: "budget dimension" })`Run turns`,
  runDurationSec: msg({ context: "budget dimension" })`Run duration`,
};

const BUDGET_DIMENSIONS: readonly AgyBudgetDimension[] = [
  "dailySpendUsd",
  "dailyTokens",
  "runTokens",
  "runTurns",
  "runDurationSec",
];

interface KeyedFallbackEntry {
  readonly key: string;
  readonly entry: AgyFallbackModelEntry;
}

interface ProfileDraftState {
  readonly key: string;
  readonly fallbackEntries: readonly KeyedFallbackEntry[];
  readonly autoFailoverEnabled: boolean;
  readonly failoverCooldownSec: number;
  readonly budget: AgyOperationalBudget;
  readonly autonomyPolicy: AgyBotAutonomyPolicy;
}

let nextProfileFallbackSeq = 0;

function nextProfileFallbackKey(): string {
  nextProfileFallbackSeq += 1;
  return `profile-fb-${nextProfileFallbackSeq}`;
}

function normalizeToolScopeAppKey(raw: string): string {
  return raw.trim().toLowerCase();
}

function normalizeAllowedToolScopes(
  scopes: Readonly<Record<string, readonly string[]>>,
): Record<string, readonly string[]> {
  const normalized: Record<string, string[]> = {};
  for (const [rawKey, tools] of Object.entries(scopes)) {
    const key = normalizeToolScopeAppKey(rawKey);
    if (key.length === 0) continue;
    const bucket = normalized[key] ?? [];
    for (const rawTool of tools) {
      const tool = rawTool.trim();
      if (tool.length > 0 && !bucket.includes(tool)) {
        bucket.push(tool);
      }
    }
    if (bucket.length > 0) {
      normalized[key] = bucket;
    }
  }
  return normalized;
}

function draftFromProfile(key: string, profile: AgyBotProfileExtension): ProfileDraftState {
  return {
    key,
    fallbackEntries: profile.fallbackModelChain.map((entry, idx) => ({
      key: `${key}:${entry.selection.instanceId}:${entry.selection.model}:${idx}`,
      entry,
    })),
    autoFailoverEnabled: profile.autoFailoverEnabled,
    failoverCooldownSec: profile.failoverCooldownSec,
    budget: profile.budget,
    autonomyPolicy: {
      ...profile.autonomyPolicy,
      allowedToolScopes: normalizeAllowedToolScopes(profile.autonomyPolicy.allowedToolScopes),
    },
  };
}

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

function clampInt(raw: string, min: number, max: number, fallback: number): number {
  const parsed = Number.parseInt(raw.trim(), 10);
  if (!Number.isFinite(parsed)) return fallback;
  return Math.min(max, Math.max(min, parsed));
}

function formatDimensionValue(dimension: AgyBudgetDimension, value: number): string {
  switch (dimension) {
    case "dailySpendUsd":
      return `$${value.toFixed(2)}`;
    case "runDurationSec":
      return `${Math.round(value)}s`;
    default:
      return Math.round(value).toLocaleString();
  }
}

function errorText(error: unknown, fallback: string): string {
  if (error instanceof Error && error.message.trim().length > 0) return error.message;
  if (typeof error === "string" && error.trim().length > 0) return error;
  return fallback;
}

export interface AgyConnectedAppOption {
  readonly id: string;
  readonly name: string;
}

export interface AgyBotProfileV2SectionProps {
  readonly environmentId: EnvironmentId | null;
  readonly botId: BotId | null;
  readonly connectedApps?: readonly AgyConnectedAppOption[] | undefined;
  readonly hideWhenUnavailable?: boolean | undefined;
  readonly className?: string | undefined;
}

export function AgyBotProfileV2Section(props: AgyBotProfileV2SectionProps) {
  const v2Available = useAgyBotsV2Available(props.environmentId);

  if (!v2Available) {
    if (props.hideWhenUnavailable) return null;
    return (
      <Alert variant="warning" data-testid="agy-profile-v2-unavailable" className={props.className}>
        <AlertTriangleIcon aria-hidden />
        <AlertTitle>
          <T>Profile v2 unavailable</T>
        </AlertTitle>
        <AlertDescription>
          <T>
            Fallback model chains, operational budgets, and granular MCP tool scopes require a Bots
            v2 server.
          </T>
        </AlertDescription>
      </Alert>
    );
  }

  if (props.botId === null) return null;

  return <AgyBotProfileV2SectionContent {...props} botId={props.botId} />;
}

function AgyBotProfileV2SectionContent({
  environmentId,
  botId,
  connectedApps = [],
  className,
}: AgyBotProfileV2SectionProps & { readonly botId: BotId }) {
  const gt = useGT();
  const m = useMessages();
  const profileQuery = useAgyBotProfile(environmentId, botId);
  const updateProfile = useUpdateAgyBotProfile(environmentId);
  const providersByEnv = useEnvironmentProviders();
  const settings = usePrimarySettings();

  const entityKey = `${environmentId ?? ""}:${botId}`;
  const [draft, setDraft] = useState<ProfileDraftState | null>(null);
  const [saving, setSaving] = useState(false);
  const [togglingPause, setTogglingPause] = useState(false);
  const [statusFeedback, setStatusFeedback] = useState<{
    readonly tone: "success" | "error";
    readonly message: string;
  } | null>(null);
  const [newAppIdInput, setNewAppIdInput] = useState("");
  const [toolDraftByApp, setToolDraftByApp] = useState<Readonly<Record<string, string>>>({});
  const [extraAppIds, setExtraAppIds] = useState<readonly string[]>([]);

  const fallbackProfile = defaultAgyBotProfileExtension(botId, "1970-01-01T00:00:00.000Z");
  const serverProfile = profileQuery.data?.profile ?? fallbackProfile;
  const usageSnapshot =
    profileQuery.data?.usage ?? defaultAgyBotBudgetUsageSnapshot(botId, "1970-01-01T00:00:00.000Z");

  const activeDraft =
    draft !== null && draft.key === entityKey ? draft : draftFromProfile(entityKey, serverProfile);
  const isDirty = draft !== null && draft.key === entityKey;

  const mutateDraft = (updater: (current: ProfileDraftState) => ProfileDraftState) => {
    setStatusFeedback(null);
    setDraft(updater(activeDraft));
  };

  const envProviders = environmentId === null ? [] : (providersByEnv.get(environmentId) ?? []);
  const utilization = computeBudgetUtilization(activeDraft.budget, usageSnapshot);

  const addFallbackEntry = () => {
    if (activeDraft.fallbackEntries.length >= AGY_FALLBACK_MODEL_CHAIN_MAX_LENGTH) return;
    const defaultSelection: ModelSelection = firstAvailableModelSelection(
      envProviders,
      settings,
    ) ?? {
      instanceId: ProviderInstanceId.make("default"),
      model: "fallback-model",
    };
    const nextEntry: AgyFallbackModelEntry = {
      selection: defaultSelection,
      triggerOn: ["usage_limit", "rate_limit", "transient_error"],
    };
    mutateDraft((current) => ({
      ...current,
      fallbackEntries: [
        ...current.fallbackEntries,
        { key: nextProfileFallbackKey(), entry: nextEntry },
      ],
    }));
  };

  const updateFallbackSelection = (index: number, selection: ModelSelection | null) => {
    if (selection === null) return;
    mutateDraft((current) => ({
      ...current,
      fallbackEntries: current.fallbackEntries.map((item, idx) =>
        idx === index ? { ...item, entry: { ...item.entry, selection } } : item,
      ),
    }));
  };

  const toggleFallbackTrigger = (index: number, trigger: AgyFailoverTrigger, checked: boolean) => {
    mutateDraft((current) => ({
      ...current,
      fallbackEntries: current.fallbackEntries.map((item, idx) => {
        if (idx !== index) return item;
        const set = new Set(item.entry.triggerOn);
        if (checked) {
          set.add(trigger);
        } else {
          set.delete(trigger);
        }
        return { ...item, entry: { ...item.entry, triggerOn: [...set] } };
      }),
    }));
  };

  const moveFallbackEntry = (index: number, direction: -1 | 1) => {
    const targetIndex = index + direction;
    if (targetIndex < 0 || targetIndex >= activeDraft.fallbackEntries.length) return;
    mutateDraft((current) => {
      const next = [...current.fallbackEntries];
      const moved = next[index];
      const swapped = next[targetIndex];
      if (moved === undefined || swapped === undefined) return current;
      next[index] = swapped;
      next[targetIndex] = moved;
      return { ...current, fallbackEntries: next };
    });
  };

  const removeFallbackEntry = (index: number) => {
    mutateDraft((current) => ({
      ...current,
      fallbackEntries: current.fallbackEntries.filter((_, idx) => idx !== index),
    }));
  };

  const updateBudget = <K extends keyof AgyOperationalBudget>(
    field: K,
    value: AgyOperationalBudget[K],
  ) => {
    mutateDraft((current) => ({
      ...current,
      budget: { ...current.budget, [field]: value },
    }));
  };

  const toggleApprovalGate = (gate: AgyAutonomyApprovalGate, checked: boolean) => {
    mutateDraft((current) => {
      const set = new Set(current.autonomyPolicy.requireApprovalFor);
      if (checked) {
        set.add(gate);
      } else {
        set.delete(gate);
      }
      return {
        ...current,
        autonomyPolicy: {
          ...current.autonomyPolicy,
          requireApprovalFor: [...set],
        },
      };
    });
  };

  const addToolScope = (appId: string, rawTool: string) => {
    const normalizedAppId = normalizeToolScopeAppKey(appId);
    const trimmedTool = rawTool.trim();
    if (normalizedAppId.length === 0 || trimmedTool.length === 0) return;
    mutateDraft((current) => {
      const existing = current.autonomyPolicy.allowedToolScopes[normalizedAppId] ?? [];
      if (existing.includes(trimmedTool)) return current;
      return {
        ...current,
        autonomyPolicy: {
          ...current.autonomyPolicy,
          allowedToolScopes: {
            ...current.autonomyPolicy.allowedToolScopes,
            [normalizedAppId]: [...existing, trimmedTool],
          },
        },
      };
    });
    setToolDraftByApp({ ...toolDraftByApp, [normalizedAppId]: "" });
  };

  const removeToolScope = (appId: string, toolName: string) => {
    const normalizedAppId = normalizeToolScopeAppKey(appId);
    mutateDraft((current) => {
      const existing = current.autonomyPolicy.allowedToolScopes[normalizedAppId] ?? [];
      const filtered = existing.filter((tool) => tool !== toolName);
      const nextScopes: Record<string, readonly string[]> = {
        ...current.autonomyPolicy.allowedToolScopes,
      };
      if (filtered.length === 0) {
        delete nextScopes[normalizedAppId];
      } else {
        nextScopes[normalizedAppId] = filtered;
      }
      return {
        ...current,
        autonomyPolicy: {
          ...current.autonomyPolicy,
          allowedToolScopes: nextScopes,
        },
      };
    });
  };

  const clearAppToolScopes = (appId: string) => {
    const normalizedAppId = normalizeToolScopeAppKey(appId);
    mutateDraft((current) => {
      const nextScopes: Record<string, readonly string[]> = {
        ...current.autonomyPolicy.allowedToolScopes,
      };
      delete nextScopes[normalizedAppId];
      return {
        ...current,
        autonomyPolicy: {
          ...current.autonomyPolicy,
          allowedToolScopes: nextScopes,
        },
      };
    });
  };

  const handleAddAppRow = () => {
    const normalized = normalizeToolScopeAppKey(newAppIdInput);
    if (normalized.length === 0) return;
    if (!extraAppIds.includes(normalized)) {
      setExtraAppIds([...extraAppIds, normalized]);
    }
    setNewAppIdInput("");
  };

  const handleSetPaused = async (nextPaused: boolean) => {
    if (!updateProfile.allowed || togglingPause) return;
    setTogglingPause(true);
    setStatusFeedback(null);
    const result = await updateProfile.run({
      botId,
      paused: nextPaused,
    });
    setTogglingPause(false);

    if (result._tag === "Failure") {
      setStatusFeedback({
        tone: "error",
        message: errorText(
          squashAtomCommandFailure(result),
          nextPaused ? gt`Could not pause bot.` : gt`Could not resume bot.`,
        ),
      });
      return;
    }

    setStatusFeedback({
      tone: "success",
      message: nextPaused ? gt`Bot paused.` : gt`Bot resumed.`,
    });
  };

  const handleSave = async () => {
    if (!updateProfile.allowed || saving) return;
    setSaving(true);
    setStatusFeedback(null);
    const result = await updateProfile.run({
      botId,
      fallbackModelChain: activeDraft.fallbackEntries.map((item) => item.entry),
      autoFailoverEnabled: activeDraft.autoFailoverEnabled,
      failoverCooldownSec: activeDraft.failoverCooldownSec,
      budget: activeDraft.budget,
      autonomyPolicy: {
        ...activeDraft.autonomyPolicy,
        allowedToolScopes: normalizeAllowedToolScopes(activeDraft.autonomyPolicy.allowedToolScopes),
      },
    });
    setSaving(false);

    if (result._tag === "Failure") {
      setStatusFeedback({
        tone: "error",
        message: errorText(
          squashAtomCommandFailure(result),
          gt`Could not save Profile v2 settings.`,
        ),
      });
      return;
    }

    setDraft(null);
    setStatusFeedback({
      tone: "success",
      message: gt`Profile v2 settings saved.`,
    });
  };

  const appNameById = new Map(
    connectedApps.map((app) => [normalizeToolScopeAppKey(app.id), app.name] as const),
  );
  const scopedAppIds = Array.from(
    new Set([
      ...connectedApps.map((app) => normalizeToolScopeAppKey(app.id)),
      ...Object.keys(activeDraft.autonomyPolicy.allowedToolScopes).map(normalizeToolScopeAppKey),
      ...extraAppIds.map(normalizeToolScopeAppKey),
    ]),
  ).filter((id) => id.length > 0);

  return (
    <section
      data-testid="agy-bot-profile-v2-section"
      className={cn("flex flex-col gap-5", className)}
    >
      {profileQuery.error !== null ? (
        <Alert variant="error" data-testid="agy-profile-load-error">
          <AlertTriangleIcon aria-hidden />
          <AlertDescription>{profileQuery.error}</AlertDescription>
        </Alert>
      ) : null}

      {/* Pause / Resume Control */}
      {serverProfile.paused ? (
        <Alert variant="warning" data-testid="agy-profile-paused-banner">
          <PauseIcon aria-hidden />
          <AlertTitle>
            <T>Bot paused</T>
          </AlertTitle>
          <AlertDescription>
            <T>This bot will not start new turns until you resume it.</T>
          </AlertDescription>
          <AlertAction>
            <Button
              type="button"
              size="xs"
              variant="default"
              data-testid="agy-profile-resume-btn"
              disabled={!updateProfile.allowed || togglingPause}
              onClick={() => void handleSetPaused(false)}
            >
              <PlayIcon aria-hidden />
              <T>Resume bot</T>
            </Button>
          </AlertAction>
        </Alert>
      ) : (
        <div
          data-testid="agy-profile-run-state-row"
          className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-border/75 bg-card/70 px-4 py-3"
        >
          <div className="flex min-w-0 flex-1 flex-wrap items-center gap-2">
            <Badge size="sm" variant="success">
              <PlayIcon aria-hidden />
              <T>Active</T>
            </Badge>
            <span className="text-xs text-muted-foreground">
              <T>Pause this bot to block new turns without removing its schedule.</T>
            </span>
          </div>
          <Button
            type="button"
            size="xs"
            variant="outline"
            data-testid="agy-profile-pause-btn"
            disabled={!updateProfile.allowed || togglingPause}
            onClick={() => void handleSetPaused(true)}
          >
            <PauseIcon aria-hidden />
            <T>Pause bot</T>
          </Button>
        </div>
      )}

      {/* Fallback Model Chain */}
      <div
        data-testid="agy-profile-failover-section"
        className="flex flex-col gap-3 rounded-xl border border-border/75 bg-card/70 p-4"
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <ArrowLeftRightIcon aria-hidden className="size-4 text-primary" />
            <h3 className="text-sm font-semibold text-foreground">
              <T>Fallback Model Chain</T>
            </h3>
            <Badge size="sm" variant="outline">
              {activeDraft.fallbackEntries.length}/{AGY_FALLBACK_MODEL_CHAIN_MAX_LENGTH}
            </Badge>
          </div>
          <div className="flex items-center gap-2">
            <Switch
              size="sm"
              aria-label={gt`Enable automatic failover`}
              data-testid="agy-profile-autofailover-switch"
              checked={activeDraft.autoFailoverEnabled}
              disabled={!updateProfile.allowed}
              onCheckedChange={(checked) =>
                mutateDraft((current) => ({ ...current, autoFailoverEnabled: checked }))
              }
            />
            <span className="text-xs text-foreground">
              <T>Auto-failover</T>
            </span>
          </div>
        </div>

        <div className="flex flex-wrap items-end justify-between gap-3">
          <div className="flex w-48 flex-col gap-1">
            <Label htmlFor="agy-profile-cooldown-sec">
              <T>Failover cooldown (seconds)</T>
            </Label>
            <Input
              id="agy-profile-cooldown-sec"
              size="sm"
              type="number"
              min={AGY_FAILOVER_COOLDOWN_MIN_SEC}
              max={AGY_FAILOVER_COOLDOWN_MAX_SEC}
              disabled={!updateProfile.allowed}
              value={activeDraft.failoverCooldownSec}
              onChange={(event) =>
                mutateDraft((current) => ({
                  ...current,
                  failoverCooldownSec: clampInt(
                    event.target.value,
                    AGY_FAILOVER_COOLDOWN_MIN_SEC,
                    AGY_FAILOVER_COOLDOWN_MAX_SEC,
                    current.failoverCooldownSec,
                  ),
                }))
              }
            />
          </div>

          <Button
            type="button"
            size="xs"
            variant="outline"
            data-testid="agy-profile-add-fallback-btn"
            disabled={
              !updateProfile.allowed ||
              activeDraft.fallbackEntries.length >= AGY_FALLBACK_MODEL_CHAIN_MAX_LENGTH
            }
            onClick={addFallbackEntry}
          >
            <PlusIcon aria-hidden />
            <T>Add fallback model</T>
          </Button>
        </div>

        {activeDraft.fallbackEntries.length === 0 ? (
          <p className="text-xs text-muted-foreground">
            <T>
              No fallback models configured. Add up to 5 ordered backup models to recover from rate
              limits or usage caps automatically.
            </T>
          </p>
        ) : (
          <div className="flex flex-col gap-2">
            {activeDraft.fallbackEntries.map(({ key: entryKey, entry }, index) => (
              <div
                key={entryKey}
                data-testid={`agy-fallback-entry-${index}`}
                className="flex flex-col gap-2 rounded-lg border border-border/70 bg-muted/20 p-3"
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex min-w-0 flex-1 flex-wrap items-center gap-2">
                    <Badge size="sm" variant="secondary">
                      #{index + 1}
                    </Badge>
                    {envProviders.length > 0 ? (
                      <AgyModelSelectionPicker
                        environmentId={environmentId}
                        value={entry.selection}
                        disabled={!updateProfile.allowed}
                        onChange={(selection) => updateFallbackSelection(index, selection)}
                      />
                    ) : (
                      <div className="flex flex-wrap items-center gap-1.5">
                        <div className="w-36">
                          <Input
                            size="sm"
                            aria-label={gt`Fallback provider instance`}
                            value={entry.selection.instanceId}
                            disabled={!updateProfile.allowed}
                            onChange={(event) =>
                              updateFallbackSelection(index, {
                                ...entry.selection,
                                instanceId: ProviderInstanceId.make(event.target.value),
                              })
                            }
                          />
                        </div>
                        <div className="w-44">
                          <Input
                            size="sm"
                            aria-label={gt`Fallback model slug`}
                            value={entry.selection.model}
                            disabled={!updateProfile.allowed}
                            onChange={(event) =>
                              updateFallbackSelection(index, {
                                ...entry.selection,
                                model: event.target.value,
                              })
                            }
                          />
                        </div>
                      </div>
                    )}
                  </div>

                  <div className="flex shrink-0 items-center gap-1">
                    <Button
                      type="button"
                      size="icon-xs"
                      variant="ghost"
                      disabled={!updateProfile.allowed || index === 0}
                      aria-label={gt`Move fallback up`}
                      data-testid={`agy-fallback-up-${index}`}
                      onClick={() => moveFallbackEntry(index, -1)}
                    >
                      <ArrowUpIcon aria-hidden />
                    </Button>
                    <Button
                      type="button"
                      size="icon-xs"
                      variant="ghost"
                      disabled={
                        !updateProfile.allowed || index === activeDraft.fallbackEntries.length - 1
                      }
                      aria-label={gt`Move fallback down`}
                      data-testid={`agy-fallback-down-${index}`}
                      onClick={() => moveFallbackEntry(index, 1)}
                    >
                      <ArrowDownIcon aria-hidden />
                    </Button>
                    <Button
                      type="button"
                      size="icon-xs"
                      variant="ghost-destructive"
                      disabled={!updateProfile.allowed}
                      aria-label={gt`Remove fallback`}
                      data-testid={`agy-fallback-remove-${index}`}
                      onClick={() => removeFallbackEntry(index)}
                    >
                      <Trash2Icon aria-hidden />
                    </Button>
                  </div>
                </div>

                <div className="flex flex-wrap items-center gap-3 pt-0.5">
                  <span className="text-xs text-muted-foreground">
                    <T>Trigger on:</T>
                  </span>
                  {AGY_FAILOVER_TRIGGERS.map((trigger) => {
                    const checked = entry.triggerOn.includes(trigger);
                    return (
                      <label
                        key={trigger}
                        className="inline-flex cursor-pointer items-center gap-1.5 text-xs text-foreground"
                      >
                        <Checkbox
                          checked={checked}
                          disabled={!updateProfile.allowed}
                          onCheckedChange={(nextChecked) =>
                            toggleFallbackTrigger(index, trigger, nextChecked === true)
                          }
                        />
                        <span>{m(FAILOVER_TRIGGER_LABELS[trigger])}</span>
                      </label>
                    );
                  })}
                </div>
              </div>
            ))}
          </div>
        )}
      </div>

      {/* Operational Budgets */}
      <div
        data-testid="agy-profile-budget-section"
        className="flex flex-col gap-3 rounded-xl border border-border/75 bg-card/70 p-4"
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <GaugeIcon aria-hidden className="size-4 text-primary" />
            <h3 className="text-sm font-semibold text-foreground">
              <T>Operational Budgets</T>
            </h3>
          </div>
          <Badge
            size="sm"
            variant={agyBudgetStatusBadgeVariant(utilization.status)}
            data-testid="agy-profile-budget-status"
            data-budget-status={utilization.status}
          >
            {utilization.status === "exceeded" ? (
              <T>Exceeded</T>
            ) : utilization.status === "warning" ? (
              <T>Warning</T>
            ) : (
              <T>Within limits</T>
            )}
          </Badge>
        </div>

        {utilization.hasConfiguredLimit ? (
          <div
            data-testid="agy-profile-budget-bars"
            className="grid grid-cols-1 gap-2 rounded-lg border border-border/60 bg-muted/20 p-3 sm:grid-cols-2"
          >
            {BUDGET_DIMENSIONS.map((dimension) => {
              const info = utilization.dimensions[dimension];
              if (info.limit === null || info.clampedPercent === null) return null;
              return (
                <div key={dimension} className="flex flex-col gap-1">
                  <div className="flex items-center justify-between gap-2 text-xs">
                    <span className="text-muted-foreground">
                      {m(BUDGET_DIMENSION_LABELS[dimension])}
                    </span>
                    <span className="font-mono tabular-nums text-foreground">
                      {formatDimensionValue(dimension, info.used)} /{" "}
                      {formatDimensionValue(dimension, info.limit)} ({Math.round(info.percent ?? 0)}
                      %)
                    </span>
                  </div>
                  <div className="h-1.5 w-full overflow-hidden rounded-full bg-muted">
                    <div
                      className={cn(
                        "h-full rounded-full transition-[width] duration-200",
                        info.status === "exceeded"
                          ? "bg-destructive"
                          : info.status === "warning"
                            ? "bg-warning"
                            : "bg-primary",
                      )}
                      style={{ width: `${info.clampedPercent}%` }}
                    />
                  </div>
                </div>
              );
            })}
          </div>
        ) : null}

        <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
          <div className="flex flex-col gap-1">
            <Label htmlFor="agy-budget-max-tokens-run">
              <T>Max tokens per run</T>
            </Label>
            <Input
              id="agy-budget-max-tokens-run"
              size="sm"
              type="number"
              min={1}
              disabled={!updateProfile.allowed}
              value={activeDraft.budget.maxTokensPerRun ?? ""}
              onChange={(event) =>
                updateBudget("maxTokensPerRun", parseOptionalPositiveInt(event.target.value))
              }
            />
          </div>

          <div className="flex flex-col gap-1">
            <Label htmlFor="agy-budget-max-turns-run">
              <T>Max turns per run</T>
            </Label>
            <Input
              id="agy-budget-max-turns-run"
              size="sm"
              type="number"
              min={1}
              disabled={!updateProfile.allowed}
              value={activeDraft.budget.maxTurnsPerRun ?? ""}
              onChange={(event) =>
                updateBudget("maxTurnsPerRun", parseOptionalPositiveInt(event.target.value))
              }
            />
          </div>

          <div className="flex flex-col gap-1">
            <Label htmlFor="agy-budget-max-duration-sec">
              <T>Max duration (seconds)</T>
            </Label>
            <Input
              id="agy-budget-max-duration-sec"
              size="sm"
              type="number"
              min={1}
              disabled={!updateProfile.allowed}
              value={activeDraft.budget.maxDurationSec ?? ""}
              onChange={(event) =>
                updateBudget("maxDurationSec", parseOptionalPositiveInt(event.target.value))
              }
            />
          </div>

          <div className="flex flex-col gap-1">
            <Label htmlFor="agy-budget-max-daily-tokens">
              <T>Max daily tokens</T>
            </Label>
            <Input
              id="agy-budget-max-daily-tokens"
              size="sm"
              type="number"
              min={1}
              disabled={!updateProfile.allowed}
              value={activeDraft.budget.maxDailyTokens ?? ""}
              onChange={(event) =>
                updateBudget("maxDailyTokens", parseOptionalPositiveInt(event.target.value))
              }
            />
          </div>

          <div className="flex flex-col gap-1">
            <Label htmlFor="agy-budget-max-daily-usd">
              <T>Max daily spend (USD)</T>
            </Label>
            <Input
              id="agy-budget-max-daily-usd"
              size="sm"
              type="number"
              min={0.01}
              step={0.5}
              disabled={!updateProfile.allowed}
              value={activeDraft.budget.maxDailySpendUsd ?? ""}
              onChange={(event) =>
                updateBudget("maxDailySpendUsd", parseOptionalPositiveFloat(event.target.value))
              }
            />
          </div>

          <div className="flex flex-col gap-1">
            <Label htmlFor="agy-budget-warning-pct">
              <T>Warning threshold (%)</T>
            </Label>
            <Input
              id="agy-budget-warning-pct"
              size="sm"
              type="number"
              min={50}
              max={99}
              disabled={!updateProfile.allowed}
              value={activeDraft.budget.warningThresholdPct}
              onChange={(event) =>
                updateBudget(
                  "warningThresholdPct",
                  clampInt(event.target.value, 50, 99, activeDraft.budget.warningThresholdPct),
                )
              }
            />
          </div>
        </div>

        <div className="flex w-56 flex-col gap-1">
          <Label htmlFor="agy-budget-on-exceed">
            <T>When budget is exceeded</T>
          </Label>
          <Select
            value={activeDraft.budget.onExceed}
            disabled={!updateProfile.allowed}
            onValueChange={(nextValue) => {
              if (nextValue) {
                updateBudget("onExceed", nextValue as AgyBudgetExceedAction);
              }
            }}
          >
            <SelectTrigger id="agy-budget-on-exceed" size="sm">
              <SelectValue>{m(EXCEED_ACTION_LABELS[activeDraft.budget.onExceed])}</SelectValue>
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

      {/* Autonomy Policy & Granular MCP Tool Scopes */}
      <div
        data-testid="agy-profile-autonomy-section"
        className="flex flex-col gap-3 rounded-xl border border-border/75 bg-card/70 p-4"
      >
        <div className="flex items-center gap-2">
          <ShieldCheckIcon aria-hidden className="size-4 text-primary" />
          <h3 className="text-sm font-semibold text-foreground">
            <T>Autonomy Policy & MCP Tool Scopes</T>
          </h3>
        </div>

        <div className="flex w-56 flex-col gap-1">
          <Label htmlFor="agy-autonomy-level">
            <T>Autonomy level</T>
          </Label>
          <Select
            value={activeDraft.autonomyPolicy.level}
            disabled={!updateProfile.allowed}
            onValueChange={(nextValue) => {
              if (nextValue) {
                mutateDraft((current) => ({
                  ...current,
                  autonomyPolicy: {
                    ...current.autonomyPolicy,
                    level: nextValue as AgyBotAutonomyLevel,
                  },
                }));
              }
            }}
          >
            <SelectTrigger id="agy-autonomy-level" size="sm">
              <SelectValue>
                {m(AUTONOMY_LEVEL_LABELS[activeDraft.autonomyPolicy.level])}
              </SelectValue>
            </SelectTrigger>
            <SelectPopup>
              {AGY_BOT_AUTONOMY_LEVELS.map((level) => (
                <SelectItem key={level} value={level}>
                  {m(AUTONOMY_LEVEL_LABELS[level])}
                </SelectItem>
              ))}
            </SelectPopup>
          </Select>
        </div>

        <div className="flex flex-col gap-2">
          <span className="text-xs font-medium text-foreground">
            <T>Require approval before running</T>
          </span>
          <div className="flex flex-wrap items-center gap-3">
            {AGY_AUTONOMY_APPROVAL_GATES.map((gate) => {
              const checked = activeDraft.autonomyPolicy.requireApprovalFor.includes(gate);
              return (
                <label
                  key={gate}
                  className="inline-flex cursor-pointer items-center gap-1.5 text-xs text-foreground"
                >
                  <Checkbox
                    checked={checked}
                    disabled={!updateProfile.allowed}
                    data-testid={`agy-approval-gate-${gate}`}
                    onCheckedChange={(nextChecked) =>
                      toggleApprovalGate(gate, nextChecked === true)
                    }
                  />
                  <span>{m(APPROVAL_GATE_LABELS[gate])}</span>
                </label>
              );
            })}
          </div>
        </div>

        <div className="flex flex-col gap-2.5 border-t border-border/60 pt-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <div className="flex items-center gap-1.5 text-xs font-medium text-foreground">
                <PlugIcon aria-hidden className="size-3.5 text-muted-foreground" />
                <T>Per-app allowed MCP tool scopes</T>
              </div>
              <p className="text-xs text-muted-foreground">
                <T>
                  Leave an app empty to inherit its default read/write scope, or list exact allowed
                  tool names.
                </T>
              </p>
            </div>
            <div className="flex items-center gap-1.5">
              <div className="w-36">
                <Input
                  size="sm"
                  aria-label={gt`Connected app ID`}
                  data-testid="agy-scope-new-app-input"
                  value={newAppIdInput}
                  disabled={!updateProfile.allowed}
                  onChange={(event) => setNewAppIdInput(event.target.value)}
                  placeholder={gt`e.g. github`}
                />
              </div>
              <Button
                type="button"
                size="xs"
                variant="outline"
                data-testid="agy-scope-add-app-btn"
                disabled={!updateProfile.allowed || newAppIdInput.trim().length === 0}
                onClick={handleAddAppRow}
              >
                <PlusIcon aria-hidden />
                <T>Add app</T>
              </Button>
            </div>
          </div>

          {scopedAppIds.length > 0 ? (
            <div className="flex flex-col gap-2">
              {scopedAppIds.map((appId) => {
                const tools = activeDraft.autonomyPolicy.allowedToolScopes[appId] ?? [];
                const toolDraft = toolDraftByApp[appId] ?? "";
                const appLabel = appNameById.get(appId) ?? appId;
                return (
                  <div
                    key={appId}
                    data-testid={`agy-tool-scope-app-${appId}`}
                    className="flex flex-col gap-2 rounded-lg border border-border/65 bg-muted/20 p-2.5"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex items-center gap-1.5">
                        <span className="text-xs font-semibold text-foreground">{appLabel}</span>
                        <span className="font-mono text-2xs text-muted-foreground">{appId}</span>
                      </div>
                      {tools.length > 0 ? (
                        <Button
                          type="button"
                          size="micro"
                          variant="ghost"
                          disabled={!updateProfile.allowed}
                          onClick={() => clearAppToolScopes(appId)}
                        >
                          <T>Inherit all</T>
                        </Button>
                      ) : (
                        <Badge size="sm" variant="outline">
                          <T>Inherits app scope</T>
                        </Badge>
                      )}
                    </div>

                    {tools.length > 0 ? (
                      <div className="flex flex-wrap items-center gap-1">
                        {tools.map((toolName) => (
                          <Badge
                            key={toolName}
                            size="sm"
                            variant="secondary"
                            data-testid={`agy-tool-chip-${appId}-${toolName}`}
                          >
                            <span className="font-mono">{toolName}</span>
                            <button
                              type="button"
                              disabled={!updateProfile.allowed}
                              aria-label={gt`Remove tool ${{ tool: toolName }}`}
                              className="ml-0.5 inline-flex cursor-pointer items-center text-muted-foreground hover:text-foreground disabled:cursor-not-allowed"
                              onClick={() => removeToolScope(appId, toolName)}
                            >
                              <XIcon aria-hidden className="size-3" />
                            </button>
                          </Badge>
                        ))}
                      </div>
                    ) : null}

                    <div className="flex items-center gap-1.5">
                      <div className="flex-1">
                        <Input
                          size="sm"
                          aria-label={gt`Allowed tool for ${{ app: appLabel }}`}
                          data-testid={`agy-tool-input-${appId}`}
                          value={toolDraft}
                          disabled={!updateProfile.allowed}
                          onChange={(event) =>
                            setToolDraftByApp({ ...toolDraftByApp, [appId]: event.target.value })
                          }
                          onKeyDown={(event) => {
                            if (event.key === "Enter") {
                              event.preventDefault();
                              addToolScope(appId, toolDraft);
                            }
                          }}
                          placeholder={gt`Tool name (e.g. list_prs)`}
                        />
                      </div>
                      <Button
                        type="button"
                        size="xs"
                        variant="outline"
                        data-testid={`agy-tool-add-btn-${appId}`}
                        disabled={!updateProfile.allowed || toolDraft.trim().length === 0}
                        onClick={() => addToolScope(appId, toolDraft)}
                      >
                        <PlusIcon aria-hidden />
                        <T>Add tool</T>
                      </Button>
                    </div>
                  </div>
                );
              })}
            </div>
          ) : (
            <p className="text-xs text-muted-foreground">
              <T>No app-specific tool allowlists configured.</T>
            </p>
          )}
        </div>
      </div>

      {/* Save Bar */}
      {statusFeedback !== null ? (
        <Alert
          variant={statusFeedback.tone === "error" ? "error" : "info"}
          data-testid="agy-profile-save-feedback"
        >
          {statusFeedback.tone === "error" ? (
            <AlertTriangleIcon aria-hidden />
          ) : (
            <CheckIcon aria-hidden />
          )}
          <AlertDescription>{statusFeedback.message}</AlertDescription>
        </Alert>
      ) : null}

      <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border/70 bg-muted/25 px-3 py-2">
        <div className="flex items-center gap-2 text-xs text-muted-foreground">
          {!updateProfile.allowed ? (
            <T>You do not have permission to edit Profile v2 on this environment.</T>
          ) : isDirty ? (
            <Badge size="sm" variant="warning" data-testid="agy-profile-dirty-badge">
              <T>Unsaved changes</T>
            </Badge>
          ) : (
            <T>
              Synced with <Var>{serverProfile.botId}</Var>
            </T>
          )}
        </div>

        <div className="flex items-center gap-1.5">
          {isDirty ? (
            <Button
              type="button"
              size="xs"
              variant="outline"
              disabled={saving}
              onClick={() => {
                setDraft(null);
                setStatusFeedback(null);
              }}
            >
              <RotateCcwIcon aria-hidden />
              <T>Reset</T>
            </Button>
          ) : null}
          <Button
            type="button"
            size="xs"
            variant="default"
            data-testid="agy-profile-save-btn"
            disabled={!updateProfile.allowed || !isDirty || saving}
            onClick={() => void handleSave()}
          >
            <SaveIcon aria-hidden />
            {saving ? <T>Saving...</T> : <T>Save Profile v2</T>}
          </Button>
        </div>
      </div>
    </section>
  );
}
