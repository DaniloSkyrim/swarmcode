import {
  AGENT_NOTIFICATION_ACTIONS,
  AGENT_NOTIFICATION_CATEGORIES,
} from "./notificationCategories";

export interface AgentNotificationNeedsYouResolveRequest {
  readonly environmentId: string;
  readonly itemId: string;
  readonly actionType: "approve" | "deny";
  readonly requestId?: string;
  readonly fallbackDeepLink: string;
}

export type AgentNotificationActionIntent =
  | ({ readonly kind: "needs_you_resolve" } & AgentNotificationNeedsYouResolveRequest)
  | { readonly kind: "navigate"; readonly deepLink: string };

function contentFromNotificationResponse(response: unknown): Record<string, unknown> | null {
  if (typeof response !== "object" || response === null) {
    return null;
  }
  const notification = (response as { readonly notification?: unknown }).notification;
  if (typeof notification !== "object" || notification === null) {
    return null;
  }
  const request = (notification as { readonly request?: unknown }).request;
  if (typeof request !== "object" || request === null) {
    return null;
  }
  const content = (request as { readonly content?: unknown }).content;
  return typeof content === "object" && content !== null
    ? (content as Record<string, unknown>)
    : null;
}

function dataFromNotificationResponse(response: unknown): Record<string, unknown> | null {
  const content = contentFromNotificationResponse(response);
  const data = content?.data;
  return typeof data === "object" && data !== null ? (data as Record<string, unknown>) : null;
}

function categoryIdentifierFromNotificationResponse(response: unknown): string | null {
  const content = contentFromNotificationResponse(response);
  const categoryIdentifier = content?.categoryIdentifier;
  return typeof categoryIdentifier === "string" && categoryIdentifier.length > 0
    ? categoryIdentifier
    : null;
}

function actionIdentifierFromNotificationResponse(response: unknown): string | null {
  if (typeof response !== "object" || response === null) {
    return null;
  }
  const actionIdentifier = (response as { readonly actionIdentifier?: unknown }).actionIdentifier;
  return typeof actionIdentifier === "string" && actionIdentifier.length > 0
    ? actionIdentifier
    : null;
}

