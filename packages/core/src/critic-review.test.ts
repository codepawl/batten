import { describe, expect, test } from "bun:test";
import { parseCriticJson, runCrossVendorCritic } from "./critic-review";
import { TraceBus } from "./trace-bus";

describe("CrossVendorCritic", () => {
  test("parseCriticJson handles restarted truncated JSON streams", () => {
    const restarted =
      '{"verdict":"bug","summary":"half written\n\n' +
      '{"verdict":"bug","summary":"Real bug found","findings":[{"file":"a.ts","line":10,"severity":"high","summary":"Missing check"}]}';
    const parsed = parseCriticJson(restarted);
    expect(parsed?.["verdict"]).toBe("bug");
    expect(parsed?.["summary"]).toBe("Real bug found");
  });

  test("skips empty diff, parses clean/bug reviews, and returns error on invalid output", async () => {
    const traceBus = new TraceBus();

    const skipped = await runCrossVendorCritic({
      workingDirectory: process.cwd(),
      goal: "No edits",
      diffOverride: "",
      adapter: { async runReview() { throw new Error("should not run"); } },
      traceBus,
    });
    expect(skipped.verdict).toBe("skipped");

    const clean = await runCrossVendorCritic({
      workingDirectory: process.cwd(),
      goal: "Rename constant",
      diffOverride: "diff --git a/x.ts b/x.ts\n-const a = 1;\n+const b = 1;\n",
      adapter: {
        async runReview() {
          return '```json\n{"verdict":"clean","summary":"Safe rename.","findings":[]}\n```';
        },
      },
      traceBus,
    });
    expect(clean.verdict).toBe("clean");
    expect(clean.findings).toHaveLength(0);

    const bug = await runCrossVendorCritic({
      workingDirectory: process.cwd(),
      goal: "Guard path",
      diffOverride: "diff --git a/x.ts b/x.ts\n+return true;\n",
      adapter: {
        async runReview() {
          return JSON.stringify({
            verdict: "bug",
            summary: "Always allows writes.",
            findings: [{ file: "x.ts", line: 1, severity: "high", summary: "Bypassed check" }],
          });
        },
      },
      traceBus,
    });
    expect(bug.verdict).toBe("bug");
    expect(bug.findings[0]?.severity).toBe("high");

    const badOutput = await runCrossVendorCritic({
      workingDirectory: process.cwd(),
      goal: "Check",
      diffOverride: "diff --git a/x.ts b/x.ts\n+1\n",
      adapter: { async runReview() { return "not json"; } },
      traceBus,
    });
    expect(badOutput.verdict).toBe("error");
    expect(traceBus.query({ kind: "critic_review" })).toHaveLength(4);
  });
});
