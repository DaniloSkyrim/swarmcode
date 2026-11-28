import {
  type BotRecord,
  BotId,
  DEFAULT_SERVER_SETTINGS,
  type ModelSelection,
  type Project,
  ProviderInstanceId,
  type ServerProvider,
} from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import { resolveBotDefaultModelSelection } from "./BotModelSelection.ts";

const selection = (instanceId: string, model: string): ModelSelection => ({
  instanceId: ProviderInstanceId.make(instanceId),
  model,
});

const bot = (preferredModelSelection: ModelSelection | null): BotRecord =>
  ({
    id: BotId.make("bot-1"),
    preferredModelSelection,
  }) as unknown as BotRecord;

const providers = [
  {
    instanceId: ProviderInstanceId.make("fallback"),
    enabled: true,
    status: "ready",
    models: [{ slug: "fallback-model", isDefault: true, isCustom: false }],
  },
] as unknown as ReadonlyArray<ServerProvider>;

const project = (defaultModelSelection: ModelSelection | null) =>
  ({ id: "project-1", defaultModelSelection }) as unknown as Project;

describe("resolveBotDefaultModelSelection", () => {
  const botDefault: ModelSelection = {
    ...selection("codex", "gpt-bots"),
    options: [{ id: "reasoningEffort", value: "high" }],
  };

  it("prefers the bot's own model over the default for all bots", () => {
    expect(
      resolveBotDefaultModelSelection({
        bot: bot(selection("claude", "own")),
        botSettings: { defaultModelSelection: botDefault },
        project: project(selection("codex", "project")),
        settings: DEFAULT_SERVER_SETTINGS,
        providers,
      }),
    ).toEqual(selection("claude", "own"));
  });

  it("uses the default for all bots, with its options, before project and environment defaults", () => {
    expect(
      resolveBotDefaultModelSelection({
        bot: bot(null),
        botSettings: { defaultModelSelection: botDefault },
        project: project(selection("codex", "project")),
        settings: { ...DEFAULT_SERVER_SETTINGS, defaultModelSelection: selection("codex", "env") },
        providers,
      }),
    ).toEqual(botDefault);
  });

  it("falls back to project, environment, then provider defaults without a bots default", () => {
    const base = { bot: bot(null), botSettings: { defaultModelSelection: null }, providers };
    expect(
      resolveBotDefaultModelSelection({
        ...base,
        project: project(selection("codex", "project")),
        settings: { ...DEFAULT_SERVER_SETTINGS, defaultModelSelection: selection("codex", "env") },
      }),
    ).toEqual(selection("codex", "project"));
    expect(
      resolveBotDefaultModelSelection({
        ...base,
        project: project(null),
        settings: { ...DEFAULT_SERVER_SETTINGS, defaultModelSelection: selection("codex", "env") },
      }),
    ).toEqual(selection("codex", "env"));
    expect(
      resolveBotDefaultModelSelection({
        ...base,
        botSettings: undefined,
        project: null,
        settings: { ...DEFAULT_SERVER_SETTINGS, defaultModelSelection: null },
      }),
    ).toEqual(selection("fallback", "fallback-model"));
  });
});
