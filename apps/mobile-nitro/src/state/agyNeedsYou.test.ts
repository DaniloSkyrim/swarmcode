import { createAgyNeedsYouEnvironmentAtoms } from "@t3tools/client-runtime/state/agy-needs-you";
import { BotId, EnvironmentId, ThreadId, type AgyNeedsYouItem } from "@t3tools/contracts";
import * as Layer from "effect/Layer";
import { Atom, AtomRegistry } from "effect/reactivity";
import { describe, expect, it, vi } from "vite-plus/test";

vi.mock("../connection/runtime.ts", () => ({
  connectionAtomRuntime: Atom.runtime(Layer.empty),
  serverConfigOptions: {},
}));

import {
  AGY_NEEDS_YOU_FILTER_TABS,
  agyNeedsYouEnvironment,
  applyAgyNeedsYouDelta,
  buildNeedsYouTabFilter,
  computeOpenNeedsYouCount,
  countForNeedsYouTab,
  EMPTY_NEEDS_YOU_STATE,
  filterNeedsYouByTab,
  formatNeedsYouBadge,
  groupNeedsYouByTab,
  needsYouEnvironmentIdsKey,
  summarizeNeedsYouTabCounts,
  type ScopedNeedsYouItem,
} from "./agyNeedsYou.ts";

const envA = EnvironmentId.make("env-alpha");
const envB = EnvironmentId.make("env-beta");

function makeScopedItem(
  overrides: Partial<AgyNeedsYouItem> & {
    readonly id: string;
    readonly environmentId?: EnvironmentId;
  },
): ScopedNeedsYouItem {
  const { environmentId = envA, id, ...itemOverrides } = overrides;
  return {
    environmentId,
    id,
    kind: "approval",
    source: "bot",
    priority: "normal",
    status: "open",
    title: `Item ${id}`,
    summary: `Summary for ${id}`,
    detail: null,
    botId: BotId.make("bot-1"),
    swarmId: null,
    threadId: ThreadId.make("thread-1"),
    memberName: null,
    quickActions: [],
    snoozedUntil: null,
    createdAt: "2026-04-02T12:00:00.000Z",
    updatedAt: "2026-04-02T12:00:00.000Z",
    ...itemOverrides,
  } as ScopedNeedsYouItem;
}

