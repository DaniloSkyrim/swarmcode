// Fork: interactive mobile swarm screen (Board, Members, Overview, and Add Worker).
import { useAtomValue } from "@effect/atom-react";
import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import type {
  AgySwarmBoostRoundStatus,
  AgySwarmGateStatus,
  AgySwarmIntegrityMode,
  AgySwarmMember,
  AgySwarmMemberState,
  AgySwarmMilestoneStatus,
  AgySwarmPost,
  AgySwarmSnapshot,
  EnvironmentId,
  ThreadId,
} from "@t3tools/contracts";
import { StackActions, useNavigation, type StaticScreenProps } from "@react-navigation/native";
import * as Haptics from "expo-haptics";
import { msg, T, useGT, useMessages, Var } from "gt-react-native";
import { useRef, useState } from "react";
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
import { agySwarmEnvironment, useAgySwarm } from "../../state/agySwarm";
import { useAtomCommand } from "../../state/use-atom-command";
import { useOpenThreadInspector } from "./thread-inspector-navigation";
import { SwarmBeeAvatar } from "./SwarmBeeAvatar";
import { SwarmcodeBeeIcon } from "./SwarmcodeBeeIcon";

type SwarmTarget = { readonly environmentId: EnvironmentId; readonly threadId: ThreadId };
type SwarmTab = "overview" | "board" | "members";
const MOBILE_VISIBLE_WORKERS = 5;

