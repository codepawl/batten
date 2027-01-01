import type {
  AuditFindingSource,
  AuditFindingStatus,
  AuditLens,
  AuditPriority,
  AuditRunStatus,
  AuditShard,
  AuditSnapshot,
  AuditWaveRecord,
  NodeKind,
  ReasoningEffort,
  WorkspaceMode,
} from "@batten/protocol";

export interface GoalRunRecord {
  id: string;
  threadId: string;
  branchId: string;
  goal: string;
  status: string;
  maxRounds: number;
  maxDurationMinutes: number | null;
  maxBudgetUsd: number | null;
  spentUsd: number;
  ledgerJson: string;
  createdAt: string;
  updatedAt: string;
}

export interface PendingWakeupRecord {
  id: string;
  threadId: string;
  branchId: string;
  sourceLabel: string;
  message: string;
  createdAt: string;
}

export interface PersistedBackgroundTaskRecord {
  id: string;
  kind: string;
  label: string;
  command?: string;
  threadId: string;
  branchId: string;
  status: string;
  isDaemon: boolean;
  logPath: string | null;
  watchPattern?: string | null;
  exitCode: number | null;
  error?: string | null;
  createdAt: string;
  startedAt: string | null;
  finishedAt: string | null;
}

export interface ThreadRecord {
  id: string;
  title: string;
  workingDirectory: string;
  workspaceMode: WorkspaceMode;
  activeBranchId: string;
  pinned: boolean;
  archived: boolean;
  lastProfileId: string | null;
  lastModel: string | null;
  lastEffort: ReasoningEffort | null;
  previousProfileId: string | null;
  previousModel: string | null;
  previousEffort: ReasoningEffort | null;
  createdAt: string;
  updatedAt: string;
}

export interface UpdateThreadPatch {
  title?: string;
  pinned?: boolean;
  archived?: boolean;
  workingDirectory?: string;
  lastProfileId?: string | null;
  lastModel?: string | null;
  lastEffort?: ReasoningEffort | null;
}

export interface BranchRecord {
  id: string;
  threadId: string;
  label: string;
  headNodeId: string | null;
  forkFromNodeId: string | null;
  createdAt: string;
}

export interface TurnCheckpointRecord {
  id: string;
  threadId: string;
  branchId: string;
  turnId: string;
  userNodeId: string;
  assistantNodeId: string | null;
  preSnapshotRef: string | null;
  postSnapshotRef: string | null;
  promptText: string;
  state: "active" | "undone";
  createdAt: string;
}

export interface CreateThreadInput {
  id?: string;
  title: string;
  workingDirectory: string;
  workspaceMode?: WorkspaceMode;
  initialBranchId?: string;
  lastProfileId?: string | null;
  lastModel?: string | null;
  lastEffort?: ReasoningEffort | null;
}

export interface AppendNodeInput {
  id?: string;
  threadId: string;
  branchId: string;
  parentId?: string | null;
  kind: NodeKind;
  profileId?: string | null;
  model?: string | null;
  searchText?: string;
  payload: Record<string, unknown>;
}

export interface ForkBranchInput {
  id?: string;
  threadId: string;
  fromNodeId: string;
  label: string;
}

export interface SearchHit {
  nodeId: string;
  threadId: string;
  branchId: string;
  kind: NodeKind;
  createdAt: string;
  snippet: string;
}

export interface ModelUsageSummary {
  model: string;
  turns: number;
  inputTokens: number;
  outputTokens: number;
  cachedTokens: number;
  totalTokens: number;
  estimatedCostUsd: number;
  cacheSavingsUsd: number;
}

export interface ProviderUsageSummary {
  profileId: string;
  turns: number;
  inputTokens: number;
  outputTokens: number;
  cachedTokens: number;
  totalTokens: number;
  estimatedCostUsd: number;
  cacheSavingsUsd: number;
  pricedTurns: number;
  unpricedTurns: number;
  avgDurationMs: number | null;
  lastUsedAt: string | null;
  models: ModelUsageSummary[];
}

export interface RecentUsageEntry {
  nodeId: string;
  threadId: string;
  threadTitle: string;
  profileId: string;
  model: string;
  inputTokens: number;
  outputTokens: number;
  cachedTokens: number;
  totalTokens: number;
  estimatedCostUsd: number | null;
  cacheSavingsUsd: number;
  durationMs: number | null;
  createdAt: string;
}

