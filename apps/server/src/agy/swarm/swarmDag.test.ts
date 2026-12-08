import { assert, it } from "@effect/vitest";
import type { AgySwarmMemberName, AgySwarmTaskGraph } from "@t3tools/contracts";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";

import {
  applyDagMutation,
  computeDagProgressPercent,
  detectDagCycle,
  detectOwnershipDrift,
  globPatternsOverlap,
  matchesOwnershipPattern,
} from "./swarmDag.ts";

const NOW = "2026-12-07T12:00:00.000Z";
const name = (s: string) => s as AgySwarmMemberName;

it("detects glob-aware ownership overlaps accurately across globs, prefixes, and exact files", () => {
  assert.isTrue(globPatternsOverlap("apps/web/src/**", "apps/web/src/components/Board.tsx"));
  assert.isTrue(globPatternsOverlap("apps/web/src", "apps/web/src/index.ts"));
  assert.isTrue(globPatternsOverlap("*.ts", "apps/server/src/index.ts"));
  assert.isTrue(globPatternsOverlap("apps/web/*.ts", "apps/web/foo.ts"));
  assert.isTrue(globPatternsOverlap("apps/{web,mobile}/src/**", "apps/mobile/src/App.tsx"));
  assert.isTrue(globPatternsOverlap("apps/**/swarm*.ts", "apps/server/src/agy/swarmDag.ts"));

  assert.isFalse(globPatternsOverlap("*.ts", "*.tsx"));
  assert.isFalse(globPatternsOverlap("apps/web/*.ts", "apps/web/sub/foo.ts"));
  assert.isFalse(globPatternsOverlap("apps/web/src/a.ts", "apps/web/src/b.ts"));
  assert.isFalse(globPatternsOverlap("apps/web/src", "apps/web/src-old/a.ts"));
  assert.isFalse(globPatternsOverlap("apps/server/**", "apps/web/**"));

  // POSIX segment normalization (interior "." and "..") and non-matching empty pattern
  assert.isTrue(globPatternsOverlap("apps/server/foo/../src/a.ts", "apps/server/src/a.ts"));
  assert.isTrue(globPatternsOverlap("apps/server/./src/a.ts", "apps/server/src/a.ts"));
  assert.isTrue(globPatternsOverlap("././apps/server/src/a.ts", "apps/server/src/a.ts"));
  assert.isFalse(globPatternsOverlap("", "apps/server/src/a.ts"));
  assert.isFalse(globPatternsOverlap("   ", "apps/server/src/a.ts"));
  assert.isFalse(matchesOwnershipPattern("apps/server/src/a.ts", ""));
  assert.deepStrictEqual(
    detectOwnershipDrift(["apps/server/src/a.ts"], ["apps/server/foo/../src/**"]),
    [],
  );
});

it("detects out-of-scope ownership drift from git diff file lists", () => {
  assert.isTrue(
    matchesOwnershipPattern("apps/server/src/agy/swarmDag.ts", "apps/server/src/agy/**"),
  );
  assert.isFalse(matchesOwnershipPattern("apps/web/src/App.tsx", "apps/server/src/agy/**"));

  const drift = detectOwnershipDrift(
    [
      "apps/server/src/agy/swarmDag.ts",
      "apps/web/src/App.tsx",
      "packages/contracts/src/agy.ts",
      "apps/web/src/App.tsx",
    ],
    ["apps/server/src/agy/**", "packages/contracts/src/agy.ts"],
  );
  assert.deepStrictEqual(drift, ["apps/web/src/App.tsx"]);
});

