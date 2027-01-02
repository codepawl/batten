import type {
  ReasoningEffort,
  RuntimeProfile,
  WorkspaceMode,
} from "@batten/protocol";
import type { GoalLedgerState } from "./ui";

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
  headerKeys?: string[];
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
  mtimeMs?: number;
  isBinary?: boolean;
  isImage?: boolean;
  isMarkdown?: boolean;
  isDirectory?: boolean;
  mimeType?: string;
  line?: number | null;
  lineEnd?: number | null;
  error?: string | null;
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
  telemetry?: import("./usage").ApprovalTelemetrySummary;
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

export type {
  AuditArchitectureReport,
  AuditFindingRecord,
  AuditFindingSource,
  AuditFindingStatus,
  AuditInventory,
  AuditLens,
  AuditPriority,
  AuditPriorityCounts,
  AuditRepoGraph,
  AuditRunCounts,
  AuditRunRecord,
  AuditRunStatus,
  AuditShard,
  AuditShardStatus,
  AuditSnapshot,
  AuditWaveCriticVerdict,
  AuditWaveRecord,
  AuditWaveStatus,
  StaticCheckFinding,
} from "@batten/protocol";
