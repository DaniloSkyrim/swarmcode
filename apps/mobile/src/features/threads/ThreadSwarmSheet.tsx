// Fork: interactive mobile swarm screen (Overview, DAG, Board, Members, and Add Worker).
import { useAtomValue } from "@effect/atom-react";
import {
  computeSwarmBudgetBurn,
  computeSwarmProgress,
} from "@t3tools/client-runtime/agy/selectors";
import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import {
  AGY_SWARM_TITLE_MAX_LENGTH,
  type AgyBotBudgetStatus,
  type AgyOperationalBudget,
  type AgySwarmBoostRoundStatus,
  type AgySwarmGateStatus,
  type AgySwarmIntegrityMode,
  type AgySwarmKind,
  type AgySwarmMember,
  type AgySwarmMemberState,
  type AgySwarmMetrics,
  type AgySwarmMilestoneStatus,
  type AgySwarmPost,
  type AgySwarmSnapshot,
  type AgySwarmStrategyMode,
  type BotId,
  type BotSummary,
  type EnvironmentId,
  type ThreadId,
} from "@t3tools/contracts";
import { LegendList } from "@legendapp/list/react-native";
import { StackActions, useNavigation, type StaticScreenProps } from "@react-navigation/native";
import * as Haptics from "expo-haptics";
import { msg, T, useGT, useMessages, Var, plural, part, type Msg } from "gt-react-native";
import { memo, useRef, useState } from "react";
import { Pressable, ScrollView, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { AppBar } from "../../components/ui/AppBar";
import { SymbolView } from "../../components/ui/AppSymbol";
import { AppText as Text, AppTextInput as TextInput } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import { Chip } from "../../components/ui/Chip";
import * as Dialog from "../../components/ui/Dialog";
import { IconButton } from "../../components/ui/IconButton";
import { KeyboardSheetBody } from "../../components/ui/KeyboardSheetBody";
import { ScreenContent } from "../../components/ui/ScreenContent";
import { SegmentedControl } from "../../components/ui/SegmentedControl";
import { cn } from "../../lib/cn";
import { useStableCallback } from "../../lib/useStableCallback";
import { agySwarmEnvironment, useAgySwarm } from "../../state/agySwarm";
import { useHasAgyBotsV2Capability, useMobileEnvironmentBots } from "../../state/swarmBot";
import { useAtomCommand } from "../../state/use-atom-command";
import { useOpenThreadInspector } from "./thread-inspector-navigation";
import { beeFromMap, buildMemberBeeMap, SwarmBeeAvatar, type BeeColors } from "./SwarmBeeAvatar";
import { SwarmcodeBeeIcon } from "./SwarmcodeBeeIcon";
import { MobileSwarmDagTab } from "../agy/swarm/MobileSwarmDagTab";
import {
  MobileSwarmBudgetCard,
  MobileSwarmExecutiveSummaryCard,
  MobileSwarmProgressCard,
  MobileSwarmStrategyBadge,
  MobileSwarmTimelineSection,
} from "../agy/swarm/MobileSwarmSummaryWidgets";
import {
  MobileSwarmConsolidationSheet,
  MobileSwarmHeaderControls,
  MobileSwarmWorkerSurgicalBar,
} from "../agy/swarm/MobileSwarmSurgicalControls";
import { MobileConsolidationModal } from "../agy/unification/MobileConsolidationModal";

type SwarmTarget = { readonly environmentId: EnvironmentId; readonly threadId: ThreadId };
type SwarmTab = "overview" | "dag" | "board" | "members";
const MOBILE_VISIBLE_WORKERS = 5;

const VALID_MEMBER_NAME = /^[a-z0-9][a-z0-9_-]{0,39}$/u;
const LEADING_MENTION = /^\s*@(#?[a-z][a-z0-9_-]*)[\s,:]*/u;

const MEMBER_STATE_LABELS = {
  working: msg({ context: "swarm member state" })`Working`,
  waiting: msg({ context: "swarm member state" })`Waiting`,
  "needs-input": msg({ context: "swarm member state" })`Needs input`,
  stopped: msg({ context: "swarm member state" })`Stopped`,
  killed: msg({ context: "swarm member state" })`Retired`,
} as const satisfies Record<AgySwarmMemberState, string | Msg>;

const INTEGRITY_LABELS = {
  development: msg({ context: "teamwork integrity mode" })`Development`,
  demo: msg({ context: "teamwork integrity mode" })`Demo`,
  benchmark: msg({ context: "teamwork integrity mode" })`Benchmark`,
} as const satisfies Record<AgySwarmIntegrityMode, string | Msg>;

const MILESTONE_LABELS = {
  pending: msg({ context: "teamwork milestone status" })`Pending`,
  in_progress: msg({ context: "teamwork milestone status" })`In progress`,
  verifying: msg({ context: "teamwork milestone status" })`Verifying`,
  passed: msg({ context: "teamwork milestone status" })`Passed`,
  blocked: msg({ context: "teamwork milestone status" })`Blocked`,
} as const satisfies Record<AgySwarmMilestoneStatus, string | Msg>;

const GATE_LABELS = {
  pending: msg({ context: "milestone review gate status" })`pending`,
  running: msg({ context: "milestone review gate status" })`running`,
  passed: msg({ context: "milestone review gate status" })`passed`,
  failed: msg({ context: "milestone review gate status" })`failed`,
} as const satisfies Record<AgySwarmGateStatus, string | Msg>;

const ROUND_LABELS = {
  running: msg({ context: "boost round status" })`Running`,
  fixed: msg({ context: "boost round status" })`Fixed`,
  clean: msg({ context: "boost round status" })`Clean`,
  blocked: msg({ context: "boost round status" })`Blocked`,
} as const satisfies Record<AgySwarmBoostRoundStatus, string | Msg>;

function formatTokens(tokens: number): string {
  if (tokens < 1_000) return String(Math.max(0, Math.round(tokens)));
  if (tokens < 10_000) {
    const tenths = Math.round(tokens / 100) / 10;
    return `${tenths.toFixed(1).replace(/\.0$/u, "")}k`;
  }
  if (tokens < 1_000_000) return `${Math.round(tokens / 1_000)}k`;
  const tenths = Math.round(tokens / 100_000) / 10;
  return `${tenths.toFixed(1).replace(/\.0$/u, "")}M`;
}

function mergePosts(
  older: ReadonlyArray<AgySwarmPost>,
  live: ReadonlyArray<AgySwarmPost>,
): ReadonlyArray<AgySwarmPost> {
  if (older.length === 0) return live;
  const bySeq = new Map<number, AgySwarmPost>();
  for (const post of older) bySeq.set(post.seq, post);
  for (const post of live) bySeq.set(post.seq, post);
  return [...bySeq.values()].sort((left, right) => left.seq - right.seq);
}

function stripLeadingMentions(post: AgySwarmPost): string {
  let text = post.text;
  for (;;) {
    const match = LEADING_MENTION.exec(text);
    if (match === null || !post.mentions.includes(match[1]!)) break;
    text = text.slice(match[0].length);
  }
  if (post.kind === "stall") text = text.replace(/^\[stall\]\s*/u, "");
  return text.trim();
}

function isDirtyWorktreeError(message: string | null | undefined): boolean {
  if (!message) return false;
  return /uncommitted changes|force\s*:\s*true/iu.test(message);
}

function parseOwnedPaths(raw: string): string[] {
  const seen = new Set<string>();
  const items: string[] = [];
  for (const part of raw.split(/[,\n]/u)) {
    const trimmed = part.trim();
    if (!trimmed || seen.has(trimmed)) continue;
    seen.add(trimmed);
    items.push(trimmed);
  }
  return items;
}

function buildPostBySeqMap(posts: ReadonlyArray<AgySwarmPost>): ReadonlyMap<number, AgySwarmPost> {
  const map = new Map<number, AgySwarmPost>();
  for (const post of posts) {
    map.set(post.seq, post);
  }
  return map;
}

function mobileMetricsEqual(
  left: AgySwarmMetrics | undefined,
  right: AgySwarmMetrics | undefined,
): boolean {
  if (left === right) return true;
  if (left === undefined || right === undefined) return false;
  return (
    left.turns === right.turns &&
    left.totalTokens === right.totalTokens &&
    left.inputTokens === right.inputTokens &&
    left.outputTokens === right.outputTokens &&
    left.lastContextTokens === right.lastContextTokens &&
    left.maxContextTokens === right.maxContextTokens
  );
}

function mobileStringArraysEqual(
  left: ReadonlyArray<string> | undefined,
  right: ReadonlyArray<string> | undefined,
): boolean {
  if (left === right) return true;
  if (left === undefined || right === undefined || left.length !== right.length) return false;
  for (let i = 0; i < left.length; i += 1) {
    if (left[i] !== right[i]) return false;
  }
  return true;
}

function mobilePostWindowsEqual(
  left: ReadonlyArray<AgySwarmPost>,
  right: ReadonlyArray<AgySwarmPost>,
): boolean {
  if (left === right) return true;
  if (left.length !== right.length) return false;
  if (left.length === 0) return true;
  const leftFirst = left[0]!;
  const rightFirst = right[0]!;
  const leftLast = left[left.length - 1]!;
  const rightLast = right[right.length - 1]!;
  return (
    leftFirst.seq === rightFirst.seq &&
    leftLast.seq === rightLast.seq &&
    leftLast.text === rightLast.text &&
    leftLast.spillPath === rightLast.spillPath
  );
}

function mobileBoardSnapshotsEqual(left: AgySwarmSnapshot, right: AgySwarmSnapshot): boolean {
  if (left === right) return true;
  if (
    left.id !== right.id ||
    left.head !== right.head ||
    left.oldestIncludedSeq !== right.oldestIncludedSeq ||
    left.totalPostCount !== right.totalPostCount
  ) {
    return false;
  }
  if (left.channels.length !== right.channels.length) return false;
  for (let i = 0; i < left.channels.length; i += 1) {
    const a = left.channels[i]!;
    const b = right.channels[i]!;
    if (a.name !== b.name || a.archived !== b.archived || a.topic !== b.topic) return false;
  }
  if (!mobilePostWindowsEqual(left.posts, right.posts)) return false;
  if (left.members.length !== right.members.length) return false;
  for (let i = 0; i < left.members.length; i += 1) {
    const a = left.members[i]!;
    const b = right.members[i]!;
    if (a.name !== b.name || a.role !== b.role || a.state !== b.state) return false;
  }
  return true;
}

function mobileMemberEqualForRow(left: AgySwarmMember, right: AgySwarmMember): boolean {
  if (left === right) return true;
  return (
    left.name === right.name &&
    left.threadId === right.threadId &&
    left.role === right.role &&
    left.state === right.state &&
    left.instanceId === right.instanceId &&
    left.model === right.model &&
    left.reasoningEffort === right.reasoningEffort &&
    left.activity === right.activity &&
    left.branch === right.branch &&
    left.workspace === right.workspace &&
    left.worktreeDirty === right.worktreeDirty &&
    left.worktreeUnmergedCommits === right.worktreeUnmergedCommits &&
    left.canManage === right.canManage &&
    left.readOnly === right.readOnly &&
    left.botId === right.botId &&
    left.botName === right.botName &&
    left.botHandle === right.botHandle &&
    left.paused === right.paused &&
    left.failoverCount === right.failoverCount &&
    left.activeFailoverFrom === right.activeFailoverFrom &&
    left.budgetStatus === right.budgetStatus &&
    left.estimatedCostUsd === right.estimatedCostUsd &&
    mobileStringArraysEqual(left.owns, right.owns) &&
    mobileMetricsEqual(left.metrics, right.metrics)
  );
}

const mobilePostKeyExtractor = (post: AgySwarmPost) => String(post.seq);

function MobilePostSeparator() {
  return <View className="h-2.5" />;
}

function mobileMemberSnippet(
  member: AgySwarmMember,
  posts: ReadonlyArray<AgySwarmPost>,
  postBySeq?: ReadonlyMap<number, AgySwarmPost>,
): string {
  if ((member.state === "working" || member.state === "stopped") && member.activity) {
    return member.activity.replace(/\s+/gu, " ").trim();
  }
  if (member.lastPostSeq === null) return "";
  const last =
    postBySeq !== undefined
      ? postBySeq.get(member.lastPostSeq)
      : posts.findLast((post) => post.seq === member.lastPostSeq);
  if (last === undefined) return "";
  return stripLeadingMentions(last).replace(/\s+/gu, " ").trim();
}

function mobileOverviewWorkers(
  members: ReadonlyArray<AgySwarmMember>,
): ReadonlyArray<AgySwarmMember> {
  const live: AgySwarmMember[] = [];
  const retired: AgySwarmMember[] = [];
  for (const member of members) {
    if (member.role === "coordinator") continue;
    if (member.state === "killed") retired.push(member);
    else live.push(member);
  }
  live.sort((left, right) => left.name.localeCompare(right.name));
  retired.sort((left, right) => left.name.localeCompare(right.name));
  return [...live, ...retired];
}

const MAX_RECRUIT_MEMBER_NAME_LENGTH = 24;
const RESERVED_RECRUIT_MEMBER_NAMES = new Set(["all", "coordinator", "user"]);

function isReservedRecruitMemberName(name: string): boolean {
  return RESERVED_RECRUIT_MEMBER_NAMES.has(name) || name.startsWith("coordinator-");
}

export function suggestRecruitMemberName(
  handle: string,
  existingNames: ReadonlySet<string>,
): string {
  const cleaned = handle
    .trim()
    .toLowerCase()
    .replace(/^@+/u, "")
    .replace(/[^a-z0-9_-]+/gu, "-")
    .replace(/^[-_]+/u, "")
    .replace(/[-_]+$/u, "");

  let base = cleaned.slice(0, MAX_RECRUIT_MEMBER_NAME_LENGTH);
  if (base.length === 0 || !/^[a-z0-9]/u.test(base)) {
    base = "bot";
  }
  if (isReservedRecruitMemberName(base)) {
    base = `bot-${base}`.slice(0, MAX_RECRUIT_MEMBER_NAME_LENGTH);
  }
  if (!existingNames.has(base) && !isReservedRecruitMemberName(base)) {
    return base;
  }
  const maxAttempts = Math.max(100, existingNames.size + 10);
  for (let suffix = 2; suffix <= maxAttempts; suffix += 1) {
    const suffixText = `-${suffix}`;
    const prefix = base.slice(0, Math.max(1, MAX_RECRUIT_MEMBER_NAME_LENGTH - suffixText.length));
    const candidate = `${prefix}${suffixText}`;
    if (!existingNames.has(candidate) && !isReservedRecruitMemberName(candidate)) {
      return candidate;
    }
  }
  for (let attempt = 0; ; attempt += 1) {
    const suffixText = `-${(Date.now() + attempt).toString(36).slice(-4)}`;
    const prefix = base.slice(0, Math.max(1, MAX_RECRUIT_MEMBER_NAME_LENGTH - suffixText.length));
    const candidate = `${prefix}${suffixText}`;
    if (!existingNames.has(candidate) && !isReservedRecruitMemberName(candidate)) {
      return candidate;
    }
  }
}

export function hasUnmergedSwarmWorktrees(swarm: AgySwarmSnapshot): boolean {
  return swarm.members.some(
    (member) =>
      member.role !== "coordinator" &&
      member.state !== "killed" &&
      member.workspace === "worktree" &&
      Boolean(member.branch) &&
      ((member.worktreeUnmergedCommits ?? 0) > 0 || member.worktreeDirty === true),
  );
}

export function shouldShowConsolidateLearnings(swarm: AgySwarmSnapshot): boolean {
  if (swarm.doneAt !== null) return true;
  if (swarm.originBotId != null) return true;
  if (swarm.latestConsolidationId != null || swarm.pendingConsolidationId !== undefined) {
    return true;
  }
  return swarm.members.some((member) => member.botId != null);
}

export function ThreadSwarmSheet({ route }: StaticScreenProps<SwarmTarget>) {
  const target = route.params;
  const navigation = useNavigation();
  const openInspector = useOpenThreadInspector();
  const gt = useGT();
  const resolve = useMessages();
  const { swarm, loaded, error } = useAgySwarm(target.environmentId, target.threadId);
  const [selectedTab, setSelectedTab] = useState<SwarmTab>("overview");
  const [addingWorker, setAddingWorker] = useState(false);
  const [consolidationOpen, setConsolidationOpen] = useState(false);
  const [learningConsolidationOpen, setLearningConsolidationOpen] = useState(false);

  const canPost = useAtomValue(agySwarmEnvironment.post.permissionAtom(target.environmentId));
  const canRetry = useAtomValue(agySwarmEnvironment.retry.permissionAtom(target.environmentId));
  const canKill = useAtomValue(agySwarmEnvironment.kill.permissionAtom(target.environmentId));
  const canAdd = useAtomValue(agySwarmEnvironment.add.permissionAtom(target.environmentId));
  const canDistillLearnings = useAtomValue(
    agySwarmEnvironment.distillLearnings.permissionAtom(target.environmentId),
  );
  const canRename = useAtomValue(
    agySwarmEnvironment.renameSwarm.permissionAtom(target.environmentId),
  );
  const renameSwarm = useAtomCommand(agySwarmEnvironment.renameSwarm, {
    label: "rename swarm",
    reportFailure: false,
  });

  const openMemberThread = useStableCallback((member: AgySwarmMember) => {
    void Haptics.selectionAsync();
    if (
      openInspector(target, {
        type: "thread",
        environmentId: target.environmentId,
        threadId: member.threadId,
      })
    ) {
      return;
    }
    navigation.dispatch(
      StackActions.push("Thread", {
        environmentId: target.environmentId,
        threadId: member.threadId,
      }),
    );
  });

  const openBoardTab = useStableCallback(() => {
    setSelectedTab("board");
  });

  const openDagTab = useStableCallback(() => {
    setSelectedTab("dag");
  });

  const openConsolidation = useStableCallback(() => {
    setConsolidationOpen(true);
  });

  const openLearningConsolidation = useStableCallback(() => {
    setLearningConsolidationOpen(true);
  });

  const title = swarm?.title.trim() ? swarm.title : gt`Swarm`;

  if (addingWorker && swarm !== null) {
    return (
      <View collapsable={false} className="flex-1 bg-sheet">
        <AppBar title={gt`Add worker`} subtitle={title} onBack={() => setAddingWorker(false)} />
        <ScreenContent>
          <AddWorkerForm
            key={swarm.id}
            target={target}
            swarm={swarm}
            onDone={() => setAddingWorker(false)}
            onCancel={() => setAddingWorker(false)}
          />
        </ScreenContent>
      </View>
    );
  }

  let liveMemberCount = 0;
  let needsInputCount = 0;
  let pausedCount = 0;
  if (swarm !== null) {
    for (const member of swarm.members) {
      if (member.state !== "killed") {
        liveMemberCount += 1;
        if (member.paused === true) pausedCount += 1;
      }
      if (member.state === "needs-input") needsInputCount += 1;
    }
  }

  const progress = computeSwarmProgress(swarm);
  const budgetBurn = computeSwarmBudgetBurn(swarm);
  const dagNodeCount = swarm?.plan?.dag?.nodes.length ?? 0;
  const dagConflictCount = swarm?.plan?.dag?.ownershipConflicts.length ?? 0;

  const dagTabLabel =
    dagNodeCount > 0
      ? dagConflictCount > 0
        ? `${gt`DAG`} (${dagNodeCount}!)`
        : `${gt`DAG`} (${dagNodeCount})`
      : gt`DAG`;

  const tabOptions: Array<{ readonly value: SwarmTab; readonly label: string }> = [
    {
      value: "overview",
      label: swarm ? `${gt`Overview`} ${progress.percent}%` : gt`Overview`,
    },
    {
      value: "dag",
      label: dagTabLabel,
    },
    {
      value: "board",
      label: swarm ? `${gt`Board`} (${swarm.head})` : gt`Board`,
    },
    {
      value: "members",
      label: swarm ? `${gt`Members`} (${liveMemberCount})` : gt`Members`,
    },
  ];
  const activeTab: SwarmTab = tabOptions.some((option) => option.value === selectedTab)
    ? selectedTab
    : "overview";

  const handleRenameSwarm = () => {
    if (swarm === null || !canRename) return;
    Dialog.prompt({
      title: gt`Rename swarm`,
      initialValue: swarm.title,
      confirmText: gt({ context: "verb, confirms renaming a swarm" })`Rename`,
      onConfirm: (rawTitle) => {
        const nextTitle = rawTitle.trim().slice(0, AGY_SWARM_TITLE_MAX_LENGTH);
        if (nextTitle.length === 0) {
          Dialog.alert(gt`Couldn't rename swarm`, gt`Swarm title cannot be empty.`);
          return;
        }
        if (nextTitle === swarm.title) return;
        void renameSwarm({
          environmentId: target.environmentId,
          input: { threadId: target.threadId, title: nextTitle },
        }).then((result) => {
          if (result._tag === "Success") {
            void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
            return;
          }
          if (isAtomCommandInterrupted(result)) return;
          Dialog.alert(
            gt`Couldn't rename swarm`,
            thrownErrorMessage(squashAtomCommandFailure(result), resolve) ?? gt`Try again.`,
          );
        });
      },
    });
  };

  const appBarActions =
    swarm !== null
      ? [
          ...(canRename
            ? [
                {
                  icon: "pencil" as const,
                  accessibilityLabel: gt`Rename swarm`,
                  onPress: handleRenameSwarm,
                },
              ]
            : []),
          ...(canAdd
            ? [
                {
                  icon: "person.badge.plus" as const,
                  accessibilityLabel: gt`Add worker`,
                  onPress: () => setAddingWorker(true),
                },
              ]
            : []),
        ]
      : [];

  return (
    <View collapsable={false} className="flex-1 bg-sheet">
      <AppBar
        title={gt`Swarm`}
        onBack={() => navigation.goBack()}
        actions={appBarActions.length > 0 ? appBarActions : undefined}
      />
      <ScreenContent>
        {swarm === null ? (
          <View className="flex-1 items-center justify-center px-6">
            <Text className="text-center text-sm text-foreground-muted">
              {!loaded && error === null ? (
                <T>Loading swarm…</T>
              ) : (
                (error ?? <T>No swarm in this conversation.</T>)
              )}
            </Text>
          </View>
        ) : (
          <View className="flex-1">
            <SwarmHeader
              title={title}
              kind={swarm.kind}
              strategy={swarm.plan?.strategy}
              done={swarm.doneAt !== null}
              metrics={swarm.metrics}
              needsInput={needsInputCount}
              pausedCount={pausedCount}
              budgetStatus={budgetBurn.overallStatus}
              progressPercent={progress.percent}
            />
            <View className="px-5 pb-2">
              <SegmentedControl
                options={tabOptions}
                selected={activeTab}
                onSelect={setSelectedTab}
                role="tab"
                size="compact"
              />
            </View>
            {activeTab === "dag" ? (
              <MobileSwarmDagTab key={swarm.id} target={target} swarm={swarm} />
            ) : activeTab === "board" ? (
              <MobileSwarmBoard key={swarm.id} target={target} swarm={swarm} canPost={canPost} />
            ) : activeTab === "members" ? (
              <MobileSwarmMembers
                key={swarm.id}
                target={target}
                swarm={swarm}
                canRetry={canRetry}
                canKill={canKill}
                onOpenMember={openMemberThread}
                onOpenConsolidate={openConsolidation}
              />
            ) : (
              <MobileSwarmOverview
                target={target}
                swarm={swarm}
                currentThreadId={target.threadId}
                canDistillLearnings={canDistillLearnings}
                onOpenMember={openMemberThread}
                onOpenBoard={openBoardTab}
                onOpenDag={openDagTab}
                onOpenConsolidate={openConsolidation}
                onOpenConsolidateLearnings={openLearningConsolidation}
              />
            )}
            <MobileSwarmConsolidationSheet
              visible={consolidationOpen}
              target={target}
              swarm={swarm}
              onClose={() => setConsolidationOpen(false)}
            />
            <MobileConsolidationModal
              visible={learningConsolidationOpen}
              environmentId={target.environmentId}
              threadId={target.threadId}
              swarmTitle={title}
              proposalId={swarm.pendingConsolidationId ?? swarm.latestConsolidationId ?? null}
              onClose={() => setLearningConsolidationOpen(false)}
            />
          </View>
        )}
      </ScreenContent>
    </View>
  );
}

/** Mirrors the web SwarmPanel header: bee, title, kind, Live or Done, metrics, needs-input count. */
const SwarmHeader = memo(
  function SwarmHeader(props: {
    readonly title: string;
    readonly kind: AgySwarmKind;
    readonly strategy?: AgySwarmStrategyMode | undefined;
    readonly done: boolean;
    readonly metrics: AgySwarmMetrics | undefined;
    readonly needsInput: number;
    readonly pausedCount: number;
    readonly budgetStatus: AgyBotBudgetStatus;
    readonly progressPercent: number;
  }) {
    const gt = useGT();
    const { metrics, needsInput, pausedCount, budgetStatus } = props;
    const kindLabel =
      props.kind === "boost" ? gt`Boost` : props.kind === "teamwork" ? gt`Teamwork` : null;
    return (
      <View className="flex-row items-center gap-2.5 px-5 pb-3 pt-1">
        <View className="size-9 items-center justify-center rounded-lg border border-border bg-warning">
          <SwarmcodeBeeIcon size={22} />
        </View>
        <View className="min-w-0 flex-1 gap-0.5">
          <View className="flex-row flex-wrap items-center gap-1.5">
            <Text numberOfLines={1} className="shrink text-base font-t3-bold text-foreground">
              {props.title}
            </Text>
            {kindLabel ? (
              <View className="rounded-md bg-subtle px-1.5 py-0.5">
                <Text className="text-[11px] font-t3-medium text-foreground-muted">
                  {kindLabel}
                </Text>
              </View>
            ) : null}
            {props.strategy ? <MobileSwarmStrategyBadge strategy={props.strategy} /> : null}
          </View>
          <View className="flex-row flex-wrap items-center gap-x-2.5 gap-y-0.5">
            {props.done ? (
              <View className="flex-row items-center gap-1">
                <SymbolView
                  name="checkmark"
                  size={11}
                  tintColorClassName="accent-foreground-muted"
                />
                <Text className="text-xs text-adaptive-emerald-700-300">
                  <T>Done</T>
                </Text>
              </View>
            ) : (
              <View className="flex-row items-center gap-1.5">
                <View className="size-1.5 rounded-full bg-adaptive-emerald-600-400" />
                <Text className="text-xs text-foreground-muted">
                  <T>Live</T>
                </Text>
              </View>
            )}
            <Text className="font-mono text-xs tabular-nums text-foreground-muted">
              {props.progressPercent}%
            </Text>
            {metrics && (metrics.turns > 0 || metrics.totalTokens > 0) ? (
              <Text className="font-mono text-xs tabular-nums text-foreground-muted">
                {metrics.totalTokens > 0
                  ? `${metrics.turns}t · ${formatTokens(metrics.totalTokens)}`
                  : `${metrics.turns}t`}
              </Text>
            ) : null}
            {pausedCount > 0 ? (
              <View className="rounded-md bg-warning px-1.5 py-0.5">
                <Text className="text-[11px] font-t3-medium text-warning-foreground">
                  <T>
                    <Var>{pausedCount}</Var> paused
                  </T>
                </Text>
              </View>
            ) : null}
            {budgetStatus !== "ok" ? (
              <View
                className={cn(
                  "rounded-md px-1.5 py-0.5",
                  budgetStatus === "exceeded" ? "bg-danger" : "bg-warning",
                )}
              >
                <Text
                  className={cn(
                    "text-[11px] font-t3-medium",
                    budgetStatus === "exceeded"
                      ? "text-danger-foreground"
                      : "text-warning-foreground",
                  )}
                >
                  {budgetStatus === "exceeded" ? <T>Budget exceeded</T> : <T>Near budget</T>}
                </Text>
              </View>
            ) : null}
            {needsInput > 0 ? (
              <View className="flex-row items-center gap-1 rounded-md bg-warning px-1.5 py-0.5">
                <View className="size-1.5 rounded-full bg-warning-foreground" />
                <Text className="text-[11px] font-t3-medium text-warning-foreground">
                  {gt`${plural({ count: needsInput }, { one: part`${{ count: needsInput }} needs input`, other: part`${{ count: needsInput }} need input` })}`}
                </Text>
              </View>
            ) : null}
          </View>
        </View>
      </View>
    );
  },
  (previous, next) =>
    previous.title === next.title &&
    previous.kind === next.kind &&
    previous.strategy === next.strategy &&
    previous.done === next.done &&
    previous.needsInput === next.needsInput &&
    previous.pausedCount === next.pausedCount &&
    previous.budgetStatus === next.budgetStatus &&
    previous.progressPercent === next.progressPercent &&
    mobileMetricsEqual(previous.metrics, next.metrics),
);

const MobilePostRow = memo(
  function MobilePostRow(props: {
    readonly post: AgySwarmPost;
    readonly members: ReadonlyArray<AgySwarmMember>;
    readonly sender: AgySwarmMember | undefined;
    readonly bee: BeeColors;
  }) {
    const gt = useGT();
    const { post, sender } = props;
    const body = stripLeadingMentions(post);
    const isNotice = post.kind === "system" || post.kind === "stall";
    if (isNotice) {
      return (
        <View className="flex-row items-start gap-2 rounded-xl bg-subtle/60 px-3 py-2">
          <SymbolView
            name={post.kind === "stall" ? "exclamationmark.triangle" : "info.circle"}
            size={14}
            tintColorClassName={
              post.kind === "stall" ? "accent-warning-foreground" : "accent-foreground-muted"
            }
          />
          <Text className="min-w-0 flex-1 text-xs text-foreground-muted">
            {post.mentions.length > 0
              ? `${post.mentions.map((token) => `@${token}`).join(" ")} `
              : ""}
            {body}
          </Text>
          <Text className="shrink-0 font-mono text-xs tabular-nums text-foreground-muted">
            #{post.seq}
          </Text>
        </View>
      );
    }
    return (
      <View className="flex-row items-start gap-2.5 rounded-2xl bg-subtle px-3 py-2.5">
        {sender ? (
          <SwarmBeeAvatar members={props.members} member={sender} bee={props.bee} size={32} />
        ) : (
          <View className="size-8 items-center justify-center rounded-xl border border-border bg-screen">
            <SymbolView
              name="person.crop.circle"
              size={14}
              tintColorClassName="accent-foreground"
            />
          </View>
        )}
        <View className="min-w-0 flex-1 gap-1">
          <View className="flex-row items-center gap-1.5">
            <Text className="text-xs font-t3-bold text-foreground">
              {post.from === "user" ? gt`You` : `@${post.from}`}
            </Text>
            {post.mentions.length > 0 ? (
              <Text numberOfLines={1} className="min-w-0 flex-1 text-xs text-foreground-muted">
                → {post.mentions.map((token) => `@${token}`).join(" ")}
              </Text>
            ) : (
              <View className="flex-1" />
            )}
            {post.channel !== "main" ? (
              <Text className="text-xs text-foreground-muted">#{post.channel}</Text>
            ) : null}
            <Text className="font-mono text-xs tabular-nums text-foreground-muted">
              #{post.seq}
            </Text>
          </View>
          {body ? (
            <Text selectable className="text-sm text-foreground">
              {body}
            </Text>
          ) : null}
          {post.spillPath ? (
            <Pressable
              testID={`post-spill-path-${post.seq}`}
              accessibilityRole="button"
              accessibilityLabel={gt`View full spilled output path`}
              onPress={() => {
                void Haptics.selectionAsync();
                Dialog.alert(
                  gt`Full output saved`,
                  gt`Post #${{ seq: post.seq }} spilled long output to:\n${{ path: post.spillPath }}`,
                );
              }}
              className="mt-1 flex-row items-center gap-1.5 self-start rounded-lg border border-border bg-screen px-2 py-1 active:opacity-70"
            >
              <SymbolView name="doc.text" size={12} tintColorClassName="accent-primary" />
              <Text numberOfLines={1} className="max-w-[220px] font-mono text-[11px] text-primary">
                {post.spillPath}
              </Text>
            </Pressable>
          ) : null}
        </View>
      </View>
    );
  },
  (previous, next) =>
    previous.post.seq === next.post.seq &&
    previous.post.text === next.post.text &&
    previous.post.kind === next.post.kind &&
    previous.post.channel === next.post.channel &&
    previous.post.from === next.post.from &&
    previous.post.spillPath === next.post.spillPath &&
    previous.bee === next.bee &&
    previous.sender?.name === next.sender?.name &&
    previous.sender?.role === next.sender?.role &&
    previous.sender?.state === next.sender?.state,
);

const MobileSwarmBoardList = memo(
  function MobileSwarmBoardList(props: {
    readonly posts: ReadonlyArray<AgySwarmPost>;
    readonly members: ReadonlyArray<AgySwarmMember>;
    readonly canLoadEarlier: boolean;
    readonly loadingOlder: boolean;
    readonly remainingCount: number;
    readonly onLoadEarlier: () => void;
  }) {
    const gt = useGT();
    const memberByName = new Map(props.members.map((member) => [member.name, member]));
    const beeByName = buildMemberBeeMap(props.members);

    return (
      /* oxlint-disable-next-line t3code/require-registered-list-scroll -- Sheet content; sheets sit outside workspace columns and keep their own header handling. */
      <LegendList
        data={props.posts}
        keyExtractor={mobilePostKeyExtractor}
        extraData={memberByName}
        estimatedItemSize={84}
        drawDistance={400}
        recycleItems
        nestedScrollEnabled
        keyboardShouldPersistTaps="handled"
        style={{ flex: 1 }}
        contentContainerStyle={{ paddingBottom: 16 }}
        ItemSeparatorComponent={MobilePostSeparator}
        ListHeaderComponent={
          props.canLoadEarlier ? (
            <View className="items-center pb-2.5">
              <Button
                size="compact"
                tone="text"
                loading={props.loadingOlder}
                label={
                  props.loadingOlder
                    ? gt`Loading earlier posts…`
                    : gt`Load earlier posts (${{ count: props.remainingCount }})`
                }
                onPress={props.onLoadEarlier}
              />
            </View>
          ) : null
        }
        ListEmptyComponent={
          <Text className="pt-8 text-center text-sm text-foreground-muted">
            <T>No posts yet. Posts appear here as members coordinate.</T>
          </Text>
        }
        renderItem={({ item }) => (
          <MobilePostRow
            post={item}
            members={props.members}
            sender={memberByName.get(item.from)}
            bee={beeFromMap(beeByName, item.from)}
          />
        )}
      />
    );
  },
  (previous, next) =>
    mobilePostWindowsEqual(previous.posts, next.posts) &&
    previous.canLoadEarlier === next.canLoadEarlier &&
    previous.loadingOlder === next.loadingOlder &&
    previous.remainingCount === next.remainingCount &&
    previous.onLoadEarlier === next.onLoadEarlier &&
    previous.members.length === next.members.length &&
    previous.members.every((member, index) => {
      const other = next.members[index];
      return (
        other !== undefined &&
        member.name === other.name &&
        member.role === other.role &&
        member.state === other.state
      );
    }),
);

function MobileSwarmBoardView(props: {
  readonly target: SwarmTarget;
  readonly swarm: AgySwarmSnapshot;
  readonly canPost: boolean;
}) {
  const gt = useGT();
  const resolve = useMessages();
  const [draft, setDraft] = useState("");
  const [sending, setSending] = useState(false);
  const [selectedChannel, setSelectedChannel] = useState<string>("*");
  const [channelBusy, setChannelBusy] = useState(false);
  const [history, setHistory] = useState<{
    swarmId: string;
    posts: ReadonlyArray<AgySwarmPost>;
    hasMore: boolean;
    loading: boolean;
  }>({ swarmId: props.swarm.id, posts: [], hasMore: true, loading: false });

  const canManageChannels = useAtomValue(
    agySwarmEnvironment.channel.permissionAtom(props.target.environmentId),
  );
  const postToBoard = useAtomCommand(agySwarmEnvironment.post, {
    label: "post to swarm board",
    reportFailure: false,
  });
  const loadOlderCommand = useAtomCommand(agySwarmEnvironment.loadPosts, {
    label: "load earlier swarm posts",
    reportFailure: false,
  });
  const manageChannel = useAtomCommand(agySwarmEnvironment.channel, {
    label: "manage swarm channel",
    reportFailure: false,
  });

  const olderPosts = history.swarmId === props.swarm.id ? history.posts : [];
  const historyHasMore = history.swarmId === props.swarm.id ? history.hasMore : true;
  const loadingOlder = history.swarmId === props.swarm.id && history.loading;
  const allPosts = mergePosts(olderPosts, props.swarm.posts);
  const activeChannels = props.swarm.channels.filter((channel) => !channel.archived);
  const activeChannelName =
    selectedChannel === "*" || activeChannels.some((ch) => ch.name === selectedChannel)
      ? selectedChannel
      : "*";
  const visiblePosts =
    activeChannelName === "*"
      ? allPosts
      : allPosts.filter((post) => post.channel === activeChannelName);
  const earliestSeq = allPosts[0]?.seq ?? props.swarm.oldestIncludedSeq ?? 0;
  const totalPostCount = props.swarm.totalPostCount ?? props.swarm.posts.length;
  const remainingCount = Math.max(0, totalPostCount - allPosts.length);
  const canLoadEarlier = historyHasMore && earliestSeq > 1 && remainingCount > 0;

  const handleCreateChannel = () => {
    if (!canManageChannels || channelBusy) return;
    Dialog.prompt({
      title: gt`Create channel`,
      initialValue: "",
      placeholder: gt`e.g. mobile-ui, qa`,
      confirmText: gt`Create`,
      onConfirm: (rawName) => {
        const name = rawName.trim().toLowerCase().replace(/^#+/u, "");
        if (!name) return;
        setChannelBusy(true);
        void manageChannel({
          environmentId: props.target.environmentId,
          input: {
            threadId: props.target.threadId,
            op: "create",
            channel: name,
          },
        }).then((result) => {
          setChannelBusy(false);
          if (result._tag === "Failure") {
            if (isAtomCommandInterrupted(result)) return;
            Dialog.alert(
              gt`Couldn't create channel`,
              thrownErrorMessage(squashAtomCommandFailure(result), resolve) ?? gt`Try again.`,
            );
            return;
          }
          void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
          setSelectedChannel(name);
        });
      },
    });
  };

  const handleArchiveChannel = (channelName: string) => {
    if (!canManageChannels || channelBusy || channelName === "main") return;
    Dialog.confirm({
      title: gt`Archive #${{ channel: channelName }}?`,
      message: gt`Archived channels stay in history but are hidden from active coordination.`,
      confirmText: gt`Archive`,
      destructive: true,
      onConfirm: () => {
        setChannelBusy(true);
        void manageChannel({
          environmentId: props.target.environmentId,
          input: {
            threadId: props.target.threadId,
            op: "archive",
            channel: channelName,
          },
        }).then((result) => {
          setChannelBusy(false);
          if (result._tag === "Failure") {
            if (isAtomCommandInterrupted(result)) return;
            Dialog.alert(
              gt`Couldn't archive #${{ channel: channelName }}`,
              thrownErrorMessage(squashAtomCommandFailure(result), resolve) ?? gt`Try again.`,
            );
            return;
          }
          void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
          setSelectedChannel("*");
        });
      },
    });
  };

  const insertMention = (token: string) => {
    const prefix = `@${token} `;
    const escaped = token.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const mentionRe = new RegExp(`(^|\\s)@${escaped}(?=\\s|$)`);
    setDraft((current) => {
      if (mentionRe.test(current)) return current;
      const trimmed = current.trimStart();
      return trimmed.length === 0 ? prefix : `${prefix}${trimmed}`;
    });
  };

  const handleLoadEarlier = useStableCallback(() => {
    if (!canLoadEarlier || loadingOlder) return;
    const swarmId = props.swarm.id;
    setHistory((current) => ({
      swarmId,
      posts: current.swarmId === swarmId ? current.posts : [],
      hasMore: current.swarmId === swarmId ? current.hasMore : true,
      loading: true,
    }));
    void loadOlderCommand({
      environmentId: props.target.environmentId,
      input: {
        threadId: props.target.threadId,
        beforeSeq: earliestSeq,
        limit: 100,
      },
    }).then((result) => {
      if (result._tag === "Failure") {
        setHistory((current) =>
          current.swarmId === swarmId ? { ...current, loading: false } : current,
        );
        if (isAtomCommandInterrupted(result)) return;
        Dialog.alert(
          gt`Couldn't load earlier posts`,
          thrownErrorMessage(squashAtomCommandFailure(result), resolve) ?? gt`Try again.`,
        );
        return;
      }
      setHistory((current) =>
        current.swarmId !== swarmId
          ? current
          : {
              swarmId,
              posts: mergePosts(result.value.posts, current.posts),
              hasMore: result.value.hasMore,
              loading: false,
            },
      );
    });
  });

  const handleSend = async () => {
    const trimmed = draft.trim();
    if (!trimmed || sending) return;
    setSending(true);
    const result = await postToBoard({
      environmentId: props.target.environmentId,
      input: {
        threadId: props.target.threadId,
        text: trimmed,
        ...(activeChannelName !== "*" ? { channel: activeChannelName } : {}),
      },
    });
    setSending(false);
    if (result._tag === "Failure") {
      if (isAtomCommandInterrupted(result)) return;
      Dialog.alert(
        gt`Couldn't post to board`,
        thrownErrorMessage(squashAtomCommandFailure(result), resolve) ?? gt`Try again.`,
      );
      return;
    }
    void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
    setDraft("");
    if (result.value.note) {
      Dialog.alert(gt`Posted #${{ seq: result.value.seq }}`, result.value.note);
    }
  };

  const toolbar = props.canPost ? (
    <View className="flex-1 gap-2">
      <View className="flex-row items-center gap-1.5">
        <Chip
          size="small"
          label="@coordinator"
          disabled={sending}
          onPress={() => insertMention("coordinator")}
        />
        <Chip size="small" label="@all" disabled={sending} onPress={() => insertMention("all")} />
      </View>
      <View className="flex-row items-end gap-2">
        <TextInput
          multiline
          value={draft}
          editable={!sending}
          placeholder={gt`Message the board…`}
          accessibilityLabel={gt`Message the board`}
          onChangeText={setDraft}
          className="max-h-28 min-h-10 flex-1 py-2"
        />
        <IconButton
          icon="arrow.up"
          accessibilityLabel={gt`Send board message`}
          disabled={sending || draft.trim().length === 0}
          onPress={() => void handleSend()}
        />
      </View>
    </View>
  ) : undefined;

  return (
    <KeyboardSheetBody toolbar={toolbar}>
      <View testID="mobile-swarm-board-channels" className="pb-2">
        <ScrollView
          horizontal
          showsHorizontalScrollIndicator={false}
          contentContainerClassName="flex-row items-center gap-1.5"
        >
          <Chip
            size="small"
            label={gt`All`}
            selected={activeChannelName === "*"}
            onPress={() => setSelectedChannel("*")}
          />
          {activeChannels.map((channel) => (
            <Chip
              key={channel.name}
              size="small"
              label={`#${channel.name}`}
              selected={activeChannelName === channel.name}
              onPress={() => setSelectedChannel(channel.name)}
            />
          ))}
          {canManageChannels ? (
            <Chip
              size="small"
              icon="plus"
              label={gt`New channel`}
              disabled={channelBusy}
              onPress={handleCreateChannel}
            />
          ) : null}
          {canManageChannels && activeChannelName !== "*" && activeChannelName !== "main" ? (
            <Chip
              size="small"
              icon="archivebox"
              label={gt`Archive`}
              disabled={channelBusy}
              onPress={() => handleArchiveChannel(activeChannelName)}
            />
          ) : null}
        </ScrollView>
      </View>
      <MobileSwarmBoardList
        posts={visiblePosts}
        members={props.swarm.members}
        canLoadEarlier={canLoadEarlier}
        loadingOlder={loadingOlder}
        remainingCount={remainingCount}
        onLoadEarlier={handleLoadEarlier}
      />
    </KeyboardSheetBody>
  );
}

const MobileSwarmBoard = memo(
  MobileSwarmBoardView,
  (previous, next) =>
    mobileBoardSnapshotsEqual(previous.swarm, next.swarm) &&
    previous.canPost === next.canPost &&
    previous.target.environmentId === next.target.environmentId &&
    previous.target.threadId === next.target.threadId,
);

const MobileMemberRow = memo(
  function MobileMemberRow(props: {
    readonly target: SwarmTarget;
    readonly members: ReadonlyArray<AgySwarmMember>;
    readonly member: AgySwarmMember;
    readonly bee: BeeColors;
    readonly isCurrent: boolean;
    readonly canRetry: boolean;
    readonly canKill: boolean;
    readonly busy: boolean;
    readonly onOpenMember: (member: AgySwarmMember) => void;
    readonly onRetry: (member: AgySwarmMember) => void;
    readonly onConfirmKill: (member: AgySwarmMember) => void;
  }) {
    const gt = useGT();
    const resolve = useMessages();
    const { member, isCurrent } = props;
    const isLive = member.state !== "killed";
    const showRetry =
      isLive && props.canRetry && (member.state === "stopped" || member.state === "waiting");
    const showKill = isLive && props.canKill && member.role !== "coordinator";
    const branchLabel = member.branch ?? (member.workspace === "worktree" ? gt`worktree` : null);
    const owns = member.owns ?? [];
    const metrics = member.metrics;
    const hasMetrics = metrics !== undefined && (metrics.turns > 0 || metrics.totalTokens > 0);
    const failoverCount = member.failoverCount ?? 0;

    return (
      <View className={cn("border-b border-border py-3", !isLive && "opacity-65")}>
        <View className="flex-row items-center gap-2">
          <Pressable
            disabled={isCurrent}
            accessibilityRole={isCurrent ? undefined : "link"}
            onPress={() => props.onOpenMember(member)}
            className="min-w-0 flex-1 flex-row items-center gap-3 active:opacity-70"
          >
            <SwarmBeeAvatar members={props.members} member={member} bee={props.bee} size={40} />
            <View className="min-w-0 flex-1 gap-1">
              <View className="flex-row flex-wrap items-center gap-1.5">
                <Text numberOfLines={1} className="shrink text-sm font-t3-bold text-foreground">
                  @{member.name}
                </Text>
                {member.botId != null || member.botName != null || member.botHandle != null ? (
                  <View
                    testID={`member-bot-badge-${member.name}`}
                    className="flex-row items-center gap-1 rounded-md bg-primary/10 px-1.5 py-0.5"
                  >
                    <SymbolView name="hexagon" size={10} tintColorClassName="accent-primary" />
                    <Text className="text-[11px] font-t3-medium text-primary">
                      {member.botName
                        ? member.botHandle
                          ? `${member.botName} (@${member.botHandle})`
                          : member.botName
                        : member.botHandle
                          ? `@${member.botHandle}`
                          : gt`Persistent bot`}
                    </Text>
                  </View>
                ) : null}
                {member.paused ? (
                  <View className="rounded-md bg-warning px-1.5 py-0.5">
                    <Text className="text-[11px] font-t3-medium text-warning-foreground">
                      <T>Paused</T>
                    </Text>
                  </View>
                ) : null}
                {failoverCount > 0 || member.activeFailoverFrom ? (
                  <View className="rounded-md bg-warning/70 px-1.5 py-0.5">
                    <Text className="text-[11px] font-t3-medium text-warning-foreground">
                      {failoverCount > 0 ? (
                        <T>
                          Failover (<Var>{failoverCount}</Var>)
                        </T>
                      ) : (
                        <T>Failover</T>
                      )}
                    </Text>
                  </View>
                ) : null}
                {member.budgetStatus === "warning" || member.budgetStatus === "exceeded" ? (
                  <View
                    className={cn(
                      "rounded-md px-1.5 py-0.5",
                      member.budgetStatus === "exceeded" ? "bg-danger" : "bg-warning",
                    )}
                  >
                    <Text
                      className={cn(
                        "text-[11px] font-t3-medium",
                        member.budgetStatus === "exceeded"
                          ? "text-danger-foreground"
                          : "text-warning-foreground",
                      )}
                    >
                      {member.budgetStatus === "exceeded" ? (
                        <T>Budget exceeded</T>
                      ) : (
                        <T>Budget warning</T>
                      )}
                    </Text>
                  </View>
                ) : null}
                {member.canManage && member.role !== "coordinator" ? (
                  <View className="rounded-md bg-subtle px-1.5 py-0.5">
                    <Text className="text-[11px] font-t3-medium text-foreground">
                      <T>Manager</T>
                    </Text>
                  </View>
                ) : null}
                {member.readOnly ? (
                  <View className="rounded-md bg-subtle px-1.5 py-0.5">
                    <Text className="text-[11px] font-t3-medium text-foreground-muted">
                      <T>Read-only</T>
                    </Text>
                  </View>
                ) : null}
                <Text
                  className={cn(
                    "shrink-0 text-xs",
                    member.state === "needs-input"
                      ? "font-t3-medium text-warning-foreground"
                      : "text-foreground-muted",
                  )}
                >
                  {resolve(MEMBER_STATE_LABELS[member.state])}
                </Text>
                {isCurrent ? (
                  <Text className="shrink-0 text-xs text-foreground-muted">
                    · <T>This thread</T>
                  </Text>
                ) : null}
              </View>
              {member.model || member.reasoningEffort || member.activity ? (
                <Text numberOfLines={1} className="text-xs text-foreground-muted">
                  {[
                    member.model,
                    member.reasoningEffort ? `effort:${member.reasoningEffort}` : null,
                    member.activity,
                  ]
                    .filter(Boolean)
                    .join(" · ")}
                </Text>
              ) : null}
              {branchLabel || owns.length > 0 || hasMetrics ? (
                <View className="flex-row flex-wrap items-center gap-x-3 gap-y-1">
                  {branchLabel ? (
                    <View className="flex-row items-center gap-1">
                      <SymbolView
                        name="arrow.branch"
                        size={11}
                        tintColorClassName="accent-foreground-muted"
                      />
                      <Text numberOfLines={1} className="font-mono text-xs text-foreground-muted">
                        {branchLabel}
                        {member.worktreeUnmergedCommits
                          ? ` (+${member.worktreeUnmergedCommits}c)`
                          : ""}
                        {member.worktreeDirty ? ` · ${gt`dirty`}` : ""}
                      </Text>
                    </View>
                  ) : null}
                  {owns.length > 0 ? (
                    <View className="flex-row items-center gap-1">
                      <SymbolView
                        name="folder"
                        size={11}
                        tintColorClassName="accent-foreground-muted"
                      />
                      <Text numberOfLines={1} className="font-mono text-xs text-foreground-muted">
                        {owns.length === 1
                          ? owns[0]
                          : gt`${{ first: owns[0]! }} +${{ rest: owns.length - 1 }}`}
                      </Text>
                    </View>
                  ) : null}
                  {hasMetrics ? (
                    <Text className="font-mono text-xs tabular-nums text-foreground-muted">
                      {metrics.totalTokens > 0
                        ? `${metrics.turns}t · ${formatTokens(metrics.totalTokens)}`
                        : `${metrics.turns}t`}
                    </Text>
                  ) : null}
                </View>
              ) : null}
            </View>
          </Pressable>
          {showRetry ? (
            <IconButton
              icon="arrow.clockwise"
              accessibilityLabel={gt`Wake @${{ member: member.name }}`}
              disabled={props.busy}
              onPress={() => props.onRetry(member)}
            />
          ) : null}
          {showKill ? (
            <IconButton
              icon="trash"
              accessibilityLabel={gt`Retire @${{ member: member.name }}`}
              disabled={props.busy}
              onPress={() => props.onConfirmKill(member)}
            />
          ) : null}
          {!isCurrent ? (
            <SymbolView
              name="chevron.right"
              size={12}
              tintColorClassName="accent-foreground-muted"
            />
          ) : null}
        </View>
        {isLive ? (
          <MobileSwarmWorkerSurgicalBar
            target={props.target}
            member={member}
            disabled={props.busy}
          />
        ) : null}
      </View>
    );
  },
  (previous, next) =>
    mobileMemberEqualForRow(previous.member, next.member) &&
    previous.target.environmentId === next.target.environmentId &&
    previous.target.threadId === next.target.threadId &&
    previous.bee === next.bee &&
    previous.isCurrent === next.isCurrent &&
    previous.canRetry === next.canRetry &&
    previous.canKill === next.canKill &&
    previous.busy === next.busy &&
    previous.onOpenMember === next.onOpenMember &&
    previous.onRetry === next.onRetry &&
    previous.onConfirmKill === next.onConfirmKill,
);

function MobileSwarmMembers(props: {
  readonly target: SwarmTarget;
  readonly swarm: AgySwarmSnapshot;
  readonly canRetry: boolean;
  readonly canKill: boolean;
  readonly onOpenMember: (member: AgySwarmMember) => void;
  readonly onOpenConsolidate: () => void;
}) {
  const gt = useGT();
  const resolve = useMessages();
  const insets = useSafeAreaInsets();
  const [busyNames, setBusyNames] = useState<ReadonlySet<string>>(() => new Set());
  const busyNamesRef = useRef<Set<string>>(new Set());
  const [retiredExpanded, setRetiredExpanded] = useState(false);

  const retryMember = useAtomCommand(agySwarmEnvironment.retry, {
    label: "retry swarm member",
    reportFailure: false,
  });
  const killMember = useAtomCommand(agySwarmEnvironment.kill, {
    label: "retire swarm worker",
    reportFailure: false,
  });

  const live: AgySwarmMember[] = [];
  const retired: AgySwarmMember[] = [];
  for (const member of props.swarm.members) {
    if (member.state === "killed") retired.push(member);
    else live.push(member);
  }
  const beeByName = buildMemberBeeMap(props.swarm.members);

  const acquireBusy = (name: string): boolean => {
    if (busyNamesRef.current.has(name)) return false;
    busyNamesRef.current.add(name);
    setBusyNames(new Set(busyNamesRef.current));
    return true;
  };
  const releaseBusy = (name: string) => {
    if (!busyNamesRef.current.delete(name)) return;
    setBusyNames(new Set(busyNamesRef.current));
  };

  const handleRetry = useStableCallback((member: AgySwarmMember) => {
    if (!acquireBusy(member.name)) return;
    void retryMember({
      environmentId: props.target.environmentId,
      input: { threadId: props.target.threadId, name: member.name },
    }).then((result) => {
      releaseBusy(member.name);
      if (result._tag === "Failure") {
        if (isAtomCommandInterrupted(result)) return;
        Dialog.alert(
          gt`Couldn't wake @${{ member: member.name }}`,
          thrownErrorMessage(squashAtomCommandFailure(result), resolve) ?? gt`Try again.`,
        );
        return;
      }
      void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
    });
  });

  const executeKill = async (member: AgySwarmMember, force: boolean) => {
    if (!acquireBusy(member.name)) return;
    const result = await killMember({
      environmentId: props.target.environmentId,
      input: {
        threadId: props.target.threadId,
        name: member.name,
        ...(force ? { force: true } : {}),
      },
    });
    releaseBusy(member.name);
    if (result._tag === "Failure") {
      if (isAtomCommandInterrupted(result)) return;
      const message = thrownErrorMessage(squashAtomCommandFailure(result), resolve);
      if (!force && isDirtyWorktreeError(message)) {
        Dialog.confirm({
          title: gt`Discard uncommitted changes for @${{ member: member.name }}?`,
          message: message ?? gt`This worktree has uncommitted changes.`,
          confirmText: gt`Force retire`,
          destructive: true,
          onConfirm: () => void executeKill(member, true),
        });
        return;
      }
      Dialog.alert(gt`Couldn't retire @${{ member: member.name }}`, message ?? gt`Try again.`);
      return;
    }
    void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
  };

  const confirmKill = useStableCallback((member: AgySwarmMember) => {
    if (busyNamesRef.current.has(member.name)) return;
    Dialog.confirm({
      title: gt`Retire @${{ member: member.name }}?`,
      message:
        member.workspace === "worktree"
          ? gt`This stops the worker permanently and removes its isolated worktree if clean.`
          : gt`This stops the worker permanently. Its conversation history stays readable.`,
      confirmText: gt`Retire`,
      destructive: true,
      onConfirm: () => void executeKill(member, false),
    });
  });

  const renderMember = (member: AgySwarmMember) => (
    <MobileMemberRow
      key={member.name}
      target={props.target}
      members={props.swarm.members}
      member={member}
      bee={beeFromMap(beeByName, member.name)}
      isCurrent={member.threadId === props.target.threadId}
      canRetry={props.canRetry}
      canKill={props.canKill}
      busy={busyNames.has(member.name)}
      onOpenMember={props.onOpenMember}
      onRetry={handleRetry}
      onConfirmKill={confirmKill}
    />
  );

  return (
    <ScrollView
      nestedScrollEnabled
      className="flex-1"
      contentInsetAdjustmentBehavior="automatic"
      contentContainerClassName="px-5 pt-2"
      contentContainerStyle={{ paddingBottom: Math.max(insets.bottom, 16) + 8 }}
    >
      <MobileSwarmHeaderControls
        target={props.target}
        swarm={props.swarm}
        onOpenConsolidate={props.onOpenConsolidate}
      />
      {live.map(renderMember)}
      {retired.length > 0 ? (
        <View className="pt-4">
          <Pressable
            accessibilityRole="button"
            onPress={() => setRetiredExpanded((open) => !open)}
            className="flex-row items-center justify-between py-2"
          >
            <Text className="text-xs font-t3-medium text-foreground-muted">
              <T>
                Retired (<Var>{retired.length}</Var>)
              </T>
            </Text>
            <SymbolView
              name={retiredExpanded ? "chevron.up" : "chevron.down"}
              size={12}
              tintColorClassName="accent-foreground-muted"
            />
          </Pressable>
          {retiredExpanded ? retired.map(renderMember) : null}
        </View>
      ) : null}
    </ScrollView>
  );
}

function MobileSwarmOverview(props: {
  readonly target: SwarmTarget;
  readonly swarm: AgySwarmSnapshot;
  readonly currentThreadId: ThreadId;
  readonly canDistillLearnings: boolean;
  readonly onOpenMember: (member: AgySwarmMember) => void;
  readonly onOpenBoard: () => void;
  readonly onOpenDag: () => void;
  readonly onOpenConsolidate: () => void;
  readonly onOpenConsolidateLearnings: () => void;
}) {
  const gt = useGT();
  const resolve = useMessages();
  const insets = useSafeAreaInsets();
  const [selection, setSelection] = useState<{ swarmId: string; name: string | null }>({
    swarmId: props.swarm.id,
    name: null,
  });
  const [expandedState, setExpandedState] = useState<{ swarmId: string; expanded: boolean }>({
    swarmId: props.swarm.id,
    expanded: false,
  });

  const plan = props.swarm.plan;
  let coordinator: AgySwarmMember | undefined;
  let workingCount = 0;
  let liveCount = 0;
  for (const member of props.swarm.members) {
    if (member.role === "coordinator") coordinator = member;
    if (member.state !== "killed") liveCount += 1;
    if (member.state === "working") workingCount += 1;
  }
  const workers = mobileOverviewWorkers(props.swarm.members);
  const beeByName = buildMemberBeeMap(props.swarm.members);
  const postBySeq = buildPostBySeqMap(props.swarm.posts);
  const selectedName = selection.swarmId === props.swarm.id ? selection.name : null;
  const selectedWorker =
    selectedName === null ? null : (workers.find((worker) => worker.name === selectedName) ?? null);
  const expanded = expandedState.swarmId === props.swarm.id ? expandedState.expanded : false;
  const setSelectedWorker = (name: string | null) =>
    setSelection({ swarmId: props.swarm.id, name });
  const setExpanded = (next: boolean) =>
    setExpandedState({ swarmId: props.swarm.id, expanded: next });

  const hasOverflow = workers.length > MOBILE_VISIBLE_WORKERS;
  const visibleWorkers =
    expanded || !hasOverflow ? workers : workers.slice(0, MOBILE_VISIBLE_WORKERS);
  const hiddenCount = workers.length - visibleWorkers.length;

  const coordinatorSnippet = coordinator
    ? mobileMemberSnippet(coordinator, props.swarm.posts, postBySeq) ||
      (coordinator.state === "working"
        ? gt`Planning and delegating tasks`
        : gt`Waiting for worker updates`)
    : "";
  const isCurrentCoordinator = coordinator?.threadId === props.currentThreadId;

  const milestones = plan?.milestones ?? [];
  const allRounds = plan?.rounds ?? [];
  const artifacts = plan?.artifacts ?? [];
  const passedMilestones = milestones.filter((milestone) => milestone.status === "passed").length;
  const plannedWorkers = new Set(plan?.threads.flatMap((group) => group.tasks) ?? []);
  const allUnthreaded = plan
    ? Object.entries(plan.tasks).filter(([worker]) => !plannedWorkers.has(worker))
    : [];

  const visibleRounds = selectedWorker
    ? allRounds.filter((entry) => entry.worker === selectedWorker.name)
    : allRounds;
  const visibleThreads = plan
    ? selectedWorker
      ? plan.threads.filter((group) => group.tasks.includes(selectedWorker.name))
      : plan.threads
    : [];
  const visibleUnthreaded = selectedWorker
    ? allUnthreaded.filter(([worker]) => worker === selectedWorker.name)
    : allUnthreaded;

  const selectedTask = selectedWorker ? plan?.tasks[selectedWorker.name] : undefined;
  const selectedSnippet = selectedWorker
    ? mobileMemberSnippet(selectedWorker, props.swarm.posts, postBySeq)
    : "";

  return (
    <ScrollView
      nestedScrollEnabled
      className="flex-1"
      contentInsetAdjustmentBehavior="automatic"
      contentContainerClassName="gap-4 px-5 pt-2"
      contentContainerStyle={{ paddingBottom: Math.max(insets.bottom, 16) + 8 }}
    >
      {plan === null ? (
        <View className="items-center gap-4 rounded-2xl border border-border bg-subtle/60 px-4 py-5">
          <View className="flex-row items-center gap-3">
            <View className="size-12 items-center justify-center rounded-xl border border-border bg-warning">
              <SwarmcodeBeeIcon size={26} />
            </View>
            <SymbolView name="arrow.right" size={14} tintColorClassName="accent-foreground-muted" />
            <View className="flex-row items-center gap-1.5">
              <View className="size-8 items-center justify-center rounded-lg bg-adaptive-emerald-500-a12-a16">
                <SymbolView
                  name="person.crop.circle"
                  size={15}
                  tintColorClassName="accent-foreground"
                />
              </View>
              <View className="size-8 items-center justify-center rounded-lg bg-adaptive-violet-500-a12-a16">
                <SymbolView
                  name="person.crop.circle"
                  size={15}
                  tintColorClassName="accent-foreground"
                />
              </View>
              <View className="size-8 items-center justify-center rounded-lg bg-screen">
                <SymbolView
                  name="person.crop.circle"
                  size={15}
                  tintColorClassName="accent-foreground"
                />
              </View>
            </View>
          </View>

          <Text className="text-center text-base font-t3-bold text-foreground">
            {props.swarm.doneAt !== null ? <T>Swarm finished</T> : <T>Your swarm is starting</T>}
          </Text>

          <View className="w-full gap-3">
            <View className="flex-row items-center gap-3">
              <View className="size-9 items-center justify-center rounded-lg border border-border bg-screen">
                <SymbolView name="target" size={16} tintColorClassName="accent-foreground" />
              </View>
              <View className="min-w-0 flex-1">
                <Text className="text-xs font-t3-bold text-foreground">
                  <T>One goal</T>
                </Text>
                <Text className="text-xs text-foreground-muted">
                  <T>The coordinator splits it into tasks.</T>
                </Text>
              </View>
            </View>
            <View className="flex-row items-center gap-3">
              <View className="size-9 items-center justify-center rounded-lg border border-border bg-screen">
                <SymbolView name="person.2" size={16} tintColorClassName="accent-foreground" />
              </View>
              <View className="min-w-0 flex-1">
                <Text className="text-xs font-t3-bold text-foreground">
                  <T>Many workers</T>
                </Text>
                <Text className="text-xs text-foreground-muted">
                  <T>Each takes a task, and they run in parallel.</T>
                </Text>
              </View>
            </View>
            <View className="flex-row items-center gap-3">
              <View className="size-9 items-center justify-center rounded-lg border border-border bg-screen">
                <SymbolView
                  name="bubble.left.and.bubble.right"
                  size={16}
                  tintColorClassName="accent-foreground"
                />
              </View>
              <View className="min-w-0 flex-1">
                <Text className="text-xs font-t3-bold text-foreground">
                  <T>One board</T>
                </Text>
                <Text className="text-xs text-foreground-muted">
                  <T>Updates land here. You step in only when asked.</T>
                </Text>
              </View>
            </View>
          </View>

          {props.swarm.doneAt === null ? (
            <Text className="text-center text-xs font-t3-medium text-foreground-muted">
              <T>Waiting for the first update</T>
            </Text>
          ) : null}
        </View>
      ) : (
        <View className="gap-1.5 rounded-2xl border border-border bg-subtle px-4 py-3">
          <View className="flex-row flex-wrap items-center gap-1.5">
            <Text className="text-sm font-t3-bold text-foreground">{plan.goal.title}</Text>
            {plan.strategy ? <MobileSwarmStrategyBadge strategy={plan.strategy} /> : null}
            {plan.mode ? (
              <View className="rounded-md bg-screen px-1.5 py-0.5">
                <Text className="text-[11px] font-t3-medium text-foreground-muted">
                  {plan.mode}
                </Text>
              </View>
            ) : null}
            {plan.integrityMode ? (
              <View className="rounded-md bg-screen px-1.5 py-0.5">
                <Text className="text-[11px] font-t3-medium text-foreground">
                  {resolve(INTEGRITY_LABELS[plan.integrityMode])}
                </Text>
              </View>
            ) : null}
          </View>
          {plan.goal.line ? (
            <Text className="text-xs text-foreground-muted">{plan.goal.line}</Text>
          ) : null}
          {plan.projectDir ? (
            <Text numberOfLines={1} className="font-mono text-xs text-foreground-muted">
              {plan.projectDir}
            </Text>
          ) : null}
          {milestones.length > 0 ? (
            <View className="flex-row items-center gap-2 pt-1">
              <View className="h-1.5 min-w-0 flex-1 overflow-hidden rounded-full bg-screen">
                <View
                  className="h-full rounded-full bg-adaptive-emerald-600-400"
                  style={{ width: `${Math.round((passedMilestones / milestones.length) * 100)}%` }}
                />
              </View>
              <Text className="font-mono text-xs tabular-nums text-foreground-muted">
                {passedMilestones}/{milestones.length}
              </Text>
            </View>
          ) : null}
        </View>
      )}

      <MobileSwarmProgressCard swarm={props.swarm} onOpenDag={props.onOpenDag} />

      <MobileSwarmBudgetCard target={props.target} swarm={props.swarm} />

      {hasUnmergedSwarmWorktrees(props.swarm) ? (
        <View className="flex-row items-center justify-between gap-2 rounded-2xl border border-primary/40 bg-primary/10 px-4 py-3">
          <View className="min-w-0 flex-1 gap-0.5">
            <Text className="text-xs font-t3-bold text-foreground">
              <T>Worktrees ready to consolidate</T>
            </Text>
            <Text className="text-xs text-foreground-muted">
              <T>Review conflict dry-run and land worker branches together.</T>
            </Text>
          </View>
          <Button
            tone="primary"
            size="compact"
            icon="point.topleft.down.curvedto.point.bottomright.up"
            label={gt`Consolidate`}
            onPress={props.onOpenConsolidate}
          />
        </View>
      ) : null}

      {props.canDistillLearnings && shouldShowConsolidateLearnings(props.swarm) ? (
        <View
          testID="mobile-swarm-consolidate-learnings-banner"
          className="flex-row items-center justify-between gap-2 rounded-2xl border border-border bg-subtle/70 px-4 py-3"
        >
          <View className="min-w-0 flex-1 gap-0.5">
            <Text className="text-xs font-t3-bold text-foreground">
              <T>Closed learning loop</T>
            </Text>
            <Text className="text-xs text-foreground-muted">
              <T>Distill memories and playbooks from this swarm back into persistent bots.</T>
            </Text>
          </View>
          <Button
            tone="secondary"
            size="compact"
            icon="hexagon"
            label={gt`Consolidate Learnings`}
            accessibilityLabel={gt`Consolidate Learnings`}
            onPress={props.onOpenConsolidateLearnings}
          />
        </View>
      ) : null}

      {plan?.executiveSummary ? (
        <MobileSwarmExecutiveSummaryCard summary={plan.executiveSummary} />
      ) : null}

      <View className="gap-2.5">
        <View className="flex-row items-center justify-between px-1">
          <Text className="text-xs font-t3-medium text-foreground-muted">
            <T>The team</T>
          </Text>
          <Text className="font-mono text-xs tabular-nums text-foreground-muted">
            {workingCount > 0 ? gt`${{ count: workingCount }} working` : liveCount}
          </Text>
        </View>

        {coordinator ? (
          <Pressable
            disabled={isCurrentCoordinator}
            accessibilityRole={isCurrentCoordinator ? undefined : "button"}
            onPress={() => props.onOpenMember(coordinator)}
            className="flex-row items-center gap-3 rounded-2xl border border-border bg-subtle/70 p-3 active:opacity-80"
          >
            <SwarmBeeAvatar
              members={props.swarm.members}
              member={coordinator}
              bee={beeFromMap(beeByName, coordinator.name)}
              size={56}
            />
            <View className="min-w-0 flex-1 gap-0.5">
              <View className="flex-row items-center gap-2">
                <Text className="text-sm font-t3-bold text-foreground">
                  <T>Coordinator</T>
                </Text>
                {coordinator.state === "working" || coordinator.state === "needs-input" ? (
                  <Text
                    className={cn(
                      "text-xs",
                      coordinator.state === "needs-input"
                        ? "font-t3-medium text-warning-foreground"
                        : "text-foreground-muted",
                    )}
                  >
                    {resolve(MEMBER_STATE_LABELS[coordinator.state])}
                  </Text>
                ) : null}
              </View>
              <Text numberOfLines={2} className="text-xs text-foreground-muted">
                {coordinatorSnippet}
              </Text>
            </View>
            {!isCurrentCoordinator ? (
              <SymbolView
                name="chevron.right"
                size={12}
                tintColorClassName="accent-foreground-muted"
              />
            ) : null}
          </Pressable>
        ) : null}

        {workers.length > 0 ? (
          <View className="flex-row flex-wrap gap-2">
            <Pressable
              accessibilityRole="button"
              accessibilityState={{ selected: selectedWorker === null }}
              onPress={() => {
                void Haptics.selectionAsync();
                setSelectedWorker(null);
              }}
              className="w-15 items-center gap-1"
            >
              <View
                className={cn(
                  "rounded-2xl border-2 p-0.5",
                  selectedWorker === null ? "border-foreground" : "border-transparent",
                )}
              >
                <View className="size-12 items-center justify-center rounded-xl border border-border bg-subtle">
                  <SymbolView name="person.2" size={18} tintColorClassName="accent-foreground" />
                </View>
              </View>
              <Text
                numberOfLines={1}
                className={cn(
                  "text-[11px]",
                  selectedWorker === null
                    ? "font-t3-medium text-foreground"
                    : "text-foreground-muted",
                )}
              >
                <T>All</T>
              </Text>
            </Pressable>

            {visibleWorkers.map((worker) => {
              const selected = selectedWorker?.name === worker.name;
              return (
                <Pressable
                  key={worker.name}
                  accessibilityRole="button"
                  accessibilityState={{ selected }}
                  onPress={() => {
                    void Haptics.selectionAsync();
                    setSelectedWorker(selected ? null : worker.name);
                  }}
                  className="w-15 items-center gap-1"
                >
                  <View
                    className={cn(
                      "rounded-2xl border-2 p-0.5",
                      selected ? "border-foreground" : "border-transparent",
                    )}
                  >
                    <SwarmBeeAvatar
                      members={props.swarm.members}
                      member={worker}
                      bee={beeFromMap(beeByName, worker.name)}
                      size={48}
                    />
                  </View>
                  <Text
                    numberOfLines={1}
                    className={cn(
                      "w-full text-center text-[11px]",
                      selected ? "font-t3-medium text-foreground" : "text-foreground-muted",
                    )}
                  >
                    {worker.name}
                  </Text>
                </Pressable>
              );
            })}

            {!expanded && hiddenCount > 0 ? (
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={gt`${plural({ count: hiddenCount }, { one: part`Show ${{ count: hiddenCount }} more worker`, other: part`Show ${{ count: hiddenCount }} more workers` })}`}
                onPress={() => {
                  void Haptics.selectionAsync();
                  setExpanded(true);
                }}
                className="w-15 items-center gap-1"
              >
                <View className="rounded-2xl border-2 border-transparent p-0.5">
                  <View className="size-12 items-center justify-center rounded-xl border border-border bg-subtle/60">
                    <Text className="text-sm font-t3-medium tabular-nums text-foreground-muted">
                      +{hiddenCount}
                    </Text>
                  </View>
                </View>
                <Text numberOfLines={1} className="text-[11px] text-foreground-muted">
                  <T>More</T>
                </Text>
              </Pressable>
            ) : null}

            {expanded && hasOverflow ? (
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={gt`Show fewer workers`}
                onPress={() => {
                  void Haptics.selectionAsync();
                  setExpanded(false);
                }}
                className="w-15 items-center gap-1"
              >
                <View className="rounded-2xl border-2 border-transparent p-0.5">
                  <View className="size-12 items-center justify-center rounded-xl border border-border bg-subtle/60">
                    <SymbolView
                      name="chevron.up"
                      size={16}
                      tintColorClassName="accent-foreground-muted"
                    />
                  </View>
                </View>
                <Text numberOfLines={1} className="text-[11px] text-foreground-muted">
                  <T>Less</T>
                </Text>
              </Pressable>
            ) : null}
          </View>
        ) : null}

        {selectedWorker ? (
          <View className="gap-2 rounded-2xl border border-border bg-subtle/70 p-3.5">
            <View className="flex-row items-center justify-between gap-2">
              <View className="min-w-0 flex-1 flex-row flex-wrap items-center gap-1.5">
                <Text numberOfLines={1} className="text-sm font-t3-bold text-foreground">
                  @{selectedWorker.name}
                </Text>
                {selectedWorker.canManage && selectedWorker.role !== "coordinator" ? (
                  <View className="rounded-md bg-screen px-1.5 py-0.5">
                    <Text className="text-[11px] font-t3-medium text-foreground">
                      <T>Manager</T>
                    </Text>
                  </View>
                ) : null}
                {selectedWorker.readOnly ? (
                  <View className="rounded-md bg-screen px-1.5 py-0.5">
                    <Text className="text-[11px] font-t3-medium text-foreground-muted">
                      <T>Read-only</T>
                    </Text>
                  </View>
                ) : null}
                <Text
                  className={cn(
                    "text-xs",
                    selectedWorker.state === "needs-input"
                      ? "font-t3-medium text-warning-foreground"
                      : "text-foreground-muted",
                  )}
                >
                  {resolve(MEMBER_STATE_LABELS[selectedWorker.state])}
                </Text>
              </View>
              <IconButton
                icon="xmark"
                accessibilityLabel={gt`Show all workers`}
                onPress={() => setSelectedWorker(null)}
              />
            </View>
            {selectedWorker.model ? (
              <Text numberOfLines={1} className="font-mono text-xs text-foreground-muted">
                {selectedWorker.model}
              </Text>
            ) : null}
            {selectedTask ? <Text className="text-xs text-foreground">{selectedTask}</Text> : null}
            {selectedSnippet && selectedSnippet !== selectedTask ? (
              <Text numberOfLines={3} className="text-xs text-foreground-muted">
                {selectedSnippet}
              </Text>
            ) : !selectedTask ? (
              <Text className="text-xs text-foreground-muted">
                <T>No updates posted yet.</T>
              </Text>
            ) : null}
            <View className="flex-row flex-wrap items-center gap-2 pt-1">
              {selectedWorker.threadId !== props.currentThreadId ? (
                <Button
                  label={gt`Open thread`}
                  icon="arrow.up.right"
                  tone="secondary"
                  size="compact"
                  onPress={() => props.onOpenMember(selectedWorker)}
                />
              ) : null}
              <Button
                label={gt`View on board`}
                icon="bubble.left.and.bubble.right"
                tone="text"
                size="compact"
                onPress={props.onOpenBoard}
              />
            </View>
          </View>
        ) : null}
      </View>

      {plan === null ? null : (
        <>
          {milestones.length > 0 ? (
            <View className="gap-2">
              <View className="flex-row items-center justify-between px-1">
                <Text className="text-xs font-t3-medium text-foreground-muted">
                  <T>Milestones</T>
                </Text>
                <Text className="font-mono text-xs tabular-nums text-foreground-muted">
                  {passedMilestones}/{milestones.length}
                </Text>
              </View>
              {milestones.map((milestone) => (
                <View key={milestone.id} className="gap-1.5 rounded-2xl bg-subtle/60 px-4 py-3">
                  <View className="flex-row items-center justify-between gap-2">
                    <Text className="min-w-0 flex-1 text-sm font-t3-medium text-foreground">
                      {milestone.title}
                    </Text>
                    <Text className="shrink-0 text-xs font-t3-medium text-foreground-muted">
                      {resolve(MILESTONE_LABELS[milestone.status])}
                    </Text>
                  </View>
                  {milestone.summary ? (
                    <Text className="text-xs text-foreground-muted">{milestone.summary}</Text>
                  ) : null}
                  {milestone.gates ? (
                    <Text className="text-xs text-foreground-muted">
                      <T>
                        Critic:{" "}
                        <Var>{resolve(GATE_LABELS[milestone.gates.critic ?? "pending"])}</Var> ·
                        Challenger:{" "}
                        <Var>{resolve(GATE_LABELS[milestone.gates.challenger ?? "pending"])}</Var> ·
                        Auditor:{" "}
                        <Var>{resolve(GATE_LABELS[milestone.gates.auditor ?? "pending"])}</Var>
                      </T>
                    </Text>
                  ) : null}
                </View>
              ))}
            </View>
          ) : null}

          {visibleRounds.length > 0 ? (
            <View className="gap-2">
              <View className="flex-row items-center justify-between px-1">
                <Text className="text-xs font-t3-medium text-foreground-muted">
                  <T>Boost rounds</T>
                </Text>
                <Text className="font-mono text-xs tabular-nums text-foreground-muted">
                  {visibleRounds.length}
                </Text>
              </View>
              {visibleRounds.map((entry) => (
                <View key={entry.round} className="gap-1 rounded-2xl bg-subtle/60 px-4 py-2.5">
                  <View className="flex-row items-center justify-between gap-2">
                    <Text className="font-mono text-xs font-t3-medium text-foreground">
                      R{entry.round}
                      {entry.worker ? ` · @${entry.worker}` : ""}
                    </Text>
                    <Text className="text-xs text-foreground-muted">
                      {resolve(ROUND_LABELS[entry.status])}
                    </Text>
                  </View>
                  {entry.summary ? (
                    <Text className="text-xs text-foreground-muted">{entry.summary}</Text>
                  ) : null}
                </View>
              ))}
            </View>
          ) : null}

          {plan.finalAudit ? (
            <View className="gap-1 rounded-2xl bg-subtle/60 px-4 py-3">
              <View className="flex-row items-center justify-between gap-2">
                <Text className="text-sm font-t3-medium text-foreground">
                  <T>Final audit</T>
                </Text>
                <Text className="text-xs font-t3-medium text-foreground-muted">
                  {resolve(GATE_LABELS[plan.finalAudit.status])}
                </Text>
              </View>
              {plan.finalAudit.summary ? (
                <Text className="text-xs text-foreground-muted">{plan.finalAudit.summary}</Text>
              ) : null}
            </View>
          ) : null}

          {artifacts.length > 0 ? (
            <View className="gap-1.5 rounded-2xl bg-subtle/60 px-4 py-3">
              <Text className="text-xs font-t3-medium text-foreground-muted">
                <T>Artifacts</T>
              </Text>
              {artifacts.map((artifact) => (
                <View key={`${artifact.label}:${artifact.path}`} className="gap-0.5">
                  <Text className="text-xs font-t3-medium text-foreground">{artifact.label}</Text>
                  <Text selectable className="font-mono text-xs text-foreground-muted">
                    {artifact.path}
                  </Text>
                </View>
              ))}
            </View>
          ) : null}

          {visibleThreads.map((group) => {
            const groupTasks = selectedWorker
              ? group.tasks.filter((taskKey) => taskKey === selectedWorker.name)
              : group.tasks;
            return (
              <View key={group.id} className="gap-1.5 rounded-2xl bg-subtle/60 px-4 py-3">
                <Text className="text-sm font-t3-medium text-foreground">{group.title}</Text>
                {group.goal ? (
                  <Text className="text-xs text-foreground-muted">{group.goal}</Text>
                ) : null}
                {groupTasks.map((taskKey) => (
                  <Text key={taskKey} className="text-xs text-foreground-muted">
                    • {plan.tasks[taskKey] ?? taskKey}
                  </Text>
                ))}
              </View>
            );
          })}

          {plan.timeline && plan.timeline.length > 0 ? (
            <MobileSwarmTimelineSection timeline={plan.timeline} />
          ) : null}

          {visibleUnthreaded.length > 0 ? (
            <View className="gap-1.5 rounded-2xl bg-subtle/60 px-4 py-3">
              <Text className="text-xs font-t3-medium text-foreground-muted">
                <T>Tasks</T>
              </Text>
              {visibleUnthreaded.map(([worker, task]) => (
                <Text key={worker} className="text-xs text-foreground-muted">
                  • @{worker}: {task}
                </Text>
              ))}
            </View>
          ) : null}
        </>
      )}
    </ScrollView>
  );
}

export function AddWorkerForm(props: {
  readonly target: SwarmTarget;
  readonly swarm: AgySwarmSnapshot;
  readonly onDone: () => void;
  readonly onCancel: () => void;
}) {
  const gt = useGT();
  const resolve = useMessages();
  const hasV2 = useHasAgyBotsV2Capability(props.target.environmentId);
  const environmentBots = useMobileEnvironmentBots(props.target.environmentId);
  const [mode, setMode] = useState<"worker" | "recruit">("worker");
  const [selectedBotId, setSelectedBotId] = useState<BotId | null>(null);
  const [name, setName] = useState("");
  const [brief, setBrief] = useState("");
  const [workspace, setWorkspace] = useState<"inherit" | "worktree">("inherit");
  const [readOnly, setReadOnly] = useState(false);
  const [manager, setManager] = useState(false);
  const [model, setModel] = useState("");
  const [ownsRaw, setOwnsRaw] = useState("");
  const [forkFrom, setForkFrom] = useState<string | null>(null);
  const [budgetTokensRaw, setBudgetTokensRaw] = useState("");
  const [budgetTurnsRaw, setBudgetTurnsRaw] = useState("");
  const [pending, setPending] = useState(false);

  const addWorker = useAtomCommand(agySwarmEnvironment.add, {
    label: "add swarm worker",
    reportFailure: false,
  });

  const forkableMembers = props.swarm.members.filter((member) => member.state !== "killed");
  const existingNames = new Set(props.swarm.members.map((member) => member.name));
  const recruitedBotIds = new Set(
    props.swarm.members
      .filter((member) => member.state !== "killed" && member.botId != null)
      .map((member) => member.botId!),
  );
  const selectedBot: BotSummary | null =
    mode === "recruit" && selectedBotId !== null
      ? (environmentBots.find((bot) => bot.id === selectedBotId) ?? null)
      : null;

  const handleSelectRecruitBot = (bot: BotSummary) => {
    void Haptics.selectionAsync();
    setSelectedBotId(bot.id);
    setName(suggestRecruitMemberName(bot.handle, existingNames));
  };

  const normalizedName = name.trim().toLowerCase();
  const nameInvalid = normalizedName.length > 0 && !VALID_MEMBER_NAME.test(normalizedName);
  const nameTaken =
    normalizedName.length > 0 &&
    props.swarm.members.some((member) => member.name === normalizedName);
  const canSubmit =
    !pending &&
    normalizedName.length > 0 &&
    !nameInvalid &&
    !nameTaken &&
    brief.trim().length > 0 &&
    (mode === "worker" || selectedBot !== null);

  const handleSubmit = async () => {
    if (!canSubmit) return;
    setPending(true);
    const owns = parseOwnedPaths(ownsRaw);
    const trimmedModel = model.trim();
    const parsedMaxTokens = Number.parseInt(budgetTokensRaw.trim(), 10);
    const parsedMaxTurns = Number.parseInt(budgetTurnsRaw.trim(), 10);
    const hasTokensCap = Number.isFinite(parsedMaxTokens) && parsedMaxTokens > 0;
    const hasTurnsCap = Number.isFinite(parsedMaxTurns) && parsedMaxTurns > 0;
    const budget: AgyOperationalBudget | undefined =
      hasTokensCap || hasTurnsCap
        ? {
            maxTokensPerRun: hasTokensCap ? parsedMaxTokens : null,
            maxTurnsPerRun: hasTurnsCap ? parsedMaxTurns : null,
            maxDurationSec: null,
            maxDailyTokens: null,
            maxDailySpendUsd: null,
            warningThresholdPct: 80,
            onExceed: "pause_and_ask",
          }
        : undefined;
    const result = await addWorker({
      environmentId: props.target.environmentId,
      input: {
        threadId: props.target.threadId,
        name: normalizedName,
        brief: brief.trim(),
        workspace: readOnly ? "inherit" : workspace,
        ...(selectedBot !== null ? { botId: selectedBot.id } : {}),
        ...(readOnly ? { readOnly: true } : {}),
        ...(manager ? { manager: true } : {}),
        ...(trimmedModel ? { model: trimmedModel } : {}),
        ...(owns.length > 0 ? { owns } : {}),
        ...(forkFrom ? { fork: forkFrom } : {}),
        ...(budget ? { budget } : {}),
      },
    });
    setPending(false);
    if (result._tag === "Failure") {
      if (isAtomCommandInterrupted(result)) return;
      Dialog.alert(
        gt`Couldn't add worker`,
        thrownErrorMessage(squashAtomCommandFailure(result), resolve) ?? gt`Try again.`,
      );
      return;
    }
    void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
    props.onDone();
  };

  return (
    <KeyboardSheetBody>
      <ScrollView
        nestedScrollEnabled
        keyboardShouldPersistTaps="handled"
        className="flex-1"
        contentContainerClassName="gap-3.5 pb-6"
      >
        {hasV2 || environmentBots.length > 0 ? (
          <View className="gap-2">
            <SegmentedControl
              size="compact"
              selected={mode}
              onSelect={(next) => {
                if (pending) return;
                setMode(next);
                if (next === "worker") setSelectedBotId(null);
              }}
              options={[
                { value: "worker", label: gt`New worker` },
                { value: "recruit", label: gt`Recruit Persistent Bot` },
              ]}
            />
            {mode === "recruit" ? (
              <View testID="recruit-persistent-bot-picker" className="gap-2">
                <Text className="text-xs font-t3-medium text-foreground-muted">
                  <T>Choose a persistent bot from this environment</T>
                </Text>
                {environmentBots.length === 0 ? (
                  <Text className="text-xs text-foreground-muted">
                    <T>No active persistent bots available in this environment.</T>
                  </Text>
                ) : (
                  <View className="gap-1.5">
                    {environmentBots.map((bot) => {
                      const isSelected = selectedBotId === bot.id;
                      const alreadyInSwarm = recruitedBotIds.has(bot.id);
                      return (
                        <Pressable
                          key={bot.id}
                          testID={`recruit-bot-option-${bot.id}`}
                          accessibilityRole="button"
                          accessibilityState={{ selected: isSelected }}
                          disabled={pending}
                          onPress={() => handleSelectRecruitBot(bot)}
                          className={cn(
                            "flex-row items-center justify-between gap-2 rounded-xl border px-3 py-2.5 active:opacity-75",
                            isSelected
                              ? "border-primary bg-primary/10"
                              : "border-border bg-subtle/70",
                          )}
                        >
                          <View className="min-w-0 flex-1 gap-0.5">
                            <View className="flex-row flex-wrap items-center gap-1.5">
                              <Text className="text-sm font-t3-bold text-foreground">
                                {bot.name}
                              </Text>
                              <Text className="font-mono text-xs text-foreground-muted">
                                @{bot.handle}
                              </Text>
                              {alreadyInSwarm ? (
                                <View className="rounded-md bg-screen px-1.5 py-0.5">
                                  <Text className="text-[10px] font-t3-medium text-foreground-muted">
                                    <T>In swarm</T>
                                  </Text>
                                </View>
                              ) : null}
                            </View>
                            {bot.description ? (
                              <Text numberOfLines={1} className="text-xs text-foreground-muted">
                                {bot.description}
                              </Text>
                            ) : null}
                          </View>
                          {isSelected ? (
                            <SymbolView
                              name="checkmark"
                              size={14}
                              tintColorClassName="accent-primary"
                            />
                          ) : null}
                        </Pressable>
                      );
                    })}
                  </View>
                )}
              </View>
            ) : null}
          </View>
        ) : null}
        <View className="gap-1.5">
          <Text className="text-xs font-t3-medium text-foreground-muted">
            <T>Name</T>
          </Text>
          <TextInput
            autoCapitalize="none"
            autoCorrect={false}
            value={name}
            editable={!pending}
            placeholder={gt`e.g. reviewer, api-fix`}
            onChangeText={setName}
          />
          {nameInvalid ? (
            <Text className="text-xs text-danger-foreground">
              <T>Use lowercase letters, digits, hyphens, or underscores.</T>
            </Text>
          ) : nameTaken ? (
            <Text className="text-xs text-danger-foreground">
              <T>A member with that name already exists.</T>
            </Text>
          ) : null}
        </View>
        <View className="gap-1.5">
          <Text className="text-xs font-t3-medium text-foreground-muted">
            <T>Brief</T>
          </Text>
          <TextInput
            multiline
            value={brief}
            editable={!pending}
            placeholder={gt`What this worker owns and what done looks like`}
            onChangeText={setBrief}
            className="min-h-24"
          />
        </View>
        <View className="gap-1.5">
          <Text className="text-xs font-t3-medium text-foreground-muted">
            <T>Workspace</T>
          </Text>
          <SegmentedControl
            size="compact"
            selected={readOnly ? "inherit" : workspace}
            onSelect={(next) => {
              if (!readOnly) setWorkspace(next);
            }}
            options={[
              { value: "inherit", label: gt`Shared` },
              { value: "worktree", label: gt`Isolated worktree` },
            ]}
          />
        </View>
        <View className="gap-1.5">
          <Text className="text-xs font-t3-medium text-foreground-muted">
            <T>Role options</T>
          </Text>
          <View className="flex-row flex-wrap gap-2">
            <Chip
              size="small"
              label={gt`Read-only`}
              selected={readOnly}
              disabled={pending}
              onPress={() => {
                setReadOnly((current) => {
                  const next = !current;
                  if (next) setWorkspace("inherit");
                  return next;
                });
              }}
            />
            <Chip
              size="small"
              label={gt`Delegated manager`}
              selected={manager}
              disabled={pending}
              onPress={() => setManager((current) => !current)}
            />
          </View>
        </View>
        <View className="gap-1.5">
          <Text className="text-xs font-t3-medium text-foreground-muted">
            <T>Model (optional)</T>
          </Text>
          <TextInput
            autoCapitalize="none"
            autoCorrect={false}
            value={model}
            editable={!pending}
            placeholder={gt`Inherit coordinator`}
            onChangeText={setModel}
          />
        </View>
        <View className="gap-1.5">
          <Text className="text-xs font-t3-medium text-foreground-muted">
            <T>Owned paths (optional)</T>
          </Text>
          <TextInput
            autoCapitalize="none"
            autoCorrect={false}
            value={ownsRaw}
            editable={!pending}
            placeholder={gt`src/api/, tests/`}
            onChangeText={setOwnsRaw}
          />
        </View>
        <View className="gap-1.5">
          <Text className="text-xs font-t3-medium text-foreground-muted">
            <T>Fork context from (optional)</T>
          </Text>
          <View className="flex-row flex-wrap gap-1.5">
            <Chip
              size="small"
              label={gt`Fresh`}
              selected={forkFrom === null}
              disabled={pending}
              onPress={() => setForkFrom(null)}
            />
            {forkableMembers.map((member) => (
              <Chip
                key={member.name}
                size="small"
                label={`@${member.name}`}
                selected={forkFrom === member.name}
                disabled={pending}
                onPress={() => setForkFrom(member.name)}
              />
            ))}
          </View>
        </View>
        <View className="gap-1.5">
          <Text className="text-xs font-t3-medium text-foreground-muted">
            <T>Worker budget caps (optional)</T>
          </Text>
          <View className="flex-row gap-2">
            <View className="flex-1">
              <TextInput
                keyboardType="number-pad"
                value={budgetTokensRaw}
                editable={!pending}
                placeholder={gt`Max tokens`}
                accessibilityLabel={gt`Worker max tokens`}
                onChangeText={setBudgetTokensRaw}
              />
            </View>
            <View className="flex-1">
              <TextInput
                keyboardType="number-pad"
                value={budgetTurnsRaw}
                editable={!pending}
                placeholder={gt`Max turns`}
                accessibilityLabel={gt`Worker max turns`}
                onChangeText={setBudgetTurnsRaw}
              />
            </View>
          </View>
        </View>
        <View className="flex-row items-center justify-end gap-2 pt-2">
          <Button
            tone="secondary"
            size="compact"
            label={gt`Cancel`}
            disabled={pending}
            onPress={props.onCancel}
          />
          <Button
            tone="primary"
            size="compact"
            label={
              pending
                ? mode === "recruit"
                  ? gt`Recruiting…`
                  : gt`Adding…`
                : mode === "recruit"
                  ? gt`Recruit bot`
                  : gt`Add worker`
            }
            loading={pending}
            disabled={!canSubmit}
            onPress={() => void handleSubmit()}
          />
        </View>
      </ScrollView>
    </KeyboardSheetBody>
  );
}
