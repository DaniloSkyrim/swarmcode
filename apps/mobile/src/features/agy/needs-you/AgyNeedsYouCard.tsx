// Fork: Single 1-click Needs You item card with inline approvals, structured question answers,
// failure recovery, auth handoff launch, and reversible snooze/unsnooze/dismiss/reopen controls.
import type { ScopedNeedsYouItem } from "@t3tools/client-runtime/agy/selectors";
import type {
  AgyNeedsYouPriority,
  AgyNeedsYouQuickAction,
  EnvironmentId,
  ThreadId,
} from "@t3tools/contracts";
import { useGT, useMessages } from "gt-react-native";
import { useState } from "react";
import { Pressable, View } from "react-native";

import { RelativeTime } from "../../../components/RelativeTime";
import { AppText as Text, AppTextInput as TextInput } from "../../../components/ui/AppText";
import {
  useMobileDismissNeedsYou,
  useMobileNeedsYouPermissions,
  useMobileReopenNeedsYou,
  useMobileResolveNeedsYou,
  useMobileSnoozeNeedsYou,
  useMobileUnsnoozeNeedsYou,
} from "../../../state/agyNeedsYou";
import { useSwarmBotPalette, type SwarmBotPalette } from "../../swarm-bot/swarm-bot-palette";
import {
  NEEDS_YOU_KIND_LABELS,
  NEEDS_YOU_PRIORITY_LABELS,
  NEEDS_YOU_SOURCE_LABELS,
  NEEDS_YOU_STATUS_LABELS,
  buildNeedsYouResolveInput,
  resolveQuickActionsForItem,
} from "./needsYouHelpers";

function priorityColor(priority: AgyNeedsYouPriority, palette: SwarmBotPalette): string {
  switch (priority) {
    case "critical":
      return palette.nectar;
    case "high":
      return palette.honeyInk;
    case "normal":
      return palette.wing;
  }
}

export interface AgyNeedsYouCardProps {
  readonly item: ScopedNeedsYouItem;
  readonly compact?: boolean;
  readonly onOpenAuthHandoff: (item: ScopedNeedsYouItem) => void;
  readonly onOpenConsolidation?: (item: ScopedNeedsYouItem) => void;
  readonly onOpenThread?: (environmentId: EnvironmentId, threadId: ThreadId) => void;
}

