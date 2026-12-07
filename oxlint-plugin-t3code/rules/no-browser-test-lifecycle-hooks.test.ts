import { assert, describe } from "@effect/vitest";

import { createOxlintRuleHarness } from "../test/utils.ts";

const rule = createOxlintRuleHarness("t3code/no-browser-test-lifecycle-hooks", {
  filename: "Widget.browser.test.tsx",
});

describe("t3code/no-browser-test-lifecycle-hooks", () => {
  rule.valid(
    "allows self-contained browser tests",
    `
      it("renders widget", async () => {
        await using screen = await render(<div />);
        expect(screen).toBeDefined();
      });
    `,
  );

  for (const hook of ["beforeEach", "afterEach", "beforeAll", "afterAll"] as const) {
    rule.invalid(
      `reports ${hook} in browser tests`,
      `
        ${hook}(() => {});
      `,
      (output) => {
        assert.match(output, /Keep each test self-contained/);
      },
    );
  }
});
