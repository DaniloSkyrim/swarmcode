import * as Notifications from "expo-notifications";
import { EnvironmentId } from "@t3tools/contracts";

import { whenRootNavigationReady } from "../../lib/rootNavigation";
import { consumeAndroidLaunchIntent } from "../../native/androidLaunchIntent";
import { setAndroidThreadOnScreen } from "./androidNotifications";
import { foregroundNotificationBehavior } from "./foregroundNotificationBehavior";
import { registerAgentNotificationCategories } from "./notificationCategories";
import {
  routeAgentNotificationResponseOnce,
  threadDeepLinkOnScreen,
  type AgentNotificationNeedsYouResolveRequest,
} from "./notificationPayload";
import { consumeLastAgentNotificationResponse } from "./notificationResponseConsumer";

let deepLinkOnScreen: string | null = null;

/** Called with the workspace pathname on every root navigation state change. */
export function setAgentNotificationPathname(pathname: string): void {
  deepLinkOnScreen = threadDeepLinkOnScreen(pathname);
  setAndroidThreadOnScreen(deepLinkOnScreen);
}

async function resolveNeedsYouFromNotification(
  request: AgentNotificationNeedsYouResolveRequest,
): Promise<boolean> {
  try {
    const [{ runAtomCommand }, { appAtomRegistry }, { agyNeedsYouEnvironment }] = await Promise.all(
      [
        import("@t3tools/client-runtime/state/runtime"),
        import("../../state/atom-registry"),
        import("../../state/agyNeedsYou"),
      ],
    );
    const result = await runAtomCommand(appAtomRegistry, agyNeedsYouEnvironment.resolve, {
      environmentId: EnvironmentId.make(request.environmentId),
      input: {
        itemId: request.itemId,
        actionType: request.actionType,
        ...(request.requestId ? { requestId: request.requestId } : {}),
      },
    });
    return result._tag === "Success";
  } catch (error) {
    console.warn("[notifications] failed to resolve Needs You action inline", error);
    return false;
  }
}

export interface AgentNotificationNavigationOptions {
  readonly resolveNeedsYou?: (
    request: AgentNotificationNeedsYouResolveRequest,
  ) => boolean | Promise<boolean>;
}

/**
 * App-lifetime notification routing: registers actionable categories, suppresses foreground
 * alerts for the thread already on screen, handles inline Needs You Approve/Deny actions,
 * and opens deep links (including cold-start taps) through `navigate`.
 */
export function installAgentNotificationNavigation(
  navigate: (href: string) => void,
  options: AgentNotificationNavigationOptions = {},
): () => void {
  let disposed = false;
  const handledResponseIds = new Set<string>();
  const resolveNeedsYou = options.resolveNeedsYou ?? resolveNeedsYouFromNotification;

  void registerAgentNotificationCategories();

  Notifications.setNotificationHandler({
    handleNotification: (notification) =>
      Promise.resolve(foregroundNotificationBehavior(notification, deepLinkOnScreen)),
  });

  const handleResponse = (response: Notifications.NotificationResponse): void | Promise<void> =>
    routeAgentNotificationResponseOnce({
      handledResponseIds,
      response,
      navigate,
      resolveNeedsYou,
    });
  const subscription = Notifications.addNotificationResponseReceivedListener((response) => {
    void handleResponse(response);
  });
  void consumeLastAgentNotificationResponse({
    getLastResponse: () => Notifications.getLastNotificationResponseAsync(),
    clearLastResponse: async () => {
      await Notifications.clearLastNotificationResponseAsync();
      if (disposed) return;
      // Wait for root navigation readiness so Android's ReactContext has an attached currentActivity.
      whenRootNavigationReady(() => {
        if (disposed) return;
        void consumeAndroidLaunchIntent("notification").catch((error: unknown) => {
          console.warn("[notifications] failed to consume launch notification intent", error);
        });
      });
    },
    handleResponse,
  });

  return () => {
    disposed = true;
    subscription.remove();
    Notifications.setNotificationHandler(null);
  };
}
