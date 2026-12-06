import { describe, expect, it } from "@effect/vitest";
import { EnvironmentId } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Option from "effect/Option";

import { createEnvironmentQueryStore, hashQueryKey } from "./queryCache.ts";

describe("createEnvironmentQueryStore", () => {
  const envA = EnvironmentId.make("env-a");
  const envB = EnvironmentId.make("env-b");

  it.effect("serves memory hits immediately and survives cold reloads from disk", () =>
    Effect.gen(function* () {
      const files = new Map<string, string>();
      let reads = 0;
      const backend = {
        readFile: async (path: string) => {
          reads += 1;
          return files.get(path);
        },
        writeFile: async (path: string, contents: string) => {
          files.set(path, contents);
        },
      };

      const first = createEnvironmentQueryStore(backend);
      yield* first.store.save(envA, '["pull-requests","list"]', '{"entries":[1]}');
      const memoryHit = yield* first.store.load(envA, '["pull-requests","list"]');
      expect(memoryHit).toEqual(Option.some('{"entries":[1]}'));
      expect(reads).toBe(0);

      // Simulate a cold restart with a fresh in-memory cache over the same disk files.
      const reopened = createEnvironmentQueryStore(backend);
      const diskHit = yield* reopened.store.load(envA, '["pull-requests","list"]');
      expect(diskHit).toEqual(Option.some('{"entries":[1]}'));
      expect(reads).toBe(1);
    }),
  );

  it.effect("clears only the target environment and ignores corrupt or mismatched files", () =>
    Effect.gen(function* () {
      const files = new Map<string, string>();
      const queryStore = createEnvironmentQueryStore({
        readFile: async (path) => files.get(path),
        writeFile: async (path, contents) => {
          files.set(path, contents);
        },
      });

      yield* queryStore.store.save(envA, "key-1", "payload-a");
      yield* queryStore.store.save(envB, "key-1", "payload-b");

      queryStore.clearEnvironment(envA);
      files.clear();

      expect(yield* queryStore.store.load(envA, "key-1")).toEqual(Option.none());
      expect(yield* queryStore.store.load(envB, "key-1")).toEqual(Option.some("payload-b"));

      // Corrupt disk payload returns None safely.
      const key = "corrupt-key";
      files.set(`${encodeURIComponent(envA)}/queries/${hashQueryKey(key)}.json`, "{bad json");
      expect(yield* queryStore.store.load(envA, key)).toEqual(Option.none());

      // Mismatched envelope key returns None safely (protects against hash collisions).
      files.set(
        `${encodeURIComponent(envA)}/queries/${hashQueryKey(key)}.json`,
        JSON.stringify({ key: "different-key", payload: "wrong" }),
      );
      expect(yield* queryStore.store.load(envA, key)).toEqual(Option.none());
    }),
  );

  it.effect(
    "does not overwrite newer in-memory saves or resurrect cleared environments during in-flight disk loads",
    () =>
      Effect.gen(function* () {
        let releaseRead: ((value: string | undefined) => void) | undefined;
        const files = new Map<string, string>();
        const queryStore = createEnvironmentQueryStore({
          readFile: () =>
            new Promise<string | undefined>((resolve) => {
              releaseRead = resolve;
            }),
          writeFile: async (path, contents) => {
            files.set(path, contents);
          },
        });

        const loadFiber = yield* Effect.forkChild(queryStore.store.load(envA, "k1"));
        yield* Effect.yieldNow;
        yield* queryStore.store.save(envA, "k1", "fresh-payload");
        releaseRead?.(JSON.stringify({ key: "k1", payload: "stale-disk-payload" }));
        const loaded = yield* Fiber.join(loadFiber);
        expect(loaded).toEqual(Option.some("fresh-payload"));
        expect(yield* queryStore.store.load(envA, "k1")).toEqual(Option.some("fresh-payload"));

        // Clear while readFile is in flight must return Option.none().
        const loadAfterClear = yield* Effect.forkChild(queryStore.store.load(envA, "k2"));
        yield* Effect.yieldNow;
        queryStore.clearEnvironment(envA);
        releaseRead?.(JSON.stringify({ key: "k2", payload: "deleted-env-payload" }));
        const clearedResult = yield* Fiber.join(loadAfterClear);
        expect(clearedResult).toEqual(Option.none());
      }),
  );
});