describe("agyNeedsYou filter, grouping, and count helpers", () => {
  const sampleItems: readonly ScopedNeedsYouItem[] = [
    makeScopedItem({
      id: "ny-approval",
      kind: "approval",
      source: "bot",
      priority: "critical",
      status: "open",
      title: "Approve production deploy",
      createdAt: "2026-04-02T10:00:00.000Z",
    }),
    makeScopedItem({
      id: "ny-auth",
      kind: "auth_handoff",
      source: "bot",
      priority: "high",
      status: "open",
      title: "Complete GitHub OAuth 2FA",
      createdAt: "2026-04-02T11:00:00.000Z",
    }),
    makeScopedItem({
      id: "ny-failure",
      kind: "failure_alert",
      source: "swarm",
      priority: "critical",
      status: "open",
      botId: BotId.make("bot-recruited"),
      swarmId: "swarm-42",
      title: "Worker hit provider rate limit",
      createdAt: "2026-04-02T12:00:00.000Z",
    }),
    makeScopedItem({
      id: "ny-deliverable",
      kind: "deliverable_review",
      source: "swarm",
      priority: "normal",
      status: "open",
      swarmId: "swarm-42",
      environmentId: envB,
      title: "Review landed PR diff",
      createdAt: "2026-04-02T13:00:00.000Z",
    }),
    makeScopedItem({
      id: "ny-question",
      kind: "question",
      source: "bot",
      priority: "normal",
      status: "open",
      title: "Clarify retry timeout",
      createdAt: "2026-04-02T09:00:00.000Z",
    }),
    makeScopedItem({
      id: "ny-snoozed",
      kind: "approval",
      source: "bot",
      priority: "high",
      status: "snoozed",
      snoozedUntil: "2026-04-03T12:00:00.000Z",
      title: "Snoozed approval",
    }),
    makeScopedItem({
      id: "ny-resolved",
      kind: "deliverable_review",
      source: "swarm",
      priority: "normal",
      status: "resolved",
      title: "Already reviewed",
    }),
    makeScopedItem({
      id: "ny-dismissed",
      kind: "failure_alert",
      source: "bot",
      priority: "normal",
      status: "dismissed",
      title: "Dismissed alert",
    }),
  ];

  it("covers every filter tab and maps each to the right NeedsYouFilterOptions", () => {
    expect(AGY_NEEDS_YOU_FILTER_TABS).toEqual([
      "all",
      "approval",
      "question",
      "auth_handoff",
      "failure_alert",
      "deliverable_review",
      "bot",
      "swarm",
      "snoozed",
      "history",
    ]);

    expect(buildNeedsYouTabFilter("all")).toEqual({ bucket: "open" });
    expect(buildNeedsYouTabFilter("approval", "  deploy ")).toEqual({
      bucket: "open",
      kind: "approval",
      query: "deploy",
    });
    expect(buildNeedsYouTabFilter("bot")).toEqual({ bucket: "open", source: "bot" });
    expect(buildNeedsYouTabFilter("swarm")).toEqual({ bucket: "open", source: "swarm" });
    expect(buildNeedsYouTabFilter("snoozed")).toEqual({ bucket: "snoozed" });
    expect(buildNeedsYouTabFilter("history")).toEqual({ bucket: "history" });
  });

  it("filters, groups, and sorts deterministically across every tab and search query", () => {
    const allOpen = filterNeedsYouByTab(sampleItems, "all");
    // Critical items come first (newest critical first), then high, then normal (newest first).
    expect(allOpen.map((item) => item.id)).toEqual([
      "ny-failure",
      "ny-approval",
      "ny-auth",
      "ny-deliverable",
      "ny-question",
    ]);

    expect(filterNeedsYouByTab(sampleItems, "approval").map((i) => i.id)).toEqual(["ny-approval"]);
    expect(filterNeedsYouByTab(sampleItems, "question").map((i) => i.id)).toEqual(["ny-question"]);
    expect(filterNeedsYouByTab(sampleItems, "auth_handoff").map((i) => i.id)).toEqual(["ny-auth"]);
    expect(filterNeedsYouByTab(sampleItems, "failure_alert").map((i) => i.id)).toEqual([
      "ny-failure",
    ]);
    expect(filterNeedsYouByTab(sampleItems, "deliverable_review").map((i) => i.id)).toEqual([
      "ny-deliverable",
    ]);
    expect(filterNeedsYouByTab(sampleItems, "bot").map((i) => i.id)).toEqual([
      "ny-approval",
      "ny-auth",
      "ny-question",
    ]);
    expect(filterNeedsYouByTab(sampleItems, "swarm").map((i) => i.id)).toEqual([
      "ny-failure",
      "ny-deliverable",
    ]);
    expect(filterNeedsYouByTab(sampleItems, "snoozed").map((i) => i.id)).toEqual(["ny-snoozed"]);
    expect(filterNeedsYouByTab(sampleItems, "history").map((i) => i.id)).toEqual([
      "ny-dismissed",
      "ny-resolved",
    ]);

    const groupedSearch = groupNeedsYouByTab(sampleItems, "all", "github");
    expect(groupedSearch.sorted.map((i) => i.id)).toEqual(["ny-auth"]);
    expect(groupedSearch.byKind.auth_handoff).toHaveLength(1);
    expect(groupedSearch.counts.open).toBe(1);
  });

  it("summarizes tab counts accurately without inflating badges with snoozed or history items", () => {
    const counts = summarizeNeedsYouTabCounts(sampleItems);
    expect(countForNeedsYouTab(counts, "all")).toBe(5);
    expect(countForNeedsYouTab(counts, "approval")).toBe(1);
    expect(countForNeedsYouTab(counts, "question")).toBe(1);
    expect(countForNeedsYouTab(counts, "auth_handoff")).toBe(1);
    expect(countForNeedsYouTab(counts, "failure_alert")).toBe(1);
    expect(countForNeedsYouTab(counts, "deliverable_review")).toBe(1);
    // Swarm item carrying botId still counts under swarm source, not bot source.
    expect(countForNeedsYouTab(counts, "bot")).toBe(3);
    expect(countForNeedsYouTab(counts, "swarm")).toBe(2);
    expect(countForNeedsYouTab(counts, "snoozed")).toBe(1);
    expect(countForNeedsYouTab(counts, "history")).toBe(2);
    expect(counts.critical).toBe(2);
  });

  it("computes and formats live tab badge counts cleanly", () => {
    expect(computeOpenNeedsYouCount(sampleItems)).toBe(5);
    expect(computeOpenNeedsYouCount({ openCount: 12 })).toBe(12);
    expect(computeOpenNeedsYouCount({ openCount: -3 })).toBe(0);

    expect(formatNeedsYouBadge(0)).toBeUndefined();
    expect(formatNeedsYouBadge(-1)).toBeUndefined();
    expect(formatNeedsYouBadge(Number.NaN)).toBeUndefined();
    expect(formatNeedsYouBadge(1)).toBe("1");
    expect(formatNeedsYouBadge(99)).toBe("99");
    expect(formatNeedsYouBadge(100)).toBe("99+");
    expect(formatNeedsYouBadge(250)).toBe("99+");
  });
});

