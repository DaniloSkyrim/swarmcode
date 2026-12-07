import type { NotificationResponse } from "expo-notifications";
import * as Notifications from "expo-notifications";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";

import { consumeAndroidLaunchIntent } from "../../native/androidLaunchIntent";
import { foregroundNotificationBehavior } from "./foregroundNotificationBehavior";
import {
  AGENT_NOTIFICATION_ACTIONS,
  AGENT_NOTIFICATION_CATEGORIES,
  buildAgentNotificationCategories,
  registerAgentNotificationCategories,
} from "./notificationCategories";
import { installAgentNotificationNavigation } from "./notificationNavigation";
import { consumeLastAgentNotificationResponse } from "./notificationResponseConsumer";

import {
  extractAgentNotificationAction,
  extractAgentNotificationDeepLink,
  routeAgentNotificationResponseOnce,
} from "./notificationPayload";

const readyQueue = vi.hoisted(() => [] as Array<() => void>);

vi.mock("expo-notifications", () => ({
  setNotificationHandler: vi.fn(),
  setNotificationCategoryAsync: vi.fn(() => Promise.resolve(null)),
  addNotificationResponseReceivedListener: vi.fn(() => ({ remove: vi.fn() })),
  getLastNotificationResponseAsync: vi.fn(),
  clearLastNotificationResponseAsync: vi.fn(),
}));
vi.mock("../../lib/rootNavigation", () => ({
  whenRootNavigationReady: (callback: () => void) => {
    readyQueue.push(callback);
  },
}));
vi.mock("../../native/androidLaunchIntent", () => ({
  consumeAndroidLaunchIntent: vi.fn(),
}));
vi.mock("./androidNotifications", () => ({ setAndroidThreadOnScreen: vi.fn() }));

function responseWithData(data: Record<string, unknown>, identifier = "notification-1") {
  return {
    notification: {
      request: {
        identifier,
        content: {
          data,
        },
      },
    },
  };
}

afterEach(() => {
  readyQueue.length = 0;
  vi.restoreAllMocks();
});

describe("extractAgentNotificationDeepLink", () => {
  it("uses explicit deep links from APNs payload data", () => {
    expect(
      extractAgentNotificationDeepLink(
        responseWithData({
          deepLink: "/threads/env/thread",
          environmentId: "ignored",
          threadId: "ignored",
        }),
      ),
    ).toBe("/threads/env/thread");
  });

  it("falls back to the thread route from environment and thread ids", () => {
    expect(
      extractAgentNotificationDeepLink(
        responseWithData({
          environmentId: "env 1",
          threadId: "thread/2",
        }),
      ),
    ).toBe("/threads/env%201/thread%2F2");
  });

  it("ignores malformed or external links", () => {
    expect(
      extractAgentNotificationDeepLink(responseWithData({ deepLink: "https://example.com" })),
    ).toBeNull();
    expect(
      extractAgentNotificationDeepLink(responseWithData({ deepLink: "/settings" })),
    ).toBeNull();
    expect(
      extractAgentNotificationDeepLink(responseWithData({ deepLink: "//example.com" })),
    ).toBeNull();
    expect(
      extractAgentNotificationDeepLink(responseWithData({ deepLink: "/threads/env/thread?x=1" })),
    ).toBeNull();
    expect(extractAgentNotificationDeepLink({})).toBeNull();
  });
});

