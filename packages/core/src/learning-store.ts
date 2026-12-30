import { randomUUID } from "node:crypto";
import type { Database } from "bun:sqlite";
import { executeAutoDreamConsolidation } from "./learning-dream";
import {
  escapeLearningFtsTokens,
  formatLearnedContextBlock,
  mapLearningRow,
  normalizeLearningKey,
  validateLessonText,
  type AutoDreamOptions,
  type AutoDreamReport,
  type LearningEntry,
  type LearningLedgerRecord,
  type LearningStatus,
  type RecallForTurnInput,
  type RecallForTurnResult,
  type RecordLessonInput,
  type RecordLessonResult,
  type StoredLearningRow,
  type StoredLedgerRow,
} from "./learning-types";
import { scrubSecrets } from "./secret-scrubber";
import type { SqliteSessionStore } from "./sqlite-session-store";

export type {
  AutoDreamChangeItem,
  AutoDreamOptions,
  AutoDreamReport,
  LearningEntry,
  LearningKind,
  LearningLedgerRecord,
  LearningProvenance,
  LearningStatus,
  RecallForTurnInput,
  RecallForTurnResult,
  RecordLessonInput,
  RecordLessonResult,
} from "./learning-types";

const DEFAULT_MAX_RECALL_CHARS = 1_800;
const DEFAULT_MAX_RECALL_ENTRIES = 3;
const MAX_TITLE_CHARS = 140;
const MAX_CONTENT_CHARS = 900;

export class LearningEngine {
  private readonly db: Database;

  constructor(store: SqliteSessionStore) {
    this.db = store.getDatabase();
  }

  private getEntryById(id: string): LearningEntry | null {
    const row = this.db
      .query("SELECT * FROM learning_entries WHERE id = ?")
      .get(id) as StoredLearningRow | null;
    return row ? mapLearningRow(row) : null;
  }

  private syncFts(entry: LearningEntry): void {
    this.db.query("DELETE FROM learning_entries_fts WHERE entry_id = ?").run(entry.id);
    if (entry.status === "archived") {
      return;
    }
    this.db
      .query(
        `INSERT INTO learning_entries_fts (entry_id, project_key, title, content, failure_signature)
         VALUES (?, ?, ?, ?, ?)`,
      )
      .run(entry.id, entry.projectKey, entry.title, entry.content, entry.failureSignature);
  }

