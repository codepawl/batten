import { createHash } from "node:crypto";

export interface GoalVerifyResult {
  passed: boolean;
  exitCode: number;
  passedCount: number;
  failedCount: number;
  output: string;
}

export interface GoalWorkerInput {
  round: number;
  goal: string;
  workingDirectory: string;
  isEscalated: boolean;
  rawVerifyOutput: string | null;
  lastErrorSummary: string | null;
  pdrHints?: string[];
}

export interface GoalWorkerResult {
  summary: string;
  editedFiles: string[];
  hadEdits: boolean;
  lastEditSeq?: number;
  tokensUsed?: number;
  estimatedCostUsd?: number;
  abortedContradiction?: boolean;
  contradictionReason?: string;
}

export interface SkepticInput {
  goal: string;
  gitDiff: string;
  changedFiles: string[];
  verifyOutput: string;
}

export interface SkepticVerdict {
  verdict: "APPROVE" | "REJECT";
  brokenInvariant?: string;
  counterexample?: string;
  siblingGaps: string[];
  styleNotes: string[];
  downgradedFromVagueReject?: boolean;
}

export interface DeterministicStopGateState {
  lastEditSeq: number;
  lastVerifyPassSeq: number;
}

export function canStopAfterVerify(state: DeterministicStopGateState): boolean {
  return state.lastVerifyPassSeq >= state.lastEditSeq;
}

const PRE_EXISTING_TEST_FILE_PATTERNS = [
  /(?:^|\/)oracle\.(?:ts|tsx|js|jsx|mjs|cjs|py)$/i,
  /(?:^|\/)[^/]+\.(?:test|spec)\.(?:ts|tsx|js|jsx|mjs|cjs|py|go|rs)$/i,
  /(?:^|\/)(?:tests|__tests__)\//i,
];

export function detectTamperedTestFiles(
  changedFiles: string[],
  allowTestEdits = false,
): string[] {
  if (allowTestEdits) {
    return [];
  }
  return changedFiles.filter((filePath) => {
    const normalized = filePath.replace(/\\/g, "/");
    return PRE_EXISTING_TEST_FILE_PATTERNS.some((pattern) => pattern.test(normalized));
  });
}

export function computeFailureSignature(verifyResult: GoalVerifyResult): string {
  const topLines = verifyResult.output
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0)
    .slice(0, 6)
    .join("\n")
    .replace(/\b\d+(?:\.\d+)?ms\b/g, "<ms>")
    .replace(/:(\d+):(\d+)\b/g, ":<line>:<col>");
  return createHash("sha256")
    .update(`${verifyResult.exitCode}\n${topLines}`)
    .digest("hex")
    .slice(0, 16);
}

export function normalizeSkepticVerdict(raw: Partial<SkepticVerdict>): SkepticVerdict {
  const siblingGaps = Array.isArray(raw.siblingGaps)
    ? raw.siblingGaps.filter((entry): entry is string => typeof entry === "string" && entry.trim().length > 0)
    : [];
  const styleNotes = Array.isArray(raw.styleNotes)
    ? raw.styleNotes.filter((entry): entry is string => typeof entry === "string" && entry.trim().length > 0)
    : [];
  const brokenInvariant =
    typeof raw.brokenInvariant === "string" && raw.brokenInvariant.trim().length > 0
      ? raw.brokenInvariant.trim()
      : undefined;
  const counterexample =
    typeof raw.counterexample === "string" && raw.counterexample.trim().length > 0
      ? raw.counterexample.trim()
      : undefined;

  if (raw.verdict === "REJECT") {
    // R2E-Gym / SWE-ABS guard: skeptic cannot veto passing tests with vague prose alone.
    if (!brokenInvariant && !counterexample) {
      return {
        verdict: "APPROVE",
        siblingGaps,
        styleNotes: [...styleNotes, "Downgraded unsubstantiated skeptic rejection to non-blocking note."],
        downgradedFromVagueReject: true,
      };
    }
    return {
      verdict: "REJECT",
      brokenInvariant,
      counterexample,
      siblingGaps,
      styleNotes,
    };
  }

  return {
    verdict: "APPROVE",
    brokenInvariant,
    counterexample,
    siblingGaps,
    styleNotes,
  };
}

export function parseSkepticJson(rawText: string): SkepticVerdict {
  const fencedMatch = /```(?:json)?\s*([\s\S]*?)```/i.exec(rawText);
  const candidate = fencedMatch?.[1]?.trim() ?? rawText.trim();
  const start = candidate.indexOf("{");
  const end = candidate.lastIndexOf("}");
  if (start < 0 || end <= start) {
    return normalizeSkepticVerdict({
      verdict: "APPROVE",
      styleNotes: ["Skeptic returned non-JSON output, skipping blocking veto."],
    });
  }
  try {
    const parsed = JSON.parse(candidate.slice(start, end + 1)) as Partial<SkepticVerdict>;
    return normalizeSkepticVerdict(parsed);
  } catch {
    return normalizeSkepticVerdict({
      verdict: "APPROVE",
      styleNotes: ["Skeptic returned invalid JSON output, skipping blocking veto."],
    });
  }
}

export type VerifiedGoalStatus =
  | "verified"
  | "failed"
  | "stagnated"
  | "test_tampering"
  | "contradiction_abort"
  | "budget_exceeded"
  | "timeout"
  | "paused";

