import {
  buildAntigravityOrchestratorSelection,
  formatAntigravityOrchestratorTriggerLabel,
  readAntigravityOrchestratorDefaultsFromModels,
  resolveAntigravityOrchestratorPair,
  thinkingLevelsForAntigravityModel,
  updateAntigravityOrchestratorSelection,
} from "@t3tools/client-runtime/antigravity-orchestrator";
import { resolveModelShortName } from "@t3tools/client-runtime/provider-clients";
import { resolveProviderInstanceDisplayName } from "@t3tools/client-runtime/state/provider-instance-display";
import {
  ANTIGRAVITY_ORCHESTRATOR_OPTION_IDS,
  isAntigravityOrchestratorExecutorModel,
  isAntigravityOrchestratorModel,
  isAntigravityOrchestratorPlannerModel,
  isAntigravityThinkingLevel,
  isManagedDriverAllowed,
  isProviderDriverKind,
  resolveProjectProviderInstanceEnabled,
  type ModelCapabilities,
  type ModelSelection,
  type ProjectId,
  type ProviderOptionSelection,
  type RuntimeMode,
  type ServerConfig,
} from "@t3tools/contracts";
import { getProviderOptionDescriptors } from "@t3tools/shared/model";
import { mFallback, type M } from "gt-i18n";

export type ModelOption = {
  readonly key: string;
  readonly label: string;
  readonly shortName: string;
  readonly providerKey: string;
  readonly providerLabel: string;
  readonly driver: string;
  readonly isDefault: boolean;
  readonly isLegacy: boolean;
  readonly capabilities: ModelCapabilities | null;
  readonly supportedRuntimeModes: ReadonlyArray<RuntimeMode> | undefined;
  readonly selection: ModelSelection;
};

export type ProviderGroup = {
  readonly providerKey: string;
  readonly providerLabel: string;
  readonly driver: string;
  readonly models: ReadonlyArray<ModelOption>;
};

type Provider = ServerConfig["providers"][number];

/** A saved selection can name a model by an alias, such as Antigravity's default. */
function findSelectedModel(provider: Provider | undefined, model: string) {
  return (
    provider?.models.find((candidate) => candidate.slug === model) ??
    provider?.models.find((candidate) => candidate.aliases?.includes(model))
  );
}

/**
 * The row `selection` sits on. A saved alias sits on the catalog row of its own instance. The
 * row keeps its catalog slug, so compare with this and not with the row's selection.
 */
export function findModelOption(
  config: ServerConfig | null,
  options: ReadonlyArray<ModelOption>,
  selection: ModelSelection | null,
): ModelOption | null {
  if (!selection) return null;
  const provider = config?.providers.find(
    (candidate) => candidate.instanceId === selection.instanceId,
  );
  const slug = findSelectedModel(provider, selection.model)?.slug ?? selection.model;
  return (
    options.find(
      (option) =>
        option.selection.instanceId === selection.instanceId && option.selection.model === slug,
    ) ?? null
  );
}

/**
 * The models a thread may switch to, as apps/mobile's buildModelOptions lists them: providers the
 * policy allows, enabled for the project, installed and signed in; hidden models left out unless
 * selected; each provider's saved order. The current selection is always listed.
 */
export function buildModelOptions(
  config: ServerConfig | null,
  current: ModelSelection | null,
  projectId: ProjectId | null,
  resolve: M = mFallback,
): ReadonlyArray<ModelOption> {
  if (config === null || resolve !== mFallback) {
    return computeModelOptions(config, current, projectId, resolve);
  }
  let byArguments = modelOptionsCache.get(config);
  if (!byArguments) {
    byArguments = new Map();
    modelOptionsCache.set(config, byArguments);
  }
  const orchestratorOptionsKey =
    current && isAntigravityOrchestratorModel(current.model)
      ? (current.options ?? []).map((entry) => `${entry.id}=${String(entry.value)}`).join("|")
      : "";
  const key = JSON.stringify([
    current?.instanceId ?? null,
    current?.model ?? null,
    projectId,
    orchestratorOptionsKey,
  ]);
  let options = byArguments.get(key);
  if (!options) {
    options = computeModelOptions(config, current, projectId, resolve);
    byArguments.set(key, options);
  }
  return options;
}

// A config is replaced, never changed, when the server pushes one. The composer, its menus and
// the picker each rebuild options on every render for every model offered, hundreds with some
// providers.
const modelOptionsCache = new WeakMap<ServerConfig, Map<string, ReadonlyArray<ModelOption>>>();

