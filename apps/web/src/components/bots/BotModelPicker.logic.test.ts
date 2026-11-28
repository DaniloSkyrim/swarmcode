import { type ModelSelection, ProviderInstanceId, type ServerProvider } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import type { ProviderInstanceEntry } from "../../providerInstances";
import {
  describeBotModelSelection,
  providerFallbackModelSelection,
  resolveBotInheritedModelSelection,
} from "./BotModelPicker.logic";

const codex = ProviderInstanceId.make("codex");
const selection = (model: string, options?: ModelSelection["options"]): ModelSelection => ({
  instanceId: codex,
  model,
  ...(options === undefined ? {} : { options }),
});

const providers = [
  {
    instanceId: ProviderInstanceId.make("off"),
    enabled: false,
    status: "ready",
    models: [{ slug: "off-model", isDefault: true, isCustom: false }],
  },
  {
    instanceId: codex,
    enabled: true,
    status: "ready",
    models: [
      { slug: "custom", isDefault: false, isCustom: true },
      { slug: "gpt-default", isDefault: true, isCustom: false },
    ],
  },
] as unknown as ReadonlyArray<ServerProvider>;

describe("resolveBotInheritedModelSelection", () => {
  it("prefers the bots default, then the environment default, then the first ready provider", () => {
    const botsDefault = selection("gpt-bots", [{ id: "reasoningEffort", value: "high" }]);
    expect(
      resolveBotInheritedModelSelection({
        botsDefault,
        environmentDefault: selection("gpt-env"),
        providers,
      }),
    ).toEqual(botsDefault);
    expect(
      resolveBotInheritedModelSelection({
        botsDefault: null,
        environmentDefault: selection("gpt-env"),
        providers,
      }),
    ).toEqual(selection("gpt-env"));
    expect(
      resolveBotInheritedModelSelection({ botsDefault: null, environmentDefault: null, providers }),
    ).toEqual(selection("gpt-default"));
    expect(providerFallbackModelSelection([])).toBeNull();
  });
});

describe("describeBotModelSelection", () => {
  const entries = [
    {
      instanceId: codex,
      driverKind: "codex",
      displayName: "Codex",
      models: [
        {
          slug: "gpt-default",
          name: "GPT Default",
          isCustom: false,
          capabilities: {
            optionDescriptors: [
              {
                id: "reasoningEffort",
                label: "Reasoning",
                type: "select",
                options: [
                  { id: "medium", label: "Medium", isDefault: true },
                  { id: "high", label: "High" },
                ],
              },
            ],
          },
        },
      ],
    },
  ] as unknown as ReadonlyArray<ProviderInstanceEntry>;

  it("names the provider, model, and chosen effort", () => {
    expect(describeBotModelSelection(selection("gpt-default"), entries)).toBe(
      "Codex · GPT Default",
    );
    expect(
      describeBotModelSelection(
        selection("gpt-default", [{ id: "reasoningEffort", value: "high" }]),
        entries,
      ),
    ).toBe("Codex · GPT Default · High");
    expect(describeBotModelSelection(null, entries)).toBeNull();
  });
});