function nonEmptyString(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

function identifierFromNotificationResponse(response: unknown): string | null {
  if (typeof response !== "object" || response === null) {
    return null;
  }
  const notification = (response as { readonly notification?: unknown }).notification;
  if (typeof notification !== "object" || notification === null) {
    return null;
  }
  const request = (notification as { readonly request?: unknown }).request;
  if (typeof request !== "object" || request === null) {
    return null;
  }
  const identifier = (request as { readonly identifier?: unknown }).identifier;
  return typeof identifier === "string" ? identifier : null;
}

function encodeThreadDeepLink(input: {
  readonly environmentId: string;
  readonly threadId: string;
  readonly swarm?: boolean;
}): string | null {
  if (input.environmentId.length === 0 || input.threadId.length === 0) {
    return null;
  }
  try {
    const base = `/threads/${encodeURIComponent(input.environmentId)}/${encodeURIComponent(input.threadId)}`;
    return input.swarm ? `${base}/swarm` : base;
  } catch {
    return null;
  }
}

function encodeNeedsYouDeepLink(input: {
  readonly environmentId?: string | null;
  readonly itemId?: string | null;
}): string {
  if (input.environmentId && input.itemId) {
    try {
      return `/needs-you/${encodeURIComponent(input.environmentId)}/${encodeURIComponent(input.itemId)}`;
    } catch {
      return "/needs-you";
    }
  }
  return "/needs-you";
}

function normalizeAgentDeepLink(value: string): string | null {
  if (
    value.trim() !== value ||
    value.startsWith("//") ||
    value.includes("?") ||
    value.includes("#")
  ) {
    return null;
  }

  if (value === "/needs-you" || value === "/bots") {
    return value;
  }

  const parts = value.split("/");
  if (parts[0] !== "") {
    return null;
  }

  if (
    parts[1] === "threads" &&
    (parts.length === 4 || (parts.length === 5 && parts[4] === "swarm"))
  ) {
    try {
      return encodeThreadDeepLink({
        environmentId: decodeURIComponent(parts[2] ?? ""),
        threadId: decodeURIComponent(parts[3] ?? ""),
        swarm: parts.length === 5,
      });
    } catch {
      return null;
    }
  }

  if (parts[1] === "needs-you" && parts.length === 4) {
    try {
      const environmentId = decodeURIComponent(parts[2] ?? "");
      const itemId = decodeURIComponent(parts[3] ?? "");
      if (environmentId.length === 0 || itemId.length === 0) {
        return null;
      }
      return encodeNeedsYouDeepLink({ environmentId, itemId });
    } catch {
      return null;
    }
  }

  return null;
}

export function threadDeepLinkOnScreen(pathname: string): string | null {
  const match = /^\/threads\/([^/]+)\/([^/]+)(?:\/|$)/.exec(pathname);
  if (!match?.[1] || !match[2]) {
    return null;
  }
  return `/threads/${match[1]}/${match[2]}`;
}

export function isActionableNeedsYouNotification(response: unknown): boolean {
  const category = categoryIdentifierFromNotificationResponse(response);
  return (
    category === AGENT_NOTIFICATION_CATEGORIES.NEEDS_YOU_APPROVAL ||
    category === AGENT_NOTIFICATION_CATEGORIES.NEEDS_YOU_AUTH
  );
}

export function extractAgentNotificationDeepLink(response: unknown): string | null {
  const data = dataFromNotificationResponse(response);
  const category = categoryIdentifierFromNotificationResponse(response);
  const action = actionIdentifierFromNotificationResponse(response);

  const environmentId = nonEmptyString(data?.environmentId);
  const threadId = nonEmptyString(data?.threadId);
  const itemId = nonEmptyString(data?.itemId);
  const handoffId = nonEmptyString(data?.handoffId);
  const swarmId = nonEmptyString(data?.swarmId);

  if (action === AGENT_NOTIFICATION_ACTIONS.SWARM_OPEN && environmentId && threadId) {
    return encodeThreadDeepLink({ environmentId, threadId, swarm: true });
  }

  if (action === AGENT_NOTIFICATION_ACTIONS.NEEDS_YOU_OPEN_HANDOFF) {
    return encodeNeedsYouDeepLink({ environmentId, itemId });
  }

  const deepLink = data?.deepLink;
  if (typeof deepLink === "string") {
    const normalizedDeepLink = normalizeAgentDeepLink(deepLink);
    if (normalizedDeepLink) {
      return normalizedDeepLink;
    }
  }

  if (
    category === AGENT_NOTIFICATION_CATEGORIES.SWARM_ATTENTION ||
    data?.target === "swarm" ||
    swarmId !== null
  ) {
    if (environmentId && threadId) {
      return encodeThreadDeepLink({ environmentId, threadId, swarm: true });
    }
  }

  if (
    category === AGENT_NOTIFICATION_CATEGORIES.NEEDS_YOU_APPROVAL ||
    category === AGENT_NOTIFICATION_CATEGORIES.NEEDS_YOU_AUTH ||
    itemId !== null ||
    handoffId !== null
  ) {
    return encodeNeedsYouDeepLink({ environmentId, itemId });
  }

  if (environmentId && threadId) {
    return encodeThreadDeepLink({ environmentId, threadId });
  }
  return null;
}

export function extractAgentNotificationAction(
  response: unknown,
): AgentNotificationActionIntent | null {
  const action = actionIdentifierFromNotificationResponse(response);
  const data = dataFromNotificationResponse(response);

  if (
    action === AGENT_NOTIFICATION_ACTIONS.NEEDS_YOU_APPROVE ||
    action === AGENT_NOTIFICATION_ACTIONS.NEEDS_YOU_DENY
  ) {
    const environmentId = nonEmptyString(data?.environmentId);
    const itemId = nonEmptyString(data?.itemId);
    const requestId = nonEmptyString(data?.requestId);
    const fallbackDeepLink =
      extractAgentNotificationDeepLink(response) ??
      encodeNeedsYouDeepLink({ environmentId, itemId });
    if (environmentId && itemId) {
      return {
        kind: "needs_you_resolve",
        environmentId,
        itemId,
        actionType: action === AGENT_NOTIFICATION_ACTIONS.NEEDS_YOU_APPROVE ? "approve" : "deny",
        ...(requestId ? { requestId } : {}),
        fallbackDeepLink,
      };
    }
    return { kind: "navigate", deepLink: fallbackDeepLink };
  }

  const deepLink = extractAgentNotificationDeepLink(response);
  return deepLink ? { kind: "navigate", deepLink } : null;
}

export function routeAgentNotificationResponseOnce(input: {
  readonly handledResponseIds: Set<string>;
  readonly response: unknown;
  readonly navigate: (deepLink: string) => void;
  readonly resolveNeedsYou?: (
    request: AgentNotificationNeedsYouResolveRequest,
  ) => boolean | Promise<boolean>;
}): void | Promise<void> {
  const responseId = identifierFromNotificationResponse(input.response);
  const actionId = actionIdentifierFromNotificationResponse(input.response);
  const dedupeKey =
    responseId !== null
      ? actionId && actionId !== "expo.modules.notifications.actions.DEFAULT"
        ? `${responseId}:${actionId}`
        : responseId
      : null;

  if (dedupeKey && input.handledResponseIds.has(dedupeKey)) {
    return;
  }

  const intent = extractAgentNotificationAction(input.response);
  if (!intent) {
    if (dedupeKey) {
      input.handledResponseIds.add(dedupeKey);
    }
    return;
  }

  if (intent.kind === "needs_you_resolve" && input.resolveNeedsYou) {
    if (dedupeKey) {
      input.handledResponseIds.add(dedupeKey);
    }
    const finish = (resolved: boolean) => {
      if (!resolved) {
        input.navigate(intent.fallbackDeepLink);
      }
    };
    let outcome: boolean | Promise<boolean>;
    try {
      outcome = input.resolveNeedsYou(intent);
    } catch {
      finish(false);
      return;
    }
    if (outcome instanceof Promise) {
      return outcome.then(
        (resolved) => finish(resolved),
        () => finish(false),
      );
    }
    finish(outcome);
    return;
  }

  const targetDeepLink =
    intent.kind === "needs_you_resolve" ? intent.fallbackDeepLink : intent.deepLink;
  input.navigate(targetDeepLink);
  if (dedupeKey) {
    input.handledResponseIds.add(dedupeKey);
  }
}
