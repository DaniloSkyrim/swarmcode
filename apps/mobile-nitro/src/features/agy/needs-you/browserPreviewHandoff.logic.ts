import type { EnvironmentId, ThreadId } from "@t3tools/contracts";

export interface ResolvedPreviewStreamTarget {
  readonly threadId: string | null;
  readonly tabId: string | null;
  readonly isStandalone: boolean;
}

export interface BrowserPreviewParamsLike {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId | null;
  readonly tabId?: string | undefined;
  readonly previewTabId?: string | undefined;
  readonly initialUrl?: string | undefined;
}

export interface ResolvedBrowserPreviewTarget {
  readonly environmentId: EnvironmentId | null;
  readonly threadId: ThreadId | null;
  readonly initialTabId: string | null;
  readonly standaloneTabId: string | null;
  readonly initialUrl: string;
}

function normalizeNonEmptyId(value: string | null | undefined): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

function sanitizeInitialPreviewUrl(raw: string | null | undefined): string {
  if (typeof raw !== "string") return "";
  const trimmed = raw.trim();
  if (trimmed.length === 0) return "";
  try {
    const parsed = new URL(trimmed);
    return parsed.protocol === "http:" || parsed.protocol === "https:" ? trimmed : "";
  } catch {
    return "";
  }
}

/** Resolves thread-backed or standalone auth-handoff server browser stream identifiers. */
export function resolvePreviewStreamTarget(input: {
  readonly threadId: string | null | undefined;
  readonly tabId?: string | null | undefined;
  readonly previewTabId?: string | null | undefined;
}): ResolvedPreviewStreamTarget {
  const threadId = normalizeNonEmptyId(input.threadId);
  const tabId = normalizeNonEmptyId(input.tabId) ?? normalizeNonEmptyId(input.previewTabId);
  return {
    threadId,
    tabId,
    isStandalone: threadId === null && tabId !== null,
  };
}

/** Resolves inspector vs route params for thread-backed or standalone auth-handoff browser previews. */
export function resolveBrowserPreviewParams(
  inspector: BrowserPreviewParamsLike | undefined,
  routeParams: BrowserPreviewParamsLike | undefined,
): ResolvedBrowserPreviewTarget {
  const environmentId = inspector?.environmentId ?? routeParams?.environmentId ?? null;
  const rawThreadId = inspector !== undefined ? inspector.threadId : routeParams?.threadId;
  const threadId = normalizeNonEmptyId(rawThreadId) as ThreadId | null;
  const initialTabId =
    inspector !== undefined
      ? (normalizeNonEmptyId(inspector.tabId) ?? normalizeNonEmptyId(inspector.previewTabId))
      : (normalizeNonEmptyId(routeParams?.tabId) ?? normalizeNonEmptyId(routeParams?.previewTabId));
  const standaloneTabId = threadId === null ? initialTabId : null;
  const initialUrl = sanitizeInitialPreviewUrl(inspector?.initialUrl ?? routeParams?.initialUrl);
  return {
    environmentId,
    threadId,
    initialTabId,
    standaloneTabId,
    initialUrl,
  };
}
