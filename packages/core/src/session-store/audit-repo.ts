import type { Database } from "bun:sqlite";
import { randomUUID } from "node:crypto";
import type {
  AuditFindingRecord,
  AuditFindingStatus,
  AuditRunCounts,
  AuditRunRecord,
  AuditRunStatus,
} from "@batten/protocol";
import {
  createEmptyAuditRunCounts,
  mapAuditFindingRow,
  mapAuditRunCountsRow,
  mapAuditRunRow,
} from "./codec";
import type {
  CreateAuditRunInput,
  ListAuditFindingsFilter,
  ListAuditRunsFilter,
  ReconcileInterruptedAuditsResult,
  StoredAuditFindingRow,
  StoredAuditRunCountsRow,
  StoredAuditRunRow,
  TransitionAuditFindingsInput,
  UpdateAuditFindingPatch,
  UpdateAuditRunPatch,
  UpsertAuditFindingInput,
} from "./types";

const INTERRUPTED_AUDIT_MESSAGE = "Interrupted when daemon restarted";
const PRIORITY_ORDER_SQL =
  "CASE priority WHEN 'P0' THEN 0 WHEN 'P1' THEN 1 WHEN 'P2' THEN 2 ELSE 3 END ASC, file ASC, line ASC, created_at ASC";

const SLASH_TRIM_WORKDIR_SQL = "RTRIM(REPLACE(working_directory, '\\', '/'), '/')";
const NORMALIZED_WORKDIR_SQL = `(CASE
  WHEN SUBSTR(${SLASH_TRIM_WORKDIR_SQL}, 2, 1) = ':'
  THEN LOWER(SUBSTR(${SLASH_TRIM_WORKDIR_SQL}, 1, 1)) || SUBSTR(${SLASH_TRIM_WORKDIR_SQL}, 2)
  WHEN ${SLASH_TRIM_WORKDIR_SQL} = '' THEN '/'
  ELSE ${SLASH_TRIM_WORKDIR_SQL}
END)`;

function normalizeWorkingDirectoryKey(raw: string): string {
  const forwardSlashed = raw.trim().replace(/\\/g, "/");
  const stripped = forwardSlashed.replace(/\/+$/, "");
  if (stripped.length === 0 && forwardSlashed.startsWith("/")) {
    return "/";
  }
  if (/^[A-Za-z]:/.test(stripped)) {
    return `${stripped[0]!.toLowerCase()}${stripped.slice(1)}`;
  }
  return stripped;
}

function toArray<T>(value: T | T[] | undefined): T[] {
  if (value === undefined) {
    return [];
  }
  return Array.isArray(value) ? value : [value];
}

function buildPlaceholders(count: number): string {
  return Array.from({ length: count }, () => "?").join(", ");
}

function isTerminalStatus(status: AuditFindingStatus): boolean {
  return status === "verified" || status === "wont_fix";
}

function resolveSelectionPatch(
  existingStatus: AuditFindingStatus,
  existingSelected: boolean,
  patch: UpdateAuditFindingPatch,
): { status: AuditFindingStatus; selected: boolean } {
  if (patch.status !== undefined && patch.selected !== undefined) {
    return { status: patch.status, selected: patch.selected };
  }
  if (patch.status !== undefined) {
    let nextSelected = existingSelected;
    if (patch.status === "skipped" || patch.status === "wont_fix") {
      nextSelected = false;
    } else if (patch.status === "open" || patch.status === "reopened") {
      nextSelected = true;
    }
    return { status: patch.status, selected: nextSelected };
  }
  if (patch.selected !== undefined) {
    if (isTerminalStatus(existingStatus) || existingStatus === "fixing") {
      return { status: existingStatus, selected: existingSelected };
    }
    if (!patch.selected) {
      const nextStatus =
        existingStatus === "open" || existingStatus === "reopened" ? "skipped" : existingStatus;
      return { status: nextStatus, selected: false };
    }
    return { status: existingStatus === "skipped" ? "open" : existingStatus, selected: true };
  }
  return { status: existingStatus, selected: existingSelected };
}

