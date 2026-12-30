export type DitherTone = "fg" | "warm";
export type EffortDitherLevel = "low" | "medium" | "high" | "ultra";

export interface EffortDitherProfile {
  level: EffortDitherLevel;
  fastCount: number;
  deepCount: number;
  orbiterCount: number;
  fastDurationSec: number;
  deepDurationSec: number;
  orbitPeriodSec: number;
}

export interface DitherTrailSegment {
  dx: number;
  dy: number;
  width: number;
  height: number;
  opacity: number;
}

export interface DitherStreak {
  id: number;
  rank: number;
  x: number;
  y: number;
  headSize: 1 | 1.5;
  depth: "fast" | "deep";
  tone: DitherTone;
  opacity: number;
  twinkleDelaySec: number;
  twinkleDurationSec: number;
  trail: DitherTrailSegment[];
}

export interface DitherSparkOrbiter {
  id: string;
  rank: number;
  cx: number;
  cy: number;
  orbitRadius: number;
  orbitPeriodSec: number;
  phaseFraction: number;
  delaySec: number;
  size: 1.5 | 2;
  tone: DitherTone;
}

export interface DitherCosmos {
  width: number;
  height: number;
  fastStreaks: DitherStreak[];
  deepStreaks: DitherStreak[];
  orbiters: DitherSparkOrbiter[];
}

const COSMOS_WIDTH = 304;
const COSMOS_HEIGHT = 24;
const ORBIT_PERIOD_SEC = 1.667;
const GOLDEN_ANGLE_DEG = 137.5;
const GOLDEN_RATIO_CONJUGATE = 0.61803398875;
const ORBIT_RADIUS = 6.5;
const BAYER_4X4 = [
  [0, 8, 2, 10],
  [12, 4, 14, 6],
  [3, 11, 1, 9],
  [15, 7, 13, 5],
];

const EFFORT_DITHER_PROFILES: Record<EffortDitherLevel, EffortDitherProfile> = {
  low: {
    level: "low",
    fastCount: 4,
    deepCount: 3,
    orbiterCount: 0,
    fastDurationSec: 7.2,
    deepDurationSec: 12.0,
    orbitPeriodSec: 6.4,
  },
  medium: {
    level: "medium",
    fastCount: 12,
    deepCount: 8,
    orbiterCount: 1,
    fastDurationSec: 4.6,
    deepDurationSec: 7.8,
    orbitPeriodSec: 4.0,
  },
  high: {
    level: "high",
    fastCount: 24,
    deepCount: 16,
    orbiterCount: 3,
    fastDurationSec: 2.9,
    deepDurationSec: 5.0,
    orbitPeriodSec: 2.5,
  },
  ultra: {
    level: "ultra",
    fastCount: 38,
    deepCount: 24,
    orbiterCount: 5,
    fastDurationSec: 1.75,
    deepDurationSec: 3.2,
    orbitPeriodSec: 1.6,
  },
};

const EFFORT_RATIO_STOPS: ReadonlyArray<{ ratio: number; level: EffortDitherLevel }> = [
  { ratio: 0, level: "low" },
  { ratio: 0.35, level: "medium" },
  { ratio: 0.7, level: "high" },
  { ratio: 1, level: "ultra" },
];

function lerp(start: number, end: number, t: number): number {
  return start + (end - start) * t;
}

export function resolveEffortDitherLevel(ratio: number): EffortDitherLevel {
  if (ratio >= 0.88) {
    return "ultra";
  }
  if (ratio >= 0.62) {
    return "high";
  }
  if (ratio >= 0.28) {
    return "medium";
  }
  return "low";
}

export function getEffortDitherProfile(level: EffortDitherLevel): EffortDitherProfile {
  return EFFORT_DITHER_PROFILES[level];
}

