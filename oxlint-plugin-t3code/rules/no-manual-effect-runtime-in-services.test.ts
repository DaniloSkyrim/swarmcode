import { assert, describe } from "@effect/vitest";

import { createOxlintRuleHarness } from "../test/utils.ts";

const rule = createOxlintRuleHarness("t3code/no-manual-effect-runtime-in-services", {
  filename: "MyService.ts",
});

describe("t3code/no-manual-effect-runtime-in-services", () => {
  rule.valid(
    "allows Effect composition inside services",
    `
      import * as Effect from "effect/Effect";

      export const run = Effect.fn("MyService.run")(function* () {
        return yield* Effect.succeed("ok");
      });
    `,
  );

  rule.invalid(
    "reports Effect.runPromise inside a service",
    `
      import * as Effect from "effect/Effect";

      export const run = () => Effect.runPromise(Effect.succeed("ok"));
    `,
    (output) => {
      assert.match(output, /Do not use Effect\.runPromise inside server services/);
    },
  );

  rule.invalid(
    "reports ManagedRuntime.make inside a service",
    `
      import * as Layer from "effect/Layer";
      import * as ManagedRuntime from "effect/ManagedRuntime";

      export const runtime = ManagedRuntime.make(Layer.empty);
    `,
    (output) => {
      assert.match(output, /Do not use ManagedRuntime\.make inside server services/);
    },
  );

  rule.invalid(
    "reports aliased namespace Effect.runPromise inside a service",
    `
      import * as Eff from "effect/Effect";

      export const run = () => Eff.runPromise(Eff.succeed("ok"));
    `,
    (output) => {
      assert.match(output, /Do not use Effect\.runPromise inside server services/);
    },
  );

  rule.invalid(
    "reports direct named runPromise and aliased ManagedRuntime.make imports",
    `
      import { runPromise as exec } from "effect/Effect";
      import { make as makeRuntime } from "effect/ManagedRuntime";
      import * as Layer from "effect/Layer";

      export const run = () => exec(makeRuntime(Layer.empty) as never);
    `,
    (output) => {
      assert.match(output, /Do not use Effect\.runPromise inside server services/);
      assert.match(output, /Do not use ManagedRuntime\.make inside server services/);
    },
  );
});

const testFileRule = createOxlintRuleHarness("t3code/no-manual-effect-runtime-in-services", {
  filename: "MyService.test.ts",
});

testFileRule.valid(
  "defers test files to no-manual-effect-runtime-in-tests",
  `
    import * as Effect from "effect/Effect";

    export const run = () => Effect.runPromise(Effect.void);
  `,
);
