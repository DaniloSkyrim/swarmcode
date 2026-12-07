import { assert, describe } from "@effect/vitest";

import { createOxlintRuleHarness } from "../test/utils.ts";

const rule = createOxlintRuleHarness("t3code/no-service-layer-alias-import");

describe("t3code/no-service-layer-alias-import", () => {
  rule.valid(
    "allows namespace service imports",
    `
      import * as WorkspacePaths from "./WorkspacePaths.ts";

      export const live = WorkspacePaths.layer;
    `,
  );

  rule.valid(
    "allows aliasing non-repo third-party package exports",
    `
      import { make as makeGenerator } from "@effect/openapi-generator/JsonSchemaGenerator";

      export const gen = makeGenerator;
    `,
  );

  rule.valid(
    "allows unaliased named imports",
    `
      import { layer } from "./Foo.ts";

      export const live = layer;
    `,
  );

  rule.valid(
    "allows type-only aliased imports",
    `
      import type { make as MakeFoo } from "@t3tools/shared/Foo";

      export type Create = MakeFoo;
    `,
  );

  rule.invalid(
    "reports aliased layer import from a relative service module",
    `
      import { layer as fooLayer } from "./Foo.ts";

      export const live = fooLayer;
    `,
    (output) => {
      assert.match(output, /Import the service module as a namespace/);
    },
  );

  rule.invalid(
    "reports aliased make import from a workspace package",
    `
      import { make as makeFoo } from "@t3tools/shared/Foo";

      export const create = makeFoo;
    `,
    (output) => {
      assert.match(output, /aliasing `make as makeFoo`/);
    },
  );

  rule.invalid(
    "reports aliased layer import from web ~/ alias and re-export aliasing",
    `
      import { layer as webLayer } from "~/services/Foo.ts";
      export { make as makeBar } from "./Bar.ts";

      export const live = webLayer;
    `,
    (output) => {
      assert.match(output, /aliasing `layer as webLayer`/);
      assert.match(output, /aliasing `make as makeBar`/);
    },
  );
});