  private appendLedger(
    entryId: string,
    action: string,
    before: LearningEntry | null,
    after: LearningEntry | null,
    reason: string,
  ): string {
    const ledgerId = `ldg-${randomUUID().slice(0, 12)}`;
    this.db
      .query(
        `INSERT INTO learning_ledger (id, entry_id, action, before_json, after_json, reason, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        ledgerId,
        entryId,
        action,
        before ? JSON.stringify(before) : null,
        after ? JSON.stringify(after) : null,
        reason,
        new Date().toISOString(),
      );
    return ledgerId;
  }

  private persistEntry(entry: LearningEntry): void {
    this.db
      .query(
        `INSERT INTO learning_entries (
           id, project_key, kind, failure_signature, title, content, provenance,
           helpful_count, harmful_count, session_ids_json, status, created_at, updated_at, last_used_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET
           kind = excluded.kind,
           failure_signature = excluded.failure_signature,
           title = excluded.title,
           content = excluded.content,
           provenance = excluded.provenance,
           helpful_count = excluded.helpful_count,
           harmful_count = excluded.harmful_count,
           session_ids_json = excluded.session_ids_json,
           status = excluded.status,
           updated_at = excluded.updated_at,
           last_used_at = excluded.last_used_at`,
      )
      .run(
        entry.id,
        entry.projectKey,
        entry.kind,
        entry.failureSignature,
        entry.title,
        entry.content,
        entry.provenance,
        entry.helpfulCount,
        entry.harmfulCount,
        JSON.stringify(entry.sessionIds),
        entry.status,
        entry.createdAt,
        entry.updatedAt,
        entry.lastUsedAt,
      );
    this.syncFts(entry);
  }

  recordVerifiedLesson(input: RecordLessonInput): RecordLessonResult {
    if (input.provenance === "web") {
      return { ok: false, reason: "Rejected lesson: web-sourced content cannot enter persistent learning memory." };
    }
    if (input.tamperedTests) {
      return { ok: false, reason: "Rejected lesson: test tampering detected during the originating run." };
    }
    if (input.provenance === "verified_run" && input.verifyPassed !== true) {
      return { ok: false, reason: "Rejected lesson: verified_run entries require verifyPassed === true." };
    }
    const rawTitle = input.title.trim().slice(0, MAX_TITLE_CHARS);
    const rawContent = input.content.trim().slice(0, MAX_CONTENT_CHARS);
    if (!rawTitle || !rawContent) {
      return { ok: false, reason: "Rejected lesson: title and content are required." };
    }
    const violation = validateLessonText(`${rawTitle}\n${rawContent}`);
    if (violation) {
      return { ok: false, reason: violation };
    }

    const title = scrubSecrets(rawTitle).text;
    const content = scrubSecrets(rawContent).text;
    const projectKey = input.projectKey.trim() || "global";
    const failureSignature = (input.failureSignature ?? "").trim();
    const nowIso = new Date().toISOString();

    const existingRows = this.db
      .query("SELECT * FROM learning_entries WHERE project_key = ? AND status != 'archived'")
      .all(projectKey) as StoredLearningRow[];
    const normalizedTitle = normalizeLearningKey(title);
    const normalizedSig = normalizeLearningKey(failureSignature);
    const matchRow = existingRows.find((row) =>
      (normalizedSig && normalizeLearningKey(row.failure_signature) === normalizedSig) ||
      normalizeLearningKey(row.title) === normalizedTitle,
    );

    if (matchRow) {
      const before = mapLearningRow(matchRow);
      const nextSessions = Array.from(new Set([...before.sessionIds, input.threadId]));
      const canAutoPromote =
        before.status === "candidate" &&
        nextSessions.length >= 2 &&
        (input.provenance === "verified_run" || input.provenance === "user");
      const updated: LearningEntry = {
        ...before,
        content: content.length >= before.content.length ? content : before.content,
        failureSignature: before.failureSignature || failureSignature,
        sessionIds: nextSessions,
        helpfulCount: before.helpfulCount + (input.verifyPassed ? 1 : 0),
        status: canAutoPromote ? "active" : before.status,
        updatedAt: nowIso,
        lastUsedAt: nowIso,
      };
      this.persistEntry(updated);
      this.appendLedger(
        updated.id,
        canAutoPromote ? "auto_promote" : "merge_duplicate",
        before,
        updated,
        canAutoPromote
          ? `Promoted after ${nextSessions.length} distinct verified sessions`
          : "Merged matching lesson",
      );
      return { ok: true, entry: updated, promoted: canAutoPromote, deduplicated: true };
    }

    const entry: LearningEntry = {
      id: `lrn-${randomUUID().slice(0, 12)}`,
      projectKey,
      kind: input.kind,
      failureSignature,
      title,
      content,
      provenance: input.provenance,
      helpfulCount: input.verifyPassed ? 1 : 0,
      harmfulCount: 0,
      sessionIds: input.threadId ? [input.threadId] : [],
      status: input.provenance === "user" ? "active" : "candidate",
      createdAt: nowIso,
      updatedAt: nowIso,
      lastUsedAt: nowIso,
    };
    this.persistEntry(entry);
    this.appendLedger(entry.id, "create", null, entry, `Created from ${input.provenance}`);
    return { ok: true, entry, promoted: entry.status === "active", deduplicated: false };
  }

  recordOutcomeFeedback(entryIds: string[], helpful: boolean, reason = ""): number {
    if (entryIds.length === 0) {
      return 0;
    }
    const nowIso = new Date().toISOString();
    let updatedCount = 0;
    for (const id of entryIds) {
      const before = this.getEntryById(id);
      if (!before) continue;
      const after: LearningEntry = {
        ...before,
        helpfulCount: before.helpfulCount + (helpful ? 1 : 0),
        harmfulCount: before.harmfulCount + (helpful ? 0 : 1),
        updatedAt: nowIso,
        lastUsedAt: nowIso,
      };
      this.persistEntry(after);
      this.appendLedger(
        id,
        helpful ? "feedback_helpful" : "feedback_harmful",
        before,
        after,
        reason || (helpful ? "Verified pass" : "Run failed or regressed"),
      );
      updatedCount += 1;
    }
    return updatedCount;
  }

  recallForTurn(input: RecallForTurnInput): RecallForTurnResult {
    const maxChars = Math.max(200, input.maxChars ?? DEFAULT_MAX_RECALL_CHARS);
    const limit = Math.max(1, Math.min(10, input.limit ?? DEFAULT_MAX_RECALL_ENTRIES));
    const projectKey = input.projectKey.trim() || "global";
    const candidates: Array<{ entry: LearningEntry; score: number }> = [];
    const seenIds = new Set<string>();

    const normalizedSig = normalizeLearningKey(input.failureSignature ?? "");
    if (normalizedSig) {
      const sigRows = this.db
        .query(
          `SELECT * FROM learning_entries
           WHERE project_key = ? AND status != 'archived' AND lower(failure_signature) = ?`,
        )
        .all(projectKey, normalizedSig) as StoredLearningRow[];
      for (const row of sigRows) {
        const entry = mapLearningRow(row);
        if (seenIds.has(entry.id)) continue;
        seenIds.add(entry.id);
        candidates.push({
          entry,
          score: 1000 + (entry.helpfulCount - entry.harmfulCount) * 10 + (entry.status === "active" ? 50 : 0),
        });
      }
    }

    const ftsQuery = escapeLearningFtsTokens(input.prompt);
    if (ftsQuery) {
      const ftsRows = this.db
        .query(
          `SELECT learning_entries.*
           FROM learning_entries_fts
           INNER JOIN learning_entries ON learning_entries.id = learning_entries_fts.entry_id
           WHERE learning_entries_fts MATCH ?
             AND learning_entries.project_key = ?
             AND learning_entries.status = 'active'
           ORDER BY bm25(learning_entries_fts), learning_entries.last_used_at DESC
           LIMIT ?`,
        )
        .all(ftsQuery, projectKey, limit * 3) as StoredLearningRow[];
      for (let idx = 0; idx < ftsRows.length; idx += 1) {
        const entry = mapLearningRow(ftsRows[idx]!);
        if (seenIds.has(entry.id)) continue;
        seenIds.add(entry.id);
        candidates.push({
          entry,
          score: 500 - idx * 20 + (entry.helpfulCount - entry.harmfulCount) * 10,
        });
      }
    }

    candidates.sort((left, right) =>
      right.score !== left.score
        ? right.score - left.score
        : right.entry.lastUsedAt.localeCompare(left.entry.lastUsedAt),
    );
    return formatLearnedContextBlock(candidates.slice(0, limit).map((item) => item.entry), maxChars);
  }

  runAutoDreamConsolidation(options: AutoDreamOptions = {}): AutoDreamReport {
    return executeAutoDreamConsolidation(
      {
        db: this.db,
        persistEntry: (entry) => this.persistEntry(entry),
        appendLedger: (entryId, action, before, after, reason) =>
          this.appendLedger(entryId, action, before, after, reason),
      },
      options,
    );
  }

  promoteEntry(entryId: string, reason = "Promoted by user"): LearningEntry | null {
    const before = this.getEntryById(entryId);
    if (!before || before.provenance === "web") return null;
    const after: LearningEntry = { ...before, status: "active", updatedAt: new Date().toISOString() };
    this.persistEntry(after);
    this.appendLedger(entryId, "promote", before, after, reason);
    return after;
  }

  archiveEntry(entryId: string, reason = "Archived by user"): LearningEntry | null {
    const before = this.getEntryById(entryId);
    if (!before) return null;
    const after: LearningEntry = { ...before, status: "archived", updatedAt: new Date().toISOString() };
    this.persistEntry(after);
    this.appendLedger(entryId, "archive", before, after, reason);
    return after;
  }

  updateEntry(
    entryId: string,
    patch: {
      title?: string;
      content?: string;
      kind?: LearningEntry["kind"];
      failureSignature?: string;
    },
    reason = "Edited by user",
  ): { ok: boolean; entry?: LearningEntry; reason?: string } {
    const before = this.getEntryById(entryId);
    if (!before) {
      return { ok: false, reason: "Learning entry not found." };
    }
    const rawTitle = (patch.title !== undefined ? patch.title : before.title).trim().slice(0, MAX_TITLE_CHARS);
    const rawContent = (patch.content !== undefined ? patch.content : before.content).trim().slice(0, MAX_CONTENT_CHARS);
    if (!rawTitle || !rawContent) {
      return { ok: false, reason: "Title and content are required." };
    }
    const violation = validateLessonText(`${rawTitle}\n${rawContent}`);
    if (violation) {
      return { ok: false, reason: violation };
    }
    const nextKind =
      patch.kind === "episode" || patch.kind === "rule" || patch.kind === "anti_pattern"
        ? patch.kind
        : before.kind;
    const nextSig =
      patch.failureSignature !== undefined ? patch.failureSignature.trim() : before.failureSignature;
    const after: LearningEntry = {
      ...before,
      title: scrubSecrets(rawTitle).text,
      content: scrubSecrets(rawContent).text,
      kind: nextKind,
      failureSignature: nextSig,
      updatedAt: new Date().toISOString(),
    };
    this.persistEntry(after);
    this.appendLedger(entryId, "user_edit", before, after, reason);
    return { ok: true, entry: after };
  }

  rollbackLedger(ledgerId: string): LearningEntry | null {
    const row = this.db
      .query("SELECT * FROM learning_ledger WHERE id = ?")
      .get(ledgerId) as StoredLedgerRow | null;
    if (!row || !row.before_json) return null;
    const previous = JSON.parse(row.before_json) as LearningEntry;
    const current = this.getEntryById(previous.id);
    const restored: LearningEntry = { ...previous, updatedAt: new Date().toISOString() };
    this.persistEntry(restored);
    this.appendLedger(restored.id, "rollback", current, restored, `Rolled back ${ledgerId}`);
    return restored;
  }

  rollbackLedgerBatch(ledgerIds: string[]): LearningEntry[] {
    const restoredEntries: LearningEntry[] = [];
    const seen = new Set<string>();
    for (let i = ledgerIds.length - 1; i >= 0; i -= 1) {
      const ledgerId = ledgerIds[i];
      if (!ledgerId || seen.has(ledgerId)) {
        continue;
      }
      seen.add(ledgerId);
      const restored = this.rollbackLedger(ledgerId);
      if (restored) {
        restoredEntries.push(restored);
      }
    }
    return restoredEntries;
  }

  listEntries(options?: { projectKey?: string; status?: LearningStatus; limit?: number }): LearningEntry[] {
    const limit = Math.max(1, Math.min(200, options?.limit ?? 100));
    const conditions: string[] = [];
    const params: Array<string | number> = [];
    if (options?.projectKey) {
      conditions.push("project_key = ?");
      params.push(options.projectKey);
    }
    if (options?.status) {
      conditions.push("status = ?");
      params.push(options.status);
    }
    const whereClause = conditions.length > 0 ? `WHERE ${conditions.join(" AND ")}` : "";
    params.push(limit);
    return (this.db.query(`SELECT * FROM learning_entries ${whereClause} ORDER BY updated_at DESC LIMIT ?`).all(...params) as StoredLearningRow[]).map(mapLearningRow);
  }

  listLedger(limit = 50): LearningLedgerRecord[] {
    return (this.db.query("SELECT * FROM learning_ledger ORDER BY created_at DESC LIMIT ?").all(Math.max(1, Math.min(200, limit))) as StoredLedgerRow[]).map((row) => ({
      id: row.id,
      entryId: row.entry_id,
      action: row.action,
      beforeJson: row.before_json,
      afterJson: row.after_json,
      reason: row.reason,
      createdAt: row.created_at,
    }));
  }
}
