import { expect, it } from "vite-plus/test";

import { curveSpeedPeak, SWARM_BOT_CURVE } from "./swarm-bot-curve";

it("moves fastest at 75% of the timeline", () => {
  expect(curveSpeedPeak(SWARM_BOT_CURVE)).toBeCloseTo(0.75, 2);
});

it("finds the middle of a symmetric ease", () => {
  expect(curveSpeedPeak([0.42, 0, 0.58, 1])).toBeCloseTo(0.5, 2);
});
