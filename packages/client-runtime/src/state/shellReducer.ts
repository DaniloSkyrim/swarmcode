import type {
  OrchestrationProjectShell,
  OrchestrationV2ShellSnapshot,
  OrchestrationV2ShellStreamItem,
  OrchestrationV2ThreadShell,
  OrchestrationV2ThreadShellPatch,
} from "@t3tools/contracts";
import { sameData } from "./sameData.ts";

export function sameThreadPullRequests(
  left: OrchestrationV2ThreadShell["pullRequests"],
  right: OrchestrationV2ThreadShell["pullRequests"],
): boolean {
  return left === right || sameData(left, right);
}

/**
 * Links are compared apart from the rest of the row because a deferred snapshot arrives without
 * them; such a row keeps its links until they fill in.
 */
export function reuseUnchangedThreadShells(
  previous: OrchestrationV2ShellSnapshot | null,
  next: OrchestrationV2ShellSnapshot,
): OrchestrationV2ShellSnapshot {
  if (previous === null || previous.threads.length === 0) return next;
  const previousById = new Map(previous.threads.map((thread) => [thread.id, thread] as const));
  let changed = false;
  const threads = next.threads.map((thread) => {
    const prior = previousById.get(thread.id);
    if (prior === undefined) return thread;
    const candidate =
      thread.pullRequests === undefined && prior.pullRequests !== undefined
        ? { ...thread, pullRequests: prior.pullRequests }
        : thread;
    const retained = sameData(prior, candidate) ? prior : candidate;
    if (retained !== thread) changed = true;
    return retained;
  });
  return changed ? { ...next, threads } : next;
}

// WeakMap hint recording when a shell delta (or batch of deltas) replaced thread rows in place,
// avoiding strong retention and multi-env/multi-event clobbering while giving downstream atoms O(K) updates.
interface ShellThreadsReplacementHint {
  readonly previous: WeakRef<ReadonlyArray<OrchestrationV2ThreadShell>>;
  readonly indices: ReadonlyArray<number>;
}

const shellThreadsReplacements = new WeakMap<
  ReadonlyArray<OrchestrationV2ThreadShell>,
  ShellThreadsReplacementHint
>();

export function getShellThreadsReplacementIndices(
  previous: ReadonlyArray<OrchestrationV2ThreadShell>,
  next: ReadonlyArray<OrchestrationV2ThreadShell>,
): ReadonlyArray<number> | undefined {
  const hint = shellThreadsReplacements.get(next);
  return hint !== undefined && hint.previous.deref() === previous ? hint.indices : undefined;
}

function recordShellThreadsReplacements(
  previous: ReadonlyArray<OrchestrationV2ThreadShell>,
  next: ReadonlyArray<OrchestrationV2ThreadShell>,
  indices: ReadonlyArray<number>,
): void {
  if (indices.length === 0) return;
  shellThreadsReplacements.set(next, {
    previous: new WeakRef(previous),
    indices,
  });
}

function upsertById<T extends { readonly id: unknown }>(
  items: ReadonlyArray<T>,
  item: T,
): readonly [next: ReadonlyArray<T>, replacedIndex: number] {
  const index = items.findIndex((candidate) => candidate.id === item.id);
  if (index === -1) return [[...items, item], -1];
  const next = items.slice();
  next[index] = item;
  return [next, index];
}

function retainRepositoryIdentity(
  previous: OrchestrationProjectShell | undefined,
  next: OrchestrationProjectShell,
): OrchestrationProjectShell {
  if (
    next.repositoryIdentity == null &&
    previous?.repositoryIdentity != null &&
    previous.workspaceRoot === next.workspaceRoot
  ) {
    return { ...next, repositoryIdentity: previous.repositoryIdentity };
  }
  return next;
}

export interface MergeShellSnapshotOptions {
  /**
   * Metadata-only enrichment refresh: structure and sequence never change;
   * listed roots accept identity exactly (including null).
   * Omit this options object for authoritative HTTP/initial WebSocket snapshots.
   */
  readonly resolvedRepositoryIdentityRoots: ReadonlyArray<string>;
}

