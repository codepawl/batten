import type {
  AuditFindingRecord,
  AuditFindingSource,
  AuditFindingStatus,
  AuditLens,
  AuditPriority,
  AuditRunCounts,
  AuditRunRecord,
  AuditRunStatus,
  AuditShard,
  AuditSnapshot,
  AuditWaveRecord,
  ExecutionMode,
  NodeKind,
  ProjectConfig,
  ReasoningEffort,
  SessionNode,
  ThreadTask,
  ThreadTaskStatus,
  WorkspaceMode,
} from "@batten/protocol";
import type { ScheduleRecord, ScheduleStatus } from "../scheduler";
import type {
  BranchRecord,
  GoalRunRecord,
  PendingWakeupRecord,
  PersistedBackgroundTaskRecord,
  StoredAuditFindingRow,
  StoredAuditRunCountsRow,
  StoredAuditRunRow,
  StoredBackgroundTaskRow,
  StoredBranchRow,
  StoredGoalRunRow,
  StoredNodeRow,
  StoredPendingWakeupRow,
  StoredProjectConfigRow,
  StoredScheduleRow,
  StoredThreadRow,
  StoredThreadTaskRow,
  StoredTurnCheckpointRow,
  ThreadRecord,
  TurnCheckpointRecord,
} from "./types";

const ZSTD_THRESHOLD_BYTES = 4096;
const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder();

export function encodePayload(payload: Record<string, unknown>): {
  codec: "json" | "zstd";
  bytes: Uint8Array;
} {
  const serialized = JSON.stringify(payload);
  const rawBytes = textEncoder.encode(serialized);
  if (rawBytes.byteLength > ZSTD_THRESHOLD_BYTES) {
    return {
      codec: "zstd",
      bytes: Bun.zstdCompressSync(rawBytes),
    };
  }
  return {
    codec: "json",
    bytes: rawBytes,
  };
}

export function decodePayload(codec: string, data: Uint8Array): Record<string, unknown> {
  const rawBytes = codec === "zstd" ? Bun.zstdDecompressSync(data) : data;
  return JSON.parse(textDecoder.decode(rawBytes)) as Record<string, unknown>;
}

export function deriveSearchText(
  explicitText: string | undefined,
  payload: Record<string, unknown>,
): string {
  if (explicitText !== undefined) {
    return explicitText;
  }
  const candidates = ["text", "delta", "command", "goal", "summary", "reason", "status"];
  for (const fieldName of candidates) {
    const fieldValue = payload[fieldName];
    if (typeof fieldValue === "string" && fieldValue.length > 0) {
      return fieldValue;
    }
  }
  return "";
}

export function escapeFtsQuery(rawQuery: string): string {
  const tokens = rawQuery
    .trim()
    .split(/\s+/)
    .filter((token) => token.length > 0)
    .map((token) => `"${token.replaceAll('"', '""')}"`);
  return tokens.join(" ");
}

export function parseStringArrayJson(raw: string | null): string[] {
  if (!raw) {
    return [];
  }
  try {
    const parsed = JSON.parse(raw);
    if (Array.isArray(parsed)) {
      return parsed.filter(
        (item): item is string => typeof item === "string" && item.trim().length > 0,
      );
    }
  } catch {
    return [];
  }
  return [];
}

