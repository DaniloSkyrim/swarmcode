import type { ModelSelection, ServerProvider } from "@t3tools/contracts";
import { getProviderOptionCurrentLabel, getProviderOptionDescriptors } from "@t3tools/shared/model";

import { getProviderModelCapabilities } from "../../providerModels";
import type { ProviderInstanceEntry } from "../../providerInstances";

/** The first ready provider's default model, the server's last bot fallback. */
export function providerFallbackModelSelection(
  providers: ReadonlyArray<ServerProvider>,
): ModelSelection | null {
  for (const provider of providers) {
    if (!provider.enabled || provider.status !== "ready") continue;
    const model =
      provider.models.find((candidate) => candidate.isDefault === true && !candidate.isCustom)
        ?.slug ??
      provider.models.find((candidate) => !candidate.isCustom)?.slug ??
      provider.models[0]?.slug;
    if (model !== undefined) return { instanceId: provider.instanceId, model };
  }
  return null;
}

/**
 * What a bot without its own model runs on, in the server's order: the default for all
 * bots, the environment default, then the first ready provider.
 */
export function resolveBotInheritedModelSelection(input: {
  readonly botsDefault: ModelSelection | null;
  readonly environmentDefault: ModelSelection | null;
  readonly providers: ReadonlyArray<ServerProvider>;
}): ModelSelection | null {
  return (
    input.botsDefault ?? input.environmentDefault ?? providerFallbackModelSelection(input.providers)
  );
}

/** "Provider · Model · High" for a selection, or null when its provider is unknown here. */
export function describeBotModelSelection(
  selection: ModelSelection | null,
  entries: ReadonlyArray<ProviderInstanceEntry>,
): string | null {
  if (selection === null) return null;
  const entry = entries.find((candidate) => candidate.instanceId === selection.instanceId);
  if (entry === undefined) return selection.model;
  const modelName =
    entry.models.find((candidate) => candidate.slug === selection.model)?.name ?? selection.model;
  const chosen = new Set((selection.options ?? []).map((option) => option.id));
  const optionLabels =
    chosen.size === 0
      ? []
      : getProviderOptionDescriptors({
          caps: getProviderModelCapabilities(entry.models, selection.model, entry.driverKind),
          selections: selection.options,
        })
          .filter((descriptor) => chosen.has(descriptor.id) && descriptor.type === "select")
          .flatMap((descriptor) => {
            const label = getProviderOptionCurrentLabel(descriptor, selection);
            return label === undefined ? [] : [label];
          });
  return [entry.displayName, modelName, ...optionLabels].join(" · ");
}
