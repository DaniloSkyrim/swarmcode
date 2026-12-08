// Pure Swarm v2 Task DAG validation, glob-aware ownership conflict detection,
// automatic dependency state transitions, drift auditing, and weighted progress calculation.
import type {
  AgySwarmDagMutation,
  AgySwarmDagNodeInput,
  AgySwarmMemberName,
  AgySwarmOwnershipConflict,
  AgySwarmTaskGraph,
  AgySwarmTaskNode,
  AgySwarmTaskNodeStatus,
} from "@t3tools/contracts";

const PROGRESS_WEIGHT_DONE = 1;
const PROGRESS_WEIGHT_REVIEW = 0.8;
const PROGRESS_WEIGHT_IN_PROGRESS = 0.4;
const AUTO_DEP_BLOCK_PREFIX = "Blocked by upstream dependency:";
const MAX_BRACE_EXPANSIONS = 16;

export type DagMutationOutcome =
  | { readonly ok: true; readonly dag: AgySwarmTaskGraph; readonly message: string }
  | { readonly ok: false; readonly error: string };

function normalizeOwnershipPattern(raw: string): string {
  const trimmed = raw.trim();
  if (trimmed.length === 0) return "";
  if (
    !trimmed.includes("\\") &&
    !trimmed.includes("//") &&
    !trimmed.startsWith("/") &&
    !trimmed.endsWith("/") &&
    !trimmed.startsWith("./") &&
    !trimmed.includes("/./") &&
    !trimmed.endsWith("/.") &&
    !trimmed.startsWith("../") &&
    !trimmed.includes("/../") &&
    !trimmed.endsWith("/..")
  ) {
    return trimmed;
  }
  const unix = trimmed.replaceAll("\\", "/");
  const resolved: string[] = [];
  for (const seg of unix.split("/")) {
    if (seg === "" || seg === ".") continue;
    if (seg === "..") {
      if (
        resolved.length > 0 &&
        resolved[resolved.length - 1] !== ".." &&
        resolved[resolved.length - 1] !== "**"
      ) {
        resolved.pop();
      } else {
        resolved.push("..");
      }
    } else {
      resolved.push(seg);
    }
  }
  if (resolved.length === 0) {
    // Non-empty inputs like "." or "./" or "a/.." collapse to repository root.
    return ".";
  }
  return resolved.join("/");
}

function normalizePhysicalPath(raw: string | null | undefined): string | null {
  if (raw === null || raw === undefined) return null;
  const trimmed = raw.trim();
  if (trimmed.length === 0) return null;
  const normalized = trimmed.replaceAll("\\", "/").replace(/\/+$/u, "");
  return /^[a-zA-Z]:\//u.test(normalized) ? normalized.toLowerCase() : normalized;
}

function hasGlobMeta(pattern: string): boolean {
  return /[*?{}]/u.test(pattern);
}

function expandBraces(pattern: string): string[] {
  const open = pattern.indexOf("{");
  if (open === -1) return [pattern];
  let depth = 0;
  let close = -1;
  for (let i = open; i < pattern.length; i++) {
    const ch = pattern[i];
    if (ch === "{") depth += 1;
    else if (ch === "}") {
      depth -= 1;
      if (depth === 0) {
        close = i;
        break;
      }
    }
  }
  if (close === -1) return [pattern];
  const prefix = pattern.slice(0, open);
  const body = pattern.slice(open + 1, close);
  const suffix = pattern.slice(close + 1);
  const parts: string[] = [];
  let start = 0;
  let nested = 0;
  for (let i = 0; i < body.length; i++) {
    const ch = body[i];
    if (ch === "{") nested += 1;
    else if (ch === "}") nested -= 1;
    else if (ch === "," && nested === 0) {
      parts.push(body.slice(start, i));
      start = i + 1;
    }
  }
  parts.push(body.slice(start));
  const out: string[] = [];
  for (const part of parts) {
    for (const expanded of expandBraces(`${prefix}${part}${suffix}`)) {
      out.push(expanded);
      if (out.length >= MAX_BRACE_EXPANSIONS) return out;
    }
  }
  return out;
}