export class AuditRepo {
  constructor(private readonly database: Database) {}

  private getCountsForRunIds(runIds: string[]): Map<string, AuditRunCounts> {
    const result = new Map<string, AuditRunCounts>();
    if (runIds.length === 0) {
      return result;
    }
    const placeholders = buildPlaceholders(runIds.length);
    const rows = this.database
      .query(
        `SELECT run_id, COUNT(*) AS total,
           COALESCE(SUM(CASE WHEN status = 'open' THEN 1 ELSE 0 END), 0) AS open_count,
           COALESCE(SUM(CASE WHEN status = 'skipped' THEN 1 ELSE 0 END), 0) AS skipped_count,
           COALESCE(SUM(CASE WHEN status = 'fixing' THEN 1 ELSE 0 END), 0) AS fixing_count,
           COALESCE(SUM(CASE WHEN status = 'verified' THEN 1 ELSE 0 END), 0) AS verified_count,
           COALESCE(SUM(CASE WHEN status = 'reopened' THEN 1 ELSE 0 END), 0) AS reopened_count,
           COALESCE(SUM(CASE WHEN status = 'wont_fix' THEN 1 ELSE 0 END), 0) AS wont_fix_count,
           COALESCE(SUM(CASE WHEN priority = 'P0' THEN 1 ELSE 0 END), 0) AS p0_count,
           COALESCE(SUM(CASE WHEN priority = 'P1' THEN 1 ELSE 0 END), 0) AS p1_count,
           COALESCE(SUM(CASE WHEN priority = 'P2' THEN 1 ELSE 0 END), 0) AS p2_count,
           COALESCE(SUM(CASE WHEN priority = 'P3' THEN 1 ELSE 0 END), 0) AS p3_count
         FROM audit_findings WHERE run_id IN (${placeholders}) GROUP BY run_id`,
      )
      .all(...runIds) as StoredAuditRunCountsRow[];
    for (const row of rows) {
      result.set(row.run_id, mapAuditRunCountsRow(row));
    }
    return result;
  }

  private fetchFindingsByIdsOrdered(runId: string, ids: string[]): AuditFindingRecord[] {
    if (ids.length === 0) {
      return [];
    }
    const placeholders = buildPlaceholders(ids.length);
    const rows = this.database
      .query(
        `SELECT * FROM audit_findings WHERE run_id = ? AND id IN (${placeholders}) ORDER BY ${PRIORITY_ORDER_SQL}`,
      )
      .all(runId, ...ids) as StoredAuditFindingRow[];
    return rows.map(mapAuditFindingRow);
  }

