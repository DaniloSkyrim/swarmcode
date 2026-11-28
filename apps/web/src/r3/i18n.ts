type Catalog = { default: Record<string, unknown> };

/**
 * Upstream's catalog for a locale plus R3's own strings. A locale upstream adds before R3 has a
 * catalog for it shows R3's strings in English instead of failing to load.
 */
export async function withR3Translations(
  locale: string,
  upstream: Promise<Catalog>,
): Promise<Record<string, unknown>> {
  const overlay: Promise<Catalog> = import(`./i18n/${locale}.json`).catch(
    (): Promise<Catalog> => import("./i18n/en.json"),
  );
  const [base, fork] = await Promise.all([upstream, overlay]);
  return { ...base.default, ...fork.default };
}