/** Exact O(|a|*|b|) check whether two single path-segment glob patterns (*, ?) intersect. */
function segmentPatternsOverlap(a: string, b: string): boolean {
  if (a === b) return true;
  if (!a.includes("*") && !a.includes("?") && !b.includes("*") && !b.includes("?")) {
    return false;
  }
  const m = a.length;
  const n = b.length;
  let next = new Uint8Array(n + 1);
  let curr = new Uint8Array(n + 1);
  next[n] = 1;
  for (let j = n - 1; j >= 0; j--) {
    if (b[j] === "*") next[j] = next[j + 1]!;
  }
  for (let i = m - 1; i >= 0; i--) {
    const ca = a[i]!;
    curr.fill(0);
    if (ca === "*") curr[n] = next[n]!;
    for (let j = n - 1; j >= 0; j--) {
      const cb = b[j]!;
      if (ca === "*" && cb === "*") {
        curr[j] = next[j]! | curr[j + 1]! | next[j + 1]!;
      } else if (ca === "*") {
        curr[j] = next[j]! | curr[j + 1]!;
      } else if (cb === "*") {
        curr[j] = curr[j + 1]! | next[j]!;
      } else if (ca === "?" || cb === "?" || ca === cb) {
        curr[j] = next[j + 1]!;
      }
    }
    const tmp = next;
    next = curr;
    curr = tmp;
  }
  return next[0] === 1;
}

/** Segment-level glob intersection where `**` matches zero or more path segments. */
function segmentSequencesOverlap(
  segsA: ReadonlyArray<string>,
  segsB: ReadonlyArray<string>,
): boolean {
  const m = segsA.length;
  const n = segsB.length;
  const dp: boolean[][] = Array.from({ length: m + 1 }, () =>
    Array.from({ length: n + 1 }, () => false),
  );
  dp[m]![n] = true;
  for (let i = m - 1; i >= 0; i--) {
    if (segsA[i] === "**") dp[i]![n] = dp[i + 1]![n]!;
  }
  for (let j = n - 1; j >= 0; j--) {
    if (segsB[j] === "**") dp[m]![j] = dp[m]![j + 1]!;
  }
  for (let i = m - 1; i >= 0; i--) {
    for (let j = n - 1; j >= 0; j--) {
      const sa = segsA[i]!;
      const sb = segsB[j]!;
      if (sa === "**" && sb === "**") {
        dp[i]![j] = dp[i + 1]![j]! || dp[i]![j + 1]! || dp[i + 1]![j + 1]!;
      } else if (sa === "**") {
        dp[i]![j] = dp[i + 1]![j]! || dp[i]![j + 1]!;
      } else if (sb === "**") {
        dp[i]![j] = dp[i]![j + 1]! || dp[i + 1]![j]!;
      } else if (dp[i + 1]![j + 1]! && segmentPatternsOverlap(sa, sb)) {
        dp[i]![j] = true;
      }
    }
  }
  return dp[0]![0]!;
}

function toPatternVariants(rawPattern: string): ReadonlyArray<ReadonlyArray<string>> {
  const normalized = normalizeOwnershipPattern(rawPattern);
  if (normalized === "") {
    return [];
  }
  if (normalized === "." || normalized === "**" || normalized === "*") {
    return [["**"]];
  }
  const expanded = expandBraces(normalized);
  const variants: Array<ReadonlyArray<string>> = [];
  for (const candidate of expanded) {
    const clean = normalizeOwnershipPattern(candidate);
    if (clean === "") {
      continue;
    }
    if (clean === "." || clean === "**" || clean === "*") {
      variants.push(["**"]);
      continue;
    }
    const segs = clean.split("/").filter((s) => s.length > 0);
    if (!clean.includes("/") && hasGlobMeta(clean)) {
      // Bare filename globs like `*.ts` match matching basenames at any directory depth.
      variants.push(["**", ...segs]);
      continue;
    }
    if (!hasGlobMeta(clean)) {
      // Literal paths match both exact file and directory prefix (`dir` overlaps `dir/file.ts`).
      variants.push(segs);
      variants.push([...segs, "**"]);
      continue;
    }
    variants.push(segs);
  }
  return variants;
}

