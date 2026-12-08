import { msg } from "gt-i18n";
import { createStackNavigator } from "nitro-ui-navigation";

import type { MessageResolver } from "../../../i18n/messages.ts";
import type { AgyDetailRoutes } from "./agyDetailRoutes.ts";
import {
  NitroBotDetailRoute,
  NitroBotEditorRoute,
  NitroConsolidationReviewRoute,
  NitroEscalateToSwarmRoute,
  NitroNeedsYouRoute,
  NitroSpacesRoute,
  NitroSwarmSheetRoute,
} from "./NitroAgyRouteScreens.tsx";

const AgyDetailStack = createStackNavigator<AgyDetailRoutes>();

/**
 * Swarmcode Bots, Needs You, Spaces, Swarm v2, and Unification detail screens, shared across
 * every tab stack (Bots, Chats, PRs, Issues, and Settings overflow).
 */
export function agyDetailScreens(m: MessageResolver) {
  return (
    <>
      <AgyDetailStack.Screen
        name="NitroBotDetail"
        component={NitroBotDetailRoute}
        getId={({ params }) => `${params.environmentId}:${params.botId}`}
        options={{ title: m(msg({ context: "screen title, single bot" })`Bot`) }}
      />
      <AgyDetailStack.Screen
        name="NitroBotEditor"
        component={NitroBotEditorRoute}
        options={({ route }) => ({
          title: route.params?.botId !== undefined ? m(msg("Edit bot")) : m(msg("Hatch bot")),
        })}
      />
      <AgyDetailStack.Screen
        name="NitroNeedsYou"
        component={NitroNeedsYouRoute}
        getId={({ params }) => `needs-you:${params?.environmentId ?? "all"}`}
        options={{ title: m(msg("Needs You")) }}
      />
      <AgyDetailStack.Screen
        name="NitroSpaces"
        component={NitroSpacesRoute}
        getId={({ params }) =>
          `spaces:${params?.environmentId ?? "all"}:${params?.initialSpaceId ?? ""}`
        }
        options={{ title: m(msg({ context: "screen title, shared bot spaces" })`Spaces`) }}
      />
      <AgyDetailStack.Screen
        name="NitroSwarmSheet"
        component={NitroSwarmSheetRoute}
        getId={({ params }) => `swarm:${params.environmentId}:${params.threadId}`}
        options={{ title: m(msg("Swarm board")), headerShown: false }}
      />
      <AgyDetailStack.Screen
        name="NitroEscalateToSwarm"
        component={NitroEscalateToSwarmRoute}
        options={{ title: m(msg("Escalate to Swarm")), headerShown: false }}
      />
      <AgyDetailStack.Screen
        name="NitroConsolidationReview"
        component={NitroConsolidationReviewRoute}
        options={{ title: m(msg("Consolidate learnings")), headerShown: false }}
      />
    </>
  );
}
