import { expect, it } from "@effect/vitest";
import * as Schema from "effect/Schema";
import { Tool } from "effect/ai";

import { advertisedJsonSchema } from "./advertisedJsonSchema.ts";
import { OrchestratorToolkit } from "./toolkits/orchestrator/tools.ts";
import { ProjectToolkit } from "./toolkits/project/tools.ts";
import { ThreadToolkit } from "./toolkits/thread/tools.ts";
import { ThemeToolkit } from "./toolkits/theme/tools.ts";

it("drops JSON noise, merges tagged unions, and keeps null where it is required", () => {
  const Every = Schema.Struct({ ms: Schema.Int });
  const tool = Tool.make("example", {
    parameters: Schema.Struct({
      threadId: Schema.optional(Schema.NullOr(Schema.String)),
      beforeRunId: Schema.NullOr(Schema.String),
      limit: Schema.optional(Schema.Int),
      every: Schema.Union([Every, Schema.fromJsonString(Every)]),
      target: Schema.optional(
        Schema.NullOr(
          Schema.Union([
            Schema.Struct({ kind: Schema.Literal("url"), url: Schema.String }),
            Schema.Struct({ kind: Schema.Literal("number"), number: Schema.Int }),
          ]),
        ),
      ),
    }),
  });

  expect(advertisedJsonSchema(tool)).toEqual({
    type: "object",
    properties: {
      threadId: { type: "string" },
      beforeRunId: { anyOf: [{ type: "string" }, { type: "null" }] },
      limit: { type: "integer" },
      every: { type: "object", properties: { ms: { type: "integer" } }, required: ["ms"] },
      target: {
        type: "object",
        properties: {
          kind: { type: "string", enum: ["number", "url"] },
          url: { type: "string" },
          number: { type: "integer" },
        },
        required: ["kind"],
      },
    },
    required: ["beforeRunId", "every"],
  });
});

it("advertises only string enum values, which Gemini requires", () => {
  const enumValues: Array<unknown> = [];
  const collect = (node: unknown): void => {
    if (Array.isArray(node)) return node.forEach(collect);
    if (typeof node !== "object" || node === null) return;
    for (const [key, value] of Object.entries(node)) {
      if (key === "enum" && Array.isArray(value)) enumValues.push(...value);
      else collect(value);
    }
  };
  collect(advertisedJsonSchema(ThemeToolkit.tools.t3_theme_set));

  expect(enumValues.filter((value) => typeof value !== "string")).toEqual([]);
});

const advertisedOptions = (
  tool: Parameters<typeof advertisedJsonSchema>[0],
  path: ReadonlyArray<string>,
) => {
  let node: unknown = advertisedJsonSchema(tool);
  for (const key of path) {
    node =
      typeof node === "object" && node !== null && "properties" in node
        ? (node as { properties?: Record<string, unknown> }).properties?.[key]
        : undefined;
  }
  return node;
};

const optionObjectMap = {
  type: "object",
  additionalProperties: { anyOf: [{ type: "string" }, { type: "boolean" }] },
};

it("advertises target.options and modelSelection.options as an object map, not an array-or-object union", () => {
  const delegate = advertisedOptions(OrchestratorToolkit.tools.delegate_task, [
    "target",
    "options",
  ]);
  expect(delegate).toEqual({
    description:
      "Ids vary by provider; see `orchestrator_capabilities`. Given values override inherited. [] or {} clears.",
    ...optionObjectMap,
  });
  expect(delegate).not.toHaveProperty("anyOf");

  for (const tool of [
    ProjectToolkit.tools.t3_thread_launch,
    ThreadToolkit.tools.t3_thread_configure,
  ]) {
    const options = advertisedOptions(tool, ["modelSelection", "options"]);
    expect(options, tool.name).toMatchObject({ type: "object" });
    expect(options, tool.name).not.toHaveProperty("anyOf");
    expect(options, tool.name).not.toHaveProperty("items");
  }
});

it("canonicalizes schema object keys, properties, and required arrays deterministically", () => {
  const toolA = Tool.make("canon_a", {
    parameters: Schema.Struct({
      zebra: Schema.String,
      alpha: Schema.optional(Schema.Int),
      middle: Schema.Boolean,
      mode: Schema.Literals(["zeta", "alpha", "mid"]),
    }),
  });
  const toolB = Tool.make("canon_b", {
    parameters: Schema.Struct({
      middle: Schema.Boolean,
      mode: Schema.Literals(["mid", "zeta", "alpha"]),
      zebra: Schema.String,
      alpha: Schema.optional(Schema.Int),
    }),
  });
  const schemaA = advertisedJsonSchema(toolA);
  const schemaB = advertisedJsonSchema(toolB);
  expect(JSON.stringify(schemaA)).toBe(JSON.stringify(schemaB));
  expect(Object.keys((schemaA as { properties: Record<string, unknown> }).properties)).toEqual([
    "alpha",
    "middle",
    "mode",
    "zebra",
  ]);
  expect((schemaA as { required: ReadonlyArray<string> }).required).toEqual([
    "middle",
    "mode",
    "zebra",
  ]);
  expect(
    (schemaA as { properties: { mode: { enum: ReadonlyArray<string> } } }).properties.mode.enum,
  ).toEqual(["alpha", "mid", "zeta"]);
});

it("memoizes advertisedJsonSchema per tool and recursively canonicalizes merged tagged unions", () => {
  const tool = Tool.make("tagged_union", {
    parameters: Schema.Struct({
      action: Schema.Union([
        Schema.Struct({
          kind: Schema.Literal("a"),
          payload: Schema.Struct({ z: Schema.String, a: Schema.Int }),
        }),
        Schema.Struct({
          kind: Schema.Literal("b"),
          payload: Schema.Struct({ y: Schema.Boolean, b: Schema.String }),
        }),
      ]),
    }),
  });
  const first = advertisedJsonSchema(tool);
  const second = advertisedJsonSchema(tool);
  expect(second).toBe(first);
  const serialized = JSON.stringify(first);
  expect(serialized).toContain('{"properties":{"a":{"type":"integer"},"z":{"type":"string"}}');
});

it("advertises null for t3_queue beforeRunId, which moves a queued message to the end", () => {
  const schema = advertisedJsonSchema(ThreadToolkit.tools.t3_queue) as {
    properties: Record<string, unknown>;
  };
  expect(schema.properties.beforeRunId).toEqual({
    anyOf: [{ type: "string" }, { type: "null" }],
  });
});
