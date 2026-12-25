import type {
  AppSettings,
  ApprovalDecisionAction,
  ApprovalRequest,
  ContextBudgetReport,
  ExecutionMode,
  ProjectConfig,
  ReasoningEffort,
  RuntimeProfile,
  SessionNode,
  ThemePreference,
  ThreadTask,
  ThreadTaskStatus,
  WorkspaceMode,
} from "@batten/protocol";

export interface ThreadRecord {
  id: string;
  title: string;
  workingDirectory: string;
  workspaceMode: WorkspaceMode;
  activeBranchId: string;
  pinned: boolean;
  archived: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface BranchRecord {
  id: string;
  threadId: string;
  label: string;
  headNodeId: string | null;
  forkFromNodeId: string | null;
  createdAt: string;
}

export interface ProviderStatus {
  profile: RuntimeProfile;
  source: "template" | "user";
  ready: boolean;
  missingEnvKey: string | null;
  binaryFound: boolean | null;
}

export interface ProviderCatalogResponse {
  templates: RuntimeProfile[];
  profiles: RuntimeProfile[];
  statuses: ProviderStatus[];
  errors: Array<{ filePath: string; message: string }>;
  platformKeyConfigured?: boolean;
}

export interface ProviderTestResponse {
  ok: boolean;
  ready: boolean;
  message: string;
  missingEnvKey: string | null;
  binaryFound: boolean | null;
  discoveredModels?: string[];
}

export interface LiveDiffFile {
  filePath: string;
  status: "modified" | "added" | "deleted" | "untracked" | "renamed";
  additions: number;
  deletions: number;
  patch: string;
  truncated: boolean;
}

export interface WorkspaceLease {
  threadId: string;
  mode: WorkspaceMode;
  originalDirectory: string;
  effectiveDirectory: string;
  repoRoot: string | null;
  worktreePath: string | null;
  branchName: string | null;
  undoDir: string | null;
  snapshotCount: number;
  createdAt: string;
}

export interface LiveDiffResponse {
  isGitRepo: boolean;
  repoRoot: string | null;
  files: LiveDiffFile[];
  totalAdditions: number;
  totalDeletions: number;
  workspace: WorkspaceLease | null;
}

export interface VerifyCheckResult {
  name: string;
  command: string[];
  required: boolean;
  passed: boolean;
  exitCode: number | null;
  timedOut: boolean;
  durationMs: number;
  outputTail: string;
}

export interface VerifyGateReport {
  passed: boolean;
  configFound: boolean;
  configPath: string;
  source?: "config" | "auto_detected" | "none";
  detectedChecks?: Array<{
    name: string;
    command: string[];
    required: boolean;
    timeoutMs?: number;
  }>;
  results: VerifyCheckResult[];
  totalDurationMs: number;
}

export interface CriticFinding {
  file?: string;
  line?: number;
  severity?: string;
  summary: string;
}

export interface CriticReviewResult {
  verdict: "clean" | "bug" | "skipped" | "error";
  status?: string;
  summary: string;
  findings: CriticFinding[];
  model?: string;
  effort?: string;
  durationMs?: number;
  error?: string;
}

export interface TraceEvent {
  timestamp: string;
  kind: string;
  threadId?: string;
  branchId?: string;
  durationMs?: number;
  outcome?: string;
  rule?: string;
  detail?: string;
  error?: string;
}

export interface DaemonMetrics {
  ok: boolean;
  uptimeMs: number;
  guard: {
    available: boolean;
    callCount: number;
    p50Ms: number;
    p95Ms: number;
    errorCount: number;
    circuitOpen: boolean;
  };
  traces: { totalEmitted: number; bufferSize: number };
  activeInstances: number;
  hibernatedSessions: number;
  activeTurns: number;
  pendingApprovals: number;
}

export interface HealthResponse {
  ok: boolean;
  version: string;
  buildId?: string;
  guardAvailable: boolean;
  providersCount: number;
  drivers: string[];
  defaultScratchDirectory?: string;
  activeTurnThreadIds?: string[];
}

export interface McpUnifiedServerEntry {
  serverName: string;
  sources: string[];
  scope: "shared" | "single_harness" | "canonical_only";
  hasConflict: boolean;
  changedKeys: string[];
  commandPreview: string | null;
  inCanonical?: boolean;
  enabled?: boolean;
  transport?: "stdio" | "http";
  command?: string | null;
  args?: string[];
  url?: string | null;
  envKeys?: string[];
}

export interface McpProbeResult {
  serverName: string;
  ok: boolean;
  toolCount: number;
  tools: string[];
  error?: string;
}

export interface McpDriftResponse {
  report: {
    canonicalPath: string;
    canonicalCount: number;
    allInSync: boolean;
    targets: Array<{
      id: string;
      label?: string;
      filePath: string;
      exists?: boolean;
      readOnly?: boolean;
      inSync: boolean;
      servers: Array<{
        serverName: string;
        status: "in_sync" | "missing_in_target" | "extra_in_target" | "config_mismatch";
        changedKeys: string[];
      }>;
    }>;
    unifiedServers?: McpUnifiedServerEntry[];
  };
}

export interface SearchHit {
  nodeId: string;
  threadId: string;
  branchId: string;
  kind: string;
  createdAt: string;
  snippet: string;
}

export interface TerminalLine {
  id: number;
  execId: string;
  stream: "cmd" | "stdout" | "stderr" | "system";
  text: string;
}

export interface StreamingToolCall {
  callId: string;
  toolName: string;
  arguments: Record<string, unknown>;
  status: "running" | "ok" | "error" | "blocked";
  summary: string;
  outputTail: string;
  exitCode?: number | null;
}

export interface WebSearchSource {
  title: string;
  url: string;
  domain: string;
}

export interface SubagentRunRecord {
  subagentId: string;
  role: string;
  model: string | null;
  effort: string | null;
  status: "started" | "completed" | "failed";
  text: string;
  durationMs: number | null;
  createdAt: string;
}

export interface StreamingTurnState {
  threadId: string;
  branchId: string;
  turnId: string;
  profileId: string;
  model: string;
  effort?: ReasoningEffort;
  promptText?: string;
  startedAtMs: number;
  text: string;
  reasoning: string;
  tools: StreamingToolCall[];
  subagents: SubagentRunRecord[];
  compactedCount: number;
}

export type ActiveView = "new-thread" | "thread" | "settings";

export type SettingsTab =
  | "providers"
  | "usage"
  | "mcp"
  | "permissions"
  | "environments"
  | "project"
  | "general"
  | "appearance"
  | "notifications"
  | "shortcuts"
  | "storage";

export type UsageWindow = "24h" | "7d" | "30d" | "all";

export interface ModelUsageItem {
  model: string;
  turns: number;
  inputTokens: number;
  outputTokens: number;
  cachedTokens: number;
  totalTokens: number;
}

export interface ProviderUsageItem {
  profileId: string;
  displayName: string;
  driver: string;
  ready: boolean;
  turns: number;
  inputTokens: number;
  outputTokens: number;
  cachedTokens: number;
  totalTokens: number;
  sharePercent: number;
  avgDurationMs: number | null;
  lastUsedAt: string | null;
  models: ModelUsageItem[];
}

export interface RecentUsageItem {
  nodeId: string;
  threadId: string;
  threadTitle: string;
  profileId: string;
  model: string;
  inputTokens: number;
  outputTokens: number;
  cachedTokens: number;
  totalTokens: number;
  durationMs: number | null;
  createdAt: string;
}

export type ProviderQuotaStatus =
  | "available"
  | "not_configured"
  | "local"
  | "unsupported"
  | "error";

export interface QuotaBucket {
  id: string;
  groupLabel?: string;
  label: string;
  remainingPercent: number;
  resetAt: string | null;
  disabled?: boolean;
  note?: string | null;
}

export interface ProviderQuotaSnapshot {
  profileId: string;
  displayName: string;
  driver: string;
  ready: boolean;
  status: ProviderQuotaStatus;
  planLabel: string | null;
  reason: string | null;
  buckets: QuotaBucket[];
  fetchedAt: string;
}

export interface UsageTimeBucket {
  bucketStartIso: string;
  turns: number;
  inputTokens: number;
  outputTokens: number;
  totalTokens: number;
  avgDurationMs: number | null;
  byProvider?: Record<string, { tokens: number; turns: number }>;
  byModel?: Record<string, { tokens: number; turns: number }>;
}

export interface TopThreadUsage {
  threadId: string;
  title: string;
  profileId: string;
  turns: number;
  totalTokens: number;
  sharePercent: number;
}

export interface ToolActivityBucket {
  bucketStartIso: string;
  total: number;
  byTool: Record<string, number>;
}

export interface ToolActivitySummary {
  totalCalls: number;
  topTools: Array<{ name: string; calls: number }>;
  series: ToolActivityBucket[];
}

export interface UsageReport {
  window: UsageWindow;
  sinceIso: string | null;
  totals: {
    turns: number;
    inputTokens: number;
    outputTokens: number;
    cachedTokens: number;
    totalTokens: number;
    threadsCount: number;
  };
  series?: UsageTimeBucket[];
  topThreads?: TopThreadUsage[];
  toolActivity?: ToolActivitySummary;
  quotas?: ProviderQuotaSnapshot[];
  providers: ProviderUsageItem[];
  recent: RecentUsageItem[];
}

export type InspectorTab =
  | "diff"
  | "trace"
  | "taste"
  | "subagents"
  | "tasks"
  | "new-tab"
  | "file"
  | "artifact"
  | "background";

export interface BackgroundTaskRecord {
  id: string;
  kind: "turn" | "terminal";
  label: string;
  threadId: string;
  status: "running";
}

export interface WorkspaceFileView {
  path: string;
  content: string;
  truncated: boolean;
}

export interface ArtifactView {
  id: string;
  title: string;
  markdown: string;
}

export interface EnvironmentShellOption {
  id: "auto" | "powershell" | "pwsh" | "git-bash" | "cmd" | "zsh" | "bash" | "sh";
  label: string;
  executable: string;
  available: boolean;
}

export interface EnvironmentReport {
  platform: string;
  arch: string;
  shell: string;
  defaultShell: EnvironmentShellOption["id"];
  availableShells: EnvironmentShellOption[];
  guardAvailable: boolean;
  guardEnabled: boolean;
  guardBinaryPath: string | null;
  guardBinaryOverride: string | null;
  activeProvidersCount: number;
  tools: Array<{
    name: string;
    path: string | null;
    detectedPath: string | null;
    overridePath: string | null;
    available: boolean;
  }>;
  customEnvVars: Record<string, string>;
}

export type JudgeModelDownloadState =
  | "available"
  | "downloading_runtime"
  | "downloading"
  | "downloaded"
  | "error";

export interface JudgeModelStatus {
  id: string;
  name: string;
  quant: string;
  license: string;
  sizeBytes: number;
  summary: string;
  filename: string;
  recommended?: boolean;
  state: JudgeModelDownloadState;
  downloadedBytes: number;
  totalBytes: number;
  error: string | null;
  localPath: string;
}

export interface JudgeStatusReport {
  enabled: boolean;
  activeModelId: string | null;
  runtimeAvailable: boolean;
  runtimeSource: "path" | "managed" | "none";
  runtimePath: string | null;
  models: JudgeModelStatus[];
}

export interface JudgeTestResult {
  ok: boolean;
  modelId?: string;
  command?: string;
  verdict?: "allow" | "deny_and_continue" | "ask_user";
  reason?: string;
  latencyMs?: number;
  error?: string;
}

export interface PermissionRulesReport {
  guardRules: Array<{
    id: string;
    label: string;
    description: string;
    risk: string;
  }>;
  alwaysAllowRules: Array<{
    key: string;
    label?: string;
    createdAt?: string;
  }>;
  disabledGuardRules: string[];
}

export type TasteScoringMode = "fast" | "deep";

export interface TasteDials {
  density: number;
  warmth: number;
  maya_kappa: number;
  anti_slop_eta: number;
}

export interface TasteStatusResponse {
  configured: boolean;
  source: "mcp_json" | "env_override" | "auto_detected" | null;
  running: boolean;
  serverName: string;
  commandPreview: string | null;
  tools: string[];
  idleTimeoutMs: number;
  defaultMode: TasteScoringMode;
}

export interface TastePairCandidate {
  id: string;
  label?: string;
  description?: string;
  caption?: string;
  imagePath?: string;
  imageUrl?: string;
  image?: string;
  html_path?: string;
  htmlPath?: string;
  path?: string;
  url?: string;
}

export interface TastePairResponse {
  pairId?: string;
  pair_id?: string;
  picks?: number;
  step?: number;
  recommended_steps?: number;
  axis_probe?: string;
  confidence?: number;
  context?: string;
  prompt?: string;
  optionA?: TastePairCandidate;
  optionB?: TastePairCandidate;
  option_a?: TastePairCandidate;
  option_b?: TastePairCandidate;
  left?: TastePairCandidate;
  right?: TastePairCandidate;
  candidates?: TastePairCandidate[];
  imageA?: string;
  imageB?: string;
  leftImage?: string;
  rightImage?: string;
}

export interface TasteChoiceResponse {
  recorded?: boolean;
  winner?: string;
  picks?: number;
  step?: number;
  confidence?: number;
  converged?: boolean;
  message?: string;
}

export interface TasteBriefResponse {
  markdown?: string;
  prompt_brief?: string;
  summary?: string;
  tokens?: Record<string, string>;
  avoid?: string[];
  anti_slop_rules?: string[];
  rules?: string[];
  exemplars?: TastePairCandidate[];
  dials?: Partial<TasteDials>;
}

export interface TasteCritiqueItem {
  channel?: string;
  category?: string;
  severity?: string;
  message?: string;
  detail?: string;
  selector?: string;
}

export interface TasteScoreResponse {
  craft?: number | { v_det?: number; passed?: boolean; n_findings?: number; n_warnings?: number };
  taste?: number;
  maya?: number;
  total?: number;
  score?: number;
  scores?: {
    total_monotonic?: number;
    v_det_craft?: number;
    u_taste_proxy?: number;
    u_maya_anti_slop?: number;
    slop_density_prior?: number;
  };
  mode?: TasteScoringMode;
  passed?: boolean;
  critique?:
    | TasteCritiqueItem[]
    | {
        craft_repairs?: string[];
        taste_shifts?: string[];
        slop_repulsions?: string[];
      };
  summary?: string;
  error?: string;
}

export type ConnectionState = "connected" | "reconnecting" | "disconnected";

export interface ContextMenuState {
  kind: "thread" | "project" | "message";
  x: number;
  y: number;
  anchorRect?: { top: number; bottom: number; left: number; right: number };
  threadId?: string;
  projectKey?: string;
  projectDirectory?: string;
  projectLabel?: string;
  isGeneral?: boolean;
  messageNodeId?: string;
  messageText?: string;
  turnUserNodeId?: string;
}

export interface ProjectListEntry {
  path: string;
  name: string;
  isGitRepo: boolean;
  source: "recent" | "discovered";
}

export interface ProjectInspection {
  exists: boolean;
  directory: string;
  name: string;
  isGitRepo: boolean;
  repoRoot: string | null;
  branch: string | null;
  canWorktree: boolean;
}

export interface WorkspaceEntry {
  path: string;
  name: string;
  kind: "file" | "folder";
}

export interface SkillEntry {
  name: string;
  description: string;
  source: "Workspace" | "Global";
}

export interface ComposerAttachment {
  id: string;
  name: string;
  mimeType: string;
  sizeBytes: number;
  isImage: boolean;
  previewUrl: string | null;
  stagedPath: string | null;
  staging: boolean;
  error: string | null;
}

export interface QuotedReplyState {
  nodeId: string;
  preview: string;
  rawText: string;
}

export interface TurnReceiptView {
  filesRead: string[];
  filesEdited: Array<{ path: string; additions: number; deletions: number }>;
  commandsRun: Array<{ command: string; exitCode: number | null; durationMs: number; passed: boolean }>;
  verifyStatus: "passed" | "failed" | "unverified";
  verifySummary: string | null;
  unverifiedEditsWarning: boolean;
  totalActions: number;
  recordedAt: string;
}

export interface GoalLedgerRound {
  round: number;
  escalated: boolean;
  editedFiles: string[];
  tamperedTests: string[];
  verifyPassed: boolean;
  passedCount: number;
  failedCount: number;
  failureSignature: string | null;
  rolledBack: boolean;
  skeptic: {
    verdict: "APPROVE" | "REJECT";
    brokenInvariant?: string;
    counterexample?: string;
    siblingGaps: string[];
    styleNotes: string[];
  } | null;
  workerSummary: string;
}

export interface GoalLedgerState {
  goal: string;
  status: "running" | "verified" | "failed" | "stagnated" | "test_tampering" | "contradiction_abort";
  maxRounds: number;
  replayFork?: boolean;
  roundsRun: number;
  rollbackCount: number;
  tamperedTestFiles: string[];
  siblingGaps: string[];
  rounds: GoalLedgerRound[];
  reason: string;
  updatedAt: string;
}

export interface PendingNativeQuestion {
  questionId: string;
  threadId: string;
  branchId: string;
  question: string;
  options: string[];
  allowFreeText: boolean;
  multiSelect: boolean;
}

export interface DiffCommentItem {
  id: string;
  filePath: string;
  lineNumber: number;
  codeLine: string;
  comment: string;
}

export interface GitShipStatusResponse {
  isGitRepo: boolean;
  repoRoot: string | null;
  branch: string | null;
  baseBranch: string | null;
  ahead: number;
  behind: number;
  changedCount: number;
  ghAvailable: boolean;
  remoteUrl: string | null;
  suggestedMessage: string;
}

export interface ConfirmModalState {
  title: string;
  description: string;
  confirmLabel: string;
  cancelLabel?: string;
  tone?: "danger" | "default";
  onConfirm: () => Promise<void> | void;
}

export type {
  AppSettings,
  ApprovalDecisionAction,
  ApprovalRequest,
  ContextBudgetReport,
  ExecutionMode,
  ProjectConfig,
  ReasoningEffort,
  RuntimeProfile,
  SessionNode,
  ThemePreference,
  ThreadTask,
  ThreadTaskStatus,
  WorkspaceMode,
};
