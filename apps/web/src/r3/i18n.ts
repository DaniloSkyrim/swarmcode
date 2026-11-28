export async function withR3Translations(
  locale: string,
  upstream: Promise<{ default: Record<string, unknown> }>,
): Promise<Record<string, unknown>> {
  const overlay: Promise<{ default: Record<string, unknown> }> = import(`./i18n/${locale}.json`);
  const [base, fork] = await Promise.all([upstream, overlay]);
  return { ...base.default, ...fork.default };
}