/**
 * Glob-aware ownership pattern overlap check supporting exact paths, directory prefixes,
 * single-segment wildcards (`*.ts`, `apps/web/*.tsx`), recursive globs (`apps/web/src/**`),
 * `?`, and `{a,b}` brace groups.
 */
export function globPatternsOverlap(patternA: string, patternB: string): boolean {
  const variantsA = toPatternVariants(patternA);
  const variantsB = toPatternVariants(patternB);
  for (const segsA of variantsA) {
    for (const segsB of variantsB) {
      if (segmentSequencesOverlap(segsA, segsB)) {
        return true;
      }
    }
  }
  return false;
}

interface CompiledOwnershipMatcher {
  readonly matchAll: boolean;
  readonly exactPaths: ReadonlySet<string>;
  readonly dirPrefixes: ReadonlyArray<string>;
  readonly regexes: ReadonlyArray<RegExp>;
}

function hasSegmentWildcard(seg: string): boolean {
  return seg.includes("*") || seg.includes("?");
}

function escapeGlobSegmentToRegExp(seg: string): string {
  const compact = seg.replace(/\*+/gu, "*");
  let out = "";
  for (let i = 0; i < compact.length; i++) {
    const ch = compact[i]!;
    if (ch === "*") {
      out += "[^/]*";
    } else if (ch === "?") {
      out += "[^/]";
    } else if (/[.+^${}()|[\]\\]/u.test(ch)) {
      out += `\\${ch}`;
    } else {
      out += ch;
    }
  }
  return out;
}

function compileSegmentSequenceToRegExp(collapsed: ReadonlyArray<string>): RegExp {
  let pattern = "^";
  for (let i = 0; i < collapsed.length; i++) {
    const seg = collapsed[i]!;
    if (seg === "**") {
      if (i === 0) {
        pattern += "(?:.+/)?";
      } else if (i === collapsed.length - 1) {
        pattern += "(?:/.+)?";
      } else {
        pattern += "/(?:.+/)?";
      }
    } else {
      if (i > 0 && collapsed[i - 1] !== "**") {
        pattern += "/";
      }
      pattern += escapeGlobSegmentToRegExp(seg);
    }
  }
  pattern += "$";
  return new RegExp(pattern, "su");
}

function compileOwnershipPatterns(patterns: ReadonlyArray<string>): CompiledOwnershipMatcher {
  const exactPaths = new Set<string>();
  const dirPrefixSet = new Set<string>();
  const regexes: RegExp[] = [];

  for (const rawPattern of patterns) {
    const variants = toPatternVariants(rawPattern);
    for (const segs of variants) {
      if (segs.length === 0) continue;
      const collapsed: string[] = [];
      for (const seg of segs) {
        if (seg === "**" && collapsed[collapsed.length - 1] === "**") continue;
        collapsed.push(seg);
      }
      if (collapsed.length === 1 && collapsed[0] === "**") {
        return { matchAll: true, exactPaths, dirPrefixes: [], regexes: [] };
      }
      const last = collapsed[collapsed.length - 1]!;
      if (
        collapsed.length >= 2 &&
        last === "**" &&
        collapsed.slice(0, -1).every((seg) => seg !== "**" && !hasSegmentWildcard(seg))
      ) {
        const prefix = collapsed.slice(0, -1).join("/");
        exactPaths.add(prefix);
        dirPrefixSet.add(`${prefix}/`);
        continue;
      }
      if (collapsed.every((seg) => seg !== "**" && !hasSegmentWildcard(seg))) {
        exactPaths.add(collapsed.join("/"));
        continue;
      }
      regexes.push(compileSegmentSequenceToRegExp(collapsed));
    }
  }

  return {
    matchAll: false,
    exactPaths,
    dirPrefixes: Array.from(dirPrefixSet),
    regexes,
  };
}