export function mergeShellSnapshotProjects(
  previous: OrchestrationV2ShellSnapshot | null | undefined,
  next: OrchestrationV2ShellSnapshot,
  options?: MergeShellSnapshotOptions,
): OrchestrationV2ShellSnapshot {
  if (previous === null || previous === undefined) {
    return next;
  }

  const isEnrichment = options !== undefined;
  const resolvedRootSet = isEnrichment ? new Set(options.resolvedRepositoryIdentityRoots) : null;

  if (isEnrichment) {
    const nextById = new Map(next.projects.map((project) => [project.id, project] as const));
    const projects = previous.projects.map((project) => {
      const candidate = nextById.get(project.id);
      if (candidate === undefined || candidate.workspaceRoot !== project.workspaceRoot) {
        return project;
      }
      if (resolvedRootSet?.has(project.workspaceRoot) === true) {
        // Refreshes re-resolve every root; an unchanged identity keeps the project's identity
        // so every subscriber (each pull request row, the sidebar) skips re-rendering.
        if (sameData(project.repositoryIdentity, candidate.repositoryIdentity)) {
          return project;
        }
        return { ...project, repositoryIdentity: candidate.repositoryIdentity };
      }
      if (project.repositoryIdentity == null && candidate.repositoryIdentity != null) {
        return { ...project, repositoryIdentity: candidate.repositoryIdentity };
      }
      return project;
    });
    return projects.every((project, index) => project === previous.projects[index])
      ? previous
      : { ...previous, projects };
  }

  const previousById = new Map(previous.projects.map((project) => [project.id, project] as const));
  // Project atoms and shell persistence compare by reference, so unchanged projects keep their objects.
  const projects = next.projects.map((project) => {
    const prior = previousById.get(project.id);
    const merged = retainRepositoryIdentity(prior, project);
    return prior !== undefined && sameData(prior, merged) ? prior : merged;
  });
  const unchanged =
    projects.length === previous.projects.length &&
    projects.every((project, index) => project === previous.projects[index]);
  return { ...next, projects: unchanged ? previous.projects : projects };
}

export function applyShellStreamThreadPatch(
  existing: OrchestrationV2ThreadShell,
  patch: OrchestrationV2ThreadShellPatch,
): OrchestrationV2ThreadShell {
  let next: Record<string, unknown> | undefined;
  for (const [key, value] of Object.entries(patch)) {
    if (value === undefined) continue;
    next ??= { ...existing };
    next[key] = value;
  }
  if (next === undefined) return existing;
  const patched = next as OrchestrationV2ThreadShell;
  return sameData(existing, patched) ? existing : patched;
}