export interface UsageTimeBucket {
  bucketStartIso: string;
  turns: number;
  inputTokens: number;
  outputTokens: number;
  totalTokens: number;
  avgDurationMs: number | null;
  byProvider: Record<string, { tokens: number; turns: number }>;
  byModel: Record<string, { tokens: number; turns: number }>;
}

export interface TopThreadUsage {
  threadId: string;
  title: string;
  profileId: string;
  turns: number;
  totalTokens: number;
  sharePercent: number;
  estimatedCostUsd: number;
  cacheSavingsUsd: number;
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

export interface UsageSummary {
  totals: {
    turns: number;
    inputTokens: number;
    outputTokens: number;
    cachedTokens: number;
    totalTokens: number;
    threadsCount: number;
    estimatedCostUsd: number;
    cacheSavingsUsd: number;
    pricedTurns: number;
    unpricedTurns: number;
  };
  series: UsageTimeBucket[];
  byProvider: ProviderUsageSummary[];
  recent: RecentUsageEntry[];
  topThreads: TopThreadUsage[];
  toolActivity: ToolActivitySummary;
}

export interface StoredThreadRow {
  id: string;
  title: string;
  working_directory: string;
  workspace_mode: string;
  active_branch_id: string;
  pinned: number;
  archived: number;
  last_profile_id: string | null;
  last_model: string | null;
  last_effort: string | null;
  previous_profile_id: string | null;
  previous_model: string | null;
  previous_effort: string | null;
  created_at: string;
  updated_at: string;
}

export interface StoredBranchRow {
  id: string;
  thread_id: string;
  label: string;
  head_node_id: string | null;
  fork_from_node_id: string | null;
  created_at: string;
}

export interface StoredNodeRow {
  id: string;
  thread_id: string;
  branch_id: string;
  parent_id: string | null;
  kind: string;
  profile_id: string | null;
  model: string | null;
  created_at: string;
  search_text: string;
  payload_codec: string;
  payload_data: Uint8Array;
}

export interface StoredSearchRow {
  node_id: string;
  thread_id: string;
  branch_id: string;
  kind: string;
  created_at: string;
  snippet: string;
}

export interface StoredRecentPromptRow {
  text: string;
  thread_id: string;
  working_directory: string;
  created_at: string;
}

export interface StoredUsageNodeRow {
  id: string;
  thread_id: string;
  thread_title: string | null;
  profile_id: string | null;
  model: string | null;
  created_at: string;
  payload_codec: string;
  payload_data: Uint8Array;
}

export interface StoredToolCallNodeRow {
  created_at: string;
  payload_codec: string;
  payload_data: Uint8Array;
}

export interface StoredProjectConfigRow {
  project_key: string;
  display_name: string | null;
  additional_directories_json: string | null;
  instructions: string;
  read_repo_agents_md: number;
  default_model: string | null;
  default_effort: string | null;
  default_mode: string | null;
  updated_at: string;
}

export interface StoredThreadTaskRow {
  id: string;
  thread_id: string;
  title: string;
  status: string;
  verify_command: string | null;
  last_evidence: string | null;
  created_at: string;
  updated_at: string;
}

export interface StoredTurnCheckpointRow {
  id: string;
  thread_id: string;
  branch_id: string;
  turn_id: string;
  user_node_id: string;
  assistant_node_id: string | null;
  pre_snapshot_ref: string | null;
  post_snapshot_ref: string | null;
  prompt_text: string;
  state: "active" | "undone";
  created_at: string;
}

export interface StoredScheduleRow {
  id: string;
  thread_id: string;
  branch_id: string;
  kind: string;
  cron_expression: string | null;
  duration_seconds: number | null;
  next_fire_at: string | null;
  prompt: string;
  timer_condition: string;
  exact_timing: number;
  is_daemon: number;
  max_iterations: number | null;
  fired_count: number;
  status: string;
  execution_mode: string | null;
  profile_id: string | null;
  model: string | null;
  expires_at: string | null;
  last_run_at: string | null;
  last_outcome: string | null;
  last_error: string | null;
  created_at: string;
  updated_at: string;
}

export interface StoredGoalRunRow {
  id: string;
  thread_id: string;
  branch_id: string;
  goal: string;
  status: string;
  max_rounds: number;
  max_duration_minutes: number | null;
  max_budget_usd: number | null;
  spent_usd: number;
  ledger_json: string;
  created_at: string;
  updated_at: string;
}

export interface StoredPendingWakeupRow {
  id: string;
  thread_id: string;
  branch_id: string;
  source_label: string;
  message: string;
  created_at: string;
}

export interface StoredBackgroundTaskRow {
  id: string;
  kind: string;
  label: string;
  command: string | null;
  thread_id: string;
  branch_id: string;
  status: string;
  is_daemon: number;
  log_path: string | null;
  watch_pattern: string | null;
  exit_code: number | null;
  error: string | null;
  created_at: string;
  started_at: string | null;
  finished_at: string | null;
}

export interface CreateAuditRunInput {
  id?: string;
  threadId?: string | null;
  workingDirectory: string;
  status?: AuditRunStatus;
  lenses: AuditLens[];
  driverProfileId: string;
  model: string;
  snapshot?: AuditSnapshot | null;
  postSnapshot?: AuditSnapshot | null;
  shards?: AuditShard[];
  waves?: AuditWaveRecord[];
  rejectedFindingsCount?: number;
  totalCostUsd?: number;
  error?: string | null;
  createdAt?: string;
  updatedAt?: string;
  completedAt?: string | null;
}

export interface UpdateAuditRunPatch {
  threadId?: string | null;
  status?: AuditRunStatus;
  lenses?: AuditLens[];
  driverProfileId?: string;
  model?: string;
  snapshot?: AuditSnapshot | null;
  postSnapshot?: AuditSnapshot | null;
  shards?: AuditShard[];
  waves?: AuditWaveRecord[];
  rejectedFindingsCount?: number;
  totalCostUsd?: number;
  error?: string | null;
  completedAt?: string | null;
}

export interface ListAuditRunsFilter {
  threadId?: string;
  workingDirectory?: string;
  scope?: "exact" | "project";
  status?: AuditRunStatus;
  limit?: number;
}

export interface UpsertAuditFindingInput {
  id?: string;
  runId: string;
  threadId?: string | null;
  source: AuditFindingSource;
  lens: AuditLens;
  priority: AuditPriority;
  status?: AuditFindingStatus;
  selected?: boolean;
  rootCauseKey: string;
  title: string;
  description: string;
  file: string;
  line: number;
  lineEnd?: number | null;
  snippet?: string;
  ownedPaths?: string[];
  evidenceVerified?: boolean;
  mergedCount?: number;
  lenses?: AuditLens[];
  reportedBy?: string[];
  swarmId?: string | null;
  waveIndex?: number | null;
  reopenedReason?: string | null;
  createdAt?: string;
  updatedAt?: string;
}

export interface ListAuditFindingsFilter {
  status?: AuditFindingStatus | AuditFindingStatus[];
  priority?: AuditPriority | AuditPriority[];
  lens?: AuditLens | AuditLens[];
  selected?: boolean;
}

export interface UpdateAuditFindingPatch {
  selected?: boolean;
  status?: AuditFindingStatus;
  priority?: AuditPriority;
  swarmId?: string | null;
  waveIndex?: number | null;
  reopenedReason?: string | null;
  description?: string;
  ownedPaths?: string[];
}

export interface TransitionAuditFindingsInput {
  status: AuditFindingStatus;
  selected?: boolean;
  swarmId?: string | null;
  waveIndex?: number | null;
  reopenedReason?: string | null;
}

export interface ReconcileInterruptedAuditsResult {
  runs: number;
  findings: number;
}

export interface StoredAuditRunRow {
  id: string;
  thread_id: string | null;
  working_directory: string;
  status: string;
  lenses_json: string;
  driver_profile_id: string;
  model: string;
  snapshot_json: string | null;
  post_snapshot_json: string | null;
  shards_json: string;
  waves_json: string;
  rejected_findings_count: number;
  total_cost_usd: number;
  error: string | null;
  created_at: string;
  updated_at: string;
  completed_at: string | null;
}

export interface StoredAuditFindingRow {
  id: string;
  run_id: string;
  thread_id: string | null;
  source: string;
  lens: string;
  priority: string;
  status: string;
  selected: number;
  root_cause_key: string;
  title: string;
  description: string;
  file: string;
  line: number;
  line_end: number | null;
  snippet: string;
  owned_paths_json: string;
  evidence_verified: number;
  merged_count: number;
  lenses_json: string;
  reported_by_json: string;
  swarm_id: string | null;
  wave_index: number | null;
  reopened_reason: string | null;
  created_at: string;
  updated_at: string;
}

export interface StoredAuditRunCountsRow {
  run_id: string;
  total: number;
  open_count: number;
  skipped_count: number;
  fixing_count: number;
  verified_count: number;
  reopened_count: number;
  wont_fix_count: number;
  p0_count: number;
  p1_count: number;
  p2_count: number;
  p3_count: number;
}