function matchesCompiledOwnership(cleanFile: string, matcher: CompiledOwnershipMatcher): boolean {
  if (cleanFile.length === 0) return false;
  if (matcher.matchAll) return true;
  if (matcher.exactPaths.has(cleanFile)) return true;
  for (let i = 0; i < matcher.dirPrefixes.length; i++) {
    if (cleanFile.startsWith(matcher.dirPrefixes[i]!)) return true;
  }
  for (let i = 0; i < matcher.regexes.length; i++) {
    if (matcher.regexes[i]!.test(cleanFile)) return true;
  }
  return false;
}

/** Tests whether a concrete repository-relative file path falls under an ownership pattern. */
export function matchesOwnershipPattern(filePath: string, pattern: string): boolean {
  const cleanFile = normalizeOwnershipPattern(filePath);
  if (cleanFile.length === 0) return false;
  return matchesCompiledOwnership(cleanFile, compileOwnershipPatterns([pattern]));
}

/**
 * Post-turn ownership drift audit: given files reported by `git diff --name-only`,
 * returns those outside the member's declared `owns[]` patterns.
 */
export function detectOwnershipDrift(
  changedFiles: ReadonlyArray<string>,
  owns: ReadonlyArray<string>,
): ReadonlyArray<string> {
  if (owns.length === 0 || changedFiles.length === 0) return [];
  const matcher = compileOwnershipPatterns(owns);
  if (matcher.matchAll) return [];
  const drifted: string[] = [];
  const seen = new Set<string>();
  for (const rawFile of changedFiles) {
    const file = normalizeOwnershipPattern(rawFile);
    if (file.length === 0 || seen.has(file)) continue;
    seen.add(file);
    if (!matchesCompiledOwnership(file, matcher)) {
      drifted.push(file);
    }
  }
  return drifted;
}

/**
 * Detects a cycle in DAG nodes via 3-color DFS.
 * Returns the cycle path (e.g. `["a", "b", "a"]`) when found, or `null` when acyclic.
 */
export function detectDagCycle(
  nodes: ReadonlyArray<Pick<AgySwarmTaskNode, "id" | "dependsOn">>,
): ReadonlyArray<string> | null {
  const byId = new Map<string, Pick<AgySwarmTaskNode, "id" | "dependsOn">>();
  for (const node of nodes) byId.set(node.id, node);

  // 0 = unvisited, 1 = visiting (on active DFS stack), 2 = visited
  const color = new Map<string, 0 | 1 | 2>();
  const stack: string[] = [];

  const dfs = (id: string): ReadonlyArray<string> | null => {
    color.set(id, 1);
    stack.push(id);
    const node = byId.get(id);
    if (node !== undefined) {
      for (const depId of node.dependsOn) {
        if (!byId.has(depId)) continue;
        const depColor = color.get(depId) ?? 0;
        if (depColor === 1) {
          const cycleStart = stack.indexOf(depId);
          return [...stack.slice(cycleStart), depId];
        }
        if (depColor === 0) {
          const found = dfs(depId);
          if (found !== null) return found;
        }
      }
    }
    stack.pop();
    color.set(id, 2);
    return null;
  };

  for (const node of nodes) {
    if ((color.get(node.id) ?? 0) === 0) {
      const cycle = dfs(node.id);
      if (cycle !== null) return cycle;
    }
  }
  return null;
}

function validateDagStructure(
  nodes: ReadonlyArray<Pick<AgySwarmTaskNode, "id" | "dependsOn">>,
): { readonly ok: true } | { readonly ok: false; readonly error: string } {
  const ids = new Set<string>();
  for (const node of nodes) {
    if (ids.has(node.id)) {
      return { ok: false, error: `Duplicate DAG task node id "${node.id}".` };
    }
    ids.add(node.id);
  }
  for (const node of nodes) {
    for (const depId of node.dependsOn) {
      if (depId === node.id) {
        return { ok: false, error: `Task node "${node.id}" cannot depend on itself.` };
      }
      if (!ids.has(depId)) {
        return {
          ok: false,
          error: `Task node "${node.id}" depends on unknown node "${depId}".`,
        };
      }
    }
  }
  const cycle = detectDagCycle(nodes);
  if (cycle !== null) {
    return { ok: false, error: `Task DAG contains a cycle: ${cycle.join(" -> ")}.` };
  }
  return { ok: true };
}

