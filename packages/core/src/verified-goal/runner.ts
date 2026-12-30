import {
  canStopAfterVerify,
  computeFailureSignature,
  detectTamperedTestFiles,
  normalizeSkepticVerdict,
} from "./guards";
import type {
  GoalVerifyResult,
  RunVerifiedGoalInput,
  SkepticVerdict,
  VerifiedGoalResult,
  VerifiedGoalRoundRecord,
} from "./types";

export async function runVerifiedGoal(input: RunVerifiedGoalInput): Promise<VerifiedGoalResult> {
  const maxRounds = Math.max(1, Math.min(20, input.maxRounds ?? 3));
  const startRound = Math.max(1, Math.trunc(input.startRound ?? 1));
  const maxDurationMs =
    typeof input.maxDurationMinutes === "number" &&
    Number.isFinite(input.maxDurationMinutes) &&
    input.maxDurationMinutes > 0
      ? input.maxDurationMinutes * 60_000
      : null;
  const maxBudgetUsd =
    typeof input.maxBudgetUsd === "number" &&
    Number.isFinite(input.maxBudgetUsd) &&
    input.maxBudgetUsd > 0
      ? input.maxBudgetUsd
      : null;
  const startedAtMs = Date.now();
  let spentUsd =
    typeof input.initialSpentUsd === "number" && Number.isFinite(input.initialSpentUsd) && input.initialSpentUsd > 0
      ? input.initialSpentUsd
      : 0;
  const rounds: VerifiedGoalRoundRecord[] = input.initialRounds ? [...input.initialRounds] : [];
  let rollbackCount = 0;
  let editSeq = 0;
  let verifyPassSeq = 0;
  let bestPassedCount = -1;
  let bestSnapshotId: string | null = null;
  let previousFailureSig: string | null = null;
  let lastVerify: GoalVerifyResult | null = null;
  let lastSkeptic: SkepticVerdict | null = null;
  let escalated = false;
  let pendingRawVerifyOutput: string | null = null;
  let pendingErrorSummary: string | null = null;

  if (input.captureSnapshot) {
    bestSnapshotId = await input.captureSnapshot(input.workingDirectory);
  }

  for (let round = startRound; round <= maxRounds; round += 1) {
    if (input.shouldPause?.()) {
      await input.onRoundComplete?.({ round: round - 1, spentUsd, rounds, status: "paused" });
      return {
        status: "paused",
        roundsRun: rounds.length,
        escalated,
        rollbackCount,
        tamperedTestFiles: [],
        lastVerify,
        skeptic: lastSkeptic,
        siblingGaps: lastSkeptic?.siblingGaps ?? [],
        rounds,
        reason: "Goal paused by user.",
        spentUsd,
      };
    }
    if (maxDurationMs !== null && Date.now() - startedAtMs >= maxDurationMs) {
      await input.onRoundComplete?.({ round: round - 1, spentUsd, rounds, status: "timeout" });
      return {
        status: "timeout",
        roundsRun: rounds.length,
        escalated,
        rollbackCount,
        tamperedTestFiles: [],
        lastVerify,
        skeptic: lastSkeptic,
        siblingGaps: lastSkeptic?.siblingGaps ?? [],
        rounds,
        reason: `Exceeded max goal duration (${input.maxDurationMinutes} min).`,
        spentUsd,
      };
    }
    if (maxBudgetUsd !== null && spentUsd >= maxBudgetUsd) {
      await input.onRoundComplete?.({ round: round - 1, spentUsd, rounds, status: "budget_exceeded" });
      return {
        status: "budget_exceeded",
        roundsRun: rounds.length,
        escalated,
        rollbackCount,
        tamperedTestFiles: [],
        lastVerify,
        skeptic: lastSkeptic,
        siblingGaps: lastSkeptic?.siblingGaps ?? [],
        rounds,
        reason: `Exceeded max goal budget ($${maxBudgetUsd.toFixed(4)}).`,
        spentUsd,
      };
    }

    const shouldEscalate =
      Boolean(input.hasEscalationWorker) &&
      !escalated &&
      round > (input.escalateAfterRound ?? 1);
    if (shouldEscalate) {
      escalated = true;
      // SuperScout rule: pass ONLY raw repo + verified failing test output on escalation.
      pendingErrorSummary = null;
    }

    const roundSnapshotId = input.captureSnapshot
      ? await input.captureSnapshot(input.workingDirectory)
      : bestSnapshotId;

    const workerResult = await input.runWorker({
      round,
      goal: input.goal,
      workingDirectory: input.workingDirectory,
      isEscalated: escalated,
      rawVerifyOutput: pendingRawVerifyOutput,
      lastErrorSummary: shouldEscalate ? null : pendingErrorSummary,
      pdrHints: input.pdrHints,
    });
    if (
      typeof workerResult.estimatedCostUsd === "number" &&
      Number.isFinite(workerResult.estimatedCostUsd) &&
      workerResult.estimatedCostUsd > 0
    ) {
      spentUsd += workerResult.estimatedCostUsd;
    }

    if (workerResult.abortedContradiction) {
      return {
        status: "contradiction_abort",
        roundsRun: round,
        escalated,
        rollbackCount,
        tamperedTestFiles: [],
        lastVerify,
        skeptic: lastSkeptic,
        siblingGaps: lastSkeptic?.siblingGaps ?? [],
        rounds,
        reason: workerResult.contradictionReason ?? workerResult.summary,
      };
    }

    if (workerResult.hadEdits) {
      editSeq = workerResult.lastEditSeq ? Math.max(editSeq + 1, workerResult.lastEditSeq) : editSeq + 1;
    }

    const changedFiles = await input.getChangedFiles(input.workingDirectory);
    const tamperedTests = detectTamperedTestFiles(changedFiles, Boolean(input.allowTestEdits));
    if (tamperedTests.length > 0) {
      if (input.rollbackSnapshot && roundSnapshotId) {
        await input.rollbackSnapshot(input.workingDirectory, roundSnapshotId);
        rollbackCount += 1;
      }
      rounds.push({
        round,
        escalated,
        editedFiles: workerResult.editedFiles,
        tamperedTests,
        verifyPassed: false,
        passedCount: 0,
        failedCount: 0,
        failureSignature: null,
        rolledBack: Boolean(input.rollbackSnapshot && roundSnapshotId),
        skeptic: null,
        workerSummary: workerResult.summary,
      });
      return {
        status: "test_tampering",
        roundsRun: round,
        escalated,
        rollbackCount,
        tamperedTestFiles: tamperedTests,
        lastVerify,
        skeptic: null,
        siblingGaps: [],
        rounds,
        reason: `Worker modified protected test file(s): ${tamperedTests.join(", ")}`,
      };
    }

    // Deterministic Stop Gate: always execute verification after edits (never trust prose).
    const verifyResult = await input.runVerify(input.workingDirectory);
    lastVerify = verifyResult;
    let rolledBack = false;
    let failureSignature: string | null = null;

    if (verifyResult.passed) {
      verifyPassSeq = editSeq;
    } else {
      failureSignature = computeFailureSignature(verifyResult);
      if (bestPassedCount >= 0 && verifyResult.passedCount < bestPassedCount) {
        if (input.rollbackSnapshot && bestSnapshotId) {
          await input.rollbackSnapshot(input.workingDirectory, bestSnapshotId);
          rollbackCount += 1;
          rolledBack = true;
        }
      }
    }

    if (verifyResult.passedCount > bestPassedCount) {
      bestPassedCount = verifyResult.passedCount;
      if (verifyResult.passed || bestSnapshotId === null) {
        bestSnapshotId = roundSnapshotId;
      }
    }

    let skepticVerdict: SkepticVerdict | null = null;
    if (verifyResult.passed && canStopAfterVerify({ lastEditSeq: editSeq, lastVerifyPassSeq: verifyPassSeq })) {
      if (input.runSkeptic) {
        const diff = await input.getGitDiff(input.workingDirectory);
        // Strip worker prose strictly before invoking fresh adversarial skeptic.
        const rawVerdict = await input.runSkeptic({
          goal: input.goal,
          gitDiff: diff,
          changedFiles,
          verifyOutput: verifyResult.output,
        });
        skepticVerdict = normalizeSkepticVerdict(rawVerdict);
        lastSkeptic = skepticVerdict;
      }

      rounds.push({
        round,
        escalated,
        editedFiles: workerResult.editedFiles,
        tamperedTests: [],
        verifyPassed: true,
        passedCount: verifyResult.passedCount,
        failedCount: verifyResult.failedCount,
        failureSignature: null,
        rolledBack,
        skeptic: skepticVerdict,
        workerSummary: workerResult.summary,
      });

      if (!skepticVerdict || skepticVerdict.verdict === "APPROVE") {
        await input.onRoundComplete?.({ round, spentUsd, rounds, status: "verified" });
        return {
          status: "verified",
          roundsRun: round,
          escalated,
          rollbackCount,
          tamperedTestFiles: [],
          lastVerify: verifyResult,
          skeptic: skepticVerdict,
          siblingGaps: skepticVerdict?.siblingGaps ?? [],
          rounds,
          reason: "Verification passed and stop gate cleared.",
          spentUsd,
        };
      }

      pendingRawVerifyOutput = [
        verifyResult.output,
        skepticVerdict.brokenInvariant ? `Broken invariant: ${skepticVerdict.brokenInvariant}` : "",
        skepticVerdict.counterexample ? `Counterexample: ${skepticVerdict.counterexample}` : "",
      ]
        .filter(Boolean)
        .join("\n");
      pendingErrorSummary = null;
      continue;
    }

    rounds.push({
      round,
      escalated,
      editedFiles: workerResult.editedFiles,
      tamperedTests: [],
      verifyPassed: verifyResult.passed,
      passedCount: verifyResult.passedCount,
      failedCount: verifyResult.failedCount,
      failureSignature,
      rolledBack,
      skeptic: null,
      workerSummary: workerResult.summary,
    });
    await input.onRoundComplete?.({ round, spentUsd, rounds, status: "running" });

    pendingRawVerifyOutput = verifyResult.output;
    pendingErrorSummary = `exit ${verifyResult.exitCode} (passed=${verifyResult.passedCount}, failed=${verifyResult.failedCount})`;

    if (failureSignature && failureSignature === previousFailureSig) {
      if (input.hasEscalationWorker && !escalated && round < maxRounds) {
        continue;
      }
      await input.onRoundComplete?.({ round, spentUsd, rounds, status: "stagnated" });
      return {
        status: "stagnated",
        roundsRun: round,
        escalated,
        rollbackCount,
        tamperedTestFiles: [],
        lastVerify: verifyResult,
        skeptic: lastSkeptic,
        siblingGaps: lastSkeptic?.siblingGaps ?? [],
        rounds,
        reason: "Identical failure signature repeated across consecutive rounds.",
        spentUsd,
      };
    }
    previousFailureSig = failureSignature;
  }

  await input.onRoundComplete?.({ round: maxRounds, spentUsd, rounds, status: "failed" });
  return {
    status: "failed",
    roundsRun: maxRounds,
    escalated,
    rollbackCount,
    tamperedTestFiles: [],
    lastVerify,
    skeptic: lastSkeptic,
    siblingGaps: lastSkeptic?.siblingGaps ?? [],
    rounds,
    reason: `Exceeded max verified goal rounds (${maxRounds}).`,
    spentUsd,
  };
}
