import type { EnvironmentId, ModelSelection, ServerProvider } from "@t3tools/contracts";
import { createModelSelection, pickModelSelection } from "@t3tools/shared/model";
import { useGT } from "gt-react";

import { ProviderModelPicker } from "~/components/chat/ProviderModelPicker";
import { TraitsPicker } from "~/components/chat/TraitsPicker";
import { SETTINGS_PICKER_TRIGGER_CLASSNAME } from "~/components/settings/settingsLayout";
import { Badge } from "~/components/ui/badge";
import { Button } from "~/components/ui/button";
import { usePrimarySettings } from "~/hooks/useSettings";
import { getCustomModelOptionsByInstance } from "~/modelSelection";
import { providerInstanceEntriesFor } from "~/providerInstances";
import { useEnvironmentProviders } from "~/state/environments";

const EMPTY_PROVIDERS: readonly ServerProvider[] = [];

export function firstAvailableModelSelection(
  providers: readonly ServerProvider[],
  settings: Parameters<typeof providerInstanceEntriesFor>[1],
): ModelSelection | null {
  const entries = providerInstanceEntriesFor(providers, settings, null);
  const entry = entries.find((candidate) => candidate.enabled && candidate.models.length > 0);
  const model = entry?.models.find((candidate) => candidate.isDefault) ?? entry?.models[0];
  return entry && model ? { instanceId: entry.instanceId, model: model.slug } : null;
}

export interface AgyModelSelectionPickerProps {
  readonly environmentId: EnvironmentId | null;
  readonly value: ModelSelection | null;
  readonly onChange: (value: ModelSelection | null) => void;
  readonly allowClear?: boolean | undefined;
  readonly emptyLabel?: string | undefined;
  readonly disabled?: boolean | undefined;
}

export function AgyModelSelectionPicker({
  environmentId,
  value,
  onChange,
  allowClear = false,
  emptyLabel,
  disabled = false,
}: AgyModelSelectionPickerProps) {
  const gt = useGT();
  const settings = usePrimarySettings();
  const providersByEnv = useEnvironmentProviders();
  const providers =
    environmentId === null
      ? EMPTY_PROVIDERS
      : (providersByEnv.get(environmentId) ?? EMPTY_PROVIDERS);
  const entries = providerInstanceEntriesFor(providers, settings, null);

  const fallbackSelection = firstAvailableModelSelection(providers, settings);
  const shown = value ?? fallbackSelection;

  if (shown === null) {
    return (
      <span className="text-xs text-muted-foreground">
        {emptyLabel ?? gt`No providers available on this environment`}
      </span>
    );
  }

  const modelOptionsByInstance = getCustomModelOptionsByInstance(
    settings,
    providers,
    shown.instanceId,
    shown.model,
  );
  const activeEntry = entries.find((entry) => entry.instanceId === shown.instanceId);

  return (
    <div className="flex min-w-0 flex-wrap items-center gap-1.5">
      <ProviderModelPicker
        environmentId={environmentId}
        activeInstanceId={shown.instanceId}
        model={shown.model}
        activeModelOptions={shown.options ?? []}
        lockedProvider={null}
        instanceEntries={entries}
        modelOptionsByInstance={modelOptionsByInstance}
        triggerClassName={SETTINGS_PICKER_TRIGGER_CLASSNAME}
        disabled={disabled}
        popupAlign="start"
        onInstanceModelChange={(instanceId, model, modelOptions) =>
          onChange(
            modelOptions !== undefined
              ? createModelSelection(instanceId, model, modelOptions)
              : pickModelSelection(value, instanceId, model),
          )
        }
      />
      {activeEntry ? (
        <TraitsPicker
          provider={activeEntry.driverKind}
          instanceId={shown.instanceId}
          models={activeEntry.models}
          model={shown.model}
          modelOptions={shown.options ?? []}
          allowPromptInjectedEffort={false}
          disabled={disabled}
          triggerClassName={SETTINGS_PICKER_TRIGGER_CLASSNAME}
          onModelOptionsChange={(options) =>
            onChange(createModelSelection(shown.instanceId, shown.model, options))
          }
        />
      ) : null}
      {allowClear && value === null ? (
        <Badge size="sm" variant="outline">
          {emptyLabel ?? gt`Server default`}
        </Badge>
      ) : null}
      {allowClear && value !== null ? (
        <Button
          type="button"
          size="xs"
          variant="ghost"
          disabled={disabled}
          onClick={() => onChange(null)}
        >
          {gt`Use default`}
        </Button>
      ) : null}
    </div>
  );
}
