import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { describe, expect, it } from "@effect/vitest";
import { BotId, ThreadId } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import * as AgyDatabase from "../AgyDatabase.ts";
import * as AgyBotAuditService from "./AgyBotAuditService.ts";

const BOT_ID = BotId.make("bot:audit-1");
const THREAD_ID = ThreadId.make("thread:audit-1");

const testLayer = AgyBotAuditService.layer.pipe(
  Layer.provideMerge(AgyDatabase.layerMemory.pipe(Layer.provide(NodeServices.layer))),
  Layer.provideMerge(NodeCrypto.layer),
);

describe("AgyBotAuditService", () => {
  it.effect(
    "records execution lifecycle, failovers, tools, and paginates with cursors and filters",
    () =>
      Effect.gen(function* () {
        const audit = yield* AgyBotAuditService.AgyBotAuditService;

        const r1 = yield* audit.recordStart({
          id: "exec-1",
          botId: BOT_ID,
          threadId: THREAD_ID,
          runId: "run-1",
          triggerKind: "cron",
          triggerLabel: "Morning digest",
          triggerId: "trig-1",
          modelUsed: "claudeAgent/claude-sonnet-4-6",
          startedAt: "2026-12-07T08:00:00.000Z",
        });
        yield* audit.recordToolInvocation(r1.id, "bot_memory_query", false);
        yield* audit.recordToolInvocation(r1.id, "bot_memory_query", true);
        yield* audit.recordFailover(r1.id, {
          from: "claudeAgent/claude-sonnet-4-6",
          to: "codex/gpt-5.4",
          reason: "rate_limit",
          at: "2026-12-07T08:00:10.000Z",
        });
        const finished1 = yield* audit.recordFinish(r1.id, {
          status: "completed",
          tokensIn: 1200,
          tokensOut: 400,
          cachedTokens: 300,
          estimatedCostUsd: 0.04,
          summary: "Digest posted",
          finishedAt: "2026-12-07T08:00:15.000Z",
        });
        expect(finished1?.durationMs).toBe(15_000);
        expect(finished1?.failoverEvents).toHaveLength(1);
        expect(finished1?.toolsInvoked).toEqual([
          { name: "bot_memory_query", count: 2, errorCount: 1 },
        ]);

        yield* audit.recordStart({
          id: "exec-2",
          botId: BOT_ID,
          threadId: THREAD_ID,
          triggerKind: "redirect",
          triggerLabel: "Redirected by user",
          startedAt: "2026-12-07T09:00:00.000Z",
        });
        yield* audit.recordFinish("exec-2", {
          status: "failed",
          error: "Timeout",
          finishedAt: "2026-12-07T09:00:05.000Z",
        });

        yield* audit.recordStart({
          id: "exec-3",
          botId: BOT_ID,
          threadId: THREAD_ID,
          triggerKind: "manual",
          triggerLabel: "Chat turn",
          startedAt: "2026-12-07T10:00:00.000Z",
        });

        // Paginate limit=2 -> page 1 has exec-3, exec-2; page 2 has exec-1.
        const page1 = yield* audit.list({ botId: BOT_ID, limit: 2 });
        expect(page1.total).toBe(3);
        expect(page1.hasMore).toBe(true);
        expect(page1.nextCursor).not.toBeNull();
        expect(page1.records.map((r) => r.id)).toEqual(["exec-3", "exec-2"]);

        const page2 = yield* audit.list({ botId: BOT_ID, limit: 2, cursor: page1.nextCursor! });
        expect(page2.hasMore).toBe(false);
        expect(page2.nextCursor).toBeNull();
        expect(page2.records.map((r) => r.id)).toEqual(["exec-1"]);

        // Filter by triggerKind & status.
        const redirects = yield* audit.list({
          botId: BOT_ID,
          triggerKind: "redirect",
          status: "failed",
        });
        expect(redirects.records.map((r) => r.id)).toEqual(["exec-2"]);
        expect(redirects.total).toBe(1);

        // Invalid cursor fails cleanly.
        const invalidCursor = yield* Effect.result(
          audit.list({ botId: BOT_ID, cursor: "not-valid-base64-json!!!" }),
        );
        expect(invalidCursor._tag).toBe("Failure");
      }).pipe(Effect.provide(testLayer)),
  );
});
