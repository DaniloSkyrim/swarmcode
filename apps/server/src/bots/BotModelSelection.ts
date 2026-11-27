import type {
  BotRecord,
  ModelSelection,
  Project,
  ServerProvider,
  ServerSettings,
} from "@t3tools/contracts";
import { resolveProjectSettings } from "@t3tools/shared/projectSettings";

const providerFallbackModelSelection = (
  providers: ReadonlyArray<ServerProvider>,
): ModelSelection | null => {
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
};

/** Resolves the effective "Workspace default" for a bot: bot, project, environment, then provider. */
export const resolveBotDefaultModelSelection = (input: {
  readonly bot: BotRecord;
  readonly project: Project | null;
  readonly settings: ServerSettings;
  readonly providers: ReadonlyArray<ServerProvider>;
}): ModelSelection | null => {
  if (input.bot.preferredModelSelection !== null) return input.bot.preferredModelSelection;
  const configured = resolveProjectSettings(
    input.settings,
    input.project?.id ?? null,
    input.project,
  ).settings.defaultModelSelection;
  return configured ?? providerFallbackModelSelection(input.providers);
};
