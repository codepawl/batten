export { AutoApprovalEngine } from "./auto-approval/engine";
export {
  buildAllowTaskKey,
  buildAlwaysAllowKeys,
  extractAllowCommandPrefix,
  formatAlwaysAllowRuleLabel,
  normalizeAlwaysAllowRuleKey,
} from "./auto-approval/rule-keys";
export { analyzeShellCommand } from "./auto-approval/shell-analyzer";
export { READ_ONLY_TOOLS } from "./auto-approval/tool-sets";
export {
  AlwaysAllowRuleNotFoundError,
  AlwaysAllowRuleValidationError,
  GUARD_RULE_CATALOG,
  type ApprovalDecisionTrace,
  type AutoApprovalInput,
  type AutoApprovalOutcome,
  type FallbackClassifier,
  type GuardEvaluation,
  type GuardEvaluator,
  type GuardRuleDescriptor,
  type ShellAnalysisResult,
} from "./auto-approval/types";
