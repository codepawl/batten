import type { Database } from "bun:sqlite";

export const SCHEMA_VERSION = 2;

const ALLOWED_PRAGMAS = new Set([
  "journal_mode",
  "synchronous",
  "temp_store",
  "cache_size",
  "mmap_size",
  "busy_timeout",
  "foreign_keys",
]);

export function configurePragmas(database: Database): void {
  database.exec("PRAGMA journal_mode = WAL;");
  database.exec("PRAGMA synchronous = NORMAL;");
  database.exec("PRAGMA temp_store = MEMORY;");
  database.exec("PRAGMA cache_size = -8000;");
  database.exec("PRAGMA mmap_size = 67108864;");
  database.exec("PRAGMA busy_timeout = 5000;");
  database.exec("PRAGMA foreign_keys = ON;");
}

export function getPragmaValue(database: Database, pragmaName: string): unknown {
  if (!ALLOWED_PRAGMAS.has(pragmaName)) {
    throw new Error(`Unsupported pragma lookup: ${pragmaName}`);
  }
  const row = database.query(`PRAGMA ${pragmaName};`).get() as Record<string, unknown> | null;
  if (!row) {
    return null;
  }
  return row[pragmaName] ?? Object.values(row)[0] ?? null;
}

function listColumnNames(database: Database, tableName: string): Set<string> {
  const columns = database
    .query(`PRAGMA table_info(${tableName})`)
    .all() as Array<{ name: string }>;
  return new Set(columns.map((column) => column.name));
}

function ensureColumns(
  database: Database,
  tableName: string,
  migrations: ReadonlyArray<readonly [columnName: string, columnDef: string]>,
): void {
  const existing = listColumnNames(database, tableName);
  for (const [columnName, columnDef] of migrations) {
    if (!existing.has(columnName)) {
      database.exec(`ALTER TABLE ${tableName} ADD COLUMN ${columnName} ${columnDef};`);
    }
  }
}

export function initializeSchema(database: Database): void {
  const versionRow = database.query("PRAGMA user_version;").get() as { user_version?: number } | null;
  const currentVersion = Number(versionRow?.user_version ?? 0);
  if (currentVersion >= SCHEMA_VERSION) {
    return;
  }

  // Note: schedules, goal_runs, pending_wakeups, and background_tasks intentionally omit
  // REFERENCES threads(id) ON DELETE CASCADE because existing tests insert synthetic threadIds
  // (e.g. "t-bg") without a parent threads row while PRAGMA foreign_keys = ON. Orphan cleanup
  // is handled explicitly inside deleteThread().
  database.exec(`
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
      payload_data BLOB NOT NULL,
      undone_by_checkpoint_id TEXT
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

    CREATE TABLE IF NOT EXISTS audit_runs (
      id TEXT PRIMARY KEY,
      thread_id TEXT,
      working_directory TEXT NOT NULL,
      status TEXT NOT NULL,
      lenses_json TEXT NOT NULL,
      driver_profile_id TEXT NOT NULL,
      model TEXT NOT NULL,
      snapshot_json TEXT,
      post_snapshot_json TEXT,
      shards_json TEXT NOT NULL DEFAULT '[]',
      waves_json TEXT NOT NULL DEFAULT '[]',
      rejected_findings_count INTEGER NOT NULL DEFAULT 0,
      total_cost_usd REAL NOT NULL DEFAULT 0,
      error TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      completed_at TEXT
    );

    CREATE INDEX IF NOT EXISTS index_audit_runs_workdir
      ON audit_runs(working_directory, created_at);

    CREATE INDEX IF NOT EXISTS index_audit_runs_thread
      ON audit_runs(thread_id, created_at);

    CREATE TABLE IF NOT EXISTS audit_findings (
      id TEXT PRIMARY KEY,
      run_id TEXT NOT NULL REFERENCES audit_runs(id) ON DELETE CASCADE,
      thread_id TEXT,
      source TEXT NOT NULL,
      lens TEXT NOT NULL,
      priority TEXT NOT NULL,
      status TEXT NOT NULL,
      selected INTEGER NOT NULL DEFAULT 1,
      root_cause_key TEXT NOT NULL,
      title TEXT NOT NULL,
      description TEXT NOT NULL,
      file TEXT NOT NULL,
      line INTEGER NOT NULL,
      line_end INTEGER,
      snippet TEXT NOT NULL DEFAULT '',
      owned_paths_json TEXT NOT NULL DEFAULT '[]',
      evidence_verified INTEGER NOT NULL DEFAULT 1,
      merged_count INTEGER NOT NULL DEFAULT 1,
      lenses_json TEXT NOT NULL DEFAULT '[]',
      reported_by_json TEXT NOT NULL DEFAULT '[]',
      swarm_id TEXT,
      wave_index INTEGER,
      reopened_reason TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS index_audit_findings_run
      ON audit_findings(run_id, priority, status, file, line);

    CREATE INDEX IF NOT EXISTS index_audit_findings_root_cause
      ON audit_findings(run_id, root_cause_key);
  `);

  // Idempotent column upgrades for pre-versioned existing databases.
  ensureColumns(database, "schedules", [
    ["execution_mode", "TEXT NOT NULL DEFAULT 'in_thread'"],
    ["profile_id", "TEXT"],
    ["model", "TEXT"],
    ["expires_at", "TEXT"],
    ["last_run_at", "TEXT"],
    ["last_outcome", "TEXT"],
    ["last_error", "TEXT"],
  ]);

  ensureColumns(database, "threads", [
    ["pinned", "INTEGER NOT NULL DEFAULT 0"],
    ["archived", "INTEGER NOT NULL DEFAULT 0"],
    ["last_profile_id", "TEXT"],
    ["last_model", "TEXT"],
    ["last_effort", "TEXT"],
    ["previous_profile_id", "TEXT"],
    ["previous_model", "TEXT"],
    ["previous_effort", "TEXT"],
  ]);

  ensureColumns(database, "nodes", [
    ["undone_by_checkpoint_id", "TEXT"],
  ]);

  ensureColumns(database, "project_configs", [
    ["display_name", "TEXT"],
    ["additional_directories_json", "TEXT NOT NULL DEFAULT '[]'"],
  ]);

  database.exec(`PRAGMA user_version = ${SCHEMA_VERSION};`);
}