it("rejects DAG cycles, self-dependencies, and unknown dependencies", () => {
  const cycle = detectDagCycle([
    { id: "a", dependsOn: ["c"] },
    { id: "b", dependsOn: ["a"] },
    { id: "c", dependsOn: ["b"] },
  ]);
  assert.isNotNull(cycle);
  assert.strictEqual(cycle![0], cycle![cycle!.length - 1]);

  const ws = new Map<string, "inherit" | "worktree">();
  const selfDep = applyDagMutation(
    null,
    { kind: "upsert_node", node: { id: "a", title: "Self", dependsOn: ["a"] } },
    ws,
    NOW,
  );
  assert.isFalse(selfDep.ok);

  const unknownDep = applyDagMutation(
    null,
    { kind: "upsert_node", node: { id: "a", title: "Missing", dependsOn: ["ghost"] } },
    ws,
    NOW,
  );
  assert.isFalse(unknownDep.ok);

  const init = applyDagMutation(
    null,
    {
      kind: "replace_dag",
      nodes: [
        { id: "a", title: "A", dependsOn: [] },
        { id: "b", title: "B", dependsOn: ["a"] },
      ],
    },
    ws,
    NOW,
  );
  assert.isTrue(init.ok);
  const cycMut = applyDagMutation(
    init.ok ? init.dag : null,
    { kind: "upsert_node", node: { id: "a", title: "A", dependsOn: ["b"] } },
    ws,
    NOW,
  );
  assert.isFalse(cycMut.ok);
  if (!cycMut.ok) assert.include(cycMut.error, "cycle");
});

it("auto-transitions pending->ready on upstream done and blocks/auto-unblocks on failure", () => {
  const ws = new Map<string, "inherit" | "worktree">([
    ["w1", "worktree"],
    ["w2", "worktree"],
  ]);
  let dag: AgySwarmTaskGraph | null = null;

  const r1 = applyDagMutation(
    dag,
    {
      kind: "replace_dag",
      nodes: [
        { id: "n1", title: "Contracts", owner: name("w1"), owns: ["packages/contracts/**"] },
        {
          id: "n2",
          title: "Server",
          owner: name("w2"),
          dependsOn: ["n1"],
          owns: ["apps/server/**"],
        },
        { id: "n3", title: "UI", dependsOn: ["n2"], owns: ["apps/web/**"] },
      ],
    },
    ws,
    NOW,
  );
  assert.isTrue(r1.ok);
  dag = r1.ok ? r1.dag : null;
  assert.strictEqual(dag!.nodes.find((n) => n.id === "n1")?.status, "ready");
  assert.strictEqual(dag!.nodes.find((n) => n.id === "n2")?.status, "pending");
  assert.strictEqual(dag!.progressPercent, 0);

  // Upstream fails -> downstream pending auto-blocks
  const rFail = applyDagMutation(
    dag,
    { kind: "update_status", nodeId: "n1", status: "failed" },
    ws,
    NOW,
  );
  assert.isTrue(rFail.ok);
  dag = rFail.ok ? rFail.dag : null;
  assert.strictEqual(dag!.nodes.find((n) => n.id === "n2")?.status, "blocked");
  assert.include(dag!.nodes.find((n) => n.id === "n2")?.blockedReason ?? "", "n1");

  // Upstream fixed to done -> downstream auto-unblocks to ready
  const rDone = applyDagMutation(
    dag,
    { kind: "update_status", nodeId: "n1", status: "done", verificationEvidence: "typecheck ok" },
    ws,
    NOW,
  );
  assert.isTrue(rDone.ok);
  dag = rDone.ok ? rDone.dag : null;
  assert.strictEqual(dag!.nodes.find((n) => n.id === "n2")?.status, "ready");
  assert.isUndefined(dag!.nodes.find((n) => n.id === "n2")?.blockedReason);
  assert.strictEqual(dag!.nodes.find((n) => n.id === "n1")?.verificationEvidence, "typecheck ok");
  assert.strictEqual(dag!.progressPercent, 33);
});