describe("routeAgentNotificationResponseOnce", () => {
  it("retries a failed initial response and deduplicates it after navigation succeeds", async () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    const response = responseWithData({ deepLink: "/threads/env/thread" }) as NotificationResponse;
    const handledResponseIds = new Set<string>();
    const navigate = vi.fn().mockImplementationOnce(() => {
      throw new Error("navigation not ready");
    });
    const clearLastResponse = vi.fn(() => Promise.resolve());
    const consume = () =>
      consumeLastAgentNotificationResponse({
        getLastResponse: () => Promise.resolve(response),
        clearLastResponse,
        handleResponse: (response) =>
          routeAgentNotificationResponseOnce({ handledResponseIds, response, navigate }),
      });

    await consume();
    expect(handledResponseIds.size).toBe(0);
    expect(clearLastResponse).not.toHaveBeenCalled();

    await consume();
    expect(navigate).toHaveBeenCalledTimes(2);
    expect(navigate).toHaveBeenLastCalledWith("/threads/env/thread");
    expect(clearLastResponse).toHaveBeenCalledOnce();

    routeAgentNotificationResponseOnce({ handledResponseIds, response, navigate });
    expect(navigate).toHaveBeenCalledTimes(2);
  });

  it("deduplicates concurrent cold-start and listener inline Needs You resolutions before awaiting", async () => {
    const response = {
      actionIdentifier: AGENT_NOTIFICATION_ACTIONS.NEEDS_YOU_APPROVE,
      notification: {
        request: {
          identifier: "notif-cold-race-1",
          content: {
            categoryIdentifier: AGENT_NOTIFICATION_CATEGORIES.NEEDS_YOU_APPROVAL,
            data: {
              environmentId: "env-1",
              itemId: "ny-race-1",
            },
          },
        },
      },
    } as unknown as NotificationResponse;

    let settleResolve!: (ok: boolean) => void;
    const resolveNeedsYou = vi.fn(
      () =>
        new Promise<boolean>((resolve) => {
          settleResolve = resolve;
        }),
    );
    const getLastResponse = vi.mocked(Notifications.getLastNotificationResponseAsync);
    const clearLastResponse = vi.mocked(Notifications.clearLastNotificationResponseAsync);
    getLastResponse.mockReset().mockResolvedValue(response);
    clearLastResponse.mockReset().mockResolvedValue();

    const navigate = vi.fn();
    const dispose = installAgentNotificationNavigation(navigate, { resolveNeedsYou });
    try {
      // Allow getLastNotificationResponseAsync to start the in-flight resolveNeedsYou call.
      await Promise.resolve();
      await Promise.resolve();
      expect(resolveNeedsYou).toHaveBeenCalledTimes(1);

      // Simulate expo-notifications delivering the same cold-start response via the listener
      // while the first inline resolveNeedsYou Promise is still pending.
      const handleListener = vi
        .mocked(Notifications.addNotificationResponseReceivedListener)
        .mock.calls.at(-1)![0];
      handleListener(response);
      expect(resolveNeedsYou).toHaveBeenCalledTimes(1);

      settleResolve(true);
      await Promise.resolve();
      await Promise.resolve();

      expect(resolveNeedsYou).toHaveBeenCalledTimes(1);
      expect(navigate).not.toHaveBeenCalled();
    } finally {
      dispose();
    }
  });
});

