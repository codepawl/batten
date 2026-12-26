import { describe, expect, test } from "bun:test";
import { buildDitherCosmos } from "./effort-dither";

describe("effort-dither cosmos", () => {
  test("produces deterministic cosmos geometry for the same seed", () => {
    const first = buildDitherCosmos(2026);
    const second = buildDitherCosmos(2026);
    const other = buildDitherCosmos(999);

    expect(first).toEqual(second);
    expect(first.stars).not.toEqual(other.stars);
    expect(first.width).toBe(304);
    expect(first.height).toBe(24);
  });

  test("generates four distinct non-overlapping pixel planets inside bounds", () => {
    const cosmos = buildDitherCosmos(2026);
    expect(cosmos.planets).toHaveLength(4);

    for (let index = 0; index < cosmos.planets.length; index += 1) {
      const planet = cosmos.planets[index];
      expect(planet.pixels.length).toBeGreaterThanOrEqual(4);
      expect(planet.cy).toBeGreaterThanOrEqual(8);
      expect(planet.cy).toBeLessThanOrEqual(16);

      for (const pixel of planet.pixels) {
        expect(pixel.x).toBeGreaterThanOrEqual(0);
        expect(pixel.x + pixel.size).toBeLessThanOrEqual(cosmos.width);
        expect(pixel.y).toBeGreaterThanOrEqual(0);
        expect(pixel.y + pixel.size).toBeLessThanOrEqual(cosmos.height);
      }

      if (index > 0) {
        const previous = cosmos.planets[index - 1];
        expect(planet.cx - previous.cx).toBeGreaterThanOrEqual(48);
      }
    }

    const ringed = cosmos.planets.find((planet) => planet.id === "ringed");
    expect(ringed?.pixels.some((pixel) => pixel.tone === "warm")).toBe(true);
    expect(ringed?.pixels.some((pixel) => pixel.tone === "fg")).toBe(true);
  });

  test("ramps star density from left to right with fg and warm tones across parallax layers", () => {
    const cosmos = buildDitherCosmos(2026);
    const leftCount = cosmos.stars.filter((star) => star.x < 100).length;
    const middleCount = cosmos.stars.filter((star) => star.x >= 100 && star.x < 196).length;
    const rightCount = cosmos.stars.filter((star) => star.x >= 196).length;

    expect(leftCount).toBeLessThan(middleCount);
    expect(middleCount).toBeLessThan(rightCount);
    expect(cosmos.stars.some((star) => star.tone === "fg")).toBe(true);
    expect(cosmos.stars.some((star) => star.tone === "warm")).toBe(true);
    expect(cosmos.stars.every((star) => star.x <= 180 ? star.tone === "fg" : true)).toBe(true);
    expect(new Set(cosmos.stars.map((star) => star.layer))).toEqual(new Set([0, 1, 2]));
  });
});