it("marks ownership conflicts resolvedByWorktree according to workspace isolation and computes weighted progress", () => {
  const sharedWs = new Map<string, "inherit" | "worktree">([
    ["a", "inherit"],
    ["b", "inherit"],
  ]);
  const resShared = applyDagMutation(
    null,
    {
      kind: "replace_dag",
      nodes: [
        { id: "t1", title: "T1", owner: name("a"), owns: ["apps/server/src/**"] },
        { id: "t2", title: "T2", owner: name("b"), owns: ["apps/server/src/ws.ts"] },
      ],
    },
    sharedWs,
    NOW,
  );
  assert.isTrue(resShared.ok);
  assert.lengthOf(resShared.ok ? resShared.dag.ownershipConflicts : [], 1);
  assert.isFalse(resShared.ok ? resShared.dag.ownershipConflicts[0]!.resolvedByWorktree : true);

  const isolatedWs = new Map<string, "inherit" | "worktree">([
    ["a", "worktree"],
    ["b", "worktree"],
  ]);
  const resIso = applyDagMutation(
    resShared.ok ? resShared.dag : null,
    { kind: "reassign", nodeId: "t2", owner: name("b") },
    isolatedWs,
    NOW,
  );
  assert.isTrue(resIso.ok);
  assert.isTrue(resIso.ok ? resIso.dag.ownershipConflicts[0]!.resolvedByWorktree : false);

  // Worktree worker + inherit helper sharing the exact same physical worktreePath is NOT isolated
  const helperWs = new Map<string, "inherit" | "worktree">([
    ["a", "worktree"],
    ["b", "inherit"],
  ]);
  const samePhysicalPath = new Map<string, string | null>([
    ["a", "/repo/.t3/worktrees/wt-a"],
    ["b", "/repo/.t3/worktrees/wt-a"],
  ]);
  const resSharedHelper = applyDagMutation(
    resShared.ok ? resShared.dag : null,
    { kind: "reassign", nodeId: "t2", owner: name("b") },
    helperWs,
    NOW,
    { memberWorktreePaths: samePhysicalPath },
  );
  assert.isTrue(resSharedHelper.ok);
  assert.isFalse(
    resSharedHelper.ok ? resSharedHelper.dag.ownershipConflicts[0]!.resolvedByWorktree : true,
  );

  // Distinct physical paths (worktree vs root inherit) ARE isolated
  const distinctPhysicalPaths = new Map<string, string | null>([
    ["a", "/repo/.t3/worktrees/wt-a"],
    ["b", null],
  ]);
  const resDistinct = applyDagMutation(
    resShared.ok ? resShared.dag : null,
    { kind: "reassign", nodeId: "t2", owner: name("b") },
    helperWs,
    NOW,
    { memberWorktreePaths: distinctPhysicalPaths },
  );
  assert.isTrue(resDistinct.ok);
  assert.isTrue(resDistinct.ok ? resDistinct.dag.ownershipConflicts[0]!.resolvedByWorktree : false);

  // Weighted progress: done=1.0, review=0.8, in_progress=0.4, cancelled excluded
  assert.strictEqual(
    computeDagProgressPercent([
      { status: "done" },
      { status: "review" },
      { status: "in_progress" },
      { status: "pending" },
      { status: "cancelled" },
    ]),
    Math.round(((1 + 0.8 + 0.4) / 4) * 100),
  );
  assert.strictEqual(computeDagProgressPercent([{ status: "done" }, { status: "cancelled" }]), 100);
});

it("supports unblock and remove_node mutations cleanly", () => {
  const ws = new Map<string, "inherit" | "worktree">();
  const base = applyDagMutation(
    null,
    {
      kind: "replace_dag",
      nodes: [
        { id: "a", title: "A", status: "done" },
        {
          id: "b",
          title: "B",
          dependsOn: ["a"],
          status: "blocked",
          blockedReason: "waiting on spec",
        },
        { id: "c", title: "C", dependsOn: ["b"] },
      ],
    },
    ws,
    NOW,
  );
  assert.isTrue(base.ok);

  const unblocked = applyDagMutation(
    base.ok ? base.dag : null,
    { kind: "unblock", nodeId: "b", note: "spec approved" },
    ws,
    NOW,
  );
  assert.isTrue(unblocked.ok);
  assert.strictEqual(
    unblocked.ok ? unblocked.dag.nodes.find((n) => n.id === "b")?.status : "",
    "ready",
  );

  const removed = applyDagMutation(
    unblocked.ok ? unblocked.dag : null,
    { kind: "remove_node", nodeId: "b" },
    ws,
    NOW,
  );
  assert.isTrue(removed.ok);
  assert.deepStrictEqual(
    removed.ok ? removed.dag.nodes.find((n) => n.id === "c")?.dependsOn : ["x"],
    [],
  );
  assert.strictEqual(
    removed.ok ? removed.dag.nodes.find((n) => n.id === "c")?.status : "",
    "ready",
  );
});

