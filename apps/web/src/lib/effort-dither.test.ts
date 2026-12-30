import { describe, expect, test } from "bun:test";
import {
  buildDitherCosmos,
  getEffortDitherProfile,
  getEffortDitherProfileForRatio,
  resolveEffortDitherLevel,
} from "./effort-dither";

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
    const ranks = new Set<number>();
    for (const orbiter of cosmos.orbiters) {
      expect(orbiter.orbitPeriodSec).toBe(1.667);
      expect(orbiter.delaySec).toBeGreaterThanOrEqual(-1.667);
      expect(orbiter.delaySec).toBeLessThanOrEqual(0);
      expect(orbiter.phaseFraction).toBeGreaterThanOrEqual(-1);
      expect(orbiter.phaseFraction).toBeLessThanOrEqual(0);
      expect(orbiter.size).toBeLessThanOrEqual(2);
      delays.add(orbiter.delaySec);
      ranks.add(orbiter.rank);

      const minY = orbiter.cy - orbiter.orbitRadius - orbiter.size / 2;
      const maxY = orbiter.cy + orbiter.orbitRadius + orbiter.size / 2;
      expect(minY).toBeGreaterThanOrEqual(0);
      expect(maxY).toBeLessThanOrEqual(cosmos.height);
    }

    expect(delays.size).toBe(5);
    expect(ranks.size).toBe(5);
    expect(cosmos.orbiters.some((orbiter) => orbiter.tone === "warm")).toBe(true);
    expect(cosmos.orbiters.some((orbiter) => orbiter.tone === "fg")).toBe(true);
  });

  test("scales particle counts and speeds progressively from low to ultra", () => {
    expect(resolveEffortDitherLevel(0)).toBe("low");
    expect(resolveEffortDitherLevel(0.27)).toBe("low");
    expect(resolveEffortDitherLevel(0.28)).toBe("medium");
    expect(resolveEffortDitherLevel(0.62)).toBe("high");
    expect(resolveEffortDitherLevel(0.88)).toBe("ultra");
    expect(resolveEffortDitherLevel(1)).toBe("ultra");

    const low = getEffortDitherProfile("low");
    const medium = getEffortDitherProfile("medium");
    const high = getEffortDitherProfile("high");
    const ultra = getEffortDitherProfile("ultra");

    expect(low.fastCount).toBeLessThan(medium.fastCount);
    expect(medium.fastCount).toBeLessThan(high.fastCount);
    expect(high.fastCount).toBeLessThan(ultra.fastCount);

    expect(low.deepCount).toBeLessThan(medium.deepCount);
    expect(medium.deepCount).toBeLessThan(high.deepCount);
    expect(high.deepCount).toBeLessThan(ultra.deepCount);

    expect(low.orbiterCount).toBeLessThan(medium.orbiterCount);
    expect(medium.orbiterCount).toBeLessThan(high.orbiterCount);
    expect(high.orbiterCount).toBeLessThan(ultra.orbiterCount);

    expect(low.fastDurationSec).toBeGreaterThan(medium.fastDurationSec);
    expect(medium.fastDurationSec).toBeGreaterThan(high.fastDurationSec);
    expect(high.fastDurationSec).toBeGreaterThan(ultra.fastDurationSec);

    expect(low.deepDurationSec).toBeGreaterThan(medium.deepDurationSec);
    expect(medium.deepDurationSec).toBeGreaterThan(high.deepDurationSec);
    expect(high.deepDurationSec).toBeGreaterThan(ultra.deepDurationSec);

    expect(low.orbitPeriodSec).toBeGreaterThan(medium.orbitPeriodSec);
    expect(medium.orbitPeriodSec).toBeGreaterThan(high.orbitPeriodSec);
    expect(high.orbitPeriodSec).toBeGreaterThan(ultra.orbitPeriodSec);

    // At Low effort, visible streaks must still distribute evenly across both halves of the cosmos.
    const cosmos = buildDitherCosmos(2026);
    const lowFastStreaks = cosmos.fastStreaks.filter((streak) => streak.rank < low.fastCount);
    expect(lowFastStreaks).toHaveLength(low.fastCount);
    expect(lowFastStreaks.some((streak) => streak.x < cosmos.width / 2)).toBe(true);
    expect(lowFastStreaks.some((streak) => streak.x >= cosmos.width / 2)).toBe(true);
  });

  test("interpolates particle counts and durations smoothly across continuous ratios", () => {
    const start = getEffortDitherProfileForRatio(0);
    const end = getEffortDitherProfileForRatio(1);

    expect(start).toEqual({
      level: "low",
      fastCount: 4,
      deepCount: 3,
      orbiterCount: 0,
      fastDurationSec: 7.2,
      deepDurationSec: 12.0,
      orbitPeriodSec: 6.4,
    });
    expect(end).toEqual({
      level: "ultra",
      fastCount: 38,
      deepCount: 24,
      orbiterCount: 5,
      fastDurationSec: 1.75,
      deepDurationSec: 3.2,
      orbitPeriodSec: 1.6,
    });

    const ratios = [0, 0.2, 0.33, 0.5, 0.67, 0.85, 1.0];
    const profiles = ratios.map((ratio) => getEffortDitherProfileForRatio(ratio));
    for (let index = 1; index < profiles.length; index += 1) {
      const prev = profiles[index - 1]!;
      const curr = profiles[index]!;
      expect(curr.fastCount + curr.deepCount + curr.orbiterCount).toBeGreaterThanOrEqual(
        prev.fastCount + prev.deepCount + prev.orbiterCount,
      );
      expect(curr.fastDurationSec).toBeLessThanOrEqual(prev.fastDurationSec);
      expect(curr.deepDurationSec).toBeLessThanOrEqual(prev.deepDurationSec);
      expect(curr.orbitPeriodSec).toBeLessThanOrEqual(prev.orbitPeriodSec);
    }

    const total = (profile: ReturnType<typeof getEffortDitherProfileForRatio>) =>
      profile.fastCount + profile.deepCount + profile.orbiterCount;
    expect(total(getEffortDitherProfileForRatio(0))).toBeLessThan(
      total(getEffortDitherProfileForRatio(0.33)),
    );
    expect(total(getEffortDitherProfileForRatio(0.33))).toBeLessThan(
      total(getEffortDitherProfileForRatio(0.67)),
    );
    expect(total(getEffortDitherProfileForRatio(0.67))).toBeLessThan(
      total(getEffortDitherProfileForRatio(1.0)),
    );
  });
});
