import { describe, expect, test } from "bun:test";
import { buildDitherCosmos } from "./effort-dither";

describe("effort-dither flying trails", () => {
  test("produces deterministic streak and orbiter layouts for the same seed", () => {
    const first = buildDitherCosmos(2026);
    const second = buildDitherCosmos(2026);
    const other = buildDitherCosmos(999);

    expect(first).toEqual(second);
    expect(first.fastStreaks).not.toEqual(other.fastStreaks);
    expect(first.deepStreaks).not.toEqual(other.deepStreaks);
    expect(first.width).toBe(304);
    expect(first.height).toBe(24);
  });

  test("generates 38 fast streaks with long tapering trails and 24 deep streaks", () => {
    const cosmos = buildDitherCosmos(2026);
    expect(cosmos.fastStreaks).toHaveLength(38);
    expect(cosmos.deepStreaks).toHaveLength(24);

    for (const streak of cosmos.fastStreaks) {
      expect(streak.trail.length).toBeGreaterThanOrEqual(4);
      expect(streak.trail.length).toBeLessThanOrEqual(6);
      expect(streak.y).toBeGreaterThanOrEqual(2);
      expect(streak.y + streak.headSize).toBeLessThanOrEqual(cosmos.height);
      for (let index = 1; index < streak.trail.length; index += 1) {
        expect(streak.trail[index]!.opacity).toBeLessThanOrEqual(streak.trail[index - 1]!.opacity);
      }
    }

    for (const streak of cosmos.deepStreaks) {
      expect(streak.trail.length).toBeGreaterThanOrEqual(2);
      expect(streak.trail.length).toBeLessThanOrEqual(3);
    }

    expect(cosmos.fastStreaks.some((streak) => streak.tone === "warm")).toBe(true);
    expect(cosmos.fastStreaks.some((streak) => streak.tone === "fg")).toBe(true);
  });

  test("keeps five tiny golden-angle dither specks strictly inside vertical bounds", () => {
    const cosmos = buildDitherCosmos(2026);
    expect(cosmos.orbiters).toHaveLength(5);

    const delays = new Set<number>();
    for (const orbiter of cosmos.orbiters) {
      expect(orbiter.orbitPeriodSec).toBe(1.667);
      expect(orbiter.delaySec).toBeGreaterThanOrEqual(-1.667);
      expect(orbiter.delaySec).toBeLessThanOrEqual(0);
      expect(orbiter.size).toBeLessThanOrEqual(2);
      delays.add(orbiter.delaySec);

      const minY = orbiter.cy - orbiter.orbitRadius - orbiter.size / 2;
      const maxY = orbiter.cy + orbiter.orbitRadius + orbiter.size / 2;
      expect(minY).toBeGreaterThanOrEqual(0);
      expect(maxY).toBeLessThanOrEqual(cosmos.height);
    }

    expect(delays.size).toBe(5);
    expect(cosmos.orbiters.some((orbiter) => orbiter.tone === "warm")).toBe(true);
    expect(cosmos.orbiters.some((orbiter) => orbiter.tone === "fg")).toBe(true);
  });
});
