import type { ScopedNeedsYouItem } from "@t3tools/client-runtime/agy/selectors";
import type { EnvironmentId, ThreadId } from "@t3tools/contracts";
import { useNavigate } from "@tanstack/react-router";
import { T, useGT, Var } from "gt-react";
import { ExpandIcon, InboxIcon } from "lucide-react";
import { lazy, Suspense, useState } from "react";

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

const LazyAgyNeedsYouInboxView = lazy(() =>
  import("./AgyNeedsYouInboxView").then((module) => ({ default: module.AgyNeedsYouInboxView })),
);
const LazyAgyConsolidationModal = lazy(() =>
  import("~/agy/unification/AgyConsolidationModal").then((module) => ({
    default: module.AgyConsolidationModal,
  })),
);

function AgyNeedsYouDrawerOpenBadge() {
  const counts = useAgyNeedsYouCounts();
  if (counts.open <= 0) return null;
  return (
    <Badge variant={counts.critical > 0 ? "destructive" : "warning"} size="sm">
      <T>
        <Var>{counts.open}</Var> open
      </T>
    </Badge>
  );
}

export interface AgyNeedsYouDrawerProps {
  readonly open?: boolean | undefined;
  readonly onOpenChange?: ((open: boolean) => void) | undefined;
}

export function AgyNeedsYouDrawer({ open, onOpenChange }: AgyNeedsYouDrawerProps = {}) {
  const gt = useGT();
  const navigate = useNavigate();
  const storeOpen = useAgyNeedsYouDrawerOpen();
  const [consolidationTarget, setConsolidationTarget] = useState<{
    readonly environmentId: EnvironmentId;
    readonly threadId: ThreadId;
    readonly swarmTitle: string;
    readonly proposalId: string;
  } | null>(null);

  const resolvedOpen = open ?? storeOpen;
  const handleOpenChange = (nextOpen: boolean) => {
    if (onOpenChange) {
      onOpenChange(nextOpen);
    } else {
      setAgyNeedsYouDrawerOpen(nextOpen);
    }
  };

  const handleReviewConsolidation = (item: ScopedNeedsYouItem, consolidationId: string) => {
    if (item.threadId === null) return;
    handleOpenChange(false);
    setConsolidationTarget({
      environmentId: item.environmentId,
      threadId: item.threadId,
      swarmTitle: item.title,
      proposalId: consolidationId,
    });
  };

  return (
    <>
      <Sheet open={resolvedOpen} onOpenChange={handleOpenChange}>
        {resolvedOpen ? (
          <SheetPopup side="right" className="w-full max-w-xl">
            <SheetHeader>
              <div className="flex items-center justify-between gap-2 pr-8">
                <div className="flex items-center gap-2">
                  <InboxIcon aria-hidden className="size-4 text-muted-foreground" />
                  <SheetTitle>{gt`Needs You`}</SheetTitle>
                  <AgyNeedsYouDrawerOpenBadge />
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
              <Suspense fallback={null}>
                <LazyAgyNeedsYouInboxView
                  mode="drawer"
                  onItemNavigated={() => handleOpenChange(false)}
                  onReviewConsolidation={handleReviewConsolidation}
                />
              </Suspense>
            </div>
          </SheetPopup>
        ) : null}
      </Sheet>
      {consolidationTarget !== null ? (
        <Suspense fallback={null}>
          <LazyAgyConsolidationModal
            open
            onOpenChange={(nextOpen) => {
              if (!nextOpen) setConsolidationTarget(null);
            }}
            environmentId={consolidationTarget.environmentId}
            threadId={consolidationTarget.threadId}
            swarmTitle={consolidationTarget.swarmTitle}
            proposalId={consolidationTarget.proposalId}
          />
        </Suspense>
      ) : null}
    </>
  );
}
