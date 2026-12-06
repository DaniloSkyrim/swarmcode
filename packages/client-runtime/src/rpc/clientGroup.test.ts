import {
  ORCHESTRATION_V2_WS_METHODS,
  OrchestrationV2ThreadShell,
  ThreadId,
} from "@t3tools/contracts";
import * as Predicate from "effect/Predicate";
import { RpcSchema } from "effect/rpc";
import * as Schema from "effect/Schema";
import { describe, expect, it } from "vite-plus/test";

import { v2ThreadShell } from "../state/orchestrationV2TestFixtures.ts";
import { createWsRpcClientGroup, WsRpcClientGroup } from "./clientGroup.ts";

const shellSuccess = WsRpcClientGroup.requests.get(
  ORCHESTRATION_V2_WS_METHODS.subscribeShell,
)!.successSchema;
if (!RpcSchema.isStreamSchema(shellSuccess)) throw new Error("subscribeShell must stream");
// The chunk decoder RpcClient derives from the rpc's stream schema.
const decodeChunk = Schema.decodeUnknownSync(
  Schema.toCodecJson(Schema.NonEmptyArray(shellSuccess.success)),
);
const threadCodec = Schema.toCodecJson(OrchestrationV2ThreadShell);
const encodeThread = Schema.encodeSync(threadCodec);
const decodeThread = Schema.decodeUnknownSync(threadCodec);

// A fresh object per call, like each socket message.
const wireThread = (thread: Partial<OrchestrationV2ThreadShell>) =>
  structuredClone(encodeThread({ ...v2ThreadShell, ...thread }));

function decodeThreadUpdated(thread: unknown) {
  const [item] = decodeChunk([{ kind: "thread.updated", sequence: 1, location: "active", thread }]);
  return Predicate.hasProperty(item, "thread") ? item.thread : undefined;
}

describe("WsRpcClientGroup shell stream", () => {
  it("reuses the decoded thread only while the payload is identical and valid", () => {
    const id = ThreadId.make("thread-remembered");
    const first = decodeThreadUpdated(wireThread({ id }));
    expect(first).toEqual(decodeThread(wireThread({ id })));
    expect(decodeThreadUpdated(wireThread({ id }))).toBe(first);

    const renamed = decodeThreadUpdated(wireThread({ id, title: "Renamed" }));
    expect(renamed).not.toBe(first);
    expect(renamed).toEqual(decodeThread(wireThread({ id, title: "Renamed" })));

    expect(() => decodeThreadUpdated({ id })).toThrow();
  });

  it("isolates per-session decoder caches across distinct client groups sharing a ThreadId", () => {
    const id = ThreadId.make("thread-shared-id");
    const makeDecoder = () => {
      const group = createWsRpcClientGroup();
      const schema = group.requests.get(ORCHESTRATION_V2_WS_METHODS.subscribeShell)!.successSchema;
      if (!RpcSchema.isStreamSchema(schema)) throw new Error("subscribeShell must stream");
      const decode = Schema.decodeUnknownSync(
        Schema.toCodecJson(Schema.NonEmptyArray(schema.success)),
      );
      return (thread: unknown) => {
        const [item] = decode([
          { kind: "thread.updated", sequence: 1, location: "active", thread },
        ]);
        return Predicate.hasProperty(item, "thread") ? item.thread : undefined;
      };
    };
    const decodeEnvA = makeDecoder();
    const decodeEnvB = makeDecoder();

    const firstA = decodeEnvA(wireThread({ id, title: "Env A" }));
    const firstB = decodeEnvB(wireThread({ id, title: "Env B" }));
    // Second decode on Env A still hits Env A's cache even though Env B decoded the same ThreadId.
    expect(decodeEnvA(wireThread({ id, title: "Env A" }))).toBe(firstA);
    expect(decodeEnvB(wireThread({ id, title: "Env B" }))).toBe(firstB);
    expect(firstA).not.toBe(firstB);
  });
});
