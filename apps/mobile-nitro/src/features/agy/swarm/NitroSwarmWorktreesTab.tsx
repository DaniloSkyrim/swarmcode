// Fork: Swarm v2 Guided Multi-Worktree Consolidation tab — dry-run preview across unmerged
// worktrees, clean vs conflict & dirty warnings, individual Inspect Diff, and 1-click Land All Clean.
import { runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import type {
  AgySwarmLandBatchResult,
  AgySwarmLandStrategy,
  AgySwarmSnapshot,
  AgySwarmWorktreeDiffResult,
  AgySwarmWorktreePreviewResult,
  EnvironmentId,
  ThreadId,
} from "@t3tools/contracts";
import { msg } from "gt-i18n";
import { useEffect, useState } from "react";
import { Text, View } from "nitro-ui-renderer";

import { m as formatMessage, useMessages } from "../../../i18n/messages.ts";
import {
  agySwarmEnvironment,
  useAgySwarmPermissions,
  useSwarmLand,
  useSwarmLandBatch,
  useSwarmWorktreeDiff,
  useSwarmWorktreePreview,
} from "../../../state/agySwarm.ts";
import { appAtomRegistry } from "../../../state/registry.ts";
import { Button } from "../../../ui/Button.tsx";
import { SegmentedControl } from "../../../ui/SegmentedControl.tsx";
import { useTheme } from "../../../ui/theme.ts";
import { alert, confirmAlert } from "../../../ui/uikit.ts";
import { Switch } from "../../settings/controls.tsx";
import {
  SwarmBadge,
  SwarmCard,
  SwarmChip,
  SwarmEmptyState,
  SwarmSectionHeader,
  type SwarmTone,
} from "./NitroSwarmPrimitives.tsx";
import {
  classifyWorktreePreviewItem,
  extractSwarmCommandError,
  summarizeWorktreePreview,
  type WorktreePreviewStatus,
} from "./swarm.logic.ts";

export interface NitroSwarmWorktreesTabProps {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly swarm: AgySwarmSnapshot;
}

function previewStatusLabelAndTone(
  status: WorktreePreviewStatus,
  m: ReturnType<typeof useMessages>,
): { readonly label: string; readonly tone: SwarmTone } {
  switch (status) {
    case "clean":
      return { label: m(msg("Clean")), tone: "success" };
    case "conflict":
      return { label: m(msg("Conflict")), tone: "danger" };
    case "dirty":
      return { label: m(msg("Dirty")), tone: "warning" };
    case "error":
      return { label: m(msg("Error")), tone: "danger" };
    case "no_commits":
      return { label: m(msg("Up to date")), tone: "muted" };
  }
}

export function NitroSwarmWorktreesTab(props: NitroSwarmWorktreesTabProps) {
  const theme = useTheme();
  const m = useMessages();
  const permissions = useAgySwarmPermissions(props.environmentId);
  const previewCmd = useSwarmWorktreePreview(props.environmentId);
  const diffCmd = useSwarmWorktreeDiff(props.environmentId);
  const landCmd = useSwarmLand(props.environmentId);
  const landBatchCmd = useSwarmLandBatch(props.environmentId);

  const [strategy, setStrategy] = useState<AgySwarmLandStrategy>("merge");
  const [killAfter, setKillAfter] = useState(false);
  const [loadingPreview, setLoadingPreview] = useState(false);
  const [previewError, setPreviewError] = useState<string | null>(null);
  const [preview, setPreview] = useState<AgySwarmWorktreePreviewResult | null>(null);
  const [batchResult, setBatchResult] = useState<AgySwarmLandBatchResult | null>(null);
  const [busyAction, setBusyAction] = useState<string | null>(null);
  const [expandedDiffMember, setExpandedDiffMember] = useState<string | null>(null);
  const [diffByMember, setDiffByMember] = useState<
    Readonly<Record<string, AgySwarmWorktreeDiffResult>>
  >({});

  const runPreview = async (nextStrategy: AgySwarmLandStrategy) => {
    if (!previewCmd.allowed) return;
    setLoadingPreview(true);
    setPreviewError(null);
    const result = await previewCmd.run({
      threadId: props.threadId,
      strategy: nextStrategy,
    });
    setLoadingPreview(false);
    const err = extractSwarmCommandError(result, m(msg("Could not preview swarm worktrees.")));
    if (err) {
      setPreviewError(err);
      return;
    }
    if (result._tag === "Success") {
      setPreview(result.value);
    }
  };

  useEffect(() => {
    if (!previewCmd.allowed) return;
    let cancelled = false;
    void Promise.resolve().then(async () => {
      if (cancelled) return;
      setLoadingPreview(true);
      setPreviewError(null);
      const result = await runAtomCommand(
        appAtomRegistry,
        agySwarmEnvironment.worktreePreview,
        {
          environmentId: props.environmentId,
          input: { threadId: props.threadId, strategy },
        },
        { reportFailure: false },
      );
      if (cancelled) return;
      setLoadingPreview(false);
      const err = extractSwarmCommandError(
        result,
        formatMessage(msg("Could not preview swarm worktrees.")),
      );
      if (err) {
        setPreviewError(err);
        return;
      }
      if (result._tag === "Success") {
        setPreview(result.value);
      }
    });
    return () => {
      cancelled = true;
    };
  }, [props.environmentId, props.threadId, strategy, previewCmd.allowed]);

  const summary = summarizeWorktreePreview(preview);

  const handleInspectDiff = async (memberName: string) => {
    if (expandedDiffMember === memberName) {
      setExpandedDiffMember(null);
      return;
    }
    setExpandedDiffMember(memberName);
    if (diffByMember[memberName] !== undefined) return;
    setBusyAction(`diff:${memberName}`);
    const result = await diffCmd.run({
      threadId: props.threadId,
      name: memberName,
      maxBytes: 24_000,
    });
    setBusyAction(null);
    const err = extractSwarmCommandError(result, m(msg("Could not load worktree diff.")));
    if (err) {
      alert(m(msg("Diff failed")), err);
      return;
    }
    if (result._tag === "Success") {
      setDiffByMember((prev) => ({ ...prev, [memberName]: result.value }));
    }
  };

  const handleLandSingle = async (memberName: string) => {
    if (!permissions.canLand || busyAction !== null) return;
    setBusyAction(`land:${memberName}`);
    const result = await landCmd.run({
      threadId: props.threadId,
      name: memberName,
      strategy,
      killAfter,
    });
    setBusyAction(null);
    const err = extractSwarmCommandError(result, m(msg("Could not land worktree.")));
    if (err) {
      alert(m(msg("Land failed")), err);
      return;
    }
    if (result._tag === "Success" && !result.value.landed) {
      alert(m(msg("Could not land cleanly")), result.value.message);
    }
    void runPreview(strategy);
  };

  const handleLandAllClean = async () => {
    if (
      !permissions.canLandBatch ||
      busyAction !== null ||
      summary.cleanLandableNames.length === 0
    ) {
      return;
    }
    const confirmed = await confirmAlert({
      title: m(msg`Land ${{ count: summary.cleanLandableNames.length }} clean worktrees?`),
      message: m(
        msg`Landing with ${strategy} strategy (stop on conflict enabled): ${{ names: summary.cleanLandableNames.join(", ") }}`,
      ),
      confirmTitle: m(msg("Land all clean")),
    });
    if (!confirmed) return;

    setBusyAction("land-batch");
    const result = await landBatchCmd.run({
      threadId: props.threadId,
      names: [...summary.cleanLandableNames],
      strategy,
      killAfter,
      stopOnConflict: true,
    });
    setBusyAction(null);
    const err = extractSwarmCommandError(result, m(msg("Batch land failed.")));
    if (err) {
      alert(m(msg("Batch land failed")), err);
      return;
    }
    if (result._tag === "Success") {
      setBatchResult(result.value);
      void runPreview(strategy);
    }
  };

  return (
    <View layout={{ gap: 12 }}>
      {/* Strategy & Controls Card */}
      <SwarmCard gap={10}>
        <SwarmSectionHeader
          title={m(msg("Guided worktree consolidation"))}
          subtitle={m(msg("Dry-run merge preview across worker branches"))}
          trailing={
            <SwarmChip
              icon="arrow.triangle.2.circlepath"
              label={loadingPreview ? m(msg("Checking…")) : m(msg("Refresh"))}
              disabled={loadingPreview || !permissions.canInspectWorktree}
              onPress={() => void runPreview(strategy)}
            />
          }
        />

        <SegmentedControl<AgySwarmLandStrategy>
          options={[
            { value: "merge", label: m(msg("Merge")) },
            { value: "squash", label: m(msg("Squash")) },
            { value: "cherry-pick", label: m(msg("Cherry-pick")) },
          ]}
          selected={strategy}
          onSelect={(next) => {
            setStrategy(next);
            setBatchResult(null);
          }}
          compact
        />

        <View
          layout={{
            flexDirection: "row",
            alignItems: "center",
            justifyContent: "space-between",
            gap: 10,
          }}
        >
          <Text fontSize={13} color={theme.foreground} layout={{ flex: 1 }}>
            {m(msg("Retire workers & delete worktrees after landing"))}
          </Text>
          <Switch value={killAfter} onChange={setKillAfter} />
        </View>

        {preview ? (
          <View layout={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
            <SwarmBadge label={m(msg`${{ count: summary.cleanCount }} clean`)} tone="success" />
            {summary.conflictCount > 0 ? (
              <SwarmBadge
                label={m(msg`${{ count: summary.conflictCount }} conflicts`)}
                tone="danger"
              />
            ) : null}
            {summary.dirtyCount > 0 ? (
              <SwarmBadge label={m(msg`${{ count: summary.dirtyCount }} dirty`)} tone="warning" />
            ) : null}
            {summary.errorCount > 0 ? (
              <SwarmBadge label={m(msg`${{ count: summary.errorCount }} errors`)} tone="danger" />
            ) : null}
          </View>
        ) : null}

        {permissions.canLandBatch && summary.cleanLandableNames.length > 0 ? (
          <Button
            label={
              busyAction === "land-batch"
                ? m(msg("Landing clean worktrees…"))
                : m(msg`Land all clean (${{ count: summary.cleanLandableNames.length }})`)
            }
            tone="primary"
            compact
            fullWidth
            icon="point.topleft.down.curvedto.point.bottomright.up"
            disabled={busyAction !== null || loadingPreview}
            onPress={() => void handleLandAllClean()}
          />
        ) : null}
      </SwarmCard>

      {/* Coordinator Dirty Warning */}
      {preview?.coordinatorDirty ? (
        <SwarmCard tone="warning" gap={6}>
          <Text fontSize={13} fontWeight="bold" color={theme.warningForeground}>
            {m(msg("Coordinator checkout has uncommitted changes"))}
          </Text>
          <Text fontSize={12} color={theme.warningForeground} numberOfLines={0}>
            {m(msg("Commit or stash coordinator changes before landing worker branches."))}
          </Text>
          {preview.coordinatorDirtyFiles.length > 0 ? (
            <Text fontSize={11} color={theme.warningForeground} numberOfLines={6}>
              {preview.coordinatorDirtyFiles.join("\n")}
            </Text>
          ) : null}
        </SwarmCard>
      ) : null}

      {/* Batch Result Report */}
      {batchResult ? (
        <SwarmCard tone={batchResult.failedName ? "warning" : "primary"} gap={6}>
          <Text fontSize={13} fontWeight="bold" color={theme.foreground}>
            {m(msg("Batch land report"))}
          </Text>
          <Text fontSize={12} color={theme.secondary} numberOfLines={0}>
            {batchResult.message}
          </Text>
          <View layout={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
            <SwarmBadge
              label={m(msg`${{ count: batchResult.landedNames.length }} landed`)}
              tone="success"
            />
            {batchResult.failedName ? (
              <SwarmBadge
                label={m(msg`Stopped at ${{ name: batchResult.failedName }}`)}
                tone="danger"
              />
            ) : null}
            {batchResult.skippedNames.length > 0 ? (
              <SwarmBadge
                label={m(msg`${{ count: batchResult.skippedNames.length }} skipped`)}
                tone="muted"
              />
            ) : null}
          </View>
        </SwarmCard>
      ) : null}

      {previewError ? (
        <SwarmCard tone="danger" gap={6}>
          <Text fontSize={13} color={theme.danger} numberOfLines={0}>
            {previewError}
          </Text>
        </SwarmCard>
      ) : null}

      {/* Worktree Preview Items */}
      {preview === null && loadingPreview ? (
        <SwarmCard padding={18}>
          <Text fontSize={13} color={theme.secondary}>
            {m(msg("Running merge dry-run preview…"))}
          </Text>
        </SwarmCard>
      ) : !preview || preview.items.length === 0 ? (
        <SwarmEmptyState
          icon="point.topleft.down.curvedto.point.bottomright.up"
          title={m(msg("No unmerged worker worktrees"))}
          description={m(
            msg("Workers running in isolated worktrees will appear here with merge previews."),
          )}
        />
      ) : (
        preview.items.map((item) => {
          const status = classifyWorktreePreviewItem(item);
          const statusBadge = previewStatusLabelAndTone(status, m);
          const isDiffOpen = expandedDiffMember === item.name;
          const diffData = diffByMember[item.name];

          return (
            <SwarmCard
              key={item.name}
              tone={
                status === "conflict" || status === "error"
                  ? "danger"
                  : status === "dirty"
                    ? "warning"
                    : "default"
              }
              gap={8}
            >
              <View
                layout={{
                  flexDirection: "row",
                  flexWrap: "wrap",
                  alignItems: "center",
                  gap: 6,
                }}
              >
                <Text fontSize={15} fontWeight="bold" color={theme.foreground}>
                  {item.name}
                </Text>
                <SwarmBadge label={statusBadge.label} tone={statusBadge.tone} />
                <SwarmBadge label={m(msg`${{ count: item.aheadCommits }} ahead`)} tone="neutral" />
              </View>

              <Text fontSize={12} color={theme.secondary} numberOfLines={1}>
                {`${item.branch} → ${item.baseBranch}`}
              </Text>

              <View layout={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
                <SwarmBadge
                  label={m(msg`${{ count: item.diffStat.filesChanged }} files`)}
                  tone="muted"
                />
                <SwarmBadge label={`+${item.diffStat.insertions}`} tone="success" />
                <SwarmBadge label={`-${item.diffStat.deletions}`} tone="danger" />
              </View>

              {item.dirtyFiles.length > 0 ? (
                <View layout={{ gap: 3 }}>
                  <Text fontSize={12} fontWeight="semibold" color={theme.warningForeground}>
                    {m(msg("Dirty / untracked files:"))}
                  </Text>
                  <Text fontSize={11} color={theme.warningForeground} numberOfLines={6}>
                    {item.dirtyFiles.join("\n")}
                  </Text>
                </View>
              ) : null}

              {item.conflicts.length > 0 ? (
                <View layout={{ gap: 3 }}>
                  <Text fontSize={12} fontWeight="semibold" color={theme.danger}>
                    {m(msg("Merge conflicts:"))}
                  </Text>
                  <Text fontSize={11} color={theme.danger} numberOfLines={6}>
                    {item.conflicts.join("\n")}
                  </Text>
                </View>
              ) : null}

              {item.error ? (
                <Text fontSize={12} color={theme.danger} numberOfLines={0}>
                  {item.error}
                </Text>
              ) : null}

              <View layout={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
                {permissions.canInspectWorktree ? (
                  <SwarmChip
                    icon="doc.text"
                    selected={isDiffOpen}
                    label={m(msg("Inspect Diff"))}
                    disabled={busyAction !== null}
                    onPress={() => void handleInspectDiff(item.name)}
                  />
                ) : null}
                {permissions.canLand && status === "clean" && !preview.coordinatorDirty ? (
                  <SwarmChip
                    icon="point.topleft.down.curvedto.point.bottomright.up"
                    tone="primary"
                    label={busyAction === `land:${item.name}` ? m(msg("Landing…")) : m(msg("Land"))}
                    disabled={busyAction !== null}
                    onPress={() => void handleLandSingle(item.name)}
                  />
                ) : null}
              </View>

              {isDiffOpen ? (
                <View layout={{ gap: 6, paddingTop: 4 }}>
                  {busyAction === `diff:${item.name}` ? (
                    <Text fontSize={12} color={theme.secondary}>
                      {m(msg("Loading diff…"))}
                    </Text>
                  ) : diffData ? (
                    <View
                      layout={{
                        paddingLeft: 10,
                        paddingRight: 10,
                        paddingTop: 8,
                        paddingBottom: 8,
                      }}
                      style={{ background: theme.codeBackground, cornerRadius: 10 }}
                    >
                      <Text
                        fontSize={11}
                        lineHeight={16}
                        color={theme.foreground}
                        numberOfLines={40}
                      >
                        {diffData.diff.slice(0, 4000) || m(msg("No diff lines."))}
                      </Text>
                    </View>
                  ) : null}
                </View>
              ) : null}
            </SwarmCard>
          );
        })
      )}
    </View>
  );
}
