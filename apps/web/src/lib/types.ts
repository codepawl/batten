import type {
  AppSettings,
  ApprovalDecisionAction,
  ApprovalRequest,
  ChatWidgetPayload,
  ContextBudgetReport,
  ExecutionMode,
  ProjectConfig,
  ReasoningEffort,
  RuntimeProfile,
  SessionNode,
  SwarmPreset,
  SwarmRunRecord,
  SwarmRunStatus,
  SwarmWorkerRecord,
  SwarmWorkerStatus,
  ThemePreference,
  ThreadTask,
  ThreadTaskStatus,
  Tier1Primitive,
  WidgetCtaAction,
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
  lastProfileId?: string | null;
  lastModel?: string | null;
  lastEffort?: ReasoningEffort | null;
  previousProfileId?: string | null;
  previousModel?: string | null;
  previousEffort?: ReasoningEffort | null;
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
  authRequired?: boolean;
  buildId?: string;
  guardAvailable?: boolean;
  providersCount?: number;
  drivers?: string[];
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
  | "memory"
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
  estimatedCostUsd?: number;
  cacheSavingsUsd?: number;
  pricedTurns?: number;
  unpricedTurns?: number;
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
  estimatedCostUsd?: number | null;
  cacheSavingsUsd?: number;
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
  estimatedCostUsd?: number;
  cacheSavingsUsd?: number;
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

export interface RecentJudgeCallSummary {
  traceId: string;
  timestamp: string;
  outcome: "allow" | "ask_user" | "error";
  backend: "cache" | "api" | "local";
  cacheHit: boolean;
  modelLabel: string | null;
  durationMs: number;
  commandPreview: string;
  reason: string | null;
  error: string | null;
  inputTokens: number;
  outputTokens: number;
  estimatedCostUsd: number | null;
}

export interface JudgeTelemetrySummary {
  calls: number;
  apiCalls: number;
  localCalls: number;
  cacheHits: number;
  errors: number;
  allowCount: number;
  askCount: number;
  avgLatencyMs: number | null;
  p95LatencyMs: number | null;
  inputTokens: number;
  outputTokens: number;
  estimatedCostUsd: number;
  lastModelLabel: string | null;
  lastCallAt: string | null;
}

export interface ApprovalTelemetrySummary {
  totalDecisions: number;
  layer1Count: number;
  layer2Count: number;
  layer3JudgeCount: number;
  layer3ManualCount: number;
  autoHandledPercent: number;
  avgLayer1Ms: number | null;
  judge: JudgeTelemetrySummary;
  recentJudgeCalls: RecentJudgeCallSummary[];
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
    estimatedCostUsd?: number;
    cacheSavingsUsd?: number;
    pricedTurns?: number;
    unpricedTurns?: number;
  };
  series?: UsageTimeBucket[];
  topThreads?: TopThreadUsage[];
  toolActivity?: ToolActivitySummary;
  approvalTelemetry?: ApprovalTelemetrySummary;
  quotas?: ProviderQuotaSnapshot[];
  providers: ProviderUsageItem[];
  recent: RecentUsageItem[];
}

export type InspectorTab =
  | "diff"
  | "trace"
  | "subagents"
  | "tasks"
  | "widget"
  | "new-tab"
  | "file"
  | "artifact"
  | "background";

export interface BackgroundTaskRecord {
  id: string;
  kind: "shell_bg" | "subagent" | "turn" | "terminal";
  label: string;
  command?: string;
  threadId: string;
  branchId?: string;
  status: "queued" | "running" | "completed" | "failed" | "killed";
  isDaemon?: boolean;
  createdAt?: string;
  startedAt?: string | null;
  exitCode?: number | null;
  logPath?: string | null;
  logTail?: string[];
  watchPattern?: string | null;
}

