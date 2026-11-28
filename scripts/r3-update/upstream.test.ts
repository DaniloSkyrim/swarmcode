import { assert, describe, it } from "@effect/vitest";

import {
  classifyUpstreamConflicts,
  compareReleaseTags,
  isGeneratedUpstreamFile,
  parseGhReleaseView,
  parseReleaseTag,
  selectLatestReleaseTag,
  summarizeReleaseNotes,
} from "./upstream.ts";

const UPSTREAM_TAGS = [
  "android-beta-831",
  "android-beta-829",
  "mobile-android-build/2.4.0/3f1c2a",
  "mobile-ios-preview-build/ab12cd",
  "nightly-v0.1.14-nightly.20261127.5400",
  "update-feed",
  "random-tag",
  "v0.1.12",
  "v0.1.13",
  "v0.1.13-nightly.20261126.5305",
  "v0.1.14-nightly.20261127.5345",
  "v0.1.14-nightly.20261127.5359",
  "v0.1.14-nightly.20261127.5319",
  "v0.1.10-preview.20261111.4547",
  "v0.2.0-alpha.3",
  "v0.1.99-rc.1",
];

describe("parseReleaseTag", () => {
  it("parses stable and nightly desktop release tags", () => {
    assert.deepStrictEqual(parseReleaseTag("v0.1.13"), {
      tag: "v0.1.13",
      major: 0,
      minor: 1,
      patch: 13,
      kind: "stable",
    });
    assert.deepStrictEqual(parseReleaseTag("v0.1.14-nightly.20261127.5359"), {
      tag: "v0.1.14-nightly.20261127.5359",
      major: 0,
      minor: 1,
      patch: 14,
      kind: "nightly",
      date: 20261127,
      build: 5359,
    });
  });

  it("ignores non-desktop and prerelease tags", () => {
    for (const tag of [
      "android-beta-831",
      "mobile-android-build/2.4.0/3f1c2a",
      "nightly-v0.1.14-nightly.20261127.5400",
      "update-feed",
      "random-tag",
      "v0.1.10-preview.20261111.4547",
      "v0.2.0-alpha.3",
      "v0.1.99-rc.1",
      "0.1.13",
      "v0.1",
    ]) {
      assert.strictEqual(parseReleaseTag(tag), undefined, tag);
    }
  });
});

describe("compareReleaseTags", () => {
  it("orders nightly builds, stable releases, and versions semantically", () => {
    const ordered = [
      "v0.1.14-nightly.20261127.5359",
      "v0.1.14-nightly.20261127.5345",
      "v0.1.13",
      "v0.1.13-nightly.20261126.5305",
      "v0.1.12",
    ];
    for (let index = 0; index < ordered.length - 1; index += 1) {
      const newer = ordered[index]!;
      const older = ordered[index + 1]!;
      assert.ok(compareReleaseTags(newer, older) > 0, `${newer} > ${older}`);
      assert.ok(compareReleaseTags(older, newer) < 0, `${older} < ${newer}`);
    }
    assert.strictEqual(compareReleaseTags("v0.1.13", "v0.1.13"), 0);
  });

  it("compares numerically rather than lexically", () => {
    assert.ok(compareReleaseTags("v0.1.10", "v0.1.9") > 0);
    assert.ok(compareReleaseTags("v1.0.0", "v0.99.99") > 0);
    assert.ok(
      compareReleaseTags("v0.1.14-nightly.20261128.10", "v0.1.14-nightly.20261127.9999") > 0,
    );
  });

  it("ranks a stable release above its own nightlies", () => {
    assert.ok(compareReleaseTags("v0.1.14", "v0.1.14-nightly.20261127.5359") > 0);
  });

  it("sorts unparseable tags below release tags", () => {
    assert.ok(compareReleaseTags("android-beta-831", "v0.1.12") < 0);
    assert.strictEqual(compareReleaseTags("android-beta-831", "random-tag"), 0);
  });
});

