// Fork: Swarm Bot's signature moment. Every approval and question gathers into one stack of
// cells; a tap lets them out as rows, each a way into the thread that asked.
import * as Haptics from "expo-haptics";
import { useGT } from "gt-react-native";
import { useState } from "react";
import { Pressable, View } from "react-native";
import Animated, { FadeIn, FadeInDown, FadeOutUp, LinearTransition } from "react-native-reanimated";

import { RelativeTime } from "../../components/RelativeTime";
import { SymbolView } from "../../components/ui/AppSymbol";
import { AppText as Text } from "../../components/ui/AppText";
import type { WaitingRequest } from "../../state/swarmBot";
import { BotCell } from "./BotCell";
import { SWARM_BOT_DURATION, SWARM_BOT_EASING, SWARM_BOT_STAGGER } from "./swarm-bot-motion";
import { useSwarmBotPalette } from "./swarm-bot-palette";

const STACK_LIMIT = 4;
const STACK_CELL = 26;
const MOVE = LinearTransition.duration(SWARM_BOT_DURATION.move).easing(SWARM_BOT_EASING);

function rowEntering(index: number) {
  return FadeInDown.duration(SWARM_BOT_DURATION.move)
    .easing(SWARM_BOT_EASING)
    .delay(index * SWARM_BOT_STAGGER);
}

const ROW_EXITING = FadeOutUp.duration(SWARM_BOT_DURATION.gather).easing(SWARM_BOT_EASING);
const COUNT_ENTERING = FadeIn.duration(SWARM_BOT_DURATION.quick).easing(SWARM_BOT_EASING);

export function WaitingForYou(props: {
  readonly requests: ReadonlyArray<WaitingRequest>;
  readonly onOpen: (request: WaitingRequest) => void;
}) {
  const gt = useGT();
  const palette = useSwarmBotPalette();
  const [open, setOpen] = useState(false);
  if (props.requests.length === 0) return null;
  // One cell per bot, so a bot with three questions does not fill the stack alone.
  const stacked = props.requests
    .filter(
      (request, index, all) => all.findIndex((other) => other.bot.id === request.bot.id) === index,
    )
    .slice(0, STACK_LIMIT);
  const count = props.requests.length;
  const toggle = () => {
    void Haptics.selectionAsync();
    setOpen(!open);
  };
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
        accessibilityState={{ expanded: open }}
        accessibilityLabel={gt(
          "{count, plural, one {{count} request waiting for you} other {{count} requests waiting for you}}",
          { count },
        )}
        onPress={toggle}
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
              style={{ marginLeft: index === 0 ? 0 : open ? 2 : -9, zIndex: STACK_LIMIT - index }}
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
          {gt("Waiting for you")}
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
          name={open ? "chevron.up" : "chevron.down"}
          size={14}
          tintColor={palette.inkMuted}
        />
      </Pressable>
      {open
        ? props.requests.map((request, index) => (
            <Animated.View
              key={`${request.environmentId}:${request.item.id}`}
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
  const { bot, item } = props.request;
  const asks =
    item.kind === "permission_approval"
      ? gt("@{handle} wants your approval", { handle: bot.handle })
      : gt("@{handle} has a question", { handle: bot.handle });
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={`${asks}: ${item.title}`}
      accessibilityHint={gt("Opens the thread that asked")}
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
          {item.title}
        </Text>
        <Text className="text-xs" style={{ color: palette.honeyInk }} numberOfLines={1}>
          {asks}
        </Text>
      </View>
      <Text className="text-xs" style={{ color: palette.inkMuted }}>
        <RelativeTime timestamp={item.createdAt} />
      </Text>
    </Pressable>
  );
}