  createAuditRun(input: CreateAuditRunInput): AuditRunRecord {
    const id = input.id ?? `audit-${randomUUID()}`;
    const now = new Date().toISOString();
    const createdAt = input.createdAt ?? now;
    const updatedAt = input.updatedAt ?? createdAt;
    const status: AuditRunStatus = input.status ?? "snapshotting";
    const threadId = input.threadId ?? null;
    const snapshot = input.snapshot ?? null;
    const postSnapshot = input.postSnapshot ?? null;
    const shards = input.shards ?? [];
    const waves = input.waves ?? [];
    const rejectedFindingsCount = input.rejectedFindingsCount ?? 0;
    const totalCostUsd = input.totalCostUsd ?? 0;
    const error = input.error ?? null;
    const completedAt = input.completedAt ?? null;

    this.database
      .query(
        `INSERT INTO audit_runs (
          id, thread_id, working_directory, status, lenses_json, driver_profile_id, model,
          snapshot_json, post_snapshot_json, shards_json, waves_json,
          rejected_findings_count, total_cost_usd, error, created_at, updated_at, completed_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        id, threadId, input.workingDirectory, status, JSON.stringify(input.lenses),
        input.driverProfileId, input.model, snapshot ? JSON.stringify(snapshot) : null,
        postSnapshot ? JSON.stringify(postSnapshot) : null, JSON.stringify(shards),
        JSON.stringify(waves), rejectedFindingsCount, totalCostUsd, error,
        createdAt, updatedAt, completedAt,
      );

    return {
      id,
      threadId,
      workingDirectory: input.workingDirectory,
      status,
      lenses: [...input.lenses],
      driverProfileId: input.driverProfileId,
      model: input.model,
      snapshot,
      postSnapshot,
      shards,
      waves,
      counts: createEmptyAuditRunCounts(),
      rejectedFindingsCount,
      totalCostUsd,
      error,
      createdAt,
      updatedAt,
      completedAt,
    };
  }

  getAuditRun(runId: string): AuditRunRecord | null {
    const row = this.database
      .query("SELECT * FROM audit_runs WHERE id = ?")
      .get(runId) as StoredAuditRunRow | null;
    if (!row) {
      return null;
    }
    const counts = this.getCountsForRunIds([runId]).get(runId);
    return mapAuditRunRow(row, counts);
  }

  updateAuditRun(runId: string, patch: UpdateAuditRunPatch): AuditRunRecord | null {
    const existing = this.database
      .query("SELECT * FROM audit_runs WHERE id = ?")
      .get(runId) as StoredAuditRunRow | null;
    if (!existing) {
      return null;
    }
    const updatedAt = new Date().toISOString();
    const nextSnapshotJson =
      patch.snapshot !== undefined
        ? (patch.snapshot ? JSON.stringify(patch.snapshot) : null)
        : existing.snapshot_json;
    const nextPostSnapshotJson =
      patch.postSnapshot !== undefined
        ? (patch.postSnapshot ? JSON.stringify(patch.postSnapshot) : null)
        : existing.post_snapshot_json;

    this.database
      .query(
        `UPDATE audit_runs
         SET thread_id = ?, status = ?, lenses_json = ?, driver_profile_id = ?, model = ?,
             snapshot_json = ?, post_snapshot_json = ?, shards_json = ?, waves_json = ?,
             rejected_findings_count = ?, total_cost_usd = ?, error = ?,
             updated_at = ?, completed_at = ?
         WHERE id = ?`,
      )
      .run(
        patch.threadId !== undefined ? patch.threadId : existing.thread_id,
        patch.status ?? (existing.status as AuditRunStatus),
        patch.lenses !== undefined ? JSON.stringify(patch.lenses) : existing.lenses_json,
        patch.driverProfileId ?? existing.driver_profile_id,
        patch.model ?? existing.model,
        nextSnapshotJson,
        nextPostSnapshotJson,
        patch.shards !== undefined ? JSON.stringify(patch.shards) : existing.shards_json,
        patch.waves !== undefined ? JSON.stringify(patch.waves) : existing.waves_json,
        patch.rejectedFindingsCount ?? existing.rejected_findings_count,
        patch.totalCostUsd ?? existing.total_cost_usd,
        patch.error !== undefined ? patch.error : existing.error,
        updatedAt,
        patch.completedAt !== undefined ? patch.completedAt : existing.completed_at,
        runId,
      );

    return this.getAuditRun(runId);
  }

  listAuditRuns(filter?: ListAuditRunsFilter): AuditRunRecord[] {
    const clauses: string[] = [];
    const params: Array<string | number> = [];
    const threadId = filter?.threadId?.trim() || undefined;
    const rawWorkdir = filter?.workingDirectory?.trim() || undefined;
    const normalizedWorkdir = rawWorkdir ? normalizeWorkingDirectoryKey(rawWorkdir) : undefined;

    if (threadId && normalizedWorkdir) {
      if (filter?.scope === "project") {
        clauses.push(`(thread_id = ? OR ${NORMALIZED_WORKDIR_SQL} = ?)`);
      } else {
        clauses.push(`thread_id = ? AND ${NORMALIZED_WORKDIR_SQL} = ?`);
      }
      params.push(threadId, normalizedWorkdir);
    } else if (threadId) {
      clauses.push("thread_id = ?");
      params.push(threadId);
    } else if (normalizedWorkdir) {
      clauses.push(`${NORMALIZED_WORKDIR_SQL} = ?`);
      params.push(normalizedWorkdir);
    }

    if (filter?.status) {
      clauses.push("status = ?");
      params.push(filter.status);
    }
    const whereSql = clauses.length > 0 ? `WHERE ${clauses.join(" AND ")}` : "";
    let limitSql = "";
    if (filter?.limit !== undefined && Number.isFinite(filter.limit) && filter.limit > 0) {
      limitSql = " LIMIT ?";
      params.push(Math.floor(filter.limit));
    }
    const rows = this.database
      .query(`SELECT * FROM audit_runs ${whereSql} ORDER BY created_at DESC, rowid DESC${limitSql}`)
      .all(...params) as StoredAuditRunRow[];
    if (rows.length === 0) {
      return [];
    }
    const countsMap = this.getCountsForRunIds(rows.map((row) => row.id));
    return rows.map((row) => mapAuditRunRow(row, countsMap.get(row.id)));
  }

  deleteAuditRun(runId: string): boolean {
    const result = this.database.query("DELETE FROM audit_runs WHERE id = ?").run(runId);
    return result.changes > 0;
  }

  upsertAuditFindings(findings: UpsertAuditFindingInput[]): AuditFindingRecord[] {
    if (findings.length === 0) {
      return [];
    }
    const ids: string[] = [];
    const transaction = this.database.transaction(() => {
      const statement = this.database.query(
        `INSERT INTO audit_findings (
          id, run_id, thread_id, source, lens, priority, status, selected,
          root_cause_key, title, description, file, line, line_end, snippet,
          owned_paths_json, evidence_verified, merged_count, lenses_json, reported_by_json,
          swarm_id, wave_index, reopened_reason, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(id) DO UPDATE SET
          thread_id = excluded.thread_id, source = excluded.source, lens = excluded.lens,
          priority = excluded.priority, status = excluded.status, selected = excluded.selected,
          root_cause_key = excluded.root_cause_key, title = excluded.title,
          description = excluded.description, file = excluded.file, line = excluded.line,
          line_end = excluded.line_end, snippet = excluded.snippet,
          owned_paths_json = excluded.owned_paths_json,
          evidence_verified = excluded.evidence_verified,
          merged_count = excluded.merged_count, lenses_json = excluded.lenses_json,
          reported_by_json = excluded.reported_by_json, swarm_id = excluded.swarm_id,
          wave_index = excluded.wave_index, reopened_reason = excluded.reopened_reason,
          updated_at = excluded.updated_at`,
      );
      const now = new Date().toISOString();
      for (const item of findings) {
        const id = item.id ?? `finding-${randomUUID()}`;
        const status: AuditFindingStatus =
          item.status ?? (item.selected === false ? "skipped" : "open");
        const selected = item.selected ?? (status !== "skipped" && status !== "wont_fix");
        const ownedPaths =
          item.ownedPaths && item.ownedPaths.length > 0 ? item.ownedPaths : [item.file];
        const lenses = item.lenses && item.lenses.length > 0 ? item.lenses : [item.lens];
        const createdAt = item.createdAt ?? now;
        const updatedAt = item.updatedAt ?? createdAt;

        statement.run(
          id, item.runId, item.threadId ?? null, item.source, item.lens, item.priority,
          status, selected ? 1 : 0, item.rootCauseKey, item.title, item.description,
          item.file, item.line, item.lineEnd ?? null, item.snippet ?? "",
          JSON.stringify(ownedPaths), (item.evidenceVerified ?? true) ? 1 : 0,
          item.mergedCount ?? 1, JSON.stringify(lenses), JSON.stringify(item.reportedBy ?? []),
          item.swarmId ?? null, item.waveIndex ?? null, item.reopenedReason ?? null,
          createdAt, updatedAt,
        );
        ids.push(id);
      }
    });
    transaction();

    const placeholders = buildPlaceholders(ids.length);
    const rows = this.database
      .query(`SELECT * FROM audit_findings WHERE id IN (${placeholders})`)
      .all(...ids) as StoredAuditFindingRow[];
    const byId = new Map(rows.map((row) => [row.id, mapAuditFindingRow(row)]));
    return ids
      .map((id) => byId.get(id))
      .filter((record): record is AuditFindingRecord => record !== undefined);
  }

  listAuditFindings(runId: string, filter?: ListAuditFindingsFilter): AuditFindingRecord[] {
    const clauses: string[] = ["run_id = ?"];
    const params: Array<string | number> = [runId];
    const statuses = toArray(filter?.status);
    if (statuses.length > 0) {
      clauses.push(`status IN (${buildPlaceholders(statuses.length)})`);
      params.push(...statuses);
    }
    const priorities = toArray(filter?.priority);
    if (priorities.length > 0) {
      clauses.push(`priority IN (${buildPlaceholders(priorities.length)})`);
      params.push(...priorities);
    }
    const lenses = toArray(filter?.lens);
    if (lenses.length > 0) {
      clauses.push(`lens IN (${buildPlaceholders(lenses.length)})`);
      params.push(...lenses);
    }
    if (filter?.selected !== undefined) {
      clauses.push("selected = ?");
      params.push(filter.selected ? 1 : 0);
    }
    const rows = this.database
      .query(`SELECT * FROM audit_findings WHERE ${clauses.join(" AND ")} ORDER BY ${PRIORITY_ORDER_SQL}`)
      .all(...params) as StoredAuditFindingRow[];
    return rows.map(mapAuditFindingRow);
  }

  getAuditFinding(findingId: string, runId?: string): AuditFindingRecord | null {
    const row = (
      runId !== undefined
        ? this.database
            .query("SELECT * FROM audit_findings WHERE id = ? AND run_id = ?")
            .get(findingId, runId)
        : this.database.query("SELECT * FROM audit_findings WHERE id = ?").get(findingId)
    ) as StoredAuditFindingRow | null;
    return row ? mapAuditFindingRow(row) : null;
  }

  updateAuditFinding(
    findingId: string,
    patch: UpdateAuditFindingPatch,
    runId?: string,
  ): AuditFindingRecord | null {
    const existing = this.getAuditFinding(findingId, runId);
    if (!existing) {
      return null;
    }
    const resolved = resolveSelectionPatch(existing.status, existing.selected, patch);
    const nextPriority = patch.priority ?? existing.priority;
    const nextSwarmId = patch.swarmId !== undefined ? patch.swarmId : existing.swarmId;
    const nextWaveIndex = patch.waveIndex !== undefined ? patch.waveIndex : existing.waveIndex;
    const clearsReopen =
      resolved.status === "verified" || resolved.status === "fixing" || resolved.status === "open";
    const nextReopenedReason =
      patch.reopenedReason !== undefined
        ? patch.reopenedReason
        : clearsReopen
          ? null
          : existing.reopenedReason;
    const nextDescription = patch.description ?? existing.description;
    const nextOwnedPaths = patch.ownedPaths ?? existing.ownedPaths;
    const updatedAt = new Date().toISOString();

    this.database
      .query(
        `UPDATE audit_findings
         SET status = ?, selected = ?, priority = ?, swarm_id = ?, wave_index = ?,
             reopened_reason = ?, description = ?, owned_paths_json = ?, updated_at = ?
         WHERE id = ?`,
      )
      .run(
        resolved.status, resolved.selected ? 1 : 0, nextPriority, nextSwarmId, nextWaveIndex,
        nextReopenedReason, nextDescription, JSON.stringify(nextOwnedPaths), updatedAt, existing.id,
      );

    return {
      ...existing,
      status: resolved.status,
      selected: resolved.selected,
      priority: nextPriority,
      swarmId: nextSwarmId,
      waveIndex: nextWaveIndex,
      reopenedReason: nextReopenedReason,
      description: nextDescription,
      ownedPaths: nextOwnedPaths,
      updatedAt,
    };
  }

  bulkSelectAuditFindings(
    runId: string,
    findingIds: string[],
    selected: boolean,
  ): AuditFindingRecord[] {
    if (findingIds.length === 0) {
      return [];
    }
    const uniqueIds = Array.from(new Set(findingIds));
    const placeholders = buildPlaceholders(uniqueIds.length);
    const updatedAt = new Date().toISOString();

    const transaction = this.database.transaction(() => {
      const rows = this.database
        .query(`SELECT * FROM audit_findings WHERE run_id = ? AND id IN (${placeholders})`)
        .all(runId, ...uniqueIds) as StoredAuditFindingRow[];
      const updateStatement = this.database.query(
        `UPDATE audit_findings SET status = ?, selected = ?, updated_at = ? WHERE id = ? AND run_id = ?`,
      );
      for (const row of rows) {
        const existingStatus = row.status as AuditFindingStatus;
        const existingSelected = row.selected === 1;
        const resolved = resolveSelectionPatch(existingStatus, existingSelected, { selected });
        if (resolved.status !== existingStatus || resolved.selected !== existingSelected) {
          updateStatement.run(
            resolved.status, resolved.selected ? 1 : 0, updatedAt, row.id, runId,
          );
        }
      }
    });
    transaction();
    return this.fetchFindingsByIdsOrdered(runId, uniqueIds);
  }

  transitionAuditFindingsStatus(
    runId: string,
    findingIds: string[],
    input: TransitionAuditFindingsInput,
  ): AuditFindingRecord[] {
    if (findingIds.length === 0) {
      return [];
    }
    const uniqueIds = Array.from(new Set(findingIds));
    const placeholders = buildPlaceholders(uniqueIds.length);
    const updatedAt = new Date().toISOString();

    const transaction = this.database.transaction(() => {
      const rows = this.database
        .query(`SELECT * FROM audit_findings WHERE run_id = ? AND id IN (${placeholders})`)
        .all(runId, ...uniqueIds) as StoredAuditFindingRow[];
      const updateStatement = this.database.query(
        `UPDATE audit_findings
         SET status = ?, selected = ?, swarm_id = ?, wave_index = ?, reopened_reason = ?, updated_at = ?
         WHERE id = ? AND run_id = ?`,
      );
      const clearsReopen =
        input.status === "verified" || input.status === "fixing" || input.status === "open";
      for (const row of rows) {
        const nextSelected =
          input.selected !== undefined
            ? input.selected
            : input.status === "skipped" || input.status === "wont_fix"
              ? false
              : input.status === "open" || input.status === "reopened"
                ? true
                : row.selected === 1;
        const nextSwarmId = input.swarmId !== undefined ? input.swarmId : row.swarm_id;
        const nextWaveIndex = input.waveIndex !== undefined ? input.waveIndex : row.wave_index;
        const nextReopenedReason =
          input.reopenedReason !== undefined
            ? input.reopenedReason
            : clearsReopen
              ? null
              : row.reopened_reason;

        updateStatement.run(
          input.status, nextSelected ? 1 : 0, nextSwarmId, nextWaveIndex,
          nextReopenedReason, updatedAt, row.id, runId,
        );
      }
    });
    transaction();
    return this.fetchFindingsByIdsOrdered(runId, uniqueIds);
  }

  reconcileInterruptedAudits(): ReconcileInterruptedAuditsResult {
    const nowIso = new Date().toISOString();
    let runs = 0;
    let findings = 0;
    const transaction = this.database.transaction(() => {
      const runsResult = this.database
        .query(
          `UPDATE audit_runs
           SET status = 'failed', error = ?, completed_at = ?, updated_at = ?
           WHERE status IN ('snapshotting', 'auditing', 'synthesizing', 'remediating')`,
        )
        .run(INTERRUPTED_AUDIT_MESSAGE, nowIso, nowIso);
      runs = Number(runsResult.changes ?? 0);

      const findingsResult = this.database
        .query(
          `UPDATE audit_findings
           SET status = 'reopened', reopened_reason = ?, updated_at = ?
           WHERE status = 'fixing'`,
        )
        .run(INTERRUPTED_AUDIT_MESSAGE, nowIso);
      findings = Number(findingsResult.changes ?? 0);
    });
    transaction();
    return { runs, findings };
  }
}
