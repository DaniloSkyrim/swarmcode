import { defineRule } from "@oxlint/plugins";

const ALIASED_SERVICE_EXPORTS = new Set(["layer", "make"]);

const isRepoServiceImport = (source: string): boolean =>
  source.startsWith(".") || source.startsWith("@t3tools/");

export default defineRule({
  meta: {
    type: "suggestion",
    docs: {
      description:
        "Require namespace imports for service modules instead of aliasing `layer` or `make`.",
    },
  },
  create(context) {
    return {
      ImportDeclaration(node) {
        const source = node.source.value;
        if (typeof source !== "string" || !isRepoServiceImport(source)) return;

        for (const specifier of node.specifiers) {
          if (specifier.type !== "ImportSpecifier") continue;
          const imported =
            specifier.imported.type === "Identifier"
              ? specifier.imported.name
              : specifier.imported.value;
          const local = specifier.local.name;
          if (ALIASED_SERVICE_EXPORTS.has(imported) && local !== imported) {
            context.report({
              node: specifier,
              message: `Import the service module as a namespace (\`import * as Service from "${source}"\`) instead of aliasing \`${imported} as ${local}\`.`,
            });
          }
        }
      },
    };
  },
});
