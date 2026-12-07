// Fork: Swarm Bot's signature Needs You deck. On V2 servers it renders a real 1-click Action
// Inbox preview with inline approvals, questions, auth handoffs, and reversible snooze/reopen;
// on older servers without agyBotsSwarmV2 it falls back to thread-navigation rows.
import type { ScopedNeedsYouItem } from "@t3tools/client-runtime/agy/selectors";
import type { EnvironmentId, ThreadId } from "@t3tools/contracts";
import * as Haptics from "expo-haptics";
import { useGT, plural, part } from "gt-react-native";
import { useState } from "react";
import { Modal, Pressable, View } from "react-native";
import Animated, { FadeIn, FadeInDown, FadeOutUp, LinearTransition } from "react-native-reanimated";

import { RelativeTime } from "../../components/RelativeTime";
import { SymbolView } from "../../components/ui/AppSymbol";
import { AppText as Text } from "../../components/ui/AppText";
import { useMobileNeedsYouAcross } from "../../state/agyNeedsYou";
import type { EnvironmentPresentation } from "../../state/environments";
import type { WaitingRequest } from "../../state/swarmBot";
import { AgyAuthHandoffModal } from "../agy/needs-you/AgyAuthHandoffModal";
import { AgyNeedsYouCard } from "../agy/needs-you/AgyNeedsYouCard";
import { AgyNeedsYouInboxScreen } from "../agy/needs-you/AgyNeedsYouInboxScreen";
import {
  filterNeedsYouByTab,
  groupMobileNeedsYouItems,
  type NeedsYouFilterTab,
} from "../agy/needs-you/needsYouHelpers";
import { AgySpacesScreen } from "../agy/spaces/AgySpacesScreen";
import { BotCell } from "./BotCell";
import { SwarmBotChip } from "./SwarmBotButton";
import { SWARM_BOT_DURATION, SWARM_BOT_EASING, SWARM_BOT_STAGGER } from "./swarm-bot-motion";
import { useSwarmBotPalette } from "./swarm-bot-palette";

const STACK_LIMIT = 4;
const STACK_CELL = 26;
const INLINE_PREVIEW_LIMIT = 4;
const MOVE = LinearTransition.duration(SWARM_BOT_DURATION.move).easing(SWARM_BOT_EASING);

function rowEntering(index: number) {
  return FadeInDown.duration(SWARM_BOT_DURATION.move)
    .easing(SWARM_BOT_EASING)
    .delay(index * SWARM_BOT_STAGGER);
}

const ROW_EXITING = FadeOutUp.duration(SWARM_BOT_DURATION.gather).easing(SWARM_BOT_EASING);
const COUNT_ENTERING = FadeIn.duration(SWARM_BOT_DURATION.quick).easing(SWARM_BOT_EASING);

export interface WaitingForYouProps {
  readonly requests: ReadonlyArray<WaitingRequest>;
  readonly onOpen: (request: WaitingRequest) => void;
  readonly environments?: ReadonlyArray<EnvironmentPresentation>;
  readonly needsYouItems?: ReadonlyArray<ScopedNeedsYouItem>;
  readonly hasV2Environments?: boolean;
  readonly onOpenInbox?: (initialTab?: NeedsYouFilterTab) => void;
  readonly onOpenNeedsYouThread?: (environmentId: EnvironmentId, threadId: ThreadId) => void;
}

