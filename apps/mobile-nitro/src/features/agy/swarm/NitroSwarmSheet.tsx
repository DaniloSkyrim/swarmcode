// Fork: Full Swarm v2 live inspector screen for Mobile-Nitro with 5 segmented tabs:
// Overview | DAG | Board | Members | Worktrees.
import type { EnvironmentId, ThreadId } from "@t3tools/contracts";
import { msg } from "gt-i18n";
import { useState } from "react";
import { Text, View } from "nitro-ui-renderer";

import { useMessages } from "../../../i18n/messages.ts";
import {
  useAgySwarm,
  useAgySwarmBudgetBurn,
  useAgySwarmProgress,
  useSwarmSnapshotCommand,
} from "../../../state/agySwarm.ts";
import { ActivityIndicator } from "../../../ui/ActivityIndicator.tsx";
import { Button } from "../../../ui/Button.tsx";
import { NavigationBar } from "../../../ui/NavigationBar.tsx";
import { ScrollPage } from "../../../ui/ScrollPage.tsx";
import { SegmentedControl } from "../../../ui/SegmentedControl.tsx";
import { useTheme } from "../../../ui/theme.ts";
import { NitroSwarmBoardTab } from "./NitroSwarmBoardTab.tsx";
import { NitroSwarmDagTab } from "./NitroSwarmDagTab.tsx";
import { NitroSwarmMembersTab, type NitroSwarmThreadTarget } from "./NitroSwarmMembersTab.tsx";
import {
  NitroSwarmOverviewTab,
  type NitroSwarmConsolidationTarget,
} from "./NitroSwarmOverviewTab.tsx";
import { SwarmEmptyState } from "./NitroSwarmPrimitives.tsx";
import { NitroSwarmWorktreesTab } from "./NitroSwarmWorktreesTab.tsx";
import { summarizeSwarmHeader, type SwarmSheetTab } from "./swarm.logic.ts";

export interface NitroSwarmSheetProps {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly initialTab?: SwarmSheetTab;
  readonly onOpenThread?: (target: NitroSwarmThreadTarget) => void;
  readonly onOpenConsolidation?: (target: NitroSwarmConsolidationTarget) => void;
  readonly onClose?: () => void;
}

export function NitroSwarmSheet(props: NitroSwarmSheetProps) {
  const theme = useTheme();
  const m = useMessages();
  const { swarm, loaded, isPending, error } = useAgySwarm(props.environmentId, props.threadId);
  const progress = useAgySwarmProgress(swarm);
  const budgetBurn = useAgySwarmBudgetBurn(swarm);
  const snapshotCmd = useSwarmSnapshotCommand(props.environmentId);

  const [activeTab, setActiveTab] = useState<SwarmSheetTab>(props.initialTab ?? "overview");
  const [refreshing, setRefreshing] = useState(false);

  const summary = swarm ? summarizeSwarmHeader(swarm, progress, budgetBurn) : null;
  const headerTitle = summary && summary.title.length > 0 ? summary.title : m(msg("Swarm board"));
  const headerSubtitle = summary
    ? summary.isDone
      ? m(msg`Completed · ${{ count: summary.liveCount }} members`)
      : m(
          msg`${{ active: summary.workingCount }} active · ${{ waiting: summary.waitingCount }} waiting · ${{ percent: summary.progressPercent }}%`,
        )
    : m(msg("Live Swarm Inspector"));

  const handleRefresh = async () => {
    if (refreshing || !snapshotCmd.allowed) return;
    setRefreshing(true);
    await snapshotCmd.run({ threadId: props.threadId });
    setRefreshing(false);
  };

  return (
    <View layout={{ flex: 1 }} style={{ background: theme.sheet }}>
      <NavigationBar
        title={{
          text: headerTitle,
          subtitle: headerSubtitle,
        }}
        actions={{
          items: props.onClose
            ? [{ id: "close", title: m(msg("Close")), systemImage: "xmark" }]
            : [
                {
                  id: "refresh",
                  title: m(msg("Refresh")),
                  systemImage: "arrow.triangle.2.circlepath",
                },
              ],
          onSelect: (id) => {
            if (id === "close") props.onClose?.();
            else if (id === "refresh") void handleRefresh();
          },
        }}
      />

      <View
        layout={{
          paddingLeft: 16,
          paddingRight: 16,
          paddingTop: 10,
          paddingBottom: 10,
        }}
      >
        <SegmentedControl<SwarmSheetTab>
          options={[
            { value: "overview", label: m(msg("Overview")) },
            { value: "dag", label: m(msg("DAG")) },
            { value: "board", label: m(msg("Board")) },
            { value: "members", label: m(msg("Members")) },
            { value: "worktrees", label: m(msg("Worktrees")) },
          ]}
          selected={activeTab}
          onSelect={setActiveTab}
          compact
        />
      </View>

      <ScrollPage
        gap={14}
        paddingTop={4}
        paddingBottom={28}
        paddingHorizontal={16}
        background={theme.sheet}
      >
        {error !== null ? (
          <SwarmEmptyState
            key="error"
            icon="exclamationmark.triangle"
            title={m(msg("Could not load swarm"))}
            description={error}
            action={
              <Button
                label={refreshing ? m(msg("Retrying…")) : m(msg("Retry"))}
                tone="secondary"
                compact
                disabled={refreshing}
                onPress={() => void handleRefresh()}
              />
            }
          />
        ) : swarm === null ? (
          !loaded || isPending ? (
            <View
              key="loading"
              layout={{ alignItems: "center", justifyContent: "center", paddingTop: 48, gap: 10 }}
            >
              <ActivityIndicator />
              <Text fontSize={14} color={theme.secondary}>
                {m(msg("Connecting to live swarm…"))}
              </Text>
            </View>
          ) : (
            <SwarmEmptyState
              key="empty"
              icon="flowchart"
              title={m(msg("No active swarm on this thread"))}
              description={m(
                msg(
                  "Start a swarm with /swarm, /teamwork, or /boost to inspect live progress here.",
                ),
              )}
            />
          )
        ) : (
          <View key={`tab-${activeTab}`}>
            {activeTab === "overview" ? (
              <NitroSwarmOverviewTab
                environmentId={props.environmentId}
                threadId={props.threadId}
                swarm={swarm}
                {...(props.onOpenConsolidation
                  ? { onOpenConsolidation: props.onOpenConsolidation }
                  : {})}
                onJumpToTab={(tab) => setActiveTab(tab)}
              />
            ) : null}
            {activeTab === "dag" ? (
              <NitroSwarmDagTab
                environmentId={props.environmentId}
                threadId={props.threadId}
                swarm={swarm}
              />
            ) : null}
            {activeTab === "board" ? (
              <NitroSwarmBoardTab
                environmentId={props.environmentId}
                threadId={props.threadId}
                swarm={swarm}
              />
            ) : null}
            {activeTab === "members" ? (
              <NitroSwarmMembersTab
                environmentId={props.environmentId}
                threadId={props.threadId}
                swarm={swarm}
                {...(props.onOpenThread ? { onOpenThread: props.onOpenThread } : {})}
              />
            ) : null}
            {activeTab === "worktrees" ? (
              <NitroSwarmWorktreesTab
                environmentId={props.environmentId}
                threadId={props.threadId}
                swarm={swarm}
              />
            ) : null}
          </View>
        )}
      </ScrollPage>
    </View>
  );
}
