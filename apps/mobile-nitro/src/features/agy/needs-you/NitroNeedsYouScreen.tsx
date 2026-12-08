import type {
  AgyNeedsYouQuickAction,
  AgyNeedsYouQuickActionType,
  BotId,
  EnvironmentId,
  PreviewTabId,
  ThreadId,
} from "@t3tools/contracts";
import { msg } from "gt-i18n";
import { useState } from "react";
import { useRoute } from "nitro-ui-navigation";
import { Text, View } from "nitro-ui-renderer";

import { useMessages } from "../../../i18n/messages.ts";
import { extractAgyCommandError, useAgyBotEnvironments } from "../../../state/agyBots.ts";
import {
  AGY_NEEDS_YOU_FILTER_TABS,
  countForNeedsYouTab,
  filterNeedsYouByTab,
  summarizeNeedsYouTabCounts,
  useAgyNeedsYouAcross,
  useAgyNeedsYouPermissions,
  useDismissNeedsYou,
  useReopenNeedsYou,
  useResolveNeedsYou,
  useSnoozeNeedsYou,
  useUnsnoozeNeedsYou,
  type AgyNeedsYouFilterTab,
  type ScopedNeedsYouItem,
} from "../../../state/agyNeedsYou.ts";
import { Button } from "../../../ui/Button.tsx";
import { NavigationBar } from "../../../ui/NavigationBar.tsx";
import { OpenLink } from "../../../ui/OpenLink.tsx";
import { ScrollPage } from "../../../ui/ScrollPage.tsx";
import { useTheme } from "../../../ui/theme.ts";
import { alert, chooseOption, prompt } from "../../../ui/uikit.ts";
import { BrowserPreviewScreen } from "../../browser/BrowserPreviewScreen.tsx";
import { PreviewStream } from "../../browser/PreviewStream.tsx";
import { formatRelativeTimestamp } from "../bots/bots.logic.ts";
import {
  ActionChip,
  EmptyCard,
  HorizontalChipStrip,
  InlineBanner,
  InlineField,
  SectionCard,
  StatusPill,
} from "../bots/NitroBotsUi.tsx";
import {
  AUTH_HANDOFF_REASON_LABELS,
  buildNeedsYouResolveInput,
  canReopenItem,
  canSnoozeOrDismissItem,
  canUnsnoozeItem,
  formatExpiryCountdown,
  NEEDS_YOU_KIND_LABELS,
  NEEDS_YOU_PRIORITY_LABELS,
  NEEDS_YOU_SOURCE_LABELS,
  NEEDS_YOU_STATUS_LABELS,
  NEEDS_YOU_TAB_LABELS,
  needsYouKindTone,
  needsYouPriorityTone,
  resolveAuthHandoffBrowserTarget,
  resolveFallbackQuickActions,
  SNOOZE_PRESETS,
} from "./needsYou.logic.ts";

export interface NitroNeedsYouScreenProps {
  readonly environmentId?: EnvironmentId;
  readonly initialTab?: AgyNeedsYouFilterTab;
  readonly onOpenThread?: (params: {
    readonly environmentId: EnvironmentId;
    readonly threadId: ThreadId;
    readonly title: string;
    readonly subtitle: string;
  }) => void;
  readonly onOpenBotDetail?: (params: {
    readonly environmentId: EnvironmentId;
    readonly botId: BotId;
  }) => void;
  readonly onOpenSwarm?: (params: {
    readonly environmentId: EnvironmentId;
    readonly threadId: ThreadId;
  }) => void;
  readonly onOpenConsolidationReview?: (params: {
    readonly environmentId: EnvironmentId;
    readonly threadId: ThreadId;
    readonly proposalId?: string;
    readonly needsYouItemId?: string;
  }) => void;
  readonly onOpenBrowserPreview?: (params: {
    readonly environmentId: EnvironmentId;
    readonly threadId: ThreadId | null;
    readonly previewTabId: string;
    readonly initialUrl?: string;
  }) => void;
}

type NeedsYouRouteParams = {
  readonly environmentId?: EnvironmentId;
  readonly initialTab?: AgyNeedsYouFilterTab;
};