export function WaitingForYou(props: WaitingForYouProps) {
  const gt = useGT();
  const palette = useSwarmBotPalette();
  const [open, setOpen] = useState(true);
  const [legacyOpen, setLegacyOpen] = useState(false);
  const [inlineTab, setInlineTab] = useState<"all" | "snoozed" | "history">("all");
  const [authHandoffItem, setAuthHandoffItem] = useState<ScopedNeedsYouItem | null>(null);
  const [inboxModalTab, setInboxModalTab] = useState<NeedsYouFilterTab | null>(null);
  const [spacesModalOpen, setSpacesModalOpen] = useState(false);

  const liveNeedsYou = useMobileNeedsYouAcross(props.environments ?? []);
  const v2Items = props.needsYouItems ?? liveNeedsYou.items;
  const hasV2 = props.hasV2Environments ?? liveNeedsYou.hasV2Environments;
  const openInbox = (tab?: NeedsYouFilterTab) => {
    if (props.onOpenInbox) {
      props.onOpenInbox(tab);
      return;
    }
    setInboxModalTab(tab ?? "all");
  };

  if (hasV2) {
    const grouped = groupMobileNeedsYouItems(v2Items);
    const hasAnyV2Items =
      grouped.counts.open > 0 || grouped.counts.snoozed > 0 || grouped.counts.history > 0;

    const activeItems = filterNeedsYouByTab(v2Items, inlineTab);
    const visibleItems = activeItems.slice(0, INLINE_PREVIEW_LIMIT);
    const remainingCount = Math.max(0, activeItems.length - visibleItems.length);
    const count = grouped.counts.open;

    return (
      <View style={{ gap: 10 }}>
        <View style={{ flexDirection: "row", gap: 10 }}>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={gt`Open Action Inbox`}
            onPress={() => openInbox("all")}
            style={({ pressed }) => ({
              flex: 1,
              paddingHorizontal: 14,
              paddingVertical: 11,
              borderRadius: 16,
              borderWidth: 1,
              borderColor: grouped.counts.critical > 0 ? palette.nectar : palette.wax,
              backgroundColor: pressed ? palette.cellPressed : palette.cell,
              gap: 2,
            })}
          >
            <View
              style={{
                flexDirection: "row",
                alignItems: "center",
                justifyContent: "space-between",
              }}
            >
              <Text className="font-t3-bold text-sm" style={{ color: palette.ink }}>
                {gt`Needs You`}
              </Text>
              <Text
                className="font-t3-extrabold text-sm"
                style={{
                  color: grouped.counts.critical > 0 ? palette.nectar : palette.honeyInk,
                  fontVariant: ["tabular-nums"],
                }}
              >
                {count}
              </Text>
            </View>
            <Text className="text-xs" style={{ color: palette.inkMuted }} numberOfLines={1}>
              {gt`1-click approvals & handoffs`}
            </Text>
          </Pressable>

          <Pressable
            accessibilityRole="button"
            accessibilityLabel={gt`Open Shared Spaces`}
            onPress={() => setSpacesModalOpen(true)}
            style={({ pressed }) => ({
              flex: 1,
              paddingHorizontal: 14,
              paddingVertical: 11,
              borderRadius: 16,
              borderWidth: 1,
              borderColor: palette.wax,
              backgroundColor: pressed ? palette.cellPressed : palette.cell,
              gap: 2,
            })}
          >
            <Text className="font-t3-bold text-sm" style={{ color: palette.ink }}>
              {gt`Spaces`}
            </Text>
            <Text className="text-xs" style={{ color: palette.inkMuted }} numberOfLines={1}>
              {gt`Shared context & artifacts`}
            </Text>
          </Pressable>
        </View>
        {hasAnyV2Items ? (
          <View
            testID="needs-you-deck"
            style={{
              backgroundColor: palette.cell,
              borderColor: grouped.counts.critical > 0 ? palette.nectar : palette.wax,
              borderWidth: 1,
              borderRadius: 22,
              overflow: "hidden",
            }}
          >
            <View
              style={{
                flexDirection: "row",
                alignItems: "center",
                gap: 10,
                paddingHorizontal: 14,
                paddingVertical: 12,
              }}
            >
              <Pressable
                accessibilityRole="button"
                accessibilityState={{ expanded: open }}
                accessibilityLabel={gt`${plural({ count }, { one: part`${{ count }} item waiting for you`, other: part`${{ count }} items waiting for you` })}`}
                onPress={() => {
                  void Haptics.selectionAsync();
                  setOpen(!open);
                }}
                style={{ flex: 1, flexDirection: "row", alignItems: "center", gap: 8 }}
              >
                <Text
                  className="min-w-0 flex-1 font-t3-bold text-base"
                  style={{ color: palette.ink }}
                  numberOfLines={1}
                >
                  {gt`Needs You`}
                </Text>
                {grouped.counts.critical > 0 ? (
                  <View
                    style={{
                      paddingHorizontal: 8,
                      paddingVertical: 2,
                      borderRadius: 999,
                      backgroundColor: palette.nectar,
                    }}
                  >
                    <Text className="font-t3-bold text-xs" style={{ color: palette.ground }}>
                      {gt`${{ count: grouped.counts.critical }} critical`}
                    </Text>
                  </View>
                ) : null}
                <Text
                  className="font-t3-extrabold text-base"
                  style={{ color: palette.honeyInk, fontVariant: ["tabular-nums"] }}
                >
                  {count}
                </Text>
                <SymbolView
                  name={open ? "chevron.up" : "chevron.down"}
                  size={14}
                  tintColor={palette.inkMuted}
                />
              </Pressable>

              <Pressable
                accessibilityRole="button"
                accessibilityLabel={gt`Open full Action Inbox`}
                hitSlop={6}
                onPress={() => openInbox(inlineTab)}
                style={({ pressed }) => ({
                  paddingHorizontal: 10,
                  paddingVertical: 5,
                  borderRadius: 999,
                  borderWidth: 1,
                  borderColor: palette.wax,
                  backgroundColor: pressed ? palette.cellPressed : palette.ground,
                })}
              >
                <Text className="font-t3-bold text-xs" style={{ color: palette.honeyInk }}>
                  {gt`Inbox`}
                </Text>
              </Pressable>
            </View>

            {open ? (
              <View
                style={{
                  borderTopWidth: 1,
                  borderTopColor: palette.wax,
                  padding: 12,
                  gap: 10,
                  backgroundColor: palette.ground,
                }}
              >
                {grouped.counts.snoozed > 0 || grouped.counts.history > 0 ? (
                  <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
                    <SwarmBotChip
                      role="tab"
                      label={gt`Open (${{ count: grouped.counts.open }})`}
                      selected={inlineTab === "all"}
                      onPress={() => setInlineTab("all")}
                    />
                    {grouped.counts.snoozed > 0 ? (
                      <SwarmBotChip
                        role="tab"
                        label={gt`Snoozed (${{ count: grouped.counts.snoozed }})`}
                        selected={inlineTab === "snoozed"}
                        onPress={() => setInlineTab("snoozed")}
                      />
                    ) : null}
                    {grouped.counts.history > 0 ? (
                      <SwarmBotChip
                        role="tab"
                        label={gt`History (${{ count: grouped.counts.history }})`}
                        selected={inlineTab === "history"}
                        onPress={() => setInlineTab("history")}
                      />
                    ) : null}
                  </View>
                ) : null}

                {visibleItems.length === 0 ? (
                  <Text className="py-2 text-center text-xs" style={{ color: palette.inkMuted }}>
                    {inlineTab === "snoozed"
                      ? gt`No snoozed items.`
                      : inlineTab === "history"
                        ? gt`No recent resolved or dismissed items.`
                        : gt`Nothing waiting for you right now.`}
                  </Text>
                ) : (
                  visibleItems.map((item) => (
                    <AgyNeedsYouCard
                      key={`${item.environmentId}:${item.id}`}
                      item={item}
                      compact
                      onOpenAuthHandoff={(target) => setAuthHandoffItem(target)}
                      {...(props.onOpenNeedsYouThread
                        ? { onOpenThread: props.onOpenNeedsYouThread }
                        : {})}
                    />
                  ))
                )}

                {remainingCount > 0 ? (
                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel={gt`See all ${{ count: activeItems.length }} items`}
                    onPress={() => openInbox(inlineTab)}
                    style={({ pressed }) => ({
                      alignItems: "center",
                      paddingVertical: 8,
                      borderRadius: 12,
                      backgroundColor: pressed ? palette.cellPressed : palette.cell,
                      borderWidth: 1,
                      borderColor: palette.wax,
                    })}
                  >
                    <Text className="font-t3-bold text-xs" style={{ color: palette.honeyInk }}>
                      {gt`See all ${{ count: activeItems.length }} items`}
                    </Text>
                  </Pressable>
                ) : null}
              </View>
            ) : null}
          </View>
        ) : null}

        {props.requests.length > 0 ? (
          <LegacyWaitingDeck
            requests={props.requests}
            open={legacyOpen}
            onToggle={() => {
              void Haptics.selectionAsync();
              setLegacyOpen(!legacyOpen);
            }}
            onOpen={props.onOpen}
          />
        ) : null}

        <AgyAuthHandoffModal
          visible={authHandoffItem !== null}
          item={authHandoffItem}
          onClose={() => setAuthHandoffItem(null)}
        />

        <Modal
          visible={inboxModalTab !== null}
          animationType="slide"
          presentationStyle="pageSheet"
          onRequestClose={() => setInboxModalTab(null)}
        >
          {inboxModalTab !== null ? (
            <AgyNeedsYouInboxScreen
              initialTab={inboxModalTab}
              onClose={() => setInboxModalTab(null)}
            />
          ) : null}
        </Modal>

        <Modal
          visible={spacesModalOpen}
          animationType="slide"
          presentationStyle="pageSheet"
          onRequestClose={() => setSpacesModalOpen(false)}
        >
          {spacesModalOpen ? <AgySpacesScreen onClose={() => setSpacesModalOpen(false)} /> : null}
        </Modal>
      </View>
    );
  }

  if (props.requests.length === 0) return null;
  return (
    <LegacyWaitingDeck
      requests={props.requests}
      open={legacyOpen}
      onToggle={() => {
        void Haptics.selectionAsync();
        setLegacyOpen(!legacyOpen);
      }}
      onOpen={props.onOpen}
    />
  );
}

