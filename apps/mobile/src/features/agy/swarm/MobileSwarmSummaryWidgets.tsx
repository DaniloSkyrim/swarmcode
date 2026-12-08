// Fork: Swarm v2 Overview widgets (strategy badge, real DAG progress, rich timeline,
// and Final Executive Summary card).
import {
  computeSwarmProgress,
  getSwarmStrategyPreset,
  type AgySwarmProgressSource,
} from "@t3tools/client-runtime/agy/selectors";
import type {
  AgySwarmExecutiveSummary,
  AgySwarmExecutiveSummaryStatus,
  AgySwarmSnapshot,
  AgySwarmStrategyMode,
  AgySwarmTimelineEvent,
  AgySwarmTimelineEventKind,
  EnvironmentId,
  ThreadId,
} from "@t3tools/contracts";
import { msg, T, useGT, useMessages, Var, type Msg } from "gt-react-native";
import { View } from "react-native";

import { SymbolView, type AppSymbolName } from "../../../components/ui/AppSymbol";
import { AppText as Text } from "../../../components/ui/AppText";
import { Button } from "../../../components/ui/Button";
import { cn } from "../../../lib/cn";

export interface SwarmScreenTarget {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
}

const PROGRESS_SOURCE_LABELS = {
  dag: msg({ context: "swarm progress source" })`DAG`,
  milestones: msg({ context: "swarm progress source" })`Milestones`,
  tasks: msg({ context: "swarm progress source" })`Tasks`,
  members: msg({ context: "swarm progress source" })`Members`,
} as const satisfies Record<AgySwarmProgressSource, string | Msg>;

const TIMELINE_KIND_LABELS = {
  diff_landed: msg({ context: "swarm timeline event kind" })`Landed`,
  artifact: msg({ context: "swarm timeline event kind" })`Artifact`,
  screenshot: msg({ context: "swarm timeline event kind" })`Screenshot`,
  decision: msg({ context: "swarm timeline event kind" })`Decision`,
  gate: msg({ context: "swarm timeline event kind" })`Gate`,
  failover: msg({ context: "swarm timeline event kind" })`Failover`,
  recovery: msg({ context: "swarm timeline event kind" })`Recovery`,
} as const satisfies Record<AgySwarmTimelineEventKind, string | Msg>;

const TIMELINE_KIND_ICONS: Readonly<Record<AgySwarmTimelineEventKind, AppSymbolName>> = {
  diff_landed: "point.topleft.down.curvedto.point.bottomright.up",
  artifact: "doc.text",
  screenshot: "photo",
  decision: "checkmark.circle",
  gate: "exclamationmark.shield",
  failover: "arrow.left.arrow.right",
  recovery: "arrow.clockwise",
};

const EXEC_SUMMARY_STATUS_LABELS = {
  in_progress: msg({ context: "executive summary status" })`In progress`,
  completed: msg({ context: "executive summary status" })`Completed`,
  partial: msg({ context: "executive summary status" })`Partial`,
  blocked: msg({ context: "executive summary status" })`Blocked`,
} as const satisfies Record<AgySwarmExecutiveSummaryStatus, string | Msg>;

export function MobileSwarmStrategyBadge(props: { readonly strategy: AgySwarmStrategyMode }) {
  const resolve = useMessages();
  const preset = getSwarmStrategyPreset(props.strategy);
  return (
    <View
      testID="mobile-swarm-strategy-badge"
      className="flex-row items-center gap-1 rounded-md bg-screen px-1.5 py-0.5"
    >
      <SymbolView name="flowchart" size={11} tintColorClassName="accent-primary" />
      <Text className="text-[11px] font-t3-medium text-primary">{resolve(preset.label)}</Text>
    </View>
  );
}