/** Reconciles dependency-driven node statuses (pending<->ready and auto-block/unblock on dep failure). */
function reconcileDagStates(
  nodes: ReadonlyArray<AgySwarmTaskNode>,
): ReadonlyArray<AgySwarmTaskNode> {
  const working: AgySwarmTaskNode[] = nodes.map((node) => ({ ...node }));
  const maxIterations = Math.max(1, working.length + 1);

  for (let iteration = 0; iteration < maxIterations; iteration++) {
    let changed = false;
    const byId = new Map<string, AgySwarmTaskNode>();
    for (const node of working) byId.set(node.id, node);

    for (let i = 0; i < working.length; i++) {
      const node = working[i]!;
      const depNodes = node.dependsOn
        .map((id) => byId.get(id))
        .filter((dep): dep is AgySwarmTaskNode => dep !== undefined);
      const failedDeps = depNodes.filter(
        (dep) => dep.status === "failed" || dep.status === "cancelled",
      );
      const allDepsDone = depNodes.every((dep) => dep.status === "done");
      const isAutoDepBlocked =
        node.status === "blocked" &&
        node.blockedReason !== undefined &&
        node.blockedReason.startsWith(AUTO_DEP_BLOCK_PREFIX);

      if (node.status === "pending" || node.status === "ready") {
        if (failedDeps.length > 0) {
          const reason = `${AUTO_DEP_BLOCK_PREFIX} ${failedDeps.map((d) => `${d.id} (${d.status})`).join(", ")}`;
          working[i] = { ...node, status: "blocked", blockedReason: reason };
          changed = true;
        } else if (allDepsDone && node.status === "pending") {
          const { blockedReason: _cleared, ...rest } = node;
          working[i] = { ...rest, status: "ready" };
          changed = true;
        } else if (!allDepsDone && node.status === "ready") {
          working[i] = { ...node, status: "pending" };
          changed = true;
        }
      } else if (isAutoDepBlocked) {
        if (failedDeps.length > 0) {
          const reason = `${AUTO_DEP_BLOCK_PREFIX} ${failedDeps.map((d) => `${d.id} (${d.status})`).join(", ")}`;
          if (node.blockedReason !== reason) {
            working[i] = { ...node, blockedReason: reason };
            changed = true;
          }
        } else {
          const { blockedReason: _cleared, ...rest } = node;
          working[i] = { ...rest, status: allDepsDone ? "ready" : "pending" };
          changed = true;
        }
      }
    }
    if (!changed) break;
  }

  return working;
}

/** Computes ownership conflicts across active DAG nodes owned by distinct members. */
function detectOwnershipConflicts(
  nodes: ReadonlyArray<AgySwarmTaskNode>,
  memberWorkspaces: ReadonlyMap<string, "inherit" | "worktree">,
  memberWorktreePaths?: ReadonlyMap<string, string | null>,
): ReadonlyArray<AgySwarmOwnershipConflict> {
  const active = nodes.filter(
    (node) =>
      node.status !== "done" &&
      node.status !== "cancelled" &&
      node.owner !== null &&
      node.owns.length > 0,
  );
  const conflicts: AgySwarmOwnershipConflict[] = [];
  const seenKeys = new Set<string>();

  for (let i = 0; i < active.length; i++) {
    const a = active[i]!;
    for (let j = i + 1; j < active.length; j++) {
      const b = active[j]!;
      if (a.owner === null || b.owner === null || a.owner === b.owner) continue;
      const wsA = memberWorkspaces.get(a.owner) ?? "inherit";
      const wsB = memberWorkspaces.get(b.owner) ?? "inherit";
      const hasBothPaths =
        memberWorktreePaths !== undefined &&
        memberWorktreePaths.has(a.owner) &&
        memberWorktreePaths.has(b.owner);
      const resolvedByWorktree = hasBothPaths
        ? normalizePhysicalPath(memberWorktreePaths.get(a.owner)) !==
          normalizePhysicalPath(memberWorktreePaths.get(b.owner))
        : wsA === "worktree" && wsB === "worktree";

      for (const pathA of a.owns) {
        for (const pathB of b.owns) {
          if (!globPatternsOverlap(pathA, pathB)) continue;
          const dedupeKey = [a.id, b.id, pathA, pathB].join("\0");
          if (seenKeys.has(dedupeKey)) continue;
          seenKeys.add(dedupeKey);
          conflicts.push({
            pathA,
            pathB,
            taskIds: [a.id, b.id],
            owners: [a.owner, b.owner],
            resolvedByWorktree,
          });
        }
      }
    }
  }
  return conflicts;
}

