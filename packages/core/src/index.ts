export {
  AutoApprovalEngine,
  buildAllowTaskKey,
  type ApprovalDecisionTrace,
  type AutoApprovalInput,
  type AutoApprovalOutcome,
  type FallbackClassifier,
  type GuardEvaluation,
  type GuardEvaluator,
} from "./auto-approval";
export {
  inspectProviderStatus,
  loadProviderCatalog,
  loadProviderProfiles,
  resolveExecutablePath,
  type ProviderCatalog,
  type ProviderLoadError,
  type ProviderLoadResult,
  type ProviderStatus,
} from "./provider-loader";
export {
  SqliteSessionStore,
  type AppendNodeInput,
  type BranchRecord,
  type CreateThreadInput,
  type ForkBranchInput,
  type SearchHit,
  type ThreadRecord,
} from "./sqlite-session-store";
export {
  TraceBus,
  type TraceBusOptions,
  type TraceEmitInput,
  type TraceEvent,
  type TraceFilter,
  type TraceKind,
  type TraceStats,
  type TraceSubscriber,
} from "./trace-bus";
export {
  buildContextBridgePacket,
  captureGitDiffSnapshot,
  forkThreadWithBridge,
  formatBridgePrompt,
  type BuildBridgeInput,
  type ForkWithBridgeInput,
  type ForkWithBridgeResult,
  type GitDiffSnapshot,
} from "./context-bridge";
export {
  DEFAULT_CRITIC_OPTIONS,
  parseCriticJson,
  runCrossVendorCritic,
  type CriticAdapterOptions,
  type CriticExecutionAdapter,
  type CriticFinding,
  type CriticReviewResult,
  type RunCriticInput,
} from "./critic-review";
export {
  loadVerifyConfig,
  runVerifyGate,
  VerifyCheckConfigSchema,
  VerifyConfigSchema,
  VerifyCriticConfigSchema,
  type RunVerifyGateInput,
  type VerifyCheckConfig,
  type VerifyCheckResult,
  type VerifyConfig,
  type VerifyCriticConfig,
  type VerifyGateReport,
} from "./verify-gate";
export {
  detectGitRepoRoot,
  WorkspaceManager,
  type AcquireWorkspaceInput,
  type ReleaseResult,
  type SnapshotCaptureResult,
  type UndoResult,
  type WorkspaceLease,
  type WorkspaceManagerOptions,
} from "./workspace-manager";
