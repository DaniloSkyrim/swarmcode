import { expect, it } from "vite-plus/test";

import english from "./i18n/en.json";
import { withR3Translations } from "./i18n";

it("falls back to R3's English strings for a locale it has no catalog for", async () => {
  const translations = await withR3Translations(
    "xx-unknown",
    Promise.resolve({ default: { upstream: "kept" } }),
  );
  expect(translations).toEqual({ upstream: "kept", ...english });
});
