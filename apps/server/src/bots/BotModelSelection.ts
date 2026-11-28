import type {
  BotGlobalSettings,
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

/**
 * Resolves the model a bot runs on: its own preferred model, the default for all bots,
 * then the project, environment and first ready provider defaults.
 */
export const resolveBotDefaultModelSelection = (input: {
  readonly bot: BotRecord;
  readonly botSettings?: BotGlobalSettings | null | undefined;
  readonly project: Project | null;
  readonly settings: ServerSettings;
  readonly providers: ReadonlyArray<ServerProvider>;
}): ModelSelection | null => {
  if (input.bot.preferredModelSelection !== null) return input.bot.preferredModelSelection;
  const botDefault = input.botSettings?.defaultModelSelection ?? null;
  if (botDefault !== null) return botDefault;
  const configured = resolveProjectSettings(
    input.settings,
    input.project?.id ?? null,
    input.project,
  ).settings.defaultModelSelection;
  return configured ?? providerFallbackModelSelection(input.providers);
};
