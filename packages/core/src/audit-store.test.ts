import { Database } from "bun:sqlite";
import { describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AuditInventory, AuditSnapshot } from "@batten/protocol";
import { SCHEMA_VERSION } from "./session-store/schema";
import { SqliteSessionStore } from "./sqlite-session-store";

function createSampleInventory(root: string): AuditInventory {
  return {
    root,
    hotspotThresholdLoc: 400,
    summary: {
      totalFiles: 2,
      totalLoc: 120,
      totalBytes: 3200,
      hotspotCount: 0,
      todoCount: 1,
      truncated: false,
      languages: {
        typescript: { files: 2, loc: 120 },
      },
    },
    tree: [{ dir: "src", fileCount: 2, totalLoc: 120, hotspotCount: 0 }],
    files: [
      {
        path: "src/index.ts",
        dir: "src",
        loc: 80,
        bytes: 2000,
        language: "typescript",
        isHotspot: false,
        symbols: [{ name: "main", kind: "function", line: 10 }],
      },
      {
        path: "src/util.ts",
        dir: "src",
        loc: 40,
        bytes: 1200,
        language: "typescript",
        isHotspot: false,
        symbols: [],
      },
    ],
    hotspots: [],
    todos: [{ file: "src/util.ts", line: 12, kind: "TODO", text: "handle empty input" }],
  };
}

function createSampleSnapshot(workingDirectory: string): AuditSnapshot {
  return {
    capturedAt: "2026-12-31T20:00:00.000Z",
    workingDirectory,
    source: "native",
    inventory: createSampleInventory(workingDirectory),
    staticChecks: {
      passed: false,
      durationMs: 125,
      results: [
        {
          name: "typecheck",
          passed: false,
          exitCode: 1,
          durationMs: 125,
          findingCount: 1,
        },
      ],
      findings: [
        {
          id: "sf-1",
          tool: "typecheck",
          file: "src/index.ts",
          line: 14,
          column: 5,
          severity: "error",
          code: "TS2322",
          message: "Type 'string' is not assignable to type 'number'.",
        },
      ],
    },
  };
}

