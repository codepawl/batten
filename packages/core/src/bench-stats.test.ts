import { describe, expect, test } from "bun:test";
import {
  buildDryRunBenchReport,
  computePairedMcNemar,
  renderHarnessBenchMarkdown,
  summarizeBenchArm,
} from "./bench-stats";

describe("bench-stats", () => {
  test("computes exact binomial McNemar p-value for small discordant counts", () => {
    const pairs = Array.from({ length: 10 }, (_, index) => ({
      caseId: `c-${index}`,
      baselinePassed: index >= 7,
      treatmentPassed: true,
    }));
    // b = 7, c = 0 -> exact two-sided p = 2 / 2^7 = 0.015625
    const result = computePairedMcNemar(pairs);
    expect(result.method).toBe("exact_binomial");
    expect(result.treatmentOnlyPassed).toBe(7);
    expect(result.baselineOnlyPassed).toBe(0);
    expect(result.pValue).toBeCloseTo(0.015625, 5);
    expect(result.verdict).toBe("significant_gain");
  });

  test("computes continuity-corrected chi-square for large discordant counts", () => {
    const pairs = [
      ...Array.from({ length: 24 }, (_, index) => ({
        caseId: `gain-${index}`,
        baselinePassed: false,
        treatmentPassed: true,
      })),
      ...Array.from({ length: 6 }, (_, index) => ({
        caseId: `reg-${index}`,
        baselinePassed: true,
        treatmentPassed: false,
      })),
    ];
    const result = computePairedMcNemar(pairs);
    expect(result.method).toBe("chi_square_cc");
    expect(result.discordantCount).toBe(30);
    expect(result.pValue).toBeLessThan(0.01);
    expect(result.verdict).toBe("significant_gain");
  });

  test("handles zero discordant pairs without NaN", () => {
    const result = computePairedMcNemar([
      { caseId: "a", baselinePassed: true, treatmentPassed: true },
      { caseId: "b", baselinePassed: false, treatmentPassed: false },
    ]);
    expect(result.method).toBe("none");
    expect(result.pValue).toBe(1);
    expect(result.verdict).toBe("no_significant_difference");
  });

  test("summarizes arms and renders markdown report", () => {
    const arm = summarizeBenchArm("full", [
      {
        caseId: "1",
        arm: "full",
        passed: true,
        latencyMs: 500,
        inputTokens: 1000,
        cachedTokens: 600,
        outputTokens: 200,
        costUsd: 0.001,
      },
      {
        caseId: "2",
        arm: "full",
        passed: false,
        latencyMs: 900,
        inputTokens: 1000,
        cachedTokens: 400,
        outputTokens: 200,
        costUsd: 0.001,
      },
    ]);
    expect(arm.passRate).toBe(0.5);
    expect(arm.medianLatencyMs).toBe(700);
    expect(arm.cacheHitPercent).toBe(50);

    const report = buildDryRunBenchReport("harness", ["hashline", "lsp"]);
    const markdown = renderHarnessBenchMarkdown(report);
    expect(markdown).toContain("# batten bench report (harness)");
    expect(markdown).toContain("| hashline |");
    expect(markdown).toContain("| lsp |");
    expect(markdown).toContain("exact_binomial");
  });
});
