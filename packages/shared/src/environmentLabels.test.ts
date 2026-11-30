import { describe, expect, it } from "vite-plus/test";

import { distinctEnvironmentLabels } from "./environmentLabels.ts";

describe("distinctEnvironmentLabels", () => {
  it("adds the host and port only where environments share a name", () => {
    expect(
      distinctEnvironmentLabels([
        { label: "ROG", displayUrl: "http://100.104.83.65:3773" },
        { label: "ROG", displayUrl: "http://100.104.83.65:3774" },
        { label: "Studio", displayUrl: "http://studio.local:3773" },
        { label: "Studio", displayUrl: "dev@studio.local" },
        { label: "MacBook", displayUrl: null },
      ]),
    ).toEqual([
      "ROG · 100.104.83.65:3773",
      "ROG · 100.104.83.65:3774",
      "Studio · studio.local:3773",
      "Studio · dev@studio.local",
      "MacBook",
    ]);
  });
});
