import { defineRule } from "@oxlint/plugins";
import * as Option from "effect/Option";

import { getPropertyName, unwrapExpression } from "../utils.ts";

const MESSAGE =
  "Do not use Reanimated `withRepeat` in mobile UI; continuous worklet loops stall Fabric commits. Use React Native `Animated` with `useNativeDriver: true` or a one-shot transition.";

export default defineRule({
  meta: {
    type: "problem",
    docs: {
      description:
        "Disallow `withRepeat` from `react-native-reanimated` in mobile UI to prevent continuous commit-pausing loops.",
    },
  },
  create(context) {
    const reanimatedNamespaces = new Set<string>();

    return {
      ImportDeclaration(node) {
        if (node.importKind === "type" || node.source.value !== "react-native-reanimated") return;
        for (const specifier of node.specifiers) {
          if (
            specifier.type === "ImportNamespaceSpecifier" ||
            specifier.type === "ImportDefaultSpecifier"
          ) {
            reanimatedNamespaces.add(specifier.local.name);
            continue;
          }
          if (specifier.type !== "ImportSpecifier" || specifier.importKind === "type") continue;
          const imported =
            specifier.imported.type === "Identifier"
              ? specifier.imported.name
              : specifier.imported.value;
          if (imported === "withRepeat") {
            context.report({ node: specifier, message: MESSAGE });
          }
        }
      },
      ExportNamedDeclaration(node) {
        if (node.exportKind === "type" || node.source?.value !== "react-native-reanimated") return;
        for (const specifier of node.specifiers) {
          if (specifier.exportKind === "type") continue;
          const local =
            specifier.local.type === "Identifier" ? specifier.local.name : specifier.local.value;
          if (local === "withRepeat") {
            context.report({ node: specifier, message: MESSAGE });
          }
        }
      },
      ExportAllDeclaration(node) {
        if (node.exportKind === "type" || node.source.value !== "react-native-reanimated") return;
        context.report({ node, message: MESSAGE });
      },
      MemberExpression(node) {
        const object = unwrapExpression(node.object);
        const property = getPropertyName(node.property);
        if (
          Option.isSome(object) &&
          object.value.type === "Identifier" &&
          reanimatedNamespaces.has(object.value.name) &&
          Option.isSome(property) &&
          property.value === "withRepeat"
        ) {
          context.report({ node, message: MESSAGE });
        }
      },
      VariableDeclarator(node) {
        if (!node.init) return;
        const init = unwrapExpression(node.init);
        if (
          Option.isNone(init) ||
          init.value.type !== "Identifier" ||
          !reanimatedNamespaces.has(init.value.name)
        ) {
          return;
        }
        if (node.id.type === "Identifier") {
          reanimatedNamespaces.add(node.id.name);
          return;
        }
        if (node.id.type !== "ObjectPattern") return;
        for (const prop of node.id.properties) {
          if (prop.type !== "Property") continue;
          const key = getPropertyName(prop.key);
          if (Option.isSome(key) && key.value === "withRepeat") {
            context.report({ node: prop, message: MESSAGE });
          }
        }
      },
    };
  },
});
