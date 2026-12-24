export type EffortLevelIndex = 0 | 1 | 2 | 3;

export interface EffortWaveCell {
  col: number;
  row: number;
  centerX: number;
  centerY: number;
  x: number;
  y: number;
  size: number;
  opacity: number;
  tone: "fg" | "warm";
}

export interface EffortWaveGrid {
  width: number;
  height: number;
  fillEdgeX: number;
  cells: EffortWaveCell[];
}

export type EffortBurstKind = "line" | "square" | "dot";
export type EffortBurstTone = "fg" | "muted" | "warn";

export interface EffortBurstParticle {
  id: number;
  kind: EffortBurstKind;
  tone: EffortBurstTone;
  angleDeg: number;
  startPx: number;
  distPx: number;
  driftPx: number;
  sizePx: number;
  lengthPx: number;
  delayMs: number;
  durationMs: number;
  spinDeg: number;
}

const TRACK_HEIGHT_PX = 28;
const THUMB_DIAMETER_PX = 28;
const THUMB_RADIUS_PX = 11;
const THUMB_HALO_RADIUS_PX = 14.5;
const DEFAULT_TRACK_WIDTH_PX = 296;
const GRID_PITCH_PX = 3.5;

const BAYER_4X4 = [
  [0, 8, 2, 10],
  [12, 4, 14, 6],
  [3, 11, 1, 9],
  [15, 7, 13, 5],
];