function LegacyWaitingDeck(props: {
  readonly requests: ReadonlyArray<WaitingRequest>;
  readonly open: boolean;
  readonly onToggle: () => void;
  readonly onOpen: (request: WaitingRequest) => void;
}) {
  const gt = useGT();
  const palette = useSwarmBotPalette();
  const stacked = props.requests
    .filter(
      (request, index, all) => all.findIndex((other) => other.bot.id === request.bot.id) === index,
    )
    .slice(0, STACK_LIMIT);
  const count = props.requests.length;

  return (
    <Animated.View
      layout={MOVE}
      style={{
        backgroundColor: palette.cell,
        borderColor: palette.wax,
        borderWidth: 1,
        borderRadius: 22,
        overflow: "hidden",
      }}
    >
      <Pressable
        accessibilityRole="button"
        accessibilityState={{ expanded: props.open }}
        accessibilityLabel={gt`${plural({ count }, { one: part`${{ count }} request waiting for you`, other: part`${{ count }} requests waiting for you` })}`}
        onPress={props.onToggle}
        style={({ pressed }) => ({
          flexDirection: "row",
          alignItems: "center",
          gap: 12,
          paddingHorizontal: 14,
          paddingVertical: 12,
          backgroundColor: pressed ? palette.cellPressed : "transparent",
        })}
      >
        <View style={{ flexDirection: "row" }}>
          {stacked.map((request, index) => (
            <Animated.View
              key={request.bot.id}
              layout={MOVE}
              style={{
                marginLeft: index === 0 ? 0 : props.open ? 2 : -9,
                zIndex: STACK_LIMIT - index,
              }}
            >
              <BotCell
                avatar={request.bot.avatar}
                bot={request.bot}
                size={STACK_CELL}
                ringed
                surface={palette.cell}
              />
            </Animated.View>
          ))}
        </View>
        <Text
          className="min-w-0 flex-1 font-t3-bold text-base"
          style={{ color: palette.ink }}
          numberOfLines={1}
        >
          {gt`Waiting for you`}
        </Text>
        <Animated.View key={count} entering={COUNT_ENTERING}>
          <Text
            className="font-t3-extrabold text-base"
            style={{ color: palette.honeyInk, fontVariant: ["tabular-nums"] }}
          >
            {count}
          </Text>
        </Animated.View>
        <SymbolView
          name={props.open ? "chevron.up" : "chevron.down"}
          size={14}
          tintColor={palette.inkMuted}
        />
      </Pressable>
      {props.open
        ? props.requests.map((request, index) => (
            <Animated.View
              key={`${request.threadEnvironmentId}:${request.threadId}`}
              entering={rowEntering(index)}
              exiting={ROW_EXITING}
              layout={MOVE}
            >
              <WaitingRow request={request} onOpen={() => props.onOpen(request)} />
            </Animated.View>
          ))
        : null}
    </Animated.View>
  );
}

