import { randomUUID } from "node:crypto";
import type { Database } from "bun:sqlite";
import {
  mapLearningRow,
  normalizeLearningKey,
  type AutoDreamChangeItem,
  type AutoDreamOptions,
  type AutoDreamReport,
  type LearningEntry,
  type StoredLearningRow,
} from "./learning-types";

const DEFAULT_STALE_DAYS = 30;
const DEFAULT_MAX_ACTIVE_PER_PROJECT = 30;
const MS_PER_DAY = 24 * 60 * 60 * 1000;

export interface AutoDreamPersistence {
  db: Database;
  persistEntry: (entry: LearningEntry) => void;
  appendLedger: (
    entryId: string,
    action: string,
    before: LearningEntry | null,
    after: LearningEntry | null,
    reason: string,
  ) => string;
}

export function executeAutoDreamConsolidation(
  persistence: AutoDreamPersistence,
  options: AutoDreamOptions = {},
): AutoDreamReport {
  const batchId = `dream-${randomUUID().slice(0, 12)}`;
  const nowMs = options.nowMs ?? Date.now();
  const nowIso = new Date(nowMs).toISOString();
  const staleMs = (options.staleDays ?? DEFAULT_STALE_DAYS) * MS_PER_DAY;
  const maxActive = Math.max(1, options.maxActivePerProject ?? DEFAULT_MAX_ACTIVE_PER_PROJECT);

  const rows = options.projectKey
    ? (persistence.db
        .query("SELECT * FROM learning_entries WHERE project_key = ? AND status != 'archived'")
        .all(options.projectKey) as StoredLearningRow[])
    : (persistence.db
        .query("SELECT * FROM learning_entries WHERE status != 'archived'")
        .all() as StoredLearningRow[]);

  const byProject = new Map<string, LearningEntry[]>();
  for (const row of rows) {
    const entry = mapLearningRow(row);
    const list = byProject.get(entry.projectKey) ?? [];
    list.push(entry);
    byProject.set(entry.projectKey, list);
  }

  let mergedCount = 0;
  let archivedStaleCount = 0;
  let archivedHarmfulCount = 0;
  let archivedOverflowCount = 0;
  let activeRemaining = 0;
  const ledgerIds: string[] = [];
  const changes: AutoDreamChangeItem[] = [];

  const recordChange = (
    entry: LearningEntry,
    before: LearningEntry | null,
    action: string,
    reason: string,
  ) => {
    const ledgerId = persistence.appendLedger(entry.id, action, before, entry, reason);
    ledgerIds.push(ledgerId);
    changes.push({
      ledgerId,
      entryId: entry.id,
      title: entry.title,
      action,
      reason,
      beforeStatus: before ? before.status : null,
      afterStatus: entry.status,
    });
  };

  for (const [, entries] of byProject) {
    const keepMap = new Map<string, LearningEntry>();
    for (const entry of entries) {
      const key = entry.failureSignature
        ? `sig:${normalizeLearningKey(entry.failureSignature)}`
        : `title:${normalizeLearningKey(entry.title)}`;
      const existing = keepMap.get(key);
      if (!existing) {
        keepMap.set(key, entry);
        continue;
      }
      const mergedSessions = Array.from(new Set([...existing.sessionIds, ...entry.sessionIds]));
      const promote =
        existing.status === "candidate" &&
        mergedSessions.length >= 2 &&
        (existing.provenance === "verified_run" || existing.provenance === "user");
      const updated: LearningEntry = {
        ...existing,
        helpfulCount: existing.helpfulCount + entry.helpfulCount,
        harmfulCount: existing.harmfulCount + entry.harmfulCount,
        sessionIds: mergedSessions,
        content: entry.content.length > existing.content.length ? entry.content : existing.content,
        status: existing.status === "active" || entry.status === "active" || promote ? "active" : "candidate",
        updatedAt: nowIso,
        lastUsedAt: entry.lastUsedAt > existing.lastUsedAt ? entry.lastUsedAt : existing.lastUsedAt,
      };
      const dupArchived: LearningEntry = { ...entry, status: "archived", updatedAt: nowIso };
      persistence.persistEntry(updated);
      persistence.persistEntry(dupArchived);
      recordChange(updated, existing, "dream_merge", `Merged ${entry.id}`);
      recordChange(dupArchived, entry, "dream_archive_duplicate", `Merged into ${updated.id}`);
      keepMap.set(key, updated);
      mergedCount += 1;
    }

    const activeList: LearningEntry[] = [];
    for (const entry of keepMap.values()) {
      const lastUsedMs = Date.parse(entry.lastUsedAt) || nowMs;
      if (entry.harmfulCount >= 2 && entry.harmfulCount > entry.helpfulCount) {
        const archived: LearningEntry = { ...entry, status: "archived", updatedAt: nowIso };
        persistence.persistEntry(archived);
        recordChange(archived, entry, "dream_archive_harmful", "Net harmful");
        archivedHarmfulCount += 1;
      } else if (nowMs - lastUsedMs > staleMs && entry.helpfulCount === 0) {
        const archived: LearningEntry = { ...entry, status: "archived", updatedAt: nowIso };
        persistence.persistEntry(archived);
        recordChange(archived, entry, "dream_archive_stale", "Stale entry");
        archivedStaleCount += 1;
      } else if (entry.status === "active") {
        activeList.push(entry);
      }
    }

    if (activeList.length > maxActive) {
      activeList.sort((left, right) =>
        (right.helpfulCount - right.harmfulCount) - (left.helpfulCount - left.harmfulCount) ||
        right.lastUsedAt.localeCompare(left.lastUsedAt),
      );
      for (const entry of activeList.splice(maxActive)) {
        const archived: LearningEntry = { ...entry, status: "archived", updatedAt: nowIso };
        persistence.persistEntry(archived);
        recordChange(archived, entry, "dream_archive_overflow", `Cap ${maxActive}`);
        archivedOverflowCount += 1;
      }
    }
    activeRemaining += activeList.length;
  }

  return {
    batchId,
    mergedCount,
    archivedStaleCount,
    archivedHarmfulCount,
    archivedOverflowCount,
    activeRemaining,
    ledgerIds,
    changes,
  };
}
