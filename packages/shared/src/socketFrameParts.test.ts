import { describe, expect, it } from "@effect/vitest";
import type * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import * as Queue from "effect/Queue";
import * as Socket from "effect/socket/Socket";

import { joinSocketFrameParts, splitSocketFrame } from "./socketFrameParts.ts";

describe("socketFrameParts", () => {
  it.effect("reassembles split frames and rejects frames exceeding maxFrameBytes", () =>
    Effect.gen(function* () {
      const incoming = yield* Queue.unbounded<Arr.NonEmptyReadonlyArray<string | Uint8Array>>();
      const base = Socket.make({
        reader: Effect.succeed({
          upgrade: () => Effect.die("unused"),
          pull: Queue.take(incoming),
        }),
        writer: Effect.die("unused"),
      });

      const joined = joinSocketFrameParts(base, { maxFrameBytes: 32 });
      const reader = yield* joined.reader;

      const payload = JSON.stringify({ hello: "world!" });
      const parts = splitSocketFrame(payload, 10);
      expect(parts.length).toBeGreaterThan(1);
      yield* Queue.offer(incoming, parts);
      const assembled = yield* reader.pull;
      expect(assembled.at(-1)).toBe(payload);

      // Oversized multi-part stream fails cleanly with SocketError instead of growing unboundedly.
      const huge = splitSocketFrame("x".repeat(64), 16);
      yield* Queue.offer(incoming, huge);
      const failure = yield* Effect.flip(reader.pull);
      expect(Socket.isSocketError(failure)).toBe(true);
      expect(failure.reason._tag).toBe("SocketReadError");

      // After overflow reset, a normal frame passes through uncorrupted.
      yield* Queue.offer(incoming, ['{"ok":true}']);
      expect(yield* reader.pull).toEqual(['{"ok":true}']);
    }).pipe(Effect.scoped),
  );
});
