import type {
  ReplayForkCandidateResult,
  ReplayForkResult,
  RunReplayForkInput,
  VerifiedGoalResult,
} from "./types";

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