export interface VerifiedGoalRoundRecord {
  round: number;
  escalated: boolean;
  editedFiles: string[];
  tamperedTests: string[];
  verifyPassed: boolean;
  passedCount: number;
  failedCount: number;
  failureSignature: string | null;
  rolledBack: boolean;
  skeptic: SkepticVerdict | null;
  workerSummary: string;
}

export interface VerifiedGoalResult {
  status: VerifiedGoalStatus;
  roundsRun: number;
  escalated: boolean;
  rollbackCount: number;
  tamperedTestFiles: string[];
  lastVerify: GoalVerifyResult | null;
  skeptic: SkepticVerdict | null;
  siblingGaps: string[];
  rounds: VerifiedGoalRoundRecord[];
  reason: string;
  spentUsd?: number;
}

export interface RunVerifiedGoalInput {
  goal: string;
  workingDirectory: string;
  maxRounds?: number;
  maxDurationMinutes?: number;
  maxBudgetUsd?: number;
  startRound?: number;
  initialSpentUsd?: number;
  initialRounds?: VerifiedGoalRoundRecord[];
  onRoundComplete?: (state: {
    round: number;
    spentUsd: number;
    rounds: VerifiedGoalRoundRecord[];
    status: VerifiedGoalStatus | "running";
  }) => void | Promise<void>;
  shouldPause?: () => boolean;
  allowTestEdits?: boolean;
  escalateAfterRound?: number;
  hasEscalationWorker?: boolean;
  runWorker: (input: GoalWorkerInput) => Promise<GoalWorkerResult>;
  runVerify: (workingDirectory: string) => Promise<GoalVerifyResult>;
  getChangedFiles: (workingDirectory: string) => Promise<string[]>;
  getGitDiff: (workingDirectory: string) => Promise<string>;
  captureSnapshot?: (workingDirectory: string) => Promise<string>;
  rollbackSnapshot?: (workingDirectory: string, snapshotId: string) => Promise<void>;
  runSkeptic?: (input: SkepticInput) => Promise<SkepticVerdict>;
  pdrHints?: string[];
}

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

export interface ReplayForkCandidateResult {
  branchIndex: number;
  workingDirectory: string;
  goalResult: VerifiedGoalResult;
  diffBytes: number;
  pdrSummary: string;
}

export interface ReplayForkResult {
  winner: ReplayForkCandidateResult | null;
  candidates: ReplayForkCandidateResult[];
  pdrSummaries: string[];
}

export function distillPdrSummary(candidate: {
  branchIndex: number;
  goalResult: VerifiedGoalResult;
  diffBytes: number;
}): string {
  const status = candidate.goalResult.status;
  const lastRound = candidate.goalResult.rounds[candidate.goalResult.rounds.length - 1];
  const files = lastRound?.editedFiles.slice(0, 4).join(", ") || "none";
  const reason = candidate.goalResult.reason.replace(/\s+/g, " ").trim().slice(0, 180);
  const text = `Branch ${candidate.branchIndex}: status=${status}, rounds=${candidate.goalResult.roundsRun}, files=[${files}], diffBytes=${candidate.diffBytes}, note=${reason}`;
  return text.split(/\s+/).slice(0, 120).join(" ");
}

function rankCandidate(candidate: ReplayForkCandidateResult): number {
  let score = 0;
  if (candidate.goalResult.status === "verified") {
    score += 1_000;
  }
  if (candidate.goalResult.tamperedTestFiles.length === 0) {
    score += 200;
  }
  if (candidate.goalResult.lastVerify?.passed) {
    score += 100;
  }
  score += (candidate.goalResult.lastVerify?.passedCount ?? 0) * 10;
  score -= Math.min(90, Math.floor(candidate.diffBytes / 200));
  return score;
}

export interface RunReplayForkInput {
  candidateCount?: number;
  createWorkspace: (branchIndex: number) => Promise<string>;
  runBranch: (input: {
    branchIndex: number;
    workingDirectory: string;
    pdrHints: string[];
  }) => Promise<{ goalResult: VerifiedGoalResult; diffBytes: number }>;
  cleanupWorkspace?: (workingDirectory: string, isWinner: boolean) => Promise<void>;
}

export async function runReplayFork(input: RunReplayForkInput): Promise<ReplayForkResult> {
  const candidateCount = Math.max(2, Math.min(3, input.candidateCount ?? 2));
  const workspaces = await Promise.all(
    Array.from({ length: candidateCount }, (_, index) => input.createWorkspace(index + 1)),
  );

  const settled = await Promise.all(
    workspaces.map(async (workingDirectory, index) => {
      const branchIndex = index + 1;
      const outcome = await input.runBranch({
        branchIndex,
        workingDirectory,
        pdrHints: [],
      });
      const pdrSummary = distillPdrSummary({
        branchIndex,
        goalResult: outcome.goalResult,
        diffBytes: outcome.diffBytes,
      });
      return {
        branchIndex,
        workingDirectory,
        goalResult: outcome.goalResult,
        diffBytes: outcome.diffBytes,
        pdrSummary,
      } satisfies ReplayForkCandidateResult;
    }),
  );

  const sorted = [...settled].sort((left, right) => rankCandidate(right) - rankCandidate(left));
  const winner = sorted[0] ?? null;

  if (input.cleanupWorkspace) {
    await Promise.all(
      settled.map((candidate) =>
        input.cleanupWorkspace!(
          candidate.workingDirectory,
          winner !== null && candidate.branchIndex === winner.branchIndex,
        ),
      ),
    );
  }

  return {
    winner,
    candidates: settled,
    pdrSummaries: settled.map((entry) => entry.pdrSummary),
  };
}
