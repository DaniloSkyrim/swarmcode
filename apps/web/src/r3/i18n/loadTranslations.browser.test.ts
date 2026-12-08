import { getCurrentMessages, initializeGT, msg } from "gt-react/testing";
import { expect, it } from "vite-plus/test";

import { DEFAULT_LOCALE, SUPPORTED_LOCALES } from "../../i18n/locales";
import { withR3Translations } from "../i18n";

const previousCopy = {
  en: ["Mention suggestions", "Restoring R3 Code", "Welcome to R3 Code"],
  "pt-BR": ["Sugestões de menção", "Restaurando o R3 Code", "Boas-vindas ao R3 Code"],
};

it("resolves the previous R3 copy through GT in every supported locale", async () => {
  expect(Object.keys(previousCopy)).toEqual(SUPPORTED_LOCALES);
  await using stack = new AsyncDisposableStack();
  stack.defer(() => initializeGT());
  // The merge the app's loadTranslations runs: upstream's catalog plus the R3 overlay.
  // Loading the catalogs one at a time outlasts the test timeout on a busy machine.
  const entries = await Promise.all(
    Object.entries(previousCopy).map(
      async ([locale, expected]): Promise<{
        locale: string;
        expected: readonly string[];
        catalog: Record<string, unknown>;
      }> => ({
        locale,
        expected,
        catalog:
          locale === DEFAULT_LOCALE
            ? {}
            : await withR3Translations(locale, import(`../../i18n/translations/${locale}.json`)),
      }),
    ),
  );
  for (const { locale, expected, catalog } of entries) {
    initializeGT({ defaultLocale: "en", locale, translations: { [locale]: catalog } });
    expect([
      getCurrentMessages()(msg`Mention suggestions`),
      getCurrentMessages()(msg`Restoring R3 Code`),
      getCurrentMessages()(msg`Welcome to ${{ app: "R3 Code" }}`),
    ]).toEqual(expected);
  }
});
