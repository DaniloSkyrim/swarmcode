import { migrationIds } from "./model.ts";

// Official T3 Code's home, scheme, port, bundle id, updater, and app; R3 must never reach them.
const unsafeLiteral =
  /~\/\.t3\b|(?<![\w.])\.t3[\\/]|t3code:\/\/|(?<![\w.])3773(?![\w.])|com\.t3tools\.t3code\b|t3code-updater|T3 Code\.app/g;
const sourceExtension = /\.(?:[cm]?[jt]sx?|astro|swift|kt|kts|rs|sh|ps1)$/;
const nonSource =
  /(?:^|\/)(?:fixtures|__fixtures__|__tests__|testkit|testUtils|test|tests|node_modules)(?:\/|$)|\.(?:test|spec|fixture|stories)\./;

export const isAppSource = (file: string) =>
  (file.startsWith("apps/") || file.startsWith("packages/")) &&
  sourceExtension.test(file) &&
  !nonSource.test(file);

export function isolationViolations(source: string, ...upstream: ReadonlyArray<string>) {
  const unsafeLines = (text: string) =>
    text.split(/\r?\n/).flatMap((line, index) =>
      // Comments, and lines that name the official app on purpose (`r3-compat: allow`), are fine.
      /^\s*(?:\/\/|\/?\*)|r3-compat: allow/.test(line)
        ? []
        : [...line.matchAll(unsafeLiteral)].map(([literal]) => ({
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

/** The one sanctioned R3 hook in upstream persistence: refuse newer data, drop early R3 ledger rows. */
const PERSISTENCE_HOOK: Readonly<Record<string, ReadonlyArray<string>>> = {
  "apps/server/src/persistence/Migrations.ts": [
    'import { guardR3MigrationLedger } from "../r3/LegacyMigrationLedger.ts";',
    "yield* guardR3MigrationLedger(migrationManifest);",
  ],
};

/** Files whose `git diff -U0` against upstream holds anything beyond {@link PERSISTENCE_HOOK}. */
export function persistenceSeamViolations(diff: string) {
  const files = new Map<string, Array<string>>();
  let file = "";
  for (const line of diff.split(/\r?\n/)) {
    const header = /^diff --git a\/(\S+) b\//.exec(line);
    if (header?.[1]) {
      file = header[1];
      files.set(file, []);
    } else if (/^[+-](?![+-]{2} )/.test(line)) files.get(file)?.push(line);
  }
  return [...files].flatMap(([name, lines]) => {
    const allowed = PERSISTENCE_HOOK[name] ?? [];
    return lines.every((line) => line.startsWith("+") && allowed.includes(line.slice(1).trim()))
      ? []
      : [name];
  });
}
