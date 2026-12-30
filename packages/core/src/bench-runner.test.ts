import { describe, expect, test } from "bun:test";
import { runLiveHarnessBench } from "./bench-runner";

describe("runLiveHarnessBench", () => {
  test("executes real local A/B comparisons with paired McNemar verdict and A/A stability check", () => {
    const report = runLiveHarnessBench({
      suite: "harness",
      layers: ["learning", "compaction", "focusProfile"],
    });
    expect(report.dryRun).toBe(false);
    expect(report.aaStable).toBe(true);
    expect(report.comparisons).toHaveLength(3);

    const learning = report.comparisons.find((item) => item.layer === "learning");
    expect(learning?.mcnemar.verdict).toBe("significant_gain");
    expect(learning?.treatment.passedCount).toBe(12);

    const compaction = report.comparisons.find((item) => item.layer === "compaction");
    expect(compaction?.treatment.passedCount).toBe(1);
    expect(compaction?.treatment.totalInputTokens).toBeLessThan(
      compaction!.baseline.totalInputTokens,
    );

    const focus = report.comparisons.find((item) => item.layer === "focusProfile");
    expect(focus?.treatment.passedCount).toBe(1);
  });
});