export function MobileSwarmProgressCard(props: {
  readonly swarm: AgySwarmSnapshot;
  readonly onOpenDag?: () => void;
}) {
  const gt = useGT();
  const resolve = useMessages();
  const progress = computeSwarmProgress(props.swarm);

  const barTone =
    progress.failedNodes > 0
      ? "bg-danger"
      : progress.blockedNodes > 0 || progress.conflictCount > 0
        ? "bg-warning-foreground"
        : "bg-adaptive-emerald-600-400";

  return (
    <View
      testID="mobile-swarm-progress-card"
      className="gap-2 rounded-2xl border border-border bg-subtle/70 px-4 py-3"
    >
      <View className="flex-row items-center justify-between gap-2">
        <View className="flex-row items-center gap-1.5">
          <Text className="text-xs font-t3-bold text-foreground">
            <T>Progress</T>
          </Text>
          <View className="rounded-md bg-screen px-1.5 py-0.5">
            <Text className="text-[10px] font-t3-medium text-foreground-muted">
              {resolve(PROGRESS_SOURCE_LABELS[progress.source])}
            </Text>
          </View>
        </View>
        <Text className="font-mono text-xs font-t3-bold tabular-nums text-foreground">
          {progress.percent}%
        </Text>
      </View>

      <View className="h-2 overflow-hidden rounded-full bg-screen">
        <View
          className={cn("h-full rounded-full", barTone)}
          style={{ width: `${Math.min(100, Math.max(0, progress.percent))}%` }}
        />
      </View>

      <View className="flex-row flex-wrap items-center gap-x-3 gap-y-1">
        <Text className="text-xs text-foreground-muted tabular-nums">
          <T>
            <Var>{progress.doneNodes}</Var>/<Var>{progress.activeNodes}</Var> done
          </T>
        </Text>
        {progress.inProgressNodes > 0 ? (
          <Text className="text-xs text-foreground-muted tabular-nums">
            <T>
              <Var>{progress.inProgressNodes}</Var> active
            </T>
          </Text>
        ) : null}
        {progress.reviewNodes > 0 ? (
          <Text className="text-xs text-foreground-muted tabular-nums">
            <T>
              <Var>{progress.reviewNodes}</Var> review
            </T>
          </Text>
        ) : null}
        {progress.blockedNodes > 0 ? (
          <Text className="text-xs font-t3-medium text-warning-foreground tabular-nums">
            <T>
              <Var>{progress.blockedNodes}</Var> blocked
            </T>
          </Text>
        ) : null}
        {progress.failedNodes > 0 ? (
          <Text className="text-xs font-t3-medium text-danger-foreground tabular-nums">
            <T>
              <Var>{progress.failedNodes}</Var> failed
            </T>
          </Text>
        ) : null}
        {progress.conflictCount > 0 ? (
          <Text className="text-xs font-t3-medium text-warning-foreground tabular-nums">
            <T>
              <Var>{progress.conflictCount}</Var> conflicts
            </T>
          </Text>
        ) : null}
      </View>

      {props.onOpenDag ? (
        <View className="pt-0.5">
          <Button
            tone="text"
            size="compact"
            icon="flowchart"
            label={gt`Inspect task DAG`}
            onPress={props.onOpenDag}
          />
        </View>
      ) : null}
    </View>
  );
}

export function MobileSwarmTimelineSection(props: {
  readonly timeline: ReadonlyArray<AgySwarmTimelineEvent>;
}) {
  const resolve = useMessages();
  if (props.timeline.length === 0) return null;

  const recent = [...props.timeline].reverse().slice(0, 20);
  return (
    <View testID="mobile-swarm-timeline-section" className="gap-2">
      <View className="flex-row items-center justify-between px-1">
        <Text className="text-xs font-t3-medium text-foreground-muted">
          <T>Timeline</T>
        </Text>
        <Text className="font-mono text-xs tabular-nums text-foreground-muted">
          {props.timeline.length}
        </Text>
      </View>
      {recent.map((event) => (
        <View
          key={event.id ?? `${event.at}:${event.kind}:${event.title}`}
          className="flex-row items-start gap-2.5 rounded-2xl bg-subtle/60 px-3.5 py-2.5"
        >
          <View className="mt-0.5 size-7 items-center justify-center rounded-lg bg-screen">
            <SymbolView
              name={TIMELINE_KIND_ICONS[event.kind]}
              size={14}
              tintColorClassName={
                event.kind === "failover"
                  ? "accent-warning-foreground"
                  : event.kind === "diff_landed" || event.kind === "recovery"
                    ? "accent-primary"
                    : "accent-foreground-muted"
              }
            />
          </View>
          <View className="min-w-0 flex-1 gap-0.5">
            <View className="flex-row flex-wrap items-center gap-1.5">
              <View className="rounded-md bg-screen px-1.5 py-0.5">
                <Text className="text-[10px] font-t3-medium text-foreground-muted">
                  {resolve(TIMELINE_KIND_LABELS[event.kind])}
                </Text>
              </View>
              {event.member ? (
                <Text className="font-mono text-[11px] text-foreground-muted">@{event.member}</Text>
              ) : null}
            </View>
            <Text className="text-xs font-t3-medium text-foreground">{event.title}</Text>
            {event.summary ? (
              <Text className="text-xs text-foreground-muted">{event.summary}</Text>
            ) : null}
            {event.path ? (
              <Text selectable className="font-mono text-[11px] text-foreground-muted">
                {event.path}
              </Text>
            ) : null}
          </View>
        </View>
      ))}
    </View>
  );
}