/**
 * Exact weighted DAG progress calculation matching `packages/client-runtime/src/agy/selectors.ts`
 * (`done=1.0`, `review=0.8`, `in_progress=0.4` over active non-cancelled nodes).
 */
export function computeDagProgressPercent(
  nodes: ReadonlyArray<Pick<AgySwarmTaskNode, "status">>,
  isSwarmDone = false,
): number {
  let doneNodes = 0;
  let reviewNodes = 0;
  let inProgressNodes = 0;
  let cancelledNodes = 0;

  for (const node of nodes) {
    switch (node.status) {
      case "done":
        doneNodes += 1;
        break;
      case "review":
        reviewNodes += 1;
        break;
      case "in_progress":
        inProgressNodes += 1;
        break;
      case "cancelled":
        cancelledNodes += 1;
        break;
    }
  }

  const activeNodes = nodes.length - cancelledNodes;
  if (activeNodes <= 0) {
    return isSwarmDone ? 100 : 0;
  }
  if (doneNodes === activeNodes) {
    return 100;
  }
  const weighted =
    doneNodes * PROGRESS_WEIGHT_DONE +
    reviewNodes * PROGRESS_WEIGHT_REVIEW +
    inProgressNodes * PROGRESS_WEIGHT_IN_PROGRESS;
  const rounded = Math.round((weighted / activeNodes) * 100);
  return Math.min(99, Math.max(0, rounded));
}

function buildNodeFromInput(
  input: AgySwarmDagNodeInput,
  existing: AgySwarmTaskNode | undefined,
  nowIso: string,
): AgySwarmTaskNode {
  const status: AgySwarmTaskNodeStatus = input.status ?? existing?.status ?? "pending";
  const owner: AgySwarmMemberName | null =
    input.owner !== undefined ? input.owner : (existing?.owner ?? null);
  const botId =
    input.botId === undefined ? existing?.botId : input.botId === null ? undefined : input.botId;
  const dependsOn =
    input.dependsOn !== undefined
      ? [...new Set(input.dependsOn.map((id) => id.trim()).filter((id) => id.length > 0))]
      : [...(existing?.dependsOn ?? [])];
  const owns =
    input.owns !== undefined
      ? [...new Set(input.owns.map((p) => p.trim()).filter((p) => p.length > 0))]
      : [...(existing?.owns ?? [])];
  const startedAt =
    existing?.startedAt ?? (status === "in_progress" || status === "review" ? nowIso : undefined);
  const completedAt =
    status === "done" || status === "failed" || status === "cancelled"
      ? (existing?.completedAt ?? nowIso)
      : undefined;
  const description = input.description !== undefined ? input.description : existing?.description;
  const deliverable = input.deliverable !== undefined ? input.deliverable : existing?.deliverable;
  const worktreeBranch =
    input.worktreeBranch !== undefined ? input.worktreeBranch : existing?.worktreeBranch;
  const blockedReason =
    input.blockedReason !== undefined ? input.blockedReason : existing?.blockedReason;
  const verificationEvidence =
    input.verificationEvidence !== undefined
      ? input.verificationEvidence
      : existing?.verificationEvidence;
  const stage = input.stage !== undefined ? input.stage : existing?.stage;

  return {
    id: input.id.trim(),
    title: input.title.trim(),
    ...(description === undefined ? {} : { description }),
    status,
    owner,
    ...(botId === undefined ? {} : { botId }),
    dependsOn,
    owns,
    ...(deliverable === undefined ? {} : { deliverable }),
    ...(worktreeBranch === undefined ? {} : { worktreeBranch }),
    ...(blockedReason === undefined ? {} : { blockedReason }),
    ...(verificationEvidence === undefined ? {} : { verificationEvidence }),
    ...(stage === undefined ? {} : { stage }),
    ...(startedAt === undefined ? {} : { startedAt }),
    ...(completedAt === undefined ? {} : { completedAt }),
  };
}