function clamp01(value: number): number {
  if (value <= 0) {
    return 0;
  }
  if (value >= 1) {
    return 1;
  }
  return value;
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

// Stationary world-space Bayer 4x4 halftone lattice:
// Every (col, row) stays anchored at a fixed track coordinate so dragging unveils
// and transforms pixels in place without stretching the pattern.
export function buildEffortWaveCells(
  progress: number,
  trackWidth = DEFAULT_TRACK_WIDTH_PX,
  phaseRad = 0,
): EffortWaveGrid {
  const safeWidth = Math.max(THUMB_DIAMETER_PX, Math.round(trackWidth));
  const clampedProgress = clamp01(progress);
  const fillEdgeX = THUMB_DIAMETER_PX + (safeWidth - THUMB_DIAMETER_PX) * clampedProgress;

  if (clampedProgress <= 0.05) {
    return { width: safeWidth, height: TRACK_HEIGHT_PX, fillEdgeX, cells: [] };
  }

  const energy = clamp01((clampedProgress - 0.05) / 0.95);
  const ceilingScale = 0.26 + Math.pow(energy, 0.95) * 0.78;
  const thumbCenterX = fillEdgeX - THUMB_DIAMETER_PX / 2;
  const thumbCenterY = TRACK_HEIGHT_PX / 2;
  const visibleSpan = Math.max(THUMB_DIAMETER_PX, thumbCenterX - THUMB_RADIUS_PX);
  const columns = Math.floor((safeWidth - 2) / GRID_PITCH_PX);
  const rows = Math.floor((TRACK_HEIGHT_PX - 2) / GRID_PITCH_PX);
  const cells: EffortWaveCell[] = [];

  for (let col = 0; col <= columns; col += 1) {
    const centerX = 2 + col * GRID_PITCH_PX;
    if (centerX > thumbCenterX - 1) {
      break;
    }
    const globalX = clamp01(centerX / safeWidth);
    const localX = clamp01(centerX / visibleSpan);
    const waveRise = Math.pow(localX, 1.3 - energy * 0.22);
    const waveOscillation =
      Math.sin(globalX * Math.PI * 2.8 - phaseRad + 0.3) *
      (0.06 + energy * 0.035) *
      ceilingScale *
      localX;
    const localCrest = clamp01((0.2 + 0.8 * waveRise) * ceilingScale + waveOscillation);

    for (let row = 0; row <= rows; row += 1) {
      const centerY = 2 + row * GRID_PITCH_PX;
      if (centerY > TRACK_HEIGHT_PX - 2) {
        continue;
      }
      if (Math.hypot(centerX - thumbCenterX, centerY - thumbCenterY) < THUMB_HALO_RADIUS_PX + 1.2) {
        continue;
      }
      const fromBottom = 1 - centerY / TRACK_HEIGHT_PX;
      if (fromBottom > localCrest) {
        continue;
      }
      const normalizedHeight = localCrest > 0.001 ? fromBottom / localCrest : 1;
      const verticalFade = Math.pow(clamp01(1 - normalizedHeight * 0.72), 0.62);
      const horizontalGain = 0.24 + 0.76 * Math.pow(localX, 0.88);
      const phaseShimmer =
        phaseRad === 0
          ? 0
          : Math.sin(globalX * Math.PI * 4.4 - phaseRad * 1.35 + row * 0.55) *
            (0.045 + energy * 0.04);
      const density = clamp01(
        verticalFade * horizontalGain * (0.6 + energy * 0.54) + phaseShimmer,
      );
      const bayerRow = BAYER_4X4[row & 3]!;
      const bayerThreshold = (bayerRow[col & 3]! + 0.5) / 16;

      if (density <= bayerThreshold) {
        continue;
      }

      const size = Number((1.45 + density * 0.92).toFixed(2));
      const opacity = Number(Math.min(0.96, 0.28 + density * 0.66).toFixed(2));
      const warmThreshold = 0.58 - Math.max(0, clampedProgress - 0.72) * 0.52;
      const tone: "fg" | "warm" =
        clampedProgress >= 0.72 && globalX > 0.54 && density > warmThreshold ? "warm" : "fg";

      cells.push({
        col,
        row,
        centerX,
        centerY,
        x: Number((centerX - size / 2).toFixed(2)),
        y: Number((centerY - size / 2).toFixed(2)),
        size,
        opacity,
        tone,
      });
    }
  }

  return { width: safeWidth, height: TRACK_HEIGHT_PX, fillEdgeX, cells };
}

export function generateEffortBurstParticles(seed: number): EffortBurstParticle[] {
  const random = mulberry32(seed);
  const count = 16;
  const particles: EffortBurstParticle[] = [];
  const lineAngles: number[] = [];

  for (let index = 0; index < count; index += 1) {
    const kindRoll = random();
    const kind: EffortBurstKind =
      index < 5
        ? "line"
        : index < 11
          ? "square"
          : index < 16 && kindRoll < 0.3
            ? "line"
            : "dot";

    // Organic non-uniform scatter across the right hemisphere (-86deg..+86deg),
    // keeping elongated line streaks separated by >= 16deg so they never clump.
    let clampedAngle = 0;
    for (let attempt = 0; attempt < 18; attempt += 1) {
      const baseRatio = random();
      const candidate = Number(((baseRatio * 2 - 1) * 84 + (random() - 0.5) * 12).toFixed(1));
      const bounded = Math.max(-90, Math.min(90, candidate));
      clampedAngle = bounded;
      if (
        kind !== "line" ||
        lineAngles.every((existing) => Math.abs(existing - bounded) >= 16)
      ) {
        break;
      }
    }
    if (kind === "line") {
      lineAngles.push(clampedAngle);
    }

    const toneRoll = random();
    const tone: EffortBurstTone =
      toneRoll < 0.44 ? "warn" : toneRoll < 0.8 ? "fg" : "muted";

    const startPx = Number((5 + random() * 4.5).toFixed(1));
    const distPx = Number((13 + random() * 18).toFixed(1));
    const driftPx = Number(((random() - 0.5) * 9).toFixed(1));
    const sizePx =
      kind === "square"
        ? Number((1.9 + random() * 1.15).toFixed(2))
        : kind === "dot"
          ? Number((1.75 + random() * 0.95).toFixed(2))
          : 1.25;
    const lengthPx = kind === "line" ? Number((4.5 + random() * 4.5).toFixed(1)) : sizePx;
    const delayMs = Math.round(random() * 60);
    const durationMs = Math.round(300 + random() * 220);
    const spinDeg = kind === "square" ? Math.round((random() - 0.5) * 110) : 0;

    particles.push({
      id: index,
      kind,
      tone,
      angleDeg: clampedAngle,
      startPx,
      distPx,
      driftPx,
      sizePx,
      lengthPx,
      delayMs,
      durationMs,
      spinDeg,
    });
  }

  return particles;
}
