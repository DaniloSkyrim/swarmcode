import { defineRule, type ESTree } from "@oxlint/plugins";
import * as Option from "effect/Option";

import { getPropertyName, unwrapExpression } from "../utils.ts";

const LIFECYCLE_HOOKS = new Set(["beforeEach", "afterEach", "beforeAll", "afterAll"]);
const TEST_MODULES = new Set(["vitest", "vite-plus/test", "@effect/vitest"]);

export default defineRule({
  meta: {
    type: "problem",
    docs: {
      description:
        "Disallow shared lifecycle hooks in web browser tests; keep each test self-contained with `await using screen = await render(...)`.",
    },
  },
  create(context) {
    const testNamespaces = new Set<string>();
    const aliasedHooks = new Map<string, string>();

    const reportHook = (node: ESTree.Node, hookName: string) => {
      context.report({
        node,
        message: `Do not use \`${hookName}\` in browser tests. Keep each test self-contained with \`await using screen = await render(...)\` so cleanup is deterministic.`,
      });
    };

    return {
      ImportDeclaration(node) {
        const source = node.source.value;
        if (typeof source !== "string" || !TEST_MODULES.has(source)) return;
        for (const specifier of node.specifiers) {
          if (specifier.type === "ImportNamespaceSpecifier") {
            testNamespaces.add(specifier.local.name);
            continue;
          }
          if (specifier.type !== "ImportSpecifier") continue;
          const imported =
            specifier.imported.type === "Identifier"
              ? specifier.imported.name
              : specifier.imported.value;
          if (LIFECYCLE_HOOKS.has(imported)) {
            aliasedHooks.set(specifier.local.name, imported);
          }
        }
      },
      CallExpression(node) {
        const callee = unwrapExpression(node.callee);
        if (Option.isNone(callee)) return;

        if (callee.value.type === "Identifier") {
          const hookName = LIFECYCLE_HOOKS.has(callee.value.name)
            ? callee.value.name
            : aliasedHooks.get(callee.value.name);
          if (hookName) {
            reportHook(node.callee, hookName);
          }
          return;
        }

        if (callee.value.type === "MemberExpression") {
          const object = unwrapExpression(callee.value.object);
          const property = getPropertyName(callee.value.property);
          if (
            Option.isSome(object) &&
            object.value.type === "Identifier" &&
            testNamespaces.has(object.value.name) &&
            Option.isSome(property) &&
            LIFECYCLE_HOOKS.has(property.value)
          ) {
            reportHook(node.callee, property.value);
          }
        }
      },
    };
  },
});
