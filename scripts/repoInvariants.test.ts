// @effect-diagnostics nodeBuiltinImport:off - static repo invariant checks read tracked workspace files directly.
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

import { assert, describe, it } from "@effect/vitest";

const REPO_ROOT = NodePath.resolve(import.meta.dirname, "..");

const GITHUB_LOGIN_PATTERN = /^[a-z0-9](?:[a-z0-9-]{0,37}[a-z0-9])?(?:\[bot\])?$/iu;

const walkFiles = (dir: string, predicate: (file: string) => boolean): Array<string> => {
  const results: Array<string> = [];
  for (const entry of NodeFS.readdirSync(dir, { withFileTypes: true })) {
    const full = NodePath.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name === "node_modules" || entry.name === "dist") continue;
      results.push(...walkFiles(full, predicate));
    } else if (predicate(full)) {
      results.push(full);
    }
  }
  return results;
};

describe("repository policy invariants", () => {
  it("validates .github/TRIAGE_EXEMPTIONS.td and .github/VOUCHED.td syntax and uniqueness", () => {
    const checkTrustFile = (relativePath: string, allowDenouncements: boolean) => {
      const text = NodeFS.readFileSync(NodePath.join(REPO_ROOT, relativePath), "utf8");
      const seen = new Set<string>();
      const lines = text.split(/\r?\n/);

      for (const [index, rawLine] of lines.entries()) {
        const line = rawLine.trim();
        if (line === "" || line.startsWith("#")) continue;

        const location = `${relativePath}:${index + 1}`;
        assert.isFalse(line.includes("#"), `${location} must not contain inline comments`);

        if (allowDenouncements && line.startsWith("-github:")) {
          const match = /^-github:([^\s]+)(?:\s+(.+))?$/.exec(line);
          assert.isNotNull(match, `${location} has invalid denouncement syntax: ${line}`);
          const login = match![1]!;
          assert.match(
            login,
            GITHUB_LOGIN_PATTERN,
            `${location} has invalid GitHub login: ${login}`,
          );
          const key = login.toLowerCase();
          assert.isFalse(seen.has(key), `${location} duplicates login ${login}`);
          seen.add(key);
          continue;
        }

        const match = /^github:([^\s]+)$/.exec(line);
        assert.isNotNull(match, `${location} has invalid entry syntax: ${line}`);
        const login = match![1]!;
        assert.match(login, GITHUB_LOGIN_PATTERN, `${location} has invalid GitHub login: ${login}`);
        const key = login.toLowerCase();
        assert.isFalse(seen.has(key), `${location} duplicates login ${login}`);
        seen.add(key);
      }
    };

    checkTrustFile(".github/TRIAGE_EXEMPTIONS.td", false);
    checkTrustFile(".github/VOUCHED.td", true);
  });

  it("forbids raw .dark CSS selectors outside @custom-variant in apps/web/src", () => {
    const cssFiles = walkFiles(NodePath.join(REPO_ROOT, "apps/web/src"), (file) =>
      file.endsWith(".css"),
    );
    assert.isTrue(cssFiles.length > 0);

    for (const file of cssFiles) {
      const stripped = NodeFS.readFileSync(file, "utf8").replace(/\/\*[\s\S]*?\*\//g, "");
      const lines = stripped.split(/\r?\n/);
      for (const [index, line] of lines.entries()) {
        if (line.trim().startsWith("@custom-variant")) continue;
        assert.notMatch(
          line,
          /\.dark\b/,
          `${NodePath.relative(REPO_ROOT, file)}:${index + 1} uses raw .dark selector; use @variant dark instead`,
        );
      }
    }
  });

  it("keeps ./platform/globals.ts as the first import in apps/mobile-nitro/src/index.tsx", () => {
    const entry = NodeFS.readFileSync(
      NodePath.join(REPO_ROOT, "apps/mobile-nitro/src/index.tsx"),
      "utf8",
    );
    const firstImport = entry
      .split(/\r?\n/)
      .map((line) => line.trim())
      .find((line) => line.startsWith("import "));
    assert.equal(firstImport, 'import "./platform/globals.ts";');
  });

  it("keeps relative markdown links across repo docs, skills, evals, and READMEs resolvable", () => {
    const collectMarkdownUnder = (relDir: string): Array<string> => {
      const dir = NodePath.join(REPO_ROOT, relDir);
      return NodeFS.existsSync(dir) ? walkFiles(dir, (file) => file.endsWith(".md")) : [];
    };

    const markdownFiles = [
      NodePath.join(REPO_ROOT, "AGENTS.md"),
      NodePath.join(REPO_ROOT, "CONTRIBUTING.md"),
      NodePath.join(REPO_ROOT, "README.md"),
      NodePath.join(REPO_ROOT, "SECURITY.md"),
      NodePath.join(REPO_ROOT, "apps/mobile/README.md"),
      NodePath.join(REPO_ROOT, "apps/mobile-nitro/README.md"),
      NodePath.join(REPO_ROOT, "infra/relay/README.md"),
      NodePath.join(REPO_ROOT, "infra/task-cache/README.md"),
      NodePath.join(REPO_ROOT, "packages/client-runtime/README.md"),
      ...collectMarkdownUnder("docs"),
      ...collectMarkdownUnder(".agents"),
      ...collectMarkdownUnder(".github"),
      ...collectMarkdownUnder(".macroscope"),
      ...collectMarkdownUnder("skills"),
      ...collectMarkdownUnder("evals"),
      ...collectMarkdownUnder("scripts"),
    ];

    for (const file of markdownFiles) {
      const content = NodeFS.readFileSync(file, "utf8")
        .replace(/```[\s\S]*?```/g, "")
        .replace(/`[^`\r\n]+`/g, "");
      const dir = NodePath.dirname(file);
      for (const match of content.matchAll(/\[[^\]]+\]\(([^)]+)\)/g)) {
        const rawTarget = match[1]!.trim();
        if (
          rawTarget === "" ||
          rawTarget.startsWith("#") ||
          /^[a-z][a-z0-9+.-]*:/iu.test(rawTarget)
        ) {
          continue;
        }
        const cleanedTarget = rawTarget.replace(/^<([^>]+)>$/, "$1").split(/\s+/)[0] ?? "";
        const [pathPart] = cleanedTarget.split("#");
        if (!pathPart) continue;
        const resolved = NodePath.resolve(dir, pathPart);
        assert.isTrue(
          NodeFS.existsSync(resolved),
          `${NodePath.relative(REPO_ROOT, file)} links to missing path: ${rawTarget}`,
        );
      }
    }
  });

  it("keeps references to repo internal docs, rules, and skills pointing to existing files", () => {
    const roots = [
      "apps",
      "packages",
      "infra",
      "scripts",
      "evals",
      "docs",
      "skills",
      "oxlint-plugin-t3code",
      ".agents",
      ".github",
      ".macroscope",
    ];
    const rootFiles = [
      "AGENTS.md",
      "CONTRIBUTING.md",
      "README.md",
      "SECURITY.md",
      ".coderabbit.config.ts",
      "vite.config.ts",
    ].map((file) => NodePath.join(REPO_ROOT, file));
    const sourcePattern = /\.(?:[cm]?[jt]sx?|md|ya?ml|sh)$/u;
    const referencePatterns: ReadonlyArray<{
      readonly marker: string;
      readonly pattern: RegExp;
      readonly prefix: string;
    }> = [
      {
        marker: "docs/internals/",
        pattern: /docs\/internals\/([a-zA-Z0-9._-]+\.md)/g,
        prefix: "docs/internals/",
      },
      {
        marker: "docs/internals/images/",
        pattern: /docs\/internals\/images\/([a-zA-Z0-9._-]+)/g,
        prefix: "docs/internals/images/",
      },
      {
        marker: ".macroscope/check-run-agents/",
        pattern: /\.macroscope\/check-run-agents\/([a-zA-Z0-9._-]+\.md)/g,
        prefix: ".macroscope/check-run-agents/",
      },
      {
        marker: ".cursor/rules/",
        pattern: /\.cursor\/rules\/([a-zA-Z0-9._-]+\.mdc)/g,
        prefix: ".cursor/rules/",
      },
      {
        marker: "apps/mobile-nitro/.agents/skills/",
        pattern: /apps\/mobile-nitro\/\.agents\/skills\/([a-zA-Z0-9._-]+\/SKILL\.md)/g,
        prefix: "apps/mobile-nitro/.agents/skills/",
      },
      {
        marker: ".agents/skills/",
        pattern:
          /(?<![/~$}])\.agents\/skills\/((?:contribution-triage|launch-video|test-t3-mobile)\/SKILL\.md)/g,
        prefix: ".agents/skills/",
      },
    ];

    const files = rootFiles.filter((file) => NodeFS.existsSync(file));
    for (const root of roots) {
      const dir = NodePath.join(REPO_ROOT, root);
      if (!NodeFS.existsSync(dir)) continue;
      files.push(...walkFiles(dir, (file) => sourcePattern.test(file)));
    }

    for (const file of files) {
      if (file === import.meta.filename) continue;
      const content = NodeFS.readFileSync(file, "utf8");
      for (const { marker, pattern, prefix } of referencePatterns) {
        if (!content.includes(marker)) continue;
        for (const match of content.matchAll(pattern)) {
          const target = `${prefix}${match[1]!}`;
          assert.isTrue(
            NodeFS.existsSync(NodePath.join(REPO_ROOT, target)),
            `${NodePath.relative(REPO_ROOT, file)} references missing repo doc/rule/skill: ${target}`,
          );
        }
      }
    }
  });

  it("keeps .coderabbit.config.ts DOC_RULES pointing to existing files", () => {
    const configText = NodeFS.readFileSync(
      NodePath.join(REPO_ROOT, ".coderabbit.config.ts"),
      "utf8",
    );
    const matches = [...configText.matchAll(/\bfiles:\s*"([^"]+)"/g)];
    assert.isTrue(matches.length > 0);
    for (const match of matches) {
      const target = match[1]!;
      assert.isTrue(
        NodeFS.existsSync(NodePath.join(REPO_ROOT, target)),
        `.coderabbit.config.ts references missing file: ${target}`,
      );
    }
  });

  it("uses Layer.mock instead of brittle Layer.succeed for WorkspacePaths stubs in project tests", () => {
    const testFiles = walkFiles(NodePath.join(REPO_ROOT, "apps/server/src/project"), (file) =>
      file.endsWith(".test.ts"),
    );
    for (const file of testFiles) {
      const content = NodeFS.readFileSync(file, "utf8");
      assert.notMatch(
        content,
        /Layer\.succeed\(\s*WorkspacePaths\.WorkspacePaths\b/,
        `${NodePath.relative(REPO_ROOT, file)} uses brittle Layer.succeed(WorkspacePaths.WorkspacePaths, ...); use Layer.mock(WorkspacePaths.WorkspacePaths)({...}) instead`,
      );
    }
  });
});
