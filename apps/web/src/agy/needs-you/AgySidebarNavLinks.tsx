import { useNavigate } from "@tanstack/react-router";
import { useGT } from "gt-react";
import { InboxIcon, LayersIcon, PanelRightOpenIcon } from "lucide-react";

import { Badge } from "~/components/ui/badge";
import { Button } from "~/components/ui/button";
import { SidebarMenuButton, SidebarMenuItem, useSidebarMobile } from "~/components/ui/sidebar";
import { useAgyBotsV2EnvironmentIds } from "~/state/agyBotsV2";
import { toggleAgyNeedsYouDrawer, useAgyNeedsYouCounts } from "~/state/agyNeedsYou";

export function AgySidebarNavLinks() {
  const gt = useGT();
  const navigate = useNavigate();
  const { isMobile, setOpenMobile } = useSidebarMobile();
  const v2Environments = useAgyBotsV2EnvironmentIds();
  const counts = useAgyNeedsYouCounts();

  if (v2Environments.length === 0) return null;

  const closeMobileSidebar = () => {
    if (isMobile) setOpenMobile(false);
  };

  return (
    <>
      <SidebarMenuItem>
        <div className="flex items-center gap-0.5">
          <SidebarMenuButton
            className="flex-1"
            onClick={() => {
              closeMobileSidebar();
              void navigate({ to: "/needs-you" });
            }}
            size="sm"
          >
            <InboxIcon className="size-3.5 shrink-0" />
            <span className="truncate">{gt`Needs You`}</span>
            {counts.open > 0 ? (
              <Badge
                className="ml-auto"
                size="sm"
                variant={counts.critical > 0 ? "destructive" : "warning"}
              >
                {counts.open}
              </Badge>
            ) : null}
          </SidebarMenuButton>
          <Button
            aria-label={gt`Toggle Needs You Drawer`}
            onClick={() => {
              closeMobileSidebar();
              toggleAgyNeedsYouDrawer();
            }}
            size="icon-xs"
            variant="ghost"
          >
            <PanelRightOpenIcon className="size-3.5" />
          </Button>
        </div>
      </SidebarMenuItem>
      <SidebarMenuItem>
        <SidebarMenuButton
          onClick={() => {
            closeMobileSidebar();
            void navigate({ to: "/spaces" });
          }}
          size="sm"
        >
          <LayersIcon className="size-3.5 shrink-0" />
          <span className="truncate">{gt`Shared Spaces`}</span>
        </SidebarMenuButton>
      </SidebarMenuItem>
    </>
  );
}