describe("agyNeedsYou delta stream and atom wiring", () => {
  it("applies full and incremental deltas and deduplicates environment keys", () => {
    expect(needsYouEnvironmentIdsKey([envB, envA, envB])).toBe(
      needsYouEnvironmentIdsKey([envA, envB]),
    );

    const item1 = makeScopedItem({ id: "ny-1", status: "open" });
    const hydrated = applyAgyNeedsYouDelta(EMPTY_NEEDS_YOU_STATE, {
      seq: 1,
      fullSnapshot: true,
      upserts: [item1],
      removedIds: [],
      openCount: 1,
      criticalCount: 0,
    });
    expect(hydrated.items.size).toBe(1);
    expect(hydrated.openCount).toBe(1);

    const noop = applyAgyNeedsYouDelta(hydrated, {
      seq: 1,
      fullSnapshot: false,
      upserts: [],
      removedIds: [],
      openCount: 1,
      criticalCount: 0,
    });
    expect(noop).toBe(hydrated);

    const removed = applyAgyNeedsYouDelta(hydrated, {
      seq: 2,
      fullSnapshot: false,
      upserts: [],
      removedIds: ["ny-1"],
      openCount: 0,
      criticalCount: 0,
    });
    expect(removed.items.size).toBe(0);
    expect(removed.openCount).toBe(0);
  });

  it("exposes all Needs You atoms and guarded commands and skips offline alwaysOn:false machines", () => {
    expect(typeof agyNeedsYouEnvironment.needsYou).toBe("function");
    expect(typeof agyNeedsYouEnvironment.needsYouAcross).toBe("function");

    const commands = [
      agyNeedsYouEnvironment.resolve,
      agyNeedsYouEnvironment.snooze,
      agyNeedsYouEnvironment.unsnooze,
      agyNeedsYouEnvironment.dismiss,
      agyNeedsYouEnvironment.reopen,
    ];
    for (const command of commands) {
      expect(typeof command.run).toBe("function");
      expect(typeof command.permissionAtom).toBe("function");
    }

    const registry = AtomRegistry.make();
    const emptyAcross = registry.get(
      agyNeedsYouEnvironment.needsYouAcross(needsYouEnvironmentIdsKey([])),
    );
    expect(emptyAcross).toEqual({ items: [], openCount: 0, criticalCount: 0 });

    // Verify offline non-alwaysOn filtering behavior with explicit config & connection atoms.
    const testRuntime = Atom.runtime(Layer.empty) as unknown as Parameters<
      typeof createAgyNeedsYouEnvironmentAtoms
    >[0];
    const isolated = createAgyNeedsYouEnvironmentAtoms(testRuntime, {
      serverConfigValueAtom: () => Atom.make({ environment: { alwaysOn: false } }),
      connectionStateAtom: () => Atom.make({ phase: "disconnected" }),
    });
    const skippedOffline = registry.get(isolated.needsYouAcross(needsYouEnvironmentIdsKey([envA])));
    expect(skippedOffline).toEqual({ items: [], openCount: 0, criticalCount: 0 });
  });
});
