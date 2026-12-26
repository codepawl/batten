import { describe, expect, test } from "bun:test";
import { buildDitherCosmos } from "./effort-dither";

describe("effort-dither flying cosmos", () => {
  test("produces deterministic star stream and orbiter layouts for the same seed", () => {
    const first = buildDitherCosmos(2026);
    const second = buildDitherCosmos(2026);
    const other = buildDitherCosmos(999);

    expect(first).toEqual(second);
    expect(first.fastStars).not.toEqual(other.fastStars);
    expect(first.deepStars).not.toEqual(other.deepStars);
    expect(first.width).toBe(304);
    expect(first.height).toBe(24);
  });

  test("generates balanced fast and deep stream stars within track bounds", () => {
    const cosmos = buildDitherCosmos(2026);
    expect(cosmos.fastStars).toHaveLength(26);
    expect(cosmos.deepStars).toHaveLength(14);

    for (const star of [...cosmos.fastStars, ...cosmos.deepStars]) {
      expect(star.x).toBeGreaterThanOrEqual(4);
      expect(star.x + star.size).toBeLessThanOrEqual(cosmos.width);
      expect(star.y).toBeGreaterThanOrEqual(3);
      expect(star.y + star.size).toBeLessThanOrEqual(cosmos.height);
    }

    expect(cosmos.fastStars.some((star) => star.tone === "warm")).toBe(true);
    expect(cosmos.fastStars.some((star) => star.tone === "fg")).toBe(true);
  });

  test("keeps five golden-angle CCW orbiters strictly inside vertical track bounds", () => {
    const cosmos = buildDitherCosmos(2026);
    expect(cosmos.orbiters).toHaveLength(5);

    const delays = new Set<number>();
    for (const orbiter of cosmos.orbiters) {
      expect(orbiter.orbitPeriodSec).toBe(1.667);
      expect(orbiter.delaySec).toBeGreaterThanOrEqual(-1.667);
      expect(orbiter.delaySec).toBeLessThanOrEqual(0);
      delays.add(orbiter.delaySec);

      for (const pixel of orbiter.pixels) {
        const minY = orbiter.cy - orbiter.orbitRadius + pixel.y;
        const maxY = orbiter.cy + orbiter.orbitRadius + pixel.y + pixel.size;
        expect(minY).toBeGreaterThanOrEqual(0);
        expect(maxY).toBeLessThanOrEqual(cosmos.height);
      }
    }

    expect(delays.size).toBe(5);
    const ringed = cosmos.orbiters.find((orbiter) => orbiter.id === "ringed");
    expect(ringed?.pixels.some((pixel) => pixel.tone === "warm")).toBe(true);
    expect(ringed?.pixels.some((pixel) => pixel.tone === "fg")).toBe(true);
  });
});
