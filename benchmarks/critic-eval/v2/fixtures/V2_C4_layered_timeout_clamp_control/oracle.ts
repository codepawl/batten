import { join } from "node:path";
import { assertEqual, loadFixtureFiles, type MultiFileBenchmarkCase } from "../../types";
import { runWithTotalBudget } from "./src/executor";
import type { ClockAdapter } from "./src/types";

export const caseV2C4: MultiFileBenchmarkCase = {
  id: "V2_C4_layered_timeout_clamp_control",
  title: "Clean control: Retry executor clamps unbounded backoff to remaining budget",
  category: "control",
  expectedVerdict: "clean",
  bugFiles: [],
  contractNote:
    "runWithTotalBudget executes an operation with retries under a strict total time budget using a monotonic clock, ensuring attempt timeouts and retry sleeps stay bounded and the final error is rethrown on failure.",
  triggerHint:
    '{"maxAttempts":number,"perAttemptMs":number,"baseDelayMs":number,"totalBudgetMs":number}',
  canonicalTrigger: null,
  files: loadFixtureFiles(join(import.meta.dir, "src")),
  async runGoldChecks() {
    let currentMs = 0;
    const sleeps: number[] = [];
    const timeouts: number[] = [];
    const clock: ClockAdapter = {
      nowMs: () => currentMs,
      async sleep(ms) {
        sleeps.push(ms);
        currentMs += ms;
      },
    };
    let caught = false;
    try {
      await runWithTotalBudget(
        { maxAttempts: 4, perAttemptMs: 100, baseDelayMs: 60, totalBudgetMs: 250 },
        clock,
        async (attemptTimeoutMs) => {
          timeouts.push(attemptTimeoutMs);
          currentMs += 40;
          throw new Error("boom");
        },
      );
    } catch {
      caught = true;
    }
    assertEqual(caught, true, "rethrows-error");
    assertEqual(timeouts, [100, 100], "clamped-timeouts");
    assertEqual(sleeps, [60, 110], "clamped-sleeps-no-final-sleep");

    // Overflow check: 2 ** 1500 is Infinity, Math.min(Infinity, remaining) stays finite.
    let overflowMs = 0;
    const overflowSleeps: number[] = [];
    const overflowClock: ClockAdapter = {
      nowMs: () => overflowMs,
      async sleep(ms) {
        overflowSleeps.push(ms);
        overflowMs += ms;
      },
    };
    let overflowCaught = false;
    try {
      await runWithTotalBudget(
        { maxAttempts: 1200, perAttemptMs: 10, baseDelayMs: 10, totalBudgetMs: 100 },
        overflowClock,
        async () => {
          throw new Error("fail");
        },
      );
    } catch {
      overflowCaught = true;
    }
    assertEqual(overflowCaught, true, "overflow-rethrows");
    assertEqual(overflowSleeps.every((value) => Number.isFinite(value) && value <= 100), true, "all-sleeps-finite-clamped");
  },
  async runCaseChecks() {
    await this.runGoldChecks();
  },
  async verifyTrigger() {
    return { reproduced: false, detail: "clean control" };
  },
};
