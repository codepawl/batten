export type DitherTone = "fg" | "warm";

export interface DitherTrailSegment {
  dx: number;
  dy: number;
  width: number;
  height: number;
  opacity: number;
}

export interface DitherStreak {
  id: number;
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
  cx: number;
  cy: number;
  orbitRadius: number;
  orbitPeriodSec: number;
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
const ORBIT_RADIUS = 6.5;
const BAYER_4X4 = [
  [0, 8, 2, 10],
  [12, 4, 14, 6],
  [3, 11, 1, 9],
  [15, 7, 13, 5],
];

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
  return centers.map((cx, index) => ({
    id: `spark-${index}`,
    cx,
    cy: COSMOS_HEIGHT / 2,
    orbitRadius: ORBIT_RADIUS,
    orbitPeriodSec: ORBIT_PERIOD_SEC,
    delaySec: buildOrbiterDelaySec(index),
    size: index % 2 === 0 ? 1.5 : 2,
    tone: index >= 3 || index === 1 ? "warm" : "fg",
  }));
}

// Generates a deterministic 304x24 pure pixel-dither flying cosmos: dense right-to-left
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
