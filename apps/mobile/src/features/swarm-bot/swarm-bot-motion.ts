// Fork: the Reanimated form of Swarm Bot's curve; the numbers live in swarm-bot-curve.ts.
import { Easing } from "react-native-reanimated";

import { SWARM_BOT_CURVE } from "./swarm-bot-curve";

export { SWARM_BOT_DURATION, SWARM_BOT_STAGGER } from "./swarm-bot-curve";

export const SWARM_BOT_EASING = Easing.bezier(...SWARM_BOT_CURVE);