export function buildTaskGraph(
  nodes: ReadonlyArray<AgySwarmTaskNode>,
  memberWorkspaces: ReadonlyMap<string, "inherit" | "worktree">,
  isSwarmDone = false,
  memberWorktreePaths?: ReadonlyMap<string, string | null>,
): AgySwarmTaskGraph {
  const reconciled = reconcileDagStates(nodes);
  const ownershipConflicts = detectOwnershipConflicts(
    reconciled,
    memberWorkspaces,
    memberWorktreePaths,
  );
  const progressPercent = computeDagProgressPercent(reconciled, isSwarmDone);
  return {
    nodes: [...reconciled],
    ownershipConflicts: [...ownershipConflicts],
    progressPercent,
  };
}

/**
 * Applies a structured `AgySwarmDagMutation` to the current Task DAG, enforcing acyclic
 * dependency structure, auto-unblocking ready nodes, recomputing glob-aware ownership
 * conflicts, and computing weighted `progressPercent`.
 */
export function applyDagMutation(
  currentDag: AgySwarmTaskGraph | null | undefined,
  mutation: AgySwarmDagMutation,
  memberWorkspaces: ReadonlyMap<string, "inherit" | "worktree">,
  nowIso: string,
  options?: {
    readonly isSwarmDone?: boolean;
    readonly memberWorktreePaths?: ReadonlyMap<string, string | null>;
  },
): DagMutationOutcome {
  const currentNodes: AgySwarmTaskNode[] = [...(currentDag?.nodes ?? [])];
  let nextNodes: AgySwarmTaskNode[];
  let message: string;

  switch (mutation.kind) {
    case "upsert_node": {
      const idx = currentNodes.findIndex((node) => node.id === mutation.node.id);
      const existing = idx === -1 ? undefined : currentNodes[idx];
      const nextNode = buildNodeFromInput(mutation.node, existing, nowIso);
      nextNodes =
        idx === -1
          ? [...currentNodes, nextNode]
          : currentNodes.map((node, i) => (i === idx ? nextNode : node));
      message =
        idx === -1
          ? `Added DAG task "${nextNode.id}" (${nextNode.title}).`
          : `Updated DAG task "${nextNode.id}" (${nextNode.title}).`;
      break;
    }

    case "update_status": {
      const idx = currentNodes.findIndex((node) => node.id === mutation.nodeId);
      if (idx === -1) {
        return { ok: false, error: `DAG task node "${mutation.nodeId}" not found.` };
      }
      const existing = currentNodes[idx]!;
      const nextBlockedReason =
        mutation.blockedReason === undefined
          ? mutation.status === "blocked"
            ? existing.blockedReason
            : undefined
          : mutation.blockedReason === null
            ? undefined
            : mutation.blockedReason;
      const nextEvidence =
        mutation.verificationEvidence === undefined
          ? existing.verificationEvidence
          : mutation.verificationEvidence === null
            ? undefined
            : mutation.verificationEvidence;
      const startedAt =
        existing.startedAt ??
        (mutation.status === "in_progress" || mutation.status === "review" ? nowIso : undefined);
      const completedAt =
        mutation.status === "done" ||
        mutation.status === "failed" ||
        mutation.status === "cancelled"
          ? (existing.completedAt ?? nowIso)
          : undefined;
      const {
        blockedReason: _oldBlocked,
        verificationEvidence: _oldEv,
        startedAt: _oldStart,
        completedAt: _oldDone,
        ...base
      } = existing;
      const updated: AgySwarmTaskNode = {
        ...base,
        status: mutation.status,
        ...(nextBlockedReason === undefined ? {} : { blockedReason: nextBlockedReason }),
        ...(nextEvidence === undefined ? {} : { verificationEvidence: nextEvidence }),
        ...(startedAt === undefined ? {} : { startedAt }),
        ...(completedAt === undefined ? {} : { completedAt }),
      };
      nextNodes = currentNodes.map((node, i) => (i === idx ? updated : node));
      message = `Task "${updated.id}" status set to ${updated.status}.`;
      break;
    }

    case "reassign": {
      const idx = currentNodes.findIndex((node) => node.id === mutation.nodeId);
      if (idx === -1) {
        return { ok: false, error: `DAG task node "${mutation.nodeId}" not found.` };
      }
      const existing = currentNodes[idx]!;
      const { botId: _oldBotId, ...rest } = existing;
      const nextBotId =
        mutation.botId === undefined
          ? existing.botId
          : mutation.botId === null
            ? undefined
            : mutation.botId;
      const updated: AgySwarmTaskNode = {
        ...rest,
        owner: mutation.owner,
        ...(nextBotId === undefined ? {} : { botId: nextBotId }),
      };
      nextNodes = currentNodes.map((node, i) => (i === idx ? updated : node));
      message =
        mutation.owner === null
          ? `Unassigned DAG task "${updated.id}".`
          : `Reassigned DAG task "${updated.id}" to @${mutation.owner}.`;
      break;
    }

    case "unblock": {
      const idx = currentNodes.findIndex((node) => node.id === mutation.nodeId);
      if (idx === -1) {
        return { ok: false, error: `DAG task node "${mutation.nodeId}" not found.` };
      }
      const existing = currentNodes[idx]!;
      const byId = new Map(currentNodes.map((node) => [node.id, node]));
      const failedDeps = existing.dependsOn
        .map((id) => byId.get(id))
        .filter(
          (dep): dep is AgySwarmTaskNode =>
            dep !== undefined && (dep.status === "failed" || dep.status === "cancelled"),
        );
      if (failedDeps.length > 0) {
        return {
          ok: false,
          error: `Cannot unblock "${existing.id}" while upstream dependency ${failedDeps.map((d) => `"${d.id}" (${d.status})`).join(", ")} is unresolved.`,
        };
      }
      const allDepsDone = existing.dependsOn.every((id) => byId.get(id)?.status === "done");
      const { blockedReason: _oldBlocked, ...rest } = existing;
      const nextVerification =
        mutation.note && mutation.note.trim().length > 0
          ? existing.verificationEvidence
            ? `${existing.verificationEvidence}\nUnblocked: ${mutation.note.trim()}`
            : `Unblocked: ${mutation.note.trim()}`
          : existing.verificationEvidence;
      const updated: AgySwarmTaskNode = {
        ...rest,
        status: allDepsDone ? "ready" : "pending",
        ...(nextVerification === undefined ? {} : { verificationEvidence: nextVerification }),
      };
      nextNodes = currentNodes.map((node, i) => (i === idx ? updated : node));
      message = `Unblocked DAG task "${updated.id}" (now ${updated.status}).`;
      break;
    }

    case "remove_node": {
      const exists = currentNodes.some((node) => node.id === mutation.nodeId);
      if (!exists) {
        return { ok: false, error: `DAG task node "${mutation.nodeId}" not found.` };
      }
      nextNodes = currentNodes
        .filter((node) => node.id !== mutation.nodeId)
        .map((node) =>
          node.dependsOn.includes(mutation.nodeId)
            ? { ...node, dependsOn: node.dependsOn.filter((id) => id !== mutation.nodeId) }
            : node,
        );
      message = `Removed DAG task "${mutation.nodeId}".`;
      break;
    }

    case "replace_dag": {
      const existingById = new Map(currentNodes.map((node) => [node.id, node]));
      nextNodes = mutation.nodes.map((nodeInput) =>
        buildNodeFromInput(nodeInput, existingById.get(nodeInput.id), nowIso),
      );
      message = `Replaced Task DAG with ${nextNodes.length} node(s).`;
      break;
    }
  }

  const validation = validateDagStructure(nextNodes);
  if (!validation.ok) {
    return validation;
  }

  const dag = buildTaskGraph(
    nextNodes,
    memberWorkspaces,
    options?.isSwarmDone === true,
    options?.memberWorktreePaths,
  );
  return { ok: true, dag, message };
}
