import { Database } from "bun:sqlite";
import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, statSync } from "node:fs";
import { dirname } from "node:path";
import type {
  ExecutionMode,
  NodeKind,
  ProjectConfig,
  ReasoningEffort,
  SessionNode,
  ThreadTask,
  ThreadTaskStatus,
  WorkspaceMode,
} from "@batten/protocol";
import { estimateTokenCostUsd } from "./model-pricing";
import type { ScheduleRecord, ScheduleStatus } from "./scheduler";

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

const ZSTD_THRESHOLD_BYTES = 4096;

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

interface StoredThreadRow {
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

interface StoredBranchRow {
  id: string;
  thread_id: string;
  label: string;
  head_node_id: string | null;
  fork_from_node_id: string | null;
  created_at: string;
}

interface StoredNodeRow {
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

interface StoredSearchRow {
  node_id: string;
  thread_id: string;
  branch_id: string;
  kind: string;
  created_at: string;
  snippet: string;
}

const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder();

function encodePayload(payload: Record<string, unknown>): {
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

function decodePayload(codec: string, data: Uint8Array): Record<string, unknown> {
  const rawBytes = codec === "zstd" ? Bun.zstdDecompressSync(data) : data;
  return JSON.parse(textDecoder.decode(rawBytes)) as Record<string, unknown>;
}

function deriveSearchText(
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

function mapThreadRow(row: StoredThreadRow): ThreadRecord {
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

function mapBranchRow(row: StoredBranchRow): BranchRecord {
  return {
    id: row.id,
    threadId: row.thread_id,
    label: row.label,
    headNodeId: row.head_node_id,
    forkFromNodeId: row.fork_from_node_id,
    createdAt: row.created_at,
  };
}

function mapNodeRow(row: StoredNodeRow): SessionNode {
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

function escapeFtsQuery(rawQuery: string): string {
  const tokens = rawQuery
    .trim()
    .split(/\s+/)
    .filter((token) => token.length > 0)
    .map((token) => `"${token.replaceAll('"', '""')}"`);
  return tokens.join(" ");
}

export class SqliteSessionStore {
  private readonly database: Database;
  private readonly databasePath: string;

  constructor(databasePath: string) {
    this.databasePath = databasePath;
    if (databasePath !== ":memory:") {
      mkdirSync(dirname(databasePath), { recursive: true });
    }
    this.database = new Database(databasePath, { create: true });
    this.configurePragmas();
    this.initializeSchema();
  }

  private configurePragmas(): void {
    this.database.exec("PRAGMA journal_mode = WAL;");
    this.database.exec("PRAGMA synchronous = NORMAL;");
    this.database.exec("PRAGMA temp_store = MEMORY;");
    this.database.exec("PRAGMA cache_size = -8000;");
    this.database.exec("PRAGMA mmap_size = 67108864;");
    this.database.exec("PRAGMA busy_timeout = 5000;");
    this.database.exec("PRAGMA foreign_keys = ON;");
  }

  private initializeSchema(): void {
    this.database.exec(`
      CREATE TABLE IF NOT EXISTS threads (
        id TEXT PRIMARY KEY,
        title TEXT NOT NULL,
        working_directory TEXT NOT NULL,
        workspace_mode TEXT NOT NULL,
        active_branch_id TEXT NOT NULL,
        pinned INTEGER NOT NULL DEFAULT 0,
        archived INTEGER NOT NULL DEFAULT 0,
        last_profile_id TEXT,
        last_model TEXT,
        last_effort TEXT,
        previous_profile_id TEXT,
        previous_model TEXT,
        previous_effort TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS branches (
        id TEXT PRIMARY KEY,
        thread_id TEXT NOT NULL REFERENCES threads(id) ON DELETE CASCADE,
        label TEXT NOT NULL,
        head_node_id TEXT,
        fork_from_node_id TEXT,
        created_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS nodes (
        id TEXT PRIMARY KEY,
        thread_id TEXT NOT NULL REFERENCES threads(id) ON DELETE CASCADE,
        branch_id TEXT NOT NULL REFERENCES branches(id) ON DELETE CASCADE,
        parent_id TEXT REFERENCES nodes(id) ON DELETE SET NULL,
        kind TEXT NOT NULL,
        profile_id TEXT,
        model TEXT,
        created_at TEXT NOT NULL,
        search_text TEXT NOT NULL,
        payload_codec TEXT NOT NULL,
        payload_data BLOB NOT NULL
      );

      CREATE INDEX IF NOT EXISTS index_nodes_thread_branch
        ON nodes(thread_id, branch_id, created_at);

      CREATE INDEX IF NOT EXISTS index_nodes_parent
        ON nodes(parent_id);

      CREATE INDEX IF NOT EXISTS index_nodes_kind_created
        ON nodes(kind, created_at);

      CREATE INDEX IF NOT EXISTS index_threads_workdir
        ON threads(working_directory);

      CREATE VIRTUAL TABLE IF NOT EXISTS nodes_fts USING fts5(
        node_id UNINDEXED,
        thread_id UNINDEXED,
        branch_id UNINDEXED,
        search_text
      );

      CREATE TABLE IF NOT EXISTS project_configs (
        project_key TEXT PRIMARY KEY,
        display_name TEXT,
        additional_directories_json TEXT NOT NULL DEFAULT '[]',
        instructions TEXT NOT NULL DEFAULT '',
        read_repo_agents_md INTEGER NOT NULL DEFAULT 0,
        default_model TEXT,
        default_effort TEXT,
        default_mode TEXT,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS thread_tasks (
        id TEXT PRIMARY KEY,
        thread_id TEXT NOT NULL REFERENCES threads(id) ON DELETE CASCADE,
        title TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'pending',
        verify_command TEXT,
        last_evidence TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE INDEX IF NOT EXISTS index_thread_tasks_thread
        ON thread_tasks(thread_id, created_at);

      CREATE TABLE IF NOT EXISTS turn_checkpoints (
        id TEXT PRIMARY KEY,
        thread_id TEXT NOT NULL REFERENCES threads(id) ON DELETE CASCADE,
        branch_id TEXT NOT NULL REFERENCES branches(id) ON DELETE CASCADE,
        turn_id TEXT NOT NULL,
        user_node_id TEXT NOT NULL,
        assistant_node_id TEXT,
        pre_snapshot_ref TEXT,
        post_snapshot_ref TEXT,
        prompt_text TEXT NOT NULL,
        state TEXT NOT NULL DEFAULT 'active',
        created_at TEXT NOT NULL
      );

      CREATE INDEX IF NOT EXISTS index_turn_checkpoints_thread_branch
        ON turn_checkpoints(thread_id, branch_id, created_at);

      CREATE TABLE IF NOT EXISTS learning_entries (
        id TEXT PRIMARY KEY,
        project_key TEXT NOT NULL,
        kind TEXT NOT NULL,
        failure_signature TEXT NOT NULL DEFAULT '',
        title TEXT NOT NULL,
        content TEXT NOT NULL,
        provenance TEXT NOT NULL,
        helpful_count INTEGER NOT NULL DEFAULT 0,
        harmful_count INTEGER NOT NULL DEFAULT 0,
        session_ids_json TEXT NOT NULL DEFAULT '[]',
        status TEXT NOT NULL DEFAULT 'candidate',
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        last_used_at TEXT NOT NULL
      );

      CREATE INDEX IF NOT EXISTS index_learning_project_status
        ON learning_entries(project_key, status, last_used_at);

      CREATE INDEX IF NOT EXISTS index_learning_signature
        ON learning_entries(project_key, failure_signature);

      CREATE VIRTUAL TABLE IF NOT EXISTS learning_entries_fts USING fts5(
        entry_id UNINDEXED,
        project_key UNINDEXED,
        title,
        content,
        failure_signature
      );

      CREATE TABLE IF NOT EXISTS learning_ledger (
        id TEXT PRIMARY KEY,
        entry_id TEXT NOT NULL,
        action TEXT NOT NULL,
        before_json TEXT,
        after_json TEXT,
        reason TEXT NOT NULL DEFAULT '',
        created_at TEXT NOT NULL
      );

      CREATE INDEX IF NOT EXISTS index_learning_ledger_entry
        ON learning_ledger(entry_id, created_at);

      CREATE TABLE IF NOT EXISTS schedules (
        id TEXT PRIMARY KEY,
        thread_id TEXT NOT NULL,
        branch_id TEXT NOT NULL,
        kind TEXT NOT NULL,
        cron_expression TEXT,
        duration_seconds REAL,
        next_fire_at TEXT,
        prompt TEXT NOT NULL,
        timer_condition TEXT NOT NULL DEFAULT 'never',
        exact_timing INTEGER NOT NULL DEFAULT 0,
        is_daemon INTEGER NOT NULL DEFAULT 0,
        max_iterations INTEGER,
        fired_count INTEGER NOT NULL DEFAULT 0,
        status TEXT NOT NULL DEFAULT 'active',
        execution_mode TEXT NOT NULL DEFAULT 'in_thread',
        profile_id TEXT,
        model TEXT,
        expires_at TEXT,
        last_run_at TEXT,
        last_outcome TEXT,
        last_error TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE INDEX IF NOT EXISTS index_schedules_status
        ON schedules(status, next_fire_at);

      CREATE TABLE IF NOT EXISTS goal_runs (
        id TEXT PRIMARY KEY,
        thread_id TEXT NOT NULL,
        branch_id TEXT NOT NULL,
        goal TEXT NOT NULL,
        status TEXT NOT NULL,
        max_rounds INTEGER NOT NULL,
        max_duration_minutes REAL,
        max_budget_usd REAL,
        spent_usd REAL NOT NULL DEFAULT 0,
        ledger_json TEXT NOT NULL,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE INDEX IF NOT EXISTS index_goal_runs_thread
        ON goal_runs(thread_id, updated_at);

      CREATE TABLE IF NOT EXISTS pending_wakeups (
        id TEXT PRIMARY KEY,
        thread_id TEXT NOT NULL,
        branch_id TEXT NOT NULL,
        source_label TEXT NOT NULL,
        message TEXT NOT NULL,
        created_at TEXT NOT NULL
      );

      CREATE INDEX IF NOT EXISTS index_pending_wakeups_scope
        ON pending_wakeups(thread_id, branch_id, created_at);

      CREATE TABLE IF NOT EXISTS background_tasks (
        id TEXT PRIMARY KEY,
        kind TEXT NOT NULL,
        label TEXT NOT NULL,
        command TEXT,
        thread_id TEXT NOT NULL,
        branch_id TEXT NOT NULL,
        status TEXT NOT NULL,
        is_daemon INTEGER NOT NULL DEFAULT 0,
        log_path TEXT,
        watch_pattern TEXT,
        exit_code INTEGER,
        error TEXT,
        created_at TEXT NOT NULL,
        started_at TEXT,
        finished_at TEXT
      );

      CREATE INDEX IF NOT EXISTS index_background_tasks_scope
        ON background_tasks(thread_id, status, created_at);
    `);

    const scheduleColumns = this.database
      .query("PRAGMA table_info(schedules)")
      .all() as Array<{ name: string }>;
    const existingScheduleColumns = new Set(scheduleColumns.map((column) => column.name));
    const scheduleMigrations: Array<[string, string]> = [
      ["execution_mode", "TEXT NOT NULL DEFAULT 'in_thread'"],
      ["profile_id", "TEXT"],
      ["model", "TEXT"],
      ["expires_at", "TEXT"],
      ["last_run_at", "TEXT"],
      ["last_outcome", "TEXT"],
      ["last_error", "TEXT"],
    ];
    for (const [columnName, columnDef] of scheduleMigrations) {
      if (!existingScheduleColumns.has(columnName)) {
        this.database.exec(`ALTER TABLE schedules ADD COLUMN ${columnName} ${columnDef};`);
      }
    }

    const threadColumns = this.database
      .query("PRAGMA table_info(threads)")
      .all() as Array<{ name: string }>;
    const existingColumns = new Set(threadColumns.map((column) => column.name));
    if (!existingColumns.has("pinned")) {
      this.database.exec("ALTER TABLE threads ADD COLUMN pinned INTEGER NOT NULL DEFAULT 0;");
    }
    if (!existingColumns.has("archived")) {
      this.database.exec("ALTER TABLE threads ADD COLUMN archived INTEGER NOT NULL DEFAULT 0;");
    }
    const modelColumns = [
      "last_profile_id",
      "last_model",
      "last_effort",
      "previous_profile_id",
      "previous_model",
      "previous_effort",
    ];
    for (const columnName of modelColumns) {
      if (!existingColumns.has(columnName)) {
        this.database.exec(`ALTER TABLE threads ADD COLUMN ${columnName} TEXT;`);
      }
    }

    const nodeColumns = this.database
      .query("PRAGMA table_info(nodes)")
      .all() as Array<{ name: string }>;
    const existingNodeColumns = new Set(nodeColumns.map((column) => column.name));
    if (!existingNodeColumns.has("undone_by_checkpoint_id")) {
      this.database.exec("ALTER TABLE nodes ADD COLUMN undone_by_checkpoint_id TEXT;");
    }

    const projectConfigColumns = this.database
      .query("PRAGMA table_info(project_configs)")
      .all() as Array<{ name: string }>;
    const existingProjectConfigColumns = new Set(projectConfigColumns.map((column) => column.name));
    if (!existingProjectConfigColumns.has("display_name")) {
      this.database.exec("ALTER TABLE project_configs ADD COLUMN display_name TEXT;");
    }
    if (!existingProjectConfigColumns.has("additional_directories_json")) {
      this.database.exec(
        "ALTER TABLE project_configs ADD COLUMN additional_directories_json TEXT NOT NULL DEFAULT '[]';",
      );
    }
  }

  getPragmaValue(pragmaName: string): unknown {
    const allowed = new Set([
      "journal_mode",
      "synchronous",
      "temp_store",
      "cache_size",
      "mmap_size",
      "busy_timeout",
      "foreign_keys",
    ]);
    if (!allowed.has(pragmaName)) {
      throw new Error(`Unsupported pragma lookup: ${pragmaName}`);
    }
    const row = this.database.query(`PRAGMA ${pragmaName};`).get() as Record<
      string,
      unknown
    > | null;
    if (!row) {
      return null;
    }
    return row[pragmaName] ?? Object.values(row)[0] ?? null;
  }

  getNodePayloadCodec(nodeId: string): string | null {
    const row = this.database
      .query("SELECT payload_codec FROM nodes WHERE id = ?")
      .get(nodeId) as { payload_codec: string } | null;
    return row ? row.payload_codec : null;
  }

  createThread(input: CreateThreadInput): ThreadRecord {
    const threadId = input.id ?? `thread-${randomUUID()}`;
    const branchId = input.initialBranchId ?? `branch-${randomUUID()}`;
    const workspaceMode: WorkspaceMode = input.workspaceMode ?? "direct";
    const now = new Date().toISOString();

    const lastProfileId = input.lastProfileId ?? null;
    const lastModel = input.lastModel ?? null;
    const lastEffort = input.lastEffort ?? null;

    const transaction = this.database.transaction(() => {
      this.database
        .query(
          `INSERT INTO threads (id, title, working_directory, workspace_mode, active_branch_id, last_profile_id, last_model, last_effort, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          threadId,
          input.title,
          input.workingDirectory,
          workspaceMode,
          branchId,
          lastProfileId,
          lastModel,
          lastEffort,
          now,
          now,
        );

      this.database
        .query(
          `INSERT INTO branches (id, thread_id, label, head_node_id, fork_from_node_id, created_at)
           VALUES (?, ?, ?, NULL, NULL, ?)`,
        )
        .run(branchId, threadId, "main", now);
    });

    transaction();

    return {
      id: threadId,
      title: input.title,
      workingDirectory: input.workingDirectory,
      workspaceMode,
      activeBranchId: branchId,
      pinned: false,
      archived: false,
      lastProfileId,
      lastModel,
      lastEffort,
      previousProfileId: null,
      previousModel: null,
      previousEffort: null,
      createdAt: now,
      updatedAt: now,
    };
  }

  listThreads(): ThreadRecord[] {
    const rows = this.database
      .query("SELECT * FROM threads ORDER BY pinned DESC, updated_at DESC")
      .all() as StoredThreadRow[];
    return rows.map(mapThreadRow);
  }

  getThread(threadId: string): ThreadRecord | null {
    const row = this.database
      .query("SELECT * FROM threads WHERE id = ?")
      .get(threadId) as StoredThreadRow | null;
    return row ? mapThreadRow(row) : null;
  }

  listBranches(threadId: string): BranchRecord[] {
    const rows = this.database
      .query("SELECT * FROM branches WHERE thread_id = ? ORDER BY created_at ASC")
      .all(threadId) as StoredBranchRow[];
    return rows.map(mapBranchRow);
  }

  private resolveRotatedModelFields(
    existing: ThreadRecord,
    selection: {
      profileId?: string | null;
      model?: string | null;
      effort?: ReasoningEffort | null;
    },
  ): {
    lastProfileId: string | null;
    lastModel: string | null;
    lastEffort: ReasoningEffort | null;
    previousProfileId: string | null;
    previousModel: string | null;
    previousEffort: ReasoningEffort | null;
  } {
    const nextProfileId =
      selection.profileId !== undefined ? selection.profileId : existing.lastProfileId;
    const nextModel = selection.model !== undefined ? selection.model : existing.lastModel;
    const nextEffort = selection.effort !== undefined ? selection.effort : existing.lastEffort;

    const hasExisting = Boolean(existing.lastProfileId && existing.lastProfileId.length > 0);
    const pairChanged =
      nextProfileId !== existing.lastProfileId || nextModel !== existing.lastModel;

    if (hasExisting && pairChanged) {
      return {
        lastProfileId: nextProfileId,
        lastModel: nextModel,
        lastEffort: nextEffort,
        previousProfileId: existing.lastProfileId,
        previousModel: existing.lastModel,
        previousEffort: existing.lastEffort,
      };
    }

    return {
      lastProfileId: nextProfileId,
      lastModel: nextModel,
      lastEffort: nextEffort,
      previousProfileId: existing.previousProfileId,
      previousModel: existing.previousModel,
      previousEffort: existing.previousEffort,
    };
  }

  recordThreadModelSelection(
    threadId: string,
    selection: {
      profileId: string | null;
      model?: string | null;
      effort?: ReasoningEffort | null;
    },
  ): ThreadRecord | null {
    const existing = this.getThread(threadId);
    if (!existing) {
      return null;
    }
    const nextModels = this.resolveRotatedModelFields(existing, selection);
    this.database
      .query(
        `UPDATE threads
         SET last_profile_id = ?, last_model = ?, last_effort = ?,
             previous_profile_id = ?, previous_model = ?, previous_effort = ?
         WHERE id = ?`,
      )
      .run(
        nextModels.lastProfileId,
        nextModels.lastModel,
        nextModels.lastEffort,
        nextModels.previousProfileId,
        nextModels.previousModel,
        nextModels.previousEffort,
        threadId,
      );
    return {
      ...existing,
      ...nextModels,
    };
  }

  updateThreadMetadata(threadId: string, patch: UpdateThreadPatch): ThreadRecord | null {
    const existing = this.getThread(threadId);
    if (!existing) {
      return null;
    }
    const nextTitle = patch.title ?? existing.title;
    const nextPinned = patch.pinned ?? existing.pinned;
    const nextArchived = patch.archived ?? existing.archived;
    const nextWorkingDirectory = patch.workingDirectory ?? existing.workingDirectory;
    const hasNonModelPatch =
      patch.title !== undefined ||
      patch.pinned !== undefined ||
      patch.archived !== undefined ||
      patch.workingDirectory !== undefined;
    const hasModelPatch =
      patch.lastProfileId !== undefined ||
      patch.lastModel !== undefined ||
      patch.lastEffort !== undefined;
    const nextModels = hasModelPatch
      ? this.resolveRotatedModelFields(existing, {
          profileId: patch.lastProfileId,
          model: patch.lastModel,
          effort: patch.lastEffort,
        })
      : {
          lastProfileId: existing.lastProfileId,
          lastModel: existing.lastModel,
          lastEffort: existing.lastEffort,
          previousProfileId: existing.previousProfileId,
          previousModel: existing.previousModel,
          previousEffort: existing.previousEffort,
        };
    const nextUpdatedAt = hasNonModelPatch ? new Date().toISOString() : existing.updatedAt;
    this.database
      .query(
        `UPDATE threads
         SET title = ?, pinned = ?, archived = ?, working_directory = ?,
             last_profile_id = ?, last_model = ?, last_effort = ?,
             previous_profile_id = ?, previous_model = ?, previous_effort = ?,
             updated_at = ?
         WHERE id = ?`,
      )
      .run(
        nextTitle,
        nextPinned ? 1 : 0,
        nextArchived ? 1 : 0,
        nextWorkingDirectory,
        nextModels.lastProfileId,
        nextModels.lastModel,
        nextModels.lastEffort,
        nextModels.previousProfileId,
        nextModels.previousModel,
        nextModels.previousEffort,
        nextUpdatedAt,
        threadId,
      );
    return {
      ...existing,
      title: nextTitle,
      pinned: nextPinned,
      archived: nextArchived,
      workingDirectory: nextWorkingDirectory,
      ...nextModels,
      updatedAt: nextUpdatedAt,
    };
  }

  updateThreadTitle(threadId: string, title: string): ThreadRecord | null {
    return this.updateThreadMetadata(threadId, { title });
  }

  switchBranch(threadId: string, branchId: string): ThreadRecord {
    const existing = this.getThread(threadId);
    if (!existing) {
      throw new Error(`Thread not found: ${threadId}`);
    }
    const branchRow = this.database
      .query("SELECT id FROM branches WHERE id = ? AND thread_id = ?")
      .get(branchId, threadId) as { id: string } | null;
    if (!branchRow) {
      throw new Error(`Branch ${branchId} does not exist in thread ${threadId}`);
    }
    const now = new Date().toISOString();
    this.database
      .query("UPDATE threads SET active_branch_id = ?, updated_at = ? WHERE id = ?")
      .run(branchId, now, threadId);
    return {
      ...existing,
      activeBranchId: branchId,
      updatedAt: now,
    };
  }

  deleteThread(threadId: string): boolean {
    let deleted = false;
    const transaction = this.database.transaction(() => {
      this.database.query("DELETE FROM nodes_fts WHERE thread_id = ?").run(threadId);
      this.database.query("DELETE FROM schedules WHERE thread_id = ?").run(threadId);
      this.database.query("DELETE FROM goal_runs WHERE thread_id = ?").run(threadId);
      this.database.query("DELETE FROM pending_wakeups WHERE thread_id = ?").run(threadId);
      this.database.query("DELETE FROM background_tasks WHERE thread_id = ?").run(threadId);
      const outcome = this.database
        .query("DELETE FROM threads WHERE id = ?")
        .run(threadId);
      deleted = outcome.changes > 0;
    });
    transaction();
    return deleted;
  }

  appendNode(input: AppendNodeInput): SessionNode {
    const nodeId = input.id ?? `node-${randomUUID()}`;
    const now = new Date().toISOString();
    const searchText = deriveSearchText(input.searchText, input.payload);
    const encoded = encodePayload(input.payload);

    let resolvedParentId: string | null = input.parentId ?? null;

    const transaction = this.database.transaction(() => {
      if (input.parentId === undefined) {
        const branchRow = this.database
          .query("SELECT head_node_id FROM branches WHERE id = ? AND thread_id = ?")
          .get(input.branchId, input.threadId) as { head_node_id: string | null } | null;
        if (!branchRow) {
          throw new Error(
            `Branch ${input.branchId} does not exist in thread ${input.threadId}`,
          );
        }
        resolvedParentId = branchRow.head_node_id;
      }

      this.database
        .query(
          `INSERT INTO nodes (
             id, thread_id, branch_id, parent_id, kind, profile_id, model,
             created_at, search_text, payload_codec, payload_data
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          nodeId,
          input.threadId,
          input.branchId,
          resolvedParentId,
          input.kind,
          input.profileId ?? null,
          input.model ?? null,
          now,
          searchText,
          encoded.codec,
          encoded.bytes,
        );

      if (searchText.length > 0) {
        this.database
          .query(
            `INSERT INTO nodes_fts (node_id, thread_id, branch_id, search_text)
             VALUES (?, ?, ?, ?)`,
          )
          .run(nodeId, input.threadId, input.branchId, searchText);
      }

      this.database
        .query("UPDATE branches SET head_node_id = ? WHERE id = ? AND thread_id = ?")
        .run(nodeId, input.branchId, input.threadId);

      this.database
        .query("UPDATE threads SET updated_at = ? WHERE id = ?")
        .run(now, input.threadId);
    });

    transaction();

    return {
      id: nodeId,
      threadId: input.threadId,
      branchId: input.branchId,
      parentId: resolvedParentId,
      kind: input.kind,
      profileId: input.profileId ?? null,
      model: input.model ?? null,
      createdAt: now,
      searchText,
      payload: input.payload,
    };
  }

  getNode(nodeId: string): SessionNode | null {
    const row = this.database
      .query("SELECT * FROM nodes WHERE id = ?")
      .get(nodeId) as StoredNodeRow | null;
    return row ? mapNodeRow(row) : null;
  }

  getBranchPath(nodeId: string, includeUndone = false): SessionNode[] {
    const filterClause = includeUndone ? "" : "WHERE undone_by_checkpoint_id IS NULL";
    const rows = this.database
      .query(
        `WITH RECURSIVE lineage AS (
           SELECT *, 0 AS depth FROM nodes WHERE id = ?
           UNION ALL
           SELECT nodes.*, lineage.depth + 1
           FROM nodes
           INNER JOIN lineage ON nodes.id = lineage.parent_id
         )
         SELECT id, thread_id, branch_id, parent_id, kind, profile_id, model,
                created_at, search_text, payload_codec, payload_data
         FROM lineage
         ${filterClause}
         ORDER BY depth DESC`,
      )
      .all(nodeId) as StoredNodeRow[];
    return rows.map(mapNodeRow);
  }

  getBranchNodes(threadId: string, branchId?: string, includeUndone = false): SessionNode[] {
    const targetBranchId = branchId ?? this.getThread(threadId)?.activeBranchId;
    if (!targetBranchId) {
      return [];
    }
    const branchRow = this.database
      .query("SELECT head_node_id FROM branches WHERE id = ? AND thread_id = ?")
      .get(targetBranchId, threadId) as { head_node_id: string | null } | null;
    if (!branchRow || !branchRow.head_node_id) {
      return [];
    }
    return this.getBranchPath(branchRow.head_node_id, includeUndone);
  }

  updateNodePayload(nodeId: string, payload: Record<string, unknown>): boolean {
    const existing = this.database
      .query("SELECT id FROM nodes WHERE id = ?")
      .get(nodeId) as { id: string } | null;
    if (!existing) {
      return false;
    }
    const encoded = encodePayload(payload);
    this.database
      .query("UPDATE nodes SET payload_codec = ?, payload_data = ? WHERE id = ?")
      .run(encoded.codec, encoded.bytes, nodeId);
    return true;
  }

  forkBranch(input: ForkBranchInput): BranchRecord {
    const sourceNode = this.getNode(input.fromNodeId);
    if (!sourceNode || sourceNode.threadId !== input.threadId) {
      throw new Error(
        `Source node ${input.fromNodeId} not found in thread ${input.threadId}`,
      );
    }

    const branchId = input.id ?? `branch-${randomUUID()}`;
    const now = new Date().toISOString();

    const transaction = this.database.transaction(() => {
      this.database
        .query(
          `INSERT INTO branches (id, thread_id, label, head_node_id, fork_from_node_id, created_at)
           VALUES (?, ?, ?, ?, ?, ?)`,
        )
        .run(branchId, input.threadId, input.label, input.fromNodeId, input.fromNodeId, now);

      this.database
        .query("UPDATE threads SET active_branch_id = ?, updated_at = ? WHERE id = ?")
        .run(branchId, now, input.threadId);
    });

    transaction();

    return {
      id: branchId,
      threadId: input.threadId,
      label: input.label,
      headNodeId: input.fromNodeId,
      forkFromNodeId: input.fromNodeId,
      createdAt: now,
    };
  }

  getDatabase(): Database {
    return this.database;
  }

  searchText(
    query: string,
    limit = 20,
    options?: { threadId?: string; workingDirectory?: string },
  ): SearchHit[] {
    const ftsQuery = escapeFtsQuery(query);
    if (!ftsQuery) {
      return [];
    }
    const clampedLimit = Math.max(1, Math.min(100, Math.trunc(limit)));
    const conditions: string[] = [
      "nodes_fts MATCH ?",
      "nodes.undone_by_checkpoint_id IS NULL",
    ];
    const params: Array<string | number> = [ftsQuery];
    let joinThreads = "";
    if (options?.workingDirectory && options.workingDirectory.trim().length > 0) {
      joinThreads = "INNER JOIN threads ON threads.id = nodes.thread_id";
      conditions.push("threads.working_directory = ?");
      params.push(options.workingDirectory.trim());
    }
    if (options?.threadId && options.threadId.trim().length > 0) {
      conditions.push("nodes.thread_id = ?");
      params.push(options.threadId.trim());
    }
    params.push(clampedLimit);

    const rows = this.database
      .query(
        `SELECT nodes_fts.node_id,
                nodes_fts.thread_id,
                nodes_fts.branch_id,
                nodes.kind,
                nodes.created_at,
                snippet(nodes_fts, 3, '[', ']', '...', 12) AS snippet
         FROM nodes_fts
         INNER JOIN nodes ON nodes.id = nodes_fts.node_id
         ${joinThreads}
         WHERE ${conditions.join(" AND ")}
         ORDER BY bm25(nodes_fts), nodes.created_at DESC
         LIMIT ?`,
      )
      .all(...params) as StoredSearchRow[];

    return rows.map((row) => ({
      nodeId: row.node_id,
      threadId: row.thread_id,
      branchId: row.branch_id,
      kind: row.kind as NodeKind,
      createdAt: row.created_at,
      snippet: row.snippet,
    }));
  }

  listRecentUserPrompts(options?: {
    threadId?: string;
    workingDirectory?: string;
    prefix?: string;
    limit?: number;
  }): string[] {
    const limit = Math.max(1, Math.min(50, Math.trunc(options?.limit ?? 8)));
    const prefix = options?.prefix ?? "";
    const prefixLower = prefix.toLowerCase();
    const threadId = options?.threadId?.trim() || "";
    const workingDirectory = options?.workingDirectory?.trim() || "";
    const scanLimit = prefixLower.length > 0 ? 500 : Math.max(60, limit * 8);

    const rows = this.database
      .query(
        `SELECT nodes.search_text AS text,
                nodes.thread_id AS thread_id,
                threads.working_directory AS working_directory,
                nodes.created_at AS created_at
         FROM nodes
         INNER JOIN threads ON threads.id = nodes.thread_id
         WHERE nodes.kind = 'user_message'
           AND nodes.undone_by_checkpoint_id IS NULL
           AND length(nodes.search_text) > 0
         ORDER BY
           CASE
             WHEN ? <> '' AND nodes.thread_id = ? THEN 0
             WHEN ? <> '' AND threads.working_directory = ? THEN 1
             ELSE 2
           END ASC,
           nodes.created_at DESC
         LIMIT ?`,
      )
      .all(threadId, threadId, workingDirectory, workingDirectory, scanLimit) as Array<{
      text: string;
      thread_id: string;
      working_directory: string;
      created_at: string;
    }>;

    const results: string[] = [];
    const seen = new Set<string>();
    for (const row of rows) {
      const cleaned = row.text.trim();
      if (cleaned.length === 0 || cleaned.length > 240 || cleaned.includes("\n")) {
        continue;
      }
      if (
        cleaned.startsWith("/") ||
        cleaned.startsWith("[System note]") ||
        cleaned.startsWith("[Batten Context Bridge]")
      ) {
        continue;
      }
      const lowered = cleaned.toLowerCase();
      if (prefixLower.length > 0) {
        if (!lowered.startsWith(prefixLower) || cleaned.length <= prefix.length) {
          continue;
        }
      }
      if (seen.has(lowered)) {
        continue;
      }
      seen.add(lowered);
      results.push(cleaned);
      if (results.length >= limit) {
        break;
      }
    }
    return results;
  }

  exportJsonl(threadId: string, branchId?: string): string {
    const nodes = this.getBranchNodes(threadId, branchId);
    return nodes.map((node) => JSON.stringify(node)).join("\n");
  }

  exportMarkdown(threadId: string, branchId?: string): string {
    const thread = this.getThread(threadId);
    if (!thread) {
      throw new Error(`Thread not found: ${threadId}`);
    }
    const targetBranchId = branchId ?? thread.activeBranchId;
    const nodes = this.getBranchNodes(threadId, targetBranchId);
    const lines: string[] = [
      `# ${thread.title}`,
      "",
      `- Thread: \`${thread.id}\``,
      `- Branch: \`${targetBranchId}\``,
      `- Workspace: \`${thread.workingDirectory}\` (${thread.workspaceMode})`,
      "",
    ];

    for (const node of nodes) {
      const actor = node.profileId ? ` (${node.profileId}${node.model ? ` / ${node.model}` : ""})` : "";
      lines.push(`## ${node.kind}${actor}`);
      lines.push("");

      if (node.kind === "assistant_message") {
        const reasoningText = node.payload["reasoning"];
        if (typeof reasoningText === "string" && reasoningText.trim().length > 0) {
          lines.push("<details><summary>Thinking</summary>");
          lines.push("");
          lines.push(reasoningText.trim());
          lines.push("");
          lines.push("</details>");
          lines.push("");
        }
        const textValue = node.payload["text"];
        if (typeof textValue === "string") {
          lines.push(textValue);
        }
        const usage = node.payload["usage"] as
          | { inputTokens?: number; outputTokens?: number; cachedTokens?: number }
          | undefined;
        if (usage && typeof usage.inputTokens === "number") {
          const cached = typeof usage.cachedTokens === "number" && usage.cachedTokens > 0
            ? ` (${usage.cachedTokens} cached)`
            : "";
          lines.push("");
          lines.push(`_Tokens: ${usage.inputTokens}in/${usage.outputTokens ?? 0}out${cached}_`);
        }
      } else if (node.kind === "tool_call") {
        const toolName = String(node.payload["toolName"] ?? "tool");
        const args = node.payload["arguments"];
        lines.push(`Tool: \`${toolName}\``);
        if (args && typeof args === "object") {
          lines.push("");
          lines.push("```json");
          lines.push(JSON.stringify(args, null, 2));
          lines.push("```");
        }
      } else if (node.kind === "tool_result") {
        const status = String(node.payload["status"] ?? "ok");
        const summary = typeof node.payload["summary"] === "string" ? node.payload["summary"] : "";
        const exitCode =
          typeof node.payload["exitCode"] === "number" ? ` (exit ${node.payload["exitCode"]})` : "";
        lines.push(`Status: \`${status}\`${exitCode}${summary ? ` ${summary}` : ""}`);
      } else if (node.kind === "file_diff") {
        const filePath = String(node.payload["filePath"] ?? "unknown");
        const patch = typeof node.payload["patch"] === "string" ? node.payload["patch"] : "";
        lines.push(`File: \`${filePath}\``);
        if (patch.length > 0) {
          lines.push("");
          lines.push("```diff");
          lines.push(patch);
          lines.push("```");
        }
      } else if (node.kind === "approval") {
        const action = String(node.payload["action"] ?? "unknown");
        const decidedBy = String(node.payload["decidedBy"] ?? "unknown");
        const note = typeof node.payload["note"] === "string" ? ` ${node.payload["note"]}` : "";
        lines.push(`Decision: \`${action}\` by \`${decidedBy}\`${note}`);
      } else if (node.kind === "handoff_checkpoint") {
        const sourceProfile = String(node.payload["sourceProfileId"] ?? "unknown");
        const targetProfile = String(node.payload["targetProfileId"] ?? "unknown");
        const goal = typeof node.payload["goal"] === "string" ? node.payload["goal"] : "";
        const changedFiles = Array.isArray(node.payload["changedFiles"])
          ? (node.payload["changedFiles"] as string[])
          : [];
        const commandOutcomes = Array.isArray(node.payload["commandOutcomes"])
          ? (node.payload["commandOutcomes"] as Array<{ command?: string; status?: string; summary?: string }>)
          : [];
        const gitDiff = typeof node.payload["gitDiff"] === "string" ? node.payload["gitDiff"] : "";
        lines.push(`Handoff: \`${sourceProfile}\` -> \`${targetProfile}\``);
        if (goal) {
          lines.push(`Goal: ${goal}`);
        }
        if (changedFiles.length > 0) {
          lines.push(`Changed files: ${changedFiles.map((file) => `\`${file}\``).join(", ")}`);
        }
        if (commandOutcomes.length > 0) {
          lines.push("Commands:");
          for (const outcome of commandOutcomes) {
            lines.push(`- [${outcome.status ?? "pass"}] \`${outcome.command ?? "tool"}\``);
          }
        }
        if (gitDiff.trim().length > 0) {
          lines.push("");
          lines.push("```diff");
          lines.push(gitDiff.trimEnd());
          lines.push("```");
        }
      } else {
        const textValue = node.payload["text"];
        if (typeof textValue === "string") {
          lines.push(textValue);
        } else {
          lines.push("```json");
          lines.push(JSON.stringify(node.payload, null, 2));
          lines.push("```");
        }
      }
      lines.push("");
    }

    return lines.join("\n");
  }

  summarizeUsage(options?: {
    sinceIso?: string;
    recentLimit?: number;
    bucketGranularity?: "hour" | "day";
    bucketCount?: number;
    nowMs?: number;
  }): UsageSummary {
    const recentLimit = Math.max(1, Math.min(100, Math.trunc(options?.recentLimit ?? 25)));
    const granularity: "hour" | "day" = options?.bucketGranularity ?? "day";
    const stepMs = granularity === "hour" ? 3_600_000 : 86_400_000;
    const referenceNowMs = options?.nowMs ?? Date.now();
    const endBucketMs = Math.floor(referenceNowMs / stepMs) * stepMs;
    const hasSince = Boolean(options?.sinceIso && options.sinceIso.trim().length > 0);
      const query = hasSince
        ? `SELECT n.id, n.thread_id, t.title AS thread_title, n.profile_id, n.model, n.created_at, n.payload_codec, n.payload_data
         FROM nodes n
         LEFT JOIN threads t ON t.id = n.thread_id
         WHERE n.kind = 'assistant_message' AND n.undone_by_checkpoint_id IS NULL AND n.created_at >= ?
         ORDER BY n.created_at DESC`
        : `SELECT n.id, n.thread_id, t.title AS thread_title, n.profile_id, n.model, n.created_at, n.payload_codec, n.payload_data
         FROM nodes n
         LEFT JOIN threads t ON t.id = n.thread_id
         WHERE n.kind = 'assistant_message' AND n.undone_by_checkpoint_id IS NULL
         ORDER BY n.created_at DESC`;
    const statement = this.database.query(query);
    const rows = (hasSince ? statement.all(options!.sinceIso!) : statement.all()) as Array<{
      id: string;
      thread_id: string;
      thread_title: string | null;
      profile_id: string | null;
      model: string | null;
      created_at: string;
      payload_codec: string;
      payload_data: Uint8Array;
    }>;

    const threadIds = new Set<string>();
    let totalTurns = 0;
    let totalInput = 0;
    let totalOutput = 0;
    let totalCached = 0;
    let totalEstimatedCostUsd = 0;
    let totalCacheSavingsUsd = 0;
    let totalPricedTurns = 0;
    let totalUnpricedTurns = 0;

    interface ProviderAccumulator {
      profileId: string;
      turns: number;
      inputTokens: number;
      outputTokens: number;
      cachedTokens: number;
      estimatedCostUsd: number;
      cacheSavingsUsd: number;
      pricedTurns: number;
      unpricedTurns: number;
      durationSum: number;
      durationCount: number;
      lastUsedAt: string | null;
      models: Map<string, ModelUsageSummary>;
    }

    const providersMap = new Map<string, ProviderAccumulator>();
    const recent: RecentUsageEntry[] = [];

    let earliestRowMs = endBucketMs;
    for (const row of rows) {
      const parsedMs = Date.parse(row.created_at);
      if (Number.isFinite(parsedMs) && parsedMs < earliestRowMs) {
        earliestRowMs = parsedMs;
      }
    }
    const requestedCount = options?.bucketCount;
    const bucketCount =
      typeof requestedCount === "number" && Number.isFinite(requestedCount) && requestedCount > 0
        ? Math.max(1, Math.min(90, Math.trunc(requestedCount)))
        : granularity === "hour"
          ? 24
          : Math.max(
              7,
              Math.min(30, Math.floor((endBucketMs - Math.floor(earliestRowMs / stepMs) * stepMs) / stepMs) + 1),
            );
    const startBucketMs = endBucketMs - (bucketCount - 1) * stepMs;
    const bucketAccumulators = Array.from({ length: bucketCount }, (_, index) => ({
      bucketStartIso: new Date(startBucketMs + index * stepMs).toISOString(),
      turns: 0,
      inputTokens: 0,
      outputTokens: 0,
      totalTokens: 0,
      durationSum: 0,
      durationCount: 0,
      byProvider: {} as Record<string, { tokens: number; turns: number }>,
      byModel: {} as Record<string, { tokens: number; turns: number }>,
    }));

    const threadAccumulators = new Map<
      string,
      {
        threadId: string;
        title: string;
        profileId: string;
        turns: number;
        totalTokens: number;
        estimatedCostUsd: number;
        cacheSavingsUsd: number;
      }
    >();

    for (const row of rows) {
      let payload: Record<string, unknown> = {};
      try {
        payload = decodePayload(row.payload_codec, row.payload_data);
      } catch {
        payload = {};
      }
      const usageRaw = payload["usage"];
      const usageRecord =
        usageRaw && typeof usageRaw === "object" ? (usageRaw as Record<string, unknown>) : null;
      const inputTokens =
        usageRecord && typeof usageRecord["inputTokens"] === "number" && Number.isFinite(usageRecord["inputTokens"])
          ? Math.max(0, Math.trunc(usageRecord["inputTokens"]))
          : 0;
      const outputTokens =
        usageRecord && typeof usageRecord["outputTokens"] === "number" && Number.isFinite(usageRecord["outputTokens"])
          ? Math.max(0, Math.trunc(usageRecord["outputTokens"]))
          : 0;
      const cachedCandidate =
        usageRecord && typeof usageRecord["cachedTokens"] === "number"
          ? usageRecord["cachedTokens"]
          : usageRecord && typeof usageRecord["cachedReadTokens"] === "number"
            ? usageRecord["cachedReadTokens"]
            : 0;
      const cachedTokens = Number.isFinite(cachedCandidate)
        ? Math.max(0, Math.trunc(cachedCandidate))
        : 0;
      const turnTotalTokens = inputTokens + outputTokens;
      const durationRaw = payload["durationMs"];
      const durationMs =
        typeof durationRaw === "number" && Number.isFinite(durationRaw) && durationRaw >= 0
          ? Math.round(durationRaw)
          : null;

      const profileId = row.profile_id && row.profile_id.trim().length > 0 ? row.profile_id : "unknown";
      const modelName = row.model && row.model.trim().length > 0 ? row.model : "default";
      const costEstimate = estimateTokenCostUsd({
        model: modelName,
        profileId,
        inputTokens,
        outputTokens,
        cachedTokens,
      });
      const turnCostUsd = costEstimate.costUsd ?? 0;
      const turnSavingsUsd = costEstimate.savingsFromCacheUsd;

      threadIds.add(row.thread_id);
      totalTurns += 1;
      totalInput += inputTokens;
      totalOutput += outputTokens;
      totalCached += cachedTokens;
      if (costEstimate.matched) {
        totalEstimatedCostUsd += turnCostUsd;
        totalCacheSavingsUsd += turnSavingsUsd;
        totalPricedTurns += 1;
      } else {
        totalUnpricedTurns += 1;
      }

      const rowTimestampMs = Date.parse(row.created_at);
      if (Number.isFinite(rowTimestampMs)) {
        const bucketIndex = Math.floor((rowTimestampMs - startBucketMs) / stepMs);
        if (bucketIndex >= 0 && bucketIndex < bucketAccumulators.length) {
          const targetBucket = bucketAccumulators[bucketIndex]!;
          targetBucket.turns += 1;
          targetBucket.inputTokens += inputTokens;
          targetBucket.outputTokens += outputTokens;
          targetBucket.totalTokens += turnTotalTokens;
          if (durationMs !== null) {
            targetBucket.durationSum += durationMs;
            targetBucket.durationCount += 1;
          }
          const existingProvider = targetBucket.byProvider[profileId];
          if (existingProvider) {
            existingProvider.tokens += turnTotalTokens;
            existingProvider.turns += 1;
          } else {
            targetBucket.byProvider[profileId] = { tokens: turnTotalTokens, turns: 1 };
          }
          const existingModel = targetBucket.byModel[modelName];
          if (existingModel) {
            existingModel.tokens += turnTotalTokens;
            existingModel.turns += 1;
          } else {
            targetBucket.byModel[modelName] = { tokens: turnTotalTokens, turns: 1 };
          }
        }
      }

      const existingThread = threadAccumulators.get(row.thread_id);
      if (existingThread) {
        existingThread.turns += 1;
        existingThread.totalTokens += turnTotalTokens;
        existingThread.estimatedCostUsd += turnCostUsd;
        existingThread.cacheSavingsUsd += turnSavingsUsd;
      } else {
        threadAccumulators.set(row.thread_id, {
          threadId: row.thread_id,
          title: row.thread_title ?? "Untitled thread",
          profileId,
          turns: 1,
          totalTokens: turnTotalTokens,
          estimatedCostUsd: turnCostUsd,
          cacheSavingsUsd: turnSavingsUsd,
        });
      }

      let accumulator = providersMap.get(profileId);
      if (!accumulator) {
        accumulator = {
          profileId,
          turns: 0,
          inputTokens: 0,
          outputTokens: 0,
          cachedTokens: 0,
          estimatedCostUsd: 0,
          cacheSavingsUsd: 0,
          pricedTurns: 0,
          unpricedTurns: 0,
          durationSum: 0,
          durationCount: 0,
          lastUsedAt: row.created_at,
          models: new Map(),
        };
        providersMap.set(profileId, accumulator);
      }
      accumulator.turns += 1;
      accumulator.inputTokens += inputTokens;
      accumulator.outputTokens += outputTokens;
      accumulator.cachedTokens += cachedTokens;
      if (costEstimate.matched) {
        accumulator.estimatedCostUsd += turnCostUsd;
        accumulator.cacheSavingsUsd += turnSavingsUsd;
        accumulator.pricedTurns += 1;
      } else {
        accumulator.unpricedTurns += 1;
      }
      if (durationMs !== null) {
        accumulator.durationSum += durationMs;
        accumulator.durationCount += 1;
      }
      if (!accumulator.lastUsedAt || row.created_at > accumulator.lastUsedAt) {
        accumulator.lastUsedAt = row.created_at;
      }

      let modelEntry = accumulator.models.get(modelName);
      if (!modelEntry) {
        modelEntry = {
          model: modelName,
          turns: 0,
          inputTokens: 0,
          outputTokens: 0,
          cachedTokens: 0,
          totalTokens: 0,
          estimatedCostUsd: 0,
          cacheSavingsUsd: 0,
        };
        accumulator.models.set(modelName, modelEntry);
      }
      modelEntry.turns += 1;
      modelEntry.inputTokens += inputTokens;
      modelEntry.outputTokens += outputTokens;
      modelEntry.cachedTokens += cachedTokens;
      modelEntry.totalTokens += turnTotalTokens;
      modelEntry.estimatedCostUsd += turnCostUsd;
      modelEntry.cacheSavingsUsd += turnSavingsUsd;

      if (recent.length < recentLimit) {
        recent.push({
          nodeId: row.id,
          threadId: row.thread_id,
          threadTitle: row.thread_title ?? "Untitled thread",
          profileId,
          model: modelName,
          inputTokens,
          outputTokens,
          cachedTokens,
          totalTokens: turnTotalTokens,
          estimatedCostUsd: costEstimate.costUsd,
          cacheSavingsUsd: turnSavingsUsd,
          durationMs,
          createdAt: row.created_at,
        });
      }
    }

    const byProvider: ProviderUsageSummary[] = Array.from(providersMap.values())
      .map((accumulator) => ({
        profileId: accumulator.profileId,
        turns: accumulator.turns,
        inputTokens: accumulator.inputTokens,
        outputTokens: accumulator.outputTokens,
        cachedTokens: accumulator.cachedTokens,
        totalTokens: accumulator.inputTokens + accumulator.outputTokens,
        estimatedCostUsd: accumulator.estimatedCostUsd,
        cacheSavingsUsd: accumulator.cacheSavingsUsd,
        pricedTurns: accumulator.pricedTurns,
        unpricedTurns: accumulator.unpricedTurns,
        avgDurationMs:
          accumulator.durationCount > 0
            ? Math.round(accumulator.durationSum / accumulator.durationCount)
            : null,
        lastUsedAt: accumulator.lastUsedAt,
        models: Array.from(accumulator.models.values()).sort(
          (first, second) => second.totalTokens - first.totalTokens || second.turns - first.turns,
        ),
      }))
      .sort((first, second) => second.totalTokens - first.totalTokens || second.turns - first.turns);

    const series: UsageTimeBucket[] = bucketAccumulators.map((bucket) => ({
      bucketStartIso: bucket.bucketStartIso,
      turns: bucket.turns,
      inputTokens: bucket.inputTokens,
      outputTokens: bucket.outputTokens,
      totalTokens: bucket.totalTokens,
      avgDurationMs:
        bucket.durationCount > 0 ? Math.round(bucket.durationSum / bucket.durationCount) : null,
      byProvider: bucket.byProvider,
      byModel: bucket.byModel,
    }));

    const grandTotalTokens = totalInput + totalOutput;
    const topThreads: TopThreadUsage[] = Array.from(threadAccumulators.values())
      .sort((left, right) => right.totalTokens - left.totalTokens || right.turns - left.turns)
      .slice(0, 10)
      .map((entry) => ({
        ...entry,
        sharePercent:
          grandTotalTokens > 0
            ? Number(((entry.totalTokens / grandTotalTokens) * 100).toFixed(1))
            : totalTurns > 0
              ? Number(((entry.turns / totalTurns) * 100).toFixed(1))
              : 0,
      }));

    const toolQuery = hasSince
      ? `SELECT created_at, payload_codec, payload_data
         FROM nodes
         WHERE kind = 'tool_call' AND created_at >= ?
         ORDER BY created_at ASC`
      : `SELECT created_at, payload_codec, payload_data
         FROM nodes
         WHERE kind = 'tool_call'
         ORDER BY created_at ASC`;
    const toolStatement = this.database.query(toolQuery);
    const toolRows = (hasSince ? toolStatement.all(options!.sinceIso!) : toolStatement.all()) as Array<{
      created_at: string;
      payload_codec: string;
      payload_data: Uint8Array;
    }>;

    const toolTotals = new Map<string, number>();
    const parsedToolCalls: Array<{ timestampMs: number; name: string }> = [];
    for (const row of toolRows) {
      let payload: Record<string, unknown> = {};
      try {
        payload = decodePayload(row.payload_codec, row.payload_data);
      } catch {
        payload = {};
      }
      const rawName = payload["toolName"] ?? payload["name"];
      const toolName =
        typeof rawName === "string" && rawName.trim().length > 0 ? rawName.trim() : "other";
      const timestampMs = Date.parse(row.created_at);
      if (!Number.isFinite(timestampMs)) {
        continue;
      }
      toolTotals.set(toolName, (toolTotals.get(toolName) ?? 0) + 1);
      parsedToolCalls.push({ timestampMs, name: toolName });
    }

    const sortedToolEntries = Array.from(toolTotals.entries()).sort(
      (left, right) => right[1] - left[1] || left[0].localeCompare(right[0]),
    );
    const primaryToolNames = sortedToolEntries.slice(0, 4).map(([name]) => name);
    const primaryToolSet = new Set(primaryToolNames);
    const otherTotal = sortedToolEntries
      .slice(4)
      .reduce((sum, [, count]) => sum + count, 0);
    const topTools = [
      ...sortedToolEntries.slice(0, 4).map(([name, calls]) => ({ name, calls })),
      ...(otherTotal > 0 ? [{ name: "Other", calls: otherTotal }] : []),
    ];
    const toolSeries: ToolActivityBucket[] = bucketAccumulators.map((bucket) => ({
      bucketStartIso: bucket.bucketStartIso,
      total: 0,
      byTool: {},
    }));
    for (const call of parsedToolCalls) {
      const bucketIndex = Math.floor((call.timestampMs - startBucketMs) / stepMs);
      if (bucketIndex < 0 || bucketIndex >= toolSeries.length) {
        continue;
      }
      const targetBucket = toolSeries[bucketIndex]!;
      const label = primaryToolSet.has(call.name) ? call.name : "Other";
      targetBucket.total += 1;
      targetBucket.byTool[label] = (targetBucket.byTool[label] ?? 0) + 1;
    }

    return {
      totals: {
        turns: totalTurns,
        inputTokens: totalInput,
        outputTokens: totalOutput,
        cachedTokens: totalCached,
        totalTokens: grandTotalTokens,
        threadsCount: threadIds.size,
        estimatedCostUsd: totalEstimatedCostUsd,
        cacheSavingsUsd: totalCacheSavingsUsd,
        pricedTurns: totalPricedTurns,
        unpricedTurns: totalUnpricedTurns,
      },
      series,
      byProvider,
      recent,
      topThreads,
      toolActivity: {
        totalCalls: parsedToolCalls.length,
        topTools,
        series: toolSeries,
      },
    };
  }

  truncateBranchAfterNode(
    threadId: string,
    branchId: string,
    keepThroughNodeId: string,
  ): { removedCount: number; nodes: SessionNode[] } {
    const anchorRow = this.database
      .query(
        "SELECT rowid AS row_id FROM nodes WHERE id = ? AND thread_id = ? AND branch_id = ?",
      )
      .get(keepThroughNodeId, threadId, branchId) as { row_id: number } | null;
    if (!anchorRow) {
      throw new Error(
        `Node '${keepThroughNodeId}' not found in branch '${branchId}' of thread '${threadId}'`,
      );
    }

    const toDeleteRows = this.database
      .query(
        "SELECT id FROM nodes WHERE thread_id = ? AND branch_id = ? AND rowid > ? ORDER BY rowid ASC",
      )
      .all(threadId, branchId, anchorRow.row_id) as Array<{ id: string }>;

    const transaction = this.database.transaction(() => {
      for (const row of toDeleteRows) {
        this.database.query("DELETE FROM nodes_fts WHERE node_id = ?").run(row.id);
        this.database.query("DELETE FROM nodes WHERE id = ?").run(row.id);
      }
      this.database
        .query("UPDATE branches SET head_node_id = ? WHERE id = ? AND thread_id = ?")
        .run(keepThroughNodeId, branchId, threadId);
      this.database
        .query("UPDATE threads SET updated_at = ? WHERE id = ?")
        .run(new Date().toISOString(), threadId);
    });
    transaction();

    return {
      removedCount: toDeleteRows.length,
      nodes: this.getBranchNodes(threadId, branchId),
    };
  }

  reconcileInterruptedTurns(
    reason: "daemon_restarted" | "user_stopped" | "redirect" = "daemon_restarted",
    onlyThreadId?: string,
  ): number {
    const branchRows = onlyThreadId
      ? (this.database
          .query(
            "SELECT id, thread_id, head_node_id FROM branches WHERE thread_id = ? AND head_node_id IS NOT NULL",
          )
          .all(onlyThreadId) as Array<{
          id: string;
          thread_id: string;
          head_node_id: string;
        }>)
      : (this.database
          .query(
            "SELECT id, thread_id, head_node_id FROM branches WHERE head_node_id IS NOT NULL",
          )
          .all() as Array<{
          id: string;
          thread_id: string;
          head_node_id: string;
        }>);

    const summaryText =
      reason === "user_stopped"
        ? "Response stopped"
        : reason === "redirect"
          ? "Stopped because user sent a new message"
          : "Response interrupted when batten restarted";
    const toolErrorText =
      reason === "user_stopped"
        ? "Stopped before completion"
        : reason === "redirect"
          ? "Stopped because user sent a new message"
          : "Interrupted when batten restarted";
    let reconciledCount = 0;

    for (const branch of branchRows) {
      const path = this.getBranchPath(branch.head_node_id);
      let lastUserIndex = -1;
      for (let index = path.length - 1; index >= 0; index -= 1) {
        if (path[index]?.kind === "user_message") {
          lastUserIndex = index;
          break;
        }
      }
      if (lastUserIndex < 0) {
        continue;
      }

      const tail = path.slice(lastUserIndex + 1);
      const alreadySettled = tail.some(
        (node) =>
          node.kind === "assistant_message" ||
          (node.kind === "system_note" &&
            node.payload["subtype"] === "turn_interrupted"),
      );
      if (alreadySettled) {
        continue;
      }

      const completedCallIds = new Set<string>();
      for (const node of tail) {
        if (node.kind === "tool_result") {
          const callId = String(node.payload["callId"] ?? "");
          if (callId) {
            completedCallIds.add(callId);
          }
        }
      }

      const danglingCalls: Array<{
        callId: string;
        toolName: string;
        profileId: string | null;
        model: string | null;
      }> = [];
      const seenCallIds = new Set<string>();
      for (const node of tail) {
        if (node.kind !== "tool_call") {
          continue;
        }
        const callId = String(node.payload["callId"] ?? node.id);
        if (!callId || completedCallIds.has(callId) || seenCallIds.has(callId)) {
          continue;
        }
        seenCallIds.add(callId);
        danglingCalls.push({
          callId,
          toolName: String(node.payload["toolName"] ?? "tool"),
          profileId: node.profileId,
          model: node.model,
        });
      }

      for (const dangling of danglingCalls) {
        this.appendNode({
          threadId: branch.thread_id,
          branchId: branch.id,
          kind: "tool_result",
          profileId: dangling.profileId,
          model: dangling.model,
          searchText: toolErrorText,
          payload: {
            callId: dangling.callId,
            toolName: dangling.toolName,
            status: "error",
            isError: true,
            summary: toolErrorText,
            output: "",
            synthetic: true,
          },
        });
      }

      if (reason !== "redirect") {
        this.appendNode({
          threadId: branch.thread_id,
          branchId: branch.id,
          kind: "system_note",
          profileId: null,
          model: null,
          searchText: summaryText,
          payload: {
            subtype: "turn_interrupted",
            reason,
            message: summaryText,
            repairedToolCalls: danglingCalls.length,
          },
        });
      }
      reconciledCount += 1;
    }

    return reconciledCount;
  }

  getProjectConfig(projectKey: string): ProjectConfig | null {
    const row = this.database
      .query(
        `SELECT project_key, display_name, additional_directories_json, instructions, read_repo_agents_md, default_model, default_effort, default_mode, updated_at
         FROM project_configs
         WHERE project_key = ?`,
      )
      .get(projectKey) as {
      project_key: string;
      display_name: string | null;
      additional_directories_json: string | null;
      instructions: string;
      read_repo_agents_md: number;
      default_model: string | null;
      default_effort: string | null;
      default_mode: string | null;
      updated_at: string;
    } | null;
    if (!row) {
      return null;
    }
    let additionalDirectories: string[] = [];
    if (row.additional_directories_json) {
      try {
        const parsed = JSON.parse(row.additional_directories_json);
        if (Array.isArray(parsed)) {
          additionalDirectories = parsed.filter(
            (item): item is string => typeof item === "string" && item.trim().length > 0,
          );
        }
      } catch {
        additionalDirectories = [];
      }
    }
    return {
      projectKey: row.project_key,
      displayName: row.display_name?.trim() || null,
      additionalDirectories,
      instructions: row.instructions,
      readRepoAgentsMd: Boolean(row.read_repo_agents_md),
      defaultModel: row.default_model,
      defaultEffort: (row.default_effort as ReasoningEffort | null) ?? null,
      defaultMode: (row.default_mode as ExecutionMode | null) ?? null,
      updatedAt: row.updated_at,
    };
  }

  upsertProjectConfig(
    projectKey: string,
    patch: {
      displayName?: string | null;
      additionalDirectories?: string[];
      instructions?: string;
      readRepoAgentsMd?: boolean;
      defaultModel?: string | null;
      defaultEffort?: ReasoningEffort | null;
      defaultMode?: ExecutionMode | null;
    },
  ): ProjectConfig {
    const existing = this.getProjectConfig(projectKey);
    const updatedAt = new Date().toISOString();
    const nextDisplayName =
      patch.displayName !== undefined
        ? patch.displayName?.trim() || null
        : (existing?.displayName ?? null);
    const nextAdditionalDirectories =
      patch.additionalDirectories !== undefined
        ? Array.from(
            new Set(
              patch.additionalDirectories
                .map((directory) => directory.trim())
                .filter((directory) => directory.length > 0),
            ),
          )
        : (existing?.additionalDirectories ?? []);
    const next: ProjectConfig = {
      projectKey,
      displayName: nextDisplayName,
      additionalDirectories: nextAdditionalDirectories,
      instructions: patch.instructions ?? existing?.instructions ?? "",
      readRepoAgentsMd: patch.readRepoAgentsMd ?? existing?.readRepoAgentsMd ?? false,
      defaultModel: patch.defaultModel !== undefined ? patch.defaultModel : (existing?.defaultModel ?? null),
      defaultEffort: patch.defaultEffort !== undefined ? patch.defaultEffort : (existing?.defaultEffort ?? null),
      defaultMode: patch.defaultMode !== undefined ? patch.defaultMode : (existing?.defaultMode ?? null),
      updatedAt,
    };
    this.database
      .query(
        `INSERT INTO project_configs (project_key, display_name, additional_directories_json, instructions, read_repo_agents_md, default_model, default_effort, default_mode, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(project_key) DO UPDATE SET
           display_name = excluded.display_name,
           additional_directories_json = excluded.additional_directories_json,
           instructions = excluded.instructions,
           read_repo_agents_md = excluded.read_repo_agents_md,
           default_model = excluded.default_model,
           default_effort = excluded.default_effort,
           default_mode = excluded.default_mode,
           updated_at = excluded.updated_at`,
      )
      .run(
        next.projectKey,
        next.displayName,
        JSON.stringify(next.additionalDirectories),
        next.instructions,
        next.readRepoAgentsMd ? 1 : 0,
        next.defaultModel,
        next.defaultEffort,
        next.defaultMode,
        next.updatedAt,
      );
    return next;
  }

  listProjectConfigs(): ProjectConfig[] {
    const rows = this.database
      .query(
        `SELECT project_key, display_name, additional_directories_json, instructions, read_repo_agents_md, default_model, default_effort, default_mode, updated_at
         FROM project_configs
         ORDER BY updated_at DESC`,
      )
      .all() as Array<{
      project_key: string;
      display_name: string | null;
      additional_directories_json: string | null;
      instructions: string;
      read_repo_agents_md: number;
      default_model: string | null;
      default_effort: string | null;
      default_mode: string | null;
      updated_at: string;
    }>;
    return rows.map((row) => {
      let additionalDirectories: string[] = [];
      if (row.additional_directories_json) {
        try {
          const parsed = JSON.parse(row.additional_directories_json);
          if (Array.isArray(parsed)) {
            additionalDirectories = parsed.filter(
              (item): item is string => typeof item === "string" && item.trim().length > 0,
            );
          }
        } catch {
          additionalDirectories = [];
        }
      }
      return {
        projectKey: row.project_key,
        displayName: row.display_name?.trim() || null,
        additionalDirectories,
        instructions: row.instructions,
        readRepoAgentsMd: Boolean(row.read_repo_agents_md),
        defaultModel: row.default_model,
        defaultEffort: (row.default_effort as ReasoningEffort | null) ?? null,
        defaultMode: (row.default_mode as ExecutionMode | null) ?? null,
        updatedAt: row.updated_at,
      };
    });
  }

  listThreadTasks(threadId: string): ThreadTask[] {
    const rows = this.database
      .query(
        `SELECT id, thread_id, title, status, verify_command, last_evidence, created_at, updated_at
         FROM thread_tasks
         WHERE thread_id = ?
         ORDER BY created_at ASC`,
      )
      .all(threadId) as Array<{
      id: string;
      thread_id: string;
      title: string;
      status: string;
      verify_command: string | null;
      last_evidence: string | null;
      created_at: string;
      updated_at: string;
    }>;
    return rows.map((row) => ({
      id: row.id,
      threadId: row.thread_id,
      title: row.title,
      status: row.status as ThreadTaskStatus,
      verifyCommand: row.verify_command,
      lastEvidence: row.last_evidence,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    }));
  }

  createThreadTask(input: {
    threadId: string;
    title: string;
    verifyCommand?: string | null;
  }): ThreadTask {
    const trimmedTitle = input.title.trim();
    if (trimmedTitle.length === 0) {
      throw new Error("Task title is required");
    }
    const id = `task-${randomUUID()}`;
    const now = new Date().toISOString();
    const verifyCommand =
      input.verifyCommand && input.verifyCommand.trim().length > 0
        ? input.verifyCommand.trim()
        : null;
    this.database
      .query(
        `INSERT INTO thread_tasks (id, thread_id, title, status, verify_command, last_evidence, created_at, updated_at)
         VALUES (?, ?, ?, 'pending', ?, NULL, ?, ?)`,
      )
      .run(id, input.threadId, trimmedTitle, verifyCommand, now, now);
    return {
      id,
      threadId: input.threadId,
      title: trimmedTitle,
      status: "pending",
      verifyCommand,
      lastEvidence: null,
      createdAt: now,
      updatedAt: now,
    };
  }

  updateThreadTask(
    threadId: string,
    taskId: string,
    patch: {
      title?: string;
      status?: ThreadTaskStatus;
      verifyCommand?: string | null;
      lastEvidence?: string | null;
    },
  ): ThreadTask | null {
    const existing = this.listThreadTasks(threadId).find((task) => task.id === taskId);
    if (!existing) {
      return null;
    }
    const nextEvidence =
      patch.lastEvidence !== undefined
        ? (patch.lastEvidence && patch.lastEvidence.trim().length > 0
          ? patch.lastEvidence.trim()
          : null)
        : existing.lastEvidence;
    const nextStatus = patch.status ?? existing.status;
    if (nextStatus === "passed" && (!nextEvidence || nextEvidence.length === 0)) {
      throw new Error("Marking a task as passed requires non-empty verification evidence");
    }
    const nextTitle =
      patch.title !== undefined && patch.title.trim().length > 0
        ? patch.title.trim()
        : existing.title;
    const nextVerifyCommand =
      patch.verifyCommand !== undefined
        ? (patch.verifyCommand && patch.verifyCommand.trim().length > 0
          ? patch.verifyCommand.trim()
          : null)
        : existing.verifyCommand;
    const updatedAt = new Date().toISOString();
    this.database
      .query(
        `UPDATE thread_tasks
         SET title = ?, status = ?, verify_command = ?, last_evidence = ?, updated_at = ?
         WHERE id = ? AND thread_id = ?`,
      )
      .run(nextTitle, nextStatus, nextVerifyCommand, nextEvidence, updatedAt, taskId, threadId);
    return {
      id: existing.id,
      threadId: existing.threadId,
      title: nextTitle,
      status: nextStatus,
      verifyCommand: nextVerifyCommand,
      lastEvidence: nextEvidence,
      createdAt: existing.createdAt,
      updatedAt,
    };
  }

  deleteThreadTask(threadId: string, taskId: string): boolean {
    const result = this.database
      .query("DELETE FROM thread_tasks WHERE id = ? AND thread_id = ?")
      .run(taskId, threadId);
    return result.changes > 0;
  }

  replaceThreadTasks(
    threadId: string,
    items: Array<{
      title: string;
      status: ThreadTaskStatus;
      evidence?: string | null;
    }>,
  ): ThreadTask[] {
    const cleaned = items
      .map((item) => ({
        title: item.title.trim(),
        status: item.status,
        evidence: item.evidence && item.evidence.trim().length > 0 ? item.evidence.trim() : null,
      }))
      .filter((item) => item.title.length > 0)
      .slice(0, 12);
    const baseMs = Date.now();
    const persisted: ThreadTask[] = [];
    const transaction = this.database.transaction(() => {
      this.database.query("DELETE FROM thread_tasks WHERE thread_id = ?").run(threadId);
      const insertStatement = this.database.query(
        `INSERT INTO thread_tasks (id, thread_id, title, status, verify_command, last_evidence, created_at, updated_at)
         VALUES (?, ?, ?, ?, NULL, ?, ?, ?)`,
      );
      cleaned.forEach((item, index) => {
        const id = `task-${randomUUID()}`;
        const timestamp = new Date(baseMs + index).toISOString();
        const storedEvidence =
          item.status === "passed" && !item.evidence ? "Completed" : item.evidence;
        insertStatement.run(id, threadId, item.title, item.status, storedEvidence, timestamp, timestamp);
        persisted.push({
          id,
          threadId,
          title: item.title,
          status: item.status,
          verifyCommand: null,
          lastEvidence: storedEvidence,
          createdAt: timestamp,
          updatedAt: timestamp,
        });
      });
    });
    transaction();
    return persisted;
  }

  createTurnCheckpoint(input: {
    threadId: string;
    branchId: string;
    turnId: string;
    userNodeId: string;
    preSnapshotRef: string | null;
    promptText: string;
  }): TurnCheckpointRecord {
    const id = `ckpt-${randomUUID()}`;
    const createdAt = new Date().toISOString();
    this.database
      .query(
        `INSERT INTO turn_checkpoints
         (id, thread_id, branch_id, turn_id, user_node_id, assistant_node_id, pre_snapshot_ref, post_snapshot_ref, prompt_text, state, created_at)
         VALUES (?, ?, ?, ?, ?, NULL, ?, NULL, ?, 'active', ?)`,
      )
      .run(
        id,
        input.threadId,
        input.branchId,
        input.turnId,
        input.userNodeId,
        input.preSnapshotRef,
        input.promptText,
        createdAt,
      );
    return {
      id,
      threadId: input.threadId,
      branchId: input.branchId,
      turnId: input.turnId,
      userNodeId: input.userNodeId,
      assistantNodeId: null,
      preSnapshotRef: input.preSnapshotRef,
      postSnapshotRef: null,
      promptText: input.promptText,
      state: "active",
      createdAt,
    };
  }

  completeTurnCheckpoint(
    checkpointId: string,
    input: { assistantNodeId: string | null; postSnapshotRef: string | null },
  ): void {
    this.database
      .query(
        `UPDATE turn_checkpoints
         SET assistant_node_id = ?, post_snapshot_ref = ?
         WHERE id = ?`,
      )
      .run(input.assistantNodeId, input.postSnapshotRef, checkpointId);
  }

  listTurnCheckpoints(threadId: string, branchId: string): TurnCheckpointRecord[] {
    const rows = this.database
      .query(
        `SELECT * FROM turn_checkpoints
         WHERE thread_id = ? AND branch_id = ?
         ORDER BY created_at ASC`,
      )
      .all(threadId, branchId) as Array<{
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
    }>;
    return rows.map((row) => ({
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
    }));
  }

  undoLatestTurnCheckpoint(
    threadId: string,
    branchId: string,
    targetUserNodeId?: string,
  ): { checkpoint: TurnCheckpointRecord; undoneCount: number } | null {
    const checkpoints = this.listTurnCheckpoints(threadId, branchId);
    const active = checkpoints.filter((entry) => entry.state === "active");
    if (active.length === 0) {
      return null;
    }
    const targetIndex = targetUserNodeId
      ? active.findIndex((entry) => entry.userNodeId === targetUserNodeId)
      : active.length - 1;
    if (targetIndex < 0) {
      return null;
    }
    const targetCheckpoint = active[targetIndex]!;
    const allNodes = this.getBranchNodes(threadId, branchId, true);
    const startNodeIndex = allNodes.findIndex((node) => node.id === targetCheckpoint.userNodeId);
    const affectedNodeIds =
      startNodeIndex >= 0 ? allNodes.slice(startNodeIndex).map((node) => node.id) : [];

    const runUndo = this.database.transaction(() => {
      for (let index = targetIndex; index < active.length; index += 1) {
        const entry = active[index]!;
        this.database
          .query("UPDATE turn_checkpoints SET state = 'undone' WHERE id = ?")
          .run(entry.id);
      }
      for (const nodeId of affectedNodeIds) {
        this.database
          .query("UPDATE nodes SET undone_by_checkpoint_id = ? WHERE id = ? AND undone_by_checkpoint_id IS NULL")
          .run(targetCheckpoint.id, nodeId);
        this.database.query("DELETE FROM nodes_fts WHERE node_id = ?").run(nodeId);
      }
    });
    runUndo();
    return { checkpoint: { ...targetCheckpoint, state: "undone" }, undoneCount: affectedNodeIds.length };
  }

  redoLatestTurnCheckpoint(
    threadId: string,
    branchId: string,
  ): { checkpoint: TurnCheckpointRecord; restoredCount: number } | null {
    const checkpoints = this.listTurnCheckpoints(threadId, branchId);
    const undone = checkpoints.filter((entry) => entry.state === "undone");
    if (undone.length === 0) {
      return null;
    }
    const targetCheckpoint = undone[0]!;
    let restoredCount = 0;
    const runRedo = this.database.transaction(() => {
      const restoredRows = this.database
        .query(
          "SELECT id, thread_id, branch_id, search_text FROM nodes WHERE undone_by_checkpoint_id = ?",
        )
        .all(targetCheckpoint.id) as Array<{
        id: string;
        thread_id: string;
        branch_id: string;
        search_text: string;
      }>;
      this.database
        .query("UPDATE turn_checkpoints SET state = 'active' WHERE id = ?")
        .run(targetCheckpoint.id);
      const updateResult = this.database
        .query("UPDATE nodes SET undone_by_checkpoint_id = NULL WHERE undone_by_checkpoint_id = ?")
        .run(targetCheckpoint.id);
      restoredCount = updateResult.changes;
      for (const row of restoredRows) {
        if (row.search_text && row.search_text.trim().length > 0) {
          this.database.query("DELETE FROM nodes_fts WHERE node_id = ?").run(row.id);
          this.database
            .query(
              `INSERT INTO nodes_fts (node_id, thread_id, branch_id, search_text)
               VALUES (?, ?, ?, ?)`,
            )
            .run(row.id, row.thread_id, row.branch_id, row.search_text);
        }
      }
    });
    runRedo();
    return { checkpoint: { ...targetCheckpoint, state: "active" }, restoredCount };
  }

  private measureDatabaseBytes(): number {
    if (this.databasePath === ":memory:") {
      return 0;
    }
    let total = 0;
    for (const candidate of [
      this.databasePath,
      `${this.databasePath}-wal`,
      `${this.databasePath}-shm`,
    ]) {
      try {
        if (existsSync(candidate)) {
          total += statSync(candidate).size;
        }
      } catch {
        // Ignore transient stat failures on WAL/SHM sidecars.
      }
    }
    return total;
  }

  private mapScheduleRow(row: {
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
  }): ScheduleRecord {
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

  upsertSchedule(record: ScheduleRecord): void {
    this.database
      .query(
        `INSERT INTO schedules (
          id, thread_id, branch_id, kind, cron_expression, duration_seconds, next_fire_at,
          prompt, timer_condition, exact_timing, is_daemon, max_iterations, fired_count,
          status, execution_mode, profile_id, model, expires_at, last_run_at, last_outcome,
          last_error, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(id) DO UPDATE SET
          next_fire_at = excluded.next_fire_at,
          fired_count = excluded.fired_count,
          status = excluded.status,
          execution_mode = excluded.execution_mode,
          profile_id = excluded.profile_id,
          model = excluded.model,
          expires_at = excluded.expires_at,
          last_run_at = excluded.last_run_at,
          last_outcome = excluded.last_outcome,
          last_error = excluded.last_error,
          updated_at = excluded.updated_at`,
      )
      .run(
        record.id,
        record.threadId,
        record.branchId,
        record.kind,
        record.cronExpression,
        record.durationSeconds,
        record.nextFireAt,
        record.prompt,
        record.timerCondition,
        record.exactTiming ? 1 : 0,
        record.isDaemon ? 1 : 0,
        record.maxIterations,
        record.firedCount,
        record.status,
        record.executionMode,
        record.profileId,
        record.model,
        record.expiresAt,
        record.lastRunAt,
        record.lastOutcome,
        record.lastError,
        record.createdAt,
        record.updatedAt,
      );
  }

  getSchedule(id: string): ScheduleRecord | null {
    const row = this.database
      .query("SELECT * FROM schedules WHERE id = ?")
      .get(id) as Parameters<SqliteSessionStore["mapScheduleRow"]>[0] | null;
    return row ? this.mapScheduleRow(row) : null;
  }

  listSchedules(filter?: { threadId?: string; status?: ScheduleStatus }): ScheduleRecord[] {
    const clauses: string[] = [];
    const params: string[] = [];
    if (filter?.threadId) {
      clauses.push("thread_id = ?");
      params.push(filter.threadId);
    }
    if (filter?.status) {
      clauses.push("status = ?");
      params.push(filter.status);
    }
    const whereSql = clauses.length > 0 ? `WHERE ${clauses.join(" AND ")}` : "";
    const rows = this.database
      .query(`SELECT * FROM schedules ${whereSql} ORDER BY created_at ASC`)
      .all(...params) as Array<Parameters<SqliteSessionStore["mapScheduleRow"]>[0]>;
    return rows.map((row) => this.mapScheduleRow(row));
  }

  deleteSchedule(id: string): boolean {
    const result = this.database.query("DELETE FROM schedules WHERE id = ?").run(id);
    return result.changes > 0;
  }

  private mapGoalRunRow(row: {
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
  }): GoalRunRecord {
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

  upsertGoalRun(record: GoalRunRecord): void {
    this.database
      .query(
        `INSERT INTO goal_runs (
          id, thread_id, branch_id, goal, status, max_rounds, max_duration_minutes,
          max_budget_usd, spent_usd, ledger_json, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(id) DO UPDATE SET
          status = excluded.status,
          spent_usd = excluded.spent_usd,
          ledger_json = excluded.ledger_json,
          updated_at = excluded.updated_at`,
      )
      .run(
        record.id,
        record.threadId,
        record.branchId,
        record.goal,
        record.status,
        record.maxRounds,
        record.maxDurationMinutes,
        record.maxBudgetUsd,
        record.spentUsd,
        record.ledgerJson,
        record.createdAt,
        record.updatedAt,
      );
  }

  getLatestGoalRun(threadId: string): GoalRunRecord | null {
    const row = this.database
      .query("SELECT * FROM goal_runs WHERE thread_id = ? ORDER BY updated_at DESC LIMIT 1")
      .get(threadId) as Parameters<SqliteSessionStore["mapGoalRunRow"]>[0] | null;
    return row ? this.mapGoalRunRow(row) : null;
  }

  listActiveGoalRuns(): GoalRunRecord[] {
    const rows = this.database
      .query("SELECT * FROM goal_runs WHERE status = 'running' ORDER BY updated_at DESC")
      .all() as Array<Parameters<SqliteSessionStore["mapGoalRunRow"]>[0]>;
    return rows.map((row) => this.mapGoalRunRow(row));
  }

  listRunningOrPausedGoalRuns(): GoalRunRecord[] {
    const rows = this.database
      .query(
        "SELECT * FROM goal_runs WHERE status IN ('running', 'paused') ORDER BY updated_at DESC",
      )
      .all() as Array<Parameters<SqliteSessionStore["mapGoalRunRow"]>[0]>;
    return rows.map((row) => this.mapGoalRunRow(row));
  }

  reconcileInterruptedGoalRuns(): number {
    const rows = this.listActiveGoalRuns();
    if (rows.length === 0) {
      return 0;
    }
    const nowIso = new Date().toISOString();
    let updatedCount = 0;
    for (const record of rows) {
      let nextLedger: Record<string, unknown>;
      try {
        nextLedger = JSON.parse(record.ledgerJson) as Record<string, unknown>;
      } catch {
        nextLedger = {
          goal: record.goal,
          maxRounds: record.maxRounds,
          roundsRun: 0,
          rounds: [],
        };
      }
      nextLedger["status"] = "paused";
      nextLedger["reason"] = "Paused after daemon restart";
      nextLedger["updatedAt"] = nowIso;
      this.upsertGoalRun({
        ...record,
        status: "paused",
        ledgerJson: JSON.stringify(nextLedger),
        updatedAt: nowIso,
      });
      updatedCount += 1;
    }
    return updatedCount;
  }

  enqueuePendingWakeup(record: PendingWakeupRecord): void {
    this.database
      .query(
        `INSERT INTO pending_wakeups (id, thread_id, branch_id, source_label, message, created_at)
         VALUES (?, ?, ?, ?, ?, ?)`,
      )
      .run(
        record.id,
        record.threadId,
        record.branchId,
        record.sourceLabel,
        record.message,
        record.createdAt,
      );
  }

  takePendingWakeups(threadId: string, branchId: string): PendingWakeupRecord[] {
    const transaction = this.database.transaction(() => {
      const rows = this.database
        .query(
          `SELECT id, thread_id, branch_id, source_label, message, created_at
           FROM pending_wakeups
           WHERE thread_id = ? AND branch_id = ?
           ORDER BY created_at ASC`,
        )
        .all(threadId, branchId) as Array<{
        id: string;
        thread_id: string;
        branch_id: string;
        source_label: string;
        message: string;
        created_at: string;
      }>;
      if (rows.length > 0) {
        this.database
          .query("DELETE FROM pending_wakeups WHERE thread_id = ? AND branch_id = ?")
          .run(threadId, branchId);
      }
      return rows.map((row) => ({
        id: row.id,
        threadId: row.thread_id,
        branchId: row.branch_id,
        sourceLabel: row.source_label,
        message: row.message,
        createdAt: row.created_at,
      }));
    });
    return transaction();
  }

  listPendingWakeupScopes(): Array<{ threadId: string; branchId: string }> {
    const rows = this.database
      .query(
        "SELECT DISTINCT thread_id, branch_id FROM pending_wakeups ORDER BY thread_id ASC",
      )
      .all() as Array<{ thread_id: string; branch_id: string }>;
    return rows.map((row) => ({
      threadId: row.thread_id,
      branchId: row.branch_id,
    }));
  }

  upsertBackgroundTask(snapshot: PersistedBackgroundTaskRecord): void {
    this.database
      .query(
        `INSERT INTO background_tasks (
          id, kind, label, command, thread_id, branch_id, status, is_daemon,
          log_path, watch_pattern, exit_code, error, created_at, started_at, finished_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(id) DO UPDATE SET
          status = excluded.status,
          exit_code = excluded.exit_code,
          error = excluded.error,
          started_at = excluded.started_at,
          finished_at = excluded.finished_at`,
      )
      .run(
        snapshot.id,
        snapshot.kind,
        snapshot.label,
        snapshot.command ?? null,
        snapshot.threadId,
        snapshot.branchId,
        snapshot.status,
        snapshot.isDaemon ? 1 : 0,
        snapshot.logPath ?? null,
        snapshot.watchPattern ?? null,
        snapshot.exitCode ?? null,
        snapshot.error ?? null,
        snapshot.createdAt,
        snapshot.startedAt ?? null,
        snapshot.finishedAt ?? null,
      );
  }

  listBackgroundTasks(filter?: {
    threadId?: string;
    includeFinished?: boolean;
  }): PersistedBackgroundTaskRecord[] {
    const includeFinished = filter?.includeFinished ?? false;
    const conditions: string[] = [];
    const params: string[] = [];
    if (filter?.threadId) {
      conditions.push("thread_id = ?");
      params.push(filter.threadId);
    }
    if (!includeFinished) {
      conditions.push("status IN ('queued', 'running')");
    }
    const whereClause = conditions.length > 0 ? `WHERE ${conditions.join(" AND ")}` : "";
    const rows = this.database
      .query(`SELECT * FROM background_tasks ${whereClause} ORDER BY created_at ASC`)
      .all(...params) as Array<{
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
    }>;
    return rows.map((row) => ({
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
    }));
  }

  reconcileInterruptedBackgroundTasks(): number {
    const nowIso = new Date().toISOString();
    const result = this.database
      .query(
        `UPDATE background_tasks
         SET status = 'killed', error = 'Interrupted when daemon restarted', finished_at = ?
         WHERE status IN ('running', 'queued')`,
      )
      .run(nowIso);
    return Number(result.changes ?? 0);
  }

  compactStorage(): { beforeBytes: number; afterBytes: number } {
    const beforeBytes = this.measureDatabaseBytes();
    this.checkpoint();
    this.database.exec("VACUUM;");
    this.checkpoint();
    const afterBytes = this.measureDatabaseBytes();
    return { beforeBytes, afterBytes };
  }

  checkpoint(): void {
    this.database.exec("PRAGMA wal_checkpoint(TRUNCATE);");
  }

  close(): void {
    this.database.close();
  }
}