export function mapThreadRow(row: StoredThreadRow): ThreadRecord {
  return {
    id: row.id,
    title: row.title,
    workingDirectory: row.working_directory,
    workspaceMode: row.workspace_mode as WorkspaceMode,
    activeBranchId: row.active_branch_id,
    pinned: Boolean(row.pinned),
    archived: Boolean(row.archived),
    lastProfileId: row.last_profile_id ?? null,
    lastModel: row.last_model ?? null,
    lastEffort: (row.last_effort as ReasoningEffort | null) ?? null,
    previousProfileId: row.previous_profile_id ?? null,
    previousModel: row.previous_model ?? null,
    previousEffort: (row.previous_effort as ReasoningEffort | null) ?? null,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export function mapBranchRow(row: StoredBranchRow): BranchRecord {
  return {
    id: row.id,
    threadId: row.thread_id,
    label: row.label,
    headNodeId: row.head_node_id,
    forkFromNodeId: row.fork_from_node_id,
    createdAt: row.created_at,
  };
}

export function mapNodeRow(row: StoredNodeRow): SessionNode {
  return {
    id: row.id,
    threadId: row.thread_id,
    branchId: row.branch_id,
    parentId: row.parent_id,
    kind: row.kind as NodeKind,
    profileId: row.profile_id,
    model: row.model,
    createdAt: row.created_at,
    searchText: row.search_text,
    payload: decodePayload(row.payload_codec, row.payload_data),
  };
}

export function mapProjectConfigRow(row: StoredProjectConfigRow): ProjectConfig {
  return {
    projectKey: row.project_key,
    displayName: row.display_name?.trim() || null,
    additionalDirectories: parseStringArrayJson(row.additional_directories_json),
    instructions: row.instructions,
    readRepoAgentsMd: Boolean(row.read_repo_agents_md),
    defaultModel: row.default_model,
    defaultEffort: (row.default_effort as ReasoningEffort | null) ?? null,
    defaultMode: (row.default_mode as ExecutionMode | null) ?? null,
    updatedAt: row.updated_at,
  };
}

export function mapThreadTaskRow(row: StoredThreadTaskRow): ThreadTask {
  return {
    id: row.id,
    threadId: row.thread_id,
    title: row.title,
    status: row.status as ThreadTaskStatus,
    verifyCommand: row.verify_command,
    lastEvidence: row.last_evidence,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export function mapTurnCheckpointRow(row: StoredTurnCheckpointRow): TurnCheckpointRecord {
  return {
    id: row.id,
    threadId: row.thread_id,
    branchId: row.branch_id,
    turnId: row.turn_id,
    userNodeId: row.user_node_id,
    assistantNodeId: row.assistant_node_id,
    preSnapshotRef: row.pre_snapshot_ref,
    postSnapshotRef: row.post_snapshot_ref,
    promptText: row.prompt_text,
    state: row.state,
    createdAt: row.created_at,
  };
}

export function mapScheduleRow(row: StoredScheduleRow): ScheduleRecord {
  return {
    id: row.id,
    threadId: row.thread_id,
    branchId: row.branch_id,
    kind: row.kind === "cron" ? "cron" : "timer",
    cronExpression: row.cron_expression,
    durationSeconds: row.duration_seconds,
    nextFireAt: row.next_fire_at,
    prompt: row.prompt,
    timerCondition: row.timer_condition,
    exactTiming: row.exact_timing === 1,
    isDaemon: row.is_daemon === 1,
    maxIterations: row.max_iterations,
    firedCount: row.fired_count,
    status: row.status as ScheduleStatus,
    executionMode: row.execution_mode === "isolated" ? "isolated" : "in_thread",
    profileId: row.profile_id ?? null,
    model: row.model ?? null,
    expiresAt: row.expires_at ?? null,
    lastRunAt: row.last_run_at ?? null,
    lastOutcome:
      row.last_outcome === "ok" || row.last_outcome === "silent" || row.last_outcome === "error"
        ? row.last_outcome
        : null,
    lastError: row.last_error ?? null,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export function mapGoalRunRow(row: StoredGoalRunRow): GoalRunRecord {
  return {
    id: row.id,
    threadId: row.thread_id,
    branchId: row.branch_id,
    goal: row.goal,
    status: row.status,
    maxRounds: row.max_rounds,
    maxDurationMinutes: row.max_duration_minutes,
    maxBudgetUsd: row.max_budget_usd,
    spentUsd: row.spent_usd,
    ledgerJson: row.ledger_json,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export function mapPendingWakeupRow(row: StoredPendingWakeupRow): PendingWakeupRecord {
  return {
    id: row.id,
    threadId: row.thread_id,
    branchId: row.branch_id,
    sourceLabel: row.source_label,
    message: row.message,
    createdAt: row.created_at,
  };
}

export function mapBackgroundTaskRow(
  row: StoredBackgroundTaskRow,
): PersistedBackgroundTaskRecord {
  return {
    id: row.id,
    kind: row.kind,
    label: row.label,
    command: row.command ?? undefined,
    threadId: row.thread_id,
    branchId: row.branch_id,
    status: row.status,
    isDaemon: row.is_daemon === 1,
    logPath: row.log_path,
    watchPattern: row.watch_pattern,
    exitCode: row.exit_code,
    error: row.error,
    createdAt: row.created_at,
    startedAt: row.started_at,
    finishedAt: row.finished_at,
  };
}

function parseJsonValue<T>(raw: string | null, fallback: T): T {
  if (!raw) {
    return fallback;
  }
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

export function createEmptyAuditRunCounts(): AuditRunCounts {
  return {
    total: 0,
    open: 0,
    skipped: 0,
    fixing: 0,
    verified: 0,
    reopened: 0,
    wontFix: 0,
    byPriority: {
      P0: 0,
      P1: 0,
      P2: 0,
      P3: 0,
    },
  };
}

export function mapAuditRunCountsRow(row: StoredAuditRunCountsRow): AuditRunCounts {
  return {
    total: Number(row.total ?? 0),
    open: Number(row.open_count ?? 0),
    skipped: Number(row.skipped_count ?? 0),
    fixing: Number(row.fixing_count ?? 0),
    verified: Number(row.verified_count ?? 0),
    reopened: Number(row.reopened_count ?? 0),
    wontFix: Number(row.wont_fix_count ?? 0),
    byPriority: {
      P0: Number(row.p0_count ?? 0),
      P1: Number(row.p1_count ?? 0),
      P2: Number(row.p2_count ?? 0),
      P3: Number(row.p3_count ?? 0),
    },
  };
}

export function mapAuditRunRow(
  row: StoredAuditRunRow,
  counts?: AuditRunCounts,
): AuditRunRecord {
  return {
    id: row.id,
    threadId: row.thread_id ?? null,
    workingDirectory: row.working_directory,
    status: row.status as AuditRunStatus,
    lenses: parseJsonValue<AuditLens[]>(row.lenses_json, []),
    driverProfileId: row.driver_profile_id,
    model: row.model,
    snapshot: parseJsonValue<AuditSnapshot | null>(row.snapshot_json, null),
    postSnapshot: parseJsonValue<AuditSnapshot | null>(row.post_snapshot_json, null),
    shards: parseJsonValue<AuditShard[]>(row.shards_json, []),
    waves: parseJsonValue<AuditWaveRecord[]>(row.waves_json, []),
    counts: counts ?? createEmptyAuditRunCounts(),
    rejectedFindingsCount: Number(row.rejected_findings_count ?? 0),
    totalCostUsd: Number(row.total_cost_usd ?? 0),
    error: row.error ?? null,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    completedAt: row.completed_at ?? null,
  };
}

export function mapAuditFindingRow(row: StoredAuditFindingRow): AuditFindingRecord {
  return {
    id: row.id,
    runId: row.run_id,
    threadId: row.thread_id ?? null,
    source: row.source as AuditFindingSource,
    lens: row.lens as AuditLens,
    priority: row.priority as AuditPriority,
    status: row.status as AuditFindingStatus,
    selected: row.selected === 1,
    rootCauseKey: row.root_cause_key,
    title: row.title,
    description: row.description,
    file: row.file,
    line: Number(row.line),
    lineEnd: row.line_end !== null && row.line_end !== undefined ? Number(row.line_end) : null,
    snippet: row.snippet ?? "",
    ownedPaths: parseStringArrayJson(row.owned_paths_json),
    evidenceVerified: row.evidence_verified === 1,
    mergedCount: Number(row.merged_count ?? 1),
    lenses: parseJsonValue<AuditLens[]>(row.lenses_json, []),
    reportedBy: parseStringArrayJson(row.reported_by_json),
    swarmId: row.swarm_id ?? null,
    waveIndex: row.wave_index !== null && row.wave_index !== undefined ? Number(row.wave_index) : null,
    reopenedReason: row.reopened_reason ?? null,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}
