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

  rule.invalid(
    "reports aliased and namespaced lifecycle hooks from vitest",
    `
      import { beforeEach as setupHook } from "vite-plus/test";
      import * as vitest from "vitest";

      setupHook(() => {});
      vitest.afterEach(() => {});
    `,
    (output) => {
      assert.match(output, /Do not use `beforeEach` in browser tests/);
      assert.match(output, /Do not use `afterEach` in browser tests/);
    },
  );

  rule.invalid(
    "reports destructured lifecycle hooks from a vitest namespace",
    `
      import * as vitest from "vitest";

      const { beforeAll: initAll } = vitest;
      initAll(() => {});
    `,
    (output) => {
      assert.match(output, /Do not use `beforeAll` in browser tests/);
    },
  );

  rule.valid(
    "allows local helper functions or non-vitest imports named beforeEach",
    `
      import { beforeEach } from "./localSetup.ts";

      function afterEach() {}
      beforeEach();
      afterEach();
    `,
  );
});
