import { migrationIds } from "./model.ts";

const unsafeLiteral = /~\/\.t3\b|(?<![\w.])\.t3[\\/]|t3code:\/\//g;
const sourceExtension = /\.(?:[cm]?[jt]sx?|astro|swift|kt|kts|rs|sh|ps1)$/;
const nonSource =
  /(?:^|\/)(?:fixtures|__fixtures__|__tests__|testkit|testUtils|test|tests|node_modules)(?:\/|$)|\.(?:test|spec|fixture|stories)\./;

export const isAppSource = (file: string) =>
  file.startsWith("apps/") && sourceExtension.test(file) && !nonSource.test(file);

export function isolationViolations(source: string, ...upstream: ReadonlyArray<string>) {
  const unsafeLines = (text: string) =>
    text.split(/\r?\n/).flatMap((line, index) =>
      [...line.matchAll(unsafeLiteral)].map(([literal]) => ({
        index,
        literal,
        line: line.trim(),
      })),
    );
  const allowed = new Map<string, number>();
  for (const baseline of upstream) {
    const seen = new Map<string, number>();
    for (const item of unsafeLines(baseline)) {
      const count = (seen.get(item.line) ?? 0) + 1;
      seen.set(item.line, count);
      allowed.set(item.line, Math.max(count, allowed.get(item.line) ?? 0));
    }
  }
  return unsafeLines(source)
    .filter((item) => {
      const count = allowed.get(item.line) ?? 0;
      if (count === 0) return true;
      allowed.set(item.line, count - 1);
      return false;
    })
    .map(({ index, literal }) => ({ line: index + 1, literal }));
}

export function forkMigrations(source: string, upstream: string) {
  const official = new Set(migrationIds(upstream));
  return migrationIds(source).filter((migration) => !official.has(migration));
}

export function seamBudget(numstat: string, upstreamFiles: ReadonlySet<string>) {
  let files = 0;
  let added = 0;
  let removed = 0;
  for (const row of numstat.split("\0")) {
    const [insertions, deletions, file] = row.split("\t");
    if (
      file === undefined ||
      !upstreamFiles.has(file) ||
      /(?:^|\/)(?:bots|r3|r3code)(?:\/|$)/i.test(file)
    )
      continue;
    files += 1;
    added += Number(insertions) || 0;
    removed += Number(deletions) || 0;
  }
  return { files, added, removed };
}