it("preserves exact ownership matching semantics across literals, prefixes, braces, and globs", () => {
  // Exact file and directory prefix matching
  assert.isTrue(matchesOwnershipPattern("apps/web/src", "apps/web/src"));
  assert.isTrue(matchesOwnershipPattern("apps/web/src/index.ts", "apps/web/src"));
  assert.isTrue(matchesOwnershipPattern("apps/web/src", "apps/web/src/**"));
  assert.isTrue(matchesOwnershipPattern("apps/web/src/a/b.ts", "apps/web/src/**"));
  assert.isFalse(matchesOwnershipPattern("apps/web/src-old/a.ts", "apps/web/src"));
  assert.isFalse(matchesOwnershipPattern("apps/web/src-old/a.ts", "apps/web/src/**"));

  // Mid, leading, and multiple ** globs + ? single-char wildcard
  assert.isTrue(matchesOwnershipPattern("apps/swarmDag.ts", "apps/**/swarm*.ts"));
  assert.isTrue(matchesOwnershipPattern("apps/server/src/agy/swarmDag.ts", "apps/**/swarm*.ts"));
  assert.isFalse(matchesOwnershipPattern("apps-old/swarmDag.ts", "apps/**/swarm*.ts"));
  assert.isTrue(matchesOwnershipPattern("foo.ts", "*.ts"));
  assert.isTrue(matchesOwnershipPattern("a/b/foo.ts", "*.ts"));
  assert.isFalse(matchesOwnershipPattern("a/b/foo.tsx", "*.ts"));
  assert.isTrue(matchesOwnershipPattern("apps/web/a1.ts", "apps/web/a?.ts"));
  assert.isFalse(matchesOwnershipPattern("apps/web/a12.ts", "apps/web/a?.ts"));
  assert.isTrue(matchesOwnershipPattern("a/b/c", "a/**/**/c"));
  assert.isTrue(matchesOwnershipPattern("a/c", "a/**/**/c"));
  assert.isTrue(matchesOwnershipPattern("apps/web/src/a.ts", "**/src/**"));
  assert.isTrue(matchesOwnershipPattern("src", "**/src/**"));

  // Braces, root wildcards, Windows separators, and empty inputs
  assert.isTrue(matchesOwnershipPattern("apps\\mobile\\src\\App.tsx", "apps/{web,mobile}/src/**"));
  assert.isTrue(matchesOwnershipPattern("anything/file.ts", "."));
  assert.isTrue(matchesOwnershipPattern("anything/file.ts", "**"));
  assert.isTrue(matchesOwnershipPattern("anything/file.ts", "*"));
  assert.isFalse(matchesOwnershipPattern("", "*"));
  assert.isFalse(matchesOwnershipPattern("   ", "**"));
  assert.deepStrictEqual(detectOwnershipDrift(["a.ts", "b/c.ts"], ["."]), []);

  // Segment-level wildcard overlaps via 1D rolling DP
  assert.isTrue(globPatternsOverlap("apps/server/foo*bar.ts", "apps/server/foo123bar.ts"));
  assert.isTrue(globPatternsOverlap("apps/server/*bar.ts", "apps/server/foo*.ts"));
  assert.isFalse(globPatternsOverlap("apps/server/foo?.ts", "apps/server/foo12.ts"));
});

it.live("audits ownership drift across 25,000+ changed paths in under 100ms", () =>
  Effect.gen(function* () {
    const owns = [
      "apps/server/src/agy/swarm/AgySwarm.ts",
      "apps/server/src/agy/swarm/**",
      "apps/{web,desktop}/src/components/swarm/**",
      "packages/**/swarm*.ts",
    ];
    const changedFiles: string[] = [];
    for (let i = 0; i < 26_000; i++) {
      if (i % 100 === 0) {
        changedFiles.push(`apps/server/src/agy/swarm/mod-${i}.ts`);
      } else if (i % 100 === 1) {
        changedFiles.push(`packages/contracts/src/nested/swarmTypes${i}.ts`);
      } else {
        changedFiles.push(`apps/marketing/public/assets/deep/dir-${i % 50}/file-${i}.woff2`);
      }
    }

    const startNs = yield* Clock.currentTimeNanos;
    const drifted = detectOwnershipDrift(changedFiles, owns);
    const endNs = yield* Clock.currentTimeNanos;
    const elapsedMs = Number(endNs - startNs) / 1e6;

    assert.strictEqual(drifted.length, 26_000 - 260 * 2);
    assert.isBelow(
      elapsedMs,
      100,
      `detectOwnershipDrift over 26,000 paths took ${elapsedMs.toFixed(1)}ms (expected < 100ms)`,
    );
  }),
);
