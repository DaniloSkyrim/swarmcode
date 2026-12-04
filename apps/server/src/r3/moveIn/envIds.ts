/** Environment ids a move-in rewrites: old id to new id. */
export type EnvMap = ReadonlyMap<string, string>;

const THREAD_LINK = /t3-thread:\/\/v2\/([^/\s)"'\]]+)\//g;
const ENV_KEYS = new Set(["environmentId", "targetEnvironmentId", "sourceEnvironmentId"]);

const isPlainObject = (value: unknown): value is Record<string, unknown> => {
  if (typeof value !== "object" || value === null) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
};

export const remapText = (text: string, map: EnvMap): string => {
  let out = text;
  for (const [from, to] of map) if (from !== to) out = out.replaceAll(from, to);
  return out;
};

/**
 * `value` with every mapped id replaced in its strings. Walks plain objects and arrays only, so
 * class instances such as DateTime pass through untouched.
 */
export function remapEnvIds<T>(value: T, map: EnvMap): T {
  if (map.size === 0) return value;
  const walk = (node: unknown): unknown => {
    if (typeof node === "string") return remapText(node, map);
    if (Array.isArray(node)) return node.map(walk);
    if (isPlainObject(node)) {
      const out: Record<string, unknown> = {};
      for (const [key, child] of Object.entries(node)) out[key] = walk(child);
      return out;
    }
    return node;
  };
  return walk(value) as T;
}

/** Counts environment ids that `value` references: `environmentId` fields and thread links. */
export function collectEnvIds(value: unknown, into: Map<string, number>): void {
  const add = (id: string) => into.set(id, (into.get(id) ?? 0) + 1);
  const walk = (node: unknown, key: string | null): void => {
    if (typeof node === "string") {
      if (key !== null && ENV_KEYS.has(key)) add(node);
      for (const match of node.matchAll(THREAD_LINK)) add(match[1]!);
      return;
    }
    if (Array.isArray(node)) {
      for (const child of node) walk(child, null);
      return;
    }
    if (isPlainObject(node)) {
      for (const [childKey, child] of Object.entries(node)) walk(child, childKey);
    }
  };
  walk(value, null);
}

/** Thread links and JSON `environmentId` fields in raw text, such as a memory file or a JSON column. */
export function collectEnvIdsInText(text: string, into: Map<string, number>): void {
  const add = (id: string) => into.set(id, (into.get(id) ?? 0) + 1);
  for (const match of text.matchAll(THREAD_LINK)) add(match[1]!);
  for (const match of text.matchAll(/"(?:environmentId|targetEnvironmentId)"\s*:\s*"([^"]+)"/g)) {
    add(match[1]!);
  }
}

/** Parses repeated `old=new` flags. */
export function parseEnvMapFlags(
  flags: ReadonlyArray<string>,
): { readonly map: Map<string, string> } | { readonly error: string } {
  const map = new Map<string, string>();
  for (const flag of flags) {
    const [from, to, ...rest] = flag.split("=").map((part) => part.trim());
    if (!from || !to || rest.length > 0) {
      return { error: `--env-map takes OLD_ID=NEW_ID, not "${flag}".` };
    }
    map.set(from, to);
  }
  return { map };
}
