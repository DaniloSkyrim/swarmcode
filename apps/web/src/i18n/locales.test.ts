import { describe, expect, it } from "vite-plus/test";

import { resolveWebLocaleSelection } from "./locales";

describe("resolveWebLocaleSelection", () => {
  it.each([
    ["system", ["zh-TW", "en-GB"], "en", undefined],
    ["pt-BR", ["en-US"], "pt-BR", "pt-BR"],
  ] as const)("%s with browser languages %j", (language, browserLocales, catalog, formatting) => {
    expect(resolveWebLocaleSelection(language, browserLocales)).toEqual({
      catalogLocale: catalog,
      formattingLocale: formatting,
    });
  });

  it("system follows the desktop OS languages over the pinned browser list", () => {
    const pinned = ["en-US", "pt-BR", "pt"];
    expect(resolveWebLocaleSelection("system", pinned, ["pt-BR", "pt"])).toEqual({
      catalogLocale: "pt-BR",
      formattingLocale: undefined,
    });
    expect(resolveWebLocaleSelection("system", pinned, [])).toEqual({
      catalogLocale: "en",
      formattingLocale: undefined,
    });
    expect(resolveWebLocaleSelection("pt-BR", pinned, ["en-US"])).toEqual({
      catalogLocale: "pt-BR",
      formattingLocale: "pt-BR",
    });
  });
});
