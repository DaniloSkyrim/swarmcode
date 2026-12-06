import { useId } from "react";

const STAGE_BACKDROP_VIEW_BOX = "0 0 8192 96";
const HEX_CELL_POINTS = "28,0 56,16 56,50 28,66 0,50 0,16";

// Lattice coordinates in unscaled 56x100 splash tile space (scaled by 0.36; col >= 9 keeps x > 130).
const FILLED_CELLS: ReadonlyArray<{
  readonly col: number;
  readonly row: number;
  readonly opacity: number;
}> = [
  { col: 11, row: 0, opacity: 0.3 },
  { col: 12, row: 0, opacity: 0.22 },
  { col: 11, row: 1, opacity: 0.16 },
  { col: 9, row: 1, opacity: 0.1 },
  { col: 13, row: 2, opacity: 0.07 },
];

const SPARKLES: ReadonlyArray<{
  readonly cx: number;
  readonly cy: number;
  readonly size: number;
  readonly opacity: number;
}> = [
  { cx: 164, cy: 24, size: 2.2, opacity: 0.55 },
  { cx: 206, cy: 12, size: 3.0, opacity: 0.8 },
  { cx: 234, cy: 46, size: 2.4, opacity: 0.6 },
  { cx: 264, cy: 18, size: 3.4, opacity: 0.9 },
  { cx: 284, cy: 38, size: 2.0, opacity: 0.5 },
];

function fourPointSparklePath(cx: number, cy: number, size: number): string {
  const r = size / 2;
  return `M${cx} ${cy - r}Q${cx} ${cy} ${cx + r} ${cy}Q${cx} ${cy} ${cx} ${cy + r}Q${cx} ${cy} ${cx - r} ${cy}Q${cx} ${cy} ${cx} ${cy - r}Z`;
}

export function SwarmHoneycombArt({ compact = false }: { readonly compact?: boolean }) {
  const idPrefix = useId().replaceAll(":", "");
  const skyId = `${idPrefix}-hive-sky`;
  const violetGlowId = `${idPrefix}-hive-glow-violet`;
  const honeyGlowId = `${idPrefix}-hive-glow-honey`;
  const combPatternId = `${idPrefix}-hive-comb`;
  const combFadeId = `${idPrefix}-hive-comb-fade`;
  const combMaskId = `${idPrefix}-hive-comb-mask`;

  return (
    <svg
      data-stage-art="nightly"
      className="h-full w-full"
      fill="none"
      preserveAspectRatio="xMinYMin slice"
      viewBox={compact ? "96 0 8192 96" : STAGE_BACKDROP_VIEW_BOX}
      xmlns="http://www.w3.org/2000/svg"
    >
      <defs>
        <linearGradient
          id={skyId}
          x1="0"
          y1="0"
          x2="288"
          y2="96"
          gradientUnits="userSpaceOnUse"
          spreadMethod="reflect"
        >
          <stop style={{ stopColor: "var(--stage-night-top)" }} />
          <stop offset="0.55" style={{ stopColor: "var(--stage-night-mid)" }} />
          <stop offset="1" style={{ stopColor: "var(--stage-night-bottom)" }} />
        </linearGradient>
        <radialGradient id={violetGlowId} cx="236" cy="14" r="96" gradientUnits="userSpaceOnUse">
          <stop style={{ stopColor: "var(--stage-night-glow-secondary)" }} stopOpacity="0.35" />
          <stop
            offset="1"
            style={{ stopColor: "var(--stage-night-glow-secondary)" }}
            stopOpacity="0"
          />
        </radialGradient>
        <radialGradient id={honeyGlowId} cx="262" cy="8" r="32" gradientUnits="userSpaceOnUse">
          <stop style={{ stopColor: "var(--stage-night-tertiary)" }} stopOpacity="0.3" />
          <stop offset="1" style={{ stopColor: "var(--stage-night-tertiary)" }} stopOpacity="0" />
        </radialGradient>
        <pattern
          id={combPatternId}
          width="56"
          height="100"
          patternUnits="userSpaceOnUse"
          patternTransform="scale(0.36)"
        >
          <path
            d="M28 66L0 50V16L28 0l28 16v34L28 66v34"
            style={{ stroke: "var(--stage-night-line)" }}
            strokeWidth="2.78"
            strokeOpacity="0.14"
          />
        </pattern>
        <radialGradient id={combFadeId} cx="264" cy="14" r="145" gradientUnits="userSpaceOnUse">
          <stop offset="0" stopColor="currentColor" stopOpacity="1" />
          <stop offset="0.55" stopColor="currentColor" stopOpacity="0.45" />
          <stop offset="0.88" stopColor="currentColor" stopOpacity="0.12" />
          <stop offset="1" stopColor="currentColor" stopOpacity="0" />
        </radialGradient>
        <mask
          id={combMaskId}
          maskUnits="userSpaceOnUse"
          style={{ maskType: "alpha" }}
          x="0"
          y="0"
          width="8192"
          height="96"
        >
          <rect width="8192" height="96" fill={`url(#${combFadeId})`} />
        </mask>
      </defs>

      <rect width="100%" height="96" fill={`url(#${skyId})`} />
      <rect width="100%" height="96" fill={`url(#${violetGlowId})`} />
      <rect width="100%" height="96" fill={`url(#${honeyGlowId})`} />
      <rect width="100%" height="96" fill={`url(#${combPatternId})`} mask={`url(#${combMaskId})`} />

      <g transform="scale(0.36)" style={{ fill: "var(--stage-night-tertiary)" }}>
        {FILLED_CELLS.map((cell) => {
          const x = cell.col * 56 + (cell.row % 2) * 28;
          const y = cell.row * 50;
          return (
            <polygon
              key={`${cell.col}-${cell.row}`}
              points={HEX_CELL_POINTS}
              transform={`translate(${x} ${y})`}
              fillOpacity={cell.opacity}
            />
          );
        })}
      </g>

      <g style={{ fill: "var(--stage-night-sparkle)" }}>
        {SPARKLES.map((sparkle) => (
          <path
            key={`${sparkle.cx}-${sparkle.cy}`}
            d={fourPointSparklePath(sparkle.cx, sparkle.cy, sparkle.size)}
            fillOpacity={sparkle.opacity}
          />
        ))}
      </g>
    </svg>
  );
}
