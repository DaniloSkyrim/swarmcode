import { assert, describe } from "@effect/vitest";

import { createOxlintRuleHarness } from "../test/utils.ts";

const rule = createOxlintRuleHarness("t3code/no-inline-style-tag", {
  filename: "Component.tsx",
});

describe("t3code/no-inline-style-tag", () => {
  rule.valid(
    "allows standard JSX elements and Tailwind classes",
    `
      export function Card() {
        return <div className="rounded-md bg-card" />;
      }
    `,
  );

  rule.invalid(
    "reports inline JSX style tags",
    `
      export function Card() {
        return (
          <div>
            <style>{".card { color: red; }"}</style>
          </div>
        );
      }
    `,
    (output) => {
      assert.match(output, /Do not render inline `<style>` elements/);
    },
  );
});
