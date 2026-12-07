import { defineRule } from "@oxlint/plugins";
import * as Option from "effect/Option";

import { collectPatternIdentifiers, getPropertyName, unwrapExpression } from "../utils.ts";

const TEST_FILE_PATTERN = /\.(?:test|spec|testkit)\.[cm]?[jt]sx?$/u;
const EFFECT_RUNTIME_METHODS = new Set([
  "runCallback",
  "runFork",
  "runPromise",
  "runPromiseExit",
  "runSync",
  "runSyncExit",
]);

type Binding =
  | { readonly kind: "effectBarrel" }
  | { readonly kind: "effectNamespace" }
  | { readonly kind: "managedRuntimeNamespace" }
  | { readonly kind: "runner"; readonly runnerName: string }
  | { readonly kind: "other" };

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

    const scopes: Array<Map<string, Binding>> = [
      new Map<string, Binding>([
        ["Effect", { kind: "effectNamespace" }],
        ["ManagedRuntime", { kind: "managedRuntimeNamespace" }],
      ]),
    ];

    const currentScope = () => scopes[scopes.length - 1]!;
    const pushScope = () => {
      scopes.push(new Map());
    };
    const popScope = () => {
      if (scopes.length > 1) {
        scopes.pop();
      }
    };
    const setBinding = (name: string, binding: Binding) => {
      currentScope().set(name, binding);
    };
    const bindPatternAsOther = (pattern: unknown) => {
      for (const name of collectPatternIdentifiers(pattern)) {
        setBinding(name, { kind: "other" });
      }
    };
    const resolveBinding = (name: string): Binding | undefined => {
      for (let i = scopes.length - 1; i >= 0; i -= 1) {
        const found = scopes[i]!.get(name);
        if (found) return found;
      }
      return undefined;
    };
    const resolveExpressionBinding = (node: unknown): Binding | undefined => {
      const expr = unwrapExpression(node);
      if (Option.isNone(expr)) return undefined;
      if (expr.value.type === "Identifier") {
        return resolveBinding(expr.value.name);
      }
      if (expr.value.type === "MemberExpression") {
        const objectBinding = resolveExpressionBinding(expr.value.object);
        const property = getPropertyName(expr.value.property);
        if (!objectBinding || Option.isNone(property)) return undefined;
        if (objectBinding.kind === "effectBarrel") {
          if (property.value === "Effect") return { kind: "effectNamespace" };
          if (property.value === "ManagedRuntime") return { kind: "managedRuntimeNamespace" };
          return undefined;
        }
        if (
          objectBinding.kind === "effectNamespace" &&
          EFFECT_RUNTIME_METHODS.has(property.value)
        ) {
          return { kind: "runner", runnerName: `Effect.${property.value}` };
        }
        if (objectBinding.kind === "managedRuntimeNamespace" && property.value === "make") {
          return { kind: "runner", runnerName: "ManagedRuntime.make" };
        }
      }
      return undefined;
    };

    return {
      BlockStatement: pushScope,
      "BlockStatement:exit": popScope,
      ForStatement: pushScope,
      "ForStatement:exit": popScope,
      ForInStatement: pushScope,
      "ForInStatement:exit": popScope,
      ForOfStatement: pushScope,
      "ForOfStatement:exit": popScope,
      CatchClause(node) {
        pushScope();
        if (node.param) {
          bindPatternAsOther(node.param);
        }
      },
      "CatchClause:exit": popScope,
      ClassDeclaration(node) {
        if (node.id) {
          setBinding(node.id.name, { kind: "other" });
        }
      },
      FunctionDeclaration(node) {
        if (node.id) {
          setBinding(node.id.name, { kind: "other" });
        }
        pushScope();
        for (const param of node.params) {
          bindPatternAsOther(param);
        }
      },
      "FunctionDeclaration:exit": popScope,
      FunctionExpression(node) {
        pushScope();
        if (node.id) {
          setBinding(node.id.name, { kind: "other" });
        }
        for (const param of node.params) {
          bindPatternAsOther(param);
        }
      },
      "FunctionExpression:exit": popScope,
      ArrowFunctionExpression(node) {
        pushScope();
        for (const param of node.params) {
          bindPatternAsOther(param);
        }
      },
      "ArrowFunctionExpression:exit": popScope,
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
            setBinding(specifier.local.name, { kind: "other" });
          }
          return;
        }

        for (const specifier of node.specifiers) {
          if (specifier.type === "ImportNamespaceSpecifier") {
            if (source === "effect") {
              setBinding(specifier.local.name, { kind: "effectBarrel" });
            } else if (source === "effect/Effect") {
              setBinding(specifier.local.name, { kind: "effectNamespace" });
            } else if (source === "effect/ManagedRuntime") {
              setBinding(specifier.local.name, { kind: "managedRuntimeNamespace" });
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
              setBinding(specifier.local.name, { kind: "effectNamespace" });
            } else if (imported === "ManagedRuntime") {
              setBinding(specifier.local.name, { kind: "managedRuntimeNamespace" });
            } else {
              setBinding(specifier.local.name, { kind: "other" });
            }
          } else if (source === "effect/Effect" && EFFECT_RUNTIME_METHODS.has(imported)) {
            setBinding(specifier.local.name, { kind: "runner", runnerName: `Effect.${imported}` });
          } else if (source === "effect/ManagedRuntime" && imported === "make") {
            setBinding(specifier.local.name, {
              kind: "runner",
              runnerName: "ManagedRuntime.make",
            });
          } else {
            setBinding(specifier.local.name, { kind: "other" });
          }
        }
      },
      VariableDeclarator(node) {
        const initBinding = node.init ? resolveExpressionBinding(node.init) : undefined;
        if (node.id.type === "Identifier") {
          setBinding(
            node.id.name,
            initBinding && initBinding.kind !== "other" ? initBinding : { kind: "other" },
          );
          return;
        }
        if (
          node.id.type === "ObjectPattern" &&
          initBinding &&
          (initBinding.kind === "effectBarrel" ||
            initBinding.kind === "effectNamespace" ||
            initBinding.kind === "managedRuntimeNamespace")
        ) {
          for (const prop of node.id.properties) {
            if (prop.type === "RestElement") {
              bindPatternAsOther(prop.argument);
              continue;
            }
            if (prop.type !== "Property") continue;
            const key = getPropertyName(prop.key);
            const target = prop.value.type === "AssignmentPattern" ? prop.value.left : prop.value;
            if (target.type !== "Identifier" || Option.isNone(key)) {
              bindPatternAsOther(prop.value);
              continue;
            }
            if (initBinding.kind === "effectBarrel" && key.value === "Effect") {
              setBinding(target.name, { kind: "effectNamespace" });
            } else if (initBinding.kind === "effectBarrel" && key.value === "ManagedRuntime") {
              setBinding(target.name, { kind: "managedRuntimeNamespace" });
            } else if (
              initBinding.kind === "effectNamespace" &&
              EFFECT_RUNTIME_METHODS.has(key.value)
            ) {
              setBinding(target.name, { kind: "runner", runnerName: `Effect.${key.value}` });
            } else if (initBinding.kind === "managedRuntimeNamespace" && key.value === "make") {
              setBinding(target.name, { kind: "runner", runnerName: "ManagedRuntime.make" });
            } else {
              setBinding(target.name, { kind: "other" });
            }
          }
          return;
        }
        bindPatternAsOther(node.id);
      },
      CallExpression(node) {
        const calleeBinding = resolveExpressionBinding(node.callee);
        if (calleeBinding?.kind !== "runner") return;

        context.report({
          node: node.callee,
          message: `Do not use ${calleeBinding.runnerName} inside server services. Compose Effect layers and inject dependencies; keep runtime execution at entrypoints and transport boundaries.`,
        });
      },
    };
  },
});
