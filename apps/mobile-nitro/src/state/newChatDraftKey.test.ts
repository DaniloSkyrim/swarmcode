import { describe, expect, it } from "@effect/vitest";
import { EnvironmentId, ThreadId } from "@t3tools/contracts";
import { vi } from "vite-plus/test";

vi.mock("../platform/native.ts", () => ({
  t3Platform: () => ({
    readCacheFile: async () => undefined,
    writeCacheFile: async () => undefined,
  }),
}));

import {
  clearComposerDraft,
  clearComposerDraftsEnvironment,
  readComposerDraft,
  setComposerDraftText,
} from "./composerDrafts.ts";
import { newChatDraftKey, resolveComposerDraftKey } from "./newChatDraftKey.ts";

describe("newChatDraftKey & resolveComposerDraftKey", () => {
  it("resolves explicit new-chat draft keys independently of environment while keeping thread refs scoped", () => {
    const envA = EnvironmentId.make("env-a");
    const envB = EnvironmentId.make("env-b");
    const threadId = ThreadId.make("draft-thread-1");

    const key = newChatDraftKey(threadId);
    expect(key).toBe("new-chat:draft-thread-1");
    expect(resolveComposerDraftKey(key)).toBe(key);
    expect(resolveComposerDraftKey({ environmentId: envA, threadId })).toBe("env-a:draft-thread-1");
    expect(resolveComposerDraftKey({ environmentId: envB, threadId })).toBe("env-b:draft-thread-1");
  });

  it("preserves pre-populated new-chat prompts across environment switches and environment cleanup", async () => {
    const envA = EnvironmentId.make("env-a");
    const threadId = ThreadId.make("draft-thread-2");
    const key = newChatDraftKey(threadId);

    setComposerDraftText(key, "Review PR #42");
    expect(readComposerDraft(key).text).toBe("Review PR #42");
    expect(readComposerDraft(resolveComposerDraftKey({ environmentId: envA, threadId })).text).toBe(
      "",
    );

    await clearComposerDraftsEnvironment(envA);
    expect(readComposerDraft(key).text).toBe("Review PR #42");

    clearComposerDraft(key);
    expect(readComposerDraft(key).text).toBe("");
  });
});
