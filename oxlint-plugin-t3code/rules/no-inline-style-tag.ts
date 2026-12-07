import { defineRule } from "@oxlint/plugins";

export default defineRule({
  meta: {
    type: "problem",
    docs: {
      description:
        "Disallow inline `<style>` JSX elements in web components; style via Tailwind classes or index.css.",
    },
  },
  create(context) {
    return {
      JSXOpeningElement(node) {
        if (node.name.type === "JSXIdentifier" && node.name.name === "style") {
          context.report({
            node,
            message:
              "Do not render inline `<style>` elements in web components. Use Tailwind classes or `apps/web/src/index.css`.",
          });
        }
      },
    };
  },
});
