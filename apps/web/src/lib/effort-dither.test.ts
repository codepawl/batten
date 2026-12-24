import { describe, expect, it } from "bun:test";
import { buildEffortWaveCells, generateEffortBurstParticles } from "./effort-dither";

describe("effort-dither stationary world-space wave generator", () => {
  it("returns empty cells at Low and grows monotonically with continuous progress", () => {
    const low = buildEffortWaveCells(0, 296);
    const medium = buildEffortWaveCells(1 / 3, 296);
    const high = buildEffortWaveCells(2 / 3, 296);
    const max = buildEffortWaveCells(1, 296);

    expect(low.cells).toHaveLength(0);
    expect(medium.cells.length).toBeGreaterThan(0);
    expect(high.cells.length).toBeGreaterThan(medium.cells.length);
    expect(max.cells.length).toBeGreaterThan(high.cells.length);
  });

  it("keeps lit cell world coordinates stationary as progress grows (no dough stretching)", () => {
    const mid = buildEffortWaveCells(0.67, 296);
    const later = buildEffortWaveCells(0.78, 296);
    const full = buildEffortWaveCells(1, 296);

    const byKeyLater = new Map(later.cells.map((cell) => [`${cell.col}:${cell.row}`, cell]));
    const byKeyFull = new Map(full.cells.map((cell) => [`${cell.col}:${cell.row}`, cell]));

    for (const cell of mid.cells.slice(0, 20)) {
      const key = `${cell.col}:${cell.row}`;
      const matchLater = byKeyLater.get(key);
      const matchFull = byKeyFull.get(key);
      if (matchLater) {
        expect(matchLater.centerX).toBe(cell.centerX);
        expect(matchLater.centerY).toBe(cell.centerY);
      }
      if (matchFull) {
        expect(matchFull.centerX).toBe(cell.centerX);
        expect(matchFull.centerY).toBe(cell.centerY);
      }
    }
    expect(later.width).toBe(296);
    expect(full.width).toBe(296);
  });

  it("concentrates wave density on the right half and shifts Max crest to warm gold", () => {
    for (const progress of [1 / 3, 2 / 3, 1]) {
      const wave = buildEffortWaveCells(progress, 296);
      const midpoint = wave.fillEdgeX / 2;
      const leftCount = wave.cells.filter((cell) => cell.centerX < midpoint).length;
      const rightCount = wave.cells.filter((cell) => cell.centerX >= midpoint).length;
      expect(rightCount).toBeGreaterThan(leftCount);
    }

    const max = buildEffortWaveCells(1, 296);
    const warmCells = max.cells.filter((cell) => cell.tone === "warm");
    expect(warmCells.length).toBeGreaterThan(0);
    expect(warmCells.every((cell) => cell.centerX > max.width * 0.5)).toBe(true);
  });

  it("keeps every dither cell clear of the white circular thumb knob and its halo ring", () => {
    for (const progress of [1 / 3, 0.5, 2 / 3, 0.85, 1]) {
      const wave = buildEffortWaveCells(progress, 296);
      const thumbCenterX = wave.fillEdgeX - 14;
      const thumbCenterY = 14;
      for (const cell of wave.cells) {
        expect(cell.centerX).toBeLessThan(thumbCenterX);
        const distance = Math.hypot(cell.centerX - thumbCenterX, cell.centerY - thumbCenterY);
        expect(distance).toBeGreaterThanOrEqual(14.5);
        expect(distance - cell.size / 2).toBeGreaterThan(11);
      }
    }
  });

  it("raises vertical dither tiers progressively from floor to ceiling across Low -> Medium -> High -> Max", () => {
    const maxRelativeHeight = (cells: ReturnType<typeof buildEffortWaveCells>["cells"]) =>
      Math.max(...cells.map((cell) => 1 - cell.centerY / 28));

    const medium = buildEffortWaveCells(1 / 3, 296);
    const high = buildEffortWaveCells(2 / 3, 296);
    const max = buildEffortWaveCells(1, 296);

    const mediumHeight = maxRelativeHeight(medium.cells);
    const highHeight = maxRelativeHeight(high.cells);
    const maxHeight = maxRelativeHeight(max.cells);

    expect(mediumHeight).toBeLessThanOrEqual(0.46);
    expect(medium.cells.some((cell) => cell.row === 0 || cell.row === 1)).toBe(false);

    expect(highHeight).toBeGreaterThan(mediumHeight + 0.15);
    expect(highHeight).toBeLessThanOrEqual(0.78);
    expect(high.cells.some((cell) => cell.row === 0)).toBe(false);

    expect(maxHeight).toBeGreaterThanOrEqual(0.88);
    expect(max.cells.some((cell) => cell.row === 0)).toBe(true);
  });

  it("animates wave density smoothly with phaseRad while keeping cell coordinates stationary", () => {
    const frameZero = buildEffortWaveCells(0.8, 296, 0);
    const frameLater = buildEffortWaveCells(0.8, 296, 1.6);

    const signature = (cells: ReturnType<typeof buildEffortWaveCells>["cells"]) =>
      cells.map((cell) => `${cell.col}:${cell.row}:${cell.opacity}`).join("|");
    expect(signature(frameLater.cells)).not.toBe(signature(frameZero.cells));

    const thumbCenterX = frameLater.fillEdgeX - 14;
    for (const cell of frameLater.cells) {
      expect(cell.centerX).toBeCloseTo(2 + cell.col * 3.5, 5);
      expect(cell.centerY).toBeCloseTo(2 + cell.row * 3.5, 5);
      expect(Math.hypot(cell.centerX - thumbCenterX, cell.centerY - 14)).toBeGreaterThanOrEqual(14.5);
    }
  });
});

describe("effort-dither organic burst particles", () => {
  it("generates mixed line, square, and dot particles that vary across seeds", () => {
    const first = generateEffortBurstParticles(101);
    const second = generateEffortBurstParticles(909);

    expect(first).toHaveLength(16);
    expect(new Set(first.map((particle) => particle.kind))).toEqual(
      new Set(["line", "square", "dot"]),
    );
    expect(first.map((particle) => particle.angleDeg)).not.toEqual(
      second.map((particle) => particle.angleDeg),
    );
    expect(first.every((particle) => particle.distPx >= 13 && particle.distPx <= 34)).toBe(true);
  });
});
