export type DitherTone = "fg" | "warm";

export interface DitherStar {
  id: number;
  x: number;
  y: number;
  size: 1 | 1.5;
  layer: 0 | 1 | 2;
  opacity: number;
  tone: DitherTone;
  twinkleDelaySec: number;
  twinkleDurationSec: number;
}

export interface DitherPlanetPixel {
  x: number;
  y: number;
  size: number;
  tone: DitherTone;
  opacity: number;
}

export interface DitherPlanet {
  id: string;
  cx: number;
  cy: number;
  orbitSec: number;
  delaySec: number;
  driftXPx: number;
  driftYPx: number;
  pixels: DitherPlanetPixel[];
}

export interface DitherCosmos {
  width: number;
  height: number;
  stars: DitherStar[];
  planets: DitherPlanet[];
}

const COSMOS_WIDTH = 304;
const COSMOS_HEIGHT = 24;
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

function buildDitherGridPlanet(
  id: string,
  cx: number,
  cy: number,
  pixelSize: number,
  orbitSec: number,
  delaySec: number,
  driftXPx: number,
  driftYPx: number,
  rows: ReadonlyArray<string>,
  tones: Record<string, { tone: DitherTone; opacity: number }>,
): DitherPlanet {
  const pixels: DitherPlanetPixel[] = [];
  const rowCount = rows.length;
  const colCount = rows[0]?.length ?? 0;
  const startX = cx - (colCount * pixelSize) / 2;
  const startY = cy - (rowCount * pixelSize) / 2;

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

  return { id, cx, cy, orbitSec, delaySec, driftXPx, driftYPx, pixels };
}

function buildBayerSpherePlanet(
  id: string,
  cx: number,
  cy: number,
  gridSize: number,
  pixelSize: number,
  orbitSec: number,
  delaySec: number,
  driftXPx: number,
  driftYPx: number,
  baseTone: DitherTone,
  rimTone: DitherTone,
): DitherPlanet {
  const pixels: DitherPlanetPixel[] = [];
  const half = (gridSize - 1) / 2;
  const radius = gridSize / 2;
  const startX = cx - (gridSize * pixelSize) / 2;
  const startY = cy - (gridSize * pixelSize) / 2;

  for (let row = 0; row < gridSize; row += 1) {
    for (let col = 0; col < gridSize; col += 1) {
      const dx = col - half;
      const dy = row - half;
      const dist = Math.hypot(dx, dy);
      if (dist > radius - 0.15) {
        continue;
      }
      const light = Math.max(0, Math.min(1, 0.72 - (dx / radius) * 0.42 - (dy / radius) * 0.42));
      const threshold = bayerThreshold(col, row);
      if (light < threshold * 0.62) {
        continue;
      }
      const isLitRim = dx <= -0.3 && dy <= -0.3;
      const opacity = isLitRim ? 0.96 : light >= threshold ? 0.82 : 0.48;
      pixels.push({
        x: Number((startX + col * pixelSize).toFixed(2)),
        y: Number((startY + row * pixelSize).toFixed(2)),
        size: pixelSize,
        tone: isLitRim ? rimTone : baseTone,
        opacity,
      });
    }
  }

  return { id, cx, cy, orbitSec, delaySec, driftXPx, driftYPx, pixels };
}

function buildPlanets(): DitherPlanet[] {
  const moon = buildDitherGridPlanet(
    "moon",
    42,
    12,
    2,
    9.5,
    -1.4,
    2.0,
    0.9,
    [
      ".##.",
      "###o",
      "##o.",
      ".oo.",
    ],
    {
      "#": { tone: "fg", opacity: 0.94 },
      o: { tone: "fg", opacity: 0.52 },
    },
  );

  const sphere = buildDitherGridPlanet(
    "sphere",
    118,
    12,
    2,
    12,
    -4.2,
    2.4,
    -1.0,
    [
      ".###.",
      "####o",
      "###oo",
      "##oo.",
      ".oo..",
    ],
    {
      "#": { tone: "fg", opacity: 0.94 },
      o: { tone: "fg", opacity: 0.52 },
    },
  );

  const ringed = buildDitherGridPlanet(
    "ringed",
    194,
    12.5,
    2,
    10.5,
    -2.8,
    2.2,
    1.1,
    [
      "...###.ww",
      "..####w..",
      ".w#####o.",
      "ww.##oo..",
      "...ooo...",
    ],
    {
      "#": { tone: "fg", opacity: 0.96 },
      o: { tone: "fg", opacity: 0.54 },
      w: { tone: "warm", opacity: 0.96 },
    },
  );

  const ember = buildBayerSpherePlanet(
    "ember",
    252,
    10.5,
    4,
    2,
    8.5,
    -5.1,
    2.0,
    -0.9,
    "warm",
    "fg",
  );

  return [moon, sphere, ringed, ember];
}