export function getEffortDitherProfileForRatio(ratio: number): EffortDitherProfile {
  const clamped = Number.isFinite(ratio) ? Math.max(0, Math.min(1, ratio)) : 0;
  for (let index = 0; index < EFFORT_RATIO_STOPS.length - 1; index += 1) {
    const startStop = EFFORT_RATIO_STOPS[index]!;
    const endStop = EFFORT_RATIO_STOPS[index + 1]!;
    if (clamped <= endStop.ratio) {
      const span = endStop.ratio - startStop.ratio;
      const t = span > 0 ? (clamped - startStop.ratio) / span : 0;
      const startProfile = EFFORT_DITHER_PROFILES[startStop.level];
      const endProfile = EFFORT_DITHER_PROFILES[endStop.level];
      return {
        level: resolveEffortDitherLevel(clamped),
        fastCount: Math.round(lerp(startProfile.fastCount, endProfile.fastCount, t)),
        deepCount: Math.round(lerp(startProfile.deepCount, endProfile.deepCount, t)),
        orbiterCount: Math.round(lerp(startProfile.orbiterCount, endProfile.orbiterCount, t)),
        fastDurationSec: Number(lerp(startProfile.fastDurationSec, endProfile.fastDurationSec, t).toFixed(3)),
        deepDurationSec: Number(lerp(startProfile.deepDurationSec, endProfile.deepDurationSec, t).toFixed(3)),
        orbitPeriodSec: Number(lerp(startProfile.orbitPeriodSec, endProfile.orbitPeriodSec, t).toFixed(3)),
      };
    }
  }
  return EFFORT_DITHER_PROFILES.ultra;
}

function mulberry32(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let mixed = Math.imul(state ^ (state >>> 15), 1 | state);
    mixed = (mixed + Math.imul(mixed ^ (mixed >>> 7), 61 | mixed)) ^ mixed;
    return ((mixed ^ (mixed >>> 14)) >>> 0) / 4294967296;
  };
}

function bayerThreshold(col: number, row: number): number {
  const rowValues = BAYER_4X4[((row % 4) + 4) % 4];
  const cell = rowValues ? rowValues[((col % 4) + 4) % 4] : undefined;
  return ((cell ?? 0) + 0.5) / 16;
}

// Low-discrepancy rank assignment spreads visible streaks evenly across the full width at Low/Medium.
function buildSpreadRanks(count: number): number[] {
  const indices = Array.from({ length: count }, (_, index) => ({
    index,
    key: (index * GOLDEN_RATIO_CONJUGATE) % 1,
  }));
  indices.sort((left, right) => left.key - right.key);
  const ranks = new Array<number>(count).fill(0);
  indices.forEach((entry, rank) => {
    ranks[entry.index] = rank;
  });
  return ranks;
}

function buildOrbiterPhaseFraction(index: number): number {
  return Number((-(((index * GOLDEN_ANGLE_DEG) % 360) / 360)).toFixed(4));
}

function buildOrbiterDelaySec(index: number): number {
  const phaseFraction = ((index * GOLDEN_ANGLE_DEG) % 360) / 360;
  return Number((-(phaseFraction * ORBIT_PERIOD_SEC)).toFixed(3));
}

function buildTrailSegments(
  depth: "fast" | "deep",
  headSize: 1 | 1.5,
  length: number,
  baseOpacity: number,
): DitherTrailSegment[] {
  const fastOpacities = [0.62, 0.42, 0.26, 0.15, 0.08, 0.05];
  const deepOpacities = [0.36, 0.2, 0.1];
  const ramp = depth === "fast" ? fastOpacities : deepOpacities;
  const segments: DitherTrailSegment[] = [];

  for (let step = 0; step < length; step += 1) {
    const height = step === 0 && headSize === 1.5 ? 1.5 : 1;
    const width = step >= 3 ? 1.5 : 1.25;
    const opacityScale = ramp[step] ?? ramp[ramp.length - 1] ?? 0.05;
    const opacity = Number(Math.max(0.04, Math.min(0.95, baseOpacity * opacityScale)).toFixed(3));
    const dy = headSize === 1.5 && height === 1 ? 0.25 : 0;

    segments.push({
      dx: (step + 1) * 2,
      dy,
      width,
      height,
      opacity,
    });
  }

  return segments;
}

