import { defineRule } from "@oxlint/plugins";

const ALIASED_SERVICE_EXPORTS = new Set(["layer", "make"]);

const isRepoServiceImport = (source: string): boolean =>
  source.startsWith(".") || source.startsWith("@t3tools/") || source.startsWith("~/");

const isTypeImport = (node: { readonly importKind?: string }): boolean =>
  node.importKind === "type";

const isTypeExport = (node: { readonly exportKind?: string }): boolean =>
  node.exportKind === "type";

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
        if (isTypeImport(node)) return;
        const source = node.source.value;
        if (typeof source !== "string" || !isRepoServiceImport(source)) return;

        for (const specifier of node.specifiers) {
          if (specifier.type !== "ImportSpecifier" || isTypeImport(specifier)) continue;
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
      ExportNamedDeclaration(node) {
        if (isTypeExport(node) || !node.source) return;
        const source = node.source.value;
        if (typeof source !== "string" || !isRepoServiceImport(source)) return;

        for (const specifier of node.specifiers) {
          if (isTypeExport(specifier)) continue;
          const local =
            specifier.local.type === "Identifier" ? specifier.local.name : specifier.local.value;
          const exported =
            specifier.exported.type === "Identifier"
              ? specifier.exported.name
              : specifier.exported.value;
          if (ALIASED_SERVICE_EXPORTS.has(local) && exported !== local) {
            context.report({
              node: specifier,
              message: `Import and export the service module as a namespace (\`export * as Service from "${source}"\`) instead of aliasing \`${local} as ${exported}\`.`,
            });
          }
        }
      },
    };
  },
});