describe("installAgentNotificationNavigation", () => {
  const flushReady = () => {
    for (const callback of readyQueue.splice(0)) callback();
  };

  it.each([false, true])(
    "waits for root navigation readiness to consume the cold-start notification intent and keeps routing when cleanup rejects: %s",
    async (cleanupRejects) => {
      const response = responseWithData({ deepLink: "/threads/env/cold" }) as NotificationResponse;
      const getLastResponse = vi.mocked(Notifications.getLastNotificationResponseAsync);
      const clearLastResponse = vi.mocked(Notifications.clearLastNotificationResponseAsync);
      const consumeLaunchIntent = vi.mocked(consumeAndroidLaunchIntent);
      getLastResponse.mockReset().mockResolvedValue(response);
      clearLastResponse.mockReset().mockResolvedValue();
      consumeLaunchIntent.mockReset().mockImplementation(async () => {
        if (cleanupRejects) throw new Error("native bridge failed");
        return true;
      });
      const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
      const navigate = vi.fn();
      const dispose = installAgentNotificationNavigation(navigate);

      try {
        await getLastResponse.mock.results[0]!.value;
        expect(navigate).toHaveBeenCalledExactlyOnceWith("/threads/env/cold");
        expect(clearLastResponse).toHaveBeenCalledOnce();
        expect(consumeLaunchIntent).not.toHaveBeenCalled();

        await clearLastResponse.mock.results[0]!.value;
        await Promise.resolve();
        expect(consumeLaunchIntent).not.toHaveBeenCalled();

        flushReady();
        expect(consumeLaunchIntent).toHaveBeenCalledExactlyOnceWith("notification");
        await consumeLaunchIntent.mock.results[0]!.value.catch(() => {});
        expect(warn).toHaveBeenCalledTimes(cleanupRejects ? 1 : 0);

        const handleResponse = vi
          .mocked(Notifications.addNotificationResponseReceivedListener)
          .mock.calls.at(-1)![0];
        handleResponse(response);
        expect(navigate).toHaveBeenCalledTimes(1);
        handleResponse(
          responseWithData(
            { deepLink: "/threads/env/warm" },
            "notification-2",
          ) as NotificationResponse,
        );
        expect(navigate).toHaveBeenCalledTimes(2);
        expect(navigate).toHaveBeenLastCalledWith("/threads/env/warm");
      } finally {
        dispose();
      }
    },
  );

  it("skips consuming the cold-start notification intent if disposed before root navigation is ready", async () => {
    const response = responseWithData({
      deepLink: "/threads/env/disposed",
    }) as NotificationResponse;
    const getLastResponse = vi.mocked(Notifications.getLastNotificationResponseAsync);
    const clearLastResponse = vi.mocked(Notifications.clearLastNotificationResponseAsync);
    const consumeLaunchIntent = vi.mocked(consumeAndroidLaunchIntent);
    getLastResponse.mockReset().mockResolvedValue(response);
    clearLastResponse.mockReset().mockResolvedValue();
    consumeLaunchIntent.mockReset().mockResolvedValue(true);

    const navigate = vi.fn();
    const disposeAfterClear = installAgentNotificationNavigation(navigate);
    await getLastResponse.mock.results[0]!.value;
    await clearLastResponse.mock.results[0]!.value;
    await Promise.resolve();
    expect(consumeLaunchIntent).not.toHaveBeenCalled();

    disposeAfterClear();
    flushReady();
    expect(consumeLaunchIntent).not.toHaveBeenCalled();

    let resolveClear!: () => void;
    getLastResponse.mockReset().mockResolvedValue(response);
    clearLastResponse.mockReset().mockImplementation(
      () =>
        new Promise<void>((resolve) => {
          resolveClear = resolve;
        }),
    );
    consumeLaunchIntent.mockReset().mockResolvedValue(true);

    const disposeDuringClear = installAgentNotificationNavigation(navigate);
    await getLastResponse.mock.results[0]!.value;
    disposeDuringClear();
    resolveClear();
    await clearLastResponse.mock.results[0]!.value;
    await Promise.resolve();
    expect(readyQueue).toHaveLength(0);
    flushReady();
    expect(consumeLaunchIntent).not.toHaveBeenCalled();
  });

  it("registers actionable notification categories and resolves inline approve/deny without losing data", async () => {
    const setCategory = vi.mocked(Notifications.setNotificationCategoryAsync);
    setCategory.mockClear();
    const getLastResponse = vi.mocked(Notifications.getLastNotificationResponseAsync);
    const clearLastResponse = vi.mocked(Notifications.clearLastNotificationResponseAsync);
    getLastResponse.mockReset().mockResolvedValue(null);
    clearLastResponse.mockReset().mockResolvedValue();

    const navigate = vi.fn();
    const resolveNeedsYou = vi.fn().mockResolvedValueOnce(true).mockResolvedValueOnce(false);
    const dispose = installAgentNotificationNavigation(navigate, { resolveNeedsYou });

    try {
      await Promise.resolve();
      await Promise.resolve();
      expect(setCategory).toHaveBeenCalledWith(
        AGENT_NOTIFICATION_CATEGORIES.NEEDS_YOU_APPROVAL,
        expect.arrayContaining([
          expect.objectContaining({ identifier: AGENT_NOTIFICATION_ACTIONS.NEEDS_YOU_APPROVE }),
          expect.objectContaining({ identifier: AGENT_NOTIFICATION_ACTIONS.NEEDS_YOU_DENY }),
        ]),
      );
      expect(setCategory).toHaveBeenCalledWith(
        AGENT_NOTIFICATION_CATEGORIES.NEEDS_YOU_AUTH,
        expect.arrayContaining([
          expect.objectContaining({
            identifier: AGENT_NOTIFICATION_ACTIONS.NEEDS_YOU_OPEN_HANDOFF,
          }),
        ]),
      );
      expect(setCategory).toHaveBeenCalledWith(
        AGENT_NOTIFICATION_CATEGORIES.SWARM_ATTENTION,
        expect.arrayContaining([
          expect.objectContaining({ identifier: AGENT_NOTIFICATION_ACTIONS.SWARM_OPEN }),
        ]),
      );

      const handleResponse = vi
        .mocked(Notifications.addNotificationResponseReceivedListener)
        .mock.calls.at(-1)![0];

      // Inline approve succeeds -> no fallback navigation needed.
      handleResponse({
        actionIdentifier: AGENT_NOTIFICATION_ACTIONS.NEEDS_YOU_APPROVE,
        notification: {
          request: {
            identifier: "notif-approve-1",
            content: {
              categoryIdentifier: AGENT_NOTIFICATION_CATEGORIES.NEEDS_YOU_APPROVAL,
              data: {
                environmentId: "env-1",
                itemId: "ny-1",
                requestId: "req-1",
              },
            },
          },
        },
      } as unknown as NotificationResponse);
      await Promise.resolve();
      await Promise.resolve();

      expect(resolveNeedsYou).toHaveBeenCalledWith({
        kind: "needs_you_resolve",
        environmentId: "env-1",
        itemId: "ny-1",
        actionType: "approve",
        requestId: "req-1",
        fallbackDeepLink: "/needs-you/env-1/ny-1",
      });
      expect(navigate).not.toHaveBeenCalled();

      // Inline deny fails -> falls back to navigating to Needs You inbox item so nothing is lost.
      handleResponse({
        actionIdentifier: AGENT_NOTIFICATION_ACTIONS.NEEDS_YOU_DENY,
        notification: {
          request: {
            identifier: "notif-deny-2",
            content: {
              categoryIdentifier: AGENT_NOTIFICATION_CATEGORIES.NEEDS_YOU_APPROVAL,
              data: {
                environmentId: "env-1",
                itemId: "ny-2",
              },
            },
          },
        },
      } as unknown as NotificationResponse);
      await Promise.resolve();
      await Promise.resolve();

      expect(resolveNeedsYou).toHaveBeenCalledTimes(2);
      expect(navigate).toHaveBeenCalledExactlyOnceWith("/needs-you/env-1/ny-2");
    } finally {
      dispose();
    }
  });
});

