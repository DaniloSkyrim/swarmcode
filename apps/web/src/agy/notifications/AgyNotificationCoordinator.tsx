import {
  dedupeNeedsYouNotificationKeys,
  type ScopedNeedsYouItem,
} from "@t3tools/client-runtime/agy/selectors";
import { useNavigate } from "@tanstack/react-router";
import { msg } from "gt-react";
import { useEffect, useRef } from "react";

import { getClientSettings } from "~/hooks/useSettings";
import { m } from "~/i18n/messages";
import { isWindowsPlatform } from "~/lib/utils";
import { useAgyNeedsYouAcross } from "~/state/agyNeedsYou";
import { hasDesktopNotifications, setNotificationBadgeSource } from "~/threadNotifications";

function notificationHeadingForItem(item: ScopedNeedsYouItem): string {
  switch (item.kind) {
    case "auth_handoff":
      return m(msg("Auth handoff needed"));
    case "failure_alert":
      return m(msg("Bot alert"));
    case "approval":
      return m(msg("Approval needed"));
    case "question":
      return m(msg("Question waiting"));
    case "deliverable_review":
      return m(msg("Deliverable ready"));
  }
}

function presentNativeNeedsYouNotification(item: ScopedNeedsYouItem, onClick: () => void): void {
  if (typeof Notification === "undefined" || Notification.permission !== "granted") return;
  const settings = getClientSettings();
  if (!hasDesktopNotifications(settings.notificationMode)) return;
  if (document.visibilityState === "visible" && document.hasFocus()) return;

  try {
    const notification = new Notification(notificationHeadingForItem(item), {
      body: item.title || item.summary,
      tag: `agy-ny:${item.environmentId}:${item.id}`,
      silent: true,
      requireInteraction: item.priority === "critical" && isWindowsPlatform(navigator.platform),
    });
    notification.addEventListener("click", () => {
      notification.close();
      window.focus();
      void window.desktopBridge?.revealWindow().catch(() => undefined);
      onClick();
    });
  } catch {
    // Some browsers expose Notification but reject native presentation.
  }
}

/**
 * Coordinates the "needsYou" badge source in the single deduplicated desktop badge aggregator
 * and emits native OS notifications for newly arriving critical/high Needs You items.
 */
export function AgyNotificationCoordinator() {
  const navigate = useNavigate();
  const snapshot = useAgyNeedsYouAcross();
  const seenOpenKeysRef = useRef<Set<string> | null>(null);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- syncs desktop badge source and native OS notifications with live Needs You stream
  useEffect(() => {
    const deduped = dedupeNeedsYouNotificationKeys(snapshot.items);
    setNotificationBadgeSource("needsYou", deduped.itemKeys);

    const openItems = snapshot.items.filter((item) => item.status === "open");
    const currentKeys = new Set(openItems.map((item) => `${item.environmentId}:${item.id}`));

    if (seenOpenKeysRef.current === null) {
      // Seed existing open items on mount so startup never spams old notifications.
      seenOpenKeysRef.current = currentKeys;
      return;
    }

    const previousKeys = seenOpenKeysRef.current;
    for (const item of openItems) {
      const compositeKey = `${item.environmentId}:${item.id}`;
      if (previousKeys.has(compositeKey)) continue;
      if (item.priority !== "critical" && item.priority !== "high") continue;
      presentNativeNeedsYouNotification(item, () => {
        void navigate({ to: "/needs-you" });
      });
    }
    seenOpenKeysRef.current = currentKeys;
  }, [navigate, snapshot.items]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- clears the needsYou desktop badge source when unmounted
  useEffect(() => {
    return () => {
      setNotificationBadgeSource("needsYou", []);
    };
  }, []);

  return null;
}
