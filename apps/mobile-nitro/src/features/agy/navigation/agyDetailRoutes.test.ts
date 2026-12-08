import { describe, expect, it } from "@effect/vitest";
import { BotId, EnvironmentId } from "@t3tools/contracts";

import {
  AGY_ROUTE_PRESENTATIONS,
  buildSpaceSwarmDraftPrompt,
  resolveBotEditorDoneAction,
  resolveSelectedBotKey,
} from "./agyDetailRoutes.ts";

describe("agyDetailRoutes", () => {
  it("registers formSheet presentations for Agy modal/sheet screens", () => {
    expect(AGY_ROUTE_PRESENTATIONS.NitroBotEditor?.presentation).toBe("formSheet");
    expect(AGY_ROUTE_PRESENTATIONS.NitroSwarmSheet?.presentation).toBe("formSheet");
    expect(AGY_ROUTE_PRESENTATIONS.NitroEscalateToSwarm?.presentation).toBe("formSheet");
    expect(AGY_ROUTE_PRESENTATIONS.NitroConsolidationReview?.presentation).toBe("formSheet");
    expect(AGY_ROUTE_PRESENTATIONS.NitroBotDetail).toBeUndefined();
    expect(AGY_ROUTE_PRESENTATIONS.NitroNeedsYou).toBeUndefined();
    expect(AGY_ROUTE_PRESENTATIONS.NitroSpaces).toBeUndefined();
  });

  it("resolves the selected bot roster key only for NitroBotDetail split selections", () => {
    expect(resolveSelectedBotKey(null)).toBeNull();
    expect(
      resolveSelectedBotKey({ name: "NitroNeedsYou", params: { environmentId: "env-1" } }),
    ).toBeNull();
    expect(
      resolveSelectedBotKey({
        name: "NitroBotDetail",
        params: {
          environmentId: EnvironmentId.make("env-1"),
          botId: BotId.make("bot-7"),
        },
      }),
    ).toBe("env-1:bot-7");
  });

  it("chooses the right navigation action after NitroBotHatchEditorScreen completes", () => {
    expect(resolveBotEditorDoneAction({ deleted: true, hadEditingBot: true })).toBe("pop-to-root");
    expect(resolveBotEditorDoneAction({ hadEditingBot: false })).toBe("open-detail");
    expect(resolveBotEditorDoneAction({ hadEditingBot: true })).toBe("go-back");
  });

  it("builds a /swarm prefill prompt for Spaces without a lead bot", () => {
    expect(buildSpaceSwarmDraftPrompt("Release Crew")).toBe(
      '/swarm Coordinate work for space "Release Crew" ',
    );
    expect(buildSpaceSwarmDraftPrompt("Release Crew", ["bot-1", "bot-2"])).toBe(
      '/swarm Coordinate work for space "Release Crew" (bot-1, bot-2) ',
    );
    expect(buildSpaceSwarmDraftPrompt("   ")).toBe("/swarm Coordinate work for this space ");
  });
});