export function AgyNeedsYouCard(props: AgyNeedsYouCardProps) {
  const { item } = props;
  const gt = useGT();
  const m = useMessages();
  const palette = useSwarmBotPalette();

  const permissions = useMobileNeedsYouPermissions(item.environmentId);
  const canOperatePreview =
    permissions.canResolve && (permissions.canOperatePreview ?? permissions.canResolve);
  const canLandWorktree =
    permissions.canResolve && (permissions.canLandWorktree ?? permissions.canResolve);
  const canOperateHandoffLifecycle =
    item.kind !== "auth_handoff" || (permissions.canOperatePreview ?? permissions.canResolve);
  const canDismissItem = permissions.canDismiss && canOperateHandoffLifecycle;
  const canSnoozeItem = permissions.canSnooze && canOperateHandoffLifecycle;
  const canUnsnoozeItem = permissions.canUnsnooze && canOperateHandoffLifecycle;
  const canReopenItem = permissions.canReopen && canOperateHandoffLifecycle;
  const { resolve } = useMobileResolveNeedsYou(item.environmentId);
  const { snooze } = useMobileSnoozeNeedsYou(item.environmentId);
  const { unsnooze } = useMobileUnsnoozeNeedsYou(item.environmentId);
  const { dismiss } = useMobileDismissNeedsYou(item.environmentId);
  const { reopen } = useMobileReopenNeedsYou(item.environmentId);

  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [expandedDetail, setExpandedDetail] = useState(false);
  const [customAnswer, setCustomAnswer] = useState("");
  const [redirectOpen, setRedirectOpen] = useState(false);
  const [redirectText, setRedirectText] = useState("");

  const isBusy = busyKey !== null;
  const isOpen = item.status === "open";
  const isSnoozed = item.status === "snoozed";
  const isHistory = item.status === "resolved" || item.status === "dismissed";

  const hasConsolidationProposal =
    item.kind === "deliverable_review" &&
    typeof item.deliverableRef?.consolidationId === "string" &&
    item.deliverableRef.consolidationId.trim().length > 0;

  const actions = resolveQuickActionsForItem(item, {
    approve: gt`Approve`,
    approveSession: gt`Approve session`,
    deny: gt`Deny`,
    openBrowser: gt`Open browser takeover`,
    resumeAfterAuth: gt`I'm Done, Resume`,
    retry: gt`Retry`,
    fallbackModel: gt`Switch fallback`,
    extendBudget: gt`Extend budget`,
    redirect: gt`Redirect`,
    landWorktree: gt`Land worktree`,
    applyLearnings: hasConsolidationProposal ? gt`Apply All` : gt`Apply learnings`,
  });

  const canRunQuickAction = (actionType: AgyNeedsYouQuickAction["actionType"]): boolean => {
    if (actionType === "dismiss") return canDismissItem;
    if (
      actionType === "open_browser_takeover" ||
      actionType === "resume_after_auth" ||
      actionType === "cancel_handoff"
    ) {
      return canOperatePreview;
    }
    if (actionType === "land_worktree") return canLandWorktree;
    return permissions.canResolve;
  };

  const handleQuickAction = async (action: AgyNeedsYouQuickAction) => {
    if (isBusy) return;
    if (action.actionType === "open_browser_takeover") {
      if (!canOperatePreview) return;
      props.onOpenAuthHandoff(item);
      return;
    }
    if (action.actionType === "redirect" && !redirectOpen) {
      setRedirectOpen(true);
      return;
    }
    if (action.actionType === "dismiss") {
      if (!canDismissItem) return;
      setBusyKey("dismiss");
      await dismiss(item.environmentId, { itemId: item.id });
      setBusyKey(null);
      return;
    }
    if (!canRunQuickAction(action.actionType)) return;
    setBusyKey(action.id);
    await resolve(
      item.environmentId,
      buildNeedsYouResolveInput(item, action.actionType, {
        payload: action.payload,
      }),
    );
    setBusyKey(null);
  };

  const handleOptionAnswer = async (optionId: string, optionLabel: string) => {
    if (!permissions.canResolve || isBusy) return;
    setBusyKey(`opt:${optionId}`);
    await resolve(
      item.environmentId,
      buildNeedsYouResolveInput(item, "answer", {
        selectedOptionId: optionId,
        answerText: optionLabel,
      }),
    );
    setBusyKey(null);
  };

  const handleCustomAnswer = async () => {
    const trimmed = customAnswer.trim();
    if (!permissions.canResolve || isBusy || trimmed.length === 0) return;
    setBusyKey("custom-answer");
    const result = await resolve(
      item.environmentId,
      buildNeedsYouResolveInput(item, "answer", { answerText: trimmed }),
    );
    setBusyKey(null);
    if (result !== null) {
      setCustomAnswer("");
    }
  };

  const handleSubmitRedirect = async () => {
    const trimmed = redirectText.trim();
    if (!permissions.canResolve || isBusy || trimmed.length === 0) return;
    setBusyKey("redirect-submit");
    const result = await resolve(
      item.environmentId,
      buildNeedsYouResolveInput(item, "redirect", { instruction: trimmed }),
    );
    setBusyKey(null);
    if (result !== null) {
      setRedirectText("");
      setRedirectOpen(false);
    }
  };

  const handleSnooze = async (durationMinutes: number) => {
    if (!canSnoozeItem || isBusy) return;
    setBusyKey(`snooze:${durationMinutes}`);
    await snooze(item.environmentId, { itemId: item.id, durationMinutes });
    setBusyKey(null);
  };

  const handleUnsnooze = async () => {
    if (!canUnsnoozeItem || isBusy) return;
    setBusyKey("unsnooze");
    await unsnooze(item.environmentId, { itemId: item.id });
    setBusyKey(null);
  };

  const handleDismiss = async () => {
    if (!canDismissItem || isBusy) return;
    setBusyKey("dismiss");
    await dismiss(item.environmentId, { itemId: item.id });
    setBusyKey(null);
  };

  const handleReopen = async () => {
    if (!canReopenItem || isBusy) return;
    setBusyKey("reopen");
    await reopen(item.environmentId, { itemId: item.id });
    setBusyKey(null);
  };

  const accent = priorityColor(item.priority, palette);

  return (
    <View
      testID={`needs-you-card-${item.id}`}
      style={{
        padding: 14,
        borderRadius: 18,
        borderWidth: 1,
        borderColor: item.priority === "critical" && isOpen ? palette.nectar : palette.wax,
        backgroundColor: palette.cell,
        gap: 10,
      }}
    >
      <View style={{ flexDirection: "row", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
        <Badge label={m(NEEDS_YOU_KIND_LABELS[item.kind])} color={accent} palette={palette} />
        <Badge
          label={m(NEEDS_YOU_PRIORITY_LABELS[item.priority])}
          color={accent}
          palette={palette}
        />
        <Badge
          label={m(NEEDS_YOU_SOURCE_LABELS[item.source])}
          color={palette.inkMuted}
          palette={palette}
        />
        {!isOpen ? (
          <Badge
            label={m(NEEDS_YOU_STATUS_LABELS[item.status])}
            color={palette.honeyInk}
            palette={palette}
          />
        ) : null}
        {item.memberName ? (
          <Text className="text-xs" style={{ color: palette.inkMuted }} numberOfLines={1}>
            @{item.memberName}
          </Text>
        ) : null}
        <View style={{ flex: 1 }} />
        <Text className="text-xs" style={{ color: palette.inkMuted }}>
          <RelativeTime timestamp={item.createdAt} />
        </Text>
      </View>

      <View style={{ gap: 4 }}>
        <Text className="font-t3-bold text-base" style={{ color: palette.ink }}>
          {item.title}
        </Text>
        {item.summary ? (
          <Text
            className="text-sm leading-normal"
            style={{ color: palette.inkMuted }}
            numberOfLines={props.compact ? 2 : undefined}
          >
            {item.summary}
          </Text>
        ) : null}
      </View>

      {item.detail ? (
        <View style={{ gap: 4 }}>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={expandedDetail ? gt`Hide details` : gt`Show details`}
            onPress={() => setExpandedDetail(!expandedDetail)}
          >
            <Text className="font-t3-medium text-xs" style={{ color: palette.wing }}>
              {expandedDetail ? gt`Hide details` : gt`Show details`}
            </Text>
          </Pressable>
          {expandedDetail ? (
            <Text className="text-xs leading-normal" style={{ color: palette.inkMuted }}>
              {item.detail}
            </Text>
          ) : null}
        </View>
      ) : null}

      {item.deliverableRef &&
      ((item.deliverableRef.artifactPaths?.length ?? 0) > 0 ||
        (item.deliverableRef.worktreeBranches?.length ?? 0) > 0) ? (
        <View style={{ gap: 4 }}>
          {item.deliverableRef.artifactPaths?.slice(0, 3).map((artifactPath) => (
            <Text key={artifactPath} className="text-xs" style={{ color: palette.wing }}>
              {artifactPath}
            </Text>
          ))}
          {item.deliverableRef.worktreeBranches?.slice(0, 2).map((branch) => (
            <Text key={branch} className="text-xs" style={{ color: palette.honeyInk }}>
              {branch}
            </Text>
          ))}
        </View>
      ) : null}

      {isOpen && item.kind === "question" ? (
        <View style={{ gap: 8 }}>
          {item.questionOptions.length > 0 ? (
            <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
              {item.questionOptions.map((option) => (
                <ActionPill
                  key={option.id}
                  label={option.label}
                  tone="secondary"
                  disabled={!permissions.canResolve || isBusy}
                  onPress={() => void handleOptionAnswer(option.id, option.label)}
                  palette={palette}
                />
              ))}
            </View>
          ) : null}
          <View style={{ flexDirection: "row", gap: 8, alignItems: "center" }}>
            <TextInput
              accessibilityLabel={gt`Reply to ${{ title: item.title }}`}
              placeholder={gt`Write a reply…`}
              value={customAnswer}
              onChangeText={setCustomAnswer}
              style={{
                flex: 1,
                borderWidth: 1,
                borderColor: palette.wax,
                borderRadius: 12,
                paddingHorizontal: 10,
                paddingVertical: 8,
                color: palette.ink,
                backgroundColor: palette.ground,
                fontSize: 13,
              }}
            />
            <ActionPill
              label={gt`Send`}
              tone="primary"
              disabled={!permissions.canResolve || isBusy || customAnswer.trim().length === 0}
              onPress={() => void handleCustomAnswer()}
              palette={palette}
            />
          </View>
        </View>
      ) : null}

      {isOpen && (actions.length > 0 || (hasConsolidationProposal && props.onOpenConsolidation)) ? (
        <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
          {hasConsolidationProposal && props.onOpenConsolidation ? (
            <ActionPill
              label={gt`Review & Apply`}
              tone="primary"
              disabled={isBusy}
              onPress={() => props.onOpenConsolidation?.(item)}
              palette={palette}
            />
          ) : null}
          {actions.map((action) => (
            <ActionPill
              key={action.id}
              label={action.label}
              tone={action.style}
              disabled={isBusy || !canRunQuickAction(action.actionType)}
              onPress={() => void handleQuickAction(action)}
              palette={palette}
            />
          ))}
        </View>
      ) : null}

      {isOpen && redirectOpen ? (
        <View style={{ gap: 8 }}>
          <TextInput
            accessibilityLabel={gt`Redirect instruction`}
            placeholder={gt`Tell the bot what to do instead…`}
            value={redirectText}
            onChangeText={setRedirectText}
            multiline
            style={{
              borderWidth: 1,
              borderColor: palette.wax,
              borderRadius: 12,
              paddingHorizontal: 10,
              paddingVertical: 8,
              color: palette.ink,
              backgroundColor: palette.ground,
              fontSize: 13,
              minHeight: 56,
            }}
          />
          <View style={{ flexDirection: "row", gap: 8 }}>
            <ActionPill
              label={gt`Send redirect`}
              tone="primary"
              disabled={!permissions.canResolve || isBusy || redirectText.trim().length === 0}
              onPress={() => void handleSubmitRedirect()}
              palette={palette}
            />
            <ActionPill
              label={gt`Cancel`}
              tone="secondary"
              disabled={isBusy}
              onPress={() => {
                setRedirectOpen(false);
                setRedirectText("");
              }}
              palette={palette}
            />
          </View>
        </View>
      ) : null}

      <View
        style={{
          flexDirection: "row",
          flexWrap: "wrap",
          alignItems: "center",
          gap: 8,
          paddingTop: 4,
          borderTopWidth: 1,
          borderTopColor: palette.wax,
        }}
      >
        {isOpen ? (
          <>
            {canSnoozeItem ? (
              <>
                <QuietLink
                  label={gt`Snooze 15m`}
                  disabled={isBusy}
                  onPress={() => void handleSnooze(15)}
                  palette={palette}
                />
                <QuietLink
                  label={gt`Snooze 1h`}
                  disabled={isBusy}
                  onPress={() => void handleSnooze(60)}
                  palette={palette}
                />
              </>
            ) : null}
            {canDismissItem ? (
              <QuietLink
                label={gt`Dismiss`}
                disabled={isBusy}
                onPress={() => void handleDismiss()}
                palette={palette}
              />
            ) : null}
          </>
        ) : null}

        {isSnoozed ? (
          <>
            {canUnsnoozeItem ? (
              <ActionPill
                label={gt`Unsnooze`}
                tone="primary"
                disabled={isBusy}
                onPress={() => void handleUnsnooze()}
                palette={palette}
              />
            ) : null}
            {canDismissItem ? (
              <QuietLink
                label={gt`Dismiss`}
                disabled={isBusy}
                onPress={() => void handleDismiss()}
                palette={palette}
              />
            ) : null}
          </>
        ) : null}

        {isHistory && canReopenItem ? (
          <ActionPill
            label={gt`Reopen`}
            tone="secondary"
            disabled={isBusy}
            onPress={() => void handleReopen()}
            palette={palette}
          />
        ) : null}

        {item.threadId !== null && props.onOpenThread ? (
          <QuietLink
            label={gt`Open thread`}
            disabled={isBusy}
            onPress={() => props.onOpenThread?.(item.environmentId, item.threadId!)}
            palette={palette}
          />
        ) : null}
      </View>
    </View>
  );
}

function Badge(props: {
  readonly label: string;
  readonly color: string;
  readonly palette: SwarmBotPalette;
}) {
  return (
    <View
      style={{
        paddingHorizontal: 8,
        paddingVertical: 2,
        borderRadius: 999,
        borderWidth: 1,
        borderColor: props.palette.wax,
        backgroundColor: props.palette.ground,
      }}
    >
      <Text className="font-t3-medium text-xs" style={{ color: props.color }} numberOfLines={1}>
        {props.label}
      </Text>
    </View>
  );
}

function ActionPill(props: {
  readonly label: string;
  readonly tone: "primary" | "secondary" | "destructive";
  readonly disabled: boolean;
  readonly onPress: () => void;
  readonly palette: SwarmBotPalette;
}) {
  const textColor =
    props.tone === "primary"
      ? props.palette.onHoney
      : props.tone === "destructive"
        ? props.palette.nectar
        : props.palette.ink;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={props.label}
      disabled={props.disabled}
      onPress={props.onPress}
      style={({ pressed }) => ({
        paddingHorizontal: 12,
        paddingVertical: 7,
        borderRadius: 999,
        borderWidth: props.tone === "primary" ? 0 : 1,
        borderColor: props.tone === "destructive" ? props.palette.nectar : props.palette.wax,
        backgroundColor:
          props.tone === "primary"
            ? props.palette.honey
            : pressed
              ? props.palette.cellPressed
              : props.palette.ground,
        opacity: props.disabled ? 0.45 : pressed ? 0.8 : 1,
      })}
    >
      <Text className="font-t3-bold text-xs" style={{ color: textColor }} numberOfLines={1}>
        {props.label}
      </Text>
    </Pressable>
  );
}

function QuietLink(props: {
  readonly label: string;
  readonly disabled: boolean;
  readonly onPress: () => void;
  readonly palette: SwarmBotPalette;
}) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={props.label}
      disabled={props.disabled}
      hitSlop={6}
      onPress={props.onPress}
      style={({ pressed }) => ({
        paddingVertical: 4,
        paddingHorizontal: 4,
        opacity: props.disabled ? 0.45 : pressed ? 0.7 : 1,
      })}
    >
      <Text className="font-t3-medium text-xs" style={{ color: props.palette.inkMuted }}>
        {props.label}
      </Text>
    </Pressable>
  );
}
