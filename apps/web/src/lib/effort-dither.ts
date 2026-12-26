export interface EffortSparkle {
  id: number;
  xPct: number;
  yPct: number;
  sizePx: number;
  opacity: number;
  durationSec: number;
  delaySec: number;
  driftXPx: number;
  driftYPx: number;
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

// Deterministic starlight points placed across the full track width (xPct 3..94)
// so the active pill fill clips and reveals them smoothly without stretching.
export function buildEffortSparkles(count = 26, seed = 2026): EffortSparkle[] {
  const safeCount = Math.max(0, Math.round(count));
  if (safeCount === 0) {
    return [];
  }
  const random = mulberry32(seed);
  const sparkles: EffortSparkle[] = [];
  const laneWidth = 91 / safeCount;

  for (let index = 0; index < safeCount; index += 1) {
    const xBase = 3 + index * laneWidth;
    const xPct = Number(Math.max(3, Math.min(94, xBase + random() * laneWidth * 0.9)).toFixed(2));
    const yPct = Number((16 + random() * 68).toFixed(2));
    const sizePx = Number((1.5 + random() * 1.3).toFixed(2));
    const opacity = Number((0.45 + random() * 0.5).toFixed(2));
    const durationSec = Number((2.6 + random() * 2.2).toFixed(2));
    const delaySec = Number((-random() * 4.8).toFixed(2));
    const driftXPx = Number((-3 + random() * 7).toFixed(2));
    const driftYPx = Number((-2.5 + random() * 5).toFixed(2));

    sparkles.push({
      id: index,
      xPct,
      yPct,
      sizePx,
      opacity,
      durationSec,
      delaySec,
      driftXPx,
      driftYPx,
    });
  }

  return sparkles;
}
