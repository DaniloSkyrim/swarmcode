import * as NodeAssert from "node:assert/strict";

import {
  T3_CODE_DEVICE_TOOL_INSTRUCTIONS,
  T3_CODE_SWARM_MEMBER_ORCHESTRATION_INSTRUCTIONS,
} from "@t3tools/provider-core/server/orchestrationInstructions";
import { describe, it } from "vite-plus/test";

import {
  buildCodexAdditionalContext,
  CODEX_ADDITIONAL_CONTEXT_VALUE_MAX_BYTES,
} from "./CodexDeveloperInstructions.ts";

describe("buildCodexAdditionalContext", () => {
  describe.each([
    { model: "custom-model", modelName: "Custom 🦊 Model", reasoningEffort: "xhigh" },
  ])("with runtime $model", (runtime) => {
    it.each([{ browser: true, device: true }])(
      "keeps every entry within Codex's per-entry cap with tools %j",
      (availability) => {
        const context = buildCodexAdditionalContext(runtime, availability);

        for (const [key, entry] of Object.entries(context)) {
          // Codex counts ceil(UTF-8 bytes / 4) tokens, excluding keys and wrappers.
          const bytes = Buffer.byteLength(entry.value, "utf8");
          const limit = CODEX_ADDITIONAL_CONTEXT_VALUE_MAX_BYTES;
          NodeAssert.ok(
            bytes <= limit,
            `${key}: ${bytes} UTF-8 bytes exceeds Codex's ${limit}-byte per-entry cap by ${bytes - limit} bytes; split the instructions into separate entries to avoid silent truncation`,
          );
        }
      },
    );
  });
});

describe("Codex swarm member context", () => {
  it("uses compact swarm worker instructions and omits browser guidance while staying within cap", () => {
    const standard = buildCodexAdditionalContext(
      { model: "gpt-6.1-sol" },
      { browser: true, device: true },
    );
    const standardExplicitFalse = buildCodexAdditionalContext(
      { model: "gpt-6.1-sol" },
      { browser: true, device: true },
      false,
    );
    NodeAssert.deepStrictEqual(standardExplicitFalse, standard);

    const swarmMember = buildCodexAdditionalContext(
      { model: "gpt-6.1-sol" },
      { browser: true, device: true },
      true,
    );
    NodeAssert.strictEqual(
      swarmMember.t3_code_orchestration_01?.value,
      T3_CODE_SWARM_MEMBER_ORCHESTRATION_INSTRUCTIONS,
    );
    NodeAssert.strictEqual(swarmMember.t3_code_orchestration_02, undefined);
    NodeAssert.ok(
      Buffer.byteLength(swarmMember.t3_code_orchestration_01!.value, "utf8") <=
        CODEX_ADDITIONAL_CONTEXT_VALUE_MAX_BYTES,
    );
    NodeAssert.ok(!swarmMember.t3_code_tools?.value.includes("## T3 Code browser"));
    NodeAssert.ok(swarmMember.t3_code_tools?.value.includes(T3_CODE_DEVICE_TOOL_INSTRUCTIONS));
  });
});
