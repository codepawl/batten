import { describe, expect, test } from "bun:test";
import { BENCHMARK_CASES } from "./cases";

describe("critic-eval ground truth oracle", () => {
  test("contains 6 single-mutation positives and 4 clean controls", () => {
    const positives = BENCHMARK_CASES.filter((entry) => entry.expectedVerdict === "bug");
    const controls = BENCHMARK_CASES.filter((entry) => entry.expectedVerdict === "clean");
    expect(positives).toHaveLength(6);
    expect(controls).toHaveLength(4);
  });

  test("all gold implementations pass oracle checks", async () => {
    for (const entry of BENCHMARK_CASES) {
      await entry.runGoldChecks();
    }
  });

  test("every mutant fails oracle and reproduces on canonical trigger", async () => {
    const positives = BENCHMARK_CASES.filter((entry) => entry.expectedVerdict === "bug");
    for (const entry of positives) {
      let failed = false;
      try {
        await entry.runCaseChecks();
      } catch {
        failed = true;
      }
      expect(failed).toBe(true);
      const verification = await entry.verifyTrigger(entry.canonicalTrigger);
      expect(verification.reproduced).toBe(true);
    }
  });

  test("every clean control passes oracle cleanly", async () => {
    const controls = BENCHMARK_CASES.filter((entry) => entry.expectedVerdict === "clean");
    for (const entry of controls) {
      await entry.runCaseChecks();
    }
  });
});