function isNearPlanet(x: number, y: number, planets: ReadonlyArray<DitherPlanet>): boolean {
  for (const planet of planets) {
    const clearX = planet.id === "ringed" ? 16 : 14;
    const clearY = 11;
    if (Math.abs(x - planet.cx) < clearX && Math.abs(y - planet.cy) < clearY) {
      return true;
    }
  }
  return false;
}

// Generates a deterministic 304x24 pixel-dither cosmos with drifting Bayer-shaded
// planets and rising star density from left to right across three parallax layers.
export function buildDitherCosmos(seed = 2026): DitherCosmos {
  const random = mulberry32(seed);
  const planets = buildPlanets();
  const stars: DitherStar[] = [];
  const zones: ReadonlyArray<{ startX: number; endX: number; count: number }> = [
    { startX: 8, endX: 98, count: 10 },
    { startX: 98, endX: 196, count: 18 },
    { startX: 196, endX: 296, count: 26 },
  ];

  let starId = 0;
  for (const zone of zones) {
    const spanX = zone.endX - zone.startX;
    for (let index = 0; index < zone.count; index += 1) {
      let placedX = zone.startX + random() * spanX;
      let placedY = 3 + random() * 18;
      let accepted = false;
      for (let attempt = 0; attempt < 16; attempt += 1) {
        const candidateX = Math.round(zone.startX + random() * spanX);
        const candidateY = Math.round(3 + random() * 18);
        if (isNearPlanet(candidateX, candidateY, planets)) {
          continue;
        }
        const threshold = bayerThreshold(candidateX, candidateY);
        const xProgress = candidateX / COSMOS_WIDTH;
        const densityFloor = 0.16 + xProgress * 0.72;
        if (attempt < 10 && random() + densityFloor * 0.45 < threshold * 0.6) {
          continue;
        }
        placedX = candidateX;
        placedY = candidateY;
        accepted = true;
        break;
      }
      if (!accepted) {
        placedX = Math.round(placedX);
        placedY = Math.round(placedY);
        if (isNearPlanet(placedX, placedY, planets)) {
          placedY = placedY < COSMOS_HEIGHT / 2 ? 2 : COSMOS_HEIGHT - 3;
        }
      }

      const clampedX = Math.max(6, Math.min(COSMOS_WIDTH - 6, placedX));
      const clampedY = Math.max(2, Math.min(COSMOS_HEIGHT - 3, placedY));
      const layer = (starId % 3) as 0 | 1 | 2;
      const tone: DitherTone =
        clampedX > 180 && random() < (clampedX > 228 ? 0.56 : 0.34) ? "warm" : "fg";
      const size: 1 | 1.5 = random() < 0.34 ? 1.5 : 1;
      const opacity = Number((layer === 0 ? 0.42 + random() * 0.25 : 0.62 + random() * 0.34).toFixed(2));
      const twinkleDurationSec = Number((2.4 + random() * 2.4).toFixed(2));
      const twinkleDelaySec = Number((-random() * 4.8).toFixed(2));

      stars.push({
        id: starId,
        x: clampedX,
        y: clampedY,
        size,
        layer,
        opacity,
        tone,
        twinkleDelaySec,
        twinkleDurationSec,
      });
      starId += 1;
    }
  }

  return {
    width: COSMOS_WIDTH,
    height: COSMOS_HEIGHT,
    stars,
    planets,
  };
}
