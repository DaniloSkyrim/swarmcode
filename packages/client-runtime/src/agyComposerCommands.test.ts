import { describe, expect, it } from "vite-plus/test";

import {
  agyCommandsMayStack,
  agyHelpCommandNames,
  agyInteractionModeForText,
  agyKeepsProviderCommand,
  agyMenuCommands,
  agyNativeCommandNames,
  agyUiCommandRunsOnSelect,
  applySwarmBudgetPresetToComposerText,
  applySwarmRoleModelsToComposerText,
  applySwarmStrategyToComposerText,
  extractSwarmBudgetPresetFromComposerText,
  extractSwarmRoleModelsFromComposerText,
  extractSwarmStrategyFromComposerText,
  isSwarmBoardComposerText,
  isSwarmBoardUiComposerText,
  parseAgyUiCommand,
} from "./agyComposerCommands.ts";

const allUi = new Set(["diff", "rename", "swarm board", "usage", "help", "new"]);
const noNative = agyNativeCommandNames([]);
const names = (input: Parameters<typeof agyMenuCommands>[0]) =>
  agyMenuCommands(input).map((command) => command.name);

describe("agyMenuCommands", () => {
  it("offers prompt and available UI commands at the start of an empty prompt", () => {
    const result = names({ textBeforeTrigger: "", nativeNames: noNative, uiAvailable: allUi });
    expect(result).toContain("plan");
    expect(result).toContain("swarm");
    expect(result).toContain("diff");
    expect(result).not.toContain("rewind");
  });

  it("hides a command the provider already advertises", () => {
    const native = agyNativeCommandNames([{ name: "Plan" }, { name: "goal" }]);
    const result = names({ textBeforeTrigger: "", nativeNames: native, uiAvailable: allUi });
    expect(result).not.toContain("plan");
    expect(result).not.toContain("goal");
    expect(result).toContain("boost");
  });

  it("keeps the board commands when the provider advertises its own", () => {
    const native = agyNativeCommandNames([{ name: "swarm" }, { name: "Boost" }, { name: "plan" }]);
    const result = names({ textBeforeTrigger: "", nativeNames: native, uiAvailable: allUi });
    expect(result).toContain("swarm");
    expect(result).toContain("swarm board");
    expect(result).toContain("boost");
    expect(result).not.toContain("plan");
    expect(agyKeepsProviderCommand({ name: "swarm" })).toBe(false);
    expect(agyKeepsProviderCommand({ name: "plan" })).toBe(true);
  });

  it("stacks prompt commands after earlier ones and drops the ones already used", () => {
    const result = names({
      textBeforeTrigger: "/plan ",
      nativeNames: noNative,
      uiAvailable: allUi,
    });
    expect(result).toContain("grill-me");
    expect(result).not.toContain("plan");
    expect(result).not.toContain("diff");
  });

  it("offers nothing after ordinary text", () => {
    expect(
      names({ textBeforeTrigger: "fix this /", nativeNames: noNative, uiAvailable: allUi }),
    ).toEqual([]);
    expect(agyCommandsMayStack("/model ")).toBe(false);
  });

  it("resolves descriptions through the given resolver", () => {
    const [first] = agyMenuCommands({
      textBeforeTrigger: "",
      nativeNames: noNative,
      uiAvailable: new Set(),
    });
    expect(first?.name).toBe("plan");
    expect(first?.description).toContain("implementation plan");
  });
});

describe("agyInteractionModeForText", () => {
  it("uses plan mode when /plan leads, alone or stacked", () => {
    expect(agyInteractionModeForText("/plan build it")).toBe("plan");
    expect(agyInteractionModeForText("/grill-me /plan build it")).toBe("plan");
    expect(agyInteractionModeForText("/plan")).toBe("plan");
  });

  it("keeps default mode for everything else", () => {
    expect(agyInteractionModeForText("build it")).toBe("default");
    expect(agyInteractionModeForText("/grill-me build it")).toBe("default");
    expect(agyInteractionModeForText("please /plan this")).toBe("default");
  });
});

