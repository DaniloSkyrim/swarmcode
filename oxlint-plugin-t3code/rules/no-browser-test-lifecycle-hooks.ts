import { defineRule, type ESTree } from "@oxlint/plugins";
import * as Option from "effect/Option";

import { collectPatternIdentifiers, getPropertyName, unwrapExpression } from "../utils.ts";

const LIFECYCLE_HOOKS = new Set(["beforeEach", "afterEach", "beforeAll", "afterAll"]);
const TEST_MODULES = new Set(["vitest", "vite-plus/test", "@effect/vitest"]);

type Binding =
  | { readonly kind: "namespace" }
  | { readonly kind: "hook"; readonly hookName: string }
  | { readonly kind: "other" };

export default defineRule({
  meta: {
    type: "problem",
    docs: {
      description:
        "Disallow shared lifecycle hooks in web browser tests; keep each test self-contained with `await using screen = await render(...)`.",
    },
  },
  create(context) {
    const scopes: Array<Map<string, Binding>> = [new Map()];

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
        const found = resolveBinding(expr.value.name);
        if (found) return found;
        return LIFECYCLE_HOOKS.has(expr.value.name)
          ? { kind: "hook", hookName: expr.value.name }
          : undefined;
      }
      if (expr.value.type === "MemberExpression") {
        const objectBinding = resolveExpressionBinding(expr.value.object);
        const property = getPropertyName(expr.value.property);
        if (
          objectBinding?.kind === "namespace" &&
          Option.isSome(property) &&
          LIFECYCLE_HOOKS.has(property.value)
        ) {
          return { kind: "hook", hookName: property.value };
        }
      }
      return undefined;
    };

    const reportHook = (node: ESTree.Node, hookName: string) => {
      context.report({
        node,
        message: `Do not use \`${hookName}\` in browser tests. Keep each test self-contained with \`await using screen = await render(...)\` so cleanup is deterministic.`,
      });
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
        if (!TEST_MODULES.has(source)) {
          for (const specifier of node.specifiers) {
            if (specifier.type === "ImportSpecifier" && specifier.importKind === "type") continue;
            setBinding(specifier.local.name, { kind: "other" });
          }
          return;
        }
        for (const specifier of node.specifiers) {
          if (specifier.type === "ImportNamespaceSpecifier") {
            setBinding(specifier.local.name, { kind: "namespace" });
            continue;
          }
          if (specifier.type !== "ImportSpecifier" || specifier.importKind === "type") continue;
          const imported =
            specifier.imported.type === "Identifier"
              ? specifier.imported.name
              : specifier.imported.value;
          setBinding(
            specifier.local.name,
            LIFECYCLE_HOOKS.has(imported)
              ? { kind: "hook", hookName: imported }
              : { kind: "other" },
          );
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
        if (node.id.type === "ObjectPattern" && initBinding?.kind === "namespace") {
          for (const prop of node.id.properties) {
            if (prop.type === "RestElement") {
              bindPatternAsOther(prop.argument);
              continue;
            }
            if (prop.type !== "Property") continue;
            const key = getPropertyName(prop.key);
            const target = prop.value.type === "AssignmentPattern" ? prop.value.left : prop.value;
            if (
              target.type === "Identifier" &&
              Option.isSome(key) &&
              LIFECYCLE_HOOKS.has(key.value)
            ) {
              setBinding(target.name, { kind: "hook", hookName: key.value });
            } else {
              bindPatternAsOther(prop.value);
            }
          }
          return;
        }
        bindPatternAsOther(node.id);
      },
      CallExpression(node) {
        const calleeBinding = resolveExpressionBinding(node.callee);
        if (calleeBinding?.kind === "hook") {
          reportHook(node.callee, calleeBinding.hookName);
        }
      },
    };
  },
});
