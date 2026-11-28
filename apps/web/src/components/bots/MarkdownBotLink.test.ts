import { describe, expect, it, vi } from "vite-plus/test";

vi.mock("~/state/bots", () => ({ botsListAtom: null }));

import { parseBotLinkHref } from "./MarkdownBotLink";

describe("parseBotLinkHref", () => {
  it("reads the bot id from the link the bot tools write", () => {
    expect(parseBotLinkHref(`/bots/${encodeURIComponent("bot:abc")}`)).toBe("bot:abc");
    expect(parseBotLinkHref("/bots/abc/")).toBe("abc");
  });

  it("ignores other paths and malformed ids", () => {
    expect(parseBotLinkHref("/bots")).toBeNull();
    expect(parseBotLinkHref("/bots/abc/threads")).toBeNull();
    expect(parseBotLinkHref("https://example.com/bots/abc")).toBeNull();
    expect(parseBotLinkHref("/bots/%E0%A4%A")).toBeNull();
  });
});
