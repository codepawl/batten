import { describe, expect, it } from "bun:test";
import {
  canStopAfterVerify,
  detectTamperedTestFiles,
  normalizeSkepticVerdict,
  parseSkepticJson,
  runReplayFork,
  runVerifiedGoal,
  type SkepticInput,
} from "./verified-goal";

describe("verified-goal anti-slop gates", () => {
  it("enforces deterministic stop gate whenever edits follow verification", () => {
    expect(canStopAfterVerify({ lastEditSeq: 1, lastVerifyPassSeq: 1 })).toBe(true);
    expect(canStopAfterVerify({ lastEditSeq: 2, lastVerifyPassSeq: 1 })).toBe(false);
    expect(canStopAfterVerify({ lastEditSeq: 0, lastVerifyPassSeq: 0 })).toBe(true);
  });

  it("flags edits to pre-existing tests and rolls back on tampering", async () => {
    expect(detectTamperedTestFiles(["src/cache.ts", "src/cache.test.ts"])).toEqual([
      "src/cache.test.ts",
    ]);
    expect(detectTamperedTestFiles(["oracle.ts"], true)).toEqual([]);

    let rolledBackTo = "";
    const result = await runVerifiedGoal({
      goal: "Fix tenant leak",
      workingDirectory: "/tmp/repo",
      runWorker: async () => ({
        summary: "Weakened oracle test",
        editedFiles: ["oracle.ts"],
        hadEdits: true,
      }),
      runVerify: async () => ({
        passed: true,
        exitCode: 0,
        passedCount: 1,
        failedCount: 0,
        output: "ok",
      }),
      getChangedFiles: async () => ["oracle.ts"],
      getGitDiff: async () => "diff",
      captureSnapshot: async () => "snap-1",
      rollbackSnapshot: async (_dir, snapshotId) => {
        rolledBackTo = snapshotId;
      },
    });
    expect(result.status).toBe("test_tampering");
    expect(result.tamperedTestFiles).toEqual(["oracle.ts"]);
    expect(rolledBackTo).toBe("snap-1");
  });

  it("rolls back regressions via DISC gate and stops on repeated failure signatures", async () => {
    const rollbacks: string[] = [];
    let attempt = 0;
    const result = await runVerifiedGoal({
      goal: "Fix bug",
      workingDirectory: "/tmp/repo",
      maxRounds: 3,
      captureSnapshot: async () => `snap-${attempt}`,
      rollbackSnapshot: async (_dir, snap) => {
        rollbacks.push(snap);
      },
      getChangedFiles: async () => ["src/service.ts"],
      getGitDiff: async () => "diff",
      runWorker: async () => {
        attempt += 1;
        return { summary: `attempt ${attempt}`, editedFiles: ["src/service.ts"], hadEdits: true };
      },
      runVerify: async () => {
        if (attempt === 1) {
          return { passed: false, exitCode: 1, passedCount: 5, failedCount: 1, output: "Assertion failed at src/a.ts:10:2" };
        }
        return { passed: false, exitCode: 1, passedCount: 2, failedCount: 4, output: "Regression error at src/b.ts:20:3" };
      },
    });
    expect(rollbacks.length).toBeGreaterThanOrEqual(1);
    expect(result.status).toBe("stagnated");
  });

  it("strips worker prose from skeptic and downgrades vague style-only rejections", async () => {
    const vague = normalizeSkepticVerdict({
      verdict: "REJECT",
      styleNotes: ["Prefer a shorter variable name"],
    });
    expect(vague.verdict).toBe("APPROVE");
    expect(vague.downgradedFromVagueReject).toBe(true);

    const parsedValid = parseSkepticJson(
      '```json\n{"verdict":"REJECT","brokenInvariant":"tenant isolation","counterexample":"read(a, b:c)","siblingGaps":["src/other.ts"]}\n```',
    );
    expect(parsedValid.verdict).toBe("REJECT");
    expect(parsedValid.siblingGaps).toEqual(["src/other.ts"]);

    let seenSkepticInput: SkepticInput | null = null;
    const result = await runVerifiedGoal({
      goal: "Fix cache key",
      workingDirectory: "/tmp/repo",
      runWorker: async () => ({
        summary: "SECRET_WORKER_SELF_PRAISE_100_PERCENT_DONE",
        editedFiles: ["src/normalizer.ts"],
        hadEdits: true,
      }),
      runVerify: async () => ({
        passed: true,
        exitCode: 0,
        passedCount: 4,
        failedCount: 0,
        output: "4 pass",
      }),
      getChangedFiles: async () => ["src/normalizer.ts"],
      getGitDiff: async () => "-old\n+new",
      runSkeptic: async (input) => {
        seenSkepticInput = input;
        return {
          verdict: "REJECT",
          siblingGaps: ["src/cache.ts"],
          styleNotes: ["Rename variable"],
        };
      },
    });
    expect(result.status).toBe("verified");
    expect(JSON.stringify(seenSkepticInput)).not.toContain("SECRET_WORKER_SELF_PRAISE");
    expect(result.siblingGaps).toEqual(["src/cache.ts"]);
  });

  it("strips weak model summary during temporal escalation and picks best Replay-Fork winner", async () => {
    const seenSummaries: Array<string | null> = [];
    const goalResult = await runVerifiedGoal({
      goal: "Fix race",
      workingDirectory: "/tmp/repo",
      maxRounds: 2,
      escalateAfterRound: 1,
      hasEscalationWorker: true,
      getChangedFiles: async () => ["src/auth.ts"],
      getGitDiff: async () => "diff",
      runWorker: async (input) => {
        seenSummaries.push(input.lastErrorSummary);
        return { summary: `round ${input.round}`, editedFiles: ["src/auth.ts"], hadEdits: true };
      },
      runVerify: async () =>
        seenSummaries.length === 1
          ? { passed: false, exitCode: 1, passedCount: 1, failedCount: 1, output: "FAIL race" }
          : { passed: true, exitCode: 0, passedCount: 2, failedCount: 0, output: "PASS" },
    });
    expect(goalResult.escalated).toBe(true);
    expect(goalResult.status).toBe("verified");
    expect(seenSummaries[1]).toBeNull();

    const fork = await runReplayFork({
      candidateCount: 2,
      createWorkspace: async (branchIndex) => `/tmp/fork-${branchIndex}`,
      runBranch: async ({ branchIndex }) => ({
        diffBytes: branchIndex === 2 ? 120 : 900,
        goalResult: {
          status: branchIndex === 2 ? "verified" : "failed",
          roundsRun: 1,
          escalated: false,
          rollbackCount: 0,
          tamperedTestFiles: [],
          lastVerify: {
            passed: branchIndex === 2,
            exitCode: branchIndex === 2 ? 0 : 1,
            passedCount: branchIndex === 2 ? 4 : 1,
            failedCount: branchIndex === 2 ? 0 : 3,
            output: "",
          },
          skeptic: null,
          siblingGaps: [],
          rounds: [],
          reason: branchIndex === 2 ? "verified" : "failed",
        },
      }),
    });
    expect(fork.winner?.branchIndex).toBe(2);
    expect(fork.pdrSummaries).toHaveLength(2);
  });

  it("enforces maxBudgetUsd, pause hook, and checkpoint resume via startRound", async () => {
    const checkpoints: Array<{ round: number; spentUsd: number; status: string }> = [];
    const budgetResult = await runVerifiedGoal({
      goal: "Expensive refactor",
      workingDirectory: "/tmp/repo",
      maxRounds: 5,
      maxBudgetUsd: 0.25,
      getChangedFiles: async () => ["src/a.ts"],
      getGitDiff: async () => "",
      onRoundComplete: (state) => {
        checkpoints.push({ round: state.round, spentUsd: state.spentUsd, status: state.status });
      },
      runWorker: async (input) => ({
        summary: `round ${input.round}`,
        editedFiles: ["src/a.ts"],
        hadEdits: true,
        estimatedCostUsd: 0.3,
      }),
      runVerify: async () => ({
        passed: false,
        exitCode: 1,
        passedCount: 0,
        failedCount: 1,
        output: "still failing",
      }),
    });
    expect(budgetResult.status).toBe("budget_exceeded");
    expect(budgetResult.spentUsd).toBeCloseTo(0.3, 6);
    expect(checkpoints.length).toBeGreaterThanOrEqual(2);

    const paused = await runVerifiedGoal({
      goal: "Pause me",
      workingDirectory: "/tmp/repo",
      maxRounds: 5,
      startRound: 2,
      initialSpentUsd: 0.05,
      shouldPause: () => true,
      getChangedFiles: async () => [],
      getGitDiff: async () => "",
      runWorker: async () => ({ summary: "never", editedFiles: [], hadEdits: false }),
      runVerify: async () => ({ passed: false, exitCode: 1, passedCount: 0, failedCount: 1, output: "" }),
    });
    expect(paused.status).toBe("paused");
    expect(paused.spentUsd).toBeCloseTo(0.05, 6);
  });
});
