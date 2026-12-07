// @effect-diagnostics nodeBuiltinImport:off
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

import { assert, it } from "@effect/vitest";

import { TRIAGE_PLAYBOOK } from "./triagePrompt.ts";

it("stays byte-identical to .github/triage/PLAYBOOK.md", () => {
  // Older releases fetch the repository playbook.
  const canonicalPath = NodePath.join(
    import.meta.dirname,
    "../../../../.github/triage/PLAYBOOK.md",
  );
  assert.equal(TRIAGE_PLAYBOOK, NodeFS.readFileSync(canonicalPath, "utf8"));
});

it("keeps PLAYBOOK.md prefilled issue form field IDs aligned with via-triage.yml", () => {
  const templatePath = NodePath.join(
    import.meta.dirname,
    "../../../../.github/ISSUE_TEMPLATE/via-triage.yml",
  );
  const template = NodeFS.readFileSync(templatePath, "utf8");
  const templateIds = [...template.matchAll(/^\s+id:\s+([a-z0-9-]+)\s*$/gm)].map((m) => m[1]!);
  assert.isTrue(templateIds.length > 0);
  const querySection = TRIAGE_PLAYBOOK.slice(
    TRIAGE_PLAYBOOK.indexOf("URL-encoded query parameter per form field id:"),
    TRIAGE_PLAYBOOK.indexOf("Keep the full encoded URL below"),
  );
  const playbookIds = [...querySection.matchAll(/`([a-z0-9-]+)`/g)].map((m) => m[1]!);
  assert.deepEqual(playbookIds, templateIds);
});
