import type {
  AppSettings,
  ApprovalDecisionAction,
  ApprovalRequest,
  ExecutionMode,
  ReasoningEffort,
  RuntimeProfile,
  SessionNode,
  ThemePreference,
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
}

export interface ProviderTestResponse {
  ok: boolean;
  ready: boolean;
  message: string;
  missingEnvKey: string | null;
  binaryFound: boolean | null;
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
  status: "clean" | "bugs_found" | "skipped" | "error";
  summary: string;
  findings: CriticFinding[];
  model?: string;
  durationMs?: number;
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
  guardAvailable: boolean;
  providersCount: number;
  drivers: string[];
}

export interface McpDriftResponse {
  report: {
    canonicalPath: string;
    canonicalCount: number;
    allInSync: boolean;
    targets: Array<{
      id: string;
      filePath: string;
      inSync: boolean;
      missing: string[];
      extra: string[];
      mismatched: string[];
    }>;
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
}

export interface StreamingTurnState {
  threadId: string;
  branchId: string;
  turnId: string;
  profileId: string;
  model: string;
  startedAtMs: number;
  text: string;
  reasoning: string;
  tools: StreamingToolCall[];
}

export type ActiveView = "new-thread" | "thread" | "settings";

export type SettingsTab =
  | "providers"
  | "mcp"
  | "checks"
  | "approvals"
  | "general"
  | "appearance"
  | "notifications"
  | "shortcuts"
  | "connections"
  | "storage";

export type InspectorTab = "diff" | "checks" | "trace";

export type ConnectionState = "connected" | "reconnecting" | "disconnected";

export interface ContextMenuState {
  kind: "thread" | "project";
  x: number;
  y: number;
  threadId?: string;
  projectKey?: string;
  projectDirectory?: string;
}

export interface ForkModalState {
  threadId: string;
  fromNodeId: string;
  defaultLabel: string;
}

export type {
  AppSettings,
  ApprovalDecisionAction,
  ApprovalRequest,
  ExecutionMode,
  ReasoningEffort,
  RuntimeProfile,
  SessionNode,
  ThemePreference,
  WorkspaceMode,
};
