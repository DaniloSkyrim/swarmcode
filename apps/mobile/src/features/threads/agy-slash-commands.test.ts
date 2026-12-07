import { describe, expect, it } from "vite-plus/test";

import { m } from "../../i18n/messages";
import {
  activeSwarmStrategyForDraft,
  agySlashCommandItems,
  applySwarmStrategyToDraft,
  isSwarmStrategyPickerVisible,
} from "./agy-slash-commands";

describe("agy-slash-commands (mobile)", () => {
  it("lists /swarm, /teamwork, and /boost and filters by query", () => {
    const all = agySlashCommandItems({
      query: "",
      providerSlashCommands: [{ name: "swarm", description: "Native swarm" }],
      resolve: m,
    });
    const labels = all.map((item) => item.label);
    expect(labels).toContain("/swarm");
    expect(labels).toContain("/teamwork");
    expect(labels).toContain("/boost");

    const filtered = agySlashCommandItems({
      query: "team",
      providerSlashCommands: [],
      resolve: m,
    });
    expect(filtered.map((item) => item.label)).toEqual(["/teamwork"]);
  });

  it("shows the Swarm v2 strategy picker for board commands and never for /swarm board", () => {
    expect(isSwarmStrategyPickerVisible("/swarm build auth")).toBe(true);
    expect(isSwarmStrategyPickerVisible("/teamwork ship m4")).toBe(true);
    expect(isSwarmStrategyPickerVisible("/boost fix tests")).toBe(true);
    expect(isSwarmStrategyPickerVisible("/plan /swarm refactor")).toBe(true);

    expect(isSwarmStrategyPickerVisible("/swarm board")).toBe(false);
    expect(isSwarmStrategyPickerVisible("  /swarm   board  ")).toBe(false);
    expect(isSwarmStrategyPickerVisible("plain message")).toBe(false);
    expect(isSwarmStrategyPickerVisible("/plan draft spec")).toBe(false);
  });

  it("extracts and applies --strategy=<mode> cleanly without touching /swarm board", () => {
    expect(activeSwarmStrategyForDraft("/swarm --strategy=staged_pipeline build it")).toBe(
      "staged_pipeline",
    );
    expect(activeSwarmStrategyForDraft("/swarm board")).toBeNull();
    expect(activeSwarmStrategyForDraft("/swarm --strategy=unknown build it")).toBeNull();

    const applied = applySwarmStrategyToDraft("/swarm build mobile ui", "fanout_fanin");
    expect(applied).toBe("/swarm --strategy=fanout_fanin build mobile ui");

    const replaced = applySwarmStrategyToDraft(applied, "adversarial");
    expect(replaced).toBe("/swarm --strategy=adversarial build mobile ui");

    const cleared = applySwarmStrategyToDraft(replaced, null);
    expect(cleared).toBe("/swarm build mobile ui");

    expect(applySwarmStrategyToDraft("/swarm board", "staged_pipeline")).toBe("/swarm board");
  });
});