describe("actionable notification categories and deep links", () => {
  it("defines the three actionable categories and registers them cleanly", async () => {
    const categories = buildAgentNotificationCategories();
    expect(categories.map((entry) => entry.identifier)).toEqual([
      "NEEDS_YOU_APPROVAL",
      "NEEDS_YOU_AUTH",
      "SWARM_ATTENTION",
    ]);
    const setCategory = vi.mocked(Notifications.setNotificationCategoryAsync);
    setCategory.mockClear();
    await registerAgentNotificationCategories();
    expect(setCategory).toHaveBeenCalledTimes(3);
  });

  it("extracts Needs You auth handoff and Swarm deep links from actionable payloads", () => {
    expect(
      extractAgentNotificationAction({
        actionIdentifier: AGENT_NOTIFICATION_ACTIONS.NEEDS_YOU_OPEN_HANDOFF,
        notification: {
          request: {
            identifier: "n-auth",
            content: {
              categoryIdentifier: AGENT_NOTIFICATION_CATEGORIES.NEEDS_YOU_AUTH,
              data: { environmentId: "env-1", itemId: "ny-auth-1", handoffId: "h-1" },
            },
          },
        },
      }),
    ).toEqual({
      kind: "navigate",
      deepLink: "/needs-you/env-1/ny-auth-1",
    });

    expect(
      extractAgentNotificationAction({
        actionIdentifier: AGENT_NOTIFICATION_ACTIONS.SWARM_OPEN,
        notification: {
          request: {
            identifier: "n-swarm",
            content: {
              categoryIdentifier: AGENT_NOTIFICATION_CATEGORIES.SWARM_ATTENTION,
              data: { environmentId: "env-1", threadId: "thread-coord", swarmId: "swarm-1" },
            },
          },
        },
      }),
    ).toEqual({
      kind: "navigate",
      deepLink: "/threads/env-1/thread-coord/swarm",
    });

    expect(
      extractAgentNotificationDeepLink(responseWithData({ deepLink: "/needs-you/env-1/ny-42" })),
    ).toBe("/needs-you/env-1/ny-42");

    expect(
      extractAgentNotificationDeepLink(
        responseWithData({ deepLink: "/threads/env-1/thread-9/swarm" }),
      ),
    ).toBe("/threads/env-1/thread-9/swarm");
  });

  it("never suppresses foreground Needs You actionable notifications", () => {
    const behavior = foregroundNotificationBehavior(
      {
        request: {
          identifier: "n-fg",
          content: {
            categoryIdentifier: AGENT_NOTIFICATION_CATEGORIES.NEEDS_YOU_APPROVAL,
            data: { deepLink: "/threads/env-1/thread-1" },
          },
        },
      } as unknown as Notifications.Notification,
      "/threads/env-1/thread-1",
    );
    expect(behavior.shouldShowBanner).toBe(true);
    expect(behavior.shouldPlaySound).toBe(true);
  });
});