function buildStreaks(
  count: number,
  depth: "fast" | "deep",
  seedOffset: number,
  seed: number,
): DitherStreak[] {
  const random = mulberry32(seed + seedOffset);
  const spreadRanks = buildSpreadRanks(count);
  const streaks: DitherStreak[] = [];
  const laneWidth = (COSMOS_WIDTH - 6) / count;

  for (let index = 0; index < count; index += 1) {
    let placedX = 3 + index * laneWidth + random() * laneWidth;
    let placedY = 3 + random() * (COSMOS_HEIGHT - 6);

    for (let attempt = 0; attempt < 8; attempt += 1) {
      const candidateX = Math.round(3 + index * laneWidth + random() * laneWidth);
      const candidateY = Math.round(3 + random() * (COSMOS_HEIGHT - 6));
      const threshold = bayerThreshold(candidateX, candidateY);
      if (attempt < 5 && random() < threshold * 0.4) {
        continue;
      }
      placedX = candidateX;
      placedY = candidateY;
      break;
    }

    const clampedX = Math.max(2, Math.min(COSMOS_WIDTH - 2, Math.round(placedX)));
    const clampedY = Math.max(2.5, Math.min(COSMOS_HEIGHT - 3.5, placedY));
    const tone: DitherTone =
      depth === "fast" && random() < 0.35
        ? "warm"
        : depth === "deep" && random() < 0.2
          ? "warm"
          : "fg";
    const headSize: 1 | 1.5 = depth === "fast" && random() < 0.55 ? 1.5 : 1;
    const opacity =
      depth === "fast"
        ? Number((0.68 + random() * 0.3).toFixed(2))
        : Number((0.36 + random() * 0.24).toFixed(2));
    const trailLength =
      depth === "fast"
        ? 4 + Math.floor(random() * 3)
        : 2 + Math.floor(random() * 2);
    const twinkleDurationSec = Number((2.0 + random() * 2.2).toFixed(2));
    const twinkleDelaySec = Number((-random() * 4.2).toFixed(2));

    streaks.push({
      id: index,
      rank: spreadRanks[index] ?? index,
      x: clampedX,
      y: clampedY,
      headSize,
      depth,
      tone,
      opacity,
      twinkleDelaySec,
      twinkleDurationSec,
      trail: buildTrailSegments(depth, headSize, trailLength, opacity),
    });
  }

  return streaks;
}

function buildSparkOrbiters(): DitherSparkOrbiter[] {
  const centers = [38, 96, 154, 212, 266];
  // Balance visible orbiters around the middle as effort ramps up from low to ultra.
  const ranks = [1, 3, 0, 4, 2];
  return centers.map((cx, index) => ({
    id: `spark-${index}`,
    rank: ranks[index] ?? index,
    cx,
    cy: COSMOS_HEIGHT / 2,
    orbitRadius: ORBIT_RADIUS,
    orbitPeriodSec: ORBIT_PERIOD_SEC,
    phaseFraction: buildOrbiterPhaseFraction(index),
    delaySec: buildOrbiterDelaySec(index),
    size: index % 2 === 0 ? 1.5 : 2,
    tone: index >= 3 || index === 1 ? "warm" : "fg",
  }));
}

// Generates a deterministic 304x24 pure pixel-dither flying cosmos: right-to-left
// parallax streaks with long Bayer-stepped fading wakes plus five tiny orbiting dither specks.
export function buildDitherCosmos(seed = 2026): DitherCosmos {
  return {
    width: COSMOS_WIDTH,
    height: COSMOS_HEIGHT,
    fastStreaks: buildStreaks(38, "fast", 0, seed),
    deepStreaks: buildStreaks(24, "deep", 7919, seed),
    orbiters: buildSparkOrbiters(),
  };
}
