import type { Database } from "bun:sqlite";
import type { ScheduleRecord, ScheduleStatus } from "../scheduler";
import {
  mapBackgroundTaskRow,
  mapGoalRunRow,
  mapPendingWakeupRow,
  mapScheduleRow,
} from "./codec";
import type {
  GoalRunRecord,
  PendingWakeupRecord,
  PersistedBackgroundTaskRecord,
  StoredBackgroundTaskRow,
  StoredGoalRunRow,
  StoredPendingWakeupRow,
  StoredScheduleRow,
} from "./types";

export class OpsRepo {
  constructor(private readonly database: Database) {}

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
      .get(id) as StoredScheduleRow | null;
    return row ? mapScheduleRow(row) : null;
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
      .all(...params) as StoredScheduleRow[];
    return rows.map(mapScheduleRow);
  }

  deleteSchedule(id: string): boolean {
    const result = this.database.query("DELETE FROM schedules WHERE id = ?").run(id);
    return result.changes > 0;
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
      .get(threadId) as StoredGoalRunRow | null;
    return row ? mapGoalRunRow(row) : null;
  }

  listActiveGoalRuns(): GoalRunRecord[] {
    const rows = this.database
      .query("SELECT * FROM goal_runs WHERE status = 'running' ORDER BY updated_at DESC")
      .all() as StoredGoalRunRow[];
    return rows.map(mapGoalRunRow);
  }

  listRunningOrPausedGoalRuns(): GoalRunRecord[] {
    const rows = this.database
      .query(
        "SELECT * FROM goal_runs WHERE status IN ('running', 'paused') ORDER BY updated_at DESC",
      )
      .all() as StoredGoalRunRow[];
    return rows.map(mapGoalRunRow);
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
        .all(threadId, branchId) as StoredPendingWakeupRow[];
      if (rows.length > 0) {
        this.database
          .query("DELETE FROM pending_wakeups WHERE thread_id = ? AND branch_id = ?")
          .run(threadId, branchId);
      }
      return rows.map(mapPendingWakeupRow);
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
      .all(...params) as StoredBackgroundTaskRow[];
    return rows.map(mapBackgroundTaskRow);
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
}
