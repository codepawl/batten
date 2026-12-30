export type {
  DeterministicStopGateState,
  GoalVerifyResult,
  GoalWorkerInput,
  GoalWorkerResult,
  ReplayForkCandidateResult,
  ReplayForkResult,
  RunReplayForkInput,
  RunVerifiedGoalInput,
  SkepticInput,
  SkepticVerdict,
  VerifiedGoalResult,
  VerifiedGoalRoundRecord,
  VerifiedGoalStatus,
} from "./verified-goal/types";
export {
  canStopAfterVerify,
  computeFailureSignature,
  detectTamperedTestFiles,
  normalizeSkepticVerdict,
  parseSkepticJson,
} from "./verified-goal/guards";
export { runVerifiedGoal } from "./verified-goal/runner";
export { distillPdrSummary, runReplayFork } from "./verified-goal/replay-fork";
