import { assert, describe } from "@effect/vitest";

import { createOxlintRuleHarness } from "../test/utils.ts";

const rule = createOxlintRuleHarness("t3code/no-reanimated-with-repeat");

describe("t3code/no-reanimated-with-repeat", () => {
  rule.valid(
    "allows one-shot Reanimated transitions",
    `
      import { withTiming } from "react-native-reanimated";

      export const value = withTiming(1);
    `,
  );

  rule.invalid(
    "reports named withRepeat import from react-native-reanimated",
    `
      import { withRepeat, withTiming } from "react-native-reanimated";

      export const value = withRepeat(withTiming(1), -1);
    `,
    (output) => {
      assert.match(output, /Do not use Reanimated `withRepeat`/);
    },
  );

  rule.invalid(
    "reports namespace Reanimated.withRepeat access",
    `
      import * as Reanimated from "react-native-reanimated";

      export const value = Reanimated.withRepeat(Reanimated.withTiming(1), -1);
    `,
    (output) => {
      assert.match(output, /Do not use Reanimated `withRepeat`/);
    },
  );

  rule.invalid(
    "reports computed member access and destructuring from Reanimated namespace",
    `
      import * as Reanimated from "react-native-reanimated";

      const { withRepeat: loop } = Reanimated;
      export const value = Reanimated["withRepeat"](Reanimated.withTiming(1), -1) || loop;
    `,
    (output) => {
      assert.match(output, /Do not use Reanimated `withRepeat`/);
    },
  );

  rule.invalid(
    "reports re-export of withRepeat from react-native-reanimated",
    `
      export { withRepeat } from "react-native-reanimated";
    `,
    (output) => {
      assert.match(output, /Do not use Reanimated `withRepeat`/);
    },
  );

  rule.invalid(
    "reports aliased named import and export-all re-export from react-native-reanimated",
    `
      import { withRepeat as wr } from "react-native-reanimated";
      export * from "react-native-reanimated";

      export const value = wr;
    `,
    (output) => {
      assert.match(output, /Do not use Reanimated `withRepeat`/);
    },
  );

  rule.valid(
    "allows type-only withRepeat import from react-native-reanimated",
    `
      import type { withRepeat } from "react-native-reanimated";

      export type Repeat = typeof withRepeat;
    `,
  );

  rule.invalid(
    "reports withRepeat accessed through an aliased Reanimated namespace variable",
    `
      import * as Reanimated from "react-native-reanimated";

      const R = Reanimated;
      export const value = R.withRepeat(R.withTiming(1), -1);
    `,
    (output) => {
      assert.match(output, /Do not use Reanimated `withRepeat`/);
    },
  );
});
