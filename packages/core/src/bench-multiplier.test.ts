import { describe, expect, test } from "bun:test";
import { MULTIPLIER_DEFAULT_LAYERS, runMultiplierBench } from "./bench-multiplier";
import { runLiveHarnessBench } from "./bench-runner";

describe("Wave 8 multiplier benchmark suite", () => {
  test("runs all 4 multiplier layers with real paired McNemar stats", () => {
    const comparisons = runMultiplierBench([...MULTIPLIER_DEFAULT_LAYERS]);
    expect(comparisons.map((c) => c.layer)).toEqual([
      "auditCoverage",
      "readDedup",
      "blobSpill",
      "siblingCheck",
    ]);
    for (const comp of comparisons) {
      expect(comp.baseline.totalCases).toBeGreaterThanOrEqual(8);
      expect(comp.treatment.passRate).toBe(1);
      expect(comp.baseline.passRate).toBe(0);
      expect(comp.mcnemar.verdict).toBe("significant_gain");
      expect(comp.treatment.totalInputTokens).toBeLessThan(comp.baseline.totalInputTokens);
    }

    const summary = runLiveHarnessBench({ suite: "multiplier", layers: [] });
    expect(summary.dryRun).toBe(false);
    expect(summary.comparisons).toHaveLength(4);
    expect(summary.aaStable).toBe(true);
  });
});