function WaitingRow(props: { readonly request: WaitingRequest; readonly onOpen: () => void }) {
  const gt = useGT();
  const palette = useSwarmBotPalette();
  const { bot, kind, title, timestamp } = props.request;
  const asks =
    kind === "permission_approval"
      ? gt`@${{ handle: bot.handle }} wants your approval`
      : gt`@${{ handle: bot.handle }} has a question`;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={`${asks}: ${title}`}
      accessibilityHint={gt`Opens the thread that asked`}
      onPress={props.onOpen}
      style={({ pressed }) => ({
        flexDirection: "row",
        alignItems: "center",
        gap: 12,
        paddingHorizontal: 14,
        paddingVertical: 10,
        borderTopWidth: 1,
        borderTopColor: palette.wax,
        backgroundColor: pressed ? palette.cellPressed : "transparent",
      })}
    >
      <BotCell avatar={bot.avatar} bot={bot} size={30} surface={palette.cell} />
      <View className="min-w-0 flex-1">
        <Text className="font-t3-medium text-sm" style={{ color: palette.ink }} numberOfLines={2}>
          {title}
        </Text>
        <Text className="text-xs" style={{ color: palette.honeyInk }} numberOfLines={1}>
          {asks}
        </Text>
      </View>
      <Text className="text-xs" style={{ color: palette.inkMuted }}>
        <RelativeTime timestamp={timestamp} />
      </Text>
    </Pressable>
  );
}