describe("parseAgyUiCommand", () => {
  it("parses a bare UI command and the swarm board", () => {
    expect(parseAgyUiCommand("/diff", noNative, allUi)).toEqual({ name: "diff", argument: "" });
    expect(parseAgyUiCommand("/swarm board", noNative, allUi)).toEqual({
      name: "swarm board",
      argument: "",
    });
  });

  it("requires a name for /rename and rejects arguments on the others", () => {
    expect(parseAgyUiCommand("/rename New title", noNative, allUi)).toEqual({
      name: "rename",
      argument: "New title",
    });
    expect(parseAgyUiCommand("/rename", noNative, allUi)).toBeNull();
    expect(parseAgyUiCommand("/diff now", noNative, allUi)).toBeNull();
  });

  it("ignores unavailable, native-owned, prompt, and plain text", () => {
    expect(parseAgyUiCommand("/fork", noNative, allUi)).toBeNull();
    expect(parseAgyUiCommand("/diff", agyNativeCommandNames([{ name: "diff" }]), allUi)).toBeNull();
    expect(parseAgyUiCommand("/swarm build x", noNative, allUi)).toBeNull();
    expect(parseAgyUiCommand("diff", noNative, allUi)).toBeNull();
  });
});

describe("helpers", () => {
  it("runs UI commands on select except /rename", () => {
    expect(agyUiCommandRunsOnSelect("diff")).toBe(true);
    expect(agyUiCommandRunsOnSelect("rename")).toBe(false);
    expect(agyUiCommandRunsOnSelect("plan")).toBe(false);
  });

  it("lists slash names for /help", () => {
    expect(agyHelpCommandNames(noNative, new Set(["diff"]))).toContain("/diff");
  });
});

