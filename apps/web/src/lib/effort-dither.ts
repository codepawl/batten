export type EffortLevelIndex = 0 | 1 | 2 | 3;

export interface EffortWaveCell {
  x: number;
  y: number;
  size: number;
  opacity: number;
  tone: "fg" | "warm";
}

export interface EffortWaveGrid {
  width: number;
  height: number;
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
const GRID_PITCH_PX = 3.5;

const BAYER_4X4 = [
  [0, 8, 2, 10],
  [12, 4, 14, 6],
  [3, 11, 1, 9],
  [15, 7, 13, 5],
];

const FILL_WIDTH_BY_LEVEL: Record<EffortLevelIndex, number> = {
  0: 28,
  1: 118,
  2: 208,
  3: 296,
};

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

export function buildEffortWaveCells(level: EffortLevelIndex): EffortWaveGrid {
  const width = FILL_WIDTH_BY_LEVEL[level];
  if (level === 0) {
    return { width, height: TRACK_HEIGHT_PX, cells: [] };
  }

  const risePower = level === 1 ? 1.55 : level === 2 ? 1.25 : 1.05;
  const crestScale = level === 1 ? 0.58 : level === 2 ? 0.86 : 1.08;
  const waveFreq = level === 1 ? 1.6 : level === 2 ? 2.1 : 2.6;
  const waveAmp = level === 1 ? 0.14 : level === 2 ? 0.16 : 0.14;
  const phase = level === 1 ? 0.35 : level === 2 ? 0.7 : 0.25;
  const levelGain = level === 1 ? 0.72 : level === 2 ? 0.94 : 1.08;

  const columns = Math.floor((width - 2) / GRID_PITCH_PX);
  const rows = Math.floor((TRACK_HEIGHT_PX - 2) / GRID_PITCH_PX);
  const cells: EffortWaveCell[] = [];

  for (let col = 0; col <= columns; col += 1) {
    const centerX = 2 + col * GRID_PITCH_PX;
    if (centerX > width - 2) {
      continue;
    }
    const normalizedX = width > 0 ? clamp01(centerX / width) : 0;
    const waveRise = Math.pow(normalizedX, risePower);
    const waveOscillation =
      Math.sin(normalizedX * Math.PI * waveFreq + phase) * waveAmp * normalizedX;
    const waveCrest = clamp01(waveRise * crestScale + waveOscillation);

    for (let row = 0; row <= rows; row += 1) {
      const centerY = 2 + row * GRID_PITCH_PX;
      if (centerY > TRACK_HEIGHT_PX - 2) {
        continue;
      }
      const fromBottom = 1 - centerY / TRACK_HEIGHT_PX;
      const band = clamp01((waveCrest - fromBottom + 0.28) / 0.55);
      const density = clamp01(band * (0.12 + 0.88 * waveRise) * levelGain);
      const bayerRow = BAYER_4X4[row & 3]!;
      const bayerThreshold = (bayerRow[col & 3]! + 0.5) / 16;

      if (density <= bayerThreshold) {
        continue;
      }

      const size = Number((1.45 + density * 0.95).toFixed(2));
      const opacity = Number(Math.min(0.96, 0.28 + density * 0.66).toFixed(2));
      const tone: "fg" | "warm" =
        level === 3 && normalizedX > 0.56 && density > 0.52 ? "warm" : "fg";

      cells.push({
        x: Number((centerX - size / 2).toFixed(2)),
        y: Number((centerY - size / 2).toFixed(2)),
        size,
        opacity,
        tone,
      });
    }
  }

  return { width, height: TRACK_HEIGHT_PX, cells };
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
