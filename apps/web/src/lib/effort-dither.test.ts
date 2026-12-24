import { describe, expect, it } from "bun:test";
import { buildEffortWaveCells, generateEffortBurstParticles } from "./effort-dither";

describe("effort-dither wave generator", () => {
  it("returns empty cells for Low and rises monotonically from Medium to Max", () => {
    const low = buildEffortWaveCells(0);
    const medium = buildEffortWaveCells(1);
    const high = buildEffortWaveCells(2);
    const max = buildEffortWaveCells(3);

    expect(low.cells).toHaveLength(0);
    expect(medium.cells.length).toBeGreaterThan(0);
    expect(high.cells.length).toBeGreaterThan(medium.cells.length);
    expect(max.cells.length).toBeGreaterThan(high.cells.length);
  });

  it("concentrates dither wave density on the right half (low-to-high rising wave)", () => {
    for (const level of [1, 2, 3] as const) {
      const wave = buildEffortWaveCells(level);
      const midpoint = wave.width / 2;
      const leftCount = wave.cells.filter((cell) => cell.x < midpoint).length;
      const rightCount = wave.cells.filter((cell) => cell.x >= midpoint).length;
      expect(rightCount).toBeGreaterThan(leftCount);
    }

    const max = buildEffortWaveCells(3);
    const warmCells = max.cells.filter((cell) => cell.tone === "warm");
    expect(warmCells.length).toBeGreaterThan(0);
    expect(warmCells.every((cell) => cell.x > max.width * 0.5)).toBe(true);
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
