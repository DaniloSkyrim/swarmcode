import { LegendList } from "@legendapp/list/react";
import {
  groupNeedsYouItems,
  summarizeNeedsYouCounts,
  type NeedsYouFilterOptions,
  type ScopedNeedsYouItem,
} from "@t3tools/client-runtime/agy/selectors";
import type { EnvironmentId, ThreadId } from "@t3tools/contracts";
import { useNavigate } from "@tanstack/react-router";
import { msg, part, plural, T, useGT, useMessages, Var, type Msg } from "gt-react";
import { CheckCircle2Icon, InboxIcon, SearchIcon } from "lucide-react";
import { useState } from "react";

import { AgyConsolidationModal } from "~/agy/unification";
import { WorkspacePageHeader } from "~/components/WorkspacePageHeader";
import { Badge } from "~/components/ui/badge";
import { Button } from "~/components/ui/button";
import {
  Empty,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "~/components/ui/empty";
import { InputGroup, InputGroupAddon, InputGroupInput } from "~/components/ui/input-group";
import { SidebarInset } from "~/components/ui/sidebar";
import { isElectron } from "~/env";
import { useEnvironments } from "~/state/environments";
import { useAgyNeedsYouAcross } from "~/state/agyNeedsYou";
import { AgyNeedsYouItemCard } from "./AgyNeedsYouItemCard";

type NeedsYouFilterTab =
  | "all"
  | "approval"
  | "question"
  | "auth_handoff"
  | "failure_alert"
  | "deliverable_review"
  | "bot"
  | "swarm"
  | "snoozed"
  | "history";

const FILTER_TAB_ORDER: readonly NeedsYouFilterTab[] = [
  "all",
  "approval",
  "question",
  "auth_handoff",
  "failure_alert",
  "deliverable_review",
  "bot",
  "swarm",
  "snoozed",
  "history",
];

const FILTER_TAB_LABELS: Readonly<Record<NeedsYouFilterTab, string | Msg>> = {
  all: msg({ context: "needs you filter tab" })`All`,
  approval: msg({ context: "needs you filter tab" })`Approvals`,
  question: msg({ context: "needs you filter tab" })`Questions`,
  auth_handoff: msg({ context: "needs you filter tab" })`Auth Handoffs`,
  failure_alert: msg({ context: "needs you filter tab" })`Failures`,
  deliverable_review: msg({ context: "needs you filter tab" })`Deliverables`,
  bot: msg({ context: "needs you filter tab" })`Bots`,
  swarm: msg({ context: "needs you filter tab" })`Swarms`,
  snoozed: msg({ context: "needs you filter tab" })`Snoozed`,
  history: msg({ context: "needs you filter tab" })`History`,
};

function buildFilterOptions(tab: NeedsYouFilterTab, query: string): NeedsYouFilterOptions {
  const trimmed = query.trim();
  const base: NeedsYouFilterOptions = trimmed.length > 0 ? { query: trimmed } : {};
  switch (tab) {
    case "all":
      return { ...base, bucket: "open" };
    case "snoozed":
      return { ...base, bucket: "snoozed" };
    case "history":
      return { ...base, bucket: "history" };
    case "bot":
      return { ...base, bucket: "open", source: "bot" };
    case "swarm":
      return { ...base, bucket: "open", source: "swarm" };
    case "approval":
    case "question":
    case "auth_handoff":
    case "failure_alert":
    case "deliverable_review":
      return { ...base, bucket: "open", kind: tab };
  }
}

export interface AgyNeedsYouInboxViewProps {
  readonly mode?: "page" | "drawer" | undefined;
  readonly environmentIds?: readonly EnvironmentId[] | undefined;
  readonly onItemNavigated?: (() => void) | undefined;
  readonly onReviewConsolidation?:
    | ((item: ScopedNeedsYouItem, consolidationId: string) => void)
    | undefined;
}

export function AgyNeedsYouInboxView({
  mode = "page",
  environmentIds,
  onItemNavigated,
  onReviewConsolidation,
}: AgyNeedsYouInboxViewProps) {
  const gt = useGT();
  const m = useMessages();
  const navigate = useNavigate();
  const { environments } = useEnvironments();
  const snapshot = useAgyNeedsYouAcross(environmentIds);

  const [activeTab, setActiveTab] = useState<NeedsYouFilterTab>("all");
  const [searchQuery, setSearchQuery] = useState("");
  const [localConsolidation, setLocalConsolidation] = useState<{
    readonly environmentId: EnvironmentId;
    readonly threadId: ThreadId;
    readonly swarmTitle: string;
    readonly proposalId: string;
  } | null>(null);

  const environmentLabelById = new Map<EnvironmentId, string>();
  for (const env of environments) {
    environmentLabelById.set(env.environmentId, env.label);
  }
  const showEnvironmentBadges = environmentLabelById.size > 1;

  const allCounts = summarizeNeedsYouCounts(snapshot.items);
  const openBotsCount = snapshot.items.filter(
    (item) => item.status === "open" && item.source === "bot",
  ).length;
  const openSwarmsCount = snapshot.items.filter(
    (item) => item.status === "open" && item.source === "swarm",
  ).length;

  const grouped = groupNeedsYouItems(snapshot.items, buildFilterOptions(activeTab, searchQuery));
  const visibleItems = grouped.sorted;

  const countForTab = (tab: NeedsYouFilterTab): number => {
    switch (tab) {
      case "all":
        return allCounts.open;
      case "approval":
        return allCounts.approvals;
      case "question":
        return allCounts.questions;
      case "auth_handoff":
        return allCounts.authHandoffs;
      case "failure_alert":
        return allCounts.failures;
      case "deliverable_review":
        return allCounts.deliverables;
      case "bot":
        return openBotsCount;
      case "swarm":
        return openSwarmsCount;
      case "snoozed":
        return allCounts.snoozed;
      case "history":
        return allCounts.history;
    }
  };

  const handleOpenThread = (environmentId: EnvironmentId, threadId: ThreadId) => {
    onItemNavigated?.();
    void navigate({
      to: "/$environmentId/$threadId",
      params: { environmentId, threadId },
    });
  };

  const handleReviewConsolidation = (item: ScopedNeedsYouItem, consolidationId: string) => {
    if (onReviewConsolidation) {
      onReviewConsolidation(item, consolidationId);
      return;
    }
    if (item.threadId === null) return;
    setLocalConsolidation({
      environmentId: item.environmentId,
      threadId: item.threadId,
      swarmTitle: item.title,
      proposalId: consolidationId,
    });
  };

  const renderCard = (item: ScopedNeedsYouItem) => (
    <AgyNeedsYouItemCard
      key={`${item.environmentId}:${item.id}`}
      item={item}
      compact={mode === "drawer"}
      environmentLabel={
        showEnvironmentBadges ? (environmentLabelById.get(item.environmentId) ?? null) : null
      }
      onOpenThread={handleOpenThread}
      onReviewConsolidation={handleReviewConsolidation}
    />
  );

  const content = (
    <div className="flex min-h-0 flex-1 flex-col gap-3">
      <div className="space-y-2.5">
        <div
          className="flex flex-wrap items-center gap-1.5"
          role="tablist"
          aria-label={gt`Filter Needs You items`}
        >
          {FILTER_TAB_ORDER.map((tab) => {
            const count = countForTab(tab);
            const selected = activeTab === tab;
            return (
              <Button
                key={tab}
                role="tab"
                aria-selected={selected}
                size="xs-pill"
                variant={selected ? "default" : "outline"}
                onClick={() => setActiveTab(tab)}
              >
                <span>{m(FILTER_TAB_LABELS[tab])}</span>
                {count > 0 ? (
                  <Badge size="sm" variant={selected ? "secondary" : "outline"}>
                    {count}
                  </Badge>
                ) : null}
              </Button>
            );
          })}
        </div>

        <InputGroup>
          <InputGroupAddon align="inline-start">
            <SearchIcon aria-hidden className="size-3.5 text-muted-foreground" />
          </InputGroupAddon>
          <InputGroupInput
            value={searchQuery}
            onChange={(event) => setSearchQuery(event.target.value)}
            placeholder={gt`Search approvals, questions, handoffs, bots, or swarms...`}
            aria-label={gt`Search Needs You inbox`}
          />
        </InputGroup>
      </div>

      {visibleItems.length === 0 ? (
        <div className="flex flex-1 items-center justify-center py-10">
          <Empty>
            <EmptyHeader>
              <EmptyMedia variant="icon">
                <CheckCircle2Icon aria-hidden />
              </EmptyMedia>
              <EmptyTitle>
                {activeTab === "snoozed"
                  ? gt`No snoozed items`
                  : activeTab === "history"
                    ? gt`No resolved or dismissed history yet`
                    : gt`You're all caught up`}
              </EmptyTitle>
              <EmptyDescription>
                {activeTab === "snoozed"
                  ? gt`Items you snooze will reappear here so you can unsnooze them anytime.`
                  : activeTab === "history"
                    ? gt`Resolved and dismissed items stay here so you can review or reopen them.`
                    : gt`Approvals, questions, auth handoffs, failure alerts, and deliverables from bots and swarms land here.`}
              </EmptyDescription>
            </EmptyHeader>
          </Empty>
        </div>
      ) : visibleItems.length > 25 ? (
        <div className="flex min-h-72 flex-1 flex-col overflow-hidden">
          <LegendList
            data={visibleItems}
            keyExtractor={(item) => `${item.environmentId}:${item.id}`}
            estimatedItemSize={190}
            recycleItems
            style={{ height: "100%", minHeight: 288, width: "100%" }}
            renderItem={({ item }) => <div className="pb-3">{renderCard(item)}</div>}
          />
        </div>
      ) : (
        <div className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto pb-4">
          {visibleItems.map((item) => renderCard(item))}
        </div>
      )}
    </div>
  );

  const localConsolidationModal =
    localConsolidation !== null ? (
      <AgyConsolidationModal
        open
        onOpenChange={(nextOpen) => {
          if (!nextOpen) setLocalConsolidation(null);
        }}
        environmentId={localConsolidation.environmentId}
        threadId={localConsolidation.threadId}
        swarmTitle={localConsolidation.swarmTitle}
        proposalId={localConsolidation.proposalId}
      />
    ) : null;

  if (mode === "drawer") {
    return (
      <div className="flex min-h-0 flex-1 flex-col">
        {content}
        {localConsolidationModal}
      </div>
    );
  }

  return (
    <SidebarInset className="flex h-full min-h-0 flex-col">
      <WorkspacePageHeader electron={isElectron}>
        <div className="flex min-w-0 flex-1 items-center gap-2.5">
          <InboxIcon aria-hidden className="size-4 text-muted-foreground" />
          <h1 className="truncate text-sm font-semibold text-foreground">{gt`Needs You`}</h1>
          {allCounts.open > 0 ? (
            <Badge variant={allCounts.critical > 0 ? "destructive" : "warning"} size="sm">
              <T>
                <Var>{allCounts.open}</Var> open
              </T>
            </Badge>
          ) : (
            <Badge variant="success" size="sm">
              {gt`Clear`}
            </Badge>
          )}
          {allCounts.critical > 0 ? (
            <span className="text-xs text-destructive-foreground">
              {gt`${plural({ count: allCounts.critical }, { one: part`${{ count: allCounts.critical }} critical`, other: part`${{ count: allCounts.critical }} critical` })}`}
            </span>
          ) : null}
        </div>
      </WorkspacePageHeader>

      <div className="mx-auto flex min-h-0 w-full max-w-5xl flex-1 flex-col px-4 py-4 sm:px-6">
        {content}
      </div>
      {localConsolidationModal}
    </SidebarInset>
  );
}
