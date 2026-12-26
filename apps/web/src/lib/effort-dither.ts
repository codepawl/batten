export type DitherTone = "fg" | "warm";

export interface DitherStreamStar {
  id: number;
  x: number;
  y: number;
  size: 1 | 1.5;
  depth: "fast" | "deep";
  opacity: number;
  tone: DitherTone;
  twinkleDelaySec: number;
  twinkleDurationSec: number;
}

export interface DitherOrbiterPixel {
  x: number;
  y: number;
  size: number;
  tone: DitherTone;
  opacity: number;
}

export interface DitherOrbiter {
  id: string;
  cx: number;
  cy: number;
  orbitRadius: number;
  orbitPeriodSec: number;
  delaySec: number;
  pixels: DitherOrbiterPixel[];
}

export interface DitherCosmos {
  width: number;
  height: number;
  fastStars: DitherStreamStar[];
  deepStars: DitherStreamStar[];
  orbiters: DitherOrbiter[];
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

function buildCenteredSpritePixels(
  rows: ReadonlyArray<string>,
  pixelSize: number,
  tones: Record<string, { tone: DitherTone; opacity: number }>,
): DitherOrbiterPixel[] {
  const pixels: DitherOrbiterPixel[] = [];
  const rowCount = rows.length;
  const colCount = rows[0]?.length ?? 0;
  const startX = -(colCount * pixelSize) / 2;
  const startY = -(rowCount * pixelSize) / 2;

  for (let row = 0; row < rowCount; row += 1) {
    const line = rows[row];
    if (!line) {
      continue;
    }
    for (let col = 0; col < line.length; col += 1) {
      const symbol = line[col];
      if (!symbol) {
        continue;
      }
      const spec = tones[symbol];
      if (!spec) {
        continue;
      }
      pixels.push({
        x: Number((startX + col * pixelSize).toFixed(2)),
        y: Number((startY + row * pixelSize).toFixed(2)),
        size: pixelSize,
        tone: spec.tone,
        opacity: spec.opacity,
      });
    }
  }

  return pixels;
}

function buildOrbiterDelaySec(index: number): number {
  const phaseFraction = ((index * GOLDEN_ANGLE_DEG) % 360) / 360;
  return Number((-(phaseFraction * ORBIT_PERIOD_SEC)).toFixed(3));
}

function buildOrbiters(): DitherOrbiter[] {
  const specs: ReadonlyArray<{
    id: string;
    cx: number;
    pixelSize: number;
    rows: ReadonlyArray<string>;
    tones: Record<string, { tone: DitherTone; opacity: number }>;
  }> = [
    {
      id: "moon",
      cx: 38,
      pixelSize: 1.5,
      rows: [
        ".##",
        "##o",
        ".o.",
      ],
      tones: {
        "#": { tone: "fg", opacity: 0.96 },
        o: { tone: "fg", opacity: 0.56 },
      },
    },
    {
      id: "sphere",
      cx: 96,
      pixelSize: 1.5,
      rows: [
        ".##.",
        "###o",
        "##oo",
        ".oo.",
      ],
      tones: {
        "#": { tone: "fg", opacity: 0.96 },
        o: { tone: "fg", opacity: 0.54 },
      },
    },
    {
      id: "ringed",
      cx: 154,
      pixelSize: 1.5,
      rows: [
        "..##w",
        ".w##.",
        "w.oo.",
      ],
      tones: {
        "#": { tone: "fg", opacity: 0.96 },
        o: { tone: "fg", opacity: 0.56 },
        w: { tone: "warm", opacity: 0.98 },
      },
    },
    {
      id: "ember",
      cx: 212,
      pixelSize: 1.5,
      rows: [
        ".#w.",
        "#wwr",
        "wwrr",
        ".rr.",
      ],
      tones: {
        "#": { tone: "fg", opacity: 0.98 },
        w: { tone: "warm", opacity: 0.96 },
        r: { tone: "warm", opacity: 0.56 },
      },
    },
    {
      id: "star",
      cx: 266,
      pixelSize: 1.5,
      rows: [
        ".w.",
        "w#w",
        ".w.",
      ],
      tones: {
        "#": { tone: "fg", opacity: 1 },
        w: { tone: "warm", opacity: 0.92 },
      },
    },
  ];

  return specs.map((spec, index) => ({
    id: spec.id,
    cx: spec.cx,
    cy: COSMOS_HEIGHT / 2,
    orbitRadius: ORBIT_RADIUS,
    orbitPeriodSec: ORBIT_PERIOD_SEC,
    delaySec: buildOrbiterDelaySec(index),
    pixels: buildCenteredSpritePixels(spec.rows, spec.pixelSize, spec.tones),
  }));
}

function buildStreamStars(
  count: number,
  depth: "fast" | "deep",
  seedOffset: number,
  seed: number,
): DitherStreamStar[] {
  const random = mulberry32(seed + seedOffset);
  const stars: DitherStreamStar[] = [];
  const laneWidth = (COSMOS_WIDTH - 8) / count;

  for (let index = 0; index < count; index += 1) {
    let placedX = 4 + index * laneWidth + random() * laneWidth;
    let placedY = 3 + random() * (COSMOS_HEIGHT - 6);

    for (let attempt = 0; attempt < 8; attempt += 1) {
      const candidateX = Math.round(4 + index * laneWidth + random() * laneWidth);
      const candidateY = Math.round(3 + random() * (COSMOS_HEIGHT - 6));
      const threshold = bayerThreshold(candidateX, candidateY);
      if (attempt < 5 && random() < threshold * 0.45) {
        continue;
      }
      placedX = candidateX;
      placedY = candidateY;
      break;
    }

    const clampedX = Math.max(4, Math.min(COSMOS_WIDTH - 4, Math.round(placedX)));
    const clampedY = Math.max(3, Math.min(COSMOS_HEIGHT - 4, Math.round(placedY)));
    const tone: DitherTone =
      depth === "fast" && random() < 0.3
        ? "warm"
        : depth === "deep" && random() < 0.14
          ? "warm"
          : "fg";
    const size: 1 | 1.5 = depth === "fast" && random() < 0.42 ? 1.5 : 1;
    const opacity =
      depth === "fast"
        ? Number((0.55 + random() * 0.4).toFixed(2))
        : Number((0.28 + random() * 0.24).toFixed(2));
    const twinkleDurationSec = Number((2.2 + random() * 2.3).toFixed(2));
    const twinkleDelaySec = Number((-random() * 4.5).toFixed(2));

    stars.push({
      id: index,
      x: clampedX,
      y: clampedY,
      size,
      depth,
      opacity,
      tone,
      twinkleDelaySec,
      twinkleDurationSec,
    });
  }

  return stars;
}

// Generates a deterministic 304x24 pixel-dither cosmos combining a fast right-to-left
// parallax star stream (1.90s loop) with 5 golden-angle CCW orbiting pixel sprites (1.667s).
export function buildDitherCosmos(seed = 2026): DitherCosmos {
  return {
    width: COSMOS_WIDTH,
    height: COSMOS_HEIGHT,
    fastStars: buildStreamStars(26, "fast", 0, seed),
    deepStars: buildStreamStars(14, "deep", 7919, seed),
    orbiters: buildOrbiters(),
  };
}
