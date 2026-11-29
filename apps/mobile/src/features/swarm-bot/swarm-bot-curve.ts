// Fork: Swarm Bot's one motion curve, measured from the reference recording's gather and expand.

/**
 * cubic-bezier control points whose speed peaks at 75% of the move: items gather slowly, then
 * land in a late rush. The reference recording's moves run 150 to 550 ms, most near 280 ms.
 */
export const SWARM_BOT_CURVE = [0.62, 0, 0.78, 1] as const;

export const SWARM_BOT_DURATION = { quick: 180, move: 280, gather: 420 } as const;

/** Delay between neighbours in a gather, so the stack fills one cell at a time. */
export const SWARM_BOT_STAGGER = 32;

function bezierAxis(start: number, end: number, t: number) {
  const u = 1 - t;
  return 3 * u * u * t * start + 3 * u * t * t * end + t * t * t;
}

/** Where along the timeline (0 to 1) a cubic-bezier moves fastest. */
export function curveSpeedPeak(curve: readonly [number, number, number, number], steps = 4000) {
  const [x1, y1, x2, y2] = curve;
  let peakAt = 0;
  let peakSpeed = -1;
  let previous = { x: 0, y: 0 };
  for (let index = 1; index <= steps; index += 1) {
    const t = index / steps;
    const next = { x: bezierAxis(x1, x2, t), y: bezierAxis(y1, y2, t) };
    const speed = (next.y - previous.y) / Math.max(next.x - previous.x, 1e-9);
    if (speed > peakSpeed) {
      peakSpeed = speed;
      peakAt = (next.x + previous.x) / 2;
    }
    previous = next;
  }
  return peakAt;
}