function computeModelOptions(
  config: ServerConfig | null,
  current: ModelSelection | null,
  projectId: ProjectId | null,
  resolve: M,
): ReadonlyArray<ModelOption> {
  const options = new Map<string, ModelOption>();
  const usable = (provider: Provider) =>
    (!isProviderDriverKind(provider.driver) ||
      isManagedDriverAllowed(config?.managedPolicy, provider.driver)) &&
    (config?.settings
      ? resolveProjectProviderInstanceEnabled(config.settings, projectId, provider.instanceId)
      : provider.enabled) &&
    provider.installed &&
    provider.auth.status !== "unauthenticated" &&
    !(provider.driver === "antigravity" && provider.availability === "unavailable");

  for (const provider of config?.providers ?? []) {
    if (!usable(provider)) continue;
    const providerLabel = resolveProviderInstanceDisplayName({
      instanceId: provider.instanceId,
      driver: provider.driver,
      displayName: provider.displayName,
    });
    const preferences = config?.settings?.providerModelPreferences?.[provider.instanceId];
    const hidden = new Set(preferences?.hiddenModels ?? []);
    const order = new Map((preferences?.modelOrder ?? []).map((slug, index) => [slug, index]));
    const selectedSlug =
      current?.instanceId === provider.instanceId
        ? findSelectedModel(provider, current.model)?.slug
        : undefined;
    const models = provider.models.filter(
      (model) => model.isCustom || !hidden.has(model.slug) || model.slug === selectedSlug,
    );
    if (order.size > 0) {
      models.sort((a, b) => (order.get(a.slug) ?? Infinity) - (order.get(b.slug) ?? Infinity));
    }
    for (const model of models) {
      const key = `${provider.instanceId}:${model.slug}`;
      const isOrchestrator =
        provider.driver === "antigravity" && isAntigravityOrchestratorModel(model.slug);
      const orchestratorPair = isOrchestrator
        ? resolveAntigravityOrchestratorPair(
            current?.instanceId === provider.instanceId && current.model === model.slug
              ? current
              : null,
            readAntigravityOrchestratorDefaultsFromModels(provider.models),
            provider.models,
          )
        : null;
      const orchestratorLabel = orchestratorPair
        ? formatAntigravityOrchestratorTriggerLabel(orchestratorPair, resolve)
        : null;
      options.set(key, {
        key,
        label: orchestratorLabel ?? model.name,
        shortName:
          orchestratorLabel ??
          resolveModelShortName(
            model,
            isProviderDriverKind(provider.driver) ? provider.driver : null,
          ) ??
          model.name,
        providerKey: provider.instanceId,
        providerLabel,
        driver: provider.driver,
        isDefault: model.isDefault === true,
        isLegacy: model.isLegacy === true,
        capabilities: model.capabilities,
        supportedRuntimeModes: provider.supportedRuntimeModes,
        selection: orchestratorPair
          ? buildAntigravityOrchestratorSelection(provider.instanceId, orchestratorPair)
          : { instanceId: provider.instanceId, model: model.slug },
      });
    }
  }
  return [...options.values()];
}

export function groupByProvider(options: ReadonlyArray<ModelOption>): ReadonlyArray<ProviderGroup> {
  const groups = new Map<string, ProviderGroup & { models: ModelOption[] }>();
  for (const option of options) {
    const group = groups.get(option.providerKey);
    if (group) group.models.push(option);
    else
      groups.set(option.providerKey, {
        providerKey: option.providerKey,
        providerLabel: option.providerLabel,
        driver: option.driver,
        models: [option],
      });
  }
  return [...groups.values()];
}

/** The model's option descriptors (effort, fast mode, ultracode…) with the selection's values. */
export function optionDescriptors(
  option: ModelOption | null,
  selection: ModelSelection | null,
  config?: ServerConfig | null,
) {
  if (!option?.capabilities) return [];
  const raw = getProviderOptionDescriptors({
    caps: option.capabilities,
    selections: selection?.options,
  });
  if (
    option.driver !== "antigravity" ||
    !selection ||
    !isAntigravityOrchestratorModel(selection.model)
  ) {
    return raw;
  }
  const providerModels = config?.providers.find(
    (candidate) => candidate.instanceId === selection.instanceId,
  )?.models;
  const pair = resolveAntigravityOrchestratorPair(
    selection,
    readAntigravityOrchestratorDefaultsFromModels(providerModels),
    providerModels,
  );
  const plannerEfforts = new Set<string>(
    thinkingLevelsForAntigravityModel(pair.plannerModel, providerModels),
  );
  const executorEfforts = new Set<string>(
    thinkingLevelsForAntigravityModel(pair.executorModel, providerModels),
  );
  return raw.map((descriptor) => {
    if (descriptor.type !== "select") return descriptor;
    if (descriptor.id === ANTIGRAVITY_ORCHESTRATOR_OPTION_IDS.plannerEffort) {
      return {
        ...descriptor,
        currentValue: pair.plannerEffort,
        options: descriptor.options.filter((choice) => plannerEfforts.has(choice.id)),
      };
    }
    if (descriptor.id === ANTIGRAVITY_ORCHESTRATOR_OPTION_IDS.executorEffort) {
      return {
        ...descriptor,
        currentValue: pair.executorEffort,
        options: descriptor.options.filter((choice) => executorEfforts.has(choice.id)),
      };
    }
    if (descriptor.id === ANTIGRAVITY_ORCHESTRATOR_OPTION_IDS.plannerModel) {
      return { ...descriptor, currentValue: pair.plannerModel };
    }
    if (descriptor.id === ANTIGRAVITY_ORCHESTRATOR_OPTION_IDS.executorModel) {
      return { ...descriptor, currentValue: pair.executorModel };
    }
    return descriptor;
  });
}

