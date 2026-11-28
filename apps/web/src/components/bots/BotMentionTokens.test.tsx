import { BotId } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";
import { botMentionMarkdown, resolveTypedBotMentions } from "./botMentionTokens";

const release = {
  id: BotId.make("release"),
  handle: "release",
  name: "Ship Bot",
  archivedAt: null,
};

describe("typed bot mentions", () => {
  it("resolves an exact case-insensitive handle at the end of a prompt or before punctuation", () => {
    const ref = botMentionMarkdown(release);
    expect(resolveTypedBotMentions("Ask @RELEASE, then check with @release", [release])).toBe(
      `Ask ${ref}, then check with ${ref}`,
    );
  });

  it("preserves paths, code, ordinary links, and nonmatching handles", () => {
    const text = [
      "Look at @release.md, @release-tools, @release/pkg, user@release, and /@release",
      "[release](release) [@release](https://example.com) `@release` \\@release",
      "",
      "```",
      "@release",
      "```",
    ].join("\n");
    expect(resolveTypedBotMentions(text, [release])).toBe(text);
    expect(resolveTypedBotMentions("@release", [{ ...release, archivedAt: "2026-01-01" }])).toBe(
      "@release",
    );
  });
});
