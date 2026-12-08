// Fork: swarm tools are auto-listed for active/pending swarm threads in both `deferred` and
// `deferred-proxy` modes, while staying hidden from ordinary non-swarm chats.
import { ThreadId } from "@t3tools/contracts";
import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";

import * as McpToolExposure from "../mcp/McpToolExposure.ts";
import * as AgySwarm from "./swarm/AgySwarm.ts";

describe("swarm tool exposure", () => {
  it("hides swarm tools on non-swarm sessions and auto-lists them for swarm threads in both deferred modes", () => {
    const exposure = McpToolExposure.make(
      () => [],
      () => Effect.void,
    );

    const swarmTools = ["t3_swarm", "post_message", "read_board", "swarm_wait"] as const;
    for (const tool of swarmTools) {
      // Non-swarm threads do not pay the swarm tool schema tax in either deferred mode.
      expect(exposure.isListed("session-normal", tool, "deferred-proxy"), tool).toBe(false);
      expect(exposure.isListed("session-normal", tool, "deferred"), tool).toBe(false);
      expect(
        exposure.isListed("session-normal", tool, "deferred-proxy", { includeSwarmTools: false }),
        tool,
      ).toBe(false);

      // Active/pending swarm threads get all 4 swarm tools eagerly in BOTH deferred modes.
      expect(
        exposure.isListed("session-swarm", tool, "deferred-proxy", { includeSwarmTools: true }),
        tool,
      ).toBe(true);
      expect(
        exposure.isListed("session-swarm", tool, "deferred", { includeSwarmTools: true }),
        tool,
      ).toBe(true);
    }

    // Sticky per session: once listed for a swarm session, tools remain listed post-[done] so tools/list never mutates.
    expect(exposure.hasStickySwarmTools("session-swarm")).toBe(true);
    expect(exposure.hasStickySwarmTools("session-normal")).toBe(false);
    for (const tool of swarmTools) {
      expect(
        exposure.isListed("session-swarm", tool, "deferred-proxy", { includeSwarmTools: false }),
        `${tool} sticky proxy`,
      ).toBe(true);
      expect(
        exposure.isListed("session-swarm", tool, "deferred", { includeSwarmTools: false }),
        `${tool} sticky deferred`,
      ).toBe(true);
      expect(
        exposure.isListed("session-fresh", tool, "deferred-proxy", { includeSwarmTools: false }),
        `${tool} fresh non-swarm`,
      ).toBe(false);
    }

    expect(exposure.isListed("session-normal", McpToolExposure.TOOL_CALL, "deferred-proxy")).toBe(
      true,
    );
    expect(exposure.isListed("session-normal", McpToolExposure.TOOL_SEARCH, "deferred-proxy")).toBe(
      true,
    );
    expect(exposure.isListed("session-normal", "preview_open", "deferred-proxy")).toBe(false);
    expect(
      exposure.isListed("session-swarm", "preview_open", "deferred", { includeSwarmTools: true }),
    ).toBe(false);
  });

  it("detects pending /swarm threads via isSwarmThreadOrPending with zero I/O", () => {
    const stateDir = "test-state-dir-exposure";
    const threadId = ThreadId.make("thread:pending-swarm");
    const otherThreadId = ThreadId.make("thread:normal-chat");

    expect(AgySwarm.isSwarmThreadOrPending(stateDir, threadId)).toBe(false);
    expect(AgySwarm.isSwarmThreadOrPending(stateDir, otherThreadId)).toBe(false);

    AgySwarm.rememberPendingSwarmKind(stateDir, threadId, "swarm");
    expect(AgySwarm.isSwarmThreadOrPending(stateDir, threadId)).toBe(true);
    expect(AgySwarm.isSwarmThreadOrPending(stateDir, otherThreadId)).toBe(false);
  });

  it.effect(
    "emits list_changed once for tracked deferred threads starting /swarm mid-chat, and never for brand-new Turn 1 /swarm or deferred-proxy",
    () =>
      Effect.gen(function* () {
        const targets: Array<McpToolExposure.ListChangedTarget | undefined> = [];
        const exposure = McpToolExposure.make(
          () => [
            {
              name: "t3_swarm",
              description: "Manage a T3 Code swarm on a shared board.",
              inputSchema: { type: "object", properties: { action: { type: "string" } } },
            },
            {
              name: "post_message",
              description: "Post on your swarm's board.",
              inputSchema: { type: "object", properties: { text: { type: "string" } } },
            },
            {
              name: "read_board",
              description: "Read your swarm's board.",
              inputSchema: { type: "object", properties: { since: { type: "number" } } },
            },
            {
              name: "swarm_wait",
              description: "Wait for board posts.",
              inputSchema: { type: "object", properties: { timeout: { type: "number" } } },
            },
          ],
          (target) =>
            Effect.sync(() => {
              targets.push(target);
            }),
        );

        const stateDir = "test-state-dir-midchat-list-changed";
        const midChatThreadId = ThreadId.make("thread:midchat-deferred");
        const turn1ThreadId = ThreadId.make("thread:turn1-swarm");
        const notifiedThreads: Array<ThreadId> = [];
        const unsubscribe = AgySwarm.onPendingSwarmKind(stateDir, (tid) => {
          notifiedThreads.push(tid);
        });
        try {
          // Turn 1 brand-new /swarm: rememberPendingSwarmKind fires BEFORE tools/list, so thread is not tracked.
          AgySwarm.rememberPendingSwarmKind(stateDir, turn1ThreadId, "swarm");
          yield* exposure.notifySwarmAvailable(turn1ThreadId);
          expect(targets).toEqual([]);
          expect(
            exposure.isListed("session-turn1", "t3_swarm", "deferred", {
              includeSwarmTools: AgySwarm.isSwarmThreadOrPending(stateDir, turn1ThreadId),
            }),
          ).toBe(true);

          // Turn 2 mid-chat /swarm on an already-open deferred session: tracked on Turn 1, then notified once with thread target.
          exposure.trackDeferredThread(midChatThreadId);
          AgySwarm.rememberPendingSwarmKind(stateDir, midChatThreadId, "swarm");
          expect(notifiedThreads).toEqual([turn1ThreadId, midChatThreadId]);
          yield* exposure.notifySwarmAvailable(midChatThreadId);
          expect(targets).toEqual([{ threadId: midChatThreadId }]);
          // Second notification for the same thread is a no-op once consumed.
          yield* exposure.notifySwarmAvailable(midChatThreadId);
          expect(targets).toEqual([{ threadId: midChatThreadId }]);

          // Dynamic deferred search targets only the requesting provider session.
          yield* exposure.search("session-deferred-a", "post_message", { mode: "deferred" });
          expect(targets).toEqual([
            { threadId: midChatThreadId },
            { providerSessionId: "session-deferred-a" },
          ]);

          // Turn 2 mid-chat /swarm on deferred-proxy: tool_search returns all 4 swarm tools with schemas.
          const proxyResults = yield* exposure.search(
            "session-proxy",
            "t3_swarm post_message read_board swarm_wait",
            { mode: "deferred-proxy" },
          );
          expect(proxyResults.map((tool) => tool.name).toSorted()).toEqual([
            "post_message",
            "read_board",
            "swarm_wait",
            "t3_swarm",
          ]);
          for (const tool of proxyResults) {
            expect(tool.inputSchema).toBeDefined();
          }
          expect(targets).toEqual([
            { threadId: midChatThreadId },
            { providerSessionId: "session-deferred-a" },
          ]);
        } finally {
          unsubscribe();
        }
      }),
  );

  it.effect(
    "freezes deferred-proxy tool exposure across mid-chat /swarm, session rotation, and post-[done]",
    () =>
      Effect.gen(function* () {
        const targets: Array<McpToolExposure.ListChangedTarget | undefined> = [];
        const exposure = McpToolExposure.make(
          () => [],
          (target) =>
            Effect.sync(() => {
              targets.push(target);
            }),
        );

        // 1. Mid-chat /swarm on a tracked deferred-proxy thread MUST NOT emit list_changed or flip 5 -> 9.
        const midChatProxyThread = ThreadId.make("thread:midchat-proxy");
        exposure.trackDeferredThread(midChatProxyThread, "deferred-proxy");
        yield* exposure.notifySwarmAvailable(midChatProxyThread);
        expect(targets).toEqual([]);
        expect(
          exposure.isListed("session-proxy-1", "t3_swarm", "deferred-proxy", {
            threadId: midChatProxyThread,
            includeSwarmTools: true,
          }),
        ).toBe(false);

        // 2. Sticky swarm exposure is keyed by ThreadId so it survives providerSessionId rotation and post-[done].
        const swarmThread = ThreadId.make("thread:sticky-swarm");
        expect(
          exposure.isListed("session-old", "t3_swarm", "deferred-proxy", {
            threadId: swarmThread,
            includeSwarmTools: true,
          }),
        ).toBe(true);
        expect(
          exposure.isListed("session-rotated-after-done", "t3_swarm", "deferred-proxy", {
            threadId: swarmThread,
            includeSwarmTools: false,
          }),
        ).toBe(true);

        // 3. Explicit pinnedIncludeSwarmTools overrides dynamic flags unconditionally (e.g. from persisted sessionPrefixProfile).
        const pinnedFalseThread = ThreadId.make("thread:pinned-false");
        expect(
          exposure.isListed("session-pinned-false", "t3_swarm", "deferred-proxy", {
            threadId: pinnedFalseThread,
            includeSwarmTools: true,
            pinnedIncludeSwarmTools: false,
          }),
        ).toBe(false);
        const pinnedTrueThread = ThreadId.make("thread:pinned-true");
        expect(
          exposure.isListed("session-pinned-true", "t3_swarm", "deferred-proxy", {
            threadId: pinnedTrueThread,
            includeSwarmTools: false,
            pinnedIncludeSwarmTools: true,
          }),
        ).toBe(true);
      }),
  );
});
