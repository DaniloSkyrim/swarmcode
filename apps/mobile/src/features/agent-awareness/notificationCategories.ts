// Fork: Actionable Expo notification categories for Needs You approvals, browser auth handoffs,
// and Swarm attention alerts.
import * as Notifications from "expo-notifications";
import { msg } from "gt-react-native";

import { m } from "../../i18n/messages";

export const AGENT_NOTIFICATION_CATEGORIES = {
  NEEDS_YOU_APPROVAL: "NEEDS_YOU_APPROVAL",
  NEEDS_YOU_AUTH: "NEEDS_YOU_AUTH",
  SWARM_ATTENTION: "SWARM_ATTENTION",
} as const;

export type AgentNotificationCategoryId =
  (typeof AGENT_NOTIFICATION_CATEGORIES)[keyof typeof AGENT_NOTIFICATION_CATEGORIES];

export const AGENT_NOTIFICATION_ACTIONS = {
  NEEDS_YOU_APPROVE: "needs_you_approve",
  NEEDS_YOU_DENY: "needs_you_deny",
  NEEDS_YOU_OPEN_HANDOFF: "needs_you_open_handoff",
  SWARM_OPEN: "swarm_open",
} as const;

export type AgentNotificationActionId =
  (typeof AGENT_NOTIFICATION_ACTIONS)[keyof typeof AGENT_NOTIFICATION_ACTIONS];

export interface AgentNotificationCategoryDefinition {
  readonly identifier: AgentNotificationCategoryId;
  readonly actions: Notifications.NotificationAction[];
}

export function buildAgentNotificationCategories(): ReadonlyArray<AgentNotificationCategoryDefinition> {
  return [
    {
      identifier: AGENT_NOTIFICATION_CATEGORIES.NEEDS_YOU_APPROVAL,
      actions: [
        {
          identifier: AGENT_NOTIFICATION_ACTIONS.NEEDS_YOU_APPROVE,
          buttonTitle: m(msg({ context: "notification action button" })`Approve`),
          options: { opensAppToForeground: false },
        },
        {
          identifier: AGENT_NOTIFICATION_ACTIONS.NEEDS_YOU_DENY,
          buttonTitle: m(msg({ context: "notification action button" })`Deny`),
          options: { opensAppToForeground: false, isDestructive: true },
        },
      ],
    },
    {
      identifier: AGENT_NOTIFICATION_CATEGORIES.NEEDS_YOU_AUTH,
      actions: [
        {
          identifier: AGENT_NOTIFICATION_ACTIONS.NEEDS_YOU_OPEN_HANDOFF,
          buttonTitle: m(msg({ context: "notification action button" })`Open Browser Takeover`),
          options: { opensAppToForeground: true },
        },
      ],
    },
    {
      identifier: AGENT_NOTIFICATION_CATEGORIES.SWARM_ATTENTION,
      actions: [
        {
          identifier: AGENT_NOTIFICATION_ACTIONS.SWARM_OPEN,
          buttonTitle: m(msg({ context: "notification action button" })`Open Swarm`),
          options: { opensAppToForeground: true },
        },
      ],
    },
  ];
}

/** Registers actionable notification categories with Expo Notifications (safe no-op if unavailable). */
export async function registerAgentNotificationCategories(): Promise<void> {
  if (typeof Notifications.setNotificationCategoryAsync !== "function") {
    return;
  }
  const categories = buildAgentNotificationCategories();
  for (const category of categories) {
    try {
      await Notifications.setNotificationCategoryAsync(category.identifier, category.actions);
    } catch (error) {
      console.warn(`[notifications] failed to register category ${category.identifier}`, error);
    }
  }
}