describe("Swarm v2 composer strategy helpers", () => {
  it("detects board composer commands without matching /swarm board", () => {
    expect(isSwarmBoardComposerText("/swarm")).toBe(true);
    expect(isSwarmBoardComposerText("/swarm build auth")).toBe(true);
    expect(isSwarmBoardComposerText("/teamwork --strategy=staged_pipeline ship m4")).toBe(true);
    expect(isSwarmBoardComposerText("/boost harden parser")).toBe(true);
    expect(isSwarmBoardComposerText("/plan /swarm build auth")).toBe(true);

    expect(isSwarmBoardComposerText("/swarm board")).toBe(false);
    expect(isSwarmBoardComposerText("  /swarm   board  ")).toBe(false);
    expect(isSwarmBoardComposerText("/plan /swarm board")).toBe(false);
    expect(isSwarmBoardComposerText("/plan /grill-me /swarm board")).toBe(false);
    expect(isSwarmBoardComposerText("/plan build auth")).toBe(false);
    expect(isSwarmBoardComposerText("build a /swarm feature")).toBe(false);
    expect(isSwarmBoardComposerText("")).toBe(false);

    expect(isSwarmBoardUiComposerText("/swarm board")).toBe(true);
    expect(isSwarmBoardUiComposerText("  /swarm   board  ")).toBe(true);
    expect(isSwarmBoardUiComposerText("/plan /swarm board")).toBe(true);
    expect(isSwarmBoardUiComposerText("/plan /grill-me /swarm board")).toBe(true);
    expect(isSwarmBoardUiComposerText("/plan /swarm board game")).toBe(false);
    expect(isSwarmBoardUiComposerText("/swarm build auth")).toBe(false);
  });

  it("extracts active strategy mode only from board command prompts", () => {
    expect(
      extractSwarmStrategyFromComposerText("/swarm --strategy=staged_pipeline build auth"),
    ).toBe("staged_pipeline");
    expect(extractSwarmStrategyFromComposerText("/teamwork --strategy=fanout_fanin")).toBe(
      "fanout_fanin",
    );
    expect(extractSwarmStrategyFromComposerText("/plan /boost --strategy=adversarial audit")).toBe(
      "adversarial",
    );
    expect(
      extractSwarmStrategyFromComposerText("/swarm --strategy=coordinator_specialists go"),
    ).toBe("coordinator_specialists");

    expect(extractSwarmStrategyFromComposerText("/swarm build auth")).toBeNull();
    expect(extractSwarmStrategyFromComposerText("/swarm --strategy=unknown build auth")).toBeNull();
    expect(extractSwarmStrategyFromComposerText("/swarm board")).toBeNull();
    expect(
      extractSwarmStrategyFromComposerText("/plan --strategy=staged_pipeline build auth"),
    ).toBeNull();
    expect(
      extractSwarmStrategyFromComposerText("--strategy=staged_pipeline build auth"),
    ).toBeNull();
  });

  it("inserts, switches, and strips --strategy=<mode> cleanly while leaving /swarm board untouched", () => {
    // Never interferes with `/swarm board`, standalone or stacked after prompt commands.
    expect(applySwarmStrategyToComposerText("/swarm board", "staged_pipeline")).toBe(
      "/swarm board",
    );
    expect(applySwarmStrategyToComposerText("  /swarm board  ", "adversarial")).toBe(
      "  /swarm board  ",
    );
    expect(applySwarmStrategyToComposerText("/swarm board", null)).toBe("/swarm board");
    expect(applySwarmStrategyToComposerText("/plan /swarm board", "adversarial")).toBe(
      "/plan /swarm board",
    );
    expect(
      applySwarmStrategyToComposerText("/plan /grill-me /swarm board", "staged_pipeline"),
    ).toBe("/plan /grill-me /swarm board");

    // Empty and plain-text prompts prepend the default board command.
    expect(applySwarmStrategyToComposerText("", "staged_pipeline")).toBe(
      "/swarm --strategy=staged_pipeline ",
    );
    expect(applySwarmStrategyToComposerText("", null)).toBe("");
    expect(applySwarmStrategyToComposerText("Build auth", "fanout_fanin")).toBe(
      "/swarm --strategy=fanout_fanin Build auth",
    );
    expect(applySwarmStrategyToComposerText("Audit auth", "adversarial", "boost")).toBe(
      "/boost --strategy=adversarial Audit auth",
    );
    expect(applySwarmStrategyToComposerText("/plan Build auth", "staged_pipeline")).toBe(
      "/plan /swarm --strategy=staged_pipeline Build auth",
    );
    expect(applySwarmStrategyToComposerText("/plan Build auth", null)).toBe("/plan Build auth");

    // Inserting, switching, and stripping on existing board commands.
    expect(applySwarmStrategyToComposerText("/swarm", "staged_pipeline")).toBe(
      "/swarm --strategy=staged_pipeline ",
    );
    expect(applySwarmStrategyToComposerText("/swarm Build auth", "staged_pipeline")).toBe(
      "/swarm --strategy=staged_pipeline Build auth",
    );
    expect(
      applySwarmStrategyToComposerText(
        "/swarm --strategy=staged_pipeline Build auth",
        "adversarial",
      ),
    ).toBe("/swarm --strategy=adversarial Build auth");
    expect(
      applySwarmStrategyToComposerText("/swarm --strategy=staged_pipeline Build auth", null),
    ).toBe("/swarm Build auth");
    expect(applySwarmStrategyToComposerText("/teamwork --strategy=fanout_fanin", null)).toBe(
      "/teamwork ",
    );

    // Preserves multi-line task formatting on switch and strip.
    expect(
      applySwarmStrategyToComposerText(
        "/plan /teamwork --strategy=fanout_fanin\nLine 1\nLine 2",
        "staged_pipeline",
      ),
    ).toBe("/plan /teamwork --strategy=staged_pipeline\nLine 1\nLine 2");
    expect(
      applySwarmStrategyToComposerText(
        "/plan /teamwork --strategy=fanout_fanin\nLine 1\nLine 2",
        null,
      ),
    ).toBe("/plan /teamwork\nLine 1\nLine 2");
  });

  it("round-trips --budget=<light|standard|deep> and repeatable --role-model=<role>=<model> directives", () => {
    // Stacked `/plan /swarm board` is never mutated and yields empty/null extractions.
    expect(applySwarmBudgetPresetToComposerText("/plan /swarm board", "light")).toBe(
      "/plan /swarm board",
    );
    expect(
      applySwarmRoleModelsToComposerText("/plan /grill-me /swarm board", {
        architect: "claude-opus-4-6",
      }),
    ).toBe("/plan /grill-me /swarm board");
    expect(extractSwarmBudgetPresetFromComposerText("/plan /swarm board")).toBeNull();
    expect(extractSwarmRoleModelsFromComposerText("/plan /swarm board")).toEqual({});

    // Compose strategy + budget + multiple role models while preserving stacked commands & multiline task.
    let text = "/plan /teamwork\nBuild billing\nAdd tests";
    text = applySwarmStrategyToComposerText(text, "staged_pipeline");
    expect(text).toBe("/plan /teamwork --strategy=staged_pipeline\nBuild billing\nAdd tests");

    text = applySwarmBudgetPresetToComposerText(text, "light");
    expect(text).toBe(
      "/plan /teamwork --strategy=staged_pipeline --budget=light\nBuild billing\nAdd tests",
    );
    expect(extractSwarmBudgetPresetFromComposerText(text)).toBe("light");
    expect(extractSwarmStrategyFromComposerText(text)).toBe("staged_pipeline");

    text = applySwarmRoleModelsToComposerText(text, {
      architect: "anthropic/claude-opus-4-6:high",
      "critic ": "openai/o3 bad!chars",
      empty: "   ",
    });
    expect(text).toBe(
      "/plan /teamwork --strategy=staged_pipeline --budget=light --role-model=architect=anthropic/claude-opus-4-6:high --role-model=critic=openai/o3badchars\nBuild billing\nAdd tests",
    );
    expect(extractSwarmRoleModelsFromComposerText(text)).toEqual({
      architect: "anthropic/claude-opus-4-6:high",
      critic: "openai/o3badchars",
    });

    // Update budget, switch strategy, strip budget, and strip role models cleanly.
    text = applySwarmBudgetPresetToComposerText(text, "deep");
    expect(extractSwarmBudgetPresetFromComposerText(text)).toBe("deep");
    expect(text).toContain("--budget=deep");

    text = applySwarmStrategyToComposerText(text, "adversarial");
    expect(extractSwarmStrategyFromComposerText(text)).toBe("adversarial");
    expect(extractSwarmBudgetPresetFromComposerText(text)).toBe("deep");
    expect(extractSwarmRoleModelsFromComposerText(text)).toEqual({
      architect: "anthropic/claude-opus-4-6:high",
      critic: "openai/o3badchars",
    });

    text = applySwarmBudgetPresetToComposerText(text, null);
    expect(extractSwarmBudgetPresetFromComposerText(text)).toBeNull();
    expect(text).not.toContain("--budget=");

    text = applySwarmRoleModelsToComposerText(text, {});
    expect(extractSwarmRoleModelsFromComposerText(text)).toEqual({});
    expect(text).toBe("/plan /teamwork --strategy=adversarial\nBuild billing\nAdd tests");

    // Extracts directives regardless of order.
    const reordered =
      "/swarm --role-model=builder=gpt-5.4 --budget=standard --strategy=fanout_fanin Ship";
    expect(extractSwarmStrategyFromComposerText(reordered)).toBe("fanout_fanin");
    expect(extractSwarmBudgetPresetFromComposerText(reordered)).toBe("standard");
    expect(extractSwarmRoleModelsFromComposerText(reordered)).toEqual({ builder: "gpt-5.4" });

    // Strips leading "@" from role names when extracting or serializing role-model directives.
    expect(
      extractSwarmRoleModelsFromComposerText(
        "/swarm --role-model=@backend=codex/gpt-5.4 --role-model=@@critic=claude/opus Ship",
      ),
    ).toEqual({
      backend: "codex/gpt-5.4",
      critic: "claude/opus",
    });
    expect(
      applySwarmRoleModelsToComposerText("/swarm Ship", {
        "@backend": "codex/gpt-5.4",
      }),
    ).toBe("/swarm --role-model=backend=codex/gpt-5.4 Ship");

    // Ignores directives on non-board prompts.
    expect(extractSwarmBudgetPresetFromComposerText("/plan --budget=deep Build auth")).toBeNull();
    expect(extractSwarmRoleModelsFromComposerText("plain text --role-model=a=b")).toEqual({});
  });
});