const VALID_MEMBER_NAME = /^[a-z0-9][a-z0-9_-]{0,39}$/u;
const LEADING_MENTION = /^\s*@(#?[a-z][a-z0-9_-]*)[\s,:]*/u;

const MEMBER_STATE_LABELS = {
  working: msg("Working", { $context: "swarm member state" }),
  waiting: msg("Waiting", { $context: "swarm member state" }),
  "needs-input": msg("Needs input", { $context: "swarm member state" }),
  stopped: msg("Stopped", { $context: "swarm member state" }),
  killed: msg("Retired", { $context: "swarm member state" }),
} as const satisfies Record<AgySwarmMemberState, string>;

const INTEGRITY_LABELS = {
  development: msg("Development", { $context: "teamwork integrity mode" }),
  demo: msg("Demo", { $context: "teamwork integrity mode" }),
  benchmark: msg("Benchmark", { $context: "teamwork integrity mode" }),
} as const satisfies Record<AgySwarmIntegrityMode, string>;

const MILESTONE_LABELS = {
  pending: msg("Pending", { $context: "teamwork milestone status" }),
  in_progress: msg("In progress", { $context: "teamwork milestone status" }),
  verifying: msg("Verifying", { $context: "teamwork milestone status" }),
  passed: msg("Passed", { $context: "teamwork milestone status" }),
  blocked: msg("Blocked", { $context: "teamwork milestone status" }),
} as const satisfies Record<AgySwarmMilestoneStatus, string>;

const GATE_LABELS = {
  pending: msg("pending", { $context: "milestone review gate status" }),
  running: msg("running", { $context: "milestone review gate status" }),
  passed: msg("passed", { $context: "milestone review gate status" }),
  failed: msg("failed", { $context: "milestone review gate status" }),
} as const satisfies Record<AgySwarmGateStatus, string>;

const ROUND_LABELS = {
  running: msg("Running", { $context: "boost round status" }),
  fixed: msg("Fixed", { $context: "boost round status" }),
  clean: msg("Clean", { $context: "boost round status" }),
  blocked: msg("Blocked", { $context: "boost round status" }),
} as const satisfies Record<AgySwarmBoostRoundStatus, string>;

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

function mobileMemberSnippet(member: AgySwarmMember, posts: ReadonlyArray<AgySwarmPost>): string {
  if ((member.state === "working" || member.state === "stopped") && member.activity) {
    return member.activity.replace(/\s+/gu, " ").trim();
  }
  if (member.lastPostSeq === null) return "";
  const last = posts.findLast((post) => post.seq === member.lastPostSeq);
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

export function ThreadSwarmSheet({ route }: StaticScreenProps<SwarmTarget>) {
  const target = route.params;
  const navigation = useNavigation();
  const openInspector = useOpenThreadInspector();
  const gt = useGT();
  const resolve = useMessages();
  const { swarm, loaded, error } = useAgySwarm(target.environmentId, target.threadId);
  const [selectedTab, setSelectedTab] = useState<SwarmTab>("overview");
  const [addingWorker, setAddingWorker] = useState(false);

  const canPost = useAtomValue(agySwarmEnvironment.post.permissionAtom(target.environmentId));
  const canRetry = useAtomValue(agySwarmEnvironment.retry.permissionAtom(target.environmentId));
  const canKill = useAtomValue(agySwarmEnvironment.kill.permissionAtom(target.environmentId));
  const canAdd = useAtomValue(agySwarmEnvironment.add.permissionAtom(target.environmentId));

  const openMemberThread = (member: AgySwarmMember) => {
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
  };

  const title = swarm?.title.trim() ? swarm.title : gt("Swarm");

  if (addingWorker && swarm !== null) {
    return (
      <View collapsable={false} className="flex-1 bg-sheet">
        <AppBar title={gt("Add worker")} subtitle={title} onBack={() => setAddingWorker(false)} />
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

  const overviewProgress = (() => {
    const milestones = swarm?.plan?.milestones ?? [];
    if (milestones.length > 0) {
      const passed = milestones.filter((milestone) => milestone.status === "passed").length;
      return ` (${passed}/${milestones.length})`;
    }
    const rounds = swarm?.plan?.rounds ?? [];
    if (rounds.length > 0) return ` (${rounds.length})`;
    return "";
  })();

  const tabOptions: Array<{ readonly value: SwarmTab; readonly label: string }> = [
    {
      value: "overview",
      label: `${gt("Overview")}${overviewProgress}`,
    },
    {
      value: "board",
      label: swarm ? `${gt("Board")} (${swarm.head})` : gt("Board"),
    },
    {
      value: "members",
      label: swarm
        ? `${gt("Members")} (${swarm.members.filter((m) => m.state !== "killed").length})`
        : gt("Members"),
    },
  ];
  const activeTab: SwarmTab = tabOptions.some((option) => option.value === selectedTab)
    ? selectedTab
    : "overview";

  return (
    <View collapsable={false} className="flex-1 bg-sheet">
      <AppBar
        title={gt("Swarm")}
        onBack={() => navigation.goBack()}
        actions={
          swarm !== null && canAdd
            ? [
                {
                  icon: "person.badge.plus",
                  accessibilityLabel: gt("Add worker"),
                  onPress: () => setAddingWorker(true),
                },
              ]
            : undefined
        }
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
            <SwarmHeader swarm={swarm} title={title} />
            <View className="px-5 pb-2">
              <SegmentedControl
                options={tabOptions}
                selected={activeTab}
                onSelect={setSelectedTab}
                role="tab"
                size="compact"
              />
            </View>
            {activeTab === "board" ? (
              <MobileSwarmBoard key={swarm.id} target={target} swarm={swarm} canPost={canPost} />
            ) : activeTab === "members" ? (
              <MobileSwarmMembers
                key={swarm.id}
                target={target}
                swarm={swarm}
                canRetry={canRetry}
                canKill={canKill}
                resolveStateLabel={(state) => resolve(MEMBER_STATE_LABELS[state])}
                onOpenMember={openMemberThread}
              />
            ) : (
              <MobileSwarmOverview
                swarm={swarm}
                currentThreadId={target.threadId}
                resolveStateLabel={(state) => resolve(MEMBER_STATE_LABELS[state])}
                onOpenMember={openMemberThread}
                onOpenBoard={() => setSelectedTab("board")}
              />
            )}
          </View>
        )}
      </ScreenContent>
    </View>
  );
}

/** Mirrors the web SwarmPanel header: bee, title, kind, Live or Done, metrics, needs-input count. */
function SwarmHeader(props: { readonly swarm: AgySwarmSnapshot; readonly title: string }) {
  const gt = useGT();
  const { swarm } = props;
  const needsInput = swarm.members.filter((member) => member.state === "needs-input").length;
  const metrics = swarm.metrics;
  const kindLabel =
    swarm.kind === "boost" ? gt("Boost") : swarm.kind === "teamwork" ? gt("Teamwork") : null;
  return (
    <View className="flex-row items-center gap-2.5 px-5 pb-3 pt-1">
      <View className="size-9 items-center justify-center rounded-lg border border-border bg-warning">
        <SwarmcodeBeeIcon size={22} />
      </View>
      <View className="min-w-0 flex-1 gap-0.5">
        <View className="flex-row items-center gap-1.5">
          <Text numberOfLines={1} className="shrink text-base font-t3-bold text-foreground">
            {props.title}
          </Text>
          {kindLabel ? (
            <View className="rounded-md bg-subtle px-1.5 py-0.5">
              <Text className="text-[11px] font-t3-medium text-foreground-muted">{kindLabel}</Text>
            </View>
          ) : null}
        </View>
        <View className="flex-row flex-wrap items-center gap-x-2.5 gap-y-0.5">
          {swarm.doneAt !== null ? (
            <View className="flex-row items-center gap-1">
              <SymbolView name="checkmark" size={11} tintColorClassName="accent-foreground-muted" />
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
          {metrics && (metrics.turns > 0 || metrics.totalTokens > 0) ? (
            <Text className="font-mono text-xs tabular-nums text-foreground-muted">
              {metrics.totalTokens > 0
                ? `${metrics.turns}t · ${formatTokens(metrics.totalTokens)}`
                : `${metrics.turns}t`}
            </Text>
          ) : null}
          {needsInput > 0 ? (
            <View className="flex-row items-center gap-1 rounded-md bg-warning px-1.5 py-0.5">
              <View className="size-1.5 rounded-full bg-warning-foreground" />
              <Text className="text-[11px] font-t3-medium text-warning-foreground">
                {gt("{count, plural, one {{count} needs input} other {{count} need input}}", {
                  count: needsInput,
                })}
              </Text>
            </View>
          ) : null}
        </View>
      </View>
    </View>
  );
}

function MobileSwarmBoard(props: {
  readonly target: SwarmTarget;
  readonly swarm: AgySwarmSnapshot;
  readonly canPost: boolean;
}) {
  const gt = useGT();
  const resolve = useMessages();
  const [draft, setDraft] = useState("");
  const [sending, setSending] = useState(false);
  const [history, setHistory] = useState<{
    swarmId: string;
    posts: ReadonlyArray<AgySwarmPost>;
    hasMore: boolean;
    loading: boolean;
  }>({ swarmId: props.swarm.id, posts: [], hasMore: true, loading: false });

  const postToBoard = useAtomCommand(agySwarmEnvironment.post, {
    label: "post to swarm board",
    reportFailure: false,
  });
  const loadOlderCommand = useAtomCommand(agySwarmEnvironment.loadPosts, {
    label: "load earlier swarm posts",
    reportFailure: false,
  });

  const olderPosts = history.swarmId === props.swarm.id ? history.posts : [];
  const historyHasMore = history.swarmId === props.swarm.id ? history.hasMore : true;
  const loadingOlder = history.swarmId === props.swarm.id && history.loading;
  const allPosts = mergePosts(olderPosts, props.swarm.posts);
  const earliestSeq = allPosts[0]?.seq ?? props.swarm.oldestIncludedSeq ?? 0;
  const totalPostCount = props.swarm.totalPostCount ?? props.swarm.posts.length;
  const remainingCount = Math.max(0, totalPostCount - allPosts.length);
  const canLoadEarlier = historyHasMore && earliestSeq > 1 && remainingCount > 0;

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

  const handleLoadEarlier = async () => {
    if (!canLoadEarlier || loadingOlder) return;
    const swarmId = props.swarm.id;
    setHistory((current) => ({
      swarmId,
      posts: current.swarmId === swarmId ? current.posts : [],
      hasMore: current.swarmId === swarmId ? current.hasMore : true,
      loading: true,
    }));
    const result = await loadOlderCommand({
      environmentId: props.target.environmentId,
      input: {
        threadId: props.target.threadId,
        beforeSeq: earliestSeq,
        limit: 100,
      },
    });
    if (result._tag === "Failure") {
      setHistory((current) =>
        current.swarmId === swarmId ? { ...current, loading: false } : current,
      );
      if (isAtomCommandInterrupted(result)) return;
      Dialog.alert(
        gt("Couldn't load earlier posts"),
        thrownErrorMessage(squashAtomCommandFailure(result), resolve) ?? gt("Try again."),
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
  };

  const handleSend = async () => {
    const trimmed = draft.trim();
    if (!trimmed || sending) return;
    setSending(true);
    const result = await postToBoard({
      environmentId: props.target.environmentId,
      input: {
        threadId: props.target.threadId,
        text: trimmed,
      },
    });
    setSending(false);
    if (result._tag === "Failure") {
      if (isAtomCommandInterrupted(result)) return;
      Dialog.alert(
        gt("Couldn't post to board"),
        thrownErrorMessage(squashAtomCommandFailure(result), resolve) ?? gt("Try again."),
      );
      return;
    }
    void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
    setDraft("");
    if (result.value.note) {
      Dialog.alert(gt("Posted #{seq}", { seq: result.value.seq }), result.value.note);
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
          placeholder={gt("Message the board…")}
          accessibilityLabel={gt("Message the board")}
          onChangeText={setDraft}
          className="max-h-28 min-h-10 flex-1 py-2"
        />
        <IconButton
          icon="arrow.up"
          accessibilityLabel={gt("Send board message")}
          disabled={sending || draft.trim().length === 0}
          onPress={() => void handleSend()}
        />
      </View>
    </View>
  ) : undefined;

  return (
    <KeyboardSheetBody toolbar={toolbar}>
      <ScrollView
        nestedScrollEnabled
        keyboardShouldPersistTaps="handled"
        className="flex-1"
        contentContainerClassName="gap-2.5 pb-4"
      >
        {canLoadEarlier ? (
          <View className="items-center pb-1">
            <Button
              size="compact"
              tone="text"
              loading={loadingOlder}
              label={
                loadingOlder
                  ? gt("Loading earlier posts…")
                  : gt("Load earlier posts ({count})", { count: remainingCount })
              }
              onPress={() => void handleLoadEarlier()}
            />
          </View>
        ) : null}
        {allPosts.length === 0 ? (
          <Text className="pt-8 text-center text-sm text-foreground-muted">
            <T>No posts yet. Posts appear here as members coordinate.</T>
          </Text>
        ) : (
          allPosts.map((post) => {
            const body = stripLeadingMentions(post);
            const isNotice = post.kind === "system" || post.kind === "stall";
            const sender = props.swarm.members.find((member) => member.name === post.from);
            if (isNotice) {
              return (
                <View
                  key={post.seq}
                  className="flex-row items-start gap-2 rounded-xl bg-subtle/60 px-3 py-2"
                >
                  <SymbolView
                    name={post.kind === "stall" ? "exclamationmark.triangle" : "info.circle"}
                    size={14}
                    tintColorClassName={
                      post.kind === "stall"
                        ? "accent-warning-foreground"
                        : "accent-foreground-muted"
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
              <View
                key={post.seq}
                className="flex-row items-start gap-2.5 rounded-2xl bg-subtle px-3 py-2.5"
              >
                {sender ? (
                  <SwarmBeeAvatar members={props.swarm.members} member={sender} size={32} />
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
                      {post.from === "user" ? gt("You") : `@${post.from}`}
                    </Text>
                    {post.mentions.length > 0 ? (
                      <Text
                        numberOfLines={1}
                        className="min-w-0 flex-1 text-xs text-foreground-muted"
                      >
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
                </View>
              </View>
            );
          })
        )}
      </ScrollView>
    </KeyboardSheetBody>
  );
}

function MobileSwarmMembers(props: {
  readonly target: SwarmTarget;
  readonly swarm: AgySwarmSnapshot;
  readonly canRetry: boolean;
  readonly canKill: boolean;
  readonly resolveStateLabel: (state: AgySwarmMemberState) => string;
  readonly onOpenMember: (member: AgySwarmMember) => void;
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

  const live = props.swarm.members.filter((member) => member.state !== "killed");
  const retired = props.swarm.members.filter((member) => member.state === "killed");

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

  const handleRetry = async (member: AgySwarmMember) => {
    if (!acquireBusy(member.name)) return;
    const result = await retryMember({
      environmentId: props.target.environmentId,
      input: { threadId: props.target.threadId, name: member.name },
    });
    releaseBusy(member.name);
    if (result._tag === "Failure") {
      if (isAtomCommandInterrupted(result)) return;
      Dialog.alert(
        gt("Couldn't wake @{member}", { member: member.name }),
        thrownErrorMessage(squashAtomCommandFailure(result), resolve) ?? gt("Try again."),
      );
      return;
    }
    void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
  };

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
          title: gt("Discard uncommitted changes for @{member}?", { member: member.name }),
          message: message ?? gt("This worktree has uncommitted changes."),
          confirmText: gt("Force retire"),
          destructive: true,
          onConfirm: () => void executeKill(member, true),
        });
        return;
      }
      Dialog.alert(
        gt("Couldn't retire @{member}", { member: member.name }),
        message ?? gt("Try again."),
      );
      return;
    }
    void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
  };

  const confirmKill = (member: AgySwarmMember) => {
    if (busyNamesRef.current.has(member.name)) return;
    Dialog.confirm({
      title: gt("Retire @{member}?", { member: member.name }),
      message:
        member.workspace === "worktree"
          ? gt("This stops the worker permanently and removes its isolated worktree if clean.")
          : gt("This stops the worker permanently. Its conversation history stays readable."),
      confirmText: gt("Retire"),
      destructive: true,
      onConfirm: () => void executeKill(member, false),
    });
  };

  const renderMember = (member: AgySwarmMember) => {
    const isLive = member.state !== "killed";
    const isCurrent = member.threadId === props.target.threadId;
    const showRetry =
      isLive && props.canRetry && (member.state === "stopped" || member.state === "waiting");
    const showKill = isLive && props.canKill && member.role !== "coordinator";
    const branchLabel = member.branch ?? (member.workspace === "worktree" ? gt("worktree") : null);
    const owns = member.owns ?? [];
    const metrics = member.metrics;
    const hasMetrics = metrics !== undefined && (metrics.turns > 0 || metrics.totalTokens > 0);

    return (
      <View
        key={member.name}
        className={cn(
          "flex-row items-center gap-2 border-b border-border py-3",
          !isLive && "opacity-65",
        )}
      >
        <Pressable
          disabled={isCurrent}
          accessibilityRole={isCurrent ? undefined : "link"}
          onPress={() => props.onOpenMember(member)}
          className="min-w-0 flex-1 flex-row items-center gap-3 active:opacity-70"
        >
          <SwarmBeeAvatar members={props.swarm.members} member={member} size={40} />
          <View className="min-w-0 flex-1 gap-1">
            <View className="flex-row flex-wrap items-center gap-1.5">
              <Text numberOfLines={1} className="shrink text-sm font-t3-bold text-foreground">
                @{member.name}
              </Text>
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
                {props.resolveStateLabel(member.state)}
              </Text>
              {isCurrent ? (
                <Text className="shrink-0 text-xs text-foreground-muted">
                  · <T>This thread</T>
                </Text>
              ) : null}
            </View>
            {member.model || member.activity ? (
              <Text numberOfLines={1} className="text-xs text-foreground-muted">
                {[member.model, member.activity].filter(Boolean).join(" · ")}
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
                        : gt("{first} +{rest}", { first: owns[0]!, rest: owns.length - 1 })}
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
            accessibilityLabel={gt("Wake @{member}", { member: member.name })}
            disabled={busyNames.has(member.name)}
            onPress={() => void handleRetry(member)}
          />
        ) : null}
        {showKill ? (
          <IconButton
            icon="trash"
            accessibilityLabel={gt("Retire @{member}", { member: member.name })}
            disabled={busyNames.has(member.name)}
            onPress={() => confirmKill(member)}
          />
        ) : null}
        {!isCurrent ? (
          <SymbolView name="chevron.right" size={12} tintColorClassName="accent-foreground-muted" />
        ) : null}
      </View>
    );
  };

  return (
    <ScrollView
      nestedScrollEnabled
      className="flex-1"
      contentInsetAdjustmentBehavior="automatic"
      contentContainerClassName="px-5 pt-2"
      contentContainerStyle={{ paddingBottom: Math.max(insets.bottom, 16) + 8 }}
    >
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
  readonly swarm: AgySwarmSnapshot;
  readonly currentThreadId: ThreadId;
  readonly resolveStateLabel: (state: AgySwarmMemberState) => string;
  readonly onOpenMember: (member: AgySwarmMember) => void;
  readonly onOpenBoard: () => void;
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
  const coordinator = props.swarm.members.find((member) => member.role === "coordinator");
  const workers = mobileOverviewWorkers(props.swarm.members);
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

  const workingCount = props.swarm.members.filter((member) => member.state === "working").length;
  const liveCount = props.swarm.members.filter((member) => member.state !== "killed").length;

  const coordinatorSnippet = coordinator
    ? mobileMemberSnippet(coordinator, props.swarm.posts) ||
      (coordinator.state === "working"
        ? gt("Planning and delegating tasks")
        : gt("Waiting for worker updates"))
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
    ? mobileMemberSnippet(selectedWorker, props.swarm.posts)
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

      <View className="gap-2.5">
        <View className="flex-row items-center justify-between px-1">
          <Text className="text-xs font-t3-medium text-foreground-muted">
            <T>The team</T>
          </Text>
          <Text className="font-mono text-xs tabular-nums text-foreground-muted">
            {workingCount > 0 ? gt("{count} working", { count: workingCount }) : liveCount}
          </Text>
        </View>

        {coordinator ? (
          <Pressable
            disabled={isCurrentCoordinator}
            accessibilityRole={isCurrentCoordinator ? undefined : "button"}
            onPress={() => props.onOpenMember(coordinator)}
            className="flex-row items-center gap-3 rounded-2xl border border-border bg-subtle/70 p-3 active:opacity-80"
          >
            <SwarmBeeAvatar members={props.swarm.members} member={coordinator} size={56} />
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
                    {props.resolveStateLabel(coordinator.state)}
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
                    <SwarmBeeAvatar members={props.swarm.members} member={worker} size={48} />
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
                accessibilityLabel={gt(
                  "{count, plural, one {Show {count} more worker} other {Show {count} more workers}}",
                  { count: hiddenCount },
                )}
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
                accessibilityLabel={gt("Show fewer workers")}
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
                  {props.resolveStateLabel(selectedWorker.state)}
                </Text>
              </View>
              <IconButton
                icon="xmark"
                accessibilityLabel={gt("Show all workers")}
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
                  label={gt("Open thread")}
                  icon="arrow.up.right"
                  tone="secondary"
                  size="compact"
                  onPress={() => props.onOpenMember(selectedWorker)}
                />
              ) : null}
              <Button
                label={gt("View on board")}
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

function AddWorkerForm(props: {
  readonly target: SwarmTarget;
  readonly swarm: AgySwarmSnapshot;
  readonly onDone: () => void;
  readonly onCancel: () => void;
}) {
  const gt = useGT();
  const resolve = useMessages();
  const [name, setName] = useState("");
  const [brief, setBrief] = useState("");
  const [workspace, setWorkspace] = useState<"inherit" | "worktree">("inherit");
  const [readOnly, setReadOnly] = useState(false);
  const [manager, setManager] = useState(false);
  const [model, setModel] = useState("");
  const [ownsRaw, setOwnsRaw] = useState("");
  const [pending, setPending] = useState(false);

  const addWorker = useAtomCommand(agySwarmEnvironment.add, {
    label: "add swarm worker",
    reportFailure: false,
  });

  const normalizedName = name.trim().toLowerCase();
  const nameInvalid = normalizedName.length > 0 && !VALID_MEMBER_NAME.test(normalizedName);
  const nameTaken =
    normalizedName.length > 0 &&
    props.swarm.members.some((member) => member.name === normalizedName);
  const canSubmit =
    !pending && normalizedName.length > 0 && !nameInvalid && !nameTaken && brief.trim().length > 0;

  const handleSubmit = async () => {
    if (!canSubmit) return;
    setPending(true);
    const owns = parseOwnedPaths(ownsRaw);
    const trimmedModel = model.trim();
    const result = await addWorker({
      environmentId: props.target.environmentId,
      input: {
        threadId: props.target.threadId,
        name: normalizedName,
        brief: brief.trim(),
        workspace: readOnly ? "inherit" : workspace,
        ...(readOnly ? { readOnly: true } : {}),
        ...(manager ? { manager: true } : {}),
        ...(trimmedModel ? { model: trimmedModel } : {}),
        ...(owns.length > 0 ? { owns } : {}),
      },
    });
    setPending(false);
    if (result._tag === "Failure") {
      if (isAtomCommandInterrupted(result)) return;
      Dialog.alert(
        gt("Couldn't add worker"),
        thrownErrorMessage(squashAtomCommandFailure(result), resolve) ?? gt("Try again."),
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
        <View className="gap-1.5">
          <Text className="text-xs font-t3-medium text-foreground-muted">
            <T>Name</T>
          </Text>
          <TextInput
            autoCapitalize="none"
            autoCorrect={false}
            value={name}
            editable={!pending}
            placeholder={gt("e.g. reviewer, api-fix")}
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
            placeholder={gt("What this worker owns and what done looks like")}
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
              { value: "inherit", label: gt("Shared") },
              { value: "worktree", label: gt("Isolated worktree") },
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
              label={gt("Read-only")}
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
              label={gt("Delegated manager")}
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
            placeholder={gt("Inherit coordinator")}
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
            placeholder={gt("src/api/, tests/")}
            onChangeText={setOwnsRaw}
          />
        </View>
        <View className="flex-row items-center justify-end gap-2 pt-2">
          <Button
            tone="secondary"
            size="compact"
            label={gt("Cancel")}
            disabled={pending}
            onPress={props.onCancel}
          />
          <Button
            tone="primary"
            size="compact"
            label={pending ? gt("Adding…") : gt("Add worker")}
            loading={pending}
            disabled={!canSubmit}
            onPress={() => void handleSubmit()}
          />
        </View>
      </ScrollView>
    </KeyboardSheetBody>
  );
}
