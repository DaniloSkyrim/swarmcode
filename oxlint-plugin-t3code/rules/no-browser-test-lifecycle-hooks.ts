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
    const nonTestBindings = new Set<string>();

    const reportHook = (node: ESTree.Node, hookName: string) => {
      context.report({
        node,
        message: `Do not use \`${hookName}\` in browser tests. Keep each test self-contained with \`await using screen = await render(...)\` so cleanup is deterministic.`,
      });
    };

    return {
      ImportDeclaration(node) {
        if (node.importKind === "type") return;
        const source = node.source.value;
        if (typeof source !== "string") return;
        if (!TEST_MODULES.has(source)) {
          for (const specifier of node.specifiers) {
            if (specifier.type === "ImportSpecifier" && specifier.importKind === "type") continue;
            if (LIFECYCLE_HOOKS.has(specifier.local.name)) {
              nonTestBindings.add(specifier.local.name);
            }
          }
          return;
        }
        for (const specifier of node.specifiers) {
          if (specifier.type === "ImportNamespaceSpecifier") {
            testNamespaces.add(specifier.local.name);
            continue;
          }
          if (specifier.type !== "ImportSpecifier" || specifier.importKind === "type") continue;
          const imported =
            specifier.imported.type === "Identifier"
              ? specifier.imported.name
              : specifier.imported.value;
          if (LIFECYCLE_HOOKS.has(imported)) {
            aliasedHooks.set(specifier.local.name, imported);
            nonTestBindings.delete(specifier.local.name);
          }
        }
      },
      FunctionDeclaration(node) {
        if (node.id && LIFECYCLE_HOOKS.has(node.id.name)) {
          nonTestBindings.add(node.id.name);
        }
      },
      VariableDeclarator(node) {
        if (node.id.type === "Identifier" && LIFECYCLE_HOOKS.has(node.id.name)) {
          nonTestBindings.add(node.id.name);
          return;
        }
        if (node.id.type !== "ObjectPattern" || !node.init) return;
        const init = unwrapExpression(node.init);
        if (
          Option.isNone(init) ||
          init.value.type !== "Identifier" ||
          !testNamespaces.has(init.value.name)
        ) {
          return;
        }
        for (const prop of node.id.properties) {
          if (prop.type !== "Property" || prop.value.type !== "Identifier") continue;
          const key = getPropertyName(prop.key);
          if (Option.isSome(key) && LIFECYCLE_HOOKS.has(key.value)) {
            aliasedHooks.set(prop.value.name, key.value);
            nonTestBindings.delete(prop.value.name);
          }
        }
      },
      CallExpression(node) {
        const callee = unwrapExpression(node.callee);
        if (Option.isNone(callee)) return;

        if (callee.value.type === "Identifier") {
          const hookName =
            aliasedHooks.get(callee.value.name) ??
            (LIFECYCLE_HOOKS.has(callee.value.name) && !nonTestBindings.has(callee.value.name)
              ? callee.value.name
              : undefined);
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