export function applyShellStreamEvent(
  snapshot: OrchestrationV2ShellSnapshot,
  event: ShellStreamEvent,
): OrchestrationV2ShellSnapshot {
  if (event.sequence <= snapshot.snapshotSequence) return snapshot;

  switch (event.kind) {
    case "cursor":
      return { ...snapshot, snapshotSequence: event.sequence };
    case "project.updated": {
      // Enrichment is async. A project mutation can land with null
      // repositoryIdentity while an earlier snapshot already resolved it.
      // Keep the prior identity for the same workspace root so multi-env
      // grouping does not split until a full snapshot refresh arrives.
      const previous = snapshot.projects.find((project) => project.id === event.project.id);
      const project = retainRepositoryIdentity(previous, event.project);
      const [projects] = upsertById(snapshot.projects, project);
      return {
        ...snapshot,
        projects,
        snapshotSequence: event.sequence,
      };
    }
    case "project.removed": {
      if (snapshot.projects.length === 0) {
        return { ...snapshot, snapshotSequence: event.sequence };
      }
      const index = snapshot.projects.findIndex((project) => project.id === event.projectId);
      return {
        ...snapshot,
        projects:
          index === -1
            ? snapshot.projects
            : [...snapshot.projects.slice(0, index), ...snapshot.projects.slice(index + 1)],
        snapshotSequence: event.sequence,
      };
    }
    case "thread.updated": {
      const existing =
        event.location === "active"
          ? snapshot.threads.find((thread) => thread.id === event.thread.id)
          : undefined;
      if (existing !== undefined && sameData(existing, event.thread)) {
        return { ...snapshot, snapshotSequence: event.sequence };
      }
      const withoutThread = (threads: OrchestrationV2ShellSnapshot["threads"]) => {
        if (threads.length === 0) return threads;
        const index = threads.findIndex((thread) => thread.id === event.thread.id);
        return index === -1 ? threads : [...threads.slice(0, index), ...threads.slice(index + 1)];
      };
      let threads: OrchestrationV2ShellSnapshot["threads"];
      if (event.location === "active") {
        const [nextThreads, replacedIndex] = upsertById(snapshot.threads, event.thread);
        if (replacedIndex >= 0) {
          recordShellThreadsReplacements(snapshot.threads, nextThreads, [replacedIndex]);
        }
        threads = nextThreads;
      } else {
        threads = withoutThread(snapshot.threads);
      }
      return {
        ...snapshot,
        threads,
        // The archive has its own bounded query/subscription. Older servers may
        // still send archive-located deltas here; remove them from the normal
        // shell instead of growing its persisted cache again.
        archivedThreads: withoutThread(snapshot.archivedThreads),
        snapshotSequence: event.sequence,
      };
    }
    case "thread.patched": {
      if (event.location !== "active") {
        const withoutThread = (threads: OrchestrationV2ShellSnapshot["threads"]) =>
          threads.filter((thread) => thread.id !== event.threadId);
        return {
          ...snapshot,
          threads: withoutThread(snapshot.threads),
          archivedThreads: withoutThread(snapshot.archivedThreads),
          snapshotSequence: event.sequence,
        };
      }
      const existing = snapshot.threads.find((thread) => thread.id === event.threadId);
      if (existing === undefined) return snapshot;
      const patched = applyShellStreamThreadPatch(existing, event.patch);
      if (patched === existing) {
        return { ...snapshot, snapshotSequence: event.sequence };
      }
      const [nextThreads, replacedIndex] = upsertById(snapshot.threads, patched);
      if (replacedIndex >= 0) {
        recordShellThreadsReplacements(snapshot.threads, nextThreads, [replacedIndex]);
      }
      return {
        ...snapshot,
        threads: nextThreads,
        archivedThreads: snapshot.archivedThreads.filter((thread) => thread.id !== event.threadId),
        snapshotSequence: event.sequence,
      };
    }
    case "thread.removed": {
      const withoutRemoved = (threads: OrchestrationV2ShellSnapshot["threads"]) => {
        if (threads.length === 0) return threads;
        const index = threads.findIndex((thread) => thread.id === event.threadId);
        return index === -1 ? threads : [...threads.slice(0, index), ...threads.slice(index + 1)];
      };
      return {
        ...snapshot,
        threads: withoutRemoved(snapshot.threads),
        archivedThreads: withoutRemoved(snapshot.archivedThreads),
        snapshotSequence: event.sequence,
      };
    }
    default:
      return snapshot;
  }
}

/** Index a collection lazily and materialize it only if a delta changes its rows. */
function batchRows<T extends { readonly id: unknown }>(rows: ReadonlyArray<T>) {
  let byId: Map<T["id"], T> | undefined;
  let indexById: Map<T["id"], number> | undefined;
  let changed = false;
  let structuralChange = false;
  const replacedIndices = new Set<number>();
  const index = () => {
    if (byId === undefined) {
      byId = new Map();
      indexById = new Map();
      for (let i = 0; i < rows.length; i += 1) {
        const row = rows[i]!;
        byId.set(row.id, row);
        indexById.set(row.id, i);
      }
    }
    return byId;
  };
  return {
    get: (id: T["id"]) => index().get(id),
    set: (row: T) => {
      const map = index();
      const existingIndex = indexById!.get(row.id);
      if (existingIndex === undefined) {
        structuralChange = true;
      } else {
        replacedIndices.add(existingIndex);
      }
      map.set(row.id, row);
      changed = true;
    },
    remove: (id: T["id"]) => {
      if (index().delete(id)) {
        indexById!.delete(id);
        structuralChange = true;
        changed = true;
      }
    },
    finish: (): readonly [
      next: ReadonlyArray<T>,
      replacedIndices: ReadonlyArray<number> | undefined,
    ] => {
      if (!changed) return [rows, undefined];
      const next = Array.from(index().values());
      return [
        next,
        !structuralChange && replacedIndices.size > 0 ? Array.from(replacedIndices) : undefined,
      ];
    },
  };
}

