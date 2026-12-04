// Fork: compact swarm status bar above the mobile composer that opens the ThreadSwarm sheet.
import { useNavigation } from "@react-navigation/native";
import type { EnvironmentId, ThreadId } from "@t3tools/contracts";
import * as Haptics from "expo-haptics";
import { T, useGT, Var, plural, part } from "gt-react-native";
import { Keyboard, Platform, Pressable, View } from "react-native";

import { SymbolView } from "../../components/ui/AppSymbol";
import { AppText as Text } from "../../components/ui/AppText";
import { cn } from "../../lib/cn";
import { useAgySwarm } from "../../state/agySwarm";
import { SwarmcodeBeeIcon } from "./SwarmcodeBeeIcon";

/** Shown only while the thread coordinates or participates in a swarm. */
export function ThreadSwarmBar(props: {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
}) {
  const navigation = useNavigation();
  const gt = useGT();
  const { swarm } = useAgySwarm(props.environmentId, props.threadId);
  if (swarm === null) return null;

  let liveCount = 0;
  let working = 0;
  let needsInput = 0;
  for (const member of swarm.members) {
    if (member.state === "killed") continue;
    liveCount += 1;
    if (member.state === "working") working += 1;
    else if (member.state === "needs-input") needsInput += 1;
  }
  const milestones = swarm.plan?.milestones ?? [];
  const passedMilestones = milestones.filter((milestone) => milestone.status === "passed").length;
  const rounds = swarm.plan?.rounds ?? [];
  const kindLabel =
    swarm.kind === "boost" ? gt`Boost` : swarm.kind === "teamwork" ? gt`Teamwork` : null;
  const title = swarm.title.trim() === "" ? gt`Swarm board` : swarm.title;

  return (
    <View
      className={cn("px-4 py-1.5", Platform.OS === "android" ? "bg-thread-canvas" : "bg-screen")}
    >
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={gt`Open swarm board ${{ title }}`}
        onPress={() => {
          Keyboard.dismiss();
          void Haptics.selectionAsync();
          navigation.navigate("ThreadSwarm", {
            environmentId: props.environmentId,
            threadId: props.threadId,
          });
        }}
        className="flex-row items-center gap-2 rounded-2xl bg-subtle px-3 py-2 active:opacity-70"
      >
        <SwarmcodeBeeIcon size={15} />
        {kindLabel ? (
          <View className="shrink-0 rounded-md bg-screen px-1.5 py-0.5">
            <Text className="text-[11px] font-t3-medium text-foreground-muted">{kindLabel}</Text>
          </View>
        ) : null}
        <Text numberOfLines={1} className="min-w-0 flex-1 text-xs font-t3-medium text-foreground">
          {title}
        </Text>
        <Text
          className={cn(
            "shrink-0 text-xs tabular-nums",
            needsInput > 0 ? "font-t3-medium text-warning-foreground" : "text-foreground-muted",
          )}
        >
          {needsInput > 0 ? (
            gt`${plural({ count: needsInput }, { one: part`${{ count: needsInput }} needs input`, other: part`${{ count: needsInput }} need input` })}`
          ) : swarm.doneAt !== null ? (
            <T>Done</T>
          ) : milestones.length > 0 ? (
            `${passedMilestones}/${milestones.length}`
          ) : rounds.length > 0 ? (
            `R${rounds.length}`
          ) : working > 0 ? (
            <T>
              <Var>{working}</Var> working
            </T>
          ) : (
            gt`${plural({ count: liveCount }, { one: part`${{ count: liveCount }} member`, other: part`${{ count: liveCount }} members` })}`
          )}
        </Text>
        <SymbolView name="chevron.right" size={12} tintColorClassName="accent-foreground-muted" />
      </Pressable>
    </View>
  );
}
