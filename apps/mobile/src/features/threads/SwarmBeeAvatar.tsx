// Fork: static per-member pixel bee avatar, ported from the web SwarmAvatar (no wing animation).
import type { AgySwarmMember, AgySwarmMemberState } from "@t3tools/contracts";
import { View } from "react-native";
import Svg, { Path } from "react-native-svg";

import { cn } from "../../lib/cn";

const WORKER_SPRITE = [
  "............",
  "..a..a......",
  "...aa..ww...",
  "..oooowwww..",
  ".ohhhhowwwo.",
  "ohhhhbsbbsbo",
  "ohPEhbsbbsbo",
  "ohPhhbsbbsbi",
  ".ochhbsbbso.",
  "..ooooooooo.",
];
const SLEEPING_WORKER_SPRITE = [
  "............",
  "..a..a......",
  "...aa.......",
  "..ooooooo...",
  ".ohhhhwwww..",
  "ohhhhbsbbsbo",
  "ohPPhbsbbsbo",
  "ohhhhbsbbsbi",
  ".ochhbsbbso.",
  "..ooooooooo.",
];
const QUEEN_TOP = [".k.k.k......", ".kkkkk......", ".KKKKK.ww..."];
const SLEEPING_QUEEN_TOP = [".k.k.k......", ".kkkkk......", ".KKKKK......"];

const LAYER_OF: Record<string, string> = {
  o: "outline",
  a: "outline",
  i: "outline",
  h: "head",
  b: "body",
  s: "ink",
  P: "ink",
  w: "wing",
  E: "glint",
  c: "cheek",
  k: "crown",
  K: "crownShade",
};
const FIXED_FILL: Record<string, string> = {
  ink: "#1c1917",
  wing: "#94a3b8",
  glint: "#ffffff",
  cheek: "#f9a8d4",
  crown: "#fde047",
  crownShade: "#d97706",
};

function spritePaths(sprite: ReadonlyArray<string>) {
  const paths = new Map<string, string>();
  sprite.forEach((row, y) => {
    let x = 0;
    while (x < row.length) {
      const layer = LAYER_OF[row[x]!];
      let end = x + 1;
      while (end < row.length && row[end] === row[x]) end += 1;
      if (layer) paths.set(layer, `${paths.get(layer) ?? ""}M${x} ${y}h${end - x}v1h${x - end}z`);
      x = end;
    }
  });
  return [...paths];
}

const SPRITES = {
  worker: spritePaths(WORKER_SPRITE),
  sleepingWorker: spritePaths(SLEEPING_WORKER_SPRITE),
  queen: spritePaths([...QUEEN_TOP, ...WORKER_SPRITE.slice(3)]),
  sleepingQueen: spritePaths([...SLEEPING_QUEEN_TOP, ...SLEEPING_WORKER_SPRITE.slice(3)]),
};

interface BeeColors {
  readonly head: string;
  readonly body: string;
  readonly outline: string;
}

// Tailwind 300 / 400 / 900 of each hue, in the web WORKER_BEES order. Amber is the queen's alone.
const WORKER_BEES: ReadonlyArray<BeeColors> = [
  ["#7dd3fc", "#38bdf8", "#0c4a6e"],
  ["#c4b5fd", "#a78bfa", "#4c1d95"],
  ["#6ee7b7", "#34d399", "#064e3b"],
  ["#fda4af", "#fb7185", "#881337"],
  ["#5eead4", "#2dd4bf", "#134e4a"],
  ["#f0abfc", "#e879f9", "#701a75"],
  ["#bef264", "#a3e635", "#365314"],
  ["#a5b4fc", "#818cf8", "#312e81"],
  ["#fdba74", "#fb923c", "#7c2d12"],
].map(([head, body, outline]) => ({ head: head!, body: body!, outline: outline! }));
const QUEEN_BEE: BeeColors = { head: "#fcd34d", body: "#fbbf24", outline: "#78350f" };

function nameHash(name: string): number {
  let hash = 0;
  for (let char = 0; char < name.length; char += 1) {
    hash = (hash * 31 + name.charCodeAt(char)) >>> 0;
  }
  return hash;
}

/** The queen for the coordinator, else a hue hashed from the name, moving to the next free hue on a clash. */
export function memberBee(members: ReadonlyArray<AgySwarmMember>, name: string): BeeColors {
  const taken = new Set<number>();
  for (const member of members) {
    if (member.role === "coordinator") {
      if (member.name === name) return QUEEN_BEE;
      continue;
    }
    let hue = nameHash(member.name) % WORKER_BEES.length;
    while (taken.size < WORKER_BEES.length && taken.has(hue)) {
      hue = (hue + 1) % WORKER_BEES.length;
    }
    if (member.name === name) return WORKER_BEES[hue]!;
    taken.add(hue);
  }
  return WORKER_BEES[nameHash(name) % WORKER_BEES.length]!;
}

export function SwarmBeeAvatar(props: {
  readonly members: ReadonlyArray<AgySwarmMember>;
  readonly member: AgySwarmMember;
  readonly size?: number;
}) {
  const size = props.size ?? 44;
  const { member } = props;
  const bee = memberBee(props.members, member.name);
  const queen = member.role === "coordinator";
  const state: AgySwarmMemberState = member.state;
  const sleeping = state === "waiting" || state === "stopped";
  const paths =
    SPRITES[
      queen ? (sleeping ? "sleepingQueen" : "queen") : sleeping ? "sleepingWorker" : "worker"
    ];
  const beeWidth = Math.round(size * 0.68);
  return (
    <View
      accessible={false}
      className={cn(
        "relative items-center justify-center overflow-hidden rounded-xl border",
        state === "killed" && "opacity-55",
      )}
      style={{
        width: size,
        height: size,
        backgroundColor: `${bee.body}26`,
        borderColor: `${bee.body}40`,
      }}
    >
      <Svg width={beeWidth} height={(beeWidth * 10) / 12} viewBox="0 0 12 10">
        {paths.map(([layer, d]) => (
          <Path
            key={layer}
            d={d}
            fill={
              layer === "outline" || layer === "head" || layer === "body"
                ? bee[layer]
                : FIXED_FILL[layer]
            }
          />
        ))}
      </Svg>
      {state === "working" ? (
        <View className="absolute top-1 right-1 size-2 rounded-full bg-adaptive-sky-600-400" />
      ) : state === "needs-input" ? (
        <View className="absolute top-1 right-1 size-2 rounded-full bg-warning-foreground" />
      ) : null}
    </View>
  );
}