export type ShellStreamEvent = Extract<
  OrchestrationV2ShellStreamItem,
  { readonly sequence: number }
>;

/** Apply ordered deltas and report if a patch arrived for a thread absent from the local snapshot. */
export function applyShellStreamEventsWithStatus(
  snapshot: OrchestrationV2ShellSnapshot,
  events: ReadonlyArray<ShellStreamEvent>,
): {
  readonly snapshot: OrchestrationV2ShellSnapshot;
  readonly missingPatchTarget: boolean;
} {
  if (events.length === 1) {
    const event = events[0]!;
    if (
      event.kind === "thread.patched" &&
      event.location === "active" &&
      event.sequence > snapshot.snapshotSequence &&
      !snapshot.threads.some((thread) => thread.id === event.threadId)
    ) {
      return { snapshot, missingPatchTarget: true };
    }
    return { snapshot: applyShellStreamEvent(snapshot, event), missingPatchTarget: false };
  }
  const projects = batchRows(snapshot.projects);
  const threads = batchRows(snapshot.threads);
  const archivedThreads = batchRows(snapshot.archivedThreads);
  let sequence = snapshot.snapshotSequence;
  let missingPatchTarget = false;
  for (const event of events) {
    if (event.sequence <= sequence) continue;
    switch (event.kind) {
      case "cursor":
        break;
      case "project.updated":
        projects.set(retainRepositoryIdentity(projects.get(event.project.id), event.project));
        break;
      case "project.removed":
        projects.remove(event.projectId);
        break;
      case "thread.updated": {
        const id = event.thread.id;
        if (event.location === "active") {
          const previous = threads.get(id);
          if (previous !== undefined && sameData(previous, event.thread)) break;
          threads.set(event.thread);
        } else {
          threads.remove(id);
        }
        // Legacy archive deltas remove rows from the shell; the archive is queried separately.
        archivedThreads.remove(id);
        break;
      }
      case "thread.patched": {
        const id = event.threadId;
        if (event.location === "active") {
          const previous = threads.get(id);
          if (previous === undefined) {
            missingPatchTarget = true;
            break;
          }
          const patched = applyShellStreamThreadPatch(previous, event.patch);
          if (patched !== previous) threads.set(patched);
        } else {
          threads.remove(id);
        }
        archivedThreads.remove(id);
        break;
      }
      case "thread.removed":
        threads.remove(event.threadId);
        archivedThreads.remove(event.threadId);
        break;
      default:
        continue;
    }
    if (missingPatchTarget) break;
    sequence = event.sequence;
  }
  if (sequence === snapshot.snapshotSequence) {
    return { snapshot, missingPatchTarget };
  }
  const [nextProjects] = projects.finish();
  const [nextThreads, replacedThreadIndices] = threads.finish();
  const [nextArchivedThreads] = archivedThreads.finish();
  if (replacedThreadIndices !== undefined) {
    recordShellThreadsReplacements(snapshot.threads, nextThreads, replacedThreadIndices);
  }
  return {
    snapshot: {
      ...snapshot,
      snapshotSequence: sequence,
      projects: nextProjects,
      threads: nextThreads,
      archivedThreads: nextArchivedThreads,
    },
    missingPatchTarget,
  };
}

/** Apply ordered deltas with one index and at most one new array per collection. */
export function applyShellStreamEvents(
  snapshot: OrchestrationV2ShellSnapshot,
  events: ReadonlyArray<ShellStreamEvent>,
): OrchestrationV2ShellSnapshot {
  return applyShellStreamEventsWithStatus(snapshot, events).snapshot;
}
