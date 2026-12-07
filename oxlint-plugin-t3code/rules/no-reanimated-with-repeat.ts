import { defineRule } from "@oxlint/plugins";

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
        if (node.source.value !== "react-native-reanimated") return;
        for (const specifier of node.specifiers) {
          if (
            specifier.type === "ImportNamespaceSpecifier" ||
            specifier.type === "ImportDefaultSpecifier"
          ) {
            reanimatedNamespaces.add(specifier.local.name);
            continue;
          }
          if (specifier.type !== "ImportSpecifier") continue;
          const imported =
            specifier.imported.type === "Identifier"
              ? specifier.imported.name
              : specifier.imported.value;
          if (imported === "withRepeat") {
            context.report({ node: specifier, message: MESSAGE });
          }
        }
      },
      MemberExpression(node) {
        if (
          !node.computed &&
          node.object.type === "Identifier" &&
          reanimatedNamespaces.has(node.object.name) &&
          node.property.type === "Identifier" &&
          node.property.name === "withRepeat"
        ) {
          context.report({ node, message: MESSAGE });
        }
      },
    };
  },
});