describe("selectLatestReleaseTag", () => {
  it("selects the newest nightly on the nightly channel", () => {
    assert.strictEqual(
      selectLatestReleaseTag(UPSTREAM_TAGS, "nightly"),
      "v0.1.14-nightly.20261127.5359",
    );
  });

  it("selects the newest stable release on the stable channel", () => {
    assert.strictEqual(selectLatestReleaseTag(UPSTREAM_TAGS, "stable"), "v0.1.13");
  });

  it("lets the nightly channel pick a stable release newer than every nightly", () => {
    assert.strictEqual(selectLatestReleaseTag([...UPSTREAM_TAGS, "v0.1.14"], "nightly"), "v0.1.14");
  });

  it("returns undefined when nothing matches", () => {
    assert.strictEqual(
      selectLatestReleaseTag(["android-beta-831", "random-tag"], "nightly"),
      undefined,
    );
    assert.strictEqual(
      selectLatestReleaseTag(["v0.1.14-nightly.20261127.5359"], "stable"),
      undefined,
    );
  });
});

describe("classifyUpstreamConflicts", () => {
  it("separates generated web artifacts from real seam conflicts", () => {
    assert.deepStrictEqual(
      classifyUpstreamConflicts([
        "apps/server/src/server.ts",
        "apps/web/src/i18n/translations/en.json",
        "apps/web/src/routeTree.gen.ts",
        "apps/web/src/i18n/translations/nested/en.json",
        "apps/web/src/r3/i18n/en.json",
        "apps/server/src/agentContextBudget.json",
        "apps/web\\src\\i18n\\translations\\de.json",
        "apps/server/src/server.ts",
      ]),
      {
        generated: [
          "apps/web/src/i18n/translations/de.json",
          "apps/web/src/i18n/translations/en.json",
          "apps/web/src/routeTree.gen.ts",
        ],
        seam: [
          "apps/server/src/agentContextBudget.json",
          "apps/server/src/server.ts",
          "apps/web/src/i18n/translations/nested/en.json",
          "apps/web/src/r3/i18n/en.json",
        ],
      },
    );
    assert.isTrue(isGeneratedUpstreamFile("apps/web/src/i18n/translations/pt-BR.json"));
    assert.isTrue(isGeneratedUpstreamFile("apps/web/src/routeTree.gen.ts"));
    assert.isFalse(isGeneratedUpstreamFile("apps/web/src/i18n/translations/en.json5"));
  });
});

const RELEASE_BODY = [
  "**v0.1.14-nightly.20261127.5359** · 83 changes from 16 contributors",
  "",
  "- **Physical devices.** Use enrolled phones and tablets from Simlock pools in the Device panel.",
  "- **Sidebar thread lists.** Busy project folders show six threads at a time.",
  "- **Linked folders.** Browse files in [linked folders](https://example.com/docs).",
  "",
  "### Plus 75 more bug fixes and performance improvements.",
  "",
  "<details>",
  "<summary>Full changelog</summary>",
  "",
  "* fix(web): queued edits keep focus by @someone in https://github.com/pingdotgg/t3code/pull/1",
  "</details>",
].join("\n");

describe("release notes", () => {
  it("summarizes the headline and highlight bullets, skipping the full changelog", () => {
    assert.deepStrictEqual(summarizeReleaseNotes(RELEASE_BODY), {
      headline: "v0.1.14-nightly.20261127.5359 · 83 changes from 16 contributors",
      highlights: [
        "Physical devices. Use enrolled phones and tablets from Simlock pools in the Device panel.",
        "Sidebar thread lists. Busy project folders show six threads at a time.",
        "Linked folders. Browse files in linked folders.",
      ],
    });
    assert.strictEqual(summarizeReleaseNotes(RELEASE_BODY, 1).highlights.length, 1);
    assert.deepStrictEqual(summarizeReleaseNotes(""), { highlights: [] });
  });

  it("parses gh release view JSON and degrades on bad input", () => {
    const parsed = parseGhReleaseView(
      JSON.stringify({
        name: "T3 Code Nightly 0.1.14-nightly.20261127.5359 (f513ffe6f9a5)",
        tagName: "v0.1.14-nightly.20261127.5359",
        publishedAt: "2026-11-27T21:21:19Z",
        url: "https://github.com/pingdotgg/t3code/releases/tag/v0.1.14-nightly.20261127.5359",
        body: RELEASE_BODY,
      }),
    );
    assert.strictEqual(parsed?.tagName, "v0.1.14-nightly.20261127.5359");
    assert.strictEqual(parsed?.publishedAt, "2026-11-27T21:21:19Z");
    assert.strictEqual(parsed?.highlights.length, 3);
    assert.strictEqual(parseGhReleaseView("not json"), undefined);
    assert.strictEqual(parseGhReleaseView(JSON.stringify({ name: "missing tag" })), undefined);
    assert.strictEqual(parseGhReleaseView("null"), undefined);
  });
});
