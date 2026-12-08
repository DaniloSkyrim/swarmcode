// Fork: compact live Swarm status bar mounted on ThreadScreen whenever a thread participates
// in or coordinates a Swarm. 1-click opens NitroSwarmSheet.
import type { EnvironmentId, ThreadId } from "@t3tools/contracts";
import { msg } from "gt-i18n";
import { Text, View } from "nitro-ui-renderer";

import { useMessages } from "../../../i18n/messages.ts";
import {
  isThreadInActiveSwarm,
  useActiveSwarmThreads,
  useAgySwarm,
  useAgySwarmBudgetBurn,
  useAgySwarmProgress,
} from "../../../state/agySwarm.ts";
import { Icon } from "../../../ui/Icon.tsx";
import { Pressable } from "../../../ui/Pressable.tsx";
import { useTheme } from "../../../ui/theme.ts";
import { dismissKeyboard } from "../../../ui/uikit.ts";
import { SwarmBadge } from "./NitroSwarmPrimitives.tsx";
import { summarizeSwarmHeader } from "./swarm.logic.ts";

export interface NitroSwarmBarTarget {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
}

export interface NitroSwarmBarProps {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly onOpenSwarmSheet: (target: NitroSwarmBarTarget) => void;
}

export function NitroSwarmBar(props: NitroSwarmBarProps) {
  const theme = useTheme();
  const m = useMessages();
  const activeSwarms = useActiveSwarmThreads([props.environmentId]);
  const threadIsActive = isThreadInActiveSwarm(activeSwarms, props.environmentId, props.threadId);
  const { swarm } = useAgySwarm(
    threadIsActive ? props.environmentId : null,
    threadIsActive ? props.threadId : null,
  );
  const progress = useAgySwarmProgress(swarm);
  const budgetBurn = useAgySwarmBudgetBurn(swarm);

  const handleOpen = () => {
    dismissKeyboard();
    props.onOpenSwarmSheet({
      environmentId: props.environmentId,
      threadId: props.threadId,
    });
  };

  if (swarm === null) {
    if (!threadIsActive) return null;
    return (
      <View
        layout={{
          paddingLeft: 14,
          paddingRight: 14,
          paddingTop: 6,
          paddingBottom: 6,
        }}
      >
        <Pressable
          onPress={handleOpen}
          layout={{
            flexDirection: "row",
            alignItems: "center",
            gap: 8,
            paddingLeft: 12,
            paddingRight: 12,
            paddingTop: 9,
            paddingBottom: 9,
            borderWidth: 1,
          }}
          style={{
            background: theme.groupedCard,
            borderColor: theme.borderSubtle,
            cornerRadius: 16,
          }}
        >
          <Icon name="flowchart" size={16} color={theme.primaryText} />
          <Text fontSize={13} fontWeight="semibold" color={theme.foreground} layout={{ flex: 1 }}>
            {m(msg("Live swarm active…"))}
          </Text>
          <Icon name="chevron.right" size={13} color={theme.tertiary} />
        </Pressable>
      </View>
    );
  }

  const summary = summarizeSwarmHeader(swarm, progress, budgetBurn);
  const title = summary.title.length > 0 ? summary.title : m(msg("Swarm board"));
  const kindLabel =
    swarm.kind === "boost"
      ? m(msg("Boost"))
      : swarm.kind === "teamwork"
        ? m(msg("Teamwork"))
        : null;

  const statusParts: string[] = [];
  if (summary.isDone) {
    statusParts.push(m(msg("Completed")));
  } else {
    if (summary.workingCount > 0) {
      statusParts.push(m(msg`${{ count: summary.workingCount }} active`));
    }
    if (summary.waitingCount > 0) {
      statusParts.push(m(msg`${{ count: summary.waitingCount }} waiting`));
    }
    if (summary.stalledCount > 0) {
      statusParts.push(m(msg`${{ count: summary.stalledCount }} stalled`));
    }
    if (statusParts.length === 0) {
      statusParts.push(m(msg`${{ count: summary.liveCount }} members`));
    }
  }

  return (
    <View
      layout={{
        paddingLeft: 14,
        paddingRight: 14,
        paddingTop: 6,
        paddingBottom: 6,
      }}
    >
      <Pressable
        onPress={handleOpen}
        layout={{
          flexDirection: "row",
          alignItems: "center",
          gap: 8,
          paddingLeft: 12,
          paddingRight: 12,
          paddingTop: 9,
          paddingBottom: 9,
          borderWidth: 1,
        }}
        style={{
          background: theme.groupedCard,
          borderColor:
            summary.budgetStatus === "exceeded"
              ? theme.dangerBorder
              : summary.stalledCount > 0 || summary.showBudgetWarning
                ? theme.warningBorder
                : theme.borderSubtle,
          cornerRadius: 16,
        }}
      >
        <Icon name="flowchart" size={16} color={summary.isDone ? theme.done : theme.primaryText} />
        <View layout={{ flex: 1, minWidth: 0, gap: 3 }}>
          <View
            layout={{
              flexDirection: "row",
              alignItems: "center",
              gap: 6,
              minWidth: 0,
            }}
          >
            <Text
              fontSize={13}
              fontWeight="bold"
              color={theme.foreground}
              numberOfLines={1}
              layout={{ flexShrink: 1, minWidth: 0 }}
            >
              {title}
            </Text>
            {kindLabel ? <SwarmBadge label={kindLabel} tone="muted" /> : null}
            {summary.strategyPreset ? (
              <SwarmBadge label={m(summary.strategyPreset.label)} tone="primary" />
            ) : null}
          </View>
          <View
            layout={{
              flexDirection: "row",
              alignItems: "center",
              flexWrap: "wrap",
              gap: 6,
            }}
          >
            <Text fontSize={12} color={theme.secondary} numberOfLines={1}>
              {statusParts.join(" · ")}
            </Text>
            {summary.showProgressPercent ? (
              <SwarmBadge label={m(msg`${{ percent: summary.progressPercent }}%`)} tone="success" />
            ) : null}
            {summary.pausedCount > 0 && !summary.isDone ? (
              <SwarmBadge label={m(msg("Paused"))} tone="warning" icon="pause" />
            ) : null}
            {summary.showBudgetWarning ? (
              <SwarmBadge
                label={
                  summary.budgetStatus === "exceeded"
                    ? m(msg("Budget cap"))
                    : summary.budgetPeakPercent !== null
                      ? m(msg`Budget ${{ percent: summary.budgetPeakPercent }}%`)
                      : m(msg("Budget >=80%"))
                }
                tone={summary.budgetStatus === "exceeded" ? "danger" : "warning"}
                icon="exclamationmark.triangle"
              />
            ) : null}
          </View>
        </View>
        <Icon name="chevron.right" size={14} color={theme.tertiary} />
      </Pressable>
    </View>
  );
}
