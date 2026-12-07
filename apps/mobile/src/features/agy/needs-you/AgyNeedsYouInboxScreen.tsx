// Fork: Full standalone 1-click "Needs You" Action Inbox screen (works as a Stack route or Modal).
import type { ScopedNeedsYouItem } from "@t3tools/client-runtime/agy/selectors";
import { useNavigation } from "@react-navigation/native";
import { part, plural, useGT, useMessages } from "gt-react-native";
import { useState } from "react";
import { Platform, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { AppBar } from "../../../components/ui/AppBar";
import { AppText as Text, AppTextInput as TextInput } from "../../../components/ui/AppText";
import { EmptyState } from "../../../components/ui/EmptyState";
import { ScreenContent } from "../../../components/ui/ScreenContent";
import { NativeScrollView as ScrollView } from "../../../native/NativeScrollViewMarker";
import { useMobileNeedsYouAcross } from "../../../state/agyNeedsYou";
import { useSwarmBotEnvironments } from "../../../state/swarmBot";
import { SwarmBotChip } from "../../swarm-bot/SwarmBotButton";
import { useSwarmBotPalette } from "../../swarm-bot/swarm-bot-palette";
import { useOpenLinkedThread } from "../../threads/useOpenLinkedThread";
import { MobileConsolidationModal } from "../unification/MobileConsolidationModal";
import { AgyAuthHandoffModal } from "./AgyAuthHandoffModal";
import { AgyNeedsYouCard } from "./AgyNeedsYouCard";
import {
  NEEDS_YOU_FILTER_TABS,
  countForNeedsYouTab,
  filterNeedsYouByTab,
  groupMobileNeedsYouItems,
  type NeedsYouFilterTab,
} from "./needsYouHelpers";

export interface AgyNeedsYouInboxScreenProps {
  readonly initialTab?: NeedsYouFilterTab;
  readonly onClose?: () => void;
  readonly route?: {
    readonly params?: {
      readonly environmentId?: string;
      readonly itemId?: string;
    };
  };
}

export function AgyNeedsYouInboxScreen(props: AgyNeedsYouInboxScreenProps = {}) {
  const gt = useGT();
  const m = useMessages();
  const palette = useSwarmBotPalette();
  const insets = useSafeAreaInsets();
  const navigation = useNavigation();
  const openThread = useOpenLinkedThread();
  const { withBots } = useSwarmBotEnvironments();
  const { items, hasV2Environments } = useMobileNeedsYouAcross(withBots);

  const [activeTab, setActiveTab] = useState<NeedsYouFilterTab>(props.initialTab ?? "all");
  const [searchQuery, setSearchQuery] = useState("");
  const [authHandoffItem, setAuthHandoffItem] = useState<ScopedNeedsYouItem | null>(null);
  const [consolidationItem, setConsolidationItem] = useState<ScopedNeedsYouItem | null>(null);
  const [dismissedRouteKey, setDismissedRouteKey] = useState<string | null>(null);

  const targetItemId = props.route?.params?.itemId;
  const targetEnvironmentId = props.route?.params?.environmentId;
  const routeItemKey = targetItemId ? `${targetEnvironmentId ?? ""}:${targetItemId}` : null;
  const routeMatchedItem =
    routeItemKey !== null && dismissedRouteKey !== routeItemKey
      ? (items.find(
          (candidate) =>
            candidate.id === targetItemId &&
            (!targetEnvironmentId || String(candidate.environmentId) === targetEnvironmentId),
        ) ?? null)
      : null;

  const activeAuthHandoffItem =
    authHandoffItem ??
    (routeMatchedItem?.kind === "auth_handoff" && routeMatchedItem.status === "open"
      ? routeMatchedItem
      : null);
  const activeConsolidationItem =
    consolidationItem ??
    (routeMatchedItem?.kind === "deliverable_review" &&
    routeMatchedItem.status === "open" &&
    routeMatchedItem.deliverableRef?.consolidationId &&
    routeMatchedItem.threadId !== null
      ? routeMatchedItem
      : null);

  const grouped = groupMobileNeedsYouItems(items);
  const filtered = filterNeedsYouByTab(items, activeTab, searchQuery);

  const subtitle =
    grouped.counts.open > 0
      ? gt`${plural({ count: grouped.counts.open }, { one: part`${{ count: grouped.counts.open }} item waiting`, other: part`${{ count: grouped.counts.open }} items waiting` })}`
      : gt`All caught up`;

  return (
    <View
      className="flex-1 android:bg-header"
      style={Platform.OS === "android" ? undefined : { backgroundColor: palette.ground }}
    >
      <AppBar
        title={gt`Needs You`}
        subtitle={subtitle}
        {...(props.onClose ? { onClose: props.onClose } : { onBack: () => navigation.goBack() })}
        hideBottomBorder
      />
      <ScreenContent backgroundColor={palette.ground}>
        {!hasV2Environments ? (
          <EmptyState
            variant="plain"
            title={gt`Action Inbox needs a newer Swarmcode`}
            detail={gt`Update Swarmcode on your computer to resolve approvals, auth handoffs, and bot alerts from mobile.`}
          />
        ) : (
          <ScrollView
            contentInsetAdjustmentBehavior="automatic"
            style={{ backgroundColor: palette.ground }}
            contentContainerStyle={{
              width: "100%",
              maxWidth: 720,
              alignSelf: "center",
              paddingHorizontal: 16,
              paddingTop: 12,
              paddingBottom:
                Platform.OS === "android" ? Math.max(insets.bottom, 18) + 18 : insets.bottom + 80,
              gap: 14,
            }}
          >
            <TextInput
              accessibilityLabel={gt`Search Needs You items`}
              placeholder={gt`Filter by bot, title, or summary…`}
              value={searchQuery}
              onChangeText={setSearchQuery}
              style={{
                borderWidth: 1,
                borderColor: palette.wax,
                borderRadius: 14,
                paddingHorizontal: 12,
                paddingVertical: 10,
                color: palette.ink,
                backgroundColor: palette.cell,
                fontSize: 14,
              }}
            />

            <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
              {NEEDS_YOU_FILTER_TABS.map((tab) => {
                const count = countForNeedsYouTab(grouped.counts, tab.id);
                const baseLabel = m(tab.label);
                const label = count > 0 ? `${baseLabel} (${count})` : baseLabel;
                return (
                  <SwarmBotChip
                    key={tab.id}
                    role="tab"
                    label={label}
                    selected={activeTab === tab.id}
                    onPress={() => setActiveTab(tab.id)}
                  />
                );
              })}
            </View>

            {filtered.length === 0 ? (
              <View style={{ paddingVertical: 24, alignItems: "center", gap: 6 }}>
                <Text className="font-t3-bold text-base" style={{ color: palette.ink }}>
                  {activeTab === "snoozed"
                    ? gt`No snoozed items`
                    : activeTab === "history"
                      ? gt`No history yet`
                      : gt`Nothing waiting for you`}
                </Text>
                <Text className="text-center text-sm" style={{ color: palette.inkMuted }}>
                  {gt`Approvals, questions, browser auth handoffs, failures, and deliverables appear here in priority order.`}
                </Text>
              </View>
            ) : (
              <View style={{ gap: 12 }}>
                {filtered.map((item) => (
                  <AgyNeedsYouCard
                    key={`${item.environmentId}:${item.id}`}
                    item={item}
                    onOpenAuthHandoff={(target) => setAuthHandoffItem(target)}
                    onOpenConsolidation={(target) => {
                      if (target.threadId !== null) setConsolidationItem(target);
                    }}
                    onOpenThread={(environmentId, threadId) => {
                      props.onClose?.();
                      openThread({
                        environmentId: String(environmentId),
                        threadId: String(threadId),
                      });
                    }}
                  />
                ))}
              </View>
            )}
          </ScrollView>
        )}
      </ScreenContent>

      <AgyAuthHandoffModal
        visible={activeAuthHandoffItem !== null}
        item={activeAuthHandoffItem}
        onClose={() => {
          setAuthHandoffItem(null);
          if (routeItemKey !== null) setDismissedRouteKey(routeItemKey);
        }}
      />

      {activeConsolidationItem !== null && activeConsolidationItem.threadId !== null ? (
        <MobileConsolidationModal
          visible
          environmentId={activeConsolidationItem.environmentId}
          threadId={activeConsolidationItem.threadId}
          swarmTitle={activeConsolidationItem.title}
          proposalId={activeConsolidationItem.deliverableRef?.consolidationId ?? null}
          onClose={() => {
            setConsolidationItem(null);
            if (routeItemKey !== null) setDismissedRouteKey(routeItemKey);
          }}
        />
      ) : null}
    </View>
  );
}
