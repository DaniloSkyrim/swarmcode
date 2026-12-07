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
        const source = node.source.value;
        if (source !== "effect/Effect" && source !== "effect/ManagedRuntime") return;

        for (const specifier of node.specifiers) {
          if (specifier.type === "ImportNamespaceSpecifier") {
            if (source === "effect/Effect") {
              effectNamespaces.add(specifier.local.name);
            } else {
              managedRuntimeNamespaces.add(specifier.local.name);
            }
            continue;
          }
          if (specifier.type !== "ImportSpecifier") continue;
          const imported =
            specifier.imported.type === "Identifier"
              ? specifier.imported.name
              : specifier.imported.value;
          if (source === "effect/Effect" && EFFECT_RUNTIME_METHODS.has(imported)) {
            namedRunners.set(specifier.local.name, `Effect.${imported}`);
          } else if (source === "effect/ManagedRuntime" && imported === "make") {
            namedRunners.set(specifier.local.name, "ManagedRuntime.make");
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
