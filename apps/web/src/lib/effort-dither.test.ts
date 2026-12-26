import { describe, expect, test } from "bun:test";
import { buildEffortSparkles } from "./effort-dither";

describe("effort-dither starlight sparkles", () => {
  test("produces deterministic sparkle layouts for the same seed", () => {
    const first = buildEffortSparkles(26, 2026);
    const second = buildEffortSparkles(26, 2026);
    const other = buildEffortSparkles(26, 999);

    expect(first).toHaveLength(26);
    expect(first).toEqual(second);
    expect(first).not.toEqual(other);
  });

  test("keeps coordinates, sizes, opacity, and animation bounds valid", () => {
    const sparkles = buildEffortSparkles(24, 42);
    for (const sparkle of sparkles) {
      expect(sparkle.xPct).toBeGreaterThanOrEqual(3);
      expect(sparkle.xPct).toBeLessThanOrEqual(94);
      expect(sparkle.yPct).toBeGreaterThanOrEqual(16);
      expect(sparkle.yPct).toBeLessThanOrEqual(84);
      expect(sparkle.sizePx).toBeGreaterThanOrEqual(1.5);
      expect(sparkle.sizePx).toBeLessThanOrEqual(2.8);
      expect(sparkle.opacity).toBeGreaterThanOrEqual(0.45);
      expect(sparkle.opacity).toBeLessThanOrEqual(0.95);
      expect(sparkle.durationSec).toBeGreaterThanOrEqual(2.6);
      expect(sparkle.durationSec).toBeLessThanOrEqual(4.8);
      expect(sparkle.delaySec).toBeGreaterThanOrEqual(-4.8);
      expect(sparkle.delaySec).toBeLessThanOrEqual(0);
    }

    const leftHalf = sparkles.filter((sparkle) => sparkle.xPct < 50).length;
    const rightHalf = sparkles.filter((sparkle) => sparkle.xPct >= 50).length;
    expect(leftHalf).toBeGreaterThanOrEqual(10);
    expect(rightHalf).toBeGreaterThanOrEqual(10);
  });

  test("returns empty array when count is zero or negative", () => {
    expect(buildEffortSparkles(0)).toEqual([]);
    expect(buildEffortSparkles(-5)).toEqual([]);
  });
});
