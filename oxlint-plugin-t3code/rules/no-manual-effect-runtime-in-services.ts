import { defineRule } from "@oxlint/plugins";
import * as Option from "effect/Option";

import { getPropertyName, unwrapExpression } from "../utils.ts";

const TEST_FILE_PATTERN = /\.(?:test|spec|testkit)\.[cm]?[jt]sx?$/u;
const EFFECT_RUNTIME_METHODS = new Set([
  "runCallback",
  "runFork",
  "runPromise",
  "runPromiseExit",
  "runSync",
  "runSyncExit",
]);

const manualRunnerName = (
  callee: unknown,
  effectNamespaces: ReadonlySet<string>,
  managedRuntimeNamespaces: ReadonlySet<string>,
  namedRunners: ReadonlyMap<string, string>,
): Option.Option<string> => {
  const expression = unwrapExpression(callee);
  if (Option.isNone(expression)) {
    return Option.none();
  }

  if (expression.value.type === "Identifier") {
    const named = namedRunners.get(expression.value.name);
    return named ? Option.some(named) : Option.none();
  }

  if (expression.value.type !== "MemberExpression") {
    return Option.none();
  }

  const object = unwrapExpression(expression.value.object);
  const property = getPropertyName(expression.value.property);
  if (Option.isNone(property) || Option.isNone(object) || object.value.type !== "Identifier") {
    return Option.none();
  }

  if (effectNamespaces.has(object.value.name) && EFFECT_RUNTIME_METHODS.has(property.value)) {
    return Option.some(`Effect.${property.value}`);
  }

  if (managedRuntimeNamespaces.has(object.value.name) && property.value === "make") {
    return Option.some("ManagedRuntime.make");
  }

  return Option.none();
};

export default defineRule({
  meta: {
    type: "problem",
    docs: {
      description:
        "Disallow manually creating or running Effect runtimes inside server services; keep runtime execution at entrypoints and transport boundaries.",
    },
  },
  create(context) {
    if (TEST_FILE_PATTERN.test(context.filename)) return {};

    const effectNamespaces = new Set<string>(["Effect"]);
    const managedRuntimeNamespaces = new Set<string>(["ManagedRuntime"]);
    const namedRunners = new Map<string, string>();

    return {
      ImportDeclaration(node) {
        if (node.importKind === "type") return;
        const source = node.source.value;
        if (typeof source !== "string") return;

        if (
          source !== "effect" &&
          source !== "effect/Effect" &&
          source !== "effect/ManagedRuntime"
        ) {
          for (const specifier of node.specifiers) {
            if (specifier.type === "ImportSpecifier" && specifier.importKind === "type") continue;
            effectNamespaces.delete(specifier.local.name);
            managedRuntimeNamespaces.delete(specifier.local.name);
          }
          return;
        }

        for (const specifier of node.specifiers) {
          if (specifier.type === "ImportNamespaceSpecifier") {
            if (source === "effect/Effect") {
              effectNamespaces.add(specifier.local.name);
            } else if (source === "effect/ManagedRuntime") {
              managedRuntimeNamespaces.add(specifier.local.name);
            }
            continue;
          }
          if (specifier.type !== "ImportSpecifier" || specifier.importKind === "type") continue;
          const imported =
            specifier.imported.type === "Identifier"
              ? specifier.imported.name
              : specifier.imported.value;
          if (source === "effect") {
            if (imported === "Effect") {
              effectNamespaces.add(specifier.local.name);
            } else if (imported === "ManagedRuntime") {
              managedRuntimeNamespaces.add(specifier.local.name);
            }
          } else if (source === "effect/Effect" && EFFECT_RUNTIME_METHODS.has(imported)) {
            namedRunners.set(specifier.local.name, `Effect.${imported}`);
          } else if (source === "effect/ManagedRuntime" && imported === "make") {
            namedRunners.set(specifier.local.name, "ManagedRuntime.make");
          }
        }
      },
      VariableDeclarator(node) {
        if (node.id.type !== "ObjectPattern" || !node.init) return;
        const init = unwrapExpression(node.init);
        if (Option.isNone(init) || init.value.type !== "Identifier") return;

        const isEffectNs = effectNamespaces.has(init.value.name);
        const isManagedRuntimeNs = managedRuntimeNamespaces.has(init.value.name);
        if (!isEffectNs && !isManagedRuntimeNs) return;

        for (const prop of node.id.properties) {
          if (prop.type !== "Property" || prop.value.type !== "Identifier") continue;
          const key = getPropertyName(prop.key);
          if (Option.isNone(key)) continue;
          if (isEffectNs && EFFECT_RUNTIME_METHODS.has(key.value)) {
            namedRunners.set(prop.value.name, `Effect.${key.value}`);
          } else if (isManagedRuntimeNs && key.value === "make") {
            namedRunners.set(prop.value.name, "ManagedRuntime.make");
          }
        }
      },
      CallExpression(node) {
        const runner = manualRunnerName(
          node.callee,
          effectNamespaces,
          managedRuntimeNamespaces,
          namedRunners,
        );
        if (Option.isNone(runner)) return;

        context.report({
          node: node.callee,
          message: `Do not use ${runner.value} inside server services. Compose Effect layers and inject dependencies; keep runtime execution at entrypoints and transport boundaries.`,
        });
      },
    };
  },
});
