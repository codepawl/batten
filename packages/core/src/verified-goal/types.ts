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