export function MobileSwarmExecutiveSummaryCard(props: {
  readonly summary: AgySwarmExecutiveSummary;
}) {
  const resolve = useMessages();
  const { summary } = props;
  const statusClass =
    summary.status === "completed"
      ? "bg-adaptive-emerald-500-a12-a16 text-adaptive-emerald-700-300"
      : summary.status === "blocked"
        ? "bg-danger text-danger-foreground"
        : summary.status === "partial"
          ? "bg-warning text-warning-foreground"
          : "bg-screen text-foreground-muted";

  return (
    <View
      testID="mobile-swarm-executive-summary"
      className="gap-2.5 rounded-2xl border border-border bg-subtle px-4 py-3.5"
    >
      <View className="flex-row items-center justify-between gap-2">
        <Text className="text-xs font-t3-bold text-foreground">
          <T>Executive summary</T>
        </Text>
        <View className={cn("rounded-md px-1.5 py-0.5", statusClass)}>
          <Text className="text-[10px] font-t3-medium">
            {resolve(EXEC_SUMMARY_STATUS_LABELS[summary.status])}
          </Text>
        </View>
      </View>

      <Text className="text-sm font-t3-medium text-foreground">{summary.headline}</Text>

      <View className="flex-row flex-wrap items-center gap-x-3 gap-y-1">
        <Text className="font-mono text-xs tabular-nums text-foreground-muted">
          <T>
            <Var>{summary.filesChanged}</Var> files
          </T>
        </Text>
        <Text className="font-mono text-xs tabular-nums text-adaptive-emerald-700-300">
          +{summary.insertions}
        </Text>
        <Text className="font-mono text-xs tabular-nums text-danger-foreground">
          -{summary.deletions}
        </Text>
        <Text className="font-mono text-xs tabular-nums text-foreground-muted">
          <T>
            <Var>{summary.commitsLanded}</Var> commits
          </T>
        </Text>
      </View>

      {summary.verificationEvidence.length > 0 ? (
        <View className="gap-1">
          <Text className="text-[11px] font-t3-medium text-foreground-muted">
            <T>Verification</T>
          </Text>
          {summary.verificationEvidence.map((item) => (
            <Text key={`v-${item}`} className="text-xs text-foreground">
              • {item}
            </Text>
          ))}
        </View>
      ) : null}

      {summary.keyDecisions.length > 0 ? (
        <View className="gap-1">
          <Text className="text-[11px] font-t3-medium text-foreground-muted">
            <T>Key decisions</T>
          </Text>
          {summary.keyDecisions.map((item) => (
            <Text key={`d-${item}`} className="text-xs text-foreground-muted">
              • {item}
            </Text>
          ))}
        </View>
      ) : null}

      {summary.openIssues.length > 0 ? (
        <View className="gap-1">
          <Text className="text-[11px] font-t3-medium text-warning-foreground">
            <T>Open issues</T>
          </Text>
          {summary.openIssues.map((item) => (
            <Text key={`i-${item}`} className="text-xs text-warning-foreground">
              • {item}
            </Text>
          ))}
        </View>
      ) : null}

      {summary.artifacts.length > 0 ? (
        <View className="gap-1">
          <Text className="text-[11px] font-t3-medium text-foreground-muted">
            <T>Deliverables</T>
          </Text>
          {summary.artifacts.map((artifact) => (
            <View key={`${artifact.label}:${artifact.path}`} className="gap-0.5">
              <Text className="text-xs font-t3-medium text-foreground">{artifact.label}</Text>
              <Text selectable className="font-mono text-[11px] text-foreground-muted">
                {artifact.path}
              </Text>
            </View>
          ))}
        </View>
      ) : null}
    </View>
  );
}
