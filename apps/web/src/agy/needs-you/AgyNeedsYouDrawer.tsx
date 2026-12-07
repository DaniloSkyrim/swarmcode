import { useNavigate } from "@tanstack/react-router";
import { T, useGT, Var } from "gt-react";
import { ExpandIcon, InboxIcon } from "lucide-react";

import { Badge } from "~/components/ui/badge";
import { Button } from "~/components/ui/button";
import {
  Sheet,
  SheetDescription,
  SheetHeader,
  SheetPopup,
  SheetTitle,
} from "~/components/ui/sheet";
import {
  setAgyNeedsYouDrawerOpen,
  useAgyNeedsYouCounts,
  useAgyNeedsYouDrawerOpen,
} from "~/state/agyNeedsYou";
import { AgyNeedsYouInboxView } from "./AgyNeedsYouInboxView";

export interface AgyNeedsYouDrawerProps {
  readonly open?: boolean | undefined;
  readonly onOpenChange?: ((open: boolean) => void) | undefined;
}

export function AgyNeedsYouDrawer({ open, onOpenChange }: AgyNeedsYouDrawerProps = {}) {
  const gt = useGT();
  const navigate = useNavigate();
  const storeOpen = useAgyNeedsYouDrawerOpen();
  const counts = useAgyNeedsYouCounts();

  const resolvedOpen = open ?? storeOpen;
  const handleOpenChange = (nextOpen: boolean) => {
    if (onOpenChange) {
      onOpenChange(nextOpen);
    } else {
      setAgyNeedsYouDrawerOpen(nextOpen);
    }
  };

  return (
    <Sheet open={resolvedOpen} onOpenChange={handleOpenChange}>
      <SheetPopup side="right" className="w-full max-w-xl">
        <SheetHeader>
          <div className="flex items-center justify-between gap-2 pr-8">
            <div className="flex items-center gap-2">
              <InboxIcon aria-hidden className="size-4 text-muted-foreground" />
              <SheetTitle>{gt`Needs You`}</SheetTitle>
              {counts.open > 0 ? (
                <Badge variant={counts.critical > 0 ? "destructive" : "warning"} size="sm">
                  <T>
                    <Var>{counts.open}</Var> open
                  </T>
                </Badge>
              ) : null}
            </div>
            <Button
              size="xs"
              variant="outline"
              onClick={() => {
                handleOpenChange(false);
                void navigate({ to: "/needs-you" });
              }}
            >
              <ExpandIcon aria-hidden />
              {gt`Full View`}
            </Button>
          </div>
          <SheetDescription>
            {gt`Resolve bot & swarm approvals, questions, auth handoffs, and alerts inline.`}
          </SheetDescription>
        </SheetHeader>
        <div className="flex min-h-0 flex-1 flex-col overflow-hidden px-6 pb-6">
          <AgyNeedsYouInboxView mode="drawer" onItemNavigated={() => handleOpenChange(false)} />
        </div>
      </SheetPopup>
    </Sheet>
  );
}