interface FullscreenTakeoverState {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId | null;
  readonly previewTabId: string;
  readonly initialUrl?: string;
}

function NeedsYouItemCard(props: {
  readonly item: ScopedNeedsYouItem;
  readonly environmentLabel: string;
  readonly onOpenThread?: NitroNeedsYouScreenProps["onOpenThread"];
  readonly onOpenBotDetail?: NitroNeedsYouScreenProps["onOpenBotDetail"];
  readonly onOpenSwarm?: NitroNeedsYouScreenProps["onOpenSwarm"];
  readonly onOpenConsolidationReview?: NitroNeedsYouScreenProps["onOpenConsolidationReview"];
  readonly onOpenFullscreenTakeover: (target: FullscreenTakeoverState) => void;
}) {
  const m = useMessages();
  const theme = useTheme();
  const { item } = props;
  const perms = useAgyNeedsYouPermissions(item.environmentId);
  const resolveCmd = useResolveNeedsYou(item.environmentId);
  const snoozeCmd = useSnoozeNeedsYou(item.environmentId);
  const unsnoozeCmd = useUnsnoozeNeedsYou(item.environmentId);
  const dismissCmd = useDismissNeedsYou(item.environmentId);
  const reopenCmd = useReopenNeedsYou(item.environmentId);

  const [busy, setBusy] = useState(false);
  const [answerText, setAnswerText] = useState("");
  const [handoffNote, setHandoffNote] = useState("");
  const [overridePreviewTabId, setOverridePreviewTabId] = useState<PreviewTabId | null>(null);
  const [inlinePreviewOpen, setInlinePreviewOpen] = useState(false);

  const authTarget = resolveAuthHandoffBrowserTarget({
    environmentId: item.environmentId,
    item,
    overridePreviewTabId,
  });
  const expiryText = formatExpiryCountdown(item.expiresAt);
  const isOpen = canSnoozeOrDismissItem(item.status);

  const runAction = async (
    actionType: AgyNeedsYouQuickActionType,
    extra?: {
      readonly answerText?: string;
      readonly selectedOptionId?: string;
      readonly instruction?: string;
      readonly handoffNote?: string;
      readonly payload?: Readonly<Record<string, unknown>>;
    },
  ) => {
    if (busy || !resolveCmd.allowed) return;
    setBusy(true);
    const result = await resolveCmd.run(buildNeedsYouResolveInput(item, actionType, extra));
    setBusy(false);
    if (result._tag === "Success") {
      if (result.value.previewTabId) {
        setOverridePreviewTabId(result.value.previewTabId);
      }
      if (actionType === "answer") setAnswerText("");
      if (actionType === "resume_after_auth" || actionType === "cancel_handoff") {
        setInlinePreviewOpen(false);
        setHandoffNote("");
      }
      return result.value;
    }
    const err = extractAgyCommandError(result);
    if (err !== null) alert(m(msg("Action failed")), err);
    return null;
  };

  const handleQuickActionPress = async (action: AgyNeedsYouQuickAction) => {
    if (action.actionType === "redirect") {
      const instruction = await prompt({
        title: m(msg("Redirect instruction")),
        initialValue: "",
        confirmText: m(msg("Send redirect")),
      });
      if (instruction === undefined || instruction.trim().length === 0) return;
      await runAction("redirect", { instruction: instruction.trim(), payload: action.payload });
      return;
    }
    if (action.actionType === "dismiss") {
      await handleDismiss();
      return;
    }
    await runAction(action.actionType, { payload: action.payload });
  };

  const handleStartBrowserTakeover = async (fullscreen: boolean) => {
    if (busy || !perms.canResolve || !perms.canOperatePreview) return;
    const result = await runAction("open_browser_takeover");
    if (!result) return;
    const tabId = result.previewTabId ?? authTarget.previewTabId;
    if (tabId === null) {
      alert(
        m(msg("Browser tab unavailable")),
        m(msg("The server did not attach a live browser tab for this handoff.")),
      );
      return;
    }
    const resolvedThreadId = result.item.threadId ?? authTarget.threadId;
    if (fullscreen) {
      props.onOpenFullscreenTakeover({
        environmentId: item.environmentId,
        threadId: resolvedThreadId,
        previewTabId: tabId,
        ...(authTarget.safeExternalUrl ? { initialUrl: authTarget.safeExternalUrl } : {}),
      });
    } else {
      setInlinePreviewOpen(true);
    }
  };

  const handleSnooze = async () => {
    if (busy || !snoozeCmd.allowed) return;
    const chosen = await chooseOption(
      m(msg("Snooze until...")),
      SNOOZE_PRESETS.map((preset) => ({ title: m(preset.label), selected: false })),
    );
    if (chosen < 0 || chosen >= SNOOZE_PRESETS.length) return;
    setBusy(true);
    const result = await snoozeCmd.run({
      itemId: item.id,
      durationMinutes: SNOOZE_PRESETS[chosen]!.minutes,
    });
    setBusy(false);
    const err = extractAgyCommandError(result);
    if (err !== null) alert(m(msg("Could not snooze item")), err);
  };

  const handleUnsnooze = async () => {
    if (busy || !unsnoozeCmd.allowed) return;
    setBusy(true);
    const result = await unsnoozeCmd.run({ itemId: item.id });
    setBusy(false);
    const err = extractAgyCommandError(result);
    if (err !== null) alert(m(msg("Could not unsnooze item")), err);
  };

  const handleDismiss = async () => {
    if (busy || !dismissCmd.allowed) return;
    setBusy(true);
    const result = await dismissCmd.run({ itemId: item.id });
    setBusy(false);
    const err = extractAgyCommandError(result);
    if (err !== null) alert(m(msg("Could not dismiss item")), err);
  };

  const handleReopen = async () => {
    if (busy || !reopenCmd.allowed) return;
    setBusy(true);
    const result = await reopenCmd.run({ itemId: item.id });
    setBusy(false);
    const err = extractAgyCommandError(result);
    if (err !== null) alert(m(msg("Could not reopen item")), err);
  };

  const quickActions = resolveFallbackQuickActions(item, {
    approve: m(msg("Approve")),
    approveSession: m(msg("Approve session")),
    deny: m(msg("Deny")),
    retry: m(msg("Retry")),
    switchFallback: m(msg("Switch fallback")),
    extendBudget: m(msg("Extend budget")),
    redirect: m(msg("Redirect")),
    landWorktree: m(msg("Land worktree")),
    applyLearnings: m(msg("Apply learnings")),
  });

  return (
    <SectionCard
      title={item.title}
      subtitle={`${props.environmentLabel} · ${m(NEEDS_YOU_SOURCE_LABELS[item.source])} · ${formatRelativeTimestamp(item.updatedAt)}`}
    >
      <View layout={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
        <StatusPill
          label={m(NEEDS_YOU_KIND_LABELS[item.kind])}
          tone={needsYouKindTone(item.kind)}
        />
        <StatusPill
          label={m(NEEDS_YOU_PRIORITY_LABELS[item.priority])}
          tone={needsYouPriorityTone(item.priority)}
        />
        {item.status !== "open" ? (
          <StatusPill label={m(NEEDS_YOU_STATUS_LABELS[item.status])} />
        ) : null}
        {expiryText !== null && isOpen ? (
          <StatusPill
            label={m(msg`Expires in ${{ time: expiryText }}`)}
            icon="clock"
            tone="warning"
          />
        ) : null}
      </View>

      <Text fontSize={14} color={theme.foreground} numberOfLines={0}>
        {item.summary}
      </Text>

      {item.detail ? (
        <Text fontSize={13} color={theme.secondary} numberOfLines={5}>
          {item.detail}
        </Text>
      ) : null}

      {/* Question inline response */}
      {isOpen && item.kind === "question" ? (
        <View layout={{ gap: 8 }}>
          {item.questionOptions.length > 0 ? (
            <View layout={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
              {item.questionOptions.map((option) => (
                <ActionChip
                  key={option.id}
                  label={option.label}
                  tone="primary"
                  disabled={busy || !perms.canResolve}
                  onPress={() => void runAction("answer", { selectedOptionId: option.id })}
                />
              ))}
            </View>
          ) : null}
          <InlineField
            label={m(msg("Answer"))}
            defaultValue={answerText}
            placeholder={m(msg("Type your response..."))}
            onChange={setAnswerText}
          />
          <Button
            label={busy ? m(msg("Sending...")) : m(msg("Submit answer"))}
            tone="primary"
            compact
            disabled={busy || !perms.canResolve || answerText.trim().length === 0}
            onPress={() => void runAction("answer", { answerText })}
          />
        </View>
      ) : null}

      {/* Auth Handoff: reason badge, instructions, inline/fullscreen Browser Preview takeover */}
      {item.kind === "auth_handoff" && item.authHandoff !== null ? (
        <View
          layout={{
            gap: 10,
            paddingLeft: 12,
            paddingRight: 12,
            paddingTop: 10,
            paddingBottom: 10,
            borderWidth: 1,
          }}
          style={{
            background: theme.card,
            borderColor: theme.warningBorder,
            cornerRadius: 14,
          }}
        >
          <View layout={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 8 }}>
            <StatusPill
              label={m(AUTH_HANDOFF_REASON_LABELS[item.authHandoff.reason])}
              icon="lock.open"
              tone="warning"
            />
            {authTarget.isStandaloneTab ? (
              <StatusPill label={m(msg("Standalone tab"))} icon="globe" />
            ) : null}
          </View>
          {item.authHandoff.instructions ? (
            <Text fontSize={13} color={theme.foreground} numberOfLines={0}>
              {item.authHandoff.instructions}
            </Text>
          ) : null}
          {authTarget.safeExternalUrl ? <OpenLink url={authTarget.safeExternalUrl} /> : null}

          {inlinePreviewOpen && authTarget.previewTabId !== null ? (
            <View
              layout={{ height: 320, overflow: "hidden", borderWidth: 1 }}
              style={{ borderColor: theme.border, cornerRadius: 12 }}
            >
              <PreviewStream
                environmentId={item.environmentId}
                threadId={authTarget.threadId}
                tabId={authTarget.previewTabId}
                previewTabId={authTarget.previewTabId}
                interactive
                background={theme.sheet}
              />
            </View>
          ) : null}

          {isOpen ? (
            <>
              <View layout={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
                <ActionChip
                  label={
                    inlinePreviewOpen ? m(msg("Hide inline browser")) : m(msg("Take over inline"))
                  }
                  icon="globe"
                  tone="primary"
                  disabled={busy || !perms.canResolve || !perms.canOperatePreview}
                  onPress={() => {
                    if (inlinePreviewOpen) setInlinePreviewOpen(false);
                    else void handleStartBrowserTakeover(false);
                  }}
                />
                <ActionChip
                  label={m(msg("Fullscreen browser"))}
                  icon="arrow.up.left.and.arrow.down.right"
                  disabled={busy || !perms.canResolve || !perms.canOperatePreview}
                  onPress={() => void handleStartBrowserTakeover(true)}
                />
              </View>
              <InlineField
                label={m(msg("Handoff note (optional)"))}
                defaultValue={handoffNote}
                placeholder={m(msg("e.g. Completed 2FA login"))}
                onChange={setHandoffNote}
              />
              <View layout={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
                <Button
                  label={busy ? m(msg("Resuming...")) : m(msg("I'm Done, Resume"))}
                  tone="primary"
                  icon="checkmark"
                  compact
                  disabled={busy || !perms.canResolve || !perms.canOperatePreview}
                  onPress={() => void runAction("resume_after_auth", { handoffNote })}
                />
                <ActionChip
                  label={m(msg("Cancel handoff"))}
                  icon="xmark"
                  tone="danger"
                  disabled={busy || !perms.canResolve || !perms.canOperatePreview}
                  onPress={() => void runAction("cancel_handoff", { handoffNote })}
                />
              </View>
            </>
          ) : null}
        </View>
      ) : null}

      {/* Approvals, Failures, Deliverables 1-click quick actions */}
      {isOpen && item.kind !== "question" && item.kind !== "auth_handoff" ? (
        <View layout={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
          {item.kind === "deliverable_review" &&
          item.threadId !== null &&
          props.onOpenConsolidationReview ? (
            <ActionChip
              label={m(msg("Review learnings"))}
              icon="eye"
              tone="primary"
              onPress={() =>
                props.onOpenConsolidationReview?.({
                  environmentId: item.environmentId,
                  threadId: item.threadId!,
                  needsYouItemId: item.id,
                  ...(item.deliverableRef?.consolidationId
                    ? { proposalId: item.deliverableRef.consolidationId }
                    : {}),
                })
              }
            />
          ) : null}
          {quickActions.map((action) => {
            const allowed =
              action.actionType === "land_worktree"
                ? perms.canResolve && perms.canLandWorktree
                : action.actionType === "dismiss"
                  ? perms.canDismiss
                  : perms.canResolve;
            return (
              <ActionChip
                key={action.id}
                label={action.label}
                tone={
                  action.style === "destructive"
                    ? "danger"
                    : action.style === "primary"
                      ? "primary"
                      : "default"
                }
                disabled={busy || !allowed}
                onPress={() => void handleQuickActionPress(action)}
              />
            );
          })}
        </View>
      ) : null}

      {/* Reversibility + Snooze/Dismiss + Source Jump */}
      <View layout={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
        {isOpen ? (
          <>
            <ActionChip
              label={m(msg("Snooze"))}
              icon="clock"
              disabled={busy || !perms.canSnooze}
              onPress={() => void handleSnooze()}
            />
            <ActionChip
              label={m(msg("Dismiss"))}
              icon="xmark.circle"
              disabled={busy || !perms.canDismiss}
              onPress={() => void handleDismiss()}
            />
          </>
        ) : null}
        {canUnsnoozeItem(item.status) ? (
          <ActionChip
            label={m(msg("Unsnooze"))}
            icon="bell.badge"
            tone="primary"
            disabled={busy || !perms.canUnsnooze}
            onPress={() => void handleUnsnooze()}
          />
        ) : null}
        {canReopenItem(item.status) ? (
          <ActionChip
            label={m(msg("Reopen"))}
            icon="arrow.uturn.backward"
            tone="primary"
            disabled={busy || !perms.canReopen}
            onPress={() => void handleReopen()}
          />
        ) : null}
        {item.botId !== null && props.onOpenBotDetail ? (
          <ActionChip
            label={m(msg("Open bot"))}
            icon="person.crop.circle"
            onPress={() =>
              props.onOpenBotDetail?.({ environmentId: item.environmentId, botId: item.botId! })
            }
          />
        ) : null}
        {(item.source === "swarm" || item.swarmId !== null) &&
        item.threadId !== null &&
        props.onOpenSwarm ? (
          <ActionChip
            label={m(msg("Open swarm"))}
            icon="flowchart"
            onPress={() =>
              props.onOpenSwarm?.({ environmentId: item.environmentId, threadId: item.threadId! })
            }
          />
        ) : null}
        {item.threadId !== null && props.onOpenThread ? (
          <ActionChip
            label={m(msg("Open chat"))}
            icon="bubble.left"
            onPress={() =>
              props.onOpenThread?.({
                environmentId: item.environmentId,
                threadId: item.threadId!,
                title: item.title,
                subtitle: props.environmentLabel,
              })
            }
          />
        ) : null}
      </View>
    </SectionCard>
  );
}

/** Unified 1-Click Needs You Action Inbox across connected Swarmcode v2 machines. */
export function NitroNeedsYouScreen(props: NitroNeedsYouScreenProps = {}) {
  const m = useMessages();
  const theme = useTheme();
  const routeParams = useRoute().params as NeedsYouRouteParams | undefined;
  const { withBotsV2 } = useAgyBotEnvironments();

  const scopedEnvId = props.environmentId ?? routeParams?.environmentId;
  const requestedTab = props.initialTab ?? routeParams?.initialTab;
  const [lastRequestedTab, setLastRequestedTab] = useState<AgyNeedsYouFilterTab | undefined>(
    requestedTab,
  );
  const [activeTab, setActiveTab] = useState<AgyNeedsYouFilterTab>(requestedTab ?? "all");
  if (requestedTab !== lastRequestedTab) {
    setLastRequestedTab(requestedTab);
    if (requestedTab !== undefined) {
      setActiveTab(requestedTab);
    }
  }
  const [searchQuery, setSearchQuery] = useState("");
  const [fullscreenTakeover, setFullscreenTakeover] = useState<FullscreenTakeoverState | null>(
    null,
  );

  const envIds = scopedEnvId !== undefined ? [scopedEnvId] : undefined;
  const across = useAgyNeedsYouAcross(envIds);
  const counts = summarizeNeedsYouTabCounts(across.items);
  const visibleItems = filterNeedsYouByTab(across.items, activeTab, searchQuery);
  const labelByEnv = new Map(withBotsV2.map((entry) => [entry.environmentId, entry.label]));

  if (fullscreenTakeover !== null) {
    return (
      <BrowserPreviewScreen
        inspector={{
          environmentId: fullscreenTakeover.environmentId,
          threadId: fullscreenTakeover.threadId,
          previewTabId: fullscreenTakeover.previewTabId,
          ...(fullscreenTakeover.initialUrl ? { initialUrl: fullscreenTakeover.initialUrl } : {}),
          onClose: () => setFullscreenTakeover(null),
        }}
      />
    );
  }

  return (
    <View layout={{ flex: 1 }} style={{ background: theme.screen }}>
      <NavigationBar title={{ text: m(msg("Needs You")) }} />
      <ScrollPage gap={12} paddingTop={10} paddingBottom={32} background={theme.screen}>
        <HorizontalChipStrip>
          {AGY_NEEDS_YOU_FILTER_TABS.map((tab) => {
            const count = countForNeedsYouTab(counts, tab);
            return (
              <ActionChip
                key={tab}
                label={m(NEEDS_YOU_TAB_LABELS[tab])}
                {...(count > 0 ? { badge: count > 99 ? "99+" : String(count) } : {})}
                selected={activeTab === tab}
                onPress={() => setActiveTab(tab)}
              />
            );
          })}
        </HorizontalChipStrip>

        <View layout={{ paddingLeft: 16, paddingRight: 16, gap: 12 }}>
          <InlineField
            label={m(msg("Search inbox"))}
            defaultValue={searchQuery}
            placeholder={m(msg("Filter approvals, questions, auth handoffs, or failures..."))}
            onChange={setSearchQuery}
          />

          {!across.hasV2Environments ? (
            <InlineBanner
              tone="warning"
              message={m(
                msg(
                  "Connect a Swarmcode machine with Bots & Swarm v2 enabled to receive unified Needs You cards.",
                ),
              )}
            />
          ) : visibleItems.length === 0 ? (
            <EmptyCard
              icon="checkmark.circle"
              title={
                activeTab === "snoozed"
                  ? m(msg("No snoozed items"))
                  : activeTab === "history"
                    ? m(msg("No history yet"))
                    : m(msg("All caught up"))
              }
              detail={m(
                msg(
                  "Nothing in this bucket needs your input right now. Switch tabs to check Snoozed or History.",
                ),
              )}
            />
          ) : (
            visibleItems.map((item) => (
              <NeedsYouItemCard
                key={`${item.environmentId}:${item.id}`}
                item={item}
                environmentLabel={labelByEnv.get(item.environmentId) ?? String(item.environmentId)}
                onOpenThread={props.onOpenThread}
                onOpenBotDetail={props.onOpenBotDetail}
                onOpenSwarm={props.onOpenSwarm}
                onOpenConsolidationReview={props.onOpenConsolidationReview}
                onOpenFullscreenTakeover={(target) => {
                  if (props.onOpenBrowserPreview) {
                    props.onOpenBrowserPreview(target);
                  } else {
                    setFullscreenTakeover(target);
                  }
                }}
              />
            ))
          )}
        </View>
      </ScrollPage>
    </View>
  );
}
