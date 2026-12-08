import { msg } from "gt-i18n";

import { useMessages } from "../../../i18n/messages.ts";
import { createSheetSplitNavigator } from "../../../navigation/createSheetSplitNavigator.tsx";
import { detailScreens } from "../../../navigation/detailScreens.tsx";
import { routePresentation } from "../../../navigation/routePresentations.ts";
import { SplitEmptyDetail } from "../../../navigation/SplitEmptyDetail.tsx";
import type { TabStackRoutes } from "../../../routes.ts";
import { formatNeedsYouBadge, useOpenNeedsYouCount } from "../../../state/agyNeedsYou.ts";
import { NitroBotsHubRoute } from "./NitroAgyRouteScreens.tsx";

const BotsTabStack = createSheetSplitNavigator<TabStackRoutes>();

/** Live Needs You badge string for the `"bots"` bottom tab (`undefined` when 0 or no V2 servers). */
export function useBotsTabBadge(): string | undefined {
  const openCount = useOpenNeedsYouCount();
  return formatNeedsYouBadge(openCount);
}

/** Split navigator root for the `"bots"` tab (Hive hub + all shared detail & Agy screens). */
export function BotsTab() {
  const m = useMessages();
  return (
    <BotsTabStack.Navigator
      tabName="BotsTab"
      initialRouteName="BotsHub"
      screenOptions={routePresentation}
      placeholder={<SplitEmptyDetail kind="bots" />}
    >
      <BotsTabStack.Screen
        name="BotsHub"
        component={NitroBotsHubRoute}
        options={{ title: m(msg({ context: "navigation tab, persistent AI bots" })`Bots`) }}
      />
      {detailScreens(m)}
    </BotsTabStack.Navigator>
  );
}