describe("SqliteSessionStore AuditRepo", () => {
  test("creates v2 schema with audit tables and all four indexes on a fresh database", () => {
    const store = new SqliteSessionStore(":memory:");
    try {
      expect(SCHEMA_VERSION).toBe(2);
      const db = store.getDatabase();
      const versionRow = db.query("PRAGMA user_version;").get() as { user_version: number };
      expect(versionRow.user_version).toBe(2);

      const tables = db
        .query("SELECT name FROM sqlite_master WHERE type = 'table' AND name LIKE 'audit_%'")
        .all() as Array<{ name: string }>;
      expect(tables.map((t) => t.name).sort()).toEqual(["audit_findings", "audit_runs"]);

      const indexes = db
        .query("SELECT name FROM sqlite_master WHERE type = 'index' AND name LIKE 'index_audit_%'")
        .all() as Array<{ name: string }>;
      expect(indexes.map((i) => i.name).sort()).toEqual([
        "index_audit_findings_root_cause",
        "index_audit_findings_run",
        "index_audit_runs_thread",
        "index_audit_runs_workdir",
      ]);
    } finally {
      store.close();
    }
  });

  test("migrates an existing v1 database to v2 idempotently without losing existing data", () => {
    const tempDir = mkdtempSync(join(tmpdir(), "batten-audit-mig-"));
    const dbPath = join(tempDir, "sessions.sqlite");

    try {
      const legacyDb = new Database(dbPath, { create: true });
      legacyDb.exec(`
        PRAGMA journal_mode = WAL;
        PRAGMA foreign_keys = ON;
        CREATE TABLE threads (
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
        CREATE TABLE branches (
          id TEXT PRIMARY KEY,
          thread_id TEXT NOT NULL REFERENCES threads(id) ON DELETE CASCADE,
          label TEXT NOT NULL,
          head_node_id TEXT,
          fork_from_node_id TEXT,
          created_at TEXT NOT NULL
        );
        CREATE TABLE nodes (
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
        INSERT INTO threads (
          id, title, working_directory, workspace_mode, active_branch_id,
          created_at, updated_at
        ) VALUES (
          'thread-legacy-1', 'Legacy v1 thread', '/repo/v1', 'direct', 'branch-legacy-1',
          '2026-12-01T00:00:00.000Z', '2026-12-01T00:00:00.000Z'
        );
        INSERT INTO branches (
          id, thread_id, label, head_node_id, fork_from_node_id, created_at
        ) VALUES (
          'branch-legacy-1', 'thread-legacy-1', 'main', 'node-legacy-1', NULL, '2026-12-01T00:00:00.000Z'
        );
        INSERT INTO nodes (
          id, thread_id, branch_id, parent_id, kind, profile_id, model,
          created_at, search_text, payload_codec, payload_data
        ) VALUES (
          'node-legacy-1', 'thread-legacy-1', 'branch-legacy-1', NULL, 'user_message',
          'codex-personal', 'gpt-6.3-astra', '2026-12-01T00:00:00.000Z', 'legacy prompt',
          'json', X'7b2274657874223a226c65676163792070726f6d7074227d'
        );
        PRAGMA user_version = 1;
      `);
      legacyDb.close();

      const store = new SqliteSessionStore(dbPath);
      try {
        const versionRow = store
          .getDatabase()
          .query("PRAGMA user_version;")
          .get() as { user_version: number };
        expect(versionRow.user_version).toBe(2);

        const existingThread = store.getThread("thread-legacy-1");
        expect(existingThread).not.toBeNull();
        expect(existingThread?.title).toBe("Legacy v1 thread");
        const nodes = store.getBranchNodes("thread-legacy-1", "branch-legacy-1");
        expect(nodes).toHaveLength(1);
        expect(nodes[0]?.payload["text"]).toBe("legacy prompt");

        const run = store.createAuditRun({
          threadId: "thread-legacy-1",
          workingDirectory: "/repo/v1",
          lenses: ["bugs", "security"],
          driverProfileId: "codex-personal",
          model: "gpt-6.3-astra",
        });
        expect(store.getAuditRun(run.id)?.workingDirectory).toBe("/repo/v1");
      } finally {
        store.close();
      }
    } finally {
      rmSync(tempDir, { recursive: true, force: true });
    }
  });

  test("persists, updates, lists, and deletes audit_runs with computed counts", () => {
    const store = new SqliteSessionStore(":memory:");
    try {
      const snapshot = createSampleSnapshot("/repo/app");
      const run1 = store.createAuditRun({
        id: "audit-1",
        threadId: "thread-1",
        workingDirectory: "/repo/app",
        status: "snapshotting",
        lenses: ["bugs", "security"],
        driverProfileId: "codex-personal",
        model: "gpt-6.3-astra",
        createdAt: "2026-12-31T10:00:00.000Z",
      });
      expect(run1.counts).toEqual({
        total: 0,
        open: 0,
        skipped: 0,
        fixing: 0,
        verified: 0,
        reopened: 0,
        wontFix: 0,
        byPriority: { P0: 0, P1: 0, P2: 0, P3: 0 },
      });

      const run2 = store.createAuditRun({
        id: "audit-2",
        threadId: null,
        workingDirectory: "/repo/other",
        status: "ready",
        lenses: ["bugs"],
        driverProfileId: "agy-main",
        model: "gemini-helium",
        createdAt: "2026-12-31T11:00:00.000Z",
      });

      const updatedRun1 = store.updateAuditRun(run1.id, {
        status: "ready",
        snapshot,
        shards: [
          {
            id: "shard-0",
            index: 0,
            moduleName: "src",
            dirPrefix: "src",
            files: ["src/index.ts", "src/util.ts"],
            totalLoc: 120,
            lens: "bugs",
            status: "completed",
            workerProviderId: "codex-personal",
            workerModel: "gpt-6.3-astra",
            findingCount: 2,
          },
        ],
        rejectedFindingsCount: 3,
        totalCostUsd: 0.42,
      });
      expect(updatedRun1?.status).toBe("ready");
      expect(updatedRun1?.snapshot?.inventory.summary.totalFiles).toBe(2);
      expect(updatedRun1?.shards).toHaveLength(1);
      expect(updatedRun1?.rejectedFindingsCount).toBe(3);
      expect(updatedRun1?.totalCostUsd).toBeCloseTo(0.42, 6);

      store.upsertAuditFindings([
        {
          id: "f-p0",
          runId: run1.id,
          threadId: "thread-1",
          source: "secret_scan",
          lens: "security",
          priority: "P0",
          status: "open",
          rootCauseKey: "secret-key",
          title: "Hardcoded API key",
          description: "Key committed in source",
          file: "src/config.ts",
          line: 4,
        },
        {
          id: "f-p1",
          runId: run1.id,
          threadId: "thread-1",
          source: "static_check",
          lens: "bugs",
          priority: "P1",
          status: "fixing",
          rootCauseKey: "ts2322",
          title: "Type error",
          description: "Type mismatch",
          file: "src/index.ts",
          line: 14,
        },
        {
          id: "f-p2",
          runId: run1.id,
          threadId: "thread-1",
          source: "ai_worker",
          lens: "perf_bloat",
          priority: "P2",
          status: "skipped",
          rootCauseKey: "alloc",
          title: "Repeated allocation",
          description: "Move regex outside loop",
          file: "src/util.ts",
          line: 20,
        },
        {
          id: "f-p3-verified",
          runId: run1.id,
          threadId: "thread-1",
          source: "ai_worker",
          lens: "missing_features",
          priority: "P3",
          status: "verified",
          rootCauseKey: "todo-1",
          title: "Empty input check",
          description: "Add guard",
          file: "src/util.ts",
          line: 12,
        },
        {
          id: "f-p1-reopened",
          runId: run1.id,
          threadId: "thread-1",
          source: "ai_worker",
          lens: "bugs",
          priority: "P1",
          status: "reopened",
          rootCauseKey: "null-deref",
          title: "Unchecked nullable",
          description: "Check null",
          file: "src/index.ts",
          line: 30,
        },
        {
          id: "f-p3-wont-fix",
          runId: run1.id,
          threadId: "thread-1",
          source: "ai_worker",
          lens: "bugs",
          priority: "P3",
          status: "wont_fix",
          rootCauseKey: "legacy-compat",
          title: "Intentional fallback",
          description: "Keep for backwards compatibility",
          file: "src/util.ts",
          line: 3,
        },
      ]);

      const fetched = store.getAuditRun(run1.id);
      expect(fetched?.counts).toEqual({
        total: 6,
        open: 1,
        skipped: 1,
        fixing: 1,
        verified: 1,
        reopened: 1,
        wontFix: 1,
        byPriority: { P0: 1, P1: 2, P2: 1, P3: 2 },
      });

      expect(store.listAuditRuns()).toHaveLength(2);
      expect(store.listAuditRuns()[0]?.id).toBe(run2.id);
      expect(store.listAuditRuns({ workingDirectory: "/repo/app" }).map((r) => r.id)).toEqual([
        run1.id,
      ]);
      expect(store.listAuditRuns({ threadId: "thread-1" }).map((r) => r.id)).toEqual([run1.id]);
      expect(store.listAuditRuns({ status: "ready", limit: 1 })).toHaveLength(1);

      expect(store.deleteAuditRun(run1.id)).toBe(true);
      expect(store.getAuditRun(run1.id)).toBeNull();
      expect(store.deleteAuditRun(run1.id)).toBe(false);

      const remainingFindings = store
        .getDatabase()
        .query("SELECT COUNT(*) AS cnt FROM audit_findings WHERE run_id = ?")
        .get(run1.id) as { cnt: number };
      expect(remainingFindings.cnt).toBe(0);
    } finally {
      store.close();
    }
  });

  test("queries, upserts, and enforces selection/status invariant across single and bulk updates", () => {
    const store = new SqliteSessionStore(":memory:");
    try {
      const run = store.createAuditRun({
        id: "audit-inv",
        workingDirectory: "/repo/inv",
        status: "ready",
        lenses: ["bugs", "security"],
        driverProfileId: "codex-personal",
        model: "gpt-6.3-astra",
      });

      store.upsertAuditFindings([
        {
          id: "f-open",
          runId: run.id,
          source: "ai_worker",
          lens: "bugs",
          priority: "P1",
          status: "open",
          rootCauseKey: "rc-1",
          title: "Open bug",
          description: "desc",
          file: "b.ts",
          line: 10,
        },
        {
          id: "f-reopened",
          runId: run.id,
          source: "ai_worker",
          lens: "security",
          priority: "P0",
          status: "reopened",
          reopenedReason: "Still failing",
          rootCauseKey: "rc-2",
          title: "Reopened security issue",
          description: "desc",
          file: "a.ts",
          line: 5,
        },
        {
          id: "f-verified",
          runId: run.id,
          source: "static_check",
          lens: "bugs",
          priority: "P2",
          status: "verified",
          selected: true,
          rootCauseKey: "rc-3",
          title: "Verified fix",
          description: "desc",
          file: "c.ts",
          line: 1,
        },
        {
          id: "f-wontfix",
          runId: run.id,
          source: "ai_worker",
          lens: "perf_bloat",
          priority: "P3",
          status: "wont_fix",
          selected: false,
          rootCauseKey: "rc-4",
          title: "Wont fix item",
          description: "desc",
          file: "d.ts",
          line: 99,
        },
      ]);

      // Upsert updates existing row without losing createdAt.
      const beforeUpsert = store.getAuditFinding("f-open", run.id);
      store.upsertAuditFindings([
        {
          id: "f-open",
          runId: run.id,
          source: "ai_worker",
          lens: "bugs",
          priority: "P1",
          status: "open",
          rootCauseKey: "rc-1",
          title: "Open bug (merged)",
          description: "updated desc",
          file: "b.ts",
          line: 10,
          mergedCount: 2,
          lenses: ["bugs", "security"],
          reportedBy: ["shard-0", "shard-1"],
        },
      ]);
      const afterUpsert = store.getAuditFinding("f-open");
      expect(afterUpsert?.title).toBe("Open bug (merged)");
      expect(afterUpsert?.mergedCount).toBe(2);
      expect(afterUpsert?.lenses).toEqual(["bugs", "security"]);
      expect(afterUpsert?.createdAt).toBe(beforeUpsert?.createdAt);

      // Ordering: P0 -> P1 -> P2 -> P3
      const allOrdered = store.listAuditFindings(run.id);
      expect(allOrdered.map((f) => f.id)).toEqual([
        "f-reopened",
        "f-open",
        "f-verified",
        "f-wontfix",
      ]);

      // Filtering
      expect(store.listAuditFindings(run.id, { priority: ["P0", "P1"] })).toHaveLength(2);
      expect(store.listAuditFindings(run.id, { lens: "security" }).map((f) => f.id)).toEqual([
        "f-reopened",
      ]);
      expect(store.listAuditFindings(run.id, { selected: false }).map((f) => f.id)).toEqual([
        "f-wontfix",
      ]);

      // Selection/Status invariant on single updates:
      // 1. Unselecting open -> skipped
      const skippedOpen = store.updateAuditFinding("f-open", { selected: false }, run.id);
      expect(skippedOpen?.selected).toBe(false);
      expect(skippedOpen?.status).toBe("skipped");

      // 2. Re-selecting skipped -> open
      const restoredOpen = store.updateAuditFinding("f-open", { selected: true }, run.id);
      expect(restoredOpen?.selected).toBe(true);
      expect(restoredOpen?.status).toBe("open");

      // 3. Unselecting reopened -> skipped
      const skippedReopened = store.updateAuditFinding("f-reopened", { selected: false }, run.id);
      expect(skippedReopened?.selected).toBe(false);
      expect(skippedReopened?.status).toBe("skipped");

      // 4. Terminal verified / wont_fix stay untouched when toggling selected
      const verifiedTouch = store.updateAuditFinding("f-verified", { selected: false }, run.id);
      expect(verifiedTouch?.status).toBe("verified");
      expect(verifiedTouch?.selected).toBe(true);

      const wontFixTouch = store.updateAuditFinding("f-wontfix", { selected: true }, run.id);
      expect(wontFixTouch?.status).toBe("wont_fix");
      expect(wontFixTouch?.selected).toBe(false);

      // 5. Explicit reopen on terminal status is allowed
      const explicitlyReopened = store.updateAuditFinding(
        "f-wontfix",
        { status: "reopened", reopenedReason: "User requested fix" },
        run.id,
      );
      expect(explicitlyReopened?.status).toBe("reopened");
      expect(explicitlyReopened?.selected).toBe(true);
      expect(explicitlyReopened?.reopenedReason).toBe("User requested fix");

      // Bulk select / skip invariant:
      const bulkSelected = store.bulkSelectAuditFindings(
        run.id,
        ["f-reopened", "f-open", "f-verified"],
        true,
      );
      expect(bulkSelected.find((f) => f.id === "f-reopened")?.status).toBe("open");
      expect(bulkSelected.find((f) => f.id === "f-open")?.status).toBe("open");
      expect(bulkSelected.find((f) => f.id === "f-verified")?.status).toBe("verified");

      const bulkSkipped = store.bulkSelectAuditFindings(
        run.id,
        ["f-reopened", "f-open", "f-verified", "f-wontfix"],
        false,
      );
      expect(bulkSkipped.find((f) => f.id === "f-reopened")?.status).toBe("skipped");
      expect(bulkSkipped.find((f) => f.id === "f-open")?.status).toBe("skipped");
      expect(bulkSkipped.find((f) => f.id === "f-wontfix")?.status).toBe("skipped");
      expect(bulkSkipped.find((f) => f.id === "f-verified")?.status).toBe("verified");
    } finally {
      store.close();
    }
  });

  test("transitions finding statuses and reconciles interrupted audits on startup", () => {
    const store = new SqliteSessionStore(":memory:");
    try {
      const snapshottingRun = store.createAuditRun({
        id: "audit-snap",
        workingDirectory: "/repo/a",
        status: "snapshotting",
        lenses: ["bugs"],
        driverProfileId: "codex-personal",
        model: "gpt-6.3-astra",
      });
      const auditingRun = store.createAuditRun({
        id: "audit-auditing",
        workingDirectory: "/repo/a",
        status: "auditing",
        lenses: ["bugs"],
        driverProfileId: "codex-personal",
        model: "gpt-6.3-astra",
      });
      const synthesizingRun = store.createAuditRun({
        id: "audit-synth",
        workingDirectory: "/repo/a",
        status: "synthesizing",
        lenses: ["bugs"],
        driverProfileId: "codex-personal",
        model: "gpt-6.3-astra",
      });
      const remediatingRun = store.createAuditRun({
        id: "audit-remed",
        workingDirectory: "/repo/a",
        status: "remediating",
        lenses: ["bugs"],
        driverProfileId: "codex-personal",
        model: "gpt-6.3-astra",
      });
      const readyRun = store.createAuditRun({
        id: "audit-ready",
        workingDirectory: "/repo/a",
        status: "ready",
        lenses: ["bugs"],
        driverProfileId: "codex-personal",
        model: "gpt-6.3-astra",
      });

      store.upsertAuditFindings([
        {
          id: "f-fixing-1",
          runId: remediatingRun.id,
          source: "ai_worker",
          lens: "bugs",
          priority: "P0",
          status: "open",
          rootCauseKey: "k1",
          title: "Fixing 1",
          description: "desc",
          file: "a.ts",
          line: 1,
        },
        {
          id: "f-fixing-2",
          runId: remediatingRun.id,
          source: "ai_worker",
          lens: "bugs",
          priority: "P1",
          status: "open",
          rootCauseKey: "k2",
          title: "Fixing 2",
          description: "desc",
          file: "b.ts",
          line: 2,
        },
        {
          id: "f-ready-open",
          runId: readyRun.id,
          source: "ai_worker",
          lens: "bugs",
          priority: "P2",
          status: "open",
          rootCauseKey: "k3",
          title: "Ready open",
          description: "desc",
          file: "c.ts",
          line: 3,
        },
      ]);

      // Transition open -> fixing
      const fixing = store.transitionAuditFindingsStatus(
        remediatingRun.id,
        ["f-fixing-1", "f-fixing-2"],
        { status: "fixing", swarmId: "swarm-1", waveIndex: 0 },
      );
      expect(fixing.every((f) => f.status === "fixing" && f.swarmId === "swarm-1")).toBe(true);

      // Transition one finding to verified before simulated crash
      const verified = store.transitionAuditFindingsStatus(
        remediatingRun.id,
        ["f-fixing-1"],
        { status: "verified" },
      );
      expect(verified[0]?.status).toBe("verified");
      expect(verified[0]?.reopenedReason).toBeNull();

      // Simulate daemon restart reconciliation
      const result = store.reconcileInterruptedAudits();
      expect(result).toEqual({ runs: 4, findings: 1 });

      for (const interruptedId of [
        snapshottingRun.id,
        auditingRun.id,
        synthesizingRun.id,
        remediatingRun.id,
      ]) {
        const run = store.getAuditRun(interruptedId);
        expect(run?.status).toBe("failed");
        expect(run?.error).toBe("Interrupted when daemon restarted");
        expect(run?.completedAt).not.toBeNull();
      }

      const intactReady = store.getAuditRun(readyRun.id);
      expect(intactReady?.status).toBe("ready");
      expect(intactReady?.completedAt).toBeNull();

      const reverted = store.getAuditFinding("f-fixing-2", remediatingRun.id);
      expect(reverted?.status).toBe("reopened");
      expect(reverted?.reopenedReason).toBe("Interrupted when daemon restarted");

      const stillVerified = store.getAuditFinding("f-fixing-1", remediatingRun.id);
      expect(stillVerified?.status).toBe("verified");

      const stillOpen = store.getAuditFinding("f-ready-open", readyRun.id);
      expect(stillOpen?.status).toBe("open");

      // Idempotent on subsequent call
      expect(store.reconcileInterruptedAudits()).toEqual({ runs: 0, findings: 0 });
    } finally {
      store.close();
    }
  });

  test("listAuditRuns supports project scope (OR matching) and normalizes Windows drive letters and slashes", () => {
    const store = new SqliteSessionStore(":memory:");
    try {
      const cliRun = store.createAuditRun({
        id: "audit-cli",
        threadId: null,
        workingDirectory: "c:\\repo\\batten\\",
        status: "ready",
        lenses: ["bugs"],
        driverProfileId: "codex-personal",
        model: "gpt-6.3-astra",
        createdAt: "2026-12-31T10:00:00.000Z",
      });
      const siblingThreadRun = store.createAuditRun({
        id: "audit-sibling",
        threadId: "thread-sibling",
        workingDirectory: "C:/repo/batten",
        status: "ready",
        lenses: ["security"],
        driverProfileId: "codex-personal",
        model: "gpt-6.3-astra",
        createdAt: "2026-12-31T11:00:00.000Z",
      });
      const activeThreadRun = store.createAuditRun({
        id: "audit-active",
        threadId: "thread-active",
        workingDirectory: "C:\\repo\\batten",
        status: "completed",
        lenses: ["bugs"],
        driverProfileId: "codex-personal",
        model: "gpt-6.3-astra",
        createdAt: "2026-12-31T12:00:00.000Z",
      });
      store.createAuditRun({
        id: "audit-unrelated",
        threadId: "thread-other",
        workingDirectory: "C:\\repo\\other",
        status: "ready",
        lenses: ["bugs"],
        driverProfileId: "codex-personal",
        model: "gpt-6.3-astra",
        createdAt: "2026-12-31T13:00:00.000Z",
      });

      // Default (omitted scope) and scope: "exact" preserve AND matching while normalizing drive/slashes.
      expect(
        store
          .listAuditRuns({
            threadId: "thread-active",
            workingDirectory: "c:/repo/batten/",
          })
          .map((r) => r.id),
      ).toEqual([activeThreadRun.id]);

      expect(
        store
          .listAuditRuns({
            threadId: "thread-active",
            workingDirectory: "c:\\repo\\batten",
            scope: "exact",
          })
          .map((r) => r.id),
      ).toEqual([activeThreadRun.id]);

      // scope: "project" returns active thread run, sibling thread run, AND CLI run (threadId: null).
      expect(
        store
          .listAuditRuns({
            threadId: "thread-active",
            workingDirectory: "c:\\repo\\batten",
            scope: "project",
          })
          .map((r) => r.id),
      ).toEqual([activeThreadRun.id, siblingThreadRun.id, cliRun.id]);

      // scope: "project" also respects status filter.
      expect(
        store
          .listAuditRuns({
            threadId: "thread-active",
            workingDirectory: "C:/repo/batten/",
            scope: "project",
            status: "ready",
          })
          .map((r) => r.id),
      ).toEqual([siblingThreadRun.id, cliRun.id]);

      // Working-directory-only query matches across c:\, C:\, and C:/ variants.
      expect(
        store.listAuditRuns({ workingDirectory: "c:/repo/batten" }).map((r) => r.id),
      ).toEqual([activeThreadRun.id, siblingThreadRun.id, cliRun.id]);
    } finally {
      store.close();
    }
  });
});