export interface ScheduleRecord {
  id: string;
  threadId: string;
  branchId: string;
  kind: "timer" | "cron";
  cronExpression: string | null;
  durationSeconds: number | null;
  nextFireAt: string | null;
  prompt: string;
  timerCondition: string;
  exactTiming: boolean;
  isDaemon: boolean;
  maxIterations: number | null;
  firedCount: number;
  status: "active" | "paused" | "fired" | "cancelled" | "expired";
  executionMode?: "in_thread" | "isolated";
  profileId?: string | null;
  model?: string | null;
  expiresAt?: string | null;
  lastRunAt?: string | null;
  lastOutcome?: "ok" | "silent" | "error" | null;
  lastError?: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface ActivitySnapshot {
  schedules: ScheduleRecord[];
  tasks: BackgroundTaskRecord[];
  maxConcurrent: number;
  activeGoals: Array<{ threadId: string; ledger: GoalLedgerState }>;
}

export interface WorkspaceFileView {
  path: string;
  fullPath?: string;
  name?: string;
  content: string;
  truncated: boolean;
  sizeBytes?: number;
  isBinary?: boolean;
  isImage?: boolean;
  isMarkdown?: boolean;
  isDirectory?: boolean;
  mimeType?: string;
  line?: number | null;
  lineEnd?: number | null;
  error?: string | null;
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

export interface LspServerStatus {
  id: string;
  label: string;
  extensions: string[];
  available: boolean;
  executablePath: string | null;
  installHint: string;
  running: boolean;
  workspaceRoot: string | null;
  requestCount: number;
  avgLatencyMs: number;
  lastLatencyMs: number | null;
  lastError: string | null;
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
  lspServers?: LspServerStatus[];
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
  backend?: "auto" | "api" | "local";
  strictness?: "cautious" | "balanced" | "autonomous";
  cacheEnabled?: boolean;
  cacheSize?: number;
  apiModel?: string | null;
  localFallbackReady?: boolean;
  resolvedBackend?: "api" | "local" | "none";
  resolvedSource?: "configured" | "auto" | "local" | "none";
  resolvedModelId?: string | null;
  resolvedModelLabel?: string | null;
  telemetry?: ApprovalTelemetrySummary;
}

export interface JudgeTestResult {
  ok: boolean;
  backend?: "api" | "local";
  modelId?: string;
  modelLabel?: string | null;
  command?: string;
  verdict?: "allow" | "deny_and_continue" | "ask_user";
  reason?: string;
  latencyMs?: number;
  inputTokens?: number;
  outputTokens?: number;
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
  sandboxStatus?: {
    backend: string;
    kernelEnforced: boolean;
    supportsNetworkOff: boolean;
  };
}

export type ConnectionState = "connected" | "reconnecting" | "disconnected";

export interface ContextMenuState {
  kind: "thread" | "project" | "message" | "file" | "inspector-tab";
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
  filePath?: string;
  fileLine?: number | null;
  fileLineEnd?: number | null;
  fileLabel?: string;
  inspectorTabId?: string;
  inspectorTabKind?: InspectorTab;
  inspectorTabLabel?: string;
  inspectorTabPinned?: boolean;
  inspectorTabFilePath?: string;
  inspectorTabCanCloseOthers?: boolean;
  inspectorTabCanCloseRight?: boolean;
  inspectorTabCanMoveLeft?: boolean;
  inspectorTabCanMoveRight?: boolean;
  inspectorTabEmptyStrip?: boolean;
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
  icon?: string;
  source: "Workspace" | "Global" | "Builtin";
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
  status:
    | "running"
    | "paused"
    | "verified"
    | "failed"
    | "stagnated"
    | "test_tampering"
    | "contradiction_abort"
    | "budget_exceeded"
    | "timeout";
  maxRounds: number;
  maxDurationMinutes?: number | null;
  maxBudgetUsd?: number | null;
  spentUsd?: number;
  replayFork?: boolean;
  roundsRun: number;
  rollbackCount: number;
  tamperedTestFiles: string[];
  siblingGaps: string[];
  rounds: GoalLedgerRound[];
  reason: string;
  updatedAt: string;
}

export interface AskUserQuestionItem {
  id: string;
  question: string;
  options: string[];
  allowFreeText: true;
  multiSelect: boolean;
}

export interface PendingNativeQuestion {
  questionId: string;
  threadId: string;
  branchId: string;
  question: string;
  options: string[];
  allowFreeText: boolean;
  multiSelect: boolean;
  questions?: AskUserQuestionItem[];
}

export interface NormalizedAskQuestion {
  id: string;
  question: string;
  options: Array<{ index: number; label: string; recommended: boolean }>;
  multiSelect: boolean;
  allowFreeText: true;
}

export interface QuestionSelectionEntry {
  selectedIndices: number[];
  notesByIndex: Record<number, string>;
  otherSelected: boolean;
  otherText: string;
}

export interface SubmittedQuestionRecord {
  id: string;
  threadId: string;
  branchId: string;
  questions: NormalizedAskQuestion[];
  selections: Record<string, QuestionSelectionEntry>;
  formattedAnswer: string;
  summaryChipText: string;
  status: "submitted" | "skipped";
  submittedAt: string;
}

export type WidgetEscalationReason =
  | "wide_table"
  | "width_hint_wide"
  | "horizontal_overflow"
  | "tabs_or_filters"
  | "height_exceeded"
  | "manual";

export interface EscalatedWidgetEntry {
  widgetId: string;
  threadId: string;
  branchId: string;
  widget: ChatWidgetPayload;
  reason: WidgetEscalationReason;
  reasons: WidgetEscalationReason[];
  reasonLabel: string;
  surroundingText?: string;
  measuredHeight?: number;
  measuredWidth?: number;
  escalatedAt: string;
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

export interface ToastAction {
  label: string;
  onClick: () => void;
}

export interface ConfirmModalState {
  title: string;
  description: string;
  confirmLabel: string;
  cancelLabel?: string;
  tone?: "danger" | "default";
  checkboxLabel?: string;
  checkboxDefaultChecked?: boolean;
  onConfirm: (options?: { checkboxChecked: boolean }) => Promise<void> | void;
}

export function resolveProjectDisplayDirectory(workingDirectory: string): string {
  const trimmed = workingDirectory.trim();
  if (!trimmed) {
    return "";
  }
  const withoutTrailing = trimmed.replace(/[\\/]+$/, "");
  const match = /^(.+?)[\\/]\.worktrees[\\/]batten-[^\\/]+(?:[\\/].*)?$/i.exec(withoutTrailing);
  if (match && match[1]) {
    return match[1];
  }
  return trimmed;
}

export interface MemoryStateResponse {
  memoryText: string;
  userText: string;
  memoryCharLimit: number;
  userCharLimit: number;
  memoryPath: string;
  userPath: string;
}

export interface MemoryWriteResponse {
  ok: boolean;
  target: "memory" | "user";
  charsUsed: number;
  charLimit: number;
  message: string;
}

export interface LearningEntryItem {
  id: string;
  projectKey: string;
  kind: "episode" | "rule" | "anti_pattern";
  failureSignature: string;
  title: string;
  content: string;
  provenance: "user" | "verified_run" | "untrusted_repo" | "web";
  helpfulCount: number;
  harmfulCount: number;
  sessionIds: string[];
  status: "candidate" | "active" | "archived";
  createdAt: string;
  updatedAt: string;
  lastUsedAt: string;
}

export interface LearningLedgerItem {
  id: string;
  entryId: string;
  action: string;
  beforeJson: string | null;
  afterJson: string | null;
  reason: string;
  createdAt: string;
}

export interface LearningStateResponse {
  entries: LearningEntryItem[];
  ledger: LearningLedgerItem[];
}

export interface AutoDreamResponse {
  mergedCount: number;
  archivedStaleCount: number;
  archivedHarmfulCount: number;
  archivedOverflowCount: number;
  activeRemaining: number;
  ledgerIds: string[];
}

export interface SkillLedgerItem {
  id: string;
  slug: string;
  scope: "project" | "global";
  filePath: string;
  action: "create" | "patch" | "rollback";
  previousContent: string | null;
  nextContent: string;
  nextHash: string;
  createdAt: string;
}

export interface ExtensionToolItem {
  name: string;
  description: string;
  sourcePath: string;
  scope?: string;
}

export interface ExtensionsResponse {
  projectTrusted: boolean;
  tools: ExtensionToolItem[];
  errors: Array<{ path?: string; file?: string; message?: string; error?: string }>;
}

export type {
  AppSettings,
  ApprovalDecisionAction,
  ApprovalRequest,
  ChatWidgetPayload,
  ContextBudgetReport,
  ExecutionMode,
  ProjectConfig,
  ReasoningEffort,
  RuntimeProfile,
  SessionNode,
  SwarmPreset,
  SwarmRunRecord,
  SwarmRunStatus,
  SwarmWorkerRecord,
  SwarmWorkerStatus,
  ThemePreference,
  ThreadTask,
  ThreadTaskStatus,
  Tier1Primitive,
  WidgetCtaAction,
  WorkspaceMode,
};
