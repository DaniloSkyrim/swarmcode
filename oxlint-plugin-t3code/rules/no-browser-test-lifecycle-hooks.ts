import { defineRule } from "@oxlint/plugins";

const LIFECYCLE_HOOKS = new Set(["beforeEach", "afterEach", "beforeAll", "afterAll"]);

export default defineRule({
  meta: {
    type: "problem",
    docs: {
      description:
        "Disallow shared lifecycle hooks in web browser tests; keep each test self-contained with `await using screen = await render(...)`.",
    },
  },
  create(context) {
    return {
      CallExpression(node) {
        if (node.callee.type === "Identifier" && LIFECYCLE_HOOKS.has(node.callee.name)) {
          context.report({
            node: node.callee,
            message: `Do not use \`${node.callee.name}\` in browser tests. Keep each test self-contained with \`await using screen = await render(...)\` so cleanup is deterministic.`,
          });
        }
      },
    };
  },
});
