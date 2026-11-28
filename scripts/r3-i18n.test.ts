import { assert, describe, it } from "@effect/vitest";

import { mergePreservedUpstreamCatalog, reconcile } from "./r3-i18n.ts";

describe("r3-i18n upstream catalog preservation", () => {
  it("preserves existing upstream keys replaced by R3 overlay strings", () => {
    const existingUpstream = {
      shared: "Shared",
      edf393ff951b533a: "Welcome to T3 Code",
      after: "After",
    };
    const upstreamSource = {
      shared: "Shared",
      after: "After",
      added: "New upstream key",
    };
    const overlaySource = {
      r3Welcome: "Welcome to {app}",
    };

    const merged = mergePreservedUpstreamCatalog(upstreamSource, existingUpstream, overlaySource);
    assert.deepStrictEqual(Object.keys(merged), ["shared", "edf393ff951b533a", "after", "added"]);
    assert.strictEqual(merged.edf393ff951b533a, "Welcome to T3 Code");
    assert.strictEqual(merged.added, "New upstream key");

    const localized = reconcile(
      merged,
      {
        shared: "Geteilt",
        edf393ff951b533a: "Willkommen bei T3 Code",
        after: "Danach",
      },
      {},
      false,
    );
    assert.deepStrictEqual(localized, {
      shared: "Geteilt",
      edf393ff951b533a: "Willkommen bei T3 Code",
      after: "Danach",
      added: "New upstream key",
    });
  });

  it("still drops stale keys from the R3 overlay catalog", () => {
    const overlay = reconcile(
      { active: "Active overlay" },
      { active: "Aktives Overlay", stale: "Veraltet" },
      {},
      false,
    );
    assert.deepStrictEqual(overlay, { active: "Aktives Overlay" });
  });
});