/** `selection` with option `id` set to `value`, clamping Antigravity Orchestrator pairs when needed. */
export function applyModelOption(
  option: ModelOption | null,
  selection: ModelSelection,
  id: string,
  value: ProviderOptionSelection["value"],
  config?: ServerConfig | null,
): ModelSelection {
  if (
    option?.driver === "antigravity" &&
    isAntigravityOrchestratorModel(selection.model) &&
    typeof value === "string"
  ) {
    const providerModels = config?.providers.find(
      (candidate) => candidate.instanceId === selection.instanceId,
    )?.models;
    const defaults = readAntigravityOrchestratorDefaultsFromModels(providerModels);
    if (
      id === ANTIGRAVITY_ORCHESTRATOR_OPTION_IDS.plannerModel &&
      isAntigravityOrchestratorPlannerModel(value)
    ) {
      return updateAntigravityOrchestratorSelection(
        selection,
        { plannerModel: value },
        defaults,
        providerModels,
      );
    }
    if (
      id === ANTIGRAVITY_ORCHESTRATOR_OPTION_IDS.executorModel &&
      isAntigravityOrchestratorExecutorModel(value)
    ) {
      return updateAntigravityOrchestratorSelection(
        selection,
        { executorModel: value },
        defaults,
        providerModels,
      );
    }
    if (
      id === ANTIGRAVITY_ORCHESTRATOR_OPTION_IDS.plannerEffort &&
      isAntigravityThinkingLevel(value)
    ) {
      return updateAntigravityOrchestratorSelection(
        selection,
        { plannerEffort: value },
        defaults,
        providerModels,
      );
    }
    if (
      id === ANTIGRAVITY_ORCHESTRATOR_OPTION_IDS.executorEffort &&
      isAntigravityThinkingLevel(value)
    ) {
      return updateAntigravityOrchestratorSelection(
        selection,
        { executorEffort: value },
        defaults,
        providerModels,
      );
    }
  }
  return withOption(selection, id, value);
}

/** `selection` with option `id` set to `value`, replacing any earlier value. */
export function withOption(
  selection: ModelSelection,
  id: string,
  value: ProviderOptionSelection["value"],
): ModelSelection {
  return {
    ...selection,
    options: [...(selection.options ?? []).filter((option) => option.id !== id), { id, value }],
  };
}

/**
 * apps/mobile's isModelSelectionUnavailable: the selection's provider is off for the project,
 * barred by policy, or an Antigravity model it can no longer run.
 */
export function isModelSelectionUnavailable(
  config: ServerConfig | null,
  selection: ModelSelection | null,
  projectId: ProjectId | null,
): boolean {
  if (!config || !selection) return false;
  const provider = config.providers.find(
    (candidate) => candidate.instanceId === selection.instanceId,
  );
  const projectOverride =
    projectId && config.settings
      ? config.settings.projectSettingsOverrides[projectId]?.providerInstances?.[
          selection.instanceId
        ]?.enabled
      : undefined;
  if (projectOverride === false) return true;
  if (
    provider !== undefined &&
    !(config.settings
      ? resolveProjectProviderInstanceEnabled(config.settings, projectId, provider.instanceId)
      : provider.enabled)
  ) {
    return true;
  }
  const driver =
    provider?.driver ?? config.settings?.providerInstances[selection.instanceId]?.driver;
  if (
    driver !== undefined &&
    isProviderDriverKind(driver) &&
    !isManagedDriverAllowed(config.managedPolicy, driver)
  ) {
    return true;
  }
  return (
    driver === "antigravity" &&
    (!provider ||
      !provider.installed ||
      provider.auth.status === "unauthenticated" ||
      provider.availability === "unavailable" ||
      !findSelectedModel(provider, selection.model))
  );
}
